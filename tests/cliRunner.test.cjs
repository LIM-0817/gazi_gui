const { test, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { EventEmitter } = require('node:events');
const childProcess = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'gazi-cli-'));
const rootPath = path.join(fixture, 'workspace');
fs.mkdirSync(rootPath);
mock.method(os, 'homedir', () => fixture);
after(() => {
  mock.restoreAll();
  fs.rmSync(fixture, { recursive: true, force: true });
});

// No actual executables, accounts or SSH hosts are used.
let lastChild;
const spawn = mock.method(childProcess, 'spawn', (bin, args, options) => {
  const child = Object.assign(new EventEmitter(), {
    bin, args, options, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
  });
  lastChild = child;
  return child;
});
mock.method(childProcess, 'execFile', () => { throw new Error('Unexpected process execution'); });
const runner = require('../electron/cliRunner.cjs');
const { listSSHConfigHosts } = require('../electron/sshConfig.cjs');
let serial = 0;
const prompt = '--text for an agent\n테스트';
async function run(extra) {
  const events = [];
  const opts = { requestId: 'req_' + ++serial, provider: 'codex-cli', prompt, sshHost: 'server', cwd: '~/work', ...extra };
  await runner.startCLIStream(opts, e => events.push(e));
  return { events, opts, child: lastChild };
}

test('all agents use stdin and decode UTF-8 across chunk boundaries', async () => {
  const outputs = {
    'codex-cli': [
      { type: 'thread.started', thread_id: 'session-a' },
      { type: 'item.completed', item: { type: 'agent_message', text: '가나다' } },
      { type: 'turn.completed' },
    ],
    'claude-cli': [{ type: 'result', subtype: 'success', result: '가나다' }],
    'agy-cli': [{ event: 'result', result: { status: 'SUCCESS', response: '가나다' } }],
  };
  for (const [provider, output] of Object.entries(outputs)) {
    const { child, events } = await run({ provider });
    assert.ok(!child.args.join(' ').includes(prompt));
    const sent = child.stdin.read().toString();
    assert.equal(provider === 'agy-cli' ? JSON.parse(sent).message.content : sent, prompt);
    const bytes = Buffer.from(output.map(o => JSON.stringify(o)).join('\n'));
    const split = bytes.indexOf('가') + 1;
    child.stdout.write(bytes.subarray(0, split));
    child.stdout.write(bytes.subarray(split));
    child.emit('close', 0, null);
    assert.equal(events.find(e => e.type === 'delta')?.text, '가나다');
    assert.equal(events.at(-1).type, 'done');
  }
});

test('nonzero exit or truncated stream cannot mark a partial answer done', async () => {
  for (const code of [0, 1]) {
    const { child, events } = await run();
    child.stdout.write('{"type":"item.completed","item":{"type":"agent_message","text":"partial"}}\n');
    if (code) child.stdout.write('{"type":"turn.completed"}\n');
    child.emit('close', code, null);
    assert.equal(events.at(-1).type, 'error');
  }
});

test('invalid agent settings, unknown cwd and invalid session IDs never spawn', async () => {
  const count = spawn.mock.callCount();
  for (const extra of [
    { cwd: path.join(fixture, 'missing'), sshHost: undefined },
    { modelId: '-option' }, { effort: '-option' }, { sshHost: '-option' },
    { resumeSessionId: '..' }, { provider: 'unsupported' },
  ]) {
    const { events } = await run(extra);
    assert.equal(events.at(-1)?.type, 'error');
  }
  assert.equal(spawn.mock.callCount(), count);
});

test('same-workspace sessions cannot be concurrently resumed and forked', async () => {
  const id = '01234567-1234-5678-abcd-0123456789ab';
  const index = path.join(fixture, '.codex', 'sessions');
  fs.mkdirSync(index, { recursive: true });
  const lines = [
    { type: 'session_meta', payload: { id, cwd: rootPath } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Question' }] } },
  ];
  fs.writeFileSync(path.join(index, 'rollout-' + id + '.jsonl'), lines.map(l => JSON.stringify(l)).join('\n'));
  const session = { sessionId: id, provider: 'codex-cli', cwd: rootPath };
  assert.equal((await runner.loadCLISessionTurns(session)).turns[0].userPrompt, 'Question');
  assert.equal((await runner.loadCLISessionTurns({ ...session, cwd: fixture })).ok, false);
  const bin = path.join(fixture, '.local', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'codex'), '', { mode: 0o700 });
  const opts = { sshHost: undefined, cwd: rootPath };
  const live = await run({ ...opts, resumeSessionId: id });
  assert.ok(live.child.args.includes('resume'));
  const other = await run({ ...opts, forkSessionId: id });
  assert.equal(other.events.at(-1)?.type, 'error');
  runner.abortCLIStream(live.opts.requestId);
  live.child.emit('close', null, 'SIGTERM');
  assert.equal(live.events.at(-1).type, 'aborted');
});

