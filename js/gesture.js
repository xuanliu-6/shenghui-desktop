// 本地手势识别：MediaPipe Hands（模型与脚本随项目本地打包，WASM 在浏览器本地推理）
// 隐私：摄像头画面只进入本地推理与本地预览，不上传、不录制；断网也能用。
// 说明：帧循环用 MediaPipe 官方 Camera 驱动；权限申请先由本模块自己完成，
// 这样「没有摄像头 / 拒绝授权」时直接走降级提示，不会走到 Camera 内部的 alert。

// vendor/mediapipe/hands 下的文件来自 @mediapipe/hands@0.4.1675469240 与
// @mediapipe/camera_utils@0.3.1675466862，全部本地提供，不依赖外网 CDN。
const HANDS_SCRIPT = './vendor/mediapipe/hands/hands.js';
const CAMERA_SCRIPT = './vendor/mediapipe/hands/camera_utils.js';
const HANDS_ASSET_BASE = './vendor/mediapipe/hands/';

export const GESTURE_INFO = {
  openPalm: { emoji: '✋', label: '张开手掌', action: '唤醒' },
  fist: { emoji: '✊', label: '握拳', action: '静音 / 回待机' },
  victory: { emoji: '✌️', label: '剪刀手', action: '切换形态' },
  ok: { emoji: '👌', label: 'OK 手势', action: '确认发送' },
  thumbsUp: { emoji: '👍', label: '竖大拇指', action: '彩蛋' },
  clap: { emoji: '👏', label: '鼓掌', action: '唤醒彩蛋' },
};

const PALM_POINTS = [0, 5, 9, 13, 17];

const FINGERS = {
  index: { pip: 6, tip: 8 },
  middle: { pip: 10, tip: 12 },
  ring: { pip: 14, tip: 16 },
  pinky: { pip: 18, tip: 20 },
};

// 21 个关键点的骨架连线，用来在小窗预览上画关键点
const CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

const scriptCache = new Map();

function loadScript(src) {
  if (scriptCache.has(src)) return scriptCache.get(src);
  const task = new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = src;
    el.async = true;
    const timer = setTimeout(() => reject(new Error('手势模型加载超时，请检查网络')), 25000);
    el.onload = () => {
      clearTimeout(timer);
      resolve();
    };
    el.onerror = () => {
      clearTimeout(timer);
      reject(new Error('手势模型加载失败，请检查网络'));
    };
    document.head.appendChild(el);
  });
  scriptCache.set(src, task);
  return task;
}

export class Gesture {
  constructor() {
    this.hands = null;
    this.camera = null;
    this.active = false;
    this.starting = null;
    this.listeners = {};
    this.dom = null;

    // 手势稳定判定：连续命中若干帧才回调，避免抖动误触
    this.candidate = null;
    this.candidateFrames = 0;
    this.candidateAt = 0;
    this.emitted = null;
    this.lastEmitAt = {};

    // 单手鼓掌检测：快速连续两次「张开→握拳」（捏合）→ 触发
    this.clap = { openAt: 0, hits: [], firedAt: 0 };
    this.frameErrorShown = false;
  }

  on(name, fn) {
    (this.listeners[name] ||= []).push(fn);
  }

  emit(name, payload) {
    (this.listeners[name] || []).forEach((fn) => fn(payload));
  }

  /* ---------------- 开关 ---------------- */
  async enable() {
    if (this.active) return true;
    if (this.starting) return this.starting;
    this.starting = this._start()
      .catch((err) => {
        this._teardown();
        throw err;
      })
      .finally(() => {
        this.starting = null;
      });
    return this.starting;
  }

