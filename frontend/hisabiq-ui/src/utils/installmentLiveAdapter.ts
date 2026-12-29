/**
 * SB-SALES-07 — Pure Live D1 Installments Adapter & Payload Builders.
 *
 * Maps GET /api/owner/installments server rows into the HisabIQ Installments UI model
 * and builds exact request bodies for POST /api/owner/installments* endpoints
 * (src/db/m06-owner-installments.ts).
 */

import type { PreviewInstallmentAgreement } from '../data/installmentPreviewStore.ts';
import type { InstallmentPaymentPreviewEvent } from '../installments/collections.ts';
import type { InstallmentLifecycleEvent } from '../installments/lifecycle.ts';
import type { InstallmentScheduleRow } from '../installments/schedule.ts';

export interface HydratedInstallmentBundle {
  readonly agreement: PreviewInstallmentAgreement;
  readonly receipts: InstallmentPaymentPreviewEvent[];
  readonly events: InstallmentLifecycleEvent[];
}

function asRec(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
}

function num(v: unknown, fallback = 0): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function tkToPaisa(v: unknown): number {
  return Math.round(num(v, 0) * 100);
}

function paisaToTk(paisa: number): number {
  return Math.round(Number(paisa || 0)) / 100;
}

function isoDateFromMs(ms: unknown, fallback = '2026-12-29'): string {
  const n = num(ms, 0);
  if (n > 0) {
    try {
      return new Date(n).toISOString().slice(0, 10);
    } catch {
      return fallback;
    }
  }
  return fallback;
}

