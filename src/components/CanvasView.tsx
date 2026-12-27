import React, { useCallback, useMemo, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  Position,
  ReactFlow,
  type Edge,
  type EdgeTypes,
  type Node,
  type NodeHandle,
  type NodeTypes,
} from '@xyflow/react';
import {
  ArrowRight,
  Eye,
  EyeOff,
  GitBranch,
  GitMerge,
  Maximize2,
  Minimize2,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import type { ThreadNode, Turn } from '../types';
import {
  CommitQuestionNode,
  type CommitQuestionNodeData,
  type FoldedBranchBadgeInfo,
} from './CanvasGitNodes';
import { GitRailEdge, type GitRailEdgeData } from './GitRailEdge';
import { ChatComposer } from './ChatComposer';
import { ContextMenu } from './ContextMenu';
import { isIMEComposing } from '../utils/ime';
import { computeWorkspaceBranchIdentities, LANE_COLORS } from '../utils/branchIdentity';

const COL_STRIDE = 344;
const FIRST_ROW_Y = 44;
const ROW_STRIDE = 104;
const NODE_W = 312;
const NODE_H = 72;

const COMMIT_NODE_MEASURED = { width: NODE_W, height: NODE_H };
const COMMIT_NODE_HANDLES: NodeHandle[] = [
  { id: 'rail-in', type: 'target', position: Position.Top, x: 15.5, y: 45.5, width: 1, height: 1 },
  { id: 'rail-out', type: 'source', position: Position.Bottom, x: 15.5, y: 45.5, width: 1, height: 1 },
];
const FIT_VIEW_OPTIONS = { padding: 0.25, maxZoom: 1.0 };

const nodeTypes: NodeTypes = {
  commitQuestion: CommitQuestionNode,
};

const edgeTypes: EdgeTypes = {
  gitRail: GitRailEdge,
};

interface TimelineCommitItem {
  rowId: string;
  turnId: string | null;
  threadId: string;
  branchName: string;
  branchColor: string;
  lane: number;
  isBranchStart: boolean;
  isBranchHead: boolean;
  questionIndexLabel: string;
  questionText: string;
  isMergeCommit: boolean;
  mergedFromThreadId?: string;
  isDraft: boolean;
  isStreaming: boolean;
  isMuted: boolean;
  parentRowId: string | null;
  mergeFromRowId: string | null;
  createdAt: number;
}

export const CanvasView: React.FC = () => {
  const threads = useAppStore((s) => s.threads);
  const turns = useAppStore((s) => s.turns);
  const activeThreadId = useAppStore((s) => s.activeThreadId);
  const focusedTurnId = useAppStore((s) => s.focusedTurnId);

  const enterThreadFocus = useAppStore((s) => s.enterThreadFocus);
  const setActiveThreadId = useAppStore((s) => s.setActiveThreadId);
  const setMergeModalThreadId = useAppStore((s) => s.setMergeModalThreadId);
  const setRenameBranchModalThreadId = useAppStore((s) => s.setRenameBranchModalThreadId);
  const createWorkspace = useAppStore((s) => s.createWorkspace);
  const sendPromptInThread = useAppStore((s) => s.sendPromptInThread);
  const branchFromTurnAndAsk = useAppStore((s) => s.branchFromTurnAndAsk);
  const toggleTurnContextMute = useAppStore((s) => s.toggleTurnContextMute);
  const toggleThreadCollapsed = useAppStore((s) => s.toggleThreadCollapsed);
  const setAllBranchesCollapsed = useAppStore((s) => s.setAllBranchesCollapsed);
  const deleteThreadSubtree = useAppStore((s) => s.deleteThreadSubtree);
  const buildContextReport = useAppStore((s) => s.buildContextReport);

  const [hoveredBranchId, setHoveredBranchId] = useState<string | null>(null);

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
  const [paneMenu, setPaneMenu] = useState<{ x: number; y: number } | null>(null);

  const [branchModal, setBranchModal] = useState<{
    parentThreadId: string;
    forkFromTurnId: string;
    forkSnapshot?: string;
  } | null>(null);
  const [branchPrompt, setBranchPrompt] = useState('');

  // 1) 전체 트리 DFS 순서 및 브랜치 식별자(사용자 지정 이름 또는 main, branch-1, branch-2...) 부여
  const { allOrderedThreads, branchIdentityMap, childrenByParent } = useMemo(() => {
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

    return {
      allOrderedThreads: orderedThreads,
      branchIdentityMap: identityMap,
      childrenByParent: kidsMap,
    };
  }, [threads]);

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
        set.add(turn.mergedFromThreadId);
      }
    }
    return set;
  }, [turns]);

  // 2) 방법 2 (Branch Folding): 접힌 브랜치 서브트리 필터링 및 부모 커밋별 접힌 배지 매핑
  const { visibleThreads, foldedBadgesByTurnId, foldedBranchInfoById } = useMemo(() => {
    const visible: ThreadNode[] = [];
    const hiddenSubtreeIds = new Set<string>();
    const badgesByTurn = new Map<string, FoldedBranchBadgeInfo[]>();
    const foldedInfoMap = new Map<string, FoldedBranchBadgeInfo>();

    // 서브트리 전체 턴 개수 합산 헬퍼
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

  // 3) 위상 + 시간순 행(Row) 정렬 후 방법 1 (Interval-Graph Lane Recycling) 적용!
  const timelineRows = useMemo(() => {
    const visibleIdSet = new Set(visibleThreads.map((t) => t.id));
    const rawItems: Omit<TimelineCommitItem, 'lane'>[] = [];

    for (const thread of visibleThreads) {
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
          forkParentRowId = thread.forkFromTurnId;
        } else if (parentTurns.length > 0) {
          forkParentRowId = parentTurns[parentTurns.length - 1].id;
        } else {
          forkParentRowId = `draft_${thread.parentThreadId}`;
        }
      }

      if (tTurns.length === 0) {
        rawItems.push({
          rowId: `draft_${thread.id}`,
          turnId: null,
          threadId: thread.id,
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
        tTurns.forEach((turn, idx) => {
          const isMerge = turn.kind === 'merge';
          if (!isMerge) qCounter += 1;
          const mergeSourceVisible =
            isMerge && turn.mergedFromThreadId && visibleIdSet.has(turn.mergedFromThreadId);

          rawItems.push({
            rowId: turn.id,
            turnId: turn.id,
            threadId: thread.id,
            branchName: ident.name,
            branchColor: ident.color,
            isBranchStart: idx === 0,
            isBranchHead: idx === tTurns.length - 1,
            questionIndexLabel: isMerge ? 'merge' : `Q${qCounter}`,
            questionText: isMerge
              ? `Merged from ${turn.mergedFromTitle ?? 'child branch'}`
              : turn.userPrompt,
            isMergeCommit: isMerge,
            mergedFromThreadId: turn.mergedFromThreadId,
            isDraft: false,
            isStreaming: turn.status === 'streaming',
            isMuted: Boolean(turn.excludedFromContext),
            parentRowId: idx === 0 ? forkParentRowId : tTurns[idx - 1].id,
            mergeFromRowId: mergeSourceVisible ? turn.mergedFromTurnId ?? null : null,
            createdAt: turn.createdAt,
          });
        });
      }
    }

    // Step 3-A: 위상 + 시간순 행 인덱스 확정
    const byId = new Map(rawItems.map((item) => [item.rowId, item]));
    const placed = new Set<string>();
    const sorted: Omit<TimelineCommitItem, 'lane'>[] = [];

    while (sorted.length < rawItems.length) {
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
        sorted.push(...rawItems.filter((item) => !placed.has(item.rowId)));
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
      sorted.push(next);
    }

    // Step 3-B: 각 브랜치의 실제 수직 점유 구간 [startRow, endRow] 계산 및 빈 열 재활용(Lane Recycling)!
    const rowIdxById = new Map<string, number>();
    sorted.forEach((item, idx) => rowIdxById.set(item.rowId, idx));

    const spanByThread = new Map<string, { startRow: number; endRow: number }>();
    for (let idx = 0; idx < sorted.length; idx++) {
      const item = sorted[idx];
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

      // 이 행이 다른 하위 브랜치를 병합하는 MERGE 커밋이면, 원본 하위 브랜치 레인이 이 행까지 점유됨
      if (item.isMergeCommit && item.mergedFromThreadId && spanByThread.has(item.mergedFromThreadId)) {
        const childSpan = spanByThread.get(item.mergedFromThreadId)!;
        childSpan.endRow = Math.max(childSpan.endRow, idx);
      }
    }

    // 레인별 점유 구간 리스트: laneIntervals[lane] = Array<{ startRow, endRow }>
    const laneIntervals: Array<Array<{ startRow: number; endRow: number }>> = [[]];
    const assignedLaneByThread = new Map<string, number>();

    const rootId = visibleThreads[0]?.id;
    if (rootId) {
      assignedLaneByThread.set(rootId, 0);
      const rootSpan = spanByThread.get(rootId) ?? { startRow: 0, endRow: sorted.length };
      laneIntervals[0].push(rootSpan);
    }

    // 브랜치 시작 시점 순으로 가장 왼쪽의 비어있는 보조 레인(lane >= 1)을 배정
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
        const intervals = laneIntervals[candidate];
        const hasOverlap = intervals.some(
          (iv) => !(span.startRow > iv.endRow || span.endRow < iv.startRow)
        );
        if (!hasOverlap) {
          chosenLane = candidate;
          break;
        }
      }

      if (chosenLane === -1) {
        chosenLane = Math.max(1, laneIntervals.length);
        while (laneIntervals.length <= chosenLane) {
          laneIntervals.push([]);
        }
      }

      assignedLaneByThread.set(branch.id, chosenLane);
      laneIntervals[chosenLane].push(span);
    }

    return sorted.map((item) => ({
      ...item,
      lane: assignedLaneByThread.get(item.threadId) ?? 0,
    }));
  }, [visibleThreads, branchIdentityMap, turnsByThread]);

  // 4) 호버/선택 기준 활성 브랜치 전체 + 상위 분기 계보(parentRowId 역추적) 하이라이트
  //    timelineRows 그래프에서 직접 역추적하므로 뮤트 여부나 하위 브랜치 위치와 무관하게 100% 정확히 강조됨!
  const targetThreadForLineage = hoveredBranchId ?? activeThreadId;

  const activeLineageRowIds = useMemo(() => {
    const rowSet = new Set<string>();
    if (!targetThreadForLineage) return rowSet;

    const itemById = new Map(timelineRows.map((r) => [r.rowId, r]));

    // 타겟 브랜치에 속한 모든 질문 행 포함 + 각 시작점에서 parentRowId를 따라 루트 첫 질문까지 역추적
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

  const handleContextMenuOpen = useCallback(
    (e: React.MouseEvent, threadId: string, turnId: string | null) => {
      setPaneMenu(null);
      setBranchTagMenu(null);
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

  // 5) React Flow Nodes
  //    @xyflow/react v12에서 controlled nodes 재생성 시 measured/handles가 빠지면
  //    매 렌더마다 노드가 1프레임 visibility:hidden 처리되어 mouseleave↔mouseenter 무한 진동이 발생하므로
  //    고정 크기(312x64)와 핸들 좌표를 명시적으로 고정합니다.
  const nodes: Node[] = useMemo(() => {
    const hasHover = Boolean(hoveredBranchId);
    const rootId = visibleThreads[0]?.id;

    return timelineRows.map((item, rowIdx) => {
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

      const commitData: CommitQuestionNodeData = {
        rowId: item.rowId,
        turnId: item.turnId,
        threadId: item.threadId,
        branchName: item.branchName,
        canCollapseBranch: item.threadId !== rootId,
        isBranchStart: item.isBranchStart,
        isMergedBranch: mergedChildThreadIds.has(item.threadId),
        questionIndexLabel: item.questionIndexLabel,
        questionText: item.questionText,
        laneColor: item.branchColor,
        isMergeCommit: item.isMergeCommit,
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
        onSelect: handleSelectCommit,
        onEnterFocus: handleEnterCommitFocus,
        onToggleCollapse: handleToggleCollapse,
        onContextMenuOpen: handleContextMenuOpen,
        onBranchContextMenuOpen: handleBranchContextMenuOpen,
        onHoverEnter: handleHoverEnter,
        onHoverLeave: handleHoverLeave,
      };

      return {
        id: `commit_${item.rowId}`,
        type: 'commitQuestion',
        position: {
          x: item.lane * COL_STRIDE,
          y: FIRST_ROW_Y + rowIdx * ROW_STRIDE,
        },
        width: NODE_W,
        height: NODE_H,
        measured: COMMIT_NODE_MEASURED,
        handles: COMMIT_NODE_HANDLES,
        zIndex: 10,
        draggable: false,
        data: commitData,
      };
    });
  }, [
    visibleThreads,
    timelineRows,
    activeLineageRowIds,
    foldedBadgesByTurnId,
    foldedBranchInfoById,
    mergedChildThreadIds,
    activeThreadId,
    focusedTurnId,
    hoveredBranchId,
    handleSelectCommit,
    handleEnterCommitFocus,
    handleToggleCollapse,
    handleContextMenuOpen,
    handleBranchContextMenuOpen,
    handleHoverEnter,
    handleHoverLeave,
  ]);

  // 6) React Flow Edges
  const edges: Edge[] = useMemo(() => {
    const hasHover = Boolean(hoveredBranchId);
    const result: Edge[] = [];
    const itemById = new Map(timelineRows.map((r) => [r.rowId, r]));

    for (const row of timelineRows) {
      if (row.parentRowId && itemById.has(row.parentRowId)) {
        const parent = itemById.get(row.parentRowId)!;
        const isFork = parent.lane !== row.lane;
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
  const isBrandNewEmptyRoot = turns.length === 0 && rootThread !== null;

  const handleBranchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!branchModal || !branchPrompt.trim()) return;
    const modal = branchModal;
    const p = branchPrompt.trim();
    setBranchModal(null);
    setBranchPrompt('');
    await branchFromTurnAndAsk({
      parentThreadId: modal.parentThreadId,
      forkFromTurnId: modal.forkFromTurnId,
      forkSnapshot: modal.forkSnapshot,
      prompt: p,
      openMode: 'focus',
    });
  };

  const menuThread = contextMenu
    ? threads.find((t) => t.id === contextMenu.threadId) ?? null
    : null;
  const menuThreadTurns = contextMenu ? turnsByThread.get(contextMenu.threadId) ?? [] : [];
  const effectiveMenuTurnId =
    contextMenu?.turnId ?? menuThreadTurns[menuThreadTurns.length - 1]?.id ?? null;
  const menuTurnObj = effectiveMenuTurnId
    ? turns.find((t) => t.id === effectiveMenuTurnId) ?? null
    : null;
  const canMergeMenuThread =
    menuThread !== null &&
    menuThread.parentThreadId !== null &&
    menuThreadTurns.length > 0;

  const hasAnyFoldedBranches = threads.some((t) => t.parentThreadId !== null && t.collapsedOnCanvas);
  const hasAnyUnfoldedChildBranches = threads.some(
    (t) => t.parentThreadId !== null && !t.collapsedOnCanvas
  );

  return (
    <div className="relative flex-1 h-full w-full bg-canvas">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        nodesDraggable={false}
        nodesConnectable={false}
        zoomOnDoubleClick={false}
        onNodeDoubleClick={(_e, node) => {
          const d = node.data as CommitQuestionNodeData;
          handleEnterCommitFocus(d.threadId, d.turnId);
        }}
        onPaneClick={() => {
          setContextMenu(null);
          setBranchTagMenu(null);
          setPaneMenu(null);
        }}
        onPaneContextMenu={(e) => {
          e.preventDefault();
          setContextMenu(null);
          setBranchTagMenu(null);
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
        <Controls position="bottom-left" showInteractive={false} />
      </ReactFlow>

      {/* 새 빈 대화 첫 질문 입력창 (AGY / Codex 2-Tier Composer) */}
      {isBrandNewEmptyRoot && rootThread && (
        <div className="absolute bottom-7 left-1/2 -translate-x-1/2 z-20 w-full max-w-xl px-4">
          <ChatComposer
            autoFocus
            placeholder="Ask anything"
            onSubmit={async (promptText, attached) => {
              enterThreadFocus(rootThread.id);
              await sendPromptInThread(rootThread.id, promptText, attached);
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
              id: 'branch',
              label: 'Branch from here',
              disabled: !effectiveMenuTurnId,
              icon: <GitBranch className="w-4 h-4 text-leaf-green" />,
              onClick: () => {
                if (!effectiveMenuTurnId) return;
                const source = menuTurnObj;
                setBranchModal({
                  forkSnapshot: source?.status === 'streaming' ? source.assistantResponse : undefined,
                  parentThreadId: menuThread.id,
                  forkFromTurnId: effectiveMenuTurnId,
                });
                setBranchPrompt('');
              },
            },
            {
              id: 'merge',
              label: 'Squash merge',
              disabled: !canMergeMenuThread,
              icon: <GitMerge className="w-4 h-4 text-merge-mint" />,
              onClick: () => setMergeModalThreadId(menuThread.id),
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
            {
              id: 'delete',
              label: menuThread.parentThreadId === null ? 'Delete chat' : 'Delete branch',
              danger: true,
              dividerBefore: true,
              icon: <Trash2 className="w-4 h-4 text-danger" />,
              onClick: () => void deleteThreadSubtree(menuThread.id),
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
            {
              id: 'new-conversation',
              label: 'New Chat',
              dividerBefore: true,
              icon: <Plus className="w-4 h-4 text-ink" />,
              onClick: () => void createWorkspace(),
            },
          ]}
        />
      )}

      {/* Branch Prompt Modal */}
      {branchModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 backdrop-blur-2xs p-4">
          <form
            onSubmit={handleBranchSubmit}
            className="w-full max-w-md rounded-card bg-surface border border-sage-hairline shadow-xl p-5 space-y-3.5"
          >
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-ink">New branch from this commit</span>
              <button
                type="button"
                onClick={() => setBranchModal(null)}
                className="p-1 rounded-pill text-muted hover:text-ink"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <textarea
              autoFocus
              rows={3}
              value={branchPrompt}
              onChange={(e) => setBranchPrompt(e.target.value)}
              placeholder="Ask in new branch"
              className="w-full rounded-pill bg-sage-subtle border border-sage-hairline p-3 text-sm text-ink placeholder:text-muted-light focus:outline-none focus:border-ink resize-none"
              onKeyDown={(e) => {
                if (isIMEComposing(e)) return;
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleBranchSubmit(e);
                }
              }}
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setBranchModal(null)}
                className="px-3 py-1.5 rounded-pill text-xs text-muted hover:text-ink"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!branchPrompt.trim()}
                className="px-3.5 py-1.5 rounded-pill bg-accent hover:bg-accent-hover disabled:opacity-30 text-xs font-semibold text-on-accent"
              >
                Branch
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
