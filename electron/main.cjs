const { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, shell, session } = require('electron');
const path = require('path');
const {
  detectCLIs,
  detectRemoteCLIs,
  listRemoteDirs,
  scanLocalSlashCommands,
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
  startCLIStream,
  abortCLIStream,
  abortAllCLIStreams,
} = require('./cliRunner.cjs');
const { listSSHConfigHosts } = require('./sshConfig.cjs');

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
      nodeIntegration: false,
    },
  });

  // 외부 링크(마크다운 링크 등)는 앱 내부가 아닌 기본 시스템 브라우저로 열기
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    const devUrl = process.env.VITE_DEV_SERVER_URL;
    if (devUrl && url.startsWith(devUrl)) return;
    if (url.startsWith('file://')) return;
    event.preventDefault();
    if (url.startsWith('http://') || url.startsWith('https://')) {
      void shell.openExternal(url);
    }
  });

  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (devServerUrl) {
    void mainWindow.loadURL(devServerUrl);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }
}

app.whenReady().then(() => {
  app.setName('GaziGUI');
  buildAppMenu();

  ipcMain.on('gazi:set-theme', (_event, mode) => {
    if (mode === 'light' || mode === 'dark' || mode === 'system') {
      nativeTheme.themeSource = mode;
    }
  });

  ipcMain.handle('gazi:open-external', async (_event, url) => {
    if (typeof url === 'string' && (url.startsWith('https://') || url.startsWith('http://'))) {
      await shell.openExternal(url);
    }
  });

  ipcMain.handle('gazi:cli-detect', async () => {
    return detectCLIs();
  });

  ipcMain.handle('gazi:ssh-list-config', async () => {
    return listSSHConfigHosts();
  });

  ipcMain.handle('gazi:ssh-detect-clis', async (_event, sshHost) => {
    return detectRemoteCLIs(sshHost);
  });

  ipcMain.handle('gazi:ssh-list-dirs', async (_event, sshHost, dirPath) => {
    return listRemoteDirs(sshHost, dirPath);
  });

  ipcMain.handle('gazi:cli-workspace-commands', async (_event, provider, cwd) => {
    return scanLocalSlashCommands(provider, cwd);
  });

  ipcMain.handle('gazi:cli-list-sessions', async (_event, opts) => {
    return listCLISessions(opts || {});
  });

  ipcMain.handle('gazi:cli-load-session', async (_event, opts) => {
    return loadCLISessionTurns(opts || {});
  });

  ipcMain.handle('gazi:workspace-list-entries', async (_event, opts) => {
    return listWorkspaceEntries(opts || {});
  });

  ipcMain.handle('gazi:workspace-read-file', async (_event, opts) => {
    return readWorkspaceFilePreview(opts || {});
  });

  ipcMain.handle('gazi:pick-folder', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showOpenDialog(win ?? undefined, {
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths.length) return null;
    return result.filePaths[0];
  });

  ipcMain.handle('gazi:cli-check-auth', async (_event, provider, sshHost) => {
    return checkCLIAuth(provider, sshHost);
  });

  ipcMain.handle('gazi:cli-login-apikey', async (_event, opts) => {
    return loginCLIWithApiKey(opts || {});
  });

  ipcMain.handle('gazi:cli-login-terminal', async (_event, opts) => {
    return openCLILoginInTerminal(opts || {});
  });

  ipcMain.on('gazi:cli-login-start', (event, opts) => {
    const loginId = opts?.loginId;
    if (!loginId) return;
    startCLILogin(opts, (payload) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('gazi:cli-login-event', { loginId, ...payload });
      }
    });
  });

  ipcMain.on('gazi:cli-login-input', (_event, loginId, input) => {
    if (loginId) sendCLILoginInput(loginId, input);
  });

  ipcMain.on('gazi:cli-login-abort', (_event, loginId) => {
    if (loginId) abortCLILogin(loginId);
  });

  ipcMain.on('gazi:cli-start', (event, opts) => {
    const requestId = opts?.requestId;
    if (!requestId) return;
    startCLIStream(opts, (payload) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('gazi:cli-event', { requestId, ...payload });
      }
    });
  });

  ipcMain.on('gazi:cli-abort', (_event, requestId) => {
    if (requestId) abortCLIStream(requestId);
  });

  // 로컬 LLM(Ollama 등 localhost:11434) 호출 시 file:// Origin 차단 방지
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ['http://localhost:*/*', 'http://127.0.0.1:*/*'] },
    (details, callback) => {
      if (details.requestHeaders.Origin === 'file://' || details.requestHeaders.origin === 'file://') {
        delete details.requestHeaders.Origin;
        delete details.requestHeaders.origin;
      }
      callback({ requestHeaders: details.requestHeaders });
    }
  );

  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('before-quit', () => {
  abortAllCLIStreams();
});

app.on('window-all-closed', () => {
  if (!isMac) {
    app.quit();
  }
});
