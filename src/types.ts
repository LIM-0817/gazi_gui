export type LLMProvider = 'openai' | 'anthropic' | 'gemini' | 'demo';

export type ThemeMode = 'light' | 'dark' | 'system';

export type ViewMode = 'canvas' | 'focus';

/**
 * 좌측 리스트의 각 항목 = 1개의 Root 대화(Workspace).
 * 하나의 Root 대화에 들어가면 해당 Root와 그 하위 분기들로만 이루어진 2D 캔버스 맵이 열립니다.
 */
export interface Workspace {
  id: string;
  title: string;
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
  createdAt: number;
  updatedAt: number;
}

export interface ContextAttachment {
  id: string;
  kind: 'file' | 'folder';
  name: string;
  metaLabel?: string;
  content: string;
}

export interface Turn {
  id: string;
  workspaceId: string;
  threadId: string;
  index: number;
  kind?: 'chat' | 'merge';       // 'merge'면 하위 브랜치에서 요약 병합(Squash Merge)된 결론 커밋
  mergedFromThreadId?: string;   // 병합 원본 하위 스레드 ID
  mergedFromTurnId?: string;     // 병합 시점 하위 스레드의 마지막 Turn ID (Git Graph 병합선 연결용)
  mergedFromTitle?: string;      // 병합 원본 하위 스레드 제목
  mergedFromBranchName?: string; // 병합 시점 하위 브랜치 식별자 (예: branch-3)
  mergedFromBranchColor?: string;
  userPrompt: string;
  attachments?: ContextAttachment[];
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
  openaiApiKey: string;
  openaiBaseUrl: string;
  openaiModel: string;
  anthropicApiKey: string;
  anthropicModel: string;
  geminiApiKey: string;
  geminiModel: string;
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
