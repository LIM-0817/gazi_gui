const { contextBridge, ipcRenderer } = require('electron');

const cliListeners = new Map();
const loginListeners = new Map();
const updateProgressListeners = new Set();

ipcRenderer.on('gazi:update-progress', (_event, payload) => {
  for (const cb of updateProgressListeners) {
    try {
      cb(payload);
    } catch {
      // ignore listener error
    }
  }
});

ipcRenderer.on('gazi:cli-event', (_event, payload) => {
  const cb = cliListeners.get(payload?.requestId);
  if (!cb) return;
  if (payload.type === 'done' || payload.type === 'error' || payload.type === 'aborted') {
    cliListeners.delete(payload.requestId);
  }
  cb(payload);
});

ipcRenderer.on('gazi:cli-login-event', (_event, payload) => {
  const cb = loginListeners.get(payload?.loginId);
  if (!cb) return;
  if (payload.type === 'done' || payload.type === 'error') {
    loginListeners.delete(payload.loginId);
  }
  cb(payload);
});

contextBridge.exposeInMainWorld('gaziDesktop', {
  isElectron: true,
  platform: process.platform,
  loadCredentials: () => ipcRenderer.invoke('gazi:credentials-load'),
  saveCredentials: (keys, opts) => ipcRenderer.invoke('gazi:credentials-save', keys, opts),
  setThemeSource: (mode) => {
    ipcRenderer.send('gazi:set-theme', mode);
  },
  openExternalUrl: (url) => ipcRenderer.invoke('gazi:open-external', url),
  getAppVersion: () => ipcRenderer.invoke('gazi:app-get-version'),
  checkForUpdates: () => ipcRenderer.invoke('gazi:app-check-updates'),
  downloadAndOpenUpdate: () => ipcRenderer.invoke('gazi:app-download-update'),
  cancelUpdateDownload: () => {
    ipcRenderer.send('gazi:app-cancel-update');
  },
  onUpdateProgress: (cb) => {
    if (typeof cb !== 'function') return () => {};
    updateProgressListeners.add(cb);
    return () => {
      updateProgressListeners.delete(cb);
    };
  },
  detectCLIs: () => ipcRenderer.invoke('gazi:cli-detect'),
  listSSHConfigHosts: () => ipcRenderer.invoke('gazi:ssh-list-config'),
  detectRemoteCLIs: (sshHost) => ipcRenderer.invoke('gazi:ssh-detect-clis', sshHost),
  listRemoteDirs: (sshHost, dirPath) => ipcRenderer.invoke('gazi:ssh-list-dirs', sshHost, dirPath),
  listWorkspaceCommands: (provider, cwd) =>
    ipcRenderer.invoke('gazi:cli-workspace-commands', provider, cwd),
  summarizeCLITitle: (opts) => ipcRenderer.invoke('gazi:cli-summarize-title', opts),
  listCLISessions: (opts) => ipcRenderer.invoke('gazi:cli-list-sessions', opts),
  loadCLISessionTurns: (opts) => ipcRenderer.invoke('gazi:cli-load-session', opts),
  listWorkspaceEntries: (opts) => ipcRenderer.invoke('gazi:workspace-list-entries', opts),
  readWorkspaceFilePreview: (opts) => ipcRenderer.invoke('gazi:workspace-read-file', opts),
  readAgentImagePreview: (opts) => ipcRenderer.invoke('gazi:agent-read-image', opts),
  pickFolder: () => ipcRenderer.invoke('gazi:pick-folder'),
  checkCLIAuth: (provider, sshHost) =>
    ipcRenderer.invoke('gazi:cli-check-auth', provider, sshHost),
  loginCLIWithApiKey: (opts) => ipcRenderer.invoke('gazi:cli-login-apikey', opts),
  openCLILoginInTerminal: (opts) => ipcRenderer.invoke('gazi:cli-login-terminal', opts),
  startCLILogin: (opts, onEvent) => {
    if (loginListeners.has(opts.loginId)) throw new Error('Request already running.');
    loginListeners.set(opts.loginId, onEvent);
    try {
      ipcRenderer.send('gazi:cli-login-start', opts);
    } catch (error) {
      loginListeners.delete(opts.loginId);
      throw error;
    }
  },
  sendCLILoginInput: (loginId, input) => {
    ipcRenderer.send('gazi:cli-login-input', loginId, input);
  },
  abortCLILogin: (loginId) => {
    loginListeners.delete(loginId);
    ipcRenderer.send('gazi:cli-login-abort', loginId);
  },
  startCLIStream: (opts, onEvent) => {
    if (cliListeners.has(opts.requestId)) throw new Error('Request already running.');
    cliListeners.set(opts.requestId, onEvent);
    try {
      ipcRenderer.send('gazi:cli-start', opts);
    } catch (error) {
      cliListeners.delete(opts.requestId);
      throw error;
    }
  },
  abortCLIStream: (requestId) => {
    cliListeners.delete(requestId);
    ipcRenderer.send('gazi:cli-abort', requestId);
  },
});
