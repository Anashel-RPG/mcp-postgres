import React from 'react';
import type { ReactNode } from 'react';

export interface CensorRulesConfig {
  version?: number;
  minHoldChars?: number;
  rules?: string[];
}

export type CensorRuleType = 'exact' | 'prefix' | 'suffix' | 'contains';

export interface CompiledCensorRule {
  type: CensorRuleType;
  raw: string;
  /** Lowercased needle (case-insensitive match). */
  needle: string;
}

export interface CompiledCensorConfig {
  version: number;
  minHoldChars: number;
  rules: CompiledCensorRule[];

  /** Exact-term needles (no wildcards) used for streaming-safe suffix hold. */
  exactNeedles: string[];
  maxExactNeedleLen: number;
  exactPrefixSet: Set<string>;
}

const DEFAULT_MIN_HOLD_CHARS = 3;

function safeInt(n: unknown, fallback: number): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) return fallback;
  return Math.trunc(n);
}

function normalizeRuleText(s: string): string {
  return s.trim();
}

function parseRule(rawRule: string): CompiledCensorRule | null {
  const raw = normalizeRuleText(rawRule);
  if (!raw) return null;

  const startsStar = raw.startsWith('*');
  const endsStar = raw.endsWith('*');

  // Only support leading/trailing wildcard to keep this simple.
  const inner = raw.slice(startsStar ? 1 : 0, endsStar ? -1 : raw.length);
  if (inner.includes('*')) {
    // Treat mid-wildcard as a literal to avoid surprising behavior.
    const literalNeedle = raw.toLowerCase();
    return literalNeedle ? { type: 'exact', raw, needle: literalNeedle } : null;
  }

  const needle = inner.toLowerCase();
  if (!needle) return null;

  if (startsStar && endsStar) return { type: 'contains', raw, needle };
  if (endsStar) return { type: 'prefix', raw, needle };
  if (startsStar) return { type: 'suffix', raw, needle };
  return { type: 'exact', raw, needle };
}

