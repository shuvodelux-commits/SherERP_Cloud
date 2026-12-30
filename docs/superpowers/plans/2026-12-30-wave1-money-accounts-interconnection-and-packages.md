# Wave 1 Master Plan: Money Accounts (Bank & Cash Core), Whole-ERP Transaction Interconnections, Transaction Settings, UI/UX Cleaning & Dynamic 4-Plan Entitlements

- **Date:** 2026-12-30
- **Audited Base SHA:** `e17e36374f11fafc28cc1ed650f87054a30f97c1` (`main`, post-`SB-RECEIPT-05` / Shop D1 `0043`)
- **Owner Approval Status:** Approved after full codebase deep-dive + 11 interactive `/grill-me` rounds (base, deep accounting edge cases, transaction settings, UI/UX cleaning, and SaaS packages)
- **Governance:** Follow `AGENTS.md`, `docs/PARALLEL_EXECUTION.md`, and `docs/architecture/ADR-007-unified-party-relationships.md` strictly. One scoped branch + PR per objective against `main`; Superpowers TDD (RED → GREEN); real `workerd`/D1 tests; Playwright visual QA (`320px`, `390px`, `768px`, `1024px`, `1440px`, light/dark, EN/BN).

---

## 0. Parallel 6-Lane Execution Playbook (80% Gemini GitHub + Remote Desktop Commander / 20% Antigravity)

> **Important `AGENTS.md` Guardrail for Parallel & Local-PC Work:**
> 1. **Zero shared-file collisions:** Lanes **1, 2, 3, and 4** below have **strictly non-overlapping file ownership** so all 4 can run **simultaneously** right after PR `#1273` merges to `main`. Never touch another lane's files.
> 2. **GitHub remains canonical:** Every lane works on its own branch cut from latest `origin/main` and opens a scoped PR against `main`. Never commit directly to `main`, never leave unpushed local-only edits, and never run remote/production D1 migrations without explicit owner approval.
> 3. **Remote Desktop Commander note:** `AGENTS.md` marks Remote Desktop Commander as exceptional; when the owner explicitly runs parallel local-PC lanes through it, each lane MUST still run full `npm test` + `npm run typecheck:worker` + `npm run build:hisabiq-ui` locally before pushing and rely on GitHub Actions CI as authoritative before merge.

### 0.1 Workload Split (80% Gemini GitHub + Gemini Remote Desktop Commander · 20% Antigravity)
- **~45% Gemini Remote Desktop Commander (Local PC Parallel Builders):** Executes **Lanes 2, 3, and 4** in parallel (local `git` branches + local `npm test` / real `workerd` D1 + Vite build + push PRs), plus live signed-in Chrome & physical thermal/A4 printer checks.
- **~35% Gemini GitHub (Parallel Frontend Lane 1 + Independent Reviewer on ALL 6 PRs):** Drafts **Lane 1** (`moneyAccountsStore.ts` + `MoneyAccountPicker.tsx` + pure unit tests), performs independent accounting/security/ADR-007 code review on **every PR (Lanes 1–6)** before merge, and tracks merge sequence & CI status.
- **~20% Antigravity (M03 Shared Integrator & Final QA Authority):** Executes **Lane 5** (shared glue integration into `shererp-live-store.ts`, 7 pickers, and strict V2 guards after Lanes 1–4 merge) and **Lane 6** (end-to-end `W1-PR3-E01` full-business-day conservation proof + automated Playwright `320/390/768/1024/1440px` visual QA + `PROJECT.md` handoff update).

### 0.2 Stage A — Run These 4 Lanes in PARALLEL Right After PR `#1273` Merges (Zero File Overlap!)

| Lane | Owner Mode | Branch (from `origin/main`) | Exclusive File Ownership (DO NOT edit outside this list) | 1-Line Starter Command |
|---|---|---|---|---|
| **Lane 1** | **Gemini GitHub** *(or RDC for local test run)* | `wave1/lane1-money-accounts-store` | `frontend/hisabiq-ui/src/data/moneyAccountsStore.ts` (new), `frontend/hisabiq-ui/src/components/common/MoneyAccountPicker.tsx` (new), `tests/wave1-pr1-money-accounts-unit.test.mjs` (new) | `Implement ONLY Lane 1 per docs/superpowers/plans/2026-12-30-wave1-money-accounts-interconnection-and-packages.md (strict file ownership, TDD RED->GREEN W1-PR1-U01..U15, open PR to main).` |
| **Lane 2** | **Gemini Remote Desktop Commander** | `wave1/lane2-bank-cash-core-0044` | `staging-migrations/shop-owner-write/0044_owner_cash_bank_transfers_and_cash_overdraft.sql` (new), `src/db/m03-owner-bank-cash.ts`, `src/modules/m08-owner-bank-cash-routes.ts`, `src/modules/m03-local-cash-session-lifecycle.ts`, `src/modules/profit-report-read.ts`, `tests/integration/wave1-pr1-bank-accounts-workerd.spec.mjs`, `tests/wave1-pr2-bank-cash-rules-unit.test.mjs`, `tests/integration/wave1-pr2-cash-bank-contra-workerd.spec.mjs`, `tests/integration/wave1-pr2-cash-overdraft-and-reconciliation-workerd.spec.mjs` | `Implement ONLY Lane 2 per docs/superpowers/plans/2026-12-30-wave1-money-accounts-interconnection-and-packages.md (strict file ownership, Migration 0044, TDD RED->GREEN W1-PR1-D01..D06 + W1-PR2-U01..U05 + C01..C09 + O01..O05, run npm test & typecheck:worker, push PR to main).` |
| **Lane 3** | **Gemini Remote Desktop Commander** | `wave1/lane3-party-id-and-refunds` | `src/db/m03-owner-party-id-resolver.ts` (new), `src/db/m03-owner-parties-write.ts`, `src/db/m08-party-ledger-rules-engine.ts`, `src/db/m03-owner-party-counter.ts`, `src/db/m03-owner-staff-vendors.ts`, `src/db/m03-owner-expense-finance.ts`, `tests/wave1-pr3-party-identity-unit.test.mjs`, `tests/integration/wave1-pr3-party-id-resolution-workerd.spec.mjs` | `Implement ONLY Lane 3 per docs/superpowers/plans/2026-12-30-wave1-money-accounts-interconnection-and-packages.md (strict file ownership, TDD RED->GREEN W1-PR3-U01..U03 + P01..P06, run npm test & typecheck:worker, push PR to main).` |
| **Lane 4** | **Gemini Remote Desktop Commander** | `wave1/lane4-settings-and-4plans` | Additive Control DB migration for `saas_plans` (`FREE`/`COUNTER`/`PRO`/`PLUS` preserved), `src/modules/m14-subscription-guard.ts`, `src/db/m14-saas-commerce.ts`, `src/modules/m09-owner-settings-routes.ts`, `frontend/hisabiq-ui/src/settings/*`, `tests/wave1-pr4-transaction-settings-unit.test.mjs`, `tests/integration/wave1-pr4-package-entitlements-workerd.spec.mjs` | `Implement ONLY Lane 4 per docs/superpowers/plans/2026-12-30-wave1-money-accounts-interconnection-and-packages.md (strict file ownership, TDD RED->GREEN W1-PR4-S01..S10 + K01..K14, run npm test, typecheck:worker & build:hisabiq-ui, push PR to main).` |

