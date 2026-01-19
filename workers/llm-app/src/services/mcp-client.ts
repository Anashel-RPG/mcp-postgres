import type { Env, McpTool, McpToolResult, ToolDefinition } from '../types';
import type { Telemetry } from '@shared/telemetry';

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number;
  result?: unknown;
  error?: { code: number; message: string };
}

export type McpCallMeta = {
  durationMs: number;
  url: string;
  usedServiceBinding: boolean;
};

/**
 * MCP Client for communicating with pg-mcp
 * Includes logging support via telemetry
 */
export class McpClient {
  private env: Env;
  private baseUrl: string;
  private telemetry?: Telemetry;

  constructor(env: Env, telemetry?: Telemetry) {
    this.env = env;
    this.baseUrl = env.MCP_SERVER_URL;
    this.telemetry = telemetry;
  }

  /**
   * Prefer service binding when available (avoids CF error 1042 for Worker-to-Worker fetch).
   * Falls back to public `fetch()` using MCP_SERVER_URL.
   */
  private async mcpFetch(path: string, init: RequestInit): Promise<Response> {
    const url = new URL(path, this.baseUrl).toString();
    if (this.env.PG_MCP) {
      return this.env.PG_MCP.fetch(url, init);
    }
    return fetch(url, init);
  }

  /**
   * Send JSON-RPC request to MCP server
   */
  private async sendRpcWithMeta<T>(
    method: string,
    params?: Record<string, unknown>
  ): Promise<{ result: T; meta: McpCallMeta }> {
    const requestId = crypto.randomUUID();
    const startTime = Date.now();

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    // Add API key if configured
    const apiKey = typeof this.env.MCP_API_KEY === 'string' ? this.env.MCP_API_KEY.trim() : '';
    if (apiKey) {
      // IMPORTANT: header values must not contain newlines or control chars.
      headers['X-API-Key'] = apiKey;
    }

    const requestBody = {
      jsonrpc: '2.0',
      id: requestId,
      method,
      params,
    };

    const url = new URL('/rpc', this.baseUrl).toString();
    const response = await this.mcpFetch('/rpc', {
      method: 'POST',
      headers,
      body: JSON.stringify(requestBody),
    });

    if (!response.ok) {
      const text = await response.text();
      const snippet = text ? text.trim().slice(0, 500) : '';
      this.telemetry?.error('MCP request failed', null, {
        status: response.status,
        snippet,
        url,
        method,
      });
      // Do not include response body snippets in thrown errors (can leak internal details upstream).
      throw new Error(`MCP request failed: ${response.status}`);
    }

    const data = await response.json() as JsonRpcResponse;

    if (data.error) {
      this.telemetry?.warn('MCP returned error', {
        code: data.error.code,
        // log full message server-side, but don't propagate to callers
        message: data.error.message,
        url,
        method,
      });
      throw new Error('MCP error');
    }

    const durationMs = Date.now() - startTime;
    this.telemetry?.debug('MCP RPC completed', {
      method,
      durationMs,
      url,
      usedServiceBinding: Boolean(this.env.PG_MCP),
    });

    return {
      result: data.result as T,
      meta: {
        durationMs,
        url,
        usedServiceBinding: Boolean(this.env.PG_MCP),
      },
    };
  }

  private async sendRpc<T>(method: string, params?: Record<string, unknown>): Promise<T> {
    const { result } = await this.sendRpcWithMeta<T>(method, params);
    return result;
  }

