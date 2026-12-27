import React, { useState } from 'react';
import {
  Check,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Monitor,
  Moon,
  ShieldAlert,
  Sun,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { PROVIDER_MODELS, testLLMConnection } from '../llm/streaming';
import type { LLMProvider, ThemeMode } from '../types';

export const SettingsModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isSettingsOpen);
  const settings = useAppStore((s) => s.settings);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const updateSettings = useAppStore((s) => s.updateSettings);

  const [showKey, setShowKey] = useState(false);
  const [testState, setTestState] = useState<{
    status: 'idle' | 'testing' | 'ok' | 'error';
    message?: string;
  }>({ status: 'idle' });

  if (!isOpen) return null;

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

  const providers: Array<{ id: LLMProvider; title: string; badge: string }> = [
    { id: 'openai', title: 'OpenAI / Compatible', badge: 'GPT-4.1 · GPT-4o · Ollama' },
    { id: 'anthropic', title: 'Anthropic Claude', badge: 'Claude Sonnet 4 · 3.7' },
    { id: 'gemini', title: 'Google Gemini', badge: 'Gemini 2.5 Pro · Flash' },
    { id: 'demo', title: 'Demo Simulator', badge: 'Offline context isolation demo' },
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

          {/* Active Provider Selector */}
          <div>
            <label className="block text-xs font-semibold text-ink mb-2">Active Provider</label>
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
                    className={`text-left p-3 rounded-xl border transition-all flex items-start justify-between ${
                      selected
                        ? 'bg-sage-surface border-ink text-ink'
                        : 'bg-surface border-sage-hairline text-muted hover:border-muted hover:text-ink'
                    }`}
                  >
                    <div>
                      <div className="text-xs font-semibold">{p.title}</div>
                      <div className="text-[11px] opacity-75 mt-0.5">{p.badge}</div>
                    </div>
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

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-ink mb-1">Model ID</label>
                  <input
                    list="openai-models"
                    value={settings.openaiModel}
                    onChange={(e) => updateSettings({ openaiModel: e.target.value })}
                    placeholder="gpt-4.1-mini"
                    className="w-full rounded-pill bg-surface border border-sage-hairline px-3 py-2 text-xs text-ink focus:outline-none focus:border-ink"
                  />
                  <datalist id="openai-models">
                    {PROVIDER_MODELS.openai.models.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-medium text-ink">Base URL</label>
                    <button
                      type="button"
                      onClick={() =>
                        updateSettings({
                          openaiBaseUrl: 'http://localhost:11434/v1',
                          openaiModel: 'llama3.2',
                        })
                      }
                      className="text-[10px] text-muted hover:text-ink underline underline-offset-2"
                    >
                      Use local Ollama
                    </button>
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
              <div>
                <label className="block text-xs font-medium text-ink mb-1">Claude Model ID</label>
                <input
                  list="anthropic-models"
                  value={settings.anthropicModel}
                  onChange={(e) => updateSettings({ anthropicModel: e.target.value })}
                  placeholder="claude-sonnet-4-20250514"
                  className="w-full rounded-pill bg-surface border border-sage-hairline px-3 py-2 text-xs text-ink focus:outline-none focus:border-ink"
                />
                <datalist id="anthropic-models">
                  {PROVIDER_MODELS.anthropic.models.map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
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
              <div>
                <label className="block text-xs font-medium text-ink mb-1">Gemini Model ID</label>
                <input
                  list="gemini-models"
                  value={settings.geminiModel}
                  onChange={(e) => updateSettings({ geminiModel: e.target.value })}
                  placeholder="gemini-2.5-flash"
                  className="w-full rounded-pill bg-surface border border-sage-hairline px-3 py-2 text-xs text-ink focus:outline-none focus:border-ink"
                />
                <datalist id="gemini-models">
                  {PROVIDER_MODELS.gemini.models.map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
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
