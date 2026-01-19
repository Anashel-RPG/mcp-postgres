import type { Env, SourceInfo, ColumnInfo, Filter } from '../types';
import { escapeIdentifier, buildWhereClause, buildCountQuery } from '../utils/query-builder';
import type { Telemetry } from '@shared/telemetry';
import type { Pool } from 'pg';

type DescribeCacheEntry = { at: number; value: SourceInfo };
const DESCRIBE_CACHE_TTL_MS = 5 * 60 * 1000;
const METADATA_QUERY_TIMEOUT_MS = 3_000;

type DbTimingSummary = {
  /**
   * Total DB attempts (includes failed attempts that were retried).
   */
  attempts: number;
  /**
   * Successful DB queries (does not include failed attempts).
   */
  queries: number;
  connect_ms: number;
  query_ms: number;
  retries: number;
  /**
   * Failed attempt count and total time spent in failed attempts.
   * This is crucial for diagnosing "exact 60s" stalls caused by client read timeouts.
   */
  failed_attempts: number;
  failed_ms: number;
  /**
   * Last failure message (best-effort, truncated).
   */
  last_error?: string;
};

const dbTimingByTelemetry = new WeakMap<Telemetry, DbTimingSummary>();

function addDbTiming(
  telemetry: Telemetry,
  connectMs: number,
  queryMs: number,
  retried: boolean
): void {
  const prev = dbTimingByTelemetry.get(telemetry) || {
    attempts: 0,
    queries: 0,
    connect_ms: 0,
    query_ms: 0,
    retries: 0,
    failed_attempts: 0,
    failed_ms: 0,
  };
  prev.attempts += 1;
  prev.queries += 1;
  prev.connect_ms += Math.max(0, connectMs || 0);
  prev.query_ms += Math.max(0, queryMs || 0);
  if (retried) prev.retries += 1;
  dbTimingByTelemetry.set(telemetry, prev);
}

function addDbFailure(telemetry: Telemetry, failedMs: number, message?: string): void {
  const prev = dbTimingByTelemetry.get(telemetry) || {
    attempts: 0,
    queries: 0,
    connect_ms: 0,
    query_ms: 0,
    retries: 0,
    failed_attempts: 0,
    failed_ms: 0,
  };
  prev.attempts += 1;
  prev.failed_attempts += 1;
  prev.failed_ms += Math.max(0, failedMs || 0);
  if (message) {
    const m = message.length > 300 ? message.slice(0, 300) + '…' : message;
    prev.last_error = m;
  }
  dbTimingByTelemetry.set(telemetry, prev);
}

/**
 * Consume (get + clear) accumulated DB timings for a given request telemetry object.
 * This allows tools to return a small timing breakdown in responses without changing the query API.
 */
export function consumeDbTiming(telemetry?: Telemetry): DbTimingSummary | undefined {
  if (!telemetry) return undefined;
  const v = dbTimingByTelemetry.get(telemetry);
  if (v) dbTimingByTelemetry.delete(telemetry);
  return v;
}

function getPoolStats(pool: any): { total?: number; idle?: number; waiting?: number } {
  try {
    return {
      total: typeof pool?.totalCount === 'number' ? pool.totalCount : undefined,
      idle: typeof pool?.idleCount === 'number' ? pool.idleCount : undefined,
      waiting: typeof pool?.waitingCount === 'number' ? pool.waitingCount : undefined,
    };
  } catch {
    return {};
  }
}

function isTransientDbError(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m.includes('timeout exceeded when trying to connect') ||
    m.includes('connect etimedout') ||
    m.includes('socket hang up') ||
    m.includes('connection terminated unexpectedly') ||
    m.includes('econnreset') ||
    m.includes('econnrefused') ||
    m.includes('too many clients') ||
    m.includes('remaining connection slots are reserved')
  );
}

/**
 * Execute a parameterized query against Postgres via Hyperdrive
 * Includes logging support via optional telemetry parameter
 */
