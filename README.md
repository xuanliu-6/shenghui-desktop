# 盛惠 SHENGHUI · 全息粒子 AI 伴侣（Windows 桌面版）

把 [盛惠网页版](https://github.com/xuanliu-6/shenghui) 封装成的 **Windows 独立桌面应用**：
Electron 45 原生窗口 + 本地静态服务，不用开浏览器、不用装 Python，联网功能保持与网页版一致。
网页版仓库（[xuanliu-6/shenghui](https://github.com/xuanliu-6/shenghui)）和在线演示
（[Pages 站点](https://xuanliu-6.github.io/shenghui/)）保持不动，本仓库只装桌面版。

## 功能一览

| 能力 | 桌面版 |
| --- | --- |
| 3 万粒子 WebGL2、6 种形态、全息 HUD | ✅ 本地渲染 |
| 摄像头手势识别（MediaPipe Hands） | ✅ 模型已随包本地化（约 24 MB，不依赖外网 CDN） |
| 云端合成声线 | ✅ 同源 `/api/tts` 代理微软 Edge readaloud（云健 / 云扬 / 晓晓，另配小艺 / 云希），需联网；断网自动回落系统声线 |
| 系统声线语音对话 / 语音打断 | ✅ 走浏览器同款 SpeechSynthesis |
| 本地记忆与画像、本地意图对话 | ✅ 保存在本机 `localStorage` |
| 大模型对话（DeepSeek 等，前端直连） | ⚠️ 需在设置页自行填 Base URL、模型名和 API Key |
| 天气 / 维基百科检索 | ⚠️ 前端直连 Open-Meteo 与维基百科，需外网 |
| 本地神经声线（Piper） | ❌ 不随包；桌面版改用上面的云端合成，不再需要本地 TTS 服务 |
| 实时必应检索 | ✅ 本地服务代理 `/api/search`，联网时可用；失败退化为维基百科 + 本地兜底卡片 |

> 与网页版说明一致：演示时以「粒子 + 手势 + 语音打断 + 本地对话」为主。

## 快速开始（Windows 10/11 64 位）

直接运行即可，不需要安装任何东西：

```bat
启动盛惠.bat
```

也可以带应用目录参数运行 `shenghui.exe`：

```bat
shenghui.exe "E:\Trae-CN\axuan-app"
```

- 首次启动会打开 `1440×900` 的原生窗口「盛惠 · 全息粒子 AI 伴侣」，随后在系统托盘常驻。
- 关闭窗口默认最小化到托盘，托盘右键菜单或按 `Ctrl+Shift+Q` 可完全退出。
- 想固定到任务栏：右键任务栏中的应用图标 → 固定。

### 启动器做了什么

这台机器的命令行环境默认带 `ELECTRON_RUN_AS_NODE=1`，会让 Electron 退化成纯 Node 进程而不弹窗口；
`启动盛惠.bat` 会自动清掉该变量，并把应用目录传给 `shenghui.exe`。

### GPU 选择

窗口创建前会强制请求高性能显卡（`--force_high_performance_gpu`）；本机双显卡环境实测
WebGL 从 Intel Iris Xe 切到 NVIDIA RTX 3060，页内粒子 30,000、FPS 计数 820~990。

| `SHENGHUI_GPU` | 行为 |
| --- | --- |
| 未设置 / `high` | 默认，优先独显 |
| `low-power` | 优先省电显卡（核显） |
| `default` | 不指定，交给系统 |

有些环境里不识别该标记，会自动忽略、回落到默认显卡，不影响启动。

## 目录结构

| 路径 | 说明 |
| --- | --- |
| `shenghui.exe` 与 `.dll/.pak/locales/...` | Electron 45.8.2 运行时（已改名 `shenghui`） |
| `package.json` | 应用清单（`main: src/main.js`，`productName: 盛惠`） |
| `src/main.js` | 主进程：本地静态服务、窗口、权限、托盘、菜单、快捷键、GPU 选择、单实例锁 |
| `src/preload.js` | `contextIsolation` 桥接 `window.shenghuiDesktop` |
| `src/server.js` | 本地 HTTP 静态服务器（MIME、Range、`no-store`、防路径穿越、`/api/search` 与 `/api/tts` 代理） |
| `src/edge-tts.js` | Edge readaloud 云端声线合成（Sec-MS-GEC v2 令牌 + wss 协议，零 npm 依赖） |
| `index.html`、`css/`、`js/`、`vendor/`、`assets/` | 盛惠网页版源码副本（运行入口） |
| `src/` 下的同名副本 | 首次组装时留下的备份副本，**运行时不用**，可删 |
| `assets/screenshot-desktop.png` | 桌面版实机截图（1440×900） |
| `axuan.ico`、`assets/icon-256.png` | 应用图标（托盘 / 窗口 / 快捷方式） |
| `resources/default_app.asar` | Electron 默认应用占位文件（组装时补入，**保留**） |
| `LICENSE.electron.txt`、`LICENSES.chromium.html` | Electron / Chromium 许可文本 |

## 桌面版壳子细节

- 单实例锁：重复启动只唤起已有窗口。
- 摄像头、麦克风、剪贴板权限在应用内放行，不再弹浏览器权限框。
- 应用菜单：回到主窗口、视图（缩放/全屏/开发者工具）、关于、退出。
- 全局快捷键：`Ctrl+Shift+Space` 语音开关、`Ctrl+Shift+Q` 退出；窗口失焦不会挂起粒子定时器。
- 调试：设置 `SHENGHUI_DESKTOP_DEBUG=1` 后日志写到 `%APPDATA%\Electron\desktop.log`；
  `SHENGHUI_DESKTOP_SMOKE=1` 只起本地服务、不建窗口（用于自动化冒烟测试）。

## 云端声线（Edge readaloud 代理）

- 路由：`GET /api/tts/health` 返回 `{"status":"healthy"}`；`POST /api/tts/synthesize` 接收 `{text, voice}`，返回 `audio/mpeg`（24 kHz / 48 kbps 单声道 MP3）。
- 音色映射：`elite` 云健（`zh-CN-YunjianNeural`）、`cinema` 云扬（`zh-CN-YunyangNeural`）、`friday` 晓晓（`zh-CN-XiaoxiaoNeural`）、`sweet` 小艺（`zh-CN-XiaoyiNeural`）、`youth` 云希（`zh-CN-YunxiNeural`）。
- 微软没有 `zh-CN-YunyeNeural`（实测服务端返回 `Unsupported voice`），「英式电影原声」改用最接近的低沉男声云扬，并把音高压低、语速放慢。
- 实现：`src/edge-tts.js`，**零 npm 依赖**，直接用 Electron 45 内置 Node 24 的全局 `WebSocket` 发起 wss 请求。浏览器直连会被 403（校验 Origin / User-Agent / 令牌），所以必须由主进程代发。
- 令牌：2026-10 起接口要求 `Sec-MS-GEC` v2，代码锁在 `2-143.0.3650.75`。这是非官方接口，微软后续若再改校验会 403，届时需同步升级 `src/edge-tts.js` 里的版本号和令牌算法。
- 失败处理：`/health` 通过才启用云端声线；合成失败、超时或断网时静默回落到系统声线，界面不报错、不出现「未安装 / 高级版」之类的字样。
- 网页版没有后端，不包含这套代理，只有系统声线。

## 常见问题

- **双击 exe 没窗口？** 请用 `启动盛惠.bat`，或确认命令行已清掉 `ELECTRON_RUN_AS_NODE`。
- **手势按钮点了没反应？** 确认系统里至少有一个摄像头；权限在桌面版内已放行。
- **没有声音输入？** 本机若没有录音设备，麦克风抓不到属正常，可改用文字输入或键盘对话。
- **改了 `js/` 下的网页文件但窗口没变？** 需要重启应用；主进程代码改动同样重启生效。
- **想从源码重新组装？** 安装 Node 22+ 后在本目录执行 `npm install electron@45.8.2 --save-dev`
  再 `npx electron .`；或把 `%TEMP%\shenghui-build\electron-dist` 按本文档结构拷贝。

## 许可

- Electron 运行时遵循其自带 MIT 许可，见 [LICENSE.electron.txt](LICENSE.electron.txt) 与 [LICENSES.chromium.html](LICENSES.chromium.html)。
- 盛惠应用代码与资源（`index.html`、`css/`、`js/`、`vendor/`、`src/`、`assets/`）沿用网页版仓库 `xuanliu-6/shenghui` 的许可；
  本桌面版只做外壳封装，不改变网页版内容与署名。
- 第三方组件：MediaPipe Hands（Apache-2.0）、Open-Meteo / 维基百科等在线服务，分别遵循各自条款。
