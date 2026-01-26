import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { Env, ChatMessage } from './types';
import {
  AuthConfig,
  isSetupComplete,
  validateSession,
  createSessionCookie,
  createLogoutCookie,
} from './services/auth-config';
import { ChatSession } from './services/chat-session';
import { LlmService, createStreamResponse } from './services/llm-service';
import { McpClient } from './services/mcp-client';
import { telemetryMiddleware, getTelemetry, jsonHealth, jsonError } from '@shared/telemetry/middleware';
import {
  HealthChecker,
  createConfigCheck,
  createDurableObjectCheck,
} from '@shared/telemetry/health';

// Export Durable Objects
export { AuthConfig, ChatSession };

// Service configuration
const SERVICE_NAME = 'llm-app';
const SERVICE_VERSION = '1.0.0';

const app = new Hono<{ Bindings: Env }>();

function buildChatSessionDoName(authSessionId: string, conversationId: string): string {
  // Durable Object names are just strings; we namespace by auth session to prevent
  // accidental cross-user sharing when a client omits sessionId (previously fell back to "default").
  // Keep it simple + deterministic.
  const safeAuth = (authSessionId || 'anon').trim() || 'anon';
  const safeConv = (conversationId || 'default').trim() || 'default';
  return `${safeAuth}:${safeConv}`;
}

function withSecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);

  // Set CSP as an HTTP response header so directives like `frame-ancestors` actually apply.
  headers.set('Content-Security-Policy', [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "script-src 'self' https://static.cloudflareinsights.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "connect-src 'self' http://localhost:* http://127.0.0.1:*",
    "img-src 'self' data: https:",
    "form-action 'self'",
  ].join('; '));

  // Low-noise hardening; safe for SPA assets + API responses.
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function parseCsvList(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  return value.split(',').map(s => s.trim()).filter(Boolean);
}

function isLocalhostOrigin(origin: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
}

// CORS configuration
app.use('/api/*', cors({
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
  allowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization'],
  exposeHeaders: ['X-CF-Ray'],
  credentials: true,
  maxAge: 86400,
}));

function appendVary(existing: string | null, value: string): string {
  const parts = (existing || '').split(',').map((s) => s.trim()).filter(Boolean);
  const lower = new Set(parts.map((p) => p.toLowerCase()));
  if (!lower.has(value.toLowerCase())) parts.push(value);
  return parts.join(', ');
}

// Security: Vary on Origin because we set dynamic Access-Control-Allow-Origin.
app.use('/api/*', async (c, next) => {
  await next();
  const prev = c.res.headers.get('Vary');
  c.res.headers.set('Vary', appendVary(prev, 'Origin'));
});

// Telemetry middleware - adds logging to all API requests
app.use('/api/*', telemetryMiddleware({
  service: SERVICE_NAME,
  version: SERVICE_VERSION,
}));

// ============ Public API Routes ============

