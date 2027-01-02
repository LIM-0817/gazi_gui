const { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, shell, session, safeStorage } = require('electron');
const path = require('path');
const {
  detectCLIs,
  detectRemoteCLIs,
  listRemoteDirs,
  scanLocalSlashCommands,
  summarizeCLITitle,
  checkCLIAuth,
  loginCLIWithApiKey,
  openCLILoginInTerminal,
  startCLILogin,
  sendCLILoginInput,
  abortCLILogin,
  listCLISessions,
  loadCLISessionTurns,
  listWorkspaceEntries,
  readWorkspaceFilePreview,
  readAgentImagePreview,
  startCLIStream,
  abortCLIStream,
  abortAllCLIStreams,
} = require('./cliRunner.cjs');
const { listSSHConfigHosts } = require('./sshConfig.cjs');
const { checkForUpdates, downloadAndVerifyUpdate } = require('./appUpdater.cjs');

let cachedUpdateInfo = null;
let updateDownloadController = null;

const isMac = process.platform === 'darwin';

function buildAppMenu() {
  const template = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' },
            ],
          },
        ]
      : []),
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        ...(isMac ? [{ type: 'separator' }, { role: 'front' }] : [{ role: 'close' }]),
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

const { createCredentialStore } = require('./credentials.cjs');
const { redactSensitiveText } = require('./redact.cjs');
const { rendererURL, trusted, externalURL, hostName, agentOptions, workspaceRoot } = require('./desktopPolicy.cjs');
const entry = rendererURL(app.isPackaged, process.env.VITE_DEV_SERVER_URL);
const development = entry.startsWith('http:');
let contents;
const roots = new Set();
const approvedHosts = new Set();
const jobs = new Map();

function stopAll() {
  jobs.clear();
  abortAllCLIStreams();
}

function openExternal(value) {
  const url = externalURL(value);
  if (url) return shell.openExternal(url);
}

function createMainWindow() {
  const mainWindow = new BrowserWindow({
    width: 1380,
    height: 880,
    minWidth: 920,
    minHeight: 600,
    backgroundColor: '#ffffff',
    title: 'GaziGUI',
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset',
          trafficLightPosition: { x: 16, y: 16 },
        }
      : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  contents = mainWindow.webContents;
  contents.setWindowOpenHandler(({ url }) => {
    void openExternal(url)?.catch(() => {});
    return { action: 'deny' };
  });
  contents.on('will-navigate', event => {
    event.preventDefault();
    void openExternal(event.url)?.catch(() => {});
  });
  contents.on('will-redirect', event => event.preventDefault());
  contents.on('will-attach-webview', event => event.preventDefault());
  contents.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isSameDocument) stopAll();
  });
  contents.on('render-process-gone', stopAll);
  contents.on('destroyed', stopAll);
  void mainWindow.loadURL(entry);
}

function handle(channel, action) {
  ipcMain.handle('gazi:' + channel, (event, ...args) => {
    if (!trusted(event, contents, entry)) throw new Error('Unexpected IPC origin.');
    return action(...args);
  });
}

function listen(channel, action) {
  ipcMain.on('gazi:' + channel, (event, ...args) => {
    if (trusted(event, contents, entry)) action(...args);
  });
}

// The native picker grants a workspace directly. Confirm typed/restored paths
// once per run, so a renderer-supplied path alone cannot grant filesystem access.
function confirmAccess(message, detail) {
  return dialog.showMessageBoxSync(BrowserWindow.fromWebContents(contents), {
    type: 'question', title: 'GaziGUI', message, detail, buttons: ['Allow', 'Cancel'],
    defaultId: 1, cancelId: 1, noLink: true,
  }) === 0;
}

function checkHost(host) {
  if (!hostName(host) || approvedHosts.has(host)) return;
  if (!listSSHConfigHosts().some(item => item.alias === host) &&
      !confirmAccess('Allow this SSH connection?', host)) throw new Error('SSH connection cancelled.');
  approvedHosts.add(host);
}

function authorizeWorkspace(opts, field) {
  checkHost(opts.sshHost);
  const folder = workspaceRoot(field === 'cwd' ? opts.cwd ?? '~' : opts.rootPath, opts.sshHost);
  const key = JSON.stringify([opts.sshHost ?? null, folder]);
  if (!roots.has(key)) {
    if (!confirmAccess('Allow agents and file previews in this workspace?',
      (opts.sshHost || 'This computer') + '\n' + folder + '\n\nAgents use their own tool permissions.')) {
      throw new Error('Workspace access cancelled.');
    }
    roots.add(key);
  }
  return { ...opts, [field]: folder };
}

