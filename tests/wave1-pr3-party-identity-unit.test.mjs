/**
 * Wave 1 · Lane 3 (`W1-PR3-U01`..`W1-PR3-U03`):
 * Unit tests for unified 7-role Party sourceIds + gross balance preservation (ADR-007),
 * Parties/Counter role endpoint & ID routing (fixing Counter Supplier Pay routing),
 * and duplicate-phone confirm-role-link UI flow.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizePartyPhone,
  preservePartySourceIdsAndGrossBalances,
  resolvePartyRoleActionRoute,
  buildDuplicatePhoneConfirmState,
} from '../src/db/m03-owner-party-id-resolver.ts';

test('W1-PR3-U01: 7-role sourceIds and per-role gross balances are preserved without cross-role netting (ADR-007)', () => {
  const rawParty = {
    partyId: 'PTY-500001',
    displayName: 'Rahim Enterprise',
    phone: '+880 1711-223344',
    roles: ['Customer', 'Supplier', 'Vendor', 'Owner', 'Lender', 'Borrower', 'Payee'],
    sourceIds: {
      Customer: 'CUS-500001',
      Supplier: 'SUP-500001',
      Vendor: 'VND-100001',
      Owner: 'FINP-100001',
      Lender: 'FINP-100001',
      Borrower: 'FINP-100001',
      Payee: 'PAYEE-100001',
    },
    roleBalances: [
      { role: 'Customer', receivablePaisa: 500000, payablePaisa: 0 },
      { role: 'Supplier', receivablePaisa: 0, payablePaisa: 300000 },
      { role: 'Vendor', receivablePaisa: 120000, payablePaisa: 80000 },
      { role: 'Owner', receivablePaisa: 0, payablePaisa: 1000000 },
      { role: 'Lender', receivablePaisa: 0, payablePaisa: 400000 },
      { role: 'Borrower', receivablePaisa: 250000, payablePaisa: 0 },
      { role: 'Payee', receivablePaisa: 0, payablePaisa: 0 },
    ],
  };

  assert.equal(normalizePartyPhone('+880 1711-223344'), '01711223344');
  assert.equal(normalizePartyPhone('00880-1711223344'), '01711223344');
  assert.equal(normalizePartyPhone('  01711 223 344 '), '01711223344');
  assert.equal(normalizePartyPhone('   '), '');

  const preserved = preservePartySourceIdsAndGrossBalances(rawParty);
  assert.equal(preserved.partyId, 'PTY-500001');
  assert.equal(preserved.normalizedPhone, '01711223344');
  assert.deepEqual(preserved.sourceIds, rawParty.sourceIds);
  assert.equal(preserved.roleBalances.length, 7);

  // Gross non-netting proof: Customer (+5000) and Supplier (-3000) stay separate; Vendor keeps both +1200 and -800
  const customerBal = preserved.roleBalances.find((b) => b.role === 'Customer');
  const supplierBal = preserved.roleBalances.find((b) => b.role === 'Supplier');
  const vendorBal = preserved.roleBalances.find((b) => b.role === 'Vendor');
  assert.equal(customerBal.receivablePaisa, 500000);
  assert.equal(customerBal.payablePaisa, 0);
  assert.equal(supplierBal.receivablePaisa, 0);
  assert.equal(supplierBal.payablePaisa, 300000);
  assert.equal(vendorBal.receivablePaisa, 120000);
  assert.equal(vendorBal.payablePaisa, 80000);
});

test('W1-PR3-U02: Parties & Counter role endpoint and source-ID routing routes all 7 roles accurately (fixing Counter Supplier Pay)', () => {
  const party = {
    partyId: 'PTY-500009',
    sourceIds: {
      Customer: 'CUS-500009',
      Supplier: 'SUP-500009',
      Vendor: 'VND-900009',
      Owner: 'FINP-900009',
      Lender: 'FINP-900009',
      Borrower: 'FINP-900009',
      Payee: 'PAYEE-900009',
    },
  };

  // Counter Supplier Pay MUST route to Supplier split-payment endpoint with SUP- ID (never Customer API!)
  const supPay = resolvePartyRoleActionRoute(party, 'Supplier', 'payment');
  assert.equal(supPay.endpoint, '/api/owner/party-rules/supplier-payments');
  assert.equal(supPay.idField, 'supplierId');
  assert.equal(supPay.targetId, 'SUP-500009');

  const supRefund = resolvePartyRoleActionRoute(party, 'Supplier', 'refund');
  assert.equal(supRefund.endpoint, '/api/owner/party-rules/supplier-advance-refund');
  assert.equal(supRefund.idField, 'supplierId');
  assert.equal(supRefund.targetId, 'SUP-500009');

  const cusPay = resolvePartyRoleActionRoute(party, 'Customer', 'payment');
  assert.equal(cusPay.endpoint, '/api/owner/party-rules/customer-payments');
  assert.equal(cusPay.idField, 'customerId');
  assert.equal(cusPay.targetId, 'CUS-500009');

  const cusRefund = resolvePartyRoleActionRoute(party, 'Customer', 'refund');
  assert.equal(cusRefund.endpoint, '/api/owner/counter/customers/refund');
  assert.equal(cusRefund.idField, 'customerId');
  assert.equal(cusRefund.targetId, 'CUS-500009');

  const vnd = resolvePartyRoleActionRoute(party, 'Vendor', 'vendor_entry');
  assert.equal(vnd.endpoint, '/api/owner/vendors/entry');
  assert.equal(vnd.idField, 'vendorId');
  assert.equal(vnd.targetId, 'VND-900009');

  for (const finRole of ['Owner', 'Lender', 'Borrower']) {
    const fin = resolvePartyRoleActionRoute(party, finRole, 'finance');
    assert.equal(fin.endpoint, '/api/owner/finance/transactions');
    assert.equal(fin.idField, 'personId');
    assert.equal(fin.targetId, 'FINP-900009');
  }

  const payee = resolvePartyRoleActionRoute(party, 'Payee', 'expense');
  assert.equal(payee.endpoint, '/api/owner/expenses');
  assert.equal(payee.idField, 'payeeId');
  assert.equal(payee.targetId, 'PAYEE-900009');

  // When sourceIds not yet hydrated, falls back cleanly to PTY- ID for backend resolution
  const fallback = resolvePartyRoleActionRoute({ partyId: 'PTY-500010', sourceIds: {} }, 'Supplier', 'payment');
  assert.equal(fallback.targetId, 'PTY-500010');
});

test('W1-PR3-U03: Duplicate phone confirm-role-link UI flow prompts human confirmation and never auto-merges silently', () => {
  const conflict = {
    status: 'conflict',
    code: 'PARTY_DUPLICATE_PHONE_EXISTS',
    existingPartyId: 'PTY-500001',
    displayName: 'Karim Hardware',
    roles: ['Customer'],
  };

  const state = buildDuplicatePhoneConfirmState(conflict, ['Customer', 'Supplier', 'Vendor']);
  assert.equal(state.requiresConfirmation, true);
  assert.equal(state.existingPartyId, 'PTY-500001');
  assert.equal(state.displayName, 'Karim Hardware');
  assert.deepEqual(state.existingRoles, ['Customer']);
  assert.deepEqual(state.rolesToAttach, ['Supplier', 'Vendor']);
  assert.equal(state.canAttachNewRoles, true);

  // Confirmed payload explicitly attaches only new roles to existingPartyId
  const confirmPayload = state.buildConfirmPayload({
    operationId: '11111111-1111-4111-8111-111111111111',
    displayName: 'Karim Hardware',
    phone: '01711223344',
  });
  assert.equal(confirmPayload.confirmAttachToPartyId, 'PTY-500001');
  assert.deepEqual(confirmPayload.roles, ['Supplier', 'Vendor']);

  // When all requested roles already exist on existing party, canAttachNewRoles is false
  const alreadyHas = buildDuplicatePhoneConfirmState(conflict, ['Customer']);
  assert.equal(alreadyHas.canAttachNewRoles, false);
  assert.deepEqual(alreadyHas.rolesToAttach, []);
});
