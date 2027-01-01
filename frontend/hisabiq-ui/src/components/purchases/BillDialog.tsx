import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {useUiCopy} from '../../i18n/useUiCopy';
import { useTenantSettings } from '../../settings/TenantSettingsProvider';
import { isSherErpLiveModeActive, persistSherErpQuickOwnerCashIn } from '../../integration/shererp-live-store.ts';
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
  type ExpenseVoucherInput,
} from '../../utils/wave2WorkflowHelpers';
import { AlertTriangle, Plus, Trash2 } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../Dialog';
import { Button } from '../Button';
import { useActionFeedback } from '../../hooks/useActionFeedback';
import { Input } from '../Input';
import { FormSelect } from '../FormSelect';
import { QuickAddSelect } from '../QuickAddSelect';
import { PhotoUploader } from '../products/PhotoUploader';
import { availableParties, availableExpenseCategories, createPreviewParty, createPreviewExpenseCategory } from '../../data/erpDemoStore';
import { products } from '../../data/products';
import { stockLots } from '../../data/productInventory';
import { salesInvoices } from '../../data/sales';
import { expenseCategories } from '../../data/purchases';
import type { Expense, Party, PaymentMethod, PaymentSplit, Product, Purchase } from '../../types/erp';
import { AppDatePicker } from '../AppDateRangePicker';
import { businessToday, expenseDateIso } from '../../utils/dateRange';
import { validateBusinessDate, toPaisa } from '../../utils/partyPayment';
import { taka } from '../../utils/currency';
import { AmountInWordsDisplay } from '../AmountInWordsDisplay';
import { duplicateSerials, normalizeSerials, requiredSerialCount } from '../../utils/productFeatures';

type BillDialogProps = {
  mode: 'purchase' | 'expense';
  open: boolean;
  onOpenChange: (open: boolean) => void;
  nextRef: string;
  onSavePurchase: (p: Purchase) => void | Promise<void>;
  onSaveExpense: (e: Expense) => void | Promise<void>;
  /** Optional Wave 2 Server-First multi-line EXP- voucher submit callback. */
  onSaveExpenseVoucher?: (voucher: ExpenseVoucherInput) => void | Promise<void>;
  expense?: Expense | null;
  onSaveCorrection?: (e: Expense, reason: string) => void | Promise<void>;
};

type ExpenseLineDraft = {
  id: string;
  category: string;
  payee: string;
  note: string;
  amount: string;
  /** Blank = 100% paid; numeric value < amount marks this line as partial/Due. */
  paid: string;
  /** Hidden by default; toggled via opt-in `+ Payment` button. */
  showLinePayment: boolean;
  payments: PaymentRow[];
};

type PurchaseLine = {
  id: string;
  productId: string;
  bigQty: string;
  smallQty: string;
  unitCost: string;
  serialText: string;
  batchNumber: string;
  manufactureDate: string;
  expiryDate: string;
};

type StandardPaymentMethod = Exclude<PaymentMethod, 'Customer Credit'>;

type PaymentRow = {
  id: string;
  method: StandardPaymentMethod;
  account: string;
  accountId?:string;
  amount: string;
};

const methods: StandardPaymentMethod[] = ['Cash', 'bKash', 'Nagad', 'Bank', 'Card'];
const accountsByMethod: Record<StandardPaymentMethod, string[]> = {
  Cash: ['Cash counter'],
  Bank: ['Dutch-Bangla Bank · 4582'],
  Card: ['Dutch-Bangla Bank · 4582'],
  bKash: ['bKash Business · 01711•••412'],
  Nagad: ['Nagad Merchant · 01819•••771'],
  'Mobile Banking': [],
  Cheque: [],
  'Supplier Advance': [],
};

function currentStockProducts(): Product[] {
  return products.filter((product) => product.kind !== 'Service');
}

function productFor(line: PurchaseLine): Product | undefined {
  const stock = currentStockProducts();
  return stock.find((product) => product.id === line.productId) ?? stock[0];
}

function lineBaseQty(line: PurchaseLine): number {
  const product = productFor(line);
  const big = parseFloat(line.bigQty) || 0;
  const small = parseFloat(line.smallQty) || 0;
  return product?.altUnit ? big * product.altUnit.factor + small : small;
}

function lineTotal(line: PurchaseLine): number {
  return lineBaseQty(line) * (parseFloat(line.unitCost) || 0);
}

function quantityLabel(line: PurchaseLine): string {
  const product = productFor(line);
  const unit = product?.unit ?? 'Pcs';
  const big = parseFloat(line.bigQty) || 0;
  const small = parseFloat(line.smallQty) || 0;
  if (!product?.altUnit) return `${small || 0} ${unit}`;
  const parts: string[] = [];
  if (big) parts.push(`${big} ${product.altUnit.unit}`);
  if (small) parts.push(`${small} ${unit}`);
  return parts.length ? parts.join(' ') : `0 ${unit}`;
}

function newPaymentRow(seedIndex = 0, method: StandardPaymentMethod = 'Cash'): PaymentRow {
  return {
    id: `payment-${Date.now()}-${seedIndex}`,
    method,
    account: isSherErpLiveModeActive() && method !== 'Cash' ? '' : (accountsByMethod[method][0] ?? ''),
    accountId: method === 'Cash' && isSherErpLiveModeActive() ? CASH_DRAWER_ID : undefined,
    amount: ''
  };
}

function newLine(seedIndex = 1): PurchaseLine {
  const stock = currentStockProducts();
  const product = stock.length > 0 ? stock[seedIndex % stock.length] : undefined;
  return {
    id: `line-${Date.now()}-${seedIndex}`,
    productId: product?.id ?? '',
    bigQty: product?.altUnit ? '1' : '',
    smallQty: product?.altUnit ? '0' : '1',
    unitCost: String(product?.purchasePrice ?? 0),
    serialText: '',
    batchNumber: '',
    manufactureDate: '',
    expiryDate: ''
  };
}

function newExpenseLine(defaultCategory: string, seedIndex = 0, overrides: Partial<ExpenseLineDraft> = {}): ExpenseLineDraft {
  return {
    id: `exp-line-${Date.now()}-${seedIndex}`,
    category: defaultCategory,
    payee: '',
    note: '',
    amount: '',
    paid: '',
    showLinePayment: false,
    payments: [newPaymentRow(seedIndex)],
    ...overrides,
  };
}

function expenseLineAmount(line: ExpenseLineDraft): number {
  const v = parseFloat(line.amount);
  return Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : 0;
}

function expenseLinePaidTarget(line: ExpenseLineDraft): number {
  const amt = expenseLineAmount(line);
  if (amt <= 0) return 0;
  if (line.paid.trim() === '') return amt;
  const p = parseFloat(line.paid);
  if (!Number.isFinite(p) || p < 0) return 0;
  return Math.min(amt, Math.round(p * 100) / 100);
}

