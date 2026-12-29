const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function expandHome(filePath) {
  if (!filePath) return filePath;
  if (filePath.startsWith('~/')) {
    return path.join(os.homedir(), filePath.slice(2));
  }
  return filePath;
}

function parseSSHConfigFile(filePath, visited = new Set()) {
  let content;
  try {
    const resolved = fs.realpathSync(expandHome(filePath));
    if (visited.has(resolved) || visited.size >= 128) return [];
    visited.add(resolved);
    const stat = fs.statSync(resolved);
    if (!stat.isFile() || stat.size > 1024 * 1024) return [];
    content = fs.readFileSync(resolved, 'utf8');
  } catch {
    return [];
  }

  const hosts = [];
  let currentEntries = [];

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;

    const match = line.match(/^([^\s=]+)[\s=]+(.+)$/);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const val = match[2].trim().replace(/^"([^"]*)"$/, '$1');

    if (key === 'include') {
      const patterns = val.split(/\s+/).filter(Boolean);
      for (const pat of patterns) {
        const baseDir = path.isAbsolute(expandHome(pat))
          ? path.dirname(expandHome(pat))
          : path.join(os.homedir(), '.ssh', path.dirname(pat));
        const fileName = path.basename(pat);
        if (fileName.includes('*')) {
          try {
            for (const entry of fs.readdirSync(baseDir).sort()) {
              if (path.matchesGlob(entry, fileName)) {
                hosts.push(...parseSSHConfigFile(path.join(baseDir, entry), visited));
              }
            }
          } catch {
            // ignore missing include dir
          }
        } else {
          const incPath = path.isAbsolute(expandHome(pat))
            ? expandHome(pat)
            : path.join(os.homedir(), '.ssh', pat);
          hosts.push(...parseSSHConfigFile(incPath, visited));
        }
      }
      continue;
    }

    if (key === 'host') {
      const aliases = val.split(/\s+/).filter((a) => /^(?!-)[a-zA-Z0-9._@:-]+$/.test(a));
      currentEntries = aliases.map((alias) => {
        const entry = { alias };
        hosts.push(entry);
        return entry;
      });
      continue;
    }

    if (key === 'match') currentEntries = [];
    if (currentEntries.length === 0) continue;

    for (const entry of currentEntries) {
      if (key === 'hostname' && !entry.hostName) entry.hostName = val;
      else if (key === 'user' && !entry.user) entry.user = val;
      else if (key === 'port' && !entry.port) {
        const parsed = Number(val);
        if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65535) entry.port = parsed;
      } else if (key === 'identityfile' && !entry.identityFile) {
        entry.identityFile = val;
      }
    }
  }

  return hosts;
}

function listSSHConfigHosts() {
  const configPath = path.join(os.homedir(), '.ssh', 'config');
  const raw = parseSSHConfigFile(configPath);
  const seen = new Set();
  const deduped = [];
  for (const h of raw) {
    const key = h.alias.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(h);
  }
  return deduped;
}

module.exports = {
  listSSHConfigHosts,
};
