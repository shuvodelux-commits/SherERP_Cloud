import {NumericInput} from '../NumericInput';
import React from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Plus, Trash2 } from 'lucide-react';
import { Button } from '../Button';
import { AnimatedSegmentedSwitch } from '../layout/AnimatedSegmentedSwitch';
import { FormSelect } from '../FormSelect';
import { Input } from '../Input';
import type { PurchaseDiscountMode } from '../../utils/purchaseCheckout';
import { paymentRemainder } from '../../utils/purchaseCheckout';
import { formatNumber, taka } from '../../utils/currency';
import { AmountInWordsDisplay } from '../AmountInWordsDisplay';
import {useUiCopy} from '../../i18n/useUiCopy';
import { useTenantSettings } from '../../settings/TenantSettingsProvider';
import { purchasePaymentMethodsForToggle } from '../../utils/purchaseWorkflowRules';
import { isSherErpLiveModeActive } from '../../integration/shererp-live-store.ts';
import { useMoneyAccounts } from '../common/MoneyAccountPicker';
import {
  CASH_DRAWER_ID,
  evaluateMoneyOutflowGuard,
  filterMoneyAccountsForMethod,
  formatMoneyAccountOptionLabel,
  getPaymentMethodAvailability,
  resolveMoneyAccountById,
  type MoneyPaymentMethod,
} from '../../data/moneyAccountsStore';
import {
  filterPaymentMethodsBySettings,
  resolveDefaultAccountForMethod,
} from '../../utils/wave2WorkflowHelpers';

import {makePurchasePaymentRow,purchasePaymentAccounts,type PurchasePaymentMethod,type PurchasePaymentRow} from '../../utils/purchasePaymentMethods';
export {makePurchasePaymentRow,purchasePaymentAccounts} from '../../utils/purchasePaymentMethods';
export type {PurchasePaymentMethod,PurchasePaymentRow} from '../../utils/purchasePaymentMethods';

type Totals = {
  subtotal: number; discountAmt: number; net: number; total: number;
  rounding: number; roundingLabel: string; paidNum: number; due: number; excess: number;
};
type Props = {
  actionLabel?: string;
  hideAction?: boolean;
  hideDiscount?: boolean;
  enableChequeAdvance?: boolean;
  extraCostTotal?: number;
  actorRole?: string;
  totals: Totals;
  itemCount: number;
  discount: string;
  discountMode: PurchaseDiscountMode;
  onDiscount: (value: string) => void;
  onDiscountMode: (mode: PurchaseDiscountMode) => void;
  payments: PurchasePaymentRow[];
  onPayments: React.Dispatch<React.SetStateAction<PurchasePaymentRow[]>>;
  paidRef: React.RefObject<HTMLInputElement>;
  onComplete: () => void;
  additionalDetails?: React.ReactNode;
};

function Row({ label, value, muted = false }: { label: React.ReactNode; value: React.ReactNode; muted?: boolean }) {
  return (
    <div className={'flex items-center justify-between gap-3 text-sm ' + (muted ? 'text-ink-500' : 'text-ink-700')}>
      <span>{label}</span><span>{value}</span>
    </div>
  );
}

