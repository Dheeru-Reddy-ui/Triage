# ADR-029: iFlow packages and MTAs go through the gate, with each stage's parameter values

- Status: accepted
- Date: 2026-12-20

## Context

Plan P11 (problem 6, module M6) asks for an iFlow model with a semantic diff; 10 CPI rules; a manager
for externalized parameters per environment, with validation and drift checks; business-change
bundles that group ABAP, iFlow and MTA changes; an MTA diff and an OData contract diff (EDMX or CDS),
where "a removed property, a narrowed type or a changed key means BLOCK"; artifact versions for
backup and rollback; and 40 golden CPI/BTP cases. It is done when those cases pass and "the contract
diff catches every breaking-change mutation in the tests".

P8 already releases iFlow packages and MTAs (`cpi_package`, `mta_archive`), but nothing reviewed them.
An iFlow's behaviour in a stage depends on more than its archive: each `{{parameter}}` takes the value
the stage's tenant holds, so the same version can be fine in QAS and wrong in PRD.

## Decision

**Integration content is reviewed by the gate, like a transport.** A change carries objects of type
IFLW (an iFlow, from a CPI package), MTAR (an MTA descriptor) or EDMX (an OData contract), each with
its parsed model in the object version's `meta`. `integrationGate`
(`packages/core/src/integration.ts`) compares each one with what the target stage runs now and
returns the gate's result: findings of check `cpi_rules`, `mta_diff` or `odata_contract`, and the
worst severity as the decision. The 14 ABAP checks don't run on them, and the gate's decisions for
transports don't change. Integration reviews don't call the AI reviewer, so they spend no AI quota.

**The CPI rules see the values the target tenant would use.** `checkIflow`
(`packages/core/src/cpi/rules.ts`) resolves each placeholder through the parameter manager's value for
the stage, then the tenant's, then the archive's. The 10 rules follow the plan's list. Each finding
points at an adapter, step, script line or parameter. A credential found is never echoed: the
excerpt says where it is, not what it is. Two rules needed care to stay quiet on SAP's samples:

- A non-production endpoint (rule 1) only matters in a package headed for PRD. A host counts as
  non-production when one of its labels says so (`qa`, `test`, `dev`, `sandbox` and the like), when
  it is a reserved name (`example.com`, `.test`, `.invalid`, `localhost`), or when another stage
  already uses it.
- Payload logging (rule 2) fires on tracing (`ServerTrace`, or a Trace or Debug log level) and on a
  script that attaches the payload to the message log. It follows the script's guard to its switch:
  most of SAP's recipes attach the payload only when a property is on, so the rule fires only when
  the attachment is unguarded or the switch is on for the target.

**The OData contract diff works on what a consumer sees.** EDMX (V2 and V4) and CAP services in CDS
become the same `Contract`: entity sets with typed properties, keys and navigation, plus operations.
A CAP projection is resolved through the entity it projects: its column list, aliases and
`excluding`. `diffContract` (`packages/core/src/btp/contract.ts`) blocks on a removed set, property,
navigation or operation; a changed key; any change of a primitive type; a shorter maximum length or a
smaller precision or scale; a property that may no longer be null; an operation's parameter that is
removed, retyped or newly required; or an operation's return type changing. A new property that must be sent and a property that may now be
null are warnings. Additions and longer or more precise fields are compatible (INFO): SAP's release
contract treats field extensions as compatible.

**The MTA diff follows the deployer.** `diffMta` (`packages/core/src/btp/mta.ts`) first checks the new
descriptor on its own: a requirement that nothing provides blocks, also on a first deploy. Against the
deployed descriptor:

- A lower version blocks, as the deployer's default version rule (SAME_HIGHER) would. The same
  version with any other change warns, because backups and rollbacks are keyed by version.
- A resource's service changing, or a requirement that no longer resolves, blocks. So does a removed
  scope that a role template still references: XSUAA rejects the update.
- A plan change, a removed resource, a removed role collection and any other removed scope warn.

**The parameter manager holds values per workspace and stage, never secrets.** A value set for a stage
replaces what the stage's tenant holds, in every review and deploy of the package
(`packages/services/src/integration`). Each value is validated against what the iFlow's properties
expect: a URL for an endpoint, true or false for a switch. A credential parameter takes only the name
of the security artifact that holds the secret: a value not shaped like such a name is refused.
Every change is in the audit log. Drift checks name the parameter another stage sets and this one
doesn't, an endpoint two stages share, and a value that differs from what the stage has deployed.

**A business change is a ticket's integration change with what goes with it.** It is two or more
changes on one ticket, at least one of them an iFlow package or an MTA. A ticket of transports alone is
TMS's to group and sequence. It is ready for a stage when none of its changes blocks there. Releases
don't enforce the grouping: a release may carry part of a business change, as P8's planner does when it
plans transports alone.

**What a deploy replaces is copied first, and the copy is never rewritten.** Before a deploy replaces
a stage's iFlow package or MTA, the running version's content (the iFlow models, or the descriptor
with its files) and the parameter values in effect go into `artifact_backups`. The copy is hashed, and
the table grants no UPDATE or DELETE. A rollback restores that copy, not whatever the catalog now
calls the same version number. If the hash no longer matches, the rollback refuses. Release workflow
revision 2 reviews iFlow packages and MTAs at each stage. A run submitted under revision 1 replays
as it ran.

## Consequences

- Golden set G grows to 210: 28 CPI cases and 12 BTP cases on top of 152 gate and 18 planner cases.
- Set I (`pnpm evals:integration`) checks the contract diff, the CPI rules and the MTA diff with
  mutations of SAP's own content ([evals](../evals.md)). Its oracle for CAP services reads the CDS text
  independently of the product's CDS reader.
- Without a connection to a real Integration Suite tenant, the tenant values are the sample
  landscape's. Reading a real tenant's parameters needs an OAuth client for its API, which needs the
  owner's go-ahead.
- An xsuaa resource's scopes are compared when its xs-security.json is part of the MTA's files. Set I
  doesn't mutate scopes: the sample's xs-security.json is not in the local clone. The unit tests
  cover them.
