# Super-Board Collect Findings — M13 Remaining `src/modules/` (160), `src/party/` (18), `src/migration/` (22), `src/ui/` (12) & `src/http/` (1) (2026-12-22)

**Lane:** `super-collect` → **Closed (`30 / 30` Active `src/modules/*.ts` & `146 / 146` M13 Target Merged; `main@55ca54ce`)**
**Base SHA:** `b0dc2d62f5ab31a66ce3794353759d3e15c5d206` (`main`) → **Closure SHA:** `55ca54ce28de2c998912e7973c7fc77fcee9022a` (`main` — **146 / 146** active backend strict erasable `.ts` modules, zero shims, unconditional CI `tsc --noEmit`)
**Scope:** Complete remaining-directory classification of all **213** non-`.ts` JS/MJS files across `src/modules/**` (`160`), `src/party/` (`18`), `src/migration/` (`22`), `src/ui/**` (`12` browser JS/MJS assets; `0` remaining server-side SSR `.js`), and `src/http/` (`1`). Completes the full repository-wide M13 `super-collect` map alongside `collect-2026-12-20-m13-ts.md` (`src/backup/`, `src/notifications/`, `src/provisioning/`, `src/auth/`) and `collect-2026-12-21-m13-db-workers.md` (`src/db/`, `src/rpc/`, root Workers). Zero runtime, test, config, dependency, lockfile, or D1 schema mutations.

---

## Executive Summary

| Directory | Remaining `.js` / `.mjs` | Active TS Candidates | Hold — Browser Assets | Hold — Frozen M02/M10 & Legacy Oracles | Notes |
|---|---:|---:|---:|---:|---|
| **`src/modules/**`** *(28 already `.ts`)* | **160** | **30** (`M13-MOD1`: 5 + `M13-MOD2`: 25) | **5** | **125** *(includes `auth/permission-policy.js`)* | 5 files copied verbatim for browser `<script type="module">` by `patch-m01-products-preview.mjs` + 1 Playwright-injected file (`m09-report-control-state.js`) |
| **`src/party/`** | **18** | **0** | **0** | **18** | 100% offline M02 / ADR-007 provenance & reconciliation contracts (`0` live Worker imports) |
| **`src/migration/`** | **22** | **0** | **0** | **22** | 100% offline M10 rehearsal, digest & restore-integrity gates (`0` live Worker imports) |
| **`src/ui/**`** *(3 SSR pages already `.ts`)* | **12** | **0** | **12** | **0** | All 12 JS/MJS files (`6` root + `6` `hisabiq/*.mjs`) are browser-delivered static assets; `0` server-side `.js` left |
| *Context: `src/http/`* | *1* | *0* | *0* | *1* | *`src/http/app.js` — frozen public preview Worker router (`src/index.js`, `m03-runtime-policy.test.mjs`)* |
| **Total Audited** | **213** | **30** | **17** | **166** | **Complete remaining `src/` inventory accounted (`5 + 25 + 5 + 125 + 18 + 22 + 12 + 1 = 213`)** |

---

## Verified Source Findings (`main@b0dc2d62`)

### M13-MOD-F01 (Critical Browser-Asset Trap): 5 `src/modules/*.js` files are copied verbatim to browser `<script type="module">` without transpilation
- **Source:** `scripts/patch-m01-products-preview.mjs` (`MODULES = ['m05-product-form-stock-preview.js', 'm05-product-unit-price-profile.js', 'm05-tile-stock-view.js', 'product-unit-conversions.js', 'tile-quantity-contract.js']`, copied directly via `copyFile` into `outputDir/m05-products/`).
- **Additional Playwright browser injection:** `qa/m09-report-control-browser.mjs` loads `src/modules/m09-report-control-state.js` via `readFile()` and injects it directly into Chromium via `page.addScriptTag()`.
- **Impact:** Converting any of these 5 files (especially `tile-quantity-contract.js`, which is also imported by `src/modules/m05-owner-tile-calculator.ts`) to `.ts` would serve raw TypeScript syntax to browser `<script type="module">` tags or break `patch-m01-products-preview.mjs` builds.
- **Resolution:** Keep all **5** browser-copied `src/modules/*.js` files and `m09-report-control-state.js` in permanent **HOLD**.

