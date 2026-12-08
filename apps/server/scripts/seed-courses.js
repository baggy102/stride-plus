// 코스 더미 러닝 넣기(시드 데이터 Phase 4). seed-data/routes.json의 코스마다 더미 러닝(코스당 2~5개, 평균 3개)을
// 운영자 계정의 러닝으로 넣고, 러닝마다 포스트를 하나 만든다(응원할 수 있게). 러닝은 seed-data/generate-runs.js가 만든다.
// - 쓰기 전 확인: 그 이메일의 사용자가 있고 role이 operator인가, 같은 seedBatch가 이미 있는가(같은 배치를 두 번 넣지 않는다)
// - 넣은 러닝과 포스트에는 seedBatch 꼬리표를 단다. --rollback=<배치>가 그 배치만 지운다
// - mongoose 모델이 아니라 드라이버 컬렉션으로 넣는다: timestamps가 과거 createdAt·updatedAt을 덮어쓰지 않게
// - 필드와 타입은 서버가 저장하는 것과 같다(RunsService.create, PostsService.create). userId·runId는 ObjectId —
//   문자열로 넣으면 조회가 깨진다(scripts/fix-userid-type.js)
// - startPublic은 서버와 같은 코드(빌드된 dist/runs/start-point.js)로 계산한다. 그래서 먼저 빌드한다
// - 좌표와 이메일은 로그에 찍지 않는다. 운영자 확인은 찾았는지와 role만 찍는다
// 사용: pnpm --filter @stride/server build
//       node scripts/seed-courses.js --email=<운영자 이메일> --batch=<이름> [--dry-run] [--ref-date=YYYY-MM-DD]
//       node scripts/seed-courses.js --rollback=<이름> [--dry-run]
//       (MONGODB_URI가 없으면 로컬 DB. --ref-date 기본값은 오늘(KST). --dry-run은 읽기와 확인만 하고 쓰지 않는다)
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { generateRuns, validateRun, kstDate, refMidnightMs } = require('./seed-data/generate-runs');

const ROUTES_PATH = path.join(__dirname, 'seed-data/routes.json');
const START_POINT_PATH = path.join(__dirname, '../dist/runs/start-point');
const INSERT_CHUNK = 200;
// 배치 이름: 영문·숫자·.-_ 64자까지(필터에 그대로 들어간다)
const BATCH_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const USAGE = [
  '사용: node scripts/seed-courses.js --email=<운영자 이메일> --batch=<이름> [--dry-run] [--ref-date=YYYY-MM-DD]',
  '      node scripts/seed-courses.js --rollback=<이름> [--dry-run]',
].join('\n');

