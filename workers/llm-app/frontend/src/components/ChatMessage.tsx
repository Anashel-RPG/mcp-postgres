import { useEffect, useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import type { Message } from '../hooks/useChat';
import { buildMarkdownComponents, extractGlossaryTermsFromText, renderInlineMarkdownWithSmartTags, useUserTimeZone } from './markdown/smartMarkdown';
import { getColumnGlossaryTerms } from '../config/columnGlossary';
import { SmartTable } from './markdown/SmartTable';
import { ChatRenderProvider } from '../context/ChatRenderContext';
import { sanitizeMarkdown } from '../utils/sanitize';
import { useStreamingMode } from '../context/StreamingModeContext';
import { useI18n } from '../hooks/useI18n';

interface ChatMessageProps {
  message: Message;
  isDarkMode?: boolean;
  isTyping?: boolean;
  onToolClick?: (toolId: string) => void;
  onToolsClick?: () => void;
  toolsClickable?: boolean;
  onConversationClick?: (conversationId: string) => void;
  onAgentClick?: (agentId: string) => void;
  onQuickAction?: (text: string, meta?: { hiddenInstructions?: string; displayContent?: string }) => void;
  onRequestSidebarMinimize?: () => void;
}

export function ChatMessage({
  message,
  isDarkMode = false,
  isTyping,
  onToolClick,
  onToolsClick,
  toolsClickable = true,
  onConversationClick,
  onAgentClick,
  onQuickAction,
  onRequestSidebarMinimize,
}: ChatMessageProps) {
  const { t } = useI18n();
  const isUser = message.role === 'user';
  const tools = message.toolInvocations || [];
  const isProcessing = Boolean(isTyping) && !isUser && message.role !== 'system';
  const { censorNode, censorText, holdStreamingSuffix } = useStreamingMode();
  const [nowTickMs, setNowTickMs] = useState(() => Date.now());
  const [copiedAt, setCopiedAt] = useState<number | null>(null);

  useEffect(() => {
    if (!isProcessing) return;
    // Tick once immediately so the seconds display updates right away.
    setNowTickMs(Date.now());
    const t = window.setInterval(() => setNowTickMs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [isProcessing]);
  const { cleanedContent } = useMemo(() => {
    const raw = message.content || '';
    // SECURITY: Sanitize content before processing to prevent XSS
    let c = sanitizeMarkdown(raw);
    // Existing internal tag used by the backend to keep tool-id noise out of user-visible text.
    c = c.replace(/\[\[TOOL:[^\]]+\]\]\s*/g, '');

    // Chat-only app: strip legacy CTA tags if the model emits them.
    c = c.replace(/\[\[(?:WORKFLOW(?::[^\]]+)?)\]\]\s*/gi, '');
    c = c.replace(/\[\[AGENTS\]\]\s*/gi, '');
    // Explore tags are currently not wired to any click action; remove to avoid UX confusion.
    c = c.replace(/\[\[(?:EXPLORE_PIVOT|EXPLORE_SCOPE)\]\]\s*/gi, '');

    // Remove verbose LLM disclaimers that add noise to tool-backed tables.
    // (This specific note has been a repeated UX complaint; keep it out of chat.)
    // Example:
    // "Note: the API response includes 72 agents; the table above is a representative list ..."
    try {
      const parts = c.split(/\n\s*\n/);
      const filtered = parts.filter((p) => !/^note:\s*the\s+api\s+response\s+includes\b/i.test(p.trim()));
      c = filtered.join('\n\n');
    } catch {
      // ignore
    }

    return { cleanedContent: c.trim() };
  }, [message.content]);

  const displayContent = useMemo(() => {
    if (!cleanedContent) return cleanedContent;
    // Streaming-safe holdback prevents partial sensitive-term flashes (e.g. "Telu" before "Telus").
    if (isProcessing) return holdStreamingSuffix(cleanedContent).visibleText;
    return cleanedContent;
  }, [cleanedContent, isProcessing, holdStreamingSuffix]);
  const maxToolTags = 2;
  const visibleTools = tools.slice(0, maxToolTags);
  const remainingTools = tools.length - visibleTools.length;
  const userTimeZone = useUserTimeZone();

  type QuickAction = string | { id?: string; label: string; prompt: string; hiddenInstructions?: string };
  const isWelcomeCard = message.role === 'system' && Array.isArray(message.quickActions) && message.quickActions.length > 0;

  if (isWelcomeCard) {
    const quickActions = (message.quickActions || []) as QuickAction[];
    return (
      <div className="flex w-full mb-8 justify-center">
        <div className="w-full max-w-[720px] px-4">
          <div
            className={`
              rounded-[28px] border backdrop-blur-xl shadow-2xl overflow-hidden
              ${isDarkMode ? 'bg-slate-900/45 border-white/10 text-white shadow-black/40' : 'bg-white/10 border-white/20 text-white shadow-indigo-900/25'}
            `}
          >
            <div className="px-7 pt-6 pb-5">
              <div className="text-xs font-bold tracking-widest uppercase opacity-80 mb-2">
                {t('ui.dataset_chat_label')}
              </div>
              <div className="text-2xl font-extrabold tracking-tight mb-2">
                {cleanedContent || t('ui.welcome_fallback')}
              </div>
              <div className="text-sm text-white/80 font-medium">
                {t('ui.try_one_of_these')}
              </div>
            </div>

            <div className="px-5 pb-6">
              <div className="grid gap-2">
                {quickActions.map((a, idx) => {
                  const label = typeof a === 'string' ? a : a.label;
                  const prompt = typeof a === 'string' ? a : a.prompt;
                  const hiddenInstructions = typeof a === 'string' ? undefined : a.hiddenInstructions;
                  const key = typeof a === 'string' ? a : (a.id || `${a.label}__${a.prompt}`);
                  return (
                  <button
                    key={`${idx}_${key}`}
                    type="button"
                    onClick={() => onQuickAction?.(prompt, { hiddenInstructions, displayContent: prompt })}
                    className={`
                      w-full text-left px-5 py-3 rounded-2xl transition-all
                      border hover:scale-[1.01] active:scale-[0.99]
                      ${isDarkMode ? 'bg-slate-800/60 border-white/10 hover:bg-slate-800 text-white' : 'bg-white/10 border-white/20 hover:bg-white/15 text-white'}
                    `}
                  >
                    <span className="font-semibold">“{label}”</span>
                  </button>
                )})}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={`flex w-full mb-6 ${isUser ? 'justify-end' : 'justify-start'}`}>
      <div className={`max-w-[86%] flex flex-col ${isUser ? 'items-end' : 'items-start'}`}>

        {/* The Bubble */}
        <div
          className={`
            group
            px-6 py-4 relative shadow-sm
            ${isUser
              ? `${isDarkMode ? 'bg-slate-800 text-slate-100' : 'bg-white text-gray-800'} rounded-t-[24px] rounded-bl-[24px] rounded-br-[4px]`
              : `${isDarkMode ? 'bg-slate-900/40 border-slate-700' : 'bg-white/10 border-white/10'} backdrop-blur-md border text-white rounded-t-[24px] rounded-br-[24px] rounded-bl-[4px]`
            }
          `}
        >
          {/* Copy raw assistant text (as received) */}
          {!isUser && message.role === 'assistant' && (message.content || '').trim().length > 0 ? (
            <div className="absolute top-2 right-2">
              <button
                type="button"
                onClick={async () => {
                  const text = String(message.content ?? '');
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
                className={`h-8 w-8 rounded-full flex items-center justify-center transition-all opacity-0 group-hover:opacity-100 ${isDarkMode ? 'text-white/80 hover:bg-white/10 hover:text-white' : 'text-white/80 hover:bg-white/10 hover:text-white'}`}
                title={t('chat.copy_raw_markdown')}
                aria-label={t('chat.copy_raw_markdown')}
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
                </svg>
              </button>
              <div
                className={[
                  'pointer-events-none absolute left-1/2 top-full mt-1 -translate-x-1/2',
                  'text-[10px] font-semibold',
                  'text-white/70',
                  copiedAt ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-0.5',
                  'transition-all duration-150',
                ].join(' ')}
                aria-hidden="true"
              >
                Copied
              </div>
            </div>
          ) : null}

          <div className={`prose prose-sm max-w-none text-[15px] leading-relaxed ${isUser ? (isDarkMode ? 'prose-p:text-slate-200' : 'prose-p:text-gray-800') : 'prose-p:text-white prose-headings:text-white prose-strong:text-white prose-code:text-white prose-code:bg-white/20'}`}>
            <ChatRenderProvider
              value={{
                location: 'chat',
                bubbleTheme: isUser ? 'user' : 'assistant',
                isDarkMode,
                userTimeZone,
                callbacks: {
                  onConversationClick,
                  onAgentClick,
                },
              }}
            >
              <div className={`message-content chat-content ${isUser ? 'message-content--user chat-context--user' : 'message-content--assistant chat-context--assistant'}`}>
                {displayContent ? (
                  <MarkdownContent
                    content={displayContent}
                    userTimeZone={userTimeZone}
                    onConversationClick={onConversationClick}
                    onAgentClick={onAgentClick}
                    onRequestSidebarMinimize={onRequestSidebarMinimize}
                    isStreaming={isProcessing}
                    postprocess={censorNode}
                  />
                ) : (!isUser && isProcessing ? (
                  <div className={`text-xs leading-relaxed ${isDarkMode ? 'text-white/80' : 'text-white/80'}`}>
                    <div className="flex items-center gap-3">
                      <div className="loading-dots" aria-hidden="true">
                        <span></span>
                        <span></span>
                        <span></span>
                      </div>
                      <div className="font-semibold">
                        Reasoning…
                      </div>
                    </div>
                    <div className="mt-1 opacity-90">
                      The model is still working. Tools may appear below while it thinks.
                    </div>
                  </div>
                ) : (!isUser && tools.length > 0 ? (
                  <div className={`text-xs leading-relaxed ${isDarkMode ? 'text-white/80' : 'text-white/80'}`}>
                    <div className="font-semibold">{t('chat.tool_results_ready')}</div>
                    <div className="mt-1 opacity-90">
                      {toolsClickable ? t('chat.tool_inspection_click') : t('chat.tool_inspection_disabled_mobile')}
                    </div>
                  </div>
                ) : null))}

              {tools.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-2 items-center">
                  {/* Only show "Tools (N)" summary button if there is more than one tool */}
                  {tools.length > 1 && (
                    <button
                      type="button"
                      onClick={() => onToolsClick?.()}
                      disabled={!toolsClickable}
                      className={`text-[11px] font-bold uppercase tracking-widest px-2.5 py-1 rounded-full border transition-colors transition-opacity opacity-40 ${toolsClickable ? 'hover:opacity-100' : 'cursor-default'} ${
                        isUser
                          ? (isDarkMode ? 'bg-slate-700 border-slate-600 text-slate-200 hover:bg-slate-600' : 'bg-gray-100 border-gray-200 text-gray-700 hover:bg-gray-200')
                          : 'bg-white/10 border-white/15 text-white/80 hover:bg-white/15'
                      }`}
                      title={toolsClickable ? t('chat.tools_view_title') : t('chat.tools_disabled_mobile_title')}
                    >
                      {t('chat.tools_count', { count: tools.length })}
                    </button>
                  )}

                  {visibleTools.map((tool) => (
                    <button
                      key={tool.id}
                      type="button"
                      onClick={() => onToolClick?.(tool.id)}
                      disabled={!toolsClickable}
                      className={`inline-flex items-center gap-2 px-3 py-1 rounded-full border text-xs font-mono whitespace-nowrap transition-colors transition-opacity opacity-40 ${toolsClickable ? 'hover:opacity-100' : 'cursor-default'} ${
                        isUser
                          ? (isDarkMode ? 'bg-slate-900/40 border-slate-600 text-slate-200 hover:bg-slate-700/60' : 'bg-white border-gray-200 text-gray-800 hover:bg-gray-50')
                          : 'bg-white/10 border-white/15 text-white hover:bg-white/15'
                      }`}
                      title={toolsClickable ? t('chat.tool_open_title') : t('chat.tools_disabled_mobile_title')}
                    >
                      <span className="truncate max-w-[180px] min-w-0 flex-1">{tool.name}</span>
                      <span className={`text-[10px] font-bold uppercase shrink-0 whitespace-nowrap leading-none ${
                        tool.status === 'completed'
                          ? (isUser ? 'text-emerald-600' : 'text-emerald-200')
                          : tool.status === 'running'
                            ? (isUser ? 'text-indigo-600' : 'text-indigo-200')
                            : tool.status === 'error'
                              ? (isUser ? 'text-red-600' : 'text-red-200')
                              : (isUser ? (isDarkMode ? 'text-slate-400' : 'text-gray-500') : 'text-white/60')
                      }`}>
                        {tool.status === 'running' ? <span className="running-ellipsis">{t('chat.status_running')}</span> : tool.status}
                      </span>
                    </button>
                  ))}

                  {remainingTools > 0 && (
                    <button
                      type="button"
                      onClick={() => onToolsClick?.()}
                      disabled={!toolsClickable}
                      className={`inline-flex items-center gap-2 px-3 py-1 rounded-full border text-xs font-semibold transition-colors transition-opacity opacity-40 ${toolsClickable ? 'hover:opacity-100' : 'cursor-default'} ${
                        isUser
                          ? (isDarkMode ? 'bg-slate-800 border-slate-600 text-slate-200 hover:bg-slate-700' : 'bg-gray-50 border-gray-200 text-gray-700 hover:bg-gray-100')
                          : 'bg-white/10 border-white/15 text-white/80 hover:bg-white/15'
                      }`}
                      title={toolsClickable ? t('chat.tools_view_all_title') : t('chat.tools_disabled_mobile_title')}
                    >
                      {t('chat.more_tools', { count: remainingTools })}
                    </button>
                  )}
                </div>
              )}
              </div>
            </ChatRenderProvider>
          </div>
        </div>

        {/* Timestamp */}
        {message.role !== 'system' && (
          <div className={`text-xs mt-2 px-2 ${isUser ? (isDarkMode ? 'text-slate-500' : 'text-slate-400') : 'text-white/50'}`}>
            {renderTimestampLine({ message, isProcessing, nowTickMs })}
          </div>
        )}
      </div>
    </div>
  );
}

type MarkdownBlock =
  | { type: 'markdown'; content: string }
  | { type: 'table'; header: string[]; align: Array<'left' | 'center' | 'right'>; rows: string[][] }
  | { type: 'kv'; rows: Array<{ label: string; value: string }> };

function MarkdownContent({
  content,
  userTimeZone,
  onConversationClick,
  onAgentClick,
  onRequestSidebarMinimize,
  isStreaming,
  postprocess,
}: {
  content: string;
  userTimeZone?: string;
  onConversationClick?: (conversationId: string) => void;
  onAgentClick?: (agentId: string) => void;
  onRequestSidebarMinimize?: () => void;
  isStreaming?: boolean;
  postprocess?: (node: React.ReactNode) => React.ReactNode;
}) {
  if (!content) return null;

  const { t, language } = useI18n();
  const localizedContent = useMemo(() => {
    // Localize stray English label that may slip through model responses.
    if (language && language !== 'en') {
      const label = t('markdown.next_step_you_can_ask');
      return content.replace(/\bNext step you can ask\s*:/gi, `${label}:`);
    }
    return content;
  }, [content, language, t]);

  const blocks = splitMarkdownBlocks(localizedContent);
  const glossaryTerms = useMemo(() => {
    const staticColumnTerms = getColumnGlossaryTerms(language);
    const modelTerms = extractGlossaryTermsFromText(localizedContent);
    // Dedupe (case-insensitive). Prefer frontend-owned column definitions when terms collide.
    const seen = new Set<string>();
    const out: typeof modelTerms = [];
    for (const t of [...staticColumnTerms, ...modelTerms]) {
      const key = String(t.term || '').trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(t);
    }
    return out;
  }, [localizedContent, language]);

  return (
    <>
      {blocks.map((block, idx) => {
        if (block.type === 'table') {
          return (
            <SmartTable
              key={`t_${idx}`}
              header={block.header}
              rows={block.rows}
              align={block.align}
              userTimeZone={userTimeZone}
              onConversationClick={onConversationClick}
              onAgentClick={onAgentClick}
              onRequestSidebarMinimize={onRequestSidebarMinimize}
              isStreaming={isStreaming}
              glossaryTerms={glossaryTerms}
            />
          );
        }

        if (block.type === 'kv') {
          return (
            <MarkdownKeyValue
              key={`kv_${idx}`}
              block={block}
              userTimeZone={userTimeZone}
              onConversationClick={onConversationClick}
              onAgentClick={onAgentClick}
              postprocess={postprocess}
              glossaryTerms={glossaryTerms}
            />
          );
        }

        // NOTE: react-markdown (without remark-gfm) handles basic markdown (lists, headings, code, etc).
        // We supplement tables via `splitMarkdownBlocks()` + `MarkdownTable`.
        return (
          <ReactMarkdown
            key={`m_${idx}`}
            components={buildMarkdownComponents({ userTimeZone, onConversationClick, onAgentClick, postprocess, glossaryTerms })}
          >
            {block.content}
          </ReactMarkdown>
        );
      })}
    </>
  );
}

function MarkdownKeyValue({
  block,
  userTimeZone,
  onConversationClick,
  onAgentClick,
  postprocess,
  glossaryTerms,
}: {
  block: Extract<MarkdownBlock, { type: 'kv' }>;
  userTimeZone?: string;
  onConversationClick?: (conversationId: string) => void;
  onAgentClick?: (agentId: string) => void;
  postprocess?: (node: React.ReactNode) => React.ReactNode;
  glossaryTerms?: ReturnType<typeof extractGlossaryTermsFromText>;
}) {
  return (
    <dl className="md-kv">
      {block.rows.map((row, idx) => (
        <div className="md-kv-row" key={`kvrow_${idx}`}>
          <dt className="md-kv-label">
            {renderInlineMarkdownWithSmartTags(row.label, { userTimeZone, onConversationClick, onAgentClick, postprocess, glossaryTerms })}
          </dt>
          <dd className="md-kv-value">
            {renderInlineMarkdownWithSmartTags(row.value, { userTimeZone, onConversationClick, onAgentClick, postprocess, glossaryTerms })}
          </dd>
        </div>
      ))}
    </dl>
  );
}

// MarkdownTable and computeEffectiveAlign have been replaced by SmartTable component
// which uses ContentAnalyzer for intelligent column sizing and styling

function splitMarkdownBlocks(input: string): MarkdownBlock[] {
  const lines = input.replace(/\r\n/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];

  let mdBuffer: string[] = [];
  let inCodeFence = false;

  const flushMarkdown = () => {
    if (mdBuffer.length === 0) return;
    const content = mdBuffer.join('\n').trimEnd();
    if (content) blocks.push({ type: 'markdown', content });
    mdBuffer = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Track fenced code blocks so we don't attempt to parse tables inside code.
    if (line.trimStart().startsWith('```')) {
      inCodeFence = !inCodeFence;
      mdBuffer.push(line);
      continue;
    }

    if (!inCodeFence) {
      const next = i + 1 < lines.length ? lines[i + 1] : '';
      const kv = tryParseKeyValueBlock(lines, i);
      if (kv) {
        flushMarkdown();
        blocks.push(kv.block);
        i = kv.endIndex;
        continue;
      }
      const table = tryParseTable(lines, i);
      if (table) {
        flushMarkdown();
        blocks.push(table.block);
        i = table.endIndex; // advance to last consumed line
        continue;
      }

      // Avoid a false-positive "header row" check on the last line without a separator row.
      if (looksLikeTableHeader(line, next) && !isTableSeparator(next)) {
        mdBuffer.push(line);
        continue;
      }
    }

    mdBuffer.push(line);
  }

  flushMarkdown();
  return blocks;
}

function tryParseKeyValueBlock(
  lines: string[],
  startIndex: number
): { block: Extract<MarkdownBlock, { type: 'kv' }>; endIndex: number } | null {
  // Match: **Label:** value
  // Supports trailing double-space (markdown hard break) and preserves value as-is (except trim).
  const KV_RE = /^\s*\*\*([^*]+?)\s*:\s*\*\*\s*(.*?)\s*$/;

  const first = lines[startIndex] ?? '';
  // Avoid colliding with lists/quotes/tables.
  const trimmed = first.trimStart();
  if (!trimmed) return null;
  if (trimmed.startsWith('- ') || trimmed.startsWith('* ') || trimmed.startsWith('>') || trimmed.startsWith('|')) return null;
  if (!KV_RE.test(first)) return null;

  const rows: Array<{ label: string; value: string }> = [];
  let i = startIndex;
  while (i < lines.length) {
    const raw = lines[i];
    if (!raw.trim()) break;
    const t = raw.trimStart();
    if (t.startsWith('- ') || t.startsWith('* ') || t.startsWith('>') || t.startsWith('|')) break;
    const m = raw.match(KV_RE);
    if (!m) break;
    const label = String(m[1] ?? '').trim();
    const value = String(m[2] ?? '').trim();
    if (label) rows.push({ label, value });
    i++;
  }

  // Require at least 2 rows to avoid turning incidental bold text into a kv block.
  if (rows.length < 2) return null;

  return {
    block: { type: 'kv', rows },
    endIndex: i - 1,
  };
}

function tryParseTable(lines: string[], startIndex: number): { block: Extract<MarkdownBlock, { type: 'table' }>; endIndex: number } | null {
  if (startIndex + 1 >= lines.length) return null;

  const headerLine = lines[startIndex];
  const sepLine = lines[startIndex + 1];
  if (!looksLikeTableHeader(headerLine, sepLine)) return null;
  if (!isTableSeparator(sepLine)) return null;

  const header = splitTableRow(headerLine);
  if (header.length === 0) return null;

  const align = splitTableRow(sepLine).map((cell) => {
    const c = cell.trim();
    const left = c.startsWith(':');
    const right = c.endsWith(':');
    if (left && right) return 'center' as const;
    if (right) return 'right' as const;
    return 'left' as const;
  });

  // Collect body rows until blank line or non-table-ish line.
  const rows: string[][] = [];
  let i = startIndex + 2;
  while (i < lines.length) {
    const rowLine = lines[i];
    if (!rowLine.trim()) break;
    if (!rowLine.includes('|')) break;
    rows.push(splitTableRow(rowLine));
    i++;
  }

  // Normalize rows to header width
  const width = header.length;
  const normalizedRows = rows.map((r) => {
    const copy = r.slice(0, width);
    while (copy.length < width) copy.push('');
    return copy;
  });

  const normalizedAlign = align.slice(0, width);
  while (normalizedAlign.length < width) normalizedAlign.push('left');

  return {
    block: {
      type: 'table',
      header,
      align: normalizedAlign,
      rows: normalizedRows,
    },
    endIndex: i - 1,
  };
}

function looksLikeTableHeader(headerLine: string, separatorLine: string): boolean {
  if (!headerLine.includes('|')) return false;
  if (!separatorLine.trim()) return false;
  return true;
}

function isTableSeparator(line: string): boolean {
  const cells = splitTableRow(line);
  if (cells.length === 0) return false;
  return cells.every((cell) => /^:?-{3,}:?$/.test(cell.trim()));
}

function splitTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s
    .split('|')
    .map((c) => c.trim());
}

function formatTime(date: Date, opts?: { includeSeconds?: boolean }): string {
  try {
    const includeSeconds = opts?.includeSeconds ?? false;
    return date.toLocaleTimeString(undefined, {
      hour: '2-digit',
      minute: '2-digit',
      second: includeSeconds ? '2-digit' : undefined,
    });
  } catch {
    return '';
  }
}

function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

function renderTimestampLine({
  message,
  isProcessing,
  nowTickMs,
}: {
  message: Message;
  isProcessing: boolean;
  nowTickMs: number;
}): string {
  // While processing, the timestamp itself "ticks" so the user can tell it's alive.
  const displayTime = isProcessing ? new Date(nowTickMs) : message.timestamp;
  const timePart = formatTime(displayTime, { includeSeconds: true });

  // Only assistant messages get a "process" duration.
  if (message.role !== 'assistant') return timePart;

  const startedAtMs = message.processStartedAt ? Date.parse(message.processStartedAt) : message.timestamp.getTime();
  const completedAtMs = message.processCompletedAt ? Date.parse(message.processCompletedAt) : null;

  if (isProcessing) {
    const dur = formatDuration(nowTickMs - startedAtMs);
    return `${timePart} - ${dur} processing`;
  }

  if (completedAtMs != null && Number.isFinite(completedAtMs) && Number.isFinite(startedAtMs)) {
    const dur = formatDuration(completedAtMs - startedAtMs);
    return `${timePart} - ${dur} process`;
  }

  return timePart;
}
