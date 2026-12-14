// 코스 더미 러닝 넣기(시드 데이터 Phase 4). seed-data/routes.json의 코스마다 더미 러닝(코스당 2~5개, 평균 3개)을
// 운영자 계정의 러닝으로 넣고, 러닝마다 포스트를 하나 만든다(응원할 수 있게). 러닝은 seed-data/generate-runs.js가 만든다.
// - 쓰기 전 확인: 그 이메일의 사용자가 있고 role이 operator인가 / 같은 seedBatch가 이미 있는가 / 이 운영자에게 다른 배치가
//   이미 있는가(--allow-additional-batch 없으면 거절) / 기준일이 오늘(KST) 뒤가 아닌가 / 가장 늦은 러닝이 지금보다
//   NEW 기간(최근 7일 + 직전 28일) 앞에 끝나는가
// - 배치 잠금: 넣기 전에 seed_batches 컬렉션에 { _id: 배치, createdAt, runs }를 넣는다. 같은 _id가 있으면(중복 키) 거절 —
//   두 번 동시에 돌려도 한쪽만 넣는다. --rollback이 잠금 문서도 지운다
// - 넣는 순서: 잠금 → 포스트 → 러닝. 중간에 끊겨도 포스트 없는 러닝이 보이지 않는다(포스트만 남으면 runId로만 찾으니 보이지 않는다)
// - 되돌리는 순서: 러닝 → 포스트 → 잠금. 어느 단계에서 끊겼든 다시 돌리면 이어서 지운다(seedBatch 꼬리표로 찾는다)
// - mongoose 모델이 아니라 드라이버 컬렉션으로 넣는다: timestamps가 과거 createdAt·updatedAt을 덮어쓰지 않게
// - 필드와 타입은 서버가 저장하는 것과 같다(RunsService.create, PostsService.create). userId·runId는 ObjectId —
//   문자열로 넣으면 조회가 깨진다(scripts/fix-userid-type.js). seedBatch는 API 응답에서 뺀다(runs·posts 서비스)
// - startPublic은 서버와 같은 코드(빌드된 dist/runs/start-point.js), NEW 기간은 dist/runs/new-cells.js에서 읽는다.
//   src가 dist보다 새로우면 다시 빌드하라고 하고 멈춘다
// - DB: MONGODB_URI가 없으면 --local을 줘야 로컬 DB(mongodb://127.0.0.1:27017/stride-plus)를 쓴다. 붙은 뒤 DB 이름과
//   로컬 여부만 찍는다(URI·계정은 찍지 않는다)
// - 좌표와 이메일은 로그에 찍지 않는다. 운영자 확인은 찾았는지와 role만 찍는다
// 사용(apps/server에서):
//   pnpm --filter @stride/server build && node scripts/seed-courses.js --email=<운영자 이메일> --batch=<이름> --dry-run
//   pnpm --filter @stride/server build && node scripts/seed-courses.js --email=<운영자 이메일> --batch=<이름>
//     [--ref-date=YYYY-MM-DD(기본 오늘 KST)] [--allow-additional-batch] [--local] [--set=<묶음>]
//   node scripts/seed-courses.js --rollback=<이름> [--dry-run] [--local]
// --set=gg2면 seed-data/routes-gg2.json(2차 경기 코스)을 읽는다. 없으면 seed-data/routes.json
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { generateRuns, validateRun, validateSchedule, kstDate, refMidnightMs, MAX_RUNS_PER_DAY } = require('./seed-data/generate-runs');
const { SET_PATTERN, SET_ERROR, setPaths } = require('./seed-data/sets');

