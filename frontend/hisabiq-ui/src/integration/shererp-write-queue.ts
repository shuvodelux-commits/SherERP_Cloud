/**
 * Phase 8 — Offline-First Write Queue & Sync Helpers.
 *
 * - Routes offline-eligible creates (`POST /api/owner/pos/drafts`, `POST /api/owner/purchases`,
 *   `POST /api/owner/expenses`) through `SherErpOfflineSyncEngine` (IndexedDB FIFO outbox with
 *   UUID `operationId` idempotency keys).
 * - Immediately triggers `syncNow()` when online; queues cleanly for automatic replay when offline.
 * - Rejects online-only endpoints (`/api/owner/settings`, delete-engine, cash-session close, etc.)
 *   from entering the offline outbox.
 */
import type { OutboxRecord } from './shererp-offline-db.ts';
import {
  isOfflineBlockedEndpoint,
  type SherErpOfflineSyncEngine,
} from './shererp-offline-sync.ts';
import {
  saveSherErpInvoiceDesignPreference,
  type SherErpInvoiceDesignConfig,
} from './shererp-settings-adapter.ts';

export interface OfflineSafeWriteInput {
  readonly endpoint: `/api/owner/${string}`;
  readonly payload: Record<string, unknown>;
  readonly operationId?: string;
}

export interface OfflineSafeWriteResult {
  readonly status: 'synced' | 'queued-offline' | 'conflict' | 'blocked';
  readonly record: OutboxRecord | null;
  readonly message: string;
}

export async function submitOfflineSafeWrite(
  syncEngine: SherErpOfflineSyncEngine,
  input: OfflineSafeWriteInput,
): Promise<OfflineSafeWriteResult> {
  if (isOfflineBlockedEndpoint(input.endpoint)) {
    return {
      status: 'blocked',
      record: null,
      message: 'This action requires an active online connection.',
    };
  }

  const record = await syncEngine.enqueue({
    operationId: input.operationId,
    endpoint: input.endpoint,
    method: 'POST',
    payload: input.payload,
  });

  const snap = syncEngine.getSnapshot();
  if (!snap.isOnline) {
    return {
      status: 'queued-offline',
      record,
      message: 'Saved offline in FIFO sync queue. Will sync automatically when back online.',
    };
  }

  const afterSync = await syncEngine.syncNow();
  const stillPending = afterSync.items.find(i => i.operationId === record.operationId);
  if (!stillPending) {
    return {
      status: 'synced',
      record,
      message: 'Synced to Cloudflare D1.',
    };
  }
  if (stillPending.status === 'conflict') {
    return {
      status: 'conflict',
      record: stillPending,
      message: stillPending.lastError || 'Server rejected this queued write.',
    };
  }
  return {
    status: 'queued-offline',
    record: stillPending,
    message: 'Queued in FIFO outbox pending connection.',
  };
}

export interface SaveOnlineDesignResult {
  readonly status: 'saved' | 'offline-blocked' | 'unauthorized' | 'error';
  readonly message: string;
}

export async function saveInvoiceDesignOnline(
  design: SherErpInvoiceDesignConfig,
  options: {
    readonly fetchImpl?: typeof fetch;
    readonly isOnline?: () => boolean;
  } = {},
): Promise<SaveOnlineDesignResult> {
  await saveSherErpInvoiceDesignPreference(design);
  const checkOnline =
    options.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));
  if (!checkOnline()) {
    return {
      status: 'offline-blocked',
      message: 'Saved locally on this device. Connect online to sync settings to Cloudflare D1.',
    };
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  try {
    const res = await fetchImpl('/api/owner/settings', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        updates: {
          'Invoice Template': design.design,
          'Invoice Paper Size': design.paper,
          'Invoice Language': design.lang,
          'Invoice Accent Color': design.accent,
          'Invoice Pad Offset': String(design.padOffset),
          'Invoice Footer': design.footer,
        },
      }),
    });
    if (res.status === 401 || res.status === 403) {
      return {
        status: 'unauthorized',
        message: 'Session expired. Sign in again to save settings to Cloudflare D1.',
      };
    }
    if (!res.ok) {
      return {
        status: 'error',
        message: `Server settings save returned HTTP ${res.status} (local design preference kept).`,
      };
    }
    return {
      status: 'saved',
      message: 'Invoice design synced to Cloudflare D1.',
    };
  } catch (err) {
    return {
      status: 'error',
      message: err instanceof Error ? err.message : 'Network error saving settings.',
    };
  }
}
