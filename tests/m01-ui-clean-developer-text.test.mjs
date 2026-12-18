import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readUi = (relPath) =>
  readFileSync(new URL(`../frontend/hisabiq-ui/src/${relPath}`, import.meta.url), 'utf8');

test('Live HisabIQ pages and dialogs never expose internal Cloudflare, Worker, D1, IndexedDB, SherERP, or V2 developer copy', () => {
  const checks = [
    ['pages/Daybook.tsx', [/UI preview; review changes at the source/i]],
    ['pages/GlobalSearch.tsx', [/Backend search is not connected/i]],
    ['pages/Quotations.tsx', [/Convert to Sale \(V2\)/, /UI preview only/i]],
    ['pages/Sales.tsx', [/for this V2 invoice/i, /Return saved in this preview session/i]],
    ['pages/Vendors.tsx', [/Try Vendor V2/, /UI preview only/i]],
    ['pages/VendorV2.tsx', [/title="Vendor V2"/, />Vendor V2</, />Vendor V1</, /UI preview only/i]],
    ['pages/Pos.tsx', [/POS preview only/i, /no backend posting/i, /Saved only in this browser preview/i]],
    ['navigation/erpNavigation.ts', [/label:'Vendor V1'/, /label:'Vendor V2'/]],
    ['components/layout/GlobalSearchBox.tsx', [/Phase 6/i, /Preview data is hidden/i]],
    ['components/layout/DemoTrialModal.tsx', [/Cloudflare cloud backup/i]],
    ['components/notifications/SmsAlertsHub.tsx', [/Cloudflare Worker/i, /stored in D1/i]],
    ['notifications/smsReminderEngine.ts', [/Cloudflare Workers/i, /Worker secret/i]],
    ['components/purchases/BillDialog.tsx', [/require backend integration/i]],
    ['components/purchases/BillDetailDialog.tsx', [/Receipt upload requires backend integration/i, /browser session preview/i, /Preview history/]],
    ['components/purchases/PurchaseDraftsMenu.tsx', [/Saved in this preview session/i]],
    ['components/accounts/BankEntryTab.tsx', [/BanijjIQ/i, /UI Preview · Read only/i]],
    ['components/parties/PartyOpeningDialog.tsx', [/UI preview/i]],
    ['components/parties/PartyImportDialog.tsx', [/in-memory preview/i]],
    ['components/parties/PartyPaymentDialog.tsx', [/in this browser preview/i]],
    ['components/parties/PartyEditorDialog.tsx', [/no backend record is written/i]],
    ['components/parties/PartyDetail.tsx', [/in browser preview/i, /preview note only/i, /from the active preview/i]],
    ['components/parties/PartyDetailResponsive.tsx', [/preview note only/i, /from the active preview/i]],
    ['integration/ConnectedPosWorkspace.tsx', [/Live Cloudflare Worker/i]],
    ['integration/ConnectedSalesWorkspace.tsx', [/Live Cloudflare Worker/i]],
    ['integration/ConnectedProductsWorkspace.tsx', [/Live Cloudflare database/i]],
    ['integration/ConnectedAppShell.tsx', [/live Cloudflare database/i, /Preview fixture data/i]],
    ['integration/ConnectedSettingsWorkspace.tsx', [/upcoming phases/i]],
    ['integration/shererp-session-bridge.ts', [/'SherERP Shop'/]],
    ['settings/TenantSettingsPage.tsx', [/SherERP cloud database/i]],
    ['settings/magic/security/OfflinePage.tsx', [/local IndexedDB/i, /SherERP D1/i, /SherERP Cloud/i, /IndexedDB outbox active/i]],
    ['settings/magic/security/ActivityPage.tsx', [/'SherERP Cloud'/, /Phase 2 approval/i]],
    ['settings/magic/invoice/InvoiceStudio.tsx', [/persist invoice designs to D1/i]],
    ['settings/magic/GeneralSettingsSection.tsx', [/Magic UI is approved/i]],
    ['settings/magic/interface/useInterfaceDraft.ts', [/Phase 2/i]],
    ['settings/DraftRecovery.tsx', [/preview recovery; resets on reload/i]],
    ['settings/rbac.ts', [/deleted preview records/i]],
    ['magic-saas/pages/saas/home/LiveApprovalQueueCard.tsx', [/isolated D1 database/i]],
  ];

  for (const [relPath, patterns] of checks) {
    const src = readUi(relPath);
    for (const pattern of patterns) {
      assert.doesNotMatch(
        src,
        pattern,
        `${relPath} must not contain developer/internal UI copy matching ${pattern}`,
      );
    }
  }
});
