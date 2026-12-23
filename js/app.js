// 盛惠 · 主控：把粒子、状态、语音、记忆和 HUD 串起来

import { ParticleEngine } from './engine.js';
import { Stage } from './stage.js';
import { Voice, VOICE_PROFILES } from './voice.js';
import { Memory } from './memory.js';
import { Brain } from './brain.js';
import { Hud } from './hud.js';
import { Gesture } from './gesture.js';
import { Reminders } from './reminder.js';

const $ = (sel) => document.querySelector(sel);

// 桌面版默认走同源声线代理（不写死端口）；设置里能看到、可清空，清空后不再自动填回。
const TTS_DESKTOP_DEFAULT = (() => {
  if (!window.__shenghuiDesktop || !/^https?:$/.test(location.protocol)) return '';
  return location.origin + '/api/tts';
})();
if (TTS_DESKTOP_DEFAULT && localStorage.getItem('axuan.tts') === null
  && localStorage.getItem('axuan.tts.cleared') !== '1') {
  localStorage.setItem('axuan.tts', TTS_DESKTOP_DEFAULT);
}

const memory = new Memory();
const stage = new Stage();
const hud = new Hud();
const voice = new Voice();
// 云端声线失效时只静默更新状态文字，不弹错误提示，播放自动回落到系统声线
voice.onLocalState = (ok) => hud.setVoiceMode(ok ? voice.voiceMode : '系统声线');
const reminders = new Reminders();
const brain = new Brain({ memory, hud, reminders });
const gesture = new Gesture();
const sessionStart = performance.now();

let engine = null;
try {
  engine = new ParticleEngine($('#gl'), 30000);
  hud.setParticleCount(engine.count);
} catch (err) {
  const panel = document.createElement('div');
  panel.style.cssText = 'position:fixed;inset:0;z-index:99;display:grid;place-items:center;padding:40px;'
    + 'background:#04070f;color:#9fe9ff;font-size:14px;line-height:1.9;text-align:center';
  panel.textContent = `盛惠的粒子引擎启动失败：${err.message}。请用 Chrome / Edge 等支持 WebGL2 的浏览器打开。`;
  document.body.appendChild(panel);
  throw err;
}

/* ---------------- 场景 / 状态 ---------------- */
hud.onScene = (name) => stage.setScene(name);
hud.onHomeChange = (mode, level) => stage.setHome(mode, level);
hud.onStatePick = (name) => stage.setState(name);
stage.on('state', (name) => hud.setState(name));
stage.on('morphDone', () => hud.setMorphLabel('已就位'));

hud.setProfile(memory.profile, memory.items.length);
hud.setState('idle');
// 天气默认城市跟着永驻画像走：用户说过「我在杭州」，就不用再问一次
hud.defaultCity = () => memory.profile.city;

/* ---------------- 台灯灯光：HUD ↔ 粒子 ---------------- */
function applyStageLight(light, rgb) {
  stage.setLight({ power: light.on ? light.brightness : 0.08, color: rgb });
}

hud.onLightChange = (light, rgb) => applyStageLight(light, rgb);
hud.setHome('lamp', hud.light.on, true);         // 沿用上次的开关状态，不切场景
stage.setHome(0, hud.light.on ? 1 : 0);
applyStageLight(hud.light, hud.lightRGB());

/* ---------------- 宿舍提醒器 ---------------- */
hud.onReminderRemove = (id) => {
  reminders.remove(id);
  hud.setReminders(reminders.items);
  hud.toast('这条提醒已删除');
};

hud.onLightsOutChange = (minutes) => {
  reminders.setLightsOut(minutes);
  const hh = String(Math.floor(minutes / 60)).padStart(2, '0');
  const mm = String(minutes % 60).padStart(2, '0');
  hud.toast(`熄灯时间改成 ${hh}:${mm}`);
};

hud.setReminders(reminders.items);
reminders.on('countdown', ({ remainingMs, time }) => hud.setCountdown(remainingMs, time));
reminders.on('fire', ({ label, time }) => {
  engine.kickPulse();
  hud.toast(`${time} · ${label}`);
  hud.addMsg('system', `提醒：${label}（${time}）`);
  voice.speak(`${time}，${label}`);
  if (stage.target !== 'listening') stage.setState('speaking');
});
reminders.start();

