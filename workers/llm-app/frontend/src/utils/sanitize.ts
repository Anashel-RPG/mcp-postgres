/**
 * Content Sanitization Utilities
 *
 * SECURITY: All user-provided content and LLM responses must be sanitized
 * before rendering to prevent XSS attacks.
 */

const ALLOWED_TAGS = new Set([
  'p', 'br', 'strong', 'em', 'b', 'i', 'u',
  'code', 'pre', 'blockquote',
  'ul', 'ol', 'li',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'a', 'span', 'div',
  'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'hr',
]);

const ALLOWED_ATTR = new Set([
  'href', 'target', 'rel', 'class', 'id',
  'data-conversation-id', 'data-agent-id', 'data-display',
  'title', 'role', 'tabindex', 'style',
]);

const ALLOW_DATA_ATTR = true;

function isSafeUrl(url: string): boolean {
  const trimmed = (url || '').trim();
  if (!trimmed) return true;

  // Allow common safe relative forms
  if (
    trimmed.startsWith('#') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('./') ||
    trimmed.startsWith('../')
  ) {
    return true;
  }

  try {
    const parsed = new URL(trimmed);
    const proto = parsed.protocol.toLowerCase();
    return proto === 'http:' || proto === 'https:' || proto === 'mailto:' || proto === 'tel:';
  } catch {
    return false;
  }
}

function sanitizeStyle(style: string): string {
  const value = (style || '').trim();
  if (!value) return value;

  // Strip the entire style attribute if it contains known-dangerous constructs.
  // This is intentionally strict; we do not attempt a full CSS sanitizer here.
  if (/(?:url\s*\(|expression\s*\(|@import|behavior\s*:|javascript\s*:|data\s*:)/i.test(value)) {
    return '';
  }

  return value;
}

function unwrapElement(el: Element): void {
  const parent = el.parentNode;
  if (!parent) return;
  while (el.firstChild) parent.insertBefore(el.firstChild, el);
  parent.removeChild(el);
}

function removeElement(el: Element): void {
  el.parentNode?.removeChild(el);
}

/**
 * Sanitize HTML content for safe rendering
 * Uses a strict allowlist of safe tags and attributes
 */
export function sanitizeHtml(content: string): string {
  if (!content) return '';

  const parser = new DOMParser();
  const doc = parser.parseFromString(content, 'text/html');

  // Process elements snapshot to avoid issues when unwrapping/removing during traversal.
  const elements = Array.from(doc.body.querySelectorAll('*'));

  for (const el of elements) {
    const tag = el.tagName.toLowerCase();

    // Drop whole elements that should never appear (and we don't want to preserve their contents).
    if (tag === 'script' || tag === 'iframe' || tag === 'object' || tag === 'embed' || tag === 'link' || tag === 'meta') {
      removeElement(el);
      continue;
    }

    if (!ALLOWED_TAGS.has(tag)) {
      // Preserve readable content by unwrapping unknown tags (e.g., <section>),
      // but we do not keep the element itself.
      unwrapElement(el);
      continue;
    }

    // Remove/normalize attributes
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const value = attr.value ?? '';

      // Remove all inline event handlers (onclick, onload, etc.)
      if (name.startsWith('on')) {
        el.removeAttribute(attr.name);
        continue;
      }

      const isDataAttr = name.startsWith('data-');
      const allowed =
        ALLOWED_ATTR.has(name) ||
        (ALLOW_DATA_ATTR && isDataAttr);

      if (!allowed) {
        el.removeAttribute(attr.name);
        continue;
      }

      if (name === 'href') {
        if (!isSafeUrl(value)) el.setAttribute('href', '#');
        continue;
      }

      if (name === 'target') {
        // Keep only a small safe set; default to removing anything else.
        const t = value.trim().toLowerCase();
        if (t !== '_blank' && t !== '_self' && t !== '_top' && t !== '_parent') {
          el.removeAttribute('target');
        }
        continue;
      }

      if (name === 'style') {
        const safeStyle = sanitizeStyle(value);
        if (!safeStyle) el.removeAttribute('style');
        else el.setAttribute('style', safeStyle);
        continue;
      }
    }

    // Ensure links open safely
    if (tag === 'a') {
      const target = (el.getAttribute('target') || '').trim().toLowerCase();
      if (target === '_blank') {
        const existing = (el.getAttribute('rel') || '').toLowerCase().split(/\s+/).filter(Boolean);
        const rel = new Set(existing);
        rel.add('noopener');
        rel.add('noreferrer');
        el.setAttribute('rel', Array.from(rel).join(' '));
      }
    }
  }

  return doc.body.innerHTML;
}

/**
 * Sanitize markdown content before processing
 * Removes potentially dangerous patterns from markdown
 */
export function sanitizeMarkdown(content: string): string {
  if (!content) return '';

  let sanitized = content;

  // Remove javascript: and data: URLs
  sanitized = sanitized.replace(/\[([^\]]*)\]\((javascript|data|vbscript):[^)]*\)/gi, '[$1](#)');

  // Remove on* event handlers that might slip through
  sanitized = sanitized.replace(/\s+on\w+\s*=/gi, ' data-removed=');

  // Remove script tags (shouldn't be in markdown but just in case)
  sanitized = sanitized.replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '');

  // Remove iframe tags
  sanitized = sanitized.replace(/<iframe\b[^<]*(?:(?!<\/iframe>)<[^<]*)*<\/iframe>/gi, '');

  // Remove object and embed tags
  sanitized = sanitized.replace(/<(object|embed)\b[^<]*(?:(?!<\/(object|embed)>)<[^<]*)*<\/(object|embed)>/gi, '');

  return sanitized;
}

/**
 * Sanitize a string for safe use in HTML attributes
 */
export function escapeHtmlAttribute(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Sanitize content for display (combines markdown and HTML sanitization)
 */
export function sanitizeContent(content: string): string {
  return sanitizeHtml(sanitizeMarkdown(content));
}
