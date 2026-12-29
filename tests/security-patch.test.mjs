import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import childProcess, { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createRequire } from 'node:module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transformWithEsbuild, build as viteBuild } from 'vite';

import {
  applyCredentialsDraft,
  classifyEndpointBaseUrl,
  getEndpointStatus,
  loadCredentials,
  OFFICIAL_ENDPOINTS,
  resetCredentialRuntimeForTests,
  SETTINGS_STORAGE_KEY,
  verifyApprovedApiRequest,
} from '../src/llm/credentials.ts';
import {
  fetchProviderModels,
  isProviderConfigured,
  streamLLMResponse,
} from '../src/llm/streaming.ts';
import { redactSensitiveText } from '../src/utils/redact.ts';

const require = createRequire(import.meta.url);
const { createCredentialStore, canonicalizeBaseUrl } = require('../electron/credentials.cjs');
const { redactSensitiveText: redactCjs } = require('../electron/redact.cjs');
const {
  trusted,
  rendererURL,
  externalURL,
  agentOptions,
  workspaceRoot,
  hostName,
} = require('../electron/desktopPolicy.cjs');
const cliRunner = require('../electron/cliRunner.cjs');

function createMemoryLocalStorage(initialObj) {
  const map = new Map();
  if (initialObj !== undefined) {
    map.set(SETTINGS_STORAGE_KEY, JSON.stringify(initialObj));
  }
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
  };
}

function createWorkingSafeStorage() {
  return {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'keychain',
    async encryptStringAsync(plain) {
      const xor = Buffer.from(plain, 'utf8').map((b) => b ^ 0x5a);
      return Buffer.concat([Buffer.from('ENC2:'), Buffer.from(xor)]);
    },
    async decryptStringAsync(buf) {
      const bytes = Buffer.from(buf);
      if (bytes.subarray(0, 5).toString('utf8') !== 'ENC2:') {
        throw new Error('Ciphertext authentication failed');
      }
      const plain = Buffer.from(bytes.subarray(5).map((b) => b ^ 0x5a)).toString('utf8');
      return { result: plain, shouldReEncrypt: false };
    },
  };
}

function baseSettings(overrides = {}) {
  return {
    theme: 'light',
    activeProvider: 'openai',
    reasoningEffort: 'default',
    openaiApiKey: '',
    openaiBaseUrl: OFFICIAL_ENDPOINTS.openai,
    openaiModel: 'gpt-4.1-mini',
    anthropicApiKey: '',
    anthropicModel: 'claude-sonnet-4-20250514',
    geminiApiKey: '',
    geminiModel: 'gemini-2.5-flash',
    codexCliModel: 'gpt-6.3-astra',
    agyCliModel: 'gemini-4-neon',
    claudeCliModel: 'claude-sonnet',
    cliWorkingDir: '',
    sshServers: [],
    collapsedSpaces: {},
    approvedLocalEndpoints: [],
    systemPrompt: 'Test prompt',
    ...overrides,
  };
}

function setupDesktopWindow(store, localStorage) {
  resetCredentialRuntimeForTests();
  globalThis.localStorage = localStorage;
  globalThis.window = {
    innerWidth: 1280,
    localStorage,
    gaziDesktop: {
      isElectron: true,
      loadCredentials: () => store.load(),
      saveCredentials: (bundle, opts) => store.save(bundle, opts),
    },
  };
}

test('T-01: legacy official plaintext API keys migrate to encrypted storage', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gazi-t01-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = createCredentialStore(dir, createWorkingSafeStorage());
  const storage = createMemoryLocalStorage({
    theme: 'dark',
    openaiBaseUrl: 'https://api.openai.com/v1',
    openaiApiKey: 'sk-proj-legacyOfficialKey123456',
    anthropicApiKey: 'sk-ant-legacyClaudeKey123456',
    geminiApiKey: 'AIzaSyLegacyGeminiKey123456789',
  });
  setupDesktopWindow(store, storage);

  const res = await loadCredentials('https://api.openai.com/v1');
  assert.equal(res.storageStatus, 'saved');
  assert.equal(res.openaiApiKey, 'sk-proj-legacyOfficialKey123456');
  assert.equal(res.anthropicApiKey, 'sk-ant-legacyClaudeKey123456');
  assert.equal(res.geminiApiKey, 'AIzaSyLegacyGeminiKey123456789');

  const encPath = path.join(dir, 'provider-keys.bin');
  assert.ok(fs.existsSync(encPath));
  const diskLoaded = await store.load();
  assert.equal(diskLoaded.status, 'ok');
  assert.equal(diskLoaded.bundle.credentials.length, 3);
});

