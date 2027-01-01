# Wave 2 Master Plan: Multi-Leg Secondary Workflows, Multi-Line Due Expense Vouchers, Live Cross-Screen Domain Refresh & Transaction Settings Consumption

- **Date:** 2026-12-31 *(Updated 2027-01-01 after 6-round Bangla `/grill-me` approval)*
- **Audited Base SHA:** `884add59803597d4d37a983d9ca6a4bdd2dd5fe6` (`main`, post-Wave 1 Lanes 1–6 PRs `#1273`–`#1279`, Stage C remote D1 cutover `0044` & `0025`, follow-up PRs `#1280`–`#1283`, and initial Wave 2 plan `#1284`)
- **Owner Approval Status:** Approved after **6 interactive Bangla `/grill-me` rounds (32 locked business rules)** on 2027-01-01 covering multi-leg Expenses & Returns, single `EXP-` multi-line Expense Vouchers, optional Payee & Due Expense (`Pay Due` + accrual P&L/Balance Sheet), Staff RBAC & `backdateDays`, Cash Overdraft, Settings consumption, and live domain refresh.
- **D1 Migration Requirement:** **1 strictly additive Shop D1 migration (`staging-migrations/shop-owner-write/0045_owner_expense_vouchers_due_and_payments.sql`)** and **0 Control D1 migrations**. Remote production D1 cutover of `0045` is **strictly deferred to Stage C** after Lane 5 merges, with explicit owner approval and pre/post Cloudflare D1 Time Travel bookmarks.
- **Governance:** Follow `AGENTS.md`, `docs/PARALLEL_EXECUTION.md`, and `docs/architecture/ADR-007-unified-party-relationships.md` strictly. One scoped branch + PR per lane against `main`; Superpowers TDD (`RED` → minimal `GREEN`); real `workerd`/SQLite D1 tests; Chromium Playwright visual QA (`320px`, `390px`, `768px`, `1024px`, `1440px`, light/dark, EN/BN).
- **Predecessor Plan:** `docs/superpowers/plans/2026-12-30-wave1-money-accounts-interconnection-and-packages.md` (§1.2–1.3 Whole-ERP 5-Wave Roadmap).

---

## 0. Parallel 5-Lane Execution Playbook (Stage A Parallel → Stage B Integration → Stage C Remote D1 Cutover)

> **Mandatory Parallel & File-Ownership Guardrails (`AGENTS.md` / `docs/PARALLEL_EXECUTION.md`):**
> 1. **Zero shared-file collisions:** Stage A **Lanes 1, 2, and 3** have **strictly non-overlapping file ownership** so all 3 can execute simultaneously as soon as this updated plan PR merges to `main`. Never edit files belonging to another lane.
> 2. **GitHub remains canonical:** Every lane cuts a fresh branch from latest `origin/main`, runs local gates (`npm run typecheck:worker`, `node scripts/audit-m03-run2-acceptance.mjs --check`, `npm run verify:source`, `npm run docs:check`, `npm run build:hisabiq-ui`, and full `TZ=UTC npm test`), opens a template-compliant PR against `main`, and waits for 100% exact-head GitHub Actions CI green before squash-merge.
> 3. **Zero remote mutations in Wave 2 PRs:** Never edit `legacy/source/**`, `wrangler.*.jsonc`, or `src/rpc/**`, and never execute remote D1 writes or manual Worker deploys in Lanes 1–5 PRs. Only **Lane 1** adds the additive Shop D1 migration `staging-migrations/shop-owner-write/0045_owner_expense_vouchers_due_and_payments.sql` (local/CI tested; remote apply deferred to owner-approved Stage C).

### 0.1 Stage A — Run Lanes 1, 2, and 3 in PARALLEL After This Updated Plan PR Merges (Zero File Overlap)

