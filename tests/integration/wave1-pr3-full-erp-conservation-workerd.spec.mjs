/**
 * Wave 1 · Lane 6 (`W1-PR3-E01`):
 * Full-business-day real-SQLite D1 conservation proof spanning:
 * Day 1 Cash Session Open -> Live Bank & MFS creation -> Unified 7-role Party ->
 * Purchase V2 + Landed Extra Cost -> Fail-closed forged-bank & Staff cash-overdraft guards ->
 * Split POS Sale V2 with cash change + Credit Sale V2 -> Post-dated Cheque lifecycle ->
 * Unified Cash<->Bank/MFS Contra Transfers + BKE-FEE-* -> PTY- Customer/Supplier split payments ->
 * Vendor Issue -> Bank Expense (Payee) -> Owner Investment & Loan Received ->
 * Day 1 Close -> Day 2 Open (non-negative carry) ->
 * Exact 0-paisa conservation across Cash, Bank/MFS, Daybook, Profit Report, Balance Sheet,
 * and ADR-007 independent 7-role gross Party balances.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  addOwnerBankAccount,
  transferOwnerBankAccounts,
} from '../../src/db/m03-owner-bank-cash.ts';
import {
  postOwnerFullPurchaseV2,
  postOwnerFullSaleV2,
} from '../../src/db/m03-owner-full-transactions-v2.ts';
import {
  createOwnerCheque,
  transitionOwnerChequeStatus,
} from '../../src/db/m08-owner-cheques.ts';
import {
  postOwnerCustomerSplitPayment,
  postOwnerSupplierSplitPayment,
} from '../../src/db/m08-party-ledger-rules-engine.ts';
import { recordOwnerVendorEntry } from '../../src/db/m03-owner-staff-vendors.ts';
import {
  addOwnerExpense,
  addOwnerFinanceTransaction,
} from '../../src/db/m03-owner-expense-finance.ts';
import { createOwnerParty } from '../../src/db/m03-owner-parties-write.ts';
import { readOwnerPartyDetail } from '../../src/db/m03-owner-parties-read.ts';
import {
  closeOwnerCashSession,
  openOwnerCashSession,
} from '../../src/db/m03-owner-mvp-purchase.ts';
import { loadOwnerOperationalSnapshot } from '../../src/db/m03-owner-analytics-snapshot.ts';
import { projectDayBookCompleteSnapshot } from '../../src/modules/daybook-complete-snapshot.ts';
import { projectProfitReport } from '../../src/modules/profit-report-read.ts';
import { projectBalanceSheetReport } from '../../src/modules/balance-sheet-report-read.ts';
import { hashOpaqueSessionToken } from '../../src/auth/session-token.ts';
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
  'staging-migrations/shop-owner-write/0041_owner_installments.sql',
  'staging-migrations/shop-owner-write/0042_owner_purchase_landed_costs.sql',
  'staging-migrations/shop-owner-write/0043_owner_party_profile_photos.sql',
  'staging-migrations/shop-owner-write/0044_owner_cash_bank_transfers_and_cash_overdraft.sql',
];

const DAY1 = '2026-12-31';
const DAY1_MS = Date.parse('2026-12-31T06:00:00Z');
const DAY2 = '2027-01-01';
const CHEQUE_POST_DATE = '2027-01-05';

function execSql(sqlite, sqlText) {
  for (const chunk of sqlText.split(/--\s*next statement\b/i)) {
    const stmt = chunk.trim();
    if (stmt) sqlite.exec(stmt);
  }
}

async function seedStaffToken(shop) {
  const staffToken = 'e'.repeat(64);
  const staffHash = await hashOpaqueSessionToken(staffToken);
  const now = DAY1_MS;
  shop.sqlite.prepare(`
    INSERT OR IGNORE INTO owner_staff_roles(role_id, role_name, permissions_json, status, created_at_ms)
    VALUES ('ROL-0001', 'Cashier', '{"bank":{"view":true,"add":true}}', 'Active', ?)
  `).run(now);
  shop.sqlite.prepare(`
    INSERT INTO owner_staff_users(user_id, full_name, mobile, role_name, password_hash, status, auth_version, created_at_ms, updated_at_ms)
    VALUES ('STF-0001', 'Cashier Karim', '01799000011', 'Cashier', ?, 'Active', 1, ?, ?)
  `).run('f'.repeat(64), now, now);
  shop.sqlite.prepare(`
    INSERT INTO owner_staff_sessions(token_hash, shop_id, user_id, user_auth_version, role_name, created_at_ms, last_activity_at_ms, expires_at_ms)
    VALUES (?, ?, 'STF-0001', 1, 'Cashier', ?, ?, ?)
  `).run(staffHash, shop.scope.shopId, now, now, now + 86_400_000);
  return staffToken;
}

function getBankBalancePaisa(sqlite, accountId) {
  return Number(
    sqlite.prepare('SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id = ?').get(accountId)
      ?.current_balance_paisa ?? 0,
  );
}

function getCashNetPaisa(sqlite) {
  const carried = Number(
    sqlite.prepare('SELECT carried_opening_paisa FROM owner_mvp_cash_sessions ORDER BY sequence ASC LIMIT 1').get()
      ?.carried_opening_paisa ?? 0,
  );
  const delta = Number(
    sqlite.prepare('SELECT COALESCE(SUM(credit_paisa - debit_paisa), 0) AS net FROM owner_cash_book').get()?.net ?? 0,
  );
  return carried + delta;
}

test('W1-PR3-E01: Full-business-day Wave 1 conservation proof (0-paisa drift across D1, Daybook, Profit, Balance Sheet & 7-role ADR-007)', async () => {
  const shop = await openRealOwnerShopDb({ includeExpenseCategories: true });
  try {
    for (const rel of EXTRA_MIGRATIONS) {
      execSql(shop.sqlite, readFileSync(join(REPO, rel), 'utf8'));
    }
    shop.sqlite.exec(`INSERT OR REPLACE INTO settings(key, value) VALUES ('Require Cash Session', 'true')`);
    shop.sqlite.exec(`INSERT OR REPLACE INTO settings(key, value) VALUES ('Enable Purchase Extra Costs', 'true')`);
    shop.sqlite.exec(`INSERT OR REPLACE INTO settings(key, value) VALUES ('Currency Symbol', '৳')`);
    shop.seedProduct({ productId: 'PRD-000001', name: 'Inverter 1.5kW', unit: 'Pcs' });
    shop.sqlite.prepare(
      "UPDATE products SET purchase_price_text = '1000.00', selling_price_text = '1800.00' WHERE product_id = 'PRD-000001'",
    ).run();

    // 1. Day 1 Cash Session Open with ৳10,000 float
    const openDay1 = await openOwnerCashSession(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      operationId: crypto.randomUUID(),
      openingCash: '10000',
      notes: 'Day 1 float',
    });
    assert.equal(openDay1.status, 'started');

    // 2. Create Live Money Accounts: DBBL Main (৳50,000) and bKash Merchant (৳20,000)
    const dbbl = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'DBBL Main', bankName: 'DBBL', accountType: 'Bank', openingBalance: 50000 },
    });
    assert.equal(dbbl.status, 'created');
    const bkash = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'bKash Merchant', bankName: 'bKash', accountType: 'MFS', openingBalance: 20000 },
    });
    assert.equal(bkash.status, 'created');

    // 3. Create Unified 7-role Party (PTY-*)
    const partyRes = await createOwnerParty(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      input: {
        operationId: crypto.randomUUID(),
        displayName: 'Karim Enterprise 7-Role',
        phone: '01711888999',
        address: 'Dhaka',
        roles: ['Customer', 'Supplier', 'Vendor', 'Owner', 'Lender', 'Borrower', 'Payee'],
      },
    });
    assert.equal(partyRes.status, 'created');
    const ptyId = partyRes.partyId;
    const srcIds = partyRes.sourceIds;

    // 4. Purchase V2: 10 units @ ৳1,000 + ৳500 landed extraCost (DBBL) => ৳1,050/unit landed FIFO cost
    //    Paid: ৳3,000 Cash + ৳4,000 DBBL, remaining Supplier Due = ৳3,000
    const purchaseRes = await postOwnerFullPurchaseV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: 'e01-pur-1',
        date: DAY1,
        supplierId: srcIds.Supplier,
        supplierName: 'Karim Enterprise 7-Role',
        items: [{ productId: 'PRD-000001', name: 'Inverter 1.5kW', qty: 10, unit: 'Pcs', unitCost: 1000 }],
        extraCosts: [{ label: 'Freight', amount: 500, paymentMethod: 'Bank', bankAccountId: dbbl.id }],
        paid: 7000,
        payments: [
          { method: 'Cash', amount: 3000 },
          { method: 'Bank', bankAccountId: dbbl.id, amount: 4000 },
        ],
      },
    });
    assert.equal(purchaseRes.status, 'created', JSON.stringify(purchaseRes));
    assert.equal(getCashNetPaisa(shop.sqlite), 700_000);
    assert.equal(getBankBalancePaisa(shop.sqlite, dbbl.id), 4_550_000); // 50,000 - 4,000 - 500

    // 5. Negative Guard Checks: forged bank ID & Staff Cash Overdraft MUST fail closed (0 drift)
    const forgedSale = await postOwnerFullSaleV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: 'e01-sale-forged',
        date: DAY1,
        customerId: srcIds.Customer,
        customerName: 'Karim Enterprise 7-Role',
        total: 1800,
        paid: 1800,
        payments: [{ method: 'Bank', bankAccountId: 'acc-dbl', amount: 1800 }],
        items: [{ productId: 'PRD-000001', name: 'Inverter 1.5kW', qty: 1, unit: 'Pcs', rate: 1800, lineTotal: 1800 }],
      },
    });
    assert.equal(forgedSale.status, 'conflict');
    assert.equal(forgedSale.code, 'ACTIVE_BANK_ACCOUNT_REQUIRED');

    const staffToken = await seedStaffToken(shop);
    const staffOverdraft = await transferOwnerBankAccounts({ ...shop.scope, isStaff: true }, {
      token: staffToken,
      ownerSubject: 'staff:STF-0001',
      isStaff: true,
      payload: {
        fromAccountId: 'CASH_DRAWER',
        toAccountId: dbbl.id,
        amount: 99000,
        allowCashOverdraft: true,
        date: DAY1,
      },
    });
    assert.ok(['denied', 'conflict'].includes(staffOverdraft.status), `Staff overdraft must be blocked, got ${staffOverdraft.status}`);
    assert.equal(getCashNetPaisa(shop.sqlite), 700_000);
    assert.equal(getBankBalancePaisa(shop.sqlite, dbbl.id), 4_550_000);
    assert.equal(shop.sqlite.prepare('SELECT COUNT(*) AS n FROM owner_v2_sales').get().n, 0);

    // 6a. POS Sale V2 #1: 4 units @ ৳1,800 = ৳7,200, split ৳4,500 Cash + ৳3,000 bKash (৳300 cash change -> net Cash +৳4,200)
    const sale1 = await postOwnerFullSaleV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: 'e01-sale-1',
        date: DAY1,
        customerId: srcIds.Customer,
        customerName: 'Karim Enterprise 7-Role',
        total: 7200,
        paid: 7200,
        payments: [
          { method: 'Cash', amount: 4500 },
          { method: 'bKash', bankAccountId: bkash.id, amount: 3000 },
        ],
        items: [{ productId: 'PRD-000001', name: 'Inverter 1.5kW', qty: 4, unit: 'Pcs', rate: 1800, lineTotal: 7200 }],
      },
    });
    assert.equal(sale1.status, 'created', JSON.stringify(sale1));
    assert.equal(getCashNetPaisa(shop.sqlite), 1_120_000); // 7,000 + 4,200
    assert.equal(getBankBalancePaisa(shop.sqlite, bkash.id), 2_300_000); // 20,000 + 3,000

    // 6b. POS Sale V2 #2: 2 units @ ৳1,800 = ৳3,600 on credit (Customer Receivable ৳3,600)
    const sale2 = await postOwnerFullSaleV2(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: 'e01-sale-2',
        date: DAY1,
        customerId: srcIds.Customer,
        customerName: 'Karim Enterprise 7-Role',
        total: 3600,
        paid: 0,
        items: [{ productId: 'PRD-000001', name: 'Inverter 1.5kW', qty: 2, unit: 'Pcs', rate: 1800, lineTotal: 3600 }],
      },
    });
    assert.equal(sale2.status, 'created', JSON.stringify(sale2));

    // 7. Post-dated Cheque Lifecycle (৳1,000)
    const chq = await createOwnerCheque(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      nowMs: DAY1_MS,
      payload: {
        operationId: 'e01-chq-1',
        direction: 'Received',
        chequeNumber: 'CHQ-E01-9001',
        bankName: 'DBBL',
        partyId: ptyId,
        partyName: 'Karim Enterprise 7-Role',
        amount: 1000,
        issueDate: DAY1,
        chequeDate: CHEQUE_POST_DATE,
      },
    });
    assert.equal(chq.status, 'created', JSON.stringify(chq));
    assert.equal(getBankBalancePaisa(shop.sqlite, dbbl.id), 4_550_000); // Pending = ৳0 delta

    const earlyBlocked = await transitionOwnerChequeStatus(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      chequeId: chq.chequeId,
      nextStatus: 'Cleared',
      depositAccountId: dbbl.id,
      nowMs: DAY1_MS,
    });
    assert.equal(earlyBlocked.status, 'conflict');
    assert.equal(earlyBlocked.code, 'EARLY_CHEQUE_CLEAR_CONFIRM_REQUIRED');

    const earlyOk = await transitionOwnerChequeStatus(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      chequeId: chq.chequeId,
      nextStatus: 'Cleared',
      depositAccountId: dbbl.id,
      confirmEarlyClear: true,
      nowMs: DAY1_MS,
    });
    assert.equal(earlyOk.status, 'updated', JSON.stringify(earlyOk));
    assert.equal(getBankBalancePaisa(shop.sqlite, dbbl.id), 4_650_000); // 45,500 + 1,000

    // 8. Unified Contra Transfers + Fee
    const trf1 = await transferOwnerBankAccounts(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: 'e01-trf-1',
        fromAccountId: 'CASH_DRAWER',
        toAccountId: dbbl.id,
        amount: 5000,
        date: DAY1,
        notes: 'Deposit to DBBL',
      },
    });
    assert.equal(trf1.status, 'created', JSON.stringify(trf1));

    const trf2 = await transferOwnerBankAccounts(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        operationId: 'e01-trf-2',
        fromAccountId: bkash.id,
        toAccountId: 'CASH_DRAWER',
        amount: 10000,
        chargeAmount: 185,
        date: DAY1,
        notes: 'bKash cashout with 1.85% fee',
      },
    });
    assert.equal(trf2.status, 'created', JSON.stringify(trf2));
    assert.equal(getCashNetPaisa(shop.sqlite), 1_620_000); // 11,200 - 5,000 + 10,000
    assert.equal(getBankBalancePaisa(shop.sqlite, dbbl.id), 5_150_000); // 46,500 + 5,000
    assert.equal(getBankBalancePaisa(shop.sqlite, bkash.id), 1_281_500); // 23,000 - 10,185

    // 9a. Customer split payment via PTY- ID (৳600 Cash + ৳400 bKash) -> Receivable ৳3,600 -> ৳2,600
    const cusPay = await postOwnerCustomerSplitPayment(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        customerId: ptyId,
        date: DAY1,
        payments: [
          { method: 'Cash', amount: 600 },
          { method: 'Mobile Banking', bankAccountId: bkash.id, amount: 400 },
        ],
      },
    });
    assert.equal(cusPay.status, 'created', JSON.stringify(cusPay));

    // 9b. Supplier payment via PTY- ID (৳1,000 DBBL) -> Payable ৳3,000 -> ৳2,000
    const supPay = await postOwnerSupplierSplitPayment(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        supplierId: ptyId,
        date: DAY1,
        payments: [{ method: 'Bank', bankAccountId: dbbl.id, amount: 1000 }],
      },
    });
    assert.equal(supPay.status, 'created', JSON.stringify(supPay));

    // 9c. Vendor Issue (1 unit @ ৳1,200) -> Vendor Receivable ৳1,200, Stock 4 -> 3
    const vndIssue = await recordOwnerVendorEntry(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      vendorId: srcIds.Vendor,
      entryType: 'Vendor Issue',
      items: [{ productId: 'PRD-000001', qty: 1, unitValue: 1200 }],
      entryDate: DAY1,
      note: 'Issued sample unit',
    });
    assert.equal(vndIssue.status, 'created', JSON.stringify(vndIssue));

    // 9d. Operating Expense (Rent ৳2,000 via DBBL, payee = PTY- Payee role)
    const expRes = await addOwnerExpense(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        date: DAY1,
        categoryName: 'Rent',
        payeeId: ptyId,
        payeeName: 'Karim Enterprise 7-Role',
        amount: 2000,
        paymentMethod: 'Bank',
        bankAccountId: dbbl.id,
        notes: 'Shop rent',
      },
    });
    assert.equal(expRes.status, 'created', JSON.stringify(expRes));

    // 9e. Finance: Owner Investment (৳5,000 DBBL) + Loan Received (৳8,000 Cash) on same PTY-
    const ownerInv = await addOwnerFinanceTransaction(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        personId: ptyId,
        roleType: 'Owner',
        type: 'Owner Investment',
        amount: 5000,
        date: DAY1,
        paymentMethod: 'Bank',
        bankAccountId: dbbl.id,
        notes: 'Additional capital',
      },
    });
    assert.equal(ownerInv.status, 'created', JSON.stringify(ownerInv));

    const loanRec = await addOwnerFinanceTransaction(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        personId: ptyId,
        roleType: 'Lender',
        type: 'Loan Received',
        amount: 8000,
        date: DAY1,
        paymentMethod: 'Cash',
        notes: 'Working capital loan',
      },
    });
    assert.equal(loanRec.status, 'created', JSON.stringify(loanRec));

    // 10. Verify exact 0-paisa balances BEFORE closing Day 1
    const finalCashPaisa = getCashNetPaisa(shop.sqlite);
    const finalDbblPaisa = getBankBalancePaisa(shop.sqlite, dbbl.id);
    const finalBkashPaisa = getBankBalancePaisa(shop.sqlite, bkash.id);

    assert.equal(finalCashPaisa, 2_480_000, 'Cash drawer must equal exact ৳24,800.00');
    assert.equal(finalDbblPaisa, 5_350_000, 'DBBL Main must equal exact ৳53,500.00');
    assert.equal(finalBkashPaisa, 1_321_500, 'bKash Merchant must equal exact ৳13,215.00');

    // Total Money Conservation: Start(80,000) + Inflows(22,200) - Outflows(10,500) - Fee(185) = 91,515
    const startTotal = 1_000_000 + 5_000_000 + 2_000_000;
    const externalInflows = 720_000 + 100_000 + 100_000 + 500_000 + 800_000;
    const externalOutflows = 700_000 + 50_000 + 100_000 + 200_000;
    const mfsFees = 18_500;
    assert.equal(
      finalCashPaisa + finalDbblPaisa + finalBkashPaisa,
      startTotal + externalInflows - externalOutflows - mfsFees,
      'Total money conservation must hold to exact 0 paisa',
    );

    // Close Day 1 & Open Day 2 (verify carried opening cash === exact non-negative closing cash)
    const closeDay1 = await closeOwnerCashSession(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      operationId: crypto.randomUUID(),
      countedCash: '24800',
      notes: 'Exact balanced close',
    });
    assert.equal(closeDay1.status, 'closed', JSON.stringify(closeDay1));

    const openDay2 = await openOwnerCashSession(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      operationId: crypto.randomUUID(),
      openingCash: '24800',
      notes: 'Day 2 carry',
    });
    assert.equal(openDay2.status, 'started', JSON.stringify(openDay2));
    const day2Row = shop.sqlite
      .prepare('SELECT carried_opening_paisa FROM owner_mvp_cash_sessions ORDER BY sequence DESC LIMIT 1')
      .get();
    assert.equal(Number(day2Row.carried_opening_paisa), 2_480_000);

    // 11. Reports & ADR-007 7-Role Independent Separation Proofs
    const snap = await loadOwnerOperationalSnapshot(shop.shopDb, { today: DAY1 });

    // 11a. Daybook: contra transfers deduplicated, BKE-FEE- ৳185 visible
    const daybook = projectDayBookCompleteSnapshot(
      snap.daybookSnapshot,
      { dateFrom: DAY1, dateTo: DAY1, includeDeleted: false },
      true,
    );
    assert.equal(
      daybook.rows.find((r) => r.module === 'Bank' && r.transactionType === 'Cash Deposit'),
      undefined,
      'Contra Cash Deposit leg must be deduplicated from Daybook',
    );
    assert.equal(
      daybook.rows.find((r) => r.module === 'Bank' && r.transactionType === 'Cash Withdrawal'),
      undefined,
      'Contra Cash Withdrawal leg must be deduplicated from Daybook',
    );
    assert.ok(
      daybook.rows.find((r) => r.module === 'Bank' && r.transactionType === 'Bank Charge' && r.bankOut === 185),
      'BKE-FEE- ৳185 Bank Charge MUST stay visible in Daybook',
    );

    // 11b. Profit Report: Revenue ৳10,800, FIFO COGS ৳6,300, Gross ৳4,500, Expenses ৳2,185 (Rent + Fee), Net ৳2,315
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
      { from: DAY1, to: DAY1 },
      DAY1,
    );
    assert.equal(profit.totals.netRevenue, 10800);
    assert.equal(profit.totals.cogs, 6300);
    assert.equal(profit.totals.grossProfit, 4500);
    assert.equal(profit.totals.expenses, 2185);
    assert.equal(profit.totals.netProfit, 2315);

    // 11c. Balance Sheet: Bank + MFS + Inventory + Finance equity/loan exact conservation
    const bs = projectBalanceSheetReport(snap, DAY2);
    assert.equal(bs.assets.bank, 53500);
    assert.equal(bs.assets.mobileBanking, 13215);
    assert.equal(bs.equity.ownerCapital, 5000);
    assert.equal(bs.liabilities.outstandingLoan, 8000);

    // 11d. ADR-007 7-Role Independent Gross Party Balances (ZERO cross-role netting)
    const detail = await readOwnerPartyDetail(shop.shopDb, ptyId);
    assert.ok(detail, 'Unified PTY- party must exist');
    assert.equal(detail.roles.length, 7);
    const balByRole = new Map(detail.roleBalances.map((rb) => [rb.role, rb]));
    assert.equal(balByRole.get('Customer').receivablePaisa, 260_000, 'Customer Receivable = ৳2,600 (gross)');
    assert.equal(balByRole.get('Customer').payablePaisa, 0);
    assert.equal(balByRole.get('Supplier').payablePaisa, 200_000, 'Supplier Payable = ৳2,000 (gross)');
    assert.equal(balByRole.get('Supplier').receivablePaisa, 0);
    assert.equal(balByRole.get('Vendor').receivablePaisa, 120_000, 'Vendor Receivable = ৳1,200 (gross)');
    assert.equal(balByRole.get('Owner').payablePaisa, 500_000, 'Owner Capital = ৳5,000');
    assert.equal(balByRole.get('Lender').payablePaisa, 800_000, 'Lender Payable = ৳8,000');
    assert.equal(balByRole.get('Borrower').receivablePaisa, 0);
    assert.equal(balByRole.get('Payee').payablePaisa, 0, 'Payee role alone creates zero payable');

    // 11e. SQLite structural integrity
    assert.equal(shop.sqlite.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    assert.deepEqual(shop.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    shop.sqlite.close();
  }
});
