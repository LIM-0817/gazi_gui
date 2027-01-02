const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { redactSensitiveText } = require('./redact.cjs');

const activeProcesses = new Map();
const activeLoginProcesses = new Map();
const busySessions = new Set();
const verifiedSessions = new Map();
const pendingStarts = new Map();
const sessionIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const isSessionId = (value) => typeof value === 'string' && sessionIdPattern.test(value);
const validProvider = (provider) => typeof provider === 'string' && Object.hasOwn(BUILTIN_SLASH_COMMANDS, provider);
const processGroups = process.platform !== 'win32';

// Subprocesses may spawn their own helpers. child.killed only means a signal
// was sent, not that the process actually exited.
function terminate(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  function signal(name) {
    try {
      if (processGroups) process.kill(-child.pid, name);
      else child.kill(name);
    } catch {
      // Already exited.
    }
  }
  signal('SIGTERM');
  const timer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) signal('SIGKILL');
  }, 1500);
  timer.unref();
  child.once('exit', () => clearTimeout(timer));
}

function stripAnsi(str) {
  return String(str || '')
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-_]/g, '');
}

function sanitizeCliStderr(raw) {
  const clean = redactSensitiveText(stripAnsi(raw));
  const filteredLines = clean
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => {
      const t = line.trim();
      if (!t) return false;
      if (/^\*\*\s*WARNING:/i.test(t)) return false;
      if (/^\*\*.*post-quantum key exchange/i.test(t)) return false;
      if (/store now, decrypt later/i.test(t)) return false;
      if (/The server may need to be upgraded/i.test(t)) return false;
      if (/https:\/\/openssh\.com\/pq\.html/i.test(t)) return false;
      if (/^Reading additional input from stdin/i.test(t)) return false;
      if (t === '**') return false;
      return true;
    });
  return filteredLines.join('\n').trim();
}

const AGY_EFFORT_SUFFIX_RE = /-(none|low|medium|high|xhigh|max)$/i;

const FALLBACK_CODEX_MODELS = [
  'gpt-6.3-astra',
  'gpt-6.2-astra',
  'gpt-6.2-sol',
  'gpt-6.1-terra',
  'gpt-6.1-sol',
  'gpt-6-astra',
  'gpt-6-sol',
  'gpt-5.6-sol',
];

const FALLBACK_AGY_MODELS = [
  'gemini-4-neon',
  'gemini-4-carbon',
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemini-pro-orchestrator-neon',
  'gemini-pro-orchestrator',
  'claude-opus-5-5',
  'claude-sonnet-5-5',
];

const CLAUDE_CLI_MODELS = [
  'claude-sonnet',
  'claude-opus',
  'claude-haiku',
  'claude-fable',
];

const BUILTIN_SLASH_COMMANDS = {
  'codex-cli': [
    { command: '/resume', description: 'Resume a previous session from this workspace', takesArgs: false },
    { command: '/review', description: 'Run Codex repository review for bugs, risks, and regressions', takesArgs: true },
    { command: '/plan', description: 'Inspect codebase and propose an implementation plan first', takesArgs: true },
    { command: '/init', description: 'Generate starter AGENTS.md instructions for this workspace', takesArgs: false },
    { command: '/diff', description: 'Inspect and summarize current Git diff and untracked files', takesArgs: false },
    { command: '/compact', description: 'Summarize conversation history to save context window', takesArgs: true },
    { command: '/mention', description: 'Focus analysis on specific files or symbols in the workspace', takesArgs: true },
  ],
  'agy-cli': [
    { command: '/resume', description: 'Resume a previous session from this workspace', takesArgs: false },
    { command: '/plan', description: 'Switch to step-by-step plan mode (--mode plan) before editing', takesArgs: true },
    { command: '/goal', description: 'Thorough autonomous execution until the goal is achieved', takesArgs: true },
    { command: '/boost', description: 'Deep strategic thinking, multiple perspectives, and verification', takesArgs: true },
    { command: '/grill-me', description: 'Interactive design interview to align on decisions first', takesArgs: true },
    { command: '/teamwork', description: 'Coordinate multi-part project work systematically', takesArgs: true },
    { command: '/compact', description: 'Summarize conversation milestones into a clean checkpoint', takesArgs: true },
    { command: '/review', description: 'Review workspace changes for bugs and regressions', takesArgs: true },
    { command: '/learn', description: 'Persist a workflow convention or lesson for future tasks', takesArgs: true },
  ],
  'claude-cli': [
    { command: '/resume', description: 'Resume a previous session from this workspace', takesArgs: false },
    { command: '/init', description: 'Initialize repository with a tailored CLAUDE.md guide', takesArgs: false },
    { command: '/review', description: 'Review uncommitted changes and recent code edits', takesArgs: true },
    { command: '/plan', description: 'Draft a step-by-step plan before modifying files', takesArgs: true },
    { command: '/compact', description: 'Summarize conversation history to free context capacity', takesArgs: true },
    { command: '/security-review', description: 'Audit current branch changes for security vulnerabilities', takesArgs: true },
    { command: '/pr-comments', description: 'Inspect and address pull request review comments', takesArgs: true },
    { command: '/memory', description: 'Inspect or refine CLAUDE.md persistent project memory', takesArgs: true },
    { command: '/doctor', description: 'Run Claude Code environment and tool diagnostics', takesArgs: false },
  ],
};

function buildAugmentedPath() {
  const home = os.homedir();
  const extraDirs = [
    path.join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    path.join(home, '.npm-global', 'bin'),
    path.join(home, '.volta', 'bin'),
    path.join(home, '.asdf', 'shims'),
    path.join(home, '.bun', 'bin'),
  ];
  // npm adds repository-local shims to PATH; do not execute those as agents.
  const current = (process.env.PATH || '').split(path.delimiter)
    .filter((dir) => path.isAbsolute(dir) && !dir.split(path.sep).includes('node_modules'));
  const merged = Array.from(new Set([...extraDirs, ...current]));
  return merged.join(path.delimiter);
}

function buildCliEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(?:VITE_|ELECTRON_|NODE_OPTIONS$|NODE_PATH$|BASH_ENV$|ENV$|DYLD_|LD_PRELOAD$|CSC_|APPLE_)/i.test(key)) {
      delete env[key];
    }
  }
  return {
    ...env,
    PATH: buildAugmentedPath(),
    NO_COLOR: '1',
    TERM: 'dumb',
  };
}

function resolveBinary(binName) {
  const searchDirs = buildAugmentedPath().split(path.delimiter).filter(Boolean);
  for (const dir of searchDirs) {
    const candidate = path.join(dir, binName);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // continue
    }
  }
  return null;
}

function execQuick(binPath, args, timeoutMs = 6000, maxBuffer = 1024 * 1024) {
  return new Promise((resolve) => {
    childProcess.execFile(
      binPath,
      args,
      { cwd: os.homedir(), env: buildCliEnv(), timeout: timeoutMs, maxBuffer },
      (err, stdout, stderr) => {
        if (err) {
          resolve({ ok: false, stdout: stdout || '', stderr: stderr || String(err.code || 'Command failed') });
          return;
        }
        resolve({ ok: true, stdout: stdout || '', stderr: stderr || '' });
      }
    );
  });
}

function parseCodexModelsCache(rawText) {
  const defaultEfforts = ['low', 'medium', 'high', 'xhigh', 'max'];
  try {
    const parsed = JSON.parse(rawText);
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.models)
      ? parsed.models
      : [];
    const slugs = [];
    const modelEfforts = { default: defaultEfforts };

    for (const m of list) {
      if (!m || typeof m.slug !== 'string' || m.visibility === 'hide' || Object.hasOwn(Object.prototype, m.slug)) continue;
      if (!slugs.includes(m.slug)) slugs.push(m.slug);
      const levels = Array.isArray(m.supported_reasoning_levels)
        ? m.supported_reasoning_levels
            .map((r) => (typeof r === 'string' ? r : r?.effort))
            .filter((x) => typeof x === 'string' && x.length > 0)
        : [];
      if (levels.length > 0) {
        modelEfforts[m.slug] = Array.from(new Set(levels));
      } else {
        modelEfforts[m.slug] = defaultEfforts;
      }
    }

    const topSlugs = slugs.slice(0, 12);
    return {
      models: topSlugs.length > 0 ? topSlugs : FALLBACK_CODEX_MODELS,
      modelEfforts,
    };
  } catch {
    return {
      models: FALLBACK_CODEX_MODELS,
      modelEfforts: { default: defaultEfforts },
    };
  }
}

function readLocalCodexCachedModels() {
  try {
    const cachePath = path.join(os.homedir(), '.codex', 'models_cache.json');
    const raw = fs.readFileSync(cachePath, 'utf8');
    return parseCodexModelsCache(raw);
  } catch {
    return {
      models: ['default'],
      modelEfforts: { default: ['low', 'medium', 'high', 'xhigh', 'max'] },
    };
  }
}

function normalizeAgyModelsList(rawIds) {
  const baseModels = [];
  const modelEfforts = {
    default: ['low', 'medium', 'high', 'xhigh'],
  };

  for (const id of rawIds) {
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(id)) continue;
    const match = id.match(AGY_EFFORT_SUFFIX_RE);
    if (match) {
      const tier = match[1].toLowerCase();
      const base = id.slice(0, -match[0].length);
      if (!baseModels.includes(base)) baseModels.push(base);
      if (!Object.hasOwn(modelEfforts, base)) modelEfforts[base] = [];
      if (!modelEfforts[base].includes(tier)) modelEfforts[base].push(tier);
    } else {
      if (!baseModels.includes(id)) baseModels.push(id);
      if (!Object.hasOwn(modelEfforts, id)) modelEfforts[id] = [];
    }
  }

  const orderRank = { none: 0, low: 1, medium: 2, high: 3, xhigh: 4, max: 5 };
  for (const key of Object.keys(modelEfforts)) {
    modelEfforts[key].sort((a, b) => (orderRank[a] ?? 99) - (orderRank[b] ?? 99));
  }

  return {
    models: baseModels.length > 0 ? baseModels : FALLBACK_AGY_MODELS,
    modelEfforts,
  };
}

async function fetchLocalAgyModels(agyBin) {
  const res = await execQuick(agyBin, ['models'], 10000);
  if (!res.ok) {
    return normalizeAgyModelsList([
      'gemini-4-neon-low',
      'gemini-4-neon-medium',
      'gemini-4-neon-high',
      'gemini-4-neon-xhigh',
      'gemini-4-carbon-low',
      'gemini-4-carbon-medium',
      'gemini-4-carbon-high',
      'gemini-4-hydrogen-low',
      'gemini-4-hydrogen-medium',
      'gemini-4-hydrogen-high',
    ]);
  }
  const rawIds = [];
  for (const line of res.stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('Fetching')) continue;
    const [id] = trimmed.split(/\s+/);
    if (id && /^[a-z0-9][a-z0-9._-]+$/i.test(id)) {
      rawIds.push(id);
    }
  }
  return normalizeAgyModelsList(rawIds);
}

