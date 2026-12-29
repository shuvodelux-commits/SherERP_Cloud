# super-collect — Purchase Module Full Business Workflows, Landed Costs, Lot Pricing, Returns, RBAC & Test Matrix

- **Date:** 2026-12-29
- **Lane:** `super-collect` (`SB-PURCHASE-01..06` wave)
- **Baseline:** `main@6b75216` (`0` open PRs; `SB-SALES-01..07` merged & remote Shop D1 `0040`/`0041` cutover verified)
- **Design Constraint (Hard Rule — KISS + 100/100 HisabIQ Parity):** Keep the default Purchase form dead-simple and clutter-free. Gate all advanced purchase UI controls behind **3 clean default-OFF toggles** in `Settings -> Purchases`. Preserve exact HisabIQ design tokens, typography, borders, and responsive layout across `1440px`, `1024px`, `768px`, `390px`, and `320px` (Light + Dark, EN + BN).

---

## 1. Locked Business & Accounting Rules (16 Simplified Owner-Confirmed Rules — `P01`–`P16`)

Builds additively on `SB-LOT` (`0038`/`0039` 3-mode lot pricing), `SB-PARTY-01..05` (`ADR-007` 7-role Party Ledger & day-window RBAC), and `SB-SALES-01..07` (`0040`/`0041` Sales, Returns, Installments, `money.lockDate`, Cost Privacy & branded popup-free print parity).

### A. 3 Granular Default-OFF `Settings -> Purchases` Toggles (`P01`–`P03`)

| Rule | Area | Locked Specification |
|---|---|---|
| **`P01`** | **Toggle 1: `'Enable Purchase Extra Costs'` (Default `OFF`)** | Persisted in D1 `settings` (`'Enable Purchase Extra Costs'`, default `'false'`; UI key `purchases.enablePurchaseExtraCosts: false`). When `OFF`, the Purchase form shows zero Transport/Labour/Delivery UI and rejects extra-cost lines on create unless enabled. When `ON`, shows a clean `+ Transport / Labour / Delivery / Other` panel paid strictly from **Cash or Bank/Mobile Banking** (optional Payee tag for audit, never added to Supplier Payable/Due; Cash respects `Require Cash Session`). |
| **`P02`** | **Toggle 2: `'Show Purchase Lot Selling Price'` (Default `OFF`)** | Persisted in D1 `settings` (`'Show Purchase Lot Selling Price'`, default `'false'`; UI key `purchases.showPurchaseLotSellingPrice: false`). When `OFF`, Purchase lines stay compact and automatically inherit product selling price without extra columns. When `ON`, displays per-line `Effective Landed Cost`, quick `+% Margin` helper (computed on Effective Landed Cost), and `Lot Selling Price` input. |
| **`P03`** | **Toggle 3: `'Enable Purchase Cheque Advance'` (Default `OFF`)** | Persisted in D1 `settings` (`'Enable Purchase Cheque Advance'`, default `'false'`; UI key `purchases.enablePurchaseChequeAdvance: false`). When `OFF`, Purchase payment shows clean **Cash / Bank / Due** only. When `ON`, unlocks **Supplier Cheque** (`PENDING -> CLEAR / BOUNCE`) and **Supplier Advance Spend** payment legs on Purchases. |

### B. Simplified By-Value Landed Cost Math & Exact Paisa Conservation (`P04`–`P05`)

| Rule | Area | Locked Specification |
|---|---|---|
| **`P04`** | **Always Capitalize By Value Only (Zero Mode Clutter)** | All Purchase Extra Costs (`Transport`, `Labour`, `Delivery`, `Other`) are **100% capitalized into Product Lot Unit Cost (Landed Cost)** — no Operating Expense toggle and no By-Qty/Equal/Manual switcher clutter. Distribution across bill lines is strictly **proportional to net line value** (`lineNetPaisa = lineSubtotalPaisa - proratedBillDiscountPaisa`), with integer-paisa rounding remainder absorbed on the **largest net line** so `sum(allocatedExtraCostPaisa) === totalExtraCostPaisa` with `0` paisa drift. |
| **`P05`** | **Exact Bill Discount + Landed Cost Lot Formula** | For every purchase line `i`: `netInvoiceTotalPaisa_i = lineSubtotalPaisa_i - proratedBillDiscountPaisa_i`; `landedLineTotalPaisa_i = netInvoiceTotalPaisa_i + allocatedExtraCostPaisa_i`; `effectiveUnitCostPaisa_i = round(landedLineTotalPaisa_i / baseQty_i)`. Stored in `owner_v2_stock_lots.unit_cost_paisa` (integer paisa per base unit) so downstream POS FIFO COGS and Gross Profit automatically reflect true landed cost. Multi-unit conversions (Box/Carton -> Pcs) and Tiles (SqFt/Box) convert to `received_micro` base units before dividing. |