// Comprehensive health check endpoint
app.get('/api/health', async (c) => {
  const telemetry = getTelemetry(c, SERVICE_NAME);
  const startTime = Date.now();

  try {
    const checker = new HealthChecker({
      service: SERVICE_NAME,
      version: SERVICE_VERSION,
    });

    // Register config check - OpenAI configuration (direct API)
    checker.register('config', createConfigCheck(
      ['MCP_SERVER_URL', 'SESSION_TTL', 'TOTP_ISSUER', 'TOTP_ACCOUNT', 'OPENAI_API_KEY'],
      ['MCP_API_KEY', 'DEFAULT_MODEL']
    )(c.env as unknown as Record<string, unknown>));

    // Surface the exact MCP_SERVER_URL that this deployed worker is using.
    checker.register('mcpServerUrl', async () => ({
      name: 'mcpServerUrl',
      status: c.env.MCP_SERVER_URL ? 'pass' : 'fail',
      componentType: 'config',
      observedValue: c.env.MCP_SERVER_URL || '(unset)',
      durationMs: 0,
      message: c.env.MCP_SERVER_URL ? undefined : 'MCP_SERVER_URL is not set',
    }));

    // Register Durable Object checks
    checker.register('authConfig', createDurableObjectCheck('AUTH_CONFIG', () => {
      try {
        const id = c.env.AUTH_CONFIG.idFromName('health-check');
        return c.env.AUTH_CONFIG.get(id);
      } catch {
        return null;
      }
    }));

    checker.register('chatSession', createDurableObjectCheck('CHAT_SESSION', () => {
      try {
        const id = c.env.CHAT_SESSION.idFromName('health-check');
        return c.env.CHAT_SESSION.get(id);
      } catch {
        return null;
      }
    }));

    // Register pg-mcp connectivity check
    const mcpHeaders: Record<string, string> = {};
    const mcpApiKey = typeof c.env.MCP_API_KEY === 'string' ? c.env.MCP_API_KEY.trim() : '';
    if (mcpApiKey) mcpHeaders['X-API-Key'] = mcpApiKey;
    checker.register('pgMcp', async () => {
      const start = Date.now();
      const url = new URL('/health', c.env.MCP_SERVER_URL).toString();

      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 5000);
        const response = c.env.PG_MCP
          ? await c.env.PG_MCP.fetch(url, { method: 'GET', headers: mcpHeaders, signal: controller.signal })
          : await fetch(url, { method: 'GET', headers: mcpHeaders, signal: controller.signal });
        clearTimeout(timeout);

        const durationMs = Date.now() - start;

        // Capture a small snippet for logs only (do not return to clients).
        let snippet = '';
        try {
          snippet = (await response.text()).trim().slice(0, 200);
        } catch {
          snippet = '';
        }
        if (snippet) {
          telemetry.warn('pg-mcp health response snippet', { status: response.status, snippet });
        }

        if (!response.ok) {
          return {
            name: 'pg-mcp',
            status: 'fail' as const,
            componentType: 'service' as const,
            observedValue: response.status,
            durationMs,
            message: `Service returned ${response.status} (url=${url})`,
          };
        }

        if (durationMs > 2000) {
          return {
            name: 'pg-mcp',
            status: 'warn' as const,
            componentType: 'service' as const,
            observedValue: durationMs,
            observedUnit: 'ms',
            durationMs,
            message: `Service responding slowly (url=${url})`,
          };
        }

        return {
          name: 'pg-mcp',
          status: 'pass' as const,
          componentType: 'service' as const,
          observedValue: durationMs,
          observedUnit: 'ms',
          durationMs,
        };
      } catch (e) {
        const durationMs = Date.now() - start;
        return {
          name: 'pg-mcp',
          status: 'fail' as const,
          componentType: 'service' as const,
          durationMs,
          message: `Connection failed (url=${url})`,
        };
      }
    });

    const { status, checks } = await checker.run(telemetry, true);
    const durationMs = Date.now() - startTime;

    return jsonHealth(
      c,
      status,
      SERVICE_NAME,
      SERVICE_VERSION,
      checks as any,
      durationMs
    );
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

// ============ Auth Routes ============

// Get setup status
app.get('/api/setup/status', async (c) => {
  const telemetry = getTelemetry(c, SERVICE_NAME);
  const setupComplete = await isSetupComplete(c.env, telemetry);
  telemetry.debug('Setup status checked', { setupComplete });
  return c.json({ setupComplete });
});

// Initialize setup (get QR code)
app.post('/api/setup/init', async (c) => {
  const telemetry = getTelemetry(c, SERVICE_NAME);

  const setupComplete = await isSetupComplete(c.env, telemetry);
  if (setupComplete) {
    telemetry.warn('Setup init attempted but already complete');
    return jsonError(c, 'Setup already complete', 400, SERVICE_NAME);
  }

  const startTime = Date.now();
  const id = c.env.AUTH_CONFIG.idFromName('global');
  const stub = c.env.AUTH_CONFIG.get(id);

  const response = await stub.fetch('http://internal/setup/init', {
    method: 'POST',
    headers: {
      'X-TOTP-Issuer': c.env.TOTP_ISSUER,
      'X-TOTP-Account': c.env.TOTP_ACCOUNT,
    },
  });

  const data = await response.json();
  telemetry.info('Setup initialized', { success: response.ok, durationMs: Date.now() - startTime });
  return c.json(data as object, response.status as 200 | 400 | 500);
});

// Verify setup code
app.post('/api/setup/verify', async (c) => {
  const telemetry = getTelemetry(c, SERVICE_NAME);

  const setupComplete = await isSetupComplete(c.env, telemetry);
  if (setupComplete) {
    telemetry.warn('Setup verify attempted but already complete');
    return jsonError(c, 'Setup already complete', 400, SERVICE_NAME);
  }

  const startTime = Date.now();
  const body = await c.req.json();
  const id = c.env.AUTH_CONFIG.idFromName('global');
  const stub = c.env.AUTH_CONFIG.get(id);

  const response = await stub.fetch('http://internal/setup/verify', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  const data = await response.json() as { success?: boolean; error?: string };
  telemetry.info('Setup verification', { success: data.success, durationMs: Date.now() - startTime });
  return c.json(data, response.status as 200 | 400 | 401 | 500);
});

// Login
app.post('/api/auth/login', async (c) => {
  const telemetry = getTelemetry(c, SERVICE_NAME);

  const setupComplete = await isSetupComplete(c.env, telemetry);
  if (!setupComplete) {
    telemetry.warn('Login attempted but setup not complete');
    return jsonError(c, 'Setup not complete', 400, SERVICE_NAME);
  }

  const startTime = Date.now();
  const body = await c.req.json();
  const id = c.env.AUTH_CONFIG.idFromName('global');
  const stub = c.env.AUTH_CONFIG.get(id);

  const clientIp = c.req.header('CF-Connecting-IP') || 'unknown';

  const response = await stub.fetch('http://internal/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'CF-Connecting-IP': clientIp,
      'X-Session-TTL': c.env.SESSION_TTL,
    },
    body: JSON.stringify(body),
  });

  const data = await response.json() as { success?: boolean; sessionId?: string; expiresAt?: number };

  if (data.success && data.sessionId && data.expiresAt) {
    const isSecure = c.req.url.startsWith('https');
    const cookie = createSessionCookie(data.sessionId, data.expiresAt, isSecure);

    telemetry.info('Login successful', { durationMs: Date.now() - startTime });
    return c.json(
      { success: true },
      {
        status: 200,
        headers: { 'Set-Cookie': cookie },
      }
    );
  }

  telemetry.warn('Login failed', { status: response.status, durationMs: Date.now() - startTime });
  return c.json(data, response.status as 200 | 400 | 401 | 429 | 500);
});

