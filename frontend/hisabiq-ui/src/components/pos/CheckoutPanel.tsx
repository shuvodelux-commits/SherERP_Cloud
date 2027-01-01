import {NumericInput} from '../NumericInput';
import {posMoney} from '../../utils/posCheckoutValidation';
import { isSherErpLiveModeActive } from '../../integration/shererp-live-store.ts';
import React from 'react';
import { Link } from 'react-router-dom';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { AlertTriangle, ArrowLeft, ChevronDown, FileClock, Plus, Trash2 } from 'lucide-react';
import { sababDuration, sababEase } from '../../motion/sababMotion';
import { Button } from '../Button';
import { AnimatedSegmentedSwitch } from '../layout/AnimatedSegmentedSwitch';
import type { ActionFeedbackState } from '../../hooks/useActionFeedback';
import { FormSelect } from '../FormSelect';
import { Input } from '../Input';
import { CustomerPicker } from './CustomerPicker';
import { useMoneyAccounts } from '../common/MoneyAccountPicker';
import {
  CASH_DRAWER_ID,
  filterMoneyAccountsForMethod,
  formatMoneyAccountOptionLabel,
  getPaymentMethodAvailability,
  type MoneyPaymentMethod,
} from '../../data/moneyAccountsStore';
import {
  filterPaymentMethodsBySettings,
  resolveDefaultAccountForMethod,
} from '../../utils/wave2WorkflowHelpers';
import type {
  DiscountMode,
  PosCustomerDetails,
  PosPaymentMethod,
  PosPaymentRow
} from '../../hooks/usePosCart';
import {
  makePosPaymentRow,
  posPaymentAccountsByMethod
} from '../../hooks/usePosCart';
import type { Party } from '../../types/erp';
import { formatNumber, taka } from '../../utils/currency';
import { AmountInWordsDisplay } from '../AmountInWordsDisplay';
import { useUiCopy } from '../../i18n/useUiCopy';
import { useTenantSettings } from '../../settings/TenantSettingsProvider';
import { InstallmentTermsPanel, type InstallmentTerms } from './InstallmentTermsPanel';
import {
  computePosDeliveryTotals,
  shouldShowPosInstallments,
  type DeliveryCostMode,
} from '../../utils/salesWorkflowRules';

export interface PosLocalDeliveryDraft {
  readonly deliveryManPayeeId: string;
  readonly deliveryManName: string;
  readonly deliveryManPhone: string;
  readonly deliveryCost: string;
  readonly deliveryCostMode: DeliveryCostMode;
  readonly saveDeliveryManAsPayee: boolean;
}

type Totals = {
  subtotal: number;
  discountAmt: number;
  total: number;
  rounding: number;
  roundingLabel?: string;
  paidNum: number;
  due: number;
  change: number;
  itemCount: number;
};

export type CheckoutPanelProps = {
  invoice: string;
  /** Display-only source/business date supplied by POS. */
  dateLabel?: string;
  totals: Totals;
  customer: Party | null;
  /** Net balance from the Customer ledger before this unsaved sale; positive = due, negative = advance. */
  previousCustomerBalance: number | null;
  onCustomer: (p: Party | null) => void;
  customerDetails: PosCustomerDetails;
  onCustomerDetails: (details: PosCustomerDetails) => void;
  discount: string;
  onDiscount: (v: string) => void;
  discountMode: DiscountMode;
  onDiscountMode: (m: DiscountMode) => void;
  payments: PosPaymentRow[];
  onPayments: React.Dispatch<React.SetStateAction<PosPaymentRow[]>>;
  onComplete: () => void;
  onClear: () => void;
  onSaveDraft?: () => void;
  draftFeedbackState?: ActionFeedbackState;
  onWarningAction?: () => void;
  warningActionLabel?: string;
  onBackToCart?: () => void;
  itemCountForBack?: number;
  paidRef: React.RefObject<HTMLInputElement>;
  completeLabel?: string;
  completeRef?: React.RefObject<HTMLButtonElement>;
  completeFeedbackState?: ActionFeedbackState;
  validationError?: string;
  availableCredit?: number;
  keepExcessAsAdvance?: boolean;
  onKeepExcessAsAdvance?: (next: boolean) => void;
  installment?: InstallmentTerms;
  localDelivery?: PosLocalDeliveryDraft;
  onLocalDelivery?: (next: PosLocalDeliveryDraft) => void;
  deliveryPayees?: readonly Party[];
  onQuickAddCustomer?:()=>void;
  /** When embedded inside handheld PosCheckoutSheet / 2-tab checkout view, omit outer card border/shadow. */
  sheetMode?: boolean;
};

const methods: PosPaymentMethod[] = ['Cash', 'Bank', 'bKash', 'Nagad', 'Card', 'Customer Credit'];

function Row({ label, value, muted = false }: { label: React.ReactNode; value: React.ReactNode; muted?: boolean }) {
  return (
    <div className={`flex items-center justify-between gap-3 text-sm ${muted ? 'text-ink-500' : 'text-ink-700'}`}>
      <span>{label}</span>
      <span>{value}</span>
    </div>
  );
}

