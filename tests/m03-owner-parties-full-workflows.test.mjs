import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import ownerWorker from '../src/m03-owner-redemption-worker.js';
import { issueOwnerSession } from '../src/auth/platform-owner-sessions.js';
import { openRealOwnerShopDb, OWNER_WRITE_OVERLAY_MIGRATIONS } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import {
  readOwnerPartiesDirectory,
  readOwnerPartyDetail,
  readOwnerPartyRoleLedger,
} from '../src/db/m03-owner-parties-read.js';
import {
  createOwnerParty,
  updateOwnerParty,
  addOwnerPartyNote,
  updateOwnerPartyNote,
  deleteOwnerPartyNote,
  setOwnerPartyOpening,
  deleteOwnerParty,
} from '../src/db/m03-owner-parties-write.js';
import { addOwnerFinanceTransaction } from '../src/db/m03-owner-expense-finance.js';
import { dhakaTodayIso } from '../src/db/m03-owner-dhaka-date.js';
import {
  normalizePartyDirectory,
  partyIconSvg,
  PARTY_FINANCE_ACTIONS,
} from '../src/ui/hisabiq/party-workspace.mjs';

const MIGRATION_0028 = 'staging-migrations/shop-owner-write/0028_owner_party_notes.sql';

test('Party Notes migration 0028 exists and is registered in real SQLite harness', () => {
  assert.equal(existsSync(MIGRATION_0028), true);
  assert.ok(OWNER_WRITE_OVERLAY_MIGRATIONS.includes(MIGRATION_0028));
});

test('Party UI helpers export crisp SVG icons for every action and role-specific Finance actions', () => {
  for (const name of [
    'phone', 'change', 'mapPin', 'handCoins', 'banknote', 'filePlus', 'piggyBank',
    'wallet', 'landmark', 'arrowDownLeft', 'arrowUpRight', 'bookOpen', 'messageSquare',
    'stickyNote', 'moreHorizontal', 'pencil', 'trash', 'search', 'calendar', 'printer',
  ]) {
    const svg = partyIconSvg(name, 16);
    assert.match(svg, /^<svg class="hparty-svg"/);
    assert.match(svg, /<\/svg>$/);
  }
  assert.equal(PARTY_FINANCE_ACTIONS.Owner[0].label, 'Add capital');
  assert.equal(PARTY_FINANCE_ACTIONS.Owner[1].label, 'Owner drawing');
  assert.equal(PARTY_FINANCE_ACTIONS.Lender[0].label, 'Repay loan');
  assert.equal(PARTY_FINANCE_ACTIONS.Lender[1].label, 'Loan received');
  assert.equal(PARTY_FINANCE_ACTIONS.Borrower[0].label, 'Collect repayment');
  assert.equal(PARTY_FINANCE_ACTIONS.Borrower[1].label, 'Lend money');
});

