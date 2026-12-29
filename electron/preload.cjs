const { contextBridge, ipcRenderer } = require('electron');

const cliListeners = new Map();
const loginListeners = new Map();

ipcRenderer.on('gazi:cli-event', (_event, payload) => {
  const cb = cliListeners.get(payload?.requestId);
  if (!cb) return;
  cb(payload);
  if (payload.type === 'done' || payload.type === 'error' || payload.type === 'aborted') {
    cliListeners.delete(payload.requestId);
  }
});

ipcRenderer.on('gazi:cli-login-event', (_event, payload) => {
  const cb = loginListeners.get(payload?.loginId);
  if (!cb) return;
  cb(payload);
  if (payload.type === 'done' || payload.type === 'error') {
    loginListeners.delete(payload.loginId);
  }
});

contextBridge.exposeInMainWorld('gaziDesktop', {
  isElectron: true,
  platform: process.platform,
  setThemeSource: (mode) => {
    ipcRenderer.send('gazi:set-theme', mode);
  },
  openExternalUrl: (url) => ipcRenderer.invoke('gazi:open-external', url),
  detectCLIs: () => ipcRenderer.invoke('gazi:cli-detect'),
  listSSHConfigHosts: () => ipcRenderer.invoke('gazi:ssh-list-config'),
  detectRemoteCLIs: (sshHost) => ipcRenderer.invoke('gazi:ssh-detect-clis', sshHost),
  listRemoteDirs: (sshHost, dirPath) => ipcRenderer.invoke('gazi:ssh-list-dirs', sshHost, dirPath),
  listWorkspaceCommands: (provider, cwd) =>
    ipcRenderer.invoke('gazi:cli-workspace-commands', provider, cwd),
  listCLISessions: (opts) => ipcRenderer.invoke('gazi:cli-list-sessions', opts),
  loadCLISessionTurns: (opts) => ipcRenderer.invoke('gazi:cli-load-session', opts),
  listWorkspaceEntries: (opts) => ipcRenderer.invoke('gazi:workspace-list-entries', opts),
  readWorkspaceFilePreview: (opts) => ipcRenderer.invoke('gazi:workspace-read-file', opts),
  pickFolder: () => ipcRenderer.invoke('gazi:pick-folder'),
  checkCLIAuth: (provider, sshHost) =>
    ipcRenderer.invoke('gazi:cli-check-auth', provider, sshHost),
  loginCLIWithApiKey: (opts) => ipcRenderer.invoke('gazi:cli-login-apikey', opts),
  openCLILoginInTerminal: (opts) => ipcRenderer.invoke('gazi:cli-login-terminal', opts),
  startCLILogin: (opts, onEvent) => {
    loginListeners.set(opts.loginId, onEvent);
    ipcRenderer.send('gazi:cli-login-start', opts);
  },
  sendCLILoginInput: (loginId, input) => {
    ipcRenderer.send('gazi:cli-login-input', loginId, input);
  },
  abortCLILogin: (loginId) => {
    loginListeners.delete(loginId);
    ipcRenderer.send('gazi:cli-login-abort', loginId);
  },
  startCLIStream: (opts, onEvent) => {
    cliListeners.set(opts.requestId, onEvent);
    ipcRenderer.send('gazi:cli-start', opts);
  },
  abortCLIStream: (requestId) => {
    cliListeners.delete(requestId);
    ipcRenderer.send('gazi:cli-abort', requestId);
  },
});