### C. Purchase Create, Edit, Delete/Void & Drafts (`P06`–`P08`)

| Rule | Area | Locked Specification |
|---|---|---|
| **`P06`** | **Purchase Create & Supplier Integrity** | Supports named Supplier (existing or quick-create with duplicate-phone `409` protection; walk-in/blank supplier rejected on credit purchases), multi-unit & tile quantities, optional Serial/IMEI capture (`IN_STOCK`), Bill Discount, split Cash/Bank/Due (+ Cheque/Advance when `P03` is ON), and separate Cash/Bank Extra Costs (when `P01` is ON). Idempotent `operationId` replays cleanly without double-posting. |
| **`P07`** | **Atomic Purchase Edit (`POST /api/owner/purchases/update`)** | Allows editing prices, Bill Discount, Extra Costs (Transport/Labour/Delivery/Other), payment splits, notes, supplier ref, supplier switch (A -> B reversing A due/advance cleanly), and **increasing** line quantity. **Hard-blocks reducing any line quantity below `alreadySoldMicro + alreadyReturnedMicro` (`HTTP 409`).** Enforces optimistic `expectedVersion` `409` CAS. When editing price/landed cost on a partially sold lot, updates remaining unsold lot cost and writes an immutable COGS variance audit record (`owner_lot_cost_audit_events`) without silently mutating closed historical sales invoices. |
| **`P08`** | **Atomic Purchase Delete / Void (`POST /api/owner/v2/purchases/delete`) & Purchase Drafts** | **Hard-blocks Delete/Void (`HTTP 409`) if ANY stock from ANY lot in the purchase has already been sold (`qty_micro < received_micro`), has any active linked Purchase Return, or has a `CLEARED` supplier cheque** (user must void/return the sale, delete the purchase return, or reverse the cheque first). On eligible unsold purchases, atomically voids `owner_v2_purchases`, voids `owner_v2_stock_lots`, reverses Supplier Due / Supplier Advance spend, voids/reverses all Purchase Cash/Bank payments, voids/reverses all attached Extra Cost Cash/Bank entries, and writes an immutable audit log (`0` drift). **Purchase Drafts** have zero stock/cash/ledger impact until converted and enforce `409` version CAS. |

### D. Purchase Return & Purchase Return Delete (`P09`–`P10`)

| Rule | Area | Locked Specification |
|---|---|---|
| **`P09`** | **Purchase Return Settlement (Due-First) & Prorated Landed Cost Split** | Quantity guard: cannot return more than `lot.qty_micro` (remaining unsold units in that lot); serialized products require selecting exact unsold `IN_STOCK` serials. Settlement follows **Supplier Due-First**: reduces Purchase/Supplier Due first; any excess becomes Cash Refund (requires open Cash Session if `Require Cash Session` is ON), Bank Refund, or Supplier Advance. **Zero-drift Landed Cost split:** Supplier Net Invoice Rate (`qty * netInvoiceUnitRate`) reduces Supplier Due / Supplier Refund, while Prorated Landed Cost (`qty * landedExtraPerUnit`) reverses back to the original Extra Cost Cash/Bank account (with optional `supplierReimbursesLandedCost=true` flag if the supplier explicitly agrees to credit transport on their ledger). |
| **`P10`** | **Atomic Purchase Return Delete (`POST /api/owner/purchase-returns/delete`)** | Reverses an active Purchase Return atomically: restores `owner_v2_stock_lots.qty_micro` (capped at `received_micro`), flips returned serials back to `IN_STOCK`, restores Supplier Due / reverses Cash or Bank refund / reverses Supplier Advance (if issued Supplier Advance was already spent, books exact Supplier Payable shortfall so conservation holds), reverses prorated landed cost refund, and logs an immutable audit event. |

