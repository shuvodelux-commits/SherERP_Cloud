import test from 'node:test';
import assert from 'node:assert/strict';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import {
  addOwnerRole,
  readOwnerRolesBootstrap,
  readOwnerUsersBootstrap,
} from '../src/db/m03-owner-staff-vendors.js';
import {
  readOwnerCounterBootstrap,
  readOwnerCounterCustomers,
  readOwnerCounterSuppliers,
} from '../src/db/m03-owner-party-counter.js';
import { addOwnerBankAccount } from '../src/db/m03-owner-bank-cash.js';
import {
  addOwnerExpenseCategory,
  addOwnerExpensePayee,
} from '../src/db/m03-owner-expense-finance.js';

test('T20 RED/GREEN: readOwnerRolesBootstrap returns moduleOptions, deleteWindowOptions, and legacy roles.html row keys', async () => {
  const h = await openRealOwnerShopDb();
  try {
    const created = await addOwnerRole(h.scope, {
      token: h.token,
      payload: {
        name: 'Store Manager',
        permissions: {
          pos: { view: true, add: true, edit: false, delete: 'disabled' },
          customers: { view: true, add: true, edit: true, delete: '7' },
          settlementDiscount: { view: false, add: false, edit: true, delete: 'disabled' },
        },
      },
    });
    assert.equal(created.status, 'created');

    const boot = await readOwnerRolesBootstrap(h.shopDb);
    assert.ok(Array.isArray(boot.moduleOptions), 'moduleOptions must be returned for roles.html');
    assert.equal(boot.moduleOptions.length, 21, 'All 21 PERMISSION_MODULES entries must be present');
    assert.ok(boot.moduleOptions.some(m => m.key === 'settlementDiscount' && m.permissionMode === 'editOnly'));
    assert.ok(boot.moduleOptions.some(m => m.key === 'posCost' && m.label === 'POS Purchase Price'));

    assert.ok(Array.isArray(boot.deleteWindowOptions), 'deleteWindowOptions must be returned for roles.html');
    assert.equal(boot.deleteWindowOptions.length, 8);
    assert.ok(boot.deleteWindowOptions.some(o => o.key === 'disabled' && o.label === 'Disabled'));
    assert.ok(boot.deleteWindowOptions.some(o => o.key === 'unlimited' && o.label === 'Unlimited'));

    assert.equal(boot.roles.length, 1);
    const role = boot.roles[0];
    // Existing camelCase contract preserved
    assert.equal(role.id, created.id);
    assert.equal(role.name, 'Store Manager');
    assert.equal(role.status, 'Active');
    assert.equal(role.permissions.pos.view, true);
    // Legacy roles.html display keys present
    assert.equal(role['Role ID'], created.id);
    assert.equal(role['Role Name'], 'Store Manager');
    assert.equal(role['Status'], 'Active');
    assert.equal(typeof role['Permissions'], 'string');
    assert.equal(JSON.parse(role['Permissions']).customers.delete, '7');
    assert.deepEqual(
      role['Allowed Modules'].split(',').sort(),
      ['customers', 'pos', 'settlementDiscount']
    );

    // Users bootstrap still works cleanly and exposes role.name for users.html
    const usersBoot = await readOwnerUsersBootstrap(h.shopDb);
    assert.equal(usersBoot.roles.length, 1);
    assert.equal(usersBoot.roles[0].name, 'Store Manager');

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('T20 RED/GREEN: readOwnerCounterBootstrap returns capabilities, customers, suppliers, paymentAccounts, transferAccounts, expensePaymentMethods, and Dhaka businessDate', async () => {
  const h = await openRealOwnerShopDb();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    const supId = h.seedSupplier({ name: 'Padma Cement' });
    const cusId = h.seedCustomer({ name: 'Rahim Hardware', phone: '01711009988' });
    h.sqlite.prepare(`
      INSERT INTO owner_customer_openings(customer_id, signed_opening_paisa, as_of_date, notes_text, actor_id, updated_at_ms)
      VALUES (?, ?, '2026-11-29', '', 'google:owner-test-1', ?)
    `).run(cusId, 125000, Date.now());
    const cs = h.seedOpenCashSession();
    h.seedCreditPurchase({ supplierId: supId, cashSequence: cs, date: '2026-11-29' });

    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { name: 'DBBL Main', bankName: 'DBBL', accountType: 'Bank', openingBalance: '5000' },
    });
    const mfs = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { name: 'bKash Shop', bankName: 'bKash', accountType: 'Mobile Banking', openingBalance: '2500' },
    });
    const cat = await addOwnerExpenseCategory(h.scope, { token: h.token, payload: { name: 'Transport' } });
    const payee = await addOwnerExpensePayee(h.scope, { token: h.token, payload: { name: 'Rickshaw Van' } });
    assert.equal(bank.status, 'created');
    assert.equal(mfs.status, 'created');
    assert.equal(cat.status, 'created');
    assert.equal(payee.status, 'created');

    const boot = await readOwnerCounterBootstrap(h.shopDb);
    assert.equal(boot.currencySymbol, '৳');
    assert.match(boot.businessDate, /^\d{4}-\d{2}-\d{2}$/, 'businessDate must be YYYY-MM-DD');

    // Capabilities for Owner workspace
    assert.deepEqual(boot.capabilities, {
      customerReceive: true,
      customerAdd: true,
      supplierPay: true,
      supplierAdd: true,
      expenseAdd: true,
      bankTransfer: true,
      settlementDiscount: true,
    });

    // Customers & Suppliers populated with due / payable expected by counter.html
    assert.equal(boot.customers.length, 1);
    assert.equal(boot.customers[0].id, cusId);
    assert.equal(boot.customers[0].due, 1250);
    assert.equal(boot.customers[0].currentDue, 1250);

    assert.equal(boot.suppliers.length, 1);
    assert.equal(boot.suppliers[0].id, supId);
    assert.ok(boot.suppliers[0].payable > 0);
    assert.equal(boot.suppliers[0].payable, boot.suppliers[0].currentDue);

    // Direct list endpoints also expose due / payable aliases
    const cList = await readOwnerCounterCustomers(h.shopDb);
    assert.equal(cList[0].due, 1250);
    const sList = await readOwnerCounterSuppliers(h.shopDb);
    assert.equal(sList[0].payable, boot.suppliers[0].payable);

    // Payment & Transfer accounts expose type ('Bank' | 'Mobile Banking') for fillBankAccountSelect_
    assert.equal(boot.paymentAccounts.length, 2);
    assert.equal(boot.transferAccounts.length, 2);
    assert.equal(boot.bankAccounts.length, 2);
    assert.ok(boot.paymentAccounts.some(a => a.id === bank.id && a.type === 'Bank'));
    assert.ok(boot.paymentAccounts.some(a => a.id === mfs.id && a.type === 'Mobile Banking'));

    // Expense dropdowns & payment methods
    assert.deepEqual(boot.expensePaymentMethods, ['Cash', 'Bank', 'Mobile Banking']);
    assert.ok(boot.expenseCategories.some(c => c.id === cat.id && c.name === 'Transport'));
    assert.ok(boot.expensePayees.some(p => p.id === payee.id && p.name === 'Rickshaw Van'));

    h.assertIntegrity();
  } finally {
    h.close();
  }
});
