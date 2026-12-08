// 서울·경기 실제 러닝 코스(scripts/seed-data/courses-seoul-gyeonggi.json) 위에 운영자 계정의 더미 러닝을 넣는다.
// - 코스 선: 공개 자료(지자체·기사·추천 글)로 조사한 코스를 Overture Maps 길(OpenStreetMap 파생, ODbL) 위로 길찾기해 그렸다.
//   다른 러닝 앱의 기록(GPX)은 쓰지 않았다. 출처는 코스마다 sources에 있다.
//   코스 선 형식: loop는 닫힌 고리(처음·끝 점이 100m 안), out-and-back은 출발→반환점 한쪽만, point-to-point는 출발→도착
// - 기록은 더미: 출발점·방향·바퀴 수·페이스·GPS 흔들림·날짜를 시드 고정 난수로 만든다(같은 시드·같은 날이면 결과가 같다)
// - 날짜는 35일 넘게~180일 안 된 과거: NEW(최근 7일 + 직전 28일 = 35일)·밀도(최근 7일) 계산에 섞이지 않는다.
//   지도 마커는 기간 조건이 없어 그대로 보인다. 러닝끼리, 그리고 운영자의 기존 러닝과 시간이 겹치지 않게
//   날짜·시간대(하루 하나부터, 새벽·저녁, 모자라면 점심)를 나눠 준다
// - 운영자(role operator) 계정에만 넣는다(지도에 S 배지). 러닝마다 포스트를 만들어 응원이 된다.
//   운영자 프로필 누적(TOTAL km·러닝 수)과 기록 화면의 「n번째 러닝」에 더미가 더해진다
// - 러닝·포스트 문서에는 더미 표시를 남기지 않는다(상세 API가 문서를 그대로 돌려준다). _id의 시각도 createdAt에 맞춘다.
//   넣은 id는 seedbatches 컬렉션에 배치 이름으로 적어 두고, --rollback은 거기 적힌 운영자 문서만 지운다.
//   같은 배치 이름·같은 시드·이미 넣은 코스가 있으면 넣지 않는다
// - 기준 지표 N1(scripts/n1-weekly.js)은 seedbatches에 적힌 포스트를 세지 않는다
// - startPublic·금칙어 검사는 서버와 같은 코드(빌드된 dist)를 쓴다. 그래서 먼저 빌드한다(dry-run도)
// - 좌표는 로그에 찍지 않는다(DB 오류도 코드만 찍는다)
// 사용: pnpm --filter @stride/server build
//       node scripts/seed-courses.js --email=<운영자 이메일> --dry-run   (읽기만, 무엇을 넣을지 센다)
//       node scripts/seed-courses.js --email=<운영자 이메일>
//       node scripts/seed-courses.js --rollback --batch=<배치> [--dry-run] (그 배치의 러닝·포스트를 지운다. 배치 이름 필수)
//       옵션: --batch=courses-sg-v1  --seed=20261208  --courses=<코스 파일>  (MONGODB_URI가 없으면 로컬 DB)
//       모르는 옵션·값 없는 옵션은 거절한다(오타로 --dry-run이 빠져 실제로 넣는 일이 없게)
const path = require('node:path');
const fs = require('node:fs');

const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/stride-plus';
const COURSES_FILE = path.join(__dirname, 'seed-data/courses-seoul-gyeonggi.json');
const DEFAULT_BATCH = 'courses-sg-v1';
const DEFAULT_SEED = 20261208;
const BATCHES = 'seedbatches';

