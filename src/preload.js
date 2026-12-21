// 盛惠桌面版 · 预加载脚本
// 只向页面暴露一个极小的桌面桥，不改动网页原有代码与逻辑。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('shenghuiDesktop', {
  isDesktop: true,
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
  },
  // 由主进程向页面发出的事件（例如托盘菜单触发的语音）
  onCommand(handler) {
    if (typeof handler !== 'function') return () => {};
    const listener = (_evt, payload) => handler(payload);
    ipcRenderer.on('desktop:command', listener);
    return () => ipcRenderer.removeListener('desktop:command', listener);
  },
});
