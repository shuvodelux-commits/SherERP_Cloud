# Wave 2 Master Plan: Multi-Leg Secondary Workflows, Live Cross-Screen Domain Refresh & Transaction Settings Consumption

- **Date:** 2026-12-31
- **Audited Base SHA:** `03b6ae16c7223def99e33dde0e54901076a6426a` (`main`, post-Wave 1 Lanes 1–6 PRs `#1273`–`#1279`, Stage C remote D1 cutover `0044` & `0025`, and follow-up PRs `#1280`–`#1283`)
- **D1 Migration Requirement:** **Zero new SQL migrations.** All Wave 2 workflows run on already-live Shop D1 `0044` (`shererp-shop-001`, `hisabiq-shop-pool-01`, `hisabiq-shop-pool-02`) and Control D1 `0025` (`shererp-admin-control-v2`).
- **Governance:** Follow `AGENTS.md`, `docs/PARALLEL_EXECUTION.md`, and `docs/architecture/ADR-007-unified-party-relationships.md` strictly. One scoped branch + PR per lane against `main`; Superpowers TDD (`RED` → minimal `GREEN`); real `workerd`/SQLite D1 tests; Chromium Playwright visual QA (`320px`, `390px`, `768px`, `1024px`, `1440px`, light/dark, EN/BN).
- **Predecessor Plan:** `docs/superpowers/plans/2026-12-30-wave1-money-accounts-interconnection-and-packages.md` (§1.2–1.3 Whole-ERP 5-Wave Roadmap).

---

## 0. Parallel 5-Lane Execution Playbook (Stage A Parallel → Stage B Integration)

> **Mandatory Parallel & File-Ownership Guardrails (`AGENTS.md` / `docs/PARALLEL_EXECUTION.md`):**
> 1. **Zero shared-file collisions:** Stage A **Lanes 1, 2, and 3** have **strictly non-overlapping file ownership** so all 3 can execute simultaneously as soon as this plan PR merges to `main`. Never edit files belonging to another lane.
> 2. **GitHub remains canonical:** Every lane cuts a fresh branch from latest `origin/main`, runs local gates (`npm run typecheck:worker`, `node scripts/audit-m03-run2-acceptance.mjs --check`, `npm run verify:source`, `npm run docs:check`, `npm run build:hisabiq-ui`, and full `TZ=UTC npm test`), opens a template-compliant PR against `main`, and waits for 100% exact-head GitHub Actions CI green before squash-merge.
> 3. **Zero remote mutations:** Never edit `staging-migrations/**`, `legacy/source/**`, `wrangler.*.jsonc`, or `src/rpc/**`, and never perform remote D1 writes or manual Worker deploys in Wave 2 PRs.

### 0.1 Stage A — Run Lanes 1, 2, and 3 in PARALLEL After This Plan PR Merges (Zero File Overlap)

