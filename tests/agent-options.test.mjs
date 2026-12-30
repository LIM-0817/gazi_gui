import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transformWithEsbuild } from 'vite';
import {
  extractMarkdownOptionDisplay,
  extractMarkdownOptionQuestions,
  formatOptionFormReply,
  isOtherCustomChoiceLabel,
  resolveTurnOptionDisplay,
  resolveTurnOptionQuestions,
} from '../src/utils/agentOptions.ts';
import {
  extractInlineThinkTag,
  formatThoughtDurationLabel,
  resolveTurnThinking,
} from '../src/utils/thinking.ts';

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

test('extracts numbered English choice options and strips duplicated list from displayMarkdown', () => {
  const response = [
    'I see two clean ways to implement caching for the sequence loader:',
    '',
    '1. **SQLite local cache** (Recommended) — Stores parsed FASTA metadata locally with zero external server.',
    '2. **Redis shared cache** — Best when multiple remote workers share the same sequence pool.',
    '3. **In-memory Map** — Fastest for single-run scripts without persistence.',
    '',
    'Which approach would you prefer?',
  ].join('\n');

  const { questions, displayMarkdown } = extractMarkdownOptionDisplay(response, 't1');
  assert.equal(questions.length, 1);
  assert.equal(questions[0].question, 'Which approach would you prefer?');
  assert.equal(questions[0].options.length, 3);
  assert.equal(questions[0].options[0].label, 'SQLite local cache');
  assert.equal(questions[0].options[0].recommended, true);
  assert.match(questions[0].options[0].description || '', /Stores parsed FASTA/);
  assert.equal(questions[0].options[0].replyText, '1. SQLite local cache');
  assert.ok(!displayMarkdown.includes('1. **SQLite local cache**'));
  assert.ok(displayMarkdown.includes('I see two clean ways to implement caching'));
});

test('picks the preceding question header instead of trailing remarks and deduplicates prose (Claude screenshot case)', () => {
  const response = [
    '다시 확인해 볼게요. AskUserQuestion은 검색되지 않아서, 하나 더 드릴게요.',
    '',
    '**갑자기 하루 휴가가 생긴다면?**',
    '',
    '1. 🛌 집에서 푹 쉬기',
    '2. 🚆 당일치기 여행',
    '3. 🎬 영화나 전시 보기',
    '4. ✏️ 기타 (직접 입력)',
    '',
    '방금 선택창이 실제로 화면에 떴던 거라면 알려주세요. 어디에서 보셨는지(터미널, 데스크톱 앱 등)도 함께 말씀해 주시면 좋아요.',
  ].join('\n');

  const { questions, displayMarkdown } = extractMarkdownOptionDisplay(response, 't_shot');
  assert.equal(questions.length, 1);
  assert.equal(questions[0].question, '갑자기 하루 휴가가 생긴다면?');
  assert.equal(questions[0].options.length, 4);
  assert.equal(isOtherCustomChoiceLabel(questions[0].options[3].label), true);
  // Duplicated 1..4 options and promoted question header must NOT remain in displayMarkdown
  assert.ok(!displayMarkdown.includes('1. 🛌 집에서 푹 쉬기'));
  assert.ok(!displayMarkdown.includes('갑자기 하루 휴가가 생긴다면?'));
  assert.ok(displayMarkdown.includes('다시 확인해 볼게요.'));
  assert.ok(displayMarkdown.includes('방금 선택창이 실제로 화면에 떴던 거라면 알려주세요.'));
});

test('extracts Codex plain unbolded bullet lists and unbulleted sandwiched choice lines cleanly', () => {
  const bulletedCodex = [
    '가볍게 취향을 물어볼게요.',
    '',
    '내일 하루가 통째로 비면 뭘 하고 싶어요?',
    '',
    '- 집에서 푹 쉬기',
    '- 즉흥으로 당일치기 여행 가기',
    '- 친구랑 맛집 탐방하기',
    '- 취미에 하루 종일 몰두하기',
    '',
    '마음에 드는 선택지를 골라보세요! 😊',
  ].join('\n');

  const res1 = extractMarkdownOptionDisplay(bulletedCodex, 't_codex_b');
  assert.equal(res1.questions.length, 1);
  assert.equal(res1.questions[0].question, '내일 하루가 통째로 비면 뭘 하고 싶어요?');
  assert.equal(res1.questions[0].options.length, 4);
  assert.equal(res1.questions[0].options[0].label, '집에서 푹 쉬기');
  assert.equal(res1.questions[0].options[3].label, '취미에 하루 종일 몰두하기');
  assert.equal(res1.displayMarkdown, '가볍게 취향을 물어볼게요.');

  const plainLinesCodex = [
    '가볍게 취향을 물어볼게요.',
    '',
    '내일 하루가 통째로 비면 뭘 하고 싶어요?',
    '',
    '집에서 푹 쉬기',
    '즉흥으로 당일치기 여행 가기',
    '친구랑 맛집 탐방하기',
    '취미에 하루 종일 몰두하기',
    '마음에 드는 선택지를 골라보세요! 😊',
  ].join('\n');

  const res2 = extractMarkdownOptionDisplay(plainLinesCodex, 't_codex_plain');
  assert.equal(res2.questions.length, 1);
  assert.equal(res2.questions[0].question, '내일 하루가 통째로 비면 뭘 하고 싶어요?');
  assert.equal(res2.questions[0].options.length, 4);
  assert.equal(res2.displayMarkdown, '가볍게 취향을 물어볼게요.');
});

