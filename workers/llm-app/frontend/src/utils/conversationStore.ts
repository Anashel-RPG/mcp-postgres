import type { Message, ToolInvocation } from '../hooks/useChat';

export type StoredMessage = Omit<Message, 'timestamp'> & { timestamp: string };

export type StoredConversation = {
  id: string; // local id
  sessionId: string | null;
  guid: string | null;
  createdAt: string;
  updatedAt: string;
  title?: string;
  messages: StoredMessage[];
};

export type ConversationSummary = {
  id: string;
  title: string;
  preview: string;
  updatedAt: string;
};

const STORAGE_CONVERSATIONS_KEY = 'mcp11labs.conversations.v1';
const STORAGE_ACTIVE_CONVERSATION_ID_KEY = 'mcp11labs.activeConversationId.v1';

const SHOULD_LOG_STORAGE_WARNINGS = Boolean(import.meta.env?.DEV);

// LocalStorage is limited (~5–10MB depending on browser). Tool results can easily exceed this
// (ex: list_agents returning dozens/hundreds of agents). We persist a *safe, bounded* snapshot.
const MAX_STORED_MESSAGE_CHARS = 50_000;
const MAX_STORED_TOOL_RESULT_CHARS = 12_000;
const MAX_STORED_MESSAGES_PER_CONVERSATION = 120;

function clampText(input: unknown, maxChars: number): string {
  const s = typeof input === 'string' ? input : String(input ?? '');
  if (s.length <= maxChars) return s;
  return `${s.slice(0, maxChars)}\n\n[...truncated for storage...]`;
}

