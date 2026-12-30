# SB-PURCHASE-04 — Visual QA & UI Refinement Report

- **Branch:** `feat/sb-purchase-04-purchase-ui-toggles-and-playwright-qa`
- **Base SHA:** `0f18b9d` (`origin/main`)
- **Build Target:** `frontend/hisabiq-ui` (`npm run build:hisabiq-ui` -> `dist-owner/hisabiq`)
- **Date:** 2026-12-30
- **`/ui-refine-skill` Gate Status:** **Unverified (skill unavailable in agent environment)** — completed the equivalent mandatory Playwright before/after visual inspection + defect-fix + re-capture loop across all 5 HisabIQ reference breakpoints (`320px`, `390px`, `768px`, `1024px`, `1440px`), Light & Dark themes, and EN/BN labels per `AGENTS.md`.

## Viewport & State Matrix (10 / 10 Checks: `0px` Horizontal Overflow)

| Screen / State | Viewport | Theme | `scrollWidth` / `innerWidth` | Status | Artifact |
|---|---|---|---|---|---|
| Settings -> Purchases (3 toggles default OFF, no By-Qty clutter) | 1440×900 | Light | 1425 / 1440 (`0px` overflow) | PASS | `settings-purchases-default-off-1440-light.png` |
| Purchase Editor (All 3 toggles OFF — ultra-clean 7-col form) | 1440×900 | Light | 1425 / 1440 (`0px` overflow) | PASS | `purchase-editor-off-1440-light.png` |
| Purchase Editor (All 3 toggles OFF) | 390×844 | Light | 375 / 390 (`0px` overflow) | PASS | `purchase-editor-off-390-light.png` |
| Purchase Editor (All 3 toggles ON — Lot sale, Landed chip, +% Margin, Master opt-in) | 1440×900 | Light | 1425 / 1440 (`0px` overflow) | PASS | `purchase-editor-on-1440-light.png` |
| Purchase Editor (All 3 toggles ON — Extra Costs By-Value + Cheque + Summary) | 1440×900 | Light | 1425 / 1440 (`0px` overflow) | PASS | `purchase-editor-on-extra-cheque-1440-light.png` |
| Purchase Editor (All 3 toggles ON) | 1024×768 | Light | 1009 / 1024 (`0px` overflow) | PASS | verified in `qa-metrics.json` |
| Purchase Editor (All 3 toggles ON) | 768×1024 | Light | 753 / 768 (`0px` overflow) | PASS | verified in `qa-metrics.json` |
| Purchase Editor (All 3 toggles ON) | 390×844 | Light | 375 / 390 (`0px` overflow) | PASS | `purchase-editor-on-390-light.png` |
| Purchase Editor (All 3 toggles ON) | 390×844 | Dark | 375 / 390 (`0px` overflow) | PASS | `purchase-editor-on-390-dark.png` |
| Purchase Editor (All 3 toggles ON) | 320×700 | Light | 305 / 320 (`0px` overflow) | PASS | `purchase-editor-on-320-light.png` |
| Purchases -> Bill Detail (Extra Costs + Landed Cost + A4/80mm/58mm Print) | 1440×900 | Light | 1425 / 1440 (`0px` overflow) | PASS | `purchases-bill-detail-1440-light.png` |
| Purchases -> Delete Guard (`409 SOLD_LOT` bilingual warning badge) | 1440×900 | Light | 1425 / 1440 (`0px` overflow) | PASS | `purchases-delete-guard-409-1440-light.png` |

## Defects Found via Visual Inspection & Fixed (Baseline -> Pass 1 -> Pass 2 -> Pass 3)

1. **Baseline clipped `"Lot sale Def"` chip & cluttered default Purchase Cart (`purchase-new-390.png` baseline):**
   - *Found:* Baseline Purchase Cart always rendered the `Lot sale` column and clipped `"Lot sale Default ৳500/Pcs"` mid-word at `390px`; `Settings -> Purchases` lacked the 3 default-OFF toggles and exposed a demo `"Additional cost allocation: By value / By quantity"` dropdown.
   - *Fix:* Wired all 3 default-OFF live toggles (`enablePurchaseExtraCosts`, `showPurchaseLotSellingPrice`, `enablePurchaseChequeAdvance`), hid `Lot sale` column by default (7-column compact grid), replaced clipped chip with clean `"Batch / details"` trigger, and removed the By-Qty clutter dropdown per Rule `P04`.
