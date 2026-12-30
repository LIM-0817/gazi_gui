const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');

const {
  compareSemver,
  isTrustedReleaseUrl,
  isValidDmgAssetName,
  parseSha256Sums,
  checkForUpdates,
  downloadAndVerifyUpdate,
} = require('../electron/appUpdater.cjs');

function mockStreamResponse(bodyBuffer, statusCode = 200) {
  const buf = Buffer.isBuffer(bodyBuffer) ? bodyBuffer : Buffer.from(String(bodyBuffer), 'utf8');
  const stream = Readable.from([buf]);
  stream.statusCode = statusCode;
  stream.headers = { 'content-length': String(buf.length) };
  return stream;
}

test('appUpdater validates semver, trusted GitHub hosts, DMG names, and SHA256SUMS', () => {
  assert.equal(compareSemver('v0.2.3', '0.2.2'), 1);
  assert.equal(compareSemver('0.2.2', 'v0.2.2'), 0);
  assert.equal(compareSemver('0.2.1', '0.2.2'), -1);
  assert.equal(compareSemver('1.0.0', '0.9.9'), 1);

  assert.equal(isTrustedReleaseUrl('https://github.com/LIM-0817/gazi_gui/releases/latest'), true);
  assert.equal(isTrustedReleaseUrl('https://api.github.com/repos/LIM-0817/gazi_gui/releases/latest'), true);
  assert.equal(isTrustedReleaseUrl('https://objects.githubusercontent.com/file.dmg'), true);
  assert.equal(isTrustedReleaseUrl('http://github.com/LIM-0817/gazi_gui'), false);
  assert.equal(isTrustedReleaseUrl('https://evil.example/GaziGUI-0.2.3-arm64.dmg'), false);
  assert.equal(isTrustedReleaseUrl('https://user:pass@github.com/file.dmg'), false);

  assert.equal(isValidDmgAssetName('GaziGUI-0.2.3-arm64.dmg'), true);
  assert.equal(isValidDmgAssetName('../GaziGUI-0.2.3-arm64.dmg'), false);
  assert.equal(isValidDmgAssetName('evil.sh'), false);

  const hash = 'a'.repeat(64);
  const sums = `${hash}  GaziGUI-0.2.3-arm64.dmg\n${'b'.repeat(64)}  latest-mac.yml\n`;
  assert.equal(parseSha256Sums(sums, 'GaziGUI-0.2.3-arm64.dmg'), hash);
  assert.equal(parseSha256Sums(sums, 'GaziGUI-9.9.9-arm64.dmg'), null);
});

test('appUpdater verifies SHA-256 on download and discards tampered installers', async () => {
  const validPayload = Buffer.from('FAKE-DMG-CONTENT-FOR-VERIFICATION-' + 'X'.repeat(4096));
  const validSha256 = crypto.createHash('sha256').update(validPayload).digest('hex');
  let serveTampered = false;

  const requestImpl = async (url) => {
    if (url === 'https://api.github.com/repos/LIM-0817/gazi_gui/releases/latest') {
      return mockStreamResponse(
        JSON.stringify({
          tag_name: 'v0.2.3',
          name: 'GaziGUI v0.2.3',
          html_url: 'https://github.com/LIM-0817/gazi_gui/releases/tag/v0.2.3',
          assets: [
            {
              name: 'GaziGUI-0.2.3-arm64.dmg',
              size: validPayload.length,
              browser_download_url:
                'https://github.com/LIM-0817/gazi_gui/releases/download/v0.2.3/GaziGUI-0.2.3-arm64.dmg',
            },
            {
              name: 'SHA256SUMS',
              size: 120,
              browser_download_url:
                'https://github.com/LIM-0817/gazi_gui/releases/download/v0.2.3/SHA256SUMS',
            },
          ],
        })
      );
    }
    if (url.endsWith('/SHA256SUMS')) {
      return mockStreamResponse(`${validSha256}  GaziGUI-0.2.3-arm64.dmg\n`);
    }
    if (url.endsWith('/GaziGUI-0.2.3-arm64.dmg')) {
      return mockStreamResponse(serveTampered ? Buffer.from('TAMPERED-DMG-BYTES') : validPayload);
    }
    return mockStreamResponse('Not found', 404);
  };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gazi-updater-test-'));
  try {
    const info = await checkForUpdates({
      currentVersion: '0.2.2',
      requestImpl,
    });
    assert.equal(info.ok, true);
    assert.equal(info.updateAvailable, true);
    assert.equal(info.latestVersion, '0.2.3');
    assert.equal(info.dmgAssetName, 'GaziGUI-0.2.3-arm64.dmg');

    // 1) Valid SHA-256 download succeeds and writes verified file
    const phases = [];
    const okRes = await downloadAndVerifyUpdate({
      dmgDownloadUrl: info.dmgDownloadUrl,
      dmgAssetName: info.dmgAssetName,
      checksumUrl: info.checksumUrl,
      destDir: tmpDir,
      onProgress: (ev) => phases.push(ev.phase),
      requestImpl,
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.sha256, validSha256);
    assert.equal(fs.existsSync(okRes.filePath), true);
    assert.ok(phases.includes('fetching-checksum'));
    assert.ok(phases.includes('downloading'));
    assert.ok(phases.includes('verifying'));

    // 2) Tampered installer fails closed and leaves zero partial files behind
    const tamperedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gazi-updater-tampered-'));
    serveTampered = true;
    try {
      await assert.rejects(
        () =>
          downloadAndVerifyUpdate({
            dmgDownloadUrl: info.dmgDownloadUrl,
            dmgAssetName: info.dmgAssetName,
            checksumUrl: info.checksumUrl,
            destDir: tamperedDir,
            requestImpl,
          }),
        /SHA-256 integrity verification failed/
      );
      assert.deepEqual(fs.readdirSync(tamperedDir), []);
    } finally {
      fs.rmSync(tamperedDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