### M13-MOD-F02 (Info — Clean Wave `M13-MOD1`): 5 M03 Support & Cash-Session modules under `src/modules/` form a zero-lock migration batch
- **Source:** `src/modules/m03-local-support-read-grants.js` (`10.2 KB`), `src/modules/m03-local-support-shop-diagnostics.js` (`2.5 KB`), `src/modules/m03-local-support-http-contract.js` (`6.0 KB`), `src/modules/m03-support-write-authority.js` (`9.2 KB`), and `src/modules/m03-local-cash-session-lifecycle.js` (`11.0 KB`) — `38.9 KB` total.
- **Verification:** `0` `readFileSync` source checks, `0` browser-asset copies, `0` `.github/workflows/` `paths` locks, `0` frozen M02/M10 provenance overlaps. Only 1 `qa/` ESM import (`qa/m03-control-center-support-mode.spec.mjs` → `m03-local-support-read-grants.js`), plus pure ESM imports in `src/auth/m03-hosted-support.js`, `src/db/m03-support-product-create.js`, `src/m03-private-platform-auth-worker.js`, `tests/fixtures/m03-local-cash-session-worker.mjs`, and 7 integration specs.
- **Resolution:** Clean standalone wave **`M13-MOD1`** (best executed alongside or immediately after Tier 2 `src/auth/` waves `W10a`–`W10c`, since `m03-local-support-read-grants.js` and `m03-support-write-authority.js` import `platform-superadmin-session` / `browser-first-admin-setup` / `platform-shop-binding`).

### M13-MOD-F03 (Info — Active Wave `M13-MOD2`): 25 pure V2 Analytics/Daybook/Reports/Dashboard/Settings/POS projections directly back live typed routes & Owner DB
- **Source:** Directly imported by `src/modules/m09-owner-analytics-routes.ts` (`daybook-bootstrap-read.js`, `daybook-complete-snapshot.js`, `sales-report-read.js`, `purchase-report-read.js`, `stock-report-read.js`, `cash-bank-report-read.js`, `profit-report-read.js`, `balance-sheet-report-read.js`) and active V2 Owner DB modules (`m03-owner-analytics-snapshot.js` → `dashboard-contract.js`, `reports-bootstrap-read.js`; `m03-owner-settings.js` → `settings-invoice-bootstrap-read.js`, `settings-update-preflight.js`; `m03-owner-mvp-cash-sale.js` → `mvp-pos-v2-sale-intent.js`, `sales-management-list-read.js`), plus their transitive pure leaf modules (`report-date-range.js`, `dashboard-daily-activity.js`, `dashboard-due-stock.js`, and 8 `daybook-*.js` projectors).
- **Contract trap to update in-wave:** 19 of these 25 modules have 1-to-1 `readFileSync(new URL('../src/modules/<name>.js', import.meta.url), 'utf8')` purity-guard assertions in their own `tests/m09-*.test.mjs` unit tests (confirming no `fetch`/`prepare`/`batch`/`exec` calls). Each test's `readFileSync` path must be updated from `.js` to `.ts` in the same PR.
- **Resolution:** Split cleanly into two sub-waves: **`M13-MOD2a`** (`10` Daybook modules, `73.4 KB`) and **`M13-MOD2b`** (`8` Reports + `3` Dashboard + `4` Settings/POS modules = `15` modules, `88.7 KB`).

### M13-MOD-F04 (High — Hard HOLD Boundaries in `src/modules/`): 125 frozen GAS oracles, reviewed await-chain modules, RPC bridges & offline parity proofs
- **Byte-identical GAS oracle locks (`8` files, `readFileSync` diffs against `legacy/source/*.gs`):**
  - `sale-payments.js` (`tests/m06-sale-payments.test.mjs` asserts 269 lines byte-identical to `legacy/source/SalePayments.gs`)
  - `stock-fifo-planning.js` (`tests/m05-fifo-planning.test.mjs` extracts and compares functions against `StockLots.gs` & `Utils.gs`)
  - `pos-bundle-catalog.js` & `pos-bundle-demands.js` (`tests/m06-pos-bundle-bootstrap.test.mjs` & `tests/m06-pos-bundle-profit.test.mjs` compare AST slices byte-for-byte against `Bundles.gs`)
  - `source-date-only.js`, `source-time-only.js`, `source-nav-visibility.js`, `source-id-counter-floor.js`