// Check session
app.get('/api/auth/session', async (c) => {
  const telemetry = getTelemetry(c, SERVICE_NAME);
  const { valid } = await validateSession(c.req.raw, c.env, telemetry);
  telemetry.debug('Session check', { authenticated: valid });
  return c.json({ authenticated: valid });
});

// Logout
app.post('/api/auth/logout', async (c) => {
  const telemetry = getTelemetry(c, SERVICE_NAME);

  const startTime = Date.now();
  const { valid, sessionId } = await validateSession(c.req.raw, c.env, telemetry);

  if (valid && sessionId) {
    const id = c.env.AUTH_CONFIG.idFromName('global');
    const stub = c.env.AUTH_CONFIG.get(id);
    await stub.fetch('http://internal/logout', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ sessionId }),
    });
  }

  telemetry.info('Logout completed', { durationMs: Date.now() - startTime });
  return c.json(
    { success: true },
    {
      headers: { 'Set-Cookie': createLogoutCookie() },
    }
  );
});

// ============ Auth Middleware ============

/**
 * Auth middleware that requires TOTP session for all protected routes.
 */
const requireAuth = async (c: any, next: () => Promise<void>) => {
  const telemetry = getTelemetry(c, SERVICE_NAME);

  const setupComplete = await isSetupComplete(c.env, telemetry);
  if (!setupComplete) {
    telemetry.warn('Setup not complete', { path: c.req.path });
    return c.json({
      success: false,
      code: 'SETUP_REQUIRED',
    }, 503);
  }

  const { valid, sessionId } = await validateSession(c.req.raw, c.env, telemetry);
  if (!valid) {
    telemetry.warn('Unauthorized access attempt', { path: c.req.path });
    return c.json({
      success: false,
      code: 'AUTH_REQUIRED',
    }, 401);
  }

  // Make auth session id available to downstream handlers.
  // Hono context is typed as `any` here, so `set` is safe.
  if (sessionId) {
    try { c.set('authSessionId', sessionId); } catch { /* ignore */ }
  }
  return next();
};

// ============ Protected API Routes ============

