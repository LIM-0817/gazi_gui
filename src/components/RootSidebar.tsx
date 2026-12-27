import React, { useState } from 'react';
import { Pencil, Plus, Settings, Trash2 } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { ContextMenu } from './ContextMenu';
import { isIMEComposing } from '../utils/ime';

export const RootSidebar: React.FC = () => {
  const workspaces = useAppStore((s) => s.workspaces);
  const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId);
  const splitThreadId = useAppStore((s) => s.splitThreadId);
  const isRootSidebarOpen = useAppStore((s) => s.isRootSidebarOpen);

  const createWorkspace = useAppStore((s) => s.createWorkspace);
  const selectWorkspace = useAppStore((s) => s.selectWorkspace);
  const renameWorkspace = useAppStore((s) => s.renameWorkspace);
  const deleteWorkspace = useAppStore((s) => s.deleteWorkspace);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    workspaceId: string;
    title: string;
  } | null>(null);

  if (!isRootSidebarOpen) return null;

  return (
    <aside
      className={`${
        splitThreadId ? 'w-52' : 'w-60'
      } shrink-0 h-full bg-sage-subtle border-r border-sage-hairline p-3 flex flex-col gap-3 z-20 select-none`}
    >
      <button
        type="button"
        onClick={() => void createWorkspace()}
        className="w-full flex items-center gap-2 px-3 py-2 rounded-pill border border-sage-hairline bg-surface hover:bg-sage-surface text-ink text-xs font-medium shadow-xs hover:shadow-sm transition-all"
      >
        <Plus className="w-4 h-4 text-ink-secondary" />
        <span>New Chat</span>
      </button>

      <nav aria-label="Chat list" className="flex-1 overflow-y-auto flex flex-col gap-0.5">
        {workspaces.map((ws) => {
          const isActive = ws.id === activeWorkspaceId;
          const isEditing = editingId === ws.id;

          if (isEditing) {
            return (
              <form
                key={ws.id}
                onSubmit={(e) => {
                  e.preventDefault();
                  void renameWorkspace(ws.id, editDraft);
                  setEditingId(null);
                }}
                className="px-1"
              >
                <input
                  autoFocus
                  value={editDraft}
                  onChange={(e) => setEditDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (isIMEComposing(e) && e.key === 'Enter') {
                      e.preventDefault();
                    }
                  }}
                  onBlur={() => {
                    void renameWorkspace(ws.id, editDraft);
                    setEditingId(null);
                  }}
                  className="w-full rounded-pill bg-surface border border-muted px-2.5 py-1.5 text-[13px] text-ink focus:outline-none focus:border-ink"
                />
              </form>
            );
          }

          return (
            <button
              key={ws.id}
              type="button"
              onClick={() => void selectWorkspace(ws.id)}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setContextMenu({
                  x: e.clientX,
                  y: e.clientY,
                  workspaceId: ws.id,
                  title: ws.title,
                });
              }}
              title={ws.title}
              className={`w-full text-left px-3 py-2 rounded-pill text-[13px] truncate transition-colors ${
                isActive
                  ? 'bg-accent-tint text-accent-ink font-medium'
                  : 'text-ink-secondary hover:bg-sage-surface/70 font-normal'
              }`}
            >
              {ws.title}
            </button>
          );
        })}
      </nav>

      <div className="pt-2 border-t border-sage-hairline">
        <button
          type="button"
          onClick={() => setSettingsOpen(true)}
          title="Settings (⌘,)"
          aria-label="Settings"
          className="w-full flex items-center gap-2 px-3 py-2 rounded-pill text-ink-secondary hover:text-ink hover:bg-sage-surface text-xs font-medium transition-colors"
        >
          <Settings className="w-4 h-4 shrink-0" />
          <span>Settings</span>
        </button>
      </div>

      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          onClose={() => setContextMenu(null)}
          items={[
            {
              id: 'rename',
              label: 'Rename',
              icon: <Pencil className="w-3.5 h-3.5 text-muted" />,
              onClick: () => {
                setEditDraft(contextMenu.title);
                setEditingId(contextMenu.workspaceId);
              },
            },
            {
              id: 'delete',
              label: 'Delete',
              danger: true,
              dividerBefore: true,
              icon: <Trash2 className="w-3.5 h-3.5 text-danger" />,
              onClick: () => {
                void deleteWorkspace(contextMenu.workspaceId);
              },
            },
          ]}
        />
      )}
    </aside>
  );
};
