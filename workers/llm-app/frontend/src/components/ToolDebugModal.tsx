import { useEffect, useMemo, useRef, useState } from 'react';
import type { ModalState } from '../context/ModalContext';
import { StackModalShell } from './modals';
import { useModal } from './modals';
import { useI18n } from '../hooks/useI18n';

export function ToolDebugModal({ modal }: { modal: ModalState }) {
  const { isDarkMode, closeAll } = useModal();
  const { t } = useI18n();
  const toolFromProps = modal.props?.tool as any;
  const toolsFromProps = (modal.props?.tools as any[]) || null;
  const selectedToolIdFromProps = modal.props?.selectedToolId as string | undefined;
  const traceFromProps = modal.props?.trace as any;
  const live = (modal.props?.live as any) || null;

  const [liveTools, setLiveTools] = useState<any[] | null>(null);
  const [liveTrace, setLiveTrace] = useState<any | null>(null);

  // Live refresh loop for debug mode: lets the modal update while streaming continues.
  useEffect(() => {
    const getTools = typeof live?.getTools === 'function' ? live.getTools : null;
    const getTrace = typeof live?.getTrace === 'function' ? live.getTrace : null;
    if (!getTools && !getTrace) return;

    let cancelled = false;
    const tick = () => {
      if (cancelled) return;
      try {
        if (getTools) setLiveTools(getTools() || []);
      } catch {
        // ignore
      }
      try {
        if (getTrace) setLiveTrace(getTrace() || null);
      } catch {
        // ignore
      }
    };

    tick();
    const id = window.setInterval(tick, 350);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [live]);

  const tools: any[] = useMemo(() => {
    if (Array.isArray(liveTools) && liveTools.length > 0) return liveTools;
    if (Array.isArray(toolsFromProps) && toolsFromProps.length > 0) return toolsFromProps;
    if (toolFromProps) return [toolFromProps];
    return [];
  }, [liveTools, toolsFromProps, toolFromProps]);

  const [selectedToolId, setSelectedToolId] = useState<string | null>(() => {
    const initial = selectedToolIdFromProps || toolFromProps?.id || toolsFromProps?.[0]?.id || null;
    return initial ? String(initial) : null;
  });

  const effectiveTrace = liveTrace ?? traceFromProps;
  const hasTrace = Boolean(effectiveTrace && typeof effectiveTrace === 'object');
  const TRACE_ID = '__trace__';

  // Default to Trace when available (even during live streaming).
  const didAutoSelectTraceRef = useRef(false);
  useEffect(() => {
    if (!hasTrace) return;
    if (didAutoSelectTraceRef.current) return;
    didAutoSelectTraceRef.current = true;
    setSelectedToolId(TRACE_ID);
  }, [hasTrace]);

  const tool = useMemo(() => {
    if (!tools || tools.length === 0) return null;
    if (hasTrace && selectedToolId === TRACE_ID) return null;
    if (!selectedToolId) return tools[0];
    return tools.find((t) => String(t?.id) === String(selectedToolId)) || tools[0];
  }, [tools, selectedToolId, hasTrace]);

  const traceSegments = useMemo(() => {
    if (!hasTrace) return null;

    const requestId = String(effectiveTrace?.requestId || '');
    const points = Array.isArray(effectiveTrace?.tracePoints) ? effectiveTrace.tracePoints : [];

    const parseMs = (iso: string | undefined) => {
      if (!iso) return undefined;
      const t = new Date(iso).getTime();
      return Number.isFinite(t) ? t : undefined;
    };

    const first = (type: string, phase: string, iter?: number) =>
      points.find((p: any) =>
        p?.type === type &&
        p?.phase === phase &&
        (iter == null ? true : Number(p?.iteration) === Number(iter))
      );

    const uniqBy = <T,>(arr: T[], key: (x: T) => string) => {
      const seen = new Set<string>();
      const out: T[] = [];
      for (const x of arr) {
        const k = key(x);
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(x);
      }
      return out;
    };

    const uiSubmit = first('ui_trace', 'ui_submit');
    const serverReceived = first('trace', 'server_received');
    const uiDone = first('ui_trace', 'ui_done_received');
    const uiRender = first('ui_trace', 'ui_render_complete');

    const browserToWorkerMs = (() => {
      const a = parseMs(uiSubmit?.ts);
      const b = parseMs(serverReceived?.ts);
      if (a == null || b == null) return null;
      return Math.max(0, b - a);
    })();

    const uiRenderMs = (() => {
      const a = parseMs(uiDone?.ts);
      const b = parseMs(uiRender?.ts);
      if (a == null || b == null) return null;
      return Math.max(0, b - a);
    })();

    // OpenAI segments by iteration: prefer server 'at' timestamps for duration.
    const openaiIters = uniqBy(
      points.filter((p: any) => p?.type === 'trace' && p?.phase === 'openai_request_start' && p?.iteration != null),
      (p: any) => String(p.iteration)
    )
      .map((p: any) => Number(p.iteration))
      .filter((n) => Number.isFinite(n))
      .sort((a, b) => a - b);

    const openaiSegments = openaiIters.map((iter) => {
      const start = first('trace', 'openai_request_start', iter);
      const end = first('trace', 'openai_stream_end', iter);
      const hasToolCall = Boolean(first('trace', 'openai_first_tool_call', iter));
      const startMs = parseMs(start?.at || start?.ts);
      const endMs = parseMs(end?.at || end?.ts);
      const ms = (startMs != null && endMs != null) ? Math.max(0, endMs - startMs) : null;
      // Labeling: iterations that produce tool calls are "Thinking"; the final iteration (no tool call) is "Answering".
      const label = hasToolCall ? t('debug.gpt_thinking') : t('debug.gpt_answering');
      return { label, durationMs: ms, iteration: iter, kind: 'gpt' as const };
    }).filter((s) => s.durationMs != null) as Array<{ label: string; durationMs: number; iteration: number; kind: 'gpt' }>;

    // Tool segments from the *live* tool invocation list (has startedAt/completedAt).
    const toolSegments = (tools || [])
      .filter((t: any) => t?.startedAt && t?.completedAt)
      .slice()
      .sort((a: any, b: any) => (parseMs(a.startedAt) ?? 0) - (parseMs(b.startedAt) ?? 0))
      .map((t: any) => {
        const startMs = parseMs(t.startedAt);
        const endMs = parseMs(t.completedAt);
        const ms = (startMs != null && endMs != null) ? Math.max(0, endMs - startMs) : 0;
        return { label: `MCP: ${String(t?.name || 'tool')}`, durationMs: ms, kind: 'mcp' as const, toolId: String(t?.id || '') };
      });

    // Merge OpenAI + Tools as a real timeline (absolute positioning).
    const openaiStarts = openaiIters.map((iter) => {
      const start = first('trace', 'openai_request_start', iter);
      const ms = parseMs(start?.at || start?.ts);
      return { iter, ms };
    });
    const openaiByIter = new Map<number, { label: string; durationMs: number; iteration: number; kind: 'gpt' }>(
      openaiIters.map((iter, idx) => [iter, openaiSegments[idx]]).filter((x) => Boolean(x[1]))
    );

    const timelineItems: Array<{
      startMs: number;
      endMs: number;
      label: string;
      durationMs: number;
      kind: 'ui' | 'gpt' | 'mcp';
      iteration?: number;
      toolId?: string;
    }> = [];

    // UI segments
    const uiStartMs = parseMs(uiSubmit?.ts);
    const serverReceivedMs = parseMs(serverReceived?.at || serverReceived?.ts);
    const uiDoneMs = parseMs(uiDone?.ts);
    const uiRenderMsAbs = parseMs(uiRender?.ts);
    if (uiStartMs != null && serverReceivedMs != null && serverReceivedMs >= uiStartMs) {
      timelineItems.push({
        startMs: uiStartMs,
        endMs: serverReceivedMs,
        label: t('debug.browser_to_worker'),
        durationMs: Math.max(0, serverReceivedMs - uiStartMs),
        kind: 'ui',
      });
    }
    if (uiDoneMs != null && uiRenderMsAbs != null && uiRenderMsAbs >= uiDoneMs) {
      timelineItems.push({
        startMs: uiDoneMs,
        endMs: uiRenderMsAbs,
        label: t('debug.render'),
        durationMs: Math.max(0, uiRenderMsAbs - uiDoneMs),
        kind: 'ui',
      });
    }

    for (const { iter, ms } of openaiStarts) {
      const seg = openaiByIter.get(iter);
      if (!seg || ms == null) continue;
      timelineItems.push({
        startMs: ms,
        endMs: ms + Math.max(0, seg.durationMs),
        label: seg.label,
        durationMs: Math.max(0, seg.durationMs),
        kind: 'gpt',
        iteration: iter,
      });
    }
    for (const t of (tools || []).filter((x: any) => x?.startedAt && x?.completedAt)) {
      const startMs = parseMs(t.startedAt);
      if (startMs == null) continue;
      const endMs = parseMs(t.completedAt);
      if (endMs == null) continue;
      timelineItems.push({
        startMs,
        endMs,
        label: `MCP: ${String(t?.name || 'tool')}`,
        durationMs: Math.max(0, endMs - startMs),
        kind: 'mcp',
        toolId: String(t?.id || ''),
      });
    }
    timelineItems.sort((a, b) => a.startMs - b.startMs);

    const minStart = Math.min(...timelineItems.map((x) => x.startMs));
    const maxEnd = Math.max(...timelineItems.map((x) => x.endMs));
    const totalMs = Math.max(0, maxEnd - minStart);
    return { requestId, totalMs, baseStartMs: minStart, items: timelineItems };
  }, [hasTrace, effectiveTrace, tools]);

  const jumpToToolForTraceSegment = useMemo(() => {
    const parseMs = (iso: string | undefined) => {
      if (!iso) return undefined;
      const t = new Date(iso).getTime();
      return Number.isFinite(t) ? t : undefined;
    };

    const points = Array.isArray(effectiveTrace?.tracePoints) ? effectiveTrace.tracePoints : [];
    const toolInvs: any[] = Array.isArray(tools) ? tools : [];

    const first = (type: string, phase: string, iter?: number) =>
      points.find((p: any) =>
        p?.type === type &&
        p?.phase === phase &&
        (iter == null ? true : Number(p?.iteration) === Number(iter))
      );

    const pickFirstToolInWindow = (startMs: number, endMs?: number) => {
      const start = Number(startMs);
      const end = endMs != null && Number.isFinite(endMs) ? Number(endMs) : undefined;
      const candidates = toolInvs
        .map((t) => ({ t, ms: parseMs(t?.startedAt) }))
        .filter((x) => x.ms != null && x.ms >= start - 250 && (end == null ? true : x.ms <= end + 250))
        .sort((a, b) => (a.ms as number) - (b.ms as number));
      return candidates[0]?.t ?? null;
    };

    const findToolForIteration = (iter: number) => {
      // Prefer client-captured `ts` for correlation because tool startedAt/completedAt are client timestamps too.
      const batchStart = first('trace', 'tool_batch_start', iter);
      const batchEnd = first('trace', 'tool_batch_end', iter);
      const batchStartMs = parseMs(batchStart?.ts || batchStart?.at);
      const batchEndMs = parseMs(batchEnd?.ts || batchEnd?.at);
      if (batchStartMs != null) {
        const hit = pickFirstToolInWindow(batchStartMs, batchEndMs);
        if (hit) return hit;
      }

      // Fallback: start at first tool-call marker for that iter and pick the next tool invocation.
      const toolCall = first('trace', 'openai_first_tool_call', iter);
      const toolCallMs = parseMs(toolCall?.ts || toolCall?.at);
      if (toolCallMs != null) {
        const hit = pickFirstToolInWindow(toolCallMs, batchEndMs);
        if (hit) return hit;
      }

      return null;
    };

    return (seg: any) => {
      if (!seg) return;
      if (seg.kind === 'mcp' && seg.toolId) {
        const id = String(seg.toolId);
        if (id) setSelectedToolId(id);
        return;
      }
      if (seg.kind === 'gpt' && seg.iteration != null) {
        const iter = Number(seg.iteration);
        if (!Number.isFinite(iter)) return;
        const tool = findToolForIteration(iter);
        const id = tool?.id ? String(tool.id) : '';
        if (id) setSelectedToolId(id);
      }
    };
  }, [effectiveTrace, tools]);

  type ExportFormat = 'json' | 'csv';

  function toCsv(rows: string[][]): string {
    const escapeCell = (value: string) => {
      const v = value ?? '';
      const needsQuotes = /[",\n\r]/.test(v) || /^\s|\s$/.test(v);
      const escaped = v.replace(/"/g, '""');
      return needsQuotes ? `"${escaped}"` : escaped;
    };
    return rows.map((r) => r.map((c) => escapeCell(String(c ?? ''))).join(',')).join('\n');
  }

  function makeUniqueHeaderKeys(header: string[]): string[] {
    const seen = new Map<string, number>();
    return header.map((h, idx) => {
      const base = (h || `col_${idx + 1}`).trim() || `col_${idx + 1}`;
      const key = base.replace(/\s+/g, ' ').trim();
      const count = seen.get(key) ?? 0;
      seen.set(key, count + 1);
      return count === 0 ? key : `${key}_${count + 1}`;
    });
  }

  function tabularFromUnknown(input: unknown): { header: string[]; rows: string[][] } | null {
    if (!input) return null;

    // Common case: array of objects (records)
    if (Array.isArray(input) && input.length > 0 && input.every((x) => x && typeof x === 'object' && !Array.isArray(x))) {
      const objs = input as Array<Record<string, unknown>>;
      const header = Array.from(new Set(objs.flatMap((o) => Object.keys(o)))).slice(0, 50);
      const keys = makeUniqueHeaderKeys(header);
      const rows = objs.slice(0, 5000).map((o) => keys.map((k) => String((o as any)[k] ?? '')));
      return { header: keys, rows };
    }

    // If the payload already contains "rows" in a record-array form.
    if (typeof input === 'object' && input && Array.isArray((input as any).rows)) {
      const rowsObj = (input as any).rows;
      if (Array.isArray(rowsObj) && rowsObj.length > 0 && rowsObj.every((x: any) => x && typeof x === 'object' && !Array.isArray(x))) {
        const objs = rowsObj as Array<Record<string, unknown>>;
        const header = Array.from(new Set(objs.flatMap((o) => Object.keys(o)))).slice(0, 50);
        const keys = makeUniqueHeaderKeys(header);
        const rows = objs.slice(0, 5000).map((o) => keys.map((k) => String((o as any)[k] ?? '')));
        return { header: keys, rows };
      }
    }

    return null;
  }

  const [format, setFormat] = useState<ExportFormat>('json');
  const [copiedAt, setCopiedAt] = useState<number | null>(null);
  const [hoveredTrace, setHoveredTrace] = useState<null | {
    label: string;
    kind: 'ui' | 'gpt' | 'mcp';
    durationMs: number;
    startOffsetMs: number;
    endOffsetMs: number;
    pct: number;
    startPct: number;
    endPct: number;
  }>(null);
  const [hoveredAt, setHoveredAt] = useState<null | { x: number; y: number }>(null);

  const formatDurationHuman = (ms: number) => {
    const m = Math.max(0, Number(ms) || 0);
    if (m < 1000) return `${Math.round(m)} ms`;
    const s = m / 1000;
    if (s < 60) return `${s < 10 ? s.toFixed(2) : s.toFixed(1)} sec`;
    const minutes = Math.floor(s / 60);
    const seconds = Math.round(s % 60);
    return `${minutes}m ${seconds}s`;
  };

  const humanizeHovered = (h: NonNullable<typeof hoveredTrace>) => {
    const raw = String(h.label || '');
    const label = raw.replace(/^UI:\s*/i, '').replace(/^GPT:\s*/i, '').replace(/^MCP:\s*/i, '');
    const dur = formatDurationHuman(h.durationMs);
    if (h.kind === 'mcp') {
      return {
        title: label ? `Tool ran: ${label}` : 'Tool ran',
        prefix: 'The MCP server tool took ',
        duration: dur,
        suffix: ' to run and return results to GPT.',
      };
    }
    if (h.kind === 'gpt') {
      const isThinking = /thinking/i.test(raw);
      return {
        title: isThinking ? 'AI was thinking' : 'AI was answering',
        prefix: 'GPT took ',
        duration: dur,
        suffix: isThinking
          ? ' to analyze and decide what to do next.'
          : ' to generate the final response.',
      };
    }
    // ui
    if (/browser/i.test(raw)) {
      return { title: 'Request sent', prefix: 'It took ', duration: dur, suffix: ' for your message to reach the server.' };
    }
    if (/render/i.test(raw)) {
      return { title: 'UI updated', prefix: 'It took ', duration: dur, suffix: ' for the UI to display the response.' };
    }
    return { title: 'UI step', prefix: 'This step took ', duration: dur, suffix: '.' };
  };

  const pctBarColor = (h: NonNullable<typeof hoveredTrace>) => {
    const raw = String(h.label || '');
    if (h.kind === 'mcp') return 'bg-indigo-600';
    if (h.kind === 'gpt') return /thinking/i.test(raw) ? 'bg-amber-500' : 'bg-emerald-500';
    return 'bg-slate-950';
  };

  const csvAvailable = useMemo(() => {
    if (!tool) return false;
    return tabularFromUnknown(tool.result) != null;
  }, [tool]);

  // If CSV isn't available for this tool output, behave as JSON-only and hide CSV option.
  const effectiveFormat: ExportFormat = (!csvAvailable && format === 'csv') ? 'json' : format;

  const exportPayload = useMemo(() => {
    if (!tool) return null;
    if (tool.error) return { kind: 'text' as const, text: String(tool.error) };
    if (effectiveFormat === 'json') {
      const raw = tool.result === undefined ? null : tool.result;
      const text = typeof raw === 'string' ? raw : JSON.stringify(raw, null, 2);
      return { kind: 'text' as const, text: text ?? '' };
    }
    // csv
    const tab = tabularFromUnknown(tool.result);
    if (!tab) return { kind: 'csv_unavailable' as const, text: '' };
    return { kind: 'text' as const, text: toCsv([tab.header, ...tab.rows]) };
  }, [tool, effectiveFormat]);

  const downloadName = useMemo(() => {
    const base = String(tool?.name || 'tool')
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 60) || 'tool';
    return `${base}.${effectiveFormat}`;
  }, [tool?.name, effectiveFormat]);

  return (
    <StackModalShell
      modal={modal}
      maxWidthClass="max-w-7xl"
      hideHeader
    >
      <div className={`h-full min-h-0 w-full flex flex-col agent-modal--brand ${isDarkMode ? 'text-white' : 'text-gray-900'}`}>
        {/* Full-width header (single header for the whole lightbox) */}
        <div className={`px-6 py-5 border-b flex items-center justify-between gap-4 ${isDarkMode ? 'border-slate-800 bg-slate-900/60' : 'border-gray-200 bg-white'}`}>
          <div className="flex items-center gap-4 min-w-0">
            <div className={`w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 ${isDarkMode ? 'bg-indigo-500/20 text-indigo-400 border border-indigo-500/30' : 'bg-indigo-50 text-indigo-600 border border-indigo-100'}`}>
              <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M22 12h-4l-3 9L9 3l-3 9H2"/>
              </svg>
            </div>
            <div className="min-w-0">
              <div className={`text-[10px] font-extrabold uppercase tracking-[0.15em] ${isDarkMode ? 'text-slate-500' : 'text-gray-400'}`}>
                Tool Inspector & Trace
              </div>
              <div className={`text-lg font-extrabold truncate tracking-tight ${isDarkMode ? 'text-white' : 'text-gray-900'}`}>
                {String(tool?.name || modal.title || 'Tool')}
                {tool?.id ? <span className={`ml-2 text-xs font-mono font-medium opacity-40`}>#{String(tool.id).slice(0, 8)}</span> : null}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3 flex-shrink-0">
            {tool?.status ? (
              <span className={`text-[10px] font-black uppercase px-2.5 py-1 rounded-lg tracking-wider border ${
                tool.status === 'error'
                  ? (isDarkMode ? 'bg-red-500/15 text-red-400 border-red-500/30' : 'bg-red-50 text-red-700 border-red-200')
                  : tool.status === 'completed'
                    ? (isDarkMode ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30' : 'bg-emerald-50 text-emerald-700 border-emerald-200')
                    : (isDarkMode ? 'bg-indigo-500/15 text-indigo-400 border-indigo-500/30' : 'bg-indigo-50 text-indigo-700 border-indigo-200')
              }`}>
                {String(tool.status)}
              </span>
            ) : null}

            {/* Single "pill" control: JSON | (CSV when supported) | copy | download (uniform height) */}
            <div
              className={[
                'inline-flex items-center h-[38px] rounded-xl border p-[4px] gap-[4px]',
                isDarkMode ? 'border-slate-700 bg-slate-800/60' : 'border-gray-200 bg-gray-50',
              ].join(' ')}
            >
              <button
                type="button"
                onClick={() => setFormat('json')}
                className={[
                  'h-[30px] px-4 rounded-lg text-xs font-bold transition-all',
                  effectiveFormat === 'json'
                    ? (isDarkMode
                      ? 'bg-slate-700 text-white shadow-sm'
                      : 'bg-white text-gray-900 shadow-sm border border-gray-200')
                    : (isDarkMode ? 'text-slate-400 hover:text-slate-200' : 'text-gray-500 hover:text-gray-900'),
                ].join(' ')}
                title={t('debug.format_json')}
                aria-pressed={effectiveFormat === 'json'}
              >
                JSON
              </button>
              {csvAvailable ? (
                <button
                  type="button"
                  onClick={() => setFormat('csv')}
                  className={[
                    'h-[30px] px-4 rounded-lg text-xs font-bold transition-all',
                    effectiveFormat === 'csv'
                      ? (isDarkMode
                        ? 'bg-slate-700 text-white shadow-sm'
                        : 'bg-white text-gray-900 shadow-sm border border-gray-200')
                      : (isDarkMode ? 'text-slate-400 hover:text-slate-200' : 'text-gray-500 hover:text-gray-900'),
                  ].join(' ')}
                  title={t('debug.format_csv')}
                  aria-pressed={effectiveFormat === 'csv'}
                >
                  CSV
                </button>
              ) : null}

              <div className="w-px h-4 mx-1 bg-current opacity-10" />

              <div className="relative">
                <button
                  type="button"
                  onClick={async () => {
                    const text = exportPayload?.kind === 'text' ? exportPayload.text : '';
                    try {
                      await navigator.clipboard.writeText(text);
                      setCopiedAt(Date.now());
                      setTimeout(() => setCopiedAt(null), 900);
                    } catch {
                      const el = document.createElement('textarea');
                      el.value = text;
                      el.style.position = 'fixed';
                      el.style.left = '-9999px';
                      document.body.appendChild(el);
                      el.select();
                      document.execCommand('copy');
                      document.body.removeChild(el);
                      setCopiedAt(Date.now());
                      setTimeout(() => setCopiedAt(null), 900);
                    }
                  }}
                  title={t('debug.copy')}
                  aria-label={t('debug.copy')}
                  className={[
                    'h-[30px] w-[30px] rounded-lg flex items-center justify-center transition-all',
                    isDarkMode ? 'text-slate-400 hover:text-slate-200 hover:bg-slate-700/50' : 'text-gray-500 hover:text-gray-900 hover:bg-white',
                  ].join(' ')}
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
                  </svg>
                </button>
                <div
                  className={[
                    'pointer-events-none absolute left-1/2 top-full mt-2 -translate-x-1/2',
                    'text-[10px] font-bold px-2 py-1 rounded bg-gray-900 text-white',
                    copiedAt ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-1',
                    'transition-all duration-200',
                  ].join(' ')}
                  aria-hidden="true"
                >
                  COPIED
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  const text = exportPayload?.kind === 'text' ? exportPayload.text : '';
                    const mime = effectiveFormat === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8';
                  const blob = new Blob([text], { type: mime });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = downloadName;
                  document.body.appendChild(a);
                  a.click();
                  document.body.removeChild(a);
                  URL.revokeObjectURL(url);
                }}
                title={t('debug.download')}
                aria-label={t('debug.download')}
                className={[
                  'h-[30px] w-[30px] rounded-lg flex items-center justify-center transition-all',
                  isDarkMode ? 'text-slate-400 hover:text-slate-200 hover:bg-slate-700/50' : 'text-gray-500 hover:text-gray-900 hover:bg-white',
                ].join(' ')}
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                  <polyline points="7 10 12 15 17 10"></polyline>
                  <line x1="12" y1="15" x2="12" y2="3"></line>
                </svg>
              </button>
            </div>

            <button
              type="button"
              onClick={closeAll}
              title={t('debug.close')}
              aria-label={t('debug.close')}
              className={`w-[38px] h-[38px] rounded-xl border flex items-center justify-center transition-all ${isDarkMode ? 'bg-slate-800 border-slate-700 text-slate-200 hover:bg-red-500/20 hover:text-red-400 hover:border-red-500/30' : 'bg-gray-50 border-gray-200 text-gray-700 hover:bg-red-50 hover:text-red-600 hover:border-red-200'}`}
            >
              <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <line x1="18" y1="6" x2="6" y2="18"></line>
                <line x1="6" y1="6" x2="18" y2="18"></line>
              </svg>
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 w-full flex">
          {/* Left nav: tool list */}
          <aside
            className={[
              'relative group flex-shrink-0 min-h-0 flex flex-col border-r transition-all',
              'w-[72px] lg:w-[300px]',
              isDarkMode ? 'border-slate-800 bg-slate-950/60' : 'border-gray-200 bg-gray-50/30',
            ].join(' ')}
          >
            {/* Desktop / wide: full tool list */}
            <div className="hidden lg:block flex-1 min-h-0 overflow-auto modal-scroll p-4 space-y-2">
              <div className={`px-2 pb-2 text-[10px] font-black uppercase tracking-[0.2em] ${isDarkMode ? 'text-slate-600' : 'text-gray-400'}`}>
                Session History
              </div>
              {hasTrace ? (
                <button
                  key={TRACE_ID}
                  type="button"
                  onClick={() => setSelectedToolId(TRACE_ID)}
                  className={[
                    'w-full text-left rounded-xl border p-3 transition-all',
                    selectedToolId === TRACE_ID
                      ? (isDarkMode ? 'bg-indigo-500/10 border-indigo-500/40 ring-1 ring-indigo-500/40' : 'bg-white border-indigo-200 shadow-sm ring-1 ring-indigo-100')
                      : (isDarkMode ? 'bg-transparent border-transparent hover:bg-slate-900/60 hover:border-slate-800' : 'bg-transparent border-transparent hover:bg-white hover:border-gray-200'),
                  ].join(' ')}
                >
                  <div className="flex items-center gap-3">
                    <div className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 ${selectedToolId === TRACE_ID ? 'bg-indigo-500 text-white' : (isDarkMode ? 'bg-slate-800 text-slate-400' : 'bg-gray-100 text-gray-500')}`}>
                      <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M22 12h-4l-3 9L9 3l-3 9H2"/>
                      </svg>
                    </div>
                    <div className="min-w-0">
                      <div className={`text-xs font-bold ${selectedToolId === TRACE_ID ? (isDarkMode ? 'text-white' : 'text-indigo-950') : (isDarkMode ? 'text-slate-300' : 'text-gray-700')}`}>
                        Performance Trace
                      </div>
                      <div className={`text-[9px] font-mono opacity-50 truncate`}>
                        {String(effectiveTrace?.requestId || '').slice(0, 16)}…
                      </div>
                    </div>
                  </div>
                </button>
              ) : null}

              <div className="h-px bg-current opacity-5 my-4" />

              {tools.map((t) => {
                const isSelected = String(t?.id) === String(selectedToolId);
                const status = String(t?.status || '');
                const statusColor =
                  status === 'error' ? 'text-red-500' :
                  status === 'completed' ? 'text-emerald-500' :
                  status === 'running' ? 'text-indigo-500' : 'text-slate-400';

                return (
                  <button
                    key={String(t?.id || t?.name)}
                    type="button"
                    onClick={() => setSelectedToolId(String(t?.id))}
                    className={[
                      'w-full text-left rounded-xl border p-3 transition-all group',
                      isSelected
                        ? (isDarkMode ? 'bg-slate-800 border-slate-700 shadow-lg' : 'bg-white border-gray-300 shadow-sm')
                        : (isDarkMode ? 'bg-transparent border-transparent hover:bg-slate-900/60 hover:border-slate-800' : 'bg-transparent border-transparent hover:bg-white hover:border-gray-200'),
                    ].join(' ')}
                  >
                    <div className="flex items-start gap-3">
                      <div className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 transition-colors ${isSelected ? 'bg-slate-900 text-white' : (isDarkMode ? 'bg-slate-800 text-slate-500 group-hover:text-slate-300' : 'bg-gray-100 text-gray-400 group-hover:text-gray-600')}`}>
                        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>
                        </svg>
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <div className={`text-xs font-bold truncate ${isSelected ? (isDarkMode ? 'text-white' : 'text-gray-950') : (isDarkMode ? 'text-slate-400' : 'text-gray-600')}`}>
                            {String(t?.name || 'Tool')}
                          </div>
                          {status ? (
                            <div className={`w-1.5 h-1.5 rounded-full ${status === 'running' ? 'bg-indigo-500 animate-pulse' : (status === 'error' ? 'bg-red-500' : 'bg-emerald-500')}`} />
                          ) : null}
                        </div>
                        <div className="flex items-center justify-between mt-1">
                          <div className={`text-[9px] font-mono opacity-40 truncate`}>
                            {t?.id ? String(t.id).slice(0, 12) : 'no-id'}…
                          </div>
                          {status && status !== 'running' && (
                            <span className={`text-[8px] font-black uppercase tracking-tight ${statusColor}`}>
                              {status}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Narrow: icon rail + hover flyout */}
            <div className="lg:hidden flex-1 min-h-0 overflow-auto modal-scroll p-2 flex flex-col items-center gap-2">
              {hasTrace ? (
                <button
                  type="button"
                  onClick={() => setSelectedToolId(TRACE_ID)}
                  className={[
                    'w-10 h-10 rounded-xl border flex items-center justify-center transition-all',
                    selectedToolId === TRACE_ID
                      ? (isDarkMode ? 'bg-indigo-500/15 border-indigo-500/40 text-indigo-200' : 'bg-white border-indigo-200 text-indigo-700')
                      : (isDarkMode ? 'bg-slate-900/40 border-slate-800 text-slate-400 hover:text-slate-200' : 'bg-white border-gray-200 text-gray-500'),
                  ].join(' ')}
                  title={t('debug.trace')}
                  aria-label={t('debug.trace')}
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M22 12h-4l-3 9L9 3l-3 9H2"/>
                  </svg>
                </button>
              ) : null}

              <div className={`w-10 h-px ${isDarkMode ? 'bg-slate-800' : 'bg-gray-200'}`} aria-hidden="true" />

              {tools.map((t) => {
                const isSelected = String(t?.id) === String(selectedToolId);
                const status = String(t?.status || '');
                const dot =
                  status === 'running' ? 'bg-indigo-500 animate-pulse' :
                  status === 'error' ? 'bg-red-500' :
                  status === 'completed' ? 'bg-emerald-500' : (isDarkMode ? 'bg-slate-700' : 'bg-gray-300');
                return (
                  <button
                    key={String(t?.id || t?.name)}
                    type="button"
                    onClick={() => setSelectedToolId(String(t?.id))}
                    className={[
                      'relative w-10 h-10 rounded-xl border flex items-center justify-center transition-all',
                      isSelected
                        ? (isDarkMode ? 'bg-slate-800 border-slate-700 text-white' : 'bg-white border-gray-300 text-gray-900')
                        : (isDarkMode ? 'bg-slate-900/40 border-slate-800 text-slate-400 hover:text-slate-200' : 'bg-white border-gray-200 text-gray-500'),
                    ].join(' ')}
                    title={String(t?.name || 'Tool')}
                    aria-label={String(t?.name || 'Tool')}
                  >
                    <span className={`absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full border ${dot} ${isDarkMode ? 'border-slate-950' : 'border-white'}`} />
                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>
                    </svg>
                  </button>
                );
              })}
            </div>

            <div className={`lg:hidden absolute left-full top-0 h-full w-[300px] border-r shadow-2xl opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto transition-opacity ${
              isDarkMode ? 'border-slate-800 bg-slate-950/95' : 'border-gray-200 bg-white'
            }`}>
              <div className="flex-1 min-h-0 overflow-auto modal-scroll p-4 space-y-2">
                <div className={`px-2 pb-2 text-[10px] font-black uppercase tracking-[0.2em] ${isDarkMode ? 'text-slate-600' : 'text-gray-400'}`}>
                  Session History
                </div>
                {hasTrace ? (
                  <button
                    key={TRACE_ID}
                    type="button"
                    onClick={() => setSelectedToolId(TRACE_ID)}
                    className={[
                      'w-full text-left rounded-xl border p-3 transition-all',
                      selectedToolId === TRACE_ID
                        ? (isDarkMode ? 'bg-indigo-500/10 border-indigo-500/40 ring-1 ring-indigo-500/40' : 'bg-white border-indigo-200 shadow-sm ring-1 ring-indigo-100')
                        : (isDarkMode ? 'bg-transparent border-transparent hover:bg-slate-900/60 hover:border-slate-800' : 'bg-transparent border-transparent hover:bg-gray-50 hover:border-gray-200'),
                    ].join(' ')}
                  >
                    <div className="flex items-center gap-3">
                      <div className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 ${selectedToolId === TRACE_ID ? 'bg-indigo-500 text-white' : (isDarkMode ? 'bg-slate-800 text-slate-400' : 'bg-gray-100 text-gray-500')}`}>
                        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M22 12h-4l-3 9L9 3l-3 9H2"/>
                        </svg>
                      </div>
                      <div className="min-w-0">
                        <div className={`text-xs font-bold ${selectedToolId === TRACE_ID ? (isDarkMode ? 'text-white' : 'text-indigo-950') : (isDarkMode ? 'text-slate-300' : 'text-gray-700')}`}>
                          Performance Trace
                        </div>
                        <div className={`text-[9px] font-mono opacity-50 truncate`}>
                          {String(effectiveTrace?.requestId || '').slice(0, 16)}…
                        </div>
                      </div>
                    </div>
                  </button>
                ) : null}

                <div className="h-px bg-current opacity-5 my-4" />

                {tools.map((t) => {
                  const isSelected = String(t?.id) === String(selectedToolId);
                  const status = String(t?.status || '');
                  const statusColor =
                    status === 'error' ? 'text-red-500' :
                    status === 'completed' ? 'text-emerald-500' :
                    status === 'running' ? 'text-indigo-500' : 'text-slate-400';

                  return (
                    <button
                      key={String(t?.id || t?.name)}
                      type="button"
                      onClick={() => setSelectedToolId(String(t?.id))}
                      className={[
                        'w-full text-left rounded-xl border p-3 transition-all group',
                        isSelected
                          ? (isDarkMode ? 'bg-slate-800 border-slate-700 shadow-lg' : 'bg-white border-gray-300 shadow-sm')
                          : (isDarkMode ? 'bg-transparent border-transparent hover:bg-slate-900/60 hover:border-slate-800' : 'bg-transparent border-transparent hover:bg-gray-50 hover:border-gray-200'),
                      ].join(' ')}
                    >
                      <div className="flex items-start gap-3">
                        <div className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 transition-colors ${isSelected ? 'bg-slate-900 text-white' : (isDarkMode ? 'bg-slate-800 text-slate-500 group-hover:text-slate-300' : 'bg-gray-100 text-gray-400 group-hover:text-gray-600')}`}>
                          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>
                          </svg>
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <div className={`text-xs font-bold truncate ${isSelected ? (isDarkMode ? 'text-white' : 'text-gray-950') : (isDarkMode ? 'text-slate-400' : 'text-gray-600')}`}>
                              {String(t?.name || 'Tool')}
                            </div>
                            {status ? (
                              <div className={`w-1.5 h-1.5 rounded-full ${status === 'running' ? 'bg-indigo-500 animate-pulse' : (status === 'error' ? 'bg-red-500' : 'bg-emerald-500')}`} />
                            ) : null}
                          </div>
                          <div className="flex items-center justify-between mt-1">
                            <div className={`text-[9px] font-mono opacity-40 truncate`}>
                              {t?.id ? String(t.id).slice(0, 12) : 'no-id'}…
                            </div>
                            {status && status !== 'running' && (
                              <span className={`text-[8px] font-black uppercase tracking-tight ${statusColor}`}>
                                {status}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </aside>


          {/* Right: selected tool details */}
          <section className="flex-1 min-w-0 min-h-0 flex flex-col">
            <div className="flex-1 min-h-0 p-4 overflow-auto modal-scroll">
            {hasTrace && selectedToolId === TRACE_ID ? (
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className={`text-[10px] font-black uppercase tracking-[0.2em] ${isDarkMode ? 'text-slate-500' : 'text-gray-400'}`}>
                      Trace timeline
                    </div>
                    <div className={`mt-1 text-xs ${isDarkMode ? 'text-slate-300/80' : 'text-gray-600'}`}>
                      Label · Timeline · Duration (real time, overlaps shown).
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      const points = Array.isArray(effectiveTrace?.tracePoints) ? effectiveTrace.tracePoints : [];
                      const normalized = points
                        .map((p: any) => ({
                          type: p.type,
                          ts: p.ts,
                          phase: p.phase,
                          ...(p.iteration != null ? { iteration: p.iteration } : {}),
                        }))
                        // de-dupe identical consecutive entries
                        .filter((p: any, idx: number, arr: any[]) => {
                          if (idx === 0) return true;
                          const prev = arr[idx - 1];
                          return !(prev.type === p.type && prev.ts === p.ts && prev.phase === p.phase && prev.iteration === p.iteration);
                        });
                      const text = JSON.stringify(normalized, null, 2);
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
                    }}
                    className={`h-[34px] px-3 rounded-xl text-xs font-semibold border ${
                      isDarkMode ? 'bg-slate-800 border-slate-700 text-slate-200 hover:bg-slate-700' : 'bg-gray-50 border-gray-200 text-gray-700 hover:bg-gray-100'
                    }`}
                    title={t('debug.copy_trace_points')}
                  >
                    {t('debug.copy_trace')}
                  </button>
                </div>

                <div className={`rounded-3xl border overflow-hidden ${isDarkMode ? 'border-slate-800 bg-slate-950/25' : 'border-gray-200 bg-white/80'}`}>
                  <div className="p-5 max-h-[70vh] overflow-auto modal-scroll">
                    {!traceSegments || !traceSegments.totalMs ? (
                      <div className={`text-sm ${isDarkMode ? 'text-slate-300' : 'text-gray-700'}`}>
                        Missing trace points for this exchange.
                      </div>
                    ) : (
                      <div className="relative">
                        {/* Timeline background grid lines (kept subtle; spans the whole chart area) */}
                        <div className="absolute inset-0 pointer-events-none left-[180px] right-[76px] top-0 bottom-8 flex justify-between">
                          {[0, 0.25, 0.5, 0.75, 1].map((p) => (
                            <div key={p} className={`w-px h-full ${isDarkMode ? 'bg-slate-800/25' : 'bg-gray-100'}`} />
                          ))}
                        </div>

                        <div className="grid grid-cols-[minmax(120px,180px)_1fr_76px] gap-x-3 gap-y-2 items-center">
                          {(() => {
                            const total = Math.max(1, traceSegments.totalMs);
                            const base = (traceSegments as any).baseStartMs as number;
                            return ((traceSegments as any).items || []).map((seg: any, idx: number) => {
                              const segMs = Math.max(0, Number(seg.durationMs) || 0);
                              const startOffsetMs = Math.max(0, Number(seg.startMs) - base);
                              const endOffsetMs = Math.max(startOffsetMs, Number(seg.endMs) - base);
                              const leftPct = (startOffsetMs / total) * 100;
                              const widthPct = (Math.max(0, endOffsetMs - startOffsetMs) / total) * 100;
                              const durSec = segMs / 1000;
                              const pct = (segMs / total) * 100;
                              const startPct = (startOffsetMs / total) * 100;
                              const endPct = (endOffsetMs / total) * 100;

                              const kind = String(seg.kind || '');
                              const label = String(seg.label || '');
                              const [prefixRaw, ...restParts] = label.split(':');
                              const prefix = restParts.length ? `${prefixRaw.trim()}:` : '';
                              const name = restParts.length ? restParts.join(':').trim() : label;

                              // Segment-specific styling (raised bars)
                              let segmentColor = isDarkMode ? 'bg-indigo-500/80' : 'bg-indigo-600';
                              let barShadow = isDarkMode ? 'shadow-[0_10px_26px_rgba(0,0,0,0.55)]' : 'shadow-[0_10px_26px_rgba(15,23,42,0.18)]';
                              let icon = null;
                              let barTextClass = 'text-white';

                              if (kind === 'gpt' && label.includes('Thinking')) {
                                segmentColor = isDarkMode ? 'bg-amber-500/85' : 'bg-amber-500';
                                icon = (
                                  <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                    <circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>
                                  </svg>
                                );
                              } else if (kind === 'gpt' && label.includes('Answering')) {
                                segmentColor = isDarkMode ? 'bg-emerald-500/85' : 'bg-emerald-500';
                                icon = (
                                  <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                    {/* Paper plane / send: clearer "answer delivered" */}
                                    <path d="M22 2 11 13" />
                                    <path d="M22 2 15 22 11 13 2 9 22 2Z" />
                                  </svg>
                                );
                              } else if (kind === 'mcp') {
                                segmentColor = isDarkMode ? 'bg-indigo-500/90' : 'bg-indigo-600';
                                icon = (
                                  <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                    <polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>
                                  </svg>
                                );
                              } else if (kind === 'ui') {
                                segmentColor = 'bg-slate-950';
                                barShadow = isDarkMode ? 'shadow-[0_10px_28px_rgba(0,0,0,0.75)]' : 'shadow-[0_10px_28px_rgba(0,0,0,0.35)]';
                                icon = (
                                  <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                    <rect width="20" height="16" x="2" y="4" rx="2"/><path d="M6 8h.01"/><path d="M10 8h.01"/><path d="M14 8h.01"/>
                                  </svg>
                                );
                              }

                              return (
                                <div key={`${label}-${idx}`} className="contents">
                                  {/* Label column */}
                                  <div className="min-w-0 flex items-center gap-2">
                                    <span className={`inline-flex items-center justify-center w-6 h-6 rounded-lg border ${isDarkMode ? 'border-slate-800 bg-slate-900/40 text-slate-300' : 'border-gray-200 bg-white text-gray-600'}`}>
                                      <span className="opacity-70 scale-[0.85]">{icon}</span>
                                    </span>
                                    <div className="min-w-0">
                                      <div className={`text-[11px] font-bold truncate ${isDarkMode ? 'text-slate-200' : 'text-gray-800'}`}>
                                        {prefix ? <span className={isDarkMode ? 'text-slate-500' : 'text-gray-400'}>{prefix} </span> : null}
                                        <span>{name}</span>
                                      </div>
                                      {/* iteration is internal; intentionally hidden */}
                                    </div>
                                  </div>

                                  {/* Timeline column */}
                                  <div className={`relative h-7 rounded-xl overflow-hidden ${isDarkMode ? 'bg-slate-950/25' : 'bg-gray-50/60'}`}>
                                    <div
                                      className={[
                                        'absolute top-1 bottom-1 rounded-lg flex items-center justify-center cursor-pointer',
                                        'transition-all hover:brightness-110',
                                        segmentColor,
                                        barShadow,
                                        barTextClass,
                                      ].join(' ')}
                                      style={{ left: `${Math.max(0, leftPct)}%`, width: `${Math.max(0.6, widthPct)}%`, minWidth: '28px' }}
                                      onClick={() => jumpToToolForTraceSegment(seg)}
                                      onMouseEnter={() => setHoveredTrace({
                                        label,
                                        kind: (kind === 'gpt' || kind === 'mcp' || kind === 'ui') ? (kind as any) : 'ui',
                                        durationMs: segMs,
                                        startOffsetMs,
                                        endOffsetMs,
                                        pct,
                                        startPct,
                                        endPct,
                                      })}
                                      onMouseMove={(e) => setHoveredAt({ x: e.clientX, y: e.clientY })}
                                      onMouseLeave={() => { setHoveredTrace(null); setHoveredAt(null); }}
                                    >
                                      <div className="absolute inset-0 bg-gradient-to-b from-white/45 to-transparent opacity-40" />
                                      <div className="relative opacity-95 scale-75">
                                        {icon}
                                      </div>
                                    </div>
                                  </div>

                                  {/* Duration column */}
                                  <div className={`text-right text-[10px] font-mono ${isDarkMode ? 'text-slate-400' : 'text-gray-400'}`}>
                                    {durSec >= 10 ? durSec.toFixed(1) : durSec.toFixed(2)}s
                                  </div>
                                </div>
                              );
                            });
                          })()}

                          {/* Timeline scale (only for the gantt column) */}
                          <div className="col-start-1 col-end-2" />
                          <div className={`col-start-2 col-end-3 pt-3 flex justify-between text-[9px] font-mono ${isDarkMode ? 'text-slate-500' : 'text-gray-400'}`}>
                            <span>0s</span>
                            <span>{((traceSegments.totalMs / 2) / 1000).toFixed(2)}s</span>
                            <span>{(traceSegments.totalMs / 1000).toFixed(2)}s</span>
                          </div>
                          <div className="col-start-3 col-end-4" />
                        </div>

                        {/* Hover details (single panel; avoids overlapping bars) */}
                        {hoveredTrace && hoveredAt ? (
                          (() => {
                            const { title, prefix, duration, suffix } = humanizeHovered(hoveredTrace);
                            const barColor = pctBarColor(hoveredTrace);
                            const TOOLTIP_W = 360;
                            const TOOLTIP_H = 128;
                            const pad = 12;
                            const left = Math.min(window.innerWidth - TOOLTIP_W - pad, hoveredAt.x + 14);
                            const top = Math.min(window.innerHeight - TOOLTIP_H - pad, hoveredAt.y + 14);
                            return (
                              <div
                                className={`fixed z-[200] w-[360px] rounded-2xl border px-3 py-2 text-xs shadow-2xl pointer-events-none ${
                                  isDarkMode ? 'bg-slate-950/92 border-slate-800 text-slate-100' : 'bg-white border-gray-200 text-gray-900'
                                }`}
                                style={{ left: Math.max(pad, left), top: Math.max(pad, top) }}
                              >
                                <div className="font-extrabold leading-tight">{title}</div>
                                <div className={`${isDarkMode ? 'text-slate-300' : 'text-gray-600'} text-[11px] leading-snug`}>
                                  {prefix}
                                  <span className={`font-extrabold ${isDarkMode ? 'text-white' : 'text-gray-950'}`}>{duration}</span>
                                  {suffix}
                                </div>
                                <div className="mt-2">
                                  <div className={`flex items-center justify-between text-[10px] ${isDarkMode ? 'text-slate-400' : 'text-gray-500'}`}>
                                    <span>{t('debug.share_of_total_time')}</span>
                                    <span className="font-mono">{hoveredTrace.pct.toFixed(1)}%</span>
                                  </div>
                                  <div className={`mt-1 h-2 rounded-full overflow-hidden relative ${isDarkMode ? 'bg-slate-800/70' : 'bg-gray-100'}`}>
                                    <div
                                      className={`absolute top-0 bottom-0 ${barColor}`}
                                      style={{
                                        left: `${Math.max(0, Math.min(100, hoveredTrace.startPct))}%`,
                                        width: `${Math.max(0, Math.min(100, hoveredTrace.endPct) - Math.max(0, Math.min(100, hoveredTrace.startPct)))}%`,
                                      }}
                                    />
                                  </div>
                                </div>
                              </div>
                            );
                          })()
                        ) : null}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ) : !tool ? (
              <div className={`flex flex-col items-center justify-center h-full opacity-40 ${isDarkMode ? 'text-slate-300' : 'text-gray-700'}`}>
                <svg className="w-12 h-12 mb-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 1 1-7.6-7.6 8.38 8.38 0 0 1 3.8.9L21 3.5"/>
                </svg>
                <div className="text-sm font-bold uppercase tracking-widest">{t('debug.missing_tool_payload')}</div>
              </div>
            ) : (
              <div className="flex flex-col gap-5">
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                  <div className={`rounded-3xl border overflow-hidden transition-all ${isDarkMode ? 'bg-slate-900/40 border-slate-800 hover:border-slate-700' : 'bg-white border-gray-200 hover:border-gray-300 shadow-sm'}`}>
                    <div className={`px-6 py-4 border-b flex items-center justify-between ${isDarkMode ? 'border-slate-800 bg-slate-800/20' : 'border-gray-100 bg-gray-50/50'}`}>
                      <div className="flex items-center gap-2">
                        <div className={`w-2 h-2 rounded-full ${isDarkMode ? 'bg-indigo-500' : 'bg-indigo-600'}`} />
                        <div className={`text-[10px] font-black uppercase tracking-[0.2em] ${isDarkMode ? 'text-slate-400' : 'text-gray-500'}`}>
                          Arguments
                        </div>
                      </div>
                      <button
                        onClick={async () => {
                          const text = JSON.stringify(tool.arguments ?? {}, null, 2);
                          await navigator.clipboard.writeText(text);
                        }}
                        className={`text-[9px] font-black uppercase px-2 py-1 rounded-md transition-colors ${isDarkMode ? 'hover:bg-slate-800 text-slate-500 hover:text-slate-300' : 'hover:bg-gray-100 text-gray-400 hover:text-gray-900'}`}
                      >
                        Copy
                      </button>
                    </div>
                    <pre className={`p-6 text-xs font-mono whitespace-pre-wrap break-words leading-relaxed ${isDarkMode ? 'text-indigo-200/80' : 'text-slate-700'}`}>
                      {JSON.stringify(tool.arguments ?? {}, null, 2)}
                    </pre>
                  </div>

                  <div className={`rounded-3xl border overflow-hidden transition-all ${isDarkMode ? 'bg-slate-900/40 border-slate-800 hover:border-slate-700' : 'bg-white border-gray-200 hover:border-gray-300 shadow-sm'}`}>
                    <div className={`px-6 py-4 border-b flex items-center justify-between ${isDarkMode ? 'border-slate-800 bg-slate-800/20' : 'border-gray-100 bg-gray-50/50'}`}>
                      <div className="flex items-center gap-2">
                        <div className={`w-2 h-2 rounded-full ${tool.error ? 'bg-red-500' : (isDarkMode ? 'bg-emerald-500' : 'bg-emerald-600')}`} />
                        <div className={`text-[10px] font-black uppercase tracking-[0.2em] ${isDarkMode ? 'text-slate-400' : 'text-gray-500'}`}>
                          Result
                        </div>
                      </div>
                      <button
                        onClick={async () => {
                          const text = exportPayload?.kind === 'text' ? exportPayload.text : '';
                          await navigator.clipboard.writeText(text);
                        }}
                        className={`text-[9px] font-black uppercase px-2 py-1 rounded-md transition-colors ${isDarkMode ? 'hover:bg-slate-800 text-slate-500 hover:text-slate-300' : 'hover:bg-gray-100 text-gray-400 hover:text-gray-900'}`}
                      >
                        Copy
                      </button>
                    </div>

                    {effectiveFormat === 'csv' && exportPayload?.kind === 'csv_unavailable' ? (
                      <div className={`p-8 text-center ${isDarkMode ? 'text-slate-400' : 'text-gray-500'}`}>
                        <div className="text-sm font-medium mb-1">{t('debug.csv_unavailable_title')}</div>
                        <div className="text-[10px]">{t('debug.csv_unavailable_body')}</div>
                      </div>
                    ) : (
                      <pre className={`p-6 text-xs font-mono whitespace-pre-wrap break-words leading-relaxed ${isDarkMode ? 'text-emerald-200/80' : 'text-slate-700'}`}>
                        {exportPayload?.kind === 'text' ? exportPayload.text : '—'}
                      </pre>
                    )}
                  </div>
                </div>
              </div>
            )}

          </div>
          </section>
        </div>
      </div>
    </StackModalShell>
  );
}