2. **Pass 1 mobile 7-column CSS mismatch (`purchase-editor-off-390-light.png`):**
   - *Found:* Existing `@container purchase-cart` CSS in `index.css` assumed 8 children (`:nth-child(6)::before { content: "Lot sale" }`), causing the `Total` (`৳350`) cell in 7-column OFF mode to render on row 3 under a misleading `"Lot sale"` label, and caused `Qty`/`Cost` left-clipping when `+%` margin buttons forced inner horizontal scroll.
   - *Fix:* Added explicit `[data-cart-kind="purchase"][data-purchase-lot-sale-visible="false"]` 7-column rules across mobile (`<=619px`, `<=839px`) and tablet/desktop (`>=768px`), and added `flex-wrap` to `[data-purchase-margin-helper]`. Verified clean rendering in Pass 2 (`purchase-editor-off-390-light.png`, `purchase-editor-on-390-light.png`, `purchase-editor-on-390-dark.png`, `purchase-editor-on-320-light.png`).
3. **Pass 1 mobile `PageHeader` title/button overlap (`purchase-editor-off-390-light.png` & `320px`):**
   - *Found:* `PageHeader compact` kept `"New purchase"` and `[Settings] [Drafts (0)] [<- Purchases]` on one nowrap row, colliding at `390px` and `320px`.
   - *Fix:* Removed `compact` from `PurchaseEditor.tsx` `<PageHeader>` so title stacks cleanly above action buttons on narrow phones while remaining single-row on `sm:` / desktop.
4. **Pass 1 live GET Purchase hydrator omitted `extraCosts` & `effectiveLandedUnitCost` (`purchases-bill-detail-1440-light.png`):**
   - *Found:* `BillDetailDialog` displayed `Base: ৳350` without `Landed: ৳420` or the teal `Extra Cost Breakdown` card because `shererp-live-store.ts` `mappedPurchases` did not map `extraCosts`, `effectiveLandedUnitCost`, `allocatedExtraCost`, or Cheque fields from `/api/owner/v2/purchases`.
   - *Fix:* Mapped all 4 fields in `shererp-live-store.ts` and verified both `Landed: ৳420` / `Landed: ৳144` and `EXTRA COST BREAKDOWN: Transport · Cash · Rahim Van · ৳94` in Pass 2 `purchases-bill-detail-1440-light.png`.
5. **Pass 2 desktop `display: contents` grid spill on `Lot sale` cell (`purchase-editor-on-1440-light.png`):**
   - *Found:* On `>=768px`, `index.css` applies `display: contents` to `[data-cart-field]`, which flattened the 3 sibling controls inside `Lot sale` (`NumericInput`, `+%` margin helper, `Update master price`) into columns 6, 7, and 8 — pushing `Total` (`৳350`) and the delete button onto a second row underneath.
   - *Fix:* Wrapped the 3 `Lot sale` controls in a single `<div className="min-w-0 space-y-1">` inside `[data-cart-field="Lot sale · বিক্রয়মূল্য"]` and widened column 6 to `184px`. Re-verified razor-sharp single-row alignment in Pass 3 `purchase-editor-on-1440-light.png`.

## Automated Verification Summary

- **`tests/m05-purchase-frontend-rules.test.mjs`:** `8 / 8 PASS` (RED -> GREEN)
- **`tests/m01-popup-free-reports-and-statements.test.mjs` + `tests/m06-sales-frontend-rules.test.mjs`:** `10 / 10 PASS` (zero regressions)
- **`qa/m05-purchase-workflows.spec.mjs`:** `4 / 4 PASS` across `1440px`, `1024px`, `768px`, `390px` (Light & Dark), and `320px`
- **Viewport overflow checks (`qa-metrics.json`):** `10 / 10 PASS` (`0px` overflow)
- **TypeScript (`tsc --noEmit`) on all touched `SB-PURCHASE-04` files:** `0` errors
- **Vite build (`npm run build:hisabiq-ui`) & `npm run docs:check`:** PASS
