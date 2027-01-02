import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AgentMarkdown } from './AgentMarkdown';
import type { WorkspaceImageContext } from './WorkspaceImagePreview';
import { AgentOptionPicker } from './AgentOptionPicker';
import { IdeDiffView } from './IdeDiffView';
import { resolveTurnOptionDisplay } from '../utils/agentOptions';
import { formatThoughtDurationLabel, resolveTurnThinking } from '../utils/thinking';
import {
  AlertCircle,
  ArrowDown,
  ArrowRight,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Columns2,
  Copy,
  Eye,
  EyeOff,
  FileCode2,
  FileText,
  Folder,
  GitBranch,
  GitMerge,
  Loader2,
  LogIn,
  Maximize2,
  Minimize2,
  Pencil,
  RotateCcw,
  Search,
  ShieldCheck,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import { canUndoMergeTurn } from '../store/context';
import { getRootAncestorId, resolveThreadTarget, useAppStore } from '../store/useAppStore';
import { isCLIProvider, PROVIDER_MODELS } from '../llm/streaming';
import type { AgentWorkStep, ThreadNode, Turn } from '../types';
import { ChatComposer, type ComposerBranchOption } from './ChatComposer';
import { ContextMenu } from './ContextMenu';
import { isIMEComposing } from '../utils/ime';
import { computeWorkspaceBranchIdentities, LANE_COLORS } from '../utils/branchIdentity';

interface ThreadChatColumnProps {
  threadId: string;
  workspaceIdOverride?: string | null;
  isSplitPane?: boolean;
  hideSplitOverlay?: boolean;
  onCloseSplit?: () => void;
  onPromoteSplitToPrimary?: (threadId: string) => void;
}

const renderStepKindIcon = (kind?: AgentWorkStep['kind']) => {
  switch (kind) {
    case 'read':
      return <FileText className="w-3 h-3 text-muted shrink-0" />;
    case 'edit':
      return <FileCode2 className="w-3 h-3 text-muted shrink-0" />;
    case 'command':
      return <Terminal className="w-3 h-3 text-muted shrink-0" />;
    case 'search':
      return <Search className="w-3 h-3 text-muted shrink-0" />;
    default:
      return <Wrench className="w-3 h-3 text-muted shrink-0" />;
  }
};

const TurnThoughtBox: React.FC<{
  thinkingText: string;
  durationMs?: number;
  createdAt: number;
  isStreaming: boolean;
  hasCleanResponse: boolean;
  workspaceContext?: WorkspaceImageContext | null;
}> = ({ thinkingText, durationMs, createdAt, isStreaming, hasCleanResponse, workspaceContext = null }) => {
  const [manualToggle, setManualToggle] = useState<boolean | null>(null);
  const isActivelyThinking = isStreaming && !hasCleanResponse && !durationMs;
  const [elapsedSec, setElapsedSec] = useState<number>(() =>
    Math.max(1, Math.round((Date.now() - createdAt) / 1000))
  );

  useEffect(() => {
    if (!isActivelyThinking) return;
    setElapsedSec(Math.max(1, Math.round((Date.now() - createdAt) / 1000)));
    const iv = window.setInterval(() => {
      setElapsedSec(Math.max(1, Math.round((Date.now() - createdAt) / 1000)));
    }, 1000);
    return () => window.clearInterval(iv);
  }, [isActivelyThinking, createdAt]);

  const trimmed = thinkingText.trim();
  if (!trimmed) return null;

  const autoExpanded = isActivelyThinking;
  const isExpanded = manualToggle !== null ? manualToggle : autoExpanded;
  const headerLabel = isActivelyThinking
    ? `Thinking · ${elapsedSec}s`
    : formatThoughtDurationLabel(durationMs);

  return (
    <div className="flex flex-col gap-1 select-none" data-thought-box="true">
      <button
        type="button"
        onClick={() => setManualToggle((prev) => (prev === null ? !autoExpanded : !prev))}
        aria-expanded={isExpanded}
        className="self-start max-w-full inline-flex items-center gap-1.5 px-2.5 py-1 -ml-1 rounded-lg text-xs text-muted hover:text-ink hover:bg-sage-subtle border border-transparent hover:border-sage-hairline transition-colors"
      >
        {isActivelyThinking ? (
          <Loader2 className="w-3.5 h-3.5 text-accent animate-spin shrink-0" />
        ) : (
          <Brain className="w-3.5 h-3.5 text-muted shrink-0" />
        )}
        <span className="font-medium text-ink-secondary">{headerLabel}</span>
        {isExpanded ? (
          <ChevronDown className="w-3.5 h-3.5 text-muted-light shrink-0" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 text-muted-light shrink-0" />
        )}
      </button>

      {isExpanded && (
        <div className="ml-2.5 pl-3.5 py-1.5 border-l-2 border-sage-hairline max-h-72 overflow-y-auto select-text text-[12.5px] text-muted leading-relaxed">
          <div className="markdown-body opacity-85 [&>*]:text-[12.5px] [&>*]:leading-relaxed">
            <AgentMarkdown text={trimmed} workspaceContext={workspaceContext} />
          </div>
        </div>
      )}
    </div>
  );
};

const LONG_USER_PROMPT_LINE_THRESHOLD = 8;
const LONG_USER_PROMPT_CHAR_THRESHOLD = 380;

const CollapsibleUserPrompt: React.FC<{ prompt: string }> = ({ prompt }) => {
  const lineCount = useMemo(() => prompt.split(/\r?\n/).length, [prompt]);
  const isLong =
    lineCount >= LONG_USER_PROMPT_LINE_THRESHOLD ||
    prompt.length >= LONG_USER_PROMPT_CHAR_THRESHOLD;
  const [manualCollapsed, setManualCollapsed] = useState<boolean | null>(null);
  const isCollapsed = isLong && (manualCollapsed ?? true);

  return (
    <div
      className="max-w-[39rem] px-4 py-3 rounded-composer bg-sage-surface border border-sage-hairline-light flex flex-col gap-1.5"
      data-user-prompt-bubble="true"
    >
      <div
        className={
          isCollapsed ? 'max-h-[152px] overflow-hidden relative' : ''
        }
      >
        <p className="text-sm text-ink whitespace-pre-wrap break-words leading-relaxed">
          {prompt}
        </p>
        {isCollapsed && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-11 bg-gradient-to-b from-transparent to-sage-surface"
          />
        )}
      </div>

      {isLong && (
        <button
          type="button"
          onClick={() => setManualCollapsed(!isCollapsed)}
          aria-expanded={!isCollapsed}
          className="self-end inline-flex items-center gap-1 text-xs font-medium text-muted hover:text-ink transition-colors cursor-pointer pt-0.5"
        >
          {isCollapsed ? (
            <>
              <ChevronDown className="w-3.5 h-3.5" />
              <span>Show more</span>
            </>
          ) : (
            <>
              <ChevronUp className="w-3.5 h-3.5" />
              <span>Show less</span>
            </>
          )}
        </button>
      )}
    </div>
  );
};

