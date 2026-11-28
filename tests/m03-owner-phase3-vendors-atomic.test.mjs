import test from 'node:test';
import assert from 'node:assert/strict';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import {
  addOwnerBankAccount,
  setOwnerBankAccountStatus,
  readOwnerUnifiedCashBook,
} from '../src/db/m03-owner-bank-cash.js';
import {
  readOwnerCashSession,
  closeOwnerCashSession,
} from '../src/db/m03-owner-mvp-purchase.js';
import {
  readOwnerVendorsBootstrap,
  addOwnerVendor,
  readOwnerVendorDetail,
  recordOwnerVendorEntry,
} from '../src/db/m03-owner-staff-vendors.js';
import { registerOwnerStaffVendorsRoutes } from '../src/modules/m04-owner-staff-vendors-routes.js';

test('PR 3.4 RED/GREEN: readOwnerVendorsBootstrap loads active bankAccounts and products with stock', async () => {
  const h = await openRealOwnerShopDb();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag' });
    h.seedSupplier();
    const cs = h.seedOpenCashSession();
    h.seedCreditPurchase({ cashSequence: cs });

    const b1 = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Vendor DBBL', bankName: 'DBBL', accountType: 'Bank', openingBalance: '10000' },
    });
    const bClosed = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Closed Bank', bankName: 'Old', accountType: 'Bank', openingBalance: '500' },
    });
    await setOwnerBankAccountStatus(h.scope, { token: h.token, bankAccountId: bClosed.id, status: 'Inactive' });
    await addOwnerVendor(h.scope, { token: h.token, payload: { name: 'Alpha Consignment' } });

    const boot = await readOwnerVendorsBootstrap(h.shopDb);
    assert.equal(boot.vendors.length, 1);
    assert.equal(boot.bankAccounts.length, 1);
    assert.equal(boot.bankAccounts[0].id, b1.id);
    assert.equal(boot.products.length, 1);
    assert.equal(boot.products[0].id, 'PRD-000001');
    assert.equal(boot.products[0].stock, 10);
    h.assertIntegrity();
  } finally { h.close(); }
});

