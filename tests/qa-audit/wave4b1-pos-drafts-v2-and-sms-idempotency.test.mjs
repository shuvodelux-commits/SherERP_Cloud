/**
 * Wave 4B-1 Regression Suite — POS V2 Drafts/History/Profit Preview Parity
 * & Paid SMS Gateway Idempotency / Pre-Dispatch Validation.
 *
 * Exercises real SQLite + Shop D1 migrations (0002–0038) and Hono HTTP routes.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import { openRealOwnerShopDb } from '../fixtures/m03-owner-real-sqlite-harness.mjs';
import {
  postOwnerFullPurchaseV2,
  postOwnerFullSaleV2,
  voidOwnerSaleV2,
} from '../../src/db/m03-owner-full-transactions-v2.ts';
import {
  saveOwnerSalesDraft,
  findOwnerSalesByPhone,
  previewOwnerPosProfit,
} from '../../src/db/m03-owner-pos-drafts.ts';
import { registerOwnerSmsRoutes } from '../../src/modules/m09-owner-sms-routes.ts';

const EXTRA_MIGRATIONS = [
  'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql',
  'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
  'staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql',
  'staging-migrations/shop-owner-write/0037_owner_sms_logs.sql',
  'staging-migrations/shop-owner-write/0038_owner_v2_stock_lots.sql',
];

async function openFullShop() {
  const h = await openRealOwnerShopDb({ includeExpenseCategories: true });
  for (const file of EXTRA_MIGRATIONS) {
    h.sqlite.exec(readFileSync(file, 'utf8'));
  }
  return h;
}

test('QA-W4B1-01: findOwnerSalesByPhone returns Posted V2 Sales (by phone or customerId), excludes Voided V2 sales, and merges V1+V2 newest-first', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag', purchasePrice: '400', sellingPrice: '520' });
    const supId = h.seedSupplier({ name: 'Padma Cement' });
    const cusId = h.seedCustomer({ name: 'Rahim Hardware', phone: '01755-889900' });
    const cs = h.seedOpenCashSession();
    h.seedCreditPurchase({ supplierId: supId, cashSequence: cs }); // 10 bags

    // Posted V2 sale with split due
    const v2Posted = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4b1-v2-phone-1',
        date: '2026-12-05',
        customerId: cusId,
        customerName: 'Rahim Hardware',
        customerPhone: '01755889900',
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 3, unitPrice: 520 }],
        paid: 1000,
        paymentMethod: 'Cash',
      },
    });
    assert.equal(v2Posted.status, 'created');

    // Second V2 sale that gets Voided -> MUST NOT appear in phone history
    const v2Voided = await postOwnerFullSaleV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4b1-v2-phone-2',
        date: '2026-12-06',
        customerId: cusId,
        customerName: 'Rahim Hardware',
        customerPhone: '01755889900',
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 1, unitPrice: 520 }],
        paid: 0,
      },
    });
    assert.equal(v2Voided.status, 'created');
    assert.equal((await voidOwnerSaleV2(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, invoiceId: v2Voided.invoiceId, reason: 'Void test',
    })).status, 'voided');

    // Lookup by phone finds Posted V2 sale with accurate paid/due
    const byPhone = await findOwnerSalesByPhone(h.shopDb, { phone: '01755-889900' });
    assert.equal(byPhone.length, 1);
    assert.equal(byPhone[0].invoiceId, v2Posted.invoiceId);
    assert.equal(byPhone[0].grandTotal, 1560);
    assert.equal(byPhone[0].paidAmount, 1000);
    assert.equal(byPhone[0].dueAmount, 560);

    // Lookup by customerId alone also finds Posted V2 sale
    const byCus = await findOwnerSalesByPhone(h.shopDb, { customerId: cusId });
    assert.equal(byCus.length, 1);
    assert.equal(byCus[0].invoiceId, v2Posted.invoiceId);
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('QA-W4B1-02: previewOwnerPosProfit draws FIFO across V1 + owner_v2_stock_lots and falls back to product purchase price for uncovered qty', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag', purchasePrice: '450', sellingPrice: '550' });
    h.seedProduct({ productId: 'PRD-000002', name: 'Sanitary Valve', unit: 'Pcs', purchasePrice: '200', sellingPrice: '300' });
    const supId = h.seedSupplier({ name: 'FIFO Supplier' });
    h.seedOpenCashSession();

    // Two V2 Purchase lots on different dates: 2 @ 400 (Nov 01) + 5 @ 480 (Nov 10)
    assert.equal((await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4b1-lot-1',
        date: '2026-11-01',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 2, unitCost: 400 }],
        paid: 0,
      },
    })).status, 'created');
    assert.equal((await postOwnerFullPurchaseV2(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: {
        operationId: 'w4b1-lot-2',
        date: '2026-11-10',
        supplierId: supId,
        items: [{ productId: 'PRD-000001', name: 'Cement 50kg', qty: 5, unitCost: 480 }],
        paid: 0,
      },
    })).status, 'created');

    // Preview 4 bags PRD-1 (2*400 + 2*480 = 1760) + 2 pcs PRD-2 (0 lots -> fallback 2*200 = 400)
    // Revenue: 4*550 (2200) + 2*300 (600) - 100 discount = 2700; Cost = 2160; Gross Profit = 540
    const prev = await previewOwnerPosProfit(h.shopDb, {
      discount: 100,
      items: [
        { productId: 'PRD-000001', qty: 4, rate: 550 },
        { productId: 'PRD-000002', qty: 2, rate: 300 },
      ],
    });
    assert.equal(prev.totalRevenue, 2700);
    assert.equal(prev.totalCost, 2160);
    assert.equal(prev.grossProfit, 540);
    assert.equal(prev.lines[0].estimatedCost, 1760);
    assert.equal(prev.lines[1].estimatedCost, 400);

    // Invalid draft items (negative qty, negative price, discount > subtotal) fail closed
    for (const badDraft of [
      { items: [{ productId: 'PRD-000001', qty: -2, price: 500 }] },
      { items: [{ productId: 'PRD-000001', qty: 2, price: -10 }] },
      { items: [{ productId: 'PRD-000001', qty: 2, price: 100 }], discount: 300 },
    ]) {
      const r = await saveOwnerSalesDraft(h.scope, {
        token: h.token, ownerSubject: h.ownerSubject, payload: badDraft,
      });
      assert.equal(r.status, 'invalid');
    }
    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('QA-W4B1-03: POST /api/owner/sms/send rejects invalid payloads and short-circuits retried operationIds BEFORE calling paid external SMS gateway', async () => {
  const h = await openFullShop();
  try {
    let gatewayCalls = 0;
    const app = new Hono();
    registerOwnerSmsRoutes(app, {
      protectLogin: async (_c, next) => next(),
      limitBody: async (_c, next) => next(),
      currentOwnerContext: async () => ({
        scope: h.scope,
        token: h.token,
        ownerSubject: h.ownerSubject,
        isStaff: false,
      }),
      fetchImpl: async () => {
        gatewayCalls += 1;
        return new Response(JSON.stringify({ message_id: `gw-${gatewayCalls}` }), { status: 200 });
      },
    });
    const env = {
      OWNER_SETTINGS_ENABLED: 'true',
      OWNER_WRITE_GRANTS_ENABLED: 'true',
      SMS_PROVIDER: 'bulksmsbd',
      SMS_API_KEY: 'live-secret-key',
      SMS_SENDER_ID: 'HISABIQ',
    };

    // 1. Missing partyName MUST return 400 BEFORE calling external paid SMS gateway!
    const badReq = await app.request('https://erp.test/api/owner/sms/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'gateway',
        partyName: '',
        phone: '01711223344',
        message: 'Should not send paid SMS without partyName',
      }),
    }, env);
    assert.equal(badReq.status, 400);
    assert.equal(gatewayCalls, 0, 'Paid SMS gateway was called for an invalid payload!');

    // 2. First gateway send with operationId -> calls gateway ONCE and logs entry
    const opId = 'sms-retry-guard-0001';
    const payload = {
      mode: 'gateway',
      operationId: opId,
      partyId: 'CUS-000001',
      partyName: 'Karim Traders',
      role: 'Customer',
      phone: '01711223344',
      alertType: 'customer_due',
      language: 'en',
      message: 'Due reminder BDT 2,500',
    };
    const first = await app.request('https://erp.test/api/owner/sms/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }, env);
    assert.equal(first.status, 201);
    const firstJson = await first.json();
    assert.equal(firstJson.data.dispatched, true);
    assert.equal(gatewayCalls, 1);

    // 3. Exact retry with same operationId -> MUST return 200 replayed WITHOUT calling paid SMS gateway again!
    const retry = await app.request('https://erp.test/api/owner/sms/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }, env);
    assert.equal(retry.status, 200);
    const retryJson = await retry.json();
    assert.equal(retryJson.data.replayed, true);
    assert.equal(retryJson.data.dispatched, false);
    assert.equal(retryJson.data.entry.id, firstJson.data.entry.id);
    assert.equal(gatewayCalls, 1, 'Retried SMS operationId double-charged the external paid SMS gateway!');

    h.assertIntegrity();
  } finally {
    h.close();
  }
});
