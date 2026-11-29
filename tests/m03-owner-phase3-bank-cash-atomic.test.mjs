import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import {
  addOwnerBankAccount,
  setOwnerBankAccountStatus,
  transferOwnerBankAccounts,
  addOwnerBankManualEntry,
  reverseOwnerBankEntry,
} from '../src/db/m03-owner-bank-cash.js';
import {
  readOwnerCashSession,
  closeOwnerCashSession,
} from '../src/db/m03-owner-mvp-purchase.js';

const MIGRATION_0024 = 'staging-migrations/shop-owner-write/0024_owner_unified_cash_book.sql';

test('PR 3.1 RED/GREEN: transferOwnerBankAccounts with an Inactive account commits zero book rows and zero balance deltas', async () => {
  const h = await openRealOwnerShopDb();
  try {
    const b1 = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Active DBBL', bankName: 'DBBL', accountType: 'Bank', openingBalance: '1000' },
    });
    const b2 = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Closed MFS', bankName: 'bKash', accountType: 'MFS', openingBalance: '500' },
    });
    assert.equal((await setOwnerBankAccountStatus(h.scope, { token: h.token, bankAccountId: b2.id, status: 'Inactive' })).status, 'updated');

    const res = await transferOwnerBankAccounts(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { fromAccountId: b1.id, toAccountId: b2.id, amount: '250', date: '2026-11-28', note: 'Should fail atomically' },
    });
    assert.equal(res.status, 'conflict');

    const acc1 = h.sqlite.prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`).get(b1.id);
    const acc2 = h.sqlite.prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`).get(b2.id);
    const bookCount = h.sqlite.prepare(`SELECT COUNT(*) AS n FROM owner_bank_book`).get().n;
    const xferCount = h.sqlite.prepare(`SELECT COUNT(*) AS n FROM owner_bank_transfers`).get().n;
    assert.equal(acc1.current_balance_paisa, 100000, 'Source bank balance must not drift on rejected transfer');
    assert.equal(acc2.current_balance_paisa, 50000, 'Destination bank balance must not drift on rejected transfer');
    assert.equal(bookCount, 0, 'Zero bank book entries may commit on rejected transfer');
    assert.equal(xferCount, 0);
    h.assertIntegrity();
  } finally { h.close(); }
});

test('PR 3.1 RED/GREEN: addOwnerBankManualEntry on an Inactive account commits zero balance delta', async () => {
  const h = await openRealOwnerShopDb();
  try {
    const b1 = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Frozen Bank', bankName: 'DBBL', accountType: 'Bank', openingBalance: '2000' },
    });
    assert.equal((await setOwnerBankAccountStatus(h.scope, { token: h.token, bankAccountId: b1.id, status: 'Inactive' })).status, 'updated');

    const res = await addOwnerBankManualEntry(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { bankAccountId: b1.id, direction: 'credit', amount: '400', date: '2026-11-28', note: 'Should fail' },
    });
    assert.equal(res.status, 'not-found');

    const acc = h.sqlite.prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`).get(b1.id);
    const bookCount = h.sqlite.prepare(`SELECT COUNT(*) AS n FROM owner_bank_book`).get().n;
    assert.equal(acc.current_balance_paisa, 200000, 'Inactive bank balance must not change on rejected manual entry');
    assert.equal(bookCount, 0);
    h.assertIntegrity();
  } finally { h.close(); }
});

test('PR 3.1 RED/GREEN: reverseOwnerBankEntry prevents concurrent double-reversal and reversing a reversal', async () => {
  const h = await openRealOwnerShopDb();
  try {
    const b1 = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Race Bank', bankName: 'Brac', accountType: 'Bank', openingBalance: '1000' },
    });
    const entry = await addOwnerBankManualEntry(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { bankAccountId: b1.id, direction: 'credit', amount: '300', date: '2026-11-28', note: 'Deposit' },
    });
    assert.equal(entry.status, 'created');
    assert.equal(h.sqlite.prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`).get(b1.id).current_balance_paisa, 130000);

    // Concurrent race: both calls read is_reversed=0 before either batch commits.
    const [r1, r2] = await Promise.all([
      reverseOwnerBankEntry(h.scope, { token: h.token, ownerSubject: h.ownerSubject, entryId: entry.entryId, reason: 'Race 1' }),
      reverseOwnerBankEntry(h.scope, { token: h.token, ownerSubject: h.ownerSubject, entryId: entry.entryId, reason: 'Race 2' }),
    ]);
    const statuses = [r1.status, r2.status].sort();
    assert.deepEqual(statuses, ['conflict', 'reversed'], 'Exactly one concurrent reversal may succeed');

    const balAfter = h.sqlite.prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`).get(b1.id).current_balance_paisa;
    assert.equal(balAfter, 100000, 'Balance must return exactly to 1000.00 (no double reversal)');
    const revRows = h.sqlite.prepare(`SELECT entry_id FROM owner_bank_book WHERE reversal_of=?`).all(entry.entryId);
    assert.equal(revRows.length, 1, 'Exactly one reversal entry may exist');

    // Reversing the reversal entry itself must be refused with conflict.
    const revOfRev = await reverseOwnerBankEntry(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      entryId: revRows[0].entry_id,
      reason: 'Undo undo',
    });
    assert.equal(revOfRev.status, 'conflict');
    assert.equal(h.sqlite.prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`).get(b1.id).current_balance_paisa, 100000);
    h.assertIntegrity();
  } finally { h.close(); }
});

