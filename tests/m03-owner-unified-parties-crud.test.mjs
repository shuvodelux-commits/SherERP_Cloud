import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { createOwnerSupplier } from '../src/db/m03-owner-supplier-create.ts';
import { createOwnerCustomer } from '../src/db/m03-owner-customer.ts';
import { receiveOwnerCustomerPayment } from '../src/db/m03-owner-party-counter.ts';
import { addOwnerFinanceTransaction, addOwnerExpense } from '../src/db/m03-owner-expense-finance.ts';
import { addOwnerBankAccount } from '../src/db/m03-owner-bank-cash.ts';
import { recordOwnerVendorEntry } from '../src/db/m03-owner-staff-vendors.ts';
import { readOwnerPartiesDirectory, readOwnerPartyDetail, readOwnerPartyRoleLedger } from '../src/db/m03-owner-parties-read.ts';
import { createOwnerParty, updateOwnerParty, searchOwnerPartyMatches } from '../src/db/m03-owner-parties-write.ts';
import { registerOwnerPartiesRoutes } from '../src/modules/m03-owner-parties-routes.ts';
import { normalizePartyDirectory } from '../src/ui/hisabiq/party-workspace.mjs';
import { dhakaTodayIso } from '../src/db/m03-owner-dhaka-date.ts';

const TODAY = dhakaTodayIso();

test('Slice 1 RED/GREEN: migration 0026_owner_party_profiles.sql exists, is idempotent, and preserves CLEAN_SOURCE for legacy Supplier/Customer creators', async () => {
  const migPath = 'staging-migrations/shop-owner-write/0026_owner_party_profiles.sql';
  assert.equal(existsSync(migPath), true, 'Missing 0026_owner_party_profiles.sql');
  const h = await openRealOwnerShopDb();
  try {
    const sql = readFileSync(migPath, 'utf8');
    // Idempotent replay
    h.sqlite.exec(sql);
    const tables = h.sqlite.prepare(`
      SELECT name FROM sqlite_master WHERE type='table'
        AND name IN ('owner_party_profiles','owner_party_role_links','owner_party_create_receipts')
      ORDER BY name
    `).all().map(r => r.name);
    assert.deepEqual(tables, [
      'owner_party_create_receipts',
      'owner_party_profiles',
      'owner_party_role_links',
    ]);
    h.assertIntegrity();
  } finally { h.close(); }
});

