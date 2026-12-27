const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('gaziDesktop', {
  isElectron: true,
  platform: process.platform,
  setThemeSource: (mode) => {
    ipcRenderer.send('gazi:set-theme', mode);
  },
});
