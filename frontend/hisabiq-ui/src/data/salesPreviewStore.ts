import {getPartyPreviewSnapshot} from './partyPreviewStore.ts';
import {recoveryStore} from '../recovery/store.ts';
import type {RecoveryContext} from '../recovery/model.ts';
import type {CustomerCredit, SalesInvoice, SalesReturn, SaleTemplate} from '../types/erp.ts';
import {customerCredits, salesInvoices, salesReturns, saleTemplates, salesDrafts, type SalesDraft} from './sales.ts';
import {getProductImportPreviewSnapshot} from './productImportPreviewStore.ts';
import {unitsFor} from '../utils/units.ts';
import {cartFromPreset,templateCart} from '../utils/salePresets.ts';

/** Single-browser-session design preview. No backend, stock, ledger or cash posting. */
type SalesPreview={invoices:SalesInvoice[];returns:SalesReturn[];credits:CustomerCredit[];templates:SaleTemplate[];drafts:SalesDraft[]};
let snapshot:SalesPreview=structuredClone({invoices:salesInvoices,returns:salesReturns,credits:customerCredits,templates:saleTemplates,drafts:salesDrafts});
const listeners=new Set<()=>void>();

export interface SalesPaymentReceiptEvent {
  readonly id: string;
  readonly partyId?: string;
  readonly customerName: string;
  readonly customerPhone?: string;
  readonly amount: number;
  readonly invoices: readonly string[];
  readonly recordedAt: number;
}

let lastPaymentReceipt: SalesPaymentReceiptEvent | null = null;
const paymentReceiptListeners = new Set<() => void>();

function notifyPaymentReceiptListeners(): void {
  for (const listener of paymentReceiptListeners) listener();
}

export const getLastSalesPaymentReceipt = (): SalesPaymentReceiptEvent | null => lastPaymentReceipt;

export function subscribeSalesPaymentReceipt(listener: () => void): () => void {
  paymentReceiptListeners.add(listener);
  return () => {
    paymentReceiptListeners.delete(listener);
  };
}

export function clearLastSalesPaymentReceipt(): void {
  if (lastPaymentReceipt === null) return;
  lastPaymentReceipt = null;
  notifyPaymentReceiptListeners();
}

/**
 * Pure detector for newly recorded customer payments on existing Sales invoices.
 * Ignores Customer Credit applications, invoice edits without new cash/bank/MFS payments,
 * and bulk hydration.
 */
export function detectSalesPaymentReceipt(
  prevInvoices: readonly SalesInvoice[],
  nextInvoices: readonly SalesInvoice[],
): SalesPaymentReceiptEvent | null {
  const prevById = new Map(prevInvoices.map((inv) => [inv.id, inv]));
  let totalDelta = 0;
  const matchedInvoices: string[] = [];
  let customerName = '';
  let partyId: string | undefined;
  let customerPhone: string | undefined;

  for (const inv of nextInvoices) {
    const old = prevById.get(inv.id);
    if (!old) continue;
    const oldPayments = Array.isArray(old.payments) ? old.payments : [];
    const nextPayments = Array.isArray(inv.payments) ? inv.payments : [];
    if (nextPayments.length <= oldPayments.length) continue;

    const added = nextPayments.slice(oldPayments.length);
    const cashPayments = added.filter(
      (p) => p && p.method !== 'Customer Credit' && Number.isFinite(Number(p.amount)) && Number(p.amount) > 0,
    );
    if (cashPayments.length === 0) continue;

    const paidDelta = Math.round((Number(inv.paid) - Number(old.paid)) * 100) / 100;
    if (!(paidDelta > 0)) continue;

    const addedCashSum =
      Math.round(cashPayments.reduce((sum, p) => sum + Number(p.amount), 0) * 100) / 100;
    const effectiveDelta = Math.min(paidDelta, addedCashSum);
    if (!(effectiveDelta > 0)) continue;

    totalDelta = Math.round((totalDelta + effectiveDelta) * 100) / 100;
    matchedInvoices.push(inv.invoice);
    if (!customerName) {
      customerName = inv.party;
      partyId = inv.partyId;
      customerPhone = inv.phone;
    }
  }

  if (totalDelta <= 0 || matchedInvoices.length === 0 || !customerName) return null;
  const now = Date.now();
  return {
    id: `sales-pay-${now}-${matchedInvoices[0]}`,
    ...(partyId ? { partyId } : {}),
    customerName,
    ...(customerPhone ? { customerPhone } : {}),
    amount: totalDelta,
    invoices: matchedInvoices,
    recordedAt: now,
  };
}

