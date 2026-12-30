/**
 * Wave 1 · Lane 5 (`W1-PR2-G01`..`W1-PR2-G10`):
 * Real-SQLite D1 integration tests for strict backend `BNK-` guards, offline sync
 * inactive-bank exception, split change vs MFS overpayment, closed-session sale edits,
 * Bank/MFS overdraft, post-dated cheque confirmation, non-cash with closed Cash Session,
 * and historical Delete/Void/Reverse against deactivated banks.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  addOwnerBankAccount,
  setOwnerBankAccountStatus,
  transferOwnerBankAccounts,
} from '../../src/db/m03-owner-bank-cash.ts';
import {
  deleteOwnerPurchaseV2,
  postOwnerFullPurchaseV2,
  postOwnerFullSaleV2,
  postOwnerSupplierPaymentV2,
  voidOwnerSaleV2,
} from '../../src/db/m03-owner-full-transactions-v2.ts';
import { updateOwnerSaleV2 } from '../../src/db/m06-owner-sale-edit-and-customer-rules.ts';
import {
  createOwnerCheque,
  transitionOwnerChequeStatus,
} from '../../src/db/m08-owner-cheques.ts';
import { loadOwnerOperationalSnapshot } from '../../src/db/m03-owner-analytics-snapshot.ts';
import { projectDayBookCompleteSnapshot } from '../../src/modules/daybook-complete-snapshot.ts';
import { dhakaTodayIso } from '../../src/db/m03-owner-dhaka-date.ts';
import { openRealOwnerShopDb } from '../fixtures/m03-owner-real-sqlite-harness.mjs';

const REPO = process.cwd();
const EXTRA_MIGRATIONS = [
  'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql',
  'staging-migrations/shop-owner-write/0031_owner_warranty_and_serials.sql',
  'staging-migrations/shop-owner-write/0032_owner_import_and_purchase_drafts.sql',
  'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
  'staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql',
  'staging-migrations/shop-owner-write/0035_owner_quotations_and_cheques.sql',
  'staging-migrations/shop-owner-write/0038_owner_v2_stock_lots.sql',
  'staging-migrations/shop-owner-write/0039_owner_v2_lot_pricing_and_draws.sql',
  'staging-migrations/shop-owner-write/0040_owner_sales_delivery_and_return_extensions.sql',
  'staging-migrations/shop-owner-write/0042_owner_purchase_landed_costs.sql',
  'staging-migrations/shop-owner-write/0044_owner_cash_bank_transfers_and_cash_overdraft.sql',
];

function execSql(sqlite, sqlText) {
  for (const chunk of sqlText.split(/--\s*next statement\b/i)) {
    const stmt = chunk.trim();
    if (stmt) sqlite.exec(stmt);
  }
}

async function openShop({ openSession = true, openingCashPaisa = 500000 } = {}) {
  const shop = await openRealOwnerShopDb();
  for (const rel of EXTRA_MIGRATIONS) {
    execSql(shop.sqlite, readFileSync(join(REPO, rel), 'utf8'));
  }
  shop.sqlite.exec(`INSERT OR REPLACE INTO settings(key, value) VALUES ('Require Cash Session', 'true')`);
  shop.sqlite.exec(`INSERT OR REPLACE INTO settings(key, value) VALUES ('Enable Purchase Extra Costs', 'true')`);
  shop.sqlite.exec(`INSERT OR REPLACE INTO settings(key, value) VALUES ('Enable Purchase Cheque Advance', 'true')`);
  shop.seedProduct({ productId: 'PRD-000001', name: 'Cement Bag', unit: 'Bag' });
  shop.sqlite.prepare("UPDATE products SET purchase_price_text = '400.00', selling_price_text = '500.00' WHERE product_id = 'PRD-000001'").run();
  const supplierId = shop.seedSupplier({ name: 'Rahim Traders' });
  const customerId = shop.seedCustomer({ name: 'Rahim Traders' });
  const seedSessionSeq = shop.sqlite.prepare(`
    INSERT INTO owner_mvp_cash_sessions(operation_id, actor_id, status, opening_paisa, carried_opening_paisa, started_at_ms)
    VALUES (?, 'google:owner-test', 'Open', 0, ?, ?)
    RETURNING sequence
  `).get(crypto.randomUUID(), openingCashPaisa, Date.now() - (openSession ? 0 : 86_400_000)).sequence;
  shop.seedCreditPurchase({
    supplierId,
    cashSequence: seedSessionSeq,
    date: '2026-12-01',
    items: [{ productId: 'PRD-000001', productName: 'Cement Bag', unit: 'Bag', qtyMicro: 100_000_000, unitPricePaisa: 40000, sellPricePaisa: 50000, unitRevision: 0 }],
  });
  if (!openSession) {
    shop.sqlite.prepare(`
      UPDATE owner_mvp_cash_sessions
      SET status='Closed', expected_paisa=?, counted_paisa=?, variance_paisa=0,
          close_intent_hash=?, close_actor_id='google:owner-test',
          closed_operation_id=?, closed_at_ms=?, close_notes='Prev day closed'
      WHERE sequence=?
    `).run(openingCashPaisa, openingCashPaisa, '0'.repeat(64), crypto.randomUUID(), Date.now() - 3_600_000, seedSessionSeq);
  }
  shop.supplierId = supplierId;
  shop.customerId = customerId;
  return shop;
}

function futureIsoDate(daysAhead = 7) {
  const d = new Date(Date.now() + 21_600_000 + daysAhead * 86_400_000);
  return d.toISOString().slice(0, 10);
}

test('W1-PR2-G01: postOwnerFullSaleV2 hard-rejects Bank/bKash/Nagad/Card leg without resolved active bankAccountId (zero silent ৳0 drops)', async () => {
  const shop = await openShop();
  try {
    for (const method of ['Bank', 'bKash', 'Nagad', 'Card']) {
      const res = await postOwnerFullSaleV2(shop.scope, {
        token: shop.token,
        ownerSubject: shop.ownerSubject,
        payload: {
          operationId: crypto.randomUUID(),
          customerId: 'CUS-000001',
          customerName: 'Rahim Traders',
          total: 1000,
          paid: 1000,
          payments: [{ method, account: 'Dutch-Bangla Bank · 4582', amount: 1000 }],
          items: [{ productId: 'PRD-000001', name: 'Cement Bag', qty: 2, unit: 'Bag', rate: 500, lineTotal: 1000 }],
        },
      });
      assert.equal(res.status, 'conflict', `${method} without BNK- must be rejected as conflict`);
      assert.equal(res.code, 'ACTIVE_BANK_ACCOUNT_REQUIRED', `${method} must return ACTIVE_BANK_ACCOUNT_REQUIRED`);
    }
    assert.equal(shop.sqlite.prepare('SELECT COUNT(*) AS n FROM owner_v2_sales').get().n, 0);
    assert.equal(shop.sqlite.prepare('SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id = ?').get('PRD-000001').quantity_micro, 100000000);
    assert.equal(shop.sqlite.prepare('SELECT COUNT(*) AS n FROM owner_customer_ledger').get().n, 0);
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR2-G02: postOwnerFullSaleV2 rejects online sale using an Inactive BNK- account with zero writes', async () => {
  const shop = await openShop();
  try {
    const bank = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'City Bank Main', accountType: 'Bank', openingBalance: 1000 },
    });
    await setOwnerBankAccountStatus(shop.scope, {
      token: shop.token,
      bankAccountId: bank.id,
      status: 'Inactive',
    });
    const res = await postOwnerFullSaleV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        customerId: 'CUS-000001',
        customerName: 'Rahim Traders',
        total: 500,
        paid: 500,
        payments: [{ method: 'Bank', bankAccountId: bank.id, amount: 500 }],
        items: [{ productId: 'PRD-000001', name: 'Cement Bag', qty: 1, unit: 'Bag', rate: 500, lineTotal: 500 }],
      },
    });
    assert.equal(res.status, 'conflict');
    assert.equal(res.code, 'ACTIVE_BANK_ACCOUNT_REQUIRED');
    assert.equal(shop.sqlite.prepare('SELECT COUNT(*) AS n FROM owner_v2_sales').get().n, 0);
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR2-G03: Offline-queued POS sale posts to deactivated original BNK- with OFFLINE_INACTIVE_BANK_WARNING audit; forged ID still blocked', async () => {
  const shop = await openShop();
  try {
    const bank = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'bKash Merchant', accountType: 'Mobile Banking', openingBalance: 2000 },
    });
    await setOwnerBankAccountStatus(shop.scope, {
      token: shop.token,
      bankAccountId: bank.id,
      status: 'Inactive',
    });

    const forged = await postOwnerFullSaleV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        offlineInvoiceNumber: 'INV-V2-OFF-999',
        allowNegativeStockReconcile: true,
        total: 500,
        paid: 500,
        payments: [{ method: 'bKash', bankAccountId: 'BNK-99999999', amount: 500 }],
        items: [{ productId: 'PRD-000001', name: 'Cement Bag', qty: 1, unit: 'Bag', rate: 500, lineTotal: 500 }],
      },
    });
    assert.equal(forged.status, 'conflict', 'Non-existent bank ID must still be rejected even offline');

    const synced = await postOwnerFullSaleV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        offlineInvoiceNumber: 'INV-V2-OFF-001',
        allowNegativeStockReconcile: true,
        total: 500,
        paid: 500,
        payments: [{ method: 'bKash', bankAccountId: bank.id, amount: 500 }],
        items: [{ productId: 'PRD-000001', name: 'Cement Bag', qty: 1, unit: 'Bag', rate: 500, lineTotal: 500 }],
      },
    });
    assert.equal(synced.status, 'created');
    assert.equal(
      shop.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id = ?').get(bank.id).current_balance_paisa,
      250000,
    );
    const audit = shop.sqlite
      .prepare("SELECT action FROM owner_audit_events WHERE action = 'OFFLINE_INACTIVE_BANK_WARNING' AND reference_id = ?")
      .get(synced.invoiceId);
    assert.equal(audit?.action, 'OFFLINE_INACTIVE_BANK_WARNING');
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR2-G04: Split Cash+bKash change posts net Cash; MFS overpayment requires confirm (Advance vs Cash change debit)', async () => {
  const shop = await openShop({ openingCashPaisa: 100000 });
  try {
    const bkash = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'bKash Shop', accountType: 'MFS', openingBalance: 0 },
    });

    // (a) 1,800 bill, 1,000 bKash + 1,000 Cash -> net +800 Cash Book, +1,000 bKash
    const splitSale = await postOwnerFullSaleV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        customerId: 'CUS-000001',
        total: 1800,
        paid: 2000,
        payments: [
          { method: 'bKash', bankAccountId: bkash.id, amount: 1000 },
          { method: 'Cash', amount: 1000 },
        ],
        items: [{ productId: 'PRD-000001', name: 'Cement Bag', qty: 3.6, unit: 'Bag', rate: 500, lineTotal: 1800 }],
      },
    });
    assert.equal(splitSale.status, 'created');
    assert.equal(
      shop.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id = ?').get(bkash.id).current_balance_paisa,
      100000,
    );
    const cashRow = shop.sqlite.prepare('SELECT credit_paisa FROM owner_cash_book WHERE source_id = ?').get(splitSale.invoiceId);
    assert.equal(cashRow?.credit_paisa, 80000);

    // (b) 1,800 bill, 2,000 bKash without confirmation -> conflict NON_CASH_OVERPAYMENT_CONFIRM_REQUIRED
    const unconfirmed = await postOwnerFullSaleV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        customerId: 'CUS-000001',
        total: 1800,
        paid: 2000,
        payments: [{ method: 'bKash', bankAccountId: bkash.id, amount: 2000 }],
        items: [{ productId: 'PRD-000001', name: 'Cement Bag', qty: 3.6, unit: 'Bag', rate: 500, lineTotal: 1800 }],
      },
    });
    assert.equal(unconfirmed.status, 'conflict');
    assert.equal(unconfirmed.code, 'NON_CASH_OVERPAYMENT_CONFIRM_REQUIRED');

    // (c) Confirmed cash change return from drawer: bKash +2,000, Cash Book debit -200
    const withChange = await postOwnerFullSaleV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        customerId: 'CUS-000001',
        total: 1800,
        paid: 2000,
        returnCashChangeFromNonCash: true,
        payments: [{ method: 'bKash', bankAccountId: bkash.id, amount: 2000 }],
        items: [{ productId: 'PRD-000001', name: 'Cement Bag', qty: 3.6, unit: 'Bag', rate: 500, lineTotal: 1800 }],
      },
    });
    assert.equal(withChange.status, 'created');
    assert.equal(
      shop.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id = ?').get(bkash.id).current_balance_paisa,
      300000,
    );
    const chgCashRow = shop.sqlite.prepare('SELECT debit_paisa FROM owner_cash_book WHERE source_id = ?').get(withChange.invoiceId);
    assert.equal(chgCashRow?.debit_paisa, 20000);
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR2-G05: Closed-session updateOwnerSaleV2 (Cash -> bKash) requires explicit reason and leaves closed session untouched', async () => {
  const shop = await openShop({ openingCashPaisa: 500000 });
  try {
    const bkash = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'bKash Live', accountType: 'MFS', openingBalance: 0 },
    });
    const sale = await postOwnerFullSaleV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        customerId: 'CUS-000001',
        total: 1000,
        paid: 1000,
        payments: [{ method: 'Cash', amount: 1000 }],
        items: [{ productId: 'PRD-000001', name: 'Cement Bag', qty: 2, unit: 'Bag', rate: 500, lineTotal: 1000 }],
      },
    });
    assert.equal(sale.status, 'created');

    // Close session 1
    const oldSeq = shop.sqlite.prepare("SELECT sequence FROM owner_mvp_cash_sessions WHERE status='Open'").get().sequence;
    shop.sqlite.prepare(`
      UPDATE owner_mvp_cash_sessions
      SET status='Closed', expected_paisa=600000, counted_paisa=600000, variance_paisa=0,
          close_intent_hash='${'1'.repeat(64)}', close_actor_id='google:owner-test',
          closed_operation_id=?, closed_at_ms=?, close_notes='Day 1 close'
      WHERE sequence=?
    `).run(crypto.randomUUID(), Date.now() + 10, oldSeq);
    // Open session 2
    const newSeq = shop.sqlite.prepare(`
      INSERT INTO owner_mvp_cash_sessions(operation_id, actor_id, status, opening_paisa, carried_opening_paisa, started_at_ms)
      VALUES (?, 'google:owner-test', 'Open', 0, 600000, ?)
      RETURNING sequence
    `).get(crypto.randomUUID(), Date.now() + 20).sequence;

    const noReason = await updateOwnerSaleV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      invoiceId: sale.invoiceId,
      payload: {
        paid: 1000,
        payments: [{ method: 'bKash', bankAccountId: bkash.id, amount: 1000 }],
      },
    });
    assert.equal(noReason.status, 'invalid');
    assert.equal(noReason.code, 'CLOSED_SESSION_EDIT_REASON_REQUIRED');

    const edited = await updateOwnerSaleV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      invoiceId: sale.invoiceId,
      payload: {
        reason: 'Customer paid via bKash instead of cash',
        paid: 1000,
        payments: [{ method: 'bKash', bankAccountId: bkash.id, amount: 1000 }],
      },
    });
    assert.equal(edited.status, 'updated');
    // Closed session 1 cash book rows untouched
    const s1Delta = shop.sqlite
      .prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS net FROM owner_cash_book WHERE cash_sequence = ?')
      .get(oldSeq).net;
    assert.equal(s1Delta, 100000);
    // Open session 2 gets net -1,000 debit
    const s2Delta = shop.sqlite
      .prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS net FROM owner_cash_book WHERE cash_sequence = ?')
      .get(newSeq).net;
    assert.equal(s2Delta, -100000);
    // bKash credited +1,000
    assert.equal(
      shop.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id = ?').get(bkash.id).current_balance_paisa,
      100000,
    );
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR2-G06 & G07: Purchase V2 (+extraCosts) and Supplier Payment V2 hard-reject missing/inactive BNK- and allow bank overdraft', async () => {
  const shop = await openShop();
  try {
    const bank = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'DBBL OD Account', accountType: 'Bank', openingBalance: 5000 },
    });

    const badPur = await postOwnerFullPurchaseV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        supplierId: 'SUP-000001',
        total: 12000,
        paid: 12000,
        payments: [{ method: 'Bank', account: 'Dutch-Bangla Bank · 4582', amount: 12000 }],
        items: [{ productId: 'PRD-000001', name: 'Cement Bag', qty: 30, unit: 'Bag', unitCost: 400 }],
      },
    });
    assert.equal(badPur.status, 'conflict');
    assert.equal(badPur.code, 'ACTIVE_BANK_ACCOUNT_REQUIRED');

    const odPur = await postOwnerFullPurchaseV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        supplierId: 'SUP-000001',
        total: 12000,
        paid: 12000,
        payments: [{ method: 'Bank', bankAccountId: bank.id, amount: 12000 }],
        items: [{ productId: 'PRD-000001', name: 'Cement Bag', qty: 30, unit: 'Bag', unitCost: 400 }],
      },
    });
    assert.equal(odPur.status, 'created');
    assert.equal(
      shop.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id = ?').get(bank.id).current_balance_paisa,
      -700000,
    );

    const badSpv = await postOwnerSupplierPaymentV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        supplierId: 'SUP-000001',
        amount: 1000,
        payments: [{ method: 'Bank', account: 'Unknown Bank', amount: 1000 }],
      },
    });
    assert.equal(badSpv.status, 'conflict');
    assert.equal(badSpv.code, 'ACTIVE_BANK_ACCOUNT_REQUIRED');

    const okSpv = await postOwnerSupplierPaymentV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        supplierId: 'SUP-000001',
        amount: 1000,
        payments: [{ method: 'Bank', bankAccountId: bank.id, amount: 1000 }],
      },
    });
    assert.equal(okSpv.status, 'created');
    assert.equal(
      shop.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id = ?').get(bank.id).current_balance_paisa,
      -800000,
    );
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR2-G08: Cheque register rejects clear without active BNK- and warns before clearing post-dated cheques', async () => {
  const shop = await openShop();
  try {
    const bank = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'BRAC Current', accountType: 'Bank', openingBalance: 1000 },
    });
    const futureDate = futureIsoDate(10);
    const chq = await createOwnerCheque(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        direction: 'Issued',
        chequeNumber: 'CHQ-PD-101',
        bank: 'BRAC Bank',
        amount: 4000,
        party: 'Rahim Traders',
        partyId: 'SUP-000001',
        chequeDate: futureDate,
      },
    });
    assert.equal(chq.status, 'created');
    // Pending cheque has 0 bank impact
    assert.equal(
      shop.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id = ?').get(bank.id).current_balance_paisa,
      100000,
    );

    const noBankClear = await transitionOwnerChequeStatus(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      chequeId: chq.chequeId,
      nextStatus: 'Cleared',
    });
    assert.equal(noBankClear.status, 'conflict');
    assert.equal(noBankClear.code, 'ACTIVE_BANK_ACCOUNT_REQUIRED');

    const earlyClearBlocked = await transitionOwnerChequeStatus(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      chequeId: chq.chequeId,
      nextStatus: 'Cleared',
      depositAccountId: bank.id,
    });
    assert.equal(earlyClearBlocked.status, 'conflict');
    assert.equal(earlyClearBlocked.code, 'EARLY_CHEQUE_CLEAR_CONFIRM_REQUIRED');

    const earlyCleared = await transitionOwnerChequeStatus(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      chequeId: chq.chequeId,
      nextStatus: 'Cleared',
      depositAccountId: bank.id,
      confirmEarlyClear: true,
    });
    assert.equal(earlyCleared.status, 'updated');
    // Issued cheque overdraft allowed: 1000 - 4000 = -3000
    assert.equal(
      shop.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id = ?').get(bank.id).current_balance_paisa,
      -300000,
    );
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR2-G09: Closed Cash Session allows all pure non-Cash transactions and blocks Cash-touching legs', async () => {
  const shop = await openShop({ openSession: false });
  try {
    const bankA = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'Bank Alpha', accountType: 'Bank', openingBalance: 20000 },
    });
    const bankB = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'Bank Beta', accountType: 'Bank', openingBalance: 0 },
    });

    const saleBank = await postOwnerFullSaleV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        total: 1000,
        paid: 1000,
        payments: [{ method: 'Bank', bankAccountId: bankA.id, amount: 1000 }],
        items: [{ productId: 'PRD-000001', name: 'Cement Bag', qty: 2, unit: 'Bag', rate: 500, lineTotal: 1000 }],
      },
    });
    assert.equal(saleBank.status, 'created');

    const trf = await transferOwnerBankAccounts(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: { fromAccountId: bankA.id, toAccountId: bankB.id, amount: 2500 },
    });
    assert.equal(trf.status, 'created');

    const saleCash = await postOwnerFullSaleV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        total: 500,
        paid: 500,
        payments: [{ method: 'Cash', amount: 500 }],
        items: [{ productId: 'PRD-000001', name: 'Cement Bag', qty: 1, unit: 'Bag', rate: 500, lineTotal: 500 }],
      },
    });
    assert.equal(saleCash.status, 'session-required');
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR2-G10: Historical void/delete reverses original bank balance even after bank is set Inactive and logs audit', async () => {
  const shop = await openShop();
  try {
    const bank = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'Legacy Bank', accountType: 'Bank', openingBalance: 10000 },
    });
    const pur = await postOwnerFullPurchaseV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        supplierId: 'SUP-000001',
        total: 2000,
        paid: 2000,
        payments: [{ method: 'Bank', bankAccountId: bank.id, amount: 2000 }],
        items: [{ productId: 'PRD-000001', name: 'Cement Bag', qty: 5, unit: 'Bag', unitCost: 400 }],
      },
    });
    assert.equal(pur.status, 'created');
    const sale = await postOwnerFullSaleV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: crypto.randomUUID(),
        total: 500,
        paid: 500,
        payments: [{ method: 'Bank', bankAccountId: bank.id, amount: 500 }],
        items: [{ productId: 'PRD-000001', name: 'Cement Bag', qty: 1, unit: 'Bag', rate: 500, lineTotal: 500 }],
      },
    });
    assert.equal(sale.status, 'created');

    // Now deactivate the bank
    await setOwnerBankAccountStatus(shop.scope, {
      token: shop.token,
      bankAccountId: bank.id,
      status: 'Inactive',
    });

    const voidSale = await voidOwnerSaleV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      invoiceId: sale.invoiceId,
      reason: 'Wrong invoice entered',
    });
    assert.equal(voidSale.status, 'voided');

    const delPur = await deleteOwnerPurchaseV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      purchaseId: pur.purchaseId,
      reason: 'Duplicate bill',
    });
    assert.equal(delPur.status, 'deleted');

    // Balance should return exactly to 10,000 Tk (1,000,000 paisa)
    assert.equal(
      shop.sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id = ?').get(bank.id).current_balance_paisa,
      1000000,
    );
    const audits = shop.sqlite
      .prepare("SELECT COUNT(*) AS n FROM owner_audit_events WHERE action = 'HISTORICAL_INACTIVE_BANK_REVERSAL'")
      .get().n;
    assert.ok(audits >= 2, `Expected >= 2 HISTORICAL_INACTIVE_BANK_REVERSAL audits, got ${audits}`);
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR2-G11: Analytics snapshot includes CashToBank CBT- transfers, deduplicates contra bank leg, and keeps BKE-FEE- Bank Charge visible', async () => {
  const shop = await openShop({ openingCashPaisa: 1000000 });
  try {
    const bank = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'City Bank Deposit', accountType: 'Bank', openingBalance: 0 },
    });
    const trf = await transferOwnerBankAccounts(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        fromAccountId: 'CASH_DRAWER',
        toAccountId: bank.id,
        amount: 5000,
        chargeAmount: 15,
        notes: 'Evening cash deposit',
      },
    });
    assert.equal(trf.status, 'created');
    const snap = await loadOwnerOperationalSnapshot(shop.shopDb, { today: dhakaTodayIso() });
    const cbtTransfer = snap.daybookSnapshot.bankTransfers.find((r) => String(r['Transfer ID']).startsWith('CBT-'));
    assert.ok(cbtTransfer, 'daybookSnapshot.bankTransfers must include CBT- CashToBank row');
    assert.equal(cbtTransfer['From Account Name'], 'Cash Counter');
    assert.equal(cbtTransfer['To Account Name'], 'City Bank Deposit');

    const today = dhakaTodayIso();
    const daybookResult = projectDayBookCompleteSnapshot(
      snap.daybookSnapshot,
      { dateFrom: today, dateTo: today, includeDeleted: false },
      true,
    );
    const daybookRows = daybookResult.rows;
    const contraDup = daybookRows.find((r) => r.module === 'Bank' && r.transactionType === 'Cash Deposit');
    assert.equal(contraDup, undefined, 'Contra Cash Deposit bank entry must be deduplicated from Daybook Bank rows');
    const feeRow = daybookRows.find((r) => r.module === 'Bank' && r.transactionType === 'Bank Charge' && r.bankOut === 15);
    assert.ok(feeRow, 'BKE-FEE- Bank Charge row (৳15 debit) MUST remain visible in Daybook');
  } finally {
    shop.sqlite.close();
  }
});
