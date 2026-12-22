# Phase 18 verification

## Trust boundaries and STRIDE

Untrusted browsers, CI tokens and bridge clients reach the API through the web origin or directly. The API resolves principals before opening workspace transactions. Workers read durable state. Uploaded code, retrieved text and model output remain untrusted. Webhook receivers, providers, the registry and the identity provider are external.

| Threat                 | Failure at the boundary                                            | Control and verification                                                                                                                                     |
| ---------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Spoofing               | Stolen cookie or forged callback                                   | Better Auth expiry, signed callbacks, WebAuthn approvals. Exercise account and release tests. Verify HTTPS and proxy hop count at deployment.                |
| Tampering              | Edited transport, forged audit history or substituted image        | Review evidence and audit signatures, idempotency keys, digest signing on release. Verify signer identity and issuer before admission.                       |
| Repudiation            | A worker dies after a deployment                                   | Record actor and immutable audit event in the transaction. Compare history and deployments in the crash suite.                                               |
| Information disclosure | Cross-tenant status lookup, trace secrets or webhook DNS rebinding | Permission checks and RLS, trace redaction, public-only DNS resolution pinned at connect. Check queue, AI and webhook tests and scan the source tree.        |
| Denial of service      | Expensive reviews saturate workers or spend shared quota           | Rate limits, one to 100 transports per batch, per-workspace backlog of 1,000, local checks and bounded retries. Monitor failed jobs and oldest pending time. |
| Elevation of privilege | Prompt injection or an untrusted site initiates a release          | Server-side roles, policy enforcement, injection suite, browser origin checks, nonce CSP and framing denial. Retest all trusted origins after proxy changes. |

## Queue operations

Apply migrations through 0015 before deploying the API. POST an array of transport and target pairs to `/v1/reviews/queue` with reviews:write. Each item has the form `{"change":"K4DK900231","target":"K4P"}`. The 202 response contains job IDs. GET `/v1/reviews/queue/{id}` with reviews:read returns queued, failed or done and the saved review ID when available. This endpoint runs local ABAP checks only. Use the existing synchronous or streaming route for provider-assisted or integration reviews.

API replicas poll every two seconds and claim rows with SKIP LOCKED. A crash rolls back the claim. Check failed rows in the affected workspace (attempts >= 3 with no review ID), correct the cause and submit a fresh job. A repeated POST creates new jobs. Set retention for completed job metadata with the deployment's review retention policy.

Run `pnpm --filter @triage/api exec tsx scripts/load.ts` with Docker running. The test creates a temporary in-memory workspace, submits 100 jobs atomically, checks 100 statuses and drains the queue. Both enqueue and combined HTTP latency must stay below 300 ms at p95. The batch has one enqueue observation per run. The test excludes execution time and does not measure 100 independent simultaneous producers.

## Public SAP evaluation

Run `pnpm --filter @triage/evals exec tsx src/cli/partners.ts` after populating the pinned data catalog. The integration evaluator applied controlled changes to [SAP integration recipes](https://github.com/SAP/apibusinesshub-integration-recipes/blob/master/Recipes/for/readme.md), [CAP SFlight](https://github.com/SAP-samples/cap-sflight) and [CAP Risk Management](https://github.com/SAP-samples/cap-risk-management). The source pins in data/sources.json permit replay. All 1,186 decisions matched expectations. The following subsets are selected by source path and are not an exhaustive partition.

| Recipe family             | Correct decisions | Exact matches |
| ------------------------- | ----------------: | ------------: |
| Microsoft Dynamics        |               3/3 |             3 |
| Amazon Seller Marketplace |             42/42 |            42 |
| OpenText                  |             40/40 |            40 |
| ServiceNow                |               2/2 |             2 |
| Ariba                     |             92/92 |            92 |
| SuccessFactors            |             33/33 |            33 |

These rows measure deterministic regression behavior on public artifacts with synthetic changes. They cannot estimate incident rates, model accuracy in customer environments or independent held-out performance. Two additional case studies informed five synthetic release-policy checks outside the 1,186-case score.

- [Revlon's 2018 filing](https://www.sec.gov/Archives/edgar/data/890547/000089054719000003/rcpc201810-k.htm) describes service disruptions at Oxford after a SAP launch. With inventory reconciliation passing, the policy refused both missing and failed order-to-shipment evidence and allowed the complete evidence set. See public_cases_test.rego.
- [AWS's adidas S/4HANA case study](https://aws.amazon.com/solutions/case-studies/adidas-erp-case-study/) reports 45 APIs in May 2023. The pack test models one contract check per API. Coverage for 44 must block the synthetic release and 45 must allow it with otherwise valid approvals. The scenario uses only the public interface count.

Neither company supplied private test evidence or transport logs. These scenarios cannot establish whether TRiage would have prevented an actual outage.

## Release gates

Scan source with Gitleaks (redacted), OSV and Trivy. Check accessibility on both themes, Storybook and keyboard navigation, and enforce the interaction budget in Playwright. On publication, scan the registry digest, sign it with the GitHub Actions OIDC identity and archive Syft SPDX output. Verify the expected repository, workflow ref, issuer and digest in the deployment environment. A successful source scan alone does not authorize a production release. Review [the ASVS checklist](asvs-l2.md) and [the fault report](chaos.md) before promotion.

## Local verification record

- k6 with PGlite completed 101/101 HTTP checks and persisted 100 distinct reviews on both runs. Combined p95 measured 193.80 ms and 96.66 ms respectively. Batch submission took 232.01 ms and 96.04 ms. The threshold was 300 ms.
- Playwright passed 86 of 87 checks on the first run. With concurrent suites, closing evidence measured 576 ms. On the rebuilt app the focused run passed 5/5 including the new nonce test. Worst interactions at fourfold CPU throttling were 176 ms for changes and 144 ms for review. The budget remained 200 ms.
- The monorepo run reported three failures. Updated the route inventory and removed Prism's incompatible Postman dependency. Rechecked all 16 tests across the affected API files. The policy timing test exceeded five seconds under contention. All three backtests passed separately under the unchanged limit. Results combine the full run and focused reruns.
- All 22 positive Schemathesis checks, 86 OPA tests, 122 policy package tests, 36 offline Python tests, the sealed-set integrity check, deterministic gate, adversarial evaluation and strict stand-in replay passed. Replay had 294 hits and no misses.
- Gitleaks reported zero matches in the source snapshot excluding local environment files and held-out data. Two synthetic credentials and one currency record key carry line-specific annotations. This scan does not cover repository history.
- Trivy reported no high or critical findings in pnpm-lock.yaml. OSV reported 12 medium advisories with a maximum score of 6.9 across @hono/node-server, csv-parse, esbuild, minimatch and qs. Track these through dependency upgrades. These results do not cover deployed images or an independently locked Python environment.
- Syft generated a local source SPDX inventory. The registry workflows still need a real release to verify per-platform scans, keyless signing and artifact storage. No registry publication was performed.

## Phase 19 local recheck

Dependency upgrades and resolution overrides cleared the 12 medium OSV advisories above. OSV and Gitleaks returned zero findings, Trivy returned no high or critical lockfile findings, and Syft generated an SPDX inventory. Registry signatures, deployed-image scans and independent ASVS review remain outstanding.

The k6 rerun queued 100 reviews together, completed 100 distinct jobs and passed 101 checks with no HTTP failures. API p95 was 150.46 ms against the 300 ms budget. The single enqueue request took 112.45 ms. This run excluded model latency.
