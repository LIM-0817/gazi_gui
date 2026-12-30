import React, { useMemo, useRef, useState } from 'react';
import { ArrowRight, Check, GitBranch, MessageSquarePlus, Send, Sparkles, X } from 'lucide-react';
import type { AgentOptionChoice, AgentOptionQuestion } from '../types.ts';
import { isIMEComposing } from '../utils/ime.ts';
import {
  formatOptionFormReply,
  isOtherCustomChoiceLabel,
} from '../utils/agentOptions.ts';

interface AgentOptionPickerProps {
  questions: AgentOptionQuestion[];
  onSelectReply: (replyText: string) => void;
  onBranchWithReply: (replyText: string) => void;
  onDismiss?: () => void;
}

export const AgentOptionPicker: React.FC<AgentOptionPickerProps> = ({
  questions,
  onSelectReply,
  onBranchWithReply,
  onDismiss,
}) => {
  const [dismissed, setDismissed] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [selectedByQuestion, setSelectedByQuestion] = useState<Record<string, string[]>>({});
  const [customOpen, setCustomOpen] = useState(false);
  const [customDraft, setCustomDraft] = useState('');
  const customInputRef = useRef<HTMLInputElement | null>(null);

  const isFormMode = useMemo(
    () => questions.length > 1 || questions.some((q) => Boolean(q.multiSelect)),
    [questions]
  );

  if (dismissed || submitted || questions.length === 0) return null;

  const handleDismiss = () => {
    setDismissed(true);
    onDismiss?.();
  };

  const dispatchReply = (replyText: string) => {
    if (submitted || !replyText.trim()) return;
    setSubmitted(true);
    onSelectReply(replyText);
  };

  const dispatchBranch = (replyText: string) => {
    if (submitted || !replyText.trim()) return;
    setSubmitted(true);
    onBranchWithReply(replyText);
  };

  const openCustomInput = () => {
    setCustomOpen(true);
    window.requestAnimationFrame(() => {
      customInputRef.current?.focus();
    });
  };

  const toggleChoice = (q: AgentOptionQuestion, choice: AgentOptionChoice) => {
    if (isOtherCustomChoiceLabel(choice.label)) {
      openCustomInput();
      return;
    }
    setSelectedByQuestion((prev) => {
      const cur = prev[q.id] ?? [];
      if (q.multiSelect) {
        const exists = cur.includes(choice.id);
        return {
          ...prev,
          [q.id]: exists ? cur.filter((id) => id !== choice.id) : [...cur, choice.id],
        };
      }
      return {
        ...prev,
        [q.id]: cur[0] === choice.id ? [] : [choice.id],
      };
    });
  };

  const buildFormReply = (): string =>
    formatOptionFormReply(questions, selectedByQuestion, customDraft);

  const hasFormSelection =
    Object.values(selectedByQuestion).some((ids) => ids.length > 0) ||
    Boolean(customDraft.trim());

  // Single-question single-select mode: 1-click immediate selection (plus branch button)
  if (!isFormMode) {
    const q = questions[0];
    return (
      <div className="mt-1 rounded-composer border border-sage-hairline bg-sage-subtle/75 p-3.5 flex flex-col gap-2.5 select-none">
        <div className="flex items-start justify-between gap-2 px-0.5">
          <div className="flex items-start gap-1.5 min-w-0">
            <Sparkles className="w-3.5 h-3.5 text-leaf-green shrink-0 mt-0.5" />
            <span className="text-[13px] font-semibold text-ink leading-snug break-words">
              {q.header ? `${q.header} · ${q.question}` : q.question || 'Choose an option'}
            </span>
          </div>
          <button
            type="button"
            onClick={handleDismiss}
            title="Show as plain text"
            aria-label="Dismiss options"
            className="p-0.5 rounded-md text-muted-light hover:text-ink hover:bg-sage-surface transition-colors shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex flex-col gap-1.5">
          {q.options.map((opt, idx) => {
            const isOtherPlaceholder = isOtherCustomChoiceLabel(opt.label);
            return (
              <div
                key={opt.id}
                className="group relative flex items-stretch gap-1.5"
              >
                <button
                  type="button"
                  onClick={() => {
                    if (isOtherPlaceholder) {
                      openCustomInput();
                    } else {
                      dispatchReply(opt.replyText);
                    }
                  }}
                  className="flex-1 min-w-0 text-left px-3 py-2 rounded-xl bg-surface hover:bg-sage-surface border border-sage-hairline hover:border-accent/45 transition-all flex items-start gap-2.5 cursor-pointer shadow-2xs"
                >
                  <span className="mt-0.5 w-5 h-5 rounded-md bg-sage-subtle border border-sage-hairline text-[11px] font-mono font-semibold text-ink-secondary flex items-center justify-center shrink-0">
                    {opt.key || idx + 1}
                  </span>
                  <span className="flex-1 min-w-0 flex flex-col gap-0.5">
                    <span className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[13px] font-medium text-ink leading-snug">
                        {opt.label}
                      </span>
                      {opt.recommended && (
                        <span className="px-1.5 py-0.2 rounded-full bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 text-[10px] font-semibold">
                          Recommended
                        </span>
                      )}
                    </span>
                    {opt.description && (
                      <span className="text-xs text-muted leading-relaxed line-clamp-2">
                        {opt.description}
                      </span>
                    )}
                  </span>
                  <ArrowRight className="w-3.5 h-3.5 text-muted-light group-hover:text-ink mt-1 shrink-0 transition-transform group-hover:translate-x-0.5" />
                </button>

                {!isOtherPlaceholder && (
                  <button
                    type="button"
                    onClick={() => dispatchBranch(opt.replyText)}
                    title="Try this option in a new branch"
                    aria-label={`Branch with ${opt.label}`}
                    className="px-2.5 rounded-xl bg-surface hover:bg-sage-surface border border-sage-hairline hover:border-leaf-green/50 text-muted hover:text-leaf-green transition-colors flex items-center justify-center shrink-0 cursor-pointer"
                  >
                    <GitBranch className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>

        {customOpen ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!customDraft.trim()) return;
              dispatchReply(customDraft.trim());
            }}
            className="flex items-center gap-1.5 pt-0.5"
          >
            <input
              ref={customInputRef}
              autoFocus
              value={customDraft}
              onChange={(e) => setCustomDraft(e.target.value)}
              onKeyDown={(e) => {
                if (isIMEComposing(e)) return;
                if (e.key === 'Escape') {
                  setCustomOpen(false);
                  setCustomDraft('');
                }
              }}
              placeholder="Type a custom choice or instruction"
              className="flex-1 rounded-pill bg-surface border border-sage-hairline px-3 py-1.5 text-xs text-ink placeholder:text-muted-light focus:outline-none focus:border-accent-border"
            />
            <button
              type="submit"
              disabled={!customDraft.trim()}
              className="h-7 px-3 rounded-pill bg-accent hover:bg-accent-hover text-on-accent disabled:opacity-35 text-xs font-semibold inline-flex items-center gap-1 transition-colors"
            >
              <Send className="w-3 h-3" />
              <span>Send</span>
            </button>
          </form>
        ) : (
          <div className="flex items-center justify-between px-0.5">
            <button
              type="button"
              onClick={openCustomInput}
              className="inline-flex items-center gap-1 text-[11.5px] text-muted hover:text-ink transition-colors cursor-pointer"
            >
              <MessageSquarePlus className="w-3 h-3" />
              <span>Other response</span>
            </button>
            <span className="text-[11px] text-muted-light">
              Click to reply · Branch icon forks a new branch
            </span>
          </div>
        )}
      </div>
    );
  }

  // Multi-question or Multi-select mode
  return (
    <div className="mt-1 rounded-composer border border-sage-hairline bg-sage-subtle/75 p-3.5 flex flex-col gap-3 select-none">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-1.5 min-w-0">
          <Sparkles className="w-3.5 h-3.5 text-leaf-green shrink-0 mt-0.5" />
          <span className="text-[13px] font-semibold text-ink leading-snug break-words">
            {questions.length > 1 ? 'Select options to continue' : questions[0].question}
          </span>
        </div>
        <button
          type="button"
          onClick={handleDismiss}
          title="Show as plain text"
          aria-label="Dismiss options"
          className="p-0.5 rounded-md text-muted-light hover:text-ink hover:bg-sage-surface transition-colors shrink-0"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="flex flex-col gap-3">
        {questions.map((q) => {
          const pickedIds = selectedByQuestion[q.id] ?? [];
          return (
            <div key={q.id} className="flex flex-col gap-1.5">
              {(questions.length > 1 || q.multiSelect) && (
                <div className="flex items-center justify-between gap-2 px-0.5">
                  <span className="text-xs font-medium text-ink-secondary">
                    {q.question}
                  </span>
                  {q.multiSelect && (
                    <span className="text-[10.5px] text-muted-light shrink-0">
                      Select one or more
                    </span>
                  )}
                </div>
              )}

              <div className="flex flex-col gap-1.5">
                {q.options.map((opt, idx) => {
                  const isPicked = pickedIds.includes(opt.id);
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => toggleChoice(q, opt)}
                      className={`w-full text-left px-3 py-2 rounded-xl border transition-all flex items-start gap-2.5 cursor-pointer ${
                        isPicked
                          ? 'bg-accent-tint border-accent text-ink'
                          : 'bg-surface hover:bg-sage-surface border-sage-hairline text-ink-secondary'
                      }`}
                    >
                      <span
                        className={`mt-0.5 w-4 h-4 rounded ${
                          q.multiSelect ? 'rounded-sm' : 'rounded-full'
                        } border flex items-center justify-center shrink-0 ${
                          isPicked
                            ? 'bg-accent border-accent text-on-accent'
                            : 'border-muted-light bg-surface'
                        }`}
                      >
                        {isPicked ? (
                          <Check className="w-2.5 h-2.5" />
                        ) : (
                          <span className="text-[9.5px] font-mono text-muted">
                            {opt.key || idx + 1}
                          </span>
                        )}
                      </span>
                      <span className="flex-1 min-w-0 flex flex-col gap-0.5">
                        <span className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-[13px] font-medium text-ink leading-snug">
                            {opt.label}
                          </span>
                          {opt.recommended && (
                            <span className="px-1.5 py-0.2 rounded-full bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 text-[10px] font-semibold">
                              Recommended
                            </span>
                          )}
                        </span>
                        {opt.description && (
                          <span className="text-xs text-muted leading-relaxed">
                            {opt.description}
                          </span>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      <input
        ref={customInputRef}
        value={customDraft}
        onChange={(e) => setCustomDraft(e.target.value)}
        placeholder="Optional additional note"
        className="w-full rounded-pill bg-surface border border-sage-hairline px-3 py-1.5 text-xs text-ink placeholder:text-muted-light focus:outline-none focus:border-accent-border"
      />

      <div className="flex items-center justify-end gap-2 pt-0.5">
        <button
          type="button"
          disabled={!hasFormSelection}
          onClick={() => {
            const reply = buildFormReply();
            if (reply) dispatchBranch(reply);
          }}
          className="h-8 px-3 rounded-pill border border-sage-hairline bg-surface hover:bg-sage-surface text-xs font-medium text-ink-secondary hover:text-ink disabled:opacity-35 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
        >
          <GitBranch className="w-3.5 h-3.5 text-leaf-green" />
          <span>Branch with selection</span>
        </button>
        <button
          type="button"
          disabled={!hasFormSelection}
          onClick={() => {
            const reply = buildFormReply();
            if (reply) dispatchReply(reply);
          }}
          className="h-8 px-3.5 rounded-pill bg-accent hover:bg-accent-hover text-on-accent disabled:opacity-35 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
        >
          <Send className="w-3 h-3" />
          <span>Send selection</span>
        </button>
      </div>
    </div>
  );
};
