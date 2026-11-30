import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Landmark, Wallet } from 'lucide-react';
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
import type { ServerMoneyAccount, ServerMoneyAccountStatus, ServerMoneyAccountType } from './accounts.ts';
import { createMoneyAccount, updateMoneyAccount } from './money-writes.ts';

export interface ConnectedMoneyAccountFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accessToken: string;
  identityKey: string;
  /** Null = create mode; non-null = edit mode (CAS expectedVersion). */
  editing: ServerMoneyAccount | null;
  defaultBusinessDate: string;
  onSaved: (account: ServerMoneyAccount, created: boolean) => void;
}

const ACCOUNT_TYPE_OPTIONS: readonly { value: ServerMoneyAccountType; en: string; bn: string }[] = [
  { value: 'CASH', en: 'Cash', bn: 'নগদ (ক্যাশ)' },
  { value: 'BANK', en: 'Bank', bn: 'ব্যাংক' },
  { value: 'MFS', en: 'Mobile Banking (MFS)', bn: 'মোবাইল ব্যাংকিং (bKash / Nagad)' },
  { value: 'LOAN', en: 'Lender Loan (Liability)', bn: 'ঋণ হিসাব (দায়)' },
];

function isDefiniteRejection(err: unknown): boolean {
  return (
    err instanceof ApiError &&
    err.kind === 'http' &&
    (err.status === 400 || err.status === 403 || err.status === 404 || err.status === 409 || err.status === 422)
  );
}

