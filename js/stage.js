// 状态 + 形态编排：四态权重平滑流转，六种形态按队列逐段过渡（天气走莫比乌斯环中转）

export const STATE_META = {
  idle: { label: '待机' },
  listening: { label: '倾听' },
  thinking: { label: '思考' },
  speaking: { label: '说话' },
};

export const SCENE_META = {
  orbit: { name: '星轨', shape: 0, chain: [] },
  weather: { name: '天气', shape: 1, chain: ['mobius'] },
  mobius: { name: '莫比乌斯', shape: 2, chain: [] },
  search: { name: '检索', shape: 3, chain: [] },
  home: { name: '家居', shape: 4, chain: [] },
  vinyl: { name: '黑胶', shape: 5, chain: [] },
};

const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export class Stage {
  constructor() {
    this.weights = { idle: 1, listening: 0, thinking: 0, speaking: 0 };
    this.target = 'idle';
    this.stateVec = new Float32Array([1, 0, 0, 0]);

    this.audio = 0;
    this.audioTarget = 0;

    this.scene = 'orbit';
    this.currentShape = 0;
    this.morph = { from: 0, to: 0, progress: 1, duration: 1, active: false };
    this.pending = [];
    this.wa = new Float32Array(8);
    this.wb = new Float32Array(8);

    this.homeMode = 0;
    this.homeLevel = 0;

    // 台灯灯光：亮度 0-1 与光色 RGB，直接喂给粒子着色器
    this.lightPower = 0.8;
    this.lightColor = [1.0, 0.92, 0.78];

    this.listeners = {};
  }

  setLight({ power, color } = {}) {
    if (typeof power === 'number' && Number.isFinite(power)) {
      this.lightPower = Math.max(0, Math.min(1, power));
    }
    if (Array.isArray(color) && color.length === 3) {
      this.lightColor = color.map((v) => Math.max(0, Math.min(1, Number(v) || 0)));
    }
  }

  on(name, fn) {
    (this.listeners[name] ||= []).push(fn);
  }

  emit(name, payload) {
    (this.listeners[name] || []).forEach((fn) => fn(payload));
  }

  setState(name) {
    if (!STATE_META[name] || this.target === name) return;
    this.target = name;
    this.emit('state', name);
  }

  get stateName() {
    return this.target;
  }

  setAudio(level) {
    this.audioTarget = Math.max(0, Math.min(1, level));
  }

  setHome(mode, level) {
    this.homeMode = mode;
    this.homeLevel = Math.max(0, Math.min(1, level));
  }

  setScene(name) {
    const meta = SCENE_META[name];
    if (!meta) return;
    this.scene = name;
    const shapes = [...(meta.chain || []).map((n) => SCENE_META[n].shape), meta.shape];
    this.pending = shapes;
    this.nextMorph();
    this.emit('scene', name);
  }

  nextMorph() {
    if (!this.pending.length) {
      this.morph.active = false;
      return;
    }
    let next = this.pending.shift();
    if (next === this.currentShape && this.pending.length) next = this.pending.shift();
    if (next === this.currentShape) {
      this.morph.active = false;
      this.nextMorph();
      return;
    }
    this.morph.from = this.currentShape;
    this.morph.to = next;
    this.morph.progress = 0;
    this.morph.duration = next === 2 || this.morph.from === 2 ? 0.85 : 1.05;
    this.morph.active = true;
  }

  update(dt) {
    for (const key of Object.keys(this.weights)) {
      const target = key === this.target ? 1 : 0;
      const speed = key === 'speaking' ? 7 : 3.6;
      this.weights[key] += (target - this.weights[key]) * Math.min(1, dt * speed);
    }
    const sum = Object.values(this.weights).reduce((a, b) => a + b, 0) || 1;
    this.stateVec[0] = this.weights.idle / sum;
    this.stateVec[1] = this.weights.listening / sum;
    this.stateVec[2] = this.weights.thinking / sum;
    this.stateVec[3] = this.weights.speaking / sum;

    const attack = 1 - Math.exp(-dt * 26);
    const release = 1 - Math.exp(-dt * 5.5);
    this.audio += (this.audioTarget - this.audio) * (this.audioTarget > this.audio ? attack : release);

    if (this.morph.active) {
      this.morph.progress += dt / this.morph.duration;
      if (this.morph.progress >= 1) {
        this.morph.progress = 1;
        this.currentShape = this.morph.to;
        if (this.pending.length) {
          this.nextMorph();
        } else {
          this.morph.active = false;
          this.emit('morphDone', this.scene);
        }
      }
    }

    this.wa.fill(0);
    this.wb.fill(0);
    if (this.morph.active) {
      this.wa[this.morph.from] = 1;
      this.wb[this.morph.to] = 1;
    } else {
      this.wa[this.currentShape] = 1;
      this.wb[this.currentShape] = 1;
    }
  }

  frame(time) {
    return {
      time,
      state: this.stateVec,
      audio: this.audio,
      morph: this.morph.active ? easeInOut(this.morph.progress) : 1,
      wa: this.wa,
      wb: this.wb,
      homeMode: this.homeMode,
      homeLevel: this.homeLevel,
      lightPower: this.lightPower,
      lightColor: this.lightColor,
    };
  }
}
