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
        const candidate = `${base}${ext}`;
        if (existsSync(candidate)) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

function createMemoryStorage(initial = []) {
  const map = new Map(initial);
  return {
    get length() { return map.size; },
    key(index) { return Array.from(map.keys())[index] ?? null; },
    getItem(k) { return map.get(k) ?? null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
    clear() { map.clear(); },
  };
}

test('SMS Reminder Engine: BD phone normalization, sms: URI builder, GSM-7 vs Bangla UCS-2 segment math', async () => {
  const {
    SMS_ALERT_TYPES,
    SMS_PROVIDER_OPTIONS,
    normalizeBdSmsPhone,
    buildNativeSmsUrl,
    countSmsSegments,
    renderSmsTemplate,
    defaultSmsAlertConfig,
    readSmsReminderState,
  } = await import('../frontend/hisabiq-ui/src/notifications/smsReminderEngine.ts');

  // Referential stability for React 19 useSyncExternalStore consumers
  assert.equal(
    Object.is(readSmsReminderState(), readSmsReminderState()),
    true,
    'readSmsReminderState() must return a cached referentially stable snapshot for useSyncExternalStore',
  );

  assert.equal(SMS_ALERT_TYPES.length, 6);
  assert.deepEqual(
    SMS_ALERT_TYPES.map((t) => t.id),
    [
      'customer_due',
      'customer_overdue',
      'borrower_due',
      'lender_repayment',
      'supplier_payment',
      'payment_received',
    ],
  );
  assert.ok(SMS_PROVIDER_OPTIONS.some((p) => p.id === 'ssl_wireless'));
  assert.ok(SMS_PROVIDER_OPTIONS.some((p) => p.id === 'bulksmsbd'));
  assert.ok(SMS_PROVIDER_OPTIONS.some((p) => p.id === 'greenweb'));

  // BD mobile normalization (Latin & Bangla digits)
  assert.equal(normalizeBdSmsPhone('01711-234567'), '+8801711234567');
  assert.equal(normalizeBdSmsPhone('০১৭১১-২৩৪৫৬৭'), '+8801711234567');
  assert.equal(normalizeBdSmsPhone('8801819220415'), '+8801819220415');
  assert.equal(normalizeBdSmsPhone('+880 1912 774310'), '+8801912774310');
  assert.equal(normalizeBdSmsPhone('bad-number'), null);
  assert.equal(normalizeBdSmsPhone(''), null);

  // Native sms: link generation
  const smsLink = buildNativeSmsUrl('01711-234567', 'Due reminder: ৳4,500');
  assert.ok(smsLink.startsWith('sms:+8801711234567?body='));
  assert.ok(decodeURIComponent(smsLink).includes('Due reminder: ৳4,500'));
  assert.ok(buildNativeSmsUrl('', 'Hello').startsWith('sms:?body='));

  // GSM-7 vs Unicode (Bangla) SMS segment counter
  const gsm1 = countSmsSegments('Dear Rahman, your due is BDT 4500. Thank you.');
  assert.equal(gsm1.encoding, 'GSM-7');
  assert.equal(gsm1.segments, 1);
  assert.equal(gsm1.perSegment, 160);

  const gsm2 = countSmsSegments('A'.repeat(161));
  assert.equal(gsm2.encoding, 'GSM-7');
  assert.equal(gsm2.segments, 2);
  assert.equal(gsm2.perSegment, 153);

  const bn1 = countSmsSegments('প্রিয় রহমান, আপনার বকেয়া ৳৪,৫০০।');
  assert.equal(bn1.encoding, 'UCS-2');
  assert.equal(bn1.segments, 1);
  assert.equal(bn1.perSegment, 70);

  const bn2 = countSmsSegments('ক'.repeat(71));
  assert.equal(bn2.encoding, 'UCS-2');
  assert.equal(bn2.segments, 2);
  assert.equal(bn2.perSegment, 67);

  // Template rendering with placeholders
  const cfg = defaultSmsAlertConfig();
  const enMsg = renderSmsTemplate(cfg.templates.customer_due.en, {
    shop: 'Nawabpur Hardware',
    party: 'Rahman Traders',
    amount: 48650,
    date: '2026-12-17',
    phone: '01711-234567',
  });
  assert.match(enMsg, /Rahman Traders/);
  assert.match(enMsg, /48,650/);
  assert.match(enMsg, /Nawabpur Hardware/);

  const bnLoanMsg = renderSmsTemplate(cfg.templates.borrower_due.bn, {
    shop: 'নবাবপুর হার্ডওয়্যার',
    party: 'রফিক মিয়া',
    amount: 15000,
    date: '2026-12-17',
    phone: '01711-234567',
  });
  assert.match(bnLoanMsg, /রফিক মিয়া/);
  assert.match(bnLoanMsg, /15,000/);

  // Payment received template rendering (Bangla & English)
  assert.equal(cfg.autoReminders.paymentReceived, true);
  const receiptEn = renderSmsTemplate(cfg.templates.payment_received.en, {
    shop: 'Nawabpur Hardware',
    party: 'Rahman Traders',
    amount: 12500,
    date: '2026-12-17',
    phone: '01711-234567',
  });
  assert.match(receiptEn, /Rahman Traders/);
  assert.match(receiptEn, /12,500/);
  const receiptBn = renderSmsTemplate(cfg.templates.payment_received.bn, {
    shop: 'নবাবপুর হার্ডওয়্যার',
    party: 'রহমান ট্রেডার্স',
    amount: 12500,
    date: '2026-12-17',
    phone: '01711-234567',
  });
  assert.match(receiptBn, /রহমান ট্রেডার্স/);
  assert.match(receiptBn, /12,500/);
});

test('SMS Reminder Engine: extracts role-separated Customer, Borrower, Lender & Supplier candidates and persists config & outbox', async () => {
  const {
    SMS_STORAGE_KEY,
    extractReminderCandidates,
    readSmsReminderState,
    saveSmsAlertConfig,
    appendSmsOutboxEntry,
    clearSmsOutbox,
  } = await import('../frontend/hisabiq-ui/src/notifications/smsReminderEngine.ts');

  assert.equal(SMS_STORAGE_KEY, 'hisabiq-sms-reminders-v1');

  const candidates = extractReminderCandidates([
    { id: 'c1', name: 'Rahman Hardware', roles: ['Customer'], phone: '01711-482093', area: 'Dhaka', balance: 48650, lastActivity: 'Today', avatarColor: '#0D7C74', status: 'Active' },
    { id: 'b1', name: 'Rafiq Mia', roles: ['Borrower'], phone: '01715-660120', area: 'Dhaka', balance: 15000, lastActivity: '3d ago', avatarColor: '#3A4D66', status: 'Active' },
    { id: 'l1', name: 'Haji Kamal', roles: ['Lender'], phone: '01811-112233', area: 'Dhaka', balance: -75000, lastActivity: '5d ago', avatarColor: '#22364F', status: 'Active' },
    { id: 's1', name: 'Karim Traders', roles: ['Supplier'], phone: '01819-220415', area: 'Dhaka', balance: -126400, lastActivity: 'Yesterday', avatarColor: '#22364F', status: 'Active' },
    { id: 'z1', name: 'Zero Balance Party', roles: ['Customer'], phone: '01700-000000', area: 'Dhaka', balance: 0, lastActivity: 'Today', avatarColor: '#000', status: 'Active' },
  ]);

  assert.equal(candidates.length, 4, 'Zero-balance parties should be excluded from due/loan reminders');
  assert.equal(candidates.find((c) => c.partyId === 'c1')?.defaultAlertType, 'customer_due');
  assert.equal(candidates.find((c) => c.partyId === 'b1')?.defaultAlertType, 'borrower_due');
  assert.equal(candidates.find((c) => c.partyId === 'l1')?.defaultAlertType, 'lender_repayment');
  assert.equal(candidates.find((c) => c.partyId === 's1')?.defaultAlertType, 'supplier_payment');

  // Persistence in storage (config + outbox log)
  const storage = createMemoryStorage();
  const initial = readSmsReminderState(storage);
  assert.equal(initial.config.providerId, 'none');
  assert.equal(initial.outbox.length, 0);

  const savedCfg = saveSmsAlertConfig(
    {
      ...initial.config,
      providerId: 'ssl_wireless',
      senderId: 'HisabIQ',
      defaultLanguage: 'bn',
      autoReminders: {
        ...initial.config.autoReminders,
        customerDue: true,
        borrowerDue: true,
        lenderDue: true,
      },
    },
    storage,
  );
  assert.equal(savedCfg.providerId, 'ssl_wireless');
  assert.equal(savedCfg.senderId, 'HisabIQ');

  const entry = appendSmsOutboxEntry(
    {
      partyId: 'b1',
      partyName: 'Rafiq Mia',
      role: 'Borrower',
      phone: '+8801715660120',
      alertType: 'borrower_due',
      language: 'bn',
      message: 'ঋণ পরিশোধ স্মরণিকা',
      status: 'queued_provider_pending',
    },
    storage,
  );
  assert.ok(entry.id);
  assert.equal(readSmsReminderState(storage).outbox.length, 1);
  assert.equal(readSmsReminderState(storage).outbox[0].status, 'queued_provider_pending');

  clearSmsOutbox(storage);
  assert.equal(readSmsReminderState(storage).outbox.length, 0);
});

test('SMS Alerts UI wiring: SmsAlertsHub, SmsReminderDialog, SmsAlertsCenter, PartyWhatsAppShareButton & routePreloaders', () => {
  const hubSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/components/notifications/SmsAlertsHub.tsx', import.meta.url),
    'utf8',
  );
  const dialogSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/components/notifications/SmsReminderDialog.tsx', import.meta.url),
    'utf8',
  );
  const centerSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/pages/SmsAlertsCenter.tsx', import.meta.url),
    'utf8',
  );
  const partyBtnSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/components/parties/PartyWhatsAppShareButton.tsx', import.meta.url),
    'utf8',
  );
  const preloadSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/navigation/routePreloaders.ts', import.meta.url),
    'utf8',
  );

  // Hub covers Due, Borrower, Lender, Supplier, Templates, Outbox, and Provider-ready setup
  assert.match(hubSrc, /extractReminderCandidates/);
  assert.match(hubSrc, /SmsReminderDialog/);
  assert.match(hubSrc, /SMS_PROVIDER_OPTIONS/);
  assert.match(hubSrc, /Borrower/);
  assert.match(hubSrc, /Lender/);
  assert.match(hubSrc, /data-sms-alerts-hub/);

  // Quick-send dialog supports native SMS, queue for provider, copy, segment count, and live gateway self-hydration
  assert.match(dialogSrc, /buildNativeSmsUrl/);
  assert.match(dialogSrc, /countSmsSegments/);
  assert.match(dialogSrc, /appendSmsOutboxEntry/);
  assert.match(dialogSrc, /fetchSherErpSmsBootstrap/);
  assert.match(dialogSrc, /data-sms-reminder-dialog/);

  // Center page wraps Hub + Automation Rules and exports ErpNotifications for App.tsx
  assert.match(centerSrc, /export function ErpNotifications/);
  assert.match(centerSrc, /SmsAlertsHub/);
  assert.match(centerSrc, /ErpNotificationsWorkbench/);

  // Party statement dialog gets 1-click SMS Reminder beside WhatsApp share
  assert.match(partyBtnSrc, /party-statement-whatsapp-btn/);
  assert.match(partyBtnSrc, /party-statement-sms-btn/);
  assert.match(partyBtnSrc, /SmsReminderDialog/);

  // Route preloader points notifications route to SmsAlertsCenter & sales route to SalesWithSmsReceipt
  assert.match(preloadSrc, /SmsAlertsCenter/);
  assert.match(preloadSrc, /SalesWithSmsReceipt/);
});

