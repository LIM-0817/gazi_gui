import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowUp,
  Check,
  Laptop,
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
import { ModelBrandIcon, SquadRobotsIcon } from './ModelBrandIcon';
import { formatWorkspaceBadgeName } from './RootSidebar';
import { WorkspaceFolderPicker } from './WorkspaceFolderPicker';
import { useSafeBackdropClose } from '../utils/modalBackdrop';

export const SquadModal: React.FC = () => {
  const modalState = useAppStore((s) => s.squadModalState);
  const projects = useAppStore((s) => s.projects);
  const workspaces = useAppStore((s) => s.workspaces);
  const workspaceMeta = useAppStore((s) => s.workspaceMeta);
  const settings = useAppStore((s) => s.settings);
  const cliStatus = useAppStore((s) => s.cliStatus);
  const remoteCliStatus = useAppStore((s) => s.remoteCliStatus);
  const providerModels = useAppStore((s) => s.providerModels);

  const closeSquadModal = useAppStore((s) => s.closeSquadModal);
  const createSquadWorkspace = useAppStore((s) => s.createSquadWorkspace);
  const addAgentToSquad = useAppStore((s) => s.addAgentToSquad);
  const setAddSpaceModalOpen = useAppStore((s) => s.setAddSpaceModalOpen);
  const openCLILoginModal = useAppStore((s) => s.openCLILoginModal);
  const detectLocalCLIs = useAppStore((s) => s.detectLocalCLIs);
  const detectRemoteCLIsForHost = useAppStore((s) => s.detectRemoteCLIsForHost);

  const isDesktopApp = typeof window !== 'undefined' && Boolean(window.gaziDesktop?.isElectron);
  const sshServers = settings.sshServers ?? [];

  const isAddAgentMode = modalState?.mode === 'add-agent';
  const targetProject =
    modalState?.mode === 'create' && modalState.projectId
      ? projects.find((p) => p.id === modalState.projectId) ?? null
      : null;
  const targetSquad =
    modalState?.mode === 'add-agent'
      ? workspaces.find((w) => w.id === modalState.workspaceId) ?? null
      : null;
  const existingSquadAgents =
    targetSquad ? workspaceMeta[targetSquad.id]?.rootAgents ?? [] : [];

  const [squadName, setSquadName] = useState('');
  const [bundledAgents, setBundledAgents] = useState<ProjectAgentMember[]>([]);

  // Builder state for adding a Server + Agent member
  const [builderSshHost, setBuilderSshHost] = useState<string | null>(null);
  const [builderDir, setBuilderDir] = useState('');
  const [builderProvider, setBuilderProvider] = useState<LLMProvider>('agy-cli');
  const [builderModelId, setBuilderModelId] = useState('');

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
    setSquadName('');
    setBundledAgents([]);

    const defaultHost: string | null = null;
    setBuilderSshHost(defaultHost);
    setBuilderDir(settings.cliWorkingDir.trim());
    const firstCli =
      CLI_PROVIDERS.find((id) => cliStatus[id]?.available) ?? settings.activeProvider;
    const models = getModelsForHostProvider(defaultHost, firstCli);
    setBuilderProvider(firstCli);
    setBuilderModelId(normalizeSubModelId(firstCli, undefined, models));
    void detectLocalCLIs();
  }, [modalState]);

  const handleSelectBuilderHost = (host: string | null) => {
    setBuilderSshHost(host);
    setBuilderDir(host ? '~' : settings.cliWorkingDir.trim());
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
      const state = useAppStore.getState();
      if (state.cliLoginModalTarget || state.isAddSpaceModalOpen) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        closeSquadModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modalState, closeSquadModal]);

  const backdropProps = useSafeBackdropClose(Boolean(modalState), closeSquadModal);

  if (!modalState) return null;

  const available = availableBuilderProviders.some(
    (opt) => opt.id === builderProvider && opt.available
  );

  const buildMember = (): ProjectAgentMember => ({
    id: `pagent_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    sshHost: builderSshHost,
    workingDir: builderDir.trim() || undefined,
    provider: builderProvider,
    modelId: normalizeSubModelId(builderProvider, builderModelId, builderModels),
    effort: 'default',
  });

  const handleAddAgentMember = () => {
    if (!available) return;
    const member = buildMember();
    setBundledAgents((prev) => [...prev, member]);
  };

  const handleRemoveAgentMember = (id: string) => {
    setBundledAgents((prev) => prev.filter((a) => a.id !== id));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isAddAgentMode && targetSquad) {
      if (!available) return;
      const member = buildMember();
      await addAgentToSquad(targetSquad.id, {
        sshHost: member.sshHost,
        workingDir: member.workingDir,
        provider: member.provider,
        modelId: member.modelId,
        effort: member.effort,
      });
      return;
    }

    if (!bundledAgents.length && !available) return;
    const finalAgents = bundledAgents.length ? bundledAgents : [buildMember()];
    await createSquadWorkspace({
      title: squadName.trim() || undefined,
      projectId: modalState.mode === 'create' ? modalState.projectId : null,
      agents: finalAgents,
    });
  };

  return (
    <div
      {...backdropProps}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 backdrop-blur-2xs p-4"
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-xl rounded-2xl bg-surface border border-sage-hairline shadow-2xl overflow-hidden flex flex-col max-h-[88vh]"
      >
        <div className="px-5 py-3.5 border-b border-sage-hairline bg-sage-subtle flex items-center justify-between">
          <div className="flex items-center gap-2 min-w-0">
            <SquadRobotsIcon className="w-5 h-5 text-ink shrink-0" />
            <h2 className="text-sm font-semibold text-ink truncate">
              {isAddAgentMode
                ? `Add Agent to ${targetSquad?.title || 'Squad'}`
                : targetProject
                ? `New Squad · ${targetProject.name}`
                : 'New Squad'}
            </h2>
          </div>
          <button
            type="button"
            onClick={closeSquadModal}
            aria-label="Close"
            className="p-1.5 rounded-pill text-muted hover:text-ink hover:bg-sage-surface shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4 bg-surface">
          {!isAddAgentMode && (
            <>
              {/* Squad Name */}
              <div>
                <label className="block text-xs font-semibold text-ink mb-1.5">Squad Name</label>
                <input
                  type="text"
                  autoFocus
                  value={squadName}
                  onChange={(e) => setSquadName(e.target.value)}
                  placeholder="e.g. Local UI + Remote GPU Squad"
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
                    Configure an agent below and click Add Agent to bundle multiple servers and agents into one Squad.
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

              {/* Upward Arrow Indicator between Bundled Server Agents and Add Server Agent */}
              <div className="flex items-center justify-center py-0.5">
                <button
                  type="button"
                  onClick={handleAddAgentMember}
                  title="Add configured agent above"
                  aria-label="Add configured agent above"
                  className="w-7 h-7 rounded-full bg-sage-subtle hover:bg-sage-surface border border-sage-hairline text-ink-secondary hover:text-ink flex items-center justify-center shadow-2xs transition-colors"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
              </div>
            </>
          )}

          {isAddAgentMode && existingSquadAgents.length > 0 && (
            <div>
              <label className="block text-xs font-semibold text-ink mb-1.5">
                Current Agents ({existingSquadAgents.length})
              </label>
              <div className="flex flex-wrap gap-1.5">
                {existingSquadAgents.map((agent) => {
                  const badgeDir = formatWorkspaceBadgeName(agent.workingDir);
                  return (
                    <span
                      key={agent.rootThreadId}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-sage-subtle border border-sage-hairline text-[11.5px] text-ink-secondary"
                    >
                      <ModelBrandIcon
                        provider={agent.provider}
                        modelId={agent.modelId}
                        className="w-3 h-3 shrink-0"
                      />
                      <span className="font-medium text-ink">
                        {PROVIDER_MODELS[agent.provider]?.label ?? agent.provider}
                      </span>
                      <span className="text-muted">
                        @ {badgeDir || agent.sshHost || 'This computer'}
                      </span>
                    </span>
                  );
                })}
              </div>
            </div>
          )}

          {/* Add Server + Agent Builder Card */}
          <div className="p-4 rounded-xl border border-sage-hairline bg-sage-subtle/60 space-y-3.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-ink">
                {isAddAgentMode ? 'Select Server Agent' : 'Add Server Agent'}
              </span>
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

            {isDesktopApp && (
              <WorkspaceFolderPicker
                host={builderSshHost}
                value={builderDir}
                onChange={setBuilderDir}
              />
            )}

            {/* Agent Selection */}
            <div className="space-y-2.5">
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-[11px] font-medium text-ink-secondary">Agent</label>
                  {builderSshHost && (
                    <button
                      type="button"
                      disabled={Boolean(builderRemoteMeta?.loading)}
                      onClick={() => void detectRemoteCLIsForHost(builderSshHost)}
                      className="text-[10.5px] text-muted hover:text-ink flex items-center gap-1"
                    >
                      <RefreshCw
                        className={`w-2.5 h-2.5 ${
                          builderRemoteMeta?.loading ? 'animate-spin' : ''
                        }`}
                      />
                      <span>Scan</span>
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {availableBuilderProviders.map((opt) => {
                    const selected = builderProvider === opt.id;
                    return (
                      <div
                        key={opt.id}
                        className={`px-2.5 py-2 rounded-lg border flex items-center justify-between gap-1.5 ${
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
                            onClick={() =>
                              openCLILoginModal(
                                opt.id as 'codex-cli' | 'agy-cli' | 'claude-cli',
                                builderSshHost
                              )
                            }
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

              {!isAddAgentMode && (
                <button
                  type="button"
                  disabled={!available}
                  onClick={handleAddAgentMember}
                  className="disabled:opacity-40 w-full py-2 px-3 rounded-pill border border-ink bg-surface hover:bg-sage-surface text-xs font-semibold text-ink inline-flex items-center justify-center gap-1.5 transition-colors"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                  <span>Add Agent to Squad</span>
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-sage-hairline bg-sage-subtle flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={closeSquadModal}
            className="px-3.5 py-1.5 rounded-pill text-xs text-muted hover:text-ink transition-colors"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isAddAgentMode ? !available : !bundledAgents.length && !available}
            className="disabled:opacity-40 px-4 py-1.5 rounded-pill bg-accent hover:bg-accent-hover text-xs font-semibold text-on-accent transition-colors"
          >
            {isAddAgentMode ? 'Add Agent' : 'Create Squad'}
          </button>
        </div>
      </form>
    </div>
  );
};
