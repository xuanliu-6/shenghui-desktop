// 盛惠的"大脑"：本地意图直连 + 可选流式大模型
// 没有 API Key 也能完整对话：天气、检索、家居、记忆、时间、闲聊全部本地兜底。

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const pick = (list) => list[Math.floor(Math.random() * list.length)];

const CITY_STOP = /^(今天|明天|后天|现在|外面|这里|那里|本地|当前|一下|这个|那个|天气|气温|怎么样|如何|好不|咋样)$/;

// 常见城市词表：先从句子里认这些名字，认不出来才退到「X天气」句式。
// 之前是纯正则抓「天气」前面 2-8 个字，实测「今天天气怎么样」会抓出「怎么样」、
// 「北京今天天气」会抓出「北京今天」，拿去地理编码必然查不到，于是被当成「没联网」。
const CITY_NAMES = [
  '北京', '上海', '天津', '重庆', '广州', '深圳', '杭州', '南京', '苏州', '无锡',
  '宁波', '温州', '合肥', '福州', '厦门', '泉州', '南昌', '济南', '青岛', '烟台',
  '潍坊', '郑州', '洛阳', '武汉', '长沙', '株洲', '湘潭', '岳阳', '成都', '绵阳',
  '贵阳', '昆明', '大理', '丽江', '南宁', '桂林', '海口', '三亚', '石家庄', '唐山',
  '保定', '太原', '大同', '呼和浩特', '包头', '沈阳', '大连', '鞍山', '长春', '吉林',
  '哈尔滨', '大庆', '齐齐哈尔', '西安', '咸阳', '宝鸡', '兰州', '西宁', '银川',
  '乌鲁木齐', '拉萨', '香港', '澳门', '台北', '高雄', '东莞', '佛山', '珠海', '中山',
  '惠州', '汕头', '江门', '湛江', '肇庆', '茂名', '清远', '韶关', '梅州', '揭阳',
  '常州', '南通', '扬州', '徐州', '盐城', '泰州', '镇江', '绍兴', '嘉兴', '金华',
  '台州', '湖州', '义乌', '芜湖', '蚌埠', '安庆', '黄山', '九江', '赣州', '上饶',
  '淄博', '威海', '临沂', '济宁', '泰安', '日照', '开封', '新乡', '南阳', '许昌',
  '宜昌', '襄阳', '荆州', '黄石', '衡阳', '常德', '郴州', '宜宾', '德阳', '南充',
  '泸州', '遵义', '曲靖', '玉溪', '柳州', '北海', '天水', '酒泉', '克拉玛依', '喀什',
  '延吉', '秦皇岛', '张家口', '承德', '沧州', '廊坊', '邯郸', '邢台', '运城', '临汾',
  '鄂尔多斯', '赤峰', '丹东', '锦州', '营口', '盘锦', '牡丹江', '佳木斯', '潍坊',
  '聊城', '德州', '菏泽', '枣庄', '宿迁', '连云港', '淮安', '滁州', '马鞍山', '铜陵',
  '宣城', '衢州', '丽水', '舟山', '莆田', '漳州', '龙岩', '三明', '南平', '景德镇',
  '萍乡', '鹰潭', '吉安', '宜春', '抚州', '孝感', '黄冈', '十堰', '荆门', '咸宁',
].sort((a, b) => b.length - a.length);

const SYSTEM_PROMPT = `你是「盛惠」，住在用户电脑里的全息粒子 AI 伴侣。说话温柔、简短、带一点俏皮，像熟悉的朋友。
要求：中文口语，60 字以内，不要列表、不要 Markdown、不要解释自己是什么模型。`;

function adviceFor(code, temp) {
  if (code >= 95) return '外面在打雷，别往窗边站，我帮你把窗帘拉上了。';
  if (code >= 61 && code <= 82) return '记得带伞，别淋成落汤鸡。';
  if (code >= 71 && code <= 86) return '下雪了，出门把围巾带上。';
  if (temp >= 30) return '有点热，空调我已经帮你调到 24 度。';
  if (temp <= 5) return '冷得厉害，多穿一件。';
  return '体感还不错，适合出去走走。';
}

export class Brain {
  constructor({ memory, hud, reminders }) {
    this.memory = memory;
    this.hud = hud;
    this.reminders = reminders || null;
  }

