import * as fs from 'fs';
import * as path from 'path';
import { normalizeRouteTimes } from './runs.service';
import { distanceToRouteMeters } from './home-privacy';
import { NEW_LOOKBACK_MS, NEW_WINDOW_MS } from './new-cells';

// scripts/seed-data/generate-runs.js(코스 더미 러닝 생성, 시드 데이터 Phase 3). 작은 가짜 코스(__fixtures__/seed-routes.json)로 돌린다
type LngLat = [number, number];
type CourseType = 'loop' | 'out_and_back' | 'one_way';
type Course = { id: string; name: string; region: string; type: CourseType; expectedKm: number; km: number; coords: LngLat[] };
type Routes = { attribution: string; generatedAt: string; courses: Course[] };
type Plan = { direction: 'forward' | 'reverse'; from: number; to?: number; laps?: number };
type Run = {
  courseId: string;
  courseName: string;
  region: string;
  courseType: CourseType;
  plan: Plan;
  description: string;
  coordinates: LngLat[];
  routeTimes: number[];
  elapsedSeconds: number;
  distanceKm: number;
  paceSecPerKm: number;
  basePaceSecPerKm: number;
  noiseM: number;
  startedAt: Date;
  createdAt: Date;
};
type Generated = { refDate: string; seed: number; runs: Run[]; skipped: { id: string | null; reason: string }[] };

const gen = require('../../scripts/seed-data/generate-runs.js') as {
  DEFAULT_SEED: number;
  SAMPLE_SEC: number;
  PACE_SEC_PER_KM: { min: number; max: number };
  AGE_WINDOW_DAYS: { min: number; max: number };
  START_WINDOWS_SEC: { from: number; to: number }[];
  RUNS_PER_COURSE: { min: number; max: number; mean: number };
  START_OFFSET_MAX: number;
  COVERAGE: { min: number; max: number };
  NOISE_M: { min: number; max: number };
  TWO_LAPS_MAX_KM: number;
  prepareCourse: (course: Course) => { coords?: LngLat[]; lengthM?: number; reason?: string };
  buildPath: (course: Course, plan: Plan) => LngLat[];
  describe: (course: Course, plan: Plan) => string;
  refMidnightMs: (refDate: string) => number;
  kstSecondOfDay: (date: Date) => number;
  generateRuns: (routes: Routes, options: { refDate: string; seed?: number }) => Generated;
  validateRun: (run: Run, options: { refDate: string }) => string[];
};

const REF = '2026-12-08';
const DAY_MS = 24 * 3600 * 1000;
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, '__fixtures__/seed-routes.json'), 'utf8')) as Routes;
const courseById = new Map(fixture.courses.map((c) => [c.id, c]));
const usable = fixture.courses.filter((c) => c.id !== 'test-empty');

// 서버 home-privacy.ts와 같은 식(asin)으로 따로 잰다 — 생성기(atan2, 앱 식)와 다른 구현
function haversineM([lng1, lat1]: LngLat, [lng2, lat2]: LngLat): number {
  const r = (d: number) => (d * Math.PI) / 180;
  const a = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lng2 - lng1) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(a));
}
const lineM = (c: LngLat[]) => c.slice(1).reduce((sum, p, i) => sum + haversineM(c[i], p), 0);

// 앱 kmSplits(apps/mobile/src/utils/route.ts)처럼 다 채운 km마다 걸린 시간
function kmSplits(coords: LngLat[], times: number[]): number[] {
  const splits: number[] = [];
  let total = 0;
  let lastKmTime = times[0];
  for (let i = 1; i < coords.length; i++) {
    const seg = haversineM(coords[i - 1], coords[i]) / 1000;
    const dt = times[i] - times[i - 1];
    if (seg <= 0 || dt <= 0 || (seg * 1000) / dt > 10) continue;
    while (total + seg >= splits.length + 1) {
      const t = times[i - 1] + dt * ((splits.length + 1 - total) / seg);
      splits.push(t - lastKmTime);
      lastKmTime = t;
    }
    total += seg;
  }
  return splits;
}

// 픽스처 코스를 옆으로 옮겨 n개로 늘린다(코스 50개면 러닝 150개)
function manyCourses(n: number): Routes {
  const courses = Array.from({ length: n }, (_, i) => {
    const base = usable[i % usable.length];
    const shift = Math.floor(i / usable.length) * 0.05;
    return { ...base, id: `${base.id}-${i}`, name: `${base.name} ${i}`, coords: base.coords.map(([lng, lat]) => [lng + shift, lat] as LngLat) };
  });
  return { ...fixture, courses };
}

