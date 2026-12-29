/**
 * M06 SB-SALES-03: Real D1 Installments / EMI Engine (Rules S02, S04, S21, S31).
 *
 * - Enforces 'Enable Installments' toggle ON for creating new agreements (S31),
 *   while keeping all pre-existing unpaid agreements readable, collectible,
 *   reschedulable, settleable, and reversible even when turned OFF.
 * - Named Customer mandatory (rejects Walk-in); supports direct / amount / percent markup.
 * - Atomic D1 `db.batch()`, SQL-time auth gates (zero pre-auth status oracles),
 *   idempotent `operationId`, optimistic concurrency `version` CAS, Cash Session gate on Cash,
 *   and linked PENDING Cheque creation on Cheque receipts.
 */
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  D1QueryResultLike,
} from '../types/worker-env.js';
import {
  resolveOwnerOrStaffAuthContext,
  type OwnerOrStaffWriteScopeLike,
} from './m03-owner-sql-auth.ts';
import { nextOwnerRecordId } from './m03-owner-record-id.ts';
import { dhakaTodayIso } from './m03-owner-dhaka-date.ts';

interface Row {
  readonly [key: string]: unknown;
}

export interface InstallmentScheduleSpec {
  readonly seqNo: number;
  readonly dueDate: string;
  readonly amountPaisa: number;
  readonly editedAmount: boolean;
  readonly editedDate: boolean;
}

export interface InstallmentAllocationItem {
  readonly scheduleId: string;
  readonly seqNo: number;
  readonly appliedPaisa: number;
}

export interface InstallmentWriteOptions {
  readonly token?: unknown;
  readonly ownerSubject?: unknown;
  readonly isStaff?: boolean;
  readonly payload?: unknown;
  readonly nowMs?: number;
}

const INV_RE = /^[A-Za-z0-9_-]{4,48}$/;
const AGR_RE = /^[A-Za-z0-9_-]{4,48}$/;
const CUS_RE = /^CUS-[0-9]{6,}$/;
const BANK_RE = /^BNK-[A-Za-z0-9_-]{4,28}$/;
const OP_RE = /^[A-Za-z0-9_:-]{8,64}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_PAISA = 1_000_000_000_000;

function cleanText(value: unknown, maxLen: number): string | null {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (s.length > maxLen || /[\u0000-\u001f\u007f]/.test(s)) return null;
  return s;
}

function toPaisa(
  value: unknown,
  { allowZero = true }: { readonly allowZero?: boolean } = {},
): number | null {
  if (value === undefined || value === null || value === '') return allowZero ? 0 : null;
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(n) || n < 0) return null;
  const p = Math.round(n * 100);
  if (!Number.isSafeInteger(p) || p > MAX_PAISA) return null;
  if (!allowZero && p <= 0) return null;
  return p;
}

function paisaToTk(paisa: unknown): number {
  return Math.round(Number(paisa || 0)) / 100;
}

function formatActorId(ownerSubject: unknown, isStaff: boolean): string {
  const s = String(ownerSubject || (isStaff ? 'staff' : 'owner'));
  if (s.startsWith('staff:') || s.startsWith('google:')) return s;
  return (isStaff ? 'staff:' : 'google:') + s;
}

async function hasTable(db: D1DatabaseLike, name: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
    .bind(name)
    .first<{ readonly ok?: number }>()
    .catch(() => null);
  return row?.ok === 1;
}

async function isInstallmentsSettingEnabled(db: D1DatabaseLike): Promise<boolean> {
  const row = await db
    .prepare("SELECT value FROM settings WHERE key = 'Enable Installments' LIMIT 1")
    .first<{ readonly value?: unknown }>()
    .catch(() => null);
  if (!row) return false;
  const raw = String(row.value ?? '').trim().toLowerCase();
  return raw === 'true' || raw === '1' || raw === 'yes';
}

async function isCashSessionRequired(db: D1DatabaseLike): Promise<boolean> {
  const row = await db
    .prepare("SELECT value FROM settings WHERE key = 'Require Cash Session' LIMIT 1")
    .first<{ readonly value?: unknown }>()
    .catch(() => null);
  if (!row) return true;
  const raw = String(row.value ?? '').trim().toLowerCase();
  return !(raw === 'false' || raw === '0' || raw === 'no');
}

function validateIsoDate(date: string): { year: number; month: number; day: number } | null {
  if (!DATE_RE.test(date)) return null;
  const [year, month, day] = date.split('-').map(Number);
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) {
    return null;
  }
  return { year, month, day };
}

function addMonthAnchor(first: { year: number; month: number; day: number }, offset: number): string {
  const mStart = new Date(Date.UTC(first.year, first.month - 1 + offset, 1));
  const y = mStart.getUTCFullYear();
  const m = mStart.getUTCMonth() + 1;
  const maxDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1, Math.min(first.day, maxDay))).toISOString().slice(0, 10);
}

function addWeeks(first: { year: number; month: number; day: number }, weeks: number): string {
  return new Date(Date.UTC(first.year, first.month - 1, first.day + 7 * weeks))
    .toISOString()
    .slice(0, 10);
}

export function computeInstallmentPricingPaisa(
  cashTotalPaisa: number,
  markupMode: 'direct' | 'amount' | 'percent',
  markupValueRaw: unknown,
): { readonly ok: true; readonly markupPaisa: number; readonly agreementTotalPaisa: number } | { readonly ok: false; readonly message: string } {
  if (!Number.isSafeInteger(cashTotalPaisa) || cashTotalPaisa < 0) {
    return { ok: false, message: 'Invalid cashTotal.' };
  }
  if (markupMode === 'direct') {
    const target = toPaisa(markupValueRaw, { allowZero: true });
    if (target === null || target < cashTotalPaisa) {
      return { ok: false, message: 'Direct installment total must be >= cash total.' };
    }
    return { ok: true, markupPaisa: target - cashTotalPaisa, agreementTotalPaisa: target };
  }
  if (markupMode === 'amount') {
    const markup = toPaisa(markupValueRaw, { allowZero: true });
    if (markup === null) return { ok: false, message: 'Invalid markup amount.' };
    return { ok: true, markupPaisa: markup, agreementTotalPaisa: cashTotalPaisa + markup };
  }
  if (markupMode === 'percent') {
    const pctNum = Number(String(markupValueRaw ?? '0').trim());
    if (!Number.isFinite(pctNum) || pctNum < 0 || pctNum > 500) {
      return { ok: false, message: 'Markup percentage must be between 0 and 500.' };
    }
    const bps = BigInt(Math.round(pctNum * 100));
    const markup = Number((BigInt(cashTotalPaisa) * bps + 5000n) / 10000n);
    return { ok: true, markupPaisa: markup, agreementTotalPaisa: cashTotalPaisa + markup };
  }
  return { ok: false, message: 'Unsupported markupMode.' };
}

export function buildInstallmentScheduleSpecs({
  remainingPaisa,
  frequency,
  count,
  firstDueDate,
  customSchedules,
}: {
  readonly remainingPaisa: number;
  readonly frequency: 'Monthly' | 'Weekly';
  readonly count: number;
  readonly firstDueDate: string;
  readonly customSchedules?: unknown;
}): { readonly ok: true; readonly schedules: InstallmentScheduleSpec[] } | { readonly ok: false; readonly message: string } {
  if (Array.isArray(customSchedules) && customSchedules.length > 0) {
    if (customSchedules.length > 120) {
      return { ok: false, message: 'Schedule cannot exceed 120 rows.' };
    }
    const out: InstallmentScheduleSpec[] = [];
    let sum = 0;
    let prevDate = '';
    for (let i = 0; i < customSchedules.length; i += 1) {
      const raw = customSchedules[i];
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, message: `Invalid schedule row at index ${i}.` };
      }
      const r = raw as Record<string, unknown>;
      const seqNo = r.seqNo !== undefined ? Number(r.seqNo) : i + 1;
      const dueDate = cleanText(r.dueDate, 10);
      const amountPaisa =
        r.amountPaisa !== undefined
          ? (Number.isSafeInteger(Number(r.amountPaisa)) && Number(r.amountPaisa) > 0
              ? Number(r.amountPaisa)
              : null)
          : toPaisa(r.amount, { allowZero: false });
      if (!Number.isSafeInteger(seqNo) || seqNo < 1 || seqNo > 120 || !dueDate || !validateIsoDate(dueDate) || amountPaisa === null) {
        return { ok: false, message: `Invalid schedule row #${i + 1}.` };
      }
      if (prevDate && dueDate <= prevDate) {
        return { ok: false, message: 'Schedule due dates must be strictly increasing.' };
      }
      prevDate = dueDate;
      sum += amountPaisa;
      out.push({
        seqNo: i + 1,
        dueDate,
        amountPaisa,
        editedAmount: r.editedAmount === true,
        editedDate: r.editedDate === true,
      });
    }
    if (sum !== remainingPaisa) {
      return {
        ok: false,
        message: `Schedule total (${paisaToTk(sum)}) must equal remaining balance (${paisaToTk(remainingPaisa)}).`,
      };
    }
    return { ok: true, schedules: out };
  }

  if (!Number.isSafeInteger(count) || count < 1 || count > 120) {
    return { ok: false, message: 'installmentCount must be between 1 and 120.' };
  }
  const parsedDate = validateIsoDate(firstDueDate);
  if (!parsedDate) return { ok: false, message: 'Valid firstDueDate (YYYY-MM-DD) is required.' };
  if (remainingPaisa > 0 && remainingPaisa < count) {
    return { ok: false, message: 'Too many installments for remaining balance.' };
  }
  const baseEach = Math.floor(remainingPaisa / count);
  const out: InstallmentScheduleSpec[] = [];
  for (let i = 0; i < count; i += 1) {
    const amountPaisa = i === count - 1 ? remainingPaisa - baseEach * (count - 1) : baseEach;
    const dueDate =
      frequency === 'Monthly' ? addMonthAnchor(parsedDate, i) : addWeeks(parsedDate, i);
    out.push({
      seqNo: i + 1,
      dueDate,
      amountPaisa,
      editedAmount: false,
      editedDate: false,
    });
  }
  return { ok: true, schedules: out };
}

function normalizeReceiptMethod(raw: unknown): 'Cash' | 'Bank' | 'Mobile Banking' | 'Cheque' | null {
  const s = String(raw ?? '').trim();
  if (s === 'Cash' || s === 'Bank' || s === 'Mobile Banking' || s === 'Cheque') return s;
  return null;
}

// ---------------------------------------------------------------------------
// 1. Create Installment Agreement (S21, S31)
// ---------------------------------------------------------------------------