function readSkillDescription(skillDir) {
  try {
    const skillMd = path.join(skillDir, 'SKILL.md');
    const fd = fs.openSync(skillMd, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    let raw;
    try {
      if (!fs.fstatSync(fd).isFile()) return null;
      const head = Buffer.alloc(4096);
      raw = head.subarray(0, fs.readSync(fd, head, 0, head.length, 0)).toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
    const descMatch = raw.match(/^description:\s*>?-?\s*(.+)$/im);
    if (descMatch) {
      const clean = descMatch[1].replace(/^["']|["']$/g, '').trim();
      if (clean && clean !== '>-' && clean !== '|') return clean.slice(0, 90);
    }
  } catch {
    // ignore
  }
  return null;
}

function scanLocalSlashCommands(provider, cwd) {
  if (!validProvider(provider)) return [];
  const home = os.homedir();
  if (cwd) cwd = normalizeLocalWorkspacePath(cwd);
  const commands = [...(BUILTIN_SLASH_COMMANDS[provider] || [])];
  const seen = new Set(commands.map((c) => c.command));

  const addCmd = (name, description, takesArgs = true) => {
    const clean = name.replace(/^\/+/, '').trim();
    if (!clean || clean.startsWith('.') || clean.startsWith('swarm_')) return;
    const slash = `/${clean}`;
    if (seen.has(slash)) return;
    seen.add(slash);
    commands.push({ command: slash, description, takesArgs });
  };

  const scanSkillDirs = (dirPath, labelPrefix) => {
    try {
      if (labelPrefix === 'Workspace') dirPath = resolveWorkspaceEntry(cwd, dirPath);
      for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        const desc =
          readSkillDescription(path.join(dirPath, entry.name)) ||
          `${labelPrefix} skill (${entry.name})`;
        addCmd(entry.name.replace(/_/g, '-'), desc, true);
      }
    } catch {
      // ignore missing dir
    }
  };

  const scanMarkdownCommands = (dirPath, labelPrefix) => {
    try {
      if (labelPrefix === 'Workspace') dirPath = resolveWorkspaceEntry(cwd, dirPath);
      for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
        const base = entry.name.slice(0, -3);
        addCmd(base, `${labelPrefix} command (/${base})`, true);
      }
    } catch {
      // ignore missing dir
    }
  };

  if (provider === 'claude-cli') {
    scanMarkdownCommands(path.join(home, '.claude', 'commands'), 'Claude');
    scanSkillDirs(path.join(home, '.claude', 'skills'), 'Claude');
    scanSkillDirs(path.join(home, '.claude', 'skills', 'synced'), 'Claude');
    if (cwd) {
      scanMarkdownCommands(path.join(cwd, '.claude', 'commands'), 'Workspace');
      scanSkillDirs(path.join(cwd, '.claude', 'skills'), 'Workspace');
    }
  } else if (provider === 'codex-cli') {
    scanSkillDirs(path.join(home, '.codex', 'skills'), 'Codex');
    scanSkillDirs(path.join(home, '.codex', 'skills', '.system'), 'Codex');
    if (cwd) {
      scanSkillDirs(path.join(cwd, '.agents', 'skills'), 'Workspace');
      scanSkillDirs(path.join(cwd, '.codex', 'skills'), 'Workspace');
    }
  } else if (provider === 'agy-cli') {
    scanSkillDirs(path.join(home, '.gemini', 'config', 'skills'), 'Antigravity');
    scanSkillDirs(path.join(home, '.gemini', 'antigravity', 'builtin', 'skills'), 'Antigravity');
    try {
      const pluginsRoot = path.join(home, '.gemini', 'config', 'plugins');
      for (const plug of fs.readdirSync(pluginsRoot, { withFileTypes: true })) {
        if (!plug.isDirectory() || plug.name.startsWith('.')) continue;
        scanSkillDirs(path.join(pluginsRoot, plug.name, 'skills'), plug.name);
      }
    } catch {
      // ignore missing plugins dir
    }
    if (cwd) {
      scanSkillDirs(path.join(cwd, '.agent', 'skills'), 'Workspace');
      scanSkillDirs(path.join(cwd, '.agents', 'skills'), 'Workspace');
    }
  }

  return commands;
}

async function checkLocalAuth(provider, binPath) {
  if (!binPath) return { loggedIn: false, detail: 'CLI not installed' };
  if (provider === 'codex-cli') {
    const res = await execQuick(binPath, ['login', 'status'], 5000);
    const out = sanitizeCliStderr(`${res.stdout || ''}\n${res.stderr || ''}`);
    const first = out.split(/\r?\n/)[0] || '';
    const loggedIn = res.ok && !/not logged in/i.test(out);
    return { loggedIn, detail: first || (loggedIn ? 'Logged in' : 'Not logged in') };
  }
  if (provider === 'agy-cli') {
    const res = await execQuick(binPath, ['login', '--status'], 5000);
    const out = sanitizeCliStderr(`${res.stdout || ''}\n${res.stderr || ''}`);
    const first = out.split(/\r?\n/)[0] || '';
    const loggedIn = res.ok && !/not signed in|not logged in/i.test(out);
    return { loggedIn, detail: first || (loggedIn ? 'Signed in' : 'Not signed in') };
  }
  if (provider === 'claude-cli') {
    const res = await execQuick(binPath, ['auth', 'status', '--json'], 5000);
    const raw = (res.stdout || '').trim();
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      try {
        const parsed = JSON.parse(jsonMatch[0]);
        const loggedIn = Boolean(parsed.loggedIn);
        const detail = loggedIn
          ? parsed.email
            ? `${parsed.email} (${parsed.authMethod || 'claude'})`
            : 'Logged in'
          : 'Not logged in';
        return { loggedIn, detail };
      } catch {
        // ignore JSON parse failure
      }
    }
    return { loggedIn: res.ok, detail: res.ok ? 'Logged in' : 'Not logged in' };
  }
  return { loggedIn: false, detail: 'Unknown CLI provider' };
}

async function detectCLIs() {
  const providers = [
    { id: 'codex-cli', bin: 'codex' },
    { id: 'agy-cli', bin: 'agy' },
    { id: 'claude-cli', bin: 'claude' },
  ];

  const claudeEfforts = ['low', 'medium', 'high', 'xhigh', 'max'];

  const entries = await Promise.all(
    providers.map(async ({ id, bin }) => {
      const binPath = resolveBinary(bin);
      if (!binPath) {
        return [
          id,
          {
            available: false,
            path: null,
            version: null,
            loggedIn: false,
            authDetail: null,
            models: [],
            modelEfforts: {},
            slashCommands: [],
          },
        ];
      }
      const [verRes, authRes] = await Promise.all([
        execQuick(binPath, ['--version'], 5000),
        checkLocalAuth(id, binPath),
      ]);
      const version = (verRes.stdout || verRes.stderr).trim().split(/\r?\n/)[0] || 'installed';

      let models = FALLBACK_CODEX_MODELS;
      let modelEfforts = { default: claudeEfforts };

      if (id === 'codex-cli') {
        const parsed = readLocalCodexCachedModels();
        models = parsed.models;
        modelEfforts = parsed.modelEfforts;
      } else if (id === 'agy-cli') {
        const parsed = await fetchLocalAgyModels(binPath);
        models = parsed.models;
        modelEfforts = parsed.modelEfforts;
      } else if (id === 'claude-cli') {
        models = CLAUDE_CLI_MODELS;
        modelEfforts = {
          default: claudeEfforts,
          'claude-sonnet': claudeEfforts,
          'claude-opus': claudeEfforts,
          'claude-haiku': claudeEfforts,
          'claude-fable': claudeEfforts,
        };
      }

      const slashCommands = scanLocalSlashCommands(id);

      return [
        id,
        {
          available: true,
          path: binPath,
          version,
          loggedIn: authRes.loggedIn,
          authDetail: authRes.detail,
          models,
          modelEfforts,
          slashCommands,
        },
      ];
    })
  );

  return Object.fromEntries(entries);
}

function shellQuote(str) {
  return "'" + String(str).replace(/'/g, "'\\''") + "'";
}

function validateSshHost(sshHost) {
  const host = typeof sshHost === 'string' ? sshHost.trim() : '';
  if (!host || host.startsWith('-') || !/^[a-zA-Z0-9._@:-]+$/.test(host)) {
    throw new Error(`Invalid SSH host alias: ${host}`);
  }
  return host;
}

function buildRemoteCwdPrefix(cwd) {
  const target = cwd || '~';
  const dest = target === '~' ? '"$HOME"'
    : target.startsWith('~/') ? '"$HOME"/' + shellQuote(target.slice(2)) : shellQuote(target);
  return 'unset CDPATH; cd -- ' + dest + ' || exit 1; ';
}

const REMOTE_PATH_PREFIX =
  'export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$HOME/.npm-global/bin:$HOME/.volta/bin:$HOME/.bun/bin:$PATH"; ';

async function detectRemoteCLIs(sshHost) {
  const emptyEntry = {
    available: false,
    path: null,
    version: null,
    loggedIn: false,
    authDetail: null,
    models: [],
    modelEfforts: {},
    slashCommands: [],
  };
  const empty = {
    'codex-cli': { ...emptyEntry },
    'agy-cli': { ...emptyEntry },
    'claude-cli': { ...emptyEntry },
  };
  let host;
  try {
    host = validateSshHost(sshHost);
  } catch (err) {
    return { ok: false, error: err.message, clis: empty };
  }

  const probeScript = [
    REMOTE_PATH_PREFIX,
    'for b in codex agy claude; do',
    '  p=$(command -v "$b" 2>/dev/null || true);',
    '  if [ -n "$p" ]; then',
    '    v=$("$p" --version 2>&1 | head -n 1 | tr -d "\\r");',
    '    printf "BIN|%s|%s|%s\\n" "$b" "$p" "$v";',
    '  else',
    '    printf "BIN|%s||\\n" "$b";',
    '  fi;',
    'done;',
    'if command -v codex >/dev/null 2>&1; then',
    '  if ca=$(codex login status 2>&1); then cs=0; else cs=1; fi;',
    '  printf "AUTH|codex|%s|%s\\n" "$cs" "$(printf "%s" "$ca" | head -n 1 | tr -d "\\r")";',
    'fi;',
    'if command -v agy >/dev/null 2>&1; then',
    '  if aa=$(agy login --status 2>&1); then as=0; else as=1; fi;',
    '  printf "AUTH|agy|%s|%s\\n" "$as" "$(printf "%s" "$aa" | head -n 1 | tr -d "\\r")";',
    '  agy models 2>/dev/null | head -n 40 | while IFS= read -r line; do printf "AGYMODEL|%s\\n" "$line"; done;',
    'fi;',
    'if command -v claude >/dev/null 2>&1; then',
    '  cja=$(claude auth status --json 2>/dev/null | tr -d "\\r\\n");',
    '  printf "AUTHJSON|claude|%s\\n" "$cja";',
    'fi;',
    'for d in "$HOME/.claude/commands" "$HOME/.claude/skills" "$HOME/.codex/skills" "$HOME/.gemini/config/skills"; do',
    '  if [ -d "$d" ]; then',
    '    ls -1 "$d" 2>/dev/null | head -n 30 | while IFS= read -r item; do printf "SKILL|%s|%s\\n" "$d" "$item"; done;',
    '  fi;',
    'done;',
    'if [ -f "$HOME/.codex/models_cache.json" ]; then',
    '  printf "CODEXCACHE_START\\n"; cat "$HOME/.codex/models_cache.json" 2>/dev/null | head -c 120000; printf "\\nCODEXCACHE_END\\n";',
    'fi',
  ].join(' ');

  const res = await execQuick(
    'ssh',
    [
      '-n',
      '-o',
      'BatchMode=yes',
      '-o',
      'LogLevel=ERROR',
      '-o',
      'ConnectTimeout=8',
      '--',
      host,
      `bash -lc ${shellQuote(probeScript)}`,
    ],
    15000
  );

  if (!res.ok) {
    return {
      ok: false,
      error: (sanitizeCliStderr(res.stderr || res.stdout) || 'SSH connection failed').slice(0, 260),
      clis: empty,
    };
  }

  const claudeEfforts = ['low', 'medium', 'high', 'xhigh', 'max'];
  const mapBinToId = { codex: 'codex-cli', agy: 'agy-cli', claude: 'claude-cli' };
  const result = {
    'codex-cli': { ...emptyEntry },
    'agy-cli': { ...emptyEntry },
    'claude-cli': { ...emptyEntry },
  };
  const agyRawIds = [];
  let inCodexCache = false;
  let codexCacheRaw = '';
  const remoteSkills = [];

  for (const line of res.stdout.split(/\r?\n/)) {
    if (line === 'CODEXCACHE_START') {
      inCodexCache = true;
      continue;
    }
    if (line === 'CODEXCACHE_END') {
      inCodexCache = false;
      continue;
    }
    if (inCodexCache) {
      codexCacheRaw += line + '\n';
      continue;
    }
    if (line.startsWith('BIN|')) {
      const [, bin, binPath, version] = line.split('|');
      const id = mapBinToId[bin];
      if (!validProvider(id) || !binPath) continue;
      result[id] = {
        available: true,
        path: binPath,
        version: version || 'installed',
        loggedIn: false,
        authDetail: null,
        models:
          id === 'claude-cli'
            ? CLAUDE_CLI_MODELS
            : id === 'codex-cli'
            ? FALLBACK_CODEX_MODELS
            : FALLBACK_AGY_MODELS,
        modelEfforts:
          id === 'claude-cli'
            ? {
                default: claudeEfforts,
                'claude-sonnet': claudeEfforts,
                'claude-opus': claudeEfforts,
                'claude-haiku': claudeEfforts,
                'claude-fable': claudeEfforts,
              }
            : id === 'codex-cli'
            ? { default: claudeEfforts }
            : { default: ['low', 'medium', 'high', 'xhigh'] },
        slashCommands: [...(BUILTIN_SLASH_COMMANDS[id] || [])],
      };
    } else if (line.startsWith('AUTH|')) {
      const [, bin, statusStr, detailRaw] = line.split('|');
      const id = mapBinToId[bin];
      if (!validProvider(id) || !result[id]?.available) continue;
      const detail = sanitizeCliStderr(detailRaw || '');
      const ok = statusStr === '0' && !/not logged in|not signed in/i.test(detail);
      result[id].loggedIn = ok;
      result[id].authDetail = detail || (ok ? 'Logged in' : 'Not logged in');
    } else if (line.startsWith('AUTHJSON|claude|')) {
      if (!result['claude-cli']?.available) continue;
      const rawJson = line.slice('AUTHJSON|claude|'.length).trim();
      const jsonMatch = rawJson.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        try {
          const parsed = JSON.parse(jsonMatch[0]);
          const ok = Boolean(parsed.loggedIn);
          result['claude-cli'].loggedIn = ok;
          result['claude-cli'].authDetail = ok
            ? parsed.email
              ? `${parsed.email} (${parsed.authMethod || 'claude'})`
              : 'Logged in'
            : 'Not logged in';
        } catch {
          // ignore
        }
      }
    } else if (line.startsWith('AGYMODEL|')) {
      const rest = line.slice('AGYMODEL|'.length).trim();
      if (!rest || rest.startsWith('Fetching')) continue;
      const [id] = rest.split(/\s+/);
      if (id && /^[a-z0-9][a-z0-9._-]+$/i.test(id)) {
        agyRawIds.push(id);
      }
    } else if (line.startsWith('SKILL|')) {
      const [, dir, item] = line.split('|');
      if (dir && item && !item.startsWith('.')) {
        remoteSkills.push({ dir, item: item.replace(/\.md$/i, '') });
      }
    }
  }

  if (result['agy-cli'].available && agyRawIds.length > 0) {
    const normalized = normalizeAgyModelsList(agyRawIds);
    result['agy-cli'].models = normalized.models;
    result['agy-cli'].modelEfforts = normalized.modelEfforts;
  }
  if (result['codex-cli'].available && codexCacheRaw.trim()) {
    const parsed = parseCodexModelsCache(codexCacheRaw);
    result['codex-cli'].models = parsed.models;
    result['codex-cli'].modelEfforts = parsed.modelEfforts;
  }

  for (const { dir, item } of remoteSkills) {
    const clean = item.replace(/_/g, '-');
    const slash = `/${clean}`;
    const targetId = dir.includes('.claude')
      ? 'claude-cli'
      : dir.includes('.codex')
      ? 'codex-cli'
      : 'agy-cli';
    if (
      result[targetId].available &&
      !result[targetId].slashCommands.some((c) => c.command === slash)
    ) {
      result[targetId].slashCommands.push({
        command: slash,
        description: `Remote skill (${slash})`,
        takesArgs: true,
      });
    }
  }

  return { ok: true, error: null, clis: result };
}

async function listRemoteDirs(sshHost, dirPath = '~') {
  let host;
  try {
    host = validateSshHost(sshHost);
  } catch (err) {
    return { ok: false, error: err.message, currentDir: dirPath, dirs: [] };
  }

  const target = (dirPath || '~').trim() || '~';
  if (!workspacePath(target)) return { ok: false, error: 'Invalid remote folder.', currentDir: target, dirs: [] };
  const script = [
    `${buildRemoteCwdPrefix(target)}pwd;`,
    'for d in */; do [ -d "$d" ] && printf "DIR|%s\\n" "${d%/}"; done; true',
  ].join(' ');

  const res = await execQuick(
    'ssh',
    [
      '-n',
      '-o',
      'BatchMode=yes',
      '-o',
      'LogLevel=ERROR',
      '-o',
      'ConnectTimeout=8',
      '--',
      host,
      `bash -lc ${shellQuote(script)}`,
    ],
    10000
  );

  if (!res.ok) {
    return {
      ok: false,
      error: (sanitizeCliStderr(res.stderr) || 'Unable to list remote directory').slice(0, 200),
      currentDir: target,
      dirs: [],
    };
  }

  const lines = res.stdout.split(/\r?\n/).filter(Boolean);
  const currentDir = lines[0] && !lines[0].startsWith('DIR|') ? lines[0].trim() : target;
  const dirs = lines
    .filter((l) => l.startsWith('DIR|'))
    .map((l) => l.slice(4).trim())
    .filter((d) => d && d !== '*')
    .sort((a, b) => a.localeCompare(b));

  return { ok: true, error: null, currentDir, dirs };
}

const GAZIGUI_OPTION_CARDS_NOTE = [
  '<GAZIGUI_CLIENT_NOTE>',
  'UI capability: This chat runs inside GaziGUI, which automatically replaces a trailing question + option list with an interactive clickable option card.',
  '- Do NOT call TUI-only question tools (`ask_question`, `AskUserQuestion`, `request_user_input`), as headless stream mode auto-skips or disables them, and do NOT say you cannot display a selection UI.',
  '- Whenever you want the user to choose among options, end your response with one concise question line ending in `?` immediately followed by 2-6 numbered choices (`1. **Choice** — Brief note`). GaziGUI will render them as clickable buttons (without duplicating the list).',
  '</GAZIGUI_CLIENT_NOTE>',
].join('\n');

function attachOptionCardsNote(rawPrompt, enabled) {
  if (!enabled) return rawPrompt;
  const trimmed = String(rawPrompt || '').trim();
  if (!trimmed) return rawPrompt;
  // Preserve native CLI slash commands (/init, /compact, /diff, /doctor, etc.) verbatim
  const userPortionIdx = trimmed.lastIndexOf('\n[Current User Request]\n');
  const effectiveUserText =
    userPortionIdx !== -1
      ? trimmed.slice(userPortionIdx + '\n[Current User Request]\n'.length).trim()
      : trimmed;
  if (/^\/(?!plan\b|grill-me\b)/i.test(effectiveUserText)) {
    return rawPrompt;
  }
  return `${rawPrompt}\n\n${GAZIGUI_OPTION_CARDS_NOTE}`;
}

// Keep prompts out of argv and the SSH command, including attached source files.
// Sending a single turn on stdin also prevents leading '-' from becoming flags.
function buildCliCommand(opts) {
  const { provider, modelId, effort, prompt, enableOptionCards, resumeSessionId, forkSessionId, ephemeral } = opts;
  if (!validProvider(provider)) throw new Error('Unsupported CLI provider.');
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 16 * 1024 * 1024) {
    throw new Error('Missing or oversized agent prompt.');
  }
  if (modelId && (typeof modelId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:@/+~-]{0,191}$/.test(modelId))) {
    throw new Error('Invalid model identifier.');
  }
  if (effort && (typeof effort !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(effort))) {
    throw new Error('Invalid reasoning effort.');
  }
  if ((resumeSessionId && forkSessionId) || (forkSessionId && provider === 'agy-cli') ||
      [resumeSessionId, forkSessionId].some(id => id != null && !isSessionId(id))) {
    throw new Error('Invalid native session selection.');
  }
  const model = modelId && modelId !== 'default' ? modelId : null;
  const useEffort = effort && effort !== 'default' ? effort : null;
  const sessionId = forkSessionId || resumeSessionId;
  if (provider === 'agy-cli') {
    const parts = ['agy', '--input-format', 'stream-json', '--output-format', 'stream-json'];
    let content = prompt;
    if (/^\/plan(\s|$)/i.test(prompt.trim())) {
      parts.push('--mode', 'plan');
      content = prompt.trim().replace(/^\/plan\s*/i, '') ||
        'Inspect the workspace and propose a step-by-step plan before editing.';
    }
    content = attachOptionCardsNote(content, Boolean(enableOptionCards));
    if (model) parts.push('--model', useEffort ? model.replace(AGY_EFFORT_SUFFIX_RE, '') : model);
    if (useEffort) parts.push('--effort', useEffort);
    if (sessionId) parts.push('--conversation', sessionId);
    return { parts, stdin: JSON.stringify({ event: 'user', message: { content } }) + '\n' };
  }
  if (provider === 'claude-cli') {
    const parts = ['claude', '-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages'];
    if (ephemeral && !sessionId) parts.push('--no-session-persistence');
    if (model) parts.push('--model', model.replace(/^claude-(sonnet|opus|haiku|fable)$/i, '$1'));
    if (useEffort) parts.push('--effort', useEffort);
    if (sessionId) parts.push('--resume', sessionId);
    if (forkSessionId) parts.push('--fork-session');
    return { parts, stdin: attachOptionCardsNote(prompt, Boolean(enableOptionCards)) };
  }
  const parts = ['codex', 'exec'];
  const review = !sessionId && /^\/review(\s|$)/i.test(prompt.trim());
  if (review) parts.push('review');
  else if (sessionId) parts.push(forkSessionId ? 'fork' : 'resume');
  parts.push('--json', '--skip-git-repo-check');
  if (ephemeral && !sessionId && !review) parts.push('--ephemeral');
  if (model) parts.push('-m', model);
  if (useEffort) parts.push('--effort', useEffort);
  if (sessionId) parts.push(sessionId);
  const rawStdin = review ? prompt.trim().replace(/^\/review\s*/i, '') : prompt;
  const stdin = rawStdin ? attachOptionCardsNote(rawStdin, !review && Boolean(enableOptionCards)) : '';
  parts.push(stdin ? '-' : '--uncommitted');
  return { parts, stdin };
}

function buildSpawnSpec(opts) {
  const { parts, stdin } = buildCliCommand(opts);
  const cwd = opts.cwd ?? '~';
  if (!workspacePath(cwd)) {
    throw new Error('Choose an absolute workspace folder.');
  }
  if (opts.sshHost != null) {
    const host = validateSshHost(opts.sshHost);
    const script = REMOTE_PATH_PREFIX + buildRemoteCwdPrefix(cwd) +
      'exec ' + parts.map(shellQuote).join(' ');
    return {
      binPath: 'ssh',
      args: ['-T', '-o', 'BatchMode=yes', '-o', 'LogLevel=ERROR', '-o', 'ConnectTimeout=10',
        '-o', 'ServerAliveInterval=15', '--', host, 'bash -lc ' + shellQuote(script)],
      cwd: os.homedir(), stdin,
    };
  }
  const safeCwd = normalizeLocalWorkspacePath(cwd);
  if (!fs.existsSync(safeCwd) || !fs.statSync(safeCwd).isDirectory()) {
    throw new Error('Workspace folder is unavailable. Choose an existing directory.');
  }
  const binPath = resolveBinary(parts[0]);
  if (!binPath) throw new Error(parts[0] + ' CLI was not found in PATH.');
  return { binPath, args: parts.slice(1), cwd: safeCwd, stdin };
}

function sessionKey(opts, sessionId) {
  return JSON.stringify([opts.provider, opts.sshHost?.trim() || '', sessionId]);
}

function sessionWorkspace(opts) {
  return opts.sshHost ? opts.cwd || '~' : normalizeLocalWorkspacePath(opts.cwd || '~');
}

function rememberSession(opts, sessionId) {
  const key = sessionKey(opts, sessionId);
  if (verifiedSessions.size >= 2048) verifiedSessions.delete(verifiedSessions.keys().next().value);
  verifiedSessions.set(key, sessionWorkspace(opts));
}

async function requireSession(opts, id) {
  if (!isSessionId(id) || !validProvider(opts.provider)) throw new Error('Invalid native session.');
  const key = sessionKey(opts, id);
  if (verifiedSessions.get(key) === sessionWorkspace(opts)) return;
  const res = await listCLISessions({ provider: opts.provider, cwd: opts.cwd, sshHost: opts.sshHost });
  if (!res.ok || !res.sessions.some(s => s.sessionId === id && s.sameWorkspace)) {
    throw new Error(res.error || 'Session not found in this workspace. Select a session with /resume.');
  }
}

async function startCLIStream(opts, sendEvent) {
  const { requestId, resumeSessionId, forkSessionId } = opts;
  if (!isSessionId(requestId) || activeProcesses.has(requestId) || pendingStarts.has(requestId)) {
    sendEvent({ type: 'error', message: 'Invalid or duplicate agent request.' });
    return;
  }
  const id = resumeSessionId || forkSessionId;
  if (id) {
    const token = {};
    pendingStarts.set(requestId, token);
    try {
      await requireSession(opts, id);
    } catch (err) {
      if (pendingStarts.get(requestId) === token) {
        pendingStarts.delete(requestId);
        sendEvent({ type: 'error', message: redactSensitiveText(err.message) });
      }
      return;
    }
    if (pendingStarts.get(requestId) !== token) return;
    pendingStarts.delete(requestId);
  }
  runCLIStream(opts, sendEvent);
}

function sanitizeStepText(raw, maxLen = 110) {
  const cleaned = redactSensitiveText(stripAnsi(String(raw || '')))
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen).trimEnd() : cleaned;
}

function unwrapShellCommand(rawCmd) {
  let cmd = String(rawCmd || '').trim();
  if (!cmd) return '';
  const shellMatch = cmd.match(
    /^(?:\/usr\/bin\/env\s+)?(?:\/bin\/|\/usr\/bin\/)?(?:zsh|bash|sh)\s+-[a-z]*c\s+([\s\S]+)$/i
  );
  if (shellMatch) {
    let inner = shellMatch[1].trim();
    if (
      (inner.startsWith("'") && inner.endsWith("'") && inner.length >= 2) ||
      (inner.startsWith('"') && inner.endsWith('"') && inner.length >= 2)
    ) {
      const quote = inner[0];
      inner = inner.slice(1, -1);
      if (quote === "'") {
        inner = inner.replace(/'\\''/g, "'");
      } else {
        inner = inner.replace(/\\"/g, '"');
      }
    }
    cmd = inner.trim() || cmd;
  }
  const firstLine =
    cmd
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean) || cmd;
  return sanitizeStepText(firstLine, 110);
}

function shortenDisplayPath(rawPath, cwd) {
  let p = String(rawPath || '').trim().replace(/^["']|["']$/g, '');
  if (!p) return '';
  if (p.startsWith('file://')) p = fileUriToLocalPath(p);
  const cleanCwd = typeof cwd === 'string' ? cwd.trim().replace(/\/+$/, '') : '';
  if (cleanCwd && cleanCwd !== '~' && p.startsWith(cleanCwd + '/')) {
    return sanitizeStepText(p.slice(cleanCwd.length + 1), 96);
  }
  const home = os.homedir().replace(/\/+$/, '');
  if (home && p.startsWith(home + '/')) {
    const relHome = '~/' + p.slice(home.length + 1);
    const segs = relHome.split('/');
    return sanitizeStepText(
      segs.length > 4 ? segs.slice(-3).join('/') : relHome,
      96
    );
  }
  const parts = p.split('/').filter(Boolean);
  if (parts.length > 3) {
    return sanitizeStepText(parts.slice(-3).join('/'), 96);
  }
  return sanitizeStepText(p, 96);
}

function computeCompactUnifiedDiff(oldRaw, newRaw, fileLabel = '') {
  const oldStr = String(oldRaw ?? '').replace(/\r\n/g, '\n');
  const newStr = String(newRaw ?? '').replace(/\r\n/g, '\n');
  if (oldStr === newStr && !newStr) return null;

  const oldLines = oldStr ? oldStr.split('\n') : [];
  const newLines = newStr ? newStr.split('\n') : [];
  if (oldLines.length > 0 && oldLines[oldLines.length - 1] === '') oldLines.pop();
  if (newLines.length > 0 && newLines[newLines.length - 1] === '') newLines.pop();

  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix += 1;
  }
  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (
    oldEnd > prefix &&
    newEnd > prefix &&
    oldLines[oldEnd - 1] === newLines[newEnd - 1]
  ) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  const midOld = oldLines.slice(prefix, oldEnd);
  const midNew = newLines.slice(prefix, newEnd);
  if (midOld.length === 0 && midNew.length === 0) return null;

  const ops = [];
  if (midOld.length * midNew.length <= 25000) {
    const m = midOld.length;
    const n = midNew.length;
    const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] =
          midOld[i] === midNew[j]
            ? dp[i + 1][j + 1] + 1
            : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midOld[i] === midNew[j]) {
        ops.push({ type: 'ctx', text: midOld[i] });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ type: 'del', text: midOld[i++] });
      } else {
        ops.push({ type: 'add', text: midNew[j++] });
      }
    }
    while (i < m) ops.push({ type: 'del', text: midOld[i++] });
    while (j < n) ops.push({ type: 'add', text: midNew[j++] });
  } else {
    for (const l of midOld) ops.push({ type: 'del', text: l });
    for (const l of midNew) ops.push({ type: 'add', text: l });
  }

  const ctxBefore = oldLines.slice(Math.max(0, prefix - 3), prefix);
  const ctxAfter = oldLines.slice(oldEnd, Math.min(oldLines.length, oldEnd + 3));

  let additions = 0;
  let deletions = 0;
  for (const op of ops) {
    if (op.type === 'add') additions += 1;
    else if (op.type === 'del') deletions += 1;
  }

  const oldStart = Math.max(1, prefix - ctxBefore.length + 1);
  const newStart = Math.max(1, prefix - ctxBefore.length + 1);
  const oldCount = ctxBefore.length + midOld.length + ctxAfter.length;
  const newCount = ctxBefore.length + midNew.length + ctxAfter.length;

  const out = [];
  if (fileLabel) {
    out.push(`--- a/${fileLabel}`, `+++ b/${fileLabel}`);
  }
  out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
  for (const l of ctxBefore) out.push(` ${l}`);
  const MAX_DIFF_LINES = 180;
  const slicedOps = ops.slice(0, MAX_DIFF_LINES);
  for (const op of slicedOps) {
    const sign = op.type === 'add' ? '+' : op.type === 'del' ? '-' : ' ';
    out.push(`${sign}${op.text}`);
  }
  for (const l of ctxAfter) out.push(` ${l}`);

  const safeDiff = redactSensitiveText(out.join('\n')).slice(0, 16384);
  return { diff: safeDiff, additions, deletions };
}

