// 코스 경로(seed-data/routes.json)를 따라 달린 더미 러닝을 만든다(시드 데이터 Phase 3). 넣기는 scripts/seed-courses.js가 한다.
// - 순수 함수와 고정 시드(mulberry32). Math.random은 쓰지 않는다: 같은 코스·시드·기준일이면 늘 같은 결과
// - 코스마다 2~5개, 평균 3개(코스 50개면 150개). 시작점은 코스 위 아무 곳(루프는 회전, 나머지는 앞 30% 안), 방향도 무작위
// - 거리: 루프 1~2바퀴, 나머지는 코스의 60~100%(왕복 코스는 같은 길로 되돌아온다)
// - 앱 기록과 같은 모양: 3초마다 한 점(앱 TRACKING_OPTIONS.timeInterval 3000), GPS 흔들림을 넣고 살짝 다듬는다 —
//   다듬은 뒤 경로에서 벗어난 거리가 러닝마다 평균 2~4m. 첫 점과 끝 점은 코스 위.
//   routeTimes는 시작 후 흐른 초(앱처럼 0.1초 단위), 마지막 값 = 경과 초(정수, 앱 elapsedSeconds)
// - distanceKm는 만든 선의 haversine 길이(expectedKm를 쓰지 않는다), paceSecPerKm = 경과 초 / distanceKm(앱처럼 반올림하지 않는다)
// - 날짜: 모든 러닝이 운영자 한 계정의 것이라 한꺼번에 일정을 짠다. 하루에 아침(KST 06~08시 출발)·저녁(19~22시 출발)
//   자리 하나씩, 최대 2개, 시간이 겹치지 않는다(매일 달리지는 않는다). 기준일 37~120일 전 출발 — 끝난 시각(createdAt)이
//   늘 35~120일 전이라 NEW(최근 7일, 직전 28일 비교)와 밀도(최근 7일)에 걸리지 않는다. 마커는 기간 조건이 없어 그대로 보인다.
//   (계획은 35~90일이었으나 하루 2개 제한으로 약 140개를 담으려고 120일로 넓혔다)
// - 이 파일은 아무것도 찍지 않는다(좌표가 로그에 남지 않게)
'use strict';

const EARTH_RADIUS_M = 6371000;
const M_PER_DEG = (Math.PI / 180) * EARTH_RADIUS_M;
const DAY_MS = 24 * 3600 * 1000;
const KST_OFFSET_MS = 9 * 3600 * 1000;

const DEFAULT_SEED = 20261208;
const SAMPLE_SEC = 3;
const RUNS_PER_COURSE = { min: 2, max: 5, mean: 3 };
const PACE_SEC_PER_KM = { min: 280, max: 420 };
const KM_PACE_JITTER = 0.05;
// 러닝마다 고르는 흔들림 크기: 다듬은 뒤 경로에서 벗어난 거리의 평균(m)
const NOISE_M = { min: 2, max: 4 };
// GPS 오차는 점마다 따로 튀지 않고 천천히 흐른다(AR(1)). 그 위에 1-2-1 평균 한 번
const NOISE_CORRELATION = 0.85;
// 1-2-1 평균이 AR(1) 흔들림의 표준편차를 줄이는 비율: sqrt((6 + 8ρ + 2ρ²) / 16) ≈ 0.94
const SMOOTH_STD = Math.sqrt((6 + 8 * NOISE_CORRELATION + 2 * NOISE_CORRELATION ** 2) / 16);
// 경로에서 벗어난 거리는 진행 방향에 수직인 한 축 성분의 절댓값이라 평균이 축 표준편차 × sqrt(2/π)
const NOISE_SIGMA_PER_M = 1 / (SMOOTH_STD * Math.sqrt(2 / Math.PI));
// 첫 점과 끝 점은 코스 위에 두고, 그 앞뒤 몇 점에서 흔들림을 서서히 키운다
const NOISE_TAPER_POINTS = 5;
const START_OFFSET_MAX = 0.3;
const COVERAGE = { min: 0.6, max: 1 };
// 코스의 이만큼 이상을 달리면 「일부 구간」을 붙이지 않는다
const FULL_COVERAGE = 0.9;
const TWO_LAPS_CHANCE = 0.35;
// 두 바퀴가 이보다 길면 한 바퀴만(동네 러닝 길이로)
const TWO_LAPS_MAX_KM = 16;
// 기준일 KST 자정에서 며칠 전에 시작하나. 22시 출발에 몇 시간을 달려도 끝난 시각이 35일 전보다 앞서고, 120일 전보다 뒤다
const START_DAYS_AGO = { min: 37, max: 120 };
const AGE_WINDOW_DAYS = { min: 35, max: 120 };
// 출발 시각대(KST, 자정부터 초). 하루에 시각대마다 한 러닝(아침 한 번, 저녁 한 번)
const START_WINDOWS_SEC = [
  { from: 6 * 3600, to: 8 * 3600 },
  { from: 19 * 3600, to: 22 * 3600 },
];
const MAX_RUNS_PER_DAY = START_WINDOWS_SEC.length;
const COORD_DECIMALS = 7;
// 이보다 짧은 코스나 점이 2개 미만인 코스는 건너뛴다
const MIN_COURSE_M = 200;
// 이보다 가까운 이웃 점은 한 점으로 본다(같은 점이 이어지면 2dsphere 색인이 거절한다)
const MIN_STEP_M = 0.5;
const COURSE_TYPES = ['loop', 'out_and_back', 'one_way'];

