/**
 * M05 SB-PURCHASE-03: Universal Purchase RBAC Day-Windows, Posting Lock Date (money.lockDate),
 * and Server-Side Purchase/Landed Cost Privacy Stripping (Rules P12, P14).
 *
 * Strictly KISS, fail-closed, Owner/Administrator bypass where documented,
 * mirroring `src/db/m06-sales-guardrails.ts` (SB-SALES-04).
 */
import type {
  D1DatabaseLike,
  StaffSessionSnapshot,
} from '../types/worker-env.js';
import {
  evaluateStaffTimeWindow,
  type StaffSessionWindowLike,
} from './m08-party-ledger-rules-engine.ts';
import {
  checkPostingLockDate,
  isOwnerBypassContext,
  recordLockDateOverrideAudit,
  type GuardrailOwnerContextLike,
  type LockDateCheckResult,
  type LockDateOverrideAuditInfo,
} from './m06-sales-guardrails.ts';
import { dhakaTodayIso } from './m03-owner-dhaka-date.ts';

export {
  isOwnerBypassContext,
  recordLockDateOverrideAudit,
  type GuardrailOwnerContextLike,
  type LockDateCheckResult,
  type LockDateOverrideAuditInfo,
};

const PURCHASE_WINDOW_ALIASES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  purchases: ['purchases', 'purchase'],
  purchaseReturns: ['purchases', 'purchase', 'returns'],
  purchaseDrafts: ['purchases', 'purchase'],
});

const FORBIDDEN_PURCHASE_COST_KEYS = new Set<string>([
  'unitCost',
  'unitCostPaisa',
  'unit_cost_paisa',
  'effectiveUnitCost',
  'effectiveUnitCostPaisa',
  'effective_unit_cost_paisa',
  'netInvoiceUnitPaisa',
  'net_invoice_unit_paisa',
  'allocatedExtraCost',
  'allocatedExtraCostPaisa',
  'allocated_extra_cost_paisa',
  'landedTotal',
  'landedLineTotal',
  'landedLineTotalPaisa',
  'landed_total_paisa',
  'landedCostReversed',
  'landedCostReversedPaisa',
  'extraCostTotal',
  'extraCosts',
  'purchasePrice',
  'purchase_price',
  'purchase_price_text',
  'totalCost',
  'totalCostPaisa',
  'costPrice',
  'cost',
  'cogs',
  'cogsPaisa',
  'cogsVariance',
  'cogsVariancePaisa',
  'cogs_variance_paisa',
  'remainingValue',
  'stockValue',
  'profit',
  'grossProfit',
  'margin',
  'marginPercent',
  'grossMarginPercent',
  'netMarginPercent',
]);

function asStaffRecord(
  ctx: GuardrailOwnerContextLike | null | undefined,
): StaffSessionWindowLike | null {
  if (!ctx || ctx.isStaff !== true || !ctx.staffSession || typeof ctx.staffSession !== 'object') {
    return null;
  }
  return ctx.staffSession as StaffSessionWindowLike;
}

function resolveEffectivePurchaseWindowModule(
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
  const aliases = PURCHASE_WINDOW_ALIASES[moduleKey] || [moduleKey];
  for (const candidate of aliases) {
    if (overrides && Object.hasOwn(overrides, candidate)) return candidate;
    if (perms && Object.hasOwn(perms, candidate)) return candidate;
  }
  return moduleKey;
}

/**
 * Rule P14: Evaluates View / Edit / Delete day-window for a Staff session (or full owner context)
 * across Purchases, Purchase Returns, and Purchase Drafts via `evaluateStaffTimeWindow`.
 */
