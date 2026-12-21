// 本地长期记忆：中文 n-gram 哈希向量检索 + 永驻核心画像
// 全部数据只写在浏览器本机 localStorage，不经过任何后端。

const STORE_KEY = 'axuan.memory.v1';
const PROFILE_KEY = 'axuan.profile.v1';
const DIM = 192;
const MAX_ITEMS = 260;

const fnv1a = (str) => {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
};

const weightOf = (gram) => {
  if (gram.length >= 3) return 1.5;
  if (gram.length === 2) return 1.15;
  return 0.45;
};

function grams(text) {
  const clean = String(text).toLowerCase().replace(/[^\u4e00-\u9fa5a-z0-9]+/g, ' ').trim();
  const out = [];
  for (const seg of clean.split(/\s+/)) {
    if (!seg) continue;
    if (/[\u4e00-\u9fa5]/.test(seg)) {
      for (let i = 0; i < seg.length; i++) {
        out.push(seg[i]);
        if (i + 1 < seg.length) out.push(seg.slice(i, i + 2));
        if (i + 2 < seg.length) out.push(seg.slice(i, i + 3));
      }
    } else {
      out.push(seg);
    }
  }
  return out;
}

export function embed(text) {
  const vec = new Float32Array(DIM);
  const counts = new Map();
  for (const g of grams(text)) counts.set(g, (counts.get(g) || 0) + 1);
  for (const [g, c] of counts) {
    const w = Math.log(1 + c) * weightOf(g);
    vec[fnv1a(g) % DIM] += w;
  }
  let norm = 0;
  for (let i = 0; i < DIM; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < DIM; i++) vec[i] /= norm;
  return vec;
}

const NAME_RULES = [
  /(?:我叫|叫我|我的名字(?:是|叫)|你可以叫我|请叫我)\s*([\u4e00-\u9fa5A-Za-z]{1,8})/,
];

const CITY_RULES = [
  /我(?:现在)?(?:在|住在|生活在|待在|回到)\s*([\u4e00-\u9fa5]{2,8}?)(?:市|上班|工作|生活|住|读书|上学|出差|，|,|。|$)/,
  /我(?:来自|是)\s*([\u4e00-\u9fa5]{2,6}?)(?:人|市)/,
];

const HABIT_RULES = [
  /我(?:每天|每晚|每周|通常|一般|习惯|喜欢|爱|经常|总是)\s*([^。！？,.!?；;]{2,22})/,
];

export class Memory {
  constructor() {
    this.items = [];
    this.profile = { name: '', city: '', habits: [], turns: 0, firstSeen: Date.now() };
    this.load();
  }

  load() {
    try {
      const rawItems = JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
      this.items = rawItems
        .filter((it) => it && typeof it.text === 'string')
        .slice(-MAX_ITEMS)
        .map((it) => ({
          id: it.id || `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          text: it.text,
          role: it.role || 'user',
          ts: it.ts || Date.now(),
          importance: it.importance || 0,
          vec: embed(it.text),
        }));
    } catch (err) {
      this.items = [];
    }
    try {
      const p = JSON.parse(localStorage.getItem(PROFILE_KEY) || 'null');
      if (p && typeof p === 'object') {
        this.profile = { ...this.profile, ...p, habits: Array.isArray(p.habits) ? p.habits : [] };
      }
    } catch (err) { /* 忽略损坏画像 */ }
  }

  save() {
    const items = this.items.slice(-MAX_ITEMS).map(({ text, role, ts, importance, id }) => ({
      id, text, role, ts, importance,
    }));
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(items));
      localStorage.setItem(PROFILE_KEY, JSON.stringify(this.profile));
    } catch (err) { /* 存储满了就先不写 */ }
  }

  add(text, role = 'user', importance = 0) {
    const clean = (text || '').trim();
    if (!clean) return null;
    const item = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      text: clean.slice(0, 240),
      role,
      ts: Date.now(),
      importance,
      vec: embed(clean),
    };
    this.items.push(item);
    if (this.items.length > MAX_ITEMS) this.items.splice(0, this.items.length - MAX_ITEMS);
    if (role === 'user') this.profile.turns += 1;
    this.save();
    return item;
  }

  /** 抽取称呼 / 城市 / 习惯，返回本次新增或更新的字段名 */
  extractProfile(text) {
    const changed = [];
    for (const rule of NAME_RULES) {
      const m = text.match(rule);
      if (m) {
        const value = m[1].replace(/[的了呢啊吧呀]$/, '').slice(0, 8);
        if (value && !/^(你|我|他|她|谁|什么|学生|老师|工程师)$/.test(value) && this.profile.name !== value) {
          this.profile.name = value;
          changed.push('称呼');
        }
        break;
      }
    }
    for (const rule of CITY_RULES) {
      const m = text.match(rule);
      if (m) {
        const value = m[1].replace(/[的了呢啊吧呀]$/, '').slice(0, 8);
        if (value && !this.profile.city.includes(value) && this.profile.city !== value) {
          this.profile.city = value;
          changed.push('城市');
        }
        break;
      }
    }
    for (const rule of HABIT_RULES) {
      const m = text.match(rule);
      if (m) {
        const value = m[1].trim().slice(0, 20);
        const dup = this.profile.habits.some((h) => h.includes(value) || value.includes(h));
        if (value.length >= 2 && !dup) {
          this.profile.habits.push(value);
          this.profile.habits = this.profile.habits.slice(-6);
          changed.push('习惯');
        }
        break;
      }
    }
    if (changed.length) this.save();
    return changed;
  }

  search(query, k = 4) {
    if (!this.items.length) return [];
    const q = embed(query);
    const qText = query.trim();
    const qGrams = new Set(grams(query).filter((g) => g.length >= 2));
    const now = Date.now();
    const scored = this.items
      .filter((item) => item.role !== 'assistant' && item.text.trim() !== qText)
      .map((item) => {
        let cos = 0;
        for (let i = 0; i < DIM; i++) cos += q[i] * item.vec[i];
        let overlap = 0;
        if (qGrams.size) {
          for (const g of qGrams) if (item.text.includes(g)) overlap += 1;
          overlap /= qGrams.size;
        }
        const ageDays = (now - item.ts) / 86400000;
        const recency = Math.exp(-ageDays / 16);
        const score = 0.62 * cos + 0.20 * overlap + 0.12 * recency + 0.06 * item.importance;
        return { item, score };
      });
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, k).filter((s) => s.score > 0.12);
  }

  contextFor(query, k = 4) {
    return {
      profile: this.profile,
      hits: this.search(query, k),
    };
  }

  summary() {
    const p = this.profile;
    const bits = [];
    if (p.name) bits.push(`称呼：${p.name}`);
    if (p.city) bits.push(`城市：${p.city}`);
    if (p.habits.length) bits.push(`习惯：${p.habits.join('、')}`);
    return bits.join('；') || '暂无画像';
  }

  clear() {
    this.items = [];
    this.profile = { name: '', city: '', habits: [], turns: 0, firstSeen: Date.now() };
    localStorage.removeItem(STORE_KEY);
    localStorage.removeItem(PROFILE_KEY);
  }

  exportJSON() {
    return JSON.stringify({
      profile: this.profile,
      memories: this.items.map(({ text, role, ts }) => ({ text, role, ts })),
      exportedAt: new Date().toISOString(),
    }, null, 2);
  }
}
