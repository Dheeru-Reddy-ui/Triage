# ADR-002: Temporal for release orchestration

- Status: accepted; amended by [ADR-023](023-workflow-engine.md): the release workflow runs on TRiage's own
  engine on Postgres by default, and on Temporal through an adapter
- Date: 2026-12-15

## Context

A release waits days for approvals, moves through several systems, has to survive restarts and
deploys, and must undo completed steps when a later one fails (restore points, rollback).

## Decision

- Temporal with the TypeScript SDK (1.28) and Postgres persistence, without Elasticsearch. Locally the
  Temporal dev server; in k3s the Temporal server with the shared CloudNativePG instance.
- Workflows are deterministic: no I/O, clocks or randomness outside Temporal's APIs. Every side effect
  is an activity. Changes to running workflows use `patched()`. Replay tests run in CI.
- Approvals are signals; freeze windows and waits are durable timers; rollback is a saga of
  compensating activities.

## Consequences

- Releases resume exactly where they stopped after a worker crash. The hero demo kills the worker on
  purpose to show it.
- One more service to run (about 0.8 GB of the 12 GB budget) and a determinism discipline to keep.

## Alternatives considered

- A database state machine with a job queue (BullMQ, cron): durability, timers and compensation
  would have to be hand-written.
- Hosted workflow services (Step Functions, Inngest, Trigger.dev): not self-hosted, or not free at
  this scale.
