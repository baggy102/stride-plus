import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { startPublic } from './start-point';
import { distanceToRouteMeters } from './home-privacy';
import { normalizeRouteTimes } from './runs.service';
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

// scripts/seed-courses.js(운영자가 돌리는 코스 더미 넣기). 실제 DB 대신 아래 가짜 Db에 돌린다
const script = require('../../scripts/seed-courses.js') as {
  buildRuns: (courses: Course[], options?: { seed?: number; now?: number }) => PlannedRun[];
  validateCourses: (courses: unknown) => Course[];
  loadCourses: (file?: string) => Course[];
  seed: (db: unknown, options: Record<string, unknown>) => Promise<{ runs: number; inserted: number }>;
  rollback: (db: unknown, options: Record<string, unknown>) => Promise<{ deletedRuns: number; deletedPosts: number }>;
  lengthM: (coords: LngLat[]) => number;
  SeedError: new (message: string) => Error;
  MIN_DAYS_AGO: number;
  MAX_DAYS_AGO: number;
  MAX_RUN_M: number;
};

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 8, 3, 0); // 2026-12-08 12:00 KST

// 직선을 n등분한 꺾은선(약 lengthM 미터, 동쪽으로)
function line(lng: number, lat: number, lengthM: number, n = 20): LngLat[] {
  const dLng = lengthM / (111320 * Math.cos((lat * Math.PI) / 180));
  return Array.from({ length: n + 1 }, (_, i) => [lng + (dLng * i) / n, lat + (i % 2) * 0.0002] as LngLat);
}

// 약 둘레 perimeterM 미터의 사각 고리(닫지 않은 꼭짓점 열)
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
  return pts;
}

const COURSES: Course[] = [
  { id: 'seoul-test-loop-short', name: '테스트 호수 한 바퀴', type: 'loop', coordinates: ring(127.1, 37.51, 2600) },
  { id: 'seoul-test-loop-long', name: '테스트 공원 둘레', type: 'loop', coordinates: ring(127.0, 37.55, 7200) },
  { id: 'gyeonggi-test-oab', name: '테스트 천 왕복', type: 'out-and-back', coordinates: line(127.1, 37.35, 6000) },
  { id: 'gyeonggi-test-p2p', name: '테스트 강변 편도', type: 'point-to-point', coordinates: line(126.8, 37.65, 9000) },
  { id: 'seoul-test-oab-long', name: '테스트 긴 왕복', type: 'out-and-back', coordinates: line(126.9, 37.52, 14000, 60) },
];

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

  it('distanceKm은 만든 좌표의 길이 그대로, 페이스는 경과 시간 / 거리(4:25~7:20 안팎)', () => {
    for (const run of runs) {
      expect(run.distanceKm).toBeCloseTo(script.lengthM(run.coordinates) / 1000, 9);
      expect(run.distanceKm * 1000).toBeLessThanOrEqual(script.MAX_RUN_M * 1.05);
      const elapsed = Math.floor(run.routeTimes.at(-1) as number);
      expect(run.paceSecPerKm).toBeCloseTo(elapsed / run.distanceKm, 6);
      expect(run.paceSecPerKm).toBeGreaterThan(240);
      expect(run.paceSecPerKm).toBeLessThan(480);
    }
  });

  it('모든 점이 코스 선에서 15m 안(GPS 흔들림만 있다)', () => {
    for (const run of runs) {
      const course = COURSES.find((c) => c.id === run.courseId) as Course;
      const path = course.type === 'loop' ? [...course.coordinates, course.coordinates[0]] : course.coordinates;
      for (const p of run.coordinates) expect(distanceToRouteMeters(p, path)).toBeLessThan(15);
    }
  });

  it('왕복 코스는 출발 근처로 돌아온다, 짧은 고리는 여러 바퀴도 돈다', () => {
    for (const run of runs.filter((r) => r.courseId === 'gyeonggi-test-oab')) {
      const course = COURSES.find((c) => c.id === run.courseId) as Course;
      const oneWay = script.lengthM(course.coordinates);
      // 갔다가 돌아온 거리: 코스 한쪽 길이의 1.1배 이상
      expect(run.distanceKm * 1000).toBeGreaterThan(oneWay * 1.1);
    }
    expect(runs.some((r) => r.description.endsWith('바퀴'))).toBe(true);
  });

  it(`날짜는 ${'35~90'}일 전 새벽(06~09시)·저녁(19~22시) KST — NEW·밀도 계산 기간 밖`, () => {
    for (const run of runs) {
      const ageDays = (NOW - run.createdAt.getTime()) / DAY;
      expect(ageDays).toBeGreaterThan(script.MIN_DAYS_AGO - 1);
      expect(ageDays).toBeLessThan(script.MAX_DAYS_AGO + 1);
      const startKst = new Date(run.createdAt.getTime() - (run.routeTimes.at(-1) as number) * 1000 + 9 * 3600 * 1000);
      const hour = startKst.getUTCHours();
      expect((hour >= 6 && hour < 9) || (hour >= 19 && hour < 22)).toBe(true);
    }
  });

  it('지도 마커 시작점이 생기고, 설명에 금칙어가 없다', () => {
    for (const run of runs) {
      expect(startPublic(run.coordinates)).not.toBeNull();
      expect(containsBannedWord(run.description)).toBe(false);
    }
  });
});

