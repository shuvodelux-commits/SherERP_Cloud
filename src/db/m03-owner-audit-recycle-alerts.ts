/**
 * M03/M09: Unified Audit Ledger, Recycle Bin (with Safe Restore) & Live Operational Alerts Engine
 * (M13-DB2 TypeScript).
 * All writes enforce SQL-time `shop_identity` + `shop_owner_write_grant` authority.
 */
import type { D1DatabaseLike, D1QueryResultLike } from '../types/worker-env.js';
import {
  resolveOwnerOrStaffAuthContext,
  type OwnerOrStaffWriteScopeLike,
  type ResolvedOwnerOrStaffAuthContext,
} from './m03-owner-sql-auth.ts';
import { nextOwnerRecordId } from './m03-owner-record-id.ts';

export interface RecordOwnerAuditEventOptions {
  readonly token?: unknown;
  readonly ownerSubject?: unknown;
  readonly sourceModule?: unknown;
  readonly action?: unknown;
  readonly referenceId?: unknown;
  readonly summaryText?: unknown;
  readonly payload?: unknown;
  readonly nowMs?: number;
}

export interface RecordOwnerAuditEventResult {
  readonly status: 'created' | 'invalid' | 'denied' | 'unavailable';
  readonly message?: string;
  readonly eventId?: string;
}

export interface OwnerAuditLedgerEvent {
  readonly id: string;
  readonly source: string;
  readonly entityType?: string;
  readonly action: string;
  readonly reference: string;
  readonly actor: string;
  readonly summary: string;
  readonly createdAtMs: number;
  readonly payload?: Record<string, unknown>;
}

export interface OwnerAuditLedgerResult {
  readonly events: OwnerAuditLedgerEvent[];
  readonly total: number;
}

export interface OwnerRecycleBinItem {
  readonly kind: 'product' | 'purchase_draft' | 'audit_delete';
  readonly deleteId?: string;
  readonly moduleKey?: string;
  readonly recordId: string;
  readonly title: string;
  readonly subtitle: string;
  readonly restorable: boolean;
  readonly deletedAtMs: number;
}

export interface OwnerRecycleBinResult {
  readonly items: OwnerRecycleBinItem[];
  readonly count: number;
}

export interface RestoreOwnerRecycleBinOptions {
  readonly token?: unknown;
  readonly ownerSubject?: unknown;
  readonly kind?: unknown;
  readonly recordId?: unknown;
  readonly nowMs?: number;
}

export interface RestoreOwnerRecycleBinResult {
  readonly status: 'restored' | 'invalid' | 'denied' | 'not-found';
  readonly message?: string;
  readonly kind?: 'product' | 'purchase_draft';
  readonly recordId?: string;
  readonly auditEventId?: string;
}

export interface OwnerOperationalAlert {
  readonly alertKey: string;
  readonly category: 'inventory' | 'warranty';
  readonly severity: 'critical' | 'warning';
  readonly title: string;
  readonly message: string;
  readonly referenceId: string;
  readonly acknowledged: boolean;
}

export interface OwnerOperationalAlertsResult {
  readonly alerts: OwnerOperationalAlert[];
  readonly unreadCount: number;
  readonly totalCount: number;
}

export interface AcknowledgeOwnerAlertOptions {
  readonly token?: unknown;
  readonly ownerSubject?: unknown;
  readonly alertKey?: unknown;
  readonly snoozeMinutes?: unknown;
  readonly nowMs?: number;
}

export interface AcknowledgeOwnerAlertResult {
  readonly status: 'acknowledged' | 'invalid' | 'denied' | 'unavailable';
  readonly message?: string;
  readonly alertKey?: string;
  readonly snoozeUntilMs?: number;
}

interface TableExistsRow {
  readonly ok?: number;
}

interface AllowedGateRow {
  readonly allowed?: number;
}

interface AuditEventDbRow {
  readonly event_id: string;
  readonly source_module: string;
  readonly action: string;
  readonly reference_id: string;
  readonly actor_id: string;
  readonly summary_text: string;
  readonly payload_json?: string | null;
  readonly created_at_ms: number;
}