/** Same checkout controls as POS, with supplier-payable semantics. */
export function PurchasePaymentPanel(props: Props) {
  const { totals, payments, discountMode } = props;
  const {text,word,showHelper}=useUiCopy();
  const { state: settingsState } = useTenantSettings();
  const moneySettings = settingsState.sections.money;
  const liveMode = isSherErpLiveModeActive();
  const moneySnap = useMoneyAccounts();
  const availability = React.useMemo(
    () => getPaymentMethodAvailability(moneySnap.accounts),
    [moneySnap.accounts],
  );
  const rawAvailableMethods = purchasePaymentMethodsForToggle(props.enableChequeAdvance) as PurchasePaymentMethod[];
  const availableMethods = React.useMemo(() => {
    const standard = rawAvailableMethods.filter((m) => m !== 'Supplier Advance');
    const historical = payments.map((p) => p.method);
    const filtered = filterPaymentMethodsBySettings(
      standard,
      moneySettings.enabledPaymentMethods,
      historical,
    );
    return rawAvailableMethods.includes('Supplier Advance')
      ? [...filtered, 'Supplier Advance' as PurchasePaymentMethod]
      : filtered;
  }, [rawAvailableMethods, moneySettings.enabledPaymentMethods, payments]);
  const extraCostTotal = Math.max(0, Number(props.extraCostTotal) || 0);

  const accountOptionsForMethod = React.useCallback((method: PurchasePaymentMethod) => {
    if (method === 'Supplier Advance') {
      return [{ value: 'Supplier advance balance', label: text('Supplier advance balance', 'সরবরাহকারীর অগ্রিম জমা'), accountId: undefined as string | undefined }];
    }
    if (!liveMode) {
      return (purchasePaymentAccounts[method] ?? ['Default']).map((value) => ({
        value,
        label: value,
        accountId: method === 'Cash' ? CASH_DRAWER_ID : undefined,
      }));
    }
    const filterMethod: MoneyPaymentMethod = method === 'Cheque' ? 'Bank' : (method as MoneyPaymentMethod);
    const list = filterMoneyAccountsForMethod(moneySnap.accounts, filterMethod);
    return list.map((acc) => ({
      value: acc.name,
      label: formatMoneyAccountOptionLabel(acc, list),
      accountId: acc.id,
    }));
  }, [liveMode, moneySnap.accounts, text]);

  const isMethodEnabled = React.useCallback((method: PurchasePaymentMethod) => {
    if (!liveMode || method === 'Supplier Advance' || method === 'Cheque') return true;
    const key = method as MoneyPaymentMethod;
    return availability[key]?.enabled !== false;
  }, [liveMode, availability]);

  const updatePayment = (id: string, patch: Partial<PurchasePaymentRow>) => {
    props.onPayments((rows) => rows.map((row) => row.id === id ? { ...row, ...patch } : row));
  };
  const changeMethod = (id: string, method: PurchasePaymentMethod) => {
    const opts = accountOptionsForMethod(method);
    const filterMethod: MoneyPaymentMethod = method === 'Cheque' ? 'Bank' : (method as MoneyPaymentMethod);
    const preferredId =
      liveMode && method !== 'Supplier Advance'
        ? resolveDefaultAccountForMethod(filterMethod, moneySnap.accounts, {
            defaultBankId: moneySettings.defaultBank,
            defaultMobileId: moneySettings.defaultMobile,
          })
        : '';
    const first = (preferredId ? opts.find((o) => o.accountId === preferredId) : undefined) ?? opts[0];
    props.onPayments((rows) => rows.map((row) => row.id === id ? {
      ...row,
      method,
      account: first?.value ?? '',
      bankAccountId: method === 'Cash' || method === 'Supplier Advance' ? undefined : first?.accountId,
      depositAccountId: method === 'Cash' || method === 'Supplier Advance' ? undefined : first?.accountId,
      bankName: method === 'Cheque' ? (row.bankName || '') : undefined,
      chequeNumber: method === 'Cheque' ? (row.chequeNumber ?? '') : undefined,
      chequeDate: method === 'Cheque' ? (row.chequeDate ?? '') : undefined,
    } : row));
  };
  const methodLabel = (method: PurchasePaymentMethod) =>
    text(
      method,
      method === 'Cash'
        ? 'ক্যাশ'
        : method === 'Bank'
          ? 'ব্যাংক'
          : method === 'Card'
            ? 'কার্ড'
            : method === 'Cheque'
              ? 'চেক'
              : method === 'Supplier Advance'
                ? 'অগ্রিম জমা'
                : method,
    );

  return (
    <section data-testid="purchase-payment-panel" className="min-w-0 overflow-hidden rounded-xl border border-border bg-card shadow-card">
      <div className="grid min-w-0 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
        <div className="min-w-0 space-y-3 p-3 lg:border-r lg:border-border lg:p-4" data-purchase-payment-methods>

        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="text-sm font-medium text-ink">{word("payments")} {showHelper&&<span className="font-bn text-xs font-normal text-ink-500">· পেমেন্ট</span>}</p>
            <p className="text-[10.5px] text-ink-400">{word("paymentHint")}</p>
          </div>
          <Button type="button" size="sm" variant="outline"
            onClick={() => props.onPayments((rows) => [...rows, makePurchasePaymentRow(rows.length)])}>
            <Plus className="size-3.5" /> {word("add")}
          </Button>
        </div>

        <div className="space-y-2">
          {payments.map((payment, index) => {
            const rowMethods = availableMethods.includes(payment.method)
              ? availableMethods
              : [...availableMethods, payment.method];
            const accOptions = accountOptionsForMethod(payment.method);
            const selectedAccount = payment.method === 'Supplier Advance'
              ? undefined
              : resolveMoneyAccountById(
                  payment.bankAccountId || (payment.method === 'Cash' ? CASH_DRAWER_ID : undefined),
                  moneySnap.accounts,
                ) ?? (liveMode ? undefined : undefined);
            const rowAmount = parseFloat(payment.amount) || 0;
            const guard = liveMode && payment.method !== 'Supplier Advance' && payment.method !== 'Cheque'
              ? evaluateMoneyOutflowGuard({
                  account: selectedAccount,
                  amount: rowAmount,
                  actorRole: props.actorRole ?? 'owner',
                })
              : null;
            const noLiveAccount = liveMode && payment.method !== 'Cash' && payment.method !== 'Supplier Advance' && accOptions.length === 0;
            return (
            <div key={payment.id} data-purchase-payment-row={payment.method} className="rounded-lg border border-border bg-ink-50/40 p-2">
              <div className="grid grid-cols-[118px_minmax(0,1fr)_28px] gap-1.5">
                <FormSelect aria-label={text('Payment method ' + (index + 1),'পেমেন্টের মাধ্যম ' + (index + 1))} value={payment.method}
                  options={rowMethods.map(method => {
                    const enabled = isMethodEnabled(method);
                    return {
                      value: method,
                      label: enabled ? methodLabel(method) : `${methodLabel(method)} (${text('No account', 'হিসাব নেই')})`,
                      disabled: !enabled && method !== payment.method,
                    };
                  })}
                  onChange={(event) => changeMethod(payment.id, event.target.value as PurchasePaymentMethod)} />
                <FormSelect aria-label={text('Payment account ' + (index + 1),'পেমেন্টের হিসাব ' + (index + 1))}
                  value={payment.bankAccountId && accOptions.some((o) => o.accountId === payment.bankAccountId) ? payment.bankAccountId : payment.account}
                  disabled={noLiveAccount}
                  options={noLiveAccount
                    ? [{ value: '', label: text('No active account', 'কোনো সক্রিয় হিসাব নেই') }]
                    : accOptions.map((o) => ({ value: liveMode && o.accountId ? o.accountId : o.value, label: o.label }))}
                  onChange={(event) => {
                    const chosen = accOptions.find((o) => o.accountId === event.target.value || o.value === event.target.value);
                    updatePayment(payment.id, {
                      account: chosen?.value ?? event.target.value,
                      bankAccountId: payment.method === 'Cash' || payment.method === 'Supplier Advance' ? undefined : chosen?.accountId,
                      depositAccountId: payment.method === 'Cash' || payment.method === 'Supplier Advance' ? undefined : chosen?.accountId,
                    });
                  }} />
                <button type="button" disabled={payments.length === 1}
                  onClick={() => props.onPayments((rows) => rows.filter((row) => row.id !== payment.id))}
                  className="flex size-9 items-center justify-center rounded-md text-helper hover:bg-danger-bg hover:text-danger disabled:opacity-30"
                  aria-label={text('Remove payment ' + (index + 1),'পেমেন্ট সরান ' + (index + 1))}>
                  <Trash2 className="size-3.5" />
                </button>
              </div>
              {noLiveAccount && (
                <p role="status" className="mt-1.5 text-[11px] text-ink-500">
                  {text('No active account for this method. ', 'এই মাধ্যমের কোনো সক্রিয় হিসাব নেই। ')}
                  <Link to="/app/finance" className="font-medium text-teal-700 underline-offset-2 hover:underline">
                    {text('Add in Finance', 'ফাইন্যান্সে যোগ করুন')}
                  </Link>
                </p>
              )}
              {guard && guard.code !== 'OK' && guard.warning && (
                <p role="alert" data-guard-code={guard.code} className="mt-1.5 flex items-start gap-1.5 rounded-md bg-amber-50 px-2 py-1 text-[11px] text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                  <span>{guard.warning}</span>
                </p>
              )}
              {payment.method === 'Cheque' && (
                <div data-purchase-cheque-fields className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                  <Input
                    aria-label={text('Cheque number ' + (index + 1), 'চেক নম্বর ' + (index + 1))}
                    value={payment.chequeNumber ?? ''}
                    onChange={(event) => updatePayment(payment.id, { chequeNumber: event.target.value })}
                    placeholder={text('Cheque no.', 'চেক নম্বর')}
                    className="h-8 text-xs"
                  />
                  <Input
                    aria-label={text('Cheque bank ' + (index + 1), 'ব্যাংকের নাম ' + (index + 1))}
                    value={payment.bankName ?? ''}
                    onChange={(event) => updatePayment(payment.id, { bankName: event.target.value })}
                    placeholder={text('Bank name', 'ব্যাংকের নাম')}
                    className="h-8 text-xs"
                  />
                  <Input
                    type="date"
                    aria-label={text('Cheque date ' + (index + 1), 'চেকের তারিখ ' + (index + 1))}
                    value={payment.chequeDate ?? ''}
                    onChange={(event) => updatePayment(payment.id, { chequeDate: event.target.value })}
                    className="h-8 text-xs"
                  />
                </div>
              )}
              {payment.method === 'Supplier Advance' && (
                <p data-purchase-advance-hint className="mt-1.5 text-[11px] text-teal-700">
                  {text(
                    'Deducts from this supplier’s available advance balance (no cash/bank outflow).',
                    'সরবরাহকারীর আগের অগ্রিম জমা থেকে সমন্বয় হবে (নগদ/ব্যাংক খরচ হবে না)।',
                  )}
                </p>
              )}
              <div className="mt-1.5 flex items-center gap-1.5">
                <div className="relative min-w-0 flex-1">
                  <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-sm text-ink-400">৳</span>
                  <Input ref={index === 0 ? props.paidRef : undefined}
                    aria-label={text('Paid amount ' + (index + 1),'পরিশোধের টাকা ' + (index + 1))}
                    value={payment.amount}
                    onChange={(event) => updatePayment(payment.id, { amount: event.target.value.replace(/[^\d.]/g, '') })}
                    onKeyDown={(event) => event.key === 'Enter' && props.onComplete()}
                    inputMode="decimal" placeholder="0" className="h-9 pl-7 text-right font-medium" />
                </div>
                <button type="button" aria-label={text('Fill remaining payment ' + (index + 1),'বাকি টাকা পূরণ ' + (index + 1))} onClick={() => updatePayment(payment.id,
                  { amount: String(paymentRemainder(totals.total, payments, payment.id)) })}
                  className="h-9 rounded-md border border-border bg-card px-2 text-[10.5px] font-medium text-teal-700 hover:bg-teal-50">
                  {word('remaining')}
                </button>
              </div>
            </div>
            );
          })}
        </div>

        {props.additionalDetails && (
          <div className="border-t border-border pt-3" data-purchase-payment-additional>
            {props.additionalDetails}
          </div>
        )}

        </div>
        <div className="min-w-0 space-y-3 border-t border-border p-3 lg:border-t-0 lg:p-4" data-purchase-payment-summary>
      <div className="space-y-2">
        <Row label={text('Subtotal · ' + props.itemCount + ' products','পণ্যের মোট · ' + props.itemCount + 'টি')} value={taka(totals.subtotal, totals.subtotal % 1 ? 2 : 0)} />
        {!props.hideDiscount && <div className="flex items-center justify-between gap-3 text-[13px] text-ink-700">
          <span>{word('discount')} {showHelper&&<span className="font-bn text-xs text-ink-500">· ছাড়</span>}</span>
          <div className="flex items-center gap-1">
            <AnimatedSegmentedSwitch
              label={text("Discount type","ছাড়ের ধরন")}
              size="sm"
              value={discountMode}
              onChange={props.onDiscountMode}
              optionClassName="w-7 px-0"
              options={[
                { value: 'amount', label: '৳', ariaLabel: '৳' },
                { value: 'percent', label: '%', ariaLabel: '%' }
              ]}
            />
            <NumericInput aria-label={word("discount")} value={props.discount}
              onChange={(event) => props.onDiscount(event.target.value.replace(/[^\d.]/g, ''))}
              placeholder="0" inputMode="decimal"
              className="h-8 w-24 rounded-md border border-border bg-card px-2 text-right text-sm focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20" />
          </div>
        </div>
        }
        {totals.discountAmt > 0 &&
          <Row muted label={word("discountApplied")} value={'−' + taka(totals.discountAmt, totals.discountAmt % 1 ? 2 : 0)} />}
        <Row muted label={text(totals.roundingLabel,"রাউন্ডিং")}
          value={(totals.rounding >= 0 ? '+' : '−') + '৳' + formatNumber(Math.abs(totals.rounding), totals.rounding % 1 ? 2 : 0)} />
      </div>


      <div className="rounded-md border border-border bg-ink-50/40 px-3 py-2.5 text-ink" data-purchase-summary-total>
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-[13px] font-medium text-ink-600">{word('totalPayable')}{showHelper && <span className="font-bn text-[11px]"> · মোট</span>}</span>
          <span data-testid="purchase-net-total" className="min-w-0 text-right text-[23px] font-semibold leading-tight text-ink">{taka(totals.total)}</span>
        </div>
        <AmountInWordsDisplay amount={totals.total} variant="compact" className="!mt-1 !rounded-none !border-0 !bg-transparent !p-0" />
      </div>

        {extraCostTotal > 0 && (
          <div data-purchase-summary-extra-costs className="space-y-1 rounded-md border border-teal-200 bg-teal-50/45 px-3 py-2 text-xs">
            <div className="flex items-center justify-between gap-2 text-teal-800">
              <span>{text('Extra costs (Cash/Bank · capitalized)', 'অতিরিক্ত খরচ (ক্যাশ/ব্যাংক)')}</span>
              <span className="font-semibold">+{taka(extraCostTotal)}</span>
            </div>
            <div className="flex items-center justify-between gap-2 font-medium text-ink">
              <span>{text('Total landed inventory value', 'মোট ল্যান্ডেড স্টক মূল্য')}</span>
              <span>{taka(totals.total + extraCostTotal)}</span>
            </div>
          </div>
        )}

        <div className="space-y-1.5 border-t border-border pt-2.5">
          <Row label={text("Paid","পরিশোধ")} value={<span className="font-medium">{taka(totals.paidNum)}</span>} />
          <Row label={<span>{text("Supplier due","সরবরাহকারীকে দেনা")} {showHelper&&<span className="font-bn text-xs text-ink-500">বাকি</span>}</span>}
            value={<span className={totals.due > 0 ? 'font-semibold text-danger' : ''}>{taka(totals.due)}</span>} />
          {totals.excess > 0 &&
            <Row label={text("Overpayment","বেশি দেওয়া টাকা")} value={<span className="font-semibold text-danger">{taka(totals.excess)}</span>} />}
        </div>
        {totals.excess > 0 &&
          <p role="alert" className="flex items-start gap-2 rounded-lg bg-warning-bg p-2.5 text-xs text-warning">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
            {text("Purchase payments exceed the supplier bill. Reduce the amount before completing.","সরবরাহকারীর বিলের চেয়ে বেশি টাকা দেওয়া হয়েছে। সম্পন্ন করার আগে টাকা কমান।")}
          </p>}

        </div>
      </div>
      {!props.hideAction && <div className="border-t border-border px-3 py-3 lg:px-4">
        <Button type="button" data-erp-workflow-action="complete" onClick={props.onComplete}
          disabled={totals.total <= 0 || totals.excess > 0}
          className="h-12 w-full text-[15px] font-semibold">
          {props.actionLabel ? text(props.actionLabel,props.actionLabel==="Review payment"?"পেমেন্ট যাচাই করুন":props.actionLabel==="Complete purchase"?"ক্রয় সম্পন্ন করুন":props.actionLabel) : text("Complete purchase","ক্রয় সম্পন্ন করুন")} · {taka(totals.total)}
          <kbd className="ml-1 rounded border border-primary-foreground/40 px-1.5 text-[10px] font-medium">F9</kbd>
        </Button>

      </div>}
    </section>
  );
}

