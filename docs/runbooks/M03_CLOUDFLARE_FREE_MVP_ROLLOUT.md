# M03/M04 Cloudflare Workers Free ($0/mo) MVP Rollout Runbook

**Status:** Operator rollout checklist for Phases 1–4 merged on `main` (`#972`, `#973`, `#974`, `#975`, `#976`).  
**Scope:** Enables self-service Business Signup (`/signup`), Super Admin Approval Queue & Shop Security/Recovery (`/control`), Pre-Warmed Shop D1 Pool claiming (`SHOP_POOL_01..09`), pluggable Brevo transactional email, Device-Bound Quick-PIN sign-in (`100,000`-iteration native WebCrypto PBKDF2-SHA256), and optional PBKDF2 Shop Staff login (`#867`)—all while staying inside **Cloudflare Workers Free ($0/mo)** limits.

All new routes and UI panels ship **flag-OFF by default** on `main` and require explicit operator activation.

---

## 1. Verified `main` Baseline

| Component | PR | Key Files |
|---|---|---|
| Shop Staff PBKDF2 Auth & RBAC (`#867`) | `#972` | `staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql`, `src/auth/m04-owner-staff-browser-auth.js`, `src/modules/m04-owner-staff-auth-routes.js` |
| Phase 1 — Signup/Identity Schema & Pluggable Adapters | `#973` | `staging-migrations/platform-onboarding/0013_platform_signup_requests.sql`, `src/notifications/email-provider.js`, `src/notifications/sms-provider.js`, `src/provisioning/shop-provisioning-router.js`, `src/auth/platform-signup-requests.js` |
| Phase 2 — Public `/signup` & Admin `/control` Routes | `#974` | `src/ui/public-signup-page.js`, `src/modules/m03-public-signup-routes.js`, `src/ui/platform-control-mvp-page.js`, `src/modules/m03-platform-signup-admin-routes.js`, `frontend/hisabiq-ui/src/magic-saas/pages/saas/home/LiveApprovalQueueCard.tsx` |
| Phase 3 — Trusted Device + Quick-PIN & Recovery/Freeze | `#975` | `staging-migrations/platform-onboarding/0014_owner_trusted_device_pin_and_recovery.sql`, `src/auth/m04-owner-trusted-device-pin.js`, `src/auth/platform-owner-recovery.js`, `src/modules/m04-owner-quick-pin-routes.js` |
| Phase 4 — Composed Admin Worker & Owner UI Wiring | `#976` | `src/m03-platform-control-center-worker.js`, `GET /api/owner/auth/capabilities`, `frontend/owner-auth/index.html`, `frontend/owner-auth/owner-auth.js` |
| Zero-PC Admin Workers Builds Generator | `#978` | `wrangler.admin-control-mvp.jsonc`, `scripts/build-admin-control-deploy.mjs`, `tests/contract/admin-control-cloudflare-build.test.mjs` |
| Zero-PC Owner Workers Builds Pool & MVP Flags | This PR | `scripts/build-shop-user-deploy.mjs`, `tests/contract/shop-user-cloudflare-build.test.mjs` |

---

## 2. Back Up & Migrate Control D1 (`0013` and `0014`)

> **Important:** `0012_hosted_shop_provisioning_journal.sql` is already applied on `shererp-platform-control-staging`. **Do not execute `0012` again.** Never store live database backups or encryption keys inside GitHub.

### Option A — Browser-Only via Cloudflare D1 Studio (Zero PC Required)
1. Note the current UTC date and time (Cloudflare D1 Time Travel provides automatic 7-day point-in-time recovery on the Free plan).
2. In Cloudflare Dashboard, open **Storage & Databases → D1 SQL database → `<your-control-db>` → Studio**.
3. Paste `staging-migrations/platform-onboarding/0013_platform_signup_requests.sql`, click the **`⌄` arrow next to `Run` → `Run all`**, and confirm all statements execute.
4. Clear the query editor, paste `staging-migrations/platform-onboarding/0014_owner_trusted_device_pin_and_recovery.sql`, click **`⌄` → `Run all`**, and confirm all statements execute.
5. Verify integrity in the query editor:
   ```sql
   PRAGMA quick_check;
   PRAGMA foreign_key_check;
   ```
   Expect `ok` and zero foreign-key rows.

### Option B — CLI via Wrangler (`wrangler@4.161.0`)
```bash
git checkout main && git pull --ff-only

# 2a. Record Cloudflare Time Travel bookmark & export local SQL backup
npx wrangler d1 time-travel info shererp-platform-control-staging
npx wrangler d1 export shererp-platform-control-staging --remote \
  --output=backup-control-pre-0013-0014.sql

# 2b. Apply 0013 and 0014
npx wrangler d1 execute shererp-platform-control-staging --remote \
  --file=staging-migrations/platform-onboarding/0013_platform_signup_requests.sql
npx wrangler d1 execute shererp-platform-control-staging --remote \
  --file=staging-migrations/platform-onboarding/0014_owner_trusted_device_pin_and_recovery.sql

# 2c. Verify SQLite integrity & foreign keys (expect: ok and zero FK rows)
npx wrangler d1 execute shererp-platform-control-staging --remote \
  --command="PRAGMA quick_check; PRAGMA foreign_key_check;"
```