test('explorer reads only regular files under its root', async () => {
  const filePath = path.join(rootPath, 'notes.txt');
  const external = path.join(fixture, 'outside.txt');
  fs.writeFileSync(filePath, 'hello');
  fs.writeFileSync(external, 'outside');
  const link = path.join(rootPath, 'link');
  fs.symlinkSync(external, link);
  assert.equal((await runner.readWorkspaceFilePreview({ rootPath, filePath })).content, 'hello');
  for (const target of [external, link, rootPath]) {
    assert.equal((await runner.readWorkspaceFilePreview({ rootPath, filePath: target })).ok, false);
  }
  assert.equal((await runner.listWorkspaceEntries({ rootPath, dirPath: fixture })).ok, false);

  // Image preview returns safe base64 data URLs for regular inside-root images (relative, absolute, file://)
  const plotsDir = path.join(rootPath, 'plots');
  fs.mkdirSync(plotsDir, { recursive: true });
  const pngBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
  );
  const insidePng = path.join(plotsDir, 'sweep.png');
  const outsidePng = path.join(fixture, 'outside-secret.png');
  const symlinkPng = path.join(plotsDir, 'linked.png');
  fs.writeFileSync(insidePng, pngBytes);
  fs.writeFileSync(outsidePng, pngBytes);
  fs.symlinkSync(outsidePng, symlinkPng);

  const relRes = await runner.readWorkspaceFilePreview({ rootPath, filePath: 'plots/sweep.png' });
  assert.equal(relRes.ok, true);
  assert.equal(relRes.imageMimeType, 'image/png');
  assert.ok(relRes.imageDataUrl.startsWith('data:image/png;base64,'));

  const fileUriRes = await runner.readWorkspaceFilePreview({
    rootPath,
    filePath: `file://${insidePng}`,
  });
  assert.equal(fileUriRes.ok, true);
  assert.equal(fileUriRes.imageDataUrl, relRes.imageDataUrl);

  for (const forbiddenImg of [outsidePng, '../outside-secret.png', symlinkPng]) {
    const denied = await runner.readWorkspaceFilePreview({ rootPath, filePath: forbiddenImg });
    assert.equal(denied.ok, false);
    assert.equal(denied.imageDataUrl, undefined);
  }

  // Dedicated readAgentImagePreview allows magic-byte-verified images in temp/sibling dirs
  // while rejecting spoofed non-image files, symlinks, and credential directories (.ssh)
  const agentOutsideTmpRes = await runner.readAgentImagePreview({
    rootPath,
    filePath: outsidePng,
  });
  assert.equal(agentOutsideTmpRes.ok, true);
  assert.ok(agentOutsideTmpRes.imageDataUrl.startsWith('data:image/png;base64,'));

  const spoofedSecretAsPng = path.join(plotsDir, 'not-an-image.png');
  fs.writeFileSync(spoofedSecretAsPng, 'OPENAI_API_KEY=sk-secret-not-png-bytes');
  const spoofRes = await runner.readAgentImagePreview({
    rootPath,
    filePath: spoofedSecretAsPng,
  });
  assert.equal(spoofRes.ok, false);
  assert.equal(spoofRes.imageDataUrl, undefined);

  const sshSecretDir = path.join(fixture, '.ssh-test-cred');
  const realSshDir = path.join(rootPath, '.ssh');
  fs.mkdirSync(sshSecretDir, { recursive: true });
  fs.mkdirSync(realSshDir, { recursive: true });
  const sshDirPng = path.join(realSshDir, 'hidden.png');
  fs.writeFileSync(sshDirPng, pngBytes);
  assert.equal((await runner.readAgentImagePreview({ rootPath, filePath: sshDirPng })).ok, false);
  assert.equal((await runner.readAgentImagePreview({ rootPath, filePath: symlinkPng })).ok, false);
});

