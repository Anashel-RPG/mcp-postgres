import type { AuthState, Session, Env } from '../types';
import { generateTotpSecret, verifyTotp, generateOtpAuthUri, generateQrCodeSvg } from '../lib/totp';
import { createTelemetry } from '@shared/telemetry';
import type { Telemetry } from '@shared/telemetry';

const SESSION_COOKIE_NAME = 'session';
const MAX_LOGIN_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000; // 15 minutes

interface LoginAttempts {
  count: number;
  firstAttemptAt: number;
  lockedUntil?: number;
}

/**
 * Durable Object for auth configuration
 * Stores TOTP secret and manages sessions
 */
export class AuthConfig implements DurableObject {
  private state: DurableObjectState;
  private authState: AuthState | null = null;
  private sessions: Map<string, Session> = new Map();
  private loginAttempts: Map<string, LoginAttempts> = new Map();
  private initialized = false;

  constructor(state: DurableObjectState) {
    this.state = state;
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) return;

    // Load auth state
    this.authState = await this.state.storage.get<AuthState>('authState') || {
      setupComplete: false,
    };

    // Load sessions
    const sessionData = await this.state.storage.list<Session>({ prefix: 'session:' });
    for (const [key, session] of sessionData) {
      const sessionId = key.slice(8);
      if (session.expiresAt > Date.now()) {
        this.sessions.set(sessionId, session);
      } else {
        // Clean up expired session
        await this.state.storage.delete(key);
      }
    }

    this.initialized = true;
  }

  private generateSessionId(): string {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  async fetch(request: Request): Promise<Response> {
    const telemetry = createTelemetry(request, 'llm-app-auth-config-do');
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      await this.ensureInitialized();

      // Health ping (used by llm-app /api/health)
      if (path === '/ping' && request.method === 'GET') {
        telemetry.info('Durable Object ping', {
          durableObject: 'AuthConfig',
          setupComplete: this.authState?.setupComplete ?? false,
        });
        return Response.json({
          ok: true,
          durableObject: 'AuthConfig',
          setupComplete: this.authState?.setupComplete ?? false,
        });
      }

      // Get setup status
      if (path === '/status' && request.method === 'GET') {
        return Response.json({
          setupComplete: this.authState?.setupComplete ?? false,
        });
      }

      // Initialize setup (generate TOTP secret)
      if (path === '/setup/init' && request.method === 'POST') {
        if (this.authState?.setupComplete) {
          return Response.json({ error: 'Setup already complete' }, { status: 400 });
        }

        // Get issuer and account from headers
        const issuer = request.headers.get('X-TOTP-Issuer') || 'DataChat';
        const account = request.headers.get('X-TOTP-Account') || 'admin';

        // Generate new secret
        const secret = generateTotpSecret();
        const otpauthUri = generateOtpAuthUri(secret, issuer, account);
        const qrSvg = await generateQrCodeSvg(otpauthUri, 240);

        // Store secret (but don't mark setup complete yet)
        this.authState = {
          ...(this.authState ?? { setupComplete: false }),
          totpSecretB32: secret,
          createdAt: Date.now(),
        };
        await this.state.storage.put('authState', this.authState);

        return Response.json({
          otpauthUri,
          qrSvg,
          secretB32: secret, // Show to user for manual entry
          issuer,
          account,
        });
      }

      // Verify TOTP and complete setup
      if (path === '/setup/verify' && request.method === 'POST') {
        if (this.authState?.setupComplete) {
          return Response.json({ error: 'Setup already complete' }, { status: 400 });
        }

        if (!this.authState?.totpSecretB32) {
          return Response.json({ error: 'Setup not initialized' }, { status: 400 });
        }

        const body = await request.json() as { code: string };
        const code = body.code?.replace(/\s/g, '');

        if (!code || !/^\d{6}$/.test(code)) {
          return Response.json({ error: 'Invalid code format' }, { status: 400 });
        }

        const { valid } = await verifyTotp(this.authState.totpSecretB32, code);

        if (!valid) {
          return Response.json({ error: 'Invalid code' }, { status: 401 });
        }

        // Mark setup complete
        this.authState.setupComplete = true;
        await this.state.storage.put('authState', this.authState);

        return Response.json({
          success: true,
          message: 'Setup complete',
        });
      }

      // Login with TOTP
      if (path === '/login' && request.method === 'POST') {
        if (!this.authState?.setupComplete || !this.authState.totpSecretB32) {
          return Response.json({ error: 'Setup not complete' }, { status: 400 });
        }

        // Get client IP for rate limiting
        const clientIp = request.headers.get('CF-Connecting-IP') || 'unknown';
        const attempts = this.loginAttempts.get(clientIp) || { count: 0, firstAttemptAt: Date.now() };

        // Check lockout
        if (attempts.lockedUntil && attempts.lockedUntil > Date.now()) {
          const remainingMs = attempts.lockedUntil - Date.now();
          return Response.json({
            error: 'Too many attempts. Please try again later.',
            retryAfterMs: remainingMs,
          }, { status: 429 });
        }

        // Reset attempts if window expired (1 hour)
        if (Date.now() - attempts.firstAttemptAt > 60 * 60 * 1000) {
          attempts.count = 0;
          attempts.firstAttemptAt = Date.now();
          delete attempts.lockedUntil;
        }

        const body = await request.json() as { code: string };
        const code = body.code?.replace(/\s/g, '');

        if (!code || !/^\d{6}$/.test(code)) {
          return Response.json({ error: 'Invalid code format' }, { status: 400 });
        }

        const { valid } = await verifyTotp(this.authState.totpSecretB32, code);

        if (!valid) {
          // Increment failed attempts
          attempts.count++;
          if (attempts.count >= MAX_LOGIN_ATTEMPTS) {
            attempts.lockedUntil = Date.now() + LOCKOUT_DURATION_MS;
          }
          this.loginAttempts.set(clientIp, attempts);

          return Response.json({
            error: 'Invalid code',
            attemptsRemaining: Math.max(0, MAX_LOGIN_ATTEMPTS - attempts.count),
          }, { status: 401 });
        }

        // Reset attempts on successful login
        this.loginAttempts.delete(clientIp);

        // Create session
        const sessionTtl = parseInt(request.headers.get('X-Session-TTL') || '86400') * 1000;
        const sessionId = this.generateSessionId();
        const session: Session = {
          id: sessionId,
          createdAt: Date.now(),
          expiresAt: Date.now() + sessionTtl,
          lastAccessedAt: Date.now(),
        };

        this.sessions.set(sessionId, session);
        await this.state.storage.put(`session:${sessionId}`, session);

        // Update last login
        this.authState.lastLoginAt = Date.now();
        await this.state.storage.put('authState', this.authState);

        return Response.json({
          success: true,
          sessionId,
          expiresAt: session.expiresAt,
        });
      }

      // Validate session
      if (path === '/session/validate' && request.method === 'POST') {
        const body = await request.json() as { sessionId: string };
        const session = this.sessions.get(body.sessionId);

        if (!session) {
          return Response.json({ valid: false, error: 'Session not found' });
        }

        if (session.expiresAt < Date.now()) {
          this.sessions.delete(body.sessionId);
          await this.state.storage.delete(`session:${body.sessionId}`);
          return Response.json({ valid: false, error: 'Session expired' });
        }

        // Update last accessed
        session.lastAccessedAt = Date.now();
        await this.state.storage.put(`session:${body.sessionId}`, session);

        return Response.json({ valid: true, expiresAt: session.expiresAt });
      }

      // Logout (invalidate session)
      if (path === '/logout' && request.method === 'POST') {
        const body = await request.json() as { sessionId: string };
        this.sessions.delete(body.sessionId);
        await this.state.storage.delete(`session:${body.sessionId}`);
        return Response.json({ success: true });
      }

      // Get auth state (protected, requires valid session)
      if (path === '/state' && request.method === 'GET') {
        const sessionId = request.headers.get('X-Session-Id');
        if (!sessionId || !this.sessions.has(sessionId)) {
          return Response.json({ error: 'Unauthorized' }, { status: 401 });
        }

        return Response.json({
          setupComplete: this.authState?.setupComplete ?? false,
          createdAt: this.authState?.createdAt,
          lastLoginAt: this.authState?.lastLoginAt,
        });
      }

      return Response.json({ error: 'Not found' }, { status: 404 });
    } catch (error) {
      telemetry.error('AuthConfig Durable Object request failed', error, {
        path,
        method: request.method,
      });
      // Do not leak internal exception messages to callers.
      return Response.json({ error: 'Internal error' }, { status: 500 });
    }
  }
}