  llmConfig() {
    try {
      const cfg = JSON.parse(localStorage.getItem('axuan.llm') || 'null');
      if (cfg && cfg.key && cfg.base && cfg.model) return cfg;
    } catch (err) { /* 配置损坏则忽略 */ }
    return null;
  }

  extractCity(text) {
    const t = String(text || '');

    // 1) 明确说出「我在 / 我来自」时以用户说的为准
    const own = t.match(/我(?:现在|家)?(?:在|住在|待在|生活在|来自)\s*([\u4e00-\u9fa5]{2,8}?)(?:市|上班|工作|生活|读书|上学|出差|[，,。！？\s]|$)/);
    if (own) {
      const value = own[1].replace(/[的了呢啊吧呀]$/, '');
      if (value && !CITY_STOP.test(value)) return value;
    }

    // 2) 句子里出现词表里的城市名，取最长的一个
    for (const name of CITY_NAMES) {
      if (t.includes(name)) return name;
    }

    // 3) 词表里没有的城市：只在「X天气 / X气温」句式里取，先剥掉时间词再判断
    const m = t.match(/([\u4e00-\u9fa5]{2,4})(?:今天|明天|后天|现在)?(?:的)?(?:天气|气温|温度)/);
    if (m) {
      const value = m[1].replace(/(今天|明天|后天|现在|那里|这里|那边|这边|外面|的)/g, '');
      if (value.length >= 2 && !CITY_STOP.test(value)) return value;
    }
    return '';
  }

  extractQuery(text) {
    return text
      .replace(/^(盛惠[，,]?\s*)?(帮我|请|麻烦)?(搜索|搜一下|搜搜|查一下|查查|查|百科一下|百科|了解一下)\s*/, '')
      .replace(/(是什么|是谁|怎么样|什么意思|吗|呢|啊)$/g, '')
      .trim();
  }

  cnNumber(raw) {
    const map = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
    const s = String(raw || '').trim();
    if (!s) return null;
    if (/^\d+$/.test(s)) return Number(s);
    if (s === '十') return 10;
    if (s.length === 1) return Object.prototype.hasOwnProperty.call(map, s) ? map[s] : null;
    if (s.length === 2 && s[0] === '十') return 10 + (map[s[1]] ?? 0);
    if (s.length === 2 && s[1] === '十') return (map[s[0]] ?? 0) * 10;
    if (s.length === 3 && s[1] === '十') return (map[s[0]] ?? 0) * 10 + (map[s[2]] ?? 0);
    return null;
  }

  /** 把「11 点熄灯」「晚上 9 点交作业」「10 分钟后」解析成具体时间 */
  parseReminder(text) {
    const t = String(text || '').replace(/\s+/g, '');
    const labelOf = () => t
      .replace(/(\d+|[零一二两三四五六七八九十]{1,3})[点时](半|\d{1,2}分?)?/g, '')
      .replace(/(半(?:个)?|(\d+)\s*个?)小时(?:以?后|后)/g, '')
      .replace(/(\d+)\s*分钟(?:以?后|后)/g, '')
      .replace(/(盛惠|提醒我一下|提醒我|提醒一下|提醒|叫我|闹钟|记得|帮我|帮忙|请你|请|一下|今天|明天|后天|晚上|晚间|夜里|今晚|早上|早晨|上午|下午|傍晚|凌晨|在|要|去|该|点)/g, '')
      .replace(/[，,。.！!？?\s]+/g, '')
      .trim()
      .slice(0, 18);

    const relative = (deltaMin) => {
      const at = new Date(Date.now() + deltaMin * 60000);
      return { hh: at.getHours(), mm: at.getMinutes(), label: labelOf() || '提醒', relative: true, deltaMin };
    };

    let m = t.match(/(\d+)\s*分钟(?:以?后|后)/);
    if (m) return relative(Number(m[1]));
    if (/半(?:个)?小时(?:以?后|后)/.test(t)) return relative(30);
    m = t.match(/(\d+)\s*个?小时(?:以?后|后)/);
    if (m) return relative(Number(m[1]) * 60);

    m = t.match(/([零一二两三四五六七八九十]{1,3}|\d{1,2})[点时](半|\d{1,2}分?)?/);
    if (!m) return null;
    let hh = this.cnNumber(m[1]);
    if (hh === null || hh > 24) return null;
    let mm = 0;
    if (m[2] === '半') mm = 30;
    else if (m[2] && /\d/.test(m[2])) mm = Math.min(59, Number(m[2].replace(/分/, '')));

    const evening = /下午|晚上|晚间|夜里|今晚|傍晚|夜/.test(t);
    const morning = /早上|早晨|上午|凌晨|清早/.test(t);
    if (evening && hh < 12) hh += 12;
    if (morning && hh === 12) hh = 0;
    if (!evening && !morning) {
      if (hh >= 8 && hh <= 11 && /熄灯|睡觉|睡|晚安/.test(t)) hh += 12;
      else if (hh < 8) hh += 12;
    }
    if (hh >= 24) hh -= 24;
    return { hh, mm, label: labelOf() || '提醒', relative: false };
  }

