# M17 Implementation Plan — Custom/Editable Roles, Unified Demo/Trial/Paid Account Controls & POS-Style Admin Motion

> **Issues:** `#1210` (M17-W1 Backend + Migration `0023`), `#1211` (M17-W2 Admin UI + Motion + Playwright QA), `#1212` (M17-W3 Live Cloudflare Rollout)  
> **Base:** `shuvodelux-commits/SherERP_Cloud` `main@38cb4550`  
> **Non-Negotiable Invariants:** Strict erasable TypeScript (`.ts`) registered in root `tsconfig.json`, zero `.js` shims, zero SQL `DELETE` on `platform_roles`/`platform_staff*`/`saas_audit_log`, `SUPER_ADMIN` immutable & `LAST_SUPER_ADMIN_PROTECTED` triggers intact, zero URL query strings, strict CSP (`script-src 'self'; style-src 'self'`), zero changes to `legacy/source/` or `wrangler.preview.jsonc`.

---

## 1. Wave Breakdown

| Wave | Issue | Branch | Scope |
|---|---|---|---|
| **M17-W1** | `#1210` | `feat/m17-w1-roles-and-account-controls-backend` | Control D1 `0023` (`platform_roles` + `platform_staff_assignments` FK rebuild + `saas_shop_account_controls`), dynamic RBAC + `/api/platform/saas/roles/{list,create,update,archive}`, Trial/Paid `/api/platform/saas/shops/account-control` + `shererp` enforcement, Demo `/api/platform/saas/demo-accounts/{list,control,global-pause}` + `hisabiq-demo` `DEMO_DB` enforcement, Workerd D1 TDD tests |
| **M17-W2** | `#1211` | `feat/m17-w2-admin-roles-accounts-and-motion-ui` | Admin Control Center Custom/Editable Roles UI (`TeamRolesPage.tsx`), unified Demo/Trial/Paid/Blocked-Suspended tabs & controls (`ShopsPage.tsx`, `ShopDetailPage.tsx`, `CrmLeadsPage.tsx`), HisabIQ Owner POS `sababMotion` / `MotionTabList` / `buttonFeedback.css` animations across `admin-control/` (`<MotionConfig reducedMotion="user">`), before/after Playwright QA (`320–1440px`, Light+Dark, strict CSP) |
| **M17-W3** | `#1212` | Ops + `PROJECT.md` PR | Pre-`0023` Control D1 Time Travel bookmark + verified SQL export, remote `0023` apply (`PRAGMA defer_foreign_keys = ON`), post-deploy verification across `admin`, `shererp`, `hisabiq-demo`, isolation check on `hisabiq`, and `PROJECT.md` handoff |

---

## 2. M17-W1 Contracts & Acceptance Criteria

### 2.1 Control D1 Migration `0023_control_custom_roles_and_account_controls.sql`
Registered in `scripts/portable-account-config.mjs` (`CONTROL_D1_MIGRATIONS`) with sentinel table `saas_shop_account_controls`:
1. **`platform_roles` (`STRICT`):**
   - `role_code TEXT PRIMARY KEY` (`^[A-Z][A-Z0-9_]{2,39}$`), `label TEXT`, `description TEXT`, `is_system INTEGER CHECK(is_system IN (0,1))`, `is_locked INTEGER CHECK(is_locked IN (0,1))`, `permissions_json TEXT` (JSON array), `status TEXT CHECK(status IN ('ACTIVE','ARCHIVED'))`, `created_by_subject TEXT`, `created_at_ms INTEGER`, `updated_at_ms INTEGER`.
   - Seeded idempotently with `SUPER_ADMIN` (`is_system=1, is_locked=1, permissions_json='["*"]'`), `OPS_ADMIN`, `BILLING_ADMIN`, `SUPPORT_AGENT`, `READ_ONLY_AUDITOR` (`is_system=1, is_locked=0`).
   - Triggers: `trg_platform_roles_no_delete`, `trg_platform_roles_protect_locked` (blocks editing/archiving `is_locked = 1` rows like `SUPER_ADMIN`).
2. **`platform_staff_assignments` FK Rebuild (`PRAGMA defer_foreign_keys = ON`):**
   - Replaces hardcoded `CHECK(role_code IN (...))` with `REFERENCES platform_roles(role_code) ON DELETE RESTRICT`, preserving existing rows, `idx_platform_staff_one_active_role`, `idx_platform_staff_assignments_role_status`, `trg_platform_staff_assignments_no_delete`, and `trg_platform_staff_assignments_protect_last_superadmin`.
3. **`saas_shop_account_controls` (`STRICT`):**
   - `shop_id TEXT PRIMARY KEY REFERENCES platform_shop_reservations(shop_id) ON DELETE RESTRICT`
   - `signin_blocked INTEGER NOT NULL DEFAULT 0 CHECK(signin_blocked IN (0,1))`
   - `signin_block_reason TEXT NOT NULL DEFAULT ''`
   - `signin_blocked_at_ms INTEGER`, `signin_blocked_by TEXT`
   - `suspended INTEGER NOT NULL DEFAULT 0 CHECK(suspended IN (0,1))`
   - `suspend_reason TEXT NOT NULL DEFAULT ''`
   - `suspended_at_ms INTEGER`, `suspended_by TEXT`
   - `prior_subscription_status TEXT` (to restore cleanly on `unsuspend`, e.g. `TRIAL` or `ACTIVE`)
   - `sessions_revoked_before_ms INTEGER NOT NULL DEFAULT 0 CHECK(sessions_revoked_before_ms >= 0)`
   - `updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)`

