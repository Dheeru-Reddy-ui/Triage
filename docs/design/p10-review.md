# P10 design review: clean core on the change, the changes list and its own screen

P10 adds the clean-core advisor (M9). I.4 has no clean-core screen of its own: it asks for
"clean-core badges" on the changes list (screen 4) and "verified fix patches" on the change review
(screen 1), and says module screens reuse those layouts. As in [P9](p9-review.md), there are no Canva
mockups, so each screen is compared with I.4, P10 and M9 ("Level A to D for each object, transport
and package · successor APIs · fix patches that are checked first · SARIF export · trend over
time"). The built screens are the Playwright baselines `clean-core-*.png`, `change-*.png` and
`changes-*.png` in [`apps/web/e2e/app/visual.spec.ts-snapshots`](../../apps/web/e2e/app/visual.spec.ts-snapshots),
the flows in [`e2e/app/clean-core.spec.ts`](../../apps/web/e2e/app/clean-core.spec.ts), and axe on the
new screen in light and dark ([`e2e/app/screens.spec.ts`](../../apps/web/e2e/app/screens.spec.ts)).

### 1. Change review, `/app/changes/[id]`

| In I.4, P10 or M9                 | Built                                                                                                                                                                                         | Decision                                                                                                                      |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Clean-core level of the transport | The header's badge: "Clean core C", or "Not rated" with why (no SAP object used, the repository not loaded)                                                                                   | Matches. The badge says its level in words to screen readers ("Clean core level C: internal SAP objects")                     |
| Level per object, successor APIs  | "Clean core": per object, its level before and after the change ("v1 Level A → v2 Level C"), then the uses below A, worst first, each with its line, why, and successors with their own level | Matches. A use the change adds is marked "New", since the policy weighs what a change introduces                              |
| Verified fix patches (screen 1)   | "Suggest a fix" on a fixable use. A patch shows only after abaplint finds nothing new in the target ("Checked with abaplint in K4P: no new findings"), as a diff with its level change        | Matches P10. Otherwise the panel says "No fix shown" and why: the rule declined, or abaplint found new issues, which it lists |
| SARIF export                      | "SARIF" on the panel downloads the change's uses as SARIF 2.1.0                                                                                                                               | Matches                                                                                                                       |

### 4. Changes, `/app/changes`

| In I.4            | Built                                                                                                                                                                                                   | Decision                                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Clean-core badges | The "Risk · core" column shows each row's level as a letter chip, in any table at least 768 px wide. Levels load for the rows on screen, 50 at a time, from one batch route; "…" while K4P's code loads | Matches. Risk shows "–" until the risk model (P14). Without SAP's repository each chip reads "–" and says why |

### Clean core, `/app/clean-core` (M9; a module screen)

| In P10 or M9               | Built                                                                                                                                                                   | Decision                                                                                                                               |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Level per system           | A system picker, the repository's commit, then the system's code objects by level in four tiles, with how many use no SAP object                                        | Matches                                                                                                                                |
| Rollup per package         | "Packages, worst first": level and the count at each level; a package opens to its objects and their worst uses                                                         | Matches. Each package is a button that says whether it's open (`aria-expanded`)                                                        |
| Trend over time            | "Trend": a stacked bar per month, A to D, with a legend in words, a table view and a summary for screen readers. The first visit after the API starts says it's grading | Matches. Colours pass the dataviz validator in light and dark (worst colour-blind ΔE 16.2 and 11.5); the token amber and red failed it |
| SARIF export               | "SARIF for {package}" on each open package                                                                                                                              | Matches                                                                                                                                |
| (not in P10) No repository | Without `data/catalog/cloudification.json` the screen says the repository isn't loaded and how to build it                                                              | Added: a fresh clone has no catalog until `pnpm ingest`                                                                                |

## Fixed during the review

- The changes list showed its clean-core chips only in tables at least 1,024 px wide, so not at
  1,280 px with the sidebar open. They now show from 768 px, beside the author and the date; the
  browser test checks the chip is visible rather than only present, and the visual baseline waits
  for the levels.
- At 1,280 px the packages table sat beside the trend and clipped its last column ("Objects"). The
  trend and the packages now each take the full width, and the table scrolls sideways on narrow
  screens instead of clipping.
- The risk and clean-core badges named themselves with `aria-label` on a `span`, which assistive tech
  may ignore (axe only asks for a review when the span has text). They now carry the full sentence as
  screen-reader text beside the visible letters.
- The screen first showed levels cached from before the internal-table fix: ZABAP2XLSX read Level D,
  from `MODIFY lt_format FROM ls_format` taken for a write to an SAP table. After the fix it is C, and
  K4P's 36 Level D objects are all abapGit serializers that write SAP repository tables (TADIR, TSTC,
  PROGDIR and the like).
