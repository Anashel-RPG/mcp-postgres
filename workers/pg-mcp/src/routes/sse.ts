/**
 * SSE (Server-Sent Events) transport routes for MCP
 *
 * Implements the MCP SSE transport protocol:
 * 1. Client connects to GET /sse with auth headers
 * 2. Server sends 'endpoint' event with message POST URL
 * 3. Client sends JSON-RPC requests to POST /sse/messages
 * 4. Server responds directly via the POST response (simpler than queuing)
 *
 * Note: This is a simplified SSE implementation that:
 * - Sends the endpoint URL on connect
 * - Sends periodic keepalives
 * - Does NOT poll for messages (responses go directly via POST /sse/messages)
 */

import { Hono } from 'hono';
import type { Env, JsonRpcRequest, JsonRpcResponse } from '../types';
import { validateRequest, extractUserContext } from '../utils/auth';
import { encodeSSE, createSSEHeaders, generateSessionId } from '../utils/sse';
import { toolDefinitions, executeTool } from '../tools';
import { getDefaultSource } from '../services/postgres';
import { getTelemetry } from '@shared/telemetry/middleware';

const SERVICE_NAME = 'pg-mcp';
const SERVICE_VERSION = '1.0.0';

export const sseRoutes = new Hono<{ Bindings: Env }>();

/**
 * SSE connection endpoint
 * GET /sse
 *
 * Establishes a persistent SSE connection and sends the message endpoint URL.
 * The connection stays open with keepalive pings until the client disconnects.
 * Clients POST JSON-RPC requests to the endpoint URL and get responses directly.
 *
 * Note: In Cloudflare Workers, we use an async generator pattern with sleep
 * to keep the connection alive and send periodic keepalives.
 */
sseRoutes.get('/sse', async (c) => {
  const telemetry = getTelemetry(c, SERVICE_NAME);

  // Validate authentication
  const auth = validateRequest(c.req.raw, c.env);
  if (!auth.valid) {
    telemetry.warn('SSE connection rejected: auth failed', { error: auth.error });
    return c.json({ error: auth.error || 'Unauthorized' }, 401);
  }

  // Generate session ID for this connection
  const sessionId = generateSessionId();
  telemetry.info('SSE connection established', { sessionId });

  // Get the base URL for the message endpoint
  const url = new URL(c.req.url);
  const messageEndpoint = `${url.origin}/sse/messages?sessionId=${sessionId}`;

  // Get CORS origin if present
  const origin = c.req.header('Origin');

  // Track if the client has disconnected
  const abortController = new AbortController();
  c.req.raw.signal.addEventListener('abort', () => {
    telemetry.info('SSE connection aborted by client', { sessionId });
    abortController.abort();
  });

  // Helper to sleep with abort support
  const sleep = (ms: number): Promise<void> => {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(resolve, ms);
      abortController.signal.addEventListener('abort', () => {
        clearTimeout(timeout);
        reject(new Error('aborted'));
      });
    });
  };

  // Create a persistent SSE stream using TransformStream
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();

  // Start the keepalive loop in the background
  (async () => {
    try {
      // Send the endpoint event immediately
      const endpointEvent = encodeSSE('endpoint', messageEndpoint);
      await writer.write(encoder.encode(endpointEvent));
      telemetry.info('SSE sent endpoint event', { sessionId, messageEndpoint });

      // Keep connection alive with periodic pings (every 15 seconds)
      // This runs until client disconnects or connection times out
      while (!abortController.signal.aborted) {
        await sleep(15000);
        // Send SSE comment as keepalive (doesn't trigger client event handlers)
        await writer.write(encoder.encode(': keepalive\n\n'));
      }
    } catch (error) {
      // Expected when client disconnects
      if ((error as Error).message !== 'aborted') {
        telemetry.warn('SSE stream error', { sessionId, error: String(error) });
      }
    } finally {
      telemetry.info('SSE connection closed', { sessionId });
      try {
        await writer.close();
      } catch {
        // Already closed
      }
    }
  })();

  return new Response(readable, {
    status: 200,
    headers: createSSEHeaders(origin || undefined),
  });
});

/**
 * SSE message endpoint
 * POST /sse/messages?sessionId=xxx
 *
 * Receives JSON-RPC requests and returns responses directly.
 * This is simpler than queuing responses to be sent via SSE.
 */