export async function createOwnerInstallmentAgreement(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, isStaff = false, payload: rawPayload, nowMs = Date.now() }: InstallmentWriteOptions = {},
) {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return { status: 'invalid', message: 'Valid installment payload is required.' };
  }
  const payload = rawPayload as Record<string, unknown>;
  const operationId = cleanText(payload.operationId ?? '', 64) || crypto.randomUUID();
  const invoiceId = cleanText(payload.invoiceId ?? '', 48);
  const customerId = cleanText(payload.customerId ?? '', 48);
  const markupMode = String(payload.markupMode ?? 'direct').trim();
  const frequency = String(payload.frequency ?? 'Monthly').trim();
  const firstDueDate = cleanText(payload.firstDueDate ?? '', 10);
  const notes = cleanText(payload.notes ?? '', 500);
  const cashTotalPaisa = toPaisa(payload.cashTotal, { allowZero: false });
  const downPaymentPaisa = toPaisa(payload.downPayment ?? 0, { allowZero: true });
  const installmentCount = Number(payload.installmentCount ?? (Array.isArray(payload.schedules) ? payload.schedules.length : 0));

  if (!OP_RE.test(operationId) || !invoiceId || !INV_RE.test(invoiceId) || notes === null) {
    return { status: 'invalid', message: 'Valid operationId and invoiceId are required.' };
  }
  if (!customerId || !CUS_RE.test(customerId)) {
    return {
      status: 'customer-required',
      code: 'customer-required',
      message: 'Installment agreements require a named Customer account (Walk-in is not allowed).',
    };
  }
  if (
    !['direct', 'amount', 'percent'].includes(markupMode) ||
    !['Monthly', 'Weekly'].includes(frequency) ||
    !firstDueDate ||
    !validateIsoDate(firstDueDate) ||
    cashTotalPaisa === null ||
    downPaymentPaisa === null
  ) {
    return { status: 'invalid', message: 'Invalid installment pricing or schedule fields.' };
  }

  const pricing = computeInstallmentPricingPaisa(
    cashTotalPaisa,
    markupMode as 'direct' | 'amount' | 'percent',
    payload.markupValue ?? (markupMode === 'direct' ? paisaToTk(cashTotalPaisa) : 0),
  );
  if (!pricing.ok) return { status: 'invalid', message: pricing.message };
  if (downPaymentPaisa > pricing.agreementTotalPaisa) {
    return { status: 'invalid', message: 'Down payment cannot exceed agreement total.' };
  }
  const remainingPaisa = pricing.agreementTotalPaisa - downPaymentPaisa;
  if (remainingPaisa <= 0) {
    return { status: 'invalid', message: 'Installment remaining balance after down payment must be positive.' };
  }

  const schedRes = buildInstallmentScheduleSpecs({
    remainingPaisa,
    frequency: frequency as 'Monthly' | 'Weekly',
    count: installmentCount,
    firstDueDate,
    customSchedules: payload.schedules,
  });
  if (!schedRes.ok) return { status: 'invalid', message: schedRes.message };

  const auth = await resolveOwnerOrStaffAuthContext(scope, token, isStaff === true || Boolean(scope?.isStaff));
  if (!auth) return { status: 'denied' };
  const [preGate] = await auth.db.batch<D1QueryResultLike<Row>>([
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (preGate?.results?.[0]?.allowed !== 1) return { status: 'denied' };

  if (!(await hasTable(auth.db, 'owner_installment_agreements'))) {
    return { status: 'conflict', message: 'Migration 0041 installments tables are not installed.' };
  }

  // Idempotent replay check
  const existingOp = await auth.db
    .prepare(`
      SELECT agreement_id, invoice_id, customer_id, cash_total_paisa, markup_paisa,
             agreement_total_paisa, down_payment_paisa, version
      FROM owner_installment_agreements WHERE operation_id = ? LIMIT 1
    `)
    .bind(operationId)
    .first<Row>();
  if (existingOp?.agreement_id) {
    return {
      status: 'replayed',
      agreementId: String(existingOp.agreement_id),
      invoiceId: String(existingOp.invoice_id),
      customerId: String(existingOp.customer_id),
      cashTotal: paisaToTk(existingOp.cash_total_paisa),
      markupAmount: paisaToTk(existingOp.markup_paisa),
      markupPaisa: Number(existingOp.markup_paisa || 0),
      agreementTotal: paisaToTk(existingOp.agreement_total_paisa),
      agreementTotalPaisa: Number(existingOp.agreement_total_paisa || 0),
      downPayment: paisaToTk(existingOp.down_payment_paisa),
      remainingBalance: paisaToTk(Number(existingOp.agreement_total_paisa || 0) - Number(existingOp.down_payment_paisa || 0)),
      version: Number(existingOp.version || 1),
    };
  }

  // Rule S31: Hard-block new installment creation when 'Enable Installments' is OFF
  if (!(await isInstallmentsSettingEnabled(auth.db))) {
    return {
      status: 'disabled',
      code: 'INSTALLMENTS_DISABLED',
      message: 'Enable Installments is turned OFF in Settings -> Sales.',
    };
  }

  const sale = await auth.db
    .prepare("SELECT sequence, invoice_id, customer_id, customer_name, sale_date, status FROM owner_v2_sales WHERE invoice_id = ? LIMIT 1")
    .bind(invoiceId)
    .first<Row>();
  if (!sale || sale.status !== 'Posted') {
    return { status: 'not-found', message: 'Posted V2 sale invoice not found.' };
  }
  // F-04: Enforce sale.customer_id === customerId (no cross-customer or walk-in invoice hijacking)
  if (String(sale.customer_id || '') !== customerId) {
    return {
      status: 'conflict',
      code: 'CUSTOMER_MISMATCH',
      message: 'Installment customerId must match the named customer on the linked V2 sale invoice.',
    };
  }
  const cusRow = await auth.db
    .prepare(`
      SELECT c.customer_id, p.display_name
      FROM owner_customer_master c
      JOIN parties p ON p.party_id = c.party_id
      WHERE c.customer_id = ? AND c.status = 'Active' LIMIT 1
    `)
    .bind(customerId)
    .first<Row>();
  if (!cusRow?.customer_id) {
    return { status: 'customer-required', message: 'Active named Customer account not found.' };
  }

  const agreementId = nextOwnerRecordId('EMI-', nowMs);
  const actorId = formatActorId(ownerSubject, isStaff);
  const customerName = String(cusRow.display_name || sale.customer_name || '');
  const agrGuard = 'EXISTS(SELECT 1 FROM owner_installment_agreements WHERE agreement_id = ?)';
  const hasCustomerLedger = await hasTable(auth.db, 'owner_customer_ledger');
  const hasAudit = await hasTable(auth.db, 'owner_audit_events');

  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
        INSERT INTO owner_installment_agreements(
          agreement_id, operation_id, invoice_id, customer_id, customer_name,
          cash_total_paisa, markup_mode, markup_value_text, markup_paisa,
          agreement_total_paisa, down_payment_paisa, settlement_discount_paisa,
          return_adjustment_paisa, frequency, first_due_date, status, version,
          last_operation_id, notes_text, actor_id, created_at_ms, updated_at_ms
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, 'Active', 1, ?, ?, ?, ?, ?
        WHERE ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_v2_sales WHERE invoice_id = ? AND status = 'Posted' AND customer_id = ?)
          AND EXISTS(SELECT 1 FROM owner_customer_master WHERE customer_id = ? AND status = 'Active')
          AND NOT EXISTS(SELECT 1 FROM owner_installment_agreements WHERE invoice_id = ?)
        RETURNING agreement_id
      `)
      .bind(
        agreementId,
        operationId,
        invoiceId,
        customerId,
        customerName,
        cashTotalPaisa,
        markupMode,
        String(payload.markupValue ?? '0').slice(0, 40),
        pricing.markupPaisa,
        pricing.agreementTotalPaisa,
        downPaymentPaisa,
        frequency,
        firstDueDate,
        operationId,
        notes,
        actorId,
        nowMs,
        nowMs,
        ...auth.bindings,
        invoiceId,
        customerId,
        customerId,
        invoiceId,
      ),
  ];

  for (const s of schedRes.schedules) {
    const schedId = nextOwnerRecordId('EMS-', nowMs + s.seqNo);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_installment_schedules(
            schedule_id, agreement_id, seq_no, due_date, amount_paisa, paid_paisa,
            edited_amount, edited_date, status, updated_at_ms
          )
          SELECT ?, ?, ?, ?, ?, 0, ?, ?, 'Unpaid', ?
          WHERE ${auth.sql} AND ${agrGuard}
        `)
        .bind(
          schedId,
          agreementId,
          s.seqNo,
          s.dueDate,
          s.amountPaisa,
          s.editedAmount ? 1 : 0,
          s.editedDate ? 1 : 0,
          nowMs,
          ...auth.bindings,
          agreementId,
        ),
    );
  }

  // If markup > 0, record the installment markup receivable in owner_customer_ledger
  // and increase invoice due_paisa so Customer Receivable equals agreementTotal - downPayment
  if (pricing.markupPaisa > 0) {
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_v2_sales
          SET due_paisa = due_paisa + ?, updated_at_ms = ?
          WHERE invoice_id = ? AND status = 'Posted' AND ${auth.sql} AND ${agrGuard}
        `)
        .bind(pricing.markupPaisa, nowMs, invoiceId, ...auth.bindings, agreementId),
    );
    if (hasCustomerLedger) {
      const markupLedId = nextOwnerRecordId('CLD-IM-', nowMs);
      stmts.push(
        auth.db
          .prepare(`
            INSERT INTO owner_customer_ledger(
              entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
              discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
              status, actor_id, created_at_ms
            )
            SELECT ?, ?, ?, 'Sale', ?, 0, 0, '', '', ?, ?, 'Active', ?, ?
            WHERE ${auth.sql} AND ${agrGuard}
          `)
          .bind(
            markupLedId,
            customerId,
            String(sale.sale_date || dhakaTodayIso(nowMs)),
            pricing.markupPaisa,
            invoiceId,
            `Installment markup (${agreementId})`,
            actorId,
            nowMs,
            ...auth.bindings,
            agreementId,
          ),
      );
    }
  }

  if (hasAudit) {
    const audId = nextOwnerRecordId('AUD-EM-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_audit_events(
            event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
          )
          SELECT ?, 'installments', 'CREATE_AGREEMENT', ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${agrGuard}
        `)
        .bind(
          audId,
          agreementId,
          actorId,
          `Installment ${agreementId} on ${invoiceId} (${customerName})`,
          JSON.stringify({
            agreementId,
            invoiceId,
            agreementTotalPaisa: pricing.agreementTotalPaisa,
            markupPaisa: pricing.markupPaisa,
            downPaymentPaisa,
          }),
          nowMs,
          ...auth.bindings,
          agreementId,
        ),
    );
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  let results: readonly D1QueryResultLike<Row>[];
  try {
    results = await auth.db.batch<D1QueryResultLike<Row>>(stmts);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (/UNIQUE constraint failed.*operation_id/i.test(msg)) {
      const winner = await auth.db
        .prepare('SELECT agreement_id, invoice_id, customer_id, cash_total_paisa, markup_paisa, agreement_total_paisa, down_payment_paisa, version FROM owner_installment_agreements WHERE operation_id = ? LIMIT 1')
        .bind(operationId)
        .first<Row>();
      if (winner?.agreement_id) {
        return {
          status: 'replayed',
          agreementId: String(winner.agreement_id),
          invoiceId: String(winner.invoice_id),
          customerId: String(winner.customer_id),
          cashTotal: paisaToTk(winner.cash_total_paisa),
          markupAmount: paisaToTk(winner.markup_paisa),
          markupPaisa: Number(winner.markup_paisa || 0),
          agreementTotal: paisaToTk(winner.agreement_total_paisa),
          agreementTotalPaisa: Number(winner.agreement_total_paisa || 0),
          downPayment: paisaToTk(winner.down_payment_paisa),
          remainingBalance: paisaToTk(Number(winner.agreement_total_paisa || 0) - Number(winner.down_payment_paisa || 0)),
          version: Number(winner.version || 1),
        };
      }
    }
    if (/UNIQUE constraint failed.*invoice_id/i.test(msg)) {
      return { status: 'conflict', message: 'An installment agreement already exists for this invoice.' };
    }
    throw err;
  }
  if (results[results.length - 1]?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) {
    return { status: 'conflict', message: 'Installment agreement already exists or invoice/customer invalid.' };
  }

  return {
    status: 'created',
    agreementId,
    invoiceId,
    customerId,
    cashTotal: paisaToTk(cashTotalPaisa),
    markupAmount: paisaToTk(pricing.markupPaisa),
    markupPaisa: pricing.markupPaisa,
    agreementTotal: paisaToTk(pricing.agreementTotalPaisa),
    agreementTotalPaisa: pricing.agreementTotalPaisa,
    downPayment: paisaToTk(downPaymentPaisa),
    remainingBalance: paisaToTk(remainingPaisa),
    scheduleCount: schedRes.schedules.length,
    version: 1,
  };
}

