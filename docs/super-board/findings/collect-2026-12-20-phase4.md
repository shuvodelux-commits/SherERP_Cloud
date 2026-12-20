# Super-Board Collect Findings — M12 Phase 4 Rollout & M13 TypeScript Roadmap (2026-12-20)

**Lane:** `super-collect` → **Closed (`2026-12-20`)**
**Base SHA:** `1cd829432d70b366fa3c33f533b9638a797a792d` (`main`)
**Scope:** Production-safe rollout of M12 Phase 3 (`OWNER_DELTA_SYNC_ENABLED` deploy allowlisting, live offline write-path & reconnect sync wire-up, `m12_local_id_map` pruning + live POS Chromium E2E, and hosted smoke runbook) with **zero production D1 schema mutations**, plus backlog scoping for M13 incremental backend TypeScript migration.

---

## Verified Source Findings (`main@1cd82943`)

### Track A — M12 Phase 4: Safe `OWNER_DELTA_SYNC_ENABLED` Rollout & Live Offline Cutover

#### P4-F01 (High): `OWNER_DELTA_SYNC_ENABLED` is not allowlisted in Worker deploy generators
- **Source:** `scripts/build-shop-user-deploy.mjs` (`OWNER_MVP_FLAG_NAMES` ends at `'OWNER_R2_BACKUP_ENABLED'`) and `scripts/portable-account-config.mjs` (`validatePortableAccountConfig`, `buildPortableOwnerConfig`).
- **Impact:** Setting `OWNER_DELTA_SYNC_ENABLED=true` in Cloudflare Workers Builds or portable account manifests does not propagate into generated `wrangler.shop-user.jsonc`, keeping `POST /api/owner/sync/delta` unreachable (`404`) even after operator opt-in.
- **Resolution:** Allowlist optional `OWNER_DELTA_SYNC_ENABLED` (`'true' | 'false'`, default omitted / OFF) in `scripts/build-shop-user-deploy.mjs` and optional boolean `deltaSyncEnabled` (Owner Worker only, default omitted / OFF) in `scripts/portable-account-config.mjs` with fail-closed validation and contract tests (P4-T1).

#### P4-F02 (High): Opted-in Phase 3 write-path & delta sync are only triggered manually from `OfflinePage.tsx`
- **Source:** `frontend/hisabiq-ui/src/integration/local-sqlite-write-bridge.ts` (`tryEnqueueLocalSqliteOfflineWrite`, `pullLocalSqliteDeltaSync`), `frontend/hisabiq-ui/src/integration/shererp-offline-sync.ts` (`SherErpOfflineSyncEngine.enqueue`, the single choke point called by `shererp-live-store.ts` `persistSherErpPosSale` and `sendOwnerWrite`), and `frontend/hisabiq-ui/src/integration/SessionProvider.tsx` (`onOnline` calls only `syncEngine.setOnlineState(true)`).
- **Impact:** Even when a user opts into `hisabiq_local_sqlite_write_path_v1`, offline POS/party/expense mutations still enqueue exclusively in IndexedDB (`SherErpOfflineSyncEngine`), and reconnecting online does not automatically run `syncLocalSqliteWritePathNow({ pullDelta: true })`.
- **Resolution:** Wire dependency-inverted `sqliteEnqueue` delegation into `SherErpOfflineSyncEngine.enqueue()` (via `tryEnqueueLocalSqliteOfflineWrite` with automatic IndexedDB fallback when off/unavailable and zero circular imports), bind shop scope in `SessionProvider.tsx`, and trigger `syncLocalSqliteWritePathNow({ pullDelta: true })` automatically on reconnect when authenticated and opted in (P4-T2).

#### P4-F03 (Medium): `m12_local_id_map` lacks pruning and loads oldest 500 rows ascending
- **Source:** `frontend/hisabiq-ui/src/integration/local-sqlite-sync-coordinator.ts` (`loadIdMap()` calls `adapter.listLocalIdMappings({ limit: 500 })`, which orders `ASC`).
- **Impact:** On long-lived browser sessions with >500 offline-created records, older mappings fill the 500-row cap and newer temp-to-server ID mappings can be missed, causing false unresolved-reference conflicts.
- **Resolution:** Order recent mappings descending (`ORDER BY mapped_at_ms DESC`) for `loadIdMap()`, prune settled `m12_local_id_map` rows safely once `m12_outbox` is empty, and add a real live POS offline-write → reconnect-replay → delta-sync Chromium E2E test (P4-T3).

#### P4-F04 (Low): `hisabiq-react-ui-qa.yml` does not trigger on or run `tests/m12-phase3-*.test.mjs`
- **Source:** `.github/workflows/hisabiq-react-ui-qa.yml` (`paths:` and `node --test` command list only `tests/m12-phase2-*.test.mjs`).
- **Impact:** Edits scoped to `tests/m12-phase3-*.test.mjs` or `tests/m12-phase4-*.test.mjs` skip the fast HisabIQ React UI & Playwright workflow (still covered by `m03-d1-workerd.yml` via `npm test`).
- **Resolution:** Include `tests/m12-phase3-*.test.mjs` and `tests/m12-phase4-*.test.mjs` in `.github/workflows/hisabiq-react-ui-qa.yml` paths and unit test step (**deferred for local `workflow`-scoped push** because the GitHub MCP token lacks `workflow` scope).

---

### Track B — M13 Backlog: Incremental Backend TypeScript Migration (`src/`)

