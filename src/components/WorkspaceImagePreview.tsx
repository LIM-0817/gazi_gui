import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  Check,
  Copy,
  FileImage,
  Loader2,
  Maximize2,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { WorkspaceFilePreviewResult } from '../vite-env';

export interface WorkspaceImageContext {
  rootPath: string;
  sshHost: string | null;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|svg|bmp|ico)$/i;
const EXTERNAL_OR_UNSAFE_SCHEME_RE =
  /^(https?:|data:|blob:|javascript:|vbscript:|mailto:|tel:|about:|\/\/)/i;

export function cleanWorkspaceImagePath(raw: string | undefined | null): string | null {
  if (typeof raw !== 'string') return null;
  let s = raw.trim();
  if (!s || s.length > 2048 || /[\x00-\x1f\x7f]/.test(s)) return null;
  if (EXTERNAL_OR_UNSAFE_SCHEME_RE.test(s)) return null;

  if (/^file:\/\//i.test(s)) {
    try {
      const parsed = new URL(s);
      if (
        parsed.protocol !== 'file:' ||
        parsed.username ||
        parsed.password ||
        parsed.search ||
        (parsed.hostname && parsed.hostname.toLowerCase() !== 'localhost')
      ) {
        return null;
      }
      // Strip optional #L10 line anchors on file:// links
      const cleanPathname = decodeURIComponent(parsed.pathname);
      if (!IMAGE_EXT_RE.test(cleanPathname)) return null;
      return cleanPathname;
    } catch {
      return null;
    }
  }

  // Reject arbitrary custom URI schemes (e.g. custom:foo.png), allowing Windows/POSIX paths
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s)) return null;

  // Strip optional #L10-L20 markdown anchors, reject query strings
  const hashIdx = s.indexOf('#');
  if (hashIdx >= 0) {
    const frag = s.slice(hashIdx + 1);
    if (/^L\d+/i.test(frag) || frag === '') {
      s = s.slice(0, hashIdx);
    } else {
      return null;
    }
  }
  if (s.includes('?')) return null;
  if (!IMAGE_EXT_RE.test(s)) return null;
  return s;
}

export function isInlineCodeImagePath(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /[\r\n]/.test(trimmed)) return null;
  // Require no spaces in inline-code path detection so normal code snippets aren't misclassified
  if (/\s/.test(trimmed)) return null;
  return cleanWorkspaceImagePath(trimmed);
}

