# Wave 1 · Stage B · Lane 6 — End-to-End Visual QA & Conservation Sign-Off Report

- **Branch:** `wave1/lane6-conservation-and-playwright-qa`
- **Base `main` SHA:** `2a55889` (after PRs `#1273`–`#1278` merged)
- **Built UI bundle hash:** `5c1785367c74` (110 assets → `dist-owner/hisabiq`)
- **Playwright:** `1.65.2` (`/opt/pyenv/shims/playwright`)
- **Browser:** `/usr/bin/google-chrome` `158.0.8127.36`
- **Date:** 2026-12-31 (Asia/Dhaka)

## `/ui-refine-skill` Gate Disclosure (AGENTS.md §1)

`/ui-refine-skill` is **unavailable** in this remote agent environment. Therefore, it was **not** executed, and the `/ui-refine-skill`-specific gate is explicitly marked **unverified** until executed in an environment where that skill is installed.

## Environment & Test-Mode Disclosure

- Playwright rendered the built `dist-owner/hisabiq` SPA (`5c1785367c74`) against a **stateful local Python mock of `/api/owner/*`** (serving authenticated Owner session data, live `BNK-000001` `DBBL Main Business`, `BNK-000002` `bKash Merchant`, and stateful `POST /api/owner/bank/accounts` creation of `BNK-000003` `City Bank Live QA`).
- **No remote or production D1 database** was accessed or modified.
- All backend transaction/conservation proofs ran on **real SQLite (`node:sqlite`) with Shop D1 migrations `0001..0044`** via [`tests/integration/wave1-pr3-full-erp-conservation-workerd.spec.mjs`](../../../tests/integration/wave1-pr3-full-erp-conservation-workerd.spec.mjs) (`W1-PR3-E01`).

## 63-Capture Viewport × Theme × Language Matrix

Routes tested on every combination: `settings` (`/app/settings`), `finance` (`/app/finance`), `pos` (`/app/pos`), `parties` (`/app/parties`), `purchases` (`/app/purchases`), `sales` (`/app/sales`), `reconciliation` (`/app/reconciliation`).

| Run | Theme / Language | Viewports | Captures | Errors | Blank Pages | Horizontal Overflows |
|---|---|---|---:|---:|---:|---:|
| Light EN | Light / English | `320x740`, `390x844`, `768x1024`, `1024x768`, `1440x900` | `35` | `0` | `0` | `0` |
| Dark EN | Dark / English | `390x844`, `1440x900` | `14` | `0` | `0` | `0` |
| Light BN | Light / Bangla | `390x844`, `1440x900` | `14` | `0` | `0` | `0` |
| **Total** | — | — | **`63`** | **`0`** | **`0`** | **`0`** |

