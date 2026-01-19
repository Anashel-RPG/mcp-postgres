/**
 * SmartTable - Intelligent table rendering with content-aware styling
 *
 * This component uses the ContentAnalyzer to:
 * 1. Detect column types (date, id, number, text, etc.)
 * 2. Apply appropriate column widths and alignments
 * 3. Enable infographic date display in first column when appropriate
 * 4. Handle table collapse/expand for large tables
 */
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { TableCellContext } from '../../context/ChatRenderContext';
import { analyzeTable, type TableAnalysis } from '../../utils/contentAnalyzer';
import { renderInlineMarkdownWithSmartTags, type GlossaryTerm } from './smartMarkdown';
import { useOpenModal } from '../modals';
import { useStreamingMode } from '../../context/StreamingModeContext';
import { useI18n } from '../../hooks/useI18n';

interface SmartTableProps {
  header: string[];
  rows: string[][];
  align?: Array<'left' | 'center' | 'right'>;
  userTimeZone?: string;
  onConversationClick?: (id: string) => void;
  onAgentClick?: (id: string) => void;
  onRequestSidebarMinimize?: () => void;
  glossaryTerms?: GlossaryTerm[];
  /** Force a specific table variant class (e.g., 'agent-convos') */
  variant?: string;
  /** Maximum rows to show before collapsing */
  maxPreviewRows?: number;
  /** Whether the message is still being streamed (disables aggressive layout changes) */
  isStreaming?: boolean;
}

/**
 * SmartTable - The main intelligent table component
 */
