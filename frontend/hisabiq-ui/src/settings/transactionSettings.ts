/**
 * Wave 1 · Lane 4: Pure Live Transaction Settings & 4-Plan Locked-Feature UI Helpers.
 * Zero React/DOM dependencies so both Vite and Node 22 `--test` can import directly.
 */

export type CanonicalPaymentMethod = 'Cash' | 'Bank' | 'Mobile Banking' | 'Card' | 'Cheque';

export const CANONICAL_PAYMENT_METHODS: readonly CanonicalPaymentMethod[] = Object.freeze([
  'Cash',
  'Bank',
  'Mobile Banking',
  'Card',
  'Cheque',
]);

const PAYMENT_METHOD_SET: ReadonlySet<string> = new Set(CANONICAL_PAYMENT_METHODS);
const BANK_ID_RE = /^BNK-[A-Za-z0-9_-]{3,40}$/;
const DEMO_BANK_PATTERN = /^(?:acc-|Dutch-Bangla Bank\s*·|bKash Business\s*·|Nagad Merchant\s*·)/i;
const DATE_ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface SettingsAccountOption {
  readonly id: string;
  readonly type: string;
  readonly status: string;
  readonly name?: string;
}

export interface CompactSettingsItem {
  readonly key: string;
  readonly labelEn: string;
  readonly labelBn: string;
  readonly tierBadge: null | 'Pro' | 'Plus';
  readonly featureKey: string | null;
}

export const COMPACT_SETTINGS_LAYOUT: {
  readonly maxClicksToEssential: 2;
  readonly dailyEssentials: readonly CompactSettingsItem[];
  readonly advancedControls: readonly CompactSettingsItem[];
} = Object.freeze({
  maxClicksToEssential: 2,
  dailyEssentials: Object.freeze([
    {
      key: 'defaultBankId',
      labelEn: 'Default Bank Account',
      labelBn: 'ডিফল্ট ব্যাংক হিসাব',
      tierBadge: null,
      featureKey: null,
    },
    {
      key: 'defaultMobileId',
      labelEn: 'Default Mobile Banking (MFS)',
      labelBn: 'ডিফল্ট মোবাইল ব্যাংকিং',
      tierBadge: null,
      featureKey: null,
    },
    {
      key: 'enabledPaymentMethods',
      labelEn: 'Enabled Payment Methods',
      labelBn: 'সক্রিয় পেমেন্ট মাধ্যম',
      tierBadge: null,
      featureKey: null,
    },
    {
      key: 'Require Cash Session',
      labelEn: 'Require Cash Session',
      labelBn: 'ক্যাশ সেশন বাধ্যতামূলক',
      tierBadge: null,
      featureKey: null,
    },
    {
      key: 'requireCustomerForDue',
      labelEn: 'Require Customer for Due Sales',
      labelBn: 'বাকি বিক্রিতে কাস্টমার বাধ্যতামূলক',
      tierBadge: null,
      featureKey: null,
    },
  ]),
  advancedControls: Object.freeze([
    {
      key: 'defaultMfsFeePercent',
      labelEn: 'Default MFS Transfer Fee (%)',
      labelBn: 'ডিফল্ট এমএফএস চার্জ (%)',
      tierBadge: 'Pro',
      featureKey: 'settings.mfs_fee',
    },
    {
      key: 'backdateDays',
      labelEn: 'Staff Backdate Limit (Days)',
      labelBn: 'কর্মীদের পূর্বের তারিখের সীমা (দিন)',
      tierBadge: 'Pro',
      featureKey: 'settings.backdate_days',
    },
    {
      key: 'discountAndPriceCaps',
      labelEn: 'Discount & Price Override Limits',
      labelBn: 'ডিসকাউন্ট ও মূল্য পরিবর্তনের সীমা',
      tierBadge: 'Pro',
      featureKey: 'staff.rbac',
    },
    {
      key: 'lockDate',
      labelEn: 'Posting Lock Date & Audit',
      labelBn: 'লেনদেন লক তারিখ ও অডিট',
      tierBadge: 'Plus',
      featureKey: 'settings.lock_date',
    },
    {
      key: 'cashReconciliationAndOverdraft',
      labelEn: 'Cash Reconciliation & Owner Cash Overdraft',
      labelBn: 'ক্যাশ রিকনসিলিয়েশন ও ওভারড্রাফ্ট',
      tierBadge: 'Plus',
      featureKey: 'cash.reconciliation',
    },
  ]),
});

