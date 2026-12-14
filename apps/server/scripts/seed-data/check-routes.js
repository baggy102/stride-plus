// 코스 경로 자동 검사(시드 데이터 Phase 2). courses.json(연구 기록)과 routes.json(경로)을 check-reference.json(경계·하천·다리)에 대어 본다.
// 네트워크를 쓰지 않는다. 실패한 코스가 있으면 종료 코드 1
// 검사 7가지(요청받은 6가지 + 되짚기 검사):
//   1 length   길이가 expectedKm의 ±15% 안(왕복 코스는 편도 km×2를 왕복 expectedKm와 비교)
//   2 inside   모든 좌표가 서울특별시·경기도 경계 안(OSM 경계를 단순화한 다각형)
//   3 gaps     이웃한 두 점 사이가 150m 이하(직선으로 건너뛴 곳이 없다)
//   4 detour   경로 길이 / 웨이포인트를 직선으로 이은 길이 < 2.0(루프는 출발점으로 돌아오는 직선까지)
//   5 waypoints 웨이포인트가 서로 몇 km 안에 모여 있고(가장 가까운 다른 웨이포인트 2.5km 이내, 중심에서 max(3km, 편도 길이×0.6) 이내),
//              경로에서 150m 안에 있고, 역지오코딩한 시·구(area)가 region 또는 regionsCrossed에 든다
//   6 bridges  한강·주요 하천(중랑천·안양천·탄천·왕숙천) 중심선을 건너는 곳마다 300m 안에 OSM 다리(또는 하천 위 역사의 보행 통로)가 있다
//   7 spikes   (덧붙인 검사) 경로가 꺾여 같은 길을 60m 넘게 되짚는 곳이 없다(막다른 길로 들어갔다 나오는 가시 모양)
// 사용: node scripts/seed-data/check-routes.js [--json=<결과 파일>] [--only=<id,...>] [--set=<묶음>]
//       --set=gg2면 courses-gg2.json·routes-gg2.json을 검사한다(sets.js)
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { setPaths } = require('./sets');

const DIR = __dirname;
const LENGTH_TOLERANCE = 0.15;
const MAX_GAP_M = 150;
const MAX_DETOUR = 2.0;
const NEAREST_WAYPOINT_M = 2500;
const CENTROID_MIN_M = 3000;
const CENTROID_FACTOR = 0.6;
const WAYPOINT_TO_ROUTE_M = 150;
const BRIDGE_RADIUS_M = 300;
const LOOP_CLOSE_M = 30;
const MAX_SPIKE_M = 60;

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

// 지역 평면 좌표(m). 수도권 범위에서는 충분히 정확하다
function planar(lat0) {
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180);
  const ky = 110540;
  return (p) => [p[0] * kx, p[1] * ky];
}

function pointSegmentM(p, a, b, toXY) {
  const [px, py] = toXY(p);
  const [ax, ay] = toXY(a);
  const [bx, by] = toXY(b);
  const dx = bx - ax;
  const dy = by - ay;
  const L2 = dx * dx + dy * dy;
  const t = L2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L2)) : 0;
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

function pointLineM(p, line, toXY) {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) best = Math.min(best, pointSegmentM(p, line[i - 1], line[i], toXY));
  if (line.length === 1) best = haversineM(p, line[0]);
  return best;
}

function pointInRing(p, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// GeoJSON Polygon/MultiPolygon 좌표 배열 안인가(구멍 포함)
function pointInPolygons(p, polygons) {
  return polygons.some((poly) => pointInRing(p, poly[0]) && !poly.slice(1).some((hole) => pointInRing(p, hole)));
}

// 두 선분의 교점(없으면 null)
function segmentIntersection(a, b, c, d) {
  const r = [b[0] - a[0], b[1] - a[1]];
  const s = [d[0] - c[0], d[1] - c[1]];
  const den = r[0] * s[1] - r[1] * s[0];
  if (den === 0) return null;
  const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den;
  const u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return [a[0] + t * r[0], a[1] + t * r[1]];
}

function bboxOf(line) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of line) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return [minX, minY, maxX, maxY];
}

