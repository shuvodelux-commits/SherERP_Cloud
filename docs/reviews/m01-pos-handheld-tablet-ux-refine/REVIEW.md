# UI Refinement Review — Handheld Touch POS Cart + Unified Tablet & Desktop POS UX

> **Degraded Scoring Mode Notice (verbatim):**
> `Impeccable NOT FOUND: the loop will use the built-in rubric (references/rubric.md). Scores are not Impeccable scores. Install the impeccable skill under .claude/skills or .agents/skills, or set refine.impeccable.`

- **Workstream:** M01 (HisabIQ Owner ERP Frontend UI — strictly UI lane; zero backend/D1/RPC/legacy changes)
- **Branch:** `feat/m01-pos-handheld-tablet-desktop-ux`
- **Base SHA:** `42e8f4c825ac52778b44cf43f4acd8466fd35790`
- **Head Implementation SHA:** `b99f6d5` (`taste.md`: `6ced69c` → Round 1: `31d0c65` → Round 2: `bf23bff` → Pre-Finish polish: `b99f6d5`)
- **Build Artifact Digests:** `build:hisabiq-ui` (`f5138e4a87f0`, 108 assets) & `build:hisabiq-demo` (`23ebff79f218`, 114 assets)
- **Integrity Checks:** `verify:source` (`84/84` verified), `docs:check` (`OK`), `35/35` unit/contract tests pass, `3/3` Playwright E2E tests pass (`0` page errors)
- **Taste & Direction Contract:** `docs/design/taste.md`
- **`/ui-refine-loop` Gate Status:** Completed in **built-in rubric fallback mode** (`references/rubric.md`) with strictly isolated Design Reviewer & Mechanical Detector passes + independent Finish Reviewer verdict (`ready for review`). Impeccable scores are **not** claimed.

---

## `/ui-refine-loop` Score Ledger (Built-in Rubric, NOT Impeccable)

```text
C1 · visual 22/40 (design 11/20 · audit 11/20 · detector 50) · baseline · P0×0 P1×4 P2×3 P3×1 · committed 31d0c65 [harden → animate → clarify → polish]
  fixed (R1): POS-D2, POS-D4 (initial), POS-D6, M3 (scrim/teal polarity) · open for R2: POS-D1 (overlapping scroll cue), POS-D3 (320px toolbar wrap), detector P1 findings
C2 · visual 24/40 (design 13/20 · audit 11/20 · detector 74*) · better · P0×0 P1×5 P2×4 P3×1 · committed bf23bff [harden → layout → typeset → polish]
  fixed (R2): pos-feedback-dark-contrast, pos-line-sheet-focus-steal, pos-mobile-row-nested-buttons, pos-dark-polarity-and-raw-colors, pos-button-type-and-escape-targets, pos-delete-track-overflow, POS-D1, POS-D3, pos-cart-column-balance, pos-checkout-tablet-truncation, pos-dark-shadow-inversion, pos-amount-words-bn-legibility
C3 · visual 27/40 (design 14/20 · audit 13/20 · detector 40) · better · P0×0 P1×0 P2×3 P3×4 · pre-finish polish b99f6d5 [layout → harden → polish]
  applied (b99f6d5): 1440×900 fold clearance (checkout bottom 881px / 19px margin), min-h-6 mobile row tap targets (>=24px), PosLineEditSheet teal-50/teal-800 total badge (>8:1 contrast) + optical ৳ scale
```

*\*C2's stricter mechanical detector expanded scope to flag 17 implicit-submit `<Button>` instances and 29 arbitrary micro-type utilities (`10px`/`10.5px`/`12.5px`/`13.5px`). All P0/P1 findings and targeted micro-type/button-type items were resolved by C3 (`detector 40`, `P0×0 P1×0`).*

---

## Fresh Finish Reviewer Verdict (`finish-reviewer-brief.md`)

- **Disposition:** **`ready for review`**
- **Regressions vs Round-0:** **`0`** (`[]`)