export function compileCensorConfig(raw: unknown): CompiledCensorConfig {
  const cfg = (raw && typeof raw === 'object') ? (raw as CensorRulesConfig) : {};
  const version = safeInt(cfg.version, 1);
  const minHoldChars = Math.max(2, safeInt(cfg.minHoldChars, DEFAULT_MIN_HOLD_CHARS));

  const list = Array.isArray(cfg.rules) ? cfg.rules : [];
  const rules: CompiledCensorRule[] = [];
  const seen = new Set<string>();
  for (const r of list) {
    if (typeof r !== 'string') continue;
    const parsed = parseRule(r);
    if (!parsed) continue;
    const key = `${parsed.type}:${parsed.needle}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rules.push(parsed);
  }

  const exactNeedles = rules.filter((r) => r.type === 'exact').map((r) => r.needle);
  let maxExactNeedleLen = 0;
  const exactPrefixSet = new Set<string>();
  for (const needle of exactNeedles) {
    if (needle.length > maxExactNeedleLen) maxExactNeedleLen = needle.length;
    for (let len = minHoldChars; len < needle.length; len++) {
      exactPrefixSet.add(needle.slice(0, len));
    }
  }

  return {
    version,
    minHoldChars,
    rules,
    exactNeedles,
    maxExactNeedleLen,
    exactPrefixSet,
  };
}

function isTokenChar(ch: string): boolean {
  // IDs, emails, and most simple secrets tend to be in this bucket.
  return /[A-Za-z0-9@._%+\-_]/.test(ch);
}

function isWordChar(ch: string): boolean {
  return /[A-Za-z0-9_]/.test(ch);
}

type Match = { start: number; end: number; rule: CompiledCensorRule };

function findExactMatch(lower: string, needle: string, from: number): { start: number; end: number } | null {
  const idx = lower.indexOf(needle, from);
  if (idx < 0) return null;
  return { start: idx, end: idx + needle.length };
}

function findPrefixMatch(text: string, lower: string, needle: string, from: number): { start: number; end: number } | null {
  let idx = lower.indexOf(needle, from);
  while (idx >= 0) {
    if (idx === 0 || !isTokenChar(text[idx - 1] || '')) {
      let end = idx + needle.length;
      while (end < text.length && isTokenChar(text[end] || '')) end++;
      return { start: idx, end };
    }
    idx = lower.indexOf(needle, idx + 1);
  }
  return null;
}

function findSuffixMatch(text: string, lower: string, needle: string, from: number): { start: number; end: number } | null {
  let idx = lower.indexOf(needle, from);
  while (idx >= 0) {
    const end = idx + needle.length;
    if (end === text.length || !isTokenChar(text[end] || '')) {
      let start = idx;
      while (start > 0 && isTokenChar(text[start - 1] || '')) start--;
      return { start, end };
    }
    idx = lower.indexOf(needle, idx + 1);
  }
  return null;
}

function findContainsMatch(text: string, lower: string, needle: string, from: number): { start: number; end: number } | null {
  const idx = lower.indexOf(needle, from);
  if (idx < 0) return null;
  let start = idx;
  while (start > 0 && isTokenChar(text[start - 1] || '')) start--;
  let end = idx + needle.length;
  while (end < text.length && isTokenChar(text[end] || '')) end++;
  return { start, end };
}

function findNextMatch(text: string, lower: string, from: number, rules: CompiledCensorRule[]): Match | null {
  let best: Match | null = null;

  for (const rule of rules) {
    const needle = rule.needle;
    if (!needle) continue;

    const m =
      rule.type === 'exact'
        ? findExactMatch(lower, needle, from)
        : rule.type === 'prefix'
          ? findPrefixMatch(text, lower, needle, from)
          : rule.type === 'suffix'
            ? findSuffixMatch(text, lower, needle, from)
            : findContainsMatch(text, lower, needle, from);

    if (!m) continue;

    if (!best) {
      best = { ...m, rule };
      continue;
    }

    if (m.start < best.start) {
      best = { ...m, rule };
      continue;
    }

    // If they start at the same place, pick the longer match.
    if (m.start === best.start && m.end > best.end) {
      best = { ...m, rule };
    }
  }

  return best;
}

export function censorTextToReactNode(text: string, cfg: CompiledCensorConfig): ReactNode {
  if (!text) return text;
  if (!cfg.rules.length) return text;

  const lower = text.toLowerCase();
  const out: ReactNode[] = [];

  let i = 0;
  while (i < text.length) {
    const next = findNextMatch(text, lower, i, cfg.rules);
    if (!next) {
      out.push(text.slice(i));
      break;
    }

    if (next.start > i) out.push(text.slice(i, next.start));

    // Prefix rules ("prefix_*") should keep the prefix visible and censor only the suffix.
    // Example: "node_*" => "node_" + █████ (for the rest of the token).
    if (next.rule.type === 'prefix') {
      const prefixEnd = Math.min(next.end, next.start + next.rule.needle.length);
      const prefixText = text.slice(next.start, prefixEnd);
      const suffixText = text.slice(prefixEnd, next.end);

      if (prefixText) out.push(prefixText);
      if (suffixText) {
        out.push(
          React.createElement(
            'span',
            {
              key: `c_${prefixEnd}_${next.end}_${next.rule.type}_${next.rule.needle}`,
              className: 'stream-censored',
              'data-stream-censored': 'true',
              'aria-hidden': true,
            },
            suffixText
          )
        );
      }
    } else {
      const maskedText = text.slice(next.start, next.end);
      out.push(
        React.createElement(
          'span',
          {
            key: `c_${next.start}_${next.end}_${next.rule.type}_${next.rule.needle}`,
            className: 'stream-censored',
            'data-stream-censored': 'true',
            'aria-hidden': true,
          },
          maskedText
        )
      );
    }

    i = next.end;
  }

  return out.length === 1 ? out[0] : out;
}

export function censorTextToPlainString(text: string, cfg: CompiledCensorConfig): string {
  if (!text) return text;
  if (!cfg.rules.length) return text;

  const MASK = '█';
  const lower = text.toLowerCase();
  let out = '';

  let i = 0;
  while (i < text.length) {
    const next = findNextMatch(text, lower, i, cfg.rules);
    if (!next) {
      out += text.slice(i);
      break;
    }

    if (next.start > i) out += text.slice(i, next.start);

    if (next.rule.type === 'prefix') {
      const prefixEnd = Math.min(next.end, next.start + next.rule.needle.length);
      const prefixText = text.slice(next.start, prefixEnd);
      const suffixLen = Math.max(0, next.end - prefixEnd);
      out += prefixText;
      if (suffixLen > 0) out += MASK.repeat(suffixLen);
    } else {
      const len = Math.max(0, next.end - next.start);
      if (len > 0) out += MASK.repeat(len);
    }

    i = next.end;
  }

  return out;
}

export function applyCensorToReactNode(node: ReactNode, cfg: CompiledCensorConfig): ReactNode {
  if (!cfg.rules.length) return node;
  if (node == null) return node;

  const walk = (n: ReactNode): ReactNode => {
    if (n == null) return n;
    if (typeof n === 'string') return censorTextToReactNode(n, cfg);
    if (typeof n === 'number') return censorTextToReactNode(String(n), cfg);
    if (Array.isArray(n)) return n.map(walk);

    if (React.isValidElement(n)) {
      const props: any = (n as any).props || {};
      if (props['data-stream-censored'] || props['data-censor-exempt']) return n;
      if (!('children' in props)) return n;
      const ch = props.children;
      if (ch == null) return n;
      const nextChildren = walk(ch);
      if (nextChildren === ch) return n;
      return React.cloneElement(n as any, props, nextChildren);
    }

    return n;
  };

  return walk(node);
}

/**
 * Streaming-safe holdback: prevents a sensitive exact-term from "flashing" in partial form
 * at the end of a streaming answer (e.g. `Telu` before `Telus`).
 *
 * Only applies to EXACT terms (no wildcards), and only for suffixes that:
 * - match a known exact-term prefix (length >= minHoldChars)
 * - start at a "word boundary" (to avoid holding common suffixes like `tel` in `hotel`)
 */
export function computeStreamingHoldSuffixLength(text: string, cfg: CompiledCensorConfig): number {
  if (!text) return 0;
  if (!cfg.exactNeedles.length) return 0;
  if (cfg.maxExactNeedleLen <= cfg.minHoldChars) return 0;

  const lower = text.toLowerCase();
  const maxCheck = Math.min(lower.length, cfg.maxExactNeedleLen - 1);
  for (let len = maxCheck; len >= cfg.minHoldChars; len--) {
    const start = lower.length - len;
    const suffix = lower.slice(start);
    if (!cfg.exactPrefixSet.has(suffix)) continue;

    // Word-boundary guard.
    if (start > 0) {
      const prev = text[start - 1] || '';
      if (isWordChar(prev)) continue;
    }

    return len;
  }

  return 0;
}

export function applyStreamingHold(text: string, cfg: CompiledCensorConfig): { visibleText: string; withheldText: string } {
  const hold = computeStreamingHoldSuffixLength(text, cfg);
  if (hold <= 0) return { visibleText: text, withheldText: '' };
  return { visibleText: text.slice(0, Math.max(0, text.length - hold)), withheldText: text.slice(text.length - hold) };
}