const SERVER_DIR = path.join(__dirname, '..');
const ROUTES_PATH = path.join(__dirname, 'seed-data/routes.json');
const START_POINT_PATH = path.join(SERVER_DIR, 'dist/runs/start-point');
const NEW_CELLS_PATH = path.join(SERVER_DIR, 'dist/runs/new-cells');
// 이 소스가 빌드 결과보다 새로우면 dist가 낡았다(start-point.js가 home-privacy.js를 불러 쓴다)
const DIST_SOURCES = [
  ['src/runs/start-point.ts', 'dist/runs/start-point.js'],
  ['src/runs/home-privacy.ts', 'dist/runs/home-privacy.js'],
  ['src/runs/new-cells.ts', 'dist/runs/new-cells.js'],
];
const LOCAL_URI = 'mongodb://127.0.0.1:27017/stride-plus';
const LOCK_COLLECTION = 'seed_batches';
const INSERT_CHUNK = 200;
const DAY_MS = 24 * 3600 * 1000;
// 배치 이름: 영문·숫자·.-_ 64자까지(필터와 잠금 _id에 그대로 들어간다)
const BATCH_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const BATCH_ERROR = '배치 이름은 영문·숫자·.-_ 64자까지';

const USAGE = [
  '사용(apps/server에서):',
  '  pnpm --filter @stride/server build && node scripts/seed-courses.js --email=<운영자 이메일> --batch=<이름> [--dry-run]',
  '    [--ref-date=YYYY-MM-DD] [--allow-additional-batch] [--local] [--set=<묶음>]',
  '  node scripts/seed-courses.js --rollback=<이름> [--dry-run] [--local]',
  '  MONGODB_URI가 없으면 --local을 줘야 로컬 DB를 쓴다',
].join('\n');

// 인자 → { mode: 'insert' | 'rollback', ... } 또는 { error }. 오류 문구에 이메일을 넣지 않는다
function parseArgs(argv, now = new Date()) {
  const opts = { dryRun: false, local: false, allowAdditionalBatch: false };
  for (const arg of argv) {
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--local') opts.local = true;
    else if (arg === '--allow-additional-batch') opts.allowAdditionalBatch = true;
    else {
      const match = /^--(email|batch|ref-date|rollback|set)=(.*)$/.exec(arg);
      // 이름만 찍는다(값이나 --가 없는 인자에는 이메일이 들어 있을 수 있다)
      if (!match) return { error: /^--[a-z-]+(=|$)/.test(arg) ? `알 수 없는 인자: ${arg.split('=')[0]}` : '인자는 --이름=값 형식이다' };
      opts[match[1]] = match[2];
    }
  }
  if (opts.rollback !== undefined) {
    if (opts.email !== undefined || opts.batch !== undefined || opts['ref-date'] !== undefined || opts.set !== undefined || opts.allowAdditionalBatch) {
      return { error: '--rollback은 --dry-run·--local 말고 다른 인자와 같이 쓸 수 없다' };
    }
    if (!BATCH_PATTERN.test(opts.rollback)) return { error: BATCH_ERROR };
    return { mode: 'rollback', batch: opts.rollback, dryRun: opts.dryRun, local: opts.local };
  }
  const email = String(opts.email ?? '').trim().toLowerCase();
  if (!email) return { error: '--email이 필요하다' };
  if (opts.batch === undefined) return { error: '--batch가 필요하다' };
  if (!BATCH_PATTERN.test(opts.batch)) return { error: BATCH_ERROR };
  const today = kstDate(now);
  const refDate = opts['ref-date'] ?? today;
  try {
    refMidnightMs(refDate);
  } catch {
    return { error: '--ref-date는 YYYY-MM-DD(있는 날짜)' };
  }
  if (refDate > today) return { error: `--ref-date가 오늘(KST ${today})보다 뒤다` };
  if (opts.set !== undefined && !SET_PATTERN.test(opts.set)) return { error: SET_ERROR };
  return {
    mode: 'insert', email, batch: opts.batch, dryRun: opts.dryRun, refDate,
    local: opts.local, allowAdditionalBatch: opts.allowAdditionalBatch, set: opts.set ?? null,
  };
}

