import React, { useEffect, useState } from 'react';
import {
  ArrowDownToLine,
  Check,
  FolderOpen,
  Loader2,
  LogIn,
  Monitor,
  Moon,
  Plus,
  RefreshCw,
  Server,
  Settings,
  Sun,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { isCLIProvider, testLLMConnection } from '../llm/streaming';
import type { CLIProvider, ThemeMode } from '../types';
import type { SSHConfigHostEntry } from '../vite-env';
import { redactSensitiveText } from '../utils/redact';
import { ModelBrandIcon } from './ModelBrandIcon';

export const SettingsModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isSettingsOpen);
  const settings = useAppStore((s) => s.settings);
  const cliStatus = useAppStore((s) => s.cliStatus);
  const isDetectingCLIs = useAppStore((s) => s.isDetectingCLIs);
  const remoteCliStatus = useAppStore((s) => s.remoteCliStatus);
  const appVersion = useAppStore((s) => s.appVersion);
  const updateInfo = useAppStore((s) => s.updateInfo);
  const isCheckingUpdates = useAppStore((s) => s.isCheckingUpdates);
  const updateProgress = useAppStore((s) => s.updateProgress);
  const updateError = useAppStore((s) => s.updateError);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const detectLocalCLIs = useAppStore((s) => s.detectLocalCLIs);
  const checkForAppUpdates = useAppStore((s) => s.checkForAppUpdates);
  const downloadAndOpenAppUpdate = useAppStore((s) => s.downloadAndOpenAppUpdate);
  const addSSHServer = useAppStore((s) => s.addSSHServer);
  const removeSSHServer = useAppStore((s) => s.removeSSHServer);
  const detectRemoteCLIsForHost = useAppStore((s) => s.detectRemoteCLIsForHost);
  const openCLILoginModal = useAppStore((s) => s.openCLILoginModal);

  const isDesktopApp = typeof window !== 'undefined' && Boolean(window.gaziDesktop?.isElectron);

  const [sshConfigHosts, setSshConfigHosts] = useState<SSHConfigHostEntry[]>([]);
  const [manualHostInput, setManualHostInput] = useState('');
  const [testState, setTestState] = useState<{
    status: 'idle' | 'testing' | 'ok' | 'error';
    message?: string;
  }>({ status: 'idle' });

  useEffect(() => {
    if (!isOpen || !isDesktopApp || !window.gaziDesktop?.listSSHConfigHosts) return;
    void window.gaziDesktop
      .listSSHConfigHosts()
      .then((hosts) => {
        setSshConfigHosts(hosts ?? []);
      })
      .catch(() => setSshConfigHosts([]));
  }, [isOpen, isDesktopApp]);

  useEffect(() => {
    setTestState({ status: 'idle' });
  }, [isOpen, settings.activeProvider]);

  if (!isOpen) return null;

  const savedSSHServers = settings.sshServers ?? [];
  const savedAliasSet = new Set(savedSSHServers.map((s) => s.alias));
  const availableSSHConfigHosts = sshConfigHosts.filter((h) => !savedAliasSet.has(h.alias));

  const cliProviders: Array<{ id: CLIProvider; title: string; command: string }> = [
    { id: 'codex-cli', title: 'Codex CLI', command: 'codex' },
    { id: 'agy-cli', title: 'Antigravity CLI', command: 'agy' },
    { id: 'claude-cli', title: 'Claude Code', command: 'claude' },
  ];

  const handlePickWorkingDir = async () => {
    const picked = await window.gaziDesktop?.pickFolder?.();
    if (picked) {
      updateSettings({ cliWorkingDir: picked });
    }
  };

  const handleCheckLocalSignIn = async () => {
    if (!isCLIProvider(settings.activeProvider)) return;
    setTestState({ status: 'testing' });
    const currentProvider = settings.activeProvider;
    try {
      const reply = await testLLMConnection(settings);
      if (useAppStore.getState().settings.activeProvider !== currentProvider) return;
      setTestState({ status: 'ok', message: `Signed in: "${reply.slice(0, 60)}"` });
    } catch (err) {
      if (useAppStore.getState().settings.activeProvider !== currentProvider) return;
      setTestState({
        status: 'error',
        message: redactSensitiveText(err),
      });
    }
  };

  const themeOptions: Array<{ id: ThemeMode; label: string; icon: React.ReactNode }> = [
    { id: 'light', label: 'Light', icon: <Sun className="w-4 h-4" /> },
    { id: 'dark', label: 'Dark', icon: <Moon className="w-4 h-4" /> },
    { id: 'system', label: 'System', icon: <Monitor className="w-4 h-4" /> },
  ];

  const activeTheme = settings.theme ?? 'light';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 backdrop-blur-2xs p-4">
      <div className="w-full max-w-2xl rounded-2xl bg-surface border border-sage-hairline shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b border-sage-hairline bg-sage-subtle flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Settings className="w-[18px] h-[18px] text-ink" />
            <h2 className="text-base font-semibold text-ink">Settings</h2>
          </div>
          <button
            type="button"
            onClick={() => setSettingsOpen(false)}
            aria-label="Close"
            className="p-1.5 rounded-pill text-muted hover:text-ink hover:bg-sage-surface"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-5 bg-surface">
          {/* Theme Selector */}
          <div>
            <label className="block text-sm font-semibold text-ink mb-2">Theme</label>
            <div className="grid grid-cols-3 gap-2.5">
              {themeOptions.map((opt) => {
                const isSelected = activeTheme === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => updateSettings({ theme: opt.id })}
                    className={`px-3.5 py-2.5 rounded-xl border text-[13.5px] font-medium flex items-center justify-center gap-2 transition-colors ${
                      isSelected
                        ? 'bg-sage-surface border-ink text-ink'
                        : 'bg-surface border-sage-hairline text-muted hover:border-muted hover:text-ink'
                    }`}
                  >
                    {opt.icon}
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Local CLI Agents (Desktop App) */}
          {isDesktopApp && (
            <div>
              <div className="flex items-center justify-between mb-2.5">
                <div className="flex items-center gap-2">
                  <Terminal className="w-4 h-4 text-ink" />
                  <label className="text-sm font-semibold text-ink">Local CLI Agents</label>
                </div>
                <button
                  type="button"
                  disabled={isDetectingCLIs}
                  onClick={() => void detectLocalCLIs()}
                  className="text-[12.5px] text-muted hover:text-ink flex items-center gap-1.5 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isDetectingCLIs ? 'animate-spin' : ''}`} />
                  <span>Scan</span>
                </button>
              </div>
              <div className="grid grid-cols-3 gap-2.5">
                {cliProviders.map((cli) => {
                  const info = cliStatus[cli.id];
                  const available = Boolean(info?.available);
                  const loggedIn = info?.loggedIn !== false;
                  const selected = settings.activeProvider === cli.id;
                  return (
                    <div
                      key={cli.id}
                      className={`rounded-xl border transition-all flex flex-col justify-between ${
                        !available
                          ? 'opacity-45 bg-surface border-sage-hairline text-muted'
                          : selected
                          ? 'bg-sage-surface border-ink text-ink'
                          : 'bg-surface border-sage-hairline text-muted hover:border-muted hover:text-ink'
                      }`}
                    >
                      <button
                        key={cli.id}
                        type="button"
                        disabled={!available}
                        onClick={() => {
                          updateSettings({ activeProvider: cli.id });
                          setTestState({ status: 'idle' });
                        }}
                        className="w-full text-left px-3.5 pt-3 pb-2.5 flex flex-col gap-1 disabled:cursor-not-allowed"
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="flex items-center gap-1.5 min-w-0">
                            <ModelBrandIcon
                              provider={cli.id}
                              modelId="default"
                              className="w-4 h-4 shrink-0"
                            />
                            <span className="text-[13.5px] font-semibold truncate">{cli.title}</span>
                          </span>
                          {selected && <Check className="w-4 h-4 text-ink shrink-0" />}
                        </div>
                        <span
                          className={`text-[11.5px] font-mono truncate ${
                            available && !loggedIn
                              ? 'text-danger font-sans font-medium'
                              : 'opacity-75'
                          }`}
                        >
                          {available
                            ? !loggedIn
                              ? 'Sign-in required'
                              : info?.version || 'Installed'
                            : `${cli.command} not found`}
                        </span>
                      </button>

                      {available && !loggedIn && (
                        <div className="px-3.5 pb-2.5">
                          <button
                            type="button"
                            onClick={() => openCLILoginModal(cli.id, null)}
                            className="w-full px-2.5 py-1.5 rounded-pill bg-surface hover:bg-sage-subtle border border-danger/35 text-xs font-semibold text-danger flex items-center justify-center gap-1.5"
                          >
                            <LogIn className="w-3.5 h-3.5" />
                            <span>Sign in</span>
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="mt-3 p-4 rounded-xl bg-sage-subtle border border-sage-hairline space-y-2.5">
                <div className="flex items-center justify-between">
                  <label className="text-[13.5px] font-medium text-ink">Default Local Workspace</label>
                  <button
                    type="button"
                    onClick={() => void handlePickWorkingDir()}
                    className="text-[12.5px] text-muted hover:text-ink flex items-center gap-1.5"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    <span>Choose folder</span>
                  </button>
                </div>
                <input
                  type="text"
                  value={settings.cliWorkingDir}
                  onChange={(e) => updateSettings({ cliWorkingDir: e.target.value })}
                  placeholder="Default (Home directory)"
                  className="w-full rounded-pill bg-surface border border-sage-hairline px-3.5 py-2 text-[13px] font-mono text-ink focus:outline-none focus:border-ink"
                />
              </div>

              {/* Remote SSH Servers (~/.ssh/config) */}
              <div className="mt-5 pt-5 border-t border-sage-hairline-light space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Server className="w-4 h-4 text-ink" />
                    <label className="text-sm font-semibold text-ink">Remote SSH Servers</label>
                  </div>
                  <span className="text-xs font-mono text-muted">~/.ssh/config</span>
                </div>

                {savedSSHServers.length > 0 && (
                  <div className="space-y-2">
                    {savedSSHServers.map((srv) => {
                      const status = remoteCliStatus[srv.alias];
                      const detectedList = cliProviders.filter(
                        (c) => status?.clis?.[c.id]?.available
                      );
                      return (
                        <div
                          key={srv.id}
                          className="px-3.5 py-2.5 rounded-xl bg-sage-subtle border border-sage-hairline flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="text-[13.5px] font-semibold text-ink truncate">
                                {srv.alias}
                              </span>
                              {(srv.user || srv.hostName) && (
                                <span className="text-xs text-muted font-mono truncate">
                                  {srv.user ? `${srv.user}@` : ''}
                                  {srv.hostName || ''}
                                </span>
                              )}
                            </div>
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                              {status?.loading ? (
                                <span className="text-xs text-muted flex items-center gap-1">
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                  Scanning remote CLIs
                                </span>
                              ) : status?.error ? (
                                <span className="text-xs text-danger truncate max-w-[360px]">
                                  {status.error}
                                </span>
                              ) : detectedList.length > 0 ? (
                                detectedList.map((c) => {
                                  const cliLoggedIn = status?.clis?.[c.id]?.loggedIn !== false;
                                  return (
                                    <button
                                      key={c.id}
                                      type="button"
                                      onClick={() => openCLILoginModal(c.id, srv.alias)}
                                      title={
                                        cliLoggedIn
                                          ? `${c.title} (${status?.clis?.[c.id]?.authDetail || 'Signed in'})`
                                          : `Click to sign in to ${c.title} on ${srv.alias}`
                                      }
                                      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[11.5px] transition-colors ${
                                        cliLoggedIn
                                          ? 'bg-surface border-sage-hairline text-ink hover:bg-sage-surface'
                                          : 'bg-danger-surface border-danger/35 text-danger font-medium hover:opacity-90'
                                      }`}
                                    >
                                      <ModelBrandIcon
                                        provider={c.id}
                                        modelId="default"
                                        className="w-3 h-3"
                                      />
                                      <span>{c.command}</span>
                                      {!cliLoggedIn && <span>· Sign in</span>}
                                    </button>
                                  );
                                })
                              ) : (
                                <span className="text-xs text-muted">
                                  No CLIs detected on server
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              disabled={status?.loading}
                              onClick={() => void detectRemoteCLIsForHost(srv.alias)}
                              title="Scan remote CLIs"
                              className="p-1.5 rounded-pill text-muted hover:text-ink hover:bg-sage-surface disabled:opacity-40"
                            >
                              <RefreshCw
                                className={`w-4 h-4 ${status?.loading ? 'animate-spin' : ''}`}
                              />
                            </button>
                            <button
                              type="button"
                              onClick={() => removeSSHServer(srv.alias)}
                              title="Remove server"
                              className="p-1.5 rounded-pill text-muted hover:text-danger hover:bg-danger-surface"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {availableSSHConfigHosts.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[12.5px] text-muted">Add from ~/.ssh/config</div>
                    <div className="flex flex-wrap gap-1.5">
                      {availableSSHConfigHosts.map((h) => (
                        <button
                          key={h.alias}
                          type="button"
                          onClick={() =>
                            addSSHServer({
                              alias: h.alias,
                              hostName: h.hostName,
                              user: h.user,
                              port: h.port,
                            })
                          }
                          title={
                            h.hostName
                              ? `${h.user ? `${h.user}@` : ''}${h.hostName}${h.port ? `:${h.port}` : ''}`
                              : h.alias
                          }
                          className="inline-flex items-center gap-1 px-3 py-1 rounded-pill bg-surface hover:bg-sage-surface border border-sage-hairline hover:border-muted text-[12.5px] font-medium text-ink transition-colors"
                        >
                          <Plus className="w-3.5 h-3.5 text-muted" />
                          <span>{h.alias}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={manualHostInput}
                    onChange={(e) => setManualHostInput(e.target.value)}
                    placeholder="Add custom host (e.g. user@gpu-server)"
                    className="flex-1 rounded-pill bg-surface border border-sage-hairline px-3.5 py-2 text-[13px] font-mono text-ink focus:outline-none focus:border-ink"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && manualHostInput.trim()) {
                        e.preventDefault();
                        addSSHServer({ alias: manualHostInput.trim() });
                        setManualHostInput('');
                      }
                    }}
                  />
                  <button
                    type="button"
                    disabled={!manualHostInput.trim()}
                    onClick={() => {
                      addSSHServer({ alias: manualHostInput.trim() });
                      setManualHostInput('');
                    }}
                    className="px-4 py-2 rounded-pill border border-sage-hairline bg-surface hover:bg-sage-surface disabled:opacity-40 text-[13px] font-medium text-ink"
                  >
                    Add
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* App Updates (Desktop only) */}
          {isDesktopApp && (
            <div className="space-y-2.5 pt-2 border-t border-sage-hairline-light">
              <div className="flex items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="text-[13.5px] font-semibold text-ink">App Updates</div>
                  <div className="text-xs text-muted">
                    GaziGUI v{appVersion}
                    {updateInfo
                      ? updateInfo.updateAvailable
                        ? ` · v${updateInfo.latestVersion} available`
                        : ' · Up to date'
                      : ''}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {updateInfo?.updateAvailable && (
                    <button
                      type="button"
                      disabled={
                        updateProgress?.phase === 'downloading' ||
                        updateProgress?.phase === 'verifying' ||
                        updateProgress?.phase === 'opening'
                      }
                      onClick={() => void downloadAndOpenAppUpdate()}
                      className="px-3.5 py-1.5 rounded-pill bg-accent hover:bg-accent-hover text-xs font-semibold text-on-accent inline-flex items-center gap-1.5 disabled:opacity-40 transition-colors cursor-pointer"
                    >
                      <ArrowDownToLine className="w-3.5 h-3.5" />
                      <span>
                        {updateProgress?.phase === 'downloading'
                          ? `${updateProgress.percent}%`
                          : 'Download & Open'}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isCheckingUpdates}
                    onClick={() => void checkForAppUpdates({ silent: false })}
                    className="px-3.5 py-1.5 rounded-pill border border-sage-hairline bg-surface hover:bg-sage-surface text-xs font-medium text-ink inline-flex items-center gap-1.5 disabled:opacity-40 transition-colors cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isCheckingUpdates ? 'animate-spin' : ''}`} />
                    <span>Check for Updates</span>
                  </button>
                </div>
              </div>
              {updateError && (
                <div className="px-3 py-2 rounded-lg bg-danger-surface border border-danger/25 text-xs text-danger">
                  {updateError}
                </div>
              )}
            </div>
          )}

          {/* Sign-In Check Feedback */}
          {testState.status !== 'idle' && (
            <div
              className={`px-3.5 py-2.5 rounded-xl border text-[13px] ${
                testState.status === 'testing'
                  ? 'bg-sage-subtle border-sage-hairline text-muted'
                  : testState.status === 'ok'
                  ? 'bg-sage-subtle border-ink text-ink font-medium'
                  : 'bg-danger-surface border-danger/25 text-danger'
              }`}
            >
              {testState.status === 'testing' ? 'Checking local sign-in' : testState.message}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-sage-hairline bg-sage-subtle flex items-center justify-between gap-2">
          {isDesktopApp && isCLIProvider(settings.activeProvider) ? (
            <button
              type="button"
              disabled={testState.status === 'testing'}
              onClick={() => void handleCheckLocalSignIn()}
              className="px-4 py-2 rounded-pill border border-sage-hairline bg-surface hover:bg-sage-surface text-[13.5px] font-medium text-ink flex items-center gap-1.5 disabled:opacity-40 transition-colors"
            >
              {testState.status === 'testing' && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>Check Local Sign-In</span>
            </button>
          ) : (
            <div />
          )}

          <button
            type="button"
            onClick={() => setSettingsOpen(false)}
            className="px-5 py-2 rounded-pill bg-accent hover:bg-accent-hover text-[13.5px] font-semibold text-on-accent transition-colors"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
