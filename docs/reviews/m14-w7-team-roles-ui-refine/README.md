# M14-W7 Multi-Staff Admin Auth (Team & Roles) — Playwright Visual & Hardened-CSP QA Evidence

- **Issue:** #1182 (`M14-W7`)
- **Branch:** `m14/w7-platform-admin-team`
- **Browser Spec:** `qa/m14-w7-team-roles-browser.spec.mjs`
- **Strict CSP Enforced:** `CONTROL_PAGE_CSP` (`script-src 'self'; style-src 'self'`, zero `'unsafe-inline'`)
- **Transport Invariant:** 100% POST JSON endpoints under `/api/platform/saas/team/*` and `/api/platform/auth/staff/*` (zero URL query parameters, `Cache-Control: no-store`)

## UI Refine Catch & Verification Pass
- **Catch during CSS token audit:** `TeamRolesPage.tsx` initially referenced non-existent `bg-surface` / `text-surface` / `border-brand` classes instead of the Admin Control Center Tailwind tokens defined in `AdminUi.tsx`.
- **Fix applied & re-verified:** Replaced with exact `AdminUi` tokens (`bg-teal-600 text-white hover:bg-teal-700`, `bg-card`, `border-teal-600/40`, `bg-teal-50/40 dark:bg-teal-950/30`), rebuilt `dist-admin/`, and re-captured all 8 screenshots under `CONTROL_PAGE_CSP`.

## Verified Viewports, Themes & Flows

| Screenshot | Route / Flow | Viewport | Theme | Result |
|---|---|---|---|---|
| `01-team-1440-light.png` | `/saas/team` (live directory + KISS 5-Role Matrix) | 1440×900 | Light | PASS · 0 errors · 0px overflow |
| `02-invite-modal-1440-light.png` | `/saas/team` (`Invite Control Center Operator` modal + live 6-digit TOTP) | 1440×900 | Light | PASS · 0 errors · 0px overflow |
| `03-invite-token-banner-1440-light.png` | `/saas/team` (one-time staff enrollment token banner + live list refresh) | 1440×900 | Light | PASS · 0 errors · 0px overflow |
| `04-team-1440-dark.png` | `/saas/team` | 1440×900 | Dark | PASS · 0 errors · 0px overflow |
| `05-team-1024-light.png` | `/saas/team` | 1024×800 | Light | PASS · 0 errors · 0px overflow |
| `06-team-768-dark.png` | `/saas/team` | 768×900 | Dark | PASS · 0 errors · 0px overflow |
| `07-team-390-light.png` | `/saas/team` | 390×844 | Light | PASS · 0 errors · 0px overflow |
| `08-team-320-dark.png` | `/saas/team` | 320×700 | Dark | PASS · 0 errors · 0px overflow |

Also verified regression pass on `qa/m14-w3-admin-control-browser.spec.mjs` (updated step 7 to verify live `[data-team-roles-page]` replacing the final `ComingSoonPage` stub).
