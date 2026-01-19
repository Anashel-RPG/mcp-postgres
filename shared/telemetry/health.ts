/**
 * Shared Health Check Utilities
 *
 * Provides standardized health check patterns for all workers.
 * Follows the Health Check Response Format for HTTP APIs spec.
 * Uses Cloudflare's native observability - all logs go to console.log.
 */

import { Telemetry, ComponentHealth, categorizeError } from './index';

// ============ Types ============

export interface HealthCheckConfig {
  service: string;
  version: string;
}

export interface CheckResult {
  name: string;
  status: 'pass' | 'warn' | 'fail';
  componentType: ComponentHealth['componentType'];
  observedValue?: string | number;
  observedUnit?: string;
  durationMs: number;
  message?: string;
}

export type CheckFunction = (telemetry: Telemetry) => Promise<CheckResult>;

// ============ Health Check Runner ============

export class HealthChecker {
  private readonly config: HealthCheckConfig;
  private readonly checks: Map<string, CheckFunction> = new Map();

  constructor(config: HealthCheckConfig) {
    this.config = config;
  }

  /**
   * Register a health check
   */
  register(name: string, check: CheckFunction): void {
    this.checks.set(name, check);
  }

  /**
   * Run all health checks
   */
  async run(telemetry: Telemetry, includeDetails: boolean): Promise<{
    status: 'healthy' | 'degraded' | 'unhealthy';
    checks?: Record<string, ComponentHealth>;
  }> {
    const results: Record<string, ComponentHealth> = {};
    let overallStatus: 'healthy' | 'degraded' | 'unhealthy' = 'healthy';

    for (const [name, check] of this.checks) {
      try {
        const result = await check(telemetry);

        results[name] = {
          status: result.status,
          componentType: result.componentType,
          observedValue: result.observedValue,
          observedUnit: result.observedUnit,
          durationMs: result.durationMs,
          message: result.message,
        };

        if (result.status === 'fail') {
          overallStatus = 'unhealthy';
        } else if (result.status === 'warn' && overallStatus === 'healthy') {
          overallStatus = 'degraded';
        }
      } catch (error) {
        const errorInfo = categorizeError(error);
        const message = errorInfo.message || 'Check failed';
        results[name] = {
          status: 'fail',
          componentType: 'service',
          message,
        };
        overallStatus = 'unhealthy';
        telemetry.error(`health_check:${name}:error`, error, {
          check: name,
          componentType: 'service',
        });
      }
    }

    // Log health check summary
    const failedChecks = Object.values(results).filter(r => r.status === 'fail').length;
    const warnedChecks = Object.values(results).filter(r => r.status === 'warn').length;
    telemetry.log(
      overallStatus === 'healthy' ? 'info' : overallStatus === 'degraded' ? 'warn' : 'error',
      `health_check:${overallStatus} (fail=${failedChecks}, warn=${warnedChecks})`,
      {
        status: overallStatus,
        checkCount: this.checks.size,
        failedChecks,
        warnedChecks,
        checks: results,
      }
    );

    return {
      status: overallStatus,
      checks: results,
    };
  }
}

// ============ Common Check Factories ============

/**
 * Create a config check that validates required environment variables
 */
export function createConfigCheck(
  requiredVars: string[],
  optionalVars?: string[]
): (env: Record<string, unknown>) => CheckFunction {
  return (env: Record<string, unknown>) => async (): Promise<CheckResult> => {
    const start = Date.now();
    const missing: string[] = [];
    const warnings: string[] = [];

    for (const varName of requiredVars) {
      if (!env[varName]) {
        missing.push(varName);
      }
    }

    if (optionalVars) {
      for (const varName of optionalVars) {
        // Optional vars are allowed to be configured as empty strings (e.g. "" meaning "allow all").
        // Only warn when they are truly absent (undefined/null).
        if (env[varName] === undefined || env[varName] === null) {
          warnings.push(varName);
        }
      }
    }

    const durationMs = Date.now() - start;

    if (missing.length > 0) {
      return {
        name: 'config',
        status: 'fail',
        componentType: 'config',
        message: `Missing required: ${missing.join(', ')}`,
        durationMs,
      };
    }

    if (warnings.length > 0) {
      return {
        name: 'config',
        status: 'warn',
        componentType: 'config',
        message: `Missing optional: ${warnings.join(', ')}`,
        durationMs,
      };
    }

    return {
      name: 'config',
      status: 'pass',
      componentType: 'config',
      durationMs,
    };
  };
}

/**
 * Create a database connectivity check
 */
