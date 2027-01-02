import React, { useMemo, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import 'katex/contrib/mhchem';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Flame,
  Info,
  Lightbulb,
  ShieldAlert,
} from 'lucide-react';
import { IdeDiffView, looksLikeUnifiedDiff } from './IdeDiffView';
import { MermaidDiagramBlock } from './MermaidDiagramBlock';
import {
  cleanWorkspaceImagePath,
  isInlineCodeImagePath,
  WorkspaceImageModal,
  WorkspaceInlineImage,
  type WorkspaceImageContext,
  type WorkspaceImageModalTarget,
} from './WorkspaceImagePreview';

const COLLAPSE_CODE_LINE_THRESHOLD = 50;

const FENCE_RE = /^(\s*)(`{3,}|~{3,})/;
const GFM_PIPE_ROW_RE = /^\s*\|.+\|\s*$/;
const GFM_DELIMITER_ROW_RE = /^\s*\|(?:\s*:?-{2,}:?\s*\|)+\s*$/;

const UNICODE_BOX_BORDER_RE = /^\s*[┌├└╔╠╚][─═┬┼┴╦╬╩]+[┐┤┘╗╣╝]\s*$/;
const UNICODE_BOX_ROW_RE = /^\s*[│║](.+)[│║]\s*$/;
const ASCII_GRID_BORDER_RE = /^\s*\+(?:[-=]+\+)+\s*$/;
const ASCII_GRID_ROW_RE = /^\s*\|(.+)\|\s*$/;

const BARE_LATEX_ENV_NAMES =
  'equation\\*?|align\\*?|aligned|gather\\*?|multline\\*?|cases|pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|matrix|smallmatrix';

function escapeGfmCell(cell: string): string {
  return cell.trim().replace(/\|/g, '\\|');
}

function tryConvertBoxBlockToGfmTable(
  blockLines: string[],
  kind: 'unicode' | 'ascii'
): string[] | null {
  const borderRe = kind === 'unicode' ? UNICODE_BOX_BORDER_RE : ASCII_GRID_BORDER_RE;
  const rowRe = kind === 'unicode' ? UNICODE_BOX_ROW_RE : ASCII_GRID_ROW_RE;
  const colSplitRe = kind === 'unicode' ? /[│║]/ : /\|/;

  const trimmedBlock = [...blockLines];
  const hasTopBorder = trimmedBlock.length > 0 && borderRe.test(trimmedBlock[0]);
  const hasBottomBorder =
    trimmedBlock.length > 1 && borderRe.test(trimmedBlock[trimmedBlock.length - 1]);
  const interiorLines = trimmedBlock.slice(
    hasTopBorder ? 1 : 0,
    hasBottomBorder ? trimmedBlock.length - 1 : trimmedBlock.length
  );
  const interiorBorders = interiorLines.filter((l) => borderRe.test(l)).length;
  const mergeMultiLineCells = interiorBorders >= 2;

  const logicalRows: string[][] = [];
  let pendingRowParts: string[][] = [];
  let pastFirstInteriorBorder = false;

  const flushLogicalRow = (): boolean => {
    if (pendingRowParts.length === 0) return true;
    const colCount = pendingRowParts[0].length;
    if (colCount < 2 || pendingRowParts.some((parts) => parts.length !== colCount)) {
      return false;
    }
    const merged: string[] = [];
    for (let c = 0; c < colCount; c++) {
      const joined = pendingRowParts
        .map((parts) => parts[c].trim())
        .filter(Boolean)
        .join(' ');
      merged.push(escapeGfmCell(joined));
    }
    logicalRows.push(merged);
    pendingRowParts = [];
    return true;
  };

  for (const line of interiorLines) {
    if (borderRe.test(line)) {
      if (!flushLogicalRow()) return null;
      pastFirstInteriorBorder = true;
      continue;
    }
    const m = line.match(rowRe);
    if (!m) return null;
    const cells = m[1].split(colSplitRe);
    if (!mergeMultiLineCells && pastFirstInteriorBorder) {
      if (cells.length < 2) return null;
      logicalRows.push(cells.map((c) => escapeGfmCell(c)));
    } else {
      pendingRowParts.push(cells);
    }
  }
  if (!flushLogicalRow()) return null;

  if (logicalRows.length === 0) return null;
  const expectedCols = logicalRows[0].length;
  if (expectedCols < 2 || logicalRows.some((r) => r.length !== expectedCols)) {
    return null;
  }

  const header = `| ${logicalRows[0].join(' | ')} |`;
  const sep = `| ${Array(expectedCols).fill('---').join(' | ')} |`;
  const body = logicalRows.slice(1).map((r) => `| ${r.join(' | ')} |`);
  return ['', header, sep, ...body, ''];
}

/**
 * Normalizes LaTeX math delimiters emitted by LLMs (`\[...\]`, `\(...\)`, single-line `$$...$$`,
 * bare `\begin{align}...\end{align}`, and `|` inside inline math on GFM table rows) while strictly
 * preserving fenced code blocks (` ``` `) and inline backtick code spans (`` `...` ``).
 */