const big = gen.generateRuns(manyCourses(50), { refDate: REF });
// 옮긴 코스(manyCourses)에서 그 러닝의 코스
const bigCourses = new Map(manyCourses(50).courses.map((c) => [c.id, c]));
const courseOf = (run: Run): Course => bigCourses.get(run.courseId) as Course;

describe('seed generate-runs: 결정성과 개수', () => {
  it('같은 시드·기준일이면 똑같다, 시드가 다르면 다르다', () => {
    const a = gen.generateRuns(fixture, { refDate: REF });
    const b = gen.generateRuns(fixture, { refDate: REF });
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(b).toEqual(a);
    const other = gen.generateRuns(fixture, { refDate: REF, seed: gen.DEFAULT_SEED + 1 });
    expect(JSON.stringify(other.runs)).not.toBe(JSON.stringify(a.runs));
  });

  it('기준일만 바꾸면 경로는 같고 날짜만 그만큼 옮긴다', () => {
    const a = gen.generateRuns(fixture, { refDate: REF });
    const b = gen.generateRuns(fixture, { refDate: '2026-12-10' });
    expect(b.runs.map((r) => r.coordinates)).toEqual(a.runs.map((r) => r.coordinates));
    b.runs.forEach((run, i) => expect(run.createdAt.getTime() - a.runs[i].createdAt.getTime()).toBe(2 * DAY_MS));
  });

  it('코스마다 2~5개, 평균 3개 — 코스 50개면 150개, 픽스처 4개면 12개', () => {
    expect(big.runs).toHaveLength(150);
    const perCourse = new Map<string, number>();
    big.runs.forEach((r) => perCourse.set(r.courseId, (perCourse.get(r.courseId) ?? 0) + 1));
    expect(perCourse.size).toBe(50);
    for (const n of perCourse.values()) {
      expect(n).toBeGreaterThanOrEqual(2);
      expect(n).toBeLessThanOrEqual(5);
    }
    expect(new Set(perCourse.values()).size).toBeGreaterThan(1);
    const small = gen.generateRuns(fixture, { refDate: REF });
    expect(small.runs).toHaveLength(12);
    expect(small.skipped).toEqual([{ id: 'test-empty', reason: 'too_few_points' }]);
  });

  it('id가 없거나 겹치는 코스는 건너뛴다(id가 난수열을 정한다)', () => {
    const lake = usable[0];
    const out = gen.generateRuns({ ...fixture, courses: [lake, { ...lake }, { ...lake, id: '' }] }, { refDate: REF });
    expect(out.runs).toHaveLength(3);
    expect(out.skipped).toEqual([{ id: lake.id, reason: 'duplicate_id' }, { id: '', reason: 'no_id' }]);
  });

  it('만든 러닝은 모두 검사를 통과한다', () => {
    expect(big.runs.flatMap((r) => gen.validateRun(r, { refDate: REF }))).toEqual([]);
  });
});

