import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Columns2,
  Folder,
  FolderOpen,
  FolderOutput,
  Laptop,
  Loader2,
  MessageSquarePlus,
  Pencil,
  Plus,
  RefreshCw,
  Server,
  Settings,
  Trash2,
} from 'lucide-react';
import { getRootAncestorId, useAppStore, type WorkspaceRootAgentMeta } from '../store/useAppStore';
import { PROVIDER_MODELS } from '../llm/streaming';
import { ContextMenu } from './ContextMenu';
import { GaziForkIcon, ModelBrandIcon, SquadRobotsIcon } from './ModelBrandIcon';
import { isIMEComposing } from '../utils/ime';
import type { Project, Workspace } from '../types';

const DEFAULT_SIDEBAR_WIDTH = 272;
const MIN_SIDEBAR_WIDTH = 196;
const MAX_SIDEBAR_WIDTH = 480;

function clampSidebarWidth(width?: number): number {
  if (typeof width !== 'number' || !Number.isFinite(width)) return DEFAULT_SIDEBAR_WIDTH;
  return Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, Math.round(width)));
}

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
  const workspaceMeta = useAppStore((s) => s.workspaceMeta);
  const runningWorkspaceIds = useAppStore((s) => s.runningWorkspaceIds);
  const awaitingWorkspaceIds = useAppStore((s) => s.awaitingWorkspaceIds);
  const completedWorkspaceIds = useAppStore((s) => s.completedWorkspaceIds);
  const runningRootThreadIds = useAppStore((s) => s.runningRootThreadIds);
  const awaitingRootThreadIds = useAppStore((s) => s.awaitingRootThreadIds);
  const completedRootThreadIds = useAppStore((s) => s.completedRootThreadIds);
  const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId);
  const activeThreadId = useAppStore((s) => s.activeThreadId);
  const viewMode = useAppStore((s) => s.viewMode);
  const threads = useAppStore((s) => s.threads);
  const turns = useAppStore((s) => s.turns);
  const isRootSidebarOpen = useAppStore((s) => s.isRootSidebarOpen);
  const settings = useAppStore((s) => s.settings);
  const remoteCliStatus = useAppStore((s) => s.remoteCliStatus);

  const openNewChatModal = useAppStore((s) => s.openNewChatModal);
  const openCreateProjectModal = useAppStore((s) => s.openCreateProjectModal);
  const openEditProjectModal = useAppStore((s) => s.openEditProjectModal);
  const openCreateSquadModal = useAppStore((s) => s.openCreateSquadModal);
  const openAddAgentToSquadModal = useAppStore((s) => s.openAddAgentToSquadModal);
  const moveWorkspaceToProject = useAppStore((s) => s.moveWorkspaceToProject);
  const toggleProjectCollapsed = useAppStore((s) => s.toggleProjectCollapsed);
  const requestDeleteProject = useAppStore((s) => s.requestDeleteProject);
  const setAddSpaceModalOpen = useAppStore((s) => s.setAddSpaceModalOpen);
  const toggleSpaceCollapsed = useAppStore((s) => s.toggleSpaceCollapsed);
  const selectWorkspace = useAppStore((s) => s.selectWorkspace);
  const selectProjectAgentZone = useAppStore((s) => s.selectProjectAgentZone);
  const openInSplitView = useAppStore((s) => s.openInSplitView);
  const renameWorkspace = useAppStore((s) => s.renameWorkspace);
  const updateWorkspaceWorkingDir = useAppStore((s) => s.updateWorkspaceWorkingDir);
  const requestDeleteWorkspace = useAppStore((s) => s.requestDeleteWorkspace);
  const requestRemoveSquadAgent = useAppStore((s) => s.requestRemoveSquadAgent);
  const detectLocalCLIs = useAppStore((s) => s.detectLocalCLIs);
  const detectRemoteCLIsForHost = useAppStore((s) => s.detectRemoteCLIsForHost);
  const removeSSHServer = useAppStore((s) => s.removeSSHServer);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const toggleRootSidebar = useAppStore((s) => s.toggleRootSidebar);
  const updateSettings = useAppStore((s) => s.updateSettings);

  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

  const effectiveSidebarWidth = clampSidebarWidth(dragWidth ?? settings.rootSidebarWidth);

  const handleResizePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      const startX = e.clientX;
      const startWidth = clampSidebarWidth(settings.rootSidebarWidth);
      let latestWidth = startWidth;
      setDragWidth(startWidth);

      const prevCursor = document.body.style.cursor;
      const prevUserSelect = document.body.style.userSelect;
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';

      const onMove = (ev: PointerEvent) => {
        latestWidth = clampSidebarWidth(startWidth + (ev.clientX - startX));
        setDragWidth(latestWidth);
      };

      const cleanup = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevUserSelect;
        dragCleanupRef.current = null;
      };

      const onUp = () => {
        cleanup();
        setDragWidth(null);
        updateSettings({ rootSidebarWidth: latestWidth });
      };

      dragCleanupRef.current = cleanup;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [settings.rootSidebarWidth, updateSettings]
  );

  const closeDrawerOnMobile = () => {
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      toggleRootSidebar(false);
    }
  };

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [editingDirWsId, setEditingDirWsId] = useState<string | null>(null);
  const [editDirDraft, setEditDirDraft] = useState('');
  const [toggledSquadWsIds, setToggledSquadWsIds] = useState<Record<string, boolean>>({});
  const [draggingWorkspaceId, setDraggingWorkspaceId] = useState<string | null>(null);
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);

  const [projectAddPopover, setProjectAddPopover] = useState<{
    x: number;
    y: number;
    projectId: string;
  } | null>(null);
  const projectAddPopoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!projectAddPopover) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (
        projectAddPopoverRef.current &&
        !projectAddPopoverRef.current.contains(e.target as Node)
      ) {
        setProjectAddPopover(null);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setProjectAddPopover(null);
      }
    };
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [projectAddPopover]);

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
  const [agentMenu, setAgentMenu] = useState<{
    x: number;
    y: number;
    workspace: Workspace;
    rootThreadId: string;
    rootCount: number;
  } | null>(null);

  const activeZoneRootId = useMemo(() => {
    if (!activeWorkspaceId || !activeThreadId) return null;
    if (!threads.some((t) => t.id === activeThreadId)) return null;
    return getRootAncestorId(activeThreadId, threads);
  }, [activeWorkspaceId, activeThreadId, threads]);

  const activeWsLiveRootAgents = useMemo<WorkspaceRootAgentMeta[]>(() => {
    if (!activeWorkspaceId) return [];
    return threads
      .filter((t) => t.workspaceId === activeWorkspaceId && t.parentThreadId === null)
      .slice()
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((r) => ({
        rootThreadId: r.id,
        provider: r.agentProvider ?? 'codex-cli',
        modelId: r.agentModelId || 'default',
        sshHost: r.sshHost?.trim() || null,
        workingDir: r.workingDir?.trim() || undefined,
      }));
  }, [activeWorkspaceId, threads]);

  // Detect if the currently loaded workspace uses multiple distinct models/providers live
  const activeWsHasMultipleModels = useMemo(() => {
    if (!activeWorkspaceId) return false;
    const keys = new Set<string>();
    for (const th of threads) {
      if (th.workspaceId !== activeWorkspaceId) continue;
      if (th.agentProvider && th.agentProvider !== 'demo') {
        keys.add(`${th.agentProvider}:${(th.agentModelId || '').toLowerCase()}`);
      }
    }
    for (const tr of turns) {
      if (tr.workspaceId !== activeWorkspaceId || tr.kind === 'merge') continue;
      if (tr.provider && tr.provider !== 'demo') {
        keys.add(`${tr.provider}:${(tr.modelId || '').toLowerCase()}`);
      }
    }
    return keys.size > 1;
  }, [activeWorkspaceId, threads, turns]);

  const { spaces, chatsBySpaceKey, chatsByProjectId, standaloneSquads } = useMemo(() => {
    const projectIds = new Set(projects.map((p) => p.id));
    const byProject = new Map<string, Workspace[]>();
    for (const p of projects) byProject.set(p.id, []);

    const isSquadWorkspace = (ws: Workspace): boolean => {
      if (ws.kind === 'squad') return true;
      const rootCount =
        ws.id === activeWorkspaceId && activeWsLiveRootAgents.length > 0
          ? activeWsLiveRootAgents.length
          : workspaceMeta[ws.id]?.rootAgents?.length ?? 0;
      return rootCount > 1;
    };

    const squads: Workspace[] = [];
    const spaceWorkspaces: Workspace[] = [];
    for (const ws of workspaces) {
      if (ws.projectId && projectIds.has(ws.projectId)) {
        const arr = byProject.get(ws.projectId) ?? [];
        arr.push(ws);
        byProject.set(ws.projectId, arr);
      } else if (isSquadWorkspace(ws)) {
        squads.push(ws);
      } else {
        spaceWorkspaces.push(ws);
      }
    }
    for (const arr of byProject.values()) {
      arr.sort((a, b) => b.updatedAt - a.updatedAt);
    }
    squads.sort((a, b) => b.updatedAt - a.updatedAt);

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

    return {
      spaces: list,
      chatsBySpaceKey: grouped,
      chatsByProjectId: byProject,
      standaloneSquads: squads,
    };
  }, [projects, settings.sshServers, workspaces, activeWorkspaceId, activeWsLiveRootAgents.length, workspaceMeta]);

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

  const renderStatusIndicator = (
    isRunning: boolean,
    isAwaiting: boolean,
    isCompleted: boolean
  ) => {
    if (isRunning) {
      return (
        <Loader2
          className="w-3.5 h-3.5 text-accent animate-spin shrink-0"
          aria-label="Working"
        />
      );
    }
    if (isAwaiting) {
      return (
        <span
          className="w-2 h-2 rounded-full bg-red-500 shrink-0"
          title="Waiting for response"
          aria-label="Waiting for response"
        />
      );
    }
    if (isCompleted) {
      return (
        <span
          className="w-2 h-2 rounded-full bg-emerald-500 shrink-0"
          title="Completed"
          aria-label="Completed"
        />
      );
    }
    return null;
  };

  const openProjectAddPopoverAt = (
    e: React.MouseEvent<HTMLElement>,
    projectId: string
  ) => {
    e.stopPropagation();
    setChatMenu(null);
    setSpaceMenu(null);
    setProjectMenu(null);
    const rect = e.currentTarget.getBoundingClientRect();
    setProjectAddPopover((prev) =>
      prev && prev.projectId === projectId
        ? null
        : {
            x: rect.right + 6,
            y: rect.top - 4,
            projectId,
          }
    );
  };

  const readDraggedWorkspaceId = (e: React.DragEvent): string => {
    return (
      e.dataTransfer.getData('application/x-gazi-workspace-id') ||
      e.dataTransfer.getData('text/plain') ||
      draggingWorkspaceId ||
      ''
    ).trim();
  };

  const renderWorkspaceRow = (ws: Workspace) => {
    const isActive = ws.id === activeWorkspaceId;
    const isEditingTitle = editingId === ws.id;
    const isEditingDir = editingDirWsId === ws.id;
    const isRunning = Boolean((runningWorkspaceIds[ws.id] ?? 0) > 0);
    const isAwaiting = !isRunning && Boolean(awaitingWorkspaceIds[ws.id]);
    const isCompleted = !isRunning && !isAwaiting && Boolean(completedWorkspaceIds[ws.id]);

    const rootAgents =
      ws.id === activeWorkspaceId && activeWsLiveRootAgents.length > 0
        ? activeWsLiveRootAgents
        : workspaceMeta[ws.id]?.rootAgents ?? [];

    const isSquad = ws.kind === 'squad' || rootAgents.length > 1;
    const badgeName = isSquad ? '' : formatWorkspaceBadgeName(ws.workingDir);
    const wsHasMultiModels =
      isSquad ||
      Boolean(workspaceMeta[ws.id]?.hasMultipleModels) ||
      (ws.id === activeWorkspaceId && activeWsHasMultipleModels);

    const hasExpandableSquadAgents = isSquad && rootAgents.length >= 1;
    const isSquadAgentsExpanded =
      hasExpandableSquadAgents && (toggledSquadWsIds[ws.id] ?? isActive);

    const singleProvider = ws.defaultProvider ?? rootAgents[0]?.provider;
    const singleModelId = ws.defaultModelId || rootAgents[0]?.modelId || 'default';
    const isBeingDragged = draggingWorkspaceId === ws.id;

    if (isEditingTitle) {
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
              if (e.key === 'Escape') {
                setEditingId(null);
              }
            }}
            onBlur={() => {
              void renameWorkspace(ws.id, editDraft);
              setEditingId(null);
            }}
            className="w-full rounded-pill bg-surface border border-muted px-2.5 py-1 text-[13.5px] text-ink focus:outline-none focus:border-ink"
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
          className="px-1"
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
            className="w-full rounded-pill bg-surface border border-muted px-2.5 py-1 text-[12px] font-mono text-ink focus:outline-none focus:border-ink"
          />
        </form>
      );
    }

    return (
      <div
        key={ws.id}
        data-workspace-row-id={ws.id}
        data-workspace-kind={isSquad ? 'squad' : 'chat'}
        className={`flex flex-col gap-0.5 transition-opacity ${isBeingDragged ? 'opacity-45' : ''}`}
      >
        <div
          draggable
          onDragStart={(e) => {
            e.dataTransfer.setData('application/x-gazi-workspace-id', ws.id);
            e.dataTransfer.setData('text/plain', ws.id);
            e.dataTransfer.effectAllowed = 'move';
            setDraggingWorkspaceId(ws.id);
          }}
          onDragEnd={() => {
            setDraggingWorkspaceId(null);
            setDropTargetKey(null);
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setSpaceMenu(null);
            setProjectMenu(null);
            setAgentMenu(null);
            setProjectAddPopover(null);
            setChatMenu({
              x: e.clientX,
              y: e.clientY,
              workspace: ws,
            });
          }}
          className={`group/ws w-full px-2 rounded-pill transition-colors flex items-center gap-1 min-w-0 ${
            isActive
              ? 'bg-sage-surface text-ink font-medium'
              : 'text-ink-secondary hover:bg-sage-surface/70 hover:text-ink'
          }`}
        >
          <button
            type="button"
            onClick={() => {
              if (hasExpandableSquadAgents && !isSquadAgentsExpanded) {
                setToggledSquadWsIds((prev) => ({ ...prev, [ws.id]: true }));
              }
              void selectWorkspace(ws.id);
              closeDrawerOnMobile();
            }}
            className="flex-1 min-w-0 py-1.5 text-left flex items-center gap-2"
          >
            {isSquad ? (
              <SquadRobotsIcon className="w-[19px] h-[19px] text-ink-secondary shrink-0" />
            ) : wsHasMultiModels ? (
              <GaziForkIcon className="w-3.5 h-3.5 shrink-0" />
            ) : (
              singleProvider &&
              singleProvider !== 'demo' && (
                <ModelBrandIcon
                  provider={singleProvider}
                  modelId={singleModelId}
                  className="w-3.5 h-3.5 shrink-0 opacity-90"
                />
              )
            )}
            <span className="truncate text-[13.5px] leading-snug">{ws.title}</span>
            {(badgeName || isRunning || isAwaiting || isCompleted) && (
              <span className="ml-auto pl-1 flex items-center gap-1.5 shrink-0">
                {badgeName && (
                  <span
                    title={ws.workingDir}
                    className="text-[11px] font-mono text-muted max-w-[104px] truncate"
                  >
                    @ {badgeName}
                  </span>
                )}
                {renderStatusIndicator(isRunning, isAwaiting, isCompleted)}
              </span>
            )}
          </button>

          {isSquad && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openAddAgentToSquadModal(ws.id);
                closeDrawerOnMobile();
              }}
              title={`Add agent to ${ws.title}`}
              aria-label={`Add agent to ${ws.title}`}
              className="opacity-0 group-hover/ws:opacity-100 focus:opacity-100 p-1 rounded-md text-muted hover:text-ink hover:bg-sage-surface transition-all shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          )}

          {hasExpandableSquadAgents && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setToggledSquadWsIds((prev) => ({
                  ...prev,
                  [ws.id]: !isSquadAgentsExpanded,
                }));
              }}
              title={isSquadAgentsExpanded ? 'Collapse agents' : 'Expand agents'}
              aria-label={
                isSquadAgentsExpanded
                  ? `Collapse agents in ${ws.title}`
                  : `Expand agents in ${ws.title}`
              }
              className="p-1 -mr-0.5 rounded-md text-muted hover:text-ink transition-colors shrink-0"
            >
              {isSquadAgentsExpanded ? (
                <ChevronDown className="w-3.5 h-3.5" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5" />
              )}
            </button>
          )}
        </div>

        {isSquadAgentsExpanded && (
          <div className="ml-[15px] pl-2 border-l border-sage-hairline flex flex-col gap-0.5">
            {rootAgents.map((agent) => {
              const agentLabel = PROVIDER_MODELS[agent.provider]?.label ?? agent.provider;
              const agentBadge =
                formatWorkspaceBadgeName(agent.workingDir) || agent.sshHost || '';
              const agentRunning = Boolean((runningRootThreadIds[agent.rootThreadId] ?? 0) > 0);
              const agentAwaiting =
                !agentRunning && Boolean(awaitingRootThreadIds[agent.rootThreadId]);
              const agentCompleted =
                !agentRunning &&
                !agentAwaiting &&
                Boolean(completedRootThreadIds[agent.rootThreadId]);
              const isAgentFocused =
                isActive && activeZoneRootId === agent.rootThreadId && viewMode === 'focus';
              const isAgentSelectedOnCanvas =
                isActive && activeZoneRootId === agent.rootThreadId && viewMode === 'canvas';

              return (
                <button
                  key={agent.rootThreadId}
                  type="button"
                  draggable
                  onDragStart={(e) => {
                    e.stopPropagation();
                    e.dataTransfer.setData('application/x-gazi-workspace-id', ws.id);
                    e.dataTransfer.setData('application/x-gazi-thread-id', agent.rootThreadId);
                    e.dataTransfer.setData('text/plain', ws.id);
                    e.dataTransfer.effectAllowed = 'move';
                  }}
                  data-sub-agent-row="true"
                  onClick={() => {
                    void selectProjectAgentZone(ws.id, agent.rootThreadId);
                    closeDrawerOnMobile();
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setChatMenu(null);
                    setSpaceMenu(null);
                    setProjectMenu(null);
                    setProjectAddPopover(null);
                    setAgentMenu({
                      x: e.clientX,
                      y: e.clientY,
                      workspace: ws,
                      rootThreadId: agent.rootThreadId,
                      rootCount: rootAgents.length,
                    });
                  }}
                  title={
                    agent.sshHost
                      ? `${agentLabel} @ ${agent.sshHost}${
                          agent.workingDir ? ` (${agent.workingDir})` : ''
                        }`
                      : `${agentLabel}${agent.workingDir ? ` (${agent.workingDir})` : ''}`
                  }
                  className={`w-full text-left px-2 py-1.5 rounded-pill transition-colors flex items-center gap-2 min-w-0 ${
                    isAgentFocused
                      ? 'bg-sage-surface text-ink font-medium'
                      : isAgentSelectedOnCanvas
                      ? 'bg-sage-surface/55 text-ink font-medium'
                      : 'text-ink-secondary hover:bg-sage-surface/70 hover:text-ink'
                  }`}
                >
                  <ModelBrandIcon
                    provider={agent.provider}
                    modelId={agent.modelId}
                    className="w-3.5 h-3.5 shrink-0 opacity-90"
                  />
                  <span className="truncate text-[13px] leading-snug">{agentLabel}</span>
                  {(agentBadge || agentRunning || agentAwaiting || agentCompleted) && (
                    <span className="ml-auto pl-1 flex items-center gap-1.5 shrink-0">
                      {agentBadge && (
                        <span className="text-[11px] font-mono text-muted max-w-[96px] truncate">
                          @ {agentBadge}
                        </span>
                      )}
                      {renderStatusIndicator(agentRunning, agentAwaiting, agentCompleted)}
                    </span>
                  )}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => {
                openAddAgentToSquadModal(ws.id);
                closeDrawerOnMobile();
              }}
              className="w-full text-left px-2 py-1 rounded-pill text-[12px] text-muted hover:text-ink hover:bg-sage-surface/70 flex items-center gap-1.5 transition-colors"
            >
              <Plus className="w-3 h-3 shrink-0" />
              <span>Add agent</span>
            </button>
          </div>
        )}
      </div>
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
        style={{ '--root-sidebar-width': `${effectiveSidebarWidth}px` } as React.CSSProperties}
        className="md:w-[var(--root-sidebar-width)] fixed inset-y-0 left-0 z-50 w-72 max-w-[82vw] shadow-2xl md:relative md:inset-auto md:z-20 md:shadow-none shrink-0 h-full bg-sage-subtle border-r border-sage-hairline pt-3 px-3 pb-1.5 flex flex-col gap-2.5 select-none"
      >
        {/* Drag handle to stretch or shrink the left sidebar on desktop */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize sidebar"
          title="Drag to resize sidebar (double-click to reset)"
          onPointerDown={handleResizePointerDown}
          onDoubleClick={() => {
            setDragWidth(null);
            updateSettings({ rootSidebarWidth: DEFAULT_SIDEBAR_WIDTH });
          }}
          className="hidden md:flex absolute inset-y-0 -right-1 w-2 cursor-col-resize z-30 items-center justify-center group/resize"
        >
          <div
            className={`w-[2px] h-full transition-colors ${
              dragWidth !== null
                ? 'bg-accent/70'
                : 'bg-transparent group-hover/resize:bg-accent/40'
            }`}
          />
        </div>

        <button
          type="button"
          onClick={() => {
            const activeWs = workspaces.find((w) => w.id === activeWorkspaceId);
            openNewChatModal(activeWs?.sshHost ?? null);
            closeDrawerOnMobile();
          }}
          className="btn-gazi-gradient-border w-full flex items-center gap-2 px-3 py-1.5 rounded-pill text-ink text-[14px] leading-tight font-medium shadow-xs hover:shadow-sm transition-all shrink-0"
        >
          <Plus className="w-4 h-4 text-ink-secondary" />
          <span>New Chat</span>
        </button>

        <nav
          aria-label="Projects, Squads, and Spaces"
          data-elastic-scroll="true"
          className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-7"
        >
          {/* PROJECTS Section (Folders grouping Chats & Squads) */}
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between px-2 pt-0.5">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                PROJECTS
              </span>
              <button
                type="button"
                onClick={() => {
                  openCreateProjectModal();
                  closeDrawerOnMobile();
                }}
                title="New project folder"
                aria-label="New project"
                className="p-1 -mr-1 rounded-md text-muted hover:text-ink hover:bg-sage-surface transition-colors"
              >
                <Plus className="w-4 h-4" />
              </button>
            </div>

            {projects.length === 0 ? (
              <button
                type="button"
                onClick={() => {
                  openCreateProjectModal();
                  closeDrawerOnMobile();
                }}
                className="text-left px-2 py-1.5 rounded-pill text-[13px] text-muted hover:text-ink hover:bg-sage-surface/70 flex items-center gap-2 transition-colors"
              >
                <Folder className="w-4 h-4 shrink-0 opacity-75" />
                <span>Create a project folder</span>
              </button>
            ) : (
              <div className="flex flex-col gap-1">
                {projects.map((proj) => {
                  const projChats = chatsByProjectId.get(proj.id) ?? [];
                  const isCollapsed = Boolean(proj.collapsed);
                  const projRunning = projChats.some((ws) => (runningWorkspaceIds[ws.id] ?? 0) > 0);
                  const projAwaiting =
                    !projRunning && projChats.some((ws) => Boolean(awaitingWorkspaceIds[ws.id]));
                  const projCompleted =
                    !projRunning &&
                    !projAwaiting &&
                    projChats.some((ws) => Boolean(completedWorkspaceIds[ws.id]));
                  const isDropOver = dropTargetKey === `project:${proj.id}`;

                  return (
                    <div
                      key={proj.id}
                      data-project-folder-id={proj.id}
                      onDragOver={(e) => {
                        e.preventDefault();
                        e.dataTransfer.dropEffect = 'move';
                        if (dropTargetKey !== `project:${proj.id}`) {
                          setDropTargetKey(`project:${proj.id}`);
                        }
                      }}
                      onDragLeave={(e) => {
                        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                          if (dropTargetKey === `project:${proj.id}`) setDropTargetKey(null);
                        }
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        const wsId = readDraggedWorkspaceId(e);
                        setDropTargetKey(null);
                        setDraggingWorkspaceId(null);
                        if (wsId) {
                          void moveWorkspaceToProject(wsId, proj.id);
                        }
                      }}
                      className={`flex flex-col gap-0.5 rounded-xl transition-colors ${
                        isDropOver ? 'bg-accent-tint/70 ring-1 ring-accent/45' : ''
                      }`}
                    >
                      <div
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setChatMenu(null);
                          setSpaceMenu(null);
                          setProjectAddPopover(null);
                          setProjectMenu({ x: e.clientX, y: e.clientY, project: proj });
                        }}
                        className="group flex items-center justify-between gap-1 px-2 py-1.5 rounded-pill hover:bg-sage-surface/70 transition-colors"
                      >
                        <button
                          type="button"
                          onClick={() => void toggleProjectCollapsed(proj.id)}
                          className="flex-1 min-w-0 flex items-center gap-2 text-left text-ink-secondary hover:text-ink"
                        >
                          {isCollapsed ? (
                            <Folder className="w-4 h-4 text-ink-secondary shrink-0" />
                          ) : (
                            <FolderOpen className="w-4 h-4 text-ink-secondary shrink-0" />
                          )}
                          <span className="text-[13.5px] font-medium truncate">{proj.name}</span>
                          {isCollapsed && (projRunning || projAwaiting || projCompleted) && (
                            <span className="ml-auto pl-1 flex items-center shrink-0">
                              {renderStatusIndicator(projRunning, projAwaiting, projCompleted)}
                            </span>
                          )}
                        </button>

                        <div className="flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            onClick={(e) => openProjectAddPopoverAt(e, proj.id)}
                            title={`Add Squad or Chat to ${proj.name}`}
                            aria-label={`Add to ${proj.name}`}
                            className={`p-1 rounded-md text-muted hover:text-ink hover:bg-sage-surface transition-all shrink-0 ${
                              projectAddPopover?.projectId === proj.id || projChats.length === 0
                                ? 'opacity-100'
                                : 'opacity-0 group-hover:opacity-100 focus:opacity-100'
                            }`}
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void toggleProjectCollapsed(proj.id)}
                            title={isCollapsed ? `Expand ${proj.name}` : `Collapse ${proj.name}`}
                            aria-label={isCollapsed ? `Expand ${proj.name}` : `Collapse ${proj.name}`}
                            className="p-1 -mr-0.5 rounded-md text-muted hover:text-ink transition-colors shrink-0"
                          >
                            {isCollapsed ? (
                              <ChevronRight className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronDown className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      </div>

                      {!isCollapsed && (
                        <div className="flex flex-col gap-0.5">
                          {projChats.length > 0 ? (
                            projChats.map((ws) => renderWorkspaceRow(ws))
                          ) : (
                            <button
                              type="button"
                              onClick={(e) => openProjectAddPopoverAt(e, proj.id)}
                              className="text-left px-2 py-1 text-[12.5px] text-muted-light hover:text-muted transition-colors"
                            >
                              Drop items here or click + to add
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

          {/* SQUADS Section (Standalone Multi-Agent Squads) */}
          <div
            data-squads-drop-zone="true"
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              if (dropTargetKey !== 'squads') {
                setDropTargetKey('squads');
              }
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                if (dropTargetKey === 'squads') setDropTargetKey(null);
              }
            }}
            onDrop={(e) => {
              e.preventDefault();
              e.stopPropagation();
              const wsId = readDraggedWorkspaceId(e);
              setDropTargetKey(null);
              setDraggingWorkspaceId(null);
              if (wsId) {
                void moveWorkspaceToProject(wsId, null);
              }
            }}
            className={`flex flex-col gap-1 rounded-xl transition-colors ${
              dropTargetKey === 'squads' ? 'bg-accent-tint/50 ring-1 ring-accent/35' : ''
            }`}
          >
            <div className="flex items-center justify-between px-2 pt-0.5">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                SQUADS
              </span>
              <button
                type="button"
                onClick={() => {
                  openCreateSquadModal(null);
                  closeDrawerOnMobile();
                }}
                title="New multi-agent squad"
                aria-label="New squad"
                className="p-1 -mr-1 rounded-md text-muted hover:text-ink hover:bg-sage-surface transition-colors"
              >
                <Plus className="w-4 h-4" />
              </button>
            </div>

            {standaloneSquads.length === 0 ? (
              <button
                type="button"
                onClick={() => {
                  openCreateSquadModal(null);
                  closeDrawerOnMobile();
                }}
                className="text-left px-2 py-1.5 rounded-pill text-[13px] text-muted hover:text-ink hover:bg-sage-surface/70 flex items-center gap-2 transition-colors"
              >
                <SquadRobotsIcon className="w-[19px] h-[19px] shrink-0 opacity-80" />
                <span>Bundle multi-server agents</span>
              </button>
            ) : (
              <div className="flex flex-col gap-0.5">
                {standaloneSquads.map((ws) => renderWorkspaceRow(ws))}
              </div>
            )}
          </div>

          {/* SPACES Section */}
          <div
            data-spaces-drop-zone="true"
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              if (dropTargetKey !== 'spaces') {
                setDropTargetKey('spaces');
              }
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                if (dropTargetKey === 'spaces') setDropTargetKey(null);
              }
            }}
            onDrop={(e) => {
              e.preventDefault();
              e.stopPropagation();
              const wsId = readDraggedWorkspaceId(e);
              setDropTargetKey(null);
              setDraggingWorkspaceId(null);
              if (wsId) {
                void moveWorkspaceToProject(wsId, null);
              }
            }}
            className={`flex flex-col gap-1.5 rounded-xl transition-colors ${
              dropTargetKey === 'spaces' ? 'bg-accent-tint/50 ring-1 ring-accent/35' : ''
            }`}
          >
          <div className="flex items-center justify-between px-2 pt-0.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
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
              className="p-1 -mr-1 rounded-md text-muted hover:text-ink hover:bg-sage-surface transition-colors"
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>

          <div className="flex flex-col gap-1.5">
            {spaces.map((space) => {
              const spaceChats = chatsBySpaceKey.get(space.key) ?? [];
              const isCollapsed = Boolean(collapsedMap[space.key]);
              const remoteMeta = space.sshHost ? remoteCliStatus[space.sshHost] : null;
              const spaceRunning = spaceChats.some((ws) => (runningWorkspaceIds[ws.id] ?? 0) > 0);
              const spaceAwaiting =
                !spaceRunning && spaceChats.some((ws) => Boolean(awaitingWorkspaceIds[ws.id]));
              const spaceCompleted =
                !spaceRunning &&
                !spaceAwaiting &&
                spaceChats.some((ws) => Boolean(completedWorkspaceIds[ws.id]));

              return (
                <div key={space.key} className="flex flex-col gap-0.5">
                  <div
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setChatMenu(null);
                      setSpaceMenu({ x: e.clientX, y: e.clientY, space });
                    }}
                    className="group flex items-center justify-between gap-1 px-2 py-1.5 rounded-pill hover:bg-sage-surface/70 transition-colors"
                  >
                    <button
                      type="button"
                      onClick={() => toggleSpaceCollapsed(space.key)}
                      title={space.subtitle ? `${space.label} (${space.subtitle})` : space.label}
                      className="flex-1 min-w-0 flex items-center gap-2 text-left text-ink-secondary hover:text-ink"
                    >
                      {space.sshHost ? (
                        <Server className="w-4 h-4 text-ink-secondary shrink-0" />
                      ) : (
                        <Laptop className="w-4 h-4 text-ink-secondary shrink-0" />
                      )}
                      <span className="text-[13.5px] font-medium truncate">
                        {space.label}
                      </span>
                      {remoteMeta?.loading && (
                        <Loader2 className="w-3 h-3 text-muted animate-spin shrink-0" />
                      )}
                      {isCollapsed && (spaceRunning || spaceAwaiting || spaceCompleted) && (
                        <span className="ml-auto pl-1 flex items-center shrink-0">
                          {renderStatusIndicator(spaceRunning, spaceAwaiting, spaceCompleted)}
                        </span>
                      )}
                    </button>

                    <div className="flex items-center gap-0.5 shrink-0">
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
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleSpaceCollapsed(space.key)}
                        title={isCollapsed ? `Expand ${space.label}` : `Collapse ${space.label}`}
                        aria-label={isCollapsed ? `Expand ${space.label}` : `Collapse ${space.label}`}
                        className="p-1 -mr-0.5 rounded-md text-muted hover:text-ink transition-colors shrink-0"
                      >
                        {isCollapsed ? (
                          <ChevronRight className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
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
                          className="text-left px-2 py-1 text-[12.5px] text-muted-light hover:text-muted transition-colors"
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

        <div className="pt-1.5 border-t border-sage-hairline shrink-0">
          <button
            type="button"
            onClick={() => {
              setSettingsOpen(true);
              closeDrawerOnMobile();
            }}
            title="Settings (⌘,)"
            aria-label="Settings"
            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-pill text-ink-secondary hover:text-ink hover:bg-sage-surface text-[14px] leading-tight font-medium transition-colors"
          >
            <Settings className="w-4 h-4 shrink-0" />
            <span>Settings</span>
          </button>
        </div>

        {projectAddPopover && (
          <div
            ref={projectAddPopoverRef}
            role="menu"
            data-project-add-popover="true"
            style={{
              left: `${Math.max(8, Math.min(projectAddPopover.x, window.innerWidth - 176))}px`,
              top: `${Math.max(8, Math.min(projectAddPopover.y, window.innerHeight - 104))}px`,
            }}
            className="fixed z-[70] w-42 rounded-menu bg-surface border border-sage-hairline shadow-lg py-1.5 flex flex-col select-none"
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const pid = projectAddPopover.projectId;
                setProjectAddPopover(null);
                openCreateSquadModal(pid);
                closeDrawerOnMobile();
              }}
              className="w-full px-3 py-2 flex items-center gap-2.5 text-left text-[13px] text-ink hover:bg-accent-tint transition-colors cursor-pointer"
            >
              <SquadRobotsIcon className="w-[18px] h-[18px] text-muted shrink-0" />
              <span>Add Squad</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const pid = projectAddPopover.projectId;
                setProjectAddPopover(null);
                openNewChatModal(null, { projectId: pid });
                closeDrawerOnMobile();
              }}
              className="w-full px-3 py-2 flex items-center gap-2.5 text-left text-[13px] text-ink hover:bg-accent-tint transition-colors cursor-pointer"
            >
              <MessageSquarePlus className="w-3.5 h-3.5 text-muted shrink-0" />
              <span>Add Chat</span>
            </button>
          </div>
        )}

        {projectMenu && (
          <ContextMenu
            x={projectMenu.x}
            y={projectMenu.y}
            onClose={() => setProjectMenu(null)}
            items={[
              {
                id: 'proj-add-squad',
                label: 'Add Squad',
                icon: <SquadRobotsIcon className="w-[18px] h-[18px] text-muted" />,
                onClick: () => openCreateSquadModal(projectMenu.project.id),
              },
              {
                id: 'proj-add-chat',
                label: 'Add Chat',
                icon: <MessageSquarePlus className="w-3.5 h-3.5 text-muted" />,
                onClick: () =>
                  openNewChatModal(null, { projectId: projectMenu.project.id }),
              },
              {
                id: 'proj-edit',
                label: 'Rename project',
                dividerBefore: true,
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
                id: 'open-in-split',
                label: 'Open in split view',
                icon: <Columns2 className="w-3.5 h-3.5 text-muted" />,
                onClick: () => {
                  void openInSplitView(chatMenu.workspace.id);
                  closeDrawerOnMobile();
                },
              },
              {
                id: 'add-agent-to-squad',
                label: 'Add agent',
                icon: <Plus className="w-3.5 h-3.5 text-ink" />,
                onClick: () => openAddAgentToSquadModal(chatMenu.workspace.id),
              },
              {
                id: 'rename',
                label: 'Rename',
                icon: <Pencil className="w-3.5 h-3.5 text-muted" />,
                onClick: () => {
                  setEditDraft(chatMenu.workspace.title);
                  setEditingId(chatMenu.workspace.id);
                },
              },
              ...(chatMenu.workspace.projectId
                ? [
                    {
                      id: 'remove-from-project',
                      label: 'Remove from project',
                      icon: <FolderOutput className="w-3.5 h-3.5 text-muted" />,
                      onClick: () =>
                        void moveWorkspaceToProject(chatMenu.workspace.id, null),
                    },
                  ]
                : []),
              ...(chatMenu.workspace.kind !== 'squad' &&
              (workspaceMeta[chatMenu.workspace.id]?.rootAgents?.length ?? 1) <= 1
                ? [
                    {
                      id: 'workspace-dir',
                      label: 'Set workspace folder',
                      icon: <FolderOpen className="w-3.5 h-3.5 text-muted" />,
                      onClick: () => void handleEditWorkspaceFolder(chatMenu.workspace),
                    },
                  ]
                : []),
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

        {agentMenu && (
          <ContextMenu
            x={agentMenu.x}
            y={agentMenu.y}
            onClose={() => setAgentMenu(null)}
            items={[
              {
                id: 'open-agent',
                label: 'Open agent',
                icon: <FolderOpen className="w-3.5 h-3.5 text-muted" />,
                onClick: () => {
                  void selectProjectAgentZone(agentMenu.workspace.id, agentMenu.rootThreadId);
                  closeDrawerOnMobile();
                },
              },
              {
                id: 'open-agent-split',
                label: 'Open in split view',
                icon: <Columns2 className="w-3.5 h-3.5 text-muted" />,
                onClick: () => {
                  void openInSplitView(agentMenu.workspace.id, agentMenu.rootThreadId);
                  closeDrawerOnMobile();
                },
              },
              {
                id: 'remove-agent',
                label: agentMenu.rootCount > 1 ? 'Remove agent' : 'Delete squad',
                danger: true,
                dividerBefore: true,
                icon: <Trash2 className="w-3.5 h-3.5 text-danger" />,
                onClick: () => {
                  if (agentMenu.rootCount > 1) {
                    void requestRemoveSquadAgent(agentMenu.workspace.id, agentMenu.rootThreadId);
                  } else {
                    requestDeleteWorkspace(agentMenu.workspace.id);
                  }
                },
              },
            ]}
          />
        )}
      </aside>
    </>
  );
};
