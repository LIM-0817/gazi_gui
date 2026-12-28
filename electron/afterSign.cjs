const { execFileSync } = require('node:child_process');
const path = require('node:path');

/**
 * Ensures the packaged macOS .app bundle has a valid deep ad-hoc code signature
 * when no Apple Developer ID certificate is configured.
 * Apple Silicon macOS requires a valid signature (even ad-hoc) to avoid
 * "app is damaged and can't be opened" errors.
 */
exports.default = async function afterSign(context) {
  if (context.electronPlatformName !== 'darwin') return;

  const appName = context.packager.appInfo.productFilename;
  const appPath = path.join(context.appOutDir, `${appName}.app`);

  // Skip ad-hoc re-signing if a real Developer ID certificate already signed it
  if (process.env.CSC_LINK || process.env.CSC_NAME) {
    return;
  }

  console.log(`  • applying deep ad-hoc macOS code signature  app=${appPath}`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], {
    stdio: 'inherit',
  });
  execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath], {
    stdio: 'inherit',
  });
};