export function normalizeAgentLatexDelimiters(raw: string): string {
  if (!raw) return '';
  if (!raw.includes('$') && !raw.includes('\\')) return raw;

  const protectedSpans: string[] = [];
  const stash = (segment: string): string => {
    const token = `\uE000GAZICODE_${protectedSpans.length}\uE001`;
    protectedSpans.push(segment);
    return token;
  };

  // 1. Protect fenced code blocks (```...``` or ~~~...~~~), including unclosed streaming fences
  let text = raw.replace(
    /(^[ \t]*(?:`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*(?:`{3,}|~{3,})[ \t]*$|$))/gm,
    (m) => stash(m)
  );

  // 2. Protect inline backtick code spans (`...` or ``...``)
  text = text.replace(/(`+)([^`\n]*?)\1/g, (m) => stash(m));

  // 3. Convert \[ ... \] display math (single-line or multi-line) into standalone $$ blocks
  text = text.replace(/\\\[([\s\S]*?)\\\]/g, (_m, inner: string) => {
    const trimmed = inner.trim();
    return trimmed ? `\n\n$$\n${trimmed}\n$$\n\n` : '';
  });

  // 4. Convert \( ... \) inline math into trimmed $...$ so remark-math always recognizes it
  text = text.replace(/\\\(([\s\S]*?)\\\)/g, (_m, inner: string) => {
    const trimmed = inner.trim();
    if (!trimmed) return '';
    return trimmed.includes('\n') ? `\n\n$$\n${trimmed}\n$$\n\n` : `$${trimmed}$`;
  });

  // 5. Expand single-line $$ ... $$ blocks into multi-line standalone $$ blocks for remark-math v6
  text = text.replace(/(^|[^\n$])\$\$([^\n$]+?)\$\$(?=$|[^\n$])/gm, (_m, lead: string, inner: string) => {
    const trimmed = inner.trim();
    if (!trimmed) return lead;
    return `${lead}\n\n$$\n${trimmed}\n$$\n\n`;
  });

  // 6. Wrap bare top-level LaTeX math environments (\begin{aligned|equation|pmatrix|cases...}) not already inside $$
  const bareEnvRe = new RegExp(
    `(^|\\n)[ \\t]*(\\\\begin\\{(${BARE_LATEX_ENV_NAMES})\\}[\\s\\S]*?\\\\end\\{\\3\\})[ \\t]*(?=\\n|$)`,
    'g'
  );
  const partsByDisplayMath = text.split(/(\$\$[\s\S]*?\$\$)/g);
  for (let idx = 0; idx < partsByDisplayMath.length; idx += 2) {
    partsByDisplayMath[idx] = partsByDisplayMath[idx].replace(
      bareEnvRe,
      (_m, lead: string, envBody: string) => `${lead}\n$$\n${envBody.trim()}\n$$\n`
    );
  }
  text = partsByDisplayMath.join('');

  // 7. Escape paired currency ranges like "$10/$25" or "$10-$25" so they don't misparse as "$10/$"
  text = text.replace(
    /\$(\d[\d,.]*)\s*([/\-–~])\s*\$(\d[\d,.]*)/g,
    (_m, a: string, sep: string, b: string) => `\\$${a}${sep}\\$${b}`
  );

  // 8. On GFM pipe-table lines, replace unescaped `|` inside inline `$...$` with `\vert ` so cells don't split
  text = text
    .split('\n')
    .map((line) => {
      if (!GFM_PIPE_ROW_RE.test(line) || !line.includes('$')) return line;
      return line.replace(/\$([^$\n]+?)\$/g, (_m, mathInner: string) => {
        if (!mathInner.includes('|')) return `$${mathInner}$`;
        const safeInner = mathInner.replace(/(?<!\\)\|/g, ' \\vert ');
        return `$${safeInner}$`;
      });
    })
    .join('\n');

  // Restore protected code spans
  text = text.replace(/\uE000GAZICODE_(\d+)\uE001/g, (_m, idxStr: string) => {
    return protectedSpans[Number(idxStr)] ?? '';
  });

  return text;
}

