// 코스 경로 만들기(시드 데이터 Phase 2). seed-data/courses.json의 웨이포인트를 차례대로 OSM 도보 길찾기(FOSSGIS OSRM foot)로
// 이어서 seed-data/routes.json을 쓴다. 검사는 check-routes.js가 한다.
// - 루프는 출발점으로 돌아온다. 왕복(out_and_back)은 반환점까지 편도만 저장한다(되돌아오는 길은 러닝 생성기가 붙인다)
// - 좌표는 [lng, lat] 소수 6자리. km는 저장한 좌표의 haversine 길이(편도 기준)
// - OSM 길이 곧게 뻗은 곳(다리 상판, 제방, 댐)은 OSRM 점 사이가 150m를 넘기도 한다. 그런 선분에는 같은 직선 위에
//   50m 간격 점을 채워 넣는다(경로 모양은 그대로). 원래 가장 긴 선분 길이는 로그에 남긴다
// - 경로 데이터 © OpenStreetMap contributors (ODbL). 출처 표기는 routes.json의 attribution과 ATTRIBUTION.txt
// - 사용 정책: 요청은 1초에 1번보다 느리게, 응답은 모두 디스크에 캐시해 같은 요청을 두 번 보내지 않는다.
//   User-Agent는 일반 이름만 쓴다(이메일·이름·연락처를 넣지 않는다)
// 사용: node scripts/seed-data/build-routes.js [--cache=<캐시 폴더>] [--only=<코스 id,...>] [--set=<묶음>]
//       (캐시 기본값: OS 임시 폴더/stride-seed-cache. 프록시 환경의 Node 22는 NODE_USE_ENV_PROXY=1이 필요할 수 있다)
//       --set=gg2면 courses-gg2.json을 읽어 routes-gg2.json을 쓴다(sets.js)
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { setPaths } = require('./sets');

const OSRM_FOOT = 'https://routing.openstreetmap.de/routed-foot/route/v1/foot';
const USER_AGENT = 'stride-plus-seed/0.1';
const MIN_INTERVAL_MS = 1100;
const DENSIFY_OVER_M = 100;
const DENSIFY_STEP_M = 50;
const ATTRIBUTION = 'Route geometry © OpenStreetMap contributors (ODbL), routed with OSRM foot (routing.openstreetmap.de)';

function haversineM(a, b) {
  const R = 6371008.8;
  const toRad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * toRad;
  const dLng = (b[0] - a[0]) * toRad;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * toRad) * Math.cos(b[1] * toRad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

function lineLengthM(coords) {
  let total = 0;
  for (let i = 1; i < coords.length; i++) total += haversineM(coords[i - 1], coords[i]);
  return total;
}

function round6(v) {
  return Math.round(v * 1e6) / 1e6;
}

let lastRequestAt = 0;
async function cachedGet(url, cacheDir) {
  const file = path.join(cacheDir, crypto.createHash('sha1').update(url).digest('hex') + '.json');
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')).body;
  const wait = lastRequestAt + MIN_INTERVAL_MS - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastRequestAt = Date.now();
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
  const body = JSON.parse(text);
  fs.writeFileSync(file, JSON.stringify({ url, fetchedAt: new Date().toISOString(), body }));
  return body;
}

// 코스의 웨이포인트를 길찾기 순서로. 루프는 출발점을 끝에 한 번 더 붙인다
function routingPoints(course) {
  const pts = course.waypoints.map((w) => [w.lng, w.lat]);
  return course.type === 'loop' ? [...pts, pts[0]] : pts;
}

function osrmUrl(points) {
  const coords = points.map((p) => `${p[0].toFixed(6)},${p[1].toFixed(6)}`).join(';');
  return `${OSRM_FOOT}/${coords}?overview=full&geometries=geojson`;
}

// OSRM 응답 → 저장할 좌표(소수 6자리, 연속 중복 제거). 루프는 끝 점을 첫 점과 같게 맞춘다(OSRM이 같은 점에 붙인 경우만)
function toCoords(course, osrm) {
  const raw = osrm.routes[0].geometry.coordinates;
  const coords = [];
  for (const [lng, lat] of raw) {
    const p = [round6(lng), round6(lat)];
    const prev = coords[coords.length - 1];
    if (!prev || prev[0] !== p[0] || prev[1] !== p[1]) coords.push(p);
  }
  return coords;
}

// 긴 직선 선분에 같은 선분 위 점을 채운다. { coords, rawMaxM, filled }
function densify(coords) {
  const out = [coords[0]];
  let rawMaxM = 0;
  let filled = 0;
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1];
    const b = coords[i];
    const d = haversineM(a, b);
    rawMaxM = Math.max(rawMaxM, d);
    if (d > DENSIFY_OVER_M) {
      const n = Math.ceil(d / DENSIFY_STEP_M);
      for (let k = 1; k < n; k++) out.push([round6(a[0] + ((b[0] - a[0]) * k) / n), round6(a[1] + ((b[1] - a[1]) * k) / n)]);
      filled += n - 1;
    }
    out.push(b);
  }
  return { coords: out, rawMaxM, filled };
}

