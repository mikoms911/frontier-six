'use strict';
// 브라우저 전용(서버 없는) 혼자 하기. WebSocket과 같은 모양의 가짜 소켓이라 app.js는 거의 그대로 쓴다.
// 게임 판정은 서버와 같은 server/solo.js(→ rules/match/ai)가 한다. 진행 중인 게임·기록은 localStorage에 둔다.
const solo = require('./solo');
const { computeStats, MAX_RECORDS } = require('./stats');

const SESSION_KEY = 'lc-offline-session'; // 진행 중인 게임 (앱을 껐다 켜도 이어 하기)
const HISTORY_KEY = 'lc-offline-history'; // 끝난 경기 기록
const BOT_DELAY_MS = 700; // 컴퓨터가 한 동작마다 기다리는 시간 (서버와 같음)

function load(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key));
    return v == null ? fallback : v;
  } catch (e) {
    return fallback;
  }
}

function store(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (e) {
    // 저장 공간이 없거나 막혀 있어도 게임은 계속한다 (이어 하기·기록만 안 남음)
  }
}

function readRecords() {
  const r = load(HISTORY_KEY, []);
  return Array.isArray(r) ? r : [];
}

function addRecord(record) {
  const r = readRecords();
  r.push(record);
  store(HISTORY_KEY, r.slice(-MAX_RECORDS));
}

// 서버의 GET /api/history 와 같은 모양
function history(limit = 50) {
  const r = readRecords();
  return { stats: computeStats(r), matches: r.slice(-limit).reverse() };
}

class LocalSocket {
  // options.botDelayMs: 테스트에서 0으로 줄인다 (app.js는 인자 없이 만든다)
  constructor(options) {
    const o = options || {};
    this.botDelayMs = typeof o.botDelayMs === 'number' ? o.botDelayMs : BOT_DELAY_MS;
    this.readyState = 0; // WebSocket과 같은 값: 0 연결 중, 1 열림, 3 닫힘
    this.session = null;
    this.botTimer = null;
    this.onopen = null;
    this.onmessage = null;
    this.onclose = null;
    setTimeout(() => {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      if (this.onopen) this.onopen();
    }, 0);
  }

  send(raw) {
    if (this.readyState !== 1) return;
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch (e) {
      return;
    }
    setTimeout(() => this.handle(msg), 0); // 서버처럼 비동기로 응답
  }

  close() {
    this.readyState = 3;
    clearTimeout(this.botTimer);
    this.botTimer = null;
  }

  emit(msg) {
    if (this.readyState === 1 && this.onmessage) this.onmessage({ data: JSON.stringify(msg) });
  }

  error(message) {
    this.emit({ type: 'error', message });
  }

  handle(msg) {
    if (this.readyState !== 1 || !msg || typeof msg.type !== 'string') return;
    if (msg.type === 'join') return this.join(msg);
    const s = this.session;
    if (!s) return this.error('먼저 게임을 시작하세요.');
    if (msg.type === 'play' || msg.type === 'draw') {
      if (s.game.turn !== solo.HUMAN && !s.game.over) return this.error('상대 차례입니다.');
      const r = solo.humanAction(s, msg);
      if (!r.ok) return this.error(r.error);
      this.commit(r.record);
    } else if (msg.type === 'next') {
      if (solo.humanNext(s)) this.commit(null);
    } else if (msg.type === 'sync') {
      this.emit(solo.stateFor(s));
    }
  }

  join(msg) {
    const name = String(msg.name || '').trim();
    const bad = solo.nameError(name);
    if (bad) return this.error(bad);
    if (msg.solo) {
      const level = String(msg.level || 'normal');
      if (!solo.BOT_NAMES[level]) return this.error('알 수 없는 난이도입니다.');
      this.session = solo.createSession({ name, level });
      this.commit(null);
      return;
    }
    // 새로고침·앱 재실행: 저장해 둔 게임으로 이어 하기
    const code = String(msg.room || '').toUpperCase();
    const saved = load(SESSION_KEY, null);
    if (!saved || saved.code !== code || !saved.game || !saved.match) {
      return this.error('혼자 하기 게임이 종료되었습니다. 새로 시작해 주세요.');
    }
    this.session = saved;
    this.commit(null);
  }

  // 상태 저장 → 화면 갱신 → 봇 차례면 예약
  commit(record) {
    if (record) addRecord(record);
    store(SESSION_KEY, this.session);
    this.emit(solo.stateFor(this.session));
    this.scheduleBot();
  }

  scheduleBot() {
    if (this.botTimer || !this.session || !solo.isBotTurn(this.session)) return;
    this.botTimer = setTimeout(() => {
      this.botTimer = null;
      if (this.readyState !== 1) return;
      const r = solo.botTurn(this.session);
      if (!r.ok) console.error('봇 동작 실패: ' + r.error);
      this.commit(r.record);
    }, this.botDelayMs);
  }
}

module.exports = { LocalSocket, history };
