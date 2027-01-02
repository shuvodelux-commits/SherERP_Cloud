# Wave 3 Master Plan: Unified Party 7-Role Combined Ledger & Statements, Payee Bulk `Pay Due`, Full Finance Ledger (`0046`) Edit/Reverse & Live Counter Cockpit

- **Date:** 2027-01-02
- **Audited Base SHA:** `a8a57ecbd861c7282186efcbb50c32b8890cc506` (`main`, post-Wave 2 Lanes 1–5 PRs `#1285`, `#1287`–`#1291` and Stage C remote Shop D1 `0045` cutover & handoff PR `#1292`)
- **Owner Approval Status:** Approved after **5 interactive Bangla `/grill-me` rounds (25 locked business rules: `1A–5A`, `6B`, `7A–10A`, `11B`, `12B`, `13A–25A`)** on 2027-01-02 covering Unified Party 7-Role Combined Ledger & A4/Thermal Statements, Payee Bulk `Pay Due`, Full Finance Ledger multi-leg/edit/reverse (`0046`), Control D1 Wave 3 feature keys (`0026`), Counter Daily Cash-Desk Cockpit, Staff RBAC, and SaaS Plan Gating.
- **D1 Migration Requirement:** **1 strictly additive Shop D1 migration (`staging-migrations/shop-owner-write/0046_owner_finance_multileg_and_reversal.sql`) + 1 strictly additive Control D1 migration (`staging-migrations/platform-onboarding/0026_control_wave3_finance_counter_features.sql`)**. Remote production D1 cutover of both `0046` and `0026` is **strictly deferred to Stage C** after Lane 5 merges, with explicit owner approval, `chmod 600` local SQL backups + SHA-256 hashes, local `:memory:` SQLite dry-run rehearsal, and pre/post Cloudflare D1 Time Travel bookmarks.
- **Governance:** Follow `AGENTS.md`, `docs/PARALLEL_EXECUTION.md`, and `docs/architecture/ADR-007-unified-party-relationships.md` strictly. One scoped branch + PR per lane against `main`; Superpowers TDD (`RED` → minimal `GREEN`); real `workerd`/SQLite D1 tests; Chromium Playwright visual QA (`320px`, `390px`, `768px`, `1024px`, `1440px`, light/dark, EN/BN).
- **Predecessor Plans:**
  - `docs/superpowers/plans/2026-12-30-wave1-money-accounts-interconnection-and-packages.md` (§1.2–1.3 Whole-ERP 5-Wave Roadmap)
  - `docs/superpowers/plans/2026-12-31-wave2-secondary-workflows-and-live-refresh.md` (§1.4 Wave 3 Carryover)

---

## 0. Parallel 5-Lane Execution Playbook (Stage A Parallel → Stage B Integration → Stage C Remote D1 Cutover)

> **Mandatory Parallel & File-Ownership Guardrails (`AGENTS.md` / `docs/PARALLEL_EXECUTION.md`):**
> 1. **Zero shared-file collisions:** Stage A **Lanes 1, 2, and 3** have **strictly non-overlapping file ownership** so all 3 can execute simultaneously as soon as this plan PR merges to `main`. Never edit files belonging to another lane.
> 2. **GitHub remains canonical:** Every lane cuts a fresh branch from latest `origin/main`, runs local gates (`npm run typecheck:worker`, `node scripts/audit-m03-run2-acceptance.mjs --check`, `npm run verify:source`, `npm run docs:check`, `npm run build:hisabiq-ui`, and full `TZ=UTC npm test`), opens a template-compliant PR against `main`, and waits for 100% exact-head GitHub Actions CI green before squash-merge.
> 3. **Zero remote mutations in Wave 3 PRs:** Never edit `legacy/source/**`, `wrangler.*.jsonc`, or `src/rpc/**`, and never execute remote D1 writes or manual Worker deploys in Lanes 1–5 PRs. Only **Lane 1** creates the additive Shop D1 migration `staging-migrations/shop-owner-write/0046_owner_finance_multileg_and_reversal.sql` and Control D1 migration `staging-migrations/platform-onboarding/0026_control_wave3_finance_counter_features.sql` (plus registers `0026` in `scripts/portable-account-config.mjs`; local/CI tested only, remote apply deferred to owner-approved Stage C).
> 4. **Stage A Parallel Build Decoupling (Lane 2 ↔ Lane 3):** Because Lane 3 runs in parallel with Lane 2, Lane 3 components MUST remain **pure prop-driven UI** with **zero imports from Lane 2's unmerged `wave3WorkflowHelpers.ts` or newly added `shererp-live-store.ts` exports**. Lane 4 (Stage B) connects Lane 2 store adapters/helpers to Lane 3 dialogs after Lanes 1–3 merge to `main`.

### 0.1 Stage A — Run Lanes 1, 2, and 3 in PARALLEL After This Plan PR Merges (Zero File Overlap)

| Lane | Branch (from `origin/main`) | Exclusive File Ownership (DO NOT edit outside this list) | 1-Line Starter Command |
|---|---|---|---|
| **Lane 1** *(Backend, Migrations `0046` & `0026`, Finance Edit/Reverse, Bulk Payee `Pay Due`, Combined Ledger & RBAC)* | `wave3/lane1-finance-0046-bulk-payee-and-ledger` | `staging-migrations/shop-owner-write/0046_owner_finance_multileg_and_reversal.sql` (new), `staging-migrations/platform-onboarding/0026_control_wave3_finance_counter_features.sql` (new), `scripts/portable-account-config.mjs`, `src/provisioning/shop-pool-bootstrap.ts`, `src/db/m03-owner-expense-finance.ts`, `src/modules/m08-owner-expense-finance-routes.ts`, `src/db/m03-owner-parties-read.ts`, `src/db/m08-party-ledger-rules-engine.ts`, `src/modules/m08-party-ledger-rules-routes.ts`, `src/modules/balance-sheet-report-read.ts`, `src/db/m03-owner-analytics-snapshot.ts`, `src/modules/m09-owner-analytics-routes.ts`, `src/auth/m04-staff-rbac-policy.ts`, `src/modules/m14-subscription-guard.ts`, `tests/integration/wave3-lane1-finance-payee-ledger-workerd.spec.mjs` (new) | `Implement ONLY Wave 3 Lane 1 per docs/superpowers/plans/2027-01-02-wave3-party-ledger-finance-and-counter.md (strict file ownership, Shop 0046 + Control 0026 + portable-account-config.mjs, TDD RED->GREEN W3-D01..D17, preserve all frozen M13 exports & Run 2 D1 AST audit, open PR to main).` |
| **Lane 2** *(Live Store Adapters, Hydrators & Wave 3 Workflow Helpers)* | `wave3/lane2-live-store-finance-party-adapters` | `frontend/hisabiq-ui/src/integration/shererp-live-store.ts`, `frontend/hisabiq-ui/src/utils/wave3WorkflowHelpers.ts` (new), `tests/wave3-lane2-store-and-helpers.test.mjs` (new) | `Implement ONLY Wave 3 Lane 2 per docs/superpowers/plans/2027-01-02-wave3-party-ledger-finance-and-counter.md (strict file ownership, TDD RED->GREEN W3-U01..U06, extend existing fetchSherErpPartyCombinedLedger/fetchSherErpPartyStatement without duplicating exports, Finance ledger hydration + Server-First create/update/reverse adapters, Bulk Payee Pay Due adapters, A4/Thermal statement formatters, open PR to main).` |
| **Lane 3** *(Party Statement A4/Thermal, Payee Bulk `Pay Due` & Finance Dialogs)* | `wave3/lane3-party-statement-and-finance-dialogs` | `frontend/hisabiq-ui/src/components/parties/PartyStatementDialog.tsx`, `frontend/hisabiq-ui/src/components/parties/PartyFinanceDialog.tsx`, `frontend/hisabiq-ui/src/components/parties/PartyPayeeBulkPayDueDialog.tsx` (new), `frontend/hisabiq-ui/src/components/parties/PartyDetail.tsx`, `frontend/hisabiq-ui/src/components/parties/PartyDetailResponsive.tsx`, `frontend/hisabiq-ui/src/components/finance/FinanceRecordDialogs.tsx`, `tests/wave3-lane3-party-and-finance-dialogs.test.mjs` (new) | `Implement ONLY Wave 3 Lane 3 per docs/superpowers/plans/2027-01-02-wave3-party-ledger-finance-and-counter.md (strict file ownership, pure prop-driven UI with zero imports from unmerged Lane 2 files, reuse printing/printDocument.ts printElement for A4/58mm/80mm, TDD RED->GREEN W3-U07..U12, role-separated tabs + All Activity + Show Cancelled toggle, Payee Bulk Pay Due FIFO/manual dialog, Finance multi-leg edit/reverse/overpayment confirm dialogs, open PR to main).` |

