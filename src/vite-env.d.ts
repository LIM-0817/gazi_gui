/// <reference types="vite/client" />

export type LocalCLIProviderId = 'codex-cli' | 'agy-cli' | 'claude-cli';

export type APIKeyProviderId = 'openai' | 'anthropic' | 'gemini';

export interface EndpointCredential {
  provider: APIKeyProviderId;
  baseUrl: string;
  apiKey: string;
  approvedAt: number;
  schemaVersion: number;
}

export interface StoredCredentialBundle {
  schemaVersion: 2;
  credentials: EndpointCredential[];
}

export type CredentialLoadResult =
  | { status: 'ok'; bundle: StoredCredentialBundle }
  | { status: 'empty'; bundle: null }
  | { status: 'unavailable'; bundle: null; error?: string }
  | { status: 'corrupted'; bundle: null; error?: string };

export type CredentialSaveResult =
  | { status: 'saved' }
  | { status: 'memory-only' }
  | { status: 'unavailable'; error?: string }
  | { status: 'failed'; error?: string };

export type EndpointStatus =
  | 'unconfigured'
  | 'pending-approval'
  | 'approved'
  | 'invalid'
  | 'blocked';

export interface SlashCommandItem {
  command: string;
  description: string;
  takesArgs?: boolean;
}

export interface LocalCLIInfo {
  available: boolean;
  path: string | null;
  version: string | null;
  loggedIn?: boolean;
  authDetail?: string | null;
  models: string[];
  modelEfforts?: Record<string, string[]>;
  slashCommands?: SlashCommandItem[];
}

export interface SSHConfigHostEntry {
  alias: string;
  hostName?: string;
  user?: string;
  port?: number;
  identityFile?: string;
}

export interface RemoteCLIDetectResult {
  ok: boolean;
  error: string | null;
  clis: Record<LocalCLIProviderId, LocalCLIInfo>;
}

export interface RemoteDirListResult {
  ok: boolean;
  error: string | null;
  currentDir: string;
  dirs: string[];
}

export interface LocalCLIStreamRequest {
  requestId: string;
  provider: LocalCLIProviderId;
  modelId: string;
  effort?: string;
  prompt: string;
  enableOptionCards?: boolean;
  ephemeral?: boolean;
  cwd?: string;
  sshHost?: string;
  resumeSessionId?: string;
  forkSessionId?: string;
}

export interface CLIWorkStepPayload {
  id: string;
  kind?: 'read' | 'edit' | 'command' | 'search' | 'tool';
  label: string;
  detail?: string;
  diff?: string;
  additions?: number;
  deletions?: number;
  status: 'running' | 'done' | 'error';
}

export interface CLIOptionChoicePayload {
  id: string;
  key?: string;
  label: string;
  description?: string;
  recommended?: boolean;
  replyText: string;
}

export interface CLIOptionQuestionPayload {
  id: string;
  header?: string;
  question: string;
  multiSelect?: boolean;
  options: CLIOptionChoicePayload[];
}

export type LocalCLIStreamEvent =
  | { requestId: string; type: 'session'; sessionId: string }
  | { requestId: string; type: 'thinking'; text: string }
  | { requestId: string; type: 'step'; step: CLIWorkStepPayload }
  | { requestId: string; type: 'options'; questions: CLIOptionQuestionPayload[] }
  | { requestId: string; type: 'delta'; text: string }
  | { requestId: string; type: 'done'; sessionId?: string | null }
  | { requestId: string; type: 'aborted' }
  | { requestId: string; type: 'error'; message: string };

export interface CLILoginStreamRequest {
  loginId: string;
  provider: LocalCLIProviderId;
  sshHost?: string;
  mode?: 'default' | 'device';
}

export type CLILoginStreamEvent =
  | { loginId: string; type: 'output'; text: string; url?: string; deviceCode?: string }
  | { loginId: string; type: 'done'; ok: boolean; message?: string }
  | { loginId: string; type: 'error'; message: string };

export interface ResumableCLISession {
  sessionId: string;
  title: string;
  preview?: string;
  cwd?: string;
  updatedAt: number;
  turnCount?: number;
  sameWorkspace?: boolean;
}

export interface ImportedCLITurn {
  userPrompt: string;
  assistantResponse: string;
  createdAt?: number;
}

export interface WorkspaceFileEntry {
  name: string;
  path: string;
  kind: 'dir' | 'file';
  size?: number;
}

export interface WorkspaceEntriesResult {
  ok: boolean;
  error: string | null;
  resolvedPath: string;
  entries: WorkspaceFileEntry[];
}