test('Slice 1 RED/GREEN: createOwnerParty creates multi-role Party atomically, replays idempotently, never auto-merges same name/phone, and keeps legacy Supplier/Customer creators working', async () => {
  const h = await openRealOwnerShopDb();
  try {
    await addOwnerBankAccount(h.scope, {
      token: h.token,
      payload: { accountName: 'DBBL Main', bankName: 'DBBL', accountType: 'Bank', openingBalance: '1000' },
    });

    const op1 = '11111111-2222-4333-8444-555555555501';
    const created = await createOwnerParty(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: op1,
        displayName: 'Rahim Traders',
        nameBn: 'রহিম ট্রেডার্স',
        phone: '01711223344',
        address: 'Chawk Bazar, Dhaka',
        notes: 'Key multi-role partner',
        roles: ['Customer', 'Supplier', 'Vendor', 'Lender', 'Payee'],
      },
    });
    assert.equal(created.status, 'created');
    assert.match(created.partyId, /^PTY-5[0-9]{5,}$/);
    assert.match(created.sourceIds.Customer, /^CUS-5[0-9]{5,}$/);
    assert.match(created.sourceIds.Supplier, /^SUP-5[0-9]{5,}$/);
    assert.match(created.sourceIds.Vendor, /^VND-/);
    assert.match(created.sourceIds.Lender, /^FINP-/);
    assert.match(created.sourceIds.Payee, /^PAY-/);

    // Idempotent replay returns exact same partyId & sourceIds
    const replay = await createOwnerParty(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: op1,
        displayName: 'Rahim Traders',
        nameBn: 'রহিম ট্রেডার্স',
        phone: '01711223344',
        address: 'Chawk Bazar, Dhaka',
        notes: 'Key multi-role partner',
        roles: ['Customer', 'Supplier', 'Vendor', 'Lender', 'Payee'],
      },
    });
    assert.equal(replay.status, 'replayed');
    assert.equal(replay.partyId, created.partyId);

    // Duplicate-awareness search finds potential match; Wave 1 Rule 18 blocks duplicate non-empty phone with 409 PARTY_DUPLICATE_PHONE_EXISTS (zero silent merge)
    const matches = await searchOwnerPartyMatches(h.shopDb, { name: 'Rahim', phone: '01711223344' });
    assert.equal(matches.length, 1);
    assert.equal(matches[0].partyId, created.partyId);

    const dupPhone = await createOwnerParty(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: '11111111-2222-4333-8444-555555555502',
        displayName: 'Rahim Traders',
        phone: '01711223344',
        roles: ['Customer'],
      },
    });
    assert.equal(dupPhone.status, 'conflict');
    assert.equal(dupPhone.code, 'PARTY_DUPLICATE_PHONE_EXISTS');
    assert.equal(dupPhone.existingPartyId, created.partyId);

    // Same displayName with blank phone stays separate without auto-merging
    const second = await createOwnerParty(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      input: {
        operationId: '11111111-2222-4333-8444-555555555509',
        displayName: 'Rahim Traders',
        phone: '',
        roles: ['Customer'],
      },
    });
    assert.equal(second.status, 'created');
    assert.notEqual(second.partyId, created.partyId);

    // Legacy createOwnerSupplier & createOwnerCustomer still work cleanly (CLEAN_SOURCE preserved)
    const legacySup = await createOwnerSupplier(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      input: { operationId: '11111111-2222-4333-8444-555555555503', name: 'Legacy Cement', phone: '01811112222', openingBalance: '0' },
    });
    assert.equal(legacySup.status, 'created');
    const legacyCus = await createOwnerCustomer(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      input: { operationId: '11111111-2222-4333-8444-555555555504', name: 'Legacy Buyer', phone: '01811113333', openingBalance: '0' },
    });
    assert.equal(legacyCus.status, 'created');

    // Directory includes all 4 distinct parties, active bankAccounts, and passes UI normalizePartyDirectory cleanly
    const dir = await readOwnerPartiesDirectory(h.shopDb, { includeCustomers: true });
    assert.equal(dir.parties.length, 4);
    assert.equal(dir.bankAccounts.length, 1);
    const normalized = normalizePartyDirectory({ success: true, data: dir });
    assert.equal(normalized.length, 4);
    const rahim = normalized.find(p => p.partyId === created.partyId);
    assert.equal(rahim.nameBn, 'রহিম ট্রেডার্স');
    assert.deepEqual(rahim.roles, ['Customer', 'Supplier', 'Vendor', 'Lender', 'Payee']);
    assert.equal(rahim.sourceIds.Vendor, created.sourceIds.Vendor);

    const det = await readOwnerPartyDetail(h.shopDb, created.partyId);
    assert.equal(det.partyId, created.partyId);
    assert.equal(det.notes, 'Key multi-role partner');
    h.assertIntegrity();
  } finally { h.close(); }
});

