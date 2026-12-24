# M15-W2 Tenant Control Center UI — Playwright Visual & Strict-CSP QA Report

- **Workstream:** M15-W2 (Issue #1196 — CRM / Leads Pipeline, Notification Bell, Shop Contact Card, Two-Stage Shop Delete/Restore/Purge Danger Zone & Bilingual Outreach Templates)
- **Branch:** `feat/m15-w2-control-center-crm-and-delete-ui`
- **Base `main` SHA:** `fd00f2ecb0f329e907309b90d3e7d9dd84c0a4e9`
- **Verified Admin SPA Build:** `npm run build:admin-frontend` → `dist-admin/` (`v40280f95a8dd`, zero inline scripts/styles)
- **Browser Spec:** `qa/m15-control-center-crm-delete.spec.mjs` (plus regression pass on `qa/m14-w3-admin-control-browser.spec.mjs`, `qa/m14-w6-secondary-ops-browser.spec.mjs`, `qa/m14-w7-team-roles-browser.spec.mjs`)
- **Strict CSP Enforced:** `CONTROL_PAGE_CSP` (`script-src 'self'; style-src 'self'`, zero `'unsafe-inline'`)
- **Transport Invariant:** Zero URL query strings (`POST` JSON + unfiltered `GET /api/platform/saas/crm/templates`), `credentials: 'same-origin'`, `cache: 'no-store'`
- **`/ui-refine-skill` Gate Status:** **Unverified** — `/ui-refine-skill` is unavailable in this agent environment. Completed the full documented Playwright Chromium baseline → visual inspection → fix → rebuild → re-capture verification loop across all 5 breakpoints (`1440px`, `1024px`, `768px`, `390px`, `320px`) in Light and Dark themes.

---

## Visual & Regression Inspection Findings → Fixes Applied

1. **Topbar Notification Bell Cold-Boot Request (Pass 1 → Pass 2):**
   - *Finding:* Mounting `NotificationBell` inside `AdminShell` initially fired `POST /api/platform/saas/notifications/list` on page load even before opening the bell popover, causing legacy `M14-W3` mock server QA (`qa/m14-w3-admin-control-browser.spec.mjs`) to report an unexpected `404`.
   - *Fix:* Hydrate the initial badge count from `POST /api/platform/saas/inbox` (`counts.unreadNotifications`) and lazy-fetch `/api/platform/saas/notifications/list` when the operator opens the bell popover. All 4 Playwright suites (`M15-W2`, `M14-W3`, `M14-W6`, `M14-W7`) now pass with 0 console/network errors.
2. **320px Mobile Topbar Brand Wrapping (Pass 1 → Pass 2):**
   - *Finding:* In `11-crm-320-dark.png` (Pass 1), adding `NotificationBell` next to the theme toggle caused the `"HisabIQ Control Center"` heading to wrap onto 2 lines inside the 56px topbar at `320px` width.
   - *Fix:* Updated `AdminShell.tsx` topbar title container to `flex min-w-0 flex-1 items-center gap-2` with `block truncate` on the brand span and `shrink-0` on the status badge. Re-captured `11-crm-320-dark.png` confirms single-line truncation with balanced touch targets and 0px horizontal overflow.
3. **Shops Active vs. Deleted & Purged Segmented Control Contrast (Pass 1 → Pass 2):**
   - *Finding:* In `04-shops-deleted-filter-1440-light.png` (Pass 1), the selected pill in the `Active | Deleted & Purged` toggle relied on a light shadow (`shadow-xs`) that was subtle against the card header border.
   - *Fix:* Replaced with explicit `ring-1 ring-ink-200/80` (Active) and `ring-1 ring-danger/30` (Deleted & Purged) plus `shrink-0` so the active state reads crisply in both Light and Dark modes.
4. **Strict CSP Zero Inline Style Audit:**
   - Verified zero non-empty inline `style=""` attributes across all M15 viewports and interactive states under live `CONTROL_PAGE_CSP` (`script-src 'self'; style-src 'self'`).

---

## Verified Playwright Screenshot Matrix (`dist-admin v40280f95a8dd`)

| Screenshot | Screen / Flow Verified | Viewport | Theme | Result |
|---|---|---|---|---|
| `01-inbox-notification-bell-1440-light.png` | `/saas/home` + Topbar Notification Bell popover (`NEW_DEMO_LEAD`, `FOLLOWUP_DUE`, `Mark all read`) + Recent Demo & Due Follow-Up cards | 1440×900 | Light | PASS · 0 errors · 0px overflow |
| `02-crm-pipeline-1440-light.png` | `/saas/crm` KPI strip, stage tabs, source/follow-up filters, Sync Demo/Trial & `+ Add Manual Lead` | 1440×900 | Light | PASS · 0 errors · 0px overflow |
| `03-crm-drawer-outreach-1440-light.png` | Lead Slide-Over Drawer: editable profile/stage/follow-up, বাংলা/English template picker, 1-click `tel:` / `wa.me/88...` / `sms:`, inline Log Activity & immutable timeline | 1440×900 | Light | PASS · 0 errors · 0px overflow |
| `04-shops-deleted-filter-1440-light.png` | `/saas/tenants` `Active` vs `Deleted & Purged` toggle + `SOFT_DELETED` / `Pilot` badges | 1440×900 | Light | PASS · 0 errors · 0px overflow |
| `05-shop-detail-contact-danger-1440-light.png` | `/saas/tenants/:id` `ShopContactCrmCard` + `SUPER_ADMIN`-only `ShopDeleteDangerCard` | 1440×900 | Light | PASS · 0 errors · 0px overflow |
| `06-shop-soft-delete-modal-1440-light.png` | Stage-1 Soft Delete modal with red active-paid/pending-payment warning + mandatory acknowledgement checkbox | 1440×900 | Light | PASS · 0 errors · 0px overflow |
| `07-crm-1440-dark.png` | `/saas/crm` desktop wide dark theme | 1440×900 | Dark | PASS · 0 errors · 0px overflow |
| `08-crm-1024-light.png` | `/saas/crm` desktop split light theme | 1024×800 | Light | PASS · 0 errors · 0px overflow |
| `09-crm-768-dark.png` | `/saas/crm` tablet card list dark theme | 768×900 | Dark | PASS · 0 errors · 0px overflow |
| `10-crm-390-light.png` | `/saas/crm` mobile phone light theme | 390×844 | Light | PASS · 0 errors · 0px overflow |
| `11-crm-320-dark.png` | `/saas/crm` compact 320px dark theme (single-line topbar verified) | 320×700 | Dark | PASS · 0 errors · 0px overflow |

Also verified in the same Playwright run:
- **Pilot Shop Purge Lock:** `PLATFORM_PILOT_DB` shop displays `Pilot Shop Protected` badge and disables Stage-2 Purge button.
- **Stage-2 Permanent Purge Modal:** Enforces exact typed business name, live 6-digit TOTP, and audit reason before submitting `POST /api/platform/saas/shops/purge`.
- **Platform Settings Templates Editor:** Loads and saves Bangla/English outreach templates via `GET /api/platform/saas/crm/templates` & `POST /api/platform/saas/crm/templates/update`.
- **RBAC UI Gating (`READ_ONLY_AUDITOR`):** Sees Notification Bell + read-only CRM leads list, with `Add Manual Lead`, `Sync Demo/Trial`, and `ShopDeleteDangerCard` hidden.