function bboxOverlap(a, b, pad = 0) {
  return a[0] - pad <= b[2] && b[0] - pad <= a[2] && a[1] - pad <= b[3] && b[1] - pad <= a[3];
}

// 경로가 하천 중심선을 건너는 점들. 가까운 교점(80m 안)은 하나로 친다
function crossings(coords, river) {
  const out = [];
  const rb = bboxOf(coords);
  for (const line of river.lines) {
    if (!bboxOverlap(rb, bboxOf(line), 0.001)) continue;
    for (let i = 1; i < coords.length; i++) {
      const sb = bboxOf([coords[i - 1], coords[i]]);
      for (let j = 1; j < line.length; j++) {
        if (!bboxOverlap(sb, bboxOf([line[j - 1], line[j]]))) continue;
        const x = segmentIntersection(coords[i - 1], coords[i], line[j - 1], line[j]);
        if (x && !out.some((o) => haversineM(o.p, x) < 80)) out.push({ river: river.name, p: x, index: i });
      }
    }
  }
  return out;
}

// 되짚기(스파이크): 경로가 꺾여 왔던 길을 그대로 되돌아가는 구간의 가장 긴 길이(m)와 꺾이는 점 번호.
// 꺾이는 점(방향이 165° 넘게 바뀌는 점)에서 앞으로 10m씩 가며, 그 점이 꺾인 점 이전 경로에서 15m 안인 동안을 센다
function maxSpikeM(coords) {
  const toXY = planar(coords[0][1]);
  const xy = coords.map(toXY);
  const cum = [0];
  for (let i = 1; i < xy.length; i++) cum.push(cum[i - 1] + Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]));
  const at = (s) => {
    let i = 1;
    while (i < xy.length - 1 && cum[i] < s) i++;
    const f = (s - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1);
    return [xy[i - 1][0] + (xy[i][0] - xy[i - 1][0]) * f, xy[i - 1][1] + (xy[i][1] - xy[i - 1][1]) * f];
  };
  const segDist = (p, a, b) => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const L2 = dx * dx + dy * dy;
    const t = L2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2)) : 0;
    return Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t);
  };
  let worst = { len: 0, index: -1 };
  for (let i = 1; i < xy.length - 1; i++) {
    const v1 = [xy[i - 1][0] - xy[i][0], xy[i - 1][1] - xy[i][1]];
    const v2 = [xy[i + 1][0] - xy[i][0], xy[i + 1][1] - xy[i][1]];
    const n1 = Math.hypot(...v1);
    const n2 = Math.hypot(...v2);
    if (!n1 || !n2) continue;
    if ((v1[0] * v2[0] + v1[1] * v2[1]) / (n1 * n2) < Math.cos((15 * Math.PI) / 180)) continue;
    let len = 0;
    for (let s = 10; cum[i] + s <= cum[cum.length - 1] && s <= 2000; s += 10) {
      const p = at(cum[i] + s);
      let near = Infinity;
      for (let j = i; j > 0 && cum[i] - cum[j - 1] <= s + 200; j--) near = Math.min(near, segDist(p, xy[j - 1], xy[j]));
      if (near > 15) break;
      len = s;
    }
    if (len > worst.len) worst = { len, index: i };
  }
  return worst;
}

function routingPoints(course) {
  const pts = course.waypoints.map((w) => [w.lng, w.lat]);
  return course.type === 'loop' ? [...pts, pts[0]] : pts;
}

function areaMatches(area, regions) {
  // region 예: '서울 서대문구', '경기 수원시 영통구'. area 예: '서울특별시 서대문구', '경기도 수원시 영통구'
  const norm = (s) => s.replace('서울특별시', '서울').replace('경기도', '경기').trim();
  const a = norm(area);
  return regions.some((r) => {
    const parts = norm(r).split(/\s+/);
    // 시·군·구 단위까지 일치(구가 있으면 구까지)
    return parts.every((part) => a.includes(part));
  });
}

