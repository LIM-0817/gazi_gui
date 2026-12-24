import { contextFor, mergeInputs } from './context';
import { create } from 'zustand';
import { db } from '../db';
import type {
  ContextLineageReport,
  LLMProvider,
  ProviderSettings,
  ThreadNode,
  Turn,
  ViewMode,
  Workspace,
} from '../types';
import {
  streamLLMResponse,
  summarizeBranchForMerge,
  type ChatMessagePayload,
} from '../llm/streaming';
import { computeAutoLayout } from '../utils/layout';

// Compare the exact model inputs with IndexedDB before dispatch. Other tabs may
// have muted a source or appended a turn since this workspace was loaded.
async function persistedContext(report: ContextLineageReport, append?: Turn) {
  const {workspaceId, id} = report.targetThread;
  return db.transaction('rw', db.threads, db.turns, async () => {
    const [threads, turns] = await Promise.all([
      db.threads.where('workspaceId').equals(workspaceId).toArray(),
      db.turns.where('workspaceId').equals(workspaceId).toArray(),
    ]);
    const current = contextFor(workspaceId, threads, turns, id);
    if (!current || current.ownTurns.length !== report.ownTurns.length ||
        current.effectiveTurns.length !== report.effectiveTurns.length ||
        current.effectiveTurns.some(({turn}, i) => {
          const expected = report.effectiveTurns[i].turn;
          return turn.id !== expected.id || turn.userPrompt !== expected.userPrompt ||
            turn.assistantResponse !== expected.assistantResponse;
        })) return false;
    if (append?.kind === 'merge') {
      const source = contextFor(workspaceId, threads, turns, append.mergedFromThreadId ?? '');
      const inputs = mergeInputs(source);
      if (source?.targetThread.parentThreadId !== id || inputs.length !== append.sourceTurnIds?.length ||
          inputs.some((t, i) => t.id !== append.sourceTurnIds?.[i])) return false;
    }
    if (append) await db.turns.add(append);
    return true;
  });
}

function contextChanged() {
  window.alert('다른 작업으로 대화 맥락이 바뀌었습니다. 새로고침 후 다시 시도해 주세요.');
}

const SETTINGS_STORAGE_KEY = 'branch_gui_provider_settings_v1';

const envOpenAI = (import.meta.env.VITE_OPENAI_API_KEY as string | undefined)?.trim() ?? '';
const envAnthropic = (import.meta.env.VITE_ANTHROPIC_API_KEY as string | undefined)?.trim() ?? '';
const envGemini = (import.meta.env.VITE_GEMINI_API_KEY as string | undefined)?.trim() ?? '';

const DEFAULT_SETTINGS: ProviderSettings = {
  activeProvider: envOpenAI
    ? 'openai'
    : envAnthropic
    ? 'anthropic'
    : envGemini
    ? 'gemini'
    : 'demo',
  openaiApiKey: envOpenAI,
  openaiBaseUrl:
    (import.meta.env.VITE_OPENAI_BASE_URL as string | undefined)?.trim() ||
    'https://api.openai.com/v1',
  openaiModel: 'gpt-4.1-mini',
  anthropicApiKey: envAnthropic,
  anthropicModel: 'claude-sonnet-4-20250514',
  geminiApiKey: envGemini,
  geminiModel: 'gemini-2.5-flash',
  systemPrompt:
    '당신은 명확하고 구조적인 답변을 제공하는 AI 어시스턴트입니다. 주어진 브랜치 컨텍스트에만 집중하여 정확하게 답변하세요.',
};

function loadSettings(): ProviderSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function saveSettingsToStorage(settings: ProviderSettings) {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage quota errors
  }
}

