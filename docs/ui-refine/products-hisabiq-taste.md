# Taste & Direction — Products Workspace (`#page-products` & `#prodModal`)

- **Surface:** Owner ERP `Products` 4-tab workspace (`src/ui/hisabiq/product-table.mjs`, `src/ui/hisabiq/product-table.css`, `src/ui/hisabiq/add-product-unit-editor.mjs`, `src/ui/hisabiq/add-product-unit-editor.css`)
- **Design System Authority:** Pinned HisabIQ ink/teal tokens (`src/ui/hisabiq/hisabiq-design-system.css`): `Geist` + `Hind Siliguri`, 36px desktop controls, 44px+ mobile touch targets on workspace navigation/actions, 6px–12px radii, proportional tabular numerals, and semantic `--hds-success` / `--hds-warning` / `--hds-danger` / `--hds-primary` tokens across light and dark modes.
- **Core Goals (`/ui-refine-loop`):**
  1. Scannable inventory hierarchy — KPI summary strip (`Products`, `Stock value`, `Low stock`, `Out of stock`), compound stock figures (`1 Box 5 pcs`, `1 CT 1 Box 5 pcs`), and bilingual EN/BN product, category, and unit metadata read cleanly in under 3 seconds.
  2. Strict light & dark parity across all 4 tabs (`Product list`, `Stock lots`, `Stock history`, `Product settings`) and portal surfaces (`#hpt-row-menu`, `#hpt-modal-host`, `#prodModal`) with WCAG AA (`>= 4.5:1`) text contrast and zero light-surface bleed in dark mode.
  3. Comfortable mobile (`390px`) touch ergonomics (`>= 44px` tap targets on tabs, filter pills, column picker, row action buttons, and dialog controls), `>= 11px` Bangla legibility, and `0px` horizontal page overflow.
- **Hard Guardrails:**
  - Never alter frozen `legacy/source` files, D1 schema contracts, or API routes.
  - Keep `tests/contract/m01-hisabiq-product-table.test.mjs`, `tests/contract/m01-add-product-multi-unit.test.mjs`, `tests/m01-hisabiq-products-full-ui.test.mjs`, `qa/m01-hisabiq-product-table.spec.mjs`, `qa/m01-hisabiq-add-product-unit-editor.spec.mjs`, and `qa/m01-products-full-bilingual-e2e.spec.mjs` 100% green.
  - Preserve exact `36px` control geometry inside `#prodModal` across `320px`, `390px`, and `1440px` (`qa/m01-hisabiq-add-product-unit-editor.spec.mjs`).
