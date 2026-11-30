'use strict';
// 실제 WebSocket으로 두 클라이언트를 붙여 진행하는 통합 테스트
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');
const { startServer } = require('../server/index');

function client(port) {
  const ws = new WebSocket(`ws://localhost:${port}`);
  const queue = [];
  const waiters = [];
  ws.on('message', (d) => {
    const m = JSON.parse(d.toString());
    const w = waiters.shift();
    if (w) w(m); else queue.push(m);
  });
  return {
    ws,
    open: () => new Promise((r) => ws.on('open', r)),
    send: (m) => ws.send(JSON.stringify(m)),
    next: () => new Promise((r) => (queue.length ? r(queue.shift()) : waiters.push(r))),
  };
}

async function withServer(opts, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-srv-'));
  const srv = await startServer({ port: 0, historyFile: path.join(dir, 'history.json'), ...opts });
  const clients = [];
  const mk = async () => {
    const c = client(srv.port);
    clients.push(c);
    await c.open();
    return c;
  };
  try {
    await fn(srv, mk);
  } finally {
    clients.forEach((x) => x.ws.terminate());
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('두 명 입장 → 한 턴 진행 → 잘못된 행동 거부', () =>
  withServer({}, async (srv, mk) => {
    const a = await mk();
    const b = await mk();

    a.send({ type: 'join', room: 'T1', name: 'A', token: 'token-aaaaaaaa' });
    let sa = await a.next();
    assert.equal(sa.game, null); // 대기 중

    // 같은 이름은 거부 (기록이 이름 기준)
    b.send({ type: 'join', room: 'T1', name: 'A', token: 'token-bbbbbbbb' });
    assert.equal((await b.next()).type, 'error');

    b.send({ type: 'join', room: 'T1', name: 'B', token: 'token-bbbbbbbb' });
    sa = await a.next();
    let sb = await b.next();
    assert.equal(sa.game.myTurn, true);
    assert.equal(sb.game.myTurn, false);
    assert.equal(sb.names.opp, 'A');
    assert.equal(sa.match.round, 1);

    b.send({ type: 'play', cardId: sb.game.hand[0].id, target: 'discard' });
    assert.equal((await b.next()).type, 'error');

    a.send({ type: 'play', cardId: sa.game.hand[0].id, target: 'discard' });
    await a.next(); await b.next();
    a.send({ type: 'draw', source: 'deck' });
    sa = await a.next(); sb = await b.next();
    assert.equal(sa.game.myTurn, false);
    assert.equal(sb.game.myTurn, true);
    assert.equal(sa.game.hand.length, 8);

    // 라운드가 안 끝났으면 next는 무시된다
    a.send({ type: 'next' });

    // sync: 요청한 사람에게만 현재 상태를 다시 보낸다 (모바일 복귀 시 연결 확인용)
    b.send({ type: 'sync' });
    const synced = await b.next();
    assert.equal(synced.type, 'state');
    assert.equal(synced.game.myTurn, true);

    // 같은 토큰으로 다시 접속하면 이전 연결은 4000 코드로 닫힌다 (클라이언트는 이때 재접속하지 않음)
    const closed = new Promise((r) => b.ws.on('close', (code) => r(code)));
    const b2 = await mk();
    b2.send({ type: 'join', room: 'T1', name: 'B', token: 'token-bbbbbbbb' });
    assert.equal(await closed, 4000);
    assert.equal((await b2.next()).seat, 1);
    const c = await mk();
    c.send({ type: 'join', room: 'T1', name: 'C', token: 'token-cccccccc' });
    assert.equal((await c.next()).type, 'error');
  }));

test('혼자 하기: 봇이 스스로 두고, 3라운드 후 vsAI 기록이 남는다', () =>
  withServer({ gameOptions: { deckLimit: 3 }, botDelayMs: 0 }, async (srv, mk) => {
    const a = await mk();
    // 🤖가 들어간 이름은 거부
    a.send({ type: 'join', solo: true, level: 'normal', name: '🤖가짜', token: 'token-aaaaaaaa' });
    assert.equal((await a.next()).type, 'error');

    a.send({ type: 'join', solo: true, level: 'normal', name: '민수', token: 'token-aaaaaaaa' });
    let s = await a.next();
    assert.match(s.room, /^SOLO-[A-Z0-9]{6}$/);
    assert.equal(s.solo, true);
    assert.equal(s.names.opp, '🤖 컴퓨터(보통)');
    assert.equal(s.oppConnected, true);
    assert.equal(s.game.myTurn, true); // 첫 경기는 사람이 선공

    // 다른 사람은 혼자 하기 방에 들어올 수 없다
    const intruder = await mk();
    intruder.send({ type: 'join', room: s.room, name: '침입자', token: 'token-iiiiiiii' });
    assert.equal((await intruder.next()).type, 'error');

    // 사람은 항상 버리고 덱에서 뽑는다. 봇 차례 동안 오는 state는 내 차례가 올 때까지 넘긴다.
    const nextState = async (pred) => { for (;;) { const m = await a.next(); if (m.type === 'state' && pred(m)) return m; } };
    while (!(s.match && s.match.over)) {
      if (s.game.over) {
        assert.equal(s.oppReady, true); // 봇은 항상 준비 완료
        a.send({ type: 'next' });
        s = await nextState((m) => !m.game.over || m.match.over);
        continue;
      }
      if (s.game.myTurn && s.game.phase === 'play') {
        a.send({ type: 'play', cardId: s.game.hand[0].id, target: 'discard' });
        s = await nextState(() => true);
        a.send({ type: 'draw', source: 'deck' });
      }
      s = await nextState((m) => m.game.over || (m.game.myTurn && m.game.phase === 'play'));
    }
    assert.equal(s.match.rounds.length, 3);

    const data = await (await fetch(`http://localhost:${srv.port}/api/history`)).json();
    assert.equal(data.matches.length, 1);
    assert.equal(data.matches[0].vsAI, 'normal');
    assert.deepEqual(data.matches[0].players, ['민수', '🤖 컴퓨터(보통)']);
    // 사람은 계속 버리기만 했으니 사람 점수는 0
    assert.equal(data.matches[0].totals[0], 0);
  }));

test('무르기: 낸 뒤 시간 안·뽑기 전에만, 라운드당 1번, 상대에게 알림', () =>
  withServer({ undoWindowMs: 150 }, async (srv, mk) => {
    const a = await mk();
    const b = await mk();
    a.send({ type: 'join', room: 'U1', name: 'A', token: 'token-aaaaaaaa' });
    await a.next();
    b.send({ type: 'join', room: 'U1', name: 'B', token: 'token-bbbbbbbb' });
    let sa = await a.next();
    await b.next();
    assert.equal(sa.undo.leftMs, 0);
    const before = sa.game;

    // 내 차례가 아니거나 낸 카드가 없으면 거부
    b.send({ type: 'undo' });
    assert.equal((await b.next()).type, 'error');

    // 내고 바로 무르기 → 내기 전 상태로, 상대에게 notice
    const card = before.hand[0];
    a.send({ type: 'play', cardId: card.id, target: 'discard' });
    sa = await a.next(); await b.next();
    assert.ok(sa.undo.leftMs > 0 && sa.undo.leftMs <= 150);
    a.send({ type: 'undo' });
    const notice = await b.next();
    assert.equal(notice.type, 'notice');
    assert.match(notice.message, /물렀습니다/);
    sa = await a.next();
    const sb = await b.next();
    assert.equal(sa.game.phase, 'play');
    assert.deepEqual(sa.game.hand, before.hand);
    assert.equal(sb.game.discards[card.color].length, 0);
    assert.equal(sa.undo.used, true);

    // 같은 라운드 두 번째 무르기는 불가 (버튼도 안 뜬다)
    a.send({ type: 'play', cardId: card.id, target: 'discard' });
    sa = await a.next(); await b.next();
    assert.equal(sa.undo.leftMs, 0);
    a.send({ type: 'undo' });
    assert.match((await a.next()).message, /한 번/);
    a.send({ type: 'draw', source: 'deck' });
    await a.next(); await b.next();

    // B: 시간이 지나면 거부, 뽑은 뒤에도 거부
    b.send({ type: 'sync' });
    let s = await b.next();
    b.send({ type: 'play', cardId: s.game.hand[0].id, target: 'discard' });
    await a.next(); s = await b.next();
    assert.ok(s.undo.leftMs > 0);
    await new Promise((r) => setTimeout(r, 150 + 600)); // 창 + 유예 시간 경과
    b.send({ type: 'undo' });
    assert.match((await b.next()).message, /지났습니다/);
  }));

test('포트가 이미 사용 중이면 startServer가 EADDRINUSE로 reject한다', () =>
  withServer({}, async (srv) => {
    await assert.rejects(startServer({ port: srv.port, historyFile: path.join(os.tmpdir(), 'lc-unused.json') }), { code: 'EADDRINUSE' });
  }));

test('사라진 혼자 하기 방 코드로는 빈 방이 새로 생기지 않는다', () =>
  withServer({}, async (srv, mk) => {
    const a = await mk();
    a.send({ type: 'join', room: 'SOLO-ABC123', name: '민수', token: 'token-aaaaaaaa' });
    const m = await a.next();
    assert.equal(m.type, 'error');
    assert.match(m.message, /종료/);
  }));

test('3라운드 진행 → 누적 점수 → 대전 기록 저장 → 새 경기', () =>
  // 덱을 1장으로 줄여 매 라운드가 첫 턴에 끝나게 한다
  withServer({ gameOptions: { deckLimit: 1 } }, async (srv, mk) => {
    const a = await mk();
    const b = await mk();
    a.send({ type: 'join', room: 'M1', name: '민수', token: 'token-aaaaaaaa' });
    await a.next();
    b.send({ type: 'join', room: 'M1', name: '지영', token: 'token-bbbbbbbb' });
    let sa = await a.next();
    let sb = await b.next();

    const firstPlayers = [];
    const roundScores = [];
    for (let round = 1; round <= 3; round++) {
      assert.equal(sa.match.round, round);
      const [p, sp] = sa.game.myTurn ? [a, sa] : [b, sb];
      firstPlayers.push(sp === sa ? 'A' : 'B');
      // 놓을 수 있는 카드가 있으면 원정대에 (점수 변화가 생기도록)
      const cardId = sp.game.playableIds[0] || sp.game.hand[0].id;
      p.send({ type: 'play', cardId, target: sp.game.playableIds[0] ? 'expedition' : 'discard' });
      await a.next(); await b.next();
      p.send({ type: 'draw', source: 'deck' });
      sa = await a.next(); sb = await b.next();

      assert.equal(sa.game.over, true);
      assert.equal(sa.match.rounds.length, round);
      roundScores.push([sa.game.scores.me, sb.game.scores.me]);
      assert.deepEqual(sa.match.rounds[round - 1].meBest, sa.game.scores.meBest);

      a.send({ type: 'next' });
      sa = await a.next(); sb = await b.next();
      assert.equal(sa.readyRequested, true);
      assert.equal(sb.oppReady, true);
      b.send({ type: 'next' });
      sa = await a.next(); sb = await b.next();
      if (round === 3) break;
    }
    assert.deepEqual(firstPlayers, ['A', 'B', 'A']); // 라운드마다 선공 교대

    // 3라운드 후 next → 새 경기가 시작됐고 기록이 하나 저장됨
    assert.equal(sa.match.round, 1);
    assert.equal(sa.match.rounds.length, 0);
    assert.equal(sa.game.myTurn, false); // 새 경기는 B가 선공

    const res = await fetch(`http://localhost:${srv.port}/api/history`);
    const data = await res.json();
    assert.equal(data.matches.length, 1);
    const rec = data.matches[0];
    assert.deepEqual(rec.players, ['민수', '지영']);
    assert.deepEqual(rec.rounds.map((r) => r.scores), roundScores);
    const totals = roundScores.reduce((t, [x, y]) => [t[0] + x, t[1] + y], [0, 0]);
    assert.deepEqual(rec.totals, totals);
    assert.equal(data.stats.length, 2);
    assert.equal(data.stats.reduce((s, x) => s + x.games, 0), 2);
  }));

test('방 개수 상한: 새 방은 거부하고 기존 방 입장은 허용', () =>
  withServer({ maxRooms: 1 }, async (srv, mk) => {
    const a = await mk();
    a.send({ type: 'join', room: 'R1', name: 'A', token: 'token-aaaaaaaa' });
    assert.notEqual((await a.next()).type, 'error');
    const b = await mk();
    b.send({ type: 'join', room: 'R2', name: 'B', token: 'token-bbbbbbbb' });
    assert.match((await b.next()).message, /게임이 너무 많습니다/);
    b.send({ type: 'join', solo: true, level: 'easy', name: 'B', token: 'token-bbbbbbbb' });
    assert.match((await b.next()).message, /게임이 너무 많습니다/);
    b.send({ type: 'join', room: 'R1', name: 'B', token: 'token-bbbbbbbb' });
    assert.notEqual((await b.next()).type, 'error');
  }));
