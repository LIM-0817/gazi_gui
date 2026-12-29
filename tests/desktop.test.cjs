const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createCredentialStore} = require('../electron/credentials.cjs');
const {rendererURL, trusted, workspaceRoot, agentOptions, externalURL} = require('../electron/desktopPolicy.cjs');

test('only the application main frame may invoke the desktop bridge', () => {
  const url = rendererURL(true, 'http://localhost:5173');
  assert.match(url, /^file:.*\/dist\/index.html$/);
  assert.throws(() => rendererURL(false, 'https://other.example'));
  assert.equal(rendererURL(false, 'http://localhost:5173'), 'http://localhost:5173/');
  const mainFrame = { url };
  const sender = {mainFrame, isDestroyed: () => false};
  assert.ok(trusted({sender, senderFrame: mainFrame}, sender, url));
  assert.ok(!trusted({sender, senderFrame: {url}}, sender, url));
  assert.ok(!trusted({sender, senderFrame: null}, sender, url));
  assert.ok(!trusted({sender, senderFrame: mainFrame}, sender, 'file:///other.html'));
});

test('desktop requests reject unsuitable external URLs, agents, hosts and roots', () => {
  for (const bad of ['file:///tmp/index.html', 'javascript:noop', 'https://user@host']) {
    assert.equal(externalURL(bad), null);
  }
  assert.equal(externalURL('https://example.org'), 'https://example.org/');
  assert.throws(() => agentOptions({provider:'other'}));
  assert.throws(() => agentOptions({provider:'agy-cli', sshHost:'-invalid'}));
  assert.throws(() => workspaceRoot('relative'));
  assert.equal(workspaceRoot('~/project','server'), '~/project');
});

test('desktop keys use the secure storage adapter, never a plaintext fallback', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gazi-keys-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const bundle = {
    schemaVersion: 2,
    credentials: [
      {
        provider: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sample',
        approvedAt: 1000,
        schemaVersion: 2,
      },
    ],
  };
  const disabled = createCredentialStore(dir, { isAsyncEncryptionAvailable: async () => false });
  assert.equal((await disabled.save(bundle)).status, 'unavailable');
  assert.deepEqual(fs.readdirSync(dir), []);
  let saved;
  const store = createCredentialStore(dir, {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'mock',
    async encryptStringAsync(value) { saved = value; return Buffer.from('opaque'); },
    async decryptStringAsync(bytes) {
      assert.equal(bytes.toString(), 'opaque');
      return { result: saved, shouldReEncrypt: false };
    },
  });
  assert.equal((await store.save(bundle)).status, 'saved');
  const loaded = await store.load();
  assert.equal(loaded.status, 'ok');
  assert.deepEqual(loaded.bundle, bundle);
  const badRes = await store.save({
    schemaVersion: 2,
    credentials: [{ ...bundle.credentials[0], apiKey: 'invalid\nvalue' }],
  });
  assert.equal(badRes.status, 'failed');
  assert.equal((await disabled.load()).status, 'unavailable');
});
