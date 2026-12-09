import { Types } from 'mongoose';

// scripts/n1-weekly.js(기준 지표 N1 집계)의 파이프라인. 시드 데이터(seedBatch가 있는 포스트)는 N1에서 빼고 따로 센다
type Stage = Record<string, unknown>;
const n1 = require('../../scripts/n1-weekly.js') as {
  WEEKS: number;
  weeklyPipeline: (since: Date) => Stage[];
  seedCheersPipeline: (since: Date) => Stage[];
};

type Cheer = { userId: Types.ObjectId; at: Date };
type PostDoc = { _id: string; seedBatch?: string; cheerLog: Cheer[] };

// 앞 세 단계($match 시드 여부 → $unwind cheerLog → $match 응원 시각)만 메모리에서 돌린다
function firstStages(pipeline: Stage[], posts: PostDoc[]): { post: string; at: Date }[] {
  const [match, unwind, after] = pipeline as [
    { $match: { seedBatch: { $exists: boolean } } },
    { $unwind: string },
    { $match: { 'cheerLog.at': { $gte: Date } } },
  ];
  expect(unwind).toEqual({ $unwind: '$cheerLog' });
  return posts
    .filter((p) => ('seedBatch' in p) === match.$match.seedBatch.$exists)
    .flatMap((p) => p.cheerLog.map((c) => ({ post: p._id, at: c.at })))
    .filter((row) => row.at >= after.$match['cheerLog.at'].$gte);
}

describe('n1-weekly 파이프라인', () => {
  const since = new Date('2026-10-13T00:00:00Z');
  const cheer = (iso: string): Cheer => ({ userId: new Types.ObjectId(), at: new Date(iso) });
  const posts: PostDoc[] = [
    { _id: 'real1', cheerLog: [cheer('2026-12-01T00:00:00Z'), cheer('2026-09-01T00:00:00Z')] },
    { _id: 'real2', cheerLog: [cheer('2026-11-20T00:00:00Z')] },
    { _id: 'seed1', seedBatch: 'b1', cheerLog: [cheer('2026-12-02T00:00:00Z'), cheer('2026-12-03T00:00:00Z')] },
    { _id: 'seed2', seedBatch: 'b1', cheerLog: [] },
  ];

  it('N1은 시드 포스트를 맨 앞에서 뺀다 — 시드 배치를 되돌려도(포스트·cheerLog 삭제) 값이 바뀌지 않는다', () => {
    const pipeline = n1.weeklyPipeline(since);
    expect(pipeline[0]).toEqual({ $match: { seedBatch: { $exists: false } } });
    const rows = firstStages(pipeline, posts);
    expect(rows.map((r) => r.post)).toEqual(['real1', 'real2']);
    // 시드 포스트를 지운 뒤에도 같은 결과
    expect(firstStages(pipeline, posts.filter((p) => !p.seedBatch))).toEqual(rows);
  });

  it('시드 러닝이 받은 응원은 따로 센다(같은 기간)', () => {
    const pipeline = n1.seedCheersPipeline(since);
    expect(pipeline[0]).toEqual({ $match: { seedBatch: { $exists: true } } });
    expect(firstStages(pipeline, posts).map((r) => r.post)).toEqual(['seed1', 'seed1']);
    // 포스트별로 묶은 뒤 러닝 수·응원 수를 한 줄로
    expect(pipeline.slice(3)).toEqual([
      { $group: { _id: '$_id', cheers: { $sum: 1 } } },
      { $group: { _id: null, runs: { $sum: 1 }, cheers: { $sum: '$cheers' } } },
    ]);
  });

  it('주별 묶음은 그대로(월요일 시작, Asia/Seoul)', () => {
    const group = n1.weeklyPipeline(since)[3] as { $group: { _id: { week: { $dateTrunc: Record<string, string> } } } };
    expect(group.$group._id.week.$dateTrunc).toEqual({ date: '$cheerLog.at', unit: 'week', startOfWeek: 'monday', timezone: 'Asia/Seoul' });
    expect(n1.WEEKS).toBe(8);
  });
});