// 앱 기록 간격(위치 갱신 3초·5m, apps/mobile/src/store/run.ts)과 비슷하게 3초 안팎마다 한 점
const SAMPLE_SEC = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
const KST_MS = 9 * 60 * 60 * 1000;
// 넣은 러닝의 나이(지금 - createdAt)는 MIN_DAYS_AGO일 초과, MAX_DAYS_AGO일 미만
const MIN_DAYS_AGO = 35;
const MAX_DAYS_AGO = 180;
// 러닝 하나의 최대 거리(하프 마라톤 남짓). 이보다 긴 고리·편도 코스는 받지 않는다
const MAX_RUN_M = 21100;
// 페이스(초/km) 범위: 기준 페이스와 km마다의 페이스 모두 이 안으로 자른다
const PACE_MIN = 270;
const PACE_MAX = 435;
// 고리 코스의 처음·끝 점 허용 간격, 왕복 코스(한쪽만)의 처음·끝 최소 간격
const LOOP_GAP_M = 100;
const ONE_WAY_MIN_GAP_M = 150;
// 출발 시간대(KST, 분). 날마다 새벽·저녁 중 하나를 먼저, 그다음 나머지 하나, 모자라면 점심.
// 가장 긴 러닝(하프 × 최저 페이스 ≈ 2.6시간)도 다음 시간대 시작 전에 끝난다
const WINDOWS = [[6 * 60, 8 * 60 + 30], [19 * 60, 21 * 60 + 30], [12 * 60, 13 * 60]];
// 기존 러닝과 겹침 판단: 시간대 칸은 [시작 최소, 시작 최대 + 이 시간]을 차지한다
const SLOT_TAIL_MS = 3 * 60 * 60 * 1000;
// 서울·경기를 덮는 사각형(인천·강원·충남·개성 일부도 걸친다 — 코스는 조사 단계에서 서울·경기만 골랐다)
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
    shuffle: (items) => {
      for (let i = items.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [items[i], items[j]] = [items[j], items[i]];
      }
      return items;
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

// 고리 코스는 처음·끝이 LOOP_GAP_M 안이다(validateCourses). 1m 넘게 떨어져 있으면 처음 점으로 닫는다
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
    return { coords: walkRing(ring, cum, r.between(0, lap), lap * laps), laps };
  }
  const line = r.chance(course.type === 'out-and-back' ? 0.25 : 0.3) ? course.coordinates.slice().reverse() : course.coordinates;
  const cum = cumulative(line);
  const total = cum.at(-1);
  if (course.type === 'out-and-back') {
    const from = r.between(0, 0.1) * total;
    const back = r.between(0, 0.1) * total;
    // 가는 길(turn - from) + 오는 길(turn - back) ≤ MAX_RUN_M
    const turn = Math.min(r.between(0.85, 1) * total, (MAX_RUN_M + from + back) / 2);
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
  if (/한\s?바퀴/.test(name)) return name.replace(/한\s?바퀴/, `${LAP_WORDS[laps] ?? laps} 바퀴`);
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

// 러닝마다 겹치지 않는 출발 칸(날짜 × 시간대)을 하나씩 준다. 날짜는 37~179일 전:
// 출발 시각이 지금 시각보다 하루 가까이 이르거나 늦을 수 있고 달린 시간(최대 약 2.6시간)이 더해지므로
// 나이는 약 36.0~179.8일이 된다(MIN·MAX 안). 시간대가 서로 달라 한 사람이 동시에 두 곳을 달리는 일이 없다.
// busy: 운영자의 기존 러닝 [시작, 끝](ms). 겹치는 칸은 쓰지 않는다
function scheduleStarts(count, seed, now, busy = []) {
  const r = makeRandom(seed, '#schedule');
  const days = [];
  for (let d = MIN_DAYS_AGO + 2; d <= MAX_DAYS_AGO - 1; d++) days.push(d);
  const firsts = days.map((d) => [d, r.int(0, 1)]);
  const seconds = firsts.map(([d, w]) => [d, 1 - w]);
  const kst = new Date(now + KST_MS);
  const at = (daysAgo, minute) => Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate() - daysAgo, 0, minute) - KST_MS;
  const free = ([d, w]) => {
    const from = at(d, WINDOWS[w][0]);
    const to = at(d, WINDOWS[w][1]) + SLOT_TAIL_MS;
    return !busy.some(([s, e]) => s < to && e > from);
  };
  const slots = [...r.shuffle(firsts), ...r.shuffle(seconds), ...r.shuffle(days.map((d) => [d, 2]))].filter(free);
  if (count > slots.length) throw new SeedError(`too_many_runs: ${count} > ${slots.length}`);
  return slots.slice(0, count).map(([daysAgo, w]) => at(daysAgo, r.int(WINDOWS[w][0], WINDOWS[w][1])));
}

