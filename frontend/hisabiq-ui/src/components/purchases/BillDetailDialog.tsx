import { Link } from 'react-router-dom';
import { ExternalLink, FileImage, HandCoins, Printer } from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../Dialog';
import { Button } from '../Button';
import { StatusBadge } from '../StatusBadge';
import type { PaymentSplit } from '../../types/erp';
import { taka } from '../../utils/currency';
import {useUiCopy} from '../../i18n/useUiCopy';
import { PhotoUploader } from '../products/PhotoUploader';
import { printReceipt } from '../brand/printReceipt';
import type { PrintPaperSize } from '../../documents/previewSettings';
import {
  buildPurchaseBillReceiptProps,
  type PurchaseExtraCostItem,
} from '../../utils/purchaseWorkflowRules';
import { buildExpenseVoucherReceiptProps } from '../../utils/transactionReceiptRules';
import { collectPartyMultiRoleBalances } from '../../utils/partyReceiptHelper';
import { useTenantSettings } from '../../settings/TenantSettingsProvider';

export type BillDetailLine = {
  name: string;
  qty: string;
  unitCost?: number;
  landedUnitCost?: number;
  allocatedExtraCost?: number;
  total: number;
};

export type BillDetail = {
  ref: string;
  date: string;
  party: string;
  partyId?: string;
  partyPhone?: string;
  billKind?: 'purchase' | 'expense';
  description: string;
  category?: string;
  memoNo?: string;
  notes?: string;
  subtotal?: number;
  discount?: number;
  rounding?: number;
  total: number;
  paid: number;
  payments?: PaymentSplit[];
  extraCosts?: PurchaseExtraCostItem[];
  lines?: BillDetailLine[];
  receipt?: string;
  cancelled?: boolean;
  hideCosts?: boolean;
  payeePayable?: number;
  payeeAdvance?: number;
};

