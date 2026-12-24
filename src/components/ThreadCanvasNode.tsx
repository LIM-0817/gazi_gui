import React, { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { Loader2 } from 'lucide-react';
import type { ThreadNode, Turn } from '../types';

export interface ThreadNodeData extends Record<string, unknown> {
  thread: ThreadNode;
  turns: Turn[];
  branchLabel: string;
  isMergedToParent: boolean;
  isActive: boolean;
  isInLineage: boolean;
  isDimmed: boolean;
  onEnterFocus: (threadId: string) => void;
  onContextMenuOpen: (
    e: React.MouseEvent,
    threadId: string,
    targetTurnId: string | null
  ) => void;
  onHover: (threadId: string | null) => void;
}

export const ThreadCanvasNode: React.FC<NodeProps> = memo(({ data }) => {
  const d = data as ThreadNodeData;
  const {
    thread,
    turns,
    branchLabel,
    isMergedToParent,
    isActive,
    isInLineage,
    isDimmed,
    onEnterFocus,
    onContextMenuOpen,
    onHover,
  } = d;

  const isStreaming = turns.some((t) => t.status === 'streaming');
  const lastTurn = turns[turns.length - 1] ?? null;

  return (
    <article
      onMouseEnter={() => onHover(thread.id)}
      onMouseLeave={() => onHover(null)}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onEnterFocus(thread.id);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onContextMenuOpen(e, thread.id, lastTurn?.id ?? null);
      }}
      className={`w-[356px] rounded-card bg-surface border transition-all duration-150 select-none ${
        isInLineage
          ? 'border-accent-border ring-2 ring-accent/45 shadow-sm'
          : isActive
          ? 'border-accent-border ring-1 ring-accent/30 shadow-xs'
          : 'border-sage-hairline hover:border-accent-border/75 shadow-2xs'
      } ${isDimmed ? 'opacity-40' : 'opacity-100'}`}
    >
      {/* Top Handle: Incoming fork from parent above */}
      <Handle
        type="target"
        id="fork-in"
        position={Position.Top}
        className={`!w-2 !h-2 !border-2 !border-white ${
          thread.parentThreadId ? '!bg-leaf-green' : '!bg-transparent !border-transparent !opacity-0'
        }`}
      />

      {/* Side Handles for optional Squash-Merge return curve */}
      <Handle
        type="target"
        id="merge-in"
        position={Position.Right}
        style={{ top: '45%' }}
        className="!w-1.5 !h-1.5 !bg-transparent !border-transparent !opacity-0"
      />
      <Handle
        type="source"
        id="merge-out"
        position={Position.Right}
        style={{ top: '55%' }}
        className="!w-1.5 !h-1.5 !bg-transparent !border-transparent !opacity-0"
      />

      {/* Quiet Header */}
      <div className="px-4 py-3 border-b border-sage-hairline-light">
        <div className="flex items-center justify-between gap-2 mb-0.5">
          <span
            className={`font-mono text-[11px] font-medium ${
              thread.parentThreadId === null ? 'text-muted' : 'text-accent-ink'
            }`}
          >
            {branchLabel}
            {isMergedToParent ? ' · merged' : ''}
          </span>
          {isStreaming && <Loader2 className="w-3 h-3 animate-spin text-leaf-green" />}
        </div>

        <h2 className="text-[13px] font-semibold text-ink leading-snug truncate" title={thread.title}>
          {thread.title}
        </h2>
      </div>

      {/* Turn Previews: Questions ONLY (no answers) */}
      <div className="p-3.5 flex flex-col gap-2">
        {turns.length === 0 ? (
          <p className="text-xs text-muted-light py-1.5">
            더블클릭하거나 우클릭해 대화를 시작하세요
          </p>
        ) : (
          <>
            {turns.map((t, idx) => (
              <div
                key={t.id}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onContextMenuOpen(e, thread.id, t.id);
                }}
                className={`px-3 py-2 rounded-pill border transition-colors ${
                  t.kind === 'merge'
                    ? 'bg-merge-surface/50 border-merge-mint/25'
                    : 'bg-sage-subtle border-sage-hairline-light hover:border-sage-hairline'
                }`}
              >
                <p className="text-xs text-ink font-medium truncate" title={t.userPrompt}>
                  {t.kind === 'merge' ? (
                    <span className="font-mono text-[11px] text-merge-mint font-semibold mr-1.5">
                      merge
                    </span>
                  ) : (
                    <span className="font-mono text-[11px] text-accent-ink font-semibold mr-1.5">
                      Q{idx + 1}
                    </span>
                  )}
                  {t.kind === 'merge' ? t.mergedFromTitle : t.userPrompt}
                </p>
              </div>
            ))}
          </>
        )}
      </div>

      {/* Bottom Handle: Outgoing fork downward to children */}
      <Handle
        type="source"
        id="fork-out"
        position={Position.Bottom}
        className="!w-2 !h-2 !bg-leaf-green !border-2 !border-white"
      />
    </article>
  );
});
ThreadCanvasNode.displayName = 'ThreadCanvasNode';
