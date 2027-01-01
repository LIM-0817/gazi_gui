import React, { useEffect, useState } from 'react';
import { GitMerge, HardDrive, Loader2, Trash2, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { useSafeBackdropClose } from '../utils/modalBackdrop';

export const DeleteConfirmModal: React.FC = () => {
  const target = useAppStore((s) => s.deleteConfirmTarget);
  const closeDeleteConfirm = useAppStore((s) => s.closeDeleteConfirm);
  const confirmPendingDelete = useAppStore((s) => s.confirmPendingDelete);

  const [isDeleting, setIsDeleting] = useState(false);

  useEffect(() => {
    if (!target) {
      setIsDeleting(false);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        closeDeleteConfirm();
      } else if (e.key === 'Enter' && !isDeleting) {
        e.preventDefault();
        setIsDeleting(true);
        void confirmPendingDelete().finally(() => setIsDeleting(false));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [target, isDeleting, closeDeleteConfirm, confirmPendingDelete]);

  const backdropProps = useSafeBackdropClose(Boolean(target), closeDeleteConfirm);

  if (!target) return null;

  const isSquadAgent = target.kind === 'squad-agent';
  const detachedMergeCount =
    target.kind === 'squad-agent' || target.kind === 'thread'
      ? target.detachedMergeCount ?? 0
      : 0;
  const noun =
    target.kind === 'project'
      ? 'Project'
      : target.kind === 'thread'
      ? 'Branch'
      : isSquadAgent
      ? 'Agent'
      : 'Chat';

  const handleConfirm = async () => {
    if (isDeleting) return;
    setIsDeleting(true);
    try {
      await confirmPendingDelete();
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div
      {...backdropProps}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 backdrop-blur-2xs p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl bg-surface border border-sage-hairline shadow-2xl overflow-hidden flex flex-col"
      >
        <div className="px-5 py-3.5 border-b border-sage-hairline bg-sage-subtle flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Trash2 className="w-4 h-4 text-danger shrink-0" />
            <h2 className="text-sm font-semibold text-ink">
              {isSquadAgent ? 'Remove Agent from Squad' : `Delete ${noun} from GaziGUI`}
            </h2>
          </div>
          <button
            type="button"
            onClick={closeDeleteConfirm}
            aria-label="Close"
            className="p-1.5 rounded-pill text-muted hover:text-ink hover:bg-sage-surface"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 bg-surface">
          <p className="text-xs text-ink leading-relaxed">
            Remove <span className="font-semibold">&ldquo;{target.title}&rdquo;</span> from{' '}
            {isSquadAgent ? 'this Squad' : 'GaziGUI'}?
          </p>

          {detachedMergeCount > 0 && (
            <div className="p-3.5 rounded-xl bg-emerald-500/[0.06] border border-emerald-500/30 flex items-start gap-2.5">
              <GitMerge className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              <div className="space-y-1 text-xs leading-relaxed">
                <div className="font-semibold text-ink">
                  {detachedMergeCount}{' '}
                  {detachedMergeCount === 1 ? 'merged conclusion' : 'merged conclusions'} preserved
                </div>
                <p className="text-ink-secondary">
                  Summaries already merged into other {isSquadAgent ? 'agents' : 'branches'} will
                  remain intact as standalone notes, and their conversation context will stay
                  unaffected.
                </p>
              </div>
            </div>
          )}

          <div className="p-3.5 rounded-xl bg-sage-subtle border border-sage-hairline flex items-start gap-2.5">
            <HardDrive className="w-4 h-4 text-ink-secondary shrink-0 mt-0.5" />
            <div className="space-y-1 text-xs leading-relaxed">
              <div className="font-semibold text-ink">
                Your conversation is not permanently deleted
              </div>
              <p className="text-ink-secondary">
                This action only removes the {noun.toLowerCase()} from GaziGUI. Any underlying CLI
                conversation files stored on your computer or SSH server remain intact and can be
                reopened anytime with{' '}
                <code className="font-mono text-[11px] px-1 py-0.5 rounded bg-surface border border-sage-hairline text-ink">
                  /resume
                </code>
                .
              </p>
            </div>
          </div>

          <div className="pt-1 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={closeDeleteConfirm}
              disabled={isDeleting}
              className="px-3.5 py-2 rounded-xl border border-sage-hairline bg-surface hover:bg-sage-subtle text-xs font-medium text-ink transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleConfirm()}
              disabled={isDeleting}
              className="px-3.5 py-2 rounded-xl bg-danger text-white hover:opacity-90 text-xs font-semibold flex items-center gap-1.5 transition-opacity cursor-pointer disabled:opacity-60"
            >
              {isDeleting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Trash2 className="w-3.5 h-3.5" />
              )}
              <span>{isSquadAgent ? 'Remove Agent' : 'Delete from GaziGUI'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
