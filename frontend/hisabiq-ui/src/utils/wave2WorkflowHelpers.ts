/**
 * Wave 2 · Stage A · Lane 2: Pure, side-effect-free Wave 2 workflow helpers
 * shared across Lanes 2, 3, and 4 (zero React runtime imports so Node unit
 * tests and Vite frontend bundles share one canonical implementation).
 */
import {
  CASH_DRAWER_ID,
  filterMoneyAccountsForMethod,
  type MoneyAccount,
  type MoneyPaymentMethod,
} from '../data/moneyAccountsStore.ts';
import {
  computeDefaultMfsFee as computeSettingsMfsFee,
  isPaymentMethodEnabled,
  normalizeEnabledPaymentMethods,
  type CanonicalPaymentMethod,
} from '../settings/transactionSettings.ts';

export interface MultiLegPaymentInput {
  readonly method: string;
  readonly amount: number;
  readonly account?: string;
  readonly accountId?: string;
  readonly bankAccountId?: string;
}

export interface NormalizedApiPaymentLeg {
  readonly method: string;
  readonly amount: number;
  readonly account?: string;
  readonly bankAccountId?: string;
}

export interface ExpenseVoucherLineInput {
  readonly categoryId?: string;
  readonly categoryName: string;
  readonly payeeId?: string;
  readonly payeeName?: string;
  readonly amount: number;
  readonly paid?: number;
  readonly notes?: string;
  readonly payments?: readonly MultiLegPaymentInput[];
}

export interface ExpenseVoucherInput {
  readonly operationId?: string;
  readonly date?: string;
  readonly categoryId?: string;
  readonly categoryName?: string;
  readonly payeeId?: string;
  readonly payeeName?: string;
  readonly amount?: number;
  readonly paid?: number;
  readonly reference?: string;
  readonly notes?: string;
  readonly items?: readonly ExpenseVoucherLineInput[];
  readonly payments?: readonly MultiLegPaymentInput[];
  readonly confirmCashOverdraft?: boolean;
  readonly allowCashOverdraft?: boolean;
}

export interface StaffBackdateGuardResult {
  readonly allowed: boolean;
  readonly code?: 'STAFF_BACKDATE_LIMIT_EXCEEDED';
  readonly maxDays?: number;
  readonly ageDays?: number;
  readonly message?: string;
}

function dhakaTodayIsoLocal(ms: number = Date.now()): string {
  return new Date(ms + 21_600_000).toISOString().slice(0, 10);
}

function toCanonicalPaymentMethodKey(method: string): string {
  const lower = String(method || '').trim().toLowerCase();
  if (lower === 'cash') return 'Cash';
  if (lower === 'bank') return 'Bank';
  if (lower === 'card') return 'Card';
  if (lower === 'cheque' || lower === 'check') return 'Cheque';
  if (
    lower === 'mobile banking' ||
    lower === 'mobile_banking' ||
    lower === 'mfs' ||
    lower === 'bkash' ||
    lower === 'nagad' ||
    lower === 'rocket'
  ) {
    return 'Mobile Banking';
  }
  return String(method || '').trim();
}

/**
 * Filters available payment methods by `enabledPaymentMethods` (Rule #15):
 * - `'Cash'` is always ON.
 * - `'bKash'`, `'Nagad'`, and `'Mobile Banking'` map to canonical `'Mobile Banking'`.
 * - Historical methods present on an existing record being edited are preserved safely.
 */
export function filterPaymentMethodsBySettings<T extends string>(
  allMethods: readonly T[],
  enabledPaymentMethods: unknown,
  historicalMethods: readonly string[] = [],
): T[] {
  const normalizedEnabled: CanonicalPaymentMethod[] =
    normalizeEnabledPaymentMethods(enabledPaymentMethods);
  const historicalSet = new Set(
    historicalMethods.map((m) => String(m || '').trim().toLowerCase()).filter(Boolean),
  );

  return allMethods.filter((method) => {
    const lower = String(method || '').trim().toLowerCase();
    if (lower === 'cash') return true;
    if (historicalSet.has(lower)) return true;
    return isPaymentMethodEnabled(normalizedEnabled, toCanonicalPaymentMethodKey(method));
  });
}

