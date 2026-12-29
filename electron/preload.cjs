const { contextBridge, ipcRenderer } = require('electron');

const cliListeners = new Map();

ipcRenderer.on('gazi:cli-event', (_event, payload) => {
  const cb = cliListeners.get(payload?.requestId);
  if (!cb) return;
  cb(payload);
  if (payload.type === 'done' || payload.type === 'error' || payload.type === 'aborted') {
    cliListeners.delete(payload.requestId);
  }
});

contextBridge.exposeInMainWorld('gaziDesktop', {
  isElectron: true,
  platform: process.platform,
  setThemeSource: (mode) => {
    ipcRenderer.send('gazi:set-theme', mode);
  },
  detectCLIs: () => ipcRenderer.invoke('gazi:cli-detect'),
  listSSHConfigHosts: () => ipcRenderer.invoke('gazi:ssh-list-config'),
  detectRemoteCLIs: (sshHost) => ipcRenderer.invoke('gazi:ssh-detect-clis', sshHost),
  listRemoteDirs: (sshHost, dirPath) => ipcRenderer.invoke('gazi:ssh-list-dirs', sshHost, dirPath),
  listWorkspaceCommands: (provider, cwd) =>
    ipcRenderer.invoke('gazi:cli-workspace-commands', provider, cwd),
  pickFolder: () => ipcRenderer.invoke('gazi:pick-folder'),
  startCLIStream: (opts, onEvent) => {
    cliListeners.set(opts.requestId, onEvent);
    ipcRenderer.send('gazi:cli-start', opts);
  },
  abortCLIStream: (requestId) => {
    cliListeners.delete(requestId);
    ipcRenderer.send('gazi:cli-abort', requestId);
  },
});
