import React from 'react';
import { Ban, CheckCircle2, EyeOff, ShieldCheck, Volume2, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';

export const ContextInspectorDrawer: React.FC = () => {
  const isOpen = useAppStore((s) => s.isContextInspectorOpen);
  const activeThreadId = useAppStore(
    (s) => (s.inspectSplit && s.viewMode === 'focus' && s.splitThreadId) || s.activeThreadId
  );
  useAppStore((s) => s.threads);
  useAppStore((s) => s.turns);
  const setContextInspectorOpen = useAppStore((s) => s.setContextInspectorOpen);
  const buildContextReport = useAppStore((s) => s.buildContextReport);
  const toggleTurnContextMute = useAppStore((s) => s.toggleTurnContextMute);

  if (!isOpen || !activeThreadId) return null;

  const report = buildContextReport(activeThreadId);
  if (!report) return null;

  const blockedTurns = report.inheritedSegments.flatMap((seg) =>
    seg.excludedAfterForkTurns.map((t) => ({ turn: t, threadTitle: seg.thread.title }))
  );

  return (
    <div className="w-88 border-l border-sage-hairline bg-sage-subtle flex flex-col h-full z-30 shrink-0">
      <div className="px-4 py-3 border-b border-sage-hairline bg-surface flex items-center justify-between">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-ink" />
          <h3 className="text-xs font-semibold text-ink">Context Inspector</h3>
        </div>
        <button
          onClick={() => setContextInspectorOpen(false)}
          aria-label="Close"
          className="p-1 rounded-pill text-muted hover:text-ink hover:bg-sage-surface"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="p-4 overflow-y-auto flex-1 space-y-5 text-xs">
        <div className="p-3 rounded-xl bg-surface border border-sage-hairline space-y-1">
          <div className="text-[11px] text-muted">Current Branch</div>
          <div className="font-semibold text-ink truncate">{report.targetThread.title}</div>
          <div className="text-[11px] text-ink-secondary pt-0.5">
            {report.totalIncludedTurns} included · {report.totalBlockedAfterForkTurns} isolated
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center gap-1.5 font-semibold text-ink">
            <CheckCircle2 className="w-3.5 h-3.5 text-ink" />
            <span>Included Context Order</span>
          </div>

          {report.effectiveTurns.length === 0 ? (
            <div className="p-3 rounded-xl bg-surface border border-sage-hairline text-muted">
              Clean context (no prior turns)
            </div>
          ) : (
            <div className="space-y-2">
              {report.effectiveTurns.map((item, idx) => (
                <div
                  key={item.turn.id}
                  className="p-2.5 rounded-xl bg-surface border border-sage-hairline space-y-1"
                >
                  <div className="flex items-center justify-between text-[10px] text-muted">
                    <span>
                      #{idx + 1} ·{' '}
                      {item.isInherited ? `Inherited (${item.threadTitle})` : 'Current'}
                    </span>
                    <button
                      onClick={() => void toggleTurnContextMute(item.turn.id)}
                      className="text-muted hover:text-danger flex items-center gap-1"
                    >
                      <Volume2 className="w-3 h-3" />
                      <span>Exclude</span>
                    </button>
                  </div>
                  <div className="text-ink font-medium line-clamp-2">
                    Q: {item.turn.userPrompt}
                    {item.isInherited &&
                      item.turn.userPrompt === '[Selected snippet]' &&
                      ' ' + item.turn.assistantResponse}
                  </div>
                  {item.turn.attachments?.map(file => (
                    <div key={file.id} className="truncate text-[11px] text-muted">
                      Attached {file.kind} · {file.name}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>

        {blockedTurns.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center gap-1.5 font-semibold text-ink-secondary">
              <Ban className="w-3.5 h-3.5 text-muted" />
              <span>Isolated Post-Fork Turns ({blockedTurns.length})</span>
            </div>
            <div className="space-y-1.5">
              {blockedTurns.map(({ turn, threadTitle }) => (
                <div
                  key={turn.id}
                  className="p-2.5 rounded-xl bg-sage-surface/70 border border-sage-hairline space-y-0.5"
                >
                  <div className="text-[10px] text-muted">{threadTitle}</div>
                  <div className="text-muted line-through line-clamp-2">
                    Q: {turn.userPrompt}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {report.totalMutedTurns > 0 && (
          <div className="p-3 rounded-xl bg-danger-surface border border-danger/20 flex items-center gap-2 text-danger">
            <EyeOff className="w-4 h-4 shrink-0" />
            <span>{report.totalMutedTurns} manually excluded turn(s)</span>
          </div>
        )}
      </div>
    </div>
  );
};
