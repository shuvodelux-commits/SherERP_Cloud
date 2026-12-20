/**
 * M12 Phase 3 (P3-T4): Flag-Gated Read-Only Delta Sync Route (`POST /api/owner/sync/delta`).
 *
 * Security & Accounting Invariants:
 * - Zero production D1 schema changes or migrations: strictly read-only `SELECT`
 *   queries reusing existing `updated_at_ms`, `sequence`, and `owner_delete_log` columns.
 * - Default-OFF flag gate (`OWNER_DELTA_SYNC_ENABLED === 'true'` AND
 *   `OWNER_WRITE_GRANTS_ENABLED === 'true'`), returning `404` when unset.
 * - Zero URL query string parsing; all parameters arrive in a strictly allowlisted
 *   JSON body (`slices`, `cursors`, `limit`) so `shopId` can never be spoofed by clients.
 * - Enforces per-slice Staff RBAC (`hasStaffModulePermission`) so restricted staff
 *   only receive slices their role can view (including empty `slices: {}` when every
 *   requested slice is denied); Owner sessions receive all requested slices.
 * - Strips all sensitive/credential setting keys and base64 logo blobs before response.
 * - Fails closed with `fullRefreshRequired: true` whenever a cursor is invalid/corrupt,
 *   a required table is not yet installed, or incremental changes exceed the batch cap.
 */
import { readCleanOwnerCatalog } from '../db/m03-owner-catalog-read.js';
import { readOwnerPartiesDirectory } from '../db/m03-owner-parties-read.js';
import { hasStaffModulePermission } from '../auth/m04-staff-rbac-policy.js';

export const DELTA_SYNC_FORMAT = 'hisabiq-delta-sync-v1';
export const DELTA_SYNC_SLICES = Object.freeze([
  'products',
  'parties',
  'sales',
  'purchases',
  'bankAccounts',
  'expenses',
  'settings',
]);

const DELTA_SYNC_SLICE_SET = new Set(DELTA_SYNC_SLICES);
const ALLOWED_REQUEST_KEYS = new Set(['slices', 'cursors', 'limit']);
const DEFAULT_DELTA_LIMIT = 200;
const MAX_DELTA_LIMIT = 500;
const MAX_SETTINGS_ROWS = 256;
const LOGO_KEY = 'Invoice Logo Data URI';
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SENSITIVE_KEY_RE =
  /(?:^password$|^pin$|^otp$|^jwt$|^bearer$|^authorization$|password_?hash|pin_?hash|quick_?pin|passcode|session_?token|token_?hash|access_?token|refresh_?token|recovery_?code|master_?key|backup_?key|secret|api_?key|private_?key|cookie|credential|totp)/i;

const INCREMENTAL_CURSOR_RE = /^v1:([0-9]{1,16}):([0-9]{1,16})$/;
const HASH_CURSOR_RE = /^hash:([0-9a-f]{16})$/;

const SLICE_RBAC_MODULE = Object.freeze({
  products: 'products',
  parties: 'parties',
  sales: 'sales',
  purchases: 'purchases',
  bankAccounts: 'bank',
  expenses: 'expenses',
  settings: 'settings',
});

const DELETE_LOG_MODULE_KEYS = Object.freeze({
  sales: ['sale', 'sales', 'v2-sale', 'pos-sale'],
  purchases: ['purchase', 'purchases', 'v2-purchase'],
  expenses: ['expense', 'expenses'],
});

const encoder = new TextEncoder();

function paisaToTk(paisa) {
  const n = Number(paisa || 0);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n) / 100;
}

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

export function buildIncrementalCursor(updatedAtMs, sequence) {
  const ts = Number.isSafeInteger(updatedAtMs) && updatedAtMs >= 0 ? updatedAtMs : 0;
  const seq = Number.isSafeInteger(sequence) && sequence >= 0 ? sequence : 0;
  return `v1:${ts}:${seq}`;
}

export function parseDeltaCursor(raw) {
  if (typeof raw !== 'string') return { valid: false };
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 256) return { valid: false };

  const incMatch = INCREMENTAL_CURSOR_RE.exec(trimmed);
  if (incMatch) {
    const updatedAtMs = Number(incMatch[1]);
    const sequence = Number(incMatch[2]);
    if (
      Number.isSafeInteger(updatedAtMs) &&
      updatedAtMs >= 0 &&
      Number.isSafeInteger(sequence) &&
      sequence >= 0
    ) {
      return {
        valid: true,
        kind: 'incremental',
        updatedAtMs,
        sequence,
        raw: trimmed,
      };
    }
    return { valid: false };
  }

  const hashMatch = HASH_CURSOR_RE.exec(trimmed);
  if (hashMatch) {
    return {
      valid: true,
      kind: 'hash',
      hash: hashMatch[1],
      raw: trimmed,
    };
  }

  return { valid: false };
}

