// 서울·경기 실제 러닝 코스(scripts/seed-data/courses-seoul-gyeonggi.json) 위에 운영자 계정의 더미 러닝을 넣는다.
// - 코스 선: 공개 자료(지자체·기사·추천 글)로 조사한 코스를 Overture Maps 길(OpenStreetMap 파생, ODbL) 위로 길찾기해 그렸다.
//   다른 러닝 앱의 기록(GPX)은 쓰지 않았다. 출처는 코스마다 sources에 있다
// - 기록은 더미: 출발점·방향·바퀴 수·페이스·GPS 흔들림·날짜를 시드 고정 난수로 만든다(같은 시드·같은 날이면 결과가 같다)
// - 날짜는 35일 넘게~90일 안 된 과거: NEW(최근 7일 + 직전 28일 = 35일)·밀도(최근 7일) 계산에 섞이지 않는다.
//   지도 마커는 기간 조건이 없어 그대로 보인다
// - 운영자(role operator) 계정에만 넣는다(지도에 S 배지). 러닝마다 포스트를 만들어 응원이 된다
// - 러닝·포스트 문서에는 더미 표시를 남기지 않는다(상세 API가 문서를 그대로 돌려준다). 넣은 id는 seedbatches 컬렉션에
//   배치 이름으로 적어 두고, --rollback은 거기 적힌 문서만 지운다. 같은 배치 이름·같은 시드가 있으면 넣지 않는다
// - 기준 지표 N1(scripts/n1-weekly.js)은 seedbatches에 적힌 포스트를 세지 않는다
// - startPublic은 서버와 같은 코드(빌드된 dist/runs/start-point.js)로 계산한다. 그래서 먼저 빌드한다
// - 좌표는 로그에 찍지 않는다
// 사용: pnpm --filter @stride/server build
//       node scripts/seed-courses.js --email=<운영자 이메일> --dry-run   (읽기만, 무엇을 넣을지 센다)
//       node scripts/seed-courses.js --email=<운영자 이메일>
//       node scripts/seed-courses.js --rollback [--dry-run]               (이 배치의 러닝·포스트를 지운다)
//       옵션: --batch=courses-sg-v1  --seed=20261208  --courses=<코스 파일>  (MONGODB_URI가 없으면 로컬 DB)
//       모르는 옵션·값 없는 옵션은 거절한다(오타로 --dry-run이 빠져 실제로 넣는 일이 없게)
const path = require('node:path');
const fs = require('node:fs');

const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/stride-plus';
const COURSES_FILE = path.join(__dirname, 'seed-data/courses-seoul-gyeonggi.json');
const DEFAULT_BATCH = 'courses-sg-v1';
const DEFAULT_SEED = 20261208;

// 앱 기록 간격(위치 갱신 3초·5m, apps/mobile/src/store/run.ts)과 비슷하게 3초 안팎마다 한 점
const SAMPLE_SEC = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
const KST_MS = 9 * 60 * 60 * 1000;
// 넣은 러닝의 나이(지금 - createdAt)는 MIN_DAYS_AGO일 초과, MAX_DAYS_AGO일 미만
const MIN_DAYS_AGO = 35;
const MAX_DAYS_AGO = 90;
const MAX_RUN_M = 21100;
// 페이스(초/km) 범위: 기준 페이스와 km마다의 페이스 모두 이 안으로 자른다
const PACE_MIN = 270;
const PACE_MAX = 435;
const BATCHES = 'seedbatches';
// 서울·경기(인천 일부가 겹친다 — 코스는 조사 단계에서 서울·경기만 골랐다)
const REGION = { lngMin: 126.5, lngMax: 127.9, latMin: 36.85, latMax: 38.32 };
const COURSE_TYPES = new Set(['loop', 'out-and-back', 'point-to-point']);

class SeedError extends Error {}

// ── 난수(시드 고정) ─────────────────────────────
function mulberry32(a) {
  return function next() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(text) {
  let h = 2166136261;
  for (const ch of text) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function makeRandom(seed, key) {
  const next = mulberry32((seed ^ hashString(key)) >>> 0);
  const between = (a, b) => a + (b - a) * next();
  return {
    next,
    between,
    int: (a, b) => Math.floor(between(a, b + 1)),
    chance: (p) => next() < p,
    normal: () => {
      let u = 0;
      while (u === 0) u = next();
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * next());
    },
  };
}

// ── 거리·보간 ─────────────────────────────
function haversineM([lng1, lat1], [lng2, lat2]) {
  const r = (d) => (d * Math.PI) / 180;
  const a = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lng2 - lng1) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(a));
}

