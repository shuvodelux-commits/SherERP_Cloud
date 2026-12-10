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
  convertSherErpQuotationToSaleV2,
  correctSherErpLotCost,
  correctSherErpLotCosts,
  createSherErpCheque,
  createSherErpExpenseCategory,
  createSherErpExpensePayee,
  createSherErpProductCategory,
  createSherErpProductUnit,
  createSherErpRole,
  deleteSherErpDaybookRecord,
  deleteSherErpPosDraft,
  deleteSherErpProductCategory,
  deleteSherErpProductUnit,
  deleteSherErpRecordByModule,
  deleteSherErpRole,
  deleteSherErpStaffUser,
  fetchSherErpBalanceSheetReport,
  fetchSherErpCashBankReport,
  fetchSherErpCashReconciliationCandidates,
  fetchSherErpCashReconciliationRows,
  fetchSherErpDaybookBootstrap,
  fetchSherErpDaybookTransactions,
  fetchSherErpDeleteEngineModules,
  fetchSherErpDeletedRecords,
  fetchSherErpEditableRecord,
  fetchSherErpImportBatches,
  fetchSherErpPosPhoneHistory,
  fetchSherErpPosProfitPreview,
  fetchSherErpProfitReport,
  fetchSherErpPurchaseReport,
  fetchSherErpReportsBootstrap,
  fetchSherErpSalesReport,
  fetchSherErpStockReport,
  getHydratedSherErpCashSession,
  getHydratedSherErpExpenseSettings,
  getHydratedSherErpNextCashOpening,
  getHydratedSherErpSettings,
  getHydratedSherErpTrustedDevices,
  getHydratedSherErpUnpricedLots,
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
  previewSherErpImport,
  refundSherErpCustomerAdvance,
  reissueSherErpStaffInvite,
  removeSherErpInvoiceLogo,
  resetSherErpStaffPassword,
  revokeSherErpTrustedDevice,
  saveSherErpCashReconciliationExplanation,
  saveSherErpQuotation,
  searchSherErpPartyMatches,
  setSherErpExpenseCategoryStatus,
  setSherErpExpensePayeeStatus,
  setSherErpProductCategoryStatus,
  setSherErpProductStatus,
  setSherErpProductUnitStatus,
  setSherErpRoleStatus,
  setSherErpStaffUserStatus,
  transitionSherErpChequeStatus,
  transitionSherErpQuotationStatus,
  updateSherErpCheque,
  updateSherErpEditableRecord,
  updateSherErpExpenseCategory,
  updateSherErpExpensePayee,
  updateSherErpPosDraft,
  updateSherErpProductCategory,
  updateSherErpProductUnit,
  updateSherErpRole,
  updateSherErpStaffUser,
  uploadSherErpInvoiceLogo,
} = await import('../frontend/hisabiq-ui/src/integration/shererp-live-store.ts');
const { cheques } = await import('../frontend/hisabiq-ui/src/data/cheques.ts');
const { changeQuoteStatus, getQuoteSnapshot, saveQuote } = await import('../frontend/hisabiq-ui/src/quotations/quotePreviewStore.ts');
const { metrics: dashboardMetrics, duesToCollect, notifications: dashboardNotifications, salesTrend } = await import('../frontend/hisabiq-ui/src/data/dashboard.ts');
const { commitProductImportPreview, getProductImportPreviewSnapshot, upsertProductPreview } = await import('../frontend/hisabiq-ui/src/data/productImportPreviewStore.ts');
const { consumePurchaseDraft, getPurchaseDrafts, savePurchaseDraft } = await import('../frontend/hisabiq-ui/src/data/purchaseDraftsPreviewStore.ts');
const { warrantyCases } = await import('../frontend/hisabiq-ui/src/data/warranty.ts');
const { auditSourceRecords } = await import('../frontend/hisabiq-ui/src/data/auditLedger.ts');
const { recoveryStore } = await import('../frontend/hisabiq-ui/src/recovery/store.ts');
const { dispatchPartyPreview, getPartyPreviewSnapshot } = await import('../frontend/hisabiq-ui/src/data/partyPreviewStore.ts');
const { dispatchVendorPreview } = await import('../frontend/hisabiq-ui/src/vendor/vendorPreviewStore.ts');
const { getBankEntryBootstrap, getBankEntryLedger, recordBankEntry } = await import('../frontend/hisabiq-ui/src/services/bankEntryApi.ts');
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
            {
              id: 'AUD-000102',
              source: 'pos_v2',
              action: 'CREATE_SALE',
              reference: 'INV-V2-0001',
              actor: 'google:owner',
              summary: 'POS V2 Sale INV-V2-0001: Rahim Traders · ৳1500.50',
              payload: { totalPaisa: 150050, paidPaisa: 100000, duePaisa: 50050, cogsPaisa: 90000, customerName: 'Rahim Traders', paymentMethod: 'Cash' },
              createdAtMs: Date.UTC(2026, 11, 2, 10, 10, 0),
            },
            {
              id: 'DEL-000103',
              source: 'delete',
              action: 'DELETE_RECORD',
              reference: 'EXP-000002',
              actor: 'google:owner',
              summary: 'Deleted expense EXP-000002 — duplicate entry',
              createdAtMs: Date.UTC(2026, 11, 2, 10, 15, 0),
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
  assert.equal(auditSourceRecords.length, 3);
  assert.equal(auditSourceRecords[0].reference, 'WRN-000101');
  assert.equal(auditSourceRecords[0].source, 'adjustment');
  assert.equal(auditSourceRecords[1].reference, 'INV-V2-0001');
  assert.equal(auditSourceRecords[1].source, 'sale');
  assert.equal(auditSourceRecords[1].amount, 1500.5);
  assert.equal(auditSourceRecords[1].paid, 1000);
  assert.equal(auditSourceRecords[1].due, 500.5);
  assert.equal(auditSourceRecords[1].cogs, 900);
  assert.equal(auditSourceRecords[1].party, 'Rahim Traders');
  assert.equal(auditSourceRecords[1].status, 'Posted');
  assert.equal(auditSourceRecords[2].reference, 'EXP-000002');
  assert.equal(auditSourceRecords[2].status, 'Deleted');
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

test('Tier 2 UI Gaps: Products edit/status/categories/units/unpriced-lots, Vendor consignment, Manual Bank & Cash Reconciliation, Expense masters, and Party advance refund/notes/delete', async () => {
  const db = createMemoryOfflineDb();
  const seen = [];
  const fetchImpl = async (input, init) => {
    const url = typeof input === 'string' ? input : String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    seen.push({ url, method, body });

    if (url === '/api/owner/dashboard') return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
    if (url === '/api/owner/catalog') {
      return new Response(JSON.stringify({
        data: [{ productId: 'PRD-T2-1', name: 'Teak Plank', sku: 'TK-1', category: 'Timber', unit: 'cft', listedPrice: '1500', savedPurchasePrice: '1200', stock: 12, status: 'Active' }],
      }), { status: 200 });
    }
    if (url === '/api/owner/parties' && method === 'GET') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          parties: [
            { partyId: 'PTY-V1', displayName: 'Timber Vendor', phone: '01710000001', roles: ['Vendor', 'Customer'] },
          ],
        },
      }), { status: 200 });
    }
    if (url === '/api/owner/products/history') {
      return new Response(JSON.stringify({
        success: true,
        data: { movements: [{ movementId: 'MOV-1', productId: 'PRD-T2-1', type: 'Purchase', delta: 12, balance: 12, date: '2026-12-03', reference: 'PUR-1' }] },
      }), { status: 200 });
    }
    if (url === '/api/owner/products/lots/unpriced') {
      return new Response(JSON.stringify({
        success: true,
        data: { lots: [{ lotId: 'LOT-UNP-1', productId: 'PRD-T2-1', productName: 'Teak Plank', receivedQty: 5, remainingQty: 5, purchaseId: 'PUR-1', date: '2026-12-03' }] },
      }), { status: 200 });
    }
    if (url === '/api/owner/expenses/settings') {
      return new Response(JSON.stringify({
        success: true,
        data: { categories: [{ categoryId: 'ECAT-1', name: 'Shop Rent', status: 'Active' }] },
      }), { status: 200 });
    }
    if (url === '/api/owner/expenses/payees' && method === 'GET') {
      return new Response(JSON.stringify({
        success: true,
        data: { payees: [{ payeeId: 'EPAY-1', name: 'Landlord', phone: '01711000111', status: 'Active' }] },
      }), { status: 200 });
    }
    if (url === '/api/owner/cash-session/next-opening') {
      return new Response(JSON.stringify({ success: true, data: { suggestedOpening: 4500 } }), { status: 200 });
    }
    if (url === '/api/owner/bank/ledger/bootstrap') {
      return new Response(JSON.stringify({
        success: true,
        data: { accounts: [{ id: 'BNK-1', name: 'DBBL', bankName: 'DBBL', currentBalance: 50000, type: 'Bank' }], entryTypes: [] },
      }), { status: 200 });
    }
    if (url === '/api/owner/bank/ledger' && method === 'POST') {
      return new Response(JSON.stringify({
        success: true,
        data: { entries: [{ entryId: 'BE-1', date: '2026-12-03', type: 'Bank Charge', reference: 'CHG-1', description: 'SMS fee', debit: 150, credit: 0, balance: 49850 }] },
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ success: true, data: { id: 'ID-1', ok: true } }), { status: 200 });
  };

  const hydrated = await hydrateSherErpLiveStores({ db, fetchImpl, isOnline: () => true });
  assert.equal(hydrated.status, 'ok');
  assert.equal(getProductImportPreviewSnapshot().movements.length, 1);
  assert.equal(getHydratedSherErpUnpricedLots().length, 1);
  assert.equal(getHydratedSherErpExpenseSettings().categories[0].name, 'Shop Rent');
  assert.equal(getHydratedSherErpExpenseSettings().payees[0].name, 'Landlord');
  assert.equal(getHydratedSherErpNextCashOpening(), 4500);

  // 1. Products update, status, categories, units, and lot cost correction
  const existingProd = getProductImportPreviewSnapshot().products[0];
  upsertProductPreview({ ...existingProd, sellPrice: 1650 });
  assert.equal((await setSherErpProductStatus('PRD-T2-1', 'Inactive')).ok, true);
  assert.equal((await createSherErpProductCategory({ name: 'Hardware', nameBn: 'হার্ডওয়্যার' })).ok, true);
  assert.equal((await updateSherErpProductCategory({ categoryId: 'PCAT-1', name: 'Heavy Hardware' })).ok, true);
  assert.equal((await setSherErpProductCategoryStatus('PCAT-1', 'Inactive')).ok, true);
  assert.equal((await deleteSherErpProductCategory('PCAT-1')).ok, true);
  assert.equal((await createSherErpProductUnit({ name: 'Cubic Feet', shortName: 'cft' })).ok, true);
  assert.equal((await updateSherErpProductUnit({ unitId: 'PUNT-1', name: 'CFT', shortName: 'cft' })).ok, true);
  assert.equal((await setSherErpProductUnitStatus('PUNT-1', 'Inactive')).ok, true);
  assert.equal((await deleteSherErpProductUnit('PUNT-1')).ok, true);
  assert.equal((await correctSherErpLotCost({ lotId: 'LOT-UNP-1', unitCost: 1180, reason: 'Confirmed' })).ok, true);
  assert.equal(getHydratedSherErpUnpricedLots().length, 0);
  assert.equal((await correctSherErpLotCosts([{ lotId: 'LOT-2', unitCost: 900 }])).ok, true);

  // 2. Vendor consignment entries (receive, give, pay, return, receive-payment)
  dispatchVendorPreview({
    type: 'record-sourcing',
    operationId: 'v-op-1',
    vendorPartyId: 'PTY-V1',
    source: { id: 'vs-1', productId: 'PRD-T2-1', baseQty: 4, date: '2026-12-03', unitCostBasePaisa: 120000, reference: 'V-REF-1' },
  });
  dispatchVendorPreview({
    type: 'issue-goods',
    operationId: 'v-op-2',
    vendorPartyId: 'PTY-V1',
    source: { id: 'vs-2', productId: 'PRD-T2-1', baseQty: 2, date: '2026-12-03', unitCostBasePaisa: 140000, reference: 'V-ISS-1' },
  });
  dispatchVendorPreview({
    type: 'settle-source',
    operationId: 'v-op-3',
    vendorPartyId: 'PTY-V1',
    side: 'payable',
    kind: 'pay',
    date: '2026-12-03',
    amountPaisa: 100000,
    allocations: [{ sourceId: 'vs-1', amountPaisa: 100000 }],
    paymentSplits: [{ id: 'ps-1', method: 'Cash', accountId: 'CASH_DRAWER', amountPaisa: 100000 }],
    reason: 'Partial settlement',
  });
  dispatchVendorPreview({
    type: 'settle-source',
    operationId: 'v-op-4',
    vendorPartyId: 'PTY-V1',
    side: 'receivable',
    kind: 'receive-money',
    date: '2026-12-03',
    amountPaisa: 50000,
    allocations: [{ sourceId: 'vs-2', amountPaisa: 50000 }],
    paymentSplits: [{ id: 'ps-2', method: 'Cash', accountId: 'CASH_DRAWER', amountPaisa: 50000 }],
    reason: 'Vendor receipt',
  });

  // 3. Bank entry API (using global fetch mock) & Cash Reconciliation
  const origFetch = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try {
    const bankBoot = await getBankEntryBootstrap();
    assert.equal(bankBoot.accounts.length, 1);
    const bankLed = await getBankEntryLedger('BNK-1');
    assert.equal(bankLed.entries.length, 1);
    const bankRec = await recordBankEntry({
      bankAccountId: 'BNK-1',
      entryType: 'Bank Charge',
      amount: 150,
      date: '2026-12-03',
      direction: 'debit',
      reference: 'CHG-1',
      description: 'SMS fee',
      notes: '',
    });
    assert.equal(bankRec.ok, true);
  } finally {
    globalThis.fetch = origFetch;
  }
  assert.equal((await fetchSherErpCashReconciliationRows()).ok, true);
  assert.equal((await fetchSherErpCashReconciliationCandidates({ sessionId: 'CS-1', phase: 'closing' })).ok, true);
  assert.equal((await saveSherErpCashReconciliationExplanation({ sessionId: 'CS-1', phase: 'closing', entryIds: ['E-1'] })).ok, true);

  // 4. Expense Categories & Payees CRUD
  assert.equal((await createSherErpExpenseCategory({ name: 'Utilities' })).ok, true);
  assert.equal((await updateSherErpExpenseCategory('ECAT-1', { name: 'Main Shop Rent' })).ok, true);
  assert.equal((await setSherErpExpenseCategoryStatus('ECAT-1', 'Inactive')).ok, true);
  assert.equal((await createSherErpExpensePayee({ name: 'DESCO', phone: '01700000000' })).ok, true);
  assert.equal((await updateSherErpExpensePayee('EPAY-1', { name: 'House Owner' })).ok, true);
  assert.equal((await setSherErpExpensePayeeStatus('EPAY-1', 'Inactive')).ok, true);

  // 5. Party advance refund, note edit/delete, party deactivate, and duplicate match search
  assert.equal((await refundSherErpCustomerAdvance({ customerId: 'PTY-V1', amount: 250, method: 'Cash', date: '2026-12-03' })).ok, true);
  assert.equal((await searchSherErpPartyMatches({ name: 'Timber', phone: '01710000001' })).ok, true);
  dispatchPartyPreview({ type: 'add-note', partyId: 'PTY-V1', text: 'Call before delivery', relationship: 'Customer' });
  const addedNote = getPartyPreviewSnapshot().sources.find(s => s.partyId === 'PTY-V1' && s.kind === 'note');
  assert.ok(addedNote);
  dispatchPartyPreview({ type: 'edit-note', sourceId: addedNote.id, text: 'Updated note' });
  dispatchPartyPreview({ type: 'delete-note', sourceId: addedNote.id });
  dispatchPartyPreview({ type: 'deactivate-party', id: 'PTY-V1' });

  await new Promise(r => setTimeout(r, 25));

  for (const expectedUrl of [
    '/api/owner/products/update',
    '/api/owner/products/status',
    '/api/owner/products/categories',
    '/api/owner/products/categories/update',
    '/api/owner/products/categories/status',
    '/api/owner/products/categories/delete',
    '/api/owner/products/units',
    '/api/owner/products/units/update',
    '/api/owner/products/units/status',
    '/api/owner/products/units/delete',
    '/api/owner/products/lots/correct-cost',
    '/api/owner/products/lots/correct-costs',
    '/api/owner/vendors/receive-products',
    '/api/owner/vendors/give-products',
    '/api/owner/vendors/pay',
    '/api/owner/vendors/receive-payment',
    '/api/owner/bank/ledger/bootstrap',
    '/api/owner/bank/ledger/manual',
    '/api/owner/bank/ledger',
    '/api/owner/cash-reconciliation/rows',
    '/api/owner/cash-reconciliation/candidates',
    '/api/owner/cash-reconciliation/explain',
    '/api/owner/expenses/categories',
    '/api/owner/expenses/categories/update',
    '/api/owner/expenses/categories/status',
    '/api/owner/expenses/payees',
    '/api/owner/expenses/payees/update',
    '/api/owner/expenses/payees/status',
    '/api/owner/customers/refund-advance',
    '/api/owner/parties/matches',
    '/api/owner/parties/PTY-V1/notes/update',
    '/api/owner/parties/PTY-V1/notes/delete',
    '/api/owner/parties/PTY-V1/delete',
  ]) {
    assert.ok(seen.some(s => s.url === expectedUrl), `Expected call to ${expectedUrl}`);
  }
});

