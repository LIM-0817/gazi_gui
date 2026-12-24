import { eligible } from '../store/context';
import type { LLMProvider, ProviderSettings, Turn } from '../types';

export interface ChatMessagePayload {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface StreamOptions {
  provider: LLMProvider;
  modelId: string;
  messages: ChatMessagePayload[];
  settings: ProviderSettings;
  contextMeta?: {
    includedCount: number;
    blockedSiblingOrLaterCount: number;
  };
  signal: AbortSignal;
  onDelta: (deltaText: string) => void;
}

export const PROVIDER_MODELS: Record<LLMProvider, { label: string; models: string[] }> = {
  openai: {
    label: 'OpenAI (또는 호환 API)',
    models: ['gpt-4.1-mini', 'gpt-4.1', 'gpt-4o', 'gpt-4o-mini', 'o3-mini'],
  },
  anthropic: {
    label: 'Anthropic Claude',
    models: ['claude-sonnet-4-20250514', 'claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest'],
  },
  gemini: {
    label: 'Google Gemini',
    models: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'],
  },
  demo: {
    label: '데모 시뮬레이터 (API 키 없이 컨텍스트 격리 테스트)',
    models: ['context-isolation-simulator'],
  },
};

export async function testLLMConnection(settings: ProviderSettings): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  let reply = '';
  const modelId =
    settings.activeProvider === 'openai'
      ? settings.openaiModel
      : settings.activeProvider === 'anthropic'
      ? settings.anthropicModel
      : settings.activeProvider === 'gemini'
      ? settings.geminiModel
      : 'context-isolation-simulator';

  try {
    await streamLLMResponse({
      provider: settings.activeProvider,
      modelId,
      messages: [{ role: 'user', content: '연결 확인용 테스트입니다. "연결 성공" 네 글자만 답해주세요.' }],
      settings,
      signal: ctrl.signal,
      onDelta: (d) => {
        reply += d;
      },
    });
    return reply.trim() || '응답 수신 완료';
  } finally {
    clearTimeout(timer);
  }
}

export async function streamLLMResponse(opts: StreamOptions): Promise<void> {
  const { provider } = opts;
  if (provider === 'openai') {
    return streamOpenAI(opts);
  }
  if (provider === 'anthropic') {
    return streamAnthropic(opts);
  }
  if (provider === 'gemini') {
    return streamGemini(opts);
  }
  return streamDemoSimulator(opts);
}

async function streamOpenAI(opts: StreamOptions): Promise<void> {
  const { settings, modelId, messages, signal, onDelta } = opts;
  const apiKey = settings.openaiApiKey.trim();
  const baseUrl = (settings.openaiBaseUrl.trim() || 'https://api.openai.com/v1').replace(/\/+$/, '');

  if (!apiKey && baseUrl.includes('api.openai.com')) {
    throw new Error('OpenAI API Key가 설정되지 않았습니다. 우측 상단 [API 설정]에서 키를 입력해주세요.');
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`;
  }

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: modelId || settings.openaiModel || 'gpt-4o-mini',
      messages,
      stream: true,
    }),
    signal,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`OpenAI API 오류 (${res.status}): ${errText.slice(0, 300)}`);
  }

  let completed = false;
  await consumeSSEStream(res, signal, (dataStr) => {
    if (dataStr === '[DONE]') { completed = true; return; }
    const parsed = JSON.parse(dataStr);
    if (parsed.error) throw new Error(parsed.error.message || '응답 생성 실패');
    const reason = parsed.choices?.[0]?.finish_reason;
    if (reason && reason !== 'stop') throw new Error('응답이 중간에 종료되었습니다.');
    if (reason === 'stop') completed = true;
    const delta = parsed?.choices?.[0]?.delta?.content;
    if (typeof delta === 'string' && delta.length > 0) {
      onDelta(delta);
    }
  });
  if (!completed) throw new Error('응답이 완료되기 전에 연결이 끊어졌습니다.');
}

async function streamAnthropic(opts: StreamOptions): Promise<void> {
  const { settings, modelId, messages, signal, onDelta } = opts;
  const apiKey = settings.anthropicApiKey.trim();
  if (!apiKey) {
    throw new Error('Anthropic API Key가 설정되지 않았습니다. 우측 상단 [API 설정]에서 키를 입력해주세요.');
  }

  const systemMessages = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const chatMessages = messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: m.content,
    }));

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model: modelId || settings.anthropicModel || 'claude-sonnet-4-20250514',
      max_tokens: 4096,
      ...(systemMessages ? { system: systemMessages } : {}),
      messages: chatMessages,
      stream: true,
    }),
    signal,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Anthropic API 오류 (${res.status}): ${errText.slice(0, 300)}`);
  }

  let completed = false;
  await consumeSSEStream(res, signal, (dataStr) => {
    const parsed = JSON.parse(dataStr);
    if (parsed.error) throw new Error(parsed.error.message || '응답 생성 실패');
    if (parsed.type === 'message_stop') completed = true;
    if (parsed.type === 'message_delta' && parsed.delta?.stop_reason &&
        !['end_turn', 'stop_sequence'].includes(parsed.delta.stop_reason)) {
      throw new Error('응답이 중간에 종료되었습니다.');
    }
    if (parsed?.type === 'content_block_delta' && parsed?.delta?.type === 'text_delta') {
      const text = parsed.delta.text;
      if (typeof text === 'string' && text.length > 0) {
        onDelta(text);
      }
    }
  });
  if (!completed) throw new Error('응답이 완료되기 전에 연결이 끊어졌습니다.');
}