### E. 3-Mode Lot Selling Price Sync & Audited Lot Cost/Price Edits (`P11`–`P12`)

| Rule | Area | Locked Specification |
|---|---|---|
| **`P11`** | **3-Mode Lot Selling Price & Product Master Sync** | Saving a Purchase always updates `products.purchase_price_text` to the new Effective Landed Unit Cost. For Selling Price under existing `settings['Lot Selling Price Mode']`: (1) **`master_price`**: leaves `products.selling_price_text` unchanged unless `updateMasterSellingPrice === true`; (2) **`per_lot_price`**: saves `unit_sell_paisa` ONLY onto the new lot in `owner_v2_stock_lot_pricing` (never overwrites older lots or product master); (3) **`latest_lot_price`**: saves onto the new lot AND updates active selling price so all lots sell at the latest lot's market price. |
| **`P12`** | **Dedicated Audited Edit Lot Cost & Edit Lot Selling Price** | Active/unsold lots support dedicated **Edit Lot Cost** (`POST /api/owner/products/lots/correct-cost`, Owner-only by default, mandatory audit reason >= 3 chars; adjusts remaining unsold lot valuation & logs COGS variance in `owner_lot_cost_audit_events` without mutating historical closed sales) and **Edit Lot Selling Price** (`POST /api/owner/products/lots/update-price`, mandatory audit reason, updates `owner_v2_stock_lot_pricing`). |

### F. Closed Cash Session, Supplier Cheques, RBAC, Lock Date & Print Parity (`P13`–`P16`)

| Rule | Area | Locked Specification |
|---|---|---|
| **`P13`** | **Closed Cash Session Delta & Supplier Cheque Linkage** | Editing, deleting, or returning a Purchase paid in Cash from a **closed** Cash Session books the exact Cash delta into **today's open Cash Session** (blocked with `session-required` if `Require Cash Session` is ON and today's session is closed). Supplier Cheque payments (`P03`) create `PENDING` cheques (`0` Bank impact until `CLEAR`; `CLEAR` deducts Bank; `BOUNCE` atomically restores Supplier Due). |
| **`P14`** | **Universal Purchase RBAC Day-Windows, `money.lockDate` & Cost Privacy** | Enforce `evaluateStaffTimeWindow` (`View / Edit / Delete` day-windows) across `/api/owner/v2/purchases`, `/api/owner/purchases/update`, `/api/owner/v2/purchases/delete`, `/api/owner/purchase-returns*`, and `/api/owner/purchase-drafts*`. Enforce `money.lockDate`: hard-blocks Staff mutations on/before `lockDate` and requires explicit Owner `overrideLockDate=true` with audit log. Strip purchase costs, landed costs, and unit costs from responses/UI when Staff lacks cost/purchase-view permission. Keep retroactive Lot Cost Correction Owner-only. |
| **`P15`** | **Cross-Module Accounting Conservation** | `Net Purchases = Gross Purchases - Purchase Returns` (excluding Voided purchases & Deleted returns). `Inventory Valuation = sum(active_lots.qty_micro * unit_cost_paisa / 1e6)` matches Landed Unit Cost. Downstream POS FIFO Sale draws from `owner_v2_stock_lots` using exact Landed Unit Cost -> `Gross Profit = Net Sales - Landed FIFO COGS`. Supplier Ledger (`ADR-007`) tracks ONLY Supplier Invoice totals/payments/returns/cheques (never polluted by separate Cash/Bank Transport/Labour entries). |
| **`P16`** | **Branded Popup-Free A4 / 80mm / 58mm Print Parity & Responsive QA** | Purchase Bills (showing optional Extra Cost breakdown when present) and Purchase Return Slips print cleanly via Invoice Studio branded A4 / 80mm / 58mm templates (`printDocument.ts`, zero popup blockers). UI verified across `1440px`, `1024px`, `768px`, `390px`, `320px` (Light + Dark, EN + BN, `0px` horizontal overflow). |

