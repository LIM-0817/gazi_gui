const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');

const GITHUB_OWNER = 'LIM-0817';
const GITHUB_REPO = 'gazi_gui';
const LATEST_RELEASE_API_URL = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;
const MAX_REDIRECTS = 5;
const MAX_DMG_BYTES = 512 * 1024 * 1024; // 512 MB hard cap

const TRUSTED_RELEASE_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
]);

function normalizeVersion(raw) {
  return String(raw || '')
    .trim()
    .replace(/^v/i, '');
}

function compareSemver(a, b) {
  const parse = (v) =>
    normalizeVersion(v)
      .split('-')[0]
      .split('.')
      .slice(0, 3)
      .map((n) => {
        const num = Number.parseInt(n, 10);
        return Number.isFinite(num) && num >= 0 ? num : 0;
      });
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

function isTrustedReleaseUrl(rawUrl, allowLoopbackForTests = false) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username || parsed.password) return false;
    if (allowLoopbackForTests && parsed.protocol === 'http:') {
      return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
    }
    if (parsed.protocol !== 'https:') return false;
    return TRUSTED_RELEASE_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function isValidDmgAssetName(name) {
  return typeof name === 'string' && /^GaziGUI-[0-9A-Za-z._-]+\.dmg$/.test(name);
}

function parseSha256Sums(rawText, targetFileName) {
  if (typeof rawText !== 'string' || !targetFileName) return null;
  for (const line of rawText.split(/\r?\n/)) {
    const m = line.trim().match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);
    if (!m) continue;
    const hash = m[1].toLowerCase();
    const file = path.basename(m[2].trim());
    if (file === targetFileName) return hash;
  }
  return null;
}

function requestWithRedirects(rawUrl, opts = {}, redirectCount = 0) {
  const { headers = {}, timeoutMs = 15000, signal, allowLoopbackForTests = false, requestImpl } = opts;

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Update download cancelled.'));
      return;
    }
    if (!isTrustedReleaseUrl(rawUrl, allowLoopbackForTests)) {
      reject(new Error('Blocked untrusted update URL.'));
      return;
    }
    if (typeof requestImpl === 'function') {
      Promise.resolve(requestImpl(rawUrl, { headers, signal })).then(resolve, reject);
      return;
    }

    const parsed = new URL(rawUrl);
    const transport = parsed.protocol === 'http:' ? http : https;
    const req = transport.request(
      parsed,
      {
        method: 'GET',
        headers: {
          'User-Agent': 'GaziGUI-Updater',
          ...headers,
        },
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirectCount >= MAX_REDIRECTS) {
            reject(new Error('Too many redirects while fetching update.'));
            return;
          }
          let nextUrl;
          try {
            nextUrl = new URL(res.headers.location, parsed).href;
          } catch {
            reject(new Error('Invalid redirect URL while fetching update.'));
            return;
          }
          requestWithRedirects(nextUrl, opts, redirectCount + 1).then(resolve, reject);
          return;
        }
        resolve(res);
      }
    );

    const onAbort = () => {
      req.destroy(new Error('Update download cancelled.'));
    };
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
      req.once('close', () => signal.removeEventListener('abort', onAbort));
    }

    req.on('timeout', () => {
      req.destroy(new Error('Update request timed out.'));
    });
    req.on('error', reject);
    req.end();
  });
}