// ── 난수 ─────────────────────────────────────────

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 문자열 → 32비트(FNV-1a). 코스마다 따로 난수열을 써서 코스가 늘거나 줄어도 다른 코스의 러닝이 바뀌지 않는다
function hash32(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

const uniform = (rng, a, b) => a + (b - a) * rng();
const randomInt = (rng, a, b) => a + Math.floor(rng() * (b - a + 1));
// 표준 정규분포(Box–Muller)
const gaussian = (rng) => Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());

// ── 거리와 선 ─────────────────────────────────────

function toRadians(degrees) {
  return (degrees * Math.PI) / 180;
}

// 앱 haversineKm(apps/mobile/src/utils/route.ts)과 같은 식, 미터
function haversineM(a, b) {
  const dLat = toRadians(b[1] - a[1]);
  const dLng = toRadians(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRadians(a[1])) * Math.cos(toRadians(b[1])) * Math.sin(dLng / 2) ** 2;
  return EARTH_RADIUS_M * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function lineLengthM(coords) {
  let total = 0;
  for (let i = 1; i < coords.length; i++) total += haversineM(coords[i - 1], coords[i]);
  return total;
}

function cumulativeM(coords) {
  const cum = [0];
  for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + haversineM(coords[i - 1], coords[i]));
  return cum;
}

// 누적 거리 s(m) 지점의 좌표(선분 안은 직선 보간)
function pointAt(coords, cum, s) {
  if (s <= 0) return coords[0];
  const last = coords.length - 1;
  if (s >= cum[last]) return coords[last];
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= s) lo = mid;
    else hi = mid;
  }
  const span = cum[hi] - cum[lo];
  const k = span > 0 ? (s - cum[lo]) / span : 0;
  const [a, b] = [coords[lo], coords[hi]];
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
}

// s0 ~ s1(m) 구간: 양 끝은 보간한 점, 가운데는 원래 꼭짓점
function slicePath(coords, cum, s0, s1) {
  const out = [pointAt(coords, cum, s0)];
  for (let i = 0; i < coords.length; i++) {
    if (cum[i] > s0 + MIN_STEP_M && cum[i] < s1 - MIN_STEP_M) out.push(coords[i]);
  }
  out.push(pointAt(coords, cum, s1));
  return out;
}

// 숫자가 아닌 점을 빼고, 바로 앞 점과 거의 같은 점을 뺀다
function cleanCoords(coords) {
  const out = [];
  for (const point of Array.isArray(coords) ? coords : []) {
    if (!Array.isArray(point) || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) continue;
    const p = [point[0], point[1]];
    if (out.length === 0 || haversineM(out[out.length - 1], p) >= MIN_STEP_M) out.push(p);
  }
  return out;
}

// 루프는 끝 점이 시작점이다. 조금 벌어져 있으면 닫는다
function closeRing(coords) {
  if (coords.length < 2) return coords;
  const gap = haversineM(coords[0], coords[coords.length - 1]);
  if (gap < MIN_STEP_M) return [...coords.slice(0, -1), coords[0]];
  return [...coords, coords[0]];
}

// 코스를 고르고 다듬은 결과. 달릴 수 없으면 reason
function prepareCourse(course) {
  if (!course || !COURSE_TYPES.includes(course.type)) return { reason: 'unknown_type' };
  let coords = cleanCoords(course.coords);
  if (course.type === 'loop') coords = closeRing(coords);
  if (coords.length < 2) return { reason: 'too_few_points' };
  const lengthM = lineLengthM(coords);
  if (lengthM < MIN_COURSE_M) return { reason: 'too_short' };
  return { coords, lengthM };
}

