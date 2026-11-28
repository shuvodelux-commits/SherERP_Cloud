import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('Slice 2 RED/GREEN: Worker session and build-owner-frontend expose partiesEnabled / __ownerPartiesEnabled', () => {
  const workerSrc = readFileSync(new URL('../src/m03-owner-redemption-worker.js', import.meta.url), 'utf8');
  assert.match(workerSrc, /partiesEnabled:\s*true/, 'Owner session must advertise partiesEnabled when OWNER_PARTIES_ENABLED is active');

  const buildSrc = readFileSync(new URL('../scripts/build-owner-frontend.mjs', import.meta.url), 'utf8');
  assert.match(buildSrc, /window\.__ownerPartiesEnabled\s*=\s*session\.partiesEnabled\s*===\s*true/, 'Owner frontend bootstrap must store window.__ownerPartiesEnabled');
});

test('Slice 2 RED/GREEN: party-workspace exports unified normalizers and live payload builders for all 7 roles', async () => {
  const mod = await import('../src/ui/hisabiq/party-workspace.mjs');
  assert.equal(typeof mod.normalizeRoleLedger, 'function', 'Missing normalizeRoleLedger export');
  assert.equal(typeof mod.buildUnifiedPartyCreatePayload, 'function', 'Missing buildUnifiedPartyCreatePayload export');
  assert.equal(typeof mod.buildUnifiedPartyUpdatePayload, 'function', 'Missing buildUnifiedPartyUpdatePayload export');
  assert.equal(typeof mod.buildCustomerPaymentPayload, 'function', 'Missing buildCustomerPaymentPayload export');
  assert.equal(typeof mod.buildCustomerRefundPayload, 'function', 'Missing buildCustomerRefundPayload export');
  assert.equal(typeof mod.buildSupplierCashPayPayload, 'function', 'Missing buildSupplierCashPayPayload export');

  const opId = '11111111-2222-4333-8444-555555555511';
  const createPayload = mod.buildUnifiedPartyCreatePayload({
    displayName: '  Rahim Traders  ',
    nameBn: '  রহিম ট্রেডার্স ',
    phone: '01711223344',
    address: 'Dhaka',
    notes: 'Priority',
    roles: ['Supplier', 'Customer', 'Lender'],
  }, opId);
  assert.deepEqual(createPayload, {
    operationId: opId,
    displayName: 'Rahim Traders',
    nameBn: 'রহিম ট্রেডার্স',
    phone: '01711223344',
    address: 'Dhaka',
    notes: 'Priority',
    fatherName: '',
    relationType: 'Father',
    roles: ['Customer', 'Supplier', 'Lender'],
  });
  assert.throws(() => mod.buildUnifiedPartyCreatePayload({ displayName: '', roles: ['Customer'] }, opId));
  assert.throws(() => mod.buildUnifiedPartyCreatePayload({ displayName: 'X', roles: [] }, opId));

  const updatePayload = mod.buildUnifiedPartyUpdatePayload({
    displayName: 'Rahim Updated',
    nameBn: 'রহিম আপডেট',
    phone: '01711223399',
    address: 'Motijheel',
    notes: 'Edited',
    roles: ['Customer', 'Supplier', 'Payee'],
  }, ['Customer', 'Supplier']);
  assert.deepEqual(updatePayload.attachRoles, ['Payee']);
  assert.equal(updatePayload.displayName, 'Rahim Updated');

  const led = mod.normalizeRoleLedger({
    success: true,
    data: {
      partyId: 'PTY-500001',
      role: 'Customer',
      sourceId: 'CUS-500001',
      openingBalancePaisa: 0,
      closingBalancePaisa: 60000,
      receivablePaisa: 60000,
      payablePaisa: 0,
      complete: true,
      entries: [{
        entryId: 'CPY-1',
        kind: 'Payment',
        reference: 'CPY-1',
        date: '2026-11-28',
        debitPaisa: 0,
        creditPaisa: 40000,
        paymentMethod: 'Cash',
        notes: 'Received',
        balancePaisa: 60000,
      }],
    },
  }, 'PTY-500001', 'Customer');
  assert.equal(led.role, 'Customer');
  assert.equal(led.entries.length, 1);
  assert.equal(led.closingBalancePaisa, 60000);
  assert.throws(() => mod.normalizeRoleLedger({ success: true, data: { partyId: 'PTY-999999', role: 'Customer', entries: [] } }, 'PTY-500001', 'Customer'));

  const cusPay = mod.buildCustomerPaymentPayload({
    customerId: 'CUS-500001',
    amount: '400.50',
    method: 'Bank',
    bankAccountId: 'BNK-000001',
    discountAmount: '10',
    payDate: '2026-11-28',
    note: 'Part payment',
  });
  assert.equal(cusPay.customerId, 'CUS-500001');
  assert.equal(cusPay.amount, '400.50');
  assert.equal(cusPay.method, 'Bank');
  assert.equal(cusPay.bankAccountId, 'BNK-000001');
  assert.throws(() => mod.buildCustomerPaymentPayload({
    customerId: 'CUS-500001', amount: '400', method: 'Bank', bankAccountId: '',
  }));

  const cusRefund = mod.buildCustomerRefundPayload({
    customerId: 'CUS-500001',
    amount: '150',
    method: 'Cash',
    payDate: '2026-11-28',
    note: 'Advance refund',
  });
  assert.equal(cusRefund.customerId, 'CUS-500001');
  assert.equal(cusRefund.amount, '150.00');

  const supPay = mod.buildSupplierCashPayPayload({
    supplierId: 'SUP-500001',
    amount: '250.25',
    notes: 'Cash settle',
    date: '2026-11-28',
  }, opId);
  assert.equal(supPay.operationId, opId);
  assert.equal(supPay.payload.paymentMethod, 'Cash');
  assert.equal(supPay.payload.amount, '250.25');
});

test('Slice 2 RED/GREEN: party-workspace wires old Customer/Supplier nav removal, goToPage redirect, live CRUD, and payment/refund endpoints', () => {
  const src = readFileSync(new URL('../src/ui/hisabiq/party-workspace.mjs', import.meta.url), 'utf8');
  assert.match(src, /\/api\/owner\/parties\/matches/);
  assert.match(src, /\/api\/owner\/customers\/receive-payment/);
  assert.match(src, /\/api\/owner\/customers\/refund-advance/);
  assert.match(src, /\/cash-pay/);
  assert.match(src, /__ownerPartiesEnabled/);
  assert.match(src, /customerLedger/);
  assert.match(src, /supplierLedger/);
});
