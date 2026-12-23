# M14 Platform Auth — HisabIQ Tenant Control Center Login UI Refinement

- **Base `main` SHA:** `8926cb2`
- **Branch:** `feat/m14-platform-auth-hisabiq-ui`
- **Target surface:** `https://sadmin.myhisabiq.com/` (`frontend/platform-auth/{index.html,platform-auth.css,platform-auth.js}` + `src/m03-private-platform-auth-worker.js`)
- **`/ui-refine-skill` gate status:** **Unverified** (`lookup_skill("ui-refine-skill")` timed out / unavailable in this environment). Full documented Playwright baseline → edit → visual analysis → refine → retake verification completed below.

## Viewport & State Matrix (Playwright Chromium under Live `pageCsp`)

| File | Viewport | Theme | State | Horizontal Overflow |
|---|---|---|---|---|
| `baseline-login-1440.png` | `1440×900` | Light | Before: Legacy blue SherERP sign-in | `false` |
| `baseline-login-390.png` | `390×844` | Light | Before: Legacy phone sign-in | `false` |
| `baseline-signed-in-1440.png` | `1440×900` | Light | Before: Signed-in overview (no `/control` CTA) | `false` |
| `after-login-1440-light.png` | `1440×900` | Light | After: HisabIQ split-card sign-in | `false` |
| `after-login-1440-dark.png` | `1440×900` | Dark | After: HisabIQ split-card sign-in (auto `prefers-color-scheme`) | `false` |
| `after-login-1024-light.png` | `1024×768` | Light | After: Desktop split sign-in | `false` |
| `after-login-768-light.png` | `768×1024` | Light | After: Tablet split sign-in | `false` |
| `after-login-390-light.png` | `390×844` | Light | After: Mobile stacked sign-in | `false` |
| `after-login-320-dark.png` | `320×640` | Dark | After: Small phone dark sign-in | `false` |
| `after-mfa-1440-light.png` | `1440×900` | Light | After: TOTP 6-digit verification step | `false` |
| `after-security-1440-light.png` | `1440×900` | Light | After: `/#security` panel with `Open HisabIQ Control Center` CTA | `false` |

## Visual Analysis Findings & Refinement Pass

1. **Programmatic `h1[tabindex="-1"]` focus ring on initial load:** Pass-1 screenshots showed a full-width teal focus outline around `Platform sign-in` and `Signed in as Platform Super Admin` immediately on page load because `platform-auth.js` programmatically focuses `h1`. Fixed by scoping `h1[tabindex="-1"]:focus, h1[tabindex="-1"]:focus-visible { outline: none; }` after global `:focus-visible`, matching `frontend/owner-auth/owner-auth.css` while preserving visible keyboard focus rings on all interactive buttons, inputs, links, and disclosures.
2. **Duplicate `"Control Center"` / `"Tenant Control Center"` badges:** Pass-1 had `"Control Center"` in the brand panel and `"Tenant Control Center"` directly below it on mobile. Refined to `"Tenant Control Center"` in the brand header and `"Super Admin · Two-Factor"` on the form eyebrow for clean hierarchy without repetition.
3. **Retake verification:** Re-captured all 8 AFTER screenshots and confirmed both findings resolved with `overflow=false`, zero CSP violations, and zero `localStorage`/`sessionStorage` writes.
