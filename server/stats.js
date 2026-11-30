'use strict';
// 대전 기록 통계 (순수 함수). 서버(history.js)와 브라우저 전용 혼자 하기 빌드가 함께 쓴다.

const MAX_RECORDS = 1000; // 기록이 무한히 커지지 않도록 오래된 것부터 버림

// 이름별 통계
function computeStats(records) {
  const by = new Map();
  const get = (name) => {
    if (!by.has(name)) {
      by.set(name, {
        name, games: 0, wins: 0, losses: 0, draws: 0, totalScore: 0,
        bestTotal: null, bestRound: null, bestExpedition: null, bestColorCounts: {},
      });
    }
    return by.get(name);
  };

  for (const rec of records) {
    rec.players.forEach((name, seat) => {
      const s = get(name);
      const total = rec.totals[seat];
      s.games += 1;
      if (rec.winner === null) s.draws += 1;
      else if (rec.winner === seat) s.wins += 1;
      else s.losses += 1;
      s.totalScore += total;
      if (s.bestTotal === null || total > s.bestTotal) s.bestTotal = total;
      for (const r of rec.rounds) {
        if (s.bestRound === null || r.scores[seat] > s.bestRound) s.bestRound = r.scores[seat];
        for (const [color, score] of Object.entries(r.byColor[seat])) {
          if (score !== 0 && (s.bestExpedition === null || score > s.bestExpedition.score)) {
            s.bestExpedition = { color, score };
          }
        }
        for (const c of r.best[seat]) s.bestColorCounts[c] = (s.bestColorCounts[c] || 0) + 1;
      }
    });
  }

  return [...by.values()]
    .map((s) => {
      const fav = Object.entries(s.bestColorCounts).sort((a, b) => b[1] - a[1])[0];
      return {
        name: s.name,
        games: s.games,
        wins: s.wins,
        losses: s.losses,
        draws: s.draws,
        winRate: s.games ? s.wins / s.games : 0,
        avgScore: s.games ? Math.round((s.totalScore / s.games) * 10) / 10 : 0,
        bestTotal: s.bestTotal,
        bestRound: s.bestRound,
        bestExpedition: s.bestExpedition,
        favoriteColor: fav ? fav[0] : null, // 라운드 최고 원정대로 가장 자주 뽑힌 색
      };
    })
    .sort((a, b) => b.wins - a.wins || b.winRate - a.winRate || b.games - a.games || a.name.localeCompare(b.name));
}

module.exports = { computeStats, MAX_RECORDS };