// 코스마다 2~4개. 같은 seed·같은 now·같은 busy면 같은 결과
function buildRuns(courses, { seed = DEFAULT_SEED, now = Date.now(), busy = [] } = {}) {
  const planned = [];
  for (const course of courses) {
    const count = makeRandom(seed, `${course.id}#count`).int(2, 4);
    for (let n = 0; n < count; n++) {
      const r = makeRandom(seed, `${course.id}#${n}`);
      const { coords, laps } = plannedPath(course, r);
      const { coordinates, routeTimes, elapsedSeconds } = timedTrack(coords, r);
      const distanceKm = lengthM(coordinates) / 1000;
      planned.push({
        courseId: course.id,
        coordinates,
        routeTimes,
        distanceKm,
        paceSecPerKm: elapsedSeconds / distanceKm,
        description: describe(course.name, laps),
        elapsedSeconds,
        saveDelaySec: r.int(30, 240),
      });
    }
  }
  const starts = scheduleStarts(planned.length, seed, now, busy);
  return planned.map(({ elapsedSeconds, saveDelaySec, ...run }, i) => {
    const createdAt = new Date(starts[i] + (elapsedSeconds + saveDelaySec) * 1000);
    // 날짜 범위는 NEW·밀도 계산에서 빠지는 근거라 한 번 더 확인한다
    const age = now - createdAt.getTime();
    if (!(age > MIN_DAYS_AGO * DAY_MS && age < MAX_DAYS_AGO * DAY_MS)) throw new SeedError(`date_out_of_range: ${run.courseId}`);
    return { ...run, createdAt };
  });
}

// 만든 러닝을 쓰기 전에(dry-run 포함) 검사한다: DB 색인이 거절하거나 앱이 이상하게 보일 값이 없게
function checkRuns(runs, startPublic) {
  for (const run of runs) {
    const ok =
      run.coordinates.length >= 2 &&
      run.coordinates.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])) &&
      run.routeTimes.length === run.coordinates.length &&
      Number.isFinite(run.distanceKm) &&
      run.distanceKm > 0.5 &&
      run.distanceKm * 1000 <= MAX_RUN_M * 1.05 &&
      Number.isFinite(run.paceSecPerKm) &&
      run.paceSecPerKm > 0 &&
      startPublic(run.coordinates) !== null;
    if (!ok) throw new SeedError(`run_invalid: ${run.courseId}`);
  }
}