/* ---------------- 画质档位：高画质 3 万 / 流畅 1.8 万 ---------------- */
// 界面上的「3 万粒子」始终是上限与宣传值，切到流畅只改实际绘制数量。
const QUALITY_PRESETS = { high: 30000, smooth: 18000 };
let qualityMode = 'high';
let qualityAuto = true;      // 自动降档后仍允许帧率恢复时自动升回
let autoDownAt = 0;

function syncQualityBtn() {
  $('#qualityBtn').textContent = qualityMode === 'high' ? '画质：高画质' : '画质：流畅';
}

function applyQuality(mode, auto) {
  if (!(mode in QUALITY_PRESETS) || mode === qualityMode) return;
  qualityMode = mode;
  engine.setCount(QUALITY_PRESETS[mode]);
  syncQualityBtn();
  if (mode === 'smooth') {
    hud.toast(auto ? '帧率偏低 · 已自动切到流畅模式' : '已切到流畅模式 · 1.8 万粒子');
  } else {
    hud.toast(auto ? '帧率已恢复 · 回到高画质 3 万粒子' : '已切回高画质 · 3 万粒子');
  }
}

syncQualityBtn();

$('#qualityBtn').addEventListener('click', () => {
  qualityAuto = false;
  applyQuality(qualityMode === 'high' ? 'smooth' : 'high', false);
});

/* ---------------- 语音 ---------------- */
let runId = 0;
let activeController = null;
let assistantMsg = null;
let assistantText = '';
let speakBuffer = '';
let lastBargeAt = 0;

function abortRun(markInterrupted) {
  runId += 1;
  if (activeController) {
    activeController.abort();
    activeController = null;
  }
  voice.cancel();
  speakBuffer = '';
  if (markInterrupted && assistantText) {
    hud.updateMsg(assistantMsg, `${assistantText} …`);
  }
}

voice.onSpeechStart = () => {
  if (stage.target !== 'speaking' || !voice.isSpeaking) stage.setState('listening');
};

voice.onSpeechEnd = () => {
  if (stage.target === 'listening') stage.setState('idle');
  hud.setInterim('');
};

voice.onInterim = (text) => hud.setInterim(text);

voice.onBargeIn = ({ latency }) => {
  lastBargeAt = performance.now();
  abortRun(true);
  stage.setState('listening');
  hud.flashInterrupt(latency);
  hud.setLatency(latency);
  hud.addMsg('system', '检测到你插话 · 已停声');
  hud.toast(`打断成功：${latency} ms`);
  hud.setInterim('');
};

voice.onFinal = (text) => {
  hud.setInterim('');
  handleUser(text);
};

voice.onSpeakEnd = () => {
  if (performance.now() - lastBargeAt < 700) return;
  if (stage.target === 'speaking') stage.setState(voice.userSpeaking ? 'listening' : 'idle');
};

voice.onASRError = (code) => {
  hud.toast(code === 'not-allowed' ? '没有麦克风权限，先用文字聊' : `语音转写不可用（${code}），可以打字`);
};

voice.onSpeakStart = () => {
  if (stage.target !== 'listening') stage.setState('speaking');
};

/* ---------------- 主对话流水线 ---------------- */
function pumpSpeech(final = false) {
  const punct = /[。！？!?；;\n]/;
  let match = punct.exec(speakBuffer);
  while (match) {
    const piece = speakBuffer.slice(0, match.index + 1).trim();
    speakBuffer = speakBuffer.slice(match.index + 1);
    if (piece) voice.speak(piece);
    match = punct.exec(speakBuffer);
  }
  if ((final || speakBuffer.length > 42) && speakBuffer.trim()) {
    voice.speak(speakBuffer.trim());
    speakBuffer = '';
  }
}

