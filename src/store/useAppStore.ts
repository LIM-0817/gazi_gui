import { contextFor, mergeInputs } from './context';
import { create } from 'zustand';
import { db } from '../db';
import type {
  CLIProvider,
  ContextAttachment,
  ContextLineageReport,
  LLMProvider,
  ProviderSettings,
  SSHServer,
  ThreadNode,
  Turn,
  ViewMode,
  Workspace,
} from '../types';
import type { LocalCLIInfo } from '../vite-env';
import {
  fetchProviderModels,
  generateChatTitle,
  getProviderCredentialFingerprint,
  isCLIProvider,
  isProviderConfigured,
  streamLLMResponse,
  summarizeBranchForMerge,
  type ChatMessagePayload,
} from '../llm/streaming';
import { computeAutoLayout } from '../utils/layout';
import { computeWorkspaceBranchIdentities } from '../utils/branchIdentity';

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
  window.alert('Conversation context changed in another tab. Please reload and try again.');
}

const SETTINGS_STORAGE_KEY = 'branch_gui_provider_settings_v1';

const envOpenAI = (import.meta.env.VITE_OPENAI_API_KEY as string | undefined)?.trim() ?? '';
const envAnthropic = (import.meta.env.VITE_ANTHROPIC_API_KEY as string | undefined)?.trim() ?? '';
const envGemini = (import.meta.env.VITE_GEMINI_API_KEY as string | undefined)?.trim() ?? '';

const DEFAULT_SETTINGS: ProviderSettings = {
  theme: 'light',
  activeProvider: envOpenAI
    ? 'openai'
    : envAnthropic
    ? 'anthropic'
    : envGemini
    ? 'gemini'
    : 'demo',
  reasoningEffort: 'default',
  openaiApiKey: envOpenAI,
  openaiBaseUrl:
    (import.meta.env.VITE_OPENAI_BASE_URL as string | undefined)?.trim() ||
    'https://api.openai.com/v1',
  openaiModel: 'gpt-4.1-mini',
  anthropicApiKey: envAnthropic,
  anthropicModel: 'claude-sonnet-4-20250514',
  geminiApiKey: envGemini,
  geminiModel: 'gemini-2.5-flash',
  codexCliModel: 'default',
  agyCliModel: 'default',
  claudeCliModel: 'default',
  cliWorkingDir: '',
  sshServers: [],
  collapsedSpaces: {},
  systemPrompt:
    'You are a clear and structured AI assistant. Focus strictly on the provided branch context.',
};

function sanitizeActiveProvider(
  settings: ProviderSettings,
  cliStatus?: Partial<Record<CLIProvider, LocalCLIInfo>>
): ProviderSettings {
  if (
    settings.activeProvider === 'demo' ||
    isProviderConfigured(settings.activeProvider, settings, cliStatus)
  ) {
    return settings;
  }
  const fallback: LLMProvider = isProviderConfigured('openai', settings)
    ? 'openai'
    : isProviderConfigured('anthropic', settings)
    ? 'anthropic'
    : isProviderConfigured('gemini', settings)
    ? 'gemini'
    : cliStatus && isProviderConfigured('codex-cli', settings, cliStatus)
    ? 'codex-cli'
    : cliStatus && isProviderConfigured('agy-cli', settings, cliStatus)
    ? 'agy-cli'
    : cliStatus && isProviderConfigured('claude-cli', settings, cliStatus)
    ? 'claude-cli'
    : 'demo';
  return { ...settings, activeProvider: fallback };
}

function loadSettings(): ProviderSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return sanitizeActiveProvider(DEFAULT_SETTINGS);
    return sanitizeActiveProvider({ ...DEFAULT_SETTINGS, ...JSON.parse(raw) });
  } catch {
    return sanitizeActiveProvider(DEFAULT_SETTINGS);
  }
}

function saveSettingsToStorage(settings: ProviderSettings) {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage quota errors
  }
}

function formatPromptForLLM(prompt: string, attachments?: ContextAttachment[]): string {
  if (!attachments || attachments.length === 0) return prompt;
  const contextBlocks = attachments.map((att) => att.content).join('\n\n');
  return `[Attached Context]\n${contextBlocks}\n\n[User Request]\n${prompt}`;
}

