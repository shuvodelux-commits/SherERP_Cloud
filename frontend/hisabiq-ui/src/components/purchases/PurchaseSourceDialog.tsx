import {useRef,useState} from 'react';
import {Dialog,DialogContent,DialogDescription,DialogHeader,DialogTitle} from '../Dialog';
import {Button} from '../Button';
import {Input} from '../Input';
import {FormSelect} from '../FormSelect';
import {PurchaseEditor} from '../../pages/PurchaseEditor';
import {PurchaseCart} from './PurchaseCart';
import {PurchasePaymentPanel,makePurchasePaymentRow,type PurchasePaymentRow} from './PurchasePaymentPanel';
import { FinancePaymentSplitEditor, type FinancePaymentDraft } from '../finance/FinancePaymentSplitEditor';
import { useMoneyAccounts } from '../common/MoneyAccountPicker';
import { CASH_DRAWER_ID } from '../../data/moneyAccountsStore';
import type { FinanceAccount } from '../../data/financeAccounts';
import {availablePurchaseEvents,mutatePreviewPurchase} from '../../data/erpDemoStore';
import {purchasePosition,purchaseReturnQuote,returnedQuantity} from '../../utils/purchaseSource';
import {baseQty,switchPurchaseUnit,type PurchaseCartLine} from '../../utils/purchaseCart';
import {calculatePurchaseCheckout} from '../../utils/purchaseCheckout';
import {
  computePurchaseReturnUiPreview,
  describePurchaseGuardError,
} from '../../utils/purchaseWorkflowRules';
import {businessToday} from '../../utils/dateRange';
import {taka} from '../../utils/currency';
import {useUiCopy} from '../../i18n/useUiCopy';
import { isSherErpLiveModeActive, persistSherErpPurchaseReturn, withSuppressedLiveWriteHooks } from '../../integration/shererp-live-store.ts';
import type {Purchase,PaymentSplit} from '../../types/erp';

