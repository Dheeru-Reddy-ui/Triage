# ADR-012: Visual design system

- Status: accepted
- Date: 2026-12-15
- Plan reference: I.3 step 9 calls this "ADR-011 (visual design)". ADR-011 was already taken by the
  toolchain record, so the visual design is ADR-012.

## Context

TRiage has to look like a calm, dense developer tool, work in light and dark, and never rely on colour
alone to show a decision (plan I.1). The plan runs the design sprint in Canva and keeps the component
library in code.

## Decision

- **Tokens live in code first.** `packages/ui/tokens.css` is the source of truth. Every colour is one
  `light-dark()` declaration, so the light and dark values sit on the same line and can't drift apart.
  Tailwind v4 `@theme` maps them to utilities (`bg-surface`, `text-ink-muted`, `bg-block-soft`, ...).
  The default Tailwind palette, type scale, radii and shadows are removed, so screens can only use
  tokens.
- **Palette:** a cool grey scale, one indigo accent (`#4338ca` light, `#a5b4fc` dark) and three status
  colours: pass (green), warn (amber), block (red), each with text, soft, solid and on-solid values.
- **Contrast is a test.** `packages/ui/test/contrast.test.ts` checks 36 text, control and focus pairs per
  theme against WCAG 2.2 AA (4.5:1 for text, 3:1 for focus rings, control borders and status fills).
  The lowest text pair is 5.0:1.
- **Type:** Inter for the interface, Roboto Mono for code, both self-hosted through Fontsource. Scale
  12/14/16/20/24/32, a 4-point spacing grid, 8 px default radius.
- **Status:** `StatusPill` always shows an icon, a word and a colour, and says "needs a human" in words.
- **Logo:** a gate with a check, drawn as plain SVG geometry (`packages/ui/assets/logo.svg`). No owl.
- **Motion:** one reveal animation; everything is switched off under `prefers-reduced-motion`.
- **Theme switching:** the OS setting by default; `data-theme="light"` or `"dark"` on any ancestor
  overrides it.

## Consequences

- Canva mockups have to copy the token values from the Tokens story (or `tokens.css`). The free Brand Kit
  holds only accent, ink and surface; the rest goes on a Tokens page (plan I.2).
- `light-dark()` needs Chrome 123, Firefox 120 or Safari 17.5. Older browsers fall back to the light
  values only if a fallback is added; none is, because the audience uses current browsers.