function parseArgs(argv) {
  const opts = { cache: path.join(os.tmpdir(), 'stride-seed-cache'), only: null, set: null };
  for (const arg of argv) {
    const m = /^--(cache|only|set)=(.+)$/.exec(arg);
    if (!m) throw new Error(`알 수 없는 인자: ${arg}`);
    opts[m[1]] = m[1] === 'only' ? m[2].split(',') : m[2];
  }
  return { ...opts, ...setPaths(opts.set ?? undefined) };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  fs.mkdirSync(opts.cache, { recursive: true });
  const ROUTES_PATH = opts.routesPath;
  const { courses } = JSON.parse(fs.readFileSync(opts.coursesPath, 'utf8'));
  const previous = fs.existsSync(ROUTES_PATH) ? JSON.parse(fs.readFileSync(ROUTES_PATH, 'utf8')).courses : [];
  const out = [];
  for (const course of courses) {
    if (opts.only && !opts.only.includes(course.id)) {
      const kept = previous.find((r) => r.id === course.id);
      if (kept) out.push(kept);
      continue;
    }
    const osrm = await cachedGet(osrmUrl(routingPoints(course)), opts.cache);
    if (osrm.code !== 'Ok' || !osrm.routes?.length) throw new Error(`${course.id}: OSRM ${osrm.code}`);
    const { coords, rawMaxM, filled } = densify(toCoords(course, osrm));
    const km = lineLengthM(coords) / 1000;
    const snaps = osrm.waypoints.map((w) => Math.round(w.distance));
    console.log(`${course.id}\t${km.toFixed(2)}km\tpoints=${coords.length}\traw max segment=${Math.round(rawMaxM)}m\tfilled=${filled}\tsnap(m)=${snaps.join(',')}`);
    out.push({
      id: course.id,
      name: course.name,
      region: course.region,
      type: course.type,
      expectedKm: course.expectedKm,
      km: Math.round(km * 1000) / 1000,
      coords,
    });
  }
  // 코스 하나를 한 줄로(diff를 읽을 수 있게)
  const head = `{\n  "attribution": ${JSON.stringify(ATTRIBUTION)},\n  "generatedAt": ${JSON.stringify(new Date().toISOString())},\n  "courses": [\n`;
  fs.writeFileSync(ROUTES_PATH, head + out.map((r) => '    ' + JSON.stringify(r)).join(',\n') + '\n  ]\n}\n');
  console.log(`${path.basename(ROUTES_PATH)}: ${out.length}개 코스`);
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}

module.exports = { haversineM, lineLengthM, routingPoints, osrmUrl, toCoords, densify, parseArgs };