| Claim ID | Severity | Grade | Evidence (Pixels / Source) |
|---|---|---|---|
| `POS-D1` | P1 | `fixed` | `768-tablet-round-final-light/dark.png` & `1024-split-round-final-light/dark.png` render `'Scroll table right for Price & Total →'` in a dedicated `border-t` footer below row 4 with zero overlap (`CartTable.tsx:897-907`), hidden at `1440px` (`cartScrollW 775 === cartClientW 775`). |
| `POS-D2` | P1 | `fixed` | `motion/buttonFeedback.css:85-189` defines compositor-only press/stepper/quick-card/quick-plus/CTA-arrow/row-added-bg/badge-pop primitives wired across `Pos.tsx`, `CartTable.tsx`, `CheckoutPanel.tsx`, `PosCheckoutSheet.tsx`, `PosLineEditSheet.tsx`, and `ProductCombobox.tsx`, with `prefers-reduced-motion` guards (`buttonFeedback.css:227-254`). |
| `POS-D3` | P1 | `fixed` | `320-phone-round-final-light/dark.png` keep Settings, Templates `0`, and Drafts `0` on one row (`index.css:699-705`) with untruncated placeholder `'Add product... name or SKU'` (`ProductCombobox.tsx:379`); all final shots show 2-line Quick Item titles (`Pos.tsx:1107`) and `'Change'` label (`CheckoutPanel.tsx:379`). |
| `POS-D4` / `pos-mobile-row-nested-buttons` | P1 | `fixed` | `CartTable.tsx:330-403` renders `pos-mobile-cart-row` as a `div` with sibling semantic buttons (`pos-drag-handle` `h-8`, `pos-mobile-row-edit` `min-h-6` `24px` with `aria-label` + `focus-visible:ring-2`, subtitle `min-h-6` `24px`, stepper `28px`) and zero nesting; `useSmoothCartDrag.ts:259-264` permits hold-drag only on `button[data-hold-drag-ok]`. |
| `POS-D6` | P2 | `fixed` | `1440-desktop-round-final-light/dark.png` omit row-4 orphaned `'Total'` (`index.css:1008`); `390-phone-round-final-checkout-sheet-light/dark.png` remove duplicate `INV-000242` subheader; `F2`/`F9` badges hidden on phone widths (`hidden sm:block` / `hidden sm:inline-block`). |
| `M3` / `pos-dark-polarity-and-raw-colors` / `pos-feedback-dark-contrast` | P1 | `fixed` | `390-phone-round-final-edit-sheet-dark.png` replaces Round-0's muddy light fog scrim with `--scrim-bg` (`rgb(0 0 0 / 0.6)`) and high-contrast `bg-teal-50 text-teal-800` badge (`8.40:1` light / `8.48:1` dark); `--shadow-rgb` replaces raw shadows; `buttonFeedback.css` uses `var(--inverse-foreground)` (`6.27:1` success, `6.03:1` danger); semantic `info` tokens replace `blue-*`. |
| `pos-line-sheet-focus-steal` | P1 | `fixed` | `CartTable.tsx:161` stabilizes `handleCloseEditSheet` via `useCallback`; `PosLineEditSheet.tsx:111-167` & `PosCheckoutSheet.tsx:35-85` store callbacks in refs (`onCloseRef` / `onOpenChangeRef`) and key focus-trap/scroll-lock effects strictly on `[isOpen]` / `[open]`. |
| `pos-cart-column-balance` & `pos-delete-track-overflow` | P2 | `fixed` | `1440-desktop-round-final-light/dark.png` render all three product names completely untruncated (`cartScrollW 775 === cartClientW 775`); `CartTable.tsx` & `index.css` use `minmax(180px, 1fr)` and `32px` delete tracks (`size-8`), and `CheckoutPanel.tsx` uses a `36px` delete track (`size-9`). |
| `pos-checkout-tablet-truncation` & `pos-cta-below-fold` | P2 | `fixed` | `768-tablet-round-final-light/dark.png` & `1024-split-round-final-light/dark.png` stack `'Cash counter'` full-width below `'Cash'` with zero truncation (`index.css:279-291`); `1440-desktop-round-final-light/dark.png` fit `'Preview sale ৳2,560'` cleanly above the `900px` fold (`y 164 + h 717 = 881px`, `19px` clearance). |
| `pos-amount-words-bn-legibility` & `pos-edit-sheet-field-polish` | P2/P3 | `fixed` | Final shots show crisper `11.5px` Bangla amount-in-words (`AmountInWordsDisplay.tsx:38,60`); `390-phone-round-final-edit-sheet-light/dark.png` show `'pcs (Fixed unit)'`, optically scaled `৳` prefix (`text-base font-medium leading-none`), and clean grabber spacing (`pt-2.5 pb-1.5`). |

---

## POS Tactile Animation & Motion Inventory

All motion is **compositor-only** (`transform`, `opacity`, or background-tint highlights), uses shared `sababDuration`/`sababEase` tokens, includes **zero `৳` money count-up animations**, keeps **zero CSS `transform` transitions** during active mobile drag (`data-dragging="true"`), and is fully disabled under `@media (prefers-reduced-motion: reduce)` and Framer Motion `useReducedMotion()`:

