// 盛惠桌面版 · 本地静态服务
// 和网页版 serve.py 同源：http://127.0.0.1:<port>/ 提供同一份应用文件。
// 额外向页面注入 <base> 和桌面桥接脚本（仅在桌面外壳里注入，不改原文件）。
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const edgeTts = require('./edge-tts.js');

/* ---------------- 检索代理（与网页版 serve.py 同一套抓取逻辑） ---------------- */
const SEARCH_TTL = 5 * 60 * 1000;
const SEARCH_TIMEOUT = 9000;
const SEARCH_CACHE = new Map();
const SEARCH_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36';

const ENTITY_MAP = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(text) {
  return String(text || '').replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (whole, code) => {
    const key = String(code).toLowerCase();
    if (key.startsWith('#')) {
      const num = key.startsWith('#x') ? parseInt(key.slice(2), 16) : parseInt(key.slice(1), 10);
      return Number.isFinite(num) && num > 0 && num < 0x110000 ? String.fromCodePoint(num) : whole;
    }
    return Object.prototype.hasOwnProperty.call(ENTITY_MAP, key) ? ENTITY_MAP[key] : whole;
  });
}

const stripTags = (raw) => decodeEntities(String(raw || '').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();

/**
 * 服务端代理必应搜索，绕开浏览器跨域；结果在内存里缓存 5 分钟。
 * 失败时抛错，由调用方转成空结果，让前端落到维基 / 本地兜底。
 */
async function searchWeb(query, timeout = SEARCH_TIMEOUT) {
  const q = String(query || '').trim().slice(0, 80);
  if (!q) return { items: [], source: 'empty' };

  const cached = SEARCH_CACHE.get(q);
  if (cached && Date.now() - cached.at < SEARCH_TTL) return cached.payload;

  const url = `https://cn.bing.com/search?q=${encodeURIComponent(q)}&setlang=zh-CN&cc=CN`;
  const res = await fetch(url, {
    headers: {
      'User-Agent': SEARCH_UA,
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6',
    },
    signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok) throw new Error(`bing ${res.status}`);
  const page = await res.text();

  const items = [];
  const blocks = page.match(/<li class="b_algo"[\s\S]*?<\/li>/g) || [];
  for (const block of blocks.slice(0, 3)) {
    const titleMatch = block.match(/<h2[^>]*>([\s\S]*?)<\/h2>/);
    const title = titleMatch ? stripTags(titleMatch[1]) : '';
    if (!title) continue;
    const snippetMatch = block.match(/<p[^>]*>([\s\S]*?)<\/p>/);
    const snippet = snippetMatch ? stripTags(snippetMatch[1]) : '';
    const linkMatch = block.match(/<h2[^>]*>\s*<a[^>]+href="([^"]+)"/);
    items.push({
      title,
      snippet: snippet.slice(0, 180) || '必应没有返回摘要。',
      url: linkMatch ? linkMatch[1] : '',
    });
  }

  const payload = { items, source: 'cn.bing.com', query: q };
  SEARCH_CACHE.set(q, { at: Date.now(), payload });
  return payload;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.tflite': 'application/octet-stream',
  '.data': 'application/octet-stream',
  '.binarypb': 'application/octet-stream',
  '.bin': 'application/octet-stream',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
};

const DESKTOP_BRIDGE = [
  '(function(){',
  '  window.__shenghuiDesktop = true;',
  '  var bridge = window.shenghuiDesktop;',
  '  if (!bridge || typeof bridge.onCommand !== "function") return;',
  '  bridge.onCommand(function(payload){',
  '    try {',
  '      var api = window.__axuan;',
  '      if (!api) return;',
  '      if (payload === "voice") { if (api.voice && api.voice.toggle) api.voice.toggle(); }',
  '      else if (payload === "mute" && api.hud && api.hud.setMuted) api.hud.setMuted(true);',
  '    } catch (e) { /* 忽略 */ }',
  '  });',
  '})();',
].join('\n');

function injectDesktop(html) {
  const base = '<base href="/">';
  const bridge = '<script src="/__shenghui-desktop/bridge.js"></script>';
  let out = html;
  if (!out.includes('<base ')) {
    out = out.replace(/<head(\s[^>]*)?>/i, (m) => m + base);
  }
  if (!out.includes('__shenghui-desktop/bridge.js')) {
    if (/<head(\s[^>]*)?>/i.test(out)) {
      out = out.replace(/<head(\s[^>]*)?>/i, (m) => m + bridge);
    } else {
      out = bridge + out;
    }
  }
  return out;
}

function safeJoin(root, rel) {
  const decoded = decodeURIComponent(rel.split('?')[0].split('#')[0]);
  const clean = decoded.replace(/^\/+/, '').replace(/\\/g, '/');
  const resolved = path.resolve(root, clean);
  const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep;
  if (resolved !== root && !resolved.startsWith(rootWithSep)) return null;
  return resolved;
}

/* ---------------- 声线合成代理（同源 /api/tts） ---------------- */
const TTS_BODY_LIMIT = 32 * 1024;

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function readJsonBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        tooLarge = true;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) {
        reject(httpError(413, 'payload too large'));
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(httpError(400, 'invalid json'));
      }
    });
    req.on('error', reject);
  });
}