const CopyTurnMarkdownButton: React.FC<{ markdown: string }> = ({ markdown }) => {
  const [copied, setCopied] = useState(false);
  if (!markdown.trim()) return null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(markdown);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="flex items-center gap-1.5 pt-0.5 select-none">
      <button
        type="button"
        onClick={() => void handleCopy()}
        title="Copy full Markdown response"
        aria-label="Copy response"
        className="inline-flex items-center gap-1.5 px-2 py-1 -ml-2 rounded-md text-xs text-muted hover:text-ink hover:bg-sage-subtle transition-colors cursor-pointer"
      >
        {copied ? (
          <>
            <Check className="w-3.5 h-3.5 text-emerald-500" />
            <span className="text-emerald-600 dark:text-emerald-400 font-medium">Copied</span>
          </>
        ) : (
          <>
            <Copy className="w-3.5 h-3.5" />
            <span>Copy</span>
          </>
        )}
      </button>
    </div>
  );
};

const TurnWorkSteps: React.FC<{
  steps?: AgentWorkStep[];
  isStreaming: boolean;
  hasResponse: boolean;
}> = ({ steps, isStreaming, hasResponse }) => {
  const [manualToggle, setManualToggle] = useState<boolean | null>(null);
  const [expandedDiffStepIds, setExpandedDiffStepIds] = useState<Record<string, boolean>>({});

  if (!steps || steps.length === 0) return null;

  const runningStep = [...steps].reverse().find((s) => s.status === 'running') ?? null;
  const hasError = steps.some((s) => s.status === 'error');
  const totalAdditions = steps.reduce((acc, s) => acc + (s.additions ?? 0), 0);
  const totalDeletions = steps.reduce((acc, s) => acc + (s.deletions ?? 0), 0);
  const autoExpanded = isStreaming && !hasResponse;
  const isExpanded = manualToggle !== null ? manualToggle : autoExpanded;
  const showHeaderSpinner = Boolean(runningStep) || (isStreaming && !hasResponse);

  const stepCountLabel = `${steps.length} ${steps.length === 1 ? 'step' : 'steps'}`;
  const summaryText = runningStep
    ? `${runningStep.label}${runningStep.detail ? ` · ${runningStep.detail}` : ''}`
    : isStreaming && !hasResponse
    ? `Working · ${stepCountLabel} completed`
    : `${stepCountLabel} completed`;

  return (
    <div className="flex flex-col gap-1 select-none">
      <button
        type="button"
        onClick={() => setManualToggle((prev) => (prev === null ? !autoExpanded : !prev))}
        aria-expanded={isExpanded}
        className="self-start max-w-full inline-flex items-center gap-1.5 px-2.5 py-1 -ml-1 rounded-lg text-xs text-muted hover:text-ink hover:bg-sage-subtle border border-transparent hover:border-sage-hairline transition-colors"
      >
        {showHeaderSpinner ? (
          <Loader2 className="w-3.5 h-3.5 text-accent animate-spin shrink-0" />
        ) : hasError ? (
          <AlertCircle className="w-3.5 h-3.5 text-danger shrink-0" />
        ) : (
          <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
        )}
        <span className="truncate font-medium text-ink-secondary max-w-[440px]">
          {summaryText}
        </span>
        {(totalAdditions > 0 || totalDeletions > 0) && (
          <span className="ide-diff-stats pl-0.5">
            {totalAdditions > 0 && <span className="ide-diff-stat-add">+{totalAdditions}</span>}
            {totalDeletions > 0 && <span className="ide-diff-stat-del">-{totalDeletions}</span>}
          </span>
        )}
        {runningStep && steps.length > 1 && (
          <span className="text-[11px] text-muted-light shrink-0">({steps.length})</span>
        )}
        {isExpanded ? (
          <ChevronDown className="w-3.5 h-3.5 text-muted-light shrink-0" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 text-muted-light shrink-0" />
        )}
      </button>

      {isExpanded && (
        <div className="ml-2.5 pl-3 py-1 border-l border-sage-hairline flex flex-col gap-1.5">
          {steps.map((step) => {
            const hasDiff = Boolean(step.diff);
            const isDiffOpen = expandedDiffStepIds[step.id] ?? true;
            return (
              <div key={step.id} className="flex flex-col gap-1 min-w-0">
                <div className="flex items-center gap-2 text-xs min-w-0">
                  {step.status === 'running' ? (
                    <Loader2 className="w-3 h-3 text-accent animate-spin shrink-0" />
                  ) : step.status === 'error' ? (
                    <AlertCircle className="w-3 h-3 text-danger shrink-0" />
                  ) : (
                    <Check className="w-3 h-3 text-emerald-500 shrink-0" />
                  )}
                  {renderStepKindIcon(step.kind)}
                  <span className="text-ink-secondary font-medium shrink-0">{step.label}</span>
                  {step.detail && (
                    <span
                      title={step.detail}
                      className="font-mono text-[11.5px] text-muted truncate min-w-0"
                    >
                      {step.detail}
                    </span>
                  )}
                  {((step.additions ?? 0) > 0 || (step.deletions ?? 0) > 0) && (
                    <span className="ide-diff-stats shrink-0">
                      {(step.additions ?? 0) > 0 && (
                        <span className="ide-diff-stat-add">+{step.additions}</span>
                      )}
                      {(step.deletions ?? 0) > 0 && (
                        <span className="ide-diff-stat-del">-{step.deletions}</span>
                      )}
                    </span>
                  )}
                  {hasDiff && (
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedDiffStepIds((prev) => ({
                          ...prev,
                          [step.id]: !isDiffOpen,
                        }))
                      }
                      className="px-1.5 py-0.5 rounded text-[11px] font-medium text-muted hover:text-ink hover:bg-sage-subtle transition-colors cursor-pointer shrink-0"
                    >
                      {isDiffOpen ? 'Hide diff' : 'View diff'}
                    </button>
                  )}
                </div>
                {hasDiff && isDiffOpen && step.diff && (
                  <div className="pr-2 select-text">
                    <IdeDiffView diffText={step.diff} fileName={step.detail} compact />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export const ThreadChatColumn: React.FC<ThreadChatColumnProps> = ({
  threadId,
  workspaceIdOverride = null,
  isSplitPane = false,
  hideSplitOverlay = false,
  onCloseSplit,
  onPromoteSplitToPrimary,
}) => {
  const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId);
  const useSplitStore = Boolean(workspaceIdOverride && workspaceIdOverride !== activeWorkspaceId);
  const threads = useAppStore((s) => (useSplitStore ? s.splitThreads : s.threads));
  const turns = useAppStore((s) => (useSplitStore ? s.splitTurns : s.turns));
  const workspaces = useAppStore((s) => s.workspaces);
  const settings = useAppStore((s) => s.settings);
  const focusedTurnId = useAppStore((s) => (isSplitPane ? null : s.focusedTurnId));
  const isContextInspectorOpen = useAppStore(
    (s) => s.isContextInspectorOpen && Boolean(s.inspectSplit && s.splitThreadId) === isSplitPane
  );

  const buildContextReport = useAppStore((s) => s.buildContextReport);
  const sendPromptInThread = useAppStore((s) => s.sendPromptInThread);
  const branchFromTurnAndAsk = useAppStore((s) => s.branchFromTurnAndAsk);
  const createBranchFromThreadHead = useAppStore((s) => s.createBranchFromThreadHead);
  const setActiveThreadId = useAppStore((s) => s.setActiveThreadId);
  const setSplitThreadId = useAppStore((s) => s.setSplitThreadId);
  const selectThreadInThisPane = (targetId: string) => {
    if (isSplitPane) {
      setSplitThreadId(targetId);
    } else {
      setActiveThreadId(targetId);
    }
  };
  const stopStreamingTurn = useAppStore((s) => s.stopStreamingTurn);
  const toggleTurnContextMute = useAppStore((s) => s.toggleTurnContextMute);
  const setMergeModalThreadId = useAppStore((s) => s.setMergeModalThreadId);
  const undoMergeTurn = useAppStore((s) => s.undoMergeTurn);
  const compactThread = useAppStore((s) => s.compactThread);
  const setRenameBranchModalThreadId = useAppStore((s) => s.setRenameBranchModalThreadId);
  const setContextInspectorOpen = useAppStore((s) => s.setContextInspectorOpen);
  const openCLILoginModal = useAppStore((s) => s.openCLILoginModal);
  const acknowledgeTurnOptionsDismissed = useAppStore((s) => s.acknowledgeTurnOptionsDismissed);

  const [expandedMergeIds, setExpandedMergeIds] = useState<Record<string, boolean>>({});
  const [expandedCompactIds, setExpandedCompactIds] = useState<Record<string, boolean>>({});
  const [expandedCompactSummaryIds, setExpandedCompactSummaryIds] = useState<Record<string, boolean>>({});
  const [dismissedOptionTurnIds, setDismissedOptionTurnIds] = useState<Record<string, boolean>>(
    {}
  );
  const [branchBadgeMenu, setBranchBadgeMenu] = useState<{
    x: number;
    y: number;
    targetThreadId: string;
  } | null>(null);

  const [turnContextMenu, setTurnContextMenu] = useState<{
    x: number;
    y: number;
    sourceThreadId: string;
    turn: Turn;
    selectedSnippet?: string;
  } | null>(null);

  const [branchComposer, setBranchComposer] = useState<{
    sourceThreadId: string;
    turnId: string;
    snippet?: string;
    forkSnapshot?: string;
  } | null>(null);
  const [branchDraft, setBranchDraft] = useState('');

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const contentInnerRef = useRef<HTMLDivElement | null>(null);
  const lastScrolledFocusKeyRef = useRef<string | null>(null);
  const pendingPromptRevealAfterTurnIdRef = useRef<string | null>(null);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);

  const updateScrollState = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const canScrollDown = distanceFromBottom > 40;
    setShowScrollToBottom((prev) => (prev === canScrollDown ? prev : canScrollDown));
  }, []);

  const scrollToBottom = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, []);

  const thread = threads.find((t) => t.id === threadId);
  const report = useMemo(
    () => buildContextReport(threadId),
    [buildContextReport, threadId, threads, turns]
  );

  const { currentBranchName, currentBranchColor, branchMetaById, branchOptions } = useMemo(() => {
    const { orderedThreads, identityMap } = computeWorkspaceBranchIdentities(threads);
    const cur = identityMap.get(threadId);
    const currentZoneRootId = getRootAncestorId(threadId, threads);
    // Keep branch dropdown strictly scoped to the current Agent's vertical zone
    const sameZoneThreads = orderedThreads.filter(
      (t) => getRootAncestorId(t.id, threads) === currentZoneRootId
    );
    const options: ComposerBranchOption[] = sameZoneThreads.map((t) => {
      const ident = identityMap.get(t.id);
      return {
        threadId: t.id,
        name: ident?.name ?? 'main',
        color: ident?.color ?? LANE_COLORS[0],
        isCurrent: t.id === threadId,
      };
    });
    return {
      currentBranchName: cur?.name ?? 'main',
      currentBranchColor: cur?.color ?? LANE_COLORS[0],
      branchMetaById: identityMap,
      branchOptions: options,
    };
  }, [threads, threadId]);

  // Direct child branches forked from THIS thread, grouped by forkFromTurnId
  const childForksByTurnId = useMemo(() => {
    const byTurn = new Map<string, ThreadNode[]>();
    const withoutTurn: ThreadNode[] = [];
    const ownTurnIds = new Set((report?.ownTurns ?? []).map((t) => t.id));

    const directChildren = threads
      .filter((t) => t.parentThreadId === threadId)
      .sort((a, b) => a.createdAt - b.createdAt);

    for (const child of directChildren) {
      if (child.forkFromTurnId && ownTurnIds.has(child.forkFromTurnId)) {
        const list = byTurn.get(child.forkFromTurnId) ?? [];
        list.push(child);
        byTurn.set(child.forkFromTurnId, list);
      } else {
        withoutTurn.push(child);
      }
    }
    return { byTurn, withoutTurn };
  }, [threads, threadId, report]);

  // Merges WHERE THIS thread was the source child branch (e.g., branch-3 merged into branch-2),
  // so branch-3's chat window displays the exact same Merged: branch-3 -> branch-2 log in branch-2's color!
  const outgoingMergesByTurnId = useMemo(() => {
    const byTurn = new Map<string, Turn[]>();
    const trailing: Turn[] = [];
    const ownTurns = report?.ownTurns ?? [];
    const ownTurnIds = new Set(ownTurns.map((t) => t.id));
    const lastOwnTurnId = ownTurns[ownTurns.length - 1]?.id ?? null;

    const outgoing = turns
      .filter((t) => t.kind === 'merge' && t.mergedFromThreadId === threadId)
      .sort((a, b) => a.createdAt - b.createdAt);

    for (const mTurn of outgoing) {
      const anchorId =
        mTurn.mergedFromTurnId && ownTurnIds.has(mTurn.mergedFromTurnId)
          ? mTurn.mergedFromTurnId
          : lastOwnTurnId;
      if (anchorId) {
        const list = byTurn.get(anchorId) ?? [];
        list.push(mTurn);
        byTurn.set(anchorId, list);
      } else {
        trailing.push(mTurn);
      }
    }
    return { byTurn, trailing };
  }, [turns, threadId, report]);

  useEffect(() => {
    setTurnContextMenu(null);
    setBranchBadgeMenu(null);
    setBranchComposer(null);
  }, [threadId]);

  // Hide turns absorbed by a completed non-muted compact turn unless expanded
  const hiddenByCompactId = useMemo(() => {
    const hidden = new Set<string>();
    const ownTurns = report?.ownTurns ?? [];
    for (const t of ownTurns) {
      if (
        t.kind === 'compact' &&
        t.status === 'done' &&
        !t.excludedFromContext &&
        t.compactedTurnIds &&
        t.compactedTurnIds.length > 0 &&
        !expandedCompactIds[t.id]
      ) {
        for (const cid of t.compactedTurnIds) {
          hidden.add(cid);
        }
      }
    }
    return hidden;
  }, [report, expandedCompactIds]);

  useEffect(() => {
    if (!focusedTurnId || isSplitPane || !report) {
      lastScrolledFocusKeyRef.current = null;
      return;
    }
    const focusKey = `${threadId}:${focusedTurnId}`;
    if (lastScrolledFocusKeyRef.current === focusKey) return;

    // If focusedTurnId is hidden inside a compact turn, auto-expand that compact turn first
    for (const t of report.ownTurns) {
      if (
        t.kind === 'compact' &&
        t.compactedTurnIds?.includes(focusedTurnId) &&
        !expandedCompactIds[t.id]
      ) {
        setExpandedCompactIds((prev) => ({ ...prev, [t.id]: true }));
        return;
      }
    }

    lastScrolledFocusKeyRef.current = focusKey;
    const raf = window.requestAnimationFrame(() => {
      const el = scrollContainerRef.current?.querySelector(`[data-turn-id="${focusedTurnId}"]`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [focusedTurnId, isSplitPane, threadId, report, expandedCompactIds]);

  const activeStreamingTurn =
    report?.ownTurns.find((t) => t.status === 'streaming') ?? null;
  const latestOwnTurnIdForScroll =
    report?.ownTurns[report.ownTurns.length - 1]?.id ?? null;

  const markPendingPromptReveal = useCallback(() => {
    pendingPromptRevealAfterTurnIdRef.current = latestOwnTurnIdForScroll ?? '__EMPTY__';
  }, [latestOwnTurnIdForScroll]);

  // One-shot nudge ONLY when the user's newly submitted question first mounts so the question
  // itself isn't hidden below the fold — never auto-follows streaming answers downwards.
  useEffect(() => {
    const marker = pendingPromptRevealAfterTurnIdRef.current;
    if (marker === null || !latestOwnTurnIdForScroll) return;
    if (latestOwnTurnIdForScroll === marker) return;

    pendingPromptRevealAfterTurnIdRef.current = null;
    const el = scrollContainerRef.current;
    if (!el) return;

    const raf = window.requestAnimationFrame(() => {
      const turnEl = el.querySelector<HTMLElement>(
        `[data-turn-id="${latestOwnTurnIdForScroll}"]`
      );
      if (!turnEl) return;

      let turnOffsetTop = 0;
      let cur: HTMLElement | null = turnEl;
      while (cur && cur !== el) {
        turnOffsetTop += cur.offsetTop;
        cur = cur.offsetParent as HTMLElement | null;
      }

      const turnBottom = turnOffsetTop + turnEl.offsetHeight;
      const maxTopForTurnStart = Math.max(0, turnOffsetTop - 24);
      const minTopToRevealPrompt = Math.max(0, turnBottom - el.clientHeight + 32);
      const targetScrollTop = Math.min(maxTopForTurnStart, minTopToRevealPrompt);

      if (targetScrollTop > el.scrollTop + 4) {
        el.scrollTo({ top: targetScrollTop, behavior: 'smooth' });
      }
      updateScrollState();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [latestOwnTurnIdForScroll, updateScrollState]);

  // Track content growth (streaming tokens, images, Mermaid SVGs, folded blocks) & container resize
  // so the scroll-to-bottom arrow button appears immediately as answers grow below the viewport.
  useEffect(() => {
    const raf = window.requestAnimationFrame(() => updateScrollState());
    const container = scrollContainerRef.current;
    const inner = contentInnerRef.current;
    if (typeof ResizeObserver === 'undefined') {
      return () => window.cancelAnimationFrame(raf);
    }
    const ro = new ResizeObserver(() => {
      updateScrollState();
    });
    if (container) ro.observe(container);
    if (inner) ro.observe(inner);
    return () => {
      window.cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [threadId, report?.ownTurns.length, updateScrollState]);

  if (!thread || !report) {
    return (
      <div className="flex-1 flex items-center justify-center text-xs text-muted bg-surface">
        Branch not found
      </div>
    );
  }

  const currentWs = workspaces.find((w) => w.id === thread.workspaceId);
  const resolvedThreadTarget = resolveThreadTarget(thread, currentWs, turns, settings);
  const markdownWorkspaceContext: WorkspaceImageContext = {
    rootPath: resolvedThreadTarget.workingDir || '~',
    sshHost: resolvedThreadTarget.sshHost,
  };

  const parentThread = thread.parentThreadId
    ? threads.find((t) => t.id === thread.parentThreadId)
    : null;
  const currentZoneRootId = getRootAncestorId(thread.id, threads);
  const hasOtherAgentZones = threads.some(
    (t) => t.parentThreadId === null && t.id !== currentZoneRootId
  );
  const hasOtherBranchesInWorkspace = threads.some((t) => t.id !== thread.id);
  const hasAnyEffectiveTurns = report.effectiveTurns.length > 0;
  const hasCompletedOwnTurns = report.effectiveTurns.some(item => !item.isInherited);
  const canMergeCurrentThread =
    hasAnyEffectiveTurns &&
    (hasOtherBranchesInWorkspace ||
      report.ownTurns.filter((t) => t.status === 'done').length >= 2);

  const handleTurnRightClick = (e: React.MouseEvent, turn: Turn) => {
    e.preventDefault();
    e.stopPropagation();
    const selection = window.getSelection();
    const answer = e.currentTarget.querySelector('.markdown-body');
    const sel =
      selection &&
      answer?.contains(selection.anchorNode) &&
      answer.contains(selection.focusNode)
        ? selection.toString().trim()
        : '';
    setTurnContextMenu({
      x: e.clientX,
      y: e.clientY,
      sourceThreadId: turn.threadId,
      turn,
      selectedSnippet: sel.length >= 2 ? sel.slice(0, 260) : undefined,
    });
  };

  const submitBranch = async (openMode: 'focus' | 'split') => {
    if (!branchComposer || !branchDraft.trim()) return;
    const { sourceThreadId, turnId, snippet } = branchComposer;
    const p = branchDraft.trim();
    setBranchComposer(null);
    setBranchDraft('');
    await branchFromTurnAndAsk({
      parentThreadId: sourceThreadId,
      forkFromTurnId: turnId,
      anchorSnippet: snippet,
      forkSnapshot: branchComposer.forkSnapshot,
      prompt: p,
      openMode: isSplitPane ? 'focus' : openMode,
    });
  };

  const renderBranchLink = (branchName: string, targetId?: string) => {
    const canNavigate = Boolean(targetId && branchMetaById.has(targetId));
    if (!canNavigate || !targetId) {
      return <span className="font-branch text-[13px]">{branchName}</span>;
    }
    const isCurrent = targetId === thread.id;
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          if (!isCurrent) {
            setActiveThreadId(targetId);
          }
        }}
        title={isCurrent ? branchName : `Switch to ${branchName}`}
        className={`font-branch text-[13px] rounded px-1 -mx-1 transition-colors ${
          isCurrent
            ? 'cursor-default'
            : 'cursor-pointer hover:underline underline-offset-2 hover:bg-sage-surface/70'
        }`}
      >
        {branchName}
      </button>
    );
  };

  /**
   * Renders "Branched: branch-2 → branch-3" using the COUNTERPART branch's color:
   * - In branch-2 (parent) window -> uses branch-3's color
   * - In branch-3 (child) window  -> uses branch-2's color
   */
  const renderBranchLog = (
    key: string,
    fromBranchName: string,
    toBranchName: string,
    accentColor: string,
    fromThreadId?: string,
    toThreadId?: string
  ) => (
    <section
      key={key}
      style={{ borderLeftColor: accentColor }}
      className="border-l-2 pl-4 py-1 flex flex-col gap-1.5"
    >
      <div
        style={{ color: accentColor }}
        className="flex items-center gap-2 text-xs font-medium"
      >
        <GitBranch className="w-3.5 h-3.5 shrink-0" />
        <span className="inline-flex items-center gap-1.5 flex-wrap">
          <span>Branched:</span>
          {renderBranchLink(fromBranchName, fromThreadId)}
          <ArrowRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          {renderBranchLink(toBranchName, toThreadId)}
        </span>
      </div>
    </section>
  );

  /**
   * Renders "Merged: branch-3 → branch-2" + collapsible Conclusion toggle
   * using the COUNTERPART branch's color:
   * - In branch-2 (target/parent) window -> uses branch-3's color
   * - In branch-3 (source/child) window  -> uses branch-2's color
   */
  const renderMergeLog = (
    turn: Turn,
    accentColor: string,
    allowContextMenu: boolean,
    keyOverride?: string
  ) => {
    const sourceMeta = turn.mergedFromThreadId
      ? branchMetaById.get(turn.mergedFromThreadId)
      : undefined;
    const targetMeta = branchMetaById.get(turn.threadId);

    const sourceBranchName = sourceMeta?.name ?? turn.mergedFromBranchName ?? 'branch';
    const targetBranchName = targetMeta?.name ?? 'main';
    const expandKey = keyOverride ?? turn.id;
    const isMergeExpanded = Boolean(expandedMergeIds[expandKey]);
    const canUndoThisMerge = allowContextMenu && canUndoMergeTurn(turn, threads, turns);

    return (
      <section
        key={expandKey}
        data-turn-id={allowContextMenu ? turn.id : undefined}
        onContextMenu={allowContextMenu ? (e) => handleTurnRightClick(e, turn) : undefined}
        style={{ borderLeftColor: accentColor }}
        className={`border-l-2 pl-4 py-1 flex flex-col gap-1.5 transition-opacity ${
          allowContextMenu && turn.excludedFromContext ? 'opacity-40' : 'opacity-100'
        }`}
      >
        <div
          style={{ color: accentColor }}
          className="flex items-center justify-between gap-2 flex-wrap text-xs font-medium"
        >
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <GitMerge className="w-3.5 h-3.5 shrink-0" />
            <span className="inline-flex items-center gap-1.5 flex-wrap">
              <span>Merged:</span>
              {renderBranchLink(sourceBranchName, turn.mergedFromThreadId)}
              {turn.mergedFromAgentLabel && (
                <span className="text-[11px] font-normal text-muted">
                  ({turn.mergedFromAgentLabel})
                </span>
              )}
              <ArrowRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              {renderBranchLink(targetBranchName, turn.threadId)}
            </span>
            {allowContextMenu && turn.excludedFromContext && (
              <span className="text-muted-light font-normal">· Excluded from context</span>
            )}
          </div>

          {canUndoThisMerge && (
            <button
              type="button"
              onClick={() => void undoMergeTurn(turn.id)}
              title="Undo merge (no chat sent yet)"
              aria-label="Undo merge"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-sage-hairline bg-surface hover:bg-danger-surface hover:border-danger/35 text-[11px] font-medium text-muted hover:text-danger transition-colors cursor-pointer shrink-0"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Undo merge</span>
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() =>
            setExpandedMergeIds((prev) => ({
              ...prev,
              [expandKey]: !prev[expandKey],
            }))
          }
          aria-expanded={isMergeExpanded}
          aria-label={isMergeExpanded ? 'Hide conclusion' : 'Show conclusion'}
          className="self-start inline-flex items-center gap-1 px-2 py-0.5 -ml-2 rounded-md text-xs text-muted hover:text-ink hover:bg-sage-surface transition-colors"
        >
          {isMergeExpanded ? (
            <ChevronUp className="w-3.5 h-3.5" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5" />
          )}
          <span>Conclusion</span>
        </button>

        {isMergeExpanded && (
          <div className="markdown-body pt-1">
            <AgentMarkdown
              text={turn.assistantResponse}
              workspaceContext={markdownWorkspaceContext}
            />
          </div>
        )}
      </section>
    );
  };

  const latestOwnTurnId = report.ownTurns[report.ownTurns.length - 1]?.id ?? null;

  const renderTurnWithBranchEvents = (turn: Turn) => {
    const { thinkingText, cleanResponse, unclosedThink } = resolveTurnThinking(turn);
    const hasVisibleAnswer = cleanResponse.trim().length > 0;
    const isLatestOwnTurn = turn.id === latestOwnTurnId;
    const isOptionCardDismissed = Boolean(dismissedOptionTurnIds[turn.id]);
    const optionDisplay =
      isLatestOwnTurn && turn.status === 'done' && !activeStreamingTurn && !isOptionCardDismissed
        ? resolveTurnOptionDisplay({
            id: turn.id,
            assistantResponse: cleanResponse,
            optionQuestions: turn.optionQuestions,
          })
        : { questions: [], displayMarkdown: cleanResponse };
    const detectedOptionQuestions = optionDisplay.questions;
    const effectiveAssistantMarkdown =
      detectedOptionQuestions.length > 0 ? optionDisplay.displayMarkdown : cleanResponse;
    const isBranchingHere = branchComposer?.turnId === turn.id;
    const forkedChildrenHere = childForksByTurnId.byTurn.get(turn.id) ?? [];
    const outgoingMergesHere = outgoingMergesByTurnId.byTurn.get(turn.id) ?? [];

    // Combine child forks & outgoing merges anchored to this turn in chronological order
    const postTurnEvents: Array<
      | { kind: 'fork'; createdAt: number; child: ThreadNode }
      | { kind: 'outMerge'; createdAt: number; mergeTurn: Turn }
    > = [
      ...forkedChildrenHere.map((child) => ({
        kind: 'fork' as const,
        createdAt: child.createdAt,
        child,
      })),
      ...outgoingMergesHere.map((mergeTurn) => ({
        kind: 'outMerge' as const,
        createdAt: mergeTurn.createdAt,
        mergeTurn,
      })),
    ].sort((a, b) => a.createdAt - b.createdAt);

    const trailingLogs = postTurnEvents.map((ev) => {
      if (ev.kind === 'fork') {
        // Viewing parent (e.g. branch-2), branched into child (e.g. branch-3) -> use child's color!
        const childMeta = branchMetaById.get(ev.child.id);
        return renderBranchLog(
          `fork_out_${ev.child.id}`,
          currentBranchName,
          childMeta?.name ?? 'branch',
          childMeta?.color ?? LANE_COLORS[1],
          thread.id,
          ev.child.id
        );
      }
      // Viewing source child (e.g. branch-3), merged into target parent (e.g. branch-2) -> use target parent's color!
      const targetMeta = branchMetaById.get(ev.mergeTurn.threadId);
      return renderMergeLog(
        ev.mergeTurn,
        targetMeta?.color ?? LANE_COLORS[0],
        false,
        `merge_out_${ev.mergeTurn.id}`
      );
    });

    if (turn.kind === 'compact') {
      const compactedIds = turn.compactedTurnIds ?? [];
      const compactedCount = turn.compactedCount ?? compactedIds.length;
      const mergeCount = turn.compactedMergeCount ?? 0;
      const isExpanded = Boolean(expandedCompactIds[turn.id]);
      const isSummaryOpen =
        turn.status === 'streaming'
          ? expandedCompactSummaryIds[turn.id] ?? true
          : Boolean(expandedCompactSummaryIds[turn.id]);
      const countParts = [`${compactedCount} ${compactedCount === 1 ? 'turn' : 'turns'}`];
      if (mergeCount > 0) {
        countParts.push(`${mergeCount} ${mergeCount === 1 ? 'merge' : 'merges'}`);
      }

      return (
        <React.Fragment key={turn.id}>
          <section
            data-turn-id={turn.id}
            data-compact-card="true"
            onContextMenu={(e) => handleTurnRightClick(e, turn)}
            className={`rounded-2xl border border-emerald-500/35 bg-emerald-500/[0.04] px-4 py-3 flex flex-col gap-2 transition-opacity ${
              turn.excludedFromContext ? 'opacity-40' : 'opacity-100'
            }`}
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                {turn.status === 'streaming' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                ) : (
                  <Minimize2 className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>
                  {turn.status === 'streaming'
                    ? `Compacting ${countParts.join(' · ')}`
                    : `Compacted · ${countParts.join(' · ')}`}
                </span>
                {turn.excludedFromContext && (
                  <span className="text-muted-light font-normal">· Excluded from context</span>
                )}
              </div>

              <div className="flex items-center gap-1">
                {turn.assistantResponse.trim().length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedCompactSummaryIds((prev) => ({
                        ...prev,
                        [turn.id]: !isSummaryOpen,
                      }))
                    }
                    aria-expanded={isSummaryOpen}
                    aria-label={isSummaryOpen ? 'Hide summary' : 'Show summary'}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-medium text-muted hover:text-ink hover:bg-sage-surface transition-colors cursor-pointer"
                  >
                    {isSummaryOpen ? (
                      <>
                        <ChevronUp className="w-3.5 h-3.5" />
                        <span>Hide summary</span>
                      </>
                    ) : (
                      <>
                        <ChevronDown className="w-3.5 h-3.5" />
                        <span>Summary</span>
                      </>
                    )}
                  </button>
                )}

                {turn.status === 'done' && !turn.excludedFromContext && compactedIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedCompactIds((prev) => ({
                        ...prev,
                        [turn.id]: !prev[turn.id],
                      }))
                    }
                    aria-expanded={isExpanded}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-medium text-muted hover:text-ink hover:bg-sage-surface transition-colors cursor-pointer"
                  >
                    {isExpanded ? (
                      <>
                        <ChevronUp className="w-3.5 h-3.5" />
                        <span>Hide turns</span>
                      </>
                    ) : (
                      <>
                        <ChevronDown className="w-3.5 h-3.5" />
                        <span>Show {compactedCount} {compactedCount === 1 ? 'turn' : 'turns'}</span>
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>

            {turn.status === 'error' ? (
              <div className="px-3 py-2 rounded-lg bg-danger-surface border border-danger/20 text-xs text-danger">
                {turn.errorMessage ?? 'Failed to compact conversation'}
              </div>
            ) : turn.assistantResponse.trim().length > 0 ? (
              isSummaryOpen && (
                <>
                  <div className={`markdown-body pt-0.5 ${turn.status === 'streaming' ? 'is-streaming' : ''}`}>
                    <AgentMarkdown
                      text={turn.assistantResponse}
                      workspaceContext={markdownWorkspaceContext}
                    />
                  </div>
                  {turn.status === 'done' && (
                    <CopyTurnMarkdownButton markdown={turn.assistantResponse} />
                  )}
                </>
              )
            ) : (
              <div className="flex items-center gap-2 text-xs text-muted py-0.5">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-500" />
                <span>Summarizing branch history and merged conclusions</span>
              </div>
            )}
          </section>
          {trailingLogs}
        </React.Fragment>
      );
    }

    if (turn.kind === 'merge') {
      // Viewing target parent (e.g. branch-2), merged from source child (e.g. branch-3) -> use source child's color!
      const sourceColor =
        (turn.mergedFromThreadId
          ? branchMetaById.get(turn.mergedFromThreadId)?.color
          : undefined) ??
        turn.mergedFromBranchColor ??
        '#9b7bf7';

      return (
        <React.Fragment key={turn.id}>
          {renderMergeLog(turn, sourceColor, true)}
          {trailingLogs}
        </React.Fragment>
      );
    }

    return (
      <React.Fragment key={turn.id}>
        <div
          data-turn-id={turn.id}
          onContextMenu={(e) => handleTurnRightClick(e, turn)}
          className={`flex flex-col gap-5 transition-opacity ${
            turn.excludedFromContext ? 'opacity-40' : 'opacity-100'
          }`}
        >
          <section className="flex flex-col items-end gap-1.5">
            {turn.attachments && turn.attachments.length > 0 && (
              <div className="flex flex-wrap justify-end gap-1.5 max-w-[39rem]">
                {turn.attachments.map((att) => (
                  <span
                    key={att.id}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-sage-subtle border border-sage-hairline text-xs text-ink-secondary"
                  >
                    {att.kind === 'folder' ? (
                      <Folder className="w-3.5 h-3.5 text-muted shrink-0" />
                    ) : (
                      <FileText className="w-3.5 h-3.5 text-muted shrink-0" />
                    )}
                    <span className="truncate max-w-[180px] font-medium text-ink">{att.name}</span>
                    {att.metaLabel && (
                      <span className="text-[11px] text-muted">{att.metaLabel}</span>
                    )}
                  </span>
                ))}
              </div>
            )}
            <CollapsibleUserPrompt prompt={turn.userPrompt} />
            {turn.excludedFromContext && (
              <span className="text-[11px] text-muted-light px-1">Excluded from context</span>
            )}
          </section>

          <section className="relative flex flex-col gap-3 pr-2 select-text">
            {thinkingText && (
              <TurnThoughtBox
                thinkingText={thinkingText}
                durationMs={turn.thinkingDurationMs}
                createdAt={turn.createdAt}
                isStreaming={turn.status === 'streaming' || unclosedThink}
                hasCleanResponse={hasVisibleAnswer}
                workspaceContext={markdownWorkspaceContext}
              />
            )}
            <TurnWorkSteps
              steps={turn.workSteps}
              isStreaming={turn.status === 'streaming'}
              hasResponse={hasVisibleAnswer}
            />
            {turn.status === 'error' ? (
              <>
                {hasVisibleAnswer && (
                  <div className="markdown-body">
                    <AgentMarkdown
                      text={cleanResponse}
                      workspaceContext={markdownWorkspaceContext}
                    />
                  </div>
                )}
                <div className="px-4 py-3 rounded-pill bg-danger-surface border border-danger/20 text-xs text-danger flex flex-wrap items-center justify-between gap-2.5">
                  <span className="break-words min-w-0 flex-1">
                    {turn.errorMessage ?? 'Failed to generate response'}
                  </span>
                  {isCLIProvider(turn.provider) &&
                    /not logged in|not signed in|codex login|agy login|claude auth login|claude login|\/login|authentication|unauthorized|codex_api_ke/i.test(
                      turn.errorMessage ?? ''
                    ) && (
                      <button
                        type="button"
                        onClick={() => {
                          const ws = workspaces.find((w) => w.id === thread.workspaceId);
                          const target = resolveThreadTarget(thread, ws, turns, settings);
                          openCLILoginModal(
                            turn.provider as 'codex-cli' | 'agy-cli' | 'claude-cli',
                            target.sshHost
                          );
                        }}
                        className="px-3 py-1.5 rounded-pill bg-surface hover:bg-sage-surface border border-danger/35 text-xs font-semibold text-ink inline-flex items-center gap-1.5 shrink-0 transition-colors"
                      >
                        <LogIn className="w-3.5 h-3.5 text-danger" />
                        <span>Sign in to {PROVIDER_MODELS[turn.provider].label}</span>
                      </button>
                    )}
                </div>
              </>
            ) : hasVisibleAnswer || detectedOptionQuestions.length > 0 ? (
              <>
                {effectiveAssistantMarkdown.trim().length > 0 && (
                  <div className={`markdown-body ${turn.status === 'streaming' ? 'is-streaming' : ''}`}>
                    <AgentMarkdown
                      text={effectiveAssistantMarkdown}
                      workspaceContext={markdownWorkspaceContext}
                    />
                  </div>
                )}
                {detectedOptionQuestions.length > 0 && (
                  <AgentOptionPicker
                    key={turn.id}
                    questions={detectedOptionQuestions}
                    onDismiss={() => {
                      setDismissedOptionTurnIds((prev) => ({ ...prev, [turn.id]: true }));
                      acknowledgeTurnOptionsDismissed(turn.id);
                    }}
                    onSelectReply={(replyText) => {
                      markPendingPromptReveal();
                      void sendPromptInThread(thread.id, replyText);
                    }}
                    onBranchWithReply={(replyText) => {
                      void branchFromTurnAndAsk({
                        parentThreadId: thread.id,
                        forkFromTurnId: turn.id,
                        prompt: replyText,
                        openMode: 'focus',
                      });
                    }}
                  />
                )}
                {turn.status === 'done' && hasVisibleAnswer && (
                  <CopyTurnMarkdownButton markdown={cleanResponse} />
                )}
                {turn.status === 'done' && (
                  <div className="flex md:hidden items-center gap-1.5 pt-1">
                    <button
                      type="button"
                      onClick={() =>
                        void branchFromTurnAndAsk({
                          parentThreadId: thread.id,
                          forkFromTurnId: turn.id,
                          prompt: '',
                          openMode: 'focus',
                        })
                      }
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-sage-hairline bg-sage-subtle active:bg-sage-surface text-[11px] font-medium text-ink-secondary"
                    >
                      <GitBranch className="w-3 h-3 text-leaf-green" />
                      <span>Branch</span>
                    </button>
                    {thread.parentThreadId !== null && (
                      <button
                        type="button"
                        onClick={() => setMergeModalThreadId(thread.id)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-sage-hairline bg-sage-subtle active:bg-sage-surface text-[11px] font-medium text-ink-secondary"
                      >
                        <GitMerge className="w-3 h-3 text-merge-mint" />
                        <span>Merge</span>
                      </button>
                    )}
                  </div>
                )}
              </>
            ) : !thinkingText && (!turn.workSteps || turn.workSteps.length === 0) ? (
              <div className="flex items-center gap-2 text-xs text-muted py-1">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-ink" />
                <span>Working</span>
              </div>
            ) : null}
          </section>

          {isBranchingHere && (
            <div className="rounded-composer border border-sage-hairline bg-sage-subtle p-3.5 space-y-2.5">
              <div className="flex items-center justify-between text-xs text-ink font-medium">
                <span className="truncate">
                  {branchComposer?.snippet
                    ? `Branch from "${branchComposer.snippet}"`
                    : 'New branch from this response'}
                </span>
                <button
                  type="button"
                  onClick={() => setBranchComposer(null)}
                  className="p-0.5 text-muted hover:text-ink"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex items-end gap-2">
                <textarea
                  autoFocus
                  rows={1}
                  value={branchDraft}
                  onChange={(e) => setBranchDraft(e.target.value)}
                  placeholder="Ask in new branch"
                  className="flex-1 rounded-pill bg-surface border border-sage-hairline px-3 py-2 text-sm text-ink placeholder:text-muted-light focus:outline-none focus:border-accent-border resize-none"
                  onKeyDown={(e) => {
                    if (isIMEComposing(e)) return;
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void submitBranch('focus');
                    }
                  }}
                />
                {!isSplitPane && (
                  <button
                    type="button"
                    disabled={!branchDraft.trim()}
                    onClick={() => void submitBranch('split')}
                    title="Open in split view"
                    className="h-9 px-2.5 rounded-pill border border-sage-hairline bg-surface hover:bg-accent-tint text-muted hover:text-accent-ink disabled:opacity-40 flex items-center gap-1 text-xs transition-colors"
                  >
                    <Columns2 className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  disabled={!branchDraft.trim()}
                  onClick={() => void submitBranch('focus')}
                  className="h-9 px-3.5 rounded-pill bg-accent hover:bg-accent-hover text-on-accent disabled:opacity-30 text-xs font-semibold transition-colors"
                >
                  Branch
                </button>
              </div>
            </div>
          )}
        </div>

        {trailingLogs}
      </React.Fragment>
    );
  };

  const parentMeta = parentThread ? branchMetaById.get(parentThread.id) : undefined;

  return (
    <main className="flex-1 flex flex-col min-w-0 h-full bg-surface relative">
      {isSplitPane && !hideSplitOverlay && (
        <div className="absolute top-2.5 right-4 z-20 flex items-center gap-1 rounded-full bg-surface/90 backdrop-blur-md border border-sage-hairline px-2 py-0.5 shadow-2xs max-w-[70%]">
          {useSplitStore && (
            <span className="text-[11px] font-medium text-ink-secondary truncate max-w-[180px] pl-1 pr-1 border-r border-sage-hairline">
              {workspaces.find((w) => w.id === thread.workspaceId)?.title ?? thread.title}
            </span>
          )}
          <button
            type="button"
            onClick={() => onPromoteSplitToPrimary?.(thread.id)}
            title="Expand to main view"
            className="p-1 rounded-full text-muted hover:text-ink hover:bg-sage-surface"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onCloseSplit}
            title="Close split view"
            className="p-1 rounded-full text-muted hover:text-ink hover:bg-sage-surface"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Scrollable Open Reading Stream */}
      <div
        ref={scrollContainerRef}
        data-elastic-scroll="true"
        onScroll={updateScrollState}
        className="relative flex-1 overflow-y-auto px-4 sm:px-8 py-5 sm:py-8"
      >
        <div
          ref={contentInnerRef}
          data-chat-stream-inner="true"
          className="max-w-3xl mx-auto flex flex-col gap-6 sm:gap-8"
        >
          {/* If this is a child branch (e.g. branch-3 forked from branch-2), show Branched: branch-2 → branch-3 in parent's color */}
          {parentThread &&
            renderBranchLog(
              `fork_in_${thread.id}`,
              parentMeta?.name ?? 'main',
              currentBranchName,
              parentMeta?.color ?? LANE_COLORS[0],
              parentThread.id,
              thread.id
            )}

          {/* Any child forks created when this thread had no turns */}
          {childForksByTurnId.withoutTurn.map((child) => {
            const childMeta = branchMetaById.get(child.id);
            return renderBranchLog(
              `fork_out_init_${child.id}`,
              currentBranchName,
              childMeta?.name ?? 'branch',
              childMeta?.color ?? LANE_COLORS[1],
              thread.id,
              child.id
            );
          })}

          {report.ownTurns.length === 0 ? (
            <p className="text-sm text-muted-light py-6">
              Ask a question below to begin. Right-click any response to branch or merge conclusions.
            </p>
          ) : (
            report.ownTurns
              .filter((turn) => !hiddenByCompactId.has(turn.id))
              .map((turn) => renderTurnWithBranchEvents(turn))
          )}

          {/* Fallback outgoing merges if no turns matched */}
          {outgoingMergesByTurnId.trailing.map((mTurn) => {
            const targetMeta = branchMetaById.get(mTurn.threadId);
            return renderMergeLog(
              mTurn,
              targetMeta?.color ?? LANE_COLORS[0],
              false,
              `merge_out_tail_${mTurn.id}`
            );
          })}
        </div>
      </div>

      {/* AGY / Codex 2-Tier Bottom Prompt Composer with Top-Left Branch Tag */}
      <div className="relative px-4 sm:px-8 pb-6 pt-5 bg-surface shrink-0">
        {showScrollToBottom && (
          <div className="pointer-events-none absolute inset-x-0 -top-6 z-20 flex justify-center px-4 sm:px-8">
            <button
              type="button"
              onClick={scrollToBottom}
              title="Scroll to bottom"
              aria-label="Scroll to bottom"
              data-scroll-to-bottom="true"
              className="pointer-events-auto h-8 w-8 rounded-full bg-surface/95 hover:bg-sage-surface text-ink-secondary hover:text-ink border border-sage-hairline hover:border-muted shadow-md backdrop-blur-sm flex items-center justify-center transition-all duration-150 cursor-pointer active:scale-95"
            >
              <ArrowDown className="w-4 h-4" />
            </button>
          </div>
        )}
        <div className="max-w-3xl mx-auto">
          <ChatComposer
            threadId={thread.id}
            placeholder="Ask anything"
            branchBadge={{
              name: currentBranchName,
              color: currentBranchColor,
              branches: branchOptions,
              onSelectBranch: (targetId) => {
                if (targetId !== thread.id) {
                  selectThreadInThisPane(targetId);
                }
              },
              onCreateBranch: () => {
                void createBranchFromThreadHead(thread.id);
              },
              onContextMenu: (e, targetId) => {
                setTurnContextMenu(null);
                setBranchBadgeMenu({
                  x: e.clientX,
                  y: e.clientY,
                  targetThreadId: targetId ?? thread.id,
                });
              },
            }}
            slashContext={{
              canMerge: canMergeCurrentThread,
              canCompact: hasCompletedOwnTurns,
              onBranch: async (branchPrompt, attachments) => {
                const newId = await createBranchFromThreadHead(thread.id);
                if (newId && (branchPrompt?.trim() || attachments?.length)) {
                  await sendPromptInThread(newId, branchPrompt?.trim() || '', attachments);
                }
              },
              onMerge: () => setMergeModalThreadId(thread.id),
              onCompact: (instruction) => {
                markPendingPromptReveal();
                return compactThread(thread.id, instruction);
              },
            }}
            isStreaming={Boolean(activeStreamingTurn)}
            onStopStreaming={
              activeStreamingTurn
                ? () => stopStreamingTurn(activeStreamingTurn.id)
                : undefined
            }
            onSubmit={(promptText, attached) => {
              markPendingPromptReveal();
              return sendPromptInThread(threadId, promptText, attached);
            }}
          />
        </div>
      </div>

      {branchBadgeMenu && (
        <ContextMenu
          x={branchBadgeMenu.x}
          y={branchBadgeMenu.y}
          onClose={() => setBranchBadgeMenu(null)}
          items={[
            {
              id: 'rename-branch',
              label: 'Rename',
              icon: <Pencil className="w-3.5 h-3.5 text-muted" />,
              onClick: () => setRenameBranchModalThreadId(branchBadgeMenu.targetThreadId),
            },
          ]}
        />
      )}

      {turnContextMenu && (
        <ContextMenu
          x={turnContextMenu.x}
          y={turnContextMenu.y}
          onClose={() => setTurnContextMenu(null)}
          items={[
            {
              id: 'branch',
              label: turnContextMenu.selectedSnippet ? 'Branch from selection' : 'Branch from here',
              icon: <GitBranch className="w-4 h-4 text-leaf-green" />,
              onClick: () => {
                setBranchComposer({
                  sourceThreadId: turnContextMenu.sourceThreadId,
                  turnId: turnContextMenu.turn.id,
                  snippet: turnContextMenu.selectedSnippet,
                  forkSnapshot:
                    turnContextMenu.turn.status === 'streaming'
                      ? turnContextMenu.turn.assistantResponse
                      : undefined,
                });
                setBranchDraft('');
                window.getSelection()?.removeAllRanges();
              },
            },
            ...(canUndoMergeTurn(turnContextMenu.turn, threads, turns)
              ? [
                  {
                    id: 'undo-merge',
                    label: 'Undo merge',
                    sublabel: 'Reset',
                    icon: <RotateCcw className="w-4 h-4 text-danger" />,
                    onClick: () => void undoMergeTurn(turnContextMenu.turn.id),
                  },
                ]
              : []),
            {
              id: 'merge',
              label: hasOtherAgentZones && !parentThread ? 'Squash merge to another agent' : 'Squash merge',
              disabled: !canMergeCurrentThread,
              icon: <GitMerge className="w-4 h-4 text-merge-mint" />,
              onClick: () =>
                setMergeModalThreadId(thread.id, null, {
                  sourceTurnId: turnContextMenu.turn.id,
                }),
            },
            {
              id: 'compact',
              label: 'Compact branch',
              disabled: !hasCompletedOwnTurns || Boolean(activeStreamingTurn),
              icon: <Minimize2 className="w-4 h-4 text-emerald-500" />,
              onClick: () => void compactThread(thread.id),
            },
            {
              id: 'mute',
              label: turnContextMenu.turn.excludedFromContext
                ? 'Include in context'
                : 'Exclude from context',
              muted: true,
              dividerBefore: true,
              icon: turnContextMenu.turn.excludedFromContext ? (
                <Eye className="w-4 h-4" />
              ) : (
                <EyeOff className="w-4 h-4" />
              ),
              onClick: () => void toggleTurnContextMute(turnContextMenu.turn.id),
            },
            {
              id: 'inspector',
              label: isContextInspectorOpen ? 'Close context inspector' : 'Inspect context',
              muted: true,
              icon: <ShieldCheck className="w-4 h-4" />,
              onClick: () => setContextInspectorOpen(!isContextInspectorOpen, isSplitPane),
            },
          ]}
        />
      )}
    </main>
  );
};
