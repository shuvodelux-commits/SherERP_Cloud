import {financeLabel} from '../../i18n/financeCopy';
import {usePartyDialogError} from './usePartyDialogError';
import { useEffect, useState } from 'react';
import { Check, HandCoins } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../Dialog';
import { Button } from '../Button';
import { useActionFeedback } from '../../hooks/useActionFeedback';
import { Input } from '../Input';
import { AppDatePicker } from '../AppDateRangePicker';
import { AppSelect } from '../AppSelect';
import { FinancePaymentSplitEditor, type FinancePaymentDraft } from '../finance/FinancePaymentSplitEditor';
import type { FinanceAccount } from '../../data/financeAccounts';
import { CASH_DRAWER_ID, type MoneyAccount } from '../../data/moneyAccountsStore';
import { useMoneyAccounts } from '../common/MoneyAccountPicker';
import { isSherErpLiveModeActive } from '../../integration/shererp-live-store';
import { businessToday } from '../../utils/dateRange';
import { customerSettlementAsOf, supplierSettlementAsOf } from '../../utils/partySettlement';
import type { PartySourceRecord, PartyPaymentPayload } from '../../types/partyLedger';
import type { Party } from '../../types/erp';
import { taka } from '../../utils/currency';
import { AmountInWordsDisplay } from '../AmountInWordsDisplay';
import {useUiCopy} from '../../i18n/useUiCopy';
import {partyFinancialErrorText} from '../../i18n/partyFinancialCopy';

type Props = { open:boolean; party:Party; relationship:'Customer'|'Supplier'; sources:readonly PartySourceRecord[];
  onClose:()=>void; onSubmit:(payload:PartyPaymentPayload)=>void | Promise<void> };
const defaultCashAccountId=(accounts:readonly MoneyAccount[]):string=>
  accounts.find(a=>a.status==='Active'&&(a.type==='Cash'||a.type==='Petty Cash'))?.id
  ??accounts.find(a=>a.status==='Active')?.id
  ??(isSherErpLiveModeActive()?CASH_DRAWER_ID:'acc-cash');
