# Data sources

TRiage runs on real, public code as well as on the seeded Kestrel landscape (plan principle 5, phase
P2). Every source is a public GitHub repository pinned to a commit in
[`data/sources.json`](../data/sources.json). `pnpm ingest fetch` clones them into `data/repos/`
(not committed); `pnpm ingest build` turns them into the catalog in `data/catalog/` (not committed)
without touching the network. Nothing from these repositories is executed: files are read from git's
object store and parsed.

## Sources, licenses and attribution

| Id                    | Repository                                                                                                              | Pinned commit | License    | Copyright                                                               | What TRiage reads                                                                         |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------- | ---------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `abapgit`             | [abapGit/abapGit](https://github.com/abapGit/abapGit)                                                                   | `70746529`    | MIT        | © 2014 abapGit Contributors                                             | `src/` in abapGit format and the full first-parent history (5,596 commits, 42 tags)       |
| `abap2xlsx`           | [abap2xlsx/abap2xlsx](https://github.com/abap2xlsx/abap2xlsx)                                                           | `ec592a41`    | Apache-2.0 | abap2xlsx contributors                                                  | `src/` and its history                                                                    |
| `ajson`               | [sbcgua/ajson](https://github.com/sbcgua/ajson)                                                                         | `6ea44320`    | MIT        | © 2020 Alexander Tsybulsky                                              | `src/` and its history                                                                    |
| `abap-logger`         | [ABAP-Logger/ABAP-Logger](https://github.com/ABAP-Logger/ABAP-Logger)                                                   | `1c644a68`    | MIT        | © 2017 Eric Peterson                                                    | `src/` and its history                                                                    |
| `abap-openapi`        | [abap-openapi/abap-openapi](https://github.com/abap-openapi/abap-openapi)                                               | `e63a4c51`    | MIT        | © 2021 abap-openapi                                                     | `src/` and its history                                                                    |
| `cpi-recipes`         | [SAP/apibusinesshub-integration-recipes](https://github.com/SAP/apibusinesshub-integration-recipes)                     | `4f0817ed`    | Apache-2.0 | SAP SE or an SAP affiliate company and contributors                     | iFlow and content-package archives under `Recipes/` up to 1 MB each (133 of 191 archives) |
| `cap-sflight`         | [SAP-samples/cap-sflight](https://github.com/SAP-samples/cap-sflight)                                                   | `91ebcaec`    | Apache-2.0 | SAP SE or an SAP affiliate company and contributors                     | `mta.yaml` and the CDS model                                                              |
| `cap-risk-management` | [SAP-archive/cloud-cap-risk-management](https://github.com/SAP-archive/cloud-cap-risk-management) (archived SAP sample) | `c32ad055`    | Apache-2.0 | SAP SE or an SAP affiliate company and contributors                     | CDS models and the `API_BUSINESS_PARTNER.edmx` OData contract under `templates/`          |
| `cloudification`      | [SAP/abap-atc-cr-cv-s4hc](https://github.com/SAP/abap-atc-cr-cv-s4hc)                                                   | `b59b7b98`    | Apache-2.0 | © 2020-2023 SAP SE or an SAP affiliate company and project contributors | `src/objectReleaseInfo_PCELatest.json`, `src/objectClassifications_SAP.json`              |

Full commit ids are in `data/sources.json`. The license texts ship with each clone (`LICENSE`,
`LICENSES/`, `NOTICE`, `REUSE.toml`), and the fetch step always fetches them.

What the licenses ask of us:

- **MIT** (abapGit, ajson, ABAP Logger, abap-openapi): keep the copyright and permission notice with
  copies of substantial portions. TRiage does not redistribute these repositories; the demo shows
  excerpts of their code in reviews with the repository, commit and file named, and this page
  carries the notices.
- **Apache-2.0** (abap2xlsx and the SAP repositories): keep the license and NOTICE with
  redistributions and mark changes. TRiage redistributes none of their files; derived data (the
  catalog) stays out of git and names its source commit.
- Commit authors appear in the replayed history as transport owners (an upper-case user name
  derived from the git author name) and, in full, in the transport's attributes, the way `git log`
  shows them. Author e-mail addresses are never read.

## How the code becomes a landscape

- **Objects and versions.** abapGit file names give each object (`zcl_x.clas.locals_imp.abap` belongs
  to `CLAS:ZCL_X`); folders give packages (`PREFIX` folder logic under a root package in the customer
  namespace: `ZABAPGIT`, `ZABAP2XLSX`, `ZAJSON`, `ZABAP_LOGGER`, `ZOPENAPI`). Function modules are
  objects of their own (`FUNC`), with their signature from the group's XML. A version is the set of
  blob ids of an object's files after a commit; the git repository is the content store, and a
  version's files are loaded only when a review needs them.
- **Transports.** Each first-parent commit that changes objects is one released transport from DEV
  (`K4DK9xxxxx`, numbered in commit order across repositories): a merged pull request is one
  transport, diffed against its first parent. Owner, export time, description (the subject, at most
  60 characters) and ticket (`GH-<number>` from the pull request or issue the message names) come
  from the commit.
- **Systems.** DEV (K4D) is at HEAD. QAS (K4Q) is at each repository's second-latest release point
  (tag N-1) and PRD (K4P) at the third-latest (tag N-2); a change reached QAS when the first release
  containing it was cut, and PRD one release later. Repositories with fewer than three tags on the
  first-parent line (ABAP Logger, abap-openapi) get a synthetic release point every 15 changes.

## What the build produced (2026-12-15)

| Measure                                                    | Value                                                                                            |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| ABAP objects (distinct, whole history)                     | 1,388 (990 exist at HEAD)                                                                        |
| ABAP object versions                                       | 19,964                                                                                           |
| Replayed transports                                        | 5,122 (543 not yet in QAS, 936 not yet in PRD)                                                   |
| iFlows parsed                                              | 325, from 133 archives (content packages unpacked), plus 16 value mappings                       |
| iFlow adapters / steps / scripts / externalized parameters | 1,005 / 7,783 / 726 / 3,483                                                                      |
| MTA descriptors                                            | 1 (6 modules, 5 resources)                                                                       |
| CDS files / entities / services                            | 19 / 21 / 3                                                                                      |
| EDMX contracts / entity types                              | 1 / 36                                                                                           |
| Cloudification Repository entries                          | 54,126 (43,611 released, 8,505 classic API, 1,227 not to be released, 310 deprecated, 473 noAPI) |

The plan's P2 target of "more than 3,000 objects" assumed more code than the five named repositories
hold: they define 1,388 distinct objects over their whole history. Transports (5,122) and object
versions (19,964) are well above target. See the P2 entry in [build-log.md](build-log.md).

## Daily Cloudification sync

`pnpm ingest sync-cr` fetches the latest commit of the Cloudification Repository, rebuilds its
catalog and writes what changed since the previous catalog to
`data/catalog/cloudification-changes/<day>-<commit>.json` (added, removed, re-classified objects and
changed successors). It runs every day in two places: the `cloudification-sync` GitHub workflow and
the `triage-cloudification-sync` CronJob in the Helm chart (`ingest.schedule`). The pin in
`data/sources.json` moves only through a reviewed commit (`--pin`), so evaluations and the demo stay
reproducible.
