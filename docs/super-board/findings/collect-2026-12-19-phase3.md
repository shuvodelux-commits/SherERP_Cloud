# Super-Board Collect Findings — M12 Phase 3 Offline Write-Path & Delta Sync (2026-12-19)

**Lane:** `super-collect` → **Closed (`2026-12-20`)**
**Base SHA:** `f5e2a0549a82b3aa0569934ad940eec5bb2a5226` (`main`)
**Scope:** Offline-first Local SQLite write-path, conflict-safe FIFO outbox, temp-ID remapping, and read-only delta sync for HisabIQ (`frontend/hisabiq-ui` + read-only Worker delta route), with **zero production D1 schema mutations**.

---

## Verified Source Findings

### P3-F01 (High): `generateOperationId()` emits non-UUID IDs that fail strict 36-char D1 receipt checks
- **Source:** `frontend/hisabiq-ui/src/integration/shererp-offline-sync.ts` (`generateOperationId`) vs `src/db/m03-owner-product-create.js`, `src/db/m03-owner-customer.js`, `src/db/m03-owner-supplier-create.js`, `staging-migrations/shop-owner-write/0026_owner_party_profiles.sql` (`CHECK(length(operation_id) = 36)` and RFC 4122 UUID-v4 regex).
- **Impact:** Offline-queued creates replayed on reconnect against strict 36-char receipt tables receive `400` rejections instead of idempotent commits. V2 tables (`0034`, `0035`, `0037`) accept `8..64` chars, so emitting strict lowercase RFC 4122 UUID-v4 satisfies every endpoint uniformly.
- **Resolution:** Upgrade `generateOperationId()` to emit strict RFC 4122 lowercase UUID-v4 using Web Crypto (`crypto.randomUUID` / `crypto.getRandomValues`), add `isStrictUuidV4()`, and retain backward-compatible validation for explicitly supplied test IDs.

### P3-F02 (Critical): Outbox records lack shop scoping, payload digest, dependency pointers, and crash-safe `'syncing'` recovery
- **Source:** `frontend/hisabiq-ui/src/integration/shererp-offline-db.ts` (`OutboxRecord`, `STORE_OUTBOX`), `frontend/hisabiq-ui/src/integration/shererp-offline-sync.ts` (`runSync`), `frontend/hisabiq-ui/src/integration/local-sqlite-protocol.ts` (`LOCAL_SQLITE_SCHEMA_VERSION = 1`).
- **Impact:**
  1. `OutboxRecord` carries no `shopId`, `payloadSha256`, or `dependsOnOperationId`; switching shops on a shared browser can expose or replay one shop's queued writes under another shop's session.
  2. `runSync()` only replays `status === 'queued' || status === 'failed'`; any write interrupted mid-POST in `'syncing'` (tab crash or reload) is permanently stranded.
  3. Local SQLite schema `v1` is read-only and cannot atomically persist an optimistic projection alongside its outbox record.
- **Resolution:** Add shop-scoped `listOutbox({ shopId })`, `payloadSha256` intent digest + duplicate-ID conflict guard, `dependsOnOperationId` ordering guard, and automatic `recoverInterruptedSyncingItems()` on `init()` and `runSync()` (P3-T1), followed by additive Local SQLite `v2` outbox/cursor/id-map tables (P3-T2).

### P3-F03 (High): `runSync()` discards authoritative server IDs on `200`/`201`, breaking chained offline writes
- **Source:** `frontend/hisabiq-ui/src/integration/shererp-offline-sync.ts` (`runSync` lines 242–245).
- **Impact:** Creating a Party or Product offline and immediately recording a POS Sale referencing that temporary local ID fails with `404`/`409` on reconnect because child payloads are never rewritten to server-assigned IDs (`partyId`, `productId`, `invoiceId`).
- **Resolution:** Capture authoritative server IDs from successful `200`/`201` replay responses into `m12_local_id_map`, rewrite dependent queued child payloads before dispatch, and pause/block dependent children when a parent enters `conflict` (P3-T3).

### P3-F04 (Medium): No delta/watermark sync endpoint exists; reconnects re-fetch all 15+ full endpoints
- **Source:** `frontend/hisabiq-ui/src/integration/shererp-live-store.ts` (`hydrateSherErpLiveStores`) and `src/modules/*`.
- **Impact:** Every reconnect or post-outbox sync downloads full shop datasets and rewrites all Local SQLite mirror tables, hurting latency and mobile data usage.
- **Resolution:** Add a flag-gated, read-only `POST /api/owner/sync/delta` endpoint (JSON body only, RBAC-enforced, zero D1 migrations) returning per-slice watermarks and changed rows since client cursors with automatic fallback to full hydration (P3-T4).

