# P7 design review: the screens against I.4

P7 ends with each mocked screen next to its built one, every difference fixed or accepted in writing
(plan P7, I.6). The Canva mockups from the design sprint don't exist yet (P0.5 needed your go-ahead to
work in your Canva account), so each built screen is compared with its description in I.4 instead.
The built screens, in light and dark, are the Playwright baselines in
[`apps/web/e2e/app/visual.spec.ts-snapshots`](../../apps/web/e2e/app/visual.spec.ts-snapshots).

Three screens of I.4 belong to later phases and aren't built yet: Audit (P9), Approve on a phone (P8)
and Incident on a phone (P14).

## Screen by screen

### 1. Change review (the hero), `/app/changes/[id]`

| In I.4                                                  | Built                                                                                         | Decision                                                                                                                                                  |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Verdict card: decision, risk with its interval, reasons | Decision with icon and word, predicted import return code, top reasons, prompt-injection note | Accepted: the risk badge says "Risk not scored" until the risk model (P14). `RiskBadge` already shows a score with its interval (story `Indicators/Risk`) |
| Live agent trace                                        | Trace feed streaming over SSE; a stored review opens with a one-line trace                    | Accepted: the screen opens the stored review rather than spending an AI run on each visit (ADR-022). "Run again" streams a new one                        |
| Monaco diff with findings in the gutter                 | An accessible table diff with gutter markers by default; the Monaco view one click away       | Accepted: the table works with a screen reader and the keyboard, and Monaco (about 4 MB) loads only when asked for                                        |
| Evidence drawer                                         | Side sheet with the rule or the re-read citations and the cited lines                         | Matches. The selected finding is in the URL (`?finding=gate-0`), so evidence can be linked                                                                |
| Needs-a-human banner                                    | In the verdict card when the merge asks for a human                                           | Matches (story `Review/VerdictCard/NeedsAHuman`)                                                                                                          |
| Verified fix patches                                    | Not built                                                                                     | Accepted: fix patches arrive with the fixer in P10                                                                                                        |
| Blast-radius mini-graph                                 | React Flow graph of the objects that use the changed ones, loaded on demand                   | Matches                                                                                                                                                   |

### 2. Landing, `/`

| In I.4                            | Built                                                         | Decision                                                                                                                                          |
| --------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| One-line pitch                    | "The agentic release gate for SAP" with the three decisions   | Matches                                                                                                                                           |
| Live-demo button with role picker | "Try the live demo" plus the six personas, each with its task | Matches                                                                                                                                           |
| How-it-works diagram              | "How a review works": the six steps of a review               | Accepted as a numbered list rather than a drawn diagram: it reads in order with a screen reader. The diagram can come with the P19 landing polish |
| Eval numbers                      | "Measured, not claimed", from the published evaluation run    | Matches                                                                                                                                           |
| A 30-second product loop          | Not built                                                     | Accepted: I.7 puts the video assets in P19                                                                                                        |
| The ReleaseOwl problem map        | Not built                                                     | Accepted: P19 (landing polish)                                                                                                                    |

The page renders per request rather than being prerendered (I.5): it shows the API's live status
and the demo personas the API serves. It still meets the budgets (LCP 776 ms on mobile).

### 3. Dashboard, `/app`

| In I.4            | Built                                                                        | Decision                                                                                |
| ----------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Release readiness | "Ready for K4P?" with what's waiting, blocked and imported                   | Matches                                                                                 |
| Risk heatmap      | A findings heatmap, systems by gate check (ECharts, loaded on demand)        | Accepted: findings stand in for risk until the risk model (P14); the layout is the same |
| Recent reviews    | The latest reviews with decision and time                                    | Matches                                                                                 |
| DORA tiles        | Deployments, lead time (median and p90), change failure rate, deploys a week | Matches                                                                                 |
| Drift alerts      | Systems that drifted from their transport history                            | Matches for the demo landscape; drift detection grows in P16                            |

### 4. Changes, `/app/changes`

| In I.4                             | Built                                                                          | Decision                                                          |
| ---------------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| Virtualized table                  | 5,125 changes, virtualized; j and k move through rows                          | Matches                                                           |
| Filters and saved views            | Search, decision, stage, target, sort; in the URL; views saved in this browser | Matches. Views are kept in the browser until a views table exists |
| Risk, status and clean-core badges | Decision and stage badges; risk and clean core say they aren't scored yet      | Accepted: risk scoring comes in P14 and clean-core levels in P10  |

### 5. Release, `/app/releases/[id]`

| In I.4                       | Built                                                                   | Decision                                                                                  |
| ---------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Stage timeline               | Review, plan, approvals and deploy as stages; deploy marked "from P8"   | Accepted: stages after approval run in the release workflow (P8)                          |
| Plan graph (React Flow, ELK) | The planner's import order as a graph, with the reason for every edge   | Matches                                                                                   |
| Approvals with signatures    | The approvals the release will need, each with its signature state      | Accepted: approving and signing arrive with the workflow (P8) and passkey signatures (P9) |
| Deploy and rollback          | Present and disabled, saying they arrive with the release workflow (P8) | Accepted                                                                                  |
| Evidence download            | The evidence panel lists what the pack will hold                        | Accepted: the evidence pack v2 is P9                                                      |

### 6. Landscape, `/app/landscape`

Systems graph and drift radar, as described. Matches.

### 8. Evals, `/app/evals`

Leaderboard with confidence intervals, confusion matrices and the failure gallery, from P5. Matches.

### 9. Settings, `/app/settings`

Members and roles, API tokens, AI providers with quota meters, the data-handling mode and
integrations. Matches.

## Across the screens

| In the plan                                                                               | Decision                                                                                                                                                                                      |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I.5: Server Components read through `packages/services`; Server Actions write             | Accepted: screens read and write through the API, the same contract CI tokens use (ADR-022)                                                                                                   |
| I.5: `(marketing)` is static and prerendered                                              | Accepted for the landing page (live status and personas, above)                                                                                                                               |
| P7: "Fix v1's failing Playwright step: switch the persona to Sara before the QA approval" | There is no v1 in this repository, and approvals arrive in P8. The persona switch itself is tested: as Sara the "Run again" button disappears and the verdict stays; back as Priya it returns |
| I.6: snapshots of the 11 screens                                                          | The eight built screens and the open evidence drawer, in light and dark. Audit, Approve and Incident get theirs when they're built                                                            |
| I.6: Lighthouse CI enforces the budgets                                                   | Accepted for now: Lighthouse and Playwright run locally (`pnpm --filter @triage/web lighthouse`, `e2e`). GitHub Actions needs the ingested landscape data, which isn't in git                 |
| The back/forward cache                                                                    | Accepted: the dashboard holds an open event stream and answers `no-store`. Lighthouse lists it; it carries no score                                                                           |
| Canva mockups and the 3-person test (P0.5)                                                | Not done: both need you (your Canva account, three people)                                                                                                                                    |

## Checks

Filled in from the final runs: see the P7 entry in the [build log](../build-log.md).
