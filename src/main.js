// 盛惠桌面版 · 主进程
// 独立窗口，不依赖浏览器、不依赖 Python、不访问外网加载应用资源。
'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { app, BrowserWindow, Menu, Tray, nativeImage, shell, session, ipcMain, dialog, screen, powerSaveBlocker, globalShortcut } = require('electron');

// __dirname 永远指向 ...\axuan-app\src（由 package.json 的 main: "src/main.js" 决定），
// 所以图标等资源以 APP_ROOT 为基准定位；不依赖进程当前工作目录。
const APP_ROOT = path.resolve(__dirname, '..'); // ...\axuan-app\src -> axuan-app
const RES_DIR = APP_ROOT;
const WEB_ROOT = process.env.SHENGHUI_WEB_ROOT || APP_ROOT;
const PRELOAD = path.join(__dirname, 'preload.js');
const ICON_PATH = path.join(RES_DIR, 'axuan.ico');
const FALLBACK_ICON_PATH = path.join(APP_ROOT, 'assets', 'icon-256.png');

const { startStaticServer } = require('./server.js');

const state = {
  server: null,
  port: 0,
  baseUrl: '',
  win: null,
  tray: null,
  quitting: false,
  psBlocker: 0,
  shortcuts: [],
  gpu: {},
  lastError: '',
  visibleLogged: false,
};
state.lastError = '';
const isDebug = process.env.SHENGHUI_DESKTOP_DEBUG === '1';
const smokeMode = process.env.SHENGHUI_DESKTOP_SMOKE === '1';

/* ---------------- 调试日志 ---------------- */
function log(...args) {
  if (!isDebug) return;
  try {
    const line = `[${new Date().toISOString()}] ` + args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
    const logPath = path.join(app.getPath('userData'), 'desktop.log');
    fs.appendFileSync(logPath, line + '\n');
  } catch {
    /* 日志失败不影响主流程 */
  }
}

function print(...args) {
  try {
    // eslint-disable-next-line no-console
    console.log('[shenghui]', ...args);
  } catch {
    /* ignore */
  }
  log(...args);
}

/* ---------------- 路径与资源 ---------------- */
function resolveHtmlRoot() {
  const candidates = [
    WEB_ROOT,
    path.join(APP_ROOT, 'web'),
    path.join(RES_DIR, 'web'),
    APP_ROOT,
  ];
  for (const dir of candidates) {
    try {
      if (fs.statSync(path.join(dir, 'index.html')).isFile()) return dir;
    } catch {
      /* try next */
    }
  }
  return candidates[0];
}

function iconFilePath() {
  const candidates = [ICON_PATH, FALLBACK_ICON_PATH, path.join(RES_DIR, 'assets', 'shenghui.ico')];
  for (const p of candidates) {
    try {
      if (fs.statSync(p).isFile()) return p;
    } catch {
      /* next */
    }
  }
  return null;
}

function loadWindowIcon() {
  const p = iconFilePath();
  if (!p) return undefined;
  try {
    const img = nativeImage.createFromPath(p);
    return img.isEmpty() ? undefined : img;
  } catch {
    return undefined;
  }
}

/* ---------------- GPU 与渲染设置 ---------------- */
function detectGpuInfo() {
  try {
    const info = app.getGPUInfo('basic');
    return info && typeof info.then === 'function' ? info : Promise.resolve(info || {});
  } catch {
    return Promise.resolve({});
  }
}

