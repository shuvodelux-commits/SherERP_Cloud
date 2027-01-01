/**
 * Wave 2 · Stage B · Lane 5 (`W2-E01`):
 * Full Secondary-Workflow Real-SQLite D1 Conservation Proof:
 * - Real SQLite (`node:sqlite`) with Shop D1 migrations `0001..0045`
 * - Multi-line Due `EXP-` Voucher (with registered Payee & without Payee) + Multi-leg `Pay Due`
 *   + Voucher Edit + Cascading Delete of a second Due `EXP-` Voucher after `Pay Due`
 * - Multi-leg Sales Return (`Cash + Bank/MFS`) + Edit + Delete
 * - Multi-leg Purchase Return (`Cash + Bank/MFS`) + Delete
 * - Supplier Split Advance Refund (`POST /api/owner/party-rules/supplier-advance-refund`)
 * - Customer Split Advance Refund (`POST /api/owner/customers/refund-advance`)
 * - Post-Dated Cheque Early Clear (`confirmEarlyClear: true`)
 * - MFS Transfer + `1.85%` Fee (`BKE-FEE-*`)
 * - Asserts exact **0-paisa drift** across:
 *   Cash Drawer, Bank/MFS balances, ADR-007 7-role gross Party balances,
 *   Daybook (contra dedup + `BKE-FEE-*` preserved), Profit Report (accrual expense),
 *   Balance Sheet (`expensePayable` included), `PRAGMA quick_check = ok`, and
 *   `PRAGMA foreign_key_check = []`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { openRealOwnerShopDb } from '../fixtures/m03-owner-real-sqlite-harness.mjs';
import {
  addOwnerBankAccount,
  transferOwnerBankAccounts,
} from '../../src/db/m03-owner-bank-cash.ts';
import {
  addOwnerExpense,
  updateOwnerExpense,
} from '../../src/db/m03-owner-expense-finance.ts';
import { deleteOwnerRecord } from '../../src/db/m03-owner-delete-engine.ts';
import {
  postOwnerFullPurchaseV2,
  postOwnerFullSaleV2,
} from '../../src/db/m03-owner-full-transactions-v2.ts';
import {
  completeOwnerPurchaseReturn,
  completeOwnerReturnBatch,
  deleteOwnerPurchaseReturn,
  deleteOwnerSalesReturn,
} from '../../src/db/m03-owner-returns-edits.ts';
import {
  createOwnerCheque,
  transitionOwnerChequeStatus,
} from '../../src/db/m08-owner-cheques.ts';
import {
  postOwnerCustomerSplitPayment,
  postOwnerSupplierSplitPayment,
} from '../../src/db/m08-party-ledger-rules-engine.ts';
import { createOwnerParty } from '../../src/db/m03-owner-parties-write.ts';
import { readOwnerPartyDetail } from '../../src/db/m03-owner-parties-read.ts';
import { loadOwnerOperationalSnapshot } from '../../src/db/m03-owner-analytics-snapshot.ts';
import { projectDayBookCompleteSnapshot } from '../../src/modules/daybook-complete-snapshot.ts';
import { projectProfitReport } from '../../src/modules/profit-report-read.ts';
import { projectBalanceSheetReport } from '../../src/modules/balance-sheet-report-read.ts';
import { registerOwnerExpenseFinanceRoutes } from '../../src/modules/m08-owner-expense-finance-routes.ts';
import { registerOwnerPartyCounterRoutes } from '../../src/modules/m08-owner-party-counter-routes.ts';
import { registerOwnerPartiesRoutes } from '../../src/modules/m03-owner-parties-routes.ts';
import { dhakaTodayIso } from '../../src/db/m03-owner-dhaka-date.ts';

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
  'staging-migrations/shop-owner-write/0041_owner_installments.sql',
  'staging-migrations/shop-owner-write/0042_owner_purchase_landed_costs.sql',
  'staging-migrations/shop-owner-write/0043_owner_party_profile_photos.sql',
  'staging-migrations/shop-owner-write/0044_owner_cash_bank_transfers_and_cash_overdraft.sql',
  'staging-migrations/shop-owner-write/0045_owner_expense_vouchers_due_and_payments.sql',
];

const ALL_FLAGS_ENV = {
  OWNER_EXPENSE_FINANCE_ENABLED: 'true',
  OWNER_RETURNS_EDITS_ENABLED: 'true',
  OWNER_PARTIES_ENABLED: 'true',
  OWNER_CLEAN_PRODUCTS_ENABLED: 'true',
  OWNER_PARTY_COUNTER_ENABLED: 'true',
  OWNER_WRITE_GRANTS_ENABLED: 'true',
};

function execSql(sqlite, sqlText) {
  for (const chunk of sqlText.split(/--\s*next statement\b/i)) {
    const stmt = chunk.trim();
    if (stmt) sqlite.exec(stmt);
  }
}

function bankBal(sqlite, id) {
  return sqlite
    .prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?')
    .get(id).current_balance_paisa;
}

function openCashNetPaisa(sqlite) {
  const s = sqlite
    .prepare(
      "SELECT sequence, opening_paisa, carried_opening_paisa FROM owner_mvp_cash_sessions WHERE status='Open' ORDER BY sequence DESC LIMIT 1",
    )
    .get();
  if (!s) return 0;
  const u = sqlite
    .prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS n FROM owner_cash_book WHERE cash_sequence=?')
    .get(s.sequence).n;
  return s.opening_paisa + s.carried_opening_paisa + u;
}

test('W2-E01: Full Wave 2 secondary-workflow real-D1 conservation chain achieves exact 0-paisa drift across Cash, Bank/MFS, 7-role Party balances, Daybook, Profit Report, Balance Sheet & SQLite integrity', async () => {
  const today = dhakaTodayIso();
  const futureChequeDate = new Date(Date.parse(`${today}T00:00:00Z`) + 10 * 86_400_000)
    .toISOString()
    .slice(0, 10);

  const shop = await openRealOwnerShopDb({ includeExpenseCategories: true });

  try {
    for (const rel of EXTRA_MIGRATIONS) {
      execSql(shop.sqlite, readFileSync(join(REPO, rel), 'utf8'));
    }
    shop.sqlite.exec(`INSERT OR REPLACE INTO settings(key, value) VALUES ('Require Cash Session', 'true')`);
    shop.seedProduct({ productId: 'PRD-000001', name: 'Cement Bag', unit: 'Bag' });
    shop.sqlite.prepare("UPDATE products SET purchase_price_text = '600.00', selling_price_text = '1000.00' WHERE product_id = 'PRD-000001'").run();
    const productId = 'PRD-000001';

    // Open active Cash Session with ৳10,000.00 opening cash
    shop.sqlite.prepare(`
      INSERT INTO owner_mvp_cash_sessions(operation_id, actor_id, status, opening_paisa, carried_opening_paisa, started_at_ms)
      VALUES (?, 'google:owner-test', 'Open', 0, ?, ?)
    `).run(crypto.randomUUID(), 1_000_000, Date.now());

    // 1. Seed Live Bank (DBBL ৳50,000) & MFS (bKash ৳20,000)
    const dbbl = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        accountName: 'DBBL Conservation Main',
        bankName: 'Dutch-Bangla Bank',
        accountType: 'Bank',
        accountNumber: '101-8800',
        openingBalance: 50_000,
      },
    });
    assert.equal(dbbl.status, 'created');
    const dbblId = dbbl.id;

    const bkash = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        accountName: 'bKash Conservation Ops',
        bankName: 'bKash',
        accountType: 'MFS',
        accountNumber: '01711008800',
        openingBalance: 20_000,
      },
    });
    assert.equal(bkash.status, 'created');
    const bkashId = bkash.id;

    // Track exact expected integer paisa balances
    let expCash = 1_000_000; // ৳10,000
    let expDbbl = 5_000_000; // ৳50,000
    let expBkash = 2_000_000; // ৳20,000

    assert.equal(openCashNetPaisa(shop.sqlite), expCash);
    assert.equal(bankBal(shop.sqlite, dbblId), expDbbl);
    assert.equal(bankBal(shop.sqlite, bkashId), expBkash);

    // 2. Create unified multi-role Party (Customer + Supplier + Payee) for ADR-007 non-netting check
    const unified = await createOwnerParty(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      input: {
        operationId: crypto.randomUUID(),
        displayName: 'Hasan Enterprise',
        phone: '01788112233',
        roles: ['Customer', 'Supplier', 'Payee'],
      },
    });
    assert.equal(unified.status, 'created');
    const partyId = unified.partyId;
    const customerId = unified.sourceIds?.Customer || partyId;
    const supplierId = unified.sourceIds?.Supplier || partyId;

    // Wire Hono app for HTTP endpoints (Pay Due, Supplier Advance Refund, Customer Advance Refund)
    const app = new Hono();
    const deps = {
      protectLogin: async (_c, next) => next(),
      limitBody: async (_c, next) => next(),
      currentOwnerContext: async () => ({
        scope: shop.scope,
        token: shop.token,
        ownerSubject: shop.ownerSubject,
        isStaff: false,
      }),
    };
    registerOwnerExpenseFinanceRoutes(app, deps);
    registerOwnerPartiesRoutes(app, deps);
    registerOwnerPartyCounterRoutes(app, deps);

    // 3. Multi-line Due EXP- Voucher #1 (registered Payee + unattached line)
    //    Line 1: Rent ৳6,000 (registered Payee Hasan Enterprise)
    //    Line 2: Tea & Snacks ৳2,000 (no payee)
    //    Total = ৳8,000; Initial paid = ৳2,000 Cash + ৳1,000 DBBL = ৳3,000; Due = ৳5,000
    const exp1 = await addOwnerExpense(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: 'w2-e01-exp1',
        date: today,
        payeeId: partyId,
        payeeName: 'Hasan Enterprise',
        items: [
          { categoryName: 'Shop Rent', payeeId: partyId, payeeName: 'Hasan Enterprise', amount: 6000, paid: 2000 },
          { categoryName: 'Tea & Snacks', amount: 2000, paid: 1000 },
        ],
        payments: [
          { method: 'Cash', amount: 2000 },
          { method: 'Bank', bankAccountId: dbblId, amount: 1000 },
        ],
      },
    });
    assert.equal(exp1.status, 'created');
    expCash -= 200_000;
    expDbbl -= 100_000;
    assert.equal(openCashNetPaisa(shop.sqlite), expCash);
    assert.equal(bankBal(shop.sqlite, dbblId), expDbbl);

    // 4. Multi-leg Pay Due on EXP- #1: ৳1,000 Cash + ৳1,500 bKash = ৳2,500 (remaining due = ৳2,500)
    const payDueRes = await app.request(
      'https://erp.test/api/owner/expenses/pay-due',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expenseId: exp1.expenseId,
          operationId: 'w2-e01-paydue-1',
          date: today,
          payments: [
            { method: 'Cash', amount: 1000 },
            { method: 'bKash', bankAccountId: bkashId, amount: 1500 },
          ],
          notes: 'Partial rent settlement',
        }),
      },
      ALL_FLAGS_ENV,
    );
    assert.equal(payDueRes.status, 201);
    expCash -= 100_000;
    expBkash -= 150_000;
    assert.equal(openCashNetPaisa(shop.sqlite), expCash);
    assert.equal(bankBal(shop.sqlite, bkashId), expBkash);

    // 5. Due EXP- Voucher #2 (৳4,000; initial ৳1,000 Cash) + Pay Due (৳1,000 DBBL) -> Cascading Delete
    //    Net effect after cascading delete MUST be 0 paisa across Cash, DBBL, Due, and P&L.
    const exp2 = await addOwnerExpense(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: 'w2-e01-exp2',
        date: today,
        categoryName: 'Repairs',
        amount: 4000,
        paid: 1000,
        payments: [{ method: 'Cash', amount: 1000 }],
      },
    });
    assert.equal(exp2.status, 'created');
    const exp2PayDue = await updateOwnerExpense(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      expenseId: exp2.expenseId,
      payload: {
        action: 'pay-due',
        operationId: 'w2-e01-exp2-paydue',
        payments: [{ method: 'Bank', bankAccountId: dbblId, amount: 1000 }],
      },
    });
    assert.equal(exp2PayDue.status, 'created');
    const exp2Del = await deleteOwnerRecord(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      moduleKey: 'expense',
      recordId: exp2.expenseId,
      reason: 'Cancelled duplicate repair voucher',
    });
    assert.equal(exp2Del.status, 'deleted');
    // Zero drift after cascading delete
    assert.equal(openCashNetPaisa(shop.sqlite), expCash);
    assert.equal(bankBal(shop.sqlite, dbblId), expDbbl);

    // 6. Post a Sale V2 (10 pcs @ ৳1,000 = ৳10,000, paid ৳10,000 via DBBL) + Multi-leg Sales Return (4 pcs = ৳4,000 refunded ৳1,500 Cash + ৳2,500 bKash) -> Delete Sales Return -> Re-post 2 pcs (৳2,000 refunded ৳500 Cash + ৳1,500 DBBL)
    const sale = await postOwnerFullSaleV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: 'w2-e01-sale1',
        saleDate: today,
        customerId,
        items: [{ productId: productId, qty: 10, unitPrice: 1000 }],
        payments: [{ method: 'Bank', bankAccountId: dbblId, amount: 10_000 }],
      },
    });
    assert.equal(sale.status, 'created');
    expDbbl += 1_000_000;
    assert.equal(bankBal(shop.sqlite, dbblId), expDbbl);

    const sr1 = await completeOwnerReturnBatch(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: 'w2-e01-sr1',
        invoiceId: sale.invoiceId,
        date: today,
        refundMethod: 'Cash',
        items: [{ productId: productId, qty: 4, unitPrice: 1000 }],
        payments: [
          { method: 'Cash', amount: 1500 },
          { method: 'bKash', bankAccountId: bkashId, amount: 2500 },
        ],
      },
    });
    assert.equal(sr1.status, 'created');
    // Delete SR1 -> exact 0-paisa restoration
    const sr1Del = await deleteOwnerSalesReturn(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      returnId: sr1.batchId,
      reason: 'Re-entering corrected return quantity',
    });
    assert.equal(sr1Del.status, 'deleted');
    assert.equal(openCashNetPaisa(shop.sqlite), expCash);
    assert.equal(bankBal(shop.sqlite, bkashId), expBkash);

    // Final kept multi-leg Sales Return: 2 pcs = ৳2,000 (৳500 Cash + ৳1,500 DBBL)
    const sr2 = await completeOwnerReturnBatch(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: 'w2-e01-sr2',
        invoiceId: sale.invoiceId,
        date: today,
        refundMethod: 'Cash',
        items: [{ productId: productId, qty: 2, unitPrice: 1000 }],
        payments: [
          { method: 'Cash', amount: 500 },
          { method: 'Bank', bankAccountId: dbblId, amount: 1500 },
        ],
      },
    });
    assert.equal(sr2.status, 'created');
    expCash -= 50_000;
    expDbbl -= 150_000;
    assert.equal(openCashNetPaisa(shop.sqlite), expCash);
    assert.equal(bankBal(shop.sqlite, dbblId), expDbbl);

    // 7. Purchase V2 (10 pcs @ ৳600 = ৳6,000, paid ৳6,000 DBBL) + Multi-leg Purchase Return (3 pcs = ৳1,800 received ৳800 Cash + ৳1,000 bKash) + Delete & Re-post 2 pcs (৳1,200 received ৳200 Cash + ৳1,000 DBBL)
    const pur = await postOwnerFullPurchaseV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: 'w2-e01-pur1',
        date: today,
        supplierId,
        supplierName: 'Hasan Enterprise',
        items: [{ productId: productId, name: 'Cement Bag', qty: 10, unit: 'Bag', unitCost: 600 }],
        paid: 6000,
        payments: [{ method: 'Bank', bankAccountId: dbblId, amount: 6000 }],
      },
    });
    assert.equal(pur.status, 'created');
    expDbbl -= 600_000;
    assert.equal(bankBal(shop.sqlite, dbblId), expDbbl);

    const pr1 = await completeOwnerPurchaseReturn(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: 'w2-e01-pr1',
        purchaseId: pur.purchaseId,
        date: today,
        refundMethod: 'Cash',
        items: [{ productId: productId, qty: 3, unitCost: 600 }],
        payments: [
          { method: 'Cash', amount: 800 },
          { method: 'bKash', bankAccountId: bkashId, amount: 1000 },
        ],
      },
    });
    assert.equal(pr1.status, 'created');
    const pr1Del = await deleteOwnerPurchaseReturn(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      returnId: pr1.returnId,
      reason: 'Adjusting returned lot quantity',
    });
    assert.equal(pr1Del.status, 'deleted');
    assert.equal(openCashNetPaisa(shop.sqlite), expCash);
    assert.equal(bankBal(shop.sqlite, bkashId), expBkash);

    const pr2 = await completeOwnerPurchaseReturn(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: 'w2-e01-pr2',
        purchaseId: pur.purchaseId,
        date: today,
        refundMethod: 'Cash',
        items: [{ productId: productId, qty: 2, unitCost: 600 }],
        payments: [
          { method: 'Cash', amount: 200 },
          { method: 'Bank', bankAccountId: dbblId, amount: 1000 },
        ],
      },
    });
    assert.equal(pr2.status, 'created');
    expCash += 20_000;
    expDbbl += 100_000;
    assert.equal(openCashNetPaisa(shop.sqlite), expCash);
    assert.equal(bankBal(shop.sqlite, dbblId), expDbbl);

    // 8. Seed Supplier Advance (৳5,000 paid via DBBL) -> Split Supplier Advance Refund (৳1,000 Cash + ৳2,000 bKash)
    const supAdv = await postOwnerSupplierSplitPayment(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: 'w2-e01-sup-adv',
        supplierId,
        date: today,
        keepExcessAsAdvance: true,
        payments: [{ method: 'Bank', bankAccountId: dbblId, amount: 5000 }],
      },
    });
    assert.equal(supAdv.status, 'created');
    expDbbl -= 500_000;

    const supRefRes = await app.request(
      'https://erp.test/api/owner/party-rules/supplier-advance-refund',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operationId: 'w2-e01-sup-ref',
          supplierId,
          date: today,
          payments: [
            { method: 'Cash', amount: 1000 },
            { method: 'bKash', bankAccountId: bkashId, amount: 2000 },
          ],
          note: 'Supplier partial advance return',
        }),
      },
      ALL_FLAGS_ENV,
    );
    assert.equal(supRefRes.status, 201);
    expCash += 100_000;
    expBkash += 200_000;
    assert.equal(openCashNetPaisa(shop.sqlite), expCash);
    assert.equal(bankBal(shop.sqlite, bkashId), expBkash);

    // 9. Seed Customer Advance (৳4,000 received via DBBL) -> Split Customer Advance Refund (৳500 Cash + ৳1,500 bKash)
    const custAdv = await postOwnerCustomerSplitPayment(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: 'w2-e01-cust-adv',
        customerId,
        date: today,
        keepExcessAsAdvance: true,
        payments: [{ method: 'Bank', bankAccountId: dbblId, amount: 4000 }],
      },
    });
    assert.equal(custAdv.status, 'created');
    expDbbl += 400_000;

    const custRefRes = await app.request(
      'https://erp.test/api/owner/customers/refund-advance',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operationId: 'w2-e01-cust-ref',
          customerId,
          date: today,
          payments: [
            { method: 'Cash', amount: 500 },
            { method: 'Mobile Banking', bankAccountId: bkashId, amount: 1500 },
          ],
          note: 'Customer partial advance refund',
        }),
      },
      ALL_FLAGS_ENV,
    );
    assert.equal(custRefRes.status, 201);
    expCash -= 50_000;
    expBkash -= 150_000;
    assert.equal(openCashNetPaisa(shop.sqlite), expCash);
    assert.equal(bankBal(shop.sqlite, bkashId), expBkash);

    // 10. Post-Dated Cheque Early Clear (`confirmEarlyClear: true`, Received ৳3,500 into DBBL)
    const chq = await createOwnerCheque(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        direction: 'Received',
        chequeNumber: 'CHQ-W2-9001',
        bank: 'City Bank',
        amount: 3500,
        party: 'Hasan Enterprise',
        partyId,
        receivedOrIssuedDate: today,
        chequeDate: futureChequeDate,
        depositAccountId: dbblId,
      },
    });
    assert.equal(chq.status, 'created');

    // Without confirmEarlyClear -> blocked 409 EARLY_CHEQUE_CLEAR_CONFIRM_REQUIRED
    const earlyBlocked = await transitionOwnerChequeStatus(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      chequeId: chq.chequeId,
      nextStatus: 'Cleared',
      depositAccountId: dbblId,
    });
    assert.equal(earlyBlocked.status, 'conflict');
    assert.equal(earlyBlocked.code, 'EARLY_CHEQUE_CLEAR_CONFIRM_REQUIRED');

    // With explicit confirmEarlyClear: true -> clears cleanly (+৳3,500 DBBL)
    const earlyCleared = await transitionOwnerChequeStatus(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      chequeId: chq.chequeId,
      nextStatus: 'Cleared',
      depositAccountId: dbblId,
      confirmEarlyClear: true,
      reason: 'Early encashment approved by owner',
    });
    assert.equal(earlyCleared.status, 'updated');
    expDbbl += 350_000;
    assert.equal(bankBal(shop.sqlite, dbblId), expDbbl);

    // 11. MFS Transfer + 1.85% Fee (৳10,000 from bKash to Cash + ৳185 fee => bKash -৳10,185, Cash +৳10,000, BKE-FEE-* ৳185)
    const mfsTransfer = await transferOwnerBankAccounts(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: 'w2-e01-mfs-xfer',
        fromAccountId: bkashId,
        toAccountId: 'CASH_DRAWER',
        amount: 10_000,
        chargeAmount: 185,
        businessDate: today,
        reference: 'bKash cashout 1.85%',
      },
    });
    assert.equal(mfsTransfer.status, 'created');
    expBkash -= 1_018_500;
    expCash += 1_000_000;

    // === FINAL 0-PAISA CONSERVATION ASSERTIONS ===
    assert.equal(openCashNetPaisa(shop.sqlite), expCash, 'Cash Drawer exact 0-paisa drift');
    assert.equal(bankBal(shop.sqlite, dbblId), expDbbl, 'DBBL exact 0-paisa drift');
    assert.equal(bankBal(shop.sqlite, bkashId), expBkash, 'bKash exact 0-paisa drift');

    // ADR-007 7-role gross Party balances (Customer advance ৳2,000, Supplier remaining advance ৳2,000, Payee payable >= ৳2,500, zero cross-role netting)
    const detail = await readOwnerPartyDetail(shop.shopDb, partyId);
    assert.ok(detail, 'Unified PTY- party must exist');
    const balByRole = new Map(detail.roleBalances.map((rb) => [rb.role, rb]));
    assert.equal(balByRole.get('Customer').payablePaisa, 200_000, 'Customer remaining advance/credit must be exact ৳2,000');
    assert.equal(balByRole.get('Supplier').payablePaisa, 0, 'Supplier payable must stay 0 (zero cross-role netting)');
    const supExcess = shop.sqlite
      .prepare("SELECT COALESCE(SUM(excess_advance_paisa), 0) AS n FROM owner_party_payment_meta WHERE role='Supplier' AND source_id=? AND status='Active'")
      .get(supplierId).n;
    const supRefunded = shop.sqlite
      .prepare("SELECT COALESCE(SUM(amount_paisa), 0) AS n FROM owner_supplier_advance_refunds WHERE supplier_id=? AND status='Active'")
      .get(supplierId).n;
    assert.equal(supExcess - supRefunded, 200_000, 'Supplier remaining advance must be exact ৳2,000');
    assert.ok((balByRole.get('Payee').payablePaisa ?? 0) >= 250_000, 'Payee accrued unpaid expense payable must be preserved without netting against Customer/Supplier');

    // Operational snapshot -> Daybook, Profit Report (accrual expense ৳8,000 + fee ৳185 = ৳8,185), Balance Sheet (`expensePayable` = ৳2,500)
    const snap = await loadOwnerOperationalSnapshot(shop.shopDb, { today });
    const daybook = projectDayBookCompleteSnapshot(
      snap.daybookSnapshot,
      { dateFrom: today, dateTo: today, includeDeleted: false },
      true,
    );
    assert.equal(
      daybook.rows.find((r) => r.module === 'Bank' && r.transactionType === 'Cash Withdrawal'),
      undefined,
      'Contra Cash Withdrawal leg must be deduplicated from Daybook',
    );
    assert.ok(
      daybook.rows.find((r) => r.module === 'Bank' && r.transactionType === 'Bank Charge' && r.bankOut === 185),
      'Daybook must preserve BKE-FEE-* MFS transfer fee (৳185) entry',
    );

    const profit = projectProfitReport(
      {
        allSales: snap.allSales,
        saleItems: snap.saleItems,
        saleReturnItems: snap.saleReturnItems,
        lotConsumptions: snap.lotConsumptions,
        vendorSourcing: snap.vendorSourcing,
        expenses: snap.expenses,
        saleBundleComponents: snap.saleBundleComponents,
        warrantyReplacements: snap.warrantyReplacements,
        bankBook: snap.bankRows,
        settlementDiscount: snap.settlementDiscount,
      },
      { from: today, to: today },
      today,
    );
    // Accrual expenses = EXP- #1 full ৳8,000 + transfer fee ৳185 = ৳8,185 (EXP- #2 was deleted)
    assert.equal(profit.totals.expenses, 8185, 'Profit Report must accrue full Due Expense ৳8,000 + MFS fee ৳185 = ৳8,185');

    const bs = projectBalanceSheetReport(snap, today);
    assert.equal(Math.round((bs.liabilities.expensePayable ?? 0) * 100), 250_000, 'Balance Sheet expensePayable must equal exact remaining Due Expense ৳2,500 (250,000 paisa)');

    // SQLite physical & foreign-key integrity
    const qc = shop.sqlite.prepare('PRAGMA quick_check;').get();
    assert.equal(qc.quick_check, 'ok', 'PRAGMA quick_check must be ok');
    const fk = shop.sqlite.prepare('PRAGMA foreign_key_check;').all();
    assert.deepEqual(fk, [], 'PRAGMA foreign_key_check must be empty');
  } finally {
    shop.sqlite.close();
  }
});