async function handleUser(text) {
  const clean = (text || '').trim();
  if (!clean) return;

  abortRun(false);
  const run = ++runId;
  const controller = new AbortController();
  activeController = controller;

  hud.addMsg('user', clean);
  memory.add(clean, 'user', 0.2);
  const changed = memory.extractProfile(clean);
  if (changed.length && memory.items.length) {
    memory.items[memory.items.length - 1].importance = 0.85;
    memory.save();
  }
  hud.setProfile(memory.profile, memory.items.length);
  if (changed.length) hud.toast(`永驻画像已更新：${changed.join(' · ')}`);

  stage.setState('thinking');
  hud.setMorphLabel('思考中');

  assistantText = '';
  assistantMsg = hud.addMsg('assistant', '…');
  speakBuffer = '';
  let first = true;

  try {
    for await (const chunk of brain.respond(clean, controller.signal)) {
      if (run !== runId) return;
      assistantText += chunk;
      hud.updateMsg(assistantMsg, assistantText);
      speakBuffer += chunk;
      pumpSpeech();
      if (first) {
        first = false;
        stage.setState('speaking');
      }
    }
  } catch (err) {
    if (err.name !== 'AbortError') {
      hud.updateMsg(assistantMsg, `${assistantText}（接口异常：${err.message}）`);
      hud.toast(`大脑接口异常：${err.message}`);
    }
    return;
  } finally {
    if (run === runId) {
      pumpSpeech(true);
      if (assistantText.trim()) memory.add(assistantText.trim(), 'assistant');
      hud.setProfile(memory.profile, memory.items.length);
      activeController = null;
      hud.setMorphLabel('已就位');
      if (!voice.isSpeaking) stage.setState(voice.userSpeaking ? 'listening' : 'idle');
    }
  }
}

