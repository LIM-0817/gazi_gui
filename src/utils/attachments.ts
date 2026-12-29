import type { ContextAttachment } from '../types';

const IGNORED_SEGMENTS = new Set([
  'node_modules',
  '.git',
  '.ssh',
  '.gnupg',
  '.aws',
  '.azure',
  '.kube',
  '.docker',
  '.config',
  '.codex',
  '.claude',
  '.gemini',
  'dist',
  'release',
  '.next',
  '.turbo',
  '.cache',
  '__pycache__',
  '.venv',
  'venv',
]);

const BINARY_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'icns', 'bmp', 'tiff',
  'mp3', 'wav', 'ogg', 'mp4', 'mov', 'avi', 'webm',
  'zip', 'tar', 'gz', '7z', 'rar', 'dmg', 'asar', 'exe', 'dll', 'so', 'dylib',
  'pdf', 'woff', 'woff2', 'ttf', 'otf', 'eot',
]);

const MAX_SINGLE_FILE_CHARS = 36_000;
const MAX_FOLDER_CONTENT_CHARS = 72_000;

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isLikelyBinaryFile(fileName: string): boolean {
  const dotIdx = fileName.lastIndexOf('.');
  if (dotIdx === -1) return false;
  const ext = fileName.slice(dotIdx + 1).toLowerCase();
  return BINARY_EXTENSIONS.has(ext);
}

const SENSITIVE_NAME = /^(?:\.env(?:[.-].*)?|\.npmrc|\.netrc|\.pypirc|\.git-credentials|\.yarnrc(?:\.yml)?|id_(?:rsa|ed25519|ecdsa|dsa).*|(?:auth|credentials?|secrets?|service[-_]?account|client_secret)(?:[-_].*)?\.(?:json|ya?ml|toml|ini|xml|txt)|credentials|secrets?|.*\.(?:key|pem|p8|p12|pfx|jks|keystore))$/i;
const SECRET_CONTENT = /-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:^|\s)(?:OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|AWS_SECRET_ACCESS_KEY)\s*=\s*['"]?[A-Za-z0-9_/-]{10,}/m;

function shouldSkipRelativePath(relPath: string): boolean {
  return relPath.split(/[\\/]/).some(part =>
    part === '.DS_Store' || IGNORED_SEGMENTS.has(part.toLowerCase()) || SENSITIVE_NAME.test(part)
  );
}

function uidAttach(): string {
  return `att_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

async function readSingleFileAttachment(file: File): Promise<ContextAttachment> {
  if (isLikelyBinaryFile(file.name) || file.size > 2 * 1024 * 1024) {
    throw new Error('Choose text files of 2 MB or less.');
  }

  const rawText = await file.text();
  if (rawText.includes('\u0000')) throw new Error('Only text files can be attached.');
  if (SENSITIVE_NAME.test(file.name) || SECRET_CONTENT.test(rawText)) {
    throw new Error('A selected file may contain credentials. Attach a redacted copy.');
  }
  const truncated =
    rawText.length > MAX_SINGLE_FILE_CHARS
      ? `${rawText.slice(0, MAX_SINGLE_FILE_CHARS)}\n\n[Truncated, total ${rawText.length.toLocaleString()} chars]`
      : rawText;

  return {
    id: uidAttach(),
    kind: 'file',
    name: file.name,
    metaLabel: formatByteSize(file.size),
    content: `### File: ${file.name}\n\`\`\`\n${truncated}\n\`\`\``,
  };
}

async function readFolderAttachment(allFiles: File[]): Promise<ContextAttachment> {
  const firstRel = allFiles[0].webkitRelativePath || allFiles[0].name;
  const folderName = firstRel.split('/')[0] || 'folder';

  const filtered = allFiles.filter((f) => {
    const rel = f.webkitRelativePath || f.name;
    return !shouldSkipRelativePath(rel);
  });

  if (!filtered.length) throw new Error('No eligible files in this folder.');
  filtered.sort((a, b) => {
    const ra = a.webkitRelativePath || a.name;
    const rb = b.webkitRelativePath || b.name;
    return ra.localeCompare(rb);
  });

  const treeLines = filtered
    .slice(0, 120)
    .map((f) => `- ${f.webkitRelativePath || f.name}`);
  if (filtered.length > 120) {
    treeLines.push(`- (+${filtered.length - 120} more files)`);
  }

  let budget = MAX_FOLDER_CONTENT_CHARS;
  const snippets: string[] = [];

  for (const f of filtered.slice(0, 256)) {
    if (budget <= 0) break;
    const rel = f.webkitRelativePath || f.name;
    if (isLikelyBinaryFile(f.name) || f.size > 512 * 1024) continue;
    try {
      const txt = await f.text();
      if (!txt.trim() || txt.includes('\u0000') || SECRET_CONTENT.test(txt)) continue;
      const sliceLen = Math.min(txt.length, 8_000, budget);
      const body =
        txt.length > sliceLen ? `${txt.slice(0, sliceLen)}\n[Truncated]` : txt;
      snippets.push(`#### ${rel}\n\`\`\`\n${body}\n\`\`\``);
      budget -= sliceLen;
    } catch {
      // ignore unreadable file
    }
  }

  const content = [
    `### Folder: ${folderName} (${filtered.length} files)`,
    `#### Directory Structure\n${treeLines.join('\n')}`,
    snippets.length > 0 ? `#### Key File Contents\n${snippets.join('\n\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  return {
    id: uidAttach(),
    kind: 'folder',
    name: folderName,
    metaLabel: `${snippets.length} of ${allFiles.length} files included`,
    content,
  };
}

export async function loadAttachments(
  files: FileList, folder: boolean, existing: ContextAttachment[]
): Promise<ContextAttachment[]> {
  if (existing.length + (folder ? 1 : files.length) > 24) {
    throw new Error('Attach up to 24 files or folders at once.');
  }
  // Snapshot the browser-owned list before awaiting any reads. Dropped lists
  // become inaccessible after the event returns.
  if (!files.length) return [];
  const chosen = Array.from(files);
  const result: ContextAttachment[] = [];
  if (folder) result.push(await readFolderAttachment(chosen));
  else for (const file of chosen) result.push(await readSingleFileAttachment(file));
  const size = [...existing, ...result].reduce((n, item) => n + item.content.length, 0);
  if (size > 160_000) throw new Error('Attachments exceed 160,000 characters. Select fewer files.');
  return result;
}
