import dagre from '@dagrejs/dagre';
import type { ThreadNode } from '../types';

const NODE_WIDTH = 356;
const NODE_HEIGHT = 220;

/**
 * Dagre를 이용해 스레드 노드 트리를 상→하(TB, 기본) 또는 좌→우(LR) 계층형으로 자동 정렬합니다.
 */
export function computeAutoLayout(
  threads: ThreadNode[],
  direction: 'TB' | 'LR' = 'TB',
  respectManual = true
): Map<string, { x: number; y: number }> {
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({
    rankdir: direction,
    nodesep: 68,
    ranksep: 108,
    marginx: 80,
    marginy: 56,
  });

  const threadIds = new Set(threads.map((t) => t.id));
  const sorted = [...threads].sort((a, b) => a.createdAt - b.createdAt);

  for (const thread of sorted) {
    g.setNode(thread.id, { width: NODE_WIDTH, height: NODE_HEIGHT });
  }

  for (const thread of sorted) {
    if (thread.parentThreadId && threadIds.has(thread.parentThreadId)) {
      g.setEdge(thread.parentThreadId, thread.id);
    }
  }

  dagre.layout(g);

  const result = new Map<string, { x: number; y: number }>();
  for (const thread of sorted) {
    if (respectManual && thread.hasManualPosition) {
      result.set(thread.id, thread.position);
      continue;
    }
    const pos = g.node(thread.id);
    if (pos) {
      result.set(thread.id, {
        x: Math.round(pos.x - NODE_WIDTH / 2),
        y: Math.round(pos.y - NODE_HEIGHT / 2),
      });
    } else {
      result.set(thread.id, thread.position);
    }
  }

  return result;
}
