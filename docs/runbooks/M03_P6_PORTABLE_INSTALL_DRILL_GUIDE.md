# M03 / PORT-00 — P6 Zero-Code-Edit Portable Cloudflare Install Drill Guide (#699)

**Purpose:** Step-by-step operator guide to execute the **P6 acceptance drill** for GitHub issue `#699` — deploying the full **SherERP / HisabIQ** SaaS stack (`admin` Tenant Control Center + `shererp` Owner/Staff ERP, including M14 SaaS Control Center/Tenant Portal/Team RBAC, M15 Safe Shop Delete/CRM/Notifications, M16 privacy-first UX analytics config, M17 Custom Roles & Unified Demo/Trial/Paid Account Controls, and Catalog CRUD + Offer Validity Dates + Plan/Add-on Descriptions) onto a **second, empty Cloudflare account** from this repository with **zero application code edits**.

**Verified Baseline:**
- Repository: `shuvodelux-commits/SherERP_Cloud` at `main@0054aa97` (includes all **30** ordered Control D1 migrations through `0023_control_custom_roles_and_account_controls.sql` and `0024_control_catalog_descriptions.sql`, M14 W1–W7, M15 W1–W3, M16 W1–W3, M17 W1–W3, PRs `#1214` & `#1216`, `npm run build:admin-frontend` in `scripts/setup-cloudflare-account.mjs`, opt-in `hostedSupportEnabled`, and optional `DEMO_DB` support in `scripts/portable-account-config.mjs`).
- Companion setup reference: [`docs/runbooks/M03_PORTABLE_ACCOUNT_SETUP.md`](./M03_PORTABLE_ACCOUNT_SETUP.md).
- Credentials template: [`.env.account.example`](../../.env.account.example).

> **Safety Rule:** Never commit `.env.account*`, `.wrangler/account-deploy-config.json`, Cloudflare API tokens, Google OAuth secrets, TOTP secrets/KEKs, or customer/staff PII to Git or GitHub issues/PRs.

---

## 1. Prerequisites (Second, Empty Cloudflare Account)

Before running any command, prepare the following human-owned items for the **second** Cloudflare account:

1. **Second Cloudflare Account** (Free `$0/mo` or Paid) with a `*.workers.dev` subdomain enabled (or custom domains ready).
2. **Scoped Cloudflare API Token** (`CLOUDFLARE_API_TOKEN`) created inside the **second** account with:
   - `Account` → **Workers Scripts: Edit**
   - `Account` → **D1: Edit**
   - `Account` → **Account Settings: Read**
3. **Fresh Google OAuth 2.0 Web Client ID** (`GOOGLE_CLIENT_ID`, format `*.apps.googleusercontent.com`) in Google Cloud Console (you will add the printed `admin` and `shererp` HTTPS origins to **Authorized JavaScript origins** after deployment).
4. **Optional Transactional Email & SMS Credentials:** `BREVO_API_KEY` or `RESEND_API_KEY` plus `EMAIL_FROM`, and optional `SMS_PROVIDER` / `SMS_API_KEY` / `SMS_SENDER_ID`. Leave blank to start with `EMAIL_PROVIDER=disabled` and `SMS_PROVIDER=disabled`.
5. **Optional M14-W7 / M15 Add-Ons (configure via Cloudflare Secrets / Build Vars after initial deploy):**
   - **M14-W7 Multi-Staff Admin Auth (`Team & Roles`):** Install Worker secret `PLATFORM_STAFF_TOTP_KEK` (32 random bytes, 64 lowercase hex chars) on `admin` and set `PLATFORM_STAFF_AUTH_ENABLED="true"` when ready.
   - **M14-W4 Owner Tenant Portal:** `OWNER_PORTAL_ENABLED` starts `false` by default in portable config; flip to `"true"` on `shererp` when ready to expose `/app/subscription` and `/app/support`.
   - **M15 Demo Leads CRM Sync (`DEMO_DB`):** Optional. CRM works cleanly with Control D1 Trial & Manual leads when `DEMO_DB` is unbound; to also sync Demo leads, provide `d1.demoDb` in `HISABIQ_DEPLOY_CONFIG_JSON` (or set `ADMIN_DEMO_DB_ID` + `ADMIN_DEMO_DB_NAME` on `admin` Workers Builds).
6. **Two Test Gmail Accounts** (or owner emails) to verify two-shop provisioning and cross-shop isolation.

---

## 2. Create an Isolated Credentials File (Do Not Overwrite Primary Config)

