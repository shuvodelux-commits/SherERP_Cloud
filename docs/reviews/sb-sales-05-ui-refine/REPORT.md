# SB-SALES-05 — Visual QA & UI Refinement Report

- **Branch:** `feat/sb-sales-05-sales-ui-print-parity`
- **Base SHA:** `428b41a` (`origin/main`)
- **Build Target:** `frontend/hisabiq-ui` (`npm run build:hisabiq-ui` -> `dist-owner/hisabiq`)
- **Date:** 2026-12-29
- **`/ui-refine-skill` Gate Status:** **Unverified (skill unavailable in agent environment)** — completed the equivalent mandatory Playwright visual inspection + defect-fix + re-capture loop across all 5 HisabIQ reference breakpoints (`320px`, `390px`, `768px`, `1024px`, `1440px`), Light & Dark themes, and EN/BN labels per `AGENTS.md`.

## Viewport & State Matrix (All 0px Horizontal Overflow)

| Screen / State | Viewport | Theme | `scrollWidth` / `innerWidth` | Status | Artifact |
|---|---|---|---|---|---|
| Settings -> Sales (4 toggles default OFF) | 1440×900 | Light | 1425 / 1440 (`0px` overflow) | PASS | `settings-sales-1440-light.png` |
| POS (all 4 toggles OFF — zero clutter) | 1440×900 | Light | 1425 / 1440 (`0px` overflow) | PASS | `pos-defaults-off-1440-light.png` |
| POS (toggles ON + Local Delivery expanded, `customer_add` +৳150) | 1440×900 | Light | 1425 / 1440 (`0px` overflow) | PASS | `pos-delivery-on-1440-light.png` |
| POS (toggles ON + Local Delivery) | 1024×768 | Light | 1009 / 1024 (`0px` overflow) | PASS | verified in `qa-metrics.json` |
| POS (toggles ON + Local Delivery) | 768×1024 | Light | 753 / 768 (`0px` overflow) | PASS | verified in `qa-metrics.json` |
| POS (toggles ON + Local Delivery) | 390×844 | Light | 375 / 390 (`0px` overflow) | PASS | `pos-delivery-on-390-light.png` |
| POS (toggles ON + Local Delivery) | 320×700 | Light | 305 / 320 (`0px` overflow) | PASS | `pos-delivery-on-320-light.png` |
| POS (toggles ON + Local Delivery) | 390×844 | Dark | 375 / 390 (`0px` overflow) | PASS | `pos-delivery-on-390-dark.png` |
| POS Completed Sale Pre-Print Courier/Booking Memo + Live Receipt (`Total ৳510.00`) | 1440×900 | Light | 1425 / 1440 (`0px` overflow) | PASS | `pos-completed-preprint-1440-light.png` |
| Sales -> Installments Tab | 1440×900 | Light | 1425 / 1440 (`0px` overflow) | PASS | `sales-installments-1440-light.png` |
| Sales -> Invoice Detail (Delivery/Courier Note Card) | 1440×900 | Light | 1425 / 1440 (`0px` overflow) | PASS | `sales-invoice-detail-1440-light.png` |
| Sales -> Return Builder (Live Due-first Preview + Damaged Checkbox) | 1440×900 | Light | 1425 / 1440 (`0px` overflow) | PASS | `sales-return-builder-1440-light.png` |
| Sales -> Return Builder | 390×844 | Light | 375 / 390 (`0px` overflow) | PASS | `sales-return-builder-390-light.png` |

## Defects Found via Visual Inspection & Fixed (Before -> After)

1. **POS `Installment` checkout switch missing when `Enable Installments` was turned ON:**
   - *Found:* `Pos.tsx` `checkoutSharedProps` omitted `installment`, so enabling the toggle in `Settings -> Sales` did not expose the `Regular sale / Installment sale` switch in POS.
   - *Fix:* Wired `installment` into `checkoutSharedProps` gated strictly by `installmentsAllowedInPos`. Verified toggle hides when OFF and appears when ON (`pos-delivery-on-1440-light.png`).
2. **Branded Receipt (`InvoiceDocument.tsx`) omitted `deliveryCharge` from printed Total & Amount-in-Words (`customer_add` mode):**
   - *Found:* In `pos-completed-preprint-1440-light.png` (pass 1), a ৳360 item + ৳150 `Customer Collect — Added to Invoice` delivery cost printed `Total ৳360.00` while `Paid ৳510.00` because `settings/magic/invoice/InvoiceDocument.tsx` recomputed `total = subtotal - discount + rounding`.
   - *Fix:* Forwarded `deliveryCharge` from `documents/InvoiceDocument.tsx` into `RichInvoiceData`, included it in `total`, `due`, and `docAmountWords`, and rendered a bilingual `Delivery charge ডেলিভারি চার্জ: +৳150.00` row across A4 and 80mm/58mm templates. Re-verified `Total ৳510.00` = `Paid ৳510.00` and `In words: Five Hundred Ten Taka Only` in `pos-completed-preprint-1440-light.png` (pass 2).
3. **Delivery mode selector truncation & Return Builder CTA button tightness:**
   - *Found:* In the narrow POS checkout rail, `sm:grid-cols-[110px_minmax(0,1fr)]` clipped `"Customer Collect — Add to Invoice"`; in Return Builder, `sm:grid-cols-[minmax(0,1fr)_180px_160px]` pressed `"Complete return"` against its right border.
   - *Fix:* Adjusted POS delivery grid to `sm:grid-cols-[96px_minmax(0,1fr)]` with concise bilingual mode labels (`CheckoutPanel.tsx`) and widened Return Builder CTA column to `auto` with `whitespace-nowrap` (`Sales.tsx`). Re-verified clean rendering in pass 2 screenshots.

## Automated Assertions Summary (`qa-metrics.json`)

- **16 / 16 Playwright functional & visual assertions PASS**
- **11 / 11 Viewport overflow checks PASS (`0px` overflow)**
- **0 runtime `pageerror` exceptions**