function formatBytes(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getBaseName(filePath: string): string {
  const clean = filePath.replace(/\/+$/, '');
  const idx = clean.lastIndexOf('/');
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

interface CachedImageEntry {
  ok: boolean;
  dataUrl?: string;
  resolvedPath?: string;
  size?: number;
  error?: string | null;
}

const imageCache = new Map<string, CachedImageEntry>();
const inflightRequests = new Map<string, Promise<CachedImageEntry>>();

export async function loadWorkspaceImage(
  ctx: WorkspaceImageContext,
  rawFilePath: string
): Promise<CachedImageEntry> {
  const cleanPath = cleanWorkspaceImagePath(rawFilePath);
  if (!cleanPath) {
    return { ok: false, error: 'Unsupported image path.' };
  }
  const effectiveRoot = ctx.rootPath || '~';
  const reader =
    typeof window !== 'undefined'
      ? window.gaziDesktop?.readAgentImagePreview ?? window.gaziDesktop?.readWorkspaceFilePreview
      : undefined;
  if (!reader) {
    return { ok: false, error: 'Image preview requires the GaziGUI desktop app.' };
  }

  const cacheKey = JSON.stringify([ctx.sshHost ?? null, effectiveRoot, cleanPath]);
  const cached = imageCache.get(cacheKey);
  if (cached && cached.ok && cached.dataUrl) {
    return cached;
  }

  const existing = inflightRequests.get(cacheKey);
  if (existing) return existing;

  const promise = reader({
    rootPath: effectiveRoot,
    sshHost: ctx.sshHost ?? undefined,
    filePath: cleanPath,
  })
    .then((res: WorkspaceFilePreviewResult): CachedImageEntry => {
      if (res.ok && res.imageDataUrl) {
        const entry: CachedImageEntry = {
          ok: true,
          dataUrl: res.imageDataUrl,
          resolvedPath: res.resolvedPath || cleanPath,
          size: res.size,
        };
        if (imageCache.size >= 64) {
          const oldest = imageCache.keys().next().value;
          if (oldest) imageCache.delete(oldest);
        }
        imageCache.set(cacheKey, entry);
        return entry;
      }
      return {
        ok: false,
        error: res.error || 'Image file could not be loaded from workspace.',
      };
    })
    .catch((err: unknown): CachedImageEntry => ({
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to load workspace image.',
    }))
    .finally(() => {
      inflightRequests.delete(cacheKey);
    });

  inflightRequests.set(cacheKey, promise);
  return promise;
}

export interface WorkspaceInlineImageProps {
  src: string;
  alt?: string;
  workspaceContext: WorkspaceImageContext;
  onOpenPopup: (opts: {
    filePath: string;
    alt?: string;
    initialDataUrl?: string;
    resolvedPath?: string;
    size?: number;
  }) => void;
}

export const WorkspaceInlineImage: React.FC<WorkspaceInlineImageProps> = ({
  src,
  alt,
  workspaceContext,
  onOpenPopup,
}) => {
  const [state, setState] = useState<
    | { status: 'idle' }
    | { status: 'loading' }
    | { status: 'loaded'; dataUrl: string; resolvedPath?: string; size?: number }
    | { status: 'error'; error: string }
  >({ status: 'idle' });

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });
    void loadWorkspaceImage(workspaceContext, src).then((res) => {
      if (cancelled) return;
      if (res.ok && res.dataUrl) {
        setState({
          status: 'loaded',
          dataUrl: res.dataUrl,
          resolvedPath: res.resolvedPath,
          size: res.size,
        });
      } else {
        setState({ status: 'error', error: res.error || 'Image unavailable' });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [workspaceContext.rootPath, workspaceContext.sshHost, src]);

  if (state.status === 'idle' || state.status === 'loading') {
    return (
      <span
        data-workspace-image-slot="true"
        className="my-2 inline-flex items-center gap-2 px-3 py-2 rounded-xl border border-sage-hairline bg-sage-subtle text-xs text-muted"
      >
        {state.status === 'loading' && <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />}
        <span>{alt || '[Image]'}</span>
      </span>
    );
  }

  if (state.status === 'error') {
    return (
      <button
        type="button"
        onClick={() => onOpenPopup({ filePath: src, alt })}
        title={state.error}
        className="my-1 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-sage-hairline bg-sage-subtle hover:bg-sage-surface text-xs text-ink-secondary underline decoration-sage-hairline underline-offset-3 cursor-pointer transition-colors"
      >
        <FileImage className="w-3.5 h-3.5 text-muted shrink-0" />
        <span>{alt || getBaseName(src)}</span>
      </button>
    );
  }

  const label = alt || getBaseName(state.resolvedPath || src);

  return (
    <span className="my-2.5 block max-w-full">
      <button
        type="button"
        onClick={() =>
          onOpenPopup({
            filePath: src,
            alt: label,
            initialDataUrl: state.dataUrl,
            resolvedPath: state.resolvedPath,
            size: state.size,
          })
        }
        title="Click to enlarge image"
        className="group relative inline-flex flex-col max-w-full rounded-xl border border-sage-hairline bg-sage-subtle/40 overflow-hidden shadow-2xs hover:border-muted transition-colors cursor-zoom-in text-left"
      >
        <img
          src={state.dataUrl}
          alt={label}
          className="block max-h-[420px] max-w-full w-auto h-auto object-contain bg-surface"
        />
        <span className="w-full px-3 py-1.5 border-t border-sage-hairline-light bg-sage-subtle/80 flex items-center justify-between gap-2 text-[11.5px] text-muted">
          <span className="truncate font-mono">{getBaseName(state.resolvedPath || src)}</span>
          <span className="inline-flex items-center gap-1 shrink-0 opacity-75 group-hover:opacity-100 text-ink-secondary">
            {state.size ? <span>{formatBytes(state.size)}</span> : null}
            <Maximize2 className="w-3 h-3" />
          </span>
        </span>
      </button>
    </span>
  );
};

export interface WorkspaceImageModalTarget {
  filePath: string;
  alt?: string;
  workspaceContext: WorkspaceImageContext;
  initialDataUrl?: string;
  resolvedPath?: string;
  size?: number;
}

export const WorkspaceImageModal: React.FC<{
  target: WorkspaceImageModalTarget | null;
  onClose: () => void;
}> = ({ target, onClose }) => {
  const [loading, setLoading] = useState(false);
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [resolvedPath, setResolvedPath] = useState<string>('');
  const [size, setSize] = useState<number | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState<number>(1);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!target) return;
    setZoom(1);
    setCopied(false);

    if (target.initialDataUrl) {
      setLoading(false);
      setDataUrl(target.initialDataUrl);
      setResolvedPath(target.resolvedPath || target.filePath);
      setSize(target.size);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setDataUrl(null);
    setError(null);
    setResolvedPath(target.resolvedPath || target.filePath);
    setSize(target.size);

    void loadWorkspaceImage(target.workspaceContext, target.filePath).then((res) => {
      if (cancelled) return;
      setLoading(false);
      if (res.ok && res.dataUrl) {
        setDataUrl(res.dataUrl);
        setResolvedPath(res.resolvedPath || target.filePath);
        setSize(res.size);
      } else {
        setError(res.error || 'Unable to load image from workspace.');
      }
    });

    return () => {
      cancelled = true;
    };
  }, [target]);

  useEffect(() => {
    if (!target) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if ((e.metaKey || e.ctrlKey) && (e.key === '=' || e.key === '+')) {
        e.preventDefault();
        setZoom((z) => Math.min(4, Number((z + 0.25).toFixed(2))));
      } else if ((e.metaKey || e.ctrlKey) && e.key === '-') {
        e.preventDefault();
        setZoom((z) => Math.max(0.25, Number((z - 0.25).toFixed(2))));
      } else if ((e.metaKey || e.ctrlKey) && e.key === '0') {
        e.preventDefault();
        setZoom(1);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [target, onClose]);

  const handleCopyPath = useCallback(async () => {
    const text = resolvedPath || target?.filePath || '';
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard failures
    }
  }, [resolvedPath, target?.filePath]);

  if (!target || typeof document === 'undefined') return null;

  const fileName = getBaseName(resolvedPath || target.filePath);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={target.alt || fileName}
      data-workspace-image-modal="true"
      onClick={onClose}
      className="fixed inset-0 z-[95] bg-black/65 backdrop-blur-xs flex items-center justify-center p-4 sm:p-8"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-5xl max-h-[90vh] rounded-2xl border border-sage-hairline bg-surface shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Modal Header */}
        <div className="px-4 py-2.5 border-b border-sage-hairline bg-sage-subtle flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0 flex items-center gap-2">
            <FileImage className="w-4 h-4 text-purple-600 dark:text-purple-400 shrink-0" />
            <span className="text-xs font-semibold text-ink truncate">{fileName}</span>
            {size ? (
              <span className="text-[11px] font-mono text-muted shrink-0">
                ({formatBytes(size)})
              </span>
            ) : null}
            <span
              title={resolvedPath || target.filePath}
              className="hidden sm:inline text-[11px] font-mono text-muted truncate max-w-md"
            >
              {resolvedPath || target.filePath}
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {dataUrl && (
              <>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.max(0.25, Number((z - 0.25).toFixed(2))))}
                  title="Zoom out"
                  aria-label="Zoom out"
                  className="p-1.5 rounded-lg text-muted hover:text-ink hover:bg-sage-surface transition-colors cursor-pointer"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <span className="px-1.5 text-[11px] font-mono text-ink-secondary min-w-[44px] text-center">
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(4, Number((z + 0.25).toFixed(2))))}
                  title="Zoom in"
                  aria-label="Zoom in"
                  className="p-1.5 rounded-lg text-muted hover:text-ink hover:bg-sage-surface transition-colors cursor-pointer"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
                {zoom !== 1 && (
                  <button
                    type="button"
                    onClick={() => setZoom(1)}
                    title="Reset zoom"
                    aria-label="Reset zoom"
                    className="p-1.5 rounded-lg text-muted hover:text-ink hover:bg-sage-surface transition-colors cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                  </button>
                )}
                <div className="w-px h-4 bg-sage-hairline mx-1" aria-hidden="true" />
              </>
            )}

            <button
              type="button"
              onClick={() => void handleCopyPath()}
              title="Copy file path"
              aria-label="Copy file path"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs text-muted hover:text-ink hover:bg-sage-surface transition-colors cursor-pointer"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                  <span className="text-emerald-600 dark:text-emerald-400 font-medium">Copied</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copy path</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={onClose}
              title="Close (Esc)"
              aria-label="Close image preview"
              className="p-1.5 rounded-lg text-muted hover:text-ink hover:bg-sage-surface transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Modal Image Viewport */}
        <div className="flex-1 min-h-[280px] overflow-auto bg-canvas/70 flex items-center justify-center p-4 sm:p-6">
          {loading ? (
            <div className="flex flex-col items-center gap-2 text-xs text-muted">
              <Loader2 className="w-5 h-5 animate-spin text-ink-secondary" />
              <span>Loading image from workspace</span>
            </div>
          ) : error ? (
            <div className="max-w-md px-4 py-3 rounded-xl bg-danger-surface border border-danger/25 flex items-start gap-2.5 text-xs text-danger">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="font-semibold">Unable to preview image</div>
                <div className="break-words">{error}</div>
              </div>
            </div>
          ) : dataUrl ? (
            <img
              src={dataUrl}
              alt={target.alt || fileName}
              onDoubleClick={() => setZoom((z) => (z === 1 ? 2 : 1))}
              style={{
                transform: `scale(${zoom})`,
                transformOrigin: 'center center',
              }}
              className="max-h-[75vh] max-w-full w-auto h-auto object-contain rounded-lg shadow-sm transition-transform duration-150"
            />
          ) : null}
        </div>
      </div>
    </div>,
    document.body
  );
};
