import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowUp,
  Check,
  Folder,
  FolderOpen,
  Gauge,
  Laptop,
  Loader2,
  LogIn,
  Plus,
  RefreshCw,
  Server,
  Terminal,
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
import type { LLMProvider } from '../types';
import { ModelBrandIcon } from './ModelBrandIcon';
import { formatWorkspaceBadgeName } from './RootSidebar';

function formatEffortChip(level: string): string {
  if (!level || level === 'default') return 'Auto';
  if (level === 'xhigh') return 'XHigh';
  return level.charAt(0).toUpperCase() + level.slice(1);
}

export const NewChatModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isNewChatModalOpen);
  const presetSshHost = useAppStore((s) => s.newChatPresetSshHost);
  const workspaces = useAppStore((s) => s.workspaces);
  const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId);
  const settings = useAppStore((s) => s.settings);
  const cliStatus = useAppStore((s) => s.cliStatus);
  const remoteCliStatus = useAppStore((s) => s.remoteCliStatus);
  const providerModels = useAppStore((s) => s.providerModels);

  const closeNewChatModal = useAppStore((s) => s.closeNewChatModal);
  const createWorkspace = useAppStore((s) => s.createWorkspace);
  const setAddSpaceModalOpen = useAppStore((s) => s.setAddSpaceModalOpen);
  const openCLILoginModal = useAppStore((s) => s.openCLILoginModal);
  const detectLocalCLIs = useAppStore((s) => s.detectLocalCLIs);
  const detectRemoteCLIsForHost = useAppStore((s) => s.detectRemoteCLIsForHost);

  const [selectedSshHost, setSelectedSshHost] = useState<string | null>(null);
  const [workingDir, setWorkingDir] = useState('');
  const [selectedProvider, setSelectedProvider] = useState<LLMProvider>(settings.activeProvider);
  const [selectedModelId, setSelectedModelId] = useState<string>('default');
  const [selectedEffort, setSelectedEffort] = useState<string>(settings.reasoningEffort || 'default');

  const [isRemoteBrowserOpen, setIsRemoteBrowserOpen] = useState(false);
  const [remoteBrowseState, setRemoteBrowseState] = useState<{
    loading: boolean;
    error: string | null;
    currentDir: string;
    dirs: string[];
  }>({ loading: false, error: null, currentDir: '', dirs: [] });

  const isDesktopApp = typeof window !== 'undefined' && Boolean(window.gaziDesktop?.isElectron);
  const sshServers = settings.sshServers ?? [];

  const getDefaultDirForSpace = (host: string | null): string => {
    const recentInSpace = workspaces
      .filter((w) => (w.sshHost?.trim() || null) === host && w.workingDir?.trim())
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (recentInSpace?.workingDir) return recentInSpace.workingDir;
    if (!host) return settings.cliWorkingDir.trim();
    return '~';
  };

  const getSavedModelForProvider = (provider: LLMProvider): string => {
    const hostClis = selectedSshHost ? remoteCliStatus[selectedSshHost]?.clis : cliStatus;
    const avail = isCLIProvider(provider)
      ? hostClis?.[provider]?.models
      : providerModels[provider];
    const raw =
      provider === 'codex-cli'
        ? settings.codexCliModel
        : provider === 'agy-cli'
        ? settings.agyCliModel
        : provider === 'claude-cli'
        ? settings.claudeCliModel
        : provider === 'openai'
        ? settings.openaiModel
        : provider === 'anthropic'
        ? settings.anthropicModel
        : provider === 'gemini'
        ? settings.geminiModel
        : 'context-isolation-simulator';
    return normalizeSubModelId(provider, raw, avail);
  };

  useEffect(() => {
    if (!isOpen) return;
    const activeWs = workspaces.find((w) => w.id === activeWorkspaceId);
    const initialHost =
      presetSshHost !== null ? presetSshHost : activeWs?.sshHost?.trim() || null;

    setSelectedSshHost(initialHost);
    setWorkingDir(getDefaultDirForSpace(initialHost));
    setIsRemoteBrowserOpen(false);

    const hostClis = initialHost ? remoteCliStatus[initialHost]?.clis : cliStatus;
    let initialProvider = settings.activeProvider;
    if (!isProviderConfigured(initialProvider, settings, hostClis)) {
      const firstAvailCli = CLI_PROVIDERS.find((id) => hostClis?.[id]?.available);
      if (firstAvailCli) initialProvider = firstAvailCli;
    }
    setSelectedProvider(initialProvider);
    setSelectedModelId(getSavedModelForProvider(initialProvider));
    setSelectedEffort(settings.reasoningEffort || 'default');
  }, [isOpen, presetSshHost]);

  const handleSelectSpace = (host: string | null) => {
    setSelectedSshHost(host);
    setWorkingDir(getDefaultDirForSpace(host));
    setIsRemoteBrowserOpen(false);
    if (host) {
      if (!remoteCliStatus[host]) {
        void detectRemoteCLIsForHost(host);
      }
    } else {
      void detectLocalCLIs();
    }
  };

  const browseRemoteDir = async (targetPath?: string) => {
    if (!selectedSshHost || !window.gaziDesktop?.listRemoteDirs) return;
    setIsRemoteBrowserOpen(true);
    setRemoteBrowseState((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const res = await window.gaziDesktop.listRemoteDirs(selectedSshHost, targetPath);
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
      if (res.currentDir) {
        setWorkingDir(res.currentDir);
      }
    } catch (err) {
      setRemoteBrowseState((prev) => ({
        ...prev,
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      }));
    }
  };

  const handlePickLocalFolder = async () => {
    const picked = await window.gaziDesktop?.pickFolder?.();
    if (picked) {
      setWorkingDir(picked);
    }
  };

  const recentDirsForSpace = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    const sorted = [...workspaces].sort((a, b) => b.updatedAt - a.updatedAt);
    for (const ws of sorted) {
      const host = ws.sshHost?.trim() || null;
      if (host !== selectedSshHost) continue;
      const dir = ws.workingDir?.trim();
      if (!dir || seen.has(dir)) continue;
      seen.add(dir);
      list.push(dir);
      if (list.length >= 5) break;
    }
    return list;
  }, [workspaces, selectedSshHost]);

  const activeHostCliStatus = selectedSshHost
    ? remoteCliStatus[selectedSshHost]?.clis
    : cliStatus;
  const activeRemoteMeta = selectedSshHost ? remoteCliStatus[selectedSshHost] : null;

  const cliOptions = useMemo(() => {
    if (!isDesktopApp) return [];
    return CLI_PROVIDERS.map((id) => {
      const info = activeHostCliStatus?.[id];
      const available = Boolean(info?.available);
      const loggedIn = info?.loggedIn !== false;
      return {
        id,
        label: PROVIDER_MODELS[id].label,
        subtitle: available
          ? !loggedIn
            ? 'Sign-in required'
            : info?.version || 'Installed'
          : activeRemoteMeta?.loading
          ? 'Scanning'
          : 'Not installed',
        available,
        loggedIn,
      };
    });
  }, [isDesktopApp, activeHostCliStatus, activeRemoteMeta]);

  const apiOptions = useMemo(() => {
    const list: Array<{ id: LLMProvider; label: string; subtitle: string; modelId: string }> = [];
    for (const provider of ['openai', 'anthropic', 'gemini'] as const) {
      if (!isProviderConfigured(provider, settings)) continue;
      if (provider === 'openai' && isLocalOpenAIEndpoint(settings)) {
        const localModels = providerModels.openai;
        if (!localModels || localModels.length === 0) continue;
        list.push({
          id: 'openai',
          label: 'Local LLM',
          subtitle: settings.openaiModel || localModels[0],
          modelId: settings.openaiModel || localModels[0],
        });
        continue;
      }
      const modelId = getSavedModelForProvider(provider);
      list.push({
        id: provider,
        label: PROVIDER_MODELS[provider].label,
        subtitle: modelId,
        modelId,
      });
    }
    list.push({
      id: 'demo',
      label: 'Demo Simulator',
      subtitle: 'Offline context isolation demo',
      modelId: 'context-isolation-simulator',
    });
    return list;
  }, [settings, providerModels]);

  const availableModelsForSelected = useMemo(() => {
    if (isCLIProvider(selectedProvider)) {
      const detected = activeHostCliStatus?.[selectedProvider]?.models;
      return detected && detected.length > 0
        ? detected
        : PROVIDER_MODELS[selectedProvider].models;
    }
    if (selectedProvider === 'demo') return ['context-isolation-simulator'];
    const fetched = providerModels[selectedProvider];
    return fetched && fetched.length > 0 ? fetched : PROVIDER_MODELS[selectedProvider].models;
  }, [selectedProvider, activeHostCliStatus, providerModels]);

  const supportedEfforts = useMemo(() => {
    if (isCLIProvider(selectedProvider)) {
      const map = activeHostCliStatus?.[selectedProvider]?.modelEfforts;
      return map?.[selectedModelId] ?? map?.default ?? ['low', 'medium', 'high', 'xhigh'];
    }
    if (selectedProvider === 'openai' && /^(o[134]|gpt-5)/i.test(selectedModelId)) {
      return ['low', 'medium', 'high'];
    }
    return [];
  }, [selectedProvider, selectedModelId, activeHostCliStatus]);

  useEffect(() => {
    if (supportedEfforts.length === 0) return;
    if (selectedEffort !== 'default' && !supportedEfforts.includes(selectedEffort)) {
      setSelectedEffort('default');
    }
  }, [supportedEfforts, selectedEffort]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeNewChatModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, closeNewChatModal]);

  if (!isOpen) return null;

  const handleSelectProvider = (provider: LLMProvider) => {
    setSelectedProvider(provider);
    setSelectedModelId(getSavedModelForProvider(provider));
  };

  const handleStart = async (providerOverride?: LLMProvider) => {
    const provider = providerOverride ?? selectedProvider;
    const modelId = providerOverride
      ? getSavedModelForProvider(providerOverride)
      : selectedModelId || getSavedModelForProvider(provider);

    await createWorkspace(undefined, undefined, {
      sshHost: selectedSshHost,
      workingDir: workingDir.trim() || undefined,
      provider,
      modelId,
      effort: selectedEffort,
    });
  };

  return (
    <div
      onClick={closeNewChatModal}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 backdrop-blur-2xs p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-2xl bg-surface border border-sage-hairline shadow-2xl overflow-hidden flex flex-col"
      >
        <div className="px-5 py-3.5 border-b border-sage-hairline bg-sage-subtle flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Plus className="w-4 h-4 text-ink" />
            <h2 className="text-sm font-semibold text-ink">New Chat</h2>
          </div>
          <button
            type="button"
            onClick={closeNewChatModal}
            aria-label="Close"
            className="p-1.5 rounded-pill text-muted hover:text-ink hover:bg-sage-surface"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 bg-surface max-h-[78vh] overflow-y-auto">
          {/* 1. Space Selection */}
          {isDesktopApp && (
            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="text-xs font-semibold text-ink">Space</label>
                <button
                  type="button"
                  onClick={() => {
                    closeNewChatModal();
                    setAddSpaceModalOpen(true);
                  }}
                  className="text-[11px] text-muted hover:text-ink flex items-center gap-1"
                >
                  <Plus className="w-3 h-3" />
                  <span>Add SSH server</span>
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => handleSelectSpace(null)}
                  className={`px-3 py-1.5 rounded-pill border text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                    selectedSshHost === null
                      ? 'bg-sage-surface border-ink text-ink'
                      : 'bg-surface border-sage-hairline text-muted hover:border-muted hover:text-ink'
                  }`}
                >
                  <Laptop className="w-3 h-3" />
                  <span>This computer</span>
                </button>
                {sshServers.map((srv) => {
                  const isSelected = selectedSshHost === srv.alias;
                  return (
                    <button
                      key={srv.id}
                      type="button"
                      onClick={() => handleSelectSpace(srv.alias)}
                      className={`px-3 py-1.5 rounded-pill border text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                        isSelected
                          ? 'bg-sage-surface border-ink text-ink'
                          : 'bg-surface border-sage-hairline text-muted hover:border-muted hover:text-ink'
                      }`}
                    >
                      <Server className="w-3 h-3" />
                      <span>{srv.alias}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* 2. Workspace Directory */}
          {isDesktopApp && (
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-xs font-semibold text-ink">Workspace Folder</label>
                {selectedSshHost ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (isRemoteBrowserOpen) {
                        setIsRemoteBrowserOpen(false);
                      } else {
                        void browseRemoteDir(workingDir.trim() || undefined);
                      }
                    }}
                    className="text-[11px] text-muted hover:text-ink flex items-center gap-1"
                  >
                    <FolderOpen className="w-3 h-3" />
                    <span>{isRemoteBrowserOpen ? 'Hide browser' : 'Browse remote'}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handlePickLocalFolder()}
                    className="text-[11px] text-muted hover:text-ink flex items-center gap-1"
                  >
                    <FolderOpen className="w-3 h-3" />
                    <span>Choose folder</span>
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={workingDir}
                  onChange={(e) => setWorkingDir(e.target.value)}
                  placeholder={selectedSshHost ? '~/project-folder' : '/path/to/workspace'}
                  className="flex-1 rounded-pill bg-sage-subtle border border-sage-hairline px-3 py-1.5 text-xs font-mono text-ink focus:outline-none focus:border-ink"
                />
              </div>

              {recentDirsForSpace.length > 0 && (
                <div className="mt-1.5 flex flex-wrap items-center gap-1">
                  {recentDirsForSpace.map((dir) => {
                    const active = workingDir.trim() === dir;
                    return (
                      <button
                        key={dir}
                        type="button"
                        onClick={() => setWorkingDir(dir)}
                        title={dir}
                        className={`px-2 py-0.5 rounded-full border text-[10.5px] font-mono transition-colors ${
                          active
                            ? 'bg-sage-surface border-muted text-ink'
                            : 'bg-surface border-sage-hairline text-muted hover:text-ink'
                        }`}
                      >
                        @ {formatWorkspaceBadgeName(dir)}
                      </button>
                    );
                  })}
                </div>
              )}

              {selectedSshHost && isRemoteBrowserOpen && (
                <div className="mt-2 rounded-xl border border-sage-hairline bg-sage-subtle p-2.5 space-y-2">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-mono text-ink truncate">
                      {remoteBrowseState.currentDir || '~'}
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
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
                          const parent = idx <= 0 ? '/' : cur.slice(0, idx);
                          void browseRemoteDir(parent);
                        }}
                        className="px-2 py-0.5 rounded bg-surface border border-sage-hairline text-ink-secondary hover:text-ink disabled:opacity-40 inline-flex items-center gap-1"
                      >
                        <ArrowUp className="w-3 h-3" />
                        <span>Up</span>
                      </button>
                    </div>
                  </div>

                  {remoteBrowseState.loading ? (
                    <div className="py-3 flex items-center justify-center gap-1.5 text-xs text-muted">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Loading folders</span>
                    </div>
                  ) : remoteBrowseState.error ? (
                    <div className="text-[11px] text-danger">{remoteBrowseState.error}</div>
                  ) : remoteBrowseState.dirs.length === 0 ? (
                    <div className="text-[11px] text-muted py-1">No subfolders in this directory</div>
                  ) : (
                    <div className="max-h-36 overflow-y-auto grid grid-cols-2 gap-1">
                      {remoteBrowseState.dirs.map((dirName) => {
                        const base = (remoteBrowseState.currentDir || '').replace(/\/+$/, '');
                        const nextPath = `${base}/${dirName}` || `/${dirName}`;
                        return (
                          <button
                            key={dirName}
                            type="button"
                            onClick={() => void browseRemoteDir(nextPath)}
                            className="px-2 py-1 rounded-lg bg-surface hover:bg-sage-surface border border-sage-hairline text-left text-[11px] font-mono text-ink flex items-center gap-1.5 truncate transition-colors"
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

          {/* 3. Code Agents */}
          {cliOptions.length > 0 && (
            <div>
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-1.5">
                  <Terminal className="w-3.5 h-3.5 text-ink" />
                  <label className="text-xs font-semibold text-ink">
                    {selectedSshHost ? `Code Agents (${selectedSshHost})` : 'Code Agents'}
                  </label>
                </div>
                <button
                  type="button"
                  disabled={Boolean(activeRemoteMeta?.loading)}
                  onClick={() => {
                    if (selectedSshHost) {
                      void detectRemoteCLIsForHost(selectedSshHost);
                    } else {
                      void detectLocalCLIs();
                    }
                  }}
                  className="text-[11px] text-muted hover:text-ink flex items-center gap-1 disabled:opacity-50"
                >
                  <RefreshCw
                    className={`w-3 h-3 ${activeRemoteMeta?.loading ? 'animate-spin' : ''}`}
                  />
                  <span>Scan</span>
                </button>
              </div>
              {activeRemoteMeta?.error && (
                <div className="mb-2 px-3 py-2 rounded-xl bg-danger-surface border border-danger/20 text-[11px] text-danger">
                  {activeRemoteMeta.error}
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {cliOptions.map((opt) => {
                  const isSelected = selectedProvider === opt.id;
                  return (
                    <div
                      key={opt.id}
                      className={`rounded-xl border transition-all flex flex-col justify-between ${
                        !opt.available
                          ? 'opacity-40 bg-surface border-sage-hairline text-muted'
                          : isSelected
                          ? 'bg-sage-surface border-ink text-ink'
                          : 'bg-surface border-sage-hairline text-muted hover:border-muted hover:text-ink'
                      }`}
                    >
                      <button
                        type="button"
                        disabled={!opt.available}
                        onClick={() => handleSelectProvider(opt.id)}
                        onDoubleClick={() => {
                          if (opt.available) void handleStart(opt.id);
                        }}
                        className="w-full text-left px-3 pt-2.5 pb-2 flex flex-col gap-1 disabled:cursor-not-allowed"
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="flex items-center gap-1.5 min-w-0">
                            <ModelBrandIcon
                              provider={opt.id}
                              modelId="default"
                              className="w-3.5 h-3.5 shrink-0"
                            />
                            <span className="text-xs font-semibold truncate">{opt.label}</span>
                          </span>
                          {isSelected && <Check className="w-3.5 h-3.5 text-ink shrink-0" />}
                        </div>
                        <span
                          className={`text-[10px] font-mono truncate ${
                            opt.available && !opt.loggedIn ? 'text-danger font-sans font-medium' : 'opacity-75'
                          }`}
                        >
                          {opt.subtitle}
                        </span>
                      </button>

                      {opt.available && !opt.loggedIn && (
                        <div className="px-3 pb-2">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleSelectProvider(opt.id);
                              openCLILoginModal(opt.id, selectedSshHost);
                            }}
                            className="w-full px-2 py-1 rounded-pill bg-surface hover:bg-sage-subtle border border-danger/35 text-[11px] font-semibold text-danger flex items-center justify-center gap-1 transition-colors"
                          >
                            <LogIn className="w-3 h-3" />
                            <span>Sign in</span>
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* 4. Model & Reasoning Effort Quick Bar */}
          {(availableModelsForSelected.length > 1 || supportedEfforts.length > 0) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 rounded-xl bg-sage-subtle border border-sage-hairline">
              <div>
                <label className="block text-[11px] font-semibold text-ink mb-1">Model</label>
                <select
                  value={selectedModelId}
                  onChange={(e) => setSelectedModelId(e.target.value)}
                  className="w-full rounded-pill bg-surface border border-sage-hairline px-2.5 py-1.5 text-xs text-ink focus:outline-none focus:border-ink"
                >
                  {availableModelsForSelected.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>

              {supportedEfforts.length > 0 && (
                <div>
                  <label className="text-[11px] font-semibold text-ink mb-1 flex items-center gap-1">
                    <Gauge className="w-3 h-3 text-muted" />
                    <span>Reasoning Effort</span>
                  </label>
                  <div className="flex flex-wrap gap-1">
                    {['default', ...supportedEfforts].map((level) => {
                      const active = selectedEffort === level;
                      return (
                        <button
                          key={level}
                          type="button"
                          onClick={() => setSelectedEffort(level)}
                          className={`px-2 py-1 rounded-pill border text-[11px] font-medium transition-colors ${
                            active
                              ? 'bg-accent border-accent text-on-accent'
                              : 'bg-surface border-sage-hairline text-muted hover:text-ink'
                          }`}
                        >
                          {formatEffortChip(level)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 5. Other API / Local Providers */}
          <div>
            <label className="block text-xs font-semibold text-ink mb-2">
              {cliOptions.length > 0 ? 'API & Local Providers' : 'Provider'}
            </label>
            <div className="grid grid-cols-2 gap-2">
              {apiOptions.map((opt) => {
                const isSelected = selectedProvider === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => handleSelectProvider(opt.id)}
                    onDoubleClick={() => void handleStart(opt.id)}
                    className={`text-left px-3 py-2.5 rounded-xl border transition-all flex items-center justify-between gap-2 ${
                      isSelected
                        ? 'bg-sage-surface border-ink text-ink'
                        : 'bg-surface border-sage-hairline text-muted hover:border-muted hover:text-ink'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <ModelBrandIcon
                        provider={opt.id}
                        modelId={opt.modelId}
                        className="w-3.5 h-3.5 shrink-0"
                      />
                      <span className="min-w-0">
                        <span className="block text-xs font-semibold truncate">{opt.label}</span>
                        <span className="block text-[10px] opacity-75 truncate">
                          {opt.subtitle}
                        </span>
                      </span>
                    </span>
                    {isSelected && <Check className="w-3.5 h-3.5 text-ink shrink-0" />}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-sage-hairline bg-sage-subtle flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={closeNewChatModal}
            className="px-3.5 py-1.5 rounded-pill text-xs text-muted hover:text-ink transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleStart()}
            className="px-4 py-1.5 rounded-pill bg-accent hover:bg-accent-hover text-xs font-semibold text-on-accent transition-colors"
          >
            Start Chat
          </button>
        </div>
      </div>
    </div>
  );
};
