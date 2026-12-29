import React from 'react';
import { useAppStore } from '../store/useAppStore';
import { ThreadChatColumn } from './ThreadChatColumn';
import { GitBranchTreeSidebar } from './GitBranchTreeSidebar';

export const FocusChatView: React.FC = () => {
  const threads = useAppStore((s) => s.threads);
  const activeThreadId = useAppStore((s) => s.activeThreadId);
  const splitThreadId = useAppStore((s) => s.splitThreadId);
  const isGitGraphOpen = useAppStore((s) => s.isGitGraphOpen);

  const setActiveThreadId = useAppStore((s) => s.setActiveThreadId);
  const setSplitThreadId = useAppStore((s) => s.setSplitThreadId);
  const openNewChatModal = useAppStore((s) => s.openNewChatModal);

  const currentId = activeThreadId ?? threads[0]?.id ?? null;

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

  return (
    <div className="flex-1 flex h-full min-w-0 overflow-hidden bg-surface">
      {/* Slim VS Code-style Git Branch Graph (collapsible) */}
      {isGitGraphOpen && <GitBranchTreeSidebar currentThreadId={currentId} />}

      {/* Distraction-free Primary Chat Column */}
      <ThreadChatColumn key={currentId} threadId={currentId} />

      {/* Optional Right-hand Split Sub-thread Column */}
      {splitThreadId && splitThreadId !== currentId && (
        <div className="fixed inset-0 z-30 md:static md:inset-auto md:z-auto md:w-[46%] md:max-w-[680px] md:min-w-[340px] border-l border-sage-hairline flex flex-col h-full bg-surface">
          <ThreadChatColumn
            key={splitThreadId}
            threadId={splitThreadId}
            isSplitPane
            onCloseSplit={() => setSplitThreadId(null)}
            onPromoteSplitToPrimary={(id) => {
              setActiveThreadId(id);
              setSplitThreadId(null);
            }}
          />
        </div>
      )}
    </div>
  );
};
