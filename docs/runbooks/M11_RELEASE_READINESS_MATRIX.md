# M11 — Release-critical evidence and owner decision matrix

**Version:** Option B split decision update, 2026-12-08 (prior evidence update 2026-12-07; original baseline 2026-11-17). **Decision Split:**
- **Clean-Shop SaaS Production (`admin` v63 / `shererp` v231): GO** *(owner-selected Option B — clean-shop provisioning with zero legacy GAS ledger history; verified via `#690`, `#765`, `#572`, Ruleset `#27454206`, environment lockdown, 4/4 D1 backup/restore drill, and live p95/p99 latency baseline)*.
- **49-Group Legacy GAS History Import (`Mohim_ERP@29aa4a5c`): NO-GO (Deferred to Post-Launch Track)** *(original Google Sheets remain frozen/read-only; historical 49-group migration stays blocked until the 10 missing legacy tables, 20 legacy readback adapters, and private 49-group reconciliation are separately completed and authorized)*.

**Source-of-truth baseline at this review:** `shuvodelux-commits/SherERP_Cloud@db3bcdf6884ac55162b7d1b9121dacab49fe5e4d` (prior baseline `8076fb4196d5f4e1f0dcbee1d13337b42c84dbe2`); frozen original `shuvodelux-commits/Mohim_ERP@29aa4a5c7a7062a49e6bf4758beda3a8d62d9ff2`. On [M10 #312](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/312) and [M11 #306](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/306), clean-shop production gates are satisfied under Option B while 49-group legacy GAS import remains **NO-GO / Deferred**.

## Gate BP0 — Require actual GitHub main protection before release approval

**Observed 2026-11-17 at `main@7c81dca09f975fbda37586eb50c2763c7f8506df`: BLOCKED.** The read-only GitHub `GET /repos/shuvodelux-commits/SherERP_Cloud/branches/main` result reported:

```json
{
  "protected": false,
  "protection": {
    "enabled": false,
    "required_status_checks": {
      "enforcement_level": "off",
      "contexts": [],
      "checks": []
    }
  }
}
```

These are the relevant returned fields, not an independently signed configuration attestation. The repository-level rulesets API returned `[]`. The detailed `/branches/main/protection` endpoint returned `403 Resource not accessible by integration`, and this connector cannot inspect GitHub staging environment reviewer/branch restrictions. **Therefore the current PR review and full-CI-before-merge rules are not enforced by GitHub `main` branch protection.** Do not infer that staging environment protection is absent; that remains independently **UNVERIFIED**.

**Required owner/admin action:** In repository **Settings → Rules → Rulesets** (or **Settings → Branches**), establish and activate a branch rule that targets `main`. Require pull requests with reviewer approval, required stable status checks, resolved conversations, and a branch update policy consistent with the full exact-head CI gate. Disallow force pushes/deletion and unauthorized admin bypass; verify the chosen merge restrictions do not silently skip the mandatory existing Node, real Workerd/D1, source/accounting, security, UI/Playwright or preview-no-deploy checks. A passing static YAML check or voluntarily green PR is **not** an acceptable substitute. Repository settings require separate authorized administrator action; this documentation PR does not change them.

**Independent acceptance evidence:** From a privileged owner/admin session, record only non-sensitive proof that `main.protected === true`, required PR approval and status checks are **enforced**, and actual current required checks match reviewed Actions jobs; inspect the GitHub `cloudflare-staging-db` environment's required reviewers, allowed branches and secret permissions separately. Preserve evidence references and reviewer decision outside sensitive logs. Recheck after ruleset updates, and do not assume GitHub mergeability alone means the rule is working. Mark this gate clear only after independently verified, owner-reviewed settings enforcement; **M10 and the ten original M11 acceptance gates remain separate**.

### Gate BP0 Update — Verified 2026-12-07 (`main@8076fb41`, PARTIAL CLEAR — Full-CI Check Enforced)

**Evidence:** Admin `GET /repos/shuvodelux-commits/SherERP_Cloud/rulesets/27454206` (`updated_at: 2026-12-07T14:08:41.303+06:00`), PR [#1019](https://github.com/shuvodelux-commits/SherERP_Cloud/pull/1019) (`8076fb41`), and [issue #594 comment #7475844213](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/594#issuecomment-7475844213).

- **Active Ruleset:** `#27454206` (`SherERP Main Branch Protection`), `enforcement: "active"` on `~DEFAULT_BRANCH` (`main`), `deletion` and `non_fast_forward` enabled, `bypass_actors: []` (`current_user_can_bypass: "never"`).
- **Required Status Checks (`integration_id: 15368` — GitHub Actions):**
  1. `m00-audit`
  2. `Fast PR confidence`
  3. `Verify source, Worker and safe preview configuration`
  4. **`Full SherERP Acceptance Gate`** *(added 2026-12-07 via `scripts/m11-full-ci-gate.mjs` and `.github/workflows/m11-full-ci-acceptance-gate.yml` — fails closed unless 100% of expected and triggered GitHub Actions checks pass on the exact PR `head_sha`)*
- **PR Review Controls:** `dismiss_stale_reviews_on_push: true`, `required_review_thread_resolution: true`, `require_extra_approval_for_unattributed_changes: true`.
- **First live merge cycle verified (`2026-12-07`):** PR [#1020](https://github.com/shuvodelux-commits/SherERP_Cloud/pull/1020) (`db3bcdf6`) passed **82/82 GitHub Actions checks**—including **`Full SherERP Acceptance Gate`**—and merged cleanly under Ruleset `#27454206` ([issue #594 comment #7482506909](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/594#issuecomment-7482506909)).
- **GitHub Environments Verified & Locked Down (`2026-12-07`, [issue #306 comments #7482631231](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/306#issuecomment-7482631231) & [#7482695950](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/306#issuecomment-7482695950)):**
  - `cloudflare-staging-db` (`id: 27314409346`): `can_admins_bypass: false`, `main`-only custom branch policy (`67109698`), required reviewer `shuvodelux-commits`, and exact `2` allowed secrets (`CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_D1_STAGING_TOKEN`).
  - `production` (`id: 27994774988`, updated `2026-12-07T12:54:36Z`): `can_admins_bypass: false`, `main`-only custom branch policy (`69878793`), required reviewer `shuvodelux-commits`, and `1` secret (`CLOUDFLARE_ACCOUNT_ID`, no deploy token).
- **Remaining BP0 item (tracked in `#594`):**
  - `required_approving_review_count` is intentionally held at `0` while `shuvodelux-commits` is the sole repository collaborator (with `bypass_actors: []`, raising it to `1` before adding a second write-level collaborator would block all PR merges).

## M10 Backup & Local Restore Rehearsal Evidence (2026-12-07, Non-Destructive)

**Evidence:** [issue #312 comment #7476172489](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/312#issuecomment-7476172489), [issue #306 comment #7476175505](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/306#issuecomment-7476175505), and [board #456 comment #7476235212](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/456#issuecomment-7476235212). Executed `2026-12-07T08:19:51Z`–`08:21:45Z` at `main@8076fb41` with **0 remote writes** and **0 PII/secrets stored in GitHub** (private local workspace cleaned up after verification):

| Database | Role | Time Travel Bookmark | Export SHA-256 | Size (bytes) | SQLite Integrity & FK | Table & Row Parity | Control Binding Parity |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `shererp-admin-control-v2` | `control` | `000000d1-00000000-0000513a-f690e6c5c45ca18084d35a12365cbb36` | `60f845dc4928a00a0ebaa885e55a6696ceebab65306d316409e1de4023425427` | `65,764` | `ok`, `0` violations | `39/39` tables, `96/96` rows (`0` mismatches) | Control DB (`bb15250a...`) |
| `shererp-shop-001` | `shop` | `0000009a-00000000-0000513a-76e829807ee9cd3321a96c3c3435b475` | `ea64cb92dc885e8ed0f30f28e836b42b2b66cf28946f8e27d589de6ee960bca1` | `426,856` | `ok`, `0` violations | `71/71` tables, `55/55` rows (`0` mismatches) | `matchedControlBinding=true` (`443d0853...`) |
| `hisabiq-shop-pool-01` | `shop` | `0000002a-00000000-0000513a-2ee1e7794c1774a24c3ecf418cd0851d` | `a329cf523f5700282a5bcae7ab5b2d3d40944d2196243c31f92275fb0343a472` | `100,860` | `ok`, `0` violations | `74/74` tables, `14/14` rows (`0` mismatches) | `matchedControlBinding=true` (`ba02fd63...`) |
| `hisabiq-shop-pool-02` | `shop` | `0000000a-00000000-0000513a-8229b5fcfab3f11e73d9d26c9d90ea42` | `c9c33240cbafd6944f37110e882cc85c6d40fbdcce0f248307af457e33c465fd` | `590,897` | `ok`, `0` violations | `89/89` tables, `963/963` rows (`0` mismatches) | `matchedControlBinding=true` (`14b0d3af...`) |

**Scope note:** This drill verifies remote D1 exportability, Time Travel bookmark capture, SHA-256 provenance, clean SQLite restore, `PRAGMA integrity_check=ok`, `PRAGMA foreign_key_check=0`, exact table/row parity, and `shop_identity` cross-database binding parity across **4/4** live databases.

## Option B — Clean-Shop Production Verification & Live Latency Baseline (2026-12-08)

**Owner decision (`2026-12-08`, `main@db3bcdf6`):** Split the release gate into **Clean-Shop SaaS Production: GO** (`admin` v63 `d5d58561` & `shererp` v231 `5b4f4e6f`, 100% live) and **49-Group Legacy GAS History Import: NO-GO (Deferred to Post-Launch Track)**.

### 1. Live Operational, Support & Security Sign-Offs Closed (`main@db3bcdf6`)

| Track | Issue | Status | Verified Evidence |
| --- | --- | --- | --- |
| **Read-Only Support Mode (`admin` v63)** | [#765](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/765) | **Closed (`completed`)** | Comment [`#7482779900`](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/765#issuecomment-7482779900) — Super Admin Google+TOTP login, pooled shop **Open ERP (Read-Only)**, audited 5-minute read-only isolation, **End Support Visit** revocation, and Support Audit trail. |
| **Clean-Shop Lifecycle (`shererp` v231)** | [#690](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/690) | **Closed (`completed`)** | Comment [`#7482780274`](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/690#issuecomment-7482780274) — Owner login, Products persistence, Supplier + Purchase FIFO stock/payable, Cash Session + POS sale + Invoice Studio print/preview, Sale Return reversals, Cash/Party books, and Reports + two-shop isolation (PR `#1014`). |
| **M04 Security Audit Hardening** | [#572](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/572) | **Closed (`completed`)** | Comment [`#7511971819`](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/572#issuecomment-7511971819) — **379/379** M04 security tests passed, `auditLegacyStaffImport` `10,001`-row over-cap & revoked `Proxy.revocable` fail-closed guards (PR `#1017`), and live fail-closed HTTP probes on `admin` v63 & `shererp` v231 (`Cache-Control: no-store`, `HSTS: true`, `0` stack leaks). |
| **CI & Browser/Print Parity** | PR [#1020](https://github.com/shuvodelux-commits/SherERP_Cloud/pull/1020) | **82 / 82 Passed** | `Full SherERP Acceptance Gate`, `Chromium desktop, mobile and synthetic A4 print`, and all 6 Workerd/D1 shards green on `db3bcdf6`. |

### 2. Non-Destructive Live Latency Baseline (`2026-12-08T09:17:47Z`–`09:17:49Z`, `BILL-PC`)

Measured sequentially after 1 warmup request per endpoint against live **`admin` v63** and **`shererp` v231** (`57` samples total, `0` `5xx` or `429` responses, **0 database mutations**):

| Live Endpoint | Samples | Status | Min | p50 | p95 | p99 | Mean |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: |
| `admin` v63 `GET /control` (unauth redirect) | 12 | `12/12` `302` | `18.9 ms` | `20.9 ms` | `53.4 ms` | `53.4 ms` | `27.4 ms` |
| `shererp` v231 `GET /` (SPA shell) | 15 | `15/15` `200` | `19.3 ms` | `29.8 ms` | `56.1 ms` | `56.1 ms` | `29.5 ms` |
| `shererp` v231 `GET /api/owner/auth/capabilities` | 15 | `15/15` `200` | `13.8 ms` | `16.3 ms` | `26.8 ms` | `26.8 ms` | `18.4 ms` |
| `shererp` v231 `GET /api/owner/dashboard` (auth gate) | 15 | `15/15` `401` | `13.1 ms` | `20.3 ms` | `55.1 ms` | `55.1 ms` | `24.2 ms` |

### 3. Split Release Decision Register

| Scope | Decision | Boundary & Conditions |
| --- | --- | --- |
| **Clean-Shop SaaS Production (`admin` v63 / `shererp` v231; updated `admin` v145 / `shererp` v326)** | **GO** | Authorized for clean-shop provisioning (`#690`), catalog-only onboarding, and live operations under Ruleset `#27454206`, locked `cloudflare-staging-db` & `production` environments, and verified 5/5 D1 Time Travel backup/restore (updated 2026-12-18). |
| **49-Group Legacy GAS History Import (`Mohim_ERP@29aa4a5c`)** | **NO-GO (Deferred)** | Existing Google Sheets remain frozen/read-only archive. Blocked until the 10 missing legacy tables (`BUNDLE_COMPONENTS`, `SALE_BUNDLE_COMPONENTS`, `SALE_PAYMENTS`, `SALE_POSTING_JOURNAL`, `SALES_RETURN_ITEMS`, `PURCHASE_RETURN_ITEMS`, `VENDOR_SOURCING`, `VENDOR_RETURNS`, `VENDOR_ISSUES`, `VENDOR_RETURNS_RECEIVED`), 20 legacy readback adapters, and private 49-group reconciliation are separately completed and signed off. |

## Post-PR #1097/#1098 M10 Backup/Restore & Additive Schema Sync (2026-12-18, `main@75f03cd`)

**Evidence:** [issue #312 comment #7831966996](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/312#issuecomment-7831966996) and [issue #306 comment #7831967328](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/306#issuecomment-7831967328). Live deployment check confirmed `shererp` v326 (`095823d5`, `2026-12-18T04:18:35Z`) and `admin` v145 (`0c242bfb`, `2026-12-18T04:19:13Z`) active post-PR #1099, and `hisabiq` preview bound to `0` D1 databases.

- **Owner-authorized additive shop schema sync:** Closed V2 table drift on `shererp-shop-001` (`0013`, `0014`, `0030`–`0035`, `0038`) and `hisabiq-shop-pool-01` (`0031`–`0035`, `0038`), and applied `0038_owner_v2_stock_lots.sql` to `hisabiq-shop-pool-02` and `hisabiq-shop-pool-03` (`CREATE … IF NOT EXISTS` only; zero row changes or drops).
- **5/5 D1 backup & local SQLite restore verification (`0` PII/secrets retained):**
  - `shererp-admin-control-v2`: pre-change bookmark `00000145-00000000-00005145-494e2d255612a52737ae438c8309b031` (`integrity_check=ok`, `0` FK violations, `42` tables).
  - `shererp-shop-001`: pre-change `0000009f-00000000-00005145-fcfb9e90114d18858a0c27ad02e4082c` → post-change `000000a1-00000000-00005145-668f08b34fe60115d42d7ce9ca691194`, SHA-256 `c41289b2782cac5321b00760a06907b4fc9813336f1f8bcdc106120142aa77c0`, `453,138` bytes (`ok`, `0` FK, `94` tables, `64` rows).
  - `hisabiq-shop-pool-01`: pre-change `00000046-00000000-00005145-d5c99e3ace1ba2d8c6053e0b4e8366dc` → post-change `00000048-00000000-00005145-59e2a19b0e42bf0ec63498b11eaa4834`, SHA-256 `6b7316ddd39395ac7343543beff3e3f7f6b2250135f20bc7cfe4ceafb5d0f0fe`, `123,158` bytes (`ok`, `0` FK, `92` tables, `28` rows).
  - `hisabiq-shop-pool-02`: pre-change `0000005e-00000000-00005145-c373c599e68c1903786dea3824620260` → post-change `00000060-00000000-00005145-4cf83db0fe6ed59eb5ae3feaa41cf674`, SHA-256 `d261362058cd6a2b19136e033e04549372e54372ce482a4b0e660f01debafc03`, `627,837` bytes (`ok`, `0` FK, `92` tables, `1,074` rows).
  - `hisabiq-shop-pool-03`: pre-change `00000006-00000000-00005145-c0e375988ec98f545c2868725cbcd5b3` → post-change `00000008-00000000-00005145-24b203c2f389aa8d2035181d5623f1d9`, SHA-256 `b1017f2b0f2aa2b0e6e573e16867712aeddcfecccf46acc0fb9587d4492aeda9`, `110,796` bytes (`ok`, `0` FK, `92` tables, `2` rows).
- **Remaining owner-only follow-ups (still open on `#306`):**
  1. Hands-on 2-shop staging checks on `shererp` v326 (`Require Cash Session` ON/OFF, Sales/Purchase full-due return cautions + Purchase Return Delete, Staff `same`-day delete window `403 STAFF_DELETE_WINDOW_DENIED`).
  2. Redeploy `hisabiq-demo` from `main` via local `wrangler` (`npm run build:hisabiq-demo && npx wrangler deploy --config wrangler.demo.jsonc`; currently still on pre-#1098 build from `2026-12-17T16:41:32Z`).
  3. `/ui-refine-skill` gate remains **unverified** (unavailable in build environment).

## The critical path: what must actually happen next

**PARALLEL PREPARATION READY / SHARED TRANSACTION WRITES BLOCKED** remains authoritative in [M03 readiness](../M03_PARALLEL_READINESS.md), [parallel execution rules](../PARALLEL_EXECUTION.md) and [coordination #456](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/456). The M11 CI-preflight work [#465](https://github.com/shuvodelux-commits/SherERP_Cloud/pull/465), [#470](https://github.com/shuvodelux-commits/SherERP_Cloud/pull/470) and [#475](https://github.com/shuvodelux-commits/SherERP_Cloud/pull/475) is integrated on main. Those controls check source-only preview/CI safety and a reviewed staging workflow; they do not read the Cloudflare account configuration or prove an active financial ERP.

| Order | Workstream / decision owner | Required deliverable and independently verifiable evidence | Stop condition / what cannot be inferred |
| --- | --- | --- | --- |
| 1 | M02 / source and accounting reviewers; M03 schema integrator | Reviewed **all 49 original source groups**, exact original IDs or physical row positions for id-less LOGS, date/money text, soft-delete history; source-to-D1 mapping and separate customer/supplier advances, vendor AP and AR, owner equity, lender/borrower contracts; quarantined identity conflicts | No auto-merging by phone/name and no net Party balance standing in for gross accounts; source mapping drafts are not import parity |
| 2 | M03 shared integrator + M04 authority owner | A reviewed **versioned internal G1 writer contract** with SQL-level current session/role/actor checks and source identifiers/receipts in the **same** atomic mutation; tests with disabled/revoked user, stale authority, concurrent retries, wrong actor, failed SQL and zero-row CAS | [M03 G1 inventory](../M03_G1_INTEGRATION_HANDOFF.md) is marked review-only and synthetic local D1 tests do not establish a production writer or permission to expose public RPC |
| 3 | M05 → M06 → M07/M08 → M09, coordinated by M03 | Reviewed purchase/stock FIFO + Tiles Box/Pcs/Sqft, complete POS split payment and Cash Session, original-lot returns/reversals, role-separated cash/bank/loan accounts, reports and preserved invoice/print parity; realistic real local Workerd/D1 + browser evidence linked by **current reviewed interface version** | No partial posting, cash-session bypass, duplicate effects, stock drift, unauthorized write or duplicate correction engine; no downstream live writer until dependency contracts are frozen |
| 4 | M10 data custodian + owner | Explicit authorization for private source export, protected USERS/ROLES process, immutable source snapshot and SHA-256 provenance, restricted access/retention and two-read or supervised freeze semantics; no source data or secrets published to GitHub | [Protected export runbook](./M04_PROTECTED_STAFF_EXPORT_AND_CUTOVER.md) is draft; do not extract customer/staff data without separate authorization |
| 5 | M10 staging/recovery operator + independent accounting reviewer | **Approved private staging** full import, frozen 49-group source/D1 readbacks, original-ID/position links, gross accounts, FIFO lots and monetary precision; repeat import, idempotency, zero unexplained critical discrepancies; real restore and post-cutover write-replay rehearsal | Offline mock checkers, locally generated synthetic evidence and a green CI build never prove private staging reconciliation or recoverability |
| 6 | M10 security/performance owner + approvers | Actual source representative user flows, authentication/permissions security review, Workers CPU/D1 query usage, observed p95/p99 and printer/browser tests against separately **approved** budgets; signed independent accounting/security acceptance | The M10 offline performance manifest checker only interprets supplied samples; it does not collect or authenticate Cloudflare metrics |
| 7 | M11 release owner + legacy/Cloudflare operators | Written production GO **only after M10 signoff**, named change operators, scheduled window in Asia/Dhaka, source SHA + final snapshot hash, legacy write-freeze and one-authoritative-writer plan, recent D1 recovery bookmark and deployment/rollback control | No remote D1 import, production binding, traffic switch, GAS source freeze, public auth/RPC or two simultaneous writable ledgers before separately approved execution |
| 8 | M11 release/financial/operations reviewers | Real private deployment smoke of authenticated POS/purchases/returns/finance/reports/printing; monitor Worker/D1 errors, source writes, replay receipts, gross Party accounts and stock; verify traffic rollback **and disposition of every acknowledged post-cutover write** | Neither a successful health check nor a reverted DNS/route is proof that transactions can safely resume on the legacy GAS system |
| 9 | M11 owner / business operations | Signed inventory, finance, security, backup custody, on-call alerting, service handover and retention; links to immutable *private* evidence records, not customer rows or credentials | Until approval and recovery proofs are validated, retain NO-GO and keep the legacy source unchanged |

### The ten original M11 acceptance items — status and evidence required

All statuses below are **BLOCKED / NOT VERIFIED** at this reviewed SHA. This is an evidence register mapped to [issue #306](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/306); it does **not** change or tick those issue checkboxes.

| #306 item | Required independent evidence (private unless metadata-only) | Owner / prerequisite |
| --- | --- | --- |
| 1. M10 signed staging rehearsal | Signed M10 49-group, gross-account, stock/FIFO, auth/performance and discrepancy acceptance | M10 #312; M02–M09 integrated |
| 2. Private export and credentials | Scope, retention, encrypted custody, operator authorization and source/role provenance | Owner + M04 + M10 |
| 3. Staging recovery drill | Real backup/bookmark, restore readback, acknowledged-write replay and divergence reconciliation | M10 + independent reviewer |
| 4. Change window and operators | Exact maintenance time **Asia/Dhaka**, incident owner, freeze/recovery contacts, allowed downtime | Release owner |
| 5. Single-writer source freeze | Legacy writer authority fenced, independent double-read/hash, D1 pre-import point recorded | Legacy + M11 operators |
| 6. Final import/reconciliation | Real D1 row/ID/position counts, Party account gross balances, lots, receipts, zero unexplained drift | M02/M03 + M10 |
| 7. Separate production GO | Signed owner deployment decision, M04 live authority and public-preview isolation | Owner after M10 |
| 8. Private business smoke | Auth/RBAC, POS/split tender, purchase, returns, cash/bank, reports and original invoice/printing | M01, M04–M09 + M11 |
| 9. Rollback and new writes | Route rollback **plus** exactly-once disposition of all committed/acknowledged D1 operations; prove no split brain | M03/M07/M08 + M11 |
| 10. Final handover | Backup custodian, continuous alert ownership, incident contacts, accounting and owner acceptance | M11 + owner |

## Release decision procedure — fail closed

1. **Before a change window**, confirm all parents are merged into GitHub `main` (not just another feature branch). Record each accepted interface/version, its exact commit SHA, test runs, original source provenance, reviewer and remaining limitations. Do not fill missing fields with guessed values.
2. The release owner reviews [M03 G1 integration](../M03_G1_INTEGRATION_HANDOFF.md), [M03 readiness](../M03_PARALLEL_READINESS.md), [M10 #312](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/312), [M11 #306](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/306), and the full [M11 cutover runbook](./M11_PRODUCTION_CUTOVER.md). **If any one of the underlying source, accounting, auth, concurrency, data custody, real restore, performance or cutover-authority proofs is absent or disputed, remain NO-GO.**
3. Keep raw exports, staff evidence, secrets, operator contacts, financial rows and sensitive logs in a **privately access-controlled** evidence store; GitHub may contain only non-sensitive identifiers and links approved by the custodians. Distinct reviewers independently verify authenticity of evidence rather than accepting an attacker-created `status:verified` or synthetic manifest.
4. Only after explicitly separate owner permissions may operators propose the actual snapshot/freeze, remote staging/production D1 operations, Worker binding and traffic sequence. The approval must name the production target and **not** reclassify the public `shererp-cloud-preview` Worker or PR previews as production.
5. For rollback: fence D1 writes; reconcile committed and acknowledged D1 operation IDs, source ID/high-water marks, account-specific obligations, lots and refunds; review the replay plan and approve **one** resumed writer. A route switch without disposition of new D1 writes remains a held incident.
6. For activation: confirm no legacy commits after freeze, private smoke and monitoring under on-call supervision. On unexplained critical ledger/stock/identity drift, auth acceptance of an untrusted actor, loss of receipt provenance, or backup/restore uncertainty, **stop**, keep the writer boundary fenced and escalate to the named incident owner.

## Evidence index / responsibilities

- **Source schema, Party identity, original ledger basis:** [M02 #24](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/24), [ADR-007](../architecture/ADR-007-unified-party-relationships.md), [M10 #312](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/312).
- **Shared DB, source ID and atomic posting:** [M03 #22](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/22), [M03 G1 handoff](../M03_G1_INTEGRATION_HANDOFF.md); shared DB/schema/RPC changes remain solely M03-owned.
- **Staff authority inside SQL, session revoke and source credential cutover:** [M04 #23](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/23), [M04/M03 atomic authority #252](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/252).
- **Core behavior and reports:** [M05–M07 #314](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/314), [M08 #66](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/66), [M09 #431](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/431).
- **Data rehearsal, performance, restore:** [M10 #312](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/312).
- **Deployment/rollback/no-dual-writer:** [M11 #306](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/306); full [cutover/rollback runbook](./M11_PRODUCTION_CUTOVER.md); deployment audit `scripts/m11-ci-deployment-ownership.mjs`.
- **Parallel ownership and shared-file reservations:** [#456](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/456), [PARALLEL_EXECUTION](../PARALLEL_EXECUTION.md).

**Scope of this document:** One M11-owned offline runbook, zero new executable code, zero SQL/RPC/Worker/CI/config changes, zero source-copy transforms, and zero remote data access. Documentation-only tasks are exempt from artificial RED tests but not GitHub review and full PR CI. Revise this matrix only after the underlying links provide new evidence; never mark a live operational gate passed from code presence alone.
