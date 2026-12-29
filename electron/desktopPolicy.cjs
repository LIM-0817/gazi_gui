const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

function rendererURL(packaged, devServerUrl) {
  if (!packaged && devServerUrl) {
    const url = new URL(devServerUrl);
    if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
        url.pathname !== '/' || url.port !== '5173' || url.username || url.password || url.search || url.hash) {
      throw new Error('The desktop dev server must be local on port 5173.');
    }
    return url.href;
  }
  return pathToFileURL(path.join(__dirname, '..', 'dist', 'index.html')).href;
}

function trusted(event, contents, url) {
  return !!contents && !contents.isDestroyed() && event.sender === contents &&
    !!event.senderFrame && event.senderFrame === contents.mainFrame && event.senderFrame.url === url;
}

function externalURL(value) {
  if (typeof value !== 'string' || value.length > 16384) return null;
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function hostName(host) {
  if (host == null) return null;
  if (typeof host !== 'string' || !/^(?!-)[a-zA-Z0-9._@:-]{1,255}$/.test(host)) {
    throw new Error('Invalid SSH host.');
  }
  return host;
}

function agentOptions(opts) {
  if (!['codex-cli', 'claude-cli', 'agy-cli'].includes(opts?.provider)) {
    throw new Error('Unsupported agent.');
  }
  hostName(opts.sshHost);
  return opts;
}

// Bind an approval to the actual local directory, not a symlink that can be retargeted.
function workspaceRoot(value, sshHost) {
  if (typeof value !== 'string' || value.length > 4096 || /[\x00-\x1f\x7f]/.test(value) ||
      !(value === '~' || value.startsWith('~/') || path.isAbsolute(value))) {
    throw new Error('Choose an absolute workspace path.');
  }
  if (hostName(sshHost)) return value;
  const local = value === '~' ? os.homedir() : value.startsWith('~/') ? path.join(os.homedir(), value.slice(2)) : value;
  const real = fs.realpathSync(local);
  if (!fs.statSync(real).isDirectory()) throw new Error('Select a workspace folder.');
  return real;
}

module.exports = { rendererURL, trusted, externalURL, hostName, agentOptions, workspaceRoot };