From a clean checkout of `main` on your workstation:

```bash
cd ~/dev/SherERP_Cloud
git checkout main
git pull --ff-only origin main
git rev-parse --short HEAD
git status --porcelain
```

Confirm `git status --porcelain` is **empty** and `HEAD` is at `0054aa97` (or newer reviewed `main` including this PR).

Create a separate, gitignored env file for the second account so you never overwrite a primary `.env.account`:

```bash
cp .env.account.example .env.account.second
chmod 600 .env.account.second
```

Edit `.env.account.second` and fill **only** the required human-owned fields:

| Variable | Required | Value |
| --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | **Yes** | API token scoped to the **second** Cloudflare account |
| `GOOGLE_CLIENT_ID` | **Yes** | Fresh Google OAuth 2.0 Web Client ID (`*.apps.googleusercontent.com`) |
| `BREVO_API_KEY` / `RESEND_API_KEY` | Optional | Leave blank for `EMAIL_PROVIDER=disabled` |
| `EMAIL_FROM` / `EMAIL_FROM_NAME` | If email set | Verified sender email (defaults to `HisabIQ`) |
| `ADMIN_CUSTOM_DOMAIN` / `OWNER_CUSTOM_DOMAIN` | Optional | Leave blank for automatic `*.workers.dev` origins |

Leave `CLOUDFLARE_ACCOUNT_ID`, `WORKERS_SUBDOMAIN`, D1 names, and pool slots blank — `scripts/setup-cloudflare-account.mjs` auto-discovers and provisions them.

---

## 3. Step-by-Step Portable Install Commands

### Step 3.1 — Read-Only Plan Preview (Zero Cloudflare Writes)

```bash
npm run setup:account -- --plan --env-file .env.account.second
```

Verify the printed plan targets the **second** Cloudflare Account ID and `*.workers.dev` subdomain (confirm it does **not** match your primary production account ID) and reports `controlMigrationsCount: 30`.

### Step 3.2 — Full Provision, Migrate, Build, Deploy & Secret Upload

```bash
npm run setup:account -- --apply --env-file .env.account.second
```

What `--apply` executes automatically:
1. Auto-discovers the second Cloudflare Account ID and `*.workers.dev` subdomain.
2. Creates missing D1 databases: `hisabiq-control-db`, `hisabiq-shop-001`, and `hisabiq-shop-pool-01..03`.
3. Applies all **30 Control D1 migrations** idempotently—including `0016` hosted support grants, `0017` owner recovery subject rotation, `0018` signup funnel metadata, `0019` M14 SaaS core, `0020` M14 secondary ops, `0021` M14-W7 multi-staff admin team, `0022` M15 two-stage shop delete/pool recycle + Demo/Trial CRM & notifications (`saas_admin_notification_reads`), `0023` M17 custom/editable platform roles & unified shop account controls (`saas_shop_account_controls`), `0024` Plan/Add-on catalog descriptions (`saas_catalog_descriptions`), and `0002_support_write_authority.sql`—and verifies `PRAGMA quick_check` + `PRAGMA foreign_key_check`.
   - *Upgrade note (existing populated Control D1 only):* On a fresh empty Control D1, `0022` and `0023` apply directly. When upgrading an existing live Control D1 that already has child FK rows referencing `platform_shop_bindings(shop_id)` or `platform_staff_assignments`, capture a D1 Time Travel bookmark first and wrap table-rebuild sections inside a single multi-statement D1 query with `PRAGMA defer_foreign_keys = ON;` ... `PRAGMA defer_foreign_keys = OFF;`.
4. Bootstraps the Pilot Shop D1 (`shop_identity` + full Shop ERP migrations).
5. Builds **`build:admin-frontend`** (`dist-admin/` strict-CSP Tenant Control Center SPA), **`build:hisabiq-ui`**, and **`build:owner-frontend`** (`dist-owner/`), bundles the Shop bootstrap SQL into the Admin Worker, and deploys both **`admin`** and **`shererp`** Workers with all D1 bindings, rate limiters (`PLATFORM_INGRESS`, `OWNER_INGRESS`, `OWNER_OTP_LIMITER`, `OWNER_SMS_LIMITER`), observability (Logs + Traces), and runtime variables (`PLATFORM_SAAS_CONTROL_ENABLED=true`, etc.) configured.
6. Uploads any provided secrets via the Cloudflare Secrets API (never written to tracked files).
7. Saves the secret-free topology to gitignored `.wrangler/account-deploy-config.json` (`0600`) and prints the single-line `HISABIQ_DEPLOY_CONFIG_JSON`.