export function mapServerInstallmentAgreement(raw: unknown): HydratedInstallmentBundle | null {
  const r = asRec(raw);
  if (!r) return null;
  const agreementId = str(r.agreementId ?? r.agreement_id ?? r.id);
  const invoiceId = str(r.invoiceId ?? r.invoice_id ?? r.invoiceReference);
  const customerId = str(r.customerId ?? r.customer_id);
  if (!agreementId || !invoiceId) return null;

  const totalPaisa =
    r.agreementTotalPaisa !== undefined
      ? Math.round(num(r.agreementTotalPaisa, 0))
      : tkToPaisa(r.agreementTotal ?? r.cashTotal ?? 0);
  const downPaymentPaisa =
    r.downPaymentPaisa !== undefined
      ? Math.round(num(r.downPaymentPaisa, 0))
      : tkToPaisa(r.downPayment ?? 0);

  const rawSchedules = Array.isArray(r.schedules) ? r.schedules : [];
  const schedule: InstallmentScheduleRow[] = rawSchedules
    .map((entry, idx) => {
      const s = asRec(entry);
      if (!s) return null;
      const amountPaisa =
        s.amountPaisa !== undefined ? Math.round(num(s.amountPaisa, 0)) : tkToPaisa(s.amount ?? 0);
      return {
        id: str(s.scheduleId ?? s.schedule_id ?? s.id) || `${agreementId}-s-${idx + 1}`,
        dueDate: str(s.dueDate ?? s.due_date) || str(r.firstDueDate ?? r.first_due_date) || '2027-01-01',
        amountPaisa: Math.max(0, amountPaisa),
        editedAmount: Boolean(s.editedAmount ?? s.edited_amount),
        editedDate: Boolean(s.editedDate ?? s.edited_date),
      };
    })
    .filter((row): row is InstallmentScheduleRow => row !== null);

  const rawReceipts = Array.isArray(r.receipts) ? r.receipts : [];
  const receipts: InstallmentPaymentPreviewEvent[] = [];
  for (let idx = 0; idx < rawReceipts.length; idx += 1) {
    const rc = asRec(rawReceipts[idx]);
    if (!rc) continue;
    const receiptId = str(rc.receiptId ?? rc.receipt_id ?? rc.id);
    if (!receiptId) continue;
    const amountPaisa =
      rc.amountPaisa !== undefined ? Math.round(num(rc.amountPaisa, 0)) : tkToPaisa(rc.amount ?? 0);
    const rawMethod = str(rc.method);
    const method: 'Cash' | 'Mobile Banking' | 'Bank' =
      rawMethod === 'Mobile Banking' || rawMethod === 'bKash' || rawMethod === 'Nagad'
        ? 'Mobile Banking'
        : rawMethod === 'Bank' || rawMethod === 'Card' || rawMethod === 'Cheque'
          ? 'Bank'
          : 'Cash';
    const accountId = str(rc.bankAccountId ?? rc.bank_account_id) || 'acc-cash';
    const rawAllocs = Array.isArray(rc.allocations) ? rc.allocations : [];
    const allocations: { scheduleItemId: string; amountPaisa: number }[] = [];
    for (const a of rawAllocs) {
      const ar = asRec(a);
      if (!ar) continue;
      const scheduleItemId = str(ar.scheduleId ?? ar.schedule_id ?? ar.scheduleItemId);
      const allocPaisa =
        ar.amountPaisa !== undefined ? Math.round(num(ar.amountPaisa, 0)) : tkToPaisa(ar.amount ?? 0);
      if (scheduleItemId && allocPaisa > 0) {
        allocations.push({ scheduleItemId, amountPaisa: allocPaisa });
      }
    }
    const createdAtMs = num(rc.createdAtMs ?? rc.created_at_ms, 0);
    receipts.push({
      id: receiptId,
      agreementId,
      date: str(rc.paidDate ?? rc.paid_date) || isoDateFromMs(createdAtMs),
      amountPaisa: Math.max(0, amountPaisa),
      splits: [{ method, accountId, amountPaisa: Math.max(0, amountPaisa) }],
      allocations,
      operationId: `live-rcpt-${receiptId}`,
      sourceSequence: idx + 1,
      createdAt: createdAtMs > 0 ? new Date(createdAtMs).toISOString() : new Date().toISOString(),
    });
  }

  const rawEvents = Array.isArray(r.events) ? r.events : [];
  const events: InstallmentLifecycleEvent[] = [];
  let revision = 0;
  for (let idx = 0; idx < rawEvents.length; idx += 1) {
    const ev = asRec(rawEvents[idx]);
    if (!ev) continue;
    const eventId = str(ev.eventId ?? ev.event_id ?? ev.id) || `${agreementId}-ev-${idx + 1}`;
    const eventType = str(ev.eventType ?? ev.event_type).toUpperCase();
    const payload = asRec(ev.payload) ?? {};
    const reason = str(ev.reason) || eventType;
    const actorId = str(ev.actorId ?? ev.actor_id) || 'owner';
    const createdAtMs = num(ev.createdAtMs ?? ev.created_at_ms, 0);
    const effectiveDate = isoDateFromMs(createdAtMs);

    if (eventType === 'RECEIPT_REVERSAL') {
      const sourceReceiptId = str(payload.receiptId ?? payload.sourceReceiptId);
      if (!sourceReceiptId) continue;
      revision += 1;
      events.push({
        id: eventId,
        type: 'receipt-reversal',
        agreementId,
        sourceReceiptId,
        reason,
        actorId,
        operationId: `live-evt-${eventId}`,
        revision,
        sequence: revision,
        effectiveDate,
        sourceSequence: receipts.length + idx + 1,
      });
    } else if (eventType === 'EARLY_SETTLEMENT') {
      const amountPaisa = Math.max(
        0,
        Math.round(num(payload.settlementDiscountPaisa ?? payload.discountPaisa, 0)) ||
          tkToPaisa(payload.settlementDiscount ?? 0),
      );
      if (amountPaisa <= 0) continue;
      revision += 1;
      events.push({
        id: eventId,
        type: 'agreement-reduction',
        agreementId,
        amountPaisa,
        reason,
        actorId,
        operationId: `live-evt-${eventId}`,
        revision,
        sequence: revision,
        effectiveDate,
        sourceSequence: receipts.length + idx + 1,
      });
    } else if (eventType === 'RETURN_ADJUSTMENT') {
      const amountPaisa = Math.max(
        0,
        Math.round(num(payload.scheduleReducedPaisa ?? payload.returnAmountPaisa, 0)) ||
          tkToPaisa(payload.returnAmount ?? 0),
      );
      if (amountPaisa <= 0) continue;
      revision += 1;
      events.push({
        id: eventId,
        type: 'return-adjustment',
        agreementId,
        lineKey: str(payload.returnId) || 'return-adj',
        returnedBaseQuantity: 1,
        amountPaisa,
        disposition: 'Adjust due',
        reason,
        actorId,
        operationId: `live-evt-${eventId}`,
        revision,
        sequence: revision,
        effectiveDate,
        sourceSequence: receipts.length + idx + 1,
      });
    }
  }

  const agreement: PreviewInstallmentAgreement = {
    id: agreementId,
    invoiceReference: invoiceId,
    customerId: customerId || 'CUS-UNKNOWN',
    customerName: str(r.customerName ?? r.customer_name) || 'Customer',
    createdAt: isoDateFromMs(r.createdAtMs ?? r.created_at_ms),
    operationId: `live-agr-${agreementId}`,
    totalPaisa: Math.max(0, totalPaisa),
    downPaymentPaisa: Math.max(0, downPaymentPaisa),
    schedule,
    lineSnapshot: [{ key: `${invoiceId}-total`, productId: invoiceId, amountPaisa: Math.max(0, totalPaisa) }],
    paymentSnapshot:
      downPaymentPaisa > 0
        ? [{ method: 'Cash', account: 'Cash counter', amountPaisa: Math.max(0, downPaymentPaisa) }]
        : [],
    serverVersion: Math.max(1, Math.round(num(r.version, 1))),
    serverStatus: str(r.status) || 'Active',
  };

  return { agreement, receipts, events };
}