interface TxEditLogDbRow {
  readonly sequence: number;
  readonly log_id?: string | null;
  readonly entity_type?: string | null;
  readonly entity_id: string;
  readonly action?: string | null;
  readonly reason_text?: string | null;
  readonly payload_json?: string | null;
  readonly actor_id?: string | null;
  readonly created_at_ms: number;
}

interface WarrantyEventDbRow {
  readonly sequence: number;
  readonly case_id: string;
  readonly action: string;
  readonly from_status?: string | null;
  readonly to_status: string;
  readonly notes_text?: string | null;
  readonly actor_id: string;
  readonly created_at_ms: number;
}

interface ImportBatchLedgerRow {
  readonly batch_id: string;
  readonly import_kind: string;
  readonly file_name?: string | null;
  readonly total_rows: number;
  readonly imported_rows: number;
  readonly skipped_rows: number;
  readonly error_rows: number;
  readonly actor_id: string;
  readonly created_at_ms: number;
}

interface DeleteLogDbRow {
  readonly sequence: number;
  readonly delete_id?: string | null;
  readonly module_key: string;
  readonly record_id: string;
  readonly display_name?: string | null;
  readonly reason_text?: string | null;
  readonly actor_id: string;
  readonly created_at_ms: number;
}

interface DeletedProductRow {
  readonly product_id: string;
  readonly product_name: string;
  readonly category_name: string;
  readonly selling_price_text: string;
}

interface DeletedDraftRow {
  readonly draft_id: string;
  readonly supplier_name?: string | null;
  readonly purchase_date?: string | null;
  readonly updated_at_ms: number;
}

interface RestoreProductTargetRow {
  readonly product_id: string;
  readonly record_version?: number | null;
}

interface RestoreDraftTargetRow {
  readonly draft_id: string;
  readonly updated_at_ms?: number | null;
}

interface AlertDismissalRow {
  readonly alert_key: string;
  readonly snooze_until_ms?: number | null;
}

interface LowStockAlertRow {
  readonly product_id: string;
  readonly product_name: string;
  readonly min_stock: number;
  readonly current_stock: number;
}

interface OverdueWarrantyAlertRow {
  readonly case_id: string;
  readonly customer_name: string;
  readonly product_name: string;
  readonly expected_date: string;
  readonly status: string;
}

interface CountRow {
  readonly n?: number | null;
}

function clean(value: unknown, maxLen: number): string | null {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (s.length > maxLen || /[\u0000-\u001f\u007f]/.test(s)) return null;
  return s;
}

async function hasTable(db: D1DatabaseLike, name: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
    .bind(name)
    .first<TableExistsRow>()
    .catch(() => null);
  return row?.ok === 1;
}

async function authContext(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  token: unknown,
): Promise<ResolvedOwnerOrStaffAuthContext | null> {
  return resolveOwnerOrStaffAuthContext(scope, token);
}

