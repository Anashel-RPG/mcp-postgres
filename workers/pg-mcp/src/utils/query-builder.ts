import type { Filter, FilterOperator, ValueSpec, AggFunction } from '../types';

/**
 * Escape identifier (table/column name) for safe SQL
 */
export function escapeIdentifier(name: string): string {
  // Only allow alphanumeric, underscore, and dot (for schema.table)
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)?$/.test(name)) {
    throw new Error(`Invalid identifier: ${name}`);
  }
  // Quote each part
  return name.split('.').map(part => `"${part}"`).join('.');
}

/**
 * Build WHERE clause from filters
 */
export function buildWhereClause(
  filters: Filter[],
  startParamIndex = 1
): { clause: string; params: unknown[]; nextIndex: number } {
  if (filters.length === 0) {
    return { clause: '', params: [], nextIndex: startParamIndex };
  }

  const conditions: string[] = [];
  const params: unknown[] = [];
  let paramIndex = startParamIndex;

  for (const filter of filters) {
    const col = escapeIdentifier(filter.column);

    switch (filter.operator) {
      case 'equals':
        conditions.push(`${col} = $${paramIndex++}`);
        params.push(filter.value);
        break;

      case 'not_equals':
        conditions.push(`${col} != $${paramIndex++}`);
        params.push(filter.value);
        break;

      case 'in':
        if (!Array.isArray(filter.values) || filter.values.length === 0) {
          throw new Error('IN operator requires non-empty values array');
        }
        const placeholders = filter.values.map(() => `$${paramIndex++}`).join(', ');
        conditions.push(`${col} IN (${placeholders})`);
        params.push(...filter.values);
        break;

      case 'not_in':
        if (!Array.isArray(filter.values) || filter.values.length === 0) {
          throw new Error('NOT IN operator requires non-empty values array');
        }
        const notPlaceholders = filter.values.map(() => `$${paramIndex++}`).join(', ');
        conditions.push(`${col} NOT IN (${notPlaceholders})`);
        params.push(...filter.values);
        break;

      case 'between':
        if (!Array.isArray(filter.values) || filter.values.length !== 2) {
          throw new Error('BETWEEN operator requires exactly 2 values');
        }
        conditions.push(`${col} BETWEEN $${paramIndex++} AND $${paramIndex++}`);
        params.push(...filter.values);
        break;

      case 'contains':
        conditions.push(`${col} ILIKE $${paramIndex++}`);
        params.push(`%${filter.value}%`);
        break;

      case 'starts_with':
        conditions.push(`${col} ILIKE $${paramIndex++}`);
        params.push(`${filter.value}%`);
        break;

      case 'ends_with':
        conditions.push(`${col} ILIKE $${paramIndex++}`);
        params.push(`%${filter.value}`);
        break;

      case 'gt':
        conditions.push(`${col} > $${paramIndex++}`);
        params.push(filter.value);
        break;

      case 'gte':
        conditions.push(`${col} >= $${paramIndex++}`);
        params.push(filter.value);
        break;

      case 'lt':
        conditions.push(`${col} < $${paramIndex++}`);
        params.push(filter.value);
        break;

      case 'lte':
        conditions.push(`${col} <= $${paramIndex++}`);
        params.push(filter.value);
        break;

      case 'is_null':
        conditions.push(`${col} IS NULL`);
        break;

      case 'is_not_null':
        conditions.push(`${col} IS NOT NULL`);
        break;

      default:
        throw new Error(`Unknown filter operator: ${filter.operator}`);
    }
  }

  return {
    clause: `WHERE ${conditions.join(' AND ')}`,
    params,
    nextIndex: paramIndex,
  };
}

/**
 * Build SELECT clause from column list
 */
export function buildSelectClause(columns: string[]): string {
  if (columns.length === 0) {
    return '*';
  }
  return columns.map(col => escapeIdentifier(col)).join(', ');
}

/**
 * Build ORDER BY clause
 */
export function buildOrderByClause(
  orderBy: Array<{ column: string; direction?: 'asc' | 'desc' }>
): string {
  if (orderBy.length === 0) {
    return '';
  }

  const parts = orderBy.map(({ column, direction = 'asc' }) => {
    const dir = direction.toLowerCase() === 'desc' ? 'DESC' : 'ASC';
    return `${escapeIdentifier(column)} ${dir}`;
  });

  return `ORDER BY ${parts.join(', ')}`;
}

