# super-collect — POS Cart, Customer Account Creation, Due/Paid Sales & Edit Sale Rules

- **Date:** 2026-12-27
- **Lane:** `super-collect`
- **Baseline:** `main@e1e4d7de` (`0` open PRs; PRs #1228–#1237 merged)
- **User Guide Spec:** [`docs/user-guide/hisabiq-pos-sales-customer-edit-guide.md`](../../user-guide/hisabiq-pos-sales-customer-edit-guide.md) (18 locked rules + 11-trigger Customer Creation Matrix)

---

## 1. Verified Codebase Findings

Every finding below was verified directly against `main@e1e4d7de` via GitHub MCP Server (`search_code` / `get_file_contents`):

### `SB-POS-F01` (Critical) — Live Edit Sale never persists to the server from `Pos.tsx`
- **Evidence:**
  - `frontend/hisabiq-ui/src/pages/Sales.tsx` routes Edit Sale to `/app/pos?mode=edit&invoice=${invoice.invoice}`.
  - `frontend/hisabiq-ui/src/pages/Pos.tsx` guards live persistence with `if (isSherErpLiveModeActive() && !editing)` — clicking save in edit mode skips server persistence entirely and never calls `POST /api/owner/sales/update`.
  - `cartFromInvoice(invoice, preserveHistorical)` hydrates only from the in-memory `salesInvoices` array without fetching `readOwnerSaleForUpdate` (missing authoritative `owner_v2_sale_lot_draws` `lotId`s and per-line `alreadyReturnedQty`).
- **Rule Violated:** Rules `7A`, `8A`, `9A`, `11a`.

### `SB-POS-F02` (Critical) — Backend `updateOwnerSale` rejects financial / item / payment / customer edits
- **Evidence:**
  - `src/db/m03-owner-returns-edits.ts` (`export async function updateOwnerSale`) and `src/modules/m07-owner-returns-edits-routes.ts` (`POST /api/owner/sales/update`) currently accept non-financial metadata edits (`reason`/`note`) and reject financial/line-item/payment/customer edits (verified by `tests/m05-lot-lifecycle-scenarios.test.mjs` and `tests/m03-owner-phase3-returns-deletes-atomic.test.mjs`).
- **Required Behavior (Rules `8A`, `9A`, `10A`, `11a`, `11bA`, `12A`):**
  - Single atomic D1 batch: restore original `owner_v2_sale_lot_draws` → re-allocate FIFO (honoring Mode 2 `lotId`s) → post net Cash/Bank/MFS/Customer Receivable deltas → handle excess paid (refund or Customer Advance) → book closed-session cash deltas into today's open Cash Session → enforce modified `11a` (block edits on already-returned lines while allowing non-returned lines and qty increases `>= alreadyReturnedQty`) → support atomic Customer A → Customer B switch.

### `SB-POS-F03` (High) — Missing Customer Account Auto-Creation, Duplicate-Phone Link Prompt & Settings Toggle
- **Evidence:**
  - `src/db/m03-owner-full-transactions-v2.ts` (`postOwnerFullSaleV2`) accepts `rawCustomerId`, `customerName`, `customerPhone`, `customerAddress` and defaults blank name to `'Walk-in Customer'`, but does not atomically create a Customer Party for inline due/partial/advance sales, does not detect duplicate phone numbers for 1-click linking + `Supplier`/`Vendor` → `+Customer` role upgrade, and does not read an `'Auto-Save Customers From All Sales'` setting.
  - `src/db/m03-owner-settings.ts` handles `'Require Cash Session'` and `'Lot Selling Price Mode'` but not `'Auto-Save Customers From All Sales'`.
- **Rule Violated:** Rules `1`, `2A`, `3A`, `4A`, `17A` (plus 11-trigger Customer Creation Matrix across POS, Edit Sale, Sales Return → Store Credit, and Warranty Claim).

### `SB-POS-F04` (High) — Missing Over-Tendered Cash → Optional Customer Advance Toggle (`5bB`)
- **Evidence:**
  - `frontend/hisabiq-ui/src/components/pos/CheckoutPanel.tsx` & `Pos.tsx` and `postOwnerFullSaleV2` treat over-tendered cash strictly as Change to return; there is no named-customer toggle (`keepExcessAsAdvance`) to store excess cash as Customer Advance on the Party Ledger.
- **Rule Violated:** Rule `5bB`.

### `SB-POS-F05` (High) — Verify & Enforce Cash-Only `Require Cash Session` Parity Across All Sale Lifecycle Paths (`6A`, `10A`)
- **Evidence:**
  - `'Require Cash Session'` is checked across `m03-owner-full-transactions-v2.ts`, `m03-owner-returns-edits.ts`, `m03-owner-delete-engine.ts`, and `m03-owner-party-counter.ts`.
  - Must guarantee 100% Due sales, 100% Bank/bKash/Nagad/Card sales, and `cashDelta === 0` edits/voids succeed when the Cash Session is closed, while Cash-bearing sales and `cashDelta !== 0` edits/voids require today's open Cash Session.
- **Rule Violated:** Rules `6A`, `10A`.

### `SB-POS-F06` (Medium) — No Local Crash-Safe POS Cart Auto-Draft Persistence (`15A`)
- **Evidence:**
  - `frontend/hisabiq-ui/src/hooks/usePosCart.ts` has zero `localStorage` persistence; refreshing the page discards active cart lines, customer selection, discount, and payment rows.
- **Rule Violated:** Rule `15A`.

### `SB-POS-F07` (High) — Extended End-to-End Business Workflow & Zero-Drift Reconciliation Coverage Gap
- **Evidence:**
  - Existing `tests/qa-audit/` suites test isolated V2 slices, but no single extended suite verifies all 18 rules together across multi-step lifecycles (`Purchase → Paid/Due/Partial/Overpayment Sale → Edit → Return → Collection → Void → Staff RBAC`) with zero-drift conservation assertions (`sum(lot remaining) === product on-hand`, `total === paid + due`, `customer ledger === sum(open dues) - advances`, `cash/bank === net inflows - refunds`).

---

## 2. Scoped `/super-board` Implementation Tickets (Strict RED → GREEN)

| Ticket | Scope | Target Files | Acceptance Criteria |
|---|---|---|---|
| **`SB-POS-01`** | **Backend Atomic Edit Sale V2 + Modified `11a` + Closed-Session Delta + Customer Switch** | `src/db/m03-owner-returns-edits.ts`, `src/db/m05-lot-pricing-and-draws.ts`, `src/modules/m07-owner-returns-edits-routes.ts`, `tests/m06-pos-extended-business-workflows.test.mjs` | `readOwnerSaleForUpdate` returns exact snapshot (`lotId`s + per-line `alreadyReturnedQty`); `updateOwnerSale` atomically restores/re-draws lots, posts exact Cash/Bank/Receivable net deltas, handles excess → refund or advance, books closed-session cash deltas into today's open session, locks returned lines while allowing non-returned edits & qty increases, and supports Customer A → B switch. |
| **`SB-POS-02`** | **Customer Creation Matrix + Duplicate-Phone Prompt + Auto-Save Setting + Phone Invoice Search** | `src/db/m03-owner-settings.ts`, `src/db/m03-owner-customer.ts`, `src/db/m03-owner-full-transactions-v2.ts`, `src/db/m03-owner-returns-edits.ts`, `frontend/hisabiq-ui/src/settings/*`, `frontend/hisabiq-ui/src/components/pos/*`, `Sales.tsx` | `'Auto-Save Customers From All Sales'` toggle persisted; Walk-in Paid stays out of Parties UI and searchable by phone; Due/Partial/Advance/Edit-to-Due/Return-Credit/Warranty-Claim open Create/Link Customer dialog with 1-click duplicate-phone link & automatic `Customer` role addition. |
| **`SB-POS-03`** | **Overpayment → Customer Advance Toggle (`5bB`) + Cash-Only Session Gate (`6A`)** | `src/db/m03-owner-full-transactions-v2.ts`, `frontend/hisabiq-ui/src/components/pos/CheckoutPanel.tsx`, `frontend/hisabiq-ui/src/pages/Pos.tsx` | Named-customer toggle stores excess cash as Customer Advance (`Cash +tendered`, `Invoice Paid`, `Advance +excess`); Customer Credit spends only via explicit row (`5aA`); 100% Due and 100% Bank/MFS pass when Cash Session is closed. |
| **`SB-POS-04`** | **Frontend Live Edit-to-Cart Hydration + Re-Save Wiring + Local Auto-Draft Recovery (`15A`)** | `frontend/hisabiq-ui/src/integration/shererp-live-store.ts`, `frontend/hisabiq-ui/src/pages/Pos.tsx`, `frontend/hisabiq-ui/src/hooks/usePosCart.ts` | Live `mode=edit` loads authoritative `readOwnerSaleForUpdate` snapshot (`lotId`s, returned-line lock badges + Sales Return link, historical prices), submits to `POST /api/owner/sales/update`, and `usePosCart` persists per-shop/user auto-draft in `localStorage` with 1-click Discard. |
| **`SB-POS-05`** | **Extended Unit, Business Workflow, Transaction Integrity & Playwright QA Suite** | `tests/m06-pos-extended-business-workflows.test.mjs`, `tests/m06-pos-cart-unit-rules.test.mjs`, `qa/m06-pos-full-workflows.spec.mjs` | 100% pass across all 18 rules, zero-drift conservation proofs, idempotency/concurrency guards, Staff RBAC (`sales.edit`, `sales.delete`, delete-window), and `1440px`/`390px` Playwright screenshots. |

---

## 3. Extended Verification Test Matrix

1. **Unit Tests:** Subtotal, `৳`/`%` discounts, rounding, split payment sum, change vs. advance split, Mode 2 duplicate-row merge vs. split, `cartFromInvoice` historical price preservation, auto-draft serialization/discard.
2. **Real SQLite/D1 Business Workflow Tests (Schema `0039`):**
   - Walk-in Paid Cash sale (no Parties clutter, phone searchable on invoice).
   - Settings Auto-Save ON → named Paid sale creates/links Customer Party.
   - Due sale & Partial sale with inline `Name + Phone` → atomic Customer Party creation + receivable ledger entry.
   - Duplicate phone matching existing `Supplier` → 1-click link upgrades role to `Supplier + Customer`.
   - Split payment (`Cash + bKash + Customer Credit`) + Overpayment → Advance vs. Change.
   - Closed Cash Session allows 100% Due & 100% bKash while blocking Cash sales (`HTTP 409`).
   - Edit Paid/Partial/Due sale → restore exact `owner_v2_sale_lot_draws`, re-draw FIFO/Mode 2, post net money deltas, handle `newTotal < existingPaid` (refund vs. advance), closed-session cash delta into today's session, Customer A → B switch, follow-up due collection recalculation.
   - Modified `11a`: Invoice with partial return blocks returned-line edit (returns linkable `returnId`), allows non-returned line edit and qty increase `>= alreadyReturnedQty`.
   - Walk-in Return → Store Credit requires Customer creation; Walk-in Cash Return stays Walk-in.
   - Permission-gated Void (`16A`) restores exact lots/money, blocks while active return exists, enforces Staff RBAC (`18A`).
3. **Zero-Drift Transaction Invariants:** After every multi-step lifecycle, assert:
   - `SUM(active lot remaining_micro) === owner_mvp_product_stock.quantity_micro`
   - `invoice.total_paisa === invoice.paid_paisa + invoice.due_paisa`
   - `party_receivable === SUM(open invoice dues) - unallocated collections`
   - `cash_drawer_balance === opening + SUM(net cash inflows) - SUM(cash outflows/refunds)`
   - `duplicate operationId` replay writes `0` duplicate rows.