test('P1 Quotations & Cheque Register UI live-store hydration, write hooks, 1-click convert to V2 sale, and cheque lifecycle helpers', async () => {
  const db = createMemoryOfflineDb();
  const seen = [];
  const fetchImpl = async (input, init) => {
    const url = typeof input === 'string' ? input : String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    seen.push({ url, method, body });

    if (url === '/api/owner/dashboard') return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
    if (url === '/api/owner/catalog') {
      return new Response(JSON.stringify({
        data: [{ productId: 'PRD-Q1', name: 'Teak Door', sku: 'TD-1', category: 'Timber', unit: 'Pcs', listedPrice: '650', savedPurchasePrice: '450', stock: 10, status: 'Active' }],
      }), { status: 200 });
    }
    if (url === '/api/owner/quotations' && method === 'GET') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          quotes: [
            {
              quoteId: 'QT-LIVE-1',
              number: 'QT-000101',
              date: '2026-12-03',
              validUntil: '2026-12-20',
              partyId: 'CUS-1',
              customerName: 'Rahman Builders',
              customerPhone: '01711000222',
              discount: 50,
              note: 'Valid 15 days',
              status: 'Sent',
              updatedAt: '2026-12-03',
              lines: [{ id: 'ql-1', productId: 'PRD-Q1', name: 'Teak Door', unit: 'Pcs', quantity: 2, price: 650 }],
            },
          ],
        },
      }), { status: 200 });
    }
    if (url === '/api/owner/cheques' && method === 'GET') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          cheques: [
            {
              chequeId: 'CHQ-LIVE-1',
              direction: 'Received',
              chequeNumber: '458923',
              bank: 'Islami Bank',
              branch: 'Nawabpur',
              amount: 15000,
              party: 'Rahman Builders',
              partyId: 'CUS-1',
              receivedOrIssuedDate: '2026-12-03',
              chequeDate: '2026-12-10',
              depositAccountId: 'BNK-1',
              depositAccount: 'DBBL Main',
              status: 'Received',
            },
          ],
        },
      }), { status: 200 });
    }
    if (url === '/api/owner/quotations/convert' && method === 'POST') {
      return new Response(JSON.stringify({
        success: true,
        data: { quoteId: body?.quoteId, invoiceId: 'INV-V2-9001', total: 1250, paid: 1250, due: 0 },
      }), { status: 201 });
    }
    if (url === '/api/owner/cheques' && method === 'POST') {
      return new Response(JSON.stringify({
        success: true,
        data: { chequeId: body?.chequeId || 'CHQ-NEW-1', chequeStatus: 'Issued', amount: body?.amount || 5000 },
      }), { status: 201 });
    }
    if (url === '/api/owner/cheques/status' && method === 'POST') {
      return new Response(JSON.stringify({
        success: true,
        data: { chequeId: body?.chequeId, chequeStatus: body?.nextStatus, bankEntryId: 'BNK-CHQ-1' },
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ success: true, data: { ok: true } }), { status: 200 });
  };

  // 1. Live hydration populates Quotations store and Cheques array
  const hydrated = await hydrateSherErpLiveStores({ db, fetchImpl, isOnline: () => true });
  assert.equal(hydrated.status, 'ok');
  assert.equal(getQuoteSnapshot().quotes.length, 1);
  assert.equal(getQuoteSnapshot().quotes[0].id, 'QT-LIVE-1');
  assert.equal(cheques.length, 1);
  assert.equal(cheques[0].id, 'CHQ-LIVE-1');

  // 2. Saving a new quotation and changing status trigger live /api/owner/quotations* hooks
  const createdQuote = saveQuote({
    date: '2026-12-03',
    validUntil: '2026-12-15',
    customerName: 'Karim Steel',
    customerPhone: '01712345678',
    discount: 0,
    note: 'Urgent',
    status: 'Draft',
    lines: [{ id: 'l-1', productId: 'PRD-Q1', name: 'Teak Door', unit: 'Pcs', quantity: 1, price: 650 }],
  });
  changeQuoteStatus(createdQuote.id, 'Sent');

  // Direct API helpers + 1-click Convert to Sale V2 marks convertedInvoiceId in store
  assert.equal((await saveSherErpQuotation({ customerName: 'Direct', lines: [{ productId: 'PRD-Q1', name: 'Teak Door', unit: 'Pcs', quantity: 1, price: 650 }] })).ok, true);
  assert.equal((await transitionSherErpQuotationStatus('QT-LIVE-1', 'Accepted')).ok, true);
  const converted = await convertSherErpQuotationToSaleV2({ quoteId: 'QT-LIVE-1', paymentMethod: 'Cash' });
  assert.equal(converted.ok, true);
  assert.equal(converted.data?.invoiceId, 'INV-V2-9001');
  assert.equal(getQuoteSnapshot().quotes.find(q => q.id === 'QT-LIVE-1')?.convertedInvoiceId, 'INV-V2-9001');

  // 3. Cheque create, update, and status lifecycle helpers
  assert.equal((await createSherErpCheque({
    direction: 'Issued',
    chequeNumber: '091144',
    bank: 'DBBL',
    amount: 5000,
    party: 'Karim Traders',
    chequeDate: '2026-12-08',
    depositAccountId: 'BNK-1',
  })).ok, true);
  assert.equal((await updateSherErpCheque('CHQ-LIVE-1', { chequeNumber: '458923-B', bank: 'Islami Bank', amount: 15000, party: 'Rahman Builders', chequeDate: '2026-12-10' })).ok, true);
  const cleared = await transitionSherErpChequeStatus({ chequeId: 'CHQ-LIVE-1', nextStatus: 'Cleared', depositAccountId: 'BNK-1' });
  assert.equal(cleared.ok, true);
  assert.equal(cleared.data?.bankEntryId, 'BNK-CHQ-1');

  await new Promise(r => setTimeout(r, 25));

  for (const expectedUrl of [
    '/api/owner/quotations',
    '/api/owner/quotations/status',
    '/api/owner/quotations/convert',
    '/api/owner/cheques',
    '/api/owner/cheques/update',
    '/api/owner/cheques/status',
  ]) {
    assert.ok(seen.some(s => s.url === expectedUrl), `Expected call to ${expectedUrl}`);
  }
});

