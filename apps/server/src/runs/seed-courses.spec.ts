import { join } from 'node:path';
import { startPublic } from './start-point';
import { distanceToRouteMeters } from './home-privacy';
import { normalizeRouteTimes } from './runs.service';
import { NEW_LOOKBACK_MS, NEW_WINDOW_MS } from './new-cells';
import { containsBannedWord } from '../common/banned-words';

type LngLat = [number, number];
type Course = { id: string; name: string; type: 'loop' | 'out-and-back' | 'point-to-point'; coordinates: LngLat[] };
type PlannedRun = {
  courseId: string;
  coordinates: LngLat[];
  routeTimes: number[];
  distanceKm: number;
  paceSecPerKm: number;
  description: string;
  createdAt: Date;
};
type Doc = Record<string, unknown> & { _id: unknown };
type RollbackResult = { runs: number; posts: number; likes: number; reports: number; deletedRuns: number; deletedPosts: number };

// scripts/seed-courses.js(운영자가 돌리는 코스 더미 넣기). 실제 DB 대신 아래 가짜 Db에 돌린다
const script = require('../../scripts/seed-courses.js') as {
  buildRuns: (courses: Course[], options?: { seed?: number; now?: number; busy?: [number, number][] }) => PlannedRun[];
  checkRuns: (runs: PlannedRun[], startPublic: (c: LngLat[]) => unknown) => void;
  validateCourses: (courses: unknown, options?: { containsBannedWord?: (t: string) => boolean }) => Course[];
  loadCourses: (file?: string, options?: { containsBannedWord?: (t: string) => boolean }) => Course[];
  scheduleStarts: (count: number, seed: number, now: number, busy?: [number, number][]) => number[];
  seed: (db: unknown, options: Record<string, unknown>) => Promise<{ runs: number; inserted: number }>;
  rollback: (db: unknown, options: Record<string, unknown>) => Promise<RollbackResult>;
  parseArgs: (argv: string[]) => Record<string, string | number | boolean>;
  lengthM: (coords: LngLat[]) => number;
  SeedError: new (message: string) => Error;
  BATCHES: string;
  MIN_DAYS_AGO: number;
  MAX_DAYS_AGO: number;
  MAX_RUN_M: number;
  PACE_MIN: number;
  PACE_MAX: number;
};

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 8, 3, 0); // 2026-12-08 12:00 KST

// 직선을 n등분한 꺾은선(약 lengthM 미터, 동쪽으로)
function line(lng: number, lat: number, lengthM: number, n = 20): LngLat[] {
  const dLng = lengthM / (111320 * Math.cos((lat * Math.PI) / 180));
  return Array.from({ length: n + 1 }, (_, i) => [lng + (dLng * i) / n, lat + (i % 2) * 0.0002] as LngLat);
}

// 약 둘레 perimeterM 미터의 사각 고리(처음 점으로 닫는다)
function ring(lng: number, lat: number, perimeterM: number): LngLat[] {
  const side = perimeterM / 4;
  const dLng = side / (111320 * Math.cos((lat * Math.PI) / 180));
  const dLat = side / 110540;
  const pts: LngLat[] = [];
  const corners: LngLat[] = [[lng, lat], [lng + dLng, lat], [lng + dLng, lat + dLat], [lng, lat + dLat]];
  for (let c = 0; c < 4; c++) {
    const [a, b] = [corners[c], corners[(c + 1) % 4]];
    for (let i = 0; i < 10; i++) pts.push([a[0] + ((b[0] - a[0]) * i) / 10, a[1] + ((b[1] - a[1]) * i) / 10]);
  }
  return [...pts, pts[0]];
}

