// 云端声线合成：走微软 Edge「大声朗读」readaloud 接口（非官方公开 API）。
// 浏览器直连会被 403 拒绝（校验 Origin / User-Agent / Sec-MS-GEC），所以必须由主进程发起。
// 零第三方依赖：用 Node 22+ 自带的全局 WebSocket（Electron 45 内置 Node 24 已满足）。
'use strict';

const crypto = require('node:crypto');

const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
// 2026-10 起该接口要求 Sec-MS-GEC v2 令牌；版本号需要锁在较新的 Edge/Chromium 上。
// 参考实现：rany2/edge-tts 7.x（CHROMIUM_FULL_VERSION = 143.0.3650.75）。
const CHROMIUM_FULL_VERSION = '143.0.3650.75';
const SEC_MS_GEC_VERSION = `2-${CHROMIUM_FULL_VERSION}`;
const EDGE_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
  + ' (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0';
const WSS_ENDPOINT = 'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1';
const VOICES_ENDPOINT = 'https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/voices/list';
const OUTPUT_FORMAT = 'audio-24khz-48kbitrate-mono-mp3';
const SYNTH_TIMEOUT = 12000;
const MAX_TEXT = 2000;

// 三套主声线 + 两套备选，和前端 VOICE_PROFILES 的 id 一一对应。
// 微软没有 zh-CN-YunyeNeural（实测服务端返回 Unsupported voice），
// 「英式电影原声」改用最接近的低沉男声 zh-CN-YunyangNeural，并把音高压低、语速放慢。
const VOICE_MAP = {
  elite: { voice: 'zh-CN-YunjianNeural', pitch: '+8%', rate: '+2%', label: '精英男声 · 云健' },
  cinema: { voice: 'zh-CN-YunyangNeural', pitch: '-36%', rate: '-14%', label: '英式电影原声 · 云扬（替代云野）' },
  friday: { voice: 'zh-CN-XiaoxiaoNeural', pitch: '+4%', rate: '+8%', label: '星期五女声 · 晓晓' },
  sweet: { voice: 'zh-CN-XiaoyiNeural', pitch: '+9%', rate: '-6%', label: '温柔女声 · 小艺' },
  youth: { voice: 'zh-CN-YunxiNeural', pitch: '+3%', rate: '+10%', label: '少年感男声 · 云希' },
};

