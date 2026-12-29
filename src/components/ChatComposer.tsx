import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  ChevronDown,
  FileText,
  Folder,
  Gauge,
  History,
  KeyRound,
  Loader2,
  LogIn,
  Plus,
  RefreshCw,
  Slash,
  Square,
  X,
} from 'lucide-react';
import type { ContextAttachment, LLMProvider } from '../types';
import type { SlashCommandItem } from '../vite-env';
import { isIMEComposing } from '../utils/ime';
import { normalizeSubModelId, resolveThreadTarget, useAppStore } from '../store/useAppStore';
import {
  isCLIProvider,
  isLocalOpenAIEndpoint,
  PROVIDER_MODELS,
} from '../llm/streaming';
import { ModelBrandIcon } from './ModelBrandIcon';

const IGNORED_SEGMENTS = new Set([
  'node_modules',
  '.git',
  'dist',
  'release',
  '.next',
  '.turbo',
  '.cache',
  '__pycache__',
  '.venv',
  'venv',
]);

const BINARY_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'icns', 'bmp', 'tiff',
  'mp3', 'wav', 'ogg', 'mp4', 'mov', 'avi', 'webm',
  'zip', 'tar', 'gz', '7z', 'rar', 'dmg', 'asar', 'exe', 'dll', 'so', 'dylib',
  'pdf', 'woff', 'woff2', 'ttf', 'otf', 'eot',
]);

const MAX_SINGLE_FILE_CHARS = 36_000;
const MAX_FOLDER_CONTENT_CHARS = 72_000;

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isLikelyBinaryFile(fileName: string): boolean {
  const dotIdx = fileName.lastIndexOf('.');
  if (dotIdx === -1) return false;
  const ext = fileName.slice(dotIdx + 1).toLowerCase();
  return BINARY_EXTENSIONS.has(ext);
}

function shouldSkipRelativePath(relPath: string): boolean {
  const parts = relPath.split('/');
  for (const part of parts) {
    if (part === '.DS_Store' || IGNORED_SEGMENTS.has(part)) return true;
  }
  return false;
}

function uidAttach(): string {
  return `att_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function formatEffortLabel(level: string): string {
  if (!level || level === 'default') return 'Auto';
  if (level === 'xhigh') return 'XHigh';
  return level.charAt(0).toUpperCase() + level.slice(1);
}

async function readSingleFileAttachment(file: File): Promise<ContextAttachment> {
  if (isLikelyBinaryFile(file.name) || file.size > 2 * 1024 * 1024) {
    return {
      id: uidAttach(),
      kind: 'file',
      name: file.name,
      metaLabel: formatByteSize(file.size),
      content: `[Attached file: ${file.name} (${file.type || 'binary'}, ${formatByteSize(file.size)})]`,
    };
  }

  const rawText = await file.text();
  const truncated =
    rawText.length > MAX_SINGLE_FILE_CHARS
      ? `${rawText.slice(0, MAX_SINGLE_FILE_CHARS)}\n\n[Truncated, total ${rawText.length.toLocaleString()} chars]`
      : rawText;

  return {
    id: uidAttach(),
    kind: 'file',
    name: file.name,
    metaLabel: formatByteSize(file.size),
    content: `### File: ${file.name}\n\`\`\`\n${truncated}\n\`\`\``,
  };
}