describe('seed generate-runs: 선, 시간, 페이스', () => {
  it('distanceKm는 만든 선의 haversine 길이(1% 안)', () => {
    for (const run of big.runs) {
      const km = lineM(run.coordinates) / 1000;
      expect(Math.abs(run.distanceKm - km)).toBeLessThanOrEqual(km * 0.01);
    }
  });

  it('3초마다 한 점, 점 사이 거리는 그 페이스로 3초 간 거리', () => {
    for (const run of big.runs) {
      const dts = run.routeTimes.slice(1).map((t, i) => t - run.routeTimes[i]);
      // 마지막 간격은 경로 끝까지다(끝 점 2m 안의 점은 빼서 조금 길 수 있다)
      const inner = dts.slice(0, -1);
      expect(Math.min(...inner)).toBeGreaterThanOrEqual(2.8);
      expect(Math.max(...inner)).toBeLessThanOrEqual(3.3);
      expect(dts[dts.length - 1]).toBeGreaterThan(0);
      expect(dts[dts.length - 1]).toBeLessThanOrEqual(4.5);
      const speeds = run.coordinates.slice(1, -1).map((p, i) => haversineM(run.coordinates[i], p) / dts[i]).sort((a, b) => a - b);
      const median = speeds[Math.floor(speeds.length / 2)];
      const expected = 1000 / run.paceSecPerKm;
      expect(Math.abs(median - expected)).toBeLessThanOrEqual(expected * 0.1);
      // 앱 위치 수집(timeInterval 3000, distanceInterval 5m)처럼 점 사이가 5m 이상
      expect(gen.SAMPLE_SEC * expected).toBeGreaterThan(5);
    }
  });

  it('routeTimes: 좌표와 길이가 같고, 0부터 늘어나기만 하고, 서버 normalizeRouteTimes가 그대로 받는다', () => {
    for (const run of big.runs) {
      expect(run.routeTimes).toHaveLength(run.coordinates.length);
      expect(run.routeTimes[0]).toBe(0);
      expect(normalizeRouteTimes(run.routeTimes, run.coordinates.length)).toBe(run.routeTimes);
      expect(run.routeTimes[run.routeTimes.length - 1]).toBe(run.elapsedSeconds);
      expect(Number.isInteger(run.elapsedSeconds)).toBe(true);
      // 앱처럼 0.1초 단위
      expect(run.routeTimes.every((t) => Math.abs(t * 10 - Math.round(t * 10)) < 1e-6)).toBe(true);
    }
  });

  it('km 스플릿이 나온다(다 채운 km 수만큼, 페이스 ±5% 흔들림 안팎)', () => {
    for (const run of big.runs) {
      const splits = kmSplits(run.coordinates, run.routeTimes);
      expect(splits).toHaveLength(Math.floor(run.distanceKm + 1e-9));
      for (const sec of splits) expect(Math.abs(sec - run.paceSecPerKm)).toBeLessThanOrEqual(run.paceSecPerKm * 0.12);
    }
    // km마다 실제로 다르다
    const long = big.runs.find((r) => r.distanceKm > 5) as Run;
    expect(new Set(kmSplits(long.coordinates, long.routeTimes).map((s) => Math.round(s))).size).toBeGreaterThan(1);
  });

  it('페이스는 280~420초/km, 경과 초 / distanceKm(반올림 없음)', () => {
    for (const run of big.runs) {
      expect(run.paceSecPerKm).toBeGreaterThanOrEqual(gen.PACE_SEC_PER_KM.min);
      expect(run.paceSecPerKm).toBeLessThanOrEqual(gen.PACE_SEC_PER_KM.max);
      expect(run.paceSecPerKm).toBe(run.elapsedSeconds / run.distanceKm);
      expect(run.basePaceSecPerKm).toBeGreaterThanOrEqual(280);
      expect(run.basePaceSecPerKm).toBeLessThanOrEqual(420);
    }
    const paces = big.runs.map((r) => r.paceSecPerKm);
    expect(Math.max(...paces) - Math.min(...paces)).toBeGreaterThan(80);
  });
});

describe('seed generate-runs: 날짜', () => {
  const refMs = gen.refMidnightMs(REF);

  it('createdAt은 끝난 시각(시작 + 경과)이고 기준일 35~90일 전이다', () => {
    for (const run of big.runs) {
      const t = run.createdAt.getTime();
      expect(t).toBeGreaterThanOrEqual(refMs - 90 * DAY_MS);
      expect(t).toBeLessThanOrEqual(refMs - 35 * DAY_MS);
      expect(t - run.startedAt.getTime()).toBe(run.elapsedSeconds * 1000);
      // 서버 NEW 질의(최근 7일 + 직전 28일)와 밀도(최근 7일)보다 오래됐다
      expect(t).toBeLessThan(refMs - NEW_WINDOW_MS - NEW_LOOKBACK_MS);
    }
    const days = new Set(big.runs.map((r) => Math.floor(r.createdAt.getTime() / DAY_MS)));
    expect(days.size).toBeGreaterThan(30);
  });

  it('출발은 KST 06~08시 또는 19~22시, 둘 다 나온다', () => {
    const hours = big.runs.map((r) => gen.kstSecondOfDay(r.startedAt) / 3600);
    for (const h of hours) expect((h >= 6 && h < 8) || (h >= 19 && h < 22)).toBe(true);
    expect(hours.some((h) => h < 12)).toBe(true);
    expect(hours.some((h) => h >= 19)).toBe(true);
  });

  it('기준일 형식이 틀리면 던진다', () => {
    expect(() => gen.generateRuns(fixture, { refDate: '2026-02-30' })).toThrow();
    expect(() => gen.generateRuns(fixture, { refDate: '20261208' })).toThrow();
  });
});

