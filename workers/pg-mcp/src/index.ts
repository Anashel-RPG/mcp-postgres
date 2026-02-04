import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { Env, JsonRpcRequest, JsonRpcResponse } from './types';
import { validateRequest, extractUserContext } from './utils/auth';
import { toolDefinitions, executeTool } from './tools';
import { DatasetStore } from './services/dataset-store';
import { executeQuery, getDefaultSource } from './services/postgres';
import { telemetryMiddleware, getTelemetry, jsonHealth, jsonError } from '@shared/telemetry/middleware';
import {
  HealthChecker,
  createConfigCheck,
  createDatabaseCheck,
  createDurableObjectCheck,
} from '@shared/telemetry/health';

// Import routes
import { oauthRoutes } from './routes/oauth';
import { sseRoutes } from './routes/sse';

// Export Durable Objects
export { DatasetStore };

// Service configuration
const SERVICE_NAME = 'pg-mcp';
const SERVICE_VERSION = '1.0.0';

const app = new Hono<{ Bindings: Env }>();

function parseCsvList(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  return value.split(',').map(s => s.trim()).filter(Boolean);
}

function isLocalhostOrigin(origin: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
}

// CORS configuration
app.use('*', cors({
  origin: (origin, c) => {
    // If there's no Origin header (non-browser clients), don't emit CORS headers.
    if (!origin) return undefined;

    // Always allow same-origin.
    const requestOrigin = new URL(c.req.url).origin;
    if (origin === requestOrigin) return origin;

    // Optional allowlist (comma-separated).
    const configured = new Set(parseCsvList((c.env as any).CORS_ALLOWED_ORIGINS));
    if (configured.has(origin)) return origin;

    // Local dev convenience (must be explicitly enabled).
    const allowLocalhost = String((c.env as any).CORS_ALLOW_LOCALHOST || '').toLowerCase() === 'true';
    if (allowLocalhost && isLocalhostOrigin(origin)) return origin;

    // Reject everything else.
    return null;
  },
  allowMethods: ['GET', 'POST', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization', 'X-API-Key', 'X-MCP-API-Key', 'mcp_api_key', 'X-User-Id', 'X-Tenant-Id'],
  exposeHeaders: ['X-CF-Ray'],
  maxAge: 86400,
}));

// Telemetry middleware - adds logging to all requests
app.use('*', telemetryMiddleware({
  service: SERVICE_NAME,
  version: SERVICE_VERSION,
}));

// ============ OAuth Routes (for Claude Connector) ============
// These are mounted first so /.well-known/* routes are handled
app.route('/', oauthRoutes);

// ============ SSE Routes (for ElevenLabs and Claude Connector) ============
app.route('/', sseRoutes);

// ============ Root Endpoint (public) ============

app.get('/', (c) => {
  return c.json({
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    status: 'ok',
    endpoints: {
      health: '/health',
      version: '/version',
      rpc: '/rpc',
      sse: '/sse',
    },
  });
});

// ============ Health Check ============

app.get('/health', async (c) => {
  const telemetry = getTelemetry(c, SERVICE_NAME);
  const startTime = Date.now();

  try {
    const checker = new HealthChecker({
      service: SERVICE_NAME,
      version: SERVICE_VERSION,
    });

    // Register config check
    checker.register('config', createConfigCheck(
      ['MAX_PREVIEW_ROWS', 'MAX_PIVOT_ROWS', 'MAX_VIEW_ROWS', 'MAX_GET_ROWS'],
      ['ALLOWED_SOURCES']
    )(c.env as unknown as Record<string, unknown>));

    // Register Hyperdrive check
    checker.register('database', createDatabaseCheck(async () => {
      const hyperdrive = (c.env as any).HYPERDRIVE;
      if (!hyperdrive) return null;

      return {
        query: async (sql: string) => {
          // NOTE: Hyperdrive provides a Postgres connection string. Use node-postgres (requires nodejs_compat).
          return await executeQuery(c.env as any, sql, []);
        }
      };
    }));

    // Register Durable Object check
    checker.register('datasetStore', createDurableObjectCheck('DATASET_STORE', () => {
      try {
        const id = c.env.DATASET_STORE.idFromName('health-check');
        return c.env.DATASET_STORE.get(id);
      } catch {
        return null;
      }
    }));

    const { status, checks } = await checker.run(telemetry, true);
    const durationMs = Date.now() - startTime;

    return jsonHealth(c, status, SERVICE_NAME, SERVICE_VERSION, checks as any, durationMs);
  } catch (error) {
    const durationMs = Date.now() - startTime;
    telemetry.error('Health check failed', error, { durationMs });
    const checks = {
      exception: {
        status: 'fail',
        componentType: 'service',
        message: 'Health check threw',
        durationMs,
      },
    };
    return jsonHealth(c, 'unhealthy', SERVICE_NAME, SERVICE_VERSION, checks as any, durationMs);
  }
});

// Version info (public)
app.get('/version', (c) => {
  return c.json({
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    protocol: 'mcp-1.0',
    transports: {
      'json-rpc': { endpoint: '/rpc', method: 'POST' },
      'sse': { endpoint: '/sse', method: 'GET' },
    },
    oauth: {
      discovery: '/.well-known/oauth-authorization-server',
      authorize: '/authorize',
      token: '/oauth/token',
    },
  });
});

// ============ Debug Endpoints (auth required) ============

/**
 * Validate Durable Object storage large-value behavior (e.g. 128KB+ values).
 * Requires MCP auth (same as /rpc).
 *
 * POST /debug/storage/value-test
 * Body: { "bytes": 140000 }
 */
app.post('/debug/storage/value-test', async (c) => {
  const telemetry = getTelemetry(c, SERVICE_NAME);
  const enabled = String((c.env as any).ENABLE_DEBUG_ENDPOINTS || '').toLowerCase() === 'true';
  if (!enabled) {
    // Pretend it doesn't exist unless explicitly enabled.
    return c.json({ error: 'Not found' }, 404);
  }

  const auth = validateRequest(c.req.raw, c.env);
  if (!auth.valid) {
    telemetry.warn('Authentication failed for debug storage test');
    return jsonError(c, auth.error || 'Unauthorized', 401, SERVICE_NAME);
  }

  const body = await c.req.json().catch(() => ({} as any)) as { bytes?: number };
  const bytes = Math.max(0, Math.min(5_000_000, Number(body.bytes || 0)));

  const start = Date.now();
  try {
    // Use a dedicated DO instance name so we don't interfere with real dataset handles.
    const id = c.env.DATASET_STORE.idFromName('debug-storage-test');
    const stub = c.env.DATASET_STORE.get(id);

    const resp = await stub.fetch('http://internal/debug/value-test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bytes }),
    });

    const result = await resp.json().catch(() => ({} as any));
    const durationMs = Date.now() - start;
    telemetry.info('Debug storage value-test completed', { bytes, durationMs, ok: resp.ok });

    return c.json(
      {
        ok: resp.ok,
        bytesRequested: bytes,
        durationMs,
        result,
      },
      resp.ok ? 200 : 500
    );
  } catch (e) {
    telemetry.error('Debug storage value-test failed', e);
    return jsonError(c, 'Debug storage test failed', 500, SERVICE_NAME);
  }
});

