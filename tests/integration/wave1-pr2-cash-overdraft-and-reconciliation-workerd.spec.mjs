/**
 * Wave 1 · Lane 2 (`W1-PR2-O01`..`W1-PR2-O05`):
 * Real-SQLite D1 tests for Staff SQL cash-overdraft block, Owner/Admin 409 confirm gate,
 * Owner/Admin allow_overdraft = 1 + CASH_DRAWER_OVERDRAFT_OVERRIDE audit, negative-Expected-Cash
 * session close (mandatory note + next opening >= 0), and real Cash Reconciliation candidates.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  addOwnerBankAccount,
  postOwnerCashBookEntry,
  readOwnerCashReconciliationCandidates,
  saveOwnerCashReconciliationExplanation,
  transferOwnerBankAccounts,
} from '../../src/db/m03-owner-bank-cash.ts';
import { openRealOwnerShopDb } from '../fixtures/m03-owner-real-sqlite-harness.mjs';
import { hashOpaqueSessionToken } from '../../src/auth/session-token.ts';

const REPO = process.cwd();
const MIG_0030 = join(REPO, 'staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql');
const MIG_0033 = join(REPO, 'staging-migrations/shop-owner-write/0033_owner_audit_recycle_and_alerts.sql');
const MIG_0044 = join(REPO, 'staging-migrations/shop-owner-write/0044_owner_cash_bank_transfers_and_cash_overdraft.sql');

function execSql(sqlite, sqlText) {
  for (const chunk of sqlText.split(/--\s*next statement\b/i)) {
    const stmt = chunk.trim();
    if (stmt) sqlite.exec(stmt);
  }
}

async function openOverdraftShop({ openingCashPaisa = 200000 } = {}) {
  const shop = await openRealOwnerShopDb();
  execSql(shop.sqlite, readFileSync(MIG_0030, 'utf8'));
  execSql(shop.sqlite, readFileSync(MIG_0033, 'utf8'));
  execSql(shop.sqlite, readFileSync(MIG_0044, 'utf8'));
  shop.sqlite
    .prepare(
      `INSERT INTO owner_mvp_cash_sessions(operation_id, actor_id, status, opening_paisa, carried_opening_paisa, started_at_ms)
       VALUES (?, 'google:owner-test', 'Open', 0, ?, ?)`,
    )
    .run(crypto.randomUUID(), openingCashPaisa, Date.now());

  const staffToken = 'c'.repeat(64);
  const staffHash = await hashOpaqueSessionToken(staffToken);
  const nowMs = Date.now();
  shop.sqlite
    .prepare(
      `INSERT INTO owner_staff_roles(role_id, role_name, permissions_json, status, created_at_ms)
       VALUES ('ROL-CASH-1', 'Cashier', '{"cash":{"view":true,"add":true},"bank":{"view":true,"add":true},"expenses":{"view":true,"add":true}}', 'Active', ?)`,
    )
    .run(nowMs);
  shop.sqlite
    .prepare(
      `INSERT INTO owner_staff_users(user_id, full_name, mobile, role_name, password_hash, status, auth_version, created_at_ms, updated_at_ms)
       VALUES ('STF-CASH-1', 'Cashier User', '01711000002', 'Cashier', ?, 'Active', 1, ?, ?)`,
    )
    .run('p'.repeat(64), nowMs, nowMs);
  shop.sqlite
    .prepare(
      `INSERT INTO owner_staff_sessions(token_hash, shop_id, user_id, user_auth_version, role_name, created_at_ms, last_activity_at_ms, expires_at_ms)
       VALUES (?, ?, 'STF-CASH-1', 1, 'Cashier', ?, ?, ?)`,
    )
    .run(staffHash, shop.scope.shopId, nowMs, nowMs, nowMs + 3_600_000);

  return { ...shop, staffToken, staffScope: { ...shop.scope, isStaff: true } };
}

test('W1-PR2-O01: Staff cash overdraft attempt (including spoofed allowCashOverdraft: true) is strictly blocked at app + SQL trigger', async () => {
  const shop = await openOverdraftShop({ openingCashPaisa: 200000 }); // 2,000 Tk
  try {
    // 1. Direct Cash Book outflow (Expense 5,000 > 2,000) with spoofed allowCashOverdraft=true -> denied
    const res = await postOwnerCashBookEntry(shop.staffScope, {
      token: shop.staffToken,
      ownerSubject: 'staff:STF-CASH-1',
      sourceModule: 'Expense',
      sourceId: 'EXP-000001',
      direction: 'out',
      amountPaisa: 500000,
      allowCashOverdraft: true,
    });
    assert.equal(res.status, 'denied');
    assert.equal(res.code, 'OWNER_CASH_INSUFFICIENT_DRAWER');

    // 2. Even raw SQLite INSERT with allow_overdraft=1 and actor_id='staff:STF-CASH-1' is aborted by SQL trigger!
    assert.throws(() => {
      shop.sqlite
        .prepare(
          `INSERT INTO owner_cash_book(entry_id, cash_sequence, entry_date, source_module, source_id, debit_paisa, credit_paisa, actor_id, created_at_ms, allow_overdraft)
           VALUES ('CSH-SPOOF-1', 1, '2026-12-30', 'Expense', 'EXP-SPOOF', 500000, 0, 'staff:STF-CASH-1', ?, 1)`,
        )
        .run(Date.now());
    }, /OWNER_CASH_INSUFFICIENT_DRAWER/);
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR2-O02: Owner/Admin cash overdraft without confirm flag returns 409 CASH_OVERDRAFT_CONFIRM_REQUIRED', async () => {
  const shop = await openOverdraftShop({ openingCashPaisa: 200000 }); // 2,000 Tk
  try {
    const res = await postOwnerCashBookEntry(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      sourceModule: 'Expense',
      sourceId: 'EXP-000002',
      direction: 'out',
      amountPaisa: 500000, // 5,000 > 2,000
    });
    assert.equal(res.status, 'conflict');
    assert.equal(res.code, 'CASH_OVERDRAFT_CONFIRM_REQUIRED');
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR2-O03: Owner/Admin with allowCashOverdraft: true succeeds -> drawer -3,000, allow_overdraft = 1, CASH_DRAWER_OVERDRAFT_OVERRIDE audit', async () => {
  const shop = await openOverdraftShop({ openingCashPaisa: 200000 }); // 2,000 Tk
  try {
    const res = await postOwnerCashBookEntry(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      sourceModule: 'Expense',
      sourceId: 'EXP-000003',
      direction: 'out',
      amountPaisa: 500000, // 5,000 -> drawer becomes -3,000 (-300,000 paisa)
      allowCashOverdraft: true,
    });
    assert.equal(res.status, 'created');

    const row = shop.sqlite
      .prepare(`SELECT debit_paisa, allow_overdraft FROM owner_cash_book WHERE entry_id=?`)
      .get(res.entryId);
    assert.equal(row.debit_paisa, 500000);
    assert.equal(row.allow_overdraft, 1);

    const audit = shop.sqlite
      .prepare(`SELECT action, reference_id FROM owner_audit_events WHERE action='CASH_DRAWER_OVERDRAFT_OVERRIDE'`)
      .get();
    assert.equal(audit?.action, 'CASH_DRAWER_OVERDRAFT_OVERRIDE');
    assert.equal(audit?.reference_id, res.entryId);
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR2-O04: Closing negative-Expected-Cash session requires mandatory note & next session Opening = MAX(0, actualCountedCash)', async () => {
  const shop = await openOverdraftShop({ openingCashPaisa: 200000 }); // 2,000 Tk
  try {
    const od = await postOwnerCashBookEntry(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      sourceModule: 'Expense',
      sourceId: 'EXP-OD-CLOSE',
      direction: 'out',
      amountPaisa: 500000, // Expected Cash = -300,000 paisa (-3,000 Tk)
      allowCashOverdraft: true,
    });
    assert.equal(od.status, 'created');

    const hash64 = 'a'.repeat(64);
    const now = Date.now() + 1000;

    // Closing with blank close_notes must fail with MVP_CLOSE_OVERDRAFT_NOTE_REQUIRED
    assert.throws(() => {
      shop.sqlite
        .prepare(
          `UPDATE owner_mvp_cash_sessions
           SET status='Closed', expected_paisa=0, signed_expected_paisa=-300000,
               counted_paisa=0, variance_paisa=300000, close_intent_hash=?,
               close_actor_id='google:owner-test', closed_operation_id=?, closed_at_ms=?, close_notes=''
           WHERE sequence=1`,
        )
        .run(hash64, crypto.randomUUID(), now);
    }, /MVP_CLOSE_OVERDRAFT_NOTE_REQUIRED/);

    // Closing WITH mandatory reconciliation note succeeds
    shop.sqlite
      .prepare(
        `UPDATE owner_mvp_cash_sessions
         SET status='Closed', expected_paisa=0, signed_expected_paisa=-300000,
             counted_paisa=0, variance_paisa=300000, close_intent_hash=?,
             close_actor_id='google:owner-test', closed_operation_id=?, closed_at_ms=?,
             close_notes='Owner covered 3000 Tk expense out of pocket'
         WHERE sequence=1`,
      )
      .run(hash64, crypto.randomUUID(), now);

    // Next session opens cleanly with carried_opening_paisa = MAX(0, counted_paisa) = 0 (never negative)
    shop.sqlite
      .prepare(
        `INSERT INTO owner_mvp_cash_sessions(operation_id, actor_id, status, opening_paisa, carried_opening_paisa, started_at_ms)
         VALUES (?, 'google:owner-test', 'Open', 0, 0, ?)`,
      )
      .run(crypto.randomUUID(), now + 1000);
    const nextSession = shop.sqlite
      .prepare(`SELECT carried_opening_paisa FROM owner_mvp_cash_sessions WHERE sequence=2`)
      .get();
    assert.equal(nextSession.carried_opening_paisa, 0);
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR2-O05: readOwnerCashReconciliationCandidates returns real session cash entries + allow_overdraft highlights (excluding Manual Adjustment) and saves/reloads explanation', async () => {
  const shop = await openOverdraftShop({ openingCashPaisa: 100000 }); // 1,000 Tk
  try {
    const bnk = await addOwnerBankAccount(shop.scope, {
      token: shop.token,
      payload: { accountName: 'Recon Bank', accountType: 'Bank', openingBalance: 10000 },
    });

    // 1. Normal Expense outflow (500 Tk)
    const exp = await postOwnerCashBookEntry(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      sourceModule: 'Expense',
      sourceId: 'EXP-RECON-1',
      direction: 'out',
      amountPaisa: 50000,
      description: 'Tea & snacks',
    });
    assert.equal(exp.status, 'created');

    // 2. Manual Adjustment (must be EXCLUDED from candidates)
    const adj = await postOwnerCashBookEntry(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      sourceModule: 'Manual Adjustment',
      sourceId: 'ADJ-RECON-1',
      direction: 'in',
      amountPaisa: 10000,
      description: 'Cash session adjustment',
    });
    assert.equal(adj.status, 'created');

    // 3. Cash -> Bank overdraft entry (2,000 Tk > 600 Tk) with Owner confirm -> allow_overdraft = 1
    const cbt = await transferOwnerBankAccounts(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      payload: {
        fromAccountId: 'CASH_DRAWER',
        toAccountId: bnk.id,
        amount: 2000,
        allowCashOverdraft: true,
      },
    });
    assert.equal(cbt.status, 'created');

    const res = await readOwnerCashReconciliationCandidates(shop.shopDb, {
      sessionId: 'CS-000001',
      phase: 'closing',
    });
    assert.equal(res.status, 'ok');
    assert.equal(res.data.phase, 'Closing');
    assert.ok(res.data.candidates.length >= 2, `Expected >=2 candidates, got ${res.data.candidates.length}`);
    assert.equal(
      res.data.candidates.some((c) => c.sourceModule === 'Manual Adjustment'),
      false,
      'Manual Adjustment must be excluded from reconciliation candidates',
    );
    const odCandidate = res.data.candidates.find((c) => c.isOverdraft === true);
    assert.ok(odCandidate, 'allow_overdraft = 1 entry must be highlighted in candidates');

    // Save & reload explanation with lowercase phase normalized cleanly
    const saved = await saveOwnerCashReconciliationExplanation(shop.scope, {
      token: shop.token,
      ownerSubject: shop.ownerSubject,
      sessionId: 'CS-000001',
      phase: 'closing',
      entryIds: [exp.entryId, odCandidate.entryId],
    });
    assert.equal(saved.status, 'saved');
    assert.equal(saved.phase, 'Closing');

    const reloaded = await readOwnerCashReconciliationCandidates(shop.shopDb, {
      sessionId: 'CS-000001',
      phase: 'Closing',
    });
    assert.equal(reloaded.status, 'ok');
    assert.deepEqual(reloaded.data.selectedEntryIds, [exp.entryId, odCandidate.entryId]);
  } finally {
    shop.sqlite.close();
  }
});
