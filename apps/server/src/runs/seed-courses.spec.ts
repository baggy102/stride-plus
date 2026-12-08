import * as fs from 'fs';
import * as path from 'path';
import { Types } from 'mongoose';
import { startPublic } from './start-point';
import { normalizeRouteTimes } from './runs.service';

// scripts/seed-courses.js(코스 더미 러닝 넣기, 시드 데이터 Phase 4)의 순수 부분과 흐름. 실제 DB 대신 아래 가짜 컬렉션에 돌린다
type LngLat = [number, number];
type Doc = Record<string, unknown>;
type Routes = { courses: { id: string; region: string; coords: LngLat[] }[] };
type GeneratedRun = { region: string; coordinates: LngLat[]; routeTimes: number[]; distanceKm: number; paceSecPerKm: number; description: string; createdAt: Date };
type Args =
  | { error: string }
  | { mode: 'insert'; email: string; batch: string; dryRun: boolean; refDate: string }
  | { mode: 'rollback'; batch: string; dryRun: boolean };
type Collection = ReturnType<typeof fakeCollection>;
type Deps = {
  openDb: () => Promise<{ db: { collection: (name: string) => Collection }; close: () => Promise<void> }>;
  log: (line: string) => void;
  loadStartPublic?: () => typeof startPublic;
  readRoutes?: () => unknown;
  newId: () => Types.ObjectId;
  now?: Date;
};

const seed = require('../../scripts/seed-courses.js') as {
  START_POINT_PATH: string;
  ROUTES_PATH: string;
  parseArgs: (argv: string[], now?: Date) => Args;
  batchFilter: (batch: unknown) => { seedBatch: string };
  checkOperator: (users: Collection, email: string) => Promise<{ found: boolean; role: string | null; ok: boolean; userId: unknown }>;
  existingBatch: (runs: Collection, posts: Collection, batch: string) => Promise<{ runs: number; posts: number; exists: boolean }>;
  buildDocs: (
    generated: GeneratedRun[],
    options: { userId: unknown; batch: string; startPublic: typeof startPublic; newId: () => Types.ObjectId },
  ) => { runs: Doc[]; posts: Doc[] };
  summarize: (generated: GeneratedRun[]) => { runs: number; posts: number; totalKm: number; byRegion: Record<string, number>; from: string; to: string };
  rollback: (runs: Collection, posts: Collection, batch: unknown, options?: { dryRun?: boolean }) => Promise<{ runs: number; posts: number }>;
  safeError: (e: unknown) => string;
  loadStartPublic: (modulePath?: string) => typeof startPublic;
  main: (argv: string[], deps: Deps) => Promise<number>;
};
const gen = require('../../scripts/seed-data/generate-runs.js') as {
  generateRuns: (routes: unknown, options: { refDate: string }) => { runs: GeneratedRun[] };
};

const REF = '2026-12-08';
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, '__fixtures__/seed-routes.json'), 'utf8')) as Routes;
const generated = gen.generateRuns(fixture, { refDate: REF }).runs;
const OPERATOR_EMAIL = 'operator@stride.test';

// MongoDB처럼: 필터 값이 undefined·null이면 필드가 없는 문서와도 맞는다(드라이버 기본값은 undefined를 null로 보낸다)
const same = (a: unknown, b: unknown) => (b === undefined || b === null ? a === undefined || a === null : String(a) === String(b));
const matches = (doc: Doc, filter: Doc) => Object.entries(filter).every(([k, v]) => same(doc[k], v));

// 스크립트가 쓰는 만큼만: findOne(projection) · countDocuments · insertMany · deleteMany
function fakeCollection(initial: Doc[] = [], failInsert?: Error) {
  const docs = [...initial];
  return {
    docs,
    findOne: async (filter: Doc, options?: { projection?: Record<string, number> }) => {
      const doc = docs.find((d) => matches(d, filter));
      if (!doc || !options?.projection) return doc ?? null;
      return Object.fromEntries(Object.entries(doc).filter(([k]) => k === '_id' || options.projection?.[k] === 1));
    },
    countDocuments: async (filter: Doc) => docs.filter((d) => matches(d, filter)).length,
    insertMany: async (batch: Doc[]) => {
      if (failInsert) throw failInsert;
      docs.push(...batch);
      return { insertedCount: batch.length };
    },
    deleteMany: async (filter: Doc) => {
      const keep = docs.filter((d) => !matches(d, filter));
      const deletedCount = docs.length - keep.length;
      docs.splice(0, docs.length, ...keep);
      return { deletedCount };
    },
  };
}