| Lane | Branch (from `origin/main`) | Exclusive File Ownership (DO NOT edit outside this list) | 1-Line Starter Command |
|---|---|---|---|
| **Lane 1** *(Backend Multi-Leg, Migration `0045` & HTTP Routes)* | `wave2/lane1-multileg-expenses-returns-routes` | `staging-migrations/shop-owner-write/0045_owner_expense_vouchers_due_and_payments.sql` (new), `src/provisioning/shop-pool-bootstrap.ts`, `src/db/m03-owner-expense-finance.ts`, `src/modules/m08-owner-expense-finance-routes.ts`, `src/db/m03-owner-delete-engine.ts`, `src/db/m03-owner-returns-edits.ts`, `src/modules/m07-owner-returns-edits-routes.ts`, `src/modules/m08-party-ledger-rules-routes.ts`, `src/modules/m03-owner-parties-routes.ts`, `src/db/m03-owner-parties-read.ts`, `src/db/m03-owner-analytics-snapshot.ts`, `src/modules/balance-sheet-report-read.ts`, `tests/integration/wave2-lane1-multileg-expenses-returns-workerd.spec.mjs` (new) | `Implement ONLY Wave 2 Lane 1 per docs/superpowers/plans/2026-12-31-wave2-secondary-workflows-and-live-refresh.md (strict file ownership, Migration 0045, TDD RED->GREEN W2-D01..D14, preserve all frozen M13 exports & Run 2 D1 AST audit, open PR to main).` |
| **Lane 2** *(Live Domain Refresher & Store Adapters)* | `wave2/lane2-cross-screen-domain-refresher` | `frontend/hisabiq-ui/src/data/moneyAccountsStore.ts`, `frontend/hisabiq-ui/src/integration/shererp-live-store.ts`, `frontend/hisabiq-ui/src/contexts/CashSessionContext.tsx`, `frontend/hisabiq-ui/src/utils/wave2WorkflowHelpers.ts` (new), `tests/wave2-lane2-domain-refresh-and-helpers.test.mjs` (new) | `Implement ONLY Wave 2 Lane 2 per docs/superpowers/plans/2026-12-31-wave2-secondary-workflows-and-live-refresh.md (strict file ownership, TDD RED->GREEN W2-U01..U06, full coalesced domain refreshers & Server-First write adapters incl. multi-line EXP- voucher & Pay Due, open PR to main).` |
| **Lane 3** *(Settings-Aware Pickers, Multi-Line BillDialog & Shared Dialog Polish)* | `wave2/lane3-settings-aware-pickers-and-polish` | `frontend/hisabiq-ui/src/components/common/MoneyAccountPicker.tsx`, `frontend/hisabiq-ui/src/components/pos/CheckoutPanel.tsx`, `frontend/hisabiq-ui/src/components/purchases/PurchasePaymentPanel.tsx`, `frontend/hisabiq-ui/src/components/purchases/BillDialog.tsx`, `frontend/hisabiq-ui/src/components/finance/FinancePaymentSplitEditor.tsx`, `frontend/hisabiq-ui/src/components/finance/ChequeDialogs.tsx`, `frontend/hisabiq-ui/src/pages/Reconciliation.tsx`, `tests/wave2-lane3-settings-aware-pickers.test.mjs` (new) | `Implement ONLY Wave 2 Lane 3 per docs/superpowers/plans/2026-12-31-wave2-secondary-workflows-and-live-refresh.md (strict file ownership, TDD RED->GREEN W2-U07..U12, consume enabledPaymentMethods/defaultBankId/defaultMobileId, multi-line BillDialog with optional Payee/Due & opt-in +Payment, post-dated cheque confirm, Reconciliation EN-only fix, open PR to main).` |

### 0.2 Stage B — Integration, Conservation Proof & Playwright QA (After Lanes 1–3 Merge to `main`)

| Lane | Branch (from updated `origin/main`) | Exclusive File Ownership | 1-Line Starter Command |
|---|---|---|---|
| **Lane 4** *(Page Wiring & Secondary Workflows)* | `wave2/lane4-pages-multileg-and-confirm-flows` | `frontend/hisabiq-ui/src/pages/Pos.tsx`, `frontend/hisabiq-ui/src/pages/Sales.tsx`, `frontend/hisabiq-ui/src/pages/Purchases.tsx`, `frontend/hisabiq-ui/src/pages/PurchaseEditor.tsx`, `frontend/hisabiq-ui/src/pages/Expenses.tsx`, `frontend/hisabiq-ui/src/pages/Finance.tsx`, `frontend/hisabiq-ui/src/pages/Parties.tsx`, `tests/wave2-lane4-secondary-workflows-contract.test.mjs` (new) | `Implement ONLY Wave 2 Lane 4 per docs/superpowers/plans/2026-12-31-wave2-secondary-workflows-and-live-refresh.md (after Lanes 1–3 merge; TDD RED->GREEN W2-U13..U18, wire multi-line Expense voucher + Due filter + Pay Due + edit/delete warnings, multi-leg Returns/Refunds, MFS fee auto-prefill, POS/Parties confirm dialogs & Sales KPI period label, open PR to main).` |
| **Lane 5** *(Conservation E2E, Playwright QA & Handoff)* | `wave2/lane5-e2e-conservation-and-playwright-qa` | `tests/integration/wave2-full-secondary-conservation-workerd.spec.mjs` (new), `qa/wave2-secondary-workflows-browser.spec.mjs` (new), `docs/reviews/wave2-ui-refine/REPORT.md` (new + compact PNGs), `PROJECT.md` | `Implement Wave 2 Lane 5 per docs/superpowers/plans/2026-12-31-wave2-secondary-workflows-and-live-refresh.md (run W2-E01 real-D1 conservation proof incl. 0045 Due Expense & Pay Due, W2-PW-01..07 Chromium 5-breakpoint Light/Dark EN/BN Playwright QA, attach report & screenshots, update PROJECT.md, open PR to main).` |

---

## 1. Verified Wave 2 Scope & Locked `/grill-me` Business Rules (32 Rules, Rounds 1–6)

### 1.1 Five Verified Gaps Targeted in Wave 2

1. **Complete Cross-Screen Domain Invalidation Bus (`shererp-live-store.ts`, `moneyAccountsStore.ts`, `CashSessionContext.tsx`):**
   - Wire single-flight coalesced domain refreshers for `bank`, `cash` (updating `CASH_DRAWER` balance + `CashSessionContext`), `sales`, `purchases`, `expenses`, `parties`, and `dashboard`, preserving last-known-good hydrated state on transient `500`/network errors, and triggering `invalidateSherErpDomains` on Expense create/edit/delete/`Pay Due` and Sales/Purchase Returns.