// ── 한 러닝의 계획과 경로 ─────────────────────────

// 계획: 방향, 루프는 시작 회전(from, 코스 길이 비율)과 바퀴 수, 나머지는 코스 위 from ~ to(비율)
function planRun(course, lengthM, rng) {
  const direction = rng() < 0.5 ? 'forward' : 'reverse';
  if (course.type === 'loop') {
    const from = rng();
    const twoLaps = rng() < TWO_LAPS_CHANCE && (2 * lengthM) / 1000 <= TWO_LAPS_MAX_KM;
    return { direction, from, laps: twoLaps ? 2 : 1 };
  }
  const from = uniform(rng, 0, START_OFFSET_MAX);
  const coverage = uniform(rng, COVERAGE.min, COVERAGE.max);
  return { direction, from, to: Math.min(1, from + coverage) };
}

// 흔들림 없는 경로. 왕복은 갔던 길을 거꾸로 되짚어 시작점으로 돌아온다
function buildPath(course, plan) {
  const prepared = prepareCourse(course);
  if (!prepared.coords) return [];
  let coords = prepared.coords;
  if (plan.direction === 'reverse') coords = coords.slice().reverse();
  const cum = cumulativeM(coords);
  const lengthM = cum[cum.length - 1];
  if (course.type === 'loop') {
    // 한 바퀴를 이어 붙여(바퀴 수 + 1번) from에서 laps바퀴만큼 자른다
    const ring = [...coords];
    for (let lap = 0; lap < plan.laps; lap++) ring.push(...coords.slice(1));
    return slicePath(ring, cumulativeM(ring), plan.from * lengthM, (plan.from + plan.laps) * lengthM);
  }
  const leg = slicePath(coords, cum, plan.from * lengthM, plan.to * lengthM);
  return course.type === 'out_and_back' ? [...leg, ...leg.slice(0, -1).reverse()] : leg;
}

// 설명: 코스 이름과 달린 방식. 이름에 이미 있는 말은 다시 붙이지 않고, 이름과 어긋나면 이름 쪽을 고친다
// (「여의도 한 바퀴」를 두 바퀴 돌면 「여의도 두 바퀴」, 「○○ 왕복」 코스를 일부만 돌면 「○○ 왕복 · 일부 구간」)
function describe(course, plan) {
  const name = String(course.name ?? '').trim();
  if (course.type === 'loop') {
    const [said, other] = plan.laps === 2 ? ['두 바퀴', '한 바퀴'] : ['한 바퀴', '두 바퀴'];
    if (name.includes(said)) return name;
    if (name.includes(other)) return name.replace(other, said);
    return `${name} · ${said}`;
  }
  const full = plan.to - plan.from >= FULL_COVERAGE;
  if (course.type === 'out_and_back') {
    if (name.includes('왕복')) return full ? name : `${name} · 일부 구간`;
    return `${name} · ${full ? '왕복' : '일부 구간 왕복'}`;
  }
  return full || name.includes('일부 구간') ? name : `${name} · 일부 구간`;
}

// 경로를 따라 3초마다 한 점. km마다 페이스가 다르다(paceForKm). 마지막 점은 경로 끝(그 시각은 3의 배수가 아닐 수 있다)
function samplePath(path, paceForKm) {
  const cum = cumulativeM(path);
  const total = cum[cum.length - 1];
  const points = [path[0]];
  const times = [0];
  let s = 0;
  let t = 0;
  for (;;) {
    let left = SAMPLE_SEC;
    while (left > 0 && s < total) {
      const km = Math.floor(s / 1000);
      const speed = 1000 / paceForKm(km);
      const boundary = Math.min((km + 1) * 1000, total);
      const toBoundary = (boundary - s) / speed;
      if (toBoundary > left) {
        s += speed * left;
        t += left;
        left = 0;
      } else {
        s = boundary;
        t += toBoundary;
        left -= toBoundary;
      }
    }
    if (s >= total) break;
    points.push(pointAt(path, cum, s));
    times.push(t);
  }
  // 끝 점 바로 앞(몇 m 안)에 찍힌 점은 끝 점과 겹쳐 보이니 뺀다(앱도 5m 안쪽 이동은 받지 않는다)
  if (points.length > 1 && haversineM(points[points.length - 1], path[path.length - 1]) < 2) {
    points.pop();
    times.pop();
  }
  points.push(path[path.length - 1]);
  times.push(t);
  return { points, times };
}

