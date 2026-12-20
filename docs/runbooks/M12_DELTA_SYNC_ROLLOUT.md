# M12 Phase 4 Runbook: Hosted Rollout & Verification for `OWNER_DELTA_SYNC_ENABLED`

**Status:** Safe, default-OFF **rollout & read-only verification runbook** for activating `POST /api/owner/sync/delta` on `shererp` (`https://shererp.hisab.workers.dev`).
**Zero production D1 mutations:** `POST /api/owner/sync/delta` executes strictly read-only `SELECT` queries reusing existing Shop D1 tables and columns (`updated_at_ms`, `sequence`, `owner_delete_log`). No Shop or Control D1 migration is required.
**Scope boundary:** Does not modify `admin` (`admin.hisab.workers.dev`), `wrangler.preview.jsonc`, `wrangler.demo.jsonc`, or frozen `legacy/source/`.

---

## 1. Prerequisites (`main@7f6bde0f`+)

Before enabling `OWNER_DELTA_SYNC_ENABLED=true`, verify:

1. **M12 Phase 3 & Phase 4 commits are live on `main`:**
   - Phase 3 (`PR #1132`–`#1137`, `main@1cd82943`): strict UUID-v4 `operationId`, Local SQLite `v2` outbox/cursors/id-map, FIFO replay + temp-ID remapping, flag-gated `POST /api/owner/sync/delta` (`src/modules/m12-owner-delta-sync-routes.js`), and bilingual Conflict Inspector.
   - `P4-T1` (`PR #1138`, `a0a69e9d`): optional `OWNER_DELTA_SYNC_ENABLED` allowlisted in `scripts/build-shop-user-deploy.mjs` and `scripts/portable-account-config.mjs`.
   - `P4-T2` (`PR #1139`, `4945d46c`): live offline write delegation (`SherErpOfflineSyncEngine.enqueue`), single boot-order-safe OPFS-SAHPool Worker (`ensureActiveClient`), and guarded auto-reconnect `syncLocalSqliteWritePathNow({ pullDelta: true })` in `SessionProvider.tsx`.
   - `P4-T3` (`PR #1140`, `7f6bde0f`): newest-first `loadIdMap()`, safe empty-outbox `pruneLocalIdMappings`, and real live POS offline-write → reconnect-replay Chromium E2E.
2. **Existing Owner write-grant gate is active:** `POST /api/owner/sync/delta` requires **both** `OWNER_DELTA_SYNC_ENABLED === 'true'` **and** `OWNER_WRITE_GRANTS_ENABLED === 'true'`. If either flag is absent or `'false'`, the endpoint stays `404` and `/api/owner/auth/session` omits `deltaSyncEnabled`.
3. **Zero remote D1 migrations:** Do not run `wrangler d1 migrations apply --remote` for this rollout. If any Shop D1 lacks a V2 table (`owner_v2_sales`, `owner_v2_purchases`, `owner_expenses`), the route fails closed per-slice with `fullRefreshRequired: true` (`reason: "table-unavailable"`) and clients fall back seamlessly to standard hydration.

---

## 2. Enabling `OWNER_DELTA_SYNC_ENABLED=true` on `shererp`

Use whichever deployment mode manages your `shererp` Worker (do **not** add this variable to `admin`):

### Option A — Cloudflare Workers Builds Variables (`scripts/build-shop-user-deploy.mjs`)

1. Open **Cloudflare Dashboard → Workers & Pages → `shererp` → Settings → Builds → Build variables**.
2. Add or update:
   - **Name:** `OWNER_DELTA_SYNC_ENABLED`
   - **Value:** `true` *(exact lowercase string; any value other than `'true'` or `'false'` fails closed at build time with `RELEASE_OWNER_MVP_FLAGS_INVALID`, values withheld).*
3. Trigger a production build on branch **`main`** (never from a non-`main` preview branch).
4. Confirm the build succeeds and `wrangler deployments list --name shererp` shows the new Version ID serving `100%` traffic.

