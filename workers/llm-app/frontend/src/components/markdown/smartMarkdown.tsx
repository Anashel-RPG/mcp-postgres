/**
 * Smart Markdown - Context-aware markdown rendering with smart tags
 *
 * This module provides:
 * 1. Smart tag detection (timestamps, conversation IDs, agent IDs)
 * 2. Context-aware rendering using ChatRenderContext
 * 3. Pill components that adapt their styling based on location
 *
 * The key innovation is that pills now query their render context
 * to determine how to display, rather than relying on CSS selector hacks.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
// import { usePillStyling } from '../../context/ChatRenderContext';
import { useStreamingMode } from '../../context/StreamingModeContext';
import { getColumnDefinition } from '../../config/columnGlossary';
import { getLanguage, t } from '../../i18n';

// Regex patterns for smart tag detection
const UTC_TIMESTAMP_RE = /\b(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2})\s*UTC\b/g;
const ISO_Z_TIMESTAMP_RE = /\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?)Z\b/g;
const CONV_ID_RE = /\b(conv_[a-z0-9]{10,})\b/gi;
const AGENT_ID_RE = /\b(agent_[a-z0-9]{10,})\b/gi;
const DATASET_TABLE_RE = /\[\[TABLE:([^\]]+)\]\]/g;
const DATASET_COLUMN_RE = /\[\[COLUMN:([^\]]+)\]\]/g;
const EXPLORE_TAG_RE = /\[\[(EXPLORE_PIVOT|EXPLORE_SCOPE)\]\]/gi;
// Structured glossary payload for rendering hoverable "term pills"
// Format: [[GLOSSARY:{"version":1,"terms":[{"term":"X","definition":"..."}]}]]
// NOTE: Avoid including the sequence "]]" inside any glossary string values.
// Allow optional whitespace so partial streaming tokens like "[[ GLOSSARY:" still parse once completed.
const GLOSSARY_TAG_RE = /\[\[\s*GLOSSARY\s*:([\s\S]*?)\]\]/gi;

type SmartTagDisplayMode = {
  conversation?: 'label' | 'id';
  agent?: 'label' | 'id';
};

type PostprocessFn = (node: React.ReactNode) => React.ReactNode;

export type GlossaryTerm = { term: string; definition: string };

type GlossaryPayload = {
  version?: number;
  terms?: Array<{
    term?: string;
    definition?: string;
  }>;
};

export function extractGlossaryTermsFromText(text: string): GlossaryTerm[] {
  if (!text) return [];
  try {
    GLOSSARY_TAG_RE.lastIndex = 0;
    const m = GLOSSARY_TAG_RE.exec(text);
    if (!m?.[1]) return [];
    const payload = JSON.parse(String(m[1])) as GlossaryPayload;
    const terms = (payload?.terms || [])
      .map((t) => ({
        term: String(t?.term || '').trim(),
        definition: String(t?.definition || '').trim(),
      }))
      .filter((t) => t.term.length >= 2 && t.definition.length > 0)
      .slice(0, 12);
    return terms;
  } catch {
    return [];
  } finally {
    GLOSSARY_TAG_RE.lastIndex = 0;
  }
}

/**
 * Hook to get user's timezone
 */
export function useUserTimeZone(): string | undefined {
  return useMemo(() => {
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      return tz || undefined;
    } catch {
      return undefined;
    }
  }, []);
}

/**
 * Parse UTC timestamp string to Date
 */
function parseUtcTimestampToDate(utcText: string): Date | null {
  const m = utcText.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})\s*UTC$/);
  if (!m) return null;
  const iso = `${m[1]}T${m[2]}Z`;
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? d : null;
}

/**
 * Parse ISO-Z timestamp to Date
 */
function parseIsoZToDate(isoText: string): Date | null {
  const m = isoText.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?)Z$/);
  if (!m) return null;
  const d = new Date(`${m[1]}Z`);
  return Number.isFinite(d.getTime()) ? d : null;
}

/**
 * Format timestamp parts for display
 */
function formatHumanTimestampParts(
  date: Date,
  timeZone: string
): { day: string; month: string; year: string; timeLine: string } {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZoneName: 'short',
  });

  const parts = dtf.formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value;

  const month = pick('month') || '';
  const day = pick('day') || '';
  const year = pick('year') || '';
  const hour = pick('hour') || '';
  const minute = pick('minute') || '';
  const dayPeriod = (pick('dayPeriod') || '').toUpperCase();
  const tzName = pick('timeZoneName') || timeZone;

  const timeLine = `${hour}:${minute} ${dayPeriod} ${tzName}`.replace(/\s+/g, ' ').trim();
  return { day, month, year, timeLine };
}

