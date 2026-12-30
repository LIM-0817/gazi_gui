import type { Turn } from '../types.ts';

export function extractInlineThinkTag(rawMarkdown: string): {
  inlineThinking: string;
  cleanMarkdown: string;
  unclosedThink: boolean;
} {
  const text = String(rawMarkdown || '');
  if (!/<think>/i.test(text)) {
    return { inlineThinking: '', cleanMarkdown: text, unclosedThink: false };
  }

  const parts: string[] = [];
  let stripped = text.replace(/<think>([\s\S]*?)<\/think>/gi, (_m, inner: string) => {
    const t = inner.trim();
    if (t) parts.push(t);
    return '';
  });

  let unclosedThink = false;
  const openMatch = stripped.match(/<think>([\s\S]*)$/i);
  if (openMatch) {
    unclosedThink = true;
    const partial = openMatch[1].trim();
    if (partial) parts.push(partial);
    stripped = stripped.slice(0, openMatch.index);
  }

  return {
    inlineThinking: parts.join('\n\n').trim(),
    cleanMarkdown: stripped.replace(/^\s+/, ''),
    unclosedThink,
  };
}

export function resolveTurnThinking(
  turn: Pick<Turn, 'assistantResponse' | 'thinkingText'>
): {
  thinkingText: string;
  cleanResponse: string;
  unclosedThink: boolean;
} {
  const { inlineThinking, cleanMarkdown, unclosedThink } = extractInlineThinkTag(
    turn.assistantResponse
  );
  const explicit = (turn.thinkingText || '').trim();
  const combined =
    explicit && inlineThinking && !explicit.includes(inlineThinking)
      ? `${explicit}\n\n${inlineThinking}`
      : explicit || inlineThinking;

  return {
    thinkingText: combined,
    cleanResponse: cleanMarkdown,
    unclosedThink,
  };
}

export function formatThoughtDurationLabel(durationMs?: number): string {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs <= 0) {
    return 'Thought';
  }
  const totalSeconds = Math.max(1, Math.round(durationMs / 1000));
  if (totalSeconds < 60) {
    return totalSeconds === 1
      ? 'Thought for 1 second'
      : `Thought for ${totalSeconds} seconds`;
  }
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return secs > 0 ? `Thought for ${mins}m ${secs}s` : `Thought for ${mins}m`;
}
