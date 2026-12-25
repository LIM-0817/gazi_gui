const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('gaziDesktop', {
  isElectron: true,
  platform: process.platform,
});
