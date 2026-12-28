/**
 * SB-PARTY-04 (RED -> GREEN): Frontend Rules, Live Store & UI Wiring Suite
 *
 * Spec:
 * - docs/super-board/findings/collect-2026-12-28-party-ledger-rules.md
 * - src/modules/m08-party-ledger-rules-routes.ts (16 Party Ledger Rules endpoints)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      !/\.[a-z0-9]+$/i.test(specifier) &&
      context.parentURL?.startsWith('file:')
    ) {
      const base = resolve(dirname(fileURLToPath(context.parentURL)), specifier);
      for (const ext of ['.ts', '.tsx', '.js', '.mjs']) {
        if (existsSync(base + ext)) {
          return nextResolve(pathToFileURL(base + ext).href, context);
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const { createMemoryOfflineDb } = await import(
  '../frontend/hisabiq-ui/src/integration/shererp-offline-db.ts'
);
const sessionBridge = await import(
  '../frontend/hisabiq-ui/src/integration/shererp-session-bridge.ts'
);
const liveStore = await import(
  '../frontend/hisabiq-ui/src/integration/shererp-live-store.ts'
);

const readUi = (rel) =>
  readFileSync(new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url), 'utf8');

const jsonRes = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

test('SB-PARTY-04-01 (Unit): partyLedgerRulesUi computes 7-role subsets, blocks Owner/Payee contra, guards statement titles against "Invoice", and evaluates staff day-windows', async () => {
  const mod = await import('../frontend/hisabiq-ui/src/utils/partyLedgerRulesUi.ts');
  assert.deepEqual(
    [...mod.DEFAULT_COMBINED_ROLES],
    ['Customer', 'Supplier', 'Vendor', 'Lender', 'Borrower'],
  );
  const roleBalances = [
    { role: 'Customer', receivablePaisa: 50000, payablePaisa: 0 },
    { role: 'Supplier', receivablePaisa: 0, payablePaisa: 20000 },
    { role: 'Vendor', receivablePaisa: 0, payablePaisa: 10000 },
    { role: 'Owner', receivablePaisa: 0, payablePaisa: 5000000 },
    { role: 'Payee', receivablePaisa: 0, payablePaisa: 0 },
  ];
  const def = mod.computeCombinedRoleSummary(roleBalances);
  assert.deepEqual([...def.selectedRoles], ['Customer', 'Supplier', 'Vendor']);
  assert.equal(def.netPaisa, 20000);
  assert.equal(def.direction, 'receivable');
  assert.equal(def.includesEquityOrExpenseRole, false);

  const paySub = mod.computeCombinedRoleSummary(roleBalances, ['Supplier', 'Vendor']);
  assert.equal(paySub.netPaisa, -30000);
  assert.equal(paySub.direction, 'payable');

  assert.equal(mod.validateContraPairUi('Customer', 'Supplier').valid, true);
  assert.equal(mod.validateContraPairUi('Customer', 'Owner').code, 'OWNER_EQUITY_OFFSET_FORBIDDEN');
  assert.equal(mod.validateContraPairUi('Customer', 'Payee').code, 'PAYEE_OFFSET_FORBIDDEN');

  assert.equal(mod.resolvePartyStatementTitle(['Customer'], 'en'), 'Customer Statement');
  assert.equal(mod.resolvePartyStatementTitle(['Supplier'], 'en'), 'Supplier Statement');
  assert.doesNotMatch(mod.resolvePartyStatementTitle(['Customer'], 'en'), /invoice/i);
  assert.doesNotMatch(mod.resolvePartyStatementTitle(['Customer'], 'bn'), /ইনভয়েস/i);

  assert.equal(mod.isDayWindowEnabled('none'), false);
  assert.equal(mod.isDayWindowEnabled('7'), true);
  assert.equal(
    mod.canStaffActOnDate({
      isStaff: true,
      role: 'Cashier',
      permissions: { parties: { view: '7', edit: 'same', delete: 'none' } },
      moduleKey: 'parties',
      action: 'delete',
      entryDate: '2026-12-28',
      todayIso: '2026-12-28',
    }).code,
    'STAFF_DELETE_WINDOW_DENIED',
  );
});

test('SB-PARTY-04-02 (Session Bridge): mapStaffPermissionsToConnectedCodes honors day-window strings and bootstrap preserves raw staffPermissions', async () => {
  const { mapStaffPermissionsToConnectedCodes, bootstrapSherErpSession } = sessionBridge;
  const cashierCodes = mapStaffPermissionsToConnectedCodes('Cashier', {
    parties: { view: '7', add: false, edit: 'none', delete: 'none' },
    sales: { view: 'none', add: false, edit: 'none', delete: 'none' },
  });
  assert.ok(cashierCodes.includes('party.view'));
  assert.equal(cashierCodes.some((c) => c.startsWith('sale.')), false);

  const db = createMemoryOfflineDb();
  const rawPerms = { parties: { view: '7', add: true, edit: 'same', delete: 'none', editOpening: false, manualAdjustment: true } };
  const rawOverrides = { parties: { edit: '3' } };
  const fetchImpl = async (input) => {
    const url = String(input);
    if (url === '/api/owner/auth/session') return jsonRes({ error: 'Owner required' }, 401);
    if (url === '/api/owner/staff/session') {
      return jsonRes({
        authenticated: true,
        shopId: 'shop-party-04',
        role: 'Cashier',
        user: { id: 'USR-01', name: 'Anis Cashier', mobile: '01711000001', role: 'Cashier' },
        permissions: rawPerms,
        userOverrides: rawOverrides,
        allowedModules: ['parties'],
      });
    }
    if (url === '/api/owner/app-shell') return jsonRes({ success: true, data: { shopName: 'Shermohammad Sanitary', currencySymbol: '৳' } });
    return jsonRes({ success: true, data: {} });
  };
  const boot = await bootstrapSherErpSession({ db, fetchImpl, isOnline: () => true });
  assert.equal(boot.status, 'authenticated');
  assert.deepEqual(boot.staffPermissions, rawPerms);
  assert.deepEqual(boot.staffUserOverrides, rawOverrides);
});

test('SB-PARTY-04-03 (Live Store): wraps all 16 SB-PARTY-03 routes with exact URLs, 409 overpayment forwarding, and 403 RBAC code propagation', async () => {
  const requiredFns = [
    'fetchSherErpPartyCombinedLedger',
    'fetchSherErpPartyStatement',
    'postSherErpPartyContraOffset',
    'voidSherErpPartyContraOffset',
    'postSherErpCustomerSplitPayment',
    'updateSherErpCustomerPayment',
    'voidSherErpCustomerPayment',
    'postSherErpSupplierSplitPayment',
    'updateSherErpSupplierPayment',
    'voidSherErpSupplierPayment',
    'updateSherErpPartyOpeningAudited',
    'archiveSherErpPartyStrict',
    'postSherErpPartyCheque',
    'transitionSherErpPartyChequeStatus',
    'postSherErpPartyAdjustment',
    'voidSherErpPartyAdjustment',
  ];
  for (const name of requiredFns) {
    assert.equal(typeof liveStore[name], 'function', `Missing ${name}`);
  }
  const calls = [];
  let denyEdit = true;
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    const method = (init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url: u, method, body });
    if (u === '/api/owner/parties/PTY-001/combined-ledger') return jsonRes({ success: true, data: { summary: { netPaisa: 20000 } } });
    if (u === '/api/owner/parties/PTY-001/statement') return jsonRes({ success: true, data: { documentTitleEn: 'Customer Statement' } });
    if (u === '/api/owner/parties/PTY-001/contra-offset') return jsonRes({ success: true, data: { contraId: 'CNT-001' } }, 201);
    if (u === '/api/owner/parties/PTY-001/contra-offset/void') return jsonRes({ success: true, data: { status: 'voided' } });
    if (u === '/api/owner/parties/customer-payments/split') {
      if (!body.keepExcessAsAdvance) {
        return jsonRes({ success: false, code: 'overpayment-confirmation-required', excessPaisa: 35000, openDuePaisa: 535000 }, 409);
      }
      return jsonRes({ success: true, data: { entryId: 'CLD-001' } }, 201);
    }
    if (u === '/api/owner/parties/customer-payments/update') {
      if (denyEdit) { denyEdit = false; return jsonRes({ success: false, code: 'STAFF_EDIT_WINDOW_DENIED' }, 403); }
      return jsonRes({ success: true, data: { status: 'updated' } });
    }
    if (u === '/api/owner/parties/customer-payments/void') return jsonRes({ success: true, data: { status: 'voided' } });
    if (u === '/api/owner/parties/supplier-payments/split') return jsonRes({ success: true, data: { paymentId: 'SPY-001' } }, 201);
    if (u === '/api/owner/parties/supplier-payments/update') return jsonRes({ success: true, data: { status: 'updated' } });
    if (u === '/api/owner/parties/supplier-payments/void') return jsonRes({ success: true, data: { status: 'voided' } });
    if (u === '/api/owner/parties/PTY-001/opening-audited') return jsonRes({ success: true, data: { status: 'updated' } });
    if (u === '/api/owner/parties/PTY-001/archive') return jsonRes({ success: true, data: { status: 'archived' } });
    if (u === '/api/owner/parties/cheques') return jsonRes({ success: true, data: { chequeId: 'CHQ-001' } }, 201);
    if (u === '/api/owner/parties/cheques/status') return jsonRes({ success: true, data: { status: 'updated' } });
    if (u === '/api/owner/parties/PTY-001/adjustments') return jsonRes({ success: true, data: { adjustmentId: 'ADJ-001' } }, 201);
    if (u === '/api/owner/parties/PTY-001/adjustments/void') return jsonRes({ success: true, data: { status: 'voided' } });
    return jsonRes({ success: true, data: {} });
  };
  await liveStore.hydrateSherErpLiveStores({ db: createMemoryOfflineDb(), fetchImpl, isOnline: () => true });
  assert.equal((await liveStore.fetchSherErpPartyCombinedLedger('PTY-001', { roles: ['Customer'] })).ok, true);
  assert.equal((await liveStore.fetchSherErpPartyStatement('PTY-001', { roles: ['Customer'] })).ok, true);
  assert.equal((await liveStore.postSherErpPartyContraOffset('PTY-001', { receivableRole: 'Customer', payableRole: 'Supplier', amount: 200, date: '2026-12-15', reason: 'Offset' })).ok, true);
  assert.equal((await liveStore.voidSherErpPartyContraOffset('PTY-001', 'CNT-001', 'Void')).ok, true);
  const over = await liveStore.postSherErpCustomerSplitPayment({ customerId: 'CUS-001', date: '2026-12-18', payments: [{ method: 'Cash', amount: 5700 }] });
  assert.equal(over.status, 409);
  assert.equal(over.data?.excessPaisa, 35000);
  assert.equal((await liveStore.postSherErpCustomerSplitPayment({ customerId: 'CUS-001', date: '2026-12-18', keepExcessAsAdvance: true, payments: [{ method: 'Cash', amount: 5700 }] })).ok, true);
  assert.equal((await liveStore.updateSherErpCustomerPayment('CLD-001', { reason: 'Edit', date: '2026-12-18', payments: [{ method: 'Cash', amount: 5700 }] })).code, 'STAFF_EDIT_WINDOW_DENIED');
  assert.equal((await liveStore.updateSherErpCustomerPayment('CLD-001', { reason: 'Edit', date: '2026-12-18', payments: [{ method: 'Cash', amount: 5700 }] })).ok, true);
  assert.equal((await liveStore.voidSherErpCustomerPayment('CLD-001', 'Void')).ok, true);
  assert.equal((await liveStore.postSherErpSupplierSplitPayment({ supplierId: 'SUP-001', date: '2026-12-18', payments: [{ method: 'Cash', amount: 1000 }] })).ok, true);
  assert.equal((await liveStore.updateSherErpSupplierPayment('SPY-001', { reason: 'Edit', date: '2026-12-18', payments: [{ method: 'Cash', amount: 1000 }] })).ok, true);
  assert.equal((await liveStore.voidSherErpSupplierPayment('SPY-001', 'Void')).ok, true);
  assert.equal((await liveStore.updateSherErpPartyOpeningAudited('PTY-001', { role: 'Customer', side: 'receivable', amount: 1500, date: '2026-12-01', reason: 'Audit' })).ok, true);
  assert.equal((await liveStore.archiveSherErpPartyStrict('PTY-001', 'Archive')).ok, true);
  assert.equal((await liveStore.postSherErpPartyCheque({ direction: 'Received', partyId: 'PTY-001', partyName: 'Party', chequeNumber: 'CHQ-1', bankName: 'Bank', amount: 5000, issueDate: '2026-12-12', chequeDate: '2026-12-15' })).ok, true);
  assert.equal((await liveStore.transitionSherErpPartyChequeStatus({ chequeId: 'CHQ-001', nextStatus: 'Bounced', reason: 'Bounce' })).ok, true);
  assert.equal((await liveStore.postSherErpPartyAdjustment('PTY-001', { role: 'Customer', adjustmentType: 'bad_debt', amount: 1200, date: '2026-12-20', reason: 'Write-off' })).ok, true);
  assert.equal((await liveStore.voidSherErpPartyAdjustment('PTY-001', 'ADJ-001', 'Void')).ok, true);
});

test('SB-PARTY-04-04 (UI Wiring): PartyDetail, PartyDetailResponsive, Toolbars, PartyPaymentDialog, PartyStatementDialog, Parties.tsx & TeamSettings wire SB-PARTY-04 controls cleanly', () => {
  for (const rel of ['components/parties/PartyDetail.tsx', 'components/parties/PartyDetailResponsive.tsx']) {
    const src = readUi(rel);
    assert.match(src, /data-testid="party-combined-view-toggle"/);
    assert.match(src, /data-testid="party-combined-role-chips"/);
    assert.match(src, /data-testid="party-combined-direction-badge"/);
    assert.match(src, /data-testid="party-contra-offset-btn"/);
    assert.match(src, /data-testid="party-adjustment-btn"/);
    assert.match(src, /data-testid="party-archive-btn"/);
    assert.match(src, /SmsReminderDialog/);
  }
  for (const rel of ['components/parties/PartyLedgerToolbar.tsx', 'components/parties/PartyLedgerToolbarResponsive.tsx']) {
    assert.match(readUi(rel), /data-testid="party-show-voided-toggle"/);
  }
  const payDlg = readUi('components/parties/PartyPaymentDialog.tsx');
  assert.match(payDlg, /data-testid="party-bill-allocation-panel"/);
  assert.match(payDlg, /data-testid="party-settlement-discount-input"/);
  assert.match(payDlg, /data-testid="party-keep-excess-advance"/);

  const stmtDlg = readUi('components/parties/PartyStatementDialog.tsx');
  assert.match(stmtDlg, /resolvePartyStatementTitle/);
  assert.match(stmtDlg, /data-testid="party-statement-paper-toggle"/);
  assert.match(stmtDlg, /data-statement-design=/);
  assert.match(stmtDlg, /printElement/);
  assert.doesNotMatch(stmtDlg, /window\.print\s*\(/);

  assert.match(readUi('components/parties/PartyLedgerRowActions.tsx'), /canStaffActOnDate/);
  const partiesPage = readUi('pages/Parties.tsx');
  assert.match(partiesPage, /postSherErpCustomerSplitPayment/);
  assert.match(partiesPage, /updateSherErpPartyOpeningAudited/);
  assert.match(partiesPage, /archiveSherErpPartyStrict/);

  const teamSettings = readUi('settings/magic/TeamSettings.tsx');
  assert.match(teamSettings, /STAFF_DAY_WINDOW_OPTIONS/);
  assert.match(teamSettings, /data-testid="role-party-edit-opening"/);
  assert.match(teamSettings, /data-testid="role-party-manual-adjustment"/);
  assert.doesNotMatch(teamSettings, /delete:\s*'disabled'/);
});