2. **Multi-Line Multi-Leg Due Expense Vouchers (`0045`), Multi-Leg Returns & Supplier Advance Split Refund Route:**
   - **Expenses (`0045_owner_expense_vouchers_due_and_payments.sql`):** Support single-line and multi-line `EXP-` vouchers in one `Add Expense` dialog, optional Payee (blank or free-text allowed), per-line optional partial/due amounts (`paid_paisa` + `due_paisa`), common multi-leg payment split + opt-in per-line `+ Payment` (`+`) button, `Pay Due` settlement (`POST /api/owner/expenses/pay-due`) and individual `Pay Due` void (`POST /api/owner/expenses/pay-due/void`), accrual P&L + Balance Sheet `expensePayable` + Payee Payable (ADR-007 gross non-netting), and atomic full reversal in `m03-owner-delete-engine.ts` (reversing both initial and linked `Pay Due` legs).
   - **Sales & Purchase Returns:** Multi-leg `payments[]` (`Cash + Bank + MFS`) across Sales Return (`Due-First` AND full refund modes) and Purchase Return (`Due-First` + split excess refund), reversing every prior Cash/Bank leg on edit/delete (`0`-paisa drift; no `LIMIT 1`), and requiring Cash Session only when cash leg > 0.
   - **Supplier & Customer Split Advance Refunds:** Mount `POST /api/owner/party-rules/supplier-advance-refund` in `m08-party-ledger-rules-routes.ts` (wiring `refundOwnerSupplierAdvance` with explicit Staff RBAC inside the handler) and wire split Customer & Supplier refunds end-to-end.
3. **Consume Round-Tripped Wave 1 Transaction Settings Across Live Transaction Screens:**
   - Filter payment methods by `enabledPaymentMethods` (`Cash` always ON; historical disabled methods preserved when editing existing records), auto-select `defaultBankId` / `defaultMobileId` (balance-free dropdown privacy preserved), auto-prefill editable `defaultMfsFeePercent` in `Finance.tsx` `TransferDialog`, enforce `requireCustomerForDue` & Staff `backdateDays` (UI hint + backend `403` block), and add interactive confirmation dialogs for `NON_CASH_OVERPAYMENT_CONFIRM_REQUIRED`, `CLOSED_SESSION_EDIT_REASON_REQUIRED`, and `EARLY_CHEQUE_CLEAR_CONFIRM_REQUIRED`.
4. **Duplicate-Phone Confirmed Role-Attach UI (`Parties.tsx` + `m03-owner-parties-routes.ts`):**
   - Pass through `409 PARTY_DUPLICATE_PHONE_EXISTS` (`{ existingPartyId, displayName, roles }`) and `confirmAttachToPartyId` (`200` on role attach) cleanly with zero silent auto-merge.
5. **Pre-Existing UI Polish Logged in Wave 1 Lane 5 QA (`docs/reviews/wave1-lane5-ui-refine/REPORT.md`):**
   - Dynamic Sales KPI period header (remove hardcoded `"Oct"`), English-only `Reconciliation.tsx` empty state (suppress `titleBn`), and remove duplicated Bangla subtitle under `"ক্রেতার কাছে পাওনা"` in `Parties.tsx`.

### 1.2 Locked Wave 2 Business Rules (Owner-Approved Across 6 `/grill-me` Rounds, Rules #1–#32)

#### A. Multi-Leg Expenses, Multi-Line Vouchers, Optional Payee & Due Expense (`0045`)
- **#1 (`1খ`) — Delete Engine Ownership:** Multi-leg Expense delete is handled directly inside `src/db/m03-owner-delete-engine.ts` (`POST /api/owner/delete-engine/expense`) so Recycle Bin / Delete Engine atomically reverses every Cash and Bank/MFS leg with `0`-paisa drift.
- **#2 (`2ক`) — Closed Cash Session Immutability:** Editing or deleting historical Cash expenses or returns NEVER mutates closed past Cash Sessions; cash reversals post to **today's Open Cash Session**.
- **#3 (`3ক`) — Inactive Bank Policy:** New entries hard-block Inactive/missing `BNK-` accounts (`409 ACTIVE_BANK_ACCOUNT_REQUIRED`). Historical edit/delete reversals post back to the original Inactive `BNK-` account and log `HISTORICAL_INACTIVE_BANK_REVERSAL` in `owner_audit_events`.
- **#6 (`6ক`) — Expense Idempotency:** `addOwnerExpense` supports `operationId` idempotency (`200 replayed` on duplicate submit) persisted cleanly on `owner_expenses.operation_id` (via `0045`, with pre-`0045` safe fallback).
- **#10 (`10খ`), #13 (`13খ`), #14 (`14ক`) — Due Expense & Accrual Accounting:** Expenses support partial or zero upfront payment (`paid_paisa < amount_paisa`, `due_paisa = amount_paisa - paid_paisa`) **with or without selecting a Payee**. Profit & Loss records the **full accrued expense amount**, Cash/Bank deducts **only paid legs**, and Balance Sheet surfaces total unpaid active expenses as **Expense Payable** (`liabilities.expensePayable`, keeping zero drift).
- **#11 (`11ক`) — Full Edit Freedom + Reversal Warning:** Multi-leg expenses allow full editing of payment methods, banks, amounts, items, and Payee in one atomic `db.batch()`, and the UI displays an explicit **warning before save** noting prior Cash/Bank legs will be reversed and re-posted.
- **#19 (`19ক`) — Cascading Voucher Delete + Individual `Pay Due` Void:** Deleting a parent `EXP-` voucher atomically reverses **both** initial payment legs and all active linked `Pay Due` settlement legs (with an explicit UI confirmation showing the linked `Pay Due` amount that will be reversed). Individual `Pay Due` settlements can also be voided independently (`POST /api/owner/expenses/pay-due/void`).
- **#24 (`24ক`)–#28 (`28ক`) — Optional Payee & ADR-007 Separation:**
  - Payee is strictly optional on both Paid and Due expenses (blank or free-text display name allowed; NEVER auto-creates a master Party/Payee row).
  - Due expenses linked to a registered Payee (`payee_id`) accrue into that Payee's `payablePaisa` ledger/balance; Due expenses without a `payee_id` appear in `Expenses → Due` filter and Balance Sheet `expensePayable` without creating synthetic parties.
  - Editing an expense to attach or change its `payee_id` immediately transfers its remaining due and payment history to the updated Payee (`0`-paisa drift).
  - Per ADR-007, `Customer` receivable and `Payee` payable on the same unified Party NEVER auto-net.
  - Every due expense row on `Expenses.tsx` (with or without Payee) exposes a direct **`Pay Due`** action supporting multi-leg payment splits.
