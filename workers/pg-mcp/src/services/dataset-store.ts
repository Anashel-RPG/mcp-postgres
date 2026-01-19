import type { DatasetHandle } from '../types';
import { createTelemetry } from '@shared/telemetry';

/**
 * Durable Object for storing dataset handles
 * Dataset handles are short-lived references to scoped query definitions
 */
export class DatasetStore implements DurableObject {
  private state: DurableObjectState;
  private datasets: Map<string, DatasetHandle> = new Map();
  private initialized = false;

  constructor(state: DurableObjectState) {
    this.state = state;
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) return;

    // Load all datasets from storage
    const stored = await this.state.storage.list<DatasetHandle>();
    for (const [key, value] of stored) {
      if (key.startsWith('dataset:')) {
        this.datasets.set(key.slice(8), value);
      }
    }

    this.initialized = true;
  }

  /**
   * Generate a unique dataset ID
   */
  private generateId(): string {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes)
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');
  }

  /**
   * Clean up expired datasets
   */
  private async cleanupExpired(): Promise<void> {
    const now = Date.now();
    const expired: string[] = [];

    for (const [id, dataset] of this.datasets) {
      if (dataset.expiresAt < now) {
        expired.push(id);
      }
    }

    if (expired.length > 0) {
      for (const id of expired) {
        this.datasets.delete(id);
        await this.state.storage.delete(`dataset:${id}`);
      }
    }
  }

  async fetch(request: Request): Promise<Response> {
    await this.ensureInitialized();

    const telemetry = createTelemetry(request, 'pg-mcp-dataset-store-do');
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      // Debug: store and retrieve a large value to validate Durable Object storage limits/behavior.
      // This is used by a dedicated pg-mcp debug endpoint and is not part of normal MCP flows.
      if (path === '/debug/value-test' && request.method === 'POST') {
        const body = await request.json().catch(() => ({} as any)) as {
          bytes?: number;
          key?: string;
        };

        const bytes = Math.max(0, Math.min(5_000_000, Number(body.bytes || 0))); // hard cap: 5MB
        const key = (typeof body.key === 'string' && body.key.trim()) ? body.key.trim() : `value-${bytes}`;
        const storageKey = `debug:${key}`;

        const payload = new Uint8Array(bytes);
        payload.fill(0x61); // 'a'

        await this.state.storage.put(storageKey, payload);
        const stored = await this.state.storage.get<Uint8Array>(storageKey);

        const storedBytes = stored instanceof Uint8Array ? stored.byteLength : 0;
        telemetry.info('Debug value-test stored', { storageKey, bytesRequested: bytes, storedBytes });

        return Response.json({
          ok: true,
          storageKey,
          bytesRequested: bytes,
          bytesStored: storedBytes,
        });
      }

      // Health ping (used by pg-mcp /health Durable Object check)
      if (path === '/ping' && request.method === 'GET') {
        telemetry.info('Durable Object ping', {
          durableObject: 'DatasetStore',
          datasetCount: this.datasets.size,
        });
        return Response.json({
          ok: true,
          durableObject: 'DatasetStore',
          datasetCount: this.datasets.size,
        });
      }

      // Create a new dataset handle
      if (path === '/create' && request.method === 'POST') {
        const body = await request.json() as Omit<DatasetHandle, 'id' | 'createdAt' | 'expiresAt'>;

        const id = this.generateId();
        const now = Date.now();
        const ttl = 30 * 60 * 1000; // 30 minutes

        const dataset: DatasetHandle = {
          id,
          source: body.source,
          filters: body.filters || [],
          select: body.select || [],
          totalRows: typeof (body as any).totalRows === 'number' ? (body as any).totalRows : undefined,
          createdAt: now,
          expiresAt: now + ttl,
          authScope: body.authScope,
          tenantId: body.tenantId,
          userId: body.userId,
        };

        this.datasets.set(id, dataset);
        await this.state.storage.put(`dataset:${id}`, dataset);

        telemetry.info('Dataset created', {
          datasetId: id,
          source: body.source,
          filterCount: (body.filters || []).length,
          ttlMs: ttl,
        });

        // Cleanup expired in background
        this.cleanupExpired().catch(() => {});

        return Response.json({ id, expiresAt: dataset.expiresAt });
      }

      // Get a dataset handle
      if (path.startsWith('/get/') && request.method === 'GET') {
        const id = path.slice(5);
        const dataset = this.datasets.get(id);

        if (!dataset) {
          telemetry.warn('Dataset not found', { datasetId: id });
          return Response.json({ error: 'Dataset not found' }, { status: 404 });
        }

        if (dataset.expiresAt < Date.now()) {
          this.datasets.delete(id);
          await this.state.storage.delete(`dataset:${id}`);
          telemetry.info('Dataset expired and removed', { datasetId: id });
          return Response.json({ error: 'Dataset expired' }, { status: 404 });
        }

        // Validate auth context matches
        const authScope = request.headers.get('X-Auth-Scope');
        const tenantId = request.headers.get('X-Tenant-Id');
        const userId = request.headers.get('X-User-Id');

        if (dataset.authScope && dataset.authScope !== authScope) {
          telemetry.warn('Auth scope mismatch', { datasetId: id, expected: dataset.authScope });
          return Response.json({ error: 'Auth scope mismatch' }, { status: 403 });
        }
        if (dataset.tenantId && dataset.tenantId !== tenantId) {
          telemetry.warn('Tenant mismatch', { datasetId: id, expected: dataset.tenantId });
          return Response.json({ error: 'Tenant mismatch' }, { status: 403 });
        }
        if (dataset.userId && dataset.userId !== userId) {
          telemetry.warn('User mismatch', { datasetId: id, expected: dataset.userId });
          return Response.json({ error: 'User mismatch' }, { status: 403 });
        }

        telemetry.debug('Dataset retrieved', { datasetId: id, source: dataset.source });
        return Response.json(dataset);
      }

      // Delete a dataset handle
      if (path.startsWith('/delete/') && request.method === 'DELETE') {
        const id = path.slice(8);
        this.datasets.delete(id);
        await this.state.storage.delete(`dataset:${id}`);
        telemetry.info('Dataset deleted', { datasetId: id });
        return Response.json({ success: true });
      }

      // List all datasets (for debugging)
      if (path === '/list' && request.method === 'GET') {
        await this.cleanupExpired();
        const list = Array.from(this.datasets.values());
        telemetry.debug('Datasets listed', { count: list.length });
        return Response.json({ datasets: list, count: list.length });
      }

      telemetry.warn('Unknown endpoint', { path, method: request.method });
      return Response.json({ error: 'Not found' }, { status: 404 });
    } catch (error) {
      telemetry.error('Dataset store error', error);
      // Do not leak internal exception messages to callers.
      return Response.json({ error: 'Internal error' }, { status: 500 });
    }
  }
}
