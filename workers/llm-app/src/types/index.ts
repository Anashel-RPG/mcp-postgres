// Environment bindings
export interface Env {
  AI: Ai;
  /**
   * Static assets binding (uploaded from `workers/llm-app/frontend/dist` via `[assets]` in `wrangler.toml`).
   * When present, we can serve SPA assets through the Worker so we can attach security headers.
   */
  ASSETS?: Fetcher;
  AUTH_CONFIG: DurableObjectNamespace;
  CHAT_SESSION: DurableObjectNamespace;
  MCP_SERVER_URL: string;
  MCP_API_KEY?: string;
  /**
   * Service binding to pg-mcp (preferred over public fetch; avoids CF Worker-to-Worker fetch restrictions).
   * Configured in `workers/llm-app/wrangler.toml` as `[[services]] binding="PG_MCP" service="pg-mcp"`.
   */
  PG_MCP?: Fetcher;
  // OpenAI configuration (direct API)
  OPENAI_API_KEY?: string;
  // Model configuration
  DEFAULT_MODEL?: string;
  /**
   * Controls how many tool-use iterations the LLM is allowed to do in a single request.
   * Higher values support deeper data-mining workflows, but can increase latency/cost if the model loops.
   */
  MAX_TOOL_ITERATIONS?: string;
  /**
   * Max number of tool calls to execute concurrently when the model emits a batch in one iteration.
   * 1 = sequential (default).
   */
  MAX_PARALLEL_TOOL_CALLS?: string;
  /**
   * Default completion token budget passed to OpenAI (`max_completion_tokens` for GPT-5/o* models, else `max_tokens`).
   * This is a completion cap, not the model's full context window.
   */
  LLM_MAX_TOKENS?: string;
  // Auth configuration
  SESSION_TTL: string;
  TOTP_ISSUER: string;
  TOTP_ACCOUNT: string;
}

// Auth types
export interface AuthState {
  setupComplete: boolean;
  totpSecretB32?: string;
  createdAt?: number;
  lastLoginAt?: number;
}

export interface Session {
  id: string;
  createdAt: number;
  expiresAt: number;
  lastAccessedAt: number;
}

// Chat types - OpenAI compatible format
export interface ChatMessage {
  id?: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string | null;
  name?: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  timestamp?: string;
  processingTimeMs?: number;
  toolInvocations?: ToolInvocation[];
}

export interface ToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

// Tool definition for OpenAI
export interface ToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: {
      type: 'object';
      properties: Record<string, {
        type: string;
        description?: string;
        enum?: string[];
        items?: unknown;
      }>;
      required?: string[];
      additionalProperties?: boolean;
    };
    strict?: boolean;
  };
}

export interface ToolInvocation {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  result?: unknown;
  status: 'pending' | 'running' | 'completed' | 'error';
  error?: string;
  startedAt?: string;
  completedAt?: string;
}

// SSE event types
export type StreamEvent =
  | { type: 'metadata'; toolsEnabled: boolean }
  | { type: 'meta'; traceId: string }
  | {
      type: 'trace';
      /** Logical phase name for building waterfalls. */
      phase:
        | 'server_received'
        | 'llm_start'
        | 'openai_request_start'
        | 'openai_first_delta'
        | 'openai_first_tool_call'
        | 'openai_stream_end'
        | 'tool_batch_start'
        | 'tool_batch_end'
        | 'llm_done'
        | 'llm_error';
      /** ISO timestamp captured on the server. */
      at: string;
      /** Tool-iteration counter when applicable (1..N). */
      iteration?: number;
      /** Optional free-form detail for debugging. */
      note?: string;
      /** Optional numeric detail for UI. */
      tool_batch_size?: number;
      max_parallel_tools?: number;
    }
  | { type: 'tool_start'; invocation: ToolInvocation }
  | { type: 'tool_progress'; id: string; status: string }
  | { type: 'tool_complete'; id: string; result: unknown }
  | { type: 'tool_error'; id: string; error: string }
  | { type: 'text'; content: string }
  | {
      type: 'done';
      finishReason?: string;
      processingTimeMs?: number;
      usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
      toolInvocations?: ToolInvocation[];
    }
  | { type: 'error'; error: string; details?: unknown };

// MCP types
export interface McpTool {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export interface McpToolResult {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

// OpenAI Chat Completion types
export interface ChatCompletionRequest {
  messages: ChatMessage[];
  model?: string;
  stream?: boolean;
  max_tokens?: number;
  max_completion_tokens?: number; // For GPT-5/o1/o3 models
  temperature?: number;
  tools?: ToolDefinition[];
  tool_choice?: 'auto' | 'none' | 'required' | { type: 'function'; function: { name: string } };
  stream_options?: { include_usage: boolean };
}

export interface ChatCompletionResponse {
  id: string;
  object: string;
  created: number;
  model: string;
  choices: {
    index: number;
    message: ChatMessage;
    finish_reason: string;
  }[];
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}

export interface ChatCompletionChunk {
  id: string;
  object: string;
  created: number;
  model: string;
  choices: {
    index: number;
    delta: Partial<ChatMessage> & {
      tool_calls?: (Partial<ToolCall> & { index: number })[];
    };
    finish_reason: string | null;
  }[];
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}

// LLM Service configuration
export interface LLMServiceConfig {
  model: string;
  maxTokens?: number;
  temperature?: number;
  systemPrompt?: string;
  includeTools?: boolean;
}