/**
 * Normalizes table and unfenced unified-diff constructs commonly emitted by CLI coding agents outside fenced code blocks.
 */
export function normalizeAgentMarkdownTables(raw: string): string {
  if (!raw) return '';
  if (
    !raw.includes('|') &&
    !/[┌├└╔╠╚│║+]/.test(raw) &&
    !/^(?:diff --git\s|---\s+\S+|\*\*\*\s+Begin Patch)/m.test(raw)
  ) {
    return raw;
  }

  const lines = raw.split(/\r?\n/);
  const out: string[] = [];
  let inFence = false;
  let fenceMarker = '';

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fenceMatch = line.match(FENCE_RE);
    if (fenceMatch) {
      const markerChar = fenceMatch[2][0];
      if (!inFence) {
        inFence = true;
        fenceMarker = markerChar;
      } else if (markerChar === fenceMarker) {
        inFence = false;
        fenceMarker = '';
      }
      out.push(line);
      i += 1;
      continue;
    }

    if (inFence) {
      out.push(line);
      i += 1;
      continue;
    }

    // Detect unfenced Codex patch block (*** Begin Patch ... *** End Patch)
    if (/^\*\*\*\s+Begin Patch\s*$/.test(line)) {
      let end = i + 1;
      while (end < lines.length && !/^\*\*\*\s+End Patch\s*$/.test(lines[end])) {
        end += 1;
      }
      if (end < lines.length) end += 1;
      out.push('', '```diff', ...lines.slice(i, end), '```', '');
      i = end;
      continue;
    }

    // Detect unfenced unified git diff (diff --git ... or --- a/... \n +++ b/... \n @@ ... @@)
    if (
      /^diff --git\s+\S+\s+\S+/.test(line) ||
      (i + 2 < lines.length &&
        /^---\s+\S+/.test(line) &&
        /^\+\+\+\s+\S+/.test(lines[i + 1]) &&
        /^@@\s+-\d+/.test(lines[i + 2]))
    ) {
      let end = i + 1;
      while (
        end < lines.length &&
        (
          /^(?:diff --git\s|index\s+[0-9a-f]+|new file mode|deleted file mode|---\s|\+\+\+\s|@@\s|[+-\s]|\\ No newline)/.test(
            lines[end]
          ) &&
          lines[end].trim() !== ''
        )
      ) {
        end += 1;
      }
      if (end - i >= 3) {
        out.push('', '```diff', ...lines.slice(i, end), '```', '');
        i = end;
        continue;
      }
    }

    if (UNICODE_BOX_BORDER_RE.test(line)) {
      let end = i + 1;
      while (
        end < lines.length &&
        (UNICODE_BOX_BORDER_RE.test(lines[end]) || UNICODE_BOX_ROW_RE.test(lines[end]))
      ) {
        end += 1;
      }
      const block = lines.slice(i, end);
      if (block.length >= 2) {
        const converted = tryConvertBoxBlockToGfmTable(block, 'unicode');
        if (converted) {
          out.push(...converted);
        } else {
          out.push('', '```text', ...block, '```', '');
        }
        i = end;
        continue;
      }
    }

    if (ASCII_GRID_BORDER_RE.test(line)) {
      let end = i + 1;
      while (
        end < lines.length &&
        (ASCII_GRID_BORDER_RE.test(lines[end]) || ASCII_GRID_ROW_RE.test(lines[end]))
      ) {
        end += 1;
      }
      const block = lines.slice(i, end);
      if (block.length >= 3) {
        const converted = tryConvertBoxBlockToGfmTable(block, 'ascii');
        if (converted) {
          out.push(...converted);
          i = end;
          continue;
        }
      }
    }

    if (
      i + 1 < lines.length &&
      GFM_PIPE_ROW_RE.test(line) &&
      GFM_DELIMITER_ROW_RE.test(lines[i + 1])
    ) {
      const prevOut = out.at(-1);
      if (prevOut !== undefined && prevOut.trim() !== '' && !GFM_PIPE_ROW_RE.test(prevOut)) {
        out.push('');
      }
      while (i < lines.length && (GFM_PIPE_ROW_RE.test(lines[i]) || /^\s*\|/.test(lines[i]))) {
        out.push(lines[i].trimStart());
        i += 1;
      }
      continue;
    }

    out.push(line);
    i += 1;
  }

  return out.join('\n');
}

