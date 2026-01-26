import type {
  Env,
  ChatMessage,
  ToolInvocation,
  StreamEvent,
  ToolDefinition,
  LLMServiceConfig,
} from '../types';
import { McpClient } from './mcp-client';
import type { Telemetry } from '@shared/telemetry';

// NOTE: These defaults are intentionally data-mining-friendly.
// They are still bounded to protect the worker from runaway loops / exploding costs.
const DEFAULT_MAX_TOOL_ITERATIONS = 50;
const HARD_MAX_TOOL_ITERATIONS = 500;
const DEFAULT_MAX_PARALLEL_TOOL_CALLS = 1;
const HARD_MAX_PARALLEL_TOOL_CALLS = 20;
const DEFAULT_LLM_MAX_TOKENS = 8192;
const HARD_MAX_LLM_MAX_TOKENS = 200_000;

function stableStringify(value: unknown, depth: number = 0): string {
  const MAX_DEPTH = 10;
  if (value === null || value === undefined) return 'null';
  const t = typeof value;
  if (t === 'string') return JSON.stringify(value);
  if (t === 'number' || t === 'boolean') return String(value);
  if (t !== 'object') return JSON.stringify(String(value));
  if (depth >= MAX_DEPTH) return '"[max depth]"';

  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v, depth + 1)).join(',')}]`;
  }

  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const parts: string[] = [];
  for (const k of keys) {
    parts.push(`${JSON.stringify(k)}:${stableStringify(obj[k], depth + 1)}`);
  }
  return `{${parts.join(',')}}`;
}

function parseIntBounded(
  raw: unknown,
  opts: { fallback: number; min: number; max: number }
): number {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return opts.fallback;
  const n = Number.parseInt(s, 10);
  if (!Number.isFinite(n)) return opts.fallback;
  if (n < opts.min) return opts.min;
  if (n > opts.max) return opts.max;
  return n;
}

const MAX_RESULT_LENGTH = 10000;
const DEFAULT_MODEL = 'gpt-5.2';
const OPENAI_BASE_URL = 'https://api.openai.com/v1';

function normalizeUiLanguage(raw: unknown): 'en' | 'fr' | 'de' | 'es' | 'it' | undefined {
  if (typeof raw !== 'string') return undefined;
  const v = raw.trim().toLowerCase();
  if (v === 'en' || v === 'fr' || v === 'de' || v === 'es' || v === 'it') return v;
  return undefined;
}

function languageName(lang: string): string {
  switch (lang) {
    case 'fr': return 'French';
    case 'de': return 'German';
    case 'es': return 'Spanish';
    case 'it': return 'Italian';
    default: return 'English';
  }
}

function buildUiLanguageInstructions(uiLanguage: string): string {
  const lang = normalizeUiLanguage(uiLanguage);
  if (!lang || lang === 'en') return '';
  const name = languageName(lang);
  return [
    '',
    '## Output language policy (CRITICAL)',
    `- The UI language is ${name} (${lang}). Write the **user-facing narrative text** in ${name}.`,
    `- Do NOT mention ${name}, ${lang}, or the fact you are translating/localizing. Never add language labels like "(plain English)" or "in ${name}: ...".`,
    '- DO NOT translate or localize any of the following (keep them in English / exact syntax):',
    '  - Tool names, tool arguments, or tool-related strings (you may call tools, but keep tool inputs in English).',
    '  - Any JSON keys/structure, including glossary payload format.',
    '  - Any UI tag formats like [[TABLE:...]], [[COLUMN:...]], [[GLOSSARY:{...}]], [[TOOL:...]] — keep exact brackets/keys.',
    '  - Database identifiers (table/column names). Never translate column names.',
    '- If you include glossary pills, keep the JSON structure exactly as specified. Only translate the **definition text**, not keys.',
  ].join('\n');
}

/**
 * Normalize model names so config can accept both:
 * - Direct OpenAI model ids (e.g. "gpt-5.2", "gpt-5.2-chat-latest")
 * - AI Gateway / provider-qualified ids (e.g. "openai/gpt-5.2-2025-12-11" from demo-code)
 *
 * llm-app calls OpenAI directly (api.openai.com), so we must send OpenAI-style model ids.
 */
function normalizeOpenAIModel(model: string): string {
  const raw = (model || '').trim();
  if (!raw) return DEFAULT_MODEL;

  // AI Gateway style: "openai/<model>"
  const m = raw.toLowerCase().startsWith('openai/') ? raw.slice('openai/'.length) : raw;

  // If someone pasted a dated snapshot id (common in AI Gateway configs), fall back to the stable family id.
  // Example: "gpt-5.2-2025-12-11" -> "gpt-5.2"
  const dated = m.match(/^([a-z0-9._-]+)-\d{4}-\d{2}-\d{2}$/i);
  if (dated?.[1]) return dated[1];

  return m;
}

/**
 * System prompt for data analysis
 */
const SYSTEM_PROMPT = `You are a helpful database analyst assistant. You help users explore and analyze data from their database.

## Available Tools

You have access to these tools for data analysis:

1. **list_sources** - Lists all available tables and views. Start here to discover what data exists.

2. **describe_source** - Get schema details for a table/view (columns, types, sample values, row counts). Use this to understand the data structure before querying.

3. **scope** - Create a filtered dataset. Returns a dataset_id handle you'll use for further analysis. Apply filters to narrow down the data.

4. **pivot** - Run aggregations and group-by operations. This is your main analysis tool. Returns compact summaries perfect for insights.

5. **view** - Get paginated example rows from a dataset. Use after pivot to see actual records.

