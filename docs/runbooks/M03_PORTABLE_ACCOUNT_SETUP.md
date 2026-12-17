# M03 Portable Cloudflare Account Setup Runbook (Zero Manual Configuration)

Deploy **SherERP / HisabIQ** to **any** Cloudflare account (Free $0/mo or Paid, `*.workers.dev` or Custom Domain) in one command—without manually creating D1 databases, running SQL migrations, attaching bindings, or typing 30+ runtime/build variables by hand.

---

## 1. Human-Only Prerequisites (Once per New Cloudflare Account)

Copy `.env.account.example` to `.env.account` (gitignored) and fill **only** the credentials a human must own:

```bash
cp .env.account.example .env.account
```

| Field | Required | Purpose |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | Yes | Cloudflare API Token with **Workers Scripts: Edit**, **D1: Edit**, **Account Settings: Read** |
| `GOOGLE_CLIENT_ID` | Yes | Google OAuth 2.0 Web Client ID (`*.apps.googleusercontent.com`) |
| `BREVO_API_KEY` *(or `RESEND_API_KEY`)* | Optional | Transactional email API key (leave blank to start with `EMAIL_PROVIDER=disabled`) |
| `EMAIL_FROM` | If email key set | Verified sender email address |
| `SMS_PROVIDER` / `SMS_API_KEY` / `SMS_SENDER_ID` | Optional | Pluggable Bangladesh SMS gateway (`ssl_wireless`, `bulksmsbd`, `greenweb`, `alpha_sms`, `custom_http`; leave blank for `disabled`) |
| `ADMIN_CUSTOM_DOMAIN` / `OWNER_CUSTOM_DOMAIN` | Optional | Leave blank for automatic `*.workers.dev`; set for custom domains |

All other values (`CLOUDFLARE_ACCOUNT_ID`, `WORKERS_SUBDOMAIN`, D1 database names & UUIDs, pool slots `SHOP_POOL_01..03`, rate limit namespaces for `PLATFORM_INGRESS`, `OWNER_INGRESS`, `OWNER_OTP_LIMITER`, and `OWNER_SMS_LIMITER`, bindings, runtime flags, and multi-shop routing) are auto-discovered and provisioned automatically.

---

## 2. Preview & Apply in One Command

```bash
# 1. Read-only preview (zero Cloudflare writes)
npm run setup:account -- --plan

# 2. Full idempotent provision, migrate, build, deploy & secret upload
npm run setup:account -- --apply
```

What `--apply` automates end-to-end (safe to re-run at any time):
1. Auto-discovers your Cloudflare Account ID and `*.workers.dev` subdomain.
2. Creates missing D1 databases (`hisabiq-control-db`, `hisabiq-shop-001`, and `hisabiq-shop-pool-01..03`).
3. Applies all **24 Control D1 migrations** idempotently (including `0015` premium invoice grants, `0016` hosted support grants, `0017` owner recovery subject rotation, and `0018` signup funnel metadata) and verifies `PRAGMA quick_check` + `PRAGMA foreign_key_check`.
4. Bootstraps the **Pilot Shop D1** (`shop_identity` + full Shop ERP migrations through `0037`, including `0034` Full Transactions V2, `0035` Quotations & Cheques, `0036` Tiles Sqft measurements, and `0037` SMS Alerts logs) and preserves existing identity on re-runs.
5. Compiles `build:hisabiq-ui` and `build:owner-frontend`, bundles the Shop bootstrap & additive upgrade SQL (`0031`–`0037`) into the Admin Worker entrypoint, and deploys **both** `admin` and `shererp` Workers with every D1 binding, rate limiter (`PLATFORM_INGRESS`, `OWNER_INGRESS`, `OWNER_OTP_LIMITER`, `OWNER_SMS_LIMITER`), and Phase 1–5 runtime variable pre-configured.
6. Uploads provided secrets (`BREVO_API_KEY`, `RESEND_API_KEY`, `SMS_API_KEY`) directly via the Cloudflare Secrets API (never saved into any config file, Shop D1, or git).
7. Saves the secret-free account topology to gitignored `.wrangler/account-deploy-config.json` (`0600`) and prints the single **`HISABIQ_DEPLOY_CONFIG_JSON`** string.

---

## 3. Connect Automatic GitHub Deploys (1 Single Build Variable)

To enable automatic GitHub `main` deployments via Cloudflare Workers Builds on the new account without setting 20+ variables:

1. Run `npm run setup:account -- --export-builds-config` (or copy the line printed by `--apply`).
2. In **Cloudflare Dashboard → Workers & Pages → `admin` → Settings → Builds**:
   * **Build command:** `node scripts/build-admin-control-deploy.mjs --generate`
   * **Deploy command:** `npx wrangler@4.161.0 deploy --config .wrangler/admin-control-deploy.jsonc`
   * **Variables and secrets:** Add **1 variable**: `HISABIQ_DEPLOY_CONFIG_JSON` = *(paste the single-line JSON)*
3. In **Cloudflare Dashboard → Workers & Pages → `shererp` → Settings → Builds**:
   * **Build command:** `npm run build:hisabiq-ui && npm run build:owner-frontend && node scripts/build-shop-user-deploy.mjs --generate`
   * **Deploy command:** `npx wrangler@4.161.0 deploy --config wrangler.shop-user.jsonc`
   * **Variables and secrets:** Add the **same 1 variable**: `HISABIQ_DEPLOY_CONFIG_JSON`
4. Add the printed Admin and Owner HTTPS origins to **Google Cloud Console → OAuth 2.0 Web Client → Authorized JavaScript origins**.

> **Zero Secrets in Build Vars:** `HISABIQ_DEPLOY_CONFIG_JSON` strictly refuses any secret/token/API-key field. All secrets (`BREVO_API_KEY`, `PLATFORM_TOTP_SECRET`, `RESEND_API_KEY`, `SMS_API_KEY`, `TURNSTILE_SECRET`) live solely as Cloudflare Worker Secrets and are permanently preserved across deploys via `keep_vars: true`.
