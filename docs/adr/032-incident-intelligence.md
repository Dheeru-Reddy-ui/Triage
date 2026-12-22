# ADR 032 · Incident evidence and change risk

## Decision

The authenticated API owns tenant data and deployment history. FastAPI only receives numeric series, offsets and feature vectors. Use a private network for ML. Restrict access to API workloads. Set ML_URL in the API environment to the internal service URL. Its local default is http://localhost:8042. Check the risk version under /healthz on that service before accepting traffic. Missing or inconsistent inference fails the request with 503. Ordinary change reviews remain available.

Apply migrations 0010 and 0011 through the normal migrator. Signals are immutable per workspace, system, program, kind, code and UTC hour. Retry identical data safely. A conflicting count returns 409. Supply finalized hourly counts. The first 72 hours form baseline history. The service compares distinct deployment hours after that history, up to 24 per request. It fits robust daily STL on preceding counts only, compares the prior six hours to up to 24 following hours, and reports the strongest residual. A score of at least five robust deviations and at least eight events opens an incident. Without a deploy it checks the last bucket. Send rolling windows to monitor fresh observations. A batch opens at most one incident.

Three deterministic rankings weigh source proximity, time and symptom evidence differently. Each casts one vote. The first five results include release, transport, object and best changed line. Hourly ordering, reused code, duplicate statements, missing source and indirect dependencies can make attribution ambiguous. A line match is a correlation. A user with deployment permission can start the existing rollback workflow for a majority match on the exact changed line of a still-deployed transport in the latest active release. Otherwise inspect the evidence and prepare a hotfix. No automatic SAP writes occur.

Memory uses signed token hashing and cosine similarity over the latest 500 workspace incidents. It favors exact program identifiers and may miss synonyms. Reviews treat retrieved text as untrusted and include the recall in the cache identity. Incident readers can also see matches beside a [risk estimate](../../evals/published/risk-model.md). Scores persist by change, target, feature digest and model version. Neither scores nor memory override the deterministic gate.

## Exercise locally

From apps/ml in a Python 3.12 virtual environment install `python -m pip install ".[r]" httpx`. Start `python -m uvicorn triage_ml.app:from_env --factory --host 127.0.0.1 --port 8042` alongside the API and web app. To generate a synthetic signal payload run `python -m triage_ml.anomaly --kind SM21` or use ST22. Pass `--spike 0` for a quiet series. POST the JSON as application/json to /v1/signals with signals:write permission. GET /v1/incidents and /v1/incidents/{id}/root-cause require releases:read. GET /v1/changes/{id}/risk?target=K4P requires changes:read.

For the browser test, build the web app and Storybook and use the apps/ml/.venv environment. Set DATABASE_URL to pglite:memory, TRIAGE_LANDSCAPE to demo and TRIAGE_INCIDENT_TESTS to 1. Run `pnpm --filter @triage/web exec playwright test --project=app release.spec.ts --grep "a release goes"`. This exercises local inference on port 18042 and simulated deployment, evidence, recall and rollback. The regular suite also covers the normal release rollback path.

The 30 synthetic cases in packages/evals/test/incidents.test.ts exercise exact, nearby and missing dump lines among overlapping imports. Each has five eligible candidates plus a future and a stale import. Validate with more diverse independently adjudicated incidents before relying on rankings in live response.