test('T-02: post-migration plaintext inspection finds 0 plaintext keys in localStorage and disk', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gazi-t02-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = createCredentialStore(dir, createWorkingSafeStorage());
  const storage = createMemoryLocalStorage({
    theme: 'dark',
    openaiBaseUrl: 'https://api.openai.com/v1',
    openaiApiKey: 'sk-proj-legacyOfficialKey123456',
    anthropicApiKey: 'sk-ant-legacyClaudeKey123456',
    geminiApiKey: 'AIzaSyLegacyGeminiKey123456789',
  });
  setupDesktopWindow(store, storage);

  await loadCredentials('https://api.openai.com/v1');

  const encPath = path.join(dir, 'provider-keys.bin');
  const rawDiskText = fs.readFileSync(encPath).toString('utf8');
  assert.ok(!rawDiskText.includes('sk-proj-legacyOfficialKey123456'));
  assert.ok(!rawDiskText.includes('sk-ant-legacyClaudeKey123456'));
  assert.ok(!rawDiskText.includes('AIzaSyLegacyGeminiKey123456789'));

  const rawAfter = storage.getItem(SETTINGS_STORAGE_KEY) || '';
  assert.ok(!rawAfter.includes('openaiApiKey'));
  assert.ok(!rawAfter.includes('anthropicApiKey'));
  assert.ok(!rawAfter.includes('geminiApiKey'));
  assert.ok(!rawAfter.includes('sk-proj-legacyOfficialKey123456'));
  assert.equal(JSON.parse(rawAfter).theme, 'dark');
});

test('T-03: legacy API key bound to a custom Base URL is held pending user approval with 0 requests', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gazi-t03-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = createCredentialStore(dir, createWorkingSafeStorage());
  const storage = createMemoryLocalStorage({
    openaiBaseUrl: 'https://gateway.custom.example/v1',
    openaiApiKey: 'sk-custom-unapprovedKey999999',
  });
  setupDesktopWindow(store, storage);

  const fetchSpy = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Unexpected network request');
  });

  const res = await loadCredentials('https://gateway.custom.example/v1');
  assert.equal(res.openaiApiKey, '');
  assert.equal(res.pendingLegacyNotice?.hasCustomOpenAIKey, true);
  assert.equal(res.pendingLegacyNotice?.customOpenAIBaseUrl, 'https://gateway.custom.example/v1');

  const candidateSettings = baseSettings({
    openaiBaseUrl: 'https://gateway.custom.example/v1',
    openaiApiKey: res.openaiApiKey,
  });
  assert.equal(getEndpointStatus('openai', candidateSettings), 'pending-approval');
  assert.deepEqual(await fetchProviderModels('openai', candidateSettings), []);
  await assert.rejects(
    streamLLMResponse({
      provider: 'openai',
      modelId: 'gpt-4.1-mini',
      messages: [{ role: 'user', content: 'hi' }],
      settings: candidateSettings,
      signal: new AbortController().signal,
      onDelta() {},
    }),
    /not been approved/
  );
  assert.equal(fetchSpy.mock.callCount(), 0);
});

test('T-04: encryption unavailability or failure never falls back to plaintext storage', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gazi-t04-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const unavailableStore = createCredentialStore(dir, {
    isAsyncEncryptionAvailable: async () => false,
  });
  const storage = createMemoryLocalStorage({ theme: 'light' });
  setupDesktopWindow(unavailableStore, storage);

  const applied = await applyCredentialsDraft(
    baseSettings({ openaiApiKey: 'sk-proj-neverPlaintextOnDisk123' })
  );
  assert.equal(applied.saveResult.status, 'memory-only');
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.ok(!(storage.getItem(SETTINGS_STORAGE_KEY) || '').includes('neverPlaintextOnDisk123'));

  const throwingStore = createCredentialStore(dir, {
    isAsyncEncryptionAvailable: async () => true,
    async encryptStringAsync() {
      throw new Error('Keychain locked');
    },
    async decryptStringAsync() {
      throw new Error('Keychain locked');
    },
  });
  setupDesktopWindow(throwingStore, storage);
  const failed = await applyCredentialsDraft(
    baseSettings({ openaiApiKey: 'sk-proj-failedEncryptKey456' })
  );
  assert.equal(failed.saveResult.status, 'failed');
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.ok(!(storage.getItem(SETTINGS_STORAGE_KEY) || '').includes('failedEncryptKey456'));
});

