/**
 * Pure, zero-DOM Party Ledger Rules UI helpers (SB-PARTY-04).
 * Shared across desktop/mobile Party views, statement print headers,
 * and universal View/Edit/Delete day-window RBAC checks.
 */

export type PartyLedgerRoleKey =
  | 'Customer'
  | 'Supplier'
  | 'Vendor'
  | 'Lender'
  | 'Borrower'
  | 'Owner'
  | 'Payee';

export const DEFAULT_COMBINED_ROLES: readonly PartyLedgerRoleKey[] = [
  'Customer',
  'Supplier',
  'Vendor',
  'Lender',
  'Borrower',
];

export const STAFF_DAY_WINDOW_OPTIONS: readonly {
  readonly value: 'none' | 'same' | '1' | '3' | '7' | '15' | '30' | 'unlimited';
  readonly label: string;
  readonly bn: string;
}[] = [
  { value: 'none', label: 'Disabled (None)', bn: 'বন্ধ' },
  { value: 'same', label: 'Same day only', bn: 'শুধু আজকের দিন' },
  { value: '1', label: '1 day back', bn: '১ দিন আগের' },
  { value: '3', label: '3 days back', bn: '৩ দিন আগের' },
  { value: '7', label: '7 days back', bn: '৭ দিন আগের' },
  { value: '15', label: '15 days back', bn: '১৫ দিন আগের' },
  { value: '30', label: '30 days back', bn: '৩০ দিন আগের' },
  { value: 'unlimited', label: 'Unlimited', bn: 'সীমাহীন' },
];

export type DayWindowValue = (typeof STAFF_DAY_WINDOW_OPTIONS)[number]['value'];

export interface RoleBalanceInput {
  readonly role: string;
  readonly receivablePaisa: number;
  readonly payablePaisa: number;
}

export interface CombinedRoleSummary {
  readonly selectedRoles: readonly string[];
  readonly totalReceivablePaisa: number;
  readonly totalPayablePaisa: number;
  readonly netPaisa: number;
  readonly absNetPaisa: number;
  readonly direction: 'receivable' | 'payable' | 'settled';
  readonly tone: 'receivable' | 'payable' | 'neutral';
  readonly labelEn: string;
  readonly labelBn: string;
  readonly includesEquityOrExpenseRole: boolean;
}

export function normalizeDayWindow(raw: unknown, fallback: DayWindowValue = 'none'): DayWindowValue {
  if (raw === true || raw === 'unlimited') return 'unlimited';
  if (raw === false || raw === 'disabled' || raw === 'none' || raw === null || raw === undefined) {
    return fallback;
  }
  const s = String(raw).trim();
  if (s === 'same' || s === '1' || s === '3' || s === '7' || s === '15' || s === '30' || s === 'unlimited' || s === 'none') {
    return s;
  }
  return fallback;
}

export function isDayWindowEnabled(raw: unknown): boolean {
  if (raw === true || raw === 'unlimited') return true;
  if (raw === false || raw === 'disabled' || raw === 'none' || raw === null || raw === undefined) {
    return false;
  }
  const s = String(raw).trim();
  return s === 'same' || s === '1' || s === '3' || s === '7' || s === '15' || s === '30' || s === 'unlimited';
}

export interface NormalizedModulePermissions {
  readonly view: DayWindowValue;
  readonly add: boolean;
  readonly edit: DayWindowValue;
  readonly delete: DayWindowValue;
  readonly editOpening: boolean;
  readonly manualAdjustment: boolean;
}

export function normalizeModuleDayWindows(raw: unknown): NormalizedModulePermissions {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    view: normalizeDayWindow(obj.view, 'none'),
    add: Boolean(obj.add),
    edit: normalizeDayWindow(obj.edit, 'none'),
    delete: normalizeDayWindow(obj.delete, 'none'),
    editOpening: Boolean(obj.editOpening),
    manualAdjustment: Boolean(obj.manualAdjustment),
  };
}

export function computeCombinedRoleSummary(
  roleBalances: readonly RoleBalanceInput[],
  selectedRoles?: readonly string[],
): CombinedRoleSummary {
  const allowedSet = new Set<string>(
    selectedRoles && selectedRoles.length > 0
      ? selectedRoles
      : roleBalances
          .map((r) => r.role)
          .filter((role) => (DEFAULT_COMBINED_ROLES as readonly string[]).includes(role)),
  );
  const active = roleBalances.filter((r) => allowedSet.has(r.role));
  let totalReceivablePaisa = 0;
  let totalPayablePaisa = 0;
  for (const row of active) {
    totalReceivablePaisa += Math.max(0, Math.round(Number(row.receivablePaisa) || 0));
    totalPayablePaisa += Math.max(0, Math.round(Number(row.payablePaisa) || 0));
  }
  const netPaisa = totalReceivablePaisa - totalPayablePaisa;
  const absNetPaisa = Math.abs(netPaisa);
  const includesEquityOrExpenseRole = [...allowedSet].some(
    (role) => role === 'Owner' || role === 'Payee',
  );

  if (netPaisa > 0) {
    return {
      selectedRoles: [...allowedSet],
      totalReceivablePaisa,
      totalPayablePaisa,
      netPaisa,
      absNetPaisa,
      direction: 'receivable',
      tone: 'receivable',
      labelEn: `You will receive ৳${(absNetPaisa / 100).toFixed(2)}`,
      labelBn: `আপনি পাবেন ৳${(absNetPaisa / 100).toFixed(2)}`,
      includesEquityOrExpenseRole,
    };
  }
  if (netPaisa < 0) {
    return {
      selectedRoles: [...allowedSet],
      totalReceivablePaisa,
      totalPayablePaisa,
      netPaisa,
      absNetPaisa,
      direction: 'payable',
      tone: 'payable',
      labelEn: `You will pay ৳${(absNetPaisa / 100).toFixed(2)}`,
      labelBn: `আপনি দেবেন ৳${(absNetPaisa / 100).toFixed(2)}`,
      includesEquityOrExpenseRole,
    };
  }
  return {
    selectedRoles: [...allowedSet],
    totalReceivablePaisa,
    totalPayablePaisa,
    netPaisa: 0,
    absNetPaisa: 0,
    direction: 'settled',
    tone: 'neutral',
    labelEn: 'Settled (৳0.00)',
    labelBn: 'হিসাব সমান (৳০.০০)',
    includesEquityOrExpenseRole,
  };
}

