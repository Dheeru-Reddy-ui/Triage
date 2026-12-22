# 031 · Test impact and evidence

## Decision

Use the release target's repository and versioned [YAML catalog](../../evals/catalog/tests.yaml) to derive required checks. On submission, freeze them in the release manifest. Require a passing result for every selected ID under the shipped evidence policy. Use append-only, workspace-scoped report revisions so an approval can refer to one specific import.

## Selection

`GET /v1/changes/{id}/impacted-tests?target=K4P` returns the target, count of available tests, selected tests, paths, ABAP skeletons and iFlow keys. A cold target can return HTTP 202 with `Retry-After`. The review page retries.

1. Seed the search with changed objects, deletions and customizing tables. Follow references in the target and incoming versions to their consumers, keeping a shortest explanation path and visiting cycles once.
2. Include concrete ABAP Unit classes in the resulting versions, including abapGit test includes. A result such as `unit:CLAS:ZCHECK#LTC_SMOKE` identifies a class within its owning object. The evidence producer must aggregate its methods into one result. Any failure fails the class.
3. A catalog entry names exact object keys, a unique ID, a title and the obligations in `covers`. Only use the same obligation for interchangeable checks. Compute a minimum set covering the union of affected obligations. Mandatory unit classes are never traded for business checks. The search stops with an error after 100,000 branches. It never returns a partial minimum.
4. For a release, analyze the combined items against the production target. Approval signs the manifest including selected IDs, definition digests and paths. Existing submitted manifests retain their original hash and policy inputs. Resubmit as a new release to get the new checks.

Static analysis cannot discover every dynamic call. A missing mapping is a coverage gap. The recall gate uses 20 independently labelled local scenarios in [the evaluation suite](../../packages/evals/test/test-impact.test.ts), separate from the published golden set. Run `pnpm --filter @triage/evals exec vitest run test/test-impact.test.ts`.

## Generated tests

The change page compares ABAP method declarations and implementations, ignoring comments and formatting. It checks generated classes with abaplint against the target version. The intentionally failing assertion keeps an unfinished skeleton from passing. Review the inputs and expected behavior in SAP before using it.

For CPI, use recordings that have already been stripped of customer data and credentials. Use string bodies and relative paths without hosts, query strings or headers. Use the following shape for a JSON file.

```json
[
  {
    "request": { "method": "POST", "path": "/prices", "body": "{}" },
    "response": { "status": 201, "body": "created" }
  }
]
```

Choose the iFlow on the change page and download the generated cases. The API accepts `{iflow, samples}` at `POST /v1/changes/{id}/regression-cases`. Supply up to 20 samples with bodies up to 32,768 characters each. The UI limits the file to 1 MiB. The API rejects obvious credential fields as a precaution. It does not sanitize arbitrary business data. It does not store recordings or contact a tenant.

Run the comparison below from the repository root using a new recording of the same requests in the same order. Supply the reviewed catalog ID as the final argument. The comparator emits two-column CSV on standard output. Exit codes are 0 for an exact match, 1 for a mismatch and 2 for invalid input. A mismatch on the request, response status, body or number of samples fails the check.

```sh
node scripts/check-cpi.mjs cpi-regression.json observed.json CPI-SYNC
```

## Evidence workflow

Apply migration `0009_test_intelligence` with `pnpm db:migrate` before upgrading the API and worker. It adds tenant policies for test_cases, test_impacts and test_runs and revokes updates and deletes from the app role. Deploy the catalog alongside the public evaluation fixtures. The demo and replayed repositories share this catalog. Workspace-specific catalogs and live SAP execution remain outside this phase.

- Read `GET /v1/releases/{id}/tests` for the frozen suite, manifest hash and latest report. The first revision to submit is 0.
- With `tests:write`, send JSON to `POST /v1/test-evidence` containing `releaseId`, `manifestHash`, `revision`, `format` (csv or junit) and `source` (report text). Use unique testcase names or the CSV header `test,result` followed by one ID and passed, failed or skipped per row. Up to 2,000 results and 1 MiB of report text are accepted. The JSON request limit is 2 MiB.
- Each report supersedes the entire previous revision. A retry with the same source is idempotent. Concurrent replacements require a refresh. Missing, failed or skipped required results block QA. A token can submit results with the appropriate scope. Only a person can decide.
- The approval request includes `evidence.reportId` for an uploaded report. The service locks the release row, checks the current revision and attaches the stored results and digest. Manual results are supported before any import. A link alone only satisfies the default evidence control when the selected suite is empty. Normal production policy checks also require a counted evidence approval if tests were selected. The existing urgent route and workspace policy configuration still apply.
- The approval contains the normalized results. The audit trail records the actor, revision, count and source digest. Raw reports are discarded. Keep originals in CI for independent verification. The digest binds an upload to its bytes, without proving where they came from.
