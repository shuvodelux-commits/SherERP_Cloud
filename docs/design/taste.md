# Taste and direction

<!-- ui-refine-loop project taste and direction file for SherERP / HisabIQ UI.
Checkers and fixers read this before any rubric rule and cite rules by id (T3, S5). -->

## Direction

### /#/app/pos

- **Goal:** Complete visual polish, crisp tactile button animations, and smooth compositor-only motion across handheld (`320px`/`390px`), tablet (`768px`), split desktop (`1024px`), and wide desktop (`1440px`) POS without breaking any multi-unit, tile, serial/IMEI, shortage/negative/vendor, bundle, draft, template, or installment workflow.
- **Direction:** Same HisabIQ visual world (`docs/design-system/HISABIQ_SHERERP.md`), cleaner craft, plus responsive tactile button animations (press spring, fine-pointer hover lift, subtle icon micro-motion) and smooth sheet/accordion/row-feedback transitions (all `prefers-reduced-motion` safe; zero money count-up animations).
- **Keep:** HisabIQ teal/ink semantic tokens, light + dark parity, EN + BN copy, unified 2-column tablet/desktop split, compact handheld cart + slide-up sheets (`PosLineEditSheet`, `PosCheckoutSheet`), zero duplicated accounting logic, and all existing test contracts (`m01-wave15`, `m01-ux-wave2`, `m01-button-action-feedback`, `m01-row-flash-feedback`, `m01-ux-wave3`, `m03-branded-print`, `m05-m06-tiles`).
- **Avoid:** Raw non-token palette colors (`blue-*`, raw hex), clickable `div` without keyboard semantics (`role`/`tabIndex`/`onKeyDown`), `setTimeout` in `CheckoutPanel.tsx` or `DraftsMenu.tsx`, animating `৳` totals or calculation count-ups, CSS `transform` transitions on `[data-testid="pos-mobile-cart-row"]` while `data-dragging="true"`, and layout shifts.
- **Users:** Daily shop owners and cashiers on Android phones, tablets, and desktop POS terminals requiring high-frequency speed, clear contrast, and comfortable thumb ergonomics.
- **Reference:** `docs/design-system/HISABIQ_SHERERP.md` and `frontend/hisabiq-ui/src/motion/buttonFeedback.css` + `frontend/hisabiq-ui/src/motion/sababMotion.ts`.

## Taste rules

| id | Rule |
|---|---|
| T1 | **Stay in the visual world.** Tokens, fonts, radii and shared components stay unless Direction names them. Refinement, not redesign. |
| T2 | **The primary task leads.** The first thing the eye lands on is what the visitor came for: the key figure, the main action, the content. |
| T3 | **One color per meaning, from tokens.** Two shades for one meaning is a bug, and so is a raw value next to a token. Color marks meaning, not decoration. |
| T4 | **One spacing scale, one type scale.** Every gap and size comes from the repo's scale. Related things sit closer than unrelated things. |
| T5 | **Aligned edges.** Content reads along a left edge. Labels, figures and actions line up across rows and sections. |
| T6 | **Both themes are real.** Dark mode gets the same hierarchy and contrast as light. Nothing disappears, glows or turns muddy. |
| T7 | **Both widths are real.** At 390 nothing clips, scrolls sideways or shrinks below a 24px tap target. Tables scroll or collapse inside themselves. |
| T8 | **Cut before you add.** Remove duplicate actions, redundant copy and decorative chrome before adding a section, a color or an animation. |
| T9 | **Honest copy.** Labels say what things do. Errors say what failed and how to fix it. Claims match the product. |
| T10 | **Reuse, then extend.** Use the repo's shared components and extend them by prop. A one-off copy is a problem even when it looks good. |

## Slop tells

Check every screenshot for these. Each hit is a problem citing the tell and the rule it breaks.

- **S1** A grid of equal tiles, each with an icon on top, a bold title and two lines of filler. (T2, T8)
- **S2** Gradient text, glow, shimmer or pulse rings used as decoration. (T3)
- **S3** Icon-in-a-tile section headers, or emoji as icons. (T8)
- **S4** Pastel washes, tinted banners and badges on everything. (T3, T8)
- **S5** Everything centered, with no edge to read along. (T5)
- **S6** Decorative backgrounds (blobs, mesh gradients) competing with the task. (T2)
- **S7** Fake-precise stats or unverifiable claims. (T9)
- **S8** Oversized padding and type on a working app page. (T4)
- **S9** Repeated chrome: two headers, a card inside a card, two CTAs saying the same thing. (T8)
- **S10** Dark mode as inverted light mode: pure-black surfaces, unreadable gray text, colors that lose meaning. (T6)