test('Slice 1 RED/GREEN: updateOwnerParty edits profile and attaches Supplier + Lender to an existing Customer Party on the SAME partyId without rekeying or cross-role netting', async () => {
  const h = await openRealOwnerShopDb();
  try {
    h.seedOpenCashSession();
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag' });

    const cusId = h.seedCustomer({ name: 'Rahim Mia', phone: '01722334455' });
    const partyRow = h.sqlite.prepare(`SELECT party_id FROM owner_customer_master WHERE customer_id=?`).get(cusId);
    const partyId = partyRow.party_id;

    // Seed Customer credit sale (1000) + payment (400 Cash) -> Customer Receivable = 600
    h.sqlite.prepare(`
      INSERT INTO owner_customer_ledger(
        entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
        discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
        status, actor_id, created_at_ms
      ) VALUES ('CSL-SEED01', ?, ?, 'Sale', 100000, 0, 0, '', '', 'INV-000001', 'Credit sale', 'Active', 'google:owner-test-1', ?)
    `).run(cusId, TODAY, Date.now());
    assert.equal((await receiveOwnerCustomerPayment(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, customerId: cusId, amount: '400', method: 'Cash', payDate: TODAY,
    })).status, 'created');

    // Edit Rahim's contact/Bangla name and attach Supplier + Lender + Vendor + Payee on the SAME partyId
    const upd = await updateOwnerParty(h.scope, {
      token: h.token,
      ownerSubject: h.ownerSubject,
      partyId,
      payload: {
        displayName: 'Rahim Mia Enterprise',
        nameBn: 'রহিম মিয়া এন্টারপ্রাইজ',
        phone: '01722334499',
        address: 'Motijheel, Dhaka',
        notes: 'Attached roles cleanly',
        attachRoles: ['Supplier', 'Lender', 'Vendor', 'Payee'],
      },
    });
    assert.equal(upd.status, 'updated');
    assert.equal(upd.partyId, partyId);
    assert.equal(upd.sourceIds.Customer, cusId, 'Customer ID must never rekey');
    assert.match(upd.sourceIds.Supplier, /^SUP-5[0-9]{5,}$/);
    assert.match(upd.sourceIds.Lender, /^FINP-/);
    assert.match(upd.sourceIds.Vendor, /^VND-/);
    assert.match(upd.sourceIds.Payee, /^PAY-/);

    // Post independent activity on each attached role
    h.seedCreditPurchase({ supplierId: upd.sourceIds.Supplier, cashSequence: 1 }); // 4500 Supplier Payable
    assert.equal((await addOwnerFinanceTransaction(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { personId: upd.sourceIds.Lender, roleType: 'Lender', type: 'Loan Received', amount: '2000', paymentMethod: 'Cash', date: TODAY },
    })).status, 'created');
    h.sqlite.prepare(`UPDATE owner_vendors SET payable_paisa=70000 WHERE vendor_id=?`).run(upd.sourceIds.Vendor);
    assert.equal((await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: upd.sourceIds.Vendor,
      entryType: 'Vendor Issue', items: [{ productId: 'PRD-000001', quantity: 1, unitValue: 500 }], entryDate: TODAY,
    })).status, 'created');
    assert.equal((await addOwnerExpense(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      payload: { categoryName: 'Transport', payeeId: upd.sourceIds.Payee, payeeName: 'Rahim Mia Enterprise', amount: '150', paymentMethod: 'Cash', date: TODAY },
    })).status, 'created');

    // Verify independent gross role balances on ONE Party
    const detail = await readOwnerPartyDetail(h.shopDb, partyId);
    assert.equal(detail.displayName, 'Rahim Mia Enterprise');
    assert.equal(detail.nameBn, 'রহিম মিয়া এন্টারপ্রাইজ');
    const byRole = Object.fromEntries(detail.roleBalances.map(b => [b.role, b]));
    assert.deepEqual(byRole.Customer, { role: 'Customer', receivablePaisa: 60000, payablePaisa: 0 });
    assert.deepEqual(byRole.Supplier, { role: 'Supplier', receivablePaisa: 0, payablePaisa: 450000 });
    assert.deepEqual(byRole.Lender, { role: 'Lender', receivablePaisa: 0, payablePaisa: 200000 });
    assert.deepEqual(byRole.Vendor, { role: 'Vendor', receivablePaisa: 50000, payablePaisa: 70000 });
    assert.deepEqual(byRole.Payee, { role: 'Payee', receivablePaisa: 0, payablePaisa: 0 });

    // Verify unified per-role ledger reads across all 5 roles
    const cusLed = await readOwnerPartyRoleLedger(h.shopDb, partyId, 'Customer');
    assert.equal(cusLed.role, 'Customer');
    assert.equal(cusLed.entries.length, 2);
    assert.equal(cusLed.closingBalancePaisa, 60000);

    const supLed = await readOwnerPartyRoleLedger(h.shopDb, partyId, 'Supplier');
    assert.equal(supLed.role, 'Supplier');
    assert.equal(supLed.entries.length, 1);
    assert.equal(supLed.closingBalancePaisa, 450000);

    const lenLed = await readOwnerPartyRoleLedger(h.shopDb, partyId, 'Lender');
    assert.equal(lenLed.role, 'Lender');
    assert.equal(lenLed.entries.length, 1);
    assert.equal(lenLed.closingBalancePaisa, 200000);

    const vndLed = await readOwnerPartyRoleLedger(h.shopDb, partyId, 'Vendor');
    assert.equal(vndLed.role, 'Vendor');
    assert.equal(vndLed.entries.length, 1);
    assert.equal(vndLed.payablePaisa, 70000);
    assert.equal(vndLed.receivablePaisa, 50000);

    const payLed = await readOwnerPartyRoleLedger(h.shopDb, partyId, 'Payee');
    assert.equal(payLed.role, 'Payee');
    assert.equal(payLed.entries.length, 1);
    assert.equal(payLed.closingBalancePaisa, 0);

    h.assertIntegrity();
  } finally { h.close(); }
});