// ---------------------------------------------------------------------------
// 2. Read Installment Agreements & Detail (Always Available Even When Toggle OFF — S31)
// ---------------------------------------------------------------------------

export async function readOwnerInstallmentAgreements(
  db: D1DatabaseLike | null | undefined,
  {
    customerId = '',
    status = '',
    limit = 200,
  }: { readonly customerId?: unknown; readonly status?: unknown; readonly limit?: number } = {},
) {
  if (!db || typeof db.prepare !== 'function') return [];
  if (!(await hasTable(db, 'owner_installment_agreements'))) return [];
  const cap = Math.max(1, Math.min(500, Number(limit) || 200));
  const cleanCus = typeof customerId === 'string' && CUS_RE.test(customerId.trim()) ? customerId.trim() : '';
  const cleanSt = typeof status === 'string' && ['Active', 'Settled', 'Voided'].includes(status.trim()) ? status.trim() : '';
  const conds: string[] = [];
  const binds: unknown[] = [];
  if (cleanCus) {
    conds.push('customer_id = ?');
    binds.push(cleanCus);
  }
  if (cleanSt) {
    conds.push('status = ?');
    binds.push(cleanSt);
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';

  const agrRes = await db
    .prepare(`
      SELECT agreement_id, invoice_id, customer_id, customer_name,
             cash_total_paisa, markup_mode, markup_value_text, markup_paisa,
             agreement_total_paisa, down_payment_paisa, settlement_discount_paisa,
             return_adjustment_paisa, frequency, first_due_date, status, version,
             notes_text, actor_id, created_at_ms, updated_at_ms
      FROM owner_installment_agreements
      ${where}
      ORDER BY created_at_ms DESC
      LIMIT ?
    `)
    .bind(...binds, cap)
    .all<Row>();
  const rows = agrRes?.results || [];
  if (rows.length === 0) return [];

  const [schedRes, rcptRes, evtRes] = await Promise.all([
    db
      .prepare('SELECT schedule_id, agreement_id, seq_no, due_date, amount_paisa, paid_paisa, edited_amount, edited_date, status FROM owner_installment_schedules ORDER BY agreement_id, seq_no ASC LIMIT 5000')
      .all<Row>(),
    db
      .prepare('SELECT receipt_id, agreement_id, paid_date, method, bank_account_id, cheque_id, amount_paisa, allocations_json, status, reversal_reason, notes_text, created_at_ms FROM owner_installment_receipts ORDER BY created_at_ms DESC LIMIT 5000')
      .all<Row>(),
    db
      .prepare('SELECT event_id, agreement_id, event_type, payload_json, reason, actor_id, created_at_ms FROM owner_installment_events ORDER BY created_at_ms DESC LIMIT 5000')
      .all<Row>(),
  ]);

  const schedByAgr = new Map<string, Record<string, unknown>[]>();
  for (const s of schedRes?.results || []) {
    const k = String(s.agreement_id || '');
    const arr = schedByAgr.get(k) || [];
    arr.push({
      scheduleId: String(s.schedule_id),
      seqNo: Number(s.seq_no),
      dueDate: String(s.due_date),
      amount: paisaToTk(s.amount_paisa),
      amountPaisa: Number(s.amount_paisa || 0),
      paid: paisaToTk(s.paid_paisa),
      paidPaisa: Number(s.paid_paisa || 0),
      remaining: paisaToTk(Math.max(0, Number(s.amount_paisa || 0) - Number(s.paid_paisa || 0))),
      editedAmount: Number(s.edited_amount || 0) === 1,
      editedDate: Number(s.edited_date || 0) === 1,
      status: String(s.status),
    });
    schedByAgr.set(k, arr);
  }

  const rcptByAgr = new Map<string, Record<string, unknown>[]>();
  for (const r of rcptRes?.results || []) {
    const k = String(r.agreement_id || '');
    const arr = rcptByAgr.get(k) || [];
    let allocations: unknown[] = [];
    try { allocations = JSON.parse(String(r.allocations_json || '[]')); } catch { allocations = []; }
    arr.push({
      receiptId: String(r.receipt_id),
      paidDate: String(r.paid_date),
      method: String(r.method),
      bankAccountId: String(r.bank_account_id || ''),
      chequeId: String(r.cheque_id || ''),
      amount: paisaToTk(r.amount_paisa),
      amountPaisa: Number(r.amount_paisa || 0),
      allocations,
      status: String(r.status),
      reversalReason: String(r.reversal_reason || ''),
      notes: String(r.notes_text || ''),
      createdAtMs: Number(r.created_at_ms || 0),
    });
    rcptByAgr.set(k, arr);
  }

  const evtByAgr = new Map<string, Record<string, unknown>[]>();
  for (const e of evtRes?.results || []) {
    const k = String(e.agreement_id || '');
    const arr = evtByAgr.get(k) || [];
    let payloadObj: unknown = {};
    try { payloadObj = JSON.parse(String(e.payload_json || '{}')); } catch { payloadObj = {}; }
    arr.push({
      eventId: String(e.event_id),
      eventType: String(e.event_type),
      payload: payloadObj,
      reason: String(e.reason || ''),
      actorId: String(e.actor_id || ''),
      createdAtMs: Number(e.created_at_ms || 0),
    });
    evtByAgr.set(k, arr);
  }

  return rows.map((r) => {
    const id = String(r.agreement_id);
    const schedules = schedByAgr.get(id) || [];
    const totalPaidOnSchedulesPaisa = schedules.reduce((s, it) => s + Number(it.paidPaisa || 0), 0);
    const totalScheduledPaisa = schedules.reduce((s, it) => s + Number(it.amountPaisa || 0), 0);
    const remainingPaisa = Math.max(0, totalScheduledPaisa - totalPaidOnSchedulesPaisa);
    return {
      agreementId: id,
      invoiceId: String(r.invoice_id),
      customerId: String(r.customer_id),
      customerName: String(r.customer_name || ''),
      cashTotal: paisaToTk(r.cash_total_paisa),
      markupMode: String(r.markup_mode),
      markupValue: String(r.markup_value_text || '0'),
      markupAmount: paisaToTk(r.markup_paisa),
      agreementTotal: paisaToTk(r.agreement_total_paisa),
      downPayment: paisaToTk(r.down_payment_paisa),
      settlementDiscount: paisaToTk(r.settlement_discount_paisa),
      returnAdjustment: paisaToTk(r.return_adjustment_paisa),
      paidTotal: paisaToTk(Number(r.down_payment_paisa || 0) + totalPaidOnSchedulesPaisa),
      remainingBalance: paisaToTk(remainingPaisa),
      frequency: String(r.frequency),
      firstDueDate: String(r.first_due_date),
      status: String(r.status),
      version: Number(r.version || 1),
      notes: String(r.notes_text || ''),
      schedules,
      receipts: rcptByAgr.get(id) || [],
      events: evtByAgr.get(id) || [],
    };
  });
}

export async function readOwnerInstallmentAgreementDetail(
  db: D1DatabaseLike | null | undefined,
  agreementId: unknown,
) {
  if (typeof agreementId !== 'string' || !AGR_RE.test(agreementId)) {
    throw new TypeError('Invalid agreementId');
  }
  if (!db || typeof db.prepare !== 'function') return null;
  if (!(await hasTable(db, 'owner_installment_agreements'))) return null;
  const r = await db
    .prepare(`
      SELECT agreement_id, invoice_id, customer_id, customer_name,
             cash_total_paisa, markup_mode, markup_value_text, markup_paisa,
             agreement_total_paisa, down_payment_paisa, settlement_discount_paisa,
             return_adjustment_paisa, frequency, first_due_date, status, version,
             notes_text, actor_id, created_at_ms, updated_at_ms
      FROM owner_installment_agreements
      WHERE agreement_id = ? LIMIT 1
    `)
    .bind(agreementId)
    .first<Row>();
  if (!r) return null;

  const [schedRes, rcptRes, evtRes] = await Promise.all([
    db
      .prepare('SELECT schedule_id, agreement_id, seq_no, due_date, amount_paisa, paid_paisa, edited_amount, edited_date, status FROM owner_installment_schedules WHERE agreement_id = ? ORDER BY seq_no ASC LIMIT 500')
      .bind(agreementId)
      .all<Row>(),
    db
      .prepare('SELECT receipt_id, agreement_id, paid_date, method, bank_account_id, cheque_id, amount_paisa, allocations_json, status, reversal_reason, notes_text, created_at_ms FROM owner_installment_receipts WHERE agreement_id = ? ORDER BY created_at_ms DESC LIMIT 500')
      .bind(agreementId)
      .all<Row>(),
    db
      .prepare('SELECT event_id, agreement_id, event_type, payload_json, reason, actor_id, created_at_ms FROM owner_installment_events WHERE agreement_id = ? ORDER BY created_at_ms DESC LIMIT 500')
      .bind(agreementId)
      .all<Row>(),
  ]);

  const schedules = (schedRes?.results || []).map((s) => ({
    scheduleId: String(s.schedule_id),
    seqNo: Number(s.seq_no),
    dueDate: String(s.due_date),
    amount: paisaToTk(s.amount_paisa),
    amountPaisa: Number(s.amount_paisa || 0),
    paid: paisaToTk(s.paid_paisa),
    paidPaisa: Number(s.paid_paisa || 0),
    remaining: paisaToTk(Math.max(0, Number(s.amount_paisa || 0) - Number(s.paid_paisa || 0))),
    editedAmount: Number(s.edited_amount || 0) === 1,
    editedDate: Number(s.edited_date || 0) === 1,
    status: String(s.status),
  }));
  const receipts = (rcptRes?.results || []).map((rc) => {
    let allocations: unknown[] = [];
    try { allocations = JSON.parse(String(rc.allocations_json || '[]')); } catch { allocations = []; }
    return {
      receiptId: String(rc.receipt_id),
      paidDate: String(rc.paid_date),
      method: String(rc.method),
      bankAccountId: String(rc.bank_account_id || ''),
      chequeId: String(rc.cheque_id || ''),
      amount: paisaToTk(rc.amount_paisa),
      amountPaisa: Number(rc.amount_paisa || 0),
      allocations,
      status: String(rc.status),
      reversalReason: String(rc.reversal_reason || ''),
      notes: String(rc.notes_text || ''),
      createdAtMs: Number(rc.created_at_ms || 0),
    };
  });
  const events = (evtRes?.results || []).map((e) => {
    let payloadObj: unknown = {};
    try { payloadObj = JSON.parse(String(e.payload_json || '{}')); } catch { payloadObj = {}; }
    return {
      eventId: String(e.event_id),
      eventType: String(e.event_type),
      payload: payloadObj,
      reason: String(e.reason || ''),
      actorId: String(e.actor_id || ''),
      createdAtMs: Number(e.created_at_ms || 0),
    };
  });

  const totalPaidOnSchedulesPaisa = schedules.reduce((s, it) => s + Number(it.paidPaisa || 0), 0);
  const totalScheduledPaisa = schedules.reduce((s, it) => s + Number(it.amountPaisa || 0), 0);
  const remainingPaisa = Math.max(0, totalScheduledPaisa - totalPaidOnSchedulesPaisa);

  return {
    agreementId: String(r.agreement_id),
    invoiceId: String(r.invoice_id),
    customerId: String(r.customer_id),
    customerName: String(r.customer_name || ''),
    cashTotal: paisaToTk(r.cash_total_paisa),
    markupMode: String(r.markup_mode),
    markupValue: String(r.markup_value_text || '0'),
    markupAmount: paisaToTk(r.markup_paisa),
    agreementTotal: paisaToTk(r.agreement_total_paisa),
    downPayment: paisaToTk(r.down_payment_paisa),
    settlementDiscount: paisaToTk(r.settlement_discount_paisa),
    returnAdjustment: paisaToTk(r.return_adjustment_paisa),
    paidTotal: paisaToTk(Number(r.down_payment_paisa || 0) + totalPaidOnSchedulesPaisa),
    remainingBalance: paisaToTk(remainingPaisa),
    frequency: String(r.frequency),
    firstDueDate: String(r.first_due_date),
    status: String(r.status),
    version: Number(r.version || 1),
    notes: String(r.notes_text || ''),
    schedules,
    receipts,
    events,
  };
}

// ---------------------------------------------------------------------------
// 3. Record Installment Receipt — Oldest-First Allocation + Cash/Bank/Cheque (S02, S21, S31)
// ---------------------------------------------------------------------------

export async function recordOwnerInstallmentReceipt(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, isStaff = false, payload: rawPayload, nowMs = Date.now() }: InstallmentWriteOptions = {},
) {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return { status: 'invalid', message: 'Valid receipt payload is required.' };
  }
  const payload = rawPayload as Record<string, unknown>;
  const operationId = cleanText(payload.operationId ?? '', 64) || crypto.randomUUID();
  const agreementId = cleanText(payload.agreementId ?? '', 48);
  const paidDate =
    typeof payload.paidDate === 'string' && DATE_RE.test(payload.paidDate)
      ? payload.paidDate
      : dhakaTodayIso(nowMs);
  const method = normalizeReceiptMethod(payload.method ?? 'Cash');
  const amountPaisa = toPaisa(payload.amount, { allowZero: false });
  const bankAccountId = cleanText(payload.bankAccountId ?? payload.depositAccountId ?? '', 48);
  const chequeNumber = cleanText(payload.chequeNumber ?? '', 64);
  const bankName = cleanText(payload.bankName ?? payload.bank ?? '', 120);
  const chequeDate =
    typeof payload.chequeDate === 'string' && DATE_RE.test(payload.chequeDate)
      ? payload.chequeDate
      : paidDate;
  const notes = cleanText(payload.notes ?? payload.note ?? '', 400);

  if (
    !OP_RE.test(operationId) ||
    !agreementId ||
    !AGR_RE.test(agreementId) ||
    !method ||
    amountPaisa === null ||
    bankAccountId === null ||
    chequeNumber === null ||
    bankName === null ||
    notes === null
  ) {
    return { status: 'invalid', message: 'Valid agreementId, method, and positive amount are required.' };
  }
  if ((method === 'Bank' || method === 'Mobile Banking') && !BANK_RE.test(bankAccountId)) {
    return { status: 'invalid', message: 'Valid active bankAccountId is required for Bank/MFS receipt.' };
  }
  if (method === 'Cheque' && !chequeNumber) {
    return { status: 'invalid', message: 'chequeNumber is required for Cheque installment receipt.' };
  }

  const auth = await resolveOwnerOrStaffAuthContext(scope, token, isStaff === true || Boolean(scope?.isStaff));
  if (!auth) return { status: 'denied' };
  const [preGate] = await auth.db.batch<D1QueryResultLike<Row>>([
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (preGate?.results?.[0]?.allowed !== 1) return { status: 'denied' };

  if (!(await hasTable(auth.db, 'owner_installment_agreements'))) {
    return { status: 'conflict', message: 'Installments tables are not installed.' };
  }

  // Idempotent replay check
  const prev = await auth.db
    .prepare('SELECT receipt_id, agreement_id, amount_paisa, cheque_id, allocations_json FROM owner_installment_receipts WHERE operation_id = ? LIMIT 1')
    .bind(operationId)
    .first<Row>();
  if (prev?.receipt_id) {
    return {
      status: 'replayed',
      receiptId: String(prev.receipt_id),
      agreementId: String(prev.agreement_id),
      amount: paisaToTk(prev.amount_paisa),
      chequeId: String(prev.cheque_id || '') || undefined,
    };
  }

  const agr = await auth.db
    .prepare('SELECT agreement_id, invoice_id, customer_id, customer_name, status, version FROM owner_installment_agreements WHERE agreement_id = ? LIMIT 1')
    .bind(agreementId)
    .first<Row>();
  if (!agr) return { status: 'not-found', message: 'Installment agreement not found.' };
  if (agr.status !== 'Active') {
    return { status: 'conflict', message: `Installment agreement is ${String(agr.status)}.` };
  }

  const currentVersion = Number(agr.version || 1);
  if (payload.expectedVersion !== undefined && payload.expectedVersion !== null && payload.expectedVersion !== '') {
    const expVer = Number(payload.expectedVersion);
    if (!Number.isSafeInteger(expVer) || expVer < 1) {
      return { status: 'invalid', message: 'Invalid expectedVersion.' };
    }
    if (expVer !== currentVersion) {
      return { status: 'conflict', message: 'Installment agreement was updated elsewhere.' };
    }
  }

  const isCash = method === 'Cash';
  const isBank = method === 'Bank' || method === 'Mobile Banking';
  const isCheque = method === 'Cheque';
  const requireCashSession = isCash ? await isCashSessionRequired(auth.db) : false;
  if (isCash && requireCashSession) {
    const openSess = await auth.db
      .prepare("SELECT sequence FROM owner_mvp_cash_sessions WHERE status = 'Open' ORDER BY sequence DESC LIMIT 1")
      .first<{ readonly sequence?: number }>();
    if (!openSess?.sequence) {
      return { status: 'session-required', message: 'Open a Cash Session before recording a Cash installment receipt.' };
    }
  }

  // Oldest-first allocation across unpaid schedule rows
  const schedRes = await auth.db
    .prepare("SELECT schedule_id, seq_no, amount_paisa, paid_paisa, status FROM owner_installment_schedules WHERE agreement_id = ? AND status IN ('Unpaid','Partial') ORDER BY seq_no ASC")
    .bind(agreementId)
    .all<Row>();
  const unpaidRows = schedRes?.results || [];
  const totalUnpaidPaisa = unpaidRows.reduce(
    (s, r) => s + Math.max(0, Number(r.amount_paisa || 0) - Number(r.paid_paisa || 0)),
    0,
  );
  if (amountPaisa > totalUnpaidPaisa) {
    return {
      status: 'conflict',
      message: `Receipt amount (${paisaToTk(amountPaisa)}) exceeds remaining installment balance (${paisaToTk(totalUnpaidPaisa)}).`,
    };
  }

  let rem = amountPaisa;
  const allocations: InstallmentAllocationItem[] = [];
  const schedUpdates: { scheduleId: string; addPaisa: number; nextStatus: 'Partial' | 'Paid' }[] = [];
  for (const r of unpaidRows) {
    if (rem <= 0) break;
    const dueOnRow = Math.max(0, Number(r.amount_paisa || 0) - Number(r.paid_paisa || 0));
    if (dueOnRow <= 0) continue;
    const apply = Math.min(rem, dueOnRow);
    rem -= apply;
    const nextPaid = Number(r.paid_paisa || 0) + apply;
    const nextStatus = nextPaid >= Number(r.amount_paisa || 0) ? 'Paid' : 'Partial';
    allocations.push({
      scheduleId: String(r.schedule_id),
      seqNo: Number(r.seq_no),
      appliedPaisa: apply,
    });
    schedUpdates.push({ scheduleId: String(r.schedule_id), addPaisa: apply, nextStatus });
  }

  const fullyPaidAfter = amountPaisa >= totalUnpaidPaisa;
  const nextAgreementStatus = fullyPaidAfter ? 'Settled' : 'Active';
  const nextVersion = currentVersion + 1;
  const receiptId = nextOwnerRecordId('EMR-', nowMs);
  const chequeId = isCheque ? nextOwnerRecordId('CHQ-', nowMs) : '';
  const actorId = formatActorId(ownerSubject, isStaff);
  const hasCashBook = isCash ? await hasTable(auth.db, 'owner_cash_book') : false;
  const hasBankBook = isBank ? await hasTable(auth.db, 'owner_bank_book') : false;
  const hasCheques = isCheque ? await hasTable(auth.db, 'owner_cheques') : false;
  const hasCustomerLedger = await hasTable(auth.db, 'owner_customer_ledger');

  const extraConds: string[] = [];
  const extraBinds: unknown[] = [];
  if (isCash && requireCashSession) {
    extraConds.push("EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status = 'Open')");
  }
  if (isBank) {
    extraConds.push("EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id = ? AND status = 'Active')");
    extraBinds.push(bankAccountId);
  }
  const extraWhere = extraConds.length ? `AND ${extraConds.join(' AND ')}` : '';
  const casGuard = 'EXISTS(SELECT 1 FROM owner_installment_agreements WHERE agreement_id = ? AND version = ? AND last_operation_id = ?)';
  const casBinds = [agreementId, nextVersion, operationId];

  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
        UPDATE owner_installment_agreements
        SET version = version + 1, status = ?, last_operation_id = ?, updated_at_ms = ?
        WHERE agreement_id = ? AND status = 'Active' AND version = ? ${extraWhere} AND ${auth.sql}
        RETURNING agreement_id, version
      `)
      .bind(nextAgreementStatus, operationId, nowMs, agreementId, currentVersion, ...extraBinds, ...auth.bindings),
    auth.db
      .prepare(`
        INSERT INTO owner_installment_receipts(
          receipt_id, agreement_id, operation_id, paid_date, method, bank_account_id,
          cheque_id, amount_paisa, allocations_json, status, reversal_reason, notes_text,
          actor_id, created_at_ms, updated_at_ms
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', '', ?, ?, ?, ?
        WHERE ${auth.sql} AND ${casGuard}
        RETURNING receipt_id
      `)
      .bind(
        receiptId,
        agreementId,
        operationId,
        paidDate,
        method,
        bankAccountId,
        chequeId,
        amountPaisa,
        JSON.stringify(allocations),
        notes,
        actorId,
        nowMs,
        nowMs,
        ...auth.bindings,
        ...casBinds,
      ),
  ];

  for (const su of schedUpdates) {
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_installment_schedules
          SET paid_paisa = paid_paisa + ?, status = ?, updated_at_ms = ?
          WHERE schedule_id = ? AND agreement_id = ? AND ${auth.sql} AND ${casGuard}
        `)
        .bind(su.addPaisa, su.nextStatus, nowMs, su.scheduleId, agreementId, ...auth.bindings, ...casBinds),
    );
  }

  // Update linked V2 Sale due/paid & Customer Receivable
  stmts.push(
    auth.db
      .prepare(`
        UPDATE owner_v2_sales
        SET paid_paisa = paid_paisa + ?, due_paisa = MAX(0, due_paisa - ?), updated_at_ms = ?
        WHERE invoice_id = ? AND status = 'Posted' AND ${auth.sql} AND ${casGuard}
      `)
      .bind(amountPaisa, amountPaisa, nowMs, String(agr.invoice_id), ...auth.bindings, ...casBinds),
  );

  if (hasCustomerLedger) {
    const ledId = nextOwnerRecordId('CLD-IR-', nowMs);
    const ledMethod = isCash ? 'Cash' : 'Bank';
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_customer_ledger(
            entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
            discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
            status, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Payment', 0, ?, 0, ?, ?, ?, ?, 'Active', ?, ?
          WHERE ${auth.sql} AND ${casGuard}
        `)
        .bind(
          ledId,
          String(agr.customer_id),
          paidDate,
          amountPaisa,
          ledMethod,
          bankAccountId,
          String(agr.invoice_id),
          `[${receiptId}] Installment receipt on ${agreementId}${notes ? ` — ${notes}` : ''}`,
          actorId,
          nowMs,
          ...auth.bindings,
          ...casBinds,
        ),
    );
  }

  if (isCash && hasCashBook) {
    const cashId = nextOwnerRecordId('CSH-IR-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, s.sequence, ?, 'Customer Payment', ?, 0, ?, ?, ?, ?, ?
          FROM owner_mvp_cash_sessions s
          WHERE s.status = 'Open' AND ${auth.sql} AND ${casGuard}
          ORDER BY s.sequence DESC LIMIT 1
        `)
        .bind(
          cashId,
          `emi-rcpt:${operationId}`.slice(0, 64),
          paidDate,
          receiptId,
          amountPaisa,
          `Installment receipt ${receiptId} (${agreementId})`,
          notes,
          actorId,
          nowMs,
          ...auth.bindings,
          ...casBinds,
        ),
    );
  } else if (isBank && hasBankBook) {
    const bankEntryId = nextOwnerRecordId('BKE-IR-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Installment Receipt', 0, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${casGuard}
        `)
        .bind(
          bankEntryId,
          bankAccountId,
          paidDate,
          amountPaisa,
          receiptId,
          `Installment receipt ${receiptId} (${agreementId})`,
          notes,
          actorId,
          nowMs,
          ...auth.bindings,
          ...casBinds,
        ),
      auth.db
        .prepare(`
          UPDATE owner_bank_accounts
          SET current_balance_paisa = current_balance_paisa + ?
          WHERE account_id = ? AND status = 'Active' AND ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id = ?)
        `)
        .bind(amountPaisa, bankAccountId, ...auth.bindings, bankEntryId),
    );
  } else if (isCheque && hasCheques) {
    // Rule S02: PENDING Cheque (status 'Received') — ZERO Bank Book or Bank Account impact until Cleared!
    let depositAccName = '';
    if (bankAccountId && (await hasTable(auth.db, 'owner_bank_accounts'))) {
      const bRow = await auth.db
        .prepare('SELECT account_name FROM owner_bank_accounts WHERE account_id = ? LIMIT 1')
        .bind(bankAccountId)
        .first<{ readonly account_name?: string }>();
      depositAccName = String(bRow?.account_name || '');
    }
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_cheques(
            cheque_id, operation_id, direction, cheque_number, bank_name, branch_name,
            account_holder, amount_paisa, party_id, party_name, issue_date, cheque_date,
            deposit_account_id, deposit_account_name, reference_text, notes_text,
            status, bank_entry_id, status_reason, actor_id, created_at_ms, updated_at_ms
          )
          SELECT ?, ?, 'Received', ?, ?, '', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Received', '', '', ?, ?, ?
          WHERE ${auth.sql} AND ${casGuard}
        `)
        .bind(
          chequeId,
          `emi-chq:${operationId}`.slice(0, 64),
          chequeNumber,
          bankName || 'Customer Bank',
          amountPaisa,
          String(agr.customer_id),
          String(agr.customer_name || 'Customer'),
          paidDate,
          chequeDate,
          bankAccountId,
          depositAccName,
          `EMI:${receiptId}`,
          `Installment receipt ${receiptId} on ${agreementId}`,
          actorId,
          nowMs,
          nowMs,
          ...auth.bindings,
          ...casBinds,
        ),
    );
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  let results: readonly D1QueryResultLike<Row>[];
  try {
    results = await auth.db.batch<D1QueryResultLike<Row>>(stmts);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (/UNIQUE constraint failed.*operation_id/i.test(msg)) {
      const winner = await auth.db
        .prepare('SELECT receipt_id, agreement_id, amount_paisa, cheque_id FROM owner_installment_receipts WHERE operation_id = ? LIMIT 1')
        .bind(operationId)
        .first<Row>();
      if (winner?.receipt_id) {
        return {
          status: 'replayed',
          receiptId: String(winner.receipt_id),
          agreementId: String(winner.agreement_id),
          amount: paisaToTk(winner.amount_paisa),
          chequeId: String(winner.cheque_id || '') || undefined,
        };
      }
    }
    throw err;
  }
  if (results[results.length - 1]?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) {
    return { status: 'conflict', message: 'Agreement changed concurrently, bank account inactive, or cash session closed.' };
  }

  return {
    status: 'created',
    receiptId,
    agreementId,
    amount: paisaToTk(amountPaisa),
    allocations,
    chequeId: chequeId || undefined,
    agreementStatus: nextAgreementStatus,
    version: nextVersion,
  };
}