test('PR 3.1 RED/GREEN: migration 0024 unified owner_cash_book enforces Open session, drawer limit, immutability, and idempotent replay', async () => {
  assert.equal(existsSync(MIGRATION_0024), true, 'Expected 0024_owner_unified_cash_book.sql to exist');
  const h = await openRealOwnerShopDb();
  try {
    // Re-applying 0024 must be idempotent.
    h.sqlite.exec(readFileSync(MIGRATION_0024, 'utf8'));
    const mod = await import('../src/db/m03-owner-bank-cash.js');
    assert.equal(typeof mod.postOwnerCashBookEntry, 'function', 'Expected postOwnerCashBookEntry export');
    assert.equal(typeof mod.readOwnerUnifiedCashBook, 'function', 'Expected readOwnerUnifiedCashBook export');

    // No open cash session -> session-required.
    const noSess = await mod.postOwnerCashBookEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, operationId: '11111111-1111-4111-8111-111111111111',
      sourceModule: 'Customer Payment', sourceId: 'CPY-000001', direction: 'in', amountPaisa: 50000,
      entryDate: '2026-11-28', description: 'Customer collection',
    });
    assert.equal(noSess.status, 'session-required');

    h.seedOpenCashSession();

    // Debit with 0 drawer -> insufficient-drawer.
    const overdraw = await mod.postOwnerCashBookEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, operationId: '22222222-2222-4222-8222-222222222222',
      sourceModule: 'Expense', sourceId: 'EXP-000001', direction: 'out', amountPaisa: 10000,
      entryDate: '2026-11-28', description: 'Utility bill',
    });
    assert.equal(overdraw.status, 'insufficient-drawer');

    // Credit 500.00 -> created, exact replay -> replayed, mismatched replay -> conflict.
    const opIn = '33333333-3333-4333-8333-333333333333';
    const cIn = await mod.postOwnerCashBookEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, operationId: opIn,
      sourceModule: 'Customer Payment', sourceId: 'CPY-000001', direction: 'in', amountPaisa: 50000,
      entryDate: '2026-11-28', description: 'Customer collection',
    });
    assert.equal(cIn.status, 'created');

    const replay = await mod.postOwnerCashBookEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, operationId: opIn,
      sourceModule: 'Customer Payment', sourceId: 'CPY-000001', direction: 'in', amountPaisa: 50000,
      entryDate: '2026-11-28', description: 'Customer collection',
    });
    assert.equal(replay.status, 'replayed');
    assert.equal(replay.entryId, cIn.entryId);

    const conflict = await mod.postOwnerCashBookEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, operationId: opIn,
      sourceModule: 'Customer Payment', sourceId: 'CPY-000001', direction: 'in', amountPaisa: 99900,
      entryDate: '2026-11-28', description: 'Tampered replay',
    });
    assert.equal(conflict.status, 'conflict');

    // Debit 200.00 now succeeds from the 500.00 drawer.
    const cOut = await mod.postOwnerCashBookEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, operationId: '44444444-4444-4444-8444-444444444444',
      sourceModule: 'Expense', sourceId: 'EXP-000001', direction: 'out', amountPaisa: 20000,
      entryDate: '2026-11-28', description: 'Electricity bill',
    });
    assert.equal(cOut.status, 'created');

    // Immutability triggers block UPDATE and DELETE.
    assert.throws(() => h.sqlite.exec(`UPDATE owner_cash_book SET credit_paisa=1`), /OWNER_CASH_BOOK_IMMUTABLE/);
    assert.throws(() => h.sqlite.exec(`DELETE FROM owner_cash_book`), /OWNER_CASH_BOOK_IMMUTABLE/);

    const list = await mod.readOwnerUnifiedCashBook(h.shopDb, { sessionSequence: 1 });
    assert.equal(list.entries.length, 2);
    assert.equal(list.inPaisa, 50000);
    assert.equal(list.outPaisa, 20000);
    assert.equal(list.netPaisa, 30000);
    h.assertIntegrity();
  } finally { h.close(); }
});