| Lane | Branch (from `origin/main`) | Exclusive File Ownership (DO NOT edit outside this list) | 1-Line Starter Command |
|---|---|---|---|
| **Lane 1** *(Backend Multi-Leg & HTTP Routes)* | `wave2/lane1-multileg-expenses-returns-routes` | `src/db/m03-owner-expense-finance.ts`, `src/modules/m08-owner-expense-finance-routes.ts`, `src/db/m03-owner-returns-edits.ts`, `src/modules/m07-owner-returns-edits-routes.ts`, `src/modules/m08-party-ledger-rules-routes.ts`, `src/modules/m03-owner-parties-routes.ts`, `tests/integration/wave2-lane1-multileg-expenses-returns-workerd.spec.mjs` (new) | `Implement ONLY Wave 2 Lane 1 per docs/superpowers/plans/2026-12-31-wave2-secondary-workflows-and-live-refresh.md (strict file ownership, TDD RED->GREEN W2-D01..D11, preserve all frozen M13 exports & Run 2 D1 AST audit, open PR to main).` |
| **Lane 2** *(Live Domain Refresher & Store Adapters)* | `wave2/lane2-cross-screen-domain-refresher` | `frontend/hisabiq-ui/src/data/moneyAccountsStore.ts`, `frontend/hisabiq-ui/src/integration/shererp-live-store.ts`, `frontend/hisabiq-ui/src/contexts/CashSessionContext.tsx`, `frontend/hisabiq-ui/src/utils/wave2WorkflowHelpers.ts` (new), `tests/wave2-lane2-domain-refresh-and-helpers.test.mjs` (new) | `Implement ONLY Wave 2 Lane 2 per docs/superpowers/plans/2026-12-31-wave2-secondary-workflows-and-live-refresh.md (strict file ownership, TDD RED->GREEN W2-U01..U06, full coalesced domain refreshers & Server-First write adapters, open PR to main).` |
| **Lane 3** *(Settings-Aware Pickers & Shared Dialog Polish)* | `wave2/lane3-settings-aware-pickers-and-polish` | `frontend/hisabiq-ui/src/components/common/MoneyAccountPicker.tsx`, `frontend/hisabiq-ui/src/components/pos/CheckoutPanel.tsx`, `frontend/hisabiq-ui/src/components/purchases/PurchasePaymentPanel.tsx`, `frontend/hisabiq-ui/src/components/purchases/BillDialog.tsx`, `frontend/hisabiq-ui/src/components/finance/FinancePaymentSplitEditor.tsx`, `frontend/hisabiq-ui/src/components/finance/ChequeDialogs.tsx`, `frontend/hisabiq-ui/src/pages/Reconciliation.tsx`, `tests/wave2-lane3-settings-aware-pickers.test.mjs` (new) | `Implement ONLY Wave 2 Lane 3 per docs/superpowers/plans/2026-12-31-wave2-secondary-workflows-and-live-refresh.md (strict file ownership, TDD RED->GREEN W2-U07..U12, consume enabledPaymentMethods/defaultBankId/defaultMobileId, post-dated cheque confirm, Reconciliation EN-only fix, open PR to main).` |

### 0.2 Stage B — Integration, Conservation Proof & Playwright QA (After Lanes 1–3 Merge to `main`)

| Lane | Branch (from updated `origin/main`) | Exclusive File Ownership | 1-Line Starter Command |
|---|---|---|---|
| **Lane 4** *(Page Wiring & Secondary Workflows)* | `wave2/lane4-pages-multileg-and-confirm-flows` | `frontend/hisabiq-ui/src/pages/Pos.tsx`, `frontend/hisabiq-ui/src/pages/Sales.tsx`, `frontend/hisabiq-ui/src/pages/Purchases.tsx`, `frontend/hisabiq-ui/src/pages/PurchaseEditor.tsx`, `frontend/hisabiq-ui/src/pages/Expenses.tsx`, `frontend/hisabiq-ui/src/pages/Finance.tsx`, `frontend/hisabiq-ui/src/pages/Parties.tsx`, `tests/wave2-lane4-secondary-workflows-contract.test.mjs` (new) | `Implement ONLY Wave 2 Lane 4 per docs/superpowers/plans/2026-12-31-wave2-secondary-workflows-and-live-refresh.md (after Lanes 1–3 merge; TDD RED->GREEN W2-U13..U18, wire multi-leg Returns/Expenses/Refunds, MFS fee auto-prefill, POS/Parties confirm dialogs & Sales KPI period label, open PR to main).` |
| **Lane 5** *(Conservation E2E, Playwright QA & Handoff)* | `wave2/lane5-e2e-conservation-and-playwright-qa` | `tests/integration/wave2-full-secondary-conservation-workerd.spec.mjs` (new), `qa/wave2-secondary-workflows-browser.spec.mjs` (new), `docs/reviews/wave2-ui-refine/REPORT.md` (new + compact PNGs), `PROJECT.md` | `Implement Wave 2 Lane 5 per docs/superpowers/plans/2026-12-31-wave2-secondary-workflows-and-live-refresh.md (run W2-E01 real-D1 conservation proof, W2-PW-01..06 Chromium 5-breakpoint Light/Dark EN/BN Playwright QA, attach report & screenshots, update PROJECT.md, open PR to main).` |

