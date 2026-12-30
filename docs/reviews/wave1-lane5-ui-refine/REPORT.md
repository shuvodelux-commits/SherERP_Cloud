# Wave 1 · Stage B · Lane 5 — UI Visual QA & Refinement Report

- **Branch:** `wave1/lane5-wire-7-pickers-and-v2-guards`
- **Base `main` SHA:** `5bcbe3a`
- **Built UI bundle hash:** `5c1785367c74` (110 assets → `dist-owner/hisabiq`)
- **Playwright:** `1.65.2` (`/opt/pyenv/shims/playwright`)
- **Browser:** `/usr/bin/google-chrome` `158.0.8127.36`
- **Date:** 2026-12-30 (UTC) / 2026-12-31 (Asia/Dhaka)

## `/ui-refine-skill` Gate Disclosure (AGENTS.md §1)

`/ui-refine-skill` is **unavailable** in this agent environment. Therefore, it was **not** invoked, and the `/ui-refine-skill`-specific gate is explicitly marked **unverified** until run in an environment where that skill is installed. Equivalent manual Playwright rendering, screenshot inspection, and issue logging were performed below.

## Environment & Test-Mode Disclosure

- The built `dist-owner/hisabiq` SPA is fail-closed without an authenticated `/api/owner/auth/session` response and expects `/hisabiq/` asset paths with `HashRouter` URLs (`/hisabiq/#/app/...`).
- Screenshots were captured against a **local Python mock of `/api/owner/*`** serving authenticated Owner session data, live `BNK-000001` (`DBBL Main Business`, Bank) and `BNK-000002` (`bKash Merchant`, MFS) accounts, and multi-role `PTY-000014` (`Rahim Traders`, Customer + Supplier).
- **No remote or production D1 database** was accessed. Real authenticated Workers + D1 browser E2E reconciliation belongs to **Lane 6** (`wave1/lane6-conservation-and-playwright-qa`).
- Note on baseline capture: the initial pre-edit capture script mistakenly served `dist-owner/hisabiq` at `/` without `HashRouter` `#` navigation, producing blank pages (caught during visual inspection). All findings below come from inspected post-edit live-rendered captures; no fabricated before/after baseline comparison is claimed.

## Viewport × Theme × Language Matrix

Routes tested on every combination: `dashboard` (`/app/dashboard`), `pos` (`/app/pos`), `finance` (`/app/finance`), `parties` (`/app/parties`), `purchases` (`/app/purchases`), `sales` (`/app/sales`), `reconciliation` (`/app/reconciliation`).

| Run | Theme / Lang | Viewports | Page/Console Errors | Blank Pages | Horizontal Overflows |
|---|---|---|---:|---:|---:|
| Light EN | Light / English | `320x740`, `390x844`, `768x1024`, `1024x768`, `1440x900` (35 captures) | `0` | `0` | `1` (`dashboard@320x740`: `353 > 320`, pre-existing) |
| Dark EN | Dark / English | `390x844`, `1440x900` (14 captures) | `0` | `0` | `0` |
| Light BN | Light / Bangla | `390x844`, `1440x900` (14 captures) | `0` | `0` | `0` |

## Representative Saved Screenshots

Compact PNGs stored in `docs/reviews/wave1-lane5-ui-refine/screenshots/`:

1. [`pos-1440x900.png`](./screenshots/pos-1440x900.png) — Light EN, `1440x900`, build `5c1785367c74`
2. [`finance-1440x900.png`](./screenshots/finance-1440x900.png) — Light EN, `1440x900`, build `5c1785367c74`
3. [`parties-390x844.png`](./screenshots/parties-390x844.png) — Light EN, `390x844`, build `5c1785367c74`
4. [`reconciliation-1440x900.png`](./screenshots/reconciliation-1440x900.png) — Light EN, `1440x900`, build `5c1785367c74`
5. [`finance-1440x900-dark.png`](./screenshots/finance-1440x900-dark.png) — Dark EN, `1440x900`, build `5c1785367c74`
6. [`pos-1440x900-bn.png`](./screenshots/pos-1440x900-bn.png) — Light BN, `1440x900`, build `5c1785367c74`

Also inspected interactively during QA: `dashboard-320x740.png`, `pos-320x740.png`, `purchases-1440x900.png`, `sales-1440x900.png`, `reconciliation-1440x900-dark.png`, `parties-390x844-bn.png`.

## Visual Inspection Findings

### Verified OK (Lane 5 scope)
- **Live Money Accounts (`finance-1440x900.png`, `finance-1440x900-dark.png`):** Displays only live hydrated accounts (`Cash counter`, `DBBL Main Business`, `bKash Merchant`) summing accurately to `৳2,22,100` (`৳48,600 + ৳1,45,000 + ৳28,500`). Zero demo banks, zero preview disclaimers. Dark theme contrast and alignment are clean.
- **POS Payment Picker (`pos-1440x900.png`, `pos-1440x900-bn.png`, `pos-320x740.png`):** Method + account dropdown renders cleanly in English and Bangla (`ক্যাশ` / `Cash counter`) with **no account balance leaked** inside the picker. Mobile `320px` tab layout (`Cart 0` / `Customer & Pay`) fits with zero overflow.
- **Parties Multi-Role Separation (`parties-390x844.png`, `parties-390x844-bn.png`):** Shows `Customer` (`৳15,400` gross receivable) and `Supplier` badges separately without netting. Clean `390px` mobile stacking and horizontal tab scrolling indicator.
- **Reconciliation Live Cleanup (`reconciliation-1440x900.png`, `reconciliation-1440x900-dark.png`):** Hardcoded `Sept 2026` sample statements are completely gone in live mode; shows `"Bank statement import — coming soon"` and `"Live cash reconciliation"` cleanly.
- **Purchases & Sales (`purchases-1440x900.png`, `sales-1440x900.png`):** Clean alignment, crisp typography, live rows (`PUR-000010`, `INV-000101`), zero clipping.

### Pre-existing / Out-of-Scope Observations (Queued, Not Altered in Lane 5)
1. **`dashboard@320x740` horizontal overflow (`353 > 320`):** Caused by the shared `<PageHeader>` rendering `"Welcome, Kathmahal Hardware"` without wrapping at `320px`. `"Sample figures"` is confirmed removed in live mode.
2. **Reconciliation empty state subtitle:** Shows a Bangla helper line under `"No cash variance rows yet"` even when English-only language is selected.
3. **Parties Bangla-only card subtitle:** Under `"ক্রেতার কাছে পাওনা"`, the helper line repeats the same Bangla phrase once.
4. **Sales KPI period label (`sales-1440x900.png`):** Displays hardcoded `"Sales · Oct"` / `"Received · Oct"` label despite `30 Dec 2026` rows.
5. **POS receipt button copy (`pos-1440x900.png`):** Displays `"Preview sale ৳0"` (pre-existing receipt-preview workflow action label, unrelated to preview/demo data mode).
6. **Dashboard KPI truncation at `320px`:** Long English card headers ellipsis-truncate (`Today's ...`, `Cash in ...`, `Gross Pr...`) inside the 2-column grid at `320px`, without overflowing their cards.

## Gate Status Summary
- Build (`npm run build:hisabiq-ui`): **PASS** (`5c1785367c74`, 110 assets)
- Playwright live-mocked visual inspection (EN/BN, Light/Dark, 5 breakpoints): **PASS with pre-existing `dashboard@320x740` header overflow noted**
- `/ui-refine-skill` gate: **UNVERIFIED (skill unavailable in environment)**
- Real authenticated Workers + D1 browser E2E: **Pending Lane 6**