export async function executeQuery<T = Record<string, unknown>>(
  env: Env,
  sql: string,
  params: unknown[] = [],
  userId?: string,
  tenantId?: string,
  telemetry?: Telemetry,
  opts?: {
    /**
     * Per-query timeout override (milliseconds). Uses pg's client-side read timeout.
     * If omitted, falls back to the pool's `query_timeout`.
     */
    queryTimeoutMs?: number;
  }
): Promise<T[]> {
  if (!env.HYPERDRIVE) {
    throw new Error('HYPERDRIVE binding not configured. Please set up Hyperdrive in wrangler.toml');
  }

  // Get connection string from Hyperdrive
  const connectionString = env.HYPERDRIVE.connectionString;
  const usePool = String(env.PG_USE_POOL || '').toLowerCase() === 'true';

  // Hyperdrive provides a Postgres connection string (postgres://...hyperdrive.local...).
  // Use a Postgres client (not fetch). Requires Wrangler `nodejs_compat`.
  const globalAny = globalThis as unknown as {
    __pgMcpPool?: Pool | undefined;
    __pgMcpPoolConn?: string;
    __pgMcpPoolLastUsedAt?: number;
  };

  async function ensurePool(): Promise<Pool> {
    const maxIdleMs = Math.max(0, Number(env.PG_POOL_MAX_IDLE_MS) || 20_000);
    if (globalAny.__pgMcpPool && globalAny.__pgMcpPoolConn === connectionString) {
      const last = typeof globalAny.__pgMcpPoolLastUsedAt === 'number' ? globalAny.__pgMcpPoolLastUsedAt : 0;
      if (maxIdleMs > 0 && last > 0 && Date.now() - last > maxIdleMs) {
        await resetPool(`idle_eviction:${Date.now() - last}ms`);
      } else {
        return globalAny.__pgMcpPool;
      }
    }

    // IMPORTANT: lazy-load pg at runtime to avoid hard startup crashes (1101) if the runtime
    // doesn't yet have nodejs_compat applied in all edges.
    let PoolCtor: any;
    try {
      const mod: any = await import('pg');
      PoolCtor = mod?.Pool;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      throw new Error(`Postgres driver unavailable (pg import failed). Ensure wrangler.toml has nodejs_compat. Details: ${msg}`);
    }

    const connectTimeoutMs = Math.max(
      1_000,
      Number(env.PG_CONNECT_TIMEOUT_MS) || 30_000
    );
    // IMPORTANT: Default lower than 60s to avoid "exact 60s" stalls from stale/broken connections.
    // Still configurable via env for workloads that legitimately need longer.
    const queryTimeoutMs = Math.max(
      1_000,
      Number(env.PG_QUERY_TIMEOUT_MS) || 15_000
    );

    globalAny.__pgMcpPool = new PoolCtor({
      connectionString,
      // Allow some parallelism to prevent one slow query from blocking all requests.
      max: 3,
      idleTimeoutMillis: 30_000,
      // Prevent hung connects/queries from triggering Worker "hung request" cancellations (1101).
      connectionTimeoutMillis: connectTimeoutMs,
      // Client-side read timeout. Helps fast-fail stale/broken connections; we retry once.
      query_timeout: queryTimeoutMs,
      // More stable long-lived connections with poolers/Hyperdrive.
      keepAlive: true,
    }) as Pool;
    globalAny.__pgMcpPoolConn = connectionString;
    globalAny.__pgMcpPoolLastUsedAt = Date.now();
    return globalAny.__pgMcpPool;
  }

  async function resetPool(reason: string): Promise<void> {
    telemetry?.warn('db:pool_reset', { reason });
    const p: any = globalAny.__pgMcpPool;
    globalAny.__pgMcpPool = undefined;
    globalAny.__pgMcpPoolConn = undefined;
    try {
      if (p && typeof p.end === 'function') {
        await p.end();
      }
    } catch {
      // ignore
    }
  }

  // Extract operation type from SQL for logging
  const sqlTrimmed = sql.trim().toLowerCase();
  const operation = sqlTrimmed.startsWith('select') ? 'SELECT' :
                   sqlTrimmed.startsWith('insert') ? 'INSERT' :
                   sqlTrimmed.startsWith('update') ? 'UPDATE' :
                   sqlTrimmed.startsWith('delete') ? 'DELETE' : 'QUERY';

  const queryId = crypto.randomUUID();
  const sqlPreview = sql.length > 500 ? sql.slice(0, 500) + '...' : sql;

  const doQueryOnce = async (): Promise<{ rows: T[]; connectWaitMs: number; queryMs: number }> => {
    const connectTimeoutMs = Math.max(1_000, Number(env.PG_CONNECT_TIMEOUT_MS) || 30_000);
    const poolQueryTimeoutMs = Math.max(1_000, Number(env.PG_QUERY_TIMEOUT_MS) || 15_000);
    const queryTimeoutOverrideMs = Number(opts?.queryTimeoutMs);
    const effectiveQueryTimeoutMs =
      Number.isFinite(queryTimeoutOverrideMs) && queryTimeoutOverrideMs > 0
        ? queryTimeoutOverrideMs
        : poolQueryTimeoutMs;

    // Prefer short-lived clients for stability on edge runtimes (default).
    // This avoids reusing stale pooled sockets that can hang until read-timeout.
    if (!usePool) {
      let ClientCtor: any;
      try {
        const mod: any = await import('pg');
        ClientCtor = mod?.Client;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        throw new Error(`Postgres driver unavailable (pg import failed). Ensure wrangler.toml has nodejs_compat. Details: ${msg}`);
      }

      const connectStart = Date.now();
      const client: any = new ClientCtor({
        connectionString,
        connectionTimeoutMillis: connectTimeoutMs,
        query_timeout: effectiveQueryTimeoutMs,
        keepAlive: true,
      });

      try {
        await client.connect();
      } catch (err) {
        const connectMs = Date.now() - connectStart;
        telemetry?.error('db:connect failed', err, {
          'db.query_id': queryId,
          'db.operation': operation,
          'db.connect_ms': connectMs,
          'db.using_hyperdrive': String(connectionString).includes('hyperdrive.local'),
          'db.mode': 'client',
        });
        try { await client.end(); } catch { /* ignore */ }
        throw err;
      }

      const connectedAt = Date.now();
      const connectWaitMs = connectedAt - connectStart;
      const useSessionContext = Boolean(userId || tenantId);
      try {
        const queryStart = Date.now();
        if (useSessionContext) {
          await client.query('BEGIN');
          if (userId) await client.query(`SELECT set_config('app.user_id', $1, true)`, [userId]);
          if (tenantId) await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
          const res = await client.query({ text: sql, values: params as any[], query_timeout: effectiveQueryTimeoutMs });
          await client.query('COMMIT');
          return { rows: (res.rows ?? []) as T[], connectWaitMs, queryMs: Date.now() - queryStart };
        }

        const res = await client.query({ text: sql, values: params as any[], query_timeout: effectiveQueryTimeoutMs });
        return { rows: (res.rows ?? []) as T[], connectWaitMs, queryMs: Date.now() - queryStart };
      } catch (err) {
        if (useSessionContext) {
          try { await client.query('ROLLBACK'); } catch { /* ignore */ }
        }
        const msg = err instanceof Error ? err.message : String(err);
        // Make timeouts explicit and actionable for callers/LLMs.
        // Also avoids internal retry loops (timeouts are not treated as transient).
        if (String(msg).toLowerCase().includes('query read timeout')) {
          throw new Error(
            `Query timed out after ${effectiveQueryTimeoutMs}ms (client read timeout). ` +
            `We stopped the request to keep the system responsive. ` +
            `Try narrowing the query (add filters, reduce cohort, use scope first, add min-volume).`
          );
        }
        throw new Error(`Database query failed: ${msg}`);
      } finally {
        try { await client.end(); } catch { /* ignore */ }
      }
    }

    // Optional optimization mode: global pool (can be less stable on edge runtimes).
    const pool = await ensurePool();
    const poolBefore = getPoolStats(pool);
    const connectStart = Date.now();
    let client: any;
    try {
      client = await pool.connect();
    } catch (err) {
      const connectMs = Date.now() - connectStart;
      telemetry?.error('db:connect failed', err, {
        'db.query_id': queryId,
        'db.operation': operation,
        'db.connect_ms': connectMs,
        'db.pool_total': poolBefore.total,
        'db.pool_idle': poolBefore.idle,
        'db.pool_waiting': poolBefore.waiting,
        'db.using_hyperdrive': String(connectionString).includes('hyperdrive.local'),
        'db.mode': 'pool',
      });
      throw err;
    }
    const connectedAt = Date.now();
    const connectWaitMs = connectedAt - connectStart;
    globalAny.__pgMcpPoolLastUsedAt = Date.now();
    const useSessionContext = Boolean(userId || tenantId);
    try {
      const queryStart = Date.now();
      if (useSessionContext) {
        await client.query('BEGIN');
        if (userId) await client.query(`SELECT set_config('app.user_id', $1, true)`, [userId]);
        if (tenantId) await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
        const res = await client.query({ text: sql, values: params as any[], query_timeout: effectiveQueryTimeoutMs });
        await client.query('COMMIT');
        globalAny.__pgMcpPoolLastUsedAt = Date.now();
        return { rows: (res.rows ?? []) as T[], connectWaitMs, queryMs: Date.now() - queryStart };
      }

      const res = await client.query({ text: sql, values: params as any[], query_timeout: effectiveQueryTimeoutMs });
      globalAny.__pgMcpPoolLastUsedAt = Date.now();
      return { rows: (res.rows ?? []) as T[], connectWaitMs, queryMs: Date.now() - queryStart };
    } catch (err) {
      if (useSessionContext) {
        try { await client.query('ROLLBACK'); } catch { /* ignore */ }
      }
      const msg = err instanceof Error ? err.message : String(err);
      if (String(msg).toLowerCase().includes('query read timeout')) {
        throw new Error(
          `Query timed out after ${effectiveQueryTimeoutMs}ms (client read timeout). ` +
          `We stopped the request to keep the system responsive. ` +
          `Try narrowing the query (add filters, reduce cohort, use scope first, add min-volume).`
        );
      }
      throw new Error(`Database query failed: ${msg}`);
    } finally {
      client.release();
    }
  };

  const doQueryWithRetry = async (): Promise<{ rows: T[]; connectWaitMs: number; queryMs: number; retried: boolean }> => {
    const attempt1Start = Date.now();
    try {
      const r = await doQueryOnce();
      return { ...r, retried: false };
    } catch (e) {
      const attempt1Ms = Date.now() - attempt1Start;
      const msg = e instanceof Error ? e.message : String(e);
      if (!isTransientDbError(msg)) throw e;

      // Record time spent in the failed attempt (often a client-side read timeout on a stale socket).
      if (telemetry) addDbFailure(telemetry, attempt1Ms, msg);

      await resetPool(msg);

      // Retry once on a fresh pool.
      try {
        const r2 = await doQueryOnce();
        return { ...r2, retried: true };
      } catch (e2) {
        const msg2 = e2 instanceof Error ? e2.message : String(e2);
        if (isTransientDbError(msg2)) {
          // Make the failure explicit and actionable for the caller/UI.
          throw new Error(`Database query failed after retry: ${msg2}`);
        }
        throw e2;
      }
    }
  };

  // Wrap in telemetry timing if available
  if (telemetry) {
    telemetry.debug(`db:${operation} start`, {
      'db.query_id': queryId,
      'db.operation': operation,
      'db.statement': sqlPreview,
      'db.statement_len': sql.length,
      'db.params_count': params.length,
      'db.using_hyperdrive': String(connectionString).includes('hyperdrive.local'),
      ...(userId && { 'db.user_id': userId }),
      ...(tenantId && { 'db.tenant_id': tenantId }),
    });

    return telemetry.timed(`db:${operation}`, async () => {
      const { rows, connectWaitMs, queryMs, retried } = await doQueryWithRetry();
      addDbTiming(telemetry, connectWaitMs, queryMs, retried);

      let payloadBytes: number | undefined;
      try {
        // Safe for our capped tools (preview/view/get_rows), but still keep a guard.
        if (rows.length <= 500) {
          payloadBytes = new TextEncoder().encode(JSON.stringify(rows)).length;
        }
      } catch {
        payloadBytes = undefined;
      }

      telemetry.debug(`db:${operation} completed`, {
        'db.query_id': queryId,
        'db.operation': operation,
        'db.statement': sqlPreview,
        'db.params_count': params.length,
        'db.rows_returned': rows.length,
        'db.connect_wait_ms': connectWaitMs,
        // This is the time spent inside `pool.connect()` (includes both pool queueing and
        // establishing a new connection if needed). If this dominates, it's a capacity/connection issue.
        'db.connect_ms': connectWaitMs,
        'db.query_ms': queryMs,
        ...(payloadBytes !== undefined ? { 'db.result_bytes': payloadBytes } : {}),
        ...(retried ? { 'db.retried': true } : {}),
        ...(userId && { 'db.user_id': userId }),
        ...(tenantId && { 'db.tenant_id': tenantId }),
      });

      return rows as T[];
    }, {
      'db.operation': operation,
      'db.params_count': params.length,
    });
  }

  const { rows } = await doQueryWithRetry();
  return rows;
}