---

## 1. Verified Wave 2 Scope (Code Audit Against `main@03b6ae16`)

### 1.1 Five Verified Gaps Targeted in Wave 2

1. **Complete Cross-Screen Domain Invalidation Bus (`shererp-live-store.ts`, `moneyAccountsStore.ts`, `CashSessionContext.tsx`):**
   - Pages already call `invalidateSherErpDomains(['bank', 'cash', 'sales', 'purchases', 'parties', 'dashboard'])`, but `ensureBankDomainRefresherRegistered()` currently refreshes **only** `GET /api/owner/bank/accounts` and `fetchSherErpCashReconciliationRows()` — leaving `'sales'`, `'purchases'`, `'expenses'`, `'parties'`, `'dashboard'`, and the live `CASH_DRAWER` balance stale until a manual browser reload.
   - Wave 2 wires coalesced single-flight domain refreshers for `bank`, `cash` (updating `CASH_DRAWER` balance + `CashSessionContext`), `sales`, `purchases`, `expenses`, `parties`, and `dashboard`, preserving last-known-good state on transient errors, and adds missing `invalidateSherErpDomains` triggers on Expenses create/edit/delete and Purchase Returns.

2. **Multi-Leg Expenses, Multi-Leg Returns & Supplier Advance Split Refund Route (`src/db/`, `src/modules/`, `shererp-live-store.ts`):**
   - **Expenses:** Wave 1 Lane 5 updated `buildExpenseApiBody` to send `payments: normalizedPayments`, so backend `addOwnerExpense` / `updateOwnerExpense` / expense delete must atomically post and reverse **every split leg** (`Cash` + `Bank`/`MFS`) with strict per-leg `ACTIVE_BANK_ACCOUNT_REQUIRED`, Cash Session, and Staff SQL cash-overdraft guards (plus `HISTORICAL_INACTIVE_BANK_REVERSAL` audit on edit/delete of historical inactive-bank expenses).
   - **Sales & Purchase Returns:** Upgrade Sales Return cash refunds and Customer Credit refunds from single-leg to multi-leg (`FinancePaymentSplitEditor` + `payments[]`), switch `returns/batch` from fire-and-forget `sendOwnerWrite` to Server-First `sendOwnerJsonRequest` surfacing `409` conflict codes, and mirror multi-leg split refund receipts + Server-First refresh on Purchase Returns (`m03-owner-returns-edits.ts`, `Sales.tsx`, `Purchases.tsx`).
   - **Supplier Advance Split Refund Route:** Wave 1 Lane 3 implemented atomic multi-leg `refundOwnerSupplierAdvance` in `src/db/m08-party-ledger-rules-engine.ts` and mapped `/api/owner/party-rules/supplier-advance-refund` in `src/db/m03-owner-party-id-resolver.ts`, but the HTTP route is not yet mounted in `src/modules/m08-party-ledger-rules-routes.ts` and `setPartyWriteHook` (`refund-credit`) still routes every refund to `/api/owner/customers/refund-advance` as single-leg. Wave 2 mounts the route and wires multi-leg Customer & Supplier advance refunds end-to-end.

