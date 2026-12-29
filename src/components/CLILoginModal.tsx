import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  KeyRound,
  Laptop,
  Loader2,
  LogIn,
  RefreshCw,
  Server,
  Terminal,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { PROVIDER_MODELS } from '../llm/streaming';
import { ModelBrandIcon } from './ModelBrandIcon';

export const CLILoginModal: React.FC = () => {
  const target = useAppStore((s) => s.cliLoginModalTarget);
  const closeCLILoginModal = useAppStore((s) => s.closeCLILoginModal);
  const detectLocalCLIs = useAppStore((s) => s.detectLocalCLIs);
  const detectRemoteCLIsForHost = useAppStore((s) => s.detectRemoteCLIsForHost);

  const [checkingStatus, setCheckingStatus] = useState(false);
  const [authStatus, setAuthStatus] = useState<{
    loggedIn: boolean;
    detail: string | null;
  } | null>(null);

  const [isStreamingLogin, setIsStreamingLogin] = useState(false);
  const [loginOutput, setLoginOutput] = useState('');
  const [detectedUrl, setDetectedUrl] = useState<string | null>(null);
  const [detectedCode, setDetectedCode] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [authCodeInput, setAuthCodeInput] = useState('');

  const [apiKeyInput, setApiKeyInput] = useState('');
  const [isSavingApiKey, setIsSavingApiKey] = useState(false);
  const [feedbackMsg, setFeedbackMsg] = useState<{
    kind: 'ok' | 'error' | 'info';
    text: string;
  } | null>(null);
  const [terminalOpened, setTerminalOpened] = useState(false);

  const checkingRef = useRef(false);
  const activeLoginIdRef = useRef<string | null>(null);

  const provider = target?.provider ?? null;
  const sshHost = target?.sshHost ?? null;

  const refreshStatus = async (syncStoreOnSuccess = true) => {
    if (!provider || !window.gaziDesktop?.checkCLIAuth) return;
    if (checkingRef.current) return;
    checkingRef.current = true;
    setCheckingStatus(true);
    try {
      const res = await window.gaziDesktop.checkCLIAuth(provider, sshHost ?? undefined);
      setAuthStatus(res);
      if (res.loggedIn && syncStoreOnSuccess) {
        if (sshHost) {
          void detectRemoteCLIsForHost(sshHost);
        } else {
          void detectLocalCLIs();
        }
      }
    } catch {
      setFeedbackMsg({kind: 'error', text: 'Unable to verify sign-in.'});
    } finally {
      checkingRef.current = false;
      setCheckingStatus(false);
    }
  };

  useEffect(() => {
    if (!target) return;
    void refreshStatus(true);

    return () => {
      if (activeLoginIdRef.current) {
        window.gaziDesktop?.abortCLILogin?.(activeLoginIdRef.current);
        activeLoginIdRef.current = null;
      }
    };
  }, [target?.provider, target?.sshHost]);

  // Auto-check auth status when window regains focus or while waiting on Terminal login
  useEffect(() => {
    if (!target || authStatus?.loggedIn) return;
    const onFocus = () => {
      void refreshStatus(true);
    };
    window.addEventListener('focus', onFocus);

    let timer: ReturnType<typeof setInterval> | null = null;
    if (terminalOpened) {
      timer = setInterval(() => {
        void refreshStatus(true);
      }, 3000);
    }
    return () => {
      window.removeEventListener('focus', onFocus);
      if (timer) clearInterval(timer);
    };
  }, [target, terminalOpened, authStatus?.loggedIn]);

  useEffect(() => {
    if (!target) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeCLILoginModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [target, closeCLILoginModal]);

  if (!target || !provider) return null;

  const agentLabel = PROVIDER_MODELS[provider].label;

  const handleStartBrowserOrDeviceLogin = () => {
    if (!window.gaziDesktop?.startCLILogin) return;
    if (activeLoginIdRef.current) {
      window.gaziDesktop.abortCLILogin?.(activeLoginIdRef.current);
    }
    const loginId = `login_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    activeLoginIdRef.current = loginId;
    setIsStreamingLogin(true);
    setLoginOutput('');
    setDetectedUrl(null);
    setDetectedCode(null);
    setFeedbackMsg(null);

    window.gaziDesktop.startCLILogin(
      {
        loginId,
        provider,
        sshHost: sshHost ?? undefined,
        mode: sshHost ? 'device' : 'default',
      },
      (ev) => {
        if (activeLoginIdRef.current !== loginId) return;
        if (ev.type === 'output') {
          setLoginOutput((prev) => (prev + ev.text).slice(-16_384));
          if (ev.url) {
            try {
              const url = new URL(ev.url);
              if (url.protocol === 'https:' && !url.username && !url.password) {
                setDetectedUrl(url.href);
              }
            } catch { /* CLI output may include partial URLs. */ }
          }
          if (ev.deviceCode) setDetectedCode(ev.deviceCode);
          return;
        }
        if (ev.type === 'done') {
          activeLoginIdRef.current = null;
          setIsStreamingLogin(false);
          if (ev.ok) {
            setFeedbackMsg({
              kind: 'ok',
              text: ev.message || `Signed in to ${agentLabel}`,
            });
            void refreshStatus(true);
          } else {
            setFeedbackMsg({
              kind: 'error',
              text: ev.message || 'Sign-in did not complete',
            });
          }
          return;
        }
        if (ev.type === 'error') {
          activeLoginIdRef.current = null;
          setIsStreamingLogin(false);
          setFeedbackMsg({ kind: 'error', text: ev.message });
        }
      }
    );
  };

  const handleCopyCode = async () => {
    if (!detectedCode) return;
    try {
      await navigator.clipboard.writeText(detectedCode);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      // ignore
    }
  };

  const handleOpenUrl = async () => {
    if (!detectedUrl) return;
    if (detectedCode) {
      void handleCopyCode();
    }
    try {
      await window.gaziDesktop?.openExternalUrl?.(detectedUrl);
    } catch {
      setFeedbackMsg({kind: 'error', text: 'Unable to open the sign-in URL.'});
    }
  };

  const handleSubmitAuthCode = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeLoginIdRef.current || !authCodeInput.trim()) return;
    window.gaziDesktop?.sendCLILoginInput?.(activeLoginIdRef.current, authCodeInput.trim());
    setAuthCodeInput('');
  };

  const handleOpenInTerminal = async () => {
    const res = await window.gaziDesktop?.openCLILoginInTerminal?.({
      provider,
      sshHost: sshHost ?? undefined,
    }).catch(() => ({ ok: false, error: 'Unable to open the sign-in terminal.' }));
    if (res?.ok) {
      setTerminalOpened(true);
      setFeedbackMsg({
        kind: 'info',
        text: 'Opened login session in macOS Terminal. GaziGUI will detect sign-in automatically once finished.',
      });
    } else if (res?.error) {
      setFeedbackMsg({ kind: 'error', text: res.error });
    }
  };

  const handleLoginWithApiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!apiKeyInput.trim() || !window.gaziDesktop?.loginCLIWithApiKey) return;
    setIsSavingApiKey(true);
    setFeedbackMsg(null);
    try {
      const res = await window.gaziDesktop.loginCLIWithApiKey({
        provider,
        sshHost: sshHost ?? undefined,
        apiKey: apiKeyInput.trim(),
      });
      if (res.ok) {
        setApiKeyInput('');
        setFeedbackMsg({ kind: 'ok', text: res.message || 'Signed in with API key' });
        await refreshStatus(true);
      } else {
        setFeedbackMsg({ kind: 'error', text: res.message });
      }
    } catch {
      setFeedbackMsg({kind: 'error', text: 'Unable to save the API key.'});
    } finally {
      setIsSavingApiKey(false);
    }
  };

  return (
    <div
      onClick={closeCLILoginModal}
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/30 backdrop-blur-2xs p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-2xl bg-surface border border-sage-hairline shadow-2xl overflow-hidden flex flex-col max-h-[86vh]"
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-sage-hairline bg-sage-subtle flex items-center justify-between">
          <div className="flex items-center gap-2 min-w-0">
            <ModelBrandIcon provider={provider} modelId="default" className="w-4 h-4 shrink-0" />
            <h2 className="text-sm font-semibold text-ink truncate">
              Sign in to {agentLabel}
            </h2>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-surface border border-sage-hairline text-[11px] font-medium text-ink-secondary shrink-0">
              {sshHost ? <Server className="w-3 h-3" /> : <Laptop className="w-3 h-3" />}
              <span>{sshHost || 'This computer'}</span>
            </span>
          </div>
          <button
            type="button"
            onClick={closeCLILoginModal}
            aria-label="Close"
            className="p-1.5 rounded-pill text-muted hover:text-ink hover:bg-sage-surface"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4 bg-surface">
          {/* Current Status Banner */}
          <div className="px-3.5 py-2.5 rounded-xl bg-sage-subtle border border-sage-hairline flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {checkingStatus ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-muted shrink-0" />
              ) : authStatus?.loggedIn ? (
                <Check className="w-4 h-4 text-leaf-green shrink-0" />
              ) : (
                <LogIn className="w-3.5 h-3.5 text-muted shrink-0" />
              )}
              <span className="text-xs font-medium text-ink truncate">
                {checkingStatus
                  ? 'Checking authentication status'
                  : authStatus?.loggedIn
                  ? authStatus.detail || 'Signed in'
                  : authStatus?.detail || 'Not signed in'}
              </span>
            </div>
            <button
              type="button"
              disabled={checkingStatus}
              onClick={() => void refreshStatus(true)}
              className="text-[11px] text-muted hover:text-ink flex items-center gap-1 shrink-0 disabled:opacity-40"
            >
              <RefreshCw className={`w-3 h-3 ${checkingStatus ? 'animate-spin' : ''}`} />
              <span>Verify</span>
            </button>
          </div>

          {/* Method 1: Browser / Device Auth Sign-In */}
          <div className="p-4 rounded-xl border border-sage-hairline bg-surface space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-xs font-semibold text-ink">
                  {sshHost ? 'Device & Browser Sign-In' : 'Browser OAuth Sign-In'}
                </div>
                <div className="text-[11px] text-muted mt-0.5">
                  {provider === 'codex-cli'
                    ? sshHost
                      ? 'Runs codex login --device-auth on the server and gives you a sign-in link and code'
                      : 'Opens your browser to sign in with your ChatGPT account'
                    : provider === 'agy-cli'
                    ? sshHost
                      ? 'Runs agy login --no-browser so you can authorize in your browser and paste the code'
                      : 'Opens your browser to sign in with your Google account'
                    : 'Starts Claude Code account authentication'}
                </div>
              </div>

              <button
                type="button"
                disabled={isStreamingLogin}
                onClick={handleStartBrowserOrDeviceLogin}
                className="px-3.5 py-1.5 rounded-pill bg-accent hover:bg-accent-hover text-on-accent text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 disabled:opacity-50 transition-colors"
              >
                {isStreamingLogin ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Waiting</span>
                  </>
                ) : (
                  <>
                    <LogIn className="w-3.5 h-3.5" />
                    <span>Start Sign-In</span>
                  </>
                )}
              </button>
            </div>

            {detectedCode && (
              <div className="px-3.5 py-2.5 rounded-xl bg-sage-subtle border border-sage-hairline flex items-center justify-between gap-3">
                <div>
                  <div className="text-[10.5px] uppercase tracking-wider font-semibold text-muted">
                    One-Time Device Code
                  </div>
                  <div className="text-base font-mono font-bold tracking-wider text-ink mt-0.5">
                    {detectedCode}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleCopyCode()}
                  className="px-3 py-1.5 rounded-pill border border-sage-hairline bg-surface hover:bg-sage-surface text-xs font-medium text-ink inline-flex items-center gap-1.5"
                >
                  {copiedCode ? <Check className="w-3.5 h-3.5 text-leaf-green" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedCode ? 'Copied' : 'Copy Code'}</span>
                </button>
              </div>
            )}

            {detectedUrl && (
              <button
                type="button"
                onClick={() => void handleOpenUrl()}
                className="w-full px-3.5 py-2 rounded-xl bg-sage-surface hover:bg-accent-tint-strong border border-sage-hairline text-xs font-semibold text-ink flex items-center justify-center gap-2 transition-colors"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>
                  {detectedCode ? 'Copy Code & Open' : 'Open'} {new URL(detectedUrl).hostname}
                </span>
              </button>
            )}

            {loginOutput && (
              <pre className="max-h-36 overflow-y-auto p-3 rounded-xl bg-sage-subtle border border-sage-hairline text-[11px] font-mono text-ink-secondary whitespace-pre-wrap break-all leading-relaxed">
                {loginOutput}
              </pre>
            )}

            {isStreamingLogin && (provider === 'agy-cli' || provider === 'claude-cli') && (
              <form onSubmit={handleSubmitAuthCode} className="flex items-center gap-2">
                <input
                  type="password"
                  autoComplete="off"
                  value={authCodeInput}
                  onChange={(e) => setAuthCodeInput(e.target.value)}
                  placeholder="Paste authorization code here if prompted"
                  className="flex-1 rounded-pill bg-sage-subtle border border-sage-hairline px-3 py-1.5 text-xs font-mono text-ink focus:outline-none focus:border-ink"
                />
                <button
                  type="submit"
                  disabled={!authCodeInput.trim()}
                  className="px-3 py-1.5 rounded-pill border border-sage-hairline bg-surface hover:bg-sage-surface text-xs font-medium text-ink disabled:opacity-40"
                >
                  Submit
                </button>
              </form>
            )}
          </div>

          {/* Method 2: Interactive Terminal Fallback (Works for all interactive CLI TUIs) */}
          <div className="p-3.5 rounded-xl border border-sage-hairline bg-sage-subtle flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-ink flex items-center gap-1.5">
                <Terminal className="w-3.5 h-3.5 text-ink-secondary shrink-0" />
                <span>Interactive Terminal Login</span>
              </div>
              <div className="text-[11px] text-muted mt-0.5">
                Opens macOS Terminal to complete interactive CLI prompts directly
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleOpenInTerminal()}
              className="px-3 py-1.5 rounded-pill border border-sage-hairline bg-surface hover:bg-sage-surface text-xs font-medium text-ink shrink-0 transition-colors"
            >
              Open in Terminal
            </button>
          </div>

          {/* Method 3: Codex API Key Login (`codex login --with-api-key`) */}
          {provider === 'codex-cli' && (
            <form
              onSubmit={(e) => void handleLoginWithApiKey(e)}
              className="p-3.5 rounded-xl border border-sage-hairline bg-surface space-y-2"
            >
              <div className="text-xs font-semibold text-ink flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-ink-secondary" />
                <span>Or Sign In with OpenAI API Key</span>
              </div>
              {sshHost && (
                <p className="text-[11px] text-muted break-all">
                  The key will be sent over SSH and saved by Codex on {sshHost}.
                </p>
              )}
              <div className="flex items-center gap-2">
                <input
                  type="password"
                  autoComplete="off"
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                  placeholder="sk-proj"
                  className="flex-1 rounded-pill bg-sage-subtle border border-sage-hairline px-3 py-1.5 text-xs font-mono text-ink focus:outline-none focus:border-ink"
                />
                <button
                  type="submit"
                  disabled={!apiKeyInput.trim() || isSavingApiKey}
                  className="px-3.5 py-1.5 rounded-pill border border-sage-hairline bg-surface hover:bg-sage-surface text-xs font-medium text-ink disabled:opacity-40 inline-flex items-center gap-1.5"
                >
                  {isSavingApiKey && <Loader2 className="w-3 h-3 animate-spin" />}
                  <span>Save Key</span>
                </button>
              </div>
            </form>
          )}

          {feedbackMsg && (
            <div
              className={`px-3.5 py-2.5 rounded-xl border text-xs ${
                feedbackMsg.kind === 'ok'
                  ? 'bg-sage-subtle border-leaf-green/50 text-ink font-medium'
                  : feedbackMsg.kind === 'error'
                  ? 'bg-danger-surface border-danger/25 text-danger'
                  : 'bg-sage-subtle border-sage-hairline text-ink-secondary'
              }`}
            >
              {feedbackMsg.text}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-sage-hairline bg-sage-subtle flex items-center justify-end">
          <button
            type="button"
            onClick={closeCLILoginModal}
            className="px-4 py-1.5 rounded-pill bg-accent hover:bg-accent-hover text-xs font-semibold text-on-accent transition-colors"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
