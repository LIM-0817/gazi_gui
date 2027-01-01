import React, { useEffect, useState } from 'react';
import { Columns2 } from 'lucide-react';
import { TopBar } from './components/TopBar';
import { RootSidebar } from './components/RootSidebar';
import { CanvasView } from './components/CanvasView';
import { FocusChatView } from './components/FocusChatView';
import { SettingsModal } from './components/SettingsModal';
import { SquashMergeModal } from './components/SquashMergeModal';
import { RenameBranchModal } from './components/RenameBranchModal';
import { SearchModal } from './components/SearchModal';
import { NewChatModal } from './components/NewChatModal';
import { ProjectModal } from './components/ProjectModal';
import { SquadModal } from './components/SquadModal';
import { AddSpaceModal } from './components/AddSpaceModal';
import { CLILoginModal } from './components/CLILoginModal';
import { ResumeSessionModal } from './components/ResumeSessionModal';
import { DeleteConfirmModal } from './components/DeleteConfirmModal';
import { ContextInspectorDrawer } from './components/ContextInspectorDrawer';
import { WorkspaceFileExplorer } from './components/WorkspaceFileExplorer';
import { useAppStore } from './store/useAppStore';
import { installElasticOverscroll } from './utils/elasticScroll';

export const App: React.FC = () => {
  const workspaceId = useAppStore((s) => s.activeWorkspaceId);
  const initialized = useAppStore((s) => s.initialized);
  const viewMode = useAppStore((s) => s.viewMode);
  const splitThreadId = useAppStore((s) => s.splitThreadId);
  const isRootSidebarOpen = useAppStore((s) => s.isRootSidebarOpen);
  const openInSplitView = useAppStore((s) => s.openInSplitView);
  const [isSplitDropActive, setIsSplitDropActive] = useState(false);
  const isSplitElevatedToTopBar =
    viewMode === 'focus' && Boolean(splitThreadId) && isRootSidebarOpen;
  const isSettingsOpen = useAppStore((s) => s.isSettingsOpen);
  const isSearchOpen = useAppStore((s) => s.isSearchOpen);
  const mergeModalThreadId = useAppStore((s) => s.mergeModalThreadId);
  const renameBranchModalThreadId = useAppStore((s) => s.renameBranchModalThreadId);
  const isNewChatModalOpen = useAppStore((s) => s.isNewChatModalOpen);
  const projectModalState = useAppStore((s) => s.projectModalState);
  const squadModalState = useAppStore((s) => s.squadModalState);
  const isAddSpaceModalOpen = useAppStore((s) => s.isAddSpaceModalOpen);
  const cliLoginModalTarget = useAppStore((s) => s.cliLoginModalTarget);
  const resumeModalTarget = useAppStore((s) => s.resumeModalTarget);
  const deleteConfirmTarget = useAppStore((s) => s.deleteConfirmTarget);
  const themeMode = useAppStore((s) => s.settings.theme);
  const init = useAppStore((s) => s.init);
  const setViewMode = useAppStore((s) => s.setViewMode);
  const setSearchOpen = useAppStore((s) => s.setSearchOpen);
  const goBack = useAppStore((s) => s.goBack);
  const goForward = useAppStore((s) => s.goForward);

  useEffect(() => {
    void init();
  }, [init]);

  useEffect(() => {
    if (!window.gaziDesktop?.isElectron) return;
    void window.gaziDesktop.getAppVersion?.().then((v) => {
      if (v) useAppStore.getState().setAppVersion(v);
    });
    const unsub = window.gaziDesktop.onUpdateProgress?.((ev) => {
      useAppStore.getState().setUpdateProgress(ev);
      if (ev.phase === 'error' && ev.message) {
        useAppStore.setState({ updateError: ev.message });
      }
    });
    const timer = window.setTimeout(() => {
      void useAppStore.getState().checkForAppUpdates({ silent: true });
    }, 3200);
    return () => {
      window.clearTimeout(timer);
      unsub?.();
    };
  }, []);

  useEffect(() => {
    return installElasticOverscroll();
  }, []);

  // Sync Light / Dark / System theme to <html class="dark"> and macOS Electron nativeTheme
  useEffect(() => {
    const mode = themeMode ?? 'light';
    window.gaziDesktop?.setThemeSource?.(mode);

    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const isDark = mode === 'dark' || (mode === 'system' && media.matches);
      document.documentElement.classList.toggle('dark', isDark);
      const metaTheme = document.querySelector('meta[name="theme-color"]');
      if (metaTheme) {
        metaTheme.setAttribute('content', isDark ? '#121215' : '#ffffff');
      }
    };
    apply();

    if (mode === 'system') {
      media.addEventListener('change', apply);
      return () => media.removeEventListener('change', apply);
    }
  }, [themeMode]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;

      // Never switch the underlying agent while previewing, resuming or signing in.
      if (mergeModalThreadId || renameBranchModalThreadId || isNewChatModalOpen ||
          projectModalState || squadModalState || isAddSpaceModalOpen || cliLoginModalTarget ||
          resumeModalTarget || deleteConfirmTarget) return;

      // ⌘K / Ctrl+K: Global Search
      if (!isSettingsOpen && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen(!useAppStore.getState().isSearchOpen);
        return;
      }

      // ⌘,: Settings
      if (!isSearchOpen && (e.metaKey || e.ctrlKey) && e.key === ',') {
        e.preventDefault();
        useAppStore.getState().setSettingsOpen(!useAppStore.getState().isSettingsOpen);
        return;
      }

      if (isSearchOpen || isSettingsOpen) return;

      // ⌘[ / ⌘]: Back / Forward
      if (e.metaKey && !e.shiftKey && !e.altKey && e.key === '[') {
        e.preventDefault();
        void goBack();
        return;
      }
      if (e.metaKey && !e.shiftKey && !e.altKey && e.key === ']') {
        e.preventDefault();
        void goForward();
        return;
      }

      if (e.key === 'Escape' && viewMode === 'focus') {
        const activeTag = (document.activeElement as HTMLElement | null)?.tagName;
        if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') {
          (document.activeElement as HTMLElement).blur();
          return;
        }
        setViewMode('canvas');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    viewMode,
    isSettingsOpen,
    isSearchOpen,
    mergeModalThreadId,
    renameBranchModalThreadId,
    isNewChatModalOpen,
    projectModalState,
    squadModalState,
    isAddSpaceModalOpen,
    cliLoginModalTarget,
    resumeModalTarget,
    deleteConfirmTarget,
    setViewMode,
    setSearchOpen,
    goBack,
    goForward,
  ]);

  if (!initialized) {
    return (
      <div className="h-[100dvh] w-screen bg-canvas flex items-center justify-center text-sm text-muted">
        Loading workspace
      </div>
    );
  }

  return (
    <div className="h-[100dvh] w-screen flex flex-col bg-canvas text-ink overflow-hidden">
      <TopBar />
      <main className={`flex-1 flex min-h-0 ${isSplitElevatedToTopBar ? 'overflow-visible' : 'overflow-hidden'} relative bg-canvas`}>
        <RootSidebar />

        <div
          className={`flex-1 flex min-w-0 relative ${
            isSplitElevatedToTopBar
              ? '-mt-12 h-[calc(100%+3rem)] z-40 overflow-hidden border-l border-sage-hairline'
              : 'h-full overflow-hidden'
          }`}
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes('application/x-gazi-workspace-id')) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            if (!isSplitDropActive) setIsSplitDropActive(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setIsSplitDropActive(false);
            }
          }}
          onDrop={(e) => {
            const draggedWsId = e.dataTransfer.getData('application/x-gazi-workspace-id');
            if (!draggedWsId) return;
            e.preventDefault();
            setIsSplitDropActive(false);
            const draggedThreadId = e.dataTransfer.getData('application/x-gazi-thread-id') || null;
            void openInSplitView(draggedWsId, draggedThreadId);
          }}
        >
          {viewMode === 'canvas' ? <CanvasView key={workspaceId} /> : <FocusChatView />}
          {isSplitDropActive && (
            <div
              data-split-drop-overlay="true"
              className="pointer-events-none absolute inset-y-3 right-3 left-1/2 z-50 rounded-2xl border-2 border-dashed border-emerald-500/60 bg-emerald-500/[0.08] backdrop-blur-2xs flex flex-col items-center justify-center gap-2 text-emerald-700 dark:text-emerald-300"
            >
              <Columns2 className="w-7 h-7" />
              <span className="text-sm font-semibold">Drop to open in split view</span>
            </div>
          )}
        </div>

        <ContextInspectorDrawer />
        {!(viewMode === 'focus' && splitThreadId) && <WorkspaceFileExplorer />}
      </main>

      <SearchModal />
      <SettingsModal />
      <NewChatModal />
      <ProjectModal />
      <SquadModal />
      <AddSpaceModal />
      {cliLoginModalTarget && <CLILoginModal key={JSON.stringify(cliLoginModalTarget)} />}
      {resumeModalTarget && <ResumeSessionModal key={workspaceId} />}
      <DeleteConfirmModal />
      <SquashMergeModal key={mergeModalThreadId} />
      <RenameBranchModal />
    </div>
  );
};

export default App;
