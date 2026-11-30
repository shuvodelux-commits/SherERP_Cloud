import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { AppSelect } from '../components/AppSelect';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../components/Dialog';
import { useUiCopy } from '../i18n/useUiCopy';
import { businessToday } from '../utils/dateRange';
import { ApiError } from './errors.ts';
import type { HistoricalPartyOpening, TradingRole } from './party-reads.ts';
import {
  correctHistoricalPartyOpening,
  createHistoricalPartyOpening,
  minorToTakaInput,
  takaInputToMinor,
} from './party-writes.ts';
import { generateClientUlid } from './product-rich-import.ts';

interface ConnectedPartyOpeningDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accessToken: string;
  partyId: string;
  partyName: string;
  role: TradingRole;
  existing: HistoricalPartyOpening | null;
  onSaved: () => Promise<void> | void;
}

function defaultDirectionForRole(role: TradingRole): 'RECEIVABLE' | 'PAYABLE' {
  return role === 'CUSTOMER' ? 'RECEIVABLE' : 'PAYABLE';
}

export function ConnectedPartyOpeningDialog({
  open,
  onOpenChange,
  accessToken,
  partyId,
  partyName,
  role,
  existing,
  onSaved,
}: ConnectedPartyOpeningDialogProps) {
  const { text } = useUiCopy();
  const tokenRef = useRef(accessToken);
  tokenRef.current = accessToken;

  const isCorrection = existing !== null;
  const [direction, setDirection] = useState<'RECEIVABLE' | 'PAYABLE'>(defaultDirectionForRole(role));
  const [amountTaka, setAmountTaka] = useState('');
  const [businessDate, setBusinessDate] = useState(businessToday());
  const [reason, setReason] = useState('');
  const operationIdRef = useRef<string>(generateClientUlid());
  const lastCreateSigRef = useRef<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const prevOpenRef = useRef(false);

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (!wasOpen && open) {
      setDirection(existing?.direction ?? defaultDirectionForRole(role));
      setAmountTaka(existing ? minorToTakaInput(existing.amountMinor) : '');
      setBusinessDate(existing?.businessDate ?? businessToday());
      setReason('');
      operationIdRef.current = generateClientUlid();
      lastCreateSigRef.current = '';
      setError(null);
    }
  }, [open, existing, role]);

  const roleLabel =
    role === 'CUSTOMER'
      ? text('Customer', 'ক্রেতা')
      : role === 'SUPPLIER'
        ? text('Supplier', 'সরবরাহকারী')
        : text('Vendor', 'ভেন্ডর');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);

    let amountMinor: number | null;
    try {
      amountMinor = takaInputToMinor(amountTaka);
    } catch (err) {
      setError(err instanceof Error ? err.message : text('Invalid amount.', 'সঠিক পরিমাণ লিখুন।'));
      return;
    }
    if (amountMinor === null || amountMinor <= 0) {
      setError(text('Opening balance amount must be greater than 0.', 'প্রারম্ভিক জের ০ এর বেশি হতে হবে।'));
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) {
      setError(text('Enter a valid date (YYYY-MM-DD).', 'সঠিক তারিখ লিখুন (YYYY-MM-DD)।'));
      return;
    }
    if (isCorrection && !reason.trim()) {
      setError(text('Correction reason is required.', 'সংশোধনের কারণ উল্লেখ করা আবশ্যক।'));
      return;
    }

    setSubmitting(true);
    try {
      if (existing) {
        await correctHistoricalPartyOpening(tokenRef.current, partyId, {
          role,
          expectedVersion: existing.version,
          direction,
          amountMinor,
          businessDate,
          reason: reason.trim(),
        });
        toast.success(text('Historical opening balance corrected', 'প্রারম্ভিক জের সংশোধন হয়েছে'));
      } else {
        const createBody = { role, direction, amountMinor, businessDate };
        const sig = JSON.stringify(createBody);
        if (lastCreateSigRef.current && lastCreateSigRef.current !== sig) {
          operationIdRef.current = generateClientUlid();
        }
        lastCreateSigRef.current = sig;
        await createHistoricalPartyOpening(tokenRef.current, partyId, operationIdRef.current, createBody);
        toast.success(text('Historical opening balance recorded', 'প্রারম্ভিক জের সংরক্ষিত হয়েছে'));
      }
      await onSaved();
      onOpenChange(false);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : text('Could not save opening balance.', 'প্রারম্ভিক জের সংরক্ষণ করা যায়নি।'),
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md" data-connected-party-opening-dialog="">
        <DialogHeader>
          <DialogTitle>
            {isCorrection
              ? text('Correct Historical Opening Balance', 'প্রারম্ভিক জের সংশোধন')
              : text('Set Historical Opening Balance', 'প্রারম্ভিক জের নির্ধারণ')}
          </DialogTitle>
          <DialogDescription>
            {text(
              `${partyName} · ${roleLabel} role. Posts a non-cash opening journal against Opening Equity (no cash session required).`,
              `${partyName} · ${roleLabel} ভূমিকা। এটি ওপেনিং ইক্যুইটির বিপরীতে নগদবিহীন জার্নাল হিসেবে যোগ হবে (ক্যাশ সেশন প্রয়োজন নেই)।`,
            )}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-3">
          {error && (
            <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {error}
            </div>
          )}

          <div className="space-y-1">
            <label htmlFor="opening-direction" className="text-xs font-medium text-ink-700">
              {text('Balance direction', 'জেরের ধরন')}
            </label>
            <AppSelect
              id="opening-direction"
              label={text('Balance direction', 'জেরের ধরন')}
              value={direction}
              onChange={(v) => setDirection(v as 'RECEIVABLE' | 'PAYABLE')}
              disabled={submitting}
              options={[
                {
                  value: 'RECEIVABLE',
                  label:
                    role === 'CUSTOMER'
                      ? text('Receivable (Customer owes shop)', 'পাওনা (ক্রেতা দোকানকে দেবে)')
                      : text('Receivable / Advance paid by shop', 'পাওনা / অগ্রিম দেওয়া আছে'),
                },
                {
                  value: 'PAYABLE',
                  label:
                    role === 'CUSTOMER'
                      ? text('Payable / Customer advance credit', 'দেনা / ক্রেতার অগ্রিম জমা')
                      : text('Payable (Shop owes party)', 'দেনা (দোকান পার্টিকে দেবে)'),
                },
              ]}
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label htmlFor="opening-amount" className="text-xs font-medium text-ink-700">
                {text('Amount (৳)', 'পরিমাণ (৳)')}
              </label>
              <Input
                id="opening-amount"
                inputMode="decimal"
                value={amountTaka}
                onChange={(e) => setAmountTaka(e.target.value)}
                placeholder="0.00"
                disabled={submitting}
                data-testid="party-opening-amount"
                required
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="opening-date" className="text-xs font-medium text-ink-700">
                {text('As-of date', 'তারিখ')}
              </label>
              <Input
                id="opening-date"
                type="date"
                value={businessDate}
                onChange={(e) => setBusinessDate(e.target.value)}
                disabled={submitting}
                data-testid="party-opening-date"
                required
              />
            </div>
          </div>

          {isCorrection && (
            <div className="space-y-1">
              <label htmlFor="opening-reason" className="text-xs font-medium text-ink-700">
                {text('Reason for correction', 'সংশোধনের কারণ')}
              </label>
              <Input
                id="opening-reason"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={text('e.g. Verified against old khata', 'যেমন: পুরনো খাতার সাথে মিলিয়ে সংশোধন')}
                disabled={submitting}
                maxLength={500}
                data-testid="party-opening-reason"
                required
              />
              <p className="text-[11px] text-ink-500">
                {text(
                  'Reverses the prior opening journal on its original date and posts a linked replacement entry.',
                  'পূর্ববর্তী প্রারম্ভিক জার্নাল তার মূল তারিখে রিভার্স করে নতুন সংযুক্ত জার্নাল তৈরি হবে।',
                )}
              </p>
            </div>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" size="sm" disabled={submitting} onClick={() => onOpenChange(false)}>
              {text('Cancel', 'বাতিল')}
            </Button>
            <Button type="submit" size="sm" disabled={submitting} data-testid="party-opening-submit">
              {submitting
                ? text('Saving…', 'সংরক্ষণ হচ্ছে…')
                : isCorrection
                  ? text('Save correction', 'সংশোধন সংরক্ষণ')
                  : text('Record opening', 'প্রারম্ভিক জের সংরক্ষণ')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