function isAccountKindMatch(accountType: string, kind: 'Bank' | 'MFS'): boolean {
  const norm = String(accountType || '').trim().toLowerCase();
  if (kind === 'MFS') {
    return norm === 'mfs' || norm === 'mobile banking' || norm === 'mobile_banking';
  }
  return norm === 'bank';
}

/**
 * Resolves a live `defaultBankId` or `defaultMobileId` strictly to an active `BNK-...` account
 * matching `kind`. Rejects demo labels (`Dutch-Bangla Bank · 4582`, `acc-*`) and falls back
 * gracefully to the first active matching account (or `''` if none exist).
 */
export function resolveLiveDefaultAccountId(
  rawValue: unknown,
  accounts: readonly SettingsAccountOption[],
  kind: 'Bank' | 'MFS',
): string {
  const activeMatching = (Array.isArray(accounts) ? accounts : []).filter(
    (a) =>
      a &&
      typeof a.id === 'string' &&
      BANK_ID_RE.test(a.id.trim()) &&
      String(a.status || '').trim().toLowerCase() === 'active' &&
      isAccountKindMatch(a.type, kind),
  );
  const candidate = typeof rawValue === 'string' ? rawValue.trim() : '';
  if (candidate && BANK_ID_RE.test(candidate)) {
    const exact = activeMatching.find((a) => a.id.trim() === candidate);
    if (exact) return exact.id.trim();
  }
  return activeMatching[0]?.id.trim() ?? '';
}

/**
 * Strips preview/demo bank labels and `acc-*` IDs before persisting Settings in live `shererp` mode.
 */
export function sanitizeSettingsForLiveSave(
  payload: Record<string, unknown>,
  mode: string,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...payload };
  if (mode !== 'shererp') return out;

  const bankKeys = [
    'defaultBank',
    'defaultMobile',
    'defaultBankId',
    'defaultMobileId',
    'Default Bank Account',
    'Default Mobile Banking Account',
  ];
  for (const key of bankKeys) {
    if (!Object.hasOwn(out, key)) continue;
    const val = typeof out[key] === 'string' ? out[key].trim() : '';
    if (!val) continue;
    if (DEMO_BANK_PATTERN.test(val) || !BANK_ID_RE.test(val)) {
      delete out[key];
    }
  }
  return out;
}

/**
 * Normalizes `enabledPaymentMethods`. `Cash` can NEVER be disabled.
 * `null`/`undefined` returns all 5 canonical methods enabled by default.
 */
export function normalizeEnabledPaymentMethods(raw: unknown): CanonicalPaymentMethod[] {
  if (raw === null || raw === undefined) {
    return [...CANONICAL_PAYMENT_METHODS];
  }
  let list: unknown[] = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      list = raw.split(',').map((s) => s.trim());
    }
  }
  const selected = new Set<CanonicalPaymentMethod>(['Cash']);
  for (const item of list) {
    if (typeof item === 'string') {
      const clean = item.trim();
      if (PAYMENT_METHOD_SET.has(clean)) {
        selected.add(clean as CanonicalPaymentMethod);
      }
    }
  }
  return CANONICAL_PAYMENT_METHODS.filter((m) => selected.has(m));
}

export function isPaymentMethodEnabled(
  enabledMethods: readonly CanonicalPaymentMethod[] | null | undefined,
  method: string,
): boolean {
  const clean = String(method || '').trim();
  if (clean === 'Cash') return true;
  const list = normalizeEnabledPaymentMethods(enabledMethods);
  return list.includes(clean as CanonicalPaymentMethod);
}

/**
 * Computes auto-prefilled MFS transfer fee from `defaultMfsFeePercent` (bounds `0..25%`)
 * with optional editable per-transfer override.
 */