// ---------------------------------------------------------------------------
// 4. Reverse Installment Receipt (S21, S04)
// ---------------------------------------------------------------------------

export async function reverseOwnerInstallmentReceipt(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, isStaff = false, payload: rawPayload, nowMs = Date.now() }: InstallmentWriteOptions = {},
) {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return { status: 'invalid', message: 'Valid reversal payload is required.' };
  }
  const payload = rawPayload as Record<string, unknown>;
  const operationId = cleanText(payload.operationId ?? '', 64) || crypto.randomUUID();
  const agreementId = cleanText(payload.agreementId ?? '', 48);
  const receiptId = cleanText(payload.receiptId ?? '', 48);
  const reason = cleanText(payload.reason ?? '', 300);
  if (!OP_RE.test(operationId) || !agreementId || !AGR_RE.test(agreementId) || !receiptId || !reason) {
    return { status: 'invalid', message: 'Valid operationId, agreementId, receiptId, and reason are required.' };
  }

  const auth = await resolveOwnerOrStaffAuthContext(scope, token, isStaff === true || Boolean(scope?.isStaff));
  if (!auth) return { status: 'denied' };
  const [preGate] = await auth.db.batch<D1QueryResultLike<Row>>([
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (preGate?.results?.[0]?.allowed !== 1) return { status: 'denied' };

  const prevEvt = await auth.db
    .prepare("SELECT event_id, payload_json FROM owner_installment_events WHERE operation_id = ? AND event_type = 'RECEIPT_REVERSAL' LIMIT 1")
    .bind(operationId)
    .first<Row>();
  if (prevEvt?.event_id) {
    return { status: 'replayed', eventId: String(prevEvt.event_id), agreementId, receiptId };
  }

  const rcpt = await auth.db
    .prepare(`
      SELECT r.receipt_id, r.agreement_id, r.method, r.bank_account_id, r.cheque_id,
             r.amount_paisa, r.allocations_json, r.status,
             a.invoice_id, a.customer_id, a.version
      FROM owner_installment_receipts r
      JOIN owner_installment_agreements a ON a.agreement_id = r.agreement_id
      WHERE r.receipt_id = ? AND r.agreement_id = ? LIMIT 1
    `)
    .bind(receiptId, agreementId)
    .first<Row>();
  if (!rcpt) return { status: 'not-found', message: 'Installment receipt not found.' };
  if (rcpt.status !== 'Active') {
    return { status: 'conflict', message: 'Installment receipt is already reversed.' };
  }

  const amountPaisa = Number(rcpt.amount_paisa || 0);
  const currentVersion = Number(rcpt.version || 1);
  if (payload.expectedVersion !== undefined && payload.expectedVersion !== null && payload.expectedVersion !== '') {
    const expVer = Number(payload.expectedVersion);
    if (!Number.isSafeInteger(expVer) || expVer < 1) {
      return { status: 'invalid', message: 'Invalid expectedVersion.' };
    }
    if (expVer !== currentVersion) {
      return { status: 'conflict', message: 'Installment agreement was updated elsewhere.' };
    }
  }

  // F-03: Check if this receipt belongs to an EARLY_SETTLEMENT event so discount & schedules reverse cleanly
  const earlySettleEvt = await auth.db
    .prepare("SELECT payload_json FROM owner_installment_events WHERE agreement_id = ? AND event_type = 'EARLY_SETTLEMENT' AND json_extract(payload_json, '$.receiptId') = ? LIMIT 1")
    .bind(agreementId, receiptId)
    .first<{ readonly payload_json?: string }>()
    .catch(() => null);
  let reversedSettlementDiscountPaisa = 0;
  if (earlySettleEvt?.payload_json) {
    try {
      const p = JSON.parse(earlySettleEvt.payload_json) as Record<string, unknown>;
      reversedSettlementDiscountPaisa = Math.max(0, Number(p.settlementDiscountPaisa || 0));
    } catch {
      reversedSettlementDiscountPaisa = 0;
    }
  }
  const totalDueRestorePaisa = amountPaisa + reversedSettlementDiscountPaisa;

  const isCash = rcpt.method === 'Cash';
  const isBank = rcpt.method === 'Bank' || rcpt.method === 'Mobile Banking';
  const isCheque = rcpt.method === 'Cheque';
  const linkedChequeId = String(rcpt.cheque_id || '');
  const hasChequesTable = isCheque && Boolean(linkedChequeId) && (await hasTable(auth.db, 'owner_cheques'));

  // F-03: Block reversing a Cheque receipt whose linked cheque is already Cleared (must bounce in Cheque Register)
  if (hasChequesTable) {
    const chqRow = await auth.db
      .prepare('SELECT status FROM owner_cheques WHERE cheque_id = ? LIMIT 1')
      .bind(linkedChequeId)
      .first<{ readonly status?: string }>();
    if (chqRow?.status === 'Cleared') {
      return {
        status: 'conflict',
        code: 'CLEARED_CHEQUE_EXISTS',
        message: 'Linked cheque is already Cleared. Mark the cheque as Bounced in Cheque Register to reverse Bank and this receipt.',
      };
    }
  }

  const requireCashSession = isCash ? await isCashSessionRequired(auth.db) : false;
  if (isCash && requireCashSession) {
    const openSess = await auth.db
      .prepare("SELECT sequence FROM owner_mvp_cash_sessions WHERE status = 'Open' ORDER BY sequence DESC LIMIT 1")
      .first<{ readonly sequence?: number }>();
    if (!openSess?.sequence) {
      return { status: 'session-required', message: 'Open a Cash Session before reversing a Cash installment receipt.' };
    }
  }

  let allocations: InstallmentAllocationItem[] = [];
  try {
    const parsed = JSON.parse(String(rcpt.allocations_json || '[]'));
    if (Array.isArray(parsed)) allocations = parsed as InstallmentAllocationItem[];
  } catch {
    allocations = [];
  }

  const nextVersion = currentVersion + 1;
  const eventId = nextOwnerRecordId('EME-', nowMs);
  const actorId = formatActorId(ownerSubject, isStaff);
  const today = dhakaTodayIso(nowMs);
  const hasCashBook = isCash ? await hasTable(auth.db, 'owner_cash_book') : false;
  const hasBankBook = isBank ? await hasTable(auth.db, 'owner_bank_book') : false;
  const hasCustomerLedger = await hasTable(auth.db, 'owner_customer_ledger');
  const origBank =
    isBank && hasBankBook
      ? await auth.db
          .prepare("SELECT entry_id, bank_account_id FROM owner_bank_book WHERE reference_text = ? AND entry_type IN ('Installment Receipt','Installment Settlement') AND is_reversed = 0 LIMIT 1")
          .bind(receiptId)
          .first<Row>()
      : null;

  const extraConds: string[] = [];
  const extraBinds: unknown[] = [];
  if (isCash && requireCashSession) {
    extraConds.push("EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status = 'Open')");
  }
  if (hasChequesTable) {
    extraConds.push("NOT EXISTS(SELECT 1 FROM owner_cheques WHERE cheque_id = ? AND status = 'Cleared')");
    extraBinds.push(linkedChequeId);
  }
  const extraWhere = extraConds.length ? `AND ${extraConds.join(' AND ')}` : '';
  // F-03: Airtight atomic Agreement version CAS first, then guard receipt/schedules/ledger/cash/bank on casGuard
  const casGuard = 'EXISTS(SELECT 1 FROM owner_installment_agreements WHERE agreement_id = ? AND version = ? AND last_operation_id = ?)';
  const casBinds = [agreementId, nextVersion, operationId];

  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
        UPDATE owner_installment_agreements
        SET status = 'Active',
            settlement_discount_paisa = MAX(0, settlement_discount_paisa - ?),
            version = version + 1, last_operation_id = ?, updated_at_ms = ?
        WHERE agreement_id = ? AND version = ?
          AND EXISTS(SELECT 1 FROM owner_installment_receipts WHERE receipt_id = ? AND agreement_id = ? AND status = 'Active')
          ${extraWhere} AND ${auth.sql}
        RETURNING agreement_id, version
      `)
      .bind(
        reversedSettlementDiscountPaisa,
        operationId,
        nowMs,
        agreementId,
        currentVersion,
        receiptId,
        agreementId,
        ...extraBinds,
        ...auth.bindings,
      ),
    auth.db
      .prepare(`
        UPDATE owner_installment_receipts
        SET status = 'Reversed', reversal_reason = ?, updated_at_ms = ?
        WHERE receipt_id = ? AND agreement_id = ? AND status = 'Active' AND ${auth.sql} AND ${casGuard}
        RETURNING receipt_id
      `)
      .bind(reason, nowMs, receiptId, agreementId, ...auth.bindings, ...casBinds),
    auth.db
      .prepare(`
        INSERT INTO owner_installment_events(
          event_id, agreement_id, operation_id, event_type, payload_json, reason, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, 'RECEIPT_REVERSAL', ?, ?, ?, ?
        WHERE ${auth.sql} AND ${casGuard}
      `)
      .bind(
        eventId,
        agreementId,
        operationId,
        JSON.stringify({ receiptId, amountPaisa, reversedSettlementDiscountPaisa, allocations }),
        reason,
        actorId,
        nowMs,
        ...auth.bindings,
        ...casBinds,
      ),
  ];

  for (const a of allocations) {
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_installment_schedules
          SET paid_paisa = MAX(0, paid_paisa - ?),
              status = CASE WHEN MAX(0, paid_paisa - ?) <= 0 THEN 'Unpaid' ELSE 'Partial' END,
              updated_at_ms = ?
          WHERE schedule_id = ? AND agreement_id = ? AND ${auth.sql} AND ${casGuard}
        `)
        .bind(a.appliedPaisa, a.appliedPaisa, nowMs, a.scheduleId, agreementId, ...auth.bindings, ...casBinds),
    );
  }

  stmts.push(
    auth.db
      .prepare(`
        UPDATE owner_v2_sales
        SET paid_paisa = MAX(0, paid_paisa - ?), due_paisa = due_paisa + ?, updated_at_ms = ?
        WHERE invoice_id = ? AND status = 'Posted' AND ${auth.sql} AND ${casGuard}
      `)
      .bind(amountPaisa, totalDueRestorePaisa, nowMs, String(rcpt.invoice_id), ...auth.bindings, ...casBinds),
  );

  if (hasCustomerLedger) {
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_customer_ledger
          SET status = 'Cancelled'
          WHERE customer_id = ? AND invoice_id = ? AND notes_text LIKE ? AND status = 'Active'
            AND ${auth.sql} AND ${casGuard}
        `)
        .bind(String(rcpt.customer_id), String(rcpt.invoice_id), `[${receiptId}]%`, ...auth.bindings, ...casBinds),
    );
  }

  if (hasChequesTable) {
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_cheques
          SET status = 'Cancelled', status_reason = ?, updated_at_ms = ?
          WHERE cheque_id = ? AND status IN ('Received', 'Deposited') AND ${auth.sql} AND ${casGuard}
        `)
        .bind(reason, nowMs, linkedChequeId, ...auth.bindings, ...casBinds),
    );
  }

  if (isCash && amountPaisa > 0 && hasCashBook) {
    const cashId = nextOwnerRecordId('CSH-RR-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, s.sequence, ?, 'Customer Payment Delete', ?, ?, 0, ?, ?, ?, ?
          FROM owner_mvp_cash_sessions s
          WHERE s.status = 'Open' AND ${auth.sql} AND ${casGuard}
          ORDER BY s.sequence DESC LIMIT 1
        `)
        .bind(
          cashId,
          `emi-rev:${operationId}`.slice(0, 64),
          today,
          receiptId,
          amountPaisa,
          `Reverse installment receipt ${receiptId} (${agreementId})`,
          reason,
          actorId,
          nowMs,
          ...auth.bindings,
          ...casBinds,
        ),
    );
  } else if (origBank?.entry_id && amountPaisa > 0) {
    const revBankId = nextOwnerRecordId('BKE-RR-', nowMs);
    stmts.push(
      auth.db
        .prepare(`UPDATE owner_bank_book SET is_reversed = 1 WHERE entry_id = ? AND is_reversed = 0 AND ${auth.sql} AND ${casGuard}`)
        .bind(origBank.entry_id, ...auth.bindings, ...casBinds),
      auth.db
        .prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, reversal_of, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Installment Receipt Reversal', ?, 0, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${casGuard}
        `)
        .bind(
          revBankId,
          origBank.bank_account_id,
          today,
          amountPaisa,
          receiptId,
          `Reverse installment receipt ${receiptId} (${agreementId})`,
          reason,
          origBank.entry_id,
          actorId,
          nowMs,
          ...auth.bindings,
          ...casBinds,
        ),
      auth.db
        .prepare(`
          UPDATE owner_bank_accounts
          SET current_balance_paisa = current_balance_paisa - ?
          WHERE account_id = ? AND ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id = ?)
        `)
        .bind(amountPaisa, origBank.bank_account_id, ...auth.bindings, revBankId),
    );
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  let results: readonly D1QueryResultLike<Row>[];
  try {
    results = await auth.db.batch<D1QueryResultLike<Row>>(stmts);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (/UNIQUE constraint failed.*operation_id/i.test(msg)) {
      const winner = await auth.db
        .prepare("SELECT event_id FROM owner_installment_events WHERE operation_id = ? AND event_type = 'RECEIPT_REVERSAL' LIMIT 1")
        .bind(operationId)
        .first<Row>();
      if (winner?.event_id) {
        return { status: 'replayed', eventId: String(winner.event_id), agreementId, receiptId };
      }
    }
    if (/OWNER_CASH_INSUFFICIENT_DRAWER/.test(msg)) {
      return { status: 'insufficient-drawer', message: 'Insufficient cash in active Cash Session drawer to reverse receipt.' };
    }
    throw err;
  }
  if (results[results.length - 1]?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) {
    return { status: 'conflict', message: 'Agreement changed concurrently, receipt already reversed, cheque cleared, or cash session closed.' };
  }
  return {
    status: 'reversed',
    agreementId,
    receiptId,
    eventId,
    amount: paisaToTk(amountPaisa),
    version: nextVersion,
  };
}