test('1-tap SMS Reminder wiring in PartyDetail, PartyDetailResponsive & Finance Borrower/Lender dialogs', () => {
  const partyDetailSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/components/parties/PartyDetail.tsx', import.meta.url),
    'utf8',
  );
  const partyResponsiveSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/components/parties/PartyDetailResponsive.tsx', import.meta.url),
    'utf8',
  );
  const financeDialogsSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/components/finance/FinanceRecordDialogs.tsx', import.meta.url),
    'utf8',
  );

  // Desktop & responsive PartyDetail expose 1-tap SMS Reminder buttons and remove legacy disabled SMS copy
  assert.match(partyDetailSrc, /SmsReminderDialog/);
  assert.match(partyDetailSrc, /data-testid="party-detail-sms-btn"/);
  assert.doesNotMatch(partyDetailSrc, /SMS service is not connected/);

  assert.match(partyResponsiveSrc, /SmsReminderDialog/);
  assert.match(partyResponsiveSrc, /data-testid="party-detail-sms-btn"/);
  assert.match(partyResponsiveSrc, /data-testid="party-detail-mobile-sms-btn"/);
  assert.doesNotMatch(partyResponsiveSrc, /SMS service is not connected/);

  // Finance Borrower/Lender transaction & people manager dialogs expose 1-tap SMS Reminder buttons
  assert.match(financeDialogsSrc, /SmsReminderDialog/);
  assert.match(financeDialogsSrc, /data-testid="finance-tx-sms-btn"/);
  assert.match(financeDialogsSrc, /data-testid="finance-person-sms-btn"/);
  assert.match(financeDialogsSrc, /txRole === 'Borrower' \|\| txRole === 'Lender'/);
});

