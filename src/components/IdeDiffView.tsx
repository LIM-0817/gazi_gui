import React, { useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Copy, FileDiff } from 'lucide-react';

const COLLAPSE_DIFF_LINE_THRESHOLD = 50;

export interface ParsedDiffRow {
  kind: 'file' | 'hunk' | 'add' | 'del' | 'ctx';
  oldLine?: number;
  newLine?: number;
  content: string;
  highlightStart?: number;
  highlightEnd?: number;
}

export interface ParsedDiffDocument {
  fileName: string;
  additions: number;
  deletions: number;
  rows: ParsedDiffRow[];
}

export function looksLikeUnifiedDiff(code: string): boolean {
  if (!code || code.length < 6) return false;
  const lines = code.split(/\r?\n/);
  if (
    lines.some((l) =>
      /^(?:diff --git\s|@@\s+-\d+(?:,\d+)?\s+\+\d+(?:,\d+)?\s+@@|\*\*\*\s+(?:Begin Patch|Update File:|Add File:|Delete File:))/.test(
        l
      )
    )
  ) {
    return true;
  }
  const hasOldHeader = lines.some((l) => /^---\s+\S+/.test(l));
  const hasNewHeader = lines.some((l) => /^\+\+\+\s+\S+/.test(l));
  return hasOldHeader && hasNewHeader;
}