export function buildCreateInstallmentPayload(input: {
  readonly operationId?: string;
  readonly invoiceId: string;
  readonly customerId: string;
  readonly cashTotal: number;
  readonly markupMode?: 'direct' | 'amount' | 'percent';
  readonly markupValue?: number;
  readonly downPayment: number;
  readonly frequency?: 'Monthly' | 'Weekly';
  readonly firstDueDate: string;
  readonly schedule: readonly InstallmentScheduleRow[];
  readonly notes?: string;
}): Record<string, unknown> {
  const markupMode = input.markupMode ?? 'direct';
  const schedules = input.schedule.map((row) => ({
    dueDate: row.dueDate,
    amount: paisaToTk(row.amountPaisa),
  }));
  return {
    ...(input.operationId ? { operationId: input.operationId } : {}),
    invoiceId: input.invoiceId,
    customerId: input.customerId,
    cashTotal: Math.round(input.cashTotal * 100) / 100,
    markupMode,
    markupValue:
      input.markupValue !== undefined
        ? input.markupValue
        : markupMode === 'direct'
          ? Math.round(input.cashTotal * 100) / 100
          : 0,
    downPayment: Math.round(input.downPayment * 100) / 100,
    frequency: input.frequency ?? 'Monthly',
    firstDueDate: input.firstDueDate,
    installmentCount: schedules.length,
    schedules,
    ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
  };
}

export function buildRecordReceiptPayload(input: {
  readonly operationId?: string;
  readonly agreementId: string;
  readonly paidDate: string;
  readonly amountPaisa: number;
  readonly method: string;
  readonly bankAccountId?: string;
  readonly expectedVersion?: number;
  readonly notes?: string;
}): Record<string, unknown> {
  const method =
    input.method === 'bKash' || input.method === 'Nagad' || input.method === 'Mobile Banking'
      ? 'Mobile Banking'
      : input.method === 'Bank' || input.method === 'Card'
        ? 'Bank'
        : input.method === 'Cheque'
          ? 'Cheque'
          : 'Cash';
  return {
    ...(input.operationId ? { operationId: input.operationId } : {}),
    agreementId: input.agreementId,
    paidDate: input.paidDate,
    method,
    amount: paisaToTk(input.amountPaisa),
    ...(input.bankAccountId && method !== 'Cash' ? { bankAccountId: input.bankAccountId } : {}),
    ...(input.expectedVersion ? { expectedVersion: input.expectedVersion } : {}),
    ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
  };
}

export function buildReverseReceiptPayload(input: {
  readonly operationId?: string;
  readonly agreementId: string;
  readonly receiptId: string;
  readonly reason: string;
  readonly expectedVersion?: number;
}): Record<string, unknown> {
  return {
    ...(input.operationId ? { operationId: input.operationId } : {}),
    agreementId: input.agreementId,
    receiptId: input.receiptId,
    reason: input.reason.trim(),
    ...(input.expectedVersion ? { expectedVersion: input.expectedVersion } : {}),
  };
}

export function buildReschedulePayload(input: {
  readonly operationId?: string;
  readonly agreementId: string;
  readonly reason: string;
  readonly rows: readonly InstallmentScheduleRow[];
  readonly expectedVersion?: number;
}): Record<string, unknown> {
  return {
    ...(input.operationId ? { operationId: input.operationId } : {}),
    agreementId: input.agreementId,
    reason: input.reason.trim(),
    schedules: input.rows.map((row) => ({
      dueDate: row.dueDate,
      amount: paisaToTk(row.amountPaisa),
    })),
    ...(input.expectedVersion ? { expectedVersion: input.expectedVersion } : {}),
  };
}

export function buildSettlePayload(input: {
  readonly operationId?: string;
  readonly agreementId: string;
  readonly paidAmountPaisa: number;
  readonly settlementDiscountPaisa: number;
  readonly method?: string;
  readonly bankAccountId?: string;
  readonly paidDate?: string;
  readonly reason: string;
  readonly expectedVersion?: number;
}): Record<string, unknown> {
  return {
    ...(input.operationId ? { operationId: input.operationId } : {}),
    agreementId: input.agreementId,
    paidAmount: paisaToTk(input.paidAmountPaisa),
    settlementDiscount: paisaToTk(input.settlementDiscountPaisa),
    method: input.method || 'Cash',
    ...(input.bankAccountId ? { bankAccountId: input.bankAccountId } : {}),
    ...(input.paidDate ? { paidDate: input.paidDate } : {}),
    reason: input.reason.trim() || 'Early settlement',
    ...(input.expectedVersion ? { expectedVersion: input.expectedVersion } : {}),
  };
}

export function buildReturnAdjustmentPayload(input: {
  readonly operationId?: string;
  readonly agreementId: string;
  readonly returnAmountPaisa: number;
  readonly returnId?: string;
  readonly reason: string;
  readonly expectedVersion?: number;
}): Record<string, unknown> {
  return {
    ...(input.operationId ? { operationId: input.operationId } : {}),
    agreementId: input.agreementId,
    returnAmount: paisaToTk(input.returnAmountPaisa),
    ...(input.returnId ? { returnId: input.returnId } : {}),
    reason: input.reason.trim() || 'Return adjustment',
    ...(input.expectedVersion ? { expectedVersion: input.expectedVersion } : {}),
  };
}