// Get available tools
app.get('/api/tools', requireAuth, async (c) => {
  const telemetry = getTelemetry(c, SERVICE_NAME);

  const startTime = Date.now();
  try {
    const client = new McpClient(c.env, telemetry);
    const { tools, meta } = await client.listToolsWithMeta();
    const durationMs = Date.now() - startTime;
    telemetry.info('Tools retrieved', { count: tools.length, durationMs, mcpDurationMs: meta.durationMs });
    return c.json({
      tools,
      durationMs,
      timing: {
        mcpDurationMs: meta.durationMs,
        // NOTE: `usedServiceBinding` omitted to avoid leaking infrastructure details.
      },
    });
  } catch (error) {
    telemetry.error('Failed to get tools', error, { durationMs: Date.now() - startTime });
    return jsonError(c, 'Failed to get tools', 500, SERVICE_NAME);
  }
});

// Get chat messages
app.get('/api/chat/messages', requireAuth, async (c) => {
  const telemetry = getTelemetry(c, SERVICE_NAME);

  const conversationId = c.req.query('sessionId') || 'default';
  const authSessionId = (typeof c.get === 'function' ? c.get('authSessionId') : undefined) || 'anon';
  const doName = buildChatSessionDoName(String(authSessionId), String(conversationId));

  const id = c.env.CHAT_SESSION.idFromName(doName);
  const stub = c.env.CHAT_SESSION.get(id);

  const response = await stub.fetch('http://internal/messages');
  const data = await response.json();
  return c.json(data as object);
});

// Send chat message (non-streaming)
app.post('/api/chat', requireAuth, async (c) => {
  const telemetry = getTelemetry(c, SERVICE_NAME);

  const startTime = Date.now();
  const body = await c.req.json() as {
    message: string;
    displayMessage?: string;
    hiddenInstructions?: string;
    sessionId?: string;
    uiLanguage?: string;
  };
  const { message, sessionId: conversationId = 'default' } = body;
  const displayMessage = typeof body.displayMessage === 'string' ? body.displayMessage : undefined;
  const hiddenInstructions = typeof body.hiddenInstructions === 'string' ? body.hiddenInstructions : undefined;
  const uiLanguage = typeof body.uiLanguage === 'string' ? body.uiLanguage.trim().toLowerCase() : undefined;

  if (!message) {
    return jsonError(c, 'message is required', 400, SERVICE_NAME);
  }

  // Get existing messages
  const authSessionId = (typeof c.get === 'function' ? c.get('authSessionId') : undefined) || 'anon';
  const doName = buildChatSessionDoName(String(authSessionId), String(conversationId));
  const chatId = c.env.CHAT_SESSION.idFromName(doName);
  const chatStub = c.env.CHAT_SESSION.get(chatId);

  const historyResponse = await chatStub.fetch('http://internal/messages');
  const history = await historyResponse.json() as { messages: ChatMessage[] };

  // Persist ONLY the displayMessage (never persist hidden instructions).
  const persistedUserMessage: ChatMessage = {
    id: crypto.randomUUID(),
    role: 'user',
    content: (displayMessage && displayMessage.trim()) ? displayMessage : message,
    timestamp: new Date().toISOString(),
  };

  await chatStub.fetch('http://internal/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(persistedUserMessage),
  });

  // Get LLM response
  telemetry.info('Calling LLM', { sessionId: conversationId, messageLength: message.length, hasHiddenInstructions: Boolean(hiddenInstructions && hiddenInstructions.trim()) });
  const llm = new LlmService(c.env, telemetry);
  const llmUserMessage: ChatMessage = { ...persistedUserMessage, content: message };
  const result = await llm.chat([...history.messages, llmUserMessage], { hiddenInstructions });

  // Add assistant message
  const assistantMessage: ChatMessage = {
    id: crypto.randomUUID(),
    role: 'assistant',
    content: result.content,
    toolInvocations: result.toolInvocations,
    timestamp: new Date().toISOString(),
    processingTimeMs: result.processingTimeMs,
  };

  await chatStub.fetch('http://internal/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(assistantMessage),
  });

  telemetry.info('Chat completed', {
    processingTimeMs: result.processingTimeMs,
    toolCount: result.toolInvocations?.length || 0,
    durationMs: Date.now() - startTime,
  });

  return c.json({
    message: assistantMessage,
    messageText: assistantMessage.content,
    sessionId: conversationId,
  });
});

