# M17-W2 UI Refinement & Playwright Visual QA Report (`#1211`)

- **Workstream:** M17-W2 — Manual & Editable Roles UI, Unified Paid / Trial / Demo Account Controls UI, and HisabIQ POS-Style CSP-Safe Animations
- **Branch:** `feat/m17-w2-admin-roles-accounts-and-motion-ui`
- **Base SHA:** `38cb455098ee33d49ececb89726d2d453f0b7166`
- **Scope Boundary:** Zero file overlap (`∅`) with M17-W1 (`#1210` / PR `#1213`). Only touches `frontend/hisabiq-ui/src/admin-control/*`, `qa/m17-admin-ui-motion.spec.mjs`, and this review folder.
- **`/ui-refine-skill` Gate Status:** **Unavailable / Unverified** in this agent environment (not installed in available skills list). Completed the full equivalent Playwright BEFORE/AFTER visual inspection, defect logging, implementation refinement, and re-capture verification loop below.
- **Modern Web Guidance:** Applied `motion` and `animate-element-entry-exit` best practices — pure external CSS compositor-only (`opacity`, `transform`) animations reusing Owner POS motion tokens (`frontend/hisabiq-ui/src/motion/buttonFeedback.css`) with `@media (prefers-reduced-motion: reduce)` disablement and **zero inline `style=""` attributes** under exact `CONTROL_PAGE_CSP` (`script-src 'self'; style-src 'self'`).

---

## 1. Viewport, Theme & Accessibility Matrix

| Screen / State | Viewports Verified | Themes & Media | Overflow | Inline `[style]` | Console / CSP Errors |
|---|---|---|---|---|---|
| Baseline BEFORE (`Team`, `Shops`, `Shop Detail`, `CRM`) | `1440×900`, `390×844` | Light | `0px` | `0` | `0` |
| `/saas/team` — Create Custom Role Modal + Edit Built-In Role + Archive | `1440×900`, `1024×800`, `768×900`, `390×844`, `320×700` | Light + Dark + `prefers-reduced-motion: reduce` | `0px` | `0` | `0` |
| `/saas/tenants` — Unified `All / Paid / Trial / Demo / Blocked` Tabs + Global Demo Pause + Demo Account Controls | `1440×900`, `390×844` | Light | `0px` | `0` | `0` |
| `/saas/tenants/:id` — Account Access & Trial Controls (`Block Sign-In`, `Extend Trial`, badges) | `1440×900`, `390×844` | Light | `0px` | `0` | `0` |
| `/saas/crm` — Lead Slide-Over Drawer + Direct Demo Quick Controls (`Reset OTP`, `Block/Unblock`) | `1440×900` | Light | `0px` | `0` | `0` |
| RBAC Gating (`READ_ONLY_AUDITOR`) | `1440×900` | Light | `0px` | `0` | `0` |

---

## 2. Visual Screenshot Analysis — Findings & Fixes

### Pass 1 → Pass 2 Fixes
1. **CRITICAL — Fixed Overlay Containment Bug (`after-01-create-role-modal`, `after-05-crm-demo-controls`):**
   - **Found:** `.admin-page-enter` used `animation-fill-mode: both` ending at `transform: translateY(0)`. Keeping a non-`none` transform on an ancestor creates a CSS containing block for `position: fixed`, trapping both the Create Role `<Modal>` and the CRM Slide-Over Drawer inside `<main>` (leaving the sidebar and sticky topbar uncovered and clipping the top of the modal).
   - **Fixed:**
     - Updated `admin.css` keyframes to end at `transform: none` with `animation-fill-mode: backwards` so zero residual transform remains on `[data-admin-page-motion]`.
     - Updated `AdminUi.tsx` (`Modal`) and `CrmLeadsPage.tsx` (Lead Slide-Over Drawer) to portal fixed overlays into `document.body` via `createPortal` at `z-[110]`.
     - Added explicit Playwright bounding-box assertions in `qa/m17-admin-ui-motion.spec.mjs` verifying `x === 0`, `y === 0`, full viewport height (`>= 899px`), and full client width (`>= 1420px`) for both modals and drawers.
