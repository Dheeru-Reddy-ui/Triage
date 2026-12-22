# Release recovery report

The Phase 18 run of `packages/services/test/crash.test.ts` passed on Windows with separate Node workers, the production workflow engine and PGlite over a loopback PostgreSQL socket. The test drives the K4P import simulator. Run it with `pnpm --filter @triage/services exec vitest run test/crash.test.ts`.

| Injection during one release                                                          | Observed result                                                                                                   |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Terminate worker 1 after the first deployment attempt starts, before the import       | A replacement recovered the leased attempt and committed K4DK900224.                                              |
| Reserve the free workspace's 20 shared model calls before resuming                    | Reservation 21 was refused. The deterministic release completed and the quota was still exhausted after recovery. |
| Terminate worker 2 after the second write while its database transaction remains open | Its database connection dropped. A separate connection saw only K4DK900224. The retry committed K4DK900231 once.  |
| Terminate worker 3 after K4DK900240 commits and before acknowledgement                | Worker 4 reused the saved deployment ID and completed the release.                                                |

Each of the three deploy activities recorded attempts 1 and 2, one completion, one deployment and one deployment audit event. All three stored idempotency keys matched. The release ended in the done state.

The database disconnect was coupled to process termination. This exercise does not establish recovery from a database cluster outage, a network partition with a still-running worker or a live SAP import. Quota exhaustion exercised the shared reservation path without calling a model vendor. Keep these distinctions when using the results for rollout decisions.