### 0.2 Stage B — Integration, Conservation Proof & Playwright QA (After Lanes 1–3 Merge to `main`)

| Lane | Branch (from updated `origin/main`) | Exclusive File Ownership | 1-Line Starter Command |
|---|---|---|---|
| **Lane 4** *(Pages Wiring & Unified Live Counter Cockpit)* | `wave3/lane4-parties-finance-and-counter-cockpit` | `frontend/hisabiq-ui/src/pages/Parties.tsx`, `frontend/hisabiq-ui/src/pages/Finance.tsx`, `frontend/hisabiq-ui/src/components/finance/CounterWorkspace.tsx`, `tests/wave3-lane4-counter-and-pages-contract.test.mjs` (new) | `Implement ONLY Wave 3 Lane 4 per docs/superpowers/plans/2027-01-02-wave3-party-ledger-finance-and-counter.md (after Lanes 1–3 merge; keep legacy ConnectedCounterReadWorkspace.tsx & ConnectedCounterSinglePayment.tsx untouched; TDD RED->GREEN W3-U13..U18, wire live Combined Ledger + Server-First onRecordFinance + Payee Bulk Pay Due in Parties.tsx, live Finance ledger edit/reverse in Finance.tsx, and live Server-First CounterWorkspace Cockpit with 5 in-page modals + Mini Daybook feed, open PR to main).` |
| **Lane 5** *(Conservation E2E, Playwright QA & Handoff)* | `wave3/lane5-e2e-conservation-and-playwright-qa` | `tests/integration/wave3-full-party-finance-conservation-workerd.spec.mjs` (new), `qa/wave3-party-finance-counter-browser.spec.mjs` (new), `docs/reviews/wave3-ui-refine/REPORT.md` (new + compact PNGs), `PROJECT.md` | `Implement Wave 3 Lane 5 per docs/superpowers/plans/2027-01-02-wave3-party-ledger-finance-and-counter.md (run W3-E01 real-D1 0001..0046 conservation proof + Control 0026 check, W3-PW-01..08 Chromium 5-breakpoint Light/Dark EN/BN Playwright QA, attach report & screenshots, update PROJECT.md, open PR to main).` |

---

## 1. Verified Wave 3 Scope & Locked `/grill-me` Business Rules (25 Rules, Rounds 1–5)

### 1.1 Four Verified Gaps Targeted in Wave 3

1. **Unified Party 7-Role Live Combined Ledger & A4/Thermal Statement Viewer (`Parties.tsx`, `PartyDetail*.tsx`, `PartyStatementDialog.tsx`, `m03-owner-parties-read.ts`, `m08-party-ledger-rules-engine.ts`):**
   - Wire `fetchSherErpPartyCombinedLedger` (`POST /api/owner/parties/:partyId/combined-ledger`) into `Parties.tsx` and `PartyDetail` / `PartyDetailResponsive`, replacing synthesized `OPEN-ROLE` preview rows with real chronological D1 ledger entries across all 7 ADR-007 roles (`Customer`, `Supplier`, `Vendor`, `Owner`, `Lender`, `Borrower`, `Payee`), including `0045` Due Expenses & `Pay Due` settlements on the `Payee` role.
   - Replace `Parties.tsx` `onRecordFinance` preview-only dispatch with a real Server-First adapter (`POST /api/owner/finance/transactions`).
2. **Payee Bulk `Pay Due` Settlement & Dual-Granularity Void (`PartyPayeeBulkPayDueDialog.tsx`, `m03-owner-expense-finance.ts`, `m08-owner-expense-finance-routes.ts`):**
   - From a registered `Payee`'s detail tab, list all open `due_paisa > 0` `EXP-` vouchers and settle multiple vouchers in one atomic multi-leg (`Cash + Bank + MFS`) bulk settlement (`settlement_id`), defaulting to FIFO oldest-first with optional manual checkbox selection, supporting both whole-settlement void (`settlement_id`) and single-voucher leg void (`payment_id`).
3. **Full Finance Ledger (`Capital`, `Owner Drawing`, `Loan Taken`, `Loan Given`, `Loan Repayment`) Lifecycle & Migration `0046` (`Finance.tsx`, `FinanceRecordDialogs.tsx`, `m03-owner-expense-finance.ts`, `m08-owner-expense-finance-routes.ts`, `balance-sheet-report-read.ts`):**
   - Hydrate `Finance.tsx` from `POST /api/owner/finance/ledger` (eliminating hardcoded `[]` transactions and raw `{ ...added }` writes).
   - Add multi-leg `payments[]` + `operation_id` idempotency via additive Shop D1 migration `0046`, plus dedicated `POST /api/owner/finance/transactions/update` (full atomic edit with reversal warning) and `POST /api/owner/finance/transactions/reverse` endpoints with exact `0`-paisa drift and Balance Sheet loan-overpayment / owner-advance reclassification.
4. **Unified Live Counter Daily Cash-Desk Cockpit (`Finance.tsx`, `CounterWorkspace.tsx`):**
   - Upgrade live `mode === 'shererp'` `CounterWorkspace.tsx` (rendered via `Finance.tsx` → `<FinancePreview counterOnly />`) into a 100% live Server-First Daily Cash-Desk Cockpit with today's Cash Session summary, 5 in-page quick-action modals, and a live Mini Daybook Feed (`All` / `Cash` / `Bank & MFS`) obeying Staff RBAC (`m09-owner-analytics-routes.ts`) and 7-domain invalidation. Keep legacy `mode === 'connected'` MOD-006 read-only components (`ConnectedCounterReadWorkspace.tsx`, `ConnectedCounterSinglePayment.tsx`) untouched per KISS.