- **#29 (`29ক+খ`), #30 (`30খ`), #31 (`31ক`), #32 (`32ক`) — Single & Multi-Line `EXP-` Voucher UX:**
  - `Add Expense` opens directly with 1 ready line (no separate single/multi tab). Clicking **`+ Add another expense`** adds lines (category, optional Payee, notes, amount) saved atomically as **one unified `EXP-` voucher** (`owner_expenses` header + `owner_expense_items` lines).
  - Each line defaults to 100% paid; toggling/entering partial `Paid` on a specific line marks only that line as Due, and the common payment split footer automatically matches the sum of paid amounts.
  - Common payment split is shown by default; per-line payment controls stay **hidden unless needed** — clicking a line's **`+ Payment` (`+`)** button reveals an optional per-line payment split override for that line.

#### B. Multi-Leg Returns, Advance Refunds, Cash Overdraft & Staff RBAC
- **#4 (`4ক+খ`) & #12 (`12ক`) — Sales Returns:** Supports both `Due-First` (reduces invoice due first, refunds remainder via multi-leg `payments[]` or Store Credit) **and** direct full multi-leg refund (`Cash + Bank + MFS`). Edit and Delete reverse **all** prior Cash and Bank/MFS legs (no `LIMIT 1`, `0`-paisa drift, `HISTORICAL_INACTIVE_BANK_REVERSAL` audit). Non-cash returns (`cashPaisa === 0`) succeed even when Cash Session is closed; cash leg > 0 requires an open Cash Session (`409 session-required`).
- **#5 (`5ক`) — Purchase Returns:** Supports multi-leg excess refund receipts (`Cash + Bank + MFS`) alongside `Due-First` supplier payable reduction, and reverses every Cash/Bank leg cleanly on Purchase Return delete (`0`-paisa drift).
- **#7 (`7ক`) — Supplier Advance Split Refund Route RBAC:** `POST /api/owner/party-rules/supplier-advance-refund` (wiring `refundOwnerSupplierAdvance`) allows Owner, Administrator, and Staff with `parties`/`suppliers` `add` permission enforced explicitly inside the route handler (`m04-staff-rbac-policy.ts` only prefixes `/api/owner/parties/*`); cross-shop or unauthorized Staff receives `403`.
- **#8 (`8ক`) — Cash Overdraft Guard:** On Cash Expense, `Pay Due`, and Sales Return cash refunds, regular Staff is hard-blocked at SQL trigger level (`403/409 INSUFFICIENT_CASH_DRAWER`). Owner / Administrator receives `409 CASH_OVERDRAFT_CONFIRM_REQUIRED` and may confirm (`confirmCashOverdraft: true`) to post with `allow_overdraft = 1` + `CASH_DRAWER_OVERDRAFT_OVERRIDE` audit log.
- **#9 (`9ক`) — Customer Split Advance Refund:** `POST /api/owner/customers/refund-advance` accepts any multi-leg `payments[]` (`Cash + Bank + MFS`) regardless of original advance channel while preserving single-leg backward compatibility, non-cash closed-session support, and Staff overdraft guards.
- **#21 (`21ক`) — Staff `backdateDays` Enforcement:** Owner/Admin can post any date (with Lock Date override reason when applicable). Regular Staff exceeding `backdateDays` sees a clear UI hint and is blocked server-side with `403 STAFF_BACKDATE_LIMIT_EXCEEDED`.