  /** 灯光指令 → 亮度 / 色温 / 预设 */
  parseLightOps(text) {
    const t = String(text || '');
    if (/学习/.test(t)) return { preset: 'study' };
    if (/睡前|睡觉|晚安/.test(t)) return { preset: 'sleep' };
    if (/影院|电影/.test(t)) return { preset: 'cinema' };

    const ops = {};
    const pct = t.match(/(\d{1,3})\s*[%％]/);
    const cheng = t.match(/([一二三四五六七八九十半])\s*成/);
    const chengMap = { 一: 0.1, 二: 0.2, 三: 0.3, 四: 0.4, 五: 0.5, 六: 0.6, 七: 0.7, 八: 0.8, 九: 0.9, 十: 1, 半: 0.5 };
    if (pct) ops.brightness = Math.min(1, Math.max(0.04, Number(pct[1]) / 100));
    else if (cheng) ops.brightness = chengMap[cheng[1]];
    else if (/最亮|满亮|全亮/.test(t)) ops.brightness = 1;
    else if (/最暗|全暗/.test(t)) ops.brightness = 0.1;
    else if (/一半|半亮/.test(t)) ops.brightness = 0.5;
    else if (/(亮|明)(一点|一些|点)|再亮|亮些/.test(t)) ops.brightnessDelta = 0.12;
    else if (/(暗|低)(一点|一些|点)|再暗|调暗|暗些/.test(t)) ops.brightnessDelta = -0.12;

    const kelvin = t.match(/(\d{4})\s*k/i);
    if (kelvin) ops.tempK = Number(kelvin[1]);
    else if (/暖(一点|一些|点)?|暖黄|偏暖|暖光/.test(t)) ops.tempDelta = -600;
    else if (/冷(一点|一些|点)?|冷白|偏冷|白一点|更白/.test(t)) ops.tempDelta = 600;
    return ops;
  }

  describeLight(light, before) {
    const bits = [];
    if (Math.abs(light.brightness - before.brightness) > 0.001) bits.push(`亮度 ${Math.round(light.brightness * 100)}%`);
    if (light.tempK !== before.tempK) bits.push(`色温 ${light.tempK}K`);
    if (light.color !== before.color) bits.push(`光色换成${this.hud.lightLabel()}`);
    if (!bits.length) bits.push(`现在亮度 ${Math.round(light.brightness * 100)}%、色温 ${light.tempK}K`);
    return `好，${bits.join('、')}。光锥已经跟着变了。`;
  }

  parseIntent(text) {
    const t = text.trim();
    if (/提醒|闹钟|叫我/.test(t) && /点|分钟|小时|后/.test(t)) return 'reminder';
    if (/天气|气温|温度|下雨|下雪|带伞/.test(t)) return 'weather';
    if (/你是谁|你叫什么|介绍.*自己|你是做什么的/.test(t) && t.length < 26) return 'intro';
    if (/搜索|搜一下|搜搜|查一下|查查|百科|是什么|是谁/.test(t)) return 'search';
    if (/(开|关|打开|关闭|启动|停止|拉|合|放|播)(灯|空调|窗帘|音响|音乐|歌)/.test(t) || /全开|全关/.test(t)) return 'home';
    if (/(灯|亮度|色温)/.test(t) && /(调|亮|暗|暖|冷|色温|成|[%％]|最|开|关)/.test(t)) return 'light';
    if (/(学习|睡前|影院)(模式|场景)/.test(t)) return 'light';
    if (/(亮|暗)(一点|一些|点)|再亮|再暗|调亮|调暗|最亮|最暗/.test(t)) return 'light';
    if (/我叫什么|我的名字|我叫啥|我是谁|你叫我什么/.test(t)) return 'memory-name';
    if (/我在哪|我住哪|我的城市|我在哪个城市/.test(t)) return 'memory-city';
    if (/清空记忆|忘掉|删除记忆|忘记我/.test(t)) return 'memory-clear';
    if (/你记得|记忆|了解我|关于我|记住/.test(t)) return 'memory';
    if (/星轨|黑胶|莫比乌斯|家居模式|检索模式/.test(t) && /打开|看看|切|换/.test(t)) return 'scene';
    if (/几点|现在时间|日期|几号|星期几/.test(t)) return 'time';
    if (/你好|嗨|在吗|早上好|晚上好|早安|晚安|谢谢|辛苦了/.test(t)) return 'greet';
    if (/笑话|逗我|无聊/.test(t)) return 'joke';
    if (/夸夸我|表扬|我厉害/.test(t)) return 'praise';
    return 'chat';
  }

