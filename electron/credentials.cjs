const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ALLOWED_PROVIDERS = new Set(['openai', 'anthropic', 'gemini']);
const OFFICIAL_URLS = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
};

function canonicalizeBaseUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 2048 || /[\r\n\0?#]/.test(raw)) {
    throw new Error('Invalid credential endpoint URL.');
  }
  const url = new URL(raw.trim());
  const loopback = ['localhost', '127.0.0.1'].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:'))
  ) {
    throw new Error('Unsupported credential endpoint URL.');
  }
  const cleanPath = url.pathname.replace(/\/+$/, '');
  return `${url.origin}${cleanPath}`;
}

function validateStringField(v, maxLen = 8192) {
  if (typeof v !== 'string' || v.length > maxLen || /[\r\n\0]/.test(v)) {
    throw new Error('Invalid credential format.');
  }
  return v;
}

function normalizeStoredBundle(parsed) {
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid credential bundle.');
  }

  // Upgrade v1 format ({ openaiOrigin, openaiApiKey, anthropicApiKey, geminiApiKey })
  if (!Array.isArray(parsed.credentials) && ('openaiApiKey' in parsed || 'anthropicApiKey' in parsed || 'geminiApiKey' in parsed)) {
    const openaiOrigin = validateStringField(parsed.openaiOrigin ?? '', 2048);
    const openaiApiKey = validateStringField(parsed.openaiApiKey ?? '');
    const anthropicApiKey = validateStringField(parsed.anthropicApiKey ?? '');
    const geminiApiKey = validateStringField(parsed.geminiApiKey ?? '');
    const migrated = [];

    if (openaiApiKey) {
      if (openaiOrigin === 'https://api.openai.com') {
        migrated.push({
          provider: 'openai',
          baseUrl: OFFICIAL_URLS.openai,
          apiKey: openaiApiKey,
          approvedAt: 1,
          schemaVersion: 2,
        });
      } else if (openaiOrigin) {
        // v1 only recorded origin without pathname; keep approvedAt=0 so custom full path requires explicit confirmation
        const canonical = canonicalizeBaseUrl(openaiOrigin);
        migrated.push({
          provider: 'openai',
          baseUrl: canonical,
          apiKey: openaiApiKey,
          approvedAt: 0,
          schemaVersion: 2,
        });
      }
    }
    if (anthropicApiKey) {
      migrated.push({
        provider: 'anthropic',
        baseUrl: OFFICIAL_URLS.anthropic,
        apiKey: anthropicApiKey,
        approvedAt: 1,
        schemaVersion: 2,
      });
    }
    if (geminiApiKey) {
      migrated.push({
        provider: 'gemini',
        baseUrl: OFFICIAL_URLS.gemini,
        apiKey: geminiApiKey,
        approvedAt: 1,
        schemaVersion: 2,
      });
    }
    return { schemaVersion: 2, credentials: migrated };
  }

  if (!Array.isArray(parsed.credentials) || parsed.credentials.length > 16) {
    throw new Error('Invalid credential entries.');
  }

  const seenProviders = new Set();
  const credentials = [];
  for (const item of parsed.credentials) {
    if (!item || typeof item !== 'object') throw new Error('Invalid credential item.');
    const provider = validateStringField(item.provider, 32);
    if (!ALLOWED_PROVIDERS.has(provider) || seenProviders.has(provider)) {
      throw new Error('Invalid or duplicate credential provider.');
    }
    seenProviders.add(provider);
    const baseUrl = canonicalizeBaseUrl(item.baseUrl);
    const apiKey = validateStringField(item.apiKey, 8192).trim();
    if (!apiKey) continue;
    const approvedAt =
      typeof item.approvedAt === 'number' && Number.isFinite(item.approvedAt) && item.approvedAt >= 0
        ? Math.floor(item.approvedAt)
        : 0;
    const schemaVersion =
      typeof item.schemaVersion === 'number' && Number.isFinite(item.schemaVersion)
        ? Math.floor(item.schemaVersion)
        : 2;
    credentials.push({ provider, baseUrl, apiKey, approvedAt, schemaVersion });
  }

  return { schemaVersion: 2, credentials };
}

