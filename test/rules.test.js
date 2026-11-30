'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const r = require('../server/rules');

const c = (color, value) => ({ id: `${color}-${value}`, color, value });
const seeded = () => { let s = 7; return () => ((s = (s * 16807) % 2147483647) / 2147483647); };

test('덱은 72장, 6색(확장판 보라 포함) × (투자3 + 2~10)', () => {
  const deck = r.buildDeck();
  assert.equal(r.COLORS.length, 6);
  assert.ok(r.COLORS.includes('purple'));
  assert.equal(deck.length, 72);
  assert.equal(new Set(deck.map((x) => x.id)).size, 72);
  assert.equal(deck.filter((x) => x.color === 'purple').length, 12);
});

test('초기 배분: 손패 8장씩, 덱 56장', () => {
  const g = r.createGame({ rng: seeded() });
  assert.equal(g.hands[0].length, 8);
  assert.equal(g.hands[1].length, 8);
  assert.equal(g.deck.length, 56);
  assert.deepEqual(Object.keys(g.expeditions[0]), r.COLORS);
});

test('점수 계산: 시작 안 한 원정대 0, 기본 -20, 투자 배수, 8장 보너스', () => {
  assert.equal(r.scoreExpedition([]), 0);
  assert.equal(r.scoreExpedition([c('red', 5)]), -15);
  assert.equal(r.scoreExpedition([c('red', 0), c('red', 10)]), (10 - 20) * 2);
  assert.equal(r.scoreExpedition([c('red', 0), c('red', 0), c('red', 0), c('red', 2), c('red', 3), c('red', 4), c('red', 5), c('red', 6)]), (20 - 20) * 4 + 20);
  // 7장은 보너스 없음
  assert.equal(r.scoreExpedition([c('red', 2), c('red', 3), c('red', 4), c('red', 5), c('red', 6), c('red', 7), c('red', 8)]), 35 - 20);
});

test('원정대 규칙: 오름차순, 같은 값 불가, 투자는 숫자 전에만', () => {
  assert.equal(r.canPlayOnExpedition([], c('red', 5)), true);
  assert.equal(r.canPlayOnExpedition([c('red', 5)], c('red', 4)), false);
  assert.equal(r.canPlayOnExpedition([c('red', 5)], c('red', 5)), false);
  assert.equal(r.canPlayOnExpedition([c('red', 5)], c('red', 6)), true);
  assert.equal(r.canPlayOnExpedition([c('red', 5)], c('red', 0)), false);
  assert.equal(r.canPlayOnExpedition([c('red', 0)], c('red', 0)), true);
  assert.equal(r.canPlayOnExpedition([c('red', 0)], c('red', 2)), true);
});

test('턴 흐름: 내기 → 뽑기 → 상대 차례', () => {
  const g = r.createGame({ rng: seeded() });
  const card = g.hands[0][0];
  assert.equal(r.playCard(g, 1, card.id, 'discard').ok, false); // 상대 차례
  assert.equal(r.drawCard(g, 0, 'deck').ok, false); // 아직 내기 전
  assert.equal(r.playCard(g, 0, card.id, 'discard').ok, true);
  assert.equal(r.playCard(g, 0, g.hands[0][0].id, 'discard').ok, false); // 이미 냈음
  assert.equal(r.drawCard(g, 0, card.color).ok, false); // 방금 버린 더미 금지
  assert.equal(r.drawCard(g, 0, 'deck').ok, true);
  assert.equal(g.turn, 1);
  assert.equal(g.hands[0].length, 8);
});

test('버린 더미에서 뽑기는 맨 위 카드', () => {
  const g = r.createGame({ rng: seeded() });
  const a = g.hands[0][0];
  r.playCard(g, 0, a.id, 'discard');
  r.drawCard(g, 0, 'deck');
  const b = g.hands[1].find((x) => x.color !== a.color) || g.hands[1][0];
  r.playCard(g, 1, b.id, 'discard');
  // 플레이어 1은 a의 색 더미에서 a를 뽑을 수 있다 (b와 같은 색이면 불가)
  if (b.color !== a.color) {
    assert.equal(r.drawCard(g, 1, a.color).ok, true);
    assert.ok(g.hands[1].some((x) => x.id === a.id));
  }
});

test('잘못된 카드·원정대 위반은 거부되고 상태가 변하지 않는다', () => {
  const g = r.createGame({ rng: seeded() });
  g.hands[0] = [c('red', 5), c('red', 3)];
  g.expeditions[0].red = [c('red', 4)];
  assert.equal(r.playCard(g, 0, 'red-3', 'expedition').ok, false);
  assert.equal(g.hands[0].length, 2);
  assert.equal(g.phase, 'play');
  assert.equal(r.playCard(g, 0, 'nope', 'discard').ok, false);
});

test('덱의 마지막 카드를 뽑으면 게임 종료', () => {
  const g = r.createGame({ rng: seeded() });
  g.deck = [c('blue', 9)];
  const card = g.hands[0][0];
  r.playCard(g, 0, card.id, 'discard');
  assert.equal(r.drawCard(g, 0, 'deck').ok, true);
  assert.equal(g.over, true);
  assert.equal(r.playCard(g, 1, g.hands[1][0].id, 'discard').ok, false);
});

test('bestColors: 0점 초과 중 최고 원정대, 동점이면 모두, 없으면 빈 배열', () => {
  const g = r.createGame({ rng: seeded() });
  assert.deepEqual(r.bestColors(g, 0), []);
  g.expeditions[0].red = [c('red', 5)]; // -15
  assert.deepEqual(r.bestColors(g, 0), []); // 음수만 있으면 강조 없음
  g.expeditions[0].blue = [c('blue', 8), c('blue', 9), c('blue', 10)]; // 27-20 = +7
  g.expeditions[0].green = [c('green', 0), c('green', 7), c('green', 9), c('green', 10)]; // (26-20)*2 = +12
  assert.deepEqual(r.bestColors(g, 0), ['green']);
  g.expeditions[0].yellow = [c('yellow', 4), c('yellow', 9), c('yellow', 10)]; // +3
  g.expeditions[0].white = [c('white', 0), c('white', 6), c('white', 8), c('white', 10)]; // (24-20)*2 = +8
  g.expeditions[0].purple = [c('purple', 0), c('purple', 7), c('purple', 9), c('purple', 10)]; // +12 (green과 동점)
  assert.deepEqual(r.bestColors(g, 0), ['green', 'purple']);
  assert.deepEqual(r.viewFor(g, 0).scores.meBest, ['green', 'purple']);
  assert.deepEqual(r.viewFor(g, 1).scores.oppBest, ['green', 'purple']);
});

test('deckLimit 옵션: 배분 후 덱 장수를 줄인다', () => {
  const g = r.createGame({ rng: seeded(), deckLimit: 3 });
  assert.equal(g.deck.length, 3);
  assert.equal(g.hands[0].length, 8);
});

test('viewFor: 상대 손패와 덱 내용은 노출되지 않는다', () => {
  const g = r.createGame({ rng: seeded() });
  const v = r.viewFor(g, 0);
  assert.equal(v.oppHandCount, 8);
  assert.equal(v.deckCount, 56);
  assert.deepEqual(v.colors, r.COLORS);
  assert.equal(JSON.stringify(v).includes(g.hands[1][0].id), false);
  assert.equal(v.myTurn, true);
  assert.equal(r.viewFor(g, 1).myTurn, false);
});
