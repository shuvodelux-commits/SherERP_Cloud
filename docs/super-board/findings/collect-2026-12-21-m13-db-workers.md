# Super-Board Collect Findings — M13 `src/db/` (99 Modules) & Root `src/*.js` Worker Entrypoints (10 Modules) (2026-12-21)

**Lane:** `super-collect` → **Closed (`37 / 37` Active `src/db/*.ts` Modules Merged; `main@55ca54ce`)**
**Base SHA:** `539e6f64dfe7f1ba6bff287ef61321d43c7700a6` (`main`) → **Closure SHA:** `55ca54ce28de2c998912e7973c7fc77fcee9022a` (`main` — **146 / 146** active backend strict erasable `.ts` modules, zero shims, unconditional CI `tsc --noEmit`)
**Scope:** Complete boundary, static-lock, AST-auditor, Wrangler `main`, and workflow-path classification of all **99 `src/db/*.js`** modules and all **10 root `src/*.js`** Worker entrypoints (with `src/rpc/`'s 6 files recorded as boundary context). Zero runtime, test, config, dependency, lockfile, or D1 schema mutations.

---

## Executive Summary

| Surface | Total Files | Clean / Gated TS Candidates | Hold / Frozen Boundary | Primary Blocker / Prerequisite |
|---|---:|---:|---:|---|
| **Root `src/*.js` Worker Entrypoints** | **10** | **0** *(deferred to late-stage Wrangler wave)* | **10** | Hardcoded `.js` `main` paths across **12** `wrangler*.jsonc` profiles, **11** deploy/contract scripts, **4** `.github/workflows/*.yml` triggers, and `PORT-00` P0 required coverage (`src/index.js`, `src/demo-preview-worker.js`, `src/m03-access-platform-auth-worker.js` are frozen boundaries) |
| **`src/db/*.js` — Active V2 Owner ERP DB** | **32** | **32** *(after `M13-DB0`)* | **0** *(3 have workflow `paths` locks; 6 have `readFileSync` test locks)* | **Prerequisite `M13-DB0`:** extend `scripts/audit-m03-run2-acceptance.mjs` (or add a Node 22 `stripTypeScriptTypes` bridge) so migrated `src/db/*.ts` files never drop out of D1 unawaited-Promise terminal auditing |
| **`src/db/*.js` — Platform / Support Infra** | **5** | **5** *(after `M13-DB0`)* | **0** | Pure ESM imports across `scripts/`, `src/auth/`, `src/provisioning/` (`m03-owner-ready-shop-migrations.js`, `m03-approved-supplier-overlay.js`, `port-p2-shop-schema.js`, `m03-support-product-create.js`, `d1-binding.js`) |
| **`src/db/*.js` — Frozen M02/M10 & Synthetic Proofs** | **62** | **0** | **62** | Frozen M02/M10 provenance/archive contracts, `.github/workflows/foundation-checks.yml` inline `.js` import, `scripts/audit-m03-reviewed-await-chains.mjs`, and `readFileSync` source checks |
| *Context: `src/rpc/*.js`* | *6* | *0* | *6* | *Frozen public/internal RPC fail-closed boundary (`awaited-response-boundary.js`, `handler.js`, `internal-daybook-bootstrap.js`, `internal-m04-shell-bridge.js`, `m03-private-product-master-bridge.js`, `registry.js`)* |

---

## Verified Source Findings (`main@539e6f64`)

### M13-DB-F01 (Critical Prerequisite): `scripts/audit-m03-run2-acceptance.mjs` AST-audits ONLY `src/(?:db|rpc)/...\.js$` via `acorn`
- **Source:** `scripts/audit-m03-run2-acceptance.mjs` (`PRIVATE_PATH = /^src\/(?:db|rpc)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.js$/`, `item.name.endsWith('.js')`, `acorn.parse`), `tests/m03-run2-full-private-async-acceptance.test.mjs`, and `docs/M03_RUN2_ACCEPTANCE.md`.
- **Impact:** Migrating any `src/db/*.js` file directly to `.ts` (zero shims) without first adding Node 22 `stripTypeScriptTypes(..., { mode: 'strip' })` support to `scripts/audit-m03-run2-acceptance.mjs` (or enforcing `auditM03PrivateD1Terminals` on stripped `src/db/**/*.ts` in CI) would silently exclude that module's D1 `.all()`/`.first()`/`.run()`/`.batch()`/`.exec()` calls from unawaited-Promise verification.
- **Resolution (`M13-DB0`):** Shipped in **`PR #1161` (`a54cc25e` — Merged)** enabling Node 22 `stripTypeScriptTypes(..., { mode: 'strip' })` strip-and-audit coverage for `src/db/**/*.ts` (and `src/rpc/**/*.ts`, excluding `.d.ts`) under `auditM03PrivateD1Terminals` and `readM03PrivateRuntimeSources`, unblocking `M13-DB1` (`feat/m13-db1-owner-db-leaves-ts`).

### M13-DB-F02 (High — Already Covered by M13 Suites): `scripts/audit-m03-forbidden-gas-runtime.mjs` scans ONLY `src/**/*.js`
- **Source:** `scripts/audit-m03-forbidden-gas-runtime.mjs` (`item.isFile() && item.name.endsWith('.js')`).
- **Impact:** Every migrated `src/**/*.ts` module is already audited through `stripTypeScriptTypes(..., { mode: 'strip' })` + `auditMigratedM03GasRuntime()` in `tests/m13-w1-*` through `tests/m13-w9-*`. Any future `src/db/*.ts` wave automatically inherits this check.

### M13-DB-F03 (High — Hard Boundary): All 10 root `src/*.js` Worker entrypoints are locked by Wrangler `main` paths, deploy scripts, contract checks, and workflow triggers
- **Source:** 12 root `wrangler*.jsonc` configs, 11 `scripts/*.mjs` builders/validators, and 4 `.github/workflows/*.yml` trigger lists (detailed in Section 1 below).
- **Impact:** Renaming any root `src/*.js` Worker entrypoint breaks `wrangler*.jsonc` `main`, deploy parity validators (`build-hisabiq-demo.mjs`, `m11-owner-core-refresh-parity.mjs`, `m03-first-shop-core-activation.mjs`, `port-p5-shop-user-login.mjs`, `port-p0-inventory.mjs`), or Cloudflare Workers Builds path triggers.
- **Resolution:** Keep **all 10** root `src/*.js` Worker entrypoints in **HOLD**. `src/index.js` (`wrangler.preview.jsonc`), `src/demo-preview-worker.js` (`wrangler.demo.jsonc`), and `src/m03-access-platform-auth-worker.js` (`PORT-00` P0 hotspot) remain permanent frozen-boundary holds.

### M13-DB-F04 (Medium): Hardcoded `readFileSync` test locks on 6 active V2 Owner DB modules
- **Source:**
  1. `tests/m09-owner-analytics-dhaka-dates.test.mjs` — `readFileSync('../src/db/m03-owner-analytics-snapshot.js')` (T17 UTC date guard)
  2. `tests/m03-hisabiq-react-live-store.test.mjs` — `readFileSync('../src/db/m03-owner-analytics-snapshot.js')` (`owner_v2_purchases`/`owner_v2_sales` check)
  3. `tests/m03-owner-dhaka-date-defaults.test.mjs` — `readFileSync(file)` loop over `src/db/m03-owner-bank-cash.js`, `src/db/m03-owner-returns-edits.js`, and `src/db/m03-owner-pos-drafts.js` (plus other array entries to inspect locally on `BILL-PC`)
  4. `tests/m01-wave11b-products-filter-sort.test.mjs` — `readRepo('src/db/m03-owner-catalog-read.js')` (`LEFT JOIN owner_product_create_receipts` check)
- **Resolution:** Update these exact `readFileSync` paths to `.ts` in the same PR that migrates each corresponding DB module (identical to the Wave 1b/Wave 5 pattern).

### M13-DB-F05 (Medium): GitHub Actions workflow `paths` and inline-script locks on 4 `src/db/*.js` modules
- **Source:**
  - `.github/workflows/foundation-checks.yml` — inline `node --input-type=module -e` imports `./src/db/catalog-mapping.js` (**Frozen M02 Hold**)
  - `.github/workflows/m03-first-shop-http-lifecycle.yml` — `paths` lists `src/db/m03-owner-pilot-ledger-read.js`
  - `.github/workflows/m03-owner-supplier-cash-bridge.yml` — `paths` lists `src/db/m03-owner-pilot-ledger-read.js`
  - `.github/workflows/m08-supplier-cash-payment-workerd.yml` — `paths` lists `src/db/m08-owner-supplier-cash-pay.js`
  - `.github/workflows/m08-supplier-pay-cash-session-reconciliation.yml` — `paths` lists `src/db/m03-owner-mvp-purchase.js` and `src/db/m03-owner-pilot-ledger-read.js`
- **Resolution:** Defer `m03-owner-pilot-ledger-read.js`, `m08-owner-supplier-cash-pay.js`, and `m03-owner-mvp-purchase.js` to the final Owner DB wave (requiring a `workflow`-scoped local `BILL-PC` push if `.github/workflows/*.yml` `paths` filters are updated alongside them). Keep `catalog-mapping.js` permanently in Frozen Hold.

### M13-DB-F06 (Info): High type-safety payoff — 18 already-migrated `src/modules/*.ts` route installers import active `src/db/*.js` modules
- **Source:** `m03-owner-parties-routes.ts`, `m04-owner-staff-vendors-routes.ts`, `m05-owner-import-drafts-routes.ts`, `m05-owner-products-master-routes.ts`, `m05-owner-warranty-routes.ts`, `m06-owner-full-transactions-v2-routes.ts`, `m06-owner-pos-drafts-routes.ts`, `m06-owner-quotations-cheques-routes.ts`, `m07-owner-returns-edits-routes.ts`, `m08-owner-bank-cash-routes.ts`, `m08-owner-delete-engine-routes.ts`, `m08-owner-expense-finance-routes.ts`, `m08-owner-party-counter-routes.ts`, `m09-owner-analytics-routes.ts`, `m09-owner-audit-recycle-alerts-routes.ts`, `m09-owner-settings-routes.ts`, `m09-owner-sms-routes.ts`, and `m12-owner-delta-sync-routes.ts`.
- **Impact:** Migrating the active V2 Owner DB modules removes the last untyped JS boundary directly behind every typed HisabIQ V2 HTTP route handler.

---

## 1. Root `src/*.js` Worker Entrypoints Matrix (10 Files — All HOLD)

| # | Worker Entrypoint | Size | `wrangler*.jsonc` `main` | `scripts/` & `tests/` / Workflow Locks | Disposition |
|---:|---|---:|---|---|---|
| 1 | `src/index.js` | `0.2 KB` | `wrangler.jsonc`, `wrangler.staging.jsonc`, `wrangler.preview.jsonc` | Frozen DB-free preview boundary; `port-p0-inventory.test.mjs`; dozens of `readFileSync` isolation checks | **HOLD (Frozen)** |
| 2 | `src/demo-preview-worker.js` | `13.9 KB` | `wrangler.demo.jsonc` | Frozen demo boundary; `scripts/build-hisabiq-demo.mjs` (`config.main !== 'src/demo-preview-worker.js'`) | **HOLD (Frozen)** |
| 3 | `src/m03-access-platform-auth-worker.js` | `2.1 KB` | `wrangler.m03-platform-auth-access-staging.jsonc` | `scripts/port-p0-inventory.mjs` (`required[]` + `origin_config` finding), `scripts/port-p1-instance.mjs` | **HOLD (Frozen P0)** |
| 4 | `src/m03-auth-staging-worker.js` | `2.4 KB` | `wrangler.m03-auth-staging.jsonc`, `wrangler.m03-auth-staging-local-test.jsonc`, `wrangler.m03-auth-staging-browser-test.jsonc` | 3 Wrangler configs | **HOLD** |
| 5 | `src/m03-google-auth-staging-worker.js` | `1.4 KB` | `wrangler.m03-google-auth-staging.jsonc` | 1 Wrangler config | **HOLD** |
| 6 | `src/m03-owner-multi-shop-worker.js` | `31.9 KB` | *(generated dynamically)* | `scripts/build-shop-user-deploy.mjs`, `scripts/portable-account-config.mjs` | **HOLD (Deploy Contract)** |
| 7 | `src/m03-owner-redemption-worker.js` | `58.0 KB` | `wrangler.m03-owner-auth-staging.jsonc` | `port-p0-inventory.mjs`, `port-p5-shop-user-login.mjs`, `portable-account-config.mjs`, `m11-owner-core-refresh-parity.mjs`, `m03-first-shop-core-activation.mjs`; **4** `.github/workflows/*.yml` `paths`; `readFileSync` in `m03-owner-invoice-route-wiring.test.mjs`, `m03-owner-parties-route.test.mjs`, `m08-owner-delete-engine-routes.test.mjs` | **HOLD (Deploy Contract)** |
| 8 | `src/m03-platform-control-center-worker.js` | `4.5 KB` | `wrangler.admin-control-mvp.jsonc` | `scripts/build-admin-control-deploy.mjs`, `scripts/setup-cloudflare-account.mjs` | **HOLD (Deploy Contract)** |
| 9 | `src/m03-private-platform-auth-worker.js` | `28.3 KB` | `wrangler.m03-platform-auth-local-test.jsonc` | 1 Wrangler config | **HOLD** |
| 10 | `src/m03-private-shop-provisioner-worker.js` | `4.9 KB` | *(generated dynamically)* | `scripts/m03-private-provisioner-deploy.mjs` (`main: '../src/m03-private-shop-provisioner-worker.js'`) | **HOLD (Deploy Contract)** |

*(Note: 2 additional `wrangler*.jsonc` files point into `src/auth/` — `wrangler.m04-private-operator-test.jsonc` → `src/auth/m04-private-import-operator.js` and `wrangler.m04-private-auth-smoke-test.jsonc` → `src/auth/m04-private-auth-smoke-worker.js` — already logged under `M13-F15` in `collect-2026-12-20-m13-ts.md`. All remaining 75 `wrangler.*.jsonc` configs point to `tests/fixtures/*.mjs`.)*

---

## 2. Active V2 Owner ERP DB Modules (`32` Files — Proposed Waves After `M13-DB0`)

All 32 modules below are active HisabIQ Cloud Owner ERP database modules (`~826 KB` combined). None have frozen M02/M10 legacy-oracle provenance locks.

| Wave | Module (`src/db/`) | Size | Typed `.ts` Callers | `qa/` / `readFileSync` / Workflow Notes |
|---|---|---:|---|---|
| **DB1** | `m03-owner-dhaka-date.js` | `0.7 KB` | `m06-owner-full-transactions-v2-routes.ts`, `m07-owner-returns-edits-routes.ts` | Clean leaf (`0` `qa/`, `0` `readFileSync`, `0` workflows) |
| **DB1** | `m03-owner-record-id.js` | `0.9 KB` | `m04-owner-staff-browser-auth.ts` | Clean leaf |
| **DB1** | `m03-owner-sql-auth.js` | `2.1 KB` | *(shared by V2 Owner DB writers)* | Clean leaf |
| **DB1** | `shop-owner-write-grant.js` | `2.8 KB` | `platform-owner-recovery.ts` | Clean (`0` `qa/`, `0` `readFileSync`, `0` workflows) |
| **DB1** | `m03-owner-settings.js` | `11.2 KB` | `m09-owner-settings-routes.ts` | Clean (`0` `qa/`, `0` `readFileSync`, `0` workflows) |
| **DB1** | `m03-owner-customer.js` | `5.8 KB` | *(called by Owner worker)* | Clean |
| **DB2** | `m03-owner-pos-drafts.js` | `16.5 KB` | `m06-owner-pos-drafts-routes.ts` | `readFileSync` in `tests/m03-owner-dhaka-date-defaults.test.mjs` |
| **DB2** | `m03-owner-import-purchase-drafts.js` | `17.4 KB` | `m05-owner-import-drafts-routes.ts` | Clean |
| **DB2** | `m03-owner-warranty-serials.js` | `17.6 KB` | `m05-owner-warranty-routes.ts` | Clean |
| **DB2** | `m03-owner-audit-recycle-alerts.js` | `20.0 KB` | `m09-owner-audit-recycle-alerts-routes.ts` | Clean |
| **DB2** | `m08-owner-cheques.js` | `24.1 KB` | `m06-owner-quotations-cheques-routes.ts` | Clean |
| **DB2** | `m09-owner-sms.js` | `25.4 KB` | `m09-owner-sms-routes.ts` | Clean |
| **DB2** | `m06-owner-quotations.js` | `28.8 KB` | `m06-owner-quotations-cheques-routes.ts` | Clean |
| **DB3** | `m03-owner-catalog-read.js` | `9.5 KB` | `m12-owner-delta-sync-routes.ts` | `readFileSync` in `m01-wave11b-products-filter-sort.test.mjs`; `qa/m01-products-full-bilingual-e2e.spec.mjs` |
| **DB3** | `m03-owner-parties-read.js` | `32.2 KB` | `m03-owner-parties-routes.ts`, `m12-owner-delta-sync-routes.ts` | `qa/m01-parties-unified-full-browser.spec.mjs` |
| **DB3** | `m03-owner-parties-write.js` | `49.7 KB` | `m03-owner-parties-routes.ts` | `qa/m01-parties-unified-full-browser.spec.mjs` |
| **DB3** | `m03-owner-party-counter.js` | `37.0 KB` | `m08-owner-party-counter-routes.ts` | Clean |
| **DB3** | `m03-owner-staff-vendors.js` | `40.1 KB` | `m04-owner-staff-vendors-routes.ts` | Clean |
| **DB4** | `m03-owner-bank-cash.js` | `35.9 KB` | `m08-owner-bank-cash-routes.ts` | `readFileSync` in `tests/m03-owner-dhaka-date-defaults.test.mjs` |
| **DB4** | `m03-owner-analytics-snapshot.js` | `47.2 KB` | `m09-owner-analytics-routes.ts` | `readFileSync` in `m09-owner-analytics-dhaka-dates.test.mjs` & `m03-hisabiq-react-live-store.test.mjs` |
| **DB4** | `m03-owner-expense-finance.js` | `57.2 KB` | `m08-owner-expense-finance-routes.ts` | Clean |
| **DB4** | `m03-owner-delete-engine.js` | `65.0 KB` | `m08-owner-delete-engine-routes.ts` | `qa/m01-products-full-bilingual-e2e.spec.mjs` |
| **DB5** | `m03-owner-products-master.js` | `68.1 KB` | `m05-owner-products-master-routes.ts` | Clean (large file — isolate in DB5) |
| **DB5** | `m03-owner-returns-edits.js` | `90.6 KB` | `m07-owner-returns-edits-routes.ts` | `readFileSync` in `tests/m03-owner-dhaka-date-defaults.test.mjs` |
| **DB5** | `m03-owner-full-transactions-v2.js` | `113.9 KB` | `m06-owner-full-transactions-v2-routes.ts` | Clean (largest DB file — isolate in DB5) |
| **DB6** | `m03-owner-product-create.js` | `4.4 KB` | *(MVP core)* | `qa/` (`3` browser specs) |
| **DB6** | `m03-owner-supplier-create.js` | `11.4 KB` | *(MVP core)* | `qa/` (`3` browser specs) |
| **DB6** | `m03-owner-mvp-cash-sale.js` | `20.6 KB` | *(MVP core)* | Clean |
| **DB6** | `m03-owner-mvp-cash-return.js` | `14.8 KB` | *(MVP core)* | Clean |
| **DB6** | `m03-owner-mvp-purchase.js` | `25.3 KB` | *(MVP core)* | **Workflow `paths`:** `m08-supplier-pay-cash-session-reconciliation.yml`; `qa/` (`3` browser specs) |
| **DB6** | `m03-owner-pilot-ledger-read.js` | `8.3 KB` | *(MVP core)* | **Workflow `paths`:** `m03-first-shop-http-lifecycle.yml`, `m03-owner-supplier-cash-bridge.yml`, `m08-supplier-pay-cash-session-reconciliation.yml` |
| **DB6** | `m08-owner-supplier-cash-pay.js` | `9.6 KB` | *(MVP core)* | **Workflow `paths`:** `m08-supplier-cash-payment-workerd.yml` |

---

## 3. Platform / Provisioning / Support Infra DB Modules (`5` Files — Optional `DB1b` / Support Wave)

| Module (`src/db/`) | Size | Callers | Notes |
|---|---:|---|---|
| `d1-binding.js` | `0.3 KB` | Internal D1 binding guard | Clean leaf |
| `port-p2-shop-schema.js` | `1.1 KB` | `src/provisioning/shop-schema-initializer.ts`, `src/auth/` (4), `tests/fixtures/port-p2-local-shop-migrations.mjs` | Direct `.ts` caller already exists |
| `m03-owner-ready-shop-migrations.js` | `2.4 KB` | `scripts/` (4: `m03-live-owner-readiness`, `m03-hosted-pilot-migrations`, `build-admin-control-deploy`, `port-p2-hosted-control-center-preflight`), `src/auth/` (3) | Pure ESM imports |
| `m03-support-product-create.js` | `8.5 KB` | `tests/integration/m03-support-product-write-workerd.spec.mjs` | Pairs with `src/modules/m03-support-write-authority.js` |
| `m03-approved-supplier-overlay.js` | `9.5 KB` | `scripts/m03-live-owner-readiness.mjs`, `src/auth/` (2) | Pure ESM imports |

---

## 4. HOLD — Frozen M02/M10 Provenance, Legacy Archive Importers & Synthetic Proofs (`62` Files)

These **62** `src/db/*.js` modules implement frozen legacy GAS/M02/M10 archive mapping, schema/provenance verification, reviewed await-chain contracts, or isolated synthetic Workerd proofs. Keep **all 62** in **HOLD** (zero migration value relative to static-audit and provenance risk):

### 4.1 M02/M10 Legacy Schema Mappings, Importers & Archive Readers (`34` files)
- **Catalog / Products (`9`):** `canonical-product-source-read.js`, `catalog-import.js` (`scripts/dry-run-catalog.mjs`, `scripts/check-m02-offline.mjs`), `catalog-mapping.js` (inline `node -e` import in `.github/workflows/foundation-checks.yml`), `product-catalog-d1-read.js`, `product-category-source-import.js`, `product-d1-snapshot-import.js`, `product-source-contract.js`, `product-unit-source-import.js`, `read-only-catalog.js`
- **Legacy Catalog Adapters (`6`):** `legacy-catalog-activation.js`, `legacy-catalog-append.js`, `legacy-catalog-delete.js`, `legacy-catalog-read.js` (`tests/m03-reviewed-await-chains.test.mjs`), `legacy-catalog-tail-delete.js`, `legacy-catalog-update.js`
- **Expense Categories (`4`):** `expense-category-mapping.js`, `expense-category-source-import.js`, `expense-category-status-update.js`, `expense-category-text-update.js`
- **Delete Log (`3`):** `delete-log-audit-read.js`, `delete-log-import.js`, `delete-log-mapping.js`
- **Invoice Edit Audit (`3`):** `invoice-edit-audit-import.js`, `invoice-edit-audit-mapping.js`, `invoice-edit-audit-read.js`
- **Legacy Error Logs (`3`):** `legacy-error-log-import.js`, `legacy-error-log-mapping.js`, `legacy-error-log-read.js`
- **Opening Balance Edit Audit (`3`):** `opening-balance-edit-audit-import.js`, `opening-balance-edit-audit-mapping.js`, `opening-balance-edit-audit-read.js` (`readFileSync` in `tests/m03-historical-archive-await-audit.test.mjs`)
- **Sales Draft Audit (`3`):** `sales-draft-audit-import.js`, `sales-draft-audit-mapping.js`, `sales-draft-audit-read.js` (`readFileSync` in `tests/m03-historical-archive-await-audit.test.mjs`)

### 4.2 Stock Lot Cost Audit, Private History & Frozen Source Floor/Readback (`12` files)
- `stock-lot-cost-audit-import.js`, `stock-lot-cost-audit-mapping.js`, `stock-lot-cost-history-read.js` (`scripts/audit-m03-reviewed-await-chains.mjs` + `readFileSync` in `tests/m03-historical-archive-await-audit.test.mjs`)
- `private-history-archive-read.js`, `party-identity-read.js` (`scripts/audit-m03-reviewed-await-chains.mjs`)
- `m03-frozen-source-headers.js`, `m03-frozen-source-readback.js`, `m03-private-id-evidence-reconcile.js`, `m03-private-source-floor-audit.js`, `m03-private-source-floor-install.js`, `m03-sealed-source-lookup.js`, `m03-source-id-families.js`

### 4.3 Synthetic M03/M04 Proofs, Receipts, Settings & Tiles Read Candidates (`16` files)
- `atomic-source-id-issuer.js`, `atomic-source-id-posting-proof.js`, `authorized-operation-receipt.js`, `d1-schema-preflight.js`, `exactly-one-batch.js`
- `m03-authenticated-products-bootstrap.js` (`readFileSync` in `tests/m03-authenticated-products-bootstrap.test.mjs`)
- `m04-atomic-g1-sale-proof.js`, `m04-operation-receipt-read.js`, `m04-settings-update.js`, `m04-settings-view.js`
- `operation-intent-fingerprint.js` (`readFileSync` import assertion in `tests/m06-d1-sale-isolation.test.mjs`), `operation-receipt-reconcile.js`
- `settings-read.js` (`scripts/audit-m03-reviewed-await-chains.mjs` + `tests/m03-reviewed-await-chains.test.mjs`), `settings-update.js`
- `tile-measurement-d1-read.js`, `tile-quantity-d1-proposal.js`

---

## 5. Final Closure Status (`main@55ca54ce` — 37 / 37 Active `src/db/*.ts` Merged)

1. **Tier 2 `src/auth/*` (`22 / 22` modules — Merged):** `M13-W10a` (`PR #1160`, `5885e161`), `M13-W10b` (`PR #1171`, `24cc1588`), and `M13-W10c` (`PR #1172`, `28b42242`).
2. **`M13-DB0` Prerequisite (`PR #1161`, `a54cc25e` — Merged):** Extended `scripts/audit-m03-run2-acceptance.mjs` to strip and AST-audit `src/db/**/*.ts` and `src/rpc/**/*.ts` via Node 22 `stripTypeScriptTypes` (`105 modules, 593 awaited D1 calls`, `0` violations).
3. **Active V2 Owner DB (`25 / 25` modules — Merged):** `M13-DB1` (`PR #1162`, `c9bd6194`), `M13-DB2` (`PR #1164`, `bf1acd05`), `M13-DB3` (`PR #1165`, `eae061e9`), `M13-DB4` (`PR #1166`, `427733f7`), and `M13-DB5` (`PR #1167`, `a621eff2`) — all `readFileSync` test paths updated in-wave.
4. **MVP Core Owner DB (`7 / 7`) & Platform/Support Infra DB (`5 / 5`) — Merged:** `M13-DB6` (`PR #1168`, `81f365ea`) and `M13-DB1b` (`PR #1173`, `55ca54ce`) completed all **37 / 37** active `src/db/*.ts` modules with zero `.js` forwarding shims.
5. **Boundaries Preserved in HOLD:** All 62 Frozen M02/M10 DB modules, all 6 `src/rpc/*.js` modules, and all 10 root `src/*.js` Worker entrypoints remain untouched in HOLD.