const operatorId = new Types.ObjectId();
const users = (): Doc[] => [
  { _id: operatorId, email: OPERATOR_EMAIL, role: 'operator', passwordHash: 'x' },
  { _id: new Types.ObjectId(), email: 'runner@stride.test', role: 'user', passwordHash: 'x' },
  { _id: new Types.ObjectId(), email: 'old@stride.test', passwordHash: 'x' }, // role 없는 옛 문서
];
const realRun = (): Doc => ({ _id: new Types.ObjectId(), userId: new Types.ObjectId(), distanceKm: 5 });

function fakeDb(options: { runs?: Doc[]; posts?: Doc[]; failInsert?: Error } = {}) {
  const cols: Record<string, Collection> = {
    users: fakeCollection(users()),
    runs: fakeCollection(options.runs ?? [realRun()], options.failInsert),
    posts: fakeCollection(options.posts ?? []),
  };
  let opened = 0;
  let closed = 0;
  const lines: string[] = [];
  const deps: Deps = {
    openDb: async () => {
      opened++;
      return { db: { collection: (name: string) => cols[name] }, close: async () => { closed++; } };
    },
    log: (line) => lines.push(line),
    loadStartPublic: () => startPublic,
    readRoutes: () => fixture,
    newId: () => new Types.ObjectId(),
    now: new Date('2026-12-08T03:00:00Z'),
  };
  return { cols, deps, lines, opened: () => opened, closed: () => closed };
}

// 로그에 좌표(소수 넷째 자리 이상)와 이메일이 없어야 한다
const expectNoPrivateData = (lines: string[]) => {
  const text = lines.join('\n');
  expect(text).not.toMatch(/\d+\.\d{4,}/);
  expect(text).not.toMatch(/@/);
};