/**
 * Timestamp Tag - Context-aware timestamp pill
 *
 * Uses the render context to determine whether to show:
 * - Simple one-line format (default)
 * - Infographic format (large day number + details)
 */
function TimestampTag({
  rawUtcText,
  rawIsoZText,
  userTimeZone,
}: {
  rawUtcText?: string;
  rawIsoZText?: string;
  userTimeZone?: string;
}) {
  const utcDate = useMemo(() => {
    if (rawUtcText) return parseUtcTimestampToDate(rawUtcText);
    if (rawIsoZText) return parseIsoZToDate(rawIsoZText);
    return null;
  }, [rawUtcText, rawIsoZText]);

  const defaultMode: 'local' | 'utc' = userTimeZone && userTimeZone !== 'UTC' ? 'local' : 'utc';
  const [mode, setMode] = useState<'local' | 'utc'>(defaultMode);

  // Get styling recommendations from context
  // const { dateFormat } = usePillStyling();

  if (!utcDate) return <>{rawUtcText || rawIsoZText || ''}</>;

  const tz = mode === 'utc' ? 'UTC' : (userTimeZone || 'UTC');
  const { day, month, year, timeLine } = formatHumanTimestampParts(utcDate, tz);

  // Simple one-line format
  const simpleLine = `${month} ${day}, ${year} ${timeLine}`;

  // Build class names based on old system for backward compatibility
  // New system uses chat-pill classes
  const classNames = [
    'ts-tag',
    'chat-pill',
    'chat-pill--timestamp',
  ].join(' ');

  return (
    <time
      dateTime={utcDate.toISOString()}
      className={classNames}
      title={
        mode === 'utc'
          ? t('markdown.timestamp_local_title', undefined, getLanguage())
          : t('markdown.timestamp_utc_title', undefined, getLanguage())
      }
      role="button"
      tabIndex={0}
      onClick={() => setMode((m) => (m === 'utc' ? 'local' : 'utc'))}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          setMode((m) => (m === 'utc' ? 'local' : 'utc'));
        }
      }}
    >
      {/* Simple one-line version */}
      <span className="ts-simple chat-pill__ts-simple">{simpleLine}</span>

      {/* Infographic version (controlled by CSS based on context) */}
      <span className="ts-infographic chat-pill__ts-infographic" aria-hidden="true">
        <span className="ts-day chat-pill__ts-day">{day}</span>
        <span className="ts-detail chat-pill__ts-detail">
          <span className="ts-monthyear chat-pill__ts-monthyear">{month} {year}</span>
          <span className="ts-time chat-pill__ts-time">{timeLine}</span>
        </span>
      </span>
    </time>
  );
}

/**
 * Conversation ID Tag - Clickable pill for conversation IDs
 */
function ConversationIdTag({
  id,
  onClick,
  display = 'label',
  customLabel,
}: {
  id: string;
  onClick?: (id: string) => void;
  display?: 'label' | 'id';
  customLabel?: string;
}) {
  const { enabled: isStreamingMode } = useStreamingMode();
  const clickable = Boolean(onClick);
  const effectiveDisplay = isStreamingMode ? 'label' : display;
  const text =
    effectiveDisplay === 'id'
      ? id
      : (customLabel || t('markdown.see_conversation', undefined, getLanguage()));

  const classNames = [
    'id-tag',
    'conv-tag',
    'chat-pill',
    'chat-pill--id',
    'chat-pill--conversation',
  ].join(' ');

  return (
    <span
      className={classNames}
      role={clickable ? 'button' : undefined}
      tabIndex={clickable ? 0 : undefined}
      title={isStreamingMode ? undefined : id}
      onClick={clickable ? (() => onClick?.(id)) : undefined}
      onKeyDown={clickable ? ((e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick?.(id);
        }
      }) : undefined}
      data-conversation-id={id}
      data-display={effectiveDisplay === 'label' ? (customLabel || 'See convo >>') : undefined}
    >
      {text}
    </span>
  );
}

/**
 * Agent ID Tag - Clickable pill for agent IDs
 */