---

## 2. Verified Codebase Findings (`main@6b75216`)

### `SB-PURCHASE-F01` (Critical) — Missing Landed Cost Storage, By-Value Allocator & Bill Discount Lot Proration
- **Evidence:** `src/db/m03-owner-full-transactions-v2.ts` (`postOwnerFullPurchaseV2`, lines 1272–1610) writes raw `line.unitCostPaisa` directly into `owner_v2_stock_lots.unit_cost_paisa` without prorating Bill Discount or adding Transport/Labour/Delivery Extra Costs.
- **Fix:** Additive, idempotent migration `staging-migrations/shop-owner-write/0042_owner_purchase_landed_costs.sql` (`owner_v2_purchase_extra_costs`, `owner_v2_purchase_line_cost_allocations`, `owner_purchase_return_extensions`, `owner_lot_cost_audit_events`) + pure integer-paisa allocator engine `src/db/m05-purchase-landed-cost-engine.ts`.

### `SB-PURCHASE-F02` (Critical) — `deleteOwnerPurchaseV2` Lacks Sold-Lot Guard, Cleared-Cheque Guard, Extra-Cost Reversal & LockDate Check
- **Evidence:** `src/db/m03-owner-full-transactions-v2.ts` (`deleteOwnerPurchaseV2`, lines 2109–2260) checks active `owner_purchase_returns` only — it does **not** block when `owner_v2_stock_lots.qty_micro < received_micro` (already sold), does not check cleared supplier cheques, does not reverse attached extra costs, and does not enforce `money.lockDate` or closed Cash Session delta.

### `SB-PURCHASE-F03` (Critical) — `updateOwnerPurchaseV2` Lacks Sold+Returned Qty Floor, Landed Cost Sync & Version CAS
- **Evidence:** `src/db/m03-owner-full-transactions-v2.ts` (`updateOwnerPurchaseV2`, lines 1634–2106) needs strict `newQtyMicro >= soldMicro + returnedMicro` validation, By-Value landed cost + bill discount recalculation, audited COGS variance logging when `soldMicro > 0`, `expectedVersion` `409` CAS, and closed Cash Session delta into today's open session.

### `SB-PURCHASE-F04` (High) — Purchase Return & Return Delete Lack Due-First + Prorated Landed Cost Cash/Bank Split
- **Evidence:** `src/db/m03-owner-returns-edits.ts` (`completeOwnerPurchaseReturn`, line 428; `deleteOwnerPurchaseReturn`, line 795) needs Supplier Due-First settlement, prorated landed cost reversal to original Cash/Bank account (with optional `supplierReimbursesLandedCost` toggle), exact `lot.qty_micro` cap, and atomic reversal on Return Delete.

### `SB-PURCHASE-F05` (High) — `postOwnerFullPurchaseV2` Unconditionally Overwrites Master Selling Price
- **Evidence:** `src/db/m03-owner-full-transactions-v2.ts` (lines 1515–1525) overwrites `products.selling_price_text` regardless of `settings['Lot Selling Price Mode']`. Must enforce `P11` (`master_price` vs `per_lot_price` vs `latest_lot_price`).

### `SB-PURCHASE-F06` (High) — Purchase RBAC Day-Windows, `money.lockDate`, Cost Privacy & Delete Route Policy
- **Evidence:** `src/auth/m04-staff-rbac-policy.ts` maps `/api/owner/v2/purchases` (`view`/`add`), `/api/owner/purchases/update` (`edit`), `/api/owner/purchase-returns*`, and `/api/owner/products/lots/correct-cost` (`ownerOnly`), but needs explicit `purchases:delete` mapping for `/api/owner/v2/purchases/delete`, plus route-level Staff `View/Edit/Delete` day-windows, `money.lockDate` hard-block, and Cost Privacy field stripping via `src/db/m05-purchase-guardrails.ts`.