#### C. Settings Consumption, Confirmation Dialogs, Live Refresh & UI Polish
- **#15 (`15ক`) — `enabledPaymentMethods`:** Disabled methods are hidden on all new transaction pickers (`Cash` permanently ON), while historical records edited later retain their original disabled payment leg safely without data loss.
- **#16 (`16ক`) — Default Accounts & MFS Fee:** `defaultBankId` and `defaultMobileId` auto-select active accounts (with safe fallback if deactivated; 100% balance-free dropdowns). `Finance.tsx` `TransferDialog` auto-prefills editable MFS transfer fees via `computeDefaultMfsFee(amount, defaultMfsFeePercent)`.
- **#17 (`17ক`) & #18 (`18ক`) — Explicit Human Confirmation Dialogs:**
  - POS enforces `requireCustomerForDue` (walk-in full-paid still allowed), prompts on `NON_CASH_OVERPAYMENT_CONFIRM_REQUIRED` (Keep as Advance vs Confirm Cash Change), and prompts for mandatory reason on `CLOSED_SESSION_EDIT_REASON_REQUIRED`.
  - Cheques prompt explicitly on `EARLY_CHEQUE_CLEAR_CONFIRM_REQUIRED` before sending `confirmEarlyClear: true`.
  - Parties surface `409 PARTY_DUPLICATE_PHONE_EXISTS` (`{ existingPartyId, displayName, roles }`) and require explicit human confirmation (`confirmAttachToPartyId`, returning `200`, zero silent auto-merge).
- **#20 (`20ক`) — Resilient Coalesced Live Refresh:** `invalidateSherErpDomains` refreshes `bank`, `cash`, `sales`, `purchases`, `expenses`, `parties`, and `dashboard` in single-flight coalesced order without browser reload, retaining last-known-good state on transient `500`/network errors.
- **#23 (`23ক`) — Wave 1 QA UI Polish:** Dynamic Sales KPI period header (no hardcoded `"Oct"`), English-only `Reconciliation.tsx` empty state (suppress `titleBn`), and remove duplicate Bangla subtitle under `"ক্রেতার কাছে পাওনা"` in `Parties.tsx`.

### 1.3 Additive Shop D1 Migration `0045` Schema Contract (`staging-migrations/shop-owner-write/0045_owner_expense_vouchers_due_and_payments.sql`)

Strictly additive (zero table rebuilds; `0018_owner_expense_and_finance.sql` untouched; `owner_expenses.payment_method` stays in `('Cash','Bank')`; registered in `UPGRADE_SENTINEL_TABLES` in `src/provisioning/shop-pool-bootstrap.ts` with idempotent `ALTER TABLE ADD COLUMN` filtering):

1. **Additive columns on `owner_expenses`:**
   - `paid_paisa INTEGER` (NULL on pre-`0045` legacy rows → treated as `amount_paisa` = 100% paid for zero-drift backward compatibility; explicit integer `0..amount_paisa` on new/edited rows)
   - `due_paisa INTEGER NOT NULL DEFAULT 0 CHECK(due_paisa >= 0)` (`amount_paisa - COALESCE(paid_paisa, amount_paisa)`)
   - `operation_id TEXT` with `CREATE UNIQUE INDEX IF NOT EXISTS idx_owner_expenses_operation_id ON owner_expenses(operation_id) WHERE operation_id IS NOT NULL`
2. **New table `owner_expense_items` (`STRICT`):**
   - Stores every sub-line of a unified `EXP-` voucher (`item_id`, `expense_id`, `line_number`, `category_id`, `category_name`, `payee_id`, `payee_name`, `amount_paisa`, `paid_paisa`, `due_paisa`, `notes_text`, `payments_json`, `status`, `created_at_ms`, `updated_at_ms`).
   - Ensures category reports, Payee role ledgers, and partial per-line due tracking stay exact even when multiple categories/payees share one `EXP-` voucher.
3. **New table `owner_expense_payments` (`STRICT`):**
   - Stores every atomic Cash/Bank/MFS leg (`payment_id`, `expense_id`, `item_id`, `operation_id`, `phase IN ('Initial','DueSettlement')`, `payment_date`, `method`, `bank_account_id`, `amount_paisa`, `cash_entry_id`, `bank_entry_id`, `notes_text`, `status IN ('Active','Reversed')`, `actor_id`, `created_at_ms`, `reversed_at_ms`).
   - Powers `POST /api/owner/expenses/pay-due`, `POST /api/owner/expenses/pay-due/void`, full multi-leg edit deltas, and cascading `POST /api/owner/delete-engine/expense` reversal (`0`-paisa drift).

### 1.4 Explicitly Out of Scope (Reserved for Waves 3–5)

- **Wave 3:** Unified Party 7-Role live combined ledger/statement viewer (`fetchSherErpPartyCombinedLedger`), bulk Payee-tab `Pay Due`, full Finance Ledger hydration/edit/reverse, and Counter workspace unification.
- **Wave 4:** Vendors V2 live ledger hydration & FIFO lot parity, Installments split receipts, standalone Cheque Party ledger policy.
- **Wave 5:** General Ledger / Vouchers, Bank Statement CSV Import Reconciliation, and `FREE` tier custom feature list activation.
- **Strict Boundaries:** Zero edits to `legacy/source/**`, `wrangler.*.jsonc`, or `src/rpc/**`. Only Lane 1 creates `staging-migrations/shop-owner-write/0045_owner_expense_vouchers_due_and_payments.sql`. Preserve every frozen M13 backend runtime export and keep all M03 Run 2 D1 AST awaited-call checks passing (`0` violations).