  async _start() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('当前浏览器不支持摄像头');
    }
    this._buildDom();
    this.dom.root.hidden = false;
    this.frameErrorShown = false;
    this._setBadge(null, '正在加载模型…');

    await loadScript(HANDS_SCRIPT);
    await loadScript(CAMERA_SCRIPT);
    if (typeof window.Hands !== 'function') throw new Error('手势模型未就绪');
    if (typeof window.Camera !== 'function') throw new Error('摄像头驱动未就绪');

    // 先用最小约束申请一次权限，失败时给出可读原因
    let probe;
    try {
      probe = await navigator.mediaDevices.getUserMedia({ video: true });
    } catch (err) {
      const reasons = {
        NotAllowedError: '摄像头权限被拒绝',
        PermissionDeniedError: '摄像头权限被拒绝',
        NotFoundError: '没有检测到摄像头',
        DevicesNotFoundError: '没有检测到摄像头',
        NotReadableError: '摄像头被其他程序占用',
        TrackStartError: '摄像头被其他程序占用',
        SecurityError: '当前环境不允许使用摄像头',
      };
      throw new Error(reasons[err.name] || `摄像头打开失败：${err.message}`);
    }
    probe.getTracks().forEach((track) => track.stop());

    const hands = new window.Hands({ locateFile: (file) => HANDS_ASSET_BASE + file });
    hands.setOptions({
      maxNumHands: 1,
      modelComplexity: 0,
      minDetectionConfidence: 0.6,
      minTrackingConfidence: 0.5,
      selfieMode: false,
    });
    hands.onResults((res) => this._onResults(res));
    if (typeof hands.initialize === 'function') await hands.initialize();
    this.hands = hands;

    this.camera = new window.Camera(this.dom.video, {
      onFrame: async () => {
        if (!this.hands || !this.dom || this.dom.video.readyState < 2) return;
        try {
          await this.hands.send({ image: this.dom.video });
        } catch (err) {
          if (!this.frameErrorShown) {
            this.frameErrorShown = true;
            this.emit('error', err);
          }
        }
      },
      width: 640,
      height: 480,
      facingMode: 'user',
    });
    await this.camera.start();

    this.active = true;
    this._setBadge(null, '等待手势…');
    this.emit('status', { active: true });
    return true;
  }

  disable() {
    if (!this.active && !this.starting) return;
    this._teardown();
    this.emit('status', { active: false });
  }

  _teardown() {
    if (this.camera) {
      try { this.camera.stop(); } catch (err) { /* noop */ }
      this.camera = null;
    }
    if (this.dom && this.dom.video) {
      try { this.dom.video.pause(); } catch (err) { /* noop */ }
      this.dom.video.srcObject = null;
    }
    if (this.hands) {
      try {
        const p = this.hands.close();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch (err) { /* noop */ }
      this.hands = null;
    }
    this.active = false;
    this.candidate = null;
    this.emitted = null;
    this.clap = { openAt: 0, hits: [], firedAt: 0 };
    if (this.dom) {
      this.dom.root.hidden = true;
      this._clearCanvas();
      this._setBadge(null, '等待手势…');
    }
  }

  /* ---------------- 小窗预览 ---------------- */
  _buildDom() {
    if (this.dom) return;
    const root = document.createElement('section');
    root.className = 'gesture-cam';
    root.hidden = true;
    root.innerHTML = '<div class="gesture-cam-head">'
      + '<span>本地手势识别</span>'
      + '<button type="button" class="gesture-toggle">隐藏</button>'
      + '</div>'
      + '<div class="gesture-cam-body">'
      + '<video playsinline muted autoplay></video>'
      + '<canvas width="640" height="480"></canvas>'
      + '</div>'
      + '<div class="gesture-badge"><i>当前手势</i><b>等待手势…</b></div>'
      + '<p class="gesture-note">画面只在本地推理，不上传、不录制</p>';
    document.body.appendChild(root);

    const body = root.querySelector('.gesture-cam-body');
    const toggle = root.querySelector('.gesture-toggle');
    toggle.addEventListener('click', () => {
      body.hidden = !body.hidden;
      toggle.textContent = body.hidden ? '显示' : '隐藏';
    });

    this.dom = {
      root,
      body,
      toggle,
      video: root.querySelector('video'),
      canvas: root.querySelector('canvas'),
      badge: root.querySelector('.gesture-badge b'),
      badgeBox: root.querySelector('.gesture-badge'),
    };
  }

  _setBadge(name, pendingText) {
    if (!this.dom) return;
    if (!name) {
      this.dom.badge.textContent = pendingText || '等待手势…';
      return;
    }
    const meta = GESTURE_INFO[name];
    this.dom.badge.textContent = meta ? `${meta.emoji} ${meta.label}` : name;
  }

  _flashBadge() {
    if (!this.dom) return;
    const box = this.dom.badgeBox;
    box.classList.remove('flash');
    void box.offsetWidth;
    box.classList.add('flash');
    clearTimeout(this.badgeTimer);
    this.badgeTimer = setTimeout(() => box.classList.remove('flash'), 520);
  }

  _clearCanvas() {
    if (!this.dom) return;
    const ctx = this.dom.canvas.getContext('2d');
    ctx.clearRect(0, 0, this.dom.canvas.width, this.dom.canvas.height);
  }

  _draw(lmList) {
    if (!this.dom) return;
    const canvas = this.dom.canvas;
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    if (!lmList.length) return;

    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(111, 227, 255, 0.8)';
    ctx.fillStyle = 'rgba(255, 212, 138, 0.95)';
    lmList.forEach((lm) => {
      CONNECTIONS.forEach(([a, b]) => {
        ctx.beginPath();
        ctx.moveTo(lm[a].x * w, lm[a].y * h);
        ctx.lineTo(lm[b].x * w, lm[b].y * h);
        ctx.stroke();
      });
      lm.forEach((point) => {
        ctx.beginPath();
        ctx.arc(point.x * w, point.y * h, 2.8, 0, Math.PI * 2);
        ctx.fill();
      });
    });
  }

  /* ---------------- 识别 ---------------- */
  _onResults(res) {
    if (!this.hands || !this.dom) return;
    const lmList = (res.multiHandLandmarks || []).filter((lm) => lm && lm.length >= 21);
    const vw = this.dom.video.videoWidth || 640;
    const vh = this.dom.video.videoHeight || 480;
    const aspect = vw / vh;
    const now = performance.now();

    this._draw(lmList);

    let raw = null;
    for (const lm of lmList) {
      if (this._scanClap(this._measure(lm, aspect), now)) {
        raw = 'clap';
        break;
      }
    }
    if (!raw) {
      for (const lm of lmList) {
        raw = this._classify(this._measure(lm, aspect));
        if (raw) break;
      }
    }

    this._setBadge(raw);
    this._track(raw, now);
  }

  _measure(lm, aspect) {
    // 归一化坐标里 x 被画面宽高比压缩，乘回来再算距离
    const p = (i) => ({ x: lm[i].x * aspect, y: lm[i].y });
    const palm = { x: 0, y: 0 };
    PALM_POINTS.forEach((i) => {
      const point = p(i);
      palm.x += point.x / PALM_POINTS.length;
      palm.y += point.y / PALM_POINTS.length;
    });
    const wrist = p(0);
    const scale = Math.max(1e-4, dist(wrist, p(9)));

    const fingers = {};
    Object.keys(FINGERS).forEach((name) => {
      const cfg = FINGERS[name];
      const reach = dist(p(cfg.tip), palm) / scale;
      const unfold = dist(p(cfg.tip), palm) / Math.max(1e-4, dist(p(cfg.pip), palm));
      fingers[name] = {
        reach,
        extended: reach > 1.15 && unfold > 1.07,
        folded: reach < 0.95 || unfold < 0.98,
      };
    });

    const thumbTip = p(4);
    const thumbIp = p(3);
    const thumbReach = dist(thumbTip, palm) / scale;
    const thumbUnfold = dist(thumbTip, palm) / Math.max(1e-4, dist(thumbIp, palm));

    return {
      wrist,
      palm,
      scale,
      fingers,
      thumbTip,
      thumb: {
        reach: thumbReach,
        extended: thumbReach > 1.0 && thumbUnfold > 1.0,
        folded: thumbReach < 0.9,
      },
      pinch: dist(thumbTip, p(8)) / scale,
    };
  }

  _classify(m) {
    if (!m) return null;
    const { index, middle, ring, pinky } = m.fingers;
    const fourExtended = index.extended && middle.extended && ring.extended && pinky.extended;
    const fourFolded = index.folded && middle.folded && ring.folded && pinky.folded;

    // OK：拇指与食指成环，其余三指伸出
    if (m.pinch < 0.5 && middle.extended && ring.extended && pinky.extended) return 'ok';
    // 张开手掌：四个手指加拇指都远离掌心
    if (fourExtended && m.thumb.extended) return 'openPalm';
    // 剪刀手：食指、中指伸出，其余收起
    if (index.extended && middle.extended && ring.folded && pinky.folded) return 'victory';
    // 竖大拇指：仅拇指伸出，且拇指尖朝上
    if (m.thumb.extended && fourFolded) {
      const up = (m.wrist.y - m.thumbTip.y) / m.scale;
      if (up > 0.3) return 'thumbsUp';
    }
    // 握拳：五指都收向掌心
    if (fourFolded && !m.thumb.extended) return 'fist';
    return null;
  }

  /** 单手鼓掌：快速连续两次「张开→握拳」（捏合动作）。 */
  _scanClap(m, now) {
    if (!m) return false;
    const { index, middle, ring, pinky } = m.fingers;
    const fourExtended = index.extended && middle.extended && ring.extended && pinky.extended;
    const fourFolded = index.folded && middle.folded && ring.folded && pinky.folded;
    const open = fourExtended && m.thumb.extended;
    const fist = fourFolded && !m.thumb.extended;
    const c = this.clap;

    // 记录"张开"瞬间
    if (open) {
      c.openAt = now;
      return false;
    }
    // 从张开快速握拳 → 算一次捏合（时限 400ms，避免慢慢握拳也算）
    if (fist && c.openAt > 0 && now - c.openAt < 400) {
      c.openAt = 0;
      c.hits.push(now);
      while (c.hits.length && now - c.hits[0] > 1000) c.hits.shift();
      if (c.hits.length >= 2 && now - c.firedAt > 1500) {
        c.firedAt = now;
        c.hits = [];
        c.openAt = 0;
        this.emitted = 'clap';
        this.lastEmitAt.clap = now;
        this._flashBadge();
        this.emit('gesture', 'clap');
        return true;
      }
    }
    return false;
  }

  /** 手势要连续稳定几帧才上报；同一个手势保持不动不会重复触发。 */
  _track(raw, now) {
    if (raw !== this.candidate) {
      this.candidate = raw;
      this.candidateFrames = 0;
      this.candidateAt = now;
    }
    this.candidateFrames += 1;
    if (!raw) {
      this.emitted = null;
      return;
    }
    if (raw === this.emitted) return;
    if (this.candidateFrames < 3 || now - this.candidateAt < 90) return;
    if (now - (this.lastEmitAt[raw] || 0) < 850) return;

    this.emitted = raw;
    this.lastEmitAt[raw] = now;
    this._flashBadge();
    this.emit('gesture', raw);
  }

  /** 调试用：不接摄像头也能触发一次手势回调。 */
  simulate(name) {
    if (!GESTURE_INFO[name]) return false;
    this._buildDom();
    this._setBadge(name);
    this._flashBadge();
    this.emit('gesture', name);
    return true;
  }
}
