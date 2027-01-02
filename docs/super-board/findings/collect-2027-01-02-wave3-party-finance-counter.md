# Super-Board `super-collect` Findings — Wave 3: Unified Party 7-Role Combined Ledger, Payee Bulk `Pay Due`, Full Finance Ledger (`0046`/`0026`) & Live Counter Cockpit

- **Date:** 2027-01-02
- **Active Lane:** `super-collect` (Triage & Source Verification)
- **Audited Base SHA:** `8e6ebc537c6858597f47edff2dca0a2895304191` (`main`, post-Wave 2 Stage C `#1292` and Wave 3 Master Plan `#1293`)
- **Authoritative Spec:** [`docs/superpowers/plans/2027-01-02-wave3-party-ledger-finance-and-counter.md`](../../superpowers/plans/2027-01-02-wave3-party-ledger-finance-and-counter.md) (`25` locked Bangla `/grill-me` rules: `1A–5A`, `6B`, `7A–10A`, `11B`, `12B`, `13A–25A`; `44`-case 3-tier verification matrix `W3-U01..U18`, `W3-D01..D17`, `W3-E01`, `W3-PW-01..08`)
- **Workflow & Verification Policy:** Strict `super-board-workflow` (`super-collect` → `super-build` RED→GREEN Draft PRs → `super-qa` + `pr-security-review` → adversarial `super-review` → squash-merge on exact-head green GitHub Actions CI + Playwright `1440×900` & `390×844` screenshot artifacts via `.github/workflows/hisabiq-react-ui-qa.yml`).

---

## 1. Verified Source Findings (`main@8e6ebc53`)

Every finding below was verified directly against `shuvodelux-commits/SherERP_Cloud` at `main@8e6ebc53` via GitHub MCP Server (`search_code` & directory/blob inspection):