// ============ MCP JSON-RPC Endpoint ============

// Cursor (and some other clients) will probe the RPC endpoint with GET/HEAD to verify reachability.
// MCP JSON-RPC is served over POST; we still return 200 here to avoid a misleading 404 during setup.
app.get('/rpc', (c) => {
  return c.json({
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    protocol: 'mcp-1.0',
    ok: true,
    message: 'MCP JSON-RPC is served via POST /rpc. SSE transport available at GET /sse.',
    endpoints: {
      health: { method: 'GET', path: '/health' },
      tools: { method: 'GET', path: '/tools' },
      rpc: { method: 'POST', path: '/rpc' },
      sse: { method: 'GET', path: '/sse' },
    },
    oauth: {
      discovery: '/.well-known/oauth-authorization-server',
    },
  });
});

// Hono doesn't expose `app.head()` in all builds; register HEAD via `on`.
app.on('HEAD', '/rpc', (c) => c.body(null, 200));

app.post('/rpc', async (c) => {
  const telemetry = getTelemetry(c, SERVICE_NAME);

  // Validate authentication
  const auth = validateRequest(c.req.raw, c.env);
  if (!auth.valid) {
    telemetry.warn('Authentication failed', {
      error: auth.error,
    });

    return c.json({
      jsonrpc: '2.0',
      id: null,
      error: {
        code: -32001,
        message: auth.error || 'Unauthorized',
      },
    } satisfies JsonRpcResponse, 401);
  }

  // Parse request
  let request: JsonRpcRequest;
  try {
    request = await c.req.json();
  } catch {
    telemetry.warn('Invalid JSON in request body');
    return c.json({
      jsonrpc: '2.0',
      id: null,
      error: {
        code: -32700,
        message: 'Parse error',
      },
    } satisfies JsonRpcResponse, 400);
  }

  // Validate JSON-RPC format
  // NOTE: Cursor may omit `id` on some requests. Do not require it for compatibility.
  if (request.jsonrpc !== '2.0' || !request.method) {
    telemetry.warn('Invalid JSON-RPC format', {
      hasJsonrpc: request.jsonrpc === '2.0',
      hasMethod: !!request.method,
    });
    return c.json({
      jsonrpc: '2.0',
      id: request?.id ?? null,
      error: {
        code: -32600,
        message: 'Invalid Request',
      },
    } satisfies JsonRpcResponse, 400);
  }

  // Extract user context for RLS
  const userContext = extractUserContext(c.req.raw);

  // Handle MCP methods
  try {
    const startTime = Date.now();

    switch (request.method) {
      case 'initialize': {
        telemetry.info('RPC initialize', { method: request.method });
        return c.json({
          jsonrpc: '2.0',
          id: request.id ?? null,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: {
              tools: {},
            },
            serverInfo: {
              name: SERVICE_NAME,
              version: SERVICE_VERSION,
            },
          },
        } satisfies JsonRpcResponse);
      }

      // Cursor (and some MCP clients) send a JSON-RPC notification after initialize.
      // This is analogous to LSP's "initialized" notification.
      // Do NOT treat it as an error (and avoid non-2xx), or some clients will stall.
      case 'notifications/initialized': {
        telemetry.info('RPC notifications/initialized', { method: request.method });
        return c.json({
          jsonrpc: '2.0',
          // Notification calls typically omit `id`; keep it null to stay JSON-RPC compatible.
          id: request.id ?? null,
          result: {},
        } satisfies JsonRpcResponse);
      }

      case 'tools/list': {
        // If only one source is accessible, hide list_sources to reduce prompt/token noise and guide direct analysis.
        const defaultSource = await getDefaultSource(c.env, userContext.userId, userContext.tenantId, telemetry);

        const tools = toolDefinitions
          .filter((t) => !(defaultSource && t.name === 'list_sources'))
          .map((tool) => {
            // In single-source mode, make `source` optional for describe_source/scope and include a short hint.
            if (defaultSource && (tool.name === 'describe_source' || tool.name === 'scope')) {
              const inputSchema = {
                ...tool.inputSchema,
                required: (tool.inputSchema?.required || []).filter((r) => r !== 'source'),
              };
              const description =
                `${tool.description} Default source is available; you may omit "source" to use it.`;
              return { name: tool.name, description, inputSchema };
            }
            return { name: tool.name, description: tool.description, inputSchema: tool.inputSchema };
          });

        telemetry.info('RPC tools/list', { toolCount: tools.length, singleSourceMode: Boolean(defaultSource) });

        return c.json({
          jsonrpc: '2.0',
          id: request.id ?? null,
          result: { tools },
        } satisfies JsonRpcResponse);
      }

      case 'tools/call': {
        const params = request.params as { name: string; arguments?: Record<string, unknown> };
        if (!params?.name) {
          // JSON-RPC errors should still be HTTP 200 for maximum client compatibility.
          return c.json({
            jsonrpc: '2.0',
            id: request.id ?? null,
            error: {
              code: -32602,
              message: 'Invalid params: name is required',
            },
          } satisfies JsonRpcResponse);
        }

        telemetry.info(`RPC tools/call: ${params.name}`, {
          tool: params.name,
          rpc: { method: request.method, id: request.id ?? null },
        });

        const result = await executeTool(
          c.env,
          params.name,
          params.arguments || {},
          userContext.userId,
          userContext.tenantId,
          telemetry
        );

        telemetry.info(`Tool completed: ${params.name}`, {
          tool: params.name,
          durationMs: Date.now() - startTime,
        });

        return c.json({
          jsonrpc: '2.0',
          id: request.id ?? null,
          result,
        } satisfies JsonRpcResponse);
      }

      case 'ping': {
        return c.json({
          jsonrpc: '2.0',
          id: request.id ?? null,
          result: {},
        } satisfies JsonRpcResponse);
      }

      default: {
        telemetry.warn('Method not found', { method: request.method });
        // JSON-RPC errors should be HTTP 200 (Cursor may treat non-2xx as transport failure).
        return c.json({
          jsonrpc: '2.0',
          id: request.id ?? null,
          error: {
            code: -32601,
            message: `Method not found: ${request.method}`,
          },
        } satisfies JsonRpcResponse);
      }
    }
  } catch (error) {
    telemetry.error('RPC execution failed', error, {
      method: request.method,
    });

    return c.json({
      jsonrpc: '2.0',
      id: request.id ?? null,
      error: {
        code: -32000,
        message: 'Internal error',
      },
    } satisfies JsonRpcResponse, 500);
  }
});

