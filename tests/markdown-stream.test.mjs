import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { build as esbuild } from 'esbuild';
import { createSmoothStreamPacer } from '../src/utils/streamPacer.ts';

async function loadAgentMarkdownModule() {
  const entryPath = path.resolve(
    path.dirname(new URL(import.meta.url).pathname),
    '../src/components/AgentMarkdown.tsx'
  );
  const built = await esbuild({
    entryPoints: [entryPath],
    bundle: true,
    packages: 'external',
    jsx: 'automatic',
    format: 'esm',
    write: false,
  });
  const tmpPath = path.join(
    path.dirname(new URL(import.meta.url).pathname),
    `.tmp-md-table-${process.pid}-${Math.random().toString(36).slice(2)}.mjs`
  );
  fs.writeFileSync(tmpPath, built.outputFiles[0].text);
  try {
    return await import(`${tmpPath}?t=${Date.now()}`);
  } finally {
    fs.rmSync(tmpPath, { force: true });
  }
}

test('AgentMarkdown renders GFM tables, bullet-adjacent pipe tables, and CLI box tables cleanly', async () => {
  const { AgentMarkdown } = await loadAgentMarkdownModule();

  // 1. GFM pipe table right after a bullet list item without blank line
  const afterBullet = [
    '- Summary comparison:',
    '| Agent | Mode | Status |',
    '| :--- | :---: | ---: |',
    '| Codex CLI | Local | Ready |',
    '| Claude Code | SSH | Ready |',
  ].join('\n');

  const html1 = renderToStaticMarkup(React.createElement(AgentMarkdown, { text: afterBullet }));
  assert.ok(html1.includes('class="markdown-table-wrap"'));
  assert.ok(html1.includes('<table><thead><tr>'));
  assert.match(html1, /<td[^>]*>Codex CLI<\/td>/);
  assert.match(html1, /<td[^>]*>Claude Code<\/td>/);

  // 2. CLI Unicode box-drawing table emitted outside code fences
  const unicodeBox = [
    'Here is the table:',
    '┌──────────┬──────────┬────────┐',
    '│ 항목     │ 방식     │ 결과   │',
    '├──────────┼──────────┼────────┤',
    '│ 스트리밍 │ 60fps    │ 정상   │',
    '│ 테이블   │ GFM 변환 │ 정상   │',
    '└──────────┴──────────┴────────┘',
  ].join('\n');

  const html2 = renderToStaticMarkup(React.createElement(AgentMarkdown, { text: unicodeBox }));
  assert.ok(html2.includes('class="markdown-table-wrap"'));
  assert.ok(html2.includes('<th>항목</th><th>방식</th><th>결과</th>'));
  assert.ok(html2.includes('<td>스트리밍</td><td>60fps</td><td>정상</td>'));

  // 3. Fenced code block containing box characters stays untouched inside <pre><code>
  const fencedBox = ['```text', '┌───┐', '│ X │', '└───┘', '```'].join('\n');
  const html3 = renderToStaticMarkup(React.createElement(AgentMarkdown, { text: fencedBox }));
  assert.ok(html3.includes('<pre><code'));
  assert.ok(html3.includes('class="markdown-code-block"'));
  assert.ok(html3.includes('aria-label="Copy code"'));
  assert.ok(!html3.includes('<table>'));
});