// ── 코스 파일 ─────────────────────────────
// containsBannedWord: 서버 금칙어 검사(앱으로 저장할 때 설명에 걸린다). 없으면 건너뛴다
function validateCourses(courses, { containsBannedWord } = {}) {
  if (!Array.isArray(courses) || courses.length === 0) throw new SeedError('courses_empty');
  const ids = new Set();
  for (const c of courses) {
    if (!c.id || ids.has(c.id)) throw new SeedError(`course_id_invalid: ${c.id}`);
    ids.add(c.id);
    if (!COURSE_TYPES.has(c.type)) throw new SeedError(`course_type_invalid: ${c.id}`);
    if (!c.name || typeof c.name !== 'string') throw new SeedError(`course_name_invalid: ${c.id}`);
    if (containsBannedWord && containsBannedWord(c.name)) throw new SeedError(`course_name_banned: ${c.id}`);
    const pointOk = (p) => Array.isArray(p) && p.length === 2 && p.every((v) => typeof v === 'number' && Number.isFinite(v));
    if (!Array.isArray(c.coordinates) || c.coordinates.length < 2 || !c.coordinates.every(pointOk)) {
      throw new SeedError(`course_coordinates_invalid: ${c.id}`);
    }
    for (const [lng, lat] of c.coordinates) {
      if (!(lng >= REGION.lngMin && lng <= REGION.lngMax && lat >= REGION.latMin && lat <= REGION.latMax)) {
        throw new SeedError(`course_outside_region: ${c.id}`);
      }
    }
    const length = lengthM(c.coordinates);
    if (length < 1000) throw new SeedError(`course_too_short: ${c.id}`);
    if (c.type !== 'out-and-back' && length > MAX_RUN_M) throw new SeedError(`course_too_long: ${c.id}`);
    const gap = haversineM(c.coordinates[0], c.coordinates.at(-1));
    if (c.type === 'loop' && gap > LOOP_GAP_M) throw new SeedError(`loop_not_closed: ${c.id} (${Math.round(gap)}m)`);
    // 왕복을 갔다 온 선으로 저장하면 러닝이 두 번 왕복한다
    if (c.type === 'out-and-back' && gap < ONE_WAY_MIN_GAP_M) throw new SeedError(`out_and_back_not_one_way: ${c.id}`);
  }
  return courses;
}

function loadCourses(file = COURSES_FILE, options = {}) {
  return validateCourses(JSON.parse(fs.readFileSync(file, 'utf8')).courses, options);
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

// DB 오류 메시지에는 문서(좌표)가 들어 있을 수 있어 코드만 남긴다
const errorCode = (e) => (e && (e.code ?? e.codeName ?? e.name)) || 'unknown';

// db: MongoDB 드라이버 Db(또는 같은 모양의 가짜). newId(date): 그 시각의 ObjectId. startPublic: 서버와 같은 시작점 계산
async function seed(db, { email, batch = DEFAULT_BATCH, seed: seedValue = DEFAULT_SEED, now = Date.now(), dryRun = false, courses, newId, startPublic, log = () => {} }) {
  const tag = dryRun ? '[dry-run] ' : '';
  validateCourses(courses);
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) throw new SeedError('email_required');
  const user = await db.collection('users').findOne({ email: normalized }, { projection: { role: 1 } });
  if (!user) throw new SeedError('operator_not_found');
  if (user.role !== 'operator') throw new SeedError('not_operator');
  // 같은 이름, 같은 시드(같은 경로가 또 들어간다), 이미 넣은 코스가 있는 배치가 있으면 넣지 않는다
  const courseIds = courses.map((c) => c.id);
  const clash = await db.collection(BATCHES).findOne({ $or: [{ _id: batch }, { seed: seedValue }, { courseIds: { $in: courseIds } }] });
  if (clash) {
    const reason =
      clash._id === batch ? 'batch_exists' : clash.seed === seedValue ? `seed_already_used: ${seedValue}` : 'courses_already_seeded';
    throw new SeedError(`${reason} (배치 ${clash._id}) — 다시 넣으려면 그 배치를 --rollback --batch=${clash._id}`);
  }

  // 운영자의 기존 러닝(넣을 기간 근처)과 시간이 겹치지 않게
  const existing = await db
    .collection('runs')
    .find(
      { userId: user._id, createdAt: { $gte: new Date(now - (MAX_DAYS_AGO + 2) * DAY_MS), $lte: new Date(now - (MIN_DAYS_AGO - 2) * DAY_MS) } },
      { projection: { createdAt: 1, distanceKm: 1, paceSecPerKm: 1 } },
    )
    .toArray();
  const busy = existing.map((run) => {
    const end = new Date(run.createdAt).getTime();
    const elapsedMs = (Number(run.distanceKm) * Number(run.paceSecPerKm) || 0) * 1000;
    return [end - elapsedMs - 10 * 60 * 1000, end];
  });
  const runs = buildRuns(courses, { seed: seedValue, now, busy });
  checkRuns(runs, startPublic);
  const summary = summarize(runs);
  log(`${tag}배치 ${batch}: 코스 ${summary.courses}개, 러닝 ${summary.runs}개, 합계 ${summary.totalKm}km, ${summary.from} ~ ${summary.to}`);
  if (dryRun) return { ...summary, inserted: 0 };

  const runDocs = runs.map((run) => ({
    _id: newId(run.createdAt),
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
    _id: newId(run.createdAt),
    runId: run._id,
    userId: user._id,
    likes: [],
    cheerLog: [],
    createdAt: run.createdAt,
    updatedAt: run.createdAt,
    __v: 0,
  }));
  // 배치 기록 → 포스트 → 러닝 순서. 중간에 실패해도 --rollback이 지울 id가 먼저 남고, 포스트 없는 러닝(응원 404)은 생기지 않는다.
  // 시드는 유일 색인으로도 막는다(같은 시드로 동시에 돌린 경우)
  try {
    await db.collection(BATCHES).createIndex({ seed: 1 }, { unique: true });
    await db.collection(BATCHES).insertOne({
      _id: batch,
      seed: seedValue,
      userId: user._id,
      courseIds,
      runIds: runDocs.map((d) => d._id),
      postIds: postDocs.map((d) => d._id),
      createdAt: new Date(now),
    });
  } catch (e) {
    throw new SeedError(`batch_record_failed: ${errorCode(e)} — 아무것도 넣지 않았다`);
  }
  try {
    await db.collection('posts').insertMany(postDocs, { ordered: true });
    await db.collection('runs').insertMany(runDocs, { ordered: true });
  } catch (e) {
    throw new SeedError(`insert_failed: ${errorCode(e)} — 일부가 들어갔을 수 있다. 지우기: node scripts/seed-courses.js --rollback --batch=${batch}`);
  }
  log(`끝: 러닝 ${runDocs.length}개, 포스트 ${postDocs.length}개 넣음`);
  return { ...summary, inserted: runDocs.length };
}

