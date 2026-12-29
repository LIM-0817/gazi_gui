import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transformWithEsbuild } from 'vite';
import {
  extractMarkdownOptionQuestions,
  formatOptionFormReply,
  resolveTurnOptionQuestions,
} from '../src/utils/agentOptions.ts';

async function loadAgentOptionPickerModule() {
  const compDir = path.dirname(
    new URL('../src/components/AgentOptionPicker.tsx', import.meta.url).pathname
  );
  const tsxSource = fs.readFileSync(path.join(compDir, 'AgentOptionPicker.tsx'), 'utf8');
  const transformed = await transformWithEsbuild(tsxSource, 'AgentOptionPicker.tsx', {
    loader: 'tsx',
    jsx: 'automatic',
    format: 'esm',
  });
  const tmpPath = path.join(compDir, `.tmp-opt-picker-${process.pid}.mjs`);
  fs.writeFileSync(tmpPath, transformed.code);
  try {
    return await import(`${tmpPath}?t=${Date.now()}`);
  } finally {
    fs.rmSync(tmpPath, { force: true });
  }
}

test('extracts numbered English choice options with Recommended tag and descriptions', () => {
  const response = [
    'I see two clean ways to implement caching for the sequence loader:',
    '',
    '1. **SQLite local cache** (Recommended) — Stores parsed FASTA metadata locally with zero external server.',
    '2. **Redis shared cache** — Best when multiple remote workers share the same sequence pool.',
    '3. **In-memory Map** — Fastest for single-run scripts without persistence.',
    '',
    'Which approach would you prefer?',
  ].join('\n');

  const questions = extractMarkdownOptionQuestions(response, 't1');
  assert.equal(questions.length, 1);
  assert.equal(questions[0].question, 'Which approach would you prefer?');
  assert.equal(questions[0].options.length, 3);
  assert.equal(questions[0].options[0].label, 'SQLite local cache');
  assert.equal(questions[0].options[0].recommended, true);
  assert.match(questions[0].options[0].description || '', /Stores parsed FASTA/);
  assert.equal(questions[0].options[0].replyText, '1. SQLite local cache');
  assert.equal(questions[0].options[1].replyText, '2. Redis shared cache');
});

test('extracts multi-line numbered options with nested sub-bullets and bold-bullet options', () => {
  const multiLine = [
    'Here are 3 options for structuring the database:',
    '',
    '1. **SQLite (Recommended)**',
    '   - Fast local reads',
    '   - Zero setup required',
    '2. **PostgreSQL**',
    '   - Multi-user concurrency',
    '   - Strong schema constraints',
    '3. **DuckDB**',
    '   - Columnar analytics on FASTA/CSV files',
    '',
    'Which option would you like me to implement?',
  ].join('\n');

  const q1 = extractMarkdownOptionQuestions(multiLine, 't_multi');
  assert.equal(q1.length, 1);
  assert.equal(q1[0].options.length, 3);
  assert.equal(q1[0].options[0].label, 'SQLite');
  assert.equal(q1[0].options[0].recommended, true);
  assert.match(q1[0].options[0].description || '', /Fast local reads/);
  assert.equal(q1[0].options[2].label, 'DuckDB');
  assert.match(q1[0].options[2].description || '', /Columnar analytics/);

  const boldBullets = [
    'Which storage engine would you like to use?',
    '- **SQLite (Recommended)**: Fast local embedded database',
    '- **PostgreSQL**: Full server database for multi-user access',
    '- **JSON file**: Simplest zero-dependency file storage',
  ].join('\n');
  const q2 = extractMarkdownOptionQuestions(boldBullets, 't_bullets');
  assert.equal(q2.length, 1);
  assert.equal(q2[0].options.length, 3);
  assert.equal(q2[0].options[0].label, 'SQLite');
  assert.equal(q2[0].options[0].recommended, true);
});