export function ConnectedMoneyAccountFormDialog({
  open,
  onOpenChange,
  accessToken,
  identityKey,
  editing,
  defaultBusinessDate,
  onSaved,
}: ConnectedMoneyAccountFormDialogProps) {
  const { text } = useUiCopy();
  const [name, setName] = useState('');
  const [type, setType] = useState<ServerMoneyAccountType>('BANK');
  const [holderName, setHolderName] = useState('');
  const [reference, setReference] = useState('');
  const [isDrawer, setIsDrawer] = useState(false);
  const [status, setStatus] = useState<ServerMoneyAccountStatus>('ACTIVE');
  const [openingTaka, setOpeningTaka] = useState('');
  const [openingDate, setOpeningDate] = useState(defaultBusinessDate || businessToday());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Keep idempotency key stable across uncertain retries for identical create draft.
  const opRef = useRef<{ fingerprint: string; id: string } | null>(null);
  const identityRef = useRef(identityKey);
  identityRef.current = identityKey;
  const defaultDateRef = useRef(defaultBusinessDate);
  defaultDateRef.current = defaultBusinessDate;
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setBusy(false);
    setError('');
    opRef.current = null;
    if (open) {
      const fallbackDate = defaultDateRef.current || businessToday();
      if (editing) {
        setName(editing.name);
        setType(editing.type);
        setHolderName(editing.holderName ?? '');
        setReference(editing.reference ?? '');
        setIsDrawer(editing.isDrawer);
        setStatus(editing.status);
        setOpeningTaka('');
        setOpeningDate(editing.openingDate ?? fallbackDate);
      } else {
        setName('');
        setType('BANK');
        setHolderName('');
        setReference('');
        setIsDrawer(false);
        setStatus('ACTIVE');
        setOpeningTaka('');
        setOpeningDate(fallbackDate);
      }
    }
    return () => {
      abortRef.current?.abort();
    };
  }, [open, editing, identityKey]);

  const parsedOpeningMinor = openingTaka.trim() === '' ? 0 : parseCashMinor(openingTaka);
  const openingValid = parsedOpeningMinor !== null && parsedOpeningMinor >= 0;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError('');

    const trimmedName = name.trim();
    if (!trimmedName) {
      setError(text('Account name is required.', 'হিসাবের নাম লিখুন।'));
      return;
    }

    if (!editing && !openingValid) {
      setError(text('Enter a valid non-negative opening amount (up to 2 decimals).', 'সঠিক শুরুর জের লিখুন (সর্বোচ্চ ২ দশমিক ঘর)।'));
      return;
    }

    if (!editing && (parsedOpeningMinor ?? 0) > 0 && !/^\d{4}-\d{2}-\d{2}$/.test(openingDate)) {
      setError(text('Select a valid opening balance date.', 'শুরুর জেরের সঠিক তারিখ দিন।'));
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const expectedIdentity = identityKey;
    setBusy(true);

    try {
      let saved: ServerMoneyAccount;
      if (editing) {
        saved = await updateMoneyAccount(
          accessToken,
          editing.id,
          {
            expectedVersion: editing.version,
            name: trimmedName,
            holderName: holderName.trim() || null,
            reference: reference.trim() || null,
            ...(editing.type === 'CASH' && !editing.isDrawer && isDrawer && status === 'ACTIVE' ? { isDrawer: true } : {}),
            ...(status !== editing.status ? { status } : {}),
          },
          controller.signal,
        );
      } else {
        const openingAmountMinor = parsedOpeningMinor ?? 0;
        const fingerprint = JSON.stringify({
          name: trimmedName,
          type,
          holderName: holderName.trim() || null,
          reference: reference.trim() || null,
          isDrawer: type === 'CASH' ? isDrawer : false,
          openingAmountMinor,
          openingDate: openingAmountMinor > 0 ? openingDate : null,
        });
        if (!opRef.current || opRef.current.fingerprint !== fingerprint) {
          opRef.current = { fingerprint, id: generateOperationId() };
        }
        saved = await createMoneyAccount(
          accessToken,
          {
            name: trimmedName,
            type,
            holderName: holderName.trim() || null,
            reference: reference.trim() || null,
            isDrawer: type === 'CASH' ? isDrawer : false,
            openingAmountMinor,
            openingDate: openingAmountMinor > 0 ? openingDate : null,
          },
          opRef.current.id,
          controller.signal,
        );
        opRef.current = null;
      }

      if (controller.signal.aborted || identityRef.current !== expectedIdentity) return;
      toast.success(
        editing
          ? text('Money account updated.', 'হিসাবের তথ্য আপডেট হয়েছে।')
          : text('Money account created.', 'নতুন হিসাব তৈরি হয়েছে।'),
      );
      onSaved(saved, !editing);
      onOpenChange(false);
    } catch (caught) {
      if (controller.signal.aborted || identityRef.current !== expectedIdentity) return;
      if (isDefiniteRejection(caught)) {
        opRef.current = null;
      }
      const message =
        caught instanceof ApiError
          ? caught.message
          : caught instanceof Error
            ? caught.message
            : text('Could not save money account.', 'হিসাব সংরক্ষণ করা যায়নি।');
      setError(message);
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      if (identityRef.current === expectedIdentity) setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-connected-money-account-dialog="">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {type === 'CASH' ? (
              <Wallet className="size-4 text-teal-600" aria-hidden="true" />
            ) : (
              <Landmark className="size-4 text-teal-600" aria-hidden="true" />
            )}
            {editing
              ? text('Edit money account', 'হিসাব সম্পাদনা করুন')
              : text('Add money account', 'নতুন হিসাব যোগ করুন')}
          </DialogTitle>
          <DialogDescription>
            {editing
              ? text(
                  'Changes are checked with optimistic concurrency against the live ledger.',
                  'পরিবর্তনগুলো লাইভ সার্ভারের সংস্করণ যাচাই করে সংরক্ষিত হবে।',
                )
              : text(
                  'Opening balances post against Opening Equity without requiring an open cash session.',
                  'শুরুর জের ওপেনিং ইকুইটিতে লেখা হয়; এর জন্য ক্যাশ সেশন খোলা থাকার প্রয়োজন নেই।',
                )}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-[13px] font-medium text-ink sm:col-span-2">
              {text('Account name', 'হিসাবের নাম')} *
              <Input
                data-money-account-name=""
                className="mt-1.5"
                value={name}
                maxLength={100}
                required
                placeholder={text('e.g. City Bank Main / Shop bKash', 'যেমন: সিটি ব্যাংক / দোকানের বিকাশ')}
                onChange={(e) => setName(e.target.value)}
              />
            </label>

            {!editing ? (
              <div className="sm:col-span-2">
                <AppSelect
                  label={text('Account type', 'হিসাবের ধরন')}
                  value={type}
                  onChange={(val) => {
                    const next = val as ServerMoneyAccountType;
                    setType(next);
                    if (next !== 'CASH') setIsDrawer(false);
                  }}
                  options={ACCOUNT_TYPE_OPTIONS.map((opt) => ({
                    value: opt.value,
                    label: text(opt.en, opt.bn),
                  }))}
                />
              </div>
            ) : (
              <div className="sm:col-span-2 rounded-lg border border-border bg-ink-50 px-3 py-2 text-xs text-ink-600">
                {text('Account type', 'ধরন')}: <strong className="text-ink">{editing.type}</strong> ·{' '}
                {text('Version', 'সংস্করণ')} v{editing.version}
              </div>
            )}

            <label className="block text-[13px] font-medium text-ink">
              {text('Account holder (optional)', 'হিসাবধারী (ঐচ্ছিক)')}
              <Input
                data-money-account-holder=""
                className="mt-1.5"
                value={holderName}
                maxLength={120}
                placeholder={text('e.g. Rahman Traders', 'যেমন: রহমান ট্রেডার্স')}
                onChange={(e) => setHolderName(e.target.value)}
              />
            </label>

            <label className="block text-[13px] font-medium text-ink">
              {text('Account / phone number (optional)', 'অ্যাকাউন্ট / মোবাইল নম্বর (ঐচ্ছিক)')}
              <Input
                data-money-account-reference=""
                className="mt-1.5"
                value={reference}
                maxLength={100}
                placeholder={text('e.g. 01711-000000', 'যেমন: ০১৭১১-০০০০০০')}
                onChange={(e) => setReference(e.target.value)}
              />
            </label>

            {!editing && (
              <>
                <label className="block text-[13px] font-medium text-ink">
                  {text('Opening balance (৳)', 'শুরুর জের (৳)')}
                  <Input
                    data-money-account-opening=""
                    className="mt-1.5 text-right"
                    inputMode="decimal"
                    value={openingTaka}
                    placeholder="0"
                    onChange={(e) => setOpeningTaka(e.target.value)}
                  />
                </label>

                <label className="block text-[13px] font-medium text-ink">
                  {text('Opening date', 'শুরুর তারিখ')}
                  <Input
                    data-money-account-opening-date=""
                    type="date"
                    className="mt-1.5"
                    value={openingDate}
                    onChange={(e) => setOpeningDate(e.target.value)}
                  />
                </label>

                {(parsedOpeningMinor ?? 0) > 0 && (
                  <div className="sm:col-span-2">
                    <AmountInWordsDisplay amount={(parsedOpeningMinor ?? 0) / 100} variant="compact" />
                  </div>
                )}
              </>
            )}

            {editing && (
              <div className="sm:col-span-2">
                <AppSelect
                  label={text('Status', 'অবস্থা')}
                  value={status}
                  onChange={(val) => setStatus(val as ServerMoneyAccountStatus)}
                  options={[
                    { value: 'ACTIVE', label: text('Active', 'চালু') },
                    { value: 'INACTIVE', label: text('Inactive', 'বন্ধ') },
                  ]}
                />
              </div>
            )}

            {((!editing && type === 'CASH') || (editing && editing.type === 'CASH' && !editing.isDrawer)) && (
              <label className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-[13px] text-ink sm:col-span-2">
                <input
                  type="checkbox"
                  data-money-account-drawer=""
                  checked={isDrawer}
                  disabled={editing !== null && status !== 'ACTIVE'}
                  onChange={(e) => setIsDrawer(e.target.checked)}
                  className="size-4 rounded border-border accent-teal-600"
                />
                <span>
                  {text(
                    'Set as active tracked Cash Drawer (subject to Cash Session ON/OFF)',
                    'সক্রিয় ক্যাশ ড্রয়ার হিসেবে সেট করুন (ক্যাশ সেশন নিয়ম প্রযোজ্য হবে)',
                  )}
                </span>
              </label>
            )}
          </div>

          {error && (
            <p role="alert" data-money-account-error="" className="rounded-md border border-danger/30 bg-danger-bg px-3 py-2 text-xs text-danger">
              {error}
            </p>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              {text('Cancel', 'বাতিল')}
            </Button>
            <Button type="submit" data-money-account-submit="" disabled={busy}>
              {busy
                ? text('Saving…', 'সংরক্ষণ হচ্ছে…')
                : editing
                  ? text('Save changes', 'পরিবর্তন সংরক্ষণ করুন')
                  : text('Create account', 'হিসাব তৈরি করুন')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
