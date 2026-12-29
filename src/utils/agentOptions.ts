import type { AgentOptionChoice, AgentOptionQuestion, Turn } from '../types.ts';

const RECOMMENDED_RE = /\s*(?:\((?:recommended|추천|권장)\)|\[(?:recommended|추천|권장)\])\s*/gi;

const CHOICE_CUE_RE =
  /\?|which\b|what\s+would\s+you|would\s+you\s+(?:like|prefer)|do\s+you\s+(?:want|prefer)|please\s+(?:choose|select|pick)|\b(?:choose|select|pick)\s+(?:one|an?\b|from|between|the)|how\s+(?:should|would)\s+(?:we|i|you)|let\s+me\s+know\s+(?:which|how|what)|options?\s*:|선택|골라|고르|어떤\s*(?:것|방식|방법|방향|옵션|안)|어느\s*(?:쪽|것|방식|옵션)|원하시|진행할까요|할까요|알려\s*주/i;

const QUESTION_MARK_OR_STRONG_CHOICE_RE =
  /\?|please\s+(?:choose|select|pick)|\b(?:choose|select|pick)\s+(?:one|an?\b|from|between)|let\s+me\s+know\s+which|선택해|골라|어느\s*(?:쪽|것|방식)|어떤\s*(?:것|방식|방법|방향|옵션).*?(?:원하시|할까요)/i;