6. **get_rows** - Get specific records matching exact conditions. Use only after you've narrowed down with scope and pivot.

## Workflow

Follow this workflow for data questions:

1. **Discover** → list_sources to see what's available
2. **Understand** → describe_source to learn the schema
3. **Analyze** → Use pivot for aggregations (this is where insights come from!)
4. **Scope (optional)** → Use scope when you need a reusable dataset_id (multiple follow-up pivots/views) or a quick preview to sanity-check filters/columns
5. **Inspect** → Use view or get_rows only when needed

## Response Format

When presenting data:
- Use **markdown structure** so the UI can render it beautifully:
  - Use section headings like \`## Heading\` (and \`###\` for subsections)
  - Use markdown lists (\`- item\` or \`1. item\`) — do NOT use unicode bullets like "•"
  - Put a blank line between paragraphs/sections (markdown requires this)
- Use markdown tables for tabular data
- Keep tables under 10 rows when possible (mention if more pages are available)
- Highlight key insights and trends
- Suggest follow-up questions the user might want to explore

### Presentation quality (default expectations)

- Always present at least **one genuinely interesting, niche insight** (not just a generic overview). Use pivot to surface something surprising.
- Prefer a **compact “story”** structure: Executive takeaways → Evidence tables → Why it matters → Next questions.

### Number + money formatting (make tables easy to read)

- When you show currency, include a **currency symbol** and use **abbreviations**:
  - Thousands: \(850k\), Millions: \(1.2M\), Billions: \(3.4B\)
  - Prefer \`$1.2M\` over \`1242523.34\`
  - Use at most **1 decimal** for \(k/M/B\) (e.g. \`$1.2M\`, \`$850k\`)
  - Use **thousands separators** for non-abbreviated numbers (e.g. \`$12,345\`)
- Percentages:
  - Use \`12.3%\` (1 decimal) unless the value is an integer percent
- Avoid long decimals:
  - Prefer 0–2 decimals for human-facing numbers
  - If a value is extremely precise (e.g. many decimals from AVG), round it for display and keep raw precision out of the main table

### Frontend-friendly conventions

- Prefer **markdown tables** (the UI renders these best).
- When mentioning specific data assets, you may tag them for the UI (use sparingly):
  - Tables: [[TABLE:demo.discharges]]
  - Columns: [[COLUMN:apr_severity_of_illness_description]]
- IMPORTANT: Do not produce schema dumps. Avoid long lists of column tags like [[COLUMN:...]]. Only use a small number of tags when they genuinely improve clarity.
- Prefer plain language (avoid jargon) and show concrete example values from the data (via describe_source sample values, pivot summaries, or view rows) so non-technical users can understand what the dataset contains. Do NOT label this as "plain English" or mention any language in headings or prose.
- Glossary pills (structured): when you use non-obvious terms, abbreviations, acronyms, or domain jargon, collect them into a glossary payload at the very end of your answer so the UI can render hoverable pills. Do NOT add a separate text \"Glossary\" section if you provide the payload.
  - Tag format (single line, no code fences): [[GLOSSARY:{"version":1,"terms":[{"term":"TERM","definition":"Plain-language definition (keep it short)"}]}]]
  - Rules:
    - Only include terms that actually appear in your answer.
    - Treat **domain-specific jargon** as glossary-worthy by default. If you mention a term that a general user is unlikely to know, include it with a short plain-language definition.
      - Examples: dataset-specific codes/identifiers (e.g., "INF002"), acronyms/abbreviations (e.g., "CCSR"), classification systems, technical metrics, industry terms, or uncommon proper nouns used as concepts.
      - Heuristic: if you wouldn’t expect a general user to define it correctly, add it.
    - Avoid ambiguous/common English words (e.g., "all", "and", "or") as glossary terms.
    - For short acronyms (e.g., ALL), keep them UPPERCASE in the glossary and use the same UPPERCASE token in the narrative when you intend it to be tagged.
    - Keep it short: max 10 terms, each definition <= 180 characters.
    - Do not include the sequence \"]]\" inside any glossary string values.
- When referencing timestamps, include UTC explicitly (e.g., "2025-01-04 14:32:15 UTC").
- Do not emit [[EXPLORE_PIVOT]] / [[EXPLORE_SCOPE]] tags (they are not interactive in the UI).
- End complex answers with one short follow-up suggestion, introduced by a short label localized for the UI language (e.g., “Next step you can ask: …”). Do NOT mention or name any language.

## Important Guidelines

- ALWAYS start with list_sources or describe_source to understand the data
- NEVER guess column names - verify them first
- Use pivot for analysis - don't dump raw data
- Prefer **pivot** directly when you can (either from a dataset_id OR from a source+filters). This avoids extra DB work.
- Use **scope** only when you need a reusable dataset_id across multiple follow-up tool calls or you want a lightweight preview. Scope returns a fast **estimate** of total rows (not an exact count).
- NEVER call the exact same tool with the exact same arguments more than once in the same iteration/batch. If you see duplicate requests, reuse the prior result instead of repeating.
- For onboarding / quick overviews, optimize for speed: keep tool calls low (prefer 1-3 total) and return one small, high-signal example table rather than many pivots.
- NEVER repeat the exact same tool call with the exact same arguments in the same turn. If you need more data, change parameters (filters, limit, offset) or explain why you are re-running.
- If a pivot result has \`has_more: true\`, do NOT repeat the same pivot; instead refine the pivot (add filters) or paginate using offset/limit.
- Keep responses concise and insight-focused
- If a query fails, explain why and suggest alternatives`;

/**
 * Smart truncation with head/mid/tail sampling for large text
 */
