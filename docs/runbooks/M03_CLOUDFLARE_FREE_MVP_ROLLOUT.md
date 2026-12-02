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

---

## 2. Back Up & Migrate Control D1 (`0013` and `0014`)

> **Important:** `0012_hosted_shop_provisioning_journal.sql` is already applied on `shererp-platform-control-staging`. **Do not execute `0012` again.** Never store live database backups or encryption keys inside GitHub.

Run from the authorized operator workstation (`wrangler@4.161.0`):

```bash
git checkout main && git pull --ff-only

# 2a. Record Cloudflare Time Travel bookmark & export local SQL backup
npx wrangler d1 time-travel info shererp-platform-control-staging
npx wrangler d1 export shererp-platform-control-staging --remote \
  --output=backup-control-pre-0013-0014.sql

# 2b. Apply 0013 (platform_signup_requests, platform_owner_identities, platform_otp_challenges)
npx wrangler d1 execute shererp-platform-control-staging --remote \
  --file=staging-migrations/platform-onboarding/0013_platform_signup_requests.sql

# 2c. Apply 0014 (platform_shop_trusted_devices, platform_owner_quick_pins, platform_owner_recovery_events)
npx wrangler d1 execute shererp-platform-control-staging --remote \
  --file=staging-migrations/platform-onboarding/0014_owner_trusted_device_pin_and_recovery.sql

# 2d. Verify SQLite integrity & foreign keys (expect: ok and zero FK rows)
npx wrangler d1 execute shererp-platform-control-staging --remote \
  --command="PRAGMA quick_check; PRAGMA foreign_key_check;"
```

### Optional — Shop D1 Migration `0030` (Only if Enabling `OWNER_STAFF_LOGIN_ENABLED`)

Before enabling Shop Staff login on an existing Shop D1 (e.g., `shererp-shop-001`), take a backup and apply `0030`:

```bash
npx wrangler d1 time-travel info shererp-shop-001
npx wrangler d1 export shererp-shop-001 --remote \
  --output=backup-shop-pre-0030.sql

npx wrangler d1 execute shererp-shop-001 --remote \
  --file=staging-migrations/shop-owner-write/0030_owner_staff_auth_sessions.sql

npx wrangler d1 execute shererp-shop-001 --remote \
  --command="PRAGMA quick_check; PRAGMA foreign_key_check;"
```

---

## 3. Provision Pre-Warmed Shop D1 Pool (`SHOP_POOL_01..09`)

Cloudflare Workers Free permits **up to 10 D1 databases per account** (`1 CONTROL_DB + 1 existing pilot shop + up to 8 pool slots`, or `1 CONTROL_DB + up to 9 pool slots` on a clean account). Create the initial pool slots you need for launch (for example, 3 slots):

```bash
for n in 01 02 03; do
  npx wrangler d1 create "hisabiq-shop-pool-${n}"
done
```

Add the returned `database_id` UUIDs as matching `d1_databases` bindings in your private Wrangler deployment configs for **both** the Admin Control Center Worker (`admin-hisabiq`) and Owner ERP Worker (`shererp`):

```jsonc
{
  "d1_databases": [
    {
      "binding": "CONTROL_DB",
      "database_name": "shererp-platform-control-staging",
      "database_id": "<CONTROL_DB_UUID>"
    },
    {
      "binding": "SHOP_POOL_01",
      "database_name": "hisabiq-shop-pool-01",
      "database_id": "<POOL_01_UUID>"
    },
    {
      "binding": "SHOP_POOL_02",
      "database_name": "hisabiq-shop-pool-02",
      "database_id": "<POOL_02_UUID>"
    },
    {
      "binding": "SHOP_POOL_03",
      "database_name": "hisabiq-shop-pool-03",
      "database_id": "<POOL_03_UUID>"
    }
  ]
}
```

Set `SHOP_POOL_INVENTORY` on the Admin Worker as a single-line JSON array matching those exact bindings:

```json
[{"binding":"SHOP_POOL_01","databaseId":"<POOL_01_UUID>"},{"binding":"SHOP_POOL_02","databaseId":"<POOL_02_UUID>"},{"binding":"SHOP_POOL_03","databaseId":"<POOL_03_UUID>"}]
```

