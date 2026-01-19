/**
 * ContentAnalyzer - Intelligent content analysis for smart rendering decisions
 *
 * This module provides the "intelligence" layer that examines content and determines:
 * - What type of content is in each table column
 * - How columns should be sized and aligned
 * - Whether to use special display modes (infographic dates, etc.)
 * - Optimal layout strategies based on content patterns
 */

import type { TableSemantics } from '../context/ChatRenderContext';

// Regex patterns for content detection
const PATTERNS = {
  // IDs
  agentId: /^agent_[a-z0-9]{10,}$/i,
  conversationId: /^conv_[a-z0-9]{10,}$/i,
  genericId: /^[a-z0-9]{20,}$/i,

  // Dates
  isoDate: /^\d{4}-\d{2}-\d{2}$/,
  isoDateTime: /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?(\.\d{1,6})?Z?$/i,
  utcTimestamp: /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\s*UTC$/i,
  humanDate: /^(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s*\d{4}/i,

  // Numbers
  integer: /^-?\d+$/,
  decimal: /^-?\d+\.\d+$/,
  duration: /^\d+[smhd]$/i,
  durationFull: /^(?:\d+h\s*)?\d+m(?:\s*\d+s)?$/i,

  // Status-like
  status: /^(success|failed|error|completed|running|pending|active|inactive|enabled|disabled)$/i,
  result: /^(win|loss|draw|pass|fail|yes|no|true|false)$/i,

  // Action-like (links, buttons)
  action: /^(view|see|open|show|edit|delete|remove|click|go)/i,
  link: /^\[.+\]\(.+\)$/,
};

export type ColumnType = 'date' | 'id' | 'name' | 'number' | 'status' | 'action' | 'text' | 'mixed';

export interface ColumnAnalysis {
  type: ColumnType;
  confidence: number; // 0-1
  maxLength: number;
  avgLength: number;
  wordCount: { min: number; max: number; avg: number };
  isCompact: boolean; // Can be displayed in minimal space
  needsWrap: boolean; // Needs word-wrap for readability
  suggestedWidth: 'auto' | 'fixed' | 'flex';
  suggestedMinWidth?: number;
  suggestedMaxWidth?: number;
  alignment: 'left' | 'center' | 'right';
}

export interface TableAnalysis {
  columnCount: number;
  rowCount: number;
  columns: ColumnAnalysis[];
  semantics: TableSemantics;
  layoutStrategy: 'fixed' | 'auto' | 'hybrid';
  isDataTable: boolean; // Has structured data (IDs, dates, numbers)
  isNarrativeTable: boolean; // Has long text content
}

/**
 * Analyze a single cell's content type
 */
export function analyzeCell(content: string): { type: ColumnType; confidence: number } {
  const trimmed = content.trim();

  if (!trimmed) return { type: 'text', confidence: 0 };

  // Check for IDs
  if (PATTERNS.agentId.test(trimmed) || PATTERNS.conversationId.test(trimmed)) {
    return { type: 'id', confidence: 1 };
  }
  if (PATTERNS.genericId.test(trimmed) && trimmed.length > 20) {
    return { type: 'id', confidence: 0.7 };
  }

  // Check for dates
  if (PATTERNS.isoDate.test(trimmed) || PATTERNS.isoDateTime.test(trimmed) ||
      PATTERNS.utcTimestamp.test(trimmed) || PATTERNS.humanDate.test(trimmed)) {
    return { type: 'date', confidence: 1 };
  }

  // Check for numbers/durations
  if (PATTERNS.integer.test(trimmed) || PATTERNS.decimal.test(trimmed) ||
      PATTERNS.duration.test(trimmed) || PATTERNS.durationFull.test(trimmed)) {
    return { type: 'number', confidence: 1 };
  }

  // Check for status
  if (PATTERNS.status.test(trimmed) || PATTERNS.result.test(trimmed)) {
    return { type: 'status', confidence: 1 };
  }

  // Check for actions
  if (PATTERNS.action.test(trimmed) || PATTERNS.link.test(trimmed)) {
    return { type: 'action', confidence: 0.8 };
  }

  // Short single words are likely names
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length <= 2 && trimmed.length <= 30) {
    return { type: 'name', confidence: 0.6 };
  }

  return { type: 'text', confidence: 0.5 };
}

