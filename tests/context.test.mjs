import test from 'node:test';
import assert from 'node:assert/strict';
import { contextFor, mergeInputs, nativeSessionFor } from '../src/store/context.ts';

const key = 'claude-cli@dev';
const root = {
  id: 'root', workspaceId: 'ws', parentThreadId: null, forkFromTurnId: null,
  cliSessions: { [key]: {sessionId: 'session', workingDir: '/repo', lastTurnId: 'a', contextTurnIds: ['a']} },
};
const child = {id: 'child', workspaceId: 'ws', parentThreadId: 'root', forkFromTurnId: 'a'};
const a = {
  id: 'a', threadId: 'root', workspaceId: 'ws', index: 0, status: 'done', sourceTurnIds: [],
  userPrompt: 'private prompt', assistantResponse: 'selected text + other details',
  attachments: [{content: 'private file'}],
};
const b = {...a, id: 'b', threadId: 'child', sourceTurnIds: ['a']};
const merge = {
  ...a, id: 'm', kind: 'merge', index: 1, sourceTurnIds: ['b'], assistantResponse: 'conclusion',
  mergedFromTitle: 'private title', mergedFromThreadId: 'child',
};
const ctx = (target, turns, ...others) => contextFor('ws', [target, ...others], turns, target.id);
const native = (report, dir = '/repo') => nativeSessionFor(report, 'claude-cli', key, dir);

test('native fork requires exact, complete history in the same folder', () => {
  const report = ctx(child, [a], root);
  assert.equal(native(report).forkSessionId, 'session');
  assert.equal(native(report, '/other').forkSessionId, undefined);
  assert.equal(native(ctx({...child, forkSnapshot: 'selected'}, [a], root)).forkSessionId, undefined);
  assert.equal(native(ctx(child, [a, merge, b], root)).forkSessionId, undefined);
});

test('selected snippets exclude raw prompts, files, trailing text and native parent state', () => {
  const report = ctx({...child, anchorSnippet: 'selected text'}, [a], root);
  const [item] = report.effectiveTurns;
  assert.equal(item.turn.assistantResponse, 'selected text');
  assert.equal(item.turn.attachments, undefined);
  assert.notEqual(item.turn.userPrompt, a.userPrompt);
  assert.deepEqual(native(report), {});
  assert.equal(a.attachments.length, 1);
});

test('native resume fails closed on missing stamps, stale prefixes or different targets', () => {
  assert.equal(native(ctx(root, [a])).resumeSessionId, 'session');
  for (const ids of [undefined, ['missing', 'a'], ['a', 'missing']]) {
    const stale = {...root, cliSessions: {[key]: {...root.cliSessions[key], contextTurnIds: ids}}};
    assert.deepEqual(native(ctx(stale, [a])), {});
  }
  assert.deepEqual(native(ctx(root, [a]), '/other'), {});
  assert.deepEqual(nativeSessionFor(ctx(root, [a]), 'claude-cli', 'claude-cli@prod', '/repo'), {});
});

test('merge transmits only the conclusion and is invalidated by a muted input', () => {
  const report = ctx(root, [a, b, merge], child);
  assert.deepEqual(native(report), {resumeSessionId: 'session', pendingMergedBlocks: ['conclusion']});
  assert.equal(report.effectiveTurns[1].turn.attachments, undefined);
  assert.deepEqual(mergeInputs(ctx(child, [a, b, merge], root)), [b]);
  const muted = ctx(root, [a, {...b, excludedFromContext: true}, merge], child);
  assert.deepEqual(muted.effectiveTurns.map(t => t.turn.id), ['a']);
  const afterMerge = {...root, cliSessions: {[key]: {...root.cliSessions[key], lastTurnId: 'm', contextTurnIds: ['a','m']}}};
  assert.deepEqual(native(ctx(afterMerge, [a, {...b, excludedFromContext: true}, merge], child)), {});
});

test('sibling, remote lane and post-fork turns never join inherited history', () => {
  const other = {...root, id: 'other'};
  const sibling = {...child, id: 'sibling'};
  const report = ctx(child, [a, b, merge, {...b,id:'c',threadId:'sibling'}, {...a,id:'d',threadId:'other'}], root, sibling, other);
  assert.deepEqual(report.effectiveTurns.map(t => t.turn.id), ['a','b']);
  assert.equal(report.totalBlockedAfterForkTurns, 1);
});