function buildEditStepDiffMeta(lower, args, displayPath) {
  if (typeof args.diff === 'string' && args.diff.trim()) {
    let raw = args.diff.trim();
    if (
      displayPath &&
      !/^(?:diff --git\s|---\s|\*\*\*\s+(?:Begin Patch|Update File:|Add File:|Delete File:))/m.test(
        raw
      )
    ) {
      raw = `--- a/${displayPath}\n+++ b/${displayPath}\n${raw}`;
    }
    const safe = redactSensitiveText(raw).slice(0, 16384);
    const lines = safe.split(/\r?\n/);
    let additions = 0;
    let deletions = 0;
    for (const l of lines) {
      if (l.startsWith('+') && !l.startsWith('+++ ')) additions += 1;
      else if (l.startsWith('-') && !l.startsWith('--- ')) deletions += 1;
    }
    return { diff: safe, additions, deletions };
  }

  const chunks = [];
  if (typeof args.old_string === 'string' || typeof args.new_string === 'string') {
    chunks.push([args.old_string ?? '', args.new_string ?? '']);
  } else if (typeof args.Target === 'string' || typeof args.Replacement === 'string') {
    chunks.push([args.Target ?? '', args.Replacement ?? '']);
  } else if (typeof args.TargetContent === 'string' || typeof args.ReplacementContent === 'string') {
    chunks.push([args.TargetContent ?? '', args.ReplacementContent ?? '']);
  } else if (Array.isArray(args.edits)) {
    for (const ed of args.edits.slice(0, 8)) {
      if (ed && (typeof ed.old_string === 'string' || typeof ed.new_string === 'string')) {
        chunks.push([ed.old_string ?? '', ed.new_string ?? '']);
      }
    }
  } else if (Array.isArray(args.Edits)) {
    for (const ed of args.Edits.slice(0, 8)) {
      if (ed && (typeof ed.Target === 'string' || typeof ed.Replacement === 'string')) {
        chunks.push([ed.Target ?? '', ed.Replacement ?? '']);
      }
    }
  } else if (Array.isArray(args.ReplacementChunks)) {
    for (const ch of args.ReplacementChunks.slice(0, 8)) {
      if (ch && (typeof ch.TargetContent === 'string' || typeof ch.ReplacementContent === 'string')) {
        chunks.push([ch.TargetContent ?? '', ch.ReplacementContent ?? '']);
      }
    }
  } else if (
    /^(?:write|write_file|write_to_file|create_file)$/i.test(lower) &&
    typeof (args.content ?? args.Content ?? args.CodeContent) === 'string'
  ) {
    chunks.push(['', String(args.content ?? args.Content ?? args.CodeContent)]);
  }

  if (chunks.length === 0) return null;

  let totalAdditions = 0;
  let totalDeletions = 0;
  const diffBlocks = [];
  chunks.forEach(([oldText, newText], idx) => {
    const res = computeCompactUnifiedDiff(oldText, newText, idx === 0 ? displayPath : '');
    if (res) {
      totalAdditions += res.additions;
      totalDeletions += res.deletions;
      diffBlocks.push(res.diff);
    }
  });

  if (diffBlocks.length === 0) return null;
  return {
    diff: diffBlocks.join('\n').slice(0, 16384),
    additions: totalAdditions,
    deletions: totalDeletions,
  };
}

function describeToolStep(rawName, rawArgs, cwd) {
  const name = String(rawName || '').trim();
  const lower = name.toLowerCase();
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};

  const pickPath = () =>
    args.file_path ||
    args.Path ||
    args.TargetFile ||
    args.AbsolutePath ||
    args.DirectoryPath ||
    args.SearchPath ||
    args.notebook_path ||
    args.path ||
    '';

  if (/^(?:read|read_file|view_file|view_file_outline|view_code_item)$/i.test(lower)) {
    return {
      kind: 'read',
      label: 'Read file',
      detail: shortenDisplayPath(pickPath(), cwd),
    };
  }
  if (/^(?:ls|list_dir|list_directory)$/i.test(lower)) {
    return {
      kind: 'read',
      label: 'List folder',
      detail: shortenDisplayPath(pickPath(), cwd),
    };
  }
  if (
    /^(?:edit|multiedit|edit_file|replace_file_content|multi_replace_file_content|notebookedit)$/i.test(
      lower
    )
  ) {
    const detail = shortenDisplayPath(pickPath(), cwd);
    const diffMeta = buildEditStepDiffMeta(lower, args, detail);
    return {
      kind: 'edit',
      label: 'Edit file',
      detail,
      ...(diffMeta || {}),
    };
  }
  if (/^(?:write|write_file|write_to_file|create_file)$/i.test(lower)) {
    const detail = shortenDisplayPath(pickPath(), cwd);
    const diffMeta = buildEditStepDiffMeta(lower, args, detail);
    return {
      kind: 'edit',
      label: 'Write file',
      detail,
      ...(diffMeta || {}),
    };
  }
  if (/^(?:bash|run_command|execute_command|shell)$/i.test(lower)) {
    const cmdText =
      unwrapShellCommand(args.command || args.CommandLine || '') ||
      sanitizeStepText(args.toolSummary || args.description || '', 96);
    return {
      kind: 'command',
      label: 'Run command',
      detail: cmdText,
    };
  }
  if (/^(?:glob|find_by_name)$/i.test(lower)) {
    return {
      kind: 'search',
      label: 'Find files',
      detail: sanitizeStepText(args.pattern || args.Pattern || pickPath(), 88),
    };
  }
  if (/^(?:grep|grep_search)$/i.test(lower)) {
    return {
      kind: 'search',
      label: 'Search code',
      detail: sanitizeStepText(args.pattern || args.Query || args.query || '', 88),
    };
  }
  if (/^(?:websearch|search_web|web_search)$/i.test(lower)) {
    return {
      kind: 'search',
      label: 'Search web',
      detail: sanitizeStepText(args.query || args.Query || '', 88),
    };
  }
  if (/^(?:webfetch|read_url_content)$/i.test(lower)) {
    return {
      kind: 'read',
      label: 'Read URL',
      detail: sanitizeStepText(args.url || args.Url || '', 88),
    };
  }
  if (/^(?:task|invoke_subagent)$/i.test(lower)) {
    return {
      kind: 'tool',
      label: 'Run subagent',
      detail: sanitizeStepText(
        args.description || args.Role || args.subagent_type || args.TypeName || '',
        88
      ),
    };
  }
  if (/^(?:todowrite|todo_list|update_steps|update_focus)$/i.test(lower)) {
    return {
      kind: 'tool',
      label: 'Update plan',
      detail: sanitizeStepText(args.focus || '', 88),
    };
  }
  if (lower.startsWith('mcp__') || lower.startsWith('mcp_') || lower === 'call_mcp_tool') {
    const cleanMcp = sanitizeStepText(
      args.ToolName || args.tool || name.replace(/^mcp_+/, '').replace(/__/g, ' / '),
      88
    );
    return {
      kind: 'tool',
      label: 'Use MCP tool',
      detail: cleanMcp,
    };
  }

  const pretty = sanitizeStepText(
    name
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/[_-]+/g, ' ')
      .replace(/^\w/, (c) => c.toUpperCase()),
    48
  );
  return {
    kind: 'tool',
    label: pretty || 'Run tool',
    detail: shortenDisplayPath(pickPath(), cwd) || undefined,
  };
}

function isQuestionToolName(rawName) {
  return /^(?:askuserquestion|ask_user_question|ask_question|request_user_input)$/i.test(
    String(rawName || '').trim()
  );
}

function recoverLocalAgyAskQuestionArgs(sessionId) {
  if (!isSessionId(sessionId)) return [];
  const compactPath = path.join(
    os.homedir(),
    '.gemini',
    'antigravity-cli',
    'brain',
    sessionId,
    '.system_generated',
    'logs',
    'transcript.jsonl'
  );
  if (!fs.existsSync(compactPath)) return [];
  let lines;
  try {
    lines = readTranscript(compactPath).split(/\r?\n/);
  } catch {
    return [];
  }
  const collected = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const t = lines[i].trim();
    if (!t.startsWith('{')) continue;
    let obj;
    try {
      obj = JSON.parse(t);
    } catch {
      continue;
    }
    if (obj.type === 'USER_INPUT') break;
    if (Array.isArray(obj.tool_calls)) {
      for (const tc of obj.tool_calls) {
        if (tc && isQuestionToolName(tc.name) && tc.args) {
          collected.unshift(tc.args);
        }
      }
    }
  }
  return collected;
}

function tryParseJsonValue(val) {
  if (typeof val !== 'string') return val;
  const t = val.trim();
  if ((t.startsWith('[') && t.endsWith(']')) || (t.startsWith('{') && t.endsWith('}'))) {
    try {
      return JSON.parse(t);
    } catch {
      return val;
    }
  }
  return val;
}

function normalizeCliOptionQuestions(inputRawArgs, baseId = 'q') {
  const rawArgs = tryParseJsonValue(inputRawArgs);
  if (!rawArgs || typeof rawArgs !== 'object') return [];
  const parsedQuestionsField = tryParseJsonValue(rawArgs.questions);
  const parsedOptionsField = tryParseJsonValue(rawArgs.options);
  const rawQuestions = Array.isArray(parsedQuestionsField)
    ? parsedQuestionsField
    : Array.isArray(parsedOptionsField) && typeof rawArgs.question === 'string'
    ? [{ ...rawArgs, options: parsedOptionsField }]
    : [];

  const result = [];
  rawQuestions.forEach((rqItem, qIdx) => {
    const rq = tryParseJsonValue(rqItem);
    if (!rq || typeof rq !== 'object') return;
    const rawOptsCandidate = tryParseJsonValue(rq.options);
    const rawOpts = Array.isArray(rawOptsCandidate) ? rawOptsCandidate : [];
    const options = [];
    rawOpts.forEach((ro, oIdx) => {
      let rawLabel = '';
      let rawDesc = '';
      if (typeof ro === 'string') {
        rawLabel = ro;
      } else if (ro && typeof ro === 'object') {
        rawLabel = String(ro.label || ro.title || ro.value || '');
        rawDesc = String(ro.description || ro.detail || '');
      }
      const recommended = /\((?:recommended|추천|권장)\)|\[(?:recommended|추천|권장)\]/i.test(rawLabel);
      const cleanLabel = sanitizeStepText(
        rawLabel.replace(/\s*(?:\((?:recommended|추천|권장)\)|\[(?:recommended|추천|권장)\])\s*/gi, ' '),
        96
      );
      if (!cleanLabel) return;
      const cleanDesc = rawDesc ? sanitizeStepText(rawDesc, 160) : undefined;
      const key = String(oIdx + 1);
      options.push({
        id: `${baseId}_q${qIdx + 1}_opt${oIdx + 1}`,
        key,
        label: cleanLabel,
        ...(cleanDesc ? { description: cleanDesc } : {}),
        ...(recommended ? { recommended: true } : {}),
        replyText: `${key}. ${cleanLabel}`,
      });
    });
    if (options.length < 2) return;
    const questionText =
      sanitizeStepText(rq.question || rq.prompt || rq.header || 'Choose an option', 160) ||
      'Choose an option';
    const headerText = rq.header ? sanitizeStepText(rq.header, 64) : undefined;
    const multiSelect = Boolean(rq.multiSelect || rq.is_multi_select || rq.isMultiSelect);
    result.push({
      id: `${baseId}_q${qIdx + 1}`,
      ...(headerText ? { header: headerText } : {}),
      question: questionText,
      ...(multiSelect ? { multiSelect: true } : {}),
      options,
    });
  });

  return result;
}

