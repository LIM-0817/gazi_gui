import type { ThreadNode } from '../types';

export const LANE_COLORS = ['#38b865', '#4f9cf9', '#9b7bf7', '#f09a3e', '#ec6fa8', '#2bb8a8'];

export interface BranchIdentity {
  threadId: string;
  name: string;
  defaultName: string;
  color: string;
  orderIdx: number;
}

/**
 * Computes deterministic DFS branch identities (name, defaultName, color, orderIdx)
 * across an entire workspace's threads, respecting user-renamed `customBranchName`.
 */
export function computeWorkspaceBranchIdentities(threads: ThreadNode[]): {
  orderedThreads: ThreadNode[];
  identityMap: Map<string, BranchIdentity>;
} {
  const identityMap = new Map<string, BranchIdentity>();
  if (threads.length === 0) {
    return { orderedThreads: [], identityMap };
  }

  const roots = threads
    .filter((t) => t.parentThreadId === null)
    .sort((a, b) => a.createdAt - b.createdAt);

  const childrenByParent = new Map<string, ThreadNode[]>();
  for (const t of threads) {
    if (t.parentThreadId) {
      const list = childrenByParent.get(t.parentThreadId) ?? [];
      list.push(t);
      childrenByParent.set(t.parentThreadId, list);
    }
  }
  for (const list of childrenByParent.values()) {
    list.sort((a, b) => a.createdAt - b.createdAt);
  }

  const orderedThreads: ThreadNode[] = [];
  const visited = new Set<string>();
  const visit = (node: ThreadNode) => {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    orderedThreads.push(node);
    for (const child of childrenByParent.get(node.id) ?? []) {
      visit(child);
    }
  };

  for (const r of roots) visit(r);
  for (const t of threads) visit(t);

  const hasMultipleRoots = roots.length > 1;
  const rootIndexMap = new Map<string, number>();
  roots.forEach((r, i) => rootIndexMap.set(r.id, i + 1));

  let childCounter = 0;
  orderedThreads.forEach((t, idx) => {
    let defaultName: string;
    if (t.parentThreadId === null) {
      defaultName = hasMultipleRoots ? `main-${rootIndexMap.get(t.id) ?? 1}` : 'main';
    } else {
      childCounter += 1;
      defaultName = `branch-${childCounter}`;
    }
    const custom = t.customBranchName?.trim();
    identityMap.set(t.id, {
      threadId: t.id,
      name: custom || defaultName,
      defaultName,
      color: LANE_COLORS[idx % LANE_COLORS.length],
      orderIdx: idx,
    });
  });

  return { orderedThreads, identityMap };
}
