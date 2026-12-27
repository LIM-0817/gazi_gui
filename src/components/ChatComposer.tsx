import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, ChevronDown, FileText, Folder, Loader2, Plus, Square, X } from 'lucide-react';
import type { ContextAttachment } from '../types';
import { isIMEComposing } from '../utils/ime';

const IGNORED_SEGMENTS = new Set([
  'node_modules',
  '.git',
  'dist',
  'release',
  '.next',
  '.turbo',
  '.cache',
  '__pycache__',
  '.venv',
  'venv',
]);

const BINARY_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'icns', 'bmp', 'tiff',
  'mp3', 'wav', 'ogg', 'mp4', 'mov', 'avi', 'webm',
  'zip', 'tar', 'gz', '7z', 'rar', 'dmg', 'asar', 'exe', 'dll', 'so', 'dylib',
  'pdf', 'woff', 'woff2', 'ttf', 'otf', 'eot',
]);

const MAX_SINGLE_FILE_CHARS = 36_000;
const MAX_FOLDER_CONTENT_CHARS = 72_000;

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isLikelyBinaryFile(fileName: string): boolean {
  const dotIdx = fileName.lastIndexOf('.');
  if (dotIdx === -1) return false;
  const ext = fileName.slice(dotIdx + 1).toLowerCase();
  return BINARY_EXTENSIONS.has(ext);
}

function shouldSkipRelativePath(relPath: string): boolean {
  const parts = relPath.split('/');
  for (const part of parts) {
    if (part === '.DS_Store' || IGNORED_SEGMENTS.has(part)) return true;
  }
  return false;
}

function uidAttach(): string {
  return `att_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

async function readSingleFileAttachment(file: File): Promise<ContextAttachment> {
  if (isLikelyBinaryFile(file.name) || file.size > 2 * 1024 * 1024) {
    return {
      id: uidAttach(),
      kind: 'file',
      name: file.name,
      metaLabel: formatByteSize(file.size),
      content: `[Attached file: ${file.name} (${file.type || 'binary'}, ${formatByteSize(file.size)})]`,
    };
  }

  const rawText = await file.text();
  const truncated =
    rawText.length > MAX_SINGLE_FILE_CHARS
      ? `${rawText.slice(0, MAX_SINGLE_FILE_CHARS)}\n\n[Truncated, total ${rawText.length.toLocaleString()} chars]`
      : rawText;

  return {
    id: uidAttach(),
    kind: 'file',
    name: file.name,
    metaLabel: formatByteSize(file.size),
    content: `### File: ${file.name}\n\`\`\`\n${truncated}\n\`\`\``,
  };
}

