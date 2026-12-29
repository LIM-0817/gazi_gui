import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FolderOpen,
  Laptop,
  Layers,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Server,
  Settings,
  Trash2,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { ContextMenu } from './ContextMenu';
import { ModelBrandIcon } from './ModelBrandIcon';
import { isIMEComposing } from '../utils/ime';
import type { Project, Workspace } from '../types';

export function formatWorkspaceBadgeName(workingDir?: string): string {
  if (!workingDir) return '';
  const trimmed = workingDir.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (trimmed === '~' || trimmed === '/') return trimmed;
  const parts = trimmed.split('/');
  return parts[parts.length - 1] || trimmed;
}

interface SpaceDescriptor {
  key: string;
  label: string;
  sshHost: string | null;
  isConfiguredServer: boolean;
  subtitle?: string;
}

export const RootSidebar: React.FC = () => {
  const projects = useAppStore((s) => s.projects);
  const workspaces = useAppStore((s) => s.workspaces);
  const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId);
  const splitThreadId = useAppStore((s) => s.splitThreadId);
  const isRootSidebarOpen = useAppStore((s) => s.isRootSidebarOpen);
  const settings = useAppStore((s) => s.settings);
  const remoteCliStatus = useAppStore((s) => s.remoteCliStatus);

  const openNewChatModal = useAppStore((s) => s.openNewChatModal);
  const createWorkspace = useAppStore((s) => s.createWorkspace);
  const openCreateProjectModal = useAppStore((s) => s.openCreateProjectModal);
  const openEditProjectModal = useAppStore((s) => s.openEditProjectModal);
  const toggleProjectCollapsed = useAppStore((s) => s.toggleProjectCollapsed);
  const requestDeleteProject = useAppStore((s) => s.requestDeleteProject);
  const setAddSpaceModalOpen = useAppStore((s) => s.setAddSpaceModalOpen);
  const toggleSpaceCollapsed = useAppStore((s) => s.toggleSpaceCollapsed);
  const selectWorkspace = useAppStore((s) => s.selectWorkspace);
  const renameWorkspace = useAppStore((s) => s.renameWorkspace);
  const updateWorkspaceWorkingDir = useAppStore((s) => s.updateWorkspaceWorkingDir);
  const requestDeleteWorkspace = useAppStore((s) => s.requestDeleteWorkspace);
  const detectLocalCLIs = useAppStore((s) => s.detectLocalCLIs);
  const detectRemoteCLIsForHost = useAppStore((s) => s.detectRemoteCLIsForHost);
  const removeSSHServer = useAppStore((s) => s.removeSSHServer);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const toggleRootSidebar = useAppStore((s) => s.toggleRootSidebar);

  const closeDrawerOnMobile = () => {
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      toggleRootSidebar(false);
    }
  };

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [editingDirWsId, setEditingDirWsId] = useState<string | null>(null);
  const [editDirDraft, setEditDirDraft] = useState('');

  const [chatMenu, setChatMenu] = useState<{
    x: number;
    y: number;
    workspace: Workspace;
  } | null>(null);
  const [spaceMenu, setSpaceMenu] = useState<{
    x: number;
    y: number;
    space: SpaceDescriptor;
  } | null>(null);
  const [projectMenu, setProjectMenu] = useState<{
    x: number;
    y: number;
    project: Project;
  } | null>(null);

  const { spaces, chatsBySpaceKey, chatsByProjectId } = useMemo(() => {
    const projectIds = new Set(projects.map((p) => p.id));
    const byProject = new Map<string, Workspace[]>();
    for (const p of projects) byProject.set(p.id, []);

    const spaceWorkspaces: Workspace[] = [];
    for (const ws of workspaces) {
      if (ws.projectId && projectIds.has(ws.projectId)) {
        const arr = byProject.get(ws.projectId) ?? [];
        arr.push(ws);
        byProject.set(ws.projectId, arr);
      } else {
        spaceWorkspaces.push(ws);
      }
    }
    for (const arr of byProject.values()) {
      arr.sort((a, b) => b.updatedAt - a.updatedAt);
    }

    const sshServers = settings.sshServers ?? [];
    const list: SpaceDescriptor[] = [
      {
        key: '__local__',
        label: 'This computer',
        sshHost: null,
        isConfiguredServer: false,
      },
    ];
    const seenHosts = new Set<string>();

    for (const srv of sshServers) {
      const host = srv.alias.trim();
      if (!host || seenHosts.has(host)) continue;
      seenHosts.add(host);
      list.push({
        key: host,
        label: host,
        sshHost: host,
        isConfiguredServer: true,
        subtitle: srv.hostName
          ? `${srv.user ? `${srv.user}@` : ''}${srv.hostName}`
          : undefined,
      });
    }

    for (const ws of spaceWorkspaces) {
      const host = ws.sshHost?.trim();
      if (host && !seenHosts.has(host)) {
        seenHosts.add(host);
        list.push({
          key: host,
          label: host,
          sshHost: host,
          isConfiguredServer: false,
        });
      }
    }

    const grouped = new Map<string, Workspace[]>();
    for (const sp of list) {
      grouped.set(sp.key, []);
    }
    for (const ws of spaceWorkspaces) {
      const key = ws.sshHost?.trim() || '__local__';
      const arr = grouped.get(key) ?? [];
      arr.push(ws);
      grouped.set(key, arr);
    }
    for (const arr of grouped.values()) {
      arr.sort((a, b) => b.updatedAt - a.updatedAt);
    }

    return { spaces: list, chatsBySpaceKey: grouped, chatsByProjectId: byProject };
  }, [projects, settings.sshServers, workspaces]);

  if (!isRootSidebarOpen) return null;

  const collapsedMap = settings.collapsedSpaces ?? {};

  const handleEditWorkspaceFolder = async (ws: Workspace) => {
    const isLocal = !ws.sshHost;
    if (isLocal && window.gaziDesktop?.pickFolder) {
      const picked = await window.gaziDesktop.pickFolder();
      if (picked !== null) {
        await updateWorkspaceWorkingDir(ws.id, picked);
      }
      return;
    }
    setEditDirDraft(ws.workingDir ?? (ws.sshHost ? '~' : ''));
    setEditingDirWsId(ws.id);
  };

  const renderWorkspaceRow = (ws: Workspace) => {
    const isActive = ws.id === activeWorkspaceId;
    const isEditingTitle = editingId === ws.id;
    const isEditingDir = editingDirWsId === ws.id;
    const badgeName = formatWorkspaceBadgeName(ws.workingDir);

    if (isEditingTitle) {
      return (
        <form
          key={ws.id}
          onSubmit={(e) => {
            e.preventDefault();
            void renameWorkspace(ws.id, editDraft);
            setEditingId(null);
          }}
          className="pl-5 pr-1"
        >
          <input
            autoFocus
            value={editDraft}
            onChange={(e) => setEditDraft(e.target.value)}
            onKeyDown={(e) => {
              if (isIMEComposing(e) && e.key === 'Enter') {
                e.preventDefault();
              }
              if (e.key === 'Escape') {
                setEditingId(null);
              }
            }}
            onBlur={() => {
              void renameWorkspace(ws.id, editDraft);
              setEditingId(null);
            }}
            className="w-full rounded-pill bg-surface border border-muted px-2.5 py-1 text-[12.5px] text-ink focus:outline-none focus:border-ink"
          />
        </form>
      );
    }

    if (isEditingDir) {
      return (
        <form
          key={ws.id}
          onSubmit={(e) => {
            e.preventDefault();
            void updateWorkspaceWorkingDir(ws.id, editDirDraft);
            setEditingDirWsId(null);
          }}
          className="pl-5 pr-1"
        >
          <input
            autoFocus
            value={editDirDraft}
            placeholder={ws.sshHost ? '~/project' : '/path/to/workspace'}
            onChange={(e) => setEditDirDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setEditingDirWsId(null);
              }
            }}
            onBlur={() => {
              void updateWorkspaceWorkingDir(ws.id, editDirDraft);
              setEditingDirWsId(null);
            }}
            className="w-full rounded-pill bg-surface border border-muted px-2.5 py-1 text-[11.5px] font-mono text-ink focus:outline-none focus:border-ink"
          />
        </form>
      );
    }

    return (
      <button
        key={ws.id}
        type="button"
        onClick={() => {
          void selectWorkspace(ws.id);
          closeDrawerOnMobile();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setSpaceMenu(null);
          setProjectMenu(null);
          setChatMenu({
            x: e.clientX,
            y: e.clientY,
            workspace: ws,
          });
        }}
        className={`w-full text-left pl-5 pr-2 py-1.5 rounded-pill transition-colors flex items-center gap-1.5 min-w-0 ${
          isActive
            ? 'bg-sage-surface text-ink font-medium'
            : 'text-ink-secondary hover:bg-sage-surface/70 hover:text-ink'
        }`}
      >
        {ws.defaultProvider && ws.defaultProvider !== 'demo' && (
          <ModelBrandIcon
            provider={ws.defaultProvider}
            modelId={ws.defaultModelId || 'default'}
            className="w-3 h-3 shrink-0 opacity-85"
          />
        )}
        <span className="truncate text-[12.5px] leading-snug">{ws.title}</span>
        {badgeName && (
          <span
            title={ws.workingDir}
            className="ml-auto pl-1 text-[10px] font-mono text-muted shrink-0 max-w-[96px] truncate"
          >
            @ {badgeName}
          </span>
        )}
      </button>
    );
  };

  return (
    <>
      <div
        onClick={() => toggleRootSidebar(false)}
        aria-hidden="true"
        className="fixed inset-0 z-40 bg-black/35 backdrop-blur-2xs md:hidden"
      />
      <aside
        className={`${
          splitThreadId ? 'md:w-56' : 'md:w-64'
        } fixed inset-y-0 left-0 z-50 w-72 max-w-[82vw] shadow-2xl md:static md:inset-auto md:z-20 md:shadow-none shrink-0 h-full bg-sage-subtle border-r border-sage-hairline p-3 flex flex-col gap-3 select-none`}
      >
        <button
          type="button"
          onClick={() => {
            const activeWs = workspaces.find((w) => w.id === activeWorkspaceId);
            openNewChatModal(activeWs?.sshHost ?? null);
            closeDrawerOnMobile();
          }}
          className="btn-gazi-gradient-border w-full flex items-center gap-2 px-3 py-2 rounded-pill text-ink text-xs font-medium shadow-xs hover:shadow-sm transition-all shrink-0"
        >
          <Plus className="w-4 h-4 text-ink-secondary" />
          <span>New Chat</span>
        </button>

        <nav aria-label="Projects and Spaces" className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-7">
          {/* PROJECTS Section (Multi-Server Agent Bundles) */}
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between px-1.5 pt-0.5">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-muted">
                PROJECTS
              </span>
              <button
                type="button"
                onClick={() => {
                  openCreateProjectModal();
                  closeDrawerOnMobile();
                }}
                title="New multi-agent project"
                aria-label="New project"
                className="p-1 rounded-md text-muted hover:text-ink hover:bg-sage-surface transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>

            {projects.length === 0 ? (
              <button
                type="button"
                onClick={() => {
                  openCreateProjectModal();
                  closeDrawerOnMobile();
                }}
                className="text-left px-2.5 py-1.5 rounded-pill text-[12px] text-muted hover:text-ink hover:bg-sage-surface/70 flex items-center gap-2 transition-colors"
              >
                <Layers className="w-3.5 h-3.5 shrink-0 opacity-75" />
                <span>Bundle multi-server agents</span>
              </button>
            ) : (
              <div className="flex flex-col gap-1">
                {projects.map((proj) => {
                  const projChats = chatsByProjectId.get(proj.id) ?? [];
                  const isCollapsed = Boolean(proj.collapsed);
                  return (
                    <div key={proj.id} className="flex flex-col gap-0.5">
                      <div
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setChatMenu(null);
                          setSpaceMenu(null);
                          setProjectMenu({ x: e.clientX, y: e.clientY, project: proj });
                        }}
                        className="group flex items-center justify-between gap-1 px-1.5 py-1 rounded-pill hover:bg-sage-surface/70 transition-colors"
                      >
                        <button
                          type="button"
                          onClick={() => void toggleProjectCollapsed(proj.id)}
                          className="flex-1 min-w-0 flex items-center gap-1.5 text-left text-ink-secondary hover:text-ink"
                        >
                          {isCollapsed ? (
                            <ChevronRight className="w-3 h-3 text-muted shrink-0" />
                          ) : (
                            <ChevronDown className="w-3 h-3 text-muted shrink-0" />
                          )}
                          <Layers className="w-3.5 h-3.5 text-ink-secondary shrink-0" />
                          <span className="text-[12.5px] font-medium truncate">{proj.name}</span>
                          <span className="ml-auto flex items-center gap-0.5 shrink-0 pr-0.5">
                            {proj.agents.slice(0, 3).map((a) => (
                              <ModelBrandIcon
                                key={a.id}
                                provider={a.provider}
                                modelId={a.modelId || ''}
                                className="w-2.5 h-2.5 opacity-80"
                              />
                            ))}
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void createWorkspace(undefined, undefined, { projectId: proj.id });
                            closeDrawerOnMobile();
                          }}
                          title={`New canvas in ${proj.name}`}
                          aria-label={`New canvas in ${proj.name}`}
                          className="opacity-0 group-hover:opacity-100 p-1 rounded-md text-muted hover:text-ink hover:bg-sage-surface transition-all shrink-0"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>

                      {!isCollapsed && (
                        <div className="flex flex-col gap-0.5">
                          {projChats.length > 0 ? (
                            projChats.map((ws) => {
                              const isActive = ws.id === activeWorkspaceId;
                              return (
                                <button
                                  key={ws.id}
                                  type="button"
                                  onClick={() => {
                                    void selectWorkspace(ws.id);
                                    closeDrawerOnMobile();
                                  }}
                                  onContextMenu={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    setSpaceMenu(null);
                                    setProjectMenu(null);
                                    setChatMenu({ x: e.clientX, y: e.clientY, workspace: ws });
                                  }}
                                  className={`w-full text-left pl-5 pr-2 py-1.5 rounded-pill transition-colors flex items-center justify-between gap-1.5 min-w-0 ${
                                    isActive
                                      ? 'bg-sage-surface text-ink font-medium'
                                      : 'text-ink-secondary hover:bg-sage-surface/70 hover:text-ink'
                                  }`}
                                >
                                  <span className="truncate text-[12.5px] leading-snug">
                                    {ws.title}
                                  </span>
                                  <span className="text-[10px] font-mono text-muted shrink-0">
                                    {proj.agents.length} agents
                                  </span>
                                </button>
                              );
                            })
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                void createWorkspace(undefined, undefined, { projectId: proj.id });
                                closeDrawerOnMobile();
                              }}
                              className="text-left pl-6 pr-2 py-1 text-[11px] text-muted-light hover:text-muted transition-colors"
                            >
                              Start project canvas
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* SPACES Section */}
          <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between px-1.5 pt-0.5">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-muted">
              SPACES
            </span>
            <button
              type="button"
              onClick={() => {
                setAddSpaceModalOpen(true);
                closeDrawerOnMobile();
              }}
              title="Add SSH server from ~/.ssh/config"
              aria-label="Add SSH server"
              className="p-1 rounded-md text-muted hover:text-ink hover:bg-sage-surface transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex flex-col gap-1.5">
            {spaces.map((space) => {
              const spaceChats = chatsBySpaceKey.get(space.key) ?? [];
              const isCollapsed = Boolean(collapsedMap[space.key]);
              const remoteMeta = space.sshHost ? remoteCliStatus[space.sshHost] : null;

              return (
                <div key={space.key} className="flex flex-col gap-0.5">
                  <div
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setChatMenu(null);
                      setSpaceMenu({ x: e.clientX, y: e.clientY, space });
                    }}
                    className="group flex items-center justify-between gap-1 px-1.5 py-1 rounded-pill hover:bg-sage-surface/70 transition-colors"
                  >
                    <button
                      type="button"
                      onClick={() => toggleSpaceCollapsed(space.key)}
                      title={space.subtitle ? `${space.label} (${space.subtitle})` : space.label}
                      className="flex-1 min-w-0 flex items-center gap-1.5 text-left text-ink-secondary hover:text-ink"
                    >
                      {isCollapsed ? (
                        <ChevronRight className="w-3 h-3 text-muted shrink-0" />
                      ) : (
                        <ChevronDown className="w-3 h-3 text-muted shrink-0" />
                      )}
                      {space.sshHost ? (
                        <Server className="w-3.5 h-3.5 text-ink-secondary shrink-0" />
                      ) : (
                        <Laptop className="w-3.5 h-3.5 text-ink-secondary shrink-0" />
                      )}
                      <span className="text-[12.5px] font-medium truncate">
                        {space.label}
                      </span>
                      {remoteMeta?.loading && (
                        <Loader2 className="w-2.5 h-2.5 text-muted animate-spin shrink-0" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openNewChatModal(space.sshHost, { lockSpace: true });
                        closeDrawerOnMobile();
                      }}
                      title={`New chat in ${space.label}`}
                      aria-label={`New chat in ${space.label}`}
                      className="opacity-0 group-hover:opacity-100 p-1 rounded-md text-muted hover:text-ink hover:bg-sage-surface transition-all shrink-0"
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                  </div>

                  {!isCollapsed && (
                    <div className="flex flex-col gap-0.5">
                      {spaceChats.length > 0 ? (
                        spaceChats.map((ws) => renderWorkspaceRow(ws))
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            openNewChatModal(space.sshHost, { lockSpace: true });
                            closeDrawerOnMobile();
                          }}
                          className="text-left pl-6 pr-2 py-1 text-[11px] text-muted-light hover:text-muted transition-colors"
                        >
                          No chats yet
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          </div>
        </nav>

        <div className="pt-2 border-t border-sage-hairline shrink-0">
          <button
            type="button"
            onClick={() => {
              setSettingsOpen(true);
              closeDrawerOnMobile();
            }}
            title="Settings (⌘,)"
            aria-label="Settings"
            className="w-full flex items-center gap-2 px-3 py-2 rounded-pill text-ink-secondary hover:text-ink hover:bg-sage-surface text-xs font-medium transition-colors"
          >
            <Settings className="w-4 h-4 shrink-0" />
            <span>Settings</span>
          </button>
        </div>

        {projectMenu && (
          <ContextMenu
            x={projectMenu.x}
            y={projectMenu.y}
            onClose={() => setProjectMenu(null)}
            items={[
              {
                id: 'proj-new-canvas',
                label: 'New Project Canvas',
                icon: <Plus className="w-3.5 h-3.5 text-ink" />,
                onClick: () =>
                  void createWorkspace(undefined, undefined, {
                    projectId: projectMenu.project.id,
                  }),
              },
              {
                id: 'proj-edit',
                label: 'Edit project & agents',
                icon: <Pencil className="w-3.5 h-3.5 text-muted" />,
                onClick: () => openEditProjectModal(projectMenu.project.id),
              },
              {
                id: 'proj-delete',
                label: 'Delete project',
                danger: true,
                dividerBefore: true,
                icon: <Trash2 className="w-3.5 h-3.5 text-danger" />,
                onClick: () => requestDeleteProject(projectMenu.project.id),
              },
            ]}
          />
        )}

        {spaceMenu && (
          <ContextMenu
            x={spaceMenu.x}
            y={spaceMenu.y}
            onClose={() => setSpaceMenu(null)}
            items={[
              {
                id: 'space-new-chat',
                label: 'New Chat',
                icon: <Plus className="w-3.5 h-3.5 text-ink" />,
                onClick: () => openNewChatModal(spaceMenu.space.sshHost, { lockSpace: true }),
              },
              {
                id: 'space-scan-clis',
                label: 'Scan Code Agents',
                icon: <RefreshCw className="w-3.5 h-3.5 text-muted" />,
                onClick: () => {
                  if (spaceMenu.space.sshHost) {
                    void detectRemoteCLIsForHost(spaceMenu.space.sshHost);
                  } else {
                    void detectLocalCLIs();
                  }
                },
              },
              ...(spaceMenu.space.sshHost && spaceMenu.space.isConfiguredServer
                ? [
                    {
                      id: 'space-remove',
                      label: 'Remove space',
                      danger: true,
                      dividerBefore: true,
                      icon: <Trash2 className="w-3.5 h-3.5 text-danger" />,
                      onClick: () => removeSSHServer(spaceMenu.space.sshHost!),
                    },
                  ]
                : []),
            ]}
          />
        )}

        {chatMenu && (
          <ContextMenu
            x={chatMenu.x}
            y={chatMenu.y}
            onClose={() => setChatMenu(null)}
            items={[
              {
                id: 'rename',
                label: 'Rename',
                icon: <Pencil className="w-3.5 h-3.5 text-muted" />,
                onClick: () => {
                  setEditDraft(chatMenu.workspace.title);
                  setEditingId(chatMenu.workspace.id);
                },
              },
              ...(!chatMenu.workspace.projectId ? [{
                id: 'workspace-dir',
                label: 'Set workspace folder',
                icon: <FolderOpen className="w-3.5 h-3.5 text-muted" />,
                onClick: () => void handleEditWorkspaceFolder(chatMenu.workspace),
              }] : []),
              {
                id: 'delete',
                label: 'Delete',
                danger: true,
                dividerBefore: true,
                icon: <Trash2 className="w-3.5 h-3.5 text-danger" />,
                onClick: () => {
                  requestDeleteWorkspace(chatMenu.workspace.id);
                },
              },
            ]}
          />
        )}
      </aside>
    </>
  );
};
