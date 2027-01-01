import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle } from 'lucide-react';
import { AppSelect } from '../AppSelect';
import { useUiCopy } from '../../i18n/useUiCopy';
import { useTenantSettings } from '../../settings/TenantSettingsProvider';
import {
  evaluateMoneyOutflowGuard,
  filterMoneyAccountsForMethod,
  formatMoneyAccountOptionLabel,
  getMoneyAccountsSnapshot,
  getPaymentMethodAvailability,
  resolveMoneyAccountById,
  subscribeMoneyAccounts,
  type MoneyAccount,
  type MoneyAccountsSnapshot,
  type MoneyOutflowGuardResult,
  type MoneyPaymentMethod,
} from '../../data/moneyAccountsStore';
import {
  filterPaymentMethodsBySettings,
  resolveDefaultAccountForMethod,
} from '../../utils/wave2WorkflowHelpers';

/**
 * Reactive React hook subscribing to the unified Money Accounts store.
 * Keeps every payment picker synchronized immediately after Bank/MFS create, edit, or status change.
 */
export function useMoneyAccounts(): MoneyAccountsSnapshot {
  return useSyncExternalStore(
    subscribeMoneyAccounts,
    getMoneyAccountsSnapshot,
    getMoneyAccountsSnapshot,
  );
}

/**
 * Convenience hook returning settings-filtered payment methods (`Cash` always ON,
 * historical methods preserved) and active default Bank/MFS account IDs.
 */
export function useSettingsAwareMoneyPreferences(historicalMethods: readonly string[] = []) {
  const { state } = useTenantSettings();
  const money = state.sections.money;
  const filterMethods = <T extends string>(allMethods: readonly T[]): T[] =>
    filterPaymentMethodsBySettings(allMethods, money.enabledPaymentMethods, historicalMethods);
  return {
    enabledPaymentMethods: money.enabledPaymentMethods,
    defaultBankId: money.defaultBank,
    defaultMobileId: money.defaultMobile,
    filterMethods,
  };
}

export interface MoneyAccountPickerProps {
  readonly method: MoneyPaymentMethod;
  readonly value: string;
  readonly onChange: (accountId: string, account?: MoneyAccount) => void;
  readonly label?: string;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly compact?: boolean;
  readonly className?: string;
  readonly id?: string;
  readonly describedBy?: string;
  /** Optional outflow amount (for expenses, payments, refunds, withdrawals) to run the privacy-safe overdraft guard. */
  readonly outflowAmount?: number;
  /** Optional actor role ('owner' | 'admin' | 'staff') for Cash Drawer overdraft guard evaluation. */
  readonly actorRole?: string;
  /** Optional override account list (defaults to live reactive `useMoneyAccounts()` store). */
  readonly accountsOverride?: readonly MoneyAccount[];
  /** Optional Finance link path when zero active accounts exist for the chosen method. */
  readonly addAccountHref?: string;
  /** Optional callback receiving live privacy-safe outflow guard evaluation. */
  readonly onGuardChange?: (guard: MoneyOutflowGuardResult) => void;
  /** Optional override for Settings default Bank/MFS IDs (defaults to TenantSettingsProvider). */
  readonly defaultBankId?: string;
  readonly defaultMobileId?: string;
  /** Automatically select default active account when `value` is empty (default: true). */
  readonly autoSelectDefault?: boolean;
}

/**
 * Unified, privacy-safe Money Account picker for all 7 ERP transaction modules.
 * - Filters strictly by payment method (`Bank`/`Card` -> active Bank; `bKash`/`Nagad` -> active MFS sorted by provider; `Cash` -> Cash Drawer).
 * - Auto-selects `defaultBankId` / `defaultMobileId` from Money Settings with safe fallback when deactivated/missing.
 * - Never displays account figures in dropdowns or warning messages.
 * - Shows a clear inline link to Finance when a shop has zero active accounts for the chosen non-cash method.
 */
