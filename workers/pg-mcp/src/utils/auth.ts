import type { Env, ApiKeyScope } from '../types';

/**
 * Timing-safe string comparison to prevent timing attacks
 */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) {
    // Still do the comparison to maintain constant time
    let result = 0;
    for (let i = 0; i < a.length; i++) {
      result |= a.charCodeAt(i) ^ (b.charCodeAt(i % b.length) || 0);
    }
    return false;
  }

  let result = 0;
  for (let i = 0; i < a.length; i++) {
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return result === 0;
}

/**
 * Extract API key from request headers
 * Supports multiple header formats for compatibility with different clients:
 * - X-MCP-API-Key (preferred)
 * - X-API-Key (common)
 * - mcp_api_key (ElevenLabs legacy)
 * - Authorization: Bearer <token>
 */
export function extractApiKey(request: Request): string | null {
  // Check X-MCP-API-Key header first (preferred)
  const mcpKey = request.headers.get('X-MCP-API-Key');
  if (mcpKey) return mcpKey;

  // Check X-API-Key header (common)
  const apiKey = request.headers.get('X-API-Key');
  if (apiKey) return apiKey;

  // Check mcp_api_key header (ElevenLabs legacy format)
  const elevenLabsKey = request.headers.get('mcp_api_key');
  if (elevenLabsKey) return elevenLabsKey;

  // Check Authorization Bearer token
  const auth = request.headers.get('Authorization');
  if (auth?.startsWith('Bearer ')) {
    return auth.slice(7);
  }

  return null;
}

/**
 * Resolve API key to scope level
 */
export function resolveApiKeyScope(key: string | null, env: Env): ApiKeyScope {
  if (!key) return 'none';

  // Check full access key
  if (env.MCP_API_KEY && timingSafeEqual(key, env.MCP_API_KEY)) {
    return 'full';
  }

  return 'none';
}

/**
 * Check if MCP auth is configured
 */
export function isMcpAuthConfigured(env: Env): boolean {
  return !!env.MCP_API_KEY;
}

function allowUnauthenticated(env: Env): boolean {
  return String(env.ALLOW_UNAUTHENTICATED || '').toLowerCase() === 'true';
}

/**
 * Validate request and return scope
 */
export function validateRequest(request: Request, env: Env): {
  valid: boolean;
  scope: ApiKeyScope;
  error?: string;
} {
  // Fail-closed by default: if MCP_API_KEY is missing, deny all.
  // Allow unauthenticated access ONLY when explicitly enabled (development escape hatch).
  if (!isMcpAuthConfigured(env)) {
    if (allowUnauthenticated(env)) {
      return { valid: true, scope: 'full' };
    }
    return { valid: false, scope: 'none', error: 'Server not configured (MCP_API_KEY missing)' };
  }

  const apiKey = extractApiKey(request);
  if (!apiKey) {
    return { valid: false, scope: 'none', error: 'Missing API key' };
  }

  const scope = resolveApiKeyScope(apiKey, env);
  if (scope === 'none') {
    return { valid: false, scope: 'none', error: 'Invalid API key' };
  }

  return { valid: true, scope };
}

/**
 * Extract user context from headers (for RLS)
 */
export function extractUserContext(request: Request): {
  userId?: string;
  tenantId?: string;
} {
  return {
    userId: request.headers.get('X-User-Id') || undefined,
    tenantId: request.headers.get('X-Tenant-Id') || undefined,
  };
}
