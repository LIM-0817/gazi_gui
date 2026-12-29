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
  const resolved = path.resolve(expandHome(filePath));
  if (visited.has(resolved)) return [];
  visited.add(resolved);

  let content;
  try {
    content = fs.readFileSync(resolved, 'utf8');
  } catch {
    return [];
  }

  const hosts = [];
  let currentEntries = [];

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;

    const match = line.match(/^(\S+)[\s=]+(.+)$/);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const val = match[2].trim();

    if (key === 'include') {
      const patterns = val.split(/\s+/).filter(Boolean);
      for (const pat of patterns) {
        const baseDir = path.isAbsolute(expandHome(pat))
          ? path.dirname(expandHome(pat))
          : path.join(os.homedir(), '.ssh', path.dirname(pat));
        const fileName = path.basename(pat);
        if (fileName.includes('*')) {
          try {
            const regex = new RegExp(
              '^' + fileName.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$'
            );
            for (const entry of fs.readdirSync(baseDir)) {
              if (regex.test(entry)) {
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
      const aliases = val.split(/\s+/).filter((a) => a && !a.includes('*') && !a.includes('?') && !a.startsWith('!'));
      currentEntries = aliases.map((alias) => {
        const entry = { alias };
        hosts.push(entry);
        return entry;
      });
      continue;
    }

    if (currentEntries.length === 0) continue;

    for (const entry of currentEntries) {
      if (key === 'hostname' && !entry.hostName) entry.hostName = val;
      else if (key === 'user' && !entry.user) entry.user = val;
      else if (key === 'port' && !entry.port) {
        const parsed = parseInt(val, 10);
        if (!Number.isNaN(parsed)) entry.port = parsed;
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
    if (seen.has(h.alias)) continue;
    seen.add(h.alias);
    deduped.push(h);
  }
  return deduped;
}

module.exports = {
  listSSHConfigHosts,
};
