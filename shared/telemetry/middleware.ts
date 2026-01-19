/**
 * Hono Middleware for Telemetry
 *
 * Provides automatic logging for all HTTP requests in Hono applications.
 * Uses Cloudflare's native observability - all logs go to Cloudflare Real-time Logs.
 *
 * Cloudflare Dashboard Correlation:
 * - Use the `cf-ray` header to find traces in Cloudflare Dashboard > Workers > Traces
 * - This is the only correlation ID needed when using Cloudflare's native tracing
 */

import type { Context, Next, MiddlewareHandler } from 'hono';
import { Telemetry, createTelemetry } from './index';

// ============ Types ============

declare module 'hono' {
  interface ContextVariableMap {
    telemetry: Telemetry;
  }
}

export interface TelemetryMiddlewareOptions {
  service: string;
  version?: string;
  skipPaths?: string[];
}

// ============ Middleware ============

/**
 * Creates a Hono middleware that attaches telemetry to all requests.
 * Uses Cloudflare's native observability for tracing.
 */
export function telemetryMiddleware(options: TelemetryMiddlewareOptions): MiddlewareHandler {
  return async (c: Context, next: Next) => {
    const path = new URL(c.req.url).pathname;

    // Skip telemetry for certain paths if configured
    if (options.skipPaths?.some(p => path.startsWith(p))) {
      return next();
    }

    // Create telemetry for this request
    const telemetry = createTelemetry(c.req.raw, options.service, {
      version: options.version,
    });

    // Store in context for route handlers
    c.set('telemetry', telemetry);

    // Add CF-Ray to response for Cloudflare Dashboard correlation
    const cfRay = c.req.header('cf-ray');
    if (cfRay) {
      c.header('X-CF-Ray', cfRay);
    }

    try {
      await next();

      // Record successful response
      telemetry.recordResponse(c.res.status, {
        'http.route': path,
      });
    } catch (error) {
      // Record error response
      telemetry.error('Request failed', error, {
        'http.route': path,
      });
      telemetry.recordResponse(500, {
        'http.route': path,
        'error': true,
      });
      throw error;
    }
  };
}

/**
 * Get telemetry from Hono context with fallback creation
 */
export function getTelemetry(c: Context, service: string): Telemetry {
  const existing = c.get('telemetry');
  if (existing) return existing;

  // Create new telemetry if not set (shouldn't happen if middleware is used)
  const telemetry = createTelemetry(c.req.raw, service);
  c.set('telemetry', telemetry);
  return telemetry;
}

// ============ Response Helpers ============

/**
 * Create a JSON error response
 */
export function jsonError(
  c: Context,
  message: string,
  status: number,
  service: string
): Response {
  const telemetry = getTelemetry(c, service);

  telemetry.warn(`Error response: ${message}`, {
    'http.status_code': status,
  });

  return c.json(
    {
      error: message,
    },
    status as any
  );
}

/**
 * Create a JSON success response
 */
export function jsonSuccess<T extends object>(
  c: Context,
  data: T,
  status: number = 200
): Response {
  return c.json(data, status as any);
}

/**
 * Create a health check response
 */
export function jsonHealth(
  c: Context,
  status: 'healthy' | 'degraded' | 'unhealthy',
  service: string,
  version: string,
  checks?: Record<string, unknown>,
  durationMs?: number
): Response {
  const httpStatus = status === 'healthy' ? 200 : status === 'degraded' ? 200 : 503;

  const body: Record<string, unknown> = {
    status,
    timestamp: new Date().toISOString(),
    service,
    version,
  };

  if (durationMs !== undefined) {
    body.durationMs = durationMs;
  }

  if (checks) {
    body.checks = checks;
  }

  return c.json(body, httpStatus as any);
}
