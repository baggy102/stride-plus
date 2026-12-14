import * as fs from 'fs';
import * as path from 'path';
import { Types } from 'mongoose';
import { startPublic } from './start-point';
import { normalizeRouteTimes } from './runs.service';
import { NEW_LOOKBACK_MS, NEW_WINDOW_MS } from './new-cells';

// scripts/seed-courses.js(코스 더미 러닝 넣기, 시드 데이터 Phase 4)의 순수 부분과 흐름. 실제 DB 대신 아래 가짜 컬렉션에 돌린다
type LngLat = [number, number];
type Doc = Record<string, unknown>;
type Routes = { courses: { id: string; region: string; coords: LngLat[] }[] };
type GeneratedRun = {
  region: string;
  coordinates: LngLat[];
  routeTimes: number[];
  distanceKm: number;
  paceSecPerKm: number;
  description: string;
  startedAt: Date;
  createdAt: Date;
};
type Args =
  | { error: string }
  | { mode: 'insert'; email: string; batch: string; dryRun: boolean; refDate: string; local: boolean; allowAdditionalBatch: boolean; set: string | null }
  | { mode: 'rollback'; batch: string; dryRun: boolean; local: boolean };
type Collection = ReturnType<typeof fakeCollection>;
type Server = { startPublic: typeof startPublic; newWindowMs: number; newLookbackMs: number };
type Deps = {
  env?: { MONGODB_URI?: string };
  openDb: (uri: string) => Promise<{ db: { databaseName: string; collection: (name: string) => Collection }; close: () => Promise<void> }>;
  log: (line: string) => void;
  staleSources?: () => string[];
  loadServer?: () => Server;
  readRoutes?: (routesPath?: string) => unknown;
  newId: () => Types.ObjectId;
  now?: Date;
};
type Counts = { runs: number; posts: number; lock: number };

const seed = require('../../scripts/seed-courses.js') as {
  START_POINT_PATH: string;
  NEW_CELLS_PATH: string;
  ROUTES_PATH: string;
  LOCK_COLLECTION: string;
  parseArgs: (argv: string[], now?: Date) => Args;
  resolveDbTarget: (envUri: unknown, local: boolean) => { uri: string; local: boolean } | { error: string };
  isLocalUri: (uri: string) => boolean;
  staleDist: (mtimeMs: (file: string) => number, root?: string) => string[];
  loadServer: (startPointPath?: string, newCellsPath?: string) => Server;
  batchFilter: (batch: unknown) => { seedBatch: string };
  checkOperator: (users: Collection, email: string) => Promise<{ found: boolean; role: string | null; ok: boolean; userId: unknown }>;
  existingBatch: (runs: Collection, posts: Collection, locks: Collection, batch: string) => Promise<Counts & { exists: boolean }>;
  otherBatchRuns: (runs: Collection, userId: unknown, batch: string) => Promise<number>;
  acquireLock: (locks: Collection, batch: string, options: { now: Date; runs: number }) => Promise<boolean>;
  buildDocs: (
    generated: GeneratedRun[],
    options: { userId: unknown; batch: string; startPublic: typeof startPublic; newId: () => Types.ObjectId },
  ) => { runs: Doc[]; posts: Doc[] };
  summarize: (
    generated: GeneratedRun[],
    refDate: string,
  ) => { runs: number; posts: number; totalKm: number; byRegion: Record<string, number>; from: string; to: string; daysAgo: { min: number; max: number }; days: number; maxPerDay: number };
  rollback: (runs: Collection, posts: Collection, locks: Collection, batch: unknown, options?: { dryRun?: boolean }) => Promise<Counts>;
  safeError: (e: unknown) => string;
  main: (argv: string[], deps: Deps) => Promise<number>;
};
const gen = require('../../scripts/seed-data/generate-runs.js') as {
  generateRuns: (routes: unknown, options: { refDate: string }) => { runs: GeneratedRun[] };
};

const REF = '2026-12-08';
// 2026-12-08 12:00 KST
const NOW = new Date('2026-12-08T03:00:00Z');
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, '__fixtures__/seed-routes.json'), 'utf8')) as Routes;
const generated = gen.generateRuns(fixture, { refDate: REF }).runs;
const OPERATOR_EMAIL = 'operator@stride.test';
const REMOTE_URI = 'mongodb://admin:s3cret-pass@db.example.com:27017/prod?authSource=admin';
const server: Server = { startPublic, newWindowMs: NEW_WINDOW_MS, newLookbackMs: NEW_LOOKBACK_MS };

// MongoDB처럼: 필터 값이 undefined·null이면 필드가 없는 문서와도 맞는다(드라이버 기본값은 undefined를 null로 보낸다).
// 연산자는 스크립트가 쓰는 $exists·$ne만
function same(value: unknown, cond: unknown): boolean {
  if (cond === undefined || cond === null) return value === undefined || value === null;
  if (typeof cond === 'object' && !(cond instanceof Types.ObjectId)) {
    const ops = cond as { $exists?: boolean; $ne?: unknown };
    if ('$exists' in ops && (value !== undefined) !== ops.$exists) return false;
    if ('$ne' in ops && String(value) === String(ops.$ne)) return false;
    return true;
  }
  return String(value) === String(cond);
}
const matches = (doc: Doc, filter: Doc) => Object.entries(filter).every(([k, v]) => same(doc[k], v));