test('Workflow 1: Persistent Party Notes CRUD (add, edit, delete) + chronological Ledger timeline weaving', async () => {
  const h = await openRealOwnerShopDb();
  const TODAY = dhakaTodayIso();
  try {
    h.seedOpenCashSession();
    const created = await createOwnerParty(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: '11111111-1111-4111-8111-111111112001',
        displayName: 'Rahman Hardware',
        nameBn: 'রহমান হার্ডওয়্যার',
        phone: '01711-482003',
        address: 'Nawabpur, Dhaka',
        roles: ['Customer', 'Supplier'],
      },
    });
    assert.equal(created.status, 'created');
    const partyId = created.partyId;

    // Seed Customer credit sale (৳1,000) so running balance is 100000 paisa
    h.sqlite.prepare(`
      INSERT INTO owner_customer_ledger(
        entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
        discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
        status, actor_id, created_at_ms
      ) VALUES ('CSL-000101', ?, '2026-10-01', 'Sale', 100000, 0, 0, '', '', 'INV-000101', 'Hardware bill', 'Active', 'google:owner-test-1', ?)
    `).run(created.sourceIds.Customer, Date.now());

    // 1. Add note scoped to Customer
    const n1 = await addOwnerPartyNote(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      partyId,
      role: 'Customer',
      text: 'Promised to pay after Eid',
      date: '2026-10-05',
    });
    assert.equal(n1.status, 'created');
    assert.match(n1.note.noteId, /^PNT-/);

    // 2. Add global note (empty role_scope -> visible across all roles)
    const n2 = await addOwnerPartyNote(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      partyId,
      role: '',
      text: 'Call Mr. Habib before delivery',
      date: TODAY,
    });
    assert.equal(n2.status, 'created');

    // Directory includes notesList and passes UI normalizer
    const dir = await readOwnerPartiesDirectory(h.shopDb, { includeCustomers: true });
    const uiParties = normalizePartyDirectory({ success: true, data: dir });
    const uiParty = uiParties.find(p => p.partyId === partyId);
    assert.equal(uiParty.notesList.length, 2);

    // Ledger weaves notes chronologically with zero balance delta
    const cusLedger = await readOwnerPartyRoleLedger(h.shopDb, partyId, 'Customer');
    const noteEntries = cusLedger.entries.filter(e => e.kind === 'Note');
    assert.equal(noteEntries.length, 2);
    assert.equal(noteEntries[0].debitPaisa, 0);
    assert.equal(noteEntries[0].creditPaisa, 0);
    assert.equal(cusLedger.closingBalancePaisa, 100000);

    // Supplier role sees global note n2, NOT Customer-scoped n1
    const supLedger = await readOwnerPartyRoleLedger(h.shopDb, partyId, 'Supplier');
    assert.equal(supLedger.entries.filter(e => e.kind === 'Note').length, 1);
    assert.equal(supLedger.entries.find(e => e.kind === 'Note').notes, 'Call Mr. Habib before delivery');

    // 3. Edit note n1
    const upd = await updateOwnerPartyNote(h.scope, {
      token: h.token,
      partyId,
      noteId: n1.note.noteId,
      text: 'Promised to pay 50% after Eid and rest next week',
    });
    assert.equal(upd.status, 'updated');
    assert.equal(upd.note.text, 'Promised to pay 50% after Eid and rest next week');

    // 4. Delete note n2 -> disappears from directory notesList & ledger
    const del = await deleteOwnerPartyNote(h.scope, {
      token: h.token,
      partyId,
      noteId: n2.note.noteId,
    });
    assert.equal(del.status, 'deleted');
    const detailAfter = await readOwnerPartyDetail(h.shopDb, partyId);
    assert.equal(detailAfter.notesList.length, 1);
    assert.equal(detailAfter.notesList[0].text, 'Promised to pay 50% after Eid and rest next week');

    // Validation & not-found guards
    assert.equal((await addOwnerPartyNote(h.scope, { token: h.token, partyId, text: '   ' })).status, 'invalid');
    assert.equal((await deleteOwnerPartyNote(h.scope, { token: h.token, partyId, noteId: n2.note.noteId })).status, 'not-found');

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('Workflow 2: Role-specific Opening Balances (Customer, Supplier, Owner, Lender, Borrower, Vendor, Payee guard) & Party Delete lifecycle', async () => {
  const h = await openRealOwnerShopDb();
  const TODAY = dhakaTodayIso();
  try {
    h.seedOpenCashSession();

    // Create a multi-role Party with all 7 roles
    const fullParty = await createOwnerParty(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: '22222222-2222-4222-8222-222222223001',
        displayName: 'Md. Anisur Rahman',
        nameBn: 'মোঃ আনিসুর রহমান',
        phone: '01711-000245',
        address: 'Proprietor',
        roles: ['Customer', 'Supplier', 'Vendor', 'Lender', 'Borrower', 'Payee', 'Owner'],
      },
    });
    assert.equal(fullParty.status, 'created');
    const pid = fullParty.partyId;

    // Customer opening balance: ৳2,500 receivable
    const obCus = await setOwnerPartyOpening(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, partyId: pid,
      payload: { role: 'Customer', side: 'receivable', amount: '2500', date: TODAY },
    });
    assert.equal(obCus.status, 'updated');
    assert.equal(obCus.openingPaisa, 250000);

    // Supplier opening balance: ৳4,000 payable
    const obSup = await setOwnerPartyOpening(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, partyId: pid,
      payload: { role: 'Supplier', side: 'payable', amount: '4000', date: TODAY },
    });
    assert.equal(obSup.status, 'updated');

    // Owner capital opening: ৳3,75,000 (no Cash Session movement)
    const obOwn = await setOwnerPartyOpening(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, partyId: pid,
      payload: { role: 'Owner', side: 'payable', amount: '375000', date: TODAY },
    });
    assert.equal(obOwn.status, 'updated');

    // Lender & Borrower openings
    assert.equal((await setOwnerPartyOpening(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, partyId: pid,
      payload: { role: 'Lender', side: 'payable', amount: '50000', date: TODAY },
    })).status, 'updated');
    assert.equal((await setOwnerPartyOpening(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, partyId: pid,
      payload: { role: 'Borrower', side: 'receivable', amount: '15000', date: TODAY },
    })).status, 'updated');

    // Vendor opening payable
    assert.equal((await setOwnerPartyOpening(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, partyId: pid,
      payload: { role: 'Vendor', side: 'payable', amount: '8000', date: TODAY },
    })).status, 'updated');

    // Payee rejects opening debt balance
    assert.equal((await setOwnerPartyOpening(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, partyId: pid,
      payload: { role: 'Payee', side: 'payable', amount: '500', date: TODAY },
    })).status, 'invalid');

    // Verify every gross role balance stayed strictly independent (no cross-role netting!)
    const detail = await readOwnerPartyDetail(h.shopDb, pid);
    const byRole = Object.fromEntries(detail.roleBalances.map(b => [b.role, b]));
    assert.equal(byRole.Customer.receivablePaisa, 250000);
    assert.equal(byRole.Supplier.payablePaisa, 400000);
    assert.equal(byRole.Owner.payablePaisa, 37500000);
    assert.equal(byRole.Lender.payablePaisa, 5000000);
    assert.equal(byRole.Borrower.receivablePaisa, 1500000);
    assert.equal(byRole.Vendor.payablePaisa, 800000);
    assert.equal(byRole.Payee.payablePaisa, 0);

    // Refuses deleting fullParty because balances are non-zero
    assert.equal((await deleteOwnerParty(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, partyId: pid, reason: 'Try delete with balances',
    })).status, 'conflict');

    // Create a clean unused Party (Payee + Owner with 0 balance + 1 note), delete it cleanly -> archived & removed from directory
    const unused = await createOwnerParty(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      input: {
        operationId: '22222222-2222-4222-8222-222222223002',
        displayName: 'DESCO Temp Utility',
        nameBn: 'ডেসকো',
        phone: '16120',
        address: 'Utility',
        roles: ['Payee', 'Owner'],
      },
    });
    assert.equal(unused.status, 'created');
    await addOwnerPartyNote(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, partyId: unused.partyId, text: 'Temporary utility note',
    });

    const delOk = await deleteOwnerParty(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, partyId: unused.partyId, reason: 'Duplicate utility entry',
    });
    assert.equal(delOk.status, 'deleted');
    const dirAfter = await readOwnerPartiesDirectory(h.shopDb, { includeCustomers: true });
    assert.equal(dirAfter.parties.some(p => p.partyId === unused.partyId), false);
    const auditRow = h.sqlite.prepare(`SELECT module_key, record_id, reason_text FROM owner_delete_log WHERE record_id=?`).get(unused.partyId);
    assert.equal(auditRow.module_key, 'parties');
    assert.equal(auditRow.reason_text, 'Duplicate utility entry');

    h.assertIntegrity();
  } finally {
    h.close();
  }
});