export function BillDetailDialog({ bill, onClose, onPay, onEdit, onReceiptChange, history = [] }: {bill: BillDetail | null;onClose: () => void;onPay?: () => void;onEdit?: () => void;onReceiptChange?: (receipt?: string) => void;history?: string[];}) {
  const {text,word,language}=useUiCopy();
  const { state: tenant } = useTenantSettings();
  const showMultiRole = Boolean(tenant.sections.invoices.showMultiRoleBalanceOnReceipts);
  const due = bill ? bill.total - bill.paid : 0;
  const hideCosts = Boolean(bill?.hideCosts);
  const extraCosts = (bill?.extraCosts ?? []).filter((ec) => Number(ec.amount) > 0);
  const extraCostTotal = extraCosts.reduce((s, ec) => s + Number(ec.amount), 0);

  const handlePrint = (paper: PrintPaperSize) => {
    if (!bill) return;
    const multiRoleBalances = bill.partyId ? collectPartyMultiRoleBalances(bill.partyId) : [];
    const receiptProps = bill.billKind === 'expense'
      ? buildExpenseVoucherReceiptProps({
          voucherId: bill.ref,
          date: bill.date,
          payeeName: bill.party || text('General Expense', 'সাধারণ খরচ'),
          payeePhone: bill.partyPhone,
          category: bill.category || 'Expense',
          description: bill.description,
          amount: hideCosts ? 0 : bill.total,
          method: bill.payments?.[0]?.method || 'Cash',
          account: bill.payments?.[0]?.account,
          reference: bill.memoNo,
          note: bill.notes,
          payeePayable: bill.payeePayable,
          payeeAdvance: bill.payeeAdvance,
          showMultiRoleBalance: showMultiRole,
          multiRoleBalances,
          language,
        })
      : buildPurchaseBillReceiptProps({
          ref: bill.ref,
          date: bill.date,
          supplier: bill.party,
          supplierPhone: bill.partyPhone,
          memoNo: bill.memoNo,
          notes: bill.notes,
          items: bill.description,
          subtotal: hideCosts ? 0 : bill.subtotal,
          discount: hideCosts ? 0 : bill.discount,
          rounding: hideCosts ? 0 : bill.rounding,
          total: hideCosts ? 0 : bill.total,
          paid: hideCosts ? 0 : bill.paid,
          payments: hideCosts ? [] : bill.payments,
          extraCosts: hideCosts ? [] : extraCosts,
          lines: hideCosts
            ? bill.lines?.map((l) => ({ name: l.name, qty: l.qty, unitCost: 0, total: 0 }))
            : bill.lines?.map((l) => ({
                name: l.name,
                qty: l.qty,
                unitCost: l.unitCost ?? 0,
                landedUnitCost: l.landedUnitCost,
                total: l.total,
              })),
          showMultiRoleBalance: showMultiRole,
          multiRoleBalances,
          language,
        });
    if (!printReceipt(receiptProps, undefined, { paperOverride: paper })) {
      toast.error(text('Could not start print preview.', 'প্রিন্ট প্রিভিউ শুরু করা যায়নি।'));
    }
  };

  return (
    <Dialog open={!!bill} onOpenChange={(o) => !o && onClose()}>
      <DialogContent role="dialog" aria-label={text("Bill details","বিলের বিস্তারিত")} className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
        {bill &&
        <>
            <DialogHeader>
              <DialogTitle className="flex flex-wrap items-center gap-2">
                {bill.ref}
                {bill.cancelled ? <StatusBadge tone="neutral">{text('Cancelled','বাতিল')}</StatusBadge> : due === 0 ? <StatusBadge tone="success" dot>{text('Paid','পরিশোধ')}</StatusBadge> : bill.paid > 0 ? <StatusBadge tone="warning" dot>{text('Partial','আংশিক')}</StatusBadge> : <StatusBadge tone="danger" dot>{text('Due','বাকি')}</StatusBadge>}
              </DialogTitle>
              <DialogDescription>{bill.date}{bill.category ? ` · ${bill.category}` : ''}{bill.memoNo ? ` · ${text('Memo','মেমো')}: ${bill.memoNo}` : ''}</DialogDescription>
            </DialogHeader>
            <div className="grid gap-4 md:grid-cols-[1fr_260px]">
              <div className="space-y-3">
                <div className="flex min-h-44 items-center justify-center overflow-hidden rounded-lg border border-border bg-ink-50">
                  {bill.receipt ?
                    <img src={bill.receipt} alt={`Receipt for ${bill.ref}`} className="max-h-[42vh] w-full object-contain" /> :
                    <div className="p-5 text-center text-sm text-ink-500">
                      <FileImage className="mx-auto mb-2 size-7 text-helper" />
                      {text('No receipt attached','কোনো রসিদ নেই')}
                    </div>
                  }
                </div>
                {bill.lines && bill.lines.length > 0 && (
                  <section data-bill-detail-lines className="rounded-lg border border-border">
                    <p className="border-b border-border px-3 py-2 text-[11px] font-medium uppercase tracking-wide text-ink-400">
                      {text('Items & Landed Cost','পণ্য ও ল্যান্ডেড ক্রয়মূল্য')}
                    </p>
                    <div className="divide-y divide-border">
                      {bill.lines.map((line, idx) => (
                        <div key={idx} className="flex items-start justify-between gap-2 px-3 py-2 text-xs">
                          <div className="min-w-0">
                            <p className="font-medium text-ink">{line.name}</p>
                            <p className="text-[11px] text-ink-500">
                              {line.qty}
                              {!hideCosts && typeof line.unitCost === 'number' && ` · ${text('Base','মূল')}: ${taka(line.unitCost)}`}
                              {!hideCosts && typeof line.landedUnitCost === 'number' && Math.abs(line.landedUnitCost - (line.unitCost ?? 0)) > 0.001 && (
                                <span className="ml-1 font-medium text-teal-700">
                                  · {text('Landed','ল্যান্ডেড')}: {taka(line.landedUnitCost)}
                                </span>
                              )}
                            </p>
                          </div>
                          {!hideCosts && <span className="shrink-0 font-medium text-ink">{taka(line.total)}</span>}
                        </div>
                      ))}
                    </div>
                  </section>
                )}
              </div>
              <div className="space-y-3 text-sm">
                <div>
                  <p className="text-xs text-ink-500">{text('Party','প্রাপক / সরবরাহকারী')}</p>
                  {bill.partyId ?
                    <Link to={`/app/parties?id=${bill.partyId}`} className="inline-flex items-center gap-1 font-medium text-teal-700 hover:underline">
                      {bill.party} <ExternalLink className="size-3" />
                    </Link> :
                    <p className="font-medium text-ink">{bill.party}</p>
                  }
                </div>
                <div>
                  <p className="text-xs text-ink-500">{text('Details','বিবরণ')}</p>
                  <p className="text-ink-700">{bill.description}</p>
                </div>
                {!hideCosts ? (
                  <div className="space-y-1.5 rounded-lg bg-ink-50 p-3">
                    <p className="flex justify-between"><span className="text-ink-500">{word('total')}</span><span className="font-medium">{taka(bill.total)}</span></p>
                    <p className="flex justify-between"><span className="text-ink-500">{text('Paid','পরিশোধ')}</span><span>{taka(bill.paid)}</span></p>
                    <p className="flex justify-between border-t border-ink-200 pt-1.5 font-semibold"><span>{word('due')}</span><span className={due > 0 ? 'text-danger' : 'text-success'}>{taka(due)}</span></p>
                    {extraCostTotal > 0 && (
                      <p className="flex justify-between border-t border-ink-200 pt-1.5 text-xs text-teal-700">
                        <span>{text('Landed extra costs (Cash/Bank)','অতিরিক্ত খরচ (ক্যাশ/ব্যাংক)')}</span>
                        <span className="font-semibold">+{taka(extraCostTotal)}</span>
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="rounded-lg bg-ink-50 p-3 text-xs text-ink-500">
                    {text('Cost & financial totals are hidden for your staff role.', 'আপনার স্টাফ ভূমিকার জন্য ক্রয়মূল্য ও আর্থিক তথ্য গোপন রাখা হয়েছে।')}
                  </div>
                )}
                {!hideCosts && extraCosts.length > 0 && (
                  <div data-bill-detail-extra-costs className="rounded-lg border border-teal-200 bg-teal-50/40">
                    <p className="border-b border-teal-200/70 px-3 py-2 text-[11px] font-medium uppercase tracking-wide text-teal-800">
                      {text('Extra Cost Breakdown','অতিরিক্ত খরচের বিবরণ')}
                    </p>
                    <div className="divide-y divide-teal-200/50">
                      {extraCosts.map((ec) => (
                        <div key={ec.id} className="flex items-center justify-between gap-2 px-3 py-1.5 text-[12px]">
                          <div className="min-w-0">
                            <p className="font-medium text-ink">{ec.category}</p>
                            <p className="truncate text-[10.5px] text-ink-500">
                              {ec.method}{ec.payeeName ? ` · ${ec.payeeName}` : ''}
                            </p>
                          </div>
                          <span className="shrink-0 font-medium text-teal-800">{taka(ec.amount)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {!hideCosts && bill.payments && bill.payments.length > 0 && (
                  <div className="rounded-lg border border-border">
                    <p className="border-b border-border px-3 py-2 text-[11px] font-medium uppercase tracking-wide text-ink-400">{word('payments')}</p>
                    <div className="divide-y divide-border">
                      {bill.payments.map((payment) => (
                        <div key={payment.id} className="flex items-center justify-between gap-3 px-3 py-2 text-[12px]">
                          <div className="min-w-0">
                            <p className="font-medium text-ink">{payment.method}</p>
                            <p className="truncate text-[10.5px] text-ink-400">
                              {payment.chequeNumber
                                ? `${payment.bankName ?? 'Bank'} · #${payment.chequeNumber}${payment.chequeDate ? ` (${payment.chequeDate})` : ''}`
                                : payment.account ?? text('Default account','ডিফল্ট হিসাব')}
                            </p>
                          </div>
                          <span className="font-medium text-ink">{taka(payment.amount)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
            {onReceiptChange && !bill.cancelled && <PhotoUploader photos={bill.receipt ? [bill.receipt] : []} max={1} label={text("Attach receipt","রসিদের ছবি যোগ করুন")} onChange={photos => onReceiptChange(photos[0])} hint={text("Attach a photo of the receipt for your records.","হিসাবের সুবিধার জন্য রসিদের ছবি যুক্ত করুন।")} />}
            {!!history.length && <section aria-label="Change history" className="rounded-lg border border-border p-3 text-xs"><p className="mb-2 font-semibold text-ink">{text('Change history','পরিবর্তনের ইতিহাস')}</p>{history.map((entry, i) => <p key={i} className="text-ink-600">{entry}</p>)}</section>}
            <DialogFooter className="flex-wrap gap-2">
              <div className="mr-auto flex flex-wrap items-center gap-1.5" data-bill-print-actions>
                <Button type="button" variant="outline" size="sm" onClick={() => handlePrint('A4')}>
                  <Printer className="size-3.5" aria-hidden="true" /> {text('Print A4','A4 প্রিন্ট')}
                </Button>
                <Button type="button" variant="outline" size="sm" onClick={() => handlePrint('80 mm')}>
                  80mm
                </Button>
                <Button type="button" variant="outline" size="sm" onClick={() => handlePrint('58 mm')}>
                  58mm
                </Button>
              </div>
              {onEdit && !bill.cancelled && <Button variant="outline" onClick={onEdit}>{text('Correct expense','খরচ সংশোধন')}</Button>}
              <Button variant="outline" onClick={onClose}>{text('Close','বন্ধ করুন')}</Button>
              {!hideCosts && due > 0 && !bill.cancelled &&
                <Button
                  disabled={!onPay} title={!onPay ? 'Source-linked bill payment requires integration.' : undefined}
                  onClick={onPay}>
                  <HandCoins className="size-4" /> {text('Pay','পরিশোধ')} {taka(due)}
                </Button>
              }
            </DialogFooter>
            {!hideCosts && due > 0 && !onPay && !bill.cancelled && <p className="text-xs text-ink-500">{text('Source-linked bill payment requires integration. No payment has been recorded.','বিলের বাকি পরিশোধ করতে সার্ভার সংযোগ দরকার। কোনো টাকা লেখা হয়নি।')}</p>}
          </>
        }
      </DialogContent>
    </Dialog>);

}

