import React, { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  ArrowUp,
  Columns2,
  Eye,
  EyeOff,
  GitBranch,
  GitMerge,
  Loader2,
  Maximize2,
  ShieldCheck,
  Square,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import type { Turn } from '../types';
import { ContextMenu } from './ContextMenu';
import { isIMEComposing } from '../utils/ime';

interface ThreadChatColumnProps {
  threadId: string;
  isSplitPane?: boolean;
  onCloseSplit?: () => void;
  onPromoteSplitToPrimary?: (threadId: string) => void;
}

export const ThreadChatColumn: React.FC<ThreadChatColumnProps> = ({
  threadId,
  isSplitPane = false,
  onCloseSplit,
  onPromoteSplitToPrimary,
}) => {
  const threads = useAppStore((s) => s.threads);
  const turns = useAppStore((s) => s.turns);
  const focusedTurnId = useAppStore((s) => s.focusedTurnId);
  const isContextInspectorOpen = useAppStore((s) => s.isContextInspectorOpen && Boolean(s.inspectSplit && s.splitThreadId) === isSplitPane);

  const buildContextReport = useAppStore((s) => s.buildContextReport);
  const sendPromptInThread = useAppStore((s) => s.sendPromptInThread);
  const branchFromTurnAndAsk = useAppStore((s) => s.branchFromTurnAndAsk);
  const stopStreamingTurn = useAppStore((s) => s.stopStreamingTurn);
  const toggleTurnContextMute = useAppStore((s) => s.toggleTurnContextMute);
  const renameThread = useAppStore((s) => s.renameThread);
  const setActiveThreadId = useAppStore((s) => s.setActiveThreadId);
  const setMergeModalThreadId = useAppStore((s) => s.setMergeModalThreadId);
  const setContextInspectorOpen = useAppStore((s) => s.setContextInspectorOpen);

  const [inputPrompt, setInputPrompt] = useState('');
  const [showInheritedTurns, setShowInheritedTurns] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');

  // Right-click menu on any message or selected text
  const [turnContextMenu, setTurnContextMenu] = useState<{
    x: number;
    y: number;
    sourceThreadId: string;
    turn: Turn;
    selectedSnippet?: string;
  } | null>(null);

  // Quiet inline branch composer triggered from right-click "이 부분에서 분기"
  const [branchComposer, setBranchComposer] = useState<{
    sourceThreadId: string;
    turnId: string;
    snippet?: string;
    forkSnapshot?: string;
  } | null>(null);
  const [branchDraft, setBranchDraft] = useState('');

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const thread = threads.find((t) => t.id === threadId);
  const report = useMemo(
    () => buildContextReport(threadId),
    [buildContextReport, threadId, threads, turns]
  );

  const branchIndex = useMemo(() => {
    const idx = threads.findIndex((t) => t.id === threadId);
    return idx <= 0 ? 0 : idx;
  }, [threads, threadId]);

  useEffect(() => {
    setTurnContextMenu(null);
    setBranchComposer(null);
  }, [threadId]);

  useEffect(() => {
    if (!focusedTurnId || isSplitPane) return;
    const el = scrollContainerRef.current?.querySelector(`[data-turn-id="${focusedTurnId}"]`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [focusedTurnId, isSplitPane]);

  if (!thread || !report) {
    return (
      <div className="flex-1 flex items-center justify-center text-xs text-muted bg-surface">
        스레드를 찾을 수 없습니다.
      </div>
    );
  }

  const parentThread = thread.parentThreadId
    ? threads.find((t) => t.id === thread.parentThreadId)
    : null;

  const inheritedTurnCount = report.inheritedSegments.reduce(
    (acc, seg) => acc + seg.includedTurns.length,
    0
  );

  const activeStreamingTurn = report.ownTurns.find((t) => t.status === 'streaming') ?? null;
  const canMergeCurrentThread = parentThread !== null && report.ownTurns.length > 0;

  const handleTurnRightClick = (e: React.MouseEvent, turn: Turn) => {
    e.preventDefault();
    e.stopPropagation();
    const selection = window.getSelection();
    const answer = e.currentTarget.querySelector('.markdown-body');
    const sel = selection && answer?.contains(selection.anchorNode) && answer.contains(selection.focusNode)
      ? selection.toString().trim() : '';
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

  const handleBottomSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputPrompt.trim()) return;
    const p = inputPrompt.trim();
    setInputPrompt('');
    await sendPromptInThread(threadId, p);
  };

  const renderTurn = (turn: Turn) => {
    const childBranches = threads.filter(
      (t) => t.parentThreadId === turn.threadId && t.forkFromTurnId === turn.id
    );
    const isBranchingHere = branchComposer?.turnId === turn.id;

    // Squash Merge 결론 요약 블록 (보더리스 에디토리얼 콜아웃)
    if (turn.kind === 'merge') {
      return (
        <section
          key={turn.id}
          data-turn-id={turn.id}
          onContextMenu={(e) => handleTurnRightClick(e, turn)}
          className={`border-l-2 border-merge-mint pl-4 py-1 flex flex-col gap-2 transition-opacity ${
            turn.excludedFromContext ? 'opacity-40' : 'opacity-100'
          }`}
        >
          <div className="flex items-center gap-2 text-xs text-merge-mint font-medium">
            <GitMerge className="w-3.5 h-3.5" />
            <span>병합된 결론 · {turn.mergedFromTitle ?? '하위 브랜치'}</span>
            {turn.mergedFromThreadId && threads.some((t) => t.id === turn.mergedFromThreadId) && (
              <button
                type="button"
                onClick={() => setActiveThreadId(turn.mergedFromThreadId!)}
                className="text-muted hover:text-ink underline underline-offset-2 font-normal"
              >
                원본 보기
              </button>
            )}
            {turn.excludedFromContext && (
              <span className="text-muted-light">· 맥락 제외됨</span>
            )}
          </div>
          <div className="markdown-body">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{turn.assistantResponse}</ReactMarkdown>
          </div>
        </section>
      );
    }

    return (
      <div
        key={turn.id}
        data-turn-id={turn.id}
        onContextMenu={(e) => handleTurnRightClick(e, turn)}
        className={`flex flex-col gap-5 transition-opacity ${
          turn.excludedFromContext ? 'opacity-40' : 'opacity-100'
        }`}
      >
        {/* User Prompt (Quiet Codex-style right block) */}
        <section className="flex flex-col items-end gap-1">
          <div className="max-w-xl px-4 py-3 rounded-composer bg-sage-surface border border-sage-hairline-light">
            <p className="text-sm text-ink whitespace-pre-wrap break-words leading-relaxed">
              {turn.userPrompt}
            </p>
          </div>
          {turn.excludedFromContext && (
            <span className="text-[11px] text-muted-light px-1">맥락에서 제외됨</span>
          )}
        </section>

        {/* Assistant Response (Clean open typography directly on white) */}
        <section className="relative flex flex-col gap-3 pr-2 select-text">
          {turn.status === 'error' ? (
            <>
              {turn.assistantResponse && (
                <div className="markdown-body">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{turn.assistantResponse}</ReactMarkdown>
                </div>
              )}
              <div className="px-4 py-3 rounded-pill bg-danger-surface border border-danger/20 text-xs text-danger">
                {turn.errorMessage ?? '응답 중 오류가 발생했습니다.'}
              </div>
            </>
          ) : turn.assistantResponse ? (
            <div className="markdown-body">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{turn.assistantResponse}</ReactMarkdown>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-xs text-muted py-1">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-ink" />
              <span>생각 중...</span>
            </div>
          )}

          {/* Subtle Branch Reference Links if forked from here */}
          {childBranches.length > 0 && (
            <div className="flex flex-wrap items-center gap-3 pt-1">
              {childBranches.map((cb) => (
                <button
                  key={cb.id}
                  type="button"
                  onClick={() => setActiveThreadId(cb.id)}
                  className="inline-flex items-center gap-1 font-mono text-[11px] text-muted hover:text-accent-ink transition-colors"
                >
                  <GitBranch className="w-3 h-3 text-leaf-green" />
                  <span className="truncate max-w-[220px]">{cb.title}</span>
                </button>
              ))}
            </div>
          )}
        </section>

          {/* Minimal Inline Branch Input (only shown after choosing '이 부분에서 분기' from right-click menu) */}
        {isBranchingHere && (
          <div className="rounded-composer border border-zinc-300 bg-sage-subtle p-3.5 space-y-2.5">
            <div className="flex items-center justify-between text-xs text-ink font-medium">
              <span className="truncate">
                {branchComposer?.snippet
                  ? `"${branchComposer.snippet}" 구절에서 분기`
                  : '이 답변 시점에서 새 브랜치 분기'}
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
                placeholder="분기할 질문을 입력하세요 (Enter: 분기 이동)..."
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
                  title="우측에 나란히 열기"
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
                분기
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <main className="flex-1 flex flex-col min-w-0 h-full bg-surface relative">
      {/* Scrollable Open Reading Stream */}
      <div ref={scrollContainerRef} className="flex-1 overflow-y-auto px-8 py-8">
        <div className="max-w-2xl mx-auto flex flex-col gap-8">
          {/* Quiet Thread Breadcrumb & Title */}
          <div className="flex items-start justify-between gap-3 pb-4 border-b border-sage-hairline-light">
            <div className="flex flex-col gap-1 min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-[11px] text-muted">
                {parentThread ? (
                  <>
                    <button
                      type="button"
                      onClick={() => setActiveThreadId(parentThread.id)}
                      className="hover:text-ink transition-colors truncate max-w-[220px]"
                    >
                      {parentThread.title}
                    </button>
                    <span>/</span>
                    <span className="font-mono text-ink-secondary">branch-{branchIndex}</span>
                  </>
                ) : (
                  <span className="font-mono text-muted">main</span>
                )}

                {inheritedTurnCount > 0 && (
                  <>
                    <span>·</span>
                    <button
                      type="button"
                      onClick={() => setShowInheritedTurns((v) => !v)}
                      className="hover:text-ink underline underline-offset-2"
                    >
                      {showInheritedTurns
                        ? '상위 맥락 접기'
                        : `상위 맥락 ${inheritedTurnCount}개 보기`}
                    </button>
                  </>
                )}
              </div>

              {editingTitle ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void renameThread(thread.id, titleDraft);
                    setEditingTitle(false);
                  }}
                >
                  <input
                    autoFocus
                    value={titleDraft}
                    onChange={(e) => setTitleDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (isIMEComposing(e) && e.key === 'Enter') {
                        e.preventDefault();
                      }
                    }}
                    onBlur={() => {
                      void renameThread(thread.id, titleDraft);
                      setEditingTitle(false);
                    }}
                    className="w-full bg-surface border-b border-accent-border py-0.5 text-[15px] font-semibold text-ink focus:outline-none"
                  />
                </form>
              ) : (
                <h1
                  onClick={() => {
                    setTitleDraft(thread.title);
                    setEditingTitle(true);
                  }}
                  title="클릭하여 제목 변경"
                  className="text-[15px] font-semibold text-ink tracking-tight truncate cursor-pointer"
                >
                  {thread.title}
                </h1>
              )}
            </div>

            {isSplitPane && (
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => onPromoteSplitToPrimary?.(thread.id)}
                  title="메인 화면으로 확대"
                  className="p-1.5 rounded-pill text-muted hover:text-ink hover:bg-sage-surface"
                >
                  <Maximize2 className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={onCloseSplit}
                  title="닫기"
                  className="p-1.5 rounded-pill text-muted hover:text-ink hover:bg-sage-surface"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>

          {/* Optional Expanded Inherited Turns */}
          {showInheritedTurns && report.inheritedSegments.length > 0 && (
            <div className="flex flex-col gap-6 pb-6 border-b border-dashed border-sage-hairline opacity-80">
              {report.inheritedSegments.flatMap((seg) =>
                seg.includedTurns.map((t) => renderTurn(t))
              )}
            </div>
          )}

          {/* Own Turns */}
          {report.ownTurns.length === 0 ? (
            <p className="text-sm text-muted-light py-8">
              질문을 입력해 대화를 시작하세요. 답변 위에서 우클릭하면 언제든 분기하거나 결론을 병합할 수 있습니다.
            </p>
          ) : (
            report.ownTurns.map((turn) => renderTurn(turn))
          )}
        </div>
      </div>

      {/* Simple Single Bottom Prompt Input */}
      <div className="px-8 pb-6 pt-2 bg-surface shrink-0">
        <form onSubmit={handleBottomSubmit} className="max-w-2xl mx-auto">
          <div className="flex items-end gap-2 px-4 py-2.5 rounded-composer border border-sage-hairline bg-surface focus-within:border-zinc-400 transition-colors">
            <textarea
              rows={1}
              value={inputPrompt}
              onChange={(e) => setInputPrompt(e.target.value)}
              placeholder="후속 질문을 입력하세요..."
              className="flex-1 bg-transparent border-0 p-1 text-sm text-ink placeholder:text-muted-light focus:outline-none resize-none max-h-36"
              onKeyDown={(e) => {
                if (isIMEComposing(e)) return;
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleBottomSubmit(e);
                }
              }}
            />
            {activeStreamingTurn ? (
              <button
                type="button"
                aria-label="생성 중단"
                onClick={() => stopStreamingTurn(activeStreamingTurn.id)}
                className="w-8 h-8 rounded-pill bg-danger-surface hover:bg-rose-100 border border-danger/30 text-danger flex items-center justify-center shrink-0 transition-colors"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
              </button>
            ) : (
              <button
                type="submit"
                aria-label="전송"
                disabled={!inputPrompt.trim()}
                className="w-8 h-8 rounded-pill bg-accent hover:bg-accent-hover text-on-accent flex items-center justify-center shrink-0 disabled:opacity-25 transition-colors"
              >
                <ArrowUp className="w-4 h-4" />
              </button>
            )}
          </div>
        </form>
      </div>

      {/* Clean Right-Click Context Menu on Messages / Selected Text */}
      {turnContextMenu && (
        <ContextMenu
          x={turnContextMenu.x}
          y={turnContextMenu.y}
          onClose={() => setTurnContextMenu(null)}
          items={[
            {
              id: 'branch',
              label: turnContextMenu.selectedSnippet ? '선택한 부분에서 분기' : '이 부분에서 분기',
              icon: <GitBranch className="w-4 h-4 text-leaf-green" />,
              onClick: () => {
                setBranchComposer({
                  sourceThreadId: turnContextMenu.sourceThreadId,
                  turnId: turnContextMenu.turn.id,
                  snippet: turnContextMenu.selectedSnippet,
                  forkSnapshot: turnContextMenu.turn.status === 'streaming'
                    ? turnContextMenu.turn.assistantResponse : undefined,
                });
                setBranchDraft('');
                window.getSelection()?.removeAllRanges();
              },
            },
            {
              id: 'merge',
              label: '결론만 부모로 병합',
              disabled: !canMergeCurrentThread,
              icon: <GitMerge className="w-4 h-4 text-merge-mint" />,
              onClick: () => setMergeModalThreadId(thread.id),
            },
            {
              id: 'mute',
              label: turnContextMenu.turn.excludedFromContext
                ? '맥락에 다시 포함'
                : '맥락에서 제외',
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
              label: isContextInspectorOpen ? '맥락 경로 패널 닫기' : '맥락 경로 확인',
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