// 붙을 DB. MONGODB_URI가 없으면 --local일 때만 로컬 DB, 둘 다 있으면 헷갈리니 거절한다
function resolveDbTarget(envUri, local) {
  const uri = typeof envUri === 'string' ? envUri.trim() : '';
  if (uri && local) return { error: 'MONGODB_URI와 --local을 같이 쓰지 않는다(어느 DB인지 하나만)' };
  if (!uri && !local) return { error: 'MONGODB_URI가 없다. 로컬 DB에 넣으려면 --local을 준다' };
  const target = uri || LOCAL_URI;
  return { uri: target, local: isLocalUri(target) };
}

// URI의 호스트가 모두 이 컴퓨터인가(localhost·127.x·::1·유닉스 소켓). +srv는 늘 원격
function isLocalUri(uri) {
  const match = /^mongodb(\+srv)?:\/\/(?:[^@/]*@)?([^/?]+)/.exec(String(uri));
  if (!match || match[1]) return false;
  return match[2].split(',').every((entry) => {
    const host = entry.startsWith('[') ? entry.slice(1, entry.indexOf(']')) : entry.split(':')[0];
    return host === 'localhost' || host === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) || /^%2F/i.test(host);
  });
}

// 빌드 뒤에 고친 소스(낡은 dist). 소스가 없는 배포본이면 그 쌍은 건너뛴다. 빌드 결과가 없으면 낡은 것으로 본다
function staleDist(mtimeMs = (file) => fs.statSync(file).mtimeMs, root = SERVER_DIR) {
  const stale = [];
  for (const [src, built] of DIST_SOURCES) {
    let srcTime;
    try {
      srcTime = mtimeMs(path.join(root, src));
    } catch {
      continue;
    }
    let builtTime;
    try {
      builtTime = mtimeMs(path.join(root, built));
    } catch {
      builtTime = -Infinity;
    }
    if (srcTime > builtTime) stale.push(src);
  }
  return stale;
}

// 서버와 같은 계산: 마커 시작점과 NEW 기간
function loadServer(startPointPath = START_POINT_PATH, newCellsPath = NEW_CELLS_PATH) {
  try {
    const { startPublic } = require(startPointPath);
    const { NEW_WINDOW_MS, NEW_LOOKBACK_MS } = require(newCellsPath);
    if (typeof startPublic !== 'function' || !(NEW_WINDOW_MS > 0) || !(NEW_LOOKBACK_MS > 0)) throw new Error('bad build');
    return { startPublic, newWindowMs: NEW_WINDOW_MS, newLookbackMs: NEW_LOOKBACK_MS };
  } catch {
    throw new Error('dist/runs/start-point.js·new-cells.js가 없다. 먼저 빌드한다: pnpm --filter @stride/server build');
  }
}

// 배치 하나만 고르는 필터. 이름이 비었거나 형식이 틀리면 던진다 — { seedBatch: undefined }는 꼬리표 없는 문서(실제 사용자 러닝)까지 고른다
function batchFilter(batch) {
  if (typeof batch !== 'string' || !BATCH_PATTERN.test(batch)) throw new Error('배치 이름이 비었거나 형식이 틀리다');
  return { seedBatch: batch };
}

// 운영자 확인. 이메일은 소문자로 맞춰 찾는다(scripts/set-operator.js와 같다)
async function checkOperator(users, email) {
  const user = await users.findOne({ email: String(email).trim().toLowerCase() }, { projection: { role: 1 } });
  const role = user ? (user.role ?? 'user') : null;
  return { found: Boolean(user), role, ok: role === 'operator', userId: user?._id ?? null };
}

// 같은 배치가 이미 있나(러닝·포스트·잠금 어느 쪽이든)
async function existingBatch(runs, posts, locks, batch) {
  const filter = batchFilter(batch);
  const [runCount, postCount, lockCount] = await Promise.all([
    runs.countDocuments(filter),
    posts.countDocuments(filter),
    locks.countDocuments({ _id: batch }),
  ]);
  return { runs: runCount, posts: postCount, lock: lockCount, exists: runCount + postCount + lockCount > 0 };
}