describe('seed-courses: 코스 파일 검사', () => {
  it('지역 밖·형식이 틀린 코스는 거절한다', () => {
    const ok = COURSES[0];
    expect(() => script.validateCourses([])).toThrow(script.SeedError);
    expect(() => script.validateCourses([ok, { ...ok }])).toThrow(/course_id_invalid/);
    expect(() => script.validateCourses([{ ...ok, type: 'zigzag' }])).toThrow(/course_type_invalid/);
    expect(() => script.validateCourses([{ ...ok, coordinates: line(126.6, 37.45, 3000) }])).not.toThrow();
    expect(() => script.validateCourses([{ ...ok, coordinates: line(129.0, 35.1, 3000) }])).toThrow(/course_outside_region/);
    expect(() => script.validateCourses([{ ...ok, coordinates: line(127.0, 37.5, 300) }])).toThrow(/course_too_short/);
  });

  const file = join(__dirname, '../../scripts/seed-data/courses-seoul-gyeonggi.json');
  (existsSync(file) ? it : it.skip)('저장소의 코스 파일이 검사를 통과하고, 만든 러닝이 모두 코스 위에 있다', () => {
    const courses = script.loadCourses(file);
    expect(courses.length).toBeGreaterThanOrEqual(30);
    const planned = script.buildRuns(courses, { now: NOW });
    for (const run of planned) {
      expect(run.coordinates.length).toBe(run.routeTimes.length);
      expect(run.distanceKm).toBeGreaterThan(1);
      expect(containsBannedWord(run.description)).toBe(false);
    }
  });
});

// 스크립트가 쓰는 만큼만: findOne · countDocuments · insertMany · find(...).toArray · deleteMany
function fakeDb(seedUsers: Doc[]) {
  const store: Record<string, Doc[]> = { users: seedUsers, runs: [], posts: [] };
  const matches = (doc: Doc, filter: Record<string, unknown>): boolean =>
    Object.entries(filter).every(([key, value]) => {
      if (key === '$or') return (value as Record<string, unknown>[]).some((f) => matches(doc, f));
      if (value && typeof value === 'object' && '$in' in (value as object)) return ((value as { $in: unknown[] }).$in).includes(doc[key]);
      return doc[key] === value;
    });
  const collection = (name: string) => ({
    findOne: async (filter: Record<string, unknown>) => store[name].find((d) => matches(d, filter)) ?? null,
    countDocuments: async (filter: Record<string, unknown>) => store[name].filter((d) => matches(d, filter)).length,
    insertMany: async (docs: Doc[]) => { store[name].push(...docs); return { insertedCount: docs.length }; },
    find: (filter: Record<string, unknown>) => ({ toArray: async () => store[name].filter((d) => matches(d, filter)) }),
    deleteMany: async (filter: Record<string, unknown>) => {
      const before = store[name].length;
      store[name] = store[name].filter((d) => !matches(d, filter));
      return { deletedCount: before - store[name].length };
    },
  });
  return { store, collection };
}

describe('seed-courses: DB에 넣기·지우기', () => {
  let ids = 0;
  const options = (extra: Record<string, unknown> = {}) => ({
    email: ' Op@Stride.test ',
    courses: COURSES.slice(0, 2),
    now: NOW,
    newId: () => `id${++ids}`,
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
  });

  it('dry-run은 쓰지 않는다', async () => {
    const db = fakeDb(users());
    const result = await script.seed(db, options({ dryRun: true }));
    expect(result.runs).toBeGreaterThan(0);
    expect(result.inserted).toBe(0);
    expect(db.store.runs).toHaveLength(0);
    expect(db.store.posts).toHaveLength(0);
  });

  it('러닝마다 포스트 하나, 운영자 소유, 배치 표시, 시작점·시각까지 채운다', async () => {
    const db = fakeDb(users());
    const result = await script.seed(db, options());
    expect(db.store.runs).toHaveLength(result.inserted);
    expect(db.store.posts).toHaveLength(result.inserted);
    for (const run of db.store.runs) {
      expect(run.userId).toBe('op');
      expect(run.seedBatch).toBe('courses-sg-v1');
      expect(run.startPublic).toEqual(startPublic((run.route as { coordinates: LngLat[] }).coordinates));
      expect(run.createdAt).toBeInstanceOf(Date);
      const post = db.store.posts.find((p) => p.runId === run._id) as Doc;
      expect(post).toMatchObject({ userId: 'op', likes: [], cheerLog: [], seedBatch: 'courses-sg-v1' });
    }
  });

  it('같은 배치가 있으면 다시 넣지 않고, 지우기는 그 배치만 지운다', async () => {
    const db = fakeDb(users());
    await script.seed(db, options());
    await expect(script.seed(db, options())).rejects.toThrow(/batch_exists/);
    db.store.runs.push({ _id: 'real-run', userId: 'u1' });
    db.store.posts.push({ _id: 'real-post', runId: 'real-run', userId: 'u1' });
    await script.seed(db, options({ batch: 'other-batch' }));
    const otherRuns = db.store.runs.filter((r) => r.seedBatch === 'other-batch').length;

    const dry = await script.rollback(db, { batch: 'courses-sg-v1', dryRun: true });
    expect(dry.deletedRuns).toBe(0);
    const done = await script.rollback(db, { batch: 'courses-sg-v1' });
    expect(done.deletedRuns).toBeGreaterThan(0);
    expect(done.deletedPosts).toBe(done.deletedRuns);
    expect(db.store.runs.filter((r) => r.seedBatch === 'courses-sg-v1')).toHaveLength(0);
    expect(db.store.runs.find((r) => r._id === 'real-run')).toBeDefined();
    expect(db.store.posts.find((p) => p._id === 'real-post')).toBeDefined();
    expect(db.store.runs.filter((r) => r.seedBatch === 'other-batch')).toHaveLength(otherRuns);
  });
});