function uid(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

const ACCENTS: Array<ThreadNode['colorAccent']> = ['emerald', 'indigo', 'amber', 'cyan', 'rose'];

const activeAbortControllers = new Map<string, AbortController>();
let initPromise: Promise<void> | null = null;

export interface WorkspaceSummaryMeta {
  branchCount: number;
  turnCount: number;
}

interface AppState {
  initialized: boolean;
  workspaces: Workspace[];
  workspaceMeta: Record<string, WorkspaceSummaryMeta>;
  activeWorkspaceId: string | null;
  threads: ThreadNode[];
  turns: Turn[];

  viewMode: ViewMode;
  activeThreadId: string | null;
  focusedTurnId: string | null;
  splitThreadId: string | null;
  hoveredThreadId: string | null;

  // Squash Merge Modal target child thread ID
  mergeModalThreadId: string | null;

  settings: ProviderSettings;
  isSettingsOpen: boolean;
  isContextInspectorOpen: boolean;
  inspectSplit: boolean;
  isRootSidebarOpen: boolean;
  isGitGraphOpen: boolean;

  init: () => Promise<void>;
  refreshWorkspaceMeta: () => Promise<void>;
  createWorkspace: (title?: string, initialPrompt?: string) => Promise<string>;
  selectWorkspace: (workspaceId: string) => Promise<void>;
  renameWorkspace: (workspaceId: string, title: string) => Promise<void>;
  deleteWorkspace: (workspaceId: string) => Promise<void>;

  setViewMode: (mode: ViewMode) => void;
  enterThreadFocus: (threadId: string) => void;
  setActiveThreadId: (threadId: string | null, turnId?: string | null) => void;
  setSplitThreadId: (threadId: string | null) => void;
  setHoveredThreadId: (threadId: string | null) => void;
  setMergeModalThreadId: (threadId: string | null) => void;

  setSettingsOpen: (open: boolean) => void;
  setContextInspectorOpen: (open: boolean, split?: boolean) => void;
  toggleRootSidebar: (open?: boolean) => void;
  toggleGitGraph: (open?: boolean) => void;
  updateSettings: (patch: Partial<ProviderSettings>) => void;

  branchFromTurnAndAsk: (opts: {
    parentThreadId: string;
    forkFromTurnId: string;
    forkSnapshot?: string;
    anchorSnippet?: string;
    prompt: string;
    openMode?: 'split' | 'focus' | 'stay';
  }) => Promise<string>;
  sendPromptInThread: (threadId: string, prompt: string) => Promise<void>;
  generateMergeSummaryDraft: (
    childThreadId: string,
    signal: AbortSignal,
    onDelta: (delta: string) => void
  ) => Promise<void>;
  commitSquashMerge: (opts: {
    childThreadId: string;
    summaryText: string;
    draftSources: string[];
    navigateToParent?: boolean;
  }) => Promise<void>;

  stopStreamingTurn: (turnId: string) => void;
  toggleTurnContextMute: (turnId: string) => Promise<void>;
  toggleThreadCollapsed: (threadId: string, collapsed?: boolean) => Promise<void>;
  setAllBranchesCollapsed: (opts: { onlyMerged?: boolean; collapsed: boolean }) => Promise<void>;
  renameThread: (threadId: string, title: string) => Promise<void>;
  deleteThreadSubtree: (threadId: string) => Promise<void>;
  updateThreadPosition: (threadId: string, position: { x: number; y: number }, manual?: boolean) => Promise<void>;
  autoLayoutThreads: (direction?: 'LR' | 'TB') => Promise<void>;

  buildContextReport: (threadId: string) => ContextLineageReport | null;
  getActiveModelId: (provider?: LLMProvider) => string;
}

export const useAppStore = create<AppState>((set, get) => ({
  initialized: false,
  workspaces: [],
  workspaceMeta: {},
  activeWorkspaceId: null,
  threads: [],
  turns: [],

  viewMode: 'canvas',
  activeThreadId: null,
  focusedTurnId: null,
  splitThreadId: null,
  hoveredThreadId: null,
  mergeModalThreadId: null,

  settings: loadSettings(),
  isSettingsOpen: false,
  isContextInspectorOpen: false,
  inspectSplit: false,
  isRootSidebarOpen: true,
  isGitGraphOpen: true,

  getActiveModelId: (providerOverride) => {
    const s = get().settings;
    const p = providerOverride ?? s.activeProvider;
    if (p === 'openai') return s.openaiModel || 'gpt-4.1-mini';
    if (p === 'anthropic') return s.anthropicModel || 'claude-sonnet-4-20250514';
    if (p === 'gemini') return s.geminiModel || 'gemini-2.5-flash';
    return 'context-isolation-simulator';
  },

  refreshWorkspaceMeta: async () => {
    const [allThreads, allTurns] = await Promise.all([db.threads.toArray(), db.turns.toArray()]);
    const meta: Record<string, WorkspaceSummaryMeta> = {};
    for (const t of allThreads) {
      if (!meta[t.workspaceId]) meta[t.workspaceId] = { branchCount: 0, turnCount: 0 };
      meta[t.workspaceId].branchCount += 1;
    }
    for (const turn of allTurns) {
      if (!meta[turn.workspaceId]) meta[turn.workspaceId] = { branchCount: 0, turnCount: 0 };
      meta[turn.workspaceId].turnCount += 1;
    }
    set({ workspaceMeta: meta });
  },

  init: async () => {
    if (get().initialized) return;
    if (initPromise) return initPromise;
    initPromise = (async () => {
      let workspaces = await db.workspaces.orderBy('updatedAt').reverse().toArray();

    if (workspaces.length === 0) {
      await seedStarterWorkspaces();
    } else {
      // 마이그레이션: 기존 워크스페이스 안에 여러 독립 Root 스레드가 있었다면 각각 별도 좌측 Root 대화 항목으로 분리
      await migrateMultiRootWorkspaces();
    }

    workspaces = await db.workspaces.orderBy('updatedAt').reverse().toArray();
    await get().refreshWorkspaceMeta();

    const firstId = workspaces[0]?.id ?? null;
    if (firstId) {
      const [threads, turns] = await Promise.all([
        db.threads.where('workspaceId').equals(firstId).sortBy('createdAt'),
        db.turns.where('workspaceId').equals(firstId).sortBy('createdAt'),
      ]);
      const layoutMap = computeAutoLayout(threads, 'TB', true);
      const laidOutThreads = threads.map((t) =>
        !t.hasManualPosition && layoutMap.has(t.id) ? { ...t, position: layoutMap.get(t.id)! } : t
      );
      const rootThread = laidOutThreads.find((t) => t.parentThreadId === null) ?? laidOutThreads[0] ?? null;
      set({
        initialized: true,
        workspaces,
        activeWorkspaceId: firstId,
        threads: laidOutThreads,
        turns,
        activeThreadId: rootThread?.id ?? null,
        viewMode: 'canvas',
      });
      } else {
        set({ initialized: true, workspaces: [] });
      }
    })();
    return initPromise;
  },

  createWorkspace: async (title, initialPrompt) => {
    const now = Date.now();
    const trimmedPrompt = initialPrompt?.trim() ?? '';
    const finalTitle =
      title?.trim() ||
      (trimmedPrompt ? summarizeTitle(trimmedPrompt) : `새 대화 ${get().workspaces.length + 1}`);

    const ws: Workspace = {
      id: uid('ws'),
      title: finalTitle,
      createdAt: now,
      updatedAt: now,
    };

    const rootThread: ThreadNode = {
      id: uid('th'),
      workspaceId: ws.id,
      title: finalTitle,
      parentThreadId: null,
      forkFromTurnId: null,
      colorAccent: 'emerald',
      position: { x: 310, y: 56 },
      hasManualPosition: false,
      createdAt: now,
      updatedAt: now,
    };

    await db.transaction('rw', db.workspaces, db.threads, async () => {
      await db.workspaces.add(ws);
      await db.threads.add(rootThread);
    });

    set((state) => ({
      workspaces: [ws, ...state.workspaces],
      activeWorkspaceId: ws.id,
      mergeModalThreadId: null,
      threads: [rootThread],
      turns: [],
      activeThreadId: rootThread.id,
      focusedTurnId: null,
      splitThreadId: null,
      // 새 빈 대화를 만들었을 때는 바로 첫 질문을 입력할 수 있게 포커스/캔버스 지원 (질문이 있으면 포커스로, 없으면 캔버스에 루트 노드 표시)
      viewMode: trimmedPrompt ? 'focus' : 'canvas',
    }));

    await get().refreshWorkspaceMeta();

    if (trimmedPrompt) {
      await get().sendPromptInThread(rootThread.id, trimmedPrompt);
    }

    return ws.id;
  },

  selectWorkspace: async (workspaceId) => {
    let [threads, turns] = await Promise.all([
      db.threads.where('workspaceId').equals(workspaceId).sortBy('createdAt'),
      db.turns.where('workspaceId').equals(workspaceId).sortBy('createdAt'),
    ]);

    // 만약 스레드가 하나도 없는 빈 워크스페이스라면 기본 Root 스레드 1개 보장
    if (threads.length === 0) {
      const ws = get().workspaces.find((w) => w.id === workspaceId);
      const now = Date.now();
      const rootThread: ThreadNode = {
        id: uid('th'),
        workspaceId,
        title: ws?.title ?? '메인 스레드',
        parentThreadId: null,
        forkFromTurnId: null,
        colorAccent: 'emerald',
        position: { x: 100, y: 140 },
        createdAt: now,
        updatedAt: now,
      };
      await db.threads.add(rootThread);
      threads = [rootThread];
    }

    const layoutMap = computeAutoLayout(threads, 'TB', true);
    threads = threads.map((t) =>
      !t.hasManualPosition && layoutMap.has(t.id) ? { ...t, position: layoutMap.get(t.id)! } : t
    );

    const rootThread = threads.find((t) => t.parentThreadId === null) ?? threads[0] ?? null;

    // 좌측 리스트에서 Root를 클릭하면 2D 캔버스 맵이 기본으로 열림!
    set({
      activeWorkspaceId: workspaceId,
      mergeModalThreadId: null,
      threads,
      turns,
      activeThreadId: rootThread?.id ?? null,
      focusedTurnId: null,
      splitThreadId: null,
      viewMode: 'canvas',
    });
  },

  renameWorkspace: async (workspaceId, title) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    const now = Date.now();
    await db.workspaces.update(workspaceId, { title: trimmed, updatedAt: now });
    set((state) => ({
      workspaces: state.workspaces.map((w) =>
        w.id === workspaceId ? { ...w, title: trimmed, updatedAt: now } : w
      ),
    }));
  },

  deleteWorkspace: async (workspaceId) => {
    await db.transaction('rw', db.workspaces, db.threads, db.turns, async () => {
      await db.turns.where('workspaceId').equals(workspaceId).delete();
      await db.threads.where('workspaceId').equals(workspaceId).delete();
      await db.workspaces.delete(workspaceId);
    });
    const remaining = get().workspaces.filter((w) => w.id !== workspaceId);
    set({ workspaces: remaining });
    await get().refreshWorkspaceMeta();
    if (remaining.length > 0) {
      await get().selectWorkspace(remaining[0].id);
    } else {
      await get().createWorkspace('새 대화');
    }
  },

  setViewMode: (mode) => set({ viewMode: mode }),

  enterThreadFocus: (threadId) =>
    set({
      activeThreadId: threadId,
      focusedTurnId: null,
      splitThreadId: null,
      viewMode: 'focus',
    }),

  setActiveThreadId: (threadId, turnId = null) =>
    set({ activeThreadId: threadId, focusedTurnId: turnId }),
  setSplitThreadId: (threadId) => set({ splitThreadId: threadId }),
  setHoveredThreadId: (threadId) => set({ hoveredThreadId: threadId }),
  setMergeModalThreadId: (threadId) => set({ mergeModalThreadId: threadId }),

  setSettingsOpen: (open) => set({ isSettingsOpen: open }),
  setContextInspectorOpen: (open, split = false) => set({ isContextInspectorOpen: open, inspectSplit: split }),
  toggleRootSidebar: (open) =>
    set((s) => ({ isRootSidebarOpen: open ?? !s.isRootSidebarOpen })),
  toggleGitGraph: (open) =>
    set((s) => ({ isGitGraphOpen: open ?? !s.isGitGraphOpen })),

  updateSettings: (patch) => {
    const current = get().settings;
    const next: ProviderSettings = { ...current, ...patch };

    if (current.activeProvider === 'demo' && !patch.activeProvider) {
      if (patch.openaiApiKey?.trim()) next.activeProvider = 'openai';
      else if (patch.anthropicApiKey?.trim()) next.activeProvider = 'anthropic';
      else if (patch.geminiApiKey?.trim()) next.activeProvider = 'gemini';
    }

    saveSettingsToStorage(next);
    set({ settings: next });
  },

  branchFromTurnAndAsk: async ({
    parentThreadId,
    forkFromTurnId,
    anchorSnippet,
    forkSnapshot,
    prompt,
    openMode = 'split',
  }) => {
    const state = get();
    const wsId = state.activeWorkspaceId;
    if (!wsId) throw new Error('활성 대화가 없습니다.');

    const parentThread = state.threads.find((t) => t.id === parentThreadId);
    const fork = state.buildContextReport(parentThreadId)?.ownTurns.find(t => t.id === forkFromTurnId);
    if (!parentThread || !fork) return '';
    const prefix = forkSnapshot ?? (fork.status === 'streaming' ? fork.assistantResponse : undefined);
    if (prefix !== undefined && !fork.assistantResponse.startsWith(prefix)) return '';
    const siblings = state.threads.filter((t) => t.parentThreadId === parentThreadId);
    const now = Date.now();

    const basePos = parentThread?.position ?? { x: 310, y: 56 };
    const initialPos = {
      x: basePos.x + siblings.length * 400,
      y: basePos.y + 330,
    };

    const newThread: ThreadNode = {
      id: uid('th'),
      workspaceId: wsId,
      title: summarizeTitle(prompt || anchorSnippet || '하위 분기 스레드'),
      parentThreadId,
      forkFromTurnId,
      forkSnapshot: prefix,
      anchorSnippet: anchorSnippet?.trim() || undefined,
      colorAccent: ACCENTS[(state.threads.length + 1) % ACCENTS.length],
      position: initialPos,
      hasManualPosition: false,
      createdAt: now,
      updatedAt: now,
    };

    // Persist the visible prefix before validating the child against storage.
    if (fork.status === 'streaming') {
      await db.turns.where('id').equals(fork.id).modify(t => {
        if (t.status === 'streaming' && fork.assistantResponse.startsWith(t.assistantResponse)) {
          t.assistantResponse = fork.assistantResponse;
        }
      });
    }
    await db.threads.add(newThread);

    const nextThreads = [...state.threads, newThread];
    const layoutMap = computeAutoLayout(nextThreads, 'TB', true);
    const positionedThreads = nextThreads.map((t) => {
      const p = layoutMap.get(t.id);
      return p && !t.hasManualPosition ? { ...t, position: p } : t;
    });

    await Promise.all(
      positionedThreads.map((t) => db.threads.update(t.id, { position: t.position }))
    );

    if (get().activeWorkspaceId !== wsId || !get().buildContextReport(parentThreadId)) return newThread.id;
    set((prev) => ({
      threads: [...prev.threads.map(t => {
        const position = layoutMap.get(t.id);
        return position && !t.hasManualPosition ? {...t, position} : t;
      }), positionedThreads[positionedThreads.length - 1]],
      ...(openMode === 'focus'
        ? {
            activeThreadId: newThread.id,
            focusedTurnId: null,
            splitThreadId: null,
            viewMode: 'focus' as ViewMode,
          }
        : openMode === 'split'
        ? { splitThreadId: newThread.id }
        : {}),
    }));

    await get().refreshWorkspaceMeta();

    if (prompt.trim()) {
      await get().sendPromptInThread(newThread.id, prompt.trim());
    }

    return newThread.id;
  },

  sendPromptInThread: async (threadId, prompt) => {
    const trimmed = prompt.trim();
    if (!trimmed) return;

    const state = get();
    const thread = state.threads.find((t) => t.id === threadId);
    if (!thread) return;

    const threadTurns = state.turns
      .filter((t) => t.threadId === threadId)
      .sort((a, b) => a.index - b.index);

    // 첫 질문이면 스레드(및 Root인 경우 좌측 대화 제목) 자동 업데이트
    if (threadTurns.length === 0) {
      const autoTitle = summarizeTitle(trimmed);
      if (
        thread.title.startsWith('새 대화') ||
        thread.title === '새 독립 스레드' ||
        thread.title === '하위 분기 스레드' ||
        thread.title === '메인 스레드'
      ) {
        await get().renameThread(threadId, autoTitle);
        if (thread.parentThreadId === null) {
          await get().renameWorkspace(thread.workspaceId, autoTitle);
        }
      }
    }

    const report = get().buildContextReport(threadId);
    if (!report || report.ownTurns.length !== threadTurns.length) return contextChanged();
    const settings = get().settings;
    const provider = settings.activeProvider;
    const modelId = get().getActiveModelId(provider);

    const messages: ChatMessagePayload[] = [];
    if (settings.systemPrompt.trim()) {
      messages.push({ role: 'system', content: settings.systemPrompt.trim() });
    }

    for (const { turn } of report.effectiveTurns) {
      messages.push({role: 'user', content: turn.userPrompt});
      messages.push({role: 'assistant', content: turn.assistantResponse});
    }
    messages.push({ role: 'user', content: trimmed });
    const sourceTurnIds = report.effectiveTurns.map(item => item.turn.id);

    const now = Date.now();
    const newTurn: Turn = {
      id: uid('turn'),
      workspaceId: thread.workspaceId,
      threadId,
      index: threadTurns.length,
      kind: 'chat',
      sourceTurnIds,
      userPrompt: trimmed,
      assistantResponse: '',
      status: 'streaming',
      provider,
      modelId,
      createdAt: now,
    };

    if (!await persistedContext(report, newTurn)) return contextChanged();
    void db.threads.update(threadId, { updatedAt: now });
    void db.workspaces.update(thread.workspaceId, { updatedAt: now });

    set((prev) => prev.activeWorkspaceId !== thread.workspaceId ? {} : ({
      turns: [...prev.turns, newTurn],
      threads: prev.threads.map((t) => (t.id === threadId ? { ...t, updatedAt: now } : t)),
      workspaces: prev.workspaces
        .map((w) => (w.id === thread.workspaceId ? { ...w, updatedAt: now } : w))
        .sort((a, b) => b.updatedAt - a.updatedAt),
    }));
    void get().refreshWorkspaceMeta();

    const controller = new AbortController();
    activeAbortControllers.set(newTurn.id, controller);

    let accumulated = '';
    let lastDbFlush = 0;

    try {
      const current = get().buildContextReport(threadId);
      if (!current || current.ownTurns.at(-1)?.id !== newTurn.id ||
          current.effectiveTurns.length !== sourceTurnIds.length ||
          current.effectiveTurns.some(({turn}, i) => turn.id !== sourceTurnIds[i])) {
        throw new Error('대화 맥락이 변경되었습니다. 다시 질문해 주세요.');
      }
      await streamLLMResponse({
        provider,
        modelId,
        messages,
        settings,
        contextMeta: {
          includedCount: report.totalIncludedTurns,
          blockedSiblingOrLaterCount: report.totalBlockedAfterForkTurns,
        },
        signal: controller.signal,
        onDelta: (delta) => {
          accumulated += delta;
          set((prev) => ({
            turns: prev.turns.map((t) =>
              t.id === newTurn.id ? { ...t, assistantResponse: accumulated } : t
            ),
          }));
          const ts = Date.now();
          if (ts - lastDbFlush > 350) {
            lastDbFlush = ts;
            void db.turns.update(newTurn.id, { assistantResponse: accumulated });
          }
        },
      });

      controller.signal.throwIfAborted();
      if (!accumulated.trim()) throw new Error('응답이 비어 있습니다.');
      await db.turns.update(newTurn.id, {
        assistantResponse: accumulated,
        status: 'done',
      });
      set((prev) => ({
        turns: prev.turns.map((t) =>
          t.id === newTurn.id ? { ...t, assistantResponse: accumulated, status: 'done' } : t
        ),
      }));
    } catch (err) {
      const errorMessage = controller.signal.aborted ? '생성이 중단되었습니다.'
        : err instanceof Error ? err.message : String(err);
      const failure = { status: 'error' as const, errorMessage, assistantResponse: accumulated };
      await db.turns.update(newTurn.id, failure);
      set(prev => ({turns: prev.turns.map(t => t.id === newTurn.id ? {...t, ...failure} : t)}));
    } finally {
      activeAbortControllers.delete(newTurn.id);
    }
  },

  generateMergeSummaryDraft: async (childThreadId, signal, onDelta) => {
    const state = get();
    const childThread = state.threads.find((t) => t.id === childThreadId);
    if (!childThread) throw new Error('하위 브랜치를 찾을 수 없습니다.');

    const report = state.buildContextReport(childThreadId);
    const childTurns = mergeInputs(report);
    if (!report || !childThread.parentThreadId || !childTurns.length) {
      throw new Error('병합할 수 있는 완료된 대화가 없습니다.');
    }
    if (!await persistedContext(report) ||
        JSON.stringify(mergeInputs(get().buildContextReport(childThreadId))) !== JSON.stringify(childTurns)) {
      throw new Error('대화 맥락이 바뀌었습니다. 다시 요약해 주세요.');
    }
    signal.throwIfAborted();
    await summarizeBranchForMerge({
      branchTurns: childTurns,
      settings: state.settings,
      modelId: state.getActiveModelId(),
      signal,
      onDelta,
    });
  },

  commitSquashMerge: async ({ childThreadId, summaryText, draftSources, navigateToParent = true }) => {
    const trimmed = summaryText.trim();
    if (!trimmed) return;

    const state = get();
    const childThread = state.threads.find((t) => t.id === childThreadId);
    if (!childThread || !childThread.parentThreadId) return;

    const parentThread = state.threads.find((t) => t.id === childThread.parentThreadId);
    if (!parentThread) return;

    const childTurns = mergeInputs(state.buildContextReport(childThreadId));
    const sourceTurnIds = childTurns.map(t => t.id);
    if (!sourceTurnIds.length || sourceTurnIds.length !== draftSources.length ||
        sourceTurnIds.some((id, i) => id !== draftSources[i])) return;
    const lastChildTurn = childTurns.at(-1);
    const parent = state.buildContextReport(parentThread.id);
    if (!parent) return;
    const parentTurns = parent.ownTurns;

    const now = Date.now();
    const mergeTurn: Turn = {
      id: uid('turn'),
      workspaceId: parentThread.workspaceId,
      threadId: parentThread.id,
      index: parentTurns.length,
      kind: 'merge',
      sourceTurnIds,
      mergedFromThreadId: childThread.id,
      mergedFromTurnId: lastChildTurn?.id,
      mergedFromTitle: childThread.title,
      userPrompt: `[결론 병합] "${childThread.title}"에서 도출된 핵심 결론`,
      assistantResponse: trimmed,
      status: 'done',
      provider: state.settings.activeProvider,
      modelId: state.getActiveModelId(),
      createdAt: now,
    };

    if (!await persistedContext(parent, mergeTurn)) return contextChanged();
    await db.threads.update(parentThread.id, { updatedAt: now });
    // 결론 병합이 끝난 하위 브랜치는 캔버스 가로 폭 절약을 위해 자동으로 접어둠 (언제든 배지 클릭으로 다시 펼칠 수 있음)
    await db.threads.update(childThread.id, { collapsedOnCanvas: true });
    await db.workspaces.update(parentThread.workspaceId, { updatedAt: now });

    if (get().activeWorkspaceId !== parentThread.workspaceId) return;
    set((prev) => ({
      turns: [...prev.turns, mergeTurn],
      threads: prev.threads.map((t) =>
        t.id === parentThread.id
          ? { ...t, updatedAt: now }
          : t.id === childThread.id
          ? { ...t, collapsedOnCanvas: true }
          : t
      ),
      mergeModalThreadId: null,
      ...(navigateToParent
        ? {
            activeThreadId: parentThread.id,
            focusedTurnId: mergeTurn.id,
            splitThreadId:
              prev.splitThreadId === childThread.id ? null : prev.splitThreadId,
          }
        : {}),
    }));

    void get().refreshWorkspaceMeta();
  },

  stopStreamingTurn: (turnId) => {
    const ctrl = activeAbortControllers.get(turnId);
    if (ctrl) {
      ctrl.abort();
      activeAbortControllers.delete(turnId);
    }
  },

  toggleTurnContextMute: async (turnId) => {
    const turn = get().turns.find((t) => t.id === turnId);
    if (!turn) return;
    const nextMuted = !turn.excludedFromContext;
    set((prev) => ({
      turns: prev.turns.map((t) =>
        t.id === turnId ? { ...t, excludedFromContext: nextMuted } : t
      ),
    }));
    await db.turns.update(turnId, { excludedFromContext: nextMuted });
  },

  toggleThreadCollapsed: async (threadId, collapsed) => {
    const thread = get().threads.find((t) => t.id === threadId);
    if (!thread || thread.parentThreadId === null) return;
    const nextVal = collapsed ?? !thread.collapsedOnCanvas;
    await db.threads.update(threadId, { collapsedOnCanvas: nextVal });
    set((prev) => ({
      threads: prev.threads.map((t) =>
        t.id === threadId ? { ...t, collapsedOnCanvas: nextVal } : t
      ),
    }));
  },

  setAllBranchesCollapsed: async ({ onlyMerged = false, collapsed }) => {
    const { threads, turns } = get();
    const mergedIds = new Set(
      turns
        .filter((t) => t.kind === 'merge' && t.mergedFromThreadId)
        .map((t) => t.mergedFromThreadId!)
    );

    const targets = threads.filter((t) => {
      if (t.parentThreadId === null) return false;
      if (onlyMerged && !mergedIds.has(t.id)) return false;
      return Boolean(t.collapsedOnCanvas) !== collapsed;
    });

    if (targets.length === 0) return;

    await Promise.all(
      targets.map((t) => db.threads.update(t.id, { collapsedOnCanvas: collapsed }))
    );
    const targetIds = new Set(targets.map((t) => t.id));
    set((prev) => ({
      threads: prev.threads.map((t) =>
        targetIds.has(t.id) ? { ...t, collapsedOnCanvas: collapsed } : t
      ),
    }));
  },

  renameThread: async (threadId, title) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    const now = Date.now();
    const thread = get().threads.find((t) => t.id === threadId);
    await db.threads.update(threadId, { title: trimmed, updatedAt: now });
    set((prev) => ({
      threads: prev.threads.map((t) =>
        t.id === threadId ? { ...t, title: trimmed, updatedAt: now } : t
      ),
    }));
    // 만약 Root 스레드 제목을 바꾸면 좌측 대화 리스트 제목도 동기화
    if (thread && thread.parentThreadId === null) {
      await get().renameWorkspace(thread.workspaceId, trimmed);
    }
  },

  deleteThreadSubtree: async (threadId) => {
    const target = get().threads.find((t) => t.id === threadId);
    if (!target) return;

    // Root 스레드를 삭제하려는 경우 워크스페이스 자체 삭제와 동일하게 처리
    if (target.parentThreadId === null) {
      await get().deleteWorkspace(target.workspaceId);
      return;
    }

    const allThreads = get().threads;
    const toDelete = new Set<string>([threadId]);
    let added = true;
    while (added) {
      added = false;
      for (const t of allThreads) {
        if (t.parentThreadId && toDelete.has(t.parentThreadId) && !toDelete.has(t.id)) {
          toDelete.add(t.id);
          added = true;
        }
      }
    }

    const deleteIds = Array.from(toDelete);
    await db.transaction('rw', db.threads, db.turns, async () => {
      for (const id of deleteIds) {
        await db.turns.where('threadId').equals(id).delete();
        await db.threads.delete(id);
      }
    });

    set((prev) => {
      const remainingThreads = prev.threads.filter((t) => !toDelete.has(t.id));
      const remainingTurns = prev.turns.filter((t) => !toDelete.has(t.threadId));
      const nextActive =
        prev.activeThreadId && toDelete.has(prev.activeThreadId)
          ? remainingThreads[0]?.id ?? null
          : prev.activeThreadId;
      const nextSplit =
        prev.splitThreadId && toDelete.has(prev.splitThreadId) ? null : prev.splitThreadId;
      return {
        threads: remainingThreads,
        turns: remainingTurns,
        activeThreadId: nextActive,
        splitThreadId: nextSplit,
      };
    });
    void get().refreshWorkspaceMeta();
  },

  updateThreadPosition: async (threadId, position, manual = true) => {
    await db.threads.update(threadId, { position, hasManualPosition: manual });
    set((prev) => ({
      threads: prev.threads.map((t) =>
        t.id === threadId ? { ...t, position, hasManualPosition: manual } : t
      ),
    }));
  },

  autoLayoutThreads: async (direction = 'TB') => {
    const threads = get().threads;
    const layoutMap = computeAutoLayout(threads, direction, false);
    const updated = threads.map((t) => ({
      ...t,
      position: layoutMap.get(t.id) ?? t.position,
      hasManualPosition: false,
    }));
    await Promise.all(
      updated.map((t) =>
        db.threads.update(t.id, { position: t.position, hasManualPosition: false })
      )
    );
    set({ threads: updated });
  },

  buildContextReport: (threadId) => {
    const { activeWorkspaceId, threads, turns } = get();
    return contextFor(activeWorkspaceId, threads, turns, threadId);
  },
}));