export function MoneyAccountPicker({
  method,
  value,
  onChange,
  label,
  placeholder,
  disabled = false,
  compact = false,
  className = '',
  id,
  describedBy,
  outflowAmount,
  actorRole = 'staff',
  accountsOverride,
  addAccountHref = '/app/finance',
  onGuardChange,
  defaultBankId,
  defaultMobileId,
  autoSelectDefault = true,
}: MoneyAccountPickerProps) {
  const { text } = useUiCopy();
  const { state: settingsState } = useTenantSettings();
  const snapshot = useMoneyAccounts();
  const allAccounts = accountsOverride ?? snapshot.accounts;
  const effectiveDefaultBankId = defaultBankId ?? settingsState.sections.money.defaultBank;
  const effectiveDefaultMobileId = defaultMobileId ?? settingsState.sections.money.defaultMobile;

  const candidates = useMemo(
    () => filterMoneyAccountsForMethod(allAccounts, method),
    [allAccounts, method],
  );

  const preferredDefaultId = useMemo(
    () =>
      resolveDefaultAccountForMethod(method, allAccounts, {
        defaultBankId: effectiveDefaultBankId,
        defaultMobileId: effectiveDefaultMobileId,
      }),
    [method, allAccounts, effectiveDefaultBankId, effectiveDefaultMobileId],
  );

  useEffect(() => {
    if (!autoSelectDefault || value || !preferredDefaultId) return;
    const picked = candidates.find((item) => item.id === preferredDefaultId);
    if (picked) onChange(picked.id, picked);
  }, [autoSelectDefault, value, preferredDefaultId, candidates, onChange]);

  const availability = useMemo(
    () => getPaymentMethodAvailability(allAccounts)[method],
    [allAccounts, method],
  );

  const selectedAccount = useMemo(
    () => resolveMoneyAccountById(value, allAccounts),
    [value, allAccounts],
  );

  const options = useMemo(
    () =>
      candidates.map((account) => ({
        value: account.id,
        label: formatMoneyAccountOptionLabel(account, candidates),
      })),
    [candidates],
  );

  const guard = useMemo<MoneyOutflowGuardResult>(
    () =>
      evaluateMoneyOutflowGuard({
        account: selectedAccount,
        amount: typeof outflowAmount === 'number' ? outflowAmount : 0,
        actorRole,
      }),
    [selectedAccount, outflowAmount, actorRole],
  );

  useEffect(() => {
    if (onGuardChange) onGuardChange(guard);
  }, [guard, onGuardChange]);

  const resolvedLabel =
    label ||
    (method === 'Cash'
      ? text('Cash drawer', 'ক্যাশ ড্রয়ার')
      : method === 'Bank' || method === 'Card'
        ? text('Bank account', 'ব্যাংক অ্যাকাউন্ট')
        : text('Mobile banking account', 'মোবাইল ব্যাংকিং অ্যাকাউন্ট'));

  const resolvedPlaceholder =
    placeholder ||
    (!availability.enabled
      ? text('No active account available', 'কোনো সক্রিয় অ্যাকাউন্ট নেই')
      : text('Select account…', 'অ্যাকাউন্ট নির্বাচন করুন…'));

  const isDisabled = disabled || !availability.enabled;

  return (
    <div className={`space-y-1.5 ${className}`} data-money-account-picker={method}>
      <AppSelect
        id={id}
        describedBy={describedBy}
        label={resolvedLabel}
        value={value}
        options={options}
        disabled={isDisabled}
        compact={compact}
        placeholder={resolvedPlaceholder}
        onChange={(nextId) => {
          const picked = candidates.find((item) => item.id === nextId);
          onChange(nextId, picked);
        }}
      />

      {!availability.enabled && method !== 'Cash' && (
        <p
          role="status"
          data-testid="money-account-empty-hint"
          className="text-[11px] text-ink-500"
        >
          {method === 'Bank' || method === 'Card'
            ? text('No active Bank account found. ', 'কোনো সক্রিয় ব্যাংক অ্যাকাউন্ট নেই। ')
            : text(
                'No active Mobile Banking account found. ',
                'কোনো সক্রিয় মোবাইল ব্যাংকিং অ্যাকাউন্ট নেই। ',
              )}
          <Link
            to={addAccountHref}
            className="font-medium text-teal-700 underline-offset-2 hover:underline dark:text-teal-400"
          >
            {text('Add in Finance', 'ফাইন্যান্সে যোগ করুন')}
          </Link>
        </p>
      )}

      {guard.code !== 'OK' && guard.warning && (
        <p
          role="alert"
          data-testid="money-account-outflow-warning"
          data-guard-code={guard.code}
          className={`flex items-start gap-1.5 rounded-md px-2.5 py-1.5 text-[11px] font-medium ${
            !guard.allowed
              ? 'bg-danger-bg text-danger'
              : 'bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
          }`}
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span>{guard.warning}</span>
        </p>
      )}
    </div>
  );
}