test('PR 3.1 RED/GREEN: readOwnerCashSession and closeOwnerCashSession reconcile unified owner_cash_book with MVP sale/return/supplier cash', async () => {
  assert.equal(existsSync(MIGRATION_0024), true, 'Expected 0024_owner_unified_cash_book.sql to exist');
  const h = await openRealOwnerShopDb();
  try {
    const mod = await import('../src/db/m03-owner-bank-cash.js');
    h.seedProduct();
    h.seedSupplier();
    const cs = h.seedOpenCashSession();
    h.seedCreditPurchase({ cashSequence: cs });
    // Sale: 2 bags * 520 = 1040.00 cash IN
    h.seedCashSale({ cashSequence: cs, lotSequence: 1 });

    // Unified cash IN: +500.00 (Customer Payment), Unified cash OUT: -300.00 (Expense)
    const cIn = await mod.postOwnerCashBookEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, operationId: '55555555-5555-4555-8555-555555555555',
      sourceModule: 'Customer Payment', sourceId: 'CPY-000010', direction: 'in', amountPaisa: 50000,
      entryDate: '2026-11-28', description: 'Customer paid cash',
    });
    assert.equal(cIn.status, 'created');
    const cOut = await mod.postOwnerCashBookEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, operationId: '66666666-6666-4666-8666-666666666666',
      sourceModule: 'Expense', sourceId: 'EXP-000010', direction: 'out', amountPaisa: 30000,
      entryDate: '2026-11-28', description: 'Shop rent',
    });
    assert.equal(cOut.status, 'created');

    // Summary must reflect 1040 + 500 = 1540 in, 300 out, 1240 expected.
    const summary = await readOwnerCashSession(h.shopDb);
    assert.equal(summary.cashIn, 1540);
    assert.equal(summary.cashOut, 300);
    assert.equal(summary.expectedCash, 1240);

    // Trigger must reject closing with stale MVP-only expected_paisa (104000).
    assert.throws(() => {
      h.sqlite.prepare(`
        UPDATE owner_mvp_cash_sessions
        SET status='Closed', expected_paisa=104000, counted_paisa=104000, variance_paisa=0,
            close_intent_hash=?, close_actor_id='google:owner-test-1', close_notes='',
            closed_operation_id='77777777-7777-4777-8777-777777777777', closed_at_ms=?
        WHERE sequence=? AND status='Open'
      `).run('9'.repeat(64), Date.now(), cs);
    }, /MVP_CLOSE_EXPECTED_CASH_CHANGED/);

    // Authorized closeOwnerCashSession succeeds with exact 1240.00 expected and 0 variance.
    const closed = await closeOwnerCashSession(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      operationId: '88888888-8888-4888-8888-888888888888',
      countedCash: '1240',
      notes: 'Balanced with unified cash book',
    });
    assert.equal(closed.status, 'closed');
    assert.equal(closed.expected, 1240);
    assert.equal(closed.counted, 1240);
    assert.equal(closed.variance, 0);
    h.assertIntegrity();
  } finally { h.close(); }
});