// 必须在 app ready 之前调用（见文件末尾，与 requestSingleInstanceLock 同一层）。
function tuneRendering() {
  // 让 WebGL 用真正的独立显卡（NVIDIA/AMD）渲染；Electron 原生支持 GPU 加速。
  app.commandLine.appendSwitch('ignore-gpu-blocklist');
  app.commandLine.appendSwitch('enable-gpu-rasterization');
  app.commandLine.appendSwitch('enable-zero-copy');
  // 注意：不要加 --disable-frame-rate-limit。加上之后 rAF 不再跟随屏幕垂直同步，
  // 实测（Iris Xe 真机）会跑到约 1000fps，3 万粒子的全屏通道每秒画 1000 遍，
  // 主线程任务占比 86%、样式重算 1085 次/秒，整台机器像卡住一样；
  // 去掉后 rAF 锁回 144Hz，帧间隔稳定 6.9ms、零掉帧。
  // 本机同时有核显和独显时，Chromium 默认可能选核显（省电）。实测：
  //  - 不加标志：WebGL 落在 Intel Iris Xe（ANGLE D3D11）
  //  - 加 --force_high_performance_gpu：WebGL 落在 NVIDIA RTX 3060（ANGLE D3D11）
  // 因此默认请求高性能 GPU；用户可用 SHENGHUI_GPU=low-power 或 default 覆盖。
  const gpuPref = (process.env.SHENGHUI_GPU || 'high').toLowerCase();
  if (gpuPref === 'high') {
    app.commandLine.appendSwitch('force_high_performance_gpu');
  } else if (gpuPref === 'low-power' || gpuPref === 'low') {
    app.commandLine.appendSwitch('force_low_power_gpu');
  }
  // 如驱动不支持 DX11，可用 SHENGHUI_ANGLE=gl / vulkan / swiftshader 覆盖。
  const angle = process.env.SHENGHUI_ANGLE;
  if (angle) app.commandLine.appendSwitch('use-angle', angle);
}

/* ---------------- 窗口 ---------------- */
function createWindow(restoreBounds) {
  const icon = loadWindowIcon();

  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    // 使用系统原生标题栏：保证有独立的“最小化/最大化/关闭”按钮、可拖动、可贴靠。
    // 页面自身的 .topbar 会自然排在标题栏下方，不会和系统按钮重叠。
    title: '盛惠 SHENGHUI',
    backgroundColor: '#070910',
    icon: icon || undefined,
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
      spellcheck: false,
    },
    ...(restoreBounds ? { ...restoreBounds } : {}),
  });
  state.win = win;

  // 用会话级权限处理：摄像头/麦克风在受控的本地应用内放行
  win.webContents.session.setPermissionRequestHandler((_wc, permission, callback, details) => {
    const allowed = new Set(['media', 'audioCapture', 'videoCapture', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen']);
    log('permission request', permission, details && details.requestingUrl, allowed.has(permission) ? 'ALLOW' : 'DENY');
    callback(allowed.has(permission));
  });
  win.webContents.session.setPermissionCheckHandler((_wc, permission) => {
    const allowed = new Set(['media', 'audioCapture', 'videoCapture', 'fullscreen']);
    return allowed.has(permission);
  });

  // 外部链接（http/https 非本地）交给系统浏览器；本地地址留在应用内
  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      const local = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
      if (local) {
        return { action: 'allow', overrideBrowserWindowOptions: { width: 1100, height: 760 } };
      }
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        shell.openExternal(url).catch(() => {});
      }
      return { action: 'deny' };
    } catch {
      return { action: 'deny' };
    }
  });
  win.webContents.on('will-navigate', (event, url) => {
    try {
      const parsed = new URL(url);
      const local = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
      if (!local && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
        event.preventDefault();
        shell.openExternal(url).catch(() => {});
      }
    } catch {
      /* ignore */
    }
  });

  win.webContents.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    state.lastError = `did-fail-load ${code} ${desc} ${url}`;
    print('page failed to load', code, desc, url, isMainFrame);
  });
  win.webContents.on('render-process-gone', (_e, details) => {
    print('renderer gone', details && details.reason);
    if (!state.quitting) {
      setTimeout(() => {
        try {
          win.reload();
        } catch {
          /* ignore */
        }
      }, 600);
    }
  });
  win.webContents.on('unresponsive', () => print('window unresponsive'));
  win.webContents.on('console-message', (event, legacyLevel, legacyMessage, legacyLine, legacySource) => {
    // Electron >= 35 传参对象 { level: 'info'|'warn'|'error', message, lineNumber, sourceId }
    let level = legacyLevel;
    let message = legacyMessage;
    let line = legacyLine;
    let sourceId = legacySource;
    if (event && typeof event === 'object' && typeof event.message === 'string') {
      message = event.message;
      line = event.lineNumber;
      sourceId = event.sourceId;
      level = event.level === 'error' ? 2 : event.level === 'warning' || event.level === 'warn' ? 1 : 0;
    }
    if (level >= 2 && message) log('console', level, String(message).slice(0, 300), `${sourceId}:${line}`);
  });

  if (process.env.SHENGHUI_DESKTOP_SMOKE === '1') win.setSkipTaskbar(true);
  win.once('ready-to-show', () => {
    if (process.env.SHENGHUI_DESKTOP_SMOKE === '1') return; // 冒烟测试不弹窗打扰桌面
    win.show();
    win.focus();
    state.visibleLogged = true;
  });

  win.on('close', (event) => {
    if (!state.quitting && process.env.SHENGHUI_DESKTOP_SMOKE !== '1') {
      // 关闭窗口时保留托盘；真正退出用托盘菜单或 Ctrl+Shift+Q
      event.preventDefault();
      win.hide();
    }
  });
  win.on('closed', () => {
    state.win = null;
  });

  win.webContents.loadURL(state.baseUrl).catch((err) => {
    state.lastError = String(err && err.message ? err.message : err);
    print('loadURL error', state.lastError);
  });
  return win;
}

