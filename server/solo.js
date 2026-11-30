'use strict';
// 혼자 하기(컴퓨터 상대) 공용 부품. 서버의 혼자 하기 방(index.js)과 브라우저 전용 빌드(offline/)가 함께 쓴다.
// I/O·타이머 없음. 세션은 JSON으로 그대로 저장/복원할 수 있는 순수 객체다.
const rules = require('./rules');
const matchLib = require('./match');
const ai = require('./ai');

// 봇 이름의 🤖는 사람 이름에 쓸 수 없게 막아 기록에서 구분된다
const BOT_NAMES = { easy: '🤖 컴퓨터(쉬움)', normal: '🤖 컴퓨터(보통)', hard: '🤖 컴퓨터(어려움)' };
const SOLO_CODE_RE = /^SOLO-[A-Z0-9]{6}$/; // 사람이 만드는 방 코드(영문/숫자만)와 겹치지 않는 형식
const HUMAN = 0;
const BOT = 1;

// 사람 이름 검사. 문제가 있으면 오류 메시지, 없으면 null
function nameError(name) {
  if (name.length < 1 || name.length > 12) return '이름은 1~12자입니다.';
  if (name.includes('🤖')) return '이름에 🤖는 쓸 수 없습니다. (컴퓨터 표시용)';
  return null;
}

function newSoloCode(taken = () => false) {
  let code;
  do code = 'SOLO-' + Math.random().toString(36).slice(2, 8).toUpperCase();
  while (taken(code) || !SOLO_CODE_RE.test(code));
  return code;
}

// AI에 넘길 경기 상황: 이번 라운드 전까지 누적 점수 차(p 기준)와 이번 포함 남은 라운드 수
function matchContext(match, p) {
  if (!match) return undefined;
  const t = matchLib.totals(match);
  return { lead: t[p] - t[1 - p], roundsLeft: matchLib.TOTAL_ROUNDS - match.round + 1 };
}

// 봇 차례에 한 동작(내기 또는 뽑기). AI가 잘못된 수를 내면 안전한 수로 대신한다.
function botStep(game, p, level, match) {
  const opts = { level, match: matchContext(match, p) };
  let result;
  if (game.phase === 'play') {
    const mv = ai.chooseMove(game, p, opts);
    result = rules.playCard(game, p, mv.cardId, mv.target);
    if (!result.ok) result = rules.playCard(game, p, game.hands[p][0].id, 'discard');
  } else {
    result = rules.drawCard(game, p, ai.chooseDraw(game, p, opts));
    if (!result.ok) result = rules.drawCard(game, p, 'deck');
  }
  return result;
}

// ---------- 브라우저 전용 세션 (서버의 방 하나에 해당) ----------
// 사람은 0번, 봇은 1번 좌석. 상태 메시지 모양은 서버의 sendState와 같다.

function createSession({ name, level, code = newSoloCode(), gameOptions = {} }) {
  const session = {
    code, level, gameOptions,
    names: [name, BOT_NAMES[level]],
    match: null, game: null, ready: [], nextStartSeat: 0,
  };
  startMatch(session);
  return session;
}

function startMatch(s) {
  s.match = matchLib.createMatch(s.nextStartSeat);
  s.nextStartSeat = 1 - s.nextStartSeat; // 다음 경기는 선공 교대
  s.game = rules.createGame({ ...s.gameOptions, firstPlayer: matchLib.firstPlayer(s.match) });
}

function stateFor(s) {
  return {
    type: 'state',
    room: s.code,
    seat: HUMAN,
    names: { me: s.names[HUMAN], opp: s.names[BOT] },
    solo: true,
    oppConnected: true,
    readyRequested: s.ready.includes(HUMAN),
    oppReady: s.ready.includes(BOT),
    game: rules.viewFor(s.game, HUMAN),
    match: matchLib.viewMatch(s.match, HUMAN),
  };
}

// 라운드가 끝났으면 기록. 경기가 끝났으면 저장할 기록 레코드를 돌려준다.
function settle(s) {
  if (!s.game.over) return null;
  let record = null;
  if (matchLib.recordRound(s.match, s.game) && matchLib.isOver(s.match)) {
    record = matchLib.toRecord(s.match, s.names, s.code);
    record.vsAI = s.level;
  }
  if (!s.ready.includes(BOT)) s.ready.push(BOT); // 봇은 언제나 다음 라운드 준비 완료
  return record;
}

// 사람의 play/draw. { ok, error } + 경기가 끝났으면 record
function humanAction(s, msg) {
  const result =
    msg.type === 'play'
      ? rules.playCard(s.game, HUMAN, String(msg.cardId), msg.target)
      : rules.drawCard(s.game, HUMAN, String(msg.source));
  if (!result.ok) return { ok: false, error: result.error };
  return { ok: true, record: settle(s) };
}

// 라운드 종료 후 '다음'. 상태가 바뀌었으면 true
function humanNext(s) {
  if (!s.game.over) return false;
  if (!s.ready.includes(HUMAN)) s.ready.push(HUMAN);
  if (s.ready.length === 2) {
    s.ready = [];
    if (matchLib.isOver(s.match)) startMatch(s);
    else {
      matchLib.nextRound(s.match);
      s.game = rules.createGame({ ...s.gameOptions, firstPlayer: matchLib.firstPlayer(s.match) });
    }
  }
  return true;
}

function isBotTurn(s) {
  return !s.game.over && s.game.turn === BOT;
}

// 봇 한 동작. 경기가 끝났으면 { record }
function botTurn(s) {
  const result = botStep(s.game, BOT, s.level, s.match);
  if (!result.ok) return { ok: false, error: result.error, record: null };
  return { ok: true, record: settle(s) };
}

module.exports = {
  BOT_NAMES, SOLO_CODE_RE, HUMAN, BOT,
  nameError, newSoloCode, botStep, matchContext,
  createSession, stateFor, humanAction, humanNext, isBotTurn, botTurn,
};
