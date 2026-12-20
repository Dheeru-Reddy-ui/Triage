# P11 design review: business changes, the Integration screen and the parameter manager

P11 adds Integration and BTP governance (M6). I.4 has no integration screen of its own. Its module
screens reuse the layouts of screens 1 (change review) and 4 (changes), and the demo's beat at 1:15
needs three things: the business change on the hero change, the two CPI rules that fire, and the fix
through the parameter manager. As in [P10](p10-review.md), there are no Canva mockups, so each screen is
compared with P11, M6 ("iFlow semantic diff · 10 CPI rules · manager for externalized parameters,
with drift checks · business-change bundles · MTA diff · detection of breaking OData/CDS changes ·
artifact backup and rollback") and that beat. The built screens are the Playwright baselines
`integration-*.png`, `iflow-*.png` and `change-*.png` in
[`apps/web/e2e/app/visual.spec.ts-snapshots`](../../apps/web/e2e/app/visual.spec.ts-snapshots). The
demo beat runs as a browser test in [`e2e/app/integration.spec.ts`](../../apps/web/e2e/app/integration.spec.ts),
and axe checks both new screens in light and dark ([`e2e/app/screens.spec.ts`](../../apps/web/e2e/app/screens.spec.ts)).

### 1. Change review, `/app/changes/[id]`

| In P11, M6 or the demo                                        | Built                                                                                                                                                                                                         | Decision                                                                                                 |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Business-change bundle (the demo: "the same business change") | "Business change" on any change whose ticket has one: the ticket, its readiness for the stage ("Not ready for K4P: 2 of 3 block."), then each transport, iFlow package and MTA with its decision and blockers | Matches. Members are listed in the order a release deploys them: transports, iFlow packages, MTAs        |
| An iFlow package or MTA reviewed as a change                  | The same review screen: an "iFlow package" or "MTA" badge, findings that point at an adapter, step, script line or parameter, and a link to the iFlow's own screen                                            | Matches. The trace names what ran ("CPI rules: BLOCK", "MTA and contract diffs") rather than "14 checks" |

### Integration, `/app/integration` (M6; a module screen)

| In P11 or M6                                                   | Built                                                                                                                                                         | Decision                                                                                                     |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Business-change bundles that group ABAP, iFlow and MTA changes | A stage picker, then "Business changes": each ticket with its readiness for the stage and its members                                                         | Matches. A ticket of transports alone isn't listed: grouping and sequencing transports is TMS's job and P8's |
| Artifact versions                                              | "iFlows, MTAs and OData contracts": each artifact, its type, the version every stage runs, and the changes headed for the selected stage with their decisions | Matches. An iFlow opens its own screen                                                                       |

### iFlow, `/app/integration/iflows/[id]` (M6; the parameter manager)

| In P11, M6 or the demo                             | Built                                                                                                                                                                                                      | Decision                                                                                                                                             |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| The 10 CPI rules, for the stage                    | "Review for K4P": the decision and each finding with its rule, place and evidence. The QA endpoint and the payload logging of the demo show as two BLOCK findings                                          | Matches the demo. Credentials found are never shown: the excerpt says where, not what                                                                |
| Parameter manager per environment, with validation | "Parameters": each externalized parameter with its kind and where it is used, and its value in each stage, marked "From the tenant" or "Set here by Priya". Edit validates the value and the review reruns | Matches the demo: setting K4P's endpoint and switching payload logging off turns the review to Pass. A credential parameter takes only an alias name |
| Drift checks                                       | "Drift between stages": a parameter one stage sets and another doesn't, an endpoint two stages share, a value that differs from what the stage has deployed                                                | Matches                                                                                                                                              |
| iFlow semantic diff                                | "What the change does": adapters, endpoints, steps, scripts, mappings and security references changed against the version the stage runs                                                                   | Matches. A version that changes nothing else says so ("Against 2.0.3 in K4P, 2.1.0 changes no adapter, step, script, mapping or setting")            |
| (not in P11) Where each adapter points             | "Adapters": each adapter's address as modeled and as each stage resolves it                                                                                                                                | Added: a placeholder alone doesn't show a reviewer which host a stage calls                                                                          |

## Fixed during the review

- The business changes listed every ticket with two transports, a few hundred from the replayed
  history. They now need an iFlow package or an MTA.
- The no-change sentence said "version 1" and "version 2", the catalog's internal numbers. It now
  names the iFlow's versions.
- The readiness line ended "A release ships all of it or none", but releases don't group a business
  change: P8's planner plans transports alone. The line now says only what is true (how many block),
  and the Integration screen's introduction says a business change is ready for a stage when none of
  it blocks there.
- The trace said "14 checks" with a predicted import return code for every review, though an iFlow
  package or an MTA has neither. It now names the CPI rules or the MTA and contract diffs, and the
  verdict's basis is written as a sentence.
- The demo workspace's countdown is masked in the new baselines: it changes every second.