### Option B — Portable Account Manifest (`HISABIQ_DEPLOY_CONFIG_JSON` / `scripts/portable-account-config.mjs`)

1. In your secret-free portable account config JSON (never commit account IDs or secrets to git), add top-level boolean:
   ```json
   "deltaSyncEnabled": true
   ```
   *(Must be a strict JSON boolean; non-booleans fail closed with `PORTABLE_CONFIG_DELTA_SYNC_INVALID`.)*
2. `buildPortableOwnerConfig()` emits `"OWNER_DELTA_SYNC_ENABLED": "true"` exclusively on the Owner Worker (`shererp`), while `buildPortableAdminConfig()` omits it on `admin`.
3. Update `HISABIQ_DEPLOY_CONFIG_JSON` in Cloudflare Workers Builds and trigger a production deploy on **`main`**.

---

## 3. Read-Only Hosted Verification Checklist (Zero D1 Writes)

Run every check below against `https://shererp.hisab.workers.dev` **without creating, editing, or deleting any production D1 records**.

### A. Fail-Closed Boundary Probes (Unauthenticated / Malformed)

| # | Check | Request | Expected Result |
|---|---|---|---|
| **A1** | Unauthenticated POST blocked | `POST /api/owner/sync/delta` (no session cookie, `{}`) | `401` (`Owner session required.`) |
| **A2** | Non-POST method blocked | `GET /api/owner/sync/delta` | `404` / `405` (non-POST fails closed to `ownerOnly: true` in `src/auth/m04-staff-rbac-policy.js`) |
| **A3** | Query string rejected | `POST /api/owner/sync/delta?shopId=test` | `400` (`Query parameters are unsupported.`) |
| **A4** | Unknown JSON field rejected | Authenticated `POST /api/owner/sync/delta` with `{"shopId":"spoof"}` | `400` (`Unsupported delta sync field: shopId`) |

### B. Authenticated Shop Owner Read-Only Checks

Using an authenticated **Shop Owner** browser session on `https://shererp.hisab.workers.dev/hisabiq` (same-origin HttpOnly cookie, zero query strings):

- [ ] **B1 — Session capability flag:** `GET /api/owner/auth/session` returns `"deltaSyncEnabled": true`.
- [ ] **B2 — Initial full-slice delta read:** `POST /api/owner/sync/delta` with `{}` (`Content-Type: application/json`) returns `200`:
  - `success === true`
  - `data.format === "hisabiq-delta-sync-v1"`
  - `data.shopId` matches the signed-in Owner's verified shop UUID
  - `data.deniedSlices` is `[]`
  - All 7 slices are present in `data.slices`:
    - Incremental (`v1:<updatedAtMs>:<sequence>` cursors): `sales`, `purchases`, `expenses`
    - Hash-deduplicated (`hash:<16-hex>` cursors): `products`, `parties`, `bankAccounts`, `settings`
- [ ] **B3 — Secret & logo stripping verified:** Inspect `data.slices.settings.upserts` and confirm:
  - `Invoice Logo Data URI` is **absent**.
  - Zero keys matching sensitive patterns (`password`, `pin`, `otp`, `jwt`, `token`, `secret`, `apiKey`, `totp`, `cookie`, `credential`) appear anywhere in the response.
- [ ] **B4 — Cursor reuse (`unchanged`) verified:** Immediately re-send `POST /api/owner/sync/delta` with `{"cursors": { "<slice>": "<cursor from B2>", ... }}`:
  - Returns `200` with `data.fullRefreshRequired === false`.
  - Unchanged slices report `mode: "unchanged"` with empty `upserts` (`[]` or `{}`) and `deletes: []`.
- [ ] **B5 — Corrupt cursor fail-closed fallback:** Send `POST /api/owner/sync/delta` with `{"slices":["sales"],"cursors":{"sales":"corrupt-cursor"}}`:
  - Returns `200` with `data.fullRefreshRequired === true`, `data.slices.sales.mode === "full-refresh"`, and `data.slices.sales.reason === "invalid-cursor"`.

