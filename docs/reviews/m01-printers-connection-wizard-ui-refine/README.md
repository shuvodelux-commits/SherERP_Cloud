# M01/M09 Visual QA — Settings → Printers & devices, 5-Step Connection Wizard & POS Printer Status Pill (PR #1222)

- **Branch:** `feat/m01-settings-printers-connection-wizard`
- **Build SHA:** `8ca019df355112e53a4963f2e311d5c10b0ecd0b`
- **Runner:** `BILL-PC` (`/usr/bin/chromium`, Playwright via `qa/m01-printers-wizard-visual-qa.spec.mjs`)
- **Result:** `1 / 1 PASS`, `0` console/page errors, `0px` horizontal overflow across `1440×900` desktop and `390×844` mobile viewports.

## Viewport & State Matrix

| # | Screen / State | Viewport | Screenshot | Verified Checks |
|---|---|---|---|---|
| 1 | Settings → Printers & devices (empty) | 1440×900 | `01-settings-printers-empty-1440.png` | `scope: 'everyone'` accessible, `0px` horizontal overflow, POS pill hidden with 0 saved printers |
| 2 | 5-Step Wizard — Step 1 (Device & Capabilities) | 1440×900 | `02-wizard-step1-device-1440.png` | Auto-detected device class selector + live browser capability badges |
| 3 | 5-Step Wizard — Step 2 (Connection & Transport) | 1440×900 | `03-wizard-step2-connection-1440.png` | Bluetooth / Wired / System cards + recommended transport radio list |
| 4 | 5-Step Wizard — Step 3 (Paper & Options) | 1440×900 | `04-wizard-step3-paper-options-1440.png` | 58mm / 80mm / A4 cards, nickname, copies, auto-cut, cash-only drawer kick, auto-print OFF by default |
| 5 | 5-Step Wizard — Step 4 (Pair & Test Print) | 1440×900 | `05-wizard-step4-pair-test-1440.png` | OS pairing hint, popup-free bilingual test print (`0` `window.open` calls, `afterprint` cleanup), troubleshooting disclosure |
| 6 | 5-Step Wizard — Step 5 (Save & Go to POS) | 1440×900 | `06-wizard-step5-saved-1440.png` | Persisted to `hisabiq:device-printers:v1`, success confirmation + Go to POS CTA |
| 7 | Settings → Printers & devices (populated) | 1440×900 | `07-settings-printers-populated-1440.png` | Active Thermal badge, status badge, Test Print / Edit / Remove controls |
| 8 | POS Printer Status Pill (open switcher) | 1440×900 | `08-pos-printer-pill-open-1440.png` | Compact pill visible after saving printer, dropdown switcher + `/app/settings/printers` link |
| 9 | Settings → Printers & devices (populated) | 390×844 | `09-settings-printers-populated-390.png` | Clean mobile stacking, `0px` horizontal overflow, `min-h-11` coarse-pointer targets |
| 10 | POS Printer Status Pill (open switcher) | 390×844 | `10-pos-printer-pill-open-390.png` | Compact pill + switcher popover fit cleanly inside 390px viewport |