/* ---------------- Sec-MS-GEC v2 令牌 ---------------- */
// 算法与 rany2/edge-tts 的 drm.py 一致：先做一份改过常量的 SHA-256，
// 再把摘要喂给一段 64 位混淆运算，拼成 "<16 hex>-<64 hex>"。
const _SHA256_INITIAL = [0x6A09E667, 0xBB67AE85, 0x3C6EF372, 0xA54FF53A, 0x510E527F, 0x9B05688C, 0x1F83D9AB, 0x5BE0CD19];
const _SHA256_STATE = [0xFD9FBEA2, 0x91243CE7, 0xBE499094, 0xCD2E1E0A, 0x6C006F49, 0x04BD35AB, 0xFEB0A7E4, 0x03EFFBD2];
const _SHA256_SCHEDULE = [
  0xEB24BF9E, 0x1558691F, 0xA0C09EE2, 0x0CFA32BA, 0xA622EE8C, 0xD1DD9491, 0xC0DD25A0,
  0xF9E70AB6, 0xF0C31573, 0x7058CE4E, 0x7188E606, 0x00E5AB33, 0xD258B060, 0x72766564,
];
const _SHA256_ROUND = [
  0x428A2F98, 0x71374491, 0xB5C0FBCF, 0xE9B5DBA5, 0x3956C25B, 0x59F111F1, 0x923F82A4, 0xAB1C5ED5,
  0xD807AA98, 0x12835B01, 0x243185BE, 0x550C7DC3, 0x72BE5D74, 0x80DEB1FE, 0x9BDC06A7, 0xC19BF174,
  0xE49B69C1, 0xEFBE4786, 0x0FC19DC6, 0x240CA1CC, 0x2DE92C6F, 0x4A7484AA, 0x5CB0A9DC, 0x76F988DA,
  0x983E5152, 0xA831C66D, 0xB00327C8, 0xBF597FC7, 0xC6E00BF3, 0xD5A79147, 0x06CA6351, 0x14292967,
  0x27B70A85, 0x2E1B2138, 0x4D2C6DFC, 0x53380D13, 0x650A7354, 0x766A0ABB, 0x81C2C92E, 0x92722C85,
  0xA2BFE8A1, 0xA81A664B, 0xC24B8B70, 0xC76C51A3, 0xD192E819, 0xD6990624, 0xF40E3585, 0x106AA070,
  0x19A4C116, 0x1E376C08, 0x2748774C, 0x34B0BCB5, 0x391C0CB3, 0x4ED8AA4A, 0x5B9CCA4F, 0x682E6FF3,
  0x748F82EE, 0x78A5636F, 0x84C87814, 0x8CC70208, 0x90BEFFFA, 0xA4506CEB, 0xBEF9A3F7, 0xC67178F2,
];
const _SHA256_ADJUSTMENT = 0xC9DC06A7;
const _SHA256_BLOCK = _SHA256_ROUND.slice(0, 14).concat([_SHA256_ADJUSTMENT], _SHA256_ROUND.slice(15));
const _SIGMA0_ADJUSTMENT = 0x059C0B80;
const _SIGMA1_ADJUSTMENT = 0x000B92C0;
const _CS64_COEFFICIENTS = [
  [0xE82E91B1, 0xB32700D0], [0x44DE24C6, 0x88DFF51D], [0x3BEB65BC, 0x29514038], [0xC89C5933, 0xB328CBDF],
  [0x8D1EC211, 0xD405B4D5], [0x314EF5D5, 0x26E55F3C], [0xE92491B1, 0x607801C6], [0xF0A5B9D5, 0x82B2C1FB],
  [0x06064CF3, 0xFA51A3DA], [0xDA79FA60, 0x207CC464], [0xBED20560, 0x3C3C74F3], [0x89F9C9F8, 0xD2D14B61],
  [0x35FA38C6, 0xBB04A2C1], [0xCB49E3C6, 0xC5626167],
];
const _CS64_FACTOR = 0x82893933;
const _CS64_ADJUSTMENT0 = 0xF2F90B1A;
const _CS64_ADJUSTMENT1 = 0x0B1A0000;
const WIN_EPOCH = 11644473600;

const rol16 = (v) => ((v << 16) | (v >>> 16)) >>> 0;
const rotr = (v, n) => ((v >>> n) | (v << (32 - n))) >>> 0;
const shaSigma0 = (v) => ((v >>> 7) ^ (v << 25) ^ (v >>> 18) ^ (v << 14) ^ (v >>> 3)) >>> 0;
const shaSigma1 = (v) => ((v >>> 17) ^ (v << 15) ^ (v >>> 19) ^ (v << 13) ^ (v >>> 10)) >>> 0;

function expandSchedule(words, from) {
  for (let i = from; i < 64; i++) {
    words[i] = (shaSigma1(words[i - 2]) + words[i - 7] + shaSigma0(words[i - 15]) + words[i - 16]) >>> 0;
  }
}

function sha256Rounds(state, words, firstRound) {
  let [a, b, c, d, e, f, g, h] = state;
  const K = firstRound === 14 ? _SHA256_BLOCK : _SHA256_ROUND;
  for (let i = firstRound; i < 64; i++) {
    const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25))
      + ((e & f) ^ (~e & g)) + K[i] + words[i]) >>> 0;
    const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22))
      + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
    h = g; g = f; f = e; e = (d + t1) >>> 0;
    d = c; c = b; b = a; a = (t1 + t2) >>> 0;
  }
  return [a, b, c, d, e, f, g, h];
}