/**
 * Build aggregation expression
 */
function buildAggExpression(spec: ValueSpec): string {
  const isCountStar = spec.agg === 'count' && String(spec.field) === '*';
  if (String(spec.field) === '*' && !isCountStar) {
    throw new Error('Invalid aggregation field: "*" is only allowed with agg="count" (COUNT(*)).');
  }

  const col = isCountStar ? '*' : escapeIdentifier(spec.field);
  const alias = spec.alias ? escapeIdentifier(spec.alias) : null;

  let expr: string;
  switch (spec.agg) {
    case 'sum':
      expr = `SUM(${col})`;
      break;
    case 'avg':
      expr = `AVG(${col})`;
      break;
    case 'min':
      expr = `MIN(${col})`;
      break;
    case 'max':
      expr = `MAX(${col})`;
      break;
    case 'count':
      expr = isCountStar ? `COUNT(*)` : `COUNT(${col})`;
      break;
    case 'count_distinct':
      expr = `COUNT(DISTINCT ${col})`;
      break;
    default:
      throw new Error(`Unknown aggregation function: ${spec.agg}`);
  }

  if (alias) return `${expr} AS ${alias}`;
  if (isCountStar) return `${expr} AS "count_rows"`;
  return `${expr} AS "${spec.agg}_${spec.field}"`;
}

/**
 * Build pivot query
 */
export function buildPivotQuery(
  source: string,
  filters: Filter[],
  rows: string[],
  cols: string[],
  values: ValueSpec[],
  limit: number,
  offset = 0
): { sql: string; params: unknown[] } {
  const tableName = escapeIdentifier(source);

  // Build WHERE clause
  const { clause: whereClause, params } = buildWhereClause(filters);

  // Build GROUP BY columns
  const groupByCols = [...rows, ...cols];
  const selectCols = groupByCols.map(col => escapeIdentifier(col));

  // Build aggregations
  const aggExprs = values.map(buildAggExpression);

  // Default ordering: put the highest-valued groups first (matches typical "top diagnoses" / "most common" usage).
  // Tie-breaker: stable ordering by the group-by columns.
  //
  // NOTE: The aggregation alias can include dots when derived from fields like "schema.col" (e.g. "count_schema.col"),
  // so we must quote it as a single identifier (not treat it as schema-qualified).
  const primaryValue = values[0];
  const primaryAliasRaw = primaryValue?.alias ? String(primaryValue.alias) : (primaryValue ? `${primaryValue.agg}_${primaryValue.field}` : '');
  const primaryAliasQuoted = primaryAliasRaw ? `"${primaryAliasRaw.replace(/"/g, '""')}"` : '1';
  const orderBy = `ORDER BY ${primaryAliasQuoted} DESC, ${selectCols[0] || '1'}`;

  // Build full query
  const sql = `
    SELECT ${[...selectCols, ...aggExprs].join(', ')}
    FROM ${tableName}
    ${whereClause}
    GROUP BY ${selectCols.join(', ')}
    ${orderBy}
    LIMIT ${limit}
    OFFSET ${offset}
  `.trim();

  return { sql, params };
}

/**
 * Build view query (simple SELECT with pagination)
 */
export function buildViewQuery(
  source: string,
  filters: Filter[],
  columns: string[],
  orderBy: Array<{ column: string; direction?: 'asc' | 'desc' }>,
  limit: number,
  offset = 0
): { sql: string; params: unknown[] } {
  const tableName = escapeIdentifier(source);
  const selectClause = buildSelectClause(columns);
  const { clause: whereClause, params } = buildWhereClause(filters);
  const orderByClause = buildOrderByClause(orderBy);

  const sql = `
    SELECT ${selectClause}
    FROM ${tableName}
    ${whereClause}
    ${orderByClause}
    LIMIT ${limit}
    OFFSET ${offset}
  `.trim();

  return { sql, params };
}

/**
 * Build count query
 */
export function buildCountQuery(
  source: string,
  filters: Filter[]
): { sql: string; params: unknown[] } {
  const tableName = escapeIdentifier(source);
  const { clause: whereClause, params } = buildWhereClause(filters);

  const sql = `
    SELECT COUNT(*) as count
    FROM ${tableName}
    ${whereClause}
  `.trim();

  return { sql, params };
}
