import { canUndoMergeTurn, contextFor, mergeInputs, mergeInputsForTarget, nativeSessionFor } from './context.ts';
import {
  applyCredentialsDraft,
  classifyEndpointBaseUrl,
  discardPendingLegacyCredentials,
  getApprovedKeylessLocalEndpoints,
  getCredentialStorageStatus,
  getEndpointStatus,
  getPendingLegacyCredentialNotice,
  getProviderBaseUrl,
  isCorruptedCredentialStorePreserved,
  loadCredentials,
  normalizeEndpointBaseUrl,
  scrubPlaintextKeysFromLocalStorage,
  SETTINGS_STORAGE_KEY,
  type PendingLegacyCredentialNotice,
} from '../llm/credentials.ts';
import { create } from 'zustand';
import { db } from '../db.ts';
import type {
  AgentOptionQuestion,
  AgentWorkStep,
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
} from '../types.ts';
import type {
  AppUpdateCheckResult,
  AppUpdateProgressEvent,
  CredentialSaveResult,
  ImportedCLITurn,
  LocalCLIInfo,
} from '../vite-env';
import {
  fetchProviderModels,
  generateChatTitle,
  isCLIProvider,
  isProviderConfigured,
  PROVIDER_MODELS,
  streamLLMResponse,
  summarizeBranchForMerge,
  type ChatMessagePayload,
} from '../llm/streaming.ts';
import { computeAutoLayout } from '../utils/layout.ts';
import { computeWorkspaceBranchIdentities } from '../utils/branchIdentity.ts';
import { redactSensitiveText } from '../utils/redact.ts';
import { createSmoothStreamPacer } from '../utils/streamPacer.ts';
import { resolveTurnOptionDisplay } from '../utils/agentOptions.ts';
import { extractInlineThinkTag } from '../utils/thinking.ts';

function sameThreadBinding(a: ThreadNode, b: ThreadNode) {
  return a.id === b.id && a.workspaceId === b.workspaceId &&
    a.sshHost === b.sshHost && a.workingDir === b.workingDir &&
    a.agentProvider === b.agentProvider && a.agentModelId === b.agentModelId &&
    a.agentEffort === b.agentEffort && a.forkSnapshot === b.forkSnapshot &&
    a.forkFromTurnId === b.forkFromTurnId && a.anchorSnippet === b.anchorSnippet &&
    JSON.stringify(a.cliSessions) === JSON.stringify(b.cliSessions);
}

function sameInputs(actual: Turn[], expected: Turn[]) {
  return actual.length === expected.length && actual.every((turn, i) => {
    const source = expected[i];
    return turn.id === source.id && turn.kind === source.kind &&
      turn.userPrompt === source.userPrompt && turn.assistantResponse === source.assistantResponse &&
      formatPromptForLLM('', turn.attachments) === formatPromptForLLM('', source.attachments);
  });
}

function inactiveSessions(thread: ThreadNode) {
  if (!thread.cliSessions) return undefined;
  // Keep the owner visible to /resume in other tabs while this command runs,
  // but remove its eligibility for automatic continuation or a native fork.
  return Object.fromEntries(Object.entries(thread.cliSessions).map(([key, session]) =>
    [key, {...session, contextTurnIds: undefined}]));
}

interface PersistedMergeValidationOpts {
  sourceTurnId?: string | null;
  targetReportThreadId?: string;
  targetTurnId?: string | null;
  crossZone?: boolean;
  newMergeBranch?: ThreadNode;
}

// Compare the exact model inputs with IndexedDB before dispatch. Other tabs may
// have muted a source or appended a turn since this workspace was loaded.
async function persistedContext(
  report: ContextLineageReport,
  append?: Turn,
  expectedMerge?: Turn[],
  mergeOpts?: PersistedMergeValidationOpts
) {
  const {workspaceId, id} = report.targetThread;
  return db.transaction('rw', db.threads, db.turns, async () => {
    const [threads, turns] = await Promise.all([
      db.threads.where('workspaceId').equals(workspaceId).toArray(),
      db.turns.where('workspaceId').equals(workspaceId).toArray(),
    ]);
    const current = contextFor(workspaceId, threads, turns, id);
    if (!current || !sameThreadBinding(current.targetThread, report.targetThread) ||
        current.ownTurns.length !== report.ownTurns.length ||
        current.inheritedSegments.length !== report.inheritedSegments.length ||
        current.inheritedSegments.some(({thread}, index) =>
          !sameThreadBinding(thread, report.inheritedSegments[index].thread)) ||
        !sameInputs(current.effectiveTurns.map(t => t.turn), report.effectiveTurns.map(t => t.turn))) return false;
    if (append && current.ownTurns.some(t => t.status === 'streaming')) return false;
    if (append?.kind === 'merge') {
      const source = contextFor(workspaceId, threads, turns, append.mergedFromThreadId ?? '');
      const targetForInputs = contextFor(
        workspaceId,
        threads,
        turns,
        mergeOpts?.targetReportThreadId ?? id
      );
      const inputs = mergeInputsForTarget(source, targetForInputs, mergeOpts);
      if (!source || !targetForInputs || !expectedMerge ||
          !sameInputs(inputs, expectedMerge)) return false;
      if (mergeOpts?.newMergeBranch) {
        const nb = mergeOpts.newMergeBranch;
        if (nb.parentThreadId !== id || !nb.forkFromTurnId) return false;
        const anchor = current.ownTurns.find(t => t.id === nb.forkFromTurnId);
        if (!anchor || anchor.status === 'streaming') return false;
        await db.threads.add(nb);
        await db.turns.add(append);
        return true;
      }
      if (source.targetThread.id === id) return false;
    }
    if (append) {
      await db.turns.add(append);
      // A failed/cancelled native command can already have changed its CLI history.
      // Only the successful completion below may publish the new binding.
      if (append.kind === 'chat' && isCLIProvider(append.provider)) {
        await db.threads.update(id, {cliSessions: inactiveSessions(current.targetThread)});
      }
    }
    return true;
  });
}

function contextChanged() {
  window.alert('Conversation context changed in another tab. Please reload and try again.');
}