export function summarizeTitle(text: string): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return '새 대화';
  return cleaned.length > 32 ? `${cleaned.slice(0, 32)}…` : cleaned;
}

/**
 * 기존 단일 워크스페이스 내 다중 Root 스레드를 각각 독립된 좌측 Root 대화(Workspace)로 자동 분리합니다.
 */
async function migrateMultiRootWorkspaces(): Promise<void> {
  const workspaces = await db.workspaces.toArray();
  for (const ws of workspaces) {
    const wsThreads = await db.threads.where('workspaceId').equals(ws.id).sortBy('createdAt');
    const roots = wsThreads.filter((t) => t.parentThreadId === null);
    if (roots.length <= 1) continue;

    // 첫 번째 Root는 기존 워크스페이스에 유지
    const primaryRoot = roots[0];
    const cleanPrimaryTitle = primaryRoot.title.replace(/^메인 스레드:\s*/, '');
    if (ws.title.startsWith('예시:')) {
      await db.workspaces.update(ws.id, { title: cleanPrimaryTitle });
    }

    // 나머지 Root들과 그 자손들은 각각 새로운 Workspace(좌측 리스트 항목)로 이동
    for (let i = 1; i < roots.length; i++) {
      const extraRoot = roots[i];
      const subtreeIds = new Set<string>([extraRoot.id]);
      let changed = true;
      while (changed) {
        changed = false;
        for (const t of wsThreads) {
          if (t.parentThreadId && subtreeIds.has(t.parentThreadId) && !subtreeIds.has(t.id)) {
            subtreeIds.add(t.id);
            changed = true;
          }
        }
      }

      const newWsId = uid('ws');
      const cleanTitle = extraRoot.title.replace(/^독립 스레드 [A-Z]:\s*/, '');
      const newWs: Workspace = {
        id: newWsId,
        title: cleanTitle,
        createdAt: extraRoot.createdAt,
        updatedAt: extraRoot.updatedAt,
      };

      await db.transaction('rw', db.workspaces, db.threads, db.turns, async () => {
        await db.workspaces.add(newWs);
        for (const tid of subtreeIds) {
          await db.threads.update(tid, {
            workspaceId: newWsId,
            ...(tid === extraRoot.id ? { position: { x: 100, y: 140 }, title: cleanTitle } : {}),
          });
          await db.turns.where('threadId').equals(tid).modify({ workspaceId: newWsId });
        }
      });
    }
  }
}