test('Slice 1 RED/GREEN: Unified Parties HTTP routes enforce 404/401/403 guards, use zero query strings, and mount in Owner Worker', async () => {
  const h = await openRealOwnerShopDb();
  try {
    const routes = new Map();
    const app = {
      get(path, ...handlers) { routes.set('GET ' + path, handlers); },
      post(path, ...handlers) { routes.set('POST ' + path, handlers); },
    };
    let env = { OWNER_PARTIES_ENABLED: 'false', OWNER_CLEAN_PRODUCTS_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' };
    let authed = true;
    let tok = h.token;
    registerOwnerPartiesRoutes(app, {
      protectLogin: async (c, next) => { c.env = env; return next(); },
      limitBody: async (_c, next) => next(),
      currentOwnerContext: async () => authed ? { token: tok, ownerSubject: h.ownerSubject, scope: h.scope } : null,
    });
    const invoke = async (method, path, body = undefined, params = {}) => {
      const handlers = routes.get(method + ' ' + path);
      assert.ok(handlers, 'Missing route ' + method + ' ' + path);
      const c = {
        env,
        req: {
          header: n => (n.toLowerCase() === 'content-type' && body !== undefined ? 'application/json' : undefined),
          param: k => params[k],
          json: async () => body,
        },
        json: (payload, status = 200) => ({ status, body: payload }),
        notFound: () => ({ status: 404, body: null }),
      };
      let i = 0;
      const next = async () => (handlers[i] ? handlers[i++](c, next) : undefined);
      return next();
    };

    // Flag OFF -> 404
    assert.equal((await invoke('POST', '/api/owner/parties', {})).status, 404);
    env = { OWNER_PARTIES_ENABLED: 'true', OWNER_CLEAN_PRODUCTS_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true', OWNER_CUSTOMERS_ENABLED: 'true' };

    // Unauthenticated -> 401
    authed = false;
    assert.equal((await invoke('POST', '/api/owner/parties', {})).status, 401);
    authed = true;

    // Invalid write grant token -> 403
    tok = 'b'.repeat(64);
    const deniedRes = await invoke('POST', '/api/owner/parties', {
      operationId: '22222222-3333-4444-8555-666666666600',
      displayName: 'Denied Party',
      roles: ['Customer'],
    });
    assert.equal(deniedRes.status, 403);
    tok = h.token;

    // Create + Detail + Matches + Update + Ledger (all zero query strings)
    const createRes = await invoke('POST', '/api/owner/parties', {
      operationId: '22222222-3333-4444-8555-666666666601',
      displayName: 'API Test Party',
      nameBn: 'এপিআই পার্টি',
      phone: '01911223344',
      roles: ['Customer', 'Supplier'],
    });
    assert.equal(createRes.status, 201);
    const pid = createRes.body.data.partyId;

    const detRes = await invoke('GET', '/api/owner/parties/:partyId', undefined, { partyId: pid });
    assert.equal(detRes.status, 200);
    assert.equal(detRes.body.data.displayName, 'API Test Party');

    const matchRes = await invoke('POST', '/api/owner/parties/matches', { name: 'API Test' });
    assert.equal(matchRes.status, 200);
    assert.equal(matchRes.body.data.length, 1);

    const updRes = await invoke('POST', '/api/owner/parties/:partyId/update', {
      displayName: 'API Test Party Updated',
      attachRoles: ['Payee'],
    }, { partyId: pid });
    assert.equal(updRes.status, 200);
    assert.ok(updRes.body.data.sourceIds.Payee);

    const ledRes = await invoke('GET', '/api/owner/parties/:partyId/ledger/:role', undefined, { partyId: pid, role: 'Customer' });
    assert.equal(ledRes.status, 200);
    assert.equal(ledRes.body.data.role, 'Customer');

    const workerSrc = readFileSync(new URL('../src/m03-owner-redemption-worker.js', import.meta.url), 'utf8');
    assert.match(workerSrc, /registerOwnerPartiesRoutes/);

    h.assertIntegrity();
  } finally { h.close(); }
});

test('T4 RED/GREEN: concurrent createOwnerParty is collision-free, updateOwnerParty closes pre-auth oracles, Supplier advance & Vendor running ledgers are exact, >500 ledgers return newest rows, and Analytics/Parties aggregate Finance in SQL', async () => {
  const { addOwnerVendor } = await import('../src/db/m03-owner-staff-vendors.ts');
  const { loadOwnerOperationalSnapshot } = await import('../src/db/m03-owner-analytics-snapshot.ts');
  const h = await openRealOwnerShopDb();
  const realNow = Date.now;
  try {
    h.seedOpenCashSession({ openingPaisa: 100000 });
    h.seedProduct({ productId: 'PRD-000001', name: 'Cement 50kg', unit: 'Bag' });

    // 1. Concurrent same-millisecond createOwnerParty burst must produce distinct PTY-5 / CUS-5 / SUP-5 IDs (zero collisions).
    const fixedNow = realNow();
    Date.now = () => fixedNow;
    const [pA, pB, pC] = await Promise.all([
      createOwnerParty(h.scope, {
        token: h.token, ownerSubject: h.ownerSubject,
        input: { operationId: '33333333-1111-4111-8111-111111111101', displayName: 'Burst One', roles: ['Customer', 'Supplier'] },
      }),
      createOwnerParty(h.scope, {
        token: h.token, ownerSubject: h.ownerSubject,
        input: { operationId: '33333333-1111-4111-8111-111111111102', displayName: 'Burst Two', roles: ['Customer', 'Supplier'] },
      }),
      createOwnerParty(h.scope, {
        token: h.token, ownerSubject: h.ownerSubject,
        input: { operationId: '33333333-1111-4111-8111-111111111103', displayName: 'Burst Three', roles: ['Customer'] },
      }),
    ]);
    Date.now = realNow;
    assert.equal(pA.status, 'created');
    assert.equal(pB.status, 'created');
    assert.equal(pC.status, 'created');
    assert.equal(new Set([pA.partyId, pB.partyId, pC.partyId]).size, 3);
    assert.equal(new Set([pA.sourceIds.Customer, pB.sourceIds.Customer, pC.sourceIds.Customer]).size, 3);
    assert.equal(new Set([pA.sourceIds.Supplier, pB.sourceIds.Supplier]).size, 2);

    // 2. Pre-auth status oracle guard in updateOwnerParty: invalid token must return 'denied' (not 'conflict') on duplicate Supplier name and standalone vendor.
    const badToken = 'f'.repeat(64);
    const dupProbe = await updateOwnerParty(h.scope, {
      token: badToken, ownerSubject: h.ownerSubject, partyId: pB.partyId,
      payload: { displayName: 'Burst One' },
    });
    assert.equal(dupProbe.status, 'denied');

    const standaloneVnd = await addOwnerVendor(h.scope, { token: h.token, payload: { name: 'Standalone Legacy Vendor' } });
    const dirWithStandalone = await readOwnerPartiesDirectory(h.shopDb, { includeCustomers: true });
    const standaloneParty = dirWithStandalone.parties.find(p => p.sourceIds.Vendor === standaloneVnd.id);
    assert.ok(standaloneParty);
    const standaloneProbe = await updateOwnerParty(h.scope, {
      token: badToken, ownerSubject: h.ownerSubject, partyId: standaloneParty.partyId,
      payload: { displayName: 'Tamper' },
    });
    assert.equal(standaloneProbe.status, 'denied');

    // 3. Supplier ledger must include negative signed_opening_paisa (Supplier Advance).
    h.sqlite.prepare(`
      INSERT INTO owner_supplier_opening_checkpoints(
        supplier_id, operation_id, actor_id, signed_opening_paisa, as_of_date, created_at_ms
      ) VALUES (?, '44444444-1111-4111-8111-111111111101', 'google:owner-test-1', -50000, '2026-11-20', ?)
    `).run(pA.sourceIds.Supplier, Date.now());
    const supLed = await readOwnerPartyRoleLedger(h.shopDb, pA.partyId, 'Supplier');
    assert.equal(supLed.openingBalancePaisa, -50000);
    assert.equal(supLed.closingBalancePaisa, -50000);
    assert.equal(supLed.entries.length, 1);
    assert.equal(supLed.entries[0].creditPaisa, 50000);

    // 4. Vendor ledger must compute chronological running balances per side (not stamp final balance on every row).
    h.seedCreditPurchase({ supplierId: pA.sourceIds.Supplier, cashSequence: 1 }); // 10 bags stock
    const vParty = await createOwnerParty(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      input: { operationId: '33333333-1111-4111-8111-111111111104', displayName: 'Running Vendor', roles: ['Vendor'] },
    });
    assert.equal(vParty.status, 'created');
    h.sqlite.prepare(`UPDATE owner_vendors SET payable_paisa=100000 WHERE vendor_id=?`).run(vParty.sourceIds.Vendor);
    assert.equal((await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: vParty.sourceIds.Vendor,
      entryType: 'Vendor Issue', items: [{ productId: 'PRD-000001', quantity: 1, unitValue: 500 }], entryDate: '2026-11-26',
    })).status, 'created');
    assert.equal((await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: vParty.sourceIds.Vendor,
      entryType: 'Vendor Receipt', amount: '200', method: 'Cash', entryDate: '2026-11-27',
    })).status, 'created');
    assert.equal((await recordOwnerVendorEntry(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject, vendorId: vParty.sourceIds.Vendor,
      entryType: 'Vendor Pay', amount: '150', method: 'Cash', entryDate: '2026-11-28',
    })).status, 'created');
    const vLed = await readOwnerPartyRoleLedger(h.shopDb, vParty.partyId, 'Vendor');
    assert.equal(vLed.entries.length, 3);
    // Newest first: Vendor Pay (payable 850), Vendor Receipt (receivable 300), Vendor Issue (receivable 500)
    assert.equal(vLed.entries[0].kind, 'Vendor Pay');
    assert.equal(vLed.entries[0].balancePaisa, 85000);
    assert.equal(vLed.entries[1].kind, 'Vendor Receipt');
    assert.equal(vLed.entries[1].balancePaisa, 30000);
    assert.equal(vLed.entries[2].kind, 'Vendor Issue');
    assert.equal(vLed.entries[2].balancePaisa, 50000);

    // 5. Customer ledger with 505 entries must return the NEWEST 500 entries, exact closingBalancePaisa, and complete === false.
    const insCusLed = h.sqlite.prepare(`
      INSERT INTO owner_customer_ledger(
        entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
        discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
        status, actor_id, created_at_ms
      ) VALUES (?, ?, '2026-11-28', 'Sale', 100, 0, 0, '', '', '', 'Bulk', 'Active', 'google:owner-test-1', ?)
    `);
    const baseMs = Date.now();
    for (let i = 1; i <= 505; i++) {
      insCusLed.run(`CSL-BULK-${String(i).padStart(4, '0')}`, pC.sourceIds.Customer, baseMs + i);
    }
    const cusLed = await readOwnerPartyRoleLedger(h.shopDb, pC.partyId, 'Customer');
    assert.equal(cusLed.complete, false);
    assert.equal(cusLed.entries.length, 500);
    assert.equal(cusLed.closingBalancePaisa, 50500);
    assert.equal(cusLed.entries[0].entryId, 'CSL-BULK-0505');
    assert.equal(cusLed.entries[0].balancePaisa, 50500);
    assert.equal(cusLed.entries[499].entryId, 'CSL-BULK-0006');
    assert.equal(cusLed.entries[499].balancePaisa, 600);

    // 6. SQL Finance aggregation: >2,000 finance transactions must NOT truncate in loadOwnerOperationalSnapshot or readOwnerPartiesDirectory.
    const finParty = await createOwnerParty(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      input: { operationId: '33333333-1111-4111-8111-111111111105', displayName: 'Heavy Lender', roles: ['Lender'] },
    });
    const insFin = h.sqlite.prepare(`
      INSERT INTO owner_finance_transactions(
        finance_id, tx_date, person_id, role_type, tx_type, amount_paisa,
        payment_method, bank_account_id, reference_text, notes_text,
        status, actor_id, created_at_ms, updated_at_ms
      ) VALUES (?, '2026-11-28', ?, 'Lender', 'Opening Loan', 100, 'Cash', '', '', '', 'Active', 'google:owner-test-1', ?, ?)
    `);
    for (let i = 1; i <= 2005; i++) {
      insFin.run(`FIN-BULK-${String(i).padStart(4, '0')}`, finParty.sourceIds.Lender, baseMs + i, baseMs + i);
    }
    const snap = await loadOwnerOperationalSnapshot(h.shopDb, { today: '2026-11-28' });
    assert.equal(snap.financeSummary.outstandingLoan, 2005);
    assert.equal(snap.dashboardStats.outstandingLoan, 2005);
    const dirFin = await readOwnerPartiesDirectory(h.shopDb, { includeCustomers: true });
    const lenderRow = dirFin.parties.find(p => p.partyId === finParty.partyId);
    assert.equal(lenderRow.roleBalances[0].payablePaisa, 200500);

    h.assertIntegrity();
  } finally {
    Date.now = realNow;
    h.close();
  }
});

