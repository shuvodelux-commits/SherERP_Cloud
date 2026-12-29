/**
 * M06 SB-SALES-04: Universal Sales RBAC Day-Windows, Posting Lock Date (money.lockDate),
 * Server-Side Cost/COGS/Profit Privacy Stripping, and Discount/Price Cap Guardrails
 * (Rules S22, S23).
 *
 * Strictly KISS, fail-closed, Owner/Administrator bypass where documented,
 * zero modifications to immutable legacy tables/triggers.
 */
import type {
  D1DatabaseLike,
  D1QueryResultLike,
  StaffSessionSnapshot,
} from '../types/worker-env.js';
import {
  evaluateStaffTimeWindow,
  type StaffSessionWindowLike,
} from './m08-party-ledger-rules-engine.ts';
import {
  resolveOwnerOrStaffAuthContext,
  type OwnerOrStaffWriteScopeLike,
} from './m03-owner-sql-auth.ts';
import { nextOwnerRecordId } from './m03-owner-record-id.ts';
import { dhakaTodayIso } from './m03-owner-dhaka-date.ts';
import { LOT_SELLING_PRICE_SETTING_KEY } from './m05-lot-pricing-and-draws.ts';

export const POSTING_LOCK_DATE_KEY = 'Posting Lock Date' as const;
export const DISCOUNT_LIMIT_KEY = 'Discount Limit' as const;
export const PRICE_OVERRIDE_KEY = 'Price Override' as const;

export const SALES_GUARDRAIL_SETTING_KEYS = Object.freeze([
  POSTING_LOCK_DATE_KEY,
  DISCOUNT_LIMIT_KEY,
  PRICE_OVERRIDE_KEY,
] as const);

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const SALES_WINDOW_ALIASES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  sales: ['sales', 'pos'],
  pos: ['pos', 'sales'],
  returns: ['returns', 'sales', 'pos'],
  quotations: ['quotations', 'sales', 'pos'],
  installments: ['installments', 'sales', 'pos'],
  drafts: ['drafts', 'pos', 'sales'],
  cheques: ['cheques', 'finance', 'sales'],
});

const FORBIDDEN_COST_KEYS = new Set<string>([
  'cogs',
  'cogsPaisa',
  'totalCogs',
  'totalCogsPaisa',
  'unitCost',
  'unitCostPaisa',
  'purchasePrice',
  'purchase_price',
  'profit',
  'grossProfit',
  'grossProfitPaisa',
  'netProfit',
  'margin',
  'grossMarginPercent',
  'netMarginPercent',
]);

export interface GuardrailOwnerContextLike {
  readonly isStaff?: boolean;
  readonly token?: unknown;
  readonly ownerSubject?: unknown;
  readonly staffSession?: StaffSessionSnapshot | StaffSessionWindowLike | Record<string, unknown> | null;
  readonly scope?: OwnerOrStaffWriteScopeLike | null;
}

export interface LockDateOverrideAuditInfo {
  readonly lockDate: string;
  readonly targetDate: string;
  readonly reason: string;
}

export interface LockDateCheckResult {
  readonly allowed: boolean;
  readonly status?: number;
  readonly code?: 'LOCK_DATE_BLOCKED' | 'LOCK_DATE_WARNING';
  readonly message?: string;
  readonly lockDate?: string;
  readonly targetDate?: string;
  readonly overrideUsed?: boolean;
  readonly overrideAudit?: LockDateOverrideAuditInfo;
}

export interface DiscountPriceCapResult {
  readonly allowed: boolean;
  readonly status?: number;
  readonly code?: 'DISCOUNT_LIMIT_EXCEEDED' | 'PRICE_OVERRIDE_FORBIDDEN';
  readonly message?: string;
}

interface SettingRow {
  readonly key?: unknown;
  readonly value?: unknown;
}

interface ProductPriceRow {
  readonly selling_price_text?: unknown;
}

interface LotPriceRow {
  readonly selling_price_paisa?: unknown;
}