// seedbatches에 적힌 이 배치의 운영자 러닝·포스트만 지운다. 다 지워졌을 때만 배치 기록도 지운다.
// 사용자가 남긴 응원(포스트의 likes)은 포스트와 함께 사라지고, 그 러닝을 가리키는 신고(reports)는 남는다 — 둘 다 개수를 알려 준다
async function rollback(db, { batch, dryRun = false, log = () => {} }) {
  const tag = dryRun ? '[dry-run] ' : '';
  if (!batch) throw new SeedError('batch_required');
  const record = await db.collection(BATCHES).findOne({ _id: batch });
  if (!record) {
    log(`${tag}배치 ${batch} 기록이 없다 — 지울 것 없음`);
    return { runs: 0, posts: 0, likes: 0, reports: 0, deletedRuns: 0, deletedPosts: 0 };
  }
  const runFilter = { _id: { $in: record.runIds }, userId: record.userId };
  const postFilter = { userId: record.userId, $or: [{ _id: { $in: record.postIds } }, { runId: { $in: record.runIds } }] };
  const runs = await db.collection('runs').countDocuments(runFilter);
  const postRows = await db.collection('posts').find(postFilter, { projection: { likes: 1 } }).toArray();
  const likes = postRows.reduce((s, p) => s + (p.likes?.length ?? 0), 0);
  const reports = await db.collection('reports').countDocuments({ targetType: 'run', targetId: { $in: record.runIds } });
  log(`${tag}배치 ${batch}: 러닝 ${runs}개, 포스트 ${postRows.length}개(받은 응원 ${likes}개도 지워진다), 이 러닝들에 대한 신고 ${reports}건(남는다)`);
  if (dryRun) return { runs, posts: postRows.length, likes, reports, deletedRuns: 0, deletedPosts: 0 };
  const deletedRuns = (await db.collection('runs').deleteMany(runFilter)).deletedCount;
  const deletedPosts = (await db.collection('posts').deleteMany(postFilter)).deletedCount;
  const left = (await db.collection('runs').countDocuments(runFilter)) + (await db.collection('posts').countDocuments(postFilter));
  if (left === 0) await db.collection(BATCHES).deleteOne({ _id: batch });
  else log(`남은 문서 ${left}개 — 배치 기록을 남겨 둔다. 다시 --rollback --batch=${batch}`);
  log(`끝: 러닝 ${deletedRuns}개, 포스트 ${deletedPosts}개 지움`);
  return { runs, posts: postRows.length, likes, reports, deletedRuns, deletedPosts };
}

