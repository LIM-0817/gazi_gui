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
    label: 'OpenAI / Compatible',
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
    label: 'Demo Simulator',
    models: ['context-isolation-simulator'],
  },
};

export function isLocalOpenAIEndpoint(settings: ProviderSettings): boolean {
  const baseUrl = settings.openaiBaseUrl.trim();
  return Boolean(baseUrl) && !baseUrl.includes('api.openai.com') && !settings.openaiApiKey.trim();
}

export function isProviderConfigured(provider: LLMProvider, settings: ProviderSettings): boolean {
  if (provider === 'demo') return true;
  if (provider === 'openai') {
    const hasKey = Boolean(settings.openaiApiKey.trim());
    const baseUrl = settings.openaiBaseUrl.trim();
    const isCustomEndpoint = Boolean(baseUrl) && !baseUrl.includes('api.openai.com');
    return hasKey || isCustomEndpoint;
  }
  if (provider === 'anthropic') {
    return Boolean(settings.anthropicApiKey.trim());
  }
  if (provider === 'gemini') {
    return Boolean(settings.geminiApiKey.trim());
  }
  return false;
}

export function getProviderCredentialFingerprint(
  provider: LLMProvider,
  settings: ProviderSettings
): string {
  if (provider === 'openai') {
    return `${settings.openaiBaseUrl.trim()}|${settings.openaiApiKey.trim()}`;
  }
  if (provider === 'anthropic') {
    return settings.anthropicApiKey.trim();
  }
  if (provider === 'gemini') {
    return settings.geminiApiKey.trim();
  }
  return 'demo';
}