/** Appends an immutable business audit event into `owner_audit_events`. */
export async function recordOwnerAuditEvent(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    sourceModule,
    action,
    referenceId = '',
    summaryText,
    payload = {},
    nowMs = Date.now(),
  }: RecordOwnerAuditEventOptions = {},
): Promise<RecordOwnerAuditEventResult> {
  const mod = clean(sourceModule, 64);
  const act = clean(action, 64);
  const ref = clean(referenceId, 64);
  const summary = clean(summaryText, 300);
  if (!mod || !act || ref === null || !summary) {
    return {
      status: 'invalid',
      message: 'Valid sourceModule, action, and summaryText are required.',
    };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const eventId = nextOwnerRecordId('AUD-', nowMs);
  const actorId = 'google:' + String(ownerSubject || 'owner');
  const [ins, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(`
      INSERT INTO owner_audit_events(
        event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?
      WHERE ${auth.sql}
      RETURNING event_id
    `)
      .bind(eventId, mod, act, ref, actorId, summary, JSON.stringify(payload || {}), nowMs, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);

  if ((gate?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  if (ins?.results?.length !== 1) return { status: 'unavailable' };
  return { status: 'created', eventId };
}

function parseAuditPayload(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Unified chronological audit ledger across direct audit events, transaction edits, warranty, imports, and deletions. */
export async function readOwnerAuditLedger(
  db: D1DatabaseLike,
  { sourceFilter = 'ALL', limit = 100 }: { readonly sourceFilter?: string; readonly limit?: number } = {},
): Promise<OwnerAuditLedgerResult> {
  const safeLimit = Number.isSafeInteger(limit) && limit >= 1 && limit <= 300 ? limit : 100;
  const filter =
    typeof sourceFilter === 'string' && sourceFilter.trim() && sourceFilter !== 'ALL'
      ? sourceFilter.trim().toLowerCase()
      : null;

  const events: OwnerAuditLedgerEvent[] = [];

  if (await hasTable(db, 'owner_audit_events')) {
    const res = await db
      .prepare(`
      SELECT event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
      FROM owner_audit_events ORDER BY created_at_ms DESC, sequence DESC LIMIT ?
    `)
      .bind(safeLimit)
      .all<AuditEventDbRow>();
    for (const r of res?.results || []) {
      const payload = parseAuditPayload(r.payload_json);
      events.push({
        id: r.event_id,
        source: r.source_module,
        action: r.action,
        reference: r.reference_id,
        actor: r.actor_id,
        summary: r.summary_text,
        createdAtMs: r.created_at_ms,
        ...(payload ? { payload } : {}),
      });
    }
  }

  if (await hasTable(db, 'owner_transaction_edit_log')) {
    const res = await db
      .prepare(`
      SELECT sequence, log_id, entity_type, entity_id, action, reason_text, payload_json, actor_id, created_at_ms
      FROM owner_transaction_edit_log ORDER BY created_at_ms DESC, sequence DESC LIMIT ?
    `)
      .bind(safeLimit)
      .all<TxEditLogDbRow>()
      .catch(() => ({ results: [] as TxEditLogDbRow[] }));
    for (const r of res?.results || []) {
      const entityLower = String(r.entity_type || '').toLowerCase();
      const source =
        entityLower === 'purchase'
          ? 'purchase'
          : entityLower === 'sale' || entityLower === 'salesreturn'
            ? 'sale'
            : 'edit';
      const verb = r.action === 'DELETED' ? 'Deleted' : 'Edited';
      const payload = parseAuditPayload(r.payload_json);
      events.push({
        id: r.log_id || `EDT-${r.sequence}`,
        source,
        entityType: r.entity_type || undefined,
        action: `${String(r.entity_type || 'TX').toUpperCase()}_${String(r.action || 'UPDATED').toUpperCase()}`,
        reference: r.entity_id,
        actor: r.actor_id || 'owner',
        summary: `${verb} ${r.entity_type} ${r.entity_id}${r.reason_text ? ` — ${r.reason_text}` : ''}`,
        createdAtMs: r.created_at_ms,
        ...(payload ? { payload } : {}),
      });
    }
  }

  if (await hasTable(db, 'owner_warranty_events')) {
    const res = await db
      .prepare(`
      SELECT sequence, case_id, action, from_status, to_status, notes_text, actor_id, created_at_ms
      FROM owner_warranty_events ORDER BY created_at_ms DESC, sequence DESC LIMIT ?
    `)
      .bind(safeLimit)
      .all<WarrantyEventDbRow>();
    for (const r of res?.results || []) {
      events.push({
        id: `WRN-EV-${r.sequence}`,
        source: 'warranty',
        action: r.action,
        reference: r.case_id,
        actor: r.actor_id,
        summary: `${r.case_id}: ${r.from_status ? `${r.from_status} → ` : ''}${r.to_status}${r.notes_text ? ` (${r.notes_text})` : ''}`,
        createdAtMs: r.created_at_ms,
      });
    }
  }

  if (await hasTable(db, 'owner_import_batches')) {
    const res = await db
      .prepare(`
      SELECT batch_id, import_kind, file_name, total_rows, imported_rows, skipped_rows, error_rows, actor_id, created_at_ms
      FROM owner_import_batches ORDER BY created_at_ms DESC LIMIT ?
    `)
      .bind(safeLimit)
      .all<ImportBatchLedgerRow>();
    for (const r of res?.results || []) {
      events.push({
        id: r.batch_id,
        source: 'import',
        action: `IMPORT_${String(r.import_kind).toUpperCase()}`,
        reference: r.batch_id,
        actor: r.actor_id,
        summary: `${r.file_name || 'CSV'}: ${r.imported_rows}/${r.total_rows} imported (${r.skipped_rows} skipped, ${r.error_rows} errors)`,
        createdAtMs: r.created_at_ms,
      });
    }
  }

  if (await hasTable(db, 'owner_delete_log')) {
    const res = await db
      .prepare(`
      SELECT sequence, delete_id, module_key, record_id, display_name, reason_text, actor_id, created_at_ms
      FROM owner_delete_log ORDER BY created_at_ms DESC, sequence DESC LIMIT ?
    `)
      .bind(safeLimit)
      .all<DeleteLogDbRow>()
      .catch(() => ({ results: [] as DeleteLogDbRow[] }));
    for (const r of res?.results || []) {
      events.push({
        id: r.delete_id || `DEL-${r.sequence}`,
        source: 'delete',
        action: 'DELETE_RECORD',
        reference: r.record_id,
        actor: r.actor_id,
        summary: `Deleted ${r.module_key} ${r.record_id}${r.display_name ? ` (${r.display_name})` : ''}${r.reason_text ? ` — ${r.reason_text}` : ''}`,
        createdAtMs: r.created_at_ms,
      });
    }
  }

  const filtered = filter
    ? events.filter((e) => String(e.source || '').toLowerCase() === filter)
    : events;
  filtered.sort((a, b) => b.createdAtMs - a.createdAtMs);
  return { events: filtered.slice(0, safeLimit), total: filtered.length };
}

/** Recycle Bin reader combining soft-deleted products, purchase drafts, and owner_delete_log entries. */
export async function readOwnerRecycleBin(
  db: D1DatabaseLike,
  { limit = 100 }: { readonly limit?: number } = {},
): Promise<OwnerRecycleBinResult> {
  const safeLimit = Number.isSafeInteger(limit) && limit >= 1 && limit <= 200 ? limit : 100;
  const items: OwnerRecycleBinItem[] = [];

  if (await hasTable(db, 'products')) {
    const res = await db
      .prepare(`
      SELECT product_id, product_name, category_name, selling_price_text
      FROM products WHERE is_deleted = 1 ORDER BY product_id DESC LIMIT ?
    `)
      .bind(safeLimit)
      .all<DeletedProductRow>();
    for (const r of res?.results || []) {
      items.push({
        kind: 'product',
        recordId: r.product_id,
        title: r.product_name,
        subtitle: `${r.category_name} · ৳${r.selling_price_text}`,
        restorable: true,
        deletedAtMs: 0,
      });
    }
  }

  if (await hasTable(db, 'owner_purchase_drafts')) {
    const res = await db
      .prepare(`
      SELECT draft_id, supplier_name, purchase_date, updated_at_ms
      FROM owner_purchase_drafts WHERE status = 'Deleted'
      ORDER BY updated_at_ms DESC LIMIT ?
    `)
      .bind(safeLimit)
      .all<DeletedDraftRow>();
    for (const r of res?.results || []) {
      items.push({
        kind: 'purchase_draft',
        recordId: r.draft_id,
        title: `Purchase Draft ${r.draft_id}`,
        subtitle: `${r.supplier_name || 'Unassigned Supplier'}${r.purchase_date ? ` · ${r.purchase_date}` : ''}`,
        restorable: true,
        deletedAtMs: r.updated_at_ms,
      });
    }
  }

  if (await hasTable(db, 'owner_delete_log')) {
    const res = await db
      .prepare(`
      SELECT sequence, delete_id, module_key, record_id, display_name, reason_text, created_at_ms
      FROM owner_delete_log ORDER BY created_at_ms DESC, sequence DESC LIMIT ?
    `)
      .bind(safeLimit)
      .all<DeleteLogDbRow>()
      .catch(() => ({ results: [] as DeleteLogDbRow[] }));
    for (const r of res?.results || []) {
      items.push({
        kind: 'audit_delete',
        deleteId: r.delete_id || `DEL-${r.sequence}`,
        moduleKey: r.module_key,
        recordId: r.record_id,
        title: `${r.module_key} ${r.record_id}${r.display_name ? ` · ${r.display_name}` : ''}`,
        subtitle: r.reason_text || 'Deleted record (immutable financial reversal)',
        restorable: false,
        deletedAtMs: r.created_at_ms,
      });
    }
  }

  return { items: items.slice(0, safeLimit), count: items.length };
}

/** Safely restores soft-deleted non-financial records (products & purchase drafts) and logs an immutable audit event. */
export async function restoreOwnerRecycleBinItem(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, kind, recordId, nowMs = Date.now() }: RestoreOwnerRecycleBinOptions = {},
): Promise<RestoreOwnerRecycleBinResult> {
  const cleanId = clean(recordId, 64);
  if (!cleanId || (kind !== 'product' && kind !== 'purchase_draft')) {
    return {
      status: 'invalid',
      message: 'Only soft-deleted products and purchase drafts can be restored.',
    };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const actorId = 'google:' + String(ownerSubject || 'owner');
  const eventId = nextOwnerRecordId('AUD-', nowMs);

  if (kind === 'product') {
    const target = await auth.db
      .prepare(
        'SELECT product_id, record_version FROM products WHERE product_id = ? AND is_deleted = 1 LIMIT 1',
      )
      .bind(cleanId)
      .first<RestoreProductTargetRow>();
    if (!target) {
      const gate = await auth.db
        .prepare(`SELECT ${auth.sql} AS allowed`)
        .bind(...auth.bindings)
        .first<AllowedGateRow>();
      return gate?.allowed === 1
        ? { status: 'not-found', message: 'Deleted record not found.' }
        : { status: 'denied' };
    }
    const prevVer = Number(target.record_version ?? 0);
    const nextVer = prevVer + 1;
    const [restored, , gate] = await auth.db.batch<D1QueryResultLike>([
      auth.db
        .prepare(`
        UPDATE products SET is_deleted = 0, status = 'Active', record_version = ?
        WHERE product_id = ? AND is_deleted = 1 AND record_version = ? AND ${auth.sql}
        RETURNING product_id
      `)
        .bind(nextVer, cleanId, prevVer, ...auth.bindings),
      auth.db
        .prepare(`
        INSERT INTO owner_audit_events(
          event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
        )
        SELECT ?, 'recycle_bin', 'RESTORE', ?, ?, ?, ?, ?
        WHERE ${auth.sql}
          AND EXISTS(SELECT 1 FROM products WHERE product_id = ? AND is_deleted = 0 AND record_version = ?)
      `)
        .bind(
          eventId,
          cleanId,
          actorId,
          `Restored ${kind} ${cleanId} from Recycle Bin`,
          JSON.stringify({ kind, recordId: cleanId }),
          nowMs,
          ...auth.bindings,
          cleanId,
          nextVer,
        ),
      auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
    ]);
    if ((gate?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) {
      return { status: 'denied' };
    }
    if (restored?.results?.length !== 1) {
      return { status: 'not-found', message: 'Deleted record not found.' };
    }
    return { status: 'restored', kind, recordId: cleanId, auditEventId: eventId };
  }

  const target = await auth.db
    .prepare(
      "SELECT draft_id, updated_at_ms FROM owner_purchase_drafts WHERE draft_id = ? AND status = 'Deleted' LIMIT 1",
    )
    .bind(cleanId)
    .first<RestoreDraftTargetRow>();
  if (!target) {
    const gate = await auth.db
      .prepare(`SELECT ${auth.sql} AS allowed`)
      .bind(...auth.bindings)
      .first<AllowedGateRow>();
    return gate?.allowed === 1
      ? { status: 'not-found', message: 'Deleted record not found.' }
      : { status: 'denied' };
  }
  const effectiveNowMs = Math.max(nowMs, Number(target.updated_at_ms || 0) + 1);
  const [restored, , gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(`
      UPDATE owner_purchase_drafts SET status = 'Draft', actor_id = ?, updated_at_ms = ?
      WHERE draft_id = ? AND status = 'Deleted' AND ${auth.sql}
      RETURNING draft_id
    `)
      .bind(actorId, effectiveNowMs, cleanId, ...auth.bindings),
    auth.db
      .prepare(`
      INSERT INTO owner_audit_events(
        event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
      )
      SELECT ?, 'recycle_bin', 'RESTORE', ?, ?, ?, ?, ?
      WHERE ${auth.sql}
        AND EXISTS(SELECT 1 FROM owner_purchase_drafts WHERE draft_id = ? AND status = 'Draft' AND updated_at_ms = ?)
    `)
      .bind(
        eventId,
        cleanId,
        actorId,
        `Restored ${kind} ${cleanId} from Recycle Bin`,
        JSON.stringify({ kind, recordId: cleanId }),
        effectiveNowMs,
        ...auth.bindings,
        cleanId,
        effectiveNowMs,
      ),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);

  if ((gate?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  if (restored?.results?.length !== 1) {
    return { status: 'not-found', message: 'Deleted record not found.' };
  }
  return { status: 'restored', kind, recordId: cleanId, auditEventId: eventId };
}

/** Computes live operational alerts (Low Stock, Overdue Warranties, Unpriced Lots). */
export async function readOwnerOperationalAlerts(
  db: D1DatabaseLike,
  { nowMs = Date.now(), todayIso }: { readonly nowMs?: number; readonly todayIso?: string } = {},
): Promise<OwnerOperationalAlertsResult> {
  const today = todayIso || new Date(nowMs + 6 * 3600_000).toISOString().slice(0, 10);
  const alerts: OwnerOperationalAlert[] = [];

  const dismissed = new Map<string, number>();
  if (await hasTable(db, 'owner_alert_dismissals')) {
    const res = await db
      .prepare('SELECT alert_key, snooze_until_ms FROM owner_alert_dismissals')
      .all<AlertDismissalRow>();
    for (const r of res?.results || []) {
      dismissed.set(r.alert_key, Number(r.snooze_until_ms || 0));
    }
  }
  const isDismissed = (key: string): boolean => {
    if (!dismissed.has(key)) return false;
    const snooze = dismissed.get(key) ?? 0;
    return snooze === 0 || snooze > nowMs;
  };

  // 1. Low stock products
  if (await hasTable(db, 'products')) {
    const hasMvpStock = await hasTable(db, 'owner_mvp_product_stock');
    const stockSql = hasMvpStock
      ? `SELECT p.product_id, p.product_name, CAST(p.minimum_stock_text AS REAL) AS min_stock,
                COALESCE(s.quantity_micro / 1000000.0, CAST(p.opening_stock_text AS REAL), 0) AS current_stock
         FROM products p
         LEFT JOIN owner_mvp_product_stock s ON s.product_id = p.product_id
         WHERE p.is_deleted = 0 AND p.status = 'Active' AND CAST(p.minimum_stock_text AS REAL) > 0
           AND COALESCE(s.quantity_micro / 1000000.0, CAST(p.opening_stock_text AS REAL), 0) <= CAST(p.minimum_stock_text AS REAL)
         LIMIT 50`
      : `SELECT product_id, product_name, CAST(minimum_stock_text AS REAL) AS min_stock,
                CAST(opening_stock_text AS REAL) AS current_stock
         FROM products
         WHERE is_deleted = 0 AND status = 'Active' AND CAST(minimum_stock_text AS REAL) > 0
           AND CAST(opening_stock_text AS REAL) <= CAST(minimum_stock_text AS REAL)
         LIMIT 50`;

    const res = await db
      .prepare(stockSql)
      .all<LowStockAlertRow>()
      .catch(() => ({ results: [] as LowStockAlertRow[] }));
    for (const r of res?.results || []) {
      const key = `low_stock:${r.product_id}`;
      alerts.push({
        alertKey: key,
        category: 'inventory',
        severity: Number(r.current_stock) <= 0 ? 'critical' : 'warning',
        title: `Low stock: ${r.product_name}`,
        message: `Current stock ${r.current_stock} is at or below minimum ${r.min_stock}.`,
        referenceId: r.product_id,
        acknowledged: isDismissed(key),
      });
    }
  }

  // 2. Overdue warranty cases
  if (await hasTable(db, 'owner_warranty_cases')) {
    const res = await db
      .prepare(`
      SELECT case_id, customer_name, product_name, expected_date, status
      FROM owner_warranty_cases
      WHERE status NOT IN ('Delivered', 'Rejected') AND expected_date <> '' AND expected_date < ?
      ORDER BY expected_date ASC LIMIT 50
    `)
      .bind(today)
      .all<OverdueWarrantyAlertRow>();
    for (const r of res?.results || []) {
      const key = `warranty_overdue:${r.case_id}`;
      alerts.push({
        alertKey: key,
        category: 'warranty',
        severity: 'warning',
        title: `Overdue warranty ${r.case_id}`,
        message: `${r.customer_name} · ${r.product_name} was due ${r.expected_date} (${r.status}).`,
        referenceId: r.case_id,
        acknowledged: isDismissed(key),
      });
    }
  }

  // 3. Unpriced stock lots (both V1 and V2 active lots)
  let unpricedLotCount = 0;
  if (await hasTable(db, 'owner_mvp_stock_lots')) {
    const row = await db
      .prepare(
        'SELECT COUNT(*) AS n FROM owner_mvp_stock_lots WHERE unit_cost_paisa = 0 AND qty_micro > 0',
      )
      .first<CountRow>()
      .catch(() => null);
    unpricedLotCount += Number(row?.n || 0);
  }
  if (await hasTable(db, 'owner_v2_stock_lots')) {
    const row = await db
      .prepare(
        "SELECT COUNT(*) AS n FROM owner_v2_stock_lots WHERE status = 'Active' AND unit_cost_paisa = 0 AND qty_micro > 0",
      )
      .first<CountRow>()
      .catch(() => null);
    unpricedLotCount += Number(row?.n || 0);
  }
  if (unpricedLotCount > 0) {
    const key = 'unpriced_stock_lots';
    alerts.push({
      alertKey: key,
      category: 'inventory',
      severity: 'warning',
      title: `${unpricedLotCount} unpriced stock lot(s)`,
      message: 'Set unit purchase costs on unpriced lots so profit & valuation reports stay accurate.',
      referenceId: 'LOTS',
      acknowledged: isDismissed(key),
    });
  }

  return {
    alerts,
    unreadCount: alerts.filter((a) => !a.acknowledged).length,
    totalCount: alerts.length,
  };
}

export async function acknowledgeOwnerAlert(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, alertKey, snoozeMinutes = 0, nowMs = Date.now() }: AcknowledgeOwnerAlertOptions = {},
): Promise<AcknowledgeOwnerAlertResult> {
  const key = clean(alertKey, 160);
  const mins = Number(snoozeMinutes || 0);
  if (!key || key.length < 3 || !Number.isSafeInteger(mins) || mins < 0 || mins > 43200) {
    return {
      status: 'invalid',
      message: 'Valid alertKey and optional snoozeMinutes (0–43200) are required.',
    };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const actorId = 'google:' + String(ownerSubject || 'owner');
  const snoozeUntilMs = mins > 0 ? nowMs + mins * 60_000 : 0;

  const [saved, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(`
      INSERT INTO owner_alert_dismissals(alert_key, dismissed_by, dismissed_at_ms, snooze_until_ms)
      SELECT ?, ?, ?, ?
      WHERE ${auth.sql}
      ON CONFLICT(alert_key) DO UPDATE SET
        dismissed_by = excluded.dismissed_by,
        dismissed_at_ms = excluded.dismissed_at_ms,
        snooze_until_ms = excluded.snooze_until_ms
      RETURNING alert_key
    `)
      .bind(key, actorId, nowMs, snoozeUntilMs, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);

  if ((gate?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  if (saved?.results?.length !== 1) return { status: 'unavailable' };
  return { status: 'acknowledged', alertKey: key, snoozeUntilMs };
}