async function computeShortSha256Hex(value) {
  const json = JSON.stringify(value);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', encoder.encode(json));
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < 8; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function extractRawCursor(cursors, slice) {
  const map = asPlainObject(cursors);
  if (!map || !Object.hasOwn(map, slice)) return null;
  const entry = map[slice];
  if (entry === null || entry === undefined || entry === '') return null;
  if (typeof entry === 'string') return entry;
  if (asPlainObject(entry) && typeof entry.cursor === 'string') {
    return entry.cursor;
  }
  return '__invalid__';
}

function buildFullRefreshSlice(slice, reason, watermarkMs) {
  return {
    mode: 'full-refresh',
    cursor: null,
    watermarkMs,
    fullRefreshRequired: true,
    reason,
    upserts: slice === 'settings' ? {} : [],
    deletes: [],
  };
}

async function hasTable(db, name) {
  const row = await db
    .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
    .bind(name)
    .first();
  return row?.ok === 1;
}

async function readDeleteLogIds(db, slice, sinceMs, limit) {
  const moduleKeys = DELETE_LOG_MODULE_KEYS[slice];
  if (!moduleKeys || moduleKeys.length === 0) {
    return { ok: true, ids: [], maxCreatedAtMs: 0 };
  }
  if (!(await hasTable(db, 'owner_delete_log'))) {
    return { ok: true, ids: [], maxCreatedAtMs: 0 };
  }
  const placeholders = moduleKeys.map(() => '?').join(', ');
  const res = await db
    .prepare(
      `SELECT record_id, created_at_ms
       FROM owner_delete_log
       WHERE module_key IN (${placeholders}) AND created_at_ms > ?
       ORDER BY created_at_ms ASC, sequence ASC
       LIMIT ?`,
    )
    .bind(...moduleKeys, sinceMs, limit + 1)
    .all();
  const rows = Array.isArray(res?.results) ? res.results : [];
  if (rows.length > limit) {
    return { ok: false, reason: 'limit-exceeded', ids: [], maxCreatedAtMs: 0 };
  }
  const seen = new Set();
  let maxCreatedAtMs = 0;
  for (const r of rows) {
    const id = typeof r?.record_id === 'string' ? r.record_id.trim() : '';
    if (id) seen.add(id);
    const ts = Number(r?.created_at_ms || 0);
    if (Number.isSafeInteger(ts) && ts > maxCreatedAtMs) maxCreatedAtMs = ts;
  }
  return { ok: true, ids: Array.from(seen), maxCreatedAtMs };
}

async function readIncrementalTableSlice(db, {
  slice,
  tableName,
  selectSql,
  mapRow,
  rawCursor,
  limit,
  nowMs,
}) {
  if (!(await hasTable(db, tableName))) {
    return buildFullRefreshSlice(slice, 'table-unavailable', nowMs);
  }

  let parsedCursor = null;
  if (rawCursor !== null) {
    parsedCursor = parseDeltaCursor(rawCursor);
    if (!parsedCursor.valid || parsedCursor.kind !== 'incremental') {
      return buildFullRefreshSlice(slice, 'invalid-cursor', nowMs);
    }
  }

  const res = parsedCursor
    ? await db
        .prepare(
          `${selectSql}
           WHERE (updated_at_ms > ? OR (updated_at_ms = ? AND sequence > ?))
           ORDER BY updated_at_ms ASC, sequence ASC
           LIMIT ?`,
        )
        .bind(parsedCursor.updatedAtMs, parsedCursor.updatedAtMs, parsedCursor.sequence, limit + 1)
        .all()
    : await db
        .prepare(
          `${selectSql}
           ORDER BY updated_at_ms ASC, sequence ASC
           LIMIT ?`,
        )
        .bind(limit + 1)
        .all();

  const rows = Array.isArray(res?.results) ? res.results : [];
  if (rows.length > limit) {
    return buildFullRefreshSlice(slice, 'limit-exceeded', nowMs);
  }

  let deletes = [];
  let maxDeleteMs = 0;
  if (parsedCursor) {
    const delRes = await readDeleteLogIds(db, slice, parsedCursor.updatedAtMs, limit);
    if (!delRes.ok) {
      return buildFullRefreshSlice(slice, delRes.reason || 'limit-exceeded', nowMs);
    }
    deletes = delRes.ids;
    maxDeleteMs = delRes.maxCreatedAtMs;
  }

  const upserts = rows.map(mapRow);

  let nextUpdatedAtMs = parsedCursor ? parsedCursor.updatedAtMs : 0;
  let nextSequence = parsedCursor ? parsedCursor.sequence : 0;
  if (rows.length > 0) {
    const last = rows[rows.length - 1];
    nextUpdatedAtMs = Math.max(0, Math.trunc(Number(last.updated_at_ms || 0)));
    nextSequence = Math.max(0, Math.trunc(Number(last.sequence || 0)));
  }
  if (maxDeleteMs > nextUpdatedAtMs) {
    nextUpdatedAtMs = maxDeleteMs;
    nextSequence = 0;
  }

  const cursor = buildIncrementalCursor(nextUpdatedAtMs, nextSequence);
  const unchanged = Boolean(parsedCursor && upserts.length === 0 && deletes.length === 0);
  return {
    mode: unchanged ? 'unchanged' : 'incremental',
    cursor,
    watermarkMs: nextUpdatedAtMs,
    fullRefreshRequired: false,
    upserts,
    deletes,
  };
}

async function readHashSnapshotSlice(slice, { rawCursor, nowMs, loadPayload }) {
  let parsedCursor = null;
  if (rawCursor !== null) {
    parsedCursor = parseDeltaCursor(rawCursor);
    if (!parsedCursor.valid || parsedCursor.kind !== 'hash') {
      return buildFullRefreshSlice(slice, 'invalid-cursor', nowMs);
    }
  }

  const loaded = await loadPayload();
  if (!loaded.ok) {
    return buildFullRefreshSlice(slice, loaded.reason || 'table-unavailable', nowMs);
  }

  const hash = await computeShortSha256Hex(loaded.data);
  const cursor = `hash:${hash}`;
  if (parsedCursor && parsedCursor.hash === hash) {
    return {
      mode: 'unchanged',
      cursor,
      watermarkMs: nowMs,
      fullRefreshRequired: false,
      upserts: slice === 'settings' ? {} : [],
      deletes: [],
    };
  }

  return {
    mode: 'snapshot',
    cursor,
    watermarkMs: nowMs,
    fullRefreshRequired: false,
    upserts: loaded.data,
    deletes: [],
  };
}

/**
 * Executes a strictly read-only delta sync batch over a Shop D1 binding.
 * Never writes or mutates D1 schema or rows.
 */
export async function readOwnerDeltaSyncBatch(shopDb, {
  shopId,
  slices = DELTA_SYNC_SLICES,
  cursors = {},
  limit = DEFAULT_DELTA_LIMIT,
  nowMs = Date.now(),
  includeCustomers = false,
  withMvpStock = false,
} = {}) {
  if (!shopDb || typeof shopDb.prepare !== 'function') {
    throw new Error('Valid Shop D1 binding is required for delta sync');
  }
  if (typeof shopId !== 'string' || !shopId.trim()) {
    throw new Error('Valid shopId is required for delta sync');
  }

  const generatedAtMs = Number.isSafeInteger(nowMs) && nowMs > 0 ? nowMs : Date.now();
  const safeLimit =
    Number.isSafeInteger(limit) && limit >= 1 && limit <= MAX_DELTA_LIMIT
      ? limit
      : DEFAULT_DELTA_LIMIT;

  // Respect explicit empty `slices: []` fail-closed (never expand to all slices!)
  const requestedSlices = Array.isArray(slices)
    ? slices.filter((s) => DELTA_SYNC_SLICE_SET.has(s))
    : [...DELTA_SYNC_SLICES];

  const sliceResults = {};
  const nextCursors = [];
  let fullRefreshRequired = false;

  for (const slice of requestedSlices) {
    const rawCursor = extractRawCursor(cursors, slice);
    let result;

    if (slice === 'sales') {
      result = await readIncrementalTableSlice(shopDb, {
        slice,
        tableName: 'owner_v2_sales',
        selectSql: `
          SELECT sequence, invoice_id, sale_date, customer_id, customer_name,
                 total_paisa, paid_paisa, due_paisa, status, updated_at_ms
          FROM owner_v2_sales
        `,
        mapRow: (r) => ({
          invoiceId: String(r.invoice_id || ''),
          date: String(r.sale_date || ''),
          partyId: String(r.customer_id || ''),
          partyName: String(r.customer_name || ''),
          total: paisaToTk(r.total_paisa),
          paid: paisaToTk(r.paid_paisa),
          due: paisaToTk(r.due_paisa),
          status: String(r.status || 'Posted'),
          updatedAtMs: Math.trunc(Number(r.updated_at_ms || 0)),
        }),
        rawCursor,
        limit: safeLimit,
        nowMs: generatedAtMs,
      });
    } else if (slice === 'purchases') {
      result = await readIncrementalTableSlice(shopDb, {
        slice,
        tableName: 'owner_v2_purchases',
        selectSql: `
          SELECT sequence, purchase_id, purchase_date, supplier_id, supplier_name,
                 total_paisa, paid_paisa, due_paisa, status, updated_at_ms
          FROM owner_v2_purchases
        `,
        mapRow: (r) => ({
          purchaseId: String(r.purchase_id || ''),
          date: String(r.purchase_date || ''),
          supplierId: String(r.supplier_id || ''),
          supplierName: String(r.supplier_name || ''),
          total: paisaToTk(r.total_paisa),
          paid: paisaToTk(r.paid_paisa),
          due: paisaToTk(r.due_paisa),
          status: String(r.status || 'Posted'),
          updatedAtMs: Math.trunc(Number(r.updated_at_ms || 0)),
        }),
        rawCursor,
        limit: safeLimit,
        nowMs: generatedAtMs,
      });
    } else if (slice === 'expenses') {
      result = await readIncrementalTableSlice(shopDb, {
        slice,
        tableName: 'owner_expenses',
        selectSql: `
          SELECT sequence, expense_id, expense_date, category_name,
                 amount_paisa, status, updated_at_ms
          FROM owner_expenses
        `,
        mapRow: (r) => ({
          expenseId: String(r.expense_id || ''),
          date: String(r.expense_date || ''),
          category: String(r.category_name || ''),
          amount: paisaToTk(r.amount_paisa),
          status: String(r.status || 'Active'),
          updatedAtMs: Math.trunc(Number(r.updated_at_ms || 0)),
        }),
        rawCursor,
        limit: safeLimit,
        nowMs: generatedAtMs,
      });
    } else if (slice === 'bankAccounts') {
      result = await readHashSnapshotSlice(slice, {
        rawCursor,
        nowMs: generatedAtMs,
        loadPayload: async () => {
          if (!(await hasTable(shopDb, 'owner_bank_accounts'))) {
            return { ok: false, reason: 'table-unavailable' };
          }
          const res = await shopDb
            .prepare(
              `SELECT account_id, account_name, account_type, current_balance_paisa, status
               FROM owner_bank_accounts
               ORDER BY sequence ASC
               LIMIT 501`,
            )
            .all();
          const rows = Array.isArray(res?.results) ? res.results : [];
          if (rows.length > 500) {
            return { ok: false, reason: 'limit-exceeded' };
          }
          return {
            ok: true,
            data: rows.map((r) => ({
              id: String(r.account_id || ''),
              name: String(r.account_name || ''),
              type: String(r.account_type || 'Bank'),
              balance: paisaToTk(r.current_balance_paisa),
              status: String(r.status || 'Active'),
            })),
          };
        },
      });
    } else if (slice === 'products') {
      result = await readHashSnapshotSlice(slice, {
        rawCursor,
        nowMs: generatedAtMs,
        loadPayload: async () => {
          if (!(await hasTable(shopDb, 'products'))) {
            return { ok: false, reason: 'table-unavailable' };
          }
          try {
            const hasStockTable = withMvpStock && (await hasTable(shopDb, 'owner_mvp_product_stock'));
            const catalog = await readCleanOwnerCatalog(shopDb, { withMvpStock: hasStockTable });
            const items = Array.isArray(catalog?.data) ? catalog.data : [];
            return {
              ok: true,
              data: items.map((p) => ({
                id: String(p.productId || ''),
                name: String(p.name || ''),
                sku: String(p.barcode || ''),
                category: String(p.category || ''),
                unit: String(p.unit || ''),
                stock: Number(p.stock || 0),
                reorderLevel: Number(p.minStock || 0),
                purchasePrice: Number(p.savedPurchasePrice || 0),
                sellingPrice: Number(p.listedPrice || 0),
                status: String(p.status || 'Active'),
              })),
            };
          } catch {
            return { ok: false, reason: 'table-unavailable' };
          }
        },
      });
    } else if (slice === 'parties') {
      result = await readHashSnapshotSlice(slice, {
        rawCursor,
        nowMs: generatedAtMs,
        loadPayload: async () => {
          if (
            !(await hasTable(shopDb, 'parties')) ||
            !(await hasTable(shopDb, 'owner_supplier_master'))
          ) {
            return { ok: false, reason: 'table-unavailable' };
          }
          try {
            const dir = await readOwnerPartiesDirectory(shopDb, { includeCustomers });
            const list = Array.isArray(dir?.parties) ? dir.parties : [];
            return {
              ok: true,
              data: list.map((p) => {
                let receivablePaisa = 0;
                let payablePaisa = 0;
                for (const rb of Array.isArray(p.roleBalances) ? p.roleBalances : []) {
                  receivablePaisa += Number(rb?.receivablePaisa || 0);
                  payablePaisa += Number(rb?.payablePaisa || 0);
                }
                const roles = Array.isArray(p.roles) && p.roles.length > 0 ? p.roles : ['Customer'];
                return {
                  id: String(p.partyId || ''),
                  name: String(p.displayName || ''),
                  phone: String(p.phone || ''),
                  role: String(roles[0] || 'Customer'),
                  roles,
                  receivable: paisaToTk(receivablePaisa),
                  payable: paisaToTk(payablePaisa),
                  status: String(p.status || 'Active'),
                };
              }),
            };
          } catch {
            return { ok: false, reason: 'table-unavailable' };
          }
        },
      });
    } else if (slice === 'settings') {
      result = await readHashSnapshotSlice(slice, {
        rawCursor,
        nowMs: generatedAtMs,
        loadPayload: async () => {
          if (!(await hasTable(shopDb, 'settings'))) {
            return { ok: false, reason: 'table-unavailable' };
          }
          const res = await shopDb
            .prepare('SELECT key, value FROM settings ORDER BY key ASC LIMIT ?')
            .bind(MAX_SETTINGS_ROWS + 1)
            .all();
          const rows = Array.isArray(res?.results) ? res.results : [];
          if (rows.length > MAX_SETTINGS_ROWS) {
            return { ok: false, reason: 'limit-exceeded' };
          }
          const clean = {};
          for (const row of rows) {
            const k = typeof row?.key === 'string' ? row.key : '';
            if (!k || k === LOGO_KEY || FORBIDDEN_KEYS.has(k) || SENSITIVE_KEY_RE.test(k)) {
              continue;
            }
            clean[k] = typeof row.value === 'string' ? row.value : String(row.value ?? '');
          }
          return { ok: true, data: clean };
        },
      });
    }

    sliceResults[slice] = result;
    if (result.fullRefreshRequired) {
      fullRefreshRequired = true;
    } else if (typeof result.cursor === 'string' && result.cursor) {
      nextCursors.push({
        slice,
        cursor: result.cursor,
        watermarkMs: result.watermarkMs,
      });
    }
  }

  return {
    format: DELTA_SYNC_FORMAT,
    shopId,
    generatedAtMs,
    fullRefreshRequired,
    slices: sliceResults,
    cursors: nextCursors,
  };
}

export function registerOwnerDeltaSyncRoutes(
  app,
  { protectLogin, limitBody, currentOwnerContext } = {},
) {
  if (
    typeof app?.post !== 'function' ||
    typeof protectLogin !== 'function' ||
    typeof limitBody !== 'function' ||
    typeof currentOwnerContext !== 'function'
  ) {
    throw new TypeError('Trusted M03 Owner route integration required');
  }

  const enabled = (c) =>
    c.env?.OWNER_DELTA_SYNC_ENABLED === 'true' &&
    c.env?.OWNER_WRITE_GRANTS_ENABLED === 'true';

  async function readOptionalJsonBody(c) {
    const contentType = c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() ?? '';
    if (!contentType) return {};
    if (contentType !== 'application/json') return null;
    try {
      const text = await c.req.text();
      if (!text.trim()) return {};
      const parsed = JSON.parse(text);
      return asPlainObject(parsed);
    } catch {
      return null;
    }
  }

  app.post('/api/owner/sync/delta', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    if (new URL(c.req.url).search) {
      return c.json({ success: false, message: 'Query parameters are unsupported.' }, 400);
    }

    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope?.shopId || !ctx.scope?.shopDb) {
      return c.json({ success: false, message: 'Owner session required.' }, 401);
    }
    if (ctx.isStaff === true && ctx.staffSession?.authenticated !== true) {
      return c.json({ success: false, message: 'Verified staff session required.' }, 403);
    }

    const body = await readOptionalJsonBody(c);
    if (body === null) {
      return c.json({ success: false, message: 'Invalid delta sync JSON.' }, 400);
    }

    for (const key of Object.keys(body)) {
      if (!ALLOWED_REQUEST_KEYS.has(key)) {
        return c.json({ success: false, message: `Unsupported delta sync field: ${key}` }, 400);
      }
    }

    let requestedSlices = [...DELTA_SYNC_SLICES];
    if (body.slices !== undefined) {
      if (
        !Array.isArray(body.slices) ||
        body.slices.length === 0 ||
        body.slices.length > DELTA_SYNC_SLICES.length
      ) {
        return c.json({ success: false, message: 'Invalid delta sync slices list.' }, 400);
      }
      const dedup = [];
      const seen = new Set();
      for (const s of body.slices) {
        if (typeof s !== 'string' || !DELTA_SYNC_SLICE_SET.has(s)) {
          return c.json({ success: false, message: `Unsupported delta sync slice: ${String(s)}` }, 400);
        }
        if (!seen.has(s)) {
          seen.add(s);
          dedup.push(s);
        }
      }
      requestedSlices = dedup;
    }

    let cursors = {};
    if (body.cursors !== undefined) {
      const rawCursors = asPlainObject(body.cursors);
      if (!rawCursors) {
        return c.json({ success: false, message: 'Invalid delta sync cursors map.' }, 400);
      }
      for (const [k, v] of Object.entries(rawCursors)) {
        if (!DELTA_SYNC_SLICE_SET.has(k)) {
          return c.json({ success: false, message: `Unsupported delta sync cursor slice: ${k}` }, 400);
        }
        if (v !== null && v !== undefined) {
          if (typeof v === 'string') {
            if (v.length > 256) {
              return c.json({ success: false, message: `Delta sync cursor too long for ${k}.` }, 400);
            }
          } else if (asPlainObject(v) && typeof v.cursor === 'string' && v.cursor.length <= 256) {
            // Valid object cursor form
          } else {
            return c.json({ success: false, message: `Invalid delta sync cursor value for ${k}.` }, 400);
          }
        }
      }
      cursors = rawCursors;
    }

    let limit = DEFAULT_DELTA_LIMIT;
    if (body.limit !== undefined) {
      if (!Number.isSafeInteger(body.limit) || body.limit < 1 || body.limit > MAX_DELTA_LIMIT) {
        return c.json(
          { success: false, message: `Delta sync limit must be between 1 and ${MAX_DELTA_LIMIT}.` },
          400,
        );
      }
      limit = body.limit;
    }

    // Per-slice Staff RBAC enforcement (Owner sessions get all requested slices)
    const allowedSlices = [];
    const deniedSlices = [];
    for (const slice of requestedSlices) {
      if (ctx.isStaff === true) {
        const mod = SLICE_RBAC_MODULE[slice];
        if (!hasStaffModulePermission(ctx.staffSession, mod, 'view')) {
          deniedSlices.push(slice);
          continue;
        }
      }
      allowedSlices.push(slice);
    }

    if (allowedSlices.length === 0) {
      return c.json(
        {
          success: true,
          data: {
            format: DELTA_SYNC_FORMAT,
            shopId: ctx.scope.shopId,
            generatedAtMs: Date.now(),
            fullRefreshRequired: false,
            slices: {},
            cursors: [],
            deniedSlices,
          },
        },
        200,
      );
    }

    try {
      const data = await readOwnerDeltaSyncBatch(ctx.scope.shopDb, {
        shopId: ctx.scope.shopId,
        slices: allowedSlices,
        cursors,
        limit,
        includeCustomers: c.env?.OWNER_CUSTOMERS_ENABLED === 'true',
        withMvpStock: c.env?.OWNER_MVP_PURCHASE_ENABLED === 'true',
      });
      return c.json(
        {
          success: true,
          data: {
            ...data,
            deniedSlices,
          },
        },
        200,
      );
    } catch {
      return c.json({ success: false, message: 'Delta sync unavailable.' }, 503);
    }
  });
}