async function readFolderAttachment(fileList: FileList): Promise<ContextAttachment | null> {
  const allFiles = Array.from(fileList);
  if (allFiles.length === 0) return null;

  const firstRel = (allFiles[0] as File & { webkitRelativePath?: string }).webkitRelativePath || allFiles[0].name;
  const folderName = firstRel.split('/')[0] || 'folder';

  const filtered = allFiles.filter((f) => {
    const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    return !shouldSkipRelativePath(rel);
  });

  filtered.sort((a, b) => {
    const ra = (a as File & { webkitRelativePath?: string }).webkitRelativePath || a.name;
    const rb = (b as File & { webkitRelativePath?: string }).webkitRelativePath || b.name;
    return ra.localeCompare(rb);
  });

  const treeLines = filtered
    .slice(0, 120)
    .map((f) => `- ${(f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name}`);
  if (filtered.length > 120) {
    treeLines.push(`- (+${filtered.length - 120} more files)`);
  }

  let budget = MAX_FOLDER_CONTENT_CHARS;
  const snippets: string[] = [];

  for (const f of filtered) {
    if (budget <= 0) break;
    const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    if (isLikelyBinaryFile(f.name) || f.size > 512 * 1024) continue;
    try {
      const txt = await f.text();
      if (!txt.trim() || txt.includes('\u0000')) continue;
      const sliceLen = Math.min(txt.length, 8_000, budget);
      const body =
        txt.length > sliceLen ? `${txt.slice(0, sliceLen)}\n[Truncated]` : txt;
      snippets.push(`#### ${rel}\n\`\`\`\n${body}\n\`\`\``);
      budget -= sliceLen;
    } catch {
      // ignore unreadable file
    }
  }

  const content = [
    `### Folder: ${folderName} (${filtered.length} files)`,
    `#### Directory Structure\n${treeLines.join('\n')}`,
    snippets.length > 0 ? `#### Key File Contents\n${snippets.join('\n\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  return {
    id: uidAttach(),
    kind: 'folder',
    name: folderName,
    metaLabel: `${filtered.length} files`,
    content,
  };
}

export interface ComposerBranchOption {
  threadId: string;
  name: string;
  color: string;
  isCurrent: boolean;
}

export interface ComposerSlashContext {
  canMerge?: boolean;
  onBranch?: (promptText?: string) => Promise<void> | void;
  onMerge?: () => void;
}

interface SlashMenuOption {
  command: string;
  description: string;
  sourceLabel: string;
  kind: 'agent' | 'gazi';
  takesArgs?: boolean;
}

interface ChatComposerProps {
  threadId?: string;
  placeholder?: string;
  autoFocus?: boolean;
  isStreaming?: boolean;
  branchBadge?: {
    name: string;
    color: string;
    branches?: ComposerBranchOption[];
    onSelectBranch?: (threadId: string) => void;
    onCreateBranch?: () => void;
    onContextMenu?: (e: React.MouseEvent, threadId?: string) => void;
  };
  slashContext?: ComposerSlashContext;
  onStopStreaming?: () => void;
  onSubmit: (prompt: string, attachments: ContextAttachment[]) => Promise<void> | void;
}

export const ChatComposer: React.FC<ChatComposerProps> = ({
  threadId,
  placeholder = 'Ask anything',
  autoFocus = false,
  isStreaming = false,
  branchBadge,
  slashContext,
  onStopStreaming,
  onSubmit,
}) => {
  const [prompt, setPrompt] = useState('');
  const [attachments, setAttachments] = useState<ContextAttachment[]>([]);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isModelPickerOpen, setIsModelPickerOpen] = useState(false);
  const [isEffortPickerOpen, setIsEffortPickerOpen] = useState(false);
  const [isBranchPickerOpen, setIsBranchPickerOpen] = useState(false);
  const [isReadingContext, setIsReadingContext] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);

  const [workspaceSlashCommands, setWorkspaceSlashCommands] = useState<SlashCommandItem[]>([]);
  const [selectedSlashIndex, setSelectedSlashIndex] = useState(0);
  const [dismissedSlashToken, setDismissedSlashToken] = useState<string | null>(null);

  const settings = useAppStore((s) => s.settings);
  const providerModels = useAppStore((s) => s.providerModels);
  const loadingProviderModels = useAppStore((s) => s.loadingProviderModels);
  const cliStatus = useAppStore((s) => s.cliStatus);
  const remoteCliStatus = useAppStore((s) => s.remoteCliStatus);
  const isDetectingCLIs = useAppStore((s) => s.isDetectingCLIs);
  const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId);
  const activeStoreThreadId = useAppStore((s) => s.activeThreadId);
  const workspaces = useAppStore((s) => s.workspaces);
  const threads = useAppStore((s) => s.threads);
  const turns = useAppStore((s) => s.turns);
  const viewMode = useAppStore((s) => s.viewMode);

  const updateSettings = useAppStore((s) => s.updateSettings);
  const updateWorkspaceModel = useAppStore((s) => s.updateWorkspaceModel);
  const updateWorkspaceEffort = useAppStore((s) => s.updateWorkspaceEffort);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const openNewChatModal = useAppStore((s) => s.openNewChatModal);
  const openCLILoginModal = useAppStore((s) => s.openCLILoginModal);
  const openResumeModal = useAppStore((s) => s.openResumeModal);
  const setViewMode = useAppStore((s) => s.setViewMode);
  const refreshAvailableModels = useAppStore((s) => s.refreshAvailableModels);
  const detectLocalCLIs = useAppStore((s) => s.detectLocalCLIs);
  const detectRemoteCLIsForHost = useAppStore((s) => s.detectRemoteCLIsForHost);

  const activeWs = useMemo(
    () => workspaces.find((w) => w.id === activeWorkspaceId),
    [workspaces, activeWorkspaceId]
  );

  const effectiveThreadId = threadId ?? activeStoreThreadId;
  const targetThread = useMemo(
    () => (effectiveThreadId ? threads.find((t) => t.id === effectiveThreadId) : undefined),
    [threads, effectiveThreadId]
  );

  const threadTarget = useMemo(
    () => resolveThreadTarget(targetThread, activeWs, turns, settings),
    [targetThread, activeWs, turns, settings]
  );

  const activeSshHost = threadTarget.sshHost;
  const activeWorkingDir = threadTarget.workingDir ?? '';

  const effectiveCliStatus = activeSshHost
    ? remoteCliStatus[activeSshHost]?.clis
    : cliStatus;

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);
  const modelPickerRef = useRef<HTMLDivElement | null>(null);
  const effortPickerRef = useRef<HTMLDivElement | null>(null);
  const branchPickerRef = useRef<HTMLDivElement | null>(null);
  const slashListRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  // Enforce 1 Agent Zone = 1 Locked Agent; Model selector shows ONLY real sub-models!
  const effectiveProvider: LLMProvider = threadTarget.provider;

  const activeAgentLabel = useMemo(() => {
    if (effectiveProvider === 'openai' && isLocalOpenAIEndpoint(settings)) {
      return 'Local LLM';
    }
    const base = PROVIDER_MODELS[effectiveProvider].label;
    if (isCLIProvider(effectiveProvider)) {
      return `${base} · ${activeSshHost || 'This computer'}`;
    }
    return base;
  }, [effectiveProvider, settings, activeSshHost]);

  const singleAgentModels = useMemo(() => {
    const filterOutDefault = (arr: string[]) => arr.filter((m) => m && m !== 'default');
    if (isCLIProvider(effectiveProvider)) {
      const detected = filterOutDefault(
        effectiveCliStatus?.[effectiveProvider]?.models ?? providerModels[effectiveProvider] ?? []
      );
      return detected.length > 0
        ? detected
        : filterOutDefault(PROVIDER_MODELS[effectiveProvider].models);
    }
    if (effectiveProvider === 'demo') {
      return PROVIDER_MODELS.demo.models;
    }
    const fetched = filterOutDefault(providerModels[effectiveProvider] ?? []);
    if (effectiveProvider === 'openai' && isLocalOpenAIEndpoint(settings)) {
      return fetched;
    }
    return fetched.length > 0 ? fetched : PROVIDER_MODELS[effectiveProvider].models;
  }, [effectiveProvider, effectiveCliStatus, providerModels, settings]);

  const activeRawModelId = useMemo(
    () => normalizeSubModelId(effectiveProvider, threadTarget.modelId, singleAgentModels),
    [effectiveProvider, threadTarget.modelId, singleAgentModels]
  );

  const activeModelDisplay = useMemo(() => {
    if (effectiveProvider === 'demo') return 'Demo';
    return activeRawModelId;
  }, [effectiveProvider, activeRawModelId]);

  const needsCliLogin =
    isCLIProvider(effectiveProvider) &&
    Boolean(effectiveCliStatus?.[effectiveProvider]?.available) &&
    effectiveCliStatus?.[effectiveProvider]?.loggedIn === false;

  // Supported reasoning effort levels for the active provider & model
  const supportedEfforts = useMemo(() => {
    if (isCLIProvider(effectiveProvider)) {
      const map = effectiveCliStatus?.[effectiveProvider]?.modelEfforts;
      return map?.[activeRawModelId] ?? map?.default ?? ['low', 'medium', 'high', 'xhigh'];
    }
    if (effectiveProvider === 'openai' && /^(o[134]|gpt-5)/i.test(activeRawModelId)) {
      return ['low', 'medium', 'high'];
    }
    return [];
  }, [effectiveProvider, activeRawModelId, effectiveCliStatus]);

  const activeEffort = useMemo(() => {
    const saved = threadTarget.effort || 'default';
    if (saved === 'default') return 'default';
    return supportedEfforts.includes(saved) ? saved : 'default';
  }, [threadTarget.effort, supportedEfforts]);

  // Load workspace-scoped slash commands/skills for local CLI workspaces
  useEffect(() => {
    if (
      activeSshHost ||
      !isCLIProvider(effectiveProvider) ||
      !window.gaziDesktop?.listWorkspaceCommands
    ) {
      setWorkspaceSlashCommands([]);
      return;
    }
    let cancelled = false;
    void window.gaziDesktop
      .listWorkspaceCommands(effectiveProvider, activeWorkingDir || undefined)
      .then((cmds) => {
        if (!cancelled) {
          setWorkspaceSlashCommands(cmds ?? []);
        }
      })
      .catch(() => {
        if (!cancelled) setWorkspaceSlashCommands([]);
      });
    return () => {
      cancelled = true;
    };
  }, [effectiveProvider, activeWorkingDir, activeSshHost]);

  // Build combined slash command catalog for active model/agent + GaziGUI actions
  const allSlashOptions = useMemo(() => {
    const list: SlashMenuOption[] = [];
    const seen = new Set<string>();

    const pushOption = (opt: SlashMenuOption) => {
      if (seen.has(opt.command)) return;
      seen.add(opt.command);
      list.push(opt);
    };

    if (isCLIProvider(effectiveProvider)) {
      const agentTag =
        effectiveProvider === 'codex-cli'
          ? 'Codex'
          : effectiveProvider === 'agy-cli'
          ? 'AGY'
          : 'Claude';
      pushOption({
        command: '/resume',
        description: 'Resume a previous session from this workspace',
        sourceLabel: agentTag,
        kind: 'gazi',
        takesArgs: false,
      });
      const cliCmds = !activeSshHost && workspaceSlashCommands.length > 0
        ? workspaceSlashCommands
        : effectiveCliStatus?.[effectiveProvider]?.slashCommands ?? [];
      for (const item of cliCmds) {
        pushOption({
          command: item.command,
          description: item.description,
          sourceLabel: agentTag,
          kind: item.command === '/resume' ? 'gazi' : 'agent',
          takesArgs: item.takesArgs,
        });
      }
    } else if (
      effectiveProvider === 'openai' &&
      activeRawModelId.toLowerCase().includes('qwen3')
    ) {
      pushOption({
        command: '/think',
        description: 'Enable Qwen3 step-by-step reasoning mode',
        sourceLabel: 'Qwen3',
        kind: 'agent',
        takesArgs: true,
      });
      pushOption({
        command: '/no_think',
        description: 'Skip Qwen3 thinking block for direct answers',
        sourceLabel: 'Qwen3',
        kind: 'agent',
        takesArgs: true,
      });
    }

    if (slashContext?.onBranch || branchBadge?.onCreateBranch) {
      pushOption({
        command: '/branch',
        description: 'Create an isolated child branch from the current turn',
        sourceLabel: 'GaziGUI',
        kind: 'gazi',
        takesArgs: true,
      });
    }
    if (slashContext?.canMerge && slashContext.onMerge) {
      pushOption({
        command: '/merge',
        description: 'Squash-merge this child branch conclusion into parent',
        sourceLabel: 'GaziGUI',
        kind: 'gazi',
        takesArgs: false,
      });
    }
    pushOption({
      command: '/new',
      description: 'Open New Chat modal for the active Space',
      sourceLabel: 'GaziGUI',
      kind: 'gazi',
      takesArgs: false,
    });
    pushOption({
      command: '/model',
      description: 'Open model and code agent selector',
      sourceLabel: 'GaziGUI',
      kind: 'gazi',
      takesArgs: false,
    });
    if (supportedEfforts.length > 0) {
      pushOption({
        command: '/effort',
        description: 'Select model reasoning effort level',
        sourceLabel: 'GaziGUI',
        kind: 'gazi',
        takesArgs: false,
      });
    }
    pushOption({
      command: viewMode === 'canvas' ? '/chat' : '/canvas',
      description:
        viewMode === 'canvas'
          ? 'Switch to focused branch chat view'
          : 'Switch to 2D branch canvas map',
      sourceLabel: 'GaziGUI',
      kind: 'gazi',
      takesArgs: false,
    });

    return list;
  }, [
    effectiveProvider,
    activeRawModelId,
    activeSshHost,
    workspaceSlashCommands,
    effectiveCliStatus,
    slashContext,
    branchBadge,
    supportedEfforts.length,
    viewMode,
  ]);

  const slashQueryMatch = useMemo(() => {
    if (prompt.includes('\n')) return null;
    const m = prompt.match(/^\/([^\s]*)$/);
    return m ? m[1].toLowerCase() : null;
  }, [prompt]);

  const filteredSlashOptions = useMemo(() => {
    if (slashQueryMatch === null) return [];
    if (!slashQueryMatch) return allSlashOptions;
    const prefixMatches: SlashMenuOption[] = [];
    const substringMatches: SlashMenuOption[] = [];
    for (const item of allSlashOptions) {
      const name = item.command.slice(1).toLowerCase();
      if (name.startsWith(slashQueryMatch)) {
        prefixMatches.push(item);
      } else if (
        name.includes(slashQueryMatch) ||
        item.description.toLowerCase().includes(slashQueryMatch)
      ) {
        substringMatches.push(item);
      }
    }
    return [...prefixMatches, ...substringMatches];
  }, [slashQueryMatch, allSlashOptions]);

  const isSlashMenuVisible =
    slashQueryMatch !== null &&
    dismissedSlashToken !== prompt &&
    filteredSlashOptions.length > 0;

  useEffect(() => {
    setSelectedSlashIndex(0);
  }, [slashQueryMatch]);

  useEffect(() => {
    if (!isSlashMenuVisible || !slashListRef.current) return;
    const activeEl = slashListRef.current.querySelector(
      `[data-slash-idx="${selectedSlashIndex}"]`
    ) as HTMLElement | null;
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [selectedSlashIndex, isSlashMenuVisible]);

  const isAnyModelLoading = Boolean(
    isDetectingCLIs ||
      loadingProviderModels.openai ||
      loadingProviderModels.anthropic ||
      loadingProviderModels.gemini
  );

  const closeAllDropdowns = () => {
    setIsMenuOpen(false);
    setIsModelPickerOpen(false);
    setIsEffortPickerOpen(false);
    setIsBranchPickerOpen(false);
  };

  const handleSelectModel = (modelId: string) => {
    if (activeWorkspaceId) {
      void updateWorkspaceModel(activeWorkspaceId, modelId, effectiveThreadId);
    } else if (effectiveProvider === 'openai') {
      updateSettings({ openaiModel: modelId });
    } else if (effectiveProvider === 'anthropic') {
      updateSettings({ anthropicModel: modelId });
    } else if (effectiveProvider === 'gemini') {
      updateSettings({ geminiModel: modelId });
    } else if (effectiveProvider === 'codex-cli') {
      updateSettings({ codexCliModel: modelId });
    } else if (effectiveProvider === 'agy-cli') {
      updateSettings({ agyCliModel: modelId });
    } else if (effectiveProvider === 'claude-cli') {
      updateSettings({ claudeCliModel: modelId });
    }
    setIsModelPickerOpen(false);
    textareaRef.current?.focus();
  };

  const handleSelectEffort = (level: string) => {
    if (activeWorkspaceId) {
      void updateWorkspaceEffort(activeWorkspaceId, level, effectiveThreadId);
    } else {
      updateSettings({ reasoningEffort: level });
    }
    setIsEffortPickerOpen(false);
    textareaRef.current?.focus();
  };

  const applySlashSelection = (option: SlashMenuOption, viaTab = false) => {
    if (option.kind === 'gazi' && !viaTab) {
      if (option.command === '/resume') {
        setPrompt('');
        closeAllDropdowns();
        openResumeModal(effectiveThreadId);
        return;
      }
      if (option.command === '/model') {
        setPrompt('');
        closeAllDropdowns();
        setIsModelPickerOpen(true);
        return;
      }
      if (option.command === '/effort') {
        setPrompt('');
        closeAllDropdowns();
        setIsEffortPickerOpen(true);
        return;
      }
      if (option.command === '/new') {
        setPrompt('');
        closeAllDropdowns();
        openNewChatModal(activeSshHost);
        return;
      }
      if (option.command === '/merge' && slashContext?.canMerge && slashContext.onMerge) {
        setPrompt('');
        closeAllDropdowns();
        slashContext.onMerge();
        return;
      }
      if (option.command === '/branch') {
        setPrompt('');
        closeAllDropdowns();
        if (slashContext?.onBranch) {
          void slashContext.onBranch();
        } else {
          branchBadge?.onCreateBranch?.();
        }
        return;
      }
      if (option.command === '/canvas') {
        setPrompt('');
        closeAllDropdowns();
        setViewMode('canvas');
        return;
      }
      if (option.command === '/chat') {
        setPrompt('');
        closeAllDropdowns();
        setViewMode('focus');
        return;
      }
    }

    const completed = `${option.command} `;
    setPrompt(completed);
    setDismissedSlashToken(null);
    window.requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(completed.length, completed.length);
      }
    });
  };

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 176)}px`;
  }, [prompt]);

  useEffect(() => {
    if (!isMenuOpen && !isBranchPickerOpen && !isModelPickerOpen && !isEffortPickerOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (isMenuOpen && menuContainerRef.current && !menuContainerRef.current.contains(e.target as Node)) {
        setIsMenuOpen(false);
      }
      if (isModelPickerOpen && modelPickerRef.current && !modelPickerRef.current.contains(e.target as Node)) {
        setIsModelPickerOpen(false);
      }
      if (isEffortPickerOpen && effortPickerRef.current && !effortPickerRef.current.contains(e.target as Node)) {
        setIsEffortPickerOpen(false);
      }
      if (isBranchPickerOpen && branchPickerRef.current && !branchPickerRef.current.contains(e.target as Node)) {
        setIsBranchPickerOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeAllDropdowns();
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isMenuOpen, isBranchPickerOpen, isModelPickerOpen, isEffortPickerOpen]);

  useEffect(() => {
    if (folderInputRef.current) {
      folderInputRef.current.setAttribute('webkitdirectory', '');
      folderInputRef.current.setAttribute('directory', '');
    }
  }, []);

  const canSend = !isStreaming && !isReadingContext && (prompt.trim().length > 0 || attachments.length > 0);

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!canSend) return;
    const nextPrompt = prompt.trim();

    // Intercept GaziGUI native slash commands even when typed manually with args
    if (/^\/resume(\s|$)/i.test(nextPrompt) && isCLIProvider(effectiveProvider)) {
      const arg = nextPrompt.replace(/^\/resume\s*/i, '').trim();
      setPrompt('');
      closeAllDropdowns();
      openResumeModal(effectiveThreadId, arg || undefined);
      return;
    }
    if (/^\/branch(\s|$)/i.test(nextPrompt)) {
      const arg = nextPrompt.replace(/^\/branch\s*/i, '').trim();
      setPrompt('');
      closeAllDropdowns();
      if (slashContext?.onBranch) {
        await slashContext.onBranch(arg || undefined);
        return;
      }
      if (!arg && branchBadge?.onCreateBranch) {
        branchBadge.onCreateBranch();
        return;
      }
    }
    if (/^\/merge$/i.test(nextPrompt) && slashContext?.canMerge && slashContext.onMerge) {
      setPrompt('');
      closeAllDropdowns();
      slashContext.onMerge();
      return;
    }
    if (/^\/new$/i.test(nextPrompt)) {
      setPrompt('');
      closeAllDropdowns();
      openNewChatModal(activeSshHost);
      return;
    }
    if (/^\/model$/i.test(nextPrompt)) {
      setPrompt('');
      closeAllDropdowns();
      setIsModelPickerOpen(true);
      return;
    }
    if (/^\/effort(\s|$)/i.test(nextPrompt) && supportedEfforts.length > 0) {
      const arg = nextPrompt.replace(/^\/effort\s*/i, '').trim().toLowerCase();
      setPrompt('');
      closeAllDropdowns();
      if (arg && (arg === 'default' || arg === 'auto' || supportedEfforts.includes(arg))) {
        const nextEffort = arg === 'auto' ? 'default' : arg;
        if (activeWorkspaceId) {
          void updateWorkspaceEffort(activeWorkspaceId, nextEffort, effectiveThreadId);
        } else {
          updateSettings({ reasoningEffort: nextEffort });
        }
      } else {
        setIsEffortPickerOpen(true);
      }
      return;
    }
    if (/^\/canvas$/i.test(nextPrompt)) {
      setPrompt('');
      closeAllDropdowns();
      setViewMode('canvas');
      return;
    }
    if (/^\/chat$/i.test(nextPrompt)) {
      setPrompt('');
      closeAllDropdowns();
      setViewMode('focus');
      return;
    }

    const nextAttachments = attachments;
    setPrompt('');
    setAttachments([]);
    setDismissedSlashToken(null);
    closeAllDropdowns();
    await onSubmit(nextPrompt, nextAttachments);
  };

  const handleFilesPicked = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setIsReadingContext(true);
    try {
      const loaded = await Promise.all(Array.from(files).map((f) => readSingleFileAttachment(f)));
      setAttachments((prev) => [...prev, ...loaded]);
    } finally {
      setIsReadingContext(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
      textareaRef.current?.focus();
    }
  };

  const handleFolderPicked = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setIsReadingContext(true);
    try {
      const folderAtt = await readFolderAttachment(files);
      if (folderAtt) {
        setAttachments((prev) => [...prev, folderAtt]);
      }
    } finally {
      setIsReadingContext(false);
      if (folderInputRef.current) folderInputRef.current.value = '';
      textareaRef.current?.focus();
    }
  };

  return (
    <form
      onSubmit={(e) => void handleSend(e)}
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragOver(true);
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragOver(false);
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          void handleFilesPicked(e.dataTransfer.files);
        }
      }}
      className={`relative rounded-2xl border bg-surface shadow-xs transition-colors flex flex-col ${
        isDragOver
          ? 'border-ink ring-2 ring-ink/15'
          : 'border-sage-hairline focus-within:border-muted'
      }`}
    >
      {/* Automatic '/' Slash-Command Autocomplete Palette */}
      {isSlashMenuVisible && (
        <div className="absolute bottom-full left-0 right-0 mb-2.5 rounded-menu bg-surface border border-sage-hairline shadow-xl overflow-hidden z-50 select-none">
          <div className="px-3 py-1.5 border-b border-sage-hairline-light bg-sage-subtle flex items-center justify-between">
            <span className="text-[10.5px] font-semibold uppercase tracking-wider text-muted flex items-center gap-1.5">
              <Slash className="w-3 h-3" />
              <span>Commands</span>
            </span>
            <span className="text-[10px] text-muted">↑↓ navigate · Enter select</span>
          </div>
          <div ref={slashListRef} className="max-h-56 overflow-y-auto py-1">
            {filteredSlashOptions.map((item, idx) => {
              const isSelected = idx === selectedSlashIndex;
              return (
                <button
                  key={item.command}
                  type="button"
                  data-slash-idx={idx}
                  onMouseEnter={() => setSelectedSlashIndex(idx)}
                  onMouseDown={(e) => {
                    // Prevent textarea blur before selection applies
                    e.preventDefault();
                    applySlashSelection(item, false);
                  }}
                  className={`w-full px-3 py-2 text-left flex items-center justify-between gap-3 transition-colors ${
                    isSelected
                      ? 'bg-sage-surface text-ink'
                      : 'text-ink-secondary hover:bg-sage-subtle hover:text-ink'
                  }`}
                >
                  <div className="min-w-0 flex items-baseline gap-2.5">
                    <span className="font-mono text-xs font-semibold text-ink shrink-0">
                      {item.command}
                    </span>
                    <span className="text-xs text-muted truncate">{item.description}</span>
                  </div>
                  <span className="px-1.5 py-0.5 rounded bg-sage-subtle border border-sage-hairline text-[10px] font-medium text-muted shrink-0">
                    {item.sourceLabel}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {branchBadge && (
        <div
          ref={branchPickerRef}
          className="absolute -top-[17px] left-3.5 z-30 select-none pointer-events-auto"
        >
          <button
            type="button"
            onClick={() => {
              if (!branchBadge.branches && !branchBadge.onCreateBranch) return;
              setIsMenuOpen(false);
              setIsModelPickerOpen(false);
              setIsEffortPickerOpen(false);
              setIsBranchPickerOpen((v) => !v);
            }}
            onContextMenu={(e) => {
              if (branchBadge.onContextMenu) {
                e.preventDefault();
                e.stopPropagation();
                setIsBranchPickerOpen(false);
                branchBadge.onContextMenu(e);
              }
            }}
            className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-surface hover:bg-sage-subtle border border-sage-hairline hover:border-muted shadow-2xs transition-colors cursor-pointer"
          >
            <span
              style={{ backgroundColor: branchBadge.color }}
              className="w-2 h-2 rounded-full shrink-0"
              aria-hidden="true"
            />
            <span className="font-branch text-[14px] leading-tight text-ink">
              {branchBadge.name}
            </span>
            {(branchBadge.branches || branchBadge.onCreateBranch) && (
              <ChevronDown
                className={`w-3 h-3 text-muted transition-transform ${
                  isBranchPickerOpen ? 'rotate-180' : ''
                }`}
              />
            )}
          </button>

          {isBranchPickerOpen && (
            <div className="absolute bottom-full left-0 mb-1.5 min-w-[172px] max-w-[240px] rounded-menu bg-surface border border-sage-hairline shadow-lg py-1 z-40">
              {branchBadge.branches && branchBadge.branches.length > 0 && (
                <div className="max-h-56 overflow-y-auto">
                  {branchBadge.branches.map((b) => (
                    <button
                      key={b.threadId}
                      type="button"
                      onClick={() => {
                        setIsBranchPickerOpen(false);
                        branchBadge.onSelectBranch?.(b.threadId);
                        textareaRef.current?.focus();
                      }}
                      onContextMenu={(e) => {
                        if (branchBadge.onContextMenu) {
                          e.preventDefault();
                          e.stopPropagation();
                          setIsBranchPickerOpen(false);
                          branchBadge.onContextMenu(e, b.threadId);
                        }
                      }}
                      className={`w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 transition-colors ${
                        b.isCurrent
                          ? 'bg-sage-surface text-ink'
                          : 'text-ink-secondary hover:bg-sage-subtle hover:text-ink'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <span
                          style={{ backgroundColor: b.color }}
                          className="w-2 h-2 rounded-full shrink-0"
                          aria-hidden="true"
                        />
                        <span className="font-branch text-[13px] truncate">{b.name}</span>
                      </span>
                      {b.isCurrent && <Check className="w-3.5 h-3.5 text-ink shrink-0" />}
                    </button>
                  ))}
                </div>
              )}

              {branchBadge.onCreateBranch && (
                <>
                  {branchBadge.branches && branchBadge.branches.length > 0 && (
                    <div className="my-1 border-t border-sage-hairline-light" />
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setIsBranchPickerOpen(false);
                      branchBadge.onCreateBranch?.();
                      textareaRef.current?.focus();
                    }}
                    className="w-full px-3 py-1.5 text-left text-xs font-medium text-ink hover:bg-sage-surface flex items-center gap-2 transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5 text-ink-secondary shrink-0" />
                    <span>New branch</span>
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      )}

      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => void handleFilesPicked(e.target.files)}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => void handleFolderPicked(e.target.files)}
      />

      {attachments.length > 0 && (
        <div
          className={`px-3.5 ${
            branchBadge ? 'pt-4' : 'pt-3'
          } pb-0.5 flex flex-wrap items-center gap-1.5`}
        >
          {attachments.map((att) => (
            <span
              key={att.id}
              className="inline-flex items-center gap-1.5 max-w-[240px] pl-2.5 pr-1.5 py-1 rounded-lg bg-sage-surface border border-sage-hairline text-xs text-ink"
            >
              {att.kind === 'folder' ? (
                <Folder className="w-3.5 h-3.5 text-ink-secondary shrink-0" />
              ) : (
                <FileText className="w-3.5 h-3.5 text-ink-secondary shrink-0" />
              )}
              <span className="truncate font-medium">{att.name}</span>
              {att.metaLabel && (
                <span className="text-[11px] text-muted shrink-0">{att.metaLabel}</span>
              )}
              <button
                type="button"
                onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                aria-label={`Remove ${att.name}`}
                className="p-0.5 rounded text-muted hover:text-ink hover:bg-accent-tint-strong transition-colors shrink-0"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* Top Row: Full-Width Text Input Area */}
      <div
        className={`px-4 ${
          branchBadge && attachments.length === 0 ? 'pt-4' : 'pt-3.5'
        } pb-1.5`}
      >
        <textarea
          ref={textareaRef}
          autoFocus={autoFocus}
          rows={1}
          value={prompt}
          onChange={(e) => {
            setPrompt(e.target.value);
            if (dismissedSlashToken !== null) {
              setDismissedSlashToken(null);
            }
          }}
          placeholder={placeholder}
          className="w-full bg-transparent border-0 p-0 text-sm text-ink placeholder:text-muted-light focus:outline-none resize-none leading-relaxed min-h-[26px] max-h-44"
          onKeyDown={(e) => {
            if (isIMEComposing(e)) return;

            if (isSlashMenuVisible) {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedSlashIndex((prev) => (prev + 1) % filteredSlashOptions.length);
                return;
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedSlashIndex(
                  (prev) => (prev - 1 + filteredSlashOptions.length) % filteredSlashOptions.length
                );
                return;
              }
              if (e.key === 'Tab') {
                e.preventDefault();
                const target = filteredSlashOptions[selectedSlashIndex] ?? filteredSlashOptions[0];
                if (target) applySlashSelection(target, true);
                return;
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                const target = filteredSlashOptions[selectedSlashIndex] ?? filteredSlashOptions[0];
                if (target) applySlashSelection(target, false);
                return;
              }
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setDismissedSlashToken(prompt);
                return;
              }
            }

            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void handleSend();
            }
          }}
        />
      </div>

      {/* Bottom Row: Dedicated Action Bar */}
      <div className="flex items-center justify-between px-3 pb-2 pt-1">
        <div className="flex items-center gap-1.5 flex-wrap">
          {/* Add Context (+) */}
          <div ref={menuContainerRef} className="relative flex items-center">
            <button
              type="button"
              onClick={() => {
                setIsModelPickerOpen(false);
                setIsEffortPickerOpen(false);
                setIsBranchPickerOpen(false);
                setIsMenuOpen((v) => !v);
              }}
              title="Add context"
              aria-label="Add context"
              className={`w-6 h-6 rounded-full border flex items-center justify-center transition-colors ${
                isMenuOpen
                  ? 'bg-sage-surface border-muted text-ink'
                  : 'bg-surface border-sage-hairline text-ink-secondary hover:text-ink hover:bg-sage-surface hover:border-muted'
              }`}
            >
              {isReadingContext ? (
                <Loader2 className="w-3 h-3 animate-spin text-ink" />
              ) : (
                <Plus className="w-3.5 h-3.5" />
              )}
            </button>

            {isMenuOpen && (
              <div className="absolute bottom-full left-0 mb-2 w-36 py-1 rounded-menu bg-surface border border-sage-hairline shadow-lg z-40 select-none">
                <button
                  type="button"
                  onClick={() => {
                    setIsMenuOpen(false);
                    fileInputRef.current?.click();
                  }}
                  className="w-full px-3 py-2 text-left text-xs text-ink hover:bg-sage-surface flex items-center gap-2 transition-colors"
                >
                  <FileText className="w-3.5 h-3.5 text-ink-secondary shrink-0" />
                  <span>Add file</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsMenuOpen(false);
                    folderInputRef.current?.click();
                  }}
                  className="w-full px-3 py-2 text-left text-xs text-ink hover:bg-sage-surface flex items-center gap-2 transition-colors"
                >
                  <Folder className="w-3.5 h-3.5 text-ink-secondary shrink-0" />
                  <span>Add folder</span>
                </button>
              </div>
            )}
          </div>

          {/* Sub-Model Selector */}
          <div ref={modelPickerRef} className="relative flex items-center">
            <button
              type="button"
              onClick={() => {
                setIsMenuOpen(false);
                setIsEffortPickerOpen(false);
                setIsBranchPickerOpen(false);
                const opening = !isModelPickerOpen;
                setIsModelPickerOpen(opening);
                if (opening) {
                  void refreshAvailableModels(false);
                  if (activeSshHost) {
                    void detectRemoteCLIsForHost(activeSshHost);
                  } else {
                    void detectLocalCLIs();
                  }
                }
              }}
              title="Select sub-model"
              aria-label="Select model"
              className={`h-6 max-w-[208px] px-2 rounded-full border text-[11px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
                isModelPickerOpen
                  ? 'bg-sage-surface border-muted text-ink'
                  : 'bg-surface border-sage-hairline text-ink-secondary hover:text-ink hover:bg-sage-surface hover:border-muted'
              }`}
            >
              <ModelBrandIcon
                provider={effectiveProvider}
                modelId={activeRawModelId}
                className="w-3.5 h-3.5 shrink-0"
              />
              <span className="truncate">{activeModelDisplay}</span>
              <ChevronDown
                className={`w-3 h-3 text-muted shrink-0 transition-transform ${
                  isModelPickerOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {isModelPickerOpen && (
              <div className="absolute bottom-full left-0 mb-2 w-64 rounded-menu bg-surface border border-sage-hairline shadow-lg py-1 z-40 select-none">
                <div className="px-3 py-1.5 flex items-center justify-between border-b border-sage-hairline-light">
                  <span className="text-[11px] font-semibold text-muted uppercase tracking-wider truncate">
                    {activeAgentLabel} · Models
                  </span>
                  {effectiveProvider !== 'demo' && (
                    <button
                      type="button"
                      disabled={isAnyModelLoading}
                      onClick={() => {
                        void refreshAvailableModels(true);
                        if (activeSshHost) {
                          void detectRemoteCLIsForHost(activeSshHost);
                        } else {
                          void detectLocalCLIs();
                        }
                      }}
                      title="Refresh models"
                      aria-label="Refresh models"
                      className="p-1 rounded text-muted hover:text-ink hover:bg-sage-surface disabled:opacity-50 transition-colors shrink-0"
                    >
                      <RefreshCw
                        className={`w-3 h-3 ${isAnyModelLoading ? 'animate-spin' : ''}`}
                      />
                    </button>
                  )}
                </div>

                <div className="max-h-60 overflow-y-auto py-1">
                  {singleAgentModels.length > 0 ? (
                    singleAgentModels.map((modelId) => {
                      const isSelected = activeRawModelId === modelId;
                      return (
                        <button
                          key={modelId}
                          type="button"
                          onClick={() => handleSelectModel(modelId)}
                          className={`w-full px-3 py-1.5 text-left text-xs flex items-center justify-between gap-2 transition-colors ${
                            isSelected
                              ? 'bg-sage-surface text-ink font-medium'
                              : 'text-ink-secondary hover:bg-sage-subtle hover:text-ink'
                          }`}
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <ModelBrandIcon
                              provider={effectiveProvider}
                              modelId={modelId}
                              className="w-3.5 h-3.5 shrink-0"
                            />
                            <span className="truncate font-mono text-[11.5px]">{modelId}</span>
                          </span>
                          {isSelected && <Check className="w-3.5 h-3.5 text-ink shrink-0" />}
                        </button>
                      );
                    })
                  ) : (
                    <div className="px-3 py-2 text-[11px] text-muted leading-relaxed">
                      No models available for this provider
                    </div>
                  )}
                </div>

                <div className="pt-1 border-t border-sage-hairline-light">
                  {isCLIProvider(effectiveProvider) ? (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setIsModelPickerOpen(false);
                          openResumeModal(effectiveThreadId);
                        }}
                        className="w-full px-3 py-1.5 text-left text-xs text-ink-secondary hover:text-ink hover:bg-sage-surface flex items-center justify-between gap-2 transition-colors"
                      >
                        <span className="flex items-center gap-2">
                          <History className="w-3.5 h-3.5 text-ink-secondary shrink-0" />
                          <span>Resume session</span>
                        </span>
                        <span className="font-mono text-[10px] text-muted">/resume</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setIsModelPickerOpen(false);
                          openCLILoginModal(effectiveProvider, activeSshHost);
                        }}
                        className="w-full px-3 py-1.5 text-left text-xs text-ink-secondary hover:text-ink hover:bg-sage-surface flex items-center gap-2 transition-colors"
                      >
                        <LogIn className="w-3.5 h-3.5 text-ink-secondary shrink-0" />
                        <span>{needsCliLogin ? 'Sign in to agent' : 'Agent account & sign-in'}</span>
                      </button>
                    </>
                  ) : effectiveProvider !== 'demo' ? (
                    <button
                      type="button"
                      onClick={() => {
                        setIsModelPickerOpen(false);
                        setSettingsOpen(true);
                      }}
                      className="w-full px-3 py-1.5 text-left text-xs text-ink-secondary hover:text-ink hover:bg-sage-surface flex items-center gap-2 transition-colors"
                    >
                      <KeyRound className="w-3.5 h-3.5 text-ink-secondary shrink-0" />
                      <span>Manage API keys</span>
                    </button>
                  ) : null}

                  <button
                    type="button"
                    onClick={() => {
                      setIsModelPickerOpen(false);
                      openNewChatModal(activeSshHost);
                    }}
                    className="w-full px-3 py-1.5 text-left text-xs font-medium text-ink hover:bg-sage-surface flex items-center gap-2 transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5 text-ink-secondary shrink-0" />
                    <span>New chat with another agent</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* CLI Sign-In Alert Pill when active agent is not authenticated */}
          {needsCliLogin && isCLIProvider(effectiveProvider) && (
            <button
              type="button"
              onClick={() => openCLILoginModal(effectiveProvider, activeSshHost)}
              className="h-6 px-2.5 rounded-full border border-danger/35 bg-danger-surface text-[11px] font-medium text-danger hover:opacity-90 flex items-center gap-1 transition-opacity cursor-pointer"
            >
              <LogIn className="w-3 h-3 shrink-0" />
              <span>Sign in</span>
            </button>
          )}

          {/* Reasoning Effort Selector */}
          {supportedEfforts.length > 0 && (
            <div ref={effortPickerRef} className="relative flex items-center">
              <button
                type="button"
                onClick={() => {
                  setIsMenuOpen(false);
                  setIsModelPickerOpen(false);
                  setIsBranchPickerOpen(false);
                  setIsEffortPickerOpen((v) => !v);
                }}
                title="Reasoning effort"
                aria-label="Select reasoning effort"
                className={`h-6 px-2 rounded-full border text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer ${
                  isEffortPickerOpen
                    ? 'bg-sage-surface border-muted text-ink'
                    : 'bg-surface border-sage-hairline text-ink-secondary hover:text-ink hover:bg-sage-surface hover:border-muted'
                }`}
              >
                <Gauge className="w-3 h-3 text-muted shrink-0" />
                <span>{formatEffortLabel(activeEffort)}</span>
                <ChevronDown
                  className={`w-3 h-3 text-muted shrink-0 transition-transform ${
                    isEffortPickerOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {isEffortPickerOpen && (
                <div className="absolute bottom-full left-0 mb-2 w-40 rounded-menu bg-surface border border-sage-hairline shadow-lg py-1 z-40 select-none">
                  <div className="px-3 py-1.5 border-b border-sage-hairline-light">
                    <span className="text-[10.5px] font-semibold text-muted uppercase tracking-wider">
                      Effort
                    </span>
                  </div>
                  <div className="py-1">
                    {['default', ...supportedEfforts].map((level) => {
                      const isSelected = activeEffort === level;
                      return (
                        <button
                          key={level}
                          type="button"
                          onClick={() => handleSelectEffort(level)}
                          className={`w-full px-3 py-1.5 text-left text-xs flex items-center justify-between gap-2 transition-colors ${
                            isSelected
                              ? 'bg-sage-surface text-ink font-medium'
                              : 'text-ink-secondary hover:bg-sage-subtle hover:text-ink'
                          }`}
                        >
                          <span>{formatEffortLabel(level)}</span>
                          {isSelected && <Check className="w-3.5 h-3.5 text-ink shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {isStreaming ? (
          <button
            type="button"
            aria-label="Stop generation"
            title="Stop generation"
            onClick={onStopStreaming}
            className="w-[26px] h-[26px] rounded-full bg-danger-surface hover:opacity-90 border border-danger/30 text-danger flex items-center justify-center shrink-0 transition-colors"
          >
            <Square className="w-2.5 h-2.5 fill-current" />
          </button>
        ) : (
          <button
            type="submit"
            aria-label="Send"
            title="Send (Enter)"
            disabled={!canSend}
            className="btn-gazi-send w-[26px] h-[26px] rounded-full flex items-center justify-center shrink-0"
          >
            <ArrowRight className="w-3.5 h-3.5 stroke-[2.25]" />
          </button>
        )}
      </div>
    </form>
  );
};