test('extracts Korean option prompts and lettered options cleanly', () => {
  const response = [
    '다음 중 어떤 방식으로 진행할까요?',
    'A) **단일 파일 구성**: 빠르게 스크립트 하나로 실행',
    'B) **패키지 분리 (추천)**: 모듈별 테스트와 재사용에 유리',
  ].join('\n');

  const questions = extractMarkdownOptionQuestions(response, 't2');
  assert.equal(questions.length, 1);
  assert.equal(questions[0].options.length, 2);
  assert.equal(questions[0].options[0].key, 'A');
  assert.equal(questions[0].options[0].label, '단일 파일 구성');
  assert.equal(questions[0].options[1].key, 'B');
  assert.equal(questions[0].options[1].label, '패키지 분리');
  assert.equal(questions[0].options[1].recommended, true);
});

test('ignores informational summary lists, ordinary bullet lists, and code-block numbered lines', () => {
  const summaryOnly = [
    'Summary:',
    '1. Updated dna_tools.py to count A, T, G, and C.',
    '2. Added unit tests for empty sequences.',
    '3. Verified all 48 tests pass.',
  ].join('\n');
  assert.deepEqual(extractMarkdownOptionQuestions(summaryOnly, 't3'), []);

  const plainBullets = [
    'Completed updates:',
    '- **RootSidebar**: Added drag resize handle',
    '- **CanvasView**: Added LocateFixed button',
  ].join('\n');
  assert.deepEqual(extractMarkdownOptionQuestions(plainBullets, 't3b'), []);

  const codeOnly = [
    'Here is the example output:',
    '```text',
    'Which option?',
    '1. First',
    '2. Second',
    '```',
    'All checks completed.',
  ].join('\n');
  assert.deepEqual(extractMarkdownOptionQuestions(codeOnly, 't4'), []);
});

test('prefers structured CLI optionQuestions, formats multi-select replies, and renders UI cards', async () => {
  const { AgentOptionPicker } = await loadAgentOptionPickerModule();

  const structuredSingle = [
    {
      id: 'q_cli_single',
      header: 'Architecture',
      question: 'Choose a caching strategy',
      options: [
        {
          id: 'o1',
          key: '1',
          label: 'SQLite',
          description: 'Embedded file DB',
          recommended: true,
          replyText: '1. SQLite',
        },
        { id: 'o2', key: '2', label: 'Redis', replyText: '2. Redis' },
      ],
    },
  ];

  const htmlSingle = renderToStaticMarkup(
    React.createElement(AgentOptionPicker, {
      questions: structuredSingle,
      onSelectReply: () => {},
      onBranchWithReply: () => {},
    })
  );
  assert.match(htmlSingle, /SQLite/);
  assert.match(htmlSingle, /Recommended/);
  assert.match(htmlSingle, /Branch with SQLite/);

  const structuredMulti = [
    {
      id: 'q_cli_multi',
      header: 'Database',
      question: 'Select target storage backends',
      multiSelect: true,
      options: [
        { id: 'o1', key: '1', label: 'IndexedDB', replyText: '1. IndexedDB' },
        { id: 'o2', key: '2', label: 'SQLite', replyText: '2. SQLite' },
      ],
    },
    {
      id: 'q_cli_2',
      header: 'Format',
      question: 'Select export format',
      options: [
        { id: 'f1', key: '1', label: 'FASTA', replyText: '1. FASTA' },
        { id: 'f2', key: '2', label: 'CSV', replyText: '2. CSV' },
      ],
    },
  ];
  const resolved = resolveTurnOptionQuestions({
    id: 't5',
    assistantResponse: 'Which one?\n1. Foo\n2. Bar',
    optionQuestions: structuredMulti,
  });
  assert.deepEqual(resolved, structuredMulti);

  const formattedReply = formatOptionFormReply(
    structuredMulti,
    { q_cli_multi: ['o1', 'o2'], q_cli_2: ['f2'] },
    'Include header row'
  );
  assert.equal(
    formattedReply,
    '- Database: IndexedDB, SQLite\n- Format: CSV\nAdditional note: Include header row'
  );

  const htmlMulti = renderToStaticMarkup(
    React.createElement(AgentOptionPicker, {
      questions: structuredMulti,
      onSelectReply: () => {},
      onBranchWithReply: () => {},
    })
  );
  assert.match(htmlMulti, /Send selection/);
  assert.match(htmlMulti, /Branch with selection/);
});