function checkCourse(course, route, ref) {
  const res = { id: course.id, checks: {}, crossings: [] };
  const coords = route.coords;
  const toXY = planar(coords[0][1]);
  const lengthM = lineLengthM(coords);

  // 1 length
  const effectiveKm = (route.type === 'out_and_back' ? 2 : 1) * (lengthM / 1000);
  const diff = (effectiveKm - course.expectedKm) / course.expectedKm;
  res.checks.length = { pass: Math.abs(diff) <= LENGTH_TOLERANCE, km: +effectiveKm.toFixed(2), expectedKm: course.expectedKm, diffPct: +(diff * 100).toFixed(1) };
  if (Math.abs(route.km - lengthM / 1000) > 0.01) res.checks.length = { ...res.checks.length, pass: false, note: 'routes.json km와 좌표 길이가 다르다' };

  // 2 inside
  const outside = coords.filter((p) => !pointInPolygons(p, ref.boundary.polygons));
  res.checks.inside = { pass: outside.length === 0, outside: outside.length };

  // 3 gaps (+ 루프는 끝 점이 출발점에서 30m 안)
  let maxGap = 0;
  let maxGapAt = -1;
  for (let i = 1; i < coords.length; i++) {
    const g = haversineM(coords[i - 1], coords[i]);
    if (g > maxGap) { maxGap = g; maxGapAt = i; }
  }
  res.checks.gaps = { pass: maxGap <= MAX_GAP_M, maxGapM: Math.round(maxGap), at: maxGapAt };
  if (route.type === 'loop') {
    const close = haversineM(coords[0], coords[coords.length - 1]);
    res.checks.gaps.loopCloseM = Math.round(close);
    if (close > LOOP_CLOSE_M) res.checks.gaps.pass = false;
  }

  // 4 detour
  const chainM = lineLengthM(routingPoints(course));
  const ratio = lengthM / Math.max(chainM, 1);
  res.checks.detour = { pass: ratio < MAX_DETOUR, ratio: +ratio.toFixed(2) };

  // 5 waypoints
  const wps = course.waypoints.map((w) => [w.lng, w.lat]);
  const centroid = [wps.reduce((s, p) => s + p[0], 0) / wps.length, wps.reduce((s, p) => s + p[1], 0) / wps.length];
  const centroidLimit = Math.max(CENTROID_MIN_M, CENTROID_FACTOR * lengthM);
  const regions = [course.region, ...(course.regionsCrossed || [])];
  const problems = [];
  course.waypoints.forEach((w, i) => {
    const p = wps[i];
    const others = wps.filter((_, j) => j !== i);
    const nearest = Math.min(...others.map((q) => haversineM(p, q)));
    if (others.length && nearest > NEAREST_WAYPOINT_M) problems.push(`${i + 1} ${w.name}: 가장 가까운 웨이포인트 ${Math.round(nearest)}m`);
    const fromCentroid = haversineM(p, centroid);
    if (fromCentroid > centroidLimit) problems.push(`${i + 1} ${w.name}: 중심에서 ${Math.round(fromCentroid)}m`);
    const toRoute = pointLineM(p, coords, toXY);
    if (toRoute > WAYPOINT_TO_ROUTE_M) problems.push(`${i + 1} ${w.name}: 경로에서 ${Math.round(toRoute)}m`);
    if (!w.area) problems.push(`${i + 1} ${w.name}: area 없음`);
    else if (!areaMatches(w.area, regions)) problems.push(`${i + 1} ${w.name}: ${w.area}는 ${regions.join('/')} 밖`);
  });
  res.checks.waypoints = { pass: problems.length === 0, problems };

  // 6 bridges
  const crosses = ref.rivers.flatMap((river) => crossings(coords, river));
  for (const x of crosses) {
    let best = { d: Infinity, name: null };
    for (const b of ref.bridges) {
      const d = Math.min(...b.lines.map((l) => pointLineM(x.p, l, toXY)));
      if (d < best.d) best = { d, name: b.name };
    }
    res.crossings.push({ river: x.river, p: [+x.p[0].toFixed(6), +x.p[1].toFixed(6)], bridge: best.name, bridgeM: Math.round(best.d), ok: best.d <= BRIDGE_RADIUS_M });
  }
  res.checks.bridges = { pass: res.crossings.every((c) => c.ok), crossings: res.crossings.length, bad: res.crossings.filter((c) => !c.ok).length };

  // 7 spikes
  const spike = maxSpikeM(coords);
  res.checks.spikes = { pass: spike.len <= MAX_SPIKE_M, maxSpikeM: spike.len, at: spike.index >= 0 ? coords[spike.index] : null };

  res.failed = Object.entries(res.checks).filter(([, v]) => !v.pass).map(([k]) => k);
  res.pass = res.failed.length === 0;
  return res;
}

