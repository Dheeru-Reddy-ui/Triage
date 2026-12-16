# ADR-016: Real code ingestion: git as the content store, commits as transports

- Status: accepted
- Date: 2026-12-15

## Context

P2 imports five open-source abapGit repositories with their whole history, CPI iFlow samples, CAP
projects and SAP's Cloudification Repository. Three choices are hard to undo, because the catalog
format, the replayed transport ids and every evaluation on real code depend on them:

- how history becomes transports and system states;
- where file contents live (19,964 object versions over 5,122 transports);
- how sources are fetched and kept reproducible.

The plan's stack table names isomorphic-git for git history.

## Decision

- **Git CLI, not isomorphic-git, for history.** One `git log --first-parent --diff-merges=first-parent
  --raw` call yields every commit's file changes, and `git cat-file --batch` reads blobs in bulk. All
  five repositories replay in about 10 seconds. isomorphic-git stays the choice for the GitHub App
  path (P15), where no git binary is assumed. The ingest image installs git.
- **A merged pull request is one transport.** The replay walks the first-parent line and diffs a merge
  against its first parent: what landed on the main line is what was released together. Commits that
  change no object are not transports.
- **A version names blobs; git is the content store.** A version is `{ file name → blob id }` in
  `meta.blobs`. `hydrate()` loads the files, DDIC definition and attributes of only the versions a
  review can read: what is active in the target and what the queued changes carry. The catalog stays
  small (no contents), and core does not change: a loaded version looks like a seeded one.
- **Function modules are objects.** A function group's XML and includes stay with `FUGR`; each module
  is a `FUNC` with its signature from the group XML. A signature-only change gives the module a new
  version, as a transport would carry it.
- **Release points become systems.** DEV is HEAD, QAS is release N-1, PRD is release N-2. A change
  reached QAS when the first release containing it was cut, and PRD one release later. Tags on the
  first-parent line are release points; with fewer than three, a synthetic point every 15 changes.
- **Pinned, offline builds.** `data/sources.json` pins every source to a commit. Fetching is the only
  step with network access: shallow, blob-less clones for the samples, with only the blobs a source
  needs (some sample paths are not valid on Windows, so nothing is checked out). The build sets
  `GIT_NO_LAZY_FETCH`, so a missing blob is an error, not a silent download. Two builds from the same
  pins produce byte-identical catalogs.
- **CPI archives by content, not name.** Content-package exports hold their artifacts as `<id>_content`
  entries without an extension; the reader looks for the zip signature. The zip reader is our own (no
  dependency): sizes are capped before inflating, and an entry that inflates past its declared size
  is rejected.

## Consequences

- Replayed transports are numbered `K4DK910001` and up, in commit order across repositories. The
  number of a transport stays the same as long as the pins do not move.
- QAS and PRD lag DEV by real release cadence. For abap2xlsx, only 4 of its tags are on the
  first-parent line, so its PRD sits at v7.1.0.
- The five named repositories define 1,388 distinct objects, short of the plan's 3,000. Reaching it
  means more repositories, which is a data decision, not a design one.
- The Cloudification catalog maps CR object types to TRiage keys (`CDS_STOB` → `DDLS`) and assigns
  clean-core levels A to D (released, classic API, internal, `noAPI`). M9 (P10) builds on that mapping.