const initial=(accounts:readonly MoneyAccount[]):FinancePaymentDraft[]=>[{id:'initial',method:'Cash',accountId:defaultCashAccountId(accounts),amount:''}];
export function PartyPaymentDialog({open,party,relationship,sources,onClose,onSubmit}:Props) {
  const {text,language,showHelper}=useUiCopy();
  const moneySnap = useMoneyAccounts();
  const liveAccounts = moneySnap.accounts as unknown as FinanceAccount[];
  const [date,setDate]=useState(businessToday());
  const [amount,setAmount]=useState('');
  const [discount,setDiscount]=useState('');
  const [reason,setReason]=useState('');
  const [invoiceId,setInvoiceId]=useState('');
  const [allocationOpen,setAllocationOpen]=useState(false);
  const [selectedBills,setSelectedBills]=useState<Record<string,string>>({});
  const [keepExcessAsAdvance,setKeepExcessAsAdvance]=useState(false);
  const [serverExcessAmount,setServerExcessAmount]=useState<number|null>(null);
  const [splits,setSplits]=useState<FinancePaymentDraft[]>(()=>initial(moneySnap.accounts));
  const [review,setReview]=useState(false);
  const {error,setError,inputErrorProps,errorSummaryProps}=usePartyDialogError();
  const {
    state: submitFeedbackState,
    run: runSubmitFeedback,
    reset: resetSubmitFeedback,
    triggerSuccess: triggerSubmitSuccess,
    triggerError: triggerSubmitError,
  } = useActionFeedback();
  useEffect(()=>{if(open){setDate(businessToday());setAmount('');setDiscount('');setReason('');
    setInvoiceId('');setAllocationOpen(false);setSelectedBills({});setKeepExcessAsAdvance(false);setServerExcessAmount(null);
    setSplits(initial(moneySnap.accounts));setReview(false);setError('');resetSubmitFeedback();}},[open,party.id,relationship,setError,resetSubmitFeedback]);
  let due=0,credit=0;
  try {
    const result=relationship==='Customer'
      ?customerSettlementAsOf(sources,party.id,date)
      :supplierSettlementAsOf(sources,party.id,date);
    due=result.invoiceDue;credit=result.refundableCredit;
  }catch { /* Business date is checked again when confirming. */ }
  const net=Number(amount)||0,rebate=Number(discount)||0;
  const computedExcess=Math.max(0,Math.round((net+rebate-due)*100)/100);
  const excessAmount=serverExcessAmount!==null?serverExcessAmount:computedExcess;
  const invoiceKind=relationship==='Customer'?'sale':'purchase';
  const unpaidBills=sources.filter(x=>x.partyId===party.id&&x.relationship===relationship&&x.kind===invoiceKind
    &&x.status==='Active'&&x.date<=date);
  const invoiceOptions=[{value:'',label:text('Auto-allocate FIFO (oldest outstanding)','স্বয়ংক্রিয় FIFO (পুরোনো বাকি আগে)')},
    ...unpaidBills.map(x=>({value:x.reference||x.id,label:(x.reference||x.id)+' · '+taka(relationship==='Customer'?x.debit:x.credit)}))];
  const allocatedInvoices=Object.entries(selectedBills)
    .map(([id,val])=>({invoiceId:id,amount:Number(val)||0}))
    .filter(item=>item.amount>0);
  const submit=()=>{
    setError('');
    const paymentSplits=splits.map(row=>({id:row.id,method:row.method,accountId:row.accountId,
      amount:row.amount.trim()===''&&splits.length===1?net:Number(row.amount)}));
    const payload:PartyPaymentPayload={partyId:party.id,relationship,date,amount:net,discount:rebate,
      reason:reason.trim(),invoiceId:invoiceId||undefined,
      ...(keepExcessAsAdvance?{keepExcessAsAdvance:true}:{}),
      ...(allocatedInvoices.length>0?{allocatedInvoices}:{}),
      splits:paymentSplits};
    if(!review){
      if(net<=0||!Number.isFinite(net)){setError(text('Enter a payment amount.','কত টাকা দিচ্ছেন লিখুন।'),'amount');return;}
      if(rebate&&(!reason.trim()||rebate>due)){setError(text('Discount requires a reason and cannot exceed due.','ছাড়ের কারণ লিখুন। ছাড় বাকি টাকার বেশি হতে পারবে না।'),!reason.trim()?'reason':'discount');return;}
      if(paymentSplits.some(row=>!Number.isFinite(row.amount)||row.amount<=0)||
        Math.abs(paymentSplits.reduce((sum,row)=>sum+row.amount,0)-net)>0.001){
        setError(text('Payment rows must add up to the entered cash amount.','সব মাধ্যমের টাকার যোগফল মূল টাকার সমান হতে হবে।'),'splits');return;
      }
      setReview(true);return;
    }
    const handleFailure=(e:unknown)=>{
      const errObj=e as {code?:string;excessPaisa?:number;message?:string}|null;
      if(errObj&&errObj.code==='overpayment-confirmation-required'){
        if(typeof errObj.excessPaisa==='number'&&errObj.excessPaisa>0){
          setServerExcessAmount(Math.round(errObj.excessPaisa)/100);
        }
        setError(text('Payment exceeds open due. Tick "Keep excess as Party Advance" to confirm.','পেমেন্ট বকেয়ার চেয়ে বেশি। অতিরিক্ত টাকা পার্টি অগ্রিম রাখতে টিক দিন।'));
        setReview(false);
        return;
      }
      setError(e instanceof Error?partyFinancialErrorText(language,e.message):text('Cannot record payment.','পেমেন্ট লেখা যায়নি।'));
      setReview(false);
    };
    try{
      const result = onSubmit(payload);
      if (result && typeof (result as Promise<unknown>).then === 'function') {
        void runSubmitFeedback(async () => {
          await result;
          onClose();
        }).catch(handleFailure);
        return;
      }
      triggerSubmitSuccess();
      onClose();
    }catch(e){triggerSubmitError();handleFailure(e);}
  };
  const action=relationship==='Customer'?'Receive payment':'Pay supplier';
  return <Dialog open={open} onOpenChange={value=>!value&&onClose()}>
    <DialogContent role="dialog" aria-modal="true" aria-label={text("Party payment","পক্ষের পেমেন্ট")} className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
      <DialogHeader><DialogTitle>{text(action,relationship==='Customer'?'ক্রেতার টাকা নিন':'সরবরাহকারীকে টাকা দিন')} {showHelper&&<span className="font-bn text-sm font-normal text-ink-500">পেমেন্ট</span>}</DialogTitle>
        <DialogDescription>{text('Record a full or split payment across Cash, Bank, or Mobile Banking.','ক্যাশ, ব্যাংক বা মোবাইল ব্যাংকিংয়ে সম্পূর্ণ বা আংশিক পেমেন্ট লিখুন।')}</DialogDescription>
      </DialogHeader>
      <div className="min-w-0 space-y-4 text-sm">
        <div className="flex flex-wrap justify-between gap-2 rounded-lg bg-ink-50 p-3">
          <div><p className="text-xs text-ink-500">{text(relationship,relationship==='Customer'?'ক্রেতা':'সরবরাহকারী')} · {party.phone}</p><p className="font-semibold">{party.name}</p></div>
          <div className="text-right"><p className="text-xs text-ink-500">{relationship==='Customer'?text('Outstanding customer due','ক্রেতার কাছে বাকি পাওনা'):text('Outstanding supplier due','সরবরাহকারীকে বাকি দেনা')}</p><p className="font-semibold">{taka(due)}</p>
            {credit>0&&<p className="text-xs text-teal-700">{text('Available Party Advance','উপলব্ধ অগ্রিম')} {taka(credit)}</p>}</div>
        </div>
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 [&>*]:min-w-0">
          <label className="space-y-1 text-xs font-medium text-ink-700" >{text('Payment date','পেমেন্টের তারিখ')}
            <AppDatePicker label={text("Payment date","পেমেন্টের তারিখ")} value={date} onChange={value=>{setDate(value);setReview(false);}}/>
          </label>
          <label className="space-y-1 text-xs font-medium text-ink-700" >{text('Amount received/paid','টাকার পরিমাণ')}
            <div className="flex gap-1"><Input {...inputErrorProps('amount')} aria-label={text("Payment amount","পেমেন্টের টাকা")} inputMode="decimal" value={amount} onChange={event=>{
              const next=event.target.value;setAmount(next);setServerExcessAmount(null);setReview(false);
              if(splits.length===1)setSplits(previous=>previous.map(item=>({...item,amount:next})));
            }} placeholder="0.00"/>
              <Button size="sm" variant="outline" onClick={()=>{const n=String(Math.max(0,due-rebate));setAmount(n);setServerExcessAmount(null);if(splits.length===1)setSplits(previous=>previous.map(item=>({...item,amount:n})));setReview(false);}}>{text('Full','পুরো বাকি')}</Button>
            </div>
          </label>
          <label className="space-y-1 text-xs font-medium text-ink-700 sm:col-span-2" >{text('Settlement discount / waiver (ছাড়)','নিষ্পত্তি ছাড় / মওকুফ')}
            <Input {...inputErrorProps('discount')} data-testid="party-settlement-discount-input" aria-label={text("Payment discount","পেমেন্টে ছাড়")} value={discount} inputMode="decimal" onChange={event=>{setDiscount(event.target.value);setServerExcessAmount(null);setReview(false);}} placeholder="0"/>
            {rebate>0&&<span className="block text-[11px] font-medium text-teal-700">
              {text(`Settlement Discount -${taka(rebate)} · Total Cleared ${taka(net+rebate)}`,`নিষ্পত্তি ছাড় -${taka(rebate)} · মোট নিষ্পত্তি ${taka(net+rebate)}`)}
            </span>}
          </label>
        </div>
        <details
          data-testid="party-bill-allocation-panel"
          open={allocationOpen}
          onToggle={event=>setAllocationOpen((event.currentTarget as HTMLDetailsElement).open)}
          className="rounded-lg border border-border bg-ink-50/50 px-3 py-2 text-xs"
        >
          <summary className="cursor-pointer select-none font-medium text-ink-700">
            {text('Allocate to specific invoices / bills (default: FIFO oldest first)','নির্দিষ্ট বিলে বরাদ্দ করুন (ডিফল্ট: পুরোনো বাকি আগে)')}
            {allocatedInvoices.length>0&&<span className="ml-2 rounded bg-teal-50 px-1.5 py-0.5 text-[11px] text-teal-800">{allocatedInvoices.length} {text('selected','নির্বাচিত')}</span>}
          </summary>
          <div className="mt-2.5 space-y-2.5">
            <label className="block space-y-1 text-xs font-medium text-ink-700">
              {text('Quick single invoice / bill','দ্রুত একক বিল বাছুন')}
              <AppSelect label={text("Invoice selection","বিল বাছুন")} value={invoiceId} options={invoiceOptions} onChange={value=>{setInvoiceId(value);setReview(false);}}/>
            </label>
            {unpaidBills.length>0&&<div className="space-y-1.5">
              <p className="text-[11px] text-ink-500">{text('Or allocate across multiple bills:','অথবা একাধিক বিলে ভাগ করুন:')}</p>
              <div className="max-h-36 space-y-1 overflow-y-auto rounded border border-border bg-card p-2">
                {unpaidBills.map(bill=>{
                  const billKey=bill.reference||bill.id;
                  const billAmount=relationship==='Customer'?bill.debit:bill.credit;
                  const checked=selectedBills[billKey]!==undefined;
                  return <div key={bill.id} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <label className="inline-flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={e=>{
                          setReview(false);
                          setSelectedBills(prev=>{
                            const next={...prev};
                            if(e.target.checked){next[billKey]=String(billAmount);}
                            else{delete next[billKey];}
                            return next;
                          });
                        }}
                        className="size-3.5 accent-teal-600"
                      />
                      <span className="font-medium text-ink">{billKey}</span>
                      <span className="text-ink-500">· {bill.date} · {taka(billAmount)}</span>
                    </label>
                    {checked&&<Input
                      aria-label={`${text('Allocate to','বরাদ্দ')} ${billKey}`}
                      inputMode="decimal"
                      value={selectedBills[billKey]??''}
                      onChange={e=>{setReview(false);setSelectedBills(prev=>({...prev,[billKey]:e.target.value}));}}
                      className="h-7 w-24 text-right text-xs"
                    />}
                  </div>;
                })}
              </div>
            </div>}
          </div>
        </details>
        {excessAmount>0&&<label className="flex cursor-pointer items-start gap-2 rounded-lg border border-amber-300 bg-amber-50/80 p-2.5 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100">
          <input
            type="checkbox"
            data-testid="party-keep-excess-advance"
            checked={keepExcessAsAdvance}
            onChange={event=>{setKeepExcessAsAdvance(event.target.checked);setReview(false);}}
            className="mt-0.5 size-4 shrink-0 accent-teal-600"
          />
          <span>
            <strong className="block">{text(`Keep ${taka(excessAmount)} excess as Party Advance`,`অতিরিক্ত ${taka(excessAmount)} পার্টি অগ্রিম হিসেবে রাখুন`)}</strong>
            <span className="text-[11px] opacity-85">{text('Payment exceeds current open due. Tick to store the excess as refundable Party Advance.','পেমেন্ট বর্তমান বকেয়ার চেয়ে বেশি। অতিরিক্ত টাকা ফেরতযোগ্য অগ্রিম হিসেবে রাখতে টিক দিন।')}</span>
          </span>
        </label>}
        {(rebate>0||reason)&&<label className="block space-y-1 text-xs font-medium text-ink-700" >{text('Reason / note','কারণ / মন্তব্য')}
          <Input {...inputErrorProps('reason')} aria-label={text("Payment reason","পেমেন্টের কারণ")} value={reason} onChange={event=>{setReason(event.target.value);setReview(false);}} placeholder={text("Required when discount is applied","ছাড় দিলে কারণ আবশ্যক")}/>
        </label>}
        <FinancePaymentSplitEditor amountInputProps={(row,index)=>({...inputErrorProps('splits',index),
          'aria-label':text(`Payment source ${index+1} amount`,`টাকার মাধ্যম ${index+1}-এর পরিমাণ`)+' · '+financeLabel(language,row.method)})} accounts={liveAccounts} rows={splits} onChange={value=>{setSplits(value);setReview(false);}} totalAmount={net}/>
        <AmountInWordsDisplay amount={net} />
        {review&&<div className="rounded-lg border border-teal-300 bg-teal-50 p-3 text-xs text-teal-800" role="status">
          <p className="font-semibold">{text('Review before recording','লেখার আগে হিসাব যাচাই করুন')}</p>
          <p>{text(action,relationship==='Customer'?'ক্রেতার টাকা নিন':'সরবরাহকারীকে টাকা দিন')} · {party.name} · {date}</p>
          <p>{text('Cash movement','টাকা আসা/যাওয়া')} {taka(net)} · {text('Settlement Discount','নিষ্পত্তি ছাড়')} {taka(rebate)} · {text('Due after','পরের বাকি')} {taka(Math.max(0,due-net-rebate))}</p>
          {excessAmount>0&&keepExcessAsAdvance&&<p className="font-medium text-teal-900">{text('Party Advance credited:','পার্টি অগ্রিম জমা:')} {taka(excessAmount)}</p>}
          <AmountInWordsDisplay amount={net} />
          {!isSherErpLiveModeActive() && <p className="mt-1">{text('Confirm records one auditable preview source. No banking transaction will occur.','নিশ্চিত করলে নমুনা খাতায় একটি লেনদেন যোগ হবে। আসল ব্যাংকে টাকা সরবে না।')}</p>}
        </div>}
        {error&&<p {...errorSummaryProps} role="alert" className="rounded-md bg-danger-bg p-2 text-xs text-danger">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2 [&>button]:max-w-full [&>button]:whitespace-normal">
          <Button variant="outline" onClick={onClose}>{text('Cancel','বাতিল')}</Button>
          <Button
            aria-label={review?text('Confirm '+action.toLowerCase(),relationship==='Customer'?'ক্রেতার টাকা নেওয়া নিশ্চিত করুন':'সরবরাহকারীকে টাকা দেওয়া নিশ্চিত করুন'):undefined}
            onClick={submit}
            feedbackState={submitFeedbackState}
            workingLabel={text('Saving…','সংরক্ষণ হচ্ছে…')}
            successLabel={text('Saved','সংরক্ষিত')}
            errorLabel={text('Retry','আবার চেষ্টা করুন')}
            className="min-w-[136px]"
          >{review?<><Check className="size-4"/> {text('Confirm '+action.toLowerCase(),relationship==='Customer'?'ক্রেতার টাকা নেওয়া নিশ্চিত করুন':'টাকা দেওয়া নিশ্চিত করুন')}</>:<><HandCoins className="size-4"/> {text('Review payment','পেমেন্ট যাচাই করুন')}</>}</Button>
        </div>
      </div>
    </DialogContent>
  </Dialog>;
}
