// 语音层：AudioWorklet 人声检测 + 秒断 + 三套声线 + 系统 ASR 兜底
// 说明：浏览器里能拿到的最快"停声"路径是 WebAudio / speechSynthesis.cancel()，
// 这里把检测窗口（512 帧 ≈ 10.7ms）和停声耗时相加，作为真实打断延迟上报。

export const VOICE_PROFILES = {
  elite: {
    label: '精英男声',
    pitch: 0.80,
    rate: 1.04,
    gender: 'male',
    desc: '低沉、利落、语速偏快',
  },
  cinema: {
    label: '英式电影原声',
    pitch: 0.68,
    rate: 0.86,
    gender: 'male',
    desc: '深腔、慢速、叙事感',
  },
  friday: {
    label: '星期五女声',
    pitch: 1.14,
    rate: 1.10,
    gender: 'female',
    desc: '清亮、干脆、助手腔',
  },
  sweet: {
    label: '温柔女声',
    pitch: 1.28,
    rate: 0.94,
    gender: 'female',
    desc: '柔和、偏慢、安抚感',
  },
  youth: {
    label: '少年感男声',
    pitch: 1.10,
    rate: 1.12,
    gender: 'male',
    desc: '清亮、年轻、有活力',
  },
};

const MALE_HINTS = /kangkang|yunxi|yunjian|yunyang|male|男|云希|云健|云扬/i;
const FEMALE_HINTS = /xiaoxiao|xiaoyi|huihui|yaoyao|female|女|晓晓|晓伊|慧慧|瑶瑶/i;

export class Voice {
  constructor() {
    this.ctx = null;
    this.analyser = null;
    this.freq = null;
    this.micStream = null;
    this.micOn = false;
    this.micLevel = 0;
    this.level = 0;
    this.env = 0;
    this.clock = 0;

    this.queue = [];
    this.isSpeaking = false;
    this.speakingStartedAt = 0;
    this.currentUtt = null;
    this.speechToken = 0;
    this.speechGuard = null;
    this.localSource = null;
    this.localEndpoint = localStorage.getItem('axuan.tts') || '';
    this.localAvailable = false;      // 实测可用才为 true，不信任 localStorage
    this.localFailAt = 0;             // 上次失败时间，用于退避重试
    this.localRetryMs = 30000;        // 失败后重试间隔
    this.localChecking = null;        // 探测中的 Promise，避免并发重复探测
    this.voiceMode = '系统声线';       // 默认真实状态；探测成功后才改

    // 云端声线：相邻句子并行预合成，再用 WebAudio 排程首尾相接，避免等 onended
    this.localQueue = [];             // 待合成 / 待排程的句子任务
    this.localSources = new Set();    // 已排程或正在播放的 AudioBufferSourceNode
    this.localFallback = [];          // 合成失败后改走系统声线的句子
    this.localActive = false;
    this.localDraining = false;
    this.localNextTime = 0;           // 下一句应排程的 AudioContext 时间
    this.localSpokenStarted = false;
    this.localSeq = 0;

    this.profileId = 'elite';
    this.voices = [];
    this.refreshVoices();

    this.hotFrames = 0;
    this.bargeInFrames = 0;           // 打断需连续命中，防外放回声单块瞬态自触发
    this.userSpeaking = false;
    this.silenceTimer = null;
    this.latencyMs = 0;

    this.asrSupported = false;
    this.asrWanted = false;
    this.recognition = null;

    this.bands = new Float32Array(64);
    this.demoBeat = false;

    this.onBargeIn = null;
    this.onSpeechStart = null;
    this.onSpeechEnd = null;
    this.onInterim = null;
    this.onFinal = null;
    this.onSpeakStart = null;
    this.onSpeakEnd = null;
    this.onASRError = null;
    this.onLocalState = null;         // (ok, detail) => void；本地服务可用性变化
    this.onLocalFail = null;          // (reason) => void；本地服务失败

    if (window.speechSynthesis) {
      window.speechSynthesis.onvoiceschanged = () => this.refreshVoices();
    }
  }

