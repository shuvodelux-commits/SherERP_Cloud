import type {InputHTMLAttributes} from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Plus, Trash2 } from 'lucide-react';
import { Button } from '../Button';
import { FormSelect } from '../FormSelect';
import { Input } from '../Input';
import type { FinanceAccount } from '../../data/financeAccounts';
import {
  evaluateMoneyOutflowGuard,
  filterMoneyAccountsForMethod,
  formatMoneyAccountOptionLabel,
  getPaymentMethodAvailability,
  toD1MoneyAccountType,
  type MoneyAccount,
} from '../../data/moneyAccountsStore';
import { useMoneyAccounts } from '../common/MoneyAccountPicker';
import { useTenantSettings } from '../../settings/TenantSettingsProvider';
import { isSherErpLiveModeActive } from '../../integration/shererp-live-store';
import {
  filterPaymentMethodsBySettings,
  resolveDefaultAccountForMethod,
} from '../../utils/wave2WorkflowHelpers';
import { taka } from '../../utils/currency';
import {useUiCopy} from '../../i18n/useUiCopy';
import {financeLabel} from '../../i18n/financeCopy';

import { normalizeFinancePaymentSplits, type FinancePaymentDraft } from '../../utils/financePaymentDrafts';
export type { FinancePaymentDraft } from '../../utils/financePaymentDrafts';

function toMoneyAccount(a: FinanceAccount): MoneyAccount {
  return {
    id: a.id,
    name: a.name,
    type: a.type as MoneyAccount['type'],
    d1Type: toD1MoneyAccountType(a.type),
    institution: a.institution,
    number: a.number,
    balance: a.balance,
    openingBalance: a.openingBalance,
    status: a.status,
    lastActivity: a.lastActivity,
  };
}

