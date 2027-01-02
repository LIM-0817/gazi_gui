export type CLIProvider = 'codex-cli' | 'agy-cli' | 'claude-cli';

export type LLMProvider = 'openai' | 'anthropic' | 'gemini' | CLIProvider | 'demo';

export type ThemeMode = 'light' | 'dark' | 'system';

export type ViewMode = 'canvas' | 'focus';

export interface SSHServer {
  id: string;
  alias: string;
  hostName?: string;
  user?: string;
  port?: number;
  createdAt: number;
}

export interface ProjectAgentMember {
  id: string;
  sshHost: string | null;
  workingDir?: string;
  provider: LLMProvider;
  modelId?: string;
  effort?: string;
}

export interface Project {
  id: string;
  name: string;
  agents: ProjectAgentMember[];
  collapsed?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface Workspace {
  id: string;
  title: string;
  kind?: 'chat' | 'squad';
  projectId?: string | null;
  sshHost?: string | null;
  workingDir?: string;
  defaultProvider?: LLMProvider;
  defaultModelId?: string;
  defaultEffort?: string;
  createdAt: number;
  updatedAt: number;
}

/**
 * Option 2: 연속 대화 묶음(Thread) = 1개의 캔버스 노드
 */
export interface ThreadNode {
  id: string;
  workspaceId: string;
  title: string;
  customBranchName?: string;
  description?: string;
  parentThreadId: string | null; // null이면 이 대화의 메인 Root 스레드
  forkFromTurnId: string | null; // 부모 스레드의 어느 Turn에서 갈라졌는지
  forkSnapshot?: string; // Immutable prefix at the time of a streaming fork
  anchorSnippet?: string;        // 부모 답변에서 드래그해 분기한 원문 하이라이트 구절
  colorAccent?: 'indigo' | 'emerald' | 'amber' | 'rose' | 'cyan';
  position: { x: number; y: number };
  hasManualPosition?: boolean;
  collapsedOnCanvas?: boolean;   // true면 2D 캔버스에서 레인을 접고 부모 질문 옆 배지로 축약 표시
  sshHost?: string | null;
  workingDir?: string;
  agentProvider?: LLMProvider;
  agentModelId?: string;
  agentEffort?: string;
  cliSessions?: Record<string, CLISessionBinding>;
  createdAt: number;
  updatedAt: number;
}

export interface CLISessionBinding {
  sessionId: string;
  lastTurnId: string;
  // Legacy bindings without a context stamp are replayed via filtered history.
  contextTurnIds?: string[];
  workingDir?: string;
}

export interface ContextAttachment {
  id: string;
  kind: 'file' | 'folder';
  name: string;
  metaLabel?: string;
  content: string;
}

export interface AgentWorkStep {
  id: string;
  kind?: 'read' | 'edit' | 'command' | 'search' | 'tool';
  label: string;
  detail?: string;
  diff?: string;
  additions?: number;
  deletions?: number;
  status: 'running' | 'done' | 'error';
}

export interface AgentOptionChoice {
  id: string;
  key?: string;
  label: string;
  description?: string;
  recommended?: boolean;
  replyText: string;
}

export interface AgentOptionQuestion {
  id: string;
  header?: string;
  question: string;
  multiSelect?: boolean;
  options: AgentOptionChoice[];
}

export interface Turn {
  id: string;
  workspaceId: string;
  threadId: string;
  index: number;
  kind?: 'chat' | 'merge' | 'compact'; // 'merge' = squash-merged branch conclusion, 'compact' = compacted summary checkpoint
  compactedTurnIds?: string[];   // Prior turns in this thread folded into this compact summary node
  compactedCount?: number;       // Number of conversation turns absorbed into this compact node
  compactedMergeCount?: number;  // Number of merge turns absorbed into this compact node
  mergedFromThreadId?: string;   // 병합 원본 하위 스레드 ID
  mergedFromTurnId?: string;     // 병합 시점 하위 스레드의 마지막 Turn ID (Git Graph 병합선 연결용)
  mergedFromTitle?: string;      // 병합 원본 하위 스레드 제목
  mergedFromBranchName?: string; // 병합 시점 하위 브랜치 식별자 (예: branch-3)
  mergedFromBranchColor?: string;
  mergedFromAgentLabel?: string; // 병합 원본 에이전트 + 서버 (예: Codex CLI @ lcdd)
  createdMergeBranch?: boolean;  // true if merging onto an earlier non-HEAD node auto-forked this branch
  userPrompt: string;
  attachments?: ContextAttachment[];
  thinkingText?: string;
  thinkingDurationMs?: number;
  workSteps?: AgentWorkStep[];
  optionQuestions?: AgentOptionQuestion[];
  assistantResponse: string;
  status: 'streaming' | 'done' | 'error';
  errorMessage?: string;
  provider: LLMProvider;
  modelId: string;
  sourceTurnIds?: string[]; // Actual inputs to this reply or merge
  excludedFromContext?: boolean;
  createdAt: number;
}

export interface ProviderSettings {
  theme: ThemeMode;
  activeProvider: LLMProvider;
  reasoningEffort: string;
  openaiApiKey: string;
  openaiBaseUrl: string;
  openaiModel: string;
  anthropicApiKey: string;
  anthropicModel: string;
  geminiApiKey: string;
  geminiModel: string;
  codexCliModel: string;
  agyCliModel: string;
  claudeCliModel: string;
  cliWorkingDir: string;
  sshServers: SSHServer[];
  collapsedSpaces?: Record<string, boolean>;
  rootSidebarWidth?: number;
  approvedLocalEndpoints?: string[];
  systemPrompt: string;
}

export interface InheritedSegment {
  thread: ThreadNode;
  includedTurns: Turn[];
  excludedAfterForkTurns: Turn[];
  childAnchorSnippet?: string;
}

export interface ContextLineageReport {
  targetThread: ThreadNode;
  inheritedSegments: InheritedSegment[];
  ownTurns: Turn[];
  effectiveTurns: Array<{
    turn: Turn;
    threadTitle: string;
    isInherited: boolean;
    anchorFocusForNext?: string;
  }>;
  totalIncludedTurns: number;
  totalBlockedAfterForkTurns: number;
  totalMutedTurns: number;
}
