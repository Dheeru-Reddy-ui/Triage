# ADR-023: Release workflows run on TRiage's own durable engine, and on Temporal through an adapter

- Status: accepted (amends [ADR-002](002-temporal.md))
- Date: 2026-12-18

## Context

ADR-002 chose Temporal for release orchestration. P8 needs a durable runtime now. Its done-when asks
for three things: a worker killed mid-deploy resumes with every activity applied once, a Slack
approval reaches the workflow as a signal, and a time-skipping test shows a 2 AM scheduled import.

Running Temporal locally means installing the Temporal CLI's dev server, or the server with its
database. Both are binaries this build installs only with the owner's approval. Temporal's
time-skipping test server is another binary, downloaded on first use. In k3s, Temporal also costs
about 0.8 GB of the 12 GB budget (ADR-008).

## Decision

**One workflow interface, two runtimes.** The release workflow and its children are written against a
small `WorkflowContext` (`packages/workflows/src/context.ts`) with Temporal's semantics: `now()`,
`activity()` with an idempotency key and retry options, `sleepUntil()`, `waitUntil()` with a deadline,
`onSignal()` with signals buffered until a handler exists, `child()` and `uuid()`. Workflow code has
no clock, randomness, timers or I/O. A test reads the workflow sources and fails on any of them or
on an import from outside the package. Temporal's bundler is a second check: it refuses Node modules.

**TRiage's engine is the default** (`packages/workflows/src/engine`), Temporal's model on the
Postgres the app already has:

- Each run is an append-only history in `workflow_events`, and the run's state in `workflow_runs`.
  The app role can't update or delete events.
- A workflow task replays the history through the workflow function and appends the calls the
  workflow makes next. A call that differs from the history fails the run with a
  `NonDeterminismError`.
- An activity attempt is recorded before it starts, under the run's lease, and the lease is
  renewed while it runs. A worker that dies mid-activity leaves the attempt open. After the lease
  expires, another worker retries it under the same idempotency key. The deploy activities apply
  their effect once per key (`deployments` is unique on workspace and key), so a retry returns the
  first result.
- Appends check the history length (optimistic concurrency), so two workers never both extend a
  run.
- Due runs (timers, signals, retries) are found across workspaces by one `SECURITY DEFINER`
  function. Everything else runs under row-level security in the run's workspace.
- Durable timers are the run's `wake_at`. Tests drive a `TestClock` and skip time.

**Where it runs** is `TRIAGE_WORKFLOWS`:

| Value      | Meaning                                                                                                             |
| ---------- | ------------------------------------------------------------------------------------------------------------------- |
| `embedded` | The API runs the engine loop. This is the development default, and the only option with an embedded PGlite database |
| `worker`   | `apps/worker` runs it, any number of replicas on the shared Postgres. Leases keep each run on one worker            |
| `temporal` | The API starts and signals runs on a Temporal cluster; `apps/worker` polls its task queue                           |
| `off`      | Nothing runs workflows: a replica that only serves reads                                                            |

**The Temporal adapter** maps the same context onto Temporal's workflow APIs
(`@triage/workflows/temporal`, the worker's `workflowsPath`). Each workflow and activity receives an
envelope with its workspace, run id and idempotency key. A `NonRetryableError` becomes a
non-retryable `ApplicationFailure`, and Temporal's failures come back as TRiage's `ActivityFailure`
and `ChildFailure`. The client (`@triage/workflows/temporal/client`) starts and signals runs under
ids of the form `<workspace>/<run>`.

## Consequences

- Releases are durable with no extra service. The crash test kills real worker processes before,
  inside and after a deploy's database transaction. One worker finishes the release, and every
  deploy is applied and audited once (`packages/services/test/crash.test.ts`).
- The engine polls for due runs every second, and a signal in the same process wakes it at once. A
  separate worker learns of a signal within a second.
- There is no Temporal Web UI. A release's history is in the database and in its evidence (a digest
  of the history).
- Changing the release workflow while releases are running needs a versioning gate like Temporal's
  `patched()`. Until it exists, a changed workflow fails the runs that started before the change,
  loudly. It is needed before P16 deploys a release that waits across an upgrade.
- The Temporal path is tested offline: the workflows bundle into Temporal's sandbox, and the
  activities run in Temporal's mock activity context with the right key, attempt and workspace. The
  end-to-end run on Temporal's time-skipping server (the 02:00 window) is written in
  `apps/worker/test/temporal.test.ts`. It runs only with `TRIAGE_TEMPORAL_TESTS=1`, after the
  test-server download is approved. It has not run yet.
- `@temporalio/worker` brings a 162 MB native bridge into `node_modules`. Only `apps/worker` depends
  on it; the API needs only the client.
- In `embedded` mode, workflows share the API's event loop, and on real code a plan or a simulation
  costs about a second per transport. The planner and the simulator therefore run as steps with the
  event loop turning in between (`planImportsAsync`, `simulateImportsAsync`). Background work (the
  release activities and the autopilot) runs at half duty, resting as long as each step took. In
  production, workflows run in the worker (`worker` or `temporal`), so the API process only serves
  requests. The autopilot's proposal is still computed in the API: it answers 202 while the
  proposal is simulated, and runs one proposal at a time.

## Alternatives considered

- **Temporal now, as ADR-002 planned.** It needs binaries this build doesn't install without
  approval, and it is the larger runtime cost. The adapter keeps it one setting away.
- **A job queue (BullMQ, pg-boss, graphile-worker).** These give retries but no replay. Signals,
  durable timers, child workflows and compensation would be hand-written state machines per
  workflow.
- **Hosted workflow services.** Not self-hosted, or not free at this scale (ADR-002).
