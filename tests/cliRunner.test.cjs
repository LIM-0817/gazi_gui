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
});

test('SSH config handles recursive Includes and Match boundaries', () => {
  const ssh = path.join(fixture, '.ssh');
  fs.mkdirSync(ssh);
  fs.writeFileSync(path.join(ssh, 'config'), 'Include *.conf\nHost=server -invalid *\nMatch all\n  Port 99');
  fs.writeFileSync(path.join(ssh, 'extra.conf'), 'Include config\nHost other\n  Port 2222');
  assert.deepEqual(listSSHConfigHosts(), [{ alias: 'other', port: 2222 }, { alias: 'server' }]);
});