Record the printed **Admin URL**, **Owner URL**, and the newly created **D1 database UUIDs** (non-secret metadata) for the `#699` evidence table.

### Step 3.3 — Prove Idempotency & Zero Source Code Edits

Run `--apply` a **second** time against the exact same `.env.account.second`:

```bash
npm run setup:account -- --apply --env-file .env.account.second
```

Confirm:
- All **30** Control D1 migrations (`0001`–`0024` + `platform-support/0002`) are skipped idempotently (`0` applied, `30` skipped, `0` SQL errors).
- Existing `shop_identity` is preserved without duplicate rows or errors.

Then confirm **zero tracked source edits**:

```bash
git status --porcelain
git diff
```

Both commands must return **empty output** (remove `.env.account.second` after the drill or keep it outside the repo if not ignored by `.gitignore`).

### Step 3.4 — Register Google OAuth Origins

In **Google Cloud Console → APIs & Services → Credentials → OAuth 2.0 Web Client**:
- Add the printed **Admin HTTPS origin** (`admin.<second-subdomain>.workers.dev` over HTTPS) to **Authorized JavaScript origins**.
- Add the printed **Owner HTTPS origin** (`shererp.<second-subdomain>.workers.dev` over HTTPS) to **Authorized JavaScript origins**.

### Step 3.5 — Optional: Wire Automatic GitHub Workers Builds (1 Variable)

If connecting the second account to Cloudflare Workers Builds:

```bash
npm run setup:account -- --export-builds-config --env-file .env.account.second
```

1. **Cloudflare Dashboard → Workers & Pages → `admin` → Settings → Builds:**
   - **Build command:** `npm run build:admin-frontend && node scripts/build-admin-control-deploy.mjs --generate`
   - **Deploy command:** `npx wrangler@4.161.0 deploy --config .wrangler/admin-control-deploy.jsonc`
   - **Variable:** `HISABIQ_DEPLOY_CONFIG_JSON` = *(paste exported JSON)*
   - *(Optional M15 Demo CRM sync):* Include `d1.demoDb` inside `HISABIQ_DEPLOY_CONFIG_JSON` or add Build Vars `ADMIN_DEMO_DB_ID` + `ADMIN_DEMO_DB_NAME`.
2. **Cloudflare Dashboard → Workers & Pages → `shererp` → Settings → Builds:**
   - **Build command:** `npm run build:hisabiq-ui && npm run build:owner-frontend && node scripts/build-shop-user-deploy.mjs --generate`
   - **Deploy command:** `npx wrangler@4.161.0 deploy --config wrangler.shop-user.jsonc`
   - **Variable:** `HISABIQ_DEPLOY_CONFIG_JSON` = *(paste the same JSON)*

---

## 4. P6 Acceptance Verification Checklist

Complete every item below on the second Cloudflare account and note the observed HTTP status codes / outcomes:

- [ ] **1. Fail-closed unauthenticated access (Core + M14/M15/M17/Catalog):**
  - `GET <ADMIN_URL>/` returns `200` (HisabIQ Tenant Control Center sign-in) and `GET <ADMIN_URL>/control` redirects (`302 -> /`).
  - Unauthenticated `GET <OWNER_URL>/api/owner/dashboard` returns `401` with `Cache-Control: no-store` and `HSTS`.
  - Unauthenticated Control Center endpoints (`POST <ADMIN_URL>/api/platform/saas/shops/{delete,restore,purge,account-control}`, `/crm/{sync,leads/list}`, `GET /crm/templates`, `POST /notifications/list`, `/roles/list`, `/catalog/delete`) return `401` (NOT `404`).
