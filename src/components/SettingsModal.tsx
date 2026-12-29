import React, { useEffect, useState } from 'react';
import {
  Check,
  Eye,
  EyeOff,
  FolderOpen,
  KeyRound,
  Loader2,
  LogIn,
  Monitor,
  Moon,
  Plus,
  RefreshCw,
  Server,
  ShieldAlert,
  Sun,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { isCLIProvider, testLLMConnection } from '../llm/streaming';
import type { CLIProvider, LLMProvider, ThemeMode } from '../types';
import type { SSHConfigHostEntry } from '../vite-env';
import { ModelBrandIcon } from './ModelBrandIcon';

export const SettingsModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isSettingsOpen);
  const settings = useAppStore((s) => s.settings);
  const cliStatus = useAppStore((s) => s.cliStatus);
  const isDetectingCLIs = useAppStore((s) => s.isDetectingCLIs);
  const remoteCliStatus = useAppStore((s) => s.remoteCliStatus);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const detectLocalCLIs = useAppStore((s) => s.detectLocalCLIs);
  const addSSHServer = useAppStore((s) => s.addSSHServer);
  const removeSSHServer = useAppStore((s) => s.removeSSHServer);
  const detectRemoteCLIsForHost = useAppStore((s) => s.detectRemoteCLIsForHost);
  const openCLILoginModal = useAppStore((s) => s.openCLILoginModal);

  const isDesktopApp = typeof window !== 'undefined' && Boolean(window.gaziDesktop?.isElectron);

  const [showKey, setShowKey] = useState(false);
  const [sshConfigHosts, setSshConfigHosts] = useState<SSHConfigHostEntry[]>([]);
  const [manualHostInput, setManualHostInput] = useState('');
  const [testState, setTestState] = useState<{
    status: 'idle' | 'testing' | 'ok' | 'error';
    message?: string;
  }>({ status: 'idle' });

  useEffect(() => {
    if (!isOpen || !isDesktopApp || !window.gaziDesktop?.listSSHConfigHosts) return;
    void window.gaziDesktop.listSSHConfigHosts().then((hosts) => {
      setSshConfigHosts(hosts ?? []);
    });
  }, [isOpen, isDesktopApp]);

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

  const handleTestConnection = async () => {
    setTestState({ status: 'testing' });
    try {
      const reply = await testLLMConnection(settings);
      setTestState({ status: 'ok', message: `Connected: "${reply.slice(0, 60)}"` });
    } catch (err) {
      setTestState({
        status: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const providers: Array<{ id: LLMProvider; title: string }> = [
    { id: 'openai', title: 'OpenAI / Compatible' },
    { id: 'anthropic', title: 'Anthropic Claude' },
    { id: 'gemini', title: 'Google Gemini' },
    { id: 'demo', title: 'Demo Simulator' },
  ];

  const themeOptions: Array<{ id: ThemeMode; label: string; icon: React.ReactNode }> = [
    { id: 'light', label: 'Light', icon: <Sun className="w-3.5 h-3.5" /> },
    { id: 'dark', label: 'Dark', icon: <Moon className="w-3.5 h-3.5" /> },
    { id: 'system', label: 'System', icon: <Monitor className="w-3.5 h-3.5" /> },
  ];

  const activeTheme = settings.theme ?? 'light';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 backdrop-blur-2xs p-4">
      <div className="w-full max-w-xl rounded-2xl bg-surface border border-sage-hairline shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b border-sage-hairline bg-sage-subtle flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <KeyRound className="w-4 h-4 text-ink" />
            <h2 className="text-sm font-semibold text-ink">Settings</h2>
          </div>
          <button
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
            <label className="block text-xs font-semibold text-ink mb-2">Theme</label>
            <div className="grid grid-cols-3 gap-2">
              {themeOptions.map((opt) => {
                const isSelected = activeTheme === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => updateSettings({ theme: opt.id })}
                    className={`px-3 py-2 rounded-xl border text-xs font-medium flex items-center justify-center gap-2 transition-colors ${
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

          <div className="flex items-start gap-2.5 p-3 rounded-xl bg-sage-subtle border border-sage-hairline text-xs text-ink-secondary leading-relaxed">
            <ShieldAlert className="w-4 h-4 text-ink shrink-0 mt-0.5" />
            <div>
              API keys are stored only in local{' '}
              <code className="px-1 py-0.5 rounded bg-sage-surface border border-sage-hairline font-mono text-[11px] text-ink">
                localStorage
              </code>{' '}
              and sent directly to official provider endpoints.
            </div>
          </div>

          {/* Local CLI Agents (Desktop App) */}
          {isDesktopApp && (
            <div>
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-1.5">
                  <Terminal className="w-3.5 h-3.5 text-ink" />
                  <label className="text-xs font-semibold text-ink">Local CLI Agents</label>
                </div>
                <button
                  type="button"
                  disabled={isDetectingCLIs}
                  onClick={() => void detectLocalCLIs()}
                  className="text-[11px] text-muted hover:text-ink flex items-center gap-1 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3 h-3 ${isDetectingCLIs ? 'animate-spin' : ''}`} />
                  <span>Scan</span>
                </button>
              </div>
              <div className="grid grid-cols-3 gap-2">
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
                        className="w-full text-left px-3 pt-2.5 pb-2 flex flex-col gap-1 disabled:cursor-not-allowed"
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="flex items-center gap-1.5 min-w-0">
                            <ModelBrandIcon provider={cli.id} modelId="default" className="w-3.5 h-3.5 shrink-0" />
                            <span className="text-xs font-semibold truncate">{cli.title}</span>
                          </span>
                          {selected && <Check className="w-3.5 h-3.5 text-ink shrink-0" />}
                        </div>
                        <span
                          className={`text-[10px] font-mono truncate ${
                            available && !loggedIn ? 'text-danger font-sans font-medium' : 'opacity-75'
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
                        <div className="px-3 pb-2">
                          <button
                            type="button"
                            onClick={() => openCLILoginModal(cli.id, null)}
                            className="w-full px-2 py-1 rounded-pill bg-surface hover:bg-sage-subtle border border-danger/35 text-[11px] font-semibold text-danger flex items-center justify-center gap-1"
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

              {isCLIProvider(settings.activeProvider) && (
                <div className="mt-2.5 p-3.5 rounded-xl bg-sage-subtle border border-sage-hairline space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-medium text-ink">Default Local Workspace</label>
                    <button
                      type="button"
                      onClick={() => void handlePickWorkingDir()}
                      className="text-[11px] text-muted hover:text-ink flex items-center gap-1"
                    >
                      <FolderOpen className="w-3 h-3" />
                      <span>Choose folder</span>
                    </button>
                  </div>
                  <input
                    type="text"
                    value={settings.cliWorkingDir}
                    onChange={(e) => updateSettings({ cliWorkingDir: e.target.value })}
                    placeholder="Default (Home directory)"
                    className="w-full rounded-pill bg-surface border border-sage-hairline px-3 py-1.5 text-xs font-mono text-ink focus:outline-none focus:border-ink"
                  />
                </div>
              )}

              {/* Remote SSH Servers (~/.ssh/config) */}
              <div className="mt-4 pt-4 border-t border-sage-hairline-light space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <Server className="w-3.5 h-3.5 text-ink" />
                    <label className="text-xs font-semibold text-ink">
                      Remote SSH Servers
                    </label>
                  </div>
                  <span className="text-[10px] font-mono text-muted">~/.ssh/config</span>
                </div>

                {savedSSHServers.length > 0 && (
                  <div className="space-y-1.5">
                    {savedSSHServers.map((srv) => {
                      const status = remoteCliStatus[srv.alias];
                      const detectedList = cliProviders.filter(
                        (c) => status?.clis?.[c.id]?.available
                      );
                      return (
                        <div
                          key={srv.id}
                          className="px-3 py-2 rounded-xl bg-sage-subtle border border-sage-hairline flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-semibold text-ink truncate">
                                {srv.alias}
                              </span>
                              {(srv.user || srv.hostName) && (
                                <span className="text-[10px] text-muted font-mono truncate">
                                  {srv.user ? `${srv.user}@` : ''}
                                  {srv.hostName || ''}
                                </span>
                              )}
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5">
                              {status?.loading ? (
                                <span className="text-[10px] text-muted flex items-center gap-1">
                                  <Loader2 className="w-2.5 h-2.5 animate-spin" />
                                  Scanning remote CLIs
                                </span>
                              ) : status?.error ? (
                                <span className="text-[10px] text-danger truncate max-w-[320px]">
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
                                <span className="text-[10px] text-muted">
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
                                className={`w-3.5 h-3.5 ${status?.loading ? 'animate-spin' : ''}`}
                              />
                            </button>
                            <button
                              type="button"
                              onClick={() => removeSSHServer(srv.alias)}
                              title="Remove server"
                              className="p-1.5 rounded-pill text-muted hover:text-danger hover:bg-danger-surface"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {availableSSHConfigHosts.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] text-muted">Add from ~/.ssh/config</div>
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
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-pill bg-surface hover:bg-sage-surface border border-sage-hairline hover:border-muted text-[11px] font-medium text-ink transition-colors"
                        >
                          <Plus className="w-3 h-3 text-muted" />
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
                    className="flex-1 rounded-pill bg-surface border border-sage-hairline px-3 py-1.5 text-xs font-mono text-ink focus:outline-none focus:border-ink"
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
                    className="px-3 py-1.5 rounded-pill border border-sage-hairline bg-surface hover:bg-sage-surface disabled:opacity-40 text-xs font-medium text-ink"
                  >
                    Add
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Active Provider Selector */}
          <div>
            <label className="block text-xs font-semibold text-ink mb-2">API Providers</label>
            <div className="grid grid-cols-2 gap-2.5">
              {providers.map((p) => {
                const selected = settings.activeProvider === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      updateSettings({ activeProvider: p.id });
                      setTestState({ status: 'idle' });
                    }}
                    className={`text-left px-3 py-2.5 rounded-xl border transition-all flex items-center justify-between ${
                      selected
                        ? 'bg-sage-surface border-ink text-ink'
                        : 'bg-surface border-sage-hairline text-muted hover:border-muted hover:text-ink'
                    }`}
                  >
                    <div className="text-xs font-semibold">{p.title}</div>
                    {selected && <Check className="w-4 h-4 text-ink shrink-0" />}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Provider Specific Inputs */}
          {settings.activeProvider === 'openai' && (
            <div className="space-y-3 p-4 rounded-xl bg-sage-subtle border border-sage-hairline">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-medium text-ink">OpenAI API Key</label>
                  <button
                    type="button"
                    onClick={() => setShowKey((v) => !v)}
                    className="text-[11px] text-muted hover:text-ink flex items-center gap-1"
                  >
                    {showKey ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                    {showKey ? 'Hide' : 'Show'}
                  </button>
                </div>
                <input
                  type={showKey ? 'text' : 'password'}
                  value={settings.openaiApiKey}
                  onChange={(e) => updateSettings({ openaiApiKey: e.target.value })}
                  placeholder="sk-proj"
                  className="w-full rounded-pill bg-surface border border-sage-hairline px-3 py-2 text-xs text-ink focus:outline-none focus:border-ink"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-medium text-ink">Base URL</label>
                  <div className="flex items-center gap-2.5">
                    {settings.openaiBaseUrl.trim() !== 'https://api.openai.com/v1' && (
                      <button
                        type="button"
                        onClick={() =>
                          updateSettings({
                            openaiBaseUrl: 'https://api.openai.com/v1',
                          })
                        }
                        className="text-[10px] text-muted hover:text-ink underline underline-offset-2"
                      >
                        Reset
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        updateSettings({
                          openaiBaseUrl: 'http://localhost:11434/v1',
                        })
                      }
                      className="text-[10px] text-muted hover:text-ink underline underline-offset-2"
                    >
                      Use local Ollama
                    </button>
                  </div>
                </div>
                <input
                  type="text"
                  value={settings.openaiBaseUrl}
                  onChange={(e) => updateSettings({ openaiBaseUrl: e.target.value })}
                  placeholder="https://api.openai.com/v1"
                  className="w-full rounded-pill bg-surface border border-sage-hairline px-3 py-2 text-xs text-ink focus:outline-none focus:border-ink"
                />
              </div>
            </div>
          )}

          {settings.activeProvider === 'anthropic' && (
            <div className="space-y-3 p-4 rounded-xl bg-sage-subtle border border-sage-hairline">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-medium text-ink">Anthropic API Key</label>
                  <button
                    type="button"
                    onClick={() => setShowKey((v) => !v)}
                    className="text-[11px] text-muted hover:text-ink flex items-center gap-1"
                  >
                    {showKey ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                    {showKey ? 'Hide' : 'Show'}
                  </button>
                </div>
                <input
                  type={showKey ? 'text' : 'password'}
                  value={settings.anthropicApiKey}
                  onChange={(e) => updateSettings({ anthropicApiKey: e.target.value })}
                  placeholder="sk-ant"
                  className="w-full rounded-pill bg-surface border border-sage-hairline px-3 py-2 text-xs text-ink focus:outline-none focus:border-ink"
                />
              </div>
            </div>
          )}

          {settings.activeProvider === 'gemini' && (
            <div className="space-y-3 p-4 rounded-xl bg-sage-subtle border border-sage-hairline">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-medium text-ink">Google Gemini API Key</label>
                  <button
                    type="button"
                    onClick={() => setShowKey((v) => !v)}
                    className="text-[11px] text-muted hover:text-ink flex items-center gap-1"
                  >
                    {showKey ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                    {showKey ? 'Hide' : 'Show'}
                  </button>
                </div>
                <input
                  type={showKey ? 'text' : 'password'}
                  value={settings.geminiApiKey}
                  onChange={(e) => updateSettings({ geminiApiKey: e.target.value })}
                  placeholder="AIzaSy"
                  className="w-full rounded-pill bg-surface border border-sage-hairline px-3 py-2 text-xs text-ink focus:outline-none focus:border-ink"
                />
              </div>
            </div>
          )}

          {/* Global System Prompt */}
          <div>
            <label className="block text-xs font-semibold text-ink mb-1.5">System Prompt</label>
            <textarea
              rows={2}
              value={settings.systemPrompt}
              onChange={(e) => updateSettings({ systemPrompt: e.target.value })}
              className="w-full rounded-xl bg-sage-subtle border border-sage-hairline px-3 py-2 text-xs text-ink focus:outline-none focus:border-ink resize-none"
            />
          </div>

          {/* Connection Test Feedback */}
          {testState.status !== 'idle' && (
            <div
              className={`px-3.5 py-2.5 rounded-xl border text-xs ${
                testState.status === 'testing'
                  ? 'bg-sage-subtle border-sage-hairline text-muted'
                  : testState.status === 'ok'
                  ? 'bg-sage-subtle border-ink text-ink font-medium'
                  : 'bg-danger-surface border-danger/25 text-danger'
              }`}
            >
              {testState.status === 'testing' ? 'Testing LLM connection' : testState.message}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 border-t border-sage-hairline bg-sage-subtle flex items-center justify-between">
          <button
            type="button"
            disabled={testState.status === 'testing'}
            onClick={() => void handleTestConnection()}
            className="px-3.5 py-2 rounded-pill border border-sage-hairline bg-surface hover:bg-sage-surface text-xs font-medium text-ink flex items-center gap-1.5 disabled:opacity-40 transition-colors"
          >
            {testState.status === 'testing' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>Test Connection</span>
          </button>

          <button
            onClick={() => setSettingsOpen(false)}
            className="px-4 py-2 rounded-pill bg-accent hover:bg-accent-hover text-xs font-semibold text-on-accent transition-colors"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
