import React, { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { Laptop, Loader2, Maximize2, Minimize2, Plus, RotateCcw, Server } from 'lucide-react';
import type { LLMProvider } from '../types';
import { ModelBrandIcon } from './ModelBrandIcon';

export interface AgentZoneHeaderNodeData extends Record<string, unknown> {
  rootThreadId: string;
  agentName: string;
  sshHost: string | null;
  modelId: string;
  workspaceBadge?: string;
  provider: LLMProvider;
  zoneWidth: number;
  isActiveZone: boolean;
  isMergeDropTarget?: boolean;
  onSelectZone: (rootThreadId: string) => void;
  onEnterZoneFocus: (rootThreadId: string) => void;
  onContextMenuOpen?: (e: React.MouseEvent, rootThreadId: string) => void;
}

export const AgentZoneHeaderNode: React.FC<NodeProps> = memo(({ data }) => {
  const d = data as AgentZoneHeaderNodeData;
  return (
    <div
      data-merge-drop-node="zone"
      data-root-thread-id={d.rootThreadId}
      onClick={(e) => {
        e.stopPropagation();
        d.onSelectZone(d.rootThreadId);
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        d.onEnterZoneFocus(d.rootThreadId);
      }}
      onContextMenu={(e) => {
        if (!d.onContextMenuOpen) return;
        e.preventDefault();
        e.stopPropagation();
        d.onContextMenuOpen(e, d.rootThreadId);
      }}
      style={{ width: d.zoneWidth }}
      className={`nodrag px-3.5 py-2 rounded-xl border select-none cursor-pointer transition-all flex items-center justify-between gap-2 ${
        d.isMergeDropTarget
          ? 'bg-merge-surface border-[#9b7bf7] ring-2 ring-[#9b7bf7]/35 shadow-md'
          : d.isActiveZone
          ? 'bg-surface border-ink shadow-xs'
          : 'bg-sage-subtle/90 border-sage-hairline hover:border-muted'
      }`}
    >
      <div className="flex items-center gap-2 min-w-0">
        <ModelBrandIcon
          provider={d.provider}
          modelId={d.modelId}
          className="w-4 h-4 shrink-0"
        />
        <span className="text-xs font-semibold text-ink truncate">{d.agentName}</span>
        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-sage-surface border border-sage-hairline text-[10.5px] font-medium text-ink-secondary shrink-0">
          {d.sshHost ? <Server className="w-2.5 h-2.5" /> : <Laptop className="w-2.5 h-2.5" />}
          <span>{d.sshHost || 'This computer'}</span>
        </span>
      </div>

      {d.workspaceBadge && (
        <span className="text-[10.5px] font-mono text-muted shrink-0 max-w-[110px] truncate">
          @ {d.workspaceBadge}
        </span>
      )}
    </div>
  );
});
AgentZoneHeaderNode.displayName = 'AgentZoneHeaderNode';

export interface AgentZoneDividerNodeData extends Record<string, unknown> {
  height: number;
}

export const AgentZoneDividerNode: React.FC<NodeProps> = memo(({ data }) => {
  const d = data as AgentZoneDividerNodeData;
  return (
    <div
      style={{ height: d.height }}
      aria-hidden="true"
      className="nodrag pointer-events-none w-[2px] border-l-[1.5px] border-dashed border-sage-hairline"
    />
  );
});
AgentZoneDividerNode.displayName = 'AgentZoneDividerNode';

export interface FoldedBranchBadgeInfo {
  threadId: string;
  branchName: string;
  threadTitle: string;
  color: string;
  turnCount: number;
  isMerged: boolean;
}

export interface CommitQuestionNodeData extends Record<string, unknown> {
  rowId: string;
  turnId: string | null;
  threadId: string;
  branchName: string;            // "main", "branch-1", ...
  canCollapseBranch: boolean;    // non-root 브랜치 여부
  isBranchStart: boolean;        // 해당 브랜치의 첫 커밋(상단에 인라인 브랜치 태그 표시)
  isMergedBranch: boolean;
  questionIndexLabel: string;    // "Q1", "Q2", "merge", "compact"
  questionText: string;
  laneColor: string;
  isMergeCommit: boolean;
  isCompactCommit?: boolean;
  isCompactExpanded?: boolean;
  mergedFoldedSource?: FoldedBranchBadgeInfo | null;
  foldedBranches: FoldedBranchBadgeInfo[];
  isDraft: boolean;
  isStreaming: boolean;
  isMuted: boolean;
  isHead: boolean;
  isSelected: boolean;
  isHoveredBranch: boolean;
  isInLineage: boolean;
  isDimmed: boolean;
  isMergeDragSource?: boolean;
  isMergeDropTarget?: boolean;
  canUndoMerge?: boolean;
  onSelect: (threadId: string, turnId: string | null) => void;
  onEnterFocus: (threadId: string, turnId: string | null) => void;
  onToggleCollapse: (threadId: string) => void;
  onToggleCompactExpand?: (turnId: string) => void;
  onUndoMerge?: (turnId: string) => void;
  onMergeDragStart?: (
    e: React.MouseEvent,
    threadId: string,
    turnId: string | null,
    rowId: string
  ) => void;
  onContextMenuOpen: (e: React.MouseEvent, threadId: string, turnId: string | null) => void;
  onBranchContextMenuOpen: (e: React.MouseEvent, threadId: string) => void;
  onHoverEnter: (threadId: string) => void;
  onHoverLeave: (threadId: string) => void;
}

/**
 * 312 x 64 고정 크기 커밋 노드:
 * - 커밋 점(●) 중심: (x=16, y=38)
 * - 각 브랜치의 시작 커밋(isBranchStart) 상단 보더에 인라인 브랜치 태그([● branch-k])를 표시하여,
 *   하나의 세로 열(Column)을 위·아래로 여러 브랜치가 재활용(Lane Recycling)해도 명확히 구분됩니다.
 * - 접힌 하위 브랜치(foldedBranches)는 우측 하단에 컴팩트 알약 배지([● + branch-1 (2)])로 표시되어 가로 폭을 전혀 늘리지 않습니다.
 */
export const CommitQuestionNode: React.FC<NodeProps> = memo(({ data }) => {
  const d = data as CommitQuestionNodeData;

  return (
    <div
      data-merge-drop-node="commit"
      data-merge-row-id={d.rowId}
      data-thread-id={d.threadId}
      data-turn-id={d.turnId ?? ''}
      onMouseEnter={() => d.onHoverEnter(d.threadId)}
      onMouseLeave={() => d.onHoverLeave(d.threadId)}
      onMouseDown={(e) => {
        if (e.button !== 0 || d.isDraft || d.isStreaming || d.isMuted) return;
        if ((e.target as HTMLElement | null)?.closest('button')) return;
        d.onMergeDragStart?.(e, d.threadId, d.turnId, d.rowId);
      }}
      onClick={(e) => {
        e.stopPropagation();
        if (e.detail >= 2) {
          d.onEnterFocus(d.threadId, d.turnId);
          return;
        }
        d.onSelect(d.threadId, d.turnId);
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        d.onEnterFocus(d.threadId, d.turnId);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        d.onContextMenuOpen(e, d.threadId, d.turnId);
      }}
      data-compact-node={d.isCompactCommit ? 'true' : undefined}
      className={`nodrag nopan group relative w-[312px] h-[72px] pt-[20px] flex items-center select-none cursor-pointer transition-opacity duration-150 ${
        d.isDimmed && !d.isMergeDropTarget && !d.isMergeDragSource
          ? 'opacity-30'
          : d.isMuted
          ? 'opacity-45'
          : 'opacity-100'
      }`}
    >
      {/* Commit Dot Exact Handles at (16, 46) */}
      <Handle
        type="target"
        id="rail-in"
        position={Position.Top}
        style={{ left: 16, top: 46, transform: 'translate(-50%, -50%)' }}
        className="!w-1 !h-1 !bg-transparent !border-0 !opacity-0 !min-w-0 !min-h-0"
      />
      <Handle
        type="source"
        id="rail-out"
        position={Position.Bottom}
        style={{ left: 16, top: 46, transform: 'translate(-50%, -50%)' }}
        className="!w-1 !h-1 !bg-transparent !border-0 !opacity-0 !min-w-0 !min-h-0"
      />

      {/* Pastel Git Commit Dot centered at (16, 26 inside 52px row -> overall y=38) */}
      <svg
        data-merge-dot="true"
        width="32"
        height="52"
        className="shrink-0 pointer-events-none z-10"
        aria-hidden="true"
      >
        {d.isMergeCommit ? (
          <>
            <circle
              cx="16"
              cy="26"
              r="7"
              fill="var(--color-merge-surface)"
              stroke="#9b7bf7"
              strokeWidth="2.4"
            />
            <circle cx="16" cy="26" r="3" fill="#9b7bf7" />
          </>
        ) : d.isCompactCommit ? (
          <>
            <circle
              cx="16"
              cy="26"
              r="7.2"
              fill="var(--color-surface)"
              stroke="#38b865"
              strokeWidth="2.2"
            />
            <circle cx="16" cy="26" r="3.2" fill="#38b865" />
          </>
        ) : (
          <>
            {(d.isSelected || d.isHead || d.isHoveredBranch) && (
              <circle
                cx="16"
                cy="26"
                r="8"
                fill="var(--color-surface)"
                stroke={d.laneColor}
                strokeWidth="2.2"
              />
            )}
            <circle
              cx="16"
              cy="26"
              r={d.isSelected || d.isHead || d.isHoveredBranch ? '4.1' : '5'}
              fill={d.isInLineage && !d.isDraft ? d.laneColor : 'var(--color-surface)'}
              stroke={d.laneColor}
              strokeWidth="2.3"
              strokeDasharray={d.isDraft ? '2 2' : undefined}
            />
          </>
        )}
      </svg>

      {/* Monochrome Question Pill */}
      <div
        title={d.questionText}
        className={`relative flex-1 min-w-0 h-[52px] px-3.5 py-2 rounded-card border flex items-center justify-between gap-2 transition-all duration-150 ${
          d.isMergeDropTarget
            ? 'bg-merge-surface border-[#9b7bf7] ring-2 ring-[#9b7bf7]/35 shadow-md'
            : d.isMergeDragSource
            ? 'bg-surface border-[#9b7bf7] ring-2 ring-[#9b7bf7]/25 shadow-sm'
            : d.isHoveredBranch
            ? 'bg-surface border-ink ring-2 ring-ink/15 shadow-sm'
            : d.isSelected
            ? 'bg-surface border-ink ring-2 ring-ink/12 shadow-xs'
            : d.isInLineage
            ? 'bg-surface border-ink-secondary shadow-2xs'
            : 'bg-surface border-sage-hairline hover:border-muted'
        }`}
      >
        {/* Inline Branch Name Tag on the First Commit of Each Branch */}
        {d.isBranchStart && (
          <div
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              d.onBranchContextMenuOpen(e, d.threadId);
            }}
            className="absolute -top-[19px] left-2.5 z-20 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-surface border border-sage-hairline shadow-2xs cursor-context-menu"
          >
            <span
              style={{ backgroundColor: d.laneColor }}
              className="w-1.5 h-1.5 rounded-full shrink-0"
            />
            <span className="font-branch text-[12px] font-normal text-ink">
              {d.branchName}
            </span>
            {d.isMergedBranch && (
              <span className="font-branch text-[11px] text-muted">merged</span>
            )}
            {d.canCollapseBranch && (
              <button
                type="button"
                title="Collapse branch"
                onClick={(e) => {
                  e.stopPropagation();
                  d.onToggleCollapse(d.threadId);
                }}
                className="ml-0.5 p-0.5 rounded-full text-muted hover:text-ink hover:bg-sage-surface transition-colors"
              >
                <Minimize2 className="w-2.5 h-2.5" />
              </button>
            )}
          </div>
        )}

        <p className="text-xs text-ink font-medium leading-snug line-clamp-2 break-words">
          <span className="font-mono text-[11px] font-semibold mr-1.5 text-muted">
            {d.questionIndexLabel}
          </span>
          <span className={d.isDraft ? 'text-muted-light font-normal' : ''}>
            {d.questionText}
          </span>
        </p>

        {/* On an undoable Merge Commit (no chat sent after it yet), offer one-click Undo */}
        {d.isMergeCommit && d.canUndoMerge && d.turnId && d.onUndoMerge && (
          <button
            type="button"
            title="Undo merge (no chat sent yet)"
            aria-label="Undo merge"
            onClick={(e) => {
              e.stopPropagation();
              d.onUndoMerge?.(d.turnId!);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
            className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-sage-hairline bg-sage-subtle hover:bg-danger-surface hover:border-danger/35 hover:text-danger text-[11px] font-medium text-muted transition-colors cursor-pointer"
          >
            <RotateCcw className="w-2.5 h-2.5" />
            <span>Undo</span>
          </button>
        )}

        {/* On a Merge Commit whose source branch is folded, offer a tiny pill to unfold it */}
        {d.isMergeCommit && d.mergedFoldedSource && (
          <button
            type="button"
            title={`Expand ${d.mergedFoldedSource.branchName}`}
            onClick={(e) => {
              e.stopPropagation();
              d.onToggleCollapse(d.mergedFoldedSource!.threadId);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              d.onBranchContextMenuOpen(e, d.mergedFoldedSource!.threadId);
            }}
            className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-sage-surface hover:bg-accent-tint-strong border border-sage-hairline font-branch text-[12px] text-ink-secondary transition-colors"
          >
            <span
              style={{ backgroundColor: d.mergedFoldedSource.color }}
              className="w-1.5 h-1.5 rounded-full"
            />
            <span>{d.mergedFoldedSource.branchName}</span>
          </button>
        )}

        {d.isCompactCommit && d.turnId && d.onToggleCompactExpand && (
          <button
            type="button"
            title={d.isCompactExpanded ? 'Close compacted turns' : 'Inspect compacted turns'}
            aria-label={d.isCompactExpanded ? 'Close compacted turns' : 'Inspect compacted turns'}
            onClick={(e) => {
              e.stopPropagation();
              d.onToggleCompactExpand?.(d.turnId!);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
            className={`shrink-0 p-1 rounded-md border transition-colors ${
              d.isCompactExpanded
                ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                : 'border-sage-hairline bg-sage-subtle hover:bg-sage-surface text-muted hover:text-ink'
            }`}
          >
            {d.isCompactExpanded ? (
              <Minimize2 className="w-3 h-3" />
            ) : (
              <Maximize2 className="w-3 h-3" />
            )}
          </button>
        )}

        {d.isStreaming && (
          <Loader2 className="w-3.5 h-3.5 animate-spin text-ink shrink-0" />
        )}

        {/* Folded Child Branch Badges (takes ZERO extra horizontal lanes!) */}
        {d.foldedBranches.length > 0 && (
          <div className="absolute -bottom-3 right-2.5 z-20 flex items-center gap-1">
            {d.foldedBranches.map((fb) => (
              <button
                key={fb.threadId}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  d.onToggleCollapse(fb.threadId);
                }}
                onDoubleClick={(e) => e.stopPropagation()}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  d.onBranchContextMenuOpen(e, fb.threadId);
                }}
                title={`Expand ${fb.branchName} (${fb.threadTitle})`}
                className="inline-flex items-center gap-1 h-5 px-2 rounded-full bg-surface hover:bg-sage-surface border border-sage-hairline hover:border-muted shadow-2xs font-branch text-[12px] text-ink-secondary hover:text-ink transition-all"
              >
                <Plus className="w-2.5 h-2.5 text-muted" />
                <span
                  style={{ backgroundColor: fb.color }}
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                />
                <span>{fb.branchName}</span>
                <span className="text-muted-light">({fb.turnCount})</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
});
CommitQuestionNode.displayName = 'CommitQuestionNode';