// Send chat message (streaming)
app.post('/api/chat/stream', requireAuth, async (c) => {
  const telemetry = getTelemetry(c, SERVICE_NAME);

  const body = await c.req.json() as {
    message: string;
    displayMessage?: string;
    hiddenInstructions?: string;
    sessionId?: string;
    uiLanguage?: string;
  };
  const { message, sessionId: conversationId = 'default' } = body;
  const displayMessage = typeof body.displayMessage === 'string' ? body.displayMessage : undefined;
  const hiddenInstructions = typeof body.hiddenInstructions === 'string' ? body.hiddenInstructions : undefined;
  const uiLanguage =
    (typeof body.uiLanguage === 'string' ? body.uiLanguage : undefined) ??
    c.req.header('x-ui-language') ??
    c.req.header('X-UI-Language');
  const normalizedUiLanguage = typeof uiLanguage === 'string' ? uiLanguage.trim().toLowerCase() : undefined;

  if (!message) {
    return jsonError(c, 'message is required', 400, SERVICE_NAME);
  }

  telemetry.info('Starting chat stream', {
    sessionId: conversationId,
    messageLength: message.length,
    hasHiddenInstructions: Boolean(hiddenInstructions && hiddenInstructions.trim()),
  });

  // Get existing messages
  const authSessionId = (typeof c.get === 'function' ? c.get('authSessionId') : undefined) || 'anon';
  const doName = buildChatSessionDoName(String(authSessionId), String(conversationId));
  const chatId = c.env.CHAT_SESSION.idFromName(doName);
  const chatStub = c.env.CHAT_SESSION.get(chatId);

  const historyResponse = await chatStub.fetch('http://internal/messages');
  const history = await historyResponse.json() as { messages: ChatMessage[] };

  const messagesToSend: ChatMessage[] = [...history.messages];

  // Persist ONLY the displayMessage (never persist hidden instructions).
  const persistedUserMessage: ChatMessage = {
    id: crypto.randomUUID(),
    role: 'user',
    content: (displayMessage && displayMessage.trim()) ? displayMessage : message,
    timestamp: new Date().toISOString(),
  };

  await chatStub.fetch('http://internal/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(persistedUserMessage),
  });

  const llmUserMessage: ChatMessage = { ...persistedUserMessage, content: message };
  messagesToSend.push(llmUserMessage);

  // Stream LLM response
  const llm = new LlmService(c.env, telemetry);
  const generator = llm.streamChat(messagesToSend, conversationId, { hiddenInstructions, uiLanguage: normalizedUiLanguage });

  // Wrap generator to save message on completion
  async function* wrappedGenerator() {
    let content = '';
    const toolInvocations: any[] = [];
    let processingTimeMs = 0;
    let totalUsage = { promptTokens: 0, completionTokens: 0 };
    yield { type: 'trace' as const, phase: 'server_received' as const, at: new Date().toISOString() };

    try {
      for await (const event of generator) {
        if (event.type !== 'done') {
          yield event;
        }

        if (event.type === 'text') {
          content += event.content;
        } else if (event.type === 'tool_start') {
          toolInvocations.push(event.invocation);
        } else if (event.type === 'tool_complete') {
          const inv = toolInvocations.find(t => t.id === event.id);
          if (inv) {
            inv.status = 'completed';
            inv.result = event.result;
            inv.completedAt = new Date().toISOString();
          }
        } else if (event.type === 'tool_error') {
          const inv = toolInvocations.find(t => t.id === event.id);
          if (inv) {
            inv.status = 'error';
            inv.error = event.error;
            inv.completedAt = new Date().toISOString();
          }
        } else if (event.type === 'done') {
          processingTimeMs = event.processingTimeMs || 0;

          if (event.usage) {
            totalUsage = {
              promptTokens: event.usage.promptTokens || 0,
              completionTokens: event.usage.completionTokens || 0,
            };
          }

          // Save assistant message
          const assistantMessage: ChatMessage = {
            id: crypto.randomUUID(),
            role: 'assistant',
            content,
            toolInvocations,
            timestamp: new Date().toISOString(),
            processingTimeMs,
          };

          await chatStub.fetch('http://internal/messages', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(assistantMessage),
          });

          telemetry.info('Chat stream completed', {
            processingTimeMs,
            toolCount: toolInvocations.length,
            usage: totalUsage,
          });

          yield event;
        }
      }
    } catch (error) {
      telemetry.error('Chat stream failed', error, { sessionId: conversationId });
      yield { type: 'trace' as const, phase: 'llm_error' as const, at: new Date().toISOString() };
      yield {
        type: 'error' as const,
        error: 'An error occurred while processing your request.',
      };
    }
  }

  const origin = c.req.header('Origin');
  return createStreamResponse(wrappedGenerator(), origin);
});