### 1.2 Locked Wave 3 Business Rules (Owner-Approved Across 5 `/grill-me` Rounds, Rules #1–#25)

#### A. Unified Party 7-Role Combined Ledger & Statements
- **#1 (`1A`) — Role-Separated Tabs + Optional `All Activity` Timeline:** Party detail opens on **role-separated tabs** (each active role has its own dedicated tab and independent running balance per ADR-007) plus an optional **`All Activity (Timeline)`** tab showing chronological activity across roles with **zero cross-role net balance**.
- **#2 (`2A`) — Popup-Free A4 & Thermal Party Statements:** Support date-range filtering (`fromDate`–`toDate`), pre-period **Opening Balance**, period debits/credits, and **Closing Balance** per role, printable via our existing popup-free print pipeline (`printing/printDocument.ts::printElement`) in both **A4** and **58mm/80mm thermal** formats.
- **#13 (`13A`) — Active-Only Default + `Show Cancelled / Reversed` Toggle:** On-screen party ledgers default to **Active** entries only (clean running balances) with a top **`Show Cancelled / Reversed`** toggle that reveals cancelled/reversed rows with strikethrough and `৳0` balance effect. Printed statements (A4 and thermal) **always** print Active entries only.
- **#17 (`17A`) — A4 Full Table vs. Compact 58mm/80mm Thermal Layout:**
  - **A4:** Shop header/footer, party metadata, role badge, date range, Opening Balance, full table (`Date | Ref | Details | Debit | Credit | Balance`), and Closing Balance in active UI language (`EN`/`BN`).
  - **58mm/80mm Thermal:** Compact header (shop name, party & role, date range), **Opening**, condensed line list (`Date · Ref · +/-Amount`), and **Closing Balance**.
- **#19 (`19A`) — Strict Role-Gated `Record Capital / Loan`:** `Record Capital / Loan` is shown ONLY on parties that already hold an `Owner`, `Lender`, or `Borrower` role; other parties show a clear **`+ Add Role`** button in the header (zero silent role creation).

#### B. Payee Bulk `Pay Due` Settlement
- **#3 (`3A`) — Default FIFO + Optional Manual Selection:** Bulk `Pay Due` from a registered `Payee` tab defaults to **FIFO (oldest unpaid `EXP-` voucher first)** auto-allocation for the entered lump sum, while allowing users to manually toggle/adjust specific voucher checkboxes; each settled voucher posts linked `owner_expense_payments` (`phase = 'DueSettlement'`) sharing one `settlement_id`.
- **#12 (`12B`) — Dual-Granularity Atomic Void:** Users can void **either** the entire Bulk Settlement (`settlement_id`, reversing all linked voucher allocations and Cash/Bank legs together) **or** an individual voucher payment leg (`payment_id`) atomically with `0`-paisa drift.

#### C. Finance Ledger (`Capital`, `Drawing`, `Loans`) & Migration `0046`
- **#4 (`4A`) — Additive Migration `0046` for Multi-Leg & Idempotency:** Add `staging-migrations/shop-owner-write/0046_owner_finance_multileg_and_reversal.sql` enabling multi-leg `payments[]` (`Cash + Bank + MFS`) and `operation_id` idempotency (`200 replayed` on duplicate submit) on Finance transactions.
- **#5 (`5A`) — Full Atomic Edit + Separate Reverse/Void:** Finance entries support full atomic editing (amount, date, party, payment legs) with a pre-save reversal warning, plus a separate **Reverse/Void** button — preserving closed Cash Sessions and posting net cash deltas to today's Open Cash Session with `0`-paisa drift.
- **#6 (`6B`) — Principal-Only Loan Repayments (KISS):** Wave 3 Loan Repayments track **Principal only**; any loan interest or bank charge continues to be logged as a regular Expense or `Interest Received` entry.
- **#7 (`7A`) — Multi-Owner / Partner Support with Single-Owner Auto-Select:** Support multiple `Owner` / Partner parties (`FINP-` / `Owner` role) for `Capital` and `Owner Drawing`, automatically pre-selecting the sole `Owner` when a shop has only 1 active Owner (zero extra clicks).
- **#11 (`11B`) — Loan Overpayment Confirmation Gate:** When a Loan Repayment exceeds current outstanding principal, the backend returns `409 LOAN_OVERPAYMENT_CONFIRM_REQUIRED` (showing excess amount); upon explicit Owner confirmation (`confirmLoanOverpayment: true`), the transaction posts with an audit log entry (`LOAN_OVERPAYMENT_CONFIRMED`).
- **#14 (`14A`) — 100% Wave 1/2 Financial Guard Parity:**
  - New Finance entries hard-block Inactive/missing `BNK-` accounts (`409 ACTIVE_BANK_ACCOUNT_REQUIRED`); historical Edit/Reverse posts back to the original Inactive `BNK-` account and logs `HISTORICAL_INACTIVE_BANK_REVERSAL`.
  - Closed Cash Sessions are never mutated; historical cash Edit/Reverse posts its cash delta to today's Open Cash Session.
  - Cash outflow overdraft (`Owner Drawing`, `Loan Given`, `Loan Repayment`) prompts Owner/Admin (`409 CASH_OVERDRAFT_CONFIRM_REQUIRED` → `confirmCashOverdraft: true`) and hard-blocks Staff at SQL trigger level (`403/409`).
  - Pure non-cash (`Bank`/`MFS`) Finance entries succeed even when no Cash Session is open.
- **#16 (`16A`) — Dedicated Finance Update & Reverse Routes:** Mount dedicated `POST /api/owner/finance/transactions/update` and `POST /api/owner/finance/transactions/reverse` endpoints (logging to `owner_audit_events` and visible via the `Show Cancelled / Reversed` toggle; not routed through Delete Engine).
- **#18 (`18A`) — Balance Sheet Reclassification of Overpaid Loans:** When an Owner-confirmed loan overpayment (`11B`) creates a negative loan balance, `balance-sheet-report-read.ts` automatically reclassifies negative `Loan Taken` (`lenderCredit`) into **Assets (`Loan Receivable / Overpaid Loan`)** and negative `Loan Given` (`borrowerCredit`) into **Liabilities (`Loan Payable / Overpaid Loan`)** so Balance Sheet sections stay non-negative with exact `0`-paisa drift.

