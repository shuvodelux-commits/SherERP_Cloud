# Taste & Direction — Parties & Ledger (`#page-hisabiqParties`)

- **Surface:** Owner ERP `Parties & Ledger` (`src/ui/hisabiq/party-workspace.mjs`, `src/ui/hisabiq/party-workspace.css`)
- **Design System Authority:** Pinned HisabIQ ink/teal tokens (`src/ui/hisabiq/hisabiq-design-system.css`, ADR-008): `Geist` + `Hind Siliguri`, 36px desktop controls, 44px+ mobile touch targets, 6px–12px radii, proportional tabular legibility (no monospace digits), crisp semantic green/red gross Receivable/Payable indicators.
- **Core Goals (from Wave 1 Grill):**
  1. Calm, scannable executive accounting hierarchy — directory summary, selected party identity, gross non-netting balance cards, and chronological ledger must read cleanly in under 3 seconds.
  2. Bilingual EN/BN balance without visual noise or awkward wrapping (`Hind Siliguri` paired with `Geist`).
  3. Zero dark-mode surface mismatches, WCAG AA contrast across light & dark (`1440px` and `390px`), zero horizontal overflow, clean modal/drawer ergonomics, and crisp status/connection chrome.
- **Hard Guardrails:**
  - Never alter ADR-007 gross non-netting rules, source IDs, or API endpoints.
  - Keep all `m01-hisabiq-party-workspace.test.mjs`, `m01-party-annotated-reference.test.mjs`, `m01-hisabiq-party-browser.spec.mjs`, and `m01-parties-unified-full-browser.spec.mjs` contracts green.
  - Preserve exact `768px` and `1024px` breakpoints, `340px`/`380px` directory tokens, `88dvh`, and `prefers-reduced-motion`.
