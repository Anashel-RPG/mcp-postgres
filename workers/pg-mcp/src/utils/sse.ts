/**
 * SSE (Server-Sent Events) utilities for MCP transport
 */

/**
 * Encode a single SSE event
 * @param event Event type (e.g., 'message', 'endpoint', 'ping')
 * @param data Data to send (will be JSON-stringified)
 * @returns Formatted SSE event string
 */
export function encodeSSE(event: string, data: unknown): string {
  const jsonData = typeof data === 'string' ? data : JSON.stringify(data);
  return `event: ${event}\ndata: ${jsonData}\n\n`;
}

/**
 * Encode a comment line (for keep-alive pings that don't trigger client events)
 */
export function encodeSSEComment(comment: string): string {
  return `: ${comment}\n\n`;
}

/**
 * Create standard SSE response headers
 * @param origin Optional CORS origin
 * @returns Headers object for SSE response
 */
export function createSSEHeaders(origin?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no', // Disable nginx buffering
  };

  if (origin) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Credentials'] = 'true';
  }

  return headers;
}

/**
 * Create an SSE Response from a ReadableStream
 * @param stream The readable stream of SSE events
 * @param origin Optional CORS origin
 * @returns Response configured for SSE
 */
export function createSSEResponse(stream: ReadableStream, origin?: string): Response {
  return new Response(stream, {
    status: 200,
    headers: createSSEHeaders(origin),
  });
}

/**
 * Create an SSE stream from an async generator
 * @param generator Async generator yielding { event, data } objects
 * @param origin Optional CORS origin
 * @returns Response configured for SSE
 */
export function createSSEStreamResponse(
  generator: AsyncGenerator<{ event: string; data: unknown }, void, unknown>,
  origin?: string
): Response {
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      try {
        for await (const { event, data } of generator) {
          const encoded = encodeSSE(event, data);
          controller.enqueue(encoder.encode(encoded));
        }
      } catch (error) {
        // Send error event before closing
        const errorEvent = encodeSSE('error', {
          error: error instanceof Error ? error.message : 'Stream error',
        });
        controller.enqueue(encoder.encode(errorEvent));
      } finally {
        controller.close();
      }
    },
  });

  return createSSEResponse(stream, origin);
}

/**
 * Generate a unique session ID
 */
export function generateSessionId(): string {
  const array = new Uint8Array(16);
  crypto.getRandomValues(array);
  return Array.from(array, (b) => b.toString(16).padStart(2, '0')).join('');
}
