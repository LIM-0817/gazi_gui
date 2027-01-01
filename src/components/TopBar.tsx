import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FolderTree,
  GitBranch,
  Loader2,
  MessageSquare,
  PanelLeft,
  Search,
  Workflow,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';

function formatMegabytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const TopBar: React.FC = () => {
  const viewMode = useAppStore((s) => s.viewMode);
  const activeThreadId = useAppStore((s) => s.activeThreadId);
  const splitThreadId = useAppStore((s) => s.splitThreadId);
  const threads = useAppStore((s) => s.threads);
  const isRootSidebarOpen = useAppStore((s) => s.isRootSidebarOpen);
  const isGitGraphOpen = useAppStore((s) => s.isGitGraphOpen);
  const isFileExplorerOpen = useAppStore((s) => s.isFileExplorerOpen);
  const isSearchOpen = useAppStore((s) => s.isSearchOpen);
  const navIndex = useAppStore((s) => s.navIndex);
  const navHistoryLength = useAppStore((s) => s.navHistory.length);
  const updateInfo = useAppStore((s) => s.updateInfo);
  const updateProgress = useAppStore((s) => s.updateProgress);
  const updateError = useAppStore((s) => s.updateError);

  const setViewMode = useAppStore((s) => s.setViewMode);
  const setSearchOpen = useAppStore((s) => s.setSearchOpen);
  const toggleRootSidebar = useAppStore((s) => s.toggleRootSidebar);
  const toggleGitGraph = useAppStore((s) => s.toggleGitGraph);
  const toggleFileExplorer = useAppStore((s) => s.toggleFileExplorer);
  const goBack = useAppStore((s) => s.goBack);
  const goForward = useAppStore((s) => s.goForward);
  const downloadAndOpenAppUpdate = useAppStore((s) => s.downloadAndOpenAppUpdate);
  const cancelAppUpdateDownload = useAppStore((s) => s.cancelAppUpdateDownload);

  const [isUpdateMenuOpen, setIsUpdateMenuOpen] = useState(false);
  const updateMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isUpdateMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (updateMenuRef.current && !updateMenuRef.current.contains(e.target as Node)) {
        setIsUpdateMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsUpdateMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [isUpdateMenuOpen]);

  const isBusyUpdating =
    updateProgress?.phase === 'fetching-checksum' ||
    updateProgress?.phase === 'downloading' ||
    updateProgress?.phase === 'verifying' ||
    updateProgress?.phase === 'opening';

  const canGoBack = navIndex > 0;
  const canGoForward = navIndex >= 0 && navIndex < navHistoryLength - 1;

  const isSplitViewActive = viewMode === 'focus' && Boolean(splitThreadId);

  const isMacElectron =
    typeof window !== 'undefined' &&
    Boolean(window.gaziDesktop?.isElectron) &&
    (window.gaziDesktop?.platform ?? 'darwin') === 'darwin';

  return (
    <header
      className={`shrink-0 border-b border-sage-hairline bg-surface z-30 select-none ${
        isMacElectron ? 'app-drag-region pl-[84px] pr-4' : 'px-3 md:px-4'
      }`}
    >
      <div className="h-12 flex items-center justify-between">
      {/* Left: Session Sidebar Toggle + Back (<) + Forward (>) + Search (Magnifier) */}
      <div className="app-no-drag flex items-center gap-1">
        <button
          type="button"
          onClick={() => toggleRootSidebar()}
          title={isRootSidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
          aria-label={isRootSidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
          className={`p-1.5 rounded-pill transition-colors ${
            isRootSidebarOpen
              ? 'text-ink-secondary hover:text-ink hover:bg-sage-surface'
              : 'text-muted hover:text-ink hover:bg-sage-surface'
          }`}
        >
          <PanelLeft className="w-4 h-4" />
        </button>

        <div className="w-px h-3.5 bg-sage-hairline mx-1" aria-hidden="true" />

        <button
          type="button"
          disabled={!canGoBack}
          onClick={() => void goBack()}
          title="Back (⌘[)"
          aria-label="Back"
          className="p-1.5 rounded-pill text-ink-secondary hover:text-ink hover:bg-sage-surface transition-colors disabled:opacity-30 disabled:pointer-events-none"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>

        <button
          type="button"
          disabled={!canGoForward}
          onClick={() => void goForward()}
          title="Forward (⌘])"
          aria-label="Forward"
          className="p-1.5 rounded-pill text-ink-secondary hover:text-ink hover:bg-sage-surface transition-colors disabled:opacity-30 disabled:pointer-events-none"
        >
          <ChevronRight className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={() => setSearchOpen(!isSearchOpen)}
          title="Search (⌘K)"
          aria-label="Search"
          className={`p-1.5 rounded-pill transition-colors ${
            isSearchOpen
              ? 'bg-sage-surface text-ink'
              : 'text-ink-secondary hover:text-ink hover:bg-sage-surface'
          }`}
        >
          <Search className="w-4 h-4" />
        </button>
      </div>

      {/* Right: Update Badge + Branch Graph Toggle + Mode Switcher + File Explorer */}
      <div className="app-no-drag flex items-center gap-2">
        {updateInfo?.updateAvailable && (
          <div ref={updateMenuRef} className="relative">
            <button
              type="button"
              data-update-pill="true"
              onClick={() => setIsUpdateMenuOpen((v) => !v)}
              title={`GaziGUI v${updateInfo.latestVersion} available`}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-pill border border-emerald-500/35 bg-emerald-500/10 hover:bg-emerald-500/15 text-xs font-medium text-emerald-700 dark:text-emerald-300 transition-colors cursor-pointer"
            >
              {isBusyUpdating ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              ) : updateProgress?.phase === 'done' ? (
                <Check className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <ArrowDownToLine className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>
                {updateProgress?.phase === 'downloading'
                  ? `Downloading ${updateProgress.percent}%`
                  : updateProgress?.phase === 'verifying'
                  ? 'Verifying'
                  : updateProgress?.phase === 'opening'
                  ? 'Opening'
                  : updateProgress?.phase === 'done'
                  ? 'Installer opened'
                  : `Update v${updateInfo.latestVersion}`}
              </span>
            </button>

            {isUpdateMenuOpen && (
              <div
                data-update-popover="true"
                className="absolute right-0 top-full mt-2 w-72 rounded-xl bg-surface border border-sage-hairline shadow-xl p-3.5 space-y-3 z-50"
              >
                <div className="space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-semibold text-ink">
                      GaziGUI v{updateInfo.latestVersion} available
                    </span>
                    {updateInfo.dmgSize ? (
                      <span className="text-[11px] font-mono text-muted">
                        {formatMegabytes(updateInfo.dmgSize)}
                      </span>
                    ) : null}
                  </div>
                  <p className="text-[11.5px] text-muted">
                    Current version: v{updateInfo.currentVersion} · SHA-256 verified installer
                  </p>
                </div>

                {isBusyUpdating && updateProgress && (
                  <div className="space-y-1.5">
                    <div className="h-1.5 w-full rounded-full bg-sage-surface overflow-hidden">
                      <div
                        className="h-full bg-emerald-500 transition-all duration-150"
                        style={{
                          width: `${Math.max(
                            6,
                            updateProgress.phase === 'fetching-checksum' ? 8 : updateProgress.percent
                          )}%`,
                        }}
                      />
                    </div>
                    <div className="text-[11px] text-muted">
                      {updateProgress.phase === 'fetching-checksum'
                        ? 'Fetching SHA256SUMS'
                        : updateProgress.phase === 'downloading'
                        ? `Downloading installer (${updateProgress.percent}%)`
                        : updateProgress.phase === 'verifying'
                        ? 'Verifying SHA-256 checksum'
                        : 'Opening DMG installer'}
                    </div>
                  </div>
                )}

                {updateProgress?.phase === 'done' && (
                  <div className="px-2.5 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-[11.5px] text-emerald-700 dark:text-emerald-300 leading-relaxed">
                    SHA-256 verified and installer opened. Drag GaziGUI into Applications to finish updating.
                  </div>
                )}

                {updateError && (
                  <div className="px-2.5 py-2 rounded-lg bg-danger-surface border border-danger/25 text-[11.5px] text-danger leading-relaxed">
                    {updateError}
                  </div>
                )}

                <div className="flex items-center gap-2">
                  {isBusyUpdating ? (
                    <button
                      type="button"
                      onClick={cancelAppUpdateDownload}
                      className="flex-1 py-1.5 px-3 rounded-pill border border-sage-hairline bg-surface hover:bg-sage-surface text-xs font-medium text-ink transition-colors cursor-pointer"
                    >
                      Cancel
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void downloadAndOpenAppUpdate()}
                      className="flex-1 py-1.5 px-3 rounded-pill bg-accent hover:bg-accent-hover text-xs font-semibold text-on-accent transition-colors cursor-pointer"
                    >
                      {updateProgress?.phase === 'done'
                        ? 'Download & Open Again'
                        : 'Download & Open Installer'}
                    </button>
                  )}
                  {updateInfo.releaseUrl && (
                    <button
                      type="button"
                      onClick={() => {
                        void window.gaziDesktop?.openExternalUrl?.(updateInfo.releaseUrl!);
                      }}
                      title="View release notes on GitHub"
                      aria-label="Release notes"
                      className="p-1.5 rounded-pill border border-sage-hairline bg-surface hover:bg-sage-surface text-muted hover:text-ink transition-colors cursor-pointer shrink-0"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {!isSplitViewActive && (
          <>
            {viewMode === 'focus' && (
              <button
                type="button"
                onClick={() => toggleGitGraph()}
                title={isGitGraphOpen ? 'Collapse graph' : 'Expand graph'}
                aria-label={isGitGraphOpen ? 'Collapse graph' : 'Expand graph'}
                className={`p-1.5 rounded-pill border transition-colors ${
                  isGitGraphOpen
                    ? 'bg-sage-surface border-sage-hairline text-ink'
                    : 'bg-surface border-transparent text-muted hover:text-ink hover:bg-sage-surface'
                }`}
              >
                <GitBranch className="w-4 h-4" />
              </button>
            )}

            <nav
              aria-label="Switch view"
              className="flex items-center gap-0.5 p-0.5 rounded-pill bg-sage-surface border border-sage-hairline"
            >
              <button
                type="button"
                onClick={() => setViewMode('canvas')}
                title="Canvas"
                aria-label="Canvas view"
                className={`px-2.5 py-1 rounded-md flex items-center justify-center transition-colors ${
                  viewMode === 'canvas'
                    ? 'bg-accent text-on-accent shadow-2xs'
                    : 'text-muted hover:text-ink'
                }`}
              >
                <Workflow className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={threads.length === 0}
                onClick={() => {
                  if (!activeThreadId && threads[0]) {
                    useAppStore.getState().enterThreadFocus(threads[0].id);
                  } else {
                    setViewMode('focus');
                  }
                }}
                title="Chat"
                aria-label="Chat view"
                className={`px-2.5 py-1 rounded-md flex items-center justify-center transition-colors disabled:opacity-40 ${
                  viewMode === 'focus'
                    ? 'bg-accent text-on-accent shadow-2xs'
                    : 'text-muted hover:text-ink'
                }`}
              >
                <MessageSquare className="w-3.5 h-3.5" />
              </button>
            </nav>

            <div className="w-px h-4 bg-sage-hairline mx-0.5" aria-hidden="true" />

            <button
              type="button"
              onClick={() => toggleFileExplorer()}
              title={isFileExplorerOpen ? 'Collapse workspace files' : 'Expand workspace files'}
              aria-label={isFileExplorerOpen ? 'Collapse workspace files' : 'Expand workspace files'}
              className={`p-1.5 rounded-pill border transition-colors ${
                isFileExplorerOpen
                  ? 'bg-sage-surface border-sage-hairline text-ink'
                  : 'bg-surface border-transparent text-ink-secondary hover:text-ink hover:bg-sage-surface'
              }`}
            >
              <FolderTree className="w-4 h-4" />
            </button>
          </>
        )}
      </div>
      </div>
    </header>
  );
};