function AgentIdTag({
  id,
  onClick,
  display = 'label',
  customLabel,
}: {
  id: string;
  onClick?: (id: string) => void;
  display?: 'label' | 'id';
  customLabel?: string;
}) {
  const { enabled: isStreamingMode } = useStreamingMode();
  const clickable = Boolean(onClick);
  const effectiveDisplay = isStreamingMode ? 'label' : display;
  const text = effectiveDisplay === 'id' ? id : (customLabel || 'View agent details');

  const classNames = [
    'id-tag',
    'agent-tag',
    'chat-pill',
    'chat-pill--id',
    'chat-pill--agent',
  ].join(' ');

  return (
    <span
      className={classNames}
      role={clickable ? 'button' : undefined}
      tabIndex={clickable ? 0 : undefined}
      title={isStreamingMode ? undefined : id}
      onClick={clickable ? (() => onClick?.(id)) : undefined}
      onKeyDown={clickable ? ((e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick?.(id);
        }
      }) : undefined}
      data-agent-id={id}
      data-display={effectiveDisplay === 'label' ? (customLabel || 'View agent details') : undefined}
    >
      {text}
    </span>
  );
}

function DatasetRefTag({
  kind,
  value,
}: {
  kind: 'table' | 'column' | 'explore';
  value: string;
}) {
  const raw = String(value || '').trim();
  const label =
    kind === 'explore'
      ? (raw.toUpperCase() === 'EXPLORE_PIVOT' ? 'Explore pivot' : 'Explore scope')
      : raw;

  const classNames = [
    'chat-pill',
    'chat-pill--id',
    kind === 'table' ? 'chat-pill--dataset-table' : kind === 'column' ? 'chat-pill--dataset-column' : 'chat-pill--explore',
  ].join(' ');

  if (kind === 'column') {
    const lang = getLanguage();
    const def = getColumnDefinition(raw, lang);
    if (def) {
      return (
        <GlossaryHover definition={def}>
          <span
            className={classNames}
            data-dataset-kind={kind}
            data-dataset-value={raw}
            title={raw}
          >
            {label}
          </span>
        </GlossaryHover>
      );
    }
  }

  return (
    <span
      className={classNames}
      data-dataset-kind={kind}
      data-dataset-value={raw}
      title={kind === 'explore' ? undefined : raw}
    >
      {label}
    </span>
  );
}

function GlossaryHover({
  children,
  definition,
}: {
  children: React.ReactNode;
  definition: string;
}) {
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number; placement: 'above' | 'below' } | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const updatePos = () => {
    const el = anchorRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const margin = 14;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 0;
    const left = vw > 0 ? Math.min(Math.max(r.left + r.width / 2, margin), vw - margin) : (r.left + r.width / 2);
    const placement: 'above' | 'below' = r.top < 90 ? 'below' : 'above';
    setPos({
      left,
      top: placement === 'above' ? r.top : r.bottom,
      placement,
    });
  };

  useEffect(() => {
    if (!open) return;
    updatePos();
    const onScroll = () => updatePos();
    const onResize = () => updatePos();
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open]);

  return (
    <span
      ref={anchorRef}
      className="chat-glossary-hover"
      title={definition}
      onMouseEnter={() => {
        if (closeTimerRef.current != null) {
          window.clearTimeout(closeTimerRef.current);
          closeTimerRef.current = null;
        }
        setOpen(true);
      }}
      onMouseLeave={() => {
        // Small delay prevents flicker when the tooltip appears near/over the anchor.
        if (closeTimerRef.current != null) window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = window.setTimeout(() => {
          closeTimerRef.current = null;
          setOpen(false);
        }, 80);
      }}
      onFocus={() => {
        if (closeTimerRef.current != null) {
          window.clearTimeout(closeTimerRef.current);
          closeTimerRef.current = null;
        }
        setOpen(true);
      }}
      onBlur={() => setOpen(false)}
    >
      {children}
      {open && pos && createPortal(
        <span
          className="chat-glossary-tooltip"
          role="tooltip"
          style={{
            position: 'fixed',
            left: pos.left,
            top: pos.top,
            bottom: 'auto',
            zIndex: 2147483647,
            transform: pos.placement === 'above'
              ? 'translateX(-50%) translateY(-8px)'
              : 'translateX(-50%) translateY(8px)',
            // Prevent the tooltip from stealing hover and causing rapid enter/leave flicker.
            pointerEvents: 'none',
          }}
        >
          {definition}
        </span>,
        document.body
      )}
    </span>
  );
}

function GlossaryPill({ term, definition }: { term: string; definition: string }) {
  return (
    <GlossaryHover definition={definition}>
      <span
        className={[
          'chat-pill',
          'chat-pill--id',
          'chat-pill--glossary',
        ].join(' ')}
        data-glossary-term={term}
      >
        {term}
      </span>
    </GlossaryHover>
  );
}

function GlossaryInlineHit({ text, definition }: { text: string; definition: string }) {
  return (
    <GlossaryHover definition={definition}>
      <span className="chat-glossary-hit" data-glossary-hit={text}>
        {text}
      </span>
    </GlossaryHover>
  );
}