async function seedStarterWorkspaces(): Promise<void> {
  const now = Date.now();

  // Root 대화 1: LLM 추론 최적화 (메인 스레드 + KV Cache 분기 A')
  const ws1Id = uid('ws');
  const ws1: Workspace = {
    id: ws1Id,
    title: 'LLM 추론 최적화 기법 (A → B vs A\')',
    createdAt: now - 4000,
    updatedAt: now - 1000,
  };

  const mainThreadId = uid('th');
  const branchThreadId = uid('th');
  const turnAId = uid('turn');
  const turnBId = uid('turn');
  const turnAPrimeId = uid('turn');

  // Root 대화 2: 비 오는 날 저녁 메뉴 추천 (완전히 별개인 두 번째 좌측 Root 대화)
  const ws2Id = uid('ws');
  const ws2: Workspace = {
    id: ws2Id,
    title: '비 오는 날 저녁 메뉴 추천',
    createdAt: now - 2000,
    updatedAt: now - 2000,
  };
  const root2ThreadId = uid('th');
  const turnCId = uid('turn');

  const threads: ThreadNode[] = [
    {
      id: mainThreadId,
      workspaceId: ws1Id,
      title: 'LLM 추론 최적화 (메인)',
      parentThreadId: null,
      forkFromTurnId: null,
      colorAccent: 'emerald',
      position: { x: 310, y: 56 },
      createdAt: now - 4000,
      updatedAt: now - 1500,
    },
    {
      id: branchThreadId,
      workspaceId: ws1Id,
      title: '하위 분기 A\': KV Cache 메모리 해결책',
      parentThreadId: mainThreadId,
      forkFromTurnId: turnAId,
      anchorSnippet: 'KV Cache(Key-Value Cache)는 이전 토큰의 연산 결과를 메모리에 재사용합니다',
      colorAccent: 'indigo',
      position: { x: 310, y: 396 },
      createdAt: now - 1400,
      updatedAt: now - 1400,
    },
    {
      id: root2ThreadId,
      workspaceId: ws2Id,
      title: '비 오는 날 저녁 메뉴 추천',
      parentThreadId: null,
      forkFromTurnId: null,
      colorAccent: 'amber',
      position: { x: 100, y: 140 },
      createdAt: now - 2000,
      updatedAt: now - 2000,
    },
  ];

  const turns: Turn[] = [
    {
      id: turnAId,
      workspaceId: ws1Id,
      threadId: mainThreadId,
      index: 0,
      kind: 'chat',
      userPrompt: '[질문 A] Transformer 추론 속도를 높이는 핵심 기법 2가지만 알려줘.',
      assistantResponse:
        'Transformer 추론 최적화의 대표 기법 두 가지는 다음과 같습니다:\n\n1. **KV Cache**: `KV Cache(Key-Value Cache)는 이전 토큰의 연산 결과를 메모리에 재사용합니다`. 이를 통해 매 토큰 생성 시 과거 시퀀스를 다시 계산하지 않아도 됩니다.\n2. **Speculative Decoding**: 작은 Draft 모델이 여러 토큰을 먼저 추측하고 큰 모델이 한 번에 검증하여 지연 시간을 줄입니다.',
      status: 'done',
      provider: 'demo',
      modelId: 'context-isolation-simulator',
      createdAt: now - 3800,
    },
    {
      id: turnBId,
      workspaceId: ws1Id,
      threadId: mainThreadId,
      index: 1,
      kind: 'chat',
      userPrompt: '[후속 질문 B] 그럼 Speculative Decoding을 파이썬 코드로 구현할 때 주의점은?',
      assistantResponse:
        'Speculative Decoding 구현 시에는 **Draft 모델과 Target 모델의 토크나이저(Vocabulary)가 완전히 동일**해야 하며, Rejection Sampling 확률 보정 수식을 정확히 지켜야 출력 분포가 왜곡되지 않습니다.',
      status: 'done',
      provider: 'demo',
      modelId: 'context-isolation-simulator',
      createdAt: now - 2500,
    },
    {
      id: turnAPrimeId,
      workspaceId: ws1Id,
      threadId: branchThreadId,
      index: 0,
      kind: 'chat',
      userPrompt: '[하위 질문 A\'] KV Cache가 길어지면 VRAM이 부족해지는데 이건 어떻게 해결해?',
      assistantResponse:
        '이 브랜치는 **`질문 A` 시점에서 분기**되어 메인 스레드의 **`후속 질문 B(Speculative Decoding)` 맥락이 섞이지 않았습니다.**\n\nKV Cache 메모리 병목 해결책:\n- **PagedAttention (vLLM)**: OS 가상 메모리처럼 KV 블록을 비연속 페이지로 나누어 메모리 파편화를 없앱니다.\n- **Grouped-Query Attention (GQA)**: Key·Value 헤드를 여러 Query 헤드가 공유해 캐시 크기를 1/4~1/8 수준으로 줄입니다.\n\n필요한 해결책만 정리한 뒤 우클릭 메뉴에서 부모 스레드로 결론을 병합할 수 있습니다.',
      status: 'done',
      provider: 'demo',
      modelId: 'context-isolation-simulator',
      createdAt: now - 1300,
    },
    {
      id: turnCId,
      workspaceId: ws2Id,
      threadId: root2ThreadId,
      index: 0,
      kind: 'chat',
      userPrompt: '비 오는 날 먹기 좋은 따뜻한 저녁 메뉴 추천해줘.',
      assistantResponse:
        '비 오는 날 저녁으로는 바지락 칼국수, 얼큰한 순두부찌개, 또는 해물파전과 따뜻한 어묵탕 조합을 추천합니다.',
      status: 'done',
      provider: 'demo',
      modelId: 'context-isolation-simulator',
      createdAt: now - 1900,
    },
  ];

  await db.transaction('rw', db.workspaces, db.threads, db.turns, async () => {
    await db.workspaces.bulkAdd([ws1, ws2]);
    await db.threads.bulkAdd(threads);
    await db.turns.bulkAdd(turns);
  });
}
