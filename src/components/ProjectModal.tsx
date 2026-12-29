import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowUp,
  Check,
  Folder,
  FolderOpen,
  Laptop,
  Layers,
  Loader2,
  LogIn,
  Plus,
  RefreshCw,
  Server,
  Trash2,
  X,
} from 'lucide-react';
import { useAppStore, normalizeSubModelId } from '../store/useAppStore';
import {
  CLI_PROVIDERS,
  isCLIProvider,
  isLocalOpenAIEndpoint,
  isProviderConfigured,
  PROVIDER_MODELS,
} from '../llm/streaming';
import type { LLMProvider, ProjectAgentMember } from '../types';
import { ModelBrandIcon } from './ModelBrandIcon';
import { formatWorkspaceBadgeName } from './RootSidebar';

export const ProjectModal: React.FC = () => {
  const modalState = useAppStore((s) => s.projectModalState);
  const projects = useAppStore((s) => s.projects);
  const settings = useAppStore((s) => s.settings);
  const cliStatus = useAppStore((s) => s.cliStatus);
  const remoteCliStatus = useAppStore((s) => s.remoteCliStatus);
  const providerModels = useAppStore((s) => s.providerModels);

  const closeProjectModal = useAppStore((s) => s.closeProjectModal);
  const createProject = useAppStore((s) => s.createProject);
  const updateProject = useAppStore((s) => s.updateProject);
  const setAddSpaceModalOpen = useAppStore((s) => s.setAddSpaceModalOpen);
  const openCLILoginModal = useAppStore((s) => s.openCLILoginModal);
  const detectLocalCLIs = useAppStore((s) => s.detectLocalCLIs);
  const detectRemoteCLIsForHost = useAppStore((s) => s.detectRemoteCLIsForHost);

  const isDesktopApp = typeof window !== 'undefined' && Boolean(window.gaziDesktop?.isElectron);
  const sshServers = settings.sshServers ?? [];

  const editingProject =
    modalState?.mode === 'edit'
      ? projects.find((p) => p.id === modalState.projectId) ?? null
      : null;

  const [projectName, setProjectName] = useState('');
  const [bundledAgents, setBundledAgents] = useState<ProjectAgentMember[]>([]);

  // Builder state for adding a Server + Agent member
  const [builderSshHost, setBuilderSshHost] = useState<string | null>(null);
  const [builderDir, setBuilderDir] = useState('');
  const [builderProvider, setBuilderProvider] = useState<LLMProvider>('agy-cli');
  const [builderModelId, setBuilderModelId] = useState('');
  const [isRemoteBrowserOpen, setIsRemoteBrowserOpen] = useState(false);
  const [remoteBrowseState, setRemoteBrowseState] = useState<{
    loading: boolean;
    error: string | null;
    currentDir: string;
    dirs: string[];
  }>({ loading: false, error: null, currentDir: '', dirs: [] });

  const getModelsForHostProvider = (host: string | null, provider: LLMProvider): string[] => {
    const hostClis = host ? remoteCliStatus[host]?.clis : cliStatus;
    if (isCLIProvider(provider)) {
      const detected = hostClis?.[provider]?.models;
      return detected && detected.length > 0 ? detected : PROVIDER_MODELS[provider].models;
    }
    if (provider === 'demo') return PROVIDER_MODELS.demo.models;
    const fetched = providerModels[provider];
    return fetched && fetched.length > 0 ? fetched : PROVIDER_MODELS[provider].models;
  };

  useEffect(() => {
    if (!modalState) return;
    setIsRemoteBrowserOpen(false);
    if (editingProject) {
      setProjectName(editingProject.name);
      setBundledAgents(editingProject.agents);
    } else {
      setProjectName('');
      setBundledAgents([]);
    }

    const defaultHost: string | null = null;
    setBuilderSshHost(defaultHost);
    setBuilderDir(settings.cliWorkingDir.trim());
    const firstCli = CLI_PROVIDERS.find((id) => cliStatus[id]?.available) ?? settings.activeProvider;
    const models = getModelsForHostProvider(defaultHost, firstCli);
    setBuilderProvider(firstCli);
    setBuilderModelId(normalizeSubModelId(firstCli, undefined, models));
    void detectLocalCLIs();
  }, [modalState]);

  const handleSelectBuilderHost = (host: string | null) => {
    setBuilderSshHost(host);
    setBuilderDir(host ? '~' : settings.cliWorkingDir.trim());
    setIsRemoteBrowserOpen(false);
    if (host && !remoteCliStatus[host]) {
      void detectRemoteCLIsForHost(host);
    }
    const hostClis = host ? remoteCliStatus[host]?.clis : cliStatus;
    let nextProvider = builderProvider;
    if (isCLIProvider(nextProvider) && hostClis && !hostClis[nextProvider]?.available) {
      const avail = CLI_PROVIDERS.find((id) => hostClis[id]?.available);
      if (avail) nextProvider = avail;
    }
    const models = getModelsForHostProvider(host, nextProvider);
    setBuilderProvider(nextProvider);
    setBuilderModelId(normalizeSubModelId(nextProvider, undefined, models));
  };

  const handleSelectBuilderProvider = (provider: LLMProvider) => {
    const models = getModelsForHostProvider(builderSshHost, provider);
    setBuilderProvider(provider);
    setBuilderModelId(normalizeSubModelId(provider, undefined, models));
  };

  const browseRemoteDir = async (targetPath?: string) => {
    if (!builderSshHost || !window.gaziDesktop?.listRemoteDirs) return;
    setIsRemoteBrowserOpen(true);
    setRemoteBrowseState((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const res = await window.gaziDesktop.listRemoteDirs(builderSshHost, targetPath);
      if (!res.ok) {
        setRemoteBrowseState((prev) => ({
          ...prev,
          loading: false,
          error: res.error || 'Unable to list remote folders',
        }));
        return;
      }
      setRemoteBrowseState({
        loading: false,
        error: null,
        currentDir: res.currentDir,
        dirs: res.dirs,
      });
      if (res.currentDir) setBuilderDir(res.currentDir);
    } catch (err) {
      setRemoteBrowseState((prev) => ({
        ...prev,
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      }));
    }
  };

  const builderHostClis = builderSshHost ? remoteCliStatus[builderSshHost]?.clis : cliStatus;
  const builderRemoteMeta = builderSshHost ? remoteCliStatus[builderSshHost] : null;

  const availableBuilderProviders = useMemo(() => {
    const items: Array<{
      id: LLMProvider;
      label: string;
      available: boolean;
      loggedIn: boolean;
      subtitle: string;
    }> = [];

    if (isDesktopApp) {
      for (const id of CLI_PROVIDERS) {
        const info = builderHostClis?.[id];
        const available = Boolean(info?.available);
        const loggedIn = info?.loggedIn !== false;
        items.push({
          id,
          label: PROVIDER_MODELS[id].label,
          available,
          loggedIn,
          subtitle: available
            ? !loggedIn
              ? 'Sign-in required'
              : info?.version || 'Installed'
            : builderRemoteMeta?.loading
            ? 'Scanning'
            : 'Not installed',
        });
      }
    }

    for (const id of ['openai', 'anthropic', 'gemini'] as const) {
      if (!isProviderConfigured(id, settings)) continue;
      const isLocal = id === 'openai' && isLocalOpenAIEndpoint(settings);
      if (isLocal && (!providerModels.openai || providerModels.openai.length === 0)) continue;
      items.push({
        id,
        label: isLocal ? 'Local LLM' : PROVIDER_MODELS[id].label,
        available: true,
        loggedIn: true,
        subtitle: 'API configured',
      });
    }

    items.push({
      id: 'demo',
      label: 'Demo Simulator',
      available: true,
      loggedIn: true,
      subtitle: 'Offline simulator',
    });

    return items;
  }, [isDesktopApp, builderHostClis, builderRemoteMeta, settings, providerModels]);

  const builderModels = useMemo(
    () => getModelsForHostProvider(builderSshHost, builderProvider),
    [builderSshHost, builderProvider, cliStatus, remoteCliStatus, providerModels]
  );

  useEffect(() => {
    if (builderModels.length > 0 && !builderModels.includes(builderModelId)) {
      setBuilderModelId(builderModels[0]);
    }
  }, [builderModels, builderModelId]);

  useEffect(() => {
    if (!modalState) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeProjectModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modalState, closeProjectModal]);

  if (!modalState) return null;

  const handleAddAgentMember = () => {
    const member: ProjectAgentMember = {
      id: `pagent_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      sshHost: builderSshHost,
      workingDir: builderDir.trim() || undefined,
      provider: builderProvider,
      modelId: normalizeSubModelId(builderProvider, builderModelId, builderModels),
      effort: 'default',
    };
    setBundledAgents((prev) => [...prev, member]);
  };

  const handleRemoveAgentMember = (id: string) => {
    setBundledAgents((prev) => prev.filter((a) => a.id !== id));
  };

  const handleSaveProject = async (e: React.FormEvent) => {
    e.preventDefault();
    const finalAgents =
      bundledAgents.length > 0
        ? bundledAgents
        : [
            {
              id: `pagent_${Date.now().toString(36)}`,
              sshHost: builderSshHost,
              workingDir: builderDir.trim() || undefined,
              provider: builderProvider,
              modelId: normalizeSubModelId(builderProvider, builderModelId, builderModels),
              effort: 'default',
            },
          ];

    const name = projectName.trim() || 'Multi-Agent Project';
    if (modalState.mode === 'edit' && editingProject) {
      await updateProject(editingProject.id, { name, agents: finalAgents });
    } else {
      await createProject(name, finalAgents);
    }
  };

  return (
    <div
      onClick={closeProjectModal}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 backdrop-blur-2xs p-4"
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSaveProject(e)}
        className="w-full max-w-xl rounded-2xl bg-surface border border-sage-hairline shadow-2xl overflow-hidden flex flex-col max-h-[88vh]"
      >
        <div className="px-5 py-3.5 border-b border-sage-hairline bg-sage-subtle flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-ink" />
            <h2 className="text-sm font-semibold text-ink">
              {modalState.mode === 'edit' ? 'Edit Project' : 'New Multi-Agent Project'}
            </h2>
          </div>
          <button
            type="button"
            onClick={closeProjectModal}
            aria-label="Close"
            className="p-1.5 rounded-pill text-muted hover:text-ink hover:bg-sage-surface"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4 bg-surface">
          {/* Project Name */}
          <div>
            <label className="block text-xs font-semibold text-ink mb-1.5">Project Name</label>
            <input
              type="text"
              autoFocus
              value={projectName}
              onChange={(e) => setProjectName(e.target.value)}
              placeholder="e.g. Local UI + Remote GPU Pipeline"
              className="w-full rounded-pill bg-sage-subtle border border-sage-hairline px-3.5 py-2 text-xs text-ink focus:outline-none focus:border-ink"
            />
          </div>

          {/* Bundled Agents List */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-semibold text-ink">
                Bundled Server Agents ({bundledAgents.length})
              </label>
              <span className="text-[11px] text-muted">
                Each agent gets its own vertical lane on the Canvas
              </span>
            </div>

            {bundledAgents.length === 0 ? (
              <div className="px-3.5 py-3 rounded-xl border border-dashed border-sage-hairline bg-sage-subtle text-xs text-muted">
                Configure an agent below and click Add Agent to bundle multiple servers and agents into one Canvas.
              </div>
            ) : (
              <div className="space-y-1.5">
                {bundledAgents.map((agent, idx) => {
                  const badgeDir = formatWorkspaceBadgeName(agent.workingDir);
                  return (
                    <div
                      key={agent.id}
                      className="px-3 py-2 rounded-xl bg-sage-subtle border border-sage-hairline flex items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        <span className="text-[10px] font-mono text-muted shrink-0">
                          #{idx + 1}
                        </span>
                        <ModelBrandIcon
                          provider={agent.provider}
                          modelId={agent.modelId || ''}
                          className="w-3.5 h-3.5 shrink-0"
                        />
                        <span className="text-xs font-semibold text-ink truncate">
                          {PROVIDER_MODELS[agent.provider].label}
                        </span>
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-surface border border-sage-hairline text-[10.5px] font-medium text-ink-secondary shrink-0">
                          {agent.sshHost ? (
                            <Server className="w-2.5 h-2.5" />
                          ) : (
                            <Laptop className="w-2.5 h-2.5" />
                          )}
                          <span>{agent.sshHost || 'This computer'}</span>
                        </span>
                        {agent.modelId && (
                          <span className="text-[11px] font-mono text-muted truncate">
                            {agent.modelId}
                          </span>
                        )}
                        {badgeDir && (
                          <span className="ml-auto text-[10.5px] font-mono text-muted shrink-0">
                            @ {badgeDir}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => handleRemoveAgentMember(agent.id)}
                        title="Remove agent"
                        className="p-1 rounded-pill text-muted hover:text-danger hover:bg-danger-surface shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Add Server + Agent Builder Card */}
          <div className="p-4 rounded-xl border border-sage-hairline bg-sage-subtle/60 space-y-3.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-ink">Add Server Agent</span>
              {isDesktopApp && (
                <button
                  type="button"
                  onClick={() => setAddSpaceModalOpen(true)}
                  className="text-[11px] text-muted hover:text-ink flex items-center gap-1"
                >
                  <Plus className="w-3 h-3" />
                  <span>Add SSH server</span>
                </button>
              )}
            </div>

            {/* Server Picker */}
            {isDesktopApp && (
              <div>
                <label className="block text-[11px] font-medium text-ink-secondary mb-1.5">
                  Server Space
                </label>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleSelectBuilderHost(null)}
                    className={`px-2.5 py-1 rounded-pill border text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                      builderSshHost === null
                        ? 'bg-sage-surface border-ink text-ink'
                        : 'bg-surface border-sage-hairline text-muted hover:text-ink'
                    }`}
                  >
                    <Laptop className="w-3 h-3" />
                    <span>This computer</span>
                  </button>
                  {sshServers.map((srv) => (
                    <button
                      key={srv.id}
                      type="button"
                      onClick={() => handleSelectBuilderHost(srv.alias)}
                      className={`px-2.5 py-1 rounded-pill border text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                        builderSshHost === srv.alias
                          ? 'bg-sage-surface border-ink text-ink'
                          : 'bg-surface border-sage-hairline text-muted hover:text-ink'
                      }`}
                    >
                      <Server className="w-3 h-3" />
                      <span>{srv.alias}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Workspace Folder */}
            {isDesktopApp && (
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-medium text-ink-secondary">
                    Workspace Folder
                  </label>
                  {builderSshHost ? (
                    <button
                      type="button"
                      onClick={() => {
                        if (isRemoteBrowserOpen) setIsRemoteBrowserOpen(false);
                        else void browseRemoteDir(builderDir.trim() || undefined);
                      }}
                      className="text-[11px] text-muted hover:text-ink flex items-center gap-1"
                    >
                      <FolderOpen className="w-3 h-3" />
                      <span>{isRemoteBrowserOpen ? 'Hide browser' : 'Browse remote'}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={async () => {
                        const picked = await window.gaziDesktop?.pickFolder?.();
                        if (picked) setBuilderDir(picked);
                      }}
                      className="text-[11px] text-muted hover:text-ink flex items-center gap-1"
                    >
                      <FolderOpen className="w-3 h-3" />
                      <span>Choose folder</span>
                    </button>
                  )}
                </div>
                <input
                  type="text"
                  value={builderDir}
                  onChange={(e) => setBuilderDir(e.target.value)}
                  placeholder={builderSshHost ? '~/project-folder' : '/path/to/workspace'}
                  className="w-full rounded-pill bg-surface border border-sage-hairline px-3 py-1.5 text-xs font-mono text-ink focus:outline-none focus:border-ink"
                />

                {builderSshHost && isRemoteBrowserOpen && (
                  <div className="mt-2 rounded-xl border border-sage-hairline bg-surface p-2.5 space-y-2">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-mono text-ink truncate">
                        {remoteBrowseState.currentDir || '~'}
                      </span>
                      <button
                        type="button"
                        disabled={
                          remoteBrowseState.loading ||
                          !remoteBrowseState.currentDir ||
                          remoteBrowseState.currentDir === '/'
                        }
                        onClick={() => {
                          const cur = remoteBrowseState.currentDir.replace(/\/+$/, '');
                          const idx = cur.lastIndexOf('/');
                          void browseRemoteDir(idx <= 0 ? '/' : cur.slice(0, idx));
                        }}
                        className="px-2 py-0.5 rounded bg-sage-subtle border border-sage-hairline text-ink-secondary hover:text-ink disabled:opacity-40 inline-flex items-center gap-1"
                      >
                        <ArrowUp className="w-3 h-3" />
                        <span>Up</span>
                      </button>
                    </div>
                    {remoteBrowseState.loading ? (
                      <div className="py-2 flex items-center justify-center gap-1.5 text-xs text-muted">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Loading folders</span>
                      </div>
                    ) : remoteBrowseState.error ? (
                      <div className="text-[11px] text-danger">{remoteBrowseState.error}</div>
                    ) : (
                      <div className="max-h-28 overflow-y-auto grid grid-cols-2 gap-1">
                        {remoteBrowseState.dirs.map((dirName) => {
                          const base = (remoteBrowseState.currentDir || '').replace(/\/+$/, '');
                          return (
                            <button
                              key={dirName}
                              type="button"
                              onClick={() => void browseRemoteDir(`${base}/${dirName}`)}
                              className="px-2 py-1 rounded-lg bg-sage-subtle hover:bg-sage-surface border border-sage-hairline text-left text-[11px] font-mono text-ink flex items-center gap-1.5 truncate"
                            >
                              <Folder className="w-3 h-3 text-muted shrink-0" />
                              <span className="truncate">{dirName}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Agent & Model Selection */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-medium text-ink-secondary">Agent</label>
                  {builderSshHost && (
                    <button
                      type="button"
                      disabled={Boolean(builderRemoteMeta?.loading)}
                      onClick={() => void detectRemoteCLIsForHost(builderSshHost)}
                      className="text-[10.5px] text-muted hover:text-ink flex items-center gap-1"
                    >
                      <RefreshCw
                        className={`w-2.5 h-2.5 ${builderRemoteMeta?.loading ? 'animate-spin' : ''}`}
                      />
                      <span>Scan</span>
                    </button>
                  )}
                </div>
                <div className="space-y-1 max-h-36 overflow-y-auto pr-0.5">
                  {availableBuilderProviders.map((opt) => {
                    const selected = builderProvider === opt.id;
                    return (
                      <div
                        key={opt.id}
                        className={`px-2.5 py-1.5 rounded-lg border flex items-center justify-between gap-1.5 ${
                          !opt.available
                            ? 'opacity-40 bg-surface border-sage-hairline'
                            : selected
                            ? 'bg-sage-surface border-ink text-ink'
                            : 'bg-surface border-sage-hairline text-ink-secondary hover:text-ink'
                        }`}
                      >
                        <button
                          type="button"
                          disabled={!opt.available}
                          onClick={() => handleSelectBuilderProvider(opt.id)}
                          className="flex-1 min-w-0 flex items-center gap-1.5 text-left disabled:cursor-not-allowed"
                        >
                          <ModelBrandIcon
                            provider={opt.id}
                            modelId=""
                            className="w-3.5 h-3.5 shrink-0"
                          />
                          <span className="text-xs font-medium truncate">{opt.label}</span>
                        </button>
                        {opt.available && !opt.loggedIn && isCLIProvider(opt.id) ? (
                          <button
                            type="button"
                            onClick={() => openCLILoginModal(opt.id as 'codex-cli' | 'agy-cli' | 'claude-cli', builderSshHost)}
                            className="px-1.5 py-0.5 rounded bg-danger-surface border border-danger/30 text-[10px] font-semibold text-danger inline-flex items-center gap-1 shrink-0"
                          >
                            <LogIn className="w-2.5 h-2.5" />
                            <span>Sign in</span>
                          </button>
                        ) : (
                          selected && <Check className="w-3.5 h-3.5 text-ink shrink-0" />
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-col justify-between gap-2">
                <div>
                  <label className="block text-[11px] font-medium text-ink-secondary mb-1">
                    Model
                  </label>
                  <select
                    value={builderModelId}
                    onChange={(e) => setBuilderModelId(e.target.value)}
                    className="w-full rounded-pill bg-surface border border-sage-hairline px-2.5 py-1.5 text-xs font-mono text-ink focus:outline-none focus:border-ink"
                  >
                    {builderModels.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>

                <button
                  type="button"
                  onClick={handleAddAgentMember}
                  className="w-full py-2 px-3 rounded-pill border border-ink bg-surface hover:bg-sage-surface text-xs font-semibold text-ink inline-flex items-center justify-center gap-1.5 transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Agent to Project</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-sage-hairline bg-sage-subtle flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={closeProjectModal}
            className="px-3.5 py-1.5 rounded-pill text-xs text-muted hover:text-ink transition-colors"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="px-4 py-1.5 rounded-pill bg-accent hover:bg-accent-hover text-xs font-semibold text-on-accent transition-colors"
          >
            {modalState.mode === 'edit' ? 'Save Project' : 'Create Project'}
          </button>
        </div>
      </form>
    </div>
  );
};
