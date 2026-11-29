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
import { readOwnerPartiesDirectory } from '../src/db/m03-owner-parties-read.js';
import {
  readOwnerCustomerDetail,
  deleteOwnerCustomer,
  receiveOwnerCustomerPayment,
  refundOwnerCustomerAdvance,
  readOwnerCustomerPaymentContext,
  readOwnerCounterCustomers,
} from '../src/db/m03-owner-party-counter.js';
import { registerOwnerPartyCounterRoutes } from '../src/modules/m08-owner-party-counter-routes.js';

test('PR 3.3 RED/GREEN: Cash customer payment requires Open session, posts owner_cash_book (excluding discount), derives gross balance, and reconciles Close Day', async () => {
  const h = await openRealOwnerShopDb();
  try {
    const cusId = h.seedCustomer({ name: 'Rahim Hardware', phone: '01811000011' });

    // No Open Cash Session -> session-required, zero ledger rows.
    const noSess = await receiveOwnerCustomerPayment(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      customerId: cusId, amount: '500', method: 'Cash', payDate: '2026-11-28',
    });
    assert.equal(noSess.status, 'session-required');
    assert.equal(h.sqlite.prepare(`SELECT COUNT(*) AS n FROM owner_customer_ledger`).get().n, 0);

    const cs = h.seedOpenCashSession();

    // Seed a 1000.00 credit sale debit on customer ledger to test settlement + discount.
    h.sqlite.prepare(`
      INSERT INTO owner_customer_ledger(
        entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
        discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
        status, actor_id, created_at_ms
      ) VALUES ('CSL-000001', ?, '2026-11-28', 'Sale', 100000, 0, 0, '', '', 'INV-000001', 'Credit sale', 'Active', 'google:owner-test-1', ?)
    `).run(cusId, Date.now());

    // Attempting a discount that would create advance (900 cash + 200 discount > 1000 due) must fail with conflict.
    const overDisc = await receiveOwnerCustomerPayment(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      customerId: cusId, amount: '900', discountAmount: '200', method: 'Cash', payDate: '2026-11-28',
    });
    assert.equal(overDisc.status, 'conflict');

    // Valid settlement: 750 cash + 50 discount = 800 total settled -> remaining due = 200.
    // Cash book must receive ONLY 750.00 (not 800.00!).
    const pay = await receiveOwnerCustomerPayment(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      customerId: cusId, amount: '750', discountAmount: '50', method: 'Cash', payDate: '2026-11-28',
      note: 'Partial settlement',
    });
    assert.equal(pay.status, 'created');

    // owner_customer_master.current_due_paisa stays 0 (0015 CHECK), while derived reads return 200.00 due.
    assert.equal(h.sqlite.prepare(`SELECT current_due_paisa FROM owner_customer_master WHERE customer_id=?`).get(cusId).current_due_paisa, 0);
    const detail = await readOwnerCustomerDetail(h.shopDb, cusId);
    assert.equal(detail.customer['Current Due'], 200);
    assert.equal(detail.customer['Due Receivable'], 200);
    assert.equal(detail.customer['Customer Credit'], 0);

    const counterCus = await readOwnerCounterCustomers(h.shopDb);
    assert.equal(counterCus[0].currentDue, 200);

    const partyDir = await readOwnerPartiesDirectory(h.shopDb, { includeCustomers: true });
    const cusParty = partyDir.parties.find(p => p.sourceIds.Customer === cusId);
    assert.equal(cusParty.roleBalances[0].receivablePaisa, 20000);
    assert.equal(cusParty.roleBalances[0].payablePaisa, 0);

    // Cash book received 750.00 and Close Day reconciles at 750.00 with 0 variance.
    const cb = await readOwnerUnifiedCashBook(h.shopDb, { sessionSequence: cs });
    assert.equal(cb.entries.length, 1);
    assert.equal(cb.entries[0].sourceModule, 'Customer Payment');
    assert.equal(cb.inPaisa, 75000);
    assert.equal((await readOwnerCashSession(h.shopDb)).expectedCash, 750);

    const closed = await closeOwnerCashSession(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      operationId: '12121212-1212-4121-8121-121212121212',
      countedCash: '750', notes: 'Balanced customer cash collection',
    });
    assert.equal(closed.status, 'closed');
    assert.equal(closed.variance, 0);
    h.assertIntegrity();
  } finally { h.close(); }
});

