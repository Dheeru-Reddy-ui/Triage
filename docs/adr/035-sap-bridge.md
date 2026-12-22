# 035 SAP Bridge and live evaluation

## Context

Phase 17 extends [ADR 009](009-bridge.md) with operator-authorized transport operations. The Docker ABAP Cloud Developer Trial was [withdrawn by SAP](https://community.sap.com/t5/technology-blog-posts-by-sap/discontinuation-of-the-abap-cloud-developer-trial/bc-p/14519007). The agent image contains a client only. Live acceptance needs an entitled development system.

## Decisions

- The customer agent initiates WSS to the API. The server acknowledges heartbeats and review submissions only. The watch list replaces remote object requests so the API has no command channel to the customer's SAP system.
- A signed-in enterprise workspace administrator enrolls the SID, package, allowed request IDs and optional expected verdicts. A credential contains tenant and agent identifiers plus a random secret. Only its SHA-256 digest is stored. Check the plan, tenant, expiry and revocation at connection, heartbeat and submission, then recheck while holding the agent lock before storing results. Enforce RLS on both tables.
- DEV active source comes through abap-adt-api. The agent resolves object ownership before reading, runs ATC and short harmless ABAP Unit checks, then verifies that the input is unchanged. The agent sends typed evidence and the two snapshots. A heartbeat gets its turn before every SAP call, so a long scan keeps the session open, and the report carries the time of the second read. SAP credentials never enter the payload. Review diffs contain customer code, so use only approved data and infrastructure.
- Separate local interactive commands handle create and release. The monitoring path has no write commands. Operators must enable write mode and confirm the exact action in a terminal. SAP authorization, locks and ATC remain in force. Writes are never automatically retried.
- The existing local review engine evaluates QA and production independently. Priority 1 or 2 ATC findings and Unit alerts block. Other ATC findings raise a pass to a warning. Missing tests are reported as zero tests. The stored rule findings remain separate from SAP check counts. The worst verdict is the transport decision. Save both reviews, their audit events, webhooks and the deduplication record atomically.
- Live set L is workspace-private on the authenticated evals page. Twenty labelled changes are fixed on enrollment. The first outcome per change counts, so later corrections cannot improve a historical score. Time starts at the latest active object edit reported by ADT. Clock skew can invalidate the interval. Results are evidence from the authorized agent, not independent attestation by SAP.

## Verification boundary

Local tests cover real HTTP serialization by the pinned ADT client, operator consent, package boundaries, WebSocket delivery, replay, tenant isolation, revocation and both review records. Fixture results never populate a deployed workspace. Live acceptance remains pending until the operator records a real DEV change reviewed in less than 60 seconds and the 20 first-attempt results. See the [agent runbook](../../apps/bridge/README.md) for setup and limitations.