// 점마다 GPS 흔들림(m): 축마다 AR(1), 1-2-1 평균 한 번, 양 끝에서 0으로 줄인다
function gpsNoise(count, levelM, rng) {
  // 다듬은 뒤 경로에서 벗어난 거리의 평균이 levelM이 되게(양 끝 몇 점은 줄여서 조금 작다)
  const sigma = levelM * NOISE_SIGMA_PER_M;
  const innovation = Math.sqrt(1 - NOISE_CORRELATION ** 2);
  const raw = [];
  let east = gaussian(rng) * sigma;
  let north = gaussian(rng) * sigma;
  for (let i = 0; i < count; i++) {
    if (i > 0) {
      east = NOISE_CORRELATION * east + innovation * sigma * gaussian(rng);
      north = NOISE_CORRELATION * north + innovation * sigma * gaussian(rng);
    }
    raw.push([east, north]);
  }
  return raw.map((cur, i) => {
    const prev = raw[i - 1] ?? cur;
    const next = raw[i + 1] ?? cur;
    const taper = Math.min(1, i / NOISE_TAPER_POINTS, (count - 1 - i) / NOISE_TAPER_POINTS);
    return [((prev[0] + 2 * cur[0] + next[0]) / 4) * taper, ((prev[1] + 2 * cur[1] + next[1]) / 4) * taper];
  });
}

const roundTo = (value, decimals) => {
  const k = 10 ** decimals;
  return Math.round(value * k) / k;
};

function offsetPoint([lng, lat], [eastM, northM]) {
  return [
    roundTo(lng + eastM / (M_PER_DEG * Math.cos(toRadians(lat))), COORD_DECIMALS),
    roundTo(lat + northM / M_PER_DEG, COORD_DECIMALS),
  ];
}

// 기준일 'YYYY-MM-DD'(KST) → 그날 KST 자정(ms)
function refMidnightMs(refDate) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(refDate ?? ''));
  if (!match) throw new Error('refDate는 YYYY-MM-DD(KST)여야 한다');
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const utc = Date.UTC(y, m - 1, d);
  const check = new Date(utc);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) {
    throw new Error('refDate가 없는 날짜다');
  }
  return utc - KST_OFFSET_MS;
}

// 지금(또는 now)의 KST 날짜 'YYYY-MM-DD'
function kstDate(now = new Date()) {
  return new Date(now.getTime() + KST_OFFSET_MS).toISOString().slice(0, 10);
}

// KST 자정부터 흐른 초
function kstSecondOfDay(date) {
  return Math.floor(((date.getTime() + KST_OFFSET_MS) % DAY_MS) / 1000);
}

// ── 러닝 하나 ─────────────────────────────────────

// 경로·시간·거리·페이스. 날짜는 scheduleRuns가 한꺼번에 정한다
function generateRun(course, prepared, rng) {
  const plan = planRun(course, prepared.lengthM, rng);
  const path = buildPath(course, plan);
  const basePace = Math.round(uniform(rng, PACE_SEC_PER_KM.min, PACE_SEC_PER_KM.max));
  const kmCount = Math.ceil(lineLengthM(path) / 1000) + 1;
  const kmFactors = Array.from({ length: kmCount }, () => 1 + uniform(rng, -KM_PACE_JITTER, KM_PACE_JITTER));
  const { points, times } = samplePath(path, (km) => basePace * kmFactors[Math.min(km, kmCount - 1)]);

  const noiseM = roundTo(uniform(rng, NOISE_M.min, NOISE_M.max), 2);
  const noise = gpsNoise(points.length, noiseM, rng);
  const coordinates = points.map((point, i) => offsetPoint(point, noise[i]));
  const distanceKm = lineLengthM(coordinates) / 1000;

  // 경과 초(정수). GPS 흔들림으로 늘어난 거리까지 넣은 페이스가 280~420초/km 안에 들게만 맞춘다(보통은 그대로)
  const rawEnd = times[times.length - 1];
  const elapsedSeconds = Math.min(
    Math.max(Math.round(rawEnd), Math.ceil(PACE_SEC_PER_KM.min * distanceKm)),
    Math.floor(PACE_SEC_PER_KM.max * distanceKm),
  );
  const scale = elapsedSeconds / rawEnd;
  const routeTimes = [];
  for (let i = 0; i < times.length; i++) {
    const t = i === times.length - 1 ? elapsedSeconds : roundTo(times[i] * scale, 1);
    routeTimes.push(Math.max(t, routeTimes[i - 1] ?? 0));
  }

  return {
    courseId: course.id,
    courseName: course.name,
    region: course.region,
    courseType: course.type,
    plan,
    description: describe(course, plan),
    coordinates,
    routeTimes,
    elapsedSeconds,
    distanceKm,
    paceSecPerKm: elapsedSeconds / distanceKm,
    basePaceSecPerKm: basePace,
    noiseM,
  };
}

