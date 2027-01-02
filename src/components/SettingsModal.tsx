import React, { useEffect } from 'react';
import {
  ArrowDownToLine,
  Monitor,
  Moon,
  RefreshCw,
  Settings,
  Sun,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import type { ThemeMode } from '../types';
import { useSafeBackdropClose } from '../utils/modalBackdrop';

export const SettingsModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isSettingsOpen);
  const settings = useAppStore((s) => s.settings);
  const appVersion = useAppStore((s) => s.appVersion);
  const updateInfo = useAppStore((s) => s.updateInfo);
  const isCheckingUpdates = useAppStore((s) => s.isCheckingUpdates);
  const updateProgress = useAppStore((s) => s.updateProgress);
  const updateError = useAppStore((s) => s.updateError);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const checkForAppUpdates = useAppStore((s) => s.checkForAppUpdates);
  const downloadAndOpenAppUpdate = useAppStore((s) => s.downloadAndOpenAppUpdate);

  const isDesktopApp = typeof window !== 'undefined' && Boolean(window.gaziDesktop?.isElectron);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setSettingsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, setSettingsOpen]);

  const backdropProps = useSafeBackdropClose(isOpen, () => setSettingsOpen(false));

  if (!isOpen) return null;

  const themeOptions: Array<{ id: ThemeMode; label: string; icon: React.ReactNode }> = [
    { id: 'light', label: 'Light', icon: <Sun className="w-4 h-4" /> },
    { id: 'dark', label: 'Dark', icon: <Moon className="w-4 h-4" /> },
    { id: 'system', label: 'System', icon: <Monitor className="w-4 h-4" /> },
  ];

  const activeTheme = settings.theme ?? 'light';

  return (
    <div
      {...backdropProps}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 backdrop-blur-2xs p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl bg-surface border border-sage-hairline shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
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
            className="p-1.5 rounded-pill text-muted hover:text-ink hover:bg-sage-surface cursor-pointer"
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
                    className={`px-3.5 py-2.5 rounded-xl border text-[13.5px] font-medium flex items-center justify-center gap-2 transition-colors cursor-pointer ${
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

          {/* App Updates */}
          <div className="space-y-2.5 pt-4 border-t border-sage-hairline-light">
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
              {isDesktopApp && (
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
              )}
            </div>
            {updateError && (
              <div className="px-3 py-2 rounded-lg bg-danger-surface border border-danger/25 text-xs text-danger">
                {updateError}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-sage-hairline bg-sage-subtle flex items-center justify-end">
          <button
            type="button"
            onClick={() => setSettingsOpen(false)}
            className="px-5 py-2 rounded-pill bg-accent hover:bg-accent-hover text-[13.5px] font-semibold text-on-accent transition-colors cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
