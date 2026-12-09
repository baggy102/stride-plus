// 삭제된 계정이 남긴 응원 시각(cheerLog) 정리 — 일회성.
// 계정 삭제가 likes만 빼고 cheerLog의 { userId, at }는 남기던 문제(users.service deleteAccount에서 고침) 때문에
// cheerLog를 남기기 시작한 2026-11-21 뒤 삭제된 계정의 응원이 N1(scripts/n1-weekly.js)과 「응원 받은 순간」(receivedSince)에 계속 잡힌다.
// - 지울 항목: cheerLog.userId가 users에 없는 항목. 응원은 있는 계정만 누를 수 있으니 users에 없으면 삭제된 계정이다
// - ObjectId가 아닌 userId는 users와 견줄 수 없어 건드리지 않고 수만 센다(앱이 쓰는 값은 모두 ObjectId)
// - 기본은 읽고 세기만 한다. --apply를 줘야 지운다
// - 여러 번 돌려도 같다: 두 번째는 지울 것이 없다
// - 사용자 ID는 로그에 찍지 않는다(수만 센다)
// 사용: node scripts/cleanup-orphan-cheerlog.js           (읽기만. MONGODB_URI가 없으면 로컬 DB)
//       node scripts/cleanup-orphan-cheerlog.js --apply   (지운다)
const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/stride-plus';

const isObjectId = (value) => value?._bsontype === 'ObjectId';

// posts, users: MongoDB 드라이버 컬렉션
async function cleanup(posts, users, { apply = false, log = () => {} } = {}) {
  const tag = apply ? '' : '[dry-run] ';
  const cheerers = await posts.distinct('cheerLog.userId');
  const ids = cheerers.filter(isObjectId);
  const alive = await users.find({ _id: { $in: ids } }, { projection: { _id: 1 } }).toArray();
  const aliveIds = new Set(alive.map((user) => String(user._id)));
  const gone = ids.filter((id) => !aliveIds.has(String(id)));
  const goneIds = new Set(gone.map(String));

  const filter = { 'cheerLog.userId': { $in: gone } };
  const hit = gone.length > 0 ? await posts.find(filter, { projection: { cheerLog: 1 } }).toArray() : [];
  const entries = hit.reduce((n, post) => n + post.cheerLog.filter((c) => goneIds.has(String(c.userId))).length, 0);
  const counts = {
    cheerers: cheerers.length, skipped: cheerers.length - ids.length, goneUsers: gone.length,
    posts: hit.length, entries, updated: 0, left: hit.length,
  };
  log(`${tag}응원한 계정 ${counts.cheerers}개 중 삭제된 계정 ${counts.goneUsers}개(ObjectId 아님 ${counts.skipped}개는 건너뜀)`);
  log(`${tag}지울 항목 ${entries}개, 포스트 ${hit.length}개`);
  if (apply && gone.length > 0) {
    counts.updated = (await posts.updateMany(filter, { $pull: { cheerLog: { userId: { $in: gone } } } })).modifiedCount;
    counts.left = await posts.countDocuments(filter);
  }
  log(`${tag}끝: 고친 포스트 ${counts.updated}, 삭제된 계정 항목이 남은 포스트 ${counts.left}`);
  return counts;
}

if (require.main === module) {
  const apply = process.argv.includes('--apply');
  const mongoose = require('mongoose');
  mongoose.connect(uri).then(async () => {
    const { db } = mongoose.connection;
    await cleanup(db.collection('posts'), db.collection('users'), { apply, log: console.log });
    process.exit(0);
  }).catch((e) => { console.error(e); process.exit(1); });
}

module.exports = { cleanup };
