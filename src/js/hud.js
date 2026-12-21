// HUD：天气 / 检索卡片 / 智能家居 / 星尘黑胶 / 对话流 / 指标

const $ = (sel) => document.querySelector(sel);

export const DEVICES = [
  { id: 'lamp', name: '阅读灯', on: '已点亮', off: '已关闭' },
  { id: 'ac', name: '空调', on: '制冷 24°C', off: '已关闭' },
  { id: 'curtain', name: '窗帘', on: '已拉开', off: '已合上' },
  { id: 'speaker', name: '音响', on: '正在播放', off: '已暂停' },
];

const DEVICE_MODE = { lamp: 0, ac: 1, curtain: 2, speaker: 3 };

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
    this.onScene = null;
    this.onHomeChange = null;
    this.onStatePick = null;
    this.lastBandPaint = 0;
    this.toastTimer = null;
    this.flashTimer = null;
    this.buildBands();
    this.bind();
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
    $('#fps').textContent = Math.round(fps);
  }

  setParticleCount(n) {
    $('#particleCount').textContent = n.toLocaleString('en-US');
  }

  setLatency(ms) {
    $('#latency').textContent = ms > 0 ? ms : '--';
    $('#latencyMini').textContent = ms > 0 ? `${ms} ms` : '-- ms';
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
  async weather(city) {
    const target = (city || '').trim() || '上海';
    let data = null;
    try {
      const geo = await fetchJSON(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(target)}&count=1&language=zh&format=json`, 7000);
      const place = geo && geo.results && geo.results[0];
      if (!place) throw new Error('城市未找到');
      const forecastUrl = `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}`
        + '&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m'
        + '&daily=weather_code,temperature_2m_max,temperature_2m_min&forecast_days=3&timezone=auto';
      const fc = await fetchJSON(forecastUrl, 8000);
      const cur = fc.current;
      data = {
        live: true,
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
    } catch (err) {
      data = {
        live: false,
        city: target,
        temp: 18,
        feels: 17,
        humidity: 56,
        wind: 3,
        code: 2,
        text: '多云（离线示例）',
        daily: [
          { label: '今天', max: 21, min: 14, code: 2 },
          { label: '明天', max: 23, min: 15, code: 1 },
          { label: '后天', max: 19, min: 13, code: 61 },
        ],
      };
    }
    this.renderWeather(data);
    this.lastWeather = data;
    this.openScene('weather');
    return data;
  }

  renderWeather(d) {
    $('#weatherCity').textContent = d.city;
    $('#weatherTag').textContent = d.live ? '实时联网' : '离线示例';
    $('#weatherTemp').textContent = d.temp;
    $('#weatherText').textContent = d.text;
    $('#weatherSub').textContent = `体感 ${d.feels}° · 湿度 ${d.humidity}% · 风 ${d.wind}km/h`;
    const box = $('#weatherForecast');
    box.innerHTML = '';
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
    try {
      // 相对路径：本地 serve.py 与静态托管子路径（GitHub Pages /<仓库名>/）都能命中；没有后端时走下面的兜底
      const data = await fetchJSON(`api/search?q=${encodeURIComponent(keyword)}`, 14000);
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
      results = [{
        title: `${keyword} · 本地知识兜底`,
        snippet: '联网检索没有拿到结果（可能是网络或跨域限制）。已切到本地兜底卡片，接入真实检索服务后这里会显示实时摘要。',
        source: '本地兜底',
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
    if (!silent) {
      this.openScene('home');
      if (this.onHomeChange) this.onHomeChange(mode, level);
    }
    return { device, on };
  }

  /* ---------------- 黑胶 ---------------- */
  paintBands(bands) {
    const now = performance.now();
    if (now - this.lastBandPaint < 60) return;
    this.lastBandPaint = now;
    const n = Math.min(this.bandBars.length, bands.length);
    for (let i = 0; i < n; i++) {
      this.bandBars[i].style.height = `${Math.max(4, Math.min(100, bands[i] * 100)).toFixed(1)}%`;
    }
  }

  setVinylSource(text) {
    $('#vinylSub').textContent = text;
  }
}