/* ---------------- 电脑状态（仅浏览器可见信息） ---------------- */
function formatSession(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)} 分 ${String(total % 60).padStart(2, '0')} 秒`;
}

async function collectSystemInfo() {
  const rows = [];
  try {
    const gl = engine.gl;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    const vendor = ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
    rows.push(['GPU 渲染器', renderer || '浏览器未开放']);
    rows.push(['GPU 厂商', vendor || '浏览器未开放']);
  } catch (err) {
    rows.push(['GPU 渲染器', '浏览器未开放']);
  }
  rows.push(['CPU 逻辑核心', navigator.hardwareConcurrency ? `${navigator.hardwareConcurrency} 线程` : '浏览器未开放']);
  rows.push(['设备内存', navigator.deviceMemory ? `≥ ${navigator.deviceMemory} GB` : '浏览器未开放']);
  try {
    if (navigator.getBattery) {
      const battery = await navigator.getBattery();
      rows.push(['电池', `${Math.round(battery.level * 100)}%${battery.charging ? ' · 充电中' : ''}`]);
    } else {
      rows.push(['电池', '浏览器未开放']);
    }
  } catch (err) {
    rows.push(['电池', '浏览器未开放']);
  }
  const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  rows.push(['网络类型', conn
    ? `${conn.effectiveType || '未知'}${conn.downlink ? ` · 下行约 ${conn.downlink} Mb/s` : ''}${conn.saveData ? ' · 省流' : ''}`
    : '浏览器未开放']);
  rows.push(['屏幕分辨率', `${screen.width} × ${screen.height}`]);
  rows.push(['设备像素比', String(window.devicePixelRatio || 1)]);
  rows.push(['渲染帧率', `${Math.round(hud.fps || 0)} FPS`]);
  rows.push(['粒子数', engine.count.toLocaleString('en-US')]);
  rows.push(['画质档位', `${Math.round(engine.pixelScale * 100)}%`]);
  rows.push(['会话时长', formatSession(performance.now() - sessionStart)]);
  return rows;
}

/* ---------------- 麦克风 / 声线 ---------------- */
$('#micBtn').addEventListener('click', async () => {
  if (voice.micOn) {
    voice.disableMic();
    hud.setMic(false);
    hud.toast('麦克风已关闭');
    return;
  }
  try {
    await voice.enableMic();
    hud.setMic(true, voice.vadMode === 'worklet' ? '监听中 · Worklet' : '监听中');
    hud.toast(voice.asrSupported ? '麦克风已开启，随时可以插话' : '麦克风已开启；此浏览器不支持语音转写，请用文字输入');
  } catch (err) {
    hud.toast(`麦克风开启失败：${err.message}`);
  }
});

/* ---------------- 摄像头手势 ---------------- */
$('#gestureBtn').addEventListener('click', async () => {
  if (gesture.active) {
    gesture.disable();
    hud.setGesture(false);
    hud.toast('手势识别已关闭');
    return;
  }
  hud.setGesture(false, '正在启动…');
  try {
    await gesture.enable();
    hud.setGesture(true);
    hud.toast('手势识别已开启 · 画面只在本地推理');
  } catch (err) {
    hud.setGesture(false);
    hud.toast(`手势不可用：${err.message}；按钮和键盘照常可用`);
  }
});

gesture.on('status', ({ active }) => hud.setGesture(active));
gesture.on('error', (err) => hud.toast(`手势帧处理异常：${err.message}`));
gesture.on('preview', ({ label }) => hud.toast(`手势预览：${label}`));

gesture.on('gesture', (name) => {
  switch (name) {
    case 'openPalm':
      hud.toast('✋ 张开手掌 · 已唤醒');
      handleUser('你好');
      break;
    case 'fist':
      abortRun(true);
      stage.setState('idle');
      hud.toast('✊ 握拳 · 已停声并回到待机');
      break;
    case 'victory': {
      const order = ['orbit', 'weather', 'search', 'home', 'vinyl', 'mobius'];
      const next = order[(order.indexOf(stage.scene) + 1) % order.length];
      hud.openScene(next);
      if (next === 'weather' && !hud.lastWeather) hud.weather();
      hud.toast(`✌️ 剪刀手 · 形态切到${$('#sceneName').textContent}`);
      break;
    }
    case 'ok': {
      const input = $('#chatInput');
      const value = input.value.trim();
      if (!value) {
        hud.toast('👌 已确认 · 输入框还是空的');
        return;
      }
      input.value = '';
      handleUser(value);
      hud.toast('👌 OK 手势 · 已发送');
      break;
    }
    case 'thumbsUp':
      engine.kickPulse();
      hud.toast('👍 竖大拇指 · 今天的状态很适合做演示');
      break;
    case 'digit1': {
      const input = $('#chatInput');
      const keyword = input.value.trim() || '人工智能';
      input.value = '';
      hud.toast(`☝️ 数字 1 · 搜索「${keyword}」`);
      hud.openScene('search');
      hud.search(keyword);
      break;
    }
    case 'digit3':
      hud.toast('3️⃣ 数字 3 · 查天气');
      hud.weather();
      break;
    case 'digit4':
      hud.toast('4️⃣ 数字 4 · 电脑状态');
      collectSystemInfo()
        .then((rows) => hud.renderSystem(rows))
        .catch(() => hud.toast('电脑状态读取失败'));
      break;
    case 'clap':
      engine.kickPulse();
      hud.toast('👏 检测到鼓掌 · 盛惠已醒来');
      handleUser('你好呀');
      break;
    default:
      break;
  }
});

document.querySelectorAll('.voice-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.voice-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    voice.setProfile(btn.dataset.voice);
    hud.setVoiceMode(VOICE_PROFILES[btn.dataset.voice].label);
    hud.toast(`声线已切到：${VOICE_PROFILES[btn.dataset.voice].label}`);
  });
});

$('#voiceTest').addEventListener('click', () => {
  const samples = {
    elite: '我是盛惠，精英男声已经上线，随时听候指令。',
    cinema: '夜色很好，故事可以开始了。',
    friday: '收到，我马上把这件事处理掉。',
    sweet: '我是盛惠，温柔女声已经就绪，今天辛苦你了。',
    youth: '我是盛惠，少年感声线已上线，随时出发。',
  };
  voice.cancel();
  stage.setState('speaking');
  voice.speak(samples[voice.profileId]);
});

/* ---------------- 输入 ---------------- */
$('#sendBtn').addEventListener('click', () => {
  const input = $('#chatInput');
  const value = input.value.trim();
  if (!value) return;
  input.value = '';
  handleUser(value);
});

$('#chatInput').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.isComposing) {
    event.preventDefault();
    $('#sendBtn').click();
  }
});

$('#ttsStop').addEventListener('click', () => {
  abortRun(true);
  stage.setState('idle');
  hud.toast('已停止发声');
});

/* ---------------- 记忆面板 ---------------- */
$('#memExport').addEventListener('click', () => {
  const blob = new Blob([memory.exportJSON()], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `盛惠记忆-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
  hud.toast('记忆已导出到本机下载目录');
});