| ID | Verified File & Blob SHA | Verified Symbol / Code Evidence | Impact & Required Fix |
|---|---|---|---|
| **F-W3-01** | `staging-migrations/shop-owner-write/` (`0045` latest) & `src/provisioning/shop-pool-bootstrap.ts` (`7ecb1b8f`) | Latest shop migration is `0045_owner_expense_vouchers_due_and_payments.sql`; `owner_finance_transactions` (`0018`) lacks `operation_id`, `payments_json`, `reversed_at_ms`, `reversal_reason`, and child `owner_finance_payments`; `UPGRADE_SENTINEL_TABLES` ends at `0045`. | Add strictly additive Shop D1 migration `0046_owner_finance_multileg_and_reversal.sql` (preserving `0018` `status IN ('Active','Cancelled')` & `payment_method IN ('Cash','Bank')`) and register `owner_finance_payments` in `UPGRADE_SENTINEL_TABLES` with idempotent `ALTER TABLE ADD COLUMN` filtering. |
| **F-W3-02** | `staging-migrations/platform-onboarding/` (`0025` latest), `scripts/portable-account-config.mjs` (`182479ca`), `src/modules/m14-subscription-guard.ts` (`a3fb707e`) | `CONTROL_D1_MIGRATIONS` ends at `0025_control_wave1_4plan_entitlements.sql` (`saas_plan_quotas`); `m14-subscription-guard.ts` evaluates `403 PLAN_UPGRADE_REQUIRED` dynamically from `saas_plans.features_json`, but Wave 3 keys (`finance.loans`, `expenses.bulk_pay_due`, `counter.cockpit`) are not yet cataloged or seeded on `PRO`/`PLUS`. | Add additive idempotent Control D1 migration `0026_control_wave3_finance_counter_features.sql` (`saas_plan_feature_catalog` sentinel + `json_insert` with `json_each` guard), register `0026` in `CONTROL_D1_MIGRATIONS`, and enforce granular keys per Rules `#10A` & `#21A`. |
| **F-W3-03** | `src/db/m03-owner-expense-finance.ts` (`60fd3939`), `src/modules/m08-owner-expense-finance-routes.ts` (`02f4e684`), `src/modules/balance-sheet-report-read.ts` (`3cca6783`) | Exposes only `addOwnerFinanceTransaction` (`POST /api/owner/finance/transactions`) and `readOwnerFinanceLedger` (`POST /api/owner/finance/ledger`); zero `/transactions/update`, `/transactions/reverse`, loan overpayment `409` confirmation gate, or Balance Sheet overpaid-loan / owner-advance reclassification in `projectBalanceSheetReport`. | Implement multi-leg Finance create/update/reverse (`0046` + pre-`0046` fallback), `409 LOAN_OVERPAYMENT_CONFIRM_REQUIRED`, `lockDate`/`backdateDays` parity, Owner-only audited Opening Finance edit/reverse, and opt-in Balance Sheet reclassification (`#5A, #6B, #7A, #11B, #14A, #16A, #18A, #22A, #23A, #25A`) preserving frozen M09 GAS fixtures. |
| **F-W3-04** | `src/auth/m04-staff-rbac-policy.ts` (`69edd396`), `src/modules/m09-owner-analytics-routes.ts` (`e58733f6`) | `m04-staff-rbac-policy.ts` defines `finance: ['finance', 'accounts', 'bank']`, allowing a Staff user with `bank`-only permission to read/write Capital, Drawings, and Loans; `/api/owner/finance/transactions/reverse` is unmapped; Daybook routes (`projectDayBookCompleteSnapshot`) do not strip Finance rows for unauthorized Staff. | **Security / RBAC Fix (`#9A`, `#20A`):** Narrow `finance` aliases to `['finance']` only, map `/api/owner/finance/transactions/reverse` → `finance:delete`, enforce explicit `hasStaffModulePermission(..., 'finance', ...)` inside `/api/owner/finance/*`, and strip `financeTransactions` server-side from Daybook & Combined Ledger when Staff lacks `finance:view`. |
| **F-W3-05** | `src/modules/m08-party-ledger-rules-routes.ts` (`7140777f`), `src/db/m08-party-ledger-rules-engine.ts` (`ae5737a5`), `src/db/m03-owner-parties-read.ts` (`70572573`) | `POST /api/owner/parties/:partyId/combined-ledger` calls `readOwnerPartyCombinedLedger`, but does not yet return non-netting `roleLedgers` with `0045` Payee Due Expense/`Pay Due` rows & `includeCancelled` toggle, and there is no `/api/owner/expenses/payee-pay-due` bulk settlement or `paymentId`-level dual void. | Add `POST /api/owner/expenses/payee-pay-due` (FIFO + manual deterministic slicing, leg `#0`-only `operation_id`), extend `/api/owner/expenses/pay-due/void` for both `settlementId` and `paymentId`, and extend `combined-ledger`/`statement` with non-netting `roleLedgers` (`#1A, #3A, #12B, #13A, #24A`). |
| **F-W3-06** | `frontend/hisabiq-ui/src/integration/shererp-live-store.ts` (`e804ac62`) | `fetchSherErpPartyCombinedLedger` & `fetchSherErpPartyStatement` are exported with zero UI callers; live boot leaves `financeTransactions` empty (`[]`) unless `preserveSessionSources` is set; Finance mutations call raw `sendOwnerWrite('/api/owner/finance/transactions', { ...added })` with no Server-First `409` handling or Bulk Payee `Pay Due` adapters. | Add pure `wave3WorkflowHelpers.ts` (already scaffolded in Draft PR `#1295`) and wire Finance ledger hydration + Server-First Finance create/update/reverse, Bulk Payee `Pay Due`/dual void, and normalized Combined Ledger adapters in `shererp-live-store.ts`. |
| **F-W3-07** | `frontend/hisabiq-ui/src/components/parties/PartyStatementDialog.tsx` (`59c7d60d`), `PartyDetail.tsx` (`ae149924`), `PartyDetailResponsive.tsx` (`95c50508`), `PartyFinanceDialog.tsx` (`5f0d9b5c`), `FinanceRecordDialogs.tsx` (`a80f94b4`) | `PartyStatementDialog.tsx` already imports `printElement` from `printing/printDocument.ts` (`b2c0d4e5`) but only branches `paperSize === '80mm'` (missing `58mm` & compact thermal layout); no `PartyPayeeBulkPayDueDialog.tsx`; `PartyDetail*` lacks role-separated tabs + `All Activity` + `Show Cancelled` toggle + strict `+ Add Role` gate; `FinanceRecordDialogs` lacks multi-leg edit/reverse & `409` loan overpayment confirm UX. | Build decoupled, pure prop-driven dialogs & Party detail upgrades reusing `printElement` (`A4`, `58mm`, `80mm`) with zero imports from unmerged Lane 2 store exports (`#1A, #2A, #3A, #5A, #7A, #13A, #17A, #19A`). |
| **F-W3-08** | `frontend/hisabiq-ui/src/pages/Parties.tsx` (`6c797e53`), `Finance.tsx` (`ee866c06`), `frontend/hisabiq-ui/src/components/finance/CounterWorkspace.tsx` (`ff6cd9cb`) | `Parties.tsx` dispatches preview-only `dispatchPartyPreview({ type: 'record-finance' })` and renders synthetic `OPEN-ROLE` rows; `CounterWorkspace.tsx` uses local `setAccounts` + preview action handlers instead of Server-First 5-modal cockpit + live Mini Daybook Feed (`ConnectedCounterReadWorkspace.tsx` & `ConnectedCounterSinglePayment.tsx` stay untouched for legacy `connected` mode). | Wire live stores/dialogs into `Parties.tsx`, `Finance.tsx`, and live `shererp` `CounterWorkspace.tsx` (5 in-page modals, closed-session banner with non-cash active, Mini Daybook Feed, `COUNTER`/`PRO`/`PLUS` lock UX). |

