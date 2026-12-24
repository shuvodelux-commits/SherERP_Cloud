# M16-W1 — Privacy-First UX Analytics Worker Config Injection, Conditional CSP & Deploy Allowlists (#1202)

**Branch:** `feat/m16-w1-ux-analytics-worker-csp-config`
**Base:** `main@deb0e8193ff5a304cbb176aa250cb230f64e9cea`
**Contract Pair:** Issue `#1202` (W1 Backend) ↔ Issue `#1203` (W2 Frontend SDK) → Issue `#1204` (W3 Live Activation)

## 1. Objective & Security Invariants
Deliver zero-secret, flag-gated runtime config injection (`<meta name="hisabiq-ux-config">`) and conditional CSP headers for **Microsoft Clarity (Strict Masking)** and **PostHog Free (Events & A/B Flags only, zero Replay)** exclusively on:
1. **`shererp` (`pos.myhisabiq.com`)** — ONLY on authenticated HisabIQ UI HTML (`/hisabiq`, `/hisabiq/`).
2. **`hisabiq-demo` (`demo.myhisabiq.com`)** — ONLY on verified interactive demo app HTML (never on `/demo-auth/*` OTP gate or `/api/*`).

Hard invariants:
- **Zero analytics on `admin`** (`sadmin.myhisabiq.com`), **`hisabiq` public preview** (`wrangler.preview.jsonc`), `/`, `/app`, `/signup`, `/recovery`, `/demo-auth/*`, or `/api/*`.
- **Zero Worker reverse-proxy invocations** (protects Cloudflare Workers Free 100K/day budget).
- **Default OFF:** when the surface flag is not `'true'` or no valid public provider ID is configured, emit NO `<meta name="hisabiq-ux-config">` tag and keep CSP **byte-for-byte identical** to the existing policy.
- **Zero PII in injected meta:** never include `shopName`, `gmail`, `mobile`, `ownerName`, or tenant IDs.

## 2. Locked Runtime Config Contract
Public env vars (never secrets):
- Surface toggle flags: `OWNER_UX_ANALYTICS_ENABLED` (`shererp`), `DEMO_UX_ANALYTICS_ENABLED` (`hisabiq-demo`)
- `UX_CLARITY_PROJECT_ID`: `/^[a-z0-9]{6,20}$/i`
- `UX_POSTHOG_PUBLIC_KEY`: `/^phc_[A-Za-z0-9_-]{16,80}$/` (rejects `phx_*` personal API keys)
- `UX_POSTHOG_HOST`: strict allowlist `'https://us.i.posthog.com'` or `'https://eu.i.posthog.com'` (default `'https://us.i.posthog.com'`)

Injected tag (inside `<head>` when enabled AND >= 1 valid provider ID):
```html
<meta name="hisabiq-ux-config" content="<base64-encoded UTF-8 JSON>">
```
Decoded JSON DTO:
```ts
{
  v: 1,
  enabled: true,
  surface: 'owner_erp' | 'demo',
  clarityProjectId: string | null,
  posthogKey: string | null,
  posthogHost: 'https://us.i.posthog.com' | 'https://eu.i.posthog.com',
  strictMasking: true,
  posthogReplayDisabled: true,
}
```

## 3. Conditional CSP Directive Matrix
- **Disabled / zero valid providers:** exact original CSP unchanged (`connect-src 'self'`).
- **Valid `clarityProjectId`:**
  - `script-src`: append `https://www.clarity.ms https://scripts.clarity.ms`
  - `connect-src`: append `https://*.clarity.ms https://c.bing.com`
  - `img-src`: append `https://*.clarity.ms https://c.bing.com`
- **Valid `posthogKey`:**
  - `connect-src`: append exact validated `posthogHost` (`https://us.i.posthog.com` OR `https://eu.i.posthog.com`)
  - No external PostHog script host needed (M16-W2 uses a zero-dep first-party HTTP client).

## 4. Exclusive File Ownership (W1 Only)
- `src/runtime/ux-analytics-config.ts` *(NEW)* — pure validation, base64 `<meta>` injection, and conditional CSP builder.
- `src/types/worker-env.d.ts` — optional env var typings (note: actual tracked typing file, not `src/types/worker-env.js`).
- `src/m03-owner-redemption-worker.js` — `serveHisabiqShell` only.
- `src/demo-preview-worker.js` — verified demo HTML branch only.
- `scripts/build-shop-user-deploy.mjs` — opt-in `OWNER_UX_ANALYTICS_ENABLED`, `UX_CLARITY_PROJECT_ID`, `UX_POSTHOG_PUBLIC_KEY`, `UX_POSTHOG_HOST` validation (values withheld in errors).
- `scripts/build-hisabiq-demo.mjs` — add `DEMO_UX_ANALYTICS_ENABLED`, `UX_CLARITY_PROJECT_ID`, `UX_POSTHOG_PUBLIC_KEY`, `UX_POSTHOG_HOST` to `ALLOWED_DEMO_VAR_KEYS` with strict value validation.
- `scripts/portable-account-config.mjs` — optional `uxAnalytics` block emitted on `buildPortableOwnerConfig` only (never `admin`).
- `tsconfig.json` — register `src/runtime/ux-analytics-config.ts`.
- `tests/m16-ux-analytics-worker.test.mjs` *(NEW)* — RED→GREEN unit, Worker HTTP, and deploy-builder contract tests.

## 5. TDD & Rollback Plan
1. **RED:** Write `tests/m16-ux-analytics-worker.test.mjs` covering default OFF byte-identical CSP, invalid key/host/ID rejection (`phx_`, `evil.example`, XSS chars), Owner `/hisabiq` vs `/` & `/signup`, Demo verified HTML vs `/demo-auth` OTP gate, and deploy builders (`build-shop-user-deploy.mjs`, `build-hisabiq-demo.mjs`, `portable-account-config.mjs`). Confirm failure before implementation.
2. **GREEN:** Implement `src/runtime/ux-analytics-config.ts` and minimal wiring across owned files.
3. **Verify:** Run `tests/m16-ux-analytics-worker.test.mjs`, existing demo/owner/portable/build contract suites, `npm run typecheck:worker`, `node scripts/audit-m03-run2-acceptance.mjs --check`, `node scripts/port-p0-inventory.mjs --check`, `npm run verify:source`, `npm run docs:check`, and `git diff --check`.
4. **Rollback:** Flip `OWNER_UX_ANALYTICS_ENABLED` / `DEMO_UX_ANALYTICS_ENABLED` to `'false'` (or unset) to immediately restore byte-identical strict `'self'` CSP with zero analytics meta; or `git revert` the PR cleanly.
