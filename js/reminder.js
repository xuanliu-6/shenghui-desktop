// 宿舍提醒器：本地定时提醒 + 熄灯倒计时
// 时间全部在本机计算，数据只写 localStorage，不联网、不依赖麦克风与摄像头。

const KEY = 'axuan.reminders.v1';
const LIGHTS_OUT_KEY = 'axuan.lightsout.v1';
const DAY = 86400000;

const pad = (n) => String(n).padStart(2, '0');

export const formatHHMM = (hh, mm) => `${pad(hh)}:${pad(mm)}`;

const dateKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export class Reminders {
  constructor() {
    this.items = [];
    this.lightsOut = 23 * 60;      // 熄灯时间（当天分钟数），默认 23:00
    this.fired = {};               // `${id}@${date}` 当天是否已触发
    this.listeners = {};
    this.timer = null;
    this.lastMinute = -1;
    this.load();
  }

  on(name, fn) {
    (this.listeners[name] ||= []).push(fn);
  }

  emit(name, payload) {
    (this.listeners[name] || []).forEach((fn) => fn(payload));
  }

  load() {
    try {
      const raw = JSON.parse(localStorage.getItem(KEY) || '[]');
      this.items = (Array.isArray(raw) ? raw : [])
        .filter((it) => it && Number.isInteger(it.hh) && Number.isInteger(it.mm))
        .map((it) => ({
          id: it.id || `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          label: String(it.label || '提醒'),
          hh: Math.min(23, Math.max(0, it.hh)),
          mm: Math.min(59, Math.max(0, it.mm)),
        }));
    } catch (err) {
      this.items = [];
    }
    try {
      const raw = localStorage.getItem(LIGHTS_OUT_KEY);
      if (raw !== null && raw !== '') {
        const minutes = Number(raw);
        if (Number.isFinite(minutes) && minutes >= 0 && minutes < 1440) {
          this.lightsOut = Math.round(minutes);
        }
      }
    } catch (err) { /* 忽略损坏值 */ }
  }

  save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.items));
      localStorage.setItem(LIGHTS_OUT_KEY, String(this.lightsOut));
    } catch (err) { /* 存储满时先不写 */ }
  }

  add(label, hh, mm) {
    const item = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      label: String(label || '提醒').slice(0, 18),
      hh: Math.min(23, Math.max(0, Math.round(hh))),
      mm: Math.min(59, Math.max(0, Math.round(mm))),
    };
    this.items.push(item);
    this.items.sort((a, b) => a.hh * 60 + a.mm - (b.hh * 60 + b.mm));
    this.save();
    return item;
  }

  remove(id) {
    const before = this.items.length;
    this.items = this.items.filter((it) => it.id !== id);
    if (this.items.length !== before) this.save();
    return this.items;
  }

  setLightsOut(minutes) {
    const next = Math.min(1439, Math.max(0, Math.round(minutes)));
    if (next === this.lightsOut) return this.lightsOut;
    this.lightsOut = next;
    this.save();
    this.lastMinute = -1;   // 立刻刷新一次倒计时
    return this.lightsOut;
  }

  /** 下一次 hh:mm 的时间戳（今天没到就今天，过了就明天） */
  nextAt(hh, mm, now = Date.now()) {
    const d = new Date(now);
    const target = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hh, mm, 0, 0);
    if (target.getTime() <= now) target.setDate(target.getDate() + 1);
    return target.getTime();
  }

  start() {
    if (this.timer) return;
    const tick = () => this.tick();
    this.timer = setInterval(tick, 1000);
    this.tick();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  tick(now = Date.now()) {
    const date = new Date(now);
    const today = dateKey(date);
    const minutesNow = date.getHours() * 60 + date.getMinutes();

    // 每分钟只在分钟翻页时判定一次，避免同一分钟重复触发
    if (minutesNow !== this.lastMinute) {
      this.lastMinute = minutesNow;

      this.items.forEach((item) => {
        const mark = `${item.id}@${today}`;
        if (item.hh * 60 + item.mm !== minutesNow || this.fired[mark]) return;
        this.fired[mark] = true;
        this.emit('fire', { id: item.id, label: item.label, hh: item.hh, mm: item.mm, time: formatHHMM(item.hh, item.mm) });
      });

      const mark = `lightsout@${today}`;
      if (this.lightsOut === minutesNow && !this.fired[mark]) {
        this.fired[mark] = true;
        const hh = Math.floor(this.lightsOut / 60);
        const mm = this.lightsOut % 60;
        this.emit('fire', { id: 'lightsout', label: '熄灯', hh, mm, time: formatHHMM(hh, mm) });
      }
    }

    const hh = Math.floor(this.lightsOut / 60);
    const mm = this.lightsOut % 60;
    const next = this.nextAt(hh, mm, now);
    this.emit('countdown', {
      remainingMs: next - now,
      targetMinutes: this.lightsOut,
      time: formatHHMM(hh, mm),
    });
  }
}