---

## 2. Active Implementation Wave — Immediate Tickets (`SB-W3-01` .. `SB-W3-05`)

Per `super-collect` lane routing, the first **5 focused, independently mergeable tickets** are staged for immediate `super-build` → `super-qa` + `pr-security-review` → `super-review` execution:

### `SB-W3-01` — Additive Shop `0046` + Control `0026` Migrations & Bootstrap Idempotency
- **Branch / Draft PR:** `wave3/lane1-finance-0046-bulk-payee-and-ledger` (**existing Draft PR `#1294`**, `638aabea`, currently `82/82` CI green on both SQL files)
- **Rules:** `#4A`, `#21A`
- **Exclusive Files:**
  - `staging-migrations/shop-owner-write/0046_owner_finance_multileg_and_reversal.sql` *(pushed)*
  - `staging-migrations/platform-onboarding/0026_control_wave3_finance_counter_features.sql` *(pushed)*
  - `scripts/portable-account-config.mjs` *(register `0026` with sentinel `saas_plan_feature_catalog`)*
  - `src/provisioning/shop-pool-bootstrap.ts` *(register `owner_finance_payments` + idempotent `0046` column guard)*
  - `tests/integration/wave3-sb01-migrations-0046-0026-workerd.spec.mjs` *(new — `W3-D01`, `W3-D16`)*
- **Acceptance & Security Gate:** Both migrations double-apply cleanly in `:memory:` SQLite & local Workerd D1; `0018` untouched; custom admin `features_json` edits preserved; zero remote D1 writes.

### `SB-W3-02` — Multi-Leg Finance Lifecycle (Create/Edit/Reverse), Overpayment Gate, Balance Sheet Reclassification & Strict Finance RBAC/Plan Guards
- **Branch:** `feat/sb-w3-02-finance-multileg-rbac-and-balance-sheet` *(depends on `SB-W3-01` merged)*
- **Rules:** `#5A`, `#6B`, `#7A`, `#9A`, `#10A`, `#11B`, `#14A`, `#16A`, `#18A`, `#22A`, `#23A`, `#25A`
- **Exclusive Files:**
  - `src/db/m03-owner-expense-finance.ts` *(Finance functions only)*
  - `src/modules/m08-owner-expense-finance-routes.ts` *(`/api/owner/finance/*` routes)*
  - `src/modules/balance-sheet-report-read.ts` *(opt-in `18A`/`25A` reclassification; frozen M09 GAS tests untouched)*
  - `src/db/m03-owner-analytics-snapshot.ts` *(Daybook/P&L Finance parity)*
  - `src/auth/m04-staff-rbac-policy.ts` *(narrow `finance` aliases to `['finance']`; map `/reverse` → `finance:delete`)*
  - `src/modules/m14-subscription-guard.ts` *(`finance.loans`, `counter.cockpit`, `expenses.bulk_pay_due` checks)*
  - `tests/integration/wave3-sb02-finance-multileg-rbac-workerd.spec.mjs` *(new — `W3-D02..D09`, `W3-D13..D15`, `W3-D17`)*
