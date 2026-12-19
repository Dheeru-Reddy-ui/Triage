# P9 design review: the audit and policy screens against I.4

P9 builds the compliance vault: the audit screen (I.4's screen 7), a policy screen the plan asks for
in P9 but I.4 doesn't list, the passkey step on the release and phone approval pages, and the
auditor's evidence bundle. As in [P8](p8-review.md), there are no Canva mockups, so each screen is
compared with its description in I.4 and P9. The built screens are the Playwright baselines
`audit-copilot-*.png` and `policy-editor-*.png` in
[`apps/web/e2e/app/visual.spec.ts-snapshots`](../../apps/web/e2e/app/visual.spec.ts-snapshots), the
flows in [`e2e/app/vault.spec.ts`](../../apps/web/e2e/app/vault.spec.ts) and
[`e2e/app/release.spec.ts`](../../apps/web/e2e/app/release.spec.ts), and axe on both new screens in
light and dark ([`e2e/app/screens.spec.ts`](../../apps/web/e2e/app/screens.spec.ts)).

### 7. Audit, `/app/audit`

| In I.4 or P9                                    | Built                                                                                                                                                                                                      | Decision                                                                                                                                                                              |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Log                                             | The events, newest first, 50 a page: sequence, time, who (and how: person, token, demo, system), action (a link that filters by it), subject (a link to its release), hash                                 | Matches                                                                                                                                                                               |
| Chain verification                              | "Verification": Intact or Broken, where the chain breaks and why, the anchors' check (signatures, roots, links), what isn't anchored yet, the signing key, whether Rekor is on, when checked               | Matches. A broken chain names the event it breaks at, which is P9's done-when                                                                                                         |
| The Rekor proof (and P9: "the inclusion proof") | Each event's "Proof" opens, in a row under it, its leaf, the path of hashes to its anchor's signed root, and whether the path holds. "Daily anchors" shows each root, key, signature check and Rekor entry | Accepted: the Rekor entry is shown and checked when recording is on (`TRIAGE_REKOR_ENABLED`). It's off until you approve posting to the public log, so the screen says "Rekor is off" |
| Auditor copilot                                 | "Ask the audit trail": a question, twelve example questions, then the answer with each `[n]` a link to its row, how it was answered (template, or provider and model), the SQL it ran, and the rows        | Matches P9: the answer cites rows ([ADR-026](../adr/026-audit-copilot.md)). A refusal says why and shows any query it refused                                                         |
| (P9) Auditor portal, read-only role             | Auditors, release managers, the CAB and admins read the screen; anyone else sees who can                                                                                                                   | Matches. The auditor role can read but not act                                                                                                                                        |
| (not in I.4) Anchor now                         | Admins can anchor the events since the last anchor without waiting for the night's run                                                                                                                     | Added: an anchor is otherwise a day away, and a new workspace wants to see one                                                                                                        |
| (not in I.4) Public keys                        | The PEM of each key that signed anchors and evidence packs, and the OpenSSL command to check a statement                                                                                                   | Added: checking without TRiage needs the key                                                                                                                                          |

### Policies, `/app/policies` (P9; not in I.4)

| In P9                       | Built                                                                                                                                                          | Decision                                                                                                                                                |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Monaco policy editor        | The pack's files (configuration, controls, library, tests) beside Monaco with Rego highlighting, self-hosted like the diff editor; read-only without the right | Matches. Each control's mode (deny, warn, off) is shown above it                                                                                        |
| `opa test`                  | "Save draft and test" stores a draft and runs the pack's tests with it; failures and problems are listed and marked at their line in the editor                | Accepted: the interpreter runs the tests on the screen ([ADR-025](../adr/025-policy-engine.md)); CI's job runs `opa test` once the repository is pushed |
| Backtesting over 90 days    | "Backtest 90 days" replays the last 90 days' decisions with the draft: how many, newly denied, newly allowed, by rule, with samples linked to their releases   | Matches                                                                                                                                                 |
| (not in P9) Activation      | A draft decides nothing until activated, and activates only while the tests pass; the refusal says why                                                         | Added: an edit to the release policy needs the same care as a release                                                                                   |
| (not in P9) What it decided | "Recent decisions": allowed or denied, where (approval, override, deploy), for whom, with each finding; and the backtests run                                  | Added: an auditor's first question about a policy is what it did                                                                                        |

### 5 and 10. Release and Approve (phone): the passkey signature

| In I.4                               | Built                                                                                                                                                                            | Decision                                                                                                                  |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Approvals with signatures (screen 5) | Each decision says how it was given; a signed one reads "Approved by passkey", with a fingerprint, "signature verified" and the manifest hash it signed                          | Matches P9 ([ADR-027](../adr/027-signed-approvals-and-evidence-packs.md))                                                 |
| Passkey signature (screen 10)        | The CAB's approve signs the manifest's hash with a passkey. With none on the device, the page offers "Add a passkey and sign"; a closed prompt says how to go on                 | Matches. By default the CAB's approval needs a signature; a workspace can make it a warning in the policy's configuration |
| Evidence download (screen 5)         | "Evidence (JSON)", and for those who read the audit log "Auditor bundle (ZIP)": the signed pack (record, PDF, manifest, signature, key, and `verify.mjs`), then "Evidence (PDF)" | Matches P9's "one-click bundle for auditors". The bundle checks with plain Node, without TRiage                           |

## Fixed during the review

- A proof opened inside the narrow "Proof" column and squeezed the table; it now opens in a row of its
  own under the event.
- The proof button's accessible name didn't contain its visible text (axe, WCAG 2.5.3); the name now
  extends the visible words.
- An empty log read "holds from event 1 to event 0"; it now says the log has no events yet.
- The read-only editor marked the configuration "edited" when another file was opened; a read-only
  editor no longer reports changes.
- Every old draft of a file was offered; only the newest three after its active version are.

## Open items

- The audit screen's events and anchors have no visual baseline: they grow with every run on the
  day-long demo visitor. The copilot panel and the editor have baselines; axe covers the whole
  screen in light and dark.
- The Rekor entry can only be shown once posting to the public log is approved.