// 옵션 검사: 모르는 옵션, 값이 있어야 하는데 없는 옵션(--courses <파일>처럼 띄어 쓴 것 포함), 틀린 시드는 거절한다.
// 지우기(--rollback)는 배치 이름이 꼭 있어야 한다(기본 배치를 잘못 지우지 않게)
const FLAGS = { 'dry-run': false, rollback: false, email: true, batch: true, seed: true, courses: true };

function parseArgs(argv) {
  const out = {};
  for (const a of argv) {
    const m = /^--([a-z-]+)(?:=(.*))?$/s.exec(a);
    if (!m || !Object.hasOwn(FLAGS, m[1])) throw new SeedError(`unknown_argument: ${a}`);
    const takesValue = FLAGS[m[1]];
    if (!takesValue && m[2] !== undefined) throw new SeedError(`unexpected_value: ${a}`);
    if (takesValue && !m[2]) throw new SeedError(`missing_value: --${m[1]}=…`);
    out[m[1]] = takesValue ? m[2] : true;
  }
  if (out.seed !== undefined) {
    if (!/^\d{1,9}$/.test(out.seed)) throw new SeedError(`seed_invalid: ${out.seed}`);
    out.seed = Number(out.seed);
  }
  if (out.rollback && !out.batch) throw new SeedError('batch_required: --rollback --batch=<배치>');
  return out;
}

function loadDist(file) {
  try {
    return require(path.join(__dirname, '../dist', file));
  } catch {
    throw new SeedError(`dist/${file}.js가 없다. 먼저 빌드한다: pnpm --filter @stride/server build`);
  }
}

if (require.main === module) {
  const fail = (e) => {
    console.error(e instanceof SeedError ? `중단: ${e.message}` : `중단: ${errorCode(e)} ${String(e?.message ?? '').slice(0, 200)}`);
    process.exit(e instanceof SeedError ? 2 : 1);
  };
  let args;
  let courses;
  let startPublic;
  try {
    args = parseArgs(process.argv.slice(2));
    if (!args.rollback) {
      startPublic = loadDist('runs/start-point').startPublic;
      const { containsBannedWord } = loadDist('common/banned-words');
      // 코스 파일은 DB에 붙기 전에 읽고 검사한다
      try {
        courses = loadCourses(args.courses || COURSES_FILE, { containsBannedWord });
      } catch (e) {
        throw e instanceof SeedError ? e : new SeedError(`courses_unreadable: ${e.message}`);
      }
    }
  } catch (e) {
    fail(e);
  }
  const mongoose = require('mongoose');
  mongoose
    .connect(uri)
    .then(async () => {
      const db = mongoose.connection.db;
      if (args.rollback) {
        await rollback(db, { batch: args.batch, dryRun: Boolean(args['dry-run']), log: console.log });
      } else {
        await seed(db, {
          email: args.email,
          batch: args.batch || DEFAULT_BATCH,
          seed: args.seed ?? DEFAULT_SEED,
          dryRun: Boolean(args['dry-run']),
          courses,
          newId: (date) => new mongoose.Types.ObjectId(Math.floor(date.getTime() / 1000)),
          startPublic,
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
  scheduleStarts,
  checkRuns,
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