  /**
   * Initialize MCP connection
   */
  async initialize(): Promise<{ protocolVersion: string; serverInfo: { name: string; version: string } }> {
    return this.sendRpc('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: {
        name: 'llm-app',
        version: '1.0.0',
      },
    });
  }

  /**
   * List available tools
   */
  async listTools(): Promise<McpTool[]> {
    const result = await this.sendRpc<{ tools: McpTool[] }>('tools/list');
    return result.tools;
  }

  async listToolsWithMeta(): Promise<{ tools: McpTool[]; meta: McpCallMeta }> {
    const { result, meta } = await this.sendRpcWithMeta<{ tools: McpTool[] }>('tools/list');
    return { tools: result.tools, meta };
  }

  /**
   * Call a tool
   */
  async callTool(name: string, args: Record<string, unknown>): Promise<McpToolResult> {
    const startTime = Date.now();

    try {
      const result = await this.sendRpc<McpToolResult>('tools/call', { name, arguments: args });
      this.telemetry?.debug('Tool call completed', {
        tool: name,
        durationMs: Date.now() - startTime,
      });
      return result;
    } catch (error) {
      this.telemetry?.error('Tool call failed', error, {
        tool: name,
        durationMs: Date.now() - startTime,
      });
      throw error;
    }
  }

  /**
   * Call a tool and return timing metadata for the RPC hop (llm-app -> pg-mcp).
   */
  async callToolWithMeta(
    name: string,
    args: Record<string, unknown>
  ): Promise<{ result: McpToolResult; meta: McpCallMeta }> {
    const { result, meta } = await this.sendRpcWithMeta<McpToolResult>('tools/call', { name, arguments: args });
    return { result, meta };
  }

  /**
   * Execute a tool and return parsed result
   */
  async executeTool(name: string, args: Record<string, unknown>): Promise<{
    success: boolean;
    result?: unknown;
    error?: string;
  }> {
    try {
      const parseToolResult = (raw: McpToolResult): unknown => {
        // Handle MCP tool result format
        if (raw?.content && Array.isArray(raw.content)) {
          const textContent = raw.content.find((c) => c?.type === 'text');
          if (textContent) {
            try {
              return JSON.parse(textContent.text);
            } catch {
              return textContent.text;
            }
          }
        }
        return raw;
      };

      const result = await this.callTool(name, args);
      return { success: true, result: parseToolResult(result) };
    } catch (error) {
      this.telemetry?.error('Tool execution failed', error, { tool: name });
      return {
        success: false,
        error: 'Tool execution failed',
      };
    }
  }

  /**
   * Get tools in OpenAI format (for LLM)
   */
  async getOpenAITools(): Promise<ToolDefinition[]> {
    const tools = await this.listTools();
    return tools.map(tool => ({
      type: 'function' as const,
      function: {
        name: tool.name,
        description: tool.description || `Execute ${tool.name} tool`,
        parameters: {
          type: 'object' as const,
          properties: (tool.inputSchema?.properties || {}) as Record<string, {
            type: string;
            description?: string;
            enum?: string[];
            items?: unknown;
          }>,
          required: tool.inputSchema?.required,
          additionalProperties: false,
        },
        strict: false,
      },
    }));
  }

  /**
   * Health check for MCP server
   */
  async healthCheck(): Promise<boolean> {
    try {
      const headers: Record<string, string> = {};
      if (this.env.MCP_API_KEY) {
        headers['X-API-Key'] = this.env.MCP_API_KEY;
      }

      const response = await this.mcpFetch('/health', { method: 'GET', headers });
      return response.ok;
    } catch {
      return false;
    }
  }

  async executeToolWithMeta(
    name: string,
    args: Record<string, unknown>
  ): Promise<{
    success: boolean;
    result?: unknown;
    error?: string;
    meta: McpCallMeta;
  }> {
    const start = Date.now();
    try {
      const { result, meta } = await this.sendRpcWithMeta<McpToolResult>('tools/call', { name, arguments: args });
      const parseToolResult = (raw: McpToolResult): unknown => {
        if (raw?.content && Array.isArray(raw.content)) {
          const textContent = raw.content.find((c) => c?.type === 'text');
          if (textContent) {
            try {
              return JSON.parse(textContent.text);
            } catch {
              return textContent.text;
            }
          }
        }
        return raw;
      };
      this.telemetry?.debug('Tool call completed', { tool: name, durationMs: Date.now() - start });
      return { success: true, result: parseToolResult(result), meta };
    } catch (error) {
      const meta: McpCallMeta = {
        durationMs: Date.now() - start,
        url: new URL('/rpc', this.baseUrl).toString(),
        usedServiceBinding: Boolean(this.env.PG_MCP),
      };
      this.telemetry?.error('Tool call failed', error, { tool: name, ...meta });
      return {
        success: false,
        error: 'Tool execution failed',
        meta,
      };
    }
  }
}
