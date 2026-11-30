'use strict';
// HTTP 정적 서빙 + 기록 API + WebSocket 방 관리. 모든 게임 판정은 서버(rules.js)가 한다.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const rules = require('./rules');
const matchLib = require('./match');
const { createHistory } = require('./history');
const ai = require('./ai');
const { BOT_NAMES, SOLO_CODE_RE, nameError, newSoloCode, botStep } = require('./solo');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const DEFAULT_HISTORY_FILE = path.join(__dirname, '..', 'data', 'history.json');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};
const ROOM_TTL_MS = 10 * 60 * 1000; // 두 명 모두 나간 뒤 방 보존 시간
const SOLO_ROOM_TTL_MS = 24 * 60 * 60 * 1000; // 혼자 하기 방은 나중에 이어 하도록 하루 보존 (서버를 끄면 사라짐)
const HEARTBEAT_MS = 30 * 1000;
const MAX_ROOMS = 300; // 공개 서버에서 방을 끝없이 만들어 메모리를 채우지 못하도록 두는 상한
const FULL_MESSAGE = '지금은 서버에 게임이 너무 많습니다. 잠시 후 다시 시도해 주세요.';
const UNDO_GRACE_MS = 500; // 클라이언트 표시 시간 안에 누른 무르기가 네트워크 지연으로 거부되지 않도록 주는 여유