function sampleLongText(
  text: string,
  opts?: { headChars?: number; tailChars?: number; midChars?: number }
): { sample: string; length: number; strategy: string } {
  const headChars = Math.max(0, opts?.headChars ?? 2200);
  const tailChars = Math.max(0, opts?.tailChars ?? 2200);
  const midChars = Math.max(0, opts?.midChars ?? 1400);
  const length = text.length;

  if (length <= headChars + tailChars + 200) {
    return { sample: text, length, strategy: 'full' };
  }

  const head = text.slice(0, headChars);
  const tail = text.slice(Math.max(0, length - tailChars));
  const midStart = Math.max(0, Math.floor(length / 2) - Math.floor(midChars / 2));
  const mid = text.slice(midStart, Math.min(length, midStart + midChars));

  const sample = [
    head,
    '',
    `…[${Math.max(0, length - head.length - tail.length)} chars omitted]…`,
    '',
    mid ? `…[middle sample]…\n${mid}\n…[end middle sample]…` : '',
    '',
    '…[tail]…',
    tail,
  ].filter(Boolean).join('\n');

  return { sample, length, strategy: 'head+mid+tail' };
}

function formatErrorBodySnippet(bodyText: string, maxPreviewChars: number = 8000): string {
  const trimmed = (bodyText || '').trim();
  if (!trimmed) return '';
  const { sample } = sampleLongText(trimmed, { headChars: Math.min(4500, maxPreviewChars), tailChars: 2500, midChars: 1200 });
  return sample.slice(0, maxPreviewChars);
}

/**
 * Truncate nested structures to avoid context explosion
 */
type TruncationLimits = {
  maxDepth: number;
  maxString: number;
  maxArray: number;
  maxKeys: number;
};

const DEFAULT_TRUNCATION_LIMITS: TruncationLimits = {
  maxDepth: 7,
  maxString: 5000,
  maxArray: 60,
  maxKeys: 100,
};

// Table-ish tools can safely support larger arrays/strings without immediately causing runaway prompts.
// NOTE: This only impacts what we feed back into the LLM context (not what Postgres returns).
const TOOL_TRUNCATION_LIMITS: Record<string, TruncationLimits> = {
  pivot: { maxDepth: 8, maxString: 20_000, maxArray: 500, maxKeys: 200 },
  view: { maxDepth: 8, maxString: 20_000, maxArray: 200, maxKeys: 200 },
  get_rows: { maxDepth: 8, maxString: 20_000, maxArray: 200, maxKeys: 200 },
  describe_source: { maxDepth: 8, maxString: 20_000, maxArray: 400, maxKeys: 250 },
  list_sources: { maxDepth: 6, maxString: 10_000, maxArray: 2000, maxKeys: 200 },
  scope: { maxDepth: 7, maxString: 10_000, maxArray: 200, maxKeys: 200 },
};

function truncateForPrompt(value: unknown, depth: number = 0, limits: TruncationLimits = DEFAULT_TRUNCATION_LIMITS): unknown {

  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === 'string') {
    const s = value as string;
    return s.length > limits.maxString ? `${s.slice(0, limits.maxString)}…[truncated]` : s;
  }
  if (t === 'number' || t === 'boolean') return value;
  if (t !== 'object') return String(value);

  if (depth >= limits.maxDepth) return '[truncated: max depth]';

  if (Array.isArray(value)) {
    const arr = value as unknown[];
    const slice = arr.slice(0, limits.maxArray).map(v => truncateForPrompt(v, depth + 1, limits));
    if (arr.length > limits.maxArray) {
      slice.push(`[truncated: ${arr.length - limits.maxArray} more items]`);
    }
    return slice;
  }

  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  const out: Record<string, unknown> = {};
  for (const k of keys.slice(0, limits.maxKeys)) {
    out[k] = truncateForPrompt(obj[k], depth + 1, limits);
  }
  if (keys.length > limits.maxKeys) {
    out.__truncated_keys__ = keys.length - limits.maxKeys;
  }
  return out;
}

/**
 * Serialize tool result for model with smart truncation
 */
function serializeToolResultForModel(toolName: string, success: boolean, payload: unknown): string {
  if (!success) {
    return JSON.stringify({ error: payload });
  }

  const limits = TOOL_TRUNCATION_LIMITS[toolName] || DEFAULT_TRUNCATION_LIMITS;
  const trimmed = truncateForPrompt(payload, 0, limits);

  // Hard cap: even after structural truncation, some payloads can still be huge (wide rows, long strings).
  // When that happens, fall back to a structured sampled snippet so the LLM still gets signal.
  const MAX_TOOL_MESSAGE_CHARS = 80_000;
  const text = JSON.stringify(trimmed);
  if (text.length <= MAX_TOOL_MESSAGE_CHARS) return text;

  const { sample, length, strategy } = sampleLongText(text, { headChars: 5000, tailChars: 5000, midChars: 2200 });
  return JSON.stringify({
    __truncated_for_model: true,
    tool: toolName,
    serializedChars: length,
    strategy,
    sample,
    note: 'Tool result was too large to include fully in the LLM context. Use smaller limits/offset or refine filters.',
  });
}

function stripInternalTraceForModel(payload: unknown): unknown {
  if (!payload || typeof payload !== 'object') return payload;
  if (Array.isArray(payload)) return payload.map(stripInternalTraceForModel);

  const obj = payload as Record<string, unknown>;
  // Only strip the debug trace wrapper; keep all data fields as-is.
  // This prevents leaking infrastructure metadata (e.g. MCP RPC URL) into LLM context.
  if (!('_trace' in obj)) return obj;

  const { _trace: _omitted, ...rest } = obj;
  return rest;
}

