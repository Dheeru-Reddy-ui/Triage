# P8 design review: the release screens against I.4

P8 builds the release workflow and the screens around it: the releases list, one release, the phone
approval page, and the calendar and approval channels in Settings. As in [P7](p7-review.md), there
are no Canva mockups, so each screen is compared with its description in I.4. The built screens are
the Playwright baselines in [`apps/web/e2e/app/visual.spec.ts-snapshots`](../../apps/web/e2e/app/visual.spec.ts-snapshots)
and the flow in [`e2e/app/release.spec.ts`](../../apps/web/e2e/app/release.spec.ts).

### 5. Releases, `/app/releases` and planning, `/app/releases/next`

| In I.4                                             | Built                                                                                                                                                        | Decision                                                                                                           |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Pick changes; the planner orders them              | Planning screen: changes to add or remove, the plan graph and steps, the simulated imports per system, then "Create the release" with a route                | Matches. The release carries the planner's order, including the transports it added                                |
| The release history                                | Every release with its status, the stage it is at, items, and who created it                                                                                 | Matches                                                                                                            |
| (not in I.4) What waits for you                    | "Waiting for you": the approvals for your role or delegated to you, with their due times                                                                     | Added: an approver's first question is what's waiting for them                                                     |
| (plan P8) Release autopilot                        | "Autopilot: the next window": production's next window, the proposed bundle in import order with each item's gate decision and RC, what was left out and why | Matches P8: the agent proposes, a person accepts all of it or unticks items. The release is planned for the window |
| (found in testing) A proposal on a large landscape | The card says TRiage is planning and simulating, and shows the proposal when it's ready; the API answers 202 meanwhile                                       | Added: on the replayed landscape (939 transports waiting for K4P) a first proposal takes minutes                   |

### 6. Release, `/app/releases/[id]`

| In I.4                        | Built                                                                                                                    | Decision                                                                                                                             |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| Stage timeline                | Every stage with its state and one line on where it stands (due time, window opening, freeze, deploy progress, blockers) | Matches. The current stage is marked `aria-current="step"`. Live over server-sent events                                             |
| Plan graph (React Flow + ELK) | The import plan of the release's transports, loaded on demand                                                            | Accepted: drawn from the planner now, not from the plan stage's record. The stage records the order, which the timeline shows        |
| Approvals with signatures     | Each decision: who, as which role, how (in the app, Slack, signed link), when, and the manifest it was given for         | Accepted: passkey signatures over the manifest arrive in P9; the component already shows them (story `Indicators/ApprovalSignature`) |
| Deploy and rollback           | Override a blocked stage, deploy now outside the window, cancel, roll back: each with a reason, each by its permission   | Matches. Buttons appear only for a role that may use them. The API checks again                                                      |
| Evidence download             | Evidence (JSON): manifest and hash, approvals, overrides, deploys, rollbacks, messages, a digest of the workflow history | Accepted: P9 adds the signed PDF and the evidence pack v2                                                                            |
| (not in I.4) Messages sent    | Each approval request: channel, recipient, sent, skipped or failed and why                                               | Added: when Slack or mail isn't set up, the release says so instead of failing silently                                              |

### 8. Approve on a phone, `/approve/[token]`

| In I.4                   | Built                                                                                                        | Decision                                                                                                                                                                                |
| ------------------------ | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Release summary and risk | Items in order with each transport's gate decision, the simulated RC per system, the role asked and due time | Accepted: a risk score arrives with the risk model (P14); the gate decisions and RCs stand in                                                                                           |
| Approve or reject        | Two large buttons and an optional comment; a clear reason when you can't decide                              | Matches. The link only finds the release: you sign in, it switches to the link's workspace if you're a member, and your role must be the stage's. A link for a changed manifest says so |
| Passkey signature        | Not built                                                                                                    | Accepted: P9 (WebAuthn assertion over the manifest hash)                                                                                                                                |

### 9. Settings: calendar and approval requests

| In I.4 or the plan                        | Built                                                                                                                                 | Decision                                                                                                                                          |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Change windows and a freeze calendar (P8) | Windows (systems, days, local start, length, time zone) and freezes, each with who booked it; book or remove                          | Matches. Releases waiting for a window look again when the calendar changes                                                                       |
| Slack, Teams, email (P8)                  | Slack workspace and channel, which Slack user is which member; a Teams webhook (stored encrypted, never shown again); email addresses | Matches. Slack and Teams are on the Team plan (B.4); the server says when it has no Slack app or mail server, so requests are recorded as skipped |

## Open items

- The phone page has no visual baseline: its only state reachable without a real link in the
  browser tests is the error state, which axe checks.
- The approval signature still says "Approved in the app" for app decisions until passkeys (P9)
  make the signature itself visible.