$('#memClear').addEventListener('click', () => {
  if (!window.confirm('清空全部本地记忆与核心画像？此操作不可撤销。')) return;
  memory.clear();
  hud.setProfile(memory.profile, memory.items.length);
  hud.toast('本地记忆已清空');
});

/* ---------------- 黑胶音源 ---------------- */
$('#vinylMic').addEventListener('click', () => {
  voice.demoBeat = false;
  hud.setVinylSource('音源：麦克风');
  hud.openScene('vinyl');
  if (!voice.micOn) $('#micBtn').click();
});

$('#vinylDemo').addEventListener('click', () => {
  voice.demoBeat = true;
  hud.setVinylSource('音源：演示节拍');
  hud.openScene('vinyl');
});

/* ---------------- 可选大模型 / 本地 TTS ---------------- */
const llmSaved = (() => {
  try { return JSON.parse(localStorage.getItem('axuan.llm') || 'null') || {}; } catch (err) { return {}; }
})();
$('#settingsBase').value = llmSaved.base || '';
$('#settingsModel').value = llmSaved.model || '';
$('#settingsKey').value = llmSaved.key || '';
$('#settingsTts').value = localStorage.getItem('axuan.tts') || '';

$('#settingsSave').addEventListener('click', () => {
  const cfg = {
    base: $('#settingsBase').value.trim(),
    model: $('#settingsModel').value.trim(),
    key: $('#settingsKey').value.trim(),
  };
  if (cfg.key && cfg.base && cfg.model) {
    localStorage.setItem('axuan.llm', JSON.stringify(cfg));
    hud.toast('大模型配置已保存，下一轮对话生效');
  } else {
    localStorage.removeItem('axuan.llm');
    hud.toast('已清空大模型配置，回到本地大脑');
  }
  const tts = $('#settingsTts').value.trim();
  if (tts) {
    localStorage.setItem('axuan.tts', tts);
    localStorage.removeItem('axuan.tts.cleared');
    voice.localEndpoint = tts;
    voice.localFailAt = 0;  // 新地址，允许立即探测
    hud.setVoiceMode('正在检测声线…');
    // 实测 /health 通过才宣布接入，失败则安静使用系统声线
    voice.probeLocal().then((ok) => {
      hud.setVoiceMode(voice.voiceMode);
      hud.toast(ok ? '合成声线已接入' : '已使用系统声线');
    });
  } else {
    localStorage.removeItem('axuan.tts');
    localStorage.setItem('axuan.tts.cleared', '1');
    voice.localEndpoint = '';
    voice.localAvailable = false;
    hud.setVoiceMode('系统声线');
  }
});

// 点"天气"时顺手把实时数据取回来
document.querySelectorAll('.scene-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (btn.dataset.scene === 'weather' && !hud.lastWeather) {
      hud.weather();
    }
  });
});

/* ---------------- 指针 / 快捷键 ---------------- */
window.addEventListener('pointermove', (event) => {
  engine.pointer.x = (event.clientX / window.innerWidth) * 2 - 1;
  engine.pointer.y = -((event.clientY / window.innerHeight) * 2 - 1);
});

$('#stage').addEventListener('pointerdown', () => engine.kickPulse());

const SCENE_KEYS = { q: 'orbit', w: 'weather', e: 'search', r: 'home', t: 'vinyl', y: 'mobius' };

window.addEventListener('keydown', (event) => {
  const tag = document.activeElement && document.activeElement.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  const key = event.key.toLowerCase();
  if (key === 'v') {
    $('#micBtn').click();
    return;
  }
  if (key === 'escape') {
    abortRun(true);
    stage.setState('idle');
    return;
  }
  if (['1', '2', '3', '4'].includes(key)) {
    stage.setState(['idle', 'listening', 'thinking', 'speaking'][Number(key) - 1]);
    return;
  }
  if (SCENE_KEYS[key]) {
    hud.openScene(SCENE_KEYS[key]);
  }
});