export function FinancePaymentSplitEditor({
  accounts,
  rows,
  onChange,
  totalAmount,
  onCreateAccount,
  preserveInactiveSelected = false,
  amountInputProps,
  enforceOutflowGuard = false,
  actorRole = 'staff',
}: {
  accounts: FinanceAccount[];
  rows: FinancePaymentDraft[];
  onChange: (rows: FinancePaymentDraft[]) => void;
  totalAmount: number;
  onCreateAccount?: (rowId:string, method:FinancePaymentDraft['method']) => void;
  /** Used in historical correction forms to show the source already saved on the record. */
  preserveInactiveSelected?: boolean;
  /** Optional input semantics for contextual consumers; existing editor defaults stay unchanged. */
  amountInputProps?: (row:FinancePaymentDraft,index:number) => Pick<InputHTMLAttributes<HTMLInputElement>, 'id'|'aria-label'|'aria-labelledby'|'aria-describedby'|'aria-invalid'>;
  /** Enable privacy-safe overdraft warnings on outgoing payments/refunds. */
  enforceOutflowGuard?: boolean;
  actorRole?: string;
}) {
  const {text,language,showHelper}=useUiCopy();
  const { state: settingsState } = useTenantSettings();
  const moneySettings = settingsState.sections.money;
  const liveSnapshot = useMoneyAccounts();
  const liveMode = isSherErpLiveModeActive();
  const effectiveAccounts: readonly MoneyAccount[] = liveMode
    ? liveSnapshot.accounts
    : (accounts.length > 0 ? accounts.map(toMoneyAccount) : liveSnapshot.accounts);
  const compatAccounts = (liveMode ? effectiveAccounts : accounts) as FinanceAccount[];
  const availability = getPaymentMethodAvailability(effectiveAccounts);
  const normalized = normalizeFinancePaymentSplits(rows, compatAccounts, totalAmount);
  const splitTotal = normalized.reduce((sum, row) => sum + row.amount, 0);

  const add = () => {
    const method: FinancePaymentDraft['method'] = 'Cash';
    onChange([...rows, {
      id: 'finance-payment-' + Date.now(),
      method,
      accountId:
        resolveDefaultAccountForMethod(method, effectiveAccounts, {
          defaultBankId: moneySettings.defaultBank,
          defaultMobileId: moneySettings.defaultMobile,
        }) ||
        (filterMoneyAccountsForMethod(effectiveAccounts, method)[0]?.id ?? ''),
      amount: ''
    }]);
  };

  return (
    <div className="rounded-xl border border-border sm:col-span-2">
      <div className="flex items-center justify-between border-b border-border px-3 py-2.5">
        <div>
          <p className="text-[12.5px] font-semibold text-ink">{text('Payment sources','টাকার মাধ্যম')}</p>
          {showHelper&&<p className="font-bn text-[10.5px] text-ink-400">ক্যাশ + ব্যাংক + মোবাইল ব্যাংকিং একসঙ্গে ব্যবহার করা যাবে</p>}
        </div>
        <Button variant="outline" size="sm" onClick={add}><Plus className="size-3.5" /> {text('Add','যোগ করুন')}</Button>
      </div>
      <div className="space-y-2 p-3">
        {rows.map((row,index) => {
          const available = filterMoneyAccountsForMethod(effectiveAccounts, row.method);
          const inactiveSelected = preserveInactiveSelected
            ? effectiveAccounts.find((item) => item.id === row.accountId && item.status === 'Inactive')
            : undefined;
          const choices = inactiveSelected ? [...available, inactiveSelected] : available;
          const selected = choices.find((item) => item.id === row.accountId) ?? available[0];
          const rowAmt = row.amount.trim() === '' && rows.length === 1 ? totalAmount : (Number(row.amount) || 0);
          const guard = enforceOutflowGuard
            ? evaluateMoneyOutflowGuard({ account: selected, amount: rowAmt, actorRole })
            : { allowed: true, requiresConfirm: false, code: 'OK' as const };
          const methodDisabled = !availability[row.method]?.enabled && !inactiveSelected;
          const rowMethods = filterPaymentMethodsBySettings(
            ['Cash', 'Bank', 'Mobile Banking'] as const,
            moneySettings.enabledPaymentMethods,
            preserveInactiveSelected || row.method !== 'Cash' ? [row.method] : [],
          );
          return (
            <div key={row.id} className="space-y-1">
              <div className="grid gap-2 sm:grid-cols-[130px_1fr_120px_32px]">
                <FormSelect
                  value={row.method}
                  onChange={(event) => {
                    const method = event.target.value as FinancePaymentDraft['method'];
                    const preferredId = resolveDefaultAccountForMethod(method, effectiveAccounts, {
                      defaultBankId: moneySettings.defaultBank,
                      defaultMobileId: moneySettings.defaultMobile,
                    });
                    const first =
                      (preferredId ? effectiveAccounts.find((a) => a.id === preferredId) : undefined) ??
                      filterMoneyAccountsForMethod(effectiveAccounts, method)[0];
                    onChange(rows.map((item) => item.id === row.id ? { ...item, method, accountId: first?.id ?? '' } : item));
                  }}
                  options={rowMethods.map(value => ({
                    value,
                    label: financeLabel(language, value),
                    disabled: value !== 'Cash' && !availability[value]?.enabled,
                  }))}
                />
                <div className="min-w-0 space-y-1">
                  <FormSelect
                    value={selected?.id ?? ''}
                    disabled={methodDisabled}
                    aria-label={selected
                      ? text('Payment account','টাকার হিসাব') + ': ' + selected.name + (selected.status === 'Inactive' ? ' · ' + financeLabel(language,'Inactive') : '')
                      : text('Payment account','টাকার হিসাব')}
                    onChange={(event) => {
                      const account = choices.find((item) => item.id === event.target.value);
                      onChange(rows.map((item) => item.id === row.id ? { ...item, accountId: account?.id ?? '' } : item));
                    }}
                    options={choices.map((item) => ({
                      value: item.id,
                      label: formatMoneyAccountOptionLabel(item, choices)
                        + (item.status === 'Inactive' ? ' · ' + financeLabel(language, 'Inactive') : ''),
                    }))}
                  />
                  {methodDisabled && row.method !== 'Cash' && (
                    <p className="text-[11px] text-ink-500">
                      {text('No active account found. ', 'কোনো সক্রিয় অ্যাকাউন্ট নেই। ')}
                      <Link to="/app/finance" className="font-medium text-primary underline underline-offset-2">
                        {text('Add in Finance', 'ফাইন্যান্সে যোগ করুন')}
                      </Link>
                    </p>
                  )}
                  {onCreateAccount && <Button variant="outline" size="sm" onClick={() => onCreateAccount(row.id, row.method)}>{text('Add account','হিসাব যোগ করুন')}</Button>}
                </div>
                <Input
                  {...amountInputProps?.(row,index)}
                  className="text-right"
                  inputMode="decimal"
                  value={row.amount}
                  onChange={(event) => onChange(rows.map((item) => item.id === row.id ? { ...item, amount: event.target.value.replace(/[^\d.]/g, '') } : item))}
                  placeholder={rows.length === 1 ? String(totalAmount || 0) : '0'}
                />
                <button
                  type="button"
                  disabled={rows.length === 1}
                  onClick={() => onChange(rows.filter((item) => item.id !== row.id))}
                  className="flex size-8 items-center justify-center rounded-md text-ink-400 hover:bg-danger/5 hover:text-danger disabled:opacity-30"
                  aria-label={text("Remove payment source","পেমেন্টের মাধ্যম সরান")}>
                  <Trash2 className="size-3.5" />
                </button>
              </div>
              {guard.code !== 'OK' && guard.warning && (
                <p role="alert" data-guard-code={guard.code} className={`flex items-center gap-1.5 text-[11px] ${!guard.allowed ? 'text-danger' : 'text-warning'}`}>
                  <AlertTriangle className="size-3.5 shrink-0" />
                  <span>{guard.warning}</span>
                </p>
              )}
            </div>
          );
        })}
        <div className="flex items-center justify-between border-t border-border pt-2 text-[11px]">
          <span className="text-ink-400">{text('Split total','মাধ্যমগুলোর মোট')}</span>
          <span className={Math.abs(splitTotal - totalAmount) < 0.001 ? 'font-medium text-success' : 'font-medium text-warning'}>{taka(splitTotal)}</span>
        </div>
      </div>
    </div>
  );
}