function methodNotAllowed(res, allow) {
  res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: allow });
  res.end('Method Not Allowed');
}

/** GET/HEAD /api/tts/health、POST /api/tts/synthesize；其余路径返回 404。 */
function handleTts(req, res, method, url) {
  if (url.pathname === '/api/tts/health') {
    if (method !== 'GET' && method !== 'HEAD') {
      methodNotAllowed(res, 'GET, HEAD');
      return;
    }
    const payload = { status: 'healthy' };
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      'Content-Length': body.length,
    });
    res.end(method === 'HEAD' ? undefined : body);
    return;
  }

  if (url.pathname === '/api/tts/synthesize') {
    if (method !== 'POST') {
      methodNotAllowed(res, 'POST');
      return;
    }
    const controller = new AbortController();
    const onClose = () => controller.abort();
    res.on('close', onClose);
    readJsonBody(req, TTS_BODY_LIMIT)
      .then((body) => {
        if (typeof body.text !== 'string' || !body.text.trim()) throw httpError(400, 'text is required');
        if (body.text.length > 2000) throw httpError(413, 'text too long');
        return edgeTts.synthesize(body.text, String(body.voice || 'elite'), { signal: controller.signal });
      })
      .then((audio) => {
        if (res.writableEnded) return;
        res.writeHead(200, {
          'Content-Type': 'audio/mpeg',
          'Content-Length': audio.length,
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': '*',
        });
        res.end(audio);
      })
      .catch((err) => {
        if (res.writableEnded || res.destroyed) return;
        const status = err && Number.isInteger(err.statusCode) ? err.statusCode : 502;
        const message = String(err && err.message ? err.message : err);
        if (status >= 500) print('tts error:', message);
        const body = Buffer.from(JSON.stringify({ error: message }), 'utf8');
        res.writeHead(status, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Length': body.length,
        });
        res.end(body);
      })
      .finally(() => res.removeListener('close', onClose));
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not Found');
}

// 主进程日志：只在终端输出，不写界面。
function print(...args) {
  try {
    // eslint-disable-next-line no-console
    console.log('[shenghui]', ...args);
  } catch {
    /* ignore */
  }
}

/**
 * @param {object} opts
 * @param {string} opts.root 静态文件根目录（应用 dist 或开发目录）
 * @param {number} [opts.port] 指定端口；0 = 由系统分配
 * @param {string} [opts.host] 默认 127.0.0.1
 * @returns {Promise<{server: import('node:http').Server, url: string, port: number}>}
 */