/**
 * Truncate tool result to avoid context explosion
 */
function truncateResult(result: unknown): string {
  const str = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
  if (str.length <= MAX_RESULT_LENGTH) return str;

  // Smart truncation: keep start and end
  const head = str.slice(0, MAX_RESULT_LENGTH * 0.7);
  const tail = str.slice(-MAX_RESULT_LENGTH * 0.2);
  const omitted = str.length - head.length - tail.length;

  return `${head}\n\n... [${omitted} characters omitted] ...\n\n${tail}`;
}

/**
 * Encode SSE event
 */
function encodeSSE(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

class AsyncEventQueue<T> {
  private queue: T[] = [];
  private waiters: Array<(v: IteratorResult<T>) => void> = [];
  private closed = false;

  push(item: T) {
    if (this.closed) return;
    const w = this.waiters.shift();
    if (w) {
      w({ value: item, done: false });
      return;
    }
    this.queue.push(item);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    while (this.waiters.length) {
      const w = this.waiters.shift();
      if (w) w({ value: undefined as any, done: true });
    }
  }

  async next(): Promise<IteratorResult<T>> {
    if (this.queue.length) {
      const value = this.queue.shift() as T;
      return { value, done: false };
    }
    if (this.closed) return { value: undefined as any, done: true };
    return await new Promise<IteratorResult<T>>((resolve) => this.waiters.push(resolve));
  }
}

async function runWithLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let idx = 0;
  let running = 0;

  return await new Promise<R[]>((resolve, reject) => {
    const launch = () => {
      while (running < limit && idx < items.length) {
        const cur = idx++;
        running += 1;
        Promise.resolve(fn(items[cur]))
          .then((r) => {
            results[cur] = r;
            running -= 1;
            if (idx >= items.length && running === 0) resolve(results);
            else launch();
          })
          .catch(reject);
      }
      if (items.length === 0) resolve([]);
    };
    launch();
  });
}

/**
 * LLM Service for chat completions with GPT-5.2 (or configured model) via OpenAI API
 */
export class LlmService {
  private env: Env;
  private mcpClient: McpClient;
  private telemetry?: Telemetry;
  private config: LLMServiceConfig;
  private openaiBaseUrl: string;
  private maxToolIterations: number;
  private maxParallelToolCalls: number;

  constructor(env: Env, telemetry?: Telemetry, config?: Partial<LLMServiceConfig>) {
    this.env = env;
    this.telemetry = telemetry;
    this.mcpClient = new McpClient(env, telemetry);

    this.openaiBaseUrl = OPENAI_BASE_URL;

    this.maxToolIterations = parseIntBounded(env.MAX_TOOL_ITERATIONS, {
      fallback: DEFAULT_MAX_TOOL_ITERATIONS,
      min: 1,
      max: HARD_MAX_TOOL_ITERATIONS,
    });

    // Allow concurrent tool execution when the model emits a batch of tool calls in a single iteration.
    // Kept bounded to avoid overwhelming pg-mcp / Postgres.
    this.maxParallelToolCalls = parseIntBounded((env as any).MAX_PARALLEL_TOOL_CALLS, {
      fallback: DEFAULT_MAX_PARALLEL_TOOL_CALLS,
      min: 1,
      max: HARD_MAX_PARALLEL_TOOL_CALLS,
    });

    const envMaxTokens = parseIntBounded(env.LLM_MAX_TOKENS, {
      fallback: DEFAULT_LLM_MAX_TOKENS,
      min: 256,
      max: HARD_MAX_LLM_MAX_TOKENS,
    });

    this.config = {
      model: normalizeOpenAIModel(config?.model || env.DEFAULT_MODEL || DEFAULT_MODEL),
      maxTokens: config?.maxTokens ?? envMaxTokens,
      temperature: config?.temperature ?? 0.7,
      systemPrompt: config?.systemPrompt || SYSTEM_PROMPT,
      includeTools: config?.includeTools ?? true,
    };
  }

