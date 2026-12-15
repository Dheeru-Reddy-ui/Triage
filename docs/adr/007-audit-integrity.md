# ADR-007: Tamper-evident audit log, with optional public anchoring in Rekor

- Status: accepted
- Date: 2026-12-15

## Context

Auditors must be able to check that the release trail wasn't edited afterwards, without trusting
TRiage's own database.

## Decision

- `audit_events` is append-only. Each event stores `prev_hash` and `hash = SHA-256(prev_hash ||
  canonical JSON of the event)`.
- At intervals TRiage computes a Merkle root over a range of events and signs it with Ed25519 (the seed
  comes from `TRIAGE_SIGNING_SEED`).
- Optionally the signed root goes to the public Sigstore Rekor log. That publishes a hash, never
  content, but it is still public and permanent, so it is off by default
  (`TRIAGE_REKOR_ENABLED=false`).
- `GET /v1/audit/verify` recomputes the chain and checks signatures and inclusion proofs. Evidence
  packs carry everything needed to verify offline.