test('empty fork at depth two cannot inherit any grandparent turns', () => {
  const clean = {...child, id: 'clean', parentThreadId: 'child', forkFromTurnId: null};
  assert.deepEqual(ctx(clean, [a], root, child).effectiveTurns, []);
});

test('missing fork IDs, cycles and foreign parents block context construction', () => {
  assert.equal(ctx(child, [], root), null);
  assert.equal(ctx(child, [a], {...root, parentThreadId: 'child', forkFromTurnId:'b'}), null);
  assert.equal(ctx(child, [a], {...root, workspaceId:'other'}), null);
});

test('a streaming fork stays frozen, including after parent completion', () => {
  const frozen = {...child, forkSnapshot:'selected'};
  for (const status of ['streaming', 'done']) {
    const report = ctx(frozen, [{...a, status}, b], root);
    assert.deepEqual(report.effectiveTurns.map(t => t.turn.assistantResponse), ['selected', b.assistantResponse]);
  }
  assert.deepEqual(ctx(frozen, [{...a,status:'error'},b], root).effectiveTurns, []);
});

test('compact turn supersedes compacted turns and merges while preserving pre-compact child forks', () => {
  const compactTurn = {
    ...a,
    id: 'cmp',
    kind: 'compact',
    index: 2,
    userPrompt: '/compact',
    assistantResponse: 'Compacted summary covering turn a and merged conclusion',
    compactedTurnIds: ['a', 'm'],
    compactedCount: 2,
    compactedMergeCount: 1,
    sourceTurnIds: ['a', 'm'],
    attachments: undefined,
  };
  const followUp = {
    ...a,
    id: 'd',
    index: 3,
    userPrompt: 'next question',
    assistantResponse: 'next answer',
    sourceTurnIds: ['cmp'],
    attachments: undefined,
  };
  const postCompactChild = {
    id: 'postChild',
    workspaceId: 'ws',
    parentThreadId: 'root',
    forkFromTurnId: 'cmp',
  };

  // Root thread uses compact summary + followUp instead of a & m
  const rootReport = ctx(root, [a, b, merge, compactTurn, followUp], child);
  assert.deepEqual(
    rootReport.effectiveTurns.map((t) => t.turn.id),
    ['cmp', 'd']
  );
  assert.equal(rootReport.effectiveTurns[0].turn.userPrompt, '[Compacted conversation summary]');

  // Pre-compact child forked from 'a' still inherits original 'a' untouched
  const preForkReport = ctx(child, [a, b, merge, compactTurn, followUp], root);
  assert.deepEqual(
    preForkReport.effectiveTurns.map((t) => t.turn.id),
    ['a', 'b']
  );

  // Post-compact child forked from 'cmp' inherits only the compact checkpoint
  const postForkReport = ctx(postCompactChild, [a, b, merge, compactTurn, followUp], root, child);
  assert.deepEqual(
    postForkReport.effectiveTurns.map((t) => t.turn.id),
    ['cmp']
  );

  // Muting the compact turn restores original turns a & m (and invalidates d derived from cmp)
  const mutedCompact = {...compactTurn, excludedFromContext: true};
  const restoredReport = ctx(root, [a, b, merge, mutedCompact, followUp], child);
  assert.deepEqual(
    restoredReport.effectiveTurns.map((t) => t.turn.id),
    ['a', 'm']
  );
});

test('detached cross-agent merge remains valid after source agent removal', () => {
  const detachedMerge = {
    ...a,
    id: 'm_detached',
    kind: 'merge',
    index: 1,
    sourceTurnIds: [],
    mergedFromThreadId: undefined,
    mergedFromTurnId: undefined,
    mergedFromBranchName: 'main',
    mergedFromAgentLabel: 'Codex CLI · removed',
    assistantResponse: 'Standalone preserved conclusion from removed agent',
    attachments: undefined,
  };
  const afterDetached = {
    ...a,
    id: 'after_detached',
    index: 2,
    userPrompt: 'continue using preserved conclusion',
    assistantResponse: 'continued answer',
    sourceTurnIds: ['a', 'm_detached'],
    attachments: undefined,
  };
  const report = ctx(root, [a, detachedMerge, afterDetached]);
  assert.deepEqual(
    report.effectiveTurns.map((t) => t.turn.id),
    ['a', 'm_detached', 'after_detached']
  );
});