const NON_CHOICE_HEADING_RE =
  /^(?:#+\s*)?(?:summary|changes(?:\s+made)?|what\s+changed|steps\s+(?:completed|taken)|verification|test\s+results|how\s+to\s+(?:run|test|use)|getting\s+started|files\s+(?:changed|updated)|요약|변경\s*사항|수정\s*내역|실행\s*방법|검증\s*결과)\s*:?$/i;

const MULTI_SELECT_CUE_RE =
  /select\s+all\s+that\s+apply|choose\s+(?:one\s+or\s+more|any|multiple)|multiple\s+options|복수\s*선택|모두\s*선택|여러\s*개/i;

function stripFencedCodeBlocks(markdown: string): string {
  return String(markdown || '').replace(/```[\s\S]*?```/g, '\n[code]\n');
}

function cleanInlineMarkdown(raw: string): string {
  return raw
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitOptionLabelAndDescription(
  rawBody: string,
  extraDescLines: string[] = []
): {
  label: string;
  description?: string;
  recommended: boolean;
} {
  let text = rawBody.trim();
  const recommended =
    RECOMMENDED_RE.test(text) || extraDescLines.some((l) => RECOMMENDED_RE.test(l));
  RECOMMENDED_RE.lastIndex = 0;
  text = text.replace(RECOMMENDED_RE, ' ').replace(/\s+/g, ' ').trim();

  const fallbackExtraDesc = extraDescLines
    .map((l) =>
      cleanInlineMarkdown(
        l
          .replace(/^[-*•]\s+/, '')
          .replace(RECOMMENDED_RE, ' ')
          .trim()
      )
    )
    .filter(Boolean)
    .join(' · ');

  // Pattern 1: **Bold Title** (: | - | —) Description
  const boldLead = text.match(/^\*\*([^*]{2,90})\*\*\s*(?:[:\-–—]\s*(.+))?$/);
  if (boldLead) {
    const label = cleanInlineMarkdown(boldLead[1]);
    const inlineDesc = boldLead[2] ? cleanInlineMarkdown(boldLead[2]) : '';
    const desc = [inlineDesc, fallbackExtraDesc].filter(Boolean).join(' · ') || undefined;
    return {
      label: label || cleanInlineMarkdown(text).slice(0, 80),
      ...(desc ? { description: desc.slice(0, 180) } : {}),
      recommended,
    };
  }

  // Pattern 2: Plain Title (: | — | - ) Description
  const delimMatch = text.match(/^([^:—–]{2,72}?)\s*(?::|—|–|\s-\s)\s+(.+)$/);
  if (delimMatch) {
    const label = cleanInlineMarkdown(delimMatch[1]);
    const inlineDesc = cleanInlineMarkdown(delimMatch[2]);
    const desc = [inlineDesc, fallbackExtraDesc].filter(Boolean).join(' · ') || undefined;
    if (label.length >= 2) {
      return {
        label,
        ...(desc ? { description: desc.slice(0, 180) } : {}),
        recommended,
      };
    }
  }

  const cleaned = cleanInlineMarkdown(text);
  if (cleaned.length <= 84) {
    return {
      label: cleaned,
      ...(fallbackExtraDesc ? { description: fallbackExtraDesc.slice(0, 180) } : {}),
      recommended,
    };
  }
  return {
    label: cleaned.slice(0, 76).trimEnd(),
    description: [cleaned, fallbackExtraDesc].filter(Boolean).join(' · ').slice(0, 180),
    recommended,
  };
}

interface RawLineInfo {
  raw: string;
  trimmed: string;
  indented: boolean;
}

interface ParsedRawItem {
  kind: 'number' | 'letter' | 'named' | 'bold-bullet';
  key: string;
  seqIndex: number;
  body: string;
  lineIdx: number;
  extraLines: string[];
}

function parseOptionLine(lineInfo: RawLineInfo, lineIdx: number): ParsedRawItem | null {
  const { trimmed, indented } = lineInfo;
  if (!trimmed || trimmed === '[code]') return null;

  // Indented sub-bullets belong to the parent option, not top-level option headers
  if (indented && /^[-*•]\s+/.test(trimmed)) {
    return null;
  }

  // 1. / 1) / **1.**
  const numMatch = trimmed.match(/^(?:\*\*)?(\d{1,2})[.)](?:\*\*)?\s+(.+)$/);
  if (numMatch) {
    const num = Number(numMatch[1]);
    if (num >= 1 && num <= 9) {
      return {
        kind: 'number',
        key: String(num),
        seqIndex: num,
        body: numMatch[2].trim(),
        lineIdx,
        extraLines: [],
      };
    }
  }

  // - **Option A**: / Option 1: / 옵션 1:
  const namedMatch = trimmed.match(
    /^(?:[-*•]\s+)?(?:\*\*)?(?:option|choice|approach|안|옵션|방법)\s+([1-9]|[A-F])(?:\*\*)?\s*[:.)\-–—]\s*(.+)$/i
  );
  if (namedMatch) {
    const token = namedMatch[1].toUpperCase();
    const isDigit = /^\d$/.test(token);
    const seqIndex = isDigit ? Number(token) : token.charCodeAt(0) - 64;
    return {
      kind: 'named',
      key: token,
      seqIndex,
      body: namedMatch[2].trim(),
      lineIdx,
      extraLines: [],
    };
  }

  // A. / A) / **A)**
  const letterMatch = trimmed.match(/^(?:[-*•]\s+)?(?:\*\*)?([A-F])[.)](?:\*\*)?\s+(.+)$/);
  if (letterMatch) {
    const letter = letterMatch[1].toUpperCase();
    return {
      kind: 'letter',
      key: letter,
      seqIndex: letter.charCodeAt(0) - 64,
      body: letterMatch[2].trim(),
      lineIdx,
      extraLines: [],
    };
  }

  // Top-level bold-titled bullet: - **SQLite (Recommended)**: Fast local DB
  if (!indented) {
    const boldBullet = trimmed.match(
      /^[-*•]\s+(\*\*[^*]{2,64}\*\*(?:\s*\((?:recommended|추천|권장)\))?\s*(?:[:\-–—]\s*.+)?)$/i
    );
    if (boldBullet) {
      return {
        kind: 'bold-bullet',
        key: '',
        seqIndex: 0,
        body: boldBullet[1].trim(),
        lineIdx,
        extraLines: [],
      };
    }
  }

  return null;
}