const COURSES: Course[] = [
  { id: 'seoul-test-loop-short', name: '테스트 호수 한 바퀴', type: 'loop', coordinates: ring(127.1, 37.51, 2600) },
  { id: 'seoul-test-loop-long', name: '테스트 공원 둘레', type: 'loop', coordinates: ring(127.0, 37.55, 7200) },
  { id: 'gyeonggi-test-oab', name: '테스트 천 왕복', type: 'out-and-back', coordinates: line(127.1, 37.35, 6000) },
  { id: 'gyeonggi-test-p2p', name: '테스트 강변 편도', type: 'point-to-point', coordinates: line(126.8, 37.65, 9000) },
  { id: 'seoul-test-oab-long', name: '테스트 긴 왕복', type: 'out-and-back', coordinates: line(126.9, 37.52, 14000, 60) },
];

const kstHour = (ms: number) => new Date(ms + 9 * 3600 * 1000).getUTCHours();
const kstDay = (ms: number) => new Date(ms + 9 * 3600 * 1000).toISOString().slice(0, 10);
const startOf = (run: PlannedRun) => run.createdAt.getTime() - (run.routeTimes.at(-1) as number) * 1000;

describe('seed-courses: 코스 위 더미 러닝 만들기', () => {
  const runs = script.buildRuns(COURSES, { seed: 7, now: NOW });

  it('코스마다 2~4개를 만든다', () => {
    for (const course of COURSES) {
      const n = runs.filter((r) => r.courseId === course.id).length;
      expect(n).toBeGreaterThanOrEqual(2);
      expect(n).toBeLessThanOrEqual(4);
    }
  });

  it('같은 seed·now면 같은 결과, seed가 다르면 다른 결과', () => {
    expect(script.buildRuns(COURSES, { seed: 7, now: NOW })).toEqual(runs);
    expect(script.buildRuns(COURSES, { seed: 8, now: NOW })).not.toEqual(runs);
  });

  it('점마다 시간이 있고, 서버가 그대로 받는 시간 열이다(0에서 시작, 줄지 않음)', () => {
    for (const run of runs) {
      expect(run.routeTimes).toHaveLength(run.coordinates.length);
      expect(run.routeTimes[0]).toBe(0);
      expect(normalizeRouteTimes(run.routeTimes, run.coordinates.length)).toBe(run.routeTimes);
    }
  });

  it('점 간격은 앱 기록처럼 3초 안팎', () => {
    for (const run of runs) {
      const gaps = run.routeTimes.slice(1, -1).map((t, i) => t - run.routeTimes[i]);
      const mean = gaps.reduce((s, g) => s + g, 0) / gaps.length;
      expect(mean).toBeGreaterThan(2.7);
      expect(mean).toBeLessThan(3.3);
    }
  });

  it('distanceKm은 만든 좌표의 길이 그대로, 페이스 × 거리는 정수 초(경과 시간)로 마지막 점 시각과 1초 이내', () => {
    for (let seed = 1; seed <= 10; seed++) {
      for (const run of script.buildRuns(COURSES, { seed, now: NOW })) {
        expect(run.distanceKm).toBeCloseTo(script.lengthM(run.coordinates) / 1000, 9);
        expect(run.distanceKm * 1000).toBeLessThanOrEqual(script.MAX_RUN_M * 1.05);
        const elapsed = run.paceSecPerKm * run.distanceKm;
        expect(elapsed).toBeCloseTo(Math.round(elapsed), 6);
        // 경과 시간은 내림한 정수 초, 점 시각은 0.1초 반올림이라 최대 1초 차이
        expect(Math.abs(elapsed - (run.routeTimes.at(-1) as number))).toBeLessThanOrEqual(1);
        expect(run.paceSecPerKm).toBeGreaterThan(script.PACE_MIN * 0.95);
        expect(run.paceSecPerKm).toBeLessThanOrEqual(script.PACE_MAX);
      }
    }
  });

  it('모든 점이 코스 선에서 15m 안(GPS 흔들림만 있다)', () => {
    for (const run of runs) {
      const path = (COURSES.find((c) => c.id === run.courseId) as Course).coordinates;
      for (const p of run.coordinates) expect(distanceToRouteMeters(p, path)).toBeLessThan(15);
    }
  });

  it('왕복 코스는 돌아오고 하프를 넘지 않는다, 고리는 바퀴를 다 돌고 이름이 바퀴 수와 맞는다', () => {
    for (let seed = 1; seed <= 10; seed++) {
      for (const run of script.buildRuns([COURSES[2], COURSES[4]], { seed, now: NOW })) {
        const oneWay = script.lengthM((COURSES.find((c) => c.id === run.courseId) as Course).coordinates);
        expect(run.distanceKm * 1000).toBeGreaterThan(Math.min(oneWay * 1.5, script.MAX_RUN_M * 0.9));
        expect(run.distanceKm * 1000).toBeLessThanOrEqual(script.MAX_RUN_M * 1.03);
      }
    }
    const loops = script.buildRuns([COURSES[0], COURSES[1]], { seed: 3, now: NOW });
    const lap = script.lengthM(COURSES[0].coordinates);
    for (const run of loops.filter((r) => r.courseId === COURSES[0].id)) {
      const laps = Math.round((run.distanceKm * 1000) / lap);
      expect(Math.abs((run.distanceKm * 1000) / lap - laps)).toBeLessThan(0.06);
      expect(run.description).toBe(['', '테스트 호수 한 바퀴', '테스트 호수 두 바퀴', '테스트 호수 세 바퀴'][laps]);
    }
    for (const run of loops.filter((r) => r.courseId === COURSES[1].id)) expect(run.description).toBe('테스트 공원 둘레');
    expect(loops.some((r) => r.description !== '테스트 호수 한 바퀴' && r.courseId === COURSES[0].id)).toBe(true);
    // 「한바퀴」처럼 붙여 쓴 이름도 바꾼다
    const tight = script.buildRuns([{ ...COURSES[0], name: '호수한바퀴' }], { seed: 3, now: NOW });
    expect(tight.every((r) => r.description === '호수한바퀴' || r.description === '호수두 바퀴' || r.description === '호수세 바퀴')).toBe(true);
  });

  it('나이는 하루 중 언제 돌려도 35일 넘게~180일 안 됨: NEW(7일+28일)·밀도(7일) 계산 기간 밖', () => {
    expect(script.MIN_DAYS_AGO * DAY).toBeGreaterThanOrEqual(NEW_WINDOW_MS + NEW_LOOKBACK_MS);
    for (let hour = 0; hour < 24; hour += 2) {
      const now = NOW + hour * 3600 * 1000 + 17 * 60 * 1000;
      // 짧은 고리(달린 시간이 짧다)와 긴 왕복(달린 시간이 길다)만, 시드 몇 개로
      for (let seed = 1; seed <= 6; seed++) {
        for (const run of script.buildRuns([COURSES[0], COURSES[4]], { seed, now })) {
          const age = now - run.createdAt.getTime();
          expect(age).toBeGreaterThan(script.MIN_DAYS_AGO * DAY);
          expect(age).toBeLessThan(script.MAX_DAYS_AGO * DAY);
        }
      }
    }
  });

  it('출발은 새벽(06~09시)·저녁(19~22시), 모자랄 때만 점심(12~14시) KST이고, 러닝끼리 시간이 겹치지 않는다', () => {
    // 코스 110개 × 2~4개: 새벽·저녁 칸(날짜 × 2)을 넘겨 점심 칸까지 쓴다
    const days = script.MAX_DAYS_AGO - script.MIN_DAYS_AGO - 2;
    const many = Array.from({ length: 110 }, (_, i) => ({ ...COURSES[0], id: `seoul-test-${i}` }));
    const all = script.buildRuns(many, { seed: 11, now: NOW });
    expect(all.length).toBeGreaterThan(days * 2);
    const sorted = [...all].sort((a, b) => startOf(a) - startOf(b));
    for (let i = 1; i < sorted.length; i++) expect(startOf(sorted[i])).toBeGreaterThanOrEqual(sorted[i - 1].createdAt.getTime());
    const perDay = new Map<string, number>();
    for (const run of all) {
      const h = kstHour(startOf(run));
      expect((h >= 6 && h < 9) || (h >= 12 && h < 14) || (h >= 19 && h < 22)).toBe(true);
      perDay.set(kstDay(startOf(run)), (perDay.get(kstDay(startOf(run))) ?? 0) + 1);
    }
    expect(Math.max(...perDay.values())).toBeLessThanOrEqual(3);
    // 칸이 남으면 점심은 쓰지 않고, 날짜가 남으면 하루에 하나씩
    for (const run of runs) expect(kstHour(startOf(run)) < 12 || kstHour(startOf(run)) >= 19).toBe(true);
    expect(new Set(runs.map((run) => kstDay(startOf(run)))).size).toBe(runs.length);
  });

  it('운영자의 기존 러닝(busy)과 시간이 겹치지 않고, 칸이 모자라면 쓰기 전에 멈춘다', () => {
    // 기존 러닝: 아무 시드의 결과 전부를 바쁜 시간으로
    const busy = script.buildRuns(COURSES, { seed: 99, now: NOW }).map((run) => [startOf(run), run.createdAt.getTime()] as [number, number]);
    const placed = script.buildRuns(COURSES, { seed: 7, now: NOW, busy });
    expect(placed).toHaveLength(runs.length);
    for (const run of placed) {
      for (const [from, to] of busy) expect(startOf(run) >= to || run.createdAt.getTime() <= from).toBe(true);
    }
    const everyDay: [number, number][] = [[NOW - script.MAX_DAYS_AGO * DAY, NOW]];
    expect(() => script.scheduleStarts(1, 7, NOW, everyDay)).toThrow(/too_many_runs/);
  });

  it('지도 마커 시작점이 생기고, 설명에 금칙어가 없다', () => {
    for (const run of runs) {
      expect(startPublic(run.coordinates)).not.toBeNull();
      expect(containsBannedWord(run.description)).toBe(false);
    }
  });

  it('쓰기 전 검사: 시작점을 못 만드는 러닝은 거절한다', () => {
    expect(() => script.checkRuns(runs, startPublic)).not.toThrow();
    expect(() => script.checkRuns(runs, () => null)).toThrow(/run_invalid/);
    expect(() => script.checkRuns([{ ...runs[0], coordinates: [[NaN, NaN], [1, 1]] as LngLat[], routeTimes: [0, 3] }], startPublic)).toThrow(/run_invalid/);
  });
});