// 스크립트가 쓰는 만큼만: findOne(projection) · countDocuments · insertOne(_id 중복이면 11000) · insertMany · deleteMany.
// failAfter: insertMany가 그 수만큼 넣은 뒤 오류(ordered 삽입이 중간에 멈춘 것), failDelete: deleteMany 한 번 실패
function fakeCollection(initial: Doc[] = [], options: { failAfter?: number; failDelete?: boolean; insertOneError?: unknown } = {}) {
  const docs = [...initial];
  let inserted = 0;
  let failDelete = options.failDelete ?? false;
  const col = {
    docs,
    onInsert: undefined as undefined | ((batch: Doc[]) => void),
    findOne: async (filter: Doc, opts?: { projection?: Record<string, number> }) => {
      const doc = docs.find((d) => matches(d, filter));
      if (!doc || !opts?.projection) return doc ?? null;
      return Object.fromEntries(Object.entries(doc).filter(([k]) => k === '_id' || opts.projection?.[k] === 1));
    },
    countDocuments: async (filter: Doc) => docs.filter((d) => matches(d, filter)).length,
    // projection은 무시한다(일정 확인이 읽는 필드는 그대로 있다)
    find: (filter: Doc) => ({ toArray: async () => docs.filter((d) => matches(d, filter)) }),
    insertOne: async (doc: Doc) => {
      if (options.insertOneError) throw options.insertOneError;
      if (docs.some((d) => String(d._id) === String(doc._id))) throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
      docs.push(doc);
      return { insertedId: doc._id };
    },
    insertMany: async (batch: Doc[]) => {
      col.onInsert?.(batch);
      for (const doc of batch) {
        if (options.failAfter !== undefined && inserted >= options.failAfter) {
          throw Object.assign(new Error(`Can't extract geo keys: { coordinates: [[127.1234567, 37.1234567]] }`), { code: 16755, codeName: 'Location16755' });
        }
        docs.push(doc);
        inserted++;
      }
      return { insertedCount: batch.length };
    },
    deleteMany: async (filter: Doc) => {
      if (failDelete) {
        failDelete = false;
        throw Object.assign(new Error('network'), { name: 'MongoNetworkError' });
      }
      const keep = docs.filter((d) => !matches(d, filter));
      const deletedCount = docs.length - keep.length;
      docs.splice(0, docs.length, ...keep);
      return { deletedCount };
    },
  };
  return col;
}

const operatorId = new Types.ObjectId();
const users = (): Doc[] => [
  { _id: operatorId, email: OPERATOR_EMAIL, role: 'operator', passwordHash: 'x' },
  { _id: new Types.ObjectId(), email: 'runner@stride.test', role: 'user', passwordHash: 'x' },
  { _id: new Types.ObjectId(), email: 'old@stride.test', passwordHash: 'x' }, // role 없는 옛 문서
];
const realRun = (): Doc => ({ _id: new Types.ObjectId(), userId: new Types.ObjectId(), distanceKm: 5 });

type FakeOptions = { runs?: Doc[]; posts?: Doc[]; locks?: Doc[]; runsFailAfter?: number; postsFailAfter?: number; lockError?: unknown; postsFailDelete?: boolean };
function fakeDb(options: FakeOptions = {}) {
  const cols: Record<string, Collection> = {
    users: fakeCollection(users()),
    runs: fakeCollection(options.runs ?? [realRun()], { failAfter: options.runsFailAfter }),
    posts: fakeCollection(options.posts ?? [], { failAfter: options.postsFailAfter, failDelete: options.postsFailDelete }),
    seed_batches: fakeCollection(options.locks ?? [], { insertOneError: options.lockError }),
  };
  let opened = 0;
  let closed = 0;
  const uris: string[] = [];
  const lines: string[] = [];
  const deps: Deps = {
    env: {},
    openDb: async (uri) => {
      opened++;
      uris.push(uri);
      return { db: { databaseName: 'stride-test', collection: (name: string) => cols[name] }, close: async () => { closed++; } };
    },
    log: (line) => lines.push(line),
    staleSources: () => [],
    loadServer: () => server,
    readRoutes: () => fixture,
    newId: () => new Types.ObjectId(),
    now: NOW,
  };
  return { cols, deps, lines, uris, opened: () => opened, closed: () => closed };
}
const seeded = (col: Collection, batch = 'b1') => col.docs.filter((d) => d.seedBatch === batch);
const insertArgs = (...extra: string[]) => [`--email=${OPERATOR_EMAIL}`, '--batch=b1', `--ref-date=${REF}`, '--local', ...extra];

// 로그에 좌표(소수 넷째 자리 이상), 이메일, DB 주소·계정이 없어야 한다
const expectNoPrivateData = (lines: string[]) => {
  const text = lines.join('\n');
  expect(text).not.toMatch(/\d+\.\d{4,}/);
  expect(text).not.toMatch(/@/);
  expect(text).not.toMatch(/mongodb:|s3cret|example\.com|127\.0\.0\.1/);
};

