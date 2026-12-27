import React, { useMemo, useState } from 'react';
import { Columns2, GitBranch, GitMerge, PanelLeftClose, Pencil, Trash2, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import type { ThreadNode, Turn } from '../types';
import { ContextMenu } from './ContextMenu';
import { isIMEComposing } from '../utils/ime';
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
  mergeFromRowId: string | null;
  parentRowId: string | null;
  createdAt: number;
}

const ROW_H = 52;
const LANE_W = 16;
const PAD_X = 16;

interface GitBranchTreeSidebarProps {
  currentThreadId: string;
}

export const GitBranchTreeSidebar: React.FC<GitBranchTreeSidebarProps> = ({ currentThreadId }) => {
  const threads = useAppStore((s) => s.threads);
  const turns = useAppStore((s) => s.turns);
  const focusedTurnId = useAppStore((s) => s.focusedTurnId);
  const splitThreadId = useAppStore((s) => s.splitThreadId);

  const setActiveThreadId = useAppStore((s) => s.setActiveThreadId);
  const setSplitThreadId = useAppStore((s) => s.setSplitThreadId);
  const setMergeModalThreadId = useAppStore((s) => s.setMergeModalThreadId);
  const setRenameBranchModalThreadId = useAppStore((s) => s.setRenameBranchModalThreadId);
  const toggleGitGraph = useAppStore((s) => s.toggleGitGraph);
  const branchFromTurnAndAsk = useAppStore((s) => s.branchFromTurnAndAsk);
  const deleteThreadSubtree = useAppStore((s) => s.deleteThreadSubtree);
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

  const [branchModal, setBranchModal] = useState<{
    parentThreadId: string;
    forkFromTurnId: string;
    forkSnapshot?: string;
  } | null>(null);
  const [branchPrompt, setBranchPrompt] = useState('');

  const { treeThreads, branchIdentityMap } = useMemo(() => {
    const { orderedThreads, identityMap } = computeWorkspaceBranchIdentities(threads);
    return { treeThreads: orderedThreads, branchIdentityMap: identityMap };
  }, [threads]);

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
          forkParentRowId = t.forkFromTurnId;
        } else if (parentTurns.length > 0) {
          forkParentRowId = parentTurns[parentTurns.length - 1].id;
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
        tTurns.forEach((turn, idx) => {
          rawNodes.push({
            id: turn.id,
            threadId: t.id,
            threadTitle: t.title,
            branchShortName,
            lane,
            label:
              turn.kind === 'merge'
                ? `Merged: ${turn.mergedFromTitle ?? 'child branch'}`
                : turn.userPrompt,
            turnIndex: idx,
            isBranchHead: idx === tTurns.length - 1,
            isDraft: false,
            isMergeCommit: turn.kind === 'merge',
            mergeFromRowId: turn.kind === 'merge' ? turn.mergedFromTurnId ?? null : null,
            parentRowId: idx === 0 ? forkParentRowId : tTurns[idx - 1].id,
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
  }, [treeThreads, branchIdentityMap, turns]);

  const rowIndexById = useMemo(() => {
    const m = new Map<string, number>();
    rows.forEach((r, idx) => m.set(r.id, idx));
    return m;
  }, [rows]);

  const svgWidth = Math.max(44, PAD_X * 2 + (laneCount - 1) * LANE_W);
  const svgHeight = Math.max(ROW_H, rows.length * ROW_H);

  const handleQuickBranchSubmit = async (e: React.FormEvent) => {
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

  return (
    <aside className="w-64 shrink-0 h-full bg-surface border-r border-sage-hairline flex flex-col select-none">
      {/* Minimal Header & Branch Chips */}
      <div className="px-4 py-3 border-b border-sage-hairline-light flex flex-col gap-2.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-ink-secondary tracking-tight">
            Graph
          </span>
          <button
            type="button"
            onClick={() => toggleGitGraph(false)}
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
                onClick={() => setActiveThreadId(branch.id)}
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
                onClick={() => setActiveThreadId(row.threadId, row.isDraft ? null : row.id)}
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
                className={`absolute inset-x-0 pr-3 flex flex-col justify-center cursor-pointer transition-colors ${
                  isSelectedHead
                    ? 'bg-accent-tint border-r-2 border-ink'
                    : !inContext
                    ? 'bg-sage-subtle/70 hover:bg-sage-surface/70'
                    : 'hover:bg-sage-surface/60'
                }`}
              >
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
                    : isSelectedHead && row.isBranchHead
                    ? 'HEAD'
                    : `#${row.turnIndex + 1}`}
                  {row.threadId === splitThreadId ? ' · split' : ''}
                </span>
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
                const source = turns.find(t => t.id === rowMenu.row.id);
                setBranchModal({
                  forkSnapshot: source?.status === 'streaming' ? source.assistantResponse : undefined,
                  parentThreadId: rowMenu.row.threadId,
                  forkFromTurnId: rowMenu.row.id,
                });
                setBranchPrompt('');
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
            {
              id: 'merge',
              label: 'Squash merge to parent',
              disabled: rowMenu.row.lane === 0 || rowMenu.row.isDraft,
              icon: <GitMerge className="w-4 h-4 text-merge-mint" />,
              onClick: () => setMergeModalThreadId(rowMenu.row.threadId),
            },
            {
              id: 'delete-branch',
              label: 'Delete branch',
              danger: true,
              dividerBefore: true,
              disabled: rowMenu.row.lane === 0,
              icon: <Trash2 className="w-4 h-4 text-danger" />,
              onClick: () => void deleteThreadSubtree(rowMenu.row.threadId),
            },
          ]}
        />
      )}

      {/* Minimal Branch Modal */}
      {branchModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-2xs p-4">
          <form
            onSubmit={handleQuickBranchSubmit}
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
              className="w-full rounded-pill bg-sage-subtle border border-sage-hairline p-3 text-sm text-ink placeholder:text-muted-light focus:outline-none focus:border-accent-border resize-none"
              onKeyDown={(e) => {
                if (isIMEComposing(e)) return;
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleQuickBranchSubmit(e);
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
    </aside>
  );
};