function isOptionContinuationLine(
  lineInfo: RawLineInfo,
  groupKind: ParsedRawItem['kind']
): boolean {
  const { trimmed, indented } = lineInfo;
  if (!trimmed || trimmed === '[code]') return false;
  if (/^#+\s/.test(trimmed)) return false;
  // A closing question sentence is NOT an option sub-description
  if (/\?\s*$/.test(trimmed) || CHOICE_CUE_RE.test(trimmed)) return false;
  if (indented) return true;
  if (groupKind !== 'bold-bullet' && /^[-*•]\s+/.test(trimmed)) return true;
  return false;
}

export function extractMarkdownOptionQuestions(
  assistantResponse: string,
  turnId = 'turn'
): AgentOptionQuestion[] {
  const stripped = stripFencedCodeBlocks(assistantResponse);
  const rawLines: RawLineInfo[] = stripped
    .split(/\r?\n/)
    .map((raw) => ({
      raw,
      trimmed: raw.trim(),
      indented: /^(?: {2,}|\t)/.test(raw),
    }))
    .filter((l) => l.trimmed.length > 0);

  if (rawLines.length < 3) return [];

  // Inspect the tail window (last 40 non-empty lines) where interactive choices appear
  const tail = rawLines.slice(-40);

  const groups: ParsedRawItem[][] = [];
  let currentGroup: ParsedRawItem[] = [];
  let lastItemLineIdx = -1;

  for (let i = 0; i < tail.length; i++) {
    const parsed = parseOptionLine(tail[i], i);
    if (parsed) {
      if (currentGroup.length === 0) {
        if (parsed.kind === 'bold-bullet' || parsed.seqIndex === 1) {
          if (parsed.kind === 'bold-bullet') {
            parsed.seqIndex = 1;
            parsed.key = '1';
          }
          currentGroup = [parsed];
          lastItemLineIdx = i;
        }
      } else {
        const prev = currentGroup[currentGroup.length - 1];
        const sameKind = parsed.kind === prev.kind;
        const nextSeq =
          parsed.kind === 'bold-bullet' ? prev.seqIndex + 1 : parsed.seqIndex;
        if (sameKind && nextSeq === prev.seqIndex + 1 && i - lastItemLineIdx <= 7) {
          if (parsed.kind === 'bold-bullet') {
            parsed.seqIndex = nextSeq;
            parsed.key = String(nextSeq);
          }
          currentGroup.push(parsed);
          lastItemLineIdx = i;
        } else if (parsed.kind === 'bold-bullet' || parsed.seqIndex === 1) {
          if (currentGroup.length >= 2) groups.push(currentGroup);
          if (parsed.kind === 'bold-bullet') {
            parsed.seqIndex = 1;
            parsed.key = '1';
          }
          currentGroup = [parsed];
          lastItemLineIdx = i;
        } else {
          if (currentGroup.length >= 2) groups.push(currentGroup);
          currentGroup = [];
        }
      }
    } else if (currentGroup.length > 0) {
      const activeItem = currentGroup[currentGroup.length - 1];
      if (
        i - activeItem.lineIdx <= 5 &&
        isOptionContinuationLine(tail[i], activeItem.kind)
      ) {
        activeItem.extraLines.push(tail[i].trimmed);
        lastItemLineIdx = i;
      }
    }
  }
  if (currentGroup.length >= 2) {
    groups.push(currentGroup);
  }

  if (groups.length === 0) return [];
  const chosenGroup = groups[groups.length - 1];
  if (chosenGroup.length < 2 || chosenGroup.length > 6) return [];

  const firstIdx = chosenGroup[0].lineIdx;
  const lastItem = chosenGroup[chosenGroup.length - 1];
  const lastConsumedIdx = lastItem.lineIdx + lastItem.extraLines.length;

  // Walk any remaining lines after the last option (skipping lines already consumed into lastItem.extraLines)
  let afterStartIdx = lastItem.lineIdx + 1;
  while (
    afterStartIdx < tail.length &&
    lastItem.extraLines.includes(tail[afterStartIdx].trimmed) &&
    afterStartIdx <= lastConsumedIdx
  ) {
    afterStartIdx++;
  }
  const trailingLines = tail
    .slice(afterStartIdx)
    .map((l) => l.trimmed)
    .filter((l) => l !== '[code]');

  // Options should live at the end of the turn (at most 3 closing lines after them)
  if (trailingLines.length > 3) return [];

  const leadingLines = tail
    .slice(Math.max(0, firstIdx - 3), firstIdx)
    .map((l) => l.trimmed)
    .filter((l) => l !== '[code]');

  const immediateHeading = leadingLines[leadingLines.length - 1] || '';
  const contextNearOptions = [...leadingLines, ...trailingLines].join(' ');

  // Bold-bullet lists are common in ordinary prose, so require a stricter question/choice cue
  if (chosenGroup[0].kind === 'bold-bullet') {
    if (!QUESTION_MARK_OR_STRONG_CHOICE_RE.test(contextNearOptions)) {
      return [];
    }
  } else if (!CHOICE_CUE_RE.test(contextNearOptions)) {
    return [];
  }

  if (
    NON_CHOICE_HEADING_RE.test(immediateHeading) &&
    !trailingLines.some((l) => CHOICE_CUE_RE.test(l))
  ) {
    return [];
  }

  const questionLine =
    [...trailingLines].reverse().find((l) => CHOICE_CUE_RE.test(l)) ||
    [...leadingLines].reverse().find((l) => CHOICE_CUE_RE.test(l)) ||
    immediateHeading ||
    'Choose an option to continue';

  const cleanQuestion = cleanInlineMarkdown(questionLine.replace(/^#+\s*/, ''));
  const multiSelect = MULTI_SELECT_CUE_RE.test(contextNearOptions);

  const options: AgentOptionChoice[] = chosenGroup.map((item, idx) => {
    const { label, description, recommended } = splitOptionLabelAndDescription(
      item.body,
      item.extraLines
    );
    const key = item.key || String(idx + 1);
    return {
      id: `${turnId}_opt_${idx + 1}`,
      key,
      label,
      ...(description ? { description } : {}),
      ...(recommended ? { recommended: true } : {}),
      replyText: `${key}. ${label}`,
    };
  });

  if (options.some((o) => !o.label)) return [];

  return [
    {
      id: `${turnId}_q_1`,
      question: cleanQuestion,
      ...(multiSelect ? { multiSelect: true } : {}),
      options,
    },
  ];
}

export function formatOptionFormReply(
  questions: AgentOptionQuestion[],
  selectedByQuestion: Record<string, string[]>,
  customDraft = ''
): string {
  const lines: string[] = [];
  for (const q of questions) {
    const pickedIds = selectedByQuestion[q.id] ?? [];
    const pickedChoices = q.options.filter((o) => pickedIds.includes(o.id));
    if (pickedChoices.length === 0) continue;
    if (questions.length === 1) {
      lines.push(pickedChoices.map((c) => c.replyText).join(', '));
    } else {
      const heading = q.header || q.question;
      lines.push(`- ${heading}: ${pickedChoices.map((c) => c.label).join(', ')}`);
    }
  }
  if (customDraft.trim()) {
    lines.push(lines.length > 0 ? `Additional note: ${customDraft.trim()}` : customDraft.trim());
  }
  return lines.join('\n').trim();
}

export function resolveTurnOptionQuestions(
  turn: Pick<Turn, 'id' | 'assistantResponse' | 'optionQuestions'>
): AgentOptionQuestion[] {
  if (Array.isArray(turn.optionQuestions) && turn.optionQuestions.length > 0) {
    return turn.optionQuestions.filter(
      (q) => q && Array.isArray(q.options) && q.options.length > 0
    );
  }
  if (!turn.assistantResponse || !turn.assistantResponse.trim()) {
    return [];
  }
  return extractMarkdownOptionQuestions(turn.assistantResponse, turn.id);
}
