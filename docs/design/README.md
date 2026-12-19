# Design

| What                                                                                                            | Where                                                                                                                            | State                                                                              |
| --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Tokens (colour, type, spacing, radius, motion)                                                                  | [`packages/ui/tokens.css`](../../packages/ui/tokens.css)                                                                         | Done; contrast-tested in both themes                                               |
| Logo mark                                                                                                       | [`packages/ui/assets/logo.svg`](../../packages/ui/assets/logo.svg)                                                               | Done                                                                               |
| Primitives: Button, Badge, Card, Table, StatusPill, Logo                                                        | [`packages/ui/src`](../../packages/ui/src)                                                                                       | Done, with stories                                                                 |
| TRiage components: verdict, trace, findings, evidence drawer, diff, risk, clean core, quota, signatures, graphs | [`packages/ui/src`](../../packages/ui/src)                                                                                       | Done (P7), a story for every state                                                 |
| Storybook                                                                                                       | `pnpm --filter @triage/ui storybook` (port 6040)                                                                                 | 46 stories; axe passes on each in light and dark                                   |
| Canva moodboard, Brand Kit, Tokens page                                                                         | Canva                                                                                                                            | **Not done**: needs your go-ahead to work in your Canva account                    |
| 11 screen mockups (plan I.4) and the hero-path prototype                                                        | Canva, exported to this folder as PNG                                                                                            | **Not done**: same reason                                                          |
| 3-person test ("What does this screen tell you?")                                                               | People                                                                                                                           | **Not done**: needs three people                                                   |
| Built screens against I.4                                                                                       | [`p7-review.md`](p7-review.md), [`p8-review.md`](p8-review.md), [`p9-review.md`](p9-review.md), [`p10-review.md`](p10-review.md) | Done (P7 to P10): every difference fixed or accepted                               |
| Screen snapshots, light and dark                                                                                | [`apps/web/e2e/app/visual.spec.ts-snapshots`](../../apps/web/e2e/app/visual.spec.ts-snapshots)                                   | 8 built screens, the open evidence drawer, the audit copilot and the policy editor |

Decisions and reasons: [ADR-012](../adr/012-visual-design.md), and for the web app [ADR-022](../adr/022-web-app-v2.md).

Run Storybook:

```powershell
pnpm --filter @triage/ui storybook
```