function GlossaryTag({ payloadText }: { payloadText: string }) {
  const terms = useMemo(() => {
    try {
      const payload = JSON.parse(payloadText) as GlossaryPayload;
      return (payload?.terms || [])
        .map((t) => ({
          term: String(t?.term || '').trim(),
          definition: String(t?.definition || '').trim(),
        }))
        .filter((t) => t.term.length >= 2 && t.definition.length > 0)
        .slice(0, 12);
    } catch {
      return [];
    }
  }, [payloadText]);

  if (terms.length === 0) return null;

  return (
    <span className="chat-glossary-pills glossary-pills inline-flex flex-wrap gap-2 items-center" data-dataset-kind="glossary">
      <span
        className="chat-glossary-label"
        aria-label={t('markdown.lexicon_label', undefined, getLanguage())}
      >
        {t('markdown.lexicon_label', undefined, getLanguage())}
      </span>
      {terms.map((t) => (
        <GlossaryPill key={t.term} term={t.term} definition={t.definition} />
      ))}
    </span>
  );
}

function renderTextWithGlossaryHits(text: string, glossaryTerms: GlossaryTerm[]): React.ReactNode {
  if (!text || glossaryTerms.length === 0) return text;

  const hay = text;
  const lowerHay = hay.toLowerCase();
  const out: React.ReactNode[] = [];
  let i = 0;

  const isWordChar = (ch: string | undefined): boolean => {
    if (!ch) return false;
    // Treat underscore as a word char for ids, but this primarily helps avoid mid-token matches.
    if (ch === '_') return true;
    // Unicode-aware letter/number check (modern browsers).
    return /[\p{L}\p{N}]/u.test(ch);
  };

  const isAllCapsAcronym = (term: string): boolean => {
    const t = term.trim();
    if (t.length < 2) return false;
    if (t.length > 6) return false; // avoid over-restricting longer terms
    if (t.includes(' ')) return false;
    // Must contain at least one letter, and all letters must be uppercase.
    return /^[A-Z0-9]+$/.test(t) && /[A-Z]/.test(t);
  };

  const hasTokenBoundaries = (at: number, len: number): boolean => {
    const left = at > 0 ? hay[at - 1] : undefined;
    const right = at + len < hay.length ? hay[at + len] : undefined;
    return !isWordChar(left) && !isWordChar(right);
  };

  // Precompute terms for matching (longest-first for tie-breaking once locations match)
  const terms = glossaryTerms
    .flatMap((t) => {
      const raw = String(t.term || '').trim();
      const definition = t.definition;
      const base = {
        term: raw,
        lc: raw.toLowerCase(),
        definition,
        len: raw.length,
        mode: isAllCapsAcronym(raw) ? ('caseSensitive' as const) : ('caseInsensitive' as const),
      };

      // Simple plural support: if the model defines "discharge" but writes "discharges",
      // we still want a match. Keep it conservative to avoid false positives.
      const isSimpleWord = /^[A-Za-z]+$/.test(raw) && !raw.includes(' ');
      const plural =
        base.mode === 'caseInsensitive' && isSimpleWord && raw.length >= 3 && !raw.endsWith('s')
          ? `${raw}s`
          : null;

      return plural
        ? [
          base,
          {
            term: plural,
            lc: plural.toLowerCase(),
            definition,
            len: plural.length,
            mode: base.mode,
          },
        ]
        : [base];
    })
    .filter((t) => t.len >= 2)
    .sort((a, b) => b.len - a.len);

  const findNext = (
    startIndex: number,
    t: (typeof terms)[number]
  ): { at: number; len: number; termText: string; definition: string } | null => {
    let from = Math.max(0, startIndex);
    while (from < hay.length) {
      const at =
        t.mode === 'caseSensitive'
          ? hay.indexOf(t.term, from)
          : lowerHay.indexOf(t.lc, from);
      if (at === -1) return null;
      if (hasTokenBoundaries(at, t.len)) {
        return {
          at,
          len: t.len,
          termText: hay.slice(at, at + t.len),
          definition: t.definition,
        };
      }
      // Skip forward one char and try again (prevents mid-token substring matches like "smALL").
      from = at + 1;
    }
    return null;
  };

  while (i < hay.length) {
    let best: { at: number; len: number; term: string; definition: string } | null = null;

    for (const t of terms) {
      const hit = findNext(i, t);
      if (!hit) continue;
      const cand = { at: hit.at, len: hit.len, term: hit.termText, definition: hit.definition };
      if (!best || cand.at < best.at || (cand.at === best.at && cand.len > best.len)) best = cand;
    }

    if (!best) {
      out.push(hay.slice(i));
      break;
    }

    if (best.at > i) out.push(hay.slice(i, best.at));
    out.push(<GlossaryInlineHit key={`gh_${best.at}_${best.len}`} text={best.term} definition={best.definition} />);
    i = best.at + best.len;
  }

  return out.length === 1 ? out[0] : out;
}

