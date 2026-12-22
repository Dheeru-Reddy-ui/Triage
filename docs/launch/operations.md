# TRiage launch rehearsal

**Local candidate only. Promotion is blocked.** No registry push, live Groq request, public release, or OCI restore was performed.

## Evaluation

The one-time [opening record](../../evals/heldout/OPENED.json) identifies snapshot `fb3f71d410211e8b3c27dcb59c994a67e0d41a6c`. Preserve this record alongside the [combined report](../../evals/published/latest.json). Do not reopen H. The author wrote both H and the engine. This measures agreement with frozen labels, with no independent customer validation.

| Held-out measure                |   Count | Result |
| ------------------------------- | ------: | -----: |
| Correct decisions               | 119/120 | 99.17% |
| Required blocks caught          |   71/72 | 98.61% |
| Incorrect blocks                |    0/48 |     0% |
| Exact source lines              |   31/31 |   100% |
| Cases meeting every expectation | 117/120 | 97.50% |

H-005 and H-014 were blocked but each lacked an expected dependency finding. H-048 passed despite a required DDIC consistency block. The 95% interval for recall spans 92.54% to 99.75%. The point estimate misses the 99.5% minimum. The follow-up regression covers incompatible domain changes reaching an unchanged populated table. Its result cannot establish performance on H. Review dependency coverage and preregister a new, independently labeled evaluation before reconsidering release. Run `node scripts/launch-check.mjs` to enforce the original thresholds. A nonzero exit currently prevents image publication.

## Local checks

1. Run `pnpm lint`, `pnpm exec turbo run typecheck test`, `pnpm evals:gate` and the service-specific checks in [CI](../../.github/workflows/ci.yml).
2. Build the web application and Storybook. Set `TRIAGE_LAUNCH_FIXTURE=1`, `DATABASE_URL=pglite:memory` and `TRIAGE_LANDSCAPE=auto` for `pnpm --filter @triage/web exec playwright test`. The fixture uses ephemeral credentials and a loopback Groq simulator. Use a separate staging workspace and an authorized free Groq key to verify actual provider behavior before promotion.
3. Start at `/docs`, create an organization, add a provider key in Settings, review K4DK900231 for K4P and download the evidence. Compare the expected key fingerprint independently, retain trusted public keys from `/v1/audit/keys` and run `node scripts/verify-review.mjs review.json keys.json`. A valid signature authenticates the exported bytes. Check workspace and review identifiers as well.
4. See `/reference`, `/changelog`, `/evals` and `/status`. The status page probes API and database readiness. It does not measure historical uptime.

## Production prerequisites