test('T13 RED/GREEN: multi-isolate concurrent createOwnerParty and updateOwnerParty retry cleanly on range-ID collisions without false conflict or UNIQUE errors', async () => {
  const h = await openRealOwnerShopDb();
  try {
    // Helper creating an independent "Worker isolate" wrapper (distinct object identity -> separate WeakMap entry)
    // with a one-shot barrier right before batch() so both isolates compute identical PTY-/CUS-/SUP- IDs first.
    function makeIsolateDb(barrierFn) {
      let tripped = false;
      return {
        prepare(sql) {
          return h.shopDb.prepare(sql);
        },
        async batch(stmts) {
          if (!tripped) {
            tripped = true;
            await barrierFn();
          }
          return h.shopDb.batch(stmts);
        },
      };
    }

    // 1. Concurrent createOwnerParty from two isolates (both creating Customer + Supplier roles)
    let arrived1 = 0;
    let release1;
    const gate1 = new Promise(resolve => { release1 = resolve; });
    const wait1 = async () => {
      arrived1 += 1;
      if (arrived1 === 2) release1();
      await gate1;
    };
    const scopeA = { ...h.scope, shopDb: makeIsolateDb(wait1) };
    const scopeB = { ...h.scope, shopDb: makeIsolateDb(wait1) };

    const [cA, cB] = await Promise.all([
      createOwnerParty(scopeA, {
        token: h.token, ownerSubject: h.ownerSubject,
        input: { operationId: '77777777-1111-4111-8111-111111111101', displayName: 'Isolate Party A', roles: ['Customer', 'Supplier'] },
      }),
      createOwnerParty(scopeB, {
        token: h.token, ownerSubject: h.ownerSubject,
        input: { operationId: '77777777-1111-4111-8111-111111111102', displayName: 'Isolate Party B', roles: ['Customer', 'Supplier'] },
      }),
    ]);
    assert.equal(arrived1, 2);
    assert.equal(cA.status, 'created', `Isolate A createOwnerParty failed: ${JSON.stringify(cA)}`);
    assert.equal(cB.status, 'created', `Isolate B createOwnerParty failed: ${JSON.stringify(cB)}`);
    assert.notEqual(cA.partyId, cB.partyId);
    assert.notEqual(cA.sourceIds.Customer, cB.sourceIds.Customer);
    assert.notEqual(cA.sourceIds.Supplier, cB.sourceIds.Supplier);

    // 2. Concurrent updateOwnerParty attaching Customer + Supplier roles from two separate isolates
    const v1 = await createOwnerParty(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      input: { operationId: '77777777-1111-4111-8111-111111111103', displayName: 'Attach Target 1', roles: ['Vendor'] },
    });
    const v2 = await createOwnerParty(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      input: { operationId: '77777777-1111-4111-8111-111111111104', displayName: 'Attach Target 2', roles: ['Vendor'] },
    });
    assert.equal(v1.status, 'created');
    assert.equal(v2.status, 'created');

    let arrived2 = 0;
    let release2;
    const gate2 = new Promise(resolve => { release2 = resolve; });
    const wait2 = async () => {
      arrived2 += 1;
      if (arrived2 === 2) release2();
      await gate2;
    };
    const updScopeA = { ...h.scope, shopDb: makeIsolateDb(wait2) };
    const updScopeB = { ...h.scope, shopDb: makeIsolateDb(wait2) };

    const [uA, uB] = await Promise.all([
      updateOwnerParty(updScopeA, {
        token: h.token, ownerSubject: h.ownerSubject, partyId: v1.partyId,
        payload: { displayName: 'Attach Target 1', attachRoles: ['Customer', 'Supplier'] },
      }),
      updateOwnerParty(updScopeB, {
        token: h.token, ownerSubject: h.ownerSubject, partyId: v2.partyId,
        payload: { displayName: 'Attach Target 2', attachRoles: ['Customer', 'Supplier'] },
      }),
    ]);
    assert.equal(arrived2, 2);
    assert.equal(uA.status, 'updated', `Isolate A updateOwnerParty failed: ${JSON.stringify(uA)}`);
    assert.equal(uB.status, 'updated', `Isolate B updateOwnerParty failed: ${JSON.stringify(uB)}`);
    assert.match(uA.sourceIds.Customer, /^CUS-5\d{5}$/);
    assert.match(uB.sourceIds.Customer, /^CUS-5\d{5}$/);
    assert.match(uA.sourceIds.Supplier, /^SUP-5\d{5}$/);
    assert.match(uB.sourceIds.Supplier, /^SUP-5\d{5}$/);
    assert.notEqual(uA.sourceIds.Customer, uB.sourceIds.Customer);
    assert.notEqual(uA.sourceIds.Supplier, uB.sourceIds.Supplier);

    // 3. Genuine duplicate Supplier name still fails with conflict (never infinite-retries)
    const dupSup = await createOwnerParty(h.scope, {
      token: h.token, ownerSubject: h.ownerSubject,
      input: { operationId: '77777777-1111-4111-8111-111111111105', displayName: 'Isolate Party A', roles: ['Supplier'] },
    });
    assert.equal(dupSup.status, 'conflict');

    h.assertIntegrity();
  } finally {
    h.close();
  }
});