export function BillDialog({ mode, open, onOpenChange, nextRef, onSavePurchase, onSaveExpense, onSaveExpenseVoucher, expense, onSaveCorrection }: BillDialogProps) {
  const {text,word,showHelper}=useUiCopy();
  const { state: settingsState } = useTenantSettings();
  const moneySettings = settingsState.sections.money;
  const liveMode = isSherErpLiveModeActive();
  const moneySnap = useMoneyAccounts();
  const methodAvailability = useMemo(
    () => getPaymentMethodAvailability(moneySnap.accounts),
    [moneySnap.accounts],
  );
  const today = businessToday();
  const [partyOptions, setPartyOptions] = useState<Party[]>(() => availableParties().filter((item) => item.roles.some((role) => mode === 'purchase' ? role === 'Supplier' || role === 'Vendor' : role === 'Payee' || role === 'Vendor')));
  const [party, setParty] = useState(() => {
    if (mode === 'expense') return '';
    const initialList = availableParties().filter((item) => item.roles.some((role) => role === 'Supplier' || role === 'Vendor'));
    return initialList[0]?.name ?? '';
  });
  const [categoryOptions, setCategoryOptions] = useState(availableExpenseCategories);
  const [category, setCategory] = useState(() => {
    const cats = availableExpenseCategories();
    return cats[2] ?? cats[0] ?? expenseCategories[0] ?? '';
  });
  const [expenseLines, setExpenseLines] = useState<ExpenseLineDraft[]>(() => {
    const cats = availableExpenseCategories();
    return [newExpenseLine(cats[2] ?? cats[0] ?? expenseCategories[0] ?? '', 0)];
  });
  const [date, setDate] = useState(today);
  const [backdateReason, setBackdateReason] = useState('');
  const [description, setDescription] = useState('');
  const [referenceNo, setReferenceNo] = useState('');
  const [notes, setNotes] = useState('');
  const [amount, setAmount] = useState('');
  const [paymentRows, setPaymentRows] = useState<PaymentRow[]>([newPaymentRow()]);
  const [photos, setPhotos] = useState<string[]>([]);
  const [lines, setLines] = useState<PurchaseLine[]>([newLine()]);
  const [error, setError] = useState('');
  const [cashTopUpBusy, setCashTopUpBusy] = useState(false);
  const [correctionReason, setCorrectionReason] = useState('');
  const [review, setReview] = useState(false);
  const {
    state: saveFeedbackState,
    run: runSaveFeedback,
    reset: resetSaveFeedback,
    triggerSuccess: triggerSaveSuccess,
    triggerError: triggerSaveError,
  } = useActionFeedback();
  useEffect(() => { setReview(false); }, [amount, expenseLines, paymentRows, party, category, date, description, notes, photos, correctionReason]);
  // Initialize source values before the correction dialog becomes visible.
  useLayoutEffect(() => {
    if (!open) return;
    resetSaveFeedback();
    const options = availableParties().filter(item => item.status !== 'Inactive' && item.roles.some(role => mode === 'purchase' ? role === 'Supplier' || role === 'Vendor' : role === 'Payee' || role === 'Vendor'));
    const categories = availableExpenseCategories();
    const defaultCat = expense?.category ?? categories[0] ?? '';
    setPartyOptions(options); setCategoryOptions(categories); setError(''); setCorrectionReason('');
    setDate(expense ? expenseDateIso(expense.date) : businessToday()); setBackdateReason('');
    setParty(mode === 'purchase' ? (options[0]?.name ?? '') : (expense?.payee ?? ''));
    setCategory(defaultCat);
    setDescription(expense?.note ?? ''); setReferenceNo(''); setNotes('');
    setAmount(expense ? String(expense.amount) : ''); setPhotos(expense?.receipt ? [expense.receipt] : []);
    setExpenseLines([
      newExpenseLine(defaultCat, 0, {
        payee: expense?.payee ?? '',
        note: expense?.note ?? '',
        amount: expense ? String(expense.amount) : '',
        paid: expense && expense.paid < expense.amount ? String(expense.paid) : '',
        showLinePayment: false,
      }),
    ]);
    const payments = expense?.payments?.length ? expense.payments : expense && expense.paid > 0 ? [{ id: 'legacy-' + expense.id, method: expense.method, amount: expense.paid, account: '' }] : [];
    setPaymentRows(payments.length ? payments.map(row => ({ id: row.id, method: row.method as StandardPaymentMethod, amount: String(row.amount), account: row.account ?? '', accountId:'accountId' in row?row.accountId:undefined })) : [newPaymentRow()]);
  }, [open, expense, mode]);

  const isBackdated = date < today && !expense;
  const list = partyOptions;
  const purchaseTotal = useMemo(() => lines.reduce((sum, line) => sum + lineTotal(line), 0), [lines]);
  const expenseLinesTotal = useMemo(
    () => Math.round(expenseLines.reduce((sum, line) => sum + expenseLineAmount(line), 0) * 100) / 100,
    [expenseLines],
  );
  const expenseExpectedPaid = useMemo(
    () => Math.round(expenseLines.reduce((sum, line) => sum + expenseLinePaidTarget(line), 0) * 100) / 100,
    [expenseLines],
  );
  const perLineOverrideTotal = useMemo(
    () =>
      expenseLines.reduce((sum, line) => {
        if (!line.showLinePayment) return sum;
        return sum + line.payments.reduce((s, r) => s + Math.round((Number(r.amount) || 0) * 100), 0);
      }, 0) / 100,
    [expenseLines],
  );
  const totalNum = mode === 'purchase' ? purchaseTotal : expenseLinesTotal;
  const commonPaymentTotal = paymentRows.reduce((sum, row) => sum + Math.round((Number(row.amount) || 0) * 100), 0) / 100;
  const paymentTotal = mode === 'expense'
    ? Math.round((commonPaymentTotal + perLineOverrideTotal) * 100) / 100
    : commonPaymentTotal;
  const paidNum = Math.min(paymentTotal, totalNum);
  const due = Math.max(Math.round((totalNum - paidNum) * 100) / 100, 0);
  const overpaid = Math.max(Math.round((paymentTotal - totalNum) * 100) / 100, 0);

  const visibleMethodsForRow = (rowMethod: StandardPaymentMethod): StandardPaymentMethod[] => {
    const base: StandardPaymentMethod[] = [
      ...methods,
      ...(expense?.payments?.some((p) => p.method === 'Mobile Banking') ? (['Mobile Banking'] as StandardPaymentMethod[]) : []),
    ];
    const historical = [
      ...(expense?.payments?.map((p) => p.method) ?? []),
      ...(expense?.method ? [expense.method] : []),
      rowMethod,
    ];
    return filterPaymentMethodsBySettings(base, moneySettings.enabledPaymentMethods, historical);
  };

  const resolvePreferredAccount = (method: StandardPaymentMethod) => {
    if (!liveMode) {
      return {
        name: accountsByMethod[method][0] ?? '',
        id: method === 'Cash' ? CASH_DRAWER_ID : undefined,
      };
    }
    const preferredId = resolveDefaultAccountForMethod(method as MoneyPaymentMethod, moneySnap.accounts, {
      defaultBankId: moneySettings.defaultBank,
      defaultMobileId: moneySettings.defaultMobile,
    });
    const matched = preferredId
      ? moneySnap.accounts.find((a) => a.id === preferredId)
      : filterMoneyAccountsForMethod(moneySnap.accounts, method as MoneyPaymentMethod)[0];
    return {
      name: matched?.name ?? '',
      id: matched?.id,
    };
  };

  const updatePayment = (id: string, patch: Partial<PaymentRow>) => {
    setPaymentRows((rows) => rows.map((row) => row.id === id ? { ...row, ...patch } : row));
  };
  const originalPayment=(row:PaymentRow)=>expense?.payments?.find(saved=>saved.id===row.id&&saved.method===row.method);
  const paymentAccountEntries=(row:PaymentRow)=>{
    const saved=originalPayment(row);
    if (!liveMode) {
      return [...new Set([...accountsByMethod[row.method],...(saved?.account?[saved.account]:[])])].map((name) => ({
        value: name,
        label: name,
        accountId: row.method === 'Cash' ? CASH_DRAWER_ID : (saved?.account === name ? saved.accountId : undefined),
      }));
    }
    const candidates = filterMoneyAccountsForMethod(moneySnap.accounts, row.method as MoneyPaymentMethod);
    const listEntries: Array<{ value: string; label: string; accountId?: string }> = candidates.map((acc) => ({
      value: acc.name,
      label: formatMoneyAccountOptionLabel(acc, candidates),
      accountId: acc.id,
    }));
    if (saved?.account && !listEntries.some((entry) => entry.value === saved.account || (saved.accountId && entry.accountId === saved.accountId))) {
      listEntries.push({ value: saved.account, label: saved.account, accountId: saved.accountId });
    }
    return listEntries;
  };
  const paymentAccountOptions=(row:PaymentRow)=>paymentAccountEntries(row).map((entry) => entry.value);

  const changePaymentMethod = (id: string, method: StandardPaymentMethod) => {
    const preferred = resolvePreferredAccount(method);
    setPaymentRows((rows) => rows.map((row) => row.id === id ? {
      ...row,
      method,
      account: preferred.name,
      accountId: preferred.id,
    } : row));
  };

  const updateExpenseLine = (id: string, patch: Partial<ExpenseLineDraft>) => {
    setExpenseLines((current) =>
      current.map((line, idx) => {
        if (line.id !== id) return line;
        const next = { ...line, ...patch };
        if (idx === 0) {
          if (patch.category !== undefined) setCategory(patch.category);
          if (patch.amount !== undefined) setAmount(patch.amount);
          if (patch.note !== undefined) setDescription(patch.note);
        }
        return next;
      }),
    );
  };

  const changeExpenseLinePaymentMethod = (lineId: string, rowId: string, method: StandardPaymentMethod) => {
    const preferred = resolvePreferredAccount(method);
    setExpenseLines((current) =>
      current.map((line) =>
        line.id !== lineId
          ? line
          : {
              ...line,
              payments: line.payments.map((row) =>
                row.id === rowId
                  ? { ...row, method, account: preferred.name, accountId: preferred.id }
                  : row,
              ),
            },
      ),
    );
  };

  const updateExpenseLinePayment = (lineId: string, rowId: string, patch: Partial<PaymentRow>) => {
    setExpenseLines((current) =>
      current.map((line) =>
        line.id !== lineId
          ? line
          : {
              ...line,
              payments: line.payments.map((row) => (row.id === rowId ? { ...row, ...patch } : row)),
            },
      ),
    );
  };

  const paymentSplits: PaymentSplit[] = [
    ...paymentRows,
    ...(mode === 'expense'
      ? expenseLines.flatMap((line) => (line.showLinePayment ? line.payments : []))
      : []),
  ]
    .filter((row) => (parseFloat(row.amount) || 0) > 0)
    .map((row) => ({
      id: row.id,
      method: row.method,
      amount: parseFloat(row.amount),
      ...(row.accountId?{accountId:row.accountId}:{}),
      ...(row.account ? { account: row.account } : {})
    }));

  const updateLine = (id: string, patch: Partial<PurchaseLine>) => {
    setLines((current) => current.map((line) => line.id === id ? { ...line, ...patch } : line));
  };

  const changeLineProduct = (id: string, name: string) => {
    const stock = currentStockProducts();
    const product = stock.find((item) => item.name === name) ?? stock[0];
    if (!product) return;
    setLines((current) =>
      current.map((line) =>
        line.id === id
          ? {
              ...line,
              productId: product.id,
              bigQty: product.altUnit ? '1' : '',
              smallQty: product.altUnit ? '0' : '1',
              unitCost: String(product.purchasePrice),
              serialText: '',
              batchNumber: '',
              manufactureDate: '',
              expiryDate: ''
            }
          : line
      )
    );
  };

  const reset = () => {
    setDate(today);
    setBackdateReason('');
    setDescription('');
    setReferenceNo('');
    setNotes('');
    setAmount('');
    setExpenseLines([newExpenseLine(categoryOptions[0] ?? expenseCategories[0] ?? '', 0)]);
    setPaymentRows([newPaymentRow()]);
    setPhotos([]);
    setLines([newLine()]);
    setError('');
  };

  const save = () => {
    try {
      validateBusinessDate(date);
      toPaisa(totalNum, mode === 'expense' ? 'Expense amount' : 'Amount');
      const allActivePayRows = [
        ...paymentRows,
        ...(mode === 'expense'
          ? expenseLines.flatMap((l) => (l.showLinePayment ? l.payments : []))
          : []),
      ];
      for (const row of allActivePayRows) {
        if (!row.amount.trim()) continue;
        toPaisa(Number(row.amount), 'Payment');
        if (Number(row.amount) > 0 && !paymentAccountOptions(row).includes(row.account)) throw new Error(text('Choose a valid payment account.','সঠিক পেমেন্টের হিসাব বাছুন।'));
      }
      if (mode === 'purchase') {
        if (!party.trim()) throw new Error(text('Choose a supplier.','সরবরাহকারী বাছুন।'));
      } else {
        for (const line of expenseLines) {
          if (!line.category.trim()) throw new Error(text('Choose an expense category for every line.','প্রতিটি লাইনের জন্য খরচের ধরন বাছুন।'));
          toPaisa(Number(line.amount), 'Expense amount');
          if (line.paid.trim() !== '') {
            const pVal = Number(line.paid);
            if (!Number.isFinite(pVal) || pVal < 0 || pVal > Number(line.amount)) {
              throw new Error(text('Line paid amount cannot exceed line amount.','লাইনের পরিশোধিত টাকা খরচের চেয়ে বেশি হতে পারবে না।'));
            }
          }
        }
      }
      if (expense && !correctionReason.trim()) throw new Error(text('Enter a reason for the correction.','সংশোধনের কারণ লিখুন।'));
    } catch (e) { setError(e instanceof Error ? e.message : text('Review the entered amounts.','টাকার পরিমাণগুলো আবার দেখুন।')); return; }
    if (!totalNum) {
      setError(mode === 'purchase' ? text('Add at least one purchase item with quantity and cost.','অন্তত একটি পণ্যের পরিমাণ ও কেনা দাম দিন।') : text('Enter the expense amount.','খরচের টাকা লিখুন।'));
      return;
    }
    if (isBackdated && !backdateReason.trim()) {
      setError(text('Enter a reason for the backdated transaction.','আগের তারিখে লেখার কারণ দিন।'));
      return;
    }
    if (paymentTotal > totalNum) {
      setError(text(`Payments exceed the transaction total by ${taka(paymentTotal - totalNum)}.`,`মোট টাকার চেয়ে ${taka(paymentTotal - totalNum)} বেশি পরিশোধ হয়েছে।`));
      return;
    }

    if (mode === 'expense' && !review) {setError('');setReview(true);return;}
    const selectedParty = list.find((item) => item.name === party);
    if (mode === 'purchase' && !selectedParty) { setError(text('Choose an active supplier.','চালু সরবরাহকারী বাছুন।')); return; }
    if (mode === 'purchase') {
      const existingSerials = [
        ...stockLots.flatMap((lot) => lot.serials ?? []),
        ...salesInvoices.flatMap((invoice) => invoice.lines.flatMap((line) => line.serials ?? []))
      ];
      const enteredAcrossLines: string[] = [];
      for (const line of lines.filter((item) => lineBaseQty(item) > 0)) {
        const product = productFor(line);
        if (!product) continue;
        const serials = normalizeSerials(line.serialText);
        const duplicate = duplicateSerials(serials, [...existingSerials, ...enteredAcrossLines]);
        if (duplicate.length) {
          setError(`${product.name}: duplicate serial ${duplicate[0]}.`);
          return;
        }
        const required = requiredSerialCount(product, lineBaseQty(line));
        if (required > 0 && !Number.isInteger(lineBaseQty(line))) {
          setError(`${product.name}: Required serial tracking needs a whole base-unit quantity.`);
          return;
        }
        if (required > 0 && serials.length !== required) {
          setError(`${product.name}: ${required} unique serials required, ${serials.length} entered.`);
          return;
        }
        if (product.expiry?.enabled && product.expiry.dateRequired && !line.expiryDate) {
          setError(`${product.name}: expiry date is required.`);
          return;
        }
        if (line.manufactureDate && line.expiryDate && line.expiryDate <= line.manufactureDate) {
          setError(`${product.name}: expiry date must be after manufacture date.`);
          return;
        }
        enteredAcrossLines.push(...serials);
      }
      const items = lines
        .filter((line) => lineBaseQty(line) > 0)
        .map((line) => `${productFor(line)?.name ?? 'Item'} · ${quantityLabel(line)}`)
        .join(', ');

      const purchaseResult = onSavePurchase({
        id: `pu${Date.now()}`,
        ref: nextRef,
        date: new Date(date + 'T12:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }),
        supplierId: selectedParty?.id ?? '',
        supplier: party,
        items: items || 'Items not itemised',
        total: totalNum,
        paid: paidNum,
        payments: paymentSplits,
        receipt: photos[0],
        inventoryLines: lines
          .filter((line) => lineBaseQty(line) > 0)
          .map((line) => ({
            productId: line.productId,
            quantity: lineBaseQty(line),
            serials: normalizeSerials(line.serialText).length ? normalizeSerials(line.serialText) : undefined,
            batchNumber: line.batchNumber.trim() || undefined,
            manufactureDate: line.manufactureDate || undefined,
            expiryDate: line.expiryDate || undefined
          }))
      });
      if (purchaseResult && typeof (purchaseResult as Promise<unknown>).then === 'function') {
        void runSaveFeedback(async () => {
          await purchaseResult;
          reset();
        }).catch((e) => {
          setError(e instanceof Error ? e.message : text('Could not save the purchase.','ক্রয় সংরক্ষণ করা যায়নি।'));
        });
        return;
      }
      triggerSaveSuccess();
    } else {
      const firstLine = expenseLines[0];
      const primaryCategory = firstLine?.category || category;
      const primaryPayee = (firstLine?.payee || party || '').trim();
      const matchedPrimaryPayee = primaryPayee
        ? list.find((item) => item.name === primaryPayee)
        : undefined;
      const combinedNote = [
        expenseLines.length > 1
          ? expenseLines.map((l) => `${l.category}: ${taka(expenseLineAmount(l))}${l.note ? ` (${l.note})` : ''}`).join('; ')
          : (firstLine?.note || description),
        referenceNo ? `Ref: ${referenceNo}` : '',
        notes,
      ].filter(Boolean).join(' · ');
      const saved: Expense = {
        ...expense,
        id: expense?.id ?? `e${Date.now()}`,
        ref: expense?.ref ?? nextRef,
        date: new Date(date + 'T12:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }),
        category: primaryCategory,
        payee: primaryPayee,
        payeeId: matchedPrimaryPayee?.id ?? (expense?.payee === primaryPayee ? expense?.payeeId : undefined),
        note: combinedNote || 'Expense',
        amount: totalNum,
        paid: paidNum,
        method: paymentSplits[0]?.method ?? 'Cash',
        payments: paymentSplits,
        receipt: photos[0],
        backdateReason: expense?.backdateReason ?? (isBackdated ? backdateReason.trim() : undefined)
      };
      const commonVoucherPayments = paymentRows
        .filter((row) => (parseFloat(row.amount) || 0) > 0)
        .map((row) => ({
          method: row.method,
          amount: parseFloat(row.amount),
          ...(row.account ? { account: row.account } : {}),
          ...(row.accountId ? { bankAccountId: row.accountId } : {}),
        }));
      const voucherPayload: ExpenseVoucherInput = {
        date,
        reference: referenceNo.trim() || undefined,
        notes: [notes, isBackdated && backdateReason.trim() ? `Backdate: ${backdateReason.trim()}` : ''].filter(Boolean).join(' · '),
        items: expenseLines.map((line) => {
          const linePayeeName = (line.payee || party || '').trim();
          const lineParty = linePayeeName ? list.find((item) => item.name === linePayeeName) : undefined;
          const linePayLegs = line.showLinePayment
            ? line.payments
                .filter((row) => (parseFloat(row.amount) || 0) > 0)
                .map((row) => ({
                  method: row.method,
                  amount: parseFloat(row.amount),
                  ...(row.account ? { account: row.account } : {}),
                  ...(row.accountId ? { bankAccountId: row.accountId } : {}),
                }))
            : [];
          return {
            categoryName: line.category.trim(),
            ...(lineParty?.id ? { payeeId: lineParty.id } : {}),
            payeeName: linePayeeName,
            amount: expenseLineAmount(line),
            paid: expenseLinePaidTarget(line),
            notes: line.note.trim(),
            ...(linePayLegs.length > 0 ? { payments: linePayLegs } : {}),
          };
        }),
        payments: commonVoucherPayments,
      };
      try {
        let expenseResult: void | Promise<void>;
        if (expense && onSaveCorrection) {
          if (!review) { setReview(true); setError(''); return; }
          expenseResult = onSaveCorrection(saved, correctionReason);
        } else if (!expense && onSaveExpenseVoucher) {
          expenseResult = onSaveExpenseVoucher(voucherPayload);
        } else {
          expenseResult = onSaveExpense(saved);
        }
        if (expenseResult && typeof (expenseResult as Promise<unknown>).then === 'function') {
          void runSaveFeedback(async () => {
            await expenseResult;
            reset();
          }).catch((e) => {
            setError(e instanceof Error ? e.message : text('Could not save the expense.','খরচ সংরক্ষণ করা যায়নি।'));
          });
          return;
        }
        triggerSaveSuccess();
      } catch (e) {
        triggerSaveError();
        setError(e instanceof Error ? e.message : text('Could not save the expense.','খরচ সংরক্ষণ করা যায়নি।'));
        return;
      }
    }

    reset();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent role="dialog" aria-label={mode === 'purchase' ? text('New purchase','নতুন ক্রয়') : expense ? text('Correct expense','খরচ সংশোধন') : text('Add expense','খরচ যোগ করুন')} className={mode === 'purchase' ? 'max-h-[92vh] overflow-y-auto sm:max-w-4xl scrollbar-thin' : 'max-h-[92vh] overflow-y-auto sm:max-w-2xl scrollbar-thin'}>
        <DialogHeader>
          <DialogTitle>
            {mode === 'purchase' ? text('New purchase','নতুন ক্রয়') : expense ? text('Correct expense','খরচ সংশোধন') : text('Add expense','খরচ যোগ করুন')}{' '}
            {showHelper&&<span className="font-bn text-sm font-normal text-ink-500">{mode === 'purchase' ? 'ক্রয়' : 'খরচ'}</span>}
          </DialogTitle>
          <DialogDescription>
            {expense?.ref ?? nextRef}{!isSherErpLiveModeActive() && ` · ${text('Sample mode — changes stay in this browser.', 'নমুনা মোড — পরিবর্তন শুধু এই ব্রাউজারে থাকবে।')}`}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="block text-[13px] font-medium text-ink">
            {mode === 'purchase'
              ? text('Supplier','সরবরাহকারী')
              : text('Payee (optional)','টাকা প্রাপক (ঐচ্ছিক)')}
            <div className="mt-1.5">
              <QuickAddSelect label={mode === 'purchase' ? text('Supplier','সরবরাহকারী') : text('Payee (optional)','টাকা প্রাপক (ঐচ্ছিক)')} value={party} options={list.map((item) => item.name)} onChange={setParty} showContact
                onCreate={(name, phone, area) => {
                  const newParty: Party = { id: 'quick-' + Date.now(), name, phone, area, roles: [mode === 'purchase' ? 'Supplier' : 'Payee'], balance: 0, lastActivity: 'Just now', avatarColor: '#0D7C74' };
                  createPreviewParty(newParty);
                  setPartyOptions((items) => [...items, newParty]);
                  setParty(name);
                }} />
            </div>
          </div>

          <label className="block text-[13px] font-medium text-ink">
            {mode === 'purchase' ? text('Purchase date','কেনার তারিখ') : text('Expense date','খরচের তারিখ')}
            <AppDatePicker className="mt-1.5" label={mode === 'purchase' ? text('Purchase date','কেনার তারিখ') : text('Expense date','খরচের তারিখ')} value={date} onChange={setDate} />
          </label>

          {expense && mode === 'expense' && (
            <div
              role="status"
              data-testid="expense-edit-reversal-warning"
              className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200 sm:col-span-2"
            >
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <span>
                {text(
                  'Saving edits will reverse prior Cash/Bank payment legs (posting cash adjustments to today’s Open Cash Session without modifying closed sessions) and re-post the updated voucher.',
                  'সংশোধন সংরক্ষণ করলে আগের ক্যাশ/ব্যাংক লেনদেন রিভার্স হয়ে (বন্ধ সেশন না বদলে আজকের খোলা ক্যাশ সেশনে সমন্বয় করে) নতুন ভাউচার হিসেবে পোস্ট হবে।',
                )}
              </span>
            </div>
          )}

          {isBackdated && (
            <label className="block text-[13px] font-medium text-ink sm:col-span-2">
              {text('Reason for backdating','আগের তারিখে লেখার কারণ')} <span className="text-danger">*</span>
              <Input
                className="mt-1.5"
                value={backdateReason}
                onChange={(event) => setBackdateReason(event.target.value)}
                placeholder={text("Why is this transaction being entered with an earlier date?","আগের তারিখ দেওয়ার কারণ লিখুন")}
              />
            </label>
          )}
        </div>

        {mode === 'purchase' ? (
          <div className="overflow-hidden rounded-xl border border-border">
            <div className="flex items-center justify-between border-b border-border bg-ink-50/60 px-3 py-2">
              <div>
                <p className="text-[13px] font-medium text-ink">{word('products')}</p>
                <p className="text-[11px] text-ink-500">{text('Purchase in large + small units where a conversion exists.','বড় ও ছোট একক থাকলে দুটোতেই পণ্য কিনতে পারবেন।')}</p>
              </div>
              <Button size="sm" variant="outline" onClick={() => setLines((current) => [...current, newLine(current.length + 1)])}>
                <Plus className="size-4" /> {text('Add product','পণ্য যোগ করুন')}
              </Button>
            </div>

            <div className="divide-y divide-border">
              {lines.map((line, index) => {
                const product = productFor(line);
                if (!product) return null;
                const total = lineTotal(line);
                return (
                  <div key={line.id} className="grid gap-2 p-3 lg:grid-cols-[1.7fr_1.25fr_120px_120px_32px] lg:items-end">
                    <label className="text-[12px] font-medium text-ink">
                      {index + 1}. Product
                      <FormSelect
                        className="mt-1"
                        value={product.name}
                        onChange={(event) => changeLineProduct(line.id, event.target.value)}
                        options={currentStockProducts().filter((item) => item.active).map((item) => item.name)}
                      />
                    </label>

                    <div>
                      <p className="text-[12px] font-medium text-ink">Quantity</p>
                      <div className="mt-1 flex gap-1.5">
                        {product.altUnit && (
                          <div className="relative min-w-0 flex-1">
                            <Input
                              value={line.bigQty}
                              onChange={(event) => updateLine(line.id, { bigQty: event.target.value.replace(/[^\d.]/g, '') })}
                              inputMode="decimal"
                              className="pr-14 text-right"
                            />
                            <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[11px] text-ink-400">{product.altUnit.unit}</span>
                          </div>
                        )}
                        <div className="relative min-w-0 flex-1">
                          <Input
                            value={line.smallQty}
                            onChange={(event) => updateLine(line.id, { smallQty: event.target.value.replace(/[^\d.]/g, '') })}
                            inputMode="decimal"
                            className="pr-12 text-right"
                          />
                          <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[11px] text-ink-400">{product.unit}</span>
                        </div>
                      </div>
                    </div>

                    <label className="text-[12px] font-medium text-ink">
                      Unit cost
                      <div className="relative mt-1">
                        <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-ink-400">৳</span>
                        <Input
                          value={line.unitCost}
                          onChange={(event) => updateLine(line.id, { unitCost: event.target.value.replace(/[^\d.]/g, '') })}
                          inputMode="decimal"
                          className="pl-6 text-right"
                        />
                      </div>
                    </label>

                    <div className="text-right">
                      <p className="text-[12px] font-medium text-ink">Line total</p>
                      <p className="mt-2 h-9 py-2 text-[13px] font-semibold text-ink">{taka(total)}</p>
                    </div>

                    <button
                      type="button"
                      disabled={lines.length === 1}
                      className="mb-0.5 flex size-8 items-center justify-center rounded-md text-ink-400 hover:bg-danger-bg hover:text-danger disabled:cursor-not-allowed disabled:opacity-30"
                      onClick={() => setLines((current) => current.filter((item) => item.id !== line.id))}>
                      <Trash2 className="size-4" />
                      <span className="sr-only">Remove line</span>
                    </button>

                    {((product.serialTracking ?? 'Off') !== 'Off' || product.expiry?.enabled) && (
                      <div className="rounded-lg border border-border bg-ink-50/40 p-2.5 lg:col-span-5">
                        <p className="mb-2 text-[11px] font-medium uppercase tracking-wide text-ink-400">Tracking details <span className="font-bn normal-case tracking-normal">· সিরিয়াল / মেয়াদ</span></p>
                        <div className="grid gap-2 md:grid-cols-2">
                          {(product.serialTracking ?? 'Off') !== 'Off' && (
                            <label className="text-[12px] font-medium text-ink">
                              Serials
                              <textarea
                                value={line.serialText}
                                onChange={(event) => updateLine(line.id, { serialText: event.target.value })}
                                placeholder="Scan, type or paste serials"
                                className="mt-1 min-h-20 w-full rounded-md border border-input bg-card px-2.5 py-2 text-xs focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                              />
                              <span className="mt-1 block text-[11px] font-normal text-ink-400">
                                {normalizeSerials(line.serialText).length} entered{product.serialTracking === 'Required' ? ` · ${requiredSerialCount(product, lineBaseQty(line))} required` : ' · optional'}
                              </span>
                            </label>
                          )}
                          {product.expiry?.enabled && (
                            <div className="grid grid-cols-2 gap-2">
                              <label className="text-[12px] font-medium text-ink">Batch<Input className="mt-1" value={line.batchNumber} onChange={(event) => updateLine(line.id, { batchNumber: event.target.value })} /></label>
                              <label className="text-[12px] font-medium text-ink">Manufacture<Input className="mt-1" type="date" value={line.manufactureDate} onChange={(event) => updateLine(line.id, { manufactureDate: event.target.value })} /></label>
                              <label className="col-span-2 text-[12px] font-medium text-ink">Expiry {product.expiry.dateRequired && <span className="text-danger">*</span>}<Input className="mt-1" type="date" value={line.expiryDate} onChange={(event) => updateLine(line.id, { expiryDate: event.target.value })} /></label>
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="flex items-center justify-between border-t border-border bg-ink-50/60 px-3 py-2">
              <span className="text-xs text-ink-500">{text(String(lines.length)+' product line'+(lines.length===1?'':'s'),String(lines.length)+'টি পণ্য')}</span>
              <span className="text-sm font-semibold text-ink">{text('Purchase total','ক্রয়ের মোট')} · {taka(purchaseTotal)}</span>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="overflow-hidden rounded-xl border border-border">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-ink-50/60 px-3 py-2">
                <div>
                  <p className="text-[13px] font-medium text-ink">
                    {text('Expense items', 'খরচের তালিকা')}{' '}
                    {showHelper && <span className="font-bn text-[11px] font-normal text-ink-400">· এক ভাউচারে একাধিক খরচ</span>}
                  </p>
                  <p className="text-[11px] text-ink-500">
                    {text('Leave Paid blank for 100% paid, or enter a lower Paid amount to keep the rest Due.', 'পুরো পরিশোধের জন্য পরিশোধ ফাঁকা রাখুন; কম দিলে বাকি টাকা বকেয়া থাকবে।')}
                  </p>
                </div>
                {!expense && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid="expense-add-line-btn"
                    onClick={() =>
                      setExpenseLines((current) => [
                        ...current,
                        newExpenseLine(categoryOptions[0] ?? expenseCategories[0] ?? '', current.length),
                      ])
                    }
                  >
                    <Plus className="size-4" /> {text('Add another expense', 'আরেকটি খরচ যোগ করুন')}
                  </Button>
                )}
              </div>

              <div className="divide-y divide-border">
                {expenseLines.map((line, lineIndex) => {
                  const lineAmt = expenseLineAmount(line);
                  const linePaidTarget = expenseLinePaidTarget(line);
                  const lineDue = Math.max(Math.round((lineAmt - linePaidTarget) * 100) / 100, 0);
                  return (
                    <div key={line.id} data-expense-line-index={lineIndex} className="space-y-2.5 p-3">
                      <div className="grid gap-2.5 sm:grid-cols-2">
                        <div className="block text-[12.5px] font-medium text-ink">
                          {expenseLines.length > 1 ? `${lineIndex + 1}. ` : ''}
                          {text('Expense category', 'খরচের ধরন')}
                          <div className="mt-1">
                            <QuickAddSelect
                              label={text('Expense category', 'খরচের ধরন')}
                              value={line.category}
                              options={categoryOptions}
                              onChange={(val) => updateExpenseLine(line.id, { category: val })}
                              onCreate={(name) => {
                                createPreviewExpenseCategory(name);
                                setCategoryOptions((items) => [...items, name]);
                                updateExpenseLine(line.id, { category: name });
                              }}
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                          <label className="block text-[12.5px] font-medium text-ink">
                            {text('Amount', 'টাকার পরিমাণ')}
                            <div className="relative mt-1">
                              <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-ink-400">৳</span>
                              <Input
                                aria-label={lineIndex === 0 ? text('Expense amount', 'খরচের টাকা') : text(`Expense amount ${lineIndex + 1}`, `খরচের টাকা ${lineIndex + 1}`)}
                                value={line.amount}
                                onChange={(event) => updateExpenseLine(line.id, { amount: event.target.value.replace(/[^\d.]/g, '') })}
                                className="pl-6 text-right"
                                inputMode="decimal"
                                placeholder="0"
                              />
                            </div>
                          </label>

                          <label className="block text-[12.5px] font-medium text-ink">
                            {text('Paid (optional)', 'পরিশোধ (ঐচ্ছিক)')}
                            <div className="relative mt-1">
                              <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-ink-400">৳</span>
                              <Input
                                data-testid="expense-line-paid-input"
                                aria-label={text(`Line paid ${lineIndex + 1}`, `লাইন পরিশোধ ${lineIndex + 1}`)}
                                value={line.paid}
                                onChange={(event) => updateExpenseLine(line.id, { paid: event.target.value.replace(/[^\d.]/g, '') })}
                                className="pl-6 text-right"
                                inputMode="decimal"
                                placeholder={lineAmt > 0 ? String(lineAmt) : 'Full'}
                              />
                            </div>
                          </label>
                        </div>

                        <label className="block text-[12.5px] font-medium text-ink">
                          {text('Description / remarks', 'খরচের বিবরণ / মন্তব্য')}
                          <Input
                            className="mt-1"
                            value={line.note}
                            onChange={(event) => updateExpenseLine(line.id, { note: event.target.value })}
                            placeholder={text('e.g. Pickup — Bangshal to shop (3 trips)', 'যেমন: বঙ্গশাল থেকে দোকানে পণ্য আনা, ৩ বার')}
                          />
                        </label>

                        <label className="block text-[12.5px] font-medium text-ink">
                          {text('Line payee (optional)', 'প্রাপক (ঐচ্ছিক)')}
                          <Input
                            className="mt-1"
                            value={line.payee}
                            onChange={(event) => updateExpenseLine(line.id, { payee: event.target.value })}
                            placeholder={party || text('Blank or free-text payee name', 'ফাঁকা বা প্রাপকের নাম')}
                          />
                        </label>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-[11px]">
                          {lineDue > 0 && (
                            <span className="rounded bg-amber-100 px-1.5 py-0.5 font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                              {text('Due', 'বাকি')}: {taka(lineDue)}
                            </span>
                          )}
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            data-testid="expense-line-payment-toggle"
                            className="h-7 px-2 text-[11px]"
                            onClick={() =>
                              updateExpenseLine(line.id, {
                                showLinePayment: !line.showLinePayment,
                                payments:
                                  !line.showLinePayment && line.payments.length === 0
                                    ? [newPaymentRow(lineIndex)]
                                    : line.payments,
                              })
                            }
                          >
                            <Plus className="size-3" />{' '}
                            {line.showLinePayment
                              ? text('Hide line payment', 'লাইন পেমেন্ট লুকান')
                              : text('Payment', 'পেমেন্ট')}
                          </Button>
                        </div>

                        {expenseLines.length > 1 && (
                          <button
                            type="button"
                            className="flex size-7 items-center justify-center rounded-md text-ink-400 hover:bg-danger-bg hover:text-danger"
                            onClick={() => setExpenseLines((current) => current.filter((item) => item.id !== line.id))}
                            aria-label={text(`Remove expense line ${lineIndex + 1}`, `খরচ লাইন ${lineIndex + 1} সরান`)}
                          >
                            <Trash2 className="size-3.5" />
                          </button>
                        )}
                      </div>

                      {line.showLinePayment && (
                        <div
                          data-testid="expense-line-payment-override"
                          className="space-y-2 rounded-lg border border-dashed border-border bg-ink-50/50 p-2.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-[11px] font-medium text-ink-600">
                              {text('Per-line payment split override', 'এই লাইনের আলাদা পেমেন্ট')}
                            </p>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-6 px-2 text-[10.5px]"
                              onClick={() =>
                                updateExpenseLine(line.id, {
                                  payments: [...line.payments, newPaymentRow(line.payments.length)],
                                })
                              }
                            >
                              <Plus className="size-3" /> {text('Add split', 'ভাগ যোগ করুন')}
                            </Button>
                          </div>
                          {line.payments.map((prow) => {
                            const entries = paymentAccountEntries(prow);
                            const noLiveAcc = liveMode && prow.method !== 'Cash' && entries.length === 0;
                            return (
                              <div key={prow.id} className="grid gap-1.5 sm:grid-cols-[120px_minmax(0,1fr)_110px_28px]">
                                <FormSelect
                                  value={prow.method}
                                  onChange={(event) =>
                                    changeExpenseLinePaymentMethod(
                                      line.id,
                                      prow.id,
                                      event.target.value as StandardPaymentMethod,
                                    )
                                  }
                                  options={visibleMethodsForRow(prow.method).map((method) => {
                                    const enabled =
                                      !liveMode ||
                                      method === 'Cash' ||
                                      methodAvailability[method as MoneyPaymentMethod]?.enabled !== false;
                                    const label = text(
                                      method,
                                      method === 'Cash'
                                        ? 'ক্যাশ'
                                        : method === 'Bank'
                                          ? 'ব্যাংক'
                                          : method === 'Card'
                                            ? 'কার্ড'
                                            : method === 'Mobile Banking'
                                              ? 'মোবাইল ব্যাংকিং'
                                              : method,
                                    );
                                    return {
                                      value: method,
                                      label: enabled ? label : `${label} (${text('No account', 'হিসাব নেই')})`,
                                      disabled: !enabled && method !== prow.method,
                                    };
                                  })}
                                />
                                <FormSelect
                                  disabled={noLiveAcc}
                                  value={
                                    prow.accountId && entries.some((e) => e.accountId === prow.accountId)
                                      ? prow.accountId
                                      : prow.account
                                  }
                                  onChange={(event) => {
                                    const chosen = entries.find(
                                      (e) => e.accountId === event.target.value || e.value === event.target.value,
                                    );
                                    updateExpenseLinePayment(line.id, prow.id, {
                                      account: chosen?.value ?? event.target.value,
                                      accountId: chosen?.accountId,
                                    });
                                  }}
                                  options={
                                    noLiveAcc
                                      ? [{ value: '', label: text('No active account', 'কোনো সক্রিয় হিসাব নেই') }]
                                      : entries.map((e) => ({
                                          value: liveMode && e.accountId ? e.accountId : e.value,
                                          label: e.label,
                                        }))
                                  }
                                />
                                <Input
                                  value={prow.amount}
                                  onChange={(event) =>
                                    updateExpenseLinePayment(line.id, prow.id, {
                                      amount: event.target.value.replace(/[^\d.]/g, ''),
                                    })
                                  }
                                  inputMode="decimal"
                                  className="text-right"
                                  placeholder={linePaidTarget > 0 ? String(linePaidTarget) : '0'}
                                />
                                <button
                                  type="button"
                                  disabled={line.payments.length === 1}
                                  onClick={() =>
                                    updateExpenseLine(line.id, {
                                      payments: line.payments.filter((item) => item.id !== prow.id),
                                    })
                                  }
                                  className="flex size-8 items-center justify-center rounded-md text-ink-400 hover:bg-danger-bg hover:text-danger disabled:opacity-30"
                                >
                                  <Trash2 className="size-3.5" />
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-[13px] font-medium text-ink">
                {text('Reference no.','রেফারেন্স নম্বর')}
                <Input className="mt-1.5" value={referenceNo} onChange={(event) => setReferenceNo(event.target.value)} placeholder={text("Optional bill, voucher or memo no.","বিল বা ভাউচার নম্বর (ঐচ্ছিক)")} />
              </label>

              <label className="block text-[13px] font-medium text-ink">
                {text('Notes','মন্তব্য')}
                <Input className="mt-1.5" value={notes} onChange={(event) => setNotes(event.target.value)} placeholder={text("Optional internal note","মন্তব্য (ঐচ্ছিক)")} />
              </label>
            </div>
          </div>
        )}

        <section className="overflow-hidden rounded-xl border border-border">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-ink-50/60 px-3 py-2">
            <div>
              <p className="text-[13px] font-medium text-ink">
                {word('payments')} {showHelper&&<span className="font-bn text-[11px] font-normal text-ink-400">· পেমেন্ট</span>}
              </p>
              <p className="text-[11px] text-ink-500">{text('Use one or multiple payment sources for this transaction.','এক বা একাধিক মাধ্যম থেকে টাকা দিতে পারবেন।')}</p>
            </div>
            <div className="flex gap-2">
              {totalNum > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    const targetAmt =
                      mode === 'expense'
                        ? Math.max(Math.round((expenseExpectedPaid - perLineOverrideTotal) * 100) / 100, 0)
                        : totalNum;
                    const firstMethod = paymentRows[0]?.method ?? 'Cash';
                    const preferred = resolvePreferredAccount(firstMethod);
                    setPaymentRows([{
                      ...newPaymentRow(0, firstMethod),
                      account: paymentRows[0]?.account || preferred.name,
                      accountId: paymentRows[0]?.accountId ?? preferred.id,
                      amount: String(targetAmt),
                    }]);
                  }}>
                  {text('Pay full','পুরো টাকা দিন')}
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setPaymentRows((rows) => [...rows, newPaymentRow(rows.length)])}>
                <Plus className="size-4" /> {text('Add source','আরও মাধ্যম')}
              </Button>
            </div>
          </div>

          <div className="divide-y divide-border">
            {paymentRows.map((row, index) => {
              const entries = paymentAccountEntries(row);
              const noLiveAccount = liveMode && row.method !== 'Cash' && entries.length === 0;
              const selectedAcc = resolveMoneyAccountById(
                row.accountId || (row.method === 'Cash' ? CASH_DRAWER_ID : undefined),
                moneySnap.accounts,
              );
              const guard = liveMode
                ? evaluateMoneyOutflowGuard({
                    account: selectedAcc,
                    amount: parseFloat(row.amount) || 0,
                    actorRole: 'owner',
                  })
                : null;
              return (
              <div key={row.id} className="space-y-1.5 p-3">
                <div className="grid gap-2 sm:grid-cols-[140px_minmax(0,1fr)_140px_32px] sm:items-end">
                  <label className="text-[12px] font-medium text-ink">
                    {index + 1}. {text('Method','মাধ্যম')}
                    <FormSelect
                      className="mt-1"
                      value={row.method}
                      onChange={(event) => changePaymentMethod(row.id, event.target.value as StandardPaymentMethod)}
                      options={visibleMethodsForRow(row.method).map(method=>{
                        const enabled = !liveMode || method === 'Cash' || methodAvailability[method as MoneyPaymentMethod]?.enabled !== false;
                        const label = text(method,method==='Cash'?'ক্যাশ':method==='Bank'?'ব্যাংক':method==='Card'?'কার্ড':method==='Mobile Banking'?'মোবাইল ব্যাংকিং':method);
                        return { value: method, label: enabled ? label : `${label} (${text('No account', 'হিসাব নেই')})`, disabled: !enabled && method !== row.method };
                      })}
                    />
                  </label>

                  <label className="text-[12px] font-medium text-ink">
                    {text('Account','হিসাব')}
                    <FormSelect
                      className="mt-1"
                      disabled={noLiveAccount}
                      value={row.accountId && entries.some((e) => e.accountId === row.accountId) ? row.accountId : row.account}
                      onChange={(event) => {
                        const chosen = entries.find((e) => e.accountId === event.target.value || e.value === event.target.value);
                        updatePayment(row.id, {
                          account: chosen?.value ?? event.target.value,
                          accountId: chosen?.accountId ?? (originalPayment(row)?.account === event.target.value ? originalPayment(row)?.accountId : undefined),
                        });
                      }}
                      options={noLiveAccount
                        ? [{ value: '', label: text('No active account', 'কোনো সক্রিয় হিসাব নেই') }]
                        : entries.map((e) => ({ value: liveMode && e.accountId ? e.accountId : e.value, label: e.label }))}
                    />
                  </label>

                  <label className="text-[12px] font-medium text-ink">
                    {text('Amount','টাকা')}
                    <div className="relative mt-1">
                      <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-ink-400">৳</span>
                      <Input
                        aria-label={text(`Payment amount ${index + 1}`,`পেমেন্টের টাকা ${index + 1}`)}
                        value={row.amount}
                        onChange={(event) => updatePayment(row.id, { amount: event.target.value })}
                        inputMode="decimal"
                        className="pl-6 text-right"
                        placeholder="0"
                      />
                    </div>
                  </label>

                  <button
                    type="button"
                    disabled={paymentRows.length === 1}
                    onClick={() => setPaymentRows((rows) => rows.filter((item) => item.id !== row.id))}
                    className="mb-0.5 flex size-8 items-center justify-center rounded-md text-ink-400 hover:bg-danger-bg hover:text-danger disabled:cursor-not-allowed disabled:opacity-30"
                    aria-label={text(`Remove payment source ${index + 1}`,`পেমেন্টের মাধ্যম ${index + 1} সরান`)}>
                    <Trash2 className="size-4" />
                  </button>
                </div>
                {noLiveAccount && (
                  <p role="status" className="text-[11px] text-ink-500">
                    {text('No active account for this method. ', 'এই মাধ্যমের কোনো সক্রিয় হিসাব নেই। ')}
                    <Link to="/app/finance" className="font-medium text-teal-700 underline-offset-2 hover:underline">
                      {text('Add in Finance', 'ফাইন্যান্সে যোগ করুন')}
                    </Link>
                  </p>
                )}
                {guard && guard.code !== 'OK' && guard.warning && (
                  <p role="alert" data-guard-code={guard.code} className="flex items-start gap-1.5 rounded-md bg-amber-50 px-2 py-1 text-[11px] text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                    <span>{guard.warning}</span>
                  </p>
                )}
              </div>
            );})}
          </div>

          <div className="grid grid-cols-3 gap-px border-t border-border bg-ink-100 text-center text-[12px]">
            <div className="bg-ink-50 px-3 py-2">
              <p className="text-ink-400">{word('total')}</p>
              <p className="mt-0.5 font-semibold text-ink">{taka(totalNum)}</p>
            </div>
            <div className="bg-ink-50 px-3 py-2">
              <p className="text-ink-400">{text('Paid','পরিশোধ')}</p>
              <p className="mt-0.5 font-semibold text-ink">{taka(paymentTotal)}</p>
            </div>
            <div className="bg-ink-50 px-3 py-2">
              <p className="text-ink-400">{overpaid > 0 ? text('Over','বেশি') : text('Due','বাকি')}</p>
              <p className={`mt-0.5 font-semibold ${overpaid > 0 || due > 0 ? 'text-danger' : 'text-success'}`}>
                {taka(overpaid > 0 ? overpaid : due)}
              </p>
            </div>
          </div>
          <AmountInWordsDisplay amount={totalNum} />
        </section>

        {mode === 'purchase' && (
          <label className="block text-[13px] font-medium text-ink">
            Notes
            <Input className="mt-1.5" value={notes} onChange={(event) => setNotes(event.target.value)} placeholder={text("Supplier memo note, delivery note or internal remark","সরবরাহকারীর বিল বা ডেলিভারির মন্তব্য")} />
          </label>
        )}

        {totalNum > 0 && due > 0 && (
          <div className="flex items-center justify-between rounded-lg bg-warning-bg px-3 py-2 text-sm">
            <span className="text-warning">{mode === 'purchase' ? text(`Due to ${party}`,`${party}-কে দেনা`) : text('Unpaid expense amount','খরচের বাকি টাকা')}</span>
            <span className="font-semibold text-warning">{taka(due)}</span>
          </div>
        )}

        <div>
          <p className="mb-1.5 text-[13px] font-medium text-ink">
            {mode === 'purchase' ? text('Supplier memo / receipt','সরবরাহকারীর বিল / রসিদ') : text('Expense receipt','খরচের রসিদ')}{' '}
            {showHelper&&<span className="font-normal text-ink-400">· রসিদের ছবি</span>}
          </p>
          <PhotoUploader
            photos={photos}
            onChange={setPhotos}
            max={2}
            label={text("Attach","ছবি যোগ করুন")}
            hint={mode === 'purchase' ? text('Supplier memo, cash receipt or delivery challan.','সরবরাহকারীর বিল, ক্যাশ রসিদ বা চালান।') : text('Bill, voucher or payment receipt.','বিল, ভাউচার বা টাকার রসিদ।')}
          />
        </div>

        {expense && <label className="block space-y-1 text-xs font-medium text-ink">{text('Reason for correction · কেন পরিবর্তন','কেন সংশোধন করছেন')}
          <Input aria-label={text("Expense correction reason","খরচ সংশোধনের কারণ")} value={correctionReason} onChange={event => setCorrectionReason(event.target.value)} />
        </label>}
        {error && (
          <div className="space-y-2 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">
            <p>{error}</p>
            {isSherErpLiveModeActive() && /insufficient cash|drawer/i.test(error) && (() => {
              const cashOut = paymentRows
                .filter((row) => row.method === 'Cash')
                .reduce((sum, row) => sum + (parseFloat(row.amount) || 0), 0);
              const cashAcc = moneySnap.accounts.find((a) => a.id === CASH_DRAWER_ID || a.id === 'acc-cash');
              const currentCash = Math.max(0, cashAcc?.balance ?? 0);
              const topUpAmt = Math.max(1, Math.ceil(Math.max(cashOut - currentCash, cashOut || totalNum)));
              const altBank = moneySnap.accounts.find((a) => a.id !== CASH_DRAWER_ID && a.id !== 'acc-cash' && a.status !== 'Inactive');
              return (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={cashTopUpBusy}
                    onClick={async () => {
                      setCashTopUpBusy(true);
                      try {
                        const res = await persistSherErpQuickOwnerCashIn(topUpAmt, `Quick cash top-up for ${nextRef}`);
                        if (!res.ok) {
                          setError(res.message || text('Could not add Owner Cash to drawer.', 'ক্যাশ ড্রয়ারে মালিকের টাকা যোগ করা যায়নি।'));
                          return;
                        }
                        setError('');
                      } finally {
                        setCashTopUpBusy(false);
                      }
                    }}
                    className="h-8 border-danger/30 bg-card text-xs font-medium text-ink hover:bg-ink-50"
                  >
                    {cashTopUpBusy
                      ? text('Adding cash…', 'টাকা যোগ হচ্ছে…')
                      : text(`Add Owner Cash (+${taka(topUpAmt)})`, `মালিকের ক্যাশ যোগ করুন (+${taka(topUpAmt)})`)}
                  </Button>
                  {altBank && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setPaymentRows((rows) => rows.map((row) =>
                          row.method === 'Cash'
                            ? { ...row, method: (altBank.d1Type === 'MFS' || altBank.type === 'Mobile Banking' ? 'bKash' : 'Bank') as StandardPaymentMethod, account: altBank.name, accountId: altBank.id }
                            : row
                        ));
                        setError('');
                      }}
                      className="h-8 border-border bg-card text-xs font-medium text-ink hover:bg-ink-50"
                    >
                      {text(`Switch to ${altBank.name}`, `${altBank.name}-এ বদলান`)}
                    </Button>
                  )}
                </div>
              );
            })()}
          </div>
        )}
        {mode === 'expense' && review && <section aria-label={text("Expense correction impact","খরচ সংশোধনের হিসাব")} className="space-y-2 rounded-lg border border-border bg-ink-50 p-3 text-xs">
          <p className="font-semibold text-ink">{text('Review expense before recording · নিশ্চিত করুন','খরচ লেখার আগে যাচাই করুন')}</p>
          <p className="text-lg font-semibold">{taka(totalNum)}</p><AmountInWordsDisplay amount={totalNum} />
          <p>{text('Paid','পরিশোধ')} {taka(paymentTotal)} · {text('Due','বাকি')} {taka(due)}</p>
          <p>{expense ? expense.payee + ' → ' : ''}{party} · {category}</p>
          {expense && <p>{text('Previous amount','আগের টাকা')} {taka(expense.amount)} · {text('Reason','কারণ')}: {correctionReason}</p>}
          {!isSherErpLiveModeActive() && <p className="text-ink-500">{text('Preview only. No bank or backend ledger is posted.','শুধু প্রিভিউ। আসল ব্যাংক বা সার্ভারের খাতায় কোনো লেখা হবে না।')}</p>}
        </section>}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>{text('Cancel','বাতিল')}</Button>
          <Button
            onClick={save}
            feedbackState={saveFeedbackState}
            workingLabel={text('Saving…','সংরক্ষণ হচ্ছে…')}
            successLabel={text('Saved','সংরক্ষিত')}
            errorLabel={text('Retry','আবার চেষ্টা করুন')}
            className="min-w-[132px]"
          >{mode==='purchase'?text('Complete purchase','ক্রয় সম্পন্ন করুন'):expense?review?(isSherErpLiveModeActive()?text('Confirm correction','সংশোধন নিশ্চিত করুন'):text('Confirm preview correction','প্রিভিউ সংশোধন নিশ্চিত করুন')):text('Review changes','সংশোধন যাচাই করুন'):review?(isSherErpLiveModeActive()?text('Confirm expense','খরচ নিশ্চিত করুন'):text('Confirm expense preview','খরচের প্রিভিউ নিশ্চিত করুন')):text('Review expense','খরচ যাচাই করুন')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