### C. Restricted Staff RBAC Verification (`m04-staff-rbac-policy.js` + Per-Slice Enforcement)

Using an authenticated **restricted Staff** session (for example, a Cashier/Sales role with `dashboard:view`, `sales:view`, and `products:view`, **without** `bank:view`, `expenses:view`, `purchases:view`, or `settings:view`):

- [ ] **C1 — Partial slice filtering:** `POST /api/owner/sync/delta` with `{}` returns `200`:
  - `data.slices` contains **only** the Staff role's permitted slices (e.g., `products`, `sales`).
  - `data.deniedSlices` lists all unpermitted slices (e.g., `["purchases", "bankAccounts", "expenses", "settings"]`).
  - `data.cursors` contains entries **only** for permitted slices (zero leaked rows, counts, or hashes for denied slices).
- [ ] **C2 — All-denied request fails closed (`P3-T4-SEC-01`):** `POST /api/owner/sync/delta` requesting only unpermitted slices (e.g., `{"slices":["settings","bankAccounts"]}`) returns `200` with:
  - `data.slices` strictly `{}` (never expands to all 7 slices)
  - `data.cursors` strictly `[]`
  - `data.deniedSlices` containing `["settings", "bankAccounts"]`
- [ ] **C3 — Staff without `dashboard:view` blocked:** A Staff session lacking `dashboard:view` receives `403` from the Staff RBAC middleware before entering the delta handler.

### D. Browser Default-OFF & Opt-In Verification (`/hisabiq` → `Settings → Offline`)

- [ ] **D1 — Default-OFF zero overhead:** In a fresh incognito window signed into `/hisabiq`:
  - `localStorage.getItem('hisabiq_local_sqlite_shadow_v1')` is `null`.
  - `localStorage.getItem('hisabiq_local_sqlite_write_path_v1')` is `null`.
  - DevTools Network tab shows **zero** `.wasm` downloads and **zero** `POST /api/owner/sync/delta` calls.
- [ ] **D2 — Opt-in single-Worker & manual sync:** Enable **Fast local offline mirror** and **Local offline write-path** in `Settings → Offline`, reload once, and verify:
  - Mirror card shows **Verified / Matched** with zero console or page errors (single OPFS-SAHPool Worker, `window.crossOriginIsolated === false` preserving Google Sign-In popups).
  - Clicking **Sync now** issues `POST /api/owner/sync/delta` (`200`) and updates cursors cleanly.
- [ ] **D3 — Confirmed logout wipe:** Click **Sign out**, confirm redirect to `/`, and verify Local SQLite OPFS storage is wiped and `POST /api/owner/sync/delta` returns `401` after sign-out.

---

## 4. Instant Rollback Procedure (< 2 Minutes, Zero D1 Impact)

If any unexpected issue appears after activation:

1. **Disable the Worker flag:**
   - **Option A:** Change `OWNER_DELTA_SYNC_ENABLED` to `false` (or delete the build variable) in **Cloudflare Dashboard → Workers & Pages → `shererp` → Settings → Builds → Build variables**.
   - **Option B:** Set `"deltaSyncEnabled": false` (or omit the key) in `HISABIQ_DEPLOY_CONFIG_JSON`.
2. **Redeploy `shererp` from `main`** (or roll back to the previous Worker Version ID in Cloudflare Dashboard → **Deployments**).
3. **Verify rollback:**
   - `POST /api/owner/sync/delta` immediately returns `404`.
   - `GET /api/owner/auth/session` omits `deltaSyncEnabled`.
   - Any browser that opted into `hisabiq_local_sqlite_write_path_v1` automatically records `lastDeltaMode: 'full-refresh-fallback'` and continues operating via standard hydration and IndexedDB/SQLite replay with zero data loss.