/**
 * Get allowed sources from configuration
 */
export function getAllowedSources(env: Env): string[] {
  if (!env.ALLOWED_SOURCES) return [];
  return env.ALLOWED_SOURCES.split(',').map(s => s.trim()).filter(Boolean);
}

function getExcludedSchemas(env: Env): string[] {
  const raw = typeof env.EXCLUDED_SCHEMAS === 'string' ? env.EXCLUDED_SCHEMAS : '';
  return raw.split(',').map(s => s.trim()).filter(Boolean);
}

function isExcludedBySchema(source: string, env: Env): boolean {
  const excluded = getExcludedSchemas(env);
  if (excluded.length === 0) return false;
  const schema = source.includes('.') ? source.split('.')[0] : 'public';
  return excluded.includes(schema);
}

/**
 * Check if a source is allowed
 */
export function isSourceAllowed(source: string, env: Env): boolean {
  const allowed = getAllowedSources(env);
  // If allowlist is explicitly provided, it wins.
  if (allowed.length > 0) return allowed.includes(source);

  // Otherwise, allow everything except excluded schemas (to avoid tool spam in Cursor/LLMs).
  return !isExcludedBySchema(source, env);
}

/**
 * Describe a table/view schema
 */
export async function describeSource(
  env: Env,
  source: string,
  userId?: string,
  tenantId?: string,
  telemetry?: Telemetry
): Promise<SourceInfo> {
  // Small in-memory cache to avoid re-running metadata queries when Cursor/LLMs repeat describe_source.
  // Cache is per-isolate and per-connection string (via Hyperdrive).
  try {
    const conn = env.HYPERDRIVE?.connectionString || 'no-hyperdrive';
    const key = `${conn}|${source}`;
    const g = globalThis as unknown as { __pgMcpDescribeCache?: Map<string, DescribeCacheEntry> };
    if (!g.__pgMcpDescribeCache) g.__pgMcpDescribeCache = new Map();
    const hit = g.__pgMcpDescribeCache.get(key);
    const now = Date.now();
    if (hit && now - hit.at < DESCRIBE_CACHE_TTL_MS) {
      telemetry?.debug('describe_source cache hit', { source, ageMs: now - hit.at });
      return hit.value;
    }
  } catch {
    // ignore cache errors
  }

  const toolStart = Date.now();

  // Parse schema and table name
  const parts = source.split('.');
  const schema = parts.length > 1 ? parts[0] : 'public';
  const tableName = parts.length > 1 ? parts[1] : parts[0];

  // Get column information
  const columnsQuery = `
    SELECT
      c.column_name as name,
      c.data_type as type,
      c.is_nullable = 'YES' as nullable,
      col_description(format('%I.%I', c.table_schema, c.table_name)::regclass, c.ordinal_position) as description
    FROM information_schema.columns c
    WHERE c.table_schema = $1::text AND c.table_name = $2::text
    ORDER BY c.ordinal_position
  `;

  const columns = await executeQuery<ColumnInfo>(
    env,
    columnsQuery,
    [schema, tableName],
    userId,
    tenantId,
    telemetry,
    { queryTimeoutMs: METADATA_QUERY_TIMEOUT_MS }
  );

  if (columns.length === 0) {
    throw new Error(`Source not found: ${source}`);
  }

  // Get table type (table or view)
  const typeQuery = `
    SELECT table_type
    FROM information_schema.tables
    WHERE table_schema = $1::text AND table_name = $2::text
  `;
  const typeResult = await executeQuery<{ table_type: string }>(
    env,
    typeQuery,
    [schema, tableName],
    userId,
    tenantId,
    telemetry,
    { queryTimeoutMs: METADATA_QUERY_TIMEOUT_MS }
  );

  const tableType = typeResult[0]?.table_type === 'VIEW' ? 'view' : 'table';

  // Get row count estimate
  const countQuery = `
    SELECT reltuples::bigint as estimate
    FROM pg_class
    WHERE oid = format('%I.%I', $1::text, $2::text)::regclass
  `;
  const countResult = await executeQuery<{ estimate: number }>(
    env,
    countQuery,
    [schema, tableName],
    userId,
    tenantId,
    telemetry,
    { queryTimeoutMs: METADATA_QUERY_TIMEOUT_MS }
  );

  const rowCountEstimate = Number(countResult[0]?.estimate ?? 0);

  // Pull approximate distinct counts from pg_stats (fast; relies on ANALYZE).
  // This avoids expensive COUNT(DISTINCT ...) scans that can time out on demo-sized tables.
  try {
    const statsSql = `
      SELECT
        attname as name,
        n_distinct as n_distinct
      FROM pg_stats
      WHERE schemaname = $1::name AND tablename = $2::name
    `.trim();
    const statsRows = await executeQuery<{ name: string; n_distinct: number | null }>(
      env,
      statsSql,
      [schema, tableName],
      userId,
      tenantId,
      telemetry,
      { queryTimeoutMs: METADATA_QUERY_TIMEOUT_MS }
    );
    const byName = new Map(statsRows.map(r => [r.name, r.n_distinct]));
    for (const col of columns) {
      const n = byName.get(col.name);
      if (n === undefined || n === null) continue;

      // Postgres n_distinct semantics:
      // - positive: estimated number of distinct values
      // - negative: negative fraction of rows (e.g. -0.5 means ~50% of rows are distinct)
      const approxDistinct = n < 0
        ? Math.max(0, Math.round(Math.abs(n) * (rowCountEstimate || 0)))
        : Math.max(0, Math.round(n));
      col.distinctCount = approxDistinct;
    }
  } catch {
    // If pg_stats is unavailable (permissions/etc.), skip distinct estimates.
  }

  // Find timestamp columns and get time range
  const timestampColumns = columns.filter(c =>
    ['timestamp', 'timestamptz', 'date', 'timestamp with time zone', 'timestamp without time zone']
      .some(t => c.type.toLowerCase().includes(t))
  );

  let timeRange: SourceInfo['timeRange'] | undefined;
  if (timestampColumns.length > 0) {
    const tsCol = escapeIdentifier(timestampColumns[0].name);
    const rangeQuery = `
      SELECT
        MIN(${tsCol})::text as min_ts,
        MAX(${tsCol})::text as max_ts
      FROM ${escapeIdentifier(source)}
    `;
    try {
      const rangeResult = await executeQuery<{ min_ts: string; max_ts: string }>(
        env,
        rangeQuery,
        [],
        userId,
        tenantId,
        telemetry,
        { queryTimeoutMs: METADATA_QUERY_TIMEOUT_MS }
      );
      if (rangeResult[0]?.min_ts) {
        timeRange = {
          column: timestampColumns[0].name,
          min: rangeResult[0].min_ts,
          max: rangeResult[0].max_ts,
        };
      }
    } catch {
      // Ignore errors getting time range
    }
  }

  // NOTE: We intentionally avoid scanning full tables in describe_source.
  // If callers need example values, they should use `scope` + `view`.

  // Derive lightweight guidance for LLMs/clients:
  // - detect common semantic pairs like *_code ↔ *_description and *_id ↔ *_name
  // - recommend pivot keys that are stable/compact (prefer *_code when paired)
  const guidance = (() => {
    const byName = new Map(columns.map(c => [c.name, c]));

    type Guidance = NonNullable<SourceInfo['guidance']>;
    const pairs: Guidance['pairs'] = [];
    const recommended: Guidance['recommended_pivot_keys'] = [];
    const tips: string[] = [];

    const addPair = (kind: 'code_description' | 'id_name', key: string, label: string) => {
      const keyCol = byName.get(key);
      const labelCol = byName.get(label);
      if (!keyCol || !labelCol) return;

      // Helpful note: if both have similar cardinality, pivoting on code is typically faster/safer and reduces tokens.
      const keyDistinct = keyCol.distinctCount;
      const labelDistinct = labelCol.distinctCount;
      const noteParts: string[] = [];
      if (typeof keyDistinct === 'number' && typeof labelDistinct === 'number' && keyDistinct > 0 && labelDistinct > 0) {
        if (Math.abs(keyDistinct - labelDistinct) <= 1) {
          noteParts.push(`cardinality≈same (${keyDistinct} vs ${labelDistinct})`);
        } else {
          noteParts.push(`cardinality differs (${keyDistinct} vs ${labelDistinct})`);
        }
      }
      if (kind === 'code_description') {
        noteParts.push('prefer grouping by code; use description for display');
      } else {
        noteParts.push('prefer grouping by id; use name for display');
      }

      pairs.push({ kind, key, label, note: noteParts.join('; ') });
      recommended.push({
        group_by: key,
        display: label,
        reason: kind === 'code_description'
          ? 'Group by compact stable keys (codes) for faster pivots and more reliable joins; use description only for display.'
          : 'Group by stable identifiers (ids) to avoid label drift/duplication; use name only for display.',
      });
    };

    for (const c of columns) {
      if (c.name.endsWith('_code')) {
        const base = c.name.slice(0, -'_code'.length);
        addPair('code_description', c.name, `${base}_description`);
      }
      if (c.name.endsWith('_id')) {
        const base = c.name.slice(0, -'_id'.length);
        addPair('id_name', c.name, `${base}_name`);
      }
    }

    if (pairs.length > 0) {
      tips.push(
        'When a *_code and *_description pair exists, prefer pivot GROUP BY on *_code. Use *_description for display after selecting top codes.'
      );
      tips.push(
        'This avoids long text group keys, reduces token usage, and is friendlier to indexes.'
      );
    }

    return { pairs, recommended_pivot_keys: recommended, tips };
  })();

  const result: SourceInfo = {
    name: source,
    type: tableType,
    columns,
    rowCountEstimate,
    timeRange,
    guidance,
  };

  telemetry?.info('describe_source completed', {
    source,
    columnCount: columns.length,
    rowCountEstimate,
    durationMs: Date.now() - toolStart,
  });

  // Store in cache
  try {
    const conn = env.HYPERDRIVE?.connectionString || 'no-hyperdrive';
    const key = `${conn}|${source}`;
    const g = globalThis as unknown as { __pgMcpDescribeCache?: Map<string, DescribeCacheEntry> };
    if (!g.__pgMcpDescribeCache) g.__pgMcpDescribeCache = new Map();
    g.__pgMcpDescribeCache.set(key, { at: Date.now(), value: result });
  } catch {
    // ignore cache errors
  }

  return result;
}

