import { Types } from 'mongoose';

type Counts = { cheerers: number; skipped: number; goneUsers: number; posts: number; entries: number; updated: number; left: number };

// scripts/cleanup-orphan-cheerlog.js(운영자가 돌리는 일회성 정리). 실제 DB 대신 아래 가짜 컬렉션에 돌린다
const { cleanup } = require('../../scripts/cleanup-orphan-cheerlog.js') as {
  cleanup: (posts: unknown, users: unknown, options?: { apply?: boolean; log?: (line: string) => void }) => Promise<Counts>;
};

type Cheer = { userId: unknown; at: Date };
type PostDoc = { _id: number; likes: Types.ObjectId[]; cheerLog: Cheer[] };
type In = { $in: Types.ObjectId[] };

// MongoDB처럼 형까지 같아야 같은 값(ObjectId와 같은 16진 문자열은 다르다)
const same = (a: unknown, b: unknown) => (a instanceof Types.ObjectId) === (b instanceof Types.ObjectId) && String(a) === String(b);

// 스크립트가 쓰는 만큼만: distinct · find('cheerLog.userId' $in) · updateMany($pull cheerLog) · countDocuments
function fakePosts(docs: PostDoc[]) {
  const matches = (d: PostDoc, f: { 'cheerLog.userId': In }) => d.cheerLog.some((c) => f['cheerLog.userId'].$in.some((id) => same(c.userId, id)));
  return {
    docs,
    distinct: async (field: string) => {
      expect(field).toBe('cheerLog.userId');
      const out: unknown[] = [];
      for (const c of docs.flatMap((d) => d.cheerLog)) if (!out.some((v) => same(v, c.userId))) out.push(c.userId);
      return out;
    },
    find: (f: { 'cheerLog.userId': In }) => ({ toArray: async () => docs.filter((d) => matches(d, f)).map((d) => ({ _id: d._id, cheerLog: d.cheerLog })) }),
    countDocuments: async (f: { 'cheerLog.userId': In }) => docs.filter((d) => matches(d, f)).length,
    updateMany: async (f: { 'cheerLog.userId': In }, update: { $pull: { cheerLog: { userId: In } } }) => {
      const hit = docs.filter((d) => matches(d, f));
      const pull = update.$pull.cheerLog.userId.$in;
      hit.forEach((d) => { d.cheerLog = d.cheerLog.filter((c) => !pull.some((id) => same(c.userId, id))); });
      return { modifiedCount: hit.length };
    },
  };
}

function fakeUsers(ids: Types.ObjectId[]) {
  return {
    find: (f: { _id: In }, options: { projection: Record<string, number> }) => {
      expect(options.projection).toEqual({ _id: 1 });
      return { toArray: async () => ids.filter((id) => f._id.$in.some((q) => same(q, id))).map((_id) => ({ _id })) };
    },
  };
}

const alive = new Types.ObjectId();
const gone = new Types.ObjectId(); // 삭제된 계정
const gone2 = new Types.ObjectId(); // 삭제된 계정
const at = new Date('2026-11-30T00:00:00Z');
const posts = (): PostDoc[] => [
  // 삭제된 계정은 likes에서는 이미 빠졌고 cheerLog에만 남았다(같은 사람이 두 번 남긴 것도)
  { _id: 1, likes: [alive], cheerLog: [{ userId: alive, at }, { userId: gone, at }, { userId: gone, at }] },
  { _id: 2, likes: [], cheerLog: [{ userId: gone2, at }] },
  { _id: 3, likes: [alive], cheerLog: [{ userId: alive, at }] },
  { _id: 4, likes: [], cheerLog: [] },
];

describe('cleanup-orphan-cheerlog 스크립트', () => {
  it('--apply: users에 없는 계정의 cheerLog 항목만 빼고, 있는 계정의 응원과 likes는 그대로 둔다', async () => {
    const col = fakePosts(posts());
    const counts = await cleanup(col, fakeUsers([alive]), { apply: true });

    expect(counts).toEqual({ cheerers: 3, skipped: 0, goneUsers: 2, posts: 2, entries: 3, updated: 2, left: 0 });
    expect(col.docs[0]).toEqual({ _id: 1, likes: [alive], cheerLog: [{ userId: alive, at }] });
    expect(col.docs[1].cheerLog).toEqual([]);
    expect(col.docs[2]).toEqual({ _id: 3, likes: [alive], cheerLog: [{ userId: alive, at }] });
  });

  it('여러 번 돌려도 같다 — 두 번째는 지울 것이 없다', async () => {
    const col = fakePosts(posts());
    await cleanup(col, fakeUsers([alive]), { apply: true });
    const after = JSON.stringify(col.docs);

    expect(await cleanup(col, fakeUsers([alive]), { apply: true })).toEqual({ cheerers: 1, skipped: 0, goneUsers: 0, posts: 0, entries: 0, updated: 0, left: 0 });
    expect(JSON.stringify(col.docs)).toBe(after);
  });

  it('기본은 읽고 세기만 한다. 사용자 ID는 로그에 찍지 않는다', async () => {
    const col = fakePosts(posts());
    const before = JSON.stringify(col.docs);
    const lines: string[] = [];
    const counts = await cleanup(col, fakeUsers([alive]), { log: (l) => lines.push(l) });

    expect(counts).toEqual({ cheerers: 3, skipped: 0, goneUsers: 2, posts: 2, entries: 3, updated: 0, left: 2 });
    expect(JSON.stringify(col.docs)).toBe(before);
    expect(lines.every((l) => l.startsWith('[dry-run] '))).toBe(true);
    for (const id of [alive, gone, gone2]) expect(lines.join('\n')).not.toContain(String(id));
  });

  it('ObjectId가 아닌 userId는 있는 계정인지 견줄 수 없어 건드리지 않는다', async () => {
    const col = fakePosts([{ _id: 1, likes: [], cheerLog: [{ userId: String(alive), at }, { userId: gone, at }] }]);
    const counts = await cleanup(col, fakeUsers([alive]), { apply: true });

    expect(counts).toMatchObject({ cheerers: 2, skipped: 1, goneUsers: 1, entries: 1, updated: 1, left: 0 });
    expect(col.docs[0].cheerLog).toEqual([{ userId: String(alive), at }]);
  });
});