- **Acceptance & Security Gate (`pr-security-review` critical):** `bank`-only Staff receives `403` on all Finance endpoints; SQL cash-overdraft trigger hard-blocks Staff even with spoofed `confirmCashOverdraft`; cross-shop tokens denied `403`; `owner_finance_transactions.status` only ever `'Active' | 'Cancelled'`; `0`-paisa drift across Cash/Bank/Balance Sheet.

### `SB-W3-03` — Payee Bulk `Pay Due`, Dual-Granularity Void, 7-Role Combined Ledger `roleLedgers` & Server-Side Daybook Staff Redaction
- **Branch:** `feat/sb-w3-03-bulk-payee-and-combined-ledger` *(depends on `SB-W3-01` merged)*
- **Rules:** `#1A`, `#3A`, `#9A`, `#10A`, `#12B`, `#13A`, `#20A`, `#24A`
- **Exclusive Files:**
  - `src/db/m03-owner-expense-finance.ts` *(Bulk Payee `Pay Due` & dual void helpers)*
  - `src/modules/m08-owner-expense-finance-routes.ts` *(`/api/owner/expenses/payee-pay-due` & extended `/pay-due/void`)*
  - `src/db/m03-owner-parties-read.ts`
  - `src/db/m08-party-ledger-rules-engine.ts`
  - `src/modules/m08-party-ledger-rules-routes.ts`
  - `src/modules/m09-owner-analytics-routes.ts` *(strip `financeTransactions` from Daybook for Staff lacking `finance:view`)*
  - `tests/integration/wave3-sb03-payee-bulk-and-ledger-workerd.spec.mjs` *(new — `W3-D10..D12` + Staff Daybook redaction)*
- **Acceptance & Security Gate:** Leg `#0`-only `operation_id` satisfies `0045` unique index; dual void (`paymentId` vs `settlementId`) maintains `0`-paisa drift & `409` on double-void; `roleLedgers` never auto-nets across ADR-007 roles; single-role Customer/Supplier allowed on `COUNTER`, multi-role/timeline gated on `PLUS` (`parties.unified_7role`).

### `SB-W3-04` — Pure `wave3WorkflowHelpers.ts` & Live Store Finance/Party/Payee Adapters
- **Branch / Draft PR:** `wave3/lane2-live-store-finance-party-adapters` (**existing Draft PR `#1295`**, `2a4b7876`, currently `83/83` CI green on `wave3WorkflowHelpers.ts` + `W3-U01`/`U04`/`U06`)
- **Rules:** `#1A–#7A`, `#11B`, `#12B`, `#13A`, `#17A`
- **Exclusive Files:**
  - `frontend/hisabiq-ui/src/utils/wave3WorkflowHelpers.ts` *(pushed)*
  - `frontend/hisabiq-ui/src/integration/shererp-live-store.ts` *(Finance ledger boot + `hydrateSherErpFinanceLedger`, Server-First Finance create/update/reverse, Bulk Payee `Pay Due`/dual void, normalized `fetchSherErpPartyCombinedLedger`)*
  - `tests/wave3-lane2-store-and-helpers.test.mjs` *(`W3-U01..U06`)*
- **Acceptance & Security Gate:** Zero duplicate exports; zero ghost rows on `409` (`LOAN_OVERPAYMENT_CONFIRM_REQUIRED`, `CASH_OVERDRAFT_CONFIRM_REQUIRED`, `LOCK_DATE_WARNING`); full `npm run build:hisabiq-ui` & GitHub Actions CI green.

