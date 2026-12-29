const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const activeProcesses = new Map();
const activeLoginProcesses = new Map();

function stripAnsi(str) {
  return String(str || '')
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-_]/g, '');
}

function sanitizeCliStderr(raw) {
  const clean = stripAnsi(raw);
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
    { command: '/review', description: 'Run Codex repository review for bugs, risks, and regressions', takesArgs: true },
    { command: '/plan', description: 'Inspect codebase and propose an implementation plan first', takesArgs: true },
    { command: '/init', description: 'Generate starter AGENTS.md instructions for this workspace', takesArgs: false },
    { command: '/diff', description: 'Inspect and summarize current Git diff and untracked files', takesArgs: false },
    { command: '/compact', description: 'Summarize conversation history to save context window', takesArgs: true },
    { command: '/mention', description: 'Focus analysis on specific files or symbols in the workspace', takesArgs: true },
  ],
  'agy-cli': [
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
  const current = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const merged = Array.from(new Set([...extraDirs, ...current]));
  return merged.join(path.delimiter);
}

function buildCliEnv() {
  return {
    ...process.env,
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
      return candidate;
    } catch {
      // continue
    }
  }
  return null;
}

function execQuick(binPath, args, timeoutMs = 6000) {
  return new Promise((resolve) => {
    execFile(
      binPath,
      args,
      { env: buildCliEnv(), timeout: timeoutMs, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          resolve({ ok: false, stdout: stdout || '', stderr: stderr || err.message });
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
      if (!m || typeof m.slug !== 'string' || m.visibility === 'hide') continue;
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
    const match = id.match(AGY_EFFORT_SUFFIX_RE);
    if (match) {
      const tier = match[1].toLowerCase();
      const base = id.slice(0, -match[0].length);
      if (!baseModels.includes(base)) baseModels.push(base);
      if (!modelEfforts[base]) modelEfforts[base] = [];
      if (!modelEfforts[base].includes(tier)) modelEfforts[base].push(tier);
    } else {
      if (!baseModels.includes(id)) baseModels.push(id);
      if (!modelEfforts[id]) modelEfforts[id] = [];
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
    const raw = fs.readFileSync(skillMd, 'utf8').slice(0, 1200);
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
  const home = os.homedir();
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
  return { loggedIn: true, detail: null };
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
  const host = String(sshHost || '').trim();
  if (!host || host.startsWith('-') || !/^[a-zA-Z0-9._@:-]+$/.test(host)) {
    throw new Error(`Invalid SSH host alias: ${host}`);
  }
  return host;
}

function buildRemoteCwdPrefix(cwd) {
  const trimmed = (cwd || '').trim();
  if (!trimmed) return '';
  if (trimmed === '~') return 'cd "$HOME" && ';
  if (trimmed.startsWith('~/')) {
    return `cd "$HOME/${trimmed.slice(2).replace(/(["$`\\])/g, '\\$1')}" && `;
  }
  return `cd ${shellQuote(trimmed)} && `;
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
      if (!id || !binPath) continue;
      const localCodexFallback = readLocalCodexCachedModels();
      result[id] = {
        available: true,
        path: binPath,
        version: version || 'installed',
        loggedIn: true,
        authDetail: null,
        models:
          id === 'claude-cli'
            ? CLAUDE_CLI_MODELS
            : id === 'codex-cli'
            ? localCodexFallback.models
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
            ? localCodexFallback.modelEfforts
            : { default: ['low', 'medium', 'high', 'xhigh'] },
        slashCommands: [...(BUILTIN_SLASH_COMMANDS[id] || [])],
      };
    } else if (line.startsWith('AUTH|')) {
      const [, bin, statusStr, detailRaw] = line.split('|');
      const id = mapBinToId[bin];
      if (!id || !result[id]?.available) continue;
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
  const script = [
    `${buildRemoteCwdPrefix(target)}pwd;`,
    'for d in */; do [ -d "$d" ] && printf "DIR|%s\\n" "${d%/}"; done',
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

function buildCliCommandParts(opts, includeLocalCwdFlag = false, safeCwd = '') {
  const { provider, modelId, effort, prompt, resumeSessionId, forkSessionId } = opts;
  const rawModel = modelId && modelId !== 'default' ? modelId : null;
  const useEffort = effort && effort !== 'default' ? effort : null;

  if (provider === 'agy-cli') {
    const cleanModel =
      rawModel && useEffort ? rawModel.replace(AGY_EFFORT_SUFFIX_RE, '') : rawModel;
    const isPlanSlash = /^\/plan(\s|$)/i.test(prompt.trim());
    const finalPrompt = isPlanSlash
      ? prompt.trim().replace(/^\/plan\s*/i, '') ||
        'Inspect the workspace and create a clear step-by-step implementation plan before making any code edits.'
      : prompt;

    const parts = ['agy', '-p', finalPrompt, '--output-format', 'stream-json'];
    if (isPlanSlash) parts.push('--mode', 'plan');
    if (cleanModel) parts.push('--model', cleanModel);
    if (useEffort) parts.push('--effort', useEffort);
    if (resumeSessionId) parts.push('--conversation', resumeSessionId);
    return parts;
  }

  if (provider === 'claude-cli') {
    const claudeModelArg = rawModel
      ? rawModel.replace(/^claude-(sonnet|opus|haiku|fable)$/i, '$1')
      : null;
    const parts = [
      'claude',
      '-p',
      prompt,
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
    ];
    if (claudeModelArg) parts.push('--model', claudeModelArg);
    if (useEffort) parts.push('--effort', useEffort);
    if (forkSessionId) {
      parts.push('--resume', forkSessionId, '--fork-session');
    } else if (resumeSessionId) {
      parts.push('--resume', resumeSessionId);
    }
    return parts;
  }

  if (provider === 'codex-cli') {
    const trimmed = prompt.trim();
    const isReviewSlash = !forkSessionId && !resumeSessionId && /^\/review(\s|$)/i.test(trimmed);
    if (isReviewSlash) {
      const reviewNote = trimmed.replace(/^\/review\s*/i, '').trim();
      const parts = ['codex', 'exec', 'review', '--json', '--skip-git-repo-check'];
      if (rawModel) parts.push('-m', rawModel);
      if (useEffort) parts.push('--effort', useEffort);
      if (reviewNote) {
        parts.push(reviewNote);
      } else {
        parts.push('--uncommitted');
      }
      return parts;
    }

    if (forkSessionId) {
      const parts = ['codex', 'exec', 'fork', '--json', '--skip-git-repo-check'];
      if (rawModel) parts.push('-m', rawModel);
      if (useEffort) parts.push('--effort', useEffort);
      parts.push(forkSessionId, prompt);
      return parts;
    }

    if (resumeSessionId) {
      const parts = ['codex', 'exec', 'resume', '--json', '--skip-git-repo-check'];
      if (rawModel) parts.push('-m', rawModel);
      if (useEffort) parts.push('--effort', useEffort);
      parts.push(resumeSessionId, prompt);
      return parts;
    }

    const parts = ['codex', 'exec', '--json', '--skip-git-repo-check'];
    if (includeLocalCwdFlag && safeCwd) parts.push('-C', safeCwd);
    if (rawModel) parts.push('-m', rawModel);
    if (useEffort) parts.push('--effort', useEffort);
    parts.push(prompt);
    return parts;
  }

  throw new Error(`Unsupported CLI provider: ${provider}`);
}

function buildRemoteSpawnSpec(opts) {
  const host = validateSshHost(opts.sshHost);
  const cmdParts = buildCliCommandParts(opts, false);
  const quotedCmd = cmdParts.map(shellQuote).join(' ');
  const remoteScript = `${REMOTE_PATH_PREFIX}${buildRemoteCwdPrefix(opts.cwd)}exec ${quotedCmd}`;

  return {
    binPath: 'ssh',
    args: [
      '-n',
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
      `bash -lc ${shellQuote(remoteScript)}`,
    ],
    cwd: os.homedir(),
  };
}

function buildSpawnSpec(opts) {
  if (opts.sshHost && String(opts.sshHost).trim()) {
    return buildRemoteSpawnSpec(opts);
  }
  const safeCwd = opts.cwd && fs.existsSync(opts.cwd) ? opts.cwd : os.homedir();
  const cmdParts = buildCliCommandParts(opts, true, safeCwd);
  const binName = cmdParts[0];
  const binPath = resolveBinary(binName);
  if (!binPath) throw new Error(`${binName} CLI was not found in PATH.`);
  return { binPath, args: cmdParts.slice(1), cwd: safeCwd };
}

function startCLIStream(opts, sendEvent) {
  const { requestId, provider } = opts;

  let spec;
  try {
    spec = buildSpawnSpec(opts);
  } catch (err) {
    sendEvent({
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    });
    return;
  }

  const child = spawn(spec.binPath, spec.args, {
    cwd: spec.cwd,
    env: buildCliEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  activeProcesses.set(requestId, child);

  let stdoutBuf = '';
  let stderrText = '';
  let emittedText = '';
  let sessionId = null;
  let errorMessage = null;
  let finished = false;
  const codexItemLengths = new Map();

  const emitDelta = (delta) => {
    if (typeof delta !== 'string' || delta.length === 0) return;
    emittedText += delta;
    sendEvent({ type: 'delta', text: delta });
  };

  const emitSession = (id) => {
    if (typeof id === 'string' && id.trim() && id !== sessionId) {
      sessionId = id.trim();
      sendEvent({ type: 'session', sessionId });
    }
  };

  const handleJsonLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.startsWith('{')) return;
    let obj;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return;
    }

    if (provider === 'agy-cli') {
      if (obj.conversation_id) emitSession(obj.conversation_id);
      if (obj.step_update?.conversation_id) emitSession(obj.step_update.conversation_id);
      if (obj.result?.conversation_id) emitSession(obj.result.conversation_id);

      if (obj.event === 'step_update' && obj.step_update?.step_type === 'agent_response') {
        if (typeof obj.step_update.text_delta === 'string') {
          emitDelta(obj.step_update.text_delta);
        }
      } else if (obj.event === 'result' && obj.result) {
        if (obj.result.status && obj.result.status !== 'SUCCESS') {
          errorMessage =
            obj.result.error || `Antigravity CLI exited with status ${obj.result.status}`;
        } else if (!emittedText && typeof obj.result.response === 'string') {
          emitDelta(obj.result.response);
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
      if (obj.session_id) emitSession(obj.session_id);

      if (
        obj.type === 'stream_event' &&
        obj.event?.type === 'content_block_delta' &&
        obj.event?.delta?.type === 'text_delta'
      ) {
        emitDelta(obj.event.delta.text);
      } else if (obj.type === 'result') {
        if (obj.is_error) {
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
      if (obj.type === 'thread.started' && obj.thread_id) {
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
    stdoutBuf += chunk.toString('utf8');
    const lines = stdoutBuf.split(/\r?\n/);
    stdoutBuf = lines.pop() ?? '';
    for (const line of lines) {
      handleJsonLine(line);
    }
  });

  child.stderr.on('data', (chunk) => {
    if (stderrText.length < 4000) {
      stderrText += chunk.toString('utf8');
    }
  });

  child.on('error', (err) => {
    if (finished) return;
    finished = true;
    activeProcesses.delete(requestId);
    sendEvent({ type: 'error', message: `Failed to start ${provider}: ${err.message}` });
  });

  child.on('close', (code, signal) => {
    if (finished) return;
    finished = true;
    activeProcesses.delete(requestId);

    if (stdoutBuf.trim()) {
      handleJsonLine(stdoutBuf);
    }

    if (signal === 'SIGTERM' || signal === 'SIGKILL') {
      sendEvent({ type: 'aborted' });
      return;
    }

    if (errorMessage) {
      sendEvent({ type: 'error', message: errorMessage });
      return;
    }

    if (code !== 0 && !emittedText.trim()) {
      const cleanedStderr = sanitizeCliStderr(stderrText);
      const detail = cleanedStderr.slice(0, 360) || `Process exited with code ${code}`;
      sendEvent({ type: 'error', message: detail });
      return;
    }

    sendEvent({ type: 'done', sessionId });
  });
}

function abortCLIStream(requestId) {
  const child = activeProcesses.get(requestId);
  if (!child) return;
  activeProcesses.delete(requestId);
  try {
    child.kill('SIGTERM');
    setTimeout(() => {
      if (!child.killed) {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
    }, 1500);
  } catch {
    // ignore
  }
}

async function checkCLIAuth(provider, sshHost) {
  const binMap = { 'codex-cli': 'codex', 'agy-cli': 'agy', 'claude-cli': 'claude' };
  const bin = binMap[provider];
  if (!bin) return { loggedIn: false, detail: 'Unknown CLI provider' };

  if (!sshHost || !String(sshHost).trim()) {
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
    if (!cleanKey) {
      resolve({ ok: false, message: 'API key is empty.' });
      return;
    }
    if (provider !== 'codex-cli') {
      resolve({ ok: false, message: 'Direct API key pipe is only supported by Codex CLI.' });
      return;
    }

    let child;
    if (sshHost && String(sshHost).trim()) {
      let host;
      try {
        host = validateSshHost(sshHost);
      } catch (err) {
        resolve({ ok: false, message: err.message });
        return;
      }
      child = spawn(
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
      child = spawn(binPath, ['login', '--with-api-key'], {
        cwd: os.homedir(),
        env: buildCliEnv(),
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    }

    let output = '';
    child.stdout.on('data', (d) => {
      output += d.toString('utf8');
    });
    child.stderr.on('data', (d) => {
      output += d.toString('utf8');
    });
    child.on('error', (err) => {
      resolve({ ok: false, message: err.message });
    });
    child.on('close', (code) => {
      const clean = sanitizeCliStderr(output);
      if (code === 0) {
        resolve({ ok: true, message: clean || 'Logged in with API key.' });
      } else {
        resolve({ ok: false, message: clean || `Login exited with code ${code}` });
      }
    });

    child.stdin.write(`${cleanKey}\n`);
    child.stdin.end();
  });
}

function openCLILoginInTerminal({ provider, sshHost }) {
  return new Promise((resolve) => {
    const isRemote = Boolean(sshHost && String(sshHost).trim());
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
      execFile(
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
  const isRemote = Boolean(sshHost && String(sshHost).trim());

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
    sendEvent({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    return;
  }

  const child = spawn(binPath, args, {
    cwd: os.homedir(),
    env: buildCliEnv(),
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  activeLoginProcesses.set(loginId, child);
  let accumulatedClean = '';
  let finished = false;

  const handleChunk = (buf) => {
    const rawStr = buf.toString('utf8');
    const cleanChunk = stripAnsi(rawStr)
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n');
    const filtered = cleanChunk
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
    accumulatedClean += filtered;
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
    sendEvent({ type: 'error', message: err.message });
  });

  child.on('close', async (code) => {
    if (finished) return;
    finished = true;
    activeLoginProcesses.delete(loginId);
    const authRes = await checkCLIAuth(provider, sshHost);
    if (authRes.loggedIn || code === 0) {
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
    child.stdin.write(`${String(input || '')}\n`);
  } catch {
    // ignore
  }
}

function abortCLILogin(loginId) {
  const child = activeLoginProcesses.get(loginId);
  if (!child) return;
  activeLoginProcesses.delete(loginId);
  try {
    child.kill('SIGTERM');
  } catch {
    // ignore
  }
}

function abortAllCLIStreams() {
  for (const requestId of Array.from(activeProcesses.keys())) {
    abortCLIStream(requestId);
  }
  for (const loginId of Array.from(activeLoginProcesses.keys())) {
    abortCLILogin(loginId);
  }
}

module.exports = {
  detectCLIs,
  detectRemoteCLIs,
  listRemoteDirs,
  scanLocalSlashCommands,
  checkCLIAuth,
  loginCLIWithApiKey,
  openCLILoginInTerminal,
  startCLILogin,
  sendCLILoginInput,
  abortCLILogin,
  startCLIStream,
  abortCLIStream,
  abortAllCLIStreams,
};