export function evaluatePurchaseStaffTimeWindow(
  staffOrCtx:
    | StaffSessionWindowLike
    | StaffSessionSnapshot
    | GuardrailOwnerContextLike
    | Record<string, unknown>
    | null
    | undefined,
  moduleKey: 'purchases' | 'purchaseReturns' | 'purchaseDrafts' | string,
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
    if (
      staff.role === 'Administrator' ||
      (staff.permissions as Record<string, unknown> | undefined)?.all === true
    ) {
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
  const effectiveModule = resolveEffectivePurchaseWindowModule(staff, moduleKey);
  return evaluateStaffTimeWindow(staff, effectiveModule, action, rawDate, todayIso);
}

/**
 * Rule P14: Filters purchase / purchase return / purchase draft rows for Staff view day-window
 * while leaving Owner/Administrator responses untouched.
 */
export function filterPurchaseRowsByStaffViewWindow<T>(
  ctx: GuardrailOwnerContextLike | null | undefined,
  moduleKey: 'purchases' | 'purchaseReturns' | 'purchaseDrafts' | string,
  rows: readonly T[],
  getDate: (row: T) => unknown,
  todayIso: string = dhakaTodayIso(),
): T[] {
  if (isOwnerBypassContext(ctx)) return [...rows];
  return rows.filter((row) => {
    const raw = getDate(row);
    const iso = typeof raw === 'string' && raw.length >= 10 ? raw.slice(0, 10) : todayIso;
    return evaluatePurchaseStaffTimeWindow(ctx, moduleKey, 'view', iso, todayIso).allowed;
  });
}

/**
 * Rule P14: Enforces `money.lockDate` (`'Posting Lock Date'` / `'lockDate'`) on Purchase Create,
 * Edit, Delete, Purchase Return, Purchase Return Delete, and Lot Cost Correction.
 * - Staff ALWAYS blocked on/before `lockDate` (`403 LOCK_DATE_BLOCKED`), even if `overrideLockDate=true`.
 * - Owner blocked by default (`409 LOCK_DATE_WARNING`) unless `overrideLockDate === true`
 *   (caller MUST invoke `recordLockDateOverrideAudit` after commit).
 */
export async function checkPurchasePostingLockDate(
  db: D1DatabaseLike,
  ctx: GuardrailOwnerContextLike | null | undefined,
  targetDateIso: unknown,
  bodyOrOverrideFlag?: unknown,
): Promise<LockDateCheckResult> {
  return checkPostingLockDate(db, ctx, targetDateIso, bodyOrOverrideFlag);
}

/**
 * Rule P14: Returns true if the caller is permitted to view Purchase/Landed Cost fields.
 * - Owners / Administrators always return true.
 * - Staff with explicit `viewCost: false` on `purchases` or `products` ALWAYS return false.
 * - Staff with explicit `viewCost: true`, `viewProfit: true`, or active `purchases` view/add/edit
 *   access (without `viewCost: false`) return true; Cashiers/non-purchasing staff without
 *   `viewCost: true` or `purchases` access return false.
 */
export function canStaffViewPurchaseCost(ctx: GuardrailOwnerContextLike | null | undefined): boolean {
  if (isOwnerBypassContext(ctx)) return true;
  const staff = asStaffRecord(ctx);
  if (!staff) return false;
  const perms =
    staff.permissions && typeof staff.permissions === 'object'
      ? (staff.permissions as Record<string, unknown>)
      : null;
  if (!perms) return false;

  // Explicit opt-out on top-level or purchases/products module always wins (fail-closed)
  if (perms.viewCost === false) return false;
  for (const modKey of ['purchases', 'purchase', 'products']) {
    const entry = perms[modKey];
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      if ((entry as Record<string, unknown>).viewCost === false) return false;
    }
  }

  if (perms.viewCost === true || perms.viewProfit === true) return true;
  for (const modKey of ['purchases', 'purchase', 'products', 'sales', 'pos']) {
    const entry = perms[modKey];
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const rec = entry as Record<string, unknown>;
      if (rec.viewCost === true || rec.viewProfit === true) return true;
    }
  }

  // Purchasing roles with granted `purchases` module access (and without viewCost: false) may view purchase costs
  for (const modKey of ['purchases', 'purchase']) {
    const entry = perms[modKey];
    if (entry === true) return true;
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const rec = entry as Record<string, unknown>;
      const v = rec.view;
      const viewEnabled =
        v === true || (typeof v === 'string' && v.trim() !== '' && v !== 'none' && v !== 'disabled');
      if (viewEnabled || rec.add === true || Boolean(rec.edit && rec.edit !== 'none' && rec.edit !== 'disabled')) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Rule P14: Recursively strips `unitCost`, `effectiveUnitCost`, `allocatedExtraCost`,
 * `landedTotal`, `purchasePrice`, `margin`, and related cost/landed-cost fields from
 * JSON response payloads when Staff lacks purchase/cost view permission.
 */
export function stripPurchaseCostsForStaff<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripPurchaseCostsForStaff(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_PURCHASE_COST_KEYS.has(k)) continue;
    out[k] = stripPurchaseCostsForStaff(v);
  }
  return out as T;
}
