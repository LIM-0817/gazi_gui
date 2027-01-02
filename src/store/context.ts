import type { CLIProvider, CLISessionBinding, ContextLineageReport, ThreadNode, Turn } from '../types';

export function eligible(turn: Turn) {
  return !turn.excludedFromContext && turn.status === 'done' &&
    !!turn.assistantResponse.trim() && turn.assistantResponse !== '*(생성이 중단되었습니다)*';
}

// Only this projection may be used as model history. Keep display data intact.
export function contextFor(workspaceId: string | null, threads: ThreadNode[], turns: Turn[], id: string): ContextLineageReport | null {
  if (!workspaceId) return null;
  const nodes = new Map<string, ThreadNode>();
  for (const t of threads) {
    if (t.workspaceId !== workspaceId) continue;
    if (nodes.has(t.id)) return null;
    nodes.set(t.id, t);
  }
  const targetThread = nodes.get(id);
  if (!targetThread) return null;
  const rows = new Map<string, Turn[]>();
  const byId = new Map<string, Turn>();
  for (const t of turns) {
    if (t.workspaceId !== workspaceId || !nodes.has(t.threadId)) continue;
    if (byId.has(t.id)) return null;
    byId.set(t.id, t);
    const list = rows.get(t.threadId) ?? [];
    list.push(t);
    rows.set(t.threadId, list);
  }
  for (const list of rows.values()) list.sort((a,b) => a.index - b.index);

  const chain: ThreadNode[] = [];
  const visited = new Set<string>();
  let emptyBoundary: ThreadNode | undefined;
  let cursor: ThreadNode = targetThread;
  while (true) {
    if (visited.has(cursor.id)) return null;
    visited.add(cursor.id);
    chain.unshift(cursor);
    if (cursor.parentThreadId === null) {
      if (cursor.forkFromTurnId !== null) return null;
      break;
    }
    // An empty-parent fork starts a clean conversation, including at depth > 1.
    if (cursor.forkFromTurnId === null) {
      if (cursor.anchorSnippet || cursor.forkSnapshot !== undefined) return null;
      emptyBoundary ??= cursor;
    }
    const parent = nodes.get(cursor.parentThreadId);
    if (!parent) return null;
    cursor = parent;
  }
  if (emptyBoundary) chain.splice(0, chain.indexOf(emptyBoundary));

  // A muted source also invalidates replies and summaries derived from it.
  const safe = new Map<string, boolean>();
  function validSource(key: string, consumer: ThreadNode): boolean {
    const input = byId.get(key);
    if (!input) return false;
    if (input.status !== 'streaming') return valid(input);
    if (input.excludedFromContext || !input.sourceTurnIds) return false;
    // Descendants can depend on a frozen prefix while its parent is still writing.
    let node: ThreadNode | undefined = consumer;
    const seen = new Set<string>();
    while (node && !seen.has(node.id)) {
      seen.add(node.id);
      if (node.forkFromTurnId === key && node.parentThreadId === input.threadId &&
          node.forkSnapshot && input.assistantResponse.startsWith(node.forkSnapshot)) {
        return input.sourceTurnIds.every(id => {
          const parent = byId.get(id);
          return !!parent && valid(parent);
        });
      }
      node = nodes.get(node.parentThreadId ?? '');
    }
    return false;
  }
  function valid(t: Turn): boolean {
    if (safe.has(t.id)) return safe.get(t.id)!;
    safe.set(t.id, false);
    if (!eligible(t)) return false;
    if (t.sourceTurnIds) {
      for (const source of t.sourceTurnIds) {
        if (!validSource(source, nodes.get(t.threadId)!)) return false;
      }
    } else {
      // Older records have no provenance. Conservatively check their possible inputs.
      if (t.kind === 'merge') {
        const child = nodes.get(t.mergedFromThreadId ?? '');
        const inputs = rows.get(child?.id ?? '') ?? [];
        const end = inputs.findIndex(x => x.id === t.mergedFromTurnId);
        if (child?.parentThreadId !== t.threadId || end < 0 ||
            !inputs.slice(0, end + 1).every(valid)) return false;
      } else {
        const prior = rows.get(t.threadId) ?? [];
        for (const prev of prior) {
          if (prev.index >= t.index) break;
          if (prev.status !== 'error' && !valid(prev)) return false;
        }
        const node = nodes.get(t.threadId)!;
        if (node.parentThreadId !== null && node.forkFromTurnId !== null) {
          const fork = byId.get(node.forkFromTurnId);
          if (!fork || fork.threadId !== node.parentThreadId || !valid(fork)) return false;
        }
      }
    }
    safe.set(t.id, true);
    return true;
  }

  const inheritedSegments: ContextLineageReport['inheritedSegments'] = [];
  const effectiveTurns: ContextLineageReport['effectiveTurns'] = [];
  let totalBlockedAfterForkTurns = 0, totalMutedTurns = 0;
  for (const [i, thread] of chain.entries()) {
    const list = rows.get(thread.id) ?? [];
    if (list.some((t, index) => t.index !== index)) return null;
    const child = chain[i + 1];
    const end = child ? list.findIndex(t => t.id === child.forkFromTurnId) : list.length - 1;
    if (child && end < 0) return null;
    const includedTurns = list.slice(0, end + 1);
    const supersededIds = new Set<string>();
    for (const candidate of includedTurns) {
      if (candidate.kind === 'compact' && valid(candidate) && Array.isArray(candidate.compactedTurnIds)) {
        for (const cid of candidate.compactedTurnIds) {
          supersededIds.add(cid);
        }
      }
    }
    if (child) {
      const excludedAfterForkTurns = list.slice(end + 1);
      totalBlockedAfterForkTurns += excludedAfterForkTurns.length;
      inheritedSegments.push({thread, includedTurns, excludedAfterForkTurns});
    }
    for (const original of includedTurns) {
      if (original.excludedFromContext) totalMutedTurns++;
      const atFork = child && original.index === end;
      if (!atFork && supersededIds.has(original.id)) continue;
      const snapshot = atFork ? child.forkSnapshot : undefined;
      // A deliberately frozen streaming prefix is usable only at its own fork.
      const frozen = atFork && original.status === 'streaming' && validSource(original.id, child);
      if (!valid(original) && !frozen) continue;
      let turn = original.kind === 'merge'
        ? {...original, userPrompt: '[Merged branch conclusion]', attachments: undefined}
        : original.kind === 'compact'
        ? {...original, userPrompt: '[Compacted conversation summary]', attachments: undefined}
        : original;
      if (atFork) {
        const text = snapshot ?? original.assistantResponse;
        if (!text.trim() || !original.assistantResponse.startsWith(text)) continue;
        if (child.anchorSnippet) {
          if (!text.includes(child.anchorSnippet)) continue;
          turn = {...turn, userPrompt: '[Selected snippet]', assistantResponse: child.anchorSnippet, attachments: undefined};
        } else {
          turn = {...turn, assistantResponse: text};
        }
      }
      if (atFork) includedTurns[end] = turn;
      effectiveTurns.push({turn, threadTitle: thread.title, isInherited: !!child});
    }
  }
  return {targetThread, inheritedSegments, ownTurns: rows.get(id) ?? [], effectiveTurns,
    totalIncludedTurns: effectiveTurns.length, totalBlockedAfterForkTurns, totalMutedTurns};
}