function startJob(kind, opts) {
  const login = kind === 'login';
  const field = login ? 'loginId' : 'requestId';
  const id = opts?.[field];
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return;
  const key = kind + ':' + id;
  if (jobs.has(key)) return;
  const token = {};
  jobs.set(key, token);
  const send = payload => {
    if (jobs.get(key) !== token) return;
    if (['done', 'aborted', 'error'].includes(payload.type)) jobs.delete(key);
    if (!contents.isDestroyed() && contents.getURL() === entry) {
      contents.send(login ? 'gazi:cli-login-event' : 'gazi:cli-event', {...payload, [field]: id});
    }
  };
  try {
    agentOptions(opts);
    checkHost(opts.sshHost);
    if (login) {
      if (jobs.get(key) === token) startCLILogin(opts, send);
    } else {
      const request = authorizeWorkspace(opts, 'cwd');
      if (jobs.get(key) === token) {
        void startCLIStream(request, send).catch(() => send({type: 'error', message: 'Agent startup failed.'}));
      }
    }
  } catch (error) {
    send({type: 'error', message: redactSensitiveText(error.message)});
  }
}

app.whenReady().then(() => {
  app.setName('GaziGUI');
  buildAppMenu();
  const storage = createCredentialStore(path.join(app.getPath('userData'), development ? 'dev' : 'desktop'), safeStorage);
  handle('credentials-load', () => storage.load());
  handle('credentials-save', (keys, opts) => {
    const safeOpts = opts && typeof opts === 'object'
      ? {
          allowEmptyOverwrite: Boolean(opts.allowEmptyOverwrite),
          overwriteCorrupted: Boolean(opts.overwriteCorrupted),
        }
      : {};
    return storage.save(keys, safeOpts);
  });
  listen('set-theme', mode => {
    if (['light', 'dark', 'system'].includes(mode)) nativeTheme.themeSource = mode;
  });
  handle('open-external', openExternal);
  handle('app-get-version', () => app.getVersion());
  handle('app-check-updates', async () => {
    if (process.env.GAZI_DISABLE_UPDATE_CHECK === '1') {
      return {
        ok: true,
        currentVersion: app.getVersion(),
        latestVersion: app.getVersion(),
        updateAvailable: false,
      };
    }
    const info = await checkForUpdates({ currentVersion: app.getVersion() });
    if (info.ok) cachedUpdateInfo = info;
    return {
      ok: info.ok,
      currentVersion: info.currentVersion,
      latestVersion: info.latestVersion,
      updateAvailable: info.updateAvailable,
      releaseName: info.releaseName,
      releaseUrl: info.releaseUrl,
      dmgAssetName: info.dmgAssetName,
      dmgSize: info.dmgSize,
      error: info.error,
    };
  });
  handle('app-download-update', async () => {
    if (updateDownloadController) {
      return { ok: false, error: 'An update download is already in progress.' };
    }
    let info = cachedUpdateInfo;
    if (!info || !info.updateAvailable || !info.dmgDownloadUrl || !info.checksumUrl) {
      info = await checkForUpdates({ currentVersion: app.getVersion() });
      if (info.ok) cachedUpdateInfo = info;
    }
    if (!info?.ok || !info.updateAvailable || !info.dmgDownloadUrl || !info.checksumUrl || !info.dmgAssetName) {
      return { ok: false, error: info?.error || 'No verified update installer is available.' };
    }

    const sendProgress = (payload) => {
      if (contents && !contents.isDestroyed() && contents.getURL() === entry) {
        contents.send('gazi:update-progress', payload);
      }
    };

    const controller = new AbortController();
    updateDownloadController = controller;
    try {
      let destDir;
      try {
        destDir = app.getPath('downloads');
      } catch {
        destDir = undefined;
      }
      const res = await downloadAndVerifyUpdate({
        dmgDownloadUrl: info.dmgDownloadUrl,
        dmgAssetName: info.dmgAssetName,
        checksumUrl: info.checksumUrl,
        destDir,
        signal: controller.signal,
        onProgress: sendProgress,
      });

      sendProgress({ phase: 'opening', percent: 100, downloadedBytes: info.dmgSize || 0, totalBytes: info.dmgSize || 0 });
      const openErr = await shell.openPath(res.filePath);
      if (openErr) {
        shell.showItemInFolder(res.filePath);
      }
      sendProgress({ phase: 'done', percent: 100, downloadedBytes: info.dmgSize || 0, totalBytes: info.dmgSize || 0 });
      return { ok: true, filePath: res.filePath };
    } catch (err) {
      const message = redactSensitiveText(err instanceof Error ? err.message : 'Update download failed.');
      sendProgress({ phase: 'error', percent: 0, downloadedBytes: 0, totalBytes: 0, message });
      return { ok: false, error: message };
    } finally {
      if (updateDownloadController === controller) {
        updateDownloadController = null;
      }
    }
  });
  listen('app-cancel-update', () => {
    if (updateDownloadController) {
      updateDownloadController.abort();
    }
  });
  handle('cli-detect', () => detectCLIs());
  handle('ssh-list-config', () => listSSHConfigHosts());
  handle('ssh-detect-clis', host => {
    checkHost(host);
    return detectRemoteCLIs(host);
  });
  handle('ssh-list-dirs', (host, dir) => {
    checkHost(host);
    return listRemoteDirs(host, dir);
  });
  handle('cli-workspace-commands', (provider, cwd) => {
    agentOptions({provider});
    let folder;
    try {
      folder = cwd ? workspaceRoot(cwd) : undefined;
    } catch {
      folder = undefined;
    }
    const allowed = Boolean(folder && roots.has(JSON.stringify([null, folder])));
    return scanLocalSlashCommands(provider, allowed ? folder : undefined);
  });
  handle('cli-summarize-title', opts => {
    agentOptions(opts);
    checkHost(opts?.sshHost);
    return summarizeCLITitle(opts);
  });
  handle('cli-list-sessions', opts => listCLISessions(authorizeWorkspace(agentOptions(opts), 'cwd')));
  handle('cli-load-session', opts => loadCLISessionTurns(authorizeWorkspace(agentOptions(opts), 'cwd')));
  handle('workspace-list-entries', opts => {
    try {
      return listWorkspaceEntries(authorizeWorkspace(opts, 'rootPath'));
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        return {
          ok: false,
          error: 'Workspace folder was not found on disk.',
          resolvedPath: '',
          entries: [],
        };
      }
      throw err;
    }
  });
  handle('workspace-read-file', opts => {
    try {
      return readWorkspaceFilePreview(authorizeWorkspace(opts, 'rootPath'));
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        return { ok: false, error: 'Workspace folder was not found on disk.' };
      }
      throw err;
    }
  });
  handle('agent-read-image', opts => {
    checkHost(opts?.sshHost);
    return readAgentImagePreview(opts);
  });
  handle('pick-folder', async () => {
    const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(contents), {
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths.length) return null;
    const folder = workspaceRoot(result.filePaths[0]);
    roots.add(JSON.stringify([null, folder]));
    return folder;
  });
  handle('cli-check-auth', (provider, sshHost) => {
    agentOptions({provider, sshHost});
    checkHost(sshHost);
    return checkCLIAuth(provider, sshHost);
  });
  handle('cli-login-apikey', opts => {
    agentOptions(opts);
    checkHost(opts.sshHost);
    if (typeof opts.apiKey !== 'string' || !opts.apiKey.trim() ||
        opts.apiKey.length > 8192 || /[\r\n\0]/.test(opts.apiKey)) throw new Error('Invalid key.');
    return loginCLIWithApiKey(opts);
  });
  handle('cli-login-terminal', opts => {
    agentOptions(opts);
    checkHost(opts.sshHost);
    return openCLILoginInTerminal(opts);
  });
  listen('cli-login-start', opts => startJob('login', opts));
  listen('cli-login-input', (id, input) => {
    if (jobs.has('login:' + id) && typeof input === 'string' && input.length <= 8192 &&
        !/[\r\n\0]/.test(input)) sendCLILoginInput(id, input);
  });
  listen('cli-login-abort', id => {
    if (jobs.delete('login:' + id)) abortCLILogin(id);
  });
  listen('cli-start', opts => startJob('stream', opts));
  listen('cli-abort', id => {
    if (jobs.delete('stream:' + id)) abortCLIStream(id);
  });

  const ses = session.defaultSession;
  const permitted = (wc, permission) => wc === contents && wc?.getURL() === entry &&
    ['clipboard-sanitized-write', 'loopback-network'].includes(permission);
  ses.setPermissionRequestHandler((wc, permission, callback) => callback(permitted(wc, permission)));
  ses.setPermissionCheckHandler(permitted);
  // Keep the Ollama compatibility exception limited to this app's local inference requests.
  ses.webRequest.onBeforeSendHeaders(
    { urls: ['http://localhost/*', 'http://127.0.0.1/*'] },
    (details, callback) => {
      const headers = details.requestHeaders;
      if (!development && details.webContentsId === contents?.id && details.resourceType === 'xhr' &&
          /^\/v1\/(models|chat\/completions)$/.test(new URL(details.url).pathname)) {
        for (const name of ['origin', 'Origin']) {
          if (['file://', 'null'].includes(headers[name])) delete headers[name];
        }
      }
      callback({ requestHeaders: headers });
    }
  );

  createMainWindow();
  app.on('activate', () => {
    if (!BrowserWindow.getAllWindows().length) createMainWindow();
  });
});

app.on('before-quit', stopAll);
app.on('window-all-closed', () => {
  if (!isMac) app.quit();
});
