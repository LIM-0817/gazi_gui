import { mergeInputs } from '../store/context';
import React, { useEffect, useRef, useState } from 'react';
import { GitMerge, Loader2, RefreshCw, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';

export const SquashMergeModal: React.FC = () => {
  const mergeModalThreadId = useAppStore((s) => s.mergeModalThreadId);
  const threads = useAppStore((s) => s.threads);
  const turns = useAppStore((s) => s.turns);
  const setMergeModalThreadId = useAppStore((s) => s.setMergeModalThreadId);
  const generateMergeSummaryDraft = useAppStore((s) => s.generateMergeSummaryDraft);
  const commitSquashMerge = useAppStore((s) => s.commitSquashMerge);

  void turns;

  const [summaryText, setSummaryText] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const childThread = threads.find((t) => t.id === mergeModalThreadId);
  const parentThread = childThread?.parentThreadId
    ? threads.find((t) => t.id === childThread.parentThreadId)
    : null;
  const [draftSources, setDraftSources] = useState<string[]>([]);
  const childTurns = mergeInputs(
    mergeModalThreadId ? useAppStore.getState().buildContextReport(mergeModalThreadId) : null
  );
  const stale =
    draftSources.length !== childTurns.length ||
    childTurns.some((t, i) => t.id !== draftSources[i]);
  const blocked = !summaryText.trim() || isGenerating || stale || !draftSources.length;

  const runSummaryGeneration = async (targetId: string) => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    setDraftSources(childTurns.map((t) => t.id));
    setSummaryText('');
    setErrorMsg(null);
    setIsGenerating(true);

    let acc = '';
    try {
      await generateMergeSummaryDraft(targetId, ctrl.signal, (delta) => {
        if (ctrl.signal.aborted) return;
        acc += delta;
        setSummaryText(acc);
      });
    } catch (err) {
      if (!ctrl.signal.aborted) {
        setSummaryText('');
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (!ctrl.signal.aborted) {
        setIsGenerating(false);
      }
    }
  };

  useEffect(() => {
    if (mergeModalThreadId) {
      void runSummaryGeneration(mergeModalThreadId);
    }
    return () => {
      abortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mergeModalThreadId]);

  if (!mergeModalThreadId || !childThread || !parentThread) return null;

  const handleConfirmMerge = async (e: React.FormEvent) => {
    e.preventDefault();
    if (blocked) return;
    await commitSquashMerge({
      childThreadId: childThread.id,
      summaryText,
      draftSources,
      navigateToParent: true,
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 backdrop-blur-2xs p-4">
      <form
        onSubmit={handleConfirmMerge}
        className="w-full max-w-lg rounded-2xl bg-surface border border-sage-hairline shadow-2xl overflow-hidden flex flex-col"
      >
        <div className="px-5 py-4 border-b border-sage-hairline bg-sage-subtle flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-pill bg-sage-surface border border-sage-hairline flex items-center justify-center text-ink">
              <GitMerge className="w-4 h-4 text-merge-mint" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-ink">Squash Merge to Parent</h3>
              <p className="text-[11px] text-muted">
                Summarize key conclusions from {childTurns.length} turn(s) into the parent branch
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setMergeModalThreadId(null)}
            aria-label="Close"
            className="p-1.5 rounded-pill text-muted hover:text-ink hover:bg-sage-surface"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 bg-surface">
          <div className="flex items-center gap-2 text-xs bg-sage-subtle border border-sage-hairline rounded-xl px-3.5 py-2.5">
            <span className="font-medium text-ink-secondary truncate max-w-[180px]">
              {childThread.title}
            </span>
            <span className="text-muted shrink-0">→</span>
            <span className="font-semibold text-ink truncate max-w-[180px]">
              {parentThread.title}
            </span>
          </div>

          {(errorMsg || stale) && (
            <div className="p-3 rounded-xl bg-danger-surface border border-danger/20 text-xs text-danger">
              {errorMsg || 'Context changed. Please regenerate the summary.'}
            </div>
          )}

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-semibold text-ink">
                Summary to merge (editable)
              </label>

              <button
                type="button"
                disabled={isGenerating}
                onClick={() => void runSummaryGeneration(childThread.id)}
                className="flex items-center gap-1 text-[11px] font-medium text-muted hover:text-ink disabled:opacity-40"
              >
                <RefreshCw className={`w-3 h-3 ${isGenerating ? 'animate-spin' : ''}`} />
                <span>Regenerate</span>
              </button>
            </div>

            <div className="relative">
              <textarea
                rows={6}
                value={summaryText}
                onChange={(e) => setSummaryText(e.target.value)}
                placeholder="Generating key summary"
                className="w-full rounded-xl bg-sage-subtle border border-sage-hairline p-3 text-xs text-ink leading-relaxed focus:outline-none focus:border-ink resize-y"
              />
              {isGenerating && (
                <div className="absolute bottom-2.5 right-3 flex items-center gap-1.5 px-2.5 py-1 rounded-pill bg-surface border border-sage-hairline text-[11px] font-medium text-ink">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>Summarizing</span>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-sage-hairline bg-sage-subtle flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => setMergeModalThreadId(null)}
            className="px-3.5 py-1.5 rounded-pill text-xs font-medium text-muted hover:text-ink"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={blocked}
            className="flex items-center gap-1.5 px-4 py-1.5 rounded-pill bg-accent hover:bg-accent-hover disabled:opacity-30 text-xs font-semibold text-on-accent transition-colors"
          >
            <GitMerge className="w-3.5 h-3.5" />
            <span>Merge</span>
          </button>
        </div>
      </form>
    </div>
  );
};