describe('seed-courses: 인자', () => {
  it('넣기: 이메일은 소문자로, 기준일은 받은 그대로', () => {
    expect(seed.parseArgs(['--email= Operator@Stride.TEST ', '--batch=courses-2026.12_a', '--dry-run', '--ref-date=2026-12-01'], NOW)).toEqual({
      mode: 'insert', email: OPERATOR_EMAIL, batch: 'courses-2026.12_a', dryRun: true, refDate: '2026-12-01', local: false, allowAdditionalBatch: false, set: null,
    });
    expect(seed.parseArgs(['--email=a@b.c', '--batch=b1', '--set=gg2'], NOW)).toMatchObject({ mode: 'insert', set: 'gg2' });
    expect(seed.parseArgs(['--email=a@b.c', '--batch=b1', '--local', '--allow-additional-batch'], NOW)).toMatchObject({ local: true, allowAdditionalBatch: true });
  });

  it('기준일 기본값은 오늘(KST)', () => {
    // UTC 12월 7일 16:30 = KST 12월 8일 01:30
    expect(seed.parseArgs(['--email=a@b.c', '--batch=b1'], new Date('2026-12-07T16:30:00Z'))).toMatchObject({ refDate: '2026-12-08', dryRun: false });
  });

  it('기준일이 오늘(KST)보다 뒤면 거절한다', () => {
    // UTC 12월 7일 16:30 = KST 12월 8일. 12월 8일은 되고 12월 9일은 안 된다(UTC로는 아직 12월 7일이어도)
    const now = new Date('2026-12-07T16:30:00Z');
    expect(seed.parseArgs(['--email=a@b.c', '--batch=b1', '--ref-date=2026-12-08'], now)).toMatchObject({ refDate: '2026-12-08' });
    const future = seed.parseArgs(['--email=a@b.c', '--batch=b1', '--ref-date=2026-12-09'], now);
    expect('error' in future && future.error).toContain('오늘(KST 2026-12-08)보다 뒤');
  });

  it('되돌리기', () => {
    expect(seed.parseArgs(['--rollback=b1'])).toEqual({ mode: 'rollback', batch: 'b1', dryRun: false, local: false });
    expect(seed.parseArgs(['--rollback=b1', '--dry-run', '--local'])).toEqual({ mode: 'rollback', batch: 'b1', dryRun: true, local: true });
  });

  it.each([
    [['--batch=b1'], '--email'],
    [['--email=a@b.c'], '--batch'],
    [['--email=', '--batch=b1'], '--email'],
    [['--email=a@b.c', '--batch='], '배치'],
    [['--email=a@b.c', '--batch=a b'], '배치'],
    [['--email=a@b.c', '--batch={"$ne":1}'], '배치'],
    [['--email=a@b.c', '--batch=b1', '--ref-date=2026-02-30'], '--ref-date'],
    [['--email=a@b.c', '--batch=b1', '--ref-date=2026/12/08'], '--ref-date'],
    [['--email=a@b.c', '--batch=b1', '--force'], '--force'],
    [['a@b.c', '--batch=b1'], '--이름=값'],
    [['--Email=a@b.c', '--batch=b1'], '--이름=값'],
    [['--rollback='], '배치'],
    [['--rollback=b1', '--email=a@b.c'], '--rollback'],
    [['--rollback=b1', '--batch=b2'], '--rollback'],
    [['--rollback=b1', '--allow-additional-batch'], '--rollback'],
    [['--rollback=b1', '--set=gg2'], '--rollback'],
    [['--email=a@b.c', '--batch=b1', '--set=../courses'], '--set'],
    [['--email=a@b.c', '--batch=b1', '--set=GG2'], '--set'],
    [['--email=a@b.c', '--batch=b1', '--set='], '--set'],
  ])('거절: %j', (argv, message) => {
    const args = seed.parseArgs(argv as string[], NOW);
    expect('error' in args && args.error).toContain(message);
    expect('error' in args && args.error).not.toContain('a@b.c');
  });
});

describe('seed-courses: DB 대상(MONGODB_URI · --local)', () => {
  it('MONGODB_URI가 없으면 --local일 때만 로컬 DB, 둘 다 있으면 거절', () => {
    expect(seed.resolveDbTarget(undefined, false)).toEqual({ error: expect.stringContaining('--local') });
    expect(seed.resolveDbTarget('  ', false)).toEqual({ error: expect.stringContaining('--local') });
    expect(seed.resolveDbTarget(undefined, true)).toEqual({ uri: 'mongodb://127.0.0.1:27017/stride-plus', local: true });
    expect(seed.resolveDbTarget(REMOTE_URI, false)).toEqual({ uri: REMOTE_URI, local: false });
    expect(seed.resolveDbTarget(REMOTE_URI, true)).toEqual({ error: expect.stringContaining('같이 쓰지 않는다') });
  });

  it.each([
    ['mongodb://127.0.0.1:27017/stride-plus', true],
    ['mongodb://localhost/stride-plus', true],
    ['mongodb://user:pw@localhost:27017,127.0.0.2:27018/x?replicaSet=rs', true],
    ['mongodb://[::1]:27017/x', true],
    ['mongodb://%2Ftmp%2Fmongodb-27017.sock/x', true],
    [REMOTE_URI, false],
    ['mongodb://localhost:27017,db.example.com:27017/x', false],
    ['mongodb+srv://u:p@cluster0.abcde.mongodb.net/prod', false],
    ['mongodb://127.0.0.1.example.com/x', false],
    ['not a uri', false],
  ])('로컬 여부: %s → %s', (uri, local) => {
    expect(seed.isLocalUri(uri as string)).toBe(local);
  });

  it('URI도 --local도 없으면 DB에 붙지 않고 멈춘다', async () => {
    const t = fakeDb();
    expect(await seed.main([`--email=${OPERATOR_EMAIL}`, '--batch=b1', '--dry-run'], t.deps)).toBe(1);
    expect(await seed.main(['--rollback=b1'], t.deps)).toBe(1);
    expect(t.lines.join('\n')).toContain('MONGODB_URI가 없다. 로컬 DB에 넣으려면 --local을 준다');
    expect(t.opened()).toBe(0);
  });

  it('붙은 뒤 DB 이름과 로컬 여부만 찍는다 — URI·계정·호스트는 찍지 않는다', async () => {
    const t = fakeDb();
    t.deps.env = { MONGODB_URI: REMOTE_URI };
    expect(await seed.main([`--email=${OPERATOR_EMAIL}`, '--batch=b1', '--dry-run'], t.deps)).toBe(0);
    expect(t.uris).toEqual([REMOTE_URI]);
    expect(t.lines).toContain('[dry-run] DB stride-test (원격)');
    expectNoPrivateData(t.lines);
    const local = fakeDb();
    expect(await seed.main(['--rollback=b1', '--local'], local.deps)).toBe(0);
    expect(local.uris).toEqual(['mongodb://127.0.0.1:27017/stride-plus']);
    expect(local.lines[0]).toBe('DB stride-test (로컬)');
    expectNoPrivateData(local.lines);
  });
});