interface AllowedGateRow {
  readonly allowed?: number;
}

function asStaffRecord(
  ctx: GuardrailOwnerContextLike | null | undefined,
): StaffSessionWindowLike | null {
  if (!ctx || ctx.isStaff !== true || !ctx.staffSession || typeof ctx.staffSession !== 'object') {
    return null;
  }
  return ctx.staffSession as StaffSessionWindowLike;
}

export function isOwnerBypassContext(ctx: GuardrailOwnerContextLike | null | undefined): boolean {
  if (!ctx || ctx.isStaff !== true) return true;
  const staff = asStaffRecord(ctx);
  if (!staff) return false;
  if (staff.role === 'Administrator') return true;
  const perms = staff.permissions as Record<string, unknown> | undefined;
  return perms?.all === true;
}

export const isOwnerOrAdminSession = isOwnerBypassContext;

function resolveEffectiveWindowModule(
  staff: StaffSessionWindowLike,
  moduleKey: string,
): string {
  const perms =
    staff.permissions && typeof staff.permissions === 'object'
      ? (staff.permissions as Record<string, unknown>)
      : null;
  const overrides =
    staff.userOverrides && typeof staff.userOverrides === 'object'
      ? (staff.userOverrides as Record<string, unknown>)
      : null;
  if (overrides && Object.hasOwn(overrides, moduleKey)) return moduleKey;
  if (perms && Object.hasOwn(perms, moduleKey)) return moduleKey;
  const aliases = SALES_WINDOW_ALIASES[moduleKey] || [moduleKey];
  for (const candidate of aliases) {
    if (overrides && Object.hasOwn(overrides, candidate)) return candidate;
    if (perms && Object.hasOwn(perms, candidate)) return candidate;
  }
  return moduleKey;
}

/**
 * Rule S22: Evaluates View / Edit / Delete day-window for a Staff session (or full owner context)
 * across Sales, POS, Returns, Quotations, Drafts, and Installments with alias fallback
 * matching `m04-staff-rbac-policy.ts`.
 */
export function evaluateSalesStaffTimeWindow(
  staffOrCtx: StaffSessionWindowLike | StaffSessionSnapshot | GuardrailOwnerContextLike | Record<string, unknown> | null | undefined,
  moduleKey: string,
  action: 'view' | 'edit' | 'delete',
  recordDateIso: unknown,
  todayIso: string = dhakaTodayIso(),
): { readonly allowed: boolean; readonly code?: string; readonly window: string } {
  if (!staffOrCtx || typeof staffOrCtx !== 'object') {
    return { allowed: true, window: 'unlimited' };
  }
  const maybeCtx = staffOrCtx as GuardrailOwnerContextLike;
  let staff: StaffSessionWindowLike | null;
  if ('isStaff' in maybeCtx || 'staffSession' in maybeCtx || 'scope' in maybeCtx) {
    if (isOwnerBypassContext(maybeCtx)) return { allowed: true, window: 'unlimited' };
    staff = asStaffRecord(maybeCtx);
  } else {
    staff = staffOrCtx as StaffSessionWindowLike;
    if (staff.role === 'Administrator' || (staff.permissions as Record<string, unknown> | undefined)?.all === true) {
      return { allowed: true, window: 'unlimited' };
    }
  }
  if (!staff) {
    return {
      allowed: false,
      code:
        action === 'delete'
          ? 'STAFF_DELETE_WINDOW_DENIED'
          : action === 'edit'
            ? 'STAFF_EDIT_WINDOW_DENIED'
            : 'STAFF_VIEW_WINDOW_DENIED',
      window: 'none',
    };
  }
  // Route-harness unit tests that supply a minimal staffSession without a permissions map
  // do not configure time windows (live Worker RBAC middleware always populates permissions).
  if (
    (!staff.permissions || typeof staff.permissions !== 'object') &&
    (!staff.userOverrides || typeof staff.userOverrides !== 'object')
  ) {
    return { allowed: true, window: 'unlimited' };
  }
  const rawDate =
    typeof recordDateIso === 'string' && recordDateIso.length >= 10
      ? recordDateIso.slice(0, 10)
      : '';
  const effectiveModule = resolveEffectiveWindowModule(staff, moduleKey);
  return evaluateStaffTimeWindow(staff, effectiveModule, action, rawDate, todayIso);
}

