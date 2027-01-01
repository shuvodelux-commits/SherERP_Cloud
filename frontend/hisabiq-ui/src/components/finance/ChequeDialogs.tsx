import { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../Button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../Dialog';
import { FormSelect } from '../FormSelect';
import { Input } from '../Input';
import type { ChequeDirection, ChequeRecord, ChequeStatus } from '../../data/cheques';
import { financeAccountOptionLabel, type FinanceAccount } from '../../data/financeAccounts';
import {useUiCopy} from '../../i18n/useUiCopy';
import { useTenantSettings } from '../../settings/TenantSettingsProvider';
import { businessToday } from '../../utils/dateRange';
import { isPostDatedCheque } from '../../utils/wave2WorkflowHelpers';
import { useSession } from '../../integration/SessionProvider.tsx';
import { isSherErpLiveModeActive } from '../../integration/shererp-live-store.ts';

export const EARLY_CHEQUE_CLEAR_CONFIRM_CODE = 'EARLY_CHEQUE_CLEAR_CONFIRM_REQUIRED' as const;

export function shouldPromptEarlyChequeClear(
  chequeDate: string | null | undefined,
  todayIso: string = businessToday(),
): boolean {
  return isPostDatedCheque(chequeDate, todayIso);
}

/**
 * Wave 2 Lane 3 (Rule #17): Explicit human confirmation dialog before clearing a post-dated
 * cheque (`chequeDate > Dhaka today` or backend `EARLY_CHEQUE_CLEAR_CONFIRM_REQUIRED`).
 * Never sends `confirmEarlyClear: true` without explicit user click.
 */
export function ChequeEarlyClearConfirmDialog({
  open,
  onOpenChange,
  cheque,
  reason = '',
  busy = false,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  cheque: Pick<ChequeRecord, 'id' | 'chequeNumber' | 'chequeDate' | 'party' | 'amount' | 'direction'> | null;
  reason?: string;
  busy?: boolean;
  onConfirm: (payload: { chequeId: string; confirmEarlyClear: true; reason?: string }) => void | Promise<void>;
}) {
  const { text } = useUiCopy();
  const todayIso = businessToday();
  if (!cheque) return null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        role="dialog"
        aria-modal="true"
        data-testid="cheque-early-clear-dialog"
        data-confirm-code={EARLY_CHEQUE_CLEAR_CONFIRM_CODE}
        className="sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-amber-800 dark:text-amber-300">
            <AlertTriangle className="size-4 shrink-0" />
            {text('Confirm early cheque clear', 'আগাম চেক ক্লিয়ার নিশ্চিত করুন')}
          </DialogTitle>
          <DialogDescription>
            {text(
              `Cheque #${cheque.chequeNumber} is post-dated (${cheque.chequeDate}, after today ${todayIso}). Clearing it early will immediately update the bank balance.`,
              `চেক #${cheque.chequeNumber}-এর তারিখ ভবিষ্যতের (${cheque.chequeDate}, আজ ${todayIso})। এখনই ক্লিয়ার করলে ব্যাংকের জের সাথে সাথে পরিবর্তন হবে।`,
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
          <p className="font-medium">{cheque.party} · #{cheque.chequeNumber}</p>
          <p className="mt-1 opacity-85">
            {text('Cheque date', 'চেকের তারিখ')}: <strong>{cheque.chequeDate}</strong>
          </p>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
            {text('Cancel', 'বাতিল')}
          </Button>
          <Button
            type="button"
            data-testid="cheque-early-clear-confirm-btn"
            disabled={busy}
            onClick={() =>
              void onConfirm({
                chequeId: cheque.id,
                confirmEarlyClear: true,
                ...(reason.trim() ? { reason: reason.trim() } : {}),
              })
            }
          >
            {busy
              ? text('Clearing…', 'ক্লিয়ার হচ্ছে…')
              : text('Confirm early clear', 'আগাম ক্লিয়ার নিশ্চিত করুন')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ChequeDialog({
  open,
  onOpenChange,
  onSave,
  accountOptions = []
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (cheque: ChequeRecord) => void;
  accountOptions?: FinanceAccount[];
}) {
  const {text,showHelper}=useUiCopy();
  const { state: settingsState } = useTenantSettings();
  const liveMode = isSherErpLiveModeActive();
  const { snapshot: sessionSnapshot } = useSession();
  const actorName = sessionSnapshot.status === 'authenticated'
    ? (sessionSnapshot.displayName.trim() || sessionSnapshot.username || 'Owner')
    : 'Owner';
  const [direction, setDirection] = useState<ChequeDirection>('Received');
  const [chequeNumber, setChequeNumber] = useState('');
  const [bank, setBank] = useState('');
  const [branch, setBranch] = useState('');
  const [accountHolder, setAccountHolder] = useState('');
  const [party, setParty] = useState('');
  const [amount, setAmount] = useState('');
  const [entryDate, setEntryDate] = useState(() => businessToday());
  const [chequeDate, setChequeDate] = useState(() => businessToday());
  const [depositAccountId, setDepositAccountId] = useState(() => settingsState.sections.money.defaultBank || '');
  const [unmatchedDepositAccount, setUnmatchedDepositAccount] = useState('');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [attachment, setAttachment] = useState('');
  const preferredDefaultBank = settingsState.sections.money.defaultBank;
  const selectedAccountId =
    accountOptions.some((account) => account.id === depositAccountId)
      ? depositAccountId
      : accountOptions.some((account) => account.id === preferredDefaultBank)
        ? preferredDefaultBank
        : accountOptions[0]?.id ?? '';
  const postDated = isPostDatedCheque(chequeDate);

  const save = () => {
    const value = Number(amount);
    if (!chequeNumber.trim() || !bank.trim() || !party.trim() || !Number.isFinite(value) || value <= 0) {
      toast.error(text('Cheque number, bank, party and amount are required','চেক নম্বর, ব্যাংক, পক্ষের নাম ও টাকা লিখুন'));
      return;
    }
    const status: ChequeStatus = direction === 'Received' ? 'Received' : 'Issued';
    const selectedAccount = accountOptions.find((account) => account.id === selectedAccountId);
    onSave({
      id: `CHQ-${String(Date.now()).slice(-6)}`,
      direction,
      chequeNumber: chequeNumber.trim(),
      bank: bank.trim(),
      branch: branch.trim() || undefined,
      accountHolder: accountHolder.trim() || undefined,
      amount: value,
      party: party.trim(),
      receivedOrIssuedDate: entryDate,
      chequeDate,
      depositAccount: selectedAccount?.name || unmatchedDepositAccount.trim() || undefined,
      depositAccountId: selectedAccount?.id,
      reference: reference.trim() || undefined,
      note: note.trim() || undefined,
      attachment: attachment || undefined,
      status,
      createdAt: new Date().toISOString(),
      postedBy: actorName
    });
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{text("New cheque","নতুন চেক")} {showHelper&&<span className="font-bn text-sm font-normal text-ink-500">· নতুন চেক</span>}</DialogTitle>
          <DialogDescription>{text('Record received or issued cheques. Bank balance changes only after the cheque clears.','পাওয়া বা দেওয়া চেক লিখুন। চেকের টাকা ক্লিয়ার হলেই ব্যাংকের জের বদলাবে।')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-[13px] font-medium text-ink">
            {text('Cheque type','চেকের ধরন')} {showHelper&&<span className="font-bn text-[11px] font-normal text-ink-400">· চেক পেয়েছি নাকি দিয়েছি</span>}
            <FormSelect className="mt-1.5" value={direction} onChange={(event) => setDirection(event.target.value as ChequeDirection)} options={['Received','Issued'].map(value=>({value,label:text(value,value==='Received'?'পেয়েছি':'দিয়েছি')}))} />
          </label>
          <label className="text-[13px] font-medium text-ink">
            {text('Cheque number','চেক নম্বর')}
            <Input className="mt-1.5" value={chequeNumber} onChange={(event) => setChequeNumber(event.target.value)} placeholder="e.g. 458923" />
          </label>
          <label className="text-[13px] font-medium text-ink">
            {text('Bank','ব্যাংক')}
            <Input className="mt-1.5" value={bank} onChange={(event) => setBank(event.target.value)} placeholder={text("Bank name","ব্যাংকের নাম")} />
          </label>
          <label className="text-[13px] font-medium text-ink">
            {text('Branch','শাখা')}
            <Input className="mt-1.5" value={branch} onChange={(event) => setBranch(event.target.value)} placeholder={text("Optional","ঐচ্ছিক")} />
          </label>
          <label className="text-[13px] font-medium text-ink">
            {direction === 'Received' ? text('Received from','কার কাছ থেকে পেয়েছি') : text('Issued to','কাকে দিয়েছি')} {showHelper&&<span className="font-bn text-[11px] font-normal text-ink-400">· {direction === 'Received' ? 'কার কাছ থেকে পেয়েছি' : 'কাকে দিয়েছি'}</span>}
            <Input className="mt-1.5" value={party} onChange={(event) => setParty(event.target.value)} />
          </label>
          <label className="text-[13px] font-medium text-ink">
            {text('Account holder','হিসাবের মালিক')}
            <Input className="mt-1.5" value={accountHolder} onChange={(event) => setAccountHolder(event.target.value)} placeholder={text("Optional","ঐচ্ছিক")} />
          </label>
          <label className="text-[13px] font-medium text-ink">
            {text('Amount','টাকা')}
            <div className="relative mt-1.5">
              <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-ink-400">৳</span>
              <Input className="pl-7 text-right" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value.replace(/[^\d.]/g, ''))} placeholder="0" />
            </div>
          </label>
          <label className="text-[13px] font-medium text-ink">
            {text('Cheque date','চেকের তারিখ')} {showHelper&&<span className="font-bn text-[11px] font-normal text-ink-400">· চেকে লেখা তারিখ</span>}
            <Input className="mt-1.5" type="date" value={chequeDate} onChange={(event) => setChequeDate(event.target.value)} />
            {postDated && (
              <span data-testid="cheque-postdated-hint" className="mt-1 block text-[11px] font-normal text-amber-700 dark:text-amber-300">
                {text('Post-dated cheque — clearing before this date requires confirmation.', 'ভবিষ্যৎ তারিখের চেক — নির্ধারিত তারিখের আগে ক্লিয়ার করতে নিশ্চিতকরণ লাগবে।')}
              </span>
            )}
          </label>
          <label className="text-[13px] font-medium text-ink">
            {direction === 'Received' ? text('Received date','পাওয়ার তারিখ') : text('Issued date','দেওয়ার তারিখ')}
            <Input className="mt-1.5" type="date" value={entryDate} onChange={(event) => setEntryDate(event.target.value)} />
          </label>
          <label className="text-[13px] font-medium text-ink">
            {text('Bank / Money Account','ব্যাংক / টাকার হিসাব')}
            {accountOptions.length ? <FormSelect className="mt-1.5" value={selectedAccountId} onChange={(event) => setDepositAccountId(event.target.value)} options={accountOptions.map((account) => ({value:account.id,label:financeAccountOptionLabel(account,accountOptions)}))} /> : <Input className="mt-1.5" value={unmatchedDepositAccount} onChange={(event) => setUnmatchedDepositAccount(event.target.value)} placeholder={text('Enter bank or MFS account name', 'ব্যাংক বা এমএফএস হিসাবের নাম লিখুন')} />}
          </label>
          <label className="text-[13px] font-medium text-ink">
            {text('Reference','রেফারেন্স')}
            <Input className="mt-1.5" value={reference} onChange={(event) => setReference(event.target.value)} placeholder={text("Invoice / bill / note","বিল / রেফারেন্স / মন্তব্য")} />
          </label>
          <label className="text-[13px] font-medium text-ink">
            {text('Note','মন্তব্য')}
            <Input className="mt-1.5" value={note} onChange={(event) => setNote(event.target.value)} placeholder={text("Optional","ঐচ্ছিক")} />
          </label>
          <label className="text-[13px] font-medium text-ink sm:col-span-2">
            {text('Attachment filename','ফাইলের নাম')} {showHelper&&<span className="font-bn text-[11px] font-normal text-ink-400">· চেকের ছবি বা PDF</span>}
            <Input className="mt-1.5" type="file" accept="image/*,.pdf" onChange={(event) => setAttachment(event.target.files?.[0]?.name ?? '')} />
            <span className="mt-1 block text-[10.5px] text-ink-500">
              {liveMode
                ? text('Filename reference saved with the cheque record.','চেকের সাথে ফাইলের নাম রেফারেন্স হিসেবে সংরক্ষিত হবে।')
                : text('Filename only; this preview does not upload or store the file.','শুধু ফাইলের নাম দেখা যায়; এই নমুনায় ফাইল আপলোড বা সংরক্ষণ হয় না।')}
            </span>
            {attachment && <span className="mt-1 block text-[10.5px] text-ink-400">{attachment}</span>}
          </label>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>{text('Cancel','বাতিল')}</Button>
          <Button onClick={save}>{text('Save cheque','চেক সংরক্ষণ')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