function createCredentialStore(dir, storage) {
  const filename = path.join(dir, 'provider-keys.bin');
  let corruptedOnDisk = false;
  let writeQueue = Promise.resolve();

  async function isAvailable() {
    if (!storage) return false;
    if (process.platform === 'linux' && typeof storage.getSelectedStorageBackend === 'function') {
      if (storage.getSelectedStorageBackend() === 'basic_text') return false;
    }
    if (typeof storage.isAsyncEncryptionAvailable === 'function') {
      try {
        return Boolean(await storage.isAsyncEncryptionAvailable());
      } catch {
        return false;
      }
    }
    if (typeof storage.isEncryptionAvailable === 'function') {
      return Boolean(storage.isEncryptionAvailable());
    }
    return false;
  }

  async function encrypt(plainText) {
    if (typeof storage.encryptStringAsync === 'function') {
      return storage.encryptStringAsync(plainText);
    }
    return storage.encryptString(plainText);
  }

  async function decrypt(buffer) {
    if (typeof storage.decryptStringAsync === 'function') {
      const res = await storage.decryptStringAsync(buffer);
      if (res && typeof res === 'object' && typeof res.result === 'string') {
        return { text: res.result, shouldReEncrypt: Boolean(res.shouldReEncrypt) };
      }
      if (typeof res === 'string') {
        return { text: res, shouldReEncrypt: false };
      }
      throw new Error('Unexpected async decrypt payload.');
    }
    return { text: storage.decryptString(buffer), shouldReEncrypt: false };
  }

  function atomicWriteBytes(bytes) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${filename}.${crypto.randomUUID()}`;
    try {
      fs.writeFileSync(tmp, bytes, { flag: 'wx', mode: 0o600 });
      fs.renameSync(tmp, filename);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }

  async function readAndVerifyFromDisk() {
    const rawBytes = fs.readFileSync(filename);
    const { text, shouldReEncrypt } = await decrypt(rawBytes);
    const bundle = normalizeStoredBundle(JSON.parse(text));
    return { bundle, shouldReEncrypt };
  }

  async function performSave(value, opts = {}) {
    let cleanBundle;
    try {
      cleanBundle = normalizeStoredBundle(value);
    } catch {
      return { status: 'failed', error: 'Invalid credential format.' };
    }

    if (!(await isAvailable())) {
      return { status: 'unavailable', error: 'Secure storage unavailable.' };
    }

    const fileExists = fs.existsSync(filename);
    if (corruptedOnDisk && fileExists && !opts.overwriteCorrupted) {
      return {
        status: 'failed',
        error: 'Existing encrypted credentials could not be decrypted and were preserved.',
      };
    }

    if (cleanBundle.credentials.length === 0 && fileExists && !opts.allowEmptyOverwrite) {
      return {
        status: 'failed',
        error: 'Refused to overwrite existing encrypted credentials with an empty payload.',
      };
    }

    const serialized = JSON.stringify(cleanBundle);
    let previousBytes = null;
    if (fileExists) {
      try {
        previousBytes = fs.readFileSync(filename);
      } catch {
        previousBytes = null;
      }
    }

    try {
      const encryptedBytes = await encrypt(serialized);
      atomicWriteBytes(encryptedBytes);

      const { bundle: verifiedBundle } = await readAndVerifyFromDisk();
      if (JSON.stringify(verifiedBundle) !== serialized) {
        throw new Error('Encrypted credential read-back mismatch.');
      }

      corruptedOnDisk = false;
      return { status: 'saved' };
    } catch {
      if (previousBytes) {
        try {
          atomicWriteBytes(previousBytes);
        } catch {
          // ignore rollback failure
        }
      } else {
        fs.rmSync(filename, { force: true });
      }
      return { status: 'failed', error: 'Failed to encrypt and verify credentials.' };
    }
  }

  return {
    async load() {
      if (!fs.existsSync(filename)) {
        if (!(await isAvailable())) {
          return { status: 'unavailable', bundle: null, error: 'Secure storage unavailable.' };
        }
        return { status: 'empty', bundle: null };
      }

      if (!(await isAvailable())) {
        return { status: 'unavailable', bundle: null, error: 'Secure storage unavailable.' };
      }

      try {
        const { bundle, shouldReEncrypt } = await readAndVerifyFromDisk();
        corruptedOnDisk = false;
        if (shouldReEncrypt) {
          void performSave(bundle, { allowEmptyOverwrite: true });
        }
        return { status: 'ok', bundle };
      } catch {
        corruptedOnDisk = true;
        return {
          status: 'corrupted',
          bundle: null,
          error: 'Stored credentials could not be decrypted. Existing encrypted file was preserved.',
        };
      }
    },

    save(value, opts = {}) {
      const next = writeQueue.then(
        () => performSave(value, opts),
        () => performSave(value, opts)
      );
      writeQueue = next.catch(() => {});
      return next;
    },
  };
}

module.exports = { createCredentialStore, canonicalizeBaseUrl };