// 이 운영자에게 다른 배치의 시드 러닝이 몇 개 있나
function otherBatchRuns(runs, userId, batch) {
  return runs.countDocuments({ userId, seedBatch: { $exists: true, $ne: batchFilter(batch).seedBatch } });
}

// 이 운영자의 기존 러닝(다른 시드 배치·실제 러닝)과 새 일정을 합쳐 본다. 같은 시드·기준일이면 일정이 그대로 겹친다.
// days: 새 러닝이 있는 날(KST 출발일) 중 하루 MAX_RUNS_PER_DAY개를 넘는 날, overlaps: 기존 러닝과 시간이 겹치는 새 러닝.
// 기존 러닝의 경과 초는 routeTimes 마지막 값, 없으면 페이스 × 거리
async function scheduleConflicts(runs, userId, generated) {
  const existing = await runs.find({ userId }, { projection: { createdAt: 1, routeTimes: 1, distanceKm: 1, paceSecPerKm: 1 } }).toArray();
  const spans = [];
  for (const run of existing) {
    const end = run.createdAt instanceof Date ? run.createdAt.getTime() : NaN;
    const times = Array.isArray(run.routeTimes) ? run.routeTimes : [];
    const elapsed = times.length > 0 ? times[times.length - 1] : (run.paceSecPerKm ?? 0) * (run.distanceKm ?? 0);
    if (Number.isFinite(end) && Number.isFinite(elapsed)) spans.push({ start: end - elapsed * 1000, end });
  }
  const countByDay = (starts) => {
    const counts = new Map();
    for (const start of starts) counts.set(kstDate(new Date(start)), (counts.get(kstDate(new Date(start))) ?? 0) + 1);
    return counts;
  };
  const perDay = countByDay(spans.map((span) => span.start));
  const newPerDay = countByDay(generated.map((run) => run.startedAt.getTime()));
  let days = 0;
  for (const [day, n] of newPerDay) if (n + (perDay.get(day) ?? 0) > MAX_RUNS_PER_DAY) days++;
  const overlaps = generated.filter((run) => spans.some((span) => run.startedAt.getTime() < span.end && span.start < run.createdAt.getTime())).length;
  return { days, overlaps };
}

// 배치 잠금. 같은 _id가 이미 있으면(중복 키 11000) false
async function acquireLock(locks, batch, { now, runs }) {
  try {
    await locks.insertOne({ _id: batchFilter(batch).seedBatch, createdAt: now, runs });
    return true;
  } catch (e) {
    if (e && e.code === 11000) return false;
    throw e;
  }
}

// 만든 러닝 → runs·posts 문서. 서버가 저장하는 필드와 같고 seedBatch만 더한다.
// startPublic: 서버 start-point.js의 startPublic(빈 경로면 null). newId: ObjectId 만들기
function buildDocs(generated, { userId, batch, startPublic, newId }) {
  if (!userId || typeof userId !== 'object' || typeof userId.toHexString !== 'function') throw new Error('userId는 ObjectId여야 한다');
  const seedBatch = batchFilter(batch).seedBatch;
  const runs = [];
  const posts = [];
  for (const run of generated) {
    const runId = newId();
    const createdAt = new Date(run.createdAt.getTime());
    runs.push({
      _id: runId,
      userId,
      route: { type: 'LineString', coordinates: run.coordinates },
      startPublic: startPublic(run.coordinates),
      routeTimes: run.routeTimes,
      distanceKm: run.distanceKm,
      paceSecPerKm: run.paceSecPerKm,
      routeImageUrl: '',
      photoUrls: [],
      description: run.description,
      seedBatch,
      createdAt,
      updatedAt: createdAt,
      __v: 0,
    });
    posts.push({
      _id: newId(),
      runId,
      userId,
      likes: [],
      cheerLog: [],
      seedBatch,
      createdAt,
      updatedAt: createdAt,
      __v: 0,
    });
  }
  return { runs, posts };
}