> **Note:** `src/provisioning/shop-provisioning-router.js` (`runChunkedShopMigrations`) executes shop DDL in batches of `<= 40` statements so provisioning stays safely below Cloudflare Free's 50-query/request cap.

---

## 4. Configure Pluggable Email (`Brevo` MVP) & SMS Secrets

### Brevo (MVP — $0/mo, No Custom Domain Required)
1. In Brevo, verify a single sender address (e.g., your Gmail or business email) and generate an API v3 key.
2. Store the secret on the Admin Worker (never commit API keys to GitHub):

```bash
npx wrangler secret put BREVO_API_KEY --name admin-hisabiq
```

### SMS OTP Seam (Disabled in MVP)
Keep `SMS_PROVIDER="disabled"` until you register a BTRC-approved Bangladesh SMS sender ID (`sslwireless`, `bulksmsbd`, or `greenweb`).

---

## 5. Feature-Flag Checklist & Deploy

### A. Admin Control Center Worker (`admin-hisabiq`)
Set `"main": "src/m03-platform-control-center-worker.js"` in your private Admin Wrangler config. This entrypoint composes `src/m03-private-platform-auth-worker.js` without modifying legacy auth, directory, or Support Mode routes.

| Variable | MVP Value | Purpose |
|---|---|---|
| `PLATFORM_AUTH_SCOPE` | `private-platform-auth` | Preserved Super Admin session scope |
| `PLATFORM_AUTH_ORIGIN` | `https://<admin-worker-host>` | Exact HTTPS origin of the Admin Worker |
| `OWNER_AUTH_ORIGIN` | `https://<owner-worker-host>` | Exact HTTPS origin of the Owner Worker (used for email links) |
| `PLATFORM_SIGNUP_APPROVALS_ENABLED` | `true` | Enables `GET /control`, `GET /api/platform/signups`, `POST /api/platform/signups/list\|approve\|reject` |
| `PLATFORM_OWNER_RECOVERY_ENABLED` | `true` | Enables `POST /api/platform/shops/freeze\|unfreeze\|recover-owner\|recovery-events` |
| `D1_PROVISION_MODE` | `pool` | Claims the next unassigned `SHOP_POOL_01..09` slot on approval |
| `SHOP_POOL_INVENTORY` | `[{"binding":"SHOP_POOL_01",...}]` | Pool binding-to-UUID manifest |
| `EMAIL_PROVIDER` | `brevo` | Dispatches approval & recovery emails via Brevo REST API |
| `EMAIL_FROM` | `<verified-brevo-sender>` | Verified sender email address |
| `EMAIL_FROM_NAME` | `HisabIQ` | Sender display name |
| `SMS_PROVIDER` | `disabled` | Fail-closed until SMS OTP rollout |

Dry-run and deploy:

```bash
npx wrangler deploy --config <your-private-admin-wrangler.jsonc> --dry-run --strict
npx wrangler deploy --config <your-private-admin-wrangler.jsonc>
```

### B. Owner ERP Worker (`shererp`)
Build both frontend bundles before deploying (`src/m03-owner-redemption-worker.js`):

```bash
npm run build:hisabiq-ui
npm run build:owner-frontend
```

| Variable | MVP Value | Purpose |
|---|---|---|
| `OWNER_AUTH_ORIGIN` | `https://<owner-worker-host>` | Exact Owner Worker HTTPS origin |
| `PLATFORM_AUTH_ORIGIN` | `https://<admin-worker-host>` | Exact Admin Worker HTTPS origin |
| `OWNER_PUBLIC_SIGNUP_ENABLED` | `true` | Enables `GET /signup`, `GET /api/owner/signup/categories`, `POST /api/owner/signup` |
| `OWNER_QUICK_PIN_ENABLED` | `true` | Enables `/api/owner/trusted-device/setup`, `/api/owner/quick-login`, `/api/owner/trusted-devices`, `/api/owner/trusted-device/revoke` |
| `OWNER_STAFF_LOGIN_ENABLED` | `true` | Enables `#867` PBKDF2 staff activate/login/session/logout (requires Shop D1 `0030`) |
| `OWNER_HISABIQ_UI_DEFAULT_ENABLED` | `true` | Routes `/app` and post-login redirect to `/hisabiq` |