async function streamGemini(opts: StreamOptions): Promise<void> {
  const { settings, modelId, messages, signal, onDelta } = opts;
  const apiKey = settings.geminiApiKey.trim();
  if (!apiKey) {
    throw new Error('Gemini API Key가 설정되지 않았습니다. 우측 상단 [API 설정]에서 키를 입력해주세요.');
  }

  const activeModel = modelId || settings.geminiModel || 'gemini-2.5-flash';
  const systemText = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const contents = messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(activeModel)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...(systemText ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
      contents,
    }),
    signal,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini API 오류 (${res.status}): ${errText.slice(0, 300)}`);
  }

  let completed = false;
  await consumeSSEStream(res, signal, (dataStr) => {
    const parsed = JSON.parse(dataStr);
    if (parsed.error) throw new Error(parsed.error.message || '응답 생성 실패');
    const reason = parsed.candidates?.[0]?.finishReason;
    if (reason && reason !== 'STOP') throw new Error('응답이 중간에 종료되었습니다.');
    if (reason === 'STOP') completed = true;
    const parts = parsed?.candidates?.[0]?.content?.parts;
    if (Array.isArray(parts)) {
      for (const part of parts) {
        if (typeof part?.text === 'string' && part.text.length > 0) {
          onDelta(part.text);
        }
      }
    }
  });
  if (!completed) throw new Error('응답이 완료되기 전에 연결이 끊어졌습니다.');
}

async function consumeSSEStream(
  res: Response,
  signal: AbortSignal,
  onDataJson: (dataStr: string) => void
): Promise<void> {
  if (!res.body) {
    throw new Error('응답 스트림을 읽을 수 없습니다.');
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  try {
    while (true) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith('data:')) continue;
        const dataStr = trimmed.slice(5).trim();
        if (!dataStr) continue;
        onDataJson(dataStr);
      }
    }
    const tail = buffer.trim();
    if (tail.startsWith('data:')) {
      const dataStr = tail.slice(5).trim();
      if (dataStr) {
        onDataJson(dataStr);
      }
    }
  } finally {
    reader.releaseLock();
  }
}

async function streamDemoSimulator(opts: StreamOptions): Promise<void> {
  const { messages, contextMeta, signal, onDelta } = opts;
  const userMessages = messages.filter((m) => m.role === 'user');
  const latestPrompt = userMessages[userMessages.length - 1]?.content ?? '';
  const priorUserPrompts = userMessages.slice(0, -1).map((m, i) => `${i + 1}. \`${m.content.replace(/\n/g, ' ').slice(0, 60)}\``);

  const responseLines = [
    `### "${latestPrompt.slice(0, 48)}${latestPrompt.length > 48 ? '...' : ''}" 에 대한 답변 (데모 스트리밍)\n\n`,
    '현재 브랜치의 컨텍스트 검증 결과입니다.\n',
    `- **전달된 이전 대화 맥락:** **${priorUserPrompts.length}개 턴** ${
      priorUserPrompts.length === 0 ? '(완전 독립된 Clean Context — 이전 대화 오염 0%)' : ''
    }\n`,
    ...(priorUserPrompts.length > 0 ? priorUserPrompts.map((p) => `  - ${p}\n`) : []),
    contextMeta && contextMeta.blockedSiblingOrLaterCount > 0
      ? `- **오염 차단된 분기 이후 대화:** 부모 스레드의 분기점 이후 대화 **${contextMeta.blockedSiblingOrLaterCount}개 턴**이 이 브랜치에서 완벽히 배제되었습니다.\n\n`
      : '\n',
    `---\n\n`,
    `답변이 출력되는 도중에도 텍스트를 드래그하거나 메시지 위에서 **우클릭(\`이 부분에서 분기\`)** 하면 메인 흐름을 섞지 않고 새 브랜치로 가지를 칠 수 있습니다.\n\n`,
    `*(우측 상단 설정 아이콘 **⚙** 에서 OpenAI / Claude / Gemini API Key를 입력하시면 즉시 실제 LLM 스트리밍으로 전환됩니다.)*`,
  ].join('');

  const chunks = responseLines.match(/.{1,12}/gs) ?? [responseLines];
  for (const chunk of chunks) {
    if (signal.aborted) return;
    onDelta(chunk);
    await new Promise((resolve) => setTimeout(resolve, 26));
  }
}