export function createDatabaseCheck(
  getConnection: () => Promise<{ query: (sql: string) => Promise<unknown> } | null>
): CheckFunction {
  return async (telemetry: Telemetry): Promise<CheckResult> => {
    const start = Date.now();

    try {
      const conn = await getConnection();

      if (!conn) {
        return {
          name: 'database',
          status: 'fail',
          componentType: 'database',
          message: 'Hyperdrive binding not available',
          durationMs: Date.now() - start,
        };
      }

      // Test query
      await conn.query('SELECT 1 as health_check');

      const durationMs = Date.now() - start;

      // Warn if query is slow (>500ms for a simple SELECT 1)
      if (durationMs > 500) {
        return {
          name: 'database',
          status: 'warn',
          componentType: 'database',
          observedValue: durationMs,
          observedUnit: 'ms',
          message: 'Database responding slowly',
          durationMs,
        };
      }

      return {
        name: 'database',
        status: 'pass',
        componentType: 'database',
        observedValue: durationMs,
        observedUnit: 'ms',
        durationMs,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown database error';
      return {
        name: 'database',
        status: 'fail',
        componentType: 'database',
        message: sanitizeDatabaseError(message),
        durationMs: Date.now() - start,
      };
    }
  };
}

/**
 * Create an external service connectivity check
 */
export function createServiceCheck(
  serviceName: string,
  healthUrl: string,
  headers?: Record<string, string>,
  timeoutMs: number = 5000
): CheckFunction {
  return async (): Promise<CheckResult> => {
    const start = Date.now();

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);

      const response = await fetch(healthUrl, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });

      clearTimeout(timeout);
      const durationMs = Date.now() - start;

      if (!response.ok) {
        return {
          name: serviceName,
          status: 'fail',
          componentType: 'service',
          observedValue: response.status,
          message: `Service returned ${response.status} (url=${healthUrl})`,
          durationMs,
        };
      }

      if (durationMs > 2000) {
        return {
          name: serviceName,
          status: 'warn',
          componentType: 'service',
          observedValue: durationMs,
          observedUnit: 'ms',
          message: 'Service responding slowly',
          durationMs,
        };
      }

      return {
        name: serviceName,
        status: 'pass',
        componentType: 'service',
        observedValue: durationMs,
        observedUnit: 'ms',
        durationMs,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      const isTimeout = message.includes('abort');
      return {
        name: serviceName,
        status: 'fail',
        componentType: 'service',
        message: isTimeout ? 'Connection timeout' : 'Connection failed',
        durationMs: Date.now() - start,
      };
    }
  };
}

/**
 * Create a Durable Object binding check
 */
export function createDurableObjectCheck(
  name: string,
  getStub: () => { fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> } | null
): CheckFunction {
  return async (): Promise<CheckResult> => {
    const start = Date.now();

    try {
      const stub = getStub();

      if (!stub) {
        return {
          name,
          status: 'fail',
          componentType: 'binding',
          message: `${name} binding not available`,
          durationMs: Date.now() - start,
        };
      }

      // Simple ping to verify DO is reachable
      const response = await stub.fetch('http://internal/ping');
      const durationMs = Date.now() - start;

      // 404 means the DO is reachable but the ping endpoint is missing (still useful to surface)
      if (response.status === 404) {
        return {
          name,
          status: 'warn',
          componentType: 'binding',
          observedValue: response.status,
          message: 'Durable Object reachable but /ping not implemented',
          durationMs,
        };
      }

      if (!response.ok) {
        return {
          name,
          status: 'fail',
          componentType: 'binding',
          observedValue: response.status,
          message: `Durable Object returned ${response.status}`,
          durationMs,
        };
      }

      return {
        name,
        status: 'pass',
        componentType: 'binding',
        observedValue: durationMs,
        observedUnit: 'ms',
        durationMs,
      };
    } catch (error) {
      return {
        name,
        status: 'fail',
        componentType: 'binding',
        message: error instanceof Error ? error.message : 'Unknown error',
        durationMs: Date.now() - start,
      };
    }
  };
}

// ============ Startup Validation ============

export interface BindingValidationResult {
  valid: boolean;
  missing: string[];
  message?: string;
}

/** Fail-fast check for required env bindings. Empty string counts as missing. */
export function validateRequiredBindings(
  env: Record<string, unknown>,
  requiredBindings: string[]
): BindingValidationResult {
  const missing = requiredBindings.filter(k => !env[k] && env[k] !== 0 && env[k] !== false);

  if (missing.length) {
    return {
      valid: false,
      missing,
      message: `Missing config: ${missing.join(', ')}`,
    };
  }
  return { valid: true, missing: [] };
}

/** Logs missing optional bindings. Returns the missing keys. */
export function warnMissingOptionalBindings(
  env: Record<string, unknown>,
  optionalBindings: string[],
  telemetry: { warn: (msg: string, attrs?: Record<string, unknown>) => void }
): string[] {
  const missing = optionalBindings.filter(k => env[k] == null);

  if (missing.length) {
    telemetry.warn('Optional bindings missing', { missing });
  }
  return missing;
}

// ============ Helpers ============

function sanitizeDatabaseError(message: string): string {
  // Remove connection strings and credentials
  return message
    .replace(/postgres:\/\/[^\s]+/gi, 'postgres://***')
    .replace(/password[=:]\s*\S+/gi, 'password=***')
    .replace(/host[=:]\s*\S+/gi, 'host=***')
    .replace(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g, '***.***.***.***');
}
