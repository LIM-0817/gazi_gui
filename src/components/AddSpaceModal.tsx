import React, { useEffect, useState } from 'react';
import { Check, Loader2, Plus, RefreshCw, Server, Trash2, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import type { CLIProvider } from '../types';
import type { SSHConfigHostEntry } from '../vite-env';
import { ModelBrandIcon } from './ModelBrandIcon';
import { useSafeBackdropClose } from '../utils/modalBackdrop';

const CLI_BADGES: Array<{ id: CLIProvider; command: string }> = [
  { id: 'codex-cli', command: 'codex' },
  { id: 'agy-cli', command: 'agy' },
  { id: 'claude-cli', command: 'claude' },
];

export const AddSpaceModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isAddSpaceModalOpen);
  const settings = useAppStore((s) => s.settings);
  const remoteCliStatus = useAppStore((s) => s.remoteCliStatus);
  const setAddSpaceModalOpen = useAppStore((s) => s.setAddSpaceModalOpen);
  const addSSHServer = useAppStore((s) => s.addSSHServer);
  const removeSSHServer = useAppStore((s) => s.removeSSHServer);
  const detectRemoteCLIsForHost = useAppStore((s) => s.detectRemoteCLIsForHost);
  const openNewChatModal = useAppStore((s) => s.openNewChatModal);
  const openCLILoginModal = useAppStore((s) => s.openCLILoginModal);

  const isDesktopApp = typeof window !== 'undefined' && Boolean(window.gaziDesktop?.isElectron);

  const [configHosts, setConfigHosts] = useState<SSHConfigHostEntry[]>([]);
  const [loadingConfig, setLoadingConfig] = useState(false);
  const [manualHost, setManualHost] = useState('');

  const loadConfigHosts = async () => {
    if (!isDesktopApp || !window.gaziDesktop?.listSSHConfigHosts) return;
    setLoadingConfig(true);
    try {
      const hosts = await window.gaziDesktop.listSSHConfigHosts();
      setConfigHosts(hosts ?? []);
    } catch {
      setConfigHosts([]);
    } finally {
      setLoadingConfig(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    void loadConfigHosts();
  }, [isOpen, isDesktopApp]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !useAppStore.getState().cliLoginModalTarget) {
        e.preventDefault();
        setAddSpaceModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, setAddSpaceModalOpen]);

  const backdropProps = useSafeBackdropClose(isOpen, () => setAddSpaceModalOpen(false));

  if (!isOpen) return null;

  const savedServers = settings.sshServers ?? [];
  const savedMap = new Map(savedServers.map((s) => [s.alias, s]));
  const configAliasSet = new Set(configHosts.map((h) => h.alias));
  const customOnlyServers = savedServers.filter((s) => !configAliasSet.has(s.alias));

  const handleAddManual = (e?: React.FormEvent) => {
    e?.preventDefault();
    const clean = manualHost.trim();
    if (!clean) return;
    addSSHServer({ alias: clean });
    setManualHost('');
  };

  return (
    <div
      {...backdropProps}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 backdrop-blur-2xs p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl bg-surface border border-sage-hairline shadow-2xl overflow-hidden flex flex-col max-h-[82vh]"
      >
        <div className="px-5 py-3.5 border-b border-sage-hairline bg-sage-subtle flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Server className="w-4 h-4 text-ink" />
            <h2 className="text-sm font-semibold text-ink">Add SSH Space</h2>
          </div>
          <button
            type="button"
            onClick={() => setAddSpaceModalOpen(false)}
            aria-label="Close"
            className="p-1.5 rounded-pill text-muted hover:text-ink hover:bg-sage-surface"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4 bg-surface">
          {!isDesktopApp ? (
            <div className="p-3.5 rounded-xl bg-sage-subtle border border-sage-hairline text-xs text-ink-secondary leading-relaxed">
              SSH Spaces connect directly to remote hosts defined in{' '}
              <code className="font-mono text-ink">~/.ssh/config</code> inside the GaziGUI desktop
              app.
            </div>
          ) : (
            <>
              <div>
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-semibold text-ink">Hosts in ~/.ssh/config</span>
                  </div>
                  <button
                    type="button"
                    disabled={loadingConfig}
                    onClick={() => void loadConfigHosts()}
                    className="text-[11px] text-muted hover:text-ink flex items-center gap-1 disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3 h-3 ${loadingConfig ? 'animate-spin' : ''}`} />
                    <span>Reload</span>
                  </button>
                </div>

                {configHosts.length === 0 ? (
                  <div className="p-3 rounded-xl bg-sage-subtle border border-sage-hairline text-xs text-muted">
                    No host aliases found in ~/.ssh/config. Add a custom SSH host below.
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {configHosts.map((host) => {
                      const isAdded = savedMap.has(host.alias);
                      const status = remoteCliStatus[host.alias];
                      const detectedClis = CLI_BADGES.filter(
                        (c) => status?.clis?.[c.id]?.available
                      );
                      const targetSummary = [
                        host.user ? `${host.user}@` : '',
                        host.hostName || '',
                        host.port ? `:${host.port}` : '',
                      ].join('');

                      return (
                        <div
                          key={host.alias}
                          className={`px-3 py-2.5 rounded-xl border flex items-center justify-between gap-2.5 transition-colors ${
                            isAdded
                              ? 'bg-sage-surface/70 border-sage-hairline'
                              : 'bg-surface border-sage-hairline hover:border-muted'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-semibold text-ink truncate">
                                {host.alias}
                              </span>
                              {targetSummary && (
                                <span className="text-[10px] font-mono text-muted truncate">
                                  {targetSummary}
                                </span>
                              )}
                            </div>

                            {isAdded && (
                              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                                {status?.loading ? (
                                  <span className="text-[10px] text-muted inline-flex items-center gap-1">
                                    <Loader2 className="w-2.5 h-2.5 animate-spin" />
                                    <span>Scanning remote CLIs</span>
                                  </span>
                                ) : status?.error ? (
                                  <span className="text-[10px] text-danger truncate max-w-[240px]">
                                    {status.error}
                                  </span>
                                ) : detectedClis.length > 0 ? (
                                  detectedClis.map((c) => {
                                    const cliLoggedIn = status?.clis?.[c.id]?.loggedIn !== false;
                                    return (
                                      <button
                                        key={c.id}
                                        type="button"
                                        onClick={() => openCLILoginModal(c.id, host.alias)}
                                        title={
                                          cliLoggedIn
                                            ? status?.clis?.[c.id]?.authDetail || 'Signed in'
                                            : `Sign in to ${c.command} on ${host.alias}`
                                        }
                                        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] transition-colors ${
                                          cliLoggedIn
                                            ? 'bg-surface border-sage-hairline text-ink hover:bg-sage-surface'
                                            : 'bg-danger-surface border-danger/35 text-danger font-medium hover:opacity-90'
                                        }`}
                                      >
                                        <ModelBrandIcon
                                          provider={c.id}
                                          modelId="default"
                                          className="w-2.5 h-2.5"
                                        />
                                        <span>{c.command}</span>
                                        {!cliLoggedIn && <span>· Sign in</span>}
                                      </button>
                                    );
                                  })
                                ) : (
                                  <span className="text-[10px] text-muted">Added to Spaces</span>
                                )}
                              </div>
                            )}
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            {isAdded ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAddSpaceModalOpen(false);
                                    openNewChatModal(host.alias, { lockSpace: true });
                                  }}
                                  className="px-2.5 py-1 rounded-pill bg-surface hover:bg-sage-surface border border-sage-hairline text-[11px] font-medium text-ink transition-colors"
                                >
                                  New Chat
                                </button>
                                <button
                                  type="button"
                                  disabled={status?.loading}
                                  onClick={() => void detectRemoteCLIsForHost(host.alias)}
                                  title="Scan remote CLIs"
                                  className="p-1.5 rounded-pill text-muted hover:text-ink hover:bg-sage-surface disabled:opacity-40"
                                >
                                  <RefreshCw
                                    className={`w-3.5 h-3.5 ${
                                      status?.loading ? 'animate-spin' : ''
                                    }`}
                                  />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => removeSSHServer(host.alias)}
                                  title="Remove from Spaces"
                                  className="p-1.5 rounded-pill text-muted hover:text-danger hover:bg-danger-surface"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                onClick={() =>
                                  addSSHServer({
                                    alias: host.alias,
                                    hostName: host.hostName,
                                    user: host.user,
                                    port: host.port,
                                  })
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-pill bg-accent hover:bg-accent-hover text-on-accent text-[11px] font-semibold transition-colors"
                              >
                                <Plus className="w-3 h-3" />
                                <span>Add</span>
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {customOnlyServers.length > 0 && (
                <div>
                  <div className="text-xs font-semibold text-ink mb-2">Custom SSH Spaces</div>
                  <div className="space-y-1.5">
                    {customOnlyServers.map((srv) => {
                      const status = remoteCliStatus[srv.alias];
                      return (
                        <div
                          key={srv.id}
                          className="px-3 py-2 rounded-xl bg-sage-surface/70 border border-sage-hairline flex items-center justify-between gap-2"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <Check className="w-3.5 h-3.5 text-leaf-green shrink-0" />
                            <span className="text-xs font-semibold text-ink truncate">
                              {srv.alias}
                            </span>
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
                                className={`w-3.5 h-3.5 ${status?.loading ? 'animate-spin' : ''}`}
                              />
                            </button>
                            <button
                              type="button"
                              onClick={() => removeSSHServer(srv.alias)}
                              title="Remove from Spaces"
                              className="p-1.5 rounded-pill text-muted hover:text-danger hover:bg-danger-surface"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <form onSubmit={handleAddManual} className="pt-2 border-t border-sage-hairline-light">
                <label className="block text-xs font-semibold text-ink mb-1.5">
                  Custom SSH Host
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={manualHost}
                    onChange={(e) => setManualHost(e.target.value)}
                    placeholder="user@hostname"
                    className="flex-1 rounded-pill bg-surface border border-sage-hairline px-3 py-1.5 text-xs font-mono text-ink focus:outline-none focus:border-ink"
                  />
                  <button
                    type="submit"
                    disabled={!manualHost.trim()}
                    className="px-3.5 py-1.5 rounded-pill border border-sage-hairline bg-surface hover:bg-sage-surface disabled:opacity-40 text-xs font-medium text-ink transition-colors"
                  >
                    Add
                  </button>
                </div>
              </form>
            </>
          )}
        </div>

        <div className="px-5 py-3 border-t border-sage-hairline bg-sage-subtle flex items-center justify-end">
          <button
            type="button"
            onClick={() => setAddSpaceModalOpen(false)}
            className="px-4 py-1.5 rounded-pill bg-accent hover:bg-accent-hover text-xs font-semibold text-on-accent transition-colors"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