// 인자 → { mode: 'insert' | 'rollback', ... } 또는 { error }. 오류 문구에 이메일을 넣지 않는다
function parseArgs(argv, now = new Date()) {
  const opts = { dryRun: false };
  for (const arg of argv) {
    if (arg === '--dry-run') opts.dryRun = true;
    else {
      const match = /^--(email|batch|ref-date|rollback)=(.*)$/.exec(arg);
      // 이름만 찍는다(값이나 --가 없는 인자에는 이메일이 들어 있을 수 있다)
      if (!match) return { error: /^--[a-z-]+(=|$)/.test(arg) ? `알 수 없는 인자: ${arg.split('=')[0]}` : '인자는 --이름=값 형식이다' };
      opts[match[1]] = match[2];
    }
  }
  if (opts.rollback !== undefined) {
    if (opts.email !== undefined || opts.batch !== undefined || opts['ref-date'] !== undefined) {
      return { error: '--rollback은 --dry-run 말고 다른 인자와 같이 쓸 수 없다' };
    }
    if (!BATCH_PATTERN.test(opts.rollback)) return { error: '배치 이름은 영문·숫자·.-_ 64자까지' };
    return { mode: 'rollback', batch: opts.rollback, dryRun: opts.dryRun };
  }
  const email = String(opts.email ?? '').trim().toLowerCase();
  if (!email) return { error: '--email이 필요하다' };
  if (opts.batch === undefined) return { error: '--batch가 필요하다' };
  if (!BATCH_PATTERN.test(opts.batch)) return { error: '배치 이름은 영문·숫자·.-_ 64자까지' };
  const refDate = opts['ref-date'] ?? kstDate(now);
  try {
    refMidnightMs(refDate);
  } catch {
    return { error: '--ref-date는 YYYY-MM-DD(있는 날짜)' };
  }
  return { mode: 'insert', email, batch: opts.batch, dryRun: opts.dryRun, refDate };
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

// 같은 배치가 이미 들어 있나(러닝·포스트 어느 쪽이든)
async function existingBatch(runs, posts, batch) {
  const filter = batchFilter(batch);
  const [runCount, postCount] = await Promise.all([runs.countDocuments(filter), posts.countDocuments(filter)]);
  return { runs: runCount, posts: postCount, exists: runCount + postCount > 0 };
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

// 개수만: 러닝·포스트 수, 거리 합, 지역별 러닝 수, 날짜 범위(KST)
function summarize(generated) {
  const byRegion = {};
  let totalKm = 0;
  let first = Infinity;
  let last = -Infinity;
  for (const run of generated) {
    const region = run.region || '(지역 없음)';
    byRegion[region] = (byRegion[region] ?? 0) + 1;
    totalKm += run.distanceKm;
    first = Math.min(first, run.createdAt.getTime());
    last = Math.max(last, run.createdAt.getTime());
  }
  return {
    runs: generated.length,
    posts: generated.length,
    totalKm: Math.round(totalKm * 10) / 10,
    byRegion,
    from: generated.length ? kstDate(new Date(first)) : null,
    to: generated.length ? kstDate(new Date(last)) : null,
  };
}

// MongoDB 오류 문구에는 문서가 통째로 들어갈 수 있다(예: 2dsphere 색인 오류에 경로 좌표). 코드만 찍는다
function safeError(e) {
  if (e && typeof e === 'object' && 'code' in e && e.code !== undefined) return `MongoDB 오류 code=${e.code}${e.codeName ? ` ${e.codeName}` : ''}`;
  if (e && typeof e === 'object' && 'name' in e && /^Mongo/.test(String(e.name))) return String(e.name);
  return e instanceof Error ? e.message : String(e);
}

async function insertChunks(collection, docs, chunk = INSERT_CHUNK) {
  let inserted = 0;
  for (let i = 0; i < docs.length; i += chunk) {
    inserted += (await collection.insertMany(docs.slice(i, i + chunk), { ordered: true })).insertedCount;
  }
  return inserted;
}

async function rollback(runs, posts, batch, { dryRun = false } = {}) {
  const filter = batchFilter(batch);
  if (dryRun) {
    const [runCount, postCount] = await Promise.all([runs.countDocuments(filter), posts.countDocuments(filter)]);
    return { runs: runCount, posts: postCount };
  }
  // 포스트 먼저: 중간에 끊겨도 러닝이 남으면 다시 돌려 지울 수 있다
  const postResult = await posts.deleteMany(filter);
  const runResult = await runs.deleteMany(filter);
  return { runs: runResult.deletedCount, posts: postResult.deletedCount };
}

function loadStartPublic(modulePath = START_POINT_PATH) {
  try {
    return require(modulePath).startPublic;
  } catch {
    throw new Error('dist/runs/start-point.js가 없다. 먼저 빌드한다: pnpm --filter @stride/server build');
  }
}

function readRoutes(routesPath = ROUTES_PATH) {
  if (!fs.existsSync(routesPath)) throw new Error('seed-data/routes.json이 없다');
  return JSON.parse(fs.readFileSync(routesPath, 'utf8'));
}

// deps: openDb() → { db, close }, log, loadStartPublic, readRoutes, newId, now. 반환값은 종료 코드(0 성공, 1 오류, 2 거절)
async function main(argv, deps) {
  const { openDb, log, now = new Date() } = deps;
  const args = parseArgs(argv, now);
  if (args.error) {
    log(`${args.error}\n${USAGE}`);
    return 1;
  }
  const tag = args.dryRun ? '[dry-run] ' : '';

  if (args.mode === 'rollback') {
    const { db, close } = await openDb();
    try {
      const counts = await rollback(db.collection('runs'), db.collection('posts'), args.batch, { dryRun: args.dryRun });
      log(`${tag}배치 ${args.batch} ${args.dryRun ? '지울 것' : '지움'}: 러닝 ${counts.runs}, 포스트 ${counts.posts}`);
      return 0;
    } finally {
      await close();
    }
  }

  // DB에 붙기 전에 만들고 검사한다
  const startPublic = (deps.loadStartPublic ?? loadStartPublic)();
  const routes = (deps.readRoutes ?? readRoutes)();
  const { runs: generated, skipped } = generateRuns(routes, { refDate: args.refDate });
  const problems = generated.flatMap((run) => validateRun(run, { refDate: args.refDate }));
  if (skipped.length > 0) log(`${tag}건너뛴 코스 ${skipped.length}개: ${skipped.map((s) => `${s.id}(${s.reason})`).join(', ')}`);
  if (generated.length === 0) problems.push('만든 러닝이 없다');
  if (problems.length > 0) {
    log(`${tag}검사 실패 ${problems.length}건, 쓰지 않는다:\n  ${problems.slice(0, 10).join('\n  ')}`);
    return 1;
  }

  const { db, close } = await openDb();
  try {
    const [users, runs, posts] = ['users', 'runs', 'posts'].map((name) => db.collection(name));
    const operator = await checkOperator(users, args.email);
    log(`${tag}운영자 확인: found=${operator.found ? 'yes' : 'no'} role=${operator.role ?? '-'}`);
    if (!operator.ok) {
      log(`${tag}운영자 계정이 아니라 멈춘다`);
      return 2;
    }
    const existing = await existingBatch(runs, posts, args.batch);
    if (existing.exists) {
      log(`${tag}배치 ${args.batch}가 이미 있다(러닝 ${existing.runs}, 포스트 ${existing.posts}). 다른 이름을 쓰거나 --rollback=${args.batch}로 먼저 지운다`);
      return 2;
    }
    const docs = buildDocs(generated, { userId: operator.userId, batch: args.batch, startPublic, newId: deps.newId });
    const noStart = docs.runs.filter((run) => !run.startPublic).length;
    if (noStart > 0) {
      log(`${tag}시작점(startPublic)이 없는 러닝 ${noStart}개, 쓰지 않는다`);
      return 1;
    }
    const summary = summarize(generated);
    log(`${tag}배치 ${args.batch}, 기준일 ${args.refDate}: 러닝 ${summary.runs}, 포스트 ${summary.posts}, 거리 합 ${summary.totalKm}km, 날짜 ${summary.from} ~ ${summary.to}(KST)`);
    log(`${tag}지역별 러닝: ${Object.entries(summary.byRegion).map(([region, n]) => `${region} ${n}`).join(', ')}`);
    if (args.dryRun) return 0;

    try {
      await insertChunks(runs, docs.runs);
      await insertChunks(posts, docs.posts);
    } catch (e) {
      const left = await existingBatch(runs, posts, args.batch).catch(() => null);
      const counts = left ? `러닝 ${left.runs}, 포스트 ${left.posts} 들어감` : '들어간 수 확인 못 함';
      log(`넣다가 멈췄다(${counts}): ${safeError(e)}. 되돌리기: node scripts/seed-courses.js --rollback=${args.batch}`);
      return 1;
    }
    const inserted = await existingBatch(runs, posts, args.batch);
    log(`넣음: 러닝 ${inserted.runs}, 포스트 ${inserted.posts}. 되돌리기: node scripts/seed-courses.js --rollback=${args.batch}`);
    return inserted.runs === docs.runs.length && inserted.posts === docs.posts.length ? 0 : 1;
  } finally {
    await close();
  }
}

if (require.main === module) {
  const mongoose = require('mongoose');
  const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/stride-plus';
  main(process.argv.slice(2), {
    openDb: async () => {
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
  BATCH_PATTERN,
  parseArgs,
  batchFilter,
  checkOperator,
  existingBatch,
  buildDocs,
  summarize,
  rollback,
  safeError,
  loadStartPublic,
  readRoutes,
  main,
};