type Mode='correction'|'payment'|'return';
export function PurchaseSourceDialog({purchase,mode,onClose,onSaved}:{purchase:Purchase;mode:Mode;onClose:()=>void;onSaved:(purchase:Purchase)=>void}){
 const {text}=useUiCopy();
 const liveMode=isSherErpLiveModeActive();
 const moneySnap=useMoneyAccounts();
 const history=availablePurchaseEvents();const position=purchasePosition(purchase,history);
 const [reason,setReason]=useState('');const [date,setDate]=useState(businessToday);const [error,setError]=useState('');
 const [settlement,setSettlement]=useState<'credit'|'cash'>('credit');
 const [supplierReimbursesLandedCost,setSupplierReimbursesLandedCost]=useState(false);
 const [payments,setPayments]=useState<PurchasePaymentRow[]>(()=>[makePurchasePaymentRow()]);
 const [returnRefundSplits,setReturnRefundSplits]=useState<FinancePaymentDraft[]>(()=>[
  { id: 'purchase-return-refund-0', method: 'Cash', accountId: CASH_DRAWER_ID, amount: '' },
 ]);
 const [lines,setLines]=useState<PurchaseCartLine[]>(()=>structuredClone(purchase.cartSnapshot??[]).map(line=>({...line,bigQty:'0',smallQty:'0',detailsOpen:false})));
 const [proposed,setProposed]=useState<Purchase|null>(null);const [review,setReview]=useState(false);
 const searchRef=useRef<HTMLInputElement>(null),paidRef=useRef<HTMLInputElement>(null);
 const qtyRefs=useRef<Record<string,HTMLInputElement|null>>({}),smallRefs=useRef<Record<string,HTMLInputElement|null>>({}),costRefs=useRef<Record<string,HTMLInputElement|null>>({}),lotPriceRefs=useRef<Record<string,HTMLInputElement|null>>({});
 const requested=lines.map((line,index)=>({index,quantity:baseQty(line)}));
 let quote:{amount:number;dueReduction:number;excess:number}|null=null;let quoteError='';
 if(mode==='return')try{quote=purchaseReturnQuote(purchase,requested,history);}catch(e){quoteError=e instanceof Error?e.message:text('Invalid return.','পণ্য ফেরতের তথ্য ঠিক নেই।');}

 const hasExtraCosts = Boolean(
   (purchase.extraCosts && purchase.extraCosts.some((ec) => Number(ec.amount) > 0)) ||
   purchase.inventoryLines?.some((l) => (l.allocatedExtraCost ?? 0) > 0),
 );

 const returnSplitPreview = mode === 'return'
   ? computePurchaseReturnUiPreview({
       lines: (purchase.inventoryLines ?? []).map((inv, idx) => ({
         originalQty: inv.quantity,
         returnQty: requested[idx]?.quantity ?? 0,
         netInvoiceLineTotal: inv.quantity * (inv.unitCost ?? 0),
         allocatedExtraCost: inv.allocatedExtraCost ?? 0,
       })),
       purchaseDue: position.due,
       supplierReimbursesLandedCost,
     })
   : null;

 const paymentTotal=payments.reduce((sum,row)=>sum+(Number(row.amount)||0),0);
 const total=mode==='payment'?position.due:settlement==='cash'?quote?.excess??0:0;
 const totals=calculatePurchaseCheckout(total,'','amount','No rounding',payments,true);
 const splits:PaymentSplit[]=payments.filter(row=>row.amount.trim()).map(row=>({...row,amount:Number(row.amount)}));
 const update=(id:string,patch:Partial<PurchaseCartLine>)=>{setReview(false);setLines(current=>current.map(line=>line.id===id?{...line,...patch}:line));};
 const title=mode==='correction'?text('Correct purchase','ক্রয় সংশোধন'):mode==='payment'?text('Pay purchase due','ক্রয়ের বাকি পরিশোধ'):text('Return purchase products','কেনা পণ্য ফেরত দিন');
 const beginReview=()=>{
  setError('');if(!reason.trim()){setError(text('Add a reason or payment reference.','কারণ বা পেমেন্টের রেফারেন্স লিখুন।'));return;}
  if(mode==='return'&&!quote){setError(quoteError);return;}
  if((mode==='payment'||mode==='return'&&settlement==='cash'&&total>0)&&(paymentTotal<=0||Math.abs(paymentTotal-total)>0.000001&&mode==='return'||totals.excess>0)){setError(text('Enter valid payment sources within the shown amount.','দেখানো টাকার মধ্যে সঠিক পেমেন্টের হিসাব দিন।'));return;}
  setReview(true);
 };
 const confirm=async ()=>{
  try{
   const returnMultiLegs = settlement==='cash' && total>0
     ? returnRefundSplits
         .map((r) => ({
           method: r.method,
           amount: r.amount.trim() === '' && returnRefundSplits.length === 1 ? total : (Number(r.amount) || 0),
           bankAccountId: r.method === 'Cash' ? undefined : r.accountId || undefined,
           account: moneySnap.accounts.find((a) => a.id === r.accountId)?.name || undefined,
         }))
         .filter((r) => r.amount > 0)
     : [];
   const effectiveReturnSplits: PaymentSplit[] = returnMultiLegs.length > 0
     ? returnMultiLegs.map((leg, i) => ({
         id: `pr-split-${i}`,
         method: leg.method as PaymentSplit['method'],
         amount: leg.amount,
         ...(leg.account ? { account: leg.account } : {}),
         ...(leg.bankAccountId ? { accountId: leg.bankAccountId } : {}),
       }))
     : splits;
   if (mode==='return' && liveMode) {
     const res = await persistSherErpPurchaseReturn({
       purchaseId: purchase.id,
       date,
       refundMethod: settlement === 'cash' ? (returnMultiLegs[0]?.method || 'Cash') : 'Supplier Credit',
       bankAccountId: settlement === 'cash' && returnMultiLegs[0]?.method !== 'Cash' ? returnMultiLegs[0]?.bankAccountId : undefined,
       items: requested
         .filter((l) => l.quantity > 0)
         .map((l) => ({
           productId: purchase.inventoryLines?.[l.index]?.productId ?? purchase.cartSnapshot?.[l.index]?.product.id ?? '',
           quantity: l.quantity,
           unitCost: purchase.inventoryLines?.[l.index]?.unitCost ?? 0,
         })),
       payments: returnMultiLegs.length > 0 ? returnMultiLegs : undefined,
       reason,
       supplierReimbursesLandedCost,
     });
     if (!res.ok) {
       const guard = describePurchaseGuardError(res.message || text('Could not save purchase return.', 'ক্রয় ফেরত সংরক্ষণ করা যায়নি।'));
       setError(guard.code !== 'GENERIC' ? `${guard.badgeEn} (${guard.badgeBn}): ${guard.en}` : (res.message || text('Could not save purchase return.', 'ক্রয় ফেরত সংরক্ষণ করা যায়নি।')));
       setReview(false);
       return;
     }
     const operation={kind:'return' as const,lines:requested,settlement,payments:settlement==='cash'&&(quote?.excess??0)>0?effectiveReturnSplits:[],reason,date,supplierReimbursesLandedCost,dueReduction:returnSplitPreview?.dueReduction ?? quote?.dueReduction ?? 0,proratedLandedCostReversal:returnSplitPreview?.proratedLandedCostReversal ?? 0};
     onSaved(withSuppressedLiveWriteHooks(() => mutatePreviewPurchase(purchase, operation)));
     return;
   }
   const operation=mode==='correction'?{kind:'correction' as const,next:proposed!,reason,date:businessToday()}:mode==='payment'?{kind:'payment' as const,payments:splits,reason,date}:{kind:'return' as const,lines:requested,settlement,payments:settlement==='cash'&&(quote?.excess??0)>0?effectiveReturnSplits:[],reason,date,supplierReimbursesLandedCost,dueReduction:returnSplitPreview?.dueReduction ?? quote?.dueReduction ?? 0,proratedLandedCostReversal:returnSplitPreview?.proratedLandedCostReversal ?? 0};
   onSaved(mutatePreviewPurchase(purchase,operation));
  }catch(e){
   const raw = e instanceof Error ? e.message : text('Could not save this preview.','প্রিভিউ সংরক্ষণ করা যায়নি।');
   const guard = describePurchaseGuardError(raw);
   setError(guard.code !== 'GENERIC' ? `${guard.badgeEn} (${guard.badgeBn}): ${guard.en}` : raw);
   setReview(false);
  }
 };
 return <Dialog open onOpenChange={value=>!value&&onClose()}><DialogContent role="dialog" aria-modal="true" aria-label={title} className="max-h-[94dvh] w-[min(98vw,1440px)] max-w-[1440px] overflow-y-auto p-3 sm:p-5">
  <DialogHeader><DialogTitle>{title} · {purchase.ref}</DialogTitle><DialogDescription>{liveMode?text('Original bill and audit history are retained when this update is saved.','এই পরিবর্তন সংরক্ষণ হলে আগের বিল ও পরিবর্তনের ইতিহাস সংরক্ষিত থাকবে।'):text('UI preview only · original bill and audit history are retained. Backend stock, bank and ledger posting is not connected.','শুধু প্রিভিউ। আগের বিল ও পরিবর্তনের ইতিহাস থাকবে; আসল স্টক, ব্যাংক বা খাতায় কোনো লেখা হবে না।')}</DialogDescription></DialogHeader>
  <div className="space-y-3">
   <p className="text-sm text-ink">{purchase.supplier} · {text('Supplier due','সরবরাহকারীকে দেনা')} {taka(position.due)} · {text('Credit','অগ্রিম জমা')} {taka(position.credit)}</p>
   <label className="block text-xs font-medium text-ink">{text('Reason / reference · কারণ','কারণ / রেফারেন্স')}<Input aria-label={text("Purchase action reason","ক্রয় পরিবর্তনের কারণ")} value={reason} onChange={e=>{setReason(e.target.value);setReview(false);}}/></label>
   {mode!=='correction'&&<label className="block text-xs font-medium text-ink">{text('Date','তারিখ')}<Input aria-label={text("Purchase action date","ক্রয়ের তারিখ")} type="date" value={date} onChange={e=>{setDate(e.target.value);setReview(false);}}/></label>}
   {mode==='correction'&&!review&&<>
    <div data-purchase-edit-qty-floor-note className="rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-900">
     <strong>{text('Edit quantity floor · ন্যূনতম পরিমাণ:', 'সংশোধনের ন্যূনতম পরিমাণ:')}</strong>{' '}
     {text(
       'Quantity cannot be reduced below units already sold or returned (server enforces HTTP 409).',
       'ইতিমধ্যে বিক্রি বা ফেরত দেওয়া পরিমাণের চেয়ে ক্রয়ের পরিমাণ কমানো যাবে না।',
     )}
    </div>
    <PurchaseEditor embedded initialPurchase={purchase} lockedSupplierId={purchase.supplierId} onCancel={onClose} onSaveSource={next=>{setProposed(next);if(!reason.trim())setError(text('Add a correction reason.','সংশোধনের কারণ লিখুন।'));else{setError('');setReview(true);}}}/>
   </>}
   {mode==='return'&&!review&&<>
    <p className="text-xs text-ink-500">{text('Enter only products being returned. Original units/costs are fixed. Discount and rounding are allocated from this bill.','শুধু ফেরত দেওয়া পণ্যের পরিমাণ লিখুন। আগের একক ও কেনা দাম বদলাবে না। বিলের ছাড় ও রাউন্ডিং অনুযায়ী হিসাব হবে।')}</p>
    <div className="space-y-1 text-xs text-ink-500">{purchase.inventoryLines?.map((line,index)=><p key={index}>{purchase.cartSnapshot?.[index].product.name}: {text('remaining','অবশিষ্ট')} {line.quantity-returnedQuantity(purchase.id,index,history)} {purchase.cartSnapshot?.[index].product.unit}</p>)}</div>
    <PurchaseCart sourceLocked lines={lines} products={[]} searchRef={searchRef} qtyRefs={qtyRefs} smallRefs={smallRefs} costRefs={costRefs} lotPriceRefs={lotPriceRefs} onAdd={()=>undefined} onCreate={()=>undefined} onUpdate={update} onRemove={id=>update(id,{bigQty:'0',smallQty:'0'})} onCostUnitChange={(line,unit)=>update(line.id,switchPurchaseUnit(line,unit))}/>
    <label className="block text-xs font-medium text-ink">{text('Return settlement','ফেরতের টাকা কীভাবে নেবেন')}<FormSelect aria-label={text("Return settlement","ফেরতের হিসাব")} value={settlement} options={[{value:'credit',label:text('Keep supplier credit','সরবরাহকারীর কাছে জমা রাখুন')},{value:'cash',label:text('Receive refund','ফেরত টাকা নিন')}]} onChange={event=>{setSettlement(event.target.value==='cash'?'cash':'credit');setReview(false);}}/></label>
    {hasExtraCosts && (
     <label data-purchase-return-reimburse-toggle className="flex items-start gap-2 rounded-lg border border-teal-200 bg-teal-50/40 p-2.5 text-xs text-ink">
      <input
       type="checkbox"
       className="mt-0.5 size-4 accent-teal-600"
       checked={supplierReimbursesLandedCost}
       onChange={(event) => { setSupplierReimbursesLandedCost(event.target.checked); setReview(false); }}
      />
      <span>
       <strong className="block">{text('Supplier reimburses landed cost', 'সরবরাহকারী ভাড়া/অতিরিক্ত খরচ ফেরত দেবে')}</strong>
       <span className="text-[11px] text-ink-600">
        {text(
         'Off by default: Supplier invoice rate settles Due-First while prorated extra cost reverses to Cash/Bank. Turn on only if the supplier credits transport on their ledger.',
         'ডিফল্টভাবে বন্ধ: বিলের মূল দাম দেনা থেকে সমন্বয় হবে এবং অনুপাতের ভাড়া নগদ/ব্যাংকে ফেরত আসবে। সরবরাহকারী খাতায় ভাড়া জমা দিলে চালু করুন।',
        )}
       </span>
      </span>
     </label>
    )}
    <div data-purchase-return-split-preview className="grid grid-cols-1 gap-2 rounded-lg border border-border bg-ink-50 p-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
     <div>
      <p className="text-ink-500">{text('Supplier invoice credit','সরবরাহকারী বিল ক্রেডিট')}</p>
      <p className="font-semibold text-ink">{taka(returnSplitPreview?.supplierInvoiceCredit ?? quote?.amount ?? 0)}</p>
     </div>
     <div>
      <p className="text-ink-500">{text('Reduces supplier due (Due-first)','দেনা কমবে (আগে বাকি)')}</p>
      <p className="font-semibold text-teal-700">{taka(returnSplitPreview?.dueReduction ?? quote?.dueReduction ?? 0)}</p>
     </div>
     <div>
      <p className="text-ink-500">{settlement==='cash'?text('Excess refund','অতিরিক্ত ফেরত টাকা'):text('Excess supplier credit','অতিরিক্ত অগ্রিম জমা')}</p>
      <p className="font-semibold text-ink">{taka(returnSplitPreview?.excessSupplierSettlement ?? quote?.excess ?? 0)}</p>
     </div>
     <div>
      <p className="text-ink-500">{text('Prorated landed cost reversal','আনুপাতিক ল্যান্ডেড খরচ ফেরত')}</p>
      <p className="font-semibold text-teal-800">{taka(returnSplitPreview?.proratedLandedCostReversal ?? 0)}</p>
     </div>
    </div>
   </>}
   {!review&&mode==='payment'&&<PurchasePaymentPanel hideDiscount actionLabel="Review payment" totals={totals} itemCount={0} discount="" discountMode="amount" onDiscount={()=>undefined} onDiscountMode={()=>undefined} payments={payments} onPayments={rows=>{setPayments(rows);setReview(false);}} paidRef={paidRef} onComplete={beginReview}/>}
   {!review&&mode==='return'&&settlement==='cash'&&total>0&&(
    <div data-testid="purchase-return-split-editor">
     <FinancePaymentSplitEditor
      accounts={moneySnap.accounts as unknown as FinanceAccount[]}
      rows={returnRefundSplits}
      onChange={(nextRows) => {
       setReturnRefundSplits(nextRows);
       setPayments(nextRows.map((r, idx) => ({
        ...makePurchasePaymentRow(idx, (r.method === 'Mobile Banking' ? 'bKash' : r.method) as PurchasePaymentRow['method']),
        amount: r.amount || (nextRows.length === 1 ? String(total) : ''),
        account: moneySnap.accounts.find((a) => a.id === r.accountId)?.name || '',
        bankAccountId: r.method === 'Cash' ? undefined : r.accountId || undefined,
       })));
       setReview(false);
      }}
      totalAmount={total}
     />
    </div>
   )}
   {!review&&mode==='return'&&<Button onClick={beginReview}>{text('Review return','ফেরত যাচাই করুন')}</Button>}
    {review&&<section aria-label={text("Purchase action impact","ক্রয় পরিবর্তনের হিসাব")} className="space-y-3 rounded-xl border border-border bg-ink-50 p-3 text-sm text-ink">
     <h3 className="font-semibold">{text('Review before saving · সেভ করার আগে দেখুন','সংরক্ষণের আগে মিলিয়ে নিন')}</h3>
     {mode==='return'&&(position.due>=purchase.total&&purchase.total>0||position.due>0&&purchase.paid>0||(purchase.payments?.length??0)>1)&&<div role="alert" data-purchase-return-caution="true" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
      <p className="font-semibold">{text('Caution before return','ফেরতের আগে সতর্কতা')}</p>
      <p className="mt-1">{position.due>=purchase.total&&purchase.total>0
       ?text(`Purchase ${purchase.ref} has full due (${taka(position.due)}). Do you want to continue return?`,`ক্রয় বিল ${purchase.ref} সম্পূর্ণ বাকি আছে (${taka(position.due)})। আপনি কি ফেরত চালিয়ে যেতে চান?`)
       :position.due>0&&purchase.paid>0
        ?text(`Purchase ${purchase.ref} has partial due (${taka(position.due)} due, ${taka(purchase.paid)} paid). Do you want to continue return?`,`ক্রয় বিল ${purchase.ref} আংশিক বাকি আছে (${taka(position.due)} বাকি, ${taka(purchase.paid)} পরিশোধ)। আপনি কি ফেরত চালিয়ে যেতে চান?`)
        :text(`Purchase ${purchase.ref} used split payments. Confirm refund allocation before continuing.`,`ক্রয় বিল ${purchase.ref}-এ একাধিক পেমেন্ট পদ্ধতি ব্যবহার হয়েছে। এগিয়ে যাওয়ার আগে ফেরতের হিসাব নিশ্চিত করুন।`)}</p>
     </div>}
     <p>{reason}</p>
     {mode==='correction'?<><p>{text('Total','মোট')} {taka(purchase.total)} → {taka(proposed!.total)} · {text('Paid','পরিশোধ')} {taka(purchase.paid)} → {taka(proposed!.paid)}</p><p>{text('Due','দেনা')} {taka(position.due)} → {taka(proposed!.total-proposed!.paid)}. {text('Stock quantities and lot costs will follow the corrected source.','স্টকের পরিমাণ ও লটের দাম সংশোধিত বিল অনুযায়ী হবে।')}</p>{proposed!.inventoryLines?.map((line,index)=><p key={index}>{proposed!.cartSnapshot?.[index].product.name}: {purchase.inventoryLines?.[index]?.quantity??0} → {line.quantity} {text('base units','মূল একক')} · {text('cost','কেনা দাম')} {taka(line.unitCost??0)}</p>)}</>:mode==='payment'?<p>{text('Payment','পরিশোধ')} {taka(paymentTotal)} · {text('Due','দেনা')} {taka(position.due)} → {taka(position.due-paymentTotal)}</p>:<><p>{text('Return','ফেরত')} {taka(quote!.amount)} · {text('Due reduction','দেনা কমবে')} {taka(quote!.dueReduction)} · {settlement==='cash'?text('Refund','ফেরত টাকা'):text('Credit','জমা')} {taka(quote!.excess)}{(returnSplitPreview?.proratedLandedCostReversal ?? 0) > 0 ? ` · ${text('Landed Cost Reversal (Cash/Bank)', 'ল্যান্ডেড খরচ ফেরত')}: ${taka(returnSplitPreview!.proratedLandedCostReversal)}` : ''}</p>{requested.filter(l=>l.quantity>0).map(l=><p key={l.index}>{purchase.cartSnapshot![l.index].product.name}: {l.quantity} {purchase.cartSnapshot![l.index].product.unit}</p>)}</>}
     <div className="flex flex-wrap gap-2"><Button variant="outline" onClick={()=>setReview(false)}>{text('Back to edit','ফিরে সংশোধন করুন')}</Button><Button onClick={confirm}>{liveMode?text('Confirm purchase','ক্রয় নিশ্চিত করুন'):text('Confirm purchase preview','ক্রয়ের প্রিভিউ নিশ্চিত করুন')}</Button></div>
    </section>}
   {error&&<p role="alert" className="rounded-lg bg-danger-bg p-3 text-sm text-danger">{error}</p>}
   <Button variant="outline" onClick={onClose}>{text('Close','বন্ধ করুন')}</Button>
  </div>
 </DialogContent></Dialog>;
}