### Optional — Shop D1 Migration `0030` (Only if Enabling `OWNER_STAFF_LOGIN_ENABLED`)
Apply `staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql` on your existing Shop D1 (`shererp-shop-001`) via Cloudflare D1 Studio (`Run all`) or Wrangler after taking a backup, then verify `PRAGMA quick_check; PRAGMA foreign_key_check;`.

---

## 3. Provision Pre-Warmed Shop D1 Pool (`SHOP_POOL_01..09`)

Cloudflare Workers Free permits **up to 10 D1 databases per account** (`1 CONTROL_DB + 1 existing pilot shop + up to 8 pool slots`). Create 3 initial pool databases in **Cloudflare Dashboard → D1 SQL database → Create database** (or via `wrangler d1 create`):
- `hisabiq-shop-pool-01` → copy UUID (`<POOL_01_UUID>`)
- `hisabiq-shop-pool-02` → copy UUID (`<POOL_02_UUID>`)
- `hisabiq-shop-pool-03` → copy UUID (`<POOL_03_UUID>`)

Prepare two single-line JSON strings using those exact UUIDs:

1. **For Build Variables `ADMIN_SHOP_POOL_BINDINGS` (on `admin`) and `SHERERP_SHOP_POOL_BINDINGS` (on `shererp`):**
   ```json
   [{"binding":"SHOP_POOL_01","database_name":"hisabiq-shop-pool-01","database_id":"<POOL_01_UUID>"},{"binding":"SHOP_POOL_02","database_name":"hisabiq-shop-pool-02","database_id":"<POOL_02_UUID>"},{"binding":"SHOP_POOL_03","database_name":"hisabiq-shop-pool-03","database_id":"<POOL_03_UUID>"}]
   ```

2. **For Admin Worker Runtime Variable `SHOP_POOL_INVENTORY`** (read by `shop-provisioning-router.js` when claiming a slot on approval):
   ```json
   [{"binding":"SHOP_POOL_01","databaseId":"<POOL_01_UUID>"},{"binding":"SHOP_POOL_02","databaseId":"<POOL_02_UUID>"},{"binding":"SHOP_POOL_03","databaseId":"<POOL_03_UUID>"}]
   ```

> **Note:** `src/provisioning/shop-provisioning-router.js` (`runChunkedShopMigrations`) executes shop DDL in batches of `<= 40` statements so provisioning stays safely below Cloudflare Free's 50-query/request cap.

---

## 4. Configure Pluggable Email (`Brevo` MVP) & SMS Secrets

### Brevo (MVP — $0/mo, No Custom Domain Required)
1. In Brevo, go to **Settings → Senders, Domains, IPs → Senders → Add a sender**, enter `HisabIQ` and your Gmail address, and verify the 6-digit code.
2. Go to **Settings → SMTP & API → API Keys & MCP → Generate API key**, copy the `xkeysib-...` key.
3. In Cloudflare Dashboard → **Workers & Pages → `<admin-worker>` → Settings → Variables and Secrets**, add **Secret** `BREVO_API_KEY` (or via CLI: `npx wrangler secret put BREVO_API_KEY --name admin`).

### SMS OTP Seam (Disabled in MVP)
Keep `SMS_PROVIDER="disabled"` until you register a BTRC-approved Bangladesh SMS sender ID (`sslwireless`, `bulksmsbd`, or `greenweb`).

---

## 5. Zero-PC Cloudflare Workers Builds Setup & Feature Flags

### A. Admin Control Center Worker (`admin` / `admin-hisabiq`) — Zero-PC GitHub Auto-Deploy

`scripts/build-admin-control-deploy.mjs` generates `.wrangler/admin-control-deploy.jsonc` during Cloudflare Workers Builds on `main` with **`keep_vars: true`** (preserving 100% of Dashboard runtime variables & secrets) AND all declared D1 bindings (`CONTROL_DB`, optional `PLATFORM_PILOT_DB`, and `SHOP_POOL_01..09`) so re-deploying from GitHub never wipes Dashboard bindings or variables.

