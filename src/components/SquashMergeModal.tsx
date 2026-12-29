import { isCLIProvider } from '../llm/streaming';
import { mergeInputs } from '../store/context';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, GitMerge, Loader2, RefreshCw, Send, X } from 'lucide-react';
import { getRootAncestorId, resolveThreadTarget, useAppStore } from '../store/useAppStore';
import { computeWorkspaceBranchIdentities } from '../utils/branchIdentity';

export const SquashMergeModal: React.FC = () => {
  const mergeModalThreadId = useAppStore((s) => s.mergeModalThreadId);
  const mergeModalTargetThreadId = useAppStore((s) => s.mergeModalTargetThreadId);
  const workspaces = useAppStore((s) => s.workspaces);
  const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId);
  const threads = useAppStore((s) => s.threads);
  const turns = useAppStore((s) => s.turns);
  const settings = useAppStore((s) => s.settings);

  const setMergeModalThreadId = useAppStore((s) => s.setMergeModalThreadId);
  const generateMergeSummaryDraft = useAppStore((s) => s.generateMergeSummaryDraft);
  const commitSquashMerge = useAppStore((s) => s.commitSquashMerge);

  const [selectedTargetId, setSelectedTargetId] = useState<string>('');
  const [summaryText, setSummaryText] = useState('');
  const [followUpPrompt, setFollowUpPrompt] = useState('');
  const [isCommitting, setIsCommitting] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const activeWs = useMemo(
    () => workspaces.find((w) => w.id === activeWorkspaceId),
    [workspaces, activeWorkspaceId]
  );

  const { orderedThreads, identityMap } = useMemo(
    () => computeWorkspaceBranchIdentities(threads),
    [threads]
  );

  const sourceThread = threads.find((t) => t.id === mergeModalThreadId);

  // Valid merge destinations:
  // 1) Direct parent within the same agent zone (if sourceThread is a child branch)
  // 2) Any branch in OTHER vertical agent zones (cross-server agent merge!)
  const candidateTargets = useMemo(() => {
    if (!sourceThread) return [];
    const sourceZoneRootId = getRootAncestorId(sourceThread.id, threads);
    const list = [];

    if (sourceThread.parentThreadId) {
      const parent = threads.find((t) => t.id === sourceThread.parentThreadId);
      if (parent) list.push(parent);
    }

    for (const candidate of orderedThreads) {
      if (candidate.id === sourceThread.id) continue;
      const candZoneRootId = getRootAncestorId(candidate.id, threads);
      if (candZoneRootId !== sourceZoneRootId) {
        list.push(candidate);
      }
    }
    return list;
  }, [sourceThread, threads, orderedThreads]);

  useEffect(() => {
    if (!sourceThread) return;
    if (
      mergeModalTargetThreadId &&
      candidateTargets.some((t) => t.id === mergeModalTargetThreadId)
    ) {
      setSelectedTargetId(mergeModalTargetThreadId);
    } else if (candidateTargets.length > 0) {
      setSelectedTargetId(candidateTargets[0].id);
    } else {
      setSelectedTargetId('');
    }
    setFollowUpPrompt('');
  }, [mergeModalThreadId, mergeModalTargetThreadId, candidateTargets.length]);

  const targetThread = candidateTargets.find((t) => t.id === selectedTargetId) ?? null;

  const [draftSources, setDraftSources] = useState<string[]>([]);
  const childTurns = mergeInputs(
    mergeModalThreadId ? useAppStore.getState().buildContextReport(mergeModalThreadId) : null
  );
  const stale =
    draftSources.length !== childTurns.length ||
    childTurns.some((t, i) => t.id !== draftSources[i]);
  const targetBusy = turns.some(t => t.threadId === targetThread?.id && t.status === 'streaming');
  const blocked =
    isCommitting || targetBusy || !targetThread || !summaryText.trim() || isGenerating || stale || !draftSources.length;

  const runSummaryGeneration = async (sourceId: string, useSourceAgent = false) => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    setDraftSources(childTurns.map((t) => t.id));
    setSummaryText('');
    setErrorMsg(null);
    setIsGenerating(true);

    let acc = '';
    try {
      await generateMergeSummaryDraft(sourceId, ctrl.signal, (delta) => {
        if (ctrl.signal.aborted) return;
        acc += delta;
        setSummaryText(acc);
      }, useSourceAgent);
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
    if (mergeModalThreadId && candidateTargets.length > 0) {
      void runSummaryGeneration(mergeModalThreadId);
    }
    return () => {
      abortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mergeModalThreadId]);

  if (!mergeModalThreadId || !sourceThread || candidateTargets.length === 0) return null;

  const sourceIdent = identityMap.get(sourceThread.id);
  const sourceTargetInfo = resolveThreadTarget(sourceThread, activeWs, turns, settings);
  const destTargetInfo = targetThread
    ? resolveThreadTarget(targetThread, activeWs, turns, settings)
    : null;
  const isCrossAgentMerge =
    targetThread !== null &&
    getRootAncestorId(sourceThread.id, threads) !== getRootAncestorId(targetThread.id, threads);

  const handleConfirmMerge = async (sendImmediately: boolean) => {
    if (blocked || !targetThread) return;
    setIsCommitting(true);
    setErrorMsg(null);
    try {
      await commitSquashMerge({
        childThreadId: sourceThread.id,
        targetThreadId: targetThread.id,
        summaryText,
        draftSources,
        ...(sendImmediately && isCrossAgentMerge ? { followUpPrompt } : {}),
        navigateToParent: true,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setIsCommitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 backdrop-blur-2xs p-4">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          // Sending work across agents requires the explicit send action.
        }}
        className="w-full max-w-lg rounded-2xl bg-surface border border-sage-hairline shadow-2xl overflow-hidden flex flex-col"
      >
        <div className="px-5 py-4 border-b border-sage-hairline bg-sage-subtle flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-pill bg-sage-surface border border-sage-hairline flex items-center justify-center text-ink">
              <GitMerge className="w-4 h-4 text-merge-mint" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-ink">
                {isCrossAgentMerge ? 'Cross-Agent Squash Merge' : 'Squash Merge'}
              </h3>
              <p className="text-[11px] text-muted">
                {isCrossAgentMerge
                  ? `Pass summarized conclusions from ${sourceTargetInfo.agentLabel} to ${destTargetInfo?.agentLabel}`
                  : `Summarize key conclusions from ${childTurns.length} turn(s) into parent branch`}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isCommitting}
            onClick={() => setMergeModalThreadId(null)}
            aria-label="Close"
            className="p-1.5 rounded-pill text-muted hover:text-ink hover:bg-sage-surface"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 bg-surface max-h-[75vh] overflow-y-auto">
          {/* Source -> Target Selector */}
          <div className="flex flex-wrap items-center gap-2 text-xs bg-sage-subtle border border-sage-hairline rounded-xl px-3.5 py-2.5">
            <div className="flex items-center gap-1.5 min-w-0">
              <span
                style={{ backgroundColor: sourceIdent?.color }}
                className="w-2 h-2 rounded-full shrink-0"
              />
              <span className="font-branch text-ink font-medium">
                {sourceIdent?.name ?? 'branch'}
              </span>
              <span className="text-[11px] text-muted truncate">
                ({sourceTargetInfo.agentLabel})
              </span>
            </div>

            <ArrowRight className="w-3.5 h-3.5 text-muted shrink-0" />

            {candidateTargets.length === 1 && targetThread ? (
              <div className="flex items-center gap-1.5 min-w-0">
                <span
                  style={{ backgroundColor: identityMap.get(targetThread.id)?.color }}
                  className="w-2 h-2 rounded-full shrink-0"
                />
                <span className="font-branch text-ink font-semibold">
                  {identityMap.get(targetThread.id)?.name ?? 'main'}
                </span>
                <span className="text-[11px] text-muted truncate">
                  ({destTargetInfo?.agentLabel})
                </span>
              </div>
            ) : (
              <select
                value={selectedTargetId}
                disabled={isCommitting}
                onChange={(e) => {
                  setSelectedTargetId(e.target.value);
                  setFollowUpPrompt('');
                }}
                className="flex-1 min-w-[180px] rounded-pill bg-surface border border-sage-hairline px-2.5 py-1 text-xs text-ink focus:outline-none focus:border-ink"
              >
                {candidateTargets.map((cand) => {
                  const candIdent = identityMap.get(cand.id);
                  const candTarget = resolveThreadTarget(cand, activeWs, turns, settings);
                  return (
                    <option key={cand.id} value={cand.id}>
                      {candIdent?.name ?? 'main'} — {candTarget.agentLabel}
                    </option>
                  );
                })}
              </select>
            )}
          </div>

          {isCrossAgentMerge && destTargetInfo && (
            <p className="text-[11px] break-all text-ink-secondary">
              Destination · {destTargetInfo.agentLabel} · {destTargetInfo.workingDir || '~'}
            </p>
          )}
          {isCLIProvider(sourceTargetInfo.provider) && (
            <p className="text-[11px] text-muted">
              Review the draft before merging. The initial extract uses up to four recent replies. Running the source agent uses its configured tool permissions.
            </p>
          )}
          {(errorMsg || stale || targetBusy) && (
            <div className="p-3 rounded-xl bg-danger-surface border border-danger/20 text-xs text-danger">
              {errorMsg || (targetBusy ? 'Wait for the destination to finish.' : 'Context changed. Please regenerate the summary.')}
            </div>
          )}

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-semibold text-ink">
                Summary to merge (editable)
              </label>

              <button
                type="button"
                disabled={isGenerating || isCommitting}
                onClick={() => void runSummaryGeneration(sourceThread.id, true)}
                className="flex items-center gap-1 text-[11px] font-medium text-muted hover:text-ink disabled:opacity-40"
              >
                <RefreshCw className={`w-3 h-3 ${isGenerating ? 'animate-spin' : ''}`} />
                <span>{isCLIProvider(sourceTargetInfo.provider) ? 'Summarize with source agent' : 'Regenerate'}</span>
              </button>
            </div>

            <div className="relative">
              <textarea
                rows={5}
                readOnly={isGenerating || isCommitting}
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

          {isCrossAgentMerge && (
            <div>
              <label className="block text-xs font-semibold text-ink mb-1.5">
                Instruction for {destTargetInfo?.agentLabel} (optional)
              </label>
              <input
                type="text"
                value={followUpPrompt}
                onChange={(e) => setFollowUpPrompt(e.target.value)}
                placeholder="e.g. Apply these server findings to our local implementation"
                className="w-full rounded-pill bg-sage-subtle border border-sage-hairline px-3.5 py-2 text-xs text-ink focus:outline-none focus:border-ink"
              />
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-sage-hairline bg-sage-subtle flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={isCommitting}
            onClick={() => setMergeModalThreadId(null)}
            className="px-3.5 py-1.5 rounded-pill text-xs font-medium text-muted hover:text-ink"
          >
            Cancel
          </button>

          {isCrossAgentMerge && (
            <button
              type="button"
              disabled={blocked}
              onClick={() => void handleConfirmMerge(false)}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-pill border border-sage-hairline bg-surface hover:bg-sage-surface disabled:opacity-30 text-xs font-semibold text-ink transition-colors"
            >
              <GitMerge className="w-3.5 h-3.5 text-merge-mint" />
              <span>Merge Only</span>
            </button>
          )}

          <button
            type="button"
            disabled={blocked}
            onClick={() => void handleConfirmMerge(isCrossAgentMerge)}
            className="flex items-center gap-1.5 px-4 py-1.5 rounded-pill bg-accent hover:bg-accent-hover disabled:opacity-30 text-xs font-semibold text-on-accent transition-colors"
          >
            {isCrossAgentMerge ? (
              <>
                <Send className="w-3.5 h-3.5" />
                <span>Merge & Send to Agent</span>
              </>
            ) : (
              <>
                <GitMerge className="w-3.5 h-3.5" />
                <span>Merge</span>
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
};