/**
 * Resolves the default active `BNK-*` account for a chosen payment method using
 * `defaultBankId` / `defaultMobileId` with graceful fallback to the first active
 * matching account when deactivated or unset (Rule #16).
 */
export function resolveDefaultAccountForMethod(
  method: MoneyPaymentMethod,
  accounts: readonly MoneyAccount[],
  settings?: {
    readonly defaultBankId?: string | null;
    readonly defaultMobileId?: string | null;
  } | null,
): string {
  if (method === 'Cash') return CASH_DRAWER_ID;
  const candidates = filterMoneyAccountsForMethod(accounts, method);
  if (candidates.length === 0) return '';

  const preferredId =
    method === 'Bank' || method === 'Card'
      ? String(settings?.defaultBankId ?? '').trim()
      : String(settings?.defaultMobileId ?? '').trim();

  if (preferredId && candidates.some((acc) => acc.id === preferredId)) {
    return preferredId;
  }
  return candidates[0].id;
}

/**
 * Computes editable default MFS transfer fee from transfer amount & percentage
 * (Rule #16, e.g. `1.85%` on `10000` -> `185`).
 */
export function computeDefaultMfsFee(amount: number, defaultMfsFeePercent: number): number {
  const res = computeSettingsMfsFee(amount, defaultMfsFeePercent);
  return res.valid ? res.feeAmount : 0;
}

/**
 * Returns true when `chequeDate` is strictly in the future relative to Dhaka today
 * (Rule #17: prompts for `EARLY_CHEQUE_CLEAR_CONFIRM_REQUIRED`).
 */
export function isPostDatedCheque(
  chequeDate: string | null | undefined,
  todayIso: string = dhakaTodayIsoLocal(),
): boolean {
  const clean = String(chequeDate ?? '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return false;
  return clean > todayIso;
}

/**
 * Pure Staff `backdateDays` guardrail check (Rule #21):
 * - Owner / Administrator always bypasses `backdateDays` (Lock Date applies separately).
 * - Regular Staff exceeding `backdateDays` is blocked with `STAFF_BACKDATE_LIMIT_EXCEEDED`.
 */
export function evaluateStaffBackdateGuard(params: {
  readonly targetDate: string;
  readonly todayIso?: string;
  readonly backdateDays?: number | null;
  readonly isOwnerOrAdmin?: boolean;
}): StaffBackdateGuardResult {
  const { targetDate, todayIso = dhakaTodayIsoLocal(), backdateDays, isOwnerOrAdmin = false } = params;
  if (isOwnerOrAdmin) return { allowed: true };
  if (backdateDays === undefined || backdateDays === null || !Number.isFinite(backdateDays)) {
    return { allowed: true };
  }
  const maxDays = Math.max(0, Math.floor(backdateDays));
  const cleanTarget = String(targetDate || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanTarget)) return { allowed: true };
  const ageDays = Math.floor(
    (Date.parse(`${todayIso}T00:00:00Z`) - Date.parse(`${cleanTarget}T00:00:00Z`)) / 86_400_000,
  );
  if (ageDays > maxDays) {
    return {
      allowed: false,
      code: 'STAFF_BACKDATE_LIMIT_EXCEEDED',
      maxDays,
      ageDays,
      message: `Staff cannot backdate entries more than ${maxDays} day(s).`,
    };
  }
  return { allowed: true, maxDays, ageDays };
}

/**
 * Resolves multi-leg payment splits into canonical server payloads with explicit
 * `bankAccountId` for every non-cash leg, never guessing when an explicit ID is supplied.
 */