### 0.3 Stage B — Merge Sequence & Final Integration (After Lanes 1–4 Merge to `main`)

| Lane | Owner Mode | Branch (from updated `origin/main`) | Exclusive File Ownership | 1-Line Starter Command |
|---|---|---|---|---|
| **Lane 5** | **Antigravity** *(or RDC + Antigravity review)* | `wave1/lane5-wire-7-pickers-and-v2-guards` | `frontend/hisabiq-ui/src/integration/shererp-live-store.ts`, `CashSessionContext.tsx`, `financePreviewStore.ts`, all 7 UI module pickers + live preview/sample cleanup (`POS`, `Parties`, `Purchases`, `Expenses`, `Sales`, `Vendors`, `Installments`, `Dashboard`, `Finance`, `Reconciliation`, `CounterWorkspace`, `BankEntryTab`), `src/db/m03-owner-full-transactions-v2.ts`, `src/db/m08-owner-cheques.ts`, `src/db/m06-owner-sale-edit-and-customer-rules.ts`, `src/db/m03-owner-delete-engine.ts`, `src/db/m03-owner-returns-edits.ts`, `src/db/m03-owner-analytics-snapshot.ts`, `tests/wave1-pr1-pickers-contract.test.mjs`, `tests/integration/wave1-pr2-strict-bank-guards-workerd.spec.mjs` | `/goal Implement ONLY Lane 5 per docs/superpowers/plans/2026-12-30-wave1-money-accounts-interconnection-and-packages.md (after Lanes 1–4 merge to main; wire all 7 pickers, live store, preview cleanup & strict V2 BNK- guards; TDD RED->GREEN W1-PR1-P01..P08 + W1-PR2-G01..G10; open PR to main).` |
| **Lane 6** | **Antigravity (20% Final QA & Conservation Sign-Off)** | `wave1/lane6-conservation-and-playwright-qa` | `tests/integration/wave1-pr3-full-erp-conservation-workerd.spec.mjs`, `docs/reviews/wave1-ui-refine/`, `PROJECT.md` handoff update | `/goal Implement Lane 6 per docs/superpowers/plans/2026-12-30-wave1-money-accounts-interconnection-and-packages.md (run full-business-day W1-PR3-E01 real-D1 conservation proof, full CI, Playwright 320/390/768/1024/1440 before/after visual QA, update PROJECT.md, open PR to main).` |

### 0.4 Independent PR Review & Local Hardware Verification Commands
- **Gemini GitHub (Review EVERY Lane 1–6 PR before merge):**
  `Review PR #<NUMBER> strictly against docs/superpowers/plans/2026-12-30-wave1-money-accounts-interconnection-and-packages.md, ADR-007, and AGENTS.md. Verify file-ownership boundary, zero silent ৳0 bank drops, exact integer paisa math, Staff SQL cash-overdraft block, dropdown balance privacy, TDD RED/GREEN evidence, and CI status.`
- **Gemini Remote Desktop Commander (Local Live Browser + Physical Printer Check after Lane 5):**
  `Local-PC live verification (no code edits): test PR #<NUMBER> preview in my signed-in Chrome (add DBBL + bKash, verify all 7 pickers show name only without balance, reload persistence, thermal/A4 print on local printer) per docs/superpowers/plans/2026-12-30-wave1-money-accounts-interconnection-and-packages.md.`

---

## 1. Whole-ERP Transaction Interconnection Deep-Dive Audit

### 1.1 Exact Root Causes Found (Verified in Code)
1. **100% of real D1 Bank Accounts silently dropped on every reload:**
   - `GET /api/owner/bank/accounts` (`src/modules/m08-owner-bank-cash-routes.ts:98` → `src/db/m03-owner-bank-cash.ts:325-337`) returns legacy Title-Case keys (`'Bank Account ID'`, `'Account Name'`, `'Account Type'`, `'Current Balance'`, `'Opening Balance'`, `'Status'`).
   - `frontend/hisabiq-ui/src/integration/shererp-live-store.ts:1279-1305` reads only camelCase (`r.bankAccountId ?? r.id`, `r.accountName ?? r.name`, etc.) and executes `if (!id || !name) continue;`, silently dropping every D1 bank account and leaving only synthetic `CASH_DRAWER`.
2. **`'Mobile Banking'` silently coerced to `'Bank'` on save:**
   - Frontend sends `accountType: 'Mobile Banking'` (`shererp-live-store.ts:2708`), while `src/db/m03-owner-bank-cash.ts:265,278` checks `ACCOUNT_TYPES = new Set(['Bank', 'MFS', 'CashEquivalent', 'Other'])` and coerces unknown values to `'Bank'`.
3. **7 transaction modules bypass live D1 banks (hardcoded preview lists / frozen arrays / free-text inputs):**
   - **POS:** `frontend/hisabiq-ui/src/hooks/usePosCart.ts:70-78` (`posPaymentAccountsByMethod`: `Dutch-Bangla Bank · 4582`, `bKash Business · 01711•••412`) used by `CheckoutPanel.tsx:148,155,538` and `Pos.tsx:383,710`.
   - **Parties:** `PartyPaymentDialog.tsx:12,24-28,217`, `PartyFinanceDialog.tsx:10,28,100`, `PartyCreditRefundDialog.tsx:27,31,93`, `PartyTransactionDialog.tsx:24` import non-reactive `financeAccounts` (never updated by `Finance.tsx` bank add) and hardcode `'acc-cash'`.
   - **Purchases V2:** `frontend/hisabiq-ui/src/utils/purchasePaymentMethods.ts:14-23` (`purchasePaymentAccounts`).
   - **Expenses:** `frontend/hisabiq-ui/src/components/purchases/BillDialog.tsx:60-67` (`accountsByMethod`), plus `shererp-live-store.ts:4686-4699` silently falling back to the first random active bank and dropping split legs after index `0`.
   - **Sales & Returns:** `frontend/hisabiq-ui/src/pages/Sales.tsx:752-755,889,999,1454` use plain free-text `<Input>` with no `bankAccountId`; `m03-owner-returns-edits.ts:2184-2189` rejects Bank returns without `^BNK-`.
   - **Vendors:** `VendorActionDialog.tsx:19` and `VendorClearDuePanel.tsx:18` freeze `const accounts = financeAccounts.filter(...)` at module import time (demo IDs `acc-dbl`, `acc-bkash` rejected by `m03-owner-staff-vendors.ts:1053-1059`).
   - **Installments:** `InstallmentReceivePaymentDialog.tsx:24,57` reads non-reactive `financeAccounts` and hardcodes `'acc-cash'`.