/**
 * Render inline markdown with smart tags
 * Handles **bold** and smart tag replacement
 */
export function renderInlineMarkdownWithSmartTags(
  text: string,
  opts: {
    userTimeZone?: string;
    onConversationClick?: (id: string) => void;
    onAgentClick?: (id: string) => void;
    display?: SmartTagDisplayMode;
    postprocess?: PostprocessFn;
    glossaryTerms?: GlossaryTerm[];
  }
): React.ReactNode {
  if (!text) return text;

  const postprocess = opts.postprocess;
  const smartOpts = { ...opts, postprocess: undefined } as const;

  // Minimal inline markdown: **bold** (used in tool/table outputs)
  const BOLD_RE = /\*\*([^*]+?)\*\*/g;
  if (!BOLD_RE.test(text)) {
    const base = renderTextWithSmartTags(text, smartOpts);
    return postprocess ? postprocess(base) : base;
  }
  BOLD_RE.lastIndex = 0;

  const out: React.ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = BOLD_RE.exec(text)) !== null) {
    const start = m.index;
    const end = BOLD_RE.lastIndex;
    if (start > last) out.push(renderTextWithSmartTags(text.slice(last, start), smartOpts));
    out.push(<strong key={`b_${start}_${end}`}>{renderTextWithSmartTags(m[1], smartOpts)}</strong>);
    last = end;
  }
  if (last < text.length) out.push(renderTextWithSmartTags(text.slice(last), smartOpts));
  const base = out;
  return postprocess ? postprocess(base) : base;
}

/**
 * Render text with smart tags (timestamps, IDs)
 */
