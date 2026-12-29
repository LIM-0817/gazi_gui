// Run with Electron. The real renderer, preload, IPC and IndexedDB use a
// temporary profile. No agent, network request or account is needed.
const {app, dialog, session} = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'gazi-smoke-'));
app.setPath('userData', profile);
app.setPath('sessionData', profile);
delete process.env.VITE_DEV_SERVER_URL;
const fakeRunner = {
  detectCLIs: async () => ({}),
  abortAllCLIStreams() {},
  startCLIStream: async (opts, send) => {
    assert.equal(opts.cwd, fs.realpathSync(profile));
    send({type:'delta', text:'mock reply'});
    send({type:'done', sessionId:'fixture'});
  },
};
const runner = require.resolve('../electron/cliRunner.cjs');
require.cache[runner] = { exports: fakeRunner, loaded: true };
dialog.showOpenDialog = async () => ({canceled:false, filePaths:[profile]});
dialog.showMessageBoxSync = () => 1;
app.commandLine.appendSwitch('disable-http-cache');
const timer = setTimeout(() => { console.error('Desktop smoke timed out'); app.exit(1); }, 16000);
app.whenReady().then(() => {
  session.defaultSession.webRequest.onBeforeRequest({ urls:['https://*/*','http://*/*'] }, (_, cb) => cb({cancel:true}));
});
app.once('browser-window-created', (_, win) => {
  win.hide();
  const wc = win.webContents;
  wc.on('preload-error', (_event, _path, error) => console.error(error.message));
  wc.on('console-message', detail => {
    if (detail.level === 'error' || detail.level === 'warning') console.log(detail.message.slice(0,220));
  });
  wc.once('did-finish-load', async () => {
    try {
      const result = await wc.executeJavaScript(`(async () => {
        const bridge = window.gaziDesktop;
        const dir = await bridge.pickFolder();
        const reply = await new Promise((resolve, reject) => {
          let output = '';
          bridge.startCLIStream({requestId:'smoke',provider:'codex-cli',cwd:dir,prompt:'hello',modelId:'default'}, event => {
            if (event.type === 'delta') output += event.text;
            if (event.type === 'done') resolve(output);
            if (event.type === 'error') reject(new Error(event.message));
          });
        });
        for (let i = 0; i < 80 && !document.querySelector('button'); i++)
          await new Promise(r => setTimeout(r, 50));
        return {reply, ready:!!document.querySelector('button'), node:typeof window.require,
          keys:await bridge.loadCredentials(), db:(await indexedDB.databases()).map(x => x.name)};
      })()`);
      assert.equal(result.reply,'mock reply');
      assert.equal(result.ready,true);
      assert.equal(result.node,'undefined');
      assert.equal(result.keys?.bundle, null);
      assert.ok(['empty', 'unavailable'].includes(result.keys?.status));
      assert.ok(result.db.includes('BranchGuiLocalDB'));
      console.log('PASS Electron load, sandbox, bridge, temporary IndexedDB, mock CLI stream');
      clearTimeout(timer);
      app.exit(0);
    } catch (error) {
      console.error(error);
      app.exit(1);
    }
  });
});
require('../electron/main.cjs');