test('SSH config handles recursive Includes and Match boundaries', () => {
  const ssh = path.join(fixture, '.ssh');
  fs.mkdirSync(ssh);
  fs.writeFileSync(path.join(ssh, 'config'), 'Include *.conf\nHost=server -invalid *\nMatch all\n  Port 99');
  fs.writeFileSync(path.join(ssh, 'extra.conf'), 'Include config\nHost other\n  Port 2222');
  assert.deepEqual(listSSHConfigHosts(), [{ alias: 'other', port: 2222 }, { alias: 'server' }]);
});

test('all three CLI providers emit redacted work steps and thinking events cleanly', async () => {
  // 1) Codex CLI: command_execution + file_change + redacted reasoning event
  {
    const { child, events } = await run({ provider: 'codex-cli' });
    const lines = [
      { type: 'thread.started', thread_id: 'session-steps-codex' },
      {
        type: 'item.completed',
        item: {
          id: 'r1',
          type: 'reasoning',
          text: 'Inspecting dna_tools.py before running tests (Authorization: Bearer sk-secret1234567890abcdef)',
        },
      },
      {
        type: 'item.started',
        item: {
          id: 'cmd1',
          type: 'command_execution',
          command: "/bin/zsh -lc 'Authorization: Bearer sk-secret1234567890abcdef pytest -q'",
          status: 'in_progress',
        },
      },
      {
        type: 'item.completed',
        item: {
          id: 'cmd1',
          type: 'command_execution',
          command: "/bin/zsh -lc 'Authorization: Bearer sk-secret1234567890abcdef pytest -q'",
          status: 'completed',
          exit_code: 0,
        },
      },
      {
        type: 'item.completed',
        item: {
          id: 'fc1',
          type: 'file_change',
          changes: [{ path: '~/work/dna_tools.py', kind: 'update' }],
          status: 'completed',
        },
      },
      { type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'All tests passed.' } },
      { type: 'turn.completed' },
    ];
    child.stdout.write(lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    child.emit('close', 0, null);

    const stepEvents = events.filter((e) => e.type === 'step').map((e) => e.step);
    const thinkingEvents = events.filter((e) => e.type === 'thinking').map((e) => e.text);
    assert.ok(stepEvents.length >= 3);
    assert.equal(thinkingEvents.length, 1);
    assert.match(thinkingEvents[0], /Inspecting dna_tools\.py/);
    assert.ok(!JSON.stringify(stepEvents).includes('Inspecting dna_tools.py'));
    assert.ok(!JSON.stringify(events).includes('sk-secret1234567890abcdef'));
    assert.equal(stepEvents[0].label, 'Run command');
    assert.equal(stepEvents[0].status, 'running');
    assert.ok(stepEvents[0].detail.includes('pytest -q'));
    assert.equal(stepEvents[1].status, 'done');
    assert.equal(stepEvents[2].label, 'Edit file');
    assert.equal(stepEvents[2].detail, 'dna_tools.py');
  }

  // 2) Claude Code CLI: thinking_delta + streaming tool_use + input_json_delta + tool_result
  {
    const { child, events } = await run({ provider: 'claude-cli' });
    const lines = [
      {
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'thinking_delta', thinking: 'Checking notes.md structure first.' },
        },
      },
      {
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          index: 1,
          content_block: { type: 'tool_use', id: 'toolu_1', name: 'Read', input: {} },
        },
      },
      {
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          index: 1,
          delta: { type: 'input_json_delta', partial_json: '{"file_path":"~/work/notes.md"}' },
        },
      },
      { type: 'stream_event', event: { type: 'content_block_stop', index: 1 } },
      {
        type: 'user',
        message: {
          content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok', is_error: false }],
        },
      },
      { type: 'result', subtype: 'success', result: 'Read notes.md.' },
    ];
    child.stdout.write(lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    child.emit('close', 0, null);

    const stepEvents = events.filter((e) => e.type === 'step').map((e) => e.step);
    const thinkingText = events
      .filter((e) => e.type === 'thinking')
      .map((e) => e.text)
      .join('');
    assert.equal(thinkingText, 'Checking notes.md structure first.');
    assert.ok(!JSON.stringify(stepEvents).includes('Checking notes.md'));
    assert.equal(stepEvents[0].label, 'Read file');
    assert.equal(stepEvents[0].status, 'running');
    assert.equal(stepEvents[1].detail, 'notes.md');
    assert.equal(stepEvents.at(-1).status, 'done');
  }

  // 3) Antigravity CLI: thinking step_update + tool step_update ACTIVE -> DONE
  {
    const { child, events } = await run({ provider: 'agy-cli' });
    const lines = [
      {
        event: 'step_update',
        step_update: {
          step_index: 1,
          state: 'ACTIVE',
          step_type: 'thinking',
          text_delta: 'Let us count amino acids in insulin.fasta.',
        },
      },
      {
        event: 'step_update',
        step_update: {
          step_index: 2,
          state: 'ACTIVE',
          step_type: 'read_file',
          args: { Path: '~/work/insulin.fasta' },
        },
      },
      {
        event: 'step_update',
        step_update: {
          step_index: 2,
          state: 'DONE',
          step_type: 'read_file',
          args: { Path: '~/work/insulin.fasta' },
        },
      },
      { event: 'result', result: { status: 'SUCCESS', response: '51 amino acids.' } },
    ];
    child.stdout.write(lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    child.emit('close', 0, null);

    const stepEvents = events.filter((e) => e.type === 'step').map((e) => e.step);
    const thinkingText = events
      .filter((e) => e.type === 'thinking')
      .map((e) => e.text)
      .join('');
    assert.equal(thinkingText, 'Let us count amino acids in insulin.fasta.');
    assert.equal(stepEvents.length, 2);
    assert.equal(stepEvents[0].label, 'Read file');
    assert.equal(stepEvents[0].detail, 'insulin.fasta');
    assert.equal(stepEvents[0].status, 'running');
    assert.equal(stepEvents[1].status, 'done');
  }
});