export function mergeInputs(report: ContextLineageReport | null) {
  return report?.effectiveTurns.filter(item => !item.isInherited).map(item => item.turn) ?? [];
}

/**
 * Computes the turns from `sourceReport` (optionally up to `sourceTurnId`) that are not already
 * part of `targetReport`'s context (optionally up to `targetTurnId`).
 * Supports child->parent, parent->child, sibling->sibling, mid-branch node merges, and cross-agent Squad merges.
 */
export function mergeInputsForTarget(
  sourceReport: ContextLineageReport | null,
  targetReport?: ContextLineageReport | null,
  opts?: {
    sourceTurnId?: string | null;
    targetTurnId?: string | null;
    crossZone?: boolean;
  }
): Turn[] {
  if (!sourceReport) return [];
  let sourceItems = sourceReport.effectiveTurns;
  if (opts?.sourceTurnId) {
    const idx = sourceItems.findIndex((item) => item.turn.id === opts.sourceTurnId);
    if (idx >= 0) {
      sourceItems = sourceItems.slice(0, idx + 1);
    } else {
      const cmpIdx = sourceItems.findIndex(
        (item) =>
          item.turn.kind === 'compact' &&
          item.turn.compactedTurnIds?.includes(opts.sourceTurnId!)
      );
      if (cmpIdx >= 0) {
        sourceItems = sourceItems.slice(0, cmpIdx + 1);
      }
    }
  }

  if (opts?.crossZone) {
    const ownOnly = sourceItems.filter((item) => !item.isInherited).map((item) => item.turn);
    return ownOnly.length > 0 ? ownOnly : sourceItems.map((item) => item.turn);
  }

  if (!targetReport) {
    return sourceItems.filter((item) => !item.isInherited).map((item) => item.turn);
  }

  let targetItems = targetReport.effectiveTurns;
  if (opts?.targetTurnId) {
    const tIdx = targetItems.findIndex((item) => item.turn.id === opts.targetTurnId);
    if (tIdx >= 0) {
      targetItems = targetItems.slice(0, tIdx + 1);
    } else {
      const ownOrder = targetReport.ownTurns;
      const rawTargetIdx = ownOrder.findIndex((t) => t.id === opts.targetTurnId);
      if (rawTargetIdx >= 0) {
        const allowedIds = new Set(ownOrder.slice(0, rawTargetIdx + 1).map((t) => t.id));
        targetItems = targetItems.filter(
          (item) => item.isInherited || allowedIds.has(item.turn.id)
        );
      }
    }
  }

  const existingInTarget = new Set(targetItems.map((item) => item.turn.id));
  for (const item of targetItems) {
    if (item.turn.kind === 'compact' && Array.isArray(item.turn.compactedTurnIds)) {
      for (const cid of item.turn.compactedTurnIds) {
        existingInTarget.add(cid);
      }
    }
  }

  return sourceItems
    .filter((item) => !existingInTarget.has(item.turn.id))
    .map((item) => item.turn);
}