function sha256Init(seed) {
  const words = new Array(64).fill(0);
  words[14] = seed.readUIntBE(0, 3);
  words[15] = seed.readUIntBE(3, 4);
  for (let i = 16; i < 30; i++) {
    let value = _SHA256_SCHEDULE[i - 16];
    if (i - 2 >= 14) {
      const s1 = shaSigma1(words[i - 2]);
      value = (value + (i === 16 ? (s1 ^ _SIGMA1_ADJUSTMENT) : s1)) >>> 0;
    }
    if (i - 7 >= 14) value = (value + words[i - 7]) >>> 0;
    if (i - 15 >= 14) {
      const s0 = shaSigma0(words[i - 15]);
      value = (value + (i === 29 ? (s0 ^ _SIGMA0_ADJUSTMENT) : s0)) >>> 0;
    }
    words[i] = value >>> 0;
  }
  words[30] = (shaSigma1(words[28]) + words[23] + shaSigma0(words[15]) + words[14]
    + _SHA256_ADJUSTMENT - _SHA256_ROUND[14]) >>> 0;
  expandSchedule(words, 31);
  const working = sha256Rounds(_SHA256_STATE, words, 14);
  return working.map((v, i) => (v + _SHA256_INITIAL[i]) >>> 0);
}

function sha256Digest(data) {
  if (data.length < 7) throw new Error('token salt too short');
  const length = 57 + data.length;
  const zeros = Buffer.alloc(((55 - (length % 64)) % 64 + 64) % 64);
  const lenBuf = Buffer.alloc(8);
  lenBuf.writeBigUInt64BE(BigInt(length * 8));
  const padded = Buffer.concat([data.subarray(7), Buffer.from([0x80]), zeros, lenBuf]);
  let state = sha256Init(data.subarray(0, 7));
  for (let off = 0; off < padded.length; off += 64) {
    const words = new Array(64).fill(0);
    for (let i = 0; i < 16; i++) words[i] = padded.readUInt32BE(off + i * 4);
    expandSchedule(words, 16);
    const working = sha256Rounds(state, words, 0);
    state = working.map((v, i) => (v + state[i]) >>> 0);
  }
  const out = Buffer.alloc(32);
  state.forEach((v, i) => out.writeUInt32BE(v, i * 4));
  return out;
}

function cs64Digest(data, digest) {
  const keyA = (digest.readUInt32LE(0) | 1) >>> 0;
  const keyB = (digest.readUInt32LE(4) | 1) >>> 0;
  const factors = [Math.imul(keyA, _CS64_FACTOR) >>> 0, Math.imul(keyB, _CS64_FACTOR) >>> 0];
  const terms = [];
  const offsets = [];
  _CS64_COEFFICIENTS.forEach(([coef, off], i) => {
    terms.push(Math.imul(coef, factors[i % 2]) >>> 0);
    offsets.push(off >>> 0);
  });
  const raw = Buffer.concat([Buffer.from([0]), data]);
  const padded = Buffer.concat([raw, Buffer.alloc((4 - (raw.length % 4)) % 4)]);
  const words = [];
  for (let i = 0; i < padded.length; i += 4) words.push(padded.readUInt32LE(i));
  if (words.length % 2) words.push(0);
  for (let i = 0; i < words.length; i++) {
    let term = Math.imul(words[i], i % 2 === 0 ? keyA : keyB) >>> 0;
    let offset = Math.imul(rol16(words[i]), i % 2 === 0 ? 0xEF0569FB : 0xC31713DB) >>> 0;
    if (i === 0) {
      term = (term + Math.imul(_CS64_ADJUSTMENT0, factors[0])) >>> 0;
      offset = (offset + _CS64_ADJUSTMENT1) >>> 0;
    }
    terms.push(term);
    offsets.push(offset);
  }
  let swapAcc = 0;
  let swapLast = 0;
  let state = 0;
  let acc = 0;
  for (let i = 0; i < terms.length; i += 2) {
    const x = terms[i];
    const y = terms[i + 1];
    let t = rol16((offsets[i] + x) >>> 0);
    let q = Math.imul(t, 0x76F50F34) >>> 0;
    swapAcc = (swapAcc + ((Math.imul(rol16(q), 0xC3EFEA97) + q) >>> 0)) >>> 0;
    t = rol16((offsets[i + 1] + y) >>> 0);
    q = Math.imul(t, 0x1881CE3C) >>> 0;
    swapLast = (Math.imul(rol16(q), 0x35BD1EC9) + q) >>> 0;
    swapAcc = (swapAcc + swapLast) >>> 0;

    state = (Math.imul(state, keyA) + x) >>> 0;
    state = Math.imul(rol16(state), 0xCF98B111) >>> 0;
    state = Math.imul(rol16(state), 0x87085B9F) >>> 0;
    state = Math.imul(rol16(state), 0x12CEB96D) >>> 0;
    state = Math.imul(rol16(state), 0x257E1D83) >>> 0;
    acc = (acc + state) >>> 0;

    t = (Math.imul(state, keyB) + y) >>> 0;
    t = Math.imul(rol16(t), 0xA27416F5) >>> 0;
    t = Math.imul(rol16(t), 0xD38396FF) >>> 0;
    state = Math.imul(rol16(Math.imul(rol16(t), 0x7C932B89) >>> 0), 0xBFA49F69) >>> 0;
    acc = (acc + state) >>> 0;
  }
  const pair = Buffer.alloc(8);
  pair.writeUInt32LE((swapLast ^ state) >>> 0, 0);
  pair.writeUInt32LE((swapAcc ^ acc) >>> 0, 4);
  return pair.toString('hex').toUpperCase();
}