// OpenAI-compatible tools endpoint
app.get('/tools', async (c) => {
  const telemetry = getTelemetry(c, SERVICE_NAME);

  const auth = validateRequest(c.req.raw, c.env);
  if (!auth.valid) {
    telemetry.warn('Authentication failed for /tools endpoint');
    return jsonError(c, auth.error || 'Unauthorized', 401, SERVICE_NAME);
  }

  const defaultSource = await getDefaultSource(c.env, undefined, undefined, telemetry);
  const tools = toolDefinitions
    .filter((t) => !(defaultSource && t.name === 'list_sources'))
    .map(tool => ({
    type: 'function' as const,
    function: {
      name: tool.name,
        description: defaultSource && (tool.name === 'describe_source' || tool.name === 'scope')
          ? `${tool.description} Default source is available; you may omit "source" to use it.`
          : tool.description,
        parameters: defaultSource && (tool.name === 'describe_source' || tool.name === 'scope')
          ? { ...tool.inputSchema, required: (tool.inputSchema?.required || []).filter((r) => r !== 'source') }
          : tool.inputSchema,
    },
  }));

  telemetry.info('Tools list retrieved', { count: tools.length });
  return c.json({ tools });
});

// 404 handler
app.notFound((c) => {
  const telemetry = getTelemetry(c, SERVICE_NAME);
  telemetry.warn('Route not found', { path: c.req.path });
  return c.json({
    error: 'Not Found',
    path: c.req.path,
  }, 404);
});

// Error handler
app.onError((err, c) => {
  const telemetry = getTelemetry(c, SERVICE_NAME);
  telemetry.error('Unhandled server error', err);
  return c.json({
    error: 'Internal Server Error',
  }, 500);
});

export default app;