test('T-05: decryption failure preserves the existing encrypted credential file untouched', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gazi-t05-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const encFile = path.join(dir, 'provider-keys.bin');
  const originalCiphertext = Buffer.from('CORRUPTED_OR_LOCKED_KEYCHAIN_BLOB_V1');
  fs.writeFileSync(encFile, originalCiphertext);

  const store = createCredentialStore(dir, createWorkingSafeStorage());
  const storage = createMemoryLocalStorage({});
  setupDesktopWindow(store, storage);

  const res = await loadCredentials(OFFICIAL_ENDPOINTS.openai);
  assert.equal(res.storageStatus, 'failed');
  assert.equal(res.corruptedStorePreserved, true);

  // Attempting normal save without explicit overwriteCorrupted must refuse and preserve bytes
  const saveAttempt = await store.save({
    schemaVersion: 2,
    credentials: [
      {
        provider: 'openai',
        baseUrl: OFFICIAL_ENDPOINTS.openai,
        apiKey: 'sk-proj-newKeyShouldNotClobber',
        approvedAt: Date.now(),
        schemaVersion: 2,
      },
    ],
  });
  assert.equal(saveAttempt.status, 'failed');
  assert.deepEqual(fs.readFileSync(encFile), originalCiphertext);
});

test('T-06: interrupted migration preserves legacy key and safely succeeds on retry', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gazi-t06-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  let failSaves = true;
  const flakyAdapter = {
    ...createWorkingSafeStorage(),
    async encryptStringAsync(plain) {
      if (failSaves) throw new Error('Simulated crash during encryption');
      return createWorkingSafeStorage().encryptStringAsync(plain);
    },
  };
  const store = createCredentialStore(dir, flakyAdapter);
  const storage = createMemoryLocalStorage({
    openaiBaseUrl: OFFICIAL_ENDPOINTS.openai,
    openaiApiKey: 'sk-proj-retryMigrationKey777',
  });
  setupDesktopWindow(store, storage);

  // First launch fails mid-migration -> localStorage must still retain the key for next launch
  const firstAttempt = await loadCredentials(OFFICIAL_ENDPOINTS.openai);
  assert.equal(firstAttempt.storageStatus, 'failed');
  assert.equal(firstAttempt.openaiApiKey, '');
  assert.ok((storage.getItem(SETTINGS_STORAGE_KEY) || '').includes('sk-proj-retryMigrationKey777'));

  // Second launch succeeds and scrubs localStorage
  failSaves = false;
  const secondAttempt = await loadCredentials(OFFICIAL_ENDPOINTS.openai);
  assert.equal(secondAttempt.storageStatus, 'saved');
  assert.equal(secondAttempt.openaiApiKey, 'sk-proj-retryMigrationKey777');
  assert.ok(!(storage.getItem(SETTINGS_STORAGE_KEY) || '').includes('sk-proj-retryMigrationKey777'));
});

test('T-07: previously deleted key is never restored from stale localStorage', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gazi-t07-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = createCredentialStore(dir, createWorkingSafeStorage());
  // Encrypted store exists with empty credentials (user already deleted their key)
  await store.save({ schemaVersion: 2, credentials: [] }, { allowEmptyOverwrite: true });

  const storage = createMemoryLocalStorage({
    openaiBaseUrl: OFFICIAL_ENDPOINTS.openai,
    openaiApiKey: 'sk-proj-staleDeletedKeyShouldNotReturn',
  });
  setupDesktopWindow(store, storage);

  const loaded = await loadCredentials(OFFICIAL_ENDPOINTS.openai);
  assert.equal(loaded.openaiApiKey, '');
  assert.ok(
    !(storage.getItem(SETTINGS_STORAGE_KEY) || '').includes('staleDeletedKeyShouldNotReturn')
  );
});

test('T-08: changing Base URL host or port blocks automatic key reuse', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gazi-t08-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = createCredentialStore(dir, createWorkingSafeStorage());
  const storage = createMemoryLocalStorage({});
  setupDesktopWindow(store, storage);

  await applyCredentialsDraft(
    baseSettings({
      openaiBaseUrl: 'https://api.openai.com/v1',
      openaiApiKey: 'sk-bound-to-official-123456',
    })
  );
  const diffHost = baseSettings({
    openaiBaseUrl: 'https://other.example.com/v1',
    openaiApiKey: 'sk-bound-to-official-123456',
  });
  assert.equal(getEndpointStatus('openai', diffHost), 'pending-approval');
  assert.throws(() =>
    verifyApprovedApiRequest('openai', diffHost, 'https://other.example.com/v1/chat/completions')
  );

  await applyCredentialsDraft(
    baseSettings({
      openaiBaseUrl: 'http://localhost:11434/v1',
      openaiApiKey: 'sk-local-port-11434-key',
    })
  );
  const diffPort = baseSettings({
    openaiBaseUrl: 'http://localhost:8080/v1',
    openaiApiKey: 'sk-local-port-11434-key',
  });
  assert.equal(getEndpointStatus('openai', diffPort), 'pending-approval');
});

