# M14-W3 Admin Control Center UI-Refine Visual Evidence (Issue #1178)

Verified against the compiled `dist-admin/control/` production bundle served under the hardened Admin Control Center CSP (`script-src 'self'; style-src 'self'`, zero `'unsafe-inline'`, zero URL query strings) using Playwright Chromium (`qa/m14-w3-admin-control-browser.spec.mjs`).

## Visual & Hardened-CSP Findings Fixed During Refine Loop

1. **Zero external stylesheet imports under `style-src 'self'`:** Removed `_designSystem/ds-6551b66a.../index.css` (`@import "https://fonts.googleapis.com/..."`) from `admin.css` and defined local `:root` / `:root.dark` tokens + CSS-driven `color-scheme`.
2. **Zero runtime inline `<style>` / `style=""` injection:** Replaced `sonner`, `framer-motion`, and `StatusBadge` -> `_designSystem` re-exports inside `src/admin-control/` with zero-inline-style Tailwind primitives (`AdminUi.tsx`, `AdminToast.tsx`, `AdminTheme.tsx`), shrinking the JS bundle from **623 KB -> 291 KB** and eliminating every CSP console error.
3. **Zero `/favicon.ico` 404s:** Added a data-URI SVG `<link rel="icon">` to `frontend/hisabiq-ui/admin.html`.
4. **Dark-mode badge contrast:** Added `dark:bg-teal-950/70 dark:text-teal-200` on `Control D1 Live`, `teal` status badges, and mobile module count chips.
5. **Clean JSX prose & tablet table ergonomics:** Replaced literal backticks in JSX strings with `<code className="font-mono">` elements across `AdminModals.tsx`, `ShopDetailPage.tsx`, and `CommercePages.tsx`, and tuned `ShopsPage.tsx` so `768px` tablet uses the crisp card list (`lg:block` table, `hidden xl:table-cell` for `Pool Slot`) with zero cramped wrapping.

## Verified Matrix (0 Console Errors, 0 Page Errors, 0 Failed Requests, 0 Horizontal Overflow)

| File | Viewport | Theme | Verified Surface / Flow |
|---|---|---|---|
| `01-inbox-1440-light.png` | `1440x900` | Light | Inbox KPIs, Pending Signups (`14-Day Free Trial`, `From Demo`), Pending Payment Proofs |
| `02-inbox-1440-dark.png` | `1440x900` | Dark | Full dark-mode token parity + high-contrast teal badges |
| `03-shop-detail-1440-light.png` | `1440x900` | Light | Control-D1-only Shop Workspace, active Support `+10m`/`+15m`/`/support/erp` extend bar, sibling shops |
| `04-feature-quota-modal-1440-light.png` | `1440x900` | Light | Granular Feature, Report & Receipt-Print Quota Override modal |
| `05-totp-override-modal-1440-light.png` | `1440x900` | Light | Audited 6-digit Super Admin TOTP Emergency Override modal (`owner_visible = 0`) |
| `06-shops-1024-light.png` | `1024x800` | Light | Laptop Businesses table with zero cramped wrapping & zero horizontal overflow |
| `07-shops-768-dark.png` | `768x900` | Dark | Tablet dark-mode card list & scrollbar-free module rail |
| `08-shops-390-light.png` | `390x844` | Light | Mobile light-mode Businesses list & horizontal rail |
| `09-shops-320-dark.png` | `320x700` | Dark | Small-phone dark-mode zero-overflow layout |