/**
 * 하위 브랜치의 대화 내용을 핵심 결론 2~3줄로 압축 요약(Squash Merge용)합니다.
 */
export async function summarizeBranchForMerge(opts: {
  branchTurns: Turn[];
  settings: ProviderSettings;
  modelId: string;
  signal: AbortSignal;
  onDelta: (deltaText: string) => void;
}): Promise<void> {
  const { branchTurns, settings, modelId, signal, onDelta } = opts;
  const validTurns = branchTurns.filter(eligible);
  if (!validTurns.length) throw new Error('병합 가능한 대화가 없습니다.');

  if (settings.activeProvider === 'demo') {
    const bulletPoints = validTurns.map((t, idx) => {
      const cleanAns = t.assistantResponse
        .replace(/[#>*`]/g, '')
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 8 && !line.startsWith('---') && !line.startsWith('('))[0];
      return `- **핵심 결론 ${idx + 1}** (*${t.userPrompt.slice(0, 36)}${t.userPrompt.length > 36 ? '…' : ''}*): ${
        cleanAns ? cleanAns.slice(0, 110) : '해당 하위 질문에 대한 검토 완료'
      }`;
    });

    const summaryText = [
      `**하위 브랜치 탐색 결론 요약:**\n`,
      ...(bulletPoints.length > 0
        ? bulletPoints.map((b) => `${b}\n`)
        : [`- 하위 브랜치 논의 핵심 요약 결론입니다.\n`]),
    ].join('');

    const chunks = summaryText.match(/.{1,14}/gs) ?? [summaryText];
    for (const c of chunks) {
      if (signal.aborted) return;
      onDelta(c);
      await new Promise((r) => setTimeout(r, 20));
    }
    return;
  }

  const transcript = validTurns
    .map(
      (t, idx) =>
        `[질문 ${idx + 1}] ${t.userPrompt}\n[답변 ${idx + 1}] ${t.assistantResponse}`
    )
    .join('\n\n');

  const messages: ChatMessagePayload[] = [
    {
      role: 'system',
      content:
        '당신은 하위 분기 대화에서 도출된 핵심 결론만 부모 대화 컨텍스트로 병합하기 위해 간결하게 압축하는 요약 엔진입니다. 불필요한 인사말이나 시행착오 과정은 모두 버리고, 향후 대화에서 참고해야 할 최종 핵심 결론과 결정 사항만 한국어 불릿 포인트 2~4줄로 명확하게 요약하세요.',
    },
    {
      role: 'user',
      content: [
        `\n--- 하위 브랜치 전체 대화 ---\n${transcript}`,
        `\n위 하위 대화에서 얻은 핵심 결론만 부모 브랜치에 병합할 수 있도록 2~4줄의 불릿 포인트로 요약해줘.`,
      ]
        .filter(Boolean)
        .join('\n'),
    },
  ];

  await streamLLMResponse({
    provider: settings.activeProvider,
    modelId,
    messages,
    settings,
    signal,
    onDelta,
  });
}
