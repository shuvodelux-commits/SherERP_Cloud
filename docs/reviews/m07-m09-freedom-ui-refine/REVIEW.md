# M07/M09 Freedom-Mode UI & Cash Session Controls — Visual Verification Report

- **Branch**: `feat/m07-m09-freedom-ui-cash-session-staff-windows`
- **Base `main` SHA**: `838f4c045b38681c540419e6a48275ddabf39562`
- **Built Bundle Verified**: `npm run build:hisabiq-ui` (`8247fbc4cd9b`, 147 assets) + `npm run build:hisabiq-demo` (`5603f39f8ed2`, 153 assets)
- **`/ui-refine-skill` Gate**: **Unverified** — `/ui-refine-skill` is not installed in this agent environment; completed full manual Playwright visual inspection and refinement protocol per `AGENTS.md` §1–§6.

## Playwright Viewport & State Matrix

| Screen / State | Viewports | Horizontal Overflow | Console/Page Errors | Visual Inspection Findings |
| :--- | :---: | :---: | :---: | :--- |
| **Settings → Money & accounts** (`Use cash sessions` toggle wired to `Require Cash Session`) | `1440×900`, `390×844` | `false` | `0` | Clean 2-column desktop grid, single-column mobile stack, crisp bilingual labels (`টাকা ও হিসাব`), toggle aligned cleanly with `Save changes` bar. |
| **Sales → Return History & Sales Return** (freedom-mode `returnCautions` `alertdialog` for full-due/partial-due/split-payment invoices) | `1440×900`, `390×844` | `false` | `0` | Crisp KPI cards, tab bar, status badges (`Adjust due`, `Customer credit`), zero clipping; bilingual amber caution dialog added without altering base table density. |
| **Purchases → Return History & Purchase Return Dialog** (live `Delete` button + confirmation dialog + freedom-mode amber caution banner) | `1440×900`, `390×844` | `false` | `0` | Table columns, badges (`Supplier credit`, `Cash refund`), and Actions column align cleanly at desktop and mobile breakpoints. |

## Retained Screenshots
- [`after/settings-money-1440.png`](after/settings-money-1440.png)
- [`after/settings-money-390.png`](after/settings-money-390.png)
- [`after/sales-returns-1440.png`](after/sales-returns-1440.png)
- [`after/sales-returns-390.png`](after/sales-returns-390.png)
- [`after/purchases-returns-1440.png`](after/purchases-returns-1440.png)
- [`after/purchases-returns-390.png`](after/purchases-returns-390.png)