describe('seed-courses: 빌드 확인(dist)', () => {
  const root = '/srv/server';
  const at = (times: Record<string, number>) => (file: string) => {
    const key = path.relative(root, file);
    if (!(key in times)) throw new Error('ENOENT');
    return times[key];
  };

  it('소스가 빌드 결과보다 새로우면 낡은 것으로 본다(빌드 결과가 없어도)', () => {
    const fresh = {
      'src/runs/start-point.ts': 1, 'dist/runs/start-point.js': 2,
      'src/runs/home-privacy.ts': 1, 'dist/runs/home-privacy.js': 2,
      'src/runs/new-cells.ts': 1, 'dist/runs/new-cells.js': 2,
    };
    expect(seed.staleDist(at(fresh), root)).toEqual([]);
    expect(seed.staleDist(at({ ...fresh, 'src/runs/home-privacy.ts': 3 }), root)).toEqual(['src/runs/home-privacy.ts']);
    expect(seed.staleDist(at({ ...fresh, 'src/runs/start-point.ts': 5 }), root)).toEqual(['src/runs/start-point.ts']);
    const noBuild = { 'src/runs/start-point.ts': 1, 'src/runs/home-privacy.ts': 1, 'src/runs/new-cells.ts': 1 };
    expect(seed.staleDist(at(noBuild), root)).toEqual(['src/runs/start-point.ts', 'src/runs/home-privacy.ts', 'src/runs/new-cells.ts']);
    // 소스가 없는 배포본: 비교할 것이 없다
    expect(seed.staleDist(at({}), root)).toEqual([]);
  });

  it('낡은 dist면 다시 빌드하라고 하고 DB에 붙지 않는다', async () => {
    const t = fakeDb();
    t.deps.staleSources = () => ['src/runs/start-point.ts'];
    expect(await seed.main(insertArgs('--dry-run'), t.deps)).toBe(1);
    expect(t.lines[0]).toBe('빌드 뒤에 고친 소스가 있다(src/runs/start-point.ts). 다시 빌드한다: pnpm --filter @stride/server build');
    expect(t.opened()).toBe(0);
  });

  it('빌드된 start-point·new-cells를 읽는다. 없으면 빌드하라고 알린다', () => {
    expect(seed.START_POINT_PATH.replace(/\\/g, '/')).toMatch(/apps\/server\/dist\/runs\/start-point$/);
    expect(seed.NEW_CELLS_PATH.replace(/\\/g, '/')).toMatch(/apps\/server\/dist\/runs\/new-cells$/);
    expect(seed.ROUTES_PATH.replace(/\\/g, '/')).toMatch(/apps\/server\/scripts\/seed-data\/routes\.json$/);
    expect(seed.loadServer(require.resolve('./start-point'), require.resolve('./new-cells'))).toEqual(server);
    expect(() => seed.loadServer(path.join(__dirname, 'no-such-start-point'), require.resolve('./new-cells'))).toThrow('pnpm --filter @stride/server build');
  });
});

describe('seed-courses: 쓰기 전 확인', () => {
  it('운영자 확인: role이 operator인 사용자만 통과, 이메일은 소문자로 찾는다', async () => {
    const col = fakeCollection(users());
    expect(await seed.checkOperator(col, OPERATOR_EMAIL)).toEqual({ found: true, role: 'operator', ok: true, userId: operatorId });
    expect(await seed.checkOperator(col, ' OPERATOR@stride.test ')).toMatchObject({ found: true, ok: true });
    expect(await seed.checkOperator(col, 'runner@stride.test')).toMatchObject({ found: true, role: 'user', ok: false });
    expect(await seed.checkOperator(col, 'old@stride.test')).toMatchObject({ found: true, role: 'user', ok: false });
    expect(await seed.checkOperator(col, 'nobody@stride.test')).toEqual({ found: false, role: null, ok: false, userId: null });
  });

  it('같은 배치가 러닝·포스트·잠금 어디에든 있으면 있다고 본다', async () => {
    const runs = fakeCollection([{ seedBatch: 'b1' }, realRun()]);
    const posts = fakeCollection([{ seedBatch: 'b2' }]);
    const locks = fakeCollection([{ _id: 'b3' }]);
    expect(await seed.existingBatch(runs, posts, locks, 'b1')).toEqual({ runs: 1, posts: 0, lock: 0, exists: true });
    expect(await seed.existingBatch(runs, posts, locks, 'b2')).toEqual({ runs: 0, posts: 1, lock: 0, exists: true });
    expect(await seed.existingBatch(runs, posts, locks, 'b3')).toEqual({ runs: 0, posts: 0, lock: 1, exists: true });
    expect(await seed.existingBatch(runs, posts, locks, 'b4')).toEqual({ runs: 0, posts: 0, lock: 0, exists: false });
  });

  it('이 운영자의 다른 배치 시드 러닝만 센다(다른 사용자·꼬리표 없는 러닝·같은 배치는 빼고)', async () => {
    const runs = fakeCollection([
      { userId: operatorId, seedBatch: 'old' },
      { userId: operatorId, seedBatch: 'old' },
      { userId: operatorId, seedBatch: 'b1' },
      { userId: operatorId },
      { userId: new Types.ObjectId(), seedBatch: 'other-user' },
    ]);
    expect(await seed.otherBatchRuns(runs, operatorId, 'b1')).toBe(2);
    expect(await seed.otherBatchRuns(runs, new Types.ObjectId(), 'b1')).toBe(0);
  });

  it('배치 잠금: 처음 한 번만 잡힌다(중복 키면 false), 다른 오류는 던진다', async () => {
    const locks = fakeCollection();
    expect(await seed.acquireLock(locks, 'b1', { now: NOW, runs: 12 })).toBe(true);
    expect(locks.docs).toEqual([{ _id: 'b1', createdAt: NOW, runs: 12 }]);
    expect(await seed.acquireLock(locks, 'b1', { now: NOW, runs: 12 })).toBe(false);
    expect(locks.docs).toHaveLength(1);
    const broken = fakeCollection([], { insertOneError: Object.assign(new Error('down'), { name: 'MongoNetworkError' }) });
    await expect(seed.acquireLock(broken, 'b2', { now: NOW, runs: 1 })).rejects.toThrow('down');
    await expect(seed.acquireLock(locks, '', { now: NOW, runs: 1 })).rejects.toThrow();
  });

  it('배치 필터는 이름 하나만 — 빈 이름이나 연산자는 던진다(꼬리표 없는 실제 러닝을 고르지 않게)', () => {
    expect(seed.batchFilter('b1')).toEqual({ seedBatch: 'b1' });
    for (const bad of [undefined, null, '', ' ', 'a b', { $ne: null }, ['b1'], '$where']) {
      expect(() => seed.batchFilter(bad)).toThrow();
    }
  });
});