/**
 * Helper to check if setup is complete (uses direct DO fetch)
 */
export async function isSetupComplete(env: Env, telemetry: Telemetry): Promise<boolean> {
  const id = env.AUTH_CONFIG.idFromName('global');
  const stub = env.AUTH_CONFIG.get(id);
  const response = await stub.fetch('http://internal/status');
  const data = await response.json() as { setupComplete: boolean };
  return data.setupComplete;
}

/**
 * Validate session from cookie (uses direct DO fetch)
 */
export async function validateSession(
  request: Request,
  env: Env,
  telemetry: Telemetry
): Promise<{ valid: boolean; sessionId?: string }> {
  // Get session from cookie
  const cookieHeader = request.headers.get('Cookie') || '';
  const cookies = Object.fromEntries(
    cookieHeader.split(';').map(c => {
      const [key, ...rest] = c.trim().split('=');
      return [key, rest.join('=')];
    })
  );

  const sessionId = cookies[SESSION_COOKIE_NAME];
  if (!sessionId) {
    return { valid: false };
  }

  // Validate with DO
  const id = env.AUTH_CONFIG.idFromName('global');
  const stub = env.AUTH_CONFIG.get(id);
  const response = await stub.fetch('http://internal/session/validate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId }),
  });

  const data = await response.json() as { valid: boolean };
  return { valid: data.valid, sessionId: data.valid ? sessionId : undefined };
}

/**
 * Create session cookie
 */
export function createSessionCookie(
  sessionId: string,
  expiresAt: number,
  secure = true
): string {
  const expires = new Date(expiresAt).toUTCString();
  const parts = [
    `${SESSION_COOKIE_NAME}=${sessionId}`,
    'Path=/',
    'HttpOnly',
    `Expires=${expires}`,
    'SameSite=Lax',
  ];
  if (secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

/**
 * Create logout cookie (clears session)
 */
export function createLogoutCookie(): string {
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax`;
}