function runCLIStream(opts, sendEvent) {
  const { requestId, provider } = opts;
  let spec;
  let child;
  const locks = new Set();
  const lock = (id) => {
    const key = sessionKey(opts, id);
    if (locks.has(key)) return true;
    if (busySessions.has(key)) return false;
    busySessions.add(key);
    locks.add(key);
    return true;
  };
  const release = () => {
    for (const key of locks) busySessions.delete(key);
    if (activeProcesses.get(requestId) === child) activeProcesses.delete(requestId);
  };
  try {
    spec = buildSpawnSpec(opts);
    const session = opts.resumeSessionId || opts.forkSessionId;
    if (session && !lock(session)) throw new Error('This session is already running.');
    child = childProcess.spawn(spec.binPath, spec.args, {
      cwd: spec.cwd,
      env: buildCliEnv(),
      detached: processGroups,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (err) {
    release();
    sendEvent({ type: 'error', message: redactSensitiveText(err.message || 'Unable to start the agent.') });
    return;
  }
  activeProcesses.set(requestId, child);
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');

  let stdoutBuf = '';
  let stderrText = '';
  let emittedText = '';
  let emittedThinking = '';
  let sessionId = null;
  let errorMessage = null;
  let finished = false;
  let claudeSawStreamedThinking = false;
  const codexItemLengths = new Map();
  const codexThinkingLengths = new Map();
  const agyThoughtLengths = new Map();
  const emittedSteps = new Map();
  const emittedOptionIds = new Set();
  let latestOptionQuestions = [];
  const claudeToolBlocks = new Map();
  let stepCounter = 0;
  let completed = false;
  child.stdin.on('error', () => {
    if (!finished && !child.aborted) errorMessage = 'Agent closed the prompt input unexpectedly.';
  });
  child.stdin.end(spec.stdin);

  const emitStep = (patch) => {
    if (!patch || typeof patch.id !== 'string' || !patch.id) return;
    const prev = emittedSteps.get(patch.id);
    if (!prev && emittedSteps.size >= 120) return;
    const kind = patch.kind || prev?.kind || 'tool';
    const label = sanitizeStepText(patch.label || prev?.label || 'Run step', 64) || 'Run step';
    const rawDetail = patch.detail !== undefined ? patch.detail : prev?.detail;
    const detail = rawDetail ? sanitizeStepText(rawDetail, 110) : undefined;
    const diff =
      typeof patch.diff === 'string' && patch.diff
        ? patch.diff
        : prev?.diff;
    const additions =
      typeof patch.additions === 'number' ? patch.additions : prev?.additions;
    const deletions =
      typeof patch.deletions === 'number' ? patch.deletions : prev?.deletions;
    const status =
      patch.status === 'done' || patch.status === 'error' || patch.status === 'running'
        ? patch.status
        : prev?.status || 'running';

    if (
      prev &&
      prev.kind === kind &&
      prev.label === label &&
      prev.detail === detail &&
      prev.diff === diff &&
      prev.additions === additions &&
      prev.deletions === deletions &&
      prev.status === status
    ) {
      return;
    }

    const next = {
      id: patch.id,
      kind,
      label,
      ...(detail ? { detail } : {}),
      ...(diff ? { diff } : {}),
      ...(typeof additions === 'number' ? { additions } : {}),
      ...(typeof deletions === 'number' ? { deletions } : {}),
      status,
    };
    emittedSteps.set(patch.id, next);
    sendEvent({ type: 'step', step: next });
  };

  const finalizeRunningSteps = (finalStatus) => {
    for (const step of emittedSteps.values()) {
      if (step.status === 'running') {
        emitStep({ id: step.id, status: finalStatus });
      }
    }
  };

  const emitOptionQuestions = (rawArgs, baseId) => {
    const normalized = normalizeCliOptionQuestions(rawArgs, baseId);
    const fresh = normalized.filter((q) => !emittedOptionIds.has(q.id));
    if (fresh.length === 0) return;
    for (const q of fresh) emittedOptionIds.add(q.id);
    latestOptionQuestions = [...latestOptionQuestions, ...fresh];
    sendEvent({ type: 'options', questions: fresh });
  };

  const emitThinking = (rawChunk) => {
    if (typeof rawChunk !== 'string' || rawChunk.length === 0) return;
    const cleaned = redactSensitiveText(stripAnsi(rawChunk));
    if (!cleaned) return;
    if (emittedThinking.length + cleaned.length > 2 * 1024 * 1024) return;
    emittedThinking += cleaned;
    sendEvent({ type: 'thinking', text: cleaned });
  };

  const emitDelta = (delta) => {
    if (typeof delta !== 'string' || delta.length === 0) return;
    if (emittedText.length + delta.length > 16 * 1024 * 1024) {
      errorMessage = 'Agent response exceeded the size limit.';
      terminate(child);
      return;
    }
    emittedText += delta;
    sendEvent({ type: 'delta', text: delta });
  };

  const emitSession = (id) => {
    if (id === sessionId) return;
    if (!isSessionId(id) || (sessionId && id !== sessionId) ||
        (opts.forkSessionId && id === opts.forkSessionId) || !lock(id)) {
      errorMessage = 'The agent returned an invalid or conflicting session ID.';
      terminate(child);
      return;
    }
    sessionId = id;
    sendEvent({ type: 'session', sessionId });
  };

  const handleJsonLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.startsWith('{')) return;
    let obj;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      errorMessage = 'Incomplete agent response.';
      return;
    }

    if (provider === 'agy-cli') {
      if (obj.conversation_id) emitSession(obj.conversation_id);
      if (obj.step_update?.conversation_id) emitSession(obj.step_update.conversation_id);
      if (obj.result?.conversation_id) emitSession(obj.result.conversation_id);

      if (obj.event === 'step_update' && obj.step_update) {
        const su = obj.step_update;
        const stepType = String(su.step_type || '');
        if (/^(?:thought|thinking)$/i.test(stepType)) {
          const stepKey = String(su.step_index ?? su.id ?? 'default');
          const deltaCandidate = su.text_delta ?? su.delta ?? su.thought_delta;
          if (typeof deltaCandidate === 'string' && deltaCandidate.length > 0) {
            if (!agyThoughtLengths.has(stepKey) && emittedThinking.length > 0 && !emittedThinking.endsWith('\n')) {
              emitThinking('\n\n');
            }
            agyThoughtLengths.set(stepKey, (agyThoughtLengths.get(stepKey) || 0) + deltaCandidate.length);
            emitThinking(deltaCandidate);
          } else {
            const fullCandidate = su.thought ?? su.text ?? su.content;
            if (typeof fullCandidate === 'string' && fullCandidate.length > 0) {
              const prevLen = agyThoughtLengths.get(stepKey) || 0;
              if (fullCandidate.length > prevLen) {
                if (prevLen === 0 && emittedThinking.length > 0 && !emittedThinking.endsWith('\n')) {
                  emitThinking('\n\n');
                }
                agyThoughtLengths.set(stepKey, fullCandidate.length);
                emitThinking(fullCandidate.slice(prevLen));
              }
            }
          }
        } else if (/^(?:agent_response|planner_response)$/i.test(stepType)) {
          if (typeof su.thought_delta === 'string' && su.thought_delta.length > 0) {
            emitThinking(su.thought_delta);
          }
          const delta = su.text_delta ?? su.delta;
          if (typeof delta === 'string') {
            emitDelta(delta);
          }
          if (Array.isArray(su.tool_calls)) {
            su.tool_calls.forEach((tc, idx) => {
              if (!tc || typeof tc.name !== 'string') return;
              if (/^(?:command_status)$/i.test(tc.name)) return;
              const stepId = String(tc.id || `agy_tc_${su.step_index ?? ++stepCounter}_${idx}`);
              if (isQuestionToolName(tc.name)) {
                emitOptionQuestions(tc.args || tc.input, stepId);
                return;
              }
              const desc = describeToolStep(tc.name, tc.args || tc.input, opts.cwd);
              emitStep({ id: stepId, ...desc, status: 'running' });
            });
          }
        } else if (
          stepType &&
          !/^(?:user_input|thought|thinking|system_message|init|generic|command_status)$/i.test(
            stepType
          )
        ) {
          const toolName = su.tool_name || su.tool_info?.tool_name || su.tool_info?.name || su.name || stepType;
          const toolArgs =
            su.args ||
            su.input ||
            su.tool_args ||
            su.tool_info?.args ||
            su.tool_info?.input ||
            su.tool_info ||
            su;
          const stepId = `agy_step_${su.step_index ?? su.id ?? stepType}`;
          if (isQuestionToolName(toolName)) {
            emitOptionQuestions(toolArgs, stepId);
          } else {
            const stateStr = String(su.state || su.status || '');
            const stepStatus = /^(?:DONE|COMPLETED|SUCCESS)$/i.test(stateStr)
              ? 'done'
              : /^(?:ERROR|FAILED|CANCELLED)$/i.test(stateStr)
              ? 'error'
              : 'running';
            const desc = describeToolStep(toolName, toolArgs, opts.cwd);
            emitStep({ id: stepId, ...desc, status: stepStatus });
          }
        }
      } else if (obj.event === 'result' && obj.result) {
        completed = true;
        if (obj.result.status && obj.result.status !== 'SUCCESS') {
          errorMessage =
            obj.result.error || `Antigravity CLI exited with status ${obj.result.status}`;
        } else if (typeof obj.result.response === 'string') {
          if (!emittedText) {
            emitDelta(obj.result.response);
          } else if (
            obj.result.response.length > emittedText.length &&
            obj.result.response.startsWith(emittedText)
          ) {
            emitDelta(obj.result.response.slice(emittedText.length));
          }
        }
      } else if (obj.event === 'error' || obj.error) {
        errorMessage =
          typeof obj.error === 'string'
            ? obj.error
            : obj.error?.message || obj.message || 'Antigravity CLI error';
      }
      return;
    }

    if (provider === 'claude-cli') {
      if (obj.session_id && !obj.parent_tool_use_id) emitSession(obj.session_id);

      if (obj.type === 'stream_event' && obj.event) {
        const ev = obj.event;
        if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') {
          emitDelta(ev.delta.text);
        } else if (
          ev.type === 'content_block_start' &&
          ev.content_block?.type === 'thinking'
        ) {
          if (emittedThinking.length > 0 && !emittedThinking.endsWith('\n')) {
            emitThinking('\n\n');
          }
          if (typeof ev.content_block.thinking === 'string' && ev.content_block.thinking.length > 0) {
            claudeSawStreamedThinking = true;
            emitThinking(ev.content_block.thinking);
          }
        } else if (
          ev.type === 'content_block_delta' &&
          ev.delta?.type === 'thinking_delta' &&
          typeof ev.delta.thinking === 'string'
        ) {
          claudeSawStreamedThinking = true;
          emitThinking(ev.delta.thinking);
        } else if (
          ev.type === 'content_block_start' &&
          ev.content_block &&
          /^(?:tool_use|server_tool_use|mcp_tool_use)$/i.test(String(ev.content_block.type || ''))
        ) {
          const block = ev.content_block;
          const id = String(block.id || `claude_tool_${++stepCounter}`);
          const name = String(block.name || 'Tool');
          if (typeof ev.index === 'number') {
            claudeToolBlocks.set(ev.index, { id, name, jsonBuf: '' });
          }
          if (isQuestionToolName(name)) {
            emitOptionQuestions(block.input, id);
          } else {
            const desc = describeToolStep(name, block.input, opts.cwd);
            emitStep({ id, ...desc, status: 'running' });
          }
        } else if (
          ev.type === 'content_block_delta' &&
          ev.delta?.type === 'input_json_delta' &&
          typeof ev.index === 'number' &&
          typeof ev.delta.partial_json === 'string'
        ) {
          const tracked = claudeToolBlocks.get(ev.index);
          if (tracked && tracked.jsonBuf.length < 131072) {
            tracked.jsonBuf += ev.delta.partial_json;
          }
        } else if (ev.type === 'content_block_stop' && typeof ev.index === 'number') {
          const tracked = claudeToolBlocks.get(ev.index);
          if (tracked) {
            claudeToolBlocks.delete(ev.index);
            if (tracked.jsonBuf.trim()) {
              try {
                const parsedArgs = JSON.parse(tracked.jsonBuf);
                if (isQuestionToolName(tracked.name)) {
                  emitOptionQuestions(parsedArgs, tracked.id);
                } else {
                  const desc = describeToolStep(tracked.name, parsedArgs, opts.cwd);
                  emitStep({ id: tracked.id, ...desc, status: 'running' });
                }
              } catch {
                // ignore partial JSON parse error; full assistant event also carries input
              }
            }
          }
        }
      } else if (obj.type === 'assistant' && Array.isArray(obj.message?.content)) {
        for (const block of obj.message.content) {
          if (
            !claudeSawStreamedThinking &&
            block &&
            block.type === 'thinking' &&
            typeof block.thinking === 'string' &&
            block.thinking.trim()
          ) {
            if (emittedThinking.length > 0 && !emittedThinking.endsWith('\n')) {
              emitThinking('\n\n');
            }
            emitThinking(block.thinking);
          } else if (
            block &&
            /^(?:tool_use|server_tool_use|mcp_tool_use)$/i.test(String(block.type || '')) &&
            block.id
          ) {
            if (isQuestionToolName(block.name)) {
              emitOptionQuestions(block.input, String(block.id));
            } else {
              const desc = describeToolStep(block.name || 'Tool', block.input, opts.cwd);
              emitStep({ id: String(block.id), ...desc });
            }
          }
        }
      } else if (obj.type === 'user' && Array.isArray(obj.message?.content)) {
        for (const block of obj.message.content) {
          if (block && block.type === 'tool_result' && block.tool_use_id) {
            emitStep({
              id: String(block.tool_use_id),
              status: block.is_error ? 'error' : 'done',
            });
          }
        }
      } else if (obj.type === 'result') {
        completed = true;
        if (obj.is_error || (obj.subtype && obj.subtype !== 'success')) {
          errorMessage =
            typeof obj.result === 'string' && obj.result.trim()
              ? obj.result.trim()
              : 'Claude Code CLI returned an error.';
        } else if (!emittedText && typeof obj.result === 'string') {
          emitDelta(obj.result);
        }
      }
      return;
    }

    if (provider === 'codex-cli') {
      if (obj.type === 'turn.completed') {
        completed = true;
      } else if (obj.type === 'thread.started' && obj.thread_id) {
        emitSession(obj.thread_id);
      } else if (
        (obj.type === 'item.updated' || obj.type === 'item.completed') &&
        obj.item?.type === 'agent_message' &&
        typeof obj.item.text === 'string'
      ) {
        const itemId = obj.item.id || 'default';
        const prevLen = codexItemLengths.get(itemId) || 0;
        const fullText = obj.item.text;
        if (fullText.length > prevLen) {
          const piece = fullText.slice(prevLen);
          codexItemLengths.set(itemId, fullText.length);
          if (prevLen === 0 && emittedText.length > 0 && !emittedText.endsWith('\n')) {
            emitDelta('\n\n');
          }
          emitDelta(piece);
        }
      } else if (
        (obj.type === 'item.started' ||
          obj.type === 'item.updated' ||
          obj.type === 'item.completed') &&
        obj.item?.type === 'reasoning'
      ) {
        const item = obj.item;
        const itemId = item.id || 'reasoning_default';
        let fullThought = '';
        if (typeof item.text === 'string' && item.text) {
          fullThought = item.text;
        } else if (Array.isArray(item.summary)) {
          fullThought = item.summary
            .map((s) => (typeof s === 'string' ? s : typeof s?.text === 'string' ? s.text : ''))
            .filter(Boolean)
            .join('\n');
        }
        const prevLen = codexThinkingLengths.get(itemId) || 0;
        if (fullThought.length > prevLen) {
          const piece = fullThought.slice(prevLen);
          codexThinkingLengths.set(itemId, fullThought.length);
          if (prevLen === 0 && emittedThinking.length > 0 && !emittedThinking.endsWith('\n')) {
            emitThinking('\n\n');
          }
          emitThinking(piece);
        }
      } else if (
        (obj.type === 'item.started' ||
          obj.type === 'item.updated' ||
          obj.type === 'item.completed') &&
        obj.item &&
        typeof obj.item.type === 'string' &&
        !/^(?:agent_message|user_message|reasoning|error)$/i.test(obj.item.type)
      ) {
        const item = obj.item;
        const stepId = `codex_${item.id || ++stepCounter}`;
        const isDoneEvent = obj.type === 'item.completed';
        const failed =
          item.status === 'failed' ||
          Boolean(item.error) ||
          (typeof item.exit_code === 'number' && item.exit_code !== 0);
        const stepStatus = isDoneEvent ? (failed ? 'error' : 'done') : 'running';

        if (item.type === 'command_execution') {
          emitStep({
            id: stepId,
            kind: 'command',
            label: 'Run command',
            detail: unwrapShellCommand(item.command || ''),
            status: stepStatus,
          });
        } else if (item.type === 'file_change') {
          const changes = Array.isArray(item.changes) ? item.changes : [];
          const paths = changes
            .map((c) => shortenDisplayPath(c?.path || '', opts.cwd))
            .filter(Boolean);
          let label = 'Edit file';
          if (changes.length === 1) {
            if (changes[0]?.kind === 'add') label = 'Create file';
            else if (changes[0]?.kind === 'delete') label = 'Delete file';
          } else if (changes.length > 1) {
            label = 'Edit files';
          }
          const detail =
            paths.length <= 3
              ? paths.join(', ')
              : `${paths.slice(0, 3).join(', ')} (+${paths.length - 3})`;
          let totalAdd = 0;
          let totalDel = 0;
          const diffChunks = [];
          for (const ch of changes.slice(0, 6)) {
            const p = shortenDisplayPath(ch?.path || '', opts.cwd);
            const rawPatch = ch?.diff || ch?.patch || ch?.unified_diff;
            if (typeof rawPatch === 'string' && rawPatch.trim()) {
              const meta = buildEditStepDiffMeta('edit', { diff: rawPatch }, p);
              if (meta) {
                totalAdd += meta.additions;
                totalDel += meta.deletions;
                diffChunks.push(meta.diff);
              }
            } else if (
              typeof ch?.old_text === 'string' ||
              typeof ch?.new_text === 'string' ||
              typeof ch?.content === 'string'
            ) {
              const res = computeCompactUnifiedDiff(
                ch?.old_text ?? '',
                ch?.new_text ?? ch?.content ?? '',
                p
              );
              if (res) {
                totalAdd += res.additions;
                totalDel += res.deletions;
                diffChunks.push(res.diff);
              }
            }
          }
          if (
            diffChunks.length === 0 &&
            typeof (item.diff || item.patch || item.unified_diff) === 'string'
          ) {
            const meta = buildEditStepDiffMeta(
              'edit',
              { diff: item.diff || item.patch || item.unified_diff },
              paths[0] || ''
            );
            if (meta) {
              totalAdd += meta.additions;
              totalDel += meta.deletions;
              diffChunks.push(meta.diff);
            }
          }
          emitStep({
            id: stepId,
            kind: 'edit',
            label,
            detail,
            ...(diffChunks.length > 0
              ? {
                  diff: diffChunks.join('\n').slice(0, 16384),
                  additions: totalAdd,
                  deletions: totalDel,
                }
              : {}),
            status: stepStatus,
          });
        } else if (item.type === 'mcp_tool_call') {
          emitStep({
            id: stepId,
            kind: 'tool',
            label: 'Use MCP tool',
            detail: [item.server, item.tool].filter(Boolean).join(' / '),
            status: stepStatus,
          });
        } else if (item.type === 'web_search') {
          emitStep({
            id: stepId,
            kind: 'search',
            label: 'Search web',
            detail: item.query || '',
            status: stepStatus,
          });
        } else if (item.type === 'todo_list') {
          emitStep({
            id: stepId,
            kind: 'tool',
            label: 'Update plan',
            status: stepStatus,
          });
        } else if (isQuestionToolName(item.type) || isQuestionToolName(item.tool)) {
          emitOptionQuestions(item.arguments || item.args || item.input || item, stepId);
        } else {
          const desc = describeToolStep(item.type, item, opts.cwd);
          emitStep({
            id: stepId,
            ...desc,
            status: stepStatus,
          });
        }
      } else if (
        obj.type === 'item.completed' &&
        obj.item?.type === 'error' &&
        obj.item?.severity !== 'warning'
      ) {
        errorMessage = obj.item.message || 'Codex CLI returned an error.';
      } else if (obj.type === 'error' || obj.type === 'turn.failed') {
        errorMessage = obj.message || obj.error?.message || 'Codex CLI turn failed.';
      }
    }
  };

  child.stdout.on('data', (chunk) => {
    if (finished || child.aborted) return;
    stdoutBuf += chunk;
    if (stdoutBuf.length > 16 * 1024 * 1024) {
      stdoutBuf = '';
      errorMessage = 'Agent output exceeded the event size limit.';
      terminate(child);
      return;
    }
    const lines = stdoutBuf.split(/\r?\n/);
    stdoutBuf = lines.pop() ?? '';
    for (const line of lines) {
      handleJsonLine(line);
    }
  });

  child.stderr.on('data', (chunk) => {
    if (stderrText.length < 4000) {
      stderrText += chunk.slice(0, 4000 - stderrText.length);
    }
  });

  child.on('error', (err) => {
    if (finished) return;
    finished = true;
    release();
    finalizeRunningSteps('error');
    sendEvent({ type: 'error', message: redactSensitiveText(`Failed to start ${provider}: ${err.message}`) });
  });

  child.on('close', (code, signal) => {
    if (finished) return;
    finished = true;
    if (!child.aborted && stdoutBuf.trim()) handleJsonLine(stdoutBuf);
    release();

    if (child.aborted) {
      sendEvent({ type: 'aborted' });
      return;
    }

    if (errorMessage) {
      finalizeRunningSteps('error');
      sendEvent({ type: 'error', message: redactSensitiveText(errorMessage) });
      return;
    }

    if (
      provider === 'agy-cli' &&
      !opts.sshHost &&
      sessionId &&
      latestOptionQuestions.length === 0
    ) {
      const recovered = recoverLocalAgyAskQuestionArgs(sessionId);
      recovered.forEach((rawArgs, idx) => {
        emitOptionQuestions(rawArgs, `agy_tr_${idx + 1}`);
      });
    }

    if (code === 0 && !signal && completed && !emittedText.trim() && latestOptionQuestions.length > 0) {
      emitDelta(latestOptionQuestions.map((q) => q.question).join('\n\n'));
    }

    if (code !== 0 || signal || !completed || !emittedText.trim()) {
      finalizeRunningSteps('error');
      const cleanedStderr = sanitizeCliStderr(stderrText);
      const detail = cleanedStderr.slice(0, 360) ||
        (code ? 'Agent exited with code ' + code : 'Agent exited without a complete response.');
      sendEvent({ type: 'error', message: redactSensitiveText(detail) });
      return;
    }

    finalizeRunningSteps('done');
    if (sessionId) rememberSession(opts, sessionId);
    sendEvent({ type: 'done', sessionId });
  });
}

function abortCLIStream(requestId) {
  pendingStarts.delete(requestId);
  const child = activeProcesses.get(requestId);
  if (!child) return;
  child.aborted = true;
  terminate(child);
}

async function checkCLIAuth(provider, sshHost) {
  const binMap = { 'codex-cli': 'codex', 'agy-cli': 'agy', 'claude-cli': 'claude' };
  const bin = binMap[provider];
  if (!validProvider(provider)) return { loggedIn: false, detail: 'Unknown CLI provider' };

  if (sshHost == null) {
    const binPath = resolveBinary(bin);
    return checkLocalAuth(provider, binPath);
  }

  let host;
  try {
    host = validateSshHost(sshHost);
  } catch (err) {
    return { loggedIn: false, detail: err.message };
  }

  const script =
    provider === 'codex-cli'
      ? `${REMOTE_PATH_PREFIX}codex login status`
      : provider === 'agy-cli'
      ? `${REMOTE_PATH_PREFIX}agy login --status`
      : `${REMOTE_PATH_PREFIX}claude auth status --json`;

  const res = await execQuick(
    'ssh',
    [
      '-n',
      '-o',
      'BatchMode=yes',
      '-o',
      'LogLevel=ERROR',
      '-o',
      'ConnectTimeout=8',
      '--',
      host,
      `bash -lc ${shellQuote(script)}`,
    ],
    10000
  );

  if (provider === 'claude-cli') {
    const jsonMatch = (res.stdout || '').match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      try {
        const parsed = JSON.parse(jsonMatch[0]);
        const loggedIn = Boolean(parsed.loggedIn);
        return {
          loggedIn,
          detail: loggedIn
            ? parsed.email
              ? `${parsed.email} (${parsed.authMethod || 'claude'})`
              : 'Logged in'
            : 'Not logged in',
        };
      } catch {
        // ignore
      }
    }
  }

  const out = sanitizeCliStderr(`${res.stdout || ''}\n${res.stderr || ''}`);
  const first = out.split(/\r?\n/)[0] || '';
  const loggedIn = res.ok && !/not logged in|not signed in/i.test(out);
  return { loggedIn, detail: first || (loggedIn ? 'Logged in' : 'Not logged in') };
}

function loginCLIWithApiKey({ provider, sshHost, apiKey }) {
  return new Promise((resolve) => {
    const cleanKey = String(apiKey || '').trim();
    if (!cleanKey || /[\x00-\x1f]/.test(cleanKey) || cleanKey.length > 4096) {
      resolve({ ok: false, message: 'Invalid API key.' });
      return;
    }
    if (provider !== 'codex-cli') {
      resolve({ ok: false, message: 'Direct API key pipe is only supported by Codex CLI.' });
      return;
    }

    let child;
    if (sshHost != null) {
      let host;
      try {
        host = validateSshHost(sshHost);
      } catch (err) {
        resolve({ ok: false, message: err.message });
        return;
      }
      child = childProcess.spawn(
        'ssh',
        [
          '-o',
          'BatchMode=yes',
          '-o',
          'LogLevel=ERROR',
          '-o',
          'ConnectTimeout=10',
          '--',
          host,
          `bash -lc ${shellQuote(`${REMOTE_PATH_PREFIX}codex login --with-api-key`)}`,
        ],
        { cwd: os.homedir(), env: buildCliEnv(), stdio: ['pipe', 'pipe', 'pipe'] }
      );
    } else {
      const binPath = resolveBinary('codex');
      if (!binPath) {
        resolve({ ok: false, message: 'codex CLI not found in PATH.' });
        return;
      }
      child = childProcess.spawn(binPath, ['login', '--with-api-key'], {
        cwd: os.homedir(),
        env: buildCliEnv(),
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    }

    // An unsuccessful login can echo the credential. Never forward its output.
    child.stdout.resume();
    child.stderr.resume();
    const timer = setTimeout(() => child.kill('SIGKILL'), 30000);
    timer.unref();
    const failed = () => resolve({ ok: false, message: 'API key login failed.' });
    child.stdin.on('error', failed);
    child.on('error', failed);
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ ok: true, message: 'Logged in with API key.' });
      else failed();
    });
    child.stdin.end(cleanKey + '\n');
  });
}

function openCLILoginInTerminal({ provider, sshHost }) {
  return new Promise((resolve) => {
    if (!validProvider(provider)) return resolve({ ok: false, error: 'Unknown CLI provider.' });
    const isRemote = sshHost != null;
    let loginCmd;
    if (provider === 'codex-cli') {
      loginCmd = isRemote ? 'codex login --device-auth' : 'codex login';
    } else if (provider === 'agy-cli') {
      loginCmd = isRemote ? 'agy login --no-browser' : 'agy login';
    } else {
      loginCmd = 'claude auth login';
    }

    let terminalScript;
    if (isRemote) {
      let host;
      try {
        host = validateSshHost(sshHost);
      } catch (err) {
        resolve({ ok: false, error: err.message });
        return;
      }
      const remoteInner = `${REMOTE_PATH_PREFIX}${loginCmd}`;
      terminalScript = `ssh -t -o LogLevel=ERROR ${shellQuote(host)} ${shellQuote(remoteInner)}`;
    } else {
      terminalScript = `${REMOTE_PATH_PREFIX}${loginCmd}`;
    }

    if (process.platform === 'darwin') {
      const escaped = terminalScript.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      childProcess.execFile(
        'osascript',
        [
          '-e',
          'tell application "Terminal" to activate',
          '-e',
          `tell application "Terminal" to do script "${escaped}"`,
        ],
        (err) => {
          if (err) {
            resolve({ ok: false, error: err.message });
          } else {
            resolve({ ok: true });
          }
        }
      );
      return;
    }

    resolve({ ok: false, error: 'Terminal auto-launch is supported on macOS.' });
  });
}