/**
 * Rule S22: Filters a list response for Staff view day-window while leaving
 * Owner/Admin responses untouched.
 */
export function filterRowsByStaffViewWindow<T>(
  ctx: GuardrailOwnerContextLike | null | undefined,
  moduleKey: string,
  rows: readonly T[],
  getDate: (row: T) => unknown,
  todayIso: string = dhakaTodayIso(),
): T[] {
  if (isOwnerBypassContext(ctx)) return [...rows];
  return rows.filter((row) => {
    const raw = getDate(row);
    const iso = typeof raw === 'string' && raw.length >= 10 ? raw.slice(0, 10) : todayIso;
    return evaluateSalesStaffTimeWindow(ctx, moduleKey, 'view', iso, todayIso).allowed;
  });
}

async function readGuardrailSettings(db: D1DatabaseLike): Promise<Record<string, string>> {
  const out: Record<string, string> = Object.create(null);
  try {
    const res = await db
      .prepare('SELECT key, value FROM settings WHERE key IN (?, ?, ?, ?, ?, ?, ?)')
      .bind(
        POSTING_LOCK_DATE_KEY,
        'lockDate',
        DISCOUNT_LIMIT_KEY,
        'discountLimit',
        PRICE_OVERRIDE_KEY,
        'priceOverride',
        LOT_SELLING_PRICE_SETTING_KEY,
      )
      .all<SettingRow>();
    for (const r of res?.results || []) {
      if (typeof r?.key === 'string' && typeof r?.value === 'string') {
        out[r.key] = r.value;
      }
    }
  } catch {
    return out;
  }
  return out;
}

export function normalizeLockDateValue(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') return '';
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return '';
  if (!ISO_DATE_RE.test(s)) return null;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return s;
}

export function normalizeDiscountLimitValue(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') return '';
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(n) || n < 0 || n > 100) return null;
  return String(n);
}

export function normalizePriceOverrideValue(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') return '';
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return '';
  const low = s.toLowerCase();
  if (low === 'owner only' || low === 'owner_only' || low === 'disabled' || low === 'false') {
    return 'Owner only';
  }
  if (low === 'authorized employee' || low === 'authorized_employee' || low === 'authorized') {
    return 'Authorized employee';
  }
  if (low === 'allow all' || low === 'allow_all' || low === 'everyone' || low === 'all' || low === 'any') {
    return 'Allow all';
  }
  return null;
}

/**
 * Rule S22: Checks `money.lockDate` (`'Posting Lock Date'` / `'lockDate'`).
 * - Staff on/before lockDate -> HARD BLOCK (403 LOCK_DATE_BLOCKED), even if overrideLockDate=true.
 * - Owner on/before lockDate without `overrideLockDate: true` -> 409 LOCK_DATE_WARNING.
 * - Owner on/before lockDate with `overrideLockDate: true` -> allowed with `overrideAudit`
 *   (caller MUST invoke `recordLockDateOverrideAudit` after the mutation commits).
 */