- **`.hisabiq-pos-pressable`** — crisp `scale(0.97)` tap press + fine-pointer hover `translateY(-1px)` (`buttonFeedback.css`)
- **`.hisabiq-pos-stepper-btn`** — responsive `scale(0.9)` spring feedback on `−`/`+` qty buttons
- **`.hisabiq-pos-quick-card` & `.hisabiq-pos-quick-plus`** — tactile press `scale(0.985)` + fine-pointer card lift & `<Plus>` `rotate(90deg) scale(1.1)`
- **`.hisabiq-pos-cta-arrow`** — `translateX(2px/3px)` micro-slide on `Customer & Pay →`
- **`[data-pos-just-added="true"]`** — soft teal background wash on newly added cart rows (zero positional travel, never interferes with drag)
- **`.hisabiq-pos-badge-pop`** — subtle spring pop keyed on `lineCount` (never on money figures)
- **`AnimatePresence` accordions & sheets** — `CheckoutPanel` `Invoice customer details`, `PosLineEditSheet`, `PosCheckoutSheet`, and `ProductCombobox` dropdown driven by `sababDuration`/`sababEase`
- **Action button feedback** — `buttonFeedback.css` `working`/`success`/`error`/`returning` using `var(--inverse-foreground)` (`>=6:1` dark & light contrast)

---

## Viewport & State Matrix Verified (Real Chromium Playwright — `round-final`)

| Viewport | Mode / Theme | Page Overflow X | Layout Columns | Cart `scrollW/clientW` | Empty Cart Error | Focus-to-Browse | Checkout Bottom | Page Errors |
|---|---|---|---|---|---|---|---|---|
| `320×760` (Phone) | Light, Dark | `0px` (`docScrollW 305`) | `281px` (1-col + sticky pay bar) | `279/279` | `0` | full catalog | sticky bar | `0` |
| `390×844` (Phone) | Light, Dark, Picker (L/D), Edit Sheet (L/D), Checkout Sheet (L/D) | `0px` (`docScrollW 375`) | `351px` (1-col + sticky pay bar) | `349/349` | `0` | `12` | sticky bar | `0` |
| `768×1024` (Tablet) | Light, Dark | `0px` (`docScrollW 753`) | `429px 280px` (unified 2-col split) | `752/427` (footer scroll cue) | `0` | `12` | `1034px` (sticky) | `0` |
| `1024×768` (Desktop Split) | Light, Dark | `0px` (`docScrollW 1009`) | `413px 280px` (unified 2-col split) | `752/411` (footer scroll cue) | `0` | `12` | `989px` (sticky) | `0` |
| `1440×900` (Wide Desktop) | Light, Dark, Picker (L) | `0px` (`docScrollW 1425`) | `777px 332px` (zero scrollbar) | `775/775` | `0` | `12` | `881px` (`19px` clear) | `0` |

### Remaining Non-Blocking Notes (P3 / Out-of-POS-Scope)
- `tailwind.config.js` global `shadow-card`/`shadow-pop` still use `rgba(11,26,44,...)` outside POS scope; left untouched to keep PR #1225 strictly scoped.
- Existing `tests/m01-row-flash-feedback.test.mjs` contract preserves `rgba(22, 163, 74, 0.18)` inside `@keyframes hisabiq-row-flash-success`.
- Optional follow-up: extract shared `useSheetDialogFocus` hook between `PosLineEditSheet.tsx` and `PosCheckoutSheet.tsx`, and normalize remaining non-POS `AmountInWordsDisplay.tsx` variants (`default`/`inverse`/`receipt`).

---

## Attached Compact Visual Evidence (`images/`)

- `images/320-phone-after-light.png` (single-row toolbar, unclipped placeholder & pay bar)
- `images/390-phone-before-light.png` → `images/390-phone-after-light.png` & `images/390-phone-after-dark.png`
- `images/390-phone-after-picker.png` (full scrollable catalog, sticky header, zero `F2`)
- `images/390-phone-after-edit-sheet.png` & `images/390-phone-after-edit-sheet-dark.png` (dark scrim, high-contrast `৳360` badge, fixed-unit readout, optical `৳`)
- `images/390-phone-after-checkout-sheet.png` & `images/390-phone-after-checkout-sheet-dark.png` (deduplicated header, crisp BN words, zero `F9`)
- `images/768-tablet-before-light.png` → `images/768-tablet-after-light.png` (non-overlapping scroll footer, stacked `Cash counter`)
- `images/1024-split-before-light.png` → `images/1024-split-after-light.png`
- `images/1440-desktop-before-light.png` → `images/1440-desktop-after-light.png` & `images/1440-desktop-after-dark.png` (full product titles, zero scrollbar, `Preview sale` 19px above fold)