// options.gameOptions: rules.createGame에 넘길 옵션 (테스트에서 deckLimit 등)
// options.botDelayMs: 컴퓨터가 한 동작(내기/뽑기)마다 기다리는 시간 — 사람이 따라볼 수 있도록
// options.undoWindowMs: 카드를 낸 뒤 무를 수 있는 시간 (라운드당 1번, 뽑기 전까지)
// options.maxRooms: 동시에 유지할 방 개수 상한 (넘으면 새 방을 만들지 않는다)
function startServer({ port = 3000, historyFile = DEFAULT_HISTORY_FILE, gameOptions = {}, botDelayMs = 700, undoWindowMs = 3000, maxRooms = MAX_ROOMS } = {}) {
  const history = createHistory(historyFile);
  // code → { seats:[seat|null,seat|null], match, game, ready:Set, nextStartSeat, timer, botSeat, botTimer, undo, undoUsed }
  // undo = { seat, snap(내기 직전 game 복사본), until } | null, undoUsed = [bool, bool] (이번 라운드에 썼는지)
  // seat = { token, name, ws } | 봇이면 { token:null, name, ws:null, bot: level }
  const rooms = new Map();

  function serveApi(req, res) {
    if (req.url.split('?')[0] === '/api/history') {
      const body = JSON.stringify({ stats: history.stats(), matches: history.recent(50) });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(body);
      return true;
    }
    return false;
  }

  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && serveApi(req, res)) return;
    let urlPath;
    try {
      urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
    } catch {
      res.writeHead(400).end('Bad request');
      return;
    }
    const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
    const file = path.resolve(PUBLIC_DIR, rel);
    if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + path.sep)) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404).end('Not found');
        return;
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(data);
    });
  });

  const wss = new WebSocketServer({ server, maxPayload: 2048 });

  const send = (ws, msg) => {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
  };

  function broadcast(code) {
    const room = rooms.get(code);
    if (!room) return;
    room.seats.forEach((seat, p) => sendState(room, code, p));
    scheduleBot(code);
  }

  // 봇 차례면 잠시 뒤 한 동작(내기 또는 뽑기)을 한다. 동작 후 broadcast가 다시 이 함수를 부른다.
  function scheduleBot(code) {
    const room = rooms.get(code);
    if (!room || room.botSeat == null || room.botTimer) return;
    const g = room.game;
    const p = room.botSeat;
    if (!g || g.over || g.turn !== p) return;
    room.botTimer = setTimeout(() => {
      room.botTimer = null;
      if (rooms.get(code) !== room || room.game !== g || g.over || g.turn !== p) return;
      const result = botStep(g, p, room.seats[p].bot, room.match);
      if (!result.ok) console.error(`봇 동작 실패: ${result.error}`);
      afterAction(code);
      broadcast(code);
    }, botDelayMs);
    room.botTimer.unref();
  }

  function sendState(room, code, p) {
    const seat = room.seats[p];
    if (!seat) return;
    const opp = room.seats[1 - p];
    const g = room.game;
    const u = room.undo;
    const undoLeft = u && u.seat === p && g && g.turn === p && g.phase === 'draw' ? Math.max(0, u.until - Date.now()) : 0;
    send(seat.ws, {
      type: 'state',
      room: code,
      seat: p,
      names: { me: seat.name, opp: opp ? opp.name : null },
      solo: room.botSeat != null,
      oppConnected: !!(opp && (opp.bot || (opp.ws && opp.ws.readyState === 1))),
      readyRequested: room.ready.has(p),
      oppReady: room.ready.has(1 - p),
      game: room.game ? rules.viewFor(room.game, p) : null,
      match: room.match ? matchLib.viewMatch(room.match, p) : null,
      // 무르기: leftMs > 0 이면 지금 무를 수 있음. used = 이번 라운드에 이미 씀.
      undo: { leftMs: room.undoUsed[p] ? 0 : undoLeft, used: room.undoUsed[p], windowMs: undoWindowMs },
    });
  }

  // 새 라운드(또는 새 경기의 1라운드) 시작. 무르기 기회도 새로 준다.
  function newRound(room) {
    room.game = rules.createGame({ ...gameOptions, firstPlayer: matchLib.firstPlayer(room.match) });
    room.undo = null;
    room.undoUsed = [false, false];
  }

  function startMatch(room) {
    room.match = matchLib.createMatch(room.nextStartSeat);
    room.nextStartSeat = 1 - room.nextStartSeat; // 다음 경기는 선공 교대
    newRound(room);
  }

  // 라운드가 끝났으면 기록하고, 경기가 끝났으면 대전 기록에 저장
  function afterAction(code) {
    const room = rooms.get(code);
    if (!room.game.over) return;
    if (matchLib.recordRound(room.match, room.game) && matchLib.isOver(room.match)) {
      const record = matchLib.toRecord(room.match, room.seats.map((s) => s.name), code);
      if (room.botSeat != null) record.vsAI = room.seats[room.botSeat].bot;
      history.add(record);
    }
    if (room.botSeat != null) room.ready.add(room.botSeat); // 봇은 언제나 다음 라운드 준비 완료
  }

  function scheduleCleanup(code) {
    const room = rooms.get(code);
    if (!room) return;
    clearTimeout(room.timer);
    const anyone = room.seats.some((s) => s && s.ws && s.ws.readyState === 1);
    if (!anyone) {
      room.timer = setTimeout(() => {
        clearTimeout(room.botTimer);
        rooms.delete(code);
      }, room.botSeat != null ? SOLO_ROOM_TTL_MS : ROOM_TTL_MS);
      room.timer.unref(); // 정리 타이머가 프로세스 종료를 막지 않도록
    }
  }

  // 혼자 하기: 서버가 방 코드를 만들고 1번 좌석에 봇을 앉힌다. 이후 재접속은 일반 join(방 코드+토큰)으로.
  function createSoloRoom(ws, name, token, level) {
    if (!ai.LEVELS.includes(level)) return send(ws, { type: 'error', message: '알 수 없는 난이도입니다.' });
    if (rooms.size >= maxRooms) return send(ws, { type: 'error', message: FULL_MESSAGE });
    const code = newSoloCode((c) => rooms.has(c));
    const room = {
      seats: [{ token, name, ws }, { token: null, name: BOT_NAMES[level], ws: null, bot: level }],
      match: null, game: null, ready: new Set(), nextStartSeat: 0, timer: null, botSeat: 1, botTimer: null,
      undo: null, undoUsed: [false, false],
    };
    rooms.set(code, room);
    ws.roomCode = code;
    ws.seat = 0;
    startMatch(room);
    broadcast(code);
  }

  function handleJoin(ws, msg) {
    const code = String(msg.room || '').toUpperCase();
    const name = String(msg.name || '').trim();
    const token = String(msg.token || '');
    const bad = nameError(name);
    if (bad) return send(ws, { type: 'error', message: bad });
    if (token.length < 8 || token.length > 64) return send(ws, { type: 'error', message: '잘못된 접속 정보입니다.' });
    if (msg.solo) return createSoloRoom(ws, name, token, String(msg.level || 'normal'));

    let room = rooms.get(code);
    // 혼자 하기 방은 서버만 만든다. 서버 재시작 등으로 사라졌으면 빈 대전 방으로 새로 만들지 않는다.
    if (SOLO_CODE_RE.test(code)) {
      if (!room) return send(ws, { type: 'error', message: '혼자 하기 게임이 종료되었습니다. 새로 시작해 주세요.' });
    } else if (!/^[A-Z0-9]{1,12}$/.test(code)) {
      return send(ws, { type: 'error', message: '방 코드는 영문/숫자 1~12자입니다.' });
    }
    if (!room) {
      if (rooms.size >= maxRooms) return send(ws, { type: 'error', message: FULL_MESSAGE });
      room = {
        seats: [null, null], match: null, game: null, ready: new Set(), nextStartSeat: 0, timer: null, botSeat: null, botTimer: null,
        undo: null, undoUsed: [false, false],
      };
      rooms.set(code, room);
    }

    let p = room.seats.findIndex((s) => s && s.token === token);
    if (p < 0) {
      const other = room.seats.find((s) => s);
      if (other && other.name === name) return send(ws, { type: 'error', message: '상대와 다른 이름을 써 주세요. (기록이 이름으로 구분됩니다)' });
      p = room.seats.findIndex((s) => s === null);
      if (p < 0) return send(ws, { type: 'error', message: '방이 가득 찼습니다.' });
      room.seats[p] = { token, name, ws };
    } else {
      const old = room.seats[p].ws;
      if (old && old !== ws) old.close(4000, 'replaced'); // 같은 사용자의 이전 연결 종료
      room.seats[p].ws = ws;
      // 경기 중 이름을 바꾸면 기록이 엉키므로 재접속 시 이름은 유지한다
    }
    clearTimeout(room.timer);
    ws.roomCode = code;
    ws.seat = p;

    if (!room.match && room.seats[0] && room.seats[1]) startMatch(room);
    broadcast(code);
  }

  function handleAction(ws, msg) {
    const room = rooms.get(ws.roomCode);
    if (!room || !room.game) return send(ws, { type: 'error', message: '아직 게임이 시작되지 않았습니다.' });
    const p = ws.seat;
    // 내기 직전 상태를 떠 두었다가 무르기 때 되돌린다 (게임 객체는 JSON 그대로 복사 가능)
    const snap = msg.type === 'play' ? JSON.parse(JSON.stringify(room.game)) : null;
    const result =
      msg.type === 'play'
        ? rules.playCard(room.game, p, String(msg.cardId), msg.target)
        : rules.drawCard(room.game, p, String(msg.source));
    if (!result.ok) return send(ws, { type: 'error', message: result.error });
    // 뽑으면 새 카드가 공개되므로 무르기 기회는 사라진다
    room.undo = msg.type === 'play' && !room.undoUsed[p] ? { seat: p, snap, until: Date.now() + undoWindowMs } : null;
    afterAction(ws.roomCode);
    broadcast(ws.roomCode);
  }

  // 무르기: 방금 낸 카드를 손으로 되돌린다. 라운드당 1번, 낸 뒤 undoWindowMs 안, 뽑기 전에만.
  function handleUndo(ws) {
    const room = rooms.get(ws.roomCode);
    const p = ws.seat;
    const u = room && room.undo;
    const g = room && room.game;
    const fail = (message) => send(ws, { type: 'error', message });
    if (!room || !g) return fail('아직 게임이 시작되지 않았습니다.');
    if (room.undoUsed[p]) return fail('무르기는 라운드당 한 번만 쓸 수 있습니다.');
    if (!u || u.seat !== p || g.turn !== p || g.phase !== 'draw') return fail('무를 수 있는 수가 없습니다.');
    if (Date.now() > u.until + UNDO_GRACE_MS) {
      room.undo = null;
      fail(`무르기 시간(${Math.round(undoWindowMs / 1000)}초)이 지났습니다.`);
      return broadcast(ws.roomCode); // 버튼이 남아 있었다면 감추도록 state 갱신
    }
    room.game = u.snap;
    room.undo = null;
    room.undoUsed[p] = true;
    const opp = room.seats[1 - p];
    if (opp && opp.ws) send(opp.ws, { type: 'notice', message: `${room.seats[p].name} 님이 방금 낸 카드를 물렀습니다.` });
    broadcast(ws.roomCode);
  }

  // 라운드 종료 후 두 사람 모두 '다음'을 누르면 다음 라운드(또는 새 경기)
  function handleNext(ws) {
    const room = rooms.get(ws.roomCode);
    if (!room || !room.game || !room.game.over) return;
    room.ready.add(ws.seat);
    if (room.ready.size === 2) {
      room.ready.clear();
      if (matchLib.isOver(room.match)) {
        startMatch(room);
      } else {
        matchLib.nextRound(room.match);
        newRound(room);
      }
    }
    broadcast(ws.roomCode);
  }

  // 하트비트: 모바일에서 화면 잠금 등으로 응답 없는 연결을 정리해 '연결 끊김' 표시가 늦지 않게 한다
  const heartbeat = setInterval(() => {
    wss.clients.forEach((c) => {
      if (c.isAlive === false) return c.terminate();
      c.isAlive = false;
      c.ping();
    });
  }, HEARTBEAT_MS);
  heartbeat.unref();

  wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.on('pong', () => (ws.isAlive = true));
    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;
      if (msg.type === 'join') handleJoin(ws, msg);
      else if (!ws.roomCode) send(ws, { type: 'error', message: '먼저 방에 입장하세요.' });
      else if (msg.type === 'play' || msg.type === 'draw') handleAction(ws, msg);
      else if (msg.type === 'next') handleNext(ws);
      else if (msg.type === 'undo') handleUndo(ws);
      else if (msg.type === 'sync') {
        const room = rooms.get(ws.roomCode);
        if (room && room.seats[ws.seat] && room.seats[ws.seat].ws === ws) sendState(room, ws.roomCode, ws.seat);
      }
    });
    ws.on('close', () => {
      const code = ws.roomCode;
      if (!code) return;
      const room = rooms.get(code);
      if (!room) return;
      const seat = room.seats[ws.seat];
      if (seat && seat.ws === ws) {
        seat.ws = null;
        broadcast(code);
        scheduleCleanup(code);
      }
    });
  });

  wss.on('error', () => {}); // listen 실패는 http 서버 쪽에서 reject로 처리한다 (중복 미처리 오류 방지)

  return new Promise((resolve, reject) => {
    server.once('error', (err) => {
      clearInterval(heartbeat);
      reject(err);
    });
    server.listen(port, () => {
      resolve({
        port: server.address().port,
        history,
        close: () => {
          clearInterval(heartbeat);
          for (const r of rooms.values()) {
            clearTimeout(r.timer);
            clearTimeout(r.botTimer);
          }
          wss.clients.forEach((c) => c.terminate());
          return new Promise((r) => server.close(r));
        },
      });
    });
  });
}