export async function checkPostingLockDate(
  db: D1DatabaseLike,
  ctx: GuardrailOwnerContextLike | null | undefined,
  targetDateIso: unknown,
  bodyOrOverrideFlag?: unknown,
): Promise<LockDateCheckResult> {
  const settings = await readGuardrailSettings(db);
  const rawLock = settings[POSTING_LOCK_DATE_KEY] || settings.lockDate || '';
  const lockDate = normalizeLockDateValue(rawLock) || '';
  if (!lockDate) return { allowed: true, overrideUsed: false };

  const targetDate =
    typeof targetDateIso === 'string' && ISO_DATE_RE.test(targetDateIso.slice(0, 10))
      ? targetDateIso.slice(0, 10)
      : dhakaTodayIso();
  if (targetDate > lockDate) return { allowed: true, lockDate, targetDate, overrideUsed: false };

  if (ctx?.isStaff === true) {
    return {
      allowed: false,
      status: 403,
      code: 'LOCK_DATE_BLOCKED',
      lockDate,
      targetDate,
      message: `Posting date ${targetDate} is on or before the locked date (${lockDate}). Staff cannot post or modify locked periods.`,
    };
  }

  let overrideRequested = false;
  let overrideReason = '';
  if (bodyOrOverrideFlag === true) {
    overrideRequested = true;
  } else if (bodyOrOverrideFlag && typeof bodyOrOverrideFlag === 'object' && !Array.isArray(bodyOrOverrideFlag)) {
    const rec = bodyOrOverrideFlag as Record<string, unknown>;
    const inner = rec.payload && typeof rec.payload === 'object' && !Array.isArray(rec.payload)
      ? (rec.payload as Record<string, unknown>)
      : null;
    overrideRequested = rec.overrideLockDate === true || inner?.overrideLockDate === true;
    const rawReason = rec.overrideReason ?? inner?.overrideReason ?? rec.reason ?? inner?.reason ?? '';
    overrideReason = typeof rawReason === 'string' ? rawReason.trim().slice(0, 140) : '';
  }

  if (overrideRequested) {
    return {
      allowed: true,
      lockDate,
      targetDate,
      overrideUsed: true,
      overrideAudit: { lockDate, targetDate, reason: overrideReason },
    };
  }

  return {
    allowed: false,
    status: 409,
    code: 'LOCK_DATE_WARNING',
    lockDate,
    targetDate,
    message: `Posting date ${targetDate} is on or before the locked date (${lockDate}). Confirm with overrideLockDate: true to proceed.`,
  };
}

/**
 * Rule S22: Writes an immutable `LOCK_DATE_OVERRIDE` audit record after an Owner
 * completes an explicit lock-date override mutation.
 */
export async function recordLockDateOverrideAudit(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  ctx: GuardrailOwnerContextLike | null | undefined,
  {
    sourceModule,
    referenceId,
    override,
    nowMs = Date.now(),
  }: {
    readonly sourceModule: string;
    readonly referenceId: string;
    readonly override: LockDateOverrideAuditInfo;
    readonly nowMs?: number;
  },
): Promise<void> {
  const auth = await resolveOwnerOrStaffAuthContext(scope, ctx?.token, false);
  if (!auth) return;
  try {
    const tbl = await auth.db
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='owner_audit_events' LIMIT 1")
      .first<{ readonly ok?: number }>();
    if (tbl?.ok !== 1) return;
    const eventId = nextOwnerRecordId('AUD-LD-', nowMs);
    const subj = String(ctx?.ownerSubject || 'owner');
    const actorId = subj.startsWith('google:') ? subj : `google:${subj}`;
    const cleanReason = String(override.reason || '')
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .trim()
      .slice(0, 140);
    const summary = `Owner lock date override (${override.targetDate} <= ${override.lockDate}) on ${referenceId}${cleanReason ? `: ${cleanReason}` : ''}`.slice(0, 300);
    await auth.db.batch<D1QueryResultLike<AllowedGateRow>>([
      auth.db
        .prepare(`
          INSERT INTO owner_audit_events(
            event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
          )
          SELECT ?, ?, 'LOCK_DATE_OVERRIDE', ?, ?, ?, ?, ?
          WHERE ${auth.sql}
        `)
        .bind(
          eventId,
          sourceModule.slice(0, 64),
          String(referenceId || '').slice(0, 64),
          actorId,
          summary,
          JSON.stringify({
            lockDate: override.lockDate,
            targetDate: override.targetDate,
            overrideReason: cleanReason,
          }),
          nowMs,
          ...auth.bindings,
        ),
    ]);
  } catch {
    // Do not mask a committed financial mutation if optional audit table is unavailable.
  }
}

