import type { Env, ToolDefinition, ToolResult, Filter, ValueSpec, DatasetHandle } from '../types';
import { isSourceAllowed, describeSource, listSources, executeQuery, consumeDbTiming, getSourceRowCountEstimate, getDefaultSource } from '../services/postgres';
import { buildPivotQuery, buildViewQuery, escapeIdentifier, buildWhereClause } from '../utils/query-builder';
import type { Telemetry } from '@shared/telemetry';

/**
 * Tool definitions for MCP
 */
export const toolDefinitions: ToolDefinition[] = [
  {
    name: 'list_sources',
    description: 'List all available database tables and views that can be queried. Call this first to discover what data is available.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'describe_source',
    description: 'Get detailed schema information about a table or view, including columns, types, row count estimates, time ranges, and sample values for low-cardinality columns. Use this to understand the structure before querying.',
    inputSchema: {
      type: 'object',
      properties: {
        source: {
          type: 'string',
          description: 'Table or view name (e.g., "orders" or "analytics.events")',
        },
      },
      required: ['source'],
    },
  },
  {
    name: 'scope',
    description: 'Create a filtered dataset that can be used for subsequent pivot, view, or get_rows operations. Returns a dataset_id handle and a small preview. This is optional: for one-off aggregation, you can call pivot directly with source+filters. Scope returns a fast total row estimate (not an exact COUNT).',
    inputSchema: {
      type: 'object',
      properties: {
        source: {
          type: 'string',
          description: 'Table or view name',
        },
        filters: {
          type: 'array',
          description: 'Array of filter conditions',
          items: {
            type: 'object',
            properties: {
              column: { type: 'string', description: 'Column name to filter on' },
              operator: {
                type: 'string',
                enum: ['equals', 'not_equals', 'in', 'not_in', 'between', 'contains', 'starts_with', 'ends_with', 'gt', 'gte', 'lt', 'lte', 'is_null', 'is_not_null'],
                description: 'Filter operator',
              },
              value: { description: 'Single value for equals, contains, etc.' },
              values: {
                type: 'array',
                description: 'Array of values for in, between, etc.',
                items: {},
              },
            },
            required: ['column', 'operator'],
          },
        },
        select: {
          type: 'array',
          items: { type: 'string' },
          description: 'Columns to include (empty for all)',
        },
        limit: {
          type: 'number',
          description: 'Preview row limit (default: 10, max: 25)',
        },
      },
      required: ['source'],
    },
  },
  {
    name: 'pivot',
    description: 'Run aggregations and group-by operations. You can pivot either a scoped dataset (dataset_id) OR pivot directly from a source+filters (avoids needing scope for one-off analysis). Returns compact summary data perfect for analysis.',
    inputSchema: {
      type: 'object',
      properties: {
        dataset_id: {
          type: 'string',
          description: 'Dataset handle from scope operation',
        },
        source: {
          type: 'string',
          description: 'Optional: table/view name to pivot directly (e.g., "orders" or "analytics.events"). Use this for one-off pivots when you do not need dataset_id.',
        },
        filters: {
          type: 'array',
          description: 'Optional: filters applied when pivoting directly from source (ignored when dataset_id is provided)',
          items: {
            type: 'object',
            properties: {
              column: { type: 'string', description: 'Column name to filter on' },
              operator: {
                type: 'string',
                enum: ['equals', 'not_equals', 'in', 'not_in', 'between', 'contains', 'starts_with', 'ends_with', 'gt', 'gte', 'lt', 'lte', 'is_null', 'is_not_null'],
                description: 'Filter operator',
              },
              value: { description: 'Single value for equals, contains, etc.' },
              values: {
                type: 'array',
                description: 'Array of values for in, between, etc.',
                items: {},
              },
            },
            required: ['column', 'operator'],
          },
        },
        rows: {
          type: 'array',
          items: { type: 'string' },
          description: 'Columns to group by (row dimension)',
        },
        cols: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional second dimension columns',
        },
        values: {
          type: 'array',
          description: 'Aggregations to compute',
          items: {
            type: 'object',
            properties: {
              field: { type: 'string', description: 'Column to aggregate' },
              agg: {
                type: 'string',
                enum: ['sum', 'avg', 'min', 'max', 'count', 'count_distinct'],
                description: 'Aggregation function',
              },
              alias: { type: 'string', description: 'Optional alias for result column' },
            },
            required: ['field', 'agg'],
          },
        },
        limit: {
          type: 'number',
          description: 'Max rows to return (default: 50, max: 100)',
        },
        offset: {
          type: 'number',
          description: 'Offset for pagination (default: 0)',
        },
        query_timeout_ms: {
          type: 'number',
          description: 'Optional client-side DB read timeout override (milliseconds) for this pivot only. Use for heavy scans; defaults to PG_QUERY_TIMEOUT_MS.',
        },
      },
      required: ['rows', 'values'],
    },
  },
  {
    name: 'view',
    description: 'Get paginated example rows from a dataset for inspection. Use after narrowing with scope and analyzing with pivot.',
    inputSchema: {
      type: 'object',
      properties: {
        dataset_id: {
          type: 'string',
          description: 'Dataset handle from scope operation',
        },
        columns: {
          type: 'array',
          items: { type: 'string' },
          description: 'Columns to return (empty for all)',
        },
        order_by: {
          type: 'array',
          description: 'Sort order',
          items: {
            type: 'object',
            properties: {
              column: { type: 'string' },
              direction: { type: 'string', enum: ['asc', 'desc'] },
            },
            required: ['column'],
          },
        },
        limit: {
          type: 'number',
          description: 'Max rows (default: 25, max: 200)',
        },
        offset: {
          type: 'number',
          description: 'Offset for pagination (default: 0)',
        },
      },
      required: ['dataset_id'],
    },
  },
  {
    name: 'get_rows',
    description: 'Get specific rows matching exact conditions. Only use after narrowing the search space with scope and pivot. Requires at least one strong predicate.',
    inputSchema: {
      type: 'object',
      properties: {
        dataset_id: {
          type: 'string',
          description: 'Dataset handle from scope operation',
        },
        where: {
          type: 'array',
          description: 'Additional filters (on top of dataset filters)',
          items: {
            type: 'object',
            properties: {
              column: { type: 'string' },
              operator: {
                type: 'string',
                enum: ['equals', 'in', 'between'],
              },
              value: {},
              values: { type: 'array', items: {} },
            },
            required: ['column', 'operator'],
          },
        },
        limit: {
          type: 'number',
          description: 'Max rows (default: 25, max: 50)',
        },
      },
      required: ['dataset_id', 'where'],
    },
  },
];