#### D. Counter Cockpit, Staff RBAC & SaaS Plan Gating
- **#8 (`8A`) — Unified Live Server-First Counter Cockpit:** `Finance → Counter` becomes a 100% live Server-First Daily Cash-Desk Cockpit showing today's Cash Session summary and 5 one-click actions (*Receive from Customer*, *Pay Supplier*, *Quick Expense*, *Cash↔Bank Transfer*, *Finance Entry*) with 7-domain live invalidation.
- **#9 (`9A`) — Strict Finance Staff RBAC:** Viewing, creating, editing, or reversing `Capital`, `Owner Drawing`, and `Loan` entries is **Owner / Administrator-only by default (`403` for Staff unless explicitly granted `finance` permission)**; Staff can still view `Customer` / `Supplier` ledgers & statements per their `parties` permission.
- **#10 (`10A`) — Dynamic 4-Plan SaaS Gating (`saas_plans.features_json`):**
  - **`COUNTER`:** Single-role Customer/Supplier live ledger + A4/thermal statement print + basic Owner Capital/Drawing.
  - **`PRO`:** `COUNTER` + full **Finance Loans** (`finance.loans`, multi-leg Edit/Reverse) + **Payee Bulk `Pay Due`** (`expenses.bulk_pay_due`) + live **Counter Cockpit** (`counter.cockpit`).
  - **`PLUS`:** `PRO` + **7-Role Unified Combined Ledger** (`parties.unified_7role` — `All Activity` Timeline & multi-role statements).
- **#15 (`15A`) — In-Page Counter Modals & Closed-Session Banner:** All 5 Counter Cockpit buttons open modals **in-place** (zero page switches). When no Cash Session is open, Counter displays a top **"Open Cash Session"** banner while keeping all non-cash (`Bank`/`MFS`) actions usable.
- **#20 (`20A`) — Live Mini Daybook Feed in Counter:** Below the Counter summary & action buttons, render today's **Mini Daybook Feed** (`All` / `Cash` / `Bank & MFS` filter tabs) updating in real time — automatically hiding `Capital / Drawing / Loan` rows from unauthorized Staff per Rule `#9`.

#### E. Round 5 Tightening Decisions (Owner-Approved Rules #21–#25)
- **#21 (`21A`) — Granular Control D1 Feature Keys (`0026`):** Add additive idempotent Control D1 migration `staging-migrations/platform-onboarding/0026_control_wave3_finance_counter_features.sql` creating sentinel table `saas_plan_feature_catalog` (`STRICT`) and idempotently appending `'finance.loans'`, `'expenses.bulk_pay_due'`, and `'counter.cockpit'` to `PRO` and `PLUS` `saas_plans.features_json` via SQLite `json_each` checks (preserving any custom admin toggles), while reusing existing `0025` key `'parties.unified_7role'` on `PLUS`. Register `0026` in `CONTROL_D1_MIGRATIONS` (`scripts/portable-account-config.mjs`) with sentinel `table: 'saas_plan_feature_catalog'` so `setup-cloudflare-account.mjs` and `portable-account-bootstrap.test.mjs` pass 100% on double-apply.
- **#22 (`22A`) — Full `lockDate` & `backdateDays` Parity on Finance & Bulk Payee `Pay Due`:** Reuse Wave 1 guardrails (`POSTING_LOCK_DATE_KEY` from `src/db/m06-sales-guardrails.ts` and `backdateDays` from `src/db/m03-owner-expense-finance.ts`): Staff blocked on/before `lockDate` (`403 LOCK_DATE_BLOCKED`, even with `overrideLockDate: true`) and past `backdateDays` (`403 STAFF_BACKDATE_LIMIT_EXCEEDED`); Owner receives `409 LOCK_DATE_WARNING` unless `overrideLockDate: true` (logging `LOCK_DATE_OVERRIDE` to `owner_audit_events`), and provides `backdateReason` when backdating.
- **#23 (`23A`) — Owner-Only Audited Historical Opening Finance Edit/Reverse:** Historical opening Finance rows (`'Opening Owner Capital'`, `'Opening Loan'`, `'Opening Borrower Loan'`, `isOpening: true`, zero Cash/Bank legs) may be edited or reversed via Finance `/update` & `/reverse` strictly by Owner/Administrator with a mandatory non-empty `reason` (≥ 3 chars) logged to `owner_audit_events`, with zero Cash/Bank mutations; Staff hard-denied `403`.
- **#24 (`24A`) — Per-Payment-Leg (`payment_id`) & Whole-Settlement (`settlement_id`) Dual Void + Deterministic Slicing:** Bulk Payee `Pay Due` slices multi-leg `payments[]` deterministically across FIFO/selected vouchers so every `owner_expense_payments` row maps one exact `(expense_id, payment_id, settlement_id, method, bank_account_id, amount_paisa)` and attaches raw `operation_id` ONLY on leg `#0` (honoring `0045` `UNIQUE INDEX idx_owner_expense_payments_operation_id`). Users can void either an individual leg (`payment_id`) or the full settlement (`settlement_id`) atomically with `0`-paisa drift.
- **#25 (`25A`) — Balance Sheet Zero-Negative-Section (`ownerAdvance` + Overpaid Loans) with M09 GAS Parity:** Extend `projectBalanceSheetReport` (`src/modules/balance-sheet-report-read.ts`) using Wave 2's opt-in conditional presence pattern (zero regression to frozen GAS snapshots in `tests/m09-balance-sheet-report-read.test.mjs`). When `financeSummary` carries positive `borrowerReceivable`, `lenderCredit`, `ownerAdvance`, or `borrowerCredit`, surface them cleanly under Assets (`loanReceivable`, `overpaidLoanReceivable`, `ownerDrawingAdvance`) and Liabilities (`overpaidLoanPayable`) with zero negative sections.

### 1.3 Additive D1 Schema Contracts (Shop `0046` + Control `0026`)

#### 1.3.1 Additive Shop D1 Migration `0046` (`staging-migrations/shop-owner-write/0046_owner_finance_multileg_and_reversal.sql`)

Strictly additive (`0018_owner_expense_and_finance.sql` untouched; registered in `UPGRADE_SENTINEL_TABLES` in `src/provisioning/shop-pool-bootstrap.ts` with idempotent `ALTER TABLE ADD COLUMN` filtering):

1. **Additive columns on `owner_finance_transactions`:**
   - `operation_id TEXT CHECK(operation_id IS NULL OR length(operation_id) BETWEEN 8 AND 64)` + `CREATE UNIQUE INDEX IF NOT EXISTS idx_owner_finance_tx_operation_id ON owner_finance_transactions(operation_id) WHERE operation_id IS NOT NULL`
   - `payments_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(payments_json))`
   - `reversed_at_ms INTEGER NOT NULL DEFAULT 0 CHECK(reversed_at_ms >= 0)`
   - `reversal_reason TEXT NOT NULL DEFAULT ''`
2. **Existing `0018` CHECK Constraint Rules (Critical):**
   - `owner_finance_transactions.status` is `CHECK(status IN ('Active','Cancelled'))` (**NEVER `'Reversed'`**). Therefore reversal MUST set `owner_finance_transactions.status = 'Cancelled'`, `reversed_at_ms = now`, `reversal_reason = reason`, while child `owner_finance_payments.status = 'Reversed'`.
   - `owner_finance_transactions.payment_method` is `CHECK(payment_method IN ('Cash','Bank'))`; store `'Bank'` on the parent row if any non-cash leg exists, else `'Cash'`.
