// 盛惠桌面版 · 本地静态服务
// 和网页版 serve.py 同源：http://127.0.0.1:<port>/ 提供同一份应用文件。
// 额外向页面注入 <base> 和桌面桥接脚本（仅在桌面外壳里注入，不改原文件）。
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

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
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' });
      res.end('Method Not Allowed');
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

module.exports = { startStaticServer, MIME };
