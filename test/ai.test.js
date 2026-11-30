'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../server/rules');
const AI = require('../server/ai');

const seeded = (s) => () => ((s = (s * 16807) % 2147483647) / 2147483647);
const c = (color, value) => ({ id: `${color}-${value}`, color, value });

const randomBot = {
  move: (g, p, { rng }) => {
    const h = g.hands[p];
    const card = h[Math.floor(rng() * h.length)];
    const ok = R.canPlayOnExpedition(g.expeditions[p][card.color], card);
    return { cardId: card.id, target: ok && rng() < 0.5 ? 'expedition' : 'discard' };
  },
  draw: () => 'deck',
};
const aiBot = (level, samples) => ({
  move: (g, p, o) => AI.chooseMove(g, p, { ...o, level, samples }),
  draw: (g, p, o) => AI.chooseDraw(g, p, { ...o, level, samples }),
});

// 한 라운드를 끝까지 둔다. 불법 수가 나오면 즉시 실패.
function playRound(bots, seed) {
  const rng = seeded(seed);
  const g = R.createGame({ rng, firstPlayer: seed % 2 });
  let turns = 0;
  while (!g.over) {
    assert.ok(++turns < 500, '라운드가 끝나지 않음');
    const p = g.turn;
    const mv = bots[p].move(g, p, { rng });
    const r1 = R.playCard(g, p, mv.cardId, mv.target);
    assert.ok(r1.ok, `불법 수: ${r1.error}`);
    const r2 = R.drawCard(g, p, bots[p].draw(g, p, { rng }));
    assert.ok(r2.ok, `불법 뽑기: ${r2.error}`);
  }
  return [R.scorePlayer(g, 0), R.scorePlayer(g, 1)];
}

test('AI끼리 200판: 항상 합법 수, 항상 라운드가 끝난다', () => {
  for (let i = 1; i <= 100; i++) playRound([aiBot('normal'), aiBot('normal')], i * 31);
  for (let i = 1; i <= 100; i++) playRound([aiBot('easy'), aiBot('normal')], i * 37);
});

test('보통 AI는 무작위 플레이어를 확실히 이긴다', () => {
  let wins = 0;
  let diff = 0;
  const N = 100;
  for (let i = 1; i <= N; i++) {
    const [a, b] = playRound([aiBot('normal'), randomBot], i * 7919);
    if (a > b) wins++;
    diff += a - b;
  }
  assert.ok(wins >= 90, `승리 ${wins}/${N}`);
  assert.ok(diff / N > 50, `평균 점수 차 ${diff / N}`);
});

test('보통 AI가 쉬움 AI보다 강하다', () => {
  let wins = 0;
  const N = 100;
  for (let i = 1; i <= N; i++) {
    const [a, b] = playRound([aiBot('normal'), aiBot('easy')], i * 104729);
    if (a > b) wins++;
  }
  assert.ok(wins >= 75, `승리 ${wins}/${N}`);
});

test('AI는 상대 손패와 덱 내용을 보지 않는다 (바꿔도 판단이 같다)', () => {
  for (const level of ['normal', 'hard']) {
    for (let i = 1; i <= (level === 'hard' ? 6 : 30); i++) {
      const g = R.createGame({ rng: seeded(i * 13) });
      const opts = () => ({ level, rng: seeded(99), samples: 6 });
      const before = AI.chooseMove(g, 0, opts());
      // 숨겨진 정보만 뒤섞는다: 상대 손패와 덱의 카드를 맞바꿈 (장수는 유지)
      const swapped = JSON.parse(JSON.stringify(g));
      swapped.hands[1] = g.deck.slice(0, 8);
      swapped.deck = g.hands[1].concat(g.deck.slice(8));
      assert.deepEqual(AI.chooseMove(swapped, 0, opts()), before, `${level} #${i}`);
      // 뽑기 판단도 마찬가지
      R.playCard(g, 0, before.cardId, before.target);
      R.playCard(swapped, 0, before.cardId, before.target);
      assert.equal(AI.chooseDraw(swapped, 0, opts()), AI.chooseDraw(g, 0, opts()), `${level} draw #${i}`);
    }
  }
});

test('어려움: 시뮬레이션을 해도 항상 합법 수, 라운드가 끝난다', () => {
  for (let i = 1; i <= 2; i++) playRound([aiBot('hard', 4), aiBot('normal')], i * 53);
});

test('보통 AI는 예전 단순 휴리스틱(쉬움의 바탕)보다 확실히 세다: 끝낼 수 없는 원정대를 덜 연다', () => {
  // 쉬움에서 무작위 수를 뺀 것 = 예전 보통. 같은 시드에서 자리 바꿔 비교.
  const basic = { move: (g, p, { rng }) => AI.chooseMove(g, p, { level: 'basic', rng }), draw: (g, p, o) => AI.chooseDraw(g, p, { ...o, level: 'basic' }) };
  let wins = 0;
  let diff = 0;
  const N = 60;
  for (let i = 1; i <= N; i++) {
    const [a, b] = playRound([aiBot('normal'), basic], i * 7919);
    const [c2, d] = playRound([basic, aiBot('normal')], i * 7919);
    wins += (a > b) + (d > c2);
    diff += a - b + d - c2;
  }
  assert.ok(wins >= N * 2 * 0.7, `승리 ${wins}/${N * 2}`);
  assert.ok(diff / (N * 2) > 25, `평균 점수 차 ${diff / (N * 2)}`);
});

