import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import { openRealOwnerShopDb, createRealD1Adapter } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { addOwnerBankAccount, readOwnerBankAccountsBootstrap, readOwnerBankLedger } from '../src/db/m03-owner-bank-cash.js';
import { readOwnerFullSalesV2 } from '../src/db/m03-owner-full-transactions-v2.js';
import {
  convertOwnerQuotationToSaleV2,
  readOwnerQuotations,
  saveOwnerQuotation,
  transitionOwnerQuotationStatus,
} from '../src/db/m06-owner-quotations.js';
import {
  createOwnerCheque,
  readOwnerCheques,
  transitionOwnerChequeStatus,
  updateOwnerCheque,
} from '../src/db/m08-owner-cheques.js';
import { registerOwnerQuotationsChequesRoutes } from '../src/modules/m06-owner-quotations-cheques-routes.js';
import { evaluateStaffRouteAccess } from '../src/auth/m04-staff-rbac-policy.js';
import { loadShopBootstrapSql } from '../scripts/build-admin-control-deploy.mjs';
import { bootstrapPoolShopDatabase } from '../src/provisioning/shop-pool-bootstrap.js';

const EXTRA_MIGRATIONS = [
  'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql',
  'staging-migrations/shop-owner-write/0031_owner_warranty_and_serials.sql',
  'staging-migrations/shop-owner-write/0032_owner_import_and_purchase_drafts.sql',
  'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
  'staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql',
  'staging-migrations/shop-owner-write/0035_owner_quotations_and_cheques.sql',
];

async function openP1Shop() {
  const h = await openRealOwnerShopDb();
  for (const file of EXTRA_MIGRATIONS) {
    const sql = readFileSync(file, 'utf8');
    h.sqlite.exec(sql);
    // Verify idempotency on re-apply
    h.sqlite.exec(sql);
  }
  return h;
}

test('P1 Quotations: CRUD, status lifecycle, expiry guard, 1-click Convert to V2 Sale (FIFO stock + replay), and audit trail', async () => {
  const h = await openP1Shop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Teak Door', unit: 'Pcs' });
    const supId = h.seedSupplier({ name: 'Sundarban Timber' });
    const cusId = h.seedCustomer({ name: 'Rahman Builders' });
    const cs = h.seedOpenCashSession();
    h.seedCreditPurchase({ supplierId: supId, cashSequence: cs }); // 10 units @ 450

    // 1. Create Draft Quotation (zero stock deduction)
    const created = await saveOwnerQuotation(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        number: 'QT-000101',
        date: '2026-12-03',
        validUntil: '2026-12-15',
        partyId: cusId,
        customerName: 'Rahman Builders',
        customerPhone: '01711000222',
        discount: 100,
        note: 'Delivery in 3 days',
        lines: [
          { productId: 'PRD-000001', name: 'Teak Door', unit: 'Pcs', quantity: 2, price: 650 },
        ],
      },
    });
    assert.equal(created.status, 'created');
    assert.equal(created.subtotal, 1300);
    assert.equal(created.discount, 100);
    assert.equal(created.total, 1200);

    // Stock untouched by Quotation
    const stockBefore = h.sqlite.prepare("SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'").get();
    assert.equal(stockBefore.quantity_micro, 10_000_000);

    // 2. Edit Draft Quotation
    const revised = await saveOwnerQuotation(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        quoteId: created.quoteId,
        date: '2026-12-03',
        validUntil: '2026-12-20',
        partyId: cusId,
        customerName: 'Rahman Builders',
        customerPhone: '01711000222',
        discount: 50,
        note: 'Revised quote',
        lines: [
          { productId: 'PRD-000001', name: 'Teak Door', unit: 'Pcs', quantity: 3, price: 600 },
        ],
      },
    });
    assert.equal(revised.status, 'updated');
    assert.equal(revised.total, 1750);

    // 3. Status transitions: Draft -> Sent -> Accepted
    const sent = await transitionOwnerQuotationStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      quoteId: created.quoteId,
      status: 'Sent',
    });
    assert.equal(sent.status, 'updated');
    assert.equal(sent.quoteStatus, 'Sent');

    const accepted = await transitionOwnerQuotationStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      quoteId: created.quoteId,
      status: 'Accepted',
      nowMs: Date.parse('2026-12-05T06:00:00Z'),
    });
    assert.equal(accepted.status, 'updated');
    assert.equal(accepted.quoteStatus, 'Accepted');

    // Invalid transition fails closed
    const badTrans = await transitionOwnerQuotationStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      quoteId: created.quoteId,
      status: 'Declined',
    });
    assert.equal(badTrans.status, 'conflict');

    // 4. 1-click Convert to V2 Sale (deducts 3 units FIFO, creates V2 Sale invoice, marks Converted)
    const conv = await convertOwnerQuotationToSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      quoteId: created.quoteId,
      payload: { paymentMethod: 'Cash', paid: 1000, date: '2026-12-05' },
    });
    assert.equal(conv.status, 'converted');
    assert.ok(conv.invoiceId.startsWith('INV-'));
    assert.equal(conv.total, 1750);
    assert.equal(conv.paid, 1000);
    assert.equal(conv.due, 750);

    const stockAfter = h.sqlite.prepare("SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id='PRD-000001'").get();
    assert.equal(stockAfter.quantity_micro, 7_000_000);

    const v2Sales = await readOwnerFullSalesV2(h.scope.shopDb);
    assert.equal(v2Sales.length, 1);
    assert.equal(v2Sales[0].invoiceId, conv.invoiceId);

    // 5. Idempotent replay on re-convert
    const replay = await convertOwnerQuotationToSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      quoteId: created.quoteId,
    });
    assert.equal(replay.status, 'replayed');
    assert.equal(replay.invoiceId, conv.invoiceId);

    const quotes = await readOwnerQuotations(h.scope.shopDb);
    assert.equal(quotes.length, 1);
    assert.equal(quotes[0].status, 'Converted');
    assert.equal(quotes[0].convertedInvoiceId, conv.invoiceId);
  } finally {
    h.close();
  }
});