### `SB-W3-05` — Decoupled Prop-Driven Party Statement (A4/58mm/80mm), Payee Bulk `Pay Due` & Finance Dialogs
- **Branch:** `feat/sb-w3-05-party-statement-and-finance-dialogs` *(parallelizable with `SB-W3-01..04`; zero imports from unmerged `SB-W3-04` store exports)*
- **Rules:** `#1A`, `#2A`, `#3A`, `#5A`, `#7A`, `#13A`, `#17A`, `#19A`
- **Exclusive Files:**
  - `frontend/hisabiq-ui/src/components/parties/PartyPayeeBulkPayDueDialog.tsx` *(new)*
  - `frontend/hisabiq-ui/src/components/parties/PartyStatementDialog.tsx` *(add `58mm` + compact thermal & Active-only layout via `printElement`)*
  - `frontend/hisabiq-ui/src/components/parties/PartyDetail.tsx` & `PartyDetailResponsive.tsx` *(role tabs + `All Activity` + `Show Cancelled` toggle + `+ Add Role` gate)*
  - `frontend/hisabiq-ui/src/components/parties/PartyFinanceDialog.tsx`
  - `frontend/hisabiq-ui/src/components/finance/FinanceRecordDialogs.tsx` *(multi-leg split, single-Owner auto-select, edit reversal warning, `409` overpayment/overdraft & reverse dialogs)*
  - `tests/wave3-lane3-party-and-finance-dialogs.test.mjs` *(new — `W3-U07..U12`)*
- **Acceptance & UI Gate:** `W3-U07..U12` green + GitHub Actions Playwright screenshot artifacts (`1440×900` & `390×844`) verified in `super-qa`.

---

## 3. Prioritized Backlog Wave (Queued After `SB-W3-01` .. `SB-W3-05` Merge)

| Ticket | Scope & Rules | Primary Files | Verification Gate |
|---|---|---|---|
| **`SB-W3-06`** | Live `Parties.tsx`, `Finance.tsx` & Unified Server-First `CounterWorkspace.tsx` Cockpit (5 in-page modals, closed-session banner + non-cash active, Mini Daybook Feed, `COUNTER`/`PRO`/`PLUS` lock UX; legacy `ConnectedCounter*` untouched) | `frontend/hisabiq-ui/src/pages/Parties.tsx`, `Finance.tsx`, `components/finance/CounterWorkspace.tsx`, `tests/wave3-lane4-counter-and-pages-contract.test.mjs` | `W3-U13..U18` + GitHub Actions Playwright (`1440×900`, `390×844`, Light/Dark, EN/BN) + `pr-security-review` |
| **`SB-W3-07`** | Real-D1 `0001..0046` + `0026` Conservation Proof (`W3-E01`: `Assets + TotalActiveExpenses === Liabilities + OwnerCapital`), Full 5-Breakpoint Playwright Browser QA (`W3-PW-01..08`), Visual Report & `PROJECT.md` Handoff | `tests/integration/wave3-full-party-finance-conservation-workerd.spec.mjs`, `qa/wave3-party-finance-counter-browser.spec.mjs`, `docs/reviews/wave3-ui-refine/REPORT.md`, `PROJECT.md` | `W3-E01` (`0`-paisa drift, `PRAGMA quick_check = ok`, `foreign_key_check = []`) + `W3-PW-01..08` + CI screenshot artifacts |
| **`ui-refine-loop`** *(Optional, Standalone)* | Bounded Impeccable visual critique & polish on Parties/Finance/Counter views | Only if explicitly invoked by owner after `SB-W3-06`/`SB-W3-07` | Before vs. After `1440px`/`390px` Light/Dark Playwright verification table |
| **Stage C Cutover** *(Owner-Authorized)* | Remote D1 cutover of Control `0026` + Shop `0046` (`shererp-shop-001`, `hisabiq-shop-pool-01`, `hisabiq-shop-pool-02`) | Operator-run post-`SB-W3-07` merge | Pre/post Cloudflare Time Travel bookmarks, `chmod 600` SQL backups + SHA-256, `:memory:` SQLite rehearsal, `PRAGMA` checks, `PROJECT.md` handoff PR |

---

## 4. Non-Negotiable Guardrails (`AGENTS.md` / `ADR-007`)

1. **Zero forbidden edits:** Never modify `legacy/source/**`, `wrangler.*.jsonc`, or `src/rpc/**`; preserve every frozen M13 backend export and `node scripts/audit-m03-run2-acceptance.mjs --check` (`0` violations).
2. **Zero remote D1 mutations in ticket PRs:** Both `0046` and `0026` are local/CI verified only until explicit owner authorization in Stage C.
3. **Strict TDD & Review Independence:** Every ticket (`SB-W3-01..07`) opens as a Draft PR with RED→GREEN tests, passes 100% exact-head GitHub Actions CI, completes `super-qa` + `pr-security-review` + adversarial `super-review`, and merges via `merge_pull_request` pinned to `expectedHeadSha`.