export function computeDefaultMfsFee(
  transferAmount: number,
  feePercent: number,
  overrideFee?: number | null,
): {
  readonly valid: boolean;
  readonly feeAmount: number;
  readonly feePercent: number;
  readonly isOverridden: boolean;
  readonly message?: string;
} {
  if (!Number.isFinite(transferAmount) || transferAmount < 0) {
    return { valid: false, feeAmount: 0, feePercent: 0, isOverridden: false, message: 'Transfer amount must be non-negative.' };
  }
  if (!Number.isFinite(feePercent) || feePercent < 0 || feePercent > 25) {
    return { valid: false, feeAmount: 0, feePercent: 0, isOverridden: false, message: 'MFS fee percent must be between 0% and 25%.' };
  }
  if (overrideFee !== undefined && overrideFee !== null) {
    if (!Number.isFinite(overrideFee) || overrideFee < 0) {
      return { valid: false, feeAmount: 0, feePercent, isOverridden: true, message: 'Override fee must be non-negative.' };
    }
    return {
      valid: true,
      feeAmount: Math.round(overrideFee * 100) / 100,
      feePercent,
      isOverridden: true,
    };
  }
  const computed = Math.round(transferAmount * (feePercent / 100) * 100) / 100;
  return {
    valid: true,
    feeAmount: computed,
    feePercent,
    isOverridden: false,
  };
}

/**
 * Enforces `backdateDays` for Staff while permitting Owner backdates up to `lockDate`
 * (on or before `lockDate`, Owner requires explicit override).
 */
export function validateBackdateAccess({
  targetDate,
  todayIso,
  backdateDays,
  lockDate = '',
  isOwner = false,
}: {
  readonly targetDate: string;
  readonly todayIso: string;
  readonly backdateDays: number;
  readonly lockDate?: string;
  readonly isOwner?: boolean;
}): {
  readonly allowed: boolean;
  readonly requiresOverride: boolean;
  readonly code?: 'INVALID_DATE' | 'BACKDATE_LIMIT_EXCEEDED' | 'LOCK_DATE_OVERRIDE_REQUIRED' | 'LOCK_DATE_BLOCKED';
  readonly message?: string;
} {
  if (!DATE_ISO_RE.test(targetDate) || !DATE_ISO_RE.test(todayIso)) {
    return { allowed: false, requiresOverride: false, code: 'INVALID_DATE', message: 'Valid YYYY-MM-DD date required.' };
  }
  const cleanLock = typeof lockDate === 'string' && DATE_ISO_RE.test(lockDate.trim()) ? lockDate.trim() : '';
  if (cleanLock && targetDate <= cleanLock) {
    if (isOwner) {
      return {
        allowed: false,
        requiresOverride: true,
        code: 'LOCK_DATE_OVERRIDE_REQUIRED',
        message: `Date ${targetDate} is on or before Posting Lock Date (${cleanLock}). Owner override required.`,
      };
    }
    return {
      allowed: false,
      requiresOverride: false,
      code: 'LOCK_DATE_BLOCKED',
      message: `Date ${targetDate} is locked through ${cleanLock}.`,
    };
  }

  if (isOwner) {
    return { allowed: true, requiresOverride: false };
  }

  const limitDays = Number.isFinite(backdateDays) && backdateDays >= 0 ? Math.trunc(backdateDays) : 0;
  const targetMs = Date.parse(`${targetDate}T00:00:00Z`);
  const todayMs = Date.parse(`${todayIso}T00:00:00Z`);
  const diffDays = Math.floor((todayMs - targetMs) / 86_400_000);
  if (diffDays > limitDays) {
    return {
      allowed: false,
      requiresOverride: false,
      code: 'BACKDATE_LIMIT_EXCEEDED',
      message: `Staff cannot post more than ${limitDays} day(s) in the past.`,
    };
  }
  return { allowed: true, requiresOverride: false };
}

export function shouldRequireCustomerForDue({
  requireCustomerForDue,
  dueAmount,
  customerId,
}: {
  readonly requireCustomerForDue: boolean;
  readonly dueAmount: number;
  readonly customerId?: string | null;
}): boolean {
  if (!requireCustomerForDue) return false;
  if (!Number.isFinite(dueAmount) || dueAmount <= 0) return false;
  return !String(customerId || '').trim();
}