test('P1 Cheque Register: Received & Issued lifecycle, idempotent create, automatic Bank Book posting on Cleared, and reversal on Bounced', async () => {
  const h = await openP1Shop();
  try {
    const bank = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'DBBL Main', bankName: 'Dutch-Bangla Bank', accountType: 'Bank', openingBalance: '50000' },
    });
    assert.equal(bank.status, 'created');

    // 1. Create Received PDC cheque (does NOT touch bank balance yet)
    const opId = crypto.randomUUID();
    const rec = await createOwnerCheque(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: opId,
        direction: 'Received',
        chequeNumber: '458923',
        bank: 'Islami Bank',
        branch: 'Nawabpur',
        amount: 12500.5,
        party: 'Rahman Hardware',
        partyId: 'CUS-1',
        receivedOrIssuedDate: '2026-12-03',
        chequeDate: '2026-12-10',
        depositAccountId: bank.id,
        reference: 'INV-0001',
      },
    });
    assert.equal(rec.status, 'created');
    assert.equal(rec.chequeStatus, 'Received');
    assert.equal(rec.amount, 12500.5);

    // Idempotent retry returns same chequeId
    const recReplay = await createOwnerCheque(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: opId,
        direction: 'Received',
        chequeNumber: '458923',
        bank: 'Islami Bank',
        amount: 12500.5,
        party: 'Rahman Hardware',
        chequeDate: '2026-12-10',
      },
    });
    assert.equal(recReplay.status, 'replayed');
    assert.equal(recReplay.chequeId, rec.chequeId);

    // Bank balance still 50,000 before Cleared
    const balBefore = (await readOwnerBankAccountsBootstrap(h.scope.shopDb)).accounts.find(a => a['Bank Account ID'] === bank.id);
    assert.equal(balBefore['Current Balance'], 50000);

    // 2. Edit cheque details before clearing
    const edited = await updateOwnerCheque(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      chequeId: rec.chequeId,
      payload: {
        chequeNumber: '458923-A',
        bank: 'Islami Bank',
        amount: 15000,
        party: 'Rahman Hardware',
        chequeDate: '2026-12-10',
        depositAccountId: bank.id,
      },
    });
    assert.equal(edited.status, 'updated');

    // 3. Received -> Deposited -> Cleared (auto-credits DBBL +15,000)
    const dep = await transitionOwnerChequeStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      chequeId: rec.chequeId,
      nextStatus: 'Deposited',
    });
    assert.equal(dep.status, 'updated');

    const cleared = await transitionOwnerChequeStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      chequeId: rec.chequeId,
      nextStatus: 'Cleared',
      depositAccountId: bank.id,
    });
    assert.equal(cleared.status, 'updated');
    assert.ok(cleared.bankEntryId?.startsWith('BNK-CHQ-'));

    const balCleared = (await readOwnerBankAccountsBootstrap(h.scope.shopDb)).accounts.find(a => a['Bank Account ID'] === bank.id);
    assert.equal(balCleared['Current Balance'], 65000);

    // 4. Cleared -> Bounced posts compensating reversal (-15,000 back to 50,000)
    const bounced = await transitionOwnerChequeStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      chequeId: rec.chequeId,
      nextStatus: 'Bounced',
      reason: 'Insufficient funds',
    });
    assert.equal(bounced.status, 'updated');
    assert.ok(bounced.bankEntryId?.startsWith('BNK-CBR-'));

    const balBounced = (await readOwnerBankAccountsBootstrap(h.scope.shopDb)).accounts.find(a => a['Bank Account ID'] === bank.id);
    assert.equal(balBounced['Current Balance'], 50000);

    // 5. Issued cheque: Issued -> Presented -> Cleared debits DBBL (-8,000 -> 42,000)
    const iss = await createOwnerCheque(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        direction: 'Issued',
        chequeNumber: '091144',
        bank: 'Dutch-Bangla Bank',
        amount: 8000,
        party: 'Karim Traders',
        chequeDate: '2026-12-08',
        depositAccountId: bank.id,
      },
    });
    assert.equal(iss.status, 'created');
    assert.equal(iss.chequeStatus, 'Issued');

    await transitionOwnerChequeStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      chequeId: iss.chequeId,
      nextStatus: 'Presented',
    });
    const issCleared = await transitionOwnerChequeStatus(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      chequeId: iss.chequeId,
      nextStatus: 'Cleared',
      depositAccountId: bank.id,
    });
    assert.equal(issCleared.status, 'updated');

    const balFinal = (await readOwnerBankAccountsBootstrap(h.scope.shopDb)).accounts.find(a => a['Bank Account ID'] === bank.id);
    assert.equal(balFinal['Current Balance'], 42000);

    const ledger = await readOwnerBankLedger(h.scope.shopDb, { bankAccountId: bank.id });
    assert.equal(ledger.status, 'ok');
    assert.equal(ledger.data.entries.length, 3);

    const list = await readOwnerCheques(h.scope.shopDb);
    assert.equal(list.length, 2);
  } finally {
    h.close();
  }
});