const CODE_TOKEN_RE =
  /(#[^\n]*|\/\/[^\n]*|\/\*[\s\S]*?\*\/|--[^\n]*)|("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\b(def|class|return|if|elif|else|for|while|in|import|from|as|try|except|finally|with|async|await|yield|lambda|pass|break|continue|raise|True|False|None|const|let|var|function|interface|type|export|default|switch|case|new|throw|catch|typeof|instanceof|readonly|public|private|protected|extends|implements|true|false|null|undefined|fn|pub|mut|use|struct|enum|impl|match|go|defer|chan|package|select|WHERE|SELECT|FROM|INSERT|UPDATE|DELETE|JOIN|GROUP|ORDER|BY|LIMIT|CREATE|TABLE|echo|fi|then|do|done|local)\b|\b(0x[0-9a-fA-F]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?)\b|(@[A-Za-z_]\w*|\b[A-Za-z_]\w*(?=\s*\())/g;

function highlightCodeTokens(code: string, lang: string): React.ReactNode {
  const lower = lang.toLowerCase();
  if (
    !lower ||
    lower === 'text' ||
    lower === 'plaintext' ||
    lower === 'txt' ||
    lower === 'ascii' ||
    code.length > 24000
  ) {
    return code;
  }

  const nodes: React.ReactNode[] = [];
  let lastIdx = 0;
  let keyCounter = 0;
  CODE_TOKEN_RE.lastIndex = 0;

  let m: RegExpExecArray | null;
  while ((m = CODE_TOKEN_RE.exec(code)) !== null) {
    if (m.index > lastIdx) {
      nodes.push(code.slice(lastIdx, m.index));
    }
    const full = m[0];
    // Avoid `#` comment false positives in C/C++ preprocessor or CSS hex colors
    if (m[1]) {
      const isHashInJsOrCss =
        full.startsWith('#') &&
        /^(?:js|jsx|ts|tsx|javascript|typescript|json|css|scss|html|c|cpp|rust|go|java|swift)$/.test(
          lower
        );
      nodes.push(
        isHashInJsOrCss ? (
          full
        ) : (
          <span key={++keyCounter} className="tok-comment">
            {full}
          </span>
        )
      );
    } else if (m[2]) {
      nodes.push(
        <span key={++keyCounter} className="tok-string">
          {full}
        </span>
      );
    } else if (m[3]) {
      nodes.push(
        <span key={++keyCounter} className="tok-keyword">
          {full}
        </span>
      );
    } else if (m[4]) {
      nodes.push(
        <span key={++keyCounter} className="tok-number">
          {full}
        </span>
      );
    } else if (m[5]) {
      nodes.push(
        <span key={++keyCounter} className="tok-fn">
          {full}
        </span>
      );
    } else {
      nodes.push(full);
    }
    lastIdx = m.index + full.length;
  }

  if (lastIdx < code.length) {
    nodes.push(code.slice(lastIdx));
  }
  return nodes.length > 0 ? nodes : code;
}

function extractPlainText(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractPlainText).join('');
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractPlainText(node.props.children);
  }
  return '';
}

