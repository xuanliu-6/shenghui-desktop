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
  victory: { emoji: '✌️', label: '剪刀手 · 数字 2', action: '切换形态' },
  ok: { emoji: '👌', label: 'OK 手势', action: '确认发送' },
  thumbsUp: { emoji: '👍', label: '竖大拇指', action: '彩蛋' },
  digit1: { emoji: '☝️', label: '数字 1 · 搜索', action: '搜索' },
  digit3: { emoji: '3️⃣', label: '数字 3 · 天气', action: '查天气' },
  digit4: { emoji: '4️⃣', label: '数字 4 · 电脑状态', action: '查看电脑状态' },
  clap: { emoji: '👏', label: '鼓掌', action: '唤醒彩蛋' },
};

// 小窗预览的隐私模式：原始画面 / 模糊 / 仅骨架
export const PREVIEW_MODES = [
  { id: 'raw', label: '原始画面', short: '原始' },
  { id: 'blur', label: '模糊画面（只露手不露脸）', short: '模糊' },
  { id: 'skeleton', label: '仅骨架（不显示画面）', short: '骨架' },
];

const PREVIEW_KEY = 'axuan.gesture.preview';

const PALM_POINTS = [0, 5, 9, 13, 17];

const FINGERS = {
  index: { pip: 6, tip: 8 },
  middle: { pip: 10, tip: 12 },
  ring: { pip: 14, tip: 16 },
  pinky: { pip: 18, tip: 20 },
};

// 手指「伸开 / 收起」的判定门槛。距离是相对掌心质心量的，小指本身短，
// 用 1.15 这种高门槛会把明显张开的手判成没伸开；这里按手指长短取更贴合的阈值。
const EXTEND_REACH = 0.82;
const EXTEND_UNFOLD = 1.08;
const FOLD_REACH = 0.72;
const FOLD_UNFOLD = 0.95;
const THUMB_EXTEND_REACH = 0.86;
const THUMB_EXTEND_UNFOLD = 0.98;
const THUMB_FOLD_REACH = 0.76;