- **Reviewed await-chain, RPC bridge & legacy auth locks (`9` files):**
  - `source-app-shell-reader.js` & `product-master-options.js` — hardcoded keys in `scripts/audit-m03-reviewed-await-chains.mjs`; `source-app-shell-reader.js` is also imported by `13` `qa/*.spec.mjs` browser specs, `src/rpc/handler.js`, and `tests/m03-source-app-shell-reader.test.mjs` (`readFileSync`)
  - `m03-m04-master-authorized-create.js`, `m03-product-master-atomic-create.js`, `m04-authorized-app-shell-reader.js`, `m04-authorized-product-master-create.js`, `m04-authorized-reports-bootstrap.js`, `m04-login-shell-reader.js` — frozen internal M03/M04 RPC bridge targets
  - `src/modules/auth/permission-policy.js` — imported by legacy `src/auth/d1-role-directory.js`
- **Offline parity / lineage / synthetic proof modules (`108` files):** Isolated M05–M09 read-only parity proofs and synthetic preflights never imported by live production Workers (`m03-owner-redemption-worker.js` / `m03-owner-multi-shop-worker.js` / `m03-platform-control-center-worker.js`), most paired with `readFileSync('../src/modules/<name>.js')` self-audits.
- **Resolution:** Keep all **125** files in **HOLD** (zero production runtime payoff relative to oracle/audit churn).

### M13-MOD-F05 (High — 100% Frozen HOLD on `src/party/`, `src/migration/`, `src/ui/`, and `src/http/`):
- **`src/party/` (`18` files, `111.5 KB`):** Zero live Worker imports; `.github/workflows/foundation-checks.yml` inline-imports `./src/party/legacy-contracts.js`; `scripts/dry-run-party.mjs` and `scripts/check-m02-offline.mjs` import `party-import-plan.js` and `legacy-contracts.js`; all 18 files are frozen offline M02 / ADR-007 provenance validators.
- **`src/migration/` (`22` files, `134.8 KB`):** Zero live Worker imports; 3 offline CLI tools (`scripts/m10-gross-party-check.mjs`, `scripts/m10-import-replay-check.mjs`, `scripts/m10-evidence-packet-check.mjs`) and M10 rehearsal/digest tests only.
- **`src/ui/` (`12` JS/MJS files, `394.6 KB`):** Zero remaining server-side SSR `.js` files (all 3 SSR page renderers migrated in `M13-W9`). All 12 remaining `.js`/`.mjs` files are browser-delivered assets inlined or copied verbatim by `scripts/build-frontend.mjs`, `scripts/build-owner-frontend.mjs`, `scripts/build-staging-google-ui.mjs`, `scripts/patch-m01-*.mjs`, and `scripts/patch-owner-hisabiq-*.mjs`.
- **`src/http/app.js` (`1` file, `0.9 KB`):** Imported by frozen `src/index.js` and `readFileSync`-checked by `tests/m03-runtime-policy.test.mjs`.

---

## 1. Active Migration Waves Under `src/modules/` (`30` Files)

### 1.1 Wave `M13-MOD1` — M03 Cloud Support & Cash-Session Lifecycle (`5` Files, `38.9 KB`)

| # | Module (`src/modules/`) | Size | Callers | `readFileSync` / Workflow Locks |
|---:|---|---:|---|---|
| 1 | `m03-local-support-read-grants.js` | `10.2 KB` | `src/auth/m03-hosted-support.js`, `m03-local-support-shop-diagnostics.js`, `m03-local-support-http-contract.js`, `qa/m03-control-center-support-mode.spec.mjs`, `5` integration specs | `0` |
| 2 | `m03-local-support-shop-diagnostics.js` | `2.5 KB` | `src/auth/m03-hosted-support.js`, `m03-local-support-http-contract.js`, `1` integration spec | `0` |
| 3 | `m03-local-support-http-contract.js` | `6.0 KB` | `src/m03-private-platform-auth-worker.js`, `1` integration spec | `0` |
| 4 | `m03-support-write-authority.js` | `9.2 KB` | `src/db/m03-support-product-create.js`, `2` integration specs | `0` |
| 5 | `m03-local-cash-session-lifecycle.js` | `11.0 KB` | `tests/fixtures/m03-local-cash-session-worker.mjs`, `1` integration spec | `0` |