export async function syncCashSessionRequirement({
  settingValue,
  setContextEnabled,
  persistSetting,
}: {
  readonly settingValue: boolean;
  readonly setContextEnabled: (enabled: boolean) => void;
  readonly persistSetting: (key: 'Require Cash Session', value: 'true' | 'false') => Promise<void>;
}): Promise<{ readonly requireCashSession: boolean }> {
  const normalized = Boolean(settingValue);
  setContextEnabled(normalized);
  await persistSetting('Require Cash Session', normalized ? 'true' : 'false');
  return { requireCashSession: normalized };
}

export interface LockedFeatureUpgradeCard {
  readonly locked: true;
  readonly badge: 'PRO' | 'PLUS';
  readonly featureKey: string;
  readonly currentPlan: string;
  readonly recommendedPlan: 'PRO' | 'PLUS';
  readonly titleEn: string;
  readonly titleBn: string;
  readonly descriptionEn: string;
  readonly descriptionBn: string;
  readonly ctaLabelEn: string;
  readonly ctaLabelBn: string;
}

const FEATURE_LABELS: Readonly<Record<string, { readonly en: string; readonly bn: string; readonly tier: 'PRO' | 'PLUS' }>> = {
  'bank.transfers': { en: 'Bank & MFS Transfers + Fee', bn: 'ব্যাংক ও এমএফএস ট্রান্সফার ও চার্জ', tier: 'PRO' },
  'settings.mfs_fee': { en: 'Default MFS Fee (%)', bn: 'ডিফল্ট এমএফএস চার্জ (%)', tier: 'PRO' },
  'settings.backdate_days': { en: 'Staff Backdate Limit', bn: 'কর্মীদের পূর্বের তারিখের সীমা', tier: 'PRO' },
  'cheques.manage': { en: 'Cheques Register', bn: 'চেক রেজিস্টার', tier: 'PRO' },
  'returns.manage': { en: 'Sales & Purchase Returns', bn: 'বিক্রি ও ক্রয় রিটার্ন', tier: 'PRO' },
  'vendors.manage': { en: 'Vendor Consignment', bn: 'ভেন্ডর হিসাব', tier: 'PRO' },
  'installments.manage': { en: 'Installments & EMI', bn: 'কিস্তি হিসাব', tier: 'PRO' },
  'staff.rbac': { en: 'Staff Accounts & RBAC', bn: 'কর্মী অ্যাকাউন্ট ও অনুমতি', tier: 'PRO' },
  'print.design': { en: 'Custom Invoice Design', bn: 'কাস্টম ইনভয়েস ডিজাইন', tier: 'PRO' },
  'parties.unified_7role': { en: 'Unified 7-Role Party Ledger', bn: '৭-রোল একীভূত পার্টি খাতা', tier: 'PLUS' },
  'cash.reconciliation': { en: 'Cash Reconciliation', bn: 'ক্যাশ রিকনসিলিয়েশন', tier: 'PLUS' },
  'cash.overdraft_owner': { en: 'Owner Cash Overdraft Control', bn: 'মালিকের ক্যাশ ওভারড্রাফ্ট নিয়ন্ত্রণ', tier: 'PLUS' },
  'settings.lock_date': { en: 'Posting Lock Date & Audit', bn: 'লেনদেন লক তারিখ ও অডিট', tier: 'PLUS' },
  'sms.gateway': { en: 'SMS Alerts', bn: 'এসএমএস অ্যালার্ট', tier: 'PLUS' },
  'backup.r2': { en: 'Auto Cloud Backup', bn: 'অটো ক্লাউড ব্যাকআপ', tier: 'PLUS' },
};

/**
 * Builds the Lock badge + plain-Bangla upgrade card shown whenever a locked Pro/Plus feature is clicked.
 */