function uid(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function resolveLockedWorkspaceProvider(
  ws: Workspace | undefined,
  wsTurns: Turn[],
  fallbackProvider: LLMProvider
): LLMProvider {
  if (ws?.defaultProvider) return ws.defaultProvider;
  const firstTurn = wsTurns.find((t) => t.kind !== 'merge') ?? wsTurns[0];
  return firstTurn?.provider ?? fallbackProvider;
}

const ACCENTS: Array<ThreadNode['colorAccent']> = ['emerald', 'indigo', 'amber', 'cyan', 'rose'];

const activeAbortControllers = new Map<string, AbortController>();
let initPromise: Promise<void> | null = null;

export interface WorkspaceSummaryMeta {
  branchCount: number;
  turnCount: number;
}

export interface NavSnapshot {
  workspaceId: string;
  viewMode: ViewMode;
  activeThreadId: string | null;
  focusedTurnId: string | null;
}

function pushNavSnapshot(
  prev: { navHistory: NavSnapshot[]; navIndex: number },
  nextSnap: NavSnapshot
): { navHistory?: NavSnapshot[]; navIndex?: number } {
  const cur = prev.navHistory[prev.navIndex];
  if (
    cur &&
    cur.workspaceId === nextSnap.workspaceId &&
    cur.viewMode === nextSnap.viewMode &&
    cur.activeThreadId === nextSnap.activeThreadId &&
    cur.focusedTurnId === nextSnap.focusedTurnId
  ) {
    return {};
  }
  const base = prev.navHistory.slice(0, prev.navIndex + 1);
  const appended = [...base, nextSnap];
  const capped = appended.length > 80 ? appended.slice(appended.length - 80) : appended;
  return {
    navHistory: capped,
    navIndex: capped.length - 1,
  };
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

  navHistory: NavSnapshot[];
  navIndex: number;
  isSearchOpen: boolean;

  // Squash Merge Modal target child thread ID
  mergeModalThreadId: string | null;
  // Rename Branch Modal target thread ID
  renameBranchModalThreadId: string | null;
  isNewChatModalOpen: boolean;
  newChatPresetSshHost: string | null;
  isAddSpaceModalOpen: boolean;
  cliLoginModalTarget: { provider: CLIProvider; sshHost: string | null } | null;

  settings: ProviderSettings;
  providerModels: Partial<Record<LLMProvider, string[]>>;
  loadingProviderModels: Partial<Record<LLMProvider, boolean>>;
  fetchedProviderFingerprints: Partial<Record<LLMProvider, string>>;
  cliStatus: Partial<Record<CLIProvider, LocalCLIInfo>>;
  isDetectingCLIs: boolean;
  remoteCliStatus: Record<
    string,
    {
      ok: boolean;
      error: string | null;
      loading: boolean;
      clis: Partial<Record<CLIProvider, LocalCLIInfo>>;
    }
  >;
  isSettingsOpen: boolean;
  isContextInspectorOpen: boolean;
  inspectSplit: boolean;
  isRootSidebarOpen: boolean;
  isGitGraphOpen: boolean;

  init: () => Promise<void>;
  refreshWorkspaceMeta: () => Promise<void>;
  createWorkspace: (
    title?: string,
    initialPrompt?: string,
    opts?: {
      sshHost?: string | null;
      workingDir?: string;
      provider?: LLMProvider;
      modelId?: string;
      effort?: string;
    }
  ) => Promise<string>;
  selectWorkspace: (workspaceId: string) => Promise<void>;
  renameWorkspace: (workspaceId: string, title: string) => Promise<void>;
  updateWorkspaceWorkingDir: (workspaceId: string, workingDir: string) => Promise<void>;
  updateWorkspaceModel: (workspaceId: string, modelId: string) => Promise<void>;
  updateWorkspaceEffort: (workspaceId: string, effort: string) => Promise<void>;
  deleteWorkspace: (workspaceId: string) => Promise<void>;

  openNewChatModal: (presetSshHost?: string | null) => void;
  closeNewChatModal: () => void;
  setAddSpaceModalOpen: (open: boolean) => void;
  toggleSpaceCollapsed: (spaceKey: string) => void;
  openCLILoginModal: (provider: CLIProvider, sshHost?: string | null) => void;
  closeCLILoginModal: () => void;

  addSSHServer: (server: Omit<SSHServer, 'id' | 'createdAt'>) => void;
  removeSSHServer: (alias: string) => void;
  detectRemoteCLIsForHost: (sshHost: string) => Promise<void>;
  detectAllRemoteCLIs: () => Promise<void>;

  setViewMode: (mode: ViewMode) => void;
  enterThreadFocus: (threadId: string, turnId?: string | null) => void;
  setActiveThreadId: (threadId: string | null, turnId?: string | null) => void;
  setSplitThreadId: (threadId: string | null) => void;
  setHoveredThreadId: (threadId: string | null) => void;
  setMergeModalThreadId: (threadId: string | null) => void;
  setRenameBranchModalThreadId: (threadId: string | null) => void;

  setSettingsOpen: (open: boolean) => void;
  setSearchOpen: (open: boolean) => void;
  setContextInspectorOpen: (open: boolean, split?: boolean) => void;
  toggleRootSidebar: (open?: boolean) => void;
  toggleGitGraph: (open?: boolean) => void;
  updateSettings: (patch: Partial<ProviderSettings>) => void;
  refreshAvailableModels: (force?: boolean) => Promise<void>;
  detectLocalCLIs: () => Promise<void>;

  goBack: () => Promise<void>;
  goForward: () => Promise<void>;
  navigateToTarget: (opts: {
    workspaceId: string;
    threadId: string;
    turnId?: string | null;
    viewMode?: ViewMode;
  }) => Promise<void>;

  branchFromTurnAndAsk: (opts: {
    parentThreadId: string;
    forkFromTurnId: string;
    forkSnapshot?: string;
    anchorSnippet?: string;
    prompt: string;
    openMode?: 'split' | 'focus' | 'stay';
  }) => Promise<string>;
  createBranchFromThreadHead: (parentThreadId: string) => Promise<string>;
  sendPromptInThread: (
    threadId: string,
    prompt: string,
    attachments?: ContextAttachment[]
  ) => Promise<void>;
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
  renameBranch: (threadId: string, customBranchName: string) => Promise<void>;
  updateThreadDescription: (threadId: string, description: string) => Promise<void>;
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
  navHistory: [],
  navIndex: -1,
  isSearchOpen: false,
  mergeModalThreadId: null,
  renameBranchModalThreadId: null,
  isNewChatModalOpen: false,
  newChatPresetSshHost: null,
  isAddSpaceModalOpen: false,
  cliLoginModalTarget: null,

  settings: loadSettings(),
  providerModels: {},
  loadingProviderModels: {},
  fetchedProviderFingerprints: {},
  cliStatus: {},
  isDetectingCLIs: false,
  remoteCliStatus: {},
  isSettingsOpen: false,
  isContextInspectorOpen: false,
  inspectSplit: false,
  isRootSidebarOpen: typeof window !== 'undefined' ? window.innerWidth >= 768 : true,
  isGitGraphOpen: typeof window !== 'undefined' ? window.innerWidth >= 768 : true,

  getActiveModelId: (providerOverride) => {
    const s = get().settings;
    const p = providerOverride ?? s.activeProvider;
    if (p === 'openai') return s.openaiModel || 'gpt-4.1-mini';
    if (p === 'anthropic') return s.anthropicModel || 'claude-sonnet-4-20250514';
    if (p === 'gemini') return s.geminiModel || 'gemini-2.5-flash';
    if (p === 'codex-cli') return s.codexCliModel || 'default';
    if (p === 'agy-cli') return s.agyCliModel || 'default';
    if (p === 'claude-cli') return s.claudeCliModel || 'default';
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
      const initialSnap: NavSnapshot = {
        workspaceId: firstId,
        viewMode: 'canvas',
        activeThreadId: rootThread?.id ?? null,
        focusedTurnId: null,
      };
      const firstWs = workspaces[0];
      if (firstWs && !firstWs.defaultProvider) {
        const locked = resolveLockedWorkspaceProvider(
          firstWs,
          turns,
          get().settings.activeProvider
        );
        const lockedModel =
          turns.find((t) => t.kind !== 'merge')?.modelId ?? get().getActiveModelId(locked);
        firstWs.defaultProvider = locked;
        firstWs.defaultModelId = firstWs.defaultModelId || lockedModel;
        void db.workspaces.update(firstWs.id, {
          defaultProvider: locked,
          defaultModelId: firstWs.defaultModelId,
        });
      }
      set({
        initialized: true,
        workspaces,
        activeWorkspaceId: firstId,
        threads: laidOutThreads,
        turns,
        activeThreadId: rootThread?.id ?? null,
        viewMode: 'canvas',
        navHistory: [initialSnap],
        navIndex: 0,
      });
      } else {
        set({ initialized: true, workspaces: [] });
      }
      void get().refreshAvailableModels(false);
      void get().detectLocalCLIs();
      void get().detectAllRemoteCLIs();
    })();
    return initPromise;
  },

  createWorkspace: async (title, initialPrompt, opts) => {
    const now = Date.now();
    const trimmedPrompt = initialPrompt?.trim() ?? '';
    const finalTitle =
      title?.trim() ||
      (trimmedPrompt ? summarizeTitle(trimmedPrompt) : `New Chat ${get().workspaces.length + 1}`);

    const resolvedSshHost = opts?.sshHost?.trim() || null;
    const resolvedWorkingDir =
      opts?.workingDir !== undefined
        ? opts.workingDir.trim() || undefined
        : !resolvedSshHost && get().settings.cliWorkingDir.trim()
        ? get().settings.cliWorkingDir.trim()
        : undefined;

    const chosenProvider = opts?.provider ?? get().settings.activeProvider;
    const chosenModelId = opts?.modelId ?? get().getActiveModelId(chosenProvider);
    const chosenEffort = opts?.effort ?? get().settings.reasoningEffort ?? 'default';

    const spaceKey = resolvedSshHost || '__local__';
    const nextCollapsed = {
      ...(get().settings.collapsedSpaces ?? {}),
      [spaceKey]: false,
    };

    const settingsPatch: Partial<ProviderSettings> = {
      collapsedSpaces: nextCollapsed,
      reasoningEffort: chosenEffort,
    };
    if (!resolvedSshHost && resolvedWorkingDir) {
      settingsPatch.cliWorkingDir = resolvedWorkingDir;
    }
    if (opts?.provider) {
      settingsPatch.activeProvider = opts.provider;
      if (opts.modelId) {
        if (opts.provider === 'openai') settingsPatch.openaiModel = opts.modelId;
        else if (opts.provider === 'anthropic') settingsPatch.anthropicModel = opts.modelId;
        else if (opts.provider === 'gemini') settingsPatch.geminiModel = opts.modelId;
        else if (opts.provider === 'codex-cli') settingsPatch.codexCliModel = opts.modelId;
        else if (opts.provider === 'agy-cli') settingsPatch.agyCliModel = opts.modelId;
        else if (opts.provider === 'claude-cli') settingsPatch.claudeCliModel = opts.modelId;
      }
    }
    get().updateSettings(settingsPatch);

    const ws: Workspace = {
      id: uid('ws'),
      title: finalTitle,
      sshHost: resolvedSshHost,
      workingDir: resolvedWorkingDir,
      defaultProvider: chosenProvider,
      defaultModelId: chosenModelId,
      defaultEffort: chosenEffort,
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

    const nextViewMode: ViewMode = trimmedPrompt ? 'focus' : 'canvas';
    set((state) => ({
      workspaces: [ws, ...state.workspaces],
      activeWorkspaceId: ws.id,
      mergeModalThreadId: null,
      isNewChatModalOpen: false,
      newChatPresetSshHost: null,
      threads: [rootThread],
      turns: [],
      activeThreadId: rootThread.id,
      focusedTurnId: null,
      splitThreadId: null,
      viewMode: nextViewMode,
      ...pushNavSnapshot(state, {
        workspaceId: ws.id,
        viewMode: nextViewMode,
        activeThreadId: rootThread.id,
        focusedTurnId: null,
      }),
    }));

    await get().refreshWorkspaceMeta();

    if (trimmedPrompt) {
      await get().sendPromptInThread(rootThread.id, trimmedPrompt);
    }

    return ws.id;
  },

  selectWorkspace: async (workspaceId) => {
    const wsObj = get().workspaces.find((w) => w.id === workspaceId);
    const wsSshHost = wsObj?.sshHost?.trim() || null;
    const cliStatusForWs = wsSshHost
      ? get().remoteCliStatus[wsSshHost]?.clis
      : get().cliStatus;

    if (
      wsObj?.defaultProvider &&
      isProviderConfigured(wsObj.defaultProvider, get().settings, cliStatusForWs)
    ) {
      const patch: Partial<ProviderSettings> = {
        activeProvider: wsObj.defaultProvider,
        ...(wsObj.defaultEffort ? { reasoningEffort: wsObj.defaultEffort } : {}),
      };
      if (wsObj.defaultModelId) {
        if (wsObj.defaultProvider === 'openai') patch.openaiModel = wsObj.defaultModelId;
        else if (wsObj.defaultProvider === 'anthropic') patch.anthropicModel = wsObj.defaultModelId;
        else if (wsObj.defaultProvider === 'gemini') patch.geminiModel = wsObj.defaultModelId;
        else if (wsObj.defaultProvider === 'codex-cli') patch.codexCliModel = wsObj.defaultModelId;
        else if (wsObj.defaultProvider === 'agy-cli') patch.agyCliModel = wsObj.defaultModelId;
        else if (wsObj.defaultProvider === 'claude-cli') patch.claudeCliModel = wsObj.defaultModelId;
      }
      get().updateSettings(patch);
    }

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
        title: ws?.title ?? 'main',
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

    let updatedWorkspaces = get().workspaces;
    if (wsObj && !wsObj.defaultProvider) {
      const locked = resolveLockedWorkspaceProvider(wsObj, turns, get().settings.activeProvider);
      const lockedModel =
        turns.find((t) => t.kind !== 'merge')?.modelId ?? get().getActiveModelId(locked);
      void db.workspaces.update(workspaceId, {
        defaultProvider: locked,
        defaultModelId: wsObj.defaultModelId || lockedModel,
      });
      updatedWorkspaces = updatedWorkspaces.map((w) =>
        w.id === workspaceId
          ? { ...w, defaultProvider: locked, defaultModelId: w.defaultModelId || lockedModel }
          : w
      );
    }

    // 좌측 리스트에서 Root를 클릭하면 2D 캔버스 맵이 기본으로 열림!
    set((state) => ({
      workspaces: updatedWorkspaces,
      activeWorkspaceId: workspaceId,
      mergeModalThreadId: null,
      threads,
      turns,
      activeThreadId: rootThread?.id ?? null,
      focusedTurnId: null,
      splitThreadId: null,
      viewMode: 'canvas',
      ...pushNavSnapshot(state, {
        workspaceId,
        viewMode: 'canvas',
        activeThreadId: rootThread?.id ?? null,
        focusedTurnId: null,
      }),
    }));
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

  updateWorkspaceWorkingDir: async (workspaceId, workingDir) => {
    const cleanDir = workingDir.trim() || undefined;
    const now = Date.now();
    await db.workspaces.update(workspaceId, { workingDir: cleanDir, updatedAt: now });
    set((state) => ({
      workspaces: state.workspaces.map((w) =>
        w.id === workspaceId ? { ...w, workingDir: cleanDir, updatedAt: now } : w
      ),
    }));
  },

  updateWorkspaceModel: async (workspaceId, modelId) => {
    const ws = get().workspaces.find((w) => w.id === workspaceId);
    const provider = ws?.defaultProvider ?? get().settings.activeProvider;
    await db.workspaces.update(workspaceId, {
      defaultProvider: provider,
      defaultModelId: modelId,
    });
    set((state) => ({
      workspaces: state.workspaces.map((w) =>
        w.id === workspaceId
          ? { ...w, defaultProvider: provider, defaultModelId: modelId }
          : w
      ),
    }));
    const patch: Partial<ProviderSettings> = {};
    if (provider === 'openai') patch.openaiModel = modelId;
    else if (provider === 'anthropic') patch.anthropicModel = modelId;
    else if (provider === 'gemini') patch.geminiModel = modelId;
    else if (provider === 'codex-cli') patch.codexCliModel = modelId;
    else if (provider === 'agy-cli') patch.agyCliModel = modelId;
    else if (provider === 'claude-cli') patch.claudeCliModel = modelId;
    if (Object.keys(patch).length > 0) {
      get().updateSettings(patch);
    }
  },

  updateWorkspaceEffort: async (workspaceId, effort) => {
    await db.workspaces.update(workspaceId, { defaultEffort: effort });
    set((state) => ({
      workspaces: state.workspaces.map((w) =>
        w.id === workspaceId ? { ...w, defaultEffort: effort } : w
      ),
    }));
    get().updateSettings({ reasoningEffort: effort });
  },

  deleteWorkspace: async (workspaceId) => {
    await db.transaction('rw', db.workspaces, db.threads, db.turns, async () => {
      await db.turns.where('workspaceId').equals(workspaceId).delete();
      await db.threads.where('workspaceId').equals(workspaceId).delete();
      await db.workspaces.delete(workspaceId);
    });
    const remaining = get().workspaces.filter((w) => w.id !== workspaceId);
    set((state) => {
      const filteredHistory = state.navHistory.filter((h) => h.workspaceId !== workspaceId);
      return {
        workspaces: remaining,
        navHistory: filteredHistory,
        navIndex: Math.min(state.navIndex, filteredHistory.length - 1),
      };
    });
    await get().refreshWorkspaceMeta();
    if (remaining.length > 0) {
      await get().selectWorkspace(remaining[0].id);
    } else {
      await get().createWorkspace('New Chat');
    }
  },

  setViewMode: (mode) =>
    set((state) => ({
      viewMode: mode,
      ...(state.activeWorkspaceId
        ? pushNavSnapshot(state, {
            workspaceId: state.activeWorkspaceId,
            viewMode: mode,
            activeThreadId: state.activeThreadId,
            focusedTurnId: state.focusedTurnId,
          })
        : {}),
    })),

  enterThreadFocus: (threadId, turnId = null) =>
    set((state) => ({
      activeThreadId: threadId,
      focusedTurnId: turnId,
      splitThreadId: null,
      viewMode: 'focus',
      ...(state.activeWorkspaceId
        ? pushNavSnapshot(state, {
            workspaceId: state.activeWorkspaceId,
            viewMode: 'focus',
            activeThreadId: threadId,
            focusedTurnId: turnId,
          })
        : {}),
    })),

  setActiveThreadId: (threadId, turnId = null) =>
    set((state) => ({
      activeThreadId: threadId,
      focusedTurnId: turnId,
      ...(state.activeWorkspaceId
        ? pushNavSnapshot(state, {
            workspaceId: state.activeWorkspaceId,
            viewMode: state.viewMode,
            activeThreadId: threadId,
            focusedTurnId: turnId,
          })
        : {}),
    })),
  setSplitThreadId: (threadId) => set({ splitThreadId: threadId }),
  setHoveredThreadId: (threadId) => set({ hoveredThreadId: threadId }),
  setMergeModalThreadId: (threadId) => set({ mergeModalThreadId: threadId }),
  setRenameBranchModalThreadId: (threadId) => set({ renameBranchModalThreadId: threadId }),

  openNewChatModal: (presetSshHost = null) => {
    const cleanHost = presetSshHost?.trim() || null;
    set({ isNewChatModalOpen: true, newChatPresetSshHost: cleanHost });
    if (cleanHost) {
      if (!get().remoteCliStatus[cleanHost]) {
        void get().detectRemoteCLIsForHost(cleanHost);
      }
    } else {
      void get().detectLocalCLIs();
    }
  },
  closeNewChatModal: () => set({ isNewChatModalOpen: false, newChatPresetSshHost: null }),
  setAddSpaceModalOpen: (open) => set({ isAddSpaceModalOpen: open }),
  openCLILoginModal: (provider, sshHost = null) =>
    set({
      cliLoginModalTarget: {
        provider,
        sshHost: sshHost?.trim() || null,
      },
    }),
  closeCLILoginModal: () => set({ cliLoginModalTarget: null }),
  toggleSpaceCollapsed: (spaceKey) => {
    const current = get().settings.collapsedSpaces ?? {};
    get().updateSettings({
      collapsedSpaces: {
        ...current,
        [spaceKey]: !current[spaceKey],
      },
    });
  },

  addSSHServer: (server) => {
    const alias = server.alias.trim();
    if (!alias) return;
    const existing = get().settings.sshServers ?? [];
    if (existing.some((s) => s.alias === alias)) {
      void get().detectRemoteCLIsForHost(alias);
      return;
    }
    const nextServer: SSHServer = {
      id: uid('ssh'),
      alias,
      hostName: server.hostName?.trim() || undefined,
      user: server.user?.trim() || undefined,
      port: server.port,
      createdAt: Date.now(),
    };
    get().updateSettings({ sshServers: [...existing, nextServer] });
    void get().detectRemoteCLIsForHost(alias);
  },

  removeSSHServer: (alias) => {
    const existing = get().settings.sshServers ?? [];
    get().updateSettings({ sshServers: existing.filter((s) => s.alias !== alias) });
    set((state) => {
      const next = { ...state.remoteCliStatus };
      delete next[alias];
      return { remoteCliStatus: next };
    });
  },

  detectRemoteCLIsForHost: async (sshHost) => {
    const host = sshHost.trim();
    if (!host || typeof window === 'undefined' || !window.gaziDesktop?.detectRemoteCLIs) return;
    set((state) => ({
      remoteCliStatus: {
        ...state.remoteCliStatus,
        [host]: {
          ok: state.remoteCliStatus[host]?.ok ?? false,
          error: null,
          loading: true,
          clis: state.remoteCliStatus[host]?.clis ?? {},
        },
      },
    }));
    try {
      const res = await window.gaziDesktop.detectRemoteCLIs(host);
      set((state) => ({
        remoteCliStatus: {
          ...state.remoteCliStatus,
          [host]: {
            ok: res.ok,
            error: res.error,
            loading: false,
            clis: res.clis,
          },
        },
      }));
    } catch (err) {
      set((state) => ({
        remoteCliStatus: {
          ...state.remoteCliStatus,
          [host]: {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            loading: false,
            clis: {},
          },
        },
      }));
    }
  },

  detectAllRemoteCLIs: async () => {
    const servers = get().settings.sshServers ?? [];
    await Promise.all(servers.map((s) => get().detectRemoteCLIsForHost(s.alias)));
  },

  setSettingsOpen: (open) => {
    if (!open) {
      const sanitized = sanitizeActiveProvider(get().settings, get().cliStatus);
      if (sanitized.activeProvider !== get().settings.activeProvider) {
        saveSettingsToStorage(sanitized);
        set({ settings: sanitized, isSettingsOpen: false });
      } else {
        set({ isSettingsOpen: false });
      }
      void get().refreshAvailableModels(false);
      return;
    }
    set({ isSettingsOpen: true });
    void get().detectLocalCLIs();
  },
  setSearchOpen: (open) => set({ isSearchOpen: open }),
  setContextInspectorOpen: (open, split = false) => set({ isContextInspectorOpen: open, inspectSplit: split }),
  toggleRootSidebar: (open) =>
    set((s) => ({ isRootSidebarOpen: open ?? !s.isRootSidebarOpen })),
  toggleGitGraph: (open) =>
    set((s) => ({ isGitGraphOpen: open ?? !s.isGitGraphOpen })),

  goBack: async () => {
    const { navHistory, navIndex, activeWorkspaceId } = get();
    if (navIndex <= 0) return;
    const targetIdx = navIndex - 1;
    const snap = navHistory[targetIdx];
    if (!snap) return;

    if (snap.workspaceId !== activeWorkspaceId) {
      const wsExists = get().workspaces.some((w) => w.id === snap.workspaceId);
      if (!wsExists) return;
      const [rawThreads, turns] = await Promise.all([
        db.threads.where('workspaceId').equals(snap.workspaceId).sortBy('createdAt'),
        db.turns.where('workspaceId').equals(snap.workspaceId).sortBy('createdAt'),
      ]);
      const layoutMap = computeAutoLayout(rawThreads, 'TB', true);
      const threads = rawThreads.map((t) =>
        !t.hasManualPosition && layoutMap.has(t.id) ? { ...t, position: layoutMap.get(t.id)! } : t
      );
      const fallbackThread = threads.find((t) => t.parentThreadId === null) ?? threads[0] ?? null;
      const validThreadId =
        snap.activeThreadId && threads.some((t) => t.id === snap.activeThreadId)
          ? snap.activeThreadId
          : fallbackThread?.id ?? null;

      set({
        activeWorkspaceId: snap.workspaceId,
        threads,
        turns,
        activeThreadId: validThreadId,
        focusedTurnId: snap.focusedTurnId,
        splitThreadId: null,
        mergeModalThreadId: null,
        viewMode: snap.viewMode,
        navIndex: targetIdx,
      });
    } else {
      const threads = get().threads;
      const fallbackThread = threads.find((t) => t.parentThreadId === null) ?? threads[0] ?? null;
      const validThreadId =
        snap.activeThreadId && threads.some((t) => t.id === snap.activeThreadId)
          ? snap.activeThreadId
          : fallbackThread?.id ?? null;

      set({
        activeThreadId: validThreadId,
        focusedTurnId: snap.focusedTurnId,
        viewMode: snap.viewMode,
        navIndex: targetIdx,
      });
    }
  },

  goForward: async () => {
    const { navHistory, navIndex, activeWorkspaceId } = get();
    if (navIndex >= navHistory.length - 1) return;
    const targetIdx = navIndex + 1;
    const snap = navHistory[targetIdx];
    if (!snap) return;

    if (snap.workspaceId !== activeWorkspaceId) {
      const wsExists = get().workspaces.some((w) => w.id === snap.workspaceId);
      if (!wsExists) return;
      const [rawThreads, turns] = await Promise.all([
        db.threads.where('workspaceId').equals(snap.workspaceId).sortBy('createdAt'),
        db.turns.where('workspaceId').equals(snap.workspaceId).sortBy('createdAt'),
      ]);
      const layoutMap = computeAutoLayout(rawThreads, 'TB', true);
      const threads = rawThreads.map((t) =>
        !t.hasManualPosition && layoutMap.has(t.id) ? { ...t, position: layoutMap.get(t.id)! } : t
      );
      const fallbackThread = threads.find((t) => t.parentThreadId === null) ?? threads[0] ?? null;
      const validThreadId =
        snap.activeThreadId && threads.some((t) => t.id === snap.activeThreadId)
          ? snap.activeThreadId
          : fallbackThread?.id ?? null;

      set({
        activeWorkspaceId: snap.workspaceId,
        threads,
        turns,
        activeThreadId: validThreadId,
        focusedTurnId: snap.focusedTurnId,
        splitThreadId: null,
        mergeModalThreadId: null,
        viewMode: snap.viewMode,
        navIndex: targetIdx,
      });
    } else {
      const threads = get().threads;
      const fallbackThread = threads.find((t) => t.parentThreadId === null) ?? threads[0] ?? null;
      const validThreadId =
        snap.activeThreadId && threads.some((t) => t.id === snap.activeThreadId)
          ? snap.activeThreadId
          : fallbackThread?.id ?? null;

      set({
        activeThreadId: validThreadId,
        focusedTurnId: snap.focusedTurnId,
        viewMode: snap.viewMode,
        navIndex: targetIdx,
      });
    }
  },

  navigateToTarget: async ({ workspaceId, threadId, turnId = null, viewMode = 'focus' }) => {
    const currentWsId = get().activeWorkspaceId;
    if (workspaceId !== currentWsId) {
      const [rawThreads, turns] = await Promise.all([
        db.threads.where('workspaceId').equals(workspaceId).sortBy('createdAt'),
        db.turns.where('workspaceId').equals(workspaceId).sortBy('createdAt'),
      ]);
      const layoutMap = computeAutoLayout(rawThreads, 'TB', true);
      const threads = rawThreads.map((t) =>
        !t.hasManualPosition && layoutMap.has(t.id) ? { ...t, position: layoutMap.get(t.id)! } : t
      );
      const validThreadId = threads.some((t) => t.id === threadId)
        ? threadId
        : (threads.find((t) => t.parentThreadId === null) ?? threads[0])?.id ?? null;

      set((state) => ({
        activeWorkspaceId: workspaceId,
        threads,
        turns,
        activeThreadId: validThreadId,
        focusedTurnId: turnId,
        splitThreadId: null,
        mergeModalThreadId: null,
        viewMode,
        ...pushNavSnapshot(state, {
          workspaceId,
          viewMode,
          activeThreadId: validThreadId,
          focusedTurnId: turnId,
        }),
      }));
    } else {
      set((state) => ({
        activeThreadId: threadId,
        focusedTurnId: turnId,
        splitThreadId: null,
        viewMode,
        ...pushNavSnapshot(state, {
          workspaceId,
          viewMode,
          activeThreadId: threadId,
          focusedTurnId: turnId,
        }),
      }));
    }
  },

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

    const keyChanged =
      patch.openaiApiKey !== undefined ||
      patch.openaiBaseUrl !== undefined ||
      patch.anthropicApiKey !== undefined ||
      patch.geminiApiKey !== undefined;
    if (keyChanged && !get().isSettingsOpen) {
      void get().refreshAvailableModels(false);
    }
  },

  refreshAvailableModels: async (force = false) => {
    const { settings, fetchedProviderFingerprints } = get();
    const providers: LLMProvider[] = ['openai', 'anthropic', 'gemini'];

    const nextModels = { ...get().providerModels };
    const nextFingerprints = { ...fetchedProviderFingerprints };
    const toFetch: Array<{ provider: LLMProvider; fingerprint: string }> = [];

    for (const provider of providers) {
      if (!isProviderConfigured(provider, settings)) {
        delete nextModels[provider];
        delete nextFingerprints[provider];
        continue;
      }
      const fp = getProviderCredentialFingerprint(provider, settings);
      if (force || fetchedProviderFingerprints[provider] !== fp || !nextModels[provider]?.length) {
        toFetch.push({ provider, fingerprint: fp });
      }
    }

    set({
      providerModels: nextModels,
      fetchedProviderFingerprints: nextFingerprints,
    });

    if (toFetch.length === 0) return;

    const loadingPatch: Partial<Record<LLMProvider, boolean>> = { ...get().loadingProviderModels };
    for (const item of toFetch) loadingPatch[item.provider] = true;
    set({ loadingProviderModels: loadingPatch });

    await Promise.all(
      toFetch.map(async ({ provider, fingerprint }) => {
        const models = await fetchProviderModels(provider, get().settings);
        set((state) => ({
          providerModels: { ...state.providerModels, [provider]: models },
          fetchedProviderFingerprints: {
            ...state.fetchedProviderFingerprints,
            [provider]: fingerprint,
          },
          loadingProviderModels: { ...state.loadingProviderModels, [provider]: false },
        }));
      })
    );
  },

  detectLocalCLIs: async () => {
    if (typeof window === 'undefined' || !window.gaziDesktop?.detectCLIs) return;
    if (get().isDetectingCLIs) return;
    set({ isDetectingCLIs: true });
    try {
      const detected = await window.gaziDesktop.detectCLIs();
      set((state) => {
        const nextModels = { ...state.providerModels };
        for (const id of ['codex-cli', 'agy-cli', 'claude-cli'] as const) {
          if (detected[id]?.available && detected[id].models.length > 0) {
            nextModels[id] = detected[id].models;
          } else {
            delete nextModels[id];
          }
        }
        const sanitized = sanitizeActiveProvider(state.settings, detected);
        if (sanitized.activeProvider !== state.settings.activeProvider) {
          saveSettingsToStorage(sanitized);
        }
        return {
          cliStatus: detected,
          providerModels: nextModels,
          settings: sanitized,
          isDetectingCLIs: false,
        };
      });
    } catch {
      set({ isDetectingCLIs: false });
    }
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
    if (!wsId) throw new Error('No active session.');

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
      title: summarizeTitle(prompt || anchorSnippet || 'Child branch'),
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
            ...pushNavSnapshot(prev, {
              workspaceId: wsId,
              viewMode: 'focus',
              activeThreadId: newThread.id,
              focusedTurnId: null,
            }),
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

  createBranchFromThreadHead: async (parentThreadId) => {
    const state = get();
    const wsId = state.activeWorkspaceId;
    if (!wsId) return '';

    const parentThread = state.threads.find((t) => t.id === parentThreadId);
    if (!parentThread) return '';

    const report = state.buildContextReport(parentThreadId);
    const ownTurns = report?.ownTurns ?? [];

    // Find the latest non-error turn in parentThread to fork from (if any exist)
    let forkTurn: Turn | null = null;
    for (let i = ownTurns.length - 1; i >= 0; i--) {
      const candidate = ownTurns[i];
      if (candidate.status === 'streaming' || (candidate.status === 'done' && !candidate.excludedFromContext && candidate.assistantResponse.trim())) {
        forkTurn = candidate;
        break;
      }
    }

    if (forkTurn) {
      return get().branchFromTurnAndAsk({
        parentThreadId,
        forkFromTurnId: forkTurn.id,
        forkSnapshot: forkTurn.status === 'streaming' ? forkTurn.assistantResponse : undefined,
        prompt: '',
        openMode: 'focus',
      });
    }

    // Parent thread has 0 eligible turns yet: create a clean child branch with forkFromTurnId = null
    const siblings = state.threads.filter((t) => t.parentThreadId === parentThreadId);
    const now = Date.now();
    const basePos = parentThread.position ?? { x: 310, y: 56 };
    const newThread: ThreadNode = {
      id: uid('th'),
      workspaceId: wsId,
      title: 'Child branch',
      parentThreadId,
      forkFromTurnId: null,
      colorAccent: ACCENTS[(state.threads.length + 1) % ACCENTS.length],
      position: {
        x: basePos.x + siblings.length * 400,
        y: basePos.y + 330,
      },
      hasManualPosition: false,
      createdAt: now,
      updatedAt: now,
    };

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

    if (get().activeWorkspaceId !== wsId) return newThread.id;
    set((prev) => ({
      threads: positionedThreads,
      activeThreadId: newThread.id,
      focusedTurnId: null,
      splitThreadId: null,
      viewMode: 'focus' as ViewMode,
      ...pushNavSnapshot(prev, {
        workspaceId: wsId,
        viewMode: 'focus',
        activeThreadId: newThread.id,
        focusedTurnId: null,
      }),
    }));

    await get().refreshWorkspaceMeta();
    return newThread.id;
  },

  sendPromptInThread: async (threadId, prompt, attachments) => {
    const trimmed = prompt.trim();
    const hasAttachments = Boolean(attachments && attachments.length > 0);
    if (!trimmed && !hasAttachments) return;

    const displayPrompt =
      trimmed ||
      `Analyze attached context (${attachments!.map((a) => a.name).join(', ')})`;

    const state = get();
    const thread = state.threads.find((t) => t.id === threadId);
    if (!thread) return;

    const threadTurns = state.turns
      .filter((t) => t.threadId === threadId)
      .sort((a, b) => a.index - b.index);

    const report = get().buildContextReport(threadId);
    if (!report || report.ownTurns.length !== threadTurns.length) return contextChanged();
    const settings = get().settings;
    const wsObj = state.workspaces.find((w) => w.id === thread.workspaceId);
    const provider = resolveLockedWorkspaceProvider(wsObj, state.turns, settings.activeProvider);
    const modelId = wsObj?.defaultModelId || get().getActiveModelId(provider);

    // 첫 질문이면 스레드(및 Root인 경우 좌측 대화 제목) 자동 요약 업데이트 대상 판별
    const isDefaultTitle =
      thread.title.startsWith('새 대화') ||
      thread.title.startsWith('New Chat') ||
      thread.title === 'Child branch' ||
      thread.title === 'main' ||
      thread.title === '새 독립 스레드' ||
      thread.title === '하위 분기 스레드' ||
      thread.title === '메인 스레드';

    const shouldAutoSummarizeRoot =
      threadTurns.length === 0 && thread.parentThreadId === null && isDefaultTitle;
    const initialWsTitleBeforeSend =
      get().workspaces.find((w) => w.id === thread.workspaceId)?.title ?? thread.title;

    if (threadTurns.length === 0 && isDefaultTitle) {
      if (!shouldAutoSummarizeRoot || provider === 'demo' || isCLIProvider(provider)) {
        const fallbackTitle = summarizeTitle(displayPrompt);
        await get().renameThread(threadId, fallbackTitle);
        if (thread.parentThreadId === null) {
          await get().renameWorkspace(thread.workspaceId, fallbackTitle);
        }
      }
    }

    const messages: ChatMessagePayload[] = [];
    if (settings.systemPrompt.trim()) {
      messages.push({ role: 'system', content: settings.systemPrompt.trim() });
    }

    for (const { turn } of report.effectiveTurns) {
      messages.push({
        role: 'user',
        content: formatPromptForLLM(turn.userPrompt, turn.attachments),
      });
      messages.push({ role: 'assistant', content: turn.assistantResponse });
    }
    messages.push({
      role: 'user',
      content: formatPromptForLLM(displayPrompt, attachments),
    });
    const sourceTurnIds = report.effectiveTurns.map((item) => item.turn.id);

    const now = Date.now();
    const newTurn: Turn = {
      id: uid('turn'),
      workspaceId: thread.workspaceId,
      threadId,
      index: threadTurns.length,
      kind: 'chat',
      sourceTurnIds,
      userPrompt: displayPrompt,
      ...(hasAttachments ? { attachments } : {}),
      assistantResponse: '',
      status: 'streaming',
      provider,
      modelId,
      createdAt: now,
    };

    if (!await persistedContext(report, newTurn)) return contextChanged();
    const activeEffort = wsObj?.defaultEffort || settings.reasoningEffort || 'default';
    void db.threads.update(threadId, { updatedAt: now });
    void db.workspaces.update(thread.workspaceId, {
      updatedAt: now,
      defaultProvider: provider,
      defaultModelId: modelId,
      defaultEffort: activeEffort,
    });

    set((prev) => prev.activeWorkspaceId !== thread.workspaceId ? {} : ({
      turns: [...prev.turns, newTurn],
      threads: prev.threads.map((t) => (t.id === threadId ? { ...t, updatedAt: now } : t)),
      workspaces: prev.workspaces
        .map((w) =>
          w.id === thread.workspaceId
            ? {
                ...w,
                updatedAt: now,
                defaultProvider: provider,
                defaultModelId: modelId,
                defaultEffort: activeEffort,
              }
            : w
        )
        .sort((a, b) => b.updatedAt - a.updatedAt),
    }));
    void get().refreshWorkspaceMeta();

    const controller = new AbortController();
    activeAbortControllers.set(newTurn.id, controller);

    let accumulated = '';
    let lastDbFlush = 0;
    let capturedCliSessionId: string | null = null;

    const activeWsForCwd = get().workspaces.find((w) => w.id === thread.workspaceId);
    const effectiveSshHost = activeWsForCwd?.sshHost?.trim() || undefined;
    const effectiveCliCwd =
      activeWsForCwd?.workingDir?.trim() ||
      (effectiveSshHost ? undefined : settings.cliWorkingDir.trim() || undefined);
    const cliSessionKey = effectiveSshHost ? `${provider}@${effectiveSshHost}` : provider;

    // Resolve native CLI resume/fork session while preserving GaziGUI's strict context isolation
    let cliResumeSessionId: string | undefined;
    let cliForkSessionId: string | undefined;
    if (isCLIProvider(provider)) {
      const lastEffectiveTurnId = report.effectiveTurns.at(-1)?.turn.id ?? null;
      const ownCliSession = thread.cliSessions?.[cliSessionKey];
      if (
        ownCliSession &&
        report.totalMutedTurns === 0 &&
        lastEffectiveTurnId &&
        ownCliSession.lastTurnId === lastEffectiveTurnId
      ) {
        cliResumeSessionId = ownCliSession.sessionId;
      } else if (
        threadTurns.length === 0 &&
        thread.parentThreadId &&
        thread.forkFromTurnId &&
        report.totalBlockedAfterForkTurns === 0 &&
        report.totalMutedTurns === 0 &&
        provider !== 'agy-cli'
      ) {
        const parentThread = get().threads.find((t) => t.id === thread.parentThreadId);
        const parentCliSession = parentThread?.cliSessions?.[cliSessionKey];
        if (parentCliSession && parentCliSession.lastTurnId === thread.forkFromTurnId) {
          cliForkSessionId = parentCliSession.sessionId;
        }
      }
    }

    try {
      const current = get().buildContextReport(threadId);
      if (!current || current.ownTurns.at(-1)?.id !== newTurn.id ||
          current.effectiveTurns.length !== sourceTurnIds.length ||
          current.effectiveTurns.some(({turn}, i) => turn.id !== sourceTurnIds[i])) {
        throw new Error('Conversation context changed. Please send your message again.');
      }

      await streamLLMResponse({
        provider,
        modelId,
        effort: activeEffort,
        messages,
        settings,
        contextMeta: {
          includedCount: report.totalIncludedTurns,
          blockedSiblingOrLaterCount: report.totalBlockedAfterForkTurns,
        },
        cliSession: isCLIProvider(provider)
          ? {
              cwd: effectiveCliCwd,
              sshHost: effectiveSshHost,
              resumeSessionId: cliResumeSessionId,
              forkSessionId: cliForkSessionId,
              onSessionId: (sid) => {
                capturedCliSessionId = sid;
              },
            }
          : undefined,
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
      if (!accumulated.trim()) throw new Error('Empty response received.');
      await db.turns.update(newTurn.id, {
        assistantResponse: accumulated,
        status: 'done',
      });

      if (isCLIProvider(provider) && capturedCliSessionId) {
        const latestThread = get().threads.find((t) => t.id === threadId);
        const nextCliSessions = {
          ...(latestThread?.cliSessions ?? {}),
          [cliSessionKey]: { sessionId: capturedCliSessionId, lastTurnId: newTurn.id },
        };
        await db.threads.update(threadId, { cliSessions: nextCliSessions });
        set((prev) => ({
          threads: prev.threads.map((t) =>
            t.id === threadId ? { ...t, cliSessions: nextCliSessions } : t
          ),
        }));
      }

      set((prev) => ({
        turns: prev.turns.map((t) =>
          t.id === newTurn.id ? { ...t, assistantResponse: accumulated, status: 'done' } : t
        ),
      }));

      // 메인 답변이 끝난 뒤 LLM 제목 요약 실행 (Ollama 등 단일 동시성 로컬 LLM 큐 충돌 방지)
      if (shouldAutoSummarizeRoot && provider !== 'demo' && !isCLIProvider(provider)) {
        const targetWsId = thread.workspaceId;
        void generateChatTitle({
          userPrompt: displayPrompt,
          assistantSnippet: accumulated,
          settings,
          provider,
          modelId,
        }).then(async (generated) => {
          const finalTitle = generated || summarizeTitle(displayPrompt);
          const currentWs = get().workspaces.find((w) => w.id === targetWsId);
          // 사용자가 수동으로 이름을 바꾼 경우 덮어쓰지 않음
          if (currentWs && currentWs.title !== initialWsTitleBeforeSend) return;
          await get().renameWorkspace(targetWsId, finalTitle);
          await get().renameThread(threadId, finalTitle);
        });
      }
    } catch (err) {
      const errorMessage = controller.signal.aborted ? 'Generation stopped.'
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
    if (!childThread) throw new Error('Child branch not found.');

    const report = state.buildContextReport(childThreadId);
    const childTurns = mergeInputs(report);
    if (!report || !childThread.parentThreadId || !childTurns.length) {
      throw new Error('No completed turns available to merge.');
    }
    if (!await persistedContext(report) ||
        JSON.stringify(mergeInputs(get().buildContextReport(childThreadId))) !== JSON.stringify(childTurns)) {
      throw new Error('Conversation context changed. Please regenerate the summary.');
    }
    signal.throwIfAborted();
    const wsForMerge = state.workspaces.find((w) => w.id === childThread.workspaceId);
    const mergeProvider = resolveLockedWorkspaceProvider(
      wsForMerge,
      state.turns,
      state.settings.activeProvider
    );
    const mergeModelId = wsForMerge?.defaultModelId || state.getActiveModelId(mergeProvider);
    await summarizeBranchForMerge({
      branchTurns: childTurns,
      settings: { ...state.settings, activeProvider: mergeProvider },
      modelId: mergeModelId,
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

    // Compute DFS branch identifier and color at merge time as a persistent fallback
    const wsThreads = state.threads.filter((t) => t.workspaceId === parentThread.workspaceId);
    const { identityMap } = computeWorkspaceBranchIdentities(wsThreads);
    const childIdent = identityMap.get(childThread.id);
    const childBranchName = childIdent?.name ?? 'branch';
    const childBranchColor = childIdent?.color ?? '#9b7bf7';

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
      mergedFromBranchName: childBranchName,
      mergedFromBranchColor: childBranchColor,
      userPrompt: `[Squash Merge] Key conclusions from "${childThread.title}"`,
      assistantResponse: trimmed,
      status: 'done',
      provider:
        state.workspaces.find((w) => w.id === parentThread.workspaceId)?.defaultProvider ??
        state.settings.activeProvider,
      modelId:
        state.workspaces.find((w) => w.id === parentThread.workspaceId)?.defaultModelId ??
        state.getActiveModelId(),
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
            ...pushNavSnapshot(prev, {
              workspaceId: parentThread.workspaceId,
              viewMode: prev.viewMode,
              activeThreadId: parentThread.id,
              focusedTurnId: mergeTurn.id,
            }),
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
    if (thread && thread.parentThreadId === null) {
      await get().renameWorkspace(thread.workspaceId, trimmed);
    }
  },

  renameBranch: async (threadId, customBranchName) => {
    const state = get();
    const target = state.threads.find((t) => t.id === threadId);
    if (!target) return;

    const { identityMap } = computeWorkspaceBranchIdentities(state.threads);
    const ident = identityMap.get(threadId);
    const trimmed = customBranchName.trim();
    const nextCustom =
      !trimmed || trimmed === ident?.defaultName ? undefined : trimmed;
    const resolvedName = nextCustom ?? ident?.defaultName ?? 'branch';
    const now = Date.now();

    await db.threads.update(threadId, {
      customBranchName: nextCustom,
      updatedAt: now,
    });
    await db.turns
      .where('workspaceId')
      .equals(target.workspaceId)
      .filter((turn) => turn.kind === 'merge' && turn.mergedFromThreadId === threadId)
      .modify({ mergedFromBranchName: resolvedName });

    set((prev) => ({
      renameBranchModalThreadId: null,
      threads: prev.threads.map((t) =>
        t.id === threadId ? { ...t, customBranchName: nextCustom, updatedAt: now } : t
      ),
      turns: prev.turns.map((turn) =>
        turn.kind === 'merge' && turn.mergedFromThreadId === threadId
          ? { ...turn, mergedFromBranchName: resolvedName }
          : turn
      ),
    }));
  },

  updateThreadDescription: async (threadId, description) => {
    const trimmed = description.trim();
    const nextDesc = trimmed.length > 0 ? trimmed : undefined;
    const now = Date.now();
    await db.threads.update(threadId, { description: nextDesc, updatedAt: now });
    set((prev) => ({
      threads: prev.threads.map((t) =>
        t.id === threadId ? { ...t, description: nextDesc, updatedAt: now } : t
      ),
    }));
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
  const firstLine =
    text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? '';
  let cleaned = firstLine
    .replace(/[`*_#>\[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return 'New Chat';

  // Strip common conversational filler prefixes/suffixes for cleaner immediate titles
  cleaned = cleaned
    .replace(/^(혹시|저기|안녕|안녕하세요|질문 있는데|궁금한 게 있는데|그냥)\s+/i, '')
    .replace(
      /^(can you|could you|please|how do i|how to|what is|what are|explain|tell me about)\s+/i,
      ''
    )
    .replace(
      /\s*(에\s*대해(서)?\s*)?(좀\s*)?(알려\s*줘|알려주세요|설명해\s*줘|설명해주세요|정리해\s*줘|정리해주세요|추천해\s*줘|추천해주세요|비교해\s*줘|비교해주세요|어떻게\s*해\??|뭐야\??|인가요\??|할 수 있나\??|궁금해|부탁해)\s*[?!.]*$/i,
      ''
    )
    .replace(/[?!.]+$/, '')
    .trim();

  if (!cleaned) {
    cleaned = firstLine.replace(/\s+/g, ' ').trim();
  }
  return cleaned.length > 34 ? cleaned.slice(0, 34).trimEnd() : cleaned;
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
