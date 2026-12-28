import { useEffect, useState } from 'react';
import { Archive, ArrowLeftRight, SlidersHorizontal } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../Dialog';
import { Button } from '../Button';
import { Input } from '../Input';
import { FormSelect } from '../FormSelect';
import { AppDatePicker } from '../AppDateRangePicker';
import { useUiCopy } from '../../i18n/useUiCopy';
import { businessToday } from '../../utils/dateRange';
import { taka } from '../../utils/currency';
import { validateContraPairUi, type RoleBalanceInput } from '../../utils/partyLedgerRulesUi.ts';
import type { Party, PartyRole } from '../../types/erp';

export interface PartyContraOffsetInput {
  readonly receivableRole: string;
  readonly payableRole: string;
  readonly amount: number;
  readonly date: string;
  readonly reason: string;
}

export interface PartyAdjustmentInput {
  readonly role: PartyRole;
  readonly adjustmentType: 'manual_adjustment' | 'bad_debt';
  readonly direction: 'increase_due' | 'decrease_due';
  readonly amount: number;
  readonly date: string;
  readonly reason: string;
}

export function PartyContraOffsetDialog({
  open,
  onClose,
  party,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  party: Party;
  onSubmit?: (payload: PartyContraOffsetInput) => Promise<void> | void;
}) {
  const { text } = useUiCopy();
  const roles = party.roles.length > 0 ? party.roles : (['Customer', 'Supplier'] as PartyRole[]);
  const defaultRec = roles.find((r) => r === 'Customer' || r === 'Borrower') ?? roles[0];
  const defaultPay = roles.find((r) => r !== defaultRec && r !== 'Owner' && r !== 'Payee') ?? roles[roles.length - 1];
  const [receivableRole, setReceivableRole] = useState<string>(defaultRec);
  const [payableRole, setPayableRole] = useState<string>(defaultPay);
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(businessToday());
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setReceivableRole(defaultRec);
      setPayableRole(defaultPay);
      setAmount('');
      setDate(businessToday());
      setReason('');
      setError('');
      setBusy(false);
    }
  }, [open, party.id, defaultRec, defaultPay]);

  const pairCheck = validateContraPairUi(receivableRole, payableRole);

  const handleConfirm = async () => {
    setError('');
    if (!pairCheck.valid) {
      setError(pairCheck.message || text('Invalid contra role pair.', 'অবৈধ সমন্বয় ভূমিকা।'));
      return;
    }
    const amt = Number(amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setError(text('Enter a positive contra offset amount.', 'সঠিক সমন্বয় পরিমাণ লিখুন।'));
      return;
    }
    if (!reason.trim()) {
      setError(text('Reason is required for a contra offset voucher.', 'কন্ট্রা সমন্বয়ের কারণ আবশ্যক।'));
      return;
    }
    setBusy(true);
    try {
      await onSubmit?.({
        receivableRole,
        payableRole,
        amount: amt,
        date,
        reason: reason.trim(),
      });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : text('Could not post contra offset.', 'কন্ট্রা সমন্বয় করা যায়নি।'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent role="dialog" aria-modal="true" aria-label={text('Non-cash contra offset', 'নগদবিহীন কন্ট্রা সমন্বয়')} className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ArrowLeftRight className="size-4 text-teal-600" />
            {text('Contra / Offset Voucher', 'কন্ট্রা / পারস্পরিক সমন্বয়')}
          </DialogTitle>
          <DialogDescription>
            {text(
              'Settle Receivable against Payable for the same Party with ৳0 Cash/Bank movement. Owner Equity & Payee roles cannot be offset.',
              'একই পার্টির পাওনা ও দেনা সমন্বয় করুন (ক্যাশ/ব্যাংকে ৳০ প্রভাব)। মালিক মূলধন ও পেয়ি সমন্বয়যোগ্য নয়।',
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="space-y-1 font-medium text-ink-700">
              {text('Receivable role', 'পাওনা ভূমিকা')}
              <FormSelect value={receivableRole} options={roles} onChange={(e) => setReceivableRole(e.target.value)} />
            </label>
            <label className="space-y-1 font-medium text-ink-700">
              {text('Payable role', 'দেনা ভূমিকা')}
              <FormSelect value={payableRole} options={roles} onChange={(e) => setPayableRole(e.target.value)} />
            </label>
            <label className="space-y-1 font-medium text-ink-700">
              {text('Offset amount (৳)', 'সমন্বয় পরিমাণ (৳)')}
              <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
            </label>
            <label className="space-y-1 font-medium text-ink-700">
              {text('Voucher date', 'ভাউচারের তারিখ')}
              <AppDatePicker label={text('Voucher date', 'ভাউচারের তারিখ')} value={date} onChange={setDate} />
            </label>
          </div>
          <label className="block space-y-1 font-medium text-ink-700">
            {text('Reason (mandatory)', 'কারণ (আবশ্যক)')}
            <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={text('e.g. Monthly cross-role settlement', 'যেমন মাসিক পাওনা-দেনা সমন্বয়')} />
          </label>
          {!pairCheck.valid && (
            <p role="alert" className="rounded-md bg-amber-50 p-2 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
              {pairCheck.message}
            </p>
          )}
          {error && (
            <p role="alert" className="rounded-md bg-danger-bg p-2 text-danger">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="outline" size="sm" disabled={busy} onClick={onClose}>
              {text('Cancel', 'বাতিল')}
            </Button>
            <Button size="sm" disabled={busy || !pairCheck.valid} onClick={() => void handleConfirm()}>
              {busy ? text('Posting…', 'সংরক্ষণ হচ্ছে…') : text('Post Contra Offset', 'কন্ট্রা সমন্বয় করুন')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function PartyAdjustmentDialog({
  open,
  onClose,
  party,
  relationship,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  party: Party;
  relationship: PartyRole;
  onSubmit?: (payload: PartyAdjustmentInput) => Promise<void> | void;
}) {
  const { text } = useUiCopy();
  const [adjustmentType, setAdjustmentType] = useState<'manual_adjustment' | 'bad_debt'>('manual_adjustment');
  const [direction, setDirection] = useState<'increase_due' | 'decrease_due'>('decrease_due');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(businessToday());
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setAdjustmentType('manual_adjustment');
      setDirection('decrease_due');
      setAmount('');
      setDate(businessToday());
      setReason('');
      setError('');
      setBusy(false);
    }
  }, [open, party.id, relationship]);

  const handleConfirm = async () => {
    setError('');
    const amt = Number(amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setError(text('Enter a positive adjustment amount.', 'সঠিক সমন্বয় পরিমাণ লিখুন।'));
      return;
    }
    if (!reason.trim()) {
      setError(text('Reason is mandatory for adjustments and write-offs.', 'সমন্বয় বা অনাদায়ী ঋণের কারণ আবশ্যক।'));
      return;
    }
    setBusy(true);
    try {
      await onSubmit?.({
        role: relationship,
        adjustmentType,
        direction: adjustmentType === 'bad_debt' ? 'decrease_due' : direction,
        amount: amt,
        date,
        reason: reason.trim(),
      });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : text('Could not post adjustment.', 'সমন্বয় সংরক্ষণ করা যায়নি।'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent role="dialog" aria-modal="true" aria-label={text('Manual adjustment or bad debt write-off', 'ম্যানুয়াল সমন্বয় বা অনাদায়ী ঋণ')} className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <SlidersHorizontal className="size-4 text-teal-600" />
            {text('Adjustment / Bad Debt Write-Off', 'ম্যানুয়াল সমন্বয় / অনাদায়ী ঋণ')}
          </DialogTitle>
          <DialogDescription>
            {text(
              `Audited non-cash adjustment for ${party.name} (${relationship}). Bad Debt hits P&L Expense only — never Cash Book.`,
              `${party.name} (${relationship})-এর নগদবিহীন সমন্বয়। অনাদায়ী ঋণ শুধু লাভ-ক্ষতির খরচে যাবে, ক্যাশ বুকে নয়।`,
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="space-y-1 font-medium text-ink-700">
              {text('Adjustment type', 'সমন্বয়ের ধরন')}
              <select
                value={adjustmentType}
                onChange={(e) => setAdjustmentType(e.target.value as 'manual_adjustment' | 'bad_debt')}
                className="h-9 w-full rounded-md border border-border bg-card px-2.5 text-xs text-ink"
              >
                <option value="manual_adjustment">{text('Manual Adjustment', 'ম্যানুয়াল সমন্বয়')}</option>
                <option value="bad_debt">{text('Bad Debt Write-Off', 'অনাদায়ী ঋণ (Bad Debt)')}</option>
              </select>
            </label>
            {adjustmentType === 'manual_adjustment' && (
              <label className="space-y-1 font-medium text-ink-700">
                {text('Direction', 'দিক')}
                <select
                  value={direction}
                  onChange={(e) => setDirection(e.target.value as 'increase_due' | 'decrease_due')}
                  className="h-9 w-full rounded-md border border-border bg-card px-2.5 text-xs text-ink"
                >
                  <option value="decrease_due">{text('Decrease due / credit', 'বকেয়া কমান')}</option>
                  <option value="increase_due">{text('Increase due / debit', 'বকেয়া বাড়ান')}</option>
                </select>
              </label>
            )}
            <label className="space-y-1 font-medium text-ink-700">
              {text('Amount (৳)', 'পরিমাণ (৳)')}
              <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
            </label>
            <label className="space-y-1 font-medium text-ink-700">
              {text('Date', 'তারিখ')}
              <AppDatePicker label={text('Adjustment date', 'সমন্বয়ের তারিখ')} value={date} onChange={setDate} />
            </label>
          </div>
          <label className="block space-y-1 font-medium text-ink-700">
            {text('Reason (mandatory)', 'কারণ (আবশ্যক)')}
            <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={text('Explain adjustment or write-off', 'সমন্বয় বা অনাদায়ী ঋণের কারণ লিখুন')} />
          </label>
          {error && (
            <p role="alert" className="rounded-md bg-danger-bg p-2 text-danger">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="outline" size="sm" disabled={busy} onClick={onClose}>
              {text('Cancel', 'বাতিল')}
            </Button>
            <Button size="sm" disabled={busy} onClick={() => void handleConfirm()}>
              {busy ? text('Saving…', 'সংরক্ষণ হচ্ছে…') : text('Post Adjustment', 'সমন্বয় সংরক্ষণ করুন')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function PartyArchiveDialog({
  open,
  onClose,
  party,
  roleBalances,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  party: Party;
  roleBalances: readonly RoleBalanceInput[];
  onSubmit?: (reason: string) => Promise<void> | void;
}) {
  const { text } = useUiCopy();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setReason('');
      setError('');
      setBusy(false);
    }
  }, [open, party.id]);

  const nonZeroRoles = roleBalances.filter((r) => (r.receivablePaisa || 0) > 0 || (r.payablePaisa || 0) > 0);
  const canArchive = nonZeroRoles.length === 0;

  const handleConfirm = async () => {
    setError('');
    if (!canArchive) {
      setError(text('All role balances must be ৳0 before archiving this party.', 'আর্কাইভ করার আগে সব ভূমিকার জের ৳০ হতে হবে।'));
      return;
    }
    setBusy(true);
    try {
      await onSubmit?.(reason.trim() || 'Archived by owner');
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : text('Could not archive party.', 'পার্টি আর্কাইভ করা যায়নি।'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent role="dialog" aria-modal="true" aria-label={text('Archive party', 'পার্টি আর্কাইভ করুন')} className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Archive className="size-4 text-ink-600" />
            {text('Archive / Deactivate Party', 'পার্টি আর্কাইভ / নিষ্ক্রিয় করুন')}
          </DialogTitle>
          <DialogDescription>
            {text(
              `Archiving preserves full ledger history for ${party.name} while hiding them from active billing. All 7 role balances must be ৳0.`,
              `আর্কাইভ করলে ${party.name}-এর সম্পূর্ণ ইতিহাস সংরক্ষিত থাকবে। সব ভূমিকার জের ৳০ হতে হবে।`,
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-xs">
          {!canArchive ? (
            <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-2.5 text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100">
              <p className="font-semibold">{text('Cannot archive — open balance remains:', 'আর্কাইভ করা যাবে না — বকেয়া বাকি আছে:')}</p>
              <ul className="mt-1 list-disc pl-4">
                {nonZeroRoles.map((r) => (
                  <li key={r.role}>
                    {r.role}: {r.receivablePaisa > 0 ? taka(r.receivablePaisa / 100) : taka(r.payablePaisa / 100)}
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <label className="block space-y-1 font-medium text-ink-700">
              {text('Archive reason (optional)', 'আর্কাইভের কারণ (ঐচ্ছিক)')}
              <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={text('e.g. Account settled & closed', 'যেমন হিসাব চূড়ান্ত নিষ্পত্তি হয়েছে')} />
            </label>
          )}
          {error && (
            <p role="alert" className="rounded-md bg-danger-bg p-2 text-danger">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="outline" size="sm" disabled={busy} onClick={onClose}>
              {text('Cancel', 'বাতিল')}
            </Button>
            <Button size="sm" variant="destructive" disabled={busy || !canArchive} onClick={() => void handleConfirm()}>
              {busy ? text('Archiving…', 'আর্কাইভ হচ্ছে…') : text('Confirm Archive', 'আর্কাইভ নিশ্চিত করুন')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