describe('seed-courses: 코스 파일 검사', () => {
  it('지역 밖·형식이 틀린 코스는 거절한다', () => {
    const ok = COURSES[0];
    expect(() => script.validateCourses([])).toThrow(script.SeedError);
    expect(() => script.validateCourses([ok, { ...ok }])).toThrow(/course_id_invalid/);
    expect(() => script.validateCourses([{ ...ok, type: 'zigzag' }])).toThrow(/course_type_invalid/);
    expect(() => script.validateCourses([{ ...COURSES[3], coordinates: line(126.6, 37.45, 3000) }])).not.toThrow();
    expect(() => script.validateCourses([{ ...COURSES[3], coordinates: line(129.0, 35.1, 3000) }])).toThrow(/course_outside_region/);
    expect(() => script.validateCourses([{ ...COURSES[3], coordinates: line(127.0, 37.5, 300) }])).toThrow(/course_too_short/);
    // 숫자가 아닌 좌표(문자열은 비교에서 숫자로 바뀌어 지역 검사를 통과한다)
    const strings = COURSES[3].coordinates.map(([a, b]) => [String(a), String(b)]);
    expect(() => script.validateCourses([{ ...COURSES[3], coordinates: strings }])).toThrow(/course_coordinates_invalid/);
  });

  it('고리는 닫혀 있어야, 왕복은 한쪽만, 고리·편도는 하프 이하', () => {
    expect(() => script.validateCourses([{ ...COURSES[0], coordinates: line(127.0, 37.5, 3000) }])).toThrow(/loop_not_closed/);
    const there = line(127.0, 37.5, 3000);
    expect(() => script.validateCourses([{ ...COURSES[2], coordinates: [...there, ...there.slice(0, -1).reverse()] }])).toThrow(/out_and_back_not_one_way/);
    expect(() => script.validateCourses([{ ...COURSES[3], coordinates: line(126.6, 37.4, 22000, 80) }])).toThrow(/course_too_long/);
    expect(() => script.validateCourses([{ ...COURSES[2], coordinates: line(126.6, 37.4, 22000, 80) }])).not.toThrow();
  });

  it('금칙어 검사를 넘기면 코스 이름도 본다', () => {
    expect(() => script.validateCourses([{ ...COURSES[0], name: '시발 호수' }], { containsBannedWord })).toThrow(/course_name_banned/);
    expect(() => script.validateCourses([COURSES[0]], { containsBannedWord })).not.toThrow();
  });

  const file = join(__dirname, '../../scripts/seed-data/courses-seoul-gyeonggi.json');
  it('저장소의 코스 파일(서울·경기 52개)이 검사를 통과하고, 만든 러닝이 모두 코스 위에 있다', () => {
    const courses = script.loadCourses(file, { containsBannedWord });
    expect(courses.length).toBeGreaterThanOrEqual(50);
    // 어떤 시드든 코스마다 최대 4개를 다 받을 칸이 있다
    for (let seed = 1; seed <= 20; seed++) expect(() => script.scheduleStarts(courses.length * 4, seed, NOW)).not.toThrow();
    expect(new Set(courses.map((c) => c.id.split('-')[0]))).toEqual(new Set(['seoul', 'gyeonggi']));
    const byId = new Map(courses.map((c) => [c.id, c]));
    const planned = script.buildRuns(courses, { now: NOW });
    script.checkRuns(planned, startPublic);
    for (const run of planned) {
      expect(containsBannedWord(run.description)).toBe(false);
      const path = (byId.get(run.courseId) as Course).coordinates;
      // 점 20개마다 하나씩 본다(전부 보면 느리다)
      for (let i = 0; i < run.coordinates.length; i += 20) expect(distanceToRouteMeters(run.coordinates[i], path)).toBeLessThan(15);
    }
  });
});