test('PR 3.3 RED/GREEN: Bank customer payment & advance refund validate active bank, enforce credit ceiling, and keep gross Party balances separate', async () => {
  const h = await openRealOwnerShopDb();
  try {
    const supId = h.seedSupplier({ name: 'Dual Role Co' });
    const cusId = h.seedCustomer({ name: 'Advance Buyer', phone: '01822000022' });
    const bActive = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Main DBBL', bankName: 'DBBL', accountType: 'Bank', openingBalance: '5000' },
    });
    const bClosed = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Closed Bank', bankName: 'Old', accountType: 'Bank', openingBalance: '1000' },
    });
    await setOwnerBankAccountStatus(h.scope, { token: h.token, bankAccountId: bClosed.id, status: 'Inactive' });

    // Inactive bank rejected with conflict and zero rows committed.
    const badBank = await receiveOwnerCustomerPayment(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      customerId: cusId, amount: '800', method: 'Bank', bankAccountId: bClosed.id, payDate: '2026-11-28',
    });
    assert.equal(badBank.status, 'conflict');
    assert.equal(h.sqlite.prepare(`SELECT COUNT(*) AS n FROM owner_customer_ledger`).get().n, 0);
    assert.equal(h.sqlite.prepare(`SELECT COUNT(*) AS n FROM owner_bank_book`).get().n, 0);

    // Overpayment/advance of 800.00 via Mobile Banking -> normalized to Bank, credits DBBL 5000 -> 5800.
    const pay = await receiveOwnerCustomerPayment(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      customerId: cusId, amount: '800', method: 'Mobile Banking', bankAccountId: bActive.id, payDate: '2026-11-28',
    });
    assert.equal(pay.status, 'created');
    assert.equal(h.sqlite.prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`).get(bActive.id).current_balance_paisa, 580000);

    // Customer now has -800.00 net due (800.00 gross customer credit / payablePaisa).
    const ctx = await readOwnerCustomerPaymentContext(h.shopDb, cusId);
    assert.equal(ctx.currentDue, -800);
    assert.equal(ctx.customerCredit, 800);
    const dir = await readOwnerPartiesDirectory(h.shopDb, { includeCustomers: true });
    const cusParty = dir.parties.find(p => p.sourceIds.Customer === cusId);
    assert.equal(cusParty.roleBalances[0].receivablePaisa, 0);
    assert.equal(cusParty.roleBalances[0].payablePaisa, 80000);

    // Refunding 900.00 > 800.00 available customer credit must fail with conflict and 0 bank change.
    const overRef = await refundOwnerCustomerAdvance(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      customerId: cusId, amount: '900', method: 'Bank', bankAccountId: bActive.id, payDate: '2026-11-28',
    });
    assert.equal(overRef.status, 'conflict');
    assert.equal(h.sqlite.prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`).get(bActive.id).current_balance_paisa, 580000);

    // Refunding 300.00 succeeds: DBBL 5800 -> 5500, remaining customer credit = 500.00.
    const ref = await refundOwnerCustomerAdvance(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      customerId: cusId, amount: '300', method: 'Bank', bankAccountId: bActive.id, payDate: '2026-11-28',
    });
    assert.equal(ref.status, 'created');
    assert.equal(h.sqlite.prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`).get(bActive.id).current_balance_paisa, 550000);
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Current Due'], -500);
    assert.ok(supId);
    h.assertIntegrity();
  } finally { h.close(); }
});

test('PR 3.3 RED/GREEN: Cash advance refund enforces drawer sufficiency, deleteOwnerCustomer checks derived zero balance, and routes return 409 codes', async () => {
  const h = await openRealOwnerShopDb();
  try {
    const cusId = h.seedCustomer({ name: 'Refund Test Customer', phone: '01833000033' });
    const bActive = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Deposit Bank', bankName: 'DBBL', accountType: 'Bank', openingBalance: '1000' },
    });

    // Customer pays 500.00 advance via Bank (so Cash drawer is still 0!).
    assert.equal((await receiveOwnerCustomerPayment(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      customerId: cusId, amount: '500', method: 'Bank', bankAccountId: bActive.id, payDate: '2026-11-28',
    })).status, 'created');

    // Deleting customer with -500.00 advance MUST fail with conflict.
    assert.equal((await deleteOwnerCustomer(h.scope, { token: h.token, customerId: cusId })).status, 'conflict');

    // Cash refund without Open session -> session-required.
    assert.equal((await refundOwnerCustomerAdvance(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      customerId: cusId, amount: '200', method: 'Cash', payDate: '2026-11-28',
    })).status, 'session-required');

    // Open session with 0 drawer -> Cash refund rolls back with insufficient-drawer, 0 ledger rows added.
    const cs = h.seedOpenCashSession();
    const noDrawer = await refundOwnerCustomerAdvance(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      customerId: cusId, amount: '200', method: 'Cash', payDate: '2026-11-28',
    });
    assert.equal(noDrawer.status, 'insufficient-drawer');
    assert.equal(h.sqlite.prepare(`SELECT COUNT(*) AS n FROM owner_customer_ledger`).get().n, 1);
    assert.equal(h.sqlite.prepare(`SELECT COUNT(*) AS n FROM owner_cash_book`).get().n, 0);

    // Route maps insufficient-drawer to HTTP 409 with structured code.
    const routes = new Map();
    const app = {
      get(path, ...handlers) { routes.set('GET ' + path, handlers); },
      post(path, ...handlers) { routes.set('POST ' + path, handlers); },
    };
    const env = { OWNER_PARTY_COUNTER_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' };
    registerOwnerPartyCounterRoutes(app, {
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
    const httpOver = await invoke('POST', '/api/owner/customers/refund-advance', {
      customerId: cusId, amount: '200', method: 'Cash', payDate: '2026-11-28',
    });
    assert.equal(httpOver.status, 409);
    assert.equal(httpOver.body.code, 'insufficient-drawer');

    // Refund full 500.00 via Bank -> derived balance becomes 0 -> deleteOwnerCustomer now succeeds.
    assert.equal((await refundOwnerCustomerAdvance(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      customerId: cusId, amount: '500', method: 'Bank', bankAccountId: bActive.id, payDate: '2026-11-28',
    })).status, 'created');
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusId)).customer['Current Due'], 0);
    assert.equal((await deleteOwnerCustomer(h.scope, { token: h.token, customerId: cusId })).status, 'deleted');
    assert.ok(cs >= 1);
    h.assertIntegrity();
  } finally { h.close(); }
});

test('T11 RED/GREEN: owner_customer_openings (0028) reconciles across detail, counter list, delete guard, payment discount guard, and advance refund guard', async () => {
  const { setOwnerPartyOpening } = await import('../src/db/m03-owner-parties-write.js');
  const h = await openRealOwnerShopDb();
  try {
    const cs = h.seedOpenCashSession();
    const bActive = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Opening Bank', bankName: 'DBBL', accountType: 'Bank', openingBalance: '5000' },
    });

    // Customer A: 1000.00 opening DUE (+100000 paisa) via migration 0028 owner_customer_openings.
    const cusDue = h.seedCustomer({ name: 'Opening Due Buyer', phone: '01844000011' });
    const pDue = h.sqlite.prepare(`SELECT party_id FROM owner_customer_master WHERE customer_id=?`).get(cusDue).party_id;
    assert.equal((await setOwnerPartyOpening(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, partyId: pDue,
      payload: { role: 'Customer', side: 'receivable', amount: '1000', date: '2026-11-29', notes: 'Carryover due' },
    })).status, 'updated');

    // Customer B: 600.00 opening ADVANCE (-60000 paisa) via migration 0028 owner_customer_openings.
    const cusAdv = h.seedCustomer({ name: 'Opening Advance Buyer', phone: '01844000022' });
    const pAdv = h.sqlite.prepare(`SELECT party_id FROM owner_customer_master WHERE customer_id=?`).get(cusAdv).party_id;
    assert.equal((await setOwnerPartyOpening(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, partyId: pAdv,
      payload: { role: 'Customer', side: 'payable', amount: '600', date: '2026-11-29', notes: 'Carryover advance' },
    })).status, 'updated');

    // 1. readOwnerCustomerDetail must reflect 0028 signed openings.
    const dDue = await readOwnerCustomerDetail(h.shopDb, cusDue);
    assert.equal(dDue.customer['Opening Balance'], 1000);
    assert.equal(dDue.customer['Current Due'], 1000);
    assert.equal(dDue.customer['Due Receivable'], 1000);
    assert.equal(dDue.customer['Customer Credit'], 0);

    const dAdv = await readOwnerCustomerDetail(h.shopDb, cusAdv);
    assert.equal(dAdv.customer['Opening Balance'], -600);
    assert.equal(dAdv.customer['Current Due'], -600);
    assert.equal(dAdv.customer['Due Receivable'], 0);
    assert.equal(dAdv.customer['Customer Credit'], 600);

    // 2. readOwnerCounterCustomers must reflect 0028 signed openings.
    const counterList = await readOwnerCounterCustomers(h.shopDb);
    const rowDue = counterList.find(c => c.id === cusDue);
    const rowAdv = counterList.find(c => c.id === cusAdv);
    assert.equal(rowDue.currentDue, 1000);
    assert.equal(rowDue.dueReceivable, 1000);
    assert.equal(rowDue.customerCredit, 0);
    assert.equal(rowAdv.currentDue, -600);
    assert.equal(rowAdv.dueReceivable, 0);
    assert.equal(rowAdv.customerCredit, 600);

    // 3. deleteOwnerCustomer must REFUSE deleting either customer while 0028 opening balance is non-zero.
    assert.equal((await deleteOwnerCustomer(h.scope, { token: h.token, customerId: cusDue })).status, 'conflict');
    assert.equal((await deleteOwnerCustomer(h.scope, { token: h.token, customerId: cusAdv })).status, 'conflict');

    // 4. receiveOwnerCustomerPayment discount guard must recognize 0028 opening due:
    //    - 900 cash + 200 discount > 1000 opening due -> conflict
    //    - 900 cash + 100 discount == 1000 opening due -> created (due becomes 0)
    assert.equal((await receiveOwnerCustomerPayment(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      customerId: cusDue, amount: '900', discountAmount: '200', method: 'Cash', payDate: '2026-11-29',
    })).status, 'conflict');

    // Partial payment of 400.00 against 1000.00 opening due leaves 600.00 due (NOT 400.00 advance!).
    assert.equal((await receiveOwnerCustomerPayment(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      customerId: cusDue, amount: '400', method: 'Cash', payDate: '2026-11-29',
    })).status, 'created');
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusDue)).customer['Current Due'], 600);

    // 5a. refundOwnerCustomerAdvance must REFUSE refunding Customer A (still owes 600.00, zero advance).
    assert.equal((await refundOwnerCustomerAdvance(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      customerId: cusDue, amount: '100', method: 'Bank', bankAccountId: bActive.id, payDate: '2026-11-29',
    })).status, 'conflict');

    // Settle remaining 600.00 due with 500 cash + 100 discount -> balance reaches 0 -> deleteOwnerCustomer succeeds.
    assert.equal((await receiveOwnerCustomerPayment(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      customerId: cusDue, amount: '500', discountAmount: '100', method: 'Cash', payDate: '2026-11-29',
    })).status, 'created');
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusDue)).customer['Current Due'], 0);
    assert.equal((await deleteOwnerCustomer(h.scope, { token: h.token, customerId: cusDue })).status, 'deleted');

    // 5b. refundOwnerCustomerAdvance must ALLOW refunding Customer B's 600.00 opening advance (and block >600).
    assert.equal((await refundOwnerCustomerAdvance(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      customerId: cusAdv, amount: '700', method: 'Bank', bankAccountId: bActive.id, payDate: '2026-11-29',
    })).status, 'conflict');
    assert.equal((await refundOwnerCustomerAdvance(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      customerId: cusAdv, amount: '600', method: 'Bank', bankAccountId: bActive.id, payDate: '2026-11-29',
    })).status, 'created');
    assert.equal((await readOwnerCustomerDetail(h.shopDb, cusAdv)).customer['Current Due'], 0);
    assert.equal((await deleteOwnerCustomer(h.scope, { token: h.token, customerId: cusAdv })).status, 'deleted');

    assert.ok(cs >= 1);
    h.assertIntegrity();
  } finally { h.close(); }
});