---

## 2. Exhaustive 3-Tier Wave 2 Test Matrix (`40` Cases: `W2-U01..U18`, `W2-D01..D14`, `W2-E01`, `W2-PW-01..07`)

### 2.1 Tier 1 — Pure Unit, Store & UI Contracts (`18` Cases)

- **Lane 2 (`tests/wave2-lane2-domain-refresh-and-helpers.test.mjs`, `6` cases):**
  - `W2-U01`: Coalesced `invalidateSherErpDomains` refreshes `bank` and `cash`, updating live `CASH_DRAWER` balance in `moneyAccountsStore` and syncing `CashSessionContext` without reload.
  - `W2-U02`: Coalesced `invalidateSherErpDomains` refreshes `sales`, `purchases`, `expenses`, `parties`, and `dashboard` in single-flight order (concurrent bursts coalesce without out-of-order overwrites).
  - `W2-U03`: Transient `500`/network error during domain refresh retains last-known-good hydrated store data without wiping live `BNK-` accounts or `CASH_DRAWER`.
  - `W2-U04`: Server-First `persistSherErpExpense` & `persistSherErpExpensePayDue` forward multi-line `items[]`, optional Payee, per-line/common `payments[]` with explicit `BNK-` IDs, preserve structured `409` error `code`, and insert zero ghost rows on rejection.
  - `W2-U05`: Server-First `persistSherErpSalesReturn` & `persistSherErpPurchaseReturn` forward multi-leg `payments[]` and surface structured `409` codes (`ACTIVE_BANK_ACCOUNT_REQUIRED`, `INSUFFICIENT_CASH_DRAWER`, `session-required`).
  - `W2-U06`: `refundSherErpSupplierAdvance` & split `refundSherErpCustomerAdvance` route strictly by relationship (`Supplier` → `/api/owner/party-rules/supplier-advance-refund`, `Customer` → `/api/owner/customers/refund-advance`) with `payments[]`, resolved role `sourceIds`, and `operationId`.

- **Lane 3 (`tests/wave2-lane3-settings-aware-pickers.test.mjs`, `6` cases):**
  - `W2-U07`: `enabledPaymentMethods: ['Cash', 'Bank']` hides disabled methods (`Card`, `bKash`, `Nagad`) on new transactions across `CheckoutPanel`, `PurchasePaymentPanel`, `BillDialog`, `FinancePaymentSplitEditor`, and `MoneyAccountPicker`, keeps `Cash` permanently ON, and preserves historical disabled methods when editing an existing record.
  - `W2-U08`: `defaultBankId` auto-selects the matching active `BNK-` Bank account on Bank/Card pickers and gracefully falls back to first active Bank when deactivated or missing.
  - `W2-U09`: `defaultMobileId` auto-selects the matching active `BNK-` MFS account on Mobile Banking/bKash/Nagad pickers and gracefully falls back when deactivated or missing.
  - `W2-U10`: Dropdown option labels across all pickers remain 100% balance-free (no `৳`/figures), zero-matching-account methods stay disabled with `/app/finance` inline link, and `BillDialog.tsx` supports multi-line `EXP-` voucher entry with optional Payee, optional per-line Due, and opt-in `+ Payment` (`+`) per-line split override hidden by default.
  - `W2-U11`: `ChequeDialogs.tsx` surfaces explicit confirmation UX for post-dated cheques (`chequeDate > Dhaka today` / `EARLY_CHEQUE_CLEAR_CONFIRM_REQUIRED`) before sending `confirmEarlyClear: true`.
  - `W2-U12`: `Reconciliation.tsx` suppresses Bangla empty-state helper text (`titleBn`) when English-only language is selected.

- **Lane 4 (`tests/wave2-lane4-secondary-workflows-contract.test.mjs`, `6` cases):**
  - `W2-U13`: `Finance.tsx` `TransferDialog` auto-prefills editable MFS transfer fee via `computeDefaultMfsFee(amount, defaultMfsFeePercent)` (`1.85%` on `৳10,000` → `৳185`) and displays Staff `backdateDays` guardrail hint.
  - `W2-U14`: `Pos.tsx` enforces `requireCustomerForDue` when due > 0 (while allowing full-paid cash walk-in sales) and forwards `requireCustomerForDue: true` on checkout payload.
  - `W2-U15`: `Pos.tsx` renders explicit confirmation prompts for `NON_CASH_OVERPAYMENT_CONFIRM_REQUIRED` (Keep as Advance vs Confirm Cash Change) and `CLOSED_SESSION_EDIT_REASON_REQUIRED` (mandatory reason input).
  - `W2-U16`: `Parties.tsx` handles `PARTY_DUPLICATE_PHONE_EXISTS` (`409 { existingPartyId, displayName, roles }`) with explicit human confirmation (`confirmAttachToPartyId`, zero silent auto-merge) and removes duplicated Bangla subtitle under `"ক্রেতার কাছে পাওনা"`.
  - `W2-U17`: `Sales.tsx` & `Purchases.tsx` wire multi-leg `FinancePaymentSplitEditor` onto Sales Return refunds, Customer Credit refunds, and Purchase Return receipts, and `Sales.tsx` renders a dynamic KPI period label (zero hardcoded `"Oct"`).
  - `W2-U18`: `Expenses.tsx` wires Server-First multi-line `EXP-` voucher creation (optional Payee), Due filter + row-level `Pay Due`, explicit edit reversal warning and delete linked-`Pay Due` warning, and calls `invalidateSherErpDomains(['bank', 'cash', 'expenses', 'parties', 'dashboard'])` on create/edit/delete/`Pay Due`.