3. **New `STRICT` table `owner_finance_payments`:**
   - Columns: `sequence INTEGER PRIMARY KEY AUTOINCREMENT`, `payment_id TEXT NOT NULL UNIQUE CHECK(length(payment_id) BETWEEN 8 AND 40)`, `finance_id TEXT NOT NULL REFERENCES owner_finance_transactions(finance_id) ON DELETE RESTRICT`, `operation_id TEXT`, `payment_date TEXT NOT NULL CHECK(length(payment_date) = 10)`, `method TEXT NOT NULL CHECK(length(trim(method)) > 0)`, `bank_account_id TEXT NOT NULL DEFAULT ''`, `amount_paisa INTEGER NOT NULL CHECK(amount_paisa BETWEEN 1 AND 1000000000000)`, `cash_entry_id TEXT NOT NULL DEFAULT ''`, `bank_entry_id TEXT NOT NULL DEFAULT ''`, `notes_text TEXT NOT NULL DEFAULT ''`, `status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Reversed'))`, `actor_id TEXT NOT NULL DEFAULT ''`, `created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)`, `reversed_at_ms INTEGER NOT NULL DEFAULT 0 CHECK(reversed_at_ms >= 0)`.
   - Indexes: `idx_owner_finance_payments_finance(finance_id, status, sequence)` and `idx_owner_finance_payments_operation_id(operation_id) WHERE operation_id IS NOT NULL`.
   - Pre-`0046` legacy `owner_finance_transactions` rows without `owner_finance_payments` entries remain 100% readable and reversible via backward-compatible single-leg fallback using parent `(payment_method, bank_account_id, amount_paisa)` matching `owner_cash_book` (`source_module='Finance', source_id=finance_id`) and `owner_bank_book` (`entry_type='Finance', reference_text=finance_id`).

#### 1.3.2 Additive Control D1 Migration `0026` (`staging-migrations/platform-onboarding/0026_control_wave3_finance_counter_features.sql`)

Strictly additive & idempotent; registered in `CONTROL_D1_MIGRATIONS` in `scripts/portable-account-config.mjs` with `table: 'saas_plan_feature_catalog'`:

1. **Sentinel catalog table:**
   ```sql
   CREATE TABLE IF NOT EXISTS saas_plan_feature_catalog (
     feature_key TEXT PRIMARY KEY CHECK(length(trim(feature_key)) > 0),
     min_plan_code TEXT NOT NULL CHECK(min_plan_code IN ('FREE','COUNTER','PRO','PLUS')),
     label_en TEXT NOT NULL,
     label_bn TEXT NOT NULL,
     updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
   ) STRICT;
   ```
2. **Idempotent catalog rows (`INSERT OR IGNORE`):** `finance.loans` (`PRO`), `expenses.bulk_pay_due` (`PRO`), `counter.cockpit` (`PRO`), `parties.unified_7role` (`PLUS`).
3. **Idempotent `saas_plans.features_json` append (preserves custom admin toggles):**
   - For each of `'finance.loans'`, `'expenses.bulk_pay_due'`, `'counter.cockpit'`:
     ```sql
     UPDATE saas_plans
     SET features_json = json_insert(features_json, '$[#]', '<key>')
     WHERE code IN ('PRO','PLUS')
       AND json_valid(features_json)
       AND NOT EXISTS (SELECT 1 FROM json_each(features_json) WHERE value = '<key>');
     ```

### 1.4 Locked Stage A Parallel Wire Contracts (Lanes 1 ↔ 2 ↔ 3)

1. **Canonical Finance `tx_type` Mapping (`FINANCE_TRANSACTION_SPECS`):**
   - `Capital` → `'Owner Investment'` (`roleType: 'Owner'`)
   - `Owner Drawing` → `'Owner Withdrawal'` (`roleType: 'Owner'`)
   - `Loan Taken` → `'Loan Received'` (`roleType: 'Lender'`)
   - `Loan Repaid` → `'Loan Repayment'` (`roleType: 'Lender'`)
   - `Loan Given` → `'Borrower Loan'` (`roleType: 'Borrower'`)
   - `Loan Recovered` → `'Borrower Repayment'` (`roleType: 'Borrower'`)
   - Historical Opening types: `'Opening Owner Capital'`, `'Opening Loan'`, `'Opening Borrower Loan'` (`isOpening: true`, zero Cash/Bank legs; Owner-only edit/reverse with mandatory `reason` ≥ 3 chars).
2. **Exact Endpoint & Payload Contracts:**
   - `POST /api/owner/finance/transactions` (create; handler enforces `finance.loans` ONLY when `roleType IN ('Lender','Borrower')`; `Owner` Capital/Drawing allowed on `COUNTER`; supports `payments[]`, `operationId`, `confirmLoanOverpayment`, `confirmCashOverdraft`, `overrideLockDate`, `backdateReason`).
   - `POST /api/owner/finance/transactions/update` (`{ financeId, date, personId, roleType, type, amount, payments?, reference?, notes?, reason?, confirmLoanOverpayment?, confirmCashOverdraft?, overrideLockDate?, backdateReason? }`).
   - `POST /api/owner/finance/transactions/reverse` (`{ financeId, reason, overrideLockDate? }`).
   - `POST /api/owner/finance/ledger` (`{ personId?, dateFrom?, dateTo?, transactionType?, query?, includeCancelled? }` → includes `payments[]`, `partyId`, `status`, `reversedAtMs`, `reversalReason`).
   - `POST /api/owner/expenses/payee-pay-due` (enforces `expenses.bulk_pay_due` `PRO`+): `{ payeeId?, partyId?, date, payments: [{ method, bankAccountId?, amount }], allocations?: [{ expenseId, amount }], operationId, notes?, confirmCashOverdraft?, overrideLockDate?, backdateReason? }` → `{ success: true, data: { settlementId, payeeId, totalPaid, allocations: [{ expenseId, paymentIds, paid, due }] } }`.
   - `POST /api/owner/expenses/pay-due/void` (backward-compatible extension; enforces `expenses.bulk_pay_due` when voiding bulk settlement or single `paymentId`): accepts `{ settlementId, expenseId?, scope?: 'settlement' | 'expense', reason, overrideLockDate? }` OR `{ paymentId, reason, overrideLockDate? }` → `{ success: true, data: { settlementId, paymentId?, voidedPaymentIds, affectedExpenses } }`.
   - `POST /api/owner/parties/:partyId/combined-ledger` & `POST /api/owner/parties/:partyId/statement`: preserve existing response keys AND add non-netting `roleLedgers` (per-role `openingBalancePaisa`, `periodDebitPaisa`, `periodCreditPaisa`, `closingBalancePaisa`, `entries[]`) across all 7 roles (including `0045` Payee Due Expenses + `owner_expense_payments` and `Cancelled`/`Reversed` rows when `includeCancelled: true` / `includeVoided: true`); enforce `parties.unified_7role` (`PLUS`) ONLY when `timeline === true` or `roles.length > 1` (single-role `Customer`/`Supplier` stays allowed on `COUNTER`); strip `Owner`/`Lender`/`Borrower` when Staff lacks `finance:view`.
   - `POST /api/owner/daybook/transactions` (`src/modules/m09-owner-analytics-routes.ts`): strip `financeTransactions` server-side when Staff lacks `finance:view`.