/* ---------------- 托盘与菜单 ---------------- */
function sendCommand(cmd) {
  if (state.win && !state.win.isDestroyed()) {
    if (!state.win.isVisible()) {
      state.win.show();
      state.win.focus();
    }
    state.win.webContents.send('desktop:command', cmd);
  }
}

function buildAppMenu() {
  const template = [
    {
      label: '盛惠',
      submenu: [
        {
          label: '回到主窗口',
          accelerator: 'CmdOrCtrl+Shift+H',
          click: () => {
            if (state.win) {
              state.win.show();
              state.win.focus();
            }
          },
        },
        { type: 'separator' },
        {
          label: '退出盛惠',
          accelerator: 'Ctrl+Shift+Q',
          click: () => {
            state.quitting = true;
            app.quit();
          },
        },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新加载' },
        { role: 'forceReload', label: '强制重新加载' },
        { toggleDevTools: true, label: '开发者工具', accelerator: 'F12' },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
      ],
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '关于盛惠',
          click: () => {
            dialog.showMessageBox(state.win, {
              type: 'info',
              title: '关于盛惠',
              message: '盛惠 SHENGHUI · 全息粒子 AI 伴侣',
              detail: `桌面版 ${app.getVersion()}\nElectron ${process.versions.electron} · Chromium ${process.versions.chrome}\n本地地址：${state.baseUrl}`,
              buttons: ['好的'],
            }).catch(() => {});
          },
        },
      ],
    },
  ];
  return Menu.buildFromTemplate(template);
}

function createTray() {
  if (process.env.SHENGHUI_DESKTOP_SMOKE === '1') return; // 自动化冒烟测试不创建托盘
  const icon = loadWindowIcon();
  if (!icon) {
    print('tray icon missing, skip tray');
    return;
  }
  try {
    state.tray = new Tray(icon.resize({ width: 16, height: 16 }));
    const menu = Menu.buildFromTemplate([
      {
        label: '打开盛惠',
        click: () => {
          if (state.win) {
            state.win.show();
            state.win.focus();
          } else {
            createWindow(null);
          }
        },
      },
      {
        label: '语音开/关',
        click: () => sendCommand('voice'),
      },
      { type: 'separator' },
      {
        label: '退出',
        click: () => {
          state.quitting = true;
          app.quit();
        },
      },
    ]);
    state.tray.setToolTip('盛惠 SHENGHUI');
    state.tray.setContextMenu(menu);
    state.tray.on('click', () => {
      if (state.win) {
        if (state.win.isVisible()) {
          state.win.hide();
        } else {
          state.win.show();
          state.win.focus();
        }
      }
    });
  } catch (err) {
    print('tray error', String(err && err.message ? err.message : err));
  }
}

