/**
 * Wave 4B-6 Regression Suite — QA-W4-08: `Require Cash Session` parity across
 * Expenses (`addOwnerExpense`, `updateOwnerExpense`), Finance (`addOwnerFinanceTransaction`),
 * Customer Payments/Refunds (`receiveOwnerCustomerPayment`, `refundOwnerCustomerAdvance`),
 * and Vendors (`recordOwnerVendorEntry`).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openRealOwnerShopDb } from '../fixtures/m03-owner-real-sqlite-harness.mjs';
import { updateOwnerSettings } from '../../src/db/m03-owner-settings.ts';
import {
  addOwnerExpenseCategory,
  addOwnerExpense,
  updateOwnerExpense,
  addOwnerFinancePerson,
  addOwnerFinanceTransaction,
} from '../../src/db/m03-owner-expense-finance.js';
import {
  receiveOwnerCustomerPayment,
  refundOwnerCustomerAdvance,
} from '../../src/db/m03-owner-party-counter.js';
import {
  addOwnerVendor,
  recordOwnerVendorEntry,
} from '../../src/db/m03-owner-staff-vendors.js';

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

test('QA-W4-08: Require Cash Session = false allows Cash Expenses, Finance, Customer Payments/Refunds & Vendor Pay/Receipt without an open Cash Session; true enforces session-required', async () => {
  const h = await openFullShop();
  try {
    const cusId = h.seedCustomer({ name: 'Freedom Customer', phone: '01780001122' });
    await addOwnerExpenseCategory(h.scope, { token: h.token, payload: { name: 'Tea & Snacks' } });
    const ownerP = await addOwnerFinancePerson(h.scope, {
      token: h.token,
      payload: { name: 'Shop Owner', roles: ['Owner'], phone: '01780009999' },
    });
    assert.equal(ownerP.status, 'created');
    const vnd = await addOwnerVendor(h.scope, {
      token: h.token,
      payload: { name: 'Freedom Vendor', phone: '01780007777' },
    });
    assert.equal(vnd.status, 'created');
    h.sqlite.prepare('UPDATE owner_vendors SET payable_paisa=100000, receivable_paisa=100000 WHERE vendor_id=?').run(vnd.id);

    // 1. Require Cash Session = false -> all Cash mutations succeed without an open Cash Session
    assert.equal((await updateOwnerSettings(h.scope, {
      token: h.token,
      payload: { 'Require Cash Session': false },
    })).status, 'saved');

    const exp = await addOwnerExpense(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { category: 'Tea & Snacks', amount: '100', paymentMethod: 'Cash', date: '2026-11-28', notes: 'Tea' },
    });
    assert.equal(exp.status, 'created');

    const expUpd = await updateOwnerExpense(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      expenseId: exp.expenseId,
      payload: { category: 'Tea & Snacks', amount: '150', paymentMethod: 'Cash', notes: 'Tea + Snacks' },
    });
    assert.equal(expUpd.status, 'updated');

    const fin = await addOwnerFinanceTransaction(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { personId: ownerP.id, roleType: 'Owner', type: 'Owner Investment', amount: '1000', paymentMethod: 'Cash', date: '2026-11-28' },
    });
    assert.equal(fin.status, 'created');

    // Receive 500 advance -> Customer Credit = 500 -> refund 200 Cash
    const cusPay = await receiveOwnerCustomerPayment(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      customerId: cusId,
      amount: '500',
      method: 'Cash',
      payDate: '2026-11-28',
    });
    assert.equal(cusPay.status, 'created');

    const cusRef = await refundOwnerCustomerAdvance(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      customerId: cusId,
      amount: '200',
      method: 'Cash',
      payDate: '2026-11-28',
    });
    assert.equal(cusRef.status, 'created');

    const vPay = await recordOwnerVendorEntry(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      vendorId: vnd.id,
      entryType: 'Vendor Pay',
      amount: '300',
      method: 'Cash',
      entryDate: '2026-11-28',
    });
    assert.equal(vPay.status, 'created');

    const vRec = await recordOwnerVendorEntry(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      vendorId: vnd.id,
      entryType: 'Vendor Receipt',
      amount: '250',
      method: 'Cash',
      entryDate: '2026-11-28',
    });
    assert.equal(vRec.status, 'created');

    // 2. Require Cash Session = true -> all Cash mutations fail with session-required when no Cash Session is open
    assert.equal((await updateOwnerSettings(h.scope, {
      token: h.token,
      payload: { 'Require Cash Session': true },
    })).status, 'saved');

    assert.equal((await addOwnerExpense(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { category: 'Tea & Snacks', amount: '50', paymentMethod: 'Cash', date: '2026-11-28' },
    })).status, 'session-required');

    assert.equal((await updateOwnerExpense(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      expenseId: exp.expenseId,
      payload: { category: 'Tea & Snacks', amount: '175', paymentMethod: 'Cash' },
    })).status, 'session-required');

    assert.equal((await addOwnerFinanceTransaction(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { personId: ownerP.id, roleType: 'Owner', type: 'Owner Investment', amount: '500', paymentMethod: 'Cash', date: '2026-11-28' },
    })).status, 'session-required');

    assert.equal((await receiveOwnerCustomerPayment(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      customerId: cusId,
      amount: '100',
      method: 'Cash',
      payDate: '2026-11-28',
    })).status, 'session-required');

    assert.equal((await refundOwnerCustomerAdvance(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      customerId: cusId,
      amount: '50',
      method: 'Cash',
      payDate: '2026-11-28',
    })).status, 'session-required');

    assert.equal((await recordOwnerVendorEntry(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      vendorId: vnd.id,
      entryType: 'Vendor Pay',
      amount: '100',
      method: 'Cash',
      entryDate: '2026-11-28',
    })).status, 'session-required');

    h.assertIntegrity();
  } finally {
    h.close();
  }
});