sseRoutes.post('/sse/messages', async (c) => {
  const telemetry = getTelemetry(c, SERVICE_NAME);

  // Get session ID from query (optional, for logging)
  const sessionId = c.req.query('sessionId') || 'unknown';

  // Validate authentication
  const auth = validateRequest(c.req.raw, c.env);
  if (!auth.valid) {
    telemetry.warn('SSE message rejected: auth failed', { sessionId, error: auth.error });
    return c.json({
      jsonrpc: '2.0',
      id: null,
      error: {
        code: -32001,
        message: auth.error || 'Unauthorized',
      },
    } satisfies JsonRpcResponse, 401);
  }

  // Parse JSON-RPC request
  let request: JsonRpcRequest;
  try {
    request = await c.req.json();
  } catch {
    telemetry.warn('SSE message: invalid JSON', { sessionId });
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
  if (request.jsonrpc !== '2.0' || !request.method) {
    telemetry.warn('SSE message: invalid JSON-RPC format', { sessionId });
    return c.json({
      jsonrpc: '2.0',
      id: request?.id ?? null,
      error: {
        code: -32600,
        message: 'Invalid Request',
      },
    } satisfies JsonRpcResponse, 400);
  }

  telemetry.info('SSE message received', { sessionId, method: request.method });

  // Process the JSON-RPC request and return response directly
  const response = await processJsonRpcRequest(request, c.env, c.req.raw, telemetry);

  return c.json(response);
});

/**
 * Process a JSON-RPC request and return the response
 * This is the same logic as the /rpc endpoint but extracted for reuse.
 */
async function processJsonRpcRequest(
  request: JsonRpcRequest,
  env: Env,
  rawRequest: Request,
  telemetry: ReturnType<typeof getTelemetry>
): Promise<JsonRpcResponse> {
  const userContext = extractUserContext(rawRequest);
  const startTime = Date.now();

  try {
    switch (request.method) {
      case 'initialize': {
        telemetry.info('SSE RPC initialize');
        return {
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
        };
      }

      case 'notifications/initialized': {
        telemetry.info('SSE RPC notifications/initialized');
        return {
          jsonrpc: '2.0',
          id: request.id ?? null,
          result: {},
        };
      }

      case 'tools/list': {
        const defaultSource = await getDefaultSource(env, userContext.userId, userContext.tenantId, telemetry);

        const tools = toolDefinitions
          .filter((t) => !(defaultSource && t.name === 'list_sources'))
          .map((tool) => {
            if (defaultSource && (tool.name === 'describe_source' || tool.name === 'scope')) {
              const inputSchema = {
                ...tool.inputSchema,
                required: (tool.inputSchema?.required || []).filter((r) => r !== 'source'),
              };
              const description = `${tool.description} Default source is available; you may omit "source" to use it.`;
              return { name: tool.name, description, inputSchema };
            }
            return { name: tool.name, description: tool.description, inputSchema: tool.inputSchema };
          });

        telemetry.info('SSE RPC tools/list', { toolCount: tools.length });

        return {
          jsonrpc: '2.0',
          id: request.id ?? null,
          result: { tools },
        };
      }

      case 'tools/call': {
        const params = request.params as { name: string; arguments?: Record<string, unknown> };
        if (!params?.name) {
          return {
            jsonrpc: '2.0',
            id: request.id ?? null,
            error: {
              code: -32602,
              message: 'Invalid params: name is required',
            },
          };
        }

        telemetry.info(`SSE RPC tools/call: ${params.name}`, { tool: params.name });

        const result = await executeTool(
          env,
          params.name,
          params.arguments || {},
          userContext.userId,
          userContext.tenantId,
          telemetry
        );

        telemetry.info(`SSE Tool completed: ${params.name}`, {
          tool: params.name,
          durationMs: Date.now() - startTime,
        });

        return {
          jsonrpc: '2.0',
          id: request.id ?? null,
          result,
        };
      }

      case 'ping': {
        return {
          jsonrpc: '2.0',
          id: request.id ?? null,
          result: {},
        };
      }

      default: {
        telemetry.warn('SSE method not found', { method: request.method });
        return {
          jsonrpc: '2.0',
          id: request.id ?? null,
          error: {
            code: -32601,
            message: `Method not found: ${request.method}`,
          },
        };
      }
    }
  } catch (error) {
    telemetry.error('SSE RPC execution failed', error, { method: request.method });
    return {
      jsonrpc: '2.0',
      id: request.id ?? null,
      error: {
        code: -32000,
        message: 'Internal error',
      },
    };
  }
}
