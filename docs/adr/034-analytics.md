# 034 Landscape radar and delivery analytics

## Decision

The executive report recomputes its numbers from dated landscape imports and workspace deployments. It reads the same landscape metadata as the release planner. It does not need to load ABAP source. The dashboard's existing delivery chart remains a view of landscape imports alone. The executive table adds workflow history and completed rollbacks.

## Measurement

Use the half-open interval from the requested start up to the report time. The default window is 90 days. The API accepts 7 through 365 days. The change calendar includes partial UTC dates at either edge. Each day counts individual changes and failures, including days with zero activity.

- A deployment is a distinct pair of system and import instant. Divide the count by the duration in weeks. A batch involving multiple teams counts once overall and once in each participating team. Never sum the team rates.
- Lead time is export to import in hours. Exclude missing and negative durations. Use the nearest-rank median, consistent with the delivery chart.
- Change failure rate divides failed attempts by all dated attempts. Failure means an import return code of at least 8, an explicit deployment failure or a rollback completed within the reporting window. A matching workspace record supersedes a landscape record for the same change, system and instant.
- Mean time to restore measures failed deployment recovery. Count elapsed hours to a completed rollback or the next successful attempt for the same change on that system. This measures a deployment outcome. Independent service availability and incident closure require separate observations. A failure without a recovery contributes to the failure count and stays out of the mean. Missing measurements display a dash.
- Team attribution uses the transport author's membership in the landscape's configured teams. When assignments overlap, the first team by name wins. Unmapped changes appear under Unassigned. System totals include all changes.

The hand-calculated seven-day fixture in [analytics.test.ts](../../packages/core/test/analytics.test.ts) has five production changes in four runs and one QA change. Production lead samples are 2, 4 and 8 hours. Three production attempts failed, giving 60%. Two recoveries took 6 and 2 hours, giving a 4-hour mean. The third remains unresolved. The cross-system result is five runs, six changes and 50% failed.

## Scheduled comparisons

The API runs the job at startup and hourly. The landscape page also fills a missing current UTC hour on demand. A composite primary key arbitrates duplicate writers. The last two snapshots drive deltas. Each new scan prunes snapshots older than 30 days. A scheduler outage leaves a gap, since current state cannot reconstruct missed snapshots.

Compare QA and production within each release line and matching roles across N and N+1, excluding sandboxes. Kestrel's separate P12 project fork uses K4Q, the maintenance import stage, and K5D, the project development system. Accepted exact revisions use the transport version. Other merges have a distinct project revision. Successful workspace transport deployments overlay a private copy of the active map. The shared baseline stays unchanged.

Counts cover missing objects, differing active versions and customizing entries. Normal promotion lag can produce differences. The existing route checks provide the actionable alerts. Snapshots store counts and at most eight example object keys with version identifiers per pair. They omit customizing values and source.

## Operations

Apply migration 0013 before upgrading the API. Row-level security is forced for both tenant tables. The API needs changes read access for reports. A signed-in user in a regular workspace may subscribe their own verified address. Configure SMTP_URL and the browser origin TRIAGE_PUBLIC_URL. Password users can request a verification link from the dashboard. Demo sessions and API tokens cannot subscribe. Removing SMTP configuration disables delivery while preserving unsubscribe.

On the first hourly run after Monday 00:00 UTC, eligible subscribers receive the previous completed week plus current drift. A late start catches up for the most recent week. Each send rechecks membership, read permission and verification. A 30-minute database lease coordinates replicas, with up to five attempts per week. Monitor API logs for scan and delivery failures. SMTP cannot guarantee exactly-once delivery if the process exits after provider acceptance and before database acknowledgement. No provider secret, recipient or message body belongs in failure logs.

The integration test uses a migrated disposable database, a captured verification link and a loopback SMTP server with the production mail transport. Production rollout also needs a delivery check against the operator's mail service. The SAP Bridge is a separate phase.
