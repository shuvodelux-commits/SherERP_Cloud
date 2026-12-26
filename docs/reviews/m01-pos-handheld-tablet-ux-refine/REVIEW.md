# UI Refinement Review — Handheld Touch POS Cart + Unified Tablet & Desktop POS UX

- **Workstream:** M01 (HisabIQ Owner ERP Frontend UI — strictly UI lane; zero backend/D1/RPC/legacy changes)
- **Branch:** `feat/m01-pos-handheld-tablet-desktop-ux`
- **Base SHA:** `42e8f4c825ac52778b44cf43f4acd8466fd35790`
- **Build Artifact Digests:** `build:hisabiq-ui` (`9201d1dcdeca`, 108 assets) & `build:hisabiq-demo` (`6f775046d7a3`, 114 assets)
- **`/ui-refine-skill` Gate Status:** **Unverified** — `/ui-refine-skill` is unavailable in this agent environment. Full documented Playwright before/after screenshot capture, visual inspection, iterative fixes, and retaken verification screenshots were executed across all 5 HisabIQ reference breakpoints.

---

## Viewport & State Matrix Verified (Real Chromium Playwright)

| Viewport | Mode / Theme | Page Overflow X | Layout Columns | Empty Cart Error | Focus-to-Browse Options | Scroll Check | Page Errors |
|---|---|---|---|---|---|---|---|
| `320×760` (Phone) | Light | `0px` (`docScrollW <= 320`) | 1-col compact cart + sticky bottom pay bar | `0` | `12` (full catalog) | `0 → 180px` | `0` |
| `390×844` (Phone) | Light, Dark, Picker, Edit Sheet, Checkout Sheet | `0px` (`docScrollW <= 390`) | 1-col compact cart + sticky bottom pay bar | `0` | `12` (full catalog) | `0 → 180px` | `0` |
| `768×1024` (Tablet) | Light, Dark | `0px` (`docScrollW <= 768`) | `429px 280px` (unified 2-col split!) | `0` | `12` (full catalog) | `0 → 140px` | `0` |
| `1024×768` (Desktop Split) | Light | `0px` (`docScrollW <= 1024`) | `413px 280px` (unified 2-col split!) | `0` | `12` (full catalog) | `0 → 180px` | `0` |
| `1440×900` (Wide Desktop) | Light, Dark, Picker | `0px` (`docScrollW <= 1440`) | `777px 332px` (zero cart scrollbars: `775/775`) | `0` | `12` (full catalog) | `0 → 180px` | `0` |

---

## Visual Audit Findings (BEFORE → AFTER)

### Baseline Issues Identified from BEFORE Screenshots
1. **Spurious red validation error on empty cart (`1440-desktop-before-light.png`, `1440-desktop-before-dark.png`)**: `CheckoutPanel` showed `"Enter a positive quantity for every product. Remove unused lines."` even when the cart had `0` items.
   - **Fix**: Suppressed empty-cart `validationError` in `Pos.tsx` (`cart.lines.length === 0 ? '' : ...`).
2. **Tablet (`768px`) and Split Desktop (`1024px`) stacked Checkout below Cart (`768-tablet-before-light.png`, `1024-split-before-light.png`)**: `@container pos-screen (min-width: 1056px)` prevented side-by-side layout whenever sidebar or tablet width reduced `.pos-screen` below `1056px`.
   - **Fix**: Added unified `@container pos-screen (min-width: 680px)` (`minmax(0, 1fr) 280px`) and `min-width: 900px` (`312px`) alongside preserved `1056px` (`332px`) with sticky `CheckoutPanel`.
3. **1440px Desktop CartTable horizontal scrollbar + cramped inline Add Product input (`1440-desktop-before-light.png`)**: `min-width: calc(656px + 144px)` = `800px` overflowed `775px` desktop cart container, and `Add product` was squeezed into a ~130px column.
   - **Fix**: Tightened desktop `min-width` to `calc(608px + var(--cart-quantity-width, 144px))` (zero scrollbar at `1440px`: `775/775`) and spanned `[data-cart-add] > :nth-child(2)` across `grid-column: 2 / 6`.
4. **Focus-to-browse 8-item cap & touch-scroll tap misfire (`390-phone-before-picker.png`, `1440-desktop-before-picker.png`)**: `ProductCombobox` sliced to `.slice(0, 8)` and called `choose(p)` inside `onMouseDown`, breaking touch vertical scrolling.
   - **Fix**: Raised browse slice to `60`, added sticky catalog count + `Done` header, moved `choose(p)` to pointer-drag-guarded `onClick` (`>8px` scroll cancels tap), and skipped `updatePosition` when scrolling inside `#pos-product-list`.
5. **Phone (`320px`, `390px`) cramped 3-row cart & below-the-fold checkout (`390-phone-before-light.png`)**:
   - **Fix**: Built compact one-hand cart cards (`CartTable.tsx`), 60fps GPU `translate3d` press-and-hold (220ms) & grip-drag FLIP reorder (`useSmoothCartDrag.ts`), tap-to-edit `PosLineEditSheet.tsx` exposing full SherERP controls (Qty/Unit/Multi-unit/Tiles/Price+Cost peek/Serial/Shortage/Bundle/Up-Down/Remove), and sticky bottom thumb Pay Bar + slide-up `PosCheckoutSheet.tsx` wrapping existing `CheckoutPanel`.
6. **TopBar phone overlap (`390-phone-before-light.png`)**: `GlobalSearchBox` right padding caused overlap with `ThemePicker` icon at `390px`.
   - **Fix**: Adjusted `GlobalSearchBox` mobile wrap (`max-[420px]:order-last`) and responsive right padding (`pr-3 sm:pr-11`).

### Second-Pass Visual Refinements Caught During Initial AFTER Inspection (Fixed & Retaken)
1. **`320px` bottom pay bar truncation**: `"৳2,560"` truncated to `"৳2,..."` and `"3 items"` wrapped. Tightened `<360px` pay bar padding, button sizing, and `whitespace-nowrap` — retaken `320-phone-after-light.png` renders `"3 items"` and `"৳2,560"` completely unclipped.
2. **`ProductCombobox` sticky header 4px scroll-peek**: Scrolled list rows peeked 4px above `sticky top-0`. Changed to `sticky -top-1` with solid `bg-card` — retaken `390-phone-after-picker.png` has zero peek.
3. **Tablet (`768px`) & Split (`1024px`) Quick Items 3-column crush**: Tailwind `md:grid-cols-3` overrode `@container pos-left`. Raised specificity (`:root .pos-quick-grid { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; }`) — retaken `768-tablet-after-light.png` and `1024-split-after-light.png` show clean, readable 2-column cards.
4. **Tablet (`768px`) & Split (`1024px`) inline Add Product right-edge clip**: Spanned input extended past the narrower scroll viewport. Added `@container pos-cart (max-width: 750px)` sticky-left width bound (`max-width: calc(100cqi - 64px)`) — retaken `768-tablet-after-light.png` and `1024-split-after-light.png` display the complete dashed search box and `[F2]` badge cleanly.

---

## Attached Compact Visual Evidence

- `images/390-phone-before-light.png` → `images/390-phone-after-light.png`
- `images/320-phone-after-light.png`
- `images/390-phone-after-picker.png`
- `images/390-phone-after-edit-sheet.png`
- `images/390-phone-after-checkout-sheet.png`
- `images/390-phone-after-dark.png`
- `images/768-tablet-before-light.png` → `images/768-tablet-after-light.png`
- `images/1024-split-before-light.png` → `images/1024-split-after-light.png`
- `images/1440-desktop-before-light.png` → `images/1440-desktop-after-light.png`