### 1.2 Wave `M13-MOD2a` — Active Daybook Projections (`10` Files, `73.4 KB`)

| # | Module (`src/modules/`) | Size | Direct Caller(s) | `readFileSync` Test Lock to Update |
|---:|---|---:|---|---|
| 1 | `daybook-bootstrap-read.js` | `2.3 KB` | `m09-owner-analytics-routes.ts` | `tests/m09-daybook-bootstrap.test.mjs` |
| 2 | `daybook-complete-snapshot.js` | `7.0 KB` | `m09-owner-analytics-routes.ts` | `tests/m09-daybook-complete-snapshot.test.mjs` |
| 3 | `daybook-sales-purchases.js` | `8.4 KB` | `daybook-complete-snapshot.js` | `tests/m09-daybook-sales-purchases.test.mjs` |
| 4 | `daybook-returns.js` | `8.8 KB` | `daybook-complete-snapshot.js` | `tests/m09-daybook-returns.test.mjs` |
| 5 | `daybook-party-settlements.js` | `9.7 KB` | `daybook-complete-snapshot.js` | `tests/m09-daybook-party-settlements.test.mjs` |
| 6 | `daybook-expense-finance.js` | `9.8 KB` | `daybook-complete-snapshot.js` | `tests/m09-daybook-expense-finance.test.mjs` |
| 7 | `daybook-bank-dedup.js` | `7.9 KB` | `daybook-complete-snapshot.js` | `tests/m09-daybook-bank-dedup.test.mjs` |
| 8 | `daybook-transfers-stock.js` | `7.4 KB` | `daybook-complete-snapshot.js` | `tests/m09-daybook-transfers-stock.test.mjs` |
| 9 | `daybook-running-cash.js` | `6.5 KB` | `daybook-complete-snapshot.js` | `tests/m09-daybook-running-cash.test.mjs` |
| 10 | `daybook-window-totals.js` | `5.6 KB` | `daybook-complete-snapshot.js` | `tests/m09-daybook-window-totals.test.mjs` |

### 1.3 Wave `M13-MOD2b` — Active Reports, Dashboard, Settings & MVP POS Projections (`15` Files, `88.7 KB`)

| # | Module (`src/modules/`) | Size | Direct Caller(s) | `readFileSync` Test Lock to Update |
|---:|---|---:|---|---|
| 1 | `report-date-range.js` | `3.1 KB` | `5` report projectors (`sales`, `purchase`, `cash-bank`, `profit`, `balance-sheet`) | Verify locally on `BILL-PC` |
| 2 | `reports-bootstrap-read.js` | `2.6 KB` | `src/db/m03-owner-analytics-snapshot.js` | `tests/m09-reports-bootstrap-read.test.mjs` |
| 3 | `sales-report-read.js` | `7.8 KB` | `m09-owner-analytics-routes.ts` | `tests/m09-sales-report-read.test.mjs` |
| 4 | `purchase-report-read.js` | `7.0 KB` | `m09-owner-analytics-routes.ts` | `tests/m09-purchase-report-read.test.mjs` |
| 5 | `stock-report-read.js` | `5.2 KB` | `m09-owner-analytics-routes.ts` | `tests/m09-stock-report-read.test.mjs` |
| 6 | `cash-bank-report-read.js` | `7.3 KB` | `m09-owner-analytics-routes.ts` | `tests/m09-cash-bank-report-read.test.mjs` |
| 7 | `profit-report-read.js` | `13.1 KB` | `m09-owner-analytics-routes.ts` | `tests/m09-profit-report-read.test.mjs` |
| 8 | `balance-sheet-report-read.js` | `5.2 KB` | `m09-owner-analytics-routes.ts` | Verify locally on `BILL-PC` |
| 9 | `dashboard-contract.js` | `2.8 KB` | `src/db/m03-owner-analytics-snapshot.js` | `tests/m09-dashboard-contract.test.mjs` |
| 10 | `dashboard-daily-activity.js` | `4.9 KB` | `dashboard-contract.js` | `tests/m09-dashboard-daily-activity.test.mjs` |
| 11 | `dashboard-due-stock.js` | `2.7 KB` | `dashboard-contract.js` | `tests/m09-dashboard-due-stock.test.mjs` |
| 12 | `settings-invoice-bootstrap-read.js` | `4.4 KB` | `src/db/m03-owner-settings.js` | `tests/m09-settings-invoice-bootstrap-read.test.mjs` |
| 13 | `settings-update-preflight.js` | `5.1 KB` | `src/db/m03-owner-settings.js` | `tests/m09-settings-update-preflight.test.mjs` |
| 14 | `mvp-pos-v2-sale-intent.js` | `10.7 KB` | `src/db/m03-owner-mvp-cash-sale.js` | Verify locally on `BILL-PC` |
| 15 | `sales-management-list-read.js` | `8.6 KB` | `src/db/m03-owner-mvp-cash-sale.js` | Verify locally on `BILL-PC` |

