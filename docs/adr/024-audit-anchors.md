# ADR-024: The audit log is anchored daily: a Merkle root signed with Ed25519, recorded in Rekor through an adapter

- Status: accepted
- Date: 2026-12-18

## Context

Plan P9 asks for v1's audit chain, a daily Merkle root signed with Ed25519 and recorded in Sigstore
Rekor, and a verify page that shows an event's inclusion proof. Its done-when: editing one audit row
makes verification fail at that row, and the Rekor entry verifies with `rekor-cli`. The plan's stack
names `@noble/ed25519` 3.3 and `sigstore-js` 5, and warns that Rekor's API changes versions: wrap it in
an adapter and fall back to signed local anchors.

Each workspace's audit log is already a hash chain (P6): every event stores the SHA-256 of its
canonical form and the previous event's hash, and the app role can't update or delete events. A
chain proves order and catches an edit to one row. It doesn't stop someone with database access from
rewriting the chain from that row on. An anchor closes that gap: once a root is signed and published
outside the database, rewriting the events under it shows.

## Decision

**An anchor covers a range of events, at most one per workspace per UTC day.** `anchorWorkspace`
(`packages/services/src/vault/anchors.ts`) takes the events since the previous anchor and builds an
RFC 6962 Merkle tree whose leaves are the events' 32-byte hashes. It then signs a statement:

```json
{
  "kind": "triage.audit-anchor/v1",
  "workspace": "…",
  "day": "2026-12-14",
  "from": 1,
  "to": 42,
  "count": 42,
  "root": "<hex>",
  "head": "<hash of event 42>",
  "previous": "<previous anchor's statement hash>",
  "key": "<key id>"
}
```

The statement is canonical JSON (sorted keys), and its Ed25519 signature is over those bytes. Anchors
chain through `previous`, so dropping one breaks the next. The `audit.anchored` event is appended
after its anchor and goes into the next one.

**Keys.** `TRIAGE_SIGNING_SEED` holds a 32-byte seed (base64). The key id is the first 16 hex
characters of the public key's SHA-256. `TRIAGE_TRUSTED_KEYS` lists earlier public keys, so anchors
signed before a rotation still verify. `/v1/audit/keys` serves the public keys as PEM. Ed25519 is
`@noble/ed25519`; node's `crypto.verify` checks the same signatures in tests, the way an auditor with
openssl would.

**Rekor, through an adapter** (`rekor.ts`). An anchor becomes a `rekord` v0.0.1 entry: the statement,
its signature and the PEM public key. The adapter talks to Rekor's REST API v1 and verifies what it
gets back itself:

- the inclusion proof, with the same RFC 6962 code as the audit log's own proofs. The entry's UUID
  is the tree id followed by the leaf hash.
- the checkpoint, a signed note (ECDSA P-256 with the log's key, found by the note's key hint).
- the signed entry timestamp, over the canonical `{body, integratedTime, logID, logIndex}`.

`sigstore-js` isn't used. It builds keyless (Fulcio) bundles, and anchors are signed with
TRiage's long-lived key, which a plain `rekord` entry carries without any certificate.

**Fallback.** `TRIAGE_REKOR_ENABLED` defaults to `false`. Off, anchors are signed and kept locally.
When Rekor fails (an outage, a 5xx), the anchor stays local with `rekor_error` set, and the hourly
upkeep retries it later. Demo workspaces never go to Rekor. Posting to the public log publishes the
statement (workspace id, day, counts, hashes; no event content), so it waits for the owner's
approval. The tests run against a fake Rekor (`test/support/fake-rekor.ts`). A real entry fetched
from the public log (`test/fixtures/rekor-entry.json`, entry 100000000) proves that the adapter's
inclusion and checkpoint checks hold against Rekor's own data.

**Verification** (`verifyVault`, `GET /v1/audit/verify`) runs three checks and names the first row
that fails each one:

1. **The chain.** Each event's hash is recomputed and its link to the previous event checked. An
   edited row fails here: "event changed after it was written".
2. **The anchors.** Each anchor's events are re-hashed into a root and compared with the signed
   statement, the signature is checked against the trusted keys, and the anchor chain is followed.
   A rewritten chain passes check 1 and fails here: "events a–b no longer hash to the root signed on
   <day>".
3. **Rekor.** Each recorded entry is fetched and its inclusion proof, checkpoint and timestamp are
   verified, and the entry must hold this anchor's statement.

`GET /v1/audit/events/{seq}/proof` returns one event's audit path to its anchor's signed root, which
the verify page draws.

**Database.** `audit_anchors` is a tenant table with row-level security. The app role may insert
anchors and update only the Rekor columns (`rekor_*`). It can't change a root or delete an anchor.
Two `SECURITY DEFINER` functions, `triage_unanchored_workspaces` and `triage_rekor_pending`, find
work across workspaces for the hourly upkeep without lifting RLS.

## Consequences

- An edit is caught at its row by the chain. A rewrite of the chain is caught by the anchors
  covering it. A rewrite of the anchors themselves is caught by Rekor, once Rekor is on.
- Events from today until tonight's anchor are covered by the chain only. `POST /v1/audit/anchors`
  (admin) anchors on demand, still at most once a day.
- `rekor-cli verify` can check a recorded entry. The CLI and posting to the public log both need the
  owner's approval, so the done-when's Rekor half is written up as pending in the P9 build-log entry.
- Rotating the signing key means adding the old public key to `TRIAGE_TRUSTED_KEYS` first.