4. **Silent `৳0` Bank Book drop in D1 (Financial Integrity Bug):**
   - `src/db/m03-owner-full-transactions-v2.ts:420-428,863-866,1172-1196,1521-1525,1566,1781,3478-3482,3538` and `src/db/m08-owner-cheques.ts:745-789`: when a Bank/MFS leg or Cheque Clear lacks `bankAccountId` and label lookup returns `''`, the backend skips `owner_bank_book` posting while still marking the sale/purchase/payment/cheque **Paid/Cleared** and moving stock/customer/supplier balances (`৳0` Cash, `৳0` Bank).
5. **Cash ↔ Bank accounting disconnects:**
   - `addOwnerBankManualEntry` (`m03-owner-bank-cash.ts:819-904`) defines `Cash Deposit` / `Cash Withdrawal` with `contra: 'cash'` but never writes to `owner_cash_book`.
   - `owner_bank_transfers` (`0017_owner_bank_and_cash_reconciliation.sql:37-49`) has foreign keys to `owner_bank_accounts`, so `CASH_DRAWER` cannot be stored there; `Finance.tsx:562,1088,1433` transfers are local React `useState` only.
   - `CashSessionContext.tsx:236-237` sets `mode = 'preview'` in live `shererp` mode; `readOwnerCashReconciliationCandidates` (`m03-owner-bank-cash.ts:1074-1123`) is an empty stub (`candidates: []`); `shererp-live-store.ts:4355` passes lowercase `'opening'|'closing'`.
6. **Unified Party `sourceIds` discarded on hydration (`PTY-` vs `CUS-/SUP-/VND-/FINP-`):**
   - `shererp-live-store.ts:769-815` drops `r.sourceIds` returned by `m03-owner-parties-read.ts` and synthesizes fake `OPEN-ROLE` rows only (`fetchSherErpPartyCombinedLedger` has zero callers).
   - `Parties.tsx:416-436`, `CounterWorkspace.tsx`, `setPartyWriteHook`, `setVendorWriteHook`, and `Finance.tsx` send `PTY-...` to backend endpoints that strictly validate `CUS-`, `SUP-`, `VND-`, or `FINP-`.
7. **Live UI preview/sample residue & stale cross-screen state:**
   - One-shot boot hydration with no post-write invalidation bus; live mode still shows `"Sample figures"` (`Dashboard.tsx:112`), `"Current preview session"` / `"Sample history"` (`Finance.tsx:777,1322,1369`), `"no bank posting"` (`PartyPaymentDialog.tsx:225`), hardcoded `Sept 2026` DBBL/bKash statements (`Reconciliation.tsx:41`), and hardcoded `defaultBank: "Dutch-Bangla Bank · 4582"` (`settings/model.ts:265`).

### 1.2 16-Module Interconnection Health Matrix (Audit Baseline)

| # | Module | Current Live Status | Primary Wave |
|---|---|---|---|
| 1 | Bank Accounts & Bank Book | Critical broken foundation (hydration drops 100%, `'Mobile Banking'→'Bank'`, Cash↔Bank contra missing, transfers local-only) | **Wave 1 (PR 1–2)** |
| 2 | Cash Session & Cash Drawer | Partial / mislabeled (`mode='preview'`, stub reconciliation candidates, lowercase phase) | **Wave 1 (PR 2)** |
| 3 | POS & Sales V2 | Silent `৳0` Bank/MFS drop (preview bank dropdown, no `bankAccountId`) | **Wave 1 (PR 1–2)** |
| 4 | Sales Management & Returns | Free-text account `<Input>`, Bank returns rejected 400 | **Wave 1 (PR 1–2)** + Wave 2 |
| 5 | Purchases V2 & Returns | Silent `৳0` Bank/MFS drop on payments & extra costs | **Wave 1 (PR 1–2)** |
| 6 | Parties (Unified 7-Role) | `sourceIds` discarded, `PTY-` rejected by split-pay/refund, `onRecordFinance` no-op, ledger API unused | **Wave 1 (PR 1, PR 3)** + Wave 3 |
| 7 | Finance (Capital/Loans/Drawings) | Transactions hardcoded `[]`, raw UI payload → 400, `PTY-` vs `FINP-` split-brain | **Wave 1 (PR 1–3)** + Wave 3 |
| 8 | Counter Workspace | Supplier Pay routed to Customer API with `payments: undefined`; transfers local-only | **Wave 1 (PR 2–3)** + Wave 3 |
| 9 | Expenses & Payees | Preview bank list, silent random-first-bank fallback, drops splits `[1..]` | **Wave 1 (PR 1–2)** |
| 10 | Vendors / Consignment | Import-frozen demo bank IDs, `PTY-` vs `VND-`, `sourceId` sent as `productId`, stock skips FIFO lots | **Wave 1 (PR 1, PR 3)** + Wave 4 |
| 11 | Installments | Non-reactive `financeAccounts`, hardcoded `'acc-cash'` | **Wave 1 (PR 1–2)** + Wave 4 |
| 12 | Cheques Register | Strong S02/P13 bounce/reclear rules, but silent `৳0` clear if `depositAccountId` omitted | **Wave 1 (PR 2)** + Wave 4 |
| 13 | Products & Stock / FIFO | Mostly live; Vendor stock FIFO alignment pending | Wave 4 |
| 14 | Dashboard, Daybook & Reports | Daybook/Reports live; Dashboard stale after boot & `"Sample figures"` label; P&L bank charge/interest parity | **Wave 1 (PR 1–2)** + Wave 5 |
| 15 | Accounts / Vouchers & Reconciliation | `accountingSources = []`, hardcoded Sept 2026 statements | **Wave 1 (PR 1 empty state)** + Wave 5 |
| 16 | Settings & SaaS Packages | Hardcoded `defaultBank`, cluttered layout, `FREE`/`COUNTER`/`PRO`/`PLUS` dynamic gating needed | **Wave 1 (PR 4)** |

### 1.3 Whole-ERP 5-Wave Roadmap
- **Wave 1 (THIS PLAN — PR 1–4):** Money Accounts (Bank & Cash Core) + Reactive Store + All 7 Live Pickers + Strict Backend Bank Guards + Migration `0044` + Party 7-Role `sourceIds` Backbone + Transaction Settings + UI/UX Cleaning + Dynamic 4-Plan Entitlements (`FREE`/`COUNTER`/`PRO`/`PLUS`).
- **Wave 2:** Full multi-leg Sales/Returns/Purchases/Expenses secondary workflow polish & live cross-screen refreshes.
- **Wave 3:** Unified Party 7-Role live combined ledger/statement viewer (`fetchSherErpPartyCombinedLedger`) + full Finance Ledger hydration/edit/reverse + Counter unification.
- **Wave 4:** Vendors V2 live ledger hydration & FIFO lot parity + Installments split receipts + standalone Cheque Party ledger policy.
- **Wave 5:** Live reactive Dashboard refresh + General Ledger / Vouchers + Bank Statement CSV Import Reconciliation + `FREE` tier custom feature list activation.