test('AgentMarkdown renders LaTeX/KaTeX ($...$, $$...$$, \\(...\\), \\[...\\], mhchem), code highlighting, and callouts safely', async () => {
  const { AgentMarkdown } = await loadAgentMarkdownModule();

  const mathAndRichMd = [
    'Thermodynamic free energy inline $\\Delta G = \\Delta H - T\\Delta S$ and OpenAI inline \\( K_d = 10^{-9}\\text{ M} \\).',
    '',
    '\\[',
    '\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}',
    '\\]',
    '',
    'Biochemical equilibrium: $\\ce{ATP + H2O <=> ADP + P_i}$.',
    '',
    'Pricing range $10/$25 stays literal currency, and inline code `$PATH` or `\\[0\\]` stays raw code.',
    '',
    '| Term | Formula |',
    '| :--- | :--- |',
    '| Deviation | $|x - \\mu|$ |',
    '',
    '> [!WARNING]',
    '> Check chain IDs before running sequence design.',
    '',
    '```python',
    '# Count bases',
    'def count_bases(seq: str) -> int:',
    '    return len(seq)',
    '```',
  ].join('\n');

  const html = renderToStaticMarkup(React.createElement(AgentMarkdown, { text: mathAndRichMd }));

  // KaTeX inline & display rendering (including Greek Δ, integral ∫, and mhchem equilibrium)
  assert.ok(html.includes('class="katex"'), 'Expected inline KaTeX output');
  assert.ok(html.includes('class="katex-display"'), 'Expected display KaTeX output');
  assert.ok(html.includes('class="katex-html"'), 'Expected visual KaTeX HTML span');
  assert.ok(html.includes('Δ'), 'Expected rendered Greek Delta glyph Δ');
  assert.ok(html.includes('∫'), 'Expected rendered integral glyph ∫');
  assert.ok(!html.includes('<p>\\['), 'Display \\[ delimiter outside code should be rendered by KaTeX');
  assert.ok(html.includes('<code>\\[0\\]</code>'), 'Inline code `\\[0\\]` must remain untouched');

  // Currency & code protection
  assert.ok(html.includes('$10/$25'), 'Currency range $10/$25 should stay literal text');
  assert.ok(html.includes('<code>$PATH</code>'), 'Inline code `$PATH` must not be parsed as math');

  // Pipe inside inline math in GFM table must not split table cells
  assert.match(html, /<td[^>]*>Deviation<\/td>/, 'Table cell before math with | should stay intact');

  // GitHub-style [!WARNING] callout alert
  assert.ok(html.includes('markdown-callout-warning'), 'Expected warning callout container');
  assert.ok(!html.includes('[!WARNING]'), 'Raw [!WARNING] token should be stripped');

  // Fenced code header + syntax highlighting tokens
  assert.ok(html.includes('>python<'), 'Expected python language badge');
  assert.ok(html.includes('class="tok-keyword">def</span>'), 'Expected keyword syntax token');
  assert.ok(html.includes('class="tok-comment"># Count bases</span>'), 'Expected comment syntax token');
});

test('AgentMarkdown renders VS Code-style IDE diffs, Mermaid diagrams, and 50+ line collapsible code blocks', async () => {
  const { AgentMarkdown } = await loadAgentMarkdownModule();

  // 1) Fenced unified diff + Codex *** Begin Patch diff + unfenced diff --git
  const diffMd = [
    'Proposed edit — apply these changes? (yes/no)',
    '',
    '```diff',
    '--- a/src/dna_tools.py',
    '+++ b/src/dna_tools.py',
    '@@ -10,4 +10,5 @@',
    ' def gc_content(seq: str) -> float:',
    '-    total = len(seq)',
    '+    cleaned = seq.strip().upper()',
    '+    total = len(cleaned)',
    '     return 0.0 if total == 0 else 1.0',
    '```',
    '',
    '*** Begin Patch',
    '*** Update File: src/utils.py',
    '@@ -1,2 +1,2 @@',
    '-OLD_LIMIT = 10',
    '+OLD_LIMIT = 25',
    '*** End Patch',
  ].join('\n');

  const diffHtml = renderToStaticMarkup(React.createElement(AgentMarkdown, { text: diffMd }));
  assert.ok(diffHtml.includes('data-ide-diff="true"'), 'Expected IDE diff viewer card');
  assert.ok(diffHtml.includes('src/dna_tools.py'), 'Expected parsed diff file header');
  assert.ok(diffHtml.includes('src/utils.py'), 'Expected auto-fenced Codex patch file header');
  assert.ok(diffHtml.includes('ide-diff-row-add'), 'Expected green added diff rows');
  assert.ok(diffHtml.includes('ide-diff-row-del'), 'Expected red deleted diff rows');
  assert.ok(diffHtml.includes('+2'), 'Expected +2 addition stat badge');
  assert.ok(diffHtml.includes('-1'), 'Expected -1 deletion stat badge');
  assert.ok(diffHtml.includes('ide-diff-word-add'), 'Expected intra-line character change highlight');

  // 2) Mermaid diagram block
  const mermaidMd = [
    '```mermaid',
    'flowchart LR',
    '  DNA["DNA Sequence"] --> RNA["mRNA"]',
    '  RNA --> Protein["Folded Protein"]',
    '```',
  ].join('\n');

  const mermaidHtml = renderToStaticMarkup(React.createElement(AgentMarkdown, { text: mermaidMd }));
  assert.ok(mermaidHtml.includes('data-mermaid-diagram="true"'), 'Expected frameless Mermaid diagram container');
  assert.ok(!mermaidHtml.includes('markdown-code-header'), 'Mermaid diagram should render frameless without code header window');
  assert.ok(!mermaidHtml.includes('Copy Mermaid source'), 'Mermaid diagram should not render header buttons');

  // 3) 50+ line code block auto-collapses by default while short code blocks stay open
  const longLines = Array.from({ length: 60 }, (_, idx) => `const step_${idx + 1} = ${idx + 1};`);
  const longCodeMd = ['```ts', ...longLines, '```'].join('\n');
  const longCodeHtml = renderToStaticMarkup(React.createElement(AgentMarkdown, { text: longCodeMd }));
  assert.ok(longCodeHtml.includes('markdown-code-collapsed'), '60-line code block should collapse by default');
  assert.ok(longCodeHtml.includes('Expand (60 lines)'), 'Expected header expand toggle with line count');
  assert.ok(longCodeHtml.includes('Show all 60 lines'), 'Expected bottom expand pill');
});