function safeJsonStringify(value: any): string | null {
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

function isQuotaExceededError(err: unknown): boolean {
  // DOMException name varies: "QuotaExceededError" (most), "NS_ERROR_DOM_QUOTA_REACHED" (FF)
  const e = err as any;
  const name = String(e?.name || '');
  const code = Number(e?.code);
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED' || code === 22 || code === 1014;
}

function pruneToolInvocationForStorage(inv: ToolInvocation): ToolInvocation {
  const base: ToolInvocation = {
    id: inv.id,
    name: inv.name,
    arguments: inv.arguments ?? {},
    status: inv.status,
    startedAt: inv.startedAt,
    completedAt: inv.completedAt,
    error: inv.error,
  };

  if (inv.result === undefined) return base;

  // Keep small results; replace big results with a compact preview.
  const asJson = safeJsonStringify(inv.result);
  if (asJson != null && asJson.length <= MAX_STORED_TOOL_RESULT_CHARS) {
    return { ...base, result: inv.result };
  }

  const preview = clampText(asJson ?? String(inv.result ?? ''), MAX_STORED_TOOL_RESULT_CHARS);
  const keys =
    inv.result && typeof inv.result === 'object' && !Array.isArray(inv.result)
      ? Object.keys(inv.result).slice(0, 25)
      : undefined;

  return {
    ...base,
    result: {
      __truncated: true,
      preview,
      resultType: Array.isArray(inv.result) ? 'array' : typeof inv.result,
      keys,
    },
  };
}

function safeJsonParse<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function randomToken(length = 10) {
  return Math.random().toString(36).slice(2, 2 + length);
}

/**
 * Validates a stored message to ensure it has the required structure
 */
function validateStoredMessage(m: any): m is StoredMessage {
  if (!m || typeof m !== 'object') return false;
  if (typeof m.id !== 'string' || !m.id) return false;
  if (!['user', 'assistant', 'system'].includes(m.role)) return false;
  if (typeof m.content !== 'string') return false;
  return true;
}

/**
 * Repairs a conversation by filtering out invalid messages and ensuring all required fields exist
 */
function repairConversation(c: any): StoredConversation | null {
  if (!c || typeof c !== 'object') return null;
  if (typeof c.id !== 'string' || !c.id) return null;

  const now = new Date().toISOString();
  const messages = Array.isArray(c.messages)
    ? c.messages.filter(validateStoredMessage)
    : [];

  return {
    id: c.id,
    sessionId: typeof c.sessionId === 'string' ? c.sessionId : null,
    guid: typeof c.guid === 'string' ? c.guid : null,
    createdAt: typeof c.createdAt === 'string' ? c.createdAt : now,
    updatedAt: typeof c.updatedAt === 'string' ? c.updatedAt : (typeof c.createdAt === 'string' ? c.createdAt : now),
    title: typeof c.title === 'string' ? c.title : undefined,
    messages,
  };
}

export function loadStoredConversations(): StoredConversation[] {
  if (typeof window === 'undefined') return [];

  const raw = localStorage.getItem(STORAGE_CONVERSATIONS_KEY);
  if (!raw) return [];

  const parsed = safeJsonParse<StoredConversation[]>(raw);
  if (!parsed || !Array.isArray(parsed)) {
    if (SHOULD_LOG_STORAGE_WARNINGS) {
      console.warn('Corrupted conversation storage detected, attempting recovery...');
    }
    // Try to recover by clearing corrupted data
    try {
      // Backup corrupted data before clearing
      localStorage.setItem(`${STORAGE_CONVERSATIONS_KEY}.backup.${Date.now()}`, raw);
    } catch {
      // Ignore backup failure
    }
    return [];
  }

  // Validate and repair each conversation
  const repaired: StoredConversation[] = [];
  let needsRepair = false;

  for (const c of parsed) {
    const valid = repairConversation(c);
    if (valid) {
      // Check if repair was needed
      if (valid.messages.length !== (c.messages?.length ?? 0)) {
        needsRepair = true;
      }
      repaired.push(valid);
    } else {
      needsRepair = true;
    }
  }

  // If we repaired anything, save the repaired version
  if (needsRepair && repaired.length > 0) {
    if (SHOULD_LOG_STORAGE_WARNINGS) {
      console.warn(`Repaired ${parsed.length - repaired.length} corrupted conversations`);
    }
    try {
      localStorage.setItem(STORAGE_CONVERSATIONS_KEY, JSON.stringify(repaired));
    } catch {
      // Ignore save failure during repair
    }
  }

  return repaired;
}

export function saveStoredConversations(conversations: StoredConversation[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_CONVERSATIONS_KEY, JSON.stringify(conversations));
    return;
  } catch (err) {
    // Best-effort: shrink + retry. Never crash the UI over persistence.
    if (!isQuotaExceededError(err)) {
      if (SHOULD_LOG_STORAGE_WARNINGS) {
        console.warn('Failed to persist conversations:', err);
      }
      return;
    }

    try {
      const shrunk: StoredConversation[] = conversations.map((c) => ({
        ...c,
        // Keep only the most recent messages for quota safety.
        messages: (c.messages || []).slice(-MAX_STORED_MESSAGES_PER_CONVERSATION),
      }));
      localStorage.setItem(STORAGE_CONVERSATIONS_KEY, JSON.stringify(shrunk));
      return;
    } catch (err2) {
      if (SHOULD_LOG_STORAGE_WARNINGS) {
        console.warn('Failed to persist conversations after shrink:', err2);
      }
    }
  }
}

export function loadActiveConversationId(): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem(STORAGE_ACTIVE_CONVERSATION_ID_KEY);
}

export function saveActiveConversationId(id: string | null): void {
  if (typeof window === 'undefined') return;
  if (id) localStorage.setItem(STORAGE_ACTIVE_CONVERSATION_ID_KEY, id);
  else localStorage.removeItem(STORAGE_ACTIVE_CONVERSATION_ID_KEY);
}

