# M14-W6 Secondary Ops Modules — Playwright Visual & Hardened-CSP QA Evidence

- **Issue:** #1181 (`M14-W6`)
- **Branch:** `m14/w6-secondary-ops-modules`
- **Browser Spec:** `qa/m14-w6-secondary-ops-browser.spec.mjs`
- **Strict CSP Enforced:** `CONTROL_PAGE_CSP` (`script-src 'self'; style-src 'self'`, zero `'unsafe-inline'`)
- **Transport Invariant:** 100% POST JSON endpoints under `/api/platform/saas/ops/*` (zero URL query parameters, `Cache-Control: no-store`)

## Verified Viewports, Themes & Modules

| Screenshot | Route / Module | Viewport | Theme | Result |
|---|---|---|---|---|
| `01-tickets-1440-light.png` | `/saas/tickets` (live reply flow) | 1440×900 | Light | PASS · 0 errors · 0px overflow |
| `02-announcements-1440-light.png` | `/saas/announcements` (EN+BN notices) | 1440×900 | Light | PASS · 0 errors · 0px overflow |
| `03-knowledge-1440-dark.png` | `/saas/knowledge` (bilingual KB) | 1440×900 | Dark | PASS · 0 errors · 0px overflow |
| `04-sms-senders-1440-light.png` | `/saas/sms` (live Sender ID approve) | 1440×900 | Light | PASS · 0 errors · 0px overflow |
| `05-tickets-1440-dark.png` | `/saas/tickets` | 1440×900 | Dark | PASS · 0 errors · 0px overflow |
| `06-tickets-1024-light.png` | `/saas/tickets` | 1024×800 | Light | PASS · 0 errors · 0px overflow |
| `07-tickets-768-dark.png` | `/saas/tickets` | 768×900 | Dark | PASS · 0 errors · 0px overflow |
| `08-tickets-390-light.png` | `/saas/tickets` | 390×844 | Light | PASS · 0 errors · 0px overflow |
| `09-tickets-320-dark.png` | `/saas/tickets` | 320×700 | Dark | PASS · 0 errors · 0px overflow |

Also verified in the same Playwright run: `/saas/services` (`SVC-20261223-001`) and `/saas/data-requests` (`DREQ-20261223-001`), plus regression pass on `qa/m14-w3-admin-control-browser.spec.mjs`.