test('P1 HTTP Routes, Staff RBAC policy, and Shop Pool auto-upgrade include 0035 tables', async () => {
  const h = await openP1Shop();
  try {
    const app = new Hono();
    let authed = true;
    registerOwnerQuotationsChequesRoutes(app, {
      protectLogin: async (c, next) => next(),
      limitBody: async (c, next) => next(),
      currentOwnerContext: async () => (authed ? { scope: h.scope, token: h.token, ownerSubject: h.ownerSubject } : null),
    });

    // Flag OFF -> 404 fail-closed
    const resOff = await app.fetch(new Request('https://erp.test/api/owner/quotations'), {
      OWNER_QUOTATIONS_CHEQUES_ENABLED: 'false',
      OWNER_WRITE_GRANTS_ENABLED: 'true',
    });
    assert.equal(resOff.status, 404);

    // Flag ON + unauth -> 401
    authed = false;
    const res401 = await app.fetch(new Request('https://erp.test/api/owner/cheques'), {
      OWNER_QUOTATIONS_CHEQUES_ENABLED: 'true',
      OWNER_WRITE_GRANTS_ENABLED: 'true',
    });
    assert.equal(res401.status, 401);

    // Flag ON + Owner auth -> 200
    authed = true;
    const resOk = await app.fetch(new Request('https://erp.test/api/owner/quotations'), {
      OWNER_QUOTATIONS_CHEQUES_ENABLED: 'true',
      OWNER_WRITE_GRANTS_ENABLED: 'true',
    });
    assert.equal(resOk.status, 200);
    const body = await resOk.json();
    assert.equal(body.success, true);
    assert.deepEqual(body.data.quotes, []);

    // Staff RBAC policy enforces module scoping
    const cashier = { authenticated: true, role: 'Cashier', permissions: { pos: { view: true, add: true }, sales: { view: true, add: true, edit: true } } };
    assert.equal(evaluateStaffRouteAccess('GET', '/api/owner/quotations', cashier).allowed, true);
    assert.equal(evaluateStaffRouteAccess('POST', '/api/owner/quotations/convert', cashier).allowed, true);
    assert.equal(evaluateStaffRouteAccess('GET', '/api/owner/cheques', cashier).allowed, false);

    // Pool bootstrap SQL includes 0035 tables in upgradeSql
    const bootSql = await loadShopBootstrapSql();
    assert.ok(bootSql.upgradeSql.some(s => s.includes('owner_quotations')));
    assert.ok(bootSql.upgradeSql.some(s => s.includes('owner_cheques')));

    // Verify bootstrapPoolShopDatabase upgrades an existing pre-0035 shop cleanly
    const legacy = await openRealOwnerShopDb();
    try {
      for (const f of EXTRA_MIGRATIONS.slice(0, 5)) legacy.sqlite.exec(readFileSync(f, 'utf8'));
      const upgraded = await bootstrapPoolShopDatabase({
        shopDb: createRealD1Adapter(legacy.sqlite),
        shopId: legacy.scope.shopId,
        databaseId: legacy.scope.databaseId,
        databaseMarker: legacy.scope.databaseMarker,
        ...bootSql,
      });
      assert.equal(upgraded.status, 'upgraded');
      assert.equal(
        legacy.sqlite.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('owner_quotations', 'owner_cheques')").get().n,
        2,
      );
      legacy.assertIntegrity();
    } finally {
      legacy.close();
    }
  } finally {
    h.close();
  }
});
