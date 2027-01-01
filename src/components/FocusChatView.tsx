import React, { useMemo, useState } from 'react';
import {
  FolderTree,
  GitBranch,
  MessageSquare,
  Workflow,
  X,
} from 'lucide-react';
import { resolveThreadTarget, useAppStore } from '../store/useAppStore';
import { PROVIDER_MODELS } from '../llm/streaming';
import { ThreadChatColumn } from './ThreadChatColumn';
import { GitBranchTreeSidebar } from './GitBranchTreeSidebar';
import { CanvasView } from './CanvasView';
import { WorkspaceFileExplorer } from './WorkspaceFileExplorer';

type PaneViewMode = 'chat' | 'canvas';

interface SplitPaneToolbarProps {
  title: string;
  subtitle?: string;
  mode: PaneViewMode;
  isGraphOpen: boolean;
  isExplorerOpen: boolean;
  elevated?: boolean;
  onToggleGraph: () => void;
  onChangeMode: (mode: PaneViewMode) => void;
  onToggleExplorer: () => void;
  onClosePane?: () => void;
}

const SplitPaneToolbar: React.FC<SplitPaneToolbarProps> = ({
  title,
  subtitle,
  mode,
  isGraphOpen,
  isExplorerOpen,
  elevated = false,
  onToggleGraph,
  onChangeMode,
  onToggleExplorer,
  onClosePane,
}) => (
  <div
    className={`${
      elevated ? 'h-12 app-drag-region bg-surface' : 'h-10 bg-surface'
    } px-3 border-b border-sage-hairline flex items-center justify-between gap-2 shrink-0 select-none`}
  >
    <div className="app-no-drag flex items-center gap-1.5 min-w-0">
      <span className="text-xs font-semibold text-ink truncate">{title}</span>
      {subtitle && (
        <span className="text-[11px] text-muted truncate hidden xl:inline">
          · {subtitle}
        </span>
      )}
    </div>

    <div className="app-no-drag flex items-center gap-2 shrink-0">
      {mode === 'chat' && (
        <button
          type="button"
          onClick={onToggleGraph}
          title={isGraphOpen ? 'Collapse graph' : 'Expand graph'}
          aria-label={isGraphOpen ? 'Collapse graph' : 'Expand graph'}
          className={`p-1.5 rounded-pill border transition-colors cursor-pointer ${
            isGraphOpen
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
          onClick={() => onChangeMode('canvas')}
          title="Canvas"
          aria-label="Canvas view"
          className={`px-2.5 py-1 rounded-md flex items-center justify-center transition-colors cursor-pointer ${
            mode === 'canvas'
              ? 'bg-accent text-on-accent shadow-2xs'
              : 'text-muted hover:text-ink'
          }`}
        >
          <Workflow className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => onChangeMode('chat')}
          title="Chat"
          aria-label="Chat view"
          className={`px-2.5 py-1 rounded-md flex items-center justify-center transition-colors cursor-pointer ${
            mode === 'chat'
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
        onClick={onToggleExplorer}
        title={isExplorerOpen ? 'Collapse workspace files' : 'Expand workspace files'}
        aria-label={isExplorerOpen ? 'Collapse workspace files' : 'Expand workspace files'}
        className={`p-1.5 rounded-pill border transition-colors cursor-pointer ${
          isExplorerOpen
            ? 'bg-sage-surface border-sage-hairline text-ink'
            : 'bg-surface border-transparent text-ink-secondary hover:text-ink hover:bg-sage-surface'
        }`}
      >
        <FolderTree className="w-4 h-4" />
      </button>

      {onClosePane && (
        <button
          type="button"
          onClick={onClosePane}
          title="Close pane"
          aria-label="Close pane"
          className="p-1.5 rounded-pill text-muted hover:text-ink hover:bg-sage-surface transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      )}
    </div>
  </div>
);

export const FocusChatView: React.FC = () => {
  const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId);
  const workspaces = useAppStore((s) => s.workspaces);
  const threads = useAppStore((s) => s.threads);
  const turns = useAppStore((s) => s.turns);
  const settings = useAppStore((s) => s.settings);
  const activeThreadId = useAppStore((s) => s.activeThreadId);
  const splitThreadId = useAppStore((s) => s.splitThreadId);
  const splitWorkspaceId = useAppStore((s) => s.splitWorkspaceId);
  const splitThreads = useAppStore((s) => s.splitThreads);
  const splitTurns = useAppStore((s) => s.splitTurns);
  const isGitGraphOpen = useAppStore((s) => s.isGitGraphOpen);
  const isRootSidebarOpen = useAppStore((s) => s.isRootSidebarOpen);

  const setActiveThreadId = useAppStore((s) => s.setActiveThreadId);
  const setSplitThreadId = useAppStore((s) => s.setSplitThreadId);
  const closeSplitView = useAppStore((s) => s.closeSplitView);
  const promoteSplitToPrimary = useAppStore((s) => s.promoteSplitToPrimary);
  const openNewChatModal = useAppStore((s) => s.openNewChatModal);

  const [leftGraphOpen, setLeftGraphOpen] = useState(true);
  const [rightGraphOpen, setRightGraphOpen] = useState(true);
  const [leftMode, setLeftMode] = useState<PaneViewMode>('chat');
  const [rightMode, setRightMode] = useState<PaneViewMode>('chat');
  const [leftExplorerOpen, setLeftExplorerOpen] = useState(false);
  const [rightExplorerOpen, setRightExplorerOpen] = useState(false);

  const currentId = activeThreadId ?? threads[0]?.id ?? null;
  const isIndependentSplit = Boolean(
    splitWorkspaceId && splitWorkspaceId !== activeWorkspaceId && splitThreadId
  );
  const isSameWorkspaceSplit = Boolean(
    !isIndependentSplit && splitThreadId && splitThreadId !== currentId
  );
  const isSplitActive = isIndependentSplit || isSameWorkspaceSplit;

  const leftHeaderMeta = useMemo(() => {
    const ws = workspaces.find((w) => w.id === activeWorkspaceId);
    const th = threads.find((t) => t.id === currentId);
    const isSquad = ws?.kind === 'squad' || threads.filter((t) => t.parentThreadId === null).length > 1;
    if (isSquad && th) {
      const target = resolveThreadTarget(th, ws, turns, settings);
      return {
        title: PROVIDER_MODELS[target.provider]?.label ?? target.provider,
        subtitle: target.sshHost || 'This computer',
      };
    }
    return { title: ws?.title ?? th?.title ?? 'Chat', subtitle: undefined };
  }, [workspaces, activeWorkspaceId, threads, turns, settings, currentId]);

  const rightWorkspaceId = isIndependentSplit ? splitWorkspaceId : activeWorkspaceId;
  const rightHeaderMeta = useMemo(() => {
    const ws = workspaces.find((w) => w.id === rightWorkspaceId);
    const poolThreads = isIndependentSplit ? splitThreads : threads;
    const poolTurns = isIndependentSplit ? splitTurns : turns;
    const th = poolThreads.find((t) => t.id === splitThreadId);
    const isSquad = ws?.kind === 'squad' || poolThreads.filter((t) => t.parentThreadId === null).length > 1;
    if (isSquad && th) {
      const target = resolveThreadTarget(th, ws, poolTurns, settings);
      return {
        title: PROVIDER_MODELS[target.provider]?.label ?? target.provider,
        subtitle: target.sshHost || 'This computer',
      };
    }
    return { title: ws?.title ?? th?.title ?? 'Chat', subtitle: undefined };
  }, [
    workspaces,
    rightWorkspaceId,
    isIndependentSplit,
    splitThreads,
    splitTurns,
    threads,
    turns,
    settings,
    splitThreadId,
  ]);

  if (!currentId) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-3 bg-surface text-muted">
        <p className="text-sm">No session selected</p>
        <button
          onClick={() => openNewChatModal(null)}
          className="px-4 py-2 rounded-pill bg-accent text-on-accent text-xs font-semibold"
        >
          New Chat
        </button>
      </div>
    );
  }

  // Single-pane Focus Chat (no split active)
  if (!isSplitActive || !splitThreadId || !rightWorkspaceId) {
    return (
      <div className="flex-1 flex h-full min-w-0 overflow-hidden bg-surface">
        {isGitGraphOpen && <GitBranchTreeSidebar currentThreadId={currentId} />}
        <ThreadChatColumn key={currentId} threadId={currentId} />
      </div>
    );
  }

  // Same-Squad / Same-Workspace Split:
  // [Graph 1 | Graph 2 (side-by-side, separated by vertical line)] | [Chat 1 (with toolbar + Explorer)] | [Chat 2 (with toolbar + Explorer)]
  if (isSameWorkspaceSplit && splitThreadId) {
    const showLeftSquadGraph = leftGraphOpen && leftMode === 'chat';
    const showRightSquadGraph = rightGraphOpen && rightMode === 'chat';

    return (
      <div
        data-split-view-active="true"
        data-squad-split-view="true"
        className="flex-1 flex h-full min-w-0 overflow-hidden bg-surface"
      >
        {(showLeftSquadGraph || showRightSquadGraph) && (
          <div className="flex h-full shrink-0 overflow-hidden">
            {showLeftSquadGraph && (
              <GitBranchTreeSidebar
                currentThreadId={currentId}
                headerLabel={leftHeaderMeta.title}
                compactWidth={showLeftSquadGraph && showRightSquadGraph}
                onCloseGraphOverride={() => setLeftGraphOpen(false)}
              />
            )}
            {showRightSquadGraph && (
              <GitBranchTreeSidebar
                currentThreadId={splitThreadId}
                workspaceIdOverride={activeWorkspaceId}
                isSplitGraph
                headerLabel={rightHeaderMeta.title}
                compactWidth={showLeftSquadGraph && showRightSquadGraph}
                onCloseGraphOverride={() => setRightGraphOpen(false)}
              />
            )}
          </div>
        )}

        {/* Left Squad Agent Pane */}
        <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
          <SplitPaneToolbar
            title={leftHeaderMeta.title}
            subtitle={leftHeaderMeta.subtitle}
            mode={leftMode}
            isGraphOpen={leftGraphOpen}
            isExplorerOpen={leftExplorerOpen}
            elevated={isRootSidebarOpen}
            onToggleGraph={() => setLeftGraphOpen((v) => !v)}
            onChangeMode={setLeftMode}
            onToggleExplorer={() => setLeftExplorerOpen((v) => !v)}
            onClosePane={() => {
              void promoteSplitToPrimary();
            }}
          />
          <div className="flex-1 flex min-h-0 min-w-0 overflow-hidden relative">
            {leftMode === 'canvas' ? (
              <CanvasView
                key={`left_canvas_${activeWorkspaceId}`}
                workspaceIdOverride={activeWorkspaceId}
                onOpenThreadOverride={(tid, turnId) => {
                  setActiveThreadId(tid, turnId);
                  setLeftMode('chat');
                }}
              />
            ) : (
              <ThreadChatColumn key={currentId} threadId={currentId} hideSplitOverlay />
            )}
            <WorkspaceFileExplorer
              workspaceIdOverride={activeWorkspaceId}
              threadIdOverride={currentId}
              isOpenOverride={leftExplorerOpen}
              onCloseOverride={() => setLeftExplorerOpen(false)}
            />
          </div>
        </div>

        {/* Right Squad Agent Pane */}
        <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden border-l border-sage-hairline">
          <SplitPaneToolbar
            title={rightHeaderMeta.title}
            subtitle={rightHeaderMeta.subtitle}
            mode={rightMode}
            isGraphOpen={rightGraphOpen}
            isExplorerOpen={rightExplorerOpen}
            elevated={isRootSidebarOpen}
            onToggleGraph={() => setRightGraphOpen((v) => !v)}
            onChangeMode={setRightMode}
            onToggleExplorer={() => setRightExplorerOpen((v) => !v)}
            onClosePane={closeSplitView}
          />
          <div className="flex-1 flex min-h-0 min-w-0 overflow-hidden relative">
            {rightMode === 'canvas' ? (
              <CanvasView
                key={`right_canvas_${activeWorkspaceId}`}
                workspaceIdOverride={activeWorkspaceId}
                onOpenThreadOverride={(tid) => {
                  setSplitThreadId(tid);
                  setRightMode('chat');
                }}
              />
            ) : (
              <ThreadChatColumn
                key={`${activeWorkspaceId}:${splitThreadId}`}
                threadId={splitThreadId}
                workspaceIdOverride={activeWorkspaceId}
                isSplitPane
                hideSplitOverlay
              />
            )}
            <WorkspaceFileExplorer
              workspaceIdOverride={activeWorkspaceId}
              threadIdOverride={splitThreadId}
              isOpenOverride={rightExplorerOpen}
              onCloseOverride={() => setRightExplorerOpen(false)}
            />
          </div>
        </div>
      </div>
    );
  }

  // Independent Two-Chat Split:
  // Left Pane:  [Toolbar] + [Graph 1 | Chat 1 or Canvas 1 | Explorer 1]
  // Right Pane: [Toolbar] + [Graph 2 | Chat 2 or Canvas 2 | Explorer 2]
  return (
    <div
      data-split-view-active="true"
      className="flex-1 flex h-full min-w-0 overflow-hidden bg-surface"
    >
      {/* Left Pane */}
      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
        <SplitPaneToolbar
          title={leftHeaderMeta.title}
          subtitle={leftHeaderMeta.subtitle}
          mode={leftMode}
          isGraphOpen={leftGraphOpen}
          isExplorerOpen={leftExplorerOpen}
          elevated={isRootSidebarOpen}
          onToggleGraph={() => setLeftGraphOpen((v) => !v)}
          onChangeMode={setLeftMode}
          onToggleExplorer={() => setLeftExplorerOpen((v) => !v)}
          onClosePane={() => {
            void promoteSplitToPrimary();
          }}
        />
        <div className="flex-1 flex min-h-0 min-w-0 overflow-hidden relative">
          {leftMode === 'canvas' ? (
            <CanvasView
              key={`left_canvas_${activeWorkspaceId}`}
              workspaceIdOverride={activeWorkspaceId}
              onOpenThreadOverride={(tid, turnId) => {
                setActiveThreadId(tid, turnId);
                setLeftMode('chat');
              }}
            />
          ) : (
            <>
              {leftGraphOpen && (
                <GitBranchTreeSidebar
                  currentThreadId={currentId}
                  onCloseGraphOverride={() => setLeftGraphOpen(false)}
                />
              )}
              <ThreadChatColumn key={currentId} threadId={currentId} hideSplitOverlay />
            </>
          )}
          <WorkspaceFileExplorer
            workspaceIdOverride={activeWorkspaceId}
            threadIdOverride={currentId}
            isOpenOverride={leftExplorerOpen}
            onCloseOverride={() => setLeftExplorerOpen(false)}
          />
        </div>
      </div>

      {/* Right Pane (separated by crisp vertical divider) */}
      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden border-l border-sage-hairline">
        <SplitPaneToolbar
          title={rightHeaderMeta.title}
          subtitle={rightHeaderMeta.subtitle}
          mode={rightMode}
          isGraphOpen={rightGraphOpen}
          isExplorerOpen={rightExplorerOpen}
          elevated={isRootSidebarOpen}
          onToggleGraph={() => setRightGraphOpen((v) => !v)}
          onChangeMode={setRightMode}
          onToggleExplorer={() => setRightExplorerOpen((v) => !v)}
          onClosePane={closeSplitView}
        />
        <div className="flex-1 flex min-h-0 min-w-0 overflow-hidden relative">
          {rightMode === 'canvas' ? (
            <CanvasView
              key={`right_canvas_${rightWorkspaceId}`}
              workspaceIdOverride={rightWorkspaceId}
              onOpenThreadOverride={(tid) => {
                setSplitThreadId(tid);
                setRightMode('chat');
              }}
            />
          ) : (
            <>
              {rightGraphOpen && (
                <GitBranchTreeSidebar
                  currentThreadId={splitThreadId}
                  workspaceIdOverride={rightWorkspaceId}
                  isSplitGraph
                  onCloseGraphOverride={() => setRightGraphOpen(false)}
                />
              )}
              <ThreadChatColumn
                key={`${rightWorkspaceId}:${splitThreadId}`}
                threadId={splitThreadId}
                workspaceIdOverride={rightWorkspaceId}
                isSplitPane
                hideSplitOverlay
              />
            </>
          )}
          <WorkspaceFileExplorer
            workspaceIdOverride={rightWorkspaceId}
            threadIdOverride={splitThreadId}
            isOpenOverride={rightExplorerOpen}
            onCloseOverride={() => setRightExplorerOpen(false)}
          />
        </div>
      </div>
    </div>
  );
};