async function fetchText(rawUrl, opts = {}) {
  const res = await requestWithRedirects(rawUrl, opts);
  const status = res.statusCode || 0;
  if (status < 200 || status >= 300) {
    res.resume();
    throw new Error(`Update server responded with HTTP ${status}.`);
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of res) {
    total += chunk.length;
    if (total > 2 * 1024 * 1024) {
      res.destroy();
      throw new Error('Update metadata response exceeded size limit.');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function checkForUpdates({
  currentVersion,
  apiUrl = LATEST_RELEASE_API_URL,
  allowLoopbackForTests = false,
  requestImpl,
} = {}) {
  const current = normalizeVersion(currentVersion || '0.0.0');
  try {
    const raw = await fetchText(apiUrl, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `GaziGUI/${current}`,
      },
      timeoutMs: 10000,
      allowLoopbackForTests,
      requestImpl,
    });
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object' || data.draft || data.prerelease) {
      return {
        ok: true,
        currentVersion: current,
        latestVersion: current,
        updateAvailable: false,
      };
    }

    const latestVersion = normalizeVersion(data.tag_name || data.name || '');
    const assets = Array.isArray(data.assets) ? data.assets : [];
    const dmgAsset =
      assets.find(
        (a) => typeof a?.name === 'string' && /arm64\.dmg$/i.test(a.name) && isValidDmgAssetName(a.name)
      ) ||
      assets.find((a) => isValidDmgAssetName(a?.name));
    const checksumAsset = assets.find((a) => a?.name === 'SHA256SUMS');

    const releaseUrl =
      typeof data.html_url === 'string' && isTrustedReleaseUrl(data.html_url, allowLoopbackForTests)
        ? data.html_url
        : `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;

    const dmgDownloadUrl =
      typeof dmgAsset?.browser_download_url === 'string' &&
      isTrustedReleaseUrl(dmgAsset.browser_download_url, allowLoopbackForTests)
        ? dmgAsset.browser_download_url
        : null;

    const checksumUrl =
      typeof checksumAsset?.browser_download_url === 'string' &&
      isTrustedReleaseUrl(checksumAsset.browser_download_url, allowLoopbackForTests)
        ? checksumAsset.browser_download_url
        : null;

    const updateAvailable = Boolean(
      latestVersion && compareSemver(latestVersion, current) > 0 && dmgDownloadUrl && checksumUrl
    );

    return {
      ok: true,
      currentVersion: current,
      latestVersion: latestVersion || current,
      updateAvailable,
      releaseName: typeof data.name === 'string' ? data.name : `GaziGUI v${latestVersion}`,
      releaseUrl,
      dmgAssetName: dmgAsset?.name || null,
      dmgDownloadUrl,
      dmgSize: typeof dmgAsset?.size === 'number' ? dmgAsset.size : 0,
      checksumUrl,
    };
  } catch (err) {
    return {
      ok: false,
      currentVersion: current,
      latestVersion: current,
      updateAvailable: false,
      error: err instanceof Error ? err.message : 'Unable to check for updates.',
    };
  }
}

async function downloadAndVerifyUpdate({
  dmgDownloadUrl,
  dmgAssetName,
  checksumUrl,
  destDir,
  onProgress,
  signal,
  allowLoopbackForTests = false,
  requestImpl,
}) {
  if (!isValidDmgAssetName(dmgAssetName)) {
    throw new Error('Invalid update installer filename.');
  }
  if (!isTrustedReleaseUrl(dmgDownloadUrl, allowLoopbackForTests)) {
    throw new Error('Blocked untrusted installer download URL.');
  }
  if (!isTrustedReleaseUrl(checksumUrl, allowLoopbackForTests)) {
    throw new Error('Blocked untrusted checksum URL.');
  }

  const emit = (payload) => {
    try {
      onProgress?.(payload);
    } catch {
      // ignore progress callback errors
    }
  };

  emit({ phase: 'fetching-checksum', percent: 0, downloadedBytes: 0, totalBytes: 0 });
  const sumsText = await fetchText(checksumUrl, {
    timeoutMs: 12000,
    signal,
    allowLoopbackForTests,
    requestImpl,
  });
  const expectedHash = parseSha256Sums(sumsText, dmgAssetName);
  if (!expectedHash) {
    throw new Error(`SHA-256 checksum for ${dmgAssetName} was not found in SHA256SUMS.`);
  }

  const targetDir = destDir || path.join(os.tmpdir(), 'gazi-updates');
  fs.mkdirSync(targetDir, { recursive: true });
  const finalPath = path.join(targetDir, dmgAssetName);
  const partPath = `${finalPath}.${Date.now().toString(36)}.part`;

  const res = await requestWithRedirects(dmgDownloadUrl, {
    timeoutMs: 30000,
    signal,
    allowLoopbackForTests,
    requestImpl,
  });
  const status = res.statusCode || 0;
  if (status < 200 || status >= 300) {
    res.resume();
    throw new Error(`Installer download failed with HTTP ${status}.`);
  }

  const totalBytes = Number.parseInt(String(res.headers['content-length'] || '0'), 10) || 0;
  if (totalBytes > MAX_DMG_BYTES) {
    res.destroy();
    throw new Error('Installer file exceeded maximum allowed size.');
  }

  const hash = crypto.createHash('sha256');
  const writeStream = fs.createWriteStream(partPath, { mode: 0o644 });
  let downloadedBytes = 0;
  let lastEmitAt = 0;

  try {
    await new Promise((resolve, reject) => {
      const fail = (err) => {
        res.destroy();
        writeStream.destroy();
        reject(err);
      };

      const onAbort = () => fail(new Error('Update download cancelled.'));
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }

      res.on('data', (chunk) => {
        downloadedBytes += chunk.length;
        if (downloadedBytes > MAX_DMG_BYTES) {
          fail(new Error('Installer file exceeded maximum allowed size.'));
          return;
        }
        hash.update(chunk);
        if (!writeStream.write(chunk)) {
          res.pause();
          writeStream.once('drain', () => res.resume());
        }
        const now = Date.now();
        if (now - lastEmitAt >= 120 || (totalBytes > 0 && downloadedBytes >= totalBytes)) {
          lastEmitAt = now;
          const percent =
            totalBytes > 0 ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100)) : 0;
          emit({ phase: 'downloading', percent, downloadedBytes, totalBytes });
        }
      });

      res.on('error', fail);
      writeStream.on('error', fail);
      res.on('end', () => {
        writeStream.end(() => {
          if (signal) signal.removeEventListener('abort', onAbort);
          resolve();
        });
      });
    });

    emit({ phase: 'verifying', percent: 100, downloadedBytes, totalBytes: totalBytes || downloadedBytes });
    const actualHash = hash.digest('hex');
    if (actualHash !== expectedHash) {
      throw new Error('SHA-256 integrity verification failed. Downloaded file was discarded.');
    }

    fs.renameSync(partPath, finalPath);
    return {
      ok: true,
      filePath: finalPath,
      sha256: actualHash,
    };
  } catch (err) {
    try {
      fs.rmSync(partPath, { force: true });
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

module.exports = {
  LATEST_RELEASE_API_URL,
  compareSemver,
  isTrustedReleaseUrl,
  isValidDmgAssetName,
  parseSha256Sums,
  checkForUpdates,
  downloadAndVerifyUpdate,
};