// ---------------------------------------------------------------------------
// 5. Reschedule Remaining Unpaid Installments (S21)
// ---------------------------------------------------------------------------

export async function rescheduleOwnerInstallmentAgreement(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, isStaff = false, payload: rawPayload, nowMs = Date.now() }: InstallmentWriteOptions = {},
) {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return { status: 'invalid', message: 'Valid reschedule payload is required.' };
  }
  const payload = rawPayload as Record<string, unknown>;
  const operationId = cleanText(payload.operationId ?? '', 64) || crypto.randomUUID();
  const agreementId = cleanText(payload.agreementId ?? '', 48);
  const reason = cleanText(payload.reason ?? '', 300);
  if (!OP_RE.test(operationId) || !agreementId || !AGR_RE.test(agreementId) || !reason || !Array.isArray(payload.schedules) || payload.schedules.length === 0) {
    return { status: 'invalid', message: 'Valid operationId, agreementId, reason, and schedules array are required.' };
  }

  const auth = await resolveOwnerOrStaffAuthContext(scope, token, isStaff === true || Boolean(scope?.isStaff));
  if (!auth) return { status: 'denied' };
  const [preGate] = await auth.db.batch<D1QueryResultLike<Row>>([
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (preGate?.results?.[0]?.allowed !== 1) return { status: 'denied' };

  const prevEvt = await auth.db
    .prepare("SELECT event_id FROM owner_installment_events WHERE operation_id = ? AND event_type = 'SCHEDULE_REVISION' LIMIT 1")
    .bind(operationId)
    .first<Row>();
  if (prevEvt?.event_id) {
    return { status: 'replayed', agreementId, eventId: String(prevEvt.event_id) };
  }

  const agr = await auth.db
    .prepare('SELECT agreement_id, status, version, frequency, first_due_date FROM owner_installment_agreements WHERE agreement_id = ? LIMIT 1')
    .bind(agreementId)
    .first<Row>();
  if (!agr) return { status: 'not-found', message: 'Installment agreement not found.' };
  if (agr.status !== 'Active') {
    return { status: 'conflict', message: `Cannot reschedule ${String(agr.status)} agreement.` };
  }

  const currentVersion = Number(agr.version || 1);
  if (payload.expectedVersion !== undefined && payload.expectedVersion !== null && payload.expectedVersion !== '') {
    if (Number(payload.expectedVersion) !== currentVersion) {
      return { status: 'conflict', message: 'Agreement version changed concurrently.' };
    }
  }

  const schedRows = (
    await auth.db
      .prepare('SELECT schedule_id, seq_no, amount_paisa, paid_paisa, status FROM owner_installment_schedules WHERE agreement_id = ? ORDER BY seq_no ASC')
      .bind(agreementId)
      .all<Row>()
  )?.results || [];

  const paidRows = schedRows.filter((r) => Number(r.paid_paisa || 0) > 0);
  const remainingUnpaidPaisa = schedRows.reduce(
    (s, r) => s + Math.max(0, Number(r.amount_paisa || 0) - Number(r.paid_paisa || 0)),
    0,
  );
  if (remainingUnpaidPaisa <= 0) {
    return { status: 'conflict', message: 'No unpaid balance left to reschedule.' };
  }

  const built = buildInstallmentScheduleSpecs({
    remainingPaisa: remainingUnpaidPaisa,
    frequency: String(agr.frequency || 'Monthly') as 'Monthly' | 'Weekly',
    count: payload.schedules.length,
    firstDueDate: String(agr.first_due_date),
    customSchedules: payload.schedules,
  });
  if (!built.ok) return { status: 'invalid', message: built.message };

  const nextVersion = currentVersion + 1;
  const eventId = nextOwnerRecordId('EME-', nowMs);
  const actorId = formatActorId(ownerSubject, isStaff);
  const casGuard = 'EXISTS(SELECT 1 FROM owner_installment_agreements WHERE agreement_id = ? AND version = ? AND last_operation_id = ?)';
  const casBinds = [agreementId, nextVersion, operationId];

  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
        UPDATE owner_installment_agreements
        SET version = version + 1, last_operation_id = ?, updated_at_ms = ?
        WHERE agreement_id = ? AND status = 'Active' AND version = ? AND ${auth.sql}
        RETURNING agreement_id, version
      `)
      .bind(operationId, nowMs, agreementId, currentVersion, ...auth.bindings),
  ];

  // Lock any partially paid rows at their paid amount, delete purely unpaid rows, and insert new rows
  for (const r of paidRows) {
    if (Number(r.paid_paisa || 0) < Number(r.amount_paisa || 0)) {
      stmts.push(
        auth.db
          .prepare(`
            UPDATE owner_installment_schedules
            SET amount_paisa = paid_paisa, status = 'Paid', updated_at_ms = ?
            WHERE schedule_id = ? AND ${auth.sql} AND ${casGuard}
          `)
          .bind(nowMs, String(r.schedule_id), ...auth.bindings, ...casBinds),
      );
    }
  }
  stmts.push(
    auth.db
      .prepare(`
        DELETE FROM owner_installment_schedules
        WHERE agreement_id = ? AND paid_paisa = 0 AND ${auth.sql} AND ${casGuard}
      `)
      .bind(agreementId, ...auth.bindings, ...casBinds),
  );

  const startSeq = paidRows.reduce((m, r) => Math.max(m, Number(r.seq_no || 0)), 0);
  for (let i = 0; i < built.schedules.length; i += 1) {
    const s = built.schedules[i];
    const schedId = nextOwnerRecordId('EMS-', nowMs + i + 1);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_installment_schedules(
            schedule_id, agreement_id, seq_no, due_date, amount_paisa, paid_paisa,
            edited_amount, edited_date, status, updated_at_ms
          )
          SELECT ?, ?, ?, ?, ?, 0, 1, 1, 'Unpaid', ?
          WHERE ${auth.sql} AND ${casGuard}
        `)
        .bind(schedId, agreementId, startSeq + i + 1, s.dueDate, s.amountPaisa, nowMs, ...auth.bindings, ...casBinds),
    );
  }

  stmts.push(
    auth.db
      .prepare(`
        INSERT INTO owner_installment_events(
          event_id, agreement_id, operation_id, event_type, payload_json, reason, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, 'SCHEDULE_REVISION', ?, ?, ?, ?
        WHERE ${auth.sql} AND ${casGuard}
      `)
      .bind(
        eventId,
        agreementId,
        operationId,
        JSON.stringify({ remainingUnpaidPaisa, newSchedules: built.schedules }),
        reason,
        actorId,
        nowMs,
        ...auth.bindings,
        ...casBinds,
      ),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  );

  let results: readonly D1QueryResultLike<Row>[];
  try {
    results = await auth.db.batch<D1QueryResultLike<Row>>(stmts);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (/UNIQUE constraint failed.*operation_id/i.test(msg)) {
      const winner = await auth.db
        .prepare("SELECT event_id FROM owner_installment_events WHERE operation_id = ? AND event_type = 'SCHEDULE_REVISION' LIMIT 1")
        .bind(operationId)
        .first<Row>();
      if (winner?.event_id) {
        return { status: 'replayed', agreementId, eventId: String(winner.event_id) };
      }
    }
    throw err;
  }
  if (results[results.length - 1]?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) {
    return { status: 'conflict', message: 'Agreement was modified concurrently.' };
  }
  return {
    status: 'updated',
    agreementId,
    eventId,
    version: nextVersion,
    scheduleCount: startSeq + built.schedules.length,
  };
}