function extractUrlAndCode(cleanText) {
  let url;
  const urlMatches = cleanText.match(/https?:\/\/[^\s"'<>)\]]+/g) || [];
  for (const candidate of urlMatches) {
    const trimmed = candidate.replace(/[.,;:]+$/, '');
    if (!trimmed.includes('openssh.com/pq.html')) {
      url = trimmed;
      break;
    }
  }
  let deviceCode;
  const codeMatch = cleanText.match(/\b([A-Z0-9]{4}-[A-Z0-9]{4,5})\b/);
  if (codeMatch) {
    deviceCode = codeMatch[1];
  }
  return { url, deviceCode };
}

function startCLILogin(opts, sendEvent) {
  const { loginId, provider, sshHost, mode } = opts;
  if (!validProvider(provider) || !isSessionId(loginId) || activeLoginProcesses.has(loginId)) {
    sendEvent({ type: 'error', message: 'Invalid login request.' });
    return;
  }
  const isRemote = sshHost != null;

  let binPath;
  let args;

  try {
    if (isRemote) {
      const host = validateSshHost(sshHost);
      const remoteLoginCmd =
        provider === 'codex-cli'
          ? 'codex login --device-auth'
          : provider === 'agy-cli'
          ? 'agy login --no-browser'
          : 'claude auth login';
      binPath = 'ssh';
      args = [
        '-tt',
        '-o',
        'BatchMode=yes',
        '-o',
        'LogLevel=ERROR',
        '-o',
        'ConnectTimeout=10',
        '-o',
        'ServerAliveInterval=15',
        '--',
        host,
        `bash -lc ${shellQuote(`${REMOTE_PATH_PREFIX}${remoteLoginCmd}`)}`,
      ];
    } else {
      const binName =
        provider === 'codex-cli' ? 'codex' : provider === 'agy-cli' ? 'agy' : 'claude';
      binPath = resolveBinary(binName);
      if (!binPath) {
        sendEvent({ type: 'error', message: `${binName} CLI was not found in PATH.` });
        return;
      }
      if (provider === 'codex-cli') {
        args = mode === 'device' ? ['login', '--device-auth'] : ['login'];
      } else if (provider === 'agy-cli') {
        args = mode === 'device' ? ['login', '--no-browser'] : ['login'];
      } else {
        args = ['auth', 'login'];
      }
    }
  } catch (err) {
    sendEvent({ type: 'error', message: redactSensitiveText(err) });
    return;
  }

  const child = childProcess.spawn(binPath, args, {
    cwd: os.homedir(),
    env: buildCliEnv(),
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: processGroups,
  });
  child.submittedCodes = new Set();

  activeLoginProcesses.set(loginId, child);
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdin.on('error', () => {
    if (!child.aborted) terminate(child);
  });
  let accumulatedClean = '';
  let finished = false;

  const handleChunk = (buf) => {
    const rawStr = buf.toString('utf8');
    const cleanChunk = stripAnsi(rawStr)
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n');
    let filtered = cleanChunk
      .split('\n')
      .filter((line) => {
        const t = line.trim();
        if (/^\*\*\s*WARNING:/i.test(t)) return false;
        if (/post-quantum key exchange/i.test(t)) return false;
        if (/store now, decrypt later/i.test(t)) return false;
        if (/The server may need to be upgraded/i.test(t)) return false;
        if (/https:\/\/openssh\.com\/pq\.html/i.test(t)) return false;
        return true;
      })
      .join('\n');

    if (!filtered) return;
    if (child.aborted) return;
    for (const submitted of child.submittedCodes) {
      filtered = filtered.split(submitted).join('[REDACTED]');
    }
    filtered = redactSensitiveText(filtered);
    accumulatedClean = (accumulatedClean + filtered).slice(-16384);
    const { url, deviceCode } = extractUrlAndCode(accumulatedClean);
    sendEvent({
      type: 'output',
      text: filtered,
      ...(url ? { url } : {}),
      ...(deviceCode ? { deviceCode } : {}),
    });
  };

  child.stdout.on('data', handleChunk);
  child.stderr.on('data', handleChunk);

  child.on('error', (err) => {
    if (finished) return;
    finished = true;
    activeLoginProcesses.delete(loginId);
    sendEvent({ type: 'error', message: redactSensitiveText(err.message) });
  });

  child.on('close', async (code) => {
    if (finished) return;
    finished = true;
    activeLoginProcesses.delete(loginId);
    if (child.aborted) return;
    const authRes = await checkCLIAuth(provider, sshHost);
    if (authRes.loggedIn) {
      sendEvent({
        type: 'done',
        ok: true,
        message: authRes.detail || 'Authentication completed',
      });
    } else {
      sendEvent({
        type: 'done',
        ok: false,
        message: authRes.detail || `Login exited with code ${code ?? 1}`,
      });
    }
  });
}

function sendCLILoginInput(loginId, input) {
  const child = activeLoginProcesses.get(loginId);
  if (!child || !child.stdin || child.stdin.destroyed) return;
  try {
    const raw = String(input || '');
    const trimmed = raw.trim();
    if (trimmed.length >= 4 && child.submittedCodes) {
      child.submittedCodes.add(trimmed);
    }
    child.stdin.write(`${raw}\n`);
  } catch {
    // ignore
  }
}

function abortCLILogin(loginId) {
  const child = activeLoginProcesses.get(loginId);
  if (!child) return;
  child.aborted = true;
  terminate(child);
}

function abortAllCLIStreams() {
  pendingStarts.clear();
  for (const requestId of Array.from(activeProcesses.keys())) {
    abortCLIStream(requestId);
  }
  for (const loginId of Array.from(activeLoginProcesses.keys())) {
    abortCLILogin(loginId);
  }
}

function unwrapGaziPromptText(rawText) {
  let text = String(rawText || '')
    .replace(/<GAZIGUI_CLIENT_NOTE>[\s\S]*?<\/GAZIGUI_CLIENT_NOTE>/gi, '')
    .trim();
  if (!text) return '';
  const userReqMatch = text.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  if (userReqMatch) {
    text = userReqMatch[1].trim();
  }
  const currentReqIdx = text.lastIndexOf('\n[Current User Request]\n');
  if (currentReqIdx !== -1) {
    text = text.slice(currentReqIdx + '\n[Current User Request]\n'.length).trim();
  } else if (text.startsWith('[Isolated Branch Context') || text.startsWith('[Merged Conclusions')) {
    const altMatch = text.match(/\[Current User Request\]\s*([\s\S]*)$/i);
    text = altMatch ? altMatch[1].trim() : '';
  }
  if (text.startsWith('[Attached Context]')) {
    const attachIdx = text.lastIndexOf('\n[User Request]\n');
    if (attachIdx !== -1) {
      text = text.slice(attachIdx + '\n[User Request]\n'.length).trim();
    }
  }
  return text;
}

function summarizeSessionHeading(rawText, fallback = 'Untitled session') {
  const clean = unwrapGaziPromptText(rawText);
  const firstLine =
    clean
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0) || '';
  const stripped = firstLine.replace(/[`*_#>\[\]]/g, '').replace(/\s+/g, ' ').trim();
  if (!stripped) return fallback;
  return stripped.length > 84 ? stripped.slice(0, 84).trimEnd() : stripped;
}

function normalizeLocalWorkspacePath(rawPath) {
  const home = os.homedir();
  let p = String(rawPath || '').trim();
  if (!p || p === '~') {
    p = home;
  } else if (p.startsWith('~/')) {
    p = path.join(home, p.slice(2));
  }
  p = p.replace(/\/+$/, '') || '/';
  try {
    return fs.realpathSync(p).replace(/\/+$/, '') || '/';
  } catch {
    return path.resolve(p).replace(/\/+$/, '') || '/';
  }
}

function fileUriToLocalPath(uri) {
  const str = String(uri || '').trim();
  if (!str.startsWith('file://')) return str;
  try {
    const parsed = new URL(str);
    return decodeURIComponent(parsed.pathname);
  } catch {
    return decodeURIComponent(str.replace(/^file:\/\//, ''));
  }
}

function isSyntheticCodexUserText(text) {
  const t = String(text || '').trim();
  if (!t) return true;
  if (
    t.startsWith('<environment_context>') ||
    t.startsWith('<permissions instructions>') ||
    t.startsWith('<collaboration_mode>') ||
    t.startsWith('<INSTRUCTIONS>') ||
    t.startsWith('# AGENTS.md instructions') ||
    t.startsWith('<turn_aborted>') ||
    t.startsWith('<subagent_notification>')
  ) {
    return true;
  }
  return false;
}

function extractCodexMessageText(payload, expectedRole) {
  if (!payload || payload.type !== 'message' || payload.role !== expectedRole) return '';
  const content = Array.isArray(payload.content) ? payload.content : [];
  const targetType = expectedRole === 'user' ? 'input_text' : 'output_text';
  const parts = [];
  for (const item of content) {
    if (item && (item.type === targetType || item.type === 'text') && typeof item.text === 'string') {
      parts.push(item.text);
    }
  }
  const joined = parts.join('\n').trim();
  if (expectedRole === 'user' && isSyntheticCodexUserText(joined)) {
    return '';
  }
  return expectedRole === 'user' ? unwrapGaziPromptText(joined) : joined;
}

function extractClaudeUserText(obj) {
  if (!obj || obj.type !== 'user' || obj.isSidechain || obj.isMeta) return '';
  const content = obj.message?.content;
  let raw = '';
  if (typeof content === 'string') {
    raw = content.trim();
  } else if (Array.isArray(content)) {
    const hasToolResult = content.some((b) => b && b.type === 'tool_result');
    const textParts = content
      .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text.trim())
      .filter(Boolean);
    if (hasToolResult && textParts.length === 0) return '';
    raw = textParts.join('\n').trim();
  }
  if (!raw) return '';
  if (
    raw.startsWith('<command-name>') ||
    raw.startsWith('<local-command-') ||
    raw.startsWith('[Request interrupted')
  ) {
    return '';
  }
  return unwrapGaziPromptText(raw);
}

function extractClaudeAssistantText(obj) {
  if (!obj || obj.type !== 'assistant' || obj.isSidechain) return '';
  const content = obj.message?.content;
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text.trim())
    .filter(Boolean)
    .join('\n\n')
    .trim();
}

function walkCodexJsonlFiles(rootDir, maxDepth = 4) {
  const results = [];
  const visit = (dir, depth) => {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(fullPath, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        try {
          const st = fs.statSync(fullPath);
          results.push({ fullPath, name: entry.name, mtimeMs: st.mtimeMs });
        } catch {
          // ignore
        }
      }
    }
  };
  visit(rootDir, 0);
  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return results;
}

// Keep a lightweight session header pass cheap: most files belong to other projects.
function readTranscript(file, prefixOnly = false) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error('Expected a regular transcript file.');
    if (!prefixOnly) return fs.readFileSync(fd, 'utf8');
    const head = Buffer.alloc(Math.min(stat.size, 128 * 1024));
    return head.subarray(0, fs.readSync(fd, head, 0, head.length, 0)).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function listLocalCodexSessions(normTarget, includeAllWorkspaces) {
  const codexRoot = path.join(os.homedir(), '.codex', 'sessions');
  const files = walkCodexJsonlFiles(codexRoot, 4).slice(0, 220);
  const sessions = [];

  for (const file of files) {
    let raw;
    try {
      raw = readTranscript(file.fullPath, true);
    } catch {
      continue;
    }
    const lines = raw.split(/\r?\n/);
    let sessionId = '';
    let sessionCwd = '';
    const nameMatch = file.name.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i);
    if (nameMatch) sessionId = nameMatch[1];

    // Quick pass on early lines to grab session_meta before full scan
    for (let i = 0; i < Math.min(lines.length, 15); i++) {
      const l = lines[i].trim();
      if (!l.startsWith('{')) continue;
      try {
        const obj = JSON.parse(l);
        if (obj.type === 'session_meta' && obj.payload) {
          sessionId = obj.payload.session_id || obj.payload.id || sessionId;
          sessionCwd = obj.payload.cwd || sessionCwd;
          break;
        }
        if (obj.type === 'turn_context' && obj.payload?.cwd && !sessionCwd) {
          sessionCwd = obj.payload.cwd;
        }
      } catch {
        // ignore
      }
    }

    const sameWorkspace = Boolean(sessionCwd) && normalizeLocalWorkspacePath(sessionCwd) === normTarget;
    if (!includeAllWorkspaces && !sameWorkspace) continue;

    let firstPrompt = '';
    let lastPrompt = '';
    let turnCount = 0;

    try {
      raw = readTranscript(file.fullPath);
    } catch {
      continue;
    }
    for (const line of raw.split(/\r?\n/)) {
      const l = line.trim();
      if (!l.startsWith('{')) continue;
      let obj;
      try {
        obj = JSON.parse(l);
      } catch {
        continue;
      }
      if (!sessionCwd && obj.type === 'turn_context' && obj.payload?.cwd) {
        sessionCwd = obj.payload.cwd;
      }
      if (obj.type === 'response_item' && obj.payload?.role === 'user') {
        const txt = extractCodexMessageText(obj.payload, 'user');
        if (txt) {
          turnCount += 1;
          if (!firstPrompt) firstPrompt = txt;
          lastPrompt = txt;
        }
      }
    }

    if (!sessionId || turnCount === 0) continue;
    const finalSame = Boolean(sessionCwd) && normalizeLocalWorkspacePath(sessionCwd) === normTarget;
    if (!includeAllWorkspaces && !finalSame) continue;

    sessions.push({
      sessionId,
      title: summarizeSessionHeading(firstPrompt, `Session ${sessionId.slice(0, 8)}`),
      preview: lastPrompt && lastPrompt !== firstPrompt ? summarizeSessionHeading(lastPrompt, '') : undefined,
      cwd: sessionCwd || undefined,
      updatedAt: Math.round(file.mtimeMs),
      turnCount,
      sameWorkspace: finalSame,
    });
    if (sessions.length >= 60) break;
  }

  return sessions;
}

function listLocalClaudeSessions(normTarget, includeAllWorkspaces) {
  const projectsRoot = path.join(os.homedir(), '.claude', 'projects');
  let projDirs;
  try {
    projDirs = fs.readdirSync(projectsRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return [];
  }

  const candidateFiles = [];
  for (const pd of projDirs) {
    const pdPath = path.join(projectsRoot, pd.name);
    let entries;
    try {
      entries = fs.readdirSync(pdPath, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl') || entry.name.startsWith('agent-')) continue;
      const fullPath = path.join(pdPath, entry.name);
      try {
        const st = fs.statSync(fullPath);
        candidateFiles.push({
          fullPath,
          sessionId: entry.name.slice(0, -6),
          mtimeMs: st.mtimeMs,
        });
      } catch {
        // ignore
      }
    }
  }

  candidateFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const sessions = [];

  for (const file of candidateFiles.slice(0, 220)) {
    let raw;
    try {
      raw = readTranscript(file.fullPath);
    } catch {
      continue;
    }

    let sessionId = file.sessionId;
    let sessionCwd = '';
    let aiTitle = '';
    let firstPrompt = '';
    let lastPrompt = '';
    let turnCount = 0;

    for (const line of raw.split(/\r?\n/)) {
      const l = line.trim();
      if (!l.startsWith('{')) continue;
      let obj;
      try {
        obj = JSON.parse(l);
      } catch {
        continue;
      }
      if (!sessionId && typeof obj.sessionId === 'string') sessionId = obj.sessionId;
      if (!sessionCwd && typeof obj.cwd === 'string' && obj.cwd.trim()) {
        sessionCwd = obj.cwd.trim();
        if (!includeAllWorkspaces && normalizeLocalWorkspacePath(sessionCwd) !== normTarget) {
          sessionCwd = '__MISMATCH__';
          break;
        }
      }
      if (obj.type === 'ai-title' && typeof obj.aiTitle === 'string' && obj.aiTitle.trim()) {
        aiTitle = obj.aiTitle.trim();
      } else if (obj.type === 'user') {
        const txt = extractClaudeUserText(obj);
        if (txt) {
          turnCount += 1;
          if (!firstPrompt) firstPrompt = txt;
          lastPrompt = txt;
        }
      }
    }

    if (sessionCwd === '__MISMATCH__' || !sessionId || (turnCount === 0 && !aiTitle)) continue;
    const sameWorkspace = Boolean(sessionCwd) && normalizeLocalWorkspacePath(sessionCwd) === normTarget;
    if (!includeAllWorkspaces && !sameWorkspace) continue;

    sessions.push({
      sessionId,
      title: aiTitle || summarizeSessionHeading(firstPrompt, `Session ${sessionId.slice(0, 8)}`),
      preview: summarizeSessionHeading(lastPrompt || firstPrompt, ''),
      cwd: sessionCwd || undefined,
      updatedAt: Math.round(file.mtimeMs),
      turnCount: turnCount || undefined,
      sameWorkspace,
    });
    if (sessions.length >= 60) break;
  }

  return sessions;
}

function readAgyTranscriptTurnsLocal(sessionId) {
  const logsDir = path.join(
    os.homedir(),
    '.gemini',
    'antigravity-cli',
    'brain',
    sessionId,
    '.system_generated',
    'logs'
  );
  const compactPath = path.join(logsDir, 'transcript.jsonl');
  if (!fs.existsSync(compactPath)) return [];

  let fullByStep = null;
  const loadFullMap = () => {
    if (fullByStep !== null) return fullByStep;
    fullByStep = new Map();
    const fullPath = path.join(logsDir, 'transcript_full.jsonl');
    try {
      if (fs.existsSync(fullPath)) {
        const lines = readTranscript(fullPath).split(/\r?\n/);
        for (const line of lines) {
          const t = line.trim();
          if (!t.startsWith('{')) continue;
          try {
            const obj = JSON.parse(t);
            if (typeof obj.step_index === 'number') {
              fullByStep.set(obj.step_index, obj);
            }
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // ignore
    }
    return fullByStep;
  };

  const turns = [];
  let currentTurn = null;
  const rawLines = readTranscript(compactPath).split(/\r?\n/);

  for (const line of rawLines) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    let obj;
    try {
      obj = JSON.parse(t);
    } catch {
      continue;
    }

    if (
      (obj.type === 'USER_INPUT' || obj.type === 'PLANNER_RESPONSE') &&
      Array.isArray(obj.truncated_fields) &&
      obj.truncated_fields.includes('content') &&
      typeof obj.step_index === 'number'
    ) {
      const fullObj = loadFullMap().get(obj.step_index);
      if (fullObj && typeof fullObj.content === 'string') {
        obj = fullObj;
      }
    }

    if (obj.type === 'USER_INPUT' && typeof obj.content === 'string') {
      const promptText = unwrapGaziPromptText(obj.content);
      if (!promptText) continue;
      if (currentTurn && (currentTurn.assistantParts.length > 0 || currentTurn.userPrompt)) {
        turns.push({
          userPrompt: currentTurn.userPrompt,
          assistantResponse: currentTurn.assistantParts.join('\n\n').trim(),
          createdAt: currentTurn.createdAt,
        });
      }
      const ts = obj.created_at ? Date.parse(obj.created_at) : NaN;
      currentTurn = {
        userPrompt: promptText,
        assistantParts: [],
        createdAt: Number.isFinite(ts) ? ts : undefined,
      };
    } else if (
      obj.type === 'PLANNER_RESPONSE' &&
      typeof obj.content === 'string' &&
      obj.content.trim()
    ) {
      if (!currentTurn) {
        const ts = obj.created_at ? Date.parse(obj.created_at) : NaN;
        currentTurn = {
          userPrompt: 'Continued conversation',
          assistantParts: [],
          createdAt: Number.isFinite(ts) ? ts : undefined,
        };
      }
      currentTurn.assistantParts.push(obj.content.trim());
    }
  }

  if (currentTurn && currentTurn.userPrompt) {
    turns.push({
      userPrompt: currentTurn.userPrompt,
      assistantResponse: currentTurn.assistantParts.join('\n\n').trim(),
      createdAt: currentTurn.createdAt,
    });
  }

  return turns;
}

function listLocalAgySessions(normTarget, includeAllWorkspaces) {
  const agyRoot = path.join(os.homedir(), '.gemini', 'antigravity-cli');
  const convDir = path.join(agyRoot, 'conversations');
  const summariesDbPath = path.join(agyRoot, 'conversation_summaries.db');
  const sessions = [];
  const seenIds = new Set();

  let DatabaseSync = null;
  try {
    DatabaseSync = require('node:sqlite').DatabaseSync;
  } catch {
    DatabaseSync = null;
  }

  if (DatabaseSync && fs.existsSync(summariesDbPath)) {
    let dbConn = null;
    try {
      dbConn = new DatabaseSync(summariesDbPath, { open: true, readOnly: true });
      const stmt = dbConn.prepare(
        'SELECT conversation_id, title, preview, step_count, last_modified_time, workspace_uris, nesting_depth FROM conversation_summaries ORDER BY last_modified_time DESC LIMIT 200'
      );
      const rows = stmt.all();
      for (const row of rows) {
        const cid = String(row.conversation_id || '').trim();
        if (!isSessionId(cid) || Number(row.nesting_depth || 0) > 0 || Number(row.step_count || 0) <= 0) continue;
        const dbFile = path.join(convDir, `${cid}.db`);
        if (!fs.existsSync(dbFile)) continue;

        let workspacePaths = [];
        try {
          const parsedUris = JSON.parse(String(row.workspace_uris || '[]'));
          if (Array.isArray(parsedUris)) {
            workspacePaths = parsedUris.map(fileUriToLocalPath).filter(Boolean);
          }
        } catch {
          workspacePaths = [];
        }

        const sameWorkspace =
          workspacePaths.length > 0 &&
          workspacePaths.some((wp) => normalizeLocalWorkspacePath(wp) === normTarget);
        if (!includeAllWorkspaces && !sameWorkspace) continue;

        let updatedAt = row.last_modified_time ? Date.parse(String(row.last_modified_time)) : NaN;
        if (!Number.isFinite(updatedAt)) {
          try {
            updatedAt = fs.statSync(dbFile).mtimeMs;
          } catch {
            updatedAt = Date.now();
          }
        }

        const cleanTitle = String(row.title || '').trim();
        const cleanPreview = unwrapGaziPromptText(String(row.preview || ''));
        let transcriptTurns = [];
        try {
          transcriptTurns = readAgyTranscriptTurnsLocal(cid);
        } catch {
          transcriptTurns = [];
        }
        const firstTurnPrompt = transcriptTurns[0]?.userPrompt || '';
        const heading =
          cleanTitle ||
          summarizeSessionHeading(
            firstTurnPrompt || cleanPreview,
            `Conversation ${cid.slice(0, 8)}`
          );

        seenIds.add(cid);
        sessions.push({
          sessionId: cid,
          title: heading,
          preview: summarizeSessionHeading(
            transcriptTurns[transcriptTurns.length - 1]?.userPrompt || cleanPreview,
            ''
          ),
          cwd: workspacePaths[0] || undefined,
          updatedAt: Math.round(updatedAt),
          turnCount: transcriptTurns.length > 0 ? transcriptTurns.length : undefined,
          sameWorkspace,
        });
        if (sessions.length >= 60) break;
      }
    } catch {
      // fallback below
    } finally {
      try {
        dbConn?.close();
      } catch {
        // ignore
      }
    }
  }

  if (sessions.length === 0 && fs.existsSync(convDir)) {
    let entries = [];
    try {
      entries = fs
        .readdirSync(convDir)
        .filter((f) => f.endsWith('.db'))
        .map((f) => {
          const full = path.join(convDir, f);
          return { cid: f.slice(0, -3), full, mtimeMs: fs.statSync(full).mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
        .slice(0, 120);
    } catch {
      entries = [];
    }

    for (const item of entries) {
      if (!isSessionId(item.cid) || seenIds.has(item.cid)) continue;
      let workspacePath = '';
      if (DatabaseSync) {
        let c = null;
        try {
          c = new DatabaseSync(item.full, { open: true, readOnly: true });
          const r = c.prepare("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'").get();
          if (r?.data) {
            const buf = Buffer.from(r.data);
            const idx = buf.indexOf('file:///');
            if (idx > 0) {
              const strLen = buf[idx - 1];
              const candidate = buf.subarray(idx, idx + strLen).toString('utf8');
              if (candidate.startsWith('file:///')) {
                workspacePath = fileUriToLocalPath(candidate);
              }
            }
          }
        } catch {
          // ignore
        } finally {
          try {
            c?.close();
          } catch {
            // ignore
          }
        }
      }

      const sameWorkspace =
        Boolean(workspacePath) && normalizeLocalWorkspacePath(workspacePath) === normTarget;
      if (!includeAllWorkspaces && !sameWorkspace) continue;

      const turns = readAgyTranscriptTurnsLocal(item.cid);
      sessions.push({
        sessionId: item.cid,
        title: summarizeSessionHeading(
          turns[0]?.userPrompt || '',
          `Conversation ${item.cid.slice(0, 8)}`
        ),
        preview: turns.length > 1 ? summarizeSessionHeading(turns[turns.length - 1].userPrompt, '') : undefined,
        cwd: workspacePath || undefined,
        updatedAt: Math.round(item.mtimeMs),
        turnCount: turns.length || undefined,
        sameWorkspace,
      });
      if (sessions.length >= 60) break;
    }
  }

  return sessions;
}

function loadLocalCLISessionTurns(provider, sessionId, cwd) {
  if (provider === 'agy-cli') {
    return { ok: true, error: null, turns: readAgyTranscriptTurnsLocal(sessionId) };
  }
  const isCodex = provider === 'codex-cli';
  const filename = sessionId + '.jsonl';
  const workspace = normalizeLocalWorkspacePath(cwd);
  let file;
  if (isCodex) {
    const root = path.join(os.homedir(), '.codex', 'sessions');
    file = walkCodexJsonlFiles(root).find(f => f.name === filename || f.name.endsWith('-' + filename))?.fullPath;
  } else {
    const root = path.join(os.homedir(), '.claude', 'projects');
    for (const pd of fs.readdirSync(root, { withFileTypes: true })) {
      if (!pd.isDirectory()) continue;
      const candidate = path.join(root, pd.name, filename);
      if (fs.existsSync(candidate) && fs.lstatSync(candidate).isFile()) {
        file = candidate;
        break;
      }
    }
  }
  if (!file) throw new Error('Session transcript is no longer available.');

  const turns = [];
  let current;
  let sessionCwd;
  const flush = () => {
    if (!current) return;
    const { userPrompt, createdAt, parts } = current;
    turns.push({ userPrompt, createdAt, assistantResponse: parts.join('\n\n').trim() });
  };
  for (const line of readTranscript(file).split(/\r?\n/)) {
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if (!obj || typeof obj !== 'object') continue;
    if (isCodex) {
      if (obj.type === 'session_meta') {
        const id = obj.payload?.session_id || obj.payload?.id;
        if (id && id !== sessionId) throw new Error('Session identifier changed.');
        sessionCwd ||= obj.payload?.cwd;
      }
      if (obj.type === 'turn_context') sessionCwd ||= obj.payload?.cwd;
      if (obj.type !== 'response_item' || obj.payload?.type !== 'message') continue;
    } else {
      sessionCwd ||= obj.cwd;
    }
    const userPrompt = isCodex ? extractCodexMessageText(obj.payload, 'user') : extractClaudeUserText(obj);
    if (userPrompt) {
      flush();
      const seconds = obj.payload?.internal_chat_message_metadata_passthrough?.create_time;
      const time = typeof seconds === 'number' ? Math.round(seconds * 1000) : Date.parse(obj.timestamp);
      current = { userPrompt, createdAt: Number.isFinite(time) ? time : undefined, parts: [] };
      continue;
    }
    const answer = isCodex ? extractCodexMessageText(obj.payload, 'assistant') : extractClaudeAssistantText(obj);
    if (!answer) continue;
    current ||= { userPrompt: 'Continued conversation', parts: [] };
    current.parts.push(answer);
  }
  if (!sessionCwd || normalizeLocalWorkspacePath(sessionCwd) !== workspace) {
    throw new Error('Session does not match the selected workspace.');
  }
  flush();
  return { ok: true, error: null, turns };
}

const REMOTE_SESSION_PYTHON_SCRIPT = `
import sys, os, json, re, sqlite3
from urllib.parse import urlparse, unquote

mode = sys.argv[1]
provider = sys.argv[2]
arg3 = sys.argv[3] if len(sys.argv) > 3 else ""
include_all = (sys.argv[4] == "1") if len(sys.argv) > 4 else False
home = os.path.expanduser("~")

def norm_path(p):
    s = (p or "").strip()
    if not s or s == "~":
        s = home
    elif s.startswith("~/"):
        s = os.path.join(home, s[2:].lstrip("/"))
    s = s.rstrip("/") or "/"
    try:
        return os.path.realpath(s).rstrip("/") or "/"
    except Exception:
        return os.path.abspath(s).rstrip("/") or "/"

def uri_to_path(u):
    s = (u or "").strip()
    if not s.startswith("file://"):
        return s
    try:
        return unquote(urlparse(s).path)
    except Exception:
        return unquote(s[7:])

def unwrap_prompt(raw):
    t = re.sub(r"<GAZIGUI_CLIENT_NOTE>[\\s\\S]*?</GAZIGUI_CLIENT_NOTE>", "", (raw or ""), flags=re.I).strip()
    if not t:
        return ""
    m = re.search(r"<USER_REQUEST>\\s*([\\s\\S]*?)\\s*</USER_REQUEST>", t, re.I)
    if m:
        t = m.group(1).strip()
    idx = t.rfind("\\n[Current User Request]\\n")
    if idx != -1:
        t = t[idx + len("\\n[Current User Request]\\n"):].strip()
    elif t.startswith("[Isolated Branch Context") or t.startswith("[Merged Conclusions"):
        m2 = re.search(r"\\[Current User Request\\]\\s*([\\s\\S]*)$", t, re.I)
        t = m2.group(1).strip() if m2 else ""
    if t.startswith("[Attached Context]"):
        aidx = t.rfind("\\n[User Request]\\n")
        if aidx != -1:
            t = t[aidx + len("\\n[User Request]\\n"):].strip()
    return t

def summarize(raw, fb="Untitled session"):
    c = unwrap_prompt(raw)
    line = ""
    for l in c.splitlines():
        if l.strip():
            line = l.strip()
            break
    s = re.sub(r"[\\\`*_#>\\[\\]]", "", line)
    s = re.sub(r"\\s+", " ", s).strip()
    if not s:
        return fb
    return s[:84].rstrip()

def is_synth_codex(t):
    s = (t or "").strip()
    if not s:
        return True
    prefixes = (
        "<environment_context>",
        "<permissions instructions>",
        "<collaboration_mode>",
        "<INSTRUCTIONS>",
        "# AGENTS.md instructions",
        "<turn_aborted>",
        "<subagent_notification>",
    )
    return s.startswith(prefixes)

def codex_msg(payload, role):
    if not isinstance(payload, dict) or payload.get("type") != "message" or payload.get("role") != role:
        return ""
    ttype = "input_text" if role == "user" else "output_text"
    parts = []
    for item in (payload.get("content") or []):
        if isinstance(item, dict) and item.get("type") in (ttype, "text") and isinstance(item.get("text"), str):
            parts.append(item["text"])
    joined = "\\n".join(parts).strip()
    if role == "user":
        if is_synth_codex(joined):
            return ""
        return unwrap_prompt(joined)
    return joined

def claude_user(obj):
    if not isinstance(obj, dict) or obj.get("type") != "user" or obj.get("isSidechain") or obj.get("isMeta"):
        return ""
    msg = obj.get("message") or {}
    content = msg.get("content")
    raw = ""
    if isinstance(content, str):
        raw = content.strip()
    elif isinstance(content, list):
        has_tr = any(isinstance(b, dict) and b.get("type") == "tool_result" for b in content)
        tparts = [b.get("text", "").strip() for b in content if isinstance(b, dict) and b.get("type") == "text" and isinstance(b.get("text"), str)]
        tparts = [x for x in tparts if x]
        if has_tr and not tparts:
            return ""
        raw = "\\n".join(tparts).strip()
    if not raw or raw.startswith(("<command-name>", "<local-command-", "[Request interrupted")):
        return ""
    return unwrap_prompt(raw)

def claude_asst(obj):
    if not isinstance(obj, dict) or obj.get("type") != "assistant" or obj.get("isSidechain"):
        return ""
    msg = obj.get("message") or {}
    content = msg.get("content")
    if isinstance(content, str):
        return content.strip()
    if not isinstance(content, list):
        return ""
    tparts = [b.get("text", "").strip() for b in content if isinstance(b, dict) and b.get("type") == "text" and isinstance(b.get("text"), str)]
    return "\\n\\n".join([x for x in tparts if x]).strip()

def agy_turns(sid):
    ldir = os.path.join(home, ".gemini", "antigravity-cli", "brain", sid, ".system_generated", "logs")
    cpath = os.path.join(ldir, "transcript.jsonl")
    if not os.path.isfile(cpath):
        return []
    full_map = None
    def get_full():
        nonlocal full_map
        if full_map is not None:
            return full_map
        full_map = {}
        fpath = os.path.join(ldir, "transcript_full.jsonl")
        if os.path.isfile(fpath):
            try:
                with open(fpath, "r", encoding="utf-8", errors="replace") as fh:
                    for ln in fh:
                        ln = ln.strip()
                        if ln.startswith("{"):
                            try:
                                o = json.loads(ln)
                                if isinstance(o.get("step_index"), int):
                                    full_map[o["step_index"]] = o
                            except Exception:
                                pass
            except Exception:
                pass
        return full_map

    turns = []
    cur = None
    with open(cpath, "r", encoding="utf-8", errors="replace") as fh:
        for ln in fh:
            ln = ln.strip()
            if not ln.startswith("{"):
                continue
            try:
                o = json.loads(ln)
            except Exception:
                continue
            if o.get("type") in ("USER_INPUT", "PLANNER_RESPONSE") and "content" in (o.get("truncated_fields") or []):
                fo = get_full().get(o.get("step_index"))
                if fo and isinstance(fo.get("content"), str):
                    o = fo
            if o.get("type") == "USER_INPUT" and isinstance(o.get("content"), str):
                pt = unwrap_prompt(o["content"])
                if not pt:
                    continue
                if cur and cur["userPrompt"]:
                    turns.append({"userPrompt": cur["userPrompt"], "assistantResponse": "\\n\\n".join(cur["parts"]).strip()})
                cur = {"userPrompt": pt, "parts": []}
            elif o.get("type") == "PLANNER_RESPONSE" and isinstance(o.get("content"), str) and o["content"].strip():
                if not cur:
                    cur = {"userPrompt": "Continued conversation", "parts": []}
                cur["parts"].append(o["content"].strip())
    if cur and cur["userPrompt"]:
        turns.append({"userPrompt": cur["userPrompt"], "assistantResponse": "\\n\\n".join(cur["parts"]).strip()})
    return turns

if mode == "list":
    target = norm_path(arg3)
    out = []
    if provider == "codex-cli":
        root = os.path.join(home, ".codex", "sessions")
        files = []
        if os.path.isdir(root):
            for dp, _, fns in os.walk(root):
                for fn in fns:
                    if fn.endswith(".jsonl"):
                        fp = os.path.join(dp, fn)
                        try:
                            files.append((os.path.getmtime(fp), fp, fn))
                        except Exception:
                            pass
        files.sort(reverse=True)
        for mtime, fp, fn in files[:200]:
            sid = ""
            m = re.search(r"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\\.jsonl$", fn, re.I)
            if m:
                sid = m.group(1)
            scwd = ""
            first_p = ""
            last_p = ""
            tcnt = 0
            mismatch = False
            try:
                with open(fp, "r", encoding="utf-8", errors="replace") as fh:
                    for idx, ln in enumerate(fh):
                        ln = ln.strip()
                        if not ln.startswith("{"):
                            continue
                        try:
                            o = json.loads(ln)
                        except Exception:
                            continue
                        if o.get("type") == "session_meta" and isinstance(o.get("payload"), dict):
                            p = o["payload"]
                            sid = p.get("session_id") or p.get("id") or sid
                            scwd = p.get("cwd") or scwd
                            if scwd and not include_all and norm_path(scwd) != target:
                                mismatch = True
                                break
                        elif o.get("type") == "turn_context" and isinstance(o.get("payload"), dict) and not scwd:
                            scwd = o["payload"].get("cwd") or ""
                            if scwd and not include_all and norm_path(scwd) != target:
                                mismatch = True
                                break
                        elif o.get("type") == "response_item" and isinstance(o.get("payload"), dict) and o["payload"].get("role") == "user":
                            txt = codex_msg(o["payload"], "user")
                            if txt:
                                tcnt += 1
                                if not first_p:
                                    first_p = txt
                                last_p = txt
            except Exception:
                continue
            if mismatch or not sid or tcnt == 0:
                continue
            same = bool(scwd) and norm_path(scwd) == target
            if not include_all and not same:
                continue
            out.append({
                "sessionId": sid,
                "title": summarize(first_p, "Session " + sid[:8]),
                "preview": summarize(last_p, "") if last_p and last_p != first_p else None,
                "cwd": scwd or None,
                "updatedAt": int(mtime * 1000),
                "turnCount": tcnt,
                "sameWorkspace": same,
            })
            if len(out) >= 60:
                break
    elif provider == "claude-cli":
        proot = os.path.join(home, ".claude", "projects")
        files = []
        if os.path.isdir(proot):
            for pd in os.listdir(proot):
                pdp = os.path.join(proot, pd)
                if not os.path.isdir(pdp):
                    continue
                for fn in os.listdir(pdp):
                    if fn.endswith(".jsonl") and not fn.startswith("agent-"):
                        fp = os.path.join(pdp, fn)
                        try:
                            files.append((os.path.getmtime(fp), fp, fn[:-6]))
                        except Exception:
                            pass
        files.sort(reverse=True)
        for mtime, fp, sid in files[:200]:
            scwd = ""
            ait = ""
            first_p = ""
            last_p = ""
            tcnt = 0
            mismatch = False
            try:
                with open(fp, "r", encoding="utf-8", errors="replace") as fh:
                    for ln in fh:
                        ln = ln.strip()
                        if not ln.startswith("{"):
                            continue
                        try:
                            o = json.loads(ln)
                        except Exception:
                            continue
                        if not scwd and isinstance(o.get("cwd"), str) and o["cwd"].strip():
                            scwd = o["cwd"].strip()
                            if not include_all and norm_path(scwd) != target:
                                mismatch = True
                                break
                        if o.get("type") == "ai-title" and isinstance(o.get("aiTitle"), str) and o["aiTitle"].strip():
                            ait = o["aiTitle"].strip()
                        elif o.get("type") == "user":
                            txt = claude_user(o)
                            if txt:
                                tcnt += 1
                                if not first_p:
                                    first_p = txt
                                last_p = txt
            except Exception:
                continue
            if mismatch or not sid or (tcnt == 0 and not ait):
                continue
            same = bool(scwd) and norm_path(scwd) == target
            if not include_all and not same:
                continue
            out.append({
                "sessionId": sid,
                "title": ait or summarize(first_p, "Session " + sid[:8]),
                "preview": summarize(last_p or first_p, ""),
                "cwd": scwd or None,
                "updatedAt": int(mtime * 1000),
                "turnCount": tcnt or None,
                "sameWorkspace": same,
            })
            if len(out) >= 60:
                break
    elif provider == "agy-cli":
        aroot = os.path.join(home, ".gemini", "antigravity-cli")
        cdir = os.path.join(aroot, "conversations")
        sdb = os.path.join(aroot, "conversation_summaries.db")
        if os.path.isfile(sdb):
            conn = None
            try:
                try:
                    conn = sqlite3.connect(f"file:{sdb}?mode=ro", uri=True)
                except Exception:
                    conn = sqlite3.connect(f"file:{sdb}?immutable=1", uri=True)
                rows = conn.execute("SELECT conversation_id, title, preview, step_count, last_modified_time, workspace_uris, nesting_depth FROM conversation_summaries ORDER BY last_modified_time DESC LIMIT 200").fetchall()
                for cid, title, preview, scnt, lmod, wuris, ndepth in rows:
                    cid = (cid or "").strip()
                    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", cid) or int(ndepth or 0) > 0 or int(scnt or 0) <= 0:
                        continue
                    dbf = os.path.join(cdir, cid + ".db")
                    if not os.path.isfile(dbf):
                        continue
                    wps = []
                    try:
                        wps = [uri_to_path(u) for u in json.loads(wuris or "[]") if u]
                    except Exception:
                        wps = []
                    same = any(norm_path(wp) == target for wp in wps)
                    if not include_all and not same:
                        continue
                    try:
                        mtime_ms = int(os.path.getmtime(dbf) * 1000)
                    except Exception:
                        mtime_ms = 0
                    tlist = agy_turns(cid)
                    fp = tlist[0]["userPrompt"] if tlist else ""
                    lp = tlist[-1]["userPrompt"] if tlist else ""
                    cprev = unwrap_prompt(preview or "")
                    out.append({
                        "sessionId": cid,
                        "title": (title or "").strip() or summarize(fp or cprev, "Conversation " + cid[:8]),
                        "preview": summarize(lp or cprev, ""),
                        "cwd": wps[0] if wps else None,
                        "updatedAt": mtime_ms,
                        "turnCount": len(tlist) if tlist else None,
                        "sameWorkspace": same,
                    })
                    if len(out) >= 60:
                        break
            except Exception:
                pass
            finally:
                if conn:
                    conn.close()
    print(json.dumps({"ok": True, "sessions": out}))

elif mode == "load":
    sid = arg3
    target = norm_path(sys.argv[5])
    turns = []
    if provider == "agy-cli":
        turns = agy_turns(sid)
    else:
        codex = provider == "codex-cli"
        name = sid + ".jsonl"
        tf = None
        if codex:
            root = os.path.join(home, ".codex", "sessions")
            for dp, _, fns in os.walk(root):
                for fn in fns:
                    if fn == name or fn.endswith("-" + name):
                        tf = os.path.join(dp, fn)
                        break
                if tf:
                    break
        else:
            root = os.path.join(home, ".claude", "projects")
            for pd in os.listdir(root):
                cand = os.path.join(root, pd, name)
                if os.path.isfile(cand):
                    tf = cand
                    break
        if not tf or not os.path.isfile(tf) or os.path.commonpath([norm_path(root), norm_path(tf)]) != norm_path(root):
            print(json.dumps({"ok": False, "error": "Session transcript is no longer available."}))
            sys.exit(0)
        def flush(row):
            if row:
                turns.append({"userPrompt": row["userPrompt"], "assistantResponse": "\\n\\n".join(row["parts"]).strip()})
        cur = None
        session_cwd = ""
        with open(tf, "r", encoding="utf-8", errors="replace") as fh:
            for ln in fh:
                try:
                    o = json.loads(ln)
                except Exception:
                    continue
                if not isinstance(o, dict):
                    continue
                if codex:
                    p = o.get("payload")
                    if not isinstance(p, dict):
                        continue
                    if o.get("type") == "session_meta" and (p.get("session_id") or p.get("id") or sid) != sid:
                        print(json.dumps({"ok": False, "error": "Session identifier changed."}))
                        sys.exit(0)
                    if o.get("type") in ("session_meta", "turn_context"):
                        session_cwd = session_cwd or p.get("cwd")
                    if o.get("type") != "response_item":
                        continue
                    prompt = codex_msg(p, "user")
                    answer = codex_msg(p, "assistant")
                else:
                    session_cwd = session_cwd or o.get("cwd")
                    prompt = claude_user(o)
                    answer = claude_asst(o)
                if prompt:
                    flush(cur)
                    cur = {"userPrompt": prompt, "parts": []}
                elif answer:
                    cur = cur or {"userPrompt": "Continued conversation", "parts": []}
                    cur["parts"].append(answer)
        if not session_cwd or norm_path(session_cwd) != target:
            print(json.dumps({"ok": False, "error": "Session does not match the selected workspace."}))
            sys.exit(0)
        flush(cur)
    print(json.dumps({"ok": True, "turns": turns}))
`;

async function queryRemotePython(sshHost, script, args, label) {
  try {
    const host = validateSshHost(sshHost);
    const pyCmd = REMOTE_PATH_PREFIX + 'exec python3 -I -c ' +
      [script, ...args].map(shellQuote).join(' ');
    const res = await execQuick(
      'ssh',
      ['-n', '-o', 'BatchMode=yes', '-o', 'LogLevel=ERROR', '-o', 'ConnectTimeout=10',
        '--', host, 'bash -lc ' + shellQuote(pyCmd)],
      15000, 16 * 1024 * 1024
    );
    if (!res.ok) {
      return { ok: false, error: sanitizeCliStderr(res.stderr).slice(0, 240) || 'SSH query failed.' };
    }
    const value = JSON.parse(res.stdout.trim().split(/\r?\n/).at(-1));
    if (typeof value?.ok !== 'boolean') throw new Error('Invalid response');
    return value;
  } catch {
    return { ok: false, error: 'Unable to read remote ' + label + ' response.' };
  }
}

function runRemoteSessionPython(host, mode, provider, arg, includeAll = false, cwd = '~') {
  return queryRemotePython(host, REMOTE_SESSION_PYTHON_SCRIPT,
    [mode, provider, arg, includeAll ? '1' : '0', cwd], 'session');
}

async function listCLISessions(opts = {}) {
  if (!validProvider(opts.provider) || (opts.cwd != null && !workspacePath(opts.cwd))) {
    return { ok: false, error: 'Invalid session workspace or provider.', sessions: [] };
  }
  const result = await readSessionIndex(opts);
  result.sessions = result.sessions.filter(s => s && isSessionId(s.sessionId));
  for (const session of result.sessions) {
    if (session.sameWorkspace === true) rememberSession(opts, session.sessionId);
  }
  return result;
}

async function readSessionIndex({ provider, cwd, sshHost, includeAllWorkspaces = false }) {
  if (sshHost != null) {
    const remoteRes = await runRemoteSessionPython(
      sshHost,
      'list',
      provider,
      cwd || '~',
      Boolean(includeAllWorkspaces)
    );
    return {
      ok: Boolean(remoteRes.ok),
      error: remoteRes.error || null,
      sessions: Array.isArray(remoteRes.sessions) ? remoteRes.sessions : [],
    };
  }

  try {
    const normTarget = normalizeLocalWorkspacePath(cwd || os.homedir());
    let sessions = [];
    if (provider === 'codex-cli') {
      sessions = listLocalCodexSessions(normTarget, Boolean(includeAllWorkspaces));
    } else if (provider === 'claude-cli') {
      sessions = listLocalClaudeSessions(normTarget, Boolean(includeAllWorkspaces));
    } else if (provider === 'agy-cli') {
      sessions = listLocalAgySessions(normTarget, Boolean(includeAllWorkspaces));
    } else {
      return { ok: false, error: `Unsupported CLI provider: ${provider}`, sessions: [] };
    }
    sessions.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return { ok: true, error: null, sessions };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      sessions: [],
    };
  }
}

async function loadCLISessionTurns({ provider, sessionId, sshHost, cwd } = {}) {
  try {
    await requireSession({ provider, sessionId, sshHost, cwd }, sessionId);
  } catch (err) {
    return { ok: false, error: err.message, turns: [] };
  }
  if (sshHost != null) {
    const remoteRes = await runRemoteSessionPython(sshHost, 'load', provider, sessionId, false, cwd);
    return {
      ok: Boolean(remoteRes.ok),
      error: remoteRes.error || null,
      turns: Array.isArray(remoteRes.turns) ? remoteRes.turns : [],
    };
  }
  try {
    return loadLocalCLISessionTurns(provider, sessionId, cwd);
  } catch (err) {
    return { ok: false, error: err.message, turns: [] };
  }
}

const REMOTE_EXPLORER_PYTHON_SCRIPT = `
import sys, os, json, stat, base64
from urllib.parse import urlparse, unquote

mode = sys.argv[1]
target_raw = sys.argv[2] if len(sys.argv) > 2 else "~"
root_raw = sys.argv[3] if len(sys.argv) > 3 else "~"
home = os.path.expanduser("~")

IMAGE_MIME_BY_EXT = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".bmp": "image/bmp",
    ".ico": "image/x-icon",
    ".svg": "image/svg+xml",
}
MAX_IMAGE_BYTES = 15 * 1024 * 1024

def expand_root(p):
    s = p or ""
    if not s or s == "~":
        return home
    if s.startswith("~/"):
        return os.path.abspath(os.path.join(home, s[2:].lstrip("/")))
    return os.path.abspath(s)

def normalize_target_path(raw_p, base_dir):
    s = (raw_p or "").strip()
    if s.lower().startswith("file://"):
        parsed = urlparse(s)
        if parsed.scheme.lower() != "file" or (parsed.netloc and parsed.netloc.lower() != "localhost") or parsed.query or parsed.fragment:
            return None
        s = unquote(parsed.path or "")
    if not s or s == "~":
        return home
    if s.startswith("~/"):
        return os.path.abspath(os.path.join(home, s[2:].lstrip("/")))
    if os.path.isabs(s):
        return os.path.abspath(s)
    return os.path.abspath(os.path.join(base_dir, s))

raw_root_abs = expand_root(root_raw)
root = os.path.realpath(raw_root_abs)
raw_target_abs = normalize_target_path(target_raw, root)
if not raw_target_abs:
    print(json.dumps({"ok": False, "error": "Invalid file path.", "content": "", "truncated": False, "isBinary": False, "size": 0}))
    sys.exit(0)
resolved = os.path.realpath(raw_target_abs)
if not os.path.isdir(root) or os.path.commonpath([root, resolved]) != root:
    print(json.dumps({"ok": False, "error": "Path is outside the selected workspace.", "content": "", "truncated": False, "isBinary": False, "size": 0}))
    sys.exit(0)

if mode == "list":
    if not os.path.exists(resolved):
        print(json.dumps({"ok": False, "error": f"Directory not found: {resolved}", "resolvedPath": resolved, "entries": []}))
        sys.exit(0)
    if not os.path.isdir(resolved):
        print(json.dumps({"ok": False, "error": f"Not a directory: {resolved}", "resolvedPath": resolved, "entries": []}))
        sys.exit(0)
    items = []
    try:
        with os.scandir(resolved) as it:
            for entry in it:
                name = entry.name
                if name == ".DS_Store" or entry.is_symlink():
                    continue
                full_p = os.path.join(resolved, name)
                try:
                    is_dir = entry.is_dir(follow_symlinks=False)
                except Exception:
                    is_dir = False
                item = {"name": name, "path": full_p, "kind": "dir" if is_dir else "file"}
                if not is_dir:
                    try:
                        item["size"] = entry.stat(follow_symlinks=False).st_size
                    except Exception:
                        pass
                items.append(item)
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e), "resolvedPath": resolved, "entries": []}))
        sys.exit(0)
    items.sort(key=lambda x: (0 if x["kind"] == "dir" else 1, x["name"].lower()))
    print(json.dumps({"ok": True, "error": None, "resolvedPath": resolved, "entries": items[:500]}))