test('T-09: changing same-host API path (/v1 -> /v2) blocks automatic key reuse', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gazi-t09-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = createCredentialStore(dir, createWorkingSafeStorage());
  const storage = createMemoryLocalStorage({});
  setupDesktopWindow(store, storage);

  await applyCredentialsDraft(
    baseSettings({
      openaiBaseUrl: 'https://example.com/v1',
      openaiApiKey: 'sk-bound-to-v1-only-123456',
    })
  );
  const approvedSettings = baseSettings({
    openaiBaseUrl: 'https://example.com/v1',
    openaiApiKey: 'sk-bound-to-v1-only-123456',
  });
  assert.equal(getEndpointStatus('openai', approvedSettings), 'approved');

  const diffPath = { ...approvedSettings, openaiBaseUrl: 'https://example.com/v2' };
  assert.equal(getEndpointStatus('openai', diffPath), 'pending-approval');
  assert.throws(() =>
    verifyApprovedApiRequest('openai', approvedSettings, 'https://example.com/v2/chat/completions')
  );
  assert.equal((await loadCredentials('https://example.com/v2')).openaiApiKey, '');
});

test('T-10: external HTTP endpoints and URLs with credentials/query/fragment are blocked', async (t) => {
  const fetchSpy = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Must not fetch external HTTP');
  });

  for (const blockedUrl of [
    'http://example.com/v1',
    'http://192.168.1.20:11434/v1',
    'https://user:pass@example.com/v1',
    'https://example.com/v1?api_key=123',
    'https://example.com/v1#frag',
  ]) {
    const check = classifyEndpointBaseUrl(blockedUrl);
    assert.equal(check.ok, false);
    assert.equal(check.status, 'blocked');

    const s = baseSettings({ openaiBaseUrl: blockedUrl, openaiApiKey: 'sk-test-1234567890' });
    assert.equal(getEndpointStatus('openai', s), 'blocked');
    await assert.rejects(applyCredentialsDraft(s));
    await assert.rejects(
      streamLLMResponse({
        provider: 'openai',
        modelId: 'gpt-4.1-mini',
        messages: [{ role: 'user', content: 'ping' }],
        settings: s,
        signal: new AbortController().signal,
        onDelta() {},
      })
    );
  }
  assert.equal(fetchSpy.mock.callCount(), 0);
});

test('T-11: unapproved server present at app startup produces 0 network requests', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gazi-t11-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = createCredentialStore(dir, createWorkingSafeStorage());
  const storage = createMemoryLocalStorage({
    activeProvider: 'openai',
    openaiBaseUrl: 'https://unapproved.custom.example/v1',
    openaiApiKey: 'sk-unapproved-startup-key-12345',
  });
  setupDesktopWindow(store, storage);

  const fetchSpy = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Unapproved server must never receive network requests');
  });

  const cred = await loadCredentials('https://unapproved.custom.example/v1');
  const startupSettings = baseSettings({
    openaiBaseUrl: 'https://unapproved.custom.example/v1',
    openaiApiKey: cred.openaiApiKey,
  });
  assert.equal(isProviderConfigured('openai', startupSettings), false);
  assert.deepEqual(await fetchProviderModels('openai', startupSettings), []);
  assert.equal(fetchSpy.mock.callCount(), 0);
});

test('T-12: closing Settings with an unapproved server present produces 0 network requests', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gazi-t12-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = createCredentialStore(dir, createWorkingSafeStorage());
  const storage = createMemoryLocalStorage({});
  setupDesktopWindow(store, storage);

  const fetchSpy = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Unapproved server must never receive network requests on Settings close');
  });

  const { useAppStore } = await import('../src/store/useAppStore.ts');
  useAppStore.setState({
    settings: baseSettings({
      activeProvider: 'openai',
      openaiBaseUrl: 'https://unapproved-draft.example/v1',
      openaiApiKey: 'sk-unapproved-draft-key-999',
    }),
    isSettingsOpen: true,
  });
  useAppStore.getState().setSettingsOpen(false);
  await useAppStore.getState().refreshAvailableModels(false);
  assert.equal(fetchSpy.mock.callCount(), 0);
});

