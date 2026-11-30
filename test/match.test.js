'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const rules = require('../server/rules');
const M = require('../server/match');

const c = (color, value, n = '') => ({ id: `${color}-${value}${n}`, color, value });

// 지정한 원정대 상태로 끝난 라운드를 만든다
function finishedGame(exp0 = {}, exp1 = {}) {
  const g = rules.createGame();
  Object.assign(g.expeditions[0], exp0);
  Object.assign(g.expeditions[1], exp1);
  g.over = true;
  return g;
}

test('라운드마다 선공 교대, 경기마다 시작 좌석 지정', () => {
  const m = M.createMatch(0);
  assert.equal(M.firstPlayer(m), 0);
  M.recordRound(m, finishedGame());
  M.nextRound(m);
  assert.equal(M.firstPlayer(m), 1);
  M.recordRound(m, finishedGame());
  M.nextRound(m);
  assert.equal(M.firstPlayer(m), 0);
  assert.equal(M.firstPlayer(M.createMatch(1)), 1);
});

test('3라운드 합계와 승자, 같은 라운드 중복 기록 방지', () => {
  const m = M.createMatch(0);
  // 0번: 9+10-20 = -1, 1번: 5-20 = -15
  const r1 = finishedGame({ red: [c('red', 9), c('red', 10)] }, { blue: [c('blue', 5)] });
  assert.equal(M.recordRound(m, r1), true);
  assert.equal(M.recordRound(m, r1), false); // 중복 기록 안 됨
  assert.equal(M.nextRound(m), true);

  assert.equal(M.recordRound(m, finishedGame({}, { green: [c('green', 8), c('green', 9), c('green', 10)] })), true); // 0 : 7
  M.nextRound(m);
  assert.equal(M.isOver(m), false);
  assert.equal(M.recordRound(m, finishedGame({ white: [c('white', 10)] }, {})), true); // -10 : 0
  assert.equal(M.isOver(m), true);
  assert.equal(M.nextRound(m), false); // 3라운드 이후로는 진행 안 됨

  assert.deepEqual(M.totals(m), [-11, -8]);
  assert.equal(M.winnerSeat(m), 1);
  const v0 = M.viewMatch(m, 0);
  const v1 = M.viewMatch(m, 1);
  assert.equal(v0.winner, 'opp');
  assert.equal(v1.winner, 'me');
  assert.deepEqual(v1.totals, { me: -8, opp: -11 });
  assert.deepEqual(v1.rounds[1].meBest, ['green']);
  assert.deepEqual(v0.rounds[1].oppBest, ['green']);
});

test('끝나지 않은 라운드는 기록되지 않고 다음 라운드로 못 넘어간다', () => {
  const m = M.createMatch(0);
  const g = rules.createGame();
  assert.equal(M.recordRound(m, g), false);
  assert.equal(M.nextRound(m), false);
  assert.equal(m.round, 1);
});

test('동점이면 무승부, 레코드 형식', () => {
  const m = M.createMatch(0);
  for (let i = 0; i < 3; i++) {
    M.recordRound(m, finishedGame());
    M.nextRound(m);
  }
  assert.equal(M.winnerSeat(m), null);
  assert.equal(M.viewMatch(m, 0).winner, 'draw');
  const rec = M.toRecord(m, ['A', 'B'], 'ROOM', new Date('2026-11-09T12:00:00Z'));
  assert.deepEqual(rec.players, ['A', 'B']);
  assert.equal(rec.rounds.length, 3);
  assert.equal(rec.winner, null);
  assert.equal(rec.endedAt, '2026-11-09T12:00:00.000Z');
  assert.ok(rec.id);
});
