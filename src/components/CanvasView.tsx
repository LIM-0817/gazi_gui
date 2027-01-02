import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  Panel,
  Position,
  ReactFlow,
  ReactFlowProvider,
  type Edge,
  type EdgeTypes,
  type Node,
  type NodeHandle,
  type NodeTypes,
  type ReactFlowInstance,
} from '@xyflow/react';
import {
  ArrowRight,
  Columns2,
  Eye,
  EyeOff,
  GitBranch,
  GitMerge,
  LocateFixed,
  Maximize2,
  Minimize2,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { canUndoMergeTurn, mergeInputsForTarget } from '../store/context';
import { getRootAncestorId, resolveThreadTarget, useAppStore } from '../store/useAppStore';
import { PROVIDER_MODELS } from '../llm/streaming';
import type { ThreadNode, Turn } from '../types';
import {
  AgentZoneDividerNode,
  AgentZoneHeaderNode,
  CommitQuestionNode,
  type AgentZoneDividerNodeData,
  type AgentZoneHeaderNodeData,
  type CommitQuestionNodeData,
  type FoldedBranchBadgeInfo,
} from './CanvasGitNodes';
import { GitRailEdge, type GitRailEdgeData } from './GitRailEdge';
import { ChatComposer } from './ChatComposer';
import { ContextMenu } from './ContextMenu';
import { formatWorkspaceBadgeName } from './RootSidebar';
import { computeWorkspaceBranchIdentities, LANE_COLORS } from '../utils/branchIdentity';

const COL_STRIDE = 344;
const FIRST_ROW_Y_SINGLE = 44;
const FIRST_ROW_Y_MULTI = 80;
const ZONE_HEADER_Y = 12;
const ZONE_GAP = 96;
const ROW_STRIDE = 104;
const NODE_W = 312;
const NODE_H = 72;

const COMMIT_NODE_MEASURED = { width: NODE_W, height: NODE_H };
const COMMIT_NODE_HANDLES: NodeHandle[] = [
  { id: 'rail-in', type: 'target', position: Position.Top, x: 15.5, y: 45.5, width: 1, height: 1 },
  { id: 'rail-out', type: 'source', position: Position.Bottom, x: 15.5, y: 45.5, width: 1, height: 1 },
];
const FIT_VIEW_OPTIONS = { padding: 0.25, maxZoom: 1.0 };
const COMPACT_TIP_DISMISSED_KEY = 'gazi_compact_tip_dismissed_v1';
const COMPACT_TIP_MIN_VISIBLE_TURNS = 6;

const nodeTypes: NodeTypes = {
  commitQuestion: CommitQuestionNode,
  agentZoneHeader: AgentZoneHeaderNode,
  agentZoneDivider: AgentZoneDividerNode,
};

const edgeTypes: EdgeTypes = {
  gitRail: GitRailEdge,
};

interface TimelineCommitItem {
  rowId: string;
  turnId: string | null;
  threadId: string;
  zoneRootId: string;
  branchName: string;
  branchColor: string;
  lane: number;
  xPos: number;
  yPos: number;
  isBranchStart: boolean;
  isBranchHead: boolean;
  questionIndexLabel: string;
  questionText: string;
  isMergeCommit: boolean;
  isCompactCommit?: boolean;
  isCompactExpanded?: boolean;
  mergedFromThreadId?: string;
  isDraft: boolean;
  isStreaming: boolean;
  isMuted: boolean;
  parentRowId: string | null;
  mergeFromRowId: string | null;
  createdAt: number;
}

export interface CanvasViewProps {
  workspaceIdOverride?: string | null;
  onOpenThreadOverride?: (threadId: string, turnId: string | null) => void;
}

const CanvasViewInner: React.FC<CanvasViewProps> = ({
  workspaceIdOverride = null,
  onOpenThreadOverride,
}) => {
  const workspaces = useAppStore((s) => s.workspaces);
  const storeActiveWorkspaceId = useAppStore((s) => s.activeWorkspaceId);
  const useSplitStore = Boolean(workspaceIdOverride && workspaceIdOverride !== storeActiveWorkspaceId);
  const activeWorkspaceId = workspaceIdOverride ?? storeActiveWorkspaceId;
  const threads = useAppStore((s) => (useSplitStore ? s.splitThreads : s.threads));
  const turns = useAppStore((s) => (useSplitStore ? s.splitTurns : s.turns));
  const settings = useAppStore((s) => s.settings);
  const activeThreadId = useAppStore((s) => (useSplitStore ? s.splitThreadId : s.activeThreadId));
  const focusedTurnId = useAppStore((s) => (useSplitStore ? null : s.focusedTurnId));
  const canvasFocusZoneRequest = useAppStore((s) => s.canvasFocusZoneRequest);

  const storeEnterThreadFocus = useAppStore((s) => s.enterThreadFocus);
  const enterThreadFocus = useCallback(
    (threadId: string, turnId: string | null = null) => {
      if (onOpenThreadOverride) {
        onOpenThreadOverride(threadId, turnId);
      } else {
        storeEnterThreadFocus(threadId, turnId);
      }
    },
    [onOpenThreadOverride, storeEnterThreadFocus]
  );
  const openInSplitView = useAppStore((s) => s.openInSplitView);
  const setActiveThreadId = useAppStore((s) => s.setActiveThreadId);
  const setMergeModalThreadId = useAppStore((s) => s.setMergeModalThreadId);
  const undoMergeTurn = useAppStore((s) => s.undoMergeTurn);
  const buildContextReport = useAppStore((s) => s.buildContextReport);
  const compactThread = useAppStore((s) => s.compactThread);
  const setRenameBranchModalThreadId = useAppStore((s) => s.setRenameBranchModalThreadId);
  const openNewChatModal = useAppStore((s) => s.openNewChatModal);
  const openAddAgentToSquadModal = useAppStore((s) => s.openAddAgentToSquadModal);
  const sendPromptInThread = useAppStore((s) => s.sendPromptInThread);
  const branchFromTurnAndAsk = useAppStore((s) => s.branchFromTurnAndAsk);
  const toggleTurnContextMute = useAppStore((s) => s.toggleTurnContextMute);
  const toggleThreadCollapsed = useAppStore((s) => s.toggleThreadCollapsed);
  const setAllBranchesCollapsed = useAppStore((s) => s.setAllBranchesCollapsed);
  const requestDeleteThreadSubtree = useAppStore((s) => s.requestDeleteThreadSubtree);
  const requestRemoveSquadAgent = useAppStore((s) => s.requestRemoveSquadAgent);

  const [hoveredBranchId, setHoveredBranchId] = useState<string | null>(null);
  const [inspectedCompactTurnId, setInspectedCompactTurnId] = useState<string | null>(null);
  const [rfInstance, setRfInstance] = useState<ReactFlowInstance | null>(null);
  const [compactTipForeverDismissed, setCompactTipForeverDismissed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(COMPACT_TIP_DISMISSED_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [compactTipClosedSession, setCompactTipClosedSession] = useState(false);
  const handledZoneFocusNonceRef = useRef<number>(0);
  const canvasWrapperRef = useRef<HTMLDivElement | null>(null);
  const justFinishedMergeDragRef = useRef(false);
  const [mergeDrag, setMergeDrag] = useState<{
    sourceThreadId: string;
    sourceTurnId: string | null;
    sourceRowId: string;
    sourceLabel: string;
    startX: number;
    startY: number;
    endX: number;
    endY: number;
    target: {
      threadId: string;
      turnId: string | null;
      rowId: string | null;
      zoneRootId: string | null;
      label: string;
    } | null;
  } | null>(null);

  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    threadId: string;
    turnId: string | null;
  } | null>(null);
  const [branchTagMenu, setBranchTagMenu] = useState<{
    x: number;
    y: number;
    threadId: string;
  } | null>(null);
  const [zoneHeaderMenu, setZoneHeaderMenu] = useState<{
    x: number;
    y: number;
    rootThreadId: string;
  } | null>(null);
  const [paneMenu, setPaneMenu] = useState<{ x: number; y: number } | null>(null);

  const activeWs = useMemo(
    () => workspaces.find((w) => w.id === activeWorkspaceId),
    [workspaces, activeWorkspaceId]
  );

  // 1) Branch identities & tree hierarchy
  const { allOrderedThreads, rootThreads, branchIdentityMap, childrenByParent } = useMemo(() => {
    const kidsMap = new Map<string, ThreadNode[]>();
    for (const t of threads) {
      if (t.parentThreadId) {
        const arr = kidsMap.get(t.parentThreadId) ?? [];
        arr.push(t);
        kidsMap.set(t.parentThreadId, arr);
      }
    }
    for (const arr of kidsMap.values()) {
      arr.sort((a, b) => a.createdAt - b.createdAt);
    }

    const { orderedThreads, identityMap } = computeWorkspaceBranchIdentities(threads);
    const roots = orderedThreads.filter((t) => t.parentThreadId === null);

    return {
      allOrderedThreads: orderedThreads,
      rootThreads: roots,
      branchIdentityMap: identityMap,
      childrenByParent: kidsMap,
    };
  }, [threads]);

  const isMultiAgentCanvas = rootThreads.length > 1;

  const turnsByThread = useMemo(() => {
    const map = new Map<string, Turn[]>();
    for (const turn of turns) {
      const list = map.get(turn.threadId) ?? [];
      list.push(turn);
      map.set(turn.threadId, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.index - b.index);
    }
    return map;
  }, [turns]);

  const mergedChildThreadIds = useMemo(() => {
    const set = new Set<string>();
    for (const turn of turns) {
      if (turn.kind === 'merge' && turn.mergedFromThreadId) {
        const srcThread = threads.find((t) => t.id === turn.mergedFromThreadId);
        if (srcThread && srcThread.parentThreadId === turn.threadId) {
          set.add(turn.mergedFromThreadId);
        }
      }
    }
    return set;
  }, [turns, threads]);

  // 2) Folded child branches within each zone
  const { visibleThreads, foldedBadgesByTurnId, foldedBranchInfoById } = useMemo(() => {
    const visible: ThreadNode[] = [];
    const hiddenSubtreeIds = new Set<string>();
    const badgesByTurn = new Map<string, FoldedBranchBadgeInfo[]>();
    const foldedInfoMap = new Map<string, FoldedBranchBadgeInfo>();

    const countSubtreeTurns = (rootBranchId: string): number => {
      let total = (turnsByThread.get(rootBranchId) ?? []).length;
      const stack = [...(childrenByParent.get(rootBranchId) ?? [])];
      while (stack.length > 0) {
        const cur = stack.pop()!;
        total += (turnsByThread.get(cur.id) ?? []).length;
        stack.push(...(childrenByParent.get(cur.id) ?? []));
      }
      return total;
    };

    for (const t of allOrderedThreads) {
      if (t.parentThreadId && hiddenSubtreeIds.has(t.parentThreadId)) {
        hiddenSubtreeIds.add(t.id);
        continue;
      }

      if (t.parentThreadId && t.collapsedOnCanvas) {
        hiddenSubtreeIds.add(t.id);
        const ident = branchIdentityMap.get(t.id)!;
        const parentTurns = turnsByThread.get(t.parentThreadId) ?? [];
        const anchorTurnId =
          t.forkFromTurnId && parentTurns.some((pt) => pt.id === t.forkFromTurnId)
            ? t.forkFromTurnId
            : parentTurns[parentTurns.length - 1]?.id ?? `draft_${t.parentThreadId}`;

        const badge: FoldedBranchBadgeInfo = {
          threadId: t.id,
          branchName: ident.name,
          threadTitle: t.title,
          color: ident.color,
          turnCount: countSubtreeTurns(t.id),
          isMerged: mergedChildThreadIds.has(t.id),
        };

        foldedInfoMap.set(t.id, badge);
        const arr = badgesByTurn.get(anchorTurnId) ?? [];
        arr.push(badge);
        badgesByTurn.set(anchorTurnId, arr);
        continue;
      }

      visible.push(t);
    }

    return {
      visibleThreads: visible,
      foldedBadgesByTurnId: badgesByTurn,
      foldedBranchInfoById: foldedInfoMap,
    };
  }, [allOrderedThreads, branchIdentityMap, childrenByParent, turnsByThread, mergedChildThreadIds]);

  // 3) Per-Agent Vertical Zone Layout + Interval-Graph Lane Recycling + Vertical Divider Coordinates
  const { timelineRows, zoneHeaders, zoneDividers } = useMemo(() => {
    const visibleIdSet = new Set(visibleThreads.map((t) => t.id));
    const hiddenByCompactId = new Map<string, string>();
    for (const thread of visibleThreads) {
      const tTurns = turnsByThread.get(thread.id) ?? [];
      for (const turn of tTurns) {
        if (
          turn.kind === 'compact' &&
          turn.status === 'done' &&
          !turn.excludedFromContext &&
          Array.isArray(turn.compactedTurnIds)
        ) {
          for (const cid of turn.compactedTurnIds) {
            hiddenByCompactId.set(cid, turn.id);
          }
        }
      }
    }

    const resolveVisibleTurnId = (id: string | null): string | null => {
      if (!id) return null;
      let cur = id;
      const seen = new Set<string>();
      while (hiddenByCompactId.has(cur) && !seen.has(cur)) {
        seen.add(cur);
        cur = hiddenByCompactId.get(cur)!;
      }
      return cur;
    };

    const formatCompactText = (turn: Turn): string => {
      const c = turn.compactedCount ?? turn.compactedTurnIds?.length ?? 0;
      const m = turn.compactedMergeCount ?? 0;
      const parts: string[] = [];
      if (c > 0) parts.push(`${c} ${c === 1 ? 'turn' : 'turns'}`);
      if (m > 0) parts.push(`${m} ${m === 1 ? 'merge' : 'merges'}`);
      return parts.length > 0 ? `Compacted · ${parts.join(' · ')}` : 'Compacted summary';
    };

    type RawItem = Omit<TimelineCommitItem, 'lane' | 'xPos' | 'yPos'>;
    const rawItems: RawItem[] = [];

    for (const thread of visibleThreads) {
      const zoneRootId = getRootAncestorId(thread.id, threads);
      const ident = branchIdentityMap.get(thread.id) ?? {
        name: 'branch',
        color: LANE_COLORS[0],
        orderIdx: 0,
      };
      const tTurns = turnsByThread.get(thread.id) ?? [];

      let forkParentRowId: string | null = null;
      if (thread.parentThreadId && visibleIdSet.has(thread.parentThreadId)) {
        const parentTurns = turnsByThread.get(thread.parentThreadId) ?? [];
        if (
          thread.forkFromTurnId &&
          parentTurns.some((pt) => pt.id === thread.forkFromTurnId)
        ) {
          forkParentRowId = resolveVisibleTurnId(thread.forkFromTurnId);
        } else if (parentTurns.length > 0) {
          forkParentRowId = resolveVisibleTurnId(parentTurns[parentTurns.length - 1].id);
        } else {
          forkParentRowId = `draft_${thread.parentThreadId}`;
        }
      }

      if (tTurns.length === 0) {
        rawItems.push({
          rowId: `draft_${thread.id}`,
          turnId: null,
          threadId: thread.id,
          zoneRootId,
          branchName: ident.name,
          branchColor: ident.color,
          isBranchStart: true,
          isBranchHead: true,
          questionIndexLabel: 'Q1',
          questionText: 'Ask anything',
          isMergeCommit: false,
          isDraft: true,
          isStreaming: false,
          isMuted: false,
          parentRowId: forkParentRowId,
          mergeFromRowId: null,
          createdAt: thread.createdAt,
        });
      } else {
        let qCounter = 0;
        const visibleThreadTurns: Array<{ turn: Turn; qNum: number }> = [];
        for (const turn of tTurns) {
          const isMerge = turn.kind === 'merge';
          const isCompact = turn.kind === 'compact';
          if (!isMerge && !isCompact) qCounter += 1;
          if (hiddenByCompactId.has(turn.id)) continue;
          visibleThreadTurns.push({ turn, qNum: qCounter });
        }

        visibleThreadTurns.forEach(({ turn, qNum }, vIdx) => {
          const isMerge = turn.kind === 'merge';
          const isCompact = turn.kind === 'compact';
          const mergeSourceVisible =
            isMerge && turn.mergedFromThreadId && visibleIdSet.has(turn.mergedFromThreadId);
          const fromLabel = turn.mergedFromBranchName || turn.mergedFromTitle || 'branch';

          rawItems.push({
            rowId: turn.id,
            turnId: turn.id,
            threadId: thread.id,
            zoneRootId,
            branchName: ident.name,
            branchColor: ident.color,
            isBranchStart: vIdx === 0,
            isBranchHead: vIdx === visibleThreadTurns.length - 1,
            questionIndexLabel: isMerge ? 'merge' : isCompact ? 'compact' : `Q${qNum}`,
            questionText: isMerge
              ? `Merged from ${fromLabel}${
                  turn.mergedFromAgentLabel ? ` (${turn.mergedFromAgentLabel})` : ''
                }`
              : isCompact
              ? formatCompactText(turn)
              : turn.userPrompt,
            isMergeCommit: isMerge,
            isCompactCommit: isCompact,
            isCompactExpanded: inspectedCompactTurnId === turn.id,
            mergedFromThreadId: turn.mergedFromThreadId,
            isDraft: false,
            isStreaming: turn.status === 'streaming',
            isMuted: Boolean(turn.excludedFromContext),
            parentRowId: vIdx === 0 ? forkParentRowId : visibleThreadTurns[vIdx - 1].turn.id,
            mergeFromRowId: mergeSourceVisible
              ? resolveVisibleTurnId(turn.mergedFromTurnId ?? null)
              : null,
            createdAt: turn.createdAt,
          });
        });
      }
    }

    // Topological sort across all items (respecting both intra-zone parentRowId and cross-zone mergeFromRowId)
    const byId = new Map(rawItems.map((item) => [item.rowId, item]));
    const placed = new Set<string>();
    const topoSorted: RawItem[] = [];

    while (topoSorted.length < rawItems.length) {
      const ready = rawItems.filter((item) => {
        if (placed.has(item.rowId)) return false;
        const pReady =
          !item.parentRowId || !byId.has(item.parentRowId) || placed.has(item.parentRowId);
        const mReady =
          !item.mergeFromRowId ||
          !byId.has(item.mergeFromRowId) ||
          placed.has(item.mergeFromRowId);
        return pReady && mReady;
      });
      if (ready.length === 0) {
        topoSorted.push(...rawItems.filter((item) => !placed.has(item.rowId)));
        break;
      }
      ready.sort((a, b) => {
        if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
        return (
          (branchIdentityMap.get(a.threadId)?.orderIdx ?? 0) -
          (branchIdentityMap.get(b.threadId)?.orderIdx ?? 0)
        );
      });
      const next = ready[0];
      placed.add(next.rowId);
      topoSorted.push(next);
    }

    // Single-agent canvas: keep classic unified vertical timeline
    if (!isMultiAgentCanvas) {
      const rowIdxById = new Map<string, number>();
      topoSorted.forEach((item, idx) => rowIdxById.set(item.rowId, idx));

      const spanByThread = new Map<string, { startRow: number; endRow: number }>();
      for (let idx = 0; idx < topoSorted.length; idx++) {
        const item = topoSorted[idx];
        const cur = spanByThread.get(item.threadId);
        if (!cur) {
          const forkRow =
            item.parentRowId && rowIdxById.has(item.parentRowId)
              ? rowIdxById.get(item.parentRowId)!
              : idx;
          spanByThread.set(item.threadId, { startRow: forkRow, endRow: idx });
        } else {
          cur.endRow = Math.max(cur.endRow, idx);
        }
        if (
          item.isMergeCommit &&
          item.mergedFromThreadId &&
          spanByThread.has(item.mergedFromThreadId)
        ) {
          const childSpan = spanByThread.get(item.mergedFromThreadId)!;
          childSpan.endRow = Math.max(childSpan.endRow, idx);
        }
      }

      const laneIntervals: Array<Array<{ startRow: number; endRow: number }>> = [[]];
      const assignedLaneByThread = new Map<string, number>();

      const rootId = visibleThreads[0]?.id;
      if (rootId) {
        assignedLaneByThread.set(rootId, 0);
        const rootSpan = spanByThread.get(rootId) ?? { startRow: 0, endRow: topoSorted.length };
        laneIntervals[0].push(rootSpan);
      }

      const childBranches = visibleThreads.filter((t) => t.id !== rootId);
      childBranches.sort((a, b) => {
        const sa = spanByThread.get(a.id)?.startRow ?? 0;
        const sb = spanByThread.get(b.id)?.startRow ?? 0;
        return sa - sb || a.createdAt - b.createdAt;
      });

      for (const branch of childBranches) {
        const span = spanByThread.get(branch.id) ?? { startRow: 0, endRow: 0 };
        const parentLane = branch.parentThreadId
          ? assignedLaneByThread.get(branch.parentThreadId) ?? 0
          : 0;

        let chosenLane = -1;
        for (let candidate = 1; candidate < laneIntervals.length; candidate++) {
          if (candidate === parentLane) continue;
          const hasOverlap = laneIntervals[candidate].some(
            (iv) => !(span.startRow > iv.endRow || span.endRow < iv.startRow)
          );
          if (!hasOverlap) {
            chosenLane = candidate;
            break;
          }
        }
        if (chosenLane === -1) {
          chosenLane = Math.max(1, laneIntervals.length);
          while (laneIntervals.length <= chosenLane) laneIntervals.push([]);
        }
        assignedLaneByThread.set(branch.id, chosenLane);
        laneIntervals[chosenLane].push(span);
      }

      const rows: TimelineCommitItem[] = topoSorted.map((item, rowIdx) => {
        const lane = assignedLaneByThread.get(item.threadId) ?? 0;
        return {
          ...item,
          lane,
          xPos: lane * COL_STRIDE,
          yPos: FIRST_ROW_Y_SINGLE + rowIdx * ROW_STRIDE,
        };
      });

      return { timelineRows: rows, zoneHeaders: [], zoneDividers: [] };
    }

    // Multi-Agent Project Canvas: Each Agent Zone starts from row 0 in its own vertical partition,
    // separated by full-height vertical divider lines, with cross-zone merges aligned smoothly!
    const assignedRowByItemId = new Map<string, number>();
    const nextFreeRowByZone = new Map<string, number>();
    for (const r of rootThreads) nextFreeRowByZone.set(r.id, 0);

    for (const item of topoSorted) {
      let row = nextFreeRowByZone.get(item.zoneRootId) ?? 0;
      if (item.mergeFromRowId && assignedRowByItemId.has(item.mergeFromRowId)) {
        const srcRow = assignedRowByItemId.get(item.mergeFromRowId)!;
        row = Math.max(row, srcRow + 1);
      }
      assignedRowByItemId.set(item.rowId, row);
      nextFreeRowByZone.set(item.zoneRootId, row + 1);
    }

    // Assign local lanes inside each Agent Zone independently
    const localLaneByThread = new Map<string, number>();
    const laneCountByZone = new Map<string, number>();

    for (const zoneRoot of rootThreads) {
      const zoneId = zoneRoot.id;
      const zoneThreads = visibleThreads.filter(
        (t) => getRootAncestorId(t.id, threads) === zoneId
      );
      const zoneItems = topoSorted.filter((it) => it.zoneRootId === zoneId);

      const spanByThread = new Map<string, { startRow: number; endRow: number }>();
      for (const item of zoneItems) {
        const rIdx = assignedRowByItemId.get(item.rowId) ?? 0;
        const cur = spanByThread.get(item.threadId);
        if (!cur) {
          const forkRow =
            item.parentRowId && assignedRowByItemId.has(item.parentRowId)
              ? assignedRowByItemId.get(item.parentRowId)!
              : rIdx;
          spanByThread.set(item.threadId, { startRow: forkRow, endRow: rIdx });
        } else {
          cur.endRow = Math.max(cur.endRow, rIdx);
        }
        if (
          item.isMergeCommit &&
          item.mergedFromThreadId &&
          spanByThread.has(item.mergedFromThreadId)
        ) {
          const childSpan = spanByThread.get(item.mergedFromThreadId)!;
          childSpan.endRow = Math.max(childSpan.endRow, rIdx);
        }
      }

      const laneIntervals: Array<Array<{ startRow: number; endRow: number }>> = [[]];
      localLaneByThread.set(zoneId, 0);
      laneIntervals[0].push(spanByThread.get(zoneId) ?? { startRow: 0, endRow: 999 });

      const zoneChildren = zoneThreads.filter((t) => t.id !== zoneId);
      zoneChildren.sort((a, b) => {
        const sa = spanByThread.get(a.id)?.startRow ?? 0;
        const sb = spanByThread.get(b.id)?.startRow ?? 0;
        return sa - sb || a.createdAt - b.createdAt;
      });

      for (const branch of zoneChildren) {
        const span = spanByThread.get(branch.id) ?? { startRow: 0, endRow: 0 };
        const parentLane = branch.parentThreadId
          ? localLaneByThread.get(branch.parentThreadId) ?? 0
          : 0;
        let chosen = -1;
        for (let candidate = 1; candidate < laneIntervals.length; candidate++) {
          if (candidate === parentLane) continue;
          const overlap = laneIntervals[candidate].some(
            (iv) => !(span.startRow > iv.endRow || span.endRow < iv.startRow)
          );
          if (!overlap) {
            chosen = candidate;
            break;
          }
        }
        if (chosen === -1) {
          chosen = Math.max(1, laneIntervals.length);
          while (laneIntervals.length <= chosen) laneIntervals.push([]);
        }
        localLaneByThread.set(branch.id, chosen);
        laneIntervals[chosen].push(span);
      }

      laneCountByZone.set(zoneId, Math.max(1, laneIntervals.length));
    }

    // Compute horizontal X ranges for each Agent Zone & vertical divider lines between them
    const zoneStartX = new Map<string, number>();
    const headers: Array<{
      zoneRoot: ThreadNode;
      x: number;
      width: number;
    }> = [];
    const dividers: Array<{ id: string; x: number }> = [];

    let cursorX = 0;
    rootThreads.forEach((zoneRoot, zIdx) => {
      const lCount = laneCountByZone.get(zoneRoot.id) ?? 1;
      const zoneWidth = (lCount - 1) * COL_STRIDE + NODE_W;
      zoneStartX.set(zoneRoot.id, cursorX);
      headers.push({
        zoneRoot,
        x: cursorX + 16,
        width: Math.max(NODE_W - 16, zoneWidth - 16),
      });
      if (zIdx < rootThreads.length - 1) {
        dividers.push({
          id: `zone_div_${zoneRoot.id}`,
          x: cursorX + zoneWidth + ZONE_GAP / 2,
        });
      }
      cursorX += zoneWidth + ZONE_GAP;
    });

    let globalLaneOffset = 0;
    const globalLaneBaseByZone = new Map<string, number>();
    for (const r of rootThreads) {
      globalLaneBaseByZone.set(r.id, globalLaneOffset);
      globalLaneOffset += laneCountByZone.get(r.id) ?? 1;
    }

    const rows: TimelineCommitItem[] = topoSorted.map((item) => {
      const localLane = localLaneByThread.get(item.threadId) ?? 0;
      const rowIdx = assignedRowByItemId.get(item.rowId) ?? 0;
      const baseX = zoneStartX.get(item.zoneRootId) ?? 0;
      return {
        ...item,
        lane: (globalLaneBaseByZone.get(item.zoneRootId) ?? 0) + localLane,
        xPos: baseX + localLane * COL_STRIDE,
        yPos: FIRST_ROW_Y_MULTI + rowIdx * ROW_STRIDE,
      };
    });

    const maxRowIdx = Math.max(
      1,
      ...Array.from(assignedRowByItemId.values(), (v) => v + 1)
    );
    const dividerHeight = FIRST_ROW_Y_MULTI + maxRowIdx * ROW_STRIDE + 56;

    return {
      timelineRows: rows,
      zoneHeaders: headers,
      zoneDividers: dividers.map((d) => ({ ...d, height: dividerHeight })),
    };
  }, [
    visibleThreads,
    threads,
    rootThreads,
    isMultiAgentCanvas,
    branchIdentityMap,
    turnsByThread,
    inspectedCompactTurnId,
  ]);

  // 4) Active branch lineage highlight (within its agent zone)
  const targetThreadForLineage = hoveredBranchId ?? activeThreadId;

  const activeLineageRowIds = useMemo(() => {
    const rowSet = new Set<string>();
    if (!targetThreadForLineage) return rowSet;

    const itemById = new Map(timelineRows.map((r) => [r.rowId, r]));

    for (const row of timelineRows) {
      if (row.threadId !== targetThreadForLineage) continue;
      let cur: TimelineCommitItem | undefined = row;
      const seen = new Set<string>();
      while (cur && !seen.has(cur.rowId)) {
        seen.add(cur.rowId);
        rowSet.add(cur.rowId);
        cur = cur.parentRowId ? itemById.get(cur.parentRowId) : undefined;
      }
    }

    return rowSet;
  }, [targetThreadForLineage, timelineRows]);

  const handleSelectCommit = useCallback(
    (threadId: string, turnId: string | null) => {
      if (justFinishedMergeDragRef.current) return;
      setContextMenu(null);
      setBranchTagMenu(null);
      setPaneMenu(null);
      setActiveThreadId(threadId, turnId);
    },
    [setActiveThreadId]
  );

  const handleEnterCommitFocus = useCallback(
    (threadId: string, turnId: string | null) => {
      setContextMenu(null);
      setBranchTagMenu(null);
      setPaneMenu(null);
      enterThreadFocus(threadId, turnId);
    },
    [enterThreadFocus]
  );

  const handleToggleCollapse = useCallback(
    (threadId: string) => {
      void toggleThreadCollapsed(threadId);
    },
    [toggleThreadCollapsed]
  );

  const handleToggleCompactExpand = useCallback((turnId: string) => {
    setInspectedCompactTurnId((prev) => (prev === turnId ? null : turnId));
  }, []);

  useEffect(() => {
    setInspectedCompactTurnId(null);
  }, [activeWorkspaceId]);

  useEffect(() => {
    if (!inspectedCompactTurnId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setInspectedCompactTurnId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [inspectedCompactTurnId]);

  const inspectedCompactData = useMemo(() => {
    if (!inspectedCompactTurnId) return null;
    const compactTurn = turns.find(
      (t) => t.id === inspectedCompactTurnId && t.kind === 'compact'
    );
    if (!compactTurn) return null;

    const threadTurns = turnsByThread.get(compactTurn.threadId) ?? [];
    const compactedSet = new Set(compactTurn.compactedTurnIds ?? []);
    const items: Array<{ turn: Turn; label: string; text: string }> = [];
    let qCounter = 0;
    for (const t of threadTurns) {
      const isMerge = t.kind === 'merge';
      const isCompact = t.kind === 'compact';
      if (!isMerge && !isCompact) qCounter += 1;
      if (!compactedSet.has(t.id)) continue;
      const fromLabel = t.mergedFromBranchName || t.mergedFromTitle || 'branch';
      items.push({
        turn: t,
        label: isMerge ? 'merge' : isCompact ? 'compact' : `Q${qCounter}`,
        text: isMerge
          ? `Merged from ${fromLabel}${
              t.mergedFromAgentLabel ? ` (${t.mergedFromAgentLabel})` : ''
            }`
          : isCompact
          ? `Compacted · ${t.compactedCount ?? t.compactedTurnIds?.length ?? 0} turns`
          : t.userPrompt,
      });
    }

    const branchIdent = branchIdentityMap.get(compactTurn.threadId);
    const compactedCount = compactTurn.compactedCount ?? items.length;
    const mergeCount = compactTurn.compactedMergeCount ?? 0;
    const countParts = [`${compactedCount} ${compactedCount === 1 ? 'turn' : 'turns'}`];
    if (mergeCount > 0) {
      countParts.push(`${mergeCount} ${mergeCount === 1 ? 'merge' : 'merges'}`);
    }

    return {
      compactTurn,
      items,
      branchName: branchIdent?.name ?? 'main',
      branchColor: branchIdent?.color ?? LANE_COLORS[0],
      headerSummary: `Compacted · ${countParts.join(' · ')}`,
    };
  }, [inspectedCompactTurnId, turns, turnsByThread, branchIdentityMap]);

  const handleContextMenuOpen = useCallback(
    (e: React.MouseEvent, threadId: string, turnId: string | null) => {
      setPaneMenu(null);
      setBranchTagMenu(null);
      setZoneHeaderMenu(null);
      setActiveThreadId(threadId, turnId);
      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        threadId,
        turnId,
      });
    },
    [setActiveThreadId]
  );

  const handleZoneHeaderContextMenuOpen = useCallback(
    (e: React.MouseEvent, rootThreadId: string) => {
      setPaneMenu(null);
      setBranchTagMenu(null);
      setContextMenu(null);
      setActiveThreadId(rootThreadId, null);
      setZoneHeaderMenu({
        x: e.clientX,
        y: e.clientY,
        rootThreadId,
      });
    },
    [setActiveThreadId]
  );

  const handleBranchContextMenuOpen = useCallback(
    (e: React.MouseEvent, threadId: string) => {
      setContextMenu(null);
      setPaneMenu(null);
      setBranchTagMenu({
        x: e.clientX,
        y: e.clientY,
        threadId,
      });
    },
    []
  );

  const handleHoverEnter = useCallback((threadId: string) => {
    setHoveredBranchId((prev) => (prev === threadId ? prev : threadId));
  }, []);

  const handleHoverLeave = useCallback((threadId: string) => {
    setHoveredBranchId((prev) => (prev === threadId ? null : prev));
  }, []);

  const handleUndoMerge = useCallback(
    (turnId: string) => {
      void undoMergeTurn(turnId);
    },
    [undoMergeTurn]
  );

  // Drag-and-Drop Node-to-Node Merge across both Squads and Single-Chat sessions
  const evaluateMergeDropTarget = useCallback(
    (
      sourceThreadId: string,
      sourceTurnId: string | null,
      sourceRowId: string,
      candThreadId: string,
      candTurnId: string | null,
      candRowId: string | null,
      candZoneRootId: string | null
    ): { label: string } | null => {
      if (candRowId && candRowId === sourceRowId) return null;
      const candThread = threads.find((t) => t.id === candThreadId);
      const srcThread = threads.find((t) => t.id === sourceThreadId);
      if (!candThread || !srcThread) return null;

      const candTurns = turnsByThread.get(candThreadId) ?? [];
      if (candTurns.some((t) => t.status === 'streaming')) return null;

      const lastCandTurn = candTurns.at(-1) ?? null;
      const isMidCand = Boolean(candTurnId && lastCandTurn && candTurnId !== lastCandTurn.id);
      if (candThreadId === sourceThreadId && !isMidCand) return null;

      const crossZone =
        getRootAncestorId(sourceThreadId, threads) !== getRootAncestorId(candThreadId, threads);
      const srcReport = buildContextReport(sourceThreadId);
      const dstReport = buildContextReport(candThreadId);
      const inputs = mergeInputsForTarget(srcReport, dstReport, {
        sourceTurnId,
        targetTurnId: candTurnId,
        crossZone,
      });
      if (inputs.length === 0) return null;

      const candIdent = branchIdentityMap.get(candThreadId);
      const candRow = candRowId ? timelineRows.find((r) => r.rowId === candRowId) : undefined;
      const turnTag = candRow
        ? candRow.isDraft
          ? 'HEAD'
          : candRow.questionIndexLabel
        : 'HEAD';
      if (isMultiAgentCanvas) {
        const tInfo = resolveThreadTarget(candThread, activeWs, turns, settings);
        const agentName = PROVIDER_MODELS[tInfo.provider]?.label ?? tInfo.provider;
        const hostName = tInfo.sshHost || 'This computer';
        return {
          label: `${agentName} (${hostName}) · ${candIdent?.name ?? 'main'} · ${turnTag}`,
        };
      }
      void candZoneRootId;
      return {
        label: `${candIdent?.name ?? 'main'} · ${turnTag}`,
      };
    },
    [
      threads,
      turnsByThread,
      buildContextReport,
      branchIdentityMap,
      timelineRows,
      isMultiAgentCanvas,
      activeWs,
      turns,
      settings,
    ]
  );

  const handleMergeDragStart = useCallback(
    (
      e: React.MouseEvent,
      sourceThreadId: string,
      sourceTurnId: string | null,
      sourceRowId: string
    ) => {
      const srcReport = buildContextReport(sourceThreadId);
      if (!srcReport || srcReport.effectiveTurns.length === 0) return;

      const startClientX = e.clientX;
      const startClientY = e.clientY;
      const srcIdent = branchIdentityMap.get(sourceThreadId);
      const srcRow = timelineRows.find((r) => r.rowId === sourceRowId);
      const sourceLabel = `${srcIdent?.name ?? 'main'}${
        srcRow ? ` · ${srcRow.questionIndexLabel}` : ''
      }`;

      let isDragging = false;
      let latestTarget: {
        threadId: string;
        turnId: string | null;
        rowId: string | null;
        zoneRootId: string | null;
        label: string;
      } | null = null;

      const getAnchorCoords = (rowEl: Element | null, fallbackX: number, fallbackY: number) => {
        const wrap = canvasWrapperRef.current;
        if (!wrap) return { x: fallbackX, y: fallbackY };
        const wrapRect = wrap.getBoundingClientRect();
        if (!rowEl) {
          return { x: fallbackX - wrapRect.left, y: fallbackY - wrapRect.top };
        }
        const dotEl = rowEl.querySelector('[data-merge-dot="true"]');
        const r = (dotEl ?? rowEl).getBoundingClientRect();
        return {
          x: r.left + r.width / 2 - wrapRect.left,
          y: r.top + r.height / 2 - wrapRect.top,
        };
      };

      const onMouseMove = (ev: MouseEvent) => {
        const dist = Math.hypot(ev.clientX - startClientX, ev.clientY - startClientY);
        if (!isDragging && dist < 6) return;

        if (!isDragging) {
          isDragging = true;
          setContextMenu(null);
          setBranchTagMenu(null);
          setZoneHeaderMenu(null);
          setPaneMenu(null);
        }

        const wrap = canvasWrapperRef.current;
        if (!wrap) return;
        const srcEl = wrap.querySelector(`[data-merge-row-id="${CSS.escape(sourceRowId)}"]`);
        const startPt = getAnchorCoords(srcEl, startClientX, startClientY);

        const hit = document.elementFromPoint(ev.clientX, ev.clientY);
        const dropEl = hit?.closest('[data-merge-drop-node]') as HTMLElement | null;

        let resolvedTarget: typeof latestTarget = null;
        let endPt = getAnchorCoords(null, ev.clientX, ev.clientY);

        if (dropEl) {
          const kind = dropEl.getAttribute('data-merge-drop-node');
          if (kind === 'commit') {
            const candThreadId = dropEl.getAttribute('data-thread-id') || '';
            const candTurnId = dropEl.getAttribute('data-turn-id') || null;
            const candRowId = dropEl.getAttribute('data-merge-row-id') || null;
            const check = evaluateMergeDropTarget(
              sourceThreadId,
              sourceTurnId,
              sourceRowId,
              candThreadId,
              candTurnId,
              candRowId,
              null
            );
            if (check) {
              resolvedTarget = {
                threadId: candThreadId,
                turnId: candTurnId,
                rowId: candRowId,
                zoneRootId: null,
                label: check.label,
              };
              endPt = getAnchorCoords(dropEl, ev.clientX, ev.clientY);
            }
          } else if (kind === 'zone') {
            const rootId = dropEl.getAttribute('data-root-thread-id') || '';
            const rootTurns = turnsByThread.get(rootId) ?? [];
            const headTurnId = rootTurns.at(-1)?.id ?? null;
            const headRowId = headTurnId ?? `draft_${rootId}`;
            const check = evaluateMergeDropTarget(
              sourceThreadId,
              sourceTurnId,
              sourceRowId,
              rootId,
              headTurnId,
              headRowId,
              rootId
            );
            if (check) {
              resolvedTarget = {
                threadId: rootId,
                turnId: headTurnId,
                rowId: headRowId,
                zoneRootId: rootId,
                label: check.label,
              };
              const rect = dropEl.getBoundingClientRect();
              const wrapRect = wrap.getBoundingClientRect();
              endPt = {
                x: rect.left + rect.width / 2 - wrapRect.left,
                y: rect.bottom - wrapRect.top,
              };
            }
          }
        }

        latestTarget = resolvedTarget;
        setMergeDrag({
          sourceThreadId,
          sourceTurnId,
          sourceRowId,
          sourceLabel,
          startX: startPt.x,
          startY: startPt.y,
          endX: endPt.x,
          endY: endPt.y,
          target: resolvedTarget,
        });
      };

      const cleanup = () => {
        window.removeEventListener('mousemove', onMouseMove, true);
        window.removeEventListener('mouseup', onMouseUp, true);
        window.removeEventListener('keydown', onKeyDown, true);
      };

      const onMouseUp = () => {
        cleanup();
        if (!isDragging) return;
        justFinishedMergeDragRef.current = true;
        window.setTimeout(() => {
          justFinishedMergeDragRef.current = false;
        }, 80);
        const dropTarget = latestTarget;
        setMergeDrag(null);
        if (dropTarget) {
          setMergeModalThreadId(sourceThreadId, dropTarget.threadId, {
            sourceTurnId,
            targetTurnId: dropTarget.turnId,
          });
        }
      };

      const onKeyDown = (ke: KeyboardEvent) => {
        if (ke.key === 'Escape') {
          cleanup();
          setMergeDrag(null);
        }
      };

      window.addEventListener('mousemove', onMouseMove, true);
      window.addEventListener('mouseup', onMouseUp, true);
      window.addEventListener('keydown', onKeyDown, true);
    },
    [
      buildContextReport,
      branchIdentityMap,
      timelineRows,
      evaluateMergeDropTarget,
      turnsByThread,
      setMergeModalThreadId,
    ]
  );

  const activeZoneRootId = useMemo(
    () => (activeThreadId ? getRootAncestorId(activeThreadId, threads) : rootThreads[0]?.id ?? null),
    [activeThreadId, threads, rootThreads]
  );

  // 5) React Flow Nodes (Zone Headers + Vertical Divider Lines + Commit Nodes)
  const nodes: Node[] = useMemo(() => {
    const hasHover = Boolean(hoveredBranchId);
    const rootIdSet = new Set(rootThreads.map((r) => r.id));
    const list: Node[] = [];

    const EMPTY_HANDLES: NodeHandle[] = [];
    const ZONE_HEADER_H = 54;

    for (const div of zoneDividers) {
      const divData: AgentZoneDividerNodeData = { height: div.height };
      list.push({
        id: div.id,
        type: 'agentZoneDivider',
        position: { x: div.x, y: 8 },
        width: 2,
        height: div.height,
        measured: { width: 2, height: div.height },
        handles: EMPTY_HANDLES,
        selectable: false,
        draggable: false,
        focusable: false,
        zIndex: 1,
        data: divData,
      });
    }

    for (const hdr of zoneHeaders) {
      const target = resolveThreadTarget(hdr.zoneRoot, activeWs, turns, settings);
      const hdrData: AgentZoneHeaderNodeData = {
        rootThreadId: hdr.zoneRoot.id,
        agentName: PROVIDER_MODELS[target.provider].label,
        sshHost: target.sshHost,
        modelId: target.modelId,
        workspaceBadge: formatWorkspaceBadgeName(target.workingDir),
        provider: target.provider,
        zoneWidth: hdr.width,
        isActiveZone: activeZoneRootId === hdr.zoneRoot.id,
        isMergeDropTarget: mergeDrag?.target?.zoneRootId === hdr.zoneRoot.id,
        onSelectZone: (rid) => handleSelectCommit(rid, null),
        onEnterZoneFocus: (rid) => handleEnterCommitFocus(rid, null),
        onContextMenuOpen: handleZoneHeaderContextMenuOpen,
      };
      list.push({
        id: `zone_hdr_${hdr.zoneRoot.id}`,
        type: 'agentZoneHeader',
        position: { x: hdr.x, y: ZONE_HEADER_Y },
        width: hdr.width,
        height: ZONE_HEADER_H,
        measured: { width: hdr.width, height: ZONE_HEADER_H },
        handles: EMPTY_HANDLES,
        selectable: true,
        draggable: false,
        style: { pointerEvents: 'all' },
        zIndex: 15,
        data: hdrData,
      });
    }

    for (const item of timelineRows) {
      const inLineage = activeLineageRowIds.has(item.rowId);
      const isHoveredBranch = hoveredBranchId !== null && item.threadId === hoveredBranchId;
      const isSelected =
        !hasHover &&
        item.threadId === activeThreadId &&
        (focusedTurnId ? item.turnId === focusedTurnId : item.isBranchHead);

      const foldedHere = foldedBadgesByTurnId.get(item.rowId) ?? [];
      const mergedFoldedSource =
        item.isMergeCommit && item.mergedFromThreadId
          ? foldedBranchInfoById.get(item.mergedFromThreadId) ?? null
          : null;

      const itemTurnObj = item.turnId ? turns.find((t) => t.id === item.turnId) ?? null : null;
      const canUndoThisMerge =
        item.isMergeCommit && itemTurnObj ? canUndoMergeTurn(itemTurnObj, threads, turns) : false;

      const commitData: CommitQuestionNodeData = {
        rowId: item.rowId,
        turnId: item.turnId,
        threadId: item.threadId,
        branchName: item.branchName,
        canCollapseBranch: !rootIdSet.has(item.threadId),
        isBranchStart: item.isBranchStart,
        isMergedBranch: mergedChildThreadIds.has(item.threadId),
        questionIndexLabel: item.questionIndexLabel,
        questionText: item.questionText,
        laneColor: item.branchColor,
        isMergeCommit: item.isMergeCommit,
        isCompactCommit: item.isCompactCommit,
        isCompactExpanded: item.isCompactExpanded,
        mergedFoldedSource,
        foldedBranches: foldedHere,
        isDraft: item.isDraft,
        isStreaming: item.isStreaming,
        isMuted: item.isMuted,
        isHead: item.isBranchHead,
        isSelected,
        isHoveredBranch,
        isInLineage: inLineage,
        isDimmed: hasHover && !inLineage,
        isMergeDragSource: mergeDrag?.sourceRowId === item.rowId,
        isMergeDropTarget:
          !mergeDrag?.target?.zoneRootId && mergeDrag?.target?.rowId === item.rowId,
        canUndoMerge: canUndoThisMerge,
        onSelect: handleSelectCommit,
        onEnterFocus: handleEnterCommitFocus,
        onToggleCollapse: handleToggleCollapse,
        onToggleCompactExpand: handleToggleCompactExpand,
        onUndoMerge: handleUndoMerge,
        onMergeDragStart: handleMergeDragStart,
        onContextMenuOpen: handleContextMenuOpen,
        onBranchContextMenuOpen: handleBranchContextMenuOpen,
        onHoverEnter: handleHoverEnter,
        onHoverLeave: handleHoverLeave,
      };

      list.push({
        id: `commit_${item.rowId}`,
        type: 'commitQuestion',
        position: {
          x: item.xPos,
          y: item.yPos,
        },
        width: NODE_W,
        height: NODE_H,
        measured: COMMIT_NODE_MEASURED,
        handles: COMMIT_NODE_HANDLES,
        zIndex: 10,
        draggable: false,
        data: commitData,
      });
    }

    return list;
  }, [
    zoneDividers,
    zoneHeaders,
    rootThreads,
    threads,
    activeWs,
    turns,
    settings,
    activeZoneRootId,
    timelineRows,
    activeLineageRowIds,
    foldedBadgesByTurnId,
    foldedBranchInfoById,
    mergedChildThreadIds,
    activeThreadId,
    focusedTurnId,
    hoveredBranchId,
    mergeDrag,
    handleSelectCommit,
    handleEnterCommitFocus,
    handleToggleCollapse,
    handleToggleCompactExpand,
    handleUndoMerge,
    handleMergeDragStart,
    handleContextMenuOpen,
    handleZoneHeaderContextMenuOpen,
    handleBranchContextMenuOpen,
    handleHoverEnter,
    handleHoverLeave,
  ]);

  // 6) React Flow Edges (Intra-Zone Rails & Forks + Cross-Zone Dashed Merge Curves)
  const edges: Edge[] = useMemo(() => {
    const hasHover = Boolean(hoveredBranchId);
    const result: Edge[] = [];
    const itemById = new Map(timelineRows.map((r) => [r.rowId, r]));

    for (const row of timelineRows) {
      if (row.parentRowId && itemById.has(row.parentRowId)) {
        const parent = itemById.get(row.parentRowId)!;
        const isFork = parent.xPos !== row.xPos;
        const edgeActive =
          activeLineageRowIds.has(row.rowId) && activeLineageRowIds.has(parent.rowId);
        const isHoveredBranch = hoveredBranchId !== null && row.threadId === hoveredBranchId;

        const data: GitRailEdgeData = {
          kind: isFork ? 'fork' : 'rail',
          branchThreadId: row.threadId,
          stroke: row.branchColor,
          isActive: edgeActive,
          isHoveredBranch,
          isDimmed: hasHover && !edgeActive,
          isDashed: row.isDraft,
          laneOffset: row.lane % 3,
          onHoverEnter: handleHoverEnter,
          onHoverLeave: handleHoverLeave,
          onSelectBranch: (tid) => handleSelectCommit(tid, null),
        };

        result.push({
          id: `e_rail_${parent.rowId}_${row.rowId}`,
          source: `commit_${parent.rowId}`,
          sourceHandle: 'rail-out',
          target: `commit_${row.rowId}`,
          targetHandle: 'rail-in',
          type: 'gitRail',
          data,
        });
      }

      if (row.isMergeCommit && row.mergeFromRowId && itemById.has(row.mergeFromRowId)) {
        const mergeSource = itemById.get(row.mergeFromRowId)!;
        const isHoveredMergeBranch =
          hoveredBranchId !== null &&
          (hoveredBranchId === mergeSource.threadId || hoveredBranchId === row.threadId);
        const mergeActive = activeLineageRowIds.has(row.rowId) || isHoveredMergeBranch;

        const data: GitRailEdgeData = {
          kind: 'merge',
          branchThreadId: mergeSource.threadId,
          stroke: mergeSource.branchColor,
          isActive: mergeActive,
          isHoveredBranch: isHoveredMergeBranch,
          isDimmed: hasHover && !mergeActive,
          isDashed: true,
          laneOffset: mergeSource.lane % 3,
          onHoverEnter: handleHoverEnter,
          onHoverLeave: handleHoverLeave,
          onSelectBranch: (tid) => handleSelectCommit(tid, null),
        };

        result.push({
          id: `e_merge_${mergeSource.rowId}_${row.rowId}`,
          source: `commit_${mergeSource.rowId}`,
          sourceHandle: 'rail-out',
          target: `commit_${row.rowId}`,
          targetHandle: 'rail-in',
          type: 'gitRail',
          data,
        });
      }
    }

    return result;
  }, [timelineRows, activeLineageRowIds, hoveredBranchId, handleHoverEnter, handleHoverLeave, handleSelectCommit]);

  const rootThread = allOrderedThreads[0] ?? null;
  const selectedCanvasThread =
    (activeThreadId ? threads.find((t) => t.id === activeThreadId) : null) ?? rootThread;
  const selectedCanvasThreadTurns = selectedCanvasThread
    ? turnsByThread.get(selectedCanvasThread.id) ?? []
    : [];
  const showEmptyBranchComposer =
    selectedCanvasThread !== null && selectedCanvasThreadTurns.length === 0;
  const selectedBranchIdent = selectedCanvasThread
    ? branchIdentityMap.get(selectedCanvasThread.id)
    : undefined;

  const menuThread = contextMenu
    ? threads.find((t) => t.id === contextMenu.threadId) ?? null
    : null;
  const menuThreadTurns = contextMenu ? turnsByThread.get(contextMenu.threadId) ?? [] : [];
  const menuContextReport = menuThread ? buildContextReport(menuThread.id) : null;
  const hasAnyMenuContextTurns = Boolean(
    menuContextReport && menuContextReport.effectiveTurns.length > 0
  );
  const hasCompletedMenuTurns = Boolean(
    menuContextReport?.effectiveTurns.some((item) => !item.isInherited)
  );
  const effectiveMenuTurnId =
    contextMenu?.turnId ?? menuThreadTurns[menuThreadTurns.length - 1]?.id ?? null;
  const menuTurnObj = effectiveMenuTurnId
    ? turns.find((t) => t.id === effectiveMenuTurnId) ?? null
    : null;
  const canUndoMenuMerge = menuTurnObj ? canUndoMergeTurn(menuTurnObj, threads, turns) : false;

  const menuZoneRootId = menuThread ? getRootAncestorId(menuThread.id, threads) : null;
  const otherZoneRoots = useMemo(() => {
    if (!menuZoneRootId) return [];
    return rootThreads.filter((r) => r.id !== menuZoneRootId);
  }, [rootThreads, menuZoneRootId]);

  const hasOtherBranchesInWorkspace = menuThread
    ? threads.some((t) => t.id !== menuThread.id)
    : false;
  const canMergeFromMenuNode =
    menuThread !== null &&
    hasAnyMenuContextTurns &&
    (hasOtherBranchesInWorkspace || menuThreadTurns.filter((t) => t.status === 'done').length >= 2);
  const canMergeToParent =
    menuThread !== null && menuThread.parentThreadId !== null && hasCompletedMenuTurns;
  const canMergeAcrossZones =
    menuThread !== null && otherZoneRoots.length > 0 && hasAnyMenuContextTurns;

  const hasAnyFoldedBranches = threads.some((t) => t.parentThreadId !== null && t.collapsedOnCanvas);
  const hasAnyUnfoldedChildBranches = threads.some(
    (t) => t.parentThreadId !== null && !t.collapsedOnCanvas
  );

  // Detect when any visible branch on the Canvas grows long enough to benefit from /compact
  const longestCompactableBranch = useMemo(() => {
    const visibleByThread = new Map<string, number>();
    const streamingThreads = new Set<string>();
    for (const row of timelineRows) {
      if (row.isDraft || !row.turnId) continue;
      if (row.isStreaming) streamingThreads.add(row.threadId);
      visibleByThread.set(row.threadId, (visibleByThread.get(row.threadId) ?? 0) + 1);
    }

    let best: { threadId: string; branchName: string; count: number } | null = null;
    for (const [tid, count] of visibleByThread.entries()) {
      if (count < COMPACT_TIP_MIN_VISIBLE_TURNS || streamingThreads.has(tid)) continue;
      const threadTurns = turnsByThread.get(tid) ?? [];
      const hasDoneTurn = threadTurns.some(
        (t) => t.status === 'done' && !t.excludedFromContext && t.assistantResponse.trim().length > 0
      );
      if (!hasDoneTurn) continue;
      if (!best || count > best.count) {
        best = {
          threadId: tid,
          branchName: branchIdentityMap.get(tid)?.name ?? 'main',
          count,
        };
      }
    }
    return best;
  }, [timelineRows, turnsByThread, branchIdentityMap]);

  const showCompactTipBanner =
    !compactTipForeverDismissed &&
    !compactTipClosedSession &&
    longestCompactableBranch !== null;

  const handleDismissCompactTipForever = useCallback(() => {
    setCompactTipForeverDismissed(true);
    try {
      window.localStorage.setItem(COMPACT_TIP_DISMISSED_KEY, '1');
    } catch {
      // ignore storage errors
    }
  }, []);

  useEffect(() => {
    if (
      !rfInstance ||
      !canvasFocusZoneRequest ||
      canvasFocusZoneRequest.workspaceId !== activeWorkspaceId ||
      handledZoneFocusNonceRef.current === canvasFocusZoneRequest.nonce ||
      nodes.length === 0
    ) {
      return;
    }

    const { rootThreadId, nonce } = canvasFocusZoneRequest;
    const timer = window.setTimeout(() => {
      handledZoneFocusNonceRef.current = nonce;
      if (rootThreadId === '__ALL__') {
        void rfInstance.fitView({ ...FIT_VIEW_OPTIONS, duration: 360 });
        return;
      }
      const zoneRowIdSet = new Set(
        timelineRows
          .filter((r) => r.zoneRootId === rootThreadId)
          .map((r) => `commit_${r.rowId}`)
      );
      const targetNodeIds = nodes
        .filter((n) => n.id === `zone_hdr_${rootThreadId}` || zoneRowIdSet.has(n.id))
        .map((n) => ({ id: n.id }));

      if (targetNodeIds.length > 0) {
        void rfInstance.fitView({
          nodes: targetNodeIds,
          padding: 0.28,
          maxZoom: 1.05,
          duration: 380,
        });
      }
    }, 32);

    return () => window.clearTimeout(timer);
  }, [rfInstance, canvasFocusZoneRequest, activeWorkspaceId, nodes, timelineRows]);

  const handleJumpToLatestQuestion = useCallback(async () => {
    if (!rfInstance || timelineRows.length === 0) return;

    const latestChatTurn =
      turns
        .filter((t) => t.kind !== 'merge')
        .sort((a, b) => b.createdAt - a.createdAt || b.index - a.index)[0] ??
      turns.slice().sort((a, b) => b.createdAt - a.createdAt)[0] ??
      null;

    if (latestChatTurn) {
      // If the latest question lives inside a collapsed branch, expand its collapsed ancestors first
      const byThreadId = new Map(threads.map((t) => [t.id, t]));
      let cursor = byThreadId.get(latestChatTurn.threadId);
      const collapsedAncestors: string[] = [];
      const visited = new Set<string>();
      while (cursor && !visited.has(cursor.id)) {
        visited.add(cursor.id);
        if (cursor.parentThreadId && cursor.collapsedOnCanvas) {
          collapsedAncestors.push(cursor.id);
        }
        cursor = cursor.parentThreadId ? byThreadId.get(cursor.parentThreadId) : undefined;
      }

      if (collapsedAncestors.length > 0) {
        for (const collapsedId of collapsedAncestors.reverse()) {
          await toggleThreadCollapsed(collapsedId, false);
        }
        window.requestAnimationFrame(() => {
          const node = rfInstance.getNode(`commit_${latestChatTurn.id}`);
          handleSelectCommit(latestChatTurn.threadId, latestChatTurn.id);
          if (node) {
            void rfInstance.setCenter(
              node.position.x + NODE_W / 2,
              node.position.y + NODE_H / 2,
              { zoom: Math.max(rfInstance.getZoom(), 0.95), duration: 380 }
            );
          }
        });
        return;
      }

      const targetRow = timelineRows.find((r) => r.turnId === latestChatTurn.id);
      if (targetRow) {
        handleSelectCommit(targetRow.threadId, targetRow.turnId);
        void rfInstance.setCenter(
          targetRow.xPos + NODE_W / 2,
          targetRow.yPos + NODE_H / 2,
          { zoom: Math.max(rfInstance.getZoom(), 0.95), duration: 380 }
        );
        return;
      }
    }

    const fallbackRow =
      (activeThreadId ? timelineRows.find((r) => r.threadId === activeThreadId) : undefined) ??
      timelineRows[timelineRows.length - 1];
    if (fallbackRow) {
      handleSelectCommit(fallbackRow.threadId, fallbackRow.turnId);
      void rfInstance.setCenter(
        fallbackRow.xPos + NODE_W / 2,
        fallbackRow.yPos + NODE_H / 2,
        { zoom: Math.max(rfInstance.getZoom(), 0.95), duration: 380 }
      );
    }
  }, [rfInstance, timelineRows, turns, threads, toggleThreadCollapsed, handleSelectCommit, activeThreadId]);

  return (
    <div ref={canvasWrapperRef} className="relative flex-1 h-full w-full bg-canvas">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onInit={setRfInstance}
        nodesDraggable={false}
        nodesConnectable={false}
        zoomOnDoubleClick={false}
        onNodeDoubleClick={(_e, node) => {
          if (node.type === 'commitQuestion') {
            const d = node.data as CommitQuestionNodeData;
            handleEnterCommitFocus(d.threadId, d.turnId);
          } else if (node.type === 'agentZoneHeader') {
            const d = node.data as AgentZoneHeaderNodeData;
            handleEnterCommitFocus(d.rootThreadId, null);
          }
        }}
        onNodeContextMenu={(e, node) => {
          if (node.type === 'agentZoneHeader') {
            e.preventDefault();
            e.stopPropagation();
            const d = node.data as AgentZoneHeaderNodeData;
            handleZoneHeaderContextMenuOpen(e, d.rootThreadId);
          }
        }}
        onPaneClick={() => {
          setContextMenu(null);
          setBranchTagMenu(null);
          setZoneHeaderMenu(null);
          setPaneMenu(null);
          setInspectedCompactTurnId(null);
        }}
        onPaneContextMenu={(e) => {
          e.preventDefault();
          setContextMenu(null);
          setBranchTagMenu(null);
          setZoneHeaderMenu(null);
          setPaneMenu({ x: e.clientX, y: e.clientY });
        }}
        fitView
        fitViewOptions={FIT_VIEW_OPTIONS}
        minZoom={0.25}
        maxZoom={1.5}
        proOptions={{ hideAttribution: true }}
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={24}
          size={1.1}
          color="var(--color-sage-hairline)"
        />
        {(activeWs?.kind === 'squad' || isMultiAgentCanvas) && activeWorkspaceId && (
          <Panel position="top-left" style={{ marginTop: 14, marginLeft: 14 }}>
            <button
              type="button"
              onClick={() => openAddAgentToSquadModal(activeWorkspaceId)}
              title="Add another server agent to this Squad"
              aria-label="Add agent to squad"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-sage-hairline bg-surface/95 hover:bg-sage-surface text-xs font-medium text-ink shadow-xs transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5 text-ink-secondary" />
              <span>Add Agent</span>
            </button>
          </Panel>
        )}
        {showCompactTipBanner && longestCompactableBranch && (
          <Panel position="top-center" style={{ marginTop: 14 }}>
            <div
              role="status"
              data-compact-tip-banner="true"
              className="flex items-center gap-2.5 px-3.5 py-2 rounded-full border border-sage-hairline bg-surface/95 backdrop-blur-md shadow-[0_8px_24px_-8px_rgba(0,0,0,0.22)] text-xs text-ink max-w-[92vw]"
            >
              <Minimize2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
              <span className="text-ink-secondary leading-snug">
                Branch getting long? Use{' '}
                <code className="px-1.5 py-0.5 rounded bg-sage-subtle border border-sage-hairline font-mono text-[11px] font-semibold text-ink">
                  /compact
                </code>{' '}
                to collapse it into a single summary node.
              </span>
              <button
                type="button"
                onClick={() => void compactThread(longestCompactableBranch.threadId)}
                className="px-2.5 py-1 rounded-full bg-emerald-500/12 hover:bg-emerald-500/20 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400 font-semibold text-[11px] transition-colors cursor-pointer shrink-0"
              >
                Compact
              </button>
              <span className="h-3.5 w-px bg-sage-hairline shrink-0" aria-hidden="true" />
              <button
                type="button"
                onClick={handleDismissCompactTipForever}
                className="px-1.5 py-0.5 rounded text-[11px] font-medium text-muted hover:text-ink hover:bg-sage-surface transition-colors cursor-pointer shrink-0"
              >
                Don&apos;t show again
              </button>
              <button
                type="button"
                onClick={() => setCompactTipClosedSession(true)}
                title="Close"
                aria-label="Close compact tip"
                className="p-1 -mr-1 rounded-full text-muted hover:text-ink hover:bg-sage-surface transition-colors cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </Panel>
        )}
        <Panel
          position="bottom-left"
          style={{ marginBottom: 103, marginLeft: 15 }}
        >
          <button
            type="button"
            onClick={() => void handleJumpToLatestQuestion()}
            title="Jump to latest question"
            aria-label="Jump to latest question"
            className="w-[28px] h-[28px] rounded-[10px] border border-sage-hairline bg-surface hover:bg-sage-surface text-muted hover:text-ink shadow-[0_4px_14px_-4px_rgba(0,0,0,0.18)] flex items-center justify-center transition-colors cursor-pointer"
          >
            <LocateFixed className="w-3.5 h-3.5" />
          </button>
        </Panel>
        <Controls position="bottom-left" showInteractive={false} />
      </ReactFlow>

      {/* Live Drag-to-Merge Connection Wire Overlay */}
      {mergeDrag && (
        <div
          aria-hidden="true"
          data-merge-drag-overlay="true"
          className="pointer-events-none absolute inset-0 z-40 overflow-hidden"
        >
          <svg className="w-full h-full">
            <defs>
              <marker
                id="gazi-merge-drag-arrow"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#9b7bf7" />
              </marker>
            </defs>
            <circle
              cx={mergeDrag.startX}
              cy={mergeDrag.startY}
              r={5.5}
              fill="#9b7bf7"
              fillOpacity={0.25}
              stroke="#9b7bf7"
              strokeWidth={2}
            />
            <path
              d={`M ${mergeDrag.startX} ${mergeDrag.startY} C ${mergeDrag.startX} ${
                mergeDrag.startY + Math.max(36, Math.abs(mergeDrag.endY - mergeDrag.startY) * 0.45)
              }, ${mergeDrag.endX} ${
                mergeDrag.endY - Math.max(36, Math.abs(mergeDrag.endY - mergeDrag.startY) * 0.45)
              }, ${mergeDrag.endX} ${mergeDrag.endY}`}
              fill="none"
              stroke="#9b7bf7"
              strokeWidth={mergeDrag.target ? 2.8 : 2.2}
              strokeDasharray="6 5"
              markerEnd="url(#gazi-merge-drag-arrow)"
            />
          </svg>
          <div
            style={{
              left: `${Math.max(12, mergeDrag.endX + 14)}px`,
              top: `${Math.max(12, mergeDrag.endY - 34)}px`,
            }}
            className={`absolute px-2.5 py-1 rounded-full border text-[11.5px] font-medium shadow-md backdrop-blur-sm flex items-center gap-1.5 whitespace-nowrap ${
              mergeDrag.target
                ? 'bg-surface/95 border-[#9b7bf7] text-ink'
                : 'bg-surface/90 border-sage-hairline text-muted'
            }`}
          >
            <GitMerge className="w-3 h-3 text-merge-mint shrink-0" />
            <span>
              {mergeDrag.target
                ? `Merge ${mergeDrag.sourceLabel} → ${mergeDrag.target.label}`
                : 'Drop on any target node to merge'}
            </span>
          </div>
        </div>
      )}

      {/* Floating Compacted History Inspector Panel (keeps Canvas tree compact) */}
      {inspectedCompactData && (
        <aside
          data-compact-floating-panel="true"
          onClick={(e) => e.stopPropagation()}
          className="absolute top-4 right-4 z-30 w-[348px] max-w-[calc(100%-32px)] max-h-[calc(100%-32px)] flex flex-col rounded-2xl border border-sage-hairline bg-surface/95 backdrop-blur-md shadow-[0_14px_38px_-12px_rgba(0,0,0,0.3)] overflow-hidden"
        >
          <div className="px-3.5 py-2.5 border-b border-sage-hairline bg-sage-subtle/80 flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <Minimize2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
              <span className="text-xs font-semibold text-ink truncate">
                {inspectedCompactData.headerSummary}
              </span>
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-surface border border-sage-hairline font-branch text-[11px] text-ink-secondary shrink-0">
                <span
                  style={{ backgroundColor: inspectedCompactData.branchColor }}
                  className="w-1.5 h-1.5 rounded-full"
                />
                <span>{inspectedCompactData.branchName}</span>
              </span>
            </div>
            <button
              type="button"
              onClick={() => setInspectedCompactTurnId(null)}
              title="Close"
              aria-label="Close compacted turns panel"
              className="p-1 rounded-full text-muted hover:text-ink hover:bg-sage-surface transition-colors cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-sage-hairline/60">
            {inspectedCompactData.items.length === 0 ? (
              <div className="px-4 py-6 text-xs text-muted text-center">
                No compacted turns recorded
              </div>
            ) : (
              inspectedCompactData.items.map((item) => (
                <div
                  key={item.turn.id}
                  className="group flex items-start gap-2 px-3.5 py-2.5 hover:bg-sage-subtle/80 transition-colors"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setInspectedCompactTurnId(null);
                      enterThreadFocus(inspectedCompactData.compactTurn.threadId, item.turn.id);
                    }}
                    className="flex-1 min-w-0 text-left flex items-start gap-2 cursor-pointer"
                  >
                    <span
                      className={`mt-0.5 px-1.5 py-0.5 rounded font-mono text-[10.5px] font-semibold shrink-0 ${
                        item.turn.kind === 'merge'
                          ? 'bg-purple-500/10 text-purple-600 dark:text-purple-400'
                          : item.turn.kind === 'compact'
                          ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                          : 'bg-sage-surface text-muted'
                      }`}
                    >
                      {item.label}
                    </span>
                    <span className="text-xs text-ink leading-snug line-clamp-2 break-words">
                      {item.text}
                    </span>
                  </button>
                  <button
                    type="button"
                    title="Branch from here"
                    aria-label={`Branch from ${item.label}`}
                    onClick={() => {
                      setInspectedCompactTurnId(null);
                      void branchFromTurnAndAsk({
                        parentThreadId: inspectedCompactData.compactTurn.threadId,
                        forkFromTurnId: item.turn.id,
                        prompt: '',
                        openMode: 'focus',
                      });
                    }}
                    className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 rounded-md text-muted hover:text-ink hover:bg-sage-surface transition-all cursor-pointer shrink-0 mt-0.5"
                  >
                    <GitBranch className="w-3.5 h-3.5 text-leaf-green" />
                  </button>
                </div>
              ))
            )}
          </div>

          <div className="px-3.5 py-2 border-t border-sage-hairline bg-sage-subtle/60 flex items-center justify-between gap-2 shrink-0">
            <span className="text-[11px] text-muted">Click any turn to open in Chat</span>
            <button
              type="button"
              onClick={() => {
                setInspectedCompactTurnId(null);
                enterThreadFocus(
                  inspectedCompactData.compactTurn.threadId,
                  inspectedCompactData.compactTurn.id
                );
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-sage-hairline bg-surface hover:bg-sage-surface text-[11px] font-medium text-ink transition-colors cursor-pointer"
            >
              <span>Open summary</span>
              <ArrowRight className="w-3 h-3" />
            </button>
          </div>
        </aside>
      )}

      {/* Bottom Floating Composer when selected branch on Canvas has 0 turns */}
      {showEmptyBranchComposer && selectedCanvasThread && (
        <div className="absolute bottom-7 left-1/2 -translate-x-1/2 z-20 w-full max-w-xl px-4">
          <ChatComposer
            key={selectedCanvasThread.id}
            threadId={selectedCanvasThread.id}
            autoFocus
            placeholder="Ask anything"
            branchBadge={
              isMultiAgentCanvas && selectedBranchIdent
                ? {
                    name: selectedBranchIdent.name,
                    color: selectedBranchIdent.color,
                  }
                : undefined
            }
            onSubmit={async (promptText, attached) => {
              enterThreadFocus(selectedCanvasThread.id);
              await sendPromptInThread(selectedCanvasThread.id, promptText, attached);
            }}
          />
        </div>
      )}

      {/* Commit Right-Click Menu */}
      {contextMenu && menuThread && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          onClose={() => setContextMenu(null)}
          items={[
            {
              id: 'open',
              label: 'Open',
              icon: <ArrowRight className="w-4 h-4 text-muted" />,
              onClick: () => handleEnterCommitFocus(menuThread.id, contextMenu.turnId),
            },
            {
              id: 'open-split',
              label: 'Open in split view',
              icon: <Columns2 className="w-4 h-4 text-muted" />,
              onClick: () => {
                if (activeWorkspaceId) {
                  void openInSplitView(activeWorkspaceId, menuThread.id);
                }
              },
            },
            {
              id: 'branch',
              label: 'Branch from here',
              disabled: !effectiveMenuTurnId,
              icon: <GitBranch className="w-4 h-4 text-leaf-green" />,
              onClick: () => {
                if (!effectiveMenuTurnId) return;
                const source = menuTurnObj;
                void branchFromTurnAndAsk({
                  parentThreadId: menuThread.id,
                  forkFromTurnId: effectiveMenuTurnId,
                  forkSnapshot: source?.status === 'streaming' ? source.assistantResponse : undefined,
                  prompt: '',
                  openMode: 'focus',
                });
              },
            },
            ...(canUndoMenuMerge && menuTurnObj
              ? [
                  {
                    id: 'undo-merge',
                    label: 'Undo merge',
                    sublabel: 'Reset',
                    dividerBefore: true,
                    icon: <RotateCcw className="w-4 h-4 text-danger" />,
                    onClick: () => void undoMergeTurn(menuTurnObj.id),
                  },
                ]
              : []),
            ...(menuThread.parentThreadId !== null
              ? [
                  {
                    id: 'merge-parent',
                    label: `Merge into ${
                      branchIdentityMap.get(menuThread.parentThreadId)?.name ?? 'parent'
                    }`,
                    sublabel: 'Parent',
                    disabled: !canMergeToParent,
                    dividerBefore: !canUndoMenuMerge,
                    icon: <GitMerge className="w-4 h-4 text-merge-mint" />,
                    onClick: () =>
                      setMergeModalThreadId(menuThread.id, menuThread.parentThreadId, {
                        sourceTurnId: effectiveMenuTurnId,
                      }),
                  },
                ]
              : []),
            ...otherZoneRoots.map((otherRoot, idx) => {
              const targetInfo = resolveThreadTarget(otherRoot, activeWs, turns, settings);
              const agentName =
                PROVIDER_MODELS[targetInfo.provider]?.label ?? targetInfo.provider;
              const hostLabel = targetInfo.sshHost || 'This computer';
              return {
                id: `merge-zone-${otherRoot.id}`,
                label: `Merge into ${agentName}`,
                sublabel: hostLabel,
                disabled: !canMergeAcrossZones,
                dividerBefore:
                  idx === 0 && menuThread.parentThreadId === null && !canUndoMenuMerge,
                icon: <GitMerge className="w-4 h-4 text-merge-mint" />,
                onClick: () =>
                  setMergeModalThreadId(menuThread.id, otherRoot.id, {
                    sourceTurnId: effectiveMenuTurnId,
                  }),
              };
            }),
            {
              id: 'merge-pick-node',
              label:
                menuThread.parentThreadId !== null || otherZoneRoots.length > 0
                  ? 'Merge into specific node'
                  : 'Squash merge',
              disabled: !canMergeFromMenuNode,
              dividerBefore:
                menuThread.parentThreadId === null &&
                otherZoneRoots.length === 0 &&
                !canUndoMenuMerge,
              icon: <GitMerge className="w-4 h-4 text-merge-mint" />,
              onClick: () =>
                setMergeModalThreadId(menuThread.id, null, {
                  sourceTurnId: effectiveMenuTurnId,
                }),
            },
            {
              id: 'compact-branch',
              label: 'Compact branch',
              disabled: !hasCompletedMenuTurns || menuThreadTurns.some((t) => t.status === 'streaming'),
              icon: <Minimize2 className="w-4 h-4 text-emerald-500" />,
              onClick: () => void compactThread(menuThread.id),
            },
            ...(menuThread.parentThreadId !== null
              ? [
                  {
                    id: 'fold',
                    label: 'Collapse branch',
                    muted: true,
                    dividerBefore: true,
                    icon: <Minimize2 className="w-4 h-4" />,
                    onClick: () => void toggleThreadCollapsed(menuThread.id, true),
                  },
                ]
              : []),
            ...(contextMenu.turnId && menuTurnObj
              ? [
                  {
                    id: 'mute',
                    label: menuTurnObj.excludedFromContext
                      ? 'Include in context'
                      : 'Exclude from context',
                    muted: true,
                    dividerBefore: menuThread.parentThreadId === null,
                    icon: menuTurnObj.excludedFromContext ? (
                      <Eye className="w-4 h-4" />
                    ) : (
                      <EyeOff className="w-4 h-4" />
                    ),
                    onClick: () => void toggleTurnContextMute(menuTurnObj.id),
                  },
                ]
              : []),
            ...(menuThread.parentThreadId !== null || !isMultiAgentCanvas
              ? [
                  {
                    id: 'delete',
                    label: menuThread.parentThreadId === null ? 'Delete chat' : 'Delete branch',
                    danger: true,
                    dividerBefore: true,
                    icon: <Trash2 className="w-4 h-4 text-danger" />,
                    onClick: () => requestDeleteThreadSubtree(menuThread.id),
                  },
                ]
              : []),
          ]}
        />
      )}

      {/* Agent Zone Header Right-Click Menu */}
      {zoneHeaderMenu && (
        <ContextMenu
          x={zoneHeaderMenu.x}
          y={zoneHeaderMenu.y}
          onClose={() => setZoneHeaderMenu(null)}
          items={[
            {
              id: 'open-agent-zone',
              label: 'Open agent',
              icon: <ArrowRight className="w-4 h-4 text-muted" />,
              onClick: () => handleEnterCommitFocus(zoneHeaderMenu.rootThreadId, null),
            },
            {
              id: 'open-agent-zone-split',
              label: 'Open in split view',
              icon: <Columns2 className="w-4 h-4 text-muted" />,
              onClick: () => {
                if (activeWorkspaceId) {
                  void openInSplitView(activeWorkspaceId, zoneHeaderMenu.rootThreadId);
                }
              },
            },
            {
              id: 'remove-agent-zone',
              label: isMultiAgentCanvas ? 'Remove agent' : 'Delete squad',
              danger: true,
              dividerBefore: true,
              icon: <Trash2 className="w-4 h-4 text-danger" />,
              onClick: () => {
                if (activeWorkspaceId) {
                  void requestRemoveSquadAgent(activeWorkspaceId, zoneHeaderMenu.rootThreadId);
                }
              },
            },
          ]}
        />
      )}

      {/* Branch Name Right-Click Menu */}
      {branchTagMenu && (
        <ContextMenu
          x={branchTagMenu.x}
          y={branchTagMenu.y}
          onClose={() => setBranchTagMenu(null)}
          items={[
            {
              id: 'rename-branch',
              label: 'Rename',
              icon: <Pencil className="w-3.5 h-3.5 text-muted" />,
              onClick: () => setRenameBranchModalThreadId(branchTagMenu.threadId),
            },
          ]}
        />
      )}

      {/* Empty Canvas Right-Click Menu */}
      {paneMenu && (
        <ContextMenu
          x={paneMenu.x}
          y={paneMenu.y}
          onClose={() => setPaneMenu(null)}
          items={[
            {
              id: 'fold-merged',
              label: 'Collapse merged branches',
              disabled: !hasAnyUnfoldedChildBranches,
              icon: <Minimize2 className="w-4 h-4 text-muted" />,
              onClick: () => void setAllBranchesCollapsed({ onlyMerged: true, collapsed: true }),
            },
            {
              id: 'fold-all',
              label: 'Collapse all child branches',
              disabled: !hasAnyUnfoldedChildBranches,
              icon: <Minimize2 className="w-4 h-4 text-muted" />,
              onClick: () => void setAllBranchesCollapsed({ onlyMerged: false, collapsed: true }),
            },
            {
              id: 'unfold-all',
              label: 'Expand all branches',
              disabled: !hasAnyFoldedBranches,
              icon: <Maximize2 className="w-4 h-4 text-muted" />,
              onClick: () => void setAllBranchesCollapsed({ collapsed: false }),
            },
            (activeWs?.kind === 'squad' || isMultiAgentCanvas) && activeWorkspaceId
              ? {
                  id: 'add-agent-to-squad',
                  label: 'Add agent',
                  dividerBefore: true,
                  icon: <Plus className="w-4 h-4 text-ink" />,
                  onClick: () => openAddAgentToSquadModal(activeWorkspaceId),
                }
              : {
                  id: 'new-conversation',
                  label: 'New Chat',
                  dividerBefore: true,
                  icon: <Plus className="w-4 h-4 text-ink" />,
                  onClick: () => openNewChatModal(null),
                },
          ]}
        />
      )}
    </div>
  );
};

export const CanvasView: React.FC<CanvasViewProps> = (props) => (
  <ReactFlowProvider>
    <CanvasViewInner {...props} />
  </ReactFlowProvider>
);
