// HUD：天气 / 检索卡片 / 智能家居 / 星尘黑胶 / 对话流 / 指标

const $ = (sel) => document.querySelector(sel);

export const DEVICES = [
  { id: 'lamp', name: '阅读灯', on: '已点亮', off: '已关闭' },
  { id: 'ac', name: '空调', on: '制冷 24°C', off: '已关闭' },
  { id: 'curtain', name: '窗帘', on: '已拉开', off: '已合上' },
  { id: 'speaker', name: '音响', on: '正在播放', off: '已暂停' },
];

const DEVICE_MODE = { lamp: 0, ac: 1, curtain: 2, speaker: 3 };

/* ---------------- 台灯灯光 ---------------- */
const LIGHT_KEY = 'axuan.light.v1';

export const LIGHT_PRESETS = {
  study: { tempK: 5000, brightness: 0.88, color: '#fff6e8', label: '学习 5000K 冷白' },
  sleep: { tempK: 2700, brightness: 0.52, color: '#ffd9a8', label: '睡前 2700K 暖黄' },
  cinema: { tempK: 3000, brightness: 0.22, color: '#ffc78f', label: '影院 低亮' },
};

const hexToRgb = (hex) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

const tempToRgb = (kelvin) => {
  const t = Math.max(0, Math.min(1, (kelvin - 2700) / 3800));
  const warm = [1.0, 0.72, 0.42];
  const cool = [0.84, 0.92, 1.0];
  return warm.map((v, i) => v + (cool[i] - v) * t);
};

const WEATHER_TEXT = {
  0: '晴', 1: '大部晴朗', 2: '多云', 3: '阴',
  45: '有雾', 48: '雾凇',
  51: '毛毛雨', 53: '小雨', 55: '细雨',
  56: '冻毛毛雨', 57: '冻雨',
  61: '小雨', 63: '中雨', 65: '大雨',
  66: '冻雨', 67: '强冻雨',
  71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒',
  80: '阵雨', 81: '强阵雨', 82: '暴雨',
  85: '阵雪', 86: '强阵雪',
  95: '雷暴', 96: '雷暴伴冰雹', 99: '强雷暴',
};

const STATE_LABEL = { idle: '待机', listening: '倾听', thinking: '思考', speaking: '说话' };
const SCENE_LABEL = { orbit: '星轨', weather: '天气', mobius: '莫比乌斯', search: '检索', home: '家居', vinyl: '黑胶' };

const fetchJSON = async (url, timeout = 8000) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
};

export class Hud {
  constructor() {
    this.home = { lamp: false, ac: false, curtain: false, speaker: false };
    this.lastWeather = null;
    this.defaultCity = null;     // 由 app.js 注入：从永驻画像取用户说过的城市
    this.ipCity = '';            // IP 定位结果缓存，避免每次查天气都打一次
    this.onScene = null;
    this.onHomeChange = null;
    this.onStatePick = null;
    this.lastBandPaint = 0;
    this.toastTimer = null;
    this.flashTimer = null;
    this.systemTimer = null;
    this.fps = 0;
    this.lightPreset = '';
    this.light = this.loadLight();
    this.onLightChange = null;
    this.onReminderRemove = null;
    this.onLightsOutChange = null;
    this.dragRing = false;
    this.buildBands();
    this.bind();
    this.renderLight();
  }

  loadLight() {
    const base = { on: true, brightness: 0.8, tempK: 5000, color: '#ffffff' };
    try {
      const saved = JSON.parse(localStorage.getItem(LIGHT_KEY) || 'null');
      if (saved && typeof saved === 'object') {
        return {
          on: saved.on !== false,
          brightness: Math.max(0.04, Math.min(1, Number(saved.brightness) || base.brightness)),
          tempK: Math.max(2700, Math.min(6500, Math.round(Number(saved.tempK) || base.tempK))),
          color: /^#[0-9a-f]{6}$/i.test(saved.color || '') ? saved.color : base.color,
        };
      }
    } catch (err) { /* 损坏就回到默认 */ }
    return base;
  }

  saveLight() {
    try {
      localStorage.setItem(LIGHT_KEY, JSON.stringify(this.light));
    } catch (err) { /* 存储满时先不写 */ }
  }

  buildBands() {
    const strip = $('#bandStrip');
    if (!strip) return;
    this.bandBars = [];
    for (let i = 0; i < 64; i++) {
      const bar = document.createElement('i');
      strip.appendChild(bar);
      this.bandBars.push(bar);
    }
  }