3. **Consume Round-Tripped Wave 1 Transaction Settings Across Live Transaction Screens:**
   - Code audit on `main@03b6ae16` confirms `enabledPaymentMethods`, `defaultMfsFeePercent`, `requireCustomerForDue`, `backdateDays`, `defaultBankId`, and `defaultMobileId` are persisted and round-tripped in `Settings` (`#1282`), but are not yet consumed by transaction screens.
   - Wave 2 wires them live across:
     - **All payment pickers (`CheckoutPanel`, `PurchasePaymentPanel`, `BillDialog`, `FinancePaymentSplitEditor`, `MoneyAccountPicker`):** Filter visible methods by `enabledPaymentMethods` (`Cash` always locked ON) and auto-select `defaultBankId` / `defaultMobileId` when active (graceful fallback if deactivated), maintaining 100% balance-free dropdown privacy.
     - **POS (`Pos.tsx` + `CheckoutPanel.tsx`):** Enforce `requireCustomerForDue` client-side and forward the flag in checkout payloads; add interactive confirmation dialogs for `NON_CASH_OVERPAYMENT_CONFIRM_REQUIRED` (Keep as Customer Advance vs Confirm Cash Change) and `CLOSED_SESSION_EDIT_REASON_REQUIRED` (mandatory reason prompt).
     - **Finance (`Finance.tsx` `TransferDialog` + `ChequeDialogs.tsx`):** Auto-prefill editable MFS transfer fee via `computeDefaultMfsFee(amount, defaultMfsFeePercent)`, surface Staff `backdateDays` guardrail feedback, and prompt explicitly on `EARLY_CHEQUE_CLEAR_CONFIRM_REQUIRED` before passing `confirmEarlyClear: true` for post-dated cheques.

4. **Duplicate-Phone Confirmed Role-Attach UI (`Parties.tsx` + `m03-owner-parties-routes.ts`):**
   - Expose `409 PARTY_DUPLICATE_PHONE_EXISTS` (`{ existingPartyId, displayName, roles }`) and `confirmAttachToPartyId` cleanly through `src/modules/m03-owner-parties-routes.ts`, and wire the interactive human-confirmation dialog in `Parties.tsx` using Lane 3's `buildDuplicatePhoneConfirmState` (strictly preserving ADR-007 zero silent auto-merge).

5. **Pre-Existing UI Polish Logged in Wave 1 Lane 5 QA (`docs/reviews/wave1-lane5-ui-refine/REPORT.md`):**
   - Replace hardcoded `"Sales · Oct"` / `"Received · Oct"` KPI period labels in `Sales.tsx` with the active date-range label.
   - Respect English-only language setting on `Reconciliation.tsx` empty-state helper (`titleBn`).
   - Remove the duplicated Bangla subtitle under `"ক্রেতার কাছে পাওনা"` in `Parties.tsx`.

### 1.2 Explicitly Out of Scope (Reserved for Waves 3–5)

- **Wave 3:** Unified Party 7-Role live combined ledger/statement viewer (`fetchSherErpPartyCombinedLedger`), full Finance Ledger hydration/edit/reverse, and Counter workspace unification.
- **Wave 4:** Vendors V2 live ledger hydration & FIFO lot parity, Installments split receipts, standalone Cheque Party ledger policy.
- **Wave 5:** General Ledger / Vouchers, Bank Statement CSV Import Reconciliation, and `FREE` tier custom feature list activation.
- **Strict Boundaries:** Zero edits to `staging-migrations/**`, `legacy/source/**`, `wrangler.*.jsonc`, or `src/rpc/**`. Preserve every frozen M13 backend runtime export and keep all M03 Run 2 D1 AST awaited-call checks passing (`0` violations).

---

## 2. Exhaustive 3-Tier Wave 2 Test Matrix (`36` Cases: `W2-U01..U18`, `W2-D01..D11`, `W2-E01`, `W2-PW-01..06`)

### 2.1 Tier 1 — Pure Unit, Store & UI Contracts (`18` Cases)