export function CheckoutPanel(props: CheckoutPanelProps) {
  const { totals, customer, customerDetails, discountMode, payments } = props;
  const { language, text, word, showHelper } = useUiCopy();
  const reducedMotion = useReducedMotion();
  const { state: businessSettings } = useTenantSettings();
  const moneySettings = businessSettings.sections.money;
  const liveMode = isSherErpLiveModeActive();
  const moneySnap = useMoneyAccounts();
  const methodAvailability = React.useMemo(
    () => getPaymentMethodAvailability(moneySnap.accounts),
    [moneySnap.accounts],
  );
  const visibleMethodsForRow = React.useCallback((currentMethod: PosPaymentMethod): PosPaymentMethod[] => {
    const standard = methods.filter((m) => m !== 'Customer Credit');
    const historical = payments.map((p) => p.method).concat(currentMethod);
    const filtered = filterPaymentMethodsBySettings(
      standard,
      moneySettings.enabledPaymentMethods,
      historical,
    );
    return [...filtered, 'Customer Credit'];
  }, [moneySettings.enabledPaymentMethods, payments]);
  const liveOptionsForMethod = React.useCallback((method: PosPaymentMethod) => {
    if (method === 'Customer Credit') {
      return [{ value: 'Customer credit', label: text('Customer credit', 'ক্রেতার অগ্রিম জমা'), accountId: undefined as string | undefined }];
    }
    const candidates = filterMoneyAccountsForMethod(moneySnap.accounts, method as MoneyPaymentMethod);
    return candidates.map((account) => ({
      value: account.name,
      label: formatMoneyAccountOptionLabel(account, candidates),
      accountId: account.id,
    }));
  }, [moneySnap.accounts, text]);
  const optionsForMethod = React.useCallback((method: PosPaymentMethod) => {
    if (liveMode) return liveOptionsForMethod(method);
    return posPaymentAccountsByMethod[method].map((value) => ({
      value,
      label: value === 'Cash counter' ? text('Cash counter', 'ক্যাশ কাউন্টার') : value === 'Customer credit' ? text('Customer credit', 'ক্রেতার অগ্রিম জমা') : value,
      accountId: method === 'Cash' ? CASH_DRAWER_ID : undefined,
    }));
  }, [liveMode, liveOptionsForMethod, text]);
  const defaultOptionForMethod = React.useCallback((method: PosPaymentMethod) => {
    const opts = optionsForMethod(method);
    if (!liveMode || method === 'Customer Credit') return opts[0];
    const preferredId = resolveDefaultAccountForMethod(method as MoneyPaymentMethod, moneySnap.accounts, {
      defaultBankId: moneySettings.defaultBank,
      defaultMobileId: moneySettings.defaultMobile,
    });
    return opts.find((o) => o.accountId === preferredId) ?? opts[0];
  }, [liveMode, moneySettings.defaultBank, moneySettings.defaultMobile, moneySnap.accounts, optionsForMethod]);
  const isMethodEnabled = React.useCallback((method: PosPaymentMethod) => {
    if (!liveMode || method === 'Customer Credit') return true;
    return methodAvailability[method as MoneyPaymentMethod]?.enabled !== false;
  }, [liveMode, methodAvailability]);
  const salesFields = businessSettings.sections.sales;
  const showInstallmentUi = shouldShowPosInstallments(salesFields.enableInstallments);
  const showLocalDeliveryUi = salesFields.enableLocalDelivery === true && Boolean(props.localDelivery && props.onLocalDelivery);
  const deliveryCostNum = parseFloat(props.localDelivery?.deliveryCost ?? '') || 0;
  const deliveryCalc = computePosDeliveryTotals({
    basePayable: totals.total,
    deliveryCost: showLocalDeliveryUi ? deliveryCostNum : 0,
    deliveryCostMode: props.localDelivery?.deliveryCostMode ?? 'shop_owner',
  });
  // A new credit customer still needs a phone for the existing due-sale checks.
  const showCustomerPhone = salesFields.customerPhone || (totals.due > 0 && !customer);
  const showGuardian = salesFields.guardian;
  const showAddress = salesFields.address;
  const visibleCustomerFields = [text('Name', 'নাম'),
    ...(showCustomerPhone ? [text('Phone', 'ফোন')] : []),
    ...(showGuardian ? [text('Guardian', 'অভিভাবক')] : []),
    ...(showAddress ? [text('Address', 'ঠিকানা')] : [])].join(' · ');
  const hasCreditCustomer = Boolean(customer || (customerDetails.name.trim() && customerDetails.phone.trim()));
  const dueWithoutCustomer = totals.due > 0 && !hasCreditCustomer && totals.total > 0;
  const quick = [500, 1000, 2000, 5000].filter((n) => n >= totals.total * 0.2);
  const [customerDetailsOpen,setCustomerDetailsOpen] = React.useState(false);
  const [localDeliveryOpen, setLocalDeliveryOpen] = React.useState(false);
  const customerDetailsId=React.useId();
  const localDeliveryId=React.useId();

  const updatePayment = (id: string, patch: Partial<PosPaymentRow>) => {
    props.onPayments((rows) => rows.map((row) => row.id === id ? { ...row, ...patch } : row));
  };

  const changeMethod = (id: string, method: PosPaymentMethod) => {
    const first = defaultOptionForMethod(method);
    props.onPayments((rows) => rows.map((row) => row.id === id ? {
      ...row,
      method,
      account: first?.value ?? '',
      accountId: first?.accountId,
      depositAccountId: method === 'Cash' || method === 'Customer Credit' ? undefined : first?.accountId,
    } : row));
  };

  const setSinglePayment = (amount: number, method: PosPaymentMethod = payments[0]?.method ?? 'Cash') => {
    const first = defaultOptionForMethod(method);
    const preserveCurrent = payments[0]?.method === method && Boolean(payments[0]?.account);
    props.onPayments([{
      ...makePosPaymentRow(0, method),
      account: preserveCurrent ? payments[0].account : (first?.value ?? ''),
      accountId: preserveCurrent ? payments[0].accountId : first?.accountId,
      depositAccountId: method === 'Cash' || method === 'Customer Credit'
        ? undefined
        : (preserveCurrent ? payments[0].depositAccountId : first?.accountId),
      amount: String(amount)
    }]);
  };

  const fillRemaining = (rowId: string) => {
    const otherPaid = payments
      .filter((payment) => payment.id !== rowId)
      .reduce((sum, payment) => sum + (posMoney(payment.amount) || 0), 0);
    updatePayment(rowId, { amount: String(Math.max(totals.total - otherPaid, 0)) });
  };

  const updateDetails = (patch: Partial<PosCustomerDetails>) => {
    props.onCustomerDetails({ ...customerDetails, ...patch });
  };

  return (
    <aside data-pos-checkout aria-label={text('Sale checkout','বিক্রির টাকা নিন')} className={props.sheetMode ? 'flex min-w-0 flex-col bg-card' : 'flex min-w-0 flex-col rounded-xl border border-border bg-card shadow-card'}>
      <div className="space-y-2 border-b border-border p-2.5">
        {!props.sheetMode && (
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold leading-tight text-ink">{props.invoice}</p>
              <p className="truncate text-[11px] text-ink-500">{props.dateLabel}{isSherErpLiveModeActive() ? '' : ` · ${text('POS preview','বিক্রির প্রিভিউ')}`}</p>
            </div>
            <button type="button" onClick={props.onClear} className="hisabiq-pos-pressable flex min-h-7 shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs text-ink-500 hover:bg-danger-bg hover:text-danger">
              <Trash2 className="size-3.5" /> {word("clear")}
            </button>
          </div>
        )}
        {props.sheetMode && props.onBackToCart && (
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              data-testid="pos-checkout-back-to-cart"
              onClick={props.onBackToCart}
              className="hisabiq-pos-pressable inline-flex min-h-8 items-center gap-1 rounded-md px-1.5 py-1 text-xs font-semibold text-primary hover:bg-teal-50"
            >
              <ArrowLeft className="size-3.5" />
              {text(`Back to Cart (${props.itemCountForBack ?? totals.itemCount})`, `কার্টে ফিরুন (${props.itemCountForBack ?? totals.itemCount})`)}
            </button>
            <div className="flex shrink-0 items-center gap-1.5">
              <span className="text-[11px] text-ink-500">{props.invoice}</span>
              {(props.itemCountForBack ?? totals.itemCount) > 0 && (
                <button type="button" onClick={props.onClear} className="hisabiq-pos-pressable flex min-h-7 shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs text-ink-500 hover:bg-danger-bg hover:text-danger">
                  <Trash2 className="size-3.5" /> {word("clear")}
                </button>
              )}
            </div>
          </div>
        )}

        <div className="flex min-w-0 items-center gap-1.5">
          <div className="min-w-0 flex-1">
            <CustomerPicker guardComposition value={customer} onChange={props.onCustomer} previousBalance={props.previousCustomerBalance} />
          </div>
          {props.onQuickAddCustomer && (
            <Button type="button" size="sm" variant="outline" onClick={props.onQuickAddCustomer}
              className="size-9 shrink-0 px-0 text-teal-700"
              aria-label={text('Quick add customer', 'নতুন ক্রেতা যোগ করুন')}
              title={text('Quick add customer', 'নতুন ক্রেতা যোগ করুন')}>
              <Plus className="size-4" />
            </Button>
          )}
        </div>

        {showInstallmentUi && props.installment && <AnimatedSegmentedSwitch
          label={text('Sale type','বিক্রির ধরন')}
          value={props.installment.mode}
          onChange={(mode) => props.installment?.onModeChange(mode)}
          fullWidth
          options={[
            { value: 'Regular', label: text('Regular sale','সাধারণ বিক্রি') },
            { value: 'Installment', label: text('Installment sale','কিস্তিতে বিক্রি') }
          ]}
        />}

        <section className="rounded-lg border border-border bg-ink-50/50">
          <button type="button" data-testid="pos-invoice-details-toggle"
            aria-expanded={customerDetailsOpen} aria-controls={customerDetailsId}
            onClick={()=>setCustomerDetailsOpen(open=>!open)}
            className="hisabiq-pos-pressable flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal-500">
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-baseline gap-x-1.5 text-[12px] font-semibold leading-tight text-ink">
                <span>{word("invoiceCustomer")}</span>
                {showHelper && <span className="font-bn text-[11px] font-normal text-ink-500">ক্রেতার তথ্য</span>}
              </span>
              {!customerDetailsOpen && <span className="mt-0.5 block truncate text-[11px] text-ink-500">
                {customerDetails.name.trim() || (showCustomerPhone && customerDetails.phone.trim())
                  ? [customerDetails.name.trim(), showCustomerPhone ? customerDetails.phone.trim() : ''].filter(Boolean).join(' · ')
                  : visibleCustomerFields}
              </span>}
            </span>
            <ChevronDown aria-hidden="true" className={'size-4 shrink-0 text-ink-500 transition-transform duration-200 motion-reduce:transition-none '+
              (customerDetailsOpen?'rotate-180':'')}/>
          </button>
          <AnimatePresence initial={false}>
            {customerDetailsOpen && (
              <motion.div
                id={customerDetailsId}
                key="customer-details"
                initial={reducedMotion ? false : { opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={reducedMotion ? { opacity: 0 } : { opacity: 0, height: 0 }}
                transition={{ duration: reducedMotion ? 0 : sababDuration.normal, ease: sababEase.out }}
                className="overflow-hidden border-t border-border"
              >
                <div className="px-2.5 pb-2.5 pt-2">
                  <div data-pos-customer-fields className="grid gap-2 sm:grid-cols-2">
                    <Input
                      value={customerDetails.name}
                      onChange={(event) => updateDetails({ name: event.target.value })}
                      placeholder={word("customerName")}
                      aria-label={word("customerName")}
                      className="h-9"
                    />
                    {showCustomerPhone && (
                    <Input
                      value={customerDetails.phone}
                      onChange={(event) => updateDetails({ phone: event.target.value })}
                      placeholder={word("phone")}
                      aria-label={word("customerPhone")}
                      className="h-9"
                    />
                    )}
                    {showGuardian && (
                    <Input
                      value={customerDetails.guardianName}
                      onChange={(event) => updateDetails({ guardianName: event.target.value })}
                      placeholder={word("guardianName")}
                      aria-label={word("guardianName")}
                      className="h-9"
                    />
                    )}
                    {showAddress && (
                    <Input
                      value={customerDetails.address}
                      onChange={(event) => updateDetails({ address: event.target.value })}
                      placeholder={word("address")}
                      aria-label={word("customerAddress")}
                      className="h-9"
                    />
                    )}
                  </div>
                  <p className="mt-2 text-[11px] text-ink-500">{word("customerOptional")}</p>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </section>

        {showLocalDeliveryUi && props.localDelivery && props.onLocalDelivery && (
          <section data-testid="pos-local-delivery-section" className="rounded-lg border border-border bg-ink-50/50">
            <button
              type="button"
              data-testid="pos-local-delivery-toggle"
              aria-expanded={localDeliveryOpen}
              aria-controls={localDeliveryId}
              onClick={() => setLocalDeliveryOpen((open) => !open)}
              className="hisabiq-pos-pressable flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal-500"
            >
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-baseline gap-x-1.5 text-[12px] font-semibold leading-tight text-ink">
                  <span>{text('Local delivery', 'লোকাল ডেলিভারি')}</span>
                  {showHelper && <span className="font-bn text-[11px] font-normal text-ink-500">ডেলিভারি ম্যান ও খরচ</span>}
                </span>
                {!localDeliveryOpen && (
                  <span className="mt-0.5 block truncate text-[11px] text-ink-500">
                    {props.localDelivery.deliveryManName.trim() || deliveryCostNum > 0
                      ? [
                          props.localDelivery.deliveryManName.trim(),
                          deliveryCostNum > 0 ? taka(deliveryCostNum) : '',
                        ].filter(Boolean).join(' · ')
                      : text('Delivery man & cost (optional)', 'ডেলিভারি ম্যান ও খরচ (ঐচ্ছিক)')}
                  </span>
                )}
              </span>
              <ChevronDown
                aria-hidden="true"
                className={'size-4 shrink-0 text-ink-500 transition-transform duration-200 motion-reduce:transition-none ' + (localDeliveryOpen ? 'rotate-180' : '')}
              />
            </button>
            <AnimatePresence initial={false}>
              {localDeliveryOpen && (
                <motion.div
                  id={localDeliveryId}
                  key="local-delivery-fields"
                  initial={reducedMotion ? false : { opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: 'auto' }}
                  exit={reducedMotion ? { opacity: 0 } : { opacity: 0, height: 0 }}
                  transition={{ duration: reducedMotion ? 0 : sababDuration.normal, ease: sababEase.out }}
                  className="overflow-hidden border-t border-border"
                >
                  <div className="space-y-2 px-2.5 pb-2.5 pt-2">
                    <FormSelect
                      aria-label={text('Saved delivery man (Payee)', 'সংরক্ষিত ডেলিভারি ম্যান (পেয়ি)')}
                      value={props.localDelivery.deliveryManPayeeId}
                      onChange={(event) => {
                        const payeeId = event.target.value;
                        const found = (props.deliveryPayees ?? []).find((p) => p.id === payeeId);
                        props.onLocalDelivery?.({
                          ...props.localDelivery!,
                          deliveryManPayeeId: payeeId,
                          deliveryManName: found ? found.name : props.localDelivery!.deliveryManName,
                          deliveryManPhone: found ? found.phone : props.localDelivery!.deliveryManPhone,
                          saveDeliveryManAsPayee: false,
                        });
                      }}
                      options={[
                        { value: '', label: text('Walk-in delivery man (enter below)', 'ওয়াক-ইন ডেলিভারি ম্যান (নিচে লিখুন)') },
                        ...(props.deliveryPayees ?? []).map((p) => ({
                          value: p.id,
                          label: p.phone ? `${p.name} · ${p.phone}` : p.name,
                        })),
                      ]}
                    />
                    <div className="grid gap-2 sm:grid-cols-2">
                      <Input
                        value={props.localDelivery.deliveryManName}
                        onChange={(event) =>
                          props.onLocalDelivery?.({
                            ...props.localDelivery!,
                            deliveryManPayeeId: '',
                            deliveryManName: event.target.value,
                          })
                        }
                        placeholder={text('Delivery man name', 'ডেলিভারি ম্যানের নাম')}
                        aria-label={text('Delivery man name', 'ডেলিভারি ম্যানের নাম')}
                        className="h-9"
                      />
                      <Input
                        value={props.localDelivery.deliveryManPhone}
                        onChange={(event) =>
                          props.onLocalDelivery?.({
                            ...props.localDelivery!,
                            deliveryManPhone: event.target.value,
                          })
                        }
                        placeholder={text('Delivery man phone', 'ডেলিভারি ম্যানের ফোন')}
                        aria-label={text('Delivery man phone', 'ডেলিভারি ম্যানের ফোন')}
                        className="h-9"
                      />
                    </div>
                    {!props.localDelivery.deliveryManPayeeId && props.localDelivery.deliveryManName.trim() && (
                      <label className="flex cursor-pointer items-center gap-2 text-[11px] text-ink-600">
                        <input
                          type="checkbox"
                          className="size-3.5 rounded border-ink-300 accent-teal-700"
                          checked={props.localDelivery.saveDeliveryManAsPayee}
                          onChange={(event) =>
                            props.onLocalDelivery?.({
                              ...props.localDelivery!,
                              saveDeliveryManAsPayee: event.target.checked,
                            })
                          }
                        />
                        <span>{text('+ Save as Payee (creates no payable)', '+ পেয়ি হিসেবে সংরক্ষণ করুন (বাকি তৈরি হবে না)')}</span>
                      </label>
                    )}
                    <div className="grid gap-2 sm:grid-cols-[96px_minmax(0,1fr)]">
                      <NumericInput
                        aria-label={text('Delivery cost', 'ডেলিভারি খরচ')}
                        value={props.localDelivery.deliveryCost}
                        onChange={(event) =>
                          props.onLocalDelivery?.({
                            ...props.localDelivery!,
                            deliveryCost: event.target.value,
                          })
                        }
                        placeholder="৳ 0"
                        inputMode="decimal"
                        className="h-9 rounded-md border border-border px-2 text-right text-sm focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                      />
                      <FormSelect
                        aria-label={text('Delivery cost mode', 'ডেলিভারি খরচের ধরন')}
                        value={props.localDelivery.deliveryCostMode}
                        onChange={(event) =>
                          props.onLocalDelivery?.({
                            ...props.localDelivery!,
                            deliveryCostMode: event.target.value as DeliveryCostMode,
                          })
                        }
                        options={[
                          { value: 'shop_owner', label: text('Shop Owner (Expense)', 'দোকান বহন (খরচ)') },
                          { value: 'customer_add', label: text('Customer (+Invoice)', 'ক্রেতা (+বিলে যুক্ত)') },
                          { value: 'customer_direct', label: text('Customer (Direct)', 'ক্রেতা (সরাসরি)') },
                        ]}
                      />
                    </div>
                    {deliveryCostNum > 0 && (
                      <p className="text-[11px] text-ink-500">
                        {props.localDelivery.deliveryCostMode === 'shop_owner'
                          ? text(`Auto-posts ${taka(deliveryCalc.shopCashExpense)} Cash Expense; Customer invoice unchanged.`, `স্বয়ংক্রিয়ভাবে ${taka(deliveryCalc.shopCashExpense)} নগদ খরচ হবে; ক্রেতার বিল অপরিবর্তিত।`)
                          : props.localDelivery.deliveryCostMode === 'customer_add'
                            ? text(`Adds ${taka(deliveryCalc.addedToInvoice)} to Customer Invoice (separate from product COGS).`, `ক্রেতার বিলে ${taka(deliveryCalc.addedToInvoice)} যোগ হবে (পণ্যের খরচ থেকে আলাদা)।`)
                            : text(`Prints "${taka(deliveryCalc.directMemoAmount)} (Customer Collect — Direct)" memo only; zero Cash/Due impact.`, `বিলে শুধু "${taka(deliveryCalc.directMemoAmount)} (ক্রেতা সরাসরি)" লেখা থাকবে; ক্যাশ/বাকিতে প্রভাব নেই।`)}
                      </p>
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </section>
        )}
      </div>

      <div className="space-y-1 px-2.5 py-1.5">
        <Row label={text(`Subtotal · ${totals.itemCount} items`, `পণ্যের মোট · ${totals.itemCount}টি`)} value={taka(totals.subtotal, totals.subtotal % 1 ? 2 : 0)} />
        <div className="flex items-center justify-between gap-2 text-[13px] text-ink-700">
          <span>{word("discount")}</span>
          <div className="flex items-center gap-1">
            <AnimatedSegmentedSwitch
              label={word("discount")}
              value={discountMode}
              onChange={props.onDiscountMode}
              optionClassName="w-8 px-0"
              options={[
                { value: 'amount', label: '৳', ariaLabel: '৳' },
                { value: 'percent', label: '%', ariaLabel: '%' }
              ]}
            />
            <NumericInput
              aria-label={word("discount")}
              value={props.discount}
              onChange={(event) => props.onDiscount(event.target.value)}
              placeholder="0"
              inputMode="decimal"
              className="h-9 w-24 rounded-md border border-border px-2 text-right text-sm focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
            />
          </div>
        </div>
        {totals.discountAmt > 0 && <Row muted label={word("discountApplied")} value={`−${taka(totals.discountAmt, totals.discountAmt % 1 ? 2 : 0)}`} />}
        <Row muted label={language === "Bangla" ? (totals.roundingLabel ? "রাউন্ডিং" : word("rounding")) : (totals.roundingLabel || word("rounding"))} value={`${totals.rounding >= 0 ? '+' : '−'}৳${formatNumber(Math.abs(totals.rounding), totals.rounding % 1 ? 2 : 0)}`} />
        {showLocalDeliveryUi && deliveryCalc.addedToInvoice > 0 && (
          <Row muted label={text('Delivery charge', 'ডেলিভারি চার্জ')} value={`+${taka(deliveryCalc.addedToInvoice)}`} />
        )}
      </div>

      <div data-pos-payable className="border-y border-primary/20 bg-primary/[0.08] px-3 py-2.5 text-ink">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[13px] font-semibold text-primary">
            {word("totalPayable")} {showHelper && <span className="font-bn text-xs font-normal text-primary/75">· মোট</span>}
          </span>
          <p className="text-right text-xl font-bold leading-tight tracking-tight text-primary">{taka(totals.total)}</p>
        </div>
        <AmountInWordsDisplay amount={totals.total} variant="plain" language={language} label={text('In words','কথায়')} />
      </div>

      {showInstallmentUi && props.installment?.mode==='Installment' && <div className="px-2.5 pt-2">
        <InstallmentTermsPanel terms={props.installment}
          invoiceTotalPaisa={Math.round(totals.total*100)}
          paidPaisa={Math.round(totals.paidNum*100)}/>
      </div>}
      <div className="space-y-1.5 p-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-[13px] font-medium leading-tight text-ink">{word("payments")} {showHelper && <span className="font-bn text-[11px] font-normal text-ink-500">· পেমেন্ট</span>}</p>
            <p className="truncate text-[11px] text-ink-400">{word("paymentHint")}</p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => props.onPayments((rows) => [...rows, makePosPaymentRow(rows.length)])}>
            <Plus className="size-3.5" /> {word("add")}
          </Button>
        </div>

        <div className="space-y-1.5">
          {payments.map((payment, index) => {
            const accOptions = optionsForMethod(payment.method);
            const noLiveAccount = liveMode && payment.method !== 'Cash' && payment.method !== 'Customer Credit' && accOptions.length === 0;
            return (
            <div key={payment.id} className="rounded-lg border border-border bg-ink-50/40 p-1.5">
              <div data-pos-payment-row="" className="grid grid-cols-[92px_minmax(0,1fr)_36px] gap-1.5">
                <FormSelect
                  aria-label={text(`Payment method ${index+1}`,`পেমেন্টের মাধ্যম ${index+1}`)}
                  value={payment.method}
                  onChange={(event) => changeMethod(payment.id, event.target.value as PosPaymentMethod)}
                  options={visibleMethodsForRow(payment.method).map(method => {
                    const enabled = isMethodEnabled(method);
                    const baseLabel = text(method, method === "Cash" ? "ক্যাশ" : method === "Bank" ? "ব্যাংক" : method === "Card" ? "কার্ড" : method === "Customer Credit" ? "ক্রেতার অগ্রিম জমা" : method);
                    return {
                      value: method,
                      label: enabled ? baseLabel : `${baseLabel} (${text('No account', 'হিসাব নেই')})`,
                      disabled: !enabled && method !== payment.method,
                    };
                  })}
                />
                <FormSelect
                  data-pos-payment-account=""
                  aria-label={text(`Payment account ${index+1}`,`পেমেন্টের হিসাব ${index+1}`)}
                  disabled={noLiveAccount}
                  value={payment.accountId && accOptions.some((o) => o.accountId === payment.accountId) ? payment.accountId : payment.account}
                  onChange={(event) => {
                    const chosen = accOptions.find((o) => o.accountId === event.target.value || o.value === event.target.value);
                    updatePayment(payment.id, {
                      account: chosen?.value ?? event.target.value,
                      accountId: chosen?.accountId,
                      depositAccountId: payment.method === 'Cash' || payment.method === 'Customer Credit' ? undefined : chosen?.accountId,
                    });
                  }}
                  options={noLiveAccount
                    ? [{ value: '', label: text('No active account', 'কোনো সক্রিয় হিসাব নেই') }]
                    : accOptions.map((opt) => ({
                        value: liveMode && opt.accountId ? opt.accountId : opt.value,
                        label: opt.label,
                      }))}
                />
                <button
                  type="button"
                  data-pos-payment-remove=""
                  disabled={payments.length === 1}
                  onClick={() => props.onPayments((rows) => rows.filter((row) => row.id !== payment.id))}
                  className="hisabiq-pos-pressable flex size-9 items-center justify-center rounded-md text-helper hover:bg-danger-bg hover:text-danger disabled:opacity-30"
                  aria-label={text(`Remove payment ${index + 1}`, `পেমেন্ট ${index + 1} সরান`)}>
                  <Trash2 className="size-3.5" />
                </button>
              </div>
              {noLiveAccount && (
                <p role="status" className="mt-1 text-[11px] text-ink-500">
                  {text('No active account found for this method. ', 'এই মাধ্যমের কোনো সক্রিয় হিসাব নেই। ')}
                  <Link to="/app/finance" className="font-medium text-teal-700 underline-offset-2 hover:underline">
                    {text('Add in Finance', 'ফাইন্যান্সে যোগ করুন')}
                  </Link>
                </p>
              )}
              <div className="mt-1.5 flex items-center gap-1.5">
                <div className="relative min-w-0 flex-1">
                  <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-sm text-ink-400">৳</span>
                  <Input
                    ref={index === 0 ? props.paidRef : undefined}
                    value={payment.amount}
                    onChange={(event) => updatePayment(payment.id, { amount: event.target.value })}
                    onKeyDown={(event) => {if(event.key === 'Enter'&&!props.validationError&&!dueWithoutCustomer&&totals.total>0)props.onComplete();}}
                    inputMode="decimal"
                    placeholder="0"
                    className="h-9 pl-7 text-right font-medium"
                    aria-label={text(`Payment amount ${index + 1}`, `পেমেন্টের পরিমাণ ${index + 1}`)}
                  />
                </div>
                <button
                  type="button"
                  onClick={() => fillRemaining(payment.id)}
                  className="hisabiq-pos-pressable h-9 rounded-md border border-border bg-card px-2 text-[11px] font-medium text-teal-700 hover:bg-teal-50">
                  {word("remaining")}
                </button>
              </div>
            </div>
          );})}
        </div>

        <div className="flex flex-wrap gap-1">
          {props.installment?.mode!=='Installment' && <button type="button" onClick={() => setSinglePayment(totals.total)} className="hisabiq-pos-pressable h-8 rounded-md border border-teal-200 bg-teal-50 px-2 text-xs font-medium text-teal-800 hover:bg-teal-100">
            {word("exact")}
          </button>}
          {quick.map((amount) => (
            <button type="button" key={amount} onClick={() => setSinglePayment(amount, 'Cash')} className="hisabiq-pos-pressable h-8 rounded-md border border-border px-2 text-xs font-medium text-ink-700 hover:bg-ink-50">
              ৳{formatNumber(amount)}
            </button>
          ))}
        </div>

        <div data-pos-summary-strip="" className="grid grid-cols-3 gap-1.5 rounded-lg bg-ink-50 px-2.5 py-1.5 text-center">
          <div className="min-w-0">
            <span className="block truncate text-[11px] text-ink-500">{word("paid")}</span>
            <span className="block truncate text-xs font-semibold text-ink">{taka(totals.paidNum)}</span>
          </div>
          <div className="min-w-0 border-x border-border/70 px-1">
            <span className="block truncate text-[11px] text-ink-500" title={word("changeToReturn")}>{text("Change", "ফেরত")}</span>
            <span className={`block truncate text-xs font-semibold ${totals.change > 0 ? 'text-success' : 'text-ink'}`}>{taka(totals.change)}</span>
          </div>
          <div className="min-w-0">
            <span className="block truncate text-[11px] text-ink-500">{word("due")}</span>
            <span className={`block truncate text-xs font-semibold ${totals.due > 0 ? 'text-danger' : 'text-ink'}`}>{taka(totals.due)}</span>
          </div>
        </div>
        {totals.change > 0 && props.onKeepExcessAsAdvance && (Boolean(customer) || (Boolean(customerDetails.name.trim()) && Boolean(customerDetails.phone.trim()))) && (
          <label
            data-testid="pos-keep-excess-advance"
            className="flex cursor-pointer items-center gap-2 rounded-lg border border-teal-200/80 bg-teal-50/70 px-2.5 py-1.5 text-xs text-teal-900"
          >
            <input
              type="checkbox"
              className="size-3.5 rounded border-teal-400 accent-teal-700"
              checked={Boolean(props.keepExcessAsAdvance)}
              onChange={(event) => props.onKeepExcessAsAdvance?.(event.target.checked)}
            />
            <span className="min-w-0 flex-1">
              {text(
                `Keep ${taka(totals.change)} excess as Customer Advance`,
                `অতিরিক্ত ${taka(totals.change)} ক্রেতার অগ্রিম জমা রাখুন`,
              )}
            </span>
          </label>
        )}
        {payments.some(row=>row.method==='Customer Credit')&&<p className="text-xs text-ink-500">
          {text('Verified customer credit available','ক্রেতার যাচাই করা অগ্রিম জমা')}: {taka(props.availableCredit??0)}.
          {!isSherErpLiveModeActive() && <>{' '}{text('Preview only; this does not spend the credit.','শুধু প্রিভিউ; এতে জমা টাকা খরচ হবে না।')}</>}
        </p>}
        {props.validationError && (props.onWarningAction ? (
          <button
            type="button"
            data-testid="pos-checkout-warning-btn"
            role="alert"
            onClick={props.onWarningAction}
            className="hisabiq-pos-pressable flex w-full items-center justify-between gap-2 rounded-lg bg-danger-bg p-2 text-left text-xs font-medium text-danger hover:opacity-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger"
          >
            <span className="min-w-0 flex-1">{props.validationError}</span>
            <span className="shrink-0 whitespace-nowrap font-semibold underline underline-offset-2">{props.warningActionLabel || text('Fix →', 'ঠিক করুন →')}</span>
          </button>
        ) : (
          <p role="alert" className="rounded-lg bg-danger-bg p-2 text-xs text-danger">{props.validationError}</p>
        ))}

        {dueWithoutCustomer && (
          <div className="flex items-start gap-2 rounded-lg bg-warning-bg p-2 text-xs text-warning" role="status">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
            <div className="min-w-0">
              <p>{text("Enter customer name + phone, or select an existing customer, to record", "বাকি রাখতে ক্রেতার নাম ও ফোন দিন অথবা আগের ক্রেতা বাছুন। বাকি টাকা:")} {taka(totals.due)} {language !== "Bangla" && "as due."}</p>
              {!customerDetailsOpen && <button type="button" onClick={()=>setCustomerDetailsOpen(true)}
                className="mt-1 min-h-6 rounded-sm py-0.5 font-semibold underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warning">
                {text('Enter customer details','ক্রেতার তথ্য দিন')}
              </button>}
            </div>
          </div>
        )}

        <div className="flex items-center gap-1.5">
          {props.onSaveDraft && (
            <Button
              type="button"
              variant="outline"
              data-testid="pos-save-draft-btn"
              onClick={props.onSaveDraft}
              feedbackState={props.draftFeedbackState}
              workingLabel={text('Saving…','রাখা হচ্ছে…')}
              successLabel={text('Saved','রাখা হয়েছে')}
              errorLabel={text('Retry','আবার চেষ্টা করুন')}
              disabled={totals.itemCount === 0 || Boolean(props.validationError)}
              className="hisabiq-pos-pressable h-10 shrink-0 gap-1 px-2.5 text-xs font-semibold"
            >
              <FileClock className="size-3.5" aria-hidden="true" />
              {text('Draft','খসড়া')}
            </Button>
          )}
          <div className="min-w-0 flex-1">
            <Button
              type="button"
              data-erp-workflow-action="complete"
              ref={props.completeRef}
              onClick={props.onComplete}
              feedbackState={props.completeFeedbackState}
              workingLabel={text('Processing…','প্রক্রিয়া চলছে…')}
              successLabel={text('Completed','সম্পন্ন')}
              errorLabel={text('Retry','আবার চেষ্টা করুন')}
              disabled={totals.total === 0 || dueWithoutCustomer || Boolean(props.validationError) || (props.installment?.mode==='Installment' && !customer)}
              className="h-10 w-full gap-2 px-3 text-sm font-semibold disabled:bg-ink-100 disabled:text-ink-600 disabled:opacity-100">
              <span data-pos-complete-copy className="flex min-w-0 flex-1 items-center justify-center gap-x-1 whitespace-nowrap leading-5 text-[13px]">
                <span className="truncate">{props.completeLabel ?? word('completeSale')}</span>
                <span className="shrink-0 tabular-nums">{taka(totals.total)}</span>
              </span>
              <kbd className="hidden shrink-0 rounded border border-primary-foreground/40 px-1.5 text-[11px] font-medium 2xl:inline-block">F9</kbd>
            </Button>
          </div>
        </div>
      </div>
    </aside>
  );
}