function startStaticServer(opts) {
  const root = path.resolve(opts.root);
  const host = opts.host || '127.0.0.1';
  const port = Number.isInteger(opts.port) ? opts.port : 0;

  const server = http.createServer((req, res) => {
    const method = req.method || 'GET';

    let requestUrl = null;
    try {
      requestUrl = new URL(String(req.url || '/'), 'http://127.0.0.1');
    } catch {
      requestUrl = null;
    }

    // 声线合成代理：唯一允许 POST 的路径，其余非 GET/HEAD 仍然 405
    if (requestUrl && requestUrl.pathname.indexOf('/api/tts/') === 0) {
      handleTts(req, res, method, requestUrl);
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' });
      res.end('Method Not Allowed');
      return;
    }

    // 检索代理：结构与网页版 serve.py 一致，前端 hud.js 不用区分环境
    const searchUrl = requestUrl;
    if (searchUrl && searchUrl.pathname === '/api/search') {
      const keyword = searchUrl.searchParams.get('q') || '';
      searchWeb(keyword)
        .catch((err) => ({ items: [], error: String(err && err.message ? err.message : err), source: 'offline' }))
        .then((payload) => {
          const body = Buffer.from(JSON.stringify(payload), 'utf8');
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': '*',
            'Content-Length': body.length,
          });
          res.end(method === 'HEAD' ? undefined : body);
        });
      return;
    }

    let rel;
    try {
      rel = decodeURIComponent(String(req.url || '/').split('?')[0].split('#')[0]);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }

    if (rel === '/__shenghui-desktop/bridge.js') {
      const body = Buffer.from(DESKTOP_BRIDGE, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Length': body.length,
      });
      res.end(method === 'HEAD' ? undefined : body);
      return;
    }

    let filePath;
    try {
      filePath = safeJoin(root, rel);
    } catch {
      filePath = null;
    }
    if (!filePath) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    let stat = null;
    try {
      stat = fs.statSync(filePath);
    } catch {
      stat = null;
    }
    if (stat && stat.isDirectory()) {
      filePath = path.join(filePath, 'index.html');
      try {
        stat = fs.statSync(filePath);
      } catch {
        stat = null;
      }
    }
    if (!stat || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const type = MIME[ext] || 'application/octet-stream';
    const headers = {
      'Content-Type': type,
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      'Accept-Ranges': 'bytes',
    };

    if (ext === '.html' || ext === '.htm') {
      try {
        let html = fs.readFileSync(filePath, 'utf8');
        html = injectDesktop(html);
        const buf = Buffer.from(html, 'utf8');
        headers['Content-Length'] = buf.length;
        res.writeHead(200, headers);
        res.end(method === 'HEAD' ? undefined : buf);
      } catch {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Internal Server Error');
      }
      return;
    }

    // 音视频/二进制文件用流式返回，支持 Range（长时间播放更稳）
    const range = req.headers.range;
    if (range && typeof range === 'string') {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (m) {
        let start = m[1] === '' ? null : Number(m[1]);
        let end = m[2] === '' ? null : Number(m[2]);
        if (start === null && end === null) {
          res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
          res.end();
          return;
        }
        if (start === null) {
          start = Math.max(0, stat.size - end);
          end = stat.size - 1;
        }
        end = end === null ? stat.size - 1 : Math.min(end, stat.size - 1);
        if (start > end || start >= stat.size) {
          res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
          res.end();
          return;
        }
        headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
        headers['Content-Length'] = end - start + 1;
        res.writeHead(206, headers);
        if (method === 'HEAD') {
          res.end();
          return;
        }
        fs.createReadStream(filePath, { start, end }).pipe(res);
        return;
      }
    }

    headers['Content-Length'] = stat.size;
    res.writeHead(200, headers);
    if (method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(filePath).pipe(res);
  });

  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      const address = server.address();
      const actualPort = address && typeof address === 'object' ? address.port : port;
      resolve({ server, port: actualPort, url: `http://${host}:${actualPort}/` });
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

module.exports = { startStaticServer, MIME, searchWeb };