test('막판(덱 4장, 남은 내 차례 2번): 끝낼 수 없는 새 원정대는 열지 않고 버린다', () => {
  const g = R.createGame({ rng: seeded(5) });
  for (const color of R.COLORS) { g.expeditions[0][color] = []; g.expeditions[1][color] = []; g.discards[color] = []; }
  g.deck = g.deck.slice(0, 4);
  // 초록 7·8·9·10 = 34 → 시간이 있으면 좋은 원정대지만, 2번 안에는 최대 9+10=19 → 손해
  g.hands[0] = [c('green', 7), c('green', 8), c('green', 9), c('green', 10), c('blue', 2), c('blue', 3), c('red', 2), c('white', 3)];
  const mv = AI.chooseMove(g, 0, { rng: seeded(1) });
  assert.equal(mv.target, 'discard', JSON.stringify(mv));
  // 같은 손패라도 시간이 충분하면 초록은 버리지 않고 쥐고 있는다
  // (7부터 열면 앞으로 올 초록 2~6을 못 쓰므로, 지금은 쓸모없는 카드를 버리며 기다리는 게 낫다)
  const early = R.createGame({ rng: seeded(5) });
  for (const color of R.COLORS) { early.expeditions[0][color] = []; early.expeditions[1][color] = []; early.discards[color] = []; }
  early.hands[0] = g.hands[0].slice();
  const em = AI.chooseMove(early, 0, { rng: seeded(1) });
  assert.ok(em.target === 'expedition' || !em.cardId.startsWith('green'), JSON.stringify(em));
});

// 판을 비우고, 지정한 카드를 덱·상대 손패에서 빼서 공개 정보가 모순되지 않게 한다
function blankGame(seed, cards) {
  const g = R.createGame({ rng: seeded(seed) });
  for (const color of R.COLORS) { g.expeditions[0][color] = []; g.expeditions[1][color] = []; g.discards[color] = []; }
  const ids = new Set(cards.map((x) => x.id));
  g.deck = g.deck.filter((x) => !ids.has(x.id));
  g.hands[1] = g.hands[1].filter((x) => !ids.has(x.id));
  return g;
}

test('초반에 혼자 있는 높은 카드(8~10)를 먼저 버리지 않는다 — 낮은 카드를 버린다', () => {
  const hand = [c('green', 2), c('white', 10), c('yellow', 9), c('blue', 3), c('blue', 4), c('blue', 6), c('red', 7), c('purple', 8)];
  const g = blankGame(6, hand);
  g.hands[0] = hand;
  g.deck = g.deck.slice(0, 40);
  const mv = AI.chooseMove(g, 0, { rng: seeded(1) });
  assert.ok(!['white-10', 'yellow-9', 'purple-8'].includes(mv.cardId) || mv.target === 'expedition', JSON.stringify(mv));
});

test('마지막 라운드 막판: 누적 점수로 크게 앞서면 덱을 뽑아 빨리 끝내고, 뒤지면 시장에서 뽑아 시간을 번다', () => {
  const exp = [c('red', 0), c('red', 3), c('red', 4)];
  const hand = [c('red', 6), c('red', 7), c('blue', 2), c('green', 3), c('white', 2), c('yellow', 3), c('purple', 2)];
  const top = c('red', 5);
  const make = () => {
    const g = blankGame(7, [...exp, ...hand, top]);
    g.expeditions[0].red = exp.slice();
    g.hands[0] = hand.slice();
    g.discards.red = [top];
    g.deck = g.deck.slice(0, 6);
    g.phase = 'draw';
    g.lastDiscard = null;
    return g;
  };
  assert.equal(AI.chooseDraw(make(), 0, { rng: seeded(1), match: { lead: 60, roundsLeft: 1 } }), 'deck');
  assert.equal(AI.chooseDraw(make(), 0, { rng: seeded(1), match: { lead: -60, roundsLeft: 1 } }), 'red');
});

test('뻔한 상황: 진행 중 원정대의 다음 카드는 놓고, 그 카드는 버린 더미에서 가져온다', () => {
  const g = R.createGame({ rng: seeded(5) });
  for (const color of R.COLORS) { g.expeditions[0][color] = []; g.expeditions[1][color] = []; g.discards[color] = []; }
  g.expeditions[0].red = [c('red', 4), c('red', 5)];
  g.hands[0] = [c('red', 6), c('blue', 2), c('green', 3), c('white', 2), c('yellow', 3), c('purple', 2), c('blue', 3), c('green', 4)];
  assert.deepEqual(AI.chooseMove(g, 0, { rng: seeded(1) }), { cardId: 'red-6', target: 'expedition' });

  g.phase = 'draw';
  g.lastDiscard = null;
  g.discards.red = [c('red', 7)];
  assert.equal(AI.chooseDraw(g, 0, { rng: seeded(1) }), 'red');
});
