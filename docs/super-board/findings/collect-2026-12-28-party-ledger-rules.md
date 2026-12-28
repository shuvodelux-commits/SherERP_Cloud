# super-collect — Party Ledger, 7-Role Combined Balance, Day-Window RBAC & Statement Print Rules

- **Date:** 2026-12-28
- **Lane:** `super-collect`
- **Baseline:** `main@02ea708c` (`0` open PRs; PRs `#1237`–`#1243` merged)
- **User Guide Spec:** [`docs/user-guide/hisabiq-party-ledger-and-permissions-guide.md`](../../user-guide/hisabiq-party-ledger-and-permissions-guide.md)
- **UI Design Constraint (Hard Rule):** **100/100 HisabIQ UI Parity** — preserve existing HisabIQ tokens, typography, borders, Style 2 Avatar Halo, and clean white card layout across Desktop (`1440px`), Tablet, and Mobile (`390px`); additive controls only, zero layout overhaul.

---

## 1. Locked Business Rules (Round 1 + Round 2 + Additional Requirements)

| Rule | Area | Locked Specification |
|---|---|---|
| **1A + R2-1A/2A/3A** | **7-Role Identity, Selectable Combined Balance & Contra Offset** | Preserve 7 independent gross role accounts (`Customer`, `Supplier`, `Vendor`, `Owner`, `Lender`, `Borrower`, `Payee`) per `ADR-007`. Add **Combined View** allowing selection of any role subset (defaulting *Select All* to the 5 trading/debt roles; `Owner` & `Payee` unchecked by default) with a color-coded plain-language direction badge (*You will receive / You will pay*) + formula breakdown. Allow explicit non-cash **Contra / Offset** vouchers between Receivable and Payable sides of the same Party (blocking `Owner` Equity from auto-offset). |
| **2A** | **Opening Balance Edit** | Editable anytime by Owner or explicitly permitted user with **mandatory reason** and immutable before/after audit log; dynamically recomputes running balances. |
| **3A** | **Party Delete vs. Archive** | Block hard-delete if **any** ledger/transaction history exists; allow **Archive / Deactivate** only when all role balances are `৳0`. |
| **4A** | **Hybrid Invoice / Bill Allocation** | Support both manual selection of specific unpaid invoice(s)/bill(s) AND lump-sum **FIFO (oldest unpaid first)** allocation inside a collapsed progressive-disclosure panel (`R2-12A`). |
| **5A + R2-4A** | **Settlement Discount / Waiver (`ছাড়`)** | Optional Discount/Waiver field inside Receive/Pay modal; displays as 1 clean receipt row showing **`Settlement Discount -৳X`** under the same voucher reference, posting cash/bank strictly to Cash/Bank Book and discount to P&L *Discount Allowed/Received*. |
| **6A** | **Overpayment on Party Counter** | When payment/collection exceeds open due/payable, reveal optional toggle *"Keep ৳X excess as Party Advance"* (mirroring POS Rule `5bB`). |
| **7A** | **Multi-Method Split Receipts** | Support multiple payment legs (`Cash + bKash + Bank`) under one receipt voucher number atomically. |
| **8A** | **Using Party Advance** | Show available Advance prominently with opt-in editable amount + 1-click **Apply Max** (never silently auto-deducted). |
| **9B + R2-5A** | **Freedom-Mode Return Settlement** | Let user freely choose *Reduce Due*, *Keep as Advance*, or *Cash/Bank Refund*; show bilingual amber caution + 1-click confirmation when issuing Cash/Bank refund while open Due exists. |
| **10A** | **Atomic Edit & Void on Party Transactions** | Support both **Edit** and **Void/Delete** directly from Party Ledger rows across transactions, atomically reconciling Party balance, invoice/bill allocations, Cash/Bank accounts, and booking closed Cash Session cash deltas into today's open session. |
| **11A** | **Cash-Only Cash Session Gate** | When `Require Cash Session` is ON, only **Cash** legs require an open Cash Session; Bank, MFS, Advance, Contra Offset, and Discount Waiver stay allowed. |
| **12A** | **Backdating & Chronological `B/F` Statements** | Permission-gated backdated entries; statements sort chronologically by `entry_date` and compute exact dynamic **Brought Forward (`B/F`)** + running balance for any date range. |
| **13A** | **Manual Adjustment & Bad Debt Write-Off** | Owner/permitted Manual Adjustment (mandatory reason) + Bad Debt Write-Off hitting Party Ledger & P&L Expense (never Cash Book). |
| **14A + R2-8A/9A** | **Settings `View / Edit / Delete` Day-Windows & RBAC** | Per-Role defaults + optional per-User overrides in **Settings** (`None`, `Today (0d)`, `1d`, `3d`, `7d`, `15d`, `30d`, `90d`, `Unlimited`) enforced server-side across **all financial transactions** (Parties/Payments, Sales, Purchases, Returns, Expenses, Finance). `View Window` clips older rows into one server-computed **`Brought Forward (B/F)`** line so displayed Current Due always stays exact. |
| **R2-6B** | **Cheque Immediate Due Reduction + Bounce Reversal** | Receiving/issuing a Cheque immediately adjusts Party Due; marking the Cheque **Bounced** automatically posts an atomic reversal restoring Party Due (+ optional bounce charge). |
| **R2-7A** | **Clean Customer Statement & View** | Customers see **zero** edited-invoice noise, voided rows, or internal adjustment clutter — only the clean final net entries explaining how the final balance appeared. Owner/staff have an optional **"Show voided / audit"** toolbar toggle. |
| **UI-SMS & Print** | **SMS Reminder & Store-Header Statement Print** | 1-tap bilingual **SMS Reminder / Payment Receipt SMS / WhatsApp Share** directly from Party Ledger; **Statement Print** mirrors the shop's active 6-design Invoice Studio header & styling (`Standard`, `Classic`, `Compact`, `Modern`, `Elegant`, `Bold`) using **"Customer Statement / Supplier Statement / Account Statement"** (never printing the word `"Invoice"`). |