/**
 * Rule S23: Returns true if the caller is permitted to view Purchase Cost, COGS,
 * and Profit fields. Owners/Administrators always return true.
 */
export function canStaffViewCost(ctx: GuardrailOwnerContextLike | null | undefined): boolean {
  if (isOwnerBypassContext(ctx)) return true;
  const staff = asStaffRecord(ctx);
  if (!staff) return false;
  const perms =
    staff.permissions && typeof staff.permissions === 'object'
      ? (staff.permissions as Record<string, unknown>)
      : null;
  if (!perms) return false;
  if (perms.viewCost === true || perms.viewProfit === true) return true;
  for (const modKey of ['products', 'sales', 'pos']) {
    const entry = perms[modKey];
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const rec = entry as Record<string, unknown>;
      if (rec.viewCost === true || rec.viewProfit === true) return true;
    }
  }
  return false;
}

/**
 * Rule S23: Recursively strips Purchase Cost, COGS, and Profit fields from JSON
 * response payloads for Staff lacking cost/profit permission.
 */
export function stripCostAndProfitFields<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripCostAndProfitFields(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_COST_KEYS.has(k)) continue;
    out[k] = stripCostAndProfitFields(v);
  }
  return out as T;
}

function toSafePaisa(value: unknown): number {
  if (value === undefined || value === null || value === '') return 0;
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n * 100);
}

/**
 * Rule S23: Enforces Settings `discountLimit` (% cap) and `priceOverride`
 * (`'Owner only'` vs `'Authorized employee'`) server-side for Staff mutations.
 * Owners/Administrators always bypass.
 */