test('extracts multi-line numbered headings ("A vs B") with nested sub-bullets and bold-bullet options', () => {
  const multiLine = [
    '프로젝트 성격에 따라 두 가지 중 선택할 수 있습니다:',
    '',
    '### 1. **SQLite (Recommended)**',
    '   - Fast local reads',
    '   - Zero setup required',
    '### 2. **PostgreSQL**',
    '   - Multi-user concurrency',
    '   - Strong schema constraints',
    '',
    '어느 쪽으로 진행할까요?',
  ].join('\n');

  const q1 = extractMarkdownOptionQuestions(multiLine, 't_multi');
  assert.equal(q1.length, 1);
  assert.equal(q1[0].question, '어느 쪽으로 진행할까요?');
  assert.equal(q1[0].options.length, 2);
  assert.equal(q1[0].options[0].label, 'SQLite');
  assert.equal(q1[0].options[0].recommended, true);
  assert.match(q1[0].options[0].description || '', /Fast local reads/);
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

  const disp = resolveTurnOptionDisplay({
    id: 't5',
    assistantResponse: 'Intro paragraph.\n\nWhich one?\n1. Foo\n2. Bar',
    optionQuestions: structuredMulti,
  });
  assert.equal(disp.displayMarkdown, 'Intro paragraph.');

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

test('detects explicit Korean and English Yes/No confirmation questions while ignoring wh/or questions', () => {
  const koConfirm = extractMarkdownOptionDisplay(
    '변경 사항을 정리했습니다.\n\n이대로 `dna_tools.py`에 적용할까요?',
    't_yn_ko'
  );
  assert.equal(koConfirm.questions.length, 1);
  assert.equal(koConfirm.questions[0].options.length, 2);
  assert.equal(koConfirm.questions[0].options[0].label, '네, 진행해 주세요');
  assert.equal(koConfirm.questions[0].options[1].label, '아니요');

  const enConfirm = extractMarkdownOptionDisplay(
    'I prepared the patch for sequence validation.\n\nShould I run the test suite now?',
    't_yn_en'
  );
  assert.equal(enConfirm.questions.length, 1);
  assert.equal(enConfirm.questions[0].options.length, 2);
  assert.equal(enConfirm.questions[0].options[0].label, 'Yes, go ahead');
  assert.equal(enConfirm.questions[0].options[1].label, 'No');

  // Open-ended wh- or "A or B" questions must NOT trigger Yes/No buttons
  assert.equal(
    extractMarkdownOptionQuestions('어떤 파일부터 수정할까요?', 't_wh_ko').length,
    0
  );
  assert.equal(
    extractMarkdownOptionQuestions('Which module should I inspect next?', 't_wh_en').length,
    0
  );
  assert.equal(
    extractMarkdownOptionQuestions('Should we use SQLite or PostgreSQL?', 't_or_en').length,
    0
  );
});

test('extracts inline <think> tags, combines structured thinking, and formats Thought duration labels', () => {
  const inline = extractInlineThinkTag(
    '<think>\nCheck dna_tools.py first and handle lowercase bases.\n</think>\n\nAdded `count_bases()` to `dna_tools.py`.'
  );
  assert.equal(inline.inlineThinking, 'Check dna_tools.py first and handle lowercase bases.');
  assert.equal(inline.cleanMarkdown, 'Added `count_bases()` to `dna_tools.py`.');
  assert.equal(inline.unclosedThink, false);

  const streamingOpen = extractInlineThinkTag('<think>Inspecting sequence file');
  assert.equal(streamingOpen.inlineThinking, 'Inspecting sequence file');
  assert.equal(streamingOpen.cleanMarkdown, '');
  assert.equal(streamingOpen.unclosedThink, true);

  const combined = resolveTurnThinking({
    thinkingText: 'Step 1: verify FASTA header format.',
    assistantResponse: 'Completed FASTA validation.',
  });
  assert.equal(combined.thinkingText, 'Step 1: verify FASTA header format.');
  assert.equal(combined.cleanResponse, 'Completed FASTA validation.');

  assert.equal(formatThoughtDurationLabel(undefined), 'Thought');
  assert.equal(formatThoughtDurationLabel(1000), 'Thought for 1 second');
  assert.equal(formatThoughtDurationLabel(8200), 'Thought for 8 seconds');
  assert.equal(formatThoughtDurationLabel(72000), 'Thought for 1m 12s');
});