/**
 * Create a JSON result
 */
function jsonResult(data: unknown, isError = false): ToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    isError,
  };
}

/**
 * Get dataset from Durable Object (uses direct DO fetch)
 */
async function getDataset(
  env: Env,
  datasetId: string,
  userId?: string,
  tenantId?: string,
  telemetry?: Telemetry
): Promise<DatasetHandle> {
  const id = env.DATASET_STORE.idFromName('global');
  const stub = env.DATASET_STORE.get(id);

  const headers = new Headers();
  if (userId) headers.set('X-User-Id', userId);
  if (tenantId) headers.set('X-Tenant-Id', tenantId);

  const url = `http://internal/get/${datasetId}`;
  const response = await stub.fetch(url, { headers });

  if (!response.ok) {
    const error = await response.json() as { error: string };
    throw new Error(error.error || 'Dataset not found');
  }

  return response.json() as Promise<DatasetHandle>;
}

/**
 * Create dataset in Durable Object (uses direct DO fetch)
 */
async function createDataset(
  env: Env,
  source: string,
  filters: Filter[],
  select: string[],
  totalRows?: number,
  userId?: string,
  tenantId?: string,
  telemetry?: Telemetry
): Promise<{ id: string; expiresAt: number }> {
  const id = env.DATASET_STORE.idFromName('global');
  const stub = env.DATASET_STORE.get(id);

  const url = 'http://internal/create';
  const response = await stub.fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      source,
      filters,
      select,
      totalRows,
      userId,
      tenantId,
    }),
  });

  if (!response.ok) {
    const error = await response.json() as { error: string };
    throw new Error(error.error || 'Failed to create dataset');
  }

  return response.json() as Promise<{ id: string; expiresAt: number }>;
}

/**
 * Execute a tool with logging support
 */