// 같은 네트워크의 휴대폰이 접속할 주소 후보 (사설 IPv4, 링크 로컬 169.254.x 제외)
function lanAddresses(port) {
  const out = [];
  for (const [name, list] of Object.entries(require('os').networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) out.push(`http://${a.address}:${port}  (${name})`);
    }
  }
  return out;
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const historyFile = process.env.HISTORY_FILE || DEFAULT_HISTORY_FILE;
  startServer({ port, historyFile })
    .then((s) => {
      console.log(`프론티어 식스 서버 실행 중 (기록 ${s.history.count()}건)`);
      console.log(`  이 PC:   http://localhost:${s.port}`);
      const lan = lanAddresses(s.port);
      if (lan.length) {
        console.log('  휴대폰:  같은 와이파이에서 아래 주소 중 하나 (보통 Wi-Fi 쪽)');
        lan.forEach((u) => console.log(`           ${u}`));
      }
    })
    .catch((err) => {
      if (err.code === 'EADDRINUSE') {
        console.error(`포트 ${port}이(가) 이미 사용 중입니다. 이전 서버가 아직 떠 있을 수 있습니다.`);
        console.error('  확인: Get-NetTCPConnection -LocalPort ' + port + ' -State Listen  (PowerShell)');
        console.error('  또는 다른 포트로 실행: $env:PORT=3001; npm start');
      } else {
        console.error(`서버 시작 실패: ${err.message}`);
      }
      process.exit(1);
    });
}

module.exports = { startServer };
