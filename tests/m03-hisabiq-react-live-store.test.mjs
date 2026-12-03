import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

// Allow Node's native TS loader to resolve extensionless relative imports inside upstream HisabIQ_ui files.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.[a-z0-9]+$/i.test(specifier) && context.parentURL?.startsWith('file:')) {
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

const { createMemoryOfflineDb } = await import('../frontend/hisabiq-ui/src/integration/shererp-offline-db.ts');
const { SherErpOfflineSyncEngine } = await import('../frontend/hisabiq-ui/src/integration/shererp-offline-sync.ts');
const {
  bootstrapSherErpSession,
  logoutSherErpSession,
  mapStaffPermissionsToConnectedCodes,
} = await import('../frontend/hisabiq-ui/src/integration/shererp-session-bridge.ts');
const { resolveConnectedNavAccess } = await import('../frontend/hisabiq-ui/src/integration/usePermissions.ts');
const {
  createSherErpRole,
  deleteSherErpRole,
  deleteSherErpStaffUser,
  getHydratedSherErpCashSession,
  getHydratedSherErpSettings,
  getHydratedSherErpTrustedDevices,
  hydrateSherErpLiveStores,
  inviteSherErpStaff,
  LIVE_SNAPSHOT_KEY,
  notifySherErpSaleCompleted,
  persistSherErpAlertAcknowledge,
  persistSherErpCashSessionClose,
  persistSherErpCashSessionStart,
  persistSherErpSaleVoidV2,
  persistSherErpSerialRegister,
  persistSherErpSerialStatus,
  persistSherErpWarrantyCaseCreate,
  persistSherErpWarrantyCaseStatus,
  reissueSherErpStaffInvite,
  removeSherErpInvoiceLogo,
  resetSherErpStaffPassword,
  revokeSherErpTrustedDevice,
  setSherErpRoleStatus,
  setSherErpStaffUserStatus,
  updateSherErpRole,
  updateSherErpStaffUser,
  uploadSherErpInvoiceLogo,
} = await import('../frontend/hisabiq-ui/src/integration/shererp-live-store.ts');
const { metrics: dashboardMetrics, duesToCollect, notifications: dashboardNotifications, salesTrend } = await import('../frontend/hisabiq-ui/src/data/dashboard.ts');
const { commitProductImportPreview, getProductImportPreviewSnapshot } = await import('../frontend/hisabiq-ui/src/data/productImportPreviewStore.ts');
const { consumePurchaseDraft, getPurchaseDrafts, savePurchaseDraft } = await import('../frontend/hisabiq-ui/src/data/purchaseDraftsPreviewStore.ts');
const { warrantyCases } = await import('../frontend/hisabiq-ui/src/data/warranty.ts');
const { auditSourceRecords } = await import('../frontend/hisabiq-ui/src/data/auditLedger.ts');
const { recoveryStore } = await import('../frontend/hisabiq-ui/src/recovery/store.ts');
const { getPartyPreviewSnapshot } = await import('../frontend/hisabiq-ui/src/data/partyPreviewStore.ts');
const { getSalesPreviewSnapshot, updateSalesPreview } = await import('../frontend/hisabiq-ui/src/data/salesPreviewStore.ts');
const { availablePurchases } = await import('../frontend/hisabiq-ui/src/data/erpDemoStore.ts');
const { getExpensePreviewSnapshot } = await import('../frontend/hisabiq-ui/src/data/expensePreviewStore.ts');
const { getFinancePreviewSnapshot, updateFinancePreview } = await import('../frontend/hisabiq-ui/src/data/financePreviewStore.ts');
const { accountTransfers, cashSessions } = await import('../frontend/hisabiq-ui/src/data/financeAccounts.ts');
const { profitSummary, expenseBreakdown } = await import('../frontend/hisabiq-ui/src/data/finance.ts');