### 2.2 Custom & Editable Roles API (TOTP-Gated `SUPER_ADMIN`)
- `POST /api/platform/saas/roles/list` — lists all roles (`ACTIVE` + `ARCHIVED`), active staff count per role, and grouped `PLATFORM_PERMISSION_CATALOG` (EN + BN labels).
- `POST /api/platform/saas/roles/create` — creates custom role (`roleCode`, `label`, `description`, `permissions[]`, `totpCode`, `reason`). Hard-forbids `*`, `team.manage`, `roles.manage`, `shops.purge`.
- `POST /api/platform/saas/roles/update` — edits label, description, and permissions of any custom role OR the 4 non-`SUPER_ADMIN` built-in roles (`SUPER_ADMIN` returns `403 SUPER_ADMIN_ROLE_LOCKED`).
- `POST /api/platform/saas/roles/archive` — toggles `ARCHIVED`/`ACTIVE` on custom roles only (`403 SYSTEM_ROLE_LOCKED` on system roles; `409 ROLE_HAS_ACTIVE_STAFF` if active staff assigned).
- `resolvePlatformAdminPrincipal` dynamically loads active role `permissions_json` from `platform_roles` (sanitized against `SUPER_ADMIN`-only forbidden keys for non-`SUPER_ADMIN` roles), falling back to static `PLATFORM_ROLE_PERMISSIONS` on pre-`0023` D1.

### 2.3 Unified Trial & Paid Store Account Controls
- `POST /api/platform/saas/shops/account-control` (permission: `shops.control`, granted by default to `SUPER_ADMIN` & `OPS_ADMIN`):
  - `block_signin`: sets `signin_blocked=1`, `sessions_revoked_before_ms=nowMs`, deletes `platform_shop_owner_sessions`, logs `SHOP_SIGNIN_BLOCKED`.
  - `unblock_signin`: clears `signin_blocked=0`, logs `SHOP_SIGNIN_UNBLOCKED`.
  - `suspend`: sets `suspended=1`, captures prior subscription status, updates `saas_subscriptions.status='SUSPENDED'`, logs `SHOP_SUSPENDED`.
  - `unsuspend`: clears `suspended=0`, restores prior subscription status (`TRIAL`/`ACTIVE`), logs `SHOP_UNSUSPENDED`.
  - `force_signout`: sets `sessions_revoked_before_ms=nowMs`, deletes `platform_shop_owner_sessions` (invalidates all Owner + Staff sessions across devices without blocking re-login), logs `SHOP_SESSIONS_REVOKED`.
  - `extend_trial`: extends `saas_subscriptions.ends_at_ms` by `days` (`1..90`) from `max(nowMs, ends_at_ms)` and sets `status='TRIAL'` when `TRIAL`/`EXPIRED`/`GRACE`, logs `SHOP_TRIAL_EXTENDED`.
  - `expire_trial`: sets `ends_at_ms=nowMs-1`, `status='EXPIRED'`, logs `SHOP_TRIAL_EXPIRED`.
- Enforced on `shererp` (`m03-owner-multi-shop-worker.js`, `m14-owner-multishop.ts`, `m14-subscription-guard.ts`):
  - `signin_blocked = 1` blocks Owner Gmail login, multi-shop switch, active Owner session, and Staff login/session (`403 SHOP_SIGNIN_BLOCKED` + clears cookie).
  - `sessions_revoked_before_ms` invalidates Owner sessions (`issued_at_ms < sessions_revoked_before_ms`) and Staff sessions (`created_at_ms < sessions_revoked_before_ms`) immediately.
  - `suspended = 1` locks mutations with `402 SHOP_SUSPENDED` (while preserving read-only access + `/api/owner/portal/*` + logout so owners can resolve billing/support).
- Enriched in `listSaasShops` & `getSaasShopDetail`: includes `signinBlocked`, `signinBlockReason`, `suspended`, `suspendReason`, `sessionsRevokedBeforeMs`, and supports `statusFilter: 'BLOCKED_OR_SUSPENDED'` / `'PAID'` / `'TRIAL'`.

### 2.4 Unified Demo Store Account Controls (`DEMO_DB` + `hisabiq-demo`)
- Lazy-ensured `DEMO_DB` tables in `src/auth/demo-access-gate.ts`:
  - `demo_account_controls` (`canonical_gmail` PK, `mobile_key`, `status` `ACTIVE|SUSPENDED|BLOCKED`, `reason`, `sessions_revoked_before_ms`, `otp_reset_after_ms`, `updated_by`, `updated_at_ms`)
  - `demo_store_settings` (`singleton=1` PK, `paused` `0|1`, `pause_message`, `updated_by`, `updated_at_ms`)
- Embedded `canonicalGmail` + `iat` into signed `DemoSessionTokenPayload` so `readVerifiedDemoSession(env, cookie)` checks `DEMO_DB` live (`paused`, `BLOCKED`/`SUSPENDED`, `sessions_revoked_before_ms >= iat`, live `locked_category`).
- Admin APIs (permission: `demo.control`, granted by default to `SUPER_ADMIN` & `OPS_ADMIN`):
  - `POST /api/platform/saas/demo-accounts/list`
  - `POST /api/platform/saas/demo-accounts/control` (`block`, `suspend`, `unblock`, `force_signout`, `change_category`, `reset_otp`)
  - `POST /api/platform/saas/demo-accounts/global-pause` (`paused`, `pauseMessage`)
- Every demo action writes an immutable audit row into `CONTROL_DB.saas_audit_log`.
