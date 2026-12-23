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

          {/* Secondary Ops & Multi-Staff Team routes: clean Coming in W6 / W7 state (zero fake seed data) */}
          <Route
            path="tickets"
            element={
              <ComingSoonPage
                title="Support tickets"
                bn="টিকিট"
                wave="M14-W6"
                issue="#1181"
                summary="Multi-threaded tenant support ticket queue backed by Control D1 migration 0020."
              />
            }
          />
          <Route
            path="services"
            element={
              <ComingSoonPage
                title="Services"
                bn="সার্ভিস"
                wave="M14-W6"
                issue="#1181"
                summary="Guided onboarding and concierge service requests backed by migration 0020."
              />
            }
          />
          <Route
            path="data-requests"
            element={
              <ComingSoonPage
                title="Data requests"
                bn="ডেটা অনুরোধ"
                wave="M14-W6"
                issue="#1181"
                summary="Tenant export and retention data request queue backed by migration 0020."
              />
            }
          />
          <Route
            path="knowledge"
            element={
              <ComingSoonPage
                title="Knowledge base"
                bn="নলেজ বেস"
                wave="M14-W6"
                issue="#1181"
                summary="Bilingual operator and owner help articles backed by migration 0020."
              />
            }
          />
          <Route
            path="announcements"
            element={
              <ComingSoonPage
                title="Announcements"
                bn="ঘোষণা"
                wave="M14-W6"
                issue="#1181"
                summary="Scheduled platform maintenance and feature announcements backed by migration 0020."
              />
            }
          />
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