describe('seed-courses: 문서', () => {
  const { runs, posts } = seed.buildDocs(generated, { userId: operatorId, batch: 'b1', startPublic, newId: () => new Types.ObjectId() });

  it('러닝 문서: 서버 create()가 저장하는 필드·타입 + seedBatch', () => {
    expect(runs).toHaveLength(generated.length);
    runs.forEach((doc, i) => {
      const src = generated[i];
      expect(Object.keys(doc).sort()).toEqual(
        ['__v', '_id', 'createdAt', 'description', 'distanceKm', 'paceSecPerKm', 'photoUrls', 'route', 'routeImageUrl', 'routeTimes', 'seedBatch', 'startPublic', 'updatedAt', 'userId'].sort(),
      );
      expect(doc._id).toBeInstanceOf(Types.ObjectId);
      expect(doc.userId).toBeInstanceOf(Types.ObjectId);
      expect(doc.userId).toBe(operatorId);
      expect(doc.route).toEqual({ type: 'LineString', coordinates: src.coordinates });
      expect(doc.routeTimes).toBe(src.routeTimes);
      expect(normalizeRouteTimes(doc.routeTimes as number[], src.coordinates.length)).toBe(doc.routeTimes);
      expect(doc).toMatchObject({ distanceKm: src.distanceKm, paceSecPerKm: src.paceSecPerKm, description: src.description, routeImageUrl: '', photoUrls: [], seedBatch: 'b1', __v: 0 });
      expect(doc.createdAt).toBeInstanceOf(Date);
      expect((doc.createdAt as Date).getTime()).toBe(src.createdAt.getTime());
      expect((doc.updatedAt as Date).getTime()).toBe(src.createdAt.getTime());
    });
    expect(new Set(runs.map((r) => String(r._id))).size).toBe(runs.length);
  });

  it('startPublic은 서버 계산(start-point.ts)과 같다 — 집 근처 100m를 자른 경로의 첫 점', () => {
    for (const doc of runs) {
      const coords = (doc.route as { coordinates: LngLat[] }).coordinates;
      expect(doc.startPublic).toEqual(startPublic(coords));
      expect(doc.startPublic).not.toBeNull();
      expect((doc.startPublic as { coordinates: LngLat }).coordinates).not.toEqual(coords[0]);
    }
    // 빈 경로면 null(마커로 잡히지 않는다)
    const empty = seed.buildDocs([{ ...generated[0], coordinates: [], routeTimes: [] }], { userId: operatorId, batch: 'b1', startPublic, newId: () => new Types.ObjectId() });
    expect(empty.runs[0].startPublic).toBeNull();
  });

  it('포스트 문서: 러닝마다 하나, runId·userId는 ObjectId, 응원 빈 배열, 같은 시각과 꼬리표', () => {
    expect(posts).toHaveLength(runs.length);
    posts.forEach((post, i) => {
      expect(Object.keys(post).sort()).toEqual(['__v', '_id', 'cheerLog', 'createdAt', 'likes', 'runId', 'seedBatch', 'updatedAt', 'userId'].sort());
      expect(post.runId).toBeInstanceOf(Types.ObjectId);
      expect(post.runId).toBe(runs[i]._id);
      expect(post.userId).toBe(operatorId);
      expect(post).toMatchObject({ likes: [], cheerLog: [], seedBatch: 'b1', __v: 0 });
      expect((post.createdAt as Date).getTime()).toBe((runs[i].createdAt as Date).getTime());
      expect((post.updatedAt as Date).getTime()).toBe((runs[i].updatedAt as Date).getTime());
    });
    expect(new Set(posts.map((p) => String(p.runId))).size).toBe(posts.length);
  });

  it('userId가 문자열이면 던진다(fix-userid-type.js로 고쳤던 실수)', () => {
    expect(() => seed.buildDocs(generated, { userId: String(operatorId), batch: 'b1', startPublic, newId: () => new Types.ObjectId() })).toThrow('ObjectId');
  });

  it('요약은 개수만: 러닝·포스트, 거리 합, 지역별, 날짜 범위(KST), 기준일 며칠 전, 하루 최대', () => {
    const summary = seed.summarize(generated, REF);
    expect(summary.runs).toBe(generated.length);
    expect(summary.posts).toBe(generated.length);
    expect(summary.totalKm).toBeCloseTo(generated.reduce((s, r) => s + r.distanceKm, 0), 1);
    expect(Object.values(summary.byRegion).reduce((a, b) => a + b, 0)).toBe(generated.length);
    expect(Object.keys(summary.byRegion).sort()).toEqual(['서울 강동', '서울 서초', '성남', '용인']);
    expect(summary.from <= summary.to).toBe(true);
    expect(summary.daysAgo.min).toBeGreaterThanOrEqual(35);
    expect(summary.daysAgo.max).toBeLessThanOrEqual(120);
    expect(summary.maxPerDay).toBeLessThanOrEqual(2);
  });
});