export async function fetchProviderModels(
  provider: LLMProvider,
  settings: ProviderSettings
): Promise<string[]> {
  if (provider === 'demo') {
    return PROVIDER_MODELS.demo.models;
  }
  if (!isProviderConfigured(provider, settings)) {
    return [];
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);

  try {
    if (provider === 'openai') {
      const apiKey = settings.openaiApiKey.trim();
      const baseUrl = (settings.openaiBaseUrl.trim() || 'https://api.openai.com/v1').replace(/\/+$/, '');
      const isOfficialOpenAI = baseUrl.includes('api.openai.com');
      const headers: Record<string, string> = {};
      if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

      const res = await fetch(`${baseUrl}/models`, { headers, signal: ctrl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { data?: Array<{ id?: string; created?: number }> };
      const rawList = Array.isArray(json.data) ? json.data : [];

      const blockedTokens = [
        'realtime',
        'audio',
        'transcribe',
        'tts',
        'whisper',
        'embedding',
        'dall-e',
        'moderation',
        'image',
        'sora',
        'babbage',
        'davinci',
        'search-preview',
      ];

      const filtered = rawList
        .filter((item): item is { id: string; created?: number } => typeof item?.id === 'string' && item.id.length > 0)
        .filter((item) => {
          if (!isOfficialOpenAI) return true;
          const id = item.id.toLowerCase();
          const isChatFamily =
            id.startsWith('gpt-') ||
            id.startsWith('o1') ||
            id.startsWith('o3') ||
            id.startsWith('o4') ||
            id.startsWith('chatgpt-');
          if (!isChatFamily) return false;
          return !blockedTokens.some((tok) => id.includes(tok));
        })
        .sort((a, b) => (b.created ?? 0) - (a.created ?? 0) || a.id.localeCompare(b.id))
        .map((item) => item.id);

      const deduped = Array.from(new Set(filtered));
      if (!isOfficialOpenAI) {
        return deduped.slice(0, 40);
      }
      return deduped.length > 0 ? deduped.slice(0, 40) : PROVIDER_MODELS.openai.models;
    }

    if (provider === 'anthropic') {
      const apiKey = settings.anthropicApiKey.trim();
      const res = await fetch('https://api.anthropic.com/v1/models', {
        headers: {
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { data?: Array<{ id?: string }> };
      const ids = (Array.isArray(json.data) ? json.data : [])
        .map((item) => item?.id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0);
      const deduped = Array.from(new Set(ids));
      return deduped.length > 0 ? deduped.slice(0, 30) : PROVIDER_MODELS.anthropic.models;
    }

    if (provider === 'gemini') {
      const apiKey = settings.geminiApiKey.trim();
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
        { signal: ctrl.signal }
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as {
        models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
      };
      const blockedTokens = ['embedding', 'aqa', 'imagen', 'veo', 'tts', 'audio', 'robotics'];
      const ids = (Array.isArray(json.models) ? json.models : [])
        .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
        .map((m) => (m.name ?? '').replace(/^models\//, ''))
        .filter((id) => {
          if (!id.startsWith('gemini-')) return false;
          const lower = id.toLowerCase();
          return !blockedTokens.some((tok) => lower.includes(tok));
        })
        .sort((a, b) => b.localeCompare(a));

      const deduped = Array.from(new Set(ids));
      return deduped.length > 0 ? deduped.slice(0, 30) : PROVIDER_MODELS.gemini.models;
    }

    return [];
  } catch (err) {
    if (provider === 'openai' && isLocalOpenAIEndpoint(settings)) {
      return [];
    }
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('HTTP 401') || msg.includes('HTTP 403')) {
      return [];
    }
    return PROVIDER_MODELS[provider].models;
  } finally {
    clearTimeout(timer);
  }
}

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
      messages: [{ role: 'user', content: 'Connection test. Reply with "OK" only.' }],
      settings,
      signal: ctrl.signal,
      onDelta: (d) => {
        reply += d;
      },
    });
    return reply.trim() || 'OK';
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
    throw new Error('OpenAI API key is missing. Open Settings to add your API key.');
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
    throw new Error(`OpenAI API error (${res.status}): ${errText.slice(0, 300)}`);
  }

  let completed = false;
  await consumeSSEStream(res, signal, (dataStr) => {
    if (dataStr === '[DONE]') { completed = true; return; }
    const parsed = JSON.parse(dataStr);
    if (parsed.error) throw new Error(parsed.error.message || 'Generation failed');
    const reason = parsed.choices?.[0]?.finish_reason;
    if (reason && reason !== 'stop') throw new Error('Response ended incomplete.');
    if (reason === 'stop') completed = true;
    const delta = parsed?.choices?.[0]?.delta?.content;
    if (typeof delta === 'string' && delta.length > 0) {
      onDelta(delta);
    }
  });
  if (!completed) throw new Error('Stream closed before completion.');
}

async function streamAnthropic(opts: StreamOptions): Promise<void> {
  const { settings, modelId, messages, signal, onDelta } = opts;
  const apiKey = settings.anthropicApiKey.trim();
  if (!apiKey) {
    throw new Error('Anthropic API key is missing. Open Settings to add your API key.');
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
    throw new Error(`Anthropic API error (${res.status}): ${errText.slice(0, 300)}`);
  }

  let completed = false;
  await consumeSSEStream(res, signal, (dataStr) => {
    const parsed = JSON.parse(dataStr);
    if (parsed.error) throw new Error(parsed.error.message || 'Generation failed');
    if (parsed.type === 'message_stop') completed = true;
    if (parsed.type === 'message_delta' && parsed.delta?.stop_reason &&
        !['end_turn', 'stop_sequence'].includes(parsed.delta.stop_reason)) {
      throw new Error('Response ended incomplete.');
    }
    if (parsed?.type === 'content_block_delta' && parsed?.delta?.type === 'text_delta') {
      const text = parsed.delta.text;
      if (typeof text === 'string' && text.length > 0) {
        onDelta(text);
      }
    }
  });
  if (!completed) throw new Error('Stream closed before completion.');
}

async function streamGemini(opts: StreamOptions): Promise<void> {
  const { settings, modelId, messages, signal, onDelta } = opts;
  const apiKey = settings.geminiApiKey.trim();
  if (!apiKey) {
    throw new Error('Gemini API key is missing. Open Settings to add your API key.');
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
    throw new Error(`Gemini API error (${res.status}): ${errText.slice(0, 300)}`);
  }

  let completed = false;
  await consumeSSEStream(res, signal, (dataStr) => {
    const parsed = JSON.parse(dataStr);
    if (parsed.error) throw new Error(parsed.error.message || 'Generation failed');
    const reason = parsed.candidates?.[0]?.finishReason;
    if (reason && reason !== 'STOP') throw new Error('Response ended incomplete.');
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
  if (!completed) throw new Error('Stream closed before completion.');
}

async function consumeSSEStream(
  res: Response,
  signal: AbortSignal,
  onDataJson: (dataStr: string) => void
): Promise<void> {
  if (!res.body) {
    throw new Error('Unable to read response stream.');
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
    `### Demo Response for "${latestPrompt.slice(0, 48).trimEnd()}"\n\n`,
    'Branch context verification summary:\n',
    `- **Included prior turns:** **${priorUserPrompts.length}** ${
      priorUserPrompts.length === 0 ? '(Clean isolated context)' : ''
    }\n`,
    ...(priorUserPrompts.length > 0 ? priorUserPrompts.map((p) => `  - ${p}\n`) : []),
    contextMeta && contextMeta.blockedSiblingOrLaterCount > 0
      ? `- **Isolated post-fork turns:** **${contextMeta.blockedSiblingOrLaterCount}** sibling or later parent turn(s) excluded from this branch.\n\n`
      : '\n',
    `---\n\n`,
    `Select text or **right-click (\`Branch from here\`)** on any response to fork a clean branch without polluting the parent context.\n\n`,
    `*(Open **Settings** in the bottom-left sidebar to connect your OpenAI, Claude, or Gemini API key.)*`,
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
  if (!validTurns.length) throw new Error('No eligible turns to merge.');

  if (settings.activeProvider === 'demo') {
    const bulletPoints = validTurns.map((t, idx) => {
      const cleanAns = t.assistantResponse
        .replace(/[#>*`]/g, '')
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 8 && !line.startsWith('---') && !line.startsWith('('))[0];
      return `- **Key takeaway ${idx + 1}** (*${t.userPrompt.slice(0, 36).trimEnd()}*): ${
        cleanAns ? cleanAns.slice(0, 110) : 'Reviewed in child branch'
      }`;
    });

    const summaryText = [
      `**Branch Conclusion Summary:**\n`,
      ...(bulletPoints.length > 0
        ? bulletPoints.map((b) => `${b}\n`)
        : [`- Core takeaway summarized from child branch.\n`]),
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

function sanitizeGeneratedTitle(raw: string): string {
  // Strip <think>...</think> blocks emitted by reasoning models (e.g., Qwen3, DeepSeek-R1)
  let text = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  // If an unclosed <think> tag remains, discard it
  if (text.toLowerCase().includes('<think>')) {
    text = text.replace(/<think>[\s\S]*/gi, '').trim();
  }
  // Take first non-empty line
  const firstLine =
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? '';

  const cleaned = firstLine
    .replace(/^(title|제목)\s*[:：-]\s*/i, '')
    .replace(/^["'`“”‘’*#\-•\s]+/, '')
    .replace(/["'`“”‘’*.?!:;]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return '';
  return cleaned.length > 40 ? cleaned.slice(0, 40).trimEnd() : cleaned;
}

/**
 * Generates a concise sidebar title summarizing the user's first prompt (and optional reply snippet).
 */
export async function generateChatTitle(opts: {
  userPrompt: string;
  assistantSnippet?: string;
  settings: ProviderSettings;
  provider: LLMProvider;
  modelId: string;
}): Promise<string | null> {
  const { userPrompt, assistantSnippet, settings, provider, modelId } = opts;
  if (provider === 'demo' || !isProviderConfigured(provider, settings)) {
    return null;
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  let rawOutput = '';

  const isQwen3 = modelId.toLowerCase().includes('qwen3');
  const snippet = assistantSnippet
    ? assistantSnippet
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 240)
    : '';

  const userContent = [
    `User question: ${userPrompt.slice(0, 500)}`,
    snippet ? `Assistant summary: ${snippet}` : '',
    isQwen3 ? '/no_think' : '',
  ]
    .filter(Boolean)
    .join('\n');

  try {
    await streamLLMResponse({
      provider,
      modelId,
      settings,
      signal: ctrl.signal,
      messages: [
        {
          role: 'system',
          content:
            'Create a short, concise chat title (2 to 5 words, max 30 characters) that summarizes the topic of the conversation. Do NOT copy the question verbatim. Match the language of the user question (Korean if Korean, English if English). Output ONLY the plain title with no quotes, no markdown, and no trailing punctuation.',
        },
        {
          role: 'user',
          content: userContent,
        },
      ],
      onDelta: (delta) => {
        rawOutput += delta;
      },
    });
    const title = sanitizeGeneratedTitle(rawOutput);
    return title || null;
  } catch {
    const partial = sanitizeGeneratedTitle(rawOutput);
    return partial || null;
  } finally {
    clearTimeout(timer);
  }
}