export interface WorkspaceFilePreviewResult {
  ok: boolean;
  error: string | null;
  content: string;
  truncated: boolean;
  isBinary: boolean;
  size: number;
  imageDataUrl?: string;
  imageMimeType?: string;
  resolvedPath?: string;
}

export interface AppUpdateCheckResult {
  ok: boolean;
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  releaseName?: string;
  releaseUrl?: string;
  dmgAssetName?: string | null;
  dmgSize?: number;
  error?: string;
}

export interface AppUpdateProgressEvent {
  phase: 'fetching-checksum' | 'downloading' | 'verifying' | 'opening' | 'done' | 'error';
  percent: number;
  downloadedBytes: number;
  totalBytes: number;
  message?: string;
}

declare global {
  interface Window {
    gaziDesktop?: {
      isElectron?: boolean;
      platform?: string;
      getAppVersion?: () => Promise<string>;
      checkForUpdates?: () => Promise<AppUpdateCheckResult>;
      downloadAndOpenUpdate?: () => Promise<{ ok: boolean; filePath?: string; error?: string }>;
      cancelUpdateDownload?: () => void;
      onUpdateProgress?: (cb: (event: AppUpdateProgressEvent) => void) => () => void;
      loadCredentials: () => Promise<CredentialLoadResult>;
      saveCredentials: (
        bundle: StoredCredentialBundle,
        opts?: { allowEmptyOverwrite?: boolean; overwriteCorrupted?: boolean }
      ) => Promise<CredentialSaveResult>;
      setThemeSource?: (mode: 'light' | 'dark' | 'system') => void;
      openExternalUrl?: (url: string) => Promise<void>;
      detectCLIs?: () => Promise<Record<LocalCLIProviderId, LocalCLIInfo>>;
      listSSHConfigHosts?: () => Promise<SSHConfigHostEntry[]>;
      detectRemoteCLIs?: (sshHost: string) => Promise<RemoteCLIDetectResult>;
      listRemoteDirs?: (sshHost: string, dirPath?: string) => Promise<RemoteDirListResult>;
      listWorkspaceCommands?: (
        provider: LocalCLIProviderId,
        cwd?: string
      ) => Promise<SlashCommandItem[]>;
      summarizeCLITitle?: (opts: {
        provider: LocalCLIProviderId;
        sshHost?: string;
        sessionId?: string;
        userPrompt: string;
        assistantSnippet?: string;
      }) => Promise<string | null>;
      listCLISessions?: (opts: {
        provider: LocalCLIProviderId;
        cwd?: string;
        sshHost?: string;
        includeAllWorkspaces?: boolean;
      }) => Promise<{
        ok: boolean;
        error: string | null;
        sessions: ResumableCLISession[];
      }>;
      loadCLISessionTurns?: (opts: {
        provider: LocalCLIProviderId;
        sessionId: string;
        cwd?: string;
        sshHost?: string;
      }) => Promise<{
        ok: boolean;
        error: string | null;
        turns: ImportedCLITurn[];
      }>;
      listWorkspaceEntries?: (opts: {
        rootPath: string;
        dirPath?: string;
        sshHost?: string;
      }) => Promise<WorkspaceEntriesResult>;
      readWorkspaceFilePreview?: (opts: {
        rootPath: string;
        filePath: string;
        sshHost?: string;
      }) => Promise<WorkspaceFilePreviewResult>;
      readAgentImagePreview?: (opts: {
        rootPath?: string;
        filePath: string;
        sshHost?: string;
      }) => Promise<WorkspaceFilePreviewResult>;
      pickFolder?: () => Promise<string | null>;
      checkCLIAuth?: (
        provider: LocalCLIProviderId,
        sshHost?: string
      ) => Promise<{ loggedIn: boolean; detail: string | null }>;
      loginCLIWithApiKey?: (opts: {
        provider: LocalCLIProviderId;
        sshHost?: string;
        apiKey: string;
      }) => Promise<{ ok: boolean; message: string }>;
      openCLILoginInTerminal?: (opts: {
        provider: LocalCLIProviderId;
        sshHost?: string;
      }) => Promise<{ ok: boolean; error?: string }>;
      startCLILogin?: (
        opts: CLILoginStreamRequest,
        onEvent: (event: CLILoginStreamEvent) => void
      ) => void;
      sendCLILoginInput?: (loginId: string, input: string) => void;
      abortCLILogin?: (loginId: string) => void;
      startCLIStream?: (
        opts: LocalCLIStreamRequest,
        onEvent: (event: LocalCLIStreamEvent) => void
      ) => void;
      abortCLIStream?: (requestId: string) => void;
    };
  }
}