// 개수만: 러닝·포스트 수, 거리 합, 지역별 러닝 수, 날짜 범위(KST), 기준일 며칠 전, 하루 최대 러닝 수
function summarize(generated, refDate) {
  const byRegion = {};
  const perDay = new Map();
  let totalKm = 0;
  let first = Infinity;
  let last = -Infinity;
  for (const run of generated) {
    const region = run.region || '(지역 없음)';
    byRegion[region] = (byRegion[region] ?? 0) + 1;
    totalKm += run.distanceKm;
    first = Math.min(first, run.createdAt.getTime());
    last = Math.max(last, run.createdAt.getTime());
    const day = kstDate(run.startedAt);
    perDay.set(day, (perDay.get(day) ?? 0) + 1);
  }
  const refMs = refMidnightMs(refDate);
  const daysAgo = (t) => Math.round(((refMs - t) / DAY_MS) * 10) / 10;
  const any = generated.length > 0;
  return {
    runs: generated.length,
    posts: generated.length,
    totalKm: Math.round(totalKm * 10) / 10,
    byRegion,
    from: any ? kstDate(new Date(first)) : null,
    to: any ? kstDate(new Date(last)) : null,
    daysAgo: any ? { min: daysAgo(last), max: daysAgo(first) } : null,
    days: perDay.size,
    maxPerDay: any ? Math.max(...perDay.values()) : 0,
  };
}

// MongoDB 오류 문구에는 문서가 통째로 들어갈 수 있다(예: 2dsphere 색인 오류에 경로 좌표). 코드만 찍는다
function safeError(e) {
  if (e && typeof e === 'object' && 'code' in e && e.code !== undefined) return `MongoDB 오류 code=${e.code}${e.codeName ? ` ${e.codeName}` : ''}`;
  if (e && typeof e === 'object' && 'name' in e && /^Mongo/.test(String(e.name))) return String(e.name);
  return e instanceof Error ? e.message : String(e);
}

async function insertChunks(collection, docs, chunk = INSERT_CHUNK) {
  for (let i = 0; i < docs.length; i += chunk) await collection.insertMany(docs.slice(i, i + chunk), { ordered: true });
}

// 러닝 → 포스트 → 잠금 순서로 지운다(보이는 러닝부터 없앤다). 끊겨도 다시 돌리면 남은 것을 지운다
async function rollback(runs, posts, locks, batch, { dryRun = false } = {}) {
  const filter = batchFilter(batch);
  if (dryRun) {
    const [runCount, postCount, lockCount] = await Promise.all([
      runs.countDocuments(filter),
      posts.countDocuments(filter),
      locks.countDocuments({ _id: batch }),
    ]);
    return { runs: runCount, posts: postCount, lock: lockCount };
  }
  const runResult = await runs.deleteMany(filter);
  const postResult = await posts.deleteMany(filter);
  const lockResult = await locks.deleteMany({ _id: batch });
  return { runs: runResult.deletedCount, posts: postResult.deletedCount, lock: lockResult.deletedCount };
}

function readRoutes(routesPath = ROUTES_PATH) {
  if (!fs.existsSync(routesPath)) throw new Error(`seed-data/${path.basename(routesPath)}이 없다`);
  return JSON.parse(fs.readFileSync(routesPath, 'utf8'));
}