test('PR 3.1 deterministic TOCTOU race: two stale preflights on reverseOwnerBankEntry commit exactly one reversal and exact balance', async () => {
  const h = await openRealOwnerShopDb();
  try {
    const b1 = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'Barrier Bank', bankName: 'City', accountType: 'Bank', openingBalance: '1000' },
    });
    const entry = await addOwnerBankManualEntry(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      payload: { bankAccountId: b1.id, direction: 'credit', amount: '250', date: '2026-11-28', note: 'Seed' },
    });
    assert.equal(entry.status, 'created');
    assert.equal(h.sqlite.prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`).get(b1.id).current_balance_paisa, 125000);

    // Deterministic barrier: hold BOTH calls after their preflight SELECT reads is_reversed=0,
    // then release both batches simultaneously.
    let preflightsArrived = 0;
    let releaseBarrier;
    const barrier = new Promise(resolve => { releaseBarrier = resolve; });
    const racedDb = {
      prepare(sql) {
        const stmt = h.shopDb.prepare(sql);
        if (!sql.includes('FROM owner_bank_book WHERE entry_id=?')) return stmt;
        return {
          ...stmt,
          bind(...args) {
            const bound = stmt.bind(...args);
            return {
              ...bound,
              async first() {
                const row = await bound.first();
                preflightsArrived += 1;
                if (preflightsArrived === 2) releaseBarrier();
                await barrier;
                return row;
              },
            };
          },
        };
      },
      batch(stmts) { return h.shopDb.batch(stmts); },
    };
    const racedScope = { ...h.scope, shopDb: racedDb };

    const [r1, r2] = await Promise.all([
      reverseOwnerBankEntry(racedScope, { token: h.token, ownerSubject: h.ownerSubject, entryId: entry.entryId, reason: 'TOCTOU 1' }),
      reverseOwnerBankEntry(racedScope, { token: h.token, ownerSubject: h.ownerSubject, entryId: entry.entryId, reason: 'TOCTOU 2' }),
    ]);
    assert.equal(preflightsArrived, 2, 'Both calls must have observed stale preflight is_reversed=0');
    assert.deepEqual([r1.status, r2.status].sort(), ['conflict', 'reversed']);

    const bal = h.sqlite.prepare(`SELECT current_balance_paisa FROM owner_bank_accounts WHERE account_id=?`).get(b1.id).current_balance_paisa;
    assert.equal(bal, 100000, 'Balance must be reversed exactly once (1000.00)');
    const revs = h.sqlite.prepare(`SELECT entry_id FROM owner_bank_book WHERE reversal_of=?`).all(entry.entryId);
    assert.equal(revs.length, 1, 'Exactly one reversal row may exist');
    h.assertIntegrity();
  } finally { h.close(); }
});

test('T12 RED/GREEN: readOwnerBankLedger returns newest >1000 rows with exact SQL pre-window running balances and date-range pushdown', async () => {
  const { readOwnerBankLedger } = await import('../src/db/m03-owner-bank-cash.js');
  const h = await openRealOwnerShopDb();
  try {
    const b1 = await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'High Volume Bank', bankName: 'DBBL', accountType: 'Bank', openingBalance: '1000' },
    });
    assert.equal(b1.status, 'created');

    const ins = h.sqlite.prepare(`
      INSERT INTO owner_bank_book(
        entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
        reference_text, description_text, notes_text, reversal_of, is_reversed, actor_id, created_at_ms
      ) VALUES (?, ?, ?, 'Manual Credit', 0, ?, '', 'Seed', '', '', 0, 'google:owner-test-1', ?)
    `);
    const baseMs = Date.UTC(2026, 10, 1);
    for (let i = 1; i <= 1000; i++) {
      ins.run('BKE-' + String(i).padStart(6, '0'), b1.id, '2026-11-10', 1000, baseMs + i);
    }
    for (let i = 1001; i <= 1005; i++) {
      ins.run('BKE-' + String(i).padStart(6, '0'), b1.id, '2026-11-29', 10000, baseMs + i);
    }
    // Opening 1000.00 + 1000 * 10.00 + 5 * 100.00 = 11500.00 (1,150,000 paisa)
    h.sqlite.prepare(`UPDATE owner_bank_accounts SET current_balance_paisa=1150000 WHERE account_id=?`).run(b1.id);

    const full = await readOwnerBankLedger(h.shopDb, { bankAccountId: b1.id });
    assert.equal(full.status, 'ok');
    assert.equal(full.data.entries.length, 1000);
    assert.equal(full.data.hasMore, true);
    assert.equal(full.data.entries[0].entryId, 'BKE-000006', 'Window must drop oldest 5 rows, not newest 5 rows');
    assert.equal(full.data.entries[0].balance, 1060, 'First windowed entry balance must include 5 pre-window rows (1000 + 6*10)');
    assert.equal(full.data.entries[999].entryId, 'BKE-001005', 'Last windowed entry must be the newest row');
    assert.equal(full.data.entries[999].balance, 11500, 'Last windowed entry balance must equal closingBalance');
    assert.equal(full.data.closingBalance, 11500);

    // Date-filtered query on newest day must return exact 5 rows with exact running balances.
    const dayOnly = await readOwnerBankLedger(h.shopDb, {
      bankAccountId: b1.id, from: '2026-11-29', to: '2026-11-29',
    });
    assert.equal(dayOnly.status, 'ok');
    assert.equal(dayOnly.data.entries.length, 5);
    assert.equal(dayOnly.data.entries[0].entryId, 'BKE-001001');
    assert.equal(dayOnly.data.entries[0].balance, 11100);
    assert.equal(dayOnly.data.entries[4].entryId, 'BKE-001005');
    assert.equal(dayOnly.data.entries[4].balance, 11500);

    h.assertIntegrity();
  } finally { h.close(); }
});