  refreshVoices() {
    if (!window.speechSynthesis) return;
    this.voices = window.speechSynthesis.getVoices() || [];
  }

  /** 探测本地 TTS 服务；只有实测 /health 通过才把界面切成"本地声线"。 */
  async probeLocal() {
    if (!this.localEndpoint) {
      this.localAvailable = false;
      this.voiceMode = '系统声线';
      return false;
    }
    if (this.localChecking) return this.localChecking;
    this.localChecking = (async () => {
      try {
        const url = this.localEndpoint.replace(/\/$/, '') + '/health';
        const opts = { cache: 'no-store' };
        if (window.AbortSignal && AbortSignal.timeout) opts.signal = AbortSignal.timeout(2500);
        const res = await fetch(url, opts);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        if (data.status !== 'healthy') throw new Error('服务未就绪');
        this.localAvailable = true;
        this.localFailAt = 0;
        this.voiceMode = '云端合成声线';
        if (this.onLocalState) this.onLocalState(true, data.voices || null);
        return true;
      } catch (err) {
        this.markLocalFail(err.message || String(err));
        return false;
      } finally {
        this.localChecking = null;
      }
    })();
    return this.localChecking;
  }

  markLocalFail(reason) {
    this.localAvailable = false;
    this.localFailAt = Date.now();
    this.voiceMode = '系统声线';
    if (this.onLocalState) this.onLocalState(false, reason);
    if (this.onLocalFail) this.onLocalFail(reason);
  }

  /** 上层可在失败后按退避周期调用，决定是否重试探测。 */
  shouldRetryLocal() {
    return !!this.localEndpoint && !this.localAvailable
      && Date.now() - this.localFailAt > this.localRetryMs;
  }

  setProfile(id) {
    if (!VOICE_PROFILES[id]) return;
    this.profileId = id;
  }

  pickVoice(text) {
    if (!this.voices.length) this.refreshVoices();
    if (!this.voices.length) return null;
    const hasCJK = /[\u4e00-\u9fa5]/.test(text);
    const zh = this.voices.filter((v) => /zh|chinese|中文/i.test(`${v.lang} ${v.name}`));
    let pool = zh.length ? zh : this.voices;
    const profile = VOICE_PROFILES[this.profileId];

    if (!hasCJK) {
      const gb = this.voices.filter((v) => /en-GB/i.test(v.lang));
      if (gb.length && profile.gender !== 'female') pool = gb;
    }

    const scored = pool.map((v) => {
      const blob = `${v.name} ${v.lang}`;
      let score = 0;
      if (v.localService) score += 2;
      if (profile.gender === 'male' && MALE_HINTS.test(blob)) score += 5;
      if (profile.gender === 'female' && FEMALE_HINTS.test(blob)) score += 5;
      if (/natural|online/i.test(blob)) score -= 1;
      return { v, score };
    });
    scored.sort((a, b) => b.score - a.score);
    return scored[0] ? scored[0].v : null;
  }

  async enableMic() {
    if (this.micOn) return true;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) throw new Error('浏览器不支持 WebAudio');
    this.ctx = this.ctx || new AC({ latencyHint: 'interactive' });
    await this.ctx.resume();

