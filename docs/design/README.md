# Design

| What                                                     | Where                                                              | State                                                           |
| -------------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------- |
| Tokens (colour, type, spacing, radius, motion)           | [`packages/ui/tokens.css`](../../packages/ui/tokens.css)           | Done; contrast-tested in both themes                            |
| Logo mark                                                | [`packages/ui/assets/logo.svg`](../../packages/ui/assets/logo.svg) | Done                                                            |
| Primitives: Button, Badge, Card, Table, StatusPill, Logo | [`packages/ui/src`](../../packages/ui/src)                         | Done, with stories                                              |
| Storybook                                                | `pnpm --filter @triage/ui storybook` (port 6040)                   | Builds; stories checked in light and dark                       |
| Canva moodboard, Brand Kit, Tokens page                  | Canva                                                              | **Not done**: needs your go-ahead to work in your Canva account |
| 11 screen mockups (plan I.4) and the hero-path prototype | Canva, exported to this folder as PNG                              | **Not done**: same reason                                       |
| 3-person test ("What does this screen tell you?")        | People                                                             | **Not done**: needs three people                                |

Decisions and reasons: [ADR-012](../adr/012-visual-design.md).

Run Storybook:

```powershell
pnpm --filter @triage/ui storybook
```