/**
 * Fast table row estimate (from pg_class.reltuples; requires ANALYZE for accuracy).
 * This is a lightweight alternative to COUNT(*) for large tables.
 *
 * NOTE: This is an estimate for the entire source table/view, not for filtered subsets.
 */
export async function getSourceRowCountEstimate(
  env: Env,
  source: string,
  userId?: string,
  tenantId?: string,
  telemetry?: Telemetry
): Promise<number> {
  const parts = source.split('.');
  const schema = parts.length > 1 ? parts[0] : 'public';
  const tableName = parts.length > 1 ? parts[1] : parts[0];

  const sql = `
    SELECT reltuples::bigint as estimate
    FROM pg_class
    WHERE oid = format('%I.%I', $1::text, $2::text)::regclass
  `;

  const rows = await executeQuery<{ estimate: number }>(
    env,
    sql,
    [schema, tableName],
    userId,
    tenantId,
    telemetry,
    { queryTimeoutMs: METADATA_QUERY_TIMEOUT_MS }
  );

  return Number(rows[0]?.estimate ?? 0);
}

/**
 * Get list of all available sources
 */
export async function listSources(
  env: Env,
  userId?: string,
  tenantId?: string,
  telemetry?: Telemetry
): Promise<Array<{ name: string; type: 'table' | 'view' }>> {
  const allowed = getAllowedSources(env);
  const excludedSchemas = getExcludedSchemas(env);

  let query: string;
  let params: string[] = [];

  if (allowed.length > 0) {
    // Filter to only allowed sources
    const placeholders = allowed.map((_, i) => `$${i + 1}`).join(', ');
    query = `
      SELECT
        CASE
          WHEN table_schema = 'public' THEN table_name
          ELSE table_schema || '.' || table_name
        END as name,
        CASE WHEN table_type = 'VIEW' THEN 'view' ELSE 'table' END as type
      FROM information_schema.tables
      WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
        AND (
          table_name IN (${placeholders}) OR
          table_schema || '.' || table_name IN (${placeholders})
        )
      ORDER BY table_schema, table_name
    `;
    params = [...allowed, ...allowed];
  } else {
    // Return all user tables (minus excluded schemas, to avoid Cursor/LLM spam).
    // Default excludes are tuned for Supabase projects.
    const schemaFilter = excludedSchemas.length > 0
      ? `AND table_schema NOT IN (${excludedSchemas.map((_, i) => `$${i + 1}`).join(', ')})`
      : '';
    query = `
      SELECT
        CASE
          WHEN table_schema = 'public' THEN table_name
          ELSE table_schema || '.' || table_name
        END as name,
        CASE WHEN table_type = 'VIEW' THEN 'view' ELSE 'table' END as type
      FROM information_schema.tables
      WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
        ${schemaFilter}
      ORDER BY table_schema, table_name
    `;
    params = excludedSchemas;
  }

  const sources = await executeQuery<{ name: string; type: 'table' | 'view' }>(
    env,
    query,
    params,
    userId,
    tenantId,
    telemetry
  );

  // Extra safety: even if schemas slip through (views, casing, etc.), apply the same rule.
  if (allowed.length === 0 && excludedSchemas.length > 0) {
    return sources.filter(s => !isExcludedBySchema(s.name, env));
  }
  return sources;
}

