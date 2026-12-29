import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { computeWorkspaceBranchIdentities } from '../utils/branchIdentity';
import { isIMEComposing } from '../utils/ime';
import { useSafeBackdropClose } from '../utils/modalBackdrop';

export const RenameBranchModal: React.FC = () => {
  const targetThreadId = useAppStore((s) => s.renameBranchModalThreadId);
  const threads = useAppStore((s) => s.threads);
  const setRenameBranchModalThreadId = useAppStore((s) => s.setRenameBranchModalThreadId);
  const renameBranch = useAppStore((s) => s.renameBranch);

  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  const identity = useMemo(() => {
    if (!targetThreadId) return null;
    const { identityMap } = computeWorkspaceBranchIdentities(threads);
    return identityMap.get(targetThreadId) ?? null;
  }, [threads, targetThreadId]);

  useEffect(() => {
    if (!targetThreadId || !identity) return;
    setDraft(identity.name);
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 15);
    return () => window.clearTimeout(timer);
  }, [targetThreadId, identity]);

  const backdropProps = useSafeBackdropClose(Boolean(targetThreadId && identity), () =>
    setRenameBranchModalThreadId(null)
  );

  if (!targetThreadId || !identity) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await renameBranch(targetThreadId, draft);
  };

  return (
    <div
      {...backdropProps}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 backdrop-blur-2xs p-4"
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-sm rounded-2xl bg-surface border border-sage-hairline shadow-2xl p-5 space-y-4"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span
              style={{ backgroundColor: identity.color }}
              className="w-2.5 h-2.5 rounded-full shrink-0"
              aria-hidden="true"
            />
            <h3 className="text-sm font-semibold text-ink">Rename Branch</h3>
          </div>
          <button
            type="button"
            onClick={() => setRenameBranchModalThreadId(null)}
            aria-label="Close"
            className="p-1 rounded-pill text-muted hover:text-ink hover:bg-sage-surface"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <input
          ref={inputRef}
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={identity.defaultName}
          onKeyDown={(e) => {
            if (isIMEComposing(e)) return;
            if (e.key === 'Escape') {
              e.preventDefault();
              setRenameBranchModalThreadId(null);
            }
          }}
          className="w-full rounded-pill bg-sage-subtle border border-sage-hairline px-3.5 py-2 font-branch text-sm text-ink placeholder:text-muted-light focus:outline-none focus:border-ink"
        />

        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => setRenameBranchModalThreadId(null)}
            className="px-3.5 py-1.5 rounded-pill text-xs font-medium text-muted hover:text-ink"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="px-4 py-1.5 rounded-pill bg-accent hover:bg-accent-hover text-xs font-semibold text-on-accent transition-colors"
          >
            Save
          </button>
        </div>
      </form>
    </div>
  );
};