function cumulative(coords) {
  const cum = [0];
  for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + haversineM(coords[i - 1], coords[i]));
  return cum;
}

const lengthM = (coords) => cumulative(coords).at(-1);

// 누적 거리 d(m) 지점의 좌표
function pointAt(coords, cum, d) {
  if (d <= 0) return coords[0];
  if (d >= cum.at(-1)) return coords.at(-1);
  let lo = 0;
  let hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= d) lo = mid;
    else hi = mid;
  }
  const span = cum[hi] - cum[lo];
  const k = span > 0 ? (d - cum[lo]) / span : 0;
  return [coords[lo][0] + (coords[hi][0] - coords[lo][0]) * k, coords[lo][1] + (coords[hi][1] - coords[lo][1]) * k];
}

// from~to(m) 구간의 꺾은선(양 끝은 보간한 점)
function slice(coords, cum, from, to) {
  const out = [pointAt(coords, cum, from)];
  for (let i = 0; i < coords.length; i++) if (cum[i] > from && cum[i] < to) out.push(coords[i]);
  out.push(pointAt(coords, cum, to));
  return out;
}

// 고리를 start(m)에서 출발해 total(m)만큼 돈다(여러 바퀴면 이어 붙인다)
function walkRing(ring, cum, start, total) {
  const lap = cum.at(-1);
  const out = [];
  let at = start;
  let left = total;
  while (left > 0.5) {
    const run = Math.min(left, lap - at);
    const part = slice(ring, cum, at, at + run);
    out.push(...(out.length ? part.slice(1) : part));
    left -= run;
    at = 0;
  }
  return out;
}

const closeRing = (coords) => (haversineM(coords[0], coords.at(-1)) > 1 ? [...coords, coords[0]] : coords);

// ── 코스 → 러닝 경로(더미) ─────────────────────────────
// 코스 위 어디서 출발해 어느 방향으로, 얼마나 달렸는지 정한다. 돌려주는 선은 아직 흔들림이 없다.
// 고리는 출발점·방향만 바꾸고 바퀴는 다 돈다(설명의 「한 바퀴」·「두 바퀴」가 실제와 맞게). 왕복·편도는 양 끝을 조금씩 줄인다
function plannedPath(course, r) {
  if (course.type === 'loop') {
    const ring = r.chance(0.5) ? closeRing(course.coordinates).slice().reverse() : closeRing(course.coordinates);
    const cum = cumulative(ring);
    const lap = cum.at(-1);
    const wanted = lap < 3000 ? r.int(1, 3) : lap < 6000 ? r.int(1, 2) : 1;
    const laps = Math.max(1, Math.min(wanted, Math.floor(MAX_RUN_M / lap)));
    return { coords: walkRing(ring, cum, r.between(0, lap), Math.min(MAX_RUN_M, lap * laps)), laps };
  }
  const line = r.chance(course.type === 'out-and-back' ? 0.25 : 0.3) ? course.coordinates.slice().reverse() : course.coordinates;
  const cum = cumulative(line);
  const total = cum.at(-1);
  if (course.type === 'out-and-back') {
    const from = r.between(0, 0.1) * total;
    const turn = Math.min(r.between(0.85, 1) * total, from + MAX_RUN_M / 2);
    const back = Math.min(r.between(0, 0.1) * total, turn - 200);
    const out = slice(line, cum, from, turn);
    const ret = slice(line, cum, back, turn).reverse();
    return { coords: [...out, ...ret.slice(1)], laps: 1 };
  }
  const from = r.between(0, 0.05) * total;
  const to = Math.min(r.between(0.95, 1) * total, from + MAX_RUN_M);
  return { coords: slice(line, cum, from, to), laps: 1 };
}

const LAP_WORDS = ['', '한', '두', '세'];

// 「…한 바퀴」 코스를 두 바퀴 돌았으면 「…두 바퀴」, 이름에 바퀴가 없으면 「 · 2바퀴」를 붙인다
function describe(name, laps) {
  if (laps <= 1) return name;
  if (name.includes('한 바퀴')) return name.replace('한 바퀴', `${LAP_WORDS[laps] ?? laps} 바퀴`);
  return `${name} · ${laps}바퀴`;
}

const clampPace = (p) => Math.min(PACE_MAX, Math.max(PACE_MIN, p));