*(Recommended: bind a Cloudflare Rate Limiting rule named `OWNER_SIGNUP_INGRESS` to throttle `POST /api/owner/signup` by `CF-Connecting-IP`.)*

Dry-run and deploy:

```bash
npx wrangler deploy --config <your-private-owner-wrangler.jsonc> --dry-run --strict
npx wrangler deploy --config <your-private-owner-wrangler.jsonc>
```

---

## 6. Post-Deploy Smoke Verification & Rollback

### Verification Checklist
- [ ] **Flag & Origin Safety:** Confirm `GET /control?foo=1` returns `400` and unauthenticated `GET /control` redirects `302` to `/`.
- [ ] **Public Signup (`/signup`):** Submit a test shop using Gmail + Bangladeshi mobile (verify Bangla digits e.g. `০১৭...` normalize cleanly) + BD business category. Confirm *"Check your Gmail for administrator approval."* and verify duplicate submission returns `409`.
- [ ] **Admin Approval (`/control`):** Sign in with Google + TOTP on `admin-hisabiq`, open `/control`, click **Approve & Provision**, verify `SHOP_POOL_01` is claimed, and confirm the Brevo approval email arrives with a valid HTTPS link to `OWNER_AUTH_ORIGIN`.
- [ ] **Device-Bound Quick PIN:** Sign in as Owner with Google, click **Set up Quick PIN & trust device**, sign out, and sign back in with Mobile + 6-digit PIN. Confirm an incognito window (no `__Host-shererp-trusted-device` cookie) is denied with `401`.
- [ ] **Emergency Freeze & Recovery:** On `/control` -> **Shop Security & Recovery**, freeze the test shop, verify the Owner's quick-PIN cookie immediately returns `401`, and verify an immutable `FREEZE_SHOP` row appears in **Recovery & Freeze Audit Log**.

### Instant Rollback
- **Disable any surface immediately:** Set `OWNER_PUBLIC_SIGNUP_ENABLED=false`, `OWNER_QUICK_PIN_ENABLED=false`, `OWNER_STAFF_LOGIN_ENABLED=false`, `PLATFORM_SIGNUP_APPROVALS_ENABLED=false`, or `PLATFORM_OWNER_RECOVERY_ENABLED=false` and redeploy; every gated endpoint immediately returns `404`.
- **Revert Worker code:** Use `npx wrangler rollback --name <worker-name>` to restore the previous Worker version. Control D1 migrations `0013`–`0014` are strictly additive and safe to leave in place when rolling back Workers.

---

## 7. Paid Upgrade Path (Zero Code Changes After 2–3 Paying Shops)

| Upgrade Milestone | Configuration-Only Switch |
|---|---|
| **Custom Domain** (`app.yourdomain.com`, `admin.yourdomain.com`) | Attach `custom_domain: true` routes in Wrangler, register the new origins in Google OAuth Authorized JS Origins, and update `OWNER_AUTH_ORIGIN` & `PLATFORM_AUTH_ORIGIN`. |
| **Brevo -> Resend** | Verify your custom domain in Resend, run `npx wrangler secret put RESEND_API_KEY --name admin-hisabiq`, and set `EMAIL_PROVIDER=resend` + `EMAIL_FROM=noreply@yourdomain.com`. |
| **Pool -> Dynamic D1 API ($5 Cloudflare Paid)** | Deploy `shererp-provisioner` (`src/m03-private-shop-provisioner-worker.js`) and set `D1_PROVISION_MODE=dynamic`. Existing pooled shops stay permanently on their native `SHOP_POOL_01..09` bindings. |
| **Bangladesh SMS OTP** | Set `SMS_PROVIDER=sslwireless` (or `bulksmsbd` / `greenweb`), `SMS_SENDER_ID`, `SMS_API_URL` (if required), and `npx wrangler secret put SMS_API_KEY`. Control D1 `0013` tables (`platform_owner_identities`, `platform_otp_challenges`) already support `bd_mobile_otp` without schema rewrites. |
