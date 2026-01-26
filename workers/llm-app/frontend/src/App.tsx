import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { useChat, type Message } from './hooks/useChat';
import { ChatMessage } from './components/ChatMessage';
import { ChatInput } from './components/ChatInput';
import { LoadingIndicator } from './components/LoadingIndicator';
import QUICK_ACTIONS from './quick-actions.json';
import { LoginModal } from './components/LoginModal';
import { SetupModal } from './components/SetupModal';
import { ModalManager, ModalProvider, useModal, useOpenModal } from './components/modals';
import { MODAL_REGISTRY } from './components/modals/registry';
import { LanguageSelector } from './components/LanguageSelector';
import { useI18n } from './hooks/useI18n';
import {
  createConversation,
  loadActiveConversationId,
  loadStoredConversations,
  saveActiveConversationId,
  saveStoredConversations,
  toRuntimeMessages,
  upsertConversation,
  getSummary,
} from './utils/conversationStore';
import { useMediaQuery } from './hooks/useMediaQuery';
import { AboutThisModalContent } from './components/AboutThisModalContent';

function AppContent({
  isDarkMode,
  setIsDarkMode,
}: {
  isDarkMode: boolean;
  setIsDarkMode: (v: boolean) => void;
}) {
  const { loading, setupComplete, authenticated, logout } = useAuth();
  const { openToolDebug } = useOpenModal();
  const { t } = useI18n();
  const toolsClickable = useMediaQuery('(min-width: 640px)');

  // Remove preload class AFTER React has fully painted (double-rAF ensures paint is complete).
  useLayoutEffect(() => {
    const id = requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        document.documentElement.classList.remove('preload');
        document.documentElement.classList.add('app-ready');
      });
    });
    return () => cancelAnimationFrame(id);
  }, []);

  const {
    messages,
    isLoading,
    sessionId,
    error,
    debugEvents,
    rawSseEvents,
    rawSseDropped,
    rawSseStored,
    getRawSseEventData,
    sendMessage,
    stopStreaming,
    clearDebugEvents,
    resetSession,
    hydrateConversation,
    loadTools,
  } = useChat({ apiBasePath: '/api', streaming: true, onError: (err) => console.error(err) });

  const formatMs = (ms: number) => {
    if (!Number.isFinite(ms) || ms < 0) return '';
    if (ms < 1000) return `${Math.round(ms)}ms`;
    return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  };

  const safeParseJson = (raw: string): any | null => {
    try { return JSON.parse(raw); } catch { return null; }
  };

  const traceExchanges = useMemo(() => {
    const byReq = new Map<string, { requestId: string; raw: typeof rawSseEvents; parsed: typeof debugEvents }>();

    for (const e of rawSseEvents) {
      if (!byReq.has(e.requestId)) byReq.set(e.requestId, { requestId: e.requestId, raw: [], parsed: [] });
      byReq.get(e.requestId)!.raw.push(e);
    }

    for (const e of debugEvents) {
      const rid = (e as any).requestId as string | undefined;
      if (!rid) continue;
      if (!byReq.has(rid)) byReq.set(rid, { requestId: rid, raw: [], parsed: [] });
      byReq.get(rid)!.parsed.push(e);
    }

    const ids = Array.from(byReq.keys()).sort((a, b) => new Date(a).getTime() - new Date(b).getTime());
    const exchanges = ids.map((requestId) => {
      const bucket = byReq.get(requestId)!;
      const raw = bucket.raw.slice().sort((a, b) => new Date(a.tsFirst).getTime() - new Date(b.tsFirst).getTime());
      const parsed = bucket.parsed.slice().sort((a, b) => new Date(a.ts).getTime() - new Date(b.ts).getTime());

      const startedAtMs = new Date(requestId).getTime();
      const firstRawMs = raw.length ? new Date(raw[0].tsFirst).getTime() : startedAtMs;
      const lastRawMs = raw.length ? new Date(raw[raw.length - 1].tsLast).getTime() : firstRawMs;
      const durationMs = Math.max(0, lastRawMs - startedAtMs);

      let rawChunkCount = 0;
      let textChunkCount = 0;
      let storedRawCount = 0;
      for (const e of raw) {
        rawChunkCount += e.count || 1;
        if (e.eventType === 'text') textChunkCount += e.count || 1;
        if (e.storedKey) storedRawCount += 1;
      }

      // Tool map (raw timestamps for spans, parsed for timing metadata).
      type ToolSummary = {
        id: string;
        name?: string;
        status?: string;
        startMs?: number;
        endMs?: number;
        toolMs?: number;
        dbQueryMs?: number;
        dbQueries?: number;
      };
      const toolsById = new Map<string, ToolSummary>();

      const touchToolSpan = (toolId: string, tsFirst: string, tsLast: string) => {
        const start = new Date(tsFirst).getTime();
        const end = new Date(tsLast).getTime();
        const cur = toolsById.get(toolId) || ({ id: toolId } as ToolSummary);
        cur.startMs = cur.startMs === undefined ? start : Math.min(cur.startMs, start);
        cur.endMs = cur.endMs === undefined ? end : Math.max(cur.endMs, end);
        toolsById.set(toolId, cur);
      };

      for (const e of raw) {
        if (!e.eventType.startsWith('tool_')) continue;
        const obj = safeParseJson(e.dataRaw);
        if (!obj) continue;
        const toolId = obj?.id || obj?.invocation?.id;
        if (!toolId) continue;
        touchToolSpan(toolId, e.tsFirst, e.tsLast);
        const cur = toolsById.get(toolId) || ({ id: toolId } as ToolSummary);
        if (obj?.invocation?.name) cur.name = obj.invocation.name;
        if (obj?.status) cur.status = obj.status;
        toolsById.set(toolId, cur);
      }

      for (const ev of parsed) {
        if (ev.type === 'tool_start' && ev.data?.invocation?.id) {
          const id = ev.data.invocation.id;
          const cur = toolsById.get(id) || ({ id } as ToolSummary);
          cur.name = ev.data.invocation.name || cur.name;
          cur.status = ev.data.invocation.status || cur.status;
          toolsById.set(id, cur);
        } else if ((ev.type === 'tool_progress' || ev.type === 'tool_complete' || ev.type === 'tool_error') && ev.data?.id) {
          const id = ev.data.id;
          const cur = toolsById.get(id) || ({ id } as ToolSummary);
          if (ev.type === 'tool_progress') cur.status = ev.data.status || 'running';
          if (ev.type === 'tool_complete') cur.status = 'completed';
          if (ev.type === 'tool_error') cur.status = 'error';
          const res = ev.data?.result;
          const timing = res?._timing;
          if (timing?.tool_ms != null) cur.toolMs = Number(timing.tool_ms);
          const db = timing?.db;
          if (db?.query_ms != null) cur.dbQueryMs = Number(db.query_ms);
          if (db?.queries != null) cur.dbQueries = Number(db.queries);
          toolsById.set(id, cur);
        }
      }

      const tools = Array.from(toolsById.values())
        .sort((a, b) => (a.startMs ?? Infinity) - (b.startMs ?? Infinity));

      const meta = parsed.find((p) => p.type === 'metadata')?.data;
      const metaToolsEnabled = meta?.toolsEnabled;
      const metaMemoryEnabled = meta?.memoryEnabled;
      const parseErrorCount = parsed.filter((p) => p.type === 'parse_error').length;
      const orphanDataCount = parsed.filter((p) => p.type === 'orphan_data').length;

      const done = parsed.find((p) => p.type === 'done');
      const textPreview = done?.data?.textPreview ? String(done.data.textPreview) : '';
      const status = raw.some((r) => r.eventType === 'done') ? 'done' : (raw.some((r) => r.eventType === 'error') ? 'error' : 'running');

      const toolStarts = raw.filter((r) => r.eventType.startsWith('tool_')).map((r) => new Date(r.tsFirst).getTime());
      const toolEnds = raw.filter((r) => r.eventType.startsWith('tool_')).map((r) => new Date(r.tsLast).getTime());
      const toolStart = toolStarts.length ? Math.min(...toolStarts) : undefined;
      const toolEnd = toolEnds.length ? Math.max(...toolEnds) : undefined;

      const toolMsTotal = tools.reduce((sum, t) => sum + (Number.isFinite(t.toolMs) ? (t.toolMs as number) : 0), 0);
      const dbQueryMsTotal = tools.reduce((sum, t) => sum + (Number.isFinite(t.dbQueryMs) ? (t.dbQueryMs as number) : 0), 0);
      const dbQueriesTotal = tools.reduce((sum, t) => sum + (Number.isFinite(t.dbQueries) ? (t.dbQueries as number) : 0), 0);

      const tracePoints = parsed
        .filter((p) => p.type === 'trace' || p.type === 'ui_trace')
        .map((p) => ({
          type: p.type,
          ts: p.ts,
          phase: p.data?.phase,
          iteration: p.data?.iteration,
          note: p.data?.note,
          at: p.data?.at,
        }));

      return {
        requestId,
        startedAtMs,
        firstRawMs,
        lastRawMs,
        durationMs,
        raw,
        parsed,
        tools,
        textPreview,
        status,
        rawChunkCount,
        textChunkCount,
        toolStart,
        toolEnd,
        storedRawCount,
        metaToolsEnabled,
        metaMemoryEnabled,
        parseErrorCount,
        orphanDataCount,
        toolMsTotal,
        dbQueryMsTotal,
        dbQueriesTotal,
        tracePoints,
      };
    });

    return exchanges.reverse(); // newest first
  }, [debugEvents, rawSseEvents]);

  // Keep stable references so debug modals can "live update" without needing modal prop rewrites.
  const traceExchangesRef = useRef(traceExchanges);
  useEffect(() => {
    traceExchangesRef.current = traceExchanges;
  }, [traceExchanges]);

  const messagesRef = useRef(messages);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  const getToolInvocationsByToolId = (toolId: string): any[] => {
    const id = String(toolId || '');
    if (!id) return [];
    const ms = messagesRef.current || [];
    for (let i = ms.length - 1; i >= 0; i--) {
      const m: any = ms[i];
      const invs = (m?.toolInvocations || []) as any[];
      if (invs.some((t) => String(t?.id) === id)) return invs;
    }
    return [];
  };

  const getTraceByToolId = (toolId: string): any | null => {
    const id = String(toolId || '');
    if (!id) return null;
    const exs: any[] = traceExchangesRef.current as any;
    return exs.find((x) => x?.tools?.some((t: any) => String(t?.id) === id)) || null;
  };

  const previewText = (text: string, max = 110) => {
    const cleaned = String(text || '')
      .replace(/\[\[[^\]]+\]\]\s*/g, ' ')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/\|/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned) return '';
    if (cleaned.length <= max) return cleaned;
    return `${cleaned.slice(0, max - 1)}…`;
  };

  const traceTotals = useMemo(() => {
    let chunks = 0;
    let tools = 0;
    for (const ex of traceExchanges) {
      chunks += ex.rawChunkCount || 0;
      tools += ex.tools.length || 0;
    }
    return { exchanges: traceExchanges.length, chunks, tools };
  }, [traceExchanges]);

  const formatHhmmss = (ms: number) => {
    try {
      return new Date(ms).toLocaleTimeString([], { hour12: false });
    } catch {
      return '';
    }
  };

  const copyTraceBundle = async (requestId?: string) => {
    const lines: string[] = [];
    lines.push('UI Debug Feed');
    lines.push(`capturedAt=${new Date().toISOString()}`);
    lines.push(`sessionId=${sessionId || ''}`);
    lines.push(`isLoading=${String(isLoading)}`);
    lines.push(`rawSseEvents=${rawSseEvents.length} dropped=${rawSseDropped}`);
    lines.push(`rawSseStored=${rawSseStored}`);
    lines.push(`parsedEvents=${debugEvents.length}`);
    if (requestId) lines.push(`requestId=${requestId}`);
    lines.push('');

    const rawToCopy = requestId ? rawSseEvents.filter((e) => e.requestId === requestId) : rawSseEvents;
    const parsedToCopy = requestId ? debugEvents.filter((e) => (e as any).requestId === requestId) : debugEvents;

    lines.push('=== RAW SSE (event/data before JSON.parse) ===');
    for (const e of rawToCopy) {
      const span = e.tsFirst === e.tsLast ? e.tsFirst : `${e.tsFirst}→${e.tsLast}`;
      lines.push(`[${span}] req=${e.requestId} event=${e.eventType} count=${e.count}${e.storedKey ? ' (stored)' : ''}`);
      const raw = await getRawSseEventData(e);
      lines.push(`data=${raw}`);
      lines.push('');
    }

    lines.push('=== PARSED EVENTS (summaries) ===');
    for (const e of parsedToCopy) {
      lines.push(`[${e.ts}] ${e.summary}`);
      if ((e as any).requestId) lines.push(`requestId=${(e as any).requestId}`);
      if (e.data !== undefined) {
        try {
          lines.push(JSON.stringify(e.data, null, 2));
        } catch {
          lines.push(String(e.data));
        }
      }
      lines.push('');
    }

    const text = lines.join('\n');
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const el = document.createElement('textarea');
      el.value = text;
      el.style.position = 'fixed';
      el.style.left = '-9999px';
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      document.body.removeChild(el);
    }
  };

  // Load tools after auth
  useEffect(() => {
    if (!authenticated) return;
    loadTools();
  }, [authenticated, loadTools]);

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [debugSidebarOpen, setDebugSidebarOpen] = useState(false);

  const [conversations, setConversations] = useState<ReturnType<typeof loadStoredConversations>>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const persistTimerRef = useRef<number | null>(null);
  const didHydrateInitialConversationRef = useRef(false);

  useEffect(() => {
    const stored = loadStoredConversations();
    setConversations(stored);
    const storedActiveId = loadActiveConversationId();
    const stillExists = storedActiveId && stored.some((c) => c.id === storedActiveId);

    // IMPORTANT: On first load we may have a selected conversation in the sidebar,
    // but `useChat` state is still a "draft" (often restored from localStorage).
    // If we don't hydrate immediately, the UI shows the welcome CTA; clicking it would
    // send into whatever draft/previous sessionId is loaded, effectively "continuing"
    // the prior conversation.
    const initialId =
      stillExists ? storedActiveId : (stored.length > 0 ? stored[0].id : null);
    if (initialId) {
      setActiveConversationId(initialId);
      const c = stored.find((x) => x.id === initialId);
      if (c && !didHydrateInitialConversationRef.current) {
        didHydrateInitialConversationRef.current = true;
        hydrateConversation({
          sessionId: c.sessionId ?? null,
          guid: null,
          messages: toRuntimeMessages(c.messages || []),
          debug: { caller: 'App:init_hydrate' },
        });
      }
    }
  }, []);

  useEffect(() => {
    saveActiveConversationId(activeConversationId);
  }, [activeConversationId]);

  // Debounced persistence of active conversation
  useEffect(() => {
    if (!activeConversationId) return;
    if (persistTimerRef.current) window.clearTimeout(persistTimerRef.current);
    persistTimerRef.current = window.setTimeout(() => {
      setConversations((prev) => {
        const next = upsertConversation(prev, activeConversationId, {
          sessionId,
          guid: null,
          messages,
          updatedAt: new Date().toISOString(),
        });
        saveStoredConversations(next);
        return next;
      });
    }, 650);
    return () => {
      if (persistTimerRef.current) window.clearTimeout(persistTimerRef.current);
    };
  }, [activeConversationId, messages, sessionId]);

  // Promote a draft session into history after first assistant output arrives
  useEffect(() => {
    if (activeConversationId) return;
    if (isLoading) return;
    const hasAssistantOutput = messages.some((m) => m.role === 'assistant' && (m.content || '').trim().length > 0);
    if (!hasAssistantOutput) return;
    const created = createConversation();
    setConversations((prev) => {
      const next = upsertConversation(prev, created.id, {
        sessionId,
        guid: null,
        messages,
        updatedAt: new Date().toISOString(),
      });
      saveStoredConversations(next);
      return next;
    });
    setActiveConversationId(created.id);
  }, [activeConversationId, isLoading, messages, sessionId]);

  const sortedConversations = conversations
    .slice()
    .sort((a, b) => new Date(b.updatedAt || b.createdAt).getTime() - new Date(a.updatedAt || a.createdAt).getTime());
  const sessionSummaries = sortedConversations.map((c) => getSummary(c)).slice(0, 30);

  const handleSelectConversation = (id: string) => {
    setActiveConversationId(id);
    const c = conversations.find((x) => x.id === id);
    if (!c) return;
    hydrateConversation({
      sessionId: c.sessionId ?? null,
      guid: null,
      messages: toRuntimeMessages(c.messages || []),
    });
  };

  const handleNewConversation = () => {
    setActiveConversationId(null);
    resetSession();
  };

  const handleDeleteConversation = (id: string) => {
    const wasActive = activeConversationId === id;
    setConversations((prev) => {
      const next = prev.filter((c) => c.id !== id);
      saveStoredConversations(next);
      return next;
    });
    if (wasActive) {
      setActiveConversationId(null);
      resetSession();
    }
  };

  const bgGradient = isDarkMode
    ? 'bg-gradient-to-br from-slate-900 via-slate-800 to-indigo-950'
    : 'bg-gradient-to-br from-primary-600 via-primary-700 to-indigo-800';

  const authedAndReady = !loading && setupComplete && authenticated;

  const welcomeQuickActions = useMemo(() => {
    const defs = ((QUICK_ACTIONS as any).welcomeQuickActions || []) as Array<any>;
    return defs.map((a) => {
      const id = String(a?.id || '');
      const labelKey = String(a?.labelKey || '');
      const promptKey = String(a?.promptKey || '');
      return {
        id,
        label: labelKey ? t(labelKey) : (a?.label || id),
        prompt: promptKey ? t(promptKey) : (a?.prompt || id),
        hiddenInstructions: a?.hiddenInstructions,
      };
    });
  }, [t]);

  const displayedMessages: Message[] = useMemo(() => {
    if (messages.length > 0) return messages;
    return [
      {
        id: 'welcome',
        role: 'system',
        content: t('ui.welcome_message'),
        quickActions: welcomeQuickActions,
        timestamp: new Date(),
      },
    ];
  }, [messages, welcomeQuickActions, t]);

  const { openCustom } = useOpenModal();

  return (
    <>
      <SetupModal isOpen={!loading && !setupComplete} isDarkMode={isDarkMode} />
      <LoginModal isOpen={!loading && setupComplete && !authenticated} isDarkMode={isDarkMode} />

      <div className={`w-full min-h-[100dvh] h-[100dvh] font-sans overflow-x-hidden ${isDarkMode ? 'bg-[#111111]' : 'bg-[#E0E5EC]'}`}>
        {/* Fullscreen Container */}
        <div className={`flex w-full h-full overflow-hidden relative ${isDarkMode ? 'bg-slate-900' : 'bg-white'}`}>
          {/* Left Sidebar */}
          <div className={`hidden md:flex ${sidebarCollapsed ? 'w-[72px]' : 'w-[380px]'} flex-shrink-0 flex-col h-full border-r relative z-10 transition-all duration-300 overflow-hidden ${isDarkMode ? 'bg-slate-900 border-slate-800' : 'bg-white border-gray-100'}`}>
            {sidebarCollapsed ? (
              <div className="px-3 pt-5 pb-4 flex flex-col items-center gap-3 h-full">
                <button
                  type="button"
                  disabled={!authedAndReady}
                  onClick={() => authedAndReady && setSidebarCollapsed(false)}
                  className={[
                    'p-3 rounded-xl flex items-center justify-center transition-all',
                    authedAndReady
                      ? (isDarkMode ? 'bg-slate-800 text-slate-200 hover:bg-slate-700 hover:scale-105' : 'bg-slate-50 text-slate-700 hover:bg-slate-100 hover:scale-105')
                      : (isDarkMode ? 'bg-slate-800 text-slate-200 opacity-25 cursor-not-allowed' : 'bg-slate-50 text-slate-700 opacity-25 cursor-not-allowed'),
                  ].join(' ')}
                  title={t('ui.sidebar_expand_panel')}
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="14 6 20 12 14 18"></polyline>
                    <line x1="20" y1="12" x2="4" y2="12"></line>
                  </svg>
                </button>

                <div className={`w-10 h-px ${isDarkMode ? 'bg-slate-800' : 'bg-gray-200'}`} aria-hidden="true" />

                {/* Chat (selected) */}
                <button
                  type="button"
                  disabled={!authedAndReady}
                  onClick={() => {
                    if (!authedAndReady) return;
                    setSidebarCollapsed(false);
                  }}
                  className={[
                    'p-3 rounded-xl flex items-center justify-center transition-all hover:scale-105',
                    authedAndReady
                      ? (isDarkMode ? 'bg-slate-800 text-white shadow-lg shadow-slate-950/40' : 'bg-slate-900 text-white shadow-lg shadow-slate-200')
                      : (isDarkMode ? 'bg-slate-800 text-white opacity-25 cursor-not-allowed' : 'bg-slate-900 text-white opacity-25 cursor-not-allowed'),
                  ].join(' ')}
                  title={t('ui.sidebar_chat')}
                  aria-label={t('ui.sidebar_chat')}
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M21 15a4 4 0 0 1-4 4H7l-4 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4z"></path>
                  </svg>
                </button>

                {/* New (+) */}
                <button
                  type="button"
                  disabled={!authedAndReady}
                  onClick={() => {
                    if (!authedAndReady) return;
                    handleNewConversation();
                  }}
                  className={[
                    'p-3 rounded-xl flex items-center justify-center transition-all hover:scale-105',
                    authedAndReady
                      ? (isDarkMode ? 'bg-slate-800 text-slate-200 hover:bg-slate-700' : 'bg-slate-50 text-slate-700 hover:bg-slate-100')
                      : (isDarkMode ? 'bg-slate-800 text-slate-200 opacity-25 cursor-not-allowed' : 'bg-slate-50 text-slate-700 opacity-25 cursor-not-allowed'),
                  ].join(' ')}
                  title={t('ui.new_chat')}
                  aria-label={t('ui.new_chat')}
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 5v14"></path>
                    <path d="M5 12h14"></path>
                  </svg>
                </button>

                <div className="flex-1" />

                <div className={`w-10 h-px ${isDarkMode ? 'bg-slate-800' : 'bg-gray-200'}`} aria-hidden="true" />
                <button
                  type="button"
                  disabled={!authedAndReady}
                  onClick={() => {
                    if (!authedAndReady) return;
                    logout();
                    resetSession();
                  }}
                  className={[
                    'p-3 rounded-xl flex items-center justify-center transition-all hover:scale-105',
                    authedAndReady
                      ? (isDarkMode ? 'bg-rose-900/15 text-rose-200 hover:bg-rose-900/25' : 'bg-rose-50 text-rose-700 hover:bg-rose-100')
                      : (isDarkMode ? 'bg-rose-900/15 text-rose-200 opacity-25 cursor-not-allowed' : 'bg-rose-50 text-rose-700 opacity-25 cursor-not-allowed'),
                  ].join(' ')}
                  title={t('auth.logout')}
                  aria-label={t('auth.logout')}
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path>
                    <polyline points="16 17 21 12 16 7"></polyline>
                    <line x1="21" y1="12" x2="9" y2="12"></line>
                  </svg>
                </button>
              </div>
            ) : (
              <>
                <div className="px-6 pt-7 pb-4">
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      <h2 className={`${isDarkMode ? 'text-slate-400' : 'text-gray-500'} text-xs font-semibold uppercase tracking-widest mb-1`}>
                        {debugSidebarOpen ? t('ui.debug') : t('ui.sandbox_title')}
                      </h2>
                      <h1 className={`text-2xl font-bold ${isDarkMode ? 'text-white' : 'text-gray-900'} tracking-tight truncate`}>
                        {debugSidebarOpen ? t('ui.sse_feed') : t('ui.sidebar_title')}
                      </h1>
                    </div>

                    <div className="flex items-center gap-2 flex-shrink-0">
                      <button
                        type="button"
                        onClick={() => { setSidebarCollapsed(true); }}
                        className={`w-10 h-10 rounded-full flex items-center justify-center transition-colors ${isDarkMode ? 'bg-slate-800 text-slate-200 hover:bg-slate-700' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'}`}
                        title={t('ui.sidebar_minimize_panel')}
                      >
                        <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <rect x="4" y="4" width="16" height="16" rx="2" ry="2"></rect>
                          <line x1="9" y1="4" x2="9" y2="20"></line>
                          <polyline points="5 12 7 10 5 8"></polyline>
                        </svg>
                      </button>
                    </div>
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto px-6 pb-6">
                  {debugSidebarOpen ? (
                    <div className="pt-3">
                      <div className="flex items-center justify-end gap-2 mb-3">
                        <button
                          type="button"
                          onClick={() => { clearDebugEvents({ removePersisted: true }); }}
                          className={`h-[34px] px-3 rounded-xl text-xs font-semibold border ${
                            isDarkMode ? 'bg-rose-900/15 border-rose-900/30 text-rose-200 hover:bg-rose-900/25' : 'bg-rose-50 border-rose-200 text-rose-700 hover:bg-rose-100'
                          }`}
                          title={t('ui.debug_clear_title')}
                        >
                          {t('ui.debug_clear')}
                        </button>
                        <button
                          type="button"
                          onClick={() => { void copyTraceBundle(); }}
                          className={`h-[34px] px-3 rounded-xl text-xs font-semibold border ${isDarkMode ? 'bg-slate-800 border-slate-700 text-slate-200 hover:bg-slate-700' : 'bg-gray-50 border-gray-200 text-gray-700 hover:bg-gray-100'}`}
                          title={t('ui.debug_copy_trace')}
                        >
                          {t('ui.copy')}
                        </button>
                      </div>

                      <div>
                        <div className={`px-2 pb-2 mb-2 border-b ${isDarkMode ? 'border-slate-800' : 'border-gray-200'}`}>
                          <div className="flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div className={`text-xs mt-1 ${isDarkMode ? 'text-slate-200/70' : 'text-gray-600'}`}>
                                {t('ui.trace_exchanges')} <span className={`font-semibold ${isDarkMode ? 'text-slate-100' : 'text-gray-800'}`}>{traceTotals.exchanges}</span> · {t('ui.trace_chunks')} <span className={`font-semibold ${isDarkMode ? 'text-slate-100' : 'text-gray-800'}`}>{traceTotals.chunks}</span> · {t('ui.trace_tools')} <span className={`font-semibold ${isDarkMode ? 'text-slate-100' : 'text-gray-800'}`}>{traceTotals.tools}</span>
                                {rawSseDropped ? (
                                  <> · {t('ui.trace_dropped')} <span className={`font-semibold ${isDarkMode ? 'text-slate-100' : 'text-gray-800'}`}>{rawSseDropped}</span></>
                                ) : null}
                              </div>
                            </div>
                            <div className="flex items-center gap-2 flex-shrink-0">
                              <div className={`w-2 h-2 rounded-full ${isLoading ? 'bg-indigo-400 animate-pulse' : (isDarkMode ? 'bg-indigo-400/70' : 'bg-indigo-500/80')}`} />
                              <div className={`text-[10px] font-mono tracking-widest ${isDarkMode ? 'text-indigo-200/70' : 'text-indigo-700/70'}`}>
                                {isLoading ? t('ui.debug_status_live') : t('ui.debug_status_ready')}
                              </div>
                            </div>
                          </div>
                        </div>

                        <div className="max-h-[65vh] overflow-y-auto overscroll-contain modal-scroll">
                          {traceExchanges.length === 0 ? (
                            <div className={`px-2 py-3 text-xs ${isDarkMode ? 'text-slate-300/70' : 'text-gray-500'}`}>
                              {t('ui.debug_waiting_next_exchange')}
                            </div>
                          ) : (
                            <div className={`divide-y ${isDarkMode ? 'divide-slate-800' : 'divide-gray-200'}`}>
                              {traceExchanges.map((ex) => {
                                const answer = ex.textPreview || '';
                                const snippet = previewText(answer);
                                const topTools = ex.tools
                                  .map((t) => String(t.name || t.id))
                                  .filter(Boolean)
                                  .slice(0, 3)
                                  .join(', ');
                                return (
                                  <button
                                    key={ex.requestId}
                                    type="button"
                                    onClick={() => { void copyTraceBundle(ex.requestId); }}
                                    className={`w-full text-left px-2 py-2 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/40 rounded-xl ${
                                      isDarkMode ? 'hover:bg-slate-800/35' : 'hover:bg-gray-50'
                                    }`}
                                    title={t('ui.debug_copy_trace_bundle_title')}
                                  >
                                    <div className="flex items-center justify-between gap-3">
                                      <div className="min-w-0 flex items-center gap-3">
                                        <div className="flex items-baseline gap-2">
                                          <div className={`text-[10px] font-mono tracking-widest ${isDarkMode ? 'text-slate-200/60' : 'text-gray-700/70'}`}>
                                            {formatHhmmss(ex.startedAtMs)}
                                          </div>
                                          <div className={`text-[10px] ${isDarkMode ? 'text-slate-200/40' : 'text-gray-500'}`}>
                                            Δ{formatMs(ex.durationMs)}
                                          </div>
                                        </div>
                                        <div className={`h-4 w-px ${isDarkMode ? 'bg-slate-800' : 'bg-gray-200'}`} aria-hidden="true" />
                                        <div className="min-w-0 flex items-center gap-2">
                                          <div className={`text-[10px] font-bold uppercase tracking-widest ${isDarkMode ? 'text-slate-200/60' : 'text-gray-500'}`}>
                                            {t('ui.trace_chunks')}
                                          </div>
                                          <div className={`text-sm font-mono ${isDarkMode ? 'text-white' : 'text-gray-900'}`}>
                                            {ex.rawChunkCount}
                                          </div>
                                        </div>
                                      </div>

                                      <div className="flex items-center gap-2 flex-shrink-0">
                                        <div className={`text-[10px] font-bold uppercase tracking-widest ${isDarkMode ? 'text-slate-200/60' : 'text-gray-500'}`}>
                                          {t('ui.trace_tools')}
                                        </div>
                                        <div className={`text-sm font-mono ${isDarkMode ? 'text-white' : 'text-gray-900'}`}>
                                          {ex.tools.length}
                                        </div>
                                      </div>
                                    </div>

                                    <div className="mt-1 flex items-center justify-between gap-3">
                                      <div className={`min-w-0 text-xs truncate ${isDarkMode ? 'text-slate-200/70' : 'text-gray-600'}`}>
                                        {ex.metaToolsEnabled === true ? 'tools=on' : (ex.metaToolsEnabled === false ? 'tools=off' : '')}
                                        {ex.metaMemoryEnabled === true ? `${ex.metaToolsEnabled != null ? ' · ' : ''}memory=on` : (ex.metaMemoryEnabled === false ? `${ex.metaToolsEnabled != null ? ' · ' : ''}memory=off` : '')}
                                        {ex.toolMsTotal ? ` · tool ${formatMs(ex.toolMsTotal)}` : ''}
                                        {ex.dbQueryMsTotal ? ` · db ${formatMs(ex.dbQueryMsTotal)}${ex.dbQueriesTotal ? ` (${ex.dbQueriesTotal}q)` : ''}` : ''}
                                        {ex.parseErrorCount ? ` · parse_err ${ex.parseErrorCount}` : ''}
                                        {ex.orphanDataCount ? ` · orphan_data ${ex.orphanDataCount}` : ''}
                                        {ex.storedRawCount ? ` · stored ${ex.storedRawCount}` : ''}
                                        {topTools ? ` · ${topTools}` : ''}
                                        {snippet ? ` · ${snippet}` : ''}
                                      </div>
                                      <div className={`text-[10px] font-mono flex-shrink-0 ${isDarkMode ? 'text-slate-200/40' : 'text-gray-500'}`}>
                                        {ex.status || ''}
                                      </div>
                                    </div>
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-4 pt-2">
                      <h3 className={`text-xs font-bold ${isDarkMode ? 'text-slate-400' : 'text-gray-500'} uppercase tracking-widest px-2 mb-2`}>{t('ui.chat_session_header')}</h3>
                      {sessionSummaries.length === 0 ? (
                        <div className={`px-2 py-3 text-xs ${isDarkMode ? 'text-slate-400' : 'text-gray-500'}`}>
                          {t('ui.no_previous_sessions')}
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {sessionSummaries.map((s) => {
                            const selected = s.id === activeConversationId;
                            return (
                              <div
                                key={s.id}
                                className={`w-full text-left flex items-center justify-between gap-3 group p-3 rounded-2xl transition-colors ${isDarkMode ? 'hover:bg-slate-700/50' : 'hover:bg-gray-50'} ${
                                  selected ? 'opacity-100' : 'opacity-40 hover:opacity-90'
                                }`}
                                role="group"
                                aria-label={t('ui.session_label', { title: s.title })}
                              >
                                <button
                                  type="button"
                                  onClick={() => handleSelectConversation(s.id)}
                                  className="flex-1 min-w-0 text-left"
                                  aria-label={t('ui.session_open_label', { title: s.title })}
                                >
                                  <div className="flex items-baseline justify-between gap-3 mb-0.5">
                                    <h3 className={`font-bold text-sm ${isDarkMode ? 'text-slate-200' : 'text-gray-800'} truncate`}>
                                      {s.title}
                                    </h3>
                                    {selected && (
                                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full shadow-sm ${
                                        isDarkMode ? 'bg-indigo-500/20 text-indigo-200' : 'bg-white text-indigo-600'
                                      }`}>{t('ui.selected')}</span>
                                    )}
                                  </div>
                                  <p className={`text-xs truncate ${isDarkMode ? 'text-slate-400' : 'text-gray-500'}`}>
                                    {s.preview}
                                  </p>
                                </button>

                                <button
                                  type="button"
                                  onClick={() => handleDeleteConversation(s.id)}
                                  className={`flex-shrink-0 w-9 h-9 rounded-xl border flex items-center justify-center transition-colors ${
                                    isDarkMode ? 'bg-slate-800/70 border-slate-700 text-slate-300 hover:bg-slate-700/70' : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'
                                  }`}
                                  title={t('ui.delete_session')}
                                  aria-label={t('ui.delete_session')}
                                >
                                  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                    <polyline points="3 6 5 6 21 6"></polyline>
                                    <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
                                    <path d="M10 11v6"></path>
                                    <path d="M14 11v6"></path>
                                    <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path>
                                  </svg>
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className={`px-6 py-5 border-t ${isDarkMode ? 'bg-slate-900 border-slate-800' : 'bg-white border-gray-100'}`}>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={handleNewConversation}
                      disabled={!authedAndReady}
                      className={`w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border text-xs font-bold transition-all shadow-sm hover:shadow-md active:shadow-sm ${
                        isDarkMode ? 'bg-slate-800/70 border-slate-700 hover:bg-slate-800 text-slate-100' : 'bg-gray-50 border-gray-200 hover:bg-gray-100 text-gray-800'
                      } ${!authedAndReady ? 'opacity-55 cursor-not-allowed' : ''}`}
                      title={t('ui.new_chat')}
                    >
                      {t('ui.new_chat')}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        logout();
                        resetSession();
                      }}
                      className={`w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border text-xs font-bold transition-all shadow-sm hover:shadow-md active:shadow-sm ${
                        isDarkMode ? 'bg-rose-900/15 border-rose-900/30 hover:bg-rose-900/25 text-rose-200' : 'bg-rose-50 border-rose-100 hover:bg-rose-100 text-rose-700'
                      }`}
                      title={t('auth.logout')}
                    >
                      {t('auth.logout')}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        openCustom(
                          <AboutThisModalContent isDarkMode={isDarkMode} />,
                          t('ui.about_this'),
                          { allowOverflow: true }
                        );
                      }}
                      className={`col-span-2 w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border text-xs font-bold transition-opacity opacity-50 hover:opacity-100 ${
                        isDarkMode ? 'bg-slate-800/70 border-slate-700 hover:bg-slate-800 text-slate-100' : 'bg-gray-50 border-gray-200 hover:bg-gray-100 text-gray-800'
                      }`}
                      title={t('ui.about_this')}
                    >
                      {t('ui.about_this')}
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Right (Chat) */}
          <div className={`flex-1 flex flex-col relative overflow-hidden ${bgGradient}`}>
            {/* Header */}
            <div className={`w-full h-[92px] px-6 flex items-center transition-all duration-500 backdrop-blur-xl ${isDarkMode ? 'bg-slate-900/40 border-b border-white/5' : 'bg-primary-600/20 border-b border-white/10'} shadow-sm`}>
              <div className="flex items-center gap-5 w-full">
                <div className="relative group cursor-pointer">
                  <div className="w-12 h-12 rounded-full bg-white/10 backdrop-blur-md flex items-center justify-center border border-white/20 shadow-xl group-hover:scale-105 transition-transform duration-300">
                    <span className="font-bold text-white text-lg">DB</span>
                  </div>
                  <div className="absolute bottom-0 right-0 w-3.5 h-3.5 bg-green-400 border-[2px] border-primary-700 rounded-full shadow-[0_0_8px_rgba(74,222,128,0.8)]"></div>
                </div>

                <div className="flex-1 min-w-0">
                  <h2 className="text-white font-bold text-2xl leading-none mb-1.5 tracking-tight drop-shadow-md truncate">
                    {t('ui.header_title')}
                  </h2>
                  <div className="flex items-center gap-2 opacity-90">
                    <span className="w-1.5 h-1.5 rounded-full bg-green-400 shadow-[0_0_5px_rgba(74,222,128,0.5)]"></span>
                    <span className="text-indigo-50 text-sm font-medium tracking-wide">
                      {authedAndReady ? t('ui.status_online') : t('ui.status_locked')}
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setDebugSidebarOpen((v) => !v);
                    setSidebarCollapsed(false);
                  }}
                  className={[
                    'relative w-11 h-11 rounded-2xl backdrop-blur-md transition-all flex items-center justify-center border-0',
                    debugSidebarOpen
                      ? 'bg-white text-blue-600 shadow-md'
                      : 'bg-white/10 text-white/85 hover:text-white shadow-sm hover:bg-white/15',
                  ].join(' ')}
                  title={debugSidebarOpen ? t('ui.debug_feed_hide') : t('ui.debug_feed_show')}
                  aria-label={t('ui.toggle_debug_feed')}
                  aria-pressed={debugSidebarOpen}
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
                    <path d="M12 8a4 4 0 0 0-4 4v3a5 5 0 0 0 10 0v-3a4 4 0 0 0-6-3.5" />
                    <path d="M9 8V6a3 3 0 0 1 6 0v2" />
                    <path d="M19 13h2" />
                    <path d="M3 13h2" />
                    <path d="M19 19l-2-2" />
                    <path d="M5 19l2-2" />
                    <path d="M19 7l-2 2" />
                    <path d="M5 7l2 2" />
                  </svg>
                </button>

                <LanguageSelector
                  className="shrink-0"
                  buttonClassName="h-11 w-16 rounded-2xl px-3 text-[14px] bg-white/10 text-white border border-white/10 backdrop-blur-md shadow-sm hover:bg-white/15 focus:outline-none focus:ring-2 focus:ring-white/30"
                />

                <button
                  type="button"
                  onClick={() => setIsDarkMode(!isDarkMode)}
                  className="w-11 h-11 rounded-2xl bg-white/10 border border-white/10 backdrop-blur-md shadow-sm hover:bg-white/15 transition-colors flex items-center justify-center text-white/85 hover:text-white"
                  title={isDarkMode ? t('ui.theme_switch_to_light') : t('ui.theme_switch_to_dark')}
                  aria-label={t('ui.toggle_theme')}
                >
                  {isDarkMode ? (
                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
                      <circle cx="12" cy="12" r="4"></circle>
                      <path d="M12 2v2"></path>
                      <path d="M12 20v2"></path>
                      <path d="m4.93 4.93 1.41 1.41"></path>
                      <path d="m17.66 17.66 1.41 1.41"></path>
                      <path d="M2 12h2"></path>
                      <path d="M20 12h2"></path>
                      <path d="m6.34 17.66-1.41 1.41"></path>
                      <path d="m19.07 4.93-1.41 1.41"></path>
                    </svg>
                  ) : (
                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
                      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"></path>
                    </svg>
                  )}
                </button>
              </div>
            </div>

            {/* Error Toast */}
            {error && (
              <div className="absolute top-[110px] left-1/2 -translate-x-1/2 z-50 px-6 py-4 rounded-2xl bg-red-500/90 backdrop-blur-md text-white shadow-2xl animate-slide-up">
                <div className="font-semibold text-sm">Request failed</div>
                <div className="text-sm opacity-90">{error}</div>
              </div>
            )}

            {/* Messages */}
            <div className="flex-1 overflow-y-auto px-4 sm:px-6 pt-4 pb-3 z-10">
              <div className="max-w-5xl mx-auto flex flex-col justify-end min-h-full pb-36">
                {displayedMessages.map((message, index) => (
                  <ChatMessage
                    key={message.id}
                    message={message}
                    isDarkMode={isDarkMode}
                    isTyping={isLoading && index === displayedMessages.length - 1 && message.role === 'assistant'}
                    toolsClickable={toolsClickable}
                    onQuickAction={(text, meta) => sendMessage(text, { displayContent: meta?.displayContent ?? text, hiddenInstructions: meta?.hiddenInstructions })}
                    onToolClick={(toolId) => {
                      const m = displayedMessages.find((mm) => mm.id === message.id);
                      const invs = m?.toolInvocations || message.toolInvocations || [];
                      const inv = invs.find((t) => t.id === toolId);
                      if (inv) {
                        const requestId = (m as any)?.processStartedAt ? String((m as any).processStartedAt) : undefined;
                        const trace =
                          (requestId ? traceExchanges.find((x) => x.requestId === requestId) : undefined)
                          ?? traceExchanges.find((x) => x.tools?.some((tt: any) => String(tt?.id) === String(toolId)));
                        openToolDebug(
                          {
                            tools: invs,
                            selectedToolId: toolId,
                            trace,
                            live: {
                              getTools: () => getToolInvocationsByToolId(String(toolId)),
                              getTrace: () => getTraceByToolId(String(toolId)),
                            },
                          },
                          `Tool: ${inv.name}`
                        );
                      }
                    }}
                    onToolsClick={() => {
                      const invs = message.toolInvocations || [];
                      const inv = invs[0];
                      if (inv) {
                        const requestId = (message as any)?.processStartedAt ? String((message as any).processStartedAt) : undefined;
                        const trace =
                          (requestId ? traceExchanges.find((x) => x.requestId === requestId) : undefined)
                          ?? traceExchanges.find((x) => x.tools?.some((tt: any) => String(tt?.id) === String(inv.id)));
                        openToolDebug(
                          {
                            tools: invs,
                            selectedToolId: inv.id,
                            trace,
                            live: {
                              getTools: () => getToolInvocationsByToolId(String(inv.id)),
                              getTrace: () => getTraceByToolId(String(inv.id)),
                            },
                          },
                          `Tool: ${inv.name}`
                        );
                      }
                    }}
                  />
                ))}

                {isLoading && displayedMessages[displayedMessages.length - 1]?.role !== 'assistant' && (
                  <LoadingIndicator />
                )}
              </div>
            </div>

            {/* Input */}
            <div className="absolute bottom-0 left-0 right-0 z-20">
              <div
                className="w-full h-[140px] pointer-events-none absolute bottom-0 left-0"
                style={{
                  background: isDarkMode
                    ? 'linear-gradient(to top, rgba(15,23,42,0.92) 0%, rgba(15,23,42,0.55) 42%, rgba(15,23,42,0.0) 100%)'
                    : 'linear-gradient(to top, rgba(67,56,202,0.92) 0%, rgba(67,56,202,0.55) 42%, rgba(67,56,202,0.0) 100%)',
                }}
              />
              <div className="relative px-4 sm:px-6 pb-5 w-full flex justify-center">
                <ChatInput
                  onSend={sendMessage}
                  onStop={stopStreaming}
                  isLoading={isLoading}
                  disabled={!authedAndReady}
                  isDarkMode={isDarkMode}
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

export default function App() {
  const [isDarkMode, setIsDarkMode] = useState(() => {
    try { return window.localStorage.getItem('llm_app.dark_mode.v1') === '1'; } catch { return false; }
  });

  useEffect(() => {
    document.body.classList.toggle('dark-mode', isDarkMode);
    try { window.localStorage.setItem('llm_app.dark_mode.v1', isDarkMode ? '1' : '0'); } catch {}
  }, [isDarkMode]);

  return (
    <AuthProvider>
      <ModalProvider isDarkMode={isDarkMode}>
        <ModalManager registry={MODAL_REGISTRY} />
        <AppContent isDarkMode={isDarkMode} setIsDarkMode={setIsDarkMode} />
      </ModalProvider>
    </AuthProvider>
  );
}