export function validateContraPairUi(
  receivableRole: string,
  payableRole: string,
): { readonly valid: boolean; readonly code?: string; readonly message?: string } {
  const a = String(receivableRole || '').trim();
  const b = String(payableRole || '').trim();
  if (!a || !b || a === b) {
    return { valid: false, code: 'INVALID_CONTRA_PAIR', message: 'Select two distinct roles.' };
  }
  if (a === 'Owner' || b === 'Owner') {
    return {
      valid: false,
      code: 'OWNER_EQUITY_OFFSET_FORBIDDEN',
      message: 'Owner capital/equity cannot be offset against party balances.',
    };
  }
  if (a === 'Payee' || b === 'Payee') {
    return {
      valid: false,
      code: 'PAYEE_OFFSET_FORBIDDEN',
      message: 'Expense payees cannot be offset against party balances.',
    };
  }
  return { valid: true };
}

export function resolvePartyStatementTitle(
  roles: readonly string[],
  lang: 'en' | 'bn' = 'en',
): string {
  const unique = [...new Set(roles.filter(Boolean))];
  if (unique.length === 1 && unique[0] === 'Customer') {
    return lang === 'bn' ? 'ক্রেতার হিসাব বিবরণী' : 'Customer Statement';
  }
  if (unique.length === 1 && unique[0] === 'Supplier') {
    return lang === 'bn' ? 'সরবরাহকারীর হিসাব বিবরণী' : 'Supplier Statement';
  }
  if (unique.length === 1 && unique[0] === 'Vendor') {
    return lang === 'bn' ? 'ভেন্ডরের হিসাব বিবরণী' : 'Vendor Statement';
  }
  if (unique.length === 1 && unique[0] === 'Lender') {
    return lang === 'bn' ? 'ঋণদাতার হিসাব বিবরণী' : 'Lender Statement';
  }
  if (unique.length === 1 && unique[0] === 'Borrower') {
    return lang === 'bn' ? 'ঋণগ্রহীতার হিসাব বিবরণী' : 'Borrower Statement';
  }
  return lang === 'bn' ? 'পার্টির হিসাব বিবরণী' : 'Account Statement';
}

function parseIsoDayUtc(iso: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || '').trim());
  if (!m) return null;
  const ts = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isFinite(ts) ? ts : null;
}

export function canStaffActOnDate(params: {
  readonly isStaff?: boolean;
  readonly role?: string;
  readonly permissions?: Record<string, unknown> | null;
  readonly userOverrides?: Record<string, unknown> | null;
  readonly moduleKey: string;
  readonly action: 'view' | 'edit' | 'delete';
  readonly entryDate?: string;
  readonly todayIso?: string;
}): { readonly allowed: boolean; readonly code?: string; readonly window: DayWindowValue } {
  if (!params.isStaff) {
    return { allowed: true, window: 'unlimited' };
  }
  const role = String(params.role || '').trim();
  const perms = params.permissions && typeof params.permissions === 'object' ? params.permissions : {};
  if (role === 'Administrator' || perms.all === true) {
    return { allowed: true, window: 'unlimited' };
  }
  const ovMod =
    params.userOverrides &&
    typeof params.userOverrides === 'object' &&
    params.userOverrides[params.moduleKey] &&
    typeof params.userOverrides[params.moduleKey] === 'object'
      ? (params.userOverrides[params.moduleKey] as Record<string, unknown>)
      : {};
  const roleMod =
    perms[params.moduleKey] && typeof perms[params.moduleKey] === 'object'
      ? (perms[params.moduleKey] as Record<string, unknown>)
      : {};

  const win = normalizeDayWindow(ovMod[params.action] ?? roleMod[params.action], 'none');
  const denyCode =
    params.action === 'delete'
      ? 'STAFF_DELETE_WINDOW_DENIED'
      : params.action === 'edit'
        ? 'STAFF_EDIT_WINDOW_DENIED'
        : 'STAFF_VIEW_WINDOW_DENIED';

  if (win === 'none') {
    return { allowed: false, code: denyCode, window: win };
  }
  if (win === 'unlimited') {
    return { allowed: true, window: win };
  }
  const todayTs = parseIsoDayUtc(params.todayIso || new Date().toISOString().slice(0, 10));
  const entryTs = parseIsoDayUtc(params.entryDate || params.todayIso || new Date().toISOString().slice(0, 10));
  if (todayTs === null || entryTs === null) {
    return { allowed: true, window: win };
  }
  const diffDays = Math.floor((todayTs - entryTs) / 86_400_000);
  const maxDays = win === 'same' ? 0 : Number(win);
  if (diffDays > maxDays) {
    return { allowed: false, code: denyCode, window: win };
  }
  return { allowed: true, window: win };
}