function cleanDiffFilePath(rawHeaderPath: string): string {
  const trimmed = rawHeaderPath.trim().split('\t')[0]?.trim() || '';
  if (!trimmed || trimmed === '/dev/null') return '';
  return trimmed.replace(/^[ab]\//, '');
}

function computeIntraLineChangeBounds(
  delText: string,
  addText: string
): {
  delRange: [number, number] | null;
  addRange: [number, number] | null;
} {
  if (!delText || !addText || delText === addText) {
    return { delRange: null, addRange: null };
  }
  if (delText.length > 400 || addText.length > 400) {
    return { delRange: null, addRange: null };
  }
  let prefix = 0;
  const minLen = Math.min(delText.length, addText.length);
  while (prefix < minLen && delText[prefix] === addText[prefix]) {
    prefix += 1;
  }
  let delEnd = delText.length;
  let addEnd = addText.length;
  while (
    delEnd > prefix &&
    addEnd > prefix &&
    delText[delEnd - 1] === addText[addEnd - 1]
  ) {
    delEnd -= 1;
    addEnd -= 1;
  }
  // Only highlight intra-line span if lines share meaningful surrounding context
  if (prefix === 0 && delEnd === delText.length && addEnd === addText.length) {
    return { delRange: null, addRange: null };
  }
  return {
    delRange: delEnd > prefix ? [prefix, delEnd] : null,
    addRange: addEnd > prefix ? [prefix, addEnd] : null,
  };
}

export function parseUnifiedDiff(diffText: string, fallbackFileName = ''): ParsedDiffDocument {
  const lines = String(diffText || '').replace(/\r\n/g, '\n').split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  let primaryFileName = fallbackFileName;
  let additions = 0;
  let deletions = 0;
  let oldCursor: number | null = null;
  let newCursor: number | null = null;
  let seenFileCount = 0;

  const rows: ParsedDiffRow[] = [];

  for (const line of lines) {
    if (/^\*\*\*\s+(?:Begin Patch|End Patch)\s*$/.test(line)) {
      continue;
    }
    const codexFileMatch = line.match(
      /^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s+(.+)$/
    );
    if (codexFileMatch) {
      const cleaned = cleanDiffFilePath(codexFileMatch[1]);
      if (cleaned) {
        seenFileCount += 1;
        if (!primaryFileName) primaryFileName = cleaned;
        if (seenFileCount > 1) {
          rows.push({ kind: 'file', content: cleaned });
        }
      }
      oldCursor = oldCursor ?? 1;
      newCursor = newCursor ?? 1;
      continue;
    }

    const gitHeader = line.match(/^diff --git\s+a\/(\S+)\s+b\/(\S+)/);
    if (gitHeader) {
      const cleaned = cleanDiffFilePath(gitHeader[2] || gitHeader[1]);
      if (cleaned) {
        seenFileCount += 1;
        if (!primaryFileName) primaryFileName = cleaned;
        if (seenFileCount > 1) {
          rows.push({ kind: 'file', content: cleaned });
        }
      }
      oldCursor = null;
      newCursor = null;
      continue;
    }

    if (/^(?:index\s+[0-9a-f]+\.\.[0-9a-f]+|new file mode|deleted file mode|similarity index|rename (?:from|to))\b/.test(line)) {
      continue;
    }

    if (line.startsWith('--- ')) {
      const cand = cleanDiffFilePath(line.slice(4));
      if (cand && !primaryFileName) primaryFileName = cand;
      continue;
    }
    if (line.startsWith('+++ ')) {
      const cand = cleanDiffFilePath(line.slice(4));
      if (cand) {
        if (!primaryFileName) primaryFileName = cand;
      }
      continue;
    }

    const hunkMatch = line.match(/^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@(.*)$/);
    if (hunkMatch) {
      oldCursor = Number(hunkMatch[1]);
      newCursor = Number(hunkMatch[2]);
      rows.push({
        kind: 'hunk',
        content: line,
      });
      continue;
    }

    if (line.startsWith('@@')) {
      oldCursor = oldCursor ?? 1;
      newCursor = newCursor ?? 1;
      rows.push({ kind: 'hunk', content: line });
      continue;
    }

    if (line === '\\ No newline at end of file') {
      continue;
    }

    if (line.startsWith('+')) {
      additions += 1;
      const ln = newCursor ?? additions;
      if (newCursor !== null) newCursor += 1;
      rows.push({
        kind: 'add',
        newLine: ln,
        content: line.slice(1),
      });
      continue;
    }

    if (line.startsWith('-')) {
      deletions += 1;
      const ln = oldCursor ?? deletions;
      if (oldCursor !== null) oldCursor += 1;
      rows.push({
        kind: 'del',
        oldLine: ln,
        content: line.slice(1),
      });
      continue;
    }

    // Context line (leading space or plain text inside diff)
    const content = line.startsWith(' ') ? line.slice(1) : line;
    const oLn = oldCursor !== null ? oldCursor++ : undefined;
    const nLn = newCursor !== null ? newCursor++ : undefined;
    rows.push({
      kind: 'ctx',
      oldLine: oLn,
      newLine: nLn,
      content,
    });
  }

  // Pair 1-to-1 or N-to-N contiguous del/add blocks for subtle intra-line character highlights
  let idx = 0;
  while (idx < rows.length) {
    if (rows[idx].kind !== 'del') {
      idx += 1;
      continue;
    }
    const delStart = idx;
    while (idx < rows.length && rows[idx].kind === 'del') idx += 1;
    const delCount = idx - delStart;

    const addStart = idx;
    while (idx < rows.length && rows[idx].kind === 'add') idx += 1;
    const addCount = idx - addStart;

    if (delCount > 0 && delCount === addCount && delCount <= 12) {
      for (let k = 0; k < delCount; k++) {
        const delRow = rows[delStart + k];
        const addRow = rows[addStart + k];
        const { delRange, addRange } = computeIntraLineChangeBounds(
          delRow.content,
          addRow.content
        );
        if (delRange) {
          delRow.highlightStart = delRange[0];
          delRow.highlightEnd = delRange[1];
        }
        if (addRange) {
          addRow.highlightStart = addRange[0];
          addRow.highlightEnd = addRange[1];
        }
      }
    }
  }

  return {
    fileName: primaryFileName || 'diff',
    additions,
    deletions,
    rows,
  };
}

function renderRowContent(row: ParsedDiffRow): React.ReactNode {
  const { content, highlightStart, highlightEnd, kind } = row;
  if (
    typeof highlightStart === 'number' &&
    typeof highlightEnd === 'number' &&
    highlightEnd > highlightStart
  ) {
    const markClass =
      kind === 'add' ? 'ide-diff-word-add' : kind === 'del' ? 'ide-diff-word-del' : '';
    return (
      <>
        {content.slice(0, highlightStart)}
        <span className={markClass}>{content.slice(highlightStart, highlightEnd)}</span>
        {content.slice(highlightEnd)}
      </>
    );
  }
  return content || ' ';
}

export const IdeDiffView: React.FC<{
  diffText: string;
  fileName?: string;
  compact?: boolean;
}> = ({ diffText, fileName, compact = false }) => {
  const parsed = useMemo(
    () => parseUnifiedDiff(diffText, fileName || ''),
    [diffText, fileName]
  );
  const isCollapsible = parsed.rows.length >= COLLAPSE_DIFF_LINE_THRESHOLD;
  const [manualCollapsed, setManualCollapsed] = useState<boolean | null>(null);
  const isCollapsed = isCollapsible && (manualCollapsed ?? true);
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(diffText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore clipboard errors in headless environments
    }
  };

  const hasLineNumbers = parsed.rows.some(
    (r) => typeof r.oldLine === 'number' || typeof r.newLine === 'number'
  );

  return (
    <div
      className={`ide-diff-card ${compact ? 'ide-diff-card-compact' : ''}`}
      data-ide-diff="true"
    >
      <div className="ide-diff-header">
        <div className="ide-diff-file">
          <FileDiff className="w-3.5 h-3.5 text-muted shrink-0" />
          <span className="ide-diff-filename">{parsed.fileName}</span>
          <span className="ide-diff-stats" aria-label="Diff line statistics">
            {parsed.additions > 0 && (
              <span className="ide-diff-stat-add">+{parsed.additions}</span>
            )}
            {parsed.deletions > 0 && (
              <span className="ide-diff-stat-del">-{parsed.deletions}</span>
            )}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {isCollapsible && (
            <button
              type="button"
              onClick={() => setManualCollapsed(!isCollapsed)}
              className="markdown-code-copy"
            >
              {isCollapsed ? (
                <>
                  <ChevronDown className="w-3 h-3" />
                  <span>Expand ({parsed.rows.length} lines)</span>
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
            aria-label="Copy diff"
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
        className={`ide-diff-body-wrap ${
          isCollapsed ? 'markdown-code-collapsed max-h-[350px] overflow-y-hidden relative' : ''
        }`}
      >
        <div className="ide-diff-scroll">
          <table className="ide-diff-table" role="presentation">
            <tbody>
              {parsed.rows.map((row, idx) => {
                if (row.kind === 'file') {
                  return (
                    <tr key={idx} className="ide-diff-row-file">
                      <td colSpan={hasLineNumbers ? 4 : 2} className="ide-diff-file-sep">
                        {row.content}
                      </td>
                    </tr>
                  );
                }
                if (row.kind === 'hunk') {
                  return (
                    <tr key={idx} className="ide-diff-row-hunk">
                      {hasLineNumbers && (
                        <>
                          <td className="ide-diff-ln" />
                          <td className="ide-diff-ln" />
                        </>
                      )}
                      <td className="ide-diff-sign">@@</td>
                      <td className="ide-diff-code">{row.content}</td>
                    </tr>
                  );
                }
                const rowClass =
                  row.kind === 'add'
                    ? 'ide-diff-row-add'
                    : row.kind === 'del'
                    ? 'ide-diff-row-del'
                    : 'ide-diff-row-ctx';
                const sign = row.kind === 'add' ? '+' : row.kind === 'del' ? '-' : ' ';
                return (
                  <tr key={idx} className={rowClass}>
                    {hasLineNumbers && (
                      <>
                        <td className="ide-diff-ln">{row.oldLine ?? ''}</td>
                        <td className="ide-diff-ln">{row.newLine ?? ''}</td>
                      </>
                    )}
                    <td className="ide-diff-sign">{sign}</td>
                    <td className="ide-diff-code">{renderRowContent(row)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {isCollapsed && (
          <div className="markdown-code-fade">
            <button
              type="button"
              onClick={() => setManualCollapsed(false)}
              className="markdown-code-expand-pill"
            >
              <ChevronDown className="w-3.5 h-3.5" />
              <span>Show all {parsed.rows.length} lines</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
