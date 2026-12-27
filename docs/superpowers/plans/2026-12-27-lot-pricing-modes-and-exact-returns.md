# 3-Mode Lot Selling Price, Exact Return Lot Pinning & Full V2 Stock History

**Branch:** `feat/lot-pricing-modes-exact-return-history`
**Base:** `main@ccb0f35553615f98b2e44a8701fb7293ddebb116`

## Shipped in Foundation Commit (Zero-Conflict New Files)
1. **`staging-migrations/shop-owner-write/0039_owner_v2_lot_pricing_and_draws.sql`**
   - `owner_v2_stock_lot_pricing`: per-lot selling price sidecar for both V1 and V2 lots.
   - `owner_v2_sale_lot_draws`: exact invoice-line -> stock-lot FIFO draw ledger with `returned_micro`.
   - `owner_return_lot_restorations`: exact return-batch -> stock-lot restoration ledger for Stock History & exact reversal on sales return delete.
2. **`src/db/m05-lot-pricing-and-draws.ts`**
   - 3-mode lot selling price logic (`master_price`, `per_lot_price`, `latest_lot_price`).
   - Exact FIFO lot draw allocation (with Mode 2 `preferredLot` & auto-split) and exact return-to-lot pinning (`LOT-101 @ 550` never drifts into newer `LOT-102 @ 600`).
   - Full V2 stock history reader (`readV2StockHistoryEvents`).
3. **`frontend/hisabiq-ui/src/utils/lotPricing.ts`** & **`frontend/hisabiq-ui/src/settings/magic/LotPricingModeCard.tsx`**
   - Pure frontend mirror + bilingual Settings UI radio card.
4. **`tests/m05-lot-pricing-and-exact-returns.test.mjs`**
   - Real `node:sqlite` TDD suite covering all 3 modes, exact LOT-101 return pinning, FIFO resale, V2 Stock History, return deletion reversal, and SQL-time auth denial.

## Remaining Surgical Wiring (Once `BILL-PC` Reconnects)
Existing files were intentionally left untouched in this GitHub-MCP-only commit (since `get_file_contents` does not surface raw file text for existing files). Wire these callers cleanly on `BILL-PC`:

1. **`tsconfig.json`:** Register `"src/db/m05-lot-pricing-and-draws.ts"`.
2. **`src/provisioning/shop-pool-bootstrap.ts`:** Add `'owner_v2_sale_lot_draws'` to the `extCheck` upgrade sentinel list (`< 10`).
3. **`src/db/m03-owner-settings.ts`:** Accept `'Lot Selling Price Mode'` via `validateLotSellingPriceMode` in `updateOwnerSettings`.
4. **`src/db/m03-owner-full-transactions-v2.ts`:**
   - In `postOwnerFullPurchaseV2` & `updateOwnerPurchaseV2`: upsert lot selling price into `owner_v2_stock_lot_pricing` and gate `UPDATE products SET selling_price_text = ...` with `shouldSyncMasterSellingPriceOnPurchase(mode, ...)`.
   - In `postOwnerFullSaleV2`: accept optional per-line `lotId` (`parseLotId`), embed `buildInsertSaleLotDrawStmts(...)` inside the sale `db.batch()`.
   - In `voidOwnerSaleV2`: restore exact lots from `owner_v2_sale_lot_draws` when present (fallback to reverse-FIFO for pre-0039 invoices).
5. **`src/db/m03-owner-returns-edits.ts`:**
   - In `completeOwnerReturnBatch`: use `planExactReturnLotRestorations` + `owner_v2_sale_lot_draws` + `owner_return_lot_restorations` inside the atomic return batch.
   - In `deleteOwnerSalesReturn`: reverse via `owner_return_lot_restorations` when present.
6. **`src/db/m03-owner-products-master.ts` & `src/modules/m05-owner-products-master-routes.ts`:**
   - Include `unitSell` from `readLotSellingPriceMap` in `readOwnerProductLots` and `readOwnerAllStockLots`.
   - Merge `readV2StockHistoryEvents(db, { productId })` into `readOwnerStockHistory`.
   - Add `POST /api/owner/products/lots/update-price` wired to `upsertOwnerLotSellingPrice`.
7. **Frontend (`TenantSettingsProvider.tsx`, `LiveSettingsSection.tsx`, `Products.tsx`, `Pos.tsx`):**
   - Mount `<LotPricingModeCard>` inside `Settings -> Products & stock`.
   - Show `Lot Selling Price` (inline editable in Mode 2) in `Products -> Stock Lots` and Lot ID + Cost badge in `Products -> Stock History`.
   - Wire `resolveClientPosLotPricing` in `Pos.tsx` for Mode 1 / Mode 2 (auto-split + lot picker) / Mode 3 (latest market price).
