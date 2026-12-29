import { useEffect, useRef, useState } from 'react';
import { ArrowUp, Folder, FolderOpen, Loader2 } from 'lucide-react';
import { formatWorkspaceBadgeName } from './RootSidebar';

const empty = { loading: false, error: '', currentDir: '', dirs: [] as string[] };

export function WorkspaceFolderPicker({ host, value, onChange, recentDirs = [] }: {
  host: string | null;
  value: string;
  onChange: (path: string) => void;
  recentDirs?: string[];
}) {
  const [isRemoteBrowserOpen, setIsRemoteBrowserOpen] = useState(false);
  const [remoteBrowseState, setRemoteBrowseState] = useState(empty);
  const request = useRef(0);

  const closeBrowser = () => {
    request.current++;
    setIsRemoteBrowserOpen(false);
    setRemoteBrowseState(empty);
  };
  useEffect(() => {
    closeBrowser();
    return () => { request.current++; };
  }, [host]);

  const editPath = (path: string) => {
    closeBrowser();
    onChange(path);
  };

  const browseRemoteDir = async (path?: string) => {
    if (!host || !window.gaziDesktop?.listRemoteDirs) return;
    const id = ++request.current;
    setIsRemoteBrowserOpen(true);
    setRemoteBrowseState(prev => ({ ...prev, loading: true, error: '' }));
    try {
      const res = await window.gaziDesktop.listRemoteDirs(host, path);
      if (id !== request.current) return;
      if (!res.ok) throw new Error(res.error || 'Unable to list remote folders');
      setRemoteBrowseState({ ...empty, currentDir: res.currentDir, dirs: res.dirs });
      if (res.currentDir) onChange(res.currentDir);
    } catch (err) {
      if (id === request.current) {
        setRemoteBrowseState({ ...empty, error: err instanceof Error ? err.message : String(err) });
      }
    }
  };

  const handlePickLocalFolder = async () => {
    const id = ++request.current;
    const picked = await window.gaziDesktop?.pickFolder?.();
    if (id === request.current && picked) onChange(picked);
  };

  return (
    <div>
      <div className="flex items-center justify-between mb-1.5">
        <label className="text-xs font-semibold text-ink">Workspace Folder</label>
        {host ? (
          <button
            type="button"
            onClick={() => {
              if (isRemoteBrowserOpen) {
                closeBrowser();
              } else {
                void browseRemoteDir(value.trim() || undefined);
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
          value={value}
          onChange={(e) => editPath(e.target.value)}
          placeholder={host ? '~/project-folder' : '/path/to/workspace'}
          className="flex-1 rounded-pill bg-sage-subtle border border-sage-hairline px-3 py-1.5 text-xs font-mono text-ink focus:outline-none focus:border-ink"
        />
      </div>

      {recentDirs.length > 0 && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1">
          {recentDirs.map((dir) => {
            const active = value.trim() === dir;
            return (
              <button
                key={dir}
                type="button"
                onClick={() => editPath(dir)}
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

      {host && isRemoteBrowserOpen && (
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
                const nextPath = `${base}/${dirName}`;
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
  );
}
