# Super-Collect Findings — 3-Mode Lot Pricing UI, Stock History Badges & POS Lot Picker

- **Lane:** `super-collect` (Triage & Verification)
- **Baseline:** `main@fe48dbda` (post-PR #1228: `feat(m05/m07): 3-mode lot selling price, exact return lot pinning, V2 stock history & Settings UI`)
- **Date:** 2026-12-27
- **Execution Mode:** GitHub MCP Server Only (CI + Playwright Artifacts via `.github/workflows/hisabiq-react-ui-qa.yml`)
- **Ticket Count:** 5 verified findings (4 implementation tickets + 1 branch hygiene ticket — all immediately actionable; zero overflow waves required)

---

## Verified Findings

### `LOT-UI-F01` — Live Store Hydration Drops Per-Lot `unitSell` and Stock History `lotId` / `unitCost`
- **Severity:** High (Data Visibility Gap)
- **Verified Files & Symbols:**
  - `frontend/hisabiq-ui/src/integration/shererp-live-store.ts` (`applyLiveBundle`, `mappedLots`, `mappedMovements`)
  - `frontend/hisabiq-ui/src/types/erp.ts` (`StockLot`, `StockMovement`)
  - Backend producers (shipped in PR #1228): `src/db/m03-owner-products-master.ts` (`readOwnerAllStockLots` → `unitSell`, `readOwnerStockHistory` → `lotId`, `unitCost`)
- **Evidence:**
  - `applyLiveBundle` maps `bundle.lots` into `mappedLots` without reading `r.unitSell` / `r.unit_sell` into `StockLot.sellingPrice` (code search confirmed zero `unitSell` references in `shererp-live-store.ts`).
  - `mappedMovements` maps `/api/owner/products/history` rows to `{ id, productId, date, type, quantity, balance, reference, note }` and discards `r.lotId` and `r.unitCost`.
- **Impact:** In live D1 mode, per-lot selling prices persisted in `owner_v2_stock_lot_pricing` never hydrate into `availableStockLots()`, and Stock History omits the exact lot ID and cost restored on customer sales returns.
- **Recommended Ticket (`SB-LOT-01`):** Map `unitSell` → `StockLot.sellingPrice` and `lotId`/`unitCost` → `StockMovement`, with RED-then-GREEN unit tests in `tests/m03-hisabiq-react-live-store.test.mjs`.

---

### `LOT-UI-F02` — Products Stock Lots Tab Missing Inline Selling Price Editor & Stock History Lot/Cost Badges
- **Severity:** High (Feature Completeness Gap)
- **Verified Files & Symbols:**
  - `frontend/hisabiq-ui/src/components/products/ProductInventoryViews.tsx` (`StockLotsView`, `StockHistoryView`)
  - `frontend/hisabiq-ui/src/pages/Products.tsx` (`<StockLotsView />`, `<StockHistoryView />`)
  - Live client helper (shipped in PR #1228): `updateSherErpLotSellingPrice` in `frontend/hisabiq-ui/src/integration/shererp-live-store.ts` (`POST /api/owner/products/lots/update-price`, RBAC `products:edit`)
- **Evidence:**
  - `StockLotsView` renders `onCorrectLotCost` (`data-lot-correct-cost={lot.id}` + modal dialog) in the unit cost cell, and renders `sellingPriceForStockLot(product, lot, product.unit)` in the selling price cell, with no edit action or dialog wired to `updateSherErpLotSellingPrice`.
  - `StockHistoryView` renders movement type, reference, and note, without dedicated `lotId` / `unitCost` badges when present on V2 Purchases, V2 Sales, or exact lot-pinned Returns.
- **Impact:** Business owners using Mode 2 (`per_lot_price`) have no UI in `Products → Stock Lots` to update per-lot selling prices, and cannot visually audit exact lot-pinned return costs at a glance in `Products → Stock History`.
- **Recommended Ticket (`SB-LOT-02`):** Add `onUpdateLotSellingPrice` inline edit trigger + modal dialog in `StockLotsView` (wired in `Products.tsx` to `updateSherErpLotSellingPrice`) and crisp `lotId` + `৳unitCost` badges in `StockHistoryView`, with RED-then-GREEN tests and `hisabiq-react-ui-qa.yml` Playwright `1440px`/`390px` screenshot verification.

---

### `LOT-UI-F03` — POS Cart Still Calls Legacy `resolveLotSalePrice` Instead of Shop's 3-Mode `lotSellingPriceMode`
- **Severity:** High (Behavior Mismatch)
- **Verified Files & Symbols:**
  - `frontend/hisabiq-ui/src/hooks/usePosCart.ts` (`line`, `updateLine`)
  - `frontend/hisabiq-ui/src/components/pos/CartTable.tsx` (lot-price mixed check)
  - `frontend/hisabiq-ui/src/utils/lotSellingPrice.ts` (`resolveLotSalePrice`)
  - Backend-parity helper (shipped in PR #1228): `frontend/hisabiq-ui/src/utils/lotPricing.ts` (`resolveClientPosLotPricing`, `normalizeLotSellingPriceMode`)
- **Evidence:**
  - `usePosCart.ts` and `CartTable.tsx` invoke `resolveLotSalePrice(product, unit, baseQty, availableStockLots(), productOffers)` and never read `lotSellingPriceMode` from `TenantSettings` / `getHydratedSherErpSettings()`.
  - `resolveClientPosLotPricing` in `lotPricing.ts` is currently unused by POS.
- **Impact:** Toggling between Mode 1 (`master_price`), Mode 2 (`per_lot_price`), and Mode 3 (`latest_lot_price`) in `Settings → Products & stock` does not alter POS cart default unit pricing, latest-lot market pricing, or Mode 2 multi-lot split alerts.
- **Recommended Ticket (`SB-LOT-03`):** Wire `lotSellingPriceMode` into `resolveLotSalePrice` / `usePosCart` via `resolveClientPosLotPricing` (preserving tile-product guards and offer precedence), with RED-then-GREEN parity tests covering all 3 modes.

---

### `LOT-UI-F04` — POS Mode 2 Per-Lot Picker & `lotId` Payload Missing from `CartLine` and `buildPosSaleApiBody`
- **Severity:** High (End-to-End Flow Gap)
- **Verified Files & Symbols:**
  - `frontend/hisabiq-ui/src/integration/shererp-live-store.ts` (`SherErpPosSalePayload`, `buildPosSaleApiBody`)
  - `frontend/hisabiq-ui/src/hooks/usePosCart.ts` (`CartLine`)
  - `frontend/hisabiq-ui/src/components/pos/CartTable.tsx` & `PosLineEditSheet.tsx`
  - `frontend/hisabiq-ui/src/pages/Pos.tsx`
  - Backend consumer (shipped in PR #1228): `src/db/m03-owner-full-transactions-v2.ts` (`postOwnerFullSaleV2` → `it.lotId` / `preferredLot`)
- **Evidence:**
  - Code search confirmed `lotId` does not appear in `SherErpPosSalePayload` or `buildPosSaleApiBody` inside `shererp-live-store.ts`.
  - Neither desktop `CartTable.tsx` nor handheld `PosLineEditSheet.tsx` exposes a Mode 2 lot selector or auto-split action when a product has multiple active lots with distinct selling prices.
- **Impact:** Cashiers cannot select a specific lot during POS checkout in Mode 2, and `postOwnerFullSaleV2`'s `preferredLot` support is unreachable from the UI.
- **Recommended Ticket (`SB-LOT-04`):** Add optional `lotId?: string` on `CartLine` and `SherErpPosSalePayload` → `buildPosSaleApiBody`, add compact Mode 2 lot selector + split-by-lot helper in `CartTable.tsx` and `PosLineEditSheet.tsx` (shown only in `per_lot_price` mode when >1 active lot exists), keeping existing POS payment UI 100% untouched.

---

### `LOT-UI-F05` — Stale Pre-#1228 Remote Branch Left on GitHub
- **Severity:** Low (Repository Hygiene)
- **Verified Ref:** `origin/feat/lot-pricing-modes-and-return-pinning` (`ccb0f35553615f98b2e44a8701fb7293ddebb116`)
- **Evidence:** `list_branches` and `list_commits` show `feat/lot-pricing-modes-and-return-pinning` points to commit `ccb0f355` (the parent of PR #1228, 0 commits ahead of pre-#1228 `main`).
- **Impact:** Minor branch clutter; risk of checking out obsolete code.
- **Recommended Ticket (`SB-LOT-05`):** Delete stale remote ref `feat/lot-pricing-modes-and-return-pinning` during `git-sync`.

---

## Execution Plan (Super-Board Lanes)

| Ticket | Scope | Target Branch | Required Gates |
|---|---|---|---|
| `SB-LOT-01` | Live store `unitSell` + Stock History `lotId`/`unitCost` hydration | `feat/lot-ui-01-live-hydration` | `super-build` (RED→GREEN) → `super-qa` + `pr-security-review` → `super-review` → `git-sync` |
| `SB-LOT-02` | Products `StockLotsView` inline selling-price edit + `StockHistoryView` lot/cost badges | `feat/lot-ui-02-products-lots-history` | `super-build` → `super-qa` (incl. `hisabiq-react-ui-qa.yml` 1440px/390px screenshots) + `pr-security-review` → `super-review` |
| `SB-LOT-03` | POS 3-mode `lotSellingPriceMode` integration in `usePosCart` & `lotSellingPrice` | `feat/lot-ui-03-pos-3mode-pricing` | `super-build` → `super-qa` + `pr-security-review` → `super-review` |
| `SB-LOT-04` | POS Mode 2 per-lot picker + `lotId` submission in `buildPosSaleApiBody` | `feat/lot-ui-04-pos-lot-picker` | `super-build` → `super-qa` (incl. `hisabiq-react-ui-qa.yml` 1440px/390px screenshots) + `pr-security-review` → `super-review` |
| `SB-LOT-05` | Clean up stale remote branch `feat/lot-pricing-modes-and-return-pinning` | `git-sync` | Verify 0 unique commits before deletion |