/**
 * Analyze a table column's content and determine optimal styling
 */
export function analyzeColumn(header: string, cells: string[]): ColumnAnalysis {
  const allContent = [header, ...cells].filter(Boolean);
  const cellAnalyses = allContent.map(analyzeCell);

  // Count type occurrences
  const typeCounts: Record<ColumnType, number> = {
    date: 0, id: 0, name: 0, number: 0, status: 0, action: 0, text: 0, mixed: 0
  };
  let totalConfidence = 0;

  for (const { type, confidence } of cellAnalyses) {
    typeCounts[type] += 1;
    totalConfidence += confidence;
  }

  // Determine dominant type
  const entries = Object.entries(typeCounts) as Array<[ColumnType, number]>;
  entries.sort((a, b) => b[1] - a[1]);
  const dominantType = entries[0][0];
  const dominantCount = entries[0][1];
  const confidence = allContent.length > 0 ? dominantCount / allContent.length : 0;

  // Calculate length statistics
  const lengths = allContent.map(s => s.length);
  const maxLength = Math.max(...lengths, 0);
  const avgLength = lengths.reduce((a, b) => a + b, 0) / (lengths.length || 1);

  // Calculate word counts
  const wordCounts = allContent.map(s => s.split(/\s+/).filter(Boolean).length);
  const wordCountStats = {
    min: Math.min(...wordCounts, 0),
    max: Math.max(...wordCounts, 0),
    avg: wordCounts.reduce((a, b) => a + b, 0) / (wordCounts.length || 1),
  };

  // Determine if content is compact
  const isCompact = maxLength <= 30 && wordCountStats.max <= 3;
  const needsWrap = maxLength > 50 || wordCountStats.max > 5;

  // Determine width strategy
  let suggestedWidth: 'auto' | 'fixed' | 'flex' = 'auto';
  let suggestedMinWidth: number | undefined;
  let suggestedMaxWidth: number | undefined;

  switch (dominantType) {
    case 'date':
      suggestedWidth = 'fixed';
      suggestedMinWidth = 140;
      suggestedMaxWidth = 220;
      break;
    case 'id':
      suggestedWidth = 'fixed';
      suggestedMinWidth = 130;
      suggestedMaxWidth = 180;
      break;
    case 'number':
    case 'status':
      suggestedWidth = 'fixed';
      suggestedMinWidth = 60;
      suggestedMaxWidth = 100;
      break;
    case 'action':
      suggestedWidth = 'fixed';
      suggestedMinWidth = 80;
      suggestedMaxWidth = 140;
      break;
    case 'name':
      suggestedWidth = 'auto';
      suggestedMinWidth = 80;
      suggestedMaxWidth = 200;
      break;
    case 'text':
      suggestedWidth = 'flex';
      suggestedMinWidth = 120;
      break;
    default:
      suggestedWidth = 'auto';
  }

  // Determine alignment
  let alignment: 'left' | 'center' | 'right' = 'left';
  if (['number'].includes(dominantType)) {
    alignment = 'right';
  } else if (['status', 'action', 'id'].includes(dominantType) && isCompact) {
    alignment = 'center';
  }

  return {
    type: dominantType,
    confidence,
    maxLength,
    avgLength,
    wordCount: wordCountStats,
    isCompact,
    needsWrap,
    suggestedWidth,
    suggestedMinWidth,
    suggestedMaxWidth,
    alignment,
  };
}

/**
 * Analyze an entire table and determine optimal layout
 */
