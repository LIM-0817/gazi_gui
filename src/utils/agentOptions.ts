import type { AgentOptionChoice, AgentOptionQuestion, Turn } from '../types.ts';

const RECOMMENDED_RE = /\s*(?:\((?:recommended|추천|권장)\)|\[(?:recommended|추천|권장)\])\s*/gi;

const OTHER_OPTION_RE =
  /^(?:[^\w가-힣]*)(?:기타|직접\s*입력|다른\s*선택지|other|custom|something\s+else)(?:\s*\((?:직접\s*입력|자유\s*입력|custom|type[^)]*|specify[^)]*|write[^)]*)\))?\s*$/i;

const CHOICE_CUE_RE =
  /\?|which\b|what\s+would\s+you|would\s+you\s+(?:like|prefer)|do\s+you\s+(?:want|prefer)|please\s+(?:choose|select|pick)|\b(?:choose|select|pick)\s+(?:one|an?\b|from|between|the)|how\s+(?:should|would)\s+(?:we|i|you)|let\s+me\s+know\s+(?:which|how|what)|options?\s*:|선택|골라|고르|어떤\s*(?:것|방식|방법|방향|옵션|안)|어느\s*(?:쪽|것|방식|옵션)|원하시|진행할까요|할까요|알려\s*주|해보세요/i;

const EXPLICIT_PICK_PROMPT_RE =
  /마음에\s*드는.*?(?:골라|선택)|원하시는.*?(?:골라|선택|알려)|번호.*?(?:골라|선택|입력)|하나를?\s*(?:골라|선택)|please\s+(?:choose|select|pick)\b|\b(?:choose|select|pick)\s+(?:one|an?\s+option|from\s+below|your\s+preference)\b|which\s+(?:one|option|approach)\b/i;

const REDUNDANT_CLOSING_PROMPT_RE =
  /^(?:[^\w가-힣]*)(?:마음에\s*드는.*?(?:골라|선택)[^.!?]*[.!?]?|원하시는\s*(?:선택지|옵션|번호|방식).*?(?:골라|선택)[^.!?]*[.!?]?|하나를?\s*(?:골라|선택)[^.!?]*[.!?]?|please\s+(?:choose|select|pick)[^.!?]*[.!?]?|(?:choose|select|pick)\s+one[^.!?]*[.!?]?)[\s😊🙂🙌✨]*$/i;