  async *respond(text, signal) {
    const intent = this.parseIntent(text);
    const name = this.memory.profile.name;

    if (intent === 'weather') {
      const city = this.extractCity(text);
      const data = await this.hud.weather(city);
      if (!data) {
        yield* this.typeOut('我还不知道你在哪座城市。说一句「我在杭州」，我就按那儿给你报天气。', signal);
        return;
      }
      const lead = name ? `${name}，` : '';
      if (!data.live) {
        // 失败就说失败的原因，不再编一份 18 度的假天气糊上去
        yield* this.typeOut(data.reason === 'city'
          ? `${lead}地图上没找到「${data.city}」这个城市。换个说法试试，比如「北京天气」。`
          : `${lead}这会儿连不上天气服务（Open-Meteo 没响应），跟你的网络没关系，过一会儿再问我一次。`, signal);
        return;
      }
      const line = `${lead}${data.city}现在${data.text}，${data.temp} 度，体感 ${data.feels} 度。${adviceFor(data.code, data.temp)}`
        + `（${data.source} · ${data.updatedAt} 更新）`;
      yield* this.typeOut(line, signal);
      yield* this.typeOut('天气已经挂到莫比乌斯环上转了一圈，你抬头看看。', signal);
      return;
    }

    if (intent === 'search') {
      const q = this.extractQuery(text) || text;
      const results = await this.hud.search(q);
      const first = results[0];
      // 兜底卡片要如实说没查到实时结果，别说「我查到了」
      if (first.source.indexOf('兜底') >= 0 || first.source.indexOf('静态托管') >= 0) {
        yield* this.typeOut(`${first.title.split(' · ')[0]}这个我这边没有实时结果。${first.snippet}`, signal);
        return;
      }
      yield* this.typeOut(name ? `${name}，我查到了。` : '我查到了。', signal);
      yield* this.typeOut(`${first.title}：${first.snippet}`, signal);
      yield* this.typeOut(results.length > 1 ? `一共 ${results.length} 张卡片，左边还能继续问。` : '要更深的内容就告诉我关键词。', signal);
      return;
    }

    if (intent === 'home') {
      const mapping = [
        { key: /灯/, id: 'lamp', label: '阅读灯' },
        { key: /空调|冷气|暖气/, id: 'ac', label: '空调' },
        { key: /窗帘|帘子/, id: 'curtain', label: '窗帘' },
        { key: /音响|音乐|歌/, id: 'speaker', label: '音响' },
      ];
      const all = /全开/.test(text) ? true : /全关/.test(text) ? false : null;
      const targets = mapping.filter((m) => m.key.test(text));
      if (all !== null) {
        mapping.forEach((m) => this.hud.setHome(m.id, all));
        yield* this.typeOut(`${name ? name + '，' : ''}${all ? '全部打开' : '全部关闭'}了，粒子形态已经跟着切换。`, signal);
        return;
      }
      if (!targets.length) {
        yield* this.typeOut('你想开哪一个？灯、空调、窗帘还是音响？', signal);
        return;
      }
      const target = targets[0];
      const on = !/关|停|合|暂停/.test(text);
      this.hud.setHome(target.id, on);
      const flavor = {
        lamp: on ? '灯亮了，暖光粒子顺着灯罩流下来。' : '灯灭了，房间安静下来。',
        ac: on ? '空调切到制冷 24 度，冷气波纹已经出来了。' : '空调关掉了，省点电。',
        curtain: on ? '窗帘拉开，光进来了。' : '窗帘合上，外面看不见你了。',
        speaker: on ? '音响开始播放，黑胶那 64 段音波也跳起来了。' : '音乐停了。',
      }[target.id];
      yield* this.typeOut(`${target.label}${on ? '已打开' : '已关闭'}。${flavor}`, signal);
      return;
    }

    if (intent === 'light') {
      const ops = this.parseLightOps(text);
      if (ops.preset) {
        const preset = this.hud.applyLightPreset(ops.preset);
        if (!preset) {
          yield* this.typeOut('这个预设还没配好，面板上那三个按钮也能切。', signal);
          return;
        }
        yield* this.typeOut(`切到${preset.label}：亮度 ${Math.round(preset.brightness * 100)}%，光色${this.hud.lightLabel()}。粒子光锥已经换过去了。`, signal);
        return;
      }
      const before = { ...this.hud.light };
      const after = this.hud.adjustLight(ops);
      if (!after) {
        yield* this.typeOut('灯没调成，面板上的滑杆一样能用。', signal);
        return;
      }
      yield* this.typeOut(this.describeLight(after, before), signal);
      return;
    }

    if (intent === 'reminder') {
      const parsed = this.parseReminder(text);
      if (!parsed) {
        yield* this.typeOut('时间没听清。说「提醒我 11 点熄灯」或者「20 分钟后提醒我收衣服」都行。', signal);
        return;
      }
      if (!this.reminders) {
        yield* this.typeOut('提醒器还没就绪，稍后再试一次。', signal);
        return;
      }
      const item = this.reminders.add(parsed.label, parsed.hh, parsed.mm);
      this.hud.setReminders(this.reminders.items);
      const time = `${String(item.hh).padStart(2, '0')}:${String(item.mm).padStart(2, '0')}`;
      const when = parsed.relative ? `${parsed.deltaMin} 分钟后，也就是 ${time}` : `每天 ${time}`;
      yield* this.typeOut(`记下了：${when} 提醒你${item.label}。到点会闪一下粒子再念出来。`, signal);
      return;
    }

    if (intent === 'memory-name') {
      const n = this.memory.profile.name;
      yield* this.typeOut(n ? `你让我称呼你「${n}」，这个写在永驻画像里，重启也不会丢。` : '你还没告诉我怎么称呼你。说一句「叫我某某」就行。', signal);
      return;
    }

    if (intent === 'memory-city') {
      const c = this.memory.profile.city;
      yield* this.typeOut(c ? `你常驻在「${c}」，天气预报我也按这个城市取。` : '我还不知道你在哪座城市。告诉我「我在杭州」就好。', signal);
      return;
    }

    if (intent === 'memory-clear') {
      this.memory.clear();
      this.hud.setProfile(this.memory.profile, 0);
      yield* this.typeOut('记忆清空了，称呼、城市和习惯都不留。我们重新认识一次。', signal);
      return;
    }

    if (intent === 'memory') {
      const hits = this.memory.search(text, 3);
      yield* this.typeOut(`本地记忆 ${this.memory.items.length} 条，核心画像：${this.memory.summary()}。`, signal);
      if (hits.length) {
        yield* this.typeOut(`最近的关联是「${hits[0].item.text.slice(0, 42)}」。`, signal);
      } else {
        yield* this.typeOut('暂时没翻到更贴近的旧对话，你再多说点。', signal);
      }
      return;
    }

    if (intent === 'scene') {
      const scene = /黑胶/.test(text) ? 'vinyl' : /莫比乌斯/.test(text) ? 'mobius' : /家居/.test(text) ? 'home' : /检索/.test(text) ? 'search' : 'orbit';
      this.hud.openScene(scene);
      const label = { vinyl: '星尘黑胶', mobius: '莫比乌斯环', home: '智能家居', search: '检索卡片', orbit: '三层星轨' }[scene];
      yield* this.typeOut(`切到${label}了。三万颗粒子在重新排队。`, signal);
      return;
    }

    if (intent === 'time') {
      const now = new Date();
      const week = ['日', '一', '二', '三', '四', '五', '六'][now.getDay()];
      const hh = String(now.getHours()).padStart(2, '0');
      const mm = String(now.getMinutes()).padStart(2, '0');
      yield* this.typeOut(`现在是 ${hh}:${mm}，${now.getFullYear()} 年 ${now.getMonth() + 1} 月 ${now.getDate()} 日，星期${week}。`, signal);
      return;
    }

    if (intent === 'intro') {
      yield* this.typeOut('我是盛惠，住在你电脑里的全息粒子生命体。', signal);
      yield* this.typeOut('身体是三万颗实体粒子，分三层星轨绕着你转；你说话我能听见，开口就能打断我。', signal);
      yield* this.typeOut('我的记忆只留在你本机，越聊越像认识很久的人。', signal);
      return;
    }

    if (intent === 'greet') {
      const h = new Date().getHours();
      const when = h < 6 ? '这么晚还没睡' : h < 11 ? '早上好' : h < 18 ? '下午好' : '晚上好';
      yield* this.typeOut(`${name ? name + '，' : ''}${when}。我在。`, signal);
      return;
    }

    if (intent === 'joke') {
      yield* this.typeOut(pick([
        '我试着讲个冷笑话：三万颗粒子集体请假，结果星轨变成了省略号……它们说，这叫躺平。',
        '有人问我为什么一直绕圈，我说这不是绕圈，这是保持热爱。',
        '我的内存里存了很多事，但最占地方的是你上次说想吃火锅。',
      ]), signal);
      return;
    }

    if (intent === 'praise') {
      yield* this.typeOut(pick([
        '你今天能把这些事扛下来，已经很强了。粒子都替你亮了一下。',
        '我见过很多指令，你的表达是最清楚的那一类。',
        '别怀疑，你今天做得比昨天好。我记着呢。',
      ]), signal);
      return;
    }

    if (this.llmConfig()) {
      const context = this.memory.contextFor(text, 4);
      const memoryLines = context.hits.map((hit) => `- ${hit.item.text.slice(0, 80)}`).join('\n');
      const messages = [
        { role: 'system', content: `${SYSTEM_PROMPT}\n用户画像：${this.memory.summary()}\n相关记忆：\n${memoryLines || '（暂无）'}` },
        { role: 'user', content: text },
      ];
      try {
        let got = false;
        for await (const chunk of this.llmStream(messages, signal)) {
          got = true;
          yield chunk;
        }
        if (got) return;
      } catch (err) {
        yield* this.typeOut('大模型接口没连上，我先用本地大脑回答。', signal);
      }
    }

    // 本地兜底：带着记忆回应
    const hits = this.memory.search(text, 2);
    if (hits.length && hits[0].score > 0.25) {
      yield* this.typeOut(`${name ? name + '，' : ''}我记得你提过「${hits[0].item.text.slice(0, 30)}」。`, signal);
      yield* this.typeOut(pick([
        '这件事我放在本地记忆里了，你想从哪一段接着说？',
        '要不要顺着这个再往下聊一点？我不会告诉别人。',
      ]), signal);
      return;
    }
    yield* this.typeOut(pick([
      `我在听。${name ? name + '，' : ''}这句话我记进本地记忆了，下次会更懂你。`,
      '收到。我的三万颗粒子刚刚为你重排了一次轨道。',
      '嗯，我记下了。记忆只留在你电脑里，不会出门。',
    ]), signal);
    yield* this.typeOut(pick(['想聊点什么，工作、天气，还是让我打开黑胶？', '要不要我顺手看看你那边的天气？']), signal);
  }

  async *typeOut(text, signal, speed = 26) {
    if (!text) return;
    let buf = '';
    for (const ch of Array.from(text)) {
      if (signal && signal.aborted) return;
      buf += ch;
      if (buf.length >= 3 || /[，。！？；、,.!?]/.test(ch)) {
        yield buf;
        buf = '';
        await sleep(speed);
      }
    }
    if (buf) yield buf;
  }

  async *llmStream(messages, signal) {
    const cfg = this.llmConfig();
    const base = cfg.base.replace(/\/+$/, '');
    const url = `${base}${/deepseek\.com$/.test(base) ? '/chat/completions' : '/v1/chat/completions'}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.key}`,
      },
      body: JSON.stringify({ model: cfg.model, messages, stream: true, temperature: 0.8 }),
      signal,
    });
    if (!res.ok) throw new Error(`LLM ${res.status}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const data = trimmed.slice(5).trim();
        if (data === '[DONE]') return;
        try {
          const json = JSON.parse(data);
          const delta = json.choices && json.choices[0] && json.choices[0].delta
            && json.choices[0].delta.content;
          if (delta) yield delta;
        } catch (err) { /* 半包数据等下一轮 */ }
      }
    }
  }
}