  bind() {
    document.querySelectorAll('.scene-btn').forEach((btn) => {
      btn.addEventListener('click', () => this.openScene(btn.dataset.scene));
    });
    document.querySelectorAll('#homeMini button, #deviceGrid .device').forEach((btn) => {
      btn.addEventListener('click', () => {
        const device = btn.dataset.device;
        this.setHome(device, !this.home[device]);
      });
    });
    document.querySelectorAll('.state-chips button').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.onStatePick) this.onStatePick(btn.dataset.state);
      });
    });
    const systemClose = $('#systemClose');
    if (systemClose) systemClose.addEventListener('click', () => this.hideSystem());

    const brightness = $('#lightBrightness');
    if (brightness) {
      brightness.addEventListener('input', () => this.setLight({ brightness: Number(brightness.value) / 100 }));
    }
    const temp = $('#lightTemp');
    if (temp) {
      temp.addEventListener('input', () => this.setLight({ tempK: Number(temp.value) }));
    }
    const color = $('#lightColor');
    if (color) {
      color.addEventListener('input', () => this.setLight({ color: color.value }));
    }
    document.querySelectorAll('#lightPresets button').forEach((btn) => {
      btn.addEventListener('click', () => this.applyLightPreset(btn.dataset.preset));
    });
    this.bindRing();
  }

  /* ---------------- 台灯灯光控制 ---------------- */
  lightRGB() {
    const base = tempToRgb(this.light.tempK);
    const custom = hexToRgb(this.light.color);
    if (!custom) return base;
    return base.map((v, i) => v * 0.28 + custom[i] * 0.72);
  }

  lightLabel() {
    const [r, g, b] = this.lightRGB();
    if (b > r + 0.06) return '冷白';
    if (r > b + 0.14) return '暖黄';
    return '中性白';
  }

  renderLight() {
    const brightness = $('#lightBrightness');
    const temp = $('#lightTemp');
    const color = $('#lightColor');
    if (brightness) brightness.value = String(Math.round(this.light.brightness * 100));
    if (temp) temp.value = String(this.light.tempK);
    if (color) color.value = this.light.color;
    $('#lightBrightnessText').textContent = `${Math.round(this.light.brightness * 100)}%`;
    $('#lightTempText').textContent = `${this.light.tempK}K`;
    $('#lightColorText').textContent = this.lightLabel();
    document.querySelectorAll('#lightPresets button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.preset === this.lightPreset);
    });
    $('#lightHint').textContent = this.light.on
      ? '光锥的亮度、色温、颜色直接由粒子承接；关掉台灯，光锥一起熄。'
      : '台灯已关闭，粒子只剩一点余晖；开灯后按当前设置恢复。';
  }

  setLight(patch = {}, { preset } = {}) {
    const next = { ...this.light, ...patch };
    next.brightness = Math.max(0.04, Math.min(1, Number(next.brightness) || 0.8));
    next.tempK = Math.max(2700, Math.min(6500, Math.round(Number(next.tempK) || 5000)));
    next.color = /^#[0-9a-f]{6}$/i.test(next.color || '') ? next.color : '#ffffff';
    this.light = next;
    this.lightPreset = preset || '';
    this.saveLight();
    this.renderLight();
    if (this.onLightChange) this.onLightChange(this.light, this.lightRGB());
    return this.light;
  }

  adjustLight(ops = {}) {
    const next = {};
    if (typeof ops.brightness === 'number') next.brightness = ops.brightness;
    if (typeof ops.brightnessDelta === 'number') next.brightness = this.light.brightness + ops.brightnessDelta;
    if (typeof ops.tempK === 'number') next.tempK = ops.tempK;
    if (typeof ops.tempDelta === 'number') next.tempK = this.light.tempK + ops.tempDelta;
    if (typeof ops.color === 'string') next.color = ops.color;
    if (typeof ops.on === 'boolean') next.on = ops.on;
    this.setLight(next);
    return this.light;
  }

  applyLightPreset(name) {
    const preset = LIGHT_PRESETS[name];
    if (!preset) return null;
    if (!this.home.lamp) this.setHome('lamp', true, true);
    this.setLight({
      on: true,
      tempK: preset.tempK,
      brightness: preset.brightness,
      color: preset.color,
    }, { preset: name });
    return preset;
  }

  /* ---------------- 熄灯倒计时 ---------------- */
  bindRing() {
    const svg = $('#countdownRing');
    if (!svg) return;
    const toMinutes = (event) => {
      const rect = svg.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      let angle = Math.atan2(event.clientY - cy, event.clientX - cx) + Math.PI / 2;
      if (angle < 0) angle += Math.PI * 2;
      return Math.round((angle / (Math.PI * 2)) * 1440 / 5) * 5 % 1440;
    };
    const drag = (event) => {
      if (!this.dragRing) return;
      event.preventDefault();
      if (this.onLightsOutChange) this.onLightsOutChange(toMinutes(event));
    };
    svg.addEventListener('pointerdown', (event) => {
      this.dragRing = true;
      try { svg.setPointerCapture(event.pointerId); } catch (err) { /* 忽略 */ }
      drag(event);
    });
    svg.addEventListener('pointermove', drag);
    const end = (event) => {
      this.dragRing = false;
      try { svg.releasePointerCapture(event.pointerId); } catch (err) { /* 忽略 */ }
    };
    svg.addEventListener('pointerup', end);
    svg.addEventListener('pointercancel', end);
  }

  setCountdown(remainingMs, timeText) {
    const arc = $('#countdownArc');
    if (!arc) return;
    const total = 24 * 3600 * 1000;
    const remain = Math.max(0, Math.min(total, remainingMs));
    const circumference = 2 * Math.PI * 40;
    const frac = remain / total;
    arc.style.strokeDasharray = `${circumference.toFixed(2)}`;
    arc.style.strokeDashoffset = `${(circumference * (1 - frac)).toFixed(2)}`;
    const hours = remain / 3600000;
    $('#countdownValue').textContent = hours >= 1
      ? `${hours.toFixed(1)} 小时`
      : `${Math.max(1, Math.round(remain / 60000))} 分钟`;
    if (timeText) $('#lightsOutAt').textContent = timeText;
    const handle = $('#countdownHandle');
    if (handle) {
      const theta = (1 - frac) * Math.PI * 2;
      handle.setAttribute('cx', (48 + Math.cos(theta) * 40).toFixed(2));
      handle.setAttribute('cy', (48 + Math.sin(theta) * 40).toFixed(2));
    }
  }

  /* ---------------- 提醒列表 ---------------- */
  setReminders(items = []) {
    const list = $('#reminderList');
    if (!list) return;
    $('#reminderCount').textContent = `${items.length} 条`;
    list.innerHTML = '';
    if (!items.length) {
      const empty = document.createElement('span');
      empty.className = 'empty';
      empty.textContent = '还没有提醒，说一句「提醒我 11 点熄灯」。';
      list.appendChild(empty);
      return;
    }
    items.forEach((item) => {
      const row = document.createElement('div');
      row.className = 'reminder-item';
      const time = document.createElement('b');
      time.textContent = `${String(item.hh).padStart(2, '0')}:${String(item.mm).padStart(2, '0')}`;
      const label = document.createElement('span');
      label.textContent = item.label;
      const del = document.createElement('button');
      del.type = 'button';
      del.textContent = '×';
      del.title = '删除这条提醒';
      del.addEventListener('click', () => {
        if (this.onReminderRemove) this.onReminderRemove(item.id);
      });
      row.append(time, label, del);
      list.appendChild(row);
    });
  }

  /* ---------------- 场景 ---------------- */
  openScene(name) {
    if (this.onScene) this.onScene(name);
    this.applySceneVisibility(name);
  }

  applySceneVisibility(name) {
    document.querySelectorAll('.scene-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.scene === name);
    });
    $('#weatherCard').hidden = name !== 'weather';
    $('#homePanel').hidden = name !== 'home';
    $('#vinylPanel').hidden = name !== 'vinyl';
    if (name !== 'search') $('#searchCards').hidden = true;
    $('#sceneName').textContent = SCENE_LABEL[name] || name;
    $('#sceneName').dataset.scene = name;
  }

  setMorphLabel(text) {
    $('#morphState').textContent = text;
  }

  /* ---------------- 指标 ---------------- */
  setFps(fps) {
    this.fps = fps;
    $('#fps').textContent = Math.round(fps);
  }

  setParticleCount(n) {
    $('#particleCount').textContent = n.toLocaleString('en-US');
  }

  setLatency(ms) {
    const text = ms > 0 ? `${ms} ms` : '待测';
    $('#latency').textContent = text;
    $('#latencyMini').textContent = text;
  }

  setState(name) {
    $('#stateName').textContent = STATE_LABEL[name] || name;
    document.querySelectorAll('.state-chips button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.state === name);
    });
    const colors = {
      idle: '111,227,255',
      listening: '96,255,220',
      thinking: '155,134,255',
      speaking: '255,212,138',
    };
    const color = colors[name] || colors.idle;
    $('#stateDot').style.background = `rgb(${color})`;
    $('#stateDot').style.boxShadow = `0 0 12px rgb(${color})`;
  }

  setAudio(level) {
    $('#levelBar').style.width = `${Math.min(100, level * 100).toFixed(1)}%`;
  }

  setMic(on, detail) {
    $('#micState').textContent = on ? (detail || '监听中') : '未开启';
    $('#micBtn').classList.toggle('on', on);
    $('#micBtn').textContent = on ? '麦克风已开启 · 随时插话' : '开启麦克风 · 随时插话';
  }

  setVoiceMode(text) {
    $('#voiceMode').textContent = text;
  }

  setGesture(on, detail) {
    $('#gestureState').textContent = detail || (on ? '识别中 · 本地' : '未开启');
    $('#gestureBtn').classList.toggle('on', !!on);
    $('#gestureBtn').textContent = on ? '手势识别已开启 · 点击关闭' : '开启手势 · 本地识别';
  }

  /* ---------------- 电脑状态 ---------------- */
  renderSystem(rows) {
    const grid = $('#systemGrid');
    grid.innerHTML = '';
    rows.forEach(([label, value]) => {
      const row = document.createElement('div');
      const key = document.createElement('span');
      key.textContent = label;
      const val = document.createElement('b');
      val.textContent = value;
      row.append(key, val);
      grid.appendChild(row);
    });
    $('#systemCard').hidden = false;
    clearTimeout(this.systemTimer);
    this.systemTimer = setTimeout(() => this.hideSystem(), 16000);
  }

  hideSystem() {
    clearTimeout(this.systemTimer);
    $('#systemCard').hidden = true;
  }

  /* ---------------- 记忆画像 ---------------- */
  setProfile(profile, count) {
    $('#profileName').textContent = profile.name || '未填写';
    $('#profileCity').textContent = profile.city || '未填写';
    $('#memCount').textContent = `${count} 条记忆`;
    const habits = $('#profileHabits');
    habits.innerHTML = '';
    if (!profile.habits.length) {
      const empty = document.createElement('span');
      empty.className = 'empty';
      empty.textContent = '还没有习惯记录，聊聊看';
      habits.appendChild(empty);
      return;
    }
    profile.habits.forEach((habit) => {
      const tag = document.createElement('span');
      tag.textContent = habit;
      habits.appendChild(tag);
    });
  }

  /* ---------------- 对话流 ---------------- */
  addMsg(role, text) {
    const log = $('#chatLog');
    const el = document.createElement('div');
    el.className = `msg ${role}`;
    if (role === 'assistant') {
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = '盛惠';
      el.appendChild(tag);
    }
    const body = document.createElement('span');
    body.className = 'body';
    body.textContent = text;
    el.appendChild(body);
    log.appendChild(el);
    while (log.children.length > 6) log.removeChild(log.firstChild);
    return el;
  }

  updateMsg(el, text) {
    if (!el) return;
    const body = el.querySelector('.body');
    if (body) body.textContent = text;
    const log = $('#chatLog');
    while (log.children.length > 6) log.removeChild(log.firstChild);
  }

  setInterim(text) {
    const note = $('#dockNote');
    if (text) note.textContent = `正在听：${text}`;
    else note.textContent = '回车发送 · V 开关麦克风 · 1-4 切状态 · Q/W/E 切形态';
  }

  flashInterrupt(ms) {
    const flash = $('#interruptFlash');
    $('#interruptMs').textContent = `${ms} ms`;
    flash.classList.add('show');
    clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => flash.classList.remove('show'), 1100);
  }

  toast(text) {
    const el = $('#toast');
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  /* ---------------- 天气 ---------------- */
  /**
   * 默认城市：先用永驻画像里用户说过的城市，拿不到再退到 IP 定位。
   * 两边都拿不到就返回空串，由调用方提示用户自己填，不再硬编码某个城市。
   */
  async resolveCity() {
    const own = this.defaultCity ? String(this.defaultCity() || '').trim() : '';
    if (own) return own;
    if (this.ipCity) return this.ipCity;
    // 顺序按实测可用性排：ipinfo / ip.sb 在浏览器里都带 CORS 头且稳定；
    // ipapi.co 不带 Access-Control-Allow-Origin，浏览器必然报跨域错误，已剔除。
    for (const url of ['https://ipinfo.io/json', 'https://api.ip.sb/geoip', 'https://ipwho.is/']) {
      try {
        const data = await fetchJSON(url, 5000);
        const city = String((data && (data.city || data.region)) || '').trim();
        if (city) {
          this.ipCity = city;
          return city;
        }
      } catch (err) { /* 换下一个定位服务 */ }
    }
    return '';
  }

  async weather(city) {
    const asked = (city || '').trim();
    const target = asked || await this.resolveCity();
    if (!target) {
      // 城市没定下来就把卡片复位，别让上一次的城市数据挂在那里冒充当前天气
      $('#weatherCity').textContent = '待定位';
      $('#weatherTag').textContent = '待取回';
      $('#weatherTemp').textContent = '--';
      $('#weatherText').textContent = '还没确定城市';
      $('#weatherSub').textContent = '说一句「我在杭州」，或者直接问「北京天气」';
      $('#weatherForecast').innerHTML = '';
      this.lastWeather = null;
      this.toast('天气还差一个城市：说「我在杭州」，或者直接问我「北京天气」');
      const input = $('#chatInput');
      if (input) input.focus();
      return null;
    }
    const stamp = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
    $('#weatherCity').textContent = target;
    $('#weatherTag').textContent = '取回中';
    let data = null;
    try {
      const geo = await fetchJSON(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(target)}&count=1&language=zh&format=json`, 7000);
      const place = geo && geo.results && geo.results[0];
      // 城市名没解析对时如实报「城市未找到」，不要当成断网，更不要编一份示例天气
      if (!place) {
        data = { live: false, reason: 'city', city: target, updatedAt: stamp };
      } else {
        const forecastUrl = `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}`
          + '&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m'
          + '&daily=weather_code,temperature_2m_max,temperature_2m_min&forecast_days=3&timezone=auto';
        const fc = await fetchJSON(forecastUrl, 8000);
        const cur = fc.current;
        data = {
          live: true,
          source: 'Open-Meteo',
          updatedAt: stamp,
          city: place.name || target,
          temp: Math.round(cur.temperature_2m),
          feels: Math.round(cur.apparent_temperature),
          humidity: Math.round(cur.relative_humidity_2m),
          wind: Math.round(cur.wind_speed_10m),
          code: cur.weather_code,
          text: WEATHER_TEXT[cur.weather_code] || '天气未知',
          daily: (fc.daily.time || []).slice(0, 3).map((iso, i) => ({
            label: i === 0 ? '今天' : i === 1 ? '明天' : '后天',
            max: Math.round(fc.daily.temperature_2m_max[i]),
            min: Math.round(fc.daily.temperature_2m_min[i]),
            code: fc.daily.weather_code[i],
          })),
        };
      }
    } catch (err) {
      data = { live: false, reason: 'network', city: target, updatedAt: stamp };
    }
    this.renderWeather(data);
    // 失败不缓存：再点一次「天气」就会重试
    this.lastWeather = data.live ? data : null;
    this.openScene('weather');
    return data;
  }

  renderWeather(d) {
    $('#weatherCity').textContent = d.city;
    const box = $('#weatherForecast');
    box.innerHTML = '';
    if (!d.live) {
      const noCity = d.reason === 'city';
      $('#weatherTag').textContent = noCity ? '城市未找到' : '取回失败';
      $('#weatherTemp').textContent = '--';
      $('#weatherText').textContent = noCity ? '没找到这个城市' : '天气服务连不上';
      $('#weatherSub').textContent = noCity
        ? '换个说法，比如「北京天气」· 点场景里的「天气」可以重试'
        : `Open-Meteo 没有响应 · ${d.updatedAt} 取回失败 · 点「天气」重试`;
      return;
    }
    $('#weatherTag').textContent = `实时 · ${d.source}`;
    $('#weatherTemp').textContent = d.temp;
    $('#weatherText').textContent = d.text;
    $('#weatherSub').textContent = `体感 ${d.feels}° · 湿度 ${d.humidity}% · 风 ${d.wind}km/h · ${d.updatedAt} 更新`;
    d.daily.forEach((day) => {
      const el = document.createElement('div');
      el.innerHTML = `<b>${day.label}</b><span>${day.max}° / ${day.min}°</span>`;
      box.appendChild(el);
    });
  }

  /* ---------------- 联网检索 ---------------- */
  async search(query) {
    const keyword = (query || '').trim();
    if (!keyword) return [];
    let results = [];
    let backend = '';
    try {
      // 相对路径：本地 serve.py 与静态托管子路径（GitHub Pages /<仓库名>/）都能命中；没有后端时走下面的兜底
      const data = await fetchJSON(`api/search?q=${encodeURIComponent(keyword)}`, 14000);
      if (data && data.source) backend = data.source;
      if (data && Array.isArray(data.items) && data.items.length) {
        results = data.items.map((item) => ({
          title: item.title,
          snippet: item.snippet,
          source: '必应 · 实时联网',
        }));
      }
    } catch (err) {
      results = [];
    }
    if (!results.length) {
      try {
        const url = 'https://zh.wikipedia.org/w/api.php?action=query&generator=search'
          + `&gsrsearch=${encodeURIComponent(keyword)}&gsrlimit=3&prop=extracts&exintro=1&explaintext=1&exchars=190`
          + '&format=json&origin=*';
        const data = await fetchJSON(url, 6000);
        const pages = data && data.query && data.query.pages ? Object.values(data.query.pages) : [];
        results = pages
          .sort((a, b) => (a.index || 9) - (b.index || 9))
          .map((page) => ({
            title: page.title,
            snippet: (page.extract || '暂无摘要').replace(/\s+/g, ' ').slice(0, 150),
            source: '维基百科 · 实时联网',
          }));
      } catch (err) {
        results = [];
      }
    }
    if (!results.length) {
      // 静态托管（GitHub Pages）上的 api/search 只是个空桩，这里如实说明，不假装是网络问题
      const staticHost = backend === 'static-hosting';
      results = [{
        title: `${keyword} · 本地兜底`,
        snippet: staticHost
          ? '当前是网页版（静态托管），没有检索后端，只能给兜底卡片。用桌面版「盛惠」打开，检索会走必应实时结果。'
          : '检索服务没有返回结果（本地服务未启动或暂时不可达）。启动本地服务后再问一次，就会显示实时摘要。',
        source: staticHost ? '静态托管 · 无检索后端' : '本地兜底',
      }];
    }
    this.renderSearch(results);
    this.openScene('search');
    return results;
  }

  renderSearch(results) {
    const box = $('#searchCards');
    box.innerHTML = '';
    results.forEach((item, i) => {
      const card = document.createElement('article');
      card.style.animationDelay = `${i * 70}ms`;
      const h = document.createElement('h3');
      h.textContent = item.title;
      const p = document.createElement('p');
      p.textContent = item.snippet;
      const footer = document.createElement('footer');
      footer.textContent = item.source;
      card.append(h, p, footer);
      box.appendChild(card);
    });
    box.hidden = false;
  }

  /* ---------------- 智能家居 ---------------- */
  setHome(device, on, silent = false) {
    if (!(device in this.home)) return;
    this.home[device] = !!on;
    document.querySelectorAll(`[data-device="${device}"]`).forEach((btn) => {
      btn.dataset.on = on ? '1' : '0';
      const sub = btn.querySelector('span');
      if (sub) {
        const meta = DEVICES.find((d) => d.id === device);
        sub.textContent = on ? meta.on : meta.off;
      }
    });
    const mode = DEVICE_MODE[device] || 0;
    const level = on ? 1 : 0;
    if (device === 'lamp') this.setLight({ on: !!on });
    if (!silent) {
      this.openScene('home');
      if (this.onHomeChange) this.onHomeChange(mode, level);
    }
    return { device, on };
  }

  /* ---------------- 黑胶 ---------------- */
  paintBands(bands) {
    if ($('#vinylPanel').hidden) return;   // 黑胶面板没开时不用动这 64 根条
    const now = performance.now();
    if (now - this.lastBandPaint < 60) return;
    this.lastBandPaint = now;
    const n = Math.min(this.bandBars.length, bands.length);
    for (let i = 0; i < n; i++) {
      // 用 transform 缩放代替改 height：不触发重排，避免每帧 64 次布局
      this.bandBars[i].style.transform = `scaleY(${Math.max(0.04, Math.min(1, bands[i])).toFixed(3)})`;
    }
  }

  setVinylSource(text) {
    $('#vinylSub').textContent = text;
  }
}