describe('seed-courses: 옵션', () => {
  it('아는 옵션만, 값 있는 옵션은 =값으로', () => {
    expect(script.parseArgs(['--email=op@x.y', '--dry-run', '--seed=0', '--batch=b2', '--courses=/tmp/c.json'])).toEqual({
      email: 'op@x.y',
      'dry-run': true,
      seed: 0,
      batch: 'b2',
      courses: '/tmp/c.json',
    });
    expect(script.parseArgs(['--rollback', '--batch=b2'])).toEqual({ rollback: true, batch: 'b2' });
  });

  it('오타·띄어 쓴 값·틀린 시드·배치 없는 지우기는 거절한다(넣기·지우기 전에 멈춘다)', () => {
    expect(() => script.parseArgs(['--dryrun'])).toThrow(/unknown_argument/);
    expect(() => script.parseArgs(['--constructor=1'])).toThrow(/unknown_argument/);
    expect(() => script.parseArgs(['--courses', '/tmp/c.json'])).toThrow(/missing_value/);
    expect(() => script.parseArgs(['--email='])).toThrow(/missing_value/);
    expect(() => script.parseArgs(['--dry-run=yes'])).toThrow(/unexpected_value/);
    expect(() => script.parseArgs(['--seed=abc'])).toThrow(/seed_invalid/);
    expect(() => script.parseArgs(['--seed=-1'])).toThrow(/seed_invalid/);
    expect(() => script.parseArgs(['op@x.y'])).toThrow(/unknown_argument/);
    expect(() => script.parseArgs(['--rollback'])).toThrow(/batch_required/);
  });
});