---

## 2. Locked Wave 1 Business Rules (Owner-Approved Across All 11 `/grill-me` Rounds)

### A. Money Accounts, All 7 Live Pickers & UI/UX Cleaning (PR 1)
1. **All 7 live bank pickers wired in PR 1:** POS, Parties (all 4 dialogs), Purchases V2 (+Extra Costs), Expenses, Sales & Returns, Vendors, and Installments use ONE unified reactive account picker (`moneyAccountsStore.ts` / `useMoneyAccounts()`). Zero demo banks (`acc-dbl`, `acc-brac`, `acc-bkash`, `acc-nagad`, `Dutch-Bangla Bank · 4582`) in live `shererp` mode. Demo/preview mode (`integrationMode !== 'shererp'`) remains cleanly isolated.
2. **Strict dropdown privacy & cleanliness:** **NEVER display bank balances inside payment dropdowns** (for Owner OR Staff) — show account name/provider only; balances live exclusively on the Finance page. Bank overdraft warnings state only `"ব্যালেন্স মাইনাস হবে / Balance will go negative"` without exposing exact total bank balance.
3. **Strict type filtering + provider sorting:**
   - `Bank` and `Card` methods show **ONLY active `Bank` accounts**.
   - `bKash`, `Nagad`, and `Mobile Banking` methods show **ONLY active `MFS` (`Mobile Banking`) accounts**, sorting matching provider (e.g., `bKash` for bKash, `Nagad` for Nagad) to the top.
   - Normalize UI `'Mobile Banking'` → D1 `'MFS'` on create/update; map D1 `'MFS'` ↔ UI `'Mobile Banking'` on hydration; leave existing historical D1 rows untouched.
4. **Zero-account Disable UX:** If a shop has `0` active `Bank` accounts, `Bank` and `Card` payment options are **Disabled** (with an inline hint/link to add one in Finance). If `0` active `MFS` accounts exist, `bKash`/`Nagad`/`Mobile Banking` options are **Disabled**.
5. **100% live preview/sample residue cleanup:** Remove `"Sample figures"` (`Dashboard`), `"Current preview session"` / `"Sample history"` (`Finance`/`CashSession`), `"no bank posting"` (`PartyPaymentDialog`), and hardcoded `Sept 2026 DBBL/bKash` sample data (`Reconciliation`) in live mode. Show clean `"Not yet enabled / Coming soon"` empty states for unbuilt screens (`Accounts` Vouchers, Bank Statement CSV Reconciliation).
6. **Duplicate bank prevention, Deactivate warning & Opening Balance rules:**
   - Reject duplicate bank creation (`409 Conflict`) on case-insensitive trimmed `account_name` OR non-empty normalized `account_number`.
   - Bank accounts with existing ledger/transfer history can NEVER be deleted (`409`) — only marked `Inactive`. If `current_balance_paisa !== 0`, UI requires confirmation warning before setting `Inactive`.
   - Direct `openingBalance` edit is allowed ONLY before any ledger/transfer activity exists (updating `opening_paisa` + `current_balance_paisa` + audit). Once activity exists, direct edit is blocked (`409`); adjustments use an audited `Opening Balance Adjustment` entry (zero Cash/P&L impact).
7. **Server-First writes + targeted live refresh:** Financial writes await D1 confirmation before showing success (zero ghost rows on `400`/`409`), then call `invalidateSherErpDomains(['bank', 'cash', 'parties', 'dashboard'])` so all open views stay synchronized without browser reload.

### B. Cash Drawer, Overdraft, Transfer Fees, Reversals & Cash Session Core (PR 2)
8. **Bank/MFS overdraft vs Owner/Admin-only Cash Drawer overdraft:**
   - **Bank & MFS accounts:** Allow negative balance (CC/OD support) with visible red UI warning (without leaking exact balance).
   - **Cash Drawer:** **Strictly SQL-blocked for non-admin Staff** (`403`/`409 OWNER_CASH_INSUFFICIENT_DRAWER`, even if client spoofs `allowCashOverdraft: true`). **Owner / active Administrator** gets a `409 CASH_OVERDRAFT_CONFIRM_REQUIRED` gate; upon explicit confirmation (`allowCashOverdraft: true`), D1 permits `owner_cash_book.allow_overdraft = 1`, logs `CASH_DRAWER_OVERDRAFT_OVERRIDE` in `owner_audit_events`, and highlights the entry in Cash Reconciliation.
9. **Unified Cash ↔ Bank Double-Leg Engine + Optional Transfer Fee + Migration `0044`:**
   - Additive Shop D1 migration `staging-migrations/shop-owner-write/0044_owner_cash_bank_transfers_and_cash_overdraft.sql` (leaving `0017` untouched, with `hasTable` pre-0044 safety):
     - Creates `owner_cash_bank_transfers` (`transfer_id`, `operation_id UNIQUE`, `direction IN ('CashToBank','BankToCash')`, `bank_account_id REFERENCES owner_bank_accounts`, `bank_entry_id`, `cash_entry_id`, `amount_paisa > 0`, `charge_paisa >= 0`, `charge_entry_id`, `transfer_date`, `backdate_reason`, `reference_text`, `notes_text`, `is_reversed`, `actor_id`, `created_at_ms`).
     - Supports optional `charge_paisa` / `charge_entry_id` on Bank↔Bank transfers too.
     - Adds `allow_overdraft INTEGER NOT NULL DEFAULT 0 CHECK(allow_overdraft IN (0,1))` to `owner_cash_book` and updates `owner_cash_book_validate` trigger to verify SQL-time Owner/Administrator authority whenever `NEW.allow_overdraft = 1`.
   - Both `POST /api/owner/bank/transfers` (with `CASH_DRAWER`) and `POST /api/owner/bank/ledger/manual` (`Cash Deposit` / `Cash Withdrawal`) execute ONE atomic double-leg posting path updating `owner_bank_book` + `owner_cash_book` (+ optional `Bank Charge` fee leg, e.g., bKash `৳10,000` cash-out + `৳185` fee → Cash `+৳10,000`, bKash `-৳10,185`, `৳185` `Bank Charge`).
10. **Atomic 2-Sided (+Fee) Reversal:** Reversing a Cash↔Bank entry or transfer with fee atomically reverses ALL linked legs (`owner_bank_book`, `owner_cash_book` / destination bank, AND linked `charge_entry_id`) exactly once (`409` on second attempt). If reversal causes Cash Drawer overdraft: Staff blocked, Owner/Admin may confirm `allowCashOverdraft: true`.
11. **P&L & Daybook Parity:** `Bank Charge` (manual or transfer fee) counts as Expense in P&L; `Interest Received` counts as Other Income in P&L. `Cash Deposit`, `Cash Withdrawal`, `Transfer`, `Opening Balance`, and `Opening Balance Adjustment` have **`৳0` P&L impact** and are NEVER double-counted in Daybook (`Δ(Cash + ΣBanks) === -Σ(transfer_fees)`).
12. **Backdate, Lock Date & Staff RBAC:**
    - Any `entry_date !== Dhaka today (UTC+6)` requires non-empty `backdateReason` (`400` if blank). Backdated Cash↔Bank entries post into the currently open Cash Session with historical `entry_date`.
    - Enforce `lockDate` across Bank/Transfer/Manual/Reversal (Staff `403`; Owner requires explicit override + reason → `LOCK_DATE_OVERRIDE` audit).
    - Enforce Staff RBAC + SQL-time `owner_staff_sessions` & `shop_identity` on all `m08-owner-bank-cash-routes.ts` endpoints; map all business conflict statuses to `409` (never `503`).
