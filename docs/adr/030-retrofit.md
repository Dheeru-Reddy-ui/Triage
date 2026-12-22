# ADR 030. Retrofit maintenance imports into an isolated project snapshot

Accepted for the simulator.

## Queue and project state

Kestrel branches a project development system, K5D on N+1, from its initial production snapshot. Existing repository history predates this branch. The sample includes one subsequent QA import with four programs. Other items come from successful N imports into QA or production (RC 0 or 4). The project is separate from the ordinary release route. The simulator does not modify the shared landscape, create SAP transports or write to an external tenant.

The queue is derived from current imports. The same transport and object appear once across stages. Rolling back the last import removes pending work. A rollback does not silently undo a reviewed project edit. A later change to the same object requires manual reconciliation if the last merged maintenance import disappeared.

Each accepted revision records the maintenance and merged sources under workspace RLS. The next comparison uses the previous maintenance source as the common base and the previous project result as the target. The API binds a preview to its workspace, inputs, policy and project revisions. Acceptance rechecks the candidate, locks the workspace, checks for stale data and records the revision and audit entry atomically. The database rejects duplicate acceptance and direct edits to history.

## Safety and review

The automatic classification is a fast-forward or a change already present. Independent edits use a line-based three-way merge. Every write requires a user or token with `changes:write`. For overlapping edits a reviewer can request the reasoner through the workspace router. It receives screened conflict blocks, can choose existing blocks or decline, and cannot write arbitrary source. A caller can also submit explicit block choices. The server reconstructs the candidate and repeats the checks. The merge endpoint accepts no raw patch.

Dictionary and customizing changes, deletions, non-customer objects, protected packages, missing ancestry, oversized inputs and unsupported multi-file objects are held for manual work. abaplint compares the candidate with the project context and checks for new errors in dependents. Detected ABAP Unit tests require a successful runner result. No live runner ships with this simulator. The service test injects success and failure. The Bridge must supply real execution and a complete inventory of related tests before production use.

## Operating the feature

Apply migration 0008 with the normal database migration step. Development applies migrations on startup. Open `/app/retrofit` in a sample workspace. Inspect the returns report to see a rate change combined with a project-only output label. The template report stays manual.

| Endpoint                       | Purpose                                                     |
| ------------------------------ | ----------------------------------------------------------- |
| GET /v1/retrofit               | Queue, project and write capability                         |
| GET /v1/retrofit/{id}          | Three sources and a checked result when available           |
| POST /v1/retrofit/{id}/suggest | Request a checked model suggestion                          |
| POST /v1/retrofit/{id}/merge   | Accept a revision and ordered choices. Refresh on HTTP 409. |

Before live use, replace the sample fork with immutable landscape snapshots and the unit runner with a trusted Bridge adapter. Real deployments also need a reconciliation policy for externally modified project versions and a retention policy for the stored source.