// 스크립트가 쓰는 만큼만: findOne · find().toArray · countDocuments · createIndex · insertOne · insertMany · deleteMany · deleteOne.
// failInsert: 그 컬렉션의 insertMany를 실패시킨다(중간 실패 흉내)
function fakeDb(seedUsers: Doc[], { failInsert }: { failInsert?: string } = {}) {
  const store: Record<string, Doc[]> = { users: seedUsers, runs: [], posts: [], reports: [], [script.BATCHES]: [] };
  const matches = (doc: Doc, filter: Record<string, unknown>): boolean =>
    Object.entries(filter).every(([key, value]) => {
      if (key === '$or') return (value as Record<string, unknown>[]).some((f) => matches(doc, f));
      if (value && typeof value === 'object' && ('$gte' in (value as object) || '$lte' in (value as object))) {
        const { $gte, $lte } = value as { $gte?: Date; $lte?: Date };
        const at = (doc[key] as Date | undefined)?.getTime();
        return at !== undefined && ($gte === undefined || at >= $gte.getTime()) && ($lte === undefined || at <= $lte.getTime());
      }
      if (value && typeof value === 'object' && '$in' in (value as object)) {
        const list = (value as { $in: unknown[] }).$in;
        const field = doc[key];
        return Array.isArray(field) ? field.some((v) => list.includes(v)) : list.includes(field);
      }
      return doc[key] === value;
    });
  const collection = (name: string) => ({
    findOne: async (filter: Record<string, unknown>) => store[name].find((d) => matches(d, filter)) ?? null,
    find: (filter: Record<string, unknown>) => ({ toArray: async () => store[name].filter((d) => matches(d, filter)) }),
    countDocuments: async (filter: Record<string, unknown>) => store[name].filter((d) => matches(d, filter)).length,
    createIndex: async () => 'ok',
    insertOne: async (doc: Doc) => {
      if (store[name].some((d) => d._id === doc._id)) throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
      store[name].push(doc);
      return { insertedId: doc._id };
    },
    insertMany: async (docs: Doc[]) => {
      if (failInsert === name) {
        store[name].push(...docs.slice(0, 1));
        throw Object.assign(new Error(`write failed ${JSON.stringify(docs[0])}`), { code: 16755 });
      }
      store[name].push(...docs);
      return { insertedCount: docs.length };
    },
    deleteMany: async (filter: Record<string, unknown>) => {
      const before = store[name].length;
      store[name] = store[name].filter((d) => !matches(d, filter));
      return { deletedCount: before - store[name].length };
    },
    deleteOne: async (filter: Record<string, unknown>) => {
      const i = store[name].findIndex((d) => matches(d, filter));
      if (i >= 0) store[name].splice(i, 1);
      return { deletedCount: i >= 0 ? 1 : 0 };
    },
  });
  return { store, collection };
}