test('all three CLI providers emit structured interactive option questions cleanly', async () => {
  // 1) Claude Code AskUserQuestion via streamed input_json_delta
  {
    const { child, events } = await run({ provider: 'claude-cli' });
    const payload = {
      questions: [
        {
          header: 'Storage',
          question: 'Which backend should we use?',
          multiSelect: false,
          options: [
            { label: 'SQLite (Recommended)', description: 'Embedded file DB' },
            { label: 'PostgreSQL', description: 'Remote SQL server' },
          ],
        },
      ],
    };
    const lines = [
      {
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'tool_use', id: 'toolu_ask_1', name: 'AskUserQuestion', input: {} },
        },
      },
      {
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'input_json_delta', partial_json: JSON.stringify(payload) },
        },
      },
      { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } },
      { type: 'result', subtype: 'success', result: '' },
    ];
    child.stdout.write(lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    child.emit('close', 0, null);

    const optEvent = events.find((e) => e.type === 'options');
    assert.ok(optEvent);
    assert.equal(optEvent.questions[0].header, 'Storage');
    assert.equal(optEvent.questions[0].options[0].label, 'SQLite');
    assert.equal(optEvent.questions[0].options[0].recommended, true);
    assert.equal(events.at(-1).type, 'done');
  }

  // 2) Antigravity CLI ask_question step_update
  {
    const { child, events } = await run({ provider: 'agy-cli' });
    const lines = [
      {
        event: 'step_update',
        step_update: {
          step_index: 5,
          state: 'ACTIVE',
          step_type: 'ask_question',
          args: {
            questions: [
              {
                question: 'Pick output formats',
                is_multi_select: true,
                options: ['(Recommended) CSV', 'FASTA', 'JSON'],
              },
            ],
          },
        },
      },
      { event: 'result', result: { status: 'SUCCESS', response: '' } },
    ];
    child.stdout.write(lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    child.emit('close', 0, null);

    const optEvent = events.find((e) => e.type === 'options');
    assert.ok(optEvent);
    assert.equal(optEvent.questions[0].multiSelect, true);
    assert.equal(optEvent.questions[0].options[0].label, 'CSV');
    assert.equal(optEvent.questions[0].options[0].recommended, true);
    assert.equal(events.at(-1).type, 'done');
  }

  // 3) Codex CLI request_user_input item
  {
    const { child, events } = await run({ provider: 'codex-cli' });
    const lines = [
      { type: 'thread.started', thread_id: 'session-opts-codex' },
      {
        type: 'item.completed',
        item: {
          id: 'ask_codex_1',
          type: 'request_user_input',
          question: 'Choose test runner',
          options: ['pytest (Recommended)', 'unittest'],
        },
      },
      { type: 'turn.completed' },
    ];
    child.stdout.write(lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    child.emit('close', 0, null);

    const optEvent = events.find((e) => e.type === 'options');
    assert.ok(optEvent);
    assert.equal(optEvent.questions[0].question, 'Choose test runner');
    assert.equal(optEvent.questions[0].options[0].label, 'pytest');
    assert.equal(optEvent.questions[0].options[0].recommended, true);
    assert.equal(events.at(-1).type, 'done');
  }
});