// ---------------------------------------------------------------------------
// 6. Early Settlement — Waiving Unearned Markup as Settlement Discount (S21)
// ---------------------------------------------------------------------------

export async function settleOwnerInstallmentEarly(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, isStaff = false, payload: rawPayload, nowMs = Date.now() }: InstallmentWriteOptions = {},
) {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return { status: 'invalid', message: 'Valid early settlement payload is required.' };
  }
  const payload = rawPayload as Record<string, unknown>;
  const operationId = cleanText(payload.operationId ?? '', 64) || crypto.randomUUID();
  const agreementId = cleanText(payload.agreementId ?? '', 48);
  const paidDate =
    typeof payload.paidDate === 'string' && DATE_RE.test(payload.paidDate)
      ? payload.paidDate
      : dhakaTodayIso(nowMs);
  const method = normalizeReceiptMethod(payload.method ?? 'Cash');
  const bankAccountId = cleanText(payload.bankAccountId ?? '', 48);
  const discountPaisa = toPaisa(payload.settlementDiscount ?? 0, { allowZero: true });
  const paidAmountPaisa = toPaisa(payload.paidAmount ?? 0, { allowZero: true });
  const reason = cleanText(payload.reason ?? 'Early settlement', 300);

  if (
    !OP_RE.test(operationId) ||
    !agreementId ||
    !AGR_RE.test(agreementId) ||
    !method ||
    bankAccountId === null ||
    discountPaisa === null ||
    paidAmountPaisa === null ||
    reason === null
  ) {
    return { status: 'invalid', message: 'Invalid early settlement parameters.' };
  }
  if ((method === 'Bank' || method === 'Mobile Banking') && paidAmountPaisa > 0 && !BANK_RE.test(bankAccountId)) {
    return { status: 'invalid', message: 'Valid active bankAccountId is required for Bank/MFS settlement.' };
  }

  const auth = await resolveOwnerOrStaffAuthContext(scope, token, isStaff === true || Boolean(scope?.isStaff));
  if (!auth) return { status: 'denied' };
  const [preGate] = await auth.db.batch<D1QueryResultLike<Row>>([
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (preGate?.results?.[0]?.allowed !== 1) return { status: 'denied' };

  const prevEvt = await auth.db
    .prepare("SELECT event_id FROM owner_installment_events WHERE operation_id = ? AND event_type = 'EARLY_SETTLEMENT' LIMIT 1")
    .bind(operationId)
    .first<Row>();
  if (prevEvt?.event_id) {
    return { status: 'replayed', agreementId, eventId: String(prevEvt.event_id) };
  }

  const agr = await auth.db
    .prepare('SELECT agreement_id, invoice_id, customer_id, customer_name, status, version FROM owner_installment_agreements WHERE agreement_id = ? LIMIT 1')
    .bind(agreementId)
    .first<Row>();
  if (!agr) return { status: 'not-found', message: 'Installment agreement not found.' };
  if (agr.status !== 'Active') {
    return { status: 'conflict', message: `Installment agreement is already ${String(agr.status)}.` };
  }

  const currentVersion = Number(agr.version || 1);
  if (payload.expectedVersion !== undefined && payload.expectedVersion !== null && payload.expectedVersion !== '') {
    const expVer = Number(payload.expectedVersion);
    if (!Number.isSafeInteger(expVer) || expVer < 1) {
      return { status: 'invalid', message: 'Invalid expectedVersion.' };
    }
    if (expVer !== currentVersion) {
      return { status: 'conflict', message: 'Installment agreement was updated elsewhere.' };
    }
  }

  const schedRows = (
    await auth.db
      .prepare("SELECT schedule_id, seq_no, amount_paisa, paid_paisa FROM owner_installment_schedules WHERE agreement_id = ? AND status IN ('Unpaid','Partial') ORDER BY seq_no ASC")
      .bind(agreementId)
      .all<Row>()
  )?.results || [];
  const remainingUnpaidPaisa = schedRows.reduce(
    (s, r) => s + Math.max(0, Number(r.amount_paisa || 0) - Number(r.paid_paisa || 0)),
    0,
  );
  if (remainingUnpaidPaisa <= 0 || discountPaisa + paidAmountPaisa !== remainingUnpaidPaisa) {
    return {
      status: 'conflict',
      message: `settlementDiscount + paidAmount (${paisaToTk(discountPaisa + paidAmountPaisa)}) must equal remaining balance (${paisaToTk(remainingUnpaidPaisa)}).`,
    };
  }
  const settlementAllocations: InstallmentAllocationItem[] = schedRows
    .map((r) => ({
      scheduleId: String(r.schedule_id),
      seqNo: Number(r.seq_no),
      appliedPaisa: Math.max(0, Number(r.amount_paisa || 0) - Number(r.paid_paisa || 0)),
    }))
    .filter((a) => a.appliedPaisa > 0);

  const isCash = method === 'Cash';
  const isBank = method === 'Bank' || method === 'Mobile Banking';
  const requireCashSession = isCash && paidAmountPaisa > 0 ? await isCashSessionRequired(auth.db) : false;
  if (requireCashSession) {
    const openSess = await auth.db
      .prepare("SELECT sequence FROM owner_mvp_cash_sessions WHERE status = 'Open' ORDER BY sequence DESC LIMIT 1")
      .first<{ readonly sequence?: number }>();
    if (!openSess?.sequence) {
      return { status: 'session-required', message: 'Open a Cash Session before settling in Cash.' };
    }
  }

  const nextVersion = currentVersion + 1;
  const eventId = nextOwnerRecordId('EME-', nowMs);
  const receiptId = paidAmountPaisa > 0 ? nextOwnerRecordId('EMR-', nowMs) : '';
  const actorId = formatActorId(ownerSubject, isStaff);
  const hasCashBook = isCash && paidAmountPaisa > 0 ? await hasTable(auth.db, 'owner_cash_book') : false;
  const hasBankBook = isBank && paidAmountPaisa > 0 ? await hasTable(auth.db, 'owner_bank_book') : false;
  const hasCustomerLedger = await hasTable(auth.db, 'owner_customer_ledger');

  const extraConds: string[] = [];
  const extraBinds: unknown[] = [];
  if (requireCashSession) extraConds.push("EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status = 'Open')");
  if (isBank && paidAmountPaisa > 0) {
    extraConds.push("EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id = ? AND status = 'Active')");
    extraBinds.push(bankAccountId);
  }
  const extraWhere = extraConds.length ? `AND ${extraConds.join(' AND ')}` : '';
  const casGuard = 'EXISTS(SELECT 1 FROM owner_installment_agreements WHERE agreement_id = ? AND version = ? AND last_operation_id = ?)';
  const casBinds = [agreementId, nextVersion, operationId];

  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
        UPDATE owner_installment_agreements
        SET status = 'Settled', settlement_discount_paisa = settlement_discount_paisa + ?,
            version = version + 1, last_operation_id = ?, updated_at_ms = ?
        WHERE agreement_id = ? AND status = 'Active' AND version = ? ${extraWhere} AND ${auth.sql}
        RETURNING agreement_id
      `)
      .bind(discountPaisa, operationId, nowMs, agreementId, currentVersion, ...extraBinds, ...auth.bindings),
    auth.db
      .prepare(`
        UPDATE owner_installment_schedules
        SET paid_paisa = amount_paisa, status = 'Paid', updated_at_ms = ?
        WHERE agreement_id = ? AND status IN ('Unpaid','Partial') AND ${auth.sql} AND ${casGuard}
      `)
      .bind(nowMs, agreementId, ...auth.bindings, ...casBinds),
    auth.db
      .prepare(`
        UPDATE owner_v2_sales
        SET paid_paisa = paid_paisa + ?, due_paisa = MAX(0, due_paisa - ?), updated_at_ms = ?
        WHERE invoice_id = ? AND status = 'Posted' AND ${auth.sql} AND ${casGuard}
      `)
      .bind(paidAmountPaisa, remainingUnpaidPaisa, nowMs, String(agr.invoice_id), ...auth.bindings, ...casBinds),
    auth.db
      .prepare(`
        INSERT INTO owner_installment_events(
          event_id, agreement_id, operation_id, event_type, payload_json, reason, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, 'EARLY_SETTLEMENT', ?, ?, ?, ?
        WHERE ${auth.sql} AND ${casGuard}
      `)
      .bind(
        eventId,
        agreementId,
        operationId,
        JSON.stringify({ paidAmountPaisa, settlementDiscountPaisa: discountPaisa, method, receiptId, allocations: settlementAllocations }),
        reason,
        actorId,
        nowMs,
        ...auth.bindings,
        ...casBinds,
      ),
  ];

  if (paidAmountPaisa > 0 && receiptId) {
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_installment_receipts(
            receipt_id, agreement_id, operation_id, paid_date, method, bank_account_id,
            cheque_id, amount_paisa, allocations_json, status, reversal_reason, notes_text,
            actor_id, created_at_ms, updated_at_ms
          )
          SELECT ?, ?, ?, ?, ?, ?, '', ?, ?, 'Active', '', ?, ?, ?, ?
          WHERE ${auth.sql} AND ${casGuard}
        `)
        .bind(receiptId, agreementId, operationId, paidDate, method, bankAccountId, paidAmountPaisa, JSON.stringify(settlementAllocations), reason, actorId, nowMs, nowMs, ...auth.bindings, ...casBinds),
    );
  }

  if (hasCustomerLedger) {
    const ledId = nextOwnerRecordId('CLD-ES-', nowMs);
    const ledPrefix = receiptId ? `[${receiptId}] ` : `[${eventId}] `;
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_customer_ledger(
            entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
            discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
            status, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Payment', 0, ?, ?, ?, ?, ?, ?, 'Active', ?, ?
          WHERE ${auth.sql} AND ${casGuard}
        `)
        .bind(
          ledId,
          String(agr.customer_id),
          paidDate,
          remainingUnpaidPaisa,
          discountPaisa,
          isCash ? 'Cash' : 'Bank',
          bankAccountId,
          String(agr.invoice_id),
          `${ledPrefix}Early settlement ${agreementId}${discountPaisa > 0 ? ` (Discount ${paisaToTk(discountPaisa)})` : ''}`,
          actorId,
          nowMs,
          ...auth.bindings,
          ...casBinds,
        ),
    );
  }

  if (isCash && paidAmountPaisa > 0 && hasCashBook) {
    const cashId = nextOwnerRecordId('CSH-ES-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, s.sequence, ?, 'Customer Payment', ?, 0, ?, ?, ?, ?, ?
          FROM owner_mvp_cash_sessions s
          WHERE s.status = 'Open' AND ${auth.sql} AND ${casGuard}
          ORDER BY s.sequence DESC LIMIT 1
        `)
        .bind(
          cashId,
          `emi-settle:${operationId}`.slice(0, 64),
          paidDate,
          receiptId || eventId,
          paidAmountPaisa,
          `Installment early settlement ${agreementId}`,
          reason,
          actorId,
          nowMs,
          ...auth.bindings,
          ...casBinds,
        ),
    );
  } else if (isBank && paidAmountPaisa > 0 && hasBankBook) {
    const bankEntryId = nextOwnerRecordId('BKE-ES-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Installment Settlement', 0, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${casGuard}
        `)
        .bind(bankEntryId, bankAccountId, paidDate, paidAmountPaisa, receiptId || eventId, `Installment early settlement ${agreementId}`, reason, actorId, nowMs, ...auth.bindings, ...casBinds),
      auth.db
        .prepare(`
          UPDATE owner_bank_accounts
          SET current_balance_paisa = current_balance_paisa + ?
          WHERE account_id = ? AND status = 'Active' AND ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id = ?)
        `)
        .bind(paidAmountPaisa, bankAccountId, ...auth.bindings, bankEntryId),
    );
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  let results: readonly D1QueryResultLike<Row>[];
  try {
    results = await auth.db.batch<D1QueryResultLike<Row>>(stmts);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (/UNIQUE constraint failed.*operation_id/i.test(msg)) {
      const winner = await auth.db
        .prepare("SELECT event_id FROM owner_installment_events WHERE operation_id = ? AND event_type = 'EARLY_SETTLEMENT' LIMIT 1")
        .bind(operationId)
        .first<Row>();
      if (winner?.event_id) {
        return { status: 'replayed', agreementId, eventId: String(winner.event_id) };
      }
    }
    throw err;
  }
  if (results[results.length - 1]?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) {
    return { status: 'conflict', message: 'Agreement changed concurrently or cash session closed.' };
  }
  return {
    status: 'settled',
    agreementId,
    eventId,
    receiptId: receiptId || undefined,
    paidAmount: paisaToTk(paidAmountPaisa),
    settlementDiscount: paisaToTk(discountPaisa),
    version: nextVersion,
  };
}

// ---------------------------------------------------------------------------
// 7. Return Adjustment on Installment Agreement (S21)
// ---------------------------------------------------------------------------

export async function applyOwnerInstallmentReturnAdjustment(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, isStaff = false, payload: rawPayload, nowMs = Date.now() }: InstallmentWriteOptions = {},
) {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return { status: 'invalid', message: 'Valid return adjustment payload is required.' };
  }
  const payload = rawPayload as Record<string, unknown>;
  const operationId = cleanText(payload.operationId ?? '', 64) || crypto.randomUUID();
  const agreementId = cleanText(payload.agreementId ?? '', 48);
  const returnId = cleanText(payload.returnId ?? '', 48);
  const returnAmountPaisa = toPaisa(payload.returnAmount ?? payload.amount, { allowZero: false });
  const reason = cleanText(payload.reason ?? 'Return adjustment', 300);

  if (!OP_RE.test(operationId) || !agreementId || !AGR_RE.test(agreementId) || returnId === null || returnAmountPaisa === null || reason === null) {
    return { status: 'invalid', message: 'Valid operationId, agreementId, and positive returnAmount are required.' };
  }

  const auth = await resolveOwnerOrStaffAuthContext(scope, token, isStaff === true || Boolean(scope?.isStaff));
  if (!auth) return { status: 'denied' };
  const [preGate] = await auth.db.batch<D1QueryResultLike<Row>>([
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (preGate?.results?.[0]?.allowed !== 1) return { status: 'denied' };

  const prevEvt = await auth.db
    .prepare("SELECT event_id, payload_json FROM owner_installment_events WHERE operation_id = ? AND event_type = 'RETURN_ADJUSTMENT' LIMIT 1")
    .bind(operationId)
    .first<Row>();
  if (prevEvt?.event_id) {
    try {
      const p = JSON.parse(String(prevEvt.payload_json || '{}')) as Record<string, unknown>;
      return {
        status: 'replayed',
        agreementId,
        eventId: String(prevEvt.event_id),
        scheduleReduced: paisaToTk(p.scheduleReducedPaisa),
        excessRefund: paisaToTk(p.excessRefundPaisa),
      };
    } catch {
      return { status: 'replayed', agreementId, eventId: String(prevEvt.event_id) };
    }
  }

  const agr = await auth.db
    .prepare('SELECT agreement_id, invoice_id, status, version FROM owner_installment_agreements WHERE agreement_id = ? LIMIT 1')
    .bind(agreementId)
    .first<Row>();
  if (!agr) return { status: 'not-found', message: 'Installment agreement not found.' };
  if (agr.status === 'Voided') {
    return { status: 'conflict', message: 'Cannot apply return adjustment to a voided agreement.' };
  }
  const currentVersion = Number(agr.version || 1);
  if (payload.expectedVersion !== undefined && payload.expectedVersion !== null && payload.expectedVersion !== '') {
    const expVer = Number(payload.expectedVersion);
    if (!Number.isSafeInteger(expVer) || expVer < 1) {
      return { status: 'invalid', message: 'Invalid expectedVersion.' };
    }
    if (expVer !== currentVersion) {
      return { status: 'conflict', message: 'Installment agreement was updated elsewhere.' };
    }
  }

  // Reduce remaining unpaid schedule rows first (last-to-first so near-term schedule stays predictable)
  const schedRows = (
    await auth.db
      .prepare("SELECT schedule_id, seq_no, amount_paisa, paid_paisa FROM owner_installment_schedules WHERE agreement_id = ? AND status IN ('Unpaid','Partial') ORDER BY seq_no DESC")
      .bind(agreementId)
      .all<Row>()
  )?.results || [];

  const totalUnpaidPaisa = schedRows.reduce(
    (s, r) => s + Math.max(0, Number(r.amount_paisa || 0) - Number(r.paid_paisa || 0)),
    0,
  );
  const scheduleReducedPaisa = Math.min(totalUnpaidPaisa, returnAmountPaisa);
  const excessRefundPaisa = Math.max(0, returnAmountPaisa - scheduleReducedPaisa);

  let rem = scheduleReducedPaisa;
  const adjustments: { scheduleId: string; newAmountPaisa: number; nextStatus: string }[] = [];
  for (const r of schedRows) {
    if (rem <= 0) break;
    const unpaid = Math.max(0, Number(r.amount_paisa || 0) - Number(r.paid_paisa || 0));
    if (unpaid <= 0) continue;
    const take = Math.min(rem, unpaid);
    rem -= take;
    const newAmt = Number(r.amount_paisa || 0) - take;
    const paid = Number(r.paid_paisa || 0);
    const nextStatus = newAmt <= paid ? (paid > 0 ? 'Paid' : 'Adjusted') : (paid > 0 ? 'Partial' : 'Unpaid');
    adjustments.push({ scheduleId: String(r.schedule_id), newAmountPaisa: newAmt, nextStatus });
  }

  const nextStatus = scheduleReducedPaisa >= totalUnpaidPaisa ? 'Settled' : String(agr.status);
  const nextVersion = currentVersion + 1;
  const eventId = nextOwnerRecordId('EME-', nowMs);
  const actorId = formatActorId(ownerSubject, isStaff);
  const casGuard = 'EXISTS(SELECT 1 FROM owner_installment_agreements WHERE agreement_id = ? AND version = ? AND last_operation_id = ?)';
  const casBinds = [agreementId, nextVersion, operationId];

  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
        UPDATE owner_installment_agreements
        SET status = ?, return_adjustment_paisa = return_adjustment_paisa + ?,
            version = version + 1, last_operation_id = ?, updated_at_ms = ?
        WHERE agreement_id = ? AND version = ? AND ${auth.sql}
        RETURNING agreement_id
      `)
      .bind(nextStatus, scheduleReducedPaisa, operationId, nowMs, agreementId, currentVersion, ...auth.bindings),
  ];

  for (const adj of adjustments) {
    stmts.push(
      auth.db
        .prepare(`
          UPDATE owner_installment_schedules
          SET amount_paisa = ?, status = ?, updated_at_ms = ?
          WHERE schedule_id = ? AND agreement_id = ? AND ${auth.sql} AND ${casGuard}
        `)
        .bind(adj.newAmountPaisa, adj.nextStatus, nowMs, adj.scheduleId, agreementId, ...auth.bindings, ...casBinds),
    );
  }

  stmts.push(
    auth.db
      .prepare(`
        INSERT INTO owner_installment_events(
          event_id, agreement_id, operation_id, event_type, payload_json, reason, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, 'RETURN_ADJUSTMENT', ?, ?, ?, ?
        WHERE ${auth.sql} AND ${casGuard}
      `)
      .bind(
        eventId,
        agreementId,
        operationId,
        JSON.stringify({ returnId, returnAmountPaisa, scheduleReducedPaisa, excessRefundPaisa }),
        reason,
        actorId,
        nowMs,
        ...auth.bindings,
        ...casBinds,
      ),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  );

  let results: readonly D1QueryResultLike<Row>[];
  try {
    results = await auth.db.batch<D1QueryResultLike<Row>>(stmts);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (/UNIQUE constraint failed.*operation_id/i.test(msg)) {
      const winner = await auth.db
        .prepare("SELECT event_id, payload_json FROM owner_installment_events WHERE operation_id = ? AND event_type = 'RETURN_ADJUSTMENT' LIMIT 1")
        .bind(operationId)
        .first<Row>();
      if (winner?.event_id) {
        try {
          const p = JSON.parse(String(winner.payload_json || '{}')) as Record<string, unknown>;
          return {
            status: 'replayed',
            agreementId,
            eventId: String(winner.event_id),
            scheduleReduced: paisaToTk(p.scheduleReducedPaisa),
            excessRefund: paisaToTk(p.excessRefundPaisa),
          };
        } catch {
          return { status: 'replayed', agreementId, eventId: String(winner.event_id) };
        }
      }
    }
    throw err;
  }
  if (results[results.length - 1]?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) {
    return { status: 'conflict', message: 'Agreement changed concurrently.' };
  }
  return {
    status: 'adjusted',
    agreementId,
    eventId,
    scheduleReduced: paisaToTk(scheduleReducedPaisa),
    excessRefund: paisaToTk(excessRefundPaisa),
    version: nextVersion,
  };
}
