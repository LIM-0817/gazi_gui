const { execFileSync, spawnSync } = require('node:child_process');
const path = require('node:path');

/**
 * Verifies the actual macOS .app bundle signature rather than trusting
 * CSC_LINK / CSC_NAME environment variables alone (SEC-12).
 * If no valid Apple Developer ID signature is present on the bundle,
 * applies a deep ad-hoc signature and strictly verifies the result.
 */
function hasVerifiedDeveloperSignature(appPath) {
  const info = spawnSync('codesign', ['-dv', '--verbose=2', appPath], {
    encoding: 'utf8',
  });
  if (info.status !== 0) return false;
  const details = `${info.stdout || ''}\n${info.stderr || ''}`;
  if (!/^Authority=/m.test(details) || /^Signature=adhoc$/m.test(details)) {
    return false;
  }
  const verify = spawnSync('codesign', ['--verify', '--deep', '--strict', appPath], {
    encoding: 'utf8',
  });
  return verify.status === 0;
}

exports.default = async function afterSign(context) {
  if (context.electronPlatformName !== 'darwin') return;

  const appName = context.packager.appInfo.productFilename;
  const appPath = path.join(context.appOutDir, `${appName}.app`);

  if (!hasVerifiedDeveloperSignature(appPath)) {
    console.log(`  • applying deep ad-hoc macOS code signature  app=${appPath}`);
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], {
      stdio: 'inherit',
    });
  } else {
    console.log(`  • verified existing Apple certificate signature  app=${appPath}`);
  }

  execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath], {
    stdio: 'inherit',
  });
};