---

## Follow-up Refinement — 2-Tab Handheld POS, Photo-4 Docked Tabbed Line Editor & Tile Validation Fix (`feat/m01-pos-tabbed-ux-tile-fix`)

> **Owner Sign-Off Constraint:** Existing Payment UI/UX in `CheckoutPanel.tsx` (`FormSelect` method/account rows, split-payment controls, `Remaining`, `Exact`, quick-cash buttons, `[data-pos-summary-strip]`, Customer Credit hint) was kept **100% untouched** (`git diff` confirmed zero lines modified inside the payment section).
>
> **UI Refinement Note:** Visual inspection was executed directly against real headless Chromium Playwright screenshots across `320`, `390`, `768`, `1024`, and `1440` (Light & Dark); Impeccable plugin is not installed in this environment, so Impeccable scores are **not** claimed.

### Root Causes Fixed
1. **False Tile Validation Warning (`posCheckoutValidation.ts`)**: `validatePosCheckout` previously checked `productUnitFactor(line.product, line.unit)` for tile products priced in `Sqft`/`Box`, returning `0` and triggering a false `"Enter a positive quantity..."` alert on valid tile carts. Added `findFirstPosCheckoutProblem()` checking `tileSnapshot` / `computeTileLine` first (returning `null` for valid `Sqft`/`Box`/`Pcs` lines) and pinpointing the offending `lineKey` + `tab` (`'price' | 'unit' | 'serial'`).
2. **Tile Duplicate Merge & Price Clobber (`usePosCart.ts`)**: `addProduct` now merges duplicate tile lines and recomputes `tileRequest`/`tileSnapshot`; `updateLine` derives tile `Sqft`/`Box`/`Pcs` rates via `deriveTileUnitPrice` and guards `resolveLotSalePrice` with `!l.product.tileSpec?.enabled`.
3. **Tile Floating Popover Overlap (`TileQuantityControl.tsx`)**: Added `inlineOptions?: boolean` so the docked Line Editor renders `Input mode`, `Wastage`, and `Rounding` inline with zero floating popover overlap over fields.
4. **Hung `<AnimatePresence>` Exit Overlay (`PosLineEditSheet.tsx`)**: Switching tabs inside the docked sheet and pressing `Escape` left the scrim overlay mounted over the screen due to descendant `motion`/layoutId elements blocking `AnimatePresence` exit completion. Replaced with deterministic `activeLine = line ?? renderedLine` + `sababDurationMs.modalExit` unmount timer with `pointerEvents: 'none'` immediately on close (verified in E2E Test 2: tab-switch → `Escape` → immediate `Customer & Pay` click).

### UX Enhancements Delivered
- **2-Tab Handheld Workspace (`Pos.tsx`, `PosCheckoutSheet.tsx`)**: Sticky `Cart (N)` | `Customer & Pay` tab bar at `<768px` preserves customer/payment/discount state when switching back to add items; sticky bottom Pay Bar hides on Checkout tab and exposes a clickable warning pill (`pos-mobile-warning-btn`) jumping to the exact row & editor tab.
- **Photo-4 Docked Tabbed Line Editor (`PosLineEditSheet.tsx`)**: Compact `max-h-[64dvh]` sheet with `↑`/`↓`/`🗑`/`×` header icons and `Price & Qty` | `Unit / Tile` | `Serial & Stock` tabs (with amber dot when action is needed).
- **Always-Visible Edit Tab Steppers & Hover Mouse-Wheel (`NumericInput.tsx`, `index.css`, `CompoundQuantityInput.tsx`, `MultiUnitQuantityInput.tsx`, `TileQuantityControl.tsx`)**: Added `alwaysShowStepper` and `wheelOnHover` (`data-always-stepper="true"`, non-passive native `wheel` listener on wrapper).
- **Inline Bottom Search + Keyboard `Enter` Loop + Editable Mobile Qty (`CartTable.tsx`, `ProductCombobox.tsx`, `Pos.tsx`)**: Idle `Enter` focuses bottom search → `ArrowDown` + `Enter` selects (`viaKeyboard: true`) → auto-focuses Qty input (including editable `pos-mobile-qty-input` on phone) → `Enter` advances through multi-unit fields back to bottom search.
- **`+ New` Product Trigger (`Pos.tsx`)**: Teal-outline header button + search dropdown `onCreate` reusing full `AddProductDialog` (`persistSherErpProductCreate` live + `createPreviewProduct` + auto-add to cart).
- **Single KISS `Draft` Button (`CheckoutPanel.tsx`)**: One outline `Draft` button (`pos-save-draft-btn`) placed directly beside `Preview sale` with zero duplicate Hold button and zero `setTimeout(`.

