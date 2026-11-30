'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { computeStats, createHistory } = require('../server/history');

const zero = { yellow: 0, white: 0, blue: 0, green: 0, red: 0, purple: 0 };
const rec = (players, roundScores, winner, extra = {}) => ({
  id: Math.random().toString(36).slice(2),
  endedAt: '2026-11-09T00:00:00.000Z',
  room: 'R',
  players,
  rounds: roundScores.map(([a, b]) => ({ scores: [a, b], byColor: [{ ...zero }, { ...zero }], best: [[], []] })),
  totals: roundScores.reduce((t, [a, b]) => [t[0] + a, t[1] + b], [0, 0]),
  winner,
  ...extra,
});

test('computeStats: 승/무/패, 승률, 평균, 최고 기록 (좌석과 무관하게 이름 기준)', () => {
  const r1 = rec(['민수', '지영'], [[30, 10], [20, 5], [0, 0]], 0);
  r1.rounds[0].byColor[0].red = 45;
  r1.rounds[0].best[0] = ['red'];
  r1.rounds[1].best[0] = ['red'];
  r1.rounds[2].best[0] = ['blue'];
  const r2 = rec(['지영', '민수'], [[40, 0], [10, 10], [10, 0]], 0); // 지영 60 : 민수 10
  const r3 = rec(['민수', '지영'], [[5, 5], [5, 5], [5, 5]], null);

  const stats = computeStats([r1, r2, r3]);
  const ms = stats.find((s) => s.name === '민수');
  const jy = stats.find((s) => s.name === '지영');

  assert.deepEqual([ms.games, ms.wins, ms.draws, ms.losses], [3, 1, 1, 1]);
  assert.deepEqual([jy.games, jy.wins, jy.draws, jy.losses], [3, 1, 1, 1]);
  assert.equal(ms.avgScore, Math.round(((50 + 10 + 15) / 3) * 10) / 10);
  assert.equal(ms.bestTotal, 50);
  assert.equal(ms.bestRound, 30);
  assert.deepEqual(ms.bestExpedition, { color: 'red', score: 45 });
  assert.equal(ms.favoriteColor, 'red');
  assert.equal(jy.bestTotal, 60);
  assert.equal(jy.bestRound, 40);
  assert.equal(jy.bestExpedition, null);
  assert.equal(jy.favoriteColor, null);
  assert.ok(Math.abs(ms.winRate - 1 / 3) < 1e-9);
});

test('createHistory: 파일에 저장되고 재시작 후에도 유지, 최신순 조회', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-hist-'));
  const file = path.join(dir, 'nested', 'history.json');
  try {
    const h1 = createHistory(file);
    assert.equal(h1.count(), 0);
    h1.add(rec(['A', 'B'], [[1, 0], [0, 0], [0, 0]], 0, { id: 'first' }));
    h1.add(rec(['A', 'B'], [[0, 1], [0, 0], [0, 0]], 1, { id: 'second' }));
    assert.ok(fs.existsSync(file));
    assert.equal(fs.existsSync(`${file}.tmp`), false);

    const h2 = createHistory(file); // 서버 재시작 상황
    assert.equal(h2.count(), 2);
    assert.deepEqual(h2.recent().map((r) => r.id), ['second', 'first']);
    assert.equal(h2.stats().find((s) => s.name === 'A').wins, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createHistory: 깨진 파일이면 빈 기록으로 시작한다', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-hist-'));
  const file = path.join(dir, 'history.json');
  fs.writeFileSync(file, '{ 깨진 json');
  t.mock.method(console, 'error', () => {});
  try {
    assert.equal(createHistory(file).count(), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