---

## 2. HOLD — Browser-Delivered Assets (`17` Files Total)

### 2.1 `src/modules/` Browser-Copied Preview Modules (`5` Files — `scripts/patch-m01-products-preview.mjs`)
- `m05-product-form-stock-preview.js`, `m05-product-unit-price-profile.js`, `m05-tile-stock-view.js`, `product-unit-conversions.js`, `tile-quantity-contract.js`

### 2.2 `src/ui/` Static Browser JS/MJS Assets (`12` Files — `0` Server-Side `.js` Remaining)
- **Root `src/ui/` (`6`):** `hisabiq-pos.js`, `hisabiq-sales.js`, `hisabiq-shell.js`, `m01-products-preview-controller.mjs`, `m01-report-print-controller.js`, `staging-google-signin.js`
- **`src/ui/hisabiq/` (`6`):** `add-product-unit-editor.mjs`, `invoice-profile-bridge.mjs`, `party-workspace.mjs`, `pos-parity.mjs`, `product-table.mjs`, `settings-workspace.mjs`

---

## 3. HOLD — Frozen M02/M10 Provenance, Legacy Oracles & Offline Proofs (`166` Files Total)

### 3.1 `src/modules/**` Frozen Oracles, Await-Chain Locks, RPC Bridges & Offline Proofs (`125` Files)
- **Subdirectory `src/modules/auth/` (`1`):** `permission-policy.js`
- **Byte-Exact GAS Oracles & Source Utilities (`8`):** `sale-payments.js`, `stock-fifo-planning.js`, `pos-bundle-catalog.js`, `pos-bundle-demands.js`, `source-date-only.js`, `source-time-only.js`, `source-nav-visibility.js`, `source-id-counter-floor.js`
- **Reviewed Await-Chain & Frozen `src/rpc/*` Bridge Targets (`8`):** `source-app-shell-reader.js`, `product-master-options.js`, `m03-m04-master-authorized-create.js`, `m03-product-master-atomic-create.js`, `m04-authorized-app-shell-reader.js`, `m04-authorized-product-master-create.js`, `m04-authorized-reports-bootstrap.js`, `m04-login-shell-reader.js`
- **Offline Dashboard / Daybook / Report / Settings Parity & Playwright-Injected Proofs (`21`):** `dashboard-core-tiles-read.js`, `dashboard-daily-read.js`, `dashboard-finance-summary-read.js`, `dashboard-gross-dues-read.js`, `dashboard-low-stock-read.js`, `dashboard-today-sales-read.js`, `expense-payee-source-projection.js`, `m09-authorized-dashboard-currency-read.js`, `m09-authorized-daybook-bootstrap.js`, `m09-authorized-shell-settings-save.js`, `m09-dashboard-offline-row-parity.js`, `m09-dashboard-read-model-evidence.js`, `m09-daybook-source-readiness-d1.js`, `m09-daybook-source-schema-contract.js`, `m09-invoice-design-authorized-d1-read.js`, `m09-purchase-return-report-lineage-audit.js`, `m09-report-control-state.js` *(Playwright-injected)*, `m09-report-source-lineage-evidence.js`, `m09-reports-source-eligibility.js`, `m09-sales-return-report-lineage-audit.js`, `reports-bootstrap-d1-read.js`
- **Offline M05 Inventory / Purchase / Tile / Product Parity Proofs (`32`):** `m05-bundle-stock-availability.js`, `m05-fifo-eligibility-gate.js`, `m05-historical-unit-lot-handoff.js`, `m05-mixed-purchase-basket-preview.js`, `m05-multi-unit-purchase-inventory-edit-review.js`, `m05-multi-unit-purchase-payment.js`, `m05-multi-unit-purchase-preflight.js`, `m05-net-stock-fifo-preview.js`, `m05-oversold-exposure-audit.js`, `m05-oversold-settlement-plan.js`, `m05-product-bootstrap-valuation.js`, `m05-products-ui-metadata-read.js`, `m05-purchase-bootstrap-read.js`, `m05-purchase-history-list.js`, `m05-purchase-invoice-conservation.js`, `m05-purchase-lot-lineage.js`, `m05-purchase-lot-sell-price-provenance.js`, `m05-purchase-payment-preflight.js`, `m05-purchase-stock-movement-provenance.js`, `m05-purchase-unit-snapshot-conservation.js`, `m05-purchase-update-read.js`, `m05-source-lot-reconciliation.js`, `m05-tenant-fifo-provenance-audit.js`, `m05-tile-lot-revision-reconciliation.js`, `m05-tile-purchase-basket-preview.js`, `m05-tile-purchase-line-preview.js`, `product-master-create-preflight.js`, `product-master-status-workflow.js`, `purchase-correction-guards.js`, `purchase-detail-projection.js`, `purchase-preflight.js`, `purchase-return-lot-plan.js`
- **Offline M06 POS / Drafts / Sales Management Parity Proofs (`30`):** `legacy-sale-posting-hash.js`, `legacy-sale-update-payment-preview.js`, `m06-legacy-draft-loss-guard.js`, `m06-mixed-unit-pos-checkout-preview.js`, `m06-multi-tile-sale-checkout.js`, `m06-multi-unit-pos-line.js`, `m06-posv2-unified-cart-preview.js`, `m06-posv2-unified-checkout-audit.js`, `m06-sale-checkout-snapshot-audit.js`, `m06-tile-checkout-evidence-audit.js`, `m06-tile-sale-line-preview.js`, `pos-bootstrap-standard.js`, `pos-bootstrap-with-bundles.js`, `pos-profit-standard.js`, `pos-profit-with-bundles.js`, `reviewed-split-sale-update-intent.js`, `sale-draft-delete-plan.js`, `sale-draft-detail.js`, `sale-draft-list.js`, `sale-draft-payload.js`, `sale-draft-preview.js`, `sale-draft-update-plan.js`, `sale-invoice-read-model.js`, `sale-payment-correction-plan.js`, `sale-phone-history.js`, `sale-return-correction-evidence.js`, `sale-update-line-totals.js`, `sale-update-read-model.js`, `sales-management-detail-read.js`, `split-sale-update-preview.js`
- **Offline M07 Historical Return Lineage Proofs (`9`):** `m07-historical-batch-return.js`, `m07-historical-bundle-return.js`, `m07-historical-mixed-unit-full-return.js`, `m07-historical-partial-unit-return.js`, `m07-historical-purchase-batch-return.js`, `m07-historical-purchase-delete-lineage.js`, `m07-historical-purchase-mixed-unit-return.js`, `m07-purchase-return-correction-evidence.js`, `m07-settlement-reversal-plan.js`
- **Offline M08 Cash / Bank / Finance / Party Read Proofs (`16`):** `m08-bank-read-model.js`, `m08-cash-read-model.js`, `m08-cash-reconciliation-candidates.js`, `m08-cash-reconciliation-explanation.js`, `m08-cash-reconciliation-session-overview.js`, `m08-cash-session-all-movements.js`, `m08-closed-session-cash-recalculation.js`, `m08-exact-decimal-proposal.js`, `m08-finance-ledger-rows.js`, `m08-finance-person-balance-reconciliation.js`, `m08-finance-person-directory.js`, `m08-finance-role-balances.js`, `m08-legacy-cash-adjustment-retirement-preview.js`, `m08-money-text-boundary.js`, `m08-party-raw-ledger.js`, `m08-reconciliation-explanation-validation.js`

