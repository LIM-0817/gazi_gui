import React, { useMemo, useState } from 'react';
import { Columns2, GitBranch, GitMerge, Maximize2, Minimize2, PanelLeftClose, Pencil, RotateCcw, Trash2 } from 'lucide-react';
import { canUndoMergeTurn } from '../store/context';
import { getRootAncestorId, useAppStore } from '../store/useAppStore';
import type { Turn } from '../types';
import { ContextMenu } from './ContextMenu';
import { computeWorkspaceBranchIdentities, LANE_COLORS } from '../utils/branchIdentity';

const LANE_STROKES = LANE_COLORS;

interface GraphCommitRow {
  id: string;
  threadId: string;
  threadTitle: string;
  branchShortName: string;
  lane: number;
  label: string;
  turnIndex: number;
  isBranchHead: boolean;
  isDraft: boolean;
  isMergeCommit: boolean;
  isCompactCommit?: boolean;
  isCompactExpanded?: boolean;
  mergeFromRowId: string | null;
  parentRowId: string | null;
  createdAt: number;
}

const ROW_H = 52;
const LANE_W = 16;
const PAD_X = 16;

interface GitBranchTreeSidebarProps {
  currentThreadId: string;
  workspaceIdOverride?: string | null;
  isSplitGraph?: boolean;
  headerLabel?: string;
  compactWidth?: boolean;
  onCloseGraphOverride?: () => void;
}