elif mode == "read":
    def has_symlink_under_root(target_abs, real_root, raw_root):
        if os.path.islink(target_abs):
            return True
        for base in (real_root, raw_root):
            try:
                if os.path.commonpath([base, target_abs]) == base:
                    rel_parts = os.path.relpath(target_abs, base).split(os.sep)
                    cur = base
                    for part in rel_parts:
                        if not part or part == ".":
                            continue
                        cur = os.path.join(cur, part)
                        if os.path.islink(cur):
                            return True
            except Exception:
                pass
        return False

    if has_symlink_under_root(raw_target_abs, root, raw_root_abs):
        print(json.dumps({"ok": False, "error": "Symbolic links cannot be previewed.", "content": "", "truncated": False, "isBinary": False, "size": 0}))
        sys.exit(0)
    if not os.path.isfile(resolved):
        print(json.dumps({"ok": False, "error": "File not found.", "content": "", "truncated": False, "isBinary": False, "size": 0}))
        sys.exit(0)
    try:
        ext = os.path.splitext(resolved)[1].lower()
        img_mime = IMAGE_MIME_BY_EXT.get(ext)
        max_b = 65536
        fd = os.open(resolved, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as fh:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode):
                raise ValueError("Not a regular file.")
            sz = st.st_size
            if img_mime:
                if sz > MAX_IMAGE_BYTES:
                    print(json.dumps({"ok": False, "error": "Image exceeds the 15 MB preview limit.", "content": "", "truncated": False, "isBinary": True, "size": sz}))
                    sys.exit(0)
                full_buf = fh.read(MAX_IMAGE_BYTES + 1)
                if len(full_buf) > MAX_IMAGE_BYTES:
                    print(json.dumps({"ok": False, "error": "Image exceeds the 15 MB preview limit.", "content": "", "truncated": False, "isBinary": True, "size": sz}))
                    sys.exit(0)
                b64 = base64.b64encode(full_buf).decode("ascii")
                data_url = f"data:{img_mime};base64,{b64}"
                is_svg = ext == ".svg"
                txt = full_buf[:max_b].decode("utf-8", errors="replace") if is_svg else ""
                print(json.dumps({
                    "ok": True,
                    "error": None,
                    "content": txt,
                    "truncated": is_svg and len(full_buf) > max_b,
                    "isBinary": not is_svg,
                    "size": sz,
                    "imageDataUrl": data_url,
                    "imageMimeType": img_mime,
                    "resolvedPath": resolved,
                }))
                sys.exit(0)
            buf = fh.read(max_b + 1)
        trunc = len(buf) > max_b
        if trunc:
            buf = buf[:max_b]
        is_bin = b"\\x00" in buf[:4096]
        if is_bin:
            print(json.dumps({"ok": True, "error": None, "content": "", "truncated": False, "isBinary": True, "size": sz, "resolvedPath": resolved}))
        else:
            txt = buf.decode("utf-8", errors="replace")
            print(json.dumps({"ok": True, "error": None, "content": txt, "truncated": trunc, "isBinary": False, "size": sz, "resolvedPath": resolved}))
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e), "content": "", "truncated": False, "isBinary": False, "size": 0}))
`;

function runRemoteExplorerPython(host, mode, target, root) {
  return queryRemotePython(host, REMOTE_EXPLORER_PYTHON_SCRIPT, [mode, target, root], 'explorer');
}

function workspacePath(value) {
  return typeof value === 'string' && value.trim() === value && !/[\x00-\x1f]/.test(value) &&
    (value === '~' || value.startsWith('~/') || path.isAbsolute(value));
}

function resolveWorkspaceEntry(rootPath, target) {
  const expand = p => p === '~' ? os.homedir() :
    p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p;
  const root = fs.realpathSync(expand(rootPath));
  const file = fs.realpathSync(expand(target));
  const rel = path.relative(root, file);
  if (!fs.statSync(root).isDirectory() || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
    throw new Error('Path is outside the selected workspace.');
  }
  return file;
}

async function listWorkspaceEntries({ dirPath, sshHost, rootPath } = {}) {
  if (!workspacePath(dirPath) || !workspacePath(rootPath)) {
    return { ok: false, error: 'Select a workspace directory.', entries: [], resolvedPath: '' };
  }
  if (sshHost != null) {
    const remoteRes = await runRemoteExplorerPython(
      sshHost,
      'list',
      dirPath,
      rootPath
    );
    return {
      ok: Boolean(remoteRes.ok),
      error: remoteRes.error || null,
      resolvedPath: remoteRes.resolvedPath || String(dirPath || '~'),
      entries: Array.isArray(remoteRes.entries) ? remoteRes.entries : [],
    };
  }

  let resolvedPath = '';
  try {
    resolvedPath = resolveWorkspaceEntry(rootPath, dirPath);
    const rootStat = fs.statSync(resolvedPath);
    if (!rootStat.isDirectory()) {
      return {
        ok: false,
        error: `Not a directory: ${resolvedPath}`,
        resolvedPath,
        entries: [],
      };
    }

    const dirents = fs.readdirSync(resolvedPath, { withFileTypes: true });
    const items = [];
    for (const d of dirents) {
      if (d.name === '.DS_Store') continue;
      const fullPath = path.join(resolvedPath, d.name);
      if (d.isSymbolicLink() || (!d.isFile() && !d.isDirectory())) continue;
      const isDir = d.isDirectory();
      let size;
      if (!isDir) {
        try {
          size = fs.statSync(fullPath).size;
        } catch {
          // ignore
        }
      }
      items.push({
        name: d.name,
        path: fullPath,
        kind: isDir ? 'dir' : 'file',
        ...(typeof size === 'number' ? { size } : {}),
      });
    }

    items.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    });

    return {
      ok: true,
      error: null,
      resolvedPath,
      entries: items.slice(0, 500),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      resolvedPath,
      entries: [],
    };
  }
}

const IMAGE_MIME_BY_EXT = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
});
const MAX_WORKSPACE_IMAGE_PREVIEW_BYTES = 15 * 1024 * 1024;

function normalizePreviewTargetPath(rootPath, rawFilePath) {
  if (typeof rawFilePath !== 'string') return null;
  const trimmed = rawFilePath.trim();
  if (!trimmed || trimmed.length > 4096 || /[\x00-\x1f\x7f]/.test(trimmed)) return null;

  const expand = (p) =>
    p === '~' ? os.homedir() : p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p;

  if (/^file:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (
        parsed.protocol !== 'file:' ||
        parsed.username ||
        parsed.password ||
        parsed.search ||
        parsed.hash ||
        (parsed.hostname && parsed.hostname.toLowerCase() !== 'localhost')
      ) {
        return null;
      }
      return decodeURIComponent(parsed.pathname);
    } catch {
      return null;
    }
  }

  if (trimmed === '~' || trimmed.startsWith('~/') || path.isAbsolute(trimmed)) {
    return expand(trimmed);
  }

  return path.resolve(expand(rootPath), trimmed);
}

function assertNoSymlinkUnderRoot(realRoot, rawExpandedRoot, candidatePath) {
  if (fs.lstatSync(candidatePath).isSymbolicLink()) {
    throw new Error('Symbolic links cannot be previewed.');
  }
  for (const base of [realRoot, rawExpandedRoot]) {
    if (!base) continue;
    const rel = path.relative(base, candidatePath);
    if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
      continue;
    }
    const parts = rel.split(path.sep);
    let cur = base;
    for (const part of parts) {
      if (!part || part === '.') continue;
      cur = path.join(cur, part);
      if (fs.lstatSync(cur).isSymbolicLink()) {
        throw new Error('Symbolic links cannot be previewed.');
      }
    }
  }
}

async function readWorkspaceFilePreview({ filePath, sshHost, rootPath } = {}) {
  const validCandidate =
    typeof filePath === 'string' &&
    filePath.trim() === filePath &&
    filePath.length > 0 &&
    filePath.length <= 4096 &&
    !/[\x00-\x1f\x7f]/.test(filePath);
  if (!validCandidate || !workspacePath(rootPath)) {
    return { ok: false, error: 'Select a workspace file.', content: '', truncated: false, isBinary: false, size: 0 };
  }
  if (sshHost != null) {
    const remoteRes = await runRemoteExplorerPython(sshHost, 'read', filePath, rootPath);
    return {
      ok: Boolean(remoteRes.ok),
      error: remoteRes.error || null,
      content: typeof remoteRes.content === 'string' ? remoteRes.content : '',
      truncated: Boolean(remoteRes.truncated),
      isBinary: Boolean(remoteRes.isBinary),
      size: typeof remoteRes.size === 'number' ? remoteRes.size : 0,
      ...(typeof remoteRes.imageDataUrl === 'string' ? { imageDataUrl: remoteRes.imageDataUrl } : {}),
      ...(typeof remoteRes.imageMimeType === 'string' ? { imageMimeType: remoteRes.imageMimeType } : {}),
      ...(typeof remoteRes.resolvedPath === 'string' ? { resolvedPath: remoteRes.resolvedPath } : {}),
    };
  }

  let fd = null;
  try {
    const expand = p => p === '~' ? os.homedir() :
      p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p;
    const rawExpandedRoot = expand(rootPath);
    const realRoot = fs.realpathSync(rawExpandedRoot);
    const candidatePath = normalizePreviewTargetPath(realRoot, filePath);
    if (!candidatePath) {
      throw new Error('Invalid file path.');
    }
    assertNoSymlinkUnderRoot(realRoot, rawExpandedRoot, candidatePath);
    const resolved = resolveWorkspaceEntry(realRoot, candidatePath);
    fd = fs.openSync(resolved, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const st = fs.fstatSync(fd);
    if (!st.isFile()) {
      return {
        ok: false,
        error: 'Not a regular file.',
        content: '',
        truncated: false,
        isBinary: false,
        size: 0,
      };
    }

    const ext = path.extname(resolved).toLowerCase();
    const imageMime = IMAGE_MIME_BY_EXT[ext];
    if (imageMime) {
      if (st.size > MAX_WORKSPACE_IMAGE_PREVIEW_BYTES) {
        return {
          ok: false,
          error: 'Image exceeds the 15 MB preview limit.',
          content: '',
          truncated: false,
          isBinary: true,
          size: st.size,
        };
      }
      const imgBuf = Buffer.alloc(st.size);
      let offset = 0;
      while (offset < st.size) {
        const chunk = fs.readSync(fd, imgBuf, offset, st.size - offset, offset);
        if (chunk <= 0) break;
        offset += chunk;
      }
      const finalImgSlice = imgBuf.subarray(0, offset);
      const imageDataUrl = `data:${imageMime};base64,${finalImgSlice.toString('base64')}`;
      const isSvg = ext === '.svg';
      const maxTextBytes = 65536;
      return {
        ok: true,
        error: null,
        content: isSvg ? finalImgSlice.subarray(0, maxTextBytes).toString('utf8') : '',
        truncated: isSvg && offset > maxTextBytes,
        isBinary: !isSvg,
        size: st.size,
        imageDataUrl,
        imageMimeType: imageMime,
        resolvedPath: resolved,
      };
    }

    const maxBytes = 65536;
    const readLen = Math.min(st.size, maxBytes);
    const buf = Buffer.alloc(readLen);
    const bytesRead = fs.readSync(fd, buf, 0, readLen, 0);
    const slice = buf.subarray(0, bytesRead);
    const checkLen = Math.min(slice.length, 4096);
    let isBinary = false;
    for (let i = 0; i < checkLen; i++) {
      if (slice[i] === 0) {
        isBinary = true;
        break;
      }
    }
    if (isBinary) {
      return {
        ok: true,
        error: null,
        content: '',
        truncated: false,
        isBinary: true,
        size: st.size,
        resolvedPath: resolved,
      };
    }
    return {
      ok: true,
      error: null,
      content: slice.toString('utf8'),
      truncated: st.size > maxBytes,
      isBinary: false,
      size: st.size,
      resolvedPath: resolved,
    };
  } catch (err) {
    return {
      ok: false,
      error: redactSensitiveText(err),
      content: '',
      truncated: false,
      isBinary: false,
      size: 0,
    };
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

const REMOTE_AGENT_IMAGE_PYTHON_SCRIPT = `
import sys, os, json, stat, base64, tempfile
from urllib.parse import urlparse, unquote

