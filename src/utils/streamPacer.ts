export interface SmoothStreamPacer {
  push: (delta: string) => void;
  finish: () => Promise<string>;
  abort: () => void;
  getDisplayedText: () => string;
  getTargetText: () => string;
}

const TICK_MS = 16;
const GFM_SEP_AHEAD_RE = /^[^\n]*\n\s*\|(?:\s*:?-{2,}:?\s*\|)+\s*(?:\n|$)/;

function shouldAnimateInForeground(): boolean {
  if (typeof globalThis.window === 'undefined') return false;
  if (
    typeof globalThis.document !== 'undefined' &&
    globalThis.document.visibilityState === 'hidden'
  ) {
    return false;
  }
  return true;
}

function advanceIndexCleanly(text: string, from: number, rawStep: number): number {
  const len = text.length;
  if (from >= len) return len;

  // If we are at the start of a Markdown table header row and the "| --- | --- |"
  // delimiter row is already buffered right after it, jump straight past the delimiter
  // so remark-gfm renders <table><thead> immediately without flashing raw pipes.
  const sliceAhead = text.slice(from, Math.min(len, from + 240));
  if (
    (from === 0 || text.charCodeAt(from - 1) === 10) &&
    sliceAhead.trimStart().startsWith('|')
  ) {
    const sepMatch = sliceAhead.match(GFM_SEP_AHEAD_RE);
    if (sepMatch) {
      return Math.min(len, from + sepMatch[0].length);
    }
  }

  let next = Math.min(len, from + Math.max(1, rawStep));

  // Snap forward by 1-3 chars to a nearby space or newline so tokens appear on natural
  // word/subword boundaries instead of slicing mid-syllable on every frame.
  if (rawStep >= 3 && next < len) {
    const lookaheadLimit = Math.min(len, next + 3);
    for (let i = next; i < lookaheadLimit; i++) {
      const ch = text.charCodeAt(i);
      if (ch === 32 || ch === 10) {
        next = i + 1;
        break;
      }
    }
  }

  // Never split a UTF-16 surrogate pair
  if (next < len) {
    const prevCode = text.charCodeAt(next - 1);
    if (prevCode >= 0xd800 && prevCode <= 0xdbff) {
      next += 1;
    }
  }

  return Math.min(len, next);
}

/**
 * Smoothly paces incoming LLM / CLI response chunks at ~60fps so bursty or
 * single-shot CLI outputs (e.g. `codex exec --json` `item.completed`) write out
 * progressively like native token streaming while keeping long replies snappy.
 */
export function createSmoothStreamPacer(opts: {
  onUpdate: (displayedText: string) => void;
  forceAnimate?: boolean;
}): SmoothStreamPacer {
  let targetText = '';
  let displayedLen = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let sourceFinished = false;
  let aborted = false;
  let finishResolvers: Array<(finalText: string) => void> = [];

  const isAnimated = () => Boolean(opts.forceAnimate) || shouldAnimateInForeground();

  const stopTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const resolveFinishWaiters = () => {
    if (finishResolvers.length === 0) return;
    const finalStr = targetText.slice(0, displayedLen);
    const waiters = finishResolvers;
    finishResolvers = [];
    for (const resolve of waiters) {
      resolve(finalStr);
    }
  };

  const computeStep = (backlog: number): number => {
    if (sourceFinished) {
      // Complete even large 2,500+ char CLI blocks smoothly within ~0.4s - 1.4s
      return Math.max(5, Math.min(96, Math.ceil(backlog * 0.042)));
    }
    if (backlog <= 16) return Math.min(backlog, 2);
    if (backlog <= 96) return Math.max(3, Math.ceil(backlog * 0.055));
    return Math.max(6, Math.ceil(backlog * 0.045));
  };

  const tick = () => {
    timer = null;
    if (aborted) return;

    if (!isAnimated()) {
      if (displayedLen < targetText.length) {
        displayedLen = targetText.length;
        opts.onUpdate(targetText);
      }
      if (sourceFinished) resolveFinishWaiters();
      return;
    }

    const backlog = targetText.length - displayedLen;
    if (backlog <= 0) {
      if (sourceFinished) resolveFinishWaiters();
      return;
    }

    const step = computeStep(backlog);
    displayedLen = advanceIndexCleanly(targetText, displayedLen, step);
    opts.onUpdate(targetText.slice(0, displayedLen));

    if (displayedLen < targetText.length) {
      timer = setTimeout(tick, TICK_MS);
    } else if (sourceFinished) {
      resolveFinishWaiters();
    }
  };

  const ensureRunning = () => {
    if (aborted || timer !== null) return;
    if (displayedLen >= targetText.length) {
      if (sourceFinished) resolveFinishWaiters();
      return;
    }
    if (!isAnimated()) {
      displayedLen = targetText.length;
      opts.onUpdate(targetText);
      if (sourceFinished) resolveFinishWaiters();
      return;
    }
    // Reveal the very first token chunk immediately on arrival so perceived latency is 0ms
    if (displayedLen === 0 && targetText.length > 0) {
      const initialStep = Math.min(targetText.length, computeStep(targetText.length));
      displayedLen = advanceIndexCleanly(targetText, 0, initialStep);
      opts.onUpdate(targetText.slice(0, displayedLen));
      if (displayedLen >= targetText.length) {
        if (sourceFinished) resolveFinishWaiters();
        return;
      }
    }
    timer = setTimeout(tick, TICK_MS);
  };

  return {
    push(delta: string) {
      if (aborted || !delta) return;
      targetText += delta;
      ensureRunning();
    },

    finish() {
      if (aborted) {
        return Promise.resolve(targetText.slice(0, displayedLen));
      }
      sourceFinished = true;
      if (!isAnimated()) {
        stopTimer();
        if (displayedLen < targetText.length) {
          displayedLen = targetText.length;
          opts.onUpdate(targetText);
        }
        return Promise.resolve(targetText);
      }
      if (displayedLen >= targetText.length) {
        stopTimer();
        return Promise.resolve(targetText);
      }
      return new Promise<string>((resolve) => {
        finishResolvers.push(resolve);
        ensureRunning();
      });
    },

    abort() {
      if (aborted) return;
      aborted = true;
      stopTimer();
      resolveFinishWaiters();
    },

    getDisplayedText() {
      return targetText.slice(0, displayedLen);
    },

    getTargetText() {
      return targetText;
    },
  };
}