export function normalizeMultiLegPaymentPayload(
  legs: readonly MultiLegPaymentInput[] | null | undefined,
  liveAccounts: readonly MoneyAccount[],
): NormalizedApiPaymentLeg[] {
  if (!Array.isArray(legs) || legs.length === 0) return [];
  const out: NormalizedApiPaymentLeg[] = [];
  for (const leg of legs) {
    if (!leg) continue;
    const amount = Number(leg.amount);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    const rawMethod = String(leg.method || 'Cash').trim() || 'Cash';
    const isCash = rawMethod.toLowerCase() === 'cash';
    if (isCash) {
      out.push({ method: 'Cash', account: CASH_DRAWER_ID, amount });
      continue;
    }
    const explicitId = String(leg.bankAccountId || leg.accountId || '').trim();
    const label = String(leg.account || '').trim();
    const matched = liveAccounts.find(
      (a) =>
        a.id !== 'acc-cash' &&
        a.id !== CASH_DRAWER_ID &&
        a.status !== 'Inactive' &&
        ((explicitId && a.id === explicitId) ||
          (!explicitId &&
            label &&
            (a.id === label || a.name.toLowerCase() === label.toLowerCase()))),
    );
    const resolvedBankId = matched ? matched.id : explicitId;
    out.push({
      method: rawMethod,
      ...(label || matched?.name ? { account: label || matched?.name } : {}),
      ...(resolvedBankId ? { bankAccountId: resolvedBankId } : {}),
      amount,
    });
  }
  return out;
}

/**
 * Builds a unified single-line or multi-line `EXP-` voucher request payload
 * (Rules #6, #10, #13, #24, #29–#32) for `POST /api/owner/expenses` and `/update`.
 */
export function buildUnifiedExpenseVoucherPayload(
  input: ExpenseVoucherInput,
  liveAccounts: readonly MoneyAccount[],
): Record<string, unknown> {
  const opId =
    typeof input.operationId === 'string' && input.operationId.trim().length >= 8
      ? input.operationId.trim()
      : crypto.randomUUID();
  const date =
    typeof input.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.date.trim())
      ? input.date.trim()
      : dhakaTodayIsoLocal();

  const commonPayments = normalizeMultiLegPaymentPayload(input.payments, liveAccounts);

  if (Array.isArray(input.items) && input.items.length > 0) {
    const items = input.items.map((line) => {
      const linePayments = normalizeMultiLegPaymentPayload(line.payments, liveAccounts);
      return {
        ...(line.categoryId ? { categoryId: line.categoryId.trim() } : {}),
        categoryName: String(line.categoryName || '').trim(),
        payeeId: String(line.payeeId ?? '').trim(),
        payeeName: String(line.payeeName ?? '').trim(),
        amount: Number(line.amount) || 0,
        ...(line.paid !== undefined ? { paid: Number(line.paid) || 0 } : {}),
        notes: String(line.notes ?? '').trim(),
        ...(linePayments.length > 0 ? { payments: linePayments } : {}),
      };
    });
    const totalAmount = items.reduce((s, it) => s + it.amount, 0);
    return {
      operationId: opId,
      date,
      items,
      amount: totalAmount,
      ...(input.paid !== undefined ? { paid: Number(input.paid) || 0 } : {}),
      ...(input.reference ? { reference: input.reference.trim() } : {}),
      notes: String(input.notes ?? '').trim(),
      payments: commonPayments,
      ...(input.confirmCashOverdraft ? { confirmCashOverdraft: true } : {}),
      ...(input.allowCashOverdraft ? { allowCashOverdraft: true } : {}),
    };
  }

  const firstNonCash = commonPayments.find((p) => p.method !== 'Cash');
  return {
    operationId: opId,
    date,
    ...(input.categoryId ? { categoryId: input.categoryId.trim() } : {}),
    categoryName: String(input.categoryName || '').trim(),
    category: String(input.categoryName || '').trim(),
    payeeId: String(input.payeeId ?? '').trim(),
    payeeName: String(input.payeeName ?? '').trim(),
    payee: String(input.payeeName ?? '').trim(),
    amount: Number(input.amount) || 0,
    ...(input.paid !== undefined ? { paid: Number(input.paid) || 0 } : {}),
    paymentMethod: firstNonCash ? firstNonCash.method : 'Cash',
    ...(firstNonCash?.bankAccountId ? { bankAccountId: firstNonCash.bankAccountId } : {}),
    payments: commonPayments,
    ...(input.reference ? { reference: input.reference.trim() } : {}),
    notes: String(input.notes ?? '').trim(),
    ...(input.confirmCashOverdraft ? { confirmCashOverdraft: true } : {}),
    ...(input.allowCashOverdraft ? { allowCashOverdraft: true } : {}),
  };
}