#### TS-F01 (Backlog): Backend `src/` contains 391 JS/MJS files and 0 `.ts` files with no root `tsconfig.json`
- **Source:** Root `package.json` (no root `typescript` / `typecheck:worker` script) and `src/` inventory (`modules/`: 147, `db/`: 95, `auth/`: 66, `migration/`: 22, `party/`: 18, `ui/`: 14, top-level Workers: 10, `provisioning/`: 7, `rpc/`: 6, `notifications/`: 3, `backup/`: 2, `http/`: 1).
- **Constraint:** Wrangler bundles `.ts` natively and Node 22 runs `.ts` natively via type stripping, while `frontend/hisabiq-ui/` is already strict TypeScript. A strangler rollout (root `tsconfig.json` + shared `Env`/`ShopScope` `.d.ts` → M12/Auth `.ts` → core V2 modules on touch) preserves frozen M02/M10 provenance modules and all 81+ Workerd CI gates without a risky rewrite.

---

## Zero-Production-D1-Mutation Guardrails

- **Zero Shop or Control D1 migrations:** All Phase 4 tickets reuse existing Shop D1 schemas and read-only `POST /api/owner/sync/delta`.
- **Default-OFF rollout preserved:** Both `OWNER_DELTA_SYNC_ENABLED` (Worker env) and `hisabiq_local_sqlite_write_path_v1` (browser opt-in) remain strictly OFF by default until explicitly enabled.
- **No preview/demo/legacy drift:** `wrangler.preview.jsonc`, `wrangler.demo.jsonc`, and frozen `legacy/source` remain untouched.

---

## Scoped Ticket Plan (Independently Mergeable PRs)

| Ticket | Scope | Target Branch / PR | Status |
|---|---|---|---|
| **P4-T1** | Allowlist optional `OWNER_DELTA_SYNC_ENABLED` (default-OFF) in `scripts/build-shop-user-deploy.mjs` & `scripts/portable-account-config.mjs` with contract tests (`hisabiq-react-ui-qa.yml` `P4-F04` update deferred for local `workflow`-scoped push) | PR #1138 (`a0a69e9d`) | **Merged** |
| **P4-T2** | Wire opted-in `tryEnqueueLocalSqliteOfflineWrite` (with automatic IndexedDB fallback & lazy shop binding) through `SherErpOfflineSyncEngine.enqueue()` and automatic reconnect `syncLocalSqliteWritePathNow({ pullDelta: true })` in `SessionProvider.tsx` | PR #1139 (`4945d46c`) | **Merged** |
| **P4-T3** | Add safe `m12_local_id_map` pruning + newest-first `loadIdMap()` and real live POS offline-write → reconnect-replay → delta-sync Chromium E2E in `qa/m12-opfs-sahpool-browser.spec.mjs` | PR #1140 (`7f6bde0f`) | **Merged** |
| **P4-T4** | Hosted rollout runbook & read-only Owner + restricted Staff RBAC verification checklist (`docs/runbooks/M12_DELTA_SYNC_ROLLOUT.md`) + Phase 4 board closure | `docs/m12-p4-t4-delta-sync-rollout-runbook` | **Closing PR (`super-qa`)** |
| **M13-W1** | *(Backlog — Wave 2)* Root `tsconfig.json` (`noEmit`, `@cloudflare/workers-types`), `npm run typecheck:worker`, shared `src/types/worker-env.d.ts`, and initial `.ts` migration of `src/backup/*` + `src/modules/m12-*` | `feat/m13-w1-backend-ts-foundation` | Backlog |

---

## Closure & Verification (`2026-12-20`)

- **Board Status:** **Closed** — all 4 M12 Phase 4 tickets (`P4-T1`–`P4-T4`) delivered via strict RED-then-GREEN TDD, verified through `super-qa`, `pr-security-review`, and `super-review`, with `P4-T1`–`P4-T3` merged cleanly into `main@7f6bde0f` and `P4-T4` delivering the hosted rollout runbook and board closure.
- **Verified `main` Delivery Stack:**
  - `a0a69e9d` (`PR #1138`, **83 / 83** CI checks passed) — `OWNER_DELTA_SYNC_ENABLED` deploy & portable allowlisting.
  - `4945d46c` (`PR #1139`, **83 / 83** CI checks passed) — live SQLite outbox delegation, `P4-T2-QA-01` single-OPFS-Worker boot-order fix (`ensureActiveClient`), and auto-reconnect delta sync.
  - `7f6bde0f` (`PR #1140`, **83 / 83** CI checks passed) — newest-first `loadIdMap()`, safe empty-outbox `pruneLocalIdMappings` RPC, and live POS offline-write → auto-reconnect replay Chromium E2E under production CSP.
  - `docs/runbooks/M12_DELTA_SYNC_ROLLOUT.md` (`P4-T4`) — hosted rollout guide, read-only Owner & restricted Staff RBAC verification checklist, and instant rollback procedure.
- **Zero Production D1 Mutations Verified:** Zero Shop or Control D1 migrations added across all Phase 4 PRs; `OWNER_DELTA_SYNC_ENABLED` and `hisabiq_local_sqlite_write_path_v1` remain strictly default-OFF; `wrangler.preview.jsonc`, `wrangler.demo.jsonc`, and frozen `legacy/source/` remain untouched.
- **Deferred / Next Wave:**
  - **`P4-F04` (Low, deferred):** Add `tests/m12-phase3-*.test.mjs` and `tests/m12-phase4-*.test.mjs` to `.github/workflows/hisabiq-react-ui-qa.yml` from a local `workflow`-scoped push (both suites already run on every PR via `npm test` in `m03-d1-workerd.yml`).
  - **`M13-W1` (Next Backlog Wave):** Root `tsconfig.json`, `npm run typecheck:worker`, shared `src/types/worker-env.d.ts`, and initial `.ts` migration of `src/backup/*` and `src/modules/m12-*`.
