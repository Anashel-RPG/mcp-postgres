import { useEffect, useState, useCallback, useRef } from 'react';

type UiLanguage = 'en' | 'fr' | 'de' | 'es' | 'it';

function readUiLanguage(): UiLanguage | undefined {
  try {
    const raw = window.localStorage.getItem('ui_language') || '';
    const v = raw.trim().toLowerCase();
    if (v === 'en' || v === 'fr' || v === 'de' || v === 'es' || v === 'it') return v;
    return undefined;
  } catch {
    return undefined;
  }
}

export interface ToolInvocation {
  id: string;
  name: string;
  arguments: Record<string, any>;
  status: 'pending' | 'running' | 'completed' | 'error';
  result?: any;
  error?: string;
  startedAt?: string;
  completedAt?: string;
}

export interface Message {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  toolInvocations?: ToolInvocation[];
  timestamp: Date;
  // Request-level timing (used for "processing" UI + duration). ISO strings for easy persistence.
  processStartedAt?: string;
  processCompletedAt?: string;
  quickActions?: Array<string | { id?: string; label: string; prompt: string; hiddenInstructions?: string }>;
}

interface UseChatOptions {
  apiBasePath?: string;
  streaming?: boolean;
  onError?: (error: string) => void;
}

export type ChatErrorDetails = {
  status?: number;
  statusText?: string;
  /** App-level policy code (e.g. DAILY_BUDGET_EXHAUSTED) when present */
  code?: string;
  /** Optional metadata from backend (e.g. retryAt / limits) */
  meta?: any;
};

interface ChatState {
  messages: Message[];
  isLoading: boolean;
  sessionId: string | null;
  guid: string | null;
  error: string | null;
  errorDetails?: ChatErrorDetails | null;
}

export interface DebugStreamEvent {
  ts: string;
  /** Request/exchange id (one per sendMessageStream call) */
  requestId?: string;
  type: string;
  summary: string;
  data?: any;
}

export interface RawSseEvent {
  /** Request/exchange id (one per sendMessageStream call) */
  requestId: string;
  tsFirst: string;
  tsLast: string;
  eventType: string;
  /**
   * Raw `data:` payload string (before JSON.parse).
   * If `storedKey` is present, this is only a preview and the full payload is stored in IndexedDB.
   */
  dataRaw: string;
  /** Number of raw SSE events merged into this entry (mostly useful for text). */
  count: number;
  /** If present, full raw payload is stored in IndexedDB under this key (lossless copy). */
  storedKey?: string;
  /** Approx size of the stored payload (chars, best-effort). */
  storedBytes?: number;
}