target_raw = sys.argv[1] if len(sys.argv) > 1 else ""
root_raw = sys.argv[2] if len(sys.argv) > 2 else "~"
home = os.path.expanduser("~")
real_home = os.path.realpath(home)

IMAGE_MIME_BY_EXT = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".bmp": "image/bmp",
    ".ico": "image/x-icon",
    ".svg": "image/svg+xml",
}
MAX_IMAGE_BYTES = 15 * 1024 * 1024
BLOCKED_SEGMENTS = {".ssh", ".aws", ".gnupg", ".kube", ".docker"}
BLOCKED_PREFIXES = ("/etc/", "/private/etc/", "/proc/", "/sys/", "/dev/", "/System/")

def fail(msg):
    print(json.dumps({"ok": False, "error": msg, "content": "", "truncated": False, "isBinary": True, "size": 0}))
    sys.exit(0)

def expand_p(p):
    s = (p or "").strip()
    if not s or s == "~":
        return home
    if s.startswith("~/"):
        return os.path.abspath(os.path.join(home, s[2:].lstrip("/")))
    return os.path.abspath(s)

base_dir = expand_p(root_raw)
if not os.path.isdir(base_dir):
    base_dir = home
real_base = os.path.realpath(base_dir)

s = (target_raw or "").strip()
if not s or len(s) > 4096:
    fail("Invalid image path.")