function main() {
  const args = process.argv.slice(2);
  const jsonOut = (args.find((a) => a.startsWith('--json=')) || '').slice(7);
  const only = (args.find((a) => a.startsWith('--only=')) || '').slice(7).split(',').filter(Boolean);
  const setArg = args.find((a) => a.startsWith('--set='));
  const { coursesPath, routesPath } = setPaths(setArg ? setArg.slice(6) : undefined, DIR);
  const courses = JSON.parse(fs.readFileSync(coursesPath, 'utf8')).courses;
  const routes = JSON.parse(fs.readFileSync(routesPath, 'utf8')).courses;
  const ref = JSON.parse(fs.readFileSync(path.join(DIR, 'check-reference.json'), 'utf8'));
  const results = [];
  for (const course of courses) {
    if (only.length && !only.includes(course.id)) continue;
    const route = routes.find((r) => r.id === course.id);
    if (!route) { results.push({ id: course.id, pass: false, failed: ['missing'], checks: {} }); continue; }
    results.push(checkCourse(course, route, ref));
  }
  const names = ['length', 'inside', 'gaps', 'detour', 'waypoints', 'bridges', 'spikes'];
  for (const r of results) {
    const c = r.checks;
    const line = [
      r.pass ? 'PASS' : 'FAIL',
      r.id.padEnd(34),
      c.length ? `${String(c.length.km).padStart(6)}km/${String(c.length.expectedKm).padStart(5)} (${c.length.diffPct > 0 ? '+' : ''}${c.length.diffPct}%)` : '',
      c.gaps ? `gap ${c.gaps.maxGapM}m` : '',
      c.detour ? `detour ${c.detour.ratio}` : '',
      c.bridges ? `cross ${c.bridges.crossings}` : '',
      c.spikes ? `spike ${c.spikes.maxSpikeM}m` : '',
      r.failed.length ? `<- ${r.failed.join(',')}` : '',
    ].join('  ');
    console.log(line);
    if (c.waypoints && !c.waypoints.pass) c.waypoints.problems.forEach((p) => console.log(`      waypoint ${p}`));
    for (const x of r.crossings || []) if (!x.ok) console.log(`      crossing ${x.river} at ${x.p.join(',')}: 가장 가까운 다리 ${x.bridge} ${x.bridgeM}m`);
  }
  const summary = Object.fromEntries(names.map((n) => [n, results.filter((r) => r.checks[n]?.pass).length]));
  console.log(`\n${results.filter((r) => r.pass).length}/${results.length} 코스 통과. 검사별 통과: ${names.map((n) => `${n} ${summary[n]}`).join(', ')}`);
  if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify({ summary, courses: results }, null, 2));
  process.exitCode = results.every((r) => r.pass) ? 0 : 1;
}

if (require.main === module) main();

module.exports = { checkCourse, crossings, pointInPolygons, segmentIntersection, areaMatches, haversineM, lineLengthM, maxSpikeM };