const NON_CHOICE_HEADING_RE =
  /^(?:#+\s*)?(?:summary|changes(?:\s+made)?|what\s+changed|steps\s+(?:completed|taken)|verification|test\s+results|how\s+to\s+(?:run|test|use)|getting\s+started|files\s+(?:changed|updated)|요약|변경\s*사항|수정\s*내역|실행\s*방법|검증\s*결과)\s*:?$/i;

const MULTI_SELECT_CUE_RE =
  /select\s+all\s+that\s+apply|choose\s+(?:one\s+or\s+more|any|multiple)|multiple\s+options|복수\s*선택|모두\s*선택|여러\s*개/i;

const CIRCLED_NUMS = '①②③④⑤⑥⑦⑧⑨';
const KEYCAP_DIGIT_RE = /^([1-9])\uFE0F?\u20E3\s+(.+)$/;

const KO_WH_OR_ALT_RE =
  /(?:무엇|뭐가|뭘|뭔가요|어떻게|어떤|어느|언제|어디|누구|왜|얼마나|몇\s*개|아니면|혹은)/;
const EN_WH_OR_ALT_RE =
  /\b(?:what|which|how|why|where|when|who|whose|whom)\b|\s+or\s+/i;

const KO_YES_NO_CONFIRM_RE =
  /(?:할까요|드릴까요|볼까요|갈까요|될까요|좋을까요|괜찮을까요|맞을까요|맞나요|원하시나요|원하세요|하시겠어요|하시겠습니까)\s*\?["')\]\s😊🙂🤔✨]*$/;
const EN_YES_NO_CONFIRM_RE =
  /(?:^(?:should|shall|may|can|could|would|do|did|is|are)\s+(?:i|we|you|this|that|it)\b|would\s+you\s+like\b|do\s+you\s+want\b|ready\s+to\b|proceed\b|sound\s+good|make\s+sense|ok(?:ay)?\s+to\b)[^?]*\?["')\]\s😊🙂🤔✨]*$/i;

function tryExtractYesNoQuestion(
  nonEmptyLines: SourceLine[],
  turnId: string
): AgentOptionQuestion[] {
  const lastLine = nonEmptyLines[nonEmptyLines.length - 1];
  if (!lastLine || lastLine.inCodeFence) return [];
  const cleanedLine = cleanInlineMarkdown(lastLine.trimmed.replace(/^#+\s*/, ''));
  if (!cleanedLine || cleanedLine.length > 150 || !endsWithQuestionMark(cleanedLine)) {
    return [];
  }

  // Isolate the final sentence if the last line contains 2 sentences
  const sentences = cleanedLine.split(/(?<=[.!])\s+/);
  const finalSentence = (sentences[sentences.length - 1] || cleanedLine).trim();
  if (!finalSentence || finalSentence.length > 120) return [];

  const isKorean = /[가-힣]/.test(finalSentence);
  if (isKorean) {
    if (KO_WH_OR_ALT_RE.test(finalSentence)) return [];
    if (!KO_YES_NO_CONFIRM_RE.test(finalSentence)) return [];
    return [
      {
        id: `${turnId}_yn_1`,
        question: finalSentence,
        options: [
          {
            id: `${turnId}_yn_yes`,
            key: '1',
            label: '네, 진행해 주세요',
            replyText: '네, 진행해 주세요.',
          },
          {
            id: `${turnId}_yn_no`,
            key: '2',
            label: '아니요',
            replyText: '아니요, 잠시만요.',
          },
        ],
      },
    ];
  }

  if (EN_WH_OR_ALT_RE.test(finalSentence)) return [];
  if (!EN_YES_NO_CONFIRM_RE.test(finalSentence)) return [];
  return [
    {
      id: `${turnId}_yn_1`,
      question: finalSentence,
      options: [
        {
          id: `${turnId}_yn_yes`,
          key: '1',
          label: 'Yes, go ahead',
          replyText: 'Yes, please go ahead.',
        },
        {
          id: `${turnId}_yn_no`,
          key: '2',
          label: 'No',
          replyText: 'No, hold on.',
        },
      ],
    },
  ];
}

export function isOtherCustomChoiceLabel(label: string): boolean {
  return OTHER_OPTION_RE.test(String(label || '').trim());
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

function endsWithQuestionMark(line: string): boolean {
  const cleaned = cleanInlineMarkdown(line.replace(/^#+\s*/, ''));
  return /\?["')\]\s😊🙂🤔✨]*$/.test(cleaned);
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

interface SourceLine {
  origLineIdx: number;
  raw: string;
  trimmed: string;
  indented: boolean;
  inCodeFence: boolean;
}

interface ParsedRawItem {
  kind: 'number' | 'letter' | 'named' | 'bullet' | 'plain-choice';
  key: string;
  seqIndex: number;
  body: string;
  nonEmptyIdx: number;
  origStartLine: number;
  origEndLine: number;
  extraLines: string[];
}

function buildSourceLines(markdown: string): SourceLine[] {
  const split = String(markdown || '').split(/\r?\n/);
  const result: SourceLine[] = [];
  let inFence = false;

  for (let i = 0; i < split.length; i++) {
    const raw = split[i];
    const trimmed = raw.trim();
    if (/^```/.test(trimmed)) {
      result.push({
        origLineIdx: i,
        raw,
        trimmed,
        indented: false,
        inCodeFence: true,
      });
      inFence = !inFence;
      continue;
    }
    result.push({
      origLineIdx: i,
      raw,
      trimmed,
      indented: /^(?: {2,}|\t)/.test(raw),
      inCodeFence: inFence,
    });
  }
  return result;
}

function parseExplicitOptionLine(
  line: SourceLine,
  nonEmptyIdx: number
): ParsedRawItem | null {
  const { trimmed, indented, inCodeFence, origLineIdx } = line;
  if (!trimmed || inCodeFence) return null;
  if (indented && /^[-*•]\s+/.test(trimmed)) return null;

  // Strip optional Markdown heading prefix on numbered/lettered options (e.g. "### 1. SQLite")
  const unheaded = trimmed.replace(/^#{1,4}\s+/, '');

  // Circled numbers ①..⑨
  const circledIdx = CIRCLED_NUMS.indexOf(unheaded[0] || '');
  if (circledIdx >= 0 && unheaded.slice(1).trim().length > 0) {
    const num = circledIdx + 1;
    return {
      kind: 'number',
      key: String(num),
      seqIndex: num,
      body: unheaded.slice(1).trim(),
      nonEmptyIdx,
      origStartLine: origLineIdx,
      origEndLine: origLineIdx,
      extraLines: [],
    };
  }

  // Keycap emoji digits 1️⃣..9️⃣
  const keycapMatch = unheaded.match(KEYCAP_DIGIT_RE);
  if (keycapMatch) {
    const num = Number(keycapMatch[1]);
    return {
      kind: 'number',
      key: String(num),
      seqIndex: num,
      body: keycapMatch[2].trim(),
      nonEmptyIdx,
      origStartLine: origLineIdx,
      origEndLine: origLineIdx,
      extraLines: [],
    };
  }

  // 1. / 1) / [1] / (1) / **1.**
  const numMatch = unheaded.match(
    /^(?:\*\*)?(?:(\d{1,2})[.)]|\((\d{1,2})\)|\[(\d{1,2})\])(?:\*\*)?\s+(.+)$/
  );
  if (numMatch) {
    const num = Number(numMatch[1] || numMatch[2] || numMatch[3]);
    if (num >= 1 && num <= 9) {
      return {
        kind: 'number',
        key: String(num),
        seqIndex: num,
        body: numMatch[4].trim(),
        nonEmptyIdx,
        origStartLine: origLineIdx,
        origEndLine: origLineIdx,
        extraLines: [],
      };
    }
  }

  // Option 1: / Option A: / 옵션 1: / 방법 1: / A안:
  const namedMatch = unheaded.match(
    /^(?:[-*•]\s+)?(?:\*\*)?(?:(?:option|choice|approach|안|옵션|방법)\s*([1-9]|[A-F])|([A-F]|[\d])안)(?:\*\*)?\s*[:.)\-–—]\s*(.+)$/i
  );
  if (namedMatch) {
    const token = (namedMatch[1] || namedMatch[2]).toUpperCase();
    const isDigit = /^\d$/.test(token);
    const seqIndex = isDigit ? Number(token) : token.charCodeAt(0) - 64;
    return {
      kind: 'named',
      key: token,
      seqIndex,
      body: namedMatch[3].trim(),
      nonEmptyIdx,
      origStartLine: origLineIdx,
      origEndLine: origLineIdx,
      extraLines: [],
    };
  }

  // A. / A) / **A)**
  const letterMatch = unheaded.match(/^(?:[-*•]\s+)?(?:\*\*)?([A-F])[.)](?:\*\*)?\s+(.+)$/);
  if (letterMatch) {
    const letter = letterMatch[1].toUpperCase();
    return {
      kind: 'letter',
      key: letter,
      seqIndex: letter.charCodeAt(0) - 64,
      body: letterMatch[2].trim(),
      nonEmptyIdx,
      origStartLine: origLineIdx,
      origEndLine: origLineIdx,
      extraLines: [],
    };
  }

  // Top-level Markdown bullet (both bold "- **SQLite**: ..." and plain "- 집에서 푹 쉬기")
  if (!indented) {
    const bulletMatch = trimmed.match(/^[-*•]\s+(.+)$/);
    if (bulletMatch && bulletMatch[1].trim().length >= 2 && bulletMatch[1].trim().length <= 130) {
      return {
        kind: 'bullet',
        key: '',
        seqIndex: 0,
        body: bulletMatch[1].trim(),
        nonEmptyIdx,
        origStartLine: origLineIdx,
        origEndLine: origLineIdx,
        extraLines: [],
      };
    }
  }

  return null;
}

function isOptionContinuationLine(
  line: SourceLine,
  groupKind: ParsedRawItem['kind']
): boolean {
  const { trimmed, indented, inCodeFence } = line;
  if (!trimmed || inCodeFence) return false;
  if (/^#+\s/.test(trimmed)) return false;
  if (endsWithQuestionMark(trimmed) || EXPLICIT_PICK_PROMPT_RE.test(trimmed)) return false;
  if (indented) return true;
  if (groupKind !== 'bullet' && groupKind !== 'plain-choice' && /^[-*•]\s+/.test(trimmed)) {
    return true;
  }
  return false;
}

function tryExtractSandwichedPlainLines(
  tail: SourceLine[]
): ParsedRawItem[] | null {
  // Detects 2..6 short unbulleted choice lines sandwiched right between a '?' question line
  // and a closing choice prompt (e.g. Codex's plain-line choices without '-' or '1.').
  for (let qIdx = tail.length - 3; qIdx >= 0; qIdx--) {
    const qLine = tail[qIdx];
    if (qLine.inCodeFence || !endsWithQuestionMark(qLine.trimmed)) continue;

    const candidates: ParsedRawItem[] = [];
    let endPromptFound = false;

    for (let j = qIdx + 1; j < tail.length; j++) {
      const cur = tail[j];
      if (cur.inCodeFence) break;
      if (EXPLICIT_PICK_PROMPT_RE.test(cur.trimmed) || (j > qIdx + 2 && endsWithQuestionMark(cur.trimmed))) {
        endPromptFound = true;
        break;
      }
      // Must be a concise choice phrase (not a long multi-sentence paragraph)
      if (
        cur.trimmed.length < 2 ||
        cur.trimmed.length > 64 ||
        /^#+\s/.test(cur.trimmed) ||
        /[.!?]\s+.+[.!?]$/.test(cur.trimmed)
      ) {
        break;
      }
      const seq = candidates.length + 1;
      candidates.push({
        kind: 'plain-choice',
        key: String(seq),
        seqIndex: seq,
        body: cur.trimmed,
        nonEmptyIdx: j,
        origStartLine: cur.origLineIdx,
        origEndLine: cur.origLineIdx,
        extraLines: [],
      });
    }

    if (endPromptFound && candidates.length >= 2 && candidates.length <= 6) {
      return candidates;
    }
  }
  return null;
}

function selectBestQuestionHeader(
  leadingLines: SourceLine[],
  trailingLines: SourceLine[]
): { text: string; promotedOrigLineIdx: number | null } {
  // 1. Highest priority: immediate line right above the options if it ends with '?' or ':'
  //    or is a bold/heading prompt (e.g. "**갑자기 하루 휴가가 생긴다면?**" or "내일 하루가 통째로 비면 뭘 하고 싶어요?")
  for (let i = leadingLines.length - 1; i >= 0; i--) {
    const cand = leadingLines[i];
    if (endsWithQuestionMark(cand.trimmed)) {
      return {
        text: cleanInlineMarkdown(cand.trimmed.replace(/^#+\s*/, '')),
        promotedOrigLineIdx: i === leadingLines.length - 1 ? cand.origLineIdx : null,
      };
    }
  }

  // 2. Trailing line that explicitly asks a question ending with '?'
  for (let i = 0; i < trailingLines.length; i++) {
    const cand = trailingLines[i];
    if (endsWithQuestionMark(cand.trimmed)) {
      return {
        text: cleanInlineMarkdown(cand.trimmed.replace(/^#+\s*/, '')),
        promotedOrigLineIdx: cand.origLineIdx,
      };
    }
  }

  // 3. Immediate leading line if it is a concise prompt/heading (<= 72 chars)
  const immediateLead = leadingLines[leadingLines.length - 1];
  if (
    immediateLead &&
    immediateLead.trimmed.length <= 72 &&
    (CHOICE_CUE_RE.test(immediateLead.trimmed) || /[:：]\s*$/.test(immediateLead.trimmed))
  ) {
    return {
      text: cleanInlineMarkdown(immediateLead.trimmed.replace(/^#+\s*/, '')),
      promotedOrigLineIdx: immediateLead.origLineIdx,
    };
  }

  // 4. Short explicit pick prompt in trailing lines (never a long multi-sentence paragraph!)
  const shortTrailing = trailingLines.find(
    (l) => l.trimmed.length <= 64 && EXPLICIT_PICK_PROMPT_RE.test(l.trimmed)
  );
  if (shortTrailing) {
    return {
      text: cleanInlineMarkdown(shortTrailing.trimmed.replace(/^#+\s*/, '')),
      promotedOrigLineIdx: shortTrailing.origLineIdx,
    };
  }

  return {
    text: 'Choose an option',
    promotedOrigLineIdx: null,
  };
}

export interface ExtractedTurnOptionDisplay {
  questions: AgentOptionQuestion[];
  displayMarkdown: string;
}

export function extractMarkdownOptionDisplay(
  assistantResponse: string,
  turnId = 'turn'
): ExtractedTurnOptionDisplay {
  const rawText = String(assistantResponse || '');
  const allLines = buildSourceLines(rawText);
  const nonEmpty = allLines.filter((l) => l.trimmed.length > 0);

  if (nonEmpty.length === 0) {
    return { questions: [], displayMarkdown: rawText };
  }
  if (nonEmpty.length < 3) {
    const ynOnly = tryExtractYesNoQuestion(nonEmpty, turnId);
    return { questions: ynOnly, displayMarkdown: rawText };
  }

  const tailOffset = Math.max(0, nonEmpty.length - 42);
  const tail = nonEmpty.slice(tailOffset);

  const groups: ParsedRawItem[][] = [];
  let currentGroup: ParsedRawItem[] = [];
  let lastItemNonEmptyIdx = -1;

  for (let i = 0; i < tail.length; i++) {
    const parsed = parseExplicitOptionLine(tail[i], i);
    if (parsed) {
      if (currentGroup.length === 0) {
        if (parsed.kind === 'bullet' || parsed.seqIndex === 1) {
          if (parsed.kind === 'bullet') {
            parsed.seqIndex = 1;
            parsed.key = '1';
          }
          currentGroup = [parsed];
          lastItemNonEmptyIdx = i;
        }
      } else {
        const prev = currentGroup[currentGroup.length - 1];
        const sameKind = parsed.kind === prev.kind;
        const nextSeq = parsed.kind === 'bullet' ? prev.seqIndex + 1 : parsed.seqIndex;
        if (sameKind && nextSeq === prev.seqIndex + 1 && i - lastItemNonEmptyIdx <= 7) {
          if (parsed.kind === 'bullet') {
            parsed.seqIndex = nextSeq;
            parsed.key = String(nextSeq);
          }
          currentGroup.push(parsed);
          lastItemNonEmptyIdx = i;
        } else if (parsed.kind === 'bullet' || parsed.seqIndex === 1) {
          if (currentGroup.length >= 2) groups.push(currentGroup);
          if (parsed.kind === 'bullet') {
            parsed.seqIndex = 1;
            parsed.key = '1';
          }
          currentGroup = [parsed];
          lastItemNonEmptyIdx = i;
        } else {
          if (currentGroup.length >= 2) groups.push(currentGroup);
          currentGroup = [];
        }
      }
    } else if (currentGroup.length > 0) {
      const activeItem = currentGroup[currentGroup.length - 1];
      if (
        i - activeItem.nonEmptyIdx <= 5 &&
        isOptionContinuationLine(tail[i], activeItem.kind)
      ) {
        activeItem.extraLines.push(tail[i].trimmed);
        activeItem.origEndLine = tail[i].origLineIdx;
        lastItemNonEmptyIdx = i;
      }
    }
  }
  if (currentGroup.length >= 2) {
    groups.push(currentGroup);
  }

  let chosenGroup: ParsedRawItem[] | null =
    groups.length > 0 ? groups[groups.length - 1] : null;

  if (!chosenGroup || chosenGroup.length < 2 || chosenGroup.length > 6) {
    chosenGroup = tryExtractSandwichedPlainLines(tail);
  }

  if (!chosenGroup || chosenGroup.length < 2 || chosenGroup.length > 6) {
    const yn = tryExtractYesNoQuestion(nonEmpty, turnId);
    return { questions: yn, displayMarkdown: rawText };
  }

  const firstNonEmptyIdx = chosenGroup[0].nonEmptyIdx;
  const lastItem = chosenGroup[chosenGroup.length - 1];

  let afterIdx = lastItem.nonEmptyIdx + 1;
  while (
    afterIdx < tail.length &&
    tail[afterIdx].origLineIdx <= lastItem.origEndLine
  ) {
    afterIdx++;
  }

  const trailingLines = tail.slice(afterIdx).filter((l) => !l.inCodeFence);
  if (trailingLines.length > 3) {
    return { questions: [], displayMarkdown: rawText };
  }

  const leadingLines = tail
    .slice(Math.max(0, firstNonEmptyIdx - 3), firstNonEmptyIdx)
    .filter((l) => !l.inCodeFence);

  const immediateHeading = leadingLines[leadingLines.length - 1]?.trimmed || '';
  const contextText = [
    ...leadingLines.map((l) => l.trimmed),
    ...trailingLines.map((l) => l.trimmed),
  ].join(' ');

  // Plain bullet lists are very common in ordinary answers, so require an explicit '?' question
  // or an explicit pick prompt ("골라보세요", "선택해 주세요", "choose one", etc.)
  if (chosenGroup[0].kind === 'bullet' || chosenGroup[0].kind === 'plain-choice') {
    const hasQuestionMark =
      leadingLines.some((l) => endsWithQuestionMark(l.trimmed)) ||
      trailingLines.some((l) => endsWithQuestionMark(l.trimmed));
    const hasExplicitPick = EXPLICIT_PICK_PROMPT_RE.test(contextText);
    if (!hasQuestionMark && !hasExplicitPick) {
      const yn = tryExtractYesNoQuestion(nonEmpty, turnId);
      return { questions: yn, displayMarkdown: rawText };
    }
  } else if (!CHOICE_CUE_RE.test(contextText)) {
    const yn = tryExtractYesNoQuestion(nonEmpty, turnId);
    return { questions: yn, displayMarkdown: rawText };
  }

  if (
    NON_CHOICE_HEADING_RE.test(immediateHeading) &&
    !trailingLines.some((l) => endsWithQuestionMark(l.trimmed) || EXPLICIT_PICK_PROMPT_RE.test(l.trimmed))
  ) {
    const yn = tryExtractYesNoQuestion(nonEmpty, turnId);
    return { questions: yn, displayMarkdown: rawText };
  }

  const { text: cleanQuestion, promotedOrigLineIdx } = selectBestQuestionHeader(
    leadingLines,
    trailingLines
  );
  const multiSelect = MULTI_SELECT_CUE_RE.test(contextText);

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

  if (options.some((o) => !o.label)) {
    return { questions: [], displayMarkdown: rawText };
  }

  // Build deduplicated displayMarkdown by removing the option list lines (and the promoted
  // question header line + any purely redundant "마음에 드는 선택지를 골라보세요!" footer line)
  // so options are shown ONLY inside the interactive card, never repeated twice!
  const removedOrigLines = new Set<number>();
  const blockStartOrig = chosenGroup[0].origStartLine;
  const blockEndOrig = lastItem.origEndLine;
  for (let ln = blockStartOrig; ln <= blockEndOrig; ln++) {
    removedOrigLines.add(ln);
  }
  if (promotedOrigLineIdx !== null) {
    removedOrigLines.add(promotedOrigLineIdx);
  }
  for (const tr of trailingLines) {
    if (REDUNDANT_CLOSING_PROMPT_RE.test(tr.trimmed)) {
      removedOrigLines.add(tr.origLineIdx);
    }
  }

  const rawSplit = rawText.split(/\r?\n/);
  const keptLines = rawSplit.filter((_, idx) => !removedOrigLines.has(idx));
  const displayMarkdown = keptLines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return {
    questions: [
      {
        id: `${turnId}_q_1`,
        question: cleanQuestion,
        ...(multiSelect ? { multiSelect: true } : {}),
        options,
      },
    ],
    displayMarkdown,
  };
}

export function extractMarkdownOptionQuestions(
  assistantResponse: string,
  turnId = 'turn'
): AgentOptionQuestion[] {
  return extractMarkdownOptionDisplay(assistantResponse, turnId).questions;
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

export function resolveTurnOptionDisplay(
  turn: Pick<Turn, 'id' | 'assistantResponse' | 'optionQuestions'>
): ExtractedTurnOptionDisplay {
  const rawText = String(turn.assistantResponse || '');
  if (Array.isArray(turn.optionQuestions) && turn.optionQuestions.length > 0) {
    const valid = turn.optionQuestions.filter(
      (q) => q && Array.isArray(q.options) && q.options.length > 0
    );
    if (valid.length > 0) {
      // If the agent ALSO echoed the same list in prose, strip any echoed Markdown option block too!
      const mdParsed = extractMarkdownOptionDisplay(rawText, turn.id);
      const onlyEchoedQuestion =
        valid.length === 1 && rawText.trim() === valid[0].question.trim();
      return {
        questions: valid,
        displayMarkdown: onlyEchoedQuestion
          ? ''
          : mdParsed.questions.length > 0
          ? mdParsed.displayMarkdown
          : rawText,
      };
    }
  }
  if (!rawText.trim()) {
    return { questions: [], displayMarkdown: rawText };
  }
  return extractMarkdownOptionDisplay(rawText, turn.id);
}

export function resolveTurnOptionQuestions(
  turn: Pick<Turn, 'id' | 'assistantResponse' | 'optionQuestions'>
): AgentOptionQuestion[] {
  return resolveTurnOptionDisplay(turn).questions;
}