3. **Exact Staff RBAC Policy Fix (`src/auth/m04-staff-rbac-policy.ts`):**
   - Narrow `finance` aliases from `['finance', 'accounts', 'bank']` → `['finance']` (keep `bank` / `accounts` for Cash/Bank endpoints so Staff holding `bank` permission ONLY cannot access Capital/Drawing/Loans).
   - Map `POST /api/owner/finance/transactions/reverse` → `{ module: 'finance', action: 'delete' }`.
   - Add explicit `hasStaffModulePermission(ctx.staffSession, 'finance', ...)` checks inside all `/api/owner/finance/*` handlers in `src/modules/m08-owner-expense-finance-routes.ts`.

### 1.5 Explicitly Out of Scope (Reserved for Waves 4–5)

- **Wave 4:** Vendors V2 live ledger hydration & FIFO lot parity, Installments split receipts, standalone Cheque Party ledger policy.
- **Wave 5:** General Ledger / Vouchers, Bank Statement CSV Import Reconciliation, and `FREE` tier custom feature list activation.
- **Strict Boundaries:** Zero edits to `legacy/source/**`, `wrangler.*.jsonc`, or `src/rpc/**`. Only Lane 1 adds `staging-migrations/shop-owner-write/0046_owner_finance_multileg_and_reversal.sql` and `staging-migrations/platform-onboarding/0026_control_wave3_finance_counter_features.sql` (plus registers `0026` in `scripts/portable-account-config.mjs`). Preserve every frozen M13 backend runtime export and keep all M03 Run 2 D1 AST awaited-call checks passing (`0` violations).

---

## 2. Exhaustive 3-Tier Wave 3 Test Matrix (`44` Cases: `W3-U01..U18`, `W3-D01..D17`, `W3-E01`, `W3-PW-01..08`)

### 2.1 Tier 1 — Pure Unit, Store & UI Contracts (`18` Cases)

- **Lane 2 (`tests/wave3-lane2-store-and-helpers.test.mjs`, `6` cases):**
  - `W3-U01`: `fetchSherErpPartyCombinedLedger` & normalizer hydrate all 7 ADR-007 roles (`Customer`, `Supplier`, `Vendor`, `Owner`, `Lender`, `Borrower`, `Payee`, incl. `0045` Due Expenses/`Pay Due`) with independent per-role running balances, `Show Cancelled / Reversed` filter, and zero cross-role netting.
  - `W3-U02`: `hydrateSherErpFinanceLedger` parses `POST /api/owner/finance/ledger` (multi-leg `0046` + legacy pre-`0046` rows) without dropping records or retaining hardcoded `[]` state.
  - `W3-U03`: Server-First `persistSherErpFinanceTransaction`, `updateSherErpFinanceTransaction`, and `reverseSherErpFinanceTransaction` forward multi-leg `payments[]`, `operationId`, `confirmLoanOverpayment`, and `confirmCashOverdraft`, preserve structured `409` codes, and insert zero ghost rows on rejection.
  - `W3-U04`: `allocatePayeeBulkPayDue` computes exact integer-paisa FIFO oldest-first allocations and manual checkbox overrides without exceeding individual voucher `due_paisa` or total lump sum.
  - `W3-U05`: `persistSherErpPayeeBulkPayDue`, `voidSherErpPayeeBulkSettlement` (`settlement_id`), and `voidSherErpExpensePayDue` (`payment_id`) forward exact payloads and invalidate `['bank', 'cash', 'expenses', 'parties', 'dashboard']`.
  - `W3-U06`: `buildPartyStatementModel` computes exact pre-`fromDate` Opening Balance, Active-only period rows (always excluding cancelled/reversed), and Closing Balance for both A4 full-table and 58mm/80mm compact thermal layouts in `EN` and `BN`.

- **Lane 3 (`tests/wave3-lane3-party-and-finance-dialogs.test.mjs`, `6` cases):**
  - `W3-U07`: `PartyDetail.tsx` & `PartyDetailResponsive.tsx` default to role-separated tabs (per-role running balance), expose optional `All Activity (Timeline)` tab with zero cross-role net balance, and wire the `Show Cancelled / Reversed` toggle (strikethrough + `৳0` effect).
  - `W3-U08`: `PartyDetail*.tsx` gates `Record Capital / Loan` strictly to parties holding `Owner`/`Lender`/`Borrower` roles and shows `+ Add Role` in the header for non-finance parties.
  - `W3-U09`: `PartyStatementDialog.tsx` renders popup-free A4 full-table and 58mm/80mm compact thermal print previews (Active-only rows, Opening/Closing balances, active `EN`/`BN` language).
  - `W3-U10`: `PartyPayeeBulkPayDueDialog.tsx` defaults to FIFO allocation across open `EXP-` vouchers, supports manual checkbox overrides + multi-leg `FinancePaymentSplitEditor`, and exposes both full-settlement (`settlement_id`) and per-leg (`payment_id`) void actions.
  - `W3-U11`: `PartyFinanceDialog.tsx` & `FinanceRecordDialogs.tsx` support multi-leg `payments[]`, auto-select the sole active `Owner` when count === 1 (supporting multi-partner selection when count > 1), and keep Principal-only Loan Repayment UI (no interest rate clutter).
  - `W3-U12`: `FinanceRecordDialogs.tsx` displays pre-save reversal warnings on Edit, interactive `LOAN_OVERPAYMENT_CONFIRM_REQUIRED` and `CASH_OVERDRAFT_CONFIRM_REQUIRED` confirmation prompts, and explicit Reverse/Void reason dialogs.

- **Lane 4 (`tests/wave3-lane4-counter-and-pages-contract.test.mjs`, `6` cases):**
  - `W3-U13`: `Parties.tsx` loads live `fetchSherErpPartyCombinedLedger` (zero `OPEN-ROLE` synthesis in live `shererp` mode), wires Server-First `onRecordFinance`, and wires `PartyPayeeBulkPayDueDialog` on the `Payee` tab with 7-domain refresh.
  - `W3-U14`: `Finance.tsx` hydrates live Finance transactions from `/api/owner/finance/ledger`, wires multi-leg Create/Edit/Reverse actions, and triggers `invalidateSherErpDomains(['bank', 'cash', 'parties', 'dashboard'])`.
  - `W3-U15`: Live `CounterWorkspace.tsx` runs 100% Server-First in live `shererp` mode (zero preview-only balance writes; legacy `ConnectedCounterReadWorkspace.tsx` / `ConnectedCounterSinglePayment.tsx` stay untouched) with today's Cash Session summary and top `Open Cash Session` banner when closed (non-cash Bank/MFS actions remain enabled).
  - `W3-U16`: All 5 Counter Cockpit quick-action buttons (*Receive from Customer*, *Pay Supplier*, *Quick Expense*, *Cash↔Bank Transfer*, *Finance Entry*) open in-page modals (zero route navigation) and resolve `PTY-` → role `sourceIds` cleanly.
  - `W3-U17`: Counter Mini Daybook Feed supports `All` / `Cash` / `Bank & MFS` filter tabs, refreshes immediately after every modal commit, and hides `Capital / Drawing / Loan` entries from unauthorized Staff.
  - `W3-U18`: Locked-feature UX & plan badges enforce `COUNTER` / `PRO` / `PLUS` gating (`All Activity` Timeline & multi-role statements → `PLUS` `parties.unified_7role`; Finance Loans `finance.loans`, Payee Bulk `Pay Due` `expenses.bulk_pay_due` & Counter Cockpit `counter.cockpit` → `PRO`; Customer/Supplier ledger, statement & basic Capital/Drawing → `COUNTER`).