### `SB-PURCHASE-F07` (High) — Frontend 3 Default-OFF `Settings -> Purchases` Toggles, Landed Cost UI & Branded Print Parity
- **Evidence:** `frontend/hisabiq-ui/src/settings/{model,fields,TenantSettingsProvider,TenantSettingsPage}.ts(x)` and `shererp-live-store.ts` do not yet expose the 3 default-OFF Purchase toggles (`P01`–`P03`); `PurchaseEditor.tsx` & `Purchases.tsx` need clean conditional Extra Cost / Margin % / Cheque-Advance sections, Return Landed Cost preview, Edit/Delete sold-stock warnings, and branded popup-free A4/80mm/58mm printing (`P16`).

---

## 3. Exhaustive Test Matrix (Mandatory Across `SB-PURCHASE-02..05`)

1. **Pure Unit & Math Tests (`tests/m05-purchase-landed-cost-unit.test.mjs`):**
   - By-Value extra cost allocation across 1, 2, 3, and 10 lines with prime/odd amounts (exact integer paisa remainder on largest line, `sum === total`, `0` drift).
   - Combined Bill Discount + Extra Cost formula across standard units, multi-unit (Box -> Pcs), and Tiles (SqFt/Box).
   - Prorated Landed Cost split on partial & full Purchase Return (Supplier Invoice Rate vs Landed Cost Cash/Bank reversal vs `supplierReimbursesLandedCost`).
   - Margin `%` helper math (`landedUnitCost * (1 + marginPct/100)`).
   - 3-mode Lot Selling Price sync decision table (`master_price`, `per_lot_price`, `latest_lot_price`).
2. **Backend Atomic Real-D1 Engine Tests (`tests/m05-m07-purchase-full-workflows-d1.test.mjs`):**
   - Create Purchase with Extra Costs OFF (rejects extra costs) vs ON (posts Cash/Bank extra costs + capitalized `owner_v2_stock_lots.unit_cost_paisa`, Supplier Due untouched by Transport/Labour).
   - Duplicate `operationId` idempotent replay + stale `expectedVersion` `HTTP 409` conflict.
   - Purchase Edit: increase qty, edit base rate & extra costs (recomputes unsold lot cost & logs COGS variance if partially sold), block qty reduction below `sold + returned`, Supplier A -> B switch, closed Cash Session delta -> today's open session.
   - Purchase Delete: hard-block if 1 unit sold, hard-block if active purchase return exists, hard-block if linked cheque `CLEARED`; succeed on unsold purchase with 0-drift reversal across stock lots, Supplier Due, Cash/Bank payments, and Extra Cost Cash/Bank entries.
   - Purchase Return & Return Delete: Due-first settlement, excess Cash/Bank/Advance refund, prorated Landed Cost reversal to Cash/Bank, qty cap at unsold `lot.qty_micro`, serialized return & restore, Return Delete reversing everything atomically.
   - Supplier Cheque (`PENDING -> CLEAR / BOUNCE`) & Supplier Advance Spend (`P03`) + Purchase Drafts (`0` stock/cash impact).
   - Audited `Edit Lot Cost` & `Edit Lot Selling Price` across all 3 modes (`master_price`, `per_lot_price`, `latest_lot_price`).
3. **Authorization, Security & Lock-Date Tests (`tests/m05-purchase-rbac-lockdate-d1.test.mjs`):**
   - Owner vs Staff RBAC on every Purchase, Return, Draft, and Lot route (`403` when denied, `200` when granted).
   - Staff `View / Edit / Delete` day-window boundaries (same-day, 7-day, 30-day, expired window rejected).
   - `money.lockDate` hard-block for Staff + Owner default block + Owner `overrideLockDate=true` with immutable audit entry.
   - Cost Privacy: Staff lacking purchase/cost view permission receives stripped cost/landed-cost/margin fields.
   - Owner-only retroactive `Edit Lot Cost` (`/api/owner/products/lots/correct-cost` & `/correct-costs` return `403` for Staff).
   - Cross-shop isolation (Shop A token/session cannot read or mutate Shop B purchases/lots).
