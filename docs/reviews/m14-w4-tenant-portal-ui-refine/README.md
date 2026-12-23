# M14-W4 Owner Tenant Portal UI-Refine Visual Evidence (Issue #1179)

Verified against the compiled `dist-owner/hisabiq/` merchant SPA bundle (with zero `/saas/*` Admin routes or `magic-saas` imports) using Playwright Chromium (`qa/m14-w4-tenant-portal-browser.spec.mjs`).

## Visual & Integration Findings Fixed During Refine Loop

1. **Embedded Settings Tabs Enabled in Live Mode:** Removed `'support'` and `'subscription'` from `LIVE_HIDDEN_SETTINGS_SECTIONS` in `frontend/hisabiq-ui/src/settings/magic/settingsSections.ts` (keeping `'notifications'` hidden) so `/app/settings/subscription` and `/app/settings/support` render the live W2 Tenant Portal components in production.
2. **Banner Inclusion in Merchant Bundle:** Verified `<SubscriptionLifecycleBanner/>` is mounted inside `AppShell.tsx` under `TenantPortalProvider` for `TRIAL`, `GRACE`/`PAST_DUE`, `EXPIRED`/`SUSPENDED`, and `PLAN_FROZEN` states.
3. **Service-Worker-Allowed Scope in Browser Harness:** Added `Service-Worker-Allowed: /hisabiq` on `/hisabiq/sw.js` in the QA mock server so offline PWA registration emits 0 console errors.

## Verified Matrix (0 Console Errors, 0 Page Errors, 0 Failed Requests, 0 Horizontal Overflow)

| File | Viewport | Theme | Verified Surface / Flow |
|---|---|---|---|
| `01-subscription-1440-light.png` | `1440x900` | Light | Trial banner, 4 KPIs, My Businesses (`Add Business`, `Downgrade Selection`, `Monthly Swap`), Plans, Payment Channels, Invoices |
| `02-multishop-menu-1440-light.png` | `1440x900` | Light | TopBar user menu with `Owner` badge, `Subscription & Billing`, and `Switch business` list |
| `03-support-1440-light.png` | `1440x900` | Light | Support Desk card, 30-min Consent Requests (`Approve`/`Decline`), and sanitized Support Activity Log |
| `04-support-active-1440-light.png` | `1440x900` | Light | Active Support Session banner with 1-click `Revoke Now` |
| `05-subscription-1440-dark.png` | `1440x900` | Dark | Full dark-mode parity across portal cards & badges |
| `06-subscription-1024-light.png` | `1024x800` | Light | Laptop layout with zero cramped wrapping or overflow |
| `07-subscription-768-dark.png` | `768x900` | Dark | Tablet dark-mode layout & zero horizontal overflow |
| `08-subscription-390-light.png` | `390x844` | Light | Mobile light-mode layout & zero horizontal overflow |
| `09-subscription-320-dark.png` | `320x700` | Dark | Small-phone dark-mode zero-overflow layout |