---

## 2. Verified Codebase Findings (`main@02ea708c`)

Every finding below was verified directly against `main@02ea708c` via GitHub MCP Server:

### `SB-PARTY-F01` (High) — Missing Selectable Multi-Role Combined Balance & Non-Cash Contra / Offset Engine
- **Evidence:** `src/db/m03-owner-parties-read.ts` (`sortEntryRoles`, per-role ledger reads) and `frontend/hisabiq-ui/src/components/parties/PartyDetail.tsx` display one active `relationship` at a time. There is no selectable multi-role combined balance calculator (`Customer + Supplier + Vendor + Borrower + Lender`, with `Owner`/`Payee` unchecked by default), no color-coded direction badge, and no atomic `POST /api/owner/parties/:partyId/contra-offset` + void/reversal flow.

### `SB-PARTY-F02` (High) — Missing Split Receipts, Hybrid Invoice/Bill Allocation, Overpayment Toggle & In-Place Receipt Edit/Void
- **Evidence:** `src/db/m03-owner-party-counter.ts` supports single-method Customer payment (`discount_paisa` present), advance refund, and Supplier cash pay, but lacks multi-leg split receipts (`7A`), hybrid manual-bill/FIFO allocation (`4A`), overpayment advance toggle (`6A`), voucher-linked `Settlement Discount` sub-line rendering (`R2-4A`), and atomic Edit/Void for posted party payments with closed Cash Session delta booking (`10A`, `11A`).

### `SB-PARTY-F03` (High) — Missing Cheque Immediate-Due-Reduction + Bounce Reversal, Permission-Gated Opening Edit & Bad Debt
- **Evidence:** `src/db/m08-owner-cheques.ts` and `src/db/m03-owner-parties-write.ts` do not yet enforce `R2-6B` (immediate due reduction on cheque receipt + atomic balance reversal on bounce), `2A` (permission-gated opening balance edit with mandatory reason), `3A` (zero-balance archive guard across all 7 roles), or `13A` (Manual Adjustment + Bad Debt Write-Off).

### `SB-PARTY-F04` (Critical — Security/RBAC) — Day-Window RBAC Covers `delete` Only on 3 Routes
- **Evidence:** `src/auth/m04-staff-rbac-policy.ts` currently defines only `evaluateStaffDeleteWindow`, wired solely on 3 routes (`src/modules/m06-owner-full-transactions-v2-routes.ts` `v2/sales/void`, `src/modules/m07-owner-returns-edits-routes.ts` `returns/delete` & `purchase-returns/delete`). There is no `evaluateStaffViewWindow` (with server-side `B/F` rollup per `R2-9A`), no `evaluateStaffEditWindow`, no coverage across Party payments/adjustments/Purchases/Expenses/Finance, and no Settings per-Role + per-User `View / Edit / Delete` day-window matrix (`R2-8A`).

### `SB-PARTY-F05` (High — UI/UX & Statement Print) — Statement Print Design, Clean Customer View, Row Edit/Delete & SMS Polish
- **Evidence:** `frontend/hisabiq-ui/src/components/parties/PartyStatementDialog.tsx` renders a plain bordered table instead of adopting the shop's active 6-design Invoice Studio header & styling with **"Customer Statement / Account Statement"** (zero `"Invoice"` text). `PartyDetail.tsx` & `PartyLedgerRowActions.tsx` need clean customer-view filtering (`R2-7A`, hiding voided/edited-noise by default), unified direct Edit/Delete/Void actions (gated by day-windows), and 1-tap SMS Reminder / WhatsApp share — all strictly within the existing HisabIQ UI (`100/100` visual parity).

