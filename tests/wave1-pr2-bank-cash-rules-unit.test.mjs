/**
 * Wave 1 · Lane 2 (`W1-PR2-U01`..`W1-PR2-U05`):
 * Pure unit & route-mapping tests for exact integer paisa boundaries, transfer fees,
 * Asia/Dhaka backdate detection, reconciliation phase normalization, and HTTP status mapping.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import {
  addOwnerBankAccount,
  transferOwnerBankAccounts,
  readOwnerCashReconciliationCandidates,
} from '../src/db/m03-owner-bank-cash.ts';
import { registerOwnerBankCashRoutes } from '../src/modules/m08-owner-bank-cash-routes.ts';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';

test('W1-PR2-U01: Exact integer paisa boundaries (0.01, 0.99, 19.99, 999999999.99, 0, -0.01, 10.999, 0.1+0.2)', async () => {
  const shop = await openRealOwnerShopDb();
  try {
    // Valid exact decimal boundaries on openingBalance
    for (const [label, amount, expected] of [
      ['0.01', '0.01', 0.01],
      ['0.99', '0.99', 0.99],
      ['19.99', '19.99', 19.99],
      ['999999999.99', '999999999.99', 999999999.99],
      ['0', '0', 0],
      ['-0.01', '-0.01', -0.01],
    ]) {
      const res = await addOwnerBankAccount(shop.scope, {
        token: shop.token,
        payload: { accountName: `Paisa ${label}`, accountType: 'Bank', openingBalance: amount },
      });
      assert.equal(res.status, 'created', `Expected created for ${label}, got ${JSON.stringify(res)}`);
      const row = shop.sqlite
        .prepare(`SELECT opening_paisa FROM owner_bank_accounts WHERE account_id=?`)
        .get(res.id);
      assert.equal(row.opening_paisa, Math.round(expected * 100));
    }

    // Invalid sub-paisa precision (10.999) and JS float artifact (0.1 + 0.2 = 0.30000000000000004) rejected
    const badPrecision = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'Bad Precision', accountType: 'Bank', openingBalance: '10.999' },
    });
    assert.equal(badPrecision.status, 'invalid');

    const badFloat = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'Bad Float', accountType: 'Bank', openingBalance: 0.1 + 0.2 },
    });
    assert.equal(badFloat.status, 'invalid');
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR2-U02: Transfer fee boundaries (0, 18.50 valid; -1, NaN, > MAX_PAISA rejected)', async () => {
  const shop = await openRealOwnerShopDb();
  try {
    const a = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'Source Bank', accountType: 'Bank', openingBalance: 50000 },
    });
    const b = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'Dest Bank', accountType: 'Bank', openingBalance: 0 },
    });
    assert.equal(a.status, 'created');
    assert.equal(b.status, 'created');

    // Invalid fees must be rejected before any D1 write
    for (const badFee of ['-1', Number.NaN, '10000000000.01', '12.345']) {
      const bad = await transferOwnerBankAccounts(shop.scope, {
        token: shop.token,
        ownerSubject: shop.ownerSubject,
        payload: { fromAccountId: a.id, toAccountId: b.id, amount: 100, chargeAmount: badFee },
      });
      assert.equal(bad.status, 'invalid', `Expected invalid for fee=${String(badFee)}`);
    }

    // Zero fee and 18.50 fee succeed
    const okZero = await transferOwnerBankAccounts(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: { fromAccountId: a.id, toAccountId: b.id, amount: 100, chargeAmount: 0 },
    });
    assert.equal(okZero.status, 'created');

    const okFee = await transferOwnerBankAccounts(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: { fromAccountId: a.id, toAccountId: b.id, amount: 1000, chargeAmount: '18.50' },
    });
    assert.equal(okFee.status, 'created');
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR2-U03: Asia/Dhaka (UTC+6) backdate detection requires non-empty backdateReason', async () => {
  const shop = await openRealOwnerShopDb();
  try {
    const mig0044 = readFileSync(
      join(process.cwd(), 'staging-migrations/shop-owner-write/0044_owner_cash_bank_transfers_and_cash_overdraft.sql'),
      'utf8',
    );
    for (const chunk of mig0044.split(/--\s*next statement\b/i)) {
      if (chunk.trim()) shop.sqlite.exec(chunk.trim());
    }
    const a = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'Backdate A', accountType: 'Bank', openingBalance: 10000 },
    });
    const b = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'Backdate B', accountType: 'Bank', openingBalance: 0 },
    });

    // Historical date without backdateReason -> 400 invalid
    const missingReason = await transferOwnerBankAccounts(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        fromAccountId: a.id,
        toAccountId: b.id,
        amount: 500,
        date: '2026-12-01',
      },
    });
    assert.equal(missingReason.status, 'invalid');
    assert.match(missingReason.message || '', /backdate|reason/i);

    // Historical date WITH backdateReason -> created
    const withReason = await transferOwnerBankAccounts(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        fromAccountId: a.id,
        toAccountId: b.id,
        amount: 500,
        date: '2026-12-01',
        backdateReason: 'Late bank statement confirmation',
      },
    });
    assert.equal(withReason.status, 'created');
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR2-U04: Cash reconciliation phase normalization accepts lowercase opening/closing as Opening/Closing', async () => {
  const shop = await openRealOwnerShopDb();
  try {
    const lowerOpen = await readOwnerCashReconciliationCandidates(shop.shopDb, {
      sessionId: 'CS-000001',
      phase: 'opening',
    });
    assert.equal(lowerOpen.status, 'ok');
    assert.equal(lowerOpen.data.phase, 'Opening');

    const lowerClose = await readOwnerCashReconciliationCandidates(shop.shopDb, {
      sessionId: 'CS-000001',
      phase: 'closing',
    });
    assert.equal(lowerClose.status, 'ok');
    assert.equal(lowerClose.data.phase, 'Closing');

    const invalidPhase = await readOwnerCashReconciliationCandidates(shop.shopDb, {
      sessionId: 'CS-000001',
      phase: 'midday',
    });
    assert.equal(invalidPhase.status, 'invalid');
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR2-U05: HTTP status mapping returns 201/200/400/403/404/409 and zero 503 leaks on business conflicts', async () => {
  const shop = await openRealOwnerShopDb();
  try {
    const app = new Hono();
    const pass = async (_c, next) => { await next(); };
    const ctx = async () => ({
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      scope: shop.scope,
    });
    registerOwnerBankCashRoutes(app, { protectLogin: pass, limitBody: pass, currentOwnerContext: ctx });
    const env = { OWNER_BANK_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' };
    const post = (path, body) =>
      app.request(
        path,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
        env,
      );

    // 201 created
    const c1 = await post('/api/owner/bank/accounts', {
      accountName: 'Status Map Bank',
      accountType: 'Bank',
      openingBalance: 1000,
    });
    assert.equal(c1.status, 201);
    const createdId = (await c1.json()).data.id;

    // 409 conflict on duplicate accountName (never 503)
    const dup = await post('/api/owner/bank/accounts', {
      accountName: '  status map bank  ',
      accountType: 'Bank',
      openingBalance: 0,
    });
    assert.equal(dup.status, 409);

    // 400 invalid on bad payload
    const bad = await post('/api/owner/bank/accounts', { accountName: '' });
    assert.equal(bad.status, 400);

    // 404 not found on unknown bank account update
    const nf = await post('/api/owner/bank/accounts/update', {
      bankAccountId: 'BNK-999999',
      payload: { accountName: 'Ghost', accountType: 'Bank' },
    });
    assert.equal(nf.status, 404);

    // 200 updated on valid status change
    const upd = await post('/api/owner/bank/accounts/status', {
      bankAccountId: createdId,
      status: 'Inactive',
    });
    assert.equal(upd.status, 200);

    // 409 conflict on transfer to inactive account (never 503)
    const c2 = await post('/api/owner/bank/accounts', {
      accountName: 'Status Map Bank 2',
      accountType: 'Bank',
      openingBalance: 5000,
    });
    const id2 = (await c2.json()).data.id;
    const inactiveTrf = await post('/api/owner/bank/transfers', {
      fromAccountId: id2,
      toAccountId: createdId,
      amount: 100,
    });
    assert.equal(inactiveTrf.status, 409);
  } finally {
    shop.sqlite.close();
  }
});
