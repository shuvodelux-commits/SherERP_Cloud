# ADR-M14-W7: Multi-Staff Admin Auth (Team & Roles) with Individual Google + TOTP Sessions

- **Status:** Approved (Owner security sign-off recorded in Issue [#1182](https://github.com/shuvodelux-commits/SherERP_Cloud/issues/1182#issuecomment-7991460611))
- **Issue:** #1182 (`M14-W7`)
- **Base `main`:** `8926cb2e68471e117909ffec5f2ca6ba270c533d` (includes M14-W6 `a50e3b64` and PR #1191)
- **Target Scope:** Control D1 only (`admin-hisabiq` private Control Center Worker). Zero Shop D1 DDL, zero financial/ledger writes, zero `legacy/source` changes, zero public preview changes.

---

## 1. Context & Design Principle (KISS Security)

`admin-hisabiq` currently authenticates a single singleton principal (`platform_first_superadmin` + `platform_admin_auth` + `platform_admin_sessions`, with its TOTP secret stored in a Cloudflare Worker secret). M14-W7 extends authentication to multiple named platform operators with individual Google + TOTP credentials and least-privilege role enforcement—without weakening the founding Super Admin break-glass path or introducing bloated 9-role / 37-permission sprawl.

---

## 2. Non-Negotiable Security Invariants

1. **Root Super Admin Continuity (Break-Glass Preserved):**
   - `platform_first_superadmin`, `platform_admin_auth`, `platform_admin_sessions`, and `platform_admin_recovery_*` (`staging-migrations/platform-auth/0001..0005`) remain untouched and operational.
   - Disabling `PLATFORM_STAFF_AUTH_ENABLED` immediately reverts the Control Center to root-Super-Admin-only access (`404` on all `/api/platform/auth/staff/*` and `/api/platform/saas/team/*` routes; staff cookies fail closed with `401`).
   - Root Google `(issuer, subject)` is blocked by SQLite triggers from being enrolled as a duplicate `platform_staff` row to eliminate principal and audit ambiguity.

2. **Encrypted Per-Staff TOTP Secrets at Rest:**
   - Each enrolled staff member generates an individual 160-bit (20-byte) TOTP secret.
   - Plaintext TOTP secrets are **never** stored in Control D1 and are shown **once** during enrollment confirmation only.
   - Control D1 stores `totp_ciphertext` (AES-256-GCM ciphertext + auth tag, base64url), `totp_iv` (96-bit random IV, base64url), and `totp_kek_version` (integer >= 1).
   - AAD (Additional Authenticated Data) binds `staff_id || ':' || factor_version || ':' || totp_kek_version` so ciphertext cannot be transplanted across staff rows or factor versions.
   - Key Encryption Key (`PLATFORM_STAFF_TOTP_KEK`, 256-bit hex Worker secret; optional `PLATFORM_STAFF_TOTP_KEK_PREV` for zero-downtime key rotation) lives solely in Cloudflare Worker secrets.

3. **Last-Super-Admin Protection in SQLite Triggers:**
   - Enforced at the SQLite layer (`BEFORE UPDATE` triggers on `platform_staff`, `platform_staff_assignments`, and `platform_admin_auth`) so no API bug or race can leave fewer than 1 active, TOTP-enrolled `SUPER_ADMIN` (counting root `platform_admin_auth.enabled = 1` plus `ACTIVE`, TOTP-enrolled staff holding an `ACTIVE` `SUPER_ADMIN` assignment).

4. **Zero SQL `DELETE` & Immutable Audit Trail:**
   - `BEFORE DELETE` triggers forbid hard deletion on all `platform_staff*` tables. Offboarding uses `status = 'SUSPENDED'` or `'REVOKED'` plus session revocation.
   - Every Team/Auth mutation (`TEAM_STAFF_INVITE`, `TEAM_STAFF_ENROLL`, `TEAM_ROLE_UPDATE`, `TEAM_STATUS_UPDATE`, `TEAM_TOTP_RESET`, `TEAM_SESSIONS_REVOKE`) appends an immutable row to `saas_audit_log` gated inside the same D1 batch on live caller session verification.

5. **Cross-Surface TOTP Anti-Replay (4-Surface Alignment with M14-W5):**
   - Extends M14-W5's `deriveAdminTotpStepAuditUuid(principalId, totpStep)` pattern so a live 6-digit TOTP step `S` used by a principal on **any** surface—root login (`platform_admin_sessions.otp_step`), staff login (`platform_staff_sessions.otp_step`), support override (`saas_support_sessions.totp_otp_step`), safe config edit (`saas_audit_log` `SUPPORT_CONFIG_EDIT`), or sensitive team mutation (`saas_audit_log` `TEAM_*`)—cannot be replayed on any other surface within the same 30s window.

6. **Strict HTTP Transport & CSP Boundaries:**
   - All new auth/team endpoints are `POST` JSON only, zero URL query parameters (`400`), strict HTTPS `Origin` match (`403`), `limitIngress` + `limitBody`, `Cache-Control: no-store`, and hardened `CONTROL_PAGE_CSP` (`script-src 'self'; style-src 'self'`, zero `'unsafe-inline'`).
   - Session cookie continues using `__Host-shererp-platform-session` (`HttpOnly; Secure; SameSite=Strict; Path=/`).

---

## 3. KISS RBAC Role & Capability Matrix (5 Roles)

Unified resolver `resolvePlatformAdminPrincipal(db, sessionToken, staffAuthEnabled)` checks root `platform_admin_sessions` first (`isRootSuperAdmin: true`, all `*` permissions), then `platform_staff_sessions` (joined with `platform_staff.status = 'ACTIVE'`, `factor_version` match, and active `platform_staff_assignments`).

| Role (`role_code`) | Permitted Capabilities | Explicitly Denied (`403 INSUFFICIENT_ROLE_PERMISSION`) |
|---|---|---|
| `SUPER_ADMIN` | All (`*`), Team & Roles management, Security Freeze/Unfreeze, `SUPER_ADMIN_TOTP_OVERRIDE`, Assisted Safe Config Edit (still blocked from financial/delete by W5 hard wall) | Shop financial writes / SQL deletes (always blocked) |
| `OPS_ADMIN` | Shops list/detail, Signups approve/reject, Subscriptions, Tickets, Announcements, Services, Data Requests, Knowledge Base, SMS Sender IDs, `OWNER_APPROVED` Support Requests & Read-Only Support ERP | Team & Roles mutations, Security Freeze/Unfreeze, `SUPER_ADMIN_TOTP_OVERRIDE`, Refunds |
| `BILLING_ADMIN` | Shops read, Subscriptions, Invoices, Manual Payment Verify/Reject, Refunds, Plans/Add-ons/Offers, SMS Credits Ledger, Reports | Team & Roles, Support Sessions/Requests, Security Freeze/Unfreeze, Assisted Config Edit |
| `SUPPORT_AGENT` | Shops read, Tickets, Services, Knowledge Base, `OWNER_APPROVED` Support Requests & Read-Only Support ERP | Billing/Invoices/Payments/Refunds, Plans/Offers, Security Freeze, `SUPER_ADMIN_TOTP_OVERRIDE`, Team & Roles |
| `READ_ONLY_AUDITOR` | All `*/list`, `*/detail`, `inbox`, `reports`, and `audit` read endpoints | All write/mutation endpoints |

*(Deferred from v1: 9-role/37-permission sprawl and per-shop `scope` allowlists; `scope_type = 'ALL'` is fixed in `0021` while leaving schema headroom if per-shop scoping is ever needed later.)*

---

## 4. Enrollment, Login, Rotation & Revocation Flows

1. **Invite (`POST /api/platform/saas/team/invite` — `SUPER_ADMIN` + live TOTP):**
   - Creates `platform_staff` (`status = 'INVITED'`), `platform_staff_assignments` (`status = 'ACTIVE'`), and a 24-hour single-use hashed token in `platform_staff_invitations`. Raw invite token is returned once to the inviting Super Admin.

2. **Enrollment (`POST /api/platform/auth/staff/enroll/start` & `POST /api/platform/auth/staff/enroll/complete`):**
   - `start`: Validates unconsumed, unexpired invite token + Google ID token (verified against `PLATFORM_CLIENT_ID` + nonce + exact invited `email`), generates a 160-bit TOTP secret, stores an encrypted pending secret (`pending_totp_ciphertext`, `pending_totp_iv`, `pending_totp_kek_version`), and returns the `otpauth://` URI once over HTTPS (`no-store`).
   - `complete`: Verifies Google binding + live 6-digit TOTP code against the pending secret, atomically activates `platform_staff` (`status = 'ACTIVE'`, promotes encrypted TOTP fields, marks invite `consumed_at_ms`, binds `google_issuer` & `google_subject`), and logs `TEAM_STAFF_ENROLL`.

3. **Login (`POST /api/platform/auth/staff/login`):**
   - Reuses hardened browser challenge/nonce flow, rate-limits via `platform_staff_login_attempts` (max 5 attempts / 60s -> `429`), verifies Google ID token matching `platform_staff.(google_issuer, google_subject)`, decrypts TOTP secret with AAD check, verifies live 6-digit code with monotonic `otp_step > max_used_step`, and issues an opaque hashed session in `platform_staff_sessions` bound to current `factor_version`.

4. **TOTP Reset / Suspend / Revoke (`SUPER_ADMIN` + live TOTP):**
   - Incrementing `factor_version` or changing `status` to `SUSPENDED`/`REVOKED` atomically revokes all active `platform_staff_sessions` (`revoked_at_ms = now`) and ends any active `saas_support_sessions` owned by that staff member.
   - Self-promotion is impossible; role escalation to `SUPER_ADMIN` always requires a live 6-digit TOTP check from an existing `SUPER_ADMIN`.

---

## 5. Threat Model & Mitigations

| Threat | Mitigation |
|---|---|
| Stolen Control D1 backup/snapshot | TOTP secrets encrypted with AES-256-GCM + row-bound AAD using Worker-only `PLATFORM_STAFF_TOTP_KEK`; all tokens/invites/sessions stored as SHA-256 hashes only. |
| Cross-surface TOTP replay | Shared per-principal monotonic `otp_step` + deterministic `saas_audit_log.id` PK fencing across login, override, safe config edit, and team mutations. |
| Last-Super-Admin lockout | SQLite `BEFORE UPDATE` triggers on `platform_staff`, `platform_staff_assignments`, and `platform_admin_auth` abort any transition leaving fewer than 1 active TOTP-enrolled `SUPER_ADMIN`. |
| Compromised staff device / offboarding | `status = 'SUSPENDED' | 'REVOKED'` or `factor_version + 1` immediately invalidates every active staff session at the SQL `JOIN` predicate (`s.factor_version = st.factor_version AND st.status = 'ACTIVE'`). |
| Privilege escalation in UI | SPA filters sidebar using `/api/platform/auth/session` permissions for UX only; every Worker route independently enforces capability checks server-side. |

---

## 6. Rollout & Rollback

- **Migration:** Additive-only `staging-migrations/platform-onboarding/0021_platform_admin_team.sql` registered in `CONTROL_D1_MIGRATIONS` (sentinel: `platform_staff_login_attempts`).
- **Rollback:** Set `PLATFORM_STAFF_AUTH_ENABLED = "false"` to instantly disable all staff logins and team APIs while preserving root Super Admin access and audit history without destructive DDL.
