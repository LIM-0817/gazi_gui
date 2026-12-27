import React, { useEffect } from 'react';
import { TopBar } from './components/TopBar';
import { RootSidebar } from './components/RootSidebar';
import { CanvasView } from './components/CanvasView';
import { FocusChatView } from './components/FocusChatView';
import { SettingsModal } from './components/SettingsModal';
import { SquashMergeModal } from './components/SquashMergeModal';
import { RenameBranchModal } from './components/RenameBranchModal';
import { SearchModal } from './components/SearchModal';
import { ContextInspectorDrawer } from './components/ContextInspectorDrawer';
import { useAppStore } from './store/useAppStore';

export const App: React.FC = () => {
  const workspaceId = useAppStore((s) => s.activeWorkspaceId);
  const initialized = useAppStore((s) => s.initialized);
  const viewMode = useAppStore((s) => s.viewMode);
  const isSettingsOpen = useAppStore((s) => s.isSettingsOpen);
  const isSearchOpen = useAppStore((s) => s.isSearchOpen);
  const mergeModalThreadId = useAppStore((s) => s.mergeModalThreadId);
  const renameBranchModalThreadId = useAppStore((s) => s.renameBranchModalThreadId);
  const themeMode = useAppStore((s) => s.settings.theme);
  const init = useAppStore((s) => s.init);
  const setViewMode = useAppStore((s) => s.setViewMode);
  const setSearchOpen = useAppStore((s) => s.setSearchOpen);
  const goBack = useAppStore((s) => s.goBack);
  const goForward = useAppStore((s) => s.goForward);

  useEffect(() => {
    void init();
  }, [init]);

  // Sync Light / Dark / System theme to <html class="dark"> and macOS Electron nativeTheme
  useEffect(() => {
    const mode = themeMode ?? 'light';
    window.gaziDesktop?.setThemeSource?.(mode);

    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const isDark = mode === 'dark' || (mode === 'system' && media.matches);
      document.documentElement.classList.toggle('dark', isDark);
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

      // ⌘K / Ctrl+K: 전역 검색 열기/닫기
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen(!useAppStore.getState().isSearchOpen);
        return;
      }

      // ⌘,: 설정 열기/닫기
      if ((e.metaKey || e.ctrlKey) && e.key === ',') {
        e.preventDefault();
        useAppStore.getState().setSettingsOpen(!useAppStore.getState().isSettingsOpen);
        return;
      }

      // ⌘[ / ⌘]: 뒤로가기 / 앞으로 가기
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

      if (
        e.key === 'Escape' &&
        viewMode === 'focus' &&
        !isSettingsOpen &&
        !isSearchOpen &&
        !mergeModalThreadId &&
        !renameBranchModalThreadId
      ) {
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
  }, [viewMode, isSettingsOpen, isSearchOpen, mergeModalThreadId, renameBranchModalThreadId, setViewMode, setSearchOpen, goBack, goForward]);

  if (!initialized) {
    return (
      <div className="h-screen w-screen bg-canvas flex items-center justify-center text-sm text-muted">
        Loading workspace
      </div>
    );
  }

  return (
    <div className="h-screen w-screen flex flex-col bg-canvas text-ink overflow-hidden">
      <TopBar />
      <main className="flex-1 flex min-h-0 overflow-hidden relative bg-canvas">
        {/* 기존 LLM처럼 좌측에 항상 위치하는 Root 대화 리스트 */}
        <RootSidebar />

        {/* 선택한 Root 대화의 2D 캔버스 맵(기본) 또는 노드 포커스 채팅 */}
        <div className="flex-1 flex min-w-0 h-full overflow-hidden relative">
          {viewMode === 'canvas' ? <CanvasView key={workspaceId} /> : <FocusChatView />}
        </div>

        <ContextInspectorDrawer />
      </main>

      <SearchModal />
      <SettingsModal />
      <SquashMergeModal key={mergeModalThreadId} />
      <RenameBranchModal />
    </div>
  );
};

export default App;