    this.micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    });

    const source = this.ctx.createMediaStreamSource(this.micStream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.6;
    this.freq = new Uint8Array(this.analyser.frequencyBinCount);
    source.connect(this.analyser);

    try {
      await this.ctx.audioWorklet.addModule('./js/vad-worklet.js');
      this.vadNode = new AudioWorkletNode(this.ctx, 'vad-processor');
      this.vadNode.port.onmessage = (e) => this.onVadFrame(e.data);
      source.connect(this.vadNode);
      const sink = this.ctx.createGain();
      sink.gain.value = 0;
      this.vadNode.connect(sink);
      sink.connect(this.ctx.destination);
      this.vadMode = 'worklet';
    } catch (err) {
      this.vadMode = 'poll';
      this.pollTimer = setInterval(() => this.pollLevel(), 16);
    }

    this.micOn = true;
    this.startASR();
    return true;
  }

  pollLevel() {
    if (!this.analyser) return;
    const buf = new Float32Array(256);
    this.analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    this.onVadFrame({ rms: Math.sqrt(sum / buf.length), peak: 0, blockMs: 16 });
  }

  onVadFrame({ rms, blockMs }) {
    const now = performance.now();
    this.micLevel = Math.min(1, Math.pow(rms * 4.6, 0.62));

    // 说话中被打断：连续 2 块命中才停声，防外放回声的单块瞬态自触发
    if (this.isSpeaking && now - this.speakingStartedAt > 200 && rms > 0.055) {
      this.bargeInFrames += 1;
      if (this.bargeInFrames >= 2) {
        const t0 = performance.now();
        this.cancel();
        this.latencyMs = Math.round(blockMs + (performance.now() - t0));
        this.bargeInFrames = 0;
        this.userSpeaking = true;
        this.clearSilence();
        if (this.onBargeIn) this.onBargeIn({ latency: this.latencyMs, rms });
        return;
      }
    } else {
      this.bargeInFrames = 0;
    }

    if (rms > 0.028) {
      this.hotFrames += 1;
      if (this.hotFrames >= 2 && !this.userSpeaking) {
        this.userSpeaking = true;
        if (this.onSpeechStart) this.onSpeechStart();
      }
      this.clearSilence();
    } else {
      this.hotFrames = 0;
      if (this.userSpeaking) {
        this.clearSilence();
        this.silenceTimer = setTimeout(() => {
          this.userSpeaking = false;
          if (this.onSpeechEnd) this.onSpeechEnd();
        }, 680);
      }
    }
  }

  clearSilence() {
    if (this.silenceTimer) {
      clearTimeout(this.silenceTimer);
      this.silenceTimer = null;
    }
  }

  startASR() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return false;
    this.asrSupported = true;
    if (!this.recognition) {
      const rec = new SR();
      rec.lang = 'zh-CN';
      rec.continuous = true;
      rec.interimResults = true;
      rec.maxAlternatives = 1;
      rec.onresult = (event) => {
        let interim = '';
        let finalText = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const item = event.results[i];
          if (item.isFinal) finalText += item[0].transcript;
          else interim += item[0].transcript;
        }
        if (interim && this.onInterim) this.onInterim(interim);
        if (finalText.trim() && this.onFinal) this.onFinal(finalText.trim());
      };
      rec.onerror = (e) => {
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
          this.asrWanted = false;
          if (this.onASRError) this.onASRError(e.error);
        }
      };
      rec.onend = () => {
        if (!this.asrWanted) return;
        setTimeout(() => {
          if (!this.asrWanted) return;
          try { rec.start(); } catch (err) { /* 已在运行 */ }
        }, 260);
      };
      this.recognition = rec;
    }
    this.asrWanted = true;
    try { this.recognition.start(); } catch (err) { /* 忽略重复启动 */ }
    return true;
  }

  disableMic() {
    this.asrWanted = false;
    if (this.recognition) {
      try { this.recognition.stop(); } catch (err) { /* noop */ }
    }
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.vadNode) {
      try { this.vadNode.disconnect(); } catch (err) { /* noop */ }
      this.vadNode = null;
    }
    if (this.micStream) {
      this.micStream.getTracks().forEach((track) => track.stop());
      this.micStream = null;
    }
    this.micOn = false;
    this.micLevel = 0;
    this.clearSilence();
  }

  // ---------------- 发声 ----------------
  speak(text) {
    const clean = (text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return;
    if (this.localActive) {
      this.queue.push(clean);
      if (this.localEndpoint && this.localAvailable) {
        this.takeQueueIntoLocal();
        this.drainLocal();
      }
      // 本地刚失败时先留在 queue，等已排程的音频播完再交给系统声线
      return;
    }
    this.queue.push(clean);
    if (!this.isSpeaking) this.pump();
  }

  async pump() {
    if (this.currentUtt || this.localActive) return;
    if (!this.queue.length) {
      if (this.isSpeaking) {
        this.isSpeaking = false;
        if (this.onSpeakEnd) this.onSpeakEnd();
      }
      return;
    }
    if (this.localEndpoint && this.localAvailable) {
      this.startLocalSession();
      return;
    }
    const text = this.queue.shift();
    this.isSpeaking = true;
    this.speakingStartedAt = performance.now();
    if (this.onSpeakStart) this.onSpeakStart();
    this.speakSystem(text);
  }

  startLocalSession() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC({ latencyHint: 'interactive' });
    }
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    this.localActive = true;
    this.localDraining = false;
    this.localNextTime = 0;
    this.localSpokenStarted = false;
    this.localFallback = [];
    this.isSpeaking = true;
    this.speakingStartedAt = performance.now();
    this.takeQueueIntoLocal();
    this.drainLocal();
  }

  /** 把 queue 里的句子搬进本地任务队列，并立刻并行预取下几句。 */
  takeQueueIntoLocal() {
    while (this.queue.length) {
      this.localQueue.push({
        id: ++this.localSeq,
        text: this.queue.shift(),
        state: 'new',
        controller: null,
        promise: null,
        audio: null,
        error: null,
        fallbackHandled: false,
      });
    }
    this.ensureLocalPrefetch();
  }

  ensureLocalPrefetch() {
    if (!this.localActive) return;
    const limit = 3;  // 同时最多 3 个合成请求，够覆盖正常对话节奏
    let loading = 0;
    for (const job of this.localQueue) if (job.state === 'loading') loading += 1;
    for (const job of this.localQueue) {
      if (loading >= limit) break;
      if (job.state === 'new') {
        this.startLocalJob(job);
        loading += 1;
      }
    }
  }

  startLocalJob(job) {
    job.state = 'loading';
    const controller = new AbortController();
    job.controller = controller;
    const endpoint = this.localEndpoint.replace(/\/$/, '');
    job.promise = (async () => {
      try {
        const res = await fetch(endpoint + '/synthesize', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: job.text, voice: this.profileId, format: 'wav' }),
          signal: controller.signal,
        });
        if (!res.ok) throw new Error('TTS ' + res.status);
        const buf = await res.arrayBuffer();
        const audio = await this.ctx.decodeAudioData(buf);
        const trimmed = this.trimSilence(audio);
        if (!trimmed) throw new Error('音频为空');
        return trimmed;
      } finally {
        job.controller = null;
      }
    })();
    job.promise.then((audio) => {
      job.audio = audio;
      job.state = 'ready';
      this.drainLocal();
    }).catch((err) => {
      if (err && (err.name === 'AbortError' || err.interrupted)) {
        job.state = 'aborted';
        return;
      }
      job.error = err;
      job.state = 'failed';
      this.handleLocalJobFailure(job);
    });
  }

  /**
   * 裁掉合成音频首尾的静音，只留 15ms 缓冲；返回 offset / duration 供 start(when, offset, duration)。
   */
  trimSilence(buffer) {
    const data = buffer.getChannelData(0);
    const sr = buffer.sampleRate;
    const threshold = 0.004;
    let first = 0;
    while (first < data.length && Math.abs(data[first]) <= threshold) first += 1;
    let last = data.length - 1;
    while (last > first && Math.abs(data[last]) <= threshold) last -= 1;
    if (last <= first) return null;
    const pad = Math.round(sr * 0.015);
    first = Math.max(0, first - pad);
    last = Math.min(data.length - 1, last + pad);
    return { buffer, offset: first / sr, duration: (last - first + 1) / sr };
  }

  /** 一次把已就绪的句子按 AudioContext 时间轴首尾相接排好，不等上一句 onended。 */
  async drainLocal() {
    if (!this.localActive || this.localDraining) return;
    this.localDraining = true;
    const token = this.speechToken;
    try {
      while (token === this.speechToken && this.localActive && this.localQueue.length) {
        const job = this.localQueue[0];
        if (job.state === 'new') {
          this.startLocalJob(job);
          this.ensureLocalPrefetch();
        }
        if (job.state === 'new' || job.state === 'loading') {
          try {
            await job.promise;
          } catch (err) {
            // 失败在 promise.catch 里统一处理
          }
        }
        if (token !== this.speechToken || !this.localActive) return;
        if (job.state === 'ready') {
          this.scheduleLocal(job.audio);
          if (this.localQueue[0] === job) this.localQueue.shift();
          this.ensureLocalPrefetch();
          continue;
        }
        if (job.state === 'failed' || job.state === 'aborted') {
          if (this.localQueue[0] === job) this.localQueue.shift();
          continue;
        }
        break;
      }
    } finally {
      this.localDraining = false;
      this.maybeFinishLocal();
    }
  }

  scheduleLocal(audio) {
    if (!audio || !audio.duration) return;
    const ctx = this.ctx;
    const when = Math.max(ctx.currentTime + 0.02, this.localNextTime || 0);
    const end = when + audio.duration;
    const src = ctx.createBufferSource();
    src.buffer = audio.buffer;
    const gain = ctx.createGain();
    const fade = Math.min(0.006, audio.duration / 4);
    gain.gain.setValueAtTime(0, when);
    gain.gain.linearRampToValueAtTime(1, when + fade);
    gain.gain.setValueAtTime(1, Math.max(when + fade, end - fade));
    gain.gain.linearRampToValueAtTime(0, end);
    src.connect(gain);
    gain.connect(ctx.destination);
    src.onended = () => {
      this.localSources.delete(src);
      try { gain.disconnect(); } catch (err) { /* noop */ }
      if (this.localSource === src) this.localSource = null;
      this.maybeFinishLocal();
    };
    this.localSources.add(src);
    this.localSource = src;
    this.localNextTime = end;
    try {
      src.start(when, audio.offset, audio.duration);
    } catch (err) {
      this.localSources.delete(src);
      try { gain.disconnect(); } catch (e) { /* noop */ }
    }
    if (!this.localSpokenStarted) {
      this.localSpokenStarted = true;
      this.speakingStartedAt = performance.now();
      if (this.onSpeakStart) this.onSpeakStart();
    }
  }

  maybeFinishLocal() {
    if (!this.localActive) return;
    if (this.localSources.size || this.localQueue.length || this.localDraining) return;
    this.finishLocalSession();
  }

  finishLocalSession() {
    if (!this.localActive) {
      if (!this.isSpeaking && this.queue.length) this.pump();
      return;
    }
    this.localActive = false;
    this.localDraining = false;
    this.localNextTime = 0;
    this.localSpokenStarted = false;
    const fallback = this.localFallback;
    this.localFallback = [];
    if (fallback.length) this.queue.unshift(...fallback);
    const hasNext = this.queue.length > 0;
    this.isSpeaking = false;
    if (hasNext) this.pump();
    else if (this.onSpeakEnd) this.onSpeakEnd();
  }

  /** 某句合成失败：已排程的继续播完，未排程的整段改走系统声线，不硬切当前句。 */
  handleLocalJobFailure(job) {
    if (job && job.fallbackHandled) return;
    if (job) job.fallbackHandled = true;
    const reason = job && job.error && job.error.message ? job.error.message : 'synthesis failed';
    const pending = [];
    for (const item of this.localQueue) {
      pending.push(item.text);
      if (item.controller) {
        try { item.controller.abort(); } catch (err) { /* noop */ }
      }
    }
    while (this.queue.length) pending.push(this.queue.shift());
    this.localQueue.length = 0;
    this.localFallback = pending;
    this.markLocalFail(reason);
    if (!this.localSources.size) this.finishLocalSession();
  }

  speakSystem(text) {
    if (!window.speechSynthesis) {
      this.isSpeaking = false;
      return;
    }
    const token = this.speechToken;
    const utter = new SpeechSynthesisUtterance(text);
    const profile = VOICE_PROFILES[this.profileId];
    const voice = this.pickVoice(text);
    if (voice) {
      utter.voice = voice;
      utter.lang = voice.lang;
    } else {
      utter.lang = 'zh-CN';
    }
    utter.pitch = profile.pitch;
    utter.rate = profile.rate;
    utter.volume = 1;
    const advance = () => {
      if (token !== this.speechToken) return;
      clearTimeout(this.speechGuard);
      this.currentUtt = null;
      this.pump();
    };
    utter.onend = advance;
    utter.onerror = advance;
    this.currentUtt = utter;
    // 兜底：某些浏览器不触发 onend，用时长估算强制推进
    clearTimeout(this.speechGuard);
    const guardMs = Math.min(24000, 1500 + text.length * 190);
    this.speechGuard = setTimeout(() => {
      if (token !== this.speechToken) return;
      this.currentUtt = null;
      this.pump();
    }, guardMs);
    try {
      window.speechSynthesis.speak(utter);
    } catch (err) {
      this.pump();
    }
  }

  cancel() {
    this.queue.length = 0;
    this.speechToken += 1;
    clearTimeout(this.speechGuard);
    // 打断所有飞行中的合成请求，以及已排程 / 正在播放的音频（预取也要立刻停）
    for (const job of this.localQueue) {
      if (job.controller) {
        try { job.controller.abort(); } catch (err) { /* noop */ }
      }
    }
    this.localQueue.length = 0;
    for (const src of this.localSources) {
      src.onended = null;
      try { src.stop(); } catch (err) { /* noop */ }
    }
    this.localSources.clear();
    this.localFallback.length = 0;
    this.localActive = false;
    this.localDraining = false;
    this.localNextTime = 0;
    this.localSpokenStarted = false;
    this.localSource = null;
    if (window.speechSynthesis) {
      try { window.speechSynthesis.cancel(); } catch (err) { /* noop */ }
    }
    this.currentUtt = null;
    this.isSpeaking = false;
    this.env = 0;
    this.bargeInFrames = 0;
  }

  // ---------------- 每帧取样 ----------------
  tick(dt) {
    this.clock += dt;
    if (this.isSpeaking) {
      const target = 0.5 + 0.26 * Math.sin(this.clock * 8.7) + 0.12 * Math.sin(this.clock * 17.3 + 1.2);
      this.env += (Math.max(0, target) - this.env) * Math.min(1, dt * 16);
    } else {
      this.env += (0 - this.env) * Math.min(1, dt * 6);
    }
    this.level = this.isSpeaking ? Math.max(this.micLevel * 0.5, this.env) : this.micLevel;
  }

  sampleBands() {
    const out = this.bands;
    if (this.analyser && this.micOn && !this.isSpeaking && !this.demoBeat) {
      this.analyser.getByteFrequencyData(this.freq);
      const n = this.freq.length;
      for (let i = 0; i < 64; i++) {
        const lo = Math.floor(Math.pow(i / 64, 1.7) * n * 0.72);
        const hi = Math.max(lo + 1, Math.floor(Math.pow((i + 1) / 64, 1.7) * n * 0.72));
        let max = 0;
        for (let j = lo; j < hi; j++) if (this.freq[j] > max) max = this.freq[j];
        const target = Math.pow(max / 255, 1.4);
        out[i] += (target - out[i]) * 0.32;
      }
    } else {
      const t = this.clock;
      for (let i = 0; i < 64; i++) {
        let target;
        if (this.isSpeaking) {
          const shape = Math.pow(Math.sin(((i + 1) / 65) * Math.PI), 0.75);
          target = (0.22 + 0.78 * this.env) * shape * (0.35 + 0.65 * Math.abs(Math.sin(t * 7.1 + i * 0.41)));
        } else if (this.demoBeat) {
          const kick = Math.exp(-((t * 1.8) % 1) * 6);
          target = 0.10 + 0.80 * kick * Math.pow(1 - i / 64, 1.1) + 0.08 * Math.abs(Math.sin(t * 3.4 + i * 0.5));
        } else {
          target = 0.045 + 0.035 * Math.sin(t * 1.3 + i * 0.3);
        }
        out[i] += (target - out[i]) * (this.isSpeaking ? 0.26 : 0.10);
      }
    }
    return out;
  }
}
