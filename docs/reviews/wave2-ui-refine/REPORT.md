# Wave 2 · Stage B · Lane 5 — End-to-End Conservation & Playwright Visual QA Sign-Off Report

- **Branch:** `wave2/lane5-e2e-qa-and-handoff`
- **Base `main` SHA:** `2217f0cb269e538ba6dd9c0861a945e5a1885987` (`2217f0cb`, after Wave 2 Lanes 1–4 PRs `#1287`–`#1290` merged)
- **Date:** 2027-01-01 (Asia/Dhaka)
- **Playwright Suite:** [`qa/wave2-secondary-workflows-browser.spec.mjs`](../../../qa/wave2-secondary-workflows-browser.spec.mjs) (`W2-PW-01`..`W2-PW-07` — **7/7 PASS**)
- **Real-SQLite D1 Conservation Proof:** [`tests/integration/wave2-full-secondary-conservation-workerd.spec.mjs`](../../../tests/integration/wave2-full-secondary-conservation-workerd.spec.mjs) (`W2-E01` — **1/1 PASS, 0-paisa drift**)

## `/ui-refine-skill` Gate Disclosure (`AGENTS.md` §1)

`/ui-refine-skill` is **unavailable** in this execution environment. Therefore, it was **not** executed, and the `/ui-refine-skill`-specific gate is explicitly marked **unverified** until executed in an environment where that skill is installed. All visual, responsive, theme, language, and interactive checks below were verified via headless Chromium Playwright against the compiled `dist-owner/hisabiq` SPA bundle.

## Environment & Test-Mode Disclosure

- Playwright rendered the built `dist-owner/hisabiq` SPA against a **stateful local loopback HTTP mock of `/api/owner/*`** (serving authenticated Owner session data, live `BNK-000001` `DBBL Main`, `BNK-000002` `City Bank Ops`, `BNK-000010` `bKash Merchant`, `BNK-000011` `Nagad Ops`, multi-line Due Expense `EXP-000001`, post-dated cheque `CHQ-000001`, and `Service-Worker-Allowed: /`).
- **No remote or production Cloudflare D1 database** was accessed or modified.
- Backend accounting & conservation proof (`W2-E01`) ran on **real SQLite (`node:sqlite`) with Shop D1 migrations `0001..0045`**.

## Playwright Verification Matrix (`W2-PW-01`..`W2-PW-07`)

| Test ID | Scope | Viewports / Theme / Language | Result | Console/Page Errors | Horizontal Overflow |
|---|---|---|---|---:|---:|
| `W2-PW-01` | Live cross-screen refresh (`Expenses` → `Finance` & `Dashboard` without reload) | `1440x900`, `390x844` · Light · EN+BN | **PASS** | `0` | `0px` |
| `W2-PW-02` | Transaction Settings consumption (`enabledPaymentMethods`, `defaultBankId`/`defaultMobileId`, `requireCustomerForDue`) | `1440x900`, `320x740` · Light · EN | **PASS** | `0` | `0px` |
| `W2-PW-03` | Finance MFS Transfer `1.85%` auto-fee prefill & Post-Dated Cheque early-clear UX | `1440x900` · Dark · EN | **PASS** | `0` | `0px` |
| `W2-PW-04` | POS confirmation dialogs & responsive checkout layout | `390x844` · Dark · BN | **PASS** | `0` | `0px` |
| `W2-PW-05` | Parties duplicate-phone role-attach & non-duplicated Bangla subtitle (`"ক্রেতার কাছে পাওনা"`) | `1440x900`, `390x844` · Light · BN | **PASS** | `0` | `0px` |
| `W2-PW-06` | Multi-line `Add Expense` voucher (`+ Add another expense`, optional Payee, per-line Due, hidden `+ Payment`, row `Pay Due`) | `1440x900` · Light · EN | **PASS** | `0` | `0px` |
| `W2-PW-07` | 5-breakpoint sweep (`Sales`, `Expenses`, `Reconciliation`) + dynamic Sales KPI header (no `"Oct"`) + English-only Reconciliation empty state | `320x740`, `390x844`, `768x1024`, `1024x768`, `1440x900` · Light · EN | **PASS** | `0` | `0px` |
| **Total** | **7 / 7 Playwright E2E Cases** | **5 Breakpoints · Light/Dark · EN/BN** | **7 / 7 PASS** | **`0`** | **`0px`** |