function registerGlobalShortcuts() {
  const tryRegister = (accel, label, handler) => {
    try {
      const ok = globalShortcut.register(accel, handler);
      log('shortcut', accel, ok);
      if (ok) state.shortcuts.push(accel);
    } catch (err) {
      log('shortcut error', label, String(err && err.message ? err.message : err));
    }
  };
  tryRegister('CommandOrControl+Shift+Space', 'toggle-voice', () => sendCommand('voice'));
  tryRegister('CommandOrControl+Shift+Q', 'quit', () => {
    state.quitting = true;
    app.quit();
  });
}

/* ---------------- 生命周期 ---------------- */
function onReady() {
  // 全局 GPU 状态（仅记录日志，便于排查渲染落在哪块显卡上）
  detectGpuInfo().then((info) => {
    state.gpu = info || {};
    try {
      const dev = (info && info.gpuDevice) || [];
      const names = Array.isArray(dev) ? dev.map((d) => d.deviceString || '').filter(Boolean) : [];
      print('gpu devices:', names.join(' | ') || '(unknown)', '; preference:', (process.env.SHENGHUI_GPU || 'high'));
    } catch {
      /* ignore */
    }
    log('gpu info', JSON.stringify(info).slice(0, 1200));
  }).catch(() => {});

  const htmlRoot = resolveHtmlRoot();
  log('html root', htmlRoot);
  if (!fs.existsSync(path.join(htmlRoot, 'index.html'))) {
    print('index.html 缺失：', htmlRoot);
    if (process.env.SHENGHUI_DESKTOP_SMOKE !== '1') {
      dialog.showErrorBox('盛惠启动失败', `找不到应用文件：\n${htmlRoot}\n\n请确认安装在完整目录中（web 文件夹需与程序在一起）。`);
    }
    app.quit();
    return;
  }

  startStaticServer({ root: htmlRoot, port: 0 })
    .then(({ server, port, url }) => {
      state.server = server;
      state.port = port;
      state.baseUrl = url;
      print('local server ready at', url);
      if (smokeMode) {
        // 冒烟模式：只启动本地服务，不建窗口、不弹任何对话框，便于自动化检查。
        state.serverReady = true;
        return;
      }
      Menu.setApplicationMenu(buildAppMenu());
      createWindow(null);
      createTray();
      registerGlobalShortcuts();
      try {
        state.psBlocker = powerSaveBlocker.start('prevent-display-sleep');
      } catch {
        /* ignore */
      }
    })
    .catch((err) => {
      state.lastError = String(err && err.message ? err.message : err);
      print('server start error', state.lastError);
      if (process.env.SHENGHUI_DESKTOP_SMOKE !== '1') {
        dialog.showErrorBox('盛惠启动失败', `本地服务无法启动：\n${state.lastError}\n\n请检查端口占用或防火墙设置后重试。`);
      }
      app.quit();
    });
}

// 必须在 app ready 之前设置 Chromium 开关，否则对 GPU 进程不生效。
tuneRendering();

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (state.win) {
      if (state.win.isMinimized()) state.win.restore();
      state.win.show();
      state.win.focus();
    }
  });

  app.on('activate', () => {
    if (app.isReady() && !state.win) createWindow(null);
  });

  app.on('window-all-closed', () => {
    // Windows 上保持托盘常驻；退出由托盘菜单/快捷键完成
  });

  app.whenReady().then(onReady).catch((err) => {
    print('fatal', String(err && err.stack ? err.stack : err));
    app.quit();
  });

  app.on('before-quit', () => {
    state.quitting = true;
    try {
      globalShortcut.unregisterAll();
    } catch {
      /* ignore */
    }
    try {
      if (state.psBlocker) powerSaveBlocker.stop(state.psBlocker);
    } catch {
      /* ignore */
    }
    try {
      if (state.server) state.server.close();
    } catch {
      /* ignore */
    }
  });
}