- **Lane 2 (`tests/wave2-lane2-domain-refresh-and-helpers.test.mjs`, `6` cases):**
  - `W2-U01`: Coalesced `invalidateSherErpDomains` refreshes `bank` and `cash`, updating live `CASH_DRAWER` balance in `moneyAccountsStore` and syncing `CashSessionContext` without reload.
  - `W2-U02`: Coalesced `invalidateSherErpDomains` refreshes `sales`, `purchases`, `expenses`, `parties`, and `dashboard` in single-flight order (concurrent bursts coalesce without out-of-order overwrites).
  - `W2-U03`: Transient `500`/network error during domain refresh retains last-known-good hydrated store data without wiping live `BNK-` accounts or `CASH_DRAWER`.
  - `W2-U04`: Server-First `persistSherErpExpense` forwards multi-leg `payments[]` with explicit `BNK-` IDs, preserves structured `409` error `code`, and inserts zero ghost rows on rejection.
  - `W2-U05`: Server-First `persistSherErpSalesReturn` & `persistSherErpPurchaseReturn` forward multi-leg `payments[]` and surface structured `409` codes (`ACTIVE_BANK_ACCOUNT_REQUIRED`, `INSUFFICIENT_CASH_DRAWER`, `session-required`).
  - `W2-U06`: `refundSherErpSupplierAdvance` & split `refundSherErpCustomerAdvance` route strictly by relationship (`Supplier` → `/api/owner/party-rules/supplier-advance-refund`, `Customer` → `/api/owner/customers/refund-advance`) with `payments[]`, resolved role `sourceIds`, and `operationId`.

- **Lane 3 (`tests/wave2-lane3-settings-aware-pickers.test.mjs`, `6` cases):**
  - `W2-U07`: `enabledPaymentMethods: ['Cash', 'Bank']` hides disabled methods (`Card`, `bKash`, `Nagad`) across `CheckoutPanel`, `PurchasePaymentPanel`, `BillDialog`, `FinancePaymentSplitEditor`, and `MoneyAccountPicker`, while keeping `Cash` permanently enabled.
  - `W2-U08`: `defaultBankId` auto-selects the matching active `BNK-` Bank account on Bank/Card pickers and gracefully falls back to first active Bank when deactivated or missing.
  - `W2-U09`: `defaultMobileId` auto-selects the matching active `BNK-` MFS account on Mobile Banking/bKash/Nagad pickers and gracefully falls back when deactivated or missing.
  - `W2-U10`: Dropdown option labels across all pickers remain 100% balance-free (no `৳`/figures), and zero-matching-account methods stay disabled with `/app/finance` inline link.
  - `W2-U11`: `ChequeDialogs.tsx` surfaces explicit confirmation UX for post-dated cheques (`chequeDate > Dhaka today` / `EARLY_CHEQUE_CLEAR_CONFIRM_REQUIRED`) before sending `confirmEarlyClear: true`.
  - `W2-U12`: `Reconciliation.tsx` suppresses Bangla empty-state helper text (`titleBn`) when English-only language is selected.

- **Lane 4 (`tests/wave2-lane4-secondary-workflows-contract.test.mjs`, `6` cases):**
  - `W2-U13`: `Finance.tsx` `TransferDialog` auto-prefills editable MFS transfer fee via `computeDefaultMfsFee(amount, defaultMfsFeePercent)` (`1.85%` on `৳10,000` → `৳185`) and displays Staff `backdateDays` guardrail hint.
  - `W2-U14`: `Pos.tsx` enforces `requireCustomerForDue` when due > 0 (while allowing full-paid cash walk-in sales) and forwards `requireCustomerForDue: true` on checkout payload.
  - `W2-U15`: `Pos.tsx` renders explicit confirmation prompts for `NON_CASH_OVERPAYMENT_CONFIRM_REQUIRED` (Keep as Advance vs Confirm Cash Change) and `CLOSED_SESSION_EDIT_REASON_REQUIRED` (mandatory reason input).
  - `W2-U16`: `Parties.tsx` handles `PARTY_DUPLICATE_PHONE_EXISTS` (`409 { existingPartyId, displayName, roles }`) with explicit human confirmation (`confirmAttachToPartyId`, zero silent auto-merge) and removes duplicated Bangla subtitle under `"ক্রেতার কাছে পাওনা"`.
  - `W2-U17`: `Sales.tsx` & `Purchases.tsx` wire multi-leg `FinancePaymentSplitEditor` onto Sales Return refunds, Customer Credit refunds, and Purchase Return receipts, and `Sales.tsx` renders a dynamic KPI period label (zero hardcoded `"Oct"`).
  - `W2-U18`: `Expenses.tsx` uses Server-First `persistSherErpExpense` and calls `invalidateSherErpDomains(['bank', 'cash', 'expenses', 'parties', 'dashboard'])` on create/edit/delete.