/* ---------------- 渲染主循环 ---------------- */
let last = performance.now();
let fpsAcc = 0;
let fpsFrames = 0;
let fpsShownAt = 0;
let qualityAt = performance.now();
let lowSince = 0;       // 连续低帧率起点
let stableSince = 0;    // 连续高帧率起点（升档要连续 5 秒）

function frame(now) {
  const dt = Math.min(0.06, Math.max(0.001, (now - last) / 1000));
  last = now;
  const time = now / 1000;

  voice.tick(dt);
  stage.setAudio(voice.level);
  stage.update(dt);

  engine.updatePulse(dt);
  engine.setBands(voice.sampleBands());
  engine.render(stage.frame(time));

  hud.paintBands(engine.bands);
  hud.setAudio(stage.audio);

  fpsAcc += dt;
  fpsFrames += 1;
  if (now - fpsShownAt > 500) {
    const fps = fpsFrames / fpsAcc;
    hud.setFps(fps);
    fpsAcc = 0;
    fpsFrames = 0;
    fpsShownAt = now;

    // 自适应分辨率 + 粒子数：低帧率降档；升档必须连续 5 秒高帧率
    if (fps < 45) { if (!lowSince) lowSince = now; } else { lowSince = 0; }
    if (fps > 58) { if (!stableSince) stableSince = now; } else { stableSince = 0; }
    const stable5s = stableSince > 0 && now - stableSince > 5000;

    if (fps < 50 && engine.pixelScale > 0.5 && now - qualityAt > 1800) {
      engine.pixelScale = Math.max(0.5, engine.pixelScale - 0.16);
      engine.resize();
      qualityAt = now;
      stableSince = 0;
    } else if (stable5s && engine.pixelScale < 1 && now - qualityAt > 1800) {
      engine.pixelScale = Math.min(1, engine.pixelScale + 0.08);
      engine.resize();
      qualityAt = now;
      stableSince = 0;
    }

    // 连续 2 秒低于 45fps 就把实际绘制的粒子降到 1.8 万；降档 20 秒后且连续 5 秒高帧率才升回
    if (qualityAuto && qualityMode === 'high' && lowSince > 0 && now - lowSince > 2000) {
      autoDownAt = now;
      applyQuality('smooth', true);
      lowSince = 0;
    } else if (qualityAuto && qualityMode === 'smooth' && stable5s && now - autoDownAt > 20000) {
      applyQuality('high', true);
      stableSince = 0;
    }
  }

  requestAnimationFrame(frame);
}

window.addEventListener('resize', () => engine.resize());
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) last = performance.now();
});

/* ---------------- 开场 ---------------- */
hud.addMsg('assistant', '我是盛惠。三万颗粒子已经就位——说「叫我某某」「我在杭州」，或者直接问我天气。');
const voiceHintIdle = TTS_DESKTOP_DEFAULT
  ? '云端合成声线：云健 / 云野 / 晓晓，需联网；断网或服务不可用时自动回落到系统声线。'
  : '当前为系统声线：浏览器内置合成，离线可用；在下方「语言模型接入」里填声线服务地址即可切换。';
const voiceHintReady = TTS_DESKTOP_DEFAULT
  ? '云端合成声线已就绪：云健 / 云野 / 晓晓；断网时自动回落到系统声线。'
  : '声线服务已接入，会优先走合成声线。';
hud.setVoiceMode('系统声线');
$('#voiceHint').textContent = voiceHintIdle;
// 启动时静默探测一次：只有实测通过才切换界面，不信任 localStorage 里的旧地址
if (voice.localEndpoint) {
  voice.probeLocal().then((ok) => {
    hud.setVoiceMode(voice.voiceMode);
    if (ok) $('#voiceHint').textContent = voiceHintReady;
  });
}
// 本地服务失败后按退避周期重试，服务晚启动也能自动接上
const localRetryTimer = setInterval(() => {
  if (!voice.shouldRetryLocal()) return;
  voice.probeLocal().then((ok) => {
    if (ok) {
      hud.setVoiceMode(voice.voiceMode);
      $('#voiceHint').textContent = voiceHintReady;
      hud.toast('合成声线已恢复');
    }
  });
}, 10000);
hud.setLatency(0);
requestAnimationFrame(frame);

// 方便赛后调试
window.__axuan = { engine, stage, voice, memory, brain, hud, gesture, reminders, handleUser };