### 2.2 Tier 2 — Real-SQLite / Workerd D1 Integration (`15` Cases)

- **Lane 1 (`tests/integration/wave2-lane1-multileg-expenses-returns-workerd.spec.mjs`, `14` cases):**
  - `W2-D01`: Multi-leg `addOwnerExpense` (`Cash + Bank + MFS`, single-line and multi-line unified `EXP-` voucher with optional/blank Payee & opt-in per-line payment legs) posts exact integer paisa atomically to `owner_expenses`, `owner_expense_items`, `owner_expense_payments`, `owner_cash_book`, and each `owner_bank_book` account with `operationId` idempotency (`200 replayed`).
  - `W2-D02`: Multi-leg `addOwnerExpense` rejects missing/inactive `BNK-` leg (`409 ACTIVE_BANK_ACCOUNT_REQUIRED`), Staff SQL cash-overdraft (`403`/`409 INSUFFICIENT_CASH_DRAWER`), and Staff `backdateDays` violation (`403 STAFF_BACKDATE_LIMIT_EXCEEDED`) with zero partial writes; Owner/Admin overdraft prompts (`409 CASH_OVERDRAFT_CONFIRM_REQUIRED`) and succeeds when `confirmCashOverdraft: true` (`allow_overdraft = 1` + audit).
  - `W2-D03`: Multi-leg `updateOwnerExpense` & `deleteOwnerRecordByModule('expense')` (in `m03-owner-delete-engine.ts`) reverse all prior initial Cash/Bank/MFS legs cleanly — posting cash reversals to today's Open Cash Session without touching closed past sessions, logging `HISTORICAL_INACTIVE_BANK_REVERSAL` for deactivated banks, and posting exact net deltas with `0`-paisa drift.
  - `W2-D04`: Multi-leg Sales Return cash refund (`Cash + Bank/MFS`, both `Due-First` and direct full refund modes) posts atomically across `owner_cash_book` + `owner_bank_book` and rejects missing/inactive `BNK-` (`409 ACTIVE_BANK_ACCOUNT_REQUIRED`).
  - `W2-D05`: Pure non-cash Bank/MFS Sales Return (and Due-only Sales Return with cash leg = 0) succeeds when Cash Session is closed; Cash-touching return leg requires an open Cash Session (`409 session-required`).
  - `W2-D06`: Sales Return edit & delete reverse **every** multi-leg Cash/Bank/MFS posting (no `LIMIT 1`) with `0`-paisa drift (including historical inactive-bank audit and closed-session protection).
  - `W2-D07`: Multi-leg Purchase Return refund receipt (`Cash + Bank/MFS` alongside `Due-First` supplier payable reduction) posts atomically across `owner_cash_book` + `owner_bank_book` and reverses every leg cleanly on return delete.
  - `W2-D08`: Mounted `POST /api/owner/party-rules/supplier-advance-refund` executes atomic multi-leg Cash + Bank/MFS refund with `operationId` idempotency (`200 replayed`), explicit Staff RBAC checks (Owner/Admin or Staff with `parties`/`suppliers` `add`), and available-advance ceiling (`409`).
  - `W2-D09`: `POST /api/owner/customers/refund-advance` supports multi-leg `payments[]` (Cash + Bank/MFS) regardless of original advance channel while preserving single-leg backward compatibility and strict `BNK-` / Cash Session / Staff cash-overdraft guards.
  - `W2-D10`: `POST /api/owner/parties` returns `409 PARTY_DUPLICATE_PHONE_EXISTS` with `{ existingPartyId, displayName, roles }` and attaches requested roles cleanly (`200`) when `confirmAttachToPartyId` is supplied (zero silent auto-merge, ADR-007 gross non-netting preserved).
  - `W2-D11`: Multi-tenant SQL isolation & Staff RBAC enforcement across all new/updated Lane 1 routes (cross-shop token denied `403`, unauthorized Staff role denied `403`).
  - `W2-D12`: Due Expense (`0045`) with & without Payee — partial/zero upfront payment records full accrued amount in P&L, deducts only paid legs from Cash/Bank, surfaces exact `expensePayable` in Balance Sheet, accrues Payee `payablePaisa` ONLY for registered `payee_id` (zero synthetic parties, ADR-007 non-netting with Customer role), and transfers balances cleanly when editing Payee attachment.
  - `W2-D13`: `POST /api/owner/expenses/pay-due` & `POST /api/owner/expenses/pay-due/void` settle due expenses via multi-leg `Cash + Bank/MFS` with `operationId` idempotency, due ceiling (`409`), and exact individual `Pay Due` void reversal.
  - `W2-D14`: Cascading `EXP-` voucher delete (`deleteOwnerRecordByModule('expense')`) after subsequent `Pay Due` settlements atomically reverses BOTH initial and all active `Pay Due` Cash/Bank/MFS legs + clears remaining `due_paisa` with `0`-paisa drift (and `0045` idempotency check in `bootstrapPoolShopDatabase`).