export const GitBranchTreeSidebar: React.FC<GitBranchTreeSidebarProps> = ({
  currentThreadId,
  workspaceIdOverride = null,
  isSplitGraph = false,
  headerLabel,
  compactWidth = false,
  onCloseGraphOverride,
}) => {
  const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId);
  const useSplitStore = Boolean(workspaceIdOverride && workspaceIdOverride !== activeWorkspaceId);
  const threads = useAppStore((s) => (useSplitStore ? s.splitThreads : s.threads));
  const turns = useAppStore((s) => (useSplitStore ? s.splitTurns : s.turns));
  const focusedTurnId = useAppStore((s) => (isSplitGraph ? null : s.focusedTurnId));
  const splitThreadId = useAppStore((s) => s.splitThreadId);

  const setActiveThreadId = useAppStore((s) => s.setActiveThreadId);
  const setSplitThreadId = useAppStore((s) => s.setSplitThreadId);
  const setMergeModalThreadId = useAppStore((s) => s.setMergeModalThreadId);
  const undoMergeTurn = useAppStore((s) => s.undoMergeTurn);
  const setRenameBranchModalThreadId = useAppStore((s) => s.setRenameBranchModalThreadId);
  const toggleGitGraph = useAppStore((s) => s.toggleGitGraph);
  const branchFromTurnAndAsk = useAppStore((s) => s.branchFromTurnAndAsk);
  const requestDeleteThreadSubtree = useAppStore((s) => s.requestDeleteThreadSubtree);
  const buildContextReport = useAppStore((s) => s.buildContextReport);

  const [rowMenu, setRowMenu] = useState<{
    x: number;
    y: number;
    row: GraphCommitRow;
  } | null>(null);
  const [branchChipMenu, setBranchChipMenu] = useState<{
    x: number;
    y: number;
    threadId: string;
  } | null>(null);
  const [expandedCompactIds, setExpandedCompactIds] = useState<Record<string, boolean>>({});

  const { treeThreads, branchIdentityMap, hasOtherAgentZones } = useMemo(() => {
    const { orderedThreads, identityMap } = computeWorkspaceBranchIdentities(threads);
    const currentZoneRootId = getRootAncestorId(currentThreadId, threads);
    // Always keep each Graph strictly scoped to its own agent zone so Squad split panes have two distinct graphs
    const visibleZoneThreads = orderedThreads.filter(
      (t) => getRootAncestorId(t.id, threads) === currentZoneRootId
    );
    const otherZones = orderedThreads.some(
      (t) => t.parentThreadId === null && t.id !== currentZoneRootId
    );
    return {
      treeThreads: visibleZoneThreads,
      branchIdentityMap: identityMap,
      hasOtherAgentZones: otherZones,
    };
  }, [threads, currentThreadId]);

  const activeContextTurnIds = useMemo(() => {
    const report = buildContextReport(currentThreadId);
    const set = new Set<string>();
    if (report) {
      for (const item of report.effectiveTurns) {
        set.add(item.turn.id);
      }
    }
    return set;
  }, [buildContextReport, currentThreadId, threads, turns]);

  const { rows, laneCount } = useMemo(() => {
    const laneMap = new Map<string, number>();
    treeThreads.forEach((t, idx) => laneMap.set(t.id, idx));

    const turnsByThread = new Map<string, Turn[]>();
    for (const turn of turns) {
      if (!laneMap.has(turn.threadId)) continue;
      const arr = turnsByThread.get(turn.threadId) ?? [];
      arr.push(turn);
      turnsByThread.set(turn.threadId, arr);
    }
    for (const arr of turnsByThread.values()) {
      arr.sort((a, b) => a.index - b.index);
    }

    const hiddenByCompactId = new Map<string, string>();
    for (const t of treeThreads) {
      const tTurns = turnsByThread.get(t.id) ?? [];
      for (const turn of tTurns) {
        if (
          turn.kind === 'compact' &&
          turn.status === 'done' &&
          !turn.excludedFromContext &&
          !expandedCompactIds[turn.id] &&
          Array.isArray(turn.compactedTurnIds)
        ) {
          for (const cid of turn.compactedTurnIds) {
            hiddenByCompactId.set(cid, turn.id);
          }
        }
      }
    }

    const resolveVisibleId = (id: string | null): string | null => {
      if (!id) return null;
      let cur = id;
      const seen = new Set<string>();
      while (hiddenByCompactId.has(cur) && !seen.has(cur)) {
        seen.add(cur);
        cur = hiddenByCompactId.get(cur)!;
      }
      return cur;
    };

    const formatCompactRowLabel = (turn: Turn): string => {
      const c = turn.compactedCount ?? turn.compactedTurnIds?.length ?? 0;
      const m = turn.compactedMergeCount ?? 0;
      const parts: string[] = [];
      if (c > 0) parts.push(`${c} ${c === 1 ? 'turn' : 'turns'}`);
      if (m > 0) parts.push(`${m} ${m === 1 ? 'merge' : 'merges'}`);
      return parts.length > 0 ? `Compacted · ${parts.join(' · ')}` : 'Compacted summary';
    };

    const rawNodes: GraphCommitRow[] = [];
    for (const t of treeThreads) {
      const lane = laneMap.get(t.id) ?? 0;
      const ident = branchIdentityMap.get(t.id);
      const branchShortName = ident?.name ?? (lane === 0 ? 'main' : `branch-${lane}`);
      const tTurns = turnsByThread.get(t.id) ?? [];

      let forkParentRowId: string | null = null;
      if (t.parentThreadId) {
        const parentTurns = turnsByThread.get(t.parentThreadId) ?? [];
        if (t.forkFromTurnId && parentTurns.some((pt) => pt.id === t.forkFromTurnId)) {
          forkParentRowId = resolveVisibleId(t.forkFromTurnId);
        } else if (parentTurns.length > 0) {
          forkParentRowId = resolveVisibleId(parentTurns[parentTurns.length - 1].id);
        } else {
          forkParentRowId = `draft_${t.parentThreadId}`;
        }
      }

      if (tTurns.length === 0) {
        rawNodes.push({
          id: `draft_${t.id}`,
          threadId: t.id,
          threadTitle: t.title,
          branchShortName,
          lane,
          label: 'Ask anything',
          turnIndex: 0,
          isBranchHead: true,
          isDraft: true,
          isMergeCommit: false,
          mergeFromRowId: null,
          parentRowId: forkParentRowId,
          createdAt: t.createdAt,
        });
      } else {
        const visibleTurns = tTurns.filter((turn) => !hiddenByCompactId.has(turn.id));
        visibleTurns.forEach((turn, vIdx) => {
          const isCompact = turn.kind === 'compact';
          rawNodes.push({
            id: turn.id,
            threadId: t.id,
            threadTitle: t.title,
            branchShortName,
            lane,
            label:
              turn.kind === 'merge'
                ? `Merged: ${turn.mergedFromTitle ?? 'child branch'}`
                : isCompact
                ? formatCompactRowLabel(turn)
                : turn.userPrompt,
            turnIndex: turn.index,
            isBranchHead: vIdx === visibleTurns.length - 1,
            isDraft: false,
            isMergeCommit: turn.kind === 'merge',
            isCompactCommit: isCompact,
            isCompactExpanded: Boolean(expandedCompactIds[turn.id]),
            mergeFromRowId:
              turn.kind === 'merge' ? resolveVisibleId(turn.mergedFromTurnId ?? null) : null,
            parentRowId: vIdx === 0 ? forkParentRowId : visibleTurns[vIdx - 1].id,
            createdAt: turn.createdAt,
          });
        });
      }
    }

    const nodeById = new Map(rawNodes.map((n) => [n.id, n]));
    const placed = new Set<string>();
    const ordered: GraphCommitRow[] = [];

    while (ordered.length < rawNodes.length) {
      const ready = rawNodes.filter((n) => {
        if (placed.has(n.id)) return false;
        const parentReady =
          !n.parentRowId || !nodeById.has(n.parentRowId) || placed.has(n.parentRowId);
        const mergeReady =
          !n.mergeFromRowId || !nodeById.has(n.mergeFromRowId) || placed.has(n.mergeFromRowId);
        return parentReady && mergeReady;
      });
      if (ready.length === 0) {
        ordered.push(...rawNodes.filter((n) => !placed.has(n.id)));
        break;
      }
      ready.sort((a, b) => a.createdAt - b.createdAt || a.lane - b.lane);
      const pick = ready[0];
      placed.add(pick.id);
      ordered.push(pick);
    }

    return {
      rows: ordered,
      laneCount: Math.max(1, treeThreads.length),
    };
  }, [treeThreads, branchIdentityMap, turns, expandedCompactIds]);

  const rowIndexById = useMemo(() => {
    const m = new Map<string, number>();
    rows.forEach((r, idx) => m.set(r.id, idx));
    return m;
  }, [rows]);

  const svgWidth = Math.max(44, PAD_X * 2 + (laneCount - 1) * LANE_W);
  const svgHeight = Math.max(ROW_H, rows.length * ROW_H);

  const closeGraph = () => {
    if (onCloseGraphOverride) {
      onCloseGraphOverride();
    } else {
      toggleGitGraph(false);
    }
  };

  const closeGraphOnMobile = () => {
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      closeGraph();
    }
  };

  return (
    <>
      <div
        onClick={closeGraph}
        aria-hidden="true"
        className="fixed inset-0 z-30 bg-black/35 backdrop-blur-2xs md:hidden"
      />
      <aside className={`fixed inset-y-0 left-0 z-40 w-72 max-w-[84vw] shadow-2xl md:static md:inset-auto md:z-auto ${compactWidth ? 'md:w-48' : onCloseGraphOverride ? 'md:w-52' : 'md:w-64'} md:shadow-none shrink-0 h-full bg-surface border-r border-sage-hairline flex flex-col select-none`}>
      {/* Minimal Header & Branch Chips */}
      <div className="px-3.5 py-3 border-b border-sage-hairline-light flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-1.5">
          <span
            title={headerLabel || 'Graph'}
            className="text-xs font-semibold text-ink-secondary tracking-tight truncate"
          >
            {headerLabel || 'Graph'}
          </span>
          <button
            type="button"
            onClick={closeGraph}
            title="Collapse graph"
            aria-label="Collapse graph"
            className="p-1 rounded-md text-muted hover:text-ink hover:bg-sage-surface transition-colors"
          >
            <PanelLeftClose className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {treeThreads.map((branch, idx) => {
            const ident = branchIdentityMap.get(branch.id);
            const stroke = ident?.color ?? LANE_STROKES[idx % LANE_STROKES.length];
            const branchLabel = ident?.name ?? (idx === 0 ? 'main' : `branch-${idx}`);
            const isCurrent = branch.id === currentThreadId;
            return (
              <button
                key={branch.id}
                type="button"
                onClick={() => {
                  setActiveThreadId(branch.id);
                  closeGraphOnMobile();
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setRowMenu(null);
                  setBranchChipMenu({
                    x: e.clientX,
                    y: e.clientY,
                    threadId: branch.id,
                  });
                }}
                title={branch.title}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border font-branch text-xs transition-colors ${
                  isCurrent
                    ? 'border-accent bg-accent text-on-accent font-medium'
                    : 'border-sage-hairline bg-surface text-muted hover:text-ink hover:border-muted'
                }`}
              >
                <span
                  style={{ backgroundColor: stroke }}
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                  aria-hidden="true"
                />
                <span>{branchLabel}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Git Graph Lanes + Commit Rows */}
      <div className="flex-1 overflow-y-auto overflow-x-auto relative py-2">
        <div className="relative min-w-full" style={{ height: `${svgHeight}px` }}>
          <svg
            width={svgWidth}
            height={svgHeight}
            className="absolute top-0 left-0 pointer-events-none z-10"
            aria-hidden="true"
          >
            {/* 1) Fork & Same-Lane Edges */}
            {rows.map((row, childIdx) => {
              if (!row.parentRowId) return null;
              const parentIdx = rowIndexById.get(row.parentRowId);
              if (parentIdx === undefined) return null;
              const parentRow = rows[parentIdx];

              const x1 = PAD_X + parentRow.lane * LANE_W;
              const y1 = parentIdx * ROW_H + ROW_H / 2;
              const x2 = PAD_X + row.lane * LANE_W;
              const y2 = childIdx * ROW_H + ROW_H / 2;

              const stroke = LANE_STROKES[row.lane % LANE_STROKES.length];
              const edgeActive =
                (activeContextTurnIds.has(row.id) ||
                  (row.isDraft && row.threadId === currentThreadId)) &&
                activeContextTurnIds.has(parentRow.id);

              if (parentRow.lane === row.lane) {
                return (
                  <line
                    key={`l_${parentRow.id}_${row.id}`}
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    stroke={stroke}
                    strokeWidth={edgeActive ? 2 : 1.5}
                    strokeOpacity={edgeActive ? 1 : 0.38}
                  />
                );
              }

              const bendY = Math.min(y2, y1 + 24);
              const d = `M ${x1} ${y1} C ${x1} ${y1 + 14}, ${x2} ${bendY - 12}, ${x2} ${bendY} L ${x2} ${y2}`;
              return (
                <path
                  key={`f_${parentRow.id}_${row.id}`}
                  d={d}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={edgeActive ? 2 : 1.6}
                  strokeOpacity={edgeActive ? 1 : 0.4}
                  strokeDasharray={row.isDraft ? '3 3' : undefined}
                />
              );
            })}

            {/* 2) Squash Merge Curves */}
            {rows.map((row, mergeIdx) => {
              if (!row.isMergeCommit || !row.mergeFromRowId) return null;
              const sourceIdx = rowIndexById.get(row.mergeFromRowId);
              if (sourceIdx === undefined) return null;
              const sourceRow = rows[sourceIdx];

              const xSource = PAD_X + sourceRow.lane * LANE_W;
              const ySource = sourceIdx * ROW_H + ROW_H / 2;
              const xTarget = PAD_X + row.lane * LANE_W;
              const yTarget = mergeIdx * ROW_H + ROW_H / 2;

              const stroke = LANE_STROKES[sourceRow.lane % LANE_STROKES.length];
              const bendStartY = Math.max(ySource, yTarget - 24);
              const d = `M ${xSource} ${ySource} L ${xSource} ${bendStartY} C ${xSource} ${bendStartY + 12}, ${xTarget} ${yTarget - 14}, ${xTarget} ${yTarget}`;

              return (
                <path
                  key={`m_${sourceRow.id}_${row.id}`}
                  d={d}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={1.8}
                  strokeDasharray="4 3"
                  strokeOpacity={activeContextTurnIds.has(row.id) ? 0.9 : 0.4}
                />
              );
            })}

            {/* 3) Commit Dots */}
            {rows.map((row, idx) => {
              const cx = PAD_X + row.lane * LANE_W;
              const cy = idx * ROW_H + ROW_H / 2;
              const stroke = LANE_STROKES[row.lane % LANE_STROKES.length];
              const inContext =
                activeContextTurnIds.has(row.id) ||
                (row.isDraft && row.threadId === currentThreadId);
              const isCurrentHead =
                row.threadId === currentThreadId &&
                (focusedTurnId ? row.id === focusedTurnId : row.isBranchHead);

              if (row.isMergeCommit) {
                return (
                  <g key={`d_${row.id}`}>
                    <circle
                      cx={cx}
                      cy={cy}
                      r={6}
                      fill="var(--color-merge-surface)"
                      stroke="#9b7bf7"
                      strokeWidth={1.8}
                    />
                    <circle cx={cx} cy={cy} r={2.5} fill="#9b7bf7" />
                  </g>
                );
              }

              if (row.isCompactCommit) {
                return (
                  <g key={`d_${row.id}`}>
                    <circle
                      cx={cx}
                      cy={cy}
                      r={6}
                      fill="var(--color-surface)"
                      stroke="#38b865"
                      strokeWidth={1.8}
                    />
                    <circle cx={cx} cy={cy} r={2.5} fill="#38b865" />
                  </g>
                );
              }

              return (
                <g key={`d_${row.id}`}>
                  {isCurrentHead && (
                    <circle
                      cx={cx}
                      cy={cy}
                      r={6.5}
                      fill="var(--color-surface)"
                      stroke={stroke}
                      strokeWidth={1.75}
                    />
                  )}
                  <circle
                    cx={cx}
                    cy={cy}
                    r={isCurrentHead ? 3.2 : 4}
                    fill={inContext ? stroke : 'var(--color-surface)'}
                    stroke={stroke}
                    strokeWidth={1.75}
                    strokeDasharray={row.isDraft ? '2 2' : undefined}
                  />
                </g>
              );
            })}
          </svg>

          {/* Commit Rows */}
          {rows.map((row, idx) => {
            const isCheckedOutBranch = row.threadId === currentThreadId;
            const inContext =
              activeContextTurnIds.has(row.id) || (row.isDraft && isCheckedOutBranch);
            const isSelectedHead =
              isCheckedOutBranch &&
              (focusedTurnId ? row.id === focusedTurnId : row.isBranchHead);

            return (
              <div
                key={row.id}
                onClick={() => {
                  if (isSplitGraph) {
                    setSplitThreadId(row.threadId);
                  } else {
                    setActiveThreadId(row.threadId, row.isDraft ? null : row.id);
                  }
                  closeGraphOnMobile();
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setRowMenu({ x: e.clientX, y: e.clientY, row });
                }}
                style={{
                  top: `${idx * ROW_H}px`,
                  height: `${ROW_H}px`,
                  paddingLeft: `${svgWidth}px`,
                }}
                className={`absolute inset-x-0 pr-2.5 flex items-center justify-between gap-1.5 cursor-pointer transition-colors ${
                  isSelectedHead
                    ? 'bg-accent-tint border-r-2 border-ink'
                    : !inContext
                    ? 'bg-sage-subtle/70 hover:bg-sage-surface/70'
                    : 'hover:bg-sage-surface/60'
                }`}
              >
                <div className="min-w-0 flex-1 flex flex-col justify-center">
                  <span
                    className={`text-xs font-medium truncate ${
                      isSelectedHead
                        ? 'text-accent-ink'
                        : inContext
                        ? 'text-ink'
                        : 'text-muted'
                    }`}
                    title={row.label}
                  >
                    {row.label}
                  </span>
                  <span
                    className={`font-branch text-xs truncate ${
                      isSelectedHead ? 'text-accent-ink' : 'text-muted'
                    }`}
                  >
                    {row.branchShortName} ·{' '}
                    {row.isMergeCommit
                      ? 'MERGE'
                      : row.isCompactCommit
                      ? 'COMPACT'
                      : isSelectedHead && row.isBranchHead
                      ? 'HEAD'
                      : `#${row.turnIndex + 1}`}
                    {row.threadId === splitThreadId ? ' · split' : ''}
                  </span>
                </div>
                {row.isCompactCommit && (
                  <button
                    type="button"
                    title={row.isCompactExpanded ? 'Collapse compacted turns' : 'Expand compacted turns'}
                    aria-label={row.isCompactExpanded ? 'Collapse compacted turns' : 'Expand compacted turns'}
                    onClick={(e) => {
                      e.stopPropagation();
                      setExpandedCompactIds((prev) => ({
                        ...prev,
                        [row.id]: !prev[row.id],
                      }));
                    }}
                    className="p-1 rounded-md border border-sage-hairline bg-surface hover:bg-sage-surface text-muted hover:text-ink transition-colors shrink-0"
                  >
                    {row.isCompactExpanded ? (
                      <Minimize2 className="w-3 h-3" />
                    ) : (
                      <Maximize2 className="w-3 h-3" />
                    )}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Right-Click Context Menu on Graph Branch Chip */}
      {branchChipMenu && (
        <ContextMenu
          x={branchChipMenu.x}
          y={branchChipMenu.y}
          onClose={() => setBranchChipMenu(null)}
          items={[
            {
              id: 'rename-branch',
              label: 'Rename',
              icon: <Pencil className="w-3.5 h-3.5 text-muted" />,
              onClick: () => setRenameBranchModalThreadId(branchChipMenu.threadId),
            },
          ]}
        />
      )}

      {/* Right-Click Context Menu on Git Graph Commit */}
      {rowMenu && (
        <ContextMenu
          x={rowMenu.x}
          y={rowMenu.y}
          onClose={() => setRowMenu(null)}
          items={[
            {
              id: 'branch-here',
              label: 'Branch from here',
              disabled: rowMenu.row.isDraft,
              icon: <GitBranch className="w-4 h-4 text-leaf-green" />,
              onClick: () => {
                const source = turns.find((t) => t.id === rowMenu.row.id);
                void branchFromTurnAndAsk({
                  parentThreadId: rowMenu.row.threadId,
                  forkFromTurnId: rowMenu.row.id,
                  forkSnapshot: source?.status === 'streaming' ? source.assistantResponse : undefined,
                  prompt: '',
                  openMode: 'focus',
                });
              },
            },
            {
              id: 'split-open',
              label:
                rowMenu.row.threadId === splitThreadId ? 'Close split view' : 'Open in split view',
              disabled: rowMenu.row.threadId === currentThreadId,
              icon: <Columns2 className="w-4 h-4 text-muted" />,
              onClick: () =>
                setSplitThreadId(
                  rowMenu.row.threadId === splitThreadId ? null : rowMenu.row.threadId
                ),
            },
            ...(rowMenu.row.isMergeCommit &&
            canUndoMergeTurn(
              turns.find((t) => t.id === rowMenu.row.id),
              threads,
              turns
            )
              ? [
                  {
                    id: 'undo-merge',
                    label: 'Undo merge',
                    sublabel: 'Reset',
                    icon: <RotateCcw className="w-4 h-4 text-danger" />,
                    onClick: () => void undoMergeTurn(rowMenu.row.id),
                  },
                ]
              : []),
            {
              id: 'merge',
              label: rowMenu.row.lane === 0 && hasOtherAgentZones ? 'Squash merge to another agent' : 'Squash merge',
              disabled:
                rowMenu.row.isDraft ||
                (!hasOtherAgentZones && threads.length <= 1 && turns.filter((t) => t.threadId === rowMenu.row.threadId && t.status === 'done').length < 2) ||
                !(buildContextReport(rowMenu.row.threadId)?.effectiveTurns.length),
              icon: <GitMerge className="w-4 h-4 text-merge-mint" />,
              onClick: () =>
                setMergeModalThreadId(rowMenu.row.threadId, null, {
                  sourceTurnId: rowMenu.row.isDraft ? null : rowMenu.row.id,
                }),
            },
            {
              id: 'delete-branch',
              label: 'Delete branch',
              danger: true,
              dividerBefore: true,
              disabled: rowMenu.row.lane === 0,
              icon: <Trash2 className="w-4 h-4 text-danger" />,
              onClick: () => requestDeleteThreadSubtree(rowMenu.row.threadId),
            },
          ]}
        />
      )}
      </aside>
    </>
  );
};