const FencedCodeBlock: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
  const codeEl = React.Children.toArray(children).find((ch) =>
    React.isValidElement(ch)
  ) as React.ReactElement<{ className?: string; children?: React.ReactNode }> | undefined;

  const className = codeEl?.props?.className ?? '';
  const langMatch = className.match(/language-([A-Za-z0-9_+-]+)/);
  const lang = langMatch ? langMatch[1] : '';
  const lowerLang = lang.toLowerCase();
  const rawCode = extractPlainText(codeEl?.props?.children ?? children).replace(/\n$/, '');

  const isMermaid = lowerLang === 'mermaid';
  const isDiff =
    lowerLang === 'diff' ||
    lowerLang === 'patch' ||
    lowerLang === 'udiff' ||
    (!lowerLang && looksLikeUnifiedDiff(rawCode));

  const lineCount = rawCode ? rawCode.split('\n').length : 0;
  const isCollapsible = !isMermaid && !isDiff && lineCount >= COLLAPSE_CODE_LINE_THRESHOLD;
  const [manualCollapsed, setManualCollapsed] = useState<boolean | null>(null);
  const isCollapsed = isCollapsible && (manualCollapsed ?? true);
  const [copied, setCopied] = useState(false);

  if (isMermaid) {
    return <MermaidDiagramBlock code={rawCode} />;
  }

  if (isDiff) {
    return <IdeDiffView diffText={rawCode} />;
  }

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(rawCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore clipboard restrictions in headless tests
    }
  };

  return (
    <div className="markdown-code-block">
      <div className="markdown-code-header">
        <span className="markdown-code-lang">{lang || 'text'}</span>
        <div className="flex items-center gap-1">
          {isCollapsible && (
            <button
              type="button"
              onClick={() => setManualCollapsed(!isCollapsed)}
              className="markdown-code-copy"
            >
              {isCollapsed ? (
                <>
                  <ChevronDown className="w-3 h-3" />
                  <span>Expand ({lineCount} lines)</span>
                </>
              ) : (
                <>
                  <ChevronUp className="w-3 h-3" />
                  <span>Collapse</span>
                </>
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleCopy()}
            aria-label="Copy code"
            className="markdown-code-copy"
          >
            {copied ? (
              <>
                <Check className="w-3 h-3 text-emerald-500" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy className="w-3 h-3" />
                <span>Copy</span>
              </>
            )}
          </button>
        </div>
      </div>
      <div
        className={
          isCollapsed
            ? 'markdown-code-collapsed max-h-[350px] overflow-y-hidden relative'
            : ''
        }
      >
        <pre>
          <code className={className || undefined}>{highlightCodeTokens(rawCode, lang)}</code>
        </pre>
        {isCollapsed && (
          <div className="markdown-code-fade">
            <button
              type="button"
              onClick={() => setManualCollapsed(false)}
              className="markdown-code-expand-pill"
            >
              <ChevronDown className="w-3.5 h-3.5" />
              <span>Show all {lineCount} lines</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

type CalloutKind = 'note' | 'tip' | 'important' | 'warning' | 'caution';

const CALLOUT_META: Record<
  CalloutKind,
  { title: string; icon: React.FC<{ className?: string }> }
> = {
  note: { title: 'Note', icon: Info },
  tip: { title: 'Tip', icon: Lightbulb },
  important: { title: 'Important', icon: ShieldAlert },
  warning: { title: 'Warning', icon: AlertTriangle },
  caution: { title: 'Caution', icon: Flame },
};

function stripLeadingAlertMarker(children: React.ReactNode): {
  kind: CalloutKind;
  cleanedChildren: React.ReactNode[];
} | null {
  const arr = React.Children.toArray(children);
  const firstNonEmptyIdx = arr.findIndex(
    (c) => !(typeof c === 'string' && c.trim().length === 0)
  );
  if (firstNonEmptyIdx < 0) return null;

  const first = arr[firstNonEmptyIdx];
  if (!React.isValidElement<{ children?: React.ReactNode }>(first)) return null;

  const innerArr = React.Children.toArray(first.props.children);
  const firstText = innerArr[0];
  if (typeof firstText !== 'string') return null;

  const m = firstText.match(/^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*\n?/i);
  if (!m) return null;

  const kind = m[1].toLowerCase() as CalloutKind;
  const restText = firstText.slice(m[0].length);
  const nextInner = restText ? [restText, ...innerArr.slice(1)] : innerArr.slice(1);
  // Trim leading <br /> if `[!NOTE]` was followed by a soft line break
  if (
    nextInner.length > 0 &&
    React.isValidElement(nextInner[0]) &&
    nextInner[0].type === 'br'
  ) {
    nextInner.shift();
  }

  const nextArr = [...arr];
  if (nextInner.length === 0) {
    nextArr.splice(firstNonEmptyIdx, 1);
  } else {
    nextArr[firstNonEmptyIdx] = React.cloneElement(first, {}, ...nextInner);
  }

  return { kind, cleanedChildren: nextArr };
}

// Turn bare workspace image paths in plain prose (e.g. results/loss.png, ./figs/a.svg,
// ~/work/out.png, /Users/me/proj/fig.jpg) into Markdown links so they render underlined
// and open the image popup on click, without touching code blocks, inline code, URLs, or existing links.
export function linkifyBareWorkspaceImagePaths(raw: string): string {
  const lines = raw.split('\n');
  const out: string[] = [];
  let inFence = false;
  let fenceMarker = '';

  const BARE_IMG_PATH_RE =
    /(^|[\s(,:;>'"])((?:~\/|\.\.?\/|\/|[A-Za-z0-9_.-]+\/)[A-Za-z0-9_./-]*\.(?:png|jpe?g|webp|gif|svg|bmp))(?=$|[\s),.:;!?<'"\]])/gi;

  for (const line of lines) {
    const trimmed = line.trimStart();
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!inFence) {
        inFence = true;
        fenceMarker = marker;
      } else if (marker === fenceMarker) {
        inFence = false;
        fenceMarker = '';
      }
      out.push(line);
      continue;
    }
    if (inFence) {
      out.push(line);
      continue;
    }

    const protectedRe = /(`+[^`]*`+|!?\[[^\]]*\]\([^)]*\)|https?:\/\/[^\s)]+)/g;
    let lastIdx = 0;
    let built = '';
    let m: RegExpExecArray | null;
    while ((m = protectedRe.exec(line)) !== null) {
      const plain = line.slice(lastIdx, m.index);
      built += plain.replace(BARE_IMG_PATH_RE, (_full, prefix: string, imgPath: string) => {
        return `${prefix}[${imgPath}](${imgPath})`;
      });
      built += m[0];
      lastIdx = m.index + m[0].length;
    }
    const tail = line.slice(lastIdx);
    built += tail.replace(BARE_IMG_PATH_RE, (_full, prefix: string, imgPath: string) => {
      return `${prefix}[${imgPath}](${imgPath})`;
    });
    out.push(built);
  }

  return out.join('\n');
}

// Agent output can contain repository or third-party Markdown. Never fetch remote
// images automatically or let links navigate the privileged application window.
function createOutputComponents(
  workspaceContext: WorkspaceImageContext | null,
  onOpenPopup: (opts: {
    filePath: string;
    alt?: string;
    initialDataUrl?: string;
    resolvedPath?: string;
    size?: number;
  }) => void
): Components {
  return {
    img: ({ src, alt }) => {
      const cleanImgPath = workspaceContext?.rootPath ? cleanWorkspaceImagePath(src) : null;
      if (cleanImgPath && workspaceContext) {
        return (
          <WorkspaceInlineImage
            src={cleanImgPath}
            alt={alt}
            workspaceContext={workspaceContext}
            onOpenPopup={onOpenPopup}
          />
        );
      }
      return <span>{alt || '[Image]'}</span>;
    },
    pre: ({ children }) => <FencedCodeBlock>{children}</FencedCodeBlock>,
    code: ({ className, children }) => {
      const isFencedLang = Boolean(className && /\blanguage-/.test(className));
      if (!isFencedLang && workspaceContext?.rootPath) {
        const rawText = extractPlainText(children);
        const cleanImgPath = isInlineCodeImagePath(rawText);
        if (cleanImgPath) {
          return (
            <code
              role="button"
              tabIndex={0}
              data-image-path-code="true"
              title="Click to preview image"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onOpenPopup({ filePath: cleanImgPath, alt: rawText.trim() });
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  e.stopPropagation();
                  onOpenPopup({ filePath: cleanImgPath, alt: rawText.trim() });
                }
              }}
              className={`${className || ''} underline decoration-accent/70 underline-offset-3 cursor-pointer hover:text-accent-ink transition-colors`.trim()}
            >
              {children}
            </code>
          );
        }
      }
      return <code className={className}>{children}</code>;
    },
    blockquote: ({ children }) => {
      const alert = stripLeadingAlertMarker(children);
      if (!alert) {
        return <blockquote>{children}</blockquote>;
      }
      const meta = CALLOUT_META[alert.kind];
      const Icon = meta.icon;
      return (
        <div className={`markdown-callout markdown-callout-${alert.kind}`} role="note">
          <div className="markdown-callout-title">
            <Icon className="w-3.5 h-3.5 shrink-0" />
            <span>{meta.title}</span>
          </div>
          <div className="markdown-callout-body">{alert.cleanedChildren}</div>
        </div>
      );
    },
    table: ({ children }) => (
      <div className="markdown-table-wrap">
        <table>{children}</table>
      </div>
    ),
    a: ({ href, children }) => {
      if (!href) return <>{children}</>;
      if (/^https?:\/\//i.test(href)) {
        try {
          const url = new URL(href);
          if (url.username || url.password) return <>{children}</>;
          return (
            <a href={url.href} title={url.href} target="_blank" rel="noopener noreferrer">
              {children}
            </a>
          );
        } catch {
          return <>{children}</>;
        }
      }

      const cleanImgPath = workspaceContext?.rootPath ? cleanWorkspaceImagePath(href) : null;
      if (cleanImgPath) {
        const label = extractPlainText(children).trim() || cleanImgPath;
        return (
          <button
            type="button"
            data-image-path-link="true"
            title={`Preview image: ${cleanImgPath}`}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onOpenPopup({ filePath: cleanImgPath, alt: label });
            }}
            className="inline underline decoration-accent/70 underline-offset-4 hover:decoration-accent text-accent-ink font-medium cursor-pointer bg-transparent border-0 p-0 text-left"
          >
            {children}
          </button>
        );
      }

      return <>{children}</>;
    },
  };
}

const REMARK_PLUGINS = [remarkGfm, remarkMath];
const REHYPE_PLUGINS: NonNullable<React.ComponentProps<typeof ReactMarkdown>['rehypePlugins']> = [
  [rehypeKatex, { throwOnError: false, strict: false }],
];

function safeMarkdownUrlTransform(url: string): string {
  const trimmed = (url || '').trim();
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) return '';
  const colon = trimmed.indexOf(':');
  const slash = trimmed.indexOf('/');
  if (colon >= 0 && (slash === -1 || colon < slash)) {
    const scheme = trimmed.slice(0, colon).toLowerCase();
    if (scheme !== 'http' && scheme !== 'https' && scheme !== 'file') {
      return '';
    }
  }
  return trimmed;
}

export function AgentMarkdown({
  text,
  workspaceContext = null,
}: {
  text: string;
  workspaceContext?: WorkspaceImageContext | null;
}) {
  const [popupTarget, setPopupTarget] = useState<WorkspaceImageModalTarget | null>(null);

  const components = useMemo(
    () =>
      createOutputComponents(workspaceContext, (opts) => {
        if (!workspaceContext?.rootPath) return;
        setPopupTarget({
          filePath: opts.filePath,
          alt: opts.alt,
          workspaceContext,
          initialDataUrl: opts.initialDataUrl,
          resolvedPath: opts.resolvedPath,
          size: opts.size,
        });
      }),
    [workspaceContext]
  );

  const normalized = useMemo(() => {
    const withTables = normalizeAgentMarkdownTables(text);
    const withLatex = normalizeAgentLatexDelimiters(withTables);
    return workspaceContext?.rootPath
      ? linkifyBareWorkspaceImagePaths(withLatex)
      : withLatex;
  }, [text, workspaceContext?.rootPath]);

  return (
    <>
      <ReactMarkdown
        components={components}
        urlTransform={safeMarkdownUrlTransform}
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={REHYPE_PLUGINS}
      >
        {normalized}
      </ReactMarkdown>
      {popupTarget && (
        <WorkspaceImageModal
          target={popupTarget}
          onClose={() => setPopupTarget(null)}
        />
      )}
    </>
  );
}