const round6 = (v) => Math.round(v * 1e6) / 1e6;

// 3초 안팎마다 한 점. km마다 조금씩 다른 페이스, 2m 남짓 흔들리는 GPS(직전 오차를 이어받는 잡음)
function timedTrack(path, r) {
  const cum = cumulative(path);
  const total = cum.at(-1);
  const basePace = clampPace(345 + r.normal() * 38);
  const fade = r.between(0, 0.006);
  const paces = Array.from({ length: Math.ceil(total / 1000) + 1 }, (_, km) => clampPace(basePace * (1 + r.normal() * 0.03 + km * fade)));
  const coordinates = [];
  const routeTimes = [];
  let ex = 0;
  let ey = 0;
  const push = (d, t) => {
    const [lng, lat] = pointAt(path, cum, d);
    ex = 0.85 * ex + r.normal() * 1.2;
    ey = 0.85 * ey + r.normal() * 1.2;
    coordinates.push([round6(lng + ex / (111320 * Math.cos((lat * Math.PI) / 180))), round6(lat + ey / 110540)]);
    routeTimes.push(Math.round(t * 10) / 10);
  };
  let d = 0;
  let t = 0;
  push(0, 0);
  while (d < total - 0.01) {
    const speed = 1000 / paces[Math.floor(d / 1000)];
    const next = Math.min(total, d + speed * SAMPLE_SEC * (1 + r.normal() * 0.05));
    t += (next - d) / speed;
    d = next;
    push(d, t);
  }
  return { coordinates, routeTimes, elapsedSeconds: Math.floor(t) };
}

// 새벽(06:00~08:30)이나 저녁(19:00~21:30) KST에 출발. 달력 날짜는 37~89일 전에서 고른다:
// 출발 시각이 지금 시각보다 하루 가까이 이르거나 늦을 수 있고 달린 시간이 더해지므로, 나이는 약 35.9~89.9일이 된다(MIN·MAX 안)
function startTime(r, now) {
  const kst = new Date(now + KST_MS);
  const daysAgo = r.int(MIN_DAYS_AGO + 2, MAX_DAYS_AGO - 1);
  const minute = r.chance(0.6) ? r.int(6 * 60, 8 * 60 + 30) : r.int(19 * 60, 21 * 60 + 30);
  return Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate() - daysAgo, 0, minute) - KST_MS;
}

// 코스마다 2~4개. 같은 seed·같은 now면 같은 결과
function buildRuns(courses, { seed = DEFAULT_SEED, now = Date.now() } = {}) {
  const runs = [];
  for (const course of courses) {
    const count = makeRandom(seed, `${course.id}#count`).int(2, 4);
    for (let n = 0; n < count; n++) {
      const r = makeRandom(seed, `${course.id}#${n}`);
      const { coords, laps } = plannedPath(course, r);
      const { coordinates, routeTimes, elapsedSeconds } = timedTrack(coords, r);
      const distanceKm = lengthM(coordinates) / 1000;
      const createdAt = new Date(startTime(r, now) + elapsedSeconds * 1000 + r.int(30, 240) * 1000);
      // 날짜 범위는 NEW·밀도 계산에서 빠지는 근거라 한 번 더 확인한다
      const age = now - createdAt.getTime();
      if (!(age > MIN_DAYS_AGO * DAY_MS && age < MAX_DAYS_AGO * DAY_MS)) throw new SeedError(`date_out_of_range: ${course.id}#${n}`);
      runs.push({
        courseId: course.id,
        coordinates,
        routeTimes,
        distanceKm,
        paceSecPerKm: elapsedSeconds / distanceKm,
        description: describe(course.name, laps),
        createdAt,
      });
    }
  }
  return runs;
}

// ── 코스 파일 ─────────────────────────────
function validateCourses(courses) {
  if (!Array.isArray(courses) || courses.length === 0) throw new SeedError('courses_empty');
  const ids = new Set();
  for (const c of courses) {
    if (!c.id || ids.has(c.id)) throw new SeedError(`course_id_invalid: ${c.id}`);
    ids.add(c.id);
    if (!COURSE_TYPES.has(c.type)) throw new SeedError(`course_type_invalid: ${c.id}`);
    if (!c.name || typeof c.name !== 'string') throw new SeedError(`course_name_invalid: ${c.id}`);
    if (!Array.isArray(c.coordinates) || c.coordinates.length < 2) throw new SeedError(`course_coordinates_invalid: ${c.id}`);
    for (const p of c.coordinates) {
      const [lng, lat] = p;
      if (!(lng >= REGION.lngMin && lng <= REGION.lngMax && lat >= REGION.latMin && lat <= REGION.latMax)) {
        throw new SeedError(`course_outside_region: ${c.id}`);
      }
    }
    if (lengthM(c.coordinates) < 1000) throw new SeedError(`course_too_short: ${c.id}`);
  }
  return courses;
}

