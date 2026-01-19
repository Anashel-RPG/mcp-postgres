/**
 * Simplified Telemetry Library for MCP Postgres Workers
 *
 * Uses Cloudflare's native observability:
 * - All console.log output goes to Cloudflare's Real-time Logs and Log Push
 * - Cloudflare automatically traces requests when observability.traces.enabled = true
 * - Use cf-ray header to correlate with Cloudflare Dashboard traces
 *
 * This library provides:
 * - Structured logging with automatic context enrichment
 * - Error categorization
 * - Timing utilities for performance monitoring
 * - Health check response formatting
 */

// ============ Types ============

export interface LogEntry {
  level: 'debug' | 'info' | 'warn' | 'error';
  message: string;
  service: string;
  timestamp: string;
  cfRayId?: string;
  attributes?: Record<string, unknown>;
  error?: ErrorInfo;
}

export interface ErrorInfo {
  name: string;
  message: string;
  code?: string;
  category: ErrorCategory;
}

export type ErrorCategory =
  | 'database'
  | 'network'
  | 'authentication'
  | 'authorization'
  | 'validation'
  | 'external_service'
  | 'configuration'
  | 'internal';

export interface HealthCheckResult {
  status: 'healthy' | 'degraded' | 'unhealthy';
  timestamp: string;
  service: string;
  version: string;
  durationMs: number;
  cfRayId?: string;
  checks?: Record<string, ComponentHealth>;
}

export interface ComponentHealth {
  status: 'pass' | 'warn' | 'fail';
  componentType: 'database' | 'service' | 'binding' | 'config';
  observedValue?: string | number;
  observedUnit?: string;
  durationMs?: number;
  message?: string;
}

export interface TelemetryConfig {
  service: string;
  version?: string;
}

// ============ Constants ============

const CLOUDFLARE_RAY_HEADER = 'cf-ray';

// ============ Telemetry Class ============

/**
 * Simplified telemetry that uses Cloudflare's native observability.
 * All logs go to console.log which Cloudflare captures automatically.
 */
export class Telemetry {
  private readonly service: string;
  private readonly version: string;
  private readonly requestStartTime: number;
  private readonly cfRayId?: string;
  private readonly requestAttributes: Record<string, string | number | boolean>;

  constructor(request: Request | null, config: TelemetryConfig) {
    this.service = config.service;
    this.version = config.version || '1.0.0';
    this.requestStartTime = Date.now();

    // Extract Cloudflare Ray ID for correlation with Cloudflare Dashboard
    this.cfRayId = request?.headers.get(CLOUDFLARE_RAY_HEADER)?.split('-')[0];

    // Extract request attributes for enrichment
    this.requestAttributes = this.extractRequestAttributes(request);
  }

  private extractRequestAttributes(request: Request | null): Record<string, string | number | boolean> {
    if (!request) return {};

    const url = new URL(request.url);
    const cfRayFull = request.headers.get(CLOUDFLARE_RAY_HEADER) || '';
    const cfColo = cfRayFull.includes('-') ? cfRayFull.split('-').slice(1).join('-') : '';

    return {
      'http.method': request.method,
      'http.url': `${url.pathname}${url.search}`,
      'http.host': url.host,
      'service.name': this.service,
      'service.version': this.version,
      ...(this.cfRayId ? { 'cf.ray_id': this.cfRayId } : {}),
      ...(cfColo ? { 'cf.colo': cfColo } : {}),
    };
  }

  // ============ Public API ============

  /**
   * Get the Cloudflare Ray ID for correlation with Cloudflare Dashboard.
   * Search for this in Dashboard > Workers > Traces
   */
  get rayId(): string | undefined {
    return this.cfRayId;
  }

  /**
   * Execute an operation with timing measurement.
   * Returns the result and logs timing on completion.
   */
  async timed<T>(
    name: string,
    operation: () => Promise<T>,
    attributes?: Record<string, string | number | boolean>
  ): Promise<T> {
    const startTime = Date.now();

    try {
      const result = await operation();
      const durationMs = Date.now() - startTime;

      this.debug(`${name} completed`, {
        durationMs,
        ...attributes,
      });

      return result;
    } catch (error) {
      const durationMs = Date.now() - startTime;
      this.error(`${name} failed`, error, {
        durationMs,
        ...attributes,
      });
      throw error;
    }
  }

  /**
   * Log a structured message (goes to Cloudflare Real-time Logs)
   */
  log(level: LogEntry['level'], message: string, attributes?: Record<string, unknown>): void {
    const safeMessage = (message || '').trim() || '(no message)';
    const entry: LogEntry = {
      level,
      message: safeMessage,
      service: this.service,
      timestamp: new Date().toISOString(),
      cfRayId: this.cfRayId,
      attributes: { ...this.requestAttributes, ...(attributes || {}) },
    };

    this.emitLog(entry);
  }

  debug(message: string, attributes?: Record<string, unknown>): void {
    this.log('debug', message, attributes);
  }

  info(message: string, attributes?: Record<string, unknown>): void {
    this.log('info', message, attributes);
  }