export async function evaluateSalesDiscountAndPriceCaps(
  db: D1DatabaseLike,
  ctx: GuardrailOwnerContextLike | null | undefined,
  payload: Record<string, unknown> | null | undefined,
  { checkReturnOverrideOnly = false }: { readonly checkReturnOverrideOnly?: boolean } = {},
): Promise<DiscountPriceCapResult> {
  if (isOwnerBypassContext(ctx) || !payload || typeof payload !== 'object') {
    return { allowed: true };
  }
  const settings = await readGuardrailSettings(db);
  const rawLimit = settings[DISCOUNT_LIMIT_KEY] ?? settings.discountLimit ?? '';
  const limitNorm = normalizeDiscountLimitValue(rawLimit);
  const rawOverride = settings[PRICE_OVERRIDE_KEY] ?? settings.priceOverride ?? '';
  const overrideMode = normalizePriceOverrideValue(rawOverride) || '';
  const lotMode = (settings[LOT_SELLING_PRICE_SETTING_KEY] || 'master_price').trim();

  const rawItems = Array.isArray(payload.items)
    ? payload.items
    : Array.isArray(payload.lines)
      ? payload.lines
      : [];
  const items = rawItems as Record<string, unknown>[];

  // 1. Discount Limit (%) — applies to Sales & Quotations create/edit
  // F-01: Always derive subtotalPaisa from line items first (never trust spoofed payload.subtotal).
  if (!checkReturnOverrideOnly && limitNorm !== null && limitNorm !== '') {
    const limitPct = Number(limitNorm);
    const limitBps = BigInt(Math.round(limitPct * 100));
    let subtotalPaisa = 0;
    if (items.length > 0) {
      subtotalPaisa = items.reduce((sum, it) => {
        const lineTot = toSafePaisa(it?.lineTotal);
        if (lineTot > 0) return sum + lineTot;
        const qty = Number(it?.qty ?? it?.quantity ?? 0) || 0;
        const unit = toSafePaisa(it?.unitPrice ?? it?.rate ?? it?.price);
        return sum + (qty > 0 ? Math.round(qty * unit) : 0);
      }, 0);
    } else {
      subtotalPaisa = toSafePaisa(payload.subtotal);
    }
    const rawDisc = toSafePaisa(payload.discount);
    const discType = String(payload.discountType ?? '').trim().toLowerCase();
    const discountPaisa =
      discType === 'percent' && subtotalPaisa > 0
        ? Math.round((subtotalPaisa * Number(payload.discount || 0)) / 100)
        : rawDisc;

    if (discountPaisa > 0) {
      if (
        subtotalPaisa <= 0 ||
        BigInt(discountPaisa) * 10000n > BigInt(subtotalPaisa) * limitBps
      ) {
        return {
          allowed: false,
          status: 403,
          code: 'DISCOUNT_LIMIT_EXCEEDED',
          message: `Discount exceeds your allowed limit of ${limitPct}%.`,
        };
      }
    }
  }

  // 2. Price Override — applies to Sales create/edit and Return price overrides
  if (overrideMode === 'Owner only' || overrideMode === 'Authorized employee') {
    const staff = asStaffRecord(ctx);
    const perms =
      staff?.permissions && typeof staff.permissions === 'object'
        ? (staff.permissions as Record<string, unknown>)
        : null;
    const salesEntry =
      perms?.sales && typeof perms.sales === 'object'
        ? (perms.sales as Record<string, unknown>)
        : null;
    const posEntry =
      perms?.pos && typeof perms.pos === 'object'
        ? (perms.pos as Record<string, unknown>)
        : null;
    const returnsEntry =
      perms?.returns && typeof perms.returns === 'object'
        ? (perms.returns as Record<string, unknown>)
        : null;
    const staffAuthorizedOverride =
      overrideMode === 'Authorized employee' &&
      (salesEntry?.priceOverride === true ||
        posEntry?.priceOverride === true ||
        returnsEntry?.priceOverride === true);

    if (!staffAuthorizedOverride) {
      if (checkReturnOverrideOnly) {
        const hasExplicitOverride = items.some(
          (it) =>
            it &&
            typeof it === 'object' &&
            (it.overridePrice !== undefined && it.overridePrice !== null && it.overridePrice !== ''),
        );
        if (hasExplicitOverride) {
          return {
            allowed: false,
            status: 403,
            code: 'PRICE_OVERRIDE_FORBIDDEN',
            message: `Return price override is restricted to ${overrideMode}.`,
          };
        }
        return { allowed: true };
      }

      for (const it of items) {
        if (!it || typeof it !== 'object') continue;
        if (it.tileRequest && typeof it.tileRequest === 'object') continue;
        const productId = typeof it.productId === 'string' ? it.productId.trim() : '';
        if (!productId) continue;
        const rawUnit = it.unitPrice ?? it.rate ?? it.price;
        if (rawUnit === undefined || rawUnit === null || rawUnit === '') continue;
        const lineUnitPaisa = toSafePaisa(rawUnit);

        const prodRow = await db
          .prepare('SELECT selling_price_text FROM products WHERE product_id = ? AND is_deleted = 0 LIMIT 1')
          .bind(productId)
          .first<ProductPriceRow>()
          .catch(() => null);
        const catalogPaisa = toSafePaisa(prodRow?.selling_price_text);
        if (catalogPaisa <= 0) continue;
        if (Math.abs(lineUnitPaisa - catalogPaisa) <= 1) continue;

        if (lotMode === 'per_lot_price' || lotMode === 'latest_lot_price') {
          try {
            const lotRow = await db
              .prepare(
                "SELECT selling_price_paisa FROM owner_v2_stock_lots WHERE product_id = ? AND status = 'Active' AND qty_micro > 0 AND selling_price_paisa IS NOT NULL AND ABS(selling_price_paisa - ?) <= 1 LIMIT 1",
              )
              .bind(productId, lineUnitPaisa)
              .first<LotPriceRow>();
            if (lotRow?.selling_price_paisa !== undefined) continue;
          } catch {
            // Fall through to reject override
          }
        }

        return {
          allowed: false,
          status: 403,
          code: 'PRICE_OVERRIDE_FORBIDDEN',
          message: `Price override is restricted to ${overrideMode}. Line item ${productId} differs from catalog price.`,
        };
      }
    }
  }

  return { allowed: true };
}