// 推理节拍：MediaPipe 在 WASM 里跑主线程，单帧 send 的耗时跟显卡走
// （真机实测 RTX 3060 约 11ms，Iris Xe 约 19ms），所以不能写死一个间隔：
// 实测快就用 33ms 一拍（最跟手，主线程约 35%），慢就退到 100ms，否则帧预算被吃满。
const INFER_GAPS = { fast: 33, normal: 50, slow: 100 };
const INFER_PROBE_FRAMES = 6;     // 先量若干帧再定节拍
const STABLE_MIN_MS = 20;         // 连续两帧之间的最小间隔，防同一帧结果重复计数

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

    // 鼓掌检测：双手腕距在短时间内骤减又分开，1 秒内两次算一次鼓掌
    this.clap = { far: false, farAt: 0, hits: [], firedAt: 0 };
    this.frameErrorShown = false;
    this.lastInferAt = 0;
    this.inferGap = INFER_GAPS.fast;   // 还没量过代价时先按最跟手的节拍跑
    this.inferCost = [];
    this.inferFrames = 0;
    this.previewMode = this._savedPreviewMode();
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
      maxNumHands: 2,
      modelComplexity: 0,
      minDetectionConfidence: 0.55,
      minTrackingConfidence: 0.5,
      selfieMode: false,
    });
    hands.onResults((res) => this._onResults(res));
    if (typeof hands.initialize === 'function') await hands.initialize();
    this.hands = hands;

    this.camera = new window.Camera(this.dom.video, {
      onFrame: async () => {
        if (!this.hands || !this.dom || this.dom.video.readyState < 2) return;
        const now = performance.now();
        if (now - this.lastInferAt < this.inferGap) return;
        this.lastInferAt = now;
        const started = now;
        try {
          await this.hands.send({ image: this.dom.video });
        } catch (err) {
          if (!this.frameErrorShown) {
            this.frameErrorShown = true;
            this.emit('error', err);
          }
        } finally {
          this._tuneInfer(performance.now() - started);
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
    this.clap = { far: false, farAt: 0, hits: [], firedAt: 0 };
    if (this.dom) {
      this.dom.root.hidden = true;
      this._clearCanvas();
      this._setBadge(null, '等待手势…');
    }
  }

  /* ---------------- 推理节拍自适应 ---------------- */
  /** 用实测的单帧推理耗时挑节拍：快就 33ms 跟手，慢就退到 100ms 保帧率。 */
  _tuneInfer(costMs) {
    this.inferFrames += 1;
    if (this.inferFrames <= 1) return;          // 第一帧含模型预热，不算
    this.inferCost.push(costMs);
    if (this.inferCost.length > 10) this.inferCost.shift();
    if (this.inferCost.length < INFER_PROBE_FRAMES) return;
    const sorted = this.inferCost.slice().sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    const next = median <= 12 ? INFER_GAPS.fast : median <= 20 ? INFER_GAPS.normal : INFER_GAPS.slow;
    if (next !== this.inferGap) {
      this.inferGap = next;
      this.inferCost = [];
      this.inferFrames = 0;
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
      + '<button type="button" class="gesture-privacy" title="切换预览隐私模式">原始</button>'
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
      privacy: root.querySelector('.gesture-privacy'),
    };
    this.dom.privacy.addEventListener('click', () => this._cyclePreview());
    this._applyPreviewMode(false);
  }

  _savedPreviewMode() {
    try {
      const saved = localStorage.getItem(PREVIEW_KEY);
      if (PREVIEW_MODES.some((mode) => mode.id === saved)) return saved;
    } catch (err) { /* localStorage 不可用时保持默认 */ }
    return 'raw';
  }

  _applyPreviewMode(notify) {
    if (!this.dom) return;
    const mode = PREVIEW_MODES.find((item) => item.id === this.previewMode) || PREVIEW_MODES[0];
    this.dom.root.dataset.preview = mode.id;
    this.dom.privacy.textContent = mode.short;
    this.dom.privacy.title = `预览模式：${mode.label}（点击切换）`;
    if (notify) this.emit('preview', { mode: mode.id, label: mode.label });
  }

  _cyclePreview() {
    const index = PREVIEW_MODES.findIndex((item) => item.id === this.previewMode);
    const next = PREVIEW_MODES[(index + 1) % PREVIEW_MODES.length];
    this.previewMode = next.id;
    try { localStorage.setItem(PREVIEW_KEY, next.id); } catch (err) { /* 忽略写入失败 */ }
    this._applyPreviewMode(true);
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
    // 小窗收起时不画骨架：画在隐藏的 canvas 上纯属白烧主线程
    if (!this.dom || this.dom.body.hidden) return;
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
    if (lmList.length >= 2 && this._scanClap(lmList, aspect, now)) {
      raw = 'clap';
    }
    if (!raw && lmList.length) {
      // 双手同帧出现时只取置信度更高的那只做单手判定，避免两只手互相干扰
      const hand = this._pickHand(lmList, res.multiHandedness || []);
      raw = this._classify(this._measure(hand, aspect));
    }

    this._setBadge(raw);
    this._track(raw, now);
  }

  _pickHand(lmList, handedness) {
    if (lmList.length === 1) return lmList[0];
    let best = 0;
    let bestScore = -1;
    handedness.forEach((item, i) => {
      if (!lmList[i]) return;
      const score = item && typeof item.score === 'number' ? item.score : 0;
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    });
    return lmList[best];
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
        extended: reach > EXTEND_REACH && unfold > EXTEND_UNFOLD,
        folded: reach < FOLD_REACH || unfold < FOLD_UNFOLD,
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
        extended: thumbReach > THUMB_EXTEND_REACH && thumbUnfold > THUMB_EXTEND_UNFOLD,
        folded: thumbReach < THUMB_FOLD_REACH,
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
    // 数字 3：拇指 + 食指 + 中指三指张开，无名指小指收起，且拇指食指不接触（否则算 OK）
    if (m.thumb.extended && index.extended && middle.extended
      && ring.folded && pinky.folded && m.pinch >= 0.5) return 'digit3';
    // 张开手掌：四个手指加拇指都远离掌心
    if (fourExtended && m.thumb.extended) return 'openPalm';
    // 数字 4：四指伸直，拇指收起（和张开手掌靠拇指区分）
    if (fourExtended && !m.thumb.extended) return 'digit4';
    // 剪刀手（数字 2）：食指、中指伸出，其余收起
    if (index.extended && middle.extended && ring.folded && pinky.folded) return 'victory';
    // 数字 1：只伸食指，其余手指和拇指都收起
    if (index.extended && middle.folded && ring.folded && pinky.folded && !m.thumb.extended) return 'digit1';
    // 竖大拇指：仅拇指伸出，且拇指尖朝上
    if (m.thumb.extended && fourFolded) {
      const up = (m.wrist.y - m.thumbTip.y) / m.scale;
      if (up > 0.3) return 'thumbsUp';
    }
    // 握拳：五指都收向掌心
    if (fourFolded && !m.thumb.extended) return 'fist';
    return null;
  }

  /** 鼓掌：双手手腕距离在短时间内骤减又分开，1 秒内两次算一次鼓掌。 */
  _scanClap(lmList, aspect, now) {
    const a = this._measure(lmList[0], aspect);
    const b = this._measure(lmList[1], aspect);
    const scale = Math.max(1e-4, (a.scale + b.scale) / 2);
    const gap = dist(a.wrist, b.wrist) / scale;
    const c = this.clap;

    if (gap > 2.0) {
      c.far = true;
      c.farAt = now;
      return false;
    }
    if (gap < 1.5 && c.far && now - c.farAt < 800) {
      c.far = false;
      c.hits.push(now);
      while (c.hits.length && now - c.hits[0] > 1000) c.hits.shift();
      if (c.hits.length >= 2 && now - c.firedAt > 1500) {
        c.firedAt = now;
        c.hits = [];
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
    // 两帧确认就够：之前要求「≥60ms 的两帧」，在 30fps 摄像头下等于要等第三帧，
    // 实测按 33ms 节拍时这会把响应从 50ms 拖到 70ms 以上。
    if (this.candidateFrames < 2 || now - this.candidateAt < STABLE_MIN_MS) return;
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