describe('seed-courses: DB에 넣기·지우기', () => {
  let ids = 0;
  const idTimes = new Map<string, Date>();
  const newId = (date: Date) => {
    const id = `id${++ids}`;
    idTimes.set(id, date);
    return id;
  };
  const options = (extra: Record<string, unknown> = {}) => ({
    email: ' Op@Stride.test ',
    courses: COURSES.slice(0, 2),
    now: NOW,
    newId,
    startPublic,
    ...extra,
  });
  const users = (): Doc[] => [
    { _id: 'op', email: 'op@stride.test', role: 'operator' },
    { _id: 'u1', email: 'user@stride.test', role: 'user' },
  ];

  it('운영자가 아니면 넣지 않는다', async () => {
    const db = fakeDb(users());
    await expect(script.seed(db, options({ email: 'user@stride.test' }))).rejects.toThrow(/not_operator/);
    await expect(script.seed(db, options({ email: 'none@stride.test' }))).rejects.toThrow(/operator_not_found/);
    await expect(script.seed(db, options({ email: '' }))).rejects.toThrow(/email_required/);
    expect(db.store.runs).toHaveLength(0);
    expect(db.store[script.BATCHES]).toHaveLength(0);
  });

  it('dry-run은 쓰지 않는다(쓰기 전 검사는 한다)', async () => {
    const db = fakeDb(users());
    const result = await script.seed(db, options({ dryRun: true }));
    expect(result.runs).toBeGreaterThan(0);
    expect(result.inserted).toBe(0);
    expect(db.store.runs).toHaveLength(0);
    expect(db.store.posts).toHaveLength(0);
    expect(db.store[script.BATCHES]).toHaveLength(0);
    await expect(script.seed(db, options({ dryRun: true, startPublic: () => null }))).rejects.toThrow(/run_invalid/);
  });

  it('러닝마다 포스트 하나, 운영자 소유, _id 시각은 createdAt, 더미 표시는 문서가 아니라 배치 기록에', async () => {
    const db = fakeDb(users());
    const result = await script.seed(db, options());
    expect(db.store.runs).toHaveLength(result.inserted);
    expect(db.store.posts).toHaveLength(result.inserted);
    const [record] = db.store[script.BATCHES];
    expect(record).toMatchObject({ _id: 'courses-sg-v1', seed: 20261208, userId: 'op', courseIds: ['seoul-test-loop-short', 'seoul-test-loop-long'] });
    expect(record.runIds).toEqual(db.store.runs.map((r) => r._id));
    expect(record.postIds).toEqual(db.store.posts.map((p) => p._id));
    for (const run of db.store.runs) {
      expect(run.userId).toBe('op');
      expect(Object.keys(run).filter((k) => k.startsWith('seed'))).toEqual([]);
      expect(run.startPublic).toEqual(startPublic((run.route as { coordinates: LngLat[] }).coordinates));
      expect(idTimes.get(run._id as string)).toBe(run.createdAt);
      const post = db.store.posts.find((p) => p.runId === run._id) as Doc;
      expect(post).toMatchObject({ userId: 'op', likes: [], cheerLog: [] });
      expect(idTimes.get(post._id as string)).toBe(run.createdAt);
      expect(Object.keys(post).filter((k) => k.startsWith('seed'))).toEqual([]);
    }
  });

  it('운영자의 기존 러닝과 시간이 겹치지 않게 넣는다(다른 사람 러닝은 상관없다)', async () => {
    const plain = script.buildRuns(COURSES.slice(0, 2), { seed: 20261208, now: NOW });
    const target = plain[0];
    const db = fakeDb(users());
    // 운영자의 기존 러닝을 첫 더미 러닝 시각에 두면 그 칸을 피한다
    const elapsed = target.paceSecPerKm * target.distanceKm;
    db.store.runs.push({ _id: 'op-real', userId: 'op', createdAt: target.createdAt, distanceKm: target.distanceKm, paceSecPerKm: target.paceSecPerKm });
    await script.seed(db, options());
    const seeded = db.store.runs.filter((r) => r._id !== 'op-real');
    const busyFrom = target.createdAt.getTime() - elapsed * 1000;
    for (const run of seeded) {
      const end = (run.createdAt as Date).getTime();
      const start = end - (run.paceSecPerKm as number) * (run.distanceKm as number) * 1000;
      expect(start >= target.createdAt.getTime() || end <= busyFrom).toBe(true);
    }
    // 다른 사람의 러닝은 피하지 않는다: 그 시각에 다른 사람 러닝만 있으면 기존 러닝이 없을 때와 같다
    const other = fakeDb(users());
    other.store.runs.push({ _id: 'u1-real', userId: 'u1', createdAt: target.createdAt, distanceKm: target.distanceKm, paceSecPerKm: target.paceSecPerKm });
    await script.seed(other, options());
    const times = other.store.runs.filter((r) => r._id !== 'u1-real').map((r) => (r.createdAt as Date).getTime());
    expect(times).toEqual(plain.map((run) => run.createdAt.getTime()));
  });

  it('같은 배치 이름·같은 시드·이미 넣은 코스면 다시 넣지 않는다', async () => {
    const db = fakeDb(users());
    await script.seed(db, options());
    await expect(script.seed(db, options())).rejects.toThrow(/batch_exists/);
    await expect(script.seed(db, options({ batch: 'other', courses: COURSES.slice(2, 3) }))).rejects.toThrow(/seed_already_used/);
    await expect(script.seed(db, options({ batch: 'other', seed: 99 }))).rejects.toThrow(/courses_already_seeded/);
    await script.seed(db, options({ batch: 'other', seed: 99, courses: COURSES.slice(2, 4) }));
    expect(db.store[script.BATCHES]).toHaveLength(2);
  });

  it('중간에 실패하면 이유 코드만 알리고(좌표 없이), 지우기로 깨끗해진다', async () => {
    const db = fakeDb(users(), { failInsert: 'runs' });
    const error = await script.seed(db, options()).catch((e: Error) => e);
    expect(String(error)).toMatch(/insert_failed: 16755/);
    expect(String(error)).toMatch(/--rollback --batch=courses-sg-v1/);
    expect(String(error)).not.toMatch(/coordinates/);
    expect(db.store.posts.length).toBeGreaterThan(0);
    await script.rollback(db, { batch: 'courses-sg-v1' });
    expect(db.store.runs).toHaveLength(0);
    expect(db.store.posts).toHaveLength(0);
    expect(db.store[script.BATCHES]).toHaveLength(0);
  });

  it('지우기는 배치 기록에 적힌 운영자 문서만(사용자 러닝·다른 배치는 그대로), 응원·신고 수를 알린다', async () => {
    const db = fakeDb(users());
    await script.seed(db, options());
    db.store.runs.push({ _id: 'real-run', userId: 'u1' });
    db.store.posts.push({ _id: 'real-post', runId: 'real-run', userId: 'u1' });
    await script.seed(db, options({ batch: 'other-batch', seed: 5, courses: COURSES.slice(2, 3) }));
    const record = db.store[script.BATCHES].find((b) => b._id === 'courses-sg-v1') as Doc;
    const otherIds = (db.store[script.BATCHES].find((b) => b._id === 'other-batch') as Doc).runIds as unknown[];
    // 사용자 응원 2개, 신고 1건
    const seededPost = db.store.posts.find((p) => p._id === (record.postIds as string[])[0]) as Doc;
    seededPost.likes = ['u1', 'u2'];
    db.store.reports.push({ _id: 'rep', targetType: 'run', targetId: (record.runIds as string[])[0] });

    await expect(script.rollback(db, {})).rejects.toThrow(/batch_required/);
    const dry = await script.rollback(db, { batch: 'courses-sg-v1', dryRun: true });
    expect(dry).toMatchObject({ likes: 2, reports: 1, deletedRuns: 0 });
    expect(dry.runs).toBe((record.runIds as unknown[]).length);
    const done = await script.rollback(db, { batch: 'courses-sg-v1' });
    expect(done.deletedRuns).toBe(dry.runs);
    expect(done.deletedPosts).toBe(done.deletedRuns);
    expect(db.store[script.BATCHES].map((b) => b._id)).toEqual(['other-batch']);
    expect(db.store.runs.find((r) => r._id === 'real-run')).toBeDefined();
    expect(db.store.posts.find((p) => p._id === 'real-post')).toBeDefined();
    expect(db.store.reports).toHaveLength(1);
    expect(db.store.runs.filter((r) => otherIds.includes(r._id))).toHaveLength(otherIds.length);
    // 지운 뒤에는 같은 배치를 다시 넣을 수 있고, 없는 배치를 지우면 아무 일도 없다
    await script.seed(db, options());
    expect((await script.rollback(db, { batch: 'missing' })).deletedRuns).toBe(0);
  });

  it('기록에 남의 러닝 id가 섞여 있어도 그 러닝·포스트는 지우지 않고, 기록은 남긴다', async () => {
    const db = fakeDb(users());
    db.store.runs.push({ _id: 'real-run', userId: 'u1' });
    db.store.posts.push({ _id: 'real-post', runId: 'real-run', userId: 'u1' });
    db.store[script.BATCHES].push({ _id: 'bad', seed: 1, userId: 'op', courseIds: [], runIds: ['real-run'], postIds: ['real-post'] });
    const done = await script.rollback(db, { batch: 'bad' });
    expect(done.deletedRuns).toBe(0);
    expect(done.deletedPosts).toBe(0);
    expect(db.store.runs).toHaveLength(1);
    expect(db.store.posts).toHaveLength(1);
  });
});