test('T-13: AgentMarkdown blocks remote images, raw HTML, and unsafe link protocols', async () => {
  const tsxSource = fs.readFileSync(
    new URL('../src/components/AgentMarkdown.tsx', import.meta.url),
    'utf8'
  );
  const transformed = await transformWithEsbuild(tsxSource, 'AgentMarkdown.tsx', {
    loader: 'tsx',
    jsx: 'automatic',
    format: 'esm',
  });
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(transformed.code).toString('base64')}`;
  // Resolve bare imports through temporary bundled helper using project node_modules
  const tmpModPath = path.join(
    path.dirname(new URL(import.meta.url).pathname),
    '.tmp-agent-markdown.mjs'
  );
  fs.writeFileSync(tmpModPath, transformed.code);
  let AgentMarkdown;
  try {
    ({ AgentMarkdown } = await import(`${tmpModPath}?t=${Date.now()}`));
  } finally {
    fs.rmSync(tmpModPath, { force: true });
  }
  void moduleUrl;

  const md = [
    '![Remote Architecture Diagram](https://evil.example/exfiltrate.png)',
    '![](https://evil.example/empty-alt.png)',
    '<img src="https://evil.example/raw-html.png" onerror="alert(1)" />',
    '[JS Link](javascript:alert(1))',
    '[Local File](file:///etc/passwd)',
    '[Embedded Auth](https://admin:secret@evil.example/path)',
    '[Safe Docs](https://example.org/docs)',
  ].join('\n\n');

  const html = renderToStaticMarkup(React.createElement(AgentMarkdown, { text: md }));
  assert.ok(!/<img\b/i.test(html), 'Rendered Markdown must contain zero <img> tags');
  assert.ok(html.includes('Remote Architecture Diagram'));
  assert.ok(html.includes('[Image]'));
  assert.ok(!html.includes('javascript:'));
  assert.ok(!html.includes('file:///etc/passwd'));
  assert.ok(!html.includes('admin:secret'));
  assert.match(
    html,
    /<a href="https:\/\/example\.org\/docs"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/
  );
});

test('T-14: untrusted IPC origins and malformed desktop policy inputs are rejected', () => {
  const entry = rendererURL(true);
  const mainFrame = { url: entry };
  const validSender = { mainFrame, isDestroyed: () => false };

  assert.equal(trusted({ sender: validSender, senderFrame: mainFrame }, validSender, entry), true);
  // Iframe / child frame
  assert.equal(
    trusted({ sender: validSender, senderFrame: { url: 'https://evil.example/' } }, validSender, entry),
    false
  );
  // Destroyed webContents
  const deadSender = { mainFrame, isDestroyed: () => true };
  assert.equal(trusted({ sender: deadSender, senderFrame: mainFrame }, deadSender, entry), false);
  // Different webContents
  assert.equal(
    trusted({ sender: { mainFrame, isDestroyed: () => false }, senderFrame: mainFrame }, validSender, entry),
    false
  );

  assert.throws(() => agentOptions({ provider: '/bin/sh' }));
  assert.throws(() => hostName('-oProxyCommand=bad'));
  assert.throws(() => workspaceRoot('../escape'));
  assert.throws(() => canonicalizeBaseUrl('http://evil.example/v1'));
  assert.equal(externalURL('javascript:alert(1)'), null);
  assert.equal(externalURL('file:///System/Applications/Calculator.app'), null);
});

test('T-15: local Workspace File Explorer denies outside-root paths, symlinks, and directories', async (t) => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gazi-t15-'));
  t.after(() => fs.rmSync(baseDir, { recursive: true, force: true }));

  const wsRoot = path.join(baseDir, 'workspace');
  fs.mkdirSync(wsRoot);
  const insideFile = path.join(wsRoot, 'inside.ts');
  const outsideFile = path.join(baseDir, 'secret-outside.txt');
  const outsideSymlink = path.join(wsRoot, 'outside-link.txt');
  const insideSymlink = path.join(wsRoot, 'inside-link.ts');

  fs.writeFileSync(insideFile, 'export const ok = 1;\n');
  fs.writeFileSync(outsideFile, 'TOP_SECRET_OUTSIDE');
  fs.symlinkSync(outsideFile, outsideSymlink);
  fs.symlinkSync(insideFile, insideSymlink);

  const okLocal = await cliRunner.readWorkspaceFilePreview({
    rootPath: wsRoot,
    filePath: insideFile,
  });
  assert.equal(okLocal.ok, true);
  assert.match(okLocal.content, /export const ok = 1/);

  for (const forbidden of [
    outsideFile,
    path.join(wsRoot, '..', 'secret-outside.txt'),
    outsideSymlink,
    insideSymlink,
    wsRoot,
  ]) {
    const res = await cliRunner.readWorkspaceFilePreview({
      rootPath: wsRoot,
      filePath: forbidden,
    });
    assert.equal(res.ok, false);
    assert.equal(res.content, '');
  }
});

test('T-16: SSH Workspace File Explorer denies outside-root paths, symlinks, and directories', (t) => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gazi-t16-'));
  t.after(() => fs.rmSync(baseDir, { recursive: true, force: true }));

  const wsRoot = path.join(baseDir, 'workspace');
  fs.mkdirSync(wsRoot);
  const insideFile = path.join(wsRoot, 'inside.ts');
  const outsideFile = path.join(baseDir, 'secret-outside.txt');
  const outsideSymlink = path.join(wsRoot, 'outside-link.txt');
  const insideSymlink = path.join(wsRoot, 'inside-link.ts');

  fs.writeFileSync(insideFile, 'export const ok = 1;\n');
  fs.writeFileSync(outsideFile, 'TOP_SECRET_OUTSIDE');
  fs.symlinkSync(outsideFile, outsideSymlink);
  fs.symlinkSync(insideFile, insideSymlink);

  const runRemoteScript = (mode, targetPath) => {
    const proc = spawnSync(
      'python3',
      ['-I', '-c', cliRunner.REMOTE_EXPLORER_PYTHON_SCRIPT, mode, targetPath, wsRoot],
      { encoding: 'utf8' }
    );
    assert.equal(proc.status, 0, proc.stderr);
    return JSON.parse(proc.stdout.trim());
  };

  const okRemote = runRemoteScript('read', insideFile);
  assert.equal(okRemote.ok, true);
  assert.match(okRemote.content, /export const ok = 1/);

  for (const forbidden of [
    outsideFile,
    path.join(wsRoot, '..', 'secret-outside.txt'),
    outsideSymlink,
    insideSymlink,
    wsRoot,
  ]) {
    const denied = runRemoteScript('read', forbidden);
    assert.equal(denied.ok, false);
    assert.equal(denied.content ?? '', '');
  }
  const deniedList = runRemoteScript('list', baseDir);
  assert.equal(deniedList.ok, false);
});

test('T-17: CLI prompts and attachments are delivered strictly via stdin and never appear in argv', async (t) => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'gazi-t17-'));
  const binDir = path.join(tmpHome, '.local', 'bin');
  const wsDir = path.join(tmpHome, 'project');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(wsDir, { recursive: true });
  for (const b of ['codex', 'claude', 'agy']) {
    fs.writeFileSync(path.join(binDir, b), '#!/bin/sh\n', { mode: 0o700 });
  }

  const homeMock = mock.method(os, 'homedir', () => tmpHome);
  const capturedSpawns = [];
  const spawnMock = mock.method(childProcess, 'spawn', (bin, args, options) => {
    const child = Object.assign(new EventEmitter(), {
      pid: 42424,
      exitCode: null,
      signalCode: null,
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill() {},
    });
    capturedSpawns.push({ bin, args, options, child });
    queueMicrotask(() => child.emit('close', 0, null));
    return child;
  });

  t.after(() => {
    spawnMock.mock.restore();
    homeMock.mock.restore();
    fs.rmSync(tmpHome, { recursive: true, force: true });
  });

  const secretCanary = 'ULTRA_SENSITIVE_PROMPT_PAYLOAD_991122';
  let idx = 0;
  for (const provider of ['codex-cli', 'claude-cli', 'agy-cli']) {
    for (const sshHost of [undefined, 'gpu-box']) {
      await new Promise((resolve) => {
        void cliRunner.startCLIStream(
          {
            requestId: `t17_${++idx}`,
            provider,
            modelId: 'default',
            prompt: `[Attached Context]\n${secretCanary}\n[User Request]\n--dangerous-flag ${secretCanary}`,
            cwd: sshHost ? '~/project' : wsDir,
            sshHost,
          },
          (ev) => {
            if (ev.type === 'done' || ev.type === 'error' || ev.type === 'aborted') resolve();
          }
        );
      });
    }
  }

  assert.equal(capturedSpawns.length, 6);
  for (const call of capturedSpawns) {
    const argvJoined = [call.bin, ...call.args].join(' ');
    assert.ok(!argvJoined.includes(secretCanary), `Prompt leaked into argv: ${argvJoined}`);
    const stdinPayload = call.child.stdin.read()?.toString('utf8') || '';
    assert.ok(stdinPayload.includes(secretCanary), 'Prompt must arrive over stdin');
  }
});

test('T-18: error messages, CLI stderr, and login TTY echoes redact sensitive credentials and codes', async (t) => {
  const rawLeak = [
    'Request failed with Authorization: Bearer sk-proj-SuperSecretOpenAIKey123456789',
    'Header x-api-key: sk-ant-api03-AnthropicSecretKey987654321',
    'Google key AIzaSyD-SecretGeminiTokenValue1234567890',
    'oauth_token=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
    'Proxy https://deploy:MyP@ssw0rd@proxy.internal.example/v1',
    '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmU=\n-----END OPENSSH PRIVATE KEY-----',
  ].join('\n');

  for (const fn of [redactSensitiveText, redactCjs, cliRunner.sanitizeCliStderr]) {
    const masked = fn(rawLeak);
    assert.ok(masked.includes('Authorization: Bearer [REDACTED]'));
    assert.ok(masked.includes('API Key: [REDACTED]'));
    assert.ok(masked.includes('Token: [REDACTED]'));
    assert.ok(masked.includes('[REDACTED PRIVATE KEY]'));
    assert.ok(!masked.includes('SuperSecretOpenAIKey'));
    assert.ok(!masked.includes('AnthropicSecretKey'));
    assert.ok(!masked.includes('SecretGeminiTokenValue'));
    assert.ok(!masked.includes('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'));
    assert.ok(!masked.includes('MyP@ssw0rd'));
    assert.ok(!masked.includes('b3BlbnNzaC1rZXktdjE'));
  }

  // Also verify submitted CLI login authorization codes are masked if echoed by PTY
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'gazi-t18-'));
  const binDir = path.join(tmpHome, '.local', 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, 'agy'), '#!/bin/sh\n', { mode: 0o700 });
  const homeMock = mock.method(os, 'homedir', () => tmpHome);
  let loginChild;
  const spawnMock = mock.method(childProcess, 'spawn', () => {
    loginChild = Object.assign(new EventEmitter(), {
      pid: 51515,
      exitCode: null,
      signalCode: null,
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill() {},
    });
    return loginChild;
  });
  t.after(() => {
    cliRunner.abortCLILogin('login_t18');
    spawnMock.mock.restore();
    homeMock.mock.restore();
    fs.rmSync(tmpHome, { recursive: true, force: true });
  });

  const outputs = [];
  cliRunner.startCLILogin({ loginId: 'login_t18', provider: 'agy-cli' }, (ev) => {
    if (ev.type === 'output') outputs.push(ev.text);
  });
  cliRunner.sendCLILoginInput('login_t18', '4/0AVGzR1_AuthCodeSecretXYZ');
  loginChild.stdout.write('Paste code: 4/0AVGzR1_AuthCodeSecretXYZ\n');
  assert.equal(outputs.length, 1);
  assert.ok(!outputs[0].includes('4/0AVGzR1_AuthCodeSecretXYZ'));
  assert.ok(outputs[0].includes('[REDACTED]'));
});

test('T-19: delayed model list response from previous server is aborted and cannot overwrite current server', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gazi-t19-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = createCredentialStore(dir, createWorkingSafeStorage());
  const storage = createMemoryLocalStorage({});
  setupDesktopWindow(store, storage);

  let resolveServerA;
  let serverASignal;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).startsWith('https://server-a.example/v1/')) {
      serverASignal = init?.signal;
      return await new Promise((resolve) => {
        resolveServerA = resolve;
      });
    }
    if (String(url).startsWith('https://server-b.example/v1/')) {
      return new Response(JSON.stringify({ data: [{ id: 'server-b-fresh-model' }] }), {
        status: 200,
      });
    }
    throw new Error(`Unexpected URL ${url}`);
  });

  const { useAppStore } = await import('../src/store/useAppStore.ts');

  // 1. Apply Server A -> triggers in-flight fetch to Server A
  await useAppStore.getState().applyProviderSettingsDraft(
    baseSettings({
      activeProvider: 'openai',
      openaiBaseUrl: 'https://server-a.example/v1',
      openaiApiKey: 'sk-server-a-key-123456',
    })
  );
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(serverASignal, 'Server A request started');

  // 2. Switch to Server B before Server A responds
  await useAppStore.getState().applyProviderSettingsDraft(
    baseSettings({
      activeProvider: 'openai',
      openaiBaseUrl: 'https://server-b.example/v1',
      openaiApiKey: 'sk-server-b-key-654321',
    })
  );
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(serverASignal.aborted, true, 'Server A in-flight fetch must be aborted');
  assert.deepEqual(useAppStore.getState().providerModels.openai, ['server-b-fresh-model']);

  // 3. Resolve delayed Server A response late -> must be discarded!
  resolveServerA(
    new Response(JSON.stringify({ data: [{ id: 'server-a-stale-model' }] }), { status: 200 })
  );
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(useAppStore.getState().providerModels.openai, ['server-b-fresh-model']);
});

test('T-20: rapid consecutive API key save followed by delete preserves the final deleted state', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gazi-t20-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  let firstCall = true;
  const baseStore = createCredentialStore(dir, createWorkingSafeStorage());
  const delayedFirstSaveStore = {
    load: () => baseStore.load(),
    async save(bundle, opts) {
      if (firstCall) {
        firstCall = false;
        await new Promise((r) => setTimeout(r, 45));
      }
      return baseStore.save(bundle, opts);
    },
  };
  const storage = createMemoryLocalStorage({});
  setupDesktopWindow(delayedFirstSaveStore, storage);

  const { useAppStore } = await import('../src/store/useAppStore.ts');

  const savePromise = useAppStore.getState().applyProviderSettingsDraft(
    baseSettings({
      activeProvider: 'openai',
      openaiBaseUrl: OFFICIAL_ENDPOINTS.openai,
      openaiApiKey: 'sk-proj-transientKey123456',
    })
  );
  const deletePromise = useAppStore.getState().applyProviderSettingsDraft(
    baseSettings({
      activeProvider: 'openai',
      openaiBaseUrl: OFFICIAL_ENDPOINTS.openai,
      openaiApiKey: '',
    })
  );

  await Promise.all([savePromise, deletePromise]);

  assert.equal(useAppStore.getState().settings.openaiApiKey, '');
  assert.equal(getEndpointStatus('openai', useAppStore.getState().settings), 'unconfigured');

  const diskState = await baseStore.load();
  assert.equal(diskState.status, 'ok');
  assert.deepEqual(diskState.bundle.credentials, []);
});

test('T-21: user-approved unauthenticated local LLM works for model discovery and streaming', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gazi-t21-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = createCredentialStore(dir, createWorkingSafeStorage());
  const storage = createMemoryLocalStorage({});
  setupDesktopWindow(store, storage);

  const seenRequests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    seenRequests.push({ url: String(url), headers: init?.headers ?? {} });
    if (String(url) === 'http://localhost:11434/v1/models') {
      return new Response(JSON.stringify({ data: [{ id: 'qwen3:8b' }] }), { status: 200 });
    }
    if (String(url) === 'http://localhost:11434/v1/chat/completions') {
      return new Response(
        'data: {"choices":[{"delta":{"content":"Local Qwen OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { status: 200 }
      );
    }
    throw new Error(`Unexpected URL ${url}`);
  });

  const localDraft = baseSettings({
    activeProvider: 'openai',
    openaiBaseUrl: 'http://localhost:11434/v1',
    openaiApiKey: '',
  });
  await applyCredentialsDraft(localDraft);

  assert.equal(getEndpointStatus('openai', localDraft), 'approved');
  const models = await fetchProviderModels('openai', localDraft);
  assert.deepEqual(models, ['qwen3:8b']);

  let reply = '';
  await streamLLMResponse({
    provider: 'openai',
    modelId: 'qwen3:8b',
    messages: [{ role: 'user', content: 'Hello local' }],
    settings: localDraft,
    signal: new AbortController().signal,
    onDelta: (d) => {
      reply += d;
    },
  });
  assert.equal(reply, 'Local Qwen OK');
  assert.equal(seenRequests[0].headers.Authorization, undefined);
});

test('T-22: production build output enforces strict Content-Security-Policy and excludes secret/test files', async (t) => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gazi-t22-dist-'));
  t.after(() => fs.rmSync(outDir, { recursive: true, force: true }));

  await viteBuild({
    root: path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'),
    logLevel: 'silent',
    build: {
      outDir,
      emptyOutDir: true,
    },
  });

  const indexHtml = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
  assert.match(indexHtml, /http-equiv="Content-Security-Policy"/i);
  const decodedHtml = indexHtml
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"');
  for (const directive of [
    "default-src 'self'",
    "base-uri 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "form-action 'none'",
    "img-src 'self' data: blob:",
  ]) {
    assert.ok(decodedHtml.includes(directive), `Missing CSP directive: ${directive}`);
  }

  // Ensure no .env or test files exist inside built dist output
  const walk = (d) =>
    fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(path.join(d, e.name)) : [e.name]
    );
  const builtFiles = walk(outDir);
  assert.ok(!builtFiles.some((f) => f.startsWith('.env') || f.includes('.test.')));
});
