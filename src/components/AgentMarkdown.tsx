import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

const FENCE_RE = /^(\s*)(`{3,}|~{3,})/;
const GFM_PIPE_ROW_RE = /^\s*\|.+\|\s*$/;
const GFM_DELIMITER_ROW_RE = /^\s*\|(?:\s*:?-{2,}:?\s*\|)+\s*$/;

const UNICODE_BOX_BORDER_RE = /^\s*[┌├└╔╠╚][─═┬┼┴╦╬╩]+[┐┤┘╗╣╝]\s*$/;
const UNICODE_BOX_ROW_RE = /^\s*[│║](.+)[│║]\s*$/;
const ASCII_GRID_BORDER_RE = /^\s*\+(?:[-=]+\+)+\s*$/;
const ASCII_GRID_ROW_RE = /^\s*\|(.+)\|\s*$/;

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

  // Count interior horizontal dividers (excluding optional top and bottom borders)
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
 * Normalizes table constructs commonly emitted by CLI coding agents outside fenced code blocks:
 * 1. Inserts a blank line & strips list indentation when a GFM pipe table immediately follows
 *    a bullet or paragraph line without an empty separator line.
 * 2. Converts uniform CLI Unicode box-drawing (`┌──┬──┐ ... └──┴──┘`) and ASCII grid
 *    (`+--+--+ ... +--+--+`) tables into standard GFM tables so they render as styled UI tables,
 *    or wraps irregular multi-line box diagrams in ```text fences so newlines never collapse.
 */
export function normalizeAgentMarkdownTables(raw: string): string {
  if (!raw) return '';
  if (!raw.includes('|') && !/[┌├└╔╠╚│║+]/.test(raw)) return raw;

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

    // 1. Detect Unicode box-drawing table/diagram block starting at top/mid border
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

    // 2. Detect ASCII +---+---+ grid table block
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

    // 3. Ensure a GFM pipe table directly following a bullet or text line gets a blank line
    //    and unindented rows so remark-gfm always parses it as <table>.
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

// Agent output can contain repository or third-party Markdown. Never fetch its
// images automatically or let links navigate the privileged application window.
const outputComponents: Components = {
  img: ({ alt }) => <span>{alt || '[Image]'}</span>,
  table: ({ children }) => (
    <div className="markdown-table-wrap">
      <table>{children}</table>
    </div>
  ),
  a: ({ href, children }) => {
    if (!href || !/^https?:\/\//i.test(href)) return <>{children}</>;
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
  },
};

export function AgentMarkdown({ text }: { text: string }) {
  const normalized = normalizeAgentMarkdownTables(text);
  return (
    <ReactMarkdown components={outputComponents} remarkPlugins={[remarkGfm]}>
      {normalized}
    </ReactMarkdown>
  );
}