// deps: env({ MONGODB_URI }), openDb(uri) → { db, close }, log, now, staleSources, loadServer, readRoutes, newId.
// 반환값은 종료 코드(0 성공, 1 오류, 2 거절)
async function main(argv, deps) {
  const { openDb, log, env = {}, now = new Date() } = deps;
  const args = parseArgs(argv, now);
  if (args.error) {
    log(`${args.error}\n${USAGE}`);
    return 1;
  }
  const target = resolveDbTarget(env.MONGODB_URI, args.local);
  if (target.error) {
    log(`${target.error}\n${USAGE}`);
    return 1;
  }
  const tag = args.dryRun ? '[dry-run] ' : '';
  const connect = async () => {
    const opened = await openDb(target.uri);
    log(`${tag}DB ${opened.db.databaseName} (${target.local ? '로컬' : '원격'})`);
    return opened;
  };

  if (args.mode === 'rollback') {
    const { db, close } = await connect();
    try {
      const counts = await rollback(db.collection('runs'), db.collection('posts'), db.collection(LOCK_COLLECTION), args.batch, { dryRun: args.dryRun });
      log(`${tag}배치 ${args.batch} ${args.dryRun ? '지울 것' : '지움'}: 러닝 ${counts.runs}, 포스트 ${counts.posts}, 잠금 ${counts.lock}`);
      return 0;
    } finally {
      await close();
    }
  }

  // DB에 붙기 전에 빌드를 확인하고, 만들고, 검사한다
  const stale = (deps.staleSources ?? staleDist)();
  if (stale.length > 0) {
    log(`빌드 뒤에 고친 소스가 있다(${stale.join(', ')}). 다시 빌드한다: pnpm --filter @stride/server build`);
    return 1;
  }
  const server = (deps.loadServer ?? loadServer)();
  const routesPath = setPaths(args.set ?? undefined, path.join(__dirname, 'seed-data')).routesPath;
  const routes = (deps.readRoutes ?? readRoutes)(routesPath);
  if (args.set) log(`${tag}코스 묶음 ${args.set}: ${path.basename(routesPath)}`);
  const { runs: generated, skipped } = generateRuns(routes, { refDate: args.refDate });
  const problems = [...generated.flatMap((run) => validateRun(run, { refDate: args.refDate })), ...validateSchedule(generated)];
  if (skipped.length > 0) log(`${tag}건너뛴 코스 ${skipped.length}개: ${skipped.map((s) => `${s.id}(${s.reason})`).join(', ')}`);
  if (generated.length === 0) problems.push('만든 러닝이 없다');
  if (problems.length > 0) {
    log(`${tag}검사 실패 ${problems.length}건, 쓰지 않는다:\n  ${problems.slice(0, 10).join('\n  ')}`);
    return 1;
  }
  // 지금 시각으로 다시 확인: 가장 늦게 끝난 러닝이 NEW 기간(최근 7일 + 직전 28일)보다 앞이어야 NEW·밀도에 걸리지 않는다
  const latestEnd = Math.max(...generated.map((run) => run.createdAt.getTime()));
  if (latestEnd >= now.getTime() - server.newWindowMs - server.newLookbackMs) {
    log(`${tag}가장 늦은 러닝이 지금부터 ${(server.newWindowMs + server.newLookbackMs) / DAY_MS}일 안에 끝난다(NEW·밀도에 걸린다). 쓰지 않는다`);
    return 1;
  }

  const { db, close } = await connect();
  try {
    const [users, runs, posts, locks] = ['users', 'runs', 'posts', LOCK_COLLECTION].map((name) => db.collection(name));
    const operator = await checkOperator(users, args.email);
    log(`${tag}운영자 확인: found=${operator.found ? 'yes' : 'no'} role=${operator.role ?? '-'}`);
    if (!operator.ok) {
      log(`${tag}운영자 계정이 아니라 멈춘다`);
      return 2;
    }
    const existing = await existingBatch(runs, posts, locks, args.batch);
    if (existing.exists) {
      log(`${tag}배치 ${args.batch}가 이미 있다(러닝 ${existing.runs}, 포스트 ${existing.posts}, 잠금 ${existing.lock}). 다른 이름을 쓰거나 --rollback=${args.batch}로 먼저 지운다`);
      return 2;
    }
    const others = await otherBatchRuns(runs, operator.userId, args.batch);
    if (others > 0 && !args.allowAdditionalBatch) {
      log(`${tag}이 운영자에게 다른 배치의 시드 러닝이 ${others}개 있다. 더 넣으려면 --allow-additional-batch를 준다`);
      return 2;
    }
    const conflicts = await scheduleConflicts(runs, operator.userId, generated);
    if (conflicts.days > 0 || conflicts.overlaps > 0) {
      log(`${tag}이 운영자의 기존 러닝과 일정이 맞지 않는다(하루 ${MAX_RUNS_PER_DAY}개를 넘는 날 ${conflicts.days}일, 시간이 겹치는 러닝 ${conflicts.overlaps}개). 다른 --ref-date를 쓴다`);
      return 2;
    }
    const docs = buildDocs(generated, { userId: operator.userId, batch: args.batch, startPublic: server.startPublic, newId: deps.newId });
    const noStart = docs.runs.filter((run) => !run.startPublic).length;
    if (noStart > 0) {
      log(`${tag}시작점(startPublic)이 없는 러닝 ${noStart}개, 쓰지 않는다`);
      return 1;
    }
    const summary = summarize(generated, args.refDate);
    log(`${tag}배치 ${args.batch}, 기준일 ${args.refDate}: 러닝 ${summary.runs}, 포스트 ${summary.posts}, 거리 합 ${summary.totalKm}km, 날짜 ${summary.from} ~ ${summary.to}(KST)`);
    log(`${tag}일정: 기준일 ${summary.daysAgo.min}~${summary.daysAgo.max}일 전, ${summary.days}일, 하루 최대 ${summary.maxPerDay}개, 시간 겹침 없음`);
    log(`${tag}지역별 러닝: ${Object.entries(summary.byRegion).map(([region, n]) => `${region} ${n}`).join(', ')}`);
    if (others > 0) log(`${tag}다른 배치의 시드 러닝 ${others}개에 더한다(--allow-additional-batch)`);
    if (args.dryRun) return 0;

    if (!(await acquireLock(locks, args.batch, { now, runs: docs.runs.length }))) {
      log(`배치 ${args.batch} 잠금이 이미 있다(다른 실행이 넣는 중이거나 끊긴 배치). --rollback=${args.batch}로 지운 뒤 다시 한다`);
      return 2;
    }
    try {
      await insertChunks(posts, docs.posts);
      await insertChunks(runs, docs.runs);
    } catch (e) {
      const left = await existingBatch(runs, posts, locks, args.batch).catch(() => null);
      const counts = left ? `러닝 ${left.runs}, 포스트 ${left.posts} 들어감` : '들어간 수 확인 못 함';
      log(`넣다가 멈췄다(${counts}): ${safeError(e)}. 되돌리기: node scripts/seed-courses.js --rollback=${args.batch}`);
      return 1;
    }
    const inserted = await existingBatch(runs, posts, locks, args.batch);
    log(`넣음: 러닝 ${inserted.runs}, 포스트 ${inserted.posts}. 되돌리기: node scripts/seed-courses.js --rollback=${args.batch}`);
    return inserted.runs === docs.runs.length && inserted.posts === docs.posts.length ? 0 : 1;
  } finally {
    await close();
  }
}

if (require.main === module) {
  const mongoose = require('mongoose');
  main(process.argv.slice(2), {
    env: { MONGODB_URI: process.env.MONGODB_URI },
    openDb: async (uri) => {
      await mongoose.connect(uri);
      return { db: mongoose.connection.db, close: () => mongoose.disconnect() };
    },
    log: console.log,
    newId: () => new mongoose.Types.ObjectId(),
  })
    .then((code) => { process.exitCode = code; })
    .catch((e) => {
      console.error(safeError(e));
      process.exitCode = 1;
    });
}

module.exports = {
  ROUTES_PATH,
  START_POINT_PATH,
  NEW_CELLS_PATH,
  LOCK_COLLECTION,
  BATCH_PATTERN,
  parseArgs,
  resolveDbTarget,
  isLocalUri,
  staleDist,
  loadServer,
  batchFilter,
  checkOperator,
  existingBatch,
  otherBatchRuns,
  scheduleConflicts,
  acquireLock,
  buildDocs,
  summarize,
  rollback,
  safeError,
  readRoutes,
  main,
};