describe('seed-courses: 인자', () => {
  it('넣기: 이메일은 소문자로, 기준일은 받은 그대로', () => {
    expect(seed.parseArgs(['--email= Operator@Stride.TEST ', '--batch=courses-2026.12_a', '--dry-run', '--ref-date=2026-12-01'])).toEqual({
      mode: 'insert', email: OPERATOR_EMAIL, batch: 'courses-2026.12_a', dryRun: true, refDate: '2026-12-01',
    });
  });

  it('기준일 기본값은 오늘(KST)', () => {
    // UTC 12월 7일 16:30 = KST 12월 8일 01:30
    expect(seed.parseArgs(['--email=a@b.c', '--batch=b1'], new Date('2026-12-07T16:30:00Z'))).toMatchObject({ refDate: '2026-12-08', dryRun: false });
  });

  it('되돌리기', () => {
    expect(seed.parseArgs(['--rollback=b1'])).toEqual({ mode: 'rollback', batch: 'b1', dryRun: false });
    expect(seed.parseArgs(['--rollback=b1', '--dry-run'])).toEqual({ mode: 'rollback', batch: 'b1', dryRun: true });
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
  ])('거절: %j', (argv, message) => {
    const args = seed.parseArgs(argv as string[]);
    expect('error' in args && args.error).toContain(message);
    expect('error' in args && args.error).not.toContain('a@b.c');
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

  it('같은 배치가 러닝이나 포스트에 하나라도 있으면 있다고 본다', async () => {
    const runs = fakeCollection([{ seedBatch: 'b1' }, realRun()]);
    const posts = fakeCollection([{ seedBatch: 'b2' }]);
    expect(await seed.existingBatch(runs, posts, 'b1')).toEqual({ runs: 1, posts: 0, exists: true });
    expect(await seed.existingBatch(runs, posts, 'b2')).toEqual({ runs: 0, posts: 1, exists: true });
    expect(await seed.existingBatch(runs, posts, 'b3')).toEqual({ runs: 0, posts: 0, exists: false });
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

  it('요약은 개수만: 러닝·포스트, 거리 합, 지역별, 날짜 범위(KST)', () => {
    const summary = seed.summarize(generated);
    expect(summary.runs).toBe(generated.length);
    expect(summary.posts).toBe(generated.length);
    expect(summary.totalKm).toBeCloseTo(generated.reduce((s, r) => s + r.distanceKm, 0), 1);
    expect(Object.values(summary.byRegion).reduce((a, b) => a + b, 0)).toBe(generated.length);
    expect(Object.keys(summary.byRegion).sort()).toEqual(['서울 강동', '서울 서초', '성남', '용인']);
    expect(summary.from <= summary.to).toBe(true);
    expect(summary.from >= '2026-09-09' && summary.to <= '2026-11-03').toBe(true);
  });

  it('빌드된 start-point를 읽는다. 없으면 빌드하라고 알린다', () => {
    expect(seed.START_POINT_PATH.replace(/\\/g, '/')).toMatch(/apps\/server\/dist\/runs\/start-point$/);
    expect(seed.ROUTES_PATH.replace(/\\/g, '/')).toMatch(/apps\/server\/scripts\/seed-data\/routes\.json$/);
    expect(seed.loadStartPublic(require.resolve('./start-point'))).toBe(startPublic);
    expect(() => seed.loadStartPublic(path.join(__dirname, 'no-such-start-point'))).toThrow('pnpm --filter @stride/server build');
  });
});

describe('seed-courses: 되돌리기', () => {
  const tagged = () => ({
    runs: fakeCollection([{ seedBatch: 'b1' }, { seedBatch: 'b1' }, { seedBatch: 'b2' }, realRun(), realRun()]),
    posts: fakeCollection([{ seedBatch: 'b1' }, { seedBatch: 'b2' }, { runId: new Types.ObjectId() }]),
  });

  it('그 배치의 러닝과 포스트만 지운다', async () => {
    const { runs, posts } = tagged();
    expect(await seed.rollback(runs, posts, 'b1')).toEqual({ runs: 2, posts: 1 });
    expect(runs.docs).toHaveLength(3);
    expect(runs.docs.filter((d) => d.seedBatch === undefined)).toHaveLength(2);
    expect(posts.docs.map((d) => d.seedBatch)).toEqual(['b2', undefined]);
  });

  it('--dry-run은 세기만 한다', async () => {
    const { runs, posts } = tagged();
    expect(await seed.rollback(runs, posts, 'b1', { dryRun: true })).toEqual({ runs: 2, posts: 1 });
    expect(runs.docs).toHaveLength(5);
    expect(posts.docs).toHaveLength(3);
  });

  it('배치 이름이 없으면 아무것도 지우지 않는다', async () => {
    const { runs, posts } = tagged();
    await expect(seed.rollback(runs, posts, undefined)).rejects.toThrow();
    await expect(seed.rollback(runs, posts, '')).rejects.toThrow();
    expect(runs.docs).toHaveLength(5);
    expect(posts.docs).toHaveLength(3);
  });
});

describe('seed-courses: 흐름(main)', () => {
  it('--dry-run: 확인하고 개수만 찍고 쓰지 않는다. 좌표·이메일은 찍지 않는다', async () => {
    const t = fakeDb();
    expect(await seed.main([`--email=${OPERATOR_EMAIL}`, '--batch=b1', '--dry-run', `--ref-date=${REF}`], t.deps)).toBe(0);
    expect(t.cols.runs.docs).toHaveLength(1);
    expect(t.cols.posts.docs).toHaveLength(0);
    expect(t.lines).toContain('[dry-run] 운영자 확인: found=yes role=operator');
    expect(t.lines.join('\n')).toMatch(/러닝 12, 포스트 12, 거리 합 [\d.]+km, 날짜 2026-\d\d-\d\d ~ 2026-\d\d-\d\d\(KST\)/);
    expect(t.lines.join('\n')).toMatch(/지역별 러닝: .*용인 \d/);
    expect(t.lines.join('\n')).toContain('건너뛴 코스 1개: test-empty(too_few_points)');
    expectNoPrivateData(t.lines);
    expect(t.closed()).toBe(t.opened());
  });

  it('넣기 → 같은 배치 다시 넣기는 거절 → 되돌리기', async () => {
    const t = fakeDb();
    expect(await seed.main([`--email=${OPERATOR_EMAIL}`, '--batch=b1', `--ref-date=${REF}`], t.deps)).toBe(0);
    const seeded = t.cols.runs.docs.filter((d) => d.seedBatch === 'b1');
    expect(seeded).toHaveLength(12);
    expect(t.cols.posts.docs).toHaveLength(12);
    expect(seeded.every((d) => d.userId === operatorId)).toBe(true);
    expect(t.lines[t.lines.length - 1]).toBe('넣음: 러닝 12, 포스트 12. 되돌리기: node scripts/seed-courses.js --rollback=b1');

    expect(await seed.main([`--email=${OPERATOR_EMAIL}`, '--batch=b1', `--ref-date=${REF}`], t.deps)).toBe(2);
    expect(t.cols.runs.docs).toHaveLength(13);
    expect(t.lines[t.lines.length - 1]).toMatch(/배치 b1가 이미 있다\(러닝 12, 포스트 12\)/);

    expect(await seed.main(['--rollback=b1'], t.deps)).toBe(0);
    expect(t.cols.runs.docs).toHaveLength(1);
    expect(t.cols.runs.docs[0].seedBatch).toBeUndefined();
    expect(t.cols.posts.docs).toHaveLength(0);
    expect(t.lines[t.lines.length - 1]).toBe('배치 b1 지움: 러닝 12, 포스트 12');
    expectNoPrivateData(t.lines);
    expect(t.closed()).toBe(t.opened());
  });

  it.each([
    ['runner@stride.test', 'found=yes role=user'],
    ['old@stride.test', 'found=yes role=user'],
    ['nobody@stride.test', 'found=no role=-'],
  ])('운영자가 아니면(%s) 멈추고 쓰지 않는다', async (email, line) => {
    const t = fakeDb();
    expect(await seed.main([`--email=${email}`, '--batch=b1', `--ref-date=${REF}`], t.deps)).toBe(2);
    expect(t.lines).toContain(`운영자 확인: ${line}`);
    expect(t.cols.runs.docs).toHaveLength(1);
    expect(t.cols.posts.docs).toHaveLength(0);
    expectNoPrivateData(t.lines);
  });

  it('인자가 틀리거나 만든 러닝이 검사를 못 넘으면 DB에 붙지 않는다', async () => {
    const t = fakeDb();
    expect(await seed.main(['--batch=b1'], t.deps)).toBe(1);
    expect(t.lines[0]).toContain('사용: node scripts/seed-courses.js');
    t.deps.readRoutes = () => ({ courses: [fixture.courses.find((c) => c.id === 'test-empty')] });
    expect(await seed.main([`--email=${OPERATOR_EMAIL}`, '--batch=b1'], t.deps)).toBe(1);
    expect(t.lines[t.lines.length - 1]).toMatch(/검사 실패 1건, 쓰지 않는다/);
    expect(t.opened()).toBe(0);
  });

  it('넣다가 실패하면 오류 코드만 찍고(문서·좌표 없이) 되돌리기를 알려 준다', async () => {
    const geoError = Object.assign(new Error(`Can't extract geo keys: { route: { coordinates: [[127.1234567, 37.1234567]] } }`), { code: 16755, codeName: 'Location16755' });
    const t = fakeDb({ failInsert: geoError });
    expect(await seed.main([`--email=${OPERATOR_EMAIL}`, '--batch=b1', `--ref-date=${REF}`], t.deps)).toBe(1);
    expect(t.lines[t.lines.length - 1]).toBe(
      '넣다가 멈췄다(러닝 0, 포스트 0 들어감): MongoDB 오류 code=16755 Location16755. 되돌리기: node scripts/seed-courses.js --rollback=b1',
    );
    expectNoPrivateData(t.lines);
    expect(t.closed()).toBe(t.opened());
  });

  it('safeError: MongoDB 오류는 코드만, 스크립트 오류는 문구', () => {
    expect(seed.safeError(Object.assign(new Error('E11000 dup key: { email: "a@b.c" }'), { code: 11000 }))).toBe('MongoDB 오류 code=11000');
    expect(seed.safeError(Object.assign(new Error('connect ECONNREFUSED'), { name: 'MongoServerSelectionError' }))).toBe('MongoServerSelectionError');
    expect(seed.safeError(new Error('seed-data/routes.json이 없다'))).toBe('seed-data/routes.json이 없다');
  });
});