Use a dedicated namespace with Traefik, a cert-manager ClusterIssuer, persistent storage (ReadWriteMany for catalog sync), CloudNativePG, the [Barman Cloud plugin](https://cloudnative-pg.io/plugin-barman-cloud/docs/usage/), Prometheus Operator and a Grafana dashboard sidecar. Verify signed API and web image digests and enforce immutable registry tags. Complete [Phase 18](../phase18.md) security review first.

Provision secrets out of band. Restrict network and secret access to the workloads that need them.

| Kubernetes Secret | Required values                                                                                                                                                                                            |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| triage-db-owner   | Basic auth for triage_owner, used by CNPG initdb                                                                                                                                                           |
| triage-db-runtime | Basic auth for triage_app                                                                                                                                                                                  |
| triage-migration  | DATABASE_MIGRATE_URL using triage_owner for the migration Job                                                                                                                                              |
| triage-env        | DATABASE_URL using triage_app, VALKEY_URL, AUTH_SECRET (at least 32 characters), TRIAGE_MASTER_KEY and TRIAGE_SIGNING_SEED (each independent 32 random bytes encoded in base64), TRIAGE_WORKFLOWS=embedded |
| triage-oci-backup | ACCESS_KEY_ID, SECRET_ACCESS_KEY and REGION for a dedicated bucket prefix                                                                                                                                  |

Use database triage on triage-db-rw with authenticated TLS. Back up signing and encryption keys separately. Configure trusted proxy hops, SMTP, shared Valkey, alert receivers and the appropriate landscape before onboarding. After catalog synchronization, restart the API replicas in sequence to load the updated clean-core catalog. Keep the migration URL out of runtime Secrets. Limit operator access to the bucket and test retention and deletion permissions.

Render the [chart](../../infra/helm/triage) locally with the production overlay and a private values file providing host, image.owner, image.tag (semantic version prefixed with v or full commit), database.destination (s3://bucket/prefix), database.endpoint (the regional HTTPS [OCI S3 endpoint](https://docs.oracle.com/en-us/iaas/Content/Object/s3-virtual-style.htm)) and tls.clusterIssuer.

```sh
helm lint infra/helm/triage -f infra/helm/triage/production.yaml -f release-values.yaml
helm template triage infra/helm/triage -n triage -f infra/helm/triage/production.yaml -f release-values.yaml
```

After release approval, validate against installed CRDs by server-side dry run. Install with Helm wait and wait-for-jobs. Check migration completion, all pods ready, certificate issuance, WAL archival and the first completed backup before routing traffic. Roll back application images only with a compatible schema. Keep existing database volumes and archives.

## Recovery

After building the API, run `node scripts/launch-smoke.mjs` with postgres:17-alpine cached locally. The script uses the production file layout, runs the bundled migration twice and checks health, readiness, metrics and OpenAPI under the runtime role. It uses a temporary loopback port and stops the disposable database on exit.

The [offline restore drill](../../infra/helm/restore-drill.sh) runs as postgres in a disposable container. It migrates under the owner role, backs up with streaming WAL, checks the manifest, adds a later row, stops the source and starts the restored data directory on another port. The local PostgreSQL 17 run recovered 1,000 rows with checksum `5aa14879f8bb492bd62f332c5310d7c1`, excluded the later row and preserved forced RLS on review_jobs.

```sh
docker run --rm --network none --user postgres -v "$PWD/packages/db/drizzle:/schema:ro" -v "$PWD/infra/helm/restore-drill.sh:/drill.sh:ro" postgres:17-alpine sh /drill.sh
```

The cloud recovery drill remains required. The chart requests immediate and daily 02:15 backups, continuous WAL archiving and 30-day retention. Record the last successful backup and WAL position. In an isolated namespace, use the same archive destination with database.name=recovered and database.recoverFrom=triage-db. Set database.targetTime for point-in-time recovery. Restore the matching role credentials and keys and point isolated URLs at recovered-rw. With recoverFrom set, recoveryOnly defaults to true. Only database resources render. Keep this setting during verification to prevent ingress, workers or migrations from touching the restored copy. Check recovery events, sample counts, audit signatures, tenant denial, review exports and new WAL archive prefix. Record elapsed recovery time and data loss before considering cutover.

## Monitoring

Keep /metrics internal. Verify ServiceMonitor and PrometheusRule selectors. Use the Grafana panels to investigate HTTP errors above 2%, exhausted shared quota, failed or stuck embedded workflows and absent metrics. Compare errors with the last rollout, inspect provider quotas, confirm workflow ownership before retry and check scrape discovery if data disappears. Counters reset per process. Workflow counts are database-wide and cached for 30 seconds. Temporal installations also require Temporal's own monitoring.

## Local verification record

- All 17 workspace test tasks and 19 type-check tasks passed. Focused follow-ups passed for evidence isolation, 401 evaluation tests and four browser-client tests. The API and web production bundles built locally.
- The 90-test browser run passed 88 tests. Two change-list checks encountered an incomplete HTTP 200 response. The client now rejects malformed responses so the existing query retry can recover. The rebuilt client passed the six-test launch, search, interaction and interrupted-response run and seven visual checks including setup. Both previously failing checks passed. These are combined results across runs. The optional incident and rollback run passed both tests with local inference.
- At fourfold CPU throttling, the slowest measured interactions were 152 ms on the change list and 136 ms in the review, within the 200 ms budget.
- The new-account flow saved a local provider key, ran an agent review and verified a downloaded Ed25519 pack. Altering the payload invalidated the signature. Other workspaces received 404, insufficient scopes received 403 and unauthenticated requests received 401.
- All 36 offline Python tests, 86 OPA tests, API contract checks, adversarial checks and strict AI replay passed. Replay had 294 hits and zero misses. See [Phase 18](../phase18.md) for load and scan results.
- Helm lint and production and isolated-recovery rendering passed. Promtool validated four rules and simulated healthy traffic, unrelated namespace errors, sustained failures, exhausted quota, stuck workflows and missing samples.
- Local launch assets include the [captioned walkthrough](demo.mp4), [WebVTT file](demo.en.vtt), [pitch deck](pitch.pdf), [ReleaseOwl one-pager](releaseowl.pdf) and [social card](change-light.png). The source uses local browser captures and offline speech synthesis.
