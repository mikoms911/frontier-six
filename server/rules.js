'use strict';
// 프론티어 식스 규칙 엔진 (순수 함수, I/O 없음)
// 카드 값: 0 = 투자(wager) 카드, 2~10 = 숫자 카드

// 기본 5색 + 확장판 보라. 클라이언트도 state의 색 순서를 그대로 쓰므로 여기만 고치면 된다.
const COLORS = ['yellow', 'white', 'blue', 'green', 'red', 'purple'];
const HAND_SIZE = 8;
const WAGER_COUNT = 3;
const EXPEDITION_COST = 20;
const BONUS_THRESHOLD = 8;
const BONUS_POINTS = 20;

function buildDeck() {
  const deck = [];
  for (const color of COLORS) {
    for (let i = 1; i <= WAGER_COUNT; i++) {
      deck.push({ id: `${color}-w${i}`, color, value: 0 });
    }
    for (let v = 2; v <= 10; v++) {
      deck.push({ id: `${color}-${v}`, color, value: v });
    }
  }
  return deck;
}

function shuffle(arr, rng = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// deckLimit: 배분 후 덱을 N장으로 줄인다 (테스트에서 라운드를 빨리 끝내기 위한 용도)
function createGame({ rng = Math.random, firstPlayer = 0, deckLimit = null } = {}) {
  const deck = shuffle(buildDeck(), rng);
  const hands = [[], []];
  for (let i = 0; i < HAND_SIZE; i++) {
    hands[0].push(deck.pop());
    hands[1].push(deck.pop());
  }
  if (deckLimit != null && deckLimit < deck.length) deck.splice(0, deck.length - deckLimit);
  const emptyBoard = () => Object.fromEntries(COLORS.map((c) => [c, []]));
  return {
    deck,
    hands,
    expeditions: [emptyBoard(), emptyBoard()],
    discards: emptyBoard(),
    turn: firstPlayer,
    phase: 'play', // 'play' → 'draw' → 다음 플레이어 'play'
    lastDiscard: null, // 이번 턴에 버린 색 (그 더미에서는 다시 못 뽑음)
    over: false,
  };
}

// 원정대에 카드를 놓을 수 있는가: 투자 카드는 숫자 카드 전에만, 숫자는 오름차순(같은 값 불가)
function canPlayOnExpedition(expedition, card) {
  const last = expedition[expedition.length - 1];
  if (!last) return true;
  if (card.value === 0) return last.value === 0;
  return card.value > last.value; // last가 투자(0)이면 항상 true
}

function scoreExpedition(cards) {
  if (cards.length === 0) return 0;
  const wagers = cards.filter((c) => c.value === 0).length;
  const sum = cards.reduce((s, c) => s + c.value, 0);
  const bonus = cards.length >= BONUS_THRESHOLD ? BONUS_POINTS : 0;
  return (sum - EXPEDITION_COST) * (1 + wagers) + bonus;
}

function scorePlayer(game, p) {
  return COLORS.reduce((s, c) => s + scoreExpedition(game.expeditions[p][c]), 0);
}

function scoresByColor(game, p) {
  return Object.fromEntries(COLORS.map((c) => [c, scoreExpedition(game.expeditions[p][c])]));
}

// 이번 라운드 최고 원정대: 시작한 원정대 중 0점 초과인 최고 점수의 색(동점이면 모두)
function bestColors(game, p) {
  const started = COLORS.filter((c) => game.expeditions[p][c].length > 0);
  const scored = started.map((c) => [c, scoreExpedition(game.expeditions[p][c])]).filter(([, s]) => s > 0);
  if (scored.length === 0) return [];
  const max = Math.max(...scored.map(([, s]) => s));
  return scored.filter(([, s]) => s === max).map(([c]) => c);
}

function fail(message) {
  return { ok: false, error: message };
}

// target: 'expedition' | 'discard'
function playCard(game, p, cardId, target) {
  if (game.over) return fail('게임이 이미 끝났습니다.');
  if (game.turn !== p) return fail('당신의 차례가 아닙니다.');
  if (game.phase !== 'play') return fail('카드를 뽑아야 합니다.');
  const idx = game.hands[p].findIndex((c) => c.id === cardId);
  if (idx < 0) return fail('손에 없는 카드입니다.');
  const card = game.hands[p][idx];

  if (target === 'expedition') {
    if (!canPlayOnExpedition(game.expeditions[p][card.color], card)) {
      return fail('그 항로에는 놓을 수 없는 카드입니다.');
    }
    game.hands[p].splice(idx, 1);
    game.expeditions[p][card.color].push(card);
    game.lastDiscard = null;
  } else if (target === 'discard') {
    game.hands[p].splice(idx, 1);
    game.discards[card.color].push(card);
    game.lastDiscard = card.color;
  } else {
    return fail('알 수 없는 대상입니다.');
  }
  game.phase = 'draw';
  return { ok: true };
}

// source: 'deck' | 색 이름(버린 더미)
function drawCard(game, p, source) {
  if (game.over) return fail('게임이 이미 끝났습니다.');
  if (game.turn !== p) return fail('당신의 차례가 아닙니다.');
  if (game.phase !== 'draw') return fail('먼저 카드를 내야 합니다.');

  let card;
  if (source === 'deck') {
    if (game.deck.length === 0) return fail('탐사 덱이 비었습니다.');
    card = game.deck.pop();
  } else if (COLORS.includes(source)) {
    if (source === game.lastDiscard) return fail('방금 내놓은 시장에서는 바로 가져올 수 없습니다.');
    if (game.discards[source].length === 0) return fail('비어 있는 시장입니다.');
    card = game.discards[source].pop();
  } else {
    return fail('알 수 없는 뽑기 대상입니다.');
  }
  game.hands[p].push(card);
  game.lastDiscard = null;

  if (game.deck.length === 0) {
    game.over = true; // 덱의 마지막 카드를 뽑으면 즉시 종료
  } else {
    game.turn = 1 - p;
    game.phase = 'play';
  }
  return { ok: true };
}

// p 입장에서 본 상태 (상대 손패·덱 내용은 숨김)
function viewFor(game, p) {
  const opp = 1 - p;
  const mine = scorePlayer(game, p);
  const theirs = scorePlayer(game, opp);
  const myTurn = game.turn === p && !game.over;
  const playableIds =
    myTurn && game.phase === 'play'
      ? game.hands[p].filter((c) => canPlayOnExpedition(game.expeditions[p][c.color], c)).map((c) => c.id)
      : [];
  return {
    colors: COLORS,
    hand: game.hands[p],
    oppHandCount: game.hands[opp].length,
    myExpeditions: game.expeditions[p],
    oppExpeditions: game.expeditions[opp],
    discards: game.discards,
    deckCount: game.deck.length,
    myTurn,
    phase: game.phase,
    lastDiscard: game.lastDiscard,
    over: game.over,
    playableIds,
    scores: {
      me: mine,
      opp: theirs,
      meByColor: scoresByColor(game, p),
      oppByColor: scoresByColor(game, opp),
      meBest: bestColors(game, p),
      oppBest: bestColors(game, opp),
    },
    winner: game.over ? (mine === theirs ? 'draw' : mine > theirs ? 'me' : 'opp') : null,
  };
}

module.exports = {
  COLORS,
  HAND_SIZE,
  buildDeck,
  shuffle,
  createGame,
  canPlayOnExpedition,
  scoreExpedition,
  scorePlayer,
  scoresByColor,
  bestColors,
  playCard,
  drawCard,
  viewFor,
};