test('Workflow 3: Real Owner Worker HTTP contract for Parties Notes, Opening Balance, Finance Actions & Delete (zero query strings)', async () => {
  const h = await openRealOwnerShopDb();
  const origin = 'https://owner.example.test';
  const clientId = ['934256910839-fixture', 'apps', 'googleusercontent', 'com'].join('.');
  const ctrlSqlite = new DatabaseSync(':memory:');
  try {
    ctrlSqlite.exec('PRAGMA foreign_keys = ON;');
    for (const file of [
      'staging-migrations/platform-onboarding/0001_shop_reservations.sql',
      'staging-migrations/platform-onboarding/0002_shop_bindings.sql',
      'staging-migrations/platform-onboarding/0003_owner_invitations.sql',
      'staging-migrations/platform-onboarding/0004_first_shop_owner.sql',
      'staging-migrations/platform-onboarding/0005_owner_sessions.sql',
      'staging-migrations/platform-onboarding/0006_owner_login_challenges.sql',
      'staging-migrations/platform-owner-write/0009_owner_session_generation.sql',
      'staging-migrations/platform-owner-write/0010_owner_grant_claim.sql',
    ]) {
      const sql = readFileSync(file, 'utf8');
      for (const stmt of sql.split('-- next statement').map(s => s.trim()).filter(Boolean)) ctrlSqlite.exec(stmt);
    }
    const now = Date.now();
    const inv = '1'.repeat(64);
    ctrlSqlite.prepare('INSERT INTO platform_shop_reservations VALUES (?,?,?,?,?)').run(h.scope.shopId, crypto.randomUUID(), 'Party Worker Shop', 'admin', now);
    ctrlSqlite.prepare('INSERT INTO platform_shop_bindings VALUES (?,?,?,?,?)').run(h.scope.shopId, h.scope.databaseId, h.scope.databaseMarker, 'admin', now);
    ctrlSqlite.prepare('INSERT INTO platform_owner_invitations VALUES (?,?,?,?,?,?,?)').run(inv, h.scope.shopId, 'https://accounts.google.com', h.ownerSubject, 'admin', now, now + 600_000);
    ctrlSqlite.prepare('INSERT INTO platform_first_shop_owners VALUES (?,?,?,?,?)').run(h.scope.shopId, inv, 'https://accounts.google.com', h.ownerSubject, now);
    ctrlSqlite.prepare('INSERT INTO platform_owner_session_generation(shop_id, generation) VALUES (?, 1)').run(h.scope.shopId);

    const controlDb = {
      prepare(sql) {
        return {
          _sql: sql, _args: [],
          bind(...args) { this._args = args; return this; },
          async first() { const r = ctrlSqlite.prepare(this._sql).get(...this._args); return r === undefined ? null : r; },
          async all() { return { success: true, results: ctrlSqlite.prepare(this._sql).all(...this._args) }; },
          async run() { const r = ctrlSqlite.prepare(this._sql).run(...this._args); return { success: true, meta: { changes: r.changes } }; },
        };
      },
      async batch(stmts) {
        return stmts.map(st => {
          const s = ctrlSqlite.prepare(st._sql);
          const isQ = /^\s*(SELECT|PRAGMA|WITH)\b/i.test(st._sql) || /\bRETURNING\b/i.test(st._sql);
          if (isQ) return { success: true, results: s.all(...st._args) };
          const r = s.run(...st._args);
          return { success: true, results: [], meta: { changes: r.changes } };
        });
      },
    };

    const env = {
      OWNER_AUTH_ORIGIN: origin,
      PLATFORM_AUTH_ORIGIN: 'https://admin.example.test',
      PLATFORM_OWNER_CLIENT_ID: clientId,
      PLATFORM_PILOT_SHOP_ID: h.scope.shopId,
      PLATFORM_PILOT_D1_ID: h.scope.databaseId,
      PLATFORM_PILOT_MARKER: h.scope.databaseMarker,
      PLATFORM_PILOT_DB: h.shopDb,
      CONTROL_DB: controlDb,
      OWNER_INGRESS: { limit: async () => ({ success: true }) },
      OWNER_LOGIN_ENABLED: 'true',
      OWNER_CLEAN_PRODUCTS_ENABLED: 'true',
      OWNER_WRITE_GRANTS_ENABLED: 'true',
      OWNER_PARTIES_ENABLED: 'true',
      OWNER_CUSTOMERS_ENABLED: 'true',
      OWNER_EXPENSE_FINANCE_ENABLED: 'true',
    };
    const token = await issueOwnerSession(env, { issuer: 'https://accounts.google.com', subject: h.ownerSubject });
    h.seedOpenCashSession();

    const post = async (path, body) => {
      const res = await ownerWorker.fetch(new Request(origin + path, {
        method: 'POST',
        headers: {
          Cookie: '__Host-shererp-owner-session=' + token,
          Origin: origin,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      }), env);
      return { status: res.status, json: await res.json() };
    };

    // Create Party -> Add Note -> Update Note -> Delete Note -> Set Opening -> Delete Party (conflict after opening) -> Clear & Delete
    const cRes = await post('/api/owner/parties', {
      operationId: '33333333-3333-4333-8333-333333333001',
      displayName: 'Abdul Malek',
      nameBn: 'আব্দুল মালেক',
      phone: '01711-903214',
      address: 'Old Dhaka',
      roles: ['Customer', 'Lender'],
    });
    assert.equal(cRes.status, 201);
    const pid = cRes.json.data.partyId;

    const addN = await post(`/api/owner/parties/${pid}/notes`, { role: 'Customer', text: 'Call before 5pm' });
    assert.equal(addN.status, 201);
    const nid = addN.json.data.noteId;

    const updN = await post(`/api/owner/parties/${pid}/notes/update`, { noteId: nid, text: 'Call before 4pm' });
    assert.equal(updN.status, 200);
    assert.equal(updN.json.data.text, 'Call before 4pm');

    const delN = await post(`/api/owner/parties/${pid}/notes/delete`, { noteId: nid });
    assert.equal(delN.status, 200);
    assert.equal(delN.json.data.deleted, true);

    const obRes = await post(`/api/owner/parties/${pid}/opening`, { role: 'Customer', side: 'receivable', amount: '500' });
    assert.equal(obRes.status, 200);

    // Delete blocked while balance > 0
    assert.equal((await post(`/api/owner/parties/${pid}/delete`, { reason: 'Try' })).status, 409);

    // Zero customer opening back to 0 -> Delete succeeds!
    assert.equal((await post(`/api/owner/parties/${pid}/opening`, { role: 'Customer', side: 'receivable', amount: '0' })).status, 200);
    const delP = await post(`/api/owner/parties/${pid}/delete`, { reason: 'Cleanup' });
    assert.equal(delP.status, 200);
    assert.equal(delP.json.data.deleted, true);

    h.assertIntegrity();
  } finally {
    h.close();
    ctrlSqlite.close();
  }
});
