import React from 'react';
import {
  ChevronLeft,
  ChevronRight,
  FolderTree,
  GitBranch,
  MessageSquare,
  PanelLeft,
  Search,
  Workflow,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';

export const TopBar: React.FC = () => {
  const viewMode = useAppStore((s) => s.viewMode);
  const activeThreadId = useAppStore((s) => s.activeThreadId);
  const threads = useAppStore((s) => s.threads);
  const isRootSidebarOpen = useAppStore((s) => s.isRootSidebarOpen);
  const isGitGraphOpen = useAppStore((s) => s.isGitGraphOpen);
  const isFileExplorerOpen = useAppStore((s) => s.isFileExplorerOpen);
  const isSearchOpen = useAppStore((s) => s.isSearchOpen);
  const navIndex = useAppStore((s) => s.navIndex);
  const navHistoryLength = useAppStore((s) => s.navHistory.length);

  const setViewMode = useAppStore((s) => s.setViewMode);
  const setSearchOpen = useAppStore((s) => s.setSearchOpen);
  const toggleRootSidebar = useAppStore((s) => s.toggleRootSidebar);
  const toggleGitGraph = useAppStore((s) => s.toggleGitGraph);
  const toggleFileExplorer = useAppStore((s) => s.toggleFileExplorer);
  const goBack = useAppStore((s) => s.goBack);
  const goForward = useAppStore((s) => s.goForward);

  const canGoBack = navIndex > 0;
  const canGoForward = navIndex >= 0 && navIndex < navHistoryLength - 1;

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

      {/* Right: Branch Graph Toggle (Icon) + Mode Switcher (Icons) + Settings */}
      <div className="app-no-drag flex items-center gap-2">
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
      </div>
      </div>
    </header>
  );
};