test('AgentMarkdown supports jailed workspace image slots and clickable underlined image paths while blocking remote images', async () => {
  const { AgentMarkdown } = await loadAgentMarkdownModule();

  const md = [
    '![Sweep Heatmap](results/heatmap.png)',
    '![Blocked Remote](https://evil.example/tracker.png)',
    'Saved markdown link [results/cosine.png](results/cosine.png) and [file link](file:///workspace/results/fig.svg#L1).',
    'Saved inline code `plots/loss_curve.png` and normal code `const x = 1;`.',
    'Also saved bare path results/dd_hj_cosine.png in plain text.',
    'Blocked non-image [passwd](file:///etc/passwd).',
  ].join('\n\n');

  const html = renderToStaticMarkup(
    React.createElement(AgentMarkdown, {
      text: md,
      workspaceContext: { rootPath: '/workspace', sshHost: null },
    })
  );

  assert.ok(!/<img\b/i.test(html), 'Static markup must still contain zero unverified <img> tags');
  assert.ok(!html.includes('evil.example/tracker.png'), 'Remote image URL must never appear');
  assert.ok(!html.includes('file:///etc/passwd'), 'Non-image file:// link must remain blocked');
  assert.ok(html.includes('data-workspace-image-slot="true"'), 'Expected workspace inline image slot');
  assert.ok(html.includes('data-image-path-code="true"'), 'Expected clickable underlined inline-code image path');
  const linkMatches = html.match(/data-image-path-link="true"/g) || [];
  assert.equal(linkMatches.length, 3, 'Expected 3 clickable image path buttons (markdown link, file:// link, bare prose path)');
});

test('createSmoothStreamPacer reveals single-shot CLI blocks progressively without splitting UTF-16 surrogates', async () => {
  const updates = [];
  const pacer = createSmoothStreamPacer({
    forceAnimate: true,
    onUpdate: (txt) => updates.push(txt),
  });

  const fullReply =
    'Smooth progressive response 🚀 with Hangul 가나다라마바사아자차카타파하 and detailed explanation across multiple sentences so it streams naturally like a live token feed.';
  pacer.push(fullReply);
  const finished = await pacer.finish();

  assert.equal(finished, fullReply);
  assert.ok(updates.length >= 6, `Expected progressive updates, got ${updates.length}`);
  assert.equal(updates.at(-1), fullReply);

  for (let i = 0; i < updates.length; i++) {
    assert.ok(fullReply.startsWith(updates[i]));
    if (i > 0) {
      assert.ok(updates[i].length > updates[i - 1].length);
    }
    // Verify no lone UTF-16 high surrogate at the end of any frame
    const lastCode = updates[i].charCodeAt(updates[i].length - 1);
    assert.ok(!(lastCode >= 0xd800 && lastCode <= 0xdbff), 'Must never split surrogate pair');
  }

  // Verify abort freezes at partial text immediately
  const partialUpdates = [];
  const abortable = createSmoothStreamPacer({
    forceAnimate: true,
    onUpdate: (txt) => partialUpdates.push(txt),
  });
  abortable.push('A'.repeat(400));
  abortable.abort();
  const frozen = abortable.getDisplayedText();
  assert.ok(frozen.length > 0 && frozen.length < 400);
});