#### 1. Cloudflare Builds Settings (`Workers & Pages → <admin-worker> → Settings → Builds`)
* **Repository:** `shuvodelux-commits/SherERP_Cloud`
* **Production branch:** `main`
* **Branch control → Builds for non-production branches:** **OFF** *(Required: `scripts/build-admin-control-deploy.mjs` intentionally fails closed with `ADMIN_BUILD_BRANCH_NOT_MAIN` whenever `WORKERS_CI_BRANCH !== 'main'` so private D1 bindings never build on PR branches and Free-tier build minutes are not wasted.)*
* **Build command:**
  ```bash
  node scripts/build-admin-control-deploy.mjs --generate
  ```
* **Deploy command:**
  ```bash
  npx wrangler@4.161.0 deploy --config .wrangler/admin-control-deploy.jsonc
  ```

#### 2. Build Variables (`Settings → Builds → Variables and secrets`)

| Build Variable | Required | Value |
|---|---|---|
| `ADMIN_CONTROL_RELEASE` | Yes | `ADMIN_CONTROL_MVP_APPROVED` |
| `ADMIN_WORKER_NAME` | Optional | `admin` *(or `admin-hisabiq` default)* |
| `ADMIN_CONTROL_DB_NAME` | Yes | `<your-control-db-name>` |
| `ADMIN_CONTROL_DB_ID` | Yes | `<CONTROL_DB_UUID>` |
| `ADMIN_SHOP_POOL_BINDINGS` | Optional | Single-line JSON from Section 3 (preserves `SHOP_POOL_01..09` D1 bindings) |
| `ADMIN_PILOT_DB_NAME` | Optional | Existing pilot Shop D1 name *(only if Support Mode / pilot is bound)* |
| `ADMIN_PILOT_DB_ID` | Optional | Existing pilot Shop D1 UUID *(paired with `ADMIN_PILOT_DB_NAME`)* |
| `ADMIN_RATE_LIMIT_NAMESPACE` | Optional | `658957` *(default)* |
| `ADMIN_ACCOUNT_ID` | Optional | 32-char Cloudflare Account ID *(cross-checked if set)* |

#### 3. Runtime Variables & Secrets (`Settings → Variables and Secrets` — preserved by `keep_vars: true`)

| Type | Variable | MVP Value | Purpose |
|---|---|---|---|
| Secret | `BREVO_API_KEY` | `xkeysib-...` | Brevo transactional API v3 key |
| Secret | `PLATFORM_TOTP_SECRET` | *(keep existing)* | Existing Super Admin TOTP secret |
| Text | `PLATFORM_AUTH_SCOPE` | `private-platform-auth` | Preserved Super Admin session scope |
| Text | `PLATFORM_AUTH_ORIGIN` | `https://<admin-worker-host>` | Exact HTTPS origin of the Admin Worker |
| Text | `OWNER_AUTH_ORIGIN` | `https://<owner-worker-host>` | Exact HTTPS origin of the Owner Worker (used for email links) |
| Text | `PLATFORM_SIGNUP_APPROVALS_ENABLED` | `true` | Enables `GET /control` and `/api/platform/signups/*` |
| Text | `PLATFORM_OWNER_RECOVERY_ENABLED` | `true` | Enables `/api/platform/shops/freeze\|unfreeze\|recover-owner\|recovery-events` |
| Text | `D1_PROVISION_MODE` | `pool` | Claims the next unassigned `SHOP_POOL_01..09` slot on approval |
| Text | `SHOP_POOL_INVENTORY` | Single-line JSON from Section 3 | Pool binding-to-UUID manifest |
| Text | `EMAIL_PROVIDER` | `brevo` | Dispatches approval & recovery emails via Brevo REST API |
| Text | `EMAIL_FROM` | `<verified-brevo-sender>` | Verified sender email address |
| Text | `EMAIL_FROM_NAME` | `HisabIQ` | Sender display name |
| Text | `SMS_PROVIDER` | `disabled` | Fail-closed until SMS OTP rollout |

### B. Owner ERP Worker (`shererp`) — Zero-PC GitHub Auto-Deploy

`scripts/build-shop-user-deploy.mjs` preserves optional `SHOP_POOL_01..09` D1 pool bindings (`SHERERP_SHOP_POOL_BINDINGS`) and Phase 2–4 Owner feature flags across every `main` Workers Build so subsequent GitHub deploys never wipe your pool bindings or signup/Quick-PIN/staff/HisabIQ UI flags.

#### Cloudflare Builds Branch Control (`Workers & Pages → shererp → Settings → Builds`)
* **Production branch:** `main`
* **Branch control → Builds for non-production branches:** **OFF** *(Required: `scripts/build-shop-user-deploy.mjs` intentionally fails closed with `RELEASE_BUILD_CONTEXT_INVALID` whenever `WORKERS_CI_BRANCH !== 'main'` to keep private Shop D1 bindings off PR branches and preserve Free-tier build minutes.)*

#### Build Variables (`Workers & Pages → shererp → Settings → Builds → Variables and secrets`)

