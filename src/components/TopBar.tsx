import React from 'react';
import { GitBranch, PanelLeft, Settings } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';

export const TopBar: React.FC = () => {
  const viewMode = useAppStore((s) => s.viewMode);
  const activeThreadId = useAppStore((s) => s.activeThreadId);
  const threads = useAppStore((s) => s.threads);
  const settings = useAppStore((s) => s.settings);
  const isRootSidebarOpen = useAppStore((s) => s.isRootSidebarOpen);
  const isGitGraphOpen = useAppStore((s) => s.isGitGraphOpen);
  const getActiveModelId = useAppStore((s) => s.getActiveModelId);

  const setViewMode = useAppStore((s) => s.setViewMode);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const toggleRootSidebar = useAppStore((s) => s.toggleRootSidebar);
  const toggleGitGraph = useAppStore((s) => s.toggleGitGraph);

  const isDemo = settings.activeProvider === 'demo';
  const modelLabel = isDemo ? 'Demo' : getActiveModelId();
  const isMacElectron =
    typeof window !== 'undefined' &&
    Boolean(window.gaziDesktop?.isElectron) &&
    (window.gaziDesktop?.platform ?? 'darwin') === 'darwin';

  return (
    <header
      className={`h-12 shrink-0 border-b border-sage-hairline bg-surface flex items-center justify-between z-30 select-none ${
        isMacElectron ? 'app-drag-region pl-[84px] pr-4' : 'px-4'
      }`}
    >
      {/* Left: Session Sidebar Toggle + Brand */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => toggleRootSidebar()}
          title={isRootSidebarOpen ? '세션 목록 접기' : '세션 목록 펼치기'}
          aria-label={isRootSidebarOpen ? '세션 목록 접기' : '세션 목록 펼치기'}
          className={`app-no-drag p-1.5 rounded-pill transition-colors ${
            isRootSidebarOpen
              ? 'text-ink-secondary hover:text-ink hover:bg-sage-surface'
              : 'text-muted hover:text-ink hover:bg-sage-surface'
          }`}
        >
          <PanelLeft className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-0.5 pl-1">
          {/* 오른쪽으로 밀착시킨 아래 방향 2갈래 포크(가지) 로고 아이콘 */}
          <svg
            width="14"
            height="16"
            viewBox="3 0 13 18"
            fill="none"
            className="text-ink shrink-0 translate-x-[1px]"
            aria-hidden="true"
          >
            <path
              d="M10 2.2V6.8M10 6.8C10 9.8 6.4 9.8 6.4 12.6V15.6M10 6.8C10 9.8 13.6 9.8 13.6 12.6V15.6"
              stroke="currentColor"
              strokeWidth="1.95"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <span className="font-semibold text-sm text-ink tracking-tight">GaziGUI</span>
        </div>
      </div>

      {/* Right: Branch Graph Toggle (in Chat mode) + Mode Switcher + Settings */}
      <div className="app-no-drag flex items-center gap-2.5">
        {viewMode === 'focus' && (
          <button
            type="button"
            onClick={() => toggleGitGraph()}
            title={isGitGraphOpen ? '브랜치 그래프 접기' : '브랜치 그래프 펼치기'}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-pill border text-xs font-medium transition-colors ${
              isGitGraphOpen
                ? 'bg-sage-surface border-sage-hairline text-ink'
                : 'bg-surface border-sage-hairline text-muted hover:text-ink hover:bg-sage-subtle'
            }`}
          >
            <GitBranch className="w-3.5 h-3.5" />
            <span>브랜치 그래프</span>
          </button>
        )}

        <nav
          aria-label="뷰 전환"
          className="flex items-center gap-0.5 p-0.5 rounded-pill bg-sage-surface border border-sage-hairline"
        >
          <button
            type="button"
            onClick={() => setViewMode('canvas')}
            className={`px-3 py-1 rounded-md text-xs font-medium transition-colors ${
              viewMode === 'canvas'
                ? 'bg-accent text-on-accent shadow-2xs'
                : 'text-muted hover:text-ink'
            }`}
          >
            캔버스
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
            className={`px-3 py-1 rounded-md text-xs font-medium transition-colors disabled:opacity-40 ${
              viewMode === 'focus'
                ? 'bg-accent text-on-accent shadow-2xs'
                : 'text-muted hover:text-ink'
            }`}
          >
            채팅
          </button>
        </nav>

        <button
          type="button"
          aria-label="설정"
          title="LLM 프로바이더 및 API 키 설정"
          onClick={() => setSettingsOpen(true)}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-pill text-muted hover:text-ink hover:bg-sage-surface transition-colors"
        >
          <span className="font-mono text-[11px] max-w-[130px] truncate">{modelLabel}</span>
          <Settings className="w-4 h-4 shrink-0" />
        </button>
      </div>
    </header>
  );
};
