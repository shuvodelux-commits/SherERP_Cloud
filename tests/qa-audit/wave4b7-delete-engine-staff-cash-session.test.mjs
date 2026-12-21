/**
 * Wave 4B-7 Regression Suite — DeleteEngine parity:
 * 1. `Require Cash Session = false` allows editing & deleting Cash Expenses, Finance,
 *    Customer Payments, and Vendor entries via DeleteEngine without an open Cash Session.
 * 2. Authorized Staff SQL sessions (`resolveOwnerOrStaffAuthContext`) can delete/edit
 *    records via DeleteEngine instead of receiving SQL-time 403 `denied`.
 * 3. `deleteOwnerRecord(moduleKey: 'supplier')` blocks deleting a Supplier with posted V2 purchases.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openRealOwnerShopDb } from '../fixtures/m03-owner-real-sqlite-harness.mjs';
import { hashOpaqueSessionToken } from '../../src/auth/session-token.ts';
import { updateOwnerSettings } from '../../src/db/m03-owner-settings.js';
import {
  addOwnerExpenseCategory,
  addOwnerExpense,
  addOwnerFinancePerson,
  addOwnerFinanceTransaction,
} from '../../src/db/m03-owner-expense-finance.js';
import { receiveOwnerCustomerPayment } from '../../src/db/m03-owner-party-counter.js';
import {
  addOwnerVendor,
  recordOwnerVendorEntry,
  addOwnerRole,
  createOwnerUser,
} from '../../src/db/m03-owner-staff-vendors.js';
import { postOwnerFullPurchaseV2 } from '../../src/db/m03-owner-full-transactions-v2.js';
import {
  updateOwnerEditableRecord,
  deleteOwnerRecord,
} from '../../src/db/m03-owner-delete-engine.js';

const EXTRA_MIGRATIONS = [
  'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql',
  'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
  'staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql',
  'staging-migrations/shop-owner-write/0038_owner_v2_stock_lots.sql',
];

async function openFullShop() {
  const h = await openRealOwnerShopDb({ includeExpenseCategories: true });
  for (const file of EXTRA_MIGRATIONS) {
    h.sqlite.exec(readFileSync(file, 'utf8'));
  }
  return h;
}

test('Wave 4B-7: DeleteEngine honors Require Cash Session = false across Cash edits & deletes, supports Staff SQL write auth, and guards V2 supplier deletes', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag' });
    const supId = h.seedSupplier({ name: 'V2 Guard Supplier' });
    const cusId = h.seedCustomer({ name: 'Freedom Cus', phone: '01780001122' });
    await addOwnerExpenseCategory(h.scope, { token: h.token, payload: { name: 'Tea' } });
    const ownP = await addOwnerFinancePerson(h.scope, { token: h.token, payload: { name: 'Owner', roles: ['Owner'] } });
    const vnd = await addOwnerVendor(h.scope, { token: h.token, payload: { name: 'Vnd', phone: '01780003344' } });
    h.sqlite.prepare('UPDATE owner_vendors SET payable_paisa=100000 WHERE vendor_id=?').run(vnd.id);

    // Enable freedom mode (no open Cash Session)
    assert.equal((await updateOwnerSettings(h.scope, {
      token: h.token,
      payload: { 'Require Cash Session': false },
    })).status, 'saved');

    const exp = await addOwnerExpense(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { category: 'Tea', amount: '100', paymentMethod: 'Cash', date: '2026-11-28' },
    });
    const fin = await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: ownP.id, roleType: 'Owner', type: 'Owner Investment', amount: '1000', paymentMethod: 'Cash', date: '2026-11-28' },
    });
    const cpy = await receiveOwnerCustomerPayment(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      customerId: cusId, amount: '500', method: 'Cash', payDate: '2026-11-28',
    });
    const vpay = await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      vendorId: vnd.id, entryType: 'Vendor Pay', amount: '300', method: 'Cash', entryDate: '2026-11-28',
    });
    assert.equal(exp.status, 'created');
    assert.equal(fin.status, 'created');
    assert.equal(cpy.status, 'created');
    assert.equal(vpay.status, 'created');

    // 1. Edit Cash Customer Payment, Finance & Vendor Pay via DeleteEngine without an open Cash Session
    assert.equal((await updateOwnerEditableRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      kind: 'customer-payment', recordId: cpy.entryId,
      payload: { amount: '600', method: 'Cash', reason: 'Fix amount' },
    })).status, 'updated');
    assert.equal((await updateOwnerEditableRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      kind: 'finance-transaction', recordId: fin.financeId,
      payload: { amount: '1200', paymentMethod: 'Cash', reason: 'Fix finance' },
    })).status, 'updated');
    assert.equal((await updateOwnerEditableRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      kind: 'vendor-payment', recordId: vpay.entryId,
      payload: { amount: '350', method: 'Cash', reason: 'Fix vendor pay' },
    })).status, 'updated');

    // 2. Delete Cash Expense, Finance, Customer Payment & Vendor Pay via DeleteEngine without an open Cash Session
    assert.equal((await deleteOwnerRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      moduleKey: 'expense', recordId: exp.expenseId, reason: 'Delete without session',
    })).status, 'deleted');
    assert.equal((await deleteOwnerRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      moduleKey: 'finance', recordId: fin.financeId, reason: 'Delete without session',
    })).status, 'deleted');
    assert.equal((await deleteOwnerRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      moduleKey: 'customer-payment', recordId: cpy.entryId, reason: 'Delete without session',
    })).status, 'deleted');
    assert.equal((await deleteOwnerRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      moduleKey: 'vendor-payment', recordId: vpay.entryId, reason: 'Delete without session',
    })).status, 'deleted');

    // 3. Authorized Staff SQL write session can delete an expense via DeleteEngine (no SQL 403)
    const exp2 = await addOwnerExpense(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { category: 'Tea', amount: '75', paymentMethod: 'Cash', date: '2026-11-28' },
    });
    assert.equal(exp2.status, 'created');
    const cashierRole = await addOwnerRole(h.scope, {
      token: h.token,
      payload: {
        name: 'Cashier',
        permissions: { expenses: { view: true, add: true, edit: true, delete: 'unlimited' } },
      },
    });
    assert.equal(cashierRole.status, 'created');
    const staffUser = await createOwnerUser(h.scope, {
      token: h.token,
      payload: { name: 'Cashier One', mobile: '01799001122', role: 'Cashier', password: 'StrongPassword123!' },
    });
    assert.equal(staffUser.status, 'created');
    const staffToken = 'b'.repeat(64);
    const staffTokenHash = await hashOpaqueSessionToken(staffToken);
    assert.ok(staffTokenHash);
    const now = Date.now();
    h.sqlite.prepare(`
      INSERT INTO owner_staff_sessions(
        token_hash, shop_id, user_id, user_auth_version, role_name,
        created_at_ms, last_activity_at_ms, expires_at_ms
      )
      VALUES(?, ?, ?, 1, ?, ?, ?, ?)
    `).run(staffTokenHash, h.scope.shopId, staffUser.id, 'Cashier', now, now, now + 3_600_000);
    const staffScope = {
      ...h.scope,
      isStaff: true,
    };
    const staffDel = await deleteOwnerRecord(staffScope, {
      token: staffToken,
      ownerSubject: staffUser.id,
      moduleKey: 'expense',
      recordId: exp2.expenseId,
      reason: 'Staff authorized delete',
    });
    assert.equal(staffDel.status, 'deleted', `Authorized staff delete via DeleteEngine failed: ${staffDel.status}`);

    // 4. DeleteEngine supplier delete blocks deleting a Supplier with a paid (0-due) V2 Purchase
    const pur = await postOwnerFullPurchaseV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4b7-sup-pur',
        date: '2026-11-28',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 2, unitCost: 400 }],
        paid: 800,
        paymentMethod: 'Cash',
      },
    });
    assert.equal(pur.status, 'created');
    const supDel = await deleteOwnerRecord(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      moduleKey: 'supplier', recordId: supId, reason: 'Try delete supplier with V2 purchase',
    });
    assert.equal(supDel.status, 'conflict', `Expected conflict deleting supplier with V2 purchase, got ${supDel.status}`);

    h.assertIntegrity();
  } finally {
    h.close();
  }
});