const DEFAULT_SETTINGS: ProviderSettings = {
  theme: 'light',
  activeProvider: 'demo',
  reasoningEffort: 'default',
  openaiApiKey: '',
  openaiBaseUrl:
    (import.meta.env?.VITE_OPENAI_BASE_URL as string | undefined)?.trim() ||
    'https://api.openai.com/v1',
  openaiModel: 'gpt-4.1-mini',
  anthropicApiKey: '',
  anthropicModel: 'claude-sonnet-4-20250514',
  geminiApiKey: '',
  geminiModel: 'gemini-2.5-flash',
  codexCliModel: 'gpt-6.3-astra',
  agyCliModel: 'gemini-4-neon',
  claudeCliModel: 'claude-sonnet',
  cliWorkingDir: '',
  sshServers: [],
  collapsedSpaces: {},
  rootSidebarWidth: 272,
  approvedLocalEndpoints: [],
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

function publicSettings({openaiApiKey, anthropicApiKey, geminiApiKey, ...settings}: ProviderSettings) {
  return settings;
}

function loadSettings(): ProviderSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    return { ...DEFAULT_SETTINGS, ...publicSettings(JSON.parse(raw)) };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

let credentialsLoaded = false;
function saveSettingsToStorage(settings: ProviderSettings) {
  // Avoid overwriting legacy keys until the credentials backend has migrated them.
  if (!credentialsLoaded) return;
  try {
    const clean = publicSettings(settings) as Record<string, unknown>;
    const pending = getPendingLegacyCredentialNotice();
    if (pending) {
      const existingRaw = localStorage.getItem(SETTINGS_STORAGE_KEY);
      if (existingRaw) {
        const existingObj = JSON.parse(existingRaw) as Record<string, unknown>;
        for (const field of ['openaiApiKey', 'anthropicApiKey', 'geminiApiKey'] as const) {
          if (typeof existingObj[field] === 'string' && existingObj[field]) {
            clean[field] = existingObj[field];
          }
        }
      }
    }
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(clean));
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
  // Project lanes have independent folders. A blank remote lane must not
  // inherit another server's path, or use a subsequently changed local default.
  const workingDir = thread?.workingDir?.trim() ||
    (ws?.projectId && thread ? undefined : ws?.workingDir?.trim()) ||
    (!ws && !thread && !sshHost ? settings.cliWorkingDir.trim() || undefined : undefined);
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

const activeRuns = new Map<string, { controller: AbortController; threadId: string; workspaceId: string }>();
function stopMatchingRuns(matches: (run: {threadId: string; workspaceId: string}) => boolean) {
  for (const run of activeRuns.values()) if (matches(run)) run.controller.abort();
}

const runLock = (threadId: string) => 'gazi:run:' + threadId;
async function withRunLock(threadId: string, run: () => Promise<void>) {
  if (!globalThis.navigator?.locks) return run();
  await navigator.locks.request(runLock(threadId), {ifAvailable: true}, async lock => {
    if (!lock) return contextChanged();
    await run();
  });
}
let initPromise: Promise<void> | null = null;
const apiProviders = ['openai', 'anthropic', 'gemini'] as const;
const modelRequests = new Map<
  LLMProvider,
  { token: symbol; endpointKey: string; controller: AbortController }
>();

function cancelModelRequests(providers: readonly LLMProvider[]) {
  for (const provider of providers) {
    const active = modelRequests.get(provider);
    if (active) {
      active.controller.abort();
      modelRequests.delete(provider);
    }
  }
}

export interface WorkspaceRootAgentMeta {
  rootThreadId: string;
  provider: LLMProvider;
  modelId: string;
  sshHost: string | null;
  workingDir?: string;
}

export interface WorkspaceSummaryMeta {
  branchCount: number;
  turnCount: number;
  hasMultipleModels?: boolean;
  rootAgents?: WorkspaceRootAgentMeta[];
}

export interface WorkspaceMemoryViewState {
  viewMode: ViewMode;
  activeThreadId: string | null;
  focusedTurnId: string | null;
  splitThreadId: string | null;
  byZoneRootId: Record<
    string,
    {
      viewMode: ViewMode;
      activeThreadId: string;
      focusedTurnId: string | null;
    }
  >;
}

function recordWorkspaceViewState(
  prevMap: Record<string, WorkspaceMemoryViewState>,
  opts: {
    workspaceId: string | null;
    threads: ThreadNode[];
    viewMode: ViewMode;
    activeThreadId: string | null;
    focusedTurnId: string | null;
    splitThreadId: string | null;
  }
): Record<string, WorkspaceMemoryViewState> {
  const { workspaceId, threads, viewMode, activeThreadId, focusedTurnId, splitThreadId } = opts;
  if (!workspaceId) return prevMap;
  const existing = prevMap[workspaceId];
  const nextByZone = { ...(existing?.byZoneRootId ?? {}) };
  if (activeThreadId && threads.some((t) => t.id === activeThreadId)) {
    const zoneRootId = getRootAncestorId(activeThreadId, threads);
    nextByZone[zoneRootId] = {
      viewMode,
      activeThreadId,
      focusedTurnId,
    };
  }
  return {
    ...prevMap,
    [workspaceId]: {
      viewMode,
      activeThreadId,
      focusedTurnId,
      splitThreadId,
      byZoneRootId: nextByZone,
    },
  };
}

export interface NavSnapshot {
  workspaceId: string;
  viewMode: ViewMode;
  activeThreadId: string | null;
  focusedTurnId: string | null;
}

export type DeleteConfirmTarget =
  | { kind: 'workspace'; workspaceId: string; title: string }
  | { kind: 'thread'; threadId: string; title: string; detachedMergeCount?: number }
  | {
      kind: 'squad-agent';
      workspaceId: string;
      rootThreadId: string;
      title: string;
      detachedMergeCount: number;
    }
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

let navigationRequest = 0;

async function visitHistory(delta: -1 | 1): Promise<void> {
  const {navHistory, navIndex} = useAppStore.getState();
  const target = navIndex + delta;
  if (navHistory[target]) await visitTarget(navHistory[target], target);
}

async function visitTarget(snap: NavSnapshot, historyIndex?: number): Promise<void> {
  const request = ++navigationRequest;
  const { workspaceId, viewMode } = snap;
  const current = useAppStore.getState();
  if (!current.workspaces.some(w => w.id === workspaceId)) return;
  const switching = workspaceId !== current.activeWorkspaceId;
  const data = switching ? await loadWorkspace(workspaceId) : current;
  if (request !== navigationRequest || useAppStore.getState().activeWorkspaceId !== current.activeWorkspaceId) return;
  const {threads, turns} = data;
  const activeThreadId = threads.find(t => t.id === snap.activeThreadId)?.id ??
    threads.find(t => t.parentThreadId === null)?.id ?? null;
  const focusedTurnId = turns.find(t => t.id === snap.focusedTurnId && t.threadId === activeThreadId)?.id ?? null;
  useAppStore.setState(state => {
    const preservedOutgoing =
      switching && state.activeWorkspaceId
        ? recordWorkspaceViewState(state.workspaceViewStates, {
            workspaceId: state.activeWorkspaceId,
            threads: state.threads,
            viewMode: state.viewMode,
            activeThreadId: state.activeThreadId,
            focusedTurnId: state.focusedTurnId,
            splitThreadId: state.splitThreadId,
          })
        : state.workspaceViewStates;
    const nextViewStates = recordWorkspaceViewState(preservedOutgoing, {
      workspaceId,
      threads,
      viewMode,
      activeThreadId,
      focusedTurnId,
      splitThreadId: null,
    });
    return {
      ...(switching ? {activeWorkspaceId: workspaceId, threads, turns} : {}),
      activeThreadId, focusedTurnId, viewMode,
      splitThreadId: null,
      mergeModalThreadId: null,
      mergeModalTargetThreadId: null,
      resumeModalTarget: null,
      workspaceViewStates: nextViewStates,
      ...(historyIndex !== undefined ? {navIndex: historyIndex}
        : pushNavSnapshot(state, {workspaceId, viewMode, activeThreadId, focusedTurnId})),
    };
  });
}

async function loadWorkspace(workspaceId: string) {
  const [rows, turns] = await db.transaction('r', db.threads, db.turns, () => Promise.all([
    db.threads.where('workspaceId').equals(workspaceId).sortBy('createdAt'),
    db.turns.where('workspaceId').equals(workspaceId).sortBy('createdAt'),
  ]));
  // Renderer crashes can leave a streaming record in IndexedDB. A Web Lock
  // outlives navigation but is released when the owning tab actually goes away.
  if (globalThis.navigator?.locks && turns.some(t => t.status === 'streaming')) {
    for (const [i, turn] of turns.entries()) {
      if (turn.status !== 'streaming') continue;
      await navigator.locks.request(runLock(turn.threadId), {ifAvailable: true}, async lock => {
        if (!lock) return;
        const saved = await db.turns.get(turn.id);
        if (!saved) return;
        if (saved.status === 'streaming') {
          saved.status = 'error';
          saved.errorMessage = 'Generation was interrupted.';
          await db.turns.update(saved.id, {status: saved.status, errorMessage: saved.errorMessage});
        }
        turns[i] = saved;
      });
    }
  }
  const layout = computeAutoLayout(rows, 'TB', true);
  const threads = rows.map(t => !t.hasManualPosition && layout.has(t.id)
    ? {...t, position: layout.get(t.id)!} : t);
  return {threads, turns};
}

interface AppState {
  initialized: boolean;
  projects: Project[];
  workspaces: Workspace[];
  workspaceMeta: Record<string, WorkspaceSummaryMeta>;
  runningWorkspaceIds: Record<string, number>;
  awaitingWorkspaceIds: Record<string, boolean>;
  completedWorkspaceIds: Record<string, boolean>;
  runningRootThreadIds: Record<string, number>;
  awaitingRootThreadIds: Record<string, boolean>;
  completedRootThreadIds: Record<string, boolean>;
  workspaceViewStates: Record<string, WorkspaceMemoryViewState>;
  canvasFocusZoneRequest: { workspaceId: string; rootThreadId: string; nonce: number } | null;
  activeWorkspaceId: string | null;
  threads: ThreadNode[];
  turns: Turn[];

  viewMode: ViewMode;
  activeThreadId: string | null;
  focusedTurnId: string | null;
  splitThreadId: string | null;
  splitWorkspaceId: string | null;
  splitThreads: ThreadNode[];
  splitTurns: Turn[];
  hoveredThreadId: string | null;

  navHistory: NavSnapshot[];
  navIndex: number;
  isSearchOpen: boolean;

  // Squash Merge Modal source & optional target thread/turn IDs
  mergeModalThreadId: string | null;
  mergeModalTargetThreadId: string | null;
  mergeModalSourceTurnId: string | null;
  mergeModalTargetTurnId: string | null;
  // Rename Branch Modal target thread ID
  renameBranchModalThreadId: string | null;
  isNewChatModalOpen: boolean;
  newChatPresetSshHost: string | null;
  newChatLockSpace: boolean;
  newChatPresetProjectId: string | null;
  projectModalState: { mode: 'create' } | { mode: 'edit'; projectId: string } | null;
  squadModalState:
    | { mode: 'create'; projectId: string | null }
    | { mode: 'add-agent'; workspaceId: string }
    | null;
  isAddSpaceModalOpen: boolean;
  cliLoginModalTarget: { provider: CLIProvider; sshHost: string | null } | null;
  resumeModalTarget: { threadId: string | null; initialQuery?: string } | null;
  deleteConfirmTarget: DeleteConfirmTarget | null;

  settings: ProviderSettings;
  credentialStorageStatus: CredentialSaveResult['status'];
  corruptedStorePreserved: boolean;
  pendingLegacyNotice: PendingLegacyCredentialNotice | null;
  providerModels: Partial<Record<LLMProvider, string[]>>;
  loadingProviderModels: Partial<Record<LLMProvider, boolean>>;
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

  appVersion: string;
  updateInfo: AppUpdateCheckResult | null;
  isCheckingUpdates: boolean;
  updateProgress: AppUpdateProgressEvent | null;
  updateError: string | null;
  checkForAppUpdates: (opts?: { silent?: boolean }) => Promise<void>;
  downloadAndOpenAppUpdate: () => Promise<void>;
  cancelAppUpdateDownload: () => void;
  setUpdateProgress: (progress: AppUpdateProgressEvent | null) => void;
  setAppVersion: (version: string) => void;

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
  selectProjectAgentZone: (workspaceId: string, rootThreadId: string) => Promise<void>;
  acknowledgeTurnOptionsDismissed: (turnId: string) => void;
  renameWorkspace: (workspaceId: string, title: string) => Promise<void>;
  updateWorkspaceWorkingDir: (workspaceId: string, workingDir: string, threadId?: string | null) => Promise<void>;
  updateWorkspaceModel: (workspaceId: string, modelId: string, threadId?: string | null) => Promise<void>;
  updateWorkspaceEffort: (workspaceId: string, effort: string, threadId?: string | null) => Promise<void>;
  deleteWorkspace: (workspaceId: string) => Promise<void>;
  requestDeleteWorkspace: (workspaceId: string) => void;
  requestDeleteThreadSubtree: (threadId: string) => void;
  requestRemoveSquadAgent: (workspaceId: string, rootThreadId: string) => Promise<void>;
  removeSquadAgent: (workspaceId: string, rootThreadId: string) => Promise<void>;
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
  openCreateSquadModal: (projectId?: string | null) => void;
  openAddAgentToSquadModal: (workspaceId: string) => void;
  closeSquadModal: () => void;
  createProject: (name: string) => Promise<string>;
  updateProject: (
    projectId: string,
    patch: { name?: string; agents?: ProjectAgentMember[] }
  ) => Promise<void>;
  createSquadWorkspace: (opts: {
    title?: string;
    projectId?: string | null;
    agents: Omit<ProjectAgentMember, 'id'>[];
  }) => Promise<string>;
  addAgentToSquad: (
    workspaceId: string,
    member: Omit<ProjectAgentMember, 'id'>
  ) => Promise<string | null>;
  moveWorkspaceToProject: (workspaceId: string, projectId: string | null) => Promise<void>;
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
    expectedTarget?: {provider: CLIProvider; sshHost: string | null; workingDir?: string};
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
  openInSplitView: (workspaceId: string, threadId?: string | null) => Promise<void>;
  closeSplitView: () => void;
  promoteSplitToPrimary: () => Promise<void>;
  setHoveredThreadId: (threadId: string | null) => void;
  setMergeModalThreadId: (
    threadId: string | null,
    targetThreadId?: string | null,
    opts?: { sourceTurnId?: string | null; targetTurnId?: string | null }
  ) => void;
  setRenameBranchModalThreadId: (threadId: string | null) => void;

  setSettingsOpen: (open: boolean) => void;
  setSearchOpen: (open: boolean) => void;
  setContextInspectorOpen: (open: boolean, split?: boolean) => void;
  toggleRootSidebar: (open?: boolean) => void;
  toggleGitGraph: (open?: boolean) => void;
  toggleFileExplorer: (open?: boolean) => void;
  updateSettings: (patch: Partial<ProviderSettings>) => void;
  applyProviderSettingsDraft: (
    draft: ProviderSettings,
    opts?: { approveCustomLegacyOpenAI?: boolean; overwriteCorrupted?: boolean }
  ) => Promise<CredentialSaveResult>;
  retryLegacyCredentialMigration: () => Promise<CredentialSaveResult>;
  discardLegacyCredentials: () => void;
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
    forkFromTurnId: string | null;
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
  compactThread: (threadId: string, instruction?: string) => Promise<void>;
  generateMergeSummaryDraft: (
    childThreadId: string,
    signal: AbortSignal,
    onDelta: (delta: string) => void,
    useSourceAgent?: boolean,
    opts?: {
      sourceTurnId?: string | null;
      targetThreadId?: string | null;
      targetTurnId?: string | null;
    }
  ) => Promise<void>;
  commitSquashMerge: (opts: {
    childThreadId: string;
    sourceTurnId?: string | null;
    targetThreadId?: string | null;
    targetTurnId?: string | null;
    summaryText: string;
    draftSources: string[];
    followUpPrompt?: string;
    navigateToParent?: boolean;
  }) => Promise<void>;
  undoMergeTurn: (turnId: string) => Promise<void>;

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
  runningWorkspaceIds: {},
  awaitingWorkspaceIds: {},
  completedWorkspaceIds: {},
  runningRootThreadIds: {},
  awaitingRootThreadIds: {},
  completedRootThreadIds: {},
  workspaceViewStates: {},
  canvasFocusZoneRequest: null,
  activeWorkspaceId: null,
  threads: [],
  turns: [],

  viewMode: 'canvas',
  activeThreadId: null,
  focusedTurnId: null,
  splitThreadId: null,
  splitWorkspaceId: null,
  splitThreads: [],
  splitTurns: [],
  hoveredThreadId: null,
  navHistory: [],
  navIndex: -1,
  isSearchOpen: false,
  mergeModalThreadId: null,
  mergeModalTargetThreadId: null,
  mergeModalSourceTurnId: null,
  mergeModalTargetTurnId: null,
  renameBranchModalThreadId: null,
  isNewChatModalOpen: false,
  newChatPresetSshHost: null,
  newChatLockSpace: false,
  newChatPresetProjectId: null,
  projectModalState: null,
  squadModalState: null,
  isAddSpaceModalOpen: false,
  cliLoginModalTarget: null,
  resumeModalTarget: null,
  deleteConfirmTarget: null,

  settings: loadSettings(),
  credentialStorageStatus: getCredentialStorageStatus(),
  corruptedStorePreserved: false,
  pendingLegacyNotice: null,
  providerModels: {},
  loadingProviderModels: {},
  cliStatus: {},
  isDetectingCLIs: false,
  remoteCliStatus: {},
  isSettingsOpen: false,
  isContextInspectorOpen: false,
  inspectSplit: false,
  isRootSidebarOpen: typeof window !== 'undefined' ? window.innerWidth >= 768 : true,
  isGitGraphOpen: typeof window !== 'undefined' ? window.innerWidth >= 768 : true,
  isFileExplorerOpen: false,

  appVersion: '0.2.2',
  updateInfo: null,
  isCheckingUpdates: false,
  updateProgress: null,
  updateError: null,

  setAppVersion: (version) => {
    if (version && version.trim()) set({ appVersion: version.trim() });
  },

  setUpdateProgress: (progress) => set({ updateProgress: progress }),

  checkForAppUpdates: async (opts) => {
    if (typeof window === 'undefined' || !window.gaziDesktop?.checkForUpdates) return;
    if (get().isCheckingUpdates) return;
    const silent = Boolean(opts?.silent);
    set({ isCheckingUpdates: true, ...(silent ? {} : { updateError: null }) });
    try {
      const res = await window.gaziDesktop.checkForUpdates();
      if (res.ok) {
        set({
          appVersion: res.currentVersion || get().appVersion,
          updateInfo: res,
          isCheckingUpdates: false,
          updateError: null,
        });
      } else {
        set({
          isCheckingUpdates: false,
          ...(silent ? {} : { updateError: res.error || 'Unable to check for updates.' }),
        });
      }
    } catch (err) {
      set({
        isCheckingUpdates: false,
        ...(silent
          ? {}
          : {
              updateError:
                err instanceof Error ? err.message : 'Unable to check for updates.',
            }),
      });
    }
  },

  downloadAndOpenAppUpdate: async () => {
    if (typeof window === 'undefined' || !window.gaziDesktop?.downloadAndOpenUpdate) return;
    const phase = get().updateProgress?.phase;
    if (
      phase === 'fetching-checksum' ||
      phase === 'downloading' ||
      phase === 'verifying' ||
      phase === 'opening'
    ) {
      return;
    }
    set({
      updateError: null,
      updateProgress: {
        phase: 'fetching-checksum',
        percent: 0,
        downloadedBytes: 0,
        totalBytes: 0,
      },
    });
    try {
      const res = await window.gaziDesktop.downloadAndOpenUpdate();
      if (!res.ok) {
        set({
          updateError: res.error || 'Update download failed.',
          updateProgress: null,
        });
      }
    } catch (err) {
      set({
        updateError: err instanceof Error ? err.message : 'Update download failed.',
        updateProgress: null,
      });
    }
  },

  cancelAppUpdateDownload: () => {
    window.gaziDesktop?.cancelUpdateDownload?.();
    set({ updateProgress: null });
  },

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
    // Load lightweight thread rows + indexed turn keys without loading attachments or full turn prose.
    const [allThreadRows, allTurns] = await Promise.all([
      db.threads.toArray(),
      db.turns.orderBy('workspaceId').keys(),
    ]);
    const meta: Record<string, WorkspaceSummaryMeta> = Object.create(null);
    const modelsByWs = new Map<string, Set<string>>();
    const rootsByWs = new Map<string, ThreadNode[]>();
    for (const row of allThreadRows) {
      const id = String(row.workspaceId);
      (meta[id] ??= { branchCount: 0, turnCount: 0 }).branchCount++;
      if (row.parentThreadId === null) {
        let roots = rootsByWs.get(id);
        if (!roots) {
          roots = [];
          rootsByWs.set(id, roots);
        }
        roots.push(row);
      }
      if (row.agentProvider && row.agentProvider !== 'demo') {
        let setForWs = modelsByWs.get(id);
        if (!setForWs) {
          setForWs = new Set<string>();
          modelsByWs.set(id, setForWs);
        }
        setForWs.add(`${row.agentProvider}:${(row.agentModelId || '').toLowerCase()}`);
      }
    }
    for (const key of allTurns) {
      const id = String(key);
      (meta[id] ??= { branchCount: 0, turnCount: 0 }).turnCount++;
    }
    for (const [wsId, modelSet] of modelsByWs.entries()) {
      if (modelSet.size > 1 && meta[wsId]) {
        meta[wsId].hasMultipleModels = true;
      }
    }
    for (const [wsId, roots] of rootsByWs.entries()) {
      if (!meta[wsId]) continue;
      roots.sort((a, b) => a.createdAt - b.createdAt);
      meta[wsId].rootAgents = roots.map((r) => ({
        rootThreadId: r.id,
        provider: r.agentProvider ?? 'codex-cli',
        modelId: r.agentModelId || 'default',
        sshHost: r.sshHost?.trim() || null,
        workingDir: r.workingDir?.trim() || undefined,
      }));
      if (roots.length > 1) {
        meta[wsId].hasMultipleModels = true;
      }
    }
    set({ workspaceMeta: meta });
  },

  init: async () => {
    if (get().initialized) return;
    if (initPromise) return initPromise;
    initPromise = (async () => {
      scrubPlaintextKeysFromLocalStorage([]);
      const mergedSettings = sanitizeActiveProvider(
        {
          ...get().settings,
          openaiApiKey: '',
          anthropicApiKey: '',
          geminiApiKey: '',
          approvedLocalEndpoints: [],
        },
        get().cliStatus
      );
      credentialsLoaded = true;
      saveSettingsToStorage(mergedSettings);
      set({ settings: mergedSettings });
      let workspaces = await db.workspaces.orderBy('updatedAt').reverse().toArray();

      if (workspaces.length === 0) {
        await seedStarterWorkspaces();
      } else {
        // 마이그레이션: 기존 워크스페이스 안에 여러 독립 Root 스레드가 있었다면 각각 별도 좌측 Root 대화 항목으로 분리
        await migrateMultiRootWorkspaces();
        await seedDefaultSquadExampleIfMissing();
      }

      workspaces = await db.workspaces.orderBy('updatedAt').reverse().toArray();
      const rawProjects = await db.projects.orderBy('updatedAt').reverse().toArray();
      const projects = rawProjects.map((p) => ({
        ...p,
        agents: Array.isArray(p.agents) ? p.agents : [],
      }));
      await get().refreshWorkspaceMeta();

      const firstId = workspaces[0]?.id ?? null;
      if (firstId) {
        const {threads: laidOutThreads, turns} = await loadWorkspace(firstId);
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
          workspaceViewStates: recordWorkspaceViewState(
            {},
            {
              workspaceId: firstId,
              threads: laidOutThreads,
              viewMode: 'canvas',
              activeThreadId: rootThread?.id ?? null,
              focusedTurnId: null,
              splitThreadId: null,
            }
          ),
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
        : `New Chat ${get().workspaces.length + 1}`);

    const resolvedSshHost =
      opts?.sshHost !== undefined ? opts.sshHost?.trim() || null : null;
    const resolvedWorkingDir =
      opts?.workingDir !== undefined
        ? opts.workingDir.trim() || undefined
        : !resolvedSshHost && get().settings.cliWorkingDir.trim()
        ? get().settings.cliWorkingDir.trim()
        : undefined;

    const chosenProvider = opts?.provider ?? get().settings.activeProvider;
    const chosenModelId = normalizeSubModelId(
      chosenProvider,
      opts?.modelId ?? get().getActiveModelId(chosenProvider)
    );
    const chosenEffort =
      opts?.effort ?? get().settings.reasoningEffort ?? 'default';

    const spaceKey = resolvedSshHost || '__local__';
    const nextCollapsed = {
      ...(get().settings.collapsedSpaces ?? {}),
      ...(linkedProject ? {} : { [spaceKey]: false }),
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
      kind: 'chat',
      projectId: linkedProject?.id ?? null,
      sshHost: resolvedSshHost,
      workingDir: resolvedWorkingDir,
      defaultProvider: chosenProvider,
      defaultModelId: chosenModelId,
      defaultEffort: chosenEffort,
      createdAt: now,
      updatedAt: now,
    };

    const initialThreads: ThreadNode[] = [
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

    navigationRequest++;
    const primaryRoot = initialThreads[0];
    const nextViewMode: ViewMode = trimmedPrompt ? 'focus' : 'canvas';
    set((state) => {
      const savedOutgoing = state.activeWorkspaceId
        ? recordWorkspaceViewState(state.workspaceViewStates, {
            workspaceId: state.activeWorkspaceId,
            threads: state.threads,
            viewMode: state.viewMode,
            activeThreadId: state.activeThreadId,
            focusedTurnId: state.focusedTurnId,
            splitThreadId: state.splitThreadId,
          })
        : state.workspaceViewStates;
      const nextViewStates = recordWorkspaceViewState(savedOutgoing, {
        workspaceId: ws.id,
        threads: initialThreads,
        viewMode: nextViewMode,
        activeThreadId: primaryRoot.id,
        focusedTurnId: null,
        splitThreadId: null,
      });
      return {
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
        workspaceViewStates: nextViewStates,
        ...pushNavSnapshot(state, {
          workspaceId: ws.id,
          viewMode: nextViewMode,
          activeThreadId: primaryRoot.id,
          focusedTurnId: null,
        }),
      };
    });

    await get().refreshWorkspaceMeta();

    if (trimmedPrompt) {
      await get().sendPromptInThread(primaryRoot.id, trimmedPrompt);
    }

    return ws.id;
  },

  selectWorkspace: async (workspaceId) => {
    const wsObj = get().workspaces.find((w) => w.id === workspaceId);
    if (!wsObj) return;
    if (workspaceId === get().activeWorkspaceId) {
      // Already viewing this workspace: keep current viewMode & activeThreadId.
      // If on a multi-agent canvas, trigger a full-canvas fit so clicking the project row frames all trees.
      if (get().viewMode === 'canvas' && get().threads.filter((t) => t.parentThreadId === null).length > 1) {
        set({
          canvasFocusZoneRequest: {
            workspaceId,
            rootThreadId: '__ALL__',
            nonce: Date.now(),
          },
        });
      }
      return;
    }

    const request = ++navigationRequest;
    const wsSshHost = wsObj.sshHost?.trim() || null;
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

    const {threads, turns} = await loadWorkspace(workspaceId);
    if (request !== navigationRequest) return;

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
      if (request !== navigationRequest) return;
      threads.push(rootThread);
    }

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

    set((state) => {
      const savedOutgoing = state.activeWorkspaceId
        ? recordWorkspaceViewState(state.workspaceViewStates, {
            workspaceId: state.activeWorkspaceId,
            threads: state.threads,
            viewMode: state.viewMode,
            activeThreadId: state.activeThreadId,
            focusedTurnId: state.focusedTurnId,
            splitThreadId: state.splitThreadId,
          })
        : state.workspaceViewStates;

      const remembered = savedOutgoing[workspaceId];
      const nextViewMode: ViewMode = remembered?.viewMode ?? 'canvas';
      const nextActiveThreadId =
        (remembered?.activeThreadId
          ? threads.find((t) => t.id === remembered.activeThreadId)?.id
          : undefined) ??
        rootThread?.id ??
        null;
      const nextFocusedTurnId =
        remembered?.focusedTurnId &&
        turns.some((t) => t.id === remembered.focusedTurnId && t.threadId === nextActiveThreadId)
          ? remembered.focusedTurnId
          : null;
      const nextSplitThreadId =
        nextViewMode === 'focus' &&
        remembered?.splitThreadId &&
        remembered.splitThreadId !== nextActiveThreadId &&
        threads.some((t) => t.id === remembered.splitThreadId)
          ? remembered.splitThreadId
          : null;

      const nextViewStates = recordWorkspaceViewState(savedOutgoing, {
        workspaceId,
        threads,
        viewMode: nextViewMode,
        activeThreadId: nextActiveThreadId,
        focusedTurnId: nextFocusedTurnId,
        splitThreadId: nextSplitThreadId,
      });

      return {
        workspaces: updatedWorkspaces,
        activeWorkspaceId: workspaceId,
        mergeModalThreadId: null,
        mergeModalTargetThreadId: null,
        resumeModalTarget: null,
        threads,
        turns,
        activeThreadId: nextActiveThreadId,
        focusedTurnId: nextFocusedTurnId,
        splitThreadId: nextSplitThreadId,
        viewMode: nextViewMode,
        workspaceViewStates: nextViewStates,
        ...pushNavSnapshot(state, {
          workspaceId,
          viewMode: nextViewMode,
          activeThreadId: nextActiveThreadId,
          focusedTurnId: nextFocusedTurnId,
        }),
      };
    });
  },

  selectProjectAgentZone: async (workspaceId, rootThreadId) => {
    const wsObj = get().workspaces.find((w) => w.id === workspaceId);
    if (!wsObj) return;
    const switching = workspaceId !== get().activeWorkspaceId;
    const request = ++navigationRequest;
    const loaded = switching
      ? await loadWorkspace(workspaceId)
      : { threads: get().threads, turns: get().turns };
    if (request !== navigationRequest) return;

    const { threads, turns } = loaded;
    const targetRoot =
      threads.find((t) => t.id === rootThreadId && t.parentThreadId === null) ??
      threads.find((t) => t.parentThreadId === null) ??
      threads[0];
    if (!targetRoot) return;

    set((state) => {
      const savedOutgoing =
        switching && state.activeWorkspaceId
          ? recordWorkspaceViewState(state.workspaceViewStates, {
              workspaceId: state.activeWorkspaceId,
              threads: state.threads,
              viewMode: state.viewMode,
              activeThreadId: state.activeThreadId,
              focusedTurnId: state.focusedTurnId,
              splitThreadId: state.splitThreadId,
            })
          : state.workspaceViewStates;

      const zoneSaved = savedOutgoing[workspaceId]?.byZoneRootId?.[targetRoot.id];
      const zoneThreads = threads.filter((t) => getRootAncestorId(t.id, threads) === targetRoot.id);
      const preferredThreadId =
        (zoneSaved?.activeThreadId
          ? zoneThreads.find((t) => t.id === zoneSaved.activeThreadId)?.id
          : undefined) ?? targetRoot.id;
      const shouldReturnToChat = zoneSaved?.viewMode === 'focus';
      const nextViewMode: ViewMode = shouldReturnToChat ? 'focus' : 'canvas';
      const nextFocusedTurnId =
        shouldReturnToChat &&
        zoneSaved?.focusedTurnId &&
        turns.some((t) => t.id === zoneSaved.focusedTurnId && t.threadId === preferredThreadId)
          ? zoneSaved.focusedTurnId
          : null;

      const nextViewStates = recordWorkspaceViewState(savedOutgoing, {
        workspaceId,
        threads,
        viewMode: nextViewMode,
        activeThreadId: preferredThreadId,
        focusedTurnId: nextFocusedTurnId,
        splitThreadId: null,
      });

      return {
        ...(switching ? { activeWorkspaceId: workspaceId, threads, turns } : {}),
        mergeModalThreadId: null,
        mergeModalTargetThreadId: null,
        resumeModalTarget: null,
        activeThreadId: preferredThreadId,
        focusedTurnId: nextFocusedTurnId,
        splitThreadId: null,
        viewMode: nextViewMode,
        workspaceViewStates: nextViewStates,
        canvasFocusZoneRequest: shouldReturnToChat
          ? state.canvasFocusZoneRequest
          : {
              workspaceId,
              rootThreadId: targetRoot.id,
              nonce: Date.now(),
            },
        ...pushNavSnapshot(state, {
          workspaceId,
          viewMode: nextViewMode,
          activeThreadId: preferredThreadId,
          focusedTurnId: nextFocusedTurnId,
        }),
      };
    });
  },

  acknowledgeTurnOptionsDismissed: (turnId) => {
    const state = get();
    const turn = state.turns.find((t) => t.id === turnId);
    if (!turn) return;
    const wsId = turn.workspaceId;
    const zoneRootId = getRootAncestorId(turn.threadId, state.threads);
    if (!state.awaitingRootThreadIds[zoneRootId] && !state.awaitingWorkspaceIds[wsId]) return;

    set((prev) => {
      const nextAwaitingRoots = { ...prev.awaitingRootThreadIds };
      delete nextAwaitingRoots[zoneRootId];
      const nextCompletedRoots = { ...prev.completedRootThreadIds, [zoneRootId]: true };

      const wsRootIds = Array.from(
        new Set([
          ...prev.threads
            .filter((t) => t.workspaceId === wsId && t.parentThreadId === null)
            .map((t) => t.id),
          ...(prev.workspaceMeta[wsId]?.rootAgents?.map((a) => a.rootThreadId) ?? []),
        ])
      );
      const anyStillAwaiting = wsRootIds.some((rid) => Boolean(nextAwaitingRoots[rid]));
      const nextAwaitingWs = { ...prev.awaitingWorkspaceIds };
      const nextCompletedWs = { ...prev.completedWorkspaceIds };
      if (anyStillAwaiting) {
        nextAwaitingWs[wsId] = true;
      } else {
        delete nextAwaitingWs[wsId];
        if ((prev.runningWorkspaceIds[wsId] ?? 0) === 0) {
          nextCompletedWs[wsId] = true;
        }
      }
      return {
        awaitingRootThreadIds: nextAwaitingRoots,
        completedRootThreadIds: nextCompletedRoots,
        awaitingWorkspaceIds: nextAwaitingWs,
        completedWorkspaceIds: nextCompletedWs,
      };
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

  updateWorkspaceWorkingDir: async (workspaceId, workingDir, threadId) => {
    const ws = get().workspaces.find(w => w.id === workspaceId);
    if (!ws) return;
    const cleanDir = workingDir.trim() || undefined;
    const now = Date.now();
    const change = await db.transaction('rw', db.threads, db.workspaces, db.turns, async () => {
      const threads = await db.threads.where('workspaceId').equals(workspaceId).sortBy('createdAt');
      const roots = threads.filter(t => t.parentThreadId === null);
      const root = threadId
        ? roots.find(t => t.id === getRootAncestorId(threadId, threads))
        : roots.length === 1 ? roots[0] : undefined;
      if (!root) return;
      const ids = threads.filter(t => getRootAncestorId(t.id, threads) === root.id).map(t => t.id);
      const busy = await db.turns.where('threadId').anyOf(ids).filter(t => t.status === 'streaming').count();
      if (busy) return;
      const patch = { workingDir: cleanDir, updatedAt: now, cliSessions: undefined };
      await db.threads.where('id').anyOf(ids).modify(patch);
      const wsPatch = root === roots[0] ? {workingDir: cleanDir, updatedAt: now} : {updatedAt: now};
      await db.workspaces.update(workspaceId, wsPatch);
      return {ids, patch, wsPatch};
    });
    if (!change) {
      window.alert('Select an idle agent workspace before changing its folder.');
      return;
    }
    set(state => ({
      workspaces: state.workspaces.map(w => w.id === workspaceId ? {...w, ...change.wsPatch} : w),
      threads: state.threads.map(t => change.ids.includes(t.id) ? {...t, ...change.patch} : t),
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
    stopMatchingRuns(run => run.workspaceId === workspaceId);
    await db.transaction('rw', db.workspaces, db.threads, db.turns, async () => {
      await db.turns.where('workspaceId').equals(workspaceId).delete();
      await db.threads.where('workspaceId').equals(workspaceId).delete();
      await db.workspaces.delete(workspaceId);
    });
    const remaining = get().workspaces.filter((w) => w.id !== workspaceId);
    set((state) => {
      const filteredHistory = state.navHistory.filter((h) => h.workspaceId !== workspaceId);
      const nextRunning = { ...state.runningWorkspaceIds };
      const nextAwaiting = { ...state.awaitingWorkspaceIds };
      const nextCompleted = { ...state.completedWorkspaceIds };
      const nextViewStates = { ...state.workspaceViewStates };
      const nextRunningRoots = { ...state.runningRootThreadIds };
      const nextAwaitingRoots = { ...state.awaitingRootThreadIds };
      const nextCompletedRoots = { ...state.completedRootThreadIds };
      for (const root of state.workspaceMeta[workspaceId]?.rootAgents ?? []) {
        delete nextRunningRoots[root.rootThreadId];
        delete nextAwaitingRoots[root.rootThreadId];
        delete nextCompletedRoots[root.rootThreadId];
      }
      delete nextRunning[workspaceId];
      delete nextAwaiting[workspaceId];
      delete nextCompleted[workspaceId];
      delete nextViewStates[workspaceId];
      return {
        workspaces: remaining,
        runningWorkspaceIds: nextRunning,
        awaitingWorkspaceIds: nextAwaiting,
        completedWorkspaceIds: nextCompleted,
        runningRootThreadIds: nextRunningRoots,
        awaitingRootThreadIds: nextAwaitingRoots,
        completedRootThreadIds: nextCompletedRoots,
        workspaceViewStates: nextViewStates,
        navHistory: filteredHistory,
        navIndex: Math.min(state.navIndex, filteredHistory.length - 1),
      };
    });
    await get().refreshWorkspaceMeta();
    if (get().activeWorkspaceId !== workspaceId) return;
    if (remaining.length > 0) {
      await get().selectWorkspace(remaining[0].id);
    } else {
      await get().createWorkspace('New Chat');
    }
  },

  setViewMode: (mode) =>
    set((state) => ({
      viewMode: mode,
      workspaceViewStates: recordWorkspaceViewState(state.workspaceViewStates, {
        workspaceId: state.activeWorkspaceId,
        threads: state.threads,
        viewMode: mode,
        activeThreadId: state.activeThreadId,
        focusedTurnId: state.focusedTurnId,
        splitThreadId: state.splitThreadId,
      }),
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
      workspaceViewStates: recordWorkspaceViewState(state.workspaceViewStates, {
        workspaceId: state.activeWorkspaceId,
        threads: state.threads,
        viewMode: 'focus',
        activeThreadId: threadId,
        focusedTurnId: turnId,
        splitThreadId: null,
      }),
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
      workspaceViewStates: recordWorkspaceViewState(state.workspaceViewStates, {
        workspaceId: state.activeWorkspaceId,
        threads: state.threads,
        viewMode: state.viewMode,
        activeThreadId: threadId,
        focusedTurnId: turnId,
        splitThreadId: state.splitThreadId,
      }),
      ...(state.activeWorkspaceId
        ? pushNavSnapshot(state, {
            workspaceId: state.activeWorkspaceId,
            viewMode: state.viewMode,
            activeThreadId: threadId,
            focusedTurnId: turnId,
          })
        : {}),
    })),
  setSplitThreadId: (threadId) =>
    set((state) => {
      if (threadId === null) {
        return {
          splitThreadId: null,
          splitWorkspaceId: null,
          splitThreads: [],
          splitTurns: [],
          workspaceViewStates: recordWorkspaceViewState(state.workspaceViewStates, {
            workspaceId: state.activeWorkspaceId,
            threads: state.threads,
            viewMode: state.viewMode,
            activeThreadId: state.activeThreadId,
            focusedTurnId: state.focusedTurnId,
            splitThreadId: null,
          }),
        };
      }
      const isInSplitWs =
        Boolean(state.splitWorkspaceId && state.splitWorkspaceId !== state.activeWorkspaceId) &&
        state.splitThreads.some((t) => t.id === threadId);
      return {
        splitThreadId: threadId,
        ...(isInSplitWs ? {} : { splitWorkspaceId: null, splitThreads: [], splitTurns: [] }),
        workspaceViewStates: recordWorkspaceViewState(state.workspaceViewStates, {
          workspaceId: state.activeWorkspaceId,
          threads: state.threads,
          viewMode: state.viewMode,
          activeThreadId: state.activeThreadId,
          focusedTurnId: state.focusedTurnId,
          splitThreadId: isInSplitWs ? state.splitThreadId : threadId,
        }),
      };
    }),

  openInSplitView: async (workspaceId, threadId = null) => {
    const state = get();
    if (!state.activeWorkspaceId) {
      await get().selectWorkspace(workspaceId);
      return;
    }

    // Same workspace / same Squad: open another agent or branch side-by-side sharing the Graph
    if (workspaceId === state.activeWorkspaceId) {
      const currentActive = state.activeThreadId ?? state.threads[0]?.id ?? null;
      let targetThreadId =
        threadId && state.threads.some((t) => t.id === threadId) ? threadId : null;
      if (!targetThreadId || targetThreadId === currentActive) {
        targetThreadId =
          state.threads.find((t) => t.parentThreadId === null && t.id !== currentActive)?.id ??
          state.threads.find((t) => t.id !== currentActive)?.id ??
          null;
      }
      if (!targetThreadId || targetThreadId === currentActive) {
        set({ viewMode: 'focus' });
        return;
      }
      set((prev) => ({
        viewMode: 'focus',
        splitWorkspaceId: null,
        splitThreads: [],
        splitTurns: [],
        splitThreadId: targetThreadId,
        workspaceViewStates: recordWorkspaceViewState(prev.workspaceViewStates, {
          workspaceId: prev.activeWorkspaceId,
          threads: prev.threads,
          viewMode: 'focus',
          activeThreadId: prev.activeThreadId,
          focusedTurnId: prev.focusedTurnId,
          splitThreadId: targetThreadId,
        }),
      }));
      return;
    }

    // Independent second chat/workspace: load its threads & turns so both panes show Graph + Chat
    const { threads: loadedThreads, turns: loadedTurns } = await loadWorkspace(workspaceId);
    const targetThreadId =
      (threadId && loadedThreads.some((t) => t.id === threadId) ? threadId : null) ??
      loadedThreads.find((t) => t.parentThreadId === null)?.id ??
      loadedThreads[0]?.id ??
      null;
    if (!targetThreadId) return;

    set({
      viewMode: 'focus',
      splitWorkspaceId: workspaceId,
      splitThreads: loadedThreads,
      splitTurns: loadedTurns,
      splitThreadId: targetThreadId,
    });
  },

  closeSplitView: () =>
    set((state) => ({
      splitThreadId: null,
      splitWorkspaceId: null,
      splitThreads: [],
      splitTurns: [],
      workspaceViewStates: recordWorkspaceViewState(state.workspaceViewStates, {
        workspaceId: state.activeWorkspaceId,
        threads: state.threads,
        viewMode: state.viewMode,
        activeThreadId: state.activeThreadId,
        focusedTurnId: state.focusedTurnId,
        splitThreadId: null,
      }),
    })),

  promoteSplitToPrimary: async () => {
    const state = get();
    const { splitWorkspaceId, splitThreadId, activeWorkspaceId } = state;
    if (!splitThreadId) return;
    if (splitWorkspaceId && splitWorkspaceId !== activeWorkspaceId) {
      set({ splitWorkspaceId: null, splitThreads: [], splitTurns: [], splitThreadId: null });
      await get().selectWorkspace(splitWorkspaceId);
      set({ activeThreadId: splitThreadId, viewMode: 'focus' });
    } else {
      set({ activeThreadId: splitThreadId, splitThreadId: null, viewMode: 'focus' });
    }
  },
  setHoveredThreadId: (threadId) => set({ hoveredThreadId: threadId }),
  setMergeModalThreadId: (threadId, targetThreadId = null, opts) =>
    set({
      mergeModalThreadId: threadId,
      mergeModalTargetThreadId: threadId ? targetThreadId : null,
      mergeModalSourceTurnId: threadId ? opts?.sourceTurnId ?? null : null,
      mergeModalTargetTurnId: threadId ? opts?.targetTurnId ?? null : null,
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
  openCreateSquadModal: (projectId = null) =>
    set({ squadModalState: { mode: 'create', projectId } }),
  openAddAgentToSquadModal: (workspaceId) =>
    set({ squadModalState: { mode: 'add-agent', workspaceId } }),
  closeSquadModal: () => set({ squadModalState: null }),

  createProject: async (name) => {
    const cleanName = name.trim() || 'Untitled Project';
    const now = Date.now();
    const project: Project = {
      id: uid('proj'),
      name: cleanName,
      agents: [],
      collapsed: false,
      createdAt: now,
      updatedAt: now,
    };
    await db.projects.add(project);
    set((state) => ({
      projects: [project, ...state.projects],
      projectModalState: null,
    }));
    return project.id;
  },

  updateProject: async (projectId, patch) => {
    const now = Date.now();
    const cleanPatch: Partial<Project> = { updatedAt: now };
    if (patch.name !== undefined) {
      const trimmed = patch.name.trim();
      if (trimmed) cleanPatch.name = trimmed;
    }
    if (patch.agents !== undefined) {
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

  createSquadWorkspace: async ({ title, projectId = null, agents }) => {
    const now = Date.now();
    const linkedProject = projectId
      ? get().projects.find((p) => p.id === projectId)
      : undefined;
    const normalizedAgents: ProjectAgentMember[] = agents.map((a) => ({
      id: uid('pagent'),
      sshHost: a.sshHost?.trim() || null,
      workingDir: a.workingDir?.trim() || undefined,
      provider: a.provider,
      modelId: normalizeSubModelId(a.provider, a.modelId),
      effort: a.effort || 'default',
    }));
    const primary = normalizedAgents[0];
    const finalTitle =
      title?.trim() ||
      `New Squad ${get().workspaces.filter((w) => w.kind === 'squad').length + 1}`;

    const ws: Workspace = {
      id: uid('ws'),
      title: finalTitle,
      kind: 'squad',
      projectId: linkedProject?.id ?? null,
      sshHost: primary?.sshHost ?? null,
      workingDir: primary?.workingDir,
      defaultProvider: primary?.provider ?? get().settings.activeProvider,
      defaultModelId: primary?.modelId ?? get().getActiveModelId(primary?.provider),
      defaultEffort: primary?.effort ?? 'default',
      createdAt: now,
      updatedAt: now,
    };

    const initialThreads: ThreadNode[] = normalizedAgents.map((member, idx) => ({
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
      agentModelId: member.modelId,
      agentEffort: member.effort || 'default',
      createdAt: now + idx,
      updatedAt: now + idx,
    }));

    await db.transaction('rw', db.projects, db.workspaces, db.threads, async () => {
      await db.workspaces.add(ws);
      await db.threads.bulkAdd(initialThreads);
      if (linkedProject) {
        await db.projects.update(linkedProject.id, { collapsed: false, updatedAt: now });
      }
    });

    if (!linkedProject) {
      const spaceKey = ws.sshHost || '__local__';
      const nextCollapsed = {
        ...(get().settings.collapsedSpaces ?? {}),
        [spaceKey]: false,
      };
      get().updateSettings({ collapsedSpaces: nextCollapsed });
    }

    navigationRequest++;
    const primaryRoot = initialThreads[0];
    set((state) => {
      const savedOutgoing = state.activeWorkspaceId
        ? recordWorkspaceViewState(state.workspaceViewStates, {
            workspaceId: state.activeWorkspaceId,
            threads: state.threads,
            viewMode: state.viewMode,
            activeThreadId: state.activeThreadId,
            focusedTurnId: state.focusedTurnId,
            splitThreadId: state.splitThreadId,
          })
        : state.workspaceViewStates;
      const nextViewStates = recordWorkspaceViewState(savedOutgoing, {
        workspaceId: ws.id,
        threads: initialThreads,
        viewMode: 'canvas',
        activeThreadId: primaryRoot?.id ?? null,
        focusedTurnId: null,
        splitThreadId: null,
      });
      return {
        workspaces: [ws, ...state.workspaces],
        projects: linkedProject
          ? state.projects.map((p) =>
              p.id === linkedProject.id ? { ...p, collapsed: false, updatedAt: now } : p
            )
          : state.projects,
        activeWorkspaceId: ws.id,
        threads: initialThreads,
        turns: [],
        activeThreadId: primaryRoot?.id ?? null,
        focusedTurnId: null,
        splitThreadId: null,
        viewMode: 'canvas',
        workspaceViewStates: nextViewStates,
        squadModalState: null,
        canvasFocusZoneRequest: {
          workspaceId: ws.id,
          rootThreadId: '__ALL__',
          nonce: Date.now(),
        },
        ...pushNavSnapshot(state, {
          workspaceId: ws.id,
          viewMode: 'canvas',
          activeThreadId: primaryRoot?.id ?? null,
          focusedTurnId: null,
        }),
      };
    });
    await get().refreshWorkspaceMeta();
    return ws.id;
  },

  addAgentToSquad: async (workspaceId, member) => {
    const ws = get().workspaces.find((w) => w.id === workspaceId);
    if (!ws) return null;
    const now = Date.now();
    const existingThreads = await db.threads.where('workspaceId').equals(workspaceId).toArray();
    const existingRoots = existingThreads.filter((t) => t.parentThreadId === null);
    const idx = existingRoots.length;
    const cleanHost = member.sshHost?.trim() || null;
    const cleanDir = member.workingDir?.trim() || undefined;
    const cleanModel = normalizeSubModelId(member.provider, member.modelId);
    const cleanEffort = member.effort || 'default';

    const newRoot: ThreadNode = {
      id: uid('th'),
      workspaceId,
      title: `${PROVIDER_MODELS[member.provider].label} (${cleanHost || 'This computer'})`,
      parentThreadId: null,
      forkFromTurnId: null,
      colorAccent: ACCENTS[idx % ACCENTS.length],
      position: { x: 100 + idx * 420, y: 56 },
      hasManualPosition: false,
      sshHost: cleanHost,
      workingDir: cleanDir,
      agentProvider: member.provider,
      agentModelId: cleanModel,
      agentEffort: cleanEffort,
      createdAt: now,
      updatedAt: now,
    };

    await db.transaction('rw', db.workspaces, db.threads, async () => {
      await db.threads.add(newRoot);
      await db.workspaces.update(workspaceId, { kind: 'squad', updatedAt: now });
    });

    set((state) => ({
      workspaces: state.workspaces.map((w) =>
        w.id === workspaceId ? { ...w, kind: 'squad', updatedAt: now } : w
      ),
      threads:
        state.activeWorkspaceId === workspaceId
          ? [...state.threads, newRoot]
          : state.threads,
      activeThreadId:
        state.activeWorkspaceId === workspaceId ? newRoot.id : state.activeThreadId,
      squadModalState: null,
      canvasFocusZoneRequest:
        state.activeWorkspaceId === workspaceId
          ? {
              workspaceId,
              rootThreadId: newRoot.id,
              nonce: Date.now(),
            }
          : state.canvasFocusZoneRequest,
    }));
    await get().refreshWorkspaceMeta();
    return newRoot.id;
  },

  moveWorkspaceToProject: async (workspaceId, projectId) => {
    const ws = get().workspaces.find((w) => w.id === workspaceId);
    if (!ws) return;
    const targetProject = projectId
      ? get().projects.find((p) => p.id === projectId) ?? null
      : null;
    const nextProjectId = targetProject ? targetProject.id : null;
    if ((ws.projectId ?? null) === nextProjectId) return;

    const now = Date.now();
    await db.transaction('rw', db.projects, db.workspaces, async () => {
      await db.workspaces.update(workspaceId, {
        projectId: nextProjectId,
        updatedAt: now,
      });
      if (targetProject) {
        await db.projects.update(targetProject.id, { collapsed: false, updatedAt: now });
      }
    });

    if (!targetProject) {
      const spaceKey = ws.sshHost?.trim() || '__local__';
      const nextCollapsed = {
        ...(get().settings.collapsedSpaces ?? {}),
        [spaceKey]: false,
      };
      get().updateSettings({ collapsedSpaces: nextCollapsed });
    }

    set((state) => ({
      workspaces: state.workspaces.map((w) =>
        w.id === workspaceId ? { ...w, projectId: nextProjectId, updatedAt: now } : w
      ),
      projects: targetProject
        ? state.projects.map((p) =>
            p.id === targetProject.id ? { ...p, collapsed: false, updatedAt: now } : p
          )
        : state.projects,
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
    stopMatchingRuns(run => projectWsIds.includes(run.workspaceId));
    await db.transaction('rw', db.projects, db.workspaces, db.threads, db.turns, async () => {
      await db.projects.delete(projectId);
      for (const wsId of projectWsIds) {
        await db.turns.where('workspaceId').equals(wsId).delete();
        await db.threads.where('workspaceId').equals(wsId).delete();
        await db.workspaces.delete(wsId);
      }
    });
    const remaining = get().workspaces.filter((w) => w.projectId !== projectId);
    set((state) => {
      const nextRunning = { ...state.runningWorkspaceIds };
      const nextAwaiting = { ...state.awaitingWorkspaceIds };
      const nextCompleted = { ...state.completedWorkspaceIds };
      const nextViewStates = { ...state.workspaceViewStates };
      const nextRunningRoots = { ...state.runningRootThreadIds };
      const nextAwaitingRoots = { ...state.awaitingRootThreadIds };
      const nextCompletedRoots = { ...state.completedRootThreadIds };
      for (const wsId of projectWsIds) {
        delete nextRunning[wsId];
        delete nextAwaiting[wsId];
        delete nextCompleted[wsId];
        delete nextViewStates[wsId];
        for (const root of state.workspaceMeta[wsId]?.rootAgents ?? []) {
          delete nextRunningRoots[root.rootThreadId];
          delete nextAwaitingRoots[root.rootThreadId];
          delete nextCompletedRoots[root.rootThreadId];
        }
      }
      return {
        projects: state.projects.filter((p) => p.id !== projectId),
        workspaces: remaining,
        runningWorkspaceIds: nextRunning,
        awaitingWorkspaceIds: nextAwaiting,
        completedWorkspaceIds: nextCompleted,
        runningRootThreadIds: nextRunningRoots,
        awaitingRootThreadIds: nextAwaitingRoots,
        completedRootThreadIds: nextCompletedRoots,
        workspaceViewStates: nextViewStates,
      };
    });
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

  resumeCLISession: async ({ targetThreadId, expectedTarget, sessionId, sessionTitle, importedTurns }) => {
    const cleanSessionId = sessionId.trim();
    if (!cleanSessionId) return;

    const state = get();
    const activeWs = state.workspaces.find((w) => w.id === state.activeWorkspaceId);
    const resolvedThreadId = targetThreadId ?? state.activeThreadId;
    const targetThread = state.threads.find(t => t.id === resolvedThreadId);
    if (!activeWs || !targetThread || targetThread.workspaceId !== activeWs.id) {
      throw new Error('The target workspace has changed. Reopen the session picker.');
    }
    const threadTarget = resolveThreadTarget(targetThread, activeWs, state.turns, state.settings);
    if (!isCLIProvider(threadTarget.provider) || (expectedTarget && (
      expectedTarget.provider !== threadTarget.provider || expectedTarget.sshHost !== threadTarget.sshHost ||
      expectedTarget.workingDir !== threadTarget.workingDir))) {
      throw new Error('The agent or working directory changed. Reopen the session picker.');
    }

    const provider = threadTarget.provider;
    const modelId = threadTarget.modelId;
    const effort = threadTarget.effort;
    const sshHost = threadTarget.sshHost;
    const workingDir = threadTarget.workingDir;
    const cliSessionKey = sshHost ? `${provider}@${sshHost}` : provider;

    const existingOwnTurns = state.turns.filter(t => t.threadId === targetThread.id);
    const ensureSessionAvailable = async () => {
      const stored = await db.threads.get(targetThread.id);
      if (!stored || !sameThreadBinding(stored, targetThread)) {
        throw new Error('The workspace changed. Reload and try again.');
      }
      const owner = await db.threads.filter(t =>
        t.cliSessions?.[cliSessionKey]?.sessionId === cleanSessionId).first();
      if (owner && owner.id !== targetThread.id) {
        throw new Error('This CLI session is attached to another chat. Open its existing chat to continue.');
      }
    };
    const sessionFor = (turns: Turn[]) => ({
      sessionId: cleanSessionId,
      lastTurnId: turns.at(-1)?.id ?? '__resumed_root__',
      contextTurnIds: turns.every(t => t.status === 'done') ? turns.map(t => t.id) : undefined,
      workingDir,
    });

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
        workspaceViewStates: recordWorkspaceViewState(prev.workspaceViewStates, {
          workspaceId: prev.activeWorkspaceId,
          threads: prev.threads,
          viewMode: 'focus',
          activeThreadId: targetThread.id,
          focusedTurnId: latestTurnId,
          splitThreadId: prev.splitThreadId,
        }),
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
        // Imported sessions form a linear chain. Recording just the previous
        // completed turn preserves transitive mute without quadratic ID storage.
        const previous = built.at(-1);
        const sourceIds = previous?.status === 'done' ? [previous.id] : previous?.sourceTurnIds ?? [];
        const answer = item.assistantResponse.trim();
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
          assistantResponse: answer,
          status: answer ? 'done' : 'error',
          errorMessage: answer ? undefined : 'The imported turn has no completed response.',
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
      const nextCliSessions = { [cliSessionKey]: sessionFor(builtTurns) };
      const isMultiRootProject =
        Boolean(activeWs?.projectId) &&
        state.threads.filter((t) => t.parentThreadId === null).length > 1;
      const nextThreadTitle = isMultiRootProject ? targetThread.title : cleanTitle;

      await db.transaction('rw', db.workspaces, db.threads, db.turns, async () => {
        await ensureSessionAvailable();
        if (await db.turns.where('threadId').equals(targetThread.id).count()) {
          throw new Error('The target conversation is no longer empty. Reload and try again.');
        }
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

      if (get().activeWorkspaceId !== targetThread.workspaceId) return;
      const lastFocusId = builtTurns.at(-1)?.id ?? null;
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
        workspaceViewStates: recordWorkspaceViewState(prev.workspaceViewStates, {
          workspaceId: targetThread.workspaceId,
          threads: prev.threads,
          viewMode: 'focus',
          activeThreadId: targetThread.id,
          focusedTurnId: lastFocusId,
          splitThreadId: null,
        }),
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
        );
      if (!matchThread) throw new Error('This agent and folder are no longer in the project.');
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
    initialThreads = initialThreads.map((t) =>
      t.id === resumedRootId
        ? {
            ...t,
            agentModelId: modelId,
            agentEffort: effort,
            cliSessions: {
              [cliSessionKey]: sessionFor(builtTurns),
            },
          }
        : t
    );

    await db.transaction('rw', db.projects, db.workspaces, db.threads, db.turns, async () => {
      await ensureSessionAvailable();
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
      workspaceViewStates: recordWorkspaceViewState(
        prev.activeWorkspaceId
          ? recordWorkspaceViewState(prev.workspaceViewStates, {
              workspaceId: prev.activeWorkspaceId,
              threads: prev.threads,
              viewMode: prev.viewMode,
              activeThreadId: prev.activeThreadId,
              focusedTurnId: prev.focusedTurnId,
              splitThreadId: prev.splitThreadId,
            })
          : prev.workspaceViewStates,
        {
          workspaceId: newWs.id,
          threads: initialThreads,
          viewMode: 'focus',
          activeThreadId: resumedRootId,
          focusedTurnId: lastFocusId,
          splitThreadId: null,
        }
      ),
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
            error: res.error ? redactSensitiveText(res.error) : null,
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
            error: redactSensitiveText(err),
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
      if (rootCount > 1) {
        void get().requestRemoveSquadAgent(target.workspaceId, target.id);
        return;
      }
      get().requestDeleteWorkspace(target.workspaceId);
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
    const allTurns = get().turns;
    const deletedTurnIds = new Set(allTurns.filter((t) => toDelete.has(t.threadId)).map((t) => t.id));
    const detachedMergeCount = allTurns.filter(
      (t) =>
        t.kind === 'merge' &&
        !toDelete.has(t.threadId) &&
        ((t.mergedFromThreadId && toDelete.has(t.mergedFromThreadId)) ||
          Boolean(t.sourceTurnIds?.some((id) => deletedTurnIds.has(id))))
    ).length;

    const { identityMap } = computeWorkspaceBranchIdentities(allThreads);
    const branchLabel = identityMap.get(threadId)?.name ?? target.title;
    set({
      deleteConfirmTarget: {
        kind: 'thread',
        threadId: target.id,
        title: branchLabel,
        detachedMergeCount,
      },
    });
  },

  requestRemoveSquadAgent: async (workspaceId, rootThreadId) => {
    const state = get();
    const ws = state.workspaces.find((w) => w.id === workspaceId);
    if (!ws) return;

    const isActive = state.activeWorkspaceId === workspaceId;
    const wsThreads = isActive
      ? state.threads
      : await db.threads.where('workspaceId').equals(workspaceId).toArray();
    const wsTurns = isActive
      ? state.turns
      : await db.turns.where('workspaceId').equals(workspaceId).toArray();

    const target = wsThreads.find((t) => t.id === rootThreadId && t.parentThreadId === null);
    if (!target) return;

    const rootCount = wsThreads.filter((t) => t.parentThreadId === null).length;
    if (rootCount <= 1) {
      get().requestDeleteWorkspace(workspaceId);
      return;
    }

    const toDelete = new Set<string>([rootThreadId]);
    let added = true;
    while (added) {
      added = false;
      for (const t of wsThreads) {
        if (t.parentThreadId && toDelete.has(t.parentThreadId) && !toDelete.has(t.id)) {
          toDelete.add(t.id);
          added = true;
        }
      }
    }

    const deletedTurnIds = new Set(wsTurns.filter((t) => toDelete.has(t.threadId)).map((t) => t.id));
    const detachedMergeCount = wsTurns.filter(
      (t) =>
        t.kind === 'merge' &&
        !toDelete.has(t.threadId) &&
        ((t.mergedFromThreadId && toDelete.has(t.mergedFromThreadId)) ||
          Boolean(t.sourceTurnIds?.some((id) => deletedTurnIds.has(id))))
    ).length;

    const resolved = resolveThreadTarget(target, ws, wsTurns, state.settings);
    const agentLabel = PROVIDER_MODELS[resolved.provider]?.label ?? resolved.provider;
    const hostLabel = resolved.sshHost || 'This computer';
    const title = `${agentLabel} @ ${hostLabel}`;

    set({
      deleteConfirmTarget: {
        kind: 'squad-agent',
        workspaceId,
        rootThreadId,
        title,
        detachedMergeCount,
      },
    });
  },

  removeSquadAgent: async (workspaceId, rootThreadId) => {
    const wsThreads = await db.threads.where('workspaceId').equals(workspaceId).toArray();
    const target = wsThreads.find((t) => t.id === rootThreadId && t.parentThreadId === null);
    if (!target) return;

    const rootCount = wsThreads.filter((t) => t.parentThreadId === null).length;
    if (rootCount <= 1) {
      await get().deleteWorkspace(workspaceId);
      return;
    }

    const toDelete = new Set<string>([rootThreadId]);
    let added = true;
    while (added) {
      added = false;
      for (const t of wsThreads) {
        if (t.parentThreadId && toDelete.has(t.parentThreadId) && !toDelete.has(t.id)) {
          toDelete.add(t.id);
          added = true;
        }
      }
    }

    const wsTurns = await db.turns.where('workspaceId').equals(workspaceId).toArray();
    const deletedTurnIds = new Set(wsTurns.filter((t) => toDelete.has(t.threadId)).map((t) => t.id));

    // Preserve any merged conclusions already delivered to surviving agents as standalone snapshots
    const detachedPatches = new Map<
      string,
      {
        sourceTurnIds: string[];
        mergedFromThreadId: undefined;
        mergedFromTurnId: undefined;
        mergedFromAgentLabel: string;
      }
    >();
    for (const turn of wsTurns) {
      if (turn.kind !== 'merge' || toDelete.has(turn.threadId)) continue;
      const referencesDeleted =
        (turn.mergedFromThreadId && toDelete.has(turn.mergedFromThreadId)) ||
        Boolean(turn.sourceTurnIds?.some((id) => deletedTurnIds.has(id)));
      if (!referencesDeleted) continue;

      const nextSourceTurnIds = (turn.sourceTurnIds ?? []).filter((id) => !deletedTurnIds.has(id));
      const baseLabel = turn.mergedFromAgentLabel?.trim() || '';
      const nextAgentLabel = baseLabel
        ? baseLabel.endsWith('· removed')
          ? baseLabel
          : `${baseLabel} · removed`
        : 'removed';

      detachedPatches.set(turn.id, {
        sourceTurnIds: nextSourceTurnIds,
        mergedFromThreadId: undefined,
        mergedFromTurnId: undefined,
        mergedFromAgentLabel: nextAgentLabel,
      });
    }

    const deleteIds = Array.from(toDelete);
    stopMatchingRuns((run) => toDelete.has(run.threadId));

    await db.transaction('rw', db.threads, db.turns, async () => {
      for (const [turnId, patch] of detachedPatches.entries()) {
        await db.turns.update(turnId, patch);
      }
      for (const id of deleteIds) {
        await db.turns.where('threadId').equals(id).delete();
        await db.threads.delete(id);
      }
    });

    if (get().activeWorkspaceId === workspaceId) {
      set((prev) => {
        const remainingThreads = prev.threads.filter((t) => !toDelete.has(t.id));
        const remainingTurns = prev.turns
          .filter((t) => !toDelete.has(t.threadId))
          .map((t) => {
            const patch = detachedPatches.get(t.id);
            return patch ? { ...t, ...patch } : t;
          });
        const nextActive =
          prev.activeThreadId && toDelete.has(prev.activeThreadId)
            ? remainingThreads.find((t) => t.parentThreadId === null)?.id ??
              remainingThreads[0]?.id ??
              null
            : prev.activeThreadId;
        const nextSplit =
          prev.splitThreadId && toDelete.has(prev.splitThreadId) ? null : prev.splitThreadId;
        const nextFocused =
          prev.focusedTurnId && deletedTurnIds.has(prev.focusedTurnId) ? null : prev.focusedTurnId;
        return {
          threads: remainingThreads,
          turns: remainingTurns,
          activeThreadId: nextActive,
          focusedTurnId: nextFocused,
          splitThreadId: nextSplit,
          workspaceViewStates: recordWorkspaceViewState(prev.workspaceViewStates, {
            workspaceId: prev.activeWorkspaceId,
            threads: remainingThreads,
            viewMode: prev.viewMode,
            activeThreadId: nextActive,
            focusedTurnId: nextFocused,
            splitThreadId: nextSplit,
          }),
        };
      });
    }

    void get().refreshWorkspaceMeta();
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
    } else if (pending.kind === 'squad-agent') {
      await get().removeSquadAgent(pending.workspaceId, pending.rootThreadId);
    } else if (pending.kind === 'project') {
      await get().deleteProject(pending.projectId);
    }
  },

  goBack: () => visitHistory(-1),
  goForward: () => visitHistory(1),
  navigateToTarget: ({ workspaceId, threadId, turnId = null, viewMode = 'focus' }) =>
    visitTarget({workspaceId, activeThreadId: threadId, focusedTurnId: turnId, viewMode}),

  updateSettings: (patch) => {
    const current = get().settings;
    const next: ProviderSettings = { ...current, ...patch };

    if (patch.openaiBaseUrl !== undefined && next.openaiApiKey &&
        (!patch.openaiApiKey || patch.openaiApiKey === current.openaiApiKey)) {
      try {
        if (
          normalizeEndpointBaseUrl(current.openaiBaseUrl) !==
          normalizeEndpointBaseUrl(next.openaiBaseUrl)
        ) {
          next.openaiApiKey = '';
        }
      } catch {
        next.openaiApiKey = '';
      }
    }
    saveSettingsToStorage(next);
    const changed = apiProviders.filter(
      (provider) =>
        current[`${provider}ApiKey`] !== next[`${provider}ApiKey`] ||
        (provider === 'openai' && current.openaiBaseUrl !== next.openaiBaseUrl)
    );
    if (!changed.length) {
      set({ settings: next });
      return;
    }
    cancelModelRequests(changed);
    const providerModels = { ...get().providerModels };
    const loadingProviderModels = { ...get().loadingProviderModels };
    for (const provider of changed) {
      delete providerModels[provider];
      delete loadingProviderModels[provider];
    }
    set({ settings: next, providerModels, loadingProviderModels });
    if (!get().isSettingsOpen) void get().refreshAvailableModels(false);
  },

  applyProviderSettingsDraft: async (draft, opts) => {
    const urlCheck = classifyEndpointBaseUrl(draft.openaiBaseUrl);
    if (!urlCheck.ok) {
      throw new Error(urlCheck.reason);
    }

    const prevSettings = get().settings;
    const res = await applyCredentialsDraft(draft, opts);
    if (res.stale) {
      return res.saveResult;
    }

    let desiredActive = draft.activeProvider;
    if (prevSettings.activeProvider === 'demo' && draft.activeProvider === 'demo') {
      if (res.appliedKeys.openaiApiKey) desiredActive = 'openai';
      else if (res.appliedKeys.anthropicApiKey) desiredActive = 'anthropic';
      else if (res.appliedKeys.geminiApiKey) desiredActive = 'gemini';
    }

    const mergedRaw: ProviderSettings = {
      ...prevSettings,
      ...draft,
      activeProvider: desiredActive,
      openaiBaseUrl: res.normalizedOpenAIBaseUrl,
      openaiApiKey: res.appliedKeys.openaiApiKey,
      anthropicApiKey: res.appliedKeys.anthropicApiKey,
      geminiApiKey: res.appliedKeys.geminiApiKey,
      approvedLocalEndpoints: res.approvedLocalEndpoints,
      sshServers: get().settings.sshServers,
      collapsedSpaces: get().settings.collapsedSpaces,
      rootSidebarWidth: get().settings.rootSidebarWidth,
    };

    const nextSettings = sanitizeActiveProvider(mergedRaw, get().cliStatus);

    const changedProviders = apiProviders.filter((provider) => {
      const keyChanged = prevSettings[`${provider}ApiKey`] !== nextSettings[`${provider}ApiKey`];
      const urlChanged =
        provider === 'openai' && prevSettings.openaiBaseUrl !== nextSettings.openaiBaseUrl;
      const unapproved = getEndpointStatus(provider, nextSettings) !== 'approved';
      return keyChanged || urlChanged || unapproved;
    });

    if (changedProviders.length > 0) {
      cancelModelRequests(changedProviders);
    }
    const providerModels = { ...get().providerModels };
    const loadingProviderModels = { ...get().loadingProviderModels };
    for (const provider of changedProviders) {
      delete providerModels[provider];
      delete loadingProviderModels[provider];
    }

    credentialsLoaded = true;
    saveSettingsToStorage(nextSettings);
    set({
      settings: nextSettings,
      providerModels,
      loadingProviderModels,
      credentialStorageStatus: res.saveResult.status,
      corruptedStorePreserved: isCorruptedCredentialStorePreserved(),
      pendingLegacyNotice: getPendingLegacyCredentialNotice(),
    });

    void get().refreshAvailableModels(true);
    return res.saveResult;
  },

  retryLegacyCredentialMigration: async () => {
    const credRes = await loadCredentials(get().settings.openaiBaseUrl);
    const merged = sanitizeActiveProvider(
      {
        ...get().settings,
        openaiApiKey: credRes.openaiApiKey,
        anthropicApiKey: credRes.anthropicApiKey,
        geminiApiKey: credRes.geminiApiKey,
        approvedLocalEndpoints: getApprovedKeylessLocalEndpoints(),
      },
      get().cliStatus
    );
    credentialsLoaded = true;
    saveSettingsToStorage(merged);
    set({
      settings: merged,
      credentialStorageStatus: credRes.storageStatus,
      corruptedStorePreserved: credRes.corruptedStorePreserved,
      pendingLegacyNotice: credRes.pendingLegacyNotice,
    });
    void get().refreshAvailableModels(true);
    return { status: credRes.storageStatus };
  },

  discardLegacyCredentials: () => {
    discardPendingLegacyCredentials();
    set({ pendingLegacyNotice: null });
    saveSettingsToStorage(get().settings);
  },

  refreshAvailableModels: async (force = false) => {
    const { settings, providerModels } = get();
    await Promise.all(
      apiProviders.map(async (provider) => {
        if (getEndpointStatus(provider, settings) !== 'approved') {
          cancelModelRequests([provider]);
          return;
        }
        let endpointKey: string;
        try {
          endpointKey = `${provider}|${getProviderBaseUrl(provider, settings)}`;
        } catch {
          return;
        }
        const existingReq = modelRequests.get(provider);
        if (
          !force &&
          (providerModels[provider]?.length || existingReq?.endpointKey === endpointKey)
        ) {
          return;
        }
        cancelModelRequests([provider]);
        const controller = new AbortController();
        const token = Symbol();
        modelRequests.set(provider, { token, endpointKey, controller });
        set((state) => ({
          loadingProviderModels: { ...state.loadingProviderModels, [provider]: true },
        }));

        const models = await fetchProviderModels(provider, settings, controller.signal);

        const activeReq = modelRequests.get(provider);
        if (controller.signal.aborted || !activeReq || activeReq.token !== token) {
          return;
        }
        modelRequests.delete(provider);

        const latestSettings = get().settings;
        let latestKey = '';
        try {
          latestKey = `${provider}|${getProviderBaseUrl(provider, latestSettings)}`;
        } catch {
          latestKey = '';
        }
        if (
          getEndpointStatus(provider, latestSettings) !== 'approved' ||
          latestKey !== endpointKey
        ) {
          set((state) => {
            const nextLoading = { ...state.loadingProviderModels };
            delete nextLoading[provider];
            return { loadingProviderModels: nextLoading };
          });
          return;
        }

        set((state) => ({
          providerModels: { ...state.providerModels, [provider]: models },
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
    const inSplit =
      !state.threads.some((t) => t.id === parentThreadId) &&
      state.splitThreads.some((t) => t.id === parentThreadId);
    const wsId = inSplit ? state.splitWorkspaceId : state.activeWorkspaceId;
    const poolThreads = inSplit ? state.splitThreads : state.threads;
    const poolTurns = inSplit ? state.splitTurns : state.turns;
    if (!wsId) throw new Error('No active session.');

    const parentThread = poolThreads.find((t) => t.id === parentThreadId);
    const report = state.buildContextReport(parentThreadId);
    if (!parentThread || !report) return '';
    const fork = report.ownTurns.find(t => t.id === forkFromTurnId);
    const prefix = forkSnapshot ?? (fork?.status === 'streaming' ? fork.assistantResponse : undefined);
    if (forkFromTurnId !== null && !fork) return '';
    if (prefix !== undefined && !fork?.assistantResponse.startsWith(prefix)) return '';
    if (anchorSnippet && !fork) return '';
    const siblings = poolThreads.filter((t) => t.parentThreadId === parentThreadId);
    const now = Date.now();

    const basePos = parentThread?.position ?? { x: 310, y: 56 };
    const initialPos = {
      x: basePos.x + siblings.length * 400,
      y: basePos.y + 330,
    };

    const wsForFork = state.workspaces.find((w) => w.id === wsId);
    const parentTarget = resolveThreadTarget(parentThread, wsForFork, poolTurns, state.settings);

    const newThread: ThreadNode = {
      id: uid('th'),
      workspaceId: wsId,
      title: summarizeTitle(prompt || anchorSnippet || 'Child branch'),
      parentThreadId,
      forkFromTurnId,
      forkSnapshot: prefix,
      anchorSnippet: anchorSnippet?.trim() || undefined,
      colorAccent: ACCENTS[(poolThreads.length + 1) % ACCENTS.length],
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

    // Serialize with deletes and workspace changes; a fork never inherits a stale target.
    const saved = await db.transaction('rw', db.threads, db.turns, async () => {
      const stored = await db.threads.get(parentThreadId);
      if (!stored || !sameThreadBinding(stored, parentThread)) return false;
      if (fork?.status === 'streaming') {
        await db.turns.where('id').equals(fork.id).modify(t => {
          if (t.status === 'streaming' && fork.assistantResponse.startsWith(t.assistantResponse)) {
            t.assistantResponse = fork.assistantResponse;
          }
        });
      }
      await db.threads.add(newThread);
      return true;
    });
    if (!saved) {
      contextChanged();
      return '';
    }

    const nextThreads = [...poolThreads, newThread];
    const layoutMap = computeAutoLayout(nextThreads, 'TB', true);
    const positionedThreads = nextThreads.map((t) => {
      const p = layoutMap.get(t.id);
      return p && !t.hasManualPosition ? { ...t, position: p } : t;
    });

    await Promise.all(
      positionedThreads.map((t) => db.threads.update(t.id, { position: t.position }))
    );

    const curAfter = get();
    const isActiveTarget = curAfter.activeWorkspaceId === wsId;
    const isSplitTarget = curAfter.splitWorkspaceId === wsId && curAfter.splitWorkspaceId !== curAfter.activeWorkspaceId;
    if ((!isActiveTarget && !isSplitTarget) || !curAfter.buildContextReport(parentThreadId)) return newThread.id;

    set((prev) => {
      if (isSplitTarget && prev.splitWorkspaceId === wsId) {
        const updatedSplitThreads = [
          ...prev.splitThreads.map((t) => {
            const position = layoutMap.get(t.id);
            return position && !t.hasManualPosition ? { ...t, position } : t;
          }),
          positionedThreads[positionedThreads.length - 1],
        ];
        return {
          splitThreads: updatedSplitThreads,
          ...(openMode === 'focus' || openMode === 'split' ? { splitThreadId: newThread.id } : {}),
        };
      }
      const updatedThreads = [
        ...prev.threads.map((t) => {
          const position = layoutMap.get(t.id);
          return position && !t.hasManualPosition ? { ...t, position } : t;
        }),
        positionedThreads[positionedThreads.length - 1],
      ];
      return {
        threads: updatedThreads,
        ...(openMode === 'focus'
          ? {
              activeThreadId: newThread.id,
              focusedTurnId: null,
              splitThreadId: null,
              viewMode: 'focus' as ViewMode,
              workspaceViewStates: recordWorkspaceViewState(prev.workspaceViewStates, {
                workspaceId: wsId,
                threads: updatedThreads,
                viewMode: 'focus',
                activeThreadId: newThread.id,
                focusedTurnId: null,
                splitThreadId: null,
              }),
              ...pushNavSnapshot(prev, {
                workspaceId: wsId,
                viewMode: 'focus',
                activeThreadId: newThread.id,
                focusedTurnId: null,
              }),
            }
          : openMode === 'split'
          ? {
              splitThreadId: newThread.id,
              workspaceViewStates: recordWorkspaceViewState(prev.workspaceViewStates, {
                workspaceId: wsId,
                threads: updatedThreads,
                viewMode: prev.viewMode,
                activeThreadId: prev.activeThreadId,
                focusedTurnId: prev.focusedTurnId,
                splitThreadId: newThread.id,
              }),
            }
          : {}),
      };
    });

    await get().refreshWorkspaceMeta();

    if (prompt.trim()) {
      await get().sendPromptInThread(newThread.id, prompt.trim());
    }

    return newThread.id;
  },

  createBranchFromThreadHead: async (parentThreadId) => {
    const report = get().buildContextReport(parentThreadId);
    if (!report) return '';
    const allowed = new Set(mergeInputs(report).map(t => t.id));
    const latest = report.ownTurns.slice().reverse().find(t =>
      allowed.has(t.id) || (t.status === 'streaming' && !t.excludedFromContext));
    return get().branchFromTurnAndAsk({
      parentThreadId,
      forkFromTurnId: latest?.id ?? null,
      prompt: '',
      openMode: 'focus',
    });
  },

  sendPromptInThread: (threadId, prompt, attachments) => withRunLock(threadId, async () => {
    const trimmed = prompt.trim();
    const hasAttachments = Boolean(attachments && attachments.length > 0);
    if (!trimmed && !hasAttachments) return;

    const displayPrompt =
      trimmed ||
      `Analyze attached context (${attachments!.map((a) => a.name).join(', ')})`;

    const state = get();
    const inSplit =
      !state.threads.some((t) => t.id === threadId) &&
      state.splitThreads.some((t) => t.id === threadId);
    const poolThreads = inSplit ? state.splitThreads : state.threads;
    const poolTurns = inSplit ? state.splitTurns : state.turns;
    const thread = poolThreads.find((t) => t.id === threadId);
    if (!thread) return;

    const threadTurns = poolTurns
      .filter((t) => t.threadId === threadId)
      .sort((a, b) => a.index - b.index);

    const report = get().buildContextReport(threadId);
    if (!report || report.ownTurns.length !== threadTurns.length) return contextChanged();
    const settings = get().settings;
    const wsObj = state.workspaces.find((w) => w.id === thread.workspaceId);
    const threadTarget = resolveThreadTarget(thread, wsObj, poolTurns, settings);
    const provider = threadTarget.provider;
    const modelId = threadTarget.modelId;

    const isMultiAgentProjectWs = Boolean(
      wsObj?.projectId && poolThreads.filter((t) => t.parentThreadId === null).length > 1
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
    let appliedProvisionalTitle: string | null = null;

    if (threadTurns.length === 0 && isDefaultTitle) {
      const provisionalTitle = summarizeTitle(displayPrompt);
      appliedProvisionalTitle = provisionalTitle;
      await db.threads.update(threadId, { title: provisionalTitle });
      set((prev) => ({
        threads: prev.threads.map((t) =>
          t.id === threadId ? { ...t, title: provisionalTitle } : t
        ),
      }));
      if (!isMultiAgentProjectWs && thread.parentThreadId === null) {
        await get().renameWorkspace(thread.workspaceId, provisionalTitle);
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

    set((prev) => {
      const isActiveWs = prev.activeWorkspaceId === thread.workspaceId;
      const isSplitWs = prev.splitWorkspaceId === thread.workspaceId;
      if (!isActiveWs && !isSplitWs) return {};
      const patchThread = (t: ThreadNode) =>
        t.id === threadId
          ? {
              ...t,
              updatedAt: now,
              agentProvider: provider,
              agentModelId: modelId,
              agentEffort: activeEffort,
              ...(isCLIProvider(provider) ? { cliSessions: inactiveSessions(t) } : {}),
            }
          : t;
      return {
        ...(isActiveWs
          ? { turns: [...prev.turns, newTurn], threads: prev.threads.map(patchThread) }
          : {}),
        ...(isSplitWs
          ? { splitTurns: [...prev.splitTurns, newTurn], splitThreads: prev.splitThreads.map(patchThread) }
          : {}),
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
      };
    });
    void get().refreshWorkspaceMeta();

    const controller = new AbortController();
    const runWsId = thread.workspaceId;
    const zoneRootId = getRootAncestorId(threadId, poolThreads);
    const knownWsRootIds = Array.from(
      new Set([
        ...poolThreads
          .filter((t) => t.workspaceId === runWsId && t.parentThreadId === null)
          .map((t) => t.id),
        ...(state.workspaceMeta[runWsId]?.rootAgents?.map((a) => a.rootThreadId) ?? []),
        zoneRootId,
      ])
    );

    activeRuns.set(newTurn.id, {controller, threadId, workspaceId: runWsId});
    set((prev) => {
      const nextAwaitingRoots = { ...prev.awaitingRootThreadIds };
      delete nextAwaitingRoots[zoneRootId];
      const nextCompletedRoots = { ...prev.completedRootThreadIds };
      delete nextCompletedRoots[zoneRootId];

      const anyOtherZoneAwaiting = knownWsRootIds.some((rid) => Boolean(nextAwaitingRoots[rid]));
      const nextAwaitingWs = { ...prev.awaitingWorkspaceIds };
      if (!anyOtherZoneAwaiting) {
        delete nextAwaitingWs[runWsId];
      }
      const nextCompleted = { ...prev.completedWorkspaceIds };
      delete nextCompleted[runWsId];
      return {
        runningWorkspaceIds: {
          ...prev.runningWorkspaceIds,
          [runWsId]: (prev.runningWorkspaceIds[runWsId] ?? 0) + 1,
        },
        runningRootThreadIds: {
          ...prev.runningRootThreadIds,
          [zoneRootId]: (prev.runningRootThreadIds[zoneRootId] ?? 0) + 1,
        },
        awaitingRootThreadIds: nextAwaitingRoots,
        completedRootThreadIds: nextCompletedRoots,
        awaitingWorkspaceIds: nextAwaitingWs,
        completedWorkspaceIds: nextCompleted,
      };
    });

    let accumulated = '';
    let accumulatedThinking = '';
    let firstThinkingAt: number | null = null;
    let lastThinkingAt: number | null = null;
    let finalizedThinkingDurationMs: number | undefined = undefined;
    let liveWorkSteps: AgentWorkStep[] = [];
    let liveOptionQuestions: AgentOptionQuestion[] = [];
    let lastDbFlush = 0;
    let lastThinkingDbFlush = 0;
    let lastStepsDbFlush = 0;
    let capturedCliSessionId: string | null = null;
    let turnSucceeded = false;
    let turnNeedsUserInput = false;

    const pacer = createSmoothStreamPacer({
      onUpdate: (displayed) => {
        set((prev) => ({
          turns: prev.turns.map((t) =>
            t.id === newTurn.id ? { ...t, assistantResponse: displayed } : t
          ),
          splitTurns: prev.splitTurns.map((t) =>
            t.id === newTurn.id ? { ...t, assistantResponse: displayed } : t
          ),
        }));
        const ts = Date.now();
        if (ts - lastDbFlush > 280) {
          lastDbFlush = ts;
          void db.turns.update(newTurn.id, { assistantResponse: displayed });
        }
      },
    });
    controller.signal.addEventListener('abort', () => pacer.abort(), { once: true });

    const effectiveSshHost = threadTarget.sshHost ?? undefined;
    const effectiveCliCwd = threadTarget.workingDir;
    const cliSessionKey = effectiveSshHost ? `${provider}@${effectiveSshHost}` : provider;

    const native = isCLIProvider(provider)
      ? nativeSessionFor(report, provider, cliSessionKey, effectiveCliCwd) : {};

    try {
      const current = get().buildContextReport(threadId);
      if (!current || current.ownTurns.at(-1)?.id !== newTurn.id ||
          current.targetThread.workingDir !== thread.workingDir ||
          !sameInputs(current.effectiveTurns.map(t => t.turn), report.effectiveTurns.map(t => t.turn))) {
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
              ...native,
              onSessionId: (sid) => {
                capturedCliSessionId = sid;
              },
            }
          : undefined,
        signal: controller.signal,
        onThinkingDelta: (thoughtChunk) => {
          if (!thoughtChunk) return;
          const ts = Date.now();
          if (firstThinkingAt === null) firstThinkingAt = ts;
          lastThinkingAt = ts;
          accumulatedThinking += thoughtChunk;
          const snapshot = accumulatedThinking;
          set((prev) => ({
            turns: prev.turns.map((t) =>
              t.id === newTurn.id ? { ...t, thinkingText: snapshot } : t
            ),
          }));
          if (ts - lastThinkingDbFlush > 260) {
            lastThinkingDbFlush = ts;
            void db.turns.update(newTurn.id, { thinkingText: snapshot });
          }
        },
        onWorkStep: (step) => {
          const existingIdx = liveWorkSteps.findIndex((s) => s.id === step.id);
          if (existingIdx >= 0) {
            liveWorkSteps = liveWorkSteps.map((s, idx) =>
              idx === existingIdx ? { ...s, ...step } : s
            );
          } else {
            liveWorkSteps = [...liveWorkSteps, step];
          }
          const snapshot = liveWorkSteps;
          set((prev) => ({
            turns: prev.turns.map((t) =>
              t.id === newTurn.id ? { ...t, workSteps: snapshot } : t
            ),
          }));
          const ts = Date.now();
          if (ts - lastStepsDbFlush > 250 || step.status !== 'running') {
            lastStepsDbFlush = ts;
            void db.turns.update(newTurn.id, { workSteps: snapshot });
          }
        },
        onOptionQuestions: (questions) => {
          if (!Array.isArray(questions) || questions.length === 0) return;
          const byId = new Map(liveOptionQuestions.map((q) => [q.id, q]));
          for (const q of questions) {
            if (q && q.id && Array.isArray(q.options) && q.options.length > 0) {
              byId.set(q.id, q);
            }
          }
          liveOptionQuestions = Array.from(byId.values());
          const snapshot = liveOptionQuestions;
          set((prev) => ({
            turns: prev.turns.map((t) =>
              t.id === newTurn.id ? { ...t, optionQuestions: snapshot } : t
            ),
          }));
          void db.turns.update(newTurn.id, { optionQuestions: snapshot });
        },
        onDelta: (delta) => {
          const ts = Date.now();
          accumulated += delta;
          if (firstThinkingAt === null && /<think>/i.test(accumulated)) {
            firstThinkingAt = ts;
          }
          if (firstThinkingAt !== null && finalizedThinkingDurationMs === undefined) {
            const hasClosedInlineThink = /<\/think>/i.test(accumulated);
            const hasExplicitThinking = accumulatedThinking.trim().length > 0;
            if (hasExplicitThinking || hasClosedInlineThink) {
              finalizedThinkingDurationMs = Math.max(1000, ts - firstThinkingAt);
              const dur = finalizedThinkingDurationMs;
              set((prev) => ({
                turns: prev.turns.map((t) =>
                  t.id === newTurn.id ? { ...t, thinkingDurationMs: dur } : t
                ),
              }));
            }
          }
          pacer.push(delta);
        },
      });

      controller.signal.throwIfAborted();
      if (!accumulated.trim()) throw new Error('Empty response received.');
      await pacer.finish();
      controller.signal.throwIfAborted();
      if (liveWorkSteps.some((s) => s.status === 'running')) {
        liveWorkSteps = liveWorkSteps.map((s) =>
          s.status === 'running' ? { ...s, status: 'done' as const } : s
        );
      }
      const inlineExtracted = extractInlineThinkTag(accumulated);
      const mergedThinking = [accumulatedThinking.trim(), inlineExtracted.inlineThinking]
        .filter(Boolean)
        .join('\n\n')
        .trim();
      const finalThinkingText = mergedThinking.length > 0 ? mergedThinking : undefined;
      if (finalThinkingText && finalizedThinkingDurationMs === undefined && firstThinkingAt !== null) {
        finalizedThinkingDurationMs = Math.max(
          1000,
          (lastThinkingAt ?? Date.now()) - firstThinkingAt
        );
      }
      const finalAnswerText =
        inlineExtracted.inlineThinking && inlineExtracted.cleanMarkdown.trim()
          ? inlineExtracted.cleanMarkdown
          : accumulated;

      const finalSteps = liveWorkSteps.length > 0 ? liveWorkSteps : undefined;
      const finalOptions = liveOptionQuestions.length > 0 ? liveOptionQuestions : undefined;
      // Commit the response and its session stamp together. Never re-bind a
      // failed command, a deleted turn, or the parent ID returned as a fork.
      const sid = capturedCliSessionId || native.resumeSessionId;
      const nextCliSessions = sid && sid !== native.forkSessionId && isCLIProvider(provider)
        ? { [cliSessionKey]: {
            sessionId: sid,
            lastTurnId: newTurn.id,
            contextTurnIds: [...sourceTurnIds, newTurn.id],
            workingDir: effectiveCliCwd,
          } }
        : undefined;
      const committed = await db.transaction('rw', db.threads, db.turns, async () => {
        const stored = await db.turns.get(newTurn.id);
        if (stored?.status !== 'streaming') return false;
        await db.turns.update(newTurn.id, {
          assistantResponse: finalAnswerText,
          status: 'done',
          ...(finalThinkingText ? { thinkingText: finalThinkingText } : {}),
          ...(finalThinkingText && finalizedThinkingDurationMs
            ? { thinkingDurationMs: finalizedThinkingDurationMs }
            : {}),
          ...(finalSteps ? { workSteps: finalSteps } : {}),
          ...(finalOptions ? { optionQuestions: finalOptions } : {}),
        });
        if (isCLIProvider(provider)) await db.threads.update(threadId, {cliSessions: nextCliSessions});
        return true;
      });
      if (!committed) return;
      turnSucceeded = true;
      turnNeedsUserInput =
        resolveTurnOptionDisplay({
          id: newTurn.id,
          assistantResponse: finalAnswerText,
          optionQuestions: finalOptions,
        }).questions.length > 0;
      set((prev) => {
        const patchDone = (t: Turn) =>
          t.id === newTurn.id
            ? {
                ...t,
                assistantResponse: finalAnswerText,
                status: 'done' as const,
                ...(finalThinkingText ? { thinkingText: finalThinkingText } : {}),
                ...(finalThinkingText && finalizedThinkingDurationMs
                  ? { thinkingDurationMs: finalizedThinkingDurationMs }
                  : {}),
                ...(finalSteps ? { workSteps: finalSteps } : {}),
                ...(finalOptions ? { optionQuestions: finalOptions } : {}),
              }
            : t;
        const patchThread = (t: ThreadNode) =>
          t.id === threadId ? { ...t, cliSessions: nextCliSessions } : t;
        return {
          turns: prev.turns.map(patchDone),
          splitTurns: prev.splitTurns.map(patchDone),
          threads: isCLIProvider(provider) ? prev.threads.map(patchThread) : prev.threads,
          splitThreads: isCLIProvider(provider) ? prev.splitThreads.map(patchThread) : prev.splitThreads,
        };
      });

      // 메인 답변이 끝난 뒤 LLM 제목 요약 실행 (API 및 CLI 에이전트 모두 지원, 세션 오염 없음)
      if (shouldAutoSummarizeRoot && provider !== 'demo') {
        const targetWsId = thread.workspaceId;
        void generateChatTitle({
          userPrompt: displayPrompt,
          assistantSnippet: accumulated,
          settings,
          provider,
          modelId,
          sshHost: effectiveSshHost,
          cliSessionId: sid,
        }).then(async (generated) => {
          const finalTitle = (generated || '').trim();
          if (!finalTitle) return;
          const currentWs = get().workspaces.find((w) => w.id === targetWsId);
          // 사용자가 수동으로 이름을 바꾼 경우 덮어쓰지 않음
          if (
            !currentWs ||
            (currentWs.title !== initialWsTitleBeforeSend &&
              currentWs.title !== appliedProvisionalTitle)
          ) {
            return;
          }
          await Promise.all([
            db.workspaces.update(targetWsId, { title: finalTitle }),
            db.threads.update(threadId, { title: finalTitle }),
          ]);
          set((prev) => ({
            workspaces: prev.workspaces.map((w) =>
              w.id === targetWsId ? { ...w, title: finalTitle } : w
            ),
            threads: prev.threads.map((t) =>
              t.id === threadId ? { ...t, title: finalTitle } : t
            ),
          }));
        });
      }
    } catch (err) {
      pacer.abort();
      const visiblePartial = pacer.getDisplayedText() || accumulated;
      const errorMessage = controller.signal.aborted ? 'Generation stopped.'
        : redactSensitiveText(err);
      if (liveWorkSteps.some((s) => s.status === 'running')) {
        liveWorkSteps = liveWorkSteps.map((s) =>
          s.status === 'running' ? { ...s, status: 'error' as const } : s
        );
      }
      const failedSteps = liveWorkSteps.length > 0 ? liveWorkSteps : undefined;
      const partialThinking = accumulatedThinking.trim() || undefined;
      const failure = {
        status: 'error' as const,
        errorMessage,
        assistantResponse: visiblePartial,
        ...(partialThinking ? { thinkingText: partialThinking } : {}),
        ...(failedSteps ? { workSteps: failedSteps } : {}),
      };
      await db.transaction('rw', db.turns, db.threads, async () => {
        if (await db.turns.update(newTurn.id, failure) && isCLIProvider(provider)) {
          await db.threads.update(threadId, {cliSessions: undefined});
        }
      });
      set(prev => ({
        turns: prev.turns.map(t => t.id === newTurn.id ? {...t, ...failure} : t),
        splitTurns: prev.splitTurns.map(t => t.id === newTurn.id ? {...t, ...failure} : t),
        threads: isCLIProvider(provider)
          ? prev.threads.map(t => t.id === threadId ? {...t, cliSessions: undefined} : t)
          : prev.threads,
        splitThreads: isCLIProvider(provider)
          ? prev.splitThreads.map(t => t.id === threadId ? {...t, cliSessions: undefined} : t)
          : prev.splitThreads,
      }));
    } finally {
      activeRuns.delete(newTurn.id);
      set((prev) => {
        const remainingCount = Math.max(0, (prev.runningWorkspaceIds[runWsId] ?? 1) - 1);
        const nextRunning = { ...prev.runningWorkspaceIds };
        if (remainingCount > 0) {
          nextRunning[runWsId] = remainingCount;
        } else {
          delete nextRunning[runWsId];
        }

        const remainingRootCount = Math.max(0, (prev.runningRootThreadIds[zoneRootId] ?? 1) - 1);
        const nextRunningRoots = { ...prev.runningRootThreadIds };
        if (remainingRootCount > 0) {
          nextRunningRoots[zoneRootId] = remainingRootCount;
        } else {
          delete nextRunningRoots[zoneRootId];
        }

        const nextAwaitingRoots = { ...prev.awaitingRootThreadIds };
        const nextCompletedRoots = { ...prev.completedRootThreadIds };
        const nextAwaitingWs = { ...prev.awaitingWorkspaceIds };
        const nextCompleted = { ...prev.completedWorkspaceIds };
        const wsExists = prev.workspaces.some((w) => w.id === runWsId);

        if (turnSucceeded && wsExists) {
          if (turnNeedsUserInput) {
            nextAwaitingRoots[zoneRootId] = true;
            delete nextCompletedRoots[zoneRootId];
            nextAwaitingWs[runWsId] = true;
            delete nextCompleted[runWsId];
          } else {
            delete nextAwaitingRoots[zoneRootId];
            if (remainingRootCount === 0) {
              nextCompletedRoots[zoneRootId] = true;
            }
            const allWsRootIds = Array.from(
              new Set([
                ...knownWsRootIds,
                ...(prev.workspaceMeta[runWsId]?.rootAgents?.map((a) => a.rootThreadId) ?? []),
              ])
            );
            const anyZoneAwaiting = allWsRootIds.some((rid) => Boolean(nextAwaitingRoots[rid]));
            if (anyZoneAwaiting) {
              nextAwaitingWs[runWsId] = true;
              delete nextCompleted[runWsId];
            } else {
              delete nextAwaitingWs[runWsId];
              if (remainingCount === 0) {
                nextCompleted[runWsId] = true;
              }
            }
          }
        }

        return {
          runningWorkspaceIds: nextRunning,
          runningRootThreadIds: nextRunningRoots,
          awaitingRootThreadIds: nextAwaitingRoots,
          completedRootThreadIds: nextCompletedRoots,
          awaitingWorkspaceIds: nextAwaitingWs,
          completedWorkspaceIds: nextCompleted,
        };
      });
    }
  }),

  compactThread: async (threadId, instruction) => {
    const state = get();
    const thread = state.threads.find((t) => t.id === threadId);
    if (!thread || !state.activeWorkspaceId) return;

    const report = state.buildContextReport(threadId);
    if (!report) return;
    const ownEffective = report.effectiveTurns
      .filter((item) => !item.isInherited)
      .map((item) => item.turn);
    if (ownEffective.length === 0) return;

    const allPriorOwnTurns = report.ownTurns;
    let compactedCount = 0;
    let compactedMergeCount = 0;
    for (const t of ownEffective) {
      if (t.kind === 'compact') {
        compactedCount += t.compactedCount ?? 0;
        compactedMergeCount += t.compactedMergeCount ?? 0;
      } else if (t.kind === 'merge') {
        compactedMergeCount += 1;
      } else {
        compactedCount += 1;
      }
    }

    const activeWs = state.workspaces.find((w) => w.id === thread.workspaceId);
    const target = resolveThreadTarget(thread, activeWs, state.turns, state.settings);
    const provider = target.provider;
    const modelId = target.modelId;
    const now = Date.now();
    const cleanInstruction = instruction?.trim() || '';
    const nextIndex = allPriorOwnTurns.length;
    const turnId = uid('turn');

    const compactTurn: Turn = {
      id: turnId,
      workspaceId: thread.workspaceId,
      threadId,
      index: nextIndex,
      kind: 'compact',
      compactedTurnIds: allPriorOwnTurns.map((t) => t.id),
      compactedCount,
      compactedMergeCount,
      sourceTurnIds: ownEffective.map((t) => t.id),
      userPrompt: cleanInstruction ? `/compact ${cleanInstruction}` : '/compact',
      assistantResponse: '',
      status: 'streaming',
      provider,
      modelId,
      createdAt: now,
    };

    await db.turns.add(compactTurn);
    const runWsId = thread.workspaceId;
    const zoneRootId = getRootAncestorId(threadId, state.threads);
    const knownWsRootIds = state.threads
      .filter((t) => t.workspaceId === runWsId && t.parentThreadId === null)
      .map((t) => t.id);

    set((prev) => ({
      turns: prev.activeWorkspaceId === runWsId ? [...prev.turns, compactTurn] : prev.turns,
      runningWorkspaceIds: {
        ...prev.runningWorkspaceIds,
        [runWsId]: (prev.runningWorkspaceIds[runWsId] ?? 0) + 1,
      },
      runningRootThreadIds: {
        ...prev.runningRootThreadIds,
        [zoneRootId]: (prev.runningRootThreadIds[zoneRootId] ?? 0) + 1,
      },
    }));

    const controller = new AbortController();
    activeRuns.set(turnId, {
      controller,
      workspaceId: runWsId,
      threadId,
    });

    // Budget the transcript so large branches (e.g. 40+ turns) never exceed CLI stdin/prompt truncation limits.
    // Instructions go at the top of a single user message so they can never be clipped at the tail.
    const MAX_COMPACT_TRANSCRIPT_CHARS = 44000;
    const excerptText = (text: string, maxChars: number): string => {
      const trimmed = text.trim();
      if (trimmed.length <= maxChars) return trimmed;
      const headLen = Math.max(80, Math.floor(maxChars * 0.62));
      const tailLen = Math.max(60, maxChars - headLen - 28);
      return `${trimmed.slice(0, headLen)}\n[omitted middle section]\n${trimmed.slice(-tailLen)}`;
    };

    const turnCount = ownEffective.length;
    const basePerTurnBudget = Math.max(
      360,
      Math.floor(MAX_COMPACT_TRANSCRIPT_CHARS / Math.max(1, turnCount))
    );
    const historyBlocks: string[] = [];
    let usedChars = 0;

    for (let i = 0; i < turnCount; i += 1) {
      const t = ownEffective[i];
      const remainingTurns = turnCount - i;
      const remainingBudget = Math.max(0, MAX_COMPACT_TRANSCRIPT_CHARS - usedChars);
      if (remainingBudget < 160) break;

      // Give recent turns and merged/compact checkpoints slightly more room
      const isRecent = i >= turnCount - 6;
      const isPriority = t.kind === 'merge' || t.kind === 'compact' || isRecent;
      const targetBudget = Math.min(
        remainingBudget,
        Math.max(
          260,
          Math.floor((isPriority ? basePerTurnBudget * 1.25 : basePerTurnBudget * 0.85))
        ),
        Math.floor(remainingBudget / Math.max(1, remainingTurns)) + (isPriority ? 600 : 0)
      );

      let block = '';
      if (t.kind === 'merge') {
        const from = t.mergedFromBranchName || t.mergedFromTitle || 'branch';
        block = `### [Merged conclusion from ${from}]\n${excerptText(t.assistantResponse, targetBudget)}`;
      } else if (t.kind === 'compact') {
        block = `### [Previous compacted summary]\n${excerptText(t.assistantResponse, targetBudget)}`;
      } else {
        const userMax = Math.min(900, Math.max(160, Math.floor(targetBudget * 0.35)));
        const userText = excerptText(formatPromptForLLM(t.userPrompt, t.attachments), userMax);
        const answerMax = Math.max(160, targetBudget - userText.length - 40);
        const answerText = excerptText(t.assistantResponse, answerMax);
        block = `### [Turn ${i + 1}]\nUser: ${userText}\nAssistant: ${answerText}`;
      }

      historyBlocks.push(block);
      usedChars += block.length + 2;
    }

    const compactPrompt = [
      `Compact the ${turnCount} conversation turn(s) below into a concise, self-contained summary checkpoint.`,
      'Do NOT run shell commands or edit files. Summarize strictly from the provided history.',
      'Preserve: (1) key goals and decisions, (2) modified files/functions, parameters, and quantitative results, (3) merged conclusions from other branches/agents, and (4) open tasks or next steps.',
      'Write clean Markdown bullets without preamble.',
      ...(cleanInstruction ? [`Additional focus from user: ${cleanInstruction}`] : []),
      '',
      '[Conversation History]',
      historyBlocks.join('\n\n'),
    ].join('\n');

    const messages: ChatMessagePayload[] = [{ role: 'user', content: compactPrompt }];

    let fullAnswer = '';
    let turnSucceeded = false;

    const pacer = createSmoothStreamPacer({
      onUpdate: (displayed) => {
        set((prev) => ({
          turns:
            prev.activeWorkspaceId === runWsId
              ? prev.turns.map((t) =>
                  t.id === turnId ? { ...t, assistantResponse: displayed } : t
                )
              : prev.turns,
        }));
      },
    });

    try {
      await streamLLMResponse({
        provider,
        modelId,
        effort: target.effort,
        settings: get().settings,
        cliSession: {
          cwd: target.workingDir ?? undefined,
          sshHost: target.sshHost ?? undefined,
          ephemeral: true,
        },
        messages,
        signal: controller.signal,
        onDelta: (delta) => {
          fullAnswer += delta;
          pacer.push(delta);
        },
      });

      const finalText = (await pacer.finish()).trim() || fullAnswer.trim();
      if (!finalText) {
        throw new Error('Compaction returned an empty summary.');
      }

      const completedAt = Date.now();
      await db.transaction('rw', db.turns, db.threads, db.workspaces, async () => {
        await db.turns.update(turnId, {
          assistantResponse: finalText,
          status: 'done',
        });
        // Reset native CLI session binding so the next turn starts cleanly from the compacted summary
        await db.threads.update(threadId, {
          cliSessions: {},
          updatedAt: completedAt,
        });
        await db.workspaces.update(runWsId, { updatedAt: completedAt });
      });

      turnSucceeded = true;
      set((prev) => ({
        turns:
          prev.activeWorkspaceId === runWsId
            ? prev.turns.map((t) =>
                t.id === turnId ? { ...t, assistantResponse: finalText, status: 'done' } : t
              )
            : prev.turns,
        threads:
          prev.activeWorkspaceId === runWsId
            ? prev.threads.map((t) =>
                t.id === threadId ? { ...t, cliSessions: {}, updatedAt: completedAt } : t
              )
            : prev.threads,
        workspaces: prev.workspaces.map((w) =>
          w.id === runWsId ? { ...w, updatedAt: completedAt } : w
        ),
      }));
      await get().refreshWorkspaceMeta();
    } catch (err) {
      pacer.abort();
      const isAbort =
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError');
      const errMsg = isAbort
        ? 'Compaction cancelled.'
        : redactSensitiveText(err instanceof Error ? err.message : 'Compaction failed.');

      await db.turns.update(turnId, {
        status: 'error',
        errorMessage: errMsg,
      });
      set((prev) => ({
        turns:
          prev.activeWorkspaceId === runWsId
            ? prev.turns.map((t) =>
                t.id === turnId ? { ...t, status: 'error', errorMessage: errMsg } : t
              )
            : prev.turns,
      }));
    } finally {
      activeRuns.delete(turnId);
      set((prev) => {
        const remainingCount = Math.max(0, (prev.runningWorkspaceIds[runWsId] ?? 1) - 1);
        const nextRunning = { ...prev.runningWorkspaceIds };
        if (remainingCount === 0) delete nextRunning[runWsId];
        else nextRunning[runWsId] = remainingCount;

        const remainingRootCount = Math.max(0, (prev.runningRootThreadIds[zoneRootId] ?? 1) - 1);
        const nextRunningRoots = { ...prev.runningRootThreadIds };
        if (remainingRootCount === 0) delete nextRunningRoots[zoneRootId];
        else nextRunningRoots[zoneRootId] = remainingRootCount;

        const nextCompletedRoots = { ...prev.completedRootThreadIds };
        const nextCompleted = { ...prev.completedWorkspaceIds };
        const wsExists = prev.workspaces.some((w) => w.id === runWsId);
        if (turnSucceeded && wsExists) {
          if (remainingRootCount === 0) nextCompletedRoots[zoneRootId] = true;
          const allWsRootIds = Array.from(
            new Set([
              ...knownWsRootIds,
              ...(prev.workspaceMeta[runWsId]?.rootAgents?.map((a) => a.rootThreadId) ?? []),
            ])
          );
          if (
            remainingCount === 0 &&
            !allWsRootIds.some((rid) => Boolean(prev.awaitingRootThreadIds[rid]))
          ) {
            nextCompleted[runWsId] = true;
          }
        }
        return {
          runningWorkspaceIds: nextRunning,
          runningRootThreadIds: nextRunningRoots,
          completedRootThreadIds: nextCompletedRoots,
          completedWorkspaceIds: nextCompleted,
        };
      });
    }
  },

  generateMergeSummaryDraft: async (
    childThreadId,
    signal,
    onDelta,
    useSourceAgent = false,
    opts
  ) => {
    const state = get();
    const isSplitPool =
      !state.threads.some((t) => t.id === childThreadId) &&
      state.splitThreads.some((t) => t.id === childThreadId);
    const poolThreads = isSplitPool ? state.splitThreads : state.threads;
    const poolTurns = isSplitPool ? state.splitTurns : state.turns;

    const childThread = poolThreads.find((t) => t.id === childThreadId);
    if (!childThread) throw new Error('Source branch not found.');

    const targetThread = opts?.targetThreadId
      ? poolThreads.find((t) => t.id === opts.targetThreadId) ?? null
      : null;
    const crossZone = Boolean(
      targetThread &&
        getRootAncestorId(childThread.id, poolThreads) !==
          getRootAncestorId(targetThread.id, poolThreads)
    );

    const report = state.buildContextReport(childThreadId);
    const targetReport = targetThread ? state.buildContextReport(targetThread.id) : null;
    const mergeOpts = {
      sourceTurnId: opts?.sourceTurnId ?? null,
      targetTurnId: opts?.targetTurnId ?? null,
      crossZone,
    };
    const childTurns = mergeInputsForTarget(report, targetReport, mergeOpts);
    if (!report || !childTurns.length) {
      throw new Error('No unshared completed turns available to merge into this target.');
    }
    const latestSourceReport = get().buildContextReport(childThreadId);
    const latestTargetReport = targetThread ? get().buildContextReport(targetThread.id) : null;
    if (
      !(await persistedContext(report)) ||
      JSON.stringify(mergeInputsForTarget(latestSourceReport, latestTargetReport, mergeOpts)) !==
        JSON.stringify(childTurns)
    ) {
      throw new Error('Conversation context changed. Please regenerate the summary.');
    }
    signal.throwIfAborted();
    const wsForMerge = state.workspaces.find((w) => w.id === childThread.workspaceId);
    const sourceTarget = resolveThreadTarget(
      childThread,
      wsForMerge,
      poolTurns,
      state.settings
    );
    await summarizeBranchForMerge({
      branchTurns: childTurns,
      settings: state.settings,
      provider: sourceTarget.provider,
      modelId: sourceTarget.modelId,
      summaryAgent: useSourceAgent && isCLIProvider(sourceTarget.provider)
        ? {cwd: sourceTarget.workingDir, sshHost: sourceTarget.sshHost ?? undefined} : undefined,
      signal,
      onDelta,
    });
  },

  commitSquashMerge: async ({
    childThreadId,
    sourceTurnId = null,
    targetThreadId,
    targetTurnId = null,
    summaryText,
    draftSources,
    followUpPrompt,
    navigateToParent = true,
  }) => {
    const trimmed = summaryText.trim();
    if (!trimmed) return;

    const state = get();
    const isSplitPool =
      !state.threads.some((t) => t.id === childThreadId) &&
      state.splitThreads.some((t) => t.id === childThreadId);
    const poolThreads = isSplitPool ? state.splitThreads : state.threads;
    const poolTurns = isSplitPool ? state.splitTurns : state.turns;

    const childThread = poolThreads.find((t) => t.id === childThreadId);
    if (!childThread) throw new Error('Source branch not found.');

    const destId = targetThreadId ?? childThread.parentThreadId;
    if (!destId) throw new Error('Choose a target branch or node.');

    const parentThread = poolThreads.find((t) => t.id === destId);
    if (!parentThread) throw new Error('Target branch not found.');

    const wsThreads = poolThreads.filter((t) => t.workspaceId === parentThread.workspaceId);
    const crossZone =
      getRootAncestorId(childThread.id, wsThreads) !==
      getRootAncestorId(parentThread.id, wsThreads);

    const parent = state.buildContextReport(parentThread.id);
    if (!parent) throw new Error('Invalid target context.');
    const parentTurns = parent.ownTurns;
    const lastTargetTurn = parentTurns.at(-1) ?? null;
    const isMidBranchMerge = Boolean(
      targetTurnId && lastTargetTurn && targetTurnId !== lastTargetTurn.id
    );

    if (destId === childThread.id && !isMidBranchMerge) {
      throw new Error('Choose a different branch or an earlier node to merge into.');
    }

    const mergeOpts = {
      sourceTurnId,
      targetTurnId,
      crossZone,
    };
    const childTurns = mergeInputsForTarget(
      state.buildContextReport(childThreadId),
      parent,
      mergeOpts
    );
    const sourceTurnIds = childTurns.map((t) => t.id);
    if (
      !sourceTurnIds.length ||
      sourceTurnIds.length !== draftSources.length ||
      sourceTurnIds.some((id, i) => id !== draftSources[i])
    ) {
      throw new Error('Source context changed. Please regenerate the summary.');
    }
    const lastChildTurn = childTurns.at(-1);

    // Compute DFS branch identifier and color at merge time as a persistent fallback
    const { identityMap } = computeWorkspaceBranchIdentities(wsThreads);
    const childIdent = identityMap.get(childThread.id);
    const childBranchName = childIdent?.name ?? 'branch';
    const childBranchColor = childIdent?.color ?? '#9b7bf7';

    const wsObj = state.workspaces.find((w) => w.id === parentThread.workspaceId);
    const sourceTarget = resolveThreadTarget(childThread, wsObj, poolTurns, state.settings);
    const destTarget = resolveThreadTarget(parentThread, wsObj, poolTurns, state.settings);
    const now = Date.now();

    let newMergeBranch: ThreadNode | undefined;
    let effectiveDestThreadId = parentThread.id;
    let mergeTurnIndex = parentTurns.length;

    if (isMidBranchMerge && targetTurnId) {
      const anchorTurn = parentTurns.find((t) => t.id === targetTurnId);
      if (!anchorTurn) throw new Error('Selected target node was not found.');
      if (anchorTurn.status === 'streaming') {
        throw new Error('Wait for the target node to finish.');
      }
      const ACCENTS: Array<NonNullable<ThreadNode['colorAccent']>> = [
        'emerald',
        'indigo',
        'amber',
        'rose',
        'cyan',
      ];
      newMergeBranch = {
        id: uid('thread'),
        workspaceId: parentThread.workspaceId,
        title: `Merged ${childBranchName}`,
        parentThreadId: parentThread.id,
        forkFromTurnId: anchorTurn.id,
        colorAccent: ACCENTS[wsThreads.length % ACCENTS.length],
        position: {
          x: parentThread.position.x + 340,
          y: parentThread.position.y + 120,
        },
        sshHost: parentThread.sshHost,
        workingDir: parentThread.workingDir,
        agentProvider: parentThread.agentProvider,
        agentModelId: parentThread.agentModelId,
        agentEffort: parentThread.agentEffort,
        createdAt: now,
        updatedAt: now,
      };
      effectiveDestThreadId = newMergeBranch.id;
      mergeTurnIndex = 0;
    }

    const mergeTurn: Turn = {
      id: uid('turn'),
      workspaceId: parentThread.workspaceId,
      threadId: effectiveDestThreadId,
      index: mergeTurnIndex,
      kind: 'merge',
      sourceTurnIds,
      mergedFromThreadId: childThread.id,
      mergedFromTurnId: lastChildTurn?.id,
      mergedFromTitle: childThread.title,
      mergedFromBranchName: childBranchName,
      mergedFromBranchColor: childBranchColor,
      mergedFromAgentLabel: sourceTarget.agentLabel,
      ...(newMergeBranch ? { createdMergeBranch: true } : {}),
      userPrompt: `[Squash Merge] Key conclusions from "${childBranchName}" (${sourceTarget.agentLabel})`,
      assistantResponse: trimmed,
      status: 'done',
      provider: destTarget.provider,
      modelId: destTarget.modelId,
      createdAt: now,
    };

    if (parent.ownTurns.some((t) => t.status === 'streaming')) {
      throw new Error('Please wait for the destination agent to finish.');
    }
    if (
      !(await persistedContext(parent, mergeTurn, childTurns, {
        sourceTurnId,
        targetReportThreadId: parentThread.id,
        targetTurnId,
        crossZone,
        newMergeBranch,
      }))
    ) {
      throw new Error('The destination or source changed. Reload and regenerate the summary.');
    }
    await db.threads.update(parentThread.id, { updatedAt: now });
    await db.workspaces.update(parentThread.workspaceId, { updatedAt: now });

    if (isSplitPool) {
      if (get().splitWorkspaceId !== parentThread.workspaceId) return;
      set((prev) => ({
        splitTurns: [...prev.splitTurns, mergeTurn],
        splitThreads: newMergeBranch
          ? [
              ...prev.splitThreads.map((t) =>
                t.id === parentThread.id ? { ...t, updatedAt: now } : t
              ),
              newMergeBranch,
            ]
          : prev.splitThreads.map((t) =>
              t.id === parentThread.id ? { ...t, updatedAt: now } : t
            ),
        splitThreadId: navigateToParent ? effectiveDestThreadId : prev.splitThreadId,
        mergeModalThreadId: null,
        mergeModalTargetThreadId: null,
        mergeModalSourceTurnId: null,
        mergeModalTargetTurnId: null,
      }));
    } else {
      if (get().activeWorkspaceId !== parentThread.workspaceId) return;
      const nextMode: ViewMode =
        followUpPrompt !== undefined ? 'focus' : get().viewMode;

      set((prev) => {
        const updatedThreads = prev.threads.map((t) =>
          t.id === parentThread.id ? { ...t, updatedAt: now } : t
        );
        const nextThreads = newMergeBranch
          ? [...updatedThreads, newMergeBranch]
          : updatedThreads;
        const nextSplitId =
          prev.splitThreadId === childThread.id ? prev.splitThreadId : prev.splitThreadId;
        return {
          turns: [...prev.turns, mergeTurn],
          threads: nextThreads,
          mergeModalThreadId: null,
          mergeModalTargetThreadId: null,
          mergeModalSourceTurnId: null,
          mergeModalTargetTurnId: null,
          ...(navigateToParent
            ? {
                viewMode: nextMode,
                activeThreadId: effectiveDestThreadId,
                focusedTurnId: mergeTurn.id,
                workspaceViewStates: recordWorkspaceViewState(prev.workspaceViewStates, {
                  workspaceId: parentThread.workspaceId,
                  threads: nextThreads,
                  viewMode: nextMode,
                  activeThreadId: effectiveDestThreadId,
                  focusedTurnId: mergeTurn.id,
                  splitThreadId: nextSplitId,
                }),
                ...pushNavSnapshot(prev, {
                  workspaceId: parentThread.workspaceId,
                  viewMode: nextMode,
                  activeThreadId: effectiveDestThreadId,
                  focusedTurnId: mergeTurn.id,
                }),
              }
            : {}),
        };
      });
    }

    void get().refreshWorkspaceMeta();

    if (followUpPrompt !== undefined) {
      const dispatchText =
        followUpPrompt.trim() ||
        'Review the merged conclusions and continue based on them.';
      await get().sendPromptInThread(effectiveDestThreadId, dispatchText);
    }
  },

  undoMergeTurn: async (turnId) => {
    const state = get();
    const inPrimary = state.turns.some((t) => t.id === turnId);
    const inSplit = !inPrimary && state.splitTurns.some((t) => t.id === turnId);
    if (!inPrimary && !inSplit) return;

    const poolThreads = inSplit ? state.splitThreads : state.threads;
    const poolTurns = inSplit ? state.splitTurns : state.turns;
    const mergeTurn = poolTurns.find((t) => t.id === turnId);
    if (!mergeTurn || !canUndoMergeTurn(mergeTurn, poolThreads, poolTurns)) return;

    const hostThread = poolThreads.find((t) => t.id === mergeTurn.threadId);
    if (!hostThread) return;

    const remainingOnHost = poolTurns
      .filter((t) => t.threadId === hostThread.id && t.id !== turnId)
      .sort((a, b) => a.index - b.index);
    const removeCreatedBranch = Boolean(
      mergeTurn.createdMergeBranch &&
        remainingOnHost.length === 0 &&
        !poolThreads.some((th) => th.parentThreadId === hostThread.id)
    );
    const reindexedHostTurns = remainingOnHost.map((t, idx) =>
      t.index === idx ? t : { ...t, index: idx }
    );
    const reindexedMap = new Map(reindexedHostTurns.map((t) => [t.id, t]));
    const now = Date.now();

    await db.transaction('rw', db.workspaces, db.threads, db.turns, async () => {
      await db.turns.delete(turnId);
      if (removeCreatedBranch) {
        await db.threads.delete(hostThread.id);
      } else {
        for (const rt of reindexedHostTurns) {
          if (rt.index !== remainingOnHost.find((x) => x.id === rt.id)?.index) {
            await db.turns.update(rt.id, { index: rt.index });
          }
        }
        await db.threads.update(hostThread.id, { updatedAt: now });
      }
      if (mergeTurn.mergedFromThreadId) {
        const src = await db.threads.get(mergeTurn.mergedFromThreadId);
        if (src?.collapsedOnCanvas) {
          await db.threads.update(src.id, { collapsedOnCanvas: false });
        }
      }
      await db.workspaces.update(hostThread.workspaceId, { updatedAt: now });
    });

    if (inSplit) {
      set((prev) => {
        const nextSplitThreads = removeCreatedBranch
          ? prev.splitThreads.filter((t) => t.id !== hostThread.id)
          : prev.splitThreads.map((t) =>
              t.id === hostThread.id
                ? { ...t, updatedAt: now }
                : t.id === mergeTurn.mergedFromThreadId && t.collapsedOnCanvas
                ? { ...t, collapsedOnCanvas: false }
                : t
            );
        const nextSplitTurns = prev.splitTurns
          .filter((t) => t.id !== turnId)
          .map((t) => reindexedMap.get(t.id) ?? t);
        const nextSplitThreadId =
          removeCreatedBranch && prev.splitThreadId === hostThread.id
            ? hostThread.parentThreadId ?? nextSplitThreads[0]?.id ?? null
            : prev.splitThreadId;
        return {
          splitThreads: nextSplitThreads,
          splitTurns: nextSplitTurns,
          splitThreadId: nextSplitThreadId,
        };
      });
    } else {
      set((prev) => {
        const nextThreads = (
          removeCreatedBranch
            ? prev.threads.filter((t) => t.id !== hostThread.id)
            : prev.threads.map((t) =>
                t.id === hostThread.id ? { ...t, updatedAt: now } : t
              )
        ).map((t) =>
          t.id === mergeTurn.mergedFromThreadId && t.collapsedOnCanvas
            ? { ...t, collapsedOnCanvas: false }
            : t
        );
        const nextTurns = prev.turns
          .filter((t) => t.id !== turnId)
          .map((t) => reindexedMap.get(t.id) ?? t);
        const fallbackThreadId =
          removeCreatedBranch && prev.activeThreadId === hostThread.id
            ? hostThread.parentThreadId ?? nextThreads[0]?.id ?? null
            : prev.activeThreadId;
        const fallbackFocusedTurnId =
          removeCreatedBranch && prev.activeThreadId === hostThread.id
            ? hostThread.forkFromTurnId ?? null
            : prev.focusedTurnId === turnId
            ? reindexedHostTurns.at(-1)?.id ?? null
            : prev.focusedTurnId;
        return {
          threads: nextThreads,
          turns: nextTurns,
          activeThreadId: fallbackThreadId,
          focusedTurnId: fallbackFocusedTurnId,
          workspaceViewStates: recordWorkspaceViewState(prev.workspaceViewStates, {
            workspaceId: hostThread.workspaceId,
            threads: nextThreads,
            viewMode: prev.viewMode,
            activeThreadId: fallbackThreadId,
            focusedTurnId: fallbackFocusedTurnId,
            splitThreadId:
              removeCreatedBranch && prev.splitThreadId === hostThread.id
                ? null
                : prev.splitThreadId,
          }),
        };
      });
    }

    void get().refreshWorkspaceMeta();
  },

  stopStreamingTurn: (turnId) => {
    const run = activeRuns.get(turnId);
    if (run) run.controller.abort();
    else window.alert('This request belongs to another tab. Stop it there, or reload to refresh its status.');
  },

  toggleTurnContextMute: async (turnId) => {
    const state = get();
    const turn =
      state.turns.find((t) => t.id === turnId) ??
      state.splitTurns.find((t) => t.id === turnId);
    if (!turn) return;
    const nextMuted = !turn.excludedFromContext;
    set((prev) => ({
      turns: prev.turns.map((t) =>
        t.id === turnId ? { ...t, excludedFromContext: nextMuted } : t
      ),
      splitTurns: prev.splitTurns.map((t) =>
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

    // Root 스레드를 삭제하려는 경우: 멀티 에이전트 Squad 캔버스라면 해당 에이전트 레인만 안전하게 제거
    if (target.parentThreadId === null) {
      const rootCount = get().threads.filter((t) => t.parentThreadId === null).length;
      if (rootCount > 1) {
        await get().removeSquadAgent(target.workspaceId, target.id);
        return;
      }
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

    const allTurns = get().turns;
    const deletedTurnIds = new Set(allTurns.filter((t) => toDelete.has(t.threadId)).map((t) => t.id));
    const detachedPatches = new Map<
      string,
      {
        sourceTurnIds: string[];
        mergedFromThreadId: undefined;
        mergedFromTurnId: undefined;
        mergedFromAgentLabel?: string;
      }
    >();
    for (const turn of allTurns) {
      if (turn.kind !== 'merge' || toDelete.has(turn.threadId)) continue;
      const referencesDeleted =
        (turn.mergedFromThreadId && toDelete.has(turn.mergedFromThreadId)) ||
        Boolean(turn.sourceTurnIds?.some((id) => deletedTurnIds.has(id)));
      if (!referencesDeleted) continue;

      const nextSourceTurnIds = (turn.sourceTurnIds ?? []).filter((id) => !deletedTurnIds.has(id));
      const baseLabel = turn.mergedFromAgentLabel?.trim();
      detachedPatches.set(turn.id, {
        sourceTurnIds: nextSourceTurnIds,
        mergedFromThreadId: undefined,
        mergedFromTurnId: undefined,
        ...(baseLabel
          ? {
              mergedFromAgentLabel: baseLabel.endsWith('· removed')
                ? baseLabel
                : `${baseLabel} · removed`,
            }
          : {}),
      });
    }

    const deleteIds = Array.from(toDelete);
    stopMatchingRuns(run => toDelete.has(run.threadId));
    await db.transaction('rw', db.threads, db.turns, async () => {
      for (const [turnId, patch] of detachedPatches.entries()) {
        await db.turns.update(turnId, patch);
      }
      for (const id of deleteIds) {
        await db.turns.where('threadId').equals(id).delete();
        await db.threads.delete(id);
      }
    });

    set((prev) => {
      const remainingThreads = prev.threads.filter((t) => !toDelete.has(t.id));
      const remainingTurns = prev.turns
        .filter((t) => !toDelete.has(t.threadId))
        .map((t) => {
          const patch = detachedPatches.get(t.id);
          return patch ? { ...t, ...patch } : t;
        });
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
        workspaceViewStates: recordWorkspaceViewState(prev.workspaceViewStates, {
          workspaceId: prev.activeWorkspaceId,
          threads: remainingThreads,
          viewMode: prev.viewMode,
          activeThreadId: nextActive,
          focusedTurnId: prev.focusedTurnId,
          splitThreadId: nextSplit,
        }),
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
    set(state => ({
      threads: state.threads.map(t => layoutMap.has(t.id)
        ? {...t, position: layoutMap.get(t.id)!, hasManualPosition: false} : t),
    }));
  },

  buildContextReport: (threadId) => {
    const { activeWorkspaceId, threads, turns, splitWorkspaceId, splitThreads, splitTurns } = get();
    if (threads.some((t) => t.id === threadId)) {
      return contextFor(activeWorkspaceId, threads, turns, threadId);
    }
    if (splitWorkspaceId && splitThreads.some((t) => t.id === threadId)) {
      return contextFor(splitWorkspaceId, splitThreads, splitTurns, threadId);
    }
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

  // Strip conversational prefixes & imperative request endings so titles read as concise topic summaries
  cleaned = cleaned
    .replace(/^(?:혹시|저기|안녕(?:하세요)?|질문\s*있는데|궁금한\s*게\s*있는데|그냥|일단|먼저)\s+/i, '')
    .replace(
      /^(?:can you|could you|would you|please|help me(?:\s+to)?|i(?:'d|\s+would)\s+like(?:\s+you)?\s+to|i\s+(?:want|need)(?:\s+you)?\s+to|let(?:'s|s)|how\s+(?:do\s+i|can\s+i|to)|what\s+(?:is|are)|explain(?:\s+how\s+to)?|tell\s+me\s+about|show\s+me(?:\s+how\s+to)?|write\s+an?(?:\s+simple|\s+quick)?|create\s+an?(?:\s+simple|\s+quick)?|build\s+an?(?:\s+simple|\s+quick)?|make\s+an?(?:\s+simple|\s+quick)?|generate\s+an?(?:\s+simple|\s+quick)?)\s+/i,
      ''
    )
    .replace(/^아무\s*([가-힣A-Za-z0-9_]+)(?:이?나)\s*(?:하나만?\s*)?/i, '$1 ')
    .replace(
      /\s*(?:아무거나|하나만|간단하게|간단히|빠르게|예시로)?\s*(?:에\s*대해(?:서)?\s*)?(?:좀\s*)?(?:만들어|작성해|구현해|고쳐|수정해|추가해|분석해|요약해|정리해|설명해|알려|추천해|비교해|확인해|테스트해|실행해|보여|찾아|골라|던져|짜|써|해|봐)\s*(?:봐(?:줘|주라|주세요|줄래)?|줘|주라|주세요|줄래(?:요)?|볼래(?:요)?|주실래요|줄\s*수\s*있(?:어|나요|을까)\??)?\s*[?!.~]*$/i,
      ''
    )
    .replace(
      /\s*(?:어떻게\s*(?:해|하나요|하는지|하면\s*돼|하면\s*될까)|뭐야|뭔가요|무엇인가요|인가요|할\s*수\s*있(?:어|나|나요)|궁금해(?:요)?|부탁(?:해|합니다|드려요))\s*[?!.~]*$/i,
      ''
    )
    .replace(/\s+(?:for\s+me|please)\s*[?!.]*$/i, '')
    .replace(/[?!.~]+$/, '')
    .trim();

  if (!cleaned || cleaned.length < 2) {
    cleaned = firstLine
      .replace(/[`*_#>\[\]]/g, '')
      .replace(/[?!.~]+$/, '')
      .replace(/\s+/g, ' ')
      .trim();
  }
  if (!cleaned) return 'New Chat';
  // Capitalize leading ASCII letter if lowercase after prefix stripping
  if (/^[a-z]/.test(cleaned)) {
    cleaned = cleaned[0].toUpperCase() + cleaned.slice(1);
  }
  return cleaned.length > 32 ? cleaned.slice(0, 32).trimEnd() : cleaned;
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

async function seedDefaultSquadExampleIfMissing(): Promise<void> {
  const SEED_KEY = 'gazi_default_squad_seeded_v1';
  try {
    if (window.localStorage.getItem(SEED_KEY) === '1') return;
  } catch {
    // ignore storage errors
  }

  const existingWorkspaces = await db.workspaces.toArray();
  const hasSquad = existingWorkspaces.some((w) => w.kind === 'squad');
  if (hasSquad) {
    try {
      window.localStorage.setItem(SEED_KEY, '1');
    } catch {
      // ignore
    }
    return;
  }

  const now = Date.now();
  const squadWsId = uid('ws');
  const squadWs: Workspace = {
    id: squadWsId,
    title: 'Example: DNA & Protein Squad',
    kind: 'squad',
    projectId: null,
    sshHost: null,
    workingDir: '~/lab-notes',
    defaultProvider: 'codex-cli',
    defaultModelId: 'gpt-6.3-astra',
    defaultEffort: 'medium',
    createdAt: now - 4800,
    updatedAt: now - 2000,
  };

  const z1MainId = uid('th');
  const z2MainId = uid('th');
  const z2BranchId = uid('th');

  const tZ1_1 = uid('turn');
  const tZ2_1 = uid('turn');
  const tZ2_B1 = uid('turn');
  const tCrossMerge = uid('turn');
  const tZ1_2 = uid('turn');

  const threads: ThreadNode[] = [
    {
      id: z1MainId,
      workspaceId: squadWsId,
      title: 'Codex CLI (Local)',
      parentThreadId: null,
      forkFromTurnId: null,
      colorAccent: 'emerald',
      position: { x: 120, y: 56 },
      sshHost: null,
      workingDir: '~/lab-notes',
      agentProvider: 'codex-cli',
      agentModelId: 'gpt-6.3-astra',
      agentEffort: 'medium',
      createdAt: now - 4800,
      updatedAt: now - 2000,
    },
    {
      id: z2MainId,
      workspaceId: squadWsId,
      title: 'Claude Code (lab-server)',
      parentThreadId: null,
      forkFromTurnId: null,
      colorAccent: 'indigo',
      position: { x: 520, y: 56 },
      sshHost: 'lab-server',
      workingDir: '~/data-analysis',
      agentProvider: 'claude-cli',
      agentModelId: 'claude-sonnet',
      agentEffort: 'medium',
      createdAt: now - 4700,
      updatedAt: now - 2400,
    },
    {
      id: z2BranchId,
      workspaceId: squadWsId,
      title: 'Find start codon',
      customBranchName: 'start-codon',
      parentThreadId: z2MainId,
      forkFromTurnId: tZ2_1,
      colorAccent: 'amber',
      position: { x: 860, y: 220 },
      sshHost: 'lab-server',
      workingDir: '~/data-analysis',
      agentProvider: 'claude-cli',
      agentModelId: 'claude-sonnet',
      agentEffort: 'medium',
      createdAt: now - 4400,
      updatedAt: now - 2800,
    },
  ];

  const turns: Turn[] = [
    {
      id: tZ1_1,
      workspaceId: squadWsId,
      threadId: z1MainId,
      index: 0,
      kind: 'chat',
      userPrompt: 'Create a simple comparison of DNA and RNA in notes.md.',
      assistantResponse:
        'Saved a quick study table to `notes.md`:\n\n| Feature | DNA | RNA |\n| :--- | :--- | :--- |\n| **Strands** | Double-stranded | Single-stranded |\n| **Sugar** | Deoxyribose | Ribose |\n| **Bases** | A, T, G, C | A, U, G, C |\n| **Main Role** | Stores genetic info | Carries instructions to make proteins |',
      status: 'done',
      provider: 'codex-cli',
      modelId: 'gpt-6.3-astra',
      createdAt: now - 4600,
    },
    {
      id: tZ2_1,
      workspaceId: squadWsId,
      threadId: z2MainId,
      index: 0,
      kind: 'chat',
      userPrompt: 'Check the sample insulin file on lab-server and count how many amino acids it has.',
      assistantResponse:
        'Checked `~/data-analysis/insulin.fasta` on `lab-server`:\n\n- **Total length**: **51 amino acids**\n- **Chain A**: 21 amino acids\n- **Chain B**: 30 amino acids\n\nInsulin is a small, classic protein hormone that regulates blood sugar.',
      status: 'done',
      provider: 'claude-cli',
      modelId: 'claude-sonnet',
      createdAt: now - 4500,
    },
    {
      id: tZ2_B1,
      workspaceId: squadWsId,
      threadId: z2BranchId,
      index: 0,
      kind: 'chat',
      userPrompt: 'Find where the start codon (ATG) appears in gene.fasta.',
      assistantResponse:
        'Found the first **start codon (`ATG`)** in `gene.fasta`:\n\n- **Position**: Base `12` (codes for the amino acid **Methionine**, `M`)\n- **Next two codons**: `GCT` (Alanine) and `TTC` (Phenylalanine)\n\nProtein translation begins at this `ATG` site.',
      status: 'done',
      provider: 'claude-cli',
      modelId: 'claude-sonnet',
      createdAt: now - 4200,
    },
    {
      id: tCrossMerge,
      workspaceId: squadWsId,
      threadId: z1MainId,
      index: 1,
      kind: 'merge',
      mergedFromThreadId: z2BranchId,
      mergedFromTurnId: tZ2_B1,
      mergedFromTitle: 'Find start codon',
      mergedFromBranchName: 'start-codon',
      mergedFromBranchColor: '#f59e0b',
      mergedFromAgentLabel: 'Claude Code @ lab-server',
      userPrompt: '[Squash Merge] Key conclusions from "start-codon" (Claude Code @ lab-server)',
      assistantResponse:
        '- Start codon **`ATG`** found at base position **12** in `gene.fasta`.\n- Codes for **Methionine (M)**, marking where protein synthesis begins.',
      status: 'done',
      provider: 'codex-cli',
      modelId: 'gpt-6.3-astra',
      createdAt: now - 3600,
    },
    {
      id: tZ1_2,
      workspaceId: squadWsId,
      threadId: z1MainId,
      index: 2,
      kind: 'chat',
      userPrompt: 'Add that result to the bottom of notes.md.',
      assistantResponse:
        'Updated `notes.md` with a **Translation Start** note:\n\n> In `gene.fasta`, protein translation starts at position 12 (`ATG` → Methionine).',
      status: 'done',
      provider: 'codex-cli',
      modelId: 'gpt-6.3-astra',
      createdAt: now - 2000,
    },
  ];

  await db.transaction('rw', db.workspaces, db.threads, db.turns, async () => {
    await db.workspaces.add(squadWs);
    await db.threads.bulkAdd(threads);
    await db.turns.bulkAdd(turns);
  });

  try {
    window.localStorage.setItem(SEED_KEY, '1');
  } catch {
    // ignore
  }
}

async function seedStarterWorkspaces(): Promise<void> {
  const now = Date.now();

  // 1. Starter Multi-Server Project Example (1 Project under PROJECTS)
  const projId = uid('proj');
  const starterProject: Project = {
    id: projId,
    name: 'Example: Lab Notes & Analysis',
    collapsed: false,
    createdAt: now - 5000,
    updatedAt: now - 2000,
    agents: [
      {
        id: uid('pagent'),
        sshHost: null,
        workingDir: '~/lab-notes',
        provider: 'codex-cli',
        modelId: 'gpt-6.3-astra',
        effort: 'medium',
      },
      {
        id: uid('pagent'),
        sshHost: 'lab-server',
        workingDir: '~/data-analysis',
        provider: 'claude-cli',
        modelId: 'claude-sonnet',
        effort: 'medium',
      },
    ],
  };

  const projWsId = uid('ws');
  const projWs: Workspace = {
    id: projWsId,
    title: 'DNA & Protein Study',
    kind: 'squad',
    projectId: projId,
    sshHost: null,
    workingDir: '~/lab-notes',
    defaultProvider: 'codex-cli',
    defaultModelId: 'gpt-6.3-astra',
    defaultEffort: 'medium',
    createdAt: now - 4800,
    updatedAt: now - 2000,
  };

  const pZ1MainId = uid('th');
  const pZ2MainId = uid('th');
  const pZ2BranchId = uid('th');

  const pTurnZ1_1 = uid('turn');
  const pTurnZ2_1 = uid('turn');
  const pTurnZ2_B1 = uid('turn');
  const pTurnCrossMerge = uid('turn');
  const pTurnZ1_2 = uid('turn');

  // 2. Starter Single-Agent Chat Example (1 Chat under SPACES -> This computer)
  const chatWsId = uid('ws');
  const chatWs: Workspace = {
    id: chatWsId,
    title: 'Example: DNA Base Counter',
    kind: 'chat',
    projectId: null,
    sshHost: null,
    workingDir: '~/bio-basics',
    defaultProvider: 'codex-cli',
    defaultModelId: 'gpt-6.3-astra',
    defaultEffort: 'medium',
    createdAt: now - 3500,
    updatedAt: now - 1000,
  };

  const cMainId = uid('th');
  const cBranchId = uid('th');
  const cTurnM1 = uid('turn');
  const cTurnB1 = uid('turn');
  const cTurnMerge = uid('turn');
  const cTurnM2 = uid('turn');

  const threads: ThreadNode[] = [
    // Single-Agent Chat Example Threads
    {
      id: cMainId,
      workspaceId: chatWsId,
      title: 'Example: DNA Base Counter',
      parentThreadId: null,
      forkFromTurnId: null,
      colorAccent: 'emerald',
      position: { x: 120, y: 56 },
      sshHost: null,
      workingDir: '~/bio-basics',
      agentProvider: 'codex-cli',
      agentModelId: 'gpt-6.3-astra',
      agentEffort: 'medium',
      createdAt: now - 3500,
      updatedAt: now - 1000,
    },
    {
      id: cBranchId,
      workspaceId: chatWsId,
      title: 'Calculate GC percentage',
      customBranchName: 'gc-content',
      parentThreadId: cMainId,
      forkFromTurnId: cTurnM1,
      colorAccent: 'indigo',
      position: { x: 460, y: 220 },
      sshHost: null,
      workingDir: '~/bio-basics',
      agentProvider: 'codex-cli',
      agentModelId: 'gpt-6.3-astra',
      agentEffort: 'medium',
      createdAt: now - 2900,
      updatedAt: now - 2400,
    },

    // Multi-Server Project Example Threads
    {
      id: pZ1MainId,
      workspaceId: projWsId,
      title: 'Codex CLI (This computer)',
      parentThreadId: null,
      forkFromTurnId: null,
      colorAccent: 'emerald',
      position: { x: 100, y: 56 },
      sshHost: null,
      workingDir: '~/lab-notes',
      agentProvider: 'codex-cli',
      agentModelId: 'gpt-6.3-astra',
      agentEffort: 'medium',
      createdAt: now - 4800,
      updatedAt: now - 2000,
    },
    {
      id: pZ2MainId,
      workspaceId: projWsId,
      title: 'Claude Code (lab-server)',
      parentThreadId: null,
      forkFromTurnId: null,
      colorAccent: 'amber',
      position: { x: 860, y: 56 },
      sshHost: 'lab-server',
      workingDir: '~/data-analysis',
      agentProvider: 'claude-cli',
      agentModelId: 'claude-sonnet',
      agentEffort: 'medium',
      createdAt: now - 4750,
      updatedAt: now - 3800,
    },
    {
      id: pZ2BranchId,
      workspaceId: projWsId,
      title: 'Find start codon ATG',
      customBranchName: 'start-codon',
      parentThreadId: pZ2MainId,
      forkFromTurnId: pTurnZ2_1,
      colorAccent: 'rose',
      position: { x: 1200, y: 220 },
      sshHost: 'lab-server',
      workingDir: '~/data-analysis',
      agentProvider: 'claude-cli',
      agentModelId: 'claude-sonnet',
      agentEffort: 'medium',
      createdAt: now - 4200,
      updatedAt: now - 3900,
    },
  ];

  const turns: Turn[] = [
    // Single-Agent Chat Example Turns
    {
      id: cTurnM1,
      workspaceId: chatWsId,
      threadId: cMainId,
      index: 0,
      kind: 'chat',
      userPrompt: 'Write a simple Python script to count A, T, G, and C in a DNA sequence.',
      thinkingText:
        'The user wants a simple Python script to count DNA bases (`A`, `T`, `G`, `C`). Let us add `count_bases()` in `dna_tools.py`, convert the sequence to uppercase so lowercase letters work cleanly, and print a clear count summary.',
      thinkingDurationMs: 4000,
      assistantResponse:
        'Added `count_bases()` in `dna_tools.py` to count each DNA letter:\n\n| Base | Count |\n| :--- | :--- |\n| `A` | 4 |\n| `T` | 3 |\n| `G` | 2 |\n| `C` | 3 |\n\nRight-click any response to test a side idea in a new branch without cluttering `main`.',
      status: 'done',
      provider: 'codex-cli',
      modelId: 'gpt-6.3-astra',
      createdAt: now - 3400,
    },
    {
      id: cTurnB1,
      workspaceId: chatWsId,
      threadId: cBranchId,
      index: 0,
      kind: 'chat',
      sourceTurnIds: [cTurnM1],
      userPrompt: 'Also calculate the GC% (percentage of G and C letters).',
      assistantResponse:
        'Tested a simple GC% helper in this isolated branch:\n\n- Calculates `(G + C) / total * 100` to show how much of the DNA is G or C.',
      status: 'done',
      provider: 'codex-cli',
      modelId: 'gpt-6.3-astra',
      createdAt: now - 2800,
    },
    {
      id: cTurnMerge,
      workspaceId: chatWsId,
      threadId: cMainId,
      index: 1,
      kind: 'merge',
      sourceTurnIds: [cTurnB1],
      mergedFromThreadId: cBranchId,
      mergedFromTurnId: cTurnB1,
      mergedFromTitle: 'Calculate GC percentage',
      mergedFromBranchName: 'gc-content',
      mergedFromBranchColor: '#4f9cf9',
      userPrompt: '[Squash Merge] Key conclusions from "gc-content"',
      assistantResponse:
        '- Add a GC% helper using `(G + C) / total length * 100`.',
      status: 'done',
      provider: 'codex-cli',
      modelId: 'gpt-6.3-astra',
      createdAt: now - 2200,
    },
    {
      id: cTurnM2,
      workspaceId: chatWsId,
      threadId: cMainId,
      index: 2,
      kind: 'chat',
      sourceTurnIds: [cTurnM1, cTurnMerge],
      userPrompt: 'Add the GC% function to dna_tools.py.',
      assistantResponse:
        'Updated `dna_tools.py` so it prints both the A, T, G, C counts and the GC%.',
      status: 'done',
      provider: 'codex-cli',
      modelId: 'gpt-6.3-astra',
      createdAt: now - 1500,
    },

    // Multi-Server Project Example Turns
    {
      id: pTurnZ1_1,
      workspaceId: projWsId,
      threadId: pZ1MainId,
      index: 0,
      kind: 'chat',
      userPrompt: 'Create a simple comparison of DNA and RNA in notes.md.',
      assistantResponse:
        'Created `notes.md` in `@ lab-notes` comparing DNA (double-stranded, uses T) and RNA (single-stranded, uses U).',
      status: 'done',
      provider: 'codex-cli',
      modelId: 'gpt-6.3-astra',
      createdAt: now - 4600,
    },
    {
      id: pTurnZ2_1,
      workspaceId: projWsId,
      threadId: pZ2MainId,
      index: 0,
      kind: 'chat',
      userPrompt: 'Check the sample insulin file on lab-server and count how many amino acids it has.',
      assistantResponse:
        'Checked `insulin.fasta` on `lab-server`: the sample protein has 51 amino acids in total.',
      status: 'done',
      provider: 'claude-cli',
      modelId: 'claude-sonnet',
      createdAt: now - 4500,
    },
    {
      id: pTurnZ2_B1,
      workspaceId: projWsId,
      threadId: pZ2BranchId,
      index: 0,
      kind: 'chat',
      sourceTurnIds: [pTurnZ2_1],
      userPrompt: 'Find where the start codon (ATG) appears in gene.fasta.',
      assistantResponse:
        'Found the start codon `ATG` at position 1 in `gene.fasta` on `lab-server`.',
      status: 'done',
      provider: 'claude-cli',
      modelId: 'claude-sonnet',
      createdAt: now - 4000,
    },
    {
      id: pTurnCrossMerge,
      workspaceId: projWsId,
      threadId: pZ1MainId,
      index: 1,
      kind: 'merge',
      sourceTurnIds: [pTurnZ2_B1],
      mergedFromThreadId: pZ2BranchId,
      mergedFromTurnId: pTurnZ2_B1,
      mergedFromTitle: 'Find start codon ATG',
      mergedFromBranchName: 'start-codon',
      mergedFromBranchColor: '#9b7bf7',
      mergedFromAgentLabel: 'Claude Code @ lab-server',
      userPrompt: '[Squash Merge] Key conclusions from "start-codon" (Claude Code @ lab-server)',
      assistantResponse:
        '- Sample insulin has 51 amino acids, and the start codon `ATG` is at position 1 in `gene.fasta`.',
      status: 'done',
      provider: 'codex-cli',
      modelId: 'gpt-6.3-astra',
      createdAt: now - 3600,
    },
    {
      id: pTurnZ1_2,
      workspaceId: projWsId,
      threadId: pZ1MainId,
      index: 2,
      kind: 'chat',
      sourceTurnIds: [pTurnZ1_1, pTurnCrossMerge],
      userPrompt: 'Add that result to the bottom of notes.md.',
      assistantResponse:
        'Added the insulin length (51 amino acids) and `ATG` start codon result to `notes.md`.',
      status: 'done',
      provider: 'codex-cli',
      modelId: 'gpt-6.3-astra',
      createdAt: now - 2100,
    },
  ];

  await db.transaction('rw', db.projects, db.workspaces, db.threads, db.turns, async () => {
    await db.projects.add(starterProject);
    await db.workspaces.bulkAdd([chatWs, projWs]);
    await db.threads.bulkAdd(threads);
    await db.turns.bulkAdd(turns);
  });
}
