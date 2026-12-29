import { contextFor, mergeInputs } from './context';
import { create } from 'zustand';
import { db } from '../db';
import type {
  CLIProvider,
  ContextAttachment,
  ContextLineageReport,
  LLMProvider,
  Project,
  ProjectAgentMember,
  ProviderSettings,
  SSHServer,
  ThreadNode,
  Turn,
  ViewMode,
  Workspace,
} from '../types';
import type { ImportedCLITurn, LocalCLIInfo } from '../vite-env';
import {
  fetchProviderModels,
  generateChatTitle,
  getProviderCredentialFingerprint,
  isCLIProvider,
  isProviderConfigured,
  PROVIDER_MODELS,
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
      if (!source || source.targetThread.id === id || inputs.length !== append.sourceTurnIds?.length ||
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
  codexCliModel: 'gpt-6.3-astra',
  agyCliModel: 'gemini-4-neon',
  claudeCliModel: 'claude-sonnet',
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

export function normalizeSubModelId(
  provider: LLMProvider,
  rawModelId?: string,
  availableModels?: string[]
): string {
  if (provider === 'demo') return 'context-isolation-simulator';
  const fallback =
    (availableModels && availableModels.length > 0 ? availableModels[0] : undefined) ??
    PROVIDER_MODELS[provider].models[0];
  const trimmed = rawModelId?.trim();
  if (!trimmed || trimmed === 'default') return fallback;
  if (provider === 'claude-cli' && /^(sonnet|opus|haiku|fable)$/i.test(trimmed)) {
    return `claude-${trimmed.toLowerCase()}`;
  }
  return trimmed;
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

export function resolveThreadTarget(
  thread: ThreadNode | undefined,
  ws: Workspace | undefined,
  wsTurns: Turn[],
  settings: ProviderSettings
): {
  sshHost: string | null;
  workingDir: string | undefined;
  provider: LLMProvider;
  modelId: string;
  effort: string;
  agentLabel: string;
} {
  const sshHost =
    thread?.sshHost !== undefined
      ? thread.sshHost?.trim() || null
      : ws?.sshHost?.trim() || null;
  const workingDir =
    thread?.workingDir?.trim() ||
    ws?.workingDir?.trim() ||
    (!sshHost ? settings.cliWorkingDir.trim() || undefined : undefined);
  const provider =
    thread?.agentProvider ??
    resolveLockedWorkspaceProvider(ws, wsTurns, settings.activeProvider);
  const savedSettingModel =
    provider === 'openai'
      ? settings.openaiModel
      : provider === 'anthropic'
      ? settings.anthropicModel
      : provider === 'gemini'
      ? settings.geminiModel
      : provider === 'codex-cli'
      ? settings.codexCliModel
      : provider === 'agy-cli'
      ? settings.agyCliModel
      : provider === 'claude-cli'
      ? settings.claudeCliModel
      : 'context-isolation-simulator';
  const rawModel =
    thread?.agentModelId ||
    (ws?.defaultProvider === provider ? ws?.defaultModelId : undefined) ||
    savedSettingModel;
  const modelId = normalizeSubModelId(provider, rawModel);
  const effort =
    thread?.agentEffort || ws?.defaultEffort || settings.reasoningEffort || 'default';
  const baseLabel = PROVIDER_MODELS[provider].label;
  const agentLabel = isCLIProvider(provider)
    ? `${baseLabel} @ ${sshHost || 'This computer'}`
    : baseLabel;
  return { sshHost, workingDir, provider, modelId, effort, agentLabel };
}

export function getRootAncestorId(threadId: string, threads: ThreadNode[]): string {
  const byId = new Map(threads.map((t) => [t.id, t]));
  let cur = byId.get(threadId);
  const seen = new Set<string>();
  while (cur && cur.parentThreadId && !seen.has(cur.id)) {
    seen.add(cur.id);
    const parent = byId.get(cur.parentThreadId);
    if (!parent) break;
    cur = parent;
  }
  return cur?.id ?? threadId;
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

export type DeleteConfirmTarget =
  | { kind: 'workspace'; workspaceId: string; title: string }
  | { kind: 'thread'; threadId: string; title: string }
  | { kind: 'project'; projectId: string; title: string };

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
  projects: Project[];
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

  // Squash Merge Modal source & optional target thread ID
  mergeModalThreadId: string | null;
  mergeModalTargetThreadId: string | null;
  // Rename Branch Modal target thread ID
  renameBranchModalThreadId: string | null;
  isNewChatModalOpen: boolean;
  newChatPresetSshHost: string | null;
  newChatLockSpace: boolean;
  newChatPresetProjectId: string | null;
  projectModalState: { mode: 'create' } | { mode: 'edit'; projectId: string } | null;
  isAddSpaceModalOpen: boolean;
  cliLoginModalTarget: { provider: CLIProvider; sshHost: string | null } | null;
  resumeModalTarget: { threadId: string | null; initialQuery?: string } | null;
  deleteConfirmTarget: DeleteConfirmTarget | null;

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
  isFileExplorerOpen: boolean;

  init: () => Promise<void>;
  refreshWorkspaceMeta: () => Promise<void>;
  createWorkspace: (
    title?: string,
    initialPrompt?: string,
    opts?: {
      projectId?: string | null;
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
  updateWorkspaceModel: (workspaceId: string, modelId: string, threadId?: string | null) => Promise<void>;
  updateWorkspaceEffort: (workspaceId: string, effort: string, threadId?: string | null) => Promise<void>;
  deleteWorkspace: (workspaceId: string) => Promise<void>;
  requestDeleteWorkspace: (workspaceId: string) => void;
  requestDeleteThreadSubtree: (threadId: string) => void;
  requestDeleteProject: (projectId: string) => void;
  closeDeleteConfirm: () => void;
  confirmPendingDelete: () => Promise<void>;

  openNewChatModal: (
    presetSshHost?: string | null,
    opts?: { lockSpace?: boolean; projectId?: string | null }
  ) => void;
  closeNewChatModal: () => void;
  openCreateProjectModal: () => void;
  openEditProjectModal: (projectId: string) => void;
  closeProjectModal: () => void;
  createProject: (name: string, agents: Omit<ProjectAgentMember, 'id'>[]) => Promise<string>;
  updateProject: (
    projectId: string,
    patch: { name?: string; agents?: ProjectAgentMember[] }
  ) => Promise<void>;
  toggleProjectCollapsed: (projectId: string) => Promise<void>;
  deleteProject: (projectId: string) => Promise<void>;
  setAddSpaceModalOpen: (open: boolean) => void;
  toggleSpaceCollapsed: (spaceKey: string) => void;
  openCLILoginModal: (provider: CLIProvider, sshHost?: string | null) => void;
  closeCLILoginModal: () => void;
  openResumeModal: (threadId?: string | null, initialQuery?: string) => void;
  closeResumeModal: () => void;
  resumeCLISession: (opts: {
    targetThreadId?: string | null;
    sessionId: string;
    sessionTitle: string;
    importedTurns: ImportedCLITurn[];
  }) => Promise<void>;

  addSSHServer: (server: Omit<SSHServer, 'id' | 'createdAt'>) => void;
  removeSSHServer: (alias: string) => void;
  detectRemoteCLIsForHost: (sshHost: string) => Promise<void>;
  detectAllRemoteCLIs: () => Promise<void>;

  setViewMode: (mode: ViewMode) => void;
  enterThreadFocus: (threadId: string, turnId?: string | null) => void;
  setActiveThreadId: (threadId: string | null, turnId?: string | null) => void;
  setSplitThreadId: (threadId: string | null) => void;
  setHoveredThreadId: (threadId: string | null) => void;
  setMergeModalThreadId: (threadId: string | null, targetThreadId?: string | null) => void;
  setRenameBranchModalThreadId: (threadId: string | null) => void;

  setSettingsOpen: (open: boolean) => void;
  setSearchOpen: (open: boolean) => void;
  setContextInspectorOpen: (open: boolean, split?: boolean) => void;
  toggleRootSidebar: (open?: boolean) => void;
  toggleGitGraph: (open?: boolean) => void;
  toggleFileExplorer: (open?: boolean) => void;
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
    targetThreadId?: string | null;
    summaryText: string;
    draftSources: string[];
    followUpPrompt?: string;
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
  projects: [],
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
  mergeModalTargetThreadId: null,
  renameBranchModalThreadId: null,
  isNewChatModalOpen: false,
  newChatPresetSshHost: null,
  newChatLockSpace: false,
  newChatPresetProjectId: null,
  projectModalState: null,
  isAddSpaceModalOpen: false,
  cliLoginModalTarget: null,
  resumeModalTarget: null,
  deleteConfirmTarget: null,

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
  isFileExplorerOpen: false,

  getActiveModelId: (providerOverride) => {
    const s = get().settings;
    const p = providerOverride ?? s.activeProvider;
    const avail = get().providerModels[p];
    if (p === 'openai') return normalizeSubModelId(p, s.openaiModel, avail);
    if (p === 'anthropic') return normalizeSubModelId(p, s.anthropicModel, avail);
    if (p === 'gemini') return normalizeSubModelId(p, s.geminiModel, avail);
    if (p === 'codex-cli') return normalizeSubModelId(p, s.codexCliModel, avail);
    if (p === 'agy-cli') return normalizeSubModelId(p, s.agyCliModel, avail);
    if (p === 'claude-cli') return normalizeSubModelId(p, s.claudeCliModel, avail);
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
    const rawProjects = await db.projects.orderBy('updatedAt').reverse().toArray();
    const projects = rawProjects
      .map((p) => ({
        ...p,
        agents: Array.isArray(p.agents) ? p.agents : [],
      }))
      .filter((p) => p.agents.length > 0);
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
        const lockedModel = normalizeSubModelId(
          locked,
          turns.find((t) => t.kind !== 'merge')?.modelId ?? get().getActiveModelId(locked)
        );
        firstWs.defaultProvider = locked;
        firstWs.defaultModelId = normalizeSubModelId(locked, firstWs.defaultModelId || lockedModel);
        void db.workspaces.update(firstWs.id, {
          defaultProvider: locked,
          defaultModelId: firstWs.defaultModelId,
        });
      }
      set({
        initialized: true,
        projects,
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
        set({ initialized: true, projects, workspaces: [] });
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
    const linkedProject = opts?.projectId
      ? get().projects.find((p) => p.id === opts.projectId)
      : undefined;

    const finalTitle =
      title?.trim() ||
      (trimmedPrompt
        ? summarizeTitle(trimmedPrompt)
        : linkedProject
        ? `${linkedProject.name} ${
            get().workspaces.filter((w) => w.projectId === linkedProject.id).length + 1
          }`
        : `New Chat ${get().workspaces.length + 1}`);

    const primaryProjectAgent = linkedProject?.agents[0];
    const resolvedSshHost =
      opts?.sshHost !== undefined
        ? opts.sshHost?.trim() || null
        : primaryProjectAgent?.sshHost ?? null;
    const resolvedWorkingDir =
      opts?.workingDir !== undefined
        ? opts.workingDir.trim() || undefined
        : primaryProjectAgent?.workingDir?.trim() ||
          (!resolvedSshHost && get().settings.cliWorkingDir.trim()
            ? get().settings.cliWorkingDir.trim()
            : undefined);

    const chosenProvider =
      opts?.provider ?? primaryProjectAgent?.provider ?? get().settings.activeProvider;
    const chosenModelId = normalizeSubModelId(
      chosenProvider,
      opts?.modelId ?? primaryProjectAgent?.modelId ?? get().getActiveModelId(chosenProvider)
    );
    const chosenEffort =
      opts?.effort ??
      primaryProjectAgent?.effort ??
      get().settings.reasoningEffort ??
      'default';

    const spaceKey = resolvedSshHost || '__local__';
    const nextCollapsed = {
      ...(get().settings.collapsedSpaces ?? {}),
      ...(linkedProject ? {} : { [spaceKey]: false }),
    };

    const settingsPatch: Partial<ProviderSettings> = {
      collapsedSpaces: nextCollapsed,
      reasoningEffort: chosenEffort,
    };
    if (!linkedProject && !resolvedSshHost && resolvedWorkingDir) {
      settingsPatch.cliWorkingDir = resolvedWorkingDir;
    }
    if (opts?.provider) {
      settingsPatch.activeProvider = opts.provider;
      if (chosenModelId) {
        if (opts.provider === 'openai') settingsPatch.openaiModel = chosenModelId;
        else if (opts.provider === 'anthropic') settingsPatch.anthropicModel = chosenModelId;
        else if (opts.provider === 'gemini') settingsPatch.geminiModel = chosenModelId;
        else if (opts.provider === 'codex-cli') settingsPatch.codexCliModel = chosenModelId;
        else if (opts.provider === 'agy-cli') settingsPatch.agyCliModel = chosenModelId;
        else if (opts.provider === 'claude-cli') settingsPatch.claudeCliModel = chosenModelId;
      }
    }
    get().updateSettings(settingsPatch);

    const ws: Workspace = {
      id: uid('ws'),
      title: finalTitle,
      projectId: linkedProject?.id ?? null,
      sshHost: resolvedSshHost,
      workingDir: resolvedWorkingDir,
      defaultProvider: chosenProvider,
      defaultModelId: chosenModelId,
      defaultEffort: chosenEffort,
      createdAt: now,
      updatedAt: now,
    };

    const initialThreads: ThreadNode[] =
      linkedProject && linkedProject.agents.length > 0
        ? linkedProject.agents.map((member, idx) => ({
            id: uid('th'),
            workspaceId: ws.id,
            title: `${PROVIDER_MODELS[member.provider].label} (${
              member.sshHost || 'This computer'
            })`,
            parentThreadId: null,
            forkFromTurnId: null,
            colorAccent: ACCENTS[idx % ACCENTS.length],
            position: { x: 100 + idx * 420, y: 56 },
            hasManualPosition: false,
            sshHost: member.sshHost,
            workingDir: member.workingDir,
            agentProvider: member.provider,
            agentModelId: normalizeSubModelId(member.provider, member.modelId),
            agentEffort: member.effort || 'default',
            createdAt: now + idx,
            updatedAt: now + idx,
          }))
        : [
            {
              id: uid('th'),
              workspaceId: ws.id,
              title: finalTitle,
              parentThreadId: null,
              forkFromTurnId: null,
              colorAccent: 'emerald',
              position: { x: 310, y: 56 },
              hasManualPosition: false,
              sshHost: resolvedSshHost,
              workingDir: resolvedWorkingDir,
              agentProvider: chosenProvider,
              agentModelId: chosenModelId,
              agentEffort: chosenEffort,
              createdAt: now,
              updatedAt: now,
            },
          ];

    await db.transaction('rw', db.projects, db.workspaces, db.threads, async () => {
      await db.workspaces.add(ws);
      await db.threads.bulkAdd(initialThreads);
      if (linkedProject) {
        await db.projects.update(linkedProject.id, { collapsed: false, updatedAt: now });
      }
    });

    const primaryRoot = initialThreads[0];
    const nextViewMode: ViewMode = trimmedPrompt ? 'focus' : 'canvas';
    set((state) => ({
      projects: linkedProject
        ? state.projects.map((p) =>
            p.id === linkedProject.id ? { ...p, collapsed: false, updatedAt: now } : p
          )
        : state.projects,
      workspaces: [ws, ...state.workspaces],
      activeWorkspaceId: ws.id,
      mergeModalThreadId: null,
      mergeModalTargetThreadId: null,
      isNewChatModalOpen: false,
      newChatPresetSshHost: null,
      newChatLockSpace: false,
      newChatPresetProjectId: null,
      threads: initialThreads,
      turns: [],
      activeThreadId: primaryRoot.id,
      focusedTurnId: null,
      splitThreadId: null,
      viewMode: nextViewMode,
      ...pushNavSnapshot(state, {
        workspaceId: ws.id,
        viewMode: nextViewMode,
        activeThreadId: primaryRoot.id,
        focusedTurnId: null,
      }),
    }));

    await get().refreshWorkspaceMeta();

    if (trimmedPrompt) {
      await get().sendPromptInThread(primaryRoot.id, trimmedPrompt);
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

  updateWorkspaceModel: async (workspaceId, modelId, threadId = null) => {
    const ws = get().workspaces.find((w) => w.id === workspaceId);
    const targetThreadId = threadId ?? get().activeThreadId;
    const thread = targetThreadId ? get().threads.find((t) => t.id === targetThreadId) : undefined;
    const provider =
      thread?.agentProvider ?? ws?.defaultProvider ?? get().settings.activeProvider;
    const cleanModel = normalizeSubModelId(provider, modelId);

    if (thread) {
      const rootId = getRootAncestorId(thread.id, get().threads);
      const zoneThreadIds = get()
        .threads.filter((t) => getRootAncestorId(t.id, get().threads) === rootId)
        .map((t) => t.id);
      await Promise.all(
        zoneThreadIds.map((tid) =>
          db.threads.update(tid, { agentProvider: provider, agentModelId: cleanModel })
        )
      );
      set((state) => ({
        threads: state.threads.map((t) =>
          zoneThreadIds.includes(t.id)
            ? { ...t, agentProvider: provider, agentModelId: cleanModel }
            : t
        ),
      }));
    }

    if (!ws?.projectId || ws.defaultProvider === provider) {
      await db.workspaces.update(workspaceId, {
        defaultProvider: ws?.defaultProvider ?? provider,
        defaultModelId: cleanModel,
      });
      set((state) => ({
        workspaces: state.workspaces.map((w) =>
          w.id === workspaceId
            ? {
                ...w,
                defaultProvider: w.defaultProvider ?? provider,
                defaultModelId: cleanModel,
              }
            : w
        ),
      }));
    }

    const patch: Partial<ProviderSettings> = {};
    if (provider === 'openai') patch.openaiModel = cleanModel;
    else if (provider === 'anthropic') patch.anthropicModel = cleanModel;
    else if (provider === 'gemini') patch.geminiModel = cleanModel;
    else if (provider === 'codex-cli') patch.codexCliModel = cleanModel;
    else if (provider === 'agy-cli') patch.agyCliModel = cleanModel;
    else if (provider === 'claude-cli') patch.claudeCliModel = cleanModel;
    if (Object.keys(patch).length > 0) {
      get().updateSettings(patch);
    }
  },

  updateWorkspaceEffort: async (workspaceId, effort, threadId = null) => {
    const targetThreadId = threadId ?? get().activeThreadId;
    const thread = targetThreadId ? get().threads.find((t) => t.id === targetThreadId) : undefined;
    if (thread) {
      const rootId = getRootAncestorId(thread.id, get().threads);
      const zoneThreadIds = get()
        .threads.filter((t) => getRootAncestorId(t.id, get().threads) === rootId)
        .map((t) => t.id);
      await Promise.all(zoneThreadIds.map((tid) => db.threads.update(tid, { agentEffort: effort })));
      set((state) => ({
        threads: state.threads.map((t) =>
          zoneThreadIds.includes(t.id) ? { ...t, agentEffort: effort } : t
        ),
      }));
    }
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
  setMergeModalThreadId: (threadId, targetThreadId = null) =>
    set({
      mergeModalThreadId: threadId,
      mergeModalTargetThreadId: threadId ? targetThreadId : null,
    }),
  setRenameBranchModalThreadId: (threadId) => set({ renameBranchModalThreadId: threadId }),

  openNewChatModal: (presetSshHost = null, opts) => {
    const cleanHost = presetSshHost?.trim() || null;
    set({
      isNewChatModalOpen: true,
      newChatPresetSshHost: cleanHost,
      newChatLockSpace: Boolean(opts?.lockSpace),
      newChatPresetProjectId: opts?.projectId ?? null,
    });
    if (cleanHost) {
      if (!get().remoteCliStatus[cleanHost]) {
        void get().detectRemoteCLIsForHost(cleanHost);
      }
    } else {
      void get().detectLocalCLIs();
    }
  },
  closeNewChatModal: () =>
    set({
      isNewChatModalOpen: false,
      newChatPresetSshHost: null,
      newChatLockSpace: false,
      newChatPresetProjectId: null,
    }),
  openCreateProjectModal: () => set({ projectModalState: { mode: 'create' } }),
  openEditProjectModal: (projectId) => set({ projectModalState: { mode: 'edit', projectId } }),
  closeProjectModal: () => set({ projectModalState: null }),

  createProject: async (name, agents) => {
    const cleanName = name.trim() || 'Untitled Project';
    const now = Date.now();
    const members: ProjectAgentMember[] = agents.map((a) => ({
      id: uid('pagent'),
      sshHost: a.sshHost?.trim() || null,
      workingDir: a.workingDir?.trim() || undefined,
      provider: a.provider,
      modelId: normalizeSubModelId(a.provider, a.modelId),
      effort: a.effort || 'default',
    }));
    const project: Project = {
      id: uid('proj'),
      name: cleanName,
      agents: members,
      collapsed: false,
      createdAt: now,
      updatedAt: now,
    };
    await db.projects.add(project);
    set((state) => ({
      projects: [project, ...state.projects],
      projectModalState: null,
    }));
    await get().createWorkspace(`${cleanName} 1`, undefined, { projectId: project.id });
    return project.id;
  },

  updateProject: async (projectId, patch) => {
    const now = Date.now();
    const cleanPatch: Partial<Project> = { updatedAt: now };
    if (patch.name !== undefined) {
      const trimmed = patch.name.trim();
      if (trimmed) cleanPatch.name = trimmed;
    }
    if (patch.agents !== undefined && patch.agents.length > 0) {
      cleanPatch.agents = patch.agents.map((a) => ({
        ...a,
        id: a.id || uid('pagent'),
        sshHost: a.sshHost?.trim() || null,
        workingDir: a.workingDir?.trim() || undefined,
        modelId: normalizeSubModelId(a.provider, a.modelId),
        effort: a.effort || 'default',
      }));
    }
    await db.projects.update(projectId, cleanPatch);
    set((state) => ({
      projects: state.projects.map((p) => (p.id === projectId ? { ...p, ...cleanPatch } : p)),
      projectModalState: null,
    }));
  },

  toggleProjectCollapsed: async (projectId) => {
    const proj = get().projects.find((p) => p.id === projectId);
    if (!proj) return;
    const collapsed = !proj.collapsed;
    await db.projects.update(projectId, { collapsed });
    set((state) => ({
      projects: state.projects.map((p) => (p.id === projectId ? { ...p, collapsed } : p)),
    }));
  },

  deleteProject: async (projectId) => {
    const projectWsIds = get()
      .workspaces.filter((w) => w.projectId === projectId)
      .map((w) => w.id);
    await db.transaction('rw', db.projects, db.workspaces, db.threads, db.turns, async () => {
      await db.projects.delete(projectId);
      for (const wsId of projectWsIds) {
        await db.turns.where('workspaceId').equals(wsId).delete();
        await db.threads.where('workspaceId').equals(wsId).delete();
        await db.workspaces.delete(wsId);
      }
    });
    const remaining = get().workspaces.filter((w) => w.projectId !== projectId);
    set((state) => ({
      projects: state.projects.filter((p) => p.id !== projectId),
      workspaces: remaining,
    }));
    await get().refreshWorkspaceMeta();
    const activeWsId = get().activeWorkspaceId;
    if (activeWsId && projectWsIds.includes(activeWsId)) {
      if (remaining.length > 0) {
        await get().selectWorkspace(remaining[0].id);
      } else {
        await get().createWorkspace('New Chat');
      }
    }
  },
  setAddSpaceModalOpen: (open) => set({ isAddSpaceModalOpen: open }),
  openCLILoginModal: (provider, sshHost = null) =>
    set({
      cliLoginModalTarget: {
        provider,
        sshHost: sshHost?.trim() || null,
      },
    }),
  closeCLILoginModal: () => set({ cliLoginModalTarget: null }),
  openResumeModal: (threadId = null, initialQuery) =>
    set({
      resumeModalTarget: {
        threadId: threadId ?? get().activeThreadId,
        ...(initialQuery?.trim() ? { initialQuery: initialQuery.trim() } : {}),
      },
    }),
  closeResumeModal: () => set({ resumeModalTarget: null }),

  resumeCLISession: async ({ targetThreadId, sessionId, sessionTitle, importedTurns }) => {
    const cleanSessionId = sessionId.trim();
    if (!cleanSessionId) return;

    const state = get();
    const activeWs = state.workspaces.find((w) => w.id === state.activeWorkspaceId);
    const resolvedThreadId = targetThreadId ?? state.activeThreadId;
    const targetThread =
      (resolvedThreadId ? state.threads.find((t) => t.id === resolvedThreadId) : undefined) ??
      state.threads.find((t) => t.parentThreadId === null) ??
      state.threads[0];

    const threadTarget = resolveThreadTarget(targetThread, activeWs, state.turns, state.settings);
    if (!isCLIProvider(threadTarget.provider)) return;

    const provider = threadTarget.provider;
    const modelId = threadTarget.modelId;
    const effort = threadTarget.effort;
    const sshHost = threadTarget.sshHost;
    const workingDir = threadTarget.workingDir;
    const cliSessionKey = sshHost ? `${provider}@${sshHost}` : provider;

    const existingOwnTurns = targetThread
      ? state.turns.filter((t) => t.threadId === targetThread.id)
      : [];

    // If this exact session is already attached to the current non-empty thread, simply focus it
    if (
      targetThread &&
      existingOwnTurns.length > 0 &&
      targetThread.cliSessions?.[cliSessionKey]?.sessionId === cleanSessionId
    ) {
      const latestTurnId = existingOwnTurns[existingOwnTurns.length - 1]?.id ?? null;
      set((prev) => ({
        resumeModalTarget: null,
        activeThreadId: targetThread.id,
        focusedTurnId: latestTurnId,
        viewMode: 'focus',
        ...(prev.activeWorkspaceId
          ? pushNavSnapshot(prev, {
              workspaceId: prev.activeWorkspaceId,
              viewMode: 'focus',
              activeThreadId: targetThread.id,
              focusedTurnId: latestTurnId,
            })
          : {}),
      }));
      return;
    }

    const validImported = importedTurns.filter(
      (item) => item.userPrompt.trim().length > 0 || item.assistantResponse.trim().length > 0
    );
    const now = Date.now();
    const cleanTitle =
      sessionTitle.trim() ||
      summarizeTitle(validImported[0]?.userPrompt || `Resumed ${cleanSessionId.slice(0, 8)}`);

    const buildTurnsForTarget = (wsId: string, thId: string): Turn[] => {
      const built: Turn[] = [];
      for (let i = 0; i < validImported.length; i++) {
        const item = validImported[i];
        const sourceIds = built.map((b) => b.id);
        const ts =
          typeof item.createdAt === 'number' && Number.isFinite(item.createdAt)
            ? item.createdAt
            : now - (validImported.length - i) * 1000;
        built.push({
          id: uid('turn'),
          workspaceId: wsId,
          threadId: thId,
          index: i,
          kind: 'chat',
          sourceTurnIds: sourceIds,
          userPrompt: item.userPrompt.trim() || 'Continued conversation',
          assistantResponse: item.assistantResponse.trim() || 'Session restored from CLI.',
          status: 'done',
          provider,
          modelId,
          createdAt: ts,
        });
      }
      return built;
    };

    // Case 1: Current root thread / lane is empty -> populate directly in place
    if (targetThread && targetThread.parentThreadId === null && existingOwnTurns.length === 0) {
      const builtTurns = buildTurnsForTarget(targetThread.workspaceId, targetThread.id);
      const lastTurnId =
        builtTurns.length > 0 ? builtTurns[builtTurns.length - 1].id : '__resumed_root__';
      const nextCliSessions = {
        ...(targetThread.cliSessions ?? {}),
        [cliSessionKey]: { sessionId: cleanSessionId, lastTurnId },
      };
      const isMultiRootProject =
        Boolean(activeWs?.projectId) &&
        state.threads.filter((t) => t.parentThreadId === null).length > 1;
      const nextThreadTitle = isMultiRootProject ? targetThread.title : cleanTitle;

      await db.transaction('rw', db.workspaces, db.threads, db.turns, async () => {
        if (builtTurns.length > 0) {
          await db.turns.bulkAdd(builtTurns);
        }
        await db.threads.update(targetThread.id, {
          title: nextThreadTitle,
          cliSessions: nextCliSessions,
          agentProvider: provider,
          agentModelId: modelId,
          agentEffort: effort,
          updatedAt: now,
        });
        await db.workspaces.update(targetThread.workspaceId, {
          ...(!isMultiRootProject ? { title: cleanTitle } : {}),
          updatedAt: now,
        });
      });

      const lastFocusId = builtTurns.length > 0 ? builtTurns[builtTurns.length - 1].id : null;
      set((prev) => ({
        resumeModalTarget: null,
        turns: [...prev.turns, ...builtTurns],
        threads: prev.threads.map((t) =>
          t.id === targetThread.id
            ? {
                ...t,
                title: nextThreadTitle,
                cliSessions: nextCliSessions,
                agentProvider: provider,
                agentModelId: modelId,
                agentEffort: effort,
                updatedAt: now,
              }
            : t
        ),
        workspaces: prev.workspaces
          .map((w) =>
            w.id === targetThread.workspaceId
              ? {
                  ...w,
                  ...(!isMultiRootProject ? { title: cleanTitle } : {}),
                  updatedAt: now,
                }
              : w
          )
          .sort((a, b) => b.updatedAt - a.updatedAt),
        activeThreadId: targetThread.id,
        focusedTurnId: lastFocusId,
        splitThreadId: null,
        viewMode: 'focus',
        ...pushNavSnapshot(prev, {
          workspaceId: targetThread.workspaceId,
          viewMode: 'focus',
          activeThreadId: targetThread.id,
          focusedTurnId: lastFocusId,
        }),
      }));

      await get().refreshWorkspaceMeta();
      return;
    }

    // Case 2: Current thread already has turns (or is a child branch) -> open in a clean new chat in the same Space/Project & workspace
    const linkedProject = activeWs?.projectId
      ? state.projects.find((p) => p.id === activeWs.projectId)
      : undefined;

    const newWs: Workspace = {
      id: uid('ws'),
      title: cleanTitle,
      projectId: linkedProject?.id ?? null,
      sshHost,
      workingDir,
      defaultProvider: provider,
      defaultModelId: modelId,
      defaultEffort: effort,
      createdAt: now,
      updatedAt: now,
    };

    let initialThreads: ThreadNode[];
    let resumedRootId: string;

    if (linkedProject && linkedProject.agents.length > 0) {
      initialThreads = linkedProject.agents.map((member, idx) => ({
        id: uid('th'),
        workspaceId: newWs.id,
        title: `${PROVIDER_MODELS[member.provider].label} (${
          member.sshHost || 'This computer'
        })`,
        parentThreadId: null,
        forkFromTurnId: null,
        colorAccent: ACCENTS[idx % ACCENTS.length],
        position: { x: 100 + idx * 420, y: 56 },
        hasManualPosition: false,
        sshHost: member.sshHost,
        workingDir: member.workingDir,
        agentProvider: member.provider,
        agentModelId: normalizeSubModelId(member.provider, member.modelId),
        agentEffort: member.effort || 'default',
        createdAt: now + idx,
        updatedAt: now + idx,
      }));
      const matchThread =
        initialThreads.find(
          (t) =>
            t.agentProvider === provider &&
            (t.sshHost || null) === (sshHost || null) &&
            (t.workingDir || '') === (workingDir || '')
        ) ??
        initialThreads.find(
          (t) => t.agentProvider === provider && (t.sshHost || null) === (sshHost || null)
        ) ??
        initialThreads[0];
      resumedRootId = matchThread.id;
    } else {
      const singleRoot: ThreadNode = {
        id: uid('th'),
        workspaceId: newWs.id,
        title: cleanTitle,
        parentThreadId: null,
        forkFromTurnId: null,
        colorAccent: 'emerald',
        position: { x: 310, y: 56 },
        hasManualPosition: false,
        sshHost,
        workingDir,
        agentProvider: provider,
        agentModelId: modelId,
        agentEffort: effort,
        createdAt: now,
        updatedAt: now,
      };
      initialThreads = [singleRoot];
      resumedRootId = singleRoot.id;
    }

    const builtTurns = buildTurnsForTarget(newWs.id, resumedRootId);
    const lastTurnId =
      builtTurns.length > 0 ? builtTurns[builtTurns.length - 1].id : '__resumed_root__';

    initialThreads = initialThreads.map((t) =>
      t.id === resumedRootId
        ? {
            ...t,
            agentModelId: modelId,
            agentEffort: effort,
            cliSessions: {
              [cliSessionKey]: { sessionId: cleanSessionId, lastTurnId },
            },
          }
        : t
    );

    await db.transaction('rw', db.projects, db.workspaces, db.threads, db.turns, async () => {
      await db.workspaces.add(newWs);
      await db.threads.bulkAdd(initialThreads);
      if (builtTurns.length > 0) {
        await db.turns.bulkAdd(builtTurns);
      }
      if (linkedProject) {
        await db.projects.update(linkedProject.id, { collapsed: false, updatedAt: now });
      }
    });

    const lastFocusId = builtTurns.length > 0 ? builtTurns[builtTurns.length - 1].id : null;
    set((prev) => ({
      resumeModalTarget: null,
      projects: linkedProject
        ? prev.projects.map((p) =>
            p.id === linkedProject.id ? { ...p, collapsed: false, updatedAt: now } : p
          )
        : prev.projects,
      workspaces: [newWs, ...prev.workspaces],
      activeWorkspaceId: newWs.id,
      threads: initialThreads,
      turns: builtTurns,
      activeThreadId: resumedRootId,
      focusedTurnId: lastFocusId,
      splitThreadId: null,
      viewMode: 'focus',
      ...pushNavSnapshot(prev, {
        workspaceId: newWs.id,
        viewMode: 'focus',
        activeThreadId: resumedRootId,
        focusedTurnId: lastFocusId,
      }),
    }));

    await get().refreshWorkspaceMeta();
  },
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
  toggleFileExplorer: (open) =>
    set((s) => ({ isFileExplorerOpen: open ?? !s.isFileExplorerOpen })),

  requestDeleteWorkspace: (workspaceId) => {
    const ws = get().workspaces.find((w) => w.id === workspaceId);
    if (!ws) return;
    set({
      deleteConfirmTarget: {
        kind: 'workspace',
        workspaceId: ws.id,
        title: ws.title,
      },
    });
  },

  requestDeleteThreadSubtree: (threadId) => {
    const target = get().threads.find((t) => t.id === threadId);
    if (!target) return;
    if (target.parentThreadId === null) {
      const rootCount = get().threads.filter((t) => t.parentThreadId === null).length;
      if (rootCount > 1) return;
      get().requestDeleteWorkspace(target.workspaceId);
      return;
    }
    const { identityMap } = computeWorkspaceBranchIdentities(get().threads);
    const branchLabel = identityMap.get(threadId)?.name ?? target.title;
    set({
      deleteConfirmTarget: {
        kind: 'thread',
        threadId: target.id,
        title: branchLabel,
      },
    });
  },

  requestDeleteProject: (projectId) => {
    const proj = get().projects.find((p) => p.id === projectId);
    if (!proj) return;
    set({
      deleteConfirmTarget: {
        kind: 'project',
        projectId: proj.id,
        title: proj.name,
      },
    });
  },

  closeDeleteConfirm: () => set({ deleteConfirmTarget: null }),

  confirmPendingDelete: async () => {
    const pending = get().deleteConfirmTarget;
    if (!pending) return;
    set({ deleteConfirmTarget: null });
    if (pending.kind === 'workspace') {
      await get().deleteWorkspace(pending.workspaceId);
    } else if (pending.kind === 'thread') {
      await get().deleteThreadSubtree(pending.threadId);
    } else if (pending.kind === 'project') {
      await get().deleteProject(pending.projectId);
    }
  },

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

    const wsForFork = state.workspaces.find((w) => w.id === wsId);
    const parentTarget = resolveThreadTarget(parentThread, wsForFork, state.turns, state.settings);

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
      sshHost: parentTarget.sshHost,
      workingDir: parentTarget.workingDir,
      agentProvider: parentTarget.provider,
      agentModelId: parentTarget.modelId,
      agentEffort: parentTarget.effort,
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

    // Parent thread has 0 eligible turns yet: create a clean child branch within the same agent zone
    const siblings = state.threads.filter((t) => t.parentThreadId === parentThreadId);
    const now = Date.now();
    const basePos = parentThread.position ?? { x: 310, y: 56 };
    const wsForHead = state.workspaces.find((w) => w.id === wsId);
    const parentTarget = resolveThreadTarget(parentThread, wsForHead, state.turns, state.settings);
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
      sshHost: parentTarget.sshHost,
      workingDir: parentTarget.workingDir,
      agentProvider: parentTarget.provider,
      agentModelId: parentTarget.modelId,
      agentEffort: parentTarget.effort,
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
    const threadTarget = resolveThreadTarget(thread, wsObj, state.turns, settings);
    const provider = threadTarget.provider;
    const modelId = threadTarget.modelId;

    const isMultiAgentProjectWs = Boolean(
      wsObj?.projectId && state.threads.filter((t) => t.parentThreadId === null).length > 1
    );

    // 첫 질문이면 스레드(및 단일 에이전트 대화인 경우 좌측 대화 제목) 자동 요약 업데이트 대상 판별
    const isDefaultTitle =
      thread.title.startsWith('새 대화') ||
      thread.title.startsWith('New Chat') ||
      thread.title === 'Child branch' ||
      thread.title === 'main' ||
      thread.title.includes('(') ||
      thread.title === '새 독립 스레드' ||
      thread.title === '하위 분기 스레드' ||
      thread.title === '메인 스레드';

    const shouldAutoSummarizeRoot =
      !isMultiAgentProjectWs &&
      threadTurns.length === 0 &&
      thread.parentThreadId === null &&
      isDefaultTitle;
    const initialWsTitleBeforeSend =
      get().workspaces.find((w) => w.id === thread.workspaceId)?.title ?? thread.title;

    if (threadTurns.length === 0 && isDefaultTitle) {
      if (!shouldAutoSummarizeRoot || provider === 'demo' || isCLIProvider(provider)) {
        const fallbackTitle = summarizeTitle(displayPrompt);
        await db.threads.update(threadId, { title: fallbackTitle });
        set((prev) => ({
          threads: prev.threads.map((t) =>
            t.id === threadId ? { ...t, title: fallbackTitle } : t
          ),
        }));
        if (!isMultiAgentProjectWs && thread.parentThreadId === null) {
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
    const activeEffort = threadTarget.effort;
    void db.threads.update(threadId, {
      updatedAt: now,
      agentProvider: provider,
      agentModelId: modelId,
      agentEffort: activeEffort,
    });
    void db.workspaces.update(thread.workspaceId, {
      updatedAt: now,
      ...(!isMultiAgentProjectWs
        ? {
            defaultProvider: provider,
            defaultModelId: modelId,
            defaultEffort: activeEffort,
          }
        : {}),
    });

    set((prev) => prev.activeWorkspaceId !== thread.workspaceId ? {} : ({
      turns: [...prev.turns, newTurn],
      threads: prev.threads.map((t) =>
        t.id === threadId
          ? {
              ...t,
              updatedAt: now,
              agentProvider: provider,
              agentModelId: modelId,
              agentEffort: activeEffort,
            }
          : t
      ),
      workspaces: prev.workspaces
        .map((w) =>
          w.id === thread.workspaceId
            ? {
                ...w,
                updatedAt: now,
                ...(!isMultiAgentProjectWs
                  ? {
                      defaultProvider: provider,
                      defaultModelId: modelId,
                      defaultEffort: activeEffort,
                    }
                  : {}),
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

    const effectiveSshHost = threadTarget.sshHost ?? undefined;
    const effectiveCliCwd = threadTarget.workingDir;
    const cliSessionKey = effectiveSshHost ? `${provider}@${effectiveSshHost}` : provider;

    // Resolve native CLI resume/fork session while injecting any newly merged cross-server summaries
    let cliResumeSessionId: string | undefined;
    let cliForkSessionId: string | undefined;
    let pendingMergedBlocks: string[] | undefined;
    if (isCLIProvider(provider)) {
      const ownCliSession = thread.cliSessions?.[cliSessionKey];
      if (ownCliSession && report.totalMutedTurns === 0) {
        if (ownCliSession.lastTurnId === '__resumed_root__') {
          if (report.effectiveTurns.every((item) => item.turn.kind === 'merge')) {
            cliResumeSessionId = ownCliSession.sessionId;
            if (report.effectiveTurns.length > 0) {
              pendingMergedBlocks = report.effectiveTurns.map(({ turn: mTurn }) => {
                const fromTag = [
                  mTurn.mergedFromBranchName || mTurn.mergedFromTitle || 'branch',
                  mTurn.mergedFromAgentLabel ? `(${mTurn.mergedFromAgentLabel})` : '',
                ]
                  .filter(Boolean)
                  .join(' ');
                return `--- Merged from ${fromTag} ---\n${mTurn.assistantResponse}`;
              });
            }
          }
        } else {
          const lastIdx = report.effectiveTurns.findIndex(
            (item) => item.turn.id === ownCliSession.lastTurnId
          );
          if (lastIdx >= 0) {
            const trailingItems = report.effectiveTurns.slice(lastIdx + 1);
            if (trailingItems.every((item) => item.turn.kind === 'merge')) {
              cliResumeSessionId = ownCliSession.sessionId;
              if (trailingItems.length > 0) {
                pendingMergedBlocks = trailingItems.map(({ turn: mTurn }) => {
                  const fromTag = [
                    mTurn.mergedFromBranchName || mTurn.mergedFromTitle || 'branch',
                    mTurn.mergedFromAgentLabel ? `(${mTurn.mergedFromAgentLabel})` : '',
                  ]
                    .filter(Boolean)
                    .join(' ');
                  return `--- Merged from ${fromTag} ---\n${mTurn.assistantResponse}`;
                });
              }
            }
          }
        }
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
              pendingMergedBlocks,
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
    if (!childThread) throw new Error('Source branch not found.');

    const report = state.buildContextReport(childThreadId);
    const childTurns = mergeInputs(report);
    if (!report || !childTurns.length) {
      throw new Error('No completed turns available to merge.');
    }
    if (!await persistedContext(report) ||
        JSON.stringify(mergeInputs(get().buildContextReport(childThreadId))) !== JSON.stringify(childTurns)) {
      throw new Error('Conversation context changed. Please regenerate the summary.');
    }
    signal.throwIfAborted();
    const wsForMerge = state.workspaces.find((w) => w.id === childThread.workspaceId);
    const sourceTarget = resolveThreadTarget(
      childThread,
      wsForMerge,
      state.turns,
      state.settings
    );
    await summarizeBranchForMerge({
      branchTurns: childTurns,
      settings: state.settings,
      provider: sourceTarget.provider,
      modelId: sourceTarget.modelId,
      cliSession: isCLIProvider(sourceTarget.provider)
        ? {
            sshHost: sourceTarget.sshHost ?? undefined,
            cwd: sourceTarget.workingDir,
          }
        : undefined,
      signal,
      onDelta,
    });
  },

  commitSquashMerge: async ({
    childThreadId,
    targetThreadId,
    summaryText,
    draftSources,
    followUpPrompt,
    navigateToParent = true,
  }) => {
    const trimmed = summaryText.trim();
    if (!trimmed) return;

    const state = get();
    const childThread = state.threads.find((t) => t.id === childThreadId);
    if (!childThread) return;

    const destId = targetThreadId ?? childThread.parentThreadId;
    if (!destId || destId === childThread.id) return;

    const parentThread = state.threads.find((t) => t.id === destId);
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

    const wsObj = state.workspaces.find((w) => w.id === parentThread.workspaceId);
    const sourceTarget = resolveThreadTarget(childThread, wsObj, state.turns, state.settings);
    const destTarget = resolveThreadTarget(parentThread, wsObj, state.turns, state.settings);
    const isSameZoneDirectParent = childThread.parentThreadId === parentThread.id;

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
      mergedFromAgentLabel: sourceTarget.agentLabel,
      userPrompt: `[Squash Merge] Key conclusions from "${childBranchName}" (${sourceTarget.agentLabel})`,
      assistantResponse: trimmed,
      status: 'done',
      provider: destTarget.provider,
      modelId: destTarget.modelId,
      createdAt: now,
    };

    if (!await persistedContext(parent, mergeTurn)) return contextChanged();
    await db.threads.update(parentThread.id, { updatedAt: now });
    if (isSameZoneDirectParent) {
      await db.threads.update(childThread.id, { collapsedOnCanvas: true });
    }
    await db.workspaces.update(parentThread.workspaceId, { updatedAt: now });

    if (get().activeWorkspaceId !== parentThread.workspaceId) return;
    const nextMode: ViewMode =
      followUpPrompt !== undefined ? 'focus' : get().viewMode;

    set((prev) => ({
      turns: [...prev.turns, mergeTurn],
      threads: prev.threads.map((t) =>
        t.id === parentThread.id
          ? { ...t, updatedAt: now }
          : isSameZoneDirectParent && t.id === childThread.id
          ? { ...t, collapsedOnCanvas: true }
          : t
      ),
      mergeModalThreadId: null,
      mergeModalTargetThreadId: null,
      ...(navigateToParent
        ? {
            viewMode: nextMode,
            activeThreadId: parentThread.id,
            focusedTurnId: mergeTurn.id,
            splitThreadId:
              prev.splitThreadId === childThread.id ? null : prev.splitThreadId,
            ...pushNavSnapshot(prev, {
              workspaceId: parentThread.workspaceId,
              viewMode: nextMode,
              activeThreadId: parentThread.id,
              focusedTurnId: mergeTurn.id,
            }),
          }
        : {}),
    }));

    void get().refreshWorkspaceMeta();

    if (followUpPrompt !== undefined) {
      const dispatchText =
        followUpPrompt.trim() ||
        `Review the merged conclusions from ${childBranchName} (${sourceTarget.agentLabel}) and continue based on them.`;
      await get().sendPromptInThread(parentThread.id, dispatchText);
    }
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
      const rootCount = get().threads.filter((t) => t.parentThreadId === null).length;
      if (rootCount <= 1) {
        await get().renameWorkspace(thread.workspaceId, trimmed);
      }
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

    // Root 스레드를 삭제하려는 경우: 멀티 에이전트 Project 캔버스라면 개별 에이전트 레인 삭제 대신 전체 워크스페이스 삭제 방지
    if (target.parentThreadId === null) {
      const rootCount = get().threads.filter((t) => t.parentThreadId === null).length;
      if (rootCount > 1) return;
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
    if (ws.projectId) continue;
    const wsThreads = await db.threads.where('workspaceId').equals(ws.id).sortBy('createdAt');
    const roots = wsThreads.filter((t) => t.parentThreadId === null);
    if (roots.length <= 1) continue;
    // Also skip if roots represent distinct multi-agent zones
    if (roots.some((r) => Boolean(r.agentProvider))) continue;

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