export function SmartTable({
  header,
  rows,
  align,
  userTimeZone,
  onConversationClick,
  onAgentClick,
  onRequestSidebarMinimize,
  glossaryTerms,
  variant,
  maxPreviewRows = 4,
  isStreaming = false,
}: SmartTableProps) {
  const { openTable } = useOpenModal();
  const { t } = useI18n();

  // Analyze the table content
  const analysis = useMemo(() => analyzeTable(header, rows), [header, rows]);

  // Compute effective alignment (use provided or fall back to analyzed)
  const effectiveAlign = useMemo(() => {
    if (align && align.length === header.length) {
      // Use provided alignment but override first column to left
      return align.map((a, i) => i === 0 ? 'left' as const : a);
    }
    return analysis.columns.map((col, i) => i === 0 ? 'left' as const : col.alignment);
  }, [align, header.length, analysis.columns]);

  // Collapse logic
  const shouldCollapse = rows.length > maxPreviewRows + 1;
  const visibleRows = shouldCollapse ? rows.slice(0, maxPreviewRows) : rows;
  const remaining = rows.length - visibleRows.length;

  // Build title for modal
  const title = useMemo(() => {
    const h = header.slice(0, 3).join(' • ');
    return h ? t('table.title_prefix', { header: h }) : t('table.title_default');
  }, [header, t]);

  // Refs for measuring overflow
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const tableRef = useRef<HTMLTableElement | null>(null);
  const [forceReportPreview, setForceReportPreview] = useState(false);

  // Measure if table overflows and decide whether to minimize sidebar or show report button
  // IMPORTANT: Skip aggressive layout changes (forceReportPreview, sidebar minimize) while streaming
  // to prevent jarring UX where table suddenly disappears mid-stream.
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    const table = tableRef.current;
    if (!scroller || !table) return;

    const SIDEBAR_GAIN_PX = 308;
    const REPORT_OVERFLOW_PX = SIDEBAR_GAIN_PX + 120;

    const measure = () => {
      // During streaming, don't make aggressive layout decisions
      if (isStreaming) {
        setForceReportPreview(false);
        return;
      }

      const overflowPx = table.scrollWidth - scroller.clientWidth;
      if (!Number.isFinite(overflowPx) || overflowPx <= 8) {
        setForceReportPreview(false);
        return;
      }

      if (overflowPx >= REPORT_OVERFLOW_PX) {
        setForceReportPreview(true);
        return;
      }

      setForceReportPreview(false);
      onRequestSidebarMinimize?.();
    };

    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => measure()) : null;
    ro?.observe(scroller);
    ro?.observe(table);
    window.addEventListener('resize', measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [header.length, rows.length, onRequestSidebarMinimize, isStreaming]);

  // Build CSS classes for the table
  const tableClasses = useMemo(() => {
    const classes = [
      'md-table',
      'chat-table',
    ];

    // Add layout strategy class
    classes.push(`chat-table--${analysis.layoutStrategy}`);

    // Add data table class for compact styling
    if (analysis.isDataTable && header.length >= 4) {
      classes.push('chat-table--data');
    }

    // Add infographic first column class
    if (analysis.semantics.useInfographicDates) {
      classes.push('chat-table--infographic-first');
    }

    // Add variant class if specified
    if (variant) {
      classes.push(`md-table--${variant}`);
    }

    return classes.join(' ');
  }, [analysis, header.length, variant]);

  // Force report preview mode for very wide tables
  if (forceReportPreview) {
    return (
      <div className="md-table-wrap chat-table-wrap">
        <button
          type="button"
          onClick={() => openTable({ header, align: align || effectiveAlign, rows }, title)}
          className="md-table-more-pill chat-table-more-pill"
          title={t('table.open_full_report_title')}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <TableIcon />
            <span>{t('table.view_report')}</span>
            <span style={{ opacity: 0.85, fontWeight: 700 }}>
              {t('table.meta_counts', { rows: rows.length, cols: header.length })}
            </span>
          </span>
        </button>
      </div>
    );
  }

  return (
    <div className={`md-table-wrap chat-table-wrap ${shouldCollapse ? 'md-table-collapsed chat-table-collapsed' : ''}`}>
      <div className="md-table-scroll chat-table-scroll" ref={scrollRef}>
        <table
          className={tableClasses}
          data-cols={header.length}
          ref={tableRef}
        >
          <thead>
            <tr>
              {header.map((h, colIdx) => (
                <SmartTableHeader
                  key={`h_${colIdx}`}
                  content={h}
                  colIndex={colIdx}
                  align={effectiveAlign[colIdx]}
                  analysis={analysis}
                  userTimeZone={userTimeZone}
                  onConversationClick={onConversationClick}
                  onAgentClick={onAgentClick}
                  glossaryTerms={glossaryTerms}
                />
              ))}
            </tr>
          </thead>
          <tbody>
            {visibleRows.map((row, rowIdx) => (
              <tr key={`r_${rowIdx}`}>
                {row.map((cell, colIdx) => (
                  <SmartTableCell
                    key={`c_${rowIdx}_${colIdx}`}
                    content={cell}
                    rowIndex={rowIdx}
                    colIndex={colIdx}
                    align={effectiveAlign[colIdx]}
                    analysis={analysis}
                    totalRows={rows.length}
                    userTimeZone={userTimeZone}
                    onConversationClick={onConversationClick}
                    onAgentClick={onAgentClick}
                    glossaryTerms={glossaryTerms}
                  />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {shouldCollapse && (
        <>
          <div className="md-table-fade" aria-hidden="true" />
          <div className="md-table-more-overlay chat-table-more-overlay">
            <button
              type="button"
              onClick={() => openTable({ header, align: align || effectiveAlign, rows }, title)}
              className="md-table-more-pill chat-table-more-pill"
              title={t('table.open_full_table_title')}
            >
              {t('table.more_rows_click', { count: remaining })}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * SmartTableHeader - Header cell with appropriate context
 */
function SmartTableHeader({
  content,
  colIndex,
  align,
  analysis,
  userTimeZone,
  onConversationClick,
  onAgentClick,
  glossaryTerms,
}: {
  content: string;
  colIndex: number;
  align: 'left' | 'center' | 'right';
  analysis: TableAnalysis;
  userTimeZone?: string;
  onConversationClick?: (id: string) => void;
  onAgentClick?: (id: string) => void;
  glossaryTerms?: GlossaryTerm[];
}) {
  const { censorNode } = useStreamingMode();
  const columnType = analysis.columns[colIndex]?.type || 'text';

  return (
    <th
      style={{ textAlign: align }}
      data-col-type={columnType}
    >
      <div className="chat-table-cell">
        {renderInlineMarkdownWithSmartTags(content, {
          userTimeZone,
          onConversationClick,
          onAgentClick,
          postprocess: censorNode,
          glossaryTerms,
        })}
      </div>
    </th>
  );
}

/**
 * SmartTableCell - Data cell with proper render context
 */
function SmartTableCell({
  content,
  rowIndex,
  colIndex,
  align,
  analysis,
  totalRows,
  userTimeZone,
  onConversationClick,
  onAgentClick,
  glossaryTerms,
}: {
  content: string;
  rowIndex: number;
  colIndex: number;
  align: 'left' | 'center' | 'right';
  analysis: TableAnalysis;
  totalRows: number;
  userTimeZone?: string;
  onConversationClick?: (id: string) => void;
  onAgentClick?: (id: string) => void;
  glossaryTerms?: GlossaryTerm[];
}) {
  const { censorNode } = useStreamingMode();
  const isFirstColumn = colIndex === 0;
  const isLastColumn = colIndex === analysis.columnCount - 1;
  const columnType = analysis.columns[colIndex]?.type || 'text';

  // Build container classes for context
  const containerClasses = [
    'chat-container--table',
    isFirstColumn ? 'chat-container--first-column' : 'chat-container--other-column',
  ];

  // Add infographic class for first column dates
  if (isFirstColumn && analysis.semantics.useInfographicDates) {
    containerClasses.push('chat-container--infographic-date');
  } else {
    containerClasses.push('chat-container--simple-date');
  }

  return (
    <td
      style={{ textAlign: align }}
      data-col-type={columnType}
      className={containerClasses.join(' ')}
    >
      <TableCellContext
        position={{
          row: rowIndex,
          column: colIndex,
          isFirstColumn,
          isLastColumn,
          isHeader: false,
          columnCount: analysis.columnCount,
          rowCount: totalRows,
        }}
        semantics={analysis.semantics}
      >
        <div className="chat-table-cell">
          {renderInlineMarkdownWithSmartTags(content, {
            userTimeZone,
            onConversationClick,
            onAgentClick,
            postprocess: censorNode,
            glossaryTerms,
          })}
        </div>
      </TableCellContext>
    </td>
  );
}

/**
 * Table icon for report preview button
 */
function TableIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <line x1="8" y1="13" x2="16" y2="13" />
      <line x1="8" y1="17" x2="16" y2="17" />
      <line x1="8" y1="9" x2="10" y2="9" />
    </svg>
  );
}

export default SmartTable;
