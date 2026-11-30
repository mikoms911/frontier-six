'use strict';
// 브라우저 전용(서버 없는) 혼자 하기 빌드 → dist/
// dist 폴더 내용을 GitHub Pages 같은 정적 호스팅에 올리면 휴대폰에서 앱처럼 설치해 오프라인으로 플레이할 수 있다.
//
// - engine.js : server/의 규칙·경기·AI·통계·혼자 하기 모듈 + offline/local-socket.js 를 그대로 묶은 것
//               (규칙을 클라이언트용으로 따로 베끼지 않는다)
// - app.js, style.css : public/ 그대로. app.js는 window.LCEngine이 있으면 오프라인 모드로 동작한다.
// - manifest.webmanifest, icon-*.png, sw.js : 홈 화면 설치 + 오프라인 캐시
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
// 묶을 모듈. require('./이름')은 파일 이름(확장자 제외)으로 찾는다.
const MODULES = [
  'server/rules.js',
  'server/match.js',
  'server/ai.js',
  'server/stats.js',
  'server/solo.js',
  'offline/local-socket.js',
];
const ENTRY = 'local-socket';

function bundleEngine() {
  const defs = MODULES.map((rel) => {
    const name = path.basename(rel, '.js');
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    return `defs[${JSON.stringify(name)}] = function (module, exports, require) {\n${src}\n};`;
  });
  return `// 자동 생성 파일 (scripts/build-offline.js). 직접 고치지 말 것.
(function () {
  'use strict';
  var defs = {};
  var cache = {};
  function req(spec) {
    var name = spec.replace(/^.*\\//, '').replace(/\\.js$/, '');
    if (cache[name]) return cache[name].exports;
    if (!defs[name]) throw new Error('engine: 모듈 없음 ' + spec);
    var module = { exports: {} };
    cache[name] = module;
    defs[name](module, module.exports, req);
    return module.exports;
  }
${defs.join('\n')}
  window.LCEngine = req(${JSON.stringify(ENTRY)});
})();
`;
}

function transformHtml(html) {
  const replaceOnce = (s, from, to) => {
    if (!s.includes(from)) throw new Error(`index.html에서 "${from}"을 찾지 못했습니다`);
    return s.replace(from, to);
  };
  html = replaceOnce(html, '</head>',
    '  <link rel="manifest" href="manifest.webmanifest">\n' +
    '  <link rel="icon" href="icon-192.png">\n' +
    '  <link rel="apple-touch-icon" href="icon-192.png">\n' +
    '</head>');
  html = replaceOnce(html, '<script src="app.js"></script>',
    '<script src="engine.js"></script>\n' +
    '  <script src="app.js"></script>\n' +
    '  <script>\n' +
    "    if ('serviceWorker' in navigator) {\n" +
    "      window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js').catch(function () {}); });\n" +
    '    }\n' +
    '  </script>');
  return html;
}

// ---------- 아이콘 (외부 도구 없이 PNG 직접 생성) ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const ICON_BG = hex('#10131c');
const ICON_COLORS = ['#e8b923', '#e9e6df', '#3f7fd9', '#3c9a5a', '#d44a45', '#8a52c7'].map(hex);

// 어두운 우주 바탕에 6색 항로 막대가 오른쪽으로 갈수록 높아지는 그림.
// 그림은 가운데 60% 안에만 있어 maskable(안드로이드 원형·둥근 사각형 잘림)로도 쓸 수 있다.
function iconPixel(x, y, size) {
  const u = x / size;
  const v = y / size;
  const left = 0.2;
  const slot = 0.6 / ICON_COLORS.length;
  const i = Math.floor((u - left) / slot);
  if (i >= 0 && i < ICON_COLORS.length) {
    const inBar = (u - left - i * slot) / slot;
    const top = 0.6 - i * 0.065;
    if (inBar > 0.14 && inBar < 0.86 && v > top && v < 0.8) return ICON_COLORS[i];
  }
  return ICON_BG;
}

function iconPng(size) {
  const raw = Buffer.alloc(size * (size * 3 + 1));
  let o = 0;
  for (let y = 0; y < size; y++) {
    raw[o++] = 0; // 필터 없음
    for (let x = 0; x < size; x++) {
      const [r, g, b] = iconPixel(x, y, size);
      raw[o++] = r;
      raw[o++] = g;
      raw[o++] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // 비트 깊이
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const MANIFEST = {
  name: '프론티어 식스',
  short_name: '프론티어 식스',
  description: '여섯 성계로 항로를 넓히는 우주 개척 카드게임 (컴퓨터와 1:1, 3라운드 합산, 오프라인)',
  lang: 'ko',
  start_url: './',
  scope: './',
  display: 'standalone',
  background_color: '#10131c',
  theme_color: '#0b0d14',
  icons: [
    { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
    { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
    { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ],
};

// 캐시 우선 서비스 워커. 파일이 바뀌면 CACHE 이름(내용 해시)이 바뀌어 새 버전이 설치되고 옛 캐시는 지운다.
function serviceWorker(version, files) {
  return `// 자동 생성 파일 (scripts/build-offline.js). 직접 고치지 말 것.
'use strict';
const CACHE = 'frontier-six-${version}';
const FILES = ${JSON.stringify(['./', ...files])};

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('frontier-six-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function respond(req) {
  const hit = await caches.match(req, { ignoreSearch: true });
  if (hit) return hit;
  if (req.mode === 'navigate') {
    const page = await caches.match('./index.html');
    if (page) return page;
  }
  return fetch(req);
}

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(respond(e.request));
});
`;
}

function buildOffline(outDir = path.join(ROOT, 'dist')) {
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const files = {
    'index.html': transformHtml(fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8')),
    'app.js': fs.readFileSync(path.join(ROOT, 'public/app.js')),
    'style.css': fs.readFileSync(path.join(ROOT, 'public/style.css')),
    'engine.js': bundleEngine(),
    'manifest.webmanifest': JSON.stringify(MANIFEST, null, 2),
    'icon-192.png': iconPng(192),
    'icon-512.png': iconPng(512),
  };
  const hash = crypto.createHash('sha256');
  for (const [name, content] of Object.entries(files)) {
    hash.update(name).update(content);
    fs.writeFileSync(path.join(outDir, name), content);
  }
  const version = hash.digest('hex').slice(0, 10);
  fs.writeFileSync(path.join(outDir, 'sw.js'), serviceWorker(version, Object.keys(files)));
  return { outDir, version, files: [...Object.keys(files), 'sw.js'] };
}

if (require.main === module) {
  const out = process.argv[2] ? path.resolve(process.argv[2]) : undefined;
  const r = buildOffline(out);
  console.log(`오프라인 빌드 완료: ${r.outDir} (버전 ${r.version})`);
  console.log(`  ${r.files.join(', ')}`);
  console.log('  이 폴더 안의 파일들을 정적 호스팅(GitHub Pages 등)에 그대로 올리면 됩니다.');
}

module.exports = { buildOffline };