test('1-tap Payment Receipt SMS wiring in Pos, PartyDetail & PartyDetailResponsive honors autoReminders.paymentReceived', () => {
  const posSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/pages/Pos.tsx', import.meta.url),
    'utf8',
  );
  const partyDetailSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/components/parties/PartyDetail.tsx', import.meta.url),
    'utf8',
  );
  const partyResponsiveSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/components/parties/PartyDetailResponsive.tsx', import.meta.url),
    'utf8',
  );

  // POS completed sale dialog gates 1-tap Payment Receipt SMS on paid > 0 & autoReminders.paymentReceived
  assert.match(posSrc, /SmsReminderDialog/);
  assert.match(posSrc, /data-testid="pos-payment-receipt-sms-btn"/);
  assert.match(posSrc, /completed\.paid > 0 && smsReminderState\.config\.autoReminders\.paymentReceived/);
  assert.match(posSrc, /initialAlertType="payment_received"/);
  assert.match(posSrc, /open=\{!!completed && !receiptSmsOpen\}/);

  // Desktop & responsive PartyDetail prompt for Payment Receipt SMS after customer payment when enabled
  for (const [name, src] of [
    ['PartyDetail.tsx', partyDetailSrc],
    ['PartyDetailResponsive.tsx', partyResponsiveSrc],
  ]) {
    assert.match(src, /data-testid="party-payment-receipt-sms-banner"/, `${name} should render post-payment receipt SMS banner`);
    assert.match(src, /data-testid="party-payment-receipt-sms-btn"/, `${name} should render 1-tap Payment Receipt SMS button`);
    assert.match(src, /autoReminders\.paymentReceived/, `${name} must honor autoReminders.paymentReceived`);
    assert.match(src, /initialAlertType=\{smsDialogMode === 'payment_received' \? 'payment_received' : undefined\}/, `${name} must pass initialAlertType='payment_received'`);
    assert.match(src, /onSubmit=\{handleRecordPayment\}/, `${name} must wire handleRecordPayment into PartyPaymentDialog`);
  }
});

