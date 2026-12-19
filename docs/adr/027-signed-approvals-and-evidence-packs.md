# ADR-027: Approvals are signed with the approver's passkey over the manifest, and evidence packs check without TRiage

- Status: accepted
- Date: 2026-12-18

## Context

Plan P9 asks for passkey-signed approvals, "a WebAuthn assertion whose challenge = SHA-256 of release
manifest", and for evidence pack v2: v1's PDF, a JSON manifest and signatures, and a one-click
bundle for auditors. The release policy (ADR-025) already has a signatures control: CAB approvals
must be signed, and the signature must cover the release's manifest hash. Until now nothing could
produce such a signature, so the control could only deny.

People already register passkeys to sign in (Better Auth's passkey plugin, P6). Approvals happen in
the browser (the release page), on a phone (signed approval links, P8), and in Slack and Teams.

## Decision

**The challenge is the manifest hash itself.** `approvalOptions` returns WebAuthn request options
whose challenge is the 32 bytes of the release's manifest hash, with the approver's own registered
passkeys as `allowCredentials` and `userVerification: "required"`. The browser runs the ceremony with
`@simplewebauthn/browser` and posts the assertion with the decision. `verifySigned`
(`packages/services/src/releases/passkeys.ts`) checks it with `@simplewebauthn/server`: the passkey
belongs to the person deciding, the challenge is this manifest's hash, the origin and RP ID are
TRiage's web app (`TRIAGE_PUBLIC_URL`), the person was verified, and the signature counter moved on.
The policy then sees `approval.signed = {verified, manifest_hash, credential}`.

**A signature counts once.** The challenge is not a fresh nonce, so the same assertion would verify
again for the same manifest. Three things stop a replay: the credential must belong to the
authenticated person, the stored counter must advance (for authenticators that count), and the
SHA-256 of each signature is stored with its approval and refused if it appears again on the release.
That last check is what keeps an urgent fix's CAB signature from also counting for its post-deploy
review.

**The approval keeps what an auditor needs.** `approvals.assertion` holds the whole assertion
(client data, authenticator data, signature), the passkey's COSE public key as registered, the RP
ID, the origin and the counter. Checking it later needs no TRiage: the client data's challenge is the
manifest hash, the authenticator data starts with SHA-256 of the RP ID, and the signature verifies
over the authenticator data and the client data's hash.

**Where a passkey is needed, the form asks for one.** The release page and the phone page show "Approve
with passkey" for stages whose role the policy's signatures control covers, from the active pack's
configuration (`approvalNeeds`): required when the control denies, recommended when it only warns.
Someone with no passkey yet gets "Add a passkey and sign", which runs Better Auth's registration and
then signs. QA stages show evidence fields (a link, or tests and results) the same way. Slack and
Teams can't run a WebAuthn ceremony, so a stage that requires a signature can't be approved there: the
policy refuses it and says why.

**An evidence pack is a zip that checks itself.** `buildEvidencePack`
(`packages/services/src/vault/evidence.ts`) writes:

- `evidence.json`: the record (`triage.release-evidence/v2`): the release, manifest and hash, items,
  stages, approvals with their passkey proofs, the policy's decisions with the input each was given,
  overrides, deploys, rollbacks, messages, and the release's audit events with Merkle proofs to their
  daily anchors.
- `evidence.pdf`: the same, to read (pdfkit).
- `verify.mjs`: a Node script with no dependencies that checks all of it.
- `VERIFY.md`: how, and how to check by hand with OpenSSL.
- `public-key.pem`: TRiage's Ed25519 key.
- `manifest.json`: every file above with its SHA-256 and size.
- `manifest.sig`: TRiage's Ed25519 signature over `manifest.json`.

`verify.mjs` checks the signature, every file's hash, that the manifest hashes to the hash every
approval names, every passkey assertion (ES256, RS256 and EdDSA keys, decoded from COSE with a small
CBOR reader), every policy decision's input hash, and every audit event's hash and inclusion proof to
an anchor signed with a key the pack lists. It prints one line per check and exits 1 if any fails.

**Packs are stored and audited.** The bundle, its file list, its signature and the key id go into
`evidence_packs`, which the app's database role can insert into but not change; building one is an
`evidence.packed` event. `checkEvidencePack` checks a stored pack again against the keys TRiage
trusts now. Anyone who reads the audit log (admin, release manager, CAB, auditor, or a token with
`audit:read`) can build one with one click on the release page.

**Bundling.** The API ships as one esbuild bundle. pdfkit 0.21 registers its standard fonts from
modules (`registerStdFonts`), so no font files are needed; the one data file left,
unicode-properties' `data.trie`, is copied next to the bundle (`apps/api/scripts/copy-assets.mjs`).
pdfkit's ESM build imports `createRequire`, so the bundle's banner imports it under another name.

## Consequences

- A CAB approval proves who approved and exactly what: change one item and the hash, and every
  signature over the old one, stop matching.
- An auditor needs Node 18 or OpenSSL 3 and the zip; no TRiage account, API or database.
- Releases whose policy requires signatures can't be approved from Slack, Teams or e-mail links. The
  phone page signs with the phone's passkey.
- The deterministic challenge means the assertion alone doesn't prove when it was made; the approval's
  time comes from TRiage's record and the audit chain, which the daily anchor fixes in place.
- Each pack stores its bundle (tens of kilobytes for a typical release). The plan's object storage
  (OCI) can take them over later without changing the format.