export function renderTextWithSmartTags(
  text: string,
  opts: {
    userTimeZone?: string;
    onConversationClick?: (id: string) => void;
    onAgentClick?: (id: string) => void;
    display?: SmartTagDisplayMode;
    postprocess?: PostprocessFn;
    glossaryTerms?: GlossaryTerm[];
    disableGlossaryHighlights?: boolean;
  }
): React.ReactNode {
  if (!text) return text;

  // During streaming, the model may start emitting the glossary tag but not finish it yet.
  // Hide any incomplete tag sequence so users never see the raw "[[GLOSSARY:..." text.
  let showGlossaryBuilding = false;
  const glStart = text.search(/\[\[\s*GLOSSARY\s*:/i);
  if (glStart !== -1) {
    const glEnd = text.indexOf(']]', glStart);
    if (glEnd === -1) {
      showGlossaryBuilding = true;
      text = text.slice(0, glStart);
    }
  }

  const glossaryTerms = (opts.disableGlossaryHighlights ? [] : (opts.glossaryTerms || []));

  // Fast path: check if there's anything to do
  UTC_TIMESTAMP_RE.lastIndex = 0;
  const hasTs = UTC_TIMESTAMP_RE.test(text);
  ISO_Z_TIMESTAMP_RE.lastIndex = 0;
  const hasIsoZ = ISO_Z_TIMESTAMP_RE.test(text);
  CONV_ID_RE.lastIndex = 0;
  const hasConv = CONV_ID_RE.test(text);
  AGENT_ID_RE.lastIndex = 0;
  const hasAgent = AGENT_ID_RE.test(text);
  DATASET_TABLE_RE.lastIndex = 0;
  const hasTableRef = DATASET_TABLE_RE.test(text);
  DATASET_COLUMN_RE.lastIndex = 0;
  const hasColumnRef = DATASET_COLUMN_RE.test(text);
  EXPLORE_TAG_RE.lastIndex = 0;
  const hasExplore = EXPLORE_TAG_RE.test(text);
  GLOSSARY_TAG_RE.lastIndex = 0;
  const hasGlossary = GLOSSARY_TAG_RE.test(text);

  // Reset lastIndex after test()
  UTC_TIMESTAMP_RE.lastIndex = 0;
  ISO_Z_TIMESTAMP_RE.lastIndex = 0;
  CONV_ID_RE.lastIndex = 0;
  AGENT_ID_RE.lastIndex = 0;
  DATASET_TABLE_RE.lastIndex = 0;
  DATASET_COLUMN_RE.lastIndex = 0;
  EXPLORE_TAG_RE.lastIndex = 0;
  GLOSSARY_TAG_RE.lastIndex = 0;

  if (!hasTs && !hasIsoZ && !hasConv && !hasAgent && !hasTableRef && !hasColumnRef && !hasExplore && !hasGlossary) {
    const base: React.ReactNode = glossaryTerms.length > 0 ? renderTextWithGlossaryHits(text, glossaryTerms) : text;
    const withIndicator: React.ReactNode = showGlossaryBuilding
      ? (
        <>
          {base}
          {' '}
          <span className="chat-glossary-building" aria-live="polite">
            Building lexicon<span className="chat-glossary-building__dots" aria-hidden="true">...</span>
          </span>
        </>
      )
      : base;
    return opts.postprocess ? opts.postprocess(withIndicator) : withIndicator;
  }

  // Single left-to-right scan
  const out: React.ReactNode[] = [];
  let i = 0;

  while (i < text.length) {
    UTC_TIMESTAMP_RE.lastIndex = i;
    ISO_Z_TIMESTAMP_RE.lastIndex = i;
    CONV_ID_RE.lastIndex = i;
    AGENT_ID_RE.lastIndex = i;
    DATASET_TABLE_RE.lastIndex = i;
    DATASET_COLUMN_RE.lastIndex = i;
    EXPLORE_TAG_RE.lastIndex = i;
    GLOSSARY_TAG_RE.lastIndex = i;

    const ts = UTC_TIMESTAMP_RE.exec(text);
    const iso = ISO_Z_TIMESTAMP_RE.exec(text);
    const conv = CONV_ID_RE.exec(text);
    const agent = AGENT_ID_RE.exec(text);
    const tableRef = DATASET_TABLE_RE.exec(text);
    const colRef = DATASET_COLUMN_RE.exec(text);
    const explore = EXPLORE_TAG_RE.exec(text);
    const glossary = GLOSSARY_TAG_RE.exec(text);

    const next = (() => {
      const candidates: Array<{ kind: 'ts' | 'iso' | 'conv' | 'agent' | 'table' | 'column' | 'explore' | 'glossary'; m: RegExpExecArray }> = [];
      if (ts) candidates.push({ kind: 'ts', m: ts });
      if (iso) candidates.push({ kind: 'iso', m: iso });
      if (conv) candidates.push({ kind: 'conv', m: conv });
      if (agent) candidates.push({ kind: 'agent', m: agent });
      if (tableRef) candidates.push({ kind: 'table', m: tableRef });
      if (colRef) candidates.push({ kind: 'column', m: colRef });
      if (explore) candidates.push({ kind: 'explore', m: explore });
      if (glossary) candidates.push({ kind: 'glossary', m: glossary });
      if (candidates.length === 0) return null;
      candidates.sort((a, b) => a.m.index - b.m.index);
      return candidates[0];
    })();

    if (!next) {
      const tail = text.slice(i);
      out.push(glossaryTerms.length > 0 ? renderTextWithGlossaryHits(tail, glossaryTerms) : tail);
      break;
    }

    let start = next.m.index;
    let end =
      next.kind === 'ts'
        ? UTC_TIMESTAMP_RE.lastIndex
        : next.kind === 'iso'
          ? ISO_Z_TIMESTAMP_RE.lastIndex
          : next.kind === 'conv'
            ? CONV_ID_RE.lastIndex
            : next.kind === 'agent'
              ? AGENT_ID_RE.lastIndex
              : next.kind === 'table'
                ? DATASET_TABLE_RE.lastIndex
                : next.kind === 'column'
                  ? DATASET_COLUMN_RE.lastIndex
                  : next.kind === 'glossary'
                    ? GLOSSARY_TAG_RE.lastIndex
                    : EXPLORE_TAG_RE.lastIndex;

    // Handle wrapper chars: (), ``, "", ''
    let insertSpaceBeforeTag = false;
    let customLabel: string | undefined;

    if ((next.kind === 'conv' || next.kind === 'agent') && start >= 0 && end <= text.length) {
      let l = start - 1;
      while (l >= 0 && /\s/.test(text[l])) l--;
      const leftChar = l >= 0 ? text[l] : '';

      let r = end;
      while (r < text.length && /\s/.test(text[r])) r++;
      const rightChar = r < text.length ? text[r] : '';

      const isParen = leftChar === '(' && rightChar === ')';
      const isPair =
        isParen ||
        (leftChar === '`' && rightChar === '`') ||
        (leftChar === '"' && rightChar === '"') ||
        (leftChar === '\'' && rightChar === '\'');

      if (isPair) {
        // Check for Markdown link syntax: [Label](id)
        if (isParen) {
          let p = l - 1;
          while (p >= 0 && /\s/.test(text[p])) p--;
          if (p >= 0 && text[p] === ']') {
            let bracketCount = 1;
            let q = p - 1;
            while (q >= 0) {
              if (text[q] === ']') bracketCount++;
              else if (text[q] === '[') bracketCount--;
              if (bracketCount === 0) break;
              q--;
            }

            if (bracketCount === 0) {
              customLabel = text.slice(q + 1, p);
              start = q;
              end = r + 1;
              if (q > 0 && !/\s/.test(text[q - 1])) insertSpaceBeforeTag = true;
            }
          }
        }

        if (!customLabel) {
          if (l > 0 && !/\s/.test(text[l - 1])) insertSpaceBeforeTag = true;
          start = l;
          end = r + 1;
        }
      }
    }

    if (start > i) {
      const prefix = text.slice(i, start);
      out.push(glossaryTerms.length > 0 ? renderTextWithGlossaryHits(prefix, glossaryTerms) : prefix);
      if (insertSpaceBeforeTag && !prefix.endsWith(' ') && !prefix.endsWith('\n')) out.push(' ');
    } else if (insertSpaceBeforeTag) {
      out.push(' ');
    }

    // Handle colon after smart tag
    let addNbspAfterTag = false;
    if ((next.kind === 'conv' || next.kind === 'agent') && end < text.length && text[end] === ':') {
      addNbspAfterTag = true;
      end += 1;
      if (end < text.length && text[end] === ' ') end += 1;
    }

    // Render the smart tag
    if (next.kind === 'ts') {
      const matched = `${next.m[1]} UTC`;
      out.push(
        <TimestampTag
          key={`ts_${start}_${end}`}
          rawUtcText={matched}
          userTimeZone={opts.userTimeZone}
        />
      );
    } else if (next.kind === 'iso') {
      const matchedIso = `${next.m[1]}Z`;
      out.push(
        <TimestampTag
          key={`iso_${start}_${end}`}
          rawIsoZText={matchedIso}
          userTimeZone={opts.userTimeZone}
        />
      );
    } else if (next.kind === 'conv') {
      const id = String(next.m[1]);
      out.push(
        <ConversationIdTag
          key={`conv_${start}_${end}`}
          id={id}
          onClick={opts.onConversationClick}
          display={opts.display?.conversation}
          customLabel={customLabel}
        />
      );
    } else if (next.kind === 'agent') {
      const id = String(next.m[1]);
      out.push(
        <AgentIdTag
          key={`agent_${start}_${end}`}
          id={id}
          onClick={opts.onAgentClick}
          display={opts.display?.agent}
          customLabel={customLabel}
        />
      );
    } else if (next.kind === 'table') {
      out.push(<DatasetRefTag key={`tbl_${start}_${end}`} kind="table" value={String(next.m[1])} />);
    } else if (next.kind === 'column') {
      out.push(<DatasetRefTag key={`col_${start}_${end}`} kind="column" value={String(next.m[1])} />);
    } else if (next.kind === 'glossary') {
      out.push(<GlossaryTag key={`gls_${start}_${end}`} payloadText={String(next.m[1] || '')} />);
    } else {
      out.push(<DatasetRefTag key={`exp_${start}_${end}`} kind="explore" value={String(next.m[1])} />);
    }

    if (addNbspAfterTag) out.push('\u00A0\u00A0');
    i = end;
  }

  const base: React.ReactNode = out;
  const withIndicator: React.ReactNode = showGlossaryBuilding
    ? (
      <>
        {base}
        {' '}
        <span className="chat-glossary-building" aria-live="polite">
          Building lexicon<span className="chat-glossary-building__dots" aria-hidden="true">...</span>
        </span>
      </>
    )
    : base;
  return opts.postprocess ? opts.postprocess(withIndicator) : withIndicator;
}

/**
 * Map children recursively with smart tags
 */
function mapChildrenWithSmartTags(
  children: any,
  opts: { userTimeZone?: string; onConversationClick?: (id: string) => void; onAgentClick?: (id: string) => void; postprocess?: PostprocessFn }
): any {
  if (children == null) return children;
  if (typeof children === 'string') return renderTextWithSmartTags(children, opts);

  if (Array.isArray(children)) {
    const stripTrailingLeftParen = (s: string): string | null => {
      let k = s.length - 1;
      while (k >= 0 && /\s/.test(s[k])) k--;
      if (k >= 0 && s[k] === '(') return s.slice(0, k) + s.slice(k + 1);
      return null;
    };

    const stripLeadingRightParen = (s: string): string | null => {
      let k = 0;
      while (k < s.length && /\s/.test(s[k])) k++;
      if (k < s.length && s[k] === ')') return s.slice(0, k) + s.slice(k + 1);
      return null;
    };

    const extractElementText = (el: any): string | null => {
      if (!React.isValidElement(el)) return null;
      const ch = (el as any).props?.children;
      if (typeof ch === 'string') return ch;
      if (Array.isArray(ch) && typeof ch[0] === 'string') return ch[0];
      return null;
    };

    const isIdOnlyInlineCodeNode = (el: any): boolean => {
      if (!React.isValidElement(el)) return false;
      const node = (el as any).props?.node;
      if (node && node.inline === false) return false;
      const t = (extractElementText(el) || '').trim();
      if (!t) return false;
      return /^agent_[a-z0-9]{10,}$/i.test(t) || /^conv_[a-z0-9]{10,}$/i.test(t);
    };

    const out: any[] = [];
    for (let idx = 0; idx < children.length; idx++) {
      const cur = children[idx];
      const mid = children[idx + 1];
      const next = children[idx + 2];

      if (typeof cur === 'string' && isIdOnlyInlineCodeNode(mid) && typeof next === 'string') {
        const leftStripped = stripTrailingLeftParen(cur);
        const rightStripped = stripLeadingRightParen(next);
        if (leftStripped != null && rightStripped != null) {
          if (leftStripped) out.push(mapChildrenWithSmartTags(leftStripped, opts));
          out.push(mapChildrenWithSmartTags(mid, opts));
          if (rightStripped) out.push(mapChildrenWithSmartTags(rightStripped, opts));
          idx += 2;
          continue;
        }
      }

      out.push(mapChildrenWithSmartTags(cur, opts));
    }

    return out.map((c, idx) => <React.Fragment key={idx}>{c}</React.Fragment>);
  }

  if (React.isValidElement(children)) {
    const next = mapChildrenWithSmartTags((children as any).props?.children, opts);
    return React.cloneElement(children as any, (children as any).props, next);
  }

  return children;
}

/**
 * Build markdown component overrides with smart tag support
 */
export function buildMarkdownComponents(opts: {
  userTimeZone?: string;
  onConversationClick?: (id: string) => void;
  onAgentClick?: (id: string) => void;
  postprocess?: PostprocessFn;
  glossaryTerms?: GlossaryTerm[];
}) {
  const wrap = (Tag: any, className?: string) => {
    return (props: any) => (
      <Tag {...props} className={className ? `${className} ${props.className || ''}`.trim() : props.className}>
        {mapChildrenWithSmartTags(props.children, opts)}
      </Tag>
    );
  };

  const heading = (level: 1 | 2 | 3 | 4) => {
    const Tag = `h${level}` as const;
    return (props: any) => (
      <Tag {...props} className={`md-heading md-h${level} ${(props.className || '')}`.trim()}>
        <span className="md-heading-ornament" aria-hidden="true" />
        <span className="md-heading-text">{mapChildrenWithSmartTags(props.children, opts)}</span>
      </Tag>
    );
  };

  return {
    p: wrap('p'),
    li: wrap('li'),
    strong: wrap('strong'),
    em: wrap('em'),
    blockquote: wrap('blockquote'),
    a: wrap('a'),
    h1: heading(1),
    h2: heading(2),
    h3: heading(3),
    h4: heading(4),
    code: (props: any) => {
      const { className, children, ...rest } = props;
      const text =
        typeof children === 'string'
          ? children
          : (Array.isArray(children) && typeof children[0] === 'string' ? children[0] : null);

      const t = typeof text === 'string' ? text.trim() : '';
      const isIdOnly = Boolean(t) && (/^agent_[a-z0-9]{10,}$/i.test(t) || /^conv_[a-z0-9]{10,}$/i.test(t));

      if (isIdOnly) {
        return <>{renderTextWithSmartTags(t, opts)}</>;
      }

      // Avoid glossary highlighting inside code blocks/inline code to prevent noisy UX,
      // but DO allow it when the inline code is exactly a known term (common for column names).
      const isExactKnownTerm =
        typeof text === 'string'
          && Boolean(t)
          && Array.isArray(opts.glossaryTerms)
          && opts.glossaryTerms.some((gt) => String(gt.term || '').trim().toLowerCase() === t.toLowerCase());

      const rendered = text != null
        ? renderTextWithSmartTags(text, { ...opts, disableGlossaryHighlights: !isExactKnownTerm })
        : mapChildrenWithSmartTags(children, opts);
      return (
        <code {...rest} className={className}>
          {rendered}
        </code>
      );
    },
    pre: wrap('pre'),
    hr: wrap('hr', 'md-hr'),
  } as const;
}