let clockSkewSeconds = 0;

/** 生成 Sec-MS-GEC v2 令牌；时间窗 5 分钟，和服务端保持同步。 */
function secMsGec(unixSeconds) {
  const base = unixSeconds == null ? Date.now() / 1000 : unixSeconds;
  let ticks = Math.floor(base + clockSkewSeconds) + WIN_EPOCH;
  ticks -= ticks % 300;
  const data = Buffer.from(`${BigInt(ticks) * 10000000n}${TRUSTED_CLIENT_TOKEN}`, 'ascii');
  const digest = sha256Digest(data);
  return `${cs64Digest(data, digest)}-${digest.toString('hex').toUpperCase()}`;
}

/** 用服务端 Date 头校正本机时钟偏差（误差超过 5 分钟会让令牌失效）。 */
async function syncClock() {
  try {
    const res = await fetch(`${VOICES_ENDPOINT}?trustedclienttoken=${TRUSTED_CLIENT_TOKEN}`, {
      headers: { 'User-Agent': EDGE_UA, 'Accept-Language': 'en-US,en;q=0.9' },
      signal: AbortSignal.timeout(4000),
    });
    const serverDate = Date.parse(res.headers.get('date') || '');
    if (Number.isFinite(serverDate)) clockSkewSeconds = (serverDate - Date.now()) / 1000;
  } catch {
    /* 校时失败就按本机时间走 */
  }
}