### Visual Inspection Findings & Fixes (Real Playwright Screenshots)
| Shot | Finding | Fix Applied | Re-verified |
|---|---|---|---|
| `390-phone-edit-tile-light.png` | `Escape` after tab-switch hung overlay scrim; `Wastage %` `h-7` cramped steppers; `Price / Sqft` (`h-9`) misaligned with `AppSelect` (`h-10`) | Deterministic `activeLine` + `sababDurationMs.modalExit` exit (`pointerEvents: 'none'`); bumped Wastage chips & box to `h-8` / `w-14`; aligned `Price / Sqft` & fixed-unit pill to `h-10` | Clean unmount & aligned rows in `390-phone-edit-tile-light/dark.png` |
| `390-phone-edit-price-light.png` | Tile summary button wrapped `16.00 Sqft · 1 Box 0 Pcs` onto 2 lines | Formatted with `formatTilePackLabel` (`16.00 Sqft · 1 Box`) | Single crisp line verified |
| `390-phone-cart-light.png` | `Drafts 0` wrapped to row 2 on 390px phone | Widened compact header action breakpoint to `max-width: 639px` in `index.css` | All 4 controls fit 1 crisp row at `390px` |
| `1440-desktop-light/dark.png` | Tile joined `Price` column clipped `৳88`/`৳68` to 1 digit and pushed `Total` past right edge | Added balanced `746px` Tile grid rule (`:has([data-tile-qty-control])`) in `index.css`, narrowed unit select `66px → 56px`, tightened `Draft` + `Preview sale` row (`2xl:inline-block` on `F9`) | Full `৳ 88` / `৳ 68` / `৳1,408` / `৳816` / `৳11,500` + single-line `Draft` & `Preview sale ৳13,724` visible with zero scrollbar |

### Follow-up Verified Screenshot Set (`docs/reviews/m01-pos-handheld-tablet-ux-refine/`)
- `320-phone-cart-light.png` (`overflowX -15` / `0px`, `0` errors)
- `390-phone-cart-light.png` (`0` warnings, single-row header, 2-tab bar, inline bottom search)
- `390-phone-edit-tile-light.png` & `390-phone-edit-tile-dark.png` (inline Tile options, always-visible `▲/▼` steppers, aligned `h-10` price/unit row)
- `390-phone-checkout-tab-light.png` & `390-phone-checkout-tab-dark.png` (2-tab checkout, untouched Payment UI, zero false warning)
- `768-tablet-light.png`, `1024-split-light.png`, `1440-desktop-light.png`, `1440-desktop-dark.png`

---

## Round 2 Refinement — 2-Line Info-Rich Mobile Cart, Unified Hold & Rearrange, HisabIQ Underline Tabs, Compact 2-Row Sale Complete Modal & A4 Print Fix (`feat/m01-pos-cart-rich-drag-tabs-a4-print`)

> **Owner Sign-Off Constraints:**
> - `CheckoutPanel.tsx` Payment UI/UX stayed **100% untouched** (`git diff` empty).
> - `documents/profile.ts` (`invoicePageCss`) stayed **100% untouched** (`git diff` empty).
> - **UI Refinement Note:** Verified via real headless Chromium Playwright screenshots across `320`, `390`, `768`, `1024`, `1440` (Light & Dark) plus isolated A4 print preview; external Impeccable plugin is not installed in this environment, so Impeccable scores are **not** claimed.

