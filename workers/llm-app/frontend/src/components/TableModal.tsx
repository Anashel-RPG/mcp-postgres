import { useEffect, useMemo, useRef, useState } from 'react';
import { renderTextWithSmartTags } from './markdown/smartMarkdown';
import type { ModalState } from '../context/ModalContext';
import { useModal } from './modals';
import { StackModalShell } from './modals';
import { useStreamingMode } from '../context/StreamingModeContext';

type MarkdownBlockTable = {
  header: string[];
  align: Array<'left' | 'center' | 'right'>;
  rows: string[][];
};

type ExportFormat = 'csv' | 'json';

function toCsv(rows: string[][]): string {
  const escapeCell = (value: string) => {
    const v = value ?? '';
    const needsQuotes = /[",\n\r]/.test(v) || /^\s|\s$/.test(v);
    const escaped = v.replace(/"/g, '""');
    return needsQuotes ? `"${escaped}"` : escaped;
  };
  return rows.map((r) => r.map((c) => escapeCell(String(c ?? ''))).join(',')).join('\n');
}

function makeUniqueHeaderKeys(header: string[]): string[] {
  const seen = new Map<string, number>();
  return header.map((h, idx) => {
    const base = (h || `col_${idx + 1}`).trim() || `col_${idx + 1}`;
    const key = base.replace(/\s+/g, ' ').trim();
    const count = seen.get(key) ?? 0;
    seen.set(key, count + 1);
    return count === 0 ? key : `${key}_${count + 1}`;
  });
}

function computeEffectiveAlign(block: MarkdownBlockTable): Array<'left' | 'center' | 'right'> {
  const looksLikeConversationId = (s: string) => /^conv_[a-z0-9]{10,}$/i.test(s.trim());
  const looksLikeIsoishDate = (s: string) => {
    const t = s.trim();
    if (!t) return false;
    // ISO-like: 2025-12-14 or 2025-12-14T12:34:56Z
    if (/^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?(?:\.\d{1,6})?)?(?:Z| UTC)?$/i.test(t)) return true;
    // Human-ish: Dec. 12th 2025 at 2:54 PM EST
    if (/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\.?\s+\d{1,2}(?:st|nd|rd|th)?\s+\d{4}\b/i.test(t)) return true;
    return false;
  };

  const width = block.header.length;
  const out: Array<'left' | 'center' | 'right'> = new Array(width).fill('left');

  for (let c = 0; c < width; c++) {
    if (c === 0) {
      out[c] = 'left';
      continue;
    }

    const base = block.align[c] || 'left';
    if (base !== 'left') {
      out[c] = base;
      continue;
    }

    const headerText = String(block.header[c] ?? '').trim();
    const headerWords = headerText ? headerText.split(/\s+/).filter(Boolean).length : 0;
    if (headerWords > 0 && headerWords < 4) {
      out[c] = 'center';
      continue;
    }

    const cells = [headerText, ...block.rows.map((r) => (r?.[c] ?? ''))].map((s) => String(s ?? '').trim());
    let maxChars = 0;
    let maxWords = 0;
    let nonEmptyCount = 0;
    let idLikeCount = 0;
    let dateLikeCount = 0;
    for (const s of cells) {
      if (!s) continue;
      nonEmptyCount += 1;
      maxChars = Math.max(maxChars, s.length);
      maxWords = Math.max(maxWords, s.split(/\s+/).filter(Boolean).length);
      if (looksLikeConversationId(s)) idLikeCount += 1;
      if (looksLikeIsoishDate(s)) dateLikeCount += 1;
    }

    // Center compact columns (except the first), especially IDs/dates.
    const mostlyIdOrDate = nonEmptyCount > 0 && (idLikeCount + dateLikeCount) / nonEmptyCount >= 0.75;
    if (mostlyIdOrDate) {
      out[c] = 'center';
      continue;
    }

    out[c] = (maxWords <= 3 && maxChars <= 26) ? 'center' : 'left';
  }

  return out;
}

export function TableModal({ modal }: { modal: ModalState }) {
  const { isDarkMode, closeAll } = useModal();
  const { censorNode, censorText } = useStreamingMode();
  const title = (modal.title || 'Table') as string;
  const block = modal.props?.block as MarkdownBlockTable | undefined;
  const userTimeZone = modal.props?.userTimeZone as string | undefined;

  if (!block) {
    return (
      <StackModalShell
        modal={modal}
        label="Table"
        title={title}
        maxWidthClass="max-w-7xl"
      >
        <div className={`p-5 ${isDarkMode ? 'text-white' : 'text-gray-900'}`}>
          Missing table data.
        </div>
      </StackModalShell>
    );
  }
  const [exportFormat, setExportFormat] = useState<ExportFormat>('json');
  const [copiedAt, setCopiedAt] = useState<number | null>(null);
  const [isCompact, setIsCompact] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const tableRef = useRef<HTMLTableElement | null>(null);

  const effectiveAlign = useMemo(() => computeEffectiveAlign(block), [block]);

  // Auto-"compact" mode when the table doesn't fit even at max width.
  // This only affects TableModal (scoped via `.table-modal--compact` CSS).
  useEffect(() => {
    const scroller = scrollRef.current;
    const table = tableRef.current;
    if (!scroller || !table) return;

    const measure = () => {
      const overflowPx = table.scrollWidth - scroller.clientWidth;
      setIsCompact(Number.isFinite(overflowPx) && overflowPx > 8);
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
  }, [block.header.length, block.rows.length]);

  const exportText = useMemo(() => {
    if (exportFormat === 'csv') {
      return toCsv([block.header, ...block.rows]);
    }

    const keys = makeUniqueHeaderKeys(block.header);
    const objs = block.rows.map((r) => {
      const o: Record<string, string> = {};
      for (let i = 0; i < keys.length; i++) o[keys[i]] = String(r?.[i] ?? '');
      return o;
    });
    return JSON.stringify(objs, null, 2);
  }, [block.header, block.rows, exportFormat]);

  const downloadName = useMemo(() => {
    const base = (title || 'table')
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 60) || 'table';
    return `${base}.${exportFormat}`;
  }, [title, exportFormat]);

  const headerRight = (
    <>
      {/* Single "pill" control: JSON | CSV | copy | download (uniform height) */}
      <div
        className={[
          // Outer pill: rounded, padded, same height as other header buttons (h-10)
          // Add a bit more breathing room so the selected background doesn't hug the edge.
          'inline-flex items-center h-[34px] rounded-full border p-[3px] gap-[3px]',
          isDarkMode ? 'border-slate-700 bg-slate-900/40' : 'border-gray-200 bg-white',
        ].join(' ')}
      >
        <button
          type="button"
          onClick={() => setExportFormat('json')}
          className={[
            'h-[28px] px-3 rounded-full text-xs font-semibold transition-colors',
            exportFormat === 'json'
              ? (isDarkMode
                ? 'bg-slate-700 text-white'
                : 'bg-gray-100 text-gray-900')
              : (isDarkMode ? 'text-slate-200 hover:bg-slate-800/70' : 'text-gray-700 hover:bg-gray-50'),
          ].join(' ')}
          aria-pressed={exportFormat === 'json'}
        >
          JSON
        </button>
        <button
          type="button"
          onClick={() => setExportFormat('csv')}
          className={[
            'h-[28px] px-3 rounded-full text-xs font-semibold transition-colors',
            exportFormat === 'csv'
              ? (isDarkMode
                ? 'bg-slate-700 text-white'
                : 'bg-gray-100 text-gray-900')
              : (isDarkMode ? 'text-slate-200 hover:bg-slate-800/70' : 'text-gray-700 hover:bg-gray-50'),
          ].join(' ')}
          aria-pressed={exportFormat === 'csv'}
        >
          CSV
        </button>

        <div className="relative">
          <button
            type="button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(exportText);
                setCopiedAt(Date.now());
                setTimeout(() => setCopiedAt(null), 900);
              } catch {
                const el = document.createElement('textarea');
                el.value = exportText;
                el.style.position = 'fixed';
                el.style.left = '-9999px';
                document.body.appendChild(el);
                el.select();
                document.execCommand('copy');
                document.body.removeChild(el);
                setCopiedAt(Date.now());
                setTimeout(() => setCopiedAt(null), 900);
              }
            }}
            title={`Copy ${exportFormat.toUpperCase()}`}
            aria-label={`Copy ${exportFormat.toUpperCase()}`}
            className={[
              'h-[28px] w-[28px] rounded-full flex items-center justify-center transition-colors',
              isDarkMode ? 'text-slate-200 hover:bg-slate-800/70' : 'text-gray-700 hover:bg-gray-50',
            ].join(' ')}
          >
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
            </svg>
          </button>
          <div
            className={[
              'pointer-events-none absolute left-1/2 top-full mt-1 -translate-x-1/2',
              'text-[10px] font-semibold',
              isDarkMode ? 'text-white/70' : 'text-gray-700',
              copiedAt ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-0.5',
              'transition-all duration-150',
            ].join(' ')}
            aria-hidden="true"
          >
            Copied
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            const mime = exportFormat === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8';
            const blob = new Blob([exportText], { type: mime });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = downloadName;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
          }}
          title={`Download ${exportFormat.toUpperCase()}`}
          aria-label={`Download ${exportFormat.toUpperCase()}`}
          className={[
            'h-[28px] w-[28px] rounded-full flex items-center justify-center transition-colors',
            isDarkMode ? 'text-slate-200 hover:bg-slate-800/70' : 'text-gray-700 hover:bg-gray-50',
          ].join(' ')}
        >
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
            <polyline points="7 10 12 15 17 10"></polyline>
            <line x1="12" y1="15" x2="12" y2="3"></line>
          </svg>
        </button>
      </div>
    </>
  );

  return (
    <StackModalShell
      modal={modal}
      label="Table"
      title={censorText(title)}
      subtitle={`${block.rows.length} rows • ${block.header.length} columns`}
      headerRight={headerRight}
      maxWidthClass="max-w-7xl"
    >
      <div className={`p-5 overflow-auto h-full modal-scroll ${isDarkMode ? 'text-white' : 'text-gray-900'}`}>
        <div className={`md-table-wrap modal-markdown table-modal ${isCompact ? 'table-modal--compact' : ''}`}>
          <div className="md-table-scroll" ref={scrollRef}>
            <table className="md-table" data-cols={block.header.length} ref={tableRef}>
              <thead>
                <tr>
                  {block.header.map((h, i) => (
                    <th key={`h_${i}`} style={{ textAlign: effectiveAlign[i] }}>
                      {renderTextWithSmartTags(h, {
                        userTimeZone,
                        postprocess: censorNode,
                      })}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, rIdx) => (
                  <tr key={`r_${rIdx}`}>
                    {row.map((cell, cIdx) => (
                      <td key={`c_${rIdx}_${cIdx}`} style={{ textAlign: effectiveAlign[cIdx] }}>
                        {renderTextWithSmartTags(cell, {
                          userTimeZone,
                          postprocess: censorNode,
                        })}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </StackModalShell>
  );
}