export function useChat(options: UseChatOptions) {
  const { apiBasePath = '/api', streaming = true, onError } = options;

  const STORAGE_SESSION_ID = 'llm_app.session_id.v1';
  const DEBUG_FEED_SESSION_STORAGE_PREFIX = 'llm_app.debug_feed.v1|';

  const [state, setState] = useState<ChatState>(() => {
    const savedSessionId = (() => {
      try { return window.localStorage.getItem(STORAGE_SESSION_ID); } catch { return null; }
    })();
    return {
      messages: [],
      isLoading: false,
      sessionId: savedSessionId,
      guid: null,
      error: null,
      errorDetails: null,
    };
  });
  const stateRef = useRef<ChatState>(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const abortControllerRef = useRef<AbortController | null>(null);
  const abortReasonRef = useRef<string | null>(null);
  const requestStartedAtIsoRef = useRef<string | null>(null);
  const currentRequestIdRef = useRef<string | null>(null);
  const [tools, setTools] = useState<any[]>([]);
  const [memoryEnabled, setMemoryEnabled] = useState(true);
  const [debugEvents, setDebugEvents] = useState<DebugStreamEvent[]>([]);
  const [rawSseEvents, setRawSseEvents] = useState<RawSseEvent[]>([]);
  const rawSseDroppedRef = useRef(0);
  const rawSseStoredRef = useRef(0);
  const debugTextCharsRef = useRef(0);
  const debugTextBufferRef = useRef('');
  const loadedDebugFeedForSidRef = useRef<string | null>(null);

  // Store very large raw SSE payloads in IndexedDB so "Copy debug" can be lossless without blowing memory.
  const debugDbRef = useRef<Promise<IDBDatabase> | null>(null);
  const getDebugDb = () => {
    if (debugDbRef.current) return debugDbRef.current;
    debugDbRef.current = new Promise((resolve, reject) => {
      try {
        const req = indexedDB.open('llm_app.debug_trace.v1', 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('raw')) db.createObjectStore('raw', { keyPath: 'key' });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      } catch (e) {
        reject(e);
      }
    });
    return debugDbRef.current;
  };

  const putStoredRaw = async (key: string, data: string) => {
    try {
      const db = await getDebugDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('raw', 'readwrite');
        const store = tx.objectStore('raw');
        store.put({ key, data, ts: Date.now() });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // Best effort. If storage fails (private mode), we fall back to preview-only.
    }
  };

  const getStoredRaw = async (key: string): Promise<string | null> => {
    try {
      const db = await getDebugDb();
      return await new Promise<string | null>((resolve) => {
        const tx = db.transaction('raw', 'readonly');
        const store = tx.objectStore('raw');
        const req = store.get(key);
        req.onsuccess = () => resolve(req.result?.data ? String(req.result.data) : null);
        req.onerror = () => resolve(null);
      });
    } catch {
      return null;
    }
  };

  const clearStoredRaw = async () => {
    try {
      const db = await getDebugDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('raw', 'readwrite');
        const store = tx.objectStore('raw');
        store.clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // ignore
    }
  };

  // Generate unique message ID
  const generateId = () => `msg_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

  const pushDebugEvent = useCallback((type: string, data: any) => {
    // Avoid spamming for streaming text chunks. We only count characters and emit a summary at 'done'.
    if (type === 'text') {
      const chunk = String(data?.content || '');
      debugTextCharsRef.current += chunk.length;
      // Keep a bounded preview of text so copy/export is useful but not huge.
      if (chunk) {
        const maxChars = 12000;
        const next = debugTextBufferRef.current + chunk;
        debugTextBufferRef.current = next.length > maxChars ? next.slice(next.length - maxChars) : next;
      }
      return;
    }

    const ts = new Date().toISOString();
    const requestId = currentRequestIdRef.current || undefined;
    let summary = '';
    try {
      if (type === 'metadata') {
        summary = `metadata toolsEnabled=${data?.toolsEnabled} memoryEnabled=${data?.memoryEnabled}`;
      } else if (type === 'trace') {
        summary = `trace ${String(data?.phase || '').trim() || 'event'}${data?.iteration ? ` iter=${data.iteration}` : ''}`;
      } else if (type === 'tool_start') {
        summary = `tool_start ${data?.invocation?.name} (${data?.invocation?.id})`;
      } else if (type === 'tool_progress') {
        summary = `tool_progress ${data?.id} status=${data?.status}`;
      } else if (type === 'tool_complete') {
        const keys = data?.result && typeof data.result === 'object' ? Object.keys(data.result).slice(0, 6).join(',') : '';
        summary = `tool_complete ${data?.id}${keys ? ` resultKeys=[${keys}${Object.keys(data.result).length > 6 ? ',…' : ''}]` : ''}`;
      } else if (type === 'tool_error') {
        summary = `tool_error ${data?.id} ${String(data?.error || '').slice(0, 80)}`;
      } else if (type === 'done') {
        summary = `done textChars=${debugTextCharsRef.current}`;
        debugTextCharsRef.current = 0;
        data = { ...(data || {}), textPreview: debugTextBufferRef.current };
        debugTextBufferRef.current = '';
      } else if (type === 'budget') {
        const left = typeof data?.creditsLeft === 'number' ? data.creditsLeft : null;
        summary = `budget creditsLeft=${left === null ? 'null' : left}`;
      } else if (type === 'error') {
        summary = `error ${String(data?.error || data || '').slice(0, 120)}`;
      } else {
        summary = `${type}`;
      }
    } catch {
      summary = `${type}`;
    }

    setDebugEvents((prev) => {
      const next = [...prev, { ts, requestId, type, summary, data }];
      return next.length > 50 ? next.slice(next.length - 50) : next;
    });
  }, []);

  const pushUiTrace = useCallback((requestId: string, phase: string, extra?: any) => {
    setDebugEvents((prev) => {
      const ts = new Date().toISOString();
      // De-dupe: avoid double-emitting the exact same phase for the same request back-to-back.
      const last = prev[prev.length - 1];
      if (
        last &&
        last.type === 'ui_trace' &&
        (last as any).requestId === requestId &&
        last.data?.phase === phase
      ) {
        return prev;
      }
      const next = [...prev, {
        ts,
        requestId,
        type: 'ui_trace',
        summary: `ui_trace ${phase}`,
        data: { phase, ...(extra || {}) },
      }];
      return next.length > 50 ? next.slice(next.length - 50) : next;
    });
  }, []);

  const getDebugFeedStorageKey = (sid: string) => `${DEBUG_FEED_SESSION_STORAGE_PREFIX}${sid}`;

  const mergeDebugEvents = (a: DebugStreamEvent[], b: DebugStreamEvent[]) => {
    const out: DebugStreamEvent[] = [];
    const seen = new Set<string>();
    const push = (e: DebugStreamEvent) => {
      const key = `${e.ts}|${e.requestId || ''}|${e.type}|${e.summary}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push(e);
    };
    for (const e of a) push(e);
    for (const e of b) push(e);
    return out;
  };

  const mergeRawSseEvents = (a: RawSseEvent[], b: RawSseEvent[]) => {
    const out: RawSseEvent[] = [];
    const seen = new Set<string>();
    const push = (e: RawSseEvent) => {
      const key = `${e.requestId}|${e.tsFirst}|${e.tsLast}|${e.eventType}|${e.count}|${e.storedKey || ''}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push(e);
    };
    for (const e of a) push(e);
    for (const e of b) push(e);
    return out;
  };

  // Persist + restore debug feed per chat session (browser session storage). Survives reload unless explicitly cleared.
  useEffect(() => {
    const sid = state.sessionId;
    if (!sid) return;
    if (loadedDebugFeedForSidRef.current === sid) return;
    loadedDebugFeedForSidRef.current = sid;

    try {
      const raw = window.sessionStorage.getItem(getDebugFeedStorageKey(sid));
      if (!raw) return;
      const parsed = JSON.parse(raw) as {
        v?: number;
        sessionId?: string;
        debugEvents?: DebugStreamEvent[];
        rawSseEvents?: RawSseEvent[];
        rawSseDropped?: number;
        rawSseStored?: number;
      };

      const storedDebug = Array.isArray(parsed?.debugEvents) ? parsed.debugEvents : [];
      const storedRaw = Array.isArray(parsed?.rawSseEvents) ? parsed.rawSseEvents : [];

      if (Number.isFinite(parsed?.rawSseDropped as any)) rawSseDroppedRef.current = Number(parsed.rawSseDropped);
      if (Number.isFinite(parsed?.rawSseStored as any)) rawSseStoredRef.current = Number(parsed.rawSseStored);

      if (storedDebug.length) {
        setDebugEvents((prev) => {
          const next = mergeDebugEvents(storedDebug, prev);
          return next.length > 50 ? next.slice(next.length - 50) : next;
        });
      }
      if (storedRaw.length) {
        setRawSseEvents((prev) => {
          const next = mergeRawSseEvents(storedRaw, prev);
          const maxKeep = 420;
          return next.length > maxKeep ? next.slice(next.length - maxKeep) : next;
        });
      }
    } catch {
      // ignore
    }
  }, [state.sessionId]);

  useEffect(() => {
    const sid = state.sessionId;
    if (!sid) return;
    try {
      const payload = {
        v: 1,
        savedAt: new Date().toISOString(),
        sessionId: sid,
        debugEvents,
        rawSseEvents,
        rawSseDropped: rawSseDroppedRef.current,
        rawSseStored: rawSseStoredRef.current,
      };
      window.sessionStorage.setItem(getDebugFeedStorageKey(sid), JSON.stringify(payload));
    } catch {
      // ignore
    }
  }, [debugEvents, rawSseEvents, state.sessionId]);

  const clearDebugEvents = useCallback((opts?: { removePersisted?: boolean }) => {
    const sid = stateRef.current.sessionId;
    if (opts?.removePersisted && sid) {
      try {
        window.sessionStorage.removeItem(getDebugFeedStorageKey(sid));
      } catch {
        // ignore
      }
    }
    debugTextCharsRef.current = 0;
    debugTextBufferRef.current = '';
    setDebugEvents([]);
    setRawSseEvents([]);
    rawSseDroppedRef.current = 0;
    rawSseStoredRef.current = 0;
    currentRequestIdRef.current = null;
    void clearStoredRaw();
  }, []);

  const pushRawSseEvent = useCallback((requestId: string, eventType: string, dataRaw: string) => {
    const ts = new Date().toISOString();
    const maxKeep = 420; // keep the newest N entries (after merging)
    const maxCharsPerEntry = 20000; // spill above this into IndexedDB
    const safe = String(dataRaw ?? '');

    setRawSseEvents((prev) => {
      const last = prev[prev.length - 1];
      const canMergeText = last && last.requestId === requestId && last.eventType === 'text' && eventType === 'text' && !last.storedKey;
      const next = prev.slice();

      if (canMergeText) {
        // Merge consecutive text events into one entry (keeps raw payloads, just concatenated).
        const mergedRaw = `${last.dataRaw}\n${safe}`;
        if (mergedRaw.length > maxCharsPerEntry) {
          const key = `${requestId}|${ts}|text|${Math.random().toString(16).slice(2)}`;
          rawSseStoredRef.current += 1;
          void putStoredRaw(key, mergedRaw);
          next[next.length - 1] = {
            ...last,
            tsLast: ts,
            count: (last.count || 1) + 1,
            dataRaw: `${mergedRaw.slice(0, 1400)}\n…[stored for copy]`,
            storedKey: key,
            storedBytes: mergedRaw.length,
          };
        } else {
          next[next.length - 1] = {
            ...last,
            tsLast: ts,
            count: (last.count || 1) + 1,
            dataRaw: mergedRaw,
          };
        }
      } else {
        if (safe.length > maxCharsPerEntry) {
          const key = `${requestId}|${ts}|${eventType}|${Math.random().toString(16).slice(2)}`;
          rawSseStoredRef.current += 1;
          void putStoredRaw(key, safe);
          next.push({
            requestId,
            tsFirst: ts,
            tsLast: ts,
            eventType,
            dataRaw: `${safe.slice(0, 1400)}\n…[stored for copy]`,
            count: 1,
            storedKey: key,
            storedBytes: safe.length,
          });
        } else {
          next.push({
            requestId,
            tsFirst: ts,
            tsLast: ts,
            eventType,
            dataRaw: safe,
            count: 1,
          });
        }
      }

      if (next.length <= maxKeep) return next;
      const drop = next.length - maxKeep;
      rawSseDroppedRef.current += drop;
      return next.slice(next.length - maxKeep);
    });
  }, []);

  const getRawSseEventData = useCallback(async (e: RawSseEvent) => {
    if (!e?.storedKey) return String(e?.dataRaw ?? '');
    const full = await getStoredRaw(e.storedKey);
    return full ?? String(e?.dataRaw ?? '');
  }, []);

  // Load tools from API
  const loadTools = useCallback(async () => {
    try {
      const response = await fetch(`${apiBasePath}/tools`, { credentials: 'include' });
      if (response.ok) {
        const data = await response.json();
        setTools(data.tools || []);
      }
    } catch (error) {
      console.error('Failed to load tools:', error);
    }
  }, [apiBasePath]);

  type SendMessageOptions = { displayContent?: string; hiddenInstructions?: string };

  const stripTrailingHidden = useCallback((text: string, hidden: string) => {
    const hi = String(hidden || '').trim();
    if (!hi) return text;
    const raw = String(text ?? '');
    // Only strip when the hidden block is appended at the end (common failure mode).
    // We intentionally avoid removing in the middle to prevent accidental data loss.
    const trimmedEnd = raw.replace(/\s+$/g, '');
    if (!trimmedEnd) return trimmedEnd;
    if (!trimmedEnd.endsWith(hi)) return raw;
    const cutAt = trimmedEnd.lastIndexOf(hi);
    if (cutAt < 0) return raw;
    const before = trimmedEnd.slice(0, cutAt);
    return before.replace(/\n{3,}/g, '\n\n').trimEnd();
  }, []);

  class HttpError extends Error {
    status?: number;
    statusText?: string;
    code?: string;
    meta?: any;
    constructor(args: { message: string; status?: number; statusText?: string; code?: string; meta?: any }) {
      super(args.message);
      this.name = 'HttpError';
      this.status = args.status;
      this.statusText = args.statusText;
      this.code = args.code;
      this.meta = args.meta;
    }
  }

  const parseErrorPayload = (raw: string): { code?: string; message?: string; error?: string; meta?: any } => {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return {};
    try {
      const json = JSON.parse(trimmed) as any;
      return {
        code: typeof json?.code === 'string' ? json.code : undefined,
        message: typeof json?.message === 'string' ? json.message : undefined,
        error: typeof json?.error === 'string' ? json.error : undefined,
        meta: json?.meta,
      };
    } catch {
      return {};
    }
  };

  const buildHttpErrorMessage = (args: {
    status: number;
    statusText: string;
    parsed?: { code?: string; message?: string; error?: string; meta?: any };
    rawText?: string;
  }): string => {
    const parts: string[] = [`HTTP ${args.status}: ${args.statusText}`];
    const p = args.parsed || {};
    if (p.code) parts.push(p.code);
    if (p.message) parts.push(p.message);
    if (!p.message && p.error) parts.push(p.error);
    if (!p.code && !p.message && !p.error && args.rawText) {
      const snippet = String(args.rawText).trim().slice(0, 200);
      if (snippet) parts.push(snippet);
    }
    return parts.join(' | ');
  };

  // Send message (non-streaming)
  const sendMessageSync = useCallback(async (content: string, options?: SendMessageOptions) => {
    const userNow = new Date();
    const requestStartedAt = userNow.toISOString();
    requestStartedAtIsoRef.current = requestStartedAt;
    currentRequestIdRef.current = requestStartedAt;
    const hi = typeof options?.hiddenInstructions === 'string' ? options.hiddenInstructions.trim() : '';
    const messageToSend = hi ? stripTrailingHidden(content, hi) : content;
    const displayContentRaw = options?.displayContent ?? content;
    const displayContent = hi ? stripTrailingHidden(displayContentRaw, hi) : displayContentRaw;
    pushDebugEvent('client_send', {
      streaming: false,
      hasHiddenInstructions: Boolean(hi),
    });

    const userMessage: Message = {
      id: generateId(),
      role: 'user',
      content: displayContent,
      timestamp: userNow,
    };

    setState(prev => ({
      ...prev,
      messages: [...prev.messages, userMessage],
      isLoading: true,
      error: null,
      errorDetails: null,
    }));

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      const sid = stateRef.current.sessionId || (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `session_${Date.now()}_${Math.random().toString(16).slice(2)}`);

      // Persist session id (Durable Object name) locally.
      try { window.localStorage.setItem(STORAGE_SESSION_ID, sid); } catch {}

      const response = await fetch(`${apiBasePath}/chat`, {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify({
          message: messageToSend,
          displayMessage: displayContent,
          hiddenInstructions: hi || undefined,
          sessionId: sid,
        }),
      });

      if (!response.ok) {
        let bodyText = '';
        try { bodyText = await response.text(); } catch { bodyText = ''; }
        const parsed = parseErrorPayload(bodyText);
        const msg = buildHttpErrorMessage({ status: response.status, statusText: response.statusText, parsed, rawText: bodyText });
        throw new HttpError({ message: msg, status: response.status, statusText: response.statusText, code: parsed.code, meta: parsed.meta });
      }

      const data = await response.json();
      const completedAt = new Date();

      const budgetLeft = (data && typeof data === 'object')
        ? (data as any)?.meta?.budget?.creditsLeft
        : undefined;
      // Console visibility: `console.debug` is often hidden unless "Verbose" is enabled.
      // Use `console.info` so devs reliably see remaining interactions.
      if (typeof budgetLeft === 'number') console.info(`[budget] interactions left: ${budgetLeft}`);

      const rawMessage = (data && typeof data === 'object') ? (data as any).message : undefined;
      const assistantContent =
        typeof rawMessage === 'string'
          ? rawMessage
          : (rawMessage && typeof rawMessage === 'object' && typeof (rawMessage as any).content === 'string')
            ? String((rawMessage as any).content)
            : (typeof (data as any)?.messageText === 'string' ? String((data as any).messageText) : '');
      const assistantToolInvocations =
        (rawMessage && typeof rawMessage === 'object' && Array.isArray((rawMessage as any).toolInvocations))
          ? (rawMessage as any).toolInvocations
          : (Array.isArray((data as any)?.toolInvocations) ? (data as any).toolInvocations : undefined);

      const assistantMessage: Message = {
        id: generateId(),
        role: 'assistant',
        content: assistantContent,
        toolInvocations: assistantToolInvocations,
        timestamp: completedAt,
        processStartedAt: requestStartedAt,
        processCompletedAt: completedAt.toISOString(),
      };

      setState(prev => ({
        ...prev,
        messages: [...prev.messages, assistantMessage],
        isLoading: false,
        sessionId: data.sessionId || sid || prev.sessionId,
        guid: prev.guid,
      }));
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      const details: ChatErrorDetails | null =
        error instanceof HttpError
          ? { status: error.status, statusText: error.statusText, code: error.code, meta: error.meta }
          : null;
      setState(prev => ({
        ...prev,
        isLoading: false,
        error: errorMessage,
        errorDetails: details,
      }));
      onError?.(errorMessage);
    } finally {
      requestStartedAtIsoRef.current = null;
      currentRequestIdRef.current = null;
    }
  }, [apiBasePath, memoryEnabled, onError, stripTrailingHidden]);

  // Send message (streaming)
  const sendMessageStream = useCallback(async (content: string, options?: SendMessageOptions) => {
    const userNow = new Date();
    const requestStartedAt = userNow.toISOString();
    requestStartedAtIsoRef.current = requestStartedAt;
    const requestId = requestStartedAt;
    currentRequestIdRef.current = requestId;
    pushUiTrace(requestId, 'ui_submit');
    const hi = typeof options?.hiddenInstructions === 'string' ? options.hiddenInstructions.trim() : '';
    const messageToSend = hi ? stripTrailingHidden(content, hi) : content;
    const displayContentRaw = options?.displayContent ?? content;
    const displayContent = hi ? stripTrailingHidden(displayContentRaw, hi) : displayContentRaw;
    pushDebugEvent('client_send', {
      streaming: true,
      hasHiddenInstructions: Boolean(hi),
    });

    const userMessage: Message = {
      id: generateId(),
      role: 'user',
      content: displayContent,
      timestamp: userNow,
    };

    setState(prev => ({
      ...prev,
      messages: [
        ...prev.messages,
        userMessage,
      ],
      isLoading: true,
      error: null,
      errorDetails: null,
    }));

    abortControllerRef.current = new AbortController();
    abortReasonRef.current = null;

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      const sid = stateRef.current.sessionId || (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `session_${Date.now()}_${Math.random().toString(16).slice(2)}`);
      try { window.localStorage.setItem(STORAGE_SESSION_ID, sid); } catch {}
      const uiLanguage = readUiLanguage();

      const response = await fetch(`${apiBasePath}/chat/stream`, {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify({
          message: messageToSend,
          displayMessage: displayContent,
          hiddenInstructions: hi || undefined,
          sessionId: sid,
          uiLanguage,
        }),
        signal: abortControllerRef.current.signal,
      });

      if (!response.ok) {
        let bodyText = '';
        try { bodyText = await response.text(); } catch { bodyText = ''; }
        const parsed = parseErrorPayload(bodyText);
        const msg = buildHttpErrorMessage({ status: response.status, statusText: response.statusText, parsed, rawText: bodyText });
        throw new HttpError({ message: msg, status: response.status, statusText: response.statusText, code: parsed.code, meta: parsed.meta });
      }

      const reader = response.body?.getReader();
      if (!reader) throw new Error('No response body');

      const decoder = new TextDecoder();
      let buffer = '';
      // IMPORTANT: eventType must persist across chunks. `event:` and `data:` lines can arrive in different reads.
      let eventType = '';
      // Some streams may end without a terminal `done`/`error` event (proxy interruption, client disconnect, etc.).
      // Track whether we saw one so we can reconcile state on EOF.
      let sawTerminalEvent = false;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });

        // Parse SSE events
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (line.startsWith('event: ')) {
            eventType = line.slice(7).trim();
          } else if (line.startsWith('data: ') && eventType) {
            // Some environments may send CRLF. JSON.parse will fail if a trailing \r is present.
            const data = line.slice(6).trimEnd();
            try {
              // Capture raw SSE before parsing (for debug UI).
              pushRawSseEvent(requestId, eventType, data);
              const parsed = JSON.parse(data);
              handleStreamEvent(eventType, parsed);
              if (eventType === 'done' || eventType === 'error') {
                sawTerminalEvent = true;
              }
            } catch (e) {
              pushRawSseEvent(requestId, eventType, data);
              // Record parse errors so we can diagnose missing tool_start/complete events.
              handleStreamEvent('parse_error', {
                eventType,
                message: e instanceof Error ? e.message : String(e),
                dataPreview: data.slice(0, 400),
              });
            }
            eventType = '';
          } else if (line.startsWith('data: ') && !eventType) {
            // If we ever see `data:` without an `event:` type, the stream got chunk-split and we lost state previously.
            // Log it so we can spot it in debug traces.
            const data = line.slice(6).trimEnd();
            handleStreamEvent('orphan_data', { dataPreview: data.slice(0, 400) });
          }
        }
      }

      // If the stream ended without a `done` (or explicit `error`) event,
      // finalize locally so the UI doesn't look stuck and debug traces get a terminal marker.
      if (!sawTerminalEvent) {
        handleStreamEvent('done', { implicit: true });
      }

      pushUiTrace(requestId, 'ui_stream_eof');
      setState(prev => ({
        ...prev,
        isLoading: false,
        sessionId: sid || prev.sessionId,
        guid: prev.guid,
      }));
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        pushDebugEvent('client_abort_ack', { reason: abortReasonRef.current || 'unknown' });
        setState(prev => ({ ...prev, isLoading: false }));
        return;
      }

      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      const details: ChatErrorDetails | null =
        error instanceof HttpError
          ? { status: error.status, statusText: error.statusText, code: error.code, meta: error.meta }
          : null;
      pushUiTrace(requestId, 'ui_error', { error: errorMessage });
      setState(prev => ({
        ...prev,
        isLoading: false,
        error: errorMessage,
        errorDetails: details,
      }));
      onError?.(errorMessage);
    } finally {
      requestStartedAtIsoRef.current = null;
      currentRequestIdRef.current = null;
    }
  }, [apiBasePath, memoryEnabled, onError, stripTrailingHidden]);

  // Handle streaming events
  const handleStreamEvent = useCallback((type: string, data: any) => {
    pushDebugEvent(type, data);
    setState(prev => {
      const messages = [...prev.messages];
      const now = new Date();

      const findLastAssistantIndex = () => {
        for (let i = messages.length - 1; i >= 0; i--) {
          if (messages[i].role === 'assistant') return i;
        }
        return -1;
      };

      const findMessageIndexByInvocationId = (invocationId: string) => {
        for (let i = messages.length - 1; i >= 0; i--) {
          const m = messages[i];
          if (m.role !== 'assistant') continue;
          const invs = m.toolInvocations || [];
          if (invs.some((t) => t.id === invocationId)) return i;
        }
        return -1;
      };

      const ensureAssistantMessage = (): number => {
        const last = messages[messages.length - 1];
        if (last && last.role === 'assistant') return messages.length - 1;
        const startedAt = requestStartedAtIsoRef.current || now.toISOString();
        messages.push({
          id: generateId(),
          role: 'assistant',
          content: '',
          toolInvocations: [],
          timestamp: now,
          processStartedAt: startedAt,
        });
        return messages.length - 1;
      };

      const upsertToolInvocation = (msgIdx: number, patch: Partial<ToolInvocation> & { id: string }) => {
        const m = messages[msgIdx];
        const invs = m.toolInvocations || [];
        const toolIndex = invs.findIndex((t) => t.id === patch.id);

        // If missing, create a stub so we never drop completion events.
        if (toolIndex === -1) {
          const stub: ToolInvocation = {
            id: patch.id,
            name: (patch as any).name || 'tool',
            arguments: (patch as any).arguments || {},
            status: (patch as any).status || 'running',
            result: (patch as any).result,
            error: (patch as any).error,
            startedAt: (patch as any).startedAt,
            completedAt: (patch as any).completedAt,
          };
          messages[msgIdx] = { ...m, toolInvocations: [...invs, stub] };
          return;
        }

        const existing = invs[toolIndex];
        const incoming = patch as ToolInvocation;
        const merged: ToolInvocation = {
          ...existing,
          ...incoming,
          // Preserve terminal state/result if we already have it (handles out-of-order events).
          status: (existing.status === 'completed' || existing.status === 'error')
            ? existing.status
            : (incoming.status || existing.status),
          result: existing.result ?? incoming.result,
          error: existing.error ?? incoming.error,
          startedAt: existing.startedAt ?? incoming.startedAt,
          completedAt: existing.completedAt ?? incoming.completedAt,
        };

        const nextInvs = [...invs];
        nextInvs[toolIndex] = merged;
        messages[msgIdx] = { ...m, toolInvocations: nextInvs };
      };

      const upsertToolInvocationEverywhere = (patch: Partial<ToolInvocation> & { id: string }) => {
        let updated = false;
        for (let i = messages.length - 1; i >= 0; i--) {
          const m = messages[i];
          if (m.role !== 'assistant') continue;
          const invs = m.toolInvocations || [];
          if (invs.some((t) => t.id === patch.id)) {
            upsertToolInvocation(i, patch);
            updated = true;
          }
        }
        return updated;
      };

      switch (type) {
        case 'budget':
          {
            const left = typeof data?.creditsLeft === 'number' ? data.creditsLeft : null;
            const privileged = Boolean(data?.privileged);
            if (typeof left === 'number') {
              console.info(`[budget] interactions left: ${left}`);
            } else if (privileged) {
              console.info('[budget] interactions left: unlimited (privileged/admin)');
            } else {
              // Budget can be null when the server cannot compute limits for this session.
              console.info('[budget] interactions left: unknown');
            }
            return prev;
          }

        case 'metadata':
          return {
            ...prev,
            sessionId: data.sessionId || prev.sessionId,
            guid: data.guid || prev.guid,
          };

        case 'text':
          {
            const idx = ensureAssistantMessage();
            const m = messages[idx];
            messages[idx] = {
              ...m,
              content: (m.content || '') + (data.content || ''),
            };
            return { ...prev, messages };
          }

        case 'tool_start':
          {
            if (!data?.invocation) return prev;

            const invocation: ToolInvocation = data.invocation;
            const idx = ensureAssistantMessage();
            upsertToolInvocation(idx, invocation);

            return { ...prev, messages };
          }

        case 'tool_progress':
          {
            let idx = findMessageIndexByInvocationId(data.id);
            if (idx === -1) idx = findLastAssistantIndex();
            if (idx === -1) return prev;
            const patch = {
              id: data.id,
              status: (data.status || 'running') as ToolInvocation['status'],
              startedAt: new Date().toISOString(),
            };
            // Prefer updating by id everywhere; fallback to current message index.
            if (!upsertToolInvocationEverywhere(patch)) upsertToolInvocation(idx, patch);
            return { ...prev, messages };
          }

        case 'tool_complete':
          {
            let idx = findMessageIndexByInvocationId(data.id);
            if (idx === -1) idx = findLastAssistantIndex();
            if (idx === -1) idx = ensureAssistantMessage();
            const patch = {
              id: data.id,
              status: 'completed' as const,
              result: data.result,
              completedAt: new Date().toISOString(),
            };
            if (!upsertToolInvocationEverywhere(patch)) upsertToolInvocation(idx, patch);
            return { ...prev, messages };
          }

        case 'tool_error':
          {
            let idx = findMessageIndexByInvocationId(data.id);
            if (idx === -1) idx = findLastAssistantIndex();
            if (idx === -1) idx = ensureAssistantMessage();
            const patch = {
              id: data.id,
              status: 'error' as const,
              error: data.error,
              completedAt: new Date().toISOString(),
            };
            if (!upsertToolInvocationEverywhere(patch)) upsertToolInvocation(idx, patch);
            return { ...prev, messages };
          }

        case 'done':
          {
            // Capture UI-side markers: when we *receive* done, and when React has had a chance to paint it.
            const rid = currentRequestIdRef.current || requestStartedAtIsoRef.current;
            if (rid) {
              pushUiTrace(rid, 'ui_done_received', { implicit: Boolean(data?.implicit) });
              requestAnimationFrame(() => {
                requestAnimationFrame(() => pushUiTrace(rid, 'ui_render_complete'));
              });
            }
            // Server can optionally send a final tool snapshot to reconcile state (robust against dropped SSE events).
            const snapshot = Array.isArray(data?.toolInvocations) ? data.toolInvocations : null;
            if (snapshot && snapshot.length > 0) {
              // Apply snapshot by id (update existing or upsert into last assistant message).
              let idx = findLastAssistantIndex();
              if (idx === -1) idx = ensureAssistantMessage();
              for (const inv of snapshot) {
                const patch = {
                  id: inv.id,
                  name: inv.name,
                  arguments: inv.arguments,
                  status: inv.status,
                  result: inv.result,
                  error: inv.error,
                  startedAt: inv.startedAt,
                  completedAt: inv.completedAt,
                } as ToolInvocation;
                if (!upsertToolInvocationEverywhere(patch)) upsertToolInvocation(idx, patch);
              }
            }
            // Finalize the assistant message timing so the UI can show "process" duration.
            const idx = findLastAssistantIndex();
            if (idx !== -1) {
              const m = messages[idx];
              const completedIso = now.toISOString();
              messages[idx] = {
                ...m,
                timestamp: now,
                processStartedAt: m.processStartedAt ?? requestStartedAtIsoRef.current ?? completedIso,
                processCompletedAt: completedIso,
              };
            }
            return { ...prev, isLoading: false, messages };
          }

        case 'error':
          {
            // Best-effort: if an assistant bubble exists, mark it as completed so timestamps don't tick forever.
            const idx = findLastAssistantIndex();
            if (idx !== -1) {
              const m = messages[idx];
              const completedIso = now.toISOString();
              messages[idx] = {
                ...m,
                timestamp: now,
                processStartedAt: m.processStartedAt ?? requestStartedAtIsoRef.current ?? completedIso,
                processCompletedAt: completedIso,
              };
            }
            return {
              ...prev,
              isLoading: false,
              error: data.error,
              messages,
            };
          }
      }

      return prev;
    });
  }, []);

  // Main send function
  const sendMessage = useCallback((content: string, options?: SendMessageOptions) => {
    if (streaming) {
      return sendMessageStream(content, options);
    }
    return sendMessageSync(content, options);
  }, [streaming, sendMessageStream, sendMessageSync]);

  // Stop streaming
  const stopStreaming = useCallback(() => {
    abortReasonRef.current = 'user_stop';
    pushDebugEvent('client_abort', { reason: 'user_stop' });
    abortControllerRef.current?.abort();
    setState(prev => ({ ...prev, isLoading: false }));
  }, [pushDebugEvent]);

  // Clear chat
  const clearChat = useCallback(() => {
    // Also cancel any in-flight stream so the UI doesn't keep appending into an emptied chat.
    abortReasonRef.current = 'clear_chat';
    abortControllerRef.current?.abort();

    // User explicitly asked to clear the debug stream when clearing chat.
    // Clear early so any subsequent UI rendering shows an empty debug panel.
    clearDebugEvents({ removePersisted: true });

    // Best-effort: clear the remote Durable Object message history too,
    // otherwise "Clear" only wipes the UI but the next request still includes old context.
    const sid = state.sessionId;
    if (sid) {
      fetch(`${apiBasePath}/chat/messages?sessionId=${encodeURIComponent(sid)}`, { method: 'DELETE', credentials: 'include' }).catch(() => {});
    }

    setState(prev => ({
      ...prev,
      messages: [],
      error: null,
    }));
  }, [apiBasePath, clearDebugEvents, state.sessionId]);

  // Reset session
  const resetSession = useCallback(() => {
    // Cancel any in-flight stream so we don't append into a new draft session.
    abortReasonRef.current = 'reset_session';
    abortControllerRef.current?.abort();
    clearDebugEvents();
    const nextSid = (typeof crypto !== 'undefined' && 'randomUUID' in crypto)
      ? crypto.randomUUID()
      : `session_${Date.now()}_${Math.random().toString(16).slice(2)}`;
    try { window.localStorage.setItem(STORAGE_SESSION_ID, nextSid); } catch {}

    const nextState: ChatState = {
      messages: [],
      isLoading: false,
      sessionId: nextSid,
      guid: null,
      error: null,
    };
    stateRef.current = nextState;
    setState(nextState);
  }, [clearDebugEvents]);

  // Hydrate from a stored/local conversation snapshot
  const hydrateConversation = useCallback((payload: {
    sessionId: string | null;
    guid: string | null;
    messages: Message[];
    debug?: any;
  }) => {
    const before = stateRef.current;
    const hadAbortController = Boolean(abortControllerRef.current);
    const alreadyAborted = abortControllerRef.current?.signal?.aborted ?? false;
    const prevRequestStartedAt = requestStartedAtIsoRef.current;

    abortReasonRef.current = 'hydrate_conversation';

    // Treat debug stream as per-conversation/session to avoid mixing traces across history selection.
    // IMPORTANT: Clear first, then emit a "client_hydrate" event so the user can see *why* hydration happened.
    clearDebugEvents();
    pushDebugEvent('client_hydrate', {
      caller: payload?.debug?.caller,
      debug: payload?.debug,
      before: {
        isLoading: before.isLoading,
        sessionId: before.sessionId,
        guid: before.guid,
        messagesLen: before.messages?.length ?? 0,
        prevRequestStartedAt,
      },
      after: {
        sessionId: payload.sessionId ?? null,
        guid: payload.guid ?? null,
        messagesLen: payload.messages?.length ?? 0,
      },
      abort: {
        reason: 'hydrate_conversation',
        hadAbortController,
        alreadyAborted,
      },
    });

    // Abort after the debug event so we can always see the hydration reason, even if the stream aborts immediately.
    abortControllerRef.current?.abort();

    setState(prev => ({
      ...prev,
      messages: payload.messages || [],
      isLoading: false,
      sessionId: payload.sessionId ?? null,
      guid: payload.guid ?? null,
      error: null,
      errorDetails: null,
    }));
  }, [clearDebugEvents, pushDebugEvent]);

  return {
    messages: state.messages,
    isLoading: state.isLoading,
    sessionId: state.sessionId,
    guid: state.guid,
    error: state.error,
    errorDetails: state.errorDetails ?? null,
    tools,
    memoryEnabled,
    setMemoryEnabled,
    sendMessage,
    stopStreaming,
    clearChat,
    resetSession,
    hydrateConversation,
    loadTools,
    debugEvents,
    rawSseEvents,
    rawSseDropped: rawSseDroppedRef.current,
    rawSseStored: rawSseStoredRef.current,
    getRawSseEventData,
    clearDebugEvents,
  };
}