test('all three CLI providers emit redacted unified diffs and +/- stats on file edit work steps', async () => {
  // 1) Claude Code Edit tool with old_string -> new_string
  {
    const { child, events } = await run({ provider: 'claude-cli' });
    const editInput = {
      file_path: '~/work/dna.py',
      old_string: 'MAX_LEN = 100\nAPI_KEY = "sk-proj-1234567890abcdefghijklmnop"\n',
      new_string: 'MAX_LEN = 250\nAPI_KEY = os.environ["OPENAI_API_KEY"]\n',
    };
    const lines = [
      {
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', id: 'toolu_edit_1', name: 'Edit', input: editInput }],
        },
      },
      {
        type: 'user',
        message: {
          content: [{ type: 'tool_result', tool_use_id: 'toolu_edit_1', content: 'Updated', is_error: false }],
        },
      },
      { type: 'result', subtype: 'success', result: 'Updated dna.py.' },
    ];
    child.stdout.write(lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    child.emit('close', 0, null);

    const editStep = events.filter((e) => e.type === 'step').map((e) => e.step).at(-1);
    assert.equal(editStep.kind, 'edit');
    assert.equal(editStep.detail, 'dna.py');
    assert.equal(editStep.additions, 2);
    assert.equal(editStep.deletions, 2);
    assert.ok(editStep.diff.includes('--- a/dna.py'));
    assert.ok(editStep.diff.includes('-MAX_LEN = 100'));
    assert.ok(editStep.diff.includes('+MAX_LEN = 250'));
    assert.ok(!editStep.diff.includes('sk-proj-1234567890'), 'Diff must redact secret tokens');
  }

  // 2) Antigravity CLI edit_file with Target -> Replacement
  {
    const { child, events } = await run({ provider: 'agy-cli' });
    const lines = [
      {
        event: 'step_update',
        step_update: {
          step_index: 3,
          state: 'DONE',
          step_type: 'edit_file',
          args: {
            Path: '~/work/fold.py',
            Target: 'temp = 300\n',
            Replacement: 'temp = 310\npressure = 1.0\n',
          },
        },
      },
      { event: 'result', result: { status: 'SUCCESS', response: 'Done.' } },
    ];
    child.stdout.write(lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    child.emit('close', 0, null);

    const editStep = events.filter((e) => e.type === 'step').map((e) => e.step).at(-1);
    assert.equal(editStep.kind, 'edit');
    assert.equal(editStep.detail, 'fold.py');
    assert.equal(editStep.additions, 2);
    assert.equal(editStep.deletions, 1);
    assert.ok(editStep.diff.includes('+pressure = 1.0'));
  }

  // 3) Codex CLI file_change item with patch
  {
    const { child, events } = await run({ provider: 'codex-cli' });
    const lines = [
      { type: 'thread.started', thread_id: 'session-diff-codex' },
      {
        type: 'item.completed',
        item: {
          id: 'fc_1',
          type: 'file_change',
          changes: [
            {
              path: '~/work/seq.py',
              kind: 'update',
              diff: '@@ -1,2 +1,2 @@\n-bases = "ATCG"\n+bases = "AUCG"',
            },
          ],
        },
      },
      { type: 'turn.completed' },
    ];
    child.stdout.write(lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    child.emit('close', 0, null);

    const editStep = events.filter((e) => e.type === 'step').map((e) => e.step).at(-1);
    assert.equal(editStep.kind, 'edit');
    assert.equal(editStep.detail, 'seq.py');
    assert.equal(editStep.additions, 1);
    assert.equal(editStep.deletions, 1);
    assert.ok(editStep.diff.includes('--- a/seq.py'));
    assert.ok(editStep.diff.includes('+bases = "AUCG"'));
  }
});
