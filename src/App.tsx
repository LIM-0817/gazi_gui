import React, { useEffect } from 'react';
import { TopBar } from './components/TopBar';
import { RootSidebar } from './components/RootSidebar';
import { CanvasView } from './components/CanvasView';
import { FocusChatView } from './components/FocusChatView';
import { SettingsModal } from './components/SettingsModal';
import { SquashMergeModal } from './components/SquashMergeModal';
import { ContextInspectorDrawer } from './components/ContextInspectorDrawer';
import { useAppStore } from './store/useAppStore';

export const App: React.FC = () => {
  const workspaceId = useAppStore(s => s.activeWorkspaceId);
  const initialized = useAppStore((s) => s.initialized);
  const viewMode = useAppStore((s) => s.viewMode);
  const isSettingsOpen = useAppStore((s) => s.isSettingsOpen);
  const mergeModalThreadId = useAppStore((s) => s.mergeModalThreadId);
  const init = useAppStore((s) => s.init);
  const setViewMode = useAppStore((s) => s.setViewMode);

  useEffect(() => {
    void init();
  }, [init]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape' && viewMode === 'focus' && !isSettingsOpen && !mergeModalThreadId) {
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
  }, [viewMode, isSettingsOpen, mergeModalThreadId, setViewMode]);

  if (!initialized) {
    return (
      <div className="h-screen w-screen bg-white flex items-center justify-center text-sm text-slate-400">
        대화 워크스페이스 불러오는 중...
      </div>
    );
  }

  return (
    <div className="h-screen w-screen flex flex-col bg-white text-slate-800 overflow-hidden">
      <TopBar />
      <main className="flex-1 flex min-h-0 overflow-hidden relative bg-white">
        {/* 기존 LLM처럼 좌측에 항상 위치하는 Root 대화 리스트 */}
        <RootSidebar />

        {/* 선택한 Root 대화의 2D 캔버스 맵(기본) 또는 노드 포커스 채팅 */}
        <div className="flex-1 flex min-w-0 h-full overflow-hidden relative">
          {viewMode === 'canvas' ? <CanvasView key={workspaceId} /> : <FocusChatView />}
        </div>

        <ContextInspectorDrawer />
      </main>

      <SettingsModal />
      <SquashMergeModal key={mergeModalThreadId} />
    </div>
  );
};

export default App;