| Build Variable | MVP Value | Purpose |
|---|---|---|
| `SHERERP_SHOP_POOL_BINDINGS` | Single-line JSON from Section 3 | Declaratively binds `SHOP_POOL_01..09` on every `shererp` build |
| `OWNER_PUBLIC_SIGNUP_ENABLED` | `true` | Enables `GET /signup`, `GET /api/owner/signup/categories`, `POST /api/owner/signup` |
| `OWNER_QUICK_PIN_ENABLED` | `true` | Enables `/api/owner/trusted-device/setup`, `/api/owner/quick-login`, `/api/owner/trusted-devices`, `/api/owner/trusted-device/revoke` |
| `OWNER_STAFF_LOGIN_ENABLED` | `true` | Enables `#867` PBKDF2 staff activate/login/session/logout (requires Shop D1 `0030`) |
| `OWNER_HISABIQ_UI_DEFAULT_ENABLED` | `true` | Routes `/app` and post-login redirect to `/hisabiq` |

*(Recommended: bind a Cloudflare Rate Limiting rule named `OWNER_SIGNUP_INGRESS` to throttle `POST /api/owner/signup` by `CF-Connecting-IP`.)*

---

## 6. Post-Deploy Smoke Verification & Rollback

### Verification Checklist
- [ ] **Flag & Origin Safety:** Confirm `GET /control?foo=1` returns `400` and unauthenticated `GET /control` redirects `302` to `/`.
- [ ] **Public Signup (`/signup`):** Submit a test shop using Gmail + Bangladeshi mobile (verify Bangla digits e.g. `০১৭...` normalize cleanly) + BD business category. Confirm *"Check your Gmail for administrator approval."* and verify duplicate submission returns `409`.
- [ ] **Admin Approval (`/control`):** Sign in with Google + TOTP on `admin`, open `/control`, click **Approve & Provision**, verify `SHOP_POOL_01` is claimed, and confirm the Brevo approval email arrives with a valid HTTPS link to `OWNER_AUTH_ORIGIN`.
- [ ] **Device-Bound Quick PIN:** Sign in as Owner with Google, click **Set up Quick PIN & trust device**, sign out, and sign back in with Mobile + 6-digit PIN. Confirm an incognito window (no `__Host-shererp-trusted-device` cookie) is denied with `401`.
- [ ] **Emergency Freeze & Recovery:** On `/control` -> **Shop Security & Recovery**, freeze the test shop, verify the Owner's quick-PIN cookie immediately returns `401`, and verify an immutable `FREEZE_SHOP` row appears in **Recovery & Freeze Audit Log**.

### Instant Rollback
- **Disable any surface immediately:** Set `OWNER_PUBLIC_SIGNUP_ENABLED=false`, `OWNER_QUICK_PIN_ENABLED=false`, `OWNER_STAFF_LOGIN_ENABLED=false`, `PLATFORM_SIGNUP_APPROVALS_ENABLED=false`, or `PLATFORM_OWNER_RECOVERY_ENABLED=false` in the Cloudflare Dashboard and deploy; every gated endpoint immediately returns `404`.
- **Revert Worker code:** In **Workers & Pages → Worker → Deployments**, click **Rollback** on the previous version (or `npx wrangler rollback --name <worker-name>`). Control D1 migrations `0013`–`0014` are strictly additive and safe to leave in place when rolling back Workers.

---

## 7. Paid Upgrade Path (Zero Code Changes After 2–3 Paying Shops)

| Upgrade Milestone | Configuration-Only Switch |
|---|---|
| **Custom Domain** (`app.yourdomain.com`, `admin.yourdomain.com`) | Attach `custom_domain: true` routes in Wrangler, register the new origins in Google OAuth Authorized JS Origins, and update `OWNER_AUTH_ORIGIN` & `PLATFORM_AUTH_ORIGIN`. |
| **Brevo -> Resend** | Verify your custom domain in Resend, add secret `RESEND_API_KEY` on `admin`, and set `EMAIL_PROVIDER=resend` + `EMAIL_FROM=noreply@yourdomain.com`. |
| **Pool -> Dynamic D1 API ($5 Cloudflare Paid)** | Deploy `shererp-provisioner` (`src/m03-private-shop-provisioner-worker.js`) and set `D1_PROVISION_MODE=dynamic`. Existing pooled shops stay permanently on their native `SHOP_POOL_01..09` bindings. |
| **Bangladesh SMS OTP** | Set `SMS_PROVIDER=sslwireless` (or `bulksmsbd` / `greenweb`), `SMS_SENDER_ID`, `SMS_API_URL` (if required), and add secret `SMS_API_KEY`. Control D1 `0013` tables (`platform_owner_identities`, `platform_otp_challenges`) already support `bd_mobile_otp` without schema rewrites. |