## Real-SQLite D1 Conservation Proof (`W2-E01`)

Verified in [`tests/integration/wave2-full-secondary-conservation-workerd.spec.mjs`](../../../tests/integration/wave2-full-secondary-conservation-workerd.spec.mjs) across Shop D1 migrations `0001..0045`:
1. Multi-line Due `EXP-` Voucher #1 (`৳8,000` accrued across registered Payee + unattached line; initial `৳2,000` Cash + `৳1,000` DBBL) + multi-leg `Pay Due` (`৳1,000` Cash + `৳1,500` bKash; remaining due `৳2,500`).
2. Due `EXP-` Voucher #2 (`৳4,000`) + `Pay Due` (`৳1,000` DBBL) → Cascading `deleteOwnerRecord('expense')` restoring **0-paisa drift** across Cash, DBBL, Due, and P&L.
3. Multi-leg Sales Return (`Cash + bKash`) → Delete (0-paisa restoration) → Re-post multi-leg Sales Return (`৳500` Cash + `৳1,500` DBBL).
4. Multi-leg Purchase Return (`Cash + bKash`) → Delete (0-paisa restoration) → Re-post multi-leg Purchase Return (`৳200` Cash + `৳1,000` DBBL).
5. Supplier Split Advance Refund (`POST /api/owner/party-rules/supplier-advance-refund`: `৳1,000` Cash + `৳2,000` bKash) & Customer Split Advance Refund (`POST /api/owner/customers/refund-advance`: `৳500` Cash + `৳1,500` Mobile Banking).
6. Post-Dated Cheque Early Clear (`409 EARLY_CHEQUE_CLEAR_CONFIRM_REQUIRED` blocked without flag; `confirmEarlyClear: true` clears `+৳3,500` DBBL).
7. MFS Transfer + `1.85%` Fee (`৳10,000` bKash → Cash + `৳185` fee; Daybook contra dedup + `BKE-FEE-*` `৳185` preserved).
8. Final invariants verified: **0-paisa drift** on Cash Drawer, DBBL, bKash; ADR-007 non-netted gross Party balances (`Customer` `৳2,000` credit, `Supplier` `৳2,000` remaining advance, `Payee` `>= ৳2,500` payable); Profit Report accrual expense `৳8,185`; Balance Sheet `expensePayable = ৳2,500`; `PRAGMA quick_check = ok`; `PRAGMA foreign_key_check = []`.

## Captured Representative Screenshots (`8` PNGs)

1. [`w2-pw01-expenses-1440-light.png`](./screenshots/w2-pw01-expenses-1440-light.png) — Expenses list with live Due badge & row-level `Pay Due` action (`1440x900`, Light, EN+BN)
2. [`w2-pw02-pos-settings-1440-en.png`](./screenshots/w2-pw02-pos-settings-1440-en.png) — POS with `enabledPaymentMethods` filtering & live default accounts (`1440x900`, Light, EN)
3. [`w2-pw03-finance-1440-dark.png`](./screenshots/w2-pw03-finance-1440-dark.png) — Finance overview & accounts in Dark theme (`1440x900`, Dark, EN)
4. [`w2-pw04-pos-390-dark-bn.png`](./screenshots/w2-pw04-pos-390-dark-bn.png) — POS compact handheld layout in Dark Bangla (`390x844`, Dark, BN, `0px` overflow)
5. [`w2-pw05-parties-1440-bn.png`](./screenshots/w2-pw05-parties-1440-bn.png) — Parties & Ledger in Bangla confirming non-duplicated `"ক্রেতার কাছে পাওনা"` card (`1440x900`, Light, BN)
6. [`w2-pw06-expenses-multiline-1440-light.png`](./screenshots/w2-pw06-expenses-multiline-1440-light.png) — Multi-line `Add Expense` voucher dialog with `+ Add another expense`, per-line `Paid (optional)`, and opt-in `+ Payment` split override (`1440x900`, Light, EN)
7. [`w2-pw07-sales-kpi-1440-en.png`](./screenshots/w2-pw07-sales-kpi-1440-en.png) — Sales KPI cards showing dynamic Asia/Dhaka current-month label (zero hardcoded `"Oct"`) (`1440x900`, Light, EN)
8. [`w2-pw07-reconciliation-1440-en.png`](./screenshots/w2-pw07-reconciliation-1440-en.png) — Reconciliation English-only empty state with zero Bangla helper text (`1440x900`, Light, EN)