describe('seed-courses: 되돌리기', () => {
  const tagged = (postsFailDelete = false) => ({
    runs: fakeCollection([{ seedBatch: 'b1' }, { seedBatch: 'b1' }, { seedBatch: 'b2' }, realRun(), realRun()]),
    posts: fakeCollection([{ seedBatch: 'b1' }, { seedBatch: 'b2' }, { runId: new Types.ObjectId() }], { failDelete: postsFailDelete }),
    locks: fakeCollection([{ _id: 'b1' }, { _id: 'b2' }]),
  });

  it('그 배치의 러닝·포스트·잠금만 지운다', async () => {
    const { runs, posts, locks } = tagged();
    expect(await seed.rollback(runs, posts, locks, 'b1')).toEqual({ runs: 2, posts: 1, lock: 1 });
    expect(runs.docs).toHaveLength(3);
    expect(runs.docs.filter((d) => d.seedBatch === undefined)).toHaveLength(2);
    expect(posts.docs.map((d) => d.seedBatch)).toEqual(['b2', undefined]);
    expect(locks.docs).toEqual([{ _id: 'b2' }]);
  });

  it('--dry-run은 세기만 한다', async () => {
    const { runs, posts, locks } = tagged();
    expect(await seed.rollback(runs, posts, locks, 'b1', { dryRun: true })).toEqual({ runs: 2, posts: 1, lock: 1 });
    expect(runs.docs).toHaveLength(5);
    expect(posts.docs).toHaveLength(3);
    expect(locks.docs).toHaveLength(2);
  });

  it('러닝부터 지우고, 중간에 끊겨도 다시 돌리면 남은 것(포스트·잠금)을 지운다', async () => {
    const { runs, posts, locks } = tagged(true);
    await expect(seed.rollback(runs, posts, locks, 'b1')).rejects.toThrow('network');
    // 보이는 러닝은 이미 없다. 잠금이 남아 같은 배치를 다시 넣지 못한다
    expect(seeded(runs)).toHaveLength(0);
    expect(seeded(posts)).toHaveLength(1);
    expect(locks.docs).toHaveLength(2);
    expect(await seed.rollback(runs, posts, locks, 'b1')).toEqual({ runs: 0, posts: 1, lock: 1 });
    expect(seeded(posts)).toHaveLength(0);
    expect(locks.docs).toEqual([{ _id: 'b2' }]);
  });

  it('배치 이름이 없으면 아무것도 지우지 않는다', async () => {
    const { runs, posts, locks } = tagged();
    await expect(seed.rollback(runs, posts, locks, undefined)).rejects.toThrow();
    await expect(seed.rollback(runs, posts, locks, '')).rejects.toThrow();
    expect(runs.docs).toHaveLength(5);
    expect(posts.docs).toHaveLength(3);
    expect(locks.docs).toHaveLength(2);
  });
});