function makeOwnerFetch(state) {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method || 'GET').toUpperCase();
    state.calls.push({ url, method });
    if (state.force401) {
      return new Response(JSON.stringify({ message: 'Owner session required.' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url === '/api/owner/dashboard') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          todaySalesTotal: 24500,
          dueReceivable: 15400,
          supplierPayable: 9200,
          cashBalance: 48600,
          todayProfit: 4100,
          lowStockCount: 1,
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/catalog') {
      return new Response(JSON.stringify({
        data: [
          {
            productId: 'PRD-000001',
            name: 'BSRM MS Rod 12mm',
            nameBn: 'বিএসআরএম রড ১২ মিমি',
            sku: 'ROD-12',
            category: 'Steel',
            brand: 'BSRM',
            unit: 'Kg',
            listedPrice: '96.50',
            savedPurchasePrice: '88.00',
            stock: 420,
            minStock: '100',
            status: 'Active',
          },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/parties') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          parties: [
            {
              partyId: 'PTY-000014',
              displayName: 'Rahim Traders',
              phone: '01711000000',
              address: 'Dhaka',
              status: 'Active',
              roles: ['Customer', 'Supplier'],
              roleBalances: [
                { role: 'Customer', receivablePaisa: 1540000, payablePaisa: 0 },
                { role: 'Supplier', receivablePaisa: 0, payablePaisa: 920000 },
              ],
            },
          ],
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/sales') {
      return new Response(JSON.stringify({
        success: true,
        data: [
          {
            invoiceId: 'INV-000101',
            date: '2026-12-01',
            customerName: 'Rahim Traders',
            total: 24500,
            paid: 19800,
            due: 4700,
            discount: 0,
            paymentMethod: 'Cash',
            items: [{ productId: 'PRD-000001', name: 'BSRM MS Rod 12mm', qty: 10, unit: 'Kg', rate: 96.5, lineTotal: 965 }],
          },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/purchases' && method === 'GET') {
      return new Response(JSON.stringify({
        success: true,
        data: [
          {
            purchaseId: 'PUR-000010',
            date: '2026-11-28',
            supplierName: 'BSRM Steels Ltd',
            total: 44000,
            paid: 30000,
          },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/bank/accounts' && method === 'GET') {
      return new Response(JSON.stringify({
        success: true,
        data: [
          {
            bankAccountId: 'BNK-000001',
            accountName: 'DBBL Main Business',
            bankName: 'Dutch-Bangla Bank',
            accountType: 'Bank',
            balance: 145000,
            status: 'Active',
          },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/expenses/bootstrap' && method === 'GET') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          expenses: [
            { expenseId: 'EXP-000001', date: '2026-11-30', category: 'Rent', payee: 'Haji Plaza', amount: 18000, paymentMethod: 'Bank' },
          ],
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/settings' && method === 'GET') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          settings: {
            'Shop Name': 'Kathmahal Hardware',
            'Shop Phone': '01711-000000',
            'Shop Address': 'Gurudaspur, Natore',
          },
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/vendors' && method === 'GET') {
      return new Response(JSON.stringify({
        success: true,
        data: [
          { vendorId: 'VND-000001', displayName: 'Shapla Transport', phone: '01911000000', address: 'Dhaka', payable: 6500, status: 'Active' },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/bank/transfers') {
      return new Response(JSON.stringify({
        success: true,
        data: [
          { transferId: 'TRF-000001', date: '2026-12-01', fromAccountName: 'Cash counter', toAccountName: 'DBBL Main Business', amount: 25000, status: 'Completed' },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/cash-session') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          sessionId: 'CS-2026-12-01',
          status: 'OPEN',
          businessDate: '2026-12-01',
          openingBalancePaisa: 150000,
          expectedClosingPaisa: 245000,
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/users') {
      return new Response(JSON.stringify({
        success: true,
        data: [
          { userId: 'USR-1', displayName: 'Mohammad Shoaib', email: 'owner@example.com', phone: '01711-000000', roleId: 'owner', roleName: 'Owner', disabled: false },
          { userId: 'USR-2', displayName: 'Anis Cashier', email: 'anis@example.com', phone: '01811-000000', roleId: 'cashier', roleName: 'Cashier', disabled: false },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/warranty/bootstrap' && method === 'GET') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          cases: [
            {
              id: 'WRN-000101',
              receivedAtMs: Date.UTC(2026, 11, 2, 10, 0, 0),
              customer: 'Rahim Traders',
              phone: '01711000000',
              invoice: 'INV-000101',
              productId: 'PRD-000001',
              product: 'BSRM MS Rod 12mm',
              serial: 'SN-ROD-001',
              issue: 'Bent coil batch',
              status: 'Diagnosing',
              route: 'Supplier Warranty',
              supplier: 'BSRM Steels Ltd',
              expectedDate: '2026-12-08',
            },
          ],
          serials: [
            { id: 'SRL-1', productId: 'PRD-000001', serialNumber: 'SN-ROD-001', status: 'Under Warranty' },
          ],
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/purchase-drafts' && method === 'GET') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          drafts: [
            {
              draftId: 'PDR-000101',
              supplierId: 'PTY-000014',
              supplierName: 'Rahim Traders',
              purchaseDate: '2026-12-02',
              discount: 50,
              notes: 'Pending truck',
              updatedAtMs: Date.UTC(2026, 11, 2, 11, 0, 0),
              items: [{ productId: 'PRD-000001', name: 'BSRM MS Rod 12mm', qty: 10, unit: 'Kg', unitPrice: 88 }],
            },
          ],
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/audit/ledger' && method === 'GET') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          events: [
            {
              id: 'AUD-000101',
              source: 'warranty',
              action: 'CREATE_CASE',
              reference: 'WRN-000101',
              actor: 'google:owner',
              summary: 'WRN-000101 created for Rahim Traders',
              createdAtMs: Date.UTC(2026, 11, 2, 10, 5, 0),
            },
          ],
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/recycle-bin' && method === 'GET') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          items: [
            {
              kind: 'product',
              recordId: 'PRD-000099',
              title: 'Deleted Sample Valve',
              restorable: true,
              deletedAtMs: Date.UTC(2026, 11, 2, 9, 0, 0),
            },
          ],
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/alerts' && method === 'GET') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          alerts: [
            { alertKey: 'low_stock:PRD-000001', severity: 'critical', title: 'Low stock: BSRM MS Rod 12mm', message: 'Below minimum', acknowledged: false },
            { alertKey: 'warranty_overdue:WRN-000001', severity: 'warning', title: 'Snoozed alert', message: 'Ignored', acknowledged: true },
          ],
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if ((url === '/api/owner/pos/sales' || url === '/api/owner/v2/sales') && method === 'POST') {
      state.postedSales.push(JSON.parse(String(init?.body || '{}')));
      return new Response(JSON.stringify({ success: true, invoiceId: 'INV-000102' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (method === 'POST') {
      state.writes.push({ url, body: JSON.parse(String(init?.body || '{}')) });
      return new Response(JSON.stringify({ success: true, data: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ success: true, data: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
}

test('Exact HisabIQ_ui live-store hydrator replaces all sample fixtures with live /api/owner/* data, caches offline, fails closed on 401, and syncs POS sales', async () => {
  const db = createMemoryOfflineDb();
  let online = true;
  const state = { calls: [], postedSales: [], writes: [], force401: false };
  const fetchImpl = makeOwnerFetch(state);
  const syncEngine = new SherErpOfflineSyncEngine({ db, fetchImpl, isOnline: () => online });

  // 1. Live hydration replaces sample fixtures
  const res = await hydrateSherErpLiveStores({
    db,
    fetchImpl,
    isOnline: () => online,
    syncEngine,
    businessName: 'Kathmahal Hardware',
    displayName: 'Mohammad Shoaib',
  });
  assert.equal(res.status, 'ok');
  assert.equal(res.source, 'live');
  assert.equal(getHydratedSherErpSettings()?.shopName, 'Kathmahal Hardware');
  assert.equal(getHydratedSherErpSettings()?.users.length, 2);
  assert.equal(getHydratedSherErpCashSession()?.id, 'CS-2026-12-01');
  assert.equal(getHydratedSherErpCashSession()?.status, 'Open');
  assert.equal(cashSessions.length, 1);
  assert.equal(accountTransfers.length, 1);
  assert.equal(accountTransfers[0].amount, 25000);
  assert.equal(profitSummary.find(p => p.label === 'Revenue')?.value, 24500);
  assert.equal(expenseBreakdown.find(e => e.name === 'Rent')?.value, 18000);
  assert.equal(dashboardMetrics.todaySales.value, 24500);
  assert.equal(dashboardMetrics.cash.value, 48600);
  assert.equal(dashboardMetrics.cash.bank, 145000);
  assert.equal(salesTrend.length, 14);
  assert.equal(duesToCollect.length, 1);
  assert.equal(duesToCollect[0].name, 'Rahim Traders');

  const prodSnap = getProductImportPreviewSnapshot();
  assert.equal(prodSnap.products.length, 1);
  assert.equal(prodSnap.products[0].name, 'BSRM MS Rod 12mm');
  assert.ok(!prodSnap.products.some(p => p.name.includes('PVC Pipe')), 'Hardcoded sample products must be cleared');

  const partySnap = getPartyPreviewSnapshot();
  assert.equal(partySnap.parties.length, 2);
  assert.equal(partySnap.parties[0].name, 'Rahim Traders');
  assert.equal(partySnap.parties[1].name, 'Shapla Transport');
  assert.deepEqual(partySnap.parties[1].roles, ['Vendor']);

  // 1b. Verify Part 2 write hooks (bank account create, sales return, cash session start/close)
  updateFinancePreview('accounts', accs => [
    ...accs,
    { id: 'BNK-NEW', name: 'City Bank', type: 'Bank', institution: 'City Bank', number: '9988', balance: 5000, openingBalance: 5000, status: 'Active', lastActivity: 'Now' },
  ]);
  updateSalesPreview('returns', items => [
    { id: 'RTN-1', date: '01 Dec 2026', customer: 'Rahim Traders', invoices: ['INV-000101'], items: 'Rod x1', amount: 96.5, settlement: 'Adjust due' },
    ...items,
  ]);
  persistSherErpCashSessionStart('op-cs-start', 1500, 'Morning float');
  persistSherErpCashSessionClose('op-cs-close', 2450, 'Matched');
  await new Promise(r => setTimeout(r, 20));
  assert.ok(state.writes.some(w => w.url === '/api/owner/bank/accounts' && w.body.accountName === 'City Bank'));
  assert.ok(state.writes.some(w => w.url === '/api/owner/returns/batch' && w.body.returnId === 'RTN-1'));
  assert.ok(state.writes.some(w => w.url === '/api/owner/cash-session/start' && w.body.operationId === 'op-cs-start'));
  assert.ok(state.writes.some(w => w.url === '/api/owner/cash-session/close' && w.body.operationId === 'op-cs-close'));

  // 1c. Verify Warranty/Serials, Bulk Import/Purchase Drafts, and Audit/Recycle Bin/Alerts hydration & writes
  assert.equal(warrantyCases.length, 1);
  assert.equal(warrantyCases[0].id, 'WRN-000101');
  assert.equal(warrantyCases[0].status, 'Checking');
  assert.equal(warrantyCases[0].route, 'Supplier');
  assert.equal(getPurchaseDrafts().length, 1);
  assert.equal(getPurchaseDrafts()[0].id, 'PDR-000101');
  assert.equal(auditSourceRecords.length, 1);
  assert.equal(auditSourceRecords[0].reference, 'WRN-000101');
  assert.equal(recoveryStore.snapshot().length, 1);
  assert.equal(recoveryStore.snapshot()[0].sourceId, 'PRD-000099');
  assert.equal(dashboardNotifications.length, 1);
  assert.equal(dashboardNotifications[0].id, 'low_stock:PRD-000001');
  assert.equal(dashboardNotifications[0].tone, 'danger');

  persistSherErpWarrantyCaseCreate({
    id: 'WRN-LOCAL-1',
    receivedAt: '02 Dec 2026',
    customer: 'Rahim Traders',
    phone: '01711000000',
    invoice: 'INV-000101',
    productId: 'PRD-000001',
    product: 'BSRM MS Rod 12mm',
    serial: 'SN-ROD-002',
    issue: 'Bent',
    status: 'Received',
    route: 'Supplier',
    supplier: 'BSRM Steels Ltd',
    events: [],
  });
  persistSherErpWarrantyCaseStatus('WRN-000101', { status: 'Resolved', route: 'Manufacturer' }, 'Replaced unit');
  persistSherErpSerialRegister({ productId: 'PRD-000001', entries: [{ serialNumber: 'SN-ROD-002' }] });
  persistSherErpSerialStatus({ serialNumber: 'SN-ROD-002', status: 'Sold' });
  persistSherErpAlertAcknowledge('low_stock:PRD-000001', 60);
  persistSherErpSaleVoidV2('INV-V2-001', 'Customer cancelled');

  const savedDraft = savePurchaseDraft({
    tenantId: 't1',
    supplierId: 'PTY-000014',
    supplierName: 'Rahim Traders',
    date: '2026-12-02',
    backdateReason: '',
    referenceNo: 'REF-1',
    notes: 'Live draft save',
    lines: [{ id: 'l-1', product: prodSnap.products[0], quantity: '5', unit: 'Kg', unitCost: '88', sellingPrice: '96.5', total: 440 }],
    payments: [],
    discount: '0',
    discountMode: 'fixed',
    photos: [],
    total: 440,
  });
  consumePurchaseDraft(savedDraft.id);

  commitProductImportPreview({
    sessionId: '11111111-1111-4111-8111-111111111111',
    baseRevision: getProductImportPreviewSnapshot().revision,
    issues: [],
    skipped: 0,
    updates: [],
    creates: [
      {
        sourceRow: 2,
        product: {
          id: 'PRD-IMP-1',
          name: 'Imported PVC Elbow',
          sku: 'PVC-ELB-1',
          category: 'Plumbing',
          unit: 'Pcs',
          stock: 0,
          minStock: 5,
          sellPrice: 45,
          purchasePrice: 30,
          active: true,
        },
      },
    ],
  });

  await new Promise(r => setTimeout(r, 20));
  assert.ok(state.writes.some(w => w.url === '/api/owner/warranty/cases' && w.body.serial === 'SN-ROD-002'));
  assert.ok(state.writes.some(w => w.url === '/api/owner/warranty/cases/status' && w.body.caseId === 'WRN-000101' && w.body.status === 'Delivered' && w.body.route === 'Direct Replacement'));
  assert.ok(state.writes.some(w => w.url === '/api/owner/serials/register' && w.body.productId === 'PRD-000001'));
  assert.ok(state.writes.some(w => w.url === '/api/owner/serials/status' && w.body.serialNumber === 'SN-ROD-002'));
  assert.ok(state.writes.some(w => w.url === '/api/owner/alerts/acknowledge' && w.body.alertKey === 'low_stock:PRD-000001' && w.body.snoozeMinutes === 60));
  assert.ok(state.writes.some(w => w.url === '/api/owner/v2/sales/void' && w.body.invoiceId === 'INV-V2-001'));
  assert.ok(state.writes.some(w => w.url === '/api/owner/purchase-drafts' && w.body.draftId === savedDraft.id));
  assert.ok(state.writes.some(w => w.url === '/api/owner/purchase-drafts/status' && w.body.draftId === savedDraft.id && w.body.nextStatus === 'Deleted'));
  assert.ok(state.writes.some(w => w.url === '/api/owner/import/commit' && w.body.importKind === 'products' && w.body.rows[0].name === 'Imported PVC Elbow'));

  const salesSnap = getSalesPreviewSnapshot();
  assert.equal(salesSnap.invoices.length, 1);
  assert.equal(salesSnap.invoices[0].invoice, 'INV-000101');

  assert.equal(availablePurchases().length, 1);
  assert.equal(availablePurchases()[0].ref, 'PUR-000010');
  assert.equal(getExpensePreviewSnapshot().expenses.length, 1);
  assert.equal(getFinancePreviewSnapshot().accounts.length, 3);
  assert.ok(await db.getSnapshot(LIVE_SNAPSHOT_KEY));

  // 2. Offline restore works without hitting network
  online = false;
  const callsBeforeOffline = state.calls.length;
  const offRes = await hydrateSherErpLiveStores({
    db,
    fetchImpl,
    isOnline: () => online,
    syncEngine,
    businessName: 'Kathmahal Hardware',
    displayName: 'Mohammad Shoaib',
  });
  assert.equal(offRes.status, 'ok');
  assert.equal(offRes.source, 'offline-cache');
  assert.equal(state.calls.length, callsBeforeOffline);
  assert.equal(dashboardMetrics.todaySales.value, 24500);

  // 3. Offline POS sale queues into FIFO outbox and replays on reconnect
  notifySherErpSaleCompleted({
    invoice: 'INV-C1-0001',
    customer: 'Walk-in customer',
    subtotal: 965,
    discount: 0,
    total: 965,
    paid: 965,
    due: 0,
    method: 'Cash',
    lines: [{ productId: 'PRD-000001', name: 'BSRM MS Rod 12mm', soldBaseQuantity: 10, unit: 'Kg', price: 96.5, total: 965 }],
  });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(syncEngine.getSnapshot().pendingCount, 1);

  online = true;
  await syncEngine.syncNow();
  assert.equal(syncEngine.getSnapshot().pendingCount, 0);
  assert.equal(state.postedSales.length, 1);
  assert.equal(state.postedSales[0].offlineInvoiceNumber, 'INV-C1-0001');
  assert.equal(state.postedSales[0].allowNegativeStockReconcile, true);

  // 4. 401 fails closed
  state.force401 = true;
  const unauthRes = await hydrateSherErpLiveStores({
    db,
    fetchImpl,
    isOnline: () => true,
    syncEngine,
  });
  assert.equal(unauthRes.status, 'unauthorized');
});

test('Tier 1 UI Gaps: Staff session fallback + permission-filtered nav, Team/Roles CRUD, Trusted Devices, Invoice Logo, and Sold Serial status', async () => {
  const db = createMemoryOfflineDb();
  const seen = [];
  const fetchImpl = async (input, init) => {
    const url = typeof input === 'string' ? input : String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    seen.push({ url, method, body });

    if (url === '/api/owner/auth/session') {
      return new Response(JSON.stringify({ error: 'Owner session required' }), { status: 401 });
    }
    if (url === '/api/owner/staff/session') {
      return new Response(JSON.stringify({
        authenticated: true,
        shopId: 'shop-staff-1',
        role: 'Cashier',
        user: { id: 'USR-CASHIER-1', name: 'Anis Cashier', mobile: '01720000001', role: 'Cashier' },
        permissions: { pos: { view: true, add: true, edit: false }, products: { view: true, add: false } },
        allowedModules: ['pos', 'products'],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/app-shell') {
      return new Response(JSON.stringify({ success: true, data: { shopName: 'Kathmahal Timber', currencySymbol: '৳' } }), { status: 200 });
    }
    if (url === '/api/owner/staff/logout' && method === 'POST') {
      return new Response(JSON.stringify({ signedOut: true }), { status: 200 });
    }
    if (url === '/api/owner/dashboard') {
      return new Response(JSON.stringify({ success: false, code: 'STAFF_PERMISSION_DENIED' }), { status: 403 });
    }
    if (url === '/api/owner/catalog') {
      return new Response(JSON.stringify({ data: [{ productId: 'PRD-1', name: 'Plywood 18mm', unit: 'Sheet', listedPrice: '1500', stock: 10, status: 'Active' }] }), { status: 200 });
    }
    if (url === '/api/owner/roles' && method === 'GET') {
      return new Response(JSON.stringify({ success: true, data: [{ roleId: 'ROL-1', name: 'Cashier', status: 'Active', permissions: { pos: { view: true, add: true } } }] }), { status: 200 });
    }
    if (url === '/api/owner/trusted-devices' && method === 'GET') {
      return new Response(JSON.stringify({
        success: true,
        devices: [{ deviceId: 'DEV-01', deviceLabel: 'Counter Chrome', mobileKey: '01711000000', createdAtMs: 1_700_000_000_000, lastUsedAtMs: 1_700_000_100_000, expiresAtMs: 1_800_000_000_000, status: 'Active' }],
      }), { status: 200 });
    }
    if (url === '/api/owner/users/invite' && method === 'POST') {
      return new Response(JSON.stringify({ success: true, data: { shopId: 'shop-staff-1', userId: 'USR-NEW-1', mobile: '01711223344', roleName: 'Cashier', activationToken: 'a'.repeat(64), expiresAtMs: Date.now() + 900_000 } }), { status: 201 });
    }
    if (url === '/api/owner/users/reissue-invite' && method === 'POST') {
      return new Response(JSON.stringify({ success: true, data: { shopId: 'shop-staff-1', userId: 'USR-NEW-1', activationToken: 'b'.repeat(64), expiresAtMs: Date.now() + 900_000 } }), { status: 200 });
    }
    if (url === '/api/owner/roles' && method === 'POST') {
      return new Response(JSON.stringify({ success: true, data: { id: 'ROL-2', name: 'Manager' } }), { status: 201 });
    }
    if (url === '/api/owner/settings/invoice-logo' && method === 'POST') {
      return new Response(JSON.stringify({ success: true, data: { dataUri: 'data:image/png;base64,iVBORw0KGgo=' } }), { status: 200 });
    }
    if (url === '/api/owner/settings/invoice-logo/remove' && method === 'POST') {
      return new Response(JSON.stringify({ success: true, data: { removed: true } }), { status: 200 });
    }
    return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
  };

  // 1. Staff session fallback + permission-filtered navigation
  const boot = await bootstrapSherErpSession({ db, fetchImpl, isOnline: () => true });
  assert.equal(boot.status, 'authenticated');
  assert.equal(boot.isStaffSession, true);
  assert.equal(boot.roleName, 'Cashier');
  assert.equal(boot.businessName, 'Kathmahal Timber');
  assert.ok(boot.features.includes('staff-rbac'));
  const staffSnap = {
    status: 'authenticated',
    epoch: 1,
    accessToken: 'cookie-session',
    userId: boot.userId,
    username: boot.username,
    displayName: boot.displayName,
    tenantId: boot.tenantId,
    businessName: boot.businessName,
    roleName: boot.roleName,
    timezone: boot.timezone,
    permissions: [...boot.permissions],
    features: [...boot.features],
  };
  assert.equal(resolveConnectedNavAccess(staffSnap, 'pos'), true);
  assert.equal(resolveConnectedNavAccess(staffSnap, 'products'), true);
  assert.equal(resolveConnectedNavAccess(staffSnap, 'purchases'), false);
  assert.equal(resolveConnectedNavAccess(staffSnap, 'settings'), false);
  assert.equal(resolveConnectedNavAccess(staffSnap, 'owner'), false);
  assert.ok(mapStaffPermissionsToConnectedCodes('Administrator', { all: true }).includes('sale.invoice.create'));

  // Staff hydration tolerates 403 on restricted /api/owner/dashboard without bouncing user out
  const staffHydrate = await hydrateSherErpLiveStores({ db, fetchImpl, isOnline: () => true, isStaffSession: true });
  assert.equal(staffHydrate.status, 'ok');

  // Staff logout hits /api/owner/staff/logout (not Owner logout)
  await logoutSherErpSession({ db, fetchImpl, clearServiceWorkerCaches: async () => {} });
  assert.ok(seen.some(s => s.url === '/api/owner/staff/logout' && s.method === 'POST'));

  // 2. Owner hydration loads Roles & Trusted Devices and exercises all Tier 1 write helpers
  const ownerHydrate = await hydrateSherErpLiveStores({
    db,
    fetchImpl: async (input, init) => {
      const url = typeof input === 'string' ? input : String(input);
      if (url === '/api/owner/dashboard') return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
      return fetchImpl(input, init);
    },
    isOnline: () => true,
    isStaffSession: false,
  });
  assert.equal(ownerHydrate.status, 'ok');
  assert.equal(getHydratedSherErpSettings()?.roles.length, 1);
  assert.equal(getHydratedSherErpTrustedDevices().length, 1);
  assert.equal(getHydratedSherErpTrustedDevices()[0].deviceId, 'DEV-01');

  const inv = await inviteSherErpStaff({ fullName: 'New Cashier', mobile: '01711223344', roleName: 'Cashier' });
  assert.equal(inv.ok, true);
  assert.equal(inv.data?.activationToken, 'a'.repeat(64));
  const reissued = await reissueSherErpStaffInvite('USR-NEW-1');
  assert.equal(reissued.ok, true);
  assert.equal((await updateSherErpStaffUser('USR-NEW-1', { name: 'Renamed', mobile: '01711223344', role: 'Cashier' })).ok, true);
  assert.equal((await setSherErpStaffUserStatus('USR-NEW-1', 'Inactive')).ok, true);
  assert.equal((await resetSherErpStaffPassword('USR-NEW-1', 'NewPass2026!')).ok, true);
  assert.equal((await deleteSherErpStaffUser('USR-NEW-1')).ok, true);

  assert.equal((await createSherErpRole({ name: 'Manager', permissions: { pos: { view: true } } })).ok, true);
  assert.equal((await updateSherErpRole('ROL-2', { name: 'Senior Manager', permissions: { pos: { view: true } } })).ok, true);
  assert.equal((await setSherErpRoleStatus('ROL-2', 'Inactive')).ok, true);
  assert.equal((await deleteSherErpRole('ROL-2')).ok, true);

  assert.equal((await revokeSherErpTrustedDevice('DEV-01')).ok, true);
  assert.equal(getHydratedSherErpTrustedDevices().length, 0);

  const logoUp = await uploadSherErpInvoiceLogo('iVBORw0KGgo=', 'image/png');
  assert.equal(logoUp.ok, true);
  assert.equal(getHydratedSherErpSettings()?.invoiceLogo, 'data:image/png;base64,iVBORw0KGgo=');
  const logoRm = await removeSherErpInvoiceLogo();
  assert.equal(logoRm.ok, true);
  assert.equal(getHydratedSherErpSettings()?.invoiceLogo, '');

  // POS sale with serials posts both /api/owner/v2/sales and /api/owner/serials/status
  notifySherErpSaleCompleted({
    invoice: 'INV-SRL-1',
    customer: 'Karim',
    subtotal: 1500,
    discount: 0,
    total: 1500,
    paid: 1500,
    due: 0,
    method: 'Cash',
    lines: [{ productId: 'PRD-1', name: 'Plywood 18mm', soldBaseQuantity: 1, unit: 'Sheet', price: 1500, total: 1500, serials: ['SN-PLY-001'] }],
  });
  await new Promise(r => setTimeout(r, 20));
  assert.ok(seen.some(s => s.url === '/api/owner/serials/status' && s.body?.serialNumber === 'SN-PLY-001' && s.body?.status === 'Sold'));
});
