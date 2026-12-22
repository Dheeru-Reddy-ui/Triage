# TRiage Bridge

The agent runs next to an authorized DEV system. It has no HTTP listener. It reads active customer programs, classes and interfaces from an explicit set of transport requests. Do not run it on confidential or shared code without permission to send the selected source to your TRiage API.

## Provisioning

1. Apply database migration 0014 before deploying the API. The Helm chart routes `/bridge/connect` to the API. Behind any other proxy, route WebSocket upgrades on that path directly to the API with TLS, Authorization forwarding and an idle timeout above 90 seconds. Do not log credentials or frame bodies. The web frontend proxy is not needed for this path.
2. In a non-demo enterprise workspace open Settings → SAP Bridge. Enter the three-character DEV SID, one Z or Y package and one permitted transport per line. The one-time secret lasts 90 days. Store it outside the repository. To rotate, enroll a replacement, switch the agent, check its last contact and revoke the old token.
3. Copy [config.example.json](config.example.json) outside the repository. Replace the sample hosts, credentials reference, user, client, watch list and ATC variant with approved values. Use the bare HTTPS SAP origin. Set the same SID, package and request IDs in the agent and the workspace. Provide independent QA and production snapshots with UTC capture times, component versions and active source keyed by object type and name. Include dependencies in scope. Missing keys mean absent objects. Reload by restarting the container. Never substitute the example snapshots for a customer baseline.
4. Use a dedicated read and test identity. Restrict SAP authorization to the intended development client, package, transport reads, repository search, active source, ATC and harmless short ABAP Unit tests. Use a separate identity for approved writes. Mount a password file or set `SAP_BEARER_FILE` to a mounted bearer token file maintained by an authorized refresh process. Configure private trust roots with `NODE_EXTRA_CA_CERTS`. Secrets must be readable by container UID 1000.
5. Build from the repository root. The following example assumes a protected local directory in `BRIDGE_HOME` with three files named config.json, bridge and sap. Run only after confirming the DEV and API endpoints.

```sh
docker build -f apps/bridge/Dockerfile -t triage-bridge:phase17 .
docker run --name triage-bridge --restart unless-stopped --read-only --cap-drop ALL --security-opt no-new-privileges \
  --mount type=bind,src="$BRIDGE_HOME/config.json",dst=/run/config.json,readonly \
  --mount type=bind,src="$BRIDGE_HOME/bridge",dst=/run/secrets/bridge,readonly \
  --mount type=bind,src="$BRIDGE_HOME/sap",dst=/run/secrets/sap,readonly \
  triage-bridge:phase17
```

Restrict egress to the configured API, SAP and required DNS services. No port publishing is required. The API stores review diffs and findings in the workspace. No hosted model receives Bridge code. Protect database backups accordingly. Each review and agent enrollment or revocation uses the existing audit trail.

## Operation

The agent polls each configured request in sequence, pauses ten seconds between scans and retries disconnected sessions with jitter. A changed transport triggers ATC and ABAP Unit. Acknowledged input hashes suppress duplicate work. The API stores QA and production reviews and their run record in one transaction. It deduplicates retransmission after a lost acknowledgement. Duplicate or invalid credentials, expired plans and revoked tokens cannot submit reviews. A scan with unsupported object types, unmatched package, incomplete ATC data, missing source or an oversized payload is skipped with a local diagnostic. No success is inferred from a skipped scan.

Watch last contact and recent reviews under **Evals → Live set L**. Allow at most 100 request IDs and 50 distinct R3TR objects per request. Supported kinds are PROG, CLAS and INTF. The connector reads main active source. It declines mixed transports with unsupported LIMU entries, DDIC or customizing. A frame containing both snapshots and sources must fit in 2 MiB. Split large watch lists across agents to control scan time. Endpoint latency, ADT checks and workload determine whether the 60-second objective is met. No delivery SLA is implied.

## Consent for writes

The monitoring process accepts no remote SAP commands. Only a separate interactive invocation with `BRIDGE_ALLOW_WRITES=yes`, the approved configuration and SAP credentials can mutate a transport. Use the agent image with `--rm -it` and the same read-only configuration and SAP mounts, without the Bridge secret or restart policy. The supported arguments after the image name are `create PROG:ZAPP "Approved change title"` and `release D01K900001`. These examples describe the syntax only. Verify the displayed host, client, user, SID, package and exact action before typing the confirmation. Any different response cancels. Release rechecks the request and requires its tasks to be released. It never overrides locks or ATC. If SAP disconnects during a write, inspect CTS before retrying. SAP records the acting identity.

## Live acceptance

Use the [20-case selection worksheet](live-set-L.csv) to map distinct real requests to independent reviewer decisions. The blank transport and expected fields intentionally contain no simulated results. Copy the transport and expected columns into enrollment, one pair per line, without the header. Use a dedicated authorized DEV tenant and only your own permitted objects. Pre-register 20 distinct transport IDs and expected decisions independently before the first scan. A line such as `D01K900001 WARN` registers an expected decision. Other permitted labels are PASS and BLOCK. Unlabelled requests can be monitored separately. The API scores the first review of each registered transport against its expected worst shadow decision. Keep the original agent and results for reproducibility.

Synchronize clocks. Activate a controlled edit in a watched request and confirm the stored review, source diff, ATC counts, test count and both shadow outcomes. The measured interval starts at the latest SAP active object change time and ends at completion of both reviews. Missing or future timestamps cannot count as a timely review. Initial imports of old work measure its existing age. Save the run IDs and workspace report for the release record. A fixture replay does not qualify for live set L.

For offline validation run `pnpm --filter @triage/bridge test` and `pnpm --filter @triage/api exec vitest run test/bridge.test.ts`. These tests use loopback ADT responses, a disposable WebSocket server and a migrated in-memory database.
