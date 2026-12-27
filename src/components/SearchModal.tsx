import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CornerDownLeft, MessageSquare, Search, X } from 'lucide-react';
import { db } from '../db';
import { useAppStore } from '../store/useAppStore';
import type { ThreadNode, Turn, Workspace } from '../types';
import { isIMEComposing } from '../utils/ime';

const LANE_COLORS = ['#38b865', '#4f9cf9', '#9b7bf7', '#f09a3e', '#ec6fa8', '#2bb8a8'];

interface SearchResultItem {
  key: string;
  workspaceId: string;
  workspaceTitle: string;
  threadId: string;
  branchLabel: string;
  branchColor: string;
  turnId: string | null;
  primaryText: string;
  secondarySnippet: string | null;
  updatedAt: number;
}

function extractMatchSnippet(text: string, query: string, maxLen = 96): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (!query) return clean.slice(0, maxLen).trimEnd();

  const lower = clean.toLowerCase();
  const idx = lower.indexOf(query.toLowerCase());
  if (idx === -1) {
    return clean.slice(0, maxLen).trimEnd();
  }

  const start = Math.max(0, idx - 28);
  const end = Math.min(clean.length, idx + query.length + 56);
  return clean.slice(start, end).trim();
}

export const SearchModal: React.FC = () => {
  const isSearchOpen = useAppStore((s) => s.isSearchOpen);
  const setSearchOpen = useAppStore((s) => s.setSearchOpen);
  const navigateToTarget = useAppStore((s) => s.navigateToTarget);

  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [dataset, setDataset] = useState<{
    workspaces: Workspace[];
    threads: ThreadNode[];
    turns: Turn[];
  }>({ workspaces: [], threads: [], turns: [] });

  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isSearchOpen) return;
    setQuery('');
    setSelectedIndex(0);

    let cancelled = false;
    void Promise.all([
      db.workspaces.orderBy('updatedAt').reverse().toArray(),
      db.threads.toArray(),
      db.turns.toArray(),
    ]).then(([workspaces, threads, turns]) => {
      if (!cancelled) {
        setDataset({ workspaces, threads, turns });
      }
    });

    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 15);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isSearchOpen]);

  const results = useMemo<SearchResultItem[]>(() => {
    const q = query.trim().toLowerCase();
    const wsMap = new Map(dataset.workspaces.map((w) => [w.id, w]));

    // 워크스페이스별 스레드 정렬로 main / branch-1, branch-2 번호와 레인 색상 계산
    const threadsByWs = new Map<string, ThreadNode[]>();
    for (const t of dataset.threads) {
      const list = threadsByWs.get(t.workspaceId) ?? [];
      list.push(t);
      threadsByWs.set(t.workspaceId, list);
    }

    const threadMeta = new Map<string, { label: string; color: string; title: string }>();
    for (const [, list] of threadsByWs) {
      list.sort((a, b) => a.createdAt - b.createdAt);
      let childSeq = 0;
      for (const t of list) {
        if (t.parentThreadId === null) {
          threadMeta.set(t.id, { label: 'main', color: LANE_COLORS[0], title: t.title });
        } else {
          childSeq += 1;
          threadMeta.set(t.id, {
            label: `branch-${childSeq}`,
            color: LANE_COLORS[childSeq % LANE_COLORS.length],
            title: t.title,
          });
        }
      }
    }

    const items: SearchResultItem[] = [];

    if (!q) {
      // 검색어 입력 전: 최근 질문(턴) 및 빈 세션 목록 표시
      const sortedTurns = [...dataset.turns].sort((a, b) => b.createdAt - a.createdAt);
      const seenWorkspacesWithTurns = new Set<string>();

      for (const turn of sortedTurns.slice(0, 24)) {
        const ws = wsMap.get(turn.workspaceId);
        const meta = threadMeta.get(turn.threadId);
        if (!ws || !meta) continue;
        seenWorkspacesWithTurns.add(ws.id);
        items.push({
          key: `turn:${turn.id}`,
          workspaceId: ws.id,
          workspaceTitle: ws.title,
          threadId: turn.threadId,
          branchLabel: meta.label,
          branchColor: meta.color,
          turnId: turn.id,
          primaryText: turn.userPrompt,
          secondarySnippet: extractMatchSnippet(turn.assistantResponse, '', 84) || null,
          updatedAt: turn.createdAt,
        });
      }

      for (const ws of dataset.workspaces) {
        if (seenWorkspacesWithTurns.has(ws.id)) continue;
        const wsThreads = threadsByWs.get(ws.id) ?? [];
        const root = wsThreads.find((t) => t.parentThreadId === null) ?? wsThreads[0];
        if (!root) continue;
        items.push({
          key: `ws:${ws.id}`,
          workspaceId: ws.id,
          workspaceTitle: ws.title,
          threadId: root.id,
          branchLabel: 'main',
          branchColor: LANE_COLORS[0],
          turnId: null,
          primaryText: ws.title,
          secondarySnippet: 'Empty session',
          updatedAt: ws.updatedAt,
        });
      }

      return items.slice(0, 25);
    }

    // 검색어가 있을 때: 질문/답변 매칭 + 세션/브랜치 제목 매칭
    const matchedTurnThreadIds = new Set<string>();
    const sortedTurns = [...dataset.turns].sort((a, b) => b.createdAt - a.createdAt);

    for (const turn of sortedTurns) {
      const ws = wsMap.get(turn.workspaceId);
      const meta = threadMeta.get(turn.threadId);
      if (!ws || !meta) continue;

      const inPrompt = turn.userPrompt.toLowerCase().includes(q);
      const inResponse = turn.assistantResponse.toLowerCase().includes(q);
      const inMeta =
        ws.title.toLowerCase().includes(q) ||
        meta.label.toLowerCase().includes(q) ||
        meta.title.toLowerCase().includes(q);

      if (inPrompt || inResponse || inMeta) {
        matchedTurnThreadIds.add(turn.threadId);
        items.push({
          key: `turn:${turn.id}`,
          workspaceId: ws.id,
          workspaceTitle: ws.title,
          threadId: turn.threadId,
          branchLabel: meta.label,
          branchColor: meta.color,
          turnId: turn.id,
          primaryText: turn.userPrompt,
          secondarySnippet: inResponse
            ? extractMatchSnippet(turn.assistantResponse, query.trim(), 92)
            : extractMatchSnippet(turn.assistantResponse, '', 76) || null,
          updatedAt: turn.createdAt,
        });
      }
    }

    // 질문이 없거나 턴에 걸리지 않은 세션/브랜치 제목 매칭 추가
    for (const t of dataset.threads) {
      if (matchedTurnThreadIds.has(t.id)) continue;
      const ws = wsMap.get(t.workspaceId);
      const meta = threadMeta.get(t.id);
      if (!ws || !meta) continue;

      if (
        ws.title.toLowerCase().includes(q) ||
        t.title.toLowerCase().includes(q) ||
        meta.label.toLowerCase().includes(q)
      ) {
        items.push({
          key: `thread:${t.id}`,
          workspaceId: ws.id,
          workspaceTitle: ws.title,
          threadId: t.id,
          branchLabel: meta.label,
          branchColor: meta.color,
          turnId: null,
          primaryText: t.title,
          secondarySnippet: ws.title,
          updatedAt: t.updatedAt,
        });
      }
    }

    return items.slice(0, 40);
  }, [dataset, query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    const activeEl = listRef.current?.querySelector(`[data-search-idx="${selectedIndex}"]`);
    if (activeEl) {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [selectedIndex]);

  if (!isSearchOpen) return null;

  const handleSelect = (item: SearchResultItem) => {
    setSearchOpen(false);
    void navigateToTarget({
      workspaceId: item.workspaceId,
      threadId: item.threadId,
      turnId: item.turnId,
      viewMode: item.turnId ? 'focus' : 'canvas',
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/25 backdrop-blur-[1px] flex items-start justify-center pt-[13vh] px-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setSearchOpen(false);
      }}
    >
      <div className="w-full max-w-xl bg-surface border border-sage-hairline rounded-xl shadow-2xl overflow-hidden flex flex-col">
        {/* Search Input Header */}
        <div className="flex items-center gap-2.5 px-3.5 py-2.5 border-b border-sage-hairline">
          <Search className="w-4 h-4 text-muted shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (isIMEComposing(e)) return;
              if (e.key === 'Escape') {
                e.preventDefault();
                setSearchOpen(false);
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedIndex((prev) => (results.length === 0 ? 0 : (prev + 1) % results.length));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIndex((prev) =>
                  results.length === 0 ? 0 : (prev - 1 + results.length) % results.length
                );
              } else if (e.key === 'Enter' && results[selectedIndex]) {
                e.preventDefault();
                handleSelect(results[selectedIndex]);
              }
            }}
            placeholder="Search messages, sessions, or branches"
            className="flex-1 bg-transparent text-sm text-ink placeholder:text-muted-light focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              aria-label="Clear search"
              className="p-1 rounded-md text-muted hover:text-ink hover:bg-sage-surface transition-colors"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <kbd className="px-1.5 py-0.5 text-[10px] font-mono text-muted bg-sage-surface border border-sage-hairline rounded">
            ESC
          </kbd>
        </div>

        {/* Results List */}
        <div ref={listRef} className="max-h-[360px] overflow-y-auto py-1.5">
          {results.length === 0 ? (
            <div className="py-10 text-center text-xs text-muted">
              No matching messages or branches
            </div>
          ) : (
            results.map((item, idx) => {
              const isSelected = idx === selectedIndex;
              return (
                <button
                  key={item.key}
                  type="button"
                  data-search-idx={idx}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={() => handleSelect(item)}
                  className={`w-full text-left px-3.5 py-2.5 flex items-start justify-between gap-3 transition-colors ${
                    isSelected ? 'bg-sage-surface' : 'hover:bg-sage-subtle'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-[11px] text-muted mb-0.5">
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: item.branchColor }}
                      />
                      <span className="font-branch text-xs text-ink-secondary">{item.branchLabel}</span>
                      <span className="text-muted-light">·</span>
                      <span className="truncate">{item.workspaceTitle}</span>
                    </div>
                    <div className="text-xs font-medium text-ink truncate flex items-center gap-1.5">
                      <MessageSquare className="w-3 h-3 text-muted shrink-0" />
                      <span className="truncate">{item.primaryText}</span>
                    </div>
                    {item.secondarySnippet && (
                      <div className="text-[11px] text-muted truncate mt-0.5 pl-4">
                        {item.secondarySnippet}
                      </div>
                    )}
                  </div>

                  {isSelected && (
                    <CornerDownLeft className="w-3.5 h-3.5 text-muted shrink-0 mt-1" />
                  )}
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
