import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeftRight, CheckCircle2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../components/Dialog';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { AppSelect } from '../components/AppSelect';
import { AmountInWordsDisplay } from '../components/AmountInWordsDisplay';
import { useUiCopy } from '../i18n/useUiCopy';
import { parseCashMinor } from '../finance/cashSession';
import { businessToday } from '../utils/dateRange';
import { ApiError } from './errors.ts';
import { generateOperationId } from './operation.ts';
import type { ServerMoneyAccount } from './accounts.ts';
import { recordVerifiedMoneyTransfer, type PostedMoneyTransfer } from './money-transfer.ts';
import { formatMinorBdt } from './money-writes.ts';

export interface ConnectedMoneyTransferDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accessToken: string;
  identityKey: string;
  accounts: readonly ServerMoneyAccount[];
  defaultBusinessDate: string;
  onPosted: (transfer: PostedMoneyTransfer) => void;
}

function isDefiniteRejection(err: unknown): boolean {
  return (
    err instanceof ApiError &&
    err.kind === 'http' &&
    (err.status === 400 || err.status === 403 || err.status === 404 || err.status === 409 || err.status === 422)
  );
}

export function ConnectedMoneyTransferDialog({
  open,
  onOpenChange,
  accessToken,
  identityKey,
  accounts,
  defaultBusinessDate,
  onPosted,
}: ConnectedMoneyTransferDialogProps) {
  const { text } = useUiCopy();
  const eligible = useMemo(
    () =>
      accounts.filter(
        (a) => a.status === 'ACTIVE' && (a.type === 'CASH' || a.type === 'BANK' || a.type === 'MFS'),
      ),
    [accounts],
  );

  const [fromId, setFromId] = useState('');
  const [toId, setToId] = useState('');
  const [amount, setAmount] = useState('');
  const [businessDate, setBusinessDate] = useState(defaultBusinessDate || businessToday());
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [uncertainOpId, setUncertainOpId] = useState<string | null>(null);

  const opRef = useRef<{ fingerprint: string; id: string } | null>(null);
  const identityRef = useRef(identityKey);
  identityRef.current = identityKey;
  const eligibleRef = useRef(eligible);
  eligibleRef.current = eligible;
  const defaultDateRef = useRef(defaultBusinessDate);
  defaultDateRef.current = defaultBusinessDate;
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setBusy(false);
    setError('');
    setReviewing(false);
    setUncertainOpId(null);
    opRef.current = null;
    if (open) {
      const currentEligible = eligibleRef.current;
      const first = currentEligible[0]?.id ?? '';
      const second = currentEligible.find((a) => a.id !== first)?.id ?? '';
      setFromId(first);
      setToId(second);
      setAmount('');
      setBusinessDate(defaultDateRef.current || businessToday());
      setReference('');
      setNote('');
    }
    return () => {
      abortRef.current?.abort();
    };
  }, [open, identityKey]);

  const fromAccount = eligible.find((a) => a.id === fromId) ?? null;
  const toAccount = eligible.find((a) => a.id === toId) ?? null;
  const amountMinor = parseCashMinor(amount);
  const validAmount = amountMinor !== null && amountMinor > 0;

  const currentFingerprint = JSON.stringify({
    fromId,
    toId,
    amount: amount.trim(),
    businessDate,
    reference: reference.trim(),
    note: note.trim(),
  });

  const startReview = () => {
    setError('');
    if (!fromAccount || !toAccount) {
      setError(text('Choose both source and destination accounts.', 'উৎস এবং গন্তব্য উভয় হিসাব বাছাই করুন।'));
      return;
    }
    if (fromAccount.id === toAccount.id) {
      setError(text('Source and destination accounts must be different.', 'উৎস ও গন্তব্য হিসাব ভিন্ন হতে হবে।'));
      return;
    }
    if (!validAmount) {
      setError(text('Enter a valid positive transfer amount.', 'সঠিক ধনাত্মক টাকার অঙ্ক লিখুন।'));
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) {
      setError(text('Select a valid business date.', 'সঠিক তারিখ নির্বাচন করুন।'));
      return;
    }
    setReviewing(true);
  };

  const confirmTransfer = async () => {
    if (busy || !fromAccount || !toAccount || !validAmount) return;
    setError('');

    if (!opRef.current || opRef.current.fingerprint !== currentFingerprint) {
      opRef.current = { fingerprint: currentFingerprint, id: generateOperationId() };
    }
    const operationId = opRef.current.id;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const expectedIdentity = identityKey;
    setBusy(true);

    try {
      const posted = await recordVerifiedMoneyTransfer(
        accessToken,
        {
          kind: 'TRANSFER',
          from: fromAccount,
          to: toAccount,
          amount: amount.trim(),
          businessDate,
          operationId,
          reference: reference.trim() || null,
          note: note.trim() || null,
        },
        controller.signal,
      );
      if (controller.signal.aborted || identityRef.current !== expectedIdentity) return;
      opRef.current = null;
      setUncertainOpId(null);
      toast.success(
        text(`Transfer ${posted.number} posted.`, `ট্রান্সফার ${posted.number} সম্পন্ন হয়েছে।`),
      );
      onPosted(posted);
      onOpenChange(false);
    } catch (caught) {
      if (controller.signal.aborted || identityRef.current !== expectedIdentity) return;
      if (isDefiniteRejection(caught)) {
        opRef.current = null;
        setUncertainOpId(null);
        setReviewing(false);
      } else {
        // Keep original operationId so retry replays idempotently without double posting.
        setUncertainOpId(operationId);
      }
      const message =
        caught instanceof ApiError
          ? caught.message
          : caught instanceof Error
            ? caught.message
            : text('Could not verify transfer result.', 'ট্রান্সফারের ফলাফল নিশ্চিত করা যায়নি।');
      setError(message);
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      if (identityRef.current === expectedIdentity) setBusy(false);
    }
  };

  const accountOptions = eligible.map((a) => ({
    value: a.id,
    label: `${a.name} (${a.type}${a.isDrawer ? ' · Drawer' : ''}) — ${formatMinorBdt(a.balanceMinor)}`,
  }));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-connected-transfer-dialog="">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ArrowLeftRight className="size-4 text-teal-600" aria-hidden="true" />
            {text('Contra account transfer', 'নিজের হিসাবের মধ্যে টাকা স্থানান্তর')}
          </DialogTitle>
          <DialogDescription>
            {text(
              'Moves money atomically between two active Cash, Bank or MFS accounts with zero income or expense impact.',
              'দুটি চালু ক্যাশ, ব্যাংক বা মোবাইল ব্যাংকিং হিসাবের মধ্যে ব্যালেন্সড ট্রান্সফার করা হবে।',
            )}
          </DialogDescription>
        </DialogHeader>

        {eligible.length < 2 ? (
          <p role="status" className="rounded-lg border border-border bg-ink-50 p-3 text-sm text-ink-600">
            {text(
              'At least two active Cash, Bank or MFS accounts are required for a contra transfer.',
              'ট্রান্সফার করতে কমপক্ষে দুটি চালু ক্যাশ, ব্যাংক বা মোবাইল হিসাব প্রয়োজন।',
            )}
          </p>
        ) : (
          <div className="space-y-3">
            <AppSelect
              label={text('From account', 'যে হিসাব থেকে যাবে')}
              value={fromId}
              disabled={busy || reviewing}
              onChange={(val) => {
                setFromId(val);
                setReviewing(false);
              }}
              options={accountOptions}
            />

            <AppSelect
              label={text('To account', 'যে হিসাবে যাবে')}
              value={toId}
              disabled={busy || reviewing}
              onChange={(val) => {
                setToId(val);
                setReviewing(false);
              }}
              options={accountOptions}
            />

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-[13px] font-medium text-ink">
                {text('Amount (৳)', 'টাকার পরিমাণ (৳)')} *
                <Input
                  data-transfer-amount=""
                  className="mt-1.5 text-right"
                  inputMode="decimal"
                  disabled={busy || reviewing}
                  value={amount}
                  placeholder="0.00"
                  onChange={(e) => {
                    setAmount(e.target.value);
                    setReviewing(false);
                  }}
                />
              </label>

              <label className="block text-[13px] font-medium text-ink">
                {text('Business date', 'লেনদেনের তারিখ')} *
                <Input
                  data-transfer-date=""
                  type="date"
                  className="mt-1.5"
                  disabled={busy || reviewing}
                  value={businessDate}
                  onChange={(e) => {
                    setBusinessDate(e.target.value);
                    setReviewing(false);
                  }}
                />
              </label>
            </div>

            {validAmount && (
              <AmountInWordsDisplay amount={(amountMinor ?? 0) / 100} variant="compact" />
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-[13px] font-medium text-ink">
                {text('Reference (optional)', 'রেফারেন্স (ঐচ্ছিক)')}
                <Input
                  data-transfer-reference=""
                  className="mt-1.5"
                  disabled={busy || reviewing}
                  value={reference}
                  maxLength={64}
                  placeholder={text('e.g. Deposit slip #42', 'যেমন: ডিপোজিট স্লিপ #৪২')}
                  onChange={(e) => {
                    setReference(e.target.value);
                    setReviewing(false);
                  }}
                />
              </label>

              <label className="block text-[13px] font-medium text-ink">
                {text('Note (optional)', 'মন্তব্য (ঐচ্ছিক)')}
                <Input
                  data-transfer-note=""
                  className="mt-1.5"
                  disabled={busy || reviewing}
                  value={note}
                  maxLength={500}
                  placeholder={text('Optional note', 'ঐচ্ছিক মন্তব্য')}
                  onChange={(e) => {
                    setNote(e.target.value);
                    setReviewing(false);
                  }}
                />
              </label>
            </div>

            {reviewing && fromAccount && toAccount && validAmount && (
              <div
                data-transfer-review-box=""
                className="rounded-lg border border-teal-600/30 bg-teal-50/60 p-3 text-[13px] dark:bg-teal-950/30"
              >
                <p className="flex items-center gap-1.5 font-semibold text-teal-800 dark:text-teal-200">
                  <CheckCircle2 className="size-4" aria-hidden="true" />
                  {text('Confirm contra transfer', 'ট্রান্সফার নিশ্চিত করুন')}
                </p>
                <p className="mt-1 text-ink-700 dark:text-ink-200">
                  {fromAccount.name} → {toAccount.name} ·{' '}
                  <strong>{formatMinorBdt(amountMinor ?? 0)}</strong> · {businessDate}
                </p>
              </div>
            )}

            {uncertainOpId && (
              <p role="status" className="rounded-md border border-warning/40 bg-warning-bg px-3 py-2 text-xs text-warning">
                {text(
                  `Network outcome uncertain. Retrying uses the original idempotency key (${uncertainOpId}) to prevent duplicate transfers.`,
                  `নেটওয়ার্ক ফলাফল অনিশ্চিত। পুনরায় চেষ্টা করলে মূল আইডেম্পোটেন্সি কী (${uncertainOpId}) ব্যবহার হবে যাতে দুবার ট্রান্সফার না হয়।`,
                )}
              </p>
            )}

            {error && (
              <p role="alert" data-transfer-error="" className="rounded-md border border-danger/30 bg-danger-bg px-3 py-2 text-xs text-danger">
                {error}
              </p>
            )}
          </div>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {text('Cancel', 'বাতিল')}
          </Button>
          {eligible.length >= 2 &&
            (!reviewing ? (
              <Button type="button" data-transfer-review-btn="" onClick={startReview} disabled={busy}>
                {text('Review transfer', 'যাচাই করুন')}
              </Button>
            ) : (
              <>
                <Button type="button" variant="outline" onClick={() => setReviewing(false)} disabled={busy}>
                  {text('Back', 'পিছনে')}
                </Button>
                <Button
                  type="button"
                  data-transfer-confirm-btn=""
                  onClick={() => void confirmTransfer()}
                  disabled={busy}
                >
                  {busy ? text('Posting…', 'জমা হচ্ছে…') : text('Confirm transfer', 'নিশ্চিত করুন')}
                </Button>
              </>
            ))}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