13. **Non-Cash allowed when Cash Session closed + Negative-Cash Session Close:**
    - Pure Bank/MFS/Credit/Cheque sales, purchases, expenses, party payments, Bank↔Bank transfers, and Cheque Clear succeed when no Cash Session is open; ONLY Cash-touching legs require an open Cash Session (respecting `Require Cash Session`).
    - Closing a Cash Session with negative Expected Cash is allowed with red warning + mandatory reconciliation note; next session's Opening / `carried_opening_paisa` ALWAYS starts from **Actual Counted Cash (`>= ৳0`)**, never negative.
14. **Live Cash Session & Real Reconciliation Candidates:**
    - `CashSessionContext` runs in `mode: 'live'` under `integrationMode === 'shererp'`; reconciliation phase normalizes `'Opening' | 'Closing'`.
    - `readOwnerCashReconciliationCandidates` returns real session-window D1 cash transactions (cash sales, expenses, customer/supplier/vendor cash payments, Cash↔Bank legs, and highlighted `allow_overdraft = 1` entries), strictly excluding cash-session adjustments.
15. **Strict Backend `BNK-` Guards & Special Real-Shop Exceptions:**
    - Hard-reject (`400`/`409`) any online Bank/MFS/Card payment leg or Cheque `-> Cleared` without an active `BNK-...` account across V2 Sales, V2 Purchases (+Extra Costs), Supplier Payments, Cheques, Expenses, Returns, Vendors, Installments.
    - **Offline POS sync exception:** offline-queued sale referencing a `BNK-...` deactivated after capture commits to that original `bankAccountId` and writes `OFFLINE_INACTIVE_BANK_WARNING` in `owner_audit_events` (non-existent IDs still rejected `400`/`409`).
    - **Pending & Post-Dated Cheques:** Pending cheques have `৳0` bank balance impact; `chequeDate > Dhaka today` returns `409 EARLY_CHEQUE_CLEAR_CONFIRM_REQUIRED` until confirmed (`confirmEarlyClear: true`).
    - **Split Payment Change vs MFS Overpayment:** Cash excess → Change (net applied to Cash Book) or optional Advance; Bank/MFS excess → Advance (cash change return from MFS requires explicit warning + Cash Drawer debit subject to Cash Session & Staff/Owner guard).
    - **Closed-Session Bill Edit (`Cash ↔ Bank`):** Never mutates closed session history; posts net Cash delta into the currently open Cash Session with warning + mandatory edit `reason`.
    - **Historical Delete/Void/Reverse with Inactive Bank:** Allowed to post compensating reversal onto the original `bank_account_id` (even if now `Inactive`, with audit log); new transactions strictly block Inactive banks.

### C. Unified Party 7-Role Backbone, Split Refunds & Duplicate Phone (PR 3)
16. **Dual-Side `PTY-` ↔ Role Source ID Resolution:**
    - Frontend `Party` hydrates and preserves `sourceIds` (`Customer`, `Supplier`, `Vendor`, `Owner`, `Lender`, `Borrower`, `Payee`) and routes every role action to the correct endpoint & source ID (fixing Counter Supplier Pay routing!).
    - Backend shared `src/db/m03-owner-party-id-resolver.ts` accepts direct `CUS-/SUP-/VND-/FINP-` OR an unambiguous `PTY-...` mapped to exactly 1 active role link (`409` on 2+ ambiguous links, `404`/`409` on missing/inactive role). Zero cross-role auto-netting (ADR-007).
17. **Flexible Split Advance Refunds:** Customer & Supplier advance refunds can be paid from any active Cash/Bank/MFS account(s), including multi-leg splits, regardless of original advance receipt method.
18. **Duplicate Phone Strict Block + Confirmed Role Attachment (ADR-007 Safe):**
    - Multiple blank-phone parties are allowed.
    - Non-empty normalized phone matching an existing active party blocks creating a second party (`409 PARTY_DUPLICATE_PHONE_EXISTS` returning `{ existingPartyId, displayName, roles }`) and prompts explicit human confirmation to attach the new role to that existing party (zero silent auto-merge).

### D. Transaction Settings, Compact 2-Click UX & Dynamic 4-Plan Entitlements (PR 4)
19. **Live Transaction Settings & 2-Click Layout:**
    - **Daily Essentials Card (top — all tiers):** live `defaultBankId` & `defaultMobileId` (`BNK-...`, removing hardcoded `Dutch-Bangla Bank · 4582`), `enabledPaymentMethods` toggles (hiding disabled methods like `Card`/`Cheque` across POS/Purchases/Parties/Expenses; `Cash` always enabled), `Require Cash Session`, and `requireCustomerForDue`.
    - **Advanced Controls Section (with `Pro`/`Plus` badges):** `defaultMfsFeePercent` (auto-prefills transfer fee, editable per transfer), `backdateDays` (Staff limit; Owner override up to `lockDate`), `lockDate`, Staff RBAC/limits, discount/price caps, Cash Reconciliation & Owner Cash Overdraft.
    - Remove duplicate/cluttered Settings fields so owners reach essential settings in 2 clicks; persist to D1 `settings` table and block non-owner writes (`403`).