### Changes Delivered
- **2-Line Info-Rich Mobile Cart (`CartTable.tsx`)**: Removed `min-h-6` dead vertical gap and omitted Bangla product names on phone rows (`rowHeight: 68px`), displaying semantic live stock pill (`data-pos-mobile-stock=""`) + unit rate & tile/category metadata beside compact qty controls.
- **Unified Hold & Rearrange (`useSmoothCartDrag.ts`, `CartTable.tsx`)**: Replaced desktop `<Reorder.Group>` / `SortableCartRow` with the same bounded, snappy `useSmoothCartDrag` engine (`minDy`/`maxDy` clamping, `scale(1.006)`, `0.65`/`0.35` swap threshold, sibling opacity softening `0.84`) and inset teal ring highlight (`ring-2 ring-inset ring-teal-500`) across mobile, tablet, and desktop.
- **HisabIQ 2px Sliding Underline Tabs (`Pos.tsx`, `PosLineEditSheet.tsx`)**: Switched BOTH the main handheld `Cart` / `Customer & Pay` bar and `PosLineEditSheet` tabs to `MotionTabList` + `MotionTabIndicator` (`2px` teal underline measured in Playwright).
- **Compact 2-Row Sale Complete Modal + Scaled A4 Preview (`Pos.tsx`, `ScaledDocumentPreview.tsx`)**: Added `ResizeObserver`-based proportional `ScaledDocumentPreview` (zero horizontal clipping on phone) and rearranged footer into Row 1 `[Print (A4)] [80mm] [58mm]` + Row 2 `[+ New sale] [↩ Return] [SMS]`.
- **A4 Invoice Print PDF Fixes (`ReceiptPreview.tsx`, `documents/InvoiceDocument.tsx`, `settings/magic/invoice/InvoiceDocument.tsx`, `printReceipt.tsx`)**: Populated `dateTime` fallback (`currentReceiptDateTime`), full `100%` width in `printMode`, crisp brand header divider, `<colgroup>` + `data-invoice-col` `whitespace-nowrap` numeric columns, `break-inside-avoid` rows/totals/signatures, single-line `min-w-[200px] whitespace-nowrap` signatures, and removed `overflow-wrap:anywhere` from shared A4/Pad print CSS (kept inside `buildThermalInkCss` for 58mm/80mm only).
- **ProductCombobox Narrow-Phone Safety (`ProductCombobox.tsx`)**: Added `max-w-[46%] shrink-0` and `truncate` on right price/stock column.

### Visual Inspection Findings & Fixes (Real Playwright Screenshots)
| Shot | Finding | Fix Applied | Re-verified |
|---|---|---|---|
| `r2-08-phone-320-light-cart.png` | Long stock pill (`Stock: 80 Box · 1280.00 Sqft`) collided slightly with `1 Box` button at `320px` | Changed `data-pos-mobile-row-meta` to `flex-col items-start overflow-hidden` + `max-w-full truncate` on stock pill and detail line | Clean truncation with zero overlap in `r2-08-phone-320-light-cart.png` |
| `r2-04-phone-390-light-sale-complete-modal.png` | `Paid · Cash (Cash counter)` split `৳` across 2 lines in `595px` A4 preview totals | Added `min-w-0` to label and `shrink-0 whitespace-nowrap` to value inside `InvoiceDocument.tsx` `Row()` | Single-line `৳ 13,724.00` / `৳ 2,224.00` verified |
| `r2-04` / `r2-07` (`390px` Sale Complete) | `Payment Receipt SMS` wrapped onto an orphan 3rd footer row | Shortened visible label to `SMS` (preserving full `aria-label` & `title`) and tightened `min-w-[90px] flex-1 px-2.5` on `New sale` / `Return` | Strictly 2 crisp footer rows in Light & Dark |

### Build & Test Verification
- **Unit/Contract:** `69/69` passing across 10 suites (including `m01-pos-handheld-tablet-ux`, `m01-thermal-print-css`, `m03-hisabiq-branded-print-engine`, `m01-sms-alerts-reminders-ui`, `hisabiq-design-system`).
- **Builds & Guards:** `build:hisabiq-ui` (`e13938b6031e`, 108 assets), `build:hisabiq-demo` (`8fb1fcfad323`, 114 assets), `verify:source` (`84/84`), `docs:check` OK.
- **Playwright E2E:** `6/6` passing (`qa/m01-pos-handheld-tablet-ux.spec.mjs`).

### Attached Round 2 Screenshots (`docs/reviews/m01-pos-handheld-tablet-ux-refine/`)
- `r2-01-phone-390-light-cart-tabs.png`, `r2-06-phone-390-dark-cart-tabs.png`, `r2-08-phone-320-light-cart.png`
- `r2-02-phone-390-light-edit-sheet-tabs.png`, `r2-03-phone-390-light-drag-active.png`
- `r2-04-phone-390-light-sale-complete-modal.png`, `r2-05-a4-invoice-print-preview.png`
- `r2-11-desktop-1440-light-drag-active.png`
