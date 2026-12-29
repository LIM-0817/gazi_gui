import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transformWithEsbuild } from 'vite';
import { createSmoothStreamPacer } from '../src/utils/streamPacer.ts';

async function loadAgentMarkdownModule() {
  const tsxSource = fs.readFileSync(
    new URL('../src/components/AgentMarkdown.tsx', import.meta.url),
    'utf8'
  );
  const transformed = await transformWithEsbuild(tsxSource, 'AgentMarkdown.tsx', {
    loader: 'tsx',
    jsx: 'automatic',
    format: 'esm',
  });
  const tmpPath = path.join(
    path.dirname(new URL(import.meta.url).pathname),
    `.tmp-md-table-${process.pid}.mjs`
  );
  fs.writeFileSync(tmpPath, transformed.code);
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
  assert.ok(!html3.includes('<table>'));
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
