// 기준 지표 N1: 주(월요일 시작, Asia/Seoul)별 「응원을 1개 이상 받은 러닝」 수와 응원 수. 최근 8주. 읽기만 한다.
// 사용: node scripts/n1-weekly.js  (MONGODB_URI가 없으면 로컬 DB)
// 응원 시각(cheerLog)은 2026-11-21부터 남는다. 그 전 응원은 세지 않는다
// 시드 러닝의 포스트(seedBatch가 있는 것, scripts/seed-courses.js)는 N1에서 뺀다 — 그 응원은 따로 한 줄 찍는다.
// 시드 배치를 되돌리면 포스트와 cheerLog가 함께 지워지는데, 빼 두면 지난 N1 값이 그 때문에 바뀌지 않는다
const WEEKS = 8;
const NOT_SEED = { seedBatch: { $exists: false } };
const SEED = { seedBatch: { $exists: true } };

// 주별 N1(시드 제외)
function weeklyPipeline(since) {
  return [
    { $match: NOT_SEED },
    { $unwind: '$cheerLog' },
    { $match: { 'cheerLog.at': { $gte: since } } },
    { $group: {
      _id: { week: { $dateTrunc: { date: '$cheerLog.at', unit: 'week', startOfWeek: 'monday', timezone: 'Asia/Seoul' } }, post: '$_id' },
      cheers: { $sum: 1 },
    } },
    { $group: { _id: '$_id.week', runs: { $sum: 1 }, cheers: { $sum: '$cheers' } } },
    { $sort: { _id: -1 } },
  ];
}

// 같은 기간 시드 러닝이 받은 응원(러닝 수, 응원 수) — 참고용 한 줄
function seedCheersPipeline(since) {
  return [
    { $match: SEED },
    { $unwind: '$cheerLog' },
    { $match: { 'cheerLog.at': { $gte: since } } },
    { $group: { _id: '$_id', cheers: { $sum: 1 } } },
    { $group: { _id: null, runs: { $sum: 1 }, cheers: { $sum: '$cheers' } } },
  ];
}

if (require.main === module) {
  const mongoose = require('mongoose');
  const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/stride-plus';
  mongoose.connect(uri).then(async () => {
    const since = new Date(Date.now() - WEEKS * 7 * 24 * 3600 * 1000);
    const posts = mongoose.connection.db.collection('posts');
    const rows = await posts.aggregate(weeklyPipeline(since)).toArray();
    const [seed] = await posts.aggregate(seedCheersPipeline(since)).toArray();
    console.log('week(KST, 월요일 시작)\tN1(응원 받은 러닝)\t응원 수');
    for (const r of rows) {
      const d = new Date(r._id.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);
      console.log(`${d}\t${r.runs}\t${r.cheers}`);
    }
    if (rows.length === 0) console.log('(최근 8주 응원 기록 없음)');
    console.log(`시드 러닝 응원(N1에서 뺌, 최근 ${WEEKS}주): 러닝 ${seed?.runs ?? 0}, 응원 ${seed?.cheers ?? 0}`);
    process.exit(0);
  }).catch((e) => { console.error(e); process.exit(1); });
}

module.exports = { WEEKS, weeklyPipeline, seedCheersPipeline };
