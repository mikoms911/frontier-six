'use strict';
// 브라우저 전용 혼자 하기: 세션 로직(server/solo.js)과 빌드 결과물(dist의 engine.js)을 검사한다
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const solo = require('../server/solo');
const { buildOffline } = require('../scripts/build-offline');

// 사람은 항상 첫 카드를 버리고 덱에서 뽑는다
function humanTurn(s) {
  const st = solo.stateFor(s);
  assert.ok(solo.humanAction(s, { type: 'play', cardId: st.game.hand[0].id, target: 'discard' }).ok);
  return solo.humanAction(s, { type: 'draw', source: 'deck' });
}

test('세션: 3라운드 진행 → vsAI 기록, JSON 저장/복원 후에도 이어진다', () => {
  let s = solo.createSession({ name: '민수', level: 'easy', gameOptions: { deckLimit: 4 } });
  assert.match(s.code, solo.SOLO_CODE_RE);
  const records = [];
  let guard = 0;
  while (!records.length) {
    assert.ok(guard++ < 500, '경기가 끝나지 않음');
    s = JSON.parse(JSON.stringify(s)); // 매 동작마다 저장/복원해도 문제없어야 한다 (localStorage)
    let r = null;
    if (s.game.over) {
      assert.equal(solo.stateFor(s).oppReady, true);
      assert.ok(solo.humanNext(s));
      continue;
    }
    r = solo.isBotTurn(s) ? solo.botTurn(s) : s.game.phase === 'play' ? humanTurn(s) : solo.humanAction(s, { type: 'draw', source: 'deck' });
    assert.ok(r.ok, r.error);
    if (r.record) records.push(r.record);
  }
  const rec = records[0];
  assert.equal(rec.vsAI, 'easy');
  assert.deepEqual(rec.players, ['민수', '🤖 컴퓨터(쉬움)']);
  assert.equal(rec.rounds.length, 3);
  assert.equal(rec.totals[0], 0); // 사람은 버리기만 했다

  // 경기 종료 후 next → 새 경기, 선공 교대
  assert.ok(solo.humanNext(s));
  assert.equal(s.match.round, 1);
  assert.equal(s.game.turn, 1);
});

test('봇에 넘기는 경기 상황: 봇 기준 누적 점수 차와 남은 라운드', () => {
  const m = { startSeat: 0, round: 3, rounds: [{ scores: [40, 10] }, { scores: [5, 20] }] };
  assert.deepEqual(solo.matchContext(m, 1), { lead: -15, roundsLeft: 1 });
  assert.deepEqual(solo.matchContext(m, 0), { lead: 15, roundsLeft: 1 });
  assert.deepEqual(solo.matchContext({ startSeat: 0, round: 1, rounds: [] }, 1), { lead: 0, roundsLeft: 3 });
  assert.equal(solo.matchContext(null, 1), undefined);
});

test('세션: 상대 손패는 state에 실리지 않고, 상대 차례에 사람 동작은 거부된다', () => {
  const s = solo.createSession({ name: '민수', level: 'normal' });
  const st = solo.stateFor(s);
  const json = JSON.stringify(st);
  for (const c of s.game.hands[1]) assert.ok(!json.includes(`"${c.id}"`), `봇 손패 ${c.id} 노출`);
  assert.equal(st.game.oppHandCount, 8);
  humanTurn(s);
  assert.equal(solo.isBotTurn(s), true);
  assert.equal(solo.humanAction(s, { type: 'play', cardId: st.game.hand[1].id, target: 'discard' }).ok, false);
  assert.ok(solo.nameError('🤖가짜'));
  assert.ok(solo.nameError(''));
  assert.equal(solo.nameError('민수'), null);
});

// 빌드한 engine.js를 브라우저 대신 vm에서 실행
function loadEngine(dir) {
  const data = new Map();
  const localStorage = {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
  };
  const window = {};
  const ctx = vm.createContext({ window, localStorage, setTimeout, clearTimeout, console });
  vm.runInContext(fs.readFileSync(path.join(dir, 'engine.js'), 'utf8'), ctx, { filename: 'engine.js' });
  return { engine: window.LCEngine, data };
}

function socketClient(engine) {
  const sock = new engine.LocalSocket({ botDelayMs: 0 });
  const queue = [];
  const waiters = [];
  sock.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    const w = waiters.shift();
    if (w) w(m); else queue.push(m);
  };
  return {
    sock,
    open: () => new Promise((r) => (sock.onopen = r)),
    send: (m) => sock.send(JSON.stringify(m)),
    next: () => new Promise((r) => (queue.length ? r(queue.shift()) : waiters.push(r))),
  };
}

test('빌드: dist에 설치·오프라인 파일이 생기고 index.html이 engine.js를 먼저 읽는다', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-dist-'));
  try {
    const r = buildOffline(dir);
    for (const f of ['index.html', 'app.js', 'style.css', 'engine.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'sw.js']) {
      assert.ok(fs.existsSync(path.join(dir, f)), `${f} 없음`);
    }
    const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
    assert.ok(html.indexOf('engine.js') < html.indexOf('app.js'));
    assert.match(html, /manifest\.webmanifest/);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.webmanifest'), 'utf8'));
    assert.equal(manifest.start_url, './'); // GitHub Pages 하위 경로(/저장소이름/)에서도 동작하도록 상대 경로
    const sw = fs.readFileSync(path.join(dir, 'sw.js'), 'utf8');
    assert.ok(sw.includes(`frontier-six-${r.version}`));
    assert.deepEqual([...fs.readFileSync(path.join(dir, 'icon-192.png')).subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('빌드된 엔진: 서버 없이 봇과 턴을 주고받고, localStorage로 이어 하기가 된다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-dist-'));
  try {
    buildOffline(dir);
    const { engine } = loadEngine(dir);
    const a = socketClient(engine);
    await a.open();
    a.send({ type: 'join', solo: true, level: 'normal', name: '민수', token: 'token-aaaaaaaa' });
    let s = await a.next();
    assert.equal(s.type, 'state');
    const code = s.room;
    assert.match(code, /^SOLO-/);

    // 1라운드 몇 턴 진행 후 '앱 재실행' — 새 소켓으로 같은 코드에 들어가면 같은 게임
    const nextState = async (pred) => { for (;;) { const m = await a.next(); if (m.type === 'state' && pred(m)) return m; } };
    a.send({ type: 'play', cardId: s.game.hand[0].id, target: 'discard' });
    await nextState(() => true);
    a.send({ type: 'draw', source: 'deck' });
    s = await nextState((m) => m.game.myTurn && m.game.phase === 'play');
    a.sock.close();

    const b = socketClient(engine);
    await b.open();
    b.send({ type: 'join', room: code, name: '민수', token: 'token-aaaaaaaa' });
    const resumed = await b.next();
    assert.equal(resumed.type, 'state');
    assert.deepEqual(resumed.game.hand, s.game.hand);
    assert.equal(resumed.game.deckCount, s.game.deckCount);
    b.sock.close();

    // 없는 코드로는 이어 하기 불가
    const c = socketClient(engine);
    await c.open();
    c.send({ type: 'join', room: 'SOLO-ZZZZZZ', name: '민수', token: 'token-aaaaaaaa' });
    assert.equal((await c.next()).type, 'error');
    assert.equal(engine.history().matches.length, 0);
    c.sock.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
