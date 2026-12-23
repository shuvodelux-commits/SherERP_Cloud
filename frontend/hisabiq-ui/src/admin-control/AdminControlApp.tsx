import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AdminToastHost } from './AdminToast';
import { AdminShell } from './AdminShell';
import { InboxPage } from './pages/InboxPage';
import { ShopsPage } from './pages/ShopsPage';
import { ShopDetailPage } from './pages/ShopDetailPage';
import {
  CatalogPage,
  InvoicesPage,
  PaymentsPage,
  RefundsPage,
  SmsLedgerPage,
  SubscriptionsPage,
} from './pages/CommercePages';
import {
  AuditLogPage,
  ComingSoonPage,
  PlatformReportsPage,
  PlatformSettingsPage,
  SupportAccessQueuePage,
} from './pages/AdminOpsPages';
import {
  AnnouncementsPage,
  DataRequestsPage,
  KnowledgeBasePage,
  ServicesPage,
  TicketsPage,
} from './pages/SecondaryOpsPages';

export function AdminControlApp() {
  return (
    <HashRouter>
      <AdminToastHost />
      <Routes>
        <Route path="/" element={<Navigate to="/saas/home" replace />} />
        <Route path="/saas" element={<AdminShell />}>
          <Route index element={<Navigate to="home" replace />} />
          <Route path="home" element={<InboxPage />} />
          <Route path="tenants" element={<ShopsPage />} />
          <Route path="tenants/:tenantId" element={<ShopDetailPage />} />
          <Route path="subscriptions" element={<SubscriptionsPage />} />
          <Route path="invoices" element={<InvoicesPage />} />
          <Route path="payments" element={<PaymentsPage />} />
          <Route path="refunds" element={<RefundsPage />} />
          <Route path="plans" element={<CatalogPage defaultSection="plans" />} />
          <Route path="addons" element={<CatalogPage defaultSection="addons" />} />
          <Route path="offers" element={<CatalogPage defaultSection="offers" />} />
          <Route path="support" element={<SupportAccessQueuePage />} />
          <Route path="sms" element={<SmsLedgerPage />} />
          <Route path="reports" element={<PlatformReportsPage />} />
          <Route path="audit" element={<AuditLogPage />} />
          <Route path="settings" element={<PlatformSettingsPage />} />

          {/* M14-W6 Live Secondary Ops Modules (backed by Control D1 migration 0020) */}
          <Route path="tickets" element={<TicketsPage />} />
          <Route path="services" element={<ServicesPage />} />
          <Route path="data-requests" element={<DataRequestsPage />} />
          <Route path="knowledge" element={<KnowledgeBasePage />} />
          <Route path="announcements" element={<AnnouncementsPage />} />
          <Route
            path="team"
            element={
              <ComingSoonPage
                title="Team & roles"
                bn="টিম ও রোল"
                wave="M14-W7"
                issue="#1182"
                summary="Multi-staff Super Admin & operator RBAC with individual Google + TOTP sessions (migration 0021)."
              />
            }
          />
        </Route>
        <Route path="*" element={<Navigate to="/saas/home" replace />} />
      </Routes>
    </HashRouter>
  );
}