export async function executeTool(
  env: Env,
  name: string,
  args: Record<string, unknown>,
  userId?: string,
  tenantId?: string,
  telemetry?: Telemetry
): Promise<ToolResult> {
  const sanitizeToolErrorMessage = (err: unknown): string => {
    const msg = err instanceof Error ? err.message : 'Unknown error';
    // Allowlist "expected" validation failures that are safe to surface to the client.
    const safePrefixes = [
      'source is required',
      'pivot requires either dataset_id',
      'At least one ',
      'IN operator requires',
      'NOT IN operator requires',
      'BETWEEN operator requires',
      'Unknown filter operator',
      'Unknown aggregation function',
      'Invalid aggregation field',
      'Invalid identifier',
      'Source not allowed',
      'Dataset not found',
      'Dataset expired',
      'Auth scope mismatch',
      'Tenant mismatch',
      'User mismatch',
        // Performance/timeout errors (safe; do not include SQL).
        'Query timed out after ',
    ];
    if (safePrefixes.some(p => msg.startsWith(p))) return msg;
    return 'Internal error';
  };

  const logToolPayload = (res: ToolResult) => {
    try {
      const txt = res?.content?.[0]?.text ?? '';
      const bytes = new TextEncoder().encode(txt).length;
      telemetry?.info('tool:result', {
        tool: name,
        isError: Boolean(res.isError),
        result_bytes: bytes,
        result_chars: txt.length,
      });
    } catch {
      // ignore
    }
  };

  const toolStart = Date.now();
  const withTiming = <T extends Record<string, unknown>>(obj: T): T & {
    _timing: { tool_ms: number; db?: ReturnType<typeof consumeDbTiming> };
  } => {
    const db = consumeDbTiming(telemetry);
    return {
      ...obj,
      _timing: {
        tool_ms: Date.now() - toolStart,
        ...(db ? { db } : {}),
      },
    };
  };

  try {
    switch (name) {
      case 'list_sources': {
        const sources = await listSources(env, userId, tenantId, telemetry);
        const res = jsonResult(withTiming({
          sources,
          count: sources.length,
          hint: 'Use describe_source to get detailed schema for a specific table or view',
        }));
        logToolPayload(res);
        return res;
      }

      case 'describe_source': {
        let source = args.source as string;
        if (!source) {
          const def = await getDefaultSource(env, userId, tenantId, telemetry);
          if (def) source = def;
        }
        if (!source) {
          const res = jsonResult(withTiming({ error: 'source is required' }), true);
          logToolPayload(res);
          return res;
        }
        if (!isSourceAllowed(source, env)) {
          const res = jsonResult(withTiming({ error: `Source not allowed: ${source}` }), true);
          logToolPayload(res);
          return res;
        }
        const info = await describeSource(env, source, userId, tenantId, telemetry);
        const res = jsonResult(withTiming({
          ...info,
          hint: [
            'Use scope to create a filtered dataset for analysis.',
            'Performance tip: when both *_code and *_description exist, prefer pivoting on *_code and use *_description for display.',
          ].join(' '),
        }));
        logToolPayload(res);
        return res;
      }

      case 'scope': {
        let source = args.source as string;
        if (!source) {
          const def = await getDefaultSource(env, userId, tenantId, telemetry);
          if (def) source = def;
        }
        if (!source) {
          const res = jsonResult(withTiming({ error: 'source is required' }), true);
          logToolPayload(res);
          return res;
        }
        if (!isSourceAllowed(source, env)) {
          const res = jsonResult(withTiming({ error: `Source not allowed: ${source}` }), true);
          logToolPayload(res);
          return res;
        }

        const filters = (args.filters as Filter[]) || [];
        const select = (args.select as string[]) || [];
        const max = Number(env.MAX_PREVIEW_ROWS) || 25;
        const cap = max <= 0 ? Number.MAX_SAFE_INTEGER : max;
        const limit = Math.min(Number(args.limit) || 10, cap);

        // Lightweight row estimate (fast; avoids COUNT(*) full scans).
        // NOTE: This is an estimate for the *whole source* (not for the filtered subset).
        const totalRowsEstimate = await getSourceRowCountEstimate(env, source, userId, tenantId, telemetry);

        // Create dataset handle (store estimate so pivot can return it without re-counting)
        const dataset = await createDataset(env, source, filters, select, totalRowsEstimate, userId, tenantId, telemetry);

        // Get preview rows
        const tableName = escapeIdentifier(source);
        const selectClause = select.length > 0
          ? select.map(c => escapeIdentifier(c)).join(', ')
          : '*';
        const { clause: whereClause, params } = buildWhereClause(filters);

        const previewQuery = `
          SELECT ${selectClause}
          FROM ${tableName}
          ${whereClause}
          LIMIT ${limit}
        `.trim();

        const preview = await executeQuery(env, previewQuery, params, userId, tenantId, telemetry);

        const res = jsonResult(withTiming({
          dataset_id: dataset.id,
          expires_at: new Date(dataset.expiresAt).toISOString(),
          source,
          filters_applied: filters.length,
          total_rows: totalRowsEstimate,
          total_rows_is_estimate: true,
          total_rows_estimate: totalRowsEstimate,
          preview,
          preview_rows: preview.length,
          hint: totalRowsEstimate > 100
            ? 'Large dataset - use pivot for aggregated analysis before view/get_rows'
            : 'Use view for full data or pivot for aggregated analysis',
        }));
        logToolPayload(res);
        return res;
      }

      case 'pivot': {
        const datasetId = args.dataset_id as string | undefined;
        let sourceArg = args.source as string | undefined;
        if (!datasetId && !sourceArg) {
          const def = await getDefaultSource(env, userId, tenantId, telemetry);
          if (def) sourceArg = def;
        }
        if (!datasetId && !sourceArg) {
          const res = jsonResult(withTiming({ error: 'pivot requires either dataset_id (from scope) or source (for direct pivot)' }), true);
          logToolPayload(res);
          return res;
        }

        const dataset = datasetId ? await getDataset(env, datasetId, userId, tenantId, telemetry) : undefined;
        const source = dataset?.source || sourceArg || '';
        if (!source) {
          const res = jsonResult(withTiming({ error: 'source is required' }), true);
          logToolPayload(res);
          return res;
        }
        if (!isSourceAllowed(source, env)) {
          const res = jsonResult(withTiming({ error: `Source not allowed: ${source}` }), true);
          logToolPayload(res);
          return res;
        }
        const effectiveFilters = (dataset?.filters || (args.filters as Filter[]) || []);
        const rows = (args.rows as string[]) || [];
        const cols = (args.cols as string[]) || [];
        const values = (args.values as ValueSpec[]) || [];

        if (rows.length === 0) {
          const res = jsonResult(withTiming({ error: 'At least one row dimension is required' }), true);
          logToolPayload(res);
          return res;
        }
        if (values.length === 0) {
          const res = jsonResult(withTiming({ error: 'At least one value aggregation is required' }), true);
          logToolPayload(res);
          return res;
        }

        const max = Number(env.MAX_PIVOT_ROWS) || 100;
        const cap = max <= 0 ? Number.MAX_SAFE_INTEGER : max;
        const limit = Math.min(Number(args.limit) || 50, cap);
        const offset = Number(args.offset) || 0;
        const requestedTimeoutMsRaw = Number((args as any).query_timeout_ms);
        const requestedTimeoutMs =
          Number.isFinite(requestedTimeoutMsRaw) && requestedTimeoutMsRaw > 0
            ? Math.min(requestedTimeoutMsRaw, 10 * 60_000) // hard cap: 10 minutes
            : undefined;

        const { sql, params } = buildPivotQuery(
          source,
          effectiveFilters,
          rows,
          cols,
          values,
          // Fetch one extra row to determine if more results exist (avoids ambiguous "count==limit" truncation).
          limit + 1,
          offset
        );

        const resultsRaw = await executeQuery(
          env,
          sql,
          params,
          userId,
          tenantId,
          telemetry,
          requestedTimeoutMs ? { queryTimeoutMs: requestedTimeoutMs } : undefined
        );
        const hasMore = resultsRaw.length > limit;
        const results = hasMore ? resultsRaw.slice(0, limit) : resultsRaw;

        const nextOffset = hasMore ? offset + limit : undefined;
        const page = {
          offset,
          limit,
          returned: results.length,
          has_more: hasMore,
          next_offset: nextOffset,
        };

        const res = jsonResult(withTiming({
          ...(datasetId ? { dataset_id: datasetId } : {}),
          ...(datasetId ? { mode: 'dataset' as const } : { mode: 'direct' as const }),
          source,
          filters_applied: effectiveFilters.length,
          dataset_total_rows: typeof dataset?.totalRows === 'number' ? dataset.totalRows : undefined,
          dataset_total_rows_is_estimate: typeof dataset?.totalRows === 'number' ? true : undefined,
          dimensions: { rows, cols },
          aggregations: values.map(v => `${v.agg}(${v.field})`),
          // Ordering is applied in SQL (see buildPivotQuery). Today it's not configurable via the tool input;
          // this metadata makes the behavior explicit for LLMs and the UI.
          order_by: [
            {
              field: values[0]?.alias ? String(values[0].alias) : `${values[0]?.agg}_${values[0]?.field}`,
              direction: 'desc' as const,
            },
            ...(rows[0] ? [{ field: rows[0], direction: 'asc' as const }] : []),
          ],
          results,
          result_count: results.length,
          // Paging (do not call this "truncation" — this tool returns a page of results when there are more groups)
          offset,
          limit,
          has_more: hasMore,
          next_offset: nextOffset,
          page,
          hint: hasMore
            ? `More groups available — this is a page of results. Next page: use offset ${nextOffset} (limit ${limit}, max ${cap}).`
            : 'Use view to see example rows or get_rows for specific records',
        }));
        logToolPayload(res);
        return res;
      }

      case 'view': {
        const datasetId = args.dataset_id as string;
        if (!datasetId) {
          const res = jsonResult(withTiming({ error: 'dataset_id is required' }), true);
          logToolPayload(res);
          return res;
        }

        const dataset = await getDataset(env, datasetId, userId, tenantId, telemetry);
        const columns = (args.columns as string[]) || dataset.select || [];
        const orderBy = (args.order_by as Array<{ column: string; direction?: 'asc' | 'desc' }>) || [];
        const max = Number(env.MAX_VIEW_ROWS) || 200;
        const cap = max <= 0 ? Number.MAX_SAFE_INTEGER : max;
        const limit = Math.min(Number(args.limit) || 25, cap);
        const offset = Number(args.offset) || 0;

        const { sql, params } = buildViewQuery(
          dataset.source,
          dataset.filters,
          columns,
          orderBy,
          limit,
          offset
        );

        const results = await executeQuery(env, sql, params, userId, tenantId, telemetry);

        const res = jsonResult(withTiming({
          dataset_id: datasetId,
          source: dataset.source,
          dataset_total_rows: typeof dataset.totalRows === 'number' ? dataset.totalRows : undefined,
          columns: columns.length > 0 ? columns : 'all',
          rows: results,
          row_count: results.length,
          offset,
          has_more: results.length === limit,
          hint: results.length === limit
            ? `More rows available - use offset: ${offset + limit} for next page`
            : undefined,
        }));
        logToolPayload(res);
        return res;
      }

      case 'get_rows': {
        const datasetId = args.dataset_id as string;
        if (!datasetId) {
          const res = jsonResult(withTiming({ error: 'dataset_id is required' }), true);
          logToolPayload(res);
          return res;
        }

        const where = (args.where as Filter[]) || [];
        if (where.length === 0) {
          const res = jsonResult(withTiming({ error: 'At least one where condition is required' }), true);
          logToolPayload(res);
          return res;
        }

        // Validate strong predicate exists
        const strongPredicates = ['equals', 'in', 'between'];
        const hasStrongPredicate = where.some(f => strongPredicates.includes(f.operator));
        if (!hasStrongPredicate) {
          const res = jsonResult(withTiming({
            error: 'At least one strong predicate (equals, in, or between) is required',
          }), true);
          logToolPayload(res);
          return res;
        }

        const dataset = await getDataset(env, datasetId, userId, tenantId, telemetry);
        const max = Number(env.MAX_GET_ROWS) || 50;
        const cap = max <= 0 ? Number.MAX_SAFE_INTEGER : max;
        const limit = Math.min(Number(args.limit) || 25, cap);

        // Combine dataset filters with additional where
        const allFilters = [...dataset.filters, ...where];

        const tableName = escapeIdentifier(dataset.source);
        const selectClause = dataset.select.length > 0
          ? dataset.select.map(c => escapeIdentifier(c)).join(', ')
          : '*';
        const { clause: whereClause, params } = buildWhereClause(allFilters);

        const sql = `
          SELECT ${selectClause}
          FROM ${tableName}
          ${whereClause}
          LIMIT ${limit}
        `.trim();

        const results = await executeQuery(env, sql, params, userId, tenantId, telemetry);

        const res = jsonResult(withTiming({
          dataset_id: datasetId,
          source: dataset.source,
          rows: results,
          row_count: results.length,
          filters_applied: allFilters.length,
        }));
        logToolPayload(res);
        return res;
      }

      default:
        {
          const res = jsonResult(withTiming({ error: `Unknown tool: ${name}` }), true);
          logToolPayload(res);
          return res;
        }
    }
  } catch (error) {
    telemetry?.error('tool:error', error, { tool: name });
    const message = sanitizeToolErrorMessage(error);
    const res = jsonResult(withTiming({ error: message }), true);
    logToolPayload(res);
    return res;
  }
}
