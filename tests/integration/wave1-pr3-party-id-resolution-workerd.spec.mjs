/**
 * Wave 1 · Lane 3 (`W1-PR3-P01`..`W1-PR3-P06`):
 * Real-SQLite D1 integration tests for direct role IDs, unambiguous PTY- resolution,
 * ambiguous/inactive/missing role conflict handling, duplicate phone strict 409 block +
 * confirmed role attachment, split Customer & Supplier advance refunds, and 7-role gross non-netting.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openRealOwnerShopDb } from '../fixtures/m03-owner-real-sqlite-harness.mjs';
import { resolvePartyRoleSourceId } from '../../src/db/m03-owner-party-id-resolver.ts';
import { createOwnerParty } from '../../src/db/m03-owner-parties-write.ts';
import { readOwnerPartyDetail } from '../../src/db/m03-owner-parties-read.ts';
import {
  computePartyCombinedBalance,
  postOwnerCustomerSplitPayment,
  postOwnerSupplierSplitPayment,
  readOwnerPartyCombinedLedger,
  refundOwnerSupplierAdvance,
} from '../../src/db/m08-party-ledger-rules-engine.ts';
import {
  receiveOwnerCustomerPayment,
  refundOwnerCustomerAdvance,
} from '../../src/db/m03-owner-party-counter.ts';
import { recordOwnerVendorEntry } from '../../src/db/m03-owner-staff-vendors.ts';
import {
  addOwnerExpense,
  addOwnerFinanceTransaction,
} from '../../src/db/m03-owner-expense-finance.ts';
import { addOwnerBankAccount } from '../../src/db/m03-owner-bank-cash.ts';

const REPO = process.cwd();
const MIG_0034 = join(REPO, 'staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql');

function execSql(sqlite, sqlText) {
  for (const chunk of sqlText.split(/--\s*next statement\b/i)) {
    const stmt = chunk.trim();
    if (stmt) sqlite.exec(stmt);
  }
}

async function openPartyShop({ openingCashPaisa = 5_000_000 } = {}) {
  const shop = await openRealOwnerShopDb();
  execSql(shop.sqlite, readFileSync(MIG_0034, 'utf8'));
  shop.sqlite
    .prepare(
      `INSERT INTO owner_mvp_cash_sessions(operation_id, actor_id, status, opening_paisa, carried_opening_paisa, started_at_ms)
       VALUES (?, 'google:owner-test', 'Open', 0, ?, ?)`,
    )
    .run(crypto.randomUUID(), openingCashPaisa, Date.now());
  return shop;
}

test('W1-PR3-P01: Direct CUS-/SUP-/VND-/FINP-/PAYEE- IDs resolve and post cleanly across all role writers', async () => {
  const shop = await openPartyShop();
  try {
    const created = await createOwnerParty(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      input: {
        operationId: crypto.randomUUID(),
        displayName: 'Direct Role Partner',
        phone: '01711000101',
        roles: ['Customer', 'Supplier', 'Vendor', 'Owner', 'Lender', 'Borrower', 'Payee'],
      },
    });
    assert.equal(created.status, 'created');
    const s = created.sourceIds;

    // Resolver direct passthrough checks
    assert.equal((await resolvePartyRoleSourceId(shop.shopDb, { id: s.Customer, role: 'Customer' })).sourceId, s.Customer);
    assert.equal((await resolvePartyRoleSourceId(shop.shopDb, { id: s.Supplier, role: 'Supplier' })).sourceId, s.Supplier);
    assert.equal((await resolvePartyRoleSourceId(shop.shopDb, { id: s.Vendor, role: 'Vendor' })).sourceId, s.Vendor);
    assert.equal((await resolvePartyRoleSourceId(shop.shopDb, { id: s.Lender, role: 'Lender' })).sourceId, s.Lender);
    assert.equal((await resolvePartyRoleSourceId(shop.shopDb, { id: s.Payee, role: 'Payee' })).sourceId, s.Payee);

    // Direct Customer payment (keep excess as advance)
    const cusPay = await postOwnerCustomerSplitPayment(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        customerId: s.Customer,
        payments: [{ method: 'Cash', amount: 1500 }],
        keepExcessAsAdvance: true,
      },
    });
    assert.equal(cusPay.status, 'created');

    // Direct Supplier payment (keep excess as advance)
    const supPay = await postOwnerSupplierSplitPayment(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        supplierId: s.Supplier,
        payments: [{ method: 'Cash', amount: 1200 }],
        keepExcessAsAdvance: true,
      },
    });
    assert.equal(supPay.status, 'created');

    // Direct Vendor receipt (seed receivable first)
    shop.sqlite.prepare(`UPDATE owner_vendors SET receivable_paisa=200000 WHERE vendor_id=?`).run(s.Vendor);
    const vndRec = await recordOwnerVendorEntry(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      vendorId: s.Vendor,
      entryType: 'Vendor Receipt',
      amount: 500,
      method: 'Cash',
    });
    assert.equal(vndRec.status, 'created');

    // Direct Finance transaction (Lender)
    const finTx = await addOwnerFinanceTransaction(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        personId: s.Lender,
        roleType: 'Lender',
        type: 'Loan Received',
        amount: 4000,
        paymentMethod: 'Cash',
      },
    });
    assert.equal(finTx.status, 'created');

    // Direct Expense with Payee ID
    const exp = await addOwnerExpense(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        categoryName: 'Transport',
        payeeId: s.Payee,
        payeeName: 'Direct Role Partner',
        amount: 300,
        paymentMethod: 'Cash',
      },
    });
    assert.equal(exp.status, 'created');
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR3-P02: Unambiguous PTY- ID resolves automatically across Customer, Supplier, Vendor, Finance, and Expense writers', async () => {
  const shop = await openPartyShop();
  try {
    const created = await createOwnerParty(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      input: {
        operationId: crypto.randomUUID(),
        displayName: 'Unified PTY Partner',
        phone: '01711000202',
        roles: ['Customer', 'Supplier', 'Vendor', 'Owner', 'Lender', 'Borrower', 'Payee'],
      },
    });
    assert.equal(created.status, 'created');
    const ptyId = created.partyId;
    const s = created.sourceIds;

    // 1. Customer split payment using PTY- ID
    const cusSplit = await postOwnerCustomerSplitPayment(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        customerId: ptyId,
        payments: [{ method: 'Cash', amount: 1000 }],
        keepExcessAsAdvance: true,
      },
    });
    assert.equal(cusSplit.status, 'created');
    assert.equal(cusSplit.customerId, s.Customer);

    // 2. Customer counter payment & refund using PTY- ID
    const cusRecv = await receiveOwnerCustomerPayment(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      customerId: ptyId,
      amount: 500,
      method: 'Cash',
    });
    assert.equal(cusRecv.status, 'created');
    const cusRef = await refundOwnerCustomerAdvance(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      customerId: ptyId,
      amount: 200,
      method: 'Cash',
    });
    assert.equal(cusRef.status, 'created');

    // 3. Supplier split payment using PTY- ID
    const supSplit = await postOwnerSupplierSplitPayment(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        supplierId: ptyId,
        payments: [{ method: 'Cash', amount: 800 }],
        keepExcessAsAdvance: true,
      },
    });
    assert.equal(supSplit.status, 'created');
    assert.equal(supSplit.supplierId, s.Supplier);

    // 4. Vendor payment using PTY- ID
    shop.sqlite.prepare(`UPDATE owner_vendors SET payable_paisa=150000 WHERE vendor_id=?`).run(s.Vendor);
    const vndPay = await recordOwnerVendorEntry(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      vendorId: ptyId,
      entryType: 'Vendor Pay',
      amount: 400,
      method: 'Cash',
    });
    assert.equal(vndPay.status, 'created');

    // 5. Finance transaction using PTY- ID
    const finTx = await addOwnerFinanceTransaction(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        personId: ptyId,
        roleType: 'Borrower',
        type: 'Borrower Loan',
        amount: 600,
        paymentMethod: 'Cash',
      },
    });
    assert.equal(finTx.status, 'created');

    // 6. Expense using PTY- ID as payeeId (resolved to canonical PAYEE- ID in owner_expenses)
    const exp = await addOwnerExpense(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        categoryName: 'Courier',
        payeeId: ptyId,
        payeeName: 'Unified PTY Partner',
        amount: 150,
        paymentMethod: 'Cash',
      },
    });
    assert.equal(exp.status, 'created');
    const savedExp = shop.sqlite
      .prepare(`SELECT payee_id FROM owner_expenses WHERE expense_id=?`)
      .get(exp.expenseId);
    assert.equal(savedExp.payee_id, s.Payee);
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR3-P03: Ambiguous 2+ links -> 409 PARTY_ROLE_LINK_AMBIGUOUS; missing role -> 404; inactive role -> 409', async () => {
  const shop = await openPartyShop();
  try {
    // Party with ONLY Customer role (no Supplier, no Vendor)
    const p1 = await createOwnerParty(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      input: {
        operationId: crypto.randomUUID(),
        displayName: 'Customer Only Party',
        phone: '01711000303',
        roles: ['Customer'],
      },
    });
    assert.equal(p1.status, 'created');

    // Missing Supplier role -> not-found (404)
    const missingRole = await resolvePartyRoleSourceId(shop.shopDb, { id: p1.partyId, role: 'Supplier' });
    assert.equal(missingRole.status, 'not-found');

    const supMissing = await postOwnerSupplierSplitPayment(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: { supplierId: p1.partyId, payments: [{ method: 'Cash', amount: 100 }] },
    });
    assert.equal(supMissing.status, 'not-found');

    // Inactive Customer role -> conflict (409)
    shop.sqlite
      .prepare(`UPDATE owner_customer_master SET status='Inactive' WHERE customer_id=?`)
      .run(p1.sourceIds.Customer);
    const inactiveRole = await resolvePartyRoleSourceId(shop.shopDb, { id: p1.partyId, role: 'Customer' });
    assert.equal(inactiveRole.status, 'conflict');
    assert.equal(inactiveRole.code, 'PARTY_ROLE_INACTIVE');

    // Ambiguous 2+ distinct active FINP- links on the same PTY- when querying generic Finance role -> conflict (409)
    const p2 = await createOwnerParty(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      input: {
        operationId: crypto.randomUUID(),
        displayName: 'Ambiguous Finance Party',
        phone: '01711000304',
        roles: ['Lender'],
      },
    });
    assert.equal(p2.status, 'created');
    // Seed a second distinct active FINP- linked as Borrower on the same PTY-
    shop.sqlite
      .prepare(
        `INSERT INTO owner_finance_persons(person_id, person_name, roles_json, phone, description, status, created_at_ms)
         VALUES ('FINP-AMB002', 'Ambiguous Finance Party', '["Borrower"]', '01711000304', '', 'Active', ?)`,
      )
      .run(Date.now());
    shop.sqlite
      .prepare(
        `INSERT INTO party_roles(party_id, role, status, created_at) VALUES (?, 'Borrower', 'ACTIVE', ?)`,
      )
      .run(p2.partyId, new Date().toISOString());
    shop.sqlite
      .prepare(
        `INSERT INTO owner_party_role_links(party_id, role, source_id, created_at_ms)
         VALUES (?, 'Borrower', 'FINP-AMB002', ?)`,
      )
      .run(p2.partyId, Date.now());

    const ambiguous = await resolvePartyRoleSourceId(shop.shopDb, { id: p2.partyId, role: 'Finance' });
    assert.equal(ambiguous.status, 'conflict');
    assert.equal(ambiguous.code, 'PARTY_ROLE_LINK_AMBIGUOUS');
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR3-P04: Duplicate normalized phone blocks with 409 PARTY_DUPLICATE_PHONE_EXISTS, allows confirmed role attach, and allows multiple blank phones', async () => {
  const shop = await openPartyShop();
  try {
    // 1. Create initial Customer with phone 01711-223344
    const first = await createOwnerParty(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      input: {
        operationId: crypto.randomUUID(),
        displayName: 'Karim Traders',
        phone: '01711-223344',
        roles: ['Customer'],
      },
    });
    assert.equal(first.status, 'created');

    // 2. Creating a second party with +880 1711 223344 (same normalized phone) MUST block with 409 PARTY_DUPLICATE_PHONE_EXISTS
    const dup = await createOwnerParty(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      input: {
        operationId: crypto.randomUUID(),
        displayName: 'Karim Suppliers',
        phone: '+880 1711 223344',
        roles: ['Supplier'],
      },
    });
    assert.equal(dup.status, 'conflict');
    assert.equal(dup.code, 'PARTY_DUPLICATE_PHONE_EXISTS');
    assert.equal(dup.existingPartyId, first.partyId);
    assert.equal(dup.displayName, 'Karim Traders');
    assert.deepEqual(dup.roles, ['Customer']);

    // Verify ZERO silent merge and ZERO second party created
    const partyCountBefore = shop.sqlite.prepare(`SELECT COUNT(*) AS n FROM parties WHERE status='ACTIVE'`).get().n;
    assert.equal(partyCountBefore, 1);

    // 3. Explicit confirmed role attachment attaches Supplier to first.partyId without creating a duplicate party
    const attached = await createOwnerParty(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      input: {
        operationId: crypto.randomUUID(),
        displayName: 'Karim Traders',
        phone: '+880 1711 223344',
        roles: ['Supplier'],
        confirmAttachToPartyId: first.partyId,
      },
    });
    assert.equal(attached.status, 'updated');
    assert.equal(attached.attached, true);
    assert.equal(attached.partyId, first.partyId);
    assert.ok(attached.roles.includes('Customer'));
    assert.ok(attached.roles.includes('Supplier'));
    assert.ok(attached.sourceIds.Supplier);
    assert.equal(shop.sqlite.prepare(`SELECT COUNT(*) AS n FROM parties WHERE status='ACTIVE'`).get().n, 1);

    // 4. Multiple blank-phone parties are allowed cleanly
    const blank1 = await createOwnerParty(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      input: {
        operationId: crypto.randomUUID(),
        displayName: 'Walk-in Buyer One',
        phone: '',
        roles: ['Customer'],
      },
    });
    const blank2 = await createOwnerParty(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      input: {
        operationId: crypto.randomUUID(),
        displayName: 'Walk-in Buyer Two',
        phone: '   ',
        roles: ['Customer'],
      },
    });
    assert.equal(blank1.status, 'created');
    assert.equal(blank2.status, 'created');
    assert.notEqual(blank1.partyId, blank2.partyId);
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR3-P05: Flexible split Customer & Supplier advance refunds across Cash + active Bank/MFS legs regardless of original receipt method', async () => {
  const shop = await openPartyShop({ openingCashPaisa: 3_000_000 }); // 30,000 Tk Cash
  try {
    const dbbl = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'DBBL Main', bankName: 'DBBL', accountType: 'Bank', openingBalance: 20000 },
    });
    const bkash = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'bKash Biz', bankName: 'bKash', accountType: 'MFS', openingBalance: 10000 },
    });
    assert.equal(dbbl.status, 'created');
    assert.equal(bkash.status, 'created');

    const party = await createOwnerParty(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      input: {
        operationId: crypto.randomUUID(),
        displayName: 'Split Refund Partner',
        phone: '01711000505',
        roles: ['Customer', 'Supplier'],
      },
    });
    assert.equal(party.status, 'created');

    // A. Customer originally paid 5,000 Tk advance via Cash; now refund 3,000 Tk split: 1,000 Cash + 2,000 bKash
    const cusAdv = await postOwnerCustomerSplitPayment(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        customerId: party.partyId,
        payments: [{ method: 'Cash', amount: 5000 }],
        keepExcessAsAdvance: true,
      },
    });
    assert.equal(cusAdv.status, 'created');

    const cusSplitRefund = await refundOwnerCustomerAdvance(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      customerId: party.partyId,
      payments: [
        { method: 'Cash', amount: 1000 },
        { method: 'Mobile Banking', bankAccountId: bkash.id, amount: 2000 },
      ],
      note: 'Split refund Cash + bKash',
    });
    assert.equal(cusSplitRefund.status, 'created');
    assert.equal(cusSplitRefund.amount, 3000);

    // bKash decreased by 2,000 (10,000 -> 8,000)
    assert.equal(
      shop.sqlite.prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`).get(bkash.id)
        .current_balance_paisa,
      800000,
    );

    // Attempting to refund more than remaining 2,000 advance -> conflict (409)
    const cusOver = await refundOwnerCustomerAdvance(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      customerId: party.partyId,
      payments: [{ method: 'Cash', amount: 2500 }],
    });
    assert.equal(cusOver.status, 'conflict');

    // B. Supplier originally paid 6,000 Tk advance via DBBL; now supplier refunds 4,500 Tk split: 1,500 Cash + 3,000 bKash
    const supAdv = await postOwnerSupplierSplitPayment(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        supplierId: party.partyId,
        payments: [{ method: 'Bank', bankAccountId: dbbl.id, amount: 6000 }],
        keepExcessAsAdvance: true,
      },
    });
    assert.equal(supAdv.status, 'created');
    // DBBL: 20,000 - 6,000 = 14,000
    assert.equal(
      shop.sqlite.prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`).get(dbbl.id)
        .current_balance_paisa,
      1400000,
    );

    const supSplitRefund = await refundOwnerSupplierAdvance(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        supplierId: party.partyId,
        payments: [
          { method: 'Cash', amount: 1500 },
          { method: 'Mobile Banking', bankAccountId: bkash.id, amount: 3000 },
        ],
        note: 'Supplier refunded excess via Cash + bKash',
      },
    });
    assert.equal(supSplitRefund.status, 'created');
    assert.equal(supSplitRefund.amount, 4500);

    // bKash increased by 3,000 (8,000 -> 11,000)
    assert.equal(
      shop.sqlite.prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`).get(bkash.id)
        .current_balance_paisa,
      1100000,
    );

    // Attempting to refund more than remaining 1,500 supplier advance -> conflict (409)
    const supOver = await refundOwnerSupplierAdvance(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        supplierId: party.partyId,
        payments: [{ method: 'Cash', amount: 2000 }],
      },
    });
    assert.equal(supOver.status, 'conflict');
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR3-P06: Single PTY- with all 7 roles preserves independent gross balances with zero cross-role auto-netting (ADR-007)', async () => {
  const shop = await openPartyShop({ openingCashPaisa: 10_000_000 });
  try {
    const created = await createOwnerParty(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      input: {
        operationId: crypto.randomUUID(),
        displayName: 'All Seven Roles Corp',
        phone: '01711000606',
        roles: ['Customer', 'Supplier', 'Vendor', 'Owner', 'Lender', 'Borrower', 'Payee'],
      },
    });
    assert.equal(created.status, 'created');
    const ptyId = created.partyId;
    const s = created.sourceIds;

    // 1. Customer owes us 5,000 (seed debit in owner_customer_ledger)
    shop.sqlite
      .prepare(
        `INSERT INTO owner_customer_ledger(entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa, discount_paisa, payment_method, bank_account_id, invoice_id, notes_text, status, actor_id, created_at_ms)
         VALUES ('CSL-7R-1', ?, '2026-12-30', 'Sale', 500000, 0, 0, '', '', 'INV-7R-1', 'Credit sale', 'Active', 'google:owner-test', ?)`,
      )
      .run(s.Customer, Date.now());

    // 2. We owe Supplier 3,000
    shop.sqlite
      .prepare(`UPDATE owner_supplier_master SET current_due_paisa=300000 WHERE supplier_id=?`)
      .run(s.Supplier);

    // 3. Vendor has BOTH gross payable 1,200 AND gross receivable 800
    shop.sqlite
      .prepare(`UPDATE owner_vendors SET payable_paisa=120000, receivable_paisa=80000 WHERE vendor_id=?`)
      .run(s.Vendor);

    // 4. Owner invests 10,000 capital (via PTY- ID)
    assert.equal(
      (
        await addOwnerFinanceTransaction(shop.scope, {
          token: shop.token,
          ownerSubject: shop.ownerSubject,
          payload: { personId: ptyId, roleType: 'Owner', type: 'Owner Investment', amount: 10000, paymentMethod: 'Cash' },
        })
      ).status,
      'created',
    );

    // 5. Lender gives us 4,000 loan (via PTY- ID)
    assert.equal(
      (
        await addOwnerFinanceTransaction(shop.scope, {
          token: shop.token,
          ownerSubject: shop.ownerSubject,
          payload: { personId: ptyId, roleType: 'Lender', type: 'Loan Received', amount: 4000, paymentMethod: 'Cash' },
        })
      ).status,
      'created',
    );

    // 6. Borrower takes 2,500 loan from us (via PTY- ID)
    assert.equal(
      (
        await addOwnerFinanceTransaction(shop.scope, {
          token: shop.token,
          ownerSubject: shop.ownerSubject,
          payload: { personId: ptyId, roleType: 'Borrower', type: 'Borrower Loan', amount: 2500, paymentMethod: 'Cash' },
        })
      ).status,
      'created',
    );

    // 7. Payee expense 700 (via PTY- ID)
    assert.equal(
      (
        await addOwnerExpense(shop.scope, {
          token: shop.token,
          ownerSubject: shop.ownerSubject,
          payload: { categoryName: 'Utilities', payeeId: ptyId, payeeName: 'All Seven Roles Corp', amount: 700, paymentMethod: 'Cash' },
        })
      ).status,
      'created',
    );

    const detail = await readOwnerPartyDetail(shop.shopDb, ptyId);
    assert.ok(detail);
    assert.equal(detail.roles.length, 7);
    assert.equal(Object.keys(detail.sourceIds).length, 7);

    const byRole = new Map(detail.roleBalances.map((r) => [r.role, r]));
    // Gross non-netting assertions for every role
    assert.deepEqual(byRole.get('Customer'), { role: 'Customer', receivablePaisa: 500000, payablePaisa: 0 });
    assert.deepEqual(byRole.get('Supplier'), { role: 'Supplier', receivablePaisa: 0, payablePaisa: 300000 });
    assert.deepEqual(byRole.get('Vendor'), { role: 'Vendor', receivablePaisa: 80000, payablePaisa: 120000 });
    assert.deepEqual(byRole.get('Owner'), { role: 'Owner', receivablePaisa: 0, payablePaisa: 1000000 });
    assert.deepEqual(byRole.get('Lender'), { role: 'Lender', receivablePaisa: 0, payablePaisa: 400000 });
    assert.deepEqual(byRole.get('Borrower'), { role: 'Borrower', receivablePaisa: 250000, payablePaisa: 0 });

    // Default combined balance includes ONLY the 5 trading/debt roles (excludes Owner equity & Payee)
    const combined = computePartyCombinedBalance(detail.roleBalances, null);
    assert.equal(combined.selectedRoles.includes('Owner'), false);
    assert.equal(combined.selectedRoles.includes('Payee'), false);
    // Receivables (5 trading roles): Customer 5000 + Vendor 800 + Borrower 2500 = 8300 (830,000 paisa)
    // Payables (5 trading roles): Supplier 3000 + Vendor 1200 + Lender 4000 = 8200 (820,000 paisa)
    assert.equal(combined.totalReceivablePaisa, 830000);
    assert.equal(combined.totalPayablePaisa, 820000);

    // Combined ledger reads cleanly for this 7-role PTY-
    const ledger = await readOwnerPartyCombinedLedger(shop.shopDb, ptyId);
    assert.ok(ledger);
    assert.equal(ledger.partyId, ptyId);
    assert.equal(ledger.roles.length, 7);
  } finally {
    shop.sqlite.close();
  }
});
