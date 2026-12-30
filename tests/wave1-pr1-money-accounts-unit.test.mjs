/**
 * Wave 1 · Lane 1 (`W1-PR1-U01`..`W1-PR1-U15`):
 * Pure unit & contract suite for `moneyAccountsStore.ts` and `MoneyAccountPicker.tsx`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CASH_DRAWER_ID,
  DEMO_BANK_IDS,
  createMoneyAccountServerFirst,
  evaluateMoneyOutflowGuard,
  filterMoneyAccountsForMethod,
  formatMoneyAccountOptionLabel,
  getMoneyAccountsSnapshot,
  getPaymentMethodAvailability,
  hydrateMoneyAccounts,
  invalidateSherErpDomains,
  normalizeBankAccountRow,
  registerSherErpDomainRefresher,
  resetMoneyAccountsStore,
  resolveMoneyAccountById,
  setMoneyAccountStatusServerFirst,
  subscribeMoneyAccounts,
  toD1MoneyAccountType,
  toUiMoneyAccountType,
  updateMoneyAccountServerFirst,
} from '../frontend/hisabiq-ui/src/data/moneyAccountsStore.ts';

const REPO_ROOT = process.cwd();
const PICKER_PATH = join(
  REPO_ROOT,
  'frontend/hisabiq-ui/src/components/common/MoneyAccountPicker.tsx',
);

test('W1-PR1-U01: Legacy Title-Case D1 bank payload hydrates 100% of accounts (+ CASH_DRAWER), zero dropped', () => {
  resetMoneyAccountsStore('shererp');
  const legacyPayload = [
    {
      'Bank Account ID': 'BNK-000001',
      'Account Name': 'DBBL Main',
      'Bank Name': 'Dutch-Bangla Bank',
      'Account Type': 'Bank',
      'Account Number': '101-220-4582',
      'Opening Balance': 50000,
      'Current Balance': 72500.25,
      Status: 'Active',
      Notes: 'Primary shop account',
    },
    {
      'Bank Account ID': 'BNK-000002',
      'Account Name': 'bKash Merchant',
      'Bank Name': 'bKash',
      'Account Type': 'MFS',
      'Account Number': '01711000412',
      'Opening Balance': 10000,
      'Current Balance': 18450.5,
      Status: 'Active',
      Notes: '',
    },
  ];

  const snap = hydrateMoneyAccounts({
    mode: 'shererp',
    rawBankAccounts: legacyPayload,
    cashDrawerBalance: 12300,
  });

  assert.equal(snap.mode, 'shererp');
  assert.equal(snap.accounts.length, 3);
  assert.equal(snap.accounts[0].id, CASH_DRAWER_ID);
  assert.equal(snap.accounts[0].balance, 12300);

  const dbbl = snap.accounts.find((a) => a.id === 'BNK-000001');
  assert.ok(dbbl);
  assert.equal(dbbl.name, 'DBBL Main');
  assert.equal(dbbl.institution, 'Dutch-Bangla Bank');
  assert.equal(dbbl.type, 'Bank');
  assert.equal(dbbl.d1Type, 'Bank');
  assert.equal(dbbl.number, '101-220-4582');
  assert.equal(dbbl.openingBalance, 50000);
  assert.equal(dbbl.balance, 72500.25);
  assert.equal(dbbl.status, 'Active');

  const bkash = snap.accounts.find((a) => a.id === 'BNK-000002');
  assert.ok(bkash);
  assert.equal(bkash.type, 'Mobile Banking');
  assert.equal(bkash.d1Type, 'MFS');
  assert.equal(bkash.balance, 18450.5);
});

test('W1-PR1-U02: Canonical camelCase D1 payload produces identical MoneyAccount shape to legacy Title-Case', () => {
  const legacyRow = normalizeBankAccountRow({
    'Bank Account ID': 'BNK-000009',
    'Account Name': 'City Bank Current',
    'Bank Name': 'City Bank',
    'Account Type': 'Bank',
    'Account Number': '998877',
    'Opening Balance': 25000,
    'Current Balance': 31200.75,
    Status: 'Active',
    Notes: 'Main',
  });
  const camelRow = normalizeBankAccountRow({
    bankAccountId: 'BNK-000009',
    accountName: 'City Bank Current',
    bankName: 'City Bank',
    accountType: 'Bank',
    accountNumber: '998877',
    openingBalance: 25000,
    currentBalance: 31200.75,
    status: 'Active',
    notes: 'Main',
  });

  assert.ok(legacyRow);
  assert.ok(camelRow);
  assert.deepEqual(camelRow, legacyRow);
});

test('W1-PR1-U03: Malformed rows (missing ID, empty name, NaN, null) are skipped without crash', () => {
  resetMoneyAccountsStore('shererp');
  const snap = hydrateMoneyAccounts({
    mode: 'shererp',
    cashDrawerBalance: 5000,
    rawBankAccounts: [
      null,
      undefined,
      'not-an-object',
      { 'Bank Account ID': '', 'Account Name': 'Missing ID', 'Current Balance': 100 },
      { 'Bank Account ID': 'BNK-000003', 'Account Name': '   ', 'Current Balance': 100 },
      { 'Bank Account ID': 'BNK-000004', 'Account Name': 'Bad Balance', 'Current Balance': Number.NaN },
      { 'Bank Account ID': 'BNK-000005', 'Account Name': 'Bad String Balance', 'Current Balance': 'abc' },
      { 'Bank Account ID': 'BNK-000006', 'Account Name': 'Valid Islami Bank', 'Account Type': 'Bank', 'Current Balance': 4200, Status: 'Active' },
    ],
  });

  assert.equal(snap.accounts.length, 2); // CASH_DRAWER + BNK-000006
  assert.equal(snap.accounts[1].id, 'BNK-000006');
  assert.equal(snap.accounts[1].balance, 4200);
});

test('W1-PR1-U04: MFS <-> Mobile Banking round-trip (never coerced to Bank) and CashEquivalent & Other preserved', () => {
  assert.equal(toUiMoneyAccountType('MFS'), 'Mobile Banking');
  assert.equal(toD1MoneyAccountType('Mobile Banking'), 'MFS');
  assert.equal(toD1MoneyAccountType('MFS'), 'MFS');
  assert.equal(toUiMoneyAccountType('CashEquivalent'), 'CashEquivalent');
  assert.equal(toD1MoneyAccountType('CashEquivalent'), 'CashEquivalent');
  assert.equal(toUiMoneyAccountType('Other'), 'Other');
  assert.equal(toD1MoneyAccountType('Other'), 'Other');

  const mfs = normalizeBankAccountRow({
    'Bank Account ID': 'BNK-MFS-1',
    'Account Name': 'Nagad Personal',
    'Account Type': 'Mobile Banking',
    'Current Balance': 3000,
    Status: 'Active',
  });
  const ce = normalizeBankAccountRow({
    'Bank Account ID': 'BNK-CE-1',
    'Account Name': 'Prize Bond Reserve',
    'Account Type': 'CashEquivalent',
    'Current Balance': 15000,
    Status: 'Active',
  });
  const other = normalizeBankAccountRow({
    'Bank Account ID': 'BNK-OTH-1',
    'Account Name': 'Clearing Suspense',
    'Account Type': 'Other',
    'Current Balance': 0,
    Status: 'Active',
  });

  assert.equal(mfs?.type, 'Mobile Banking');
  assert.equal(mfs?.d1Type, 'MFS');
  assert.equal(ce?.type, 'CashEquivalent');
  assert.equal(ce?.d1Type, 'CashEquivalent');
  assert.equal(other?.type, 'Other');
  assert.equal(other?.d1Type, 'Other');
});

test('W1-PR1-U05: Negative OD bank balance (-12500.50) preserved without clamping to 0', () => {
  resetMoneyAccountsStore('shererp');
  const snap = hydrateMoneyAccounts({
    mode: 'shererp',
    cashDrawerBalance: 0,
    rawBankAccounts: [
      {
        'Bank Account ID': 'BNK-OD-01',
        'Account Name': 'Pubali Bank CC/OD',
        'Account Type': 'Bank',
        'Opening Balance': -5000,
        'Current Balance': -12500.5,
        Status: 'Active',
      },
    ],
  });

  const od = snap.accounts.find((a) => a.id === 'BNK-OD-01');
  assert.ok(od);
  assert.equal(od.balance, -12500.5);
  assert.equal(od.openingBalance, -5000);
});

test('W1-PR1-U06: Fresh live shop (0 D1 banks) holds CASH_DRAWER only and ZERO demo banks', () => {
  resetMoneyAccountsStore('shererp');
  const snap = hydrateMoneyAccounts({
    mode: 'shererp',
    rawBankAccounts: [],
    cashDrawerBalance: 2500,
  });

  assert.equal(snap.accounts.length, 1);
  assert.equal(snap.accounts[0].id, CASH_DRAWER_ID);
  for (const demoId of DEMO_BANK_IDS) {
    assert.equal(snap.accounts.some((a) => a.id === demoId), false);
  }
});

test('W1-PR1-U07: Demo/preview mode (integrationMode !== shererp) remains isolated and functional', () => {
  resetMoneyAccountsStore('demo');
  const demoSnap = getMoneyAccountsSnapshot();
  assert.equal(demoSnap.mode, 'demo');
  assert.ok(demoSnap.accounts.some((a) => a.id === 'acc-dbl'));
  assert.ok(demoSnap.accounts.some((a) => a.id === 'acc-bkash'));

  // Switching to live mode clears demo banks completely
  const liveSnap = hydrateMoneyAccounts({ mode: 'shererp', rawBankAccounts: [], cashDrawerBalance: 0 });
  assert.equal(liveSnap.mode, 'shererp');
  assert.equal(liveSnap.accounts.length, 1);
  assert.equal(liveSnap.accounts[0].id, CASH_DRAWER_ID);

  // Switching back to preview restores demo fixtures cleanly
  resetMoneyAccountsStore('preview');
  const previewSnap = getMoneyAccountsSnapshot();
  assert.equal(previewSnap.mode, 'preview');
  assert.ok(previewSnap.accounts.some((a) => a.id === 'acc-dbl'));
});

test('W1-PR1-U08: Server-First Bank Create (201 BNK-000010) propagates immediately to all subscribers without reload', async () => {
  resetMoneyAccountsStore('shererp');
  hydrateMoneyAccounts({ mode: 'shererp', rawBankAccounts: [], cashDrawerBalance: 1000 });

  let notifyCount = 0;
  let capturedPayload = null;
  const unsub = subscribeMoneyAccounts(() => {
    notifyCount += 1;
  });
  try {
    const res = await createMoneyAccountServerFirst(
      {
        name: 'bKash Shop Wallet',
        institution: 'bKash',
        type: 'Mobile Banking',
        number: '01711223344',
        openingBalance: 5000,
      },
      async (payload) => {
        capturedPayload = payload;
        return {
          ok: true,
          status: 201,
          data: {
            id: 'BNK-000010',
            accountName: payload.accountName,
            bankName: payload.bankName,
            accountType: payload.accountType,
            accountNumber: payload.accountNumber,
            openingBalance: payload.openingBalance,
            currentBalance: payload.openingBalance,
            status: 'Active',
          },
        };
      },
    );

    assert.equal(res.ok, true);
    assert.equal(capturedPayload?.accountType, 'MFS');
    assert.equal(notifyCount, 1);
    const created = getMoneyAccountsSnapshot().accounts.find((a) => a.id === 'BNK-000010');
    assert.ok(created);
    assert.equal(created.type, 'Mobile Banking');
    assert.equal(created.d1Type, 'MFS');
    assert.equal(created.balance, 5000);
  } finally {
    unsub();
  }
});

test('W1-PR1-U09: Rejected Bank Create (400/403/409/500/offline) inserts zero ghost accounts', async () => {
  resetMoneyAccountsStore('shererp');
  hydrateMoneyAccounts({ mode: 'shererp', rawBankAccounts: [], cashDrawerBalance: 1000 });

  for (const status of [400, 403, 409, 500]) {
    const res = await createMoneyAccountServerFirst(
      { name: `Failed ${status}`, type: 'Bank', openingBalance: 0 },
      async () => ({ ok: false, status, message: `Rejected ${status}` }),
    );
    assert.equal(res.ok, false);
    assert.equal(res.status, status);
    assert.equal(getMoneyAccountsSnapshot().accounts.length, 1);
  }

  // Offline / thrown network error
  const offlineRes = await createMoneyAccountServerFirst(
    { name: 'Offline Bank', type: 'Bank', openingBalance: 0 },
    async () => {
      throw new Error('Network offline');
    },
  );
  assert.equal(offlineRes.ok, false);
  assert.equal(getMoneyAccountsSnapshot().accounts.length, 1);
});

test('W1-PR1-U10: Bank Edit updates name/institution/number/type across all subscribed pickers immediately', async () => {
  resetMoneyAccountsStore('shererp');
  hydrateMoneyAccounts({
    mode: 'shererp',
    cashDrawerBalance: 0,
    rawBankAccounts: [
      {
        'Bank Account ID': 'BNK-000020',
        'Account Name': 'Old Name',
        'Bank Name': 'Old Bank',
        'Account Type': 'Bank',
        'Account Number': '1111',
        'Current Balance': 9000,
        Status: 'Active',
      },
    ],
  });

  let seenName = '';
  const unsub = subscribeMoneyAccounts(() => {
    seenName = getMoneyAccountsSnapshot().accounts.find((a) => a.id === 'BNK-000020')?.name ?? '';
  });
  try {
    const res = await updateMoneyAccountServerFirst(
      'BNK-000020',
      {
        name: 'Nagad Biz',
        institution: 'Nagad',
        number: '01819000771',
        type: 'Mobile Banking',
      },
      async (payload) => {
        assert.equal(payload.accountType, 'MFS');
        return { ok: true, status: 200, data: { updated: true } };
      },
    );
    assert.equal(res.ok, true);
    assert.equal(seenName, 'Nagad Biz');
    const updated = resolveMoneyAccountById('BNK-000020');
    assert.equal(updated?.institution, 'Nagad');
    assert.equal(updated?.number, '01819000771');
    assert.equal(updated?.type, 'Mobile Banking');
    assert.equal(updated?.d1Type, 'MFS');
  } finally {
    unsub();
  }
});

test('W1-PR1-U11: Bank Deactivate/Reactivate enforces non-zero confirmation warning; inactive hidden from new pickers but resolvable for historical views', async () => {
  resetMoneyAccountsStore('shererp');
  hydrateMoneyAccounts({
    mode: 'shererp',
    cashDrawerBalance: 0,
    rawBankAccounts: [
      {
        'Bank Account ID': 'BNK-000030',
        'Account Name': 'BRAC Main',
        'Bank Name': 'BRAC Bank',
        'Account Type': 'Bank',
        'Current Balance': 4500,
        Status: 'Active',
      },
    ],
  });

  // Without confirm on non-zero balance -> blocked with confirmation prompt
  let transportCalled = false;
  const unconfirmed = await setMoneyAccountStatusServerFirst(
    'BNK-000030',
    'Inactive',
    async () => {
      transportCalled = true;
      return { ok: true, status: 200 };
    },
  );
  assert.equal(unconfirmed.ok, false);
  assert.equal(unconfirmed.requiresConfirmation, true);
  assert.equal(unconfirmed.code, 'NON_ZERO_BALANCE_DEACTIVATE_CONFIRM');
  assert.equal(transportCalled, false);

  // With explicit confirm -> deactivates
  const deactivated = await setMoneyAccountStatusServerFirst(
    'BNK-000030',
    'Inactive',
    async () => ({ ok: true, status: 200 }),
    { confirmNonZeroDeactivate: true },
  );
  assert.equal(deactivated.ok, true);
  assert.equal(filterMoneyAccountsForMethod(getMoneyAccountsSnapshot().accounts, 'Bank').length, 0);
  const historical = resolveMoneyAccountById('BNK-000030');
  assert.equal(historical?.status, 'Inactive');
  assert.equal(historical?.balance, 4500);

  // Reactivate -> visible again
  const reactivated = await setMoneyAccountStatusServerFirst(
    'BNK-000030',
    'Active',
    async () => ({ ok: true, status: 200 }),
  );
  assert.equal(reactivated.ok, true);
  assert.equal(filterMoneyAccountsForMethod(getMoneyAccountsSnapshot().accounts, 'Bank').length, 1);
});

test('W1-PR1-U12: Strict type filter + provider sort (Bank/Card -> active Bank; bKash/Nagad -> active MFS sorted with matching provider first; Cash -> CASH_DRAWER)', () => {
  resetMoneyAccountsStore('shererp');
  const snap = hydrateMoneyAccounts({
    mode: 'shererp',
    cashDrawerBalance: 4000,
    rawBankAccounts: [
      { 'Bank Account ID': 'BNK-B1', 'Account Name': 'DBBL Main', 'Bank Name': 'Dutch-Bangla Bank', 'Account Type': 'Bank', 'Current Balance': 1000, Status: 'Active' },
      { 'Bank Account ID': 'BNK-B2', 'Account Name': 'Closed Bank', 'Bank Name': 'Sonali Bank', 'Account Type': 'Bank', 'Current Balance': 0, Status: 'Inactive' },
      { 'Bank Account ID': 'BNK-M1', 'Account Name': 'Nagad Merchant', 'Bank Name': 'Nagad', 'Account Type': 'MFS', 'Current Balance': 2000, Status: 'Active' },
      { 'Bank Account ID': 'BNK-M2', 'Account Name': 'bKash Agent', 'Bank Name': 'bKash', 'Account Type': 'MFS', 'Current Balance': 3000, Status: 'Active' },
      { 'Bank Account ID': 'BNK-M3', 'Account Name': 'Old bKash', 'Bank Name': 'bKash', 'Account Type': 'MFS', 'Current Balance': 0, Status: 'Inactive' },
    ],
  });

  const bankOpts = filterMoneyAccountsForMethod(snap.accounts, 'Bank');
  assert.deepEqual(bankOpts.map((a) => a.id), ['BNK-B1']);
  const cardOpts = filterMoneyAccountsForMethod(snap.accounts, 'Card');
  assert.deepEqual(cardOpts.map((a) => a.id), ['BNK-B1']);

  const bkashOpts = filterMoneyAccountsForMethod(snap.accounts, 'bKash');
  assert.deepEqual(bkashOpts.map((a) => a.id), ['BNK-M2', 'BNK-M1']);

  const nagadOpts = filterMoneyAccountsForMethod(snap.accounts, 'Nagad');
  assert.deepEqual(nagadOpts.map((a) => a.id), ['BNK-M1', 'BNK-M2']);

  const cashOpts = filterMoneyAccountsForMethod(snap.accounts, 'Cash');
  assert.deepEqual(cashOpts.map((a) => a.id), [CASH_DRAWER_ID]);
});

test('W1-PR1-U13: Zero-matching-account Disable matrix across (0+0), (1 Bank + 0 MFS), and (0 Bank + 1 MFS)', () => {
  // Case 1: 0 Bank + 0 MFS
  const zeroSnap = hydrateMoneyAccounts({ mode: 'shererp', rawBankAccounts: [], cashDrawerBalance: 500 });
  const avail0 = getPaymentMethodAvailability(zeroSnap.accounts);
  assert.equal(avail0.Cash.enabled, true);
  assert.equal(avail0.Bank.enabled, false);
  assert.equal(avail0.Card.enabled, false);
  assert.equal(avail0.bKash.enabled, false);
  assert.equal(avail0.Nagad.enabled, false);
  assert.equal(avail0['Mobile Banking'].enabled, false);

  // Case 2: 1 Bank + 0 MFS
  const bankOnly = hydrateMoneyAccounts({
    mode: 'shererp',
    cashDrawerBalance: 500,
    rawBankAccounts: [
      { 'Bank Account ID': 'BNK-1', 'Account Name': 'DBBL', 'Account Type': 'Bank', 'Current Balance': 0, Status: 'Active' },
    ],
  });
  const availB = getPaymentMethodAvailability(bankOnly.accounts);
  assert.equal(availB.Bank.enabled, true);
  assert.equal(availB.Card.enabled, true);
  assert.equal(availB.bKash.enabled, false);
  assert.equal(availB.Nagad.enabled, false);
  assert.equal(availB['Mobile Banking'].enabled, false);

  // Case 3: 0 Bank + 1 MFS
  const mfsOnly = hydrateMoneyAccounts({
    mode: 'shererp',
    cashDrawerBalance: 500,
    rawBankAccounts: [
      { 'Bank Account ID': 'BNK-2', 'Account Name': 'bKash', 'Account Type': 'MFS', 'Current Balance': 0, Status: 'Active' },
    ],
  });
  const availM = getPaymentMethodAvailability(mfsOnly.accounts);
  assert.equal(availM.Bank.enabled, false);
  assert.equal(availM.Card.enabled, false);
  assert.equal(availM.bKash.enabled, true);
  assert.equal(availM.Nagad.enabled, true);
  assert.equal(availM['Mobile Banking'].enabled, true);
});

test('W1-PR1-U14: Privacy-safe dropdown labels & outflow guard never expose bank/cash balance figures', () => {
  const snap = hydrateMoneyAccounts({
    mode: 'shererp',
    cashDrawerBalance: 3450,
    rawBankAccounts: [
      { 'Bank Account ID': 'BNK-P1', 'Account Name': 'DBBL Shop', 'Bank Name': 'Dutch-Bangla Bank', 'Account Type': 'Bank', 'Account Number': '4582', 'Current Balance': 98765.43, Status: 'Active' },
    ],
  });
  const cashAcc = snap.accounts[0];
  const bankAcc = snap.accounts[1];

  // Dropdown label NEVER exposes balance or currency sign
  const label = formatMoneyAccountOptionLabel(bankAcc, [bankAcc]);
  assert.equal(label.includes('98765'), false);
  assert.equal(label.includes('98,765'), false);
  assert.equal(label.includes('৳'), false);
  assert.equal(label, 'DBBL Shop');

  // Bank overdraft warning never leaks balance figure
  const bankGuard = evaluateMoneyOutflowGuard({ account: bankAcc, amount: 120000, actorRole: 'staff' });
  assert.equal(bankGuard.allowed, true);
  assert.equal(bankGuard.code, 'BANK_OVERDRAFT_WARNING');
  assert.ok(bankGuard.warning && bankGuard.warning.includes('Balance will go negative'));
  assert.equal(bankGuard.warning.includes('98765'), false);
  assert.equal(bankGuard.warning.includes('98,765'), false);

  // Cash overdraft: Owner/Admin requires confirm; Staff strictly blocked (no exact balance leak)
  const ownerCash = evaluateMoneyOutflowGuard({ account: cashAcc, amount: 5000, actorRole: 'owner' });
  assert.equal(ownerCash.allowed, true);
  assert.equal(ownerCash.requiresConfirm, true);
  assert.equal(ownerCash.code, 'CASH_OVERDRAFT_CONFIRM_REQUIRED');
  assert.equal(ownerCash.warning?.includes('3450') ?? false, false);

  const staffCash = evaluateMoneyOutflowGuard({ account: cashAcc, amount: 5000, actorRole: 'staff' });
  assert.equal(staffCash.allowed, false);
  assert.equal(staffCash.code, 'STAFF_CASH_OVERDRAFT_BLOCKED');
  assert.equal(staffCash.warning?.includes('3450') ?? false, false);

  // MoneyAccountPicker.tsx contract check: privacy-safe labels + zero-account Finance link + useMoneyAccounts export
  const pickerSrc = readFileSync(PICKER_PATH, 'utf8');
  assert.ok(pickerSrc.includes('export function useMoneyAccounts'), 'MoneyAccountPicker.tsx must export useMoneyAccounts');
  assert.ok(pickerSrc.includes('formatMoneyAccountOptionLabel'), 'MoneyAccountPicker must format labels via formatMoneyAccountOptionLabel');
  assert.ok(pickerSrc.includes('evaluateMoneyOutflowGuard'), 'MoneyAccountPicker must evaluate privacy-safe outflow guard');
  assert.ok(!pickerSrc.includes('.balance'), 'MoneyAccountPicker must NEVER render account.balance in dropdown or hints');
});

test('W1-PR1-U15: invalidateSherErpDomains coalesces concurrent refreshes and retains valid data on transient network error', async () => {
  resetMoneyAccountsStore('shererp');
  hydrateMoneyAccounts({
    mode: 'shererp',
    cashDrawerBalance: 2200,
    rawBankAccounts: [
      { 'Bank Account ID': 'BNK-KEEP', 'Account Name': 'Kept Bank', 'Account Type': 'Bank', 'Current Balance': 15000, Status: 'Active' },
    ],
  });

  const batches = [];
  registerSherErpDomainRefresher(async (domains) => {
    batches.push([...domains].sort());
    await new Promise((r) => setTimeout(r, 15));
  });

  // Fire 3 concurrent invalidation requests -> should coalesce cleanly
  const [r1, r2, r3] = await Promise.all([
    invalidateSherErpDomains(['bank', 'cash']),
    invalidateSherErpDomains(['cash', 'parties']),
    invalidateSherErpDomains(['dashboard']),
  ]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(r3.ok, true);
  assert.ok(batches.length <= 2, `Expected coalesced batches <= 2, got ${batches.length}`);
  const allRefreshed = new Set(batches.flat());
  assert.deepEqual([...allRefreshed].sort(), ['bank', 'cash', 'dashboard', 'parties']);

  // Transient network error retains existing valid store data
  registerSherErpDomainRefresher(async () => {
    throw new Error('502 Bad Gateway');
  });
  const errRes = await invalidateSherErpDomains(['bank', 'cash']);
  assert.equal(errRes.ok, false);
  assert.equal(resolveMoneyAccountById('BNK-KEEP')?.balance, 15000);
  assert.equal(getMoneyAccountsSnapshot().accounts.length, 2);

  registerSherErpDomainRefresher(null);
});