async function readFolderAttachment(fileList: FileList): Promise<ContextAttachment | null> {
  const allFiles = Array.from(fileList);
  if (allFiles.length === 0) return null;

  const firstRel = (allFiles[0] as File & { webkitRelativePath?: string }).webkitRelativePath || allFiles[0].name;
  const folderName = firstRel.split('/')[0] || 'folder';

  const filtered = allFiles.filter((f) => {
    const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    return !shouldSkipRelativePath(rel);
  });

  filtered.sort((a, b) => {
    const ra = (a as File & { webkitRelativePath?: string }).webkitRelativePath || a.name;
    const rb = (b as File & { webkitRelativePath?: string }).webkitRelativePath || b.name;
    return ra.localeCompare(rb);
  });

  const treeLines = filtered
    .slice(0, 120)
    .map((f) => `- ${(f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name}`);
  if (filtered.length > 120) {
    treeLines.push(`- (+${filtered.length - 120} more files)`);
  }

  let budget = MAX_FOLDER_CONTENT_CHARS;
  const snippets: string[] = [];

  for (const f of filtered) {
    if (budget <= 0) break;
    const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    if (isLikelyBinaryFile(f.name) || f.size > 512 * 1024) continue;
    try {
      const txt = await f.text();
      if (!txt.trim() || txt.includes('\u0000')) continue;
      const sliceLen = Math.min(txt.length, 8_000, budget);
      const body =
        txt.length > sliceLen ? `${txt.slice(0, sliceLen)}\n[Truncated]` : txt;
      snippets.push(`#### ${rel}\n\`\`\`\n${body}\n\`\`\``);
      budget -= sliceLen;
    } catch {
      // ignore unreadable file
    }
  }

  const content = [
    `### Folder: ${folderName} (${filtered.length} files)`,
    `#### Directory Structure\n${treeLines.join('\n')}`,
    snippets.length > 0 ? `#### Key File Contents\n${snippets.join('\n\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  return {
    id: uidAttach(),
    kind: 'folder',
    name: folderName,
    metaLabel: `${filtered.length} files`,
    content,
  };
}

export interface ComposerBranchOption {
  threadId: string;
  name: string;
  color: string;
  isCurrent: boolean;
}

interface ChatComposerProps {
  placeholder?: string;
  autoFocus?: boolean;
  isStreaming?: boolean;
  branchBadge?: {
    name: string;
    color: string;
    branches?: ComposerBranchOption[];
    onSelectBranch?: (threadId: string) => void;
    onCreateBranch?: () => void;
    onContextMenu?: (e: React.MouseEvent, threadId?: string) => void;
  };
  onStopStreaming?: () => void;
  onSubmit: (prompt: string, attachments: ContextAttachment[]) => Promise<void> | void;
}

export const ChatComposer: React.FC<ChatComposerProps> = ({
  placeholder = 'Ask anything',
  autoFocus = false,
  isStreaming = false,
  branchBadge,
  onStopStreaming,
  onSubmit,
}) => {
  const [prompt, setPrompt] = useState('');
  const [attachments, setAttachments] = useState<ContextAttachment[]>([]);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isBranchPickerOpen, setIsBranchPickerOpen] = useState(false);
  const [isReadingContext, setIsReadingContext] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);
  const branchPickerRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 176)}px`;
  }, [prompt]);

  useEffect(() => {
    if (!isMenuOpen && !isBranchPickerOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (isMenuOpen && menuContainerRef.current && !menuContainerRef.current.contains(e.target as Node)) {
        setIsMenuOpen(false);
      }
      if (isBranchPickerOpen && branchPickerRef.current && !branchPickerRef.current.contains(e.target as Node)) {
        setIsBranchPickerOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsMenuOpen(false);
        setIsBranchPickerOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isMenuOpen, isBranchPickerOpen]);

  useEffect(() => {
    if (folderInputRef.current) {
      folderInputRef.current.setAttribute('webkitdirectory', '');
      folderInputRef.current.setAttribute('directory', '');
    }
  }, []);

  const canSend = !isStreaming && !isReadingContext && (prompt.trim().length > 0 || attachments.length > 0);

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!canSend) return;
    const nextPrompt = prompt.trim();
    const nextAttachments = attachments;
    setPrompt('');
    setAttachments([]);
    setIsMenuOpen(false);
    await onSubmit(nextPrompt, nextAttachments);
  };

  const handleFilesPicked = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setIsReadingContext(true);
    try {
      const loaded = await Promise.all(Array.from(files).map((f) => readSingleFileAttachment(f)));
      setAttachments((prev) => [...prev, ...loaded]);
    } finally {
      setIsReadingContext(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
      textareaRef.current?.focus();
    }
  };

  const handleFolderPicked = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setIsReadingContext(true);
    try {
      const folderAtt = await readFolderAttachment(files);
      if (folderAtt) {
        setAttachments((prev) => [...prev, folderAtt]);
      }
    } finally {
      setIsReadingContext(false);
      if (folderInputRef.current) folderInputRef.current.value = '';
      textareaRef.current?.focus();
    }
  };

  return (
    <form
      onSubmit={(e) => void handleSend(e)}
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragOver(true);
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragOver(false);
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          void handleFilesPicked(e.dataTransfer.files);
        }
      }}
      className={`relative rounded-2xl border bg-surface shadow-xs transition-colors flex flex-col ${
        isDragOver
          ? 'border-ink ring-2 ring-ink/15'
          : 'border-sage-hairline focus-within:border-muted'
      }`}
    >
      {branchBadge && (
        <div
          ref={branchPickerRef}
          className="absolute -top-[17px] left-3.5 z-30 select-none pointer-events-auto"
        >
          <button
            type="button"
            onClick={() => {
              if (!branchBadge.branches && !branchBadge.onCreateBranch) return;
              setIsMenuOpen(false);
              setIsBranchPickerOpen((v) => !v);
            }}
            onContextMenu={(e) => {
              if (branchBadge.onContextMenu) {
                e.preventDefault();
                e.stopPropagation();
                setIsBranchPickerOpen(false);
                branchBadge.onContextMenu(e);
              }
            }}
            className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-surface hover:bg-sage-subtle border border-sage-hairline hover:border-muted shadow-2xs transition-colors cursor-pointer"
          >
            <span
              style={{ backgroundColor: branchBadge.color }}
              className="w-2 h-2 rounded-full shrink-0"
              aria-hidden="true"
            />
            <span className="font-branch text-[14px] leading-tight text-ink">
              {branchBadge.name}
            </span>
            {(branchBadge.branches || branchBadge.onCreateBranch) && (
              <ChevronDown
                className={`w-3 h-3 text-muted transition-transform ${
                  isBranchPickerOpen ? 'rotate-180' : ''
                }`}
              />
            )}
          </button>

          {isBranchPickerOpen && (
            <div className="absolute bottom-full left-0 mb-1.5 min-w-[172px] max-w-[240px] rounded-menu bg-surface border border-sage-hairline shadow-lg py-1 z-40">
              {branchBadge.branches && branchBadge.branches.length > 0 && (
                <div className="max-h-56 overflow-y-auto">
                  {branchBadge.branches.map((b) => (
                    <button
                      key={b.threadId}
                      type="button"
                      onClick={() => {
                        setIsBranchPickerOpen(false);
                        branchBadge.onSelectBranch?.(b.threadId);
                        textareaRef.current?.focus();
                      }}
                      onContextMenu={(e) => {
                        if (branchBadge.onContextMenu) {
                          e.preventDefault();
                          e.stopPropagation();
                          setIsBranchPickerOpen(false);
                          branchBadge.onContextMenu(e, b.threadId);
                        }
                      }}
                      className={`w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 transition-colors ${
                        b.isCurrent
                          ? 'bg-sage-surface text-ink'
                          : 'text-ink-secondary hover:bg-sage-subtle hover:text-ink'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <span
                          style={{ backgroundColor: b.color }}
                          className="w-2 h-2 rounded-full shrink-0"
                          aria-hidden="true"
                        />
                        <span className="font-branch text-[13px] truncate">{b.name}</span>
                      </span>
                      {b.isCurrent && <Check className="w-3.5 h-3.5 text-ink shrink-0" />}
                    </button>
                  ))}
                </div>
              )}

              {branchBadge.onCreateBranch && (
                <>
                  {branchBadge.branches && branchBadge.branches.length > 0 && (
                    <div className="my-1 border-t border-sage-hairline-light" />
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setIsBranchPickerOpen(false);
                      branchBadge.onCreateBranch?.();
                      textareaRef.current?.focus();
                    }}
                    className="w-full px-3 py-1.5 text-left text-xs font-medium text-ink hover:bg-sage-surface flex items-center gap-2 transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5 text-ink-secondary shrink-0" />
                    <span>New branch</span>
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      )}

      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => void handleFilesPicked(e.target.files)}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => void handleFolderPicked(e.target.files)}
      />

      {attachments.length > 0 && (
        <div
          className={`px-3.5 ${
            branchBadge ? 'pt-4' : 'pt-3'
          } pb-0.5 flex flex-wrap items-center gap-1.5`}
        >
          {attachments.map((att) => (
            <span
              key={att.id}
              className="inline-flex items-center gap-1.5 max-w-[240px] pl-2.5 pr-1.5 py-1 rounded-lg bg-sage-surface border border-sage-hairline text-xs text-ink"
            >
              {att.kind === 'folder' ? (
                <Folder className="w-3.5 h-3.5 text-ink-secondary shrink-0" />
              ) : (
                <FileText className="w-3.5 h-3.5 text-ink-secondary shrink-0" />
              )}
              <span className="truncate font-medium">{att.name}</span>
              {att.metaLabel && (
                <span className="text-[11px] text-muted shrink-0">{att.metaLabel}</span>
              )}
              <button
                type="button"
                onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                aria-label={`Remove ${att.name}`}
                className="p-0.5 rounded text-muted hover:text-ink hover:bg-accent-tint-strong transition-colors shrink-0"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* Top Row: Full-Width Text Input Area */}
      <div
        className={`px-4 ${
          branchBadge && attachments.length === 0 ? 'pt-4' : 'pt-3.5'
        } pb-1.5`}
      >
        <textarea
          ref={textareaRef}
          autoFocus={autoFocus}
          rows={1}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder={placeholder}
          className="w-full bg-transparent border-0 p-0 text-sm text-ink placeholder:text-muted-light focus:outline-none resize-none leading-relaxed min-h-[26px] max-h-44"
          onKeyDown={(e) => {
            if (isIMEComposing(e)) return;
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void handleSend();
            }
          }}
        />
      </div>

      {/* Bottom Row: Dedicated Action Bar */}
      <div className="flex items-center justify-between px-3 pb-2 pt-1">
        <div ref={menuContainerRef} className="relative flex items-center">
          <button
            type="button"
            onClick={() => setIsMenuOpen((v) => !v)}
            title="Add context"
            aria-label="Add context"
            className={`w-6 h-6 rounded-full border flex items-center justify-center transition-colors ${
              isMenuOpen
                ? 'bg-sage-surface border-muted text-ink'
                : 'bg-surface border-sage-hairline text-ink-secondary hover:text-ink hover:bg-sage-surface hover:border-muted'
            }`}
          >
            {isReadingContext ? (
              <Loader2 className="w-3 h-3 animate-spin text-ink" />
            ) : (
              <Plus className="w-3.5 h-3.5" />
            )}
          </button>

          {isMenuOpen && (
            <div className="absolute bottom-full left-0 mb-2 w-36 py-1 rounded-menu bg-surface border border-sage-hairline shadow-lg z-40 select-none">
              <button
                type="button"
                onClick={() => {
                  setIsMenuOpen(false);
                  fileInputRef.current?.click();
                }}
                className="w-full px-3 py-2 text-left text-xs text-ink hover:bg-sage-surface flex items-center gap-2 transition-colors"
              >
                <FileText className="w-3.5 h-3.5 text-ink-secondary shrink-0" />
                <span>Add file</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsMenuOpen(false);
                  folderInputRef.current?.click();
                }}
                className="w-full px-3 py-2 text-left text-xs text-ink hover:bg-sage-surface flex items-center gap-2 transition-colors"
              >
                <Folder className="w-3.5 h-3.5 text-ink-secondary shrink-0" />
                <span>Add folder</span>
              </button>
            </div>
          )}
        </div>

        {isStreaming ? (
          <button
            type="button"
            aria-label="Stop generation"
            title="Stop generation"
            onClick={onStopStreaming}
            className="w-[26px] h-[26px] rounded-full bg-danger-surface hover:opacity-90 border border-danger/30 text-danger flex items-center justify-center shrink-0 transition-colors"
          >
            <Square className="w-2.5 h-2.5 fill-current" />
          </button>
        ) : (
          <button
            type="submit"
            aria-label="Send"
            title="Send (Enter)"
            disabled={!canSend}
            className="btn-gazi-send w-[26px] h-[26px] rounded-full flex items-center justify-center shrink-0"
          >
            <ArrowRight className="w-3.5 h-3.5 stroke-[2.25]" />
          </button>
        )}
      </div>
    </form>
  );
};