test('PR 3.4 RED/GREEN: Vendor Pay (Cash & Bank) updates payable_paisa only, enforces session/drawer/bank/non-netting, and reconciles Close Day', async () => {
  const h = await openRealOwnerShopDb();
  try {
    const vnd = await addOwnerVendor(h.scope, { token: h.token, payload: { name: 'Payable Vendor' } });
    // Seed independent gross balances: payable=1000.00, receivable=600.00 (never netted!).
    h.sqlite.prepare(`UPDATE owner_vendors SET payable_paisa=100000, receivable_paisa=60000 WHERE vendor_id=?`).run(vnd.id);

    const bActive = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Main DBBL', bankName: 'DBBL', accountType: 'Bank', openingBalance: '5000' },
    });
    const bClosed = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Closed Bank', bankName: 'Old', accountType: 'Bank', openingBalance: '1000' },
    });
    await setOwnerBankAccountStatus(h.scope, { token: h.token, bankAccountId: bClosed.id, status: 'Inactive' });

    // Cash Vendor Pay without Open Cash Session -> session-required, zero writes.
    const noSess = await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: vnd.id,
      entryType: 'Vendor Pay', amount: '200', method: 'Cash', entryDate: '2026-11-28',
    });
    assert.equal(noSess.status, 'session-required');
    assert.equal(h.sqlite.prepare(`SELECT COUNT(*) AS n FROM owner_vendor_ledger`).get().n, 0);

    // Open session with 0 drawer -> Cash Vendor Pay rolls back with insufficient-drawer.
    h.seedProduct();
    h.seedSupplier();
    const cs = h.seedOpenCashSession();
    const noFunds = await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: vnd.id,
      entryType: 'Vendor Pay', amount: '200', method: 'Cash', entryDate: '2026-11-28',
    });
    assert.equal(noFunds.status, 'insufficient-drawer');
    assert.equal(h.sqlite.prepare(`SELECT payable_paisa FROM owner_vendors WHERE vendor_id=?`).get(vnd.id).payable_paisa, 100000);
    assert.equal(h.sqlite.prepare(`SELECT COUNT(*) AS n FROM owner_vendor_ledger`).get().n, 0);

    // Fund drawer via Cash Sale (2 * 520 = 1040.00).
    h.seedCreditPurchase({ cashSequence: cs });
    h.seedCashSale({ cashSequence: cs, lotSequence: 1 });

    // Overpaying payable (1100 > 1000) fails with conflict and zero writes.
    const overPay = await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: vnd.id,
      entryType: 'Vendor Pay', amount: '1100', method: 'Cash', entryDate: '2026-11-28',
    });
    assert.equal(overPay.status, 'conflict');

    // Valid Cash Vendor Pay of 400.00 -> payable 1000 -> 600, receivable stays 600, Cash Book debit 400.
    const cashPay = await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: vnd.id,
      entryType: 'Vendor Pay', amount: '400', method: 'Cash', note: 'Cash settlement', entryDate: '2026-11-28',
    });
    assert.equal(cashPay.status, 'created');
    const vAfterCash = await readOwnerVendorDetail(h.shopDb, vnd.id);
    assert.equal(vAfterCash.vendor.Payable, 600);
    assert.equal(vAfterCash.vendor.Receivable, 600);

    const cb = await readOwnerUnifiedCashBook(h.shopDb, { sessionSequence: cs });
    assert.equal(cb.entries.length, 1);
    assert.equal(cb.entries[0].sourceModule, 'Vendor Pay');
    assert.equal(cb.outPaisa, 40000);
    assert.equal((await readOwnerCashSession(h.shopDb)).expectedCash, 640); // 1040 - 400

    // Inactive Bank fails closed with conflict and zero balance drift.
    const badBank = await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: vnd.id,
      entryType: 'Vendor Pay', amount: '100', method: 'Bank', bankAccountId: bClosed.id, entryDate: '2026-11-28',
    });
    assert.equal(badBank.status, 'conflict');

    // Active Mobile Banking Vendor Pay of 250.00 -> payable 600 -> 350, DBBL 5000 -> 4750.
    const bankPay = await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: vnd.id,
      entryType: 'Vendor Pay', amount: '250', method: 'Mobile Banking', bankAccountId: bActive.id, entryDate: '2026-11-28',
    });
    assert.equal(bankPay.status, 'created');
    assert.equal(h.sqlite.prepare(`SELECT payable_paisa, receivable_paisa FROM owner_vendors WHERE vendor_id=?`).get(vnd.id).payable_paisa, 35000);
    assert.equal(h.sqlite.prepare(`SELECT payable_paisa, receivable_paisa FROM owner_vendors WHERE vendor_id=?`).get(vnd.id).receivable_paisa, 60000);
    assert.equal(h.sqlite.prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`).get(bActive.id).current_balance_paisa, 475000);

    // Close Day reconciles exactly at 640.00 with 0 variance.
    const closed = await closeOwnerCashSession(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      operationId: '34343434-3434-4343-8343-343434343434',
      countedCash: '640', notes: 'Balanced with Vendor Pay',
    });
    assert.equal(closed.status, 'closed');
    assert.equal(closed.variance, 0);
    h.assertIntegrity();
  } finally { h.close(); }
});

test('PR 3.4 RED/GREEN: Vendor Return deducts multi-line stock atomically, decreases payable_paisa only, and rolls back if any line lacks stock', async () => {
  const h = await openRealOwnerShopDb();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    h.seedProduct({ productId: 'PRD-000002', name: 'Rod', unit: 'Kg' });
    h.seedSupplier();
    const cs = h.seedOpenCashSession();
    h.seedCreditPurchase({
      cashSequence: cs,
      items: [
        { productId: 'PRD-000001', productName: 'Cement', unit: 'Bag', qtyMicro: 10_000_000, unitPricePaisa: 45000, sellPricePaisa: 52000, unitRevision: 0 },
        { productId: 'PRD-000002', productName: 'Rod', unit: 'Kg', qtyMicro: 3_000_000, unitPricePaisa: 10000, sellPricePaisa: 12000, unitRevision: 0 },
      ],
    });
    const vnd = await addOwnerVendor(h.scope, { token: h.token, payload: { name: 'Return Vendor' } });
    h.sqlite.prepare(`UPDATE owner_vendors SET payable_paisa=200000, receivable_paisa=50000 WHERE vendor_id=?`).run(vnd.id);

    // Duplicate productId line -> invalid.
    const dup = await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: vnd.id,
      entryType: 'Vendor Return',
      items: [
        { productId: 'PRD-000001', quantity: 1, unitCost: 450 },
        { productId: 'PRD-000001', quantity: 1, unitCost: 450 },
      ],
      entryDate: '2026-11-28',
    });
    assert.equal(dup.status, 'invalid');

    // Line 2 requests 5 Kg of Rod when only 3 Kg available -> conflict, and line 1 Cement MUST stay at 10!
    const underflow = await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: vnd.id,
      entryType: 'Vendor Return',
      items: [
        { productId: 'PRD-000001', quantity: 2, unitCost: 450 },
        { productId: 'PRD-000002', quantity: 5, unitCost: 100 },
      ],
      entryDate: '2026-11-28',
    });
    assert.equal(underflow.status, 'conflict');
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'`).get().quantity_micro, 10_000_000);
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000002'`).get().quantity_micro, 3_000_000);
    assert.equal(h.sqlite.prepare(`SELECT payable_paisa FROM owner_vendors WHERE vendor_id=?`).get(vnd.id).payable_paisa, 200000);
    assert.equal(h.sqlite.prepare(`SELECT COUNT(*) AS n FROM owner_vendor_ledger`).get().n, 0);

    // Valid multi-line return: 2*450 + 2*100 = 1100.00 -> payable 2000 -> 900, receivable stays 500, Cement 10->8, Rod 3->1.
    const ok = await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: vnd.id,
      entryType: 'Vendor Return',
      items: [
        { productId: 'PRD-000001', quantity: 2, unitCost: 450 },
        { productId: 'PRD-000002', quantity: 2, unitCost: 100 },
      ],
      entryDate: '2026-11-28',
    });
    assert.equal(ok.status, 'created');
    assert.equal(ok.amount, 1100);
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'`).get().quantity_micro, 8_000_000);
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000002'`).get().quantity_micro, 1_000_000);
    const vRow = h.sqlite.prepare(`SELECT payable_paisa, receivable_paisa FROM owner_vendors WHERE vendor_id=?`).get(vnd.id);
    assert.equal(vRow.payable_paisa, 90000);
    assert.equal(vRow.receivable_paisa, 50000);
    h.assertIntegrity();
  } finally { h.close(); }
});