// 한 계정의 러닝 일정: 날짜(기준일 37~120일 전) × 시각대(아침·저녁) 자리를 섞어 앞에서부터 하나씩 준다.
// 자리마다 한 러닝이라 하루 최대 2개이고, 아침 러닝은 저녁 시각대 전에, 저녁 러닝은 다음 날 아침 전에 끝나 시간이 겹치지 않는다
function scheduleRuns(runs, refMs, rng) {
  const slots = [];
  for (let daysAgo = START_DAYS_AGO.min; daysAgo <= START_DAYS_AGO.max; daysAgo++) {
    for (let window = 0; window < START_WINDOWS_SEC.length; window++) slots.push({ daysAgo, window });
  }
  if (runs.length > slots.length) throw new Error(`러닝 ${runs.length}개가 일정 자리 ${slots.length}개보다 많다(하루 ${MAX_RUNS_PER_DAY}개)`);
  for (let i = slots.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [slots[i], slots[j]] = [slots[j], slots[i]];
  }
  return runs.map((run, i) => {
    const { daysAgo, window } = slots[i];
    const w = START_WINDOWS_SEC[window];
    const startedAt = new Date(refMs - daysAgo * DAY_MS + randomInt(rng, w.from, w.to - 1) * 1000);
    return { ...run, startedAt, createdAt: new Date(startedAt.getTime() + run.elapsedSeconds * 1000) };
  });
}

// 코스마다 러닝 수: 모두 2개에서 시작해 남은 수(코스 수 × (평균 - 2))를 무작위로 하나씩 더한다(코스당 5개까지)
function allocateCounts(courseCount, rng) {
  const counts = new Array(courseCount).fill(RUNS_PER_COURSE.min);
  let extra = Math.round(courseCount * (RUNS_PER_COURSE.mean - RUNS_PER_COURSE.min));
  while (extra > 0) {
    const i = Math.floor(rng() * courseCount);
    if (counts[i] >= RUNS_PER_COURSE.max) continue;
    counts[i]++;
    extra--;
  }
  return counts;
}

// routes: routes.json 내용({ courses: [...] }). refDate: 'YYYY-MM-DD'(KST) 기준일 — 기본값은 부르는 쪽이 오늘로 정한다
function generateRuns(routes, { refDate, seed = DEFAULT_SEED } = {}) {
  const refMs = refMidnightMs(refDate);
  const courses = Array.isArray(routes?.courses) ? routes.courses : [];
  const usable = [];
  const skipped = [];
  const ids = new Set();
  for (const course of courses) {
    // 코스 id가 난수열을 정한다. 없거나 겹치면 같은 러닝이 나오니 건너뛴다
    const id = course?.id;
    const prepared = typeof id !== 'string' || !id ? { reason: 'no_id' } : ids.has(id) ? { reason: 'duplicate_id' } : prepareCourse(course);
    if (prepared.coords) {
      ids.add(id);
      usable.push({ course, prepared });
    } else skipped.push({ id: id ?? null, reason: prepared.reason });
  }
  const counts = allocateCounts(usable.length, mulberry32(seed));
  const runs = [];
  usable.forEach(({ course, prepared }, i) => {
    const rng = mulberry32(hash32(`${seed}:${course.id}`));
    for (let n = 0; n < counts[i]; n++) runs.push(generateRun(course, prepared, rng));
  });
  return { refDate, seed, runs: scheduleRuns(runs, refMs, mulberry32(hash32(`${seed}:schedule`))), skipped };
}

// ── 검사 ─────────────────────────────────────────

const EMOJI = /\p{Extended_Pictographic}/u;