describe('seed-courses: 흐름(main)', () => {
  it('--dry-run: 확인하고 개수만 찍고 쓰지 않는다(잠금도 잡지 않는다). 좌표·이메일은 찍지 않는다', async () => {
    const t = fakeDb();
    expect(await seed.main(insertArgs('--dry-run'), t.deps)).toBe(0);
    expect(t.cols.runs.docs).toHaveLength(1);
    expect(t.cols.posts.docs).toHaveLength(0);
    expect(t.cols.seed_batches.docs).toHaveLength(0);
    expect(t.lines).toContain('[dry-run] 운영자 확인: found=yes role=operator');
    const text = t.lines.join('\n');
    expect(text).toMatch(/러닝 12, 포스트 12, 거리 합 [\d.]+km, 날짜 2026-\d\d-\d\d ~ 2026-\d\d-\d\d\(KST\)/);
    expect(text).toMatch(/일정: 기준일 [\d.]+~[\d.]+일 전, \d+일, 하루 최대 [12]개, 시간 겹침 없음/);
    expect(text).toMatch(/지역별 러닝: .*용인 \d/);
    expect(text).toContain('건너뛴 코스 1개: test-empty(too_few_points)');
    expectNoPrivateData(t.lines);
    expect(t.closed()).toBe(t.opened());
  });

  it('넣기: 잠금 → 포스트 → 러닝. 러닝이 들어가는 순간 그 포스트는 이미 있다', async () => {
    const t = fakeDb();
    const order: string[] = [];
    t.cols.posts.onInsert = () => order.push('posts');
    t.cols.runs.onInsert = (batch) => {
      order.push('runs');
      // 보이는 러닝마다 포스트가 먼저 있다(응원 버튼이 post_not_found가 되지 않게)
      const postRunIds = new Set(t.cols.posts.docs.map((p) => String(p.runId)));
      expect(batch.every((run) => postRunIds.has(String(run._id)))).toBe(true);
      expect(t.cols.seed_batches.docs).toEqual([{ _id: 'b1', createdAt: NOW, runs: 12 }]);
    };
    expect(await seed.main(insertArgs(), t.deps)).toBe(0);
    expect(order).toEqual(['posts', 'runs']);
    expect(seeded(t.cols.runs)).toHaveLength(12);
    expect(seeded(t.cols.posts)).toHaveLength(12);
    expect(seeded(t.cols.runs).every((d) => d.userId === operatorId)).toBe(true);
    expect(t.lines[t.lines.length - 1]).toBe('넣음: 러닝 12, 포스트 12. 되돌리기: node scripts/seed-courses.js --rollback=b1');
  });

  it('같은 배치 다시 넣기는 거절 → 되돌리기 → 다시 넣을 수 있다', async () => {
    const t = fakeDb();
    expect(await seed.main(insertArgs(), t.deps)).toBe(0);
    expect(await seed.main(insertArgs(), t.deps)).toBe(2);
    expect(t.cols.runs.docs).toHaveLength(13);
    expect(t.lines[t.lines.length - 1]).toMatch(/배치 b1가 이미 있다\(러닝 12, 포스트 12, 잠금 1\)/);

    expect(await seed.main(['--rollback=b1', '--local'], t.deps)).toBe(0);
    expect(t.cols.runs.docs).toHaveLength(1);
    expect(t.cols.runs.docs[0].seedBatch).toBeUndefined();
    expect(t.cols.posts.docs).toHaveLength(0);
    expect(t.cols.seed_batches.docs).toHaveLength(0);
    expect(t.lines[t.lines.length - 1]).toBe('배치 b1 지움: 러닝 12, 포스트 12, 잠금 1');

    expect(await seed.main(insertArgs(), t.deps)).toBe(0);
    expect(seeded(t.cols.runs)).toHaveLength(12);
    expectNoPrivateData(t.lines);
    expect(t.closed()).toBe(t.opened());
  });

  it('남은 잠금(끊긴 배치)이나 동시에 잡힌 잠금이면 쓰지 않고 거절한다', async () => {
    const stale = fakeDb({ locks: [{ _id: 'b1', createdAt: NOW, runs: 12 }] });
    expect(await seed.main(insertArgs(), stale.deps)).toBe(2);
    expect(stale.lines[stale.lines.length - 1]).toMatch(/러닝 0, 포스트 0, 잠금 1/);
    // 확인과 잠금 사이에 다른 실행이 잠금을 잡았다(중복 키)
    const race = fakeDb({ lockError: Object.assign(new Error('E11000 duplicate key'), { code: 11000 }) });
    expect(await seed.main(insertArgs(), race.deps)).toBe(2);
    expect(race.lines[race.lines.length - 1]).toContain('잠금이 이미 있다');
    for (const t of [stale, race]) {
      expect(seeded(t.cols.runs)).toHaveLength(0);
      expect(seeded(t.cols.posts)).toHaveLength(0);
    }
  });

  it('이 운영자에게 다른 배치가 있으면 거절, --allow-additional-batch면 더한다', async () => {
    const older = [{ _id: new Types.ObjectId(), userId: operatorId, seedBatch: 'old' }];
    const refused = fakeDb({ runs: older });
    expect(await seed.main(insertArgs(), refused.deps)).toBe(2);
    expect(refused.lines[refused.lines.length - 1]).toBe('이 운영자에게 다른 배치의 시드 러닝이 1개 있다. 더 넣으려면 --allow-additional-batch를 준다');
    expect(seeded(refused.cols.runs)).toHaveLength(0);
    expect(refused.cols.seed_batches.docs).toHaveLength(0);

    const allowed = fakeDb({ runs: older });
    expect(await seed.main(insertArgs('--allow-additional-batch'), allowed.deps)).toBe(0);
    expect(seeded(allowed.cols.runs)).toHaveLength(12);
    expect(allowed.lines).toContain('다른 배치의 시드 러닝 1개에 더한다(--allow-additional-batch)');
  });

  it('이 운영자의 기존 러닝과 하루 2개를 넘거나 시간이 겹치면 거절한다(--allow-additional-batch여도)', async () => {
    // 같은 기준일로 배치를 하나 더: 같은 시드라 일정이 그대로 겹친다
    const t = fakeDb();
    expect(await seed.main(insertArgs(), t.deps)).toBe(0);
    const second = [`--email=${OPERATOR_EMAIL}`, '--batch=b2', `--ref-date=${REF}`, '--local', '--allow-additional-batch'];
    expect(await seed.main([...second, '--dry-run'], t.deps)).toBe(2);
    expect(await seed.main(second, t.deps)).toBe(2);
    expect(t.lines[t.lines.length - 1]).toMatch(/^이 운영자의 기존 러닝과 일정이 맞지 않는다\(하루 2개를 넘는 날 \d+일, 시간이 겹치는 러닝 12개\)/);
    expect(seeded(t.cols.runs, 'b2')).toHaveLength(0);
    expect(t.cols.seed_batches.docs).toHaveLength(1);
    // 기준일을 충분히 앞으로 옮기면 겹치지 않아 더한다
    expect(await seed.main([...second.filter((a) => !a.startsWith('--ref-date')), '--ref-date=2026-08-01'], t.deps)).toBe(0);
    expect(seeded(t.cols.runs, 'b2')).toHaveLength(12);

    // 첫 배치라도 운영자의 실제 러닝과 시간이 겹치면 거절(경과 시간은 routeTimes 마지막 값)
    const first = generated[0];
    const real = { _id: new Types.ObjectId(), userId: operatorId, createdAt: new Date(first.createdAt.getTime() + 60_000), routeTimes: [0, 600], distanceKm: 2, paceSecPerKm: 300 };
    const t2 = fakeDb({ runs: [real] });
    expect(await seed.main(insertArgs(), t2.deps)).toBe(2);
    expect(t2.lines[t2.lines.length - 1]).toMatch(/시간이 겹치는 러닝 1개/);
    expect(t2.cols.posts.docs).toHaveLength(0);
    expectNoPrivateData([...t.lines, ...t2.lines]);
  });

  it('러닝을 넣다 끊기면: 포스트만 남고(보이지 않는다) 되돌리기로 모두 지운다', async () => {
    const t = fakeDb({ runsFailAfter: 5 });
    expect(await seed.main(insertArgs(), t.deps)).toBe(1);
    expect(t.lines[t.lines.length - 1]).toBe(
      '넣다가 멈췄다(러닝 5, 포스트 12 들어감): MongoDB 오류 code=16755 Location16755. 되돌리기: node scripts/seed-courses.js --rollback=b1',
    );
    // 들어간 러닝 5개는 모두 포스트가 있다
    const postRunIds = new Set(seeded(t.cols.posts).map((p) => String(p.runId)));
    expect(seeded(t.cols.runs).every((run) => postRunIds.has(String(run._id)))).toBe(true);
    // 잠금이 남아 같은 배치를 그대로 다시 넣지 않는다
    expect(await seed.main(insertArgs(), t.deps)).toBe(2);
    expect(await seed.main(['--rollback=b1', '--local'], t.deps)).toBe(0);
    expect(t.lines[t.lines.length - 1]).toBe('배치 b1 지움: 러닝 5, 포스트 12, 잠금 1');
    expect(seeded(t.cols.runs)).toHaveLength(0);
    expect(seeded(t.cols.posts)).toHaveLength(0);
    expect(t.cols.seed_batches.docs).toHaveLength(0);
    expectNoPrivateData(t.lines);
  });

  it('포스트를 넣다 끊기면 러닝은 하나도 들어가지 않는다', async () => {
    const t = fakeDb({ postsFailAfter: 3 });
    expect(await seed.main(insertArgs(), t.deps)).toBe(1);
    expect(seeded(t.cols.runs)).toHaveLength(0);
    expect(seeded(t.cols.posts)).toHaveLength(3);
    expect(await seed.main(['--rollback=b1', '--local'], t.deps)).toBe(0);
    expect(t.lines[t.lines.length - 1]).toBe('배치 b1 지움: 러닝 0, 포스트 3, 잠금 1');
  });

  it('가장 늦은 러닝이 지금부터 NEW 기간(35일) 안에 끝나면 쓰지 않는다', async () => {
    const t = fakeDb();
    // 기준일은 통과했지만(parseArgs), 서버 NEW 기간이 더 길면 지금 시각으로 다시 확인해 멈춘다
    t.deps.loadServer = () => ({ ...server, newLookbackMs: 100 * 24 * 3600 * 1000 });
    expect(await seed.main(insertArgs(), t.deps)).toBe(1);
    expect(t.lines[t.lines.length - 1]).toMatch(/가장 늦은 러닝이 지금부터 107일 안에 끝난다/);
    expect(t.opened()).toBe(0);
    // 미래 기준일은 인자에서 거절한다
    expect(await seed.main([`--email=${OPERATOR_EMAIL}`, '--batch=b1', '--ref-date=2026-12-09', '--local'], t.deps)).toBe(1);
    expect(t.opened()).toBe(0);
  });

  it.each([
    ['runner@stride.test', 'found=yes role=user'],
    ['old@stride.test', 'found=yes role=user'],
    ['nobody@stride.test', 'found=no role=-'],
  ])('운영자가 아니면(%s) 멈추고 쓰지 않는다', async (email, line) => {
    const t = fakeDb();
    expect(await seed.main([`--email=${email}`, '--batch=b1', `--ref-date=${REF}`, '--local'], t.deps)).toBe(2);
    expect(t.lines).toContain(`운영자 확인: ${line}`);
    expect(t.cols.runs.docs).toHaveLength(1);
    expect(t.cols.posts.docs).toHaveLength(0);
    expect(t.cols.seed_batches.docs).toHaveLength(0);
    expectNoPrivateData(t.lines);
  });

  it('인자가 틀리거나 만든 러닝이 검사를 못 넘으면 DB에 붙지 않는다', async () => {
    const t = fakeDb();
    expect(await seed.main(['--batch=b1'], t.deps)).toBe(1);
    expect(t.lines[0]).toContain('사용(apps/server에서):');
    expect(t.lines[0]).toContain('pnpm --filter @stride/server build && node scripts/seed-courses.js');
    t.deps.readRoutes = () => ({ courses: [fixture.courses.find((c) => c.id === 'test-empty')] });
    expect(await seed.main(insertArgs(), t.deps)).toBe(1);
    expect(t.lines[t.lines.length - 1]).toMatch(/검사 실패 1건, 쓰지 않는다/);
    expect(t.opened()).toBe(0);
  });

  it('--set이 있으면 그 묶음의 routes 파일을 읽는다(없으면 routes.json)', async () => {
    const t = fakeDb();
    const paths: string[] = [];
    t.deps.readRoutes = (routesPath) => {
      paths.push(String(routesPath).replace(/\\/g, '/'));
      return fixture;
    };
    expect(await seed.main(insertArgs('--dry-run', '--set=gg2'), t.deps)).toBe(0);
    expect(await seed.main(insertArgs('--dry-run'), t.deps)).toBe(0);
    expect(paths[0]).toMatch(/apps\/server\/scripts\/seed-data\/routes-gg2\.json$/);
    expect(paths[1]).toMatch(/apps\/server\/scripts\/seed-data\/routes\.json$/);
    expect(t.lines).toContain('[dry-run] 코스 묶음 gg2: routes-gg2.json');
  });

  it('safeError: MongoDB 오류는 코드만, 스크립트 오류는 문구', () => {
    expect(seed.safeError(Object.assign(new Error('E11000 dup key: { email: "a@b.c" }'), { code: 11000 }))).toBe('MongoDB 오류 code=11000');
    expect(seed.safeError(Object.assign(new Error('connect ECONNREFUSED'), { name: 'MongoServerSelectionError' }))).toBe('MongoServerSelectionError');
    expect(seed.safeError(new Error('seed-data/routes.json이 없다'))).toBe('seed-data/routes.json이 없다');
  });
});