test('PR 3.4 RED/GREEN: Receivable side (Vendor Issue, Vendor Receipt Cash/Bank, Vendor Return Received) and HTTP 409 route mapping', async () => {
  const h = await openRealOwnerShopDb();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    h.seedSupplier();
    const cs = h.seedOpenCashSession();
    h.seedCreditPurchase({ cashSequence: cs }); // 10 bags @ 450
    const b1 = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Receipt Bank', bankName: 'DBBL', accountType: 'Bank', openingBalance: '2000' },
    });
    const vnd = await addOwnerVendor(h.scope, { token: h.token, payload: { name: 'Receivable Vendor' } });
    // Independent payable=700.00 must remain untouched across all Receivable operations!
    h.sqlite.prepare(`UPDATE owner_vendors SET payable_paisa=70000 WHERE vendor_id=?`).run(vnd.id);

    // Issue 20 bags when only 10 available -> conflict, 0 stock & 0 receivable drift.
    const overIssue = await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: vnd.id,
      entryType: 'Vendor Issue',
      items: [{ productId: 'PRD-000001', quantity: 20, unitValue: 500 }],
      entryDate: '2026-11-28',
    });
    assert.equal(overIssue.status, 'conflict');
    assert.equal(h.sqlite.prepare(`SELECT receivable_paisa FROM owner_vendors WHERE vendor_id=?`).get(vnd.id).receivable_paisa, 0);

    // Valid Issue: 4 bags * 500 = 2000.00 -> stock 10->6, receivable 0->2000, payable stays 700.
    const issue = await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: vnd.id,
      entryType: 'Vendor Issue',
      items: [{ productId: 'PRD-000001', quantity: 4, unitValue: 500 }],
      entryDate: '2026-11-28',
    });
    assert.equal(issue.status, 'created');
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'`).get().quantity_micro, 6_000_000);
    assert.equal(h.sqlite.prepare(`SELECT receivable_paisa FROM owner_vendors WHERE vendor_id=?`).get(vnd.id).receivable_paisa, 200000);
    assert.equal(h.sqlite.prepare(`SELECT payable_paisa FROM owner_vendors WHERE vendor_id=?`).get(vnd.id).payable_paisa, 70000);

    // Vendor Receipt Cash 600.00 -> receivable 2000->1400, Cash Book +600.00.
    const cashRcpt = await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: vnd.id,
      entryType: 'Vendor Receipt', amount: '600', method: 'Cash', entryDate: '2026-11-28',
    });
    assert.equal(cashRcpt.status, 'created');
    assert.equal((await readOwnerCashSession(h.shopDb)).expectedCash, 600);
    assert.equal(h.sqlite.prepare(`SELECT receivable_paisa FROM owner_vendors WHERE vendor_id=?`).get(vnd.id).receivable_paisa, 140000);

    // Vendor Receipt Bank 400.00 -> receivable 1400->1000, Bank 2000->2400.
    const bankRcpt = await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: vnd.id,
      entryType: 'Vendor Receipt', amount: '400', method: 'Bank', bankAccountId: b1.id, entryDate: '2026-11-28',
    });
    assert.equal(bankRcpt.status, 'created');
    assert.equal(h.sqlite.prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`).get(b1.id).current_balance_paisa, 240000);
    assert.equal(h.sqlite.prepare(`SELECT receivable_paisa FROM owner_vendors WHERE vendor_id=?`).get(vnd.id).receivable_paisa, 100000);

    // Vendor Return Received: 2 bags * 500 = 1000.00 -> stock 6->8, receivable 1000->0, payable STILL 700.
    const retRec = await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: vnd.id,
      entryType: 'Vendor Return Received',
      items: [{ productId: 'PRD-000001', quantity: 2, unitValue: 500 }],
      entryDate: '2026-11-28',
    });
    assert.equal(retRec.status, 'created');
    assert.equal(h.sqlite.prepare(`SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'`).get().quantity_micro, 8_000_000);
    const vFinal = h.sqlite.prepare(`SELECT payable_paisa, receivable_paisa FROM owner_vendors WHERE vendor_id=?`).get(vnd.id);
    assert.equal(vFinal.receivable_paisa, 0);
    assert.equal(vFinal.payable_paisa, 70000);

    // Exceeding receivable (0) -> conflict.
    const overRcpt = await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: vnd.id,
      entryType: 'Vendor Receipt', amount: '10', method: 'Cash', entryDate: '2026-11-28',
    });
    assert.equal(overRcpt.status, 'conflict');

    // HTTP route maps insufficient-drawer (paying 700 when drawer only has 600) to 409 + structured code.
    const routes = new Map();
    const app = {
      get(path, ...handlers) { routes.set('GET ' + path, handlers); },
      post(path, ...handlers) { routes.set('POST ' + path, handlers); },
    };
    const env = { OWNER_STAFF_VENDORS_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' };
    registerOwnerStaffVendorsRoutes(app, {
      protectLogin: async (c, next) => { c.env = env; return next(); },
      limitBody: async (_c, next) => next(),
      currentOwnerContext: async () => ({ token: h.token, ownerSubject: h.ownerSubject, scope: h.scope }),
    });
    const invoke = async (method, path, body) => {
      const handlers = routes.get(method + ' ' + path);
      const c = {
        env,
        req: {
          header: n => (n.toLowerCase() === 'content-type' ? 'application/json' : undefined),
          param: () => '',
          json: async () => body,
        },
        json: (payload, status = 200) => ({ status, body: payload }),
        notFound: () => ({ status: 404, body: null }),
      };
      let i = 0;
      const next = async () => (handlers[i] ? handlers[i++](c, next) : undefined);
      return next();
    };
    const overDrawer = await invoke('POST', '/api/owner/vendors/pay', {
      vendorId: vnd.id, amount: '700', method: 'Cash', entryDate: '2026-11-28',
    });
    assert.equal(overDrawer.status, 409);
    assert.equal(overDrawer.body.code, 'insufficient-drawer');
    h.assertIntegrity();
  } finally { h.close(); }
});
