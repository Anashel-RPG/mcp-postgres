// ============ MCP Types ============

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  // Some clients (including Cursor probes) may omit `id` even for non-notification calls.
  // We accept it for compatibility.
  id?: string | number;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: JsonRpcError;
  _meta?: {
    traceId: string;
  };
}

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

// Tool definitions
export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export interface ToolResult {
  content: Array<{
    type: 'text';
    text: string;
  }>;
  isError?: boolean;
}

// API Key scopes
export type ApiKeyScope = 'full' | 'none';

// Filter types for scope tool
export type FilterOperator =
  | 'equals'
  | 'not_equals'
  | 'in'
  | 'not_in'
  | 'between'
  | 'contains'
  | 'starts_with'
  | 'ends_with'
  | 'gt' | 'gte' | 'lt' | 'lte'
  | 'is_null' | 'is_not_null';

export interface Filter {
  column: string;
  operator: FilterOperator;
  value?: unknown;
  values?: unknown[];
}

// Dataset handle stored in Durable Object
export interface DatasetHandle {
  id: string;
  source: string;
  filters: Filter[];
  select: string[];
  /**
   * Total rows estimate captured at scope-time.
   * NOTE: This is an estimate (not an exact COUNT(*)), and for the source overall (not filtered subset).
   * Optional for backward compatibility.
   */
  totalRows?: number;
  createdAt: number;
  expiresAt: number;
  authScope?: string;
  tenantId?: string;
  userId?: string;
}

// Aggregation types for pivot
export type AggFunction = 'sum' | 'avg' | 'min' | 'max' | 'count' | 'count_distinct';

export interface ValueSpec {
  field: string;
  agg: AggFunction;
  alias?: string;
}

// Column metadata from describe_source
export interface ColumnInfo {
  name: string;
  type: string;
  nullable: boolean;
  description?: string;
  sampleValues?: unknown[];
  distinctCount?: number;
}

export interface SourceInfo {
  name: string;
  type: 'table' | 'view';
  columns: ColumnInfo[];
  rowCountEstimate: number;
  timeRange?: {
    column: string;
    min: string;
    max: string;
  };
  /**
   * Optional guidance metadata to help clients/LLMs pick efficient pivot keys (e.g. prefer *_code over *_description).
   * This should be derived from column names + pg_stats (no full-table scans).
   */
  guidance?: {
    /**
     * Detected semantic pairs like code↔description or id↔name.
     */
    pairs: Array<{
      kind: 'code_description' | 'id_name';
      key: string;      // e.g. ccsr_diagnosis_code
      label: string;    // e.g. ccsr_diagnosis_description
      note?: string;
    }>;
    /**
     * Recommended group-by keys for pivots (stable keys) and optional display columns.
     */
    recommended_pivot_keys: Array<{
      group_by: string;
      display?: string;
      reason: string;
    }>;
    /**
     * Short, human/LLM-readable tips.
     */
    tips: string[];
  };
}

// ============ OAuth Types ============

/**
 * OAuth 2.0 Authorization Server Metadata (RFC 8414)
 */
export interface OAuthAuthorizationServerMetadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  token_endpoint_auth_methods_supported: string[];
  response_types_supported: string[];
  grant_types_supported: string[];
  scopes_supported?: string[];
  service_documentation?: string;
}

/**
 * OAuth 2.0 Protected Resource Metadata (RFC 9728)
 */
export interface OAuthProtectedResourceMetadata {
  resource: string;
  authorization_servers: string[];
  scopes_supported?: string[];
  bearer_methods_supported?: string[];
}

/**
 * OAuth token request body
 */
export interface OAuthTokenRequest {
  grant_type: string;
  client_id?: string;
  client_secret?: string;
  code?: string;
  redirect_uri?: string;
}

/**
 * OAuth token response
 */
export interface OAuthTokenResponse {
  access_token: string;
  token_type: string;
  expires_in?: number;
  scope?: string;
}

// ============ SSE Session Types ============

/**
 * SSE session state stored in Durable Object
 */
export interface MCPSessionState {
  id: string;
  createdAt: number;
  lastActivityAt: number;
  /** Pending JSON-RPC responses to send via SSE */
  pendingMessages: JsonRpcResponse[];
  /** Whether the SSE connection is active */
  connected: boolean;
}

/**
 * SSE event types for MCP transport
 */
export type MCPSSEEventType =
  | 'endpoint'      // Initial event with message endpoint URL
  | 'message'       // JSON-RPC response
  | 'ping'          // Keep-alive
  | 'error';        // Error notification

/**
 * SSE event structure
 */
export interface MCPSSEEvent {
  type: MCPSSEEventType;
  data: unknown;
}

// ============ Environment bindings ============

// Environment bindings
export interface Env {
  HYPERDRIVE?: Hyperdrive;
  DATASET_STORE: DurableObjectNamespace;
  MCP_API_KEY?: string;
  /**
   * Development escape hatch ONLY.
   * When "true", pg-mcp will accept requests even if MCP_API_KEY is not configured.
   * Default is "false" (fail-closed).
   */
  ALLOW_UNAUTHENTICATED?: string;
  ALLOWED_SOURCES: string;
  /**
   * Comma-separated schema names to hide/block when ALLOWED_SOURCES is empty.
   * Example: "auth,realtime,storage,vault,extensions"
   */
  EXCLUDED_SCHEMAS?: string;
  MAX_PREVIEW_ROWS: string;
  MAX_PIVOT_ROWS: string;
  MAX_VIEW_ROWS: string;
  MAX_GET_ROWS: string;
  /**
   * Postgres client query timeout (milliseconds).
   * This is a client-side "read timeout" (protects against stale/broken connections hanging).
   */
  PG_QUERY_TIMEOUT_MS?: string;
  /**
   * Postgres client connection acquisition timeout (milliseconds).
   */
  PG_CONNECT_TIMEOUT_MS?: string;

  // ============ OAuth Configuration ============

  /**
   * OAuth issuer URL (your server's base URL).
   * Example: "https://mcp.anashel.com"
   */
  OAUTH_ISSUER?: string;

  /**
   * If the global pg Pool has been idle longer than this, proactively reset it before queries.
   * This avoids "first query after idle hangs until read-timeout" on stale Hyperdrive/proxy sockets.
   */
  PG_POOL_MAX_IDLE_MS?: string;
  /**
   * When "true", use a shared global pg Pool across requests.
   * When "false" (default), use a short-lived pg Client per query for stability on edge runtimes.
   */
  PG_USE_POOL?: string;
}