### 2.2 Tier 2 — Real-SQLite / Workerd D1 Integration (`18` Cases)

- **Lane 1 (`tests/integration/wave3-lane1-finance-payee-ledger-workerd.spec.mjs`, `17` cases):**
  - `W3-D01`: Migration `0046` constraints (`owner_finance_payments` STRICT + `owner_finance_transactions` additive columns + `operation_id` unique index), `0018` untouched (`status IN ('Active','Cancelled')`, `payment_method IN ('Cash','Bank')`), and `bootstrapPoolShopDatabase` `0046` double-apply idempotency.
  - `W3-D02`: Multi-leg `addOwnerFinanceTransaction` (`Cash + DBBL + bKash`) across canonical `FINANCE_TRANSACTION_SPECS` types (`Owner Investment`, `Owner Withdrawal`, `Loan Received`, `Loan Repayment`, `Borrower Loan`, `Borrower Repayment`) posts exact integer paisa to `owner_finance_transactions`, `owner_finance_payments`, `owner_cash_book`, and `owner_bank_book` with `operationId` idempotency (`200 replayed`).
  - `W3-D03`: Multi-leg Finance create rejects missing/inactive `BNK-` (`409 ACTIVE_BANK_ACCOUNT_REQUIRED`), rejects closed Cash Session when cash leg > 0 (`409 session-required`), and allows pure non-cash Bank/MFS entries when Cash Session is closed.
  - `W3-D04`: Cash outflow overdraft on `Owner Withdrawal` / `Borrower Loan` / `Loan Repayment`: Staff hard-blocked at SQL trigger (`403/409`), Owner receives `409 CASH_OVERDRAFT_CONFIRM_REQUIRED` and commits when `confirmCashOverdraft: true` (`allow_overdraft = 1` + audit).
  - `W3-D05`: `POST /api/owner/finance/transactions/update` atomically edits amount, date, partner/person, and multi-leg `payments[]` with `0`-paisa drift across Cash, Bank/MFS, and `owner_finance_persons`, preserving closed past Cash Sessions (cash delta posted to today's open session) and logging `HISTORICAL_INACTIVE_BANK_REVERSAL` for deactivated banks.
  - `W3-D06`: `POST /api/owner/finance/transactions/reverse` sets parent `owner_finance_transactions.status = 'Cancelled'` (never `'Reversed'`) + `reversed_at_ms` + `reversal_reason` + `owner_audit_events`, marks child `owner_finance_payments.status = 'Reversed'` (plus backward-compatible single-leg pre-`0046` fallback), executes exactly once (`409` on second reverse), and preserves `0`-paisa drift.
  - `W3-D07`: Loan Overpayment gate (`11B`): repaying `৳55,000` against `৳50,000` principal returns `409 LOAN_OVERPAYMENT_CONFIRM_REQUIRED` (zero writes); resubmitting with `confirmLoanOverpayment: true` commits (`201`) and logs `LOAN_OVERPAYMENT_CONFIRMED`.
  - `W3-D08`: Balance Sheet reclassification (`18A`, `25A`): verify `lenderCredit` (`overpaidLoanReceivable`), `borrowerReceivable` (`loanReceivable`), `borrowerCredit` (`overpaidLoanPayable`), and `ownerAdvance` (`ownerDrawingAdvance`) surface in non-negative Assets/Liabilities sections on Finance-only Balance Sheet (`Assets === Liabilities + Equity` at `0`-paisa drift), while keeping existing frozen GAS parity fixtures (`tests/m09-balance-sheet-report-read.test.mjs`) 100% untouched and green.
  - `W3-D09`: Multi-Owner / Partner tracking (`7A`): separate `FINP-` `Owner` records for Partner A (`Owner Investment`) and Partner B (`Owner Withdrawal`) maintain independent role ledgers and exact total Equity on Balance Sheet.
  - `W3-D10`: Bulk Payee `Pay Due` (`3A`, `24A`): `POST /api/owner/expenses/payee-pay-due` settles 3 unpaid `EXP-` vouchers for a registered `Payee` via one multi-leg (`Cash + bKash`) lump sum (`FIFO` and explicit manual allocation), deterministically slicing `payments[]` into `owner_expense_payments` (`DueSettlement`) sharing one `settlement_id` (attaching raw `operation_id` ONLY on leg `#0` to honor `0045` unique index), updates each voucher's `paid_paisa`/`due_paisa`, and supports `operationId` idempotency.
  - `W3-D11`: Dual-granularity Bulk Payee `Pay Due` void (`12B`, `24A`): `POST /api/owner/expenses/pay-due/void` with `paymentId` restores only that leg's voucher `due_paisa` & exact Cash/Bank leg; voiding with `settlementId` atomically reverses all remaining active legs in that bulk settlement (`0`-paisa drift, `409` on double-void).
  - `W3-D12`: `POST /api/owner/parties/:partyId/combined-ledger` returns exact chronological entries across all 7 roles (`Customer`, `Supplier`, `Vendor`, `Owner`, `Lender`, `Borrower`, `Payee` incl. `0045` Due Expenses & Bulk `Pay Due`), non-netting `roleLedgers` with per-role Opening/Closing balances for `fromDate`–`toDate`, zero cross-role netting, and `includeCancelled` / `includeVoided` toggle support.
  - `W3-D13`: Strict Staff RBAC (`9A`) & Multi-Tenant SQL isolation: Staff holding `bank` permission ONLY (without `finance`) is denied `403` on all `/api/owner/finance/*` reads/writes/updates/reversals (with `/reverse` mapped to `finance:delete`); Finance rows are stripped server-side from `/api/owner/daybook/transactions` and `/api/owner/parties/:partyId/combined-ledger`; Staff with `parties` permission can read `Customer`/`Supplier` ledgers & statements; cross-shop tokens denied `403`.
  - `W3-D14`: Dynamic 4-Plan SaaS entitlement enforcement (`10A`, `21A`): verifies granular Control D1 `0026` feature keys (`finance.loans`, `expenses.bulk_pay_due`, `counter.cockpit`, `parties.unified_7role`) — `COUNTER` allowed single-role Customer/Supplier ledger + `Owner Investment`/`Owner Withdrawal` and denied (`403 PLAN_UPGRADE_REQUIRED`) Loans/Bulk Payee `Pay Due`/Counter Cockpit/7-Role Combined Timeline; `PRO` allowed Loans/Bulk Payee `Pay Due`/Counter Cockpit and denied 7-Role Combined Timeline; `PLUS` allowed all.
  - `W3-D15`: Daybook & Profit Report parity (`m03-owner-analytics-snapshot.ts`): `Owner Investment`, `Owner Withdrawal`, `Loan Received`, `Borrower Loan`, and Principal-only `Loan Repayment` / `Borrower Repayment` have `৳0` P&L impact, appear accurately in Daybook (respecting reversal), and never double-count multi-leg Cash/Bank entries.
  - `W3-D16`: Control D1 `0026_control_wave3_finance_counter_features.sql` double-apply idempotency, `saas_plan_feature_catalog` sentinel registration in `CONTROL_D1_MIGRATIONS` (`scripts/portable-account-config.mjs`), and preservation of custom admin `features_json` edits.
  - `W3-D17`: `lockDate` & `backdateDays` parity (`22A`) + Owner-only Historical Opening Finance Edit/Reverse (`23A`): Staff blocked `403 LOCK_DATE_BLOCKED` (even with `overrideLockDate: true`) and `403 STAFF_BACKDATE_LIMIT_EXCEEDED`; Owner receives `409 LOCK_DATE_WARNING` → `overrideLockDate: true` logs `LOCK_DATE_OVERRIDE` to `owner_audit_events`; Opening Finance rows (`'Opening Owner Capital'`, `'Opening Loan'`, `'Opening Borrower Loan'`) allow Owner-only Edit/Reverse with mandatory `reason` (≥ 3 chars) and zero Cash/Bank mutations while denying Staff `403`.

- **Lane 5 (`tests/integration/wave3-full-party-finance-conservation-workerd.spec.mjs`, `1` end-to-end case):**
  - `W3-E01`: Full Wave 3 real-SQLite D1 (`0001..0046` Shop + `0026` Control) conservation chain — Multi-partner `Owner Investment` + `Owner Withdrawal` (multi-leg `Cash + DBBL`) → Edit + Reverse → `Loan Received` + Overpayment (`409` → `confirmLoanOverpayment: true`) + Balance Sheet Asset reclassification (`lenderCredit` / `ownerAdvance`) → `Borrower Loan` + Principal Repayment → 3 unpaid `EXP-` vouchers for a dual-role `Customer + Payee` → Bulk `Pay Due` (FIFO `Cash + bKash`) → Single-leg Void (`paymentId`) + Whole-Settlement Void (`settlementId`) → Re-settle → Combined 7-Role Ledger & Statement Opening/Closing reconciliation — asserting **`0`-paisa drift** across Cash Drawer, DBBL, bKash, ADR-007 7-role gross Party balances, Daybook, Profit Report, Balance Sheet (`Assets + TotalActiveExpenses === Liabilities + OwnerCapital` since `projectBalanceSheetReport` excludes Retained Earnings), `PRAGMA quick_check = ok`, and `PRAGMA foreign_key_check = []`.

### 2.3 Tier 3 — Chromium Playwright Visual & Interactive QA (`8` Cases)

- **Lane 5 (`qa/wave3-party-finance-counter-browser.spec.mjs`, `8` cases):**
  - `W3-PW-01`: Unified Party 7-Role Detail (`1440x900` & `390x844`, Light/Dark, EN/BN): role-separated tabs with independent running balances, `All Activity (Timeline)` tab (zero net balance), and `Show Cancelled / Reversed` toggle (`0` console/page errors).
  - `W3-PW-02`: Party Statement A4 & 58mm/80mm Thermal popup-free print preview (`1440x900`, EN & BN): verifies date-range Opening/Closing balances and Active-only filtering.
  - `W3-PW-03`: Payee Bulk `Pay Due` modal (`1440x900` & `390x844`): FIFO auto-allocation, manual checkbox override, multi-leg `Cash + bKash` split, single-leg void & whole-settlement void with live 7-domain refresh.
  - `W3-PW-04`: Strict `+ Add Role` gate on non-finance party vs. `Record Capital / Loan` on `Owner`/`Lender`/`Borrower` party + single-Owner auto-select.
  - `W3-PW-05`: Finance Ledger hydration + Multi-leg Edit (reversal warning) + Reverse/Void + `LOAN_OVERPAYMENT_CONFIRM_REQUIRED` interactive confirmation (Light & Dark).
  - `W3-PW-06`: Unified Counter Cockpit (`1440x900` & `390x844`): closed-session `Open Cash Session` banner (non-cash Bank/MFS still enabled), all 5 in-page quick-action modals (zero route jump), and real-time Mini Daybook Feed (`All` / `Cash` / `Bank & MFS`).
  - `W3-PW-07`: Staff RBAC & SaaS Plan Lock UX: unauthorized Staff sees zero Capital/Drawing/Loan rows in Counter Mini Daybook and Finance tabs; `COUNTER` / `PRO` locked badges open plain-Bangla upgrade cards cleanly.
  - `W3-PW-08`: 5-breakpoint visual sweep (`320x740`, `390x844`, `768x1024`, `1024x768`, `1440x900`, Light/Dark, EN/BN) verifying `0px` horizontal overflow, `0` console/page errors, and `0` dropdown balance leaks.

---

## 3. Mandatory Verification, Release & Stage C Cutover Gates

1. **Superpowers TDD:** Record `RED` failing tests first, then implement minimal KISS changes to turn `GREEN`.
2. **Full Local & CI Gates (Per PR):**
   - `npm run typecheck:worker` (`0` errors)
   - `node scripts/audit-m03-run2-acceptance.mjs --check` (`0` violations)
   - `npm run verify:source` (`84/84` frozen GAS source files intact)
   - `npm run docs:check` (`Project documentation links OK`)
   - `npm run build:hisabiq-ui` (clean Vite build)
   - `TZ=UTC npm test` (100% pass, `0` failed, `0` skipped) + all new `tests/integration/wave3-*.spec.mjs`
   - 100% exact-head GitHub Actions CI green before squash-merge.
3. **Playwright Visual QA & `/ui-refine-skill` Disclosure (`AGENTS.md` §1):** Lane 5 attaches before/after screenshots across `320px`, `390px`, `768px`, `1024px`, and `1440px` (Light/Dark, EN/BN) in `docs/reviews/wave3-ui-refine/REPORT.md` and explicitly discloses whether `/ui-refine-skill` was executed or unavailable in the environment.
4. **Stage C Remote D1 Cutover Gate (Shop `0046` + Control `0026`):** After Lane 5 merges to `main`, obtain explicit owner authorization, capture pre-migration Cloudflare D1 Time Travel bookmarks + `chmod 600` local SQL backups & SHA-256 hashes across ALL affected databases — **Control D1** (`0026_control_wave3_finance_counter_features.sql`) and Shop D1s **`shererp-shop-001`**, **`hisabiq-shop-pool-01`**, **`hisabiq-shop-pool-02`** (`0046_owner_finance_multileg_and_reversal.sql`) — run local `:memory:` SQLite restore + double-apply dry-run rehearsal for both `0026` and `0046`, apply Control `0026` and Shop `0046` (starting with canary `shererp-shop-001`), verify `PRAGMA quick_check = ok` / `foreign_key_check = []`, capture post-migration bookmarks, audit live Worker deployments, and update `PROJECT.md`.