export const getSalesPreviewSnapshot=()=>snapshot;
export function subscribeSalesPreview(listener:()=>void) {
  listeners.add(listener);return ()=>{listeners.delete(listener);};
}
let salesWriteHook: ((key: keyof SalesPreview, next: SalesPreview, prev: SalesPreview) => void) | null = null;
export function setSalesWriteHook(hook: ((key: keyof SalesPreview, next: SalesPreview, prev: SalesPreview) => void) | null): void {
  salesWriteHook = hook;
}
export function hydrateSalesStore(next: Partial<SalesPreview>): void {
  snapshot = {
    invoices: next.invoices ? structuredClone(next.invoices) : [],
    returns: next.returns ? structuredClone(next.returns) : [],
    credits: next.credits ? structuredClone(next.credits) : [],
    templates: next.templates ? structuredClone(next.templates) : [],
    drafts: next.drafts ? structuredClone(next.drafts) : [],
  };
  if (lastPaymentReceipt !== null) {
    lastPaymentReceipt = null;
    notifyPaymentReceiptListeners();
  }
  for (const listener of listeners) listener();
}
export function updateSalesPreview<K extends keyof SalesPreview>(key:K,update:(items:SalesPreview[K])=>SalesPreview[K]) {
  const prev = snapshot;
  snapshot={...snapshot,[key]:update(snapshot[key])};
  if (key === 'invoices') {
    const detected = detectSalesPaymentReceipt(prev.invoices, snapshot.invoices);
    if (detected) {
      lastPaymentReceipt = detected;
      notifyPaymentReceiptListeners();
    }
  }
  for(const listener of listeners)listener();
  salesWriteHook?.(key, snapshot, prev);
}
export function saveSaleTemplate(template:Omit<SaleTemplate,'id'|'lastUsed'>,expected?:SaleTemplate):SaleTemplate {
  if(!template.name.trim()||!template.lines.length||!Number.isFinite(template.total)||template.total<0)
    throw new Error('Add a template name and valid products.');
  if(expected&&JSON.stringify(snapshot.templates.find(item=>item.id===expected.id))!==JSON.stringify(expected))
    throw new Error('Template changed. Close and reopen the editor.');
  const catalog=getProductImportPreviewSnapshot().products;
  if(template.lines.some(line=>{
    const product=catalog.find(item=>item.id===line.productId);
    return product&&!unitsFor(product).includes(line.unit);
  }))throw new Error('Choose a valid product unit.');
  const lines=cartFromPreset(template.lines,catalog);
  if(lines.length!==template.lines.length)throw new Error('A source product is unavailable.');
  const validated=templateCart(lines);
  const saved:SaleTemplate={...structuredClone(template),...validated,name:template.name.trim(),id:expected?.id??`template-${crypto.randomUUID()}`,lastUsed:expected?.lastUsed??'Not used yet'};
  updateSalesPreview('templates',items=>expected?items.map(item=>item.id===expected.id?saved:item):[saved,...items]);
  return saved;
}

export type DraftRecoveryContext={tenantId:string;actorId:string;allowed:boolean};
export const legacyRecoveryContext=(ctx:DraftRecoveryContext):RecoveryContext=>({tenantId:ctx.tenantId,actorId:ctx.actorId,view:ctx.allowed,restore:ctx.allowed,purge:false,owner:false,modules:['sales']});
export function listDeletedSalesDrafts(ctx:DraftRecoveryContext){if(!ctx.allowed||!ctx.actorId||ctx.tenantId!=='t1')return [];return recoveryStore.list(legacyRecoveryContext(ctx)).filter(r=>r.kind==='sales-draft'&&r.state==='deleted').map(r=>({draft:r.payload as SalesDraft,tenantId:r.tenantId,deletedBy:r.deletedBy,deletedAt:r.deletedAt,expiresAt:r.expiresAt,deletionId:r.deletionId}));}
export function deleteSalesDraft(id:string,ctx:DraftRecoveryContext,now:string){return recoveryStore.delete('sales-draft',id,legacyRecoveryContext(ctx),now);}
export function restoreSalesDraft(deletionId:string,ctx:DraftRecoveryContext,now:string){const context=legacyRecoveryContext(ctx);const record=recoveryStore.list(context).find(r=>r.deletionId===deletionId);if(!record)throw Error('Deleted draft unavailable. Use its deletion identity.');if(record.state==='restored')return;recoveryStore.restore(deletionId,context,now);}
function checkProducts(lines:readonly {productId:string}[]){if(lines.some(line=>!getProductImportPreviewSnapshot().products.some(p=>p.id===line.productId)))throw Error('A source product is unavailable.');}
recoveryStore.register<SalesDraft>({kind:'sales-draft',module:'sales',tenantId:'t1',get:id=>snapshot.drafts.find(d=>d.id===id),label:d=>d.label,revision:JSON.stringify,checkRestore:d=>{checkProducts(d.lines);if(d.customerId&&!getPartyPreviewSnapshot().parties.some(p=>p.id===d.customerId))throw Error('The original party is unavailable.');},remove:id=>updateSalesPreview('drafts',items=>items.filter(d=>d.id!==id)),restore:d=>updateSalesPreview('drafts',items=>[d,...items])});
recoveryStore.register<SaleTemplate>({kind:'sale-template',module:'sales',tenantId:'t1',get:id=>snapshot.templates.find(d=>d.id===id),label:d=>d.name,revision:JSON.stringify,checkRestore:d=>{checkProducts(d.lines);if(d.customerId&&!getPartyPreviewSnapshot().parties.some(p=>p.id===d.customerId))throw Error('The original party is unavailable.');},remove:id=>updateSalesPreview('templates',items=>items.filter(d=>d.id!==id)),restore:d=>updateSalesPreview('templates',items=>[d,...items])});