### 2.2 Tier 2 — Real-SQLite / Workerd D1 Integration (`12` Cases)

- **Lane 1 (`tests/integration/wave2-lane1-multileg-expenses-returns-workerd.spec.mjs`, `11` cases):**
  - `W2-D01`: Multi-leg `addOwnerExpense` (`Cash + Bank + MFS`) posts exact integer paisa atomically to `owner_cash_book` and each `owner_bank_book` account with `operationId` idempotency.
  - `W2-D02`: Multi-leg `addOwnerExpense` rejects missing/inactive `BNK-` leg (`409 ACTIVE_BANK_ACCOUNT_REQUIRED`) and Staff SQL cash-overdraft (`403`/`409`) with zero partial writes.
  - `W2-D03`: Multi-leg `updateOwnerExpense` & expense delete reverse all prior Cash/Bank/MFS legs cleanly (logging `HISTORICAL_INACTIVE_BANK_REVERSAL` when reversing into a deactivated bank) and post exact net deltas.
  - `W2-D04`: Multi-leg Sales Return cash refund (`Cash + Bank/MFS`) posts atomically across `owner_cash_book` + `owner_bank_book` and rejects missing/inactive `BNK-` (`409 ACTIVE_BANK_ACCOUNT_REQUIRED`).
  - `W2-D05`: Pure non-cash Bank/MFS Sales Return succeeds when Cash Session is closed; Cash-touching return leg requires an open Cash Session (`409 session-required`).
  - `W2-D06`: Sales Return edit & delete reverse every multi-leg Cash/Bank/MFS posting with `0`-paisa drift (including historical inactive-bank audit).
  - `W2-D07`: Multi-leg Purchase Return refund receipt (`Cash + Bank/MFS`) posts atomically across `owner_cash_book` + `owner_bank_book` and reverses cleanly on return delete.
  - `W2-D08`: Mounted `POST /api/owner/party-rules/supplier-advance-refund` executes atomic multi-leg Cash + Bank/MFS refund with `operationId` idempotency (`200 replayed`), RBAC checks, and available-advance ceiling (`409`).
  - `W2-D09`: `POST /api/owner/customers/refund-advance` supports multi-leg `payments[]` (Cash + Bank/MFS) while preserving single-leg backward compatibility and strict `BNK-` / Cash Session / Staff cash-overdraft guards.
  - `W2-D10`: `POST /api/owner/parties` returns `409 PARTY_DUPLICATE_PHONE_EXISTS` with `{ existingPartyId, displayName, roles }` and attaches requested roles cleanly when `confirmAttachToPartyId` is supplied (zero silent auto-merge, ADR-007 gross non-netting preserved).
  - `W2-D11`: Multi-tenant SQL isolation & Staff RBAC enforcement across all new/updated Lane 1 routes (cross-shop token denied `403`, unauthorized Staff role denied `403`).