function loadCourses(file = COURSES_FILE) {
  return validateCourses(JSON.parse(fs.readFileSync(file, 'utf8')).courses);
}

// ── DB ─────────────────────────────
function summarize(runs) {
  const km = runs.reduce((s, r) => s + r.distanceKm, 0);
  const times = runs.map((r) => r.createdAt.getTime());
  return {
    courses: new Set(runs.map((r) => r.courseId)).size,
    runs: runs.length,
    totalKm: Math.round(km * 10) / 10,
    from: new Date(Math.min(...times)).toISOString(),
    to: new Date(Math.max(...times)).toISOString(),
  };
}

// db: MongoDB 드라이버 Db(또는 같은 모양의 가짜). newId: ObjectId 생성. startPublic: 서버와 같은 시작점 계산
async function seed(db, { email, batch = DEFAULT_BATCH, seed: seedValue = DEFAULT_SEED, now = Date.now(), dryRun = false, courses, newId, startPublic, log = () => {} }) {
  const tag = dryRun ? '[dry-run] ' : '';
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) throw new SeedError('email_required');
  const user = await db.collection('users').findOne({ email: normalized }, { projection: { role: 1 } });
  if (!user) throw new SeedError('operator_not_found');
  if (user.role !== 'operator') throw new SeedError('not_operator');
  // 같은 이름이나 같은 시드(같은 경로가 또 들어간다)의 배치가 있으면 넣지 않는다
  const clash = await db.collection(BATCHES).findOne({ $or: [{ _id: batch }, { seed: seedValue }] });
  if (clash) {
    throw new SeedError(
      clash._id === batch
        ? `batch_exists: ${batch} — 다시 넣으려면 --rollback 먼저`
        : `seed_already_used: ${seedValue} (배치 ${clash._id}) — 다른 --seed를 쓰거나 그 배치를 --rollback`,
    );
  }

  const runs = buildRuns(courses, { seed: seedValue, now });
  const summary = summarize(runs);
  log(`${tag}배치 ${batch}: 코스 ${summary.courses}개, 러닝 ${summary.runs}개, 합계 ${summary.totalKm}km, ${summary.from} ~ ${summary.to}`);
  if (dryRun) return { ...summary, inserted: 0 };

  const runDocs = runs.map((run) => ({
    _id: newId(),
    userId: user._id,
    route: { type: 'LineString', coordinates: run.coordinates },
    startPublic: startPublic(run.coordinates),
    routeTimes: run.routeTimes,
    distanceKm: run.distanceKm,
    paceSecPerKm: run.paceSecPerKm,
    routeImageUrl: '',
    photoUrls: [],
    description: run.description,
    createdAt: run.createdAt,
    updatedAt: run.createdAt,
    __v: 0,
  }));
  const postDocs = runDocs.map((run) => ({
    _id: newId(),
    runId: run._id,
    userId: user._id,
    likes: [],
    cheerLog: [],
    createdAt: run.createdAt,
    updatedAt: run.createdAt,
    __v: 0,
  }));
  // 배치 기록 → 포스트 → 러닝 순서. 중간에 실패해도 --rollback이 지울 id가 먼저 남고, 포스트 없는 러닝(응원 404)은 생기지 않는다
  await db.collection(BATCHES).insertOne({
    _id: batch,
    seed: seedValue,
    userId: user._id,
    runIds: runDocs.map((d) => d._id),
    postIds: postDocs.map((d) => d._id),
    courses: summary.courses,
    createdAt: new Date(now),
  });
  await db.collection('posts').insertMany(postDocs, { ordered: true });
  await db.collection('runs').insertMany(runDocs, { ordered: true });
  log(`끝: 러닝 ${runDocs.length}개, 포스트 ${postDocs.length}개 넣음 (중간에 실패했으면 --rollback으로 지운다)`);
  return { ...summary, inserted: runDocs.length };
}