export function createConversation(): StoredConversation {
  const now = new Date().toISOString();
  return {
    id: `conv_local_${Date.now()}_${randomToken(8)}`,
    sessionId: null,
    guid: null,
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
}

export function toStoredMessages(messages: Message[]): StoredMessage[] {
  const trimmed = (messages || []).slice(-MAX_STORED_MESSAGES_PER_CONVERSATION);
  return trimmed.map((m) => ({
    id: m.id,
    role: m.role,
    content: clampText(m.content, MAX_STORED_MESSAGE_CHARS),
    toolInvocations: (m.toolInvocations || []).map(pruneToolInvocationForStorage),
    quickActions: m.quickActions,
    timestamp: (m.timestamp instanceof Date ? m.timestamp.toISOString() : new Date().toISOString()),
  }));
}

export function toRuntimeMessages(stored: StoredMessage[]): Message[] {
  return (stored || []).map((m) => ({
    id: m.id,
    role: m.role,
    content: m.content,
    toolInvocations: m.toolInvocations,
    quickActions: (m as any).quickActions,
    timestamp: new Date(m.timestamp),
  }));
}

export function deriveTitle(messages: Message[]): string {
  const firstUser = (messages || []).find((m) => m.role === 'user')?.content?.trim();
  if (firstUser) return firstUser.slice(0, 60);
  return 'Session';
}

function stripMarkdownForPreview(input: string): string {
  if (!input) return '';
  let s = input;

  // Remove internal/smart tags used by the app/backend:
  // Examples:
  // - [[TABLE:demo.discharges]]
  // - [[TOOL:...]]
  // - [[WORKFLOW]] / [[WORKFLOW:...]]
  // - [[AGENTS]]
  // For previews we never want to show raw tags.
  s = s.replace(/\[\[[^\]]+\]\]\s*/g, ' ');

  // Remove fenced code blocks (keep preview readable)
  s = s.replace(/```[\s\S]*?```/g, ' ');

  // Remove headings markers at start of lines: "## Title" -> "Title"
  s = s.replace(/^\s*#{1,6}\s+/gm, '');

  // Remove list markers at start of lines: "- item" / "1. item"
  s = s.replace(/^\s*[-*+]\s+/gm, '');
  s = s.replace(/^\s*\d+\.\s+/gm, '');

  // Links: [text](url) -> text
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1');

  // Inline code: `x` -> x
  s = s.replace(/`([^`]+)`/g, '$1');

  // Bold/italic markers (best-effort; preview-only)
  s = s.replace(/\*\*([^*]+)\*\*/g, '$1');
  s = s.replace(/__([^_]+)__/g, '$1');
  s = s.replace(/\*([^*]+)\*/g, '$1');
  s = s.replace(/_([^_]+)_/g, '$1');

  // Tables: remove pipes
  s = s.replace(/\|/g, ' ');

  // Collapse whitespace
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

export function derivePreview(messages: Message[]): string {
  const last = [...(messages || [])].reverse().find((m) => m.role !== 'system');
  if (!last) return 'Ready';
  const raw = stripMarkdownForPreview(last.content || '');
  return raw.slice(0, 70) || 'Ready';
}

export function getSummary(conv: StoredConversation): ConversationSummary {
  const rt = toRuntimeMessages(conv.messages || []);
  return {
    id: conv.id,
    title: (conv.title && conv.title.trim()) ? conv.title.trim() : deriveTitle(rt),
    preview: derivePreview(rt),
    updatedAt: conv.updatedAt || conv.createdAt,
  };
}

export function upsertConversation(
  conversations: StoredConversation[],
  id: string,
  patch: {
    sessionId: string | null;
    guid: string | null;
    messages: Message[];
    title?: string;
    updatedAt?: string;
  }
): StoredConversation[] {
  const now = patch.updatedAt || new Date().toISOString();
  const nextMessages = toStoredMessages(patch.messages || []);

  const idx = conversations.findIndex((c) => c.id === id);
  if (idx === -1) {
    const createdAt = now;
    const title = patch.title;
    return [
      {
        id,
        sessionId: patch.sessionId ?? null,
        guid: patch.guid ?? null,
        createdAt,
        updatedAt: now,
        title,
        messages: nextMessages,
      },
      ...conversations,
    ];
  }

  const existing = conversations[idx];

  // DATA INTEGRITY CHECK: Don't overwrite with empty messages if we have existing messages
  // This prevents data loss when switching between conversations
  const shouldPreserveMessages = nextMessages.length === 0 && existing.messages.length > 0;
  const finalMessages = shouldPreserveMessages ? existing.messages : nextMessages;

  // DATA INTEGRITY CHECK: Don't lose session IDs when patching
  const finalSessionId = patch.sessionId ?? existing.sessionId ?? null;
  const finalGuid = patch.guid ?? existing.guid ?? null;

  const updated: StoredConversation = {
    ...existing,
    sessionId: finalSessionId,
    guid: finalGuid,
    updatedAt: now,
    title: patch.title ?? existing.title,
    messages: finalMessages,
  };

  const reordered = conversations.slice();
  reordered.splice(idx, 1);
  // Keep most-recently-updated near top
  return [updated, ...reordered];
}


