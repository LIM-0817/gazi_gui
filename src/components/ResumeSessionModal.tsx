import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Clock,
  Folder,
  History,
  Laptop,
  Loader2,
  MessageSquare,
  RefreshCw,
  Search,
  Server,
  X,
} from 'lucide-react';
import { PROVIDER_MODELS, isCLIProvider } from '../llm/streaming';
import { resolveThreadTarget, useAppStore } from '../store/useAppStore';
import type { ResumableCLISession } from '../vite-env';
import { ModelBrandIcon } from './ModelBrandIcon';
import { useSafeBackdropClose } from '../utils/modalBackdrop';

function formatWorkspaceBadge(dirPath?: string): string {
  const clean = (dirPath || '').trim().replace(/\/+$/, '');
  if (!clean || clean === '~') return '~';
  const parts = clean.split('/').filter(Boolean);
  return parts[parts.length - 1] || clean;
}

function formatRelativeTime(epochMs: number): string {
  if (!epochMs || !Number.isFinite(epochMs)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - epochMs) / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return new Date(epochMs).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });
}

export const ResumeSessionModal: React.FC = () => {
  const resumeModalTarget = useAppStore((s) => s.resumeModalTarget);
  const workspaces = useAppStore((s) => s.workspaces);
  const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId);
  const threads = useAppStore((s) => s.threads);
  const turns = useAppStore((s) => s.turns);
  const settings = useAppStore((s) => s.settings);
  const closeResumeModal = useAppStore((s) => s.closeResumeModal);
  const resumeCLISession = useAppStore((s) => s.resumeCLISession);

  const [sessions, setSessions] = useState<ResumableCLISession[]>([]);
  const [loading, setLoading] = useState(false);
  const [resumingId, setResumingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [includeAllWorkspaces, setIncludeAllWorkspaces] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);

  const requestId = useRef(0);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const activeWs = useMemo(
    () => workspaces.find((w) => w.id === activeWorkspaceId),
    [workspaces, activeWorkspaceId]
  );

  const targetThread = useMemo(() => {
    if (!resumeModalTarget) return undefined;
    const tid = resumeModalTarget.threadId;
    if (tid) return threads.find(t => t.id === tid);
    return threads.find(t => t.parentThreadId === null);
  }, [resumeModalTarget, threads]);

  const threadTarget = useMemo(
    () => resolveThreadTarget(targetThread, activeWs, turns, settings),
    [targetThread, activeWs, turns, settings]
  );

  const provider = threadTarget.provider;
  const sshHost = threadTarget.sshHost;
  const workingDir = threadTarget.workingDir;
  const cliSessionKey = sshHost ? `${provider}@${sshHost}` : provider;
  const currentBoundSessionId = targetThread?.cliSessions?.[cliSessionKey]?.sessionId ?? null;

  const fetchSessions = useCallback(
    async (allWorkspaces: boolean) => {
      const current = ++requestId.current;
      setSessions([]);
      if (!targetThread?.id || !isCLIProvider(provider) || !window.gaziDesktop?.listCLISessions) {
        setError('This session target is unavailable.');
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const res = await window.gaziDesktop.listCLISessions({
          provider,
          cwd: workingDir || undefined,
          sshHost: sshHost || undefined,
          includeAllWorkspaces: allWorkspaces,
        });
        if (requestId.current !== current) return;
        if (!res.ok) {
          setError(res.error || 'Failed to inspect saved sessions.');
          setSessions([]);
        } else {
          setSessions(res.sessions ?? []);
        }
      } catch (err) {
        if (requestId.current !== current) return;
        setError(err instanceof Error ? err.message : String(err));
        setSessions([]);
      } finally {
        if (requestId.current === current) setLoading(false);
      }
    },
    [provider, workingDir, sshHost, targetThread?.id]
  );

  useEffect(() => {
    if (!resumeModalTarget) return;
    setSearchQuery(resumeModalTarget.initialQuery || '');
    setIncludeAllWorkspaces(false);
    setResumingId(null);
    setSelectedIndex(0);
    void fetchSessions(false);
    const frame = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    return () => {
      requestId.current++;
      window.cancelAnimationFrame(frame);
    };
  }, [resumeModalTarget, fetchSessions]);

  const filteredSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.sessionId.toLowerCase().includes(q) ||
        (s.preview && s.preview.toLowerCase().includes(q)) ||
        (s.cwd && s.cwd.toLowerCase().includes(q))
    );
  }, [sessions, searchQuery]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [searchQuery, includeAllWorkspaces, sessions.length]);

  useEffect(() => {
    if (!listRef.current) return;
    const el = listRef.current.querySelector(
      `[data-resume-idx="${selectedIndex}"]`
    ) as HTMLElement | null;
    el?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex]);

  const handleResume = useCallback(
    async (session: ResumableCLISession) => {
      if (!targetThread || !isCLIProvider(provider) || resumingId || loading) return;
      if (!session.sameWorkspace || !window.gaziDesktop?.loadCLISessionTurns) {
        setError('Open the original workspace to resume this session.');
        return;
      }
      const current = ++requestId.current;
      setResumingId(session.sessionId);
      setError(null);
      try {
        const loaded = await window.gaziDesktop.loadCLISessionTurns({
          provider,
          sessionId: session.sessionId,
          cwd: workingDir || undefined,
          sshHost: sshHost || undefined,
        });
        if (requestId.current !== current || useAppStore.getState().resumeModalTarget !== resumeModalTarget) return;
        if (!loaded.ok) throw new Error(loaded.error || 'Unable to read the session.');
        await resumeCLISession({
          targetThreadId: targetThread.id,
          expectedTarget: { provider, sshHost, workingDir },
          sessionId: session.sessionId,
          sessionTitle: session.title,
          importedTurns: loaded.turns ?? [],
        });
      } catch (err) {
        if (requestId.current !== current) return;
        setError(err instanceof Error ? err.message : String(err));
        setResumingId(null);
      }
    },
    [provider, resumingId, loading, sshHost, workingDir, resumeCLISession, resumeModalTarget, targetThread]
  );

  useEffect(() => {
    if (!resumeModalTarget) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        closeResumeModal();
        return;
      }
      if (filteredSessions.length === 0 || e.target !== searchInputRef.current) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((prev) => (prev + 1) % filteredSessions.length);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex(
          (prev) => (prev - 1 + filteredSessions.length) % filteredSessions.length
        );
      } else if (e.key === 'Enter') {
        const picked = filteredSessions[selectedIndex];
        if (picked) {
          e.preventDefault();
          void handleResume(picked);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [resumeModalTarget, closeResumeModal, filteredSessions, selectedIndex, handleResume]);

  const backdropProps = useSafeBackdropClose(Boolean(resumeModalTarget), closeResumeModal);

  if (!resumeModalTarget) return null;

  const isCli = isCLIProvider(provider);
  const agentName = PROVIDER_MODELS[provider].label;
  const workspaceShort = formatWorkspaceBadge(workingDir);

  const handleToggleScope = (all: boolean) => {
    if (resumingId || all === includeAllWorkspaces) return;
    setIncludeAllWorkspaces(all);
    void fetchSessions(all);
  };

  return (
    <div
      {...backdropProps}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 backdrop-blur-2xs p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-2xl bg-surface border border-sage-hairline shadow-2xl overflow-hidden flex flex-col max-h-[82vh]"
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-sage-hairline bg-sage-subtle flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <History className="w-4 h-4 text-ink shrink-0" />
            <h2 className="text-sm font-semibold text-ink shrink-0">Resume Session</h2>
            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-surface border border-sage-hairline text-[11px] font-medium text-ink-secondary truncate">
              <ModelBrandIcon
                provider={provider}
                modelId={threadTarget.modelId}
                className="w-3.5 h-3.5 shrink-0"
              />
              <span className="truncate">{agentName}</span>
            </span>
          </div>
          <button
            type="button"
            onClick={closeResumeModal}
            aria-label="Close"
            className="p-1.5 rounded-pill text-muted hover:text-ink hover:bg-sage-surface shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Context Bar: Server + Workspace + Scope Toggle */}
        <div className="px-5 py-2.5 border-b border-sage-hairline-light bg-surface flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 min-w-0 text-xs text-ink-secondary">
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-muted shrink-0">
              {sshHost ? (
                <Server className="w-3 h-3 text-ink-secondary" />
              ) : (
                <Laptop className="w-3 h-3 text-ink-secondary" />
              )}
              <span>{sshHost || 'This computer'}</span>
            </span>
            <span className="text-sage-hairline">·</span>
            <span
              title={workingDir || '~'}
              className="inline-flex items-center gap-1 font-mono text-[11px] text-ink truncate"
            >
              <Folder className="w-3 h-3 text-muted shrink-0" />
              <span className="truncate">@ {workspaceShort}</span>
            </span>
          </div>

          {isCli && (
            <div className="flex items-center gap-1.5 shrink-0">
              <div className="inline-flex rounded-lg border border-sage-hairline bg-sage-subtle p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => handleToggleScope(false)}
                  className={`px-2 py-0.5 rounded-md font-medium transition-colors cursor-pointer ${
                    !includeAllWorkspaces
                      ? 'bg-surface text-ink shadow-2xs'
                      : 'text-muted hover:text-ink'
                  }`}
                >
                  This workspace
                </button>
                <button
                  type="button"
                  onClick={() => handleToggleScope(true)}
                  className={`px-2 py-0.5 rounded-md font-medium transition-colors cursor-pointer ${
                    includeAllWorkspaces
                      ? 'bg-surface text-ink shadow-2xs'
                      : 'text-muted hover:text-ink'
                  }`}
                >
                  All workspaces
                </button>
              </div>
              <button
                type="button"
                disabled={loading || !!resumingId}
                onClick={() => void fetchSessions(includeAllWorkspaces)}
                title="Reload sessions"
                aria-label="Reload sessions"
                className="p-1.5 rounded-lg border border-sage-hairline bg-surface text-muted hover:text-ink hover:bg-sage-subtle disabled:opacity-50 transition-colors cursor-pointer"
              >
                <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          )}
        </div>

        {!isCli ? (
          <div className="p-5 text-xs text-ink-secondary leading-relaxed">
            Session resume is available for CLI code agents (Codex CLI, Claude Code, and
            Antigravity CLI).
          </div>
        ) : (
          <>
            {/* Search Input */}
            <div className="px-5 pt-3.5 pb-2 bg-surface">
              <div className="relative flex items-center">
                <Search className="w-3.5 h-3.5 text-muted absolute left-3 pointer-events-none" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter sessions by title or ID"
                  className="w-full pl-8 pr-8 py-2 rounded-xl border border-sage-hairline bg-sage-subtle/60 focus:bg-surface focus:border-muted focus:outline-none text-xs text-ink placeholder:text-muted"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear filter"
                    className="p-1 rounded text-muted hover:text-ink absolute right-2"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>

            {error && (
              <div className="mx-5 mb-2 px-3 py-2 rounded-xl bg-danger-surface border border-danger/30 text-xs text-danger">
                {error}
              </div>
            )}

            {/* Session List */}
            <div ref={listRef} className="px-5 pb-4 pt-1 overflow-y-auto flex-1 space-y-1.5">
              {loading ? (
                <div className="py-10 flex flex-col items-center justify-center gap-2 text-xs text-muted">
                  <Loader2 className="w-4 h-4 animate-spin text-ink-secondary" />
                  <span>Loading saved {agentName} sessions</span>
                </div>
              ) : filteredSessions.length === 0 ? (
                <div className="py-9 px-4 rounded-xl bg-sage-subtle/60 border border-sage-hairline text-center space-y-2">
                  <p className="text-xs font-medium text-ink">
                    {sessions.length === 0
                      ? includeAllWorkspaces
                        ? `No saved ${agentName} sessions found on ${sshHost || 'This computer'}`
                        : `No saved ${agentName} sessions found in @ ${workspaceShort}`
                      : 'No sessions match your filter'}
                  </p>
                  {sessions.length === 0 && !includeAllWorkspaces && (
                    <button
                      type="button"
                      onClick={() => handleToggleScope(true)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface border border-sage-hairline hover:border-muted text-xs font-medium text-ink transition-colors cursor-pointer"
                    >
                      <span>Show sessions from all workspaces</span>
                    </button>
                  )}
                </div>
              ) : (
                filteredSessions.map((item, idx) => {
                  const isSelected = idx === selectedIndex;
                  const isCurrent = currentBoundSessionId === item.sessionId;
                  const isResuming = resumingId === item.sessionId;
                  const itemWsBadge = item.cwd ? formatWorkspaceBadge(item.cwd) : null;

                  return (
                    <button
                      key={item.sessionId}
                      type="button"
                      data-resume-idx={idx}
                      disabled={Boolean(resumingId) || !item.sameWorkspace}
                      title={item.cwd}
                      onMouseEnter={() => setSelectedIndex(idx)}
                      onClick={() => void handleResume(item)}
                      className={`w-full px-3.5 py-2.5 rounded-xl border text-left flex items-start justify-between gap-3 transition-colors cursor-pointer disabled:opacity-60 ${
                        isSelected
                          ? 'bg-sage-surface border-muted'
                          : 'bg-surface border-sage-hairline hover:bg-sage-subtle hover:border-muted'
                      }`}
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-xs font-semibold text-ink truncate">
                            {item.title}
                          </span>
                          {isCurrent && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-semibold shrink-0">
                              <Check className="w-2.5 h-2.5" />
                              <span>Active</span>
                            </span>
                          )}
                        </div>

                        {item.preview && item.preview !== item.title && (
                          <p className="text-[11px] text-muted truncate">{item.preview}</p>
                        )}

                        <div className="flex items-center gap-2.5 flex-wrap text-[10.5px] text-muted">
                          <span className="font-mono">{item.sessionId.slice(0, 8)}</span>
                          {typeof item.turnCount === 'number' && item.turnCount > 0 && (
                            <span className="inline-flex items-center gap-1">
                              <MessageSquare className="w-2.5 h-2.5" />
                              <span>
                                {item.turnCount} {item.turnCount === 1 ? 'turn' : 'turns'}
                              </span>
                            </span>
                          )}
                          {item.updatedAt > 0 && (
                            <span className="inline-flex items-center gap-1">
                              <Clock className="w-2.5 h-2.5" />
                              <span>{formatRelativeTime(item.updatedAt)}</span>
                            </span>
                          )}
                          {includeAllWorkspaces && itemWsBadge && (
                            <span className="font-mono text-ink-secondary truncate max-w-[180px]">
                              @ {itemWsBadge}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="shrink-0 self-center">
                        {isResuming ? (
                          <Loader2 className="w-4 h-4 animate-spin text-ink" />
                        ) : (
                          <span className="px-2.5 py-1 rounded-lg bg-surface border border-sage-hairline text-[11px] font-medium text-ink">
                            {!item.sameWorkspace ? 'Other workspace' : isCurrent ? 'Open' : 'Resume'}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