export function buildLockedFeatureUpgradeCard({
  featureKey,
  currentPlan = 'COUNTER',
  recommendedPlan,
}: {
  readonly featureKey: string;
  readonly currentPlan?: string;
  readonly recommendedPlan?: 'PRO' | 'PLUS';
}): LockedFeatureUpgradeCard {
  const meta = FEATURE_LABELS[featureKey];
  const target: 'PRO' | 'PLUS' = recommendedPlan ?? meta?.tier ?? 'PRO';
  const targetBn = target === 'PLUS' ? 'প্লাস (Plus)' : 'প্রো (Pro)';
  const labelEn = meta?.en ?? featureKey;
  const labelBn = meta?.bn ?? 'এই প্রিমিয়াম সুবিধাটি';
  return {
    locked: true,
    badge: target,
    featureKey,
    currentPlan: String(currentPlan || 'COUNTER').toUpperCase(),
    recommendedPlan: target,
    titleEn: `${labelEn} requires HisabIQ ${target}`,
    titleBn: `${labelBn} ব্যবহার করতে ${targetBn} প্ল্যান প্রয়োজন`,
    descriptionEn: `Upgrade from ${String(currentPlan || 'COUNTER').toUpperCase()} to ${target} to unlock ${labelEn}. All your existing data stays completely safe.`,
    descriptionBn: `আপনার বর্তমান প্ল্যান থেকে ${targetBn} প্ল্যানে আপগ্রেড করলে ${labelBn} সাথে সাথে চালু হয়ে যাবে। আপনার আগের সব হিসাব সম্পূর্ণ নিরাপদ থাকবে।`,
    ctaLabelEn: `Upgrade to ${target}`,
    ctaLabelBn: `${targetBn} প্ল্যানে আপগ্রেড করুন`,
  };
}

export type SettingsAccountFieldKey =
  | 'defaultCash'
  | 'defaultBank'
  | 'defaultMobile'
  | 'defaultAccount';

export interface SettingsSelectOption {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean;
}

export function isDemoPreviewBankLabel(raw: unknown): boolean {
  return typeof raw === 'string' && DEMO_BANK_PATTERN.test(raw.trim());
}

/**
 * Builds live money-account select options for Settings -> Money & accounts and
 * Settings -> Purchases without exposing any account balance or demo preview labels.
 * Demo/preview mode (liveMode === false) keeps fallbackOptions intact.
 */
export function buildLiveSettingsAccountOptions(
  fieldKey: SettingsAccountFieldKey,
  accounts: readonly SettingsAccountOption[],
  liveMode: boolean,
  fallbackOptions: readonly string[] = [],
): SettingsSelectOption[] {
  if (!liveMode) {
    return fallbackOptions.map((o) => ({ value: o, label: o }));
  }
  if (fieldKey === 'defaultCash') {
    return [{ value: 'CASH_DRAWER', label: 'Cash counter' }];
  }
  const activeReal = (Array.isArray(accounts) ? accounts : []).filter(
    (a) =>
      a &&
      typeof a.id === 'string' &&
      BANK_ID_RE.test(a.id.trim()) &&
      String(a.status || '').trim().toLowerCase() === 'active',
  );
  const toOption = (a: SettingsAccountOption): SettingsSelectOption => ({
    value: a.id.trim(),
    label: String(a.name || a.id).trim(),
  });
  if (fieldKey === 'defaultBank') {
    const banks = activeReal.filter((a) => isAccountKindMatch(a.type, 'Bank')).map(toOption);
    return banks.length > 0
      ? banks
      : [{ value: '', label: 'No active bank account — add in Finance', disabled: true }];
  }
  if (fieldKey === 'defaultMobile') {
    const mfs = activeReal.filter((a) => isAccountKindMatch(a.type, 'MFS')).map(toOption);
    return mfs.length > 0
      ? mfs
      : [{ value: '', label: 'No active MFS account — add in Finance', disabled: true }];
  }
  const allActive = activeReal
    .filter((a) => isAccountKindMatch(a.type, 'Bank') || isAccountKindMatch(a.type, 'MFS'))
    .map(toOption);
  return [{ value: 'CASH_DRAWER', label: 'Cash counter' }, ...allActive];
}