- **Lane 5 (`tests/integration/wave2-full-secondary-conservation-workerd.spec.mjs`, `1` end-to-end case):**
  - `W2-E01`: Full secondary-workflow real-D1 conservation chain — Multi-line Due `EXP-` Voucher (with & without Payee) + Multi-leg `Pay Due` + Voucher Edit + Cascading Delete → Multi-leg Sales Return + Edit + Delete → Multi-leg Purchase Return + Delete → Supplier Split Advance Refund → Customer Split Advance Refund → Post-Dated Cheque Early Clear → MFS Transfer + `1.85%` Fee — asserting **`0`-paisa drift** across Cash Drawer, Bank/MFS balances, 7-role gross Party balances (ADR-007), Daybook (contra dedup + `BKE-FEE-*` preserved), Profit Report (accrual expense), Balance Sheet (`expensePayable` included), `PRAGMA quick_check = ok`, and `PRAGMA foreign_key_check = []`.

### 2.3 Tier 3 — Chromium Playwright Visual & Interactive QA (`7` Cases)

- **Lane 5 (`qa/wave2-secondary-workflows-browser.spec.mjs`, `7` cases):**
  - `W2-PW-01`: Live cross-screen refresh (`1440x900` & `390x844`, Light/Dark): submit multi-line/split Expense or Sales Return → navigate directly to Finance & Dashboard **without reload** → updated Cash Drawer & Bank totals reflect immediately (`0` console/page errors).
  - `W2-PW-02`: Transaction Settings consumption (`1440x900` & `320x740`, Light/Dark EN/BN): disabling `Card`/`bKash` in `Settings -> Money & accounts` hides them in POS & Expenses pickers (while preserving historical edit lines); `defaultBankId`/`defaultMobileId` pre-selected; `requireCustomerForDue` blocks walk-in due sale.
  - `W2-PW-03`: Finance MFS Transfer fee auto-prefill (`1.85%` editable) and Post-Dated Cheque `EARLY_CHEQUE_CLEAR_CONFIRM_REQUIRED` interactive confirmation (Light & Dark).
  - `W2-PW-04`: POS `NON_CASH_OVERPAYMENT_CONFIRM_REQUIRED` (Keep as Advance vs Confirm Cash Change) and `CLOSED_SESSION_EDIT_REASON_REQUIRED` interactive prompts (`1440x900` & `390x844`).
  - `W2-PW-05`: Parties duplicate-phone confirm role-attach dialog + non-duplicated Bangla subtitle (EN & BN, `390x844` & `1440x900`).
  - `W2-PW-06`: Multi-line `Add Expense` voucher UX (`+ Add another expense`, optional blank/free-text Payee, per-line partial Due, hidden-by-default `+ Payment` per-line split, row-level `Pay Due`, edit reversal warning, and delete linked-`Pay Due` warning across `390x844` & `1440x900`, Light/Dark, EN/BN).
  - `W2-PW-07`: 5-breakpoint visual sweep (`320x740`, `390x844`, `768x1024`, `1024x768`, `1440x900`, Light/Dark, EN/BN) verifying multi-leg Return/Expense dialogs, dynamic Sales KPI period header, English-only Reconciliation empty state, `0px` horizontal overflow, and `0` dropdown balance leaks.

---

## 3. Mandatory Verification, Release & Stage C Cutover Gates

1. **Superpowers TDD:** Commit/record `RED` failing tests first, then implement minimal KISS changes to turn `GREEN`.
2. **Full Local & CI Gates (Per PR):**
   - `npm run typecheck:worker` (`0` errors)
   - `node scripts/audit-m03-run2-acceptance.mjs --check` (`0` violations)
   - `npm run verify:source` (`84/84` frozen GAS source files intact)
   - `npm run docs:check` (`Project documentation links OK`)
   - `npm run build:hisabiq-ui` (clean Vite build)
   - `TZ=UTC npm test` (100% pass, `0` failed, `0` skipped) + all new `tests/integration/wave2-*.spec.mjs`
   - 100% exact-head GitHub Actions CI green before squash-merge.
3. **Playwright Visual QA & `/ui-refine-skill` Disclosure (`AGENTS.md` §1):** Lane 5 attaches before/after screenshots across `320px`, `390px`, `768px`, `1024px`, and `1440px` (Light/Dark, EN/BN) in `docs/reviews/wave2-ui-refine/REPORT.md` and explicitly discloses whether `/ui-refine-skill` was executed or unavailable in the environment.
4. **Stage C Remote D1 Cutover Gate (`0045`):** After Lane 5 merges to `main`, obtain explicit owner authorization, capture pre-migration Cloudflare D1 Time Travel bookmarks + encrypted backup hashes across `shererp-shop-001`, `hisabiq-shop-pool-01`, and `hisabiq-shop-pool-02`, apply `0045_owner_expense_vouchers_due_and_payments.sql`, capture post-migration bookmarks, and record smoke checks in `PROJECT.md`.