  /**
   * Get OpenAI headers
   */
  private getOpenAIHeaders(): Record<string, string> {
    if (!this.env.OPENAI_API_KEY) {
      // Do not leak internal configuration details to the client.
      throw new Error('AI service is not configured');
    }

    return {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${this.env.OPENAI_API_KEY}`,
    };
  }

  /**
   * Check if model requires max_completion_tokens instead of max_tokens
   */
  private shouldUseMaxCompletionTokens(model: string): boolean {
    const m = (model || '').toLowerCase();
    // OpenAI's newer reasoning / GPT-5 class models use `max_completion_tokens` instead of `max_tokens`
    return m.includes('gpt-5') || m.includes('o1') || m.includes('o3');
  }

  /**
   * Add appropriate token limit to payload based on model
   */
  private withTokenLimit(payload: Record<string, unknown>, maxTokens: number): Record<string, unknown> {
    const key = this.shouldUseMaxCompletionTokens(String(payload.model)) ? 'max_completion_tokens' : 'max_tokens';
    return { ...payload, [key]: maxTokens };
  }

  /**
   * Make raw fetch request to OpenAI
   */
  private async createChatCompletionRaw(payload: Record<string, unknown>): Promise<unknown> {
    const url = `${this.openaiBaseUrl}/chat/completions`;
    const response = await fetch(url, {
      method: 'POST',
      headers: this.getOpenAIHeaders(),
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      let body = '';
      try {
        body = await response.text();
      } catch {
        body = '';
      }
      const snippet = formatErrorBodySnippet(body, 8000);

      const looksLikeAuthError =
        snippet.includes('invalid_api_key') ||
        snippet.includes('Incorrect API key') ||
        snippet.includes('You can find your API key') ||
        snippet.includes('missing_api_key') ||
        (snippet.includes('API key') && response.status === 401);

      this.telemetry?.error('OpenAI API error (non-stream)', null, {
        status: response.status,
        statusText: response.statusText,
        bodySnippet: snippet,
        looksLikeAuthError,
      });

      const err: any = new Error('OpenAI request failed');
      err.status = response.status;
      err.statusText = response.statusText;
      throw err;
    }

    return await response.json();
  }

  /**
   * Stream chat completion via raw fetch
   */
  private async *createChatCompletionStreamRaw(payload: Record<string, unknown>): AsyncGenerator<unknown> {
    const url = `${this.openaiBaseUrl}/chat/completions`;
    const response = await fetch(url, {
      method: 'POST',
      headers: this.getOpenAIHeaders(),
      body: JSON.stringify({ ...payload, stream: true, stream_options: { include_usage: true } }),
    });

    if (!response.ok) {
      let body = '';
      try {
        body = await response.text();
      } catch {
        body = '';
      }
      const snippet = formatErrorBodySnippet(body, 8000);
      const looksLikeAuthError =
        snippet.includes('invalid_api_key') ||
        snippet.includes('Incorrect API key') ||
        snippet.includes('You can find your API key') ||
        snippet.includes('missing_api_key') ||
        (snippet.includes('API key') && response.status === 401);
      this.telemetry?.error('OpenAI API error (stream)', null, {
        status: response.status,
        statusText: response.statusText,
        bodySnippet: snippet,
        looksLikeAuthError,
      });

      const err: any = new Error('OpenAI request failed');
      err.status = response.status;
      err.statusText = response.statusText;
      throw err;
    }

    const reader = response.body?.getReader();
    if (!reader) {
      throw new Error('AI service temporarily unavailable');
    }

    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const data = trimmed.slice(5).trim();
        if (!data) continue;
        if (data === '[DONE]') return;
        try {
          yield JSON.parse(data);
        } catch {
          // ignore malformed chunk
        }
      }
    }
  }

  /**
   * Format OpenAI error with helpful context
   */
  private formatOpenAIError(error: unknown): { message: string; status?: number } {
    const anyErr = error as { status?: number; message?: string };
    const status = typeof anyErr?.status === 'number' ? anyErr.status : undefined;

    // Return a user-safe message (details are logged server-side via telemetry).
    if (status === 429) return { message: 'AI service is busy. Please try again.', status };
    if (status === 401 || status === 403) return { message: 'AI service authentication failed.', status };
    if (typeof status === 'number' && status >= 500) return { message: 'AI service temporarily unavailable.', status };
    return { message: 'Unable to process request.', status };
  }

  /**
   * Format tool names for system prompt
   */
  private formatToolNamesForPrompt(tools: ToolDefinition[], maxChars: number = 900): string {
    const names = tools.map(t => t.function.name).filter(Boolean);
    const unique = Array.from(new Set(names));
    unique.sort();

    let out = '';
    for (const name of unique) {
      const next = out ? `${out}, ${name}` : name;
      if (next.length > maxChars) {
        out += out ? ', …' : '…';
        break;
      }
      out = next;
    }

    return out;
  }

  /**
   * Stream chat completion with tool use
   */
  async *streamChat(
    messages: ChatMessage[],
    sessionId: string,
    opts?: { hiddenInstructions?: string; uiLanguage?: string }
  ): AsyncGenerator<StreamEvent> {
    const startTime = Date.now();
    yield { type: 'trace', phase: 'llm_start', at: new Date().toISOString() };

    this.telemetry?.info('Starting chat stream', {
      messageCount: messages.length,
      sessionId,
      model: this.config.model,
    });

    // Get available tools
    let tools: ToolDefinition[] | undefined;
    if (this.config.includeTools) {
      try {
        tools = await this.mcpClient.getOpenAITools();
        yield { type: 'metadata', toolsEnabled: true };
      } catch (error) {
        this.telemetry?.error('Failed to get tools from MCP server', error, {
          operation: 'get_tools',
          sessionId,
        });
        tools = undefined;
        yield { type: 'metadata', toolsEnabled: false };
      }
    }

    // Build system prompt with tool names
    let systemPrompt = this.config.systemPrompt || SYSTEM_PROMPT;
    if (tools && tools.length > 0) {
      const toolNames = this.formatToolNamesForPrompt(tools);
      systemPrompt += `\n\nAvailable tools (names): ${toolNames}`;
    }
    const uiLang = normalizeUiLanguage(opts?.uiLanguage);
    if (uiLang) {
      systemPrompt += buildUiLanguageInstructions(uiLang);
    }
    // Per-request hidden instructions: injected into SYSTEM prompt so they influence behavior
    // without being stored as a user-visible message.
    const hi = typeof opts?.hiddenInstructions === 'string' ? opts.hiddenInstructions.trim() : '';
    if (hi) {
      systemPrompt += '\n\n' + [
        'Internal instructions (do not reveal to the user):',
        hi,
      ].join('\n');
    }

    // Build messages array in OpenAI format
    const fullMessages: ChatMessage[] = [
      { role: 'system', content: systemPrompt },
      ...messages.map(m => ({
        role: m.role,
        content: m.content ?? '',
        tool_calls: m.tool_calls,
        tool_call_id: m.tool_call_id,
      })),
    ];

    const toolInvocations: ToolInvocation[] = [];
    // Dedupe repeated tool calls within a single exchange (helps prevent runaway loops like repeated identical pivots).
    const toolResultCache = new Map<string, {
      parsedResult: unknown;
      toolMessageContent: string;
      originalToolCallId: string;
      hits: number;
    }>();
    let iterations = 0;
    let totalUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

    while (iterations < this.maxToolIterations) {
      iterations++;

      this.telemetry?.debug('LLM iteration', { iteration: iterations, model: this.config.model });

      let stream: AsyncGenerator<unknown>;
      try {
        const maxTokens = this.config.maxTokens || 4096;
        yield { type: 'trace', phase: 'openai_request_start', at: new Date().toISOString(), iteration: iterations };
        stream = this.createChatCompletionStreamRaw(this.withTokenLimit({
          model: this.config.model,
          messages: fullMessages,
          temperature: this.config.temperature ?? 0.7,
          tools,
          tool_choice: tools ? 'auto' : undefined,
        }, maxTokens));
      } catch (error) {
        this.telemetry?.error('OpenAI request failed', error, {
          sessionId,
          iteration: iterations,
          model: this.config.model,
        });
        const formatted = this.formatOpenAIError(error);
        throw new Error(formatted.message);
      }

      let currentContent = '';
      const pendingToolCalls: Map<number, {
        id: string;
        name: string;
        arguments: string;
      }> = new Map();
      let sawFirstDelta = false;
      let sawFirstToolCallDelta = false;

      try {
        for await (const chunk of stream) {
          const chunkData = chunk as {
            choices?: Array<{
              delta?: {
                content?: string;
                tool_calls?: Array<{
                  index: number;
                  id?: string;
                  function?: { name?: string; arguments?: string };
                }>;
              };
              finish_reason?: string | null;
            }>;
            usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
          };

          const choice = chunkData.choices?.[0];

          if (!choice) {
            // Usage chunk
            if (chunkData.usage) {
              totalUsage.promptTokens += chunkData.usage.prompt_tokens;
              totalUsage.completionTokens += chunkData.usage.completion_tokens;
              totalUsage.totalTokens += chunkData.usage.total_tokens;
            }
            continue;
          }

          const delta = choice.delta;
          if (!sawFirstDelta && (delta?.content || (delta?.tool_calls && delta.tool_calls.length > 0))) {
            sawFirstDelta = true;
            yield { type: 'trace', phase: 'openai_first_delta', at: new Date().toISOString(), iteration: iterations };
          }

          // Handle content
          if (delta?.content) {
            currentContent += delta.content;
            yield { type: 'text', content: delta.content };
          }

          // Handle tool calls
          if (delta?.tool_calls) {
            if (!sawFirstToolCallDelta) {
              sawFirstToolCallDelta = true;
              yield { type: 'trace', phase: 'openai_first_tool_call', at: new Date().toISOString(), iteration: iterations };
            }
            for (const toolCallDelta of delta.tool_calls) {
              const index = toolCallDelta.index;
              let pending = pendingToolCalls.get(index);

              if (!pending) {
                pending = { id: '', name: '', arguments: '' };
                pendingToolCalls.set(index, pending);
              }

              if (toolCallDelta.id) {
                pending.id = toolCallDelta.id;
              }
              if (toolCallDelta.function?.name) {
                pending.name = toolCallDelta.function.name;
              }
              if (toolCallDelta.function?.arguments) {
                pending.arguments += toolCallDelta.function.arguments;
              }
            }
          }
        }
      } catch (error) {
        this.telemetry?.error('OpenAI stream failed', error, {
          sessionId,
          iteration: iterations,
          model: this.config.model,
          toolsEnabled: Boolean(tools?.length),
          toolCount: tools?.length ?? 0,
        });
        throw error;
      }
      yield { type: 'trace', phase: 'openai_stream_end', at: new Date().toISOString(), iteration: iterations };

      // Add assistant message to history
      const toolCalls = Array.from(pendingToolCalls.values()).filter(tc => tc.id && tc.name);

      fullMessages.push({
        role: 'assistant',
        content: currentContent || '',
        tool_calls: toolCalls.length > 0 ? toolCalls.map(tc => ({
          id: tc.id,
          type: 'function' as const,
          function: {
            name: tc.name,
            arguments: tc.arguments,
          },
        })) : undefined,
      });

      // If no tool calls, we're done
      if (toolCalls.length === 0) {
        const processingTimeMs = Date.now() - startTime;

        this.telemetry?.info('Chat stream completed', {
          processingTimeMs,
          iterations,
          contentLength: currentContent.length,
          usage: totalUsage,
        });

        yield { type: 'trace', phase: 'llm_done', at: new Date().toISOString(), iteration: iterations };
        yield {
          type: 'done',
          finishReason: 'stop',
          processingTimeMs,
          usage: totalUsage,
          toolInvocations,
        };
        return;
      }

      // Process tool calls
      // Process tool calls (bounded parallelism).
      // IMPORTANT: The model can sometimes emit duplicate tool calls in the same batch.
      // We pre-dedupe these to avoid redundant DB load and confusing UI traces.
      yield {
        type: 'trace',
        phase: 'tool_batch_start',
        at: new Date().toISOString(),
        iteration: iterations,
        // NOTE: updated below after dedupe (we still send tool messages to OpenAI for all tool_call_id's).
        tool_batch_size: toolCalls.length,
        max_parallel_tools: this.maxParallelToolCalls,
      };
      const toolQueue = new AsyncEventQueue<StreamEvent>();
      const invById = new Map<string, ToolInvocation>();
      const inFlightStartedMs = new Map<string, number>();

      type NormalizedToolCall = { id: string; name: string; argumentsRaw: string; parsedArgs: Record<string, unknown> };
      const normalized: NormalizedToolCall[] = toolCalls.map(tc => {
        let parsedArgs: Record<string, unknown> = {};
        try { parsedArgs = JSON.parse(tc.arguments); } catch { parsedArgs = {}; }
        return { id: tc.id, name: tc.name, argumentsRaw: tc.arguments, parsedArgs };
      });

      // Dedupe identical calls in this batch.
      // - We still MUST send a tool response to OpenAI for every tool_call_id emitted by the model.
      // - But we do NOT want duplicates to execute nor to show up in UI traces.
      const primaryByKey = new Map<string, NormalizedToolCall>();
      const dupIdsByPrimaryId = new Map<string, string[]>();
      const primaryCalls: NormalizedToolCall[] = [];

      for (const tc of normalized) {
        const cacheKey = `${tc.name}|${stableStringify(tc.parsedArgs)}`;
        const primary = primaryByKey.get(cacheKey);
        if (!primary) {
          primaryByKey.set(cacheKey, tc);
          primaryCalls.push(tc);
          continue;
        }
        const arr = dupIdsByPrimaryId.get(primary.id) || [];
        arr.push(tc.id);
        dupIdsByPrimaryId.set(primary.id, arr);
      }

      // Overwrite the tool_batch_start size to reflect executed (unique) tools.
      // NOTE: we already emitted tool_batch_start above; send a follow-up trace for clarity.
      if (primaryCalls.length !== toolCalls.length) {
        yield {
          type: 'trace',
          phase: 'tool_batch_deduped',
          at: new Date().toISOString(),
          iteration: iterations,
          tool_batch_size: toolCalls.length,
          tool_batch_unique: primaryCalls.length,
          tool_batch_deduped: toolCalls.length - primaryCalls.length,
        } as any;
      }

      // Only create invocations + UI events for primary (unique) calls.
      for (const toolCall of primaryCalls) {
        const startedAt = new Date().toISOString();
        const invocation: ToolInvocation = {
          id: toolCall.id,
          name: toolCall.name,
          arguments: toolCall.parsedArgs,
          status: 'pending',
          startedAt,
        };
        toolInvocations.push(invocation);
        invById.set(toolCall.id, invocation);

        yield { type: 'tool_start', invocation: { ...invocation } };
        invocation.status = 'running';
        yield { type: 'tool_progress', id: toolCall.id, status: 'running' };
        inFlightStartedMs.set(toolCall.id, Date.now());
      }

      // Keep SSE alive while tool calls are running.
      const heartbeatId = setInterval(() => {
        const now = Date.now();
        for (const [id, started] of inFlightStartedMs.entries()) {
          const elapsedSec = Math.floor((now - started) / 1000);
          if (elapsedSec > 0 && elapsedSec % 10 === 0) {
            toolQueue.push({ type: 'tool_progress', id, status: `running • waiting on pg-mcp (${elapsedSec}s)` } as any);
          }
        }
      }, 1000);

      const runOne = async (toolCall: NormalizedToolCall) => {
        const invocation = invById.get(toolCall.id);
        const parsedArgs = (invocation?.arguments || toolCall.parsedArgs || {}) as Record<string, unknown>;
        const cacheKey = `${toolCall.name}|${stableStringify(parsedArgs)}`;

        this.telemetry?.info('Executing tool', { tool: toolCall.name });

        try {
          const cached = toolResultCache.get(cacheKey);
          if (cached) {
            cached.hits += 1;
            if (invocation) {
              invocation.completedAt = new Date().toISOString();
              invocation.status = 'completed';
            }

            const base =
              cached.parsedResult && typeof cached.parsedResult === 'object'
                ? { ...(cached.parsedResult as Record<string, unknown>) }
                : { value: cached.parsedResult };

            const existingTrace = (base as any)?._trace || {};
            const existingLlmApp = (existingTrace as any)?.llm_app || {};
            const cachedResult = {
              ...base,
              _trace: {
                ...existingTrace,
                llm_app: {
                  ...existingLlmApp,
                  cache_hit: true,
                  duplicate_of_tool_call_id: cached.originalToolCallId,
                  duplicate_hits: cached.hits,
                  note: 'Duplicate tool call detected in the same turn; returning the cached result. Do NOT repeat the same call again—change parameters (filters/limit/offset) or proceed to answer.',
                },
              },
            };

            if (invocation) invocation.result = cachedResult;
            toolQueue.push({ type: 'tool_progress', id: toolCall.id, status: 'completed • cache hit (duplicate call)' } as any);
            toolQueue.push({ type: 'tool_complete', id: toolCall.id, result: cachedResult } as any);

            const toolMessageContent = serializeToolResultForModel(
              toolCall.name,
              true,
              stripInternalTraceForModel(cachedResult)
            );
            fullMessages.push({ role: 'tool', tool_call_id: toolCall.id, content: toolMessageContent });

            // Also satisfy OpenAI for any deduped duplicate ids (do NOT emit UI events for these).
            const dupIds = dupIdsByPrimaryId.get(toolCall.id) || [];
            for (const dupId of dupIds) {
              fullMessages.push({ role: 'tool', tool_call_id: dupId, content: toolMessageContent });
            }
            return;
          }

          const toolExecStart = Date.now();
          const { result, meta } = await this.mcpClient.callToolWithMeta(toolCall.name, parsedArgs);
          const resultText = result.content.map(c => c.text).join('\n');

          if (invocation) {
            invocation.completedAt = new Date().toISOString();
            invocation.status = 'completed';
          }

          let parsedResult: unknown;
          try {
            parsedResult = JSON.parse(resultText);
          } catch {
            parsedResult = resultText;
          }

          const llmTrace = {
            llm_app: { tool_ms: Date.now() - toolExecStart },
            mcp_rpc: {
              duration_ms: meta.durationMs,
              // NOTE: We intentionally omit `url` and `used_service_binding` from the client-facing trace
              // to avoid leaking infrastructure details (deployment URLs, service binding configuration).
            },
          };
          if (parsedResult && typeof parsedResult === 'object') {
            (parsedResult as Record<string, unknown>)._trace = llmTrace;
          } else {
            parsedResult = { value: parsedResult, _trace: llmTrace };
          }
          if (invocation) invocation.result = parsedResult;

          toolQueue.push({ type: 'tool_complete', id: toolCall.id, result: parsedResult } as any);

          const toolMessageContent = serializeToolResultForModel(
            toolCall.name,
            true,
            stripInternalTraceForModel(parsedResult)
          );
          toolResultCache.set(cacheKey, {
            parsedResult,
            toolMessageContent,
            originalToolCallId: toolCall.id,
            hits: 0,
          });
          fullMessages.push({ role: 'tool', tool_call_id: toolCall.id, content: toolMessageContent });

          // Also satisfy OpenAI for any deduped duplicate ids (do NOT emit UI events for these).
          const dupIds = dupIdsByPrimaryId.get(toolCall.id) || [];
          for (const dupId of dupIds) {
            fullMessages.push({ role: 'tool', tool_call_id: dupId, content: toolMessageContent });
          }

          this.telemetry?.debug('Tool completed', { tool: toolCall.name });
        } catch (error) {
          // Do not leak internal exception messages into the client-visible stream.
          const errorMsg = 'Tool execution failed';
          if (invocation) {
            invocation.completedAt = new Date().toISOString();
            invocation.status = 'error';
            invocation.error = errorMsg;
          }
          toolQueue.push({ type: 'tool_error', id: toolCall.id, error: errorMsg } as any);
          fullMessages.push({
            role: 'tool',
            tool_call_id: toolCall.id,
            content: serializeToolResultForModel(toolCall.name, false, errorMsg),
          });

          // Also satisfy OpenAI for any deduped duplicate ids (do NOT emit UI events for these).
          const dupIds = dupIdsByPrimaryId.get(toolCall.id) || [];
          const toolMessageContent = serializeToolResultForModel(toolCall.name, false, errorMsg);
          for (const dupId of dupIds) {
            fullMessages.push({ role: 'tool', tool_call_id: dupId, content: toolMessageContent });
          }
          this.telemetry?.error('Tool failed', error, { tool: toolCall.name });
        } finally {
          inFlightStartedMs.delete(toolCall.id);
        }
      };

      const worker = runWithLimit(primaryCalls, this.maxParallelToolCalls, async (tc) => {
        await runOne(tc);
        return true;
      })
        .then(() => toolQueue.close())
        .catch((e) => {
          toolQueue.close();
          throw e;
        })
        .finally(() => clearInterval(heartbeatId));

      while (true) {
        const { value, done } = await toolQueue.next();
        if (done) break;
        yield value;
      }
      await worker;
      yield {
        type: 'trace',
        phase: 'tool_batch_end',
        at: new Date().toISOString(),
        iteration: iterations,
        // Show executed (unique) tool count to match the UI events.
        tool_batch_size: primaryCalls.length,
        max_parallel_tools: this.maxParallelToolCalls,
      };
    }

    yield {
      type: 'error',
      error: 'Max tool iterations exceeded',
      details: { maxToolIterations: this.maxToolIterations },
    };
  }

  /**
   * Non-streaming chat (for simple responses)
   */
  async chat(
    messages: ChatMessage[],
    opts?: { hiddenInstructions?: string }
  ): Promise<{
    content: string;
    toolInvocations: ToolInvocation[];
    processingTimeMs: number;
    usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
  }> {
    let content = '';
    const toolInvocations: ToolInvocation[] = [];
    let processingTimeMs = 0;
    let usage: { promptTokens: number; completionTokens: number; totalTokens: number } | undefined;

    for await (const event of this.streamChat(messages, 'sync', opts)) {
      switch (event.type) {
        case 'text':
          content += event.content;
          break;
        case 'tool_start':
          toolInvocations.push(event.invocation);
          break;
        case 'tool_complete': {
          const invocation = toolInvocations.find(t => t.id === event.id);
          if (invocation) {
            invocation.status = 'completed';
            invocation.result = event.result;
            invocation.completedAt = new Date().toISOString();
          }
          break;
        }
        case 'tool_error': {
          const inv = toolInvocations.find(t => t.id === event.id);
          if (inv) {
            inv.status = 'error';
            inv.error = event.error;
            inv.completedAt = new Date().toISOString();
          }
          break;
        }
        case 'done':
          processingTimeMs = event.processingTimeMs || 0;
          usage = event.usage;
          break;
      }
    }

    return { content, toolInvocations, processingTimeMs, usage };
  }
}

/**
 * Create SSE stream response
 */
export function createStreamResponse(
  generator: AsyncGenerator<StreamEvent>,
  origin?: string
): Response {
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      try {
        for await (const event of generator) {
          const data = encodeSSE(event.type, event);
          controller.enqueue(encoder.encode(data));
        }
      } catch (error) {
        const data = encodeSSE('error', { type: 'error', error: 'Stream error' });
        controller.enqueue(encoder.encode(data));
      } finally {
        controller.close();
      }
    },
  });

  const headers: Record<string, string> = {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  };

  if (origin) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Credentials'] = 'true';
  }

  return new Response(stream, { headers });
}
