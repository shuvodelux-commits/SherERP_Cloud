/**
 * SB-SALES-07 — Live D1 Installments Frontend Adapter, Hydration & Mutation Wiring Tests
 *
 * Verifies exact contract parity between frontend Installments UI (Pos.tsx, Sales.tsx,
 * InstallmentAgreementPreview.tsx, shererp-live-store.ts) and merged SB-SALES-03 backend
 * (src/db/m06-owner-installments.ts & src/modules/m06-owner-installments-routes.ts).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const REPO_ROOT = process.cwd();
const UI_SRC = join(REPO_ROOT, 'frontend/hisabiq-ui/src');
const ADAPTER_PATH = join(UI_SRC, 'utils/installmentLiveAdapter.ts');

async function loadAdapter() {
  assert.equal(
    existsSync(ADAPTER_PATH),
    true,
    'frontend/hisabiq-ui/src/utils/installmentLiveAdapter.ts must exist',
  );
  return import('../frontend/hisabiq-ui/src/utils/installmentLiveAdapter.ts');
}

test('SB-SALES-07-T1: mapServerInstallmentAgreement maps D1 GET /api/owner/installments payload into UI agreement, receipts & lifecycle events with exact paisa parity', async () => {
  const { mapServerInstallmentAgreement } = await loadAdapter();

  const raw = {
    agreementId: 'EMA-000001',
    invoiceId: 'INV-V2-000010',
    customerId: 'CUS-000001',
    customerName: 'Karim Enterprise',
    cashTotal: 10000,
    markupMode: 'amount',
    markupValue: '2000',
    markupAmount: 2000,
    agreementTotal: 12000,
    downPayment: 2000,
    settlementDiscount: 0,
    returnAdjustment: 0,
    paidTotal: 4500,
    remainingBalance: 7500,
    frequency: 'Monthly',
    firstDueDate: '2027-01-21',
    status: 'Active',
    version: 3,
    schedules: [
      { scheduleId: 'EMS-1', seqNo: 1, dueDate: '2027-01-21', amount: 2500, amountPaisa: 250000, paid: 2500, paidPaisa: 250000, remaining: 0, editedAmount: false, editedDate: false, status: 'Paid' },
      { scheduleId: 'EMS-2', seqNo: 2, dueDate: '2027-02-21', amount: 2500, amountPaisa: 250000, paid: 0, paidPaisa: 0, remaining: 2500, editedAmount: false, editedDate: false, status: 'Unpaid' },
      { scheduleId: 'EMS-3', seqNo: 3, dueDate: '2027-03-21', amount: 2500, amountPaisa: 250000, paid: 0, paidPaisa: 0, remaining: 2500, editedAmount: false, editedDate: false, status: 'Unpaid' },
      { scheduleId: 'EMS-4', seqNo: 4, dueDate: '2027-04-21', amount: 2500, amountPaisa: 250000, paid: 0, paidPaisa: 0, remaining: 2500, editedAmount: false, editedDate: false, status: 'Unpaid' },
    ],
    receipts: [
      {
        receiptId: 'EMR-000001',
        paidDate: '2027-01-20',
        method: 'Cash',
        bankAccountId: '',
        amount: 2500,
        amountPaisa: 250000,
        allocations: [{ scheduleId: 'EMS-1', amountPaisa: 250000 }],
        status: 'Posted',
        createdAtMs: 1768867200000,
      },
      {
        receiptId: 'EMR-000002',
        paidDate: '2027-01-22',
        method: 'Cash',
        bankAccountId: '',
        amount: 500,
        amountPaisa: 50000,
        allocations: [{ scheduleId: 'EMS-2', amountPaisa: 50000 }],
        status: 'Reversed',
        reversalReason: 'Duplicate tap',
        createdAtMs: 1769040000000,
      },
    ],
    events: [
      {
        eventId: 'EME-000001',
        eventType: 'RECEIPT_REVERSAL',
        payload: { receiptId: 'EMR-000002' },
        reason: 'Duplicate tap',
        actorId: 'owner:test',
        createdAtMs: 1769043600000,
      },
    ],
  };

  const mapped = mapServerInstallmentAgreement(raw);
  assert.ok(mapped, 'Mapped agreement must not be null');
  assert.equal(mapped.agreement.id, 'EMA-000001');
  assert.equal(mapped.agreement.invoiceReference, 'INV-V2-000010');
  assert.equal(mapped.agreement.customerId, 'CUS-000001');
  assert.equal(mapped.agreement.customerName, 'Karim Enterprise');
  assert.equal(mapped.agreement.totalPaisa, 1200000);
  assert.equal(mapped.agreement.downPaymentPaisa, 200000);
  assert.equal(mapped.agreement.serverVersion, 3);
  assert.equal(mapped.agreement.serverStatus, 'Active');
  assert.equal(mapped.agreement.schedule.length, 4);
  assert.equal(mapped.receipts.length, 2);
  assert.equal(mapped.receipts[0].id, 'EMR-000001');
  assert.equal(mapped.receipts[0].amountPaisa, 250000);
  assert.equal(mapped.events.length, 1);
  assert.equal(mapped.events[0].type, 'receipt-reversal');
  assert.equal(mapped.events[0].sourceReceiptId, 'EMR-000002');
});

test('SB-SALES-07-T2: Live installment payload builders match m06-owner-installments.ts exact request fields', async () => {
  const {
    buildCreateInstallmentPayload,
    buildRecordReceiptPayload,
    buildReverseReceiptPayload,
    buildReschedulePayload,
    buildSettlePayload,
    buildReturnAdjustmentPayload,
  } = await loadAdapter();

  const createBody = buildCreateInstallmentPayload({
    invoiceId: 'INV-V2-000010',
    customerId: 'CUS-000001',
    cashTotal: 12000,
    downPayment: 2000,
    firstDueDate: '2027-01-21',
    schedule: [
      { id: 's1', dueDate: '2027-01-21', amountPaisa: 500000, editedAmount: false, editedDate: false },
      { id: 's2', dueDate: '2027-02-21', amountPaisa: 500000, editedAmount: false, editedDate: false },
    ],
  });
  assert.equal(createBody.invoiceId, 'INV-V2-000010');
  assert.equal(createBody.customerId, 'CUS-000001');
  assert.equal(createBody.cashTotal, 12000);
  assert.equal(createBody.downPayment, 2000);
  assert.equal(createBody.installmentCount, 2);
  assert.deepEqual(createBody.schedules, [
    { dueDate: '2027-01-21', amount: 5000 },
    { dueDate: '2027-02-21', amount: 5000 },
  ]);

  const receiptBody = buildRecordReceiptPayload({
    agreementId: 'EMA-000001',
    paidDate: '2027-01-20',
    amountPaisa: 250000,
    method: 'Bank',
    bankAccountId: 'BNK-000001',
    expectedVersion: 2,
    notes: 'First EMI',
  });
  assert.equal(receiptBody.agreementId, 'EMA-000001');
  assert.equal(receiptBody.amount, 2500);
  assert.equal(receiptBody.method, 'Bank');
  assert.equal(receiptBody.bankAccountId, 'BNK-000001');
  assert.equal(receiptBody.expectedVersion, 2);

  const reverseBody = buildReverseReceiptPayload({
    agreementId: 'EMA-000001',
    receiptId: 'EMR-000001',
    reason: 'Duplicate receipt',
    expectedVersion: 3,
  });
  assert.equal(reverseBody.receiptId, 'EMR-000001');
  assert.equal(reverseBody.expectedVersion, 3);

  const reschedBody = buildReschedulePayload({
    agreementId: 'EMA-000001',
    reason: 'Customer requested extension',
    rows: [{ id: 's2', dueDate: '2027-03-01', amountPaisa: 750000, editedAmount: true, editedDate: true }],
    expectedVersion: 3,
  });
  assert.deepEqual(reschedBody.schedules, [{ dueDate: '2027-03-01', amount: 7500 }]);

  const settleBody = buildSettlePayload({
    agreementId: 'EMA-000001',
    paidAmountPaisa: 700000,
    settlementDiscountPaisa: 50000,
    reason: 'Early payoff discount',
    expectedVersion: 3,
  });
  assert.equal(settleBody.paidAmount, 7000);
  assert.equal(settleBody.settlementDiscount, 500);

  const returnAdjBody = buildReturnAdjustmentPayload({
    agreementId: 'EMA-000001',
    returnAmountPaisa: 150000,
    reason: 'Partial item return',
    expectedVersion: 3,
  });
  assert.equal(returnAdjBody.returnAmount, 1500);
});

test('SB-SALES-07-T3: installmentPreviewStore supports live hydration & reactive subscription', async () => {
  const store = await import('../frontend/hisabiq-ui/src/data/installmentPreviewStore.ts');
  assert.equal(typeof store.hydrateInstallmentStore, 'function', 'hydrateInstallmentStore must be exported');
  assert.equal(typeof store.subscribeInstallmentStore, 'function', 'subscribeInstallmentStore must be exported');

  let notified = 0;
  const unsub = store.subscribeInstallmentStore(() => { notified += 1; });
  try {
    store.hydrateInstallmentStore([
      {
        agreement: {
          id: 'EMA-999001',
          invoiceReference: 'INV-V2-999001',
          customerId: 'CUS-999001',
          customerName: 'Hydrated Buyer',
          createdAt: '2026-12-29T00:00:00.000Z',
          operationId: 'op-hydrated-1',
          totalPaisa: 1000000,
          downPaymentPaisa: 200000,
          schedule: [{ id: 'EMS-1', dueDate: '2027-01-21', amountPaisa: 800000, editedAmount: false, editedDate: false }],
          lineSnapshot: [{ key: 'l1', productId: 'PRD-1', amountPaisa: 1000000 }],
          paymentSnapshot: [{ method: 'Cash', account: 'Cash counter', amountPaisa: 200000 }],
          serverVersion: 2,
          serverStatus: 'Active',
        },
        receipts: [],
        events: [],
      },
    ]);
    assert.ok(notified >= 1, 'hydrateInstallmentStore must notify subscribers');
    const list = store.listInstallmentPreviews();
    assert.equal(list.length, 1);
    assert.equal(list[0].id, 'EMA-999001');
    assert.equal(list[0].serverVersion, 2);
  } finally {
    unsub();
    store.resetInstallmentPreviewsForTest();
  }
});

test('SB-SALES-07-T4: shererp-live-store.ts, Pos.tsx, Sales.tsx, and InstallmentAgreementPreview.tsx wire live D1 installments end-to-end', () => {
  const liveStoreSrc = readFileSync(join(UI_SRC, 'integration/shererp-live-store.ts'), 'utf8');
  const posSrc = readFileSync(join(UI_SRC, 'pages/Pos.tsx'), 'utf8');
  const salesSrc = readFileSync(join(UI_SRC, 'pages/Sales.tsx'), 'utf8');
  const previewCardSrc = readFileSync(join(UI_SRC, 'components/pos/InstallmentAgreementPreview.tsx'), 'utf8');

  assert.ok(liveStoreSrc.includes('export async function refreshSherErpInstallments'), 'shererp-live-store.ts must export refreshSherErpInstallments');
  assert.ok(liveStoreSrc.includes('hydrateInstallmentStore'), 'shererp-live-store.ts must hydrate installment store from /api/owner/installments');
  assert.match(posSrc, /postSherErpInstallmentAction\(\s*'\/api\/owner\/installments'/, 'Pos.tsx must persist new installment agreements in live mode');
  assert.ok(salesSrc.includes('refreshSherErpInstallments'), 'Sales.tsx must refresh live D1 installments');
  assert.match(salesSrc, /postSherErpInstallmentAction\(\s*'\/api\/owner\/installments\/receipts'/, 'Sales.tsx must post live installment receipts');
  assert.match(salesSrc, /postSherErpInstallmentAction\(\s*'\/api\/owner\/installments\/reschedule'/, 'Sales.tsx must post live installment reschedule');
  assert.match(salesSrc, /postSherErpInstallmentAction\(\s*'\/api\/owner\/installments\/settle'/, 'Sales.tsx must post live installment settlement');
  assert.match(salesSrc, /postSherErpInstallmentAction\(\s*'\/api\/owner\/installments\/return-adjustment'/, 'Sales.tsx must post live installment return adjustment');
  assert.match(salesSrc, /postSherErpInstallmentAction\(\s*'\/api\/owner\/installments\/receipts\/reverse'/, 'Sales.tsx must post live installment receipt reversal');
  assert.ok(previewCardSrc.includes('isSherErpLiveModeActive'), 'InstallmentAgreementPreview.tsx must adapt footer notice in live mode');
});