### `SB-PARTY-F06` (Critical — Test Coverage) — End-to-End Cross-Module POS → Lots → Party Ledger Transaction Suite
- **Evidence:** Existing party tests (`tests/m03-owner-parties-full-workflows.test.mjs`, `tests/m03-owner-phase3-party-counter-atomic.test.mjs`, `tests/m08-owner-party-counter-routes.test.mjs`) test isolated slices. We must build an exhaustive cross-module business transaction & extended unit suite proving `100/100` conservation from **Purchase → 3-Mode Lot Pricing → POS Sale (Paid/Partial/Due/Overpayment/Split) → Sale Edit → Sales Return → Party Collection (Split + FIFO/Manual + Discount + Advance) → Receipt Edit/Void → Cheque Clear/Bounce → Multi-Role Combined Balance & Contra Offset → Bad Debt/Manual Adjustment → Backdated `B/F` Statement → View/Edit/Delete Day-Window RBAC**.

---

## 3. Scoped `/super-board` Implementation Wave (Strict RED → GREEN)

| Ticket | Scope | Primary Files |
|---|---|---|
| **`SB-PARTY-01`** | Locked 26-rule Party Ledger Spec, User Guide & `super-collect` Findings (this PR) | `docs/super-board/findings/collect-2026-12-28-party-ledger-rules.md`, `docs/user-guide/hisabiq-party-ledger-and-permissions-guide.md` |
| **`SB-PARTY-02`** | **Backend Core Party Engine + Extended Unit Tests:** 7-role selectable combined balance math, non-cash Contra/Offset + void, split receipts, hybrid FIFO/manual allocation, settlement discount, overpayment advance, atomic receipt Edit/Void, closed-session cash delta, opening edit (`2A`), zero-balance archive (`3A`), Cheque bounce reversal (`R2-6B`), Manual Adjustment & Bad Debt (`13A`) | `src/db/m08-party-ledger-rules-engine.ts` (new), `src/db/m03-owner-party-counter.ts`, `src/db/m03-owner-parties-write.ts`, `src/db/m03-owner-parties-read.ts`, `src/db/m08-owner-cheques.ts`, `src/modules/m03-owner-parties-routes.ts`, `src/modules/m08-owner-party-counter-routes.ts`, `tests/m08-party-ledger-extended-unit.test.mjs` |
| **`SB-PARTY-03`** | **Universal `View / Edit / Delete` Day-Window RBAC + Full Cross-Module `POS → Lots → Party Ledger` Business Transaction Suite:** Expand `m04-staff-rbac-policy.ts` (`evaluateStaffViewWindow`, `evaluateStaffEditWindow`, `evaluateStaffDeleteWindow`) across all financial routes with server-side `B/F` clipping (`R2-9A`) + exhaustive 100/100 zero-drift end-to-end transaction suite | `src/auth/m04-staff-rbac-policy.ts`, `src/modules/m03-owner-parties-routes.ts`, `src/modules/m06-owner-full-transactions-v2-routes.ts`, `src/modules/m07-owner-returns-edits-routes.ts`, `src/modules/m08-owner-party-counter-routes.ts`, `src/modules/m08-owner-expense-finance-routes.ts`, `tests/m08-pos-lots-party-full-business-workflows.test.mjs` |
| **`SB-PARTY-04`** | **HisabIQ 100/100 Parity Frontend UI:** Additive Combined View toggle + selectable role chips & color-coded balance badge in `PartyDetail.tsx`, progressive-disclosure Split/Allocation/Discount/Overpayment in `PartyPaymentDialog.tsx`, clean customer view (`R2-7A`) + direct row Edit/Delete + 1-tap SMS, 6-design Invoice Studio **Customer/Account Statement** print (`PartyStatementDialog.tsx`, zero `"Invoice"` wording), and Settings `View/Edit/Delete` day-window controls + frontend unit tests | `frontend/hisabiq-ui/src/components/parties/*`, `frontend/hisabiq-ui/src/settings/*`, `frontend/hisabiq-ui/src/integration/shererp-live-store.ts`, `tests/m08-party-ledger-frontend-rules.test.mjs` |
| **`SB-PARTY-05`** | **GitHub Actions Playwright `1440px` & `390px` E2E Visual QA + Final Guide Update:** Automated desktop/mobile light & dark screenshot verification confirming zero layout drift from HisabIQ UI, `0` console/page errors, `0px` horizontal overflow, and `PROJECT.md` handoff | `qa/m08-party-ledger-full-workflows.spec.mjs`, `.github/workflows/hisabiq-react-ui-qa.yml`, `PROJECT.md` |