if s.lower().startswith("file://"):
    parsed = urlparse(s)
    if parsed.scheme.lower() != "file" or (parsed.netloc and parsed.netloc.lower() != "localhost") or parsed.query:
        fail("Invalid file URL.")
    s = unquote(parsed.path or "")

if s == "~" or s.startswith("~/"):
    cand = expand_p(s)
elif os.path.isabs(s):
    cand = os.path.abspath(s)
else:
    cand = os.path.abspath(os.path.join(real_base, s))
    if not os.path.exists(cand) and base_dir != real_base:
        alt = os.path.abspath(os.path.join(base_dir, s))
        if os.path.exists(alt):
            cand = alt

if not os.path.lexists(cand):
    fail(f"Image file not found: {cand}")
if os.path.islink(cand):
    fail("Symbolic links cannot be previewed.")

resolved = os.path.realpath(cand)
for p_check in (cand, resolved):
    if p_check.startswith(BLOCKED_PREFIXES):
        fail("Image path is in a restricted system directory.")
    for seg in p_check.split(os.sep):
        if seg in BLOCKED_SEGMENTS:
            fail("Image path is in a restricted credential directory.")

allowed_roots = [
    real_home,
    home,
    real_base,
    os.path.dirname(real_base),
    "/tmp",
    "/private/tmp",
    "/var/tmp",
    os.path.realpath(tempfile.gettempdir()),
]
is_allowed = False
for ar in allowed_roots:
    if not ar or ar == os.sep:
        continue
    try:
        if os.path.commonpath([ar, resolved]) == ar:
            is_allowed = True
            break
    except Exception:
        pass

if not is_allowed:
    fail("Image path is outside allowed workspace and user directories.")

ext = os.path.splitext(resolved)[1].lower()
mime = IMAGE_MIME_BY_EXT.get(ext)
if not mime:
    fail("Unsupported image file extension.")

def valid_magic(buf, extension):
    if extension == ".png":
        return len(buf) >= 8 and buf[:8] == b"\\x89PNG\\r\\n\\x1a\\n"
    if extension in (".jpg", ".jpeg"):
        return len(buf) >= 3 and buf[:3] == b"\\xff\\xd8\\xff"
    if extension == ".gif":
        return len(buf) >= 6 and buf[:6] in (b"GIF87a", b"GIF89a")
    if extension == ".webp":
        return len(buf) >= 12 and buf[:4] == b"RIFF" and buf[8:12] == b"WEBP"
    if extension == ".bmp":
        return len(buf) >= 2 and buf[:2] == b"BM"
    if extension == ".ico":
        return len(buf) >= 4 and buf[:4] == b"\\x00\\x00\\x01\\x00"
    if extension == ".svg":
        if b"\\x00" in buf[:4096]:
            return False
        head_txt = buf[:8192].decode("utf-8", errors="ignore").lower()
        return "<svg" in head_txt
    return False

try:
    fd = os.open(resolved, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as fh:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            fail("Not a regular file.")
        sz = st.st_size
        if sz <= 0:
            fail("Image file is empty.")
        if sz > MAX_IMAGE_BYTES:
            fail("Image exceeds the 15 MB preview limit.")
        data = fh.read(MAX_IMAGE_BYTES + 1)
    if len(data) > MAX_IMAGE_BYTES:
        fail("Image exceeds the 15 MB preview limit.")
    if not valid_magic(data, ext):
        fail("File header does not match a valid image format.")
    b64 = base64.b64encode(data).decode("ascii")
    print(json.dumps({
        "ok": True,
        "error": None,
        "content": "",
        "truncated": False,
        "isBinary": ext != ".svg",
        "size": sz,
        "imageDataUrl": f"data:{mime};base64,{b64}",
        "imageMimeType": mime,
        "resolvedPath": resolved,
    }))
except Exception as e:
    fail(str(e))
`;

function verifyImageMagicBytes(buf, ext) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return false;
  if (ext === '.png') {
    return (
      buf.length >= 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a
    );
  }
  if (ext === '.jpg' || ext === '.jpeg') {
    return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (ext === '.gif') {
    const hdr = buf.subarray(0, 6).toString('ascii');
    return hdr === 'GIF87a' || hdr === 'GIF89a';
  }
  if (ext === '.webp') {
    return (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  if (ext === '.bmp') {
    return buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d;
  }
  if (ext === '.ico') {
    return buf.length >= 4 && buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && buf[3] === 0x00;
  }
  if (ext === '.svg') {
    const checkLen = Math.min(buf.length, 4096);
    for (let i = 0; i < checkLen; i++) {
      if (buf[i] === 0) return false;
    }
    const headTxt = buf.subarray(0, Math.min(buf.length, 8192)).toString('utf8').toLowerCase();
    return headTxt.includes('<svg');
  }
  return false;
}

const BLOCKED_IMAGE_SEGMENTS = new Set(['.ssh', '.aws', '.gnupg', '.kube', '.docker']);
const BLOCKED_IMAGE_PREFIXES = ['/etc/', '/private/etc/', '/proc/', '/sys/', '/dev/', '/System/'];

function isUnderDirectory(dir, target) {
  if (!dir || dir === path.sep) return false;
  const rel = path.relative(dir, target);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

async function readAgentImagePreview({ filePath, sshHost, rootPath } = {}) {
  const fail = (error) => ({
    ok: false,
    error,
    content: '',
    truncated: false,
    isBinary: true,
    size: 0,
  });

  if (
    typeof filePath !== 'string' ||
    !filePath.trim() ||
    filePath.length > 4096 ||
    /[\x00-\x1f\x7f]/.test(filePath)
  ) {
    return fail('Invalid image path.');
  }

  const safeRoot =
    typeof rootPath === 'string' && workspacePath(rootPath.trim()) ? rootPath.trim() : '~';

  if (sshHost != null) {
    const remoteRes = await queryRemotePython(
      sshHost,
      REMOTE_AGENT_IMAGE_PYTHON_SCRIPT,
      [filePath.trim(), safeRoot],
      'agent-image'
    );
    return {
      ok: Boolean(remoteRes.ok),
      error: remoteRes.error || null,
      content: '',
      truncated: false,
      isBinary: Boolean(remoteRes.isBinary ?? true),
      size: typeof remoteRes.size === 'number' ? remoteRes.size : 0,
      ...(typeof remoteRes.imageDataUrl === 'string' ? { imageDataUrl: remoteRes.imageDataUrl } : {}),
      ...(typeof remoteRes.imageMimeType === 'string' ? { imageMimeType: remoteRes.imageMimeType } : {}),
      ...(typeof remoteRes.resolvedPath === 'string' ? { resolvedPath: remoteRes.resolvedPath } : {}),
    };
  }

  let fd = null;
  try {
    const home = os.homedir();
    const realHome = fs.existsSync(home) ? fs.realpathSync(home) : home;
    const expand = (p) =>
      p === '~' ? home : p.startsWith('~/') ? path.join(home, p.slice(2)) : p;

    let baseDir = expand(safeRoot);
    if (!fs.existsSync(baseDir) || !fs.statSync(baseDir).isDirectory()) {
      baseDir = home;
    }
    const realBase = fs.existsSync(baseDir) ? fs.realpathSync(baseDir) : baseDir;

    const candidatePath = normalizePreviewTargetPath(realBase, filePath.trim());
    if (!candidatePath) {
      return fail('Invalid image file path.');
    }

    let existingCandidate = candidatePath;
    if (!fs.existsSync(existingCandidate) && baseDir !== realBase) {
      const alt = normalizePreviewTargetPath(baseDir, filePath.trim());
      if (alt && fs.existsSync(alt)) existingCandidate = alt;
    }

    let lstat;
    try {
      lstat = fs.lstatSync(existingCandidate);
    } catch {
      return fail(`Image file not found: ${existingCandidate}`);
    }
    if (lstat.isSymbolicLink()) {
      return fail('Symbolic links cannot be previewed.');
    }

    const resolved = fs.realpathSync(existingCandidate);
    for (const checkPath of [existingCandidate, resolved]) {
      if (BLOCKED_IMAGE_PREFIXES.some((pfx) => checkPath.startsWith(pfx))) {
        return fail('Image path is in a restricted system directory.');
      }
      for (const seg of checkPath.split(path.sep)) {
        if (BLOCKED_IMAGE_SEGMENTS.has(seg)) {
          return fail('Image path is in a restricted credential directory.');
        }
      }
    }

    const realTmp = fs.existsSync(os.tmpdir()) ? fs.realpathSync(os.tmpdir()) : os.tmpdir();
    const allowedRoots = [
      realBase,
      path.dirname(realBase),
      realHome,
      home,
      realTmp,
      os.tmpdir(),
      '/tmp',
      '/private/tmp',
      '/var/tmp',
    ];
    if (!allowedRoots.some((ar) => isUnderDirectory(ar, resolved))) {
      return fail('Image path is outside allowed workspace and user directories.');
    }

    const ext = path.extname(resolved).toLowerCase();
    const imageMime = IMAGE_MIME_BY_EXT[ext];
    if (!imageMime) {
      return fail('Unsupported image file extension.');
    }

    fd = fs.openSync(resolved, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const st = fs.fstatSync(fd);
    if (!st.isFile()) {
      return fail('Not a regular file.');
    }
    if (st.size <= 0) {
      return fail('Image file is empty.');
    }
    if (st.size > MAX_WORKSPACE_IMAGE_PREVIEW_BYTES) {
      return fail('Image exceeds the 15 MB preview limit.');
    }

    const imgBuf = Buffer.alloc(st.size);
    let offset = 0;
    while (offset < st.size) {
      const chunk = fs.readSync(fd, imgBuf, offset, st.size - offset, offset);
      if (chunk <= 0) break;
      offset += chunk;
    }
    const finalImgSlice = imgBuf.subarray(0, offset);
    if (!verifyImageMagicBytes(finalImgSlice, ext)) {
      return fail('File header does not match a valid image format.');
    }

    return {
      ok: true,
      error: null,
      content: '',
      truncated: false,
      isBinary: ext !== '.svg',
      size: st.size,
      imageDataUrl: `data:${imageMime};base64,${finalImgSlice.toString('base64')}`,
      imageMimeType: imageMime,
      resolvedPath: resolved,
    };
  } catch (err) {
    return fail(redactSensitiveText(err));
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function cleanGeneratedCliTitle(rawOutput) {
  let text = stripAnsi(String(rawOutput || ''))
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim();
  if (text.toLowerCase().includes('<think>')) {
    text = text.replace(/<think>[\s\S]*/gi, '').trim();
  }
  const firstLine =
    text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0) || '';
  const cleaned = firstLine
    .replace(/^(?:title|summary|topic|제목|요약)\s*[:：\-–—]\s*/i, '')
    .replace(/^["'`“”‘’*#\-•\s]+/, '')
    .replace(/["'`“”‘’*.?!:;]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || cleaned.length < 2) return null;
  return cleaned.length > 34 ? cleaned.slice(0, 34).trimEnd() : cleaned;
}

function readLocalAgySummaryDbTitle(sessionId) {
  if (!isSessionId(sessionId)) return null;
  let DatabaseSync = null;
  try {
    DatabaseSync = require('node:sqlite').DatabaseSync;
  } catch {
    return null;
  }
  const summariesDbPath = path.join(
    os.homedir(),
    '.gemini',
    'antigravity-cli',
    'conversation_summaries.db'
  );
  if (!fs.existsSync(summariesDbPath)) return null;
  let dbConn = null;
  try {
    dbConn = new DatabaseSync(summariesDbPath, { open: true, readOnly: true });
    const row = dbConn
      .prepare('SELECT title FROM conversation_summaries WHERE conversation_id = ? LIMIT 1')
      .get(sessionId);
    const rawTitle = typeof row?.title === 'string' ? row.title.trim() : '';
    return cleanGeneratedCliTitle(rawTitle);
  } catch {
    return null;
  } finally {
    try {
      dbConn?.close();
    } catch {
      // ignore
    }
  }
}

async function summarizeCLITitle(opts) {
  const provider = opts?.provider;
  if (!validProvider(provider)) return null;
  const userPrompt = String(opts?.userPrompt || '').trim().slice(0, 600);
  if (!userPrompt) return null;
  const assistantSnippet = String(opts?.assistantSnippet || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 320);

  let host = null;
  if (opts?.sshHost != null && String(opts.sshHost).trim()) {
    try {
      host = validateSshHost(opts.sshHost);
    } catch {
      return null;
    }
  }

  // Fast path for local Antigravity CLI: check conversation_summaries.db first
  if (provider === 'agy-cli' && !host && isSessionId(opts?.sessionId)) {
    await new Promise((r) => setTimeout(r, 700));
    const dbTitle = readLocalAgySummaryDbTitle(opts.sessionId);
    if (
      dbTitle &&
      (userPrompt.length <= 16 || dbTitle.toLowerCase() !== userPrompt.toLowerCase())
    ) {
      return dbTitle;
    }
  }

  const titleInstruction = [
    'Summarize the topic of this conversation into a short noun-phrase chat title (2 to 5 words, max 26 characters).',
    '- Do NOT copy or repeat the user question verbatim; distill the topic.',
    '- Use the same language as the user question (Korean if Korean, English if English).',
    '- Output ONLY the plain title with no quotes, no markdown, and no trailing punctuation.',
    '',
    `User question: ${userPrompt}`,
    ...(assistantSnippet ? [`Assistant answer snippet: ${assistantSnippet}`] : []),
  ].join('\n');

  let parts;
  if (provider === 'codex-cli') {
    parts = ['codex', 'exec', '--json', '--ephemeral', '--skip-git-repo-check', '-'];
  } else if (provider === 'claude-cli') {
    parts = ['claude', '-p', '--no-session-persistence', '--tools', '', '--model', 'haiku'];
  } else {
    parts = [
      'agy',
      '-p',
      '--disable-slash-commands',
      '--effort',
      'low',
      '--settings',
      '{"showHeadlessSessions":false}',
    ];
  }

  let binPath;
  let spawnArgs;
  if (host) {
    binPath = 'ssh';
    const remoteEnv =
      provider === 'claude-cli' ? 'CLAUDE_CODE_SKIP_PROMPT_HISTORY=1 ' : '';
    const script = `${REMOTE_PATH_PREFIX}cd "$HOME" || exit 1; exec ${remoteEnv}${parts
      .map(shellQuote)
      .join(' ')}`;
    spawnArgs = [
      '-T',
      '-o',
      'BatchMode=yes',
      '-o',
      'LogLevel=ERROR',
      '-o',
      'ConnectTimeout=8',
      '--',
      host,
      `bash -lc ${shellQuote(script)}`,
    ];
  } else {
    binPath = resolveBinary(parts[0]);
    if (!binPath) return null;
    spawnArgs = parts.slice(1);
  }

  return new Promise((resolve) => {
    let child;
    try {
      child = childProcess.spawn(binPath, spawnArgs, {
        cwd: os.homedir(),
        env: {
          ...buildCliEnv(),
          ...(provider === 'claude-cli' ? { CLAUDE_CODE_SKIP_PROMPT_HISTORY: '1' } : {}),
        },
        detached: processGroups,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch {
      resolve(null);
      return;
    }

    let stdout = '';
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };

    const timer = setTimeout(() => {
      terminate(child);
      finish(null);
    }, 18000);
    timer.unref();

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (stdout.length < 4096) stdout += chunk;
    });
    child.stdin.on('error', () => {});
    child.stdin.end(titleInstruction);

    child.on('error', () => finish(null));
    child.on('close', (code) => {
      if (code !== 0) {
        finish(null);
        return;
      }
      if (provider === 'codex-cli') {
        let lastAgentText = '';
        for (const line of stdout.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('{')) continue;
          try {
            const obj = JSON.parse(trimmed);
            if (
              (obj.type === 'item.completed' || obj.type === 'item.updated') &&
              obj.item?.type === 'agent_message' &&
              typeof obj.item.text === 'string' &&
              obj.item.text.trim()
            ) {
              lastAgentText = obj.item.text;
            }
          } catch {
            // ignore non-JSON line
          }
        }
        if (lastAgentText) {
          finish(cleanGeneratedCliTitle(lastAgentText));
          return;
        }
      }
      finish(cleanGeneratedCliTitle(stdout));
    });
  });
}

module.exports = {
  detectCLIs,
  detectRemoteCLIs,
  listRemoteDirs,
  scanLocalSlashCommands,
  summarizeCLITitle,
  checkCLIAuth,
  loginCLIWithApiKey,
  openCLILoginInTerminal,
  startCLILogin,
  sendCLILoginInput,
  abortCLILogin,
  listCLISessions,
  loadCLISessionTurns,
  listWorkspaceEntries,
  readWorkspaceFilePreview,
  readAgentImagePreview,
  startCLIStream,
  abortCLIStream,
  abortAllCLIStreams,
  sanitizeCliStderr,
  REMOTE_EXPLORER_PYTHON_SCRIPT,
};