- **Lane 5 (`tests/integration/wave2-full-secondary-conservation-workerd.spec.mjs`, `1` end-to-end case):**
  - `W2-E01`: Full secondary-workflow real-D1 conservation chain — Multi-leg Expense + Edit → Multi-leg Sales Return + Delete → Multi-leg Purchase Return → Supplier Split Advance Refund → Customer Split Advance Refund → Post-Dated Cheque Early Clear → MFS Transfer + `1.85%` Fee — asserting **`0`-paisa drift** across Cash Drawer, Bank/MFS balances, 7-role gross Party balances (ADR-007), Daybook (contra dedup + `BKE-FEE-*` preserved), Profit Report, Balance Sheet, `PRAGMA quick_check = ok`, and `PRAGMA foreign_key_check = []`.

### 2.3 Tier 3 — Chromium Playwright Visual & Interactive QA (`6` Cases)

- **Lane 5 (`qa/wave2-secondary-workflows-browser.spec.mjs`, `6` cases):**
  - `W2-PW-01`: Live cross-screen refresh (`1440x900` & `390x844`, Light/Dark): submit split Expense or Sales Return → navigate directly to Finance & Dashboard **without reload** → updated Cash Drawer & Bank totals reflect immediately (`0` console/page errors).
  - `W2-PW-02`: Transaction Settings consumption (`1440x900` & `320x740`, Light/Dark EN/BN): disabling `Card`/`bKash` in `Settings -> Money & accounts` hides them in POS & Expenses pickers; `defaultBankId`/`defaultMobileId` pre-selected; `requireCustomerForDue` blocks walk-in due sale.
  - `W2-PW-03`: Finance MFS Transfer fee auto-prefill (`1.85%` editable) and Post-Dated Cheque `EARLY_CHEQUE_CLEAR_CONFIRM_REQUIRED` interactive confirmation (Light & Dark).
  - `W2-PW-04`: POS `NON_CASH_OVERPAYMENT_CONFIRM_REQUIRED` (Keep as Advance vs Confirm Cash Change) and `CLOSED_SESSION_EDIT_REASON_REQUIRED` interactive prompts (`1440x900` & `390x844`).
  - `W2-PW-05`: Parties duplicate-phone confirm role-attach dialog + non-duplicated Bangla subtitle (EN & BN, `390x844` & `1440x900`).
  - `W2-PW-06`: 5-breakpoint visual sweep (`320x740`, `390x844`, `768x1024`, `1024x768`, `1440x900`, Light/Dark, EN/BN) verifying multi-leg Return/Expense dialogs, dynamic Sales KPI period header, English-only Reconciliation empty state, `0px` horizontal overflow, and `0` dropdown balance leaks.

---

## 3. Mandatory Verification & Release Gates Per PR

1. **Superpowers TDD:** Commit/record `RED` failing tests first, then implement minimal KISS changes to turn `GREEN`.
2. **Full Local & CI Gates:**
   - `npm run typecheck:worker` (`0` errors)
   - `node scripts/audit-m03-run2-acceptance.mjs --check` (`0` violations)
   - `npm run verify:source` (`84/84` frozen GAS source files intact)
   - `npm run docs:check` (`Project documentation links OK`)
   - `npm run build:hisabiq-ui` (clean Vite build)
   - `TZ=UTC npm test` (100% pass, `0` failed, `0` skipped) + all new `tests/integration/wave2-*.spec.mjs`
   - 100% exact-head GitHub Actions CI green before squash-merge.
3. **Playwright Visual QA & `/ui-refine-skill` Disclosure (`AGENTS.md` §1):** Lane 5 attaches before/after screenshots across `320px`, `390px`, `768px`, `1024px`, and `1440px` (Light/Dark, EN/BN) in `docs/reviews/wave2-ui-refine/REPORT.md` and explicitly discloses whether `/ui-refine-skill` was executed or unavailable in the environment.
4. **Zero-Migration Safety:** No remote D1 migration is needed or authorized by Wave 2; after Lane 5 merges to `main`, Cloudflare Workers Builds promotes `shererp` and `hisabiq-demo` cleanly onto existing Shop `0044` and Control `0025` schemas.