*(Exact sum check for `src/modules/**` HOLD: `1 + 8 + 8 + 21 + 32 + 30 + 9 + 16 = 125`.)*

### 3.2 `src/party/` Frozen M02 / ADR-007 Provenance Modules (`18` Files)
- `d1-identity-readback.js`, `d1-review-queue-summary.js`, `d1-reviewed-import-evidence.js`, `export-column-coverage.js`, `finance-export-coverage.js`, `gross-balance-preflight.js`, `gross-checkpoint-parity.js`, `gross-rehearsal-gate.js`, `import-evidence-gate.js`, `import-readback-reconciliation.js`, `import-snapshot-guard.js`, `import-validation-bundle.js`, `legacy-contracts.js` *(`.github/workflows/foundation-checks.yml` inline import)*, `m02-bank-master-source-balance.js`, `m02-clean-shop-supplier-identity.js`, `m02-historical-supplier-gross-ledger.js`, `m02-supplier-payment-return-backing.js`, `party-import-plan.js`

### 3.3 `src/migration/` Frozen M10 Rehearsal & Digest Gates (`22` Files)
- `m10-catalog-digest.js`, `m10-delete-log-digest.js`, `m10-evidence-packet.js`, `m10-gross-party-reconcile.js`, `m10-idless-logs.js`, `m10-import-replay-evidence.js`, `m10-invoice-edit-audit-digest.js`, `m10-local-d1-three-group-audit.js`, `m10-opening-balance-edit-digest.js`, `m10-operational-owner-sale-parity.js`, `m10-party-gross-local-d1-gate.js`, `m10-performance-budget-gate.js`, `m10-purchase-receipt-local-d1-audit.js`, `m10-rehearsal-gate.js`, `m10-rehearsal-restore-chain.js`, `m10-replay-packet-continuity.js`, `m10-restore-integrity.js`, `m10-reviewed-group-parity.js`, `m10-sales-draft-audit-digest.js`, `m10-source-freeze.js`, `m10-synthetic-link-restore.js`, `m10-synthetic-sqlite-recovery.js`

