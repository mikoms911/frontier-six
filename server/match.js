'use strict';
// 3라운드 경기 진행 (순수 함수). 라운드 하나 = rules.js의 game 하나.
const rules = require('./rules');

const TOTAL_ROUNDS = 3;

function createMatch(startSeat = 0) {
  return { startSeat, round: 1, rounds: [] };
}

// 라운드마다 선공 교대
function firstPlayer(match) {
  return (match.startSeat + match.round - 1) % 2;
}

// 끝난 라운드를 기록. 같은 라운드를 두 번 기록하지 않는다.
function recordRound(match, game) {
  if (!game.over || match.rounds.length >= match.round) return false;
  match.rounds.push({
    scores: [rules.scorePlayer(game, 0), rules.scorePlayer(game, 1)],
    byColor: [rules.scoresByColor(game, 0), rules.scoresByColor(game, 1)],
    best: [rules.bestColors(game, 0), rules.bestColors(game, 1)],
  });
  return true;
}

function isOver(match) {
  return match.rounds.length >= TOTAL_ROUNDS;
}

function totals(match) {
  return match.rounds.reduce((t, r) => [t[0] + r.scores[0], t[1] + r.scores[1]], [0, 0]);
}

// 0 | 1 | null(무승부)
function winnerSeat(match) {
  const [a, b] = totals(match);
  return a === b ? null : a > b ? 0 : 1;
}

function nextRound(match) {
  if (match.rounds.length < match.round || isOver(match)) return false;
  match.round += 1;
  return true;
}

// p 입장으로 뒤집은 경기 요약
function viewMatch(match, p) {
  const o = 1 - p;
  const t = totals(match);
  const over = isOver(match);
  const w = over ? winnerSeat(match) : undefined;
  return {
    round: match.round,
    totalRounds: TOTAL_ROUNDS,
    rounds: match.rounds.map((r) => ({
      me: r.scores[p],
      opp: r.scores[o],
      meByColor: r.byColor[p],
      oppByColor: r.byColor[o],
      meBest: r.best[p],
      oppBest: r.best[o],
    })),
    totals: { me: t[p], opp: t[o] },
    over,
    winner: over ? (w === null ? 'draw' : w === p ? 'me' : 'opp') : null,
  };
}

// 기록 저장용 레코드 (좌석 기준)
function toRecord(match, names, room, endedAt = new Date()) {
  return {
    id: `${endedAt.getTime().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    endedAt: endedAt.toISOString(),
    room,
    players: names.slice(),
    rounds: match.rounds.map((r) => ({ scores: r.scores, byColor: r.byColor, best: r.best })),
    totals: totals(match),
    winner: winnerSeat(match),
  };
}

module.exports = {
  TOTAL_ROUNDS,
  createMatch,
  firstPlayer,
  recordRound,
  isOver,
  totals,
  winnerSeat,
  nextRound,
  viewMatch,
  toRecord,
};