/**
 * Returns true if `turn` is a merge commit and no subsequent chat or compact turn has been sent
 * on its destination branch (and no child branch has forked from this merge commit).
 */
export function canUndoMergeTurn(
  turn: Turn | null | undefined,
  threads: ThreadNode[],
  turns: Turn[]
): boolean {
  if (!turn || turn.kind !== 'merge') return false;
  const threadTurns = turns
    .filter((t) => t.threadId === turn.threadId)
    .sort((a, b) => a.index - b.index);
  if (threadTurns.some((t) => t.status === 'streaming')) return false;
  const laterTurns = threadTurns.filter((t) => t.index > turn.index);
  if (laterTurns.some((t) => t.kind !== 'merge')) return false;
  if (threads.some((th) => th.parentThreadId === turn.threadId && th.forkFromTurnId === turn.id)) {
    return false;
  }
  return true;
}

// Native sessions have hidden state. Only reuse one when its entire visible prefix
// still matches, never for a selected snippet, partial fork or invalidated source.
export function nativeSessionFor(
  report: ContextLineageReport, provider: CLIProvider, key: string, workingDir?: string,
): { resumeSessionId?: string; forkSessionId?: string; pendingMergedBlocks?: string[] } {
  const { targetThread, effectiveTurns, ownTurns } = report;
  if (report.totalMutedTurns) return {};
  const matches = (binding: CLISessionBinding) => {
    const ids = binding.contextTurnIds;
    return binding.workingDir === workingDir && !!ids &&
      (ids.at(-1) ?? '__resumed_root__') === binding.lastTurnId &&
      ids.every((id, index) => effectiveTurns[index]?.turn.id === id);
  };
  const own = targetThread.cliSessions?.[key];
  if (own && matches(own)) {
    const later = effectiveTurns.slice(own.contextTurnIds!.length);
    if (later.every(item => item.turn.kind === 'merge')) {
      return {
        resumeSessionId: own.sessionId,
        pendingMergedBlocks: later.map(({turn}) => turn.assistantResponse),
      };
    }
  }
  if (own || ownTurns.length || provider === 'agy-cli' || targetThread.anchorSnippet ||
      targetThread.forkSnapshot !== undefined || report.totalBlockedAfterForkTurns) return {};
  const parent = report.inheritedSegments.at(-1)?.thread;
  const binding = parent?.cliSessions?.[key];
  if (binding && binding.lastTurnId === targetThread.forkFromTurnId &&
      binding.contextTurnIds?.length === effectiveTurns.length && matches(binding)) {
    return {forkSessionId: binding.sessionId};
  }
  return {};
}