// seedbatches에 적힌 이 배치의 러닝·포스트만 지우고, 배치 기록도 지운다
async function rollback(db, { batch = DEFAULT_BATCH, dryRun = false, log = () => {} }) {
  const tag = dryRun ? '[dry-run] ' : '';
  const record = await db.collection(BATCHES).findOne({ _id: batch });
  if (!record) {
    log(`${tag}배치 ${batch} 기록이 없다 — 지울 것 없음`);
    return { runs: 0, posts: 0, deletedRuns: 0, deletedPosts: 0 };
  }
  const runFilter = { _id: { $in: record.runIds }, userId: record.userId };
  const postFilter = { $or: [{ _id: { $in: record.postIds } }, { runId: { $in: record.runIds } }] };
  const runs = await db.collection('runs').countDocuments(runFilter);
  const posts = await db.collection('posts').countDocuments(postFilter);
  log(`${tag}배치 ${batch}: 러닝 ${runs}개, 포스트 ${posts}개`);
  if (dryRun) return { runs, posts, deletedRuns: 0, deletedPosts: 0 };
  const deletedRuns = (await db.collection('runs').deleteMany(runFilter)).deletedCount;
  const deletedPosts = (await db.collection('posts').deleteMany(postFilter)).deletedCount;
  await db.collection(BATCHES).deleteOne({ _id: batch });
  log(`끝: 러닝 ${deletedRuns}개, 포스트 ${deletedPosts}개 지움`);
  return { runs, posts, deletedRuns, deletedPosts };
}

// 옵션 검사: 모르는 옵션, 값이 있어야 하는데 없는 옵션(--courses <파일>처럼 띄어 쓴 것 포함), 틀린 시드는 거절한다
const FLAGS = { 'dry-run': false, rollback: false, email: true, batch: true, seed: true, courses: true };

function parseArgs(argv) {
  const out = {};
  for (const a of argv) {
    const m = /^--([a-z-]+)(?:=(.*))?$/s.exec(a);
    if (!m || !(m[1] in FLAGS)) throw new SeedError(`unknown_argument: ${a}`);
    const takesValue = FLAGS[m[1]];
    if (!takesValue && m[2] !== undefined) throw new SeedError(`unexpected_value: ${a}`);
    if (takesValue && !m[2]) throw new SeedError(`missing_value: --${m[1]}=…`);
    out[m[1]] = takesValue ? m[2] : true;
  }
  if (out.seed !== undefined) {
    if (!/^\d{1,9}$/.test(out.seed)) throw new SeedError(`seed_invalid: ${out.seed}`);
    out.seed = Number(out.seed);
  }
  return out;
}

function loadStartPublic() {
  try {
    return require(path.join(__dirname, '../dist/runs/start-point')).startPublic;
  } catch {
    console.error('dist/runs/start-point.js가 없다. 먼저 빌드한다: pnpm --filter @stride/server build');
    process.exit(1);
  }
}

if (require.main === module) {
  const fail = (e) => {
    console.error(e instanceof SeedError ? `중단: ${e.message}` : e);
    process.exit(e instanceof SeedError ? 2 : 1);
  };
  let args;
  let courses;
  try {
    args = parseArgs(process.argv.slice(2));
    // 코스 파일은 DB에 붙기 전에 읽고 검사한다
    if (!args.rollback) courses = loadCourses(args.courses || COURSES_FILE);
  } catch (e) {
    fail(e instanceof SeedError ? e : new SeedError(`courses_unreadable: ${e.message}`));
  }
  const batch = args.batch || DEFAULT_BATCH;
  const dryRun = Boolean(args['dry-run']);
  const mongoose = require('mongoose');
  mongoose
    .connect(uri)
    .then(async () => {
      const db = mongoose.connection.db;
      if (args.rollback) {
        await rollback(db, { batch, dryRun, log: console.log });
      } else {
        await seed(db, {
          email: args.email,
          batch,
          seed: args.seed ?? DEFAULT_SEED,
          dryRun,
          courses,
          newId: () => new mongoose.Types.ObjectId(),
          startPublic: loadStartPublic(),
          log: console.log,
        });
      }
      await mongoose.disconnect();
      process.exit(0);
    })
    .catch(fail);
}

module.exports = {
  buildRuns,
  validateCourses,
  loadCourses,
  seed,
  rollback,
  parseArgs,
  lengthM,
  SeedError,
  BATCHES,
  DEFAULT_BATCH,
  MIN_DAYS_AGO,
  MAX_DAYS_AGO,
  MAX_RUN_M,
  PACE_MIN,
  PACE_MAX,
};
