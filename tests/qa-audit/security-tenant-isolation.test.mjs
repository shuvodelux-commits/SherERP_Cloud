import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openRealOwnerShopDb } from '../fixtures/m03-owner-real-sqlite-harness.mjs';
import publicWorker from '../../src/index.js';
import { rpcRegistry } from '../../src/rpc/registry.js';
import { postOwnerFullSaleV2, postOwnerFullPurchaseV2 } from '../../src/db/m03-owner-full-transactions-v2.js';
import { addOwnerBankAccount } from '../../src/db/m03-owner-bank-cash.js';
import { createOwnerCheque } from '../../src/db/m08-owner-cheques.js';
import { deleteOwnerRecord } from '../../src/db/m03-owner-delete-engine.js';
import { createOwnerUser, deleteOwnerUser, addOwnerRole } from '../../src/db/m03-owner-staff-vendors.js';

const EXTRA_MIGRATIONS = [
  'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql',
  'staging-migrations/shop-owner-write/0031_owner_warranty_and_serials.sql',
  'staging-migrations/shop-owner-write/0032_owner_import_and_purchase_drafts.sql',
  'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql',
  'staging-migrations/shop-owner-write/0034_owner_full_transactions_v2.sql',
  'staging-migrations/shop-owner-write/0035_owner_quotations_and_cheques.sql',
];

async function openFullShop() {
  const h = await openRealOwnerShopDb();
  for (const file of EXTRA_MIGRATIONS) {
    h.sqlite.exec(readFileSync(file, 'utf8'));
  }
  return h;
}

test('QA-SEC-01: Public Worker fails closed for /api/rpc and RPC allowlist is empty (no arbitrary dispatch)', async () => {
  assert.equal(Object.keys(rpcRegistry).length, 0, 'Public RPC registry must stay empty');
  const req = new Request('https://example.test/api/rpc', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fn: 'postOwnerFullSaleV2', args: [] }),
  });
  const res = await publicWorker.fetch(req, {});
  assert.ok(res.status >= 400 && res.status < 600, `Expected fail-closed HTTP 4xx/5xx, got ${res.status}`);
  const body = await res.json().catch(() => ({}));
  assert.notEqual(body.ok, true);
});

test('QA-SEC-02: SQL-time write grant enforcement rejects missing, wrong, revoked, and expired tokens with ZERO DB writes', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    h.seedOpenCashSession();

    const salePayload = {
      operationId: 'qa-sec-denied-1',
      date: '2026-11-28',
      items: [{ productId: 'PRD-000001', name: 'Cement', qty: 1, unitPrice: 500 }],
      paid: 0,
    };

    // 1. Missing / wrong token
    assert.equal((await postOwnerFullSaleV2(h.scope, { token: '', ownerSubject: h.ownerSubject, payload: salePayload })).status, 'denied');
    assert.equal((await postOwnerFullSaleV2(h.scope, { token: 'b'.repeat(64), ownerSubject: h.ownerSubject, payload: salePayload })).status, 'denied');
    assert.equal((await addOwnerBankAccount(h.scope, { token: 'b'.repeat(64), payload: { accountName: 'Hack', bankName: 'X', accountType: 'Bank', openingBalance: '0' } })).status, 'denied');
    assert.equal((await createOwnerCheque(h.scope, { token: 'b'.repeat(64), ownerSubject: h.ownerSubject, payload: { direction: 'Received', chequeNumber: '1', bankName: 'X', partyName: 'Y', amount: 100 } })).status, 'denied');

    // 2. Expired write grant (expires_at_ms in past) -> rejected at SQL time
    h.sqlite.prepare('UPDATE shop_owner_write_grant SET expires_at_ms = 1 WHERE singleton = 1').run();
    assert.equal((await postOwnerFullSaleV2(h.scope, { token: h.token, ownerSubject: h.ownerSubject, payload: salePayload })).status, 'denied');
    assert.equal((await postOwnerFullPurchaseV2(h.scope, { token: h.token, ownerSubject: h.ownerSubject, payload: { items: [{ productId: 'PRD-000001', qty: 1, unitCost: 100 }] } })).status, 'denied');

    // 3. Disabled write grant (keeping expires_at_ms <= existing to respect immutable lease trigger) -> rejected at SQL time
    h.sqlite.prepare('UPDATE shop_owner_write_grant SET enabled = 0 WHERE singleton = 1').run();
    assert.equal((await postOwnerFullSaleV2(h.scope, { token: h.token, ownerSubject: h.ownerSubject, payload: salePayload })).status, 'denied');

    // Verify ZERO rows were written to owner_v2_sales, owner_bank_accounts, owner_cheques
    assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM owner_v2_sales').get().n, 0);
    assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM owner_bank_accounts').get().n, 0);
    assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM owner_cheques').get().n, 0);
    h.assertIntegrity();
  } finally { h.close(); }
});