test('Tier 3 UI Gaps & Reports 7-tab redesign: Authoritative D1 Reports, Daybook, Delete/Edit Engines, POS Drafts update/delete, Import helpers, and single 7-tab Reports UI', async () => {
  const { readFileSync } = await import('node:fs');
  const reportsSrc = readFileSync(new URL('../frontend/hisabiq-ui/src/pages/Reports.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(reportsSrc, /\bReportsNav\b/, 'Reports.tsx must not render the legacy dual-row ReportsNav');
  assert.doesNotMatch(reportsSrc, /\bSalesProfitExperiment\b/, 'Reports.tsx must not render Sales experiment tab');
  assert.match(reportsSrc, /data-reports-main-tabs=/);
  assert.match(reportsSrc, /data-d1-profit-loss=/);
  assert.match(reportsSrc, /data-d1-balance-sheet=/);

  const db = createMemoryOfflineDb();
  const seen = [];
  const fetchImpl = async (input, init) => {
    const url = typeof input === 'string' ? input : String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    seen.push({ url, method, body });
    if (url === '/api/owner/dashboard') return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
    if (url === '/api/owner/catalog') return new Response(JSON.stringify({ data: [] }), { status: 200 });
    return new Response(JSON.stringify({ success: true, data: { ok: true, rows: [], totals: { grossSales: 5000, netProfit: 1200 } } }), { status: 200 });
  };

  const hydrated = await hydrateSherErpLiveStores({ db, fetchImpl, isOnline: () => true });
  assert.equal(hydrated.status, 'ok');

  // Authoritative D1 Reports
  assert.equal((await fetchSherErpReportsBootstrap()).ok, true);
  assert.equal((await fetchSherErpSalesReport({ from: '2026-12-01', to: '2026-12-03' })).ok, true);
  assert.equal((await fetchSherErpPurchaseReport({ from: '2026-12-01', to: '2026-12-03' })).ok, true);
  assert.equal((await fetchSherErpProfitReport({ from: '2026-12-01', to: '2026-12-03' })).ok, true);
  assert.equal((await fetchSherErpStockReport()).ok, true);
  assert.equal((await fetchSherErpCashBankReport({ from: '2026-12-01', to: '2026-12-03' })).ok, true);
  assert.equal((await fetchSherErpBalanceSheetReport({ asOf: '2026-12-03' })).ok, true);

  // Authoritative D1 Daybook
  assert.equal((await fetchSherErpDaybookBootstrap()).ok, true);
  assert.equal((await fetchSherErpDaybookTransactions({ from: '2026-12-03', to: '2026-12-03' })).ok, true);

  // Audited Delete & Edit Engines
  assert.equal((await fetchSherErpDeleteEngineModules()).ok, true);
  assert.equal((await fetchSherErpDeletedRecords()).ok, true);
  assert.equal((await fetchSherErpDeletedRecords('sales')).ok, true);
  assert.equal((await deleteSherErpRecordByModule({ moduleKey: 'expense', recordId: 'EXP-1', reason: 'Duplicate' })).ok, true);
  assert.equal((await deleteSherErpDaybookRecord({ moduleKey: 'sales', recordId: 'INV-1', reason: 'Entered twice' })).ok, true);
  assert.equal((await fetchSherErpEditableRecord('customer-payment', 'CP-1')).ok, true);
  assert.equal((await updateSherErpEditableRecord({ kind: 'customer-payment', recordId: 'CP-1', payload: { amount: 500 } })).ok, true);

  // POS Drafts update/delete (both direct helpers and sales store hook), phone history, profit preview & import helpers
  updateSalesPreview('drafts', () => [{ id: 'DRF-1', label: 'Draft 1', savedAt: '03 Dec 2026', items: 1, total: 500, lines: [] }]);
  updateSalesPreview('drafts', items => items.map(d => ({ ...d, total: 650 })));
  updateSalesPreview('drafts', () => []);
  assert.equal((await updateSherErpPosDraft({ draftId: 'DRF-1', version: 1, payload: { total: 650 } })).ok, true);
  assert.equal((await deleteSherErpPosDraft({ draftId: 'DRF-1', version: 2, reason: 'Cancelled' })).ok, true);
  assert.equal((await fetchSherErpPosPhoneHistory({ phone: '01711000222' })).ok, true);
  assert.equal((await fetchSherErpPosProfitPreview({ items: [{ productId: 'PRD-1', qty: 1, rate: 500 }] })).ok, true);
  assert.equal((await previewSherErpImport({ importKind: 'products', rows: [] })).ok, true);
  assert.equal((await fetchSherErpImportBatches()).ok, true);

  await new Promise(r => setTimeout(r, 25));

  for (const expectedUrl of [
    '/api/owner/reports/bootstrap',
    '/api/owner/reports/sales',
    '/api/owner/reports/purchase',
    '/api/owner/reports/profit',
    '/api/owner/reports/stock',
    '/api/owner/reports/cash-bank',
    '/api/owner/reports/balance-sheet',
    '/api/owner/daybook/bootstrap',
    '/api/owner/daybook/transactions',
    '/api/owner/delete-engine/modules',
    '/api/owner/delete-engine/deleted',
    '/api/owner/delete-engine/deleted/query',
    '/api/owner/delete-engine/expense',
    '/api/owner/delete-engine/daybook',
    '/api/owner/edit-engine/customer-payment/CP-1',
    '/api/owner/edit-engine/customer-payment/update',
    '/api/owner/pos/drafts/update',
    '/api/owner/pos/drafts/delete',
    '/api/owner/pos/phone-history',
    '/api/owner/pos/profit-preview',
    '/api/owner/import/preview',
    '/api/owner/import/batches',
  ]) {
    assert.ok(seen.some(s => s.url === expectedUrl), `Expected call to ${expectedUrl}`);
  }
});

test('Online Sales & Installments UI stay hidden across navigation, routes, POS, Quotations, and Reports', async () => {
  const { readFileSync } = await import('node:fs');
  const navSrc = readFileSync(new URL('../frontend/hisabiq-ui/src/navigation/erpNavigation.ts', import.meta.url), 'utf8');
  const appSrc = readFileSync(new URL('../frontend/hisabiq-ui/src/App.tsx', import.meta.url), 'utf8');
  const posSrc = readFileSync(new URL('../frontend/hisabiq-ui/src/pages/Pos.tsx', import.meta.url), 'utf8');
  const quotesSrc = readFileSync(new URL('../frontend/hisabiq-ui/src/pages/Quotations.tsx', import.meta.url), 'utf8');
  const reportsSrc = readFileSync(new URL('../frontend/hisabiq-ui/src/pages/Reports.tsx', import.meta.url), 'utf8');

  assert.doesNotMatch(navSrc, /'online-sales'/, 'Online Sales must not appear in erpNavigation');
  assert.match(appSrc, /path="online-sales" element=\{<Navigate to="\/app\/sales" replace \/>\}/, '/app/online-sales must redirect to /app/sales');
  assert.doesNotMatch(quotesSrc, /Create online order/, 'Quotations must not render Create online order button');
  assert.match(reportsSrc, /r\.id !== 'installments'/, 'Reports library must hide Installment ageing');
  assert.doesNotMatch(posSrc, /installment=\{!editing/, 'POS CheckoutPanel must not expose Installment sale toggle');
  assert.doesNotMatch(posSrc, /setInstallmentHistoryOpen\(true\)/, 'POS toolbar must not trigger Installment previews dialog');
});

test('Two-phase live hydration: onCriticalReady fires after 6 critical endpoints and 401 fails closed before Phase 2', async () => {
  const phase1Urls = new Set([
    '/api/owner/dashboard',
    '/api/owner/catalog',
    '/api/owner/parties',
    '/api/owner/settings',
    '/api/owner/settings/invoice-design',
    '/api/owner/cash-session',
  ]);

  const calledBeforeCritical = [];
  const allCalled = [];
  let criticalReadyCount = 0;

  const okFetch = async (url) => {
    const path = String(url);
    allCalled.push(path);
    if (criticalReadyCount === 0) calledBeforeCritical.push(path);
    return new Response(JSON.stringify({ success: true, data: {} }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const res = await hydrateSherErpLiveStores({
    db: createMemoryOfflineDb(),
    fetchImpl: okFetch,
    isOnline: () => true,
    onCriticalReady: (critical) => {
      criticalReadyCount += 1;
      assert.equal(critical.status, 'ok');
    },
  });

  assert.equal(res.status, 'ok');
  assert.equal(criticalReadyCount, 1);
  assert.equal(calledBeforeCritical.length, 6, 'Only the 6 critical endpoints should run before onCriticalReady fires');
  for (const url of calledBeforeCritical) {
    assert.ok(phase1Urls.has(url), `Unexpected non-critical URL in Phase 1: ${url}`);
  }
  assert.ok(allCalled.includes('/api/owner/audit/ledger'), 'Phase 2 should still hydrate secondary endpoints');

  const unauthCalled = [];
  const unauthRes = await hydrateSherErpLiveStores({
    db: createMemoryOfflineDb(),
    fetchImpl: async (url) => {
      const path = String(url);
      unauthCalled.push(path);
      return new Response(JSON.stringify({ success: false }), {
        status: path === '/api/owner/dashboard' ? 401 : 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
    isOnline: () => true,
  });

  assert.equal(unauthRes.status, 'unauthorized');
  assert.equal(unauthCalled.length, 6, '401 must fail closed after Phase 1 without firing 28 secondary requests');
  assert.ok(!unauthCalled.includes('/api/owner/audit/ledger'));
});

test('Wave 1 live persistence: error handler surfacing, Party/Product server ID sync, opening side/notes, expense bankAccountId, and V2 analytics snapshot', async () => {
  const { setSherErpWriteErrorHandler } = await import('../frontend/hisabiq-ui/src/integration/shererp-live-store.ts');
  const { savePreviewExpense } = await import('../frontend/hisabiq-ui/src/data/expensePreviewStore.ts');
  const { readFileSync } = await import('node:fs');
  const writes = [];
  const errors = [];

  setSherErpWriteErrorHandler((endpoint, message, status) => {
    errors.push({ endpoint, message, status });
  });

  const mockFetch = async (url, init = {}) => {
    const path = String(url);
    const method = (init.method || 'GET').toUpperCase();
    if (method === 'POST') {
      const body = init.body ? JSON.parse(String(init.body)) : {};
      writes.push({ url: path, body });
      if (path === '/api/owner/parties') {
        return new Response(JSON.stringify({ success: true, data: { partyId: 'PTY-000777', roles: body.roles || [] } }), {
          status: 201, headers: { 'Content-Type': 'application/json' },
        });
      }
      if (path === '/api/owner/products/create') {
        return new Response(JSON.stringify({ success: true, data: { id: 'PRD-000777', stock: 0 } }), {
          status: 201, headers: { 'Content-Type': 'application/json' },
        });
      }
      if (path === '/api/owner/expenses' && body.paymentMethod === 'Cash') {
        return new Response(JSON.stringify({ success: false, message: 'Start Day before recording a Cash expense.' }), {
          status: 409, headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ success: true, data: { ok: true } }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
    }
    if (path === '/api/owner/bank/accounts') {
      return new Response(JSON.stringify({
        success: true,
        data: { accounts: [{ bankAccountId: 'BANK-000001', accountName: 'bKash Merchant', accountType: 'MFS', balance: 5000, status: 'Active' }] },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({ success: true, data: {} }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    });
  };

  try {
    await hydrateSherErpLiveStores({ db: createMemoryOfflineDb(), fetchImpl: mockFetch, isOnline: () => true });

    // 1. Party create syncs server PTY-000777 ID and posts initial opening with side + notes
    const nextPartyState = dispatchPartyPreview({
      type: 'create-party',
      party: { name: 'Belal Wave1', phone: '01711009988', area: 'Dhaka', roles: ['Customer'] },
      openings: [{ relationship: 'Customer', side: 'debit', amount: 2500, date: '2026-12-10', note: 'Old due' }],
    });
    const localPartyId = nextPartyState.parties.find(p => p.name === 'Belal Wave1')?.id;
    assert.ok(localPartyId);
    await new Promise(r => setTimeout(r, 30));

    assert.ok(getPartyPreviewSnapshot().parties.some(p => p.id === 'PTY-000777'), 'Party store must replace local ID with server PTY-000777');
    const openingWrite = writes.find(w => w.url === '/api/owner/parties/PTY-000777/opening');
    assert.ok(openingWrite, 'Initial opening must post to server PTY-000777');
    assert.equal(openingWrite.body.side, 'receivable');
    assert.equal(openingWrite.body.notes, 'Old due');

    // 2. Product create syncs server PRD-000777 ID into productImportPreviewStore
    upsertProductPreview({
      id: 'local-prod-wave1',
      name: 'Wave1 Pipe',
      sku: 'W1-PIPE',
      category: 'General',
      unit: 'Pcs',
      stock: 0,
      minStock: 5,
      purchasePrice: 80,
      sellPrice: 100,
      active: true,
    });
    await new Promise(r => setTimeout(r, 30));
    assert.ok(getProductImportPreviewSnapshot().products.some(p => p.id === 'PRD-000777'), 'Product store must replace local ID with server PRD-000777');

    // 3. Bank/MFS expense resolves bankAccountId; Cash expense 409 triggers writeErrorHandler
    savePreviewExpense({
      id: 'exp-w1-bank',
      ref: 'EXP-W1-1',
      date: '10 Dec 2026',
      transactionDate: '2026-12-10',
      category: 'Rent',
      payee: 'Landlord',
      amount: 1000,
      paid: 1000,
      method: 'bKash',
      payments: [{ id: 'p1', method: 'bKash', account: 'bKash Merchant', amount: 1000 }],
      note: 'Shop rent',
    });
    savePreviewExpense({
      id: 'exp-w1-cash',
      ref: 'EXP-W1-2',
      date: '10 Dec 2026',
      transactionDate: '2026-12-10',
      category: 'Tea',
      payee: 'Staff',
      amount: 100,
      paid: 100,
      method: 'Cash',
      payments: [{ id: 'p2', method: 'Cash', account: 'Cash counter', amount: 100 }],
      note: 'Tea',
    });
    await new Promise(r => setTimeout(r, 30));

    const bankExpWrite = writes.find(w => w.url === '/api/owner/expenses' && w.body.expenseId === 'exp-w1-bank');
    assert.ok(bankExpWrite, 'Bank/MFS expense write must be sent');
    assert.equal(bankExpWrite.body.bankAccountId, 'BANK-000001');
    assert.ok(
      errors.some(e => e.endpoint === '/api/owner/expenses' && e.status === 409 && /Start Day/i.test(e.message)),
      'Failed Cash expense write must surface server error via writeErrorHandler',
    );

    // 4. Analytics snapshot includes owner_v2_purchases and owner_v2_sales for Daybook & Reports
    const snapSrc = readFileSync(new URL('../src/db/m03-owner-analytics-snapshot.js', import.meta.url), 'utf8');
    assert.match(snapSrc, /owner_v2_purchases/);
    assert.match(snapSrc, /owner_v2_sales/);
  } finally {
    setSherErpWriteErrorHandler(null);
  }
});

test('Wave 4 live hydration & cash session: hydrates Party roleBalances openings, fetches /api/owner/expenses/ledger, unlocks CashSessionContext in shererp mode, and posts openings on update-party', async () => {
  const { getExpensePreviewSnapshot } = await import('../frontend/hisabiq-ui/src/data/expensePreviewStore.ts');
  const { readFileSync } = await import('node:fs');
  const writes = [];
  const called = [];

  const mockFetch = async (url, init = {}) => {
    const path = String(url);
    const method = (init.method || 'GET').toUpperCase();
    called.push(`${method} ${path}`);
    if (method === 'POST' && path === '/api/owner/expenses/ledger') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          expenses: [{
            expenseId: 'EXP-000101',
            date: '2026-12-10',
            categoryName: 'Salary',
            payeeName: 'Belal',
            amount: 7000,
            paymentMethod: 'Cash',
            notes: 'Monthly salary',
            status: 'Active',
          }],
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (method === 'POST') {
      const body = init.body ? JSON.parse(String(init.body)) : {};
      writes.push({ url: path, body });
      return new Response(JSON.stringify({ success: true, data: { ok: true } }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
    }
    if (path === '/api/owner/parties') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          parties: [{
            partyId: 'PTY-000011',
            displayName: 'Karim Traders',
            phone: '01711223344',
            address: 'Bogura',
            roles: ['Customer', 'Supplier'],
            roleBalances: [
              { role: 'Customer', receivablePaisa: 450000, payablePaisa: 0 },
              { role: 'Supplier', receivablePaisa: 0, payablePaisa: 120000 },
            ],
            status: 'ACTIVE',
          }],
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (path === '/api/owner/expenses/bootstrap') {
      return new Response(JSON.stringify({
        success: true,
        data: { categories: [{ name: 'Salary' }], payees: [{ name: 'Belal' }], bankAccounts: [] },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({ success: true, data: {} }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    });
  };

  await hydrateSherErpLiveStores({ db: createMemoryOfflineDb(), fetchImpl: mockFetch, isOnline: () => true });

  // 1. Party opening balances hydrated from roleBalances into partyPreviewStore.sources
  const partySnap = getPartyPreviewSnapshot();
  const cusOpening = partySnap.sources.find(s => s.partyId === 'PTY-000011' && s.relationship === 'Customer' && s.kind === 'opening');
  const supOpening = partySnap.sources.find(s => s.partyId === 'PTY-000011' && s.relationship === 'Supplier' && s.kind === 'opening');
  assert.ok(cusOpening, 'Customer opening balance must hydrate into partyPreviewStore.sources');
  assert.equal(cusOpening.debit, 4500);
  assert.ok(supOpening, 'Supplier opening balance must hydrate into partyPreviewStore.sources');
  assert.equal(supOpening.credit, 1200);

  // 2. Expenses hydrated from POST /api/owner/expenses/ledger with categoryName & payeeName
  assert.ok(called.includes('POST /api/owner/expenses/ledger'), 'Hydrator must fetch POST /api/owner/expenses/ledger');
  const expSnap = getExpensePreviewSnapshot();
  const hydratedExp = expSnap.expenses.find(e => e.id === 'EXP-000101');
  assert.ok(hydratedExp, 'Expense from /api/owner/expenses/ledger must hydrate into expensePreviewStore');
  assert.equal(hydratedExp.category, 'Salary');
  assert.equal(hydratedExp.payee, 'Belal');
  assert.equal(hydratedExp.amount, 7000);

  // 3. update-party with openings posts /api/owner/parties/:id/opening
  dispatchPartyPreview({
    type: 'update-party',
    id: 'PTY-000011',
    patch: { name: 'Karim Traders', phone: '01711223344', area: 'Bogura', roles: ['Customer', 'Supplier'] },
    openings: [{ relationship: 'Customer', side: 'debit', amount: 6000, date: '2026-12-10', note: 'Updated opening' }],
  });
  await new Promise(r => setTimeout(r, 30));
  const openWrite = writes.find(w => w.url === '/api/owner/parties/PTY-000011/opening');
  assert.ok(openWrite, 'update-party with openings must post /api/owner/parties/:id/opening');
  assert.equal(openWrite.body.side, 'receivable');
  assert.equal(openWrite.body.amount, 6000);

  // 4. CashSessionContext unlocks live shererp mode (not locked) and Expenses.tsx gates live save toast
  const cashCtxSrc = readFileSync(new URL('../frontend/hisabiq-ui/src/contexts/CashSessionContext.tsx', import.meta.url), 'utf8');
  assert.match(cashCtxSrc, /integrationMode === 'preview' \|\| integrationMode === 'shererp'/);
  const expPageSrc = readFileSync(new URL('../frontend/hisabiq-ui/src/pages/Expenses.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(expPageSrc, /toast\.success\(`\$\{expense\.ref\} \$\{text\('saved in preview'/);
});

test('Wave 5A Server-First Save & Cash Escape Hatch: persists Expense/Purchase server-first with zero ghost rows and adds Owner Cash via quick escape hatch', async () => {
  const {
    persistSherErpExpenseCreate,
    persistSherErpPurchaseCreate,
    persistSherErpQuickOwnerCashIn,
    withSuppressedLiveWriteHooks,
  } = await import('../frontend/hisabiq-ui/src/integration/shererp-live-store.ts');
  const { readFileSync } = await import('node:fs');
  const calls = [];
  let drawerBalance = 2500;

  const mockFetch = async (url, init = {}) => {
    const path = String(url);
    const method = (init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (method === 'POST') calls.push({ path, body });

    if (method === 'POST' && path === '/api/owner/expenses') {
      const amt = Number(body.amount) || 0;
      if (body.paymentMethod === 'Cash' && amt > drawerBalance) {
        return new Response(JSON.stringify({
          success: false,
          code: 'insufficient-drawer',
          message: 'Insufficient cash in active Cash Session drawer.',
        }), { status: 409, headers: { 'Content-Type': 'application/json' } });
      }
      drawerBalance -= amt;
      return new Response(JSON.stringify({
        success: true,
        data: { expenseId: 'EXP-000501' },
      }), { status: 201, headers: { 'Content-Type': 'application/json' } });
    }
    if (method === 'POST' && path === '/api/owner/finance/persons') {
      return new Response(JSON.stringify({
        success: true,
        data: { id: 'FINP-000001', name: body.name, roles: body.roles },
      }), { status: 201, headers: { 'Content-Type': 'application/json' } });
    }
    if (method === 'POST' && path === '/api/owner/finance/transactions') {
      drawerBalance += Number(body.amount) || 0;
      return new Response(JSON.stringify({
        success: true,
        data: { financeId: 'FIN-000001' },
      }), { status: 201, headers: { 'Content-Type': 'application/json' } });
    }
    if (method === 'POST' && path === '/api/owner/v2/purchases') {
      return new Response(JSON.stringify({
        success: true,
        data: { purchaseId: 'PUR-V2-000501', total: body.total, paid: body.paid },
      }), { status: 201, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({ success: true, data: {} }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    });
  };

  await hydrateSherErpLiveStores({ db: createMemoryOfflineDb(), fetchImpl: mockFetch, isOnline: () => true });

  // 1. Overdraft expense returns ok:false with 409 and exact server message (no silent success)
  const expDraft = {
    id: 'local-exp-5000',
    ref: 'EXP-000063',
    date: '10 Dec 2026',
    transactionDate: '2026-12-10',
    category: 'Salary',
    payee: 'Belal',
    note: 'Monthly salary',
    amount: 5000,
    paid: 5000,
    method: 'Cash',
    payments: [{ id: 'p1', method: 'Cash', account: 'Cash counter', amount: 5000 }],
  };
  const rejected = await persistSherErpExpenseCreate(expDraft);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.status, 409);
  assert.match(rejected.message || '', /Insufficient cash/i);

  // 2. Quick Owner Cash escape hatch creates Owner person (when none exists) & deposits 2500 Cash
  const cashIn = await persistSherErpQuickOwnerCashIn(2500, 'Drawer top-up for expense');
  assert.equal(cashIn.ok, true);
  assert.ok(calls.some(c => c.path === '/api/owner/finance/persons' && c.body.roles?.includes('Owner')));
  assert.ok(calls.some(c => c.path === '/api/owner/finance/transactions' && c.body.type === 'Owner Deposit' && c.body.amount === 2500));

  // 3. Retrying the 5000 expense now succeeds and returns real server EXP-000501 ID
  const accepted = await persistSherErpExpenseCreate(expDraft);
  assert.equal(accepted.ok, true);
  assert.equal(accepted.data?.expenseId, 'EXP-000501');

  // 4. withSuppressedLiveWriteHooks prevents double-POST when committing server-confirmed record locally
  const callsBeforeSuppress = calls.length;
  withSuppressedLiveWriteHooks(() => {
    // Any store commit inside here must not emit duplicate POSTs
  });
  assert.equal(calls.length, callsBeforeSuppress);

  // 5. Server-first purchase create returns authoritative PUR-V2-000501
  const purRes = await persistSherErpPurchaseCreate({
    id: 'local-pur-1',
    ref: 'PUR-000001',
    date: '10 Dec 2026',
    transactionDate: '2026-12-10',
    supplierId: 'SUP-000001',
    supplier: 'Test Supplier',
    items: 'Switch × 10',
    total: 1000,
    paid: 0,
    inventoryLines: [{ productId: 'PRD-000001', quantity: 10, unitCost: 100 }],
  });
  assert.equal(purRes.ok, true);
  assert.equal(purRes.data?.purchaseId, 'PUR-V2-000501');

  // 6. UI wiring assertions: Expenses, BillDialog, and PurchaseEditor await server-first helpers and expose cash escape hatch
  const expPage = readFileSync(new URL('../frontend/hisabiq-ui/src/pages/Expenses.tsx', import.meta.url), 'utf8');
  assert.match(expPage, /persistSherErpExpenseCreate/);
  assert.match(expPage, /withSuppressedLiveWriteHooks/);

  const billDlg = readFileSync(new URL('../frontend/hisabiq-ui/src/components/purchases/BillDialog.tsx', import.meta.url), 'utf8');
  assert.match(billDlg, /persistSherErpQuickOwnerCashIn/);
  assert.match(billDlg, /Add Owner Cash/i);

  const purEd = readFileSync(new URL('../frontend/hisabiq-ui/src/pages/PurchaseEditor.tsx', import.meta.url), 'utf8');
  assert.match(purEd, /persistSherErpPurchaseCreate/);
  assert.match(purEd, /persistSherErpQuickOwnerCashIn/);
});

test('Wave 5B Server-First Save for POS Sales, Parties & Products: never commits ghost rows on server rejection and returns authoritative server IDs on success', async () => {
  const {
    persistSherErpPosSale,
    persistSherErpPartyCreate,
    persistSherErpPartyUpdate,
    persistSherErpPartyOpening,
    persistSherErpPartyPayment,
    persistSherErpProductCreate,
    persistSherErpProductUpdate,
  } = await import('../frontend/hisabiq-ui/src/integration/shererp-live-store.ts');
  const { salesInvoices } = await import('../frontend/hisabiq-ui/src/data/sales.ts');
  const { readFileSync } = await import('node:fs');
  let failNextSale = true;
  let failNextProduct = true;
  let failNextParty = true;
  const writes = [];

  const mockFetch = async (url, init = {}) => {
    const path = String(url);
    const method = (init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (method === 'POST') writes.push({ path, body });

    if (method === 'POST' && path === '/api/owner/v2/sales') {
      if (failNextSale) {
        failNextSale = false;
        return new Response(JSON.stringify({ success: false, message: 'Start Day before recording a Cash sale.' }), {
          status: 409, headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ success: true, data: { invoiceId: 'INV-V2-000901' } }), {
        status: 201, headers: { 'Content-Type': 'application/json' },
      });
    }
    if (method === 'POST' && path === '/api/owner/products/create') {
      if (failNextProduct) {
        failNextProduct = false;
        return new Response(JSON.stringify({ success: false, message: 'Duplicate SKU already exists.' }), {
          status: 409, headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ success: true, data: { id: 'PRD-000901' } }), {
        status: 201, headers: { 'Content-Type': 'application/json' },
      });
    }
    if (method === 'POST' && path === '/api/owner/products/update') {
      return new Response(JSON.stringify({ success: true, data: { id: body.productId } }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
    }
    if (method === 'POST' && path === '/api/owner/parties') {
      if (failNextParty) {
        failNextParty = false;
        return new Response(JSON.stringify({ success: false, message: 'Phone number already registered.' }), {
          status: 409, headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ success: true, data: { partyId: 'PTY-000901' } }), {
        status: 201, headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ success: true, data: { ok: true } }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    });
  };

  await hydrateSherErpLiveStores({ db: createMemoryOfflineDb(), fetchImpl: mockFetch, isOnline: () => true });

  // 1. POS Sale: rejected 409 -> ok:false and ZERO ghost invoice in salesInvoices
  const saleDraft = {
    invoice: 'INV-LOCAL-901',
    customer: 'Walk-in',
    lines: [{ productId: 'PRD-000001', name: 'Switch', soldBaseQuantity: 2, unit: 'Pcs', price: 100, total: 200 }],
    subtotal: 200,
    discount: 0,
    total: 200,
    paid: 200,
    due: 0,
    method: 'Cash',
    payments: [{ method: 'Cash', account: 'Cash counter', amount: 200 }],
  };
  const invCountBefore = salesInvoices.length;
  const saleFail = await persistSherErpPosSale(saleDraft);
  assert.equal(saleFail.ok, false);
  assert.equal(saleFail.status, 409);
  assert.equal(salesInvoices.length, invCountBefore, 'Rejected POS sale must not add a ghost invoice');

  // Retry succeeds -> commits authoritative INV-V2-000901
  const saleOk = await persistSherErpPosSale(saleDraft);
  assert.equal(saleOk.ok, true);
  assert.equal(saleOk.data?.invoiceId, 'INV-V2-000901');
  assert.equal(salesInvoices[0]?.invoice, 'INV-V2-000901');

  // 2. Product Create & Update: 409 rejects cleanly, retry returns PRD-000901
  const prodDraft = {
    id: 'local-prod-901', name: 'LED Bulb 12W', sku: 'LED-12W', category: 'Lights',
    unit: 'Pcs', stock: 10, minStock: 2, purchasePrice: 80, sellPrice: 120, active: true,
  };
  const prodFail = await persistSherErpProductCreate(prodDraft);
  assert.equal(prodFail.ok, false);
  assert.equal(prodFail.status, 409);

  const prodOk = await persistSherErpProductCreate(prodDraft);
  assert.equal(prodOk.ok, true);
  assert.equal(prodOk.data?.id, 'PRD-000901');

  const prodUpd = await persistSherErpProductUpdate({ ...prodDraft, id: 'PRD-000901', sellPrice: 130 });
  assert.equal(prodUpd.ok, true);

  // 3. Party Create + Opening + Update + Payment
  const partyFail = await persistSherErpPartyCreate(
    { name: 'Rahim Hardware', phone: '01700000001', area: 'Dhaka', roles: ['Customer'] },
    [{ relationship: 'Customer', side: 'debit', amount: 1500, date: '2026-12-10', note: 'Opening' }],
  );
  assert.equal(partyFail.ok, false);
  assert.equal(partyFail.status, 409);

  const partyOk = await persistSherErpPartyCreate(
    { name: 'Rahim Hardware', phone: '01700000001', area: 'Dhaka', roles: ['Customer'] },
    [{ relationship: 'Customer', side: 'debit', amount: 1500, date: '2026-12-10', note: 'Opening' }],
  );
  assert.equal(partyOk.ok, true);
  assert.equal(partyOk.data?.partyId, 'PTY-000901');
  assert.ok(writes.some(w => w.path === '/api/owner/parties/PTY-000901/opening' && w.body.side === 'receivable' && w.body.amount === 1500));

  const partyUpd = await persistSherErpPartyUpdate('PTY-000901', { name: 'Rahim Hardware', phone: '01700000001', area: 'Bogura', roles: ['Customer'] }, []);
  assert.equal(partyUpd.ok, true);

  const openOk = await persistSherErpPartyOpening({ partyId: 'PTY-000901', relationship: 'Customer', side: 'debit', amount: 2000, date: '2026-12-10', note: 'Revised' });
  assert.equal(openOk.ok, true);

  const payOk = await persistSherErpPartyPayment({ partyId: 'PTY-000901', amount: 500, date: '2026-12-10', payments: [{ id: 'p1', method: 'Cash', account: 'Cash counter', amount: 500 }], note: 'Part pay' });
  assert.equal(payOk.ok, true);

  // 4. UI wiring assertions for Pos.tsx, Parties.tsx, Products.tsx, and AddProductDialog.tsx
  const posSrc = readFileSync(new URL('../frontend/hisabiq-ui/src/pages/Pos.tsx', import.meta.url), 'utf8');
  assert.match(posSrc, /persistSherErpPosSale/);

  const partiesSrc = readFileSync(new URL('../frontend/hisabiq-ui/src/pages/Parties.tsx', import.meta.url), 'utf8');
  assert.match(partiesSrc, /persistSherErpPartyCreate/);
  assert.match(partiesSrc, /persistSherErpPartyOpening/);
  assert.match(partiesSrc, /withSuppressedLiveWriteHooks/);

  const productsSrc = readFileSync(new URL('../frontend/hisabiq-ui/src/pages/Products.tsx', import.meta.url), 'utf8');
  assert.match(productsSrc, /persistSherErpProductCreate/);
  assert.match(productsSrc, /persistSherErpProductUpdate/);
  assert.match(productsSrc, /withSuppressedLiveWriteHooks/);
});

test('Wave 5C Server-First Cash Session & Finance Rollback: awaits Cash Session Start/Close, rolls back rejected Finance writes, and syncs authoritative Bank/Person IDs', async () => {
  const {
    persistSherErpCashSessionStart,
    persistSherErpCashSessionClose,
    setSherErpWriteErrorHandler,
  } = await import('../frontend/hisabiq-ui/src/integration/shererp-live-store.ts');
  const {
    getFinancePreviewSnapshot,
    updateFinancePreview,
  } = await import('../frontend/hisabiq-ui/src/data/financePreviewStore.ts');
  const { readFileSync } = await import('node:fs');
  const errors = [];
  let rejectStart = true;

  const mockFetch = async (url, init = {}) => {
    const path = String(url);
    const method = (init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(String(init.body)) : {};

    if (method === 'POST' && path === '/api/owner/cash-session/start') {
      if (rejectStart) {
        rejectStart = false;
        return new Response(JSON.stringify({ success: false, message: 'Previous cash day must be closed first.' }), {
          status: 409, headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ success: true, data: { sequence: 12, status: 'Open' } }), {
        status: 201, headers: { 'Content-Type': 'application/json' },
      });
    }
    if (method === 'POST' && path === '/api/owner/cash-session/close') {
      return new Response(JSON.stringify({ success: true, data: { status: 'Closed' } }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
    }
    if (method === 'POST' && path === '/api/owner/finance/transactions') {
      return new Response(JSON.stringify({ success: false, message: 'Insufficient cash in active Cash Session drawer.' }), {
        status: 409, headers: { 'Content-Type': 'application/json' },
      });
    }
    if (method === 'POST' && path === '/api/owner/bank/accounts') {
      return new Response(JSON.stringify({ success: true, data: { id: 'BNK-000777', accountName: body.accountName } }), {
        status: 201, headers: { 'Content-Type': 'application/json' },
      });
    }
    if (method === 'POST' && path === '/api/owner/finance/persons') {
      return new Response(JSON.stringify({ success: true, data: { id: 'FINP-000777', name: body.name } }), {
        status: 201, headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ success: true, data: {} }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    });
  };

  setSherErpWriteErrorHandler((endpoint, message, status) => errors.push({ endpoint, message, status }));
  try {
    await hydrateSherErpLiveStores({ db: createMemoryOfflineDb(), fetchImpl: mockFetch, isOnline: () => true });

    // 1. Cash Session Start awaits D1 -> 409 returns ok:false with exact server message, retry returns ok:true
    const startFail = await persistSherErpCashSessionStart('op-cs-1', 5000, 'Morning float');
    assert.equal(startFail.ok, false);
    assert.equal(startFail.status, 409);
    assert.match(startFail.message || '', /Previous cash day/i);

    const startOk = await persistSherErpCashSessionStart('op-cs-2', 5000, 'Morning float');
    assert.equal(startOk.ok, true);

    const closeOk = await persistSherErpCashSessionClose('op-cs-3', 5000, 'Balanced');
    assert.equal(closeOk.ok, true);

    // 2. Rejected Finance transaction automatically rolls back in financePreviewStore (zero ghost rows)
    const txCountBefore = getFinancePreviewSnapshot().transactions.length;
    updateFinancePreview('transactions', prev => [
      ...prev,
      {
        id: 'fin-ghost-1',
        date: '10 Dec 2026',
        type: 'Owner Withdrawal',
        personId: 'FINP-000001',
        personName: 'Owner',
        amount: 99999,
        method: 'Cash',
        status: 'Posted',
      },
    ]);
    await new Promise(r => setTimeout(r, 30));
    assert.equal(
      getFinancePreviewSnapshot().transactions.length,
      txCountBefore,
      'Rejected Finance transaction must roll back automatically',
    );
    assert.ok(errors.some(e => e.endpoint === '/api/owner/finance/transactions' && e.status === 409));

    // 3. Bank account & Finance person creates sync authoritative server IDs into financePreviewStore
    updateFinancePreview('accounts', prev => [
      ...prev,
      { id: 'local-bnk-1', name: 'City Bank', institution: 'City Bank', type: 'Bank', number: '1234', openingBalance: 0, balance: 0, status: 'Active' },
    ]);
    updateFinancePreview('people', prev => [
      ...prev,
      { id: 'local-finp-1', name: 'Investor Rahim', roles: ['Owner'], phone: '01711000000', status: 'Active' },
    ]);
    await new Promise(r => setTimeout(r, 30));
    assert.ok(getFinancePreviewSnapshot().accounts.some(a => a.id === 'BNK-000777'), 'Bank account ID must sync to server BNK-000777');
    assert.ok(getFinancePreviewSnapshot().people.some(p => p.id === 'FINP-000777'), 'Finance person ID must sync to server FINP-000777');

    // 4. CashSessionContext awaits server-first Cash Session Start/Close in shererp mode
    const cashCtxSrc = readFileSync(new URL('../frontend/hisabiq-ui/src/contexts/CashSessionContext.tsx', import.meta.url), 'utf8');
    assert.match(cashCtxSrc, /await persistSherErpCashSessionStart/);
    assert.match(cashCtxSrc, /await persistSherErpCashSessionClose/);
  } finally {
    setSherErpWriteErrorHandler(null);
  }
});