export function analyzeTable(header: string[], rows: string[][]): TableAnalysis {
  const columnCount = header.length;
  const rowCount = rows.length;

  // Analyze each column
  const columns: ColumnAnalysis[] = header.map((h, idx) => {
    const cells = rows.map(row => row[idx] || '');
    return analyzeColumn(h, cells);
  });

  // Determine first column type for semantics
  const firstColType = columns[0]?.type ?? 'unknown';

  // Check for specific table patterns
  const hasConversationIds = columns.some(c => c.type === 'id' &&
    rows.some(r => r.some(cell => PATTERNS.conversationId.test(cell.trim()))));
  const hasAgentIds = columns.some(c => c.type === 'id' &&
    rows.some(r => r.some(cell => PATTERNS.agentId.test(cell.trim()))));
  const hasDateFirstColumn = firstColType === 'date';

  // Determine if dates should be infographic
  // Use infographic when: first column is date, table has structured data (IDs/numbers), >3 rows
  const useInfographicDates = hasDateFirstColumn && (hasConversationIds || hasAgentIds) && rowCount >= 3;

  // Build column types array for semantics
  const columnTypes = columns.map(c => c.type as TableSemantics['columnTypes'][number]);

  // Determine layout strategy
  let layoutStrategy: 'fixed' | 'auto' | 'hybrid' = 'auto';
  const hasFlexColumn = columns.some(c => c.suggestedWidth === 'flex');
  const allFixed = columns.every(c => c.suggestedWidth === 'fixed');

  if (allFixed) {
    layoutStrategy = 'fixed';
  } else if (hasFlexColumn) {
    layoutStrategy = 'hybrid';
  }

  // Determine table type
  const isDataTable = columns.filter(c => ['date', 'id', 'number', 'status'].includes(c.type)).length >= 2;
  const isNarrativeTable = columns.some(c => c.type === 'text' && c.needsWrap);

  const semantics: TableSemantics = {
    firstColumnType: firstColType === 'date' || firstColType === 'id' || firstColType === 'name'
      ? firstColType : 'unknown',
    isConversationTable: hasConversationIds,
    isAgentTable: hasAgentIds,
    useInfographicDates,
    columnTypes,
  };

  return {
    columnCount,
    rowCount,
    columns,
    semantics,
    layoutStrategy,
    isDataTable,
    isNarrativeTable,
  };
}

/**
 * Generate CSS custom properties for table styling based on analysis
 */
export function generateTableStyles(analysis: TableAnalysis): Record<string, string> {
  const styles: Record<string, string> = {};

  analysis.columns.forEach((col, idx) => {
    const prefix = `--col-${idx}`;

    // Width
    if (col.suggestedMinWidth) {
      styles[`${prefix}-min-width`] = `${col.suggestedMinWidth}px`;
    }
    if (col.suggestedMaxWidth) {
      styles[`${prefix}-max-width`] = `${col.suggestedMaxWidth}px`;
    }

    // Alignment
    styles[`${prefix}-align`] = col.alignment;

    // Wrap behavior
    styles[`${prefix}-wrap`] = col.needsWrap ? 'normal' : 'nowrap';
  });

  return styles;
}

/**
 * Generate column width CSS for a table
 */
export function generateColumnWidths(analysis: TableAnalysis): string[] {
  return analysis.columns.map((col, idx) => {
    const isFirst = idx === 0;
    const isLast = idx === analysis.columnCount - 1;

    // First column: always left-aligned, can be wider
    if (isFirst) {
      if (col.type === 'date') {
        return 'minmax(150px, 22%)';
      }
      if (col.type === 'name') {
        return 'minmax(100px, 1fr)';
      }
      return 'minmax(80px, auto)';
    }

    // Last column: often flexible
    if (isLast && col.type === 'text') {
      return '1fr';
    }

    // Fixed-width columns
    switch (col.type) {
      case 'date':
        return 'minmax(140px, 180px)';
      case 'id':
        return 'minmax(130px, 170px)';
      case 'number':
        return 'minmax(60px, 90px)';
      case 'status':
        return 'minmax(70px, 100px)';
      case 'action':
        return 'minmax(80px, 120px)';
      case 'name':
        return 'minmax(80px, 180px)';
      default:
        return 'auto';
    }
  });
}

/**
 * Detect if text contains a timestamp that should be rendered as a pill
 */
export function containsTimestamp(text: string): boolean {
  return PATTERNS.isoDateTime.test(text) || PATTERNS.utcTimestamp.test(text);
}

/**
 * Detect if text contains an ID that should be rendered as a pill
 */
export function containsId(text: string): { hasAgent: boolean; hasConversation: boolean } {
  return {
    hasAgent: PATTERNS.agentId.test(text),
    hasConversation: PATTERNS.conversationId.test(text),
  };
}