test('QA-SEC-03: Strict two-Shop tenant isolation — Shop A token & identity cannot write to Shop B', async () => {
  const shopA = await openFullShop();
  const shopB = await openFullShop();
  try {
    // Rotate Shop B's write grant to a distinct token (generation 2) so Shop A's token is foreign to Shop B
    const { publishOwnerWriteGrant } = await import('../../src/db/shop-owner-write-grant.js');
    const shopBToken = 'b'.repeat(64);
    assert.equal(await publishOwnerWriteGrant(shopB.shopDb, shopB.scope, shopBToken, 2, Date.now() + 3_600_000), true);
    shopB.seedProduct({ productId: 'PRD-000001', name: 'Shop B Item', unit: 'Pcs' });

    // Attempt 1: Shop A's token pointed at Shop B's DB -> MUST be denied at SQL time
    const r1 = await postOwnerFullSaleV2(shopB.scope, {
      token: shopA.token,
      ownerSubject: shopA.ownerSubject,
      payload: { operationId: 'cross-tenant-1', date: '2026-11-28', items: [{ productId: 'PRD-000001', qty: 1, unitPrice: 100 }], paid: 0 },
    });
    assert.equal(r1.status, 'denied');

    // Attempt 2: Wrong shopId/databaseId/databaseMarker with Shop B's valid token -> MUST be denied at SQL time
    const forgedScope = { ...shopB.scope, shopId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' };
    const r2 = await postOwnerFullSaleV2(forgedScope, {
      token: shopBToken,
      ownerSubject: shopB.ownerSubject,
      payload: { operationId: 'cross-tenant-2', date: '2026-11-28', items: [{ productId: 'PRD-000001', qty: 1, unitPrice: 100 }], paid: 0 },
    });
    assert.equal(r2.status, 'denied');

    assert.equal(shopB.sqlite.prepare('SELECT COUNT(*) AS n FROM owner_v2_sales').get().n, 0);
    shopA.assertIntegrity();
    shopB.assertIntegrity();
  } finally {
    shopA.close();
    shopB.close();
  }
});

test('QA-SEC-04: Last Administrator protection & staff role lifecycle', async () => {
  const h = await openFullShop();
  try {
    const admin = await createOwnerUser(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { fullName: 'Boss Admin', mobile: '01711000001', roleName: 'Administrator', password: 'StrongPassword123!' },
    });
    assert.equal(admin.status, 'created');

    // Deleting the last active Administrator MUST be blocked with conflict
    const delLast = await deleteOwnerUser(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      userId: admin.id,
    });
    assert.equal(delLast.status, 'conflict');

    // Create a Cashier role & user
    const role = await addOwnerRole(h.scope, {
      token: h.token,
      payload: { name: 'Cashier', permissions: ['pos_sale'] },
    });
    assert.equal(role.status, 'created');
    const cashier = await createOwnerUser(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { fullName: 'Cashier One', mobile: '01722000002', roleName: 'Cashier', password: 'CashierPassword123!' },
    });
    assert.equal(cashier.status, 'created');

    // Deleting Cashier succeeds, while last Administrator remains protected
    const delCashier = await deleteOwnerUser(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      userId: cashier.id,
    });
    assert.equal(delCashier.status, 'deleted');
    h.assertIntegrity();
  } finally { h.close(); }
});

test('QA-SEC-05: Prototype pollution payloads do not pollute Object.prototype or crash ERP writers', async () => {
  const h = await openFullShop();
  try {
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement', unit: 'Bag' });
    const malicious = JSON.parse('{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"items":[{"productId":"PRD-000001","qty":1,"unitPrice":100}],"paid":0}');
    await postOwnerFullSaleV2(h.scope, { token: h.token, ownerSubject: h.ownerSubject, payload: malicious });
    assert.equal(({}).polluted, undefined, 'Object.prototype must never be polluted');
    h.assertIntegrity();
  } finally { h.close(); }
});