describe('seed generate-runs: 코스 모양', () => {
  it('루프: 1~2바퀴, 출발점으로 돌아온다, 두 바퀴가 너무 길면 한 바퀴만', () => {
    const loops = big.runs.filter((r) => r.courseType === 'loop');
    expect(loops.length).toBeGreaterThan(10);
    for (const run of loops) {
      const course = courseOf(run);
      const loopM = lineM(gen.prepareCourse(course).coords as LngLat[]);
      expect([1, 2]).toContain(run.plan.laps);
      const pathM = lineM(gen.buildPath(course, run.plan));
      expect(Math.abs(pathM - (run.plan.laps as number) * loopM)).toBeLessThan(loopM * 0.005);
      expect(run.distanceKm * 1000).toBeLessThanOrEqual(2 * loopM * 1.03);
      expect(haversineM(run.coordinates[0], run.coordinates[run.coordinates.length - 1])).toBeLessThan(0.05);
      if (2 * loopM > gen.TWO_LAPS_MAX_KM * 1000) expect(run.plan.laps).toBe(1);
      expect(run.description).toBe(`${course.name} · ${run.plan.laps === 2 ? '두 바퀴' : '한 바퀴'}`);
    }
    expect(loops.some((r) => r.plan.laps === 2)).toBe(true);
    // 시작점이 코스 위 여러 곳(회전)
    expect(new Set(loops.map((r) => r.plan.from.toFixed(2))).size).toBeGreaterThan(10);
  });

  it('왕복: 갔던 길을 거꾸로 되짚어 출발점으로 돌아온다', () => {
    const runs = big.runs.filter((r) => r.courseType === 'out_and_back');
    expect(runs.length).toBeGreaterThan(5);
    for (const run of runs) {
      const course = courseOf(run);
      const { from, to } = run.plan as Required<Plan>;
      expect(from).toBeGreaterThanOrEqual(0);
      expect(from).toBeLessThanOrEqual(gen.START_OFFSET_MAX);
      expect(to - from).toBeGreaterThanOrEqual(gen.COVERAGE.min - 1e-9);
      expect(to).toBeLessThanOrEqual(1);
      const p = gen.buildPath(course, run.plan);
      expect(p.length % 2).toBe(1);
      for (let i = 0; i < p.length; i++) expect(p[p.length - 1 - i]).toEqual(p[i]);
      const legM = lineM(gen.prepareCourse(course).coords as LngLat[]);
      expect(lineM(p)).toBeCloseTo(2 * (to - from) * legM, -1);
      // 기록도 출발점에서 끝나고, 반환점을 지난다
      expect(haversineM(run.coordinates[0], p[0])).toBeLessThan(0.05);
      expect(haversineM(run.coordinates[run.coordinates.length - 1], p[0])).toBeLessThan(0.05);
      const turn = p[(p.length - 1) / 2];
      expect(Math.min(...run.coordinates.map((c) => haversineM(c, turn)))).toBeLessThan(10);
      expect(run.description).toBe(`${course.name} · ${to - from >= 0.9 ? '왕복' : '일부 구간 왕복'}`);
    }
  });

  it('편도: 앞 30% 안에서 출발해 코스의 60~100%를 달린다', () => {
    const runs = big.runs.filter((r) => r.courseType === 'one_way');
    expect(runs.length).toBeGreaterThan(5);
    for (const run of runs) {
      const course = courseOf(run);
      const { from, to } = run.plan as Required<Plan>;
      expect(from).toBeLessThanOrEqual(0.3);
      expect(to - from).toBeGreaterThanOrEqual(0.6 - 1e-9);
      const legM = lineM(gen.prepareCourse(course).coords as LngLat[]);
      expect(lineM(gen.buildPath(course, run.plan))).toBeCloseTo((to - from) * legM, -1);
      expect(run.description).toBe(to - from >= 0.9 ? course.name : `${course.name} · 일부 구간`);
    }
  });

  it('방향은 무작위(정방향·역방향 둘 다), 역방향은 코스를 거꾸로 달린다', () => {
    const directions = new Set(big.runs.map((r) => r.plan.direction));
    expect(directions).toEqual(new Set(['forward', 'reverse']));
    const course = courseById.get('test-river-oneway') as Course;
    const forward = gen.buildPath(course, { direction: 'forward', from: 0, to: 1 });
    const reverse = gen.buildPath(course, { direction: 'reverse', from: 0, to: 1 });
    expect(reverse).toEqual([...forward].reverse());
  });

  it('GPS 흔들림: 평균 1~5m, 튀는 점 없음, 첫 점·끝 점은 경로 위', () => {
    for (const run of big.runs) {
      const p = gen.buildPath(courseOf(run), run.plan);
      const off = run.coordinates.map((c) => distanceToRouteMeters(c, p));
      const mean = off.reduce((a, b) => a + b, 0) / off.length;
      expect(mean).toBeGreaterThan(0.8);
      expect(mean).toBeLessThan(5);
      expect(Math.max(...off)).toBeLessThan(15);
      expect(haversineM(run.coordinates[0], p[0])).toBeLessThan(0.05);
      expect(haversineM(run.coordinates[run.coordinates.length - 1], p[p.length - 1])).toBeLessThan(0.05);
      expect(run.noiseM).toBeGreaterThanOrEqual(gen.NOISE_M.min);
      expect(run.noiseM).toBeLessThanOrEqual(gen.NOISE_M.max);
    }
  });

  it('흔들림을 다듬어 톱니가 아니다: 이웃 점의 진행 방향이 크게 꺾이지 않는다', () => {
    // 점마다 꺾인 각도의 중앙값이 작다(점마다 따로 3m씩 튀면 8~11m 간격에서 30° 안팎이 된다)
    const bearing = (a: LngLat, b: LngLat) => Math.atan2(b[1] - a[1], (b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180));
    for (const run of big.runs) {
      const c = run.coordinates;
      const turns = c.slice(2).map((p, i) => {
        let d = Math.abs(bearing(c[i + 1], p) - bearing(c[i], c[i + 1]));
        if (d > Math.PI) d = 2 * Math.PI - d;
        return (d * 180) / Math.PI;
      }).sort((x, y) => x - y);
      expect(turns[Math.floor(turns.length / 2)]).toBeLessThan(10);
    }
  });

  it('설명: 코스 이름 + 달린 방식, 이름에 있는 말은 겹치지 않는다, 이모지 없음', () => {
    const named = (name: string, type: CourseType) => ({ ...(usable[0] as Course), name, type });
    expect(gen.describe(named('반포한강공원 · 잠수교 왕복', 'out_and_back'), { direction: 'forward', from: 0, to: 1 })).toBe('반포한강공원 · 잠수교 왕복');
    expect(gen.describe(named('반포한강공원 · 잠수교 왕복', 'out_and_back'), { direction: 'forward', from: 0.2, to: 0.85 })).toBe('반포한강공원 · 잠수교 왕복 · 일부 구간');
    expect(gen.describe(named('반포한강공원', 'out_and_back'), { direction: 'forward', from: 0, to: 1 })).toBe('반포한강공원 · 왕복');
    for (const run of big.runs) {
      expect(run.description.startsWith(courseOf(run).name)).toBe(true);
      expect(run.description).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });
});

describe('seed generate-runs: validateRun', () => {
  const sample = () => JSON.parse(JSON.stringify(big.runs[0]), (k, v) => (k === 'createdAt' || k === 'startedAt' ? new Date(v) : v)) as Run;

  it('고친 러닝은 잡아낸다(좌표는 메시지에 넣지 않는다)', () => {
    const decreasing = sample();
    decreasing.routeTimes[3] = decreasing.routeTimes[2] - 1;
    const recent = sample();
    recent.createdAt = new Date(gen.refMidnightMs(REF) - 3 * DAY_MS);
    const fast = sample();
    fast.paceSecPerKm = 200;
    const short = sample();
    short.distanceKm *= 0.9;
    const dup = sample();
    dup.coordinates[5] = [...dup.coordinates[4]] as LngLat;
    const emoji = sample();
    emoji.description += ' 🏃';
    const problems = [decreasing, recent, fast, short, dup, emoji].map((run) => gen.validateRun(run, { refDate: REF }));
    for (const list of problems) expect(list.length).toBeGreaterThan(0);
    expect(problems.flat().join('\n')).not.toMatch(/\d+\.\d{4,}/);
  });
});

// 다른 작업이 만드는 실제 코스 파일. 있으면 그대로 돌려 본다(없으면 건너뛴다)
const realRoutesPath = path.join(__dirname, '../../scripts/seed-data/routes.json');
(fs.existsSync(realRoutesPath) ? describe : describe.skip)('seed generate-runs: 실제 routes.json', () => {
  it('모든 코스에서 만들고 검사를 통과한다', () => {
    const routes = JSON.parse(fs.readFileSync(realRoutesPath, 'utf8')) as Routes;
    const out = gen.generateRuns(routes, { refDate: REF });
    const used = routes.courses.length - out.skipped.length;
    expect(out.runs).toHaveLength(used * 3);
    expect(out.runs.flatMap((r) => gen.validateRun(r, { refDate: REF }))).toEqual([]);
  });
});