function escapeXml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function cleanText(raw) {
  return String(raw || '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TEXT);
}

function timestampString() {
  return new Date().toUTCString().replace('GMT', 'GMT+0000 (Coordinated Universal Time)');
}

/**
 * 调一次 Edge readaloud，返回 MP3 Buffer。
 * @param {string} text
 * @param {string} profileId elite / cinema / friday / sweet / youth，也接受完整音色名
 * @param {{signal?: AbortSignal}} [options]
 */
function synthesize(text, profileId, options = {}) {
  const clean = cleanText(text);
  if (!clean) return Promise.reject(new Error('text is empty'));
  const profile = VOICE_MAP[profileId] || null;
  const voice = profile ? profile.voice : (/^[a-z]{2}-[A-Z]{2}-\w+Neural$/.test(profileId || '') ? profileId : VOICE_MAP.elite.voice);
  const pitch = profile ? profile.pitch : '+0%';
  const rate = profile ? profile.rate : '+0%';
  if (typeof WebSocket !== 'function') {
    return Promise.reject(new Error('当前运行环境没有全局 WebSocket（需要 Node 22+ / Electron 45+）'));
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let settled = false;
    let retried = false;
    let ws = null;

    const cleanup = () => {
      if (!ws) return;
      try { ws.close(); } catch { /* 已关闭 */ }
      ws = null;
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    const succeed = (buf) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(buf);
    };
    const timer = setTimeout(() => fail(new Error('云端声线合成超时')), SYNTH_TIMEOUT);
    const finish = (fn, arg) => {
      clearTimeout(timer);
      fn(arg);
    };
    const onAbort = () => finish(fail, new Error('request aborted'));
    if (options.signal) {
      if (options.signal.aborted) {
        clearTimeout(timer);
        reject(new Error('request aborted'));
        return;
      }
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    const start = () => {
      const query = new URLSearchParams({
        TrustedClientToken: TRUSTED_CLIENT_TOKEN,
        'Sec-MS-GEC': secMsGec(),
        'Sec-MS-GEC-Version': SEC_MS_GEC_VERSION,
      });
      try {
        ws = new WebSocket(`${WSS_ENDPOINT}?${query}`, {
          headers: {
            Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
            'User-Agent': EDGE_UA,
            Pragma: 'no-cache',
            'Cache-Control': 'no-cache',
            'Accept-Language': 'en-US,en;q=0.9',
          },
        });
      } catch (err) {
        finish(fail, err);
        return;
      }
      ws.binaryType = 'arraybuffer';
      const requestId = crypto.randomUUID().replace(/-/g, '');
      const ts = timestampString();

      ws.onopen = () => {
        ws.send(
          `X-Timestamp:${ts}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n`
          + JSON.stringify({
            context: {
              synthesis: {
                audio: {
                  metadataoptions: { sentenceBoundaryEnabled: 'false', wordBoundaryEnabled: 'false' },
                  outputFormat: OUTPUT_FORMAT,
                },
              },
            },
          })
        );
        const ssml = "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'>"
          + `<voice name='${voice}'><prosody pitch='${pitch}' rate='${rate}' volume='+0%'>`
          + `${escapeXml(clean)}</prosody></voice></speak>`;
        ws.send(
          `X-RequestId:${requestId}\r\nContent-Type:application/ssml+xml\r\n`
          + `X-Timestamp:${ts}Z\r\nPath:ssml\r\n\r\n${ssml}`
        );
      };

      ws.onmessage = (event) => {
        if (typeof event.data === 'string') {
          if (event.data.includes('Path:turn.end')) {
            const audio = Buffer.concat(chunks);
            if (!audio.length) finish(fail, new Error('云端声线没有返回音频'));
            else finish(succeed, audio);
          }
          return;
        }
        const chunk = Buffer.from(event.data);
        if (chunk.length < 2) return;
        const headerLength = chunk.readUInt16BE(0);
        if (headerLength + 2 > chunk.length) return;
        const header = chunk.subarray(2, 2 + headerLength).toString('utf8');
        if (/Path:\s*audio/i.test(header)) chunks.push(chunk.subarray(2 + headerLength));
      };

      ws.onerror = () => {
        // Node 的 WebSocket 不暴露握手状态码；先尝试用服务端时间重试一次。
        if (!settled && !retried) {
          retried = true;
          const dying = ws;
          if (dying) { dying.onclose = null; dying.onerror = null; }
          cleanup();
          syncClock().then(start).catch((err) => finish(fail, err));
          return;
        }
        finish(fail, new Error('云端声线连接失败'));
      };

      ws.onclose = (event) => {
        if (settled) return;
        if (!retried && (event.code === 1006 || event.code === 1007)) {
          retried = true;
          const dying = ws;
          if (dying) { dying.onclose = null; dying.onerror = null; }
          cleanup();
          syncClock().then(start).catch((err) => finish(fail, err));
          return;
        }
        finish(fail, new Error(`云端声线连接关闭（${event.code || 'unknown'}）${event.reason ? ` ${event.reason}` : ''}`));
      };
    };

    start();
  });
}

module.exports = {
  synthesize,
  secMsGec,
  VOICE_MAP,
  SEC_MS_GEC_VERSION,
  SUPPORTED: typeof WebSocket === 'function',
};