4. **Interconnected Cross-Module Real-D1 Conservation Tests (`tests/m05-m06-m08-m09-purchase-interconnected-d1.test.mjs`):**
   - `Purchase (with Transport + Labour Landed Cost & Bill Discount) -> FIFO Stock Lots -> POS Sale (COGS uses Landed Unit Cost!) -> Profit Report & Daybook` (`Gross Profit === Net Sales - Landed FIFO COGS`).
   - `Purchase (+Landed Cost) -> Partial Purchase Return -> Supplier Ledger (exact net invoice credit, zero transport pollution) + Cash/Bank (prorated transport refund) + Purchase Report -> Return Delete (full restoration)`.
   - `Purchase (per_lot_price & latest_lot_price) -> POS Multi-Lot Auto-Split & Manual Lot Picker -> Exact Revenue & COGS`.
   - `Purchase -> Supplier Cheque PENDING / CLEAR / BOUNCE -> Bank Book + Party Ledger (ADR-007)`.
   - `Purchase (Closed Cash Session) -> Edit / Delete / Return -> Today's Open Cash Session Balance`.
5. **Frontend Unit & Playwright Multi-Viewport Visual QA (`tests/m05-purchase-frontend-rules.test.mjs` + `qa/m05-purchase-workflows.spec.mjs`):**
   - All 3 `Settings -> Purchases` toggles default `OFF` across `model.ts`, `fields.ts`, `TenantSettingsProvider`, `TenantSettingsPage`, and `shererp-live-store.ts`.
   - Clean default Purchase form when toggles are `OFF`; full Extra Cost / Margin % / Cheque-Advance behavior when `ON`.
   - Branded popup-free A4 / 80mm / 58mm Purchase Bill & Purchase Return Slip printing.
   - Playwright `1440 / 1024 / 768 / 390 / 320px` (Light + Dark, EN + BN, `0px` horizontal overflow, `0` console/page errors).

---

## 4. Scoped Execution Wave (`SB-PURCHASE-01` – `SB-PURCHASE-06`)

| Wave | Scope & File Ownership | Dependencies |
|---|---|---|
| **`SB-PURCHASE-01`** | Locked specification & test matrix (`docs/super-board/findings/collect-2026-12-29-purchase-module-rules.md`) — **this PR** | `main@6b75216` |
| **`SB-PURCHASE-02`** | Migration `0042_owner_purchase_landed_costs.sql`, By-Value Landed Cost engine (`m05-purchase-landed-cost-engine.ts`), V2 Purchase Create/Edit/Delete, Purchase Return + Return Delete, 3-mode Lot Selling Price sync, Supplier Cheque/Advance & Closed Cash Session delta + unit/D1 tests | `SB-PURCHASE-01` |
| **`SB-PURCHASE-03`** | Universal Purchase RBAC day-windows, `money.lockDate`, Cost Privacy, Owner-only Lot Cost Edit (`m05-purchase-guardrails.ts`), Purchase/Profit/Daybook report conservation + auth/cross-module D1 tests | `SB-PURCHASE-02` |
| **`SB-PURCHASE-04`** | Frontend 3 default-OFF `Settings -> Purchases` toggles, `PurchaseEditor.tsx` Extra Costs + Margin % + Cheque/Advance UI, `Purchases.tsx` Return Landed Cost preview + Edit/Delete guards + Branded A4/80/58mm Print + `shererp-live-store.ts` wiring + 5-breakpoint Playwright QA | `SB-PURCHASE-02` (routes) & `SB-PURCHASE-03` |
| **`SB-PURCHASE-05`** | Exhaustive real-D1 cross-module & authorization test verification (`tests/m05-m06-m08-m09-purchase-interconnected-d1.test.mjs`, `tests/m05-purchase-rbac-lockdate-d1.test.mjs`) + read-only Cloudflare pre-flight | `SB-PURCHASE-02..04` |
| **`SB-PURCHASE-06`** | Owner-gated Remote Shop D1 `0042` cutover (local double-apply dry-run, pre-/post-Time Travel bookmarks, live `pos.myhisabiq.com` HTTP smoke checks) + `PROJECT.md` handoff | `SB-PURCHASE-05` + explicit Owner Approval |