20. **Dynamic 4-Plan SaaS Entitlement Engine (`FREE`, `COUNTER`, `PRO`, `PLUS`):**
    - Preserve existing canonical Control DB `saas_plans` codes (`0019_control_saas_core.sql`): **`FREE`**, **`COUNTER`**, **`PRO`**, **`PLUS`** (zero breaking renames!).
    - Read ALL quotas & feature entitlements dynamically from `saas_plans.features_json` + per-shop `shop_feature_grants` overrides (ZERO hardcoded plan-name `if` checks; zero stale module cache so Platform Admin edits apply immediately):
      - **`FREE`:** Config-driven via `saas_plans.features_json` (ready for owner's final `FREE` feature list later with zero code refactor).
      - **`COUNTER` (+ `TRIAL` default):** Daily basic ERP, Cash + max **2 Bank/MFS accounts**, **0 staff (Owner-only / `max_users = 1`)**, Default Bank/MFS, payment method toggles, Cash Session, Require Customer for Due.
      - **`PRO`:** `COUNTER` + **Unlimited Bank/MFS**, **10 staff** (+ Owner), Transfers + Fee %, `backdateDays`, Cheques, Returns, Vendors, Installments, Staff RBAC, discount/price caps, full reports, print design.
      - **`PLUS`:** `PRO` + **Unlimited everything** (Bank/MFS, Staff, Multi-shop), 7-Role Unified Party, Cash Reconciliation + Owner Cash Overdraft, Lock Date + Audit, SMS/WhatsApp alerts, Offline Sync, Auto R2 Backup.
21. **Locked Feature UX, Backend `403` Enforcement & Downgrade/Expiry Safety:**
    - Locked `PRO`/`PLUS` UI entry points display Lock icon + plan badge and open a plain-Bangla upgrade card on click.
    - Backend strictly enforces `403 PLAN_UPGRADE_REQUIRED` / `403 PLAN_QUOTA_EXCEEDED` on every gated endpoint.
    - Downgrade (`PLUS`/`PRO` → `COUNTER`/`FREE`) or Expiry (`EXPIRED`) NEVER deletes data — existing banks/staff/cheques/vendors stay intact Read-Only and `cash-session/close` remains allowed.

---

## 3. Exact PR 1–4 Implementation & File Ownership Map

| PR | Branch | Primary Files Owned | New Test Suites |
|---|---|---|---|
| **PR 1** | `wave1/pr1-money-accounts-store-and-pickers` | `src/db/m03-owner-bank-cash.ts`, `frontend/hisabiq-ui/src/data/moneyAccountsStore.ts` (new), `shererp-live-store.ts`, `financePreviewStore.ts`, `usePosCart.ts`, `CheckoutPanel.tsx`, `Pos.tsx`, `PartyPaymentDialog.tsx`, `PartyFinanceDialog.tsx`, `PartyCreditRefundDialog.tsx`, `PartyTransactionDialog.tsx`, `purchasePaymentMethods.ts`, `PurchasePaymentPanel.tsx`, `PurchaseEditor.tsx`, `BillDialog.tsx`, `Expenses.tsx`, `Sales.tsx`, `VendorActionDialog.tsx`, `VendorClearDuePanel.tsx`, `InstallmentReceivePaymentDialog.tsx`, `Dashboard.tsx`, `Finance.tsx`, `Reconciliation.tsx` | `tests/wave1-pr1-money-accounts-unit.test.mjs`<br>`tests/wave1-pr1-pickers-contract.test.mjs`<br>`tests/integration/wave1-pr1-bank-accounts-workerd.spec.mjs` |
| **PR 2** | `wave1/pr2-strict-bank-guards-and-cash-bank-core` | `staging-migrations/shop-owner-write/0044_owner_cash_bank_transfers_and_cash_overdraft.sql` (new), `src/db/m03-owner-bank-cash.ts`, `src/modules/m08-owner-bank-cash-routes.ts`, `src/db/m03-owner-full-transactions-v2.ts`, `src/db/m08-owner-cheques.ts`, `src/db/m06-owner-sale-edit-and-customer-rules.ts`, `src/db/m03-owner-delete-engine.ts`, `src/db/m03-owner-expense-finance.ts`, `src/db/m03-owner-party-counter.ts`, `src/db/m03-owner-staff-vendors.ts`, `src/db/m03-owner-returns-edits.ts`, `src/db/m03-owner-analytics-snapshot.ts`, `src/modules/m03-local-cash-session-lifecycle.ts`, `src/modules/profit-report-read.ts`, `CashSessionContext.tsx`, `Finance.tsx`, `BankEntryTab.tsx`, `CounterWorkspace.tsx` | `tests/wave1-pr2-bank-cash-rules-unit.test.mjs`<br>`tests/integration/wave1-pr2-strict-bank-guards-workerd.spec.mjs`<br>`tests/integration/wave1-pr2-cash-bank-contra-workerd.spec.mjs`<br>`tests/integration/wave1-pr2-cash-overdraft-and-reconciliation-workerd.spec.mjs` |
| **PR 3** | `wave1/pr3-party-identity-backbone-and-conservation-suite` | `src/db/m03-owner-party-id-resolver.ts` (new), `src/db/m03-owner-parties-write.ts`, `src/db/m08-party-ledger-rules-engine.ts`, `src/db/m03-owner-party-counter.ts`, `src/db/m03-owner-staff-vendors.ts`, `src/db/m03-owner-expense-finance.ts`, `shererp-live-store.ts`, `Parties.tsx`, `CounterWorkspace.tsx` | `tests/wave1-pr3-party-identity-unit.test.mjs`<br>`tests/integration/wave1-pr3-party-id-resolution-workerd.spec.mjs`<br>`tests/integration/wave1-pr3-full-erp-conservation-workerd.spec.mjs` |
| **PR 4** | `wave1/pr4-transaction-settings-ux-clean-and-packages` | Additive Control D1 migration updating `saas_plans` feature keys/quotas cleanly (`FREE`/`COUNTER`/`PRO`/`PLUS` preserved), `src/modules/m14-subscription-guard.ts`, `src/db/m14-saas-commerce.ts`, `src/modules/m09-owner-settings-routes.ts`, `frontend/hisabiq-ui/src/settings/*`, locked-feature upgrade modal & plan badge UI | `tests/wave1-pr4-transaction-settings-unit.test.mjs`<br>`tests/integration/wave1-pr4-package-entitlements-workerd.spec.mjs` |

---

## 4. Exhaustive 3-Tier Extended Test Case Matrix (115+ Cases)

### PR 1 Test Suite (`29` Cases)
- **Tier 1A (`tests/wave1-pr1-money-accounts-unit.test.mjs`):**
  - `W1-PR1-U01`: Legacy Title-Case D1 bank payload (`'Bank Account ID'`, `'Account Name'`, `'Account Type'`, `'Current Balance'`, `'Opening Balance'`, `'Status'`) hydrates 100% of accounts (+ `CASH_DRAWER`), zero dropped.
  - `W1-PR1-U02`: Canonical camelCase D1 payload produces identical `MoneyAccount` shape.
  - `W1-PR1-U03`: Malformed rows (missing ID, empty name, `NaN`, `null`) skipped without crash.
  - `W1-PR1-U04`: `'MFS'` ↔ `'Mobile Banking'` round-trip (never coerced to `'Bank'`); `'CashEquivalent'` & `'Other'` preserved.
  - `W1-PR1-U05`: Negative OD bank balance (`-12500.50`) preserved without clamping to `0`.
  - `W1-PR1-U06`: Fresh live shop (`0` D1 banks) holds `CASH_DRAWER` only and ZERO demo banks (`acc-dbl`, `acc-bkash`, `acc-brac`, `acc-nagad`).
  - `W1-PR1-U07`: Demo/preview mode (`integrationMode !== 'shererp'`) remains isolated and functional.
  - `W1-PR1-U08`: Server-First Bank Create (`201 { id: 'BNK-000010' }`) propagates immediately to all subscribers without reload.
  - `W1-PR1-U09`: Rejected Bank Create (`400`/`403`/`409`/`500`/offline) inserts zero ghost accounts.
  - `W1-PR1-U10`: Bank Edit updates name/institution/number/type across all subscribed pickers immediately.
  - `W1-PR1-U11`: Bank Deactivate/Reactivate + non-zero balance confirmation warning; inactive hidden from new pickers, resolvable for historical views.
  - `W1-PR1-U12`: Strict type filter + provider sort (`Bank`/`Card` → active `Bank` only; `bKash` → active `MFS` with bKash first; `Nagad` → active `MFS` with Nagad first; `Cash` → `CASH_DRAWER`).
  - `W1-PR1-U13`: Zero-matching-account Disable matrix (`0+0` disables all non-Cash; `1 Bank + 0 MFS` enables Bank/Card & disables bKash/Nagad; `0 Bank + 1 MFS` enables bKash/Nagad & disables Bank/Card).
  - `W1-PR1-U14`: Privacy-safe outflow guard: dropdown labels NEVER include balance; Bank/MFS `outflow > balance` emits generic `BANK_OVERDRAFT_WARNING` without leaking balance figure; Cash `outflow > drawer` → Owner/Admin `{ requiresConfirm: true }`, Staff `{ allowed: false, code: 'STAFF_CASH_OVERDRAFT_BLOCKED' }`.
  - `W1-PR1-U15`: `invalidateSherErpDomains(['bank','cash','parties','dashboard'])` coalesces concurrent refreshes and retains valid data on transient network error.
- **Tier 1B (`tests/wave1-pr1-pickers-contract.test.mjs`):**
  - `W1-PR1-P01`..`W1-PR1-P07`: POS Checkout (single, split, Cheque `depositAccountId`, sale edit), Parties (all 4 dialogs), Purchases V2 (+Extra Costs & returns), Expenses (no random-bank fallback, multi-leg splits preserved), Sales & Returns (replaces free-text `<Input>`, sends `bankAccountId`), Vendors (dynamic live list, no import-time freeze), Installments.
  - `W1-PR1-P08`: Static + render regression guard verifying zero live-mode leakage of `acc-dbl`/`acc-bkash`/`Dutch-Bangla Bank · 4582`, `"Sample figures"`, `"Current preview session"`, `"Sample history"`, `"no bank posting"`, or `Sept 2026 DBBL/bKash`.
- **Tier 1C (`tests/integration/wave1-pr1-bank-accounts-workerd.spec.mjs`):**
  - `W1-PR1-D01`: Create `Bank`, `'Mobile Banking'`/`'MFS'`, `CashEquivalent`, `Other` → exact D1 `account_type` + dual-key `GET`.
  - `W1-PR1-D02`: Positive, zero, and negative OD `openingBalance` → `opening_paisa === current_balance_paisa`, `0` rows in `owner_cash_book` or P&L.
  - `W1-PR1-D03`: Duplicate `account_name` (case/trim-insensitive) or non-empty `account_number` → `409 Conflict`; multiple empty `account_number` allowed with distinct names.
  - `W1-PR1-D04`: Direct `openingBalance` edit allowed with `0` activity; blocked (`409`) after activity exists; audited `Opening Balance Adjustment` succeeds with `0` Cash/P&L impact.
  - `W1-PR1-D05`: Delete bank with ledger history blocked (`409`); Inactive/Reactivate preserves exact balance.
  - `W1-PR1-D06`: Invalid inputs (blank name, control chars, overflow > `MAX_PAISA`) → `400`, zero writes.

### PR 2 Test Suite (`29` Cases)
- **Tier 2A (`tests/wave1-pr2-bank-cash-rules-unit.test.mjs`):**
  - `W1-PR2-U01`: Exact integer paisa boundaries (`0.01`, `0.99`, `19.99`, `999999999.99`, `0`, `-0.01`, `10.999`, `0.1+0.2`).
  - `W1-PR2-U02`: Transfer fee boundaries (`0`, `18.50`, `-1`, `NaN`, `> MAX_PAISA`).
  - `W1-PR2-U03`: Asia/Dhaka (`UTC+6`) midnight backdate detection & mandatory `backdateReason`.
  - `W1-PR2-U04`: Live `CashSessionContext` (`mode === 'live'`) & reconciliation phase normalization (`Opening`/`Closing`).
  - `W1-PR2-U05`: HTTP status map (`201`/`200`/`400`/`403`/`404`/`409`, zero `503` leaks on business errors).
- **Tier 2B (`tests/integration/wave1-pr2-strict-bank-guards-workerd.spec.mjs`):**
  - `W1-PR2-G01`: V2 Sale missing/preview `bankAccountId` → `400`/`409`, zero sale/stock/customer writes.
  - `W1-PR2-G02`: V2 Sale online Inactive `BNK-` → `409`.
  - `W1-PR2-G03`: V2 Sale offline sync Inactive `BNK-` → `201` + `OFFLINE_INACTIVE_BANK_WARNING` audit; non-existent `BNK-999999` → `400`/`409`.
  - `W1-PR2-G04`: Split Cash+bKash change net Cash posting vs MFS overpayment → Advance (or confirmed Cash change debit with Cash Session/Staff guard).
  - `W1-PR2-G05`: Closed-Session Sale/Purchase edit (`Cash ↔ bKash`): requires `reason`, closed session immutable, net Cash delta posted to open session.
  - `W1-PR2-G06`: V2 Purchase & `extraCosts` missing/inactive `BNK-` → `400`/`409`; Bank overdraft (`-৳7,000`) → `201`.
  - `W1-PR2-G07`: Supplier Payment V2 strict `BNK-` + Bank overdraft allowed.
  - `W1-PR2-G08`: Cheque Pending (`Δ = ৳0`), missing `depositAccountId` `400`/`409`, Post-Dated `chequeDate > today` → `409 EARLY_CHEQUE_CLEAR_CONFIRM_REQUIRED` → `confirmEarlyClear: true` commits; `Cleared -> Bounced` restores Rule S02/P13 dues.
  - `W1-PR2-G09`: Closed Cash Session allows all non-Cash transactions; rejects Cash-touching legs (`409 session-required`).
  - `W1-PR2-G10`: Historical Delete/Void/Reverse succeeds against original `Inactive` bank account with audit log.
- **Tier 2C (`tests/integration/wave1-pr2-cash-bank-contra-workerd.spec.mjs`):**
  - `W1-PR2-C01`: Migration `0044` constraints, `0017` untouched, pre-0044 `hasTable` fallback.
  - `W1-PR2-C02`: `Cash → Bank` unified atomic batch via both Transfer (`CASH_DRAWER→BNK-1`) and Manual (`Cash Deposit`).
  - `W1-PR2-C03`: `Bank/MFS → Cash` with fee (`৳10,000 + ৳185` → Cash `+10,000`, MFS `-10,185`, linked `charge_entry_id`, overdraft allowed).
  - `W1-PR2-C04`: `Bank → Bank` with fee (`৳25`), `0` Cash Book rows, rejects same/inactive bank.
  - `W1-PR2-C05`: Atomic 2-sided (+Fee) reversal (all legs reversed together once; second reverse `409`; cash-overdraft Staff blocked / Owner confirmable).
  - `W1-PR2-C06`: `operationId` idempotency (`200 replayed`) + concurrent drawer race (exactly 1 winner, 0 negative drawer for Staff).
  - `W1-PR2-C07`: Backdate `backdateReason` + `lockDate` (Staff `403`, Owner without override `409`, Owner override `201` + `LOCK_DATE_OVERRIDE`).
  - `W1-PR2-C08`: Staff RBAC & Multi-Tenant SQL Auth Gate (`401`/`403`/`201`).
  - `W1-PR2-C09`: P&L (`Bank Charge` expense, `Interest Received` income; Contra/Opening `৳0`) + Daybook anti-double-counting (`Δ(Cash + ΣBanks) === -Σ(fees)`).
- **Tier 2D (`tests/integration/wave1-pr2-cash-overdraft-and-reconciliation-workerd.spec.mjs`):**
  - `W1-PR2-O01`: Staff cash overdraft attempt across ALL cash outflow modules (including spoofed `allowCashOverdraft: true`) → SQL trigger `403`/`409` block.
  - `W1-PR2-O02`: Owner/Admin without confirm flag → `409 CASH_OVERDRAFT_CONFIRM_REQUIRED`.
  - `W1-PR2-O03`: Owner/Admin with `allowCashOverdraft: true` → `201`, drawer `-৳3,000`, `allow_overdraft = 1`, `CASH_DRAWER_OVERDRAFT_OVERRIDE` audit.
  - `W1-PR2-O04`: Closing negative-Expected-Cash session (mandatory note) → next Opening = `MAX(0, actualCountedCash)` (never negative).
  - `W1-PR2-O05`: `readOwnerCashReconciliationCandidates` returns real session cash entries + `allow_overdraft = 1` highlights (excluding cash adjustments); save/reload explanation (`Opening`/`Closing`).

### PR 3 Test Suite (`10` Cases)
- **Tier 3A (`tests/wave1-pr3-party-identity-unit.test.mjs`):** `W1-PR3-U01` (7-role `sourceIds` + gross balances preserved), `W1-PR3-U02` (`Parties`/`Counter` role endpoint & ID routing), `W1-PR3-U03` (duplicate phone confirm-role-link UI flow).
- **Tier 3B (`tests/integration/wave1-pr3-party-id-resolution-workerd.spec.mjs`):** `W1-PR3-P01` (direct `CUS-/SUP-/VND-/FINP-`), `W1-PR3-P02` (unambiguous `PTY-` resolution), `W1-PR3-P03` (ambiguous 2+ links → `409`, inactive/missing role → `404`/`409`), `W1-PR3-P04` (duplicate phone `409 PARTY_DUPLICATE_PHONE_EXISTS` + confirmed role attach; blank phones allowed), `W1-PR3-P05` (split Customer & Supplier advance refunds), `W1-PR3-P06` (single `PTY-` with all 7 roles gross non-netting proof).
- **Tier 3C (`tests/integration/wave1-pr3-full-erp-conservation-workerd.spec.mjs`):** `W1-PR3-E01` — Full-business-day real-D1 transaction chain asserting exact 0-paisa conservation across Bank/MFS accounts, Cash Drawer, next-day Opening, Transfers+Fees, FIFO/COGS, 7-role gross Party balances, Daybook, Profit Report, and Balance Sheet.

### PR 4 Test Suite (`24` Cases)
- **Tier 4A (`tests/wave1-pr4-transaction-settings-unit.test.mjs`):**
  - `W1-PR4-S01`: Live `defaultBankId`/`defaultMobileId` (`BNK-` only; graceful fallback if deactivated).
  - `W1-PR4-S02`: `enabledPaymentMethods` toggles hide disabled methods across POS/Purchases/Parties/Expenses (`Cash` cannot be disabled).
  - `W1-PR4-S03`: `defaultMfsFeePercent` auto-prefill (`1.85%` on `৳10,000` → `৳185`, editable, bounds `0..25%`).
  - `W1-PR4-S04`: `backdateDays` enforcement (Staff blocked past limit; Owner override up to `lockDate`).
  - `W1-PR4-S05`: `requireCustomerForDue` toggle enforcement.
  - `W1-PR4-S06`: `Require Cash Session` live sync between Settings, `CashSessionContext`, and D1 `settings`.
  - `W1-PR4-S07`..`W1-PR4-S10`: Compact 2-click layout contract, D1 reload persistence, Staff write block (`403`), zero demo bank persistence in live mode.
- **Tier 4B (`tests/integration/wave1-pr4-package-entitlements-workerd.spec.mjs`):**
  - `W1-PR4-K01`: Canonical `FREE`, `COUNTER`, `PRO`, `PLUS` codes preserved in `saas_plans`.
  - `W1-PR4-K02`: 100% dynamic `features_json` evaluation (changing `FREE` config takes effect with zero code changes).
  - `W1-PR4-K03`: Per-shop `shop_feature_grants` override & revoke.
  - `W1-PR4-K04`: `TRIAL` defaults to `COUNTER` entitlements & quotas.
  - `W1-PR4-K05`..`W1-PR4-K07`: `COUNTER` caps (`maxBankAccounts = 2`, `0` staff, `403 PLAN_UPGRADE_REQUIRED` on `PRO`/`PLUS` APIs).
  - `W1-PR4-K08`: `PRO` unlocks unlimited banks, `10` staff (`11th` → `403 PLAN_QUOTA_EXCEEDED`), Transfers+Fee, Backdate, Cheques, Returns, Vendors, Installments, Staff RBAC; `PLUS` features remain `403`.
  - `W1-PR4-K09`: `PLUS` unlocks all features & unlimited quotas.
  - `W1-PR4-K10`..`W1-PR4-K11`: Downgrade (`PLUS`/`PRO` → `COUNTER`) & `EXPIRED`/`GRACE` preserve 100% historical data Read-Only and allow `cash-session/close`.
  - `W1-PR4-K12`..`W1-PR4-K14`: UI Lock badge + Bangla upgrade card contract, multi-tenant plan isolation, immediate Platform Admin plan edit propagation (no stale cache).

---

## 5. Mandatory Verification & Release Gates Per PR
1. **Superpowers TDD:** Commit/record RED failing tests first, then implement minimal KISS changes to turn GREEN.
2. **Full CI:** `npm test`, `npm run typecheck:worker`, `npm run build:hisabiq-ui`, `npm run docs:check`, and all real `workerd` D1 specs.
3. **Playwright Visual QA (PR 1, PR 2, PR 4):** Before/after screenshots across `320px`, `390px`, `768px`, `1024px`, `1440px` (light/dark, EN/BN), visually inspected and attached to the PR.
4. **Remote D1 Safety:** No remote/production D1 migration or cutover without explicit owner approval and backup/rollback procedure.