*(Note: Unlike Lane 5's `dashboard@320x740` pre-existing `<PageHeader>` overflow on `"Welcome, Kathmahal Hardware"`, all 7 Wave 1 transaction/settings routes tested here achieved `0` overflows across all 5 breakpoints.)*

## Interactive Browser Verification Results

1. **Finance → POS Bank Propagation (`interactive-pos-bank-dropdown.png`):**
   - Initial Finance view confirmed live `DBBL Main Business` and `bKash Merchant` render (`finance_has_dbbl=true`, `finance_has_bkash=true`, `finance_no_demo_4582=true`).
   - Added `City Bank Live QA` (`BNK-000003`) via `POST /api/owner/bank/accounts`.
   - After reloading Finance: `finance_shows_city_bank=true`.
   - On `/app/pos`, switched payment method from `Cash` to `Bank` (`["Cash", "Bank", "bKash", "Nagad", "Card", "Customer Credit"]`) and opened the account picker dropdown after reload.
   - **Verified dropdown options:** `["DBBL Main Business", "City Bank Live QA"]` (`pos_has_dbbl=true`, `pos_has_city_bank=true`).
   - **Strict privacy verified:** `LEAKS_BALANCE: False` — zero `৳` symbols or account balances rendered anywhere in the dropdown, and zero `MFS` (`bKash`) entries leaked into `Bank`.
2. **Settings → Money & accounts (`interactive-settings-money.png`):**
   - **Follow-up defect caught by visual inspection (outside Lane 6 file ownership — NOT modified in Lane 6):**
     - The legacy Settings `Money & accounts` fields (`frontend/hisabiq-ui/src/settings/fields.ts:472-520` and `model.ts:265-266`) still display hardcoded preview defaults **`"Dutch-Bangla Bank · 4582"`** and **`"bKash Business · 01711•••412"`** and `"Business settings · saved locally"`, even in live `shererp` mode.
     - Lane 4's reactive `TransactionSettingsCard` is mounted at `TenantSettingsPage.tsx:1277`, while the legacy `Money & accounts` fields need a scoped follow-up PR to swap those options to `useMoneyAccounts` (and remove `"e.g. Dutch-Bangla Bank · 4582"` placeholder in `ChequeDialogs.tsx:125`).
3. **Settings Home (`settings-1440x900-dark.png`, `settings-1440x900-bn.png`):**
   - Clean Dark theme contrast and crisp Bangla navigation (`সেটিংস`, `টাকা-পয়সা`, `হিসাব`) with zero overflow or clipping.

## Representative Saved Screenshots

1. [`interactive-pos-bank-dropdown.png`](./screenshots/interactive-pos-bank-dropdown.png) — POS `Bank` dropdown showing live `DBBL Main Business` + `City Bank Live QA` with zero balance leak (`1440x900`, build `5c1785367c74`)
2. [`interactive-settings-money.png`](./screenshots/interactive-settings-money.png) — Settings `Money & accounts` capturing the legacy demo default follow-up finding (`1440x900`, build `5c1785367c74`)
3. [`settings-1440x900-dark.png`](./screenshots/settings-1440x900-dark.png) — Settings home in Dark EN (`1440x900`, build `5c1785367c74`)
4. [`settings-1440x900-bn.png`](./screenshots/settings-1440x900-bn.png) — Settings home in Light BN (`1440x900`, build `5c1785367c74`)
5. [`pos-320x740.png`](./screenshots/pos-320x740.png) — POS compact phone layout (`320x740`, `0` overflow, build `5c1785367c74`)
6. [`finance-1440x900.png`](./screenshots/finance-1440x900.png) — Finance overview showing live `Cash counter` + `DBBL Main Business` + `bKash Merchant` = `৳2,22,100` (`1440x900`, build `5c1785367c74`)

## Minor Observations Queued for Follow-Up
1. **High priority (follow-up PR before production cutover):** Wire `Settings -> Money & accounts` (`fields.ts:472-520`, `model.ts:265-266`) to live `useMoneyAccounts` instead of hardcoded `"Dutch-Bangla Bank · 4582"` / `"bKash Business · 01711•••412"` defaults in live mode.
2. **Low priority:** In `interactive-pos-bank-dropdown.png`, `"DBBL Main Business"` ellipsis-truncates to `"DBBL Main Bu..."` in the narrow right-side POS payment column at `1440px`.
3. **Low priority:** `ChequeDialogs.tsx:125` retains a fallback placeholder `"e.g. Dutch-Bangla Bank · 4582"`.
4. **Prior Lane 5 finding:** `dashboard@320x740` (`353 > 320`) from shared `<PageHeader>` non-wrapping `"Welcome, Kathmahal Hardware"` heading remains open.
5. **Note on `interactive-pos-bank-dropdown.png` raw fetch:** Because the QA script injected `City Bank Live QA` via raw `fetch('/api/owner/bank/accounts', POST)` instead of clicking through Finance's `AccountDialog`, a page reload was used to re-run `hydrateSherErpLiveStores`. Real UI bank creation already invokes `persistSherErpBankAccountCreate` → `await invalidateSherErpDomains(['bank', 'cash', 'dashboard'])`.

## Gate Status
- **`W1-PR3-E01` full-business-day conservation proof:** **PASS** (`0`-paisa drift, `PRAGMA quick_check = ok`, `0` FK errors)
- **Playwright 63-capture matrix (`errors=0`, `overflows=0`, `blanks=0`):** **PASS** (with Settings `Money & accounts` follow-up defect logged honestly above)
- **`/ui-refine-skill` gate:** **UNVERIFIED** (skill unavailable in environment)
- **Real remote/prod D1 cutover (`0044` Shop + `0025` Control):** **NOT YET APPLIED** (requires separate owner approval + Time Travel bookmarks)