  warn(message: string, attributes?: Record<string, unknown>): void {
    this.log('warn', message, attributes);
  }

  error(message: string, error?: unknown, attributes?: Record<string, unknown>): void {
    const safeMessage = (message || '').trim() || '(no message)';
    const entry: LogEntry = {
      level: 'error',
      message: safeMessage,
      service: this.service,
      timestamp: new Date().toISOString(),
      cfRayId: this.cfRayId,
      attributes: { ...this.requestAttributes, ...(attributes || {}) },
      error: error ? categorizeError(error) : undefined,
    };

    this.emitLog(entry);
  }

  /**
   * Record the final response and emit summary
   */
  recordResponse(status: number, attributes?: Record<string, unknown>): void {
    const totalDuration = Date.now() - this.requestStartTime;

    // Emit request summary log (captured by Cloudflare)
    console.log(JSON.stringify({
      type: 'request_complete',
      message: 'request_complete',
      service: this.service,
      'http.status_code': status,
      durationMs: totalDuration,
      cfRayId: this.cfRayId,
      ...this.requestAttributes,
      ...attributes,
    }));
  }

  /**
   * Get a safe response object for health checks
   */
  getHealthResponse(
    status: 'healthy' | 'degraded' | 'unhealthy',
    checks?: Record<string, ComponentHealth>
  ): HealthCheckResult {
    return {
      status,
      timestamp: new Date().toISOString(),
      service: this.service,
      version: this.version,
      durationMs: Date.now() - this.requestStartTime,
      cfRayId: this.cfRayId,
      checks,
    };
  }

  // ============ Private Methods ============

  private emitLog(entry: LogEntry): void {
    const logFn = entry.level === 'error' ? console.error :
                  entry.level === 'warn' ? console.warn :
                  entry.level === 'debug' ? console.debug :
                  console.log;

    logFn(JSON.stringify({
      type: 'log',
      ...entry,
    }));
  }
}

// ============ Factory Function ============

export function createTelemetry(
  request: Request | null,
  service: string,
  options?: { version?: string }
): Telemetry {
  return new Telemetry(request, {
    service,
    version: options?.version || '1.0.0',
  });
}

// ============ Error Helpers ============

export function categorizeError(error: unknown): ErrorInfo {
  if (error instanceof Error) {
    const message = error.message.toLowerCase();
    const name = error.name;

    let category: ErrorCategory = 'internal';
    let code: string | undefined;

    // Database errors
    if (message.includes('connection') || message.includes('hyperdrive') ||
        message.includes('postgres') || message.includes('database') ||
        message.includes('query') || message.includes('sql')) {
      category = 'database';
      if (message.includes('connection refused') || message.includes('timeout')) {
        code = 'DB_CONNECTION_ERROR';
      } else if (message.includes('syntax error')) {
        code = 'DB_QUERY_ERROR';
      }
    }
    // Network errors
    else if (message.includes('fetch') || message.includes('network') ||
             message.includes('econnrefused') || message.includes('socket')) {
      category = 'network';
      code = 'NETWORK_ERROR';
    }
    // Authentication errors
    else if (message.includes('unauthorized') || message.includes('auth') ||
             message.includes('token') || message.includes('invalid key')) {
      category = 'authentication';
      code = 'AUTH_ERROR';
    }
    // Authorization errors
    else if (message.includes('forbidden') || message.includes('permission') ||
             message.includes('access denied')) {
      category = 'authorization';
      code = 'AUTHZ_ERROR';
    }
    // Validation errors
    else if (message.includes('invalid') || message.includes('required') ||
             message.includes('missing') || message.includes('validation')) {
      category = 'validation';
      code = 'VALIDATION_ERROR';
    }
    // External service errors
    else if (message.includes('anthropic') || message.includes('openai') ||
             message.includes('api error') || message.includes('external')) {
      category = 'external_service';
      code = 'EXTERNAL_SERVICE_ERROR';
    }
    // Configuration errors
    else if (message.includes('config') || message.includes('environment') ||
             message.includes('binding') || message.includes('secret')) {
      category = 'configuration';
      code = 'CONFIG_ERROR';
    }

    return {
      name,
      message: sanitizeErrorMessage(error.message),
      code,
      category,
    };
  }

  return {
    name: 'UnknownError',
    message: 'An unknown error occurred',
    category: 'internal',
  };
}

function sanitizeErrorMessage(message: string): string {
  // Remove potential sensitive data from error messages
  return message
    .replace(/password[=:]\s*\S+/gi, 'password=***')
    .replace(/api[_-]?key[=:]\s*\S+/gi, 'api_key=***')
    .replace(/secret[=:]\s*\S+/gi, 'secret=***')
    .replace(/token[=:]\s*\S+/gi, 'token=***')
    .replace(/bearer\s+\S+/gi, 'Bearer ***')
    .replace(/authorization[=:]\s*\S+/gi, 'authorization=***')
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b/g, '***@***.***')
    .replace(/\b\d{4}[-\s]?\d{4}[-\s]?\d{4}[-\s]?\d{4}\b/g, '****-****-****-****');
}