### 3.4 `src/http/` Frozen Public Preview Router (`1` File)
- `src/http/app.js`

---

## 4. Complete M13 Endgame Closure (`main@55ca54ce` — 146 / 146 Merged)

All **89** active backend modules audited across the three `super-collect` boards (`collect-2026-12-20-m13-ts.md`, `collect-2026-12-21-m13-db-workers.md`, and this board) have been migrated directly to strict erasable TypeScript with zero `.js` forwarding shims (`57` Waves 1–9 + `89` endgame waves = **`146 / 146` active backend `.ts` modules** on `main@55ca54ce`), while keeping all frozen M02/M10 legacy oracles, browser-delivered assets (`17`), `src/party/` (`18`), `src/migration/` (`22`), `src/rpc/` (`6`), `src/http/` (`1`), and root Wrangler Worker entrypoints (`10`) untouched:

1. **Tier 2 `src/auth/*` (`22 / 22` — Merged):** `M13-W10a` (`7`, PR #1160, `5885e161`) → `M13-W10b` (`7` + `PORT-00` P0, PR #1171, `24cc1588`) → `M13-W10c` (`8`, PR #1172, `28b42242`).
2. **Active `src/modules/` Support & Projections (`30 / 30` — Merged):** `M13-MOD1` (`5`, PR #1163, `17573045`) → `M13-MOD2a` (`10` Daybook, PR #1169, `ad9961a4`) → `M13-MOD2b` (`15` Reports/Dashboard/Settings/POS, PR #1170, `53acea31`).
3. **`M13-DB0` Prerequisite + Active `src/db/` (`37 / 37` — Merged):** `M13-DB0` (`PR #1161`, `a54cc25e`) → `M13-DB1`–`M13-DB5` (`25` Active V2 Owner DB, PRs #1162 & #1164–#1167) → `M13-DB6` (`7` MVP core DB, PR #1168, `81f365ea`) → `M13-DB1b` (`5` infra DB, PR #1173, `55ca54ce`).