/**
 * Determine a default source when the accessible source set contains exactly one table/view.
 * Cached per-isolate to avoid repeated metadata queries.
 */
export async function getDefaultSource(
  env: Env,
  userId?: string,
  tenantId?: string,
  telemetry?: Telemetry
): Promise<string | null> {
  try {
    const ttlMs = 60_000;
    const conn = env.HYPERDRIVE?.connectionString || 'no-hyperdrive';
    const key = `${conn}|allowed=${env.ALLOWED_SOURCES || ''}|excluded=${env.EXCLUDED_SCHEMAS || ''}`;
    const g = globalThis as unknown as {
      __pgMcpDefaultSourceCache?: Map<string, { at: number; value: string | null }>;
    };
    if (!g.__pgMcpDefaultSourceCache) g.__pgMcpDefaultSourceCache = new Map();
    const hit = g.__pgMcpDefaultSourceCache.get(key);
    const now = Date.now();
    if (hit && now - hit.at < ttlMs) return hit.value;

    const sources = await listSources(env, userId, tenantId, telemetry);
    const value = sources.length === 1 ? String(sources[0]?.name || '') : null;
    g.__pgMcpDefaultSourceCache.set(key, { at: now, value: value || null });
    return value || null;
  } catch {
    return null;
  }
}