- [ ] **2. First Super Admin enrollment & MFA:** Complete one-time Super Admin bootstrap with Google + TOTP on `<ADMIN_URL>/` (`PLATFORM_BOOTSTRAP_CODE` + `PLATFORM_FACTOR_ENCRYPTION_KEY`); confirm `/control` loads the strict-CSP Admin SPA (`dist-admin/`) with zero console/CSP errors and invalid/missing TOTP fails closed.
- [ ] **3. `hostedSupportEnabled` default-off check:** Confirm `PLATFORM_HOSTED_SUPPORT_ENABLED` is **not** set by default and Read-Only Support routes return `403` / remain hidden in `/control`.
- [ ] **4. `hostedSupportEnabled` explicit opt-in check (optional/recommended):** Enable `hostedSupportEnabled: true` via config only, redeploy `admin`, and confirm Read-Only Support activates and routes cleanly to a provisioned Shop D1 (and immediately revokes on **End Support Visit**).
- [ ] **5. Two-shop provisioning, M15 CRM/Lifecycle, M17 Account Controls & Catalog (`0023`/`0024`):** From `/control`, provision **2 separate businesses** using only business name + Owner Gmail (`Shop A` and `Shop B`). Confirm CRM / Leads (`/saas/crm`), the topbar Notification Bell, Account Access & Trial Controls (`/saas/tenants/:id`), and Catalog Plans/Add-ons/Offers (`/saas/plans`, `/saas/addons`, `/saas/offers`) load cleanly without `DEMO_DB` errors, and sign in as `Owner A` and `Owner B` separately to confirm neither can access the other shop's data.
- [ ] **6. Clean-shop operational lifecycle:** On `Shop A`, verify **Product create → Supplier + Purchase (FIFO stock + payable) → Open Cash Session + POS Sale + Invoice print/preview → Sale Return reversal → Day Book / Cash Book / Reports**.
- [ ] **7. Zero code edits & idempotency:** Re-running `--apply` skipped all `30` Control migrations with `0` errors and `git status --porcelain` / `git diff` remained empty.

---

## 5. Post-Drill Cleanup

Remove the temporary credentials file once the drill is complete:

```bash
rm -f .env.account.second
```

---

## 6. Redacted GitHub Closure Templates (`#699`)

After all checks pass, fill in the non-sensitive metadata below (never paste tokens, API keys, or PII) and post on issue `#699` before closing it as `completed`:

```markdown
### P6 Zero-Code-Edit Portable Install Verification Passed (`main` @ `<MAIN_SHA>`)

**Verified at:** `<UTC_TIMESTAMP>`
**Target:** Second, empty Cloudflare account (credentials supplied externally via `.env.account.second`; **0 source-code edits**, `git status --porcelain` and `git diff` confirmed empty).

| Check | Verified Result |
| --- | --- |
| **Control D1 (`0001`–`0024` + `platform-support/0002`)** | Provisioned `<CONTROL_D1_UUID>`; all 30 Control migrations applied cleanly including `0017`–`0024` (M14/M15/M17/Catalog) with `PRAGMA quick_check = ok` and `foreign_key_check = []`. Re-running `npm run setup:account -- --apply` succeeded idempotently (`0` applied, `30` skipped, `0` SQL errors). |
| **Shop D1s (Pilot + Pool)** | Provisioned Pilot `<PILOT_D1_UUID>` and pool slots `<SHOP_POOL_01_UUID>`, `<SHOP_POOL_02_UUID>`, `<SHOP_POOL_03_UUID>`; all Shop ERP migrations applied cleanly. |
| **Workers Deploy (`admin` & `shererp`)** | Built `dist-admin/` (`build:admin-frontend`), `build:hisabiq-ui`, and `dist-owner/` (`build:owner-frontend`) and deployed both Workers cleanly from unmodified `main@<MAIN_SHA>` via `scripts/setup-cloudflare-account.mjs` and `scripts/portable-account-config.mjs`. |
| **Super Admin MFA & Fail-Closed (Core + M14/M15/M17/Catalog)** | First Super Admin enrolled with Google + TOTP; strict-CSP `/control` SPA rendered cleanly; unauthenticated `/control` returned `<HTTP_CONTROL_UNAUTH>`, `/api/owner/dashboard` returned `<HTTP_DASHBOARD_UNAUTH>`, and Control Center `/api/platform/saas/{shops,crm,notifications,roles,catalog}/*` routes returned `401`. |
| **`hostedSupportEnabled` Default-Off / Opt-In** | Default deploy kept Read-Only Support disabled (`<HTTP_SUPPORT_OFF>`); config-only `hostedSupportEnabled: true` activated Read-Only Support cleanly (`<HTTP_SUPPORT_ON>`). |
| **Two-Shop Isolation, M15/M17/Catalog & Clean-Shop Lifecycle** | Provisioned 2 separate businesses from `/control`; verified `/saas/crm` + Notification Bell, Account Controls, Catalog Plans/Add-ons/Offers, cross-shop isolation, and clean-shop Product → Purchase → POS/Cash Session → Return → Reports lifecycle. |

All non-sensitive P6 acceptance gates verified with zero secrets or PII committed. Closing `#699` as `completed`.
```