// Clear chat history
app.delete('/api/chat/messages', requireAuth, async (c) => {
  const telemetry = getTelemetry(c, SERVICE_NAME);

  const conversationId = c.req.query('sessionId') || 'default';
  const authSessionId = (typeof c.get === 'function' ? c.get('authSessionId') : undefined) || 'anon';
  const doName = buildChatSessionDoName(String(authSessionId), String(conversationId));
  const id = c.env.CHAT_SESSION.idFromName(doName);
  const stub = c.env.CHAT_SESSION.get(id);

  await stub.fetch('http://internal/messages', {
    method: 'DELETE',
  });

  telemetry.info('Chat history cleared', { sessionId: conversationId });
  return c.json({ success: true });
});

// Execute tool directly (for "view tool output" feature)
app.post('/api/tools/execute', requireAuth, async (c) => {
  const telemetry = getTelemetry(c, SERVICE_NAME);

  const startTime = Date.now();
  const { name, args } = await c.req.json() as {
    name: string;
    args: Record<string, unknown>;
  };

  if (!name) {
    return jsonError(c, 'name is required', 400, SERVICE_NAME);
  }

  try {
    const client = new McpClient(c.env, telemetry);
    const { success, result, error, meta } = await client.executeToolWithMeta(name, args || {});
    const durationMs = Date.now() - startTime;
    telemetry.info('Tool executed', { name, durationMs, mcpDurationMs: meta.durationMs, success });
    const resultWithTrace = success && result && typeof result === 'object'
      ? {
          ...(result as Record<string, unknown>),
          _trace: {
            llm_app: { tool_ms: durationMs },
            mcp_rpc: {
              duration_ms: meta.durationMs,
              // NOTE: We intentionally omit `url` and `used_service_binding` from the client-facing trace
              // to avoid leaking infrastructure details (deployment URLs, service binding configuration).
            },
          },
        }
      : result;
    return c.json({
      success,
      result: resultWithTrace,
      error: success ? undefined : 'Tool execution failed',
      durationMs,
      timing: {
        mcpDurationMs: meta.durationMs,
        // NOTE: `usedServiceBinding` omitted to avoid leaking infrastructure details.
      },
    }, success ? 200 : 500);
  } catch (error) {
    telemetry.error('Tool execution failed', error, { name, durationMs: Date.now() - startTime });
    return jsonError(c, 'Tool execution failed', 500, SERVICE_NAME);
  }
});

// 404 for API routes
app.all('/api/*', (c) => {
  const telemetry = getTelemetry(c, SERVICE_NAME);
  telemetry.warn('API route not found', { path: c.req.path });
  return c.json({
    error: 'Not found',
  }, 404);
});

// ============ Frontend (Assets + SPA fallback) ============

// Browser default: some UAs probe /favicon.ico even if we set a <link rel="icon">.
app.get('/favicon.ico', (c) => c.redirect('/favicon.svg', 302));

// Serve static assets via the Worker so we can attach security headers consistently.
app.all('*', async (c) => {
  if (!c.env.ASSETS) return c.text('Not found', 404);

  const assetResp = await c.env.ASSETS.fetch(c.req.raw);
  if (assetResp.status !== 404) return withSecurityHeaders(assetResp);

  const accept = c.req.header('accept') || '';
  if (!accept.includes('text/html')) return withSecurityHeaders(assetResp);

  const indexUrl = new URL('/index.html', c.req.url);
  const indexResp = await c.env.ASSETS.fetch(new Request(indexUrl.toString(), c.req.raw));
  return withSecurityHeaders(indexResp);
});

export default app;
