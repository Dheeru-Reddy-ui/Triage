# ADR 033 · Developer access and outbound integrations

## Decision

Use the same authenticated /v1 routes from the SDK, CLI, GitHub App and MCP tools. Only the API holds workspace credentials and creates reviews. The CLI and MCP use the caller's scoped token. GitHub uses a dedicated token bound by operator configuration to one repository and installation. Grant it reviews:write only. Do not expose a workspace token to code checked out from a pull request.

The API serves OpenAPI 3.1 at /openapi.json and Scalar at /docs. Keep the API on a trusted origin, enforce TLS at the reverse proxy, and route /hooks/github to the API for signed GitHub events. The Bridge WebSocket upgrade belongs to P17. A stored review's events endpoint returns its terminal result. The existing /v1/reviews/stream route provides live progress.

The API image sets TRIAGE_MIGRATIONS_DIR. When starting the bundled server directly from a checkout, set that variable to the absolute path of packages/db/drizzle. Use the release migrator before starting a production instance. The development server resolves migrations automatically.

## Contracts and retries

- Page /v1/changes with limit from 1 to 200. Send nextCursor back as cursor with the same target. Omitting both preserves the original table response. Cursors identify the last transport in landscape order and may become invalid after a refresh.
- Conditional GETs use ETag and If-None-Match. Streams and evidence downloads bypass the ETag middleware.
- Send Idempotency-Key on JSON POST requests for reviews, releases, plans, simulations, changes, webhooks, signals, policies, retrofit and test evidence. Keys accept 1 to 128 printable non-space ASCII characters. The API scopes them by workspace, actor and permissions, hashes the URL and exact body, and encrypts successful response bodies with the workspace vault. A conflicting or pending request returns 409. A successful replay returns Idempotency-Replayed. After 24 hours the key can be reused. A refused request (4xx) or an unavailable dependency (503) frees the key at once, so retry with the same one. Reviews, plans, simulations and signals are safe to repeat, so any server error frees their key, and a key left open by a stopped server is freed after 15 minutes. For the other routes the outcome of any other server error is unknown. Their key stays closed, and you should check the outcome before you retry under a new key.
- /v1/plans accepts target and bundle. /v1/simulations accepts target and order. /v1/objects/{name}/blast-radius takes an object key and target. /v1/evals/runs/{id} resolves the published report by commit or latest.

## Webhook delivery

Private workspace admins subscribe with POST /v1/webhooks and a JSON url. Store the returned secret immediately. DELETE /v1/webhooks/{id} disables delivery. Only HTTPS on port 443 is supported. Credentials, IP literals, query strings and fragments are refused. DNS is checked before registration and for every delivery. All answers must be public and the TLS connection uses a pinned address with the original server name. Redirects are never followed.

The review transaction adds a review.completed event with review ID, change, target and verdict. Workers get the delivery ID only. The release engine or Temporal schedules up to five attempts with exponential delays beginning at two seconds. Permanent client errors stop retries. GET /v1/webhooks/{id}/deliveries returns up to 100 recent deliveries. POST /v1/webhooks/deliveries/{id}/replay creates a distinct delivery linked to the original. Every API instance looks for queued deliveries every few seconds. That covers reviews from the queue, releases and the Bridge, and rows left behind by an interruption. The audit log records who creates, disables and replays webhooks, with the host name only.

Receivers must deduplicate X-Triage-Delivery and check X-Triage-Timestamp for freshness. Compute HMAC-SHA256 using the returned secret as UTF-8 over the timestamp, a dot, delivery ID, another dot and the exact request body. Compare the hex digest prefixed with sha256= to X-Triage-Signature in constant time. A replay has a new ID and signature. Delivery is at least once.

## GitHub

Set GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY, GITHUB_WEBHOOK_SECRET, GITHUB_INSTALLATION_ID, GITHUB_REPOSITORY (owner/repo), GITHUB_TRIAGE_TOKEN and GITHUB_TRIAGE_TARGET on the API. Grant Checks write and Pull requests write. Subscribe to pull_request events at /hooks/github. Include a transport such as K4DK900231 in the title. The app verifies the webhook signature and installation, lists PR files and compares abapGit blob IDs with the linked transport. Missing or mismatched source fails the check. A removed file agrees when the transport deletes the object. Metadata files are counted but not compared when the snapshot holds only source. The app never executes the branch. A check run annotates up to 50 matched line findings, and one summary comment, updated on each push, identifies the review. For the composite Action, pin a trusted revision, supply change, target, api-url and token, and upload triage.sarif with an always condition. The CLI and Action exit 2 on BLOCK.

## Ticket and migration operations

Use Settings → ChaRM migration and ticket sync. CSV import accepts up to 1,000 rows and recognizes TRKORR, AS4TEXT, AS4USER and OBJECT_ID. Other headers can be mapped interactively. The API previews /v1/changes/import before accepting a confirm digest for the exact preview. Duplicate or invalid rows abort the transaction. /v1/imports lists the imported metadata and synchronized tickets. Metadata does not create executable SAP objects or authorize deployment.

For each connector configure JIRA_URL, JIRA_WORKSPACE and JIRA_AUTHORIZATION or SERVICENOW_URL, SERVICENOW_WORKSPACE and SERVICENOW_AUTHORIZATION as server secrets. URLs must use the provider's HTTPS domain. WORKSPACE is a workspace UUID. Use the complete authorization header value from a least-privilege account. POST /v1/changes/{id}/ticket with provider (jira or servicenow) and ticket to link or refresh its status. Sync is manual and inbound. The verified key enters the existing deploy policy. Configure the landscape ticket pattern to accept the organization's ticket syntax, including CHG numbers when used. A link alone does not approve a release.

## SAP Cloud ALM

The public [Task API description](https://help.sap.com/docs/cloud-alm/apis/task-api) and the [SAP catalog](https://api.sap.com/api/CALM_TKM/resource) identify CALM_TKM. The repository includes a small local contract based on documented operations. SAP's official specification download required authentication during implementation. The local fixture is explicitly named cloud-alm.local.json. Set CALM_SPEC to an absolute path to the official export, then run the following from the repository root.

```sh
pnpm --filter @triage/api cloud:generate
pnpm --filter @triage/api typecheck
pnpm --filter @triage/api exec vitest run test/cloud-alm.test.ts
```

Resolve any differences in the official paths, payloads or required fields before rollout. Prism runs only on loopback. The client refuses writes to every other destination. For sandbox reads set CALM_URL to the Task API base shown in SAP Business Accelerator Hub, CALM_PROJECT_ID and CALM_API_KEY. For a tenant set CALM_MODE=tenant, CALM_URL to the tenant Task API base, CALM_PROJECT_ID, CALM_TOKEN_URL, CALM_CLIENT_ID and CALM_CLIENT_SECRET. Run `pnpm --filter @triage/api cloud:read`. The command prints only the count. Live reads need credentials.

## Release checks

Generate SDK route types with `pnpm --filter @triage/api sdk:generate` while the full local API is on port 8040. Build the SDK before the CLI and MCP packages. Keep the Action's bundled copy in sync with packages/sdk/dist/index.js. Run integration tests on the disposable database and run the Schemathesis positive examples using `pnpm --filter @triage/api exec tsx scripts/contracts.ts` with PYTHON pointing to an interpreter containing Schemathesis. This suite checks known workflows. It is not exhaustive schema exploration.
