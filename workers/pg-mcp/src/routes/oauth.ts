/**
 * OAuth 2.0 routes for Claude Connector support
 *
 * This implements a simplified OAuth flow where:
 * - client_secret IS the MCP API key
 * - access_token returned IS the same MCP API key
 *
 * This allows Claude Connector to complete OAuth discovery and token exchange
 * while keeping authentication simple and consistent with direct API key auth.
 */

import { Hono } from 'hono';
import type {
  Env,
  OAuthAuthorizationServerMetadata,
  OAuthProtectedResourceMetadata,
  OAuthTokenRequest,
  OAuthTokenResponse,
} from '../types';
import { getTelemetry } from '@shared/telemetry/middleware';
import { timingSafeEqual } from '../utils/auth';

const SERVICE_NAME = 'pg-mcp';

export const oauthRoutes = new Hono<{ Bindings: Env }>();

/**
 * Get the issuer URL from environment or request
 */
function getIssuer(env: Env, request: Request): string {
  if (env.OAUTH_ISSUER) {
    return env.OAUTH_ISSUER;
  }
  // Fall back to request URL origin
  const url = new URL(request.url);
  return url.origin;
}

// ============ OAuth Discovery Endpoints (Public) ============

/**
 * OAuth Protected Resource Metadata (RFC 9728)
 * GET /.well-known/oauth-protected-resource
 *
 * Tells clients where to find the authorization server.
 */
oauthRoutes.get('/.well-known/oauth-protected-resource', (c) => {
  const telemetry = getTelemetry(c, SERVICE_NAME);
  const issuer = getIssuer(c.env, c.req.raw);

  telemetry.info('OAuth protected resource metadata requested');

  const metadata: OAuthProtectedResourceMetadata = {
    resource: issuer,
    authorization_servers: [issuer],
    scopes_supported: ['mcp'],
    bearer_methods_supported: ['header'],
  };

  return c.json(metadata);
});

/**
 * OAuth Authorization Server Metadata (RFC 8414)
 * GET /.well-known/oauth-authorization-server
 *
 * Tells clients about the OAuth endpoints and supported features.
 */
oauthRoutes.get('/.well-known/oauth-authorization-server', (c) => {
  const telemetry = getTelemetry(c, SERVICE_NAME);
  const issuer = getIssuer(c.env, c.req.raw);

  telemetry.info('OAuth authorization server metadata requested');

  const metadata: OAuthAuthorizationServerMetadata = {
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    token_endpoint_auth_methods_supported: [
      'client_secret_post',
      'client_secret_basic',
    ],
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'client_credentials'],
    scopes_supported: ['mcp'],
    service_documentation: `${issuer}/docs`,
  };

  return c.json(metadata);
});

// ============ OAuth Endpoints ============

/**
 * Authorization endpoint
 * GET /authorize
 *
 * Simplified flow: Since the client already has the secret (API key),
 * we just redirect back with a "code" that is the client_id.
 * The actual authentication happens at the token endpoint.
 */
oauthRoutes.get('/authorize', (c) => {
  const telemetry = getTelemetry(c, SERVICE_NAME);

  const clientId = c.req.query('client_id');
  const redirectUri = c.req.query('redirect_uri');
  const state = c.req.query('state');
  const responseType = c.req.query('response_type');

  telemetry.info('OAuth authorize request', {
    clientId,
    hasRedirectUri: !!redirectUri,
    hasState: !!state,
    responseType,
  });

  // Validate required parameters
  if (!redirectUri) {
    return c.json({ error: 'invalid_request', error_description: 'redirect_uri is required' }, 400);
  }

  if (responseType !== 'code') {
    return c.json({ error: 'unsupported_response_type', error_description: 'Only code flow is supported' }, 400);
  }

  // Build redirect URL with authorization code
  // The "code" is just the client_id - actual auth happens at token endpoint
  const redirectUrl = new URL(redirectUri);
  redirectUrl.searchParams.set('code', clientId || 'mcp');
  if (state) {
    redirectUrl.searchParams.set('state', state);
  }

  telemetry.info('OAuth authorize redirecting', { redirectUrl: redirectUrl.toString() });

  return c.redirect(redirectUrl.toString(), 302);
});

/**
 * Token endpoint
 * POST /oauth/token
 *
 * Exchanges the authorization code for an access token.
 * In our simplified model: client_secret = MCP API key = access_token
 */
oauthRoutes.post('/oauth/token', async (c) => {
  const telemetry = getTelemetry(c, SERVICE_NAME);

  // Parse request body (form-urlencoded)
  let tokenRequest: OAuthTokenRequest;
  const contentType = c.req.header('Content-Type') || '';

  if (contentType.includes('application/json')) {
    tokenRequest = await c.req.json();
  } else {
    // Form URL encoded (standard OAuth)
    const formData = await c.req.parseBody();
    tokenRequest = {
      grant_type: String(formData.grant_type || ''),
      client_id: String(formData.client_id || ''),
      client_secret: String(formData.client_secret || ''),
      code: String(formData.code || ''),
      redirect_uri: String(formData.redirect_uri || ''),
    };
  }

  // Also check for HTTP Basic auth (client_secret_basic method)
  const authHeader = c.req.header('Authorization');
  if (authHeader?.startsWith('Basic ')) {
    try {
      const decoded = atob(authHeader.slice(6));
      const [basicClientId, basicClientSecret] = decoded.split(':');
      if (!tokenRequest.client_id) tokenRequest.client_id = basicClientId;
      if (!tokenRequest.client_secret) tokenRequest.client_secret = basicClientSecret;
    } catch {
      // Ignore malformed Basic auth
    }
  }

  telemetry.info('OAuth token request', {
    grantType: tokenRequest.grant_type,
    hasClientId: !!tokenRequest.client_id,
    hasClientSecret: !!tokenRequest.client_secret,
    hasCode: !!tokenRequest.code,
  });

  // Validate grant type
  if (tokenRequest.grant_type !== 'authorization_code' && tokenRequest.grant_type !== 'client_credentials') {
    telemetry.warn('OAuth unsupported grant type', { grantType: tokenRequest.grant_type });
    return c.json(
      { error: 'unsupported_grant_type', error_description: 'Only authorization_code and client_credentials are supported' },
      400
    );
  }

  // The client_secret IS the MCP API key
  const clientSecret = tokenRequest.client_secret;
  if (!clientSecret) {
    telemetry.warn('OAuth missing client_secret');
    return c.json({ error: 'invalid_client', error_description: 'client_secret is required' }, 401);
  }

  // Validate the client_secret against our MCP_API_KEY
  const mcpApiKey = c.env.MCP_API_KEY;
  if (!mcpApiKey) {
    telemetry.error('OAuth: MCP_API_KEY not configured');
    return c.json({ error: 'server_error', error_description: 'Server not configured' }, 500);
  }

  if (!timingSafeEqual(clientSecret, mcpApiKey)) {
    telemetry.warn('OAuth invalid client_secret');
    return c.json({ error: 'invalid_client', error_description: 'Invalid client credentials' }, 401);
  }

  // Success! Return the access token (which is the same as the API key)
  const response: OAuthTokenResponse = {
    access_token: clientSecret, // The API key IS the access token
    token_type: 'Bearer',
    expires_in: 86400 * 365, // 1 year (effectively no expiry for API keys)
    scope: 'mcp',
  };

  telemetry.info('OAuth token issued successfully', {
    clientId: tokenRequest.client_id,
  });

  return c.json(response);
});