### P3-F05 (Medium): Conflict UI lacks structured conflict inspection and default-OFF Phase 3 controls
- **Source:** `frontend/hisabiq-ui/src/settings/magic/security/OfflinePage.tsx`.
- **Impact:** Users only see raw `Retry` / `Dismiss` buttons without clear bilingual conflict explanations, dependency status, or an opt-in Phase 3 write-path toggle.
- **Resolution:** Wire default-OFF Phase 3 write-path & delta sync behind `hisabiq_local_sqlite_write_path_v1`, add bilingual conflict details (zero developer jargon), and verify end-to-end in headless Chromium CI (P3-T5).

---

## Zero-Production-D1-Mutation Guardrails

- **Zero Shop or Control D1 migrations:** Reuse existing `sequence` / `updated_at_ms` / `created_at_ms` columns and existing `UNIQUE(operation_id)` constraints; delta sync is strictly read-only (`SELECT` only).
- **Accounting-critical endpoints stay online-only:** Preserve `isOfflineBlockedEndpoint()` (`delete-engine`, `edit-engine`, `cash-session/close`, `settings`, `roles`, `users`, `returns/delete`, `bank/ledger/reverse`).
- **Default-OFF rollout with automatic fallback:** Keep Phase 3 write-path and delta sync opt-in with automatic fallback to IndexedDB (`SherErpOfflineDb`) and full hydration.
- **Per-shop OPFS isolation & logout cleanup:** Keep `m12_outbox`, `m12_sync_cursors`, and `m12_local_id_map` inside `/hisabiq-shop-<shopId>.sqlite3`, physically unlinked and purged on confirmed logout.

---

## Scoped Ticket Plan (Independently Mergeable PRs)

| Ticket | Scope | Target Branch / PR | Status |
|---|---|---|---|
| **P3-T1** | Strict RFC 4122 UUID-v4 `operationId`, shop-scoped outbox (`shopId`, `payloadSha256`, `dependsOnOperationId`, duplicate-ID conflict guard), and crash-safe interrupted `'syncing'` recovery | PR #1132 (`b3f5b3f2`) | **Merged** |
| **P3-T2** | Additive Local SQLite schema `v2` (`m12_outbox`, `m12_sync_cursors`, `m12_local_id_map`), transactional optimistic writes, and allowlisted Worker RPCs | PR #1133 (`675eb053`) | **Merged** |
| **P3-T3** | Dependency-aware FIFO replay engine, authoritative server ID capture (`m12_local_id_map`), and child payload temp-ID remapping | PR #1134 (`e78c3a15`) | **Merged** |
| **P3-T4** | Flag-gated, read-only `POST /api/owner/sync/delta` Worker route with RBAC policy and fail-closed full-refresh fallback (zero D1 migrations) | PR #1135 (`0dd40b33`) | **Merged** |
| **P3-T5** | Opt-in Phase 3 write-path & delta sync bridge (`hisabiq_local_sqlite_write_path_v1`), bilingual conflict inspector in `Settings → Offline`, and headless Chromium offline-write → reconnect-replay E2E in CI | PR #1136 (`3b7456dd`) | **Merged** |

---

## Closure & Verification (`2026-12-20`)

- **Board Status:** **Closed** — all 5 tickets (`P3-T1` through `P3-T5`) implemented via strict RED-then-GREEN TDD, verified through `super-qa`, `pr-security-review`, and `super-review`, and squash-merged into `main`.
- **Final Phase 3 `main` SHA:** `3b7456dd` (`PR #1132`–`#1136`, all GitHub Actions CI gates 100% green including `Verify repository and test-only Worker isolation policy`, `HisabIQ React UI build, offline tests & Playwright 1440px/390px screenshots` with real Chromium OPFS-SAHPool + Conflict Inspector E2E, `Local Workerd/D1 exact coverage` shards 1–6, and `Full SherERP Acceptance Gate`).
- **Zero Production D1 Mutations Verified:** Zero Shop or Control D1 schema migrations added; `POST /api/owner/sync/delta` (`OWNER_DELTA_SYNC_ENABLED` + `OWNER_WRITE_GRANTS_ENABLED`) and Local SQLite write-path (`hisabiq_local_sqlite_write_path_v1`) remain strictly default-OFF; `wrangler.preview.jsonc`, `wrangler.demo.jsonc`, and frozen `legacy/source` untouched.
- **Security & QA Hardening Closed:** Same-millisecond topological outbox replay (`P3-QA-01`), strict server-computed `payloadSha256` & `idMappings` guards (`P3-SEC-01`, `P3-QA-02`), fail-closed empty `allowedSlices` Staff RBAC enforcement (`P3-T4-SEC-01`), and single shared OPFS-SAHPool Worker across shadow-read and write-path (`P3-T5-QA-01`).