2. **Roles Matrix Header Wrapping & Dynamic Grid Flash (`after-02-team-roles`):**
   - **Found:** On `1440px`, the `6 Roles · Global Scope` badge and `+ New Custom Role` button wrapped vertically onto two lines; applying `.admin-card-stagger` (`105ms` opacity-0 delay) to the dynamic Roles grid caused the 4th card (`Support Agent`) to momentarily dim during role list re-renders.
   - **Fixed:** Added `min-w-0 flex-1` to the header text container and `shrink-0` to the right-side controls; kept `.admin-card-stagger` on the 4-card `SummaryStrip` KPI bar while rendering dynamic Role cards cleanly without opacity-0 re-hiding.
3. **Archived Custom Role Card Contrast in Dark Mode (`after-06`, `after-10`):**
   - **Found:** `opacity-75` dimmed `Custom` / `DEMO_MANAGER` badges in Dark Mode at `320px` and `1440px`.
   - **Fixed:** Replaced `opacity-75` with `border-dashed border-ink-300 bg-ink-50/40 dark:bg-ink-50/15` so archived state is visually unmistakable while preserving crisp contrast.
4. **Mobile Toast Stacking (`after-09`, `after-10`):**
   - **Found:** Stacking up to 4 toasts at `bottom-4 right-4` overlapped form inputs on `320px`/`390px` viewports.
   - **Fixed:** Capped simultaneous visible toasts to `2` (`prev.slice(-1)`) and used responsive `inset-x-3 bottom-3 sm:inset-x-auto sm:bottom-4 sm:right-4 sm:w-96`.

### Pass 2 → Pass 3 Fix
5. **Dark-Mode Success Toast Text Contrast (`after-06-team-1440-dark`, `after-10-team-320-dark`):**
   - **Found:** `dark:text-teal-50` rendered dark text inside dark-mode success toasts because `theme.css` remaps the `teal-50` semantic variable to a dark surface in `.dark`.
   - **Fixed:** Changed success toast dark text to `dark:text-white` with `dark:border-teal-600` in `AdminToast.tsx`, rebuilt `dist-admin/`, and verified crisp high-contrast white text in Pass 3 Dark Mode screenshots.

---

## 3. TDD RED → GREEN & Regression Evidence

- **TDD RED (against unmodified baseline `38cb4550`):**
  - `node --test qa/m17-admin-ui-motion.spec.mjs` → **FAIL** (`TimeoutError: waiting for locator('[data-admin-page-motion]') to be visible`).
- **TDD GREEN (after M17-W2 implementation + Pass 2/3 visual refinements):**
  - `npm run build:admin-frontend` → **PASS** (2 external hashed assets, 0 inline styles).
  - `node --test qa/m17-admin-ui-motion.spec.mjs` → **PASS** (`1/1`, 0 console errors, 0 CSP errors, 0 inline `[style]`, 0px overflow across `320–1440px` Light + Dark + `prefers-reduced-motion: reduce`, full-viewport portal overlay checks passing).
  - `node --test qa/m14-w7-team-roles-browser.spec.mjs` → **PASS** (`1/1`, zero regressions).
  - `node --test qa/m15-control-center-crm-delete.spec.mjs` → **PASS** (`1/1`, zero regressions).

---

## 4. Captured Before & After Evidence Files

- **BEFORE Baselines:** `baseline-01-team-{1440,390}-light.png`, `baseline-02-shops-{1440,390}-light.png`, `baseline-03-shop-detail-{1440,390}-light.png`, `baseline-04-crm-{1440,390}-light.png`
- **AFTER Verified Captures:** `after-01-create-role-modal-1440-light.png`, `after-02-team-roles-1440-light.png`, `after-03-shops-demo-tab-1440-light.png`, `after-04-shop-detail-controls-1440-light.png`, `after-05-crm-demo-controls-1440-light.png`, `after-06-team-1440-dark.png`, `after-07-team-1024-light.png`, `after-08-team-768-dark.png`, `after-09-team-390-light.png`, `after-10-team-320-dark.png`, `after-11-shops-390-light.png`, `after-12-shop-detail-390-light.png`
