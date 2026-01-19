import type { ChatMessage } from '../types';
import { createTelemetry } from '@shared/telemetry';

const MAX_MESSAGES = 15;

interface ChatState {
  messages: ChatMessage[];
  createdAt: number;
  lastMessageAt: number;
}

/**
 * Durable Object for chat session persistence
 */
export class ChatSession implements DurableObject {
  private state: DurableObjectState;
  private chatState: ChatState | null = null;
  private initialized = false;

  constructor(state: DurableObjectState) {
    this.state = state;
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) return;

    this.chatState = await this.state.storage.get<ChatState>('chatState') || {
      messages: [],
      createdAt: Date.now(),
      lastMessageAt: Date.now(),
    };

    this.initialized = true;
  }

  private async persist(): Promise<void> {
    if (this.chatState) {
      await this.state.storage.put('chatState', this.chatState);
    }
  }

  async fetch(request: Request): Promise<Response> {
    const telemetry = createTelemetry(request, 'llm-app-chat-session-do');
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      await this.ensureInitialized();

      // Health ping (used by llm-app /api/health)
      if (path === '/ping' && request.method === 'GET') {
        const messageCount = this.chatState?.messages.length || 0;
        telemetry.info('Durable Object ping', {
          durableObject: 'ChatSession',
          messageCount,
        });
        return Response.json({
          ok: true,
          durableObject: 'ChatSession',
          messageCount,
        });
      }

      // Get all messages
      if (path === '/messages' && request.method === 'GET') {
        return Response.json({
          messages: this.chatState?.messages || [],
          createdAt: this.chatState?.createdAt,
          lastMessageAt: this.chatState?.lastMessageAt,
        });
      }

      // Add a message
      if (path === '/messages' && request.method === 'POST') {
        const message = await request.json() as ChatMessage;

        if (!this.chatState) {
          this.chatState = {
            messages: [],
            createdAt: Date.now(),
            lastMessageAt: Date.now(),
          };
        }

        this.chatState.messages.push(message);
        this.chatState.lastMessageAt = Date.now();

        // Trim if too many messages
        if (this.chatState.messages.length > MAX_MESSAGES) {
          this.chatState.messages = this.chatState.messages.slice(-MAX_MESSAGES);
        }

        await this.persist();

        return Response.json({ success: true, messageCount: this.chatState.messages.length });
      }

      // Update last message (for streaming)
      if (path === '/messages/last' && request.method === 'PATCH') {
        const update = await request.json() as Partial<ChatMessage>;

        if (this.chatState && this.chatState.messages.length > 0) {
          const lastMessage = this.chatState.messages[this.chatState.messages.length - 1];
          Object.assign(lastMessage, update);
          this.chatState.lastMessageAt = Date.now();
          await this.persist();
          return Response.json({ success: true, message: lastMessage });
        }

        return Response.json({ error: 'No messages to update' }, { status: 404 });
      }

      // Clear messages
      if (path === '/messages' && request.method === 'DELETE') {
        if (this.chatState) {
          this.chatState.messages = [];
          this.chatState.lastMessageAt = Date.now();
          await this.persist();
        }

        return Response.json({ success: true });
      }

      // Get stats
      if (path === '/stats' && request.method === 'GET') {
        return Response.json({
          messageCount: this.chatState?.messages.length || 0,
          createdAt: this.chatState?.createdAt,
          lastMessageAt: this.chatState?.lastMessageAt,
        });
      }

      return Response.json({ error: 'Not found' }, { status: 404 });
    } catch (error) {
      telemetry.error('ChatSession Durable Object request failed', error, {
        path,
        method: request.method,
      });
      // Do not leak internal exception messages to callers.
      return Response.json({ error: 'Internal error' }, { status: 500 });
    }
  }
}