// 문제 목록(없으면 빈 배열). 메시지에 좌표를 넣지 않는다
function validateRun(run, { refDate }) {
  const problems = [];
  const fail = (what) => problems.push(`${run?.courseId ?? '?'}: ${what}`);
  const coords = run?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) {
    fail('점이 2개 미만');
    return problems;
  }
  if (!coords.every((p) => Array.isArray(p) && p.length === 2 && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90)) fail('좌표 범위');
  for (let i = 1; i < coords.length; i++) {
    if (coords[i][0] === coords[i - 1][0] && coords[i][1] === coords[i - 1][1]) {
      fail('같은 점이 이어짐');
      break;
    }
  }
  const times = run.routeTimes;
  // 서버 normalizeRouteTimes(runs.service.ts)가 받아 주는 조건: 좌표와 길이가 같고, 0 이상이고, 줄어들지 않는다
  const timesOk =
    Array.isArray(times) &&
    times.length === coords.length &&
    times.every((t, i) => typeof t === 'number' && Number.isFinite(t) && t >= 0 && (i === 0 || t >= times[i - 1]));
  if (!timesOk) fail('routeTimes');
  else if (times[times.length - 1] !== run.elapsedSeconds) fail('routeTimes 끝 ≠ 경과 시간');
  const lineKm = lineLengthM(coords) / 1000;
  if (!(run.distanceKm > 0) || Math.abs(run.distanceKm - lineKm) > lineKm * 0.01) fail('distanceKm ≠ 선 길이');
  if (!(run.paceSecPerKm >= PACE_SEC_PER_KM.min && run.paceSecPerKm <= PACE_SEC_PER_KM.max)) fail('페이스 범위');
  if (Math.abs(run.paceSecPerKm * run.distanceKm - run.elapsedSeconds) > 1e-6) fail('페이스 ≠ 경과 시간 / 거리');
  const refMs = refMidnightMs(refDate);
  const created = run.createdAt instanceof Date ? run.createdAt.getTime() : NaN;
  if (!(created >= refMs - AGE_WINDOW_DAYS.max * DAY_MS && created <= refMs - AGE_WINDOW_DAYS.min * DAY_MS)) fail('createdAt 기간');
  if (!(run.startedAt instanceof Date) || created - run.startedAt.getTime() !== run.elapsedSeconds * 1000) fail('createdAt ≠ 시작 + 경과');
  else {
    const second = kstSecondOfDay(run.startedAt);
    if (!START_WINDOWS_SEC.some((w) => second >= w.from && second < w.to)) fail('출발 시각대');
  }
  if (typeof run.description !== 'string' || !run.description.trim() || EMOJI.test(run.description)) fail('설명');
  return problems;
}

// 한 계정의 일정 검사: 시간이 겹치는 러닝, 하루(KST 출발일) 2개 넘음, 같은 날 같은 시각대 두 번. 문제 목록(없으면 빈 배열)
function validateSchedule(runs) {
  const problems = [];
  const sorted = [...runs].sort((a, b) => a.startedAt - b.startedAt);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].startedAt.getTime() < sorted[i - 1].createdAt.getTime()) problems.push(`${sorted[i].courseId}: 앞 러닝과 시간이 겹침`);
  }
  const perDay = new Map();
  const perSlot = new Set();
  for (const run of runs) {
    const day = kstDate(run.startedAt);
    perDay.set(day, (perDay.get(day) ?? 0) + 1);
    const second = kstSecondOfDay(run.startedAt);
    const slot = `${day}:${START_WINDOWS_SEC.findIndex((w) => second >= w.from && second < w.to)}`;
    if (perSlot.has(slot)) problems.push(`${run.courseId}: ${day} 같은 시각대에 두 번`);
    perSlot.add(slot);
  }
  for (const [day, n] of perDay) if (n > MAX_RUNS_PER_DAY) problems.push(`${day}: 하루 ${n}개`);
  return problems;
}

module.exports = {
  DEFAULT_SEED,
  SAMPLE_SEC,
  PACE_SEC_PER_KM,
  AGE_WINDOW_DAYS,
  START_WINDOWS_SEC,
  RUNS_PER_COURSE,
  START_OFFSET_MAX,
  COVERAGE,
  NOISE_M,
  TWO_LAPS_MAX_KM,
  MAX_RUNS_PER_DAY,
  NOISE_SIGMA_PER_M,
  mulberry32,
  hash32,
  haversineM,
  lineLengthM,
  prepareCourse,
  planRun,
  buildPath,
  describe,
  allocateCounts,
  refMidnightMs,
  kstDate,
  kstSecondOfDay,
  scheduleRuns,
  generateRuns,
  validateRun,
  validateSchedule,
};
