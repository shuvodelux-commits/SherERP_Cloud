# `SB-SALES-01..06` — 3-Lane Parallel Implementation Guide & Copy-Paste Prompts

> **Repo:** `shuvodelux-commits/SherERP_Cloud` · **Locked Spec:** [`docs/super-board/findings/collect-2026-12-29-sales-module-rules.md`](file:///home/antigravity/shuvodelux-commits/SherERP_Cloud/docs/super-board/findings/collect-2026-12-29-sales-module-rules.md) (PR `#1249`, 82/82 CI green)
> **Prerequisite:** Merge **PR `#1249` (`SB-SALES-01`)** into `main` first so all 3 agents read the exact same locked 35-rule spec from `origin/main`.

---

## 1. Parallel Operating Model & Wave Sequencing

```mermaid
flowchart TD
  M0["PR #1249 (SB-SALES-01) merged to main\nLocked 35-rule spec + User Guide"]

  subgraph WaveA["Wave A — Backend Core + Cloudflare Audit + Exhaustive RED Tests"]
    AG1["Antigravity (Prompt 1A)\nCloudflare MCP read-only audit +\nExhaustive RED test suite\n(SB-SALES-02 scenarios)"]
    GG2["Gemini + GitHub MCP (Prompt 2A)\nSB-SALES-02 Backend ONLY:\nMigration 0040 + Sales/Void/Returns/\nDelivery/Credits engines & routes"]
    RDC1["Gemini + Remote Desktop Commander (Prompt 3A)\nLocal wrangler D1 0040 drill &\nlocal Workerd CLI check"]
  end

  subgraph WaveB["Wave B — Installments, Quotations, Warranty & RBAC"]
    GG3["Gemini + GitHub MCP (Prompt 2B)\nSB-SALES-03 Backend ONLY:\nMigration 0041 (Installments) +\nQuotations + Warranty FIFO + Cheques"]
    GG4["Gemini + GitHub MCP (Prompt 2C)\nSB-SALES-04 Backend ONLY:\nSales View/Edit/Delete Day-Windows +\nLockDate + Cost Privacy + Reports/Daybook"]
    AG2["Antigravity (Prompt 1B)\nExhaustive Installments/Quotations/\nWarranty & Cross-Module D1 suites GREEN"]
    RDC2["Gemini + Remote Desktop Commander (Prompt 3A)\nLocal wrangler D1 0041 apply &\nreal Workerd smoke check"]
  end

  subgraph WaveC["Wave C — Frontend UI Refine, Branded Print Parity & Visual QA (Antigravity Owned)"]
    AG3["Antigravity (Prompt 1C — SB-SALES-05)\n4 Settings toggles + POS Local Delivery +\nPre-Print Courier/Memo/Address/Note +\n/app/sales Installments tab + Return Builder +\nBranded A4/80/58mm Return & EMI Print +\nFrontend Unit Tests"]
    AG4["Antigravity (Prompt 1D — SB-SALES-06)\nPlaywright 1440/1024/768/390/320px\nLight/Dark EN/BN before/after visual QA +\nCloudflare read-only check + PROJECT.md"]
    RDC3["Gemini + Remote Desktop Commander (Prompt 3B)\nReal local 58mm/80mm thermal print QA +\nOwner-approved D1 Time-Travel & 0040/0041 rollout"]
  end

  M0 --> WaveA
  WaveA --> WaveB
  WaveB --> WaveC
```

---

## 2. Strict File-Ownership Matrix (100% Zero-Conflict Partition)

> [!IMPORTANT]
> **Clean split:** **Gemini + GitHub MCP** owns **Backend + Migrations ONLY** (`src/**`, `staging-migrations/**`) and NEVER touches `frontend/hisabiq-ui/**`. **Antigravity** owns **Cloudflare MCP Audits + Exhaustive Tests + ALL Frontend UI Refinement & Playwright Visual QA** (`tests/**`, `qa/**`, `frontend/hisabiq-ui/**`, `docs/reviews/**`, `PROJECT.md`). Zero shared files!

| Lane / Agent | Exclusive Responsibilities | Allowed File Paths | Strictly Forbidden |
|---|---|---|---|
| **Lane 1: Antigravity** (`/cloudflare` MCP + Test Engineering + Frontend UI Refine) | Read-only Cloudflare MCP audits; exhaustive RED → GREEN unit & cross-module D1 test suites (`S01`–`S35`); **ALL Frontend UI Refinement, 4 Settings Toggles, Local Delivery/Pre-Print UI, Installments Tab & Branded A4/80/58mm Print Parity (`SB-SALES-05`)**; Playwright `1440/1024/768/390/320px` visual QA & `PROJECT.md` handoff (`SB-SALES-06`) | `tests/m06-m07-sales-returns-delivery-unit.test.mjs`, `tests/m06-installments-quotations-warranty-d1.test.mjs`, `tests/m06-m07-sales-full-business-workflows.test.mjs`, `tests/m06-sales-frontend-rules.test.mjs`, `frontend/hisabiq-ui/src/**`, `qa/sb-sales-full-workflows.spec.mjs`, `docs/reviews/sb-sales-ui-refine/**`, `PROJECT.md` | Do NOT edit `src/db/**`, `src/modules/**`, `src/auth/**`, or `staging-migrations/**` while Gemini GitHub MCP owns `SB-SALES-02..04`; NEVER mutate remote D1 or deploy Workers |
| **Lane 2: Gemini + GitHub MCP** (Backend Code & Migrations Author ONLY) | All backend production code, additive D1 migrations (`0040`, `0041`), Worker router mounting, RBAC day-windows, `lockDate`, cost/profit stripping, discount/price server caps & Reports/Daybook conservation (`SB-SALES-02`, `SB-SALES-03`, `SB-SALES-04`) | `staging-migrations/shop-owner-write/0040_*.sql`, `0041_*.sql`, `src/db/**`, `src/modules/**`, `src/auth/**`, `src/m03-owner-redemption-worker.js` | **NEVER touch `frontend/hisabiq-ui/**`** (owned by Antigravity), `legacy/source/**`, `wrangler.preview.jsonc`, or Antigravity's test PR files; NEVER run remote deploys |
| **Lane 3: Gemini + Remote Desktop Commander MCP** (Local Desktop CLI Only) | Local `wrangler d1 migrations apply --local`, local `workerd` drills, local `npm run build:hisabiq-ui`, real desktop 58mm/80mm thermal printer test prints, owner-approved staging/prod D1 Time-Travel bookmark + migration rollout | Owner's local checkout (CLI verification only; no routine code edits!) | Per `AGENTS.md`: NEVER use Remote Desktop Commander for routine GitHub code editing; NEVER push unreviewed commits to `main` |

---

## 3. Exact Execution & Merge Sequence

1. **Merge PR `#1249` (`SB-SALES-01`)** into `main`.
2. **Wave A (`SB-SALES-02`):**
   - Run **Prompt 1A (Antigravity)** — Cloudflare MCP read-only pre-flight + exhaustive `SB-SALES-02` RED test suite (`tests/m06-m07-sales-returns-delivery-unit.test.mjs`).
   - Run **Prompt 2A (Gemini + GitHub MCP)** — `SB-SALES-02` Backend ONLY (Migration `0040` + Core Sales/Void/Returns/Delivery/Credits engines & routes).
   - Run **Prompt 3A (Remote Desktop Commander)** — local `wrangler` D1 `0040` verification → CI green → **Merge `SB-SALES-02`**.
3. **Wave B (`SB-SALES-03` → `SB-SALES-04`):**
   - Run **Prompt 2B (Gemini + GitHub MCP)** — `SB-SALES-03` Backend ONLY (Migration `0041` Real D1 Installments + Quotations + Warranty FIFO + Cheques) + **Prompt 3A** (`0041` local D1 drill) → **Merge `SB-SALES-03`**.
   - Run **Prompt 2C (Gemini + GitHub MCP)** — `SB-SALES-04` Backend ONLY (Universal Sales `View/Edit/Delete` Day-Windows, `lockDate`, Cost/Profit Privacy, Server `discountLimit`/`priceOverride`, Reports/Daybook Conservation) → **Merge `SB-SALES-04`**.
   - Run **Prompt 1B (Antigravity)** — Exhaustive `SB-SALES-03` & `SB-SALES-04` D1 + 100/100 cross-module business workflow & RBAC test suites → CI green → **Merge**.
4. **Wave C (`SB-SALES-05` → `SB-SALES-06`, Antigravity Frontend + Visual QA):**
   - Run **Prompt 1C (Antigravity)** — `SB-SALES-05` Frontend UI Refine + 4 `Settings -> Sales` toggles + POS Local Delivery Man/Cost + Pre-Print Courier/Booking Memo/Address/Note + `/app/sales` Installments Tab + Return Builder + Branded A4/80/58mm Print Parity + Frontend Unit Tests → CI green → **Merge `SB-SALES-05`**.
   - Run **Prompt 1D (Antigravity)** — `SB-SALES-06` Playwright `1440 / 1024 / 768 / 390 / 320px` Light/Dark EN/BN screenshot inspection + Cloudflare read-only post-merge check + `PROJECT.md` handoff → CI green → **Merge `SB-SALES-06`**.
   - Run **Prompt 3B (Remote Desktop Commander)** — Real local 58mm/80mm thermal printer verification + owner-approved D1 Time-Travel bookmark & `0040`/`0041` rollout!

---

## 4. Copy-Paste Prompts — Lane 1: Antigravity (Cloudflare MCP + Exhaustive Tests + Frontend UI Refine)

### Prompt 1A — Cloudflare MCP Pre-Flight + Exhaustive `SB-SALES-02` Test Scenarios
```text
Repo: shuvodelux-commits/SherERP_Cloud (pull latest origin/main after PR #1249 merge).
Read docs/super-board/findings/collect-2026-12-29-sales-module-rules.md and AGENTS.md first.

Your exclusive lane (Antigravity — Cloudflare MCP READ-ONLY + Extended Test Engineering):
1. Cloudflare MCP READ-ONLY Pre-Flight (do NOT mutate remote D1 or deploy Workers):
   - Inspect live deployed `shererp`, `admin`, `hisabiq-demo`, and `hisabiq` Workers (confirm `hisabiq` still has 0 D1 bindings).
   - Across `shererp-shop-001` and `hisabiq-shop-pool-01..03`, verify read-only:
     a) presence of `owner_v2_sales`, `owner_v2_stock_lots`, `owner_return_batches`, `owner_expense_payees`, `owner_expenses`, `owner_quotations`, `owner_cheques`, `owner_warranty_cases`, `owner_product_serials`.
     b) whether any rows already exist in `settings` for `'Enable Installments'`, `'Enable Local Delivery'`, `'Enable Courier Booking Memo'`, `'Enable Delivery Address Note'`.
   - Report any schema drift across the 4 shop DBs before Migration 0040/0041 is finalized.

2. Exhaustive Business-Logic Test Scenarios (Strict RED -> GREEN):
   Create branch `test/sb-sales-02-extended-scenarios` from fresh `origin/main` and write an exhaustive automated test suite in `tests/m06-m07-sales-returns-delivery-unit.test.mjs` covering EVERY scenario & edge case for Rules S01, S03–S18, S30, S32–S35:
   - Sale Void: blocked when active Sales Return exists (S03); post-sale collection preserved/converted to Advance or explicitly blocked (S05); closed Cash Session void cash delta posted to today's open session (S06); serials flipped SOLD -> IN_STOCK/DEFECTIVE (S06).
   - Partial Return: proportional invoice discount proration with ৳1 rounding absorbed on last unit + authorized price override bounded to `0..grossLineTotal` (S07).
   - Bundle Individual Component Return: priced from proportional bundle share + user override + component restocked to original FIFO draw lot (S08).
   - Loose Tile Return: partial boxes + loose pieces with exact Sqft & piece math (S09).
   - Settlement Priority: Due-first, then Cash (Cash Session gated) / Bank-MFS / Store Credit (S10); Walk-in Paid return Cash/Bank allowed without Customer, Store Credit triggers Customer requirement (S11).
   - Damaged/Defective Return: `restock=false` refunds customer, keeps sellable stock unchanged, keeps COGS booked, flips serials to `DEFECTIVE` (S12–S13).
   - Vendor 3-Way Return: (1) `own_shop` adds own-stock lot at vendor cost; (2) `vendor_shop` when Due reduces Vendor Payable; (3) `vendor_shop` when Paid supports BOTH `vendor_receivable` AND `vendor_replacement_due` + replacement collection; (4) `damaged` write-off (S14).
   - Return Delete Shortfall Conservation: resold restocked lot deducts original lot -> FIFO spillover -> OVERSOLD only if total stock insufficient; spent Store Credit creates Customer Due shortfall (100/100 conservation) (S15).
   - Full Return Edit: atomic qty/price/destination/refund edits using same shortfall engine (S16).
   - Store Credits: source ledger, apply to open Due invoice, Cash/Bank refund + void refund (S17); Shop-wide active Drafts + creator/manager/owner delete guard (S18).
   - Local Delivery Man (Payee vs Walk-in + Phone, ADR-007 no payable) & 3-Mode Delivery Cost (`Shop Owner` auto Cash Expense + auto-reverse on Void; `Customer Collect — Add to Invoice` separate from product COGS; `Customer Collect — Direct` memo-only) + Return delivery-cost deduction with goodwill override toggle (S32–S34).
   - Pre-Print Courier Name, Booking Memo No, Delivery Address & Note saved on invoice snapshot & updatable without touching accounting (S35); 4 Settings toggles default OFF (S30).
   - Concurrency & Idempotency: duplicate `operationId` replay + stale version HTTP 409 (S24).

STRICT FILE BOUNDARY: ONLY create/edit `tests/m06-m07-sales-returns-delivery-unit.test.mjs`. Do NOT edit `src/**` or `staging-migrations/**` (owned by Gemini GitHub MCP). Run the suite to capture RED failures (or GREEN once SB-SALES-02 is merged) and report exact scenario counts.
```

### Prompt 1B — Exhaustive `SB-SALES-03` & `SB-SALES-04` Cross-Module D1 Test Suites
```text
Repo: shuvodelux-commits/SherERP_Cloud (pull latest origin/main after SB-SALES-03 & SB-SALES-04 merge).
Read docs/super-board/findings/collect-2026-12-29-sales-module-rules.md and AGENTS.md.

Create exhaustive local D1/Workerd test suites (zero remote D1 writes):
1. `tests/m06-installments-quotations-warranty-d1.test.mjs` (Rules S02, S04, S19–S21, S30–S31):
   - Installments toggle OFF blocks new installment creation (HTTP 403/409) while allowing collections/reschedule/settlement on pre-existing unpaid agreements (S31).
   - Named Customer required (reject Walk-in); Cash Sale Total + separate Markup (`direct`, `amount`, `%`); Down Payment + Monthly/Weekly schedule + custom edits; oldest-first receipt allocation crediting Customer Receivable + Cash/Bank (Cash Session gated for Cash) or PENDING Cheque; Reschedule; Early Settlement waiving unearned markup as Settlement Discount; Return Adjustment reducing remaining unpaid schedule first then refunding/crediting excess; Receipt Reversal; Sale Void blocked while unreversed receipts exist (S04, S21).
   - Quotations: zero stock/cash impact; Convert to Sale defaults to quoted prices + optional refresh to current prices; blocks Expired/Declined/Converted unless re-opened; atomic `convertedInvoiceId` back-link (S19).
   - Warranty: requires linked Customer + optional Serial; Replacement atomically deducts 1 FIFO unit at ৳0 revenue + records COGS; Repair/Refund/Supplier-RMA audit history (S20).
   - Cheques on Sales & Installments: PENDING (0 bank impact) -> CLEAR (bank deposit) / BOUNCE (restores Invoice Due & Installment unpaid balance) (S02).

2. `tests/m06-m07-sales-full-business-workflows.test.mjs` (Rules S22–S25):
   - End-to-end 100/100 zero-drift conservation chain: Purchase -> 3-Mode Lot Pricing -> Quotation -> Convert to Sale (Local Delivery + Split + Cheque) -> Pre-Print Courier/Memo Update -> Sale Edit -> Partial/Bundle/Tile/Damaged/Vendor-3-Way Return -> Full Return Edit -> Return Delete Shortfall -> Store Credit Apply/Refund -> Installment Sale + Collection + Early Settlement -> Warranty FIFO Replacement -> Void -> verify exact `Net Sales`, `Net COGS`, `Gross Profit`, `Cash Book`, `Bank Book`, `Customer Receivable/Advance`, `Vendor Payable/Receivable`, and `Daybook` totals.
   - Universal RBAC: Staff `View / Edit / Delete` day-windows across Sales, Returns, Drafts, Quotations & Installments; `money.lockDate` hard block for Staff & audited override for Owner; Purchase Cost/COGS/Profit stripped from server JSON for Staff without cost permission; server-side `discountLimit` & `priceOverride` enforcement.

STRICT FILE BOUNDARY: ONLY touch `tests/m06-installments-quotations-warranty-d1.test.mjs` and `tests/m06-m07-sales-full-business-workflows.test.mjs`. Verify `npm test` + `npm run typecheck:worker` and open a scoped PR.
```

### Prompt 1C — `SB-SALES-05` Frontend UI Refine, 4 Settings Toggles, Local Delivery, Pre-Print Courier/Note, Installments Tab & Branded Print Parity (Antigravity Owned!)
```text
Repo: shuvodelux-commits/SherERP_Cloud (pull latest origin/main after SB-SALES-04 merges).
Read AGENTS.md (Mandatory UI build/refinement protocol) and docs/super-board/findings/collect-2026-12-29-sales-module-rules.md.
Preserve 100/100 HisabIQ UI parity (no layout overhaul, light & dark, EN & BN, 320–1440px, 0px horizontal page overflow).

Objective: Implement `SB-SALES-05` on branch `feat/sb-sales-05-sales-ui-print-parity` with strict RED -> GREEN (`tests/m06-sales-frontend-rules.test.mjs`):
1. Settings (`Settings -> Sales`): wire 4 clean toggle switches (all default OFF, persisted via `/api/owner/settings`):
   - `Enable Installments`
   - `Enable Local Delivery (Delivery Man & Cost)`
   - `Enable Courier & Booking Memo`
   - `Enable Delivery Address & Invoice Note`
2. POS (`Pos.tsx` & `CheckoutPanel.tsx`):
   - Hide Installment UI unless `Enable Installments` is ON (S30–S31).
   - Hide Local Delivery block unless `Enable Local Delivery` is ON; when ON, show Local Delivery Man picker (saved Payee dropdown with auto-filled phone OR Walk-in Name + Phone + 1-click `+ Save as Payee`, ADR-007 compliant) and 3-mode Delivery Cost (`Shop Owner` Cash Expense / `Customer Collect — Add to Invoice` / `Customer Collect — Direct`) (S32–S33).
   - In the Completed Sale / Print dialog (right before printing), when `Enable Courier & Booking Memo` and/or `Enable Delivery Address & Invoice Note` are ON, show clean inputs for Courier Name, Booking Memo No, Delivery Address & Note -> save via `POST /api/owner/v2/sales/delivery-note` -> render under the products/note section on print (S35).
3. Sales (`Sales.tsx` & `shererp-live-store.ts`):
   - Add live **`Installments`** tab (visible when `Enable Installments` is ON OR when open unpaid agreements exist, S26, S31) with Receive Payment, Reschedule, Early Settlement, Return Adjustment, and Receipt Reversal wired to `/api/owner/installments/*`.
   - Upgrade **Invoice Detail** drawer/modal: FIFO lots, serials, warranty, tiles, bundles, split payments, delivery/courier/note block with inline **Edit Delivery/Courier Note & Reprint** action, linked returns, installment schedule, A4/80/58mm print, and 1-tap SMS (S26, S35).
   - Refine **Return Builder** & **Return Edit/Delete**: live Due-first vs Cash/Bank/Store-Credit preview, authorized Return Price override, Bundle component picker, Loose Tile inputs, Damaged/Do-not-restock toggle, Serial picker, Vendor 3-way destination (`Own Shop` / `Vendor Shop` Due-or-Paid warning with `Vendor Receivable` vs `Collect Replacement` / `Damaged`), Delivery Cost deduction toggle on full return, and Return Delete shortfall warning (S27).
   - Upgrade `Sales -> Credits` tab (source ledger, apply to Due invoice, reversible Cash/Bank refund) and hide Cost/Profit columns when Staff lacks cost permission (S17, S23).
   - Search/filter Sales by Courier Name / Delivery Man / Booking Memo.
4. Branded Print Parity (`printReceipt.tsx`, `InvoiceDocument.tsx`, `InstallmentAgreementPreview.tsx`, `Sales.tsx`):
   - Replace popup `printReport` for Sales Return slips and standalone HTML for Installment agreements/receipts with popup-free branded Invoice Studio **A4 / 80mm / 58mm** thermal-safe printing (`printDocument.ts`) (S28).
   - Render Delivery Man, Courier Name, Booking Memo No, Delivery Address, Delivery Cost (with mode label), and Invoice Note cleanly under the products/note section when present.

Write `tests/m06-sales-frontend-rules.test.mjs` FIRST (RED), apply minimal KISS UI edits (GREEN), verify `npm run build:hisabiq-ui`, run Playwright baseline/after screenshot checks on key screens, open PR using `.github/pull_request_template.md`, and watch full CI.
```

### Prompt 1D — `SB-SALES-06` Playwright Multi-Viewport Visual QA, Cloudflare Check & `PROJECT.md` Handoff (Antigravity Owned!)
```text
Repo: shuvodelux-commits/SherERP_Cloud (pull latest origin/main after SB-SALES-05 merges).
Read AGENTS.md (Mandatory UI build/refinement protocol) and docs/super-board/findings/collect-2026-12-29-sales-module-rules.md.

Create branch `test/sb-sales-06-playwright-visual-qa` from fresh `origin/main`:
1. Build real `dist-owner/hisabiq` (`npm run build:hisabiq-ui`).
2. Author `qa/sb-sales-full-workflows.spec.mjs` and run Playwright Chromium across ALL 5 HisabIQ breakpoints (`1440px`, `1024px`, `768px`, `390px`, `320px`), Light & Dark themes, EN & BN:
   - Verify all 4 `Settings -> Sales` toggles default OFF (zero POS clutter) and dynamically reveal Installments, Local Delivery Man/Cost, and Pre-Print Courier/Booking Memo/Address/Note when turned ON.
   - Exercise full flows: Local Delivery Man (Payee + Walk-in + Phone) & 3-mode Delivery Cost -> Pre-Print Courier/Booking Memo/Address/Note update & reprint -> `/app/sales` Installments tab -> Invoice Detail full breakdown -> Return Builder (Due-first preview, Bundle component, Loose Tile, Damaged, Vendor 3-way, Delivery deduction toggle, Return Delete shortfall warning) -> `Sales -> Credits` -> Branded A4/80/58mm popup-free print for Invoice, Return slip & Installment agreement.
   - Assert 0 console errors, 0 pageerrors, 0px horizontal page overflow, sticky action column, and visible focus.
3. Visually inspect captured screenshots, fix any visual defects found, retake screenshots, and save compact evidence under `docs/reviews/sb-sales-ui-refine/`.
4. Run a read-only Cloudflare MCP verification confirming `hisabiq` preview still has 0 D1 bindings and live headers remain clean.
5. Update `PROJECT.md` with the completed `SB-SALES-01..06` wave handoff, run full CI checks, and open PR for `SB-SALES-06`.
```

---

## 5. Copy-Paste Prompts — Lane 2: Gemini + GitHub MCP (Backend & Migrations ONLY — Zero Frontend Edits!)

### Prompt 2A — `SB-SALES-02` (Migration `0040` + Core Sales, Void, Returns, Delivery & Credits Backend)
```text
Use GitHub MCP on repo `shuvodelux-commits/SherERP_Cloud`.
First read `AGENTS.md`, `docs/PARALLEL_EXECUTION.md`, and `docs/super-board/findings/collect-2026-12-29-sales-module-rules.md` from `main`.

Objective: Implement `SB-SALES-02` (BACKEND ONLY) on a fresh branch `feat/sb-sales-02-sales-returns-delivery-backend` from `main` (strict KISS, atomic D1 `db.batch()`, idempotent `operationId`, `HTTP 409` stale version guard).

Scope (Rules S01, S03–S18, S30, S32–S35):
1. Add numbered additive migration `staging-migrations/shop-owner-write/0040_owner_sales_delivery_and_return_extensions.sql` (and mirror in local D1 bootstrap/test helpers where shop migrations are listed):
   - Local delivery & pre-print snapshot columns (`owner_v2_sale_delivery_info` or additive columns on `owner_v2_sales`): `delivery_man_payee_id`, `delivery_man_name`, `delivery_man_phone`, `delivery_cost_paisa`, `delivery_cost_mode` (`shop_owner` | `customer_add` | `customer_direct`), `delivery_expense_id`, `courier_name`, `booking_memo_no`, `delivery_address`, `invoice_note`, `updated_at_ms`.
   - Return line extensions on `owner_return_batches` / return items: `bundle_component_id`, `restock_flag` (1=sellable, 0=damaged), `vendor_return_mode` (`own_shop` | `vendor_due_reduce` | `vendor_receivable` | `vendor_replacement_due` | `damaged`), `delivery_deduction_paisa`, `override_price_paisa`, `returned_serials_json`.
   - Pending vendor replacement tracking table `owner_vendor_replacements` (`replacement_id`, `vendor_id`, `product_id`, `return_id`, `qty_micro`, `unit_cost_paisa`, `status` OPEN/COLLECTED/VOIDED).
2. Settings (`src/db/m03-owner-settings.ts`): persist 4 boolean toggles (all default `false`): `'Enable Installments'`, `'Enable Local Delivery'`, `'Enable Courier Booking Memo'`, `'Enable Delivery Address Note'`.
3. Sales V2 & Void (`src/db/m03-owner-full-transactions-v2.ts`, `src/modules/m06-owner-full-transactions-v2-routes.ts`):
   - Support Local Delivery Man (Payee or Walk-in + Phone; ADR-007: Payee creates no payable) + 3-mode Delivery Cost (`shop_owner` auto-posts Cash Expense with Cash Session check; `customer_add` adds to Invoice Total separate from product COGS; `customer_direct` memo-only).
   - Add non-transactional `POST /api/owner/v2/sales/delivery-note` endpoint to update `courier_name`, `booking_memo_no`, `delivery_address`, `invoice_note` on invoice snapshot anytime for reprint (zero accounting mutation).
   - Sale Void: block if active linked Return exists (S03); preserve/convert post-sale collections (S05); book closed-session cash reversal into today's open session (S06); reverse linked Shop Owner Delivery Cash Expense; flip returned serials `SOLD -> IN_STOCK/DEFECTIVE`.
4. Returns, Full Return Edit, Return Delete Shortfall & Store Credits (`src/db/m03-owner-returns-edits.ts`, `src/modules/m07-owner-returns-edits-routes.ts`, `src/db/m03-owner-party-counter.ts`, `src/db/m03-owner-pos-drafts.ts`):
   - Discount proration + authorized return price override `0..grossLineTotal` (S07), Bundle component return from bundle share (S08), Loose Tile return (S09), Due-first settlement (S10), Walk-in Paid Cash/Bank return (S11), Damaged write-off (S12), Mandatory serial `IN_STOCK`/`DEFECTIVE` (S13), Vendor 3-way return + collect pending replacement (S14), Delivery Cost return distribution & full-return deduction with override toggle (S34).
   - Return Delete: FIFO spillover from original lot -> next FIFO lots -> `OVERSOLD` only if total stock insufficient; spent Store Credit -> Customer Due shortfall (S15).
   - Full atomic Return Edit using same delta/shortfall engine (S16).
   - Store Credit apply-to-invoice + reversible Cash/Bank refund (S17); Shop-wide active Drafts + Creator/Manager/Owner delete check (S18).

STRICT FILE BOUNDARY: Backend & migrations ONLY (`staging-migrations/**`, `src/db/**`, `src/modules/**`). Do NOT modify `frontend/hisabiq-ui/**` (owned by Antigravity), `legacy/source/**`, or `wrangler.preview.jsonc`. Open PR using `.github/pull_request_template.md` and ensure all GitHub Actions CI checks pass.
```

### Prompt 2B — `SB-SALES-03` (Migration `0041` Real D1 Installments + Quotations + Warranty FIFO + Cheques Backend)
```text
Use GitHub MCP on repo `shuvodelux-commits/SherERP_Cloud` from fresh `main` (after SB-SALES-02 merges).
Read `docs/super-board/findings/collect-2026-12-29-sales-module-rules.md` and `frontend/hisabiq-ui/src/installments/*` (read-only reference for domain types).

Objective: Implement `SB-SALES-03` (BACKEND ONLY) on branch `feat/sb-sales-03-installments-quotations-warranty`:
1. Add numbered migration `staging-migrations/shop-owner-write/0041_owner_installments.sql`:
   - `owner_installment_agreements` (linked to `invoice_id`, `customer_id`, `cash_total_paisa`, `markup_mode`, `markup_paisa`, `agreement_total_paisa`, `down_payment_paisa`, `frequency`, `status`, `version`).
   - `owner_installment_schedules` (`schedule_id`, `agreement_id`, `seq_no`, `due_date`, `amount_paisa`, `paid_paisa`, `edited_amount`, `edited_date`, `status`).
   - `owner_installment_receipts` (`receipt_id`, `agreement_id`, `operation_id`, `paid_date`, `method`, `bank_account_id`, `cheque_id`, `amount_paisa`, `allocations_json`, `status`).
   - `owner_installment_events` (`event_id`, `agreement_id`, `event_type` SCHEDULE_REVISION | EARLY_SETTLEMENT | RETURN_ADJUSTMENT | RECEIPT_REVERSAL, `payload_json`, `reason`, `actor_id`, `created_at_ms`).
2. Create `src/db/m06-owner-installments.ts` & `src/modules/m06-owner-installments-routes.ts` and mount in `src/m03-owner-redemption-worker.js`:
   - Enforce `'Enable Installments'` ON for creating new agreements (HTTP 403/409 when OFF), while ALWAYS allowing read/collect/reschedule/settle/reverse on pre-existing unpaid agreements (S31).
   - Named Customer mandatory (no Walk-in); atomic receipt allocation oldest-first crediting Customer Receivable + Cash/Bank (Cash Session gated for Cash) or PENDING Cheque; Reschedule; Early Settlement waiving unearned markup as Settlement Discount; Return Adjustment reducing remaining schedule first then refunding/crediting excess; Receipt Reversal; block Sale Void while unreversed installment receipts exist (S04, S21).
3. Quotations (`src/db/m06-owner-quotations.ts`): `Convert to Sale` defaults to quoted prices with `refreshCurrentPrices` option; hard-block Expired/Declined/Converted quotes unless re-opened; atomic `convertedInvoiceId` back-link (S19).
4. Warranty (`src/db/m03-owner-warranty-serials.ts`): require linked Customer; Replacement claim atomically deducts 1 FIFO unit at ৳0 revenue + records COGS (S20).
5. Cheques (`src/db/m08-owner-cheques.ts` + `src/db/m03-owner-full-transactions-v2.ts`): link PENDING Cheques on Sales & Installments -> CLEAR posts Bank deposit, BOUNCE restores Invoice Due & Installment unpaid balance (S02).

STRICT FILE BOUNDARY: Backend & migrations ONLY. Do NOT edit `frontend/hisabiq-ui/**` (owned by Antigravity). Open PR using `.github/pull_request_template.md` and ensure all GitHub Actions CI checks pass.
```

### Prompt 2C — `SB-SALES-04` (Universal Sales RBAC, Lock Date, Cost Privacy, Discount/Price Caps & Reports/Daybook Conservation Backend)
```text
Use GitHub MCP on repo `shuvodelux-commits/SherERP_Cloud` from fresh `main` (after SB-SALES-03 merges).
Read `docs/super-board/findings/collect-2026-12-29-sales-module-rules.md` and `src/db/m08-party-ledger-rules-engine.ts` (`evaluateStaffTimeWindow`).

Objective: Implement `SB-SALES-04` (BACKEND ONLY) on branch `feat/sb-sales-04-sales-rbac-lockdate-conservation`:
1. Wire `evaluateStaffTimeWindow` (`view`, `edit`, `delete`) across ALL Sales routes:
   - `m06-owner-full-transactions-v2-routes.ts`, `m07-owner-returns-edits-routes.ts`, `m06-owner-pos-drafts-routes.ts`, `m06-owner-quotations-cheques-routes.ts`, `m06-owner-installments-routes.ts` (S22).
2. Enforce `money.lockDate` across Sales create/edit/void, Return create/edit/delete, and Installment create/collect/reverse: hard-block Staff on or before `lockDate`, allow Owner only with explicit `overrideLockDate: true` + immutable audit event (S22).
3. Cost/Profit Privacy & Discount/Price Guardrails (S23):
   - Strip Purchase Cost, COGS, and Profit fields on server JSON responses when Staff lacks cost permission.
   - Enforce Settings `discountLimit` and `priceOverride` (`Owner only` vs `Authorized employee`) on server Sale create/edit and Return price override.
4. Reports & Daybook Conservation (`src/modules/sales-report-read.ts`, `src/modules/daybook-sales-purchases.ts`, `src/modules/daybook-returns.ts`) (S25):
   - Guarantee `Net Sales = Gross Sales − Sales Returns`, `Net COGS = Sale FIFO COGS − Restocked Return COGS + Warranty Replacement COGS` (excluding damaged non-restock COGS reversal), `Gross Profit = Net Sales − Net COGS`, and keep `Customer Collect — Add to Invoice` Delivery Charge separated from product COGS/profit while `Customer Collect — Direct` stays memo-only.

STRICT FILE BOUNDARY: Backend ONLY (`src/**`). Do NOT edit `frontend/hisabiq-ui/**` (owned by Antigravity). Open PR using `.github/pull_request_template.md` and verify all GitHub Actions CI checks pass.
```

---

## 6. Copy-Paste Prompts — Lane 3: Gemini + Remote Desktop Commander MCP (Local Desktop CLI & Real Hardware QA)

> [!CAUTION]
> Per `AGENTS.md`, Remote Desktop Commander is **ONLY** for local desktop CLI / local environment / physical printer checks — never for routine GitHub source editing.

### Prompt 3A — Local `wrangler` / `workerd` D1 Migration Drills (`0040` & `0041`)
```text
Use Remote Desktop Commander MCP on my local desktop repo checkout (`SherERP_Cloud`) — READ-ONLY git verification + LOCAL D1 ONLY (NEVER pass `--remote`, NEVER edit code here).

1. Fetch and checkout the PR branch (`feat/sb-sales-02-sales-returns-delivery-backend` or `feat/sb-sales-03-installments-quotations-warranty`).
2. Run local D1 schema & migration verification against an isolated local Wrangler D1 state:
   - Apply all `staging-migrations/shop-owner-write/*.sql` locally including `0040_owner_sales_delivery_and_return_extensions.sql` and `0041_owner_installments.sql`.
   - Verify every new table/column/index exists via local `sqlite_master` / `PRAGMA table_info(...)` and re-running idempotent checks succeeds with zero SQL errors.
3. Run `npm run typecheck:worker` and the targeted local Workerd/D1 tests (`node --test tests/m06-m07-sales-returns-delivery-unit.test.mjs tests/m06-installments-quotations-warranty-d1.test.mjs`).
4. Report exact CLI outputs and pass/fail counts back so I can merge the PR.
```

### Prompt 3B — Real Local Desktop Build, 58mm/80mm Thermal Print Test & Gated D1 Rollout Runbook
```text
Use Remote Desktop Commander MCP on my local desktop ONLY after `SB-SALES-01..06` are all merged to `main`.

Phase 1 — Local Build & Real Printer Verification (No Remote Changes):
1. `git fetch origin main && git checkout main && git pull --ff-only origin main`.
2. Run `npm run build:hisabiq-ui` and start a local preview server so I can physically test on my real 58mm and 80mm thermal printers:
   - Print a **Sales Invoice** with Delivery Man + Courier Name + Booking Memo + Delivery Address + Note under products (A4, 80mm, 58mm).
   - Print a **Sales Return Slip** (A4, 80mm, 58mm) — verify popup-free, zero clipped edges, Bangla crisp.
   - Print an **Installment Agreement & Receipt** (A4, 80mm, 58mm).

Phase 2 — ONLY AFTER I explicitly reply "APPROVE D1 ROLLOUT":
1. Capture and record a Cloudflare D1 Time-Travel bookmark for `shererp-shop-001` and `hisabiq-shop-pool-01..03` BEFORE any remote SQL.
2. Apply `0040` and `0041` strictly one shop DB at a time, verifying `sqlite_master` + zero row loss after each DB.
3. NEVER touch `hisabiq` preview Worker (must remain 0 D1 bindings).
```

---

## 7. Quick Handoff Rule Between the 3 Chats

Whenever a PR merges into `main`, paste just **1 line** into the next chat:
> `PR #<number> (<ticket>) merged to main @ <short-sha>. Pull fresh origin/main and start <next prompt>.`

That keeps all 3 agents synchronized on the exact same `main` commit with **zero overlapping files and zero merge conflicts**.