test('Sales Payment Receipt SMS detector & SalesWithSmsReceipt wrapper honor autoReminders.paymentReceived', async () => {
  const {
    detectSalesPaymentReceipt,
    getLastSalesPaymentReceipt,
    clearLastSalesPaymentReceipt,
    hydrateSalesStore,
    updateSalesPreview,
  } = await import('../frontend/hisabiq-ui/src/data/salesPreviewStore.ts');

  const inv1 = {
    id: 'inv-sms-1',
    invoice: 'INV-009001',
    date: '17 Dec 2026',
    time: '12:00 PM',
    party: 'Rahman Hardware',
    partyId: 'p-1',
    phone: '01711-482093',
    items: 1,
    subtotal: 5000,
    discount: 0,
    rounding: 0,
    total: 5000,
    paid: 1000,
    due: 4000,
    method: 'Cash',
    status: 'Partial',
    payments: [{ id: 'p-init', method: 'Cash', account: 'Cash counter', amount: 1000 }],
    salesperson: 'Owner',
    lines: [],
  };
  const inv2 = {
    ...inv1,
    id: 'inv-sms-2',
    invoice: 'INV-009002',
    total: 3000,
    paid: 0,
    due: 3000,
    status: 'Due',
    payments: [],
  };

  // 1. Hydration clears any previous receipt and never triggers a new receipt
  hydrateSalesStore({ invoices: [inv1, inv2] });
  assert.equal(getLastSalesPaymentReceipt(), null);

  // 2. Customer Credit application must NOT trigger cash/bank payment receipt SMS
  const creditOnly = detectSalesPaymentReceipt(
    [inv1],
    [{
      ...inv1,
      paid: 2000,
      due: 3000,
      payments: [...inv1.payments, { id: 'p-cr', method: 'Customer Credit', account: 'Customer credit', amount: 1000 }],
    }],
  );
  assert.equal(creditOnly, null);

  // 3. Single-invoice cash/bKash payment triggers receipt event via updateSalesPreview
  updateSalesPreview('invoices', (items) =>
    items.map((item) =>
      item.id === 'inv-sms-1'
        ? {
            ...item,
            paid: 3500,
            due: 1500,
            payments: [...item.payments, { id: 'p-bkash', method: 'bKash', account: 'bKash Business', amount: 2500 }],
          }
        : item,
    ),
  );
  const singleEvt = getLastSalesPaymentReceipt();
  assert.ok(singleEvt);
  assert.equal(singleEvt.customerName, 'Rahman Hardware');
  assert.equal(singleEvt.partyId, 'p-1');
  assert.equal(singleEvt.customerPhone, '01711-482093');
  assert.equal(singleEvt.amount, 2500);
  assert.deepEqual(singleEvt.invoices, ['INV-009001']);
  assert.equal(Object.is(getLastSalesPaymentReceipt(), singleEvt), true);

  // 4. Multi-invoice customer payment sums paid deltas across allocated invoices
  updateSalesPreview('invoices', (items) =>
    items.map((item) => {
      if (item.id === 'inv-sms-1') {
        return {
          ...item,
          paid: 5000,
          due: 0,
          status: 'Paid',
          payments: [...item.payments, { id: 'p-c1', method: 'Cash', account: 'Cash counter', amount: 1500 }],
        };
      }
      if (item.id === 'inv-sms-2') {
        return {
          ...item,
          paid: 1000,
          due: 2000,
          status: 'Partial',
          payments: [...item.payments, { id: 'p-c2', method: 'Cash', account: 'Cash counter', amount: 1000 }],
        };
      }
      return item;
    }),
  );
  const multiEvt = getLastSalesPaymentReceipt();
  assert.ok(multiEvt);
  assert.equal(multiEvt.amount, 2500);
  assert.deepEqual(multiEvt.invoices, ['INV-009001', 'INV-009002']);

  clearLastSalesPaymentReceipt();
  assert.equal(getLastSalesPaymentReceipt(), null);

  // 5. SalesWithSmsReceipt wrapper wiring assertions
  const wrapperSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/pages/SalesWithSmsReceipt.tsx', import.meta.url),
    'utf8',
  );
  assert.match(wrapperSrc, /export function Sales/);
  assert.match(wrapperSrc, /data-testid="sales-payment-receipt-sms-banner"/);
  assert.match(wrapperSrc, /data-testid="sales-payment-receipt-sms-btn"/);
  assert.match(wrapperSrc, /autoReminders\.paymentReceived/);
  assert.match(wrapperSrc, /initialAlertType="payment_received"/);
  assert.match(wrapperSrc, /SmsReminderDialog/);
});
