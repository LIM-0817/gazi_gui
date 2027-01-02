import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  File,
  FileCode2,
  FileImage,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  FolderTree,
  Loader2,
  Maximize2,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { resolveThreadTarget, useAppStore } from '../store/useAppStore';
import type { WorkspaceFileEntry, WorkspaceFilePreviewResult } from '../vite-env';
import { ContextMenu } from './ContextMenu';
import {
  WorkspaceImageModal,
  type WorkspaceImageModalTarget,
} from './WorkspaceImagePreview';

const DIMMED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'release',
  '.next',
  '.turbo',
  '.cache',
  '__pycache__',
  '.venv',
  'venv',
]);

function formatFileSize(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function computeRelativeEntryPath(fullPath: string, rootPath: string): string {
  if (!rootPath) return fullPath;
  const cleanRoot = rootPath.replace(/\/+$/, '');
  if (!cleanRoot) return fullPath;
  if (fullPath === cleanRoot) return '.';
  if (fullPath.startsWith(`${cleanRoot}/`)) {
    return fullPath.slice(cleanRoot.length + 1);
  }
  return fullPath;
}

function renderFileIcon(fileName: string) {
  const lower = fileName.toLowerCase();
  const dot = lower.lastIndexOf('.');
  const ext = dot >= 0 ? lower.slice(dot + 1) : '';

  if (
    [
      'ts',
      'tsx',
      'js',
      'jsx',
      'cjs',
      'mjs',
      'py',
      'rs',
      'go',
      'java',
      'c',
      'cpp',
      'h',
      'hpp',
      'swift',
      'kt',
      'rb',
      'sh',
      'zsh',
      'css',
      'scss',
      'html',
      'vue',
      'svelte',
    ].includes(ext)
  ) {
    return <FileCode2 className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />;
  }
  if (['json', 'yaml', 'yml', 'toml', 'lock'].includes(ext)) {
    return <FileJson className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />;
  }
  if (['md', 'mdx', 'txt', 'rst', 'csv', 'log'].includes(ext)) {
    return <FileText className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />;
  }
  if (['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'ico', 'icns'].includes(ext)) {
    return <FileImage className="w-4 h-4 text-purple-600 dark:text-purple-400 shrink-0" />;
  }
  return <File className="w-4 h-4 text-muted shrink-0" />;
}

export interface WorkspaceFileExplorerProps {
  workspaceIdOverride?: string | null;
  threadIdOverride?: string | null;
  isOpenOverride?: boolean;
  onCloseOverride?: () => void;
}

export const WorkspaceFileExplorer: React.FC<WorkspaceFileExplorerProps> = ({
  workspaceIdOverride = null,
  threadIdOverride = null,
  isOpenOverride,
  onCloseOverride,
}) => {
  const storeIsOpen = useAppStore((s) => s.isFileExplorerOpen);
  const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId);
  const activeThreadId = useAppStore((s) => s.activeThreadId);
  const workspaces = useAppStore((s) => s.workspaces);
  const useSplitStore = Boolean(workspaceIdOverride && workspaceIdOverride !== activeWorkspaceId);
  const effectiveWorkspaceId = workspaceIdOverride ?? activeWorkspaceId;
  const effectiveThreadId = threadIdOverride !== null ? threadIdOverride : activeThreadId;
  const threads = useAppStore((s) => (useSplitStore ? s.splitThreads : s.threads));
  const turns = useAppStore((s) => (useSplitStore ? s.splitTurns : s.turns));
  const settings = useAppStore((s) => s.settings);
  const toggleFileExplorer = useAppStore((s) => s.toggleFileExplorer);
  const updateWorkspaceWorkingDir = useAppStore((s) => s.updateWorkspaceWorkingDir);

  const isOpen = isOpenOverride !== undefined ? isOpenOverride : storeIsOpen;
  const handleToggle = onCloseOverride
    ? () => onCloseOverride()
    : toggleFileExplorer;

  const isDesktopApp = typeof window !== 'undefined' && Boolean(window.gaziDesktop?.isElectron);

  const activeWs = useMemo(
    () => workspaces.find((w) => w.id === effectiveWorkspaceId),
    [workspaces, effectiveWorkspaceId]
  );

  const targetThread = useMemo(
    () => effectiveThreadId
      ? threads.find(t => t.id === effectiveThreadId)
      : threads.find(t => t.parentThreadId === null),
    [threads, effectiveThreadId]
  );

  const threadTarget = useMemo(
    () => resolveThreadTarget(targetThread, activeWs, turns, settings),
    [targetThread, activeWs, turns, settings]
  );

  const sshHost = threadTarget.sshHost;
  const workingDir = threadTarget.workingDir || (sshHost ? '~' : '');

  if (!isOpen || !effectiveWorkspaceId || targetThread?.workspaceId !== effectiveWorkspaceId) return null;
  return (
    <FileTree
      key={JSON.stringify([effectiveWorkspaceId, targetThread.id, sshHost, workingDir])}
      sshHost={sshHost}
      workingDir={workingDir}
      isDesktopApp={isDesktopApp}
      toggleFileExplorer={handleToggle}
      updateFolder={path => updateWorkspaceWorkingDir(effectiveWorkspaceId, path, targetThread.id)}
    />
  );
};

function FileTree({sshHost, workingDir, isDesktopApp, toggleFileExplorer, updateFolder}: {
  sshHost: string | null;
  workingDir: string;
  isDesktopApp: boolean;
  toggleFileExplorer: (open?: boolean) => void;
  updateFolder: (path: string) => Promise<void>;
}) {
  const treeRequest = useRef(0);
  const previewRequest = useRef(0);
  const [resolvedRoot, setResolvedRoot] = useState('');
  const [childrenByPath, setChildrenByPath] = useState<Record<string, WorkspaceFileEntry[]>>({});
  const [expandedPaths, setExpandedPaths] = useState<Record<string, boolean>>({});
  const [loadingPaths, setLoadingPaths] = useState<Record<string, boolean>>({});
  const [rootError, setRootError] = useState<string | null>(null);
  const [filterText, setFilterText] = useState('');

  const [selectedFile, setSelectedFile] = useState<WorkspaceFileEntry | null>(null);
  const [filePreview, setFilePreview] = useState<WorkspaceFilePreviewResult | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);
  const [editingRemotePath, setEditingRemotePath] = useState(false);
  const [remotePathDraft, setRemotePathDraft] = useState('');
  const [entryContextMenu, setEntryContextMenu] = useState<{
    x: number;
    y: number;
    entry: WorkspaceFileEntry;
  } | null>(null);
  const [imagePopupTarget, setImagePopupTarget] = useState<WorkspaceImageModalTarget | null>(null);

  const loadDirectory = useCallback(
    async (dirPath: string, isRoot = false) => {
      if (!window.gaziDesktop?.listWorkspaceEntries) return;
      const request = treeRequest.current;
      const key = isRoot ? '__ROOT__' : dirPath;
      setLoadingPaths((prev) => ({ ...prev, [key]: true }));
      if (isRoot) setRootError(null);

      try {
        const res = await window.gaziDesktop.listWorkspaceEntries({
          dirPath,
          rootPath: workingDir,
          sshHost: sshHost || undefined,
        });
        if (treeRequest.current !== request) return;
        if (!res.ok) {
          if (isRoot) {
            setRootError(res.error || 'Unable to load workspace folder.');
            setChildrenByPath({});
          }
          return;
        }
        const canonical = res.resolvedPath || dirPath;
        if (isRoot) {
          setResolvedRoot(canonical);
          setChildrenByPath({ [canonical]: res.entries });
        } else {
          setChildrenByPath((prev) => ({ ...prev, [dirPath]: res.entries }));
        }
      } catch (err) {
        if (treeRequest.current === request && isRoot) {
          setRootError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (treeRequest.current === request) setLoadingPaths((prev) => ({ ...prev, [key]: false }));
      }
    },
    [sshHost, workingDir]
  );

  const refreshRoot = useCallback(() => {
    treeRequest.current++;
    previewRequest.current++;
    setExpandedPaths({});
    setLoadingPaths({});
    setChildrenByPath({});
    setSelectedFile(null);
    setFilePreview(null);
    if (!workingDir) {
      setResolvedRoot('');
      setChildrenByPath({});
      setRootError(null);
      return;
    }
    void loadDirectory(workingDir, true);
  }, [workingDir, loadDirectory]);

  useEffect(() => {
    if (!isDesktopApp) return;
    refreshRoot();
  }, [isDesktopApp, refreshRoot]);

  const handleToggleFolder = async (entry: WorkspaceFileEntry) => {
    const nextOpen = !expandedPaths[entry.path];
    setExpandedPaths((prev) => ({ ...prev, [entry.path]: nextOpen }));
    if (nextOpen && !childrenByPath[entry.path]) {
      await loadDirectory(entry.path, false);
    }
  };

  const handleSelectFile = async (entry: WorkspaceFileEntry) => {
    const request = ++previewRequest.current;
    if (selectedFile?.path === entry.path) {
      setSelectedFile(null);
      setFilePreview(null);
      return;
    }
    setSelectedFile(entry);
    setFilePreview(null);
    if (!window.gaziDesktop?.readWorkspaceFilePreview) return;
    setLoadingPreview(true);
    try {
      const res = await window.gaziDesktop.readWorkspaceFilePreview({
        filePath: entry.path,
        rootPath: workingDir,
        sshHost: sshHost || undefined,
      });
      if (previewRequest.current === request) setFilePreview(res);
    } catch {
      if (previewRequest.current === request) setFilePreview(null);
    } finally {
      if (previewRequest.current === request) setLoadingPreview(false);
    }
  };

  const handlePickFolder = async () => {
    if (!sshHost && window.gaziDesktop?.pickFolder) {
      const picked = await window.gaziDesktop.pickFolder();
      if (picked) {
        await updateFolder(picked);
      }
      return;
    }
    setRemotePathDraft(workingDir || '~');
    setEditingRemotePath(true);
  };

  const handleCopyPath = async (pathToCopy: string) => {
    try {
      await navigator.clipboard.writeText(pathToCopy);
      setCopiedPath(true);
      setTimeout(() => setCopiedPath(false), 1400);
    } catch {
      // ignore clipboard errors
    }
  };

  const queryLower = filterText.trim().toLowerCase();

  const entryMatchesFilter = (entry: WorkspaceFileEntry): boolean => {
    if (!queryLower) return true;
    if (entry.name.toLowerCase().includes(queryLower)) return true;
    if (entry.kind === 'dir') {
      const loadedKids = childrenByPath[entry.path];
      if (loadedKids && loadedKids.some((k) => entryMatchesFilter(k))) return true;
    }
    return false;
  };

  const renderEntries = (entries: WorkspaceFileEntry[], depth: number): React.ReactNode => {
    const visible = queryLower ? entries.filter((e) => entryMatchesFilter(e)) : entries;
    if (visible.length === 0) {
      return (
        <div
          style={{ paddingLeft: `${depth * 14 + 20}px` }}
          className="py-1.5 text-[12.5px] text-muted italic"
        >
          Empty folder
        </div>
      );
    }

    return visible.map((entry) => {
      const isDir = entry.kind === 'dir';
      const isExpanded = Boolean(expandedPaths[entry.path]);
      const isLoadingDir = Boolean(loadingPaths[entry.path]);
      const isDimmed = DIMMED_DIRS.has(entry.name) || entry.name.startsWith('.');
      const isActiveFile = !isDir && selectedFile?.path === entry.path;
      const isContextTarget = entryContextMenu?.entry.path === entry.path;

      return (
        <div key={entry.path}>
          <button
            type="button"
            title={entry.path}
            onClick={() => {
              if (isDir) {
                void handleToggleFolder(entry);
              } else {
                void handleSelectFile(entry);
              }
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setEntryContextMenu({
                x: e.clientX,
                y: e.clientY,
                entry,
              });
            }}
            style={{ paddingLeft: `${depth * 14 + 10}px` }}
            className={`w-full pr-2.5 py-1.5 text-left flex items-center gap-1.5 text-[13px] transition-colors cursor-pointer select-none ${
              isActiveFile || isContextTarget
                ? 'bg-sage-surface text-ink font-medium'
                : 'hover:bg-sage-surface/70 text-ink-secondary hover:text-ink'
            } ${isDimmed && !isActiveFile && !isContextTarget ? 'opacity-70' : ''}`}
          >
            {isDir ? (
              <span className="w-3.5 h-3.5 flex items-center justify-center shrink-0 text-muted">
                {isLoadingDir ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : isExpanded ? (
                  <ChevronDown className="w-3.5 h-3.5" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5" />
                )}
              </span>
            ) : (
              <span className="w-3.5 shrink-0" />
            )}

            {isDir ? (
              isExpanded ? (
                <FolderOpen className="w-4 h-4 text-amber-600/90 dark:text-amber-400/90 shrink-0" />
              ) : (
                <Folder className="w-4 h-4 text-amber-600/80 dark:text-amber-400/80 shrink-0" />
              )
            ) : (
              renderFileIcon(entry.name)
            )}

            <span className="truncate flex-1 font-sans">{entry.name}</span>

            {!isDir && typeof entry.size === 'number' && (
              <span className="text-[11px] font-mono text-muted shrink-0 pl-1">
                {formatFileSize(entry.size)}
              </span>
            )}
          </button>

          {isDir && isExpanded && childrenByPath[entry.path] && (
            <div>{renderEntries(childrenByPath[entry.path], depth + 1)}</div>
          )}
        </div>
      );
    });
  };

  const rootEntries = resolvedRoot ? childrenByPath[resolvedRoot] ?? [] : [];
  const isRootLoading = Boolean(loadingPaths.__ROOT__);

  return (
    <>
      <div
        onClick={() => toggleFileExplorer(false)}
        aria-hidden="true"
        className="fixed inset-0 z-40 bg-black/35 backdrop-blur-2xs md:hidden"
      />
      <aside className="fixed inset-y-0 right-0 z-50 w-76 max-w-[85vw] shadow-2xl md:static md:inset-auto md:z-20 md:w-76 md:shadow-none border-l border-sage-hairline bg-sage-subtle flex flex-col h-full shrink-0 select-none">
        {/* Drawer Header */}
        <div className="px-3.5 py-3 border-b border-sage-hairline bg-surface flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <FolderTree className="w-4 h-4 text-ink shrink-0" />
            <h3 className="text-[14px] font-semibold text-ink truncate">Explorer</h3>
          </div>

          <div className="flex items-center gap-0.5 shrink-0">
            {workingDir && (
              <button
                type="button"
                disabled={isRootLoading}
                onClick={refreshRoot}
                title="Refresh files"
                aria-label="Refresh files"
                className="p-1 rounded-pill text-muted hover:text-ink hover:bg-sage-surface disabled:opacity-50 transition-colors cursor-pointer"
              >
                <RefreshCw className={`w-4 h-4 ${isRootLoading ? 'animate-spin' : ''}`} />
              </button>
            )}
            <button
              type="button"
              onClick={() => toggleFileExplorer(false)}
              title="Collapse workspace files"
              aria-label="Close explorer"
              className="p-1 rounded-pill text-muted hover:text-ink hover:bg-sage-surface transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {!isDesktopApp ? (
          <div className="p-4 text-[13px] text-muted leading-relaxed">
            Workspace file browsing is available in the GaziGUI desktop app.
          </div>
        ) : !workingDir ? (
          <div className="p-5 flex-1 flex flex-col items-center justify-center text-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-surface border border-sage-hairline flex items-center justify-center text-muted">
              <FolderOpen className="w-4.5 h-4.5" />
            </div>
            <div className="space-y-1">
              <div className="text-[13.5px] font-semibold text-ink">No workspace folder linked</div>
              <p className="text-[12.5px] text-muted leading-relaxed">
                Link a project directory to browse folders and files alongside your conversation.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handlePickFolder()}
              className="px-3.5 py-2 rounded-xl bg-surface hover:bg-sage-surface border border-sage-hairline hover:border-muted text-[13px] font-medium text-ink transition-colors cursor-pointer"
            >
              Select Workspace Folder
            </button>
          </div>
        ) : (
          <>
            {/* Quick Filter Bar */}
            <div className="px-3 py-2 border-b border-sage-hairline-light bg-surface/75 space-y-2 shrink-0">
              {editingRemotePath && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (remotePathDraft.trim()) {
                      void updateFolder(remotePathDraft.trim());
                    }
                    setEditingRemotePath(false);
                  }}
                  className="flex items-center gap-1"
                >
                  <input
                    autoFocus
                    value={remotePathDraft}
                    onChange={(e) => setRemotePathDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') setEditingRemotePath(false);
                    }}
                    placeholder="~/workspace"
                    className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-surface border border-muted text-[12px] font-mono text-ink focus:outline-none focus:border-ink"
                  />
                  <button
                    type="submit"
                    className="px-2.5 py-1.5 rounded-lg bg-sage-surface border border-sage-hairline text-[12px] font-medium text-ink"
                  >
                    Set
                  </button>
                </form>
              )}

              <div className="relative flex items-center">
                <Search className="w-3.5 h-3.5 text-muted absolute left-2.5 pointer-events-none" />
                <input
                  type="text"
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                  placeholder="Filter files"
                  className="w-full pl-8 pr-6 py-1.5 rounded-lg border border-sage-hairline bg-surface text-[12.5px] text-ink placeholder:text-muted focus:outline-none focus:border-muted"
                />
                {filterText && (
                  <button
                    type="button"
                    onClick={() => setFilterText('')}
                    aria-label="Clear filter"
                    className="p-0.5 text-muted hover:text-ink absolute right-1.5"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            {/* Tree Area */}
            <div
              data-elastic-scroll="true"
              onScroll={() => {
                if (entryContextMenu) setEntryContextMenu(null);
              }}
              className="flex-1 min-h-0 overflow-y-auto py-1.5"
            >
              {isRootLoading ? (
                <div className="py-8 flex flex-col items-center justify-center gap-2 text-[13px] text-muted">
                  <Loader2 className="w-4 h-4 animate-spin text-ink-secondary" />
                  <span>Loading directory</span>
                </div>
              ) : rootError ? (
                <div className="m-3 p-3 rounded-xl bg-danger-surface border border-danger/25 text-[13px] text-danger space-y-2">
                  <div className="break-words">{rootError}</div>
                  <button
                    type="button"
                    onClick={() => void handlePickFolder()}
                    className="px-2.5 py-1.5 rounded-lg bg-surface border border-sage-hairline text-[12px] font-medium text-ink cursor-pointer"
                  >
                    Choose another folder
                  </button>
                </div>
              ) : (
                renderEntries(rootEntries, 0)
              )}
            </div>

            {/* Optional Inline File Preview Split Pane */}
            {selectedFile && (
              <div className="h-56 shrink-0 border-t border-sage-hairline bg-surface flex flex-col">
                <div className="px-3 py-2 border-b border-sage-hairline-light bg-sage-subtle flex items-center justify-between gap-2">
                  <div className="min-w-0 flex items-center gap-1.5">
                    {renderFileIcon(selectedFile.name)}
                    <span
                      title={selectedFile.path}
                      className="text-[12.5px] font-mono font-semibold text-ink truncate"
                    >
                      {selectedFile.name}
                    </span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {filePreview?.imageDataUrl && (
                      <button
                        type="button"
                        onClick={() =>
                          setImagePopupTarget({
                            filePath: selectedFile.path,
                            alt: selectedFile.name,
                            workspaceContext: { rootPath: resolvedRoot || workingDir, sshHost },
                            initialDataUrl: filePreview.imageDataUrl,
                            resolvedPath: filePreview.resolvedPath || selectedFile.path,
                            size: filePreview.size,
                          })
                        }
                        title="Open image popup"
                        aria-label="Open image popup"
                        className="p-1 rounded text-muted hover:text-ink hover:bg-sage-surface transition-colors cursor-pointer"
                      >
                        <Maximize2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleCopyPath(selectedFile.path)}
                      title="Copy full path"
                      aria-label="Copy full path"
                      className="p-1 rounded text-muted hover:text-ink hover:bg-sage-surface transition-colors cursor-pointer"
                    >
                      {copiedPath ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedFile(null);
                        setFilePreview(null);
                      }}
                      aria-label="Close preview"
                      className="p-1 rounded text-muted hover:text-ink hover:bg-sage-surface transition-colors cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="flex-1 min-h-0 overflow-auto p-2.5 select-text">
                  {loadingPreview ? (
                    <div className="h-full flex items-center justify-center gap-1.5 text-[12.5px] text-muted">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Reading file</span>
                    </div>
                  ) : !filePreview?.ok ? (
                    <div className="text-[12.5px] text-danger">
                      {filePreview?.error || 'Unable to read file.'}
                    </div>
                  ) : filePreview.imageDataUrl ? (
                    <div className="h-full w-full flex items-center justify-center">
                      <button
                        type="button"
                        onClick={() =>
                          setImagePopupTarget({
                            filePath: selectedFile.path,
                            alt: selectedFile.name,
                            workspaceContext: { rootPath: resolvedRoot || workingDir, sshHost },
                            initialDataUrl: filePreview.imageDataUrl,
                            resolvedPath: filePreview.resolvedPath || selectedFile.path,
                            size: filePreview.size,
                          })
                        }
                        title="Click to open image popup"
                        className="h-full w-full flex items-center justify-center cursor-zoom-in"
                      >
                        <img
                          src={filePreview.imageDataUrl}
                          alt={selectedFile.name}
                          className="max-h-full max-w-full object-contain rounded-md"
                        />
                      </button>
                    </div>
                  ) : filePreview.isBinary ? (
                    <div className="text-[12.5px] text-muted">
                      Binary file ({formatFileSize(filePreview.size)})
                    </div>
                  ) : (
                    <>
                      <pre className="text-[12px] font-mono text-ink leading-relaxed whitespace-pre">
                        {filePreview.content || '(Empty file)'}
                      </pre>
                      {filePreview.truncated && (
                        <div className="mt-2 pt-1.5 border-t border-sage-hairline-light text-[11px] text-muted">
                          Showing first 64 KB of {formatFileSize(filePreview.size)}
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </aside>

      {entryContextMenu && (
        <ContextMenu
          x={entryContextMenu.x}
          y={entryContextMenu.y}
          onClose={() => setEntryContextMenu(null)}
          items={(() => {
            const fullPath = entryContextMenu.entry.path;
            const relPath = computeRelativeEntryPath(fullPath, resolvedRoot || workingDir);
            const menuItems = [
              {
                id: 'copy-path',
                label: 'Copy path',
                icon: <Copy className="w-3.5 h-3.5 text-muted" />,
                onClick: () => {
                  void handleCopyPath(fullPath);
                },
              },
            ];
            if (relPath && relPath !== fullPath && relPath !== '.') {
              menuItems.push({
                id: 'copy-relative-path',
                label: 'Copy relative path',
                icon: <FileText className="w-3.5 h-3.5 text-muted" />,
                onClick: () => {
                  void handleCopyPath(relPath);
                },
              });
            }
            return menuItems;
          })()}
        />
      )}
      {imagePopupTarget && (
        <WorkspaceImageModal
          target={imagePopupTarget}
          onClose={() => setImagePopupTarget(null)}
        />
      )}
    </>
  );
}
