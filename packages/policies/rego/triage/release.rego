# TRiage's release policy (plan P9): six controls (template protection, critical objects, urgent
# fixes, conditional workflows, digital signatures, test evidence), separation of duties, change
# freezes, tickets, who may override the policy itself, and clean core (P10: no Level D on the way
# to production). TRiage asks for `decision` when someone approves a stage, when someone
# overrides a gate, and in a release's policy stage before production. data.triage.config.controls
# sets each control to deny, warn or off.
#
# The input:
#   point      "approve", "override" or "deploy"
#   now        the time of the decision (RFC 3339)
#   actor      who approves, overrides or deploys: {key, name, role, sap}
#   release    {id, name, kind ("normal" or "urgent"), manifest_hash, created_by, stages: [{id, kind, role, system}]}
#   items      the changes: [{ref, kind, ticket, description, author, owners, tables,
#              objects: [{key, type, name, package, standard, clean_core: {level, introduced,
#              uses, introduced_uses}}], tests: [{id, kind}]}] (clean_core at deploy only)
#   approvals  the approvals so far: [{stage, role, decision ("approve" or "reject"), by, at,
#              signed: {verified, manifest_hash, credential}, evidence: {runs: [{test, result}], link}}]
#   approval   at "approve": the approval being given, shaped like one of approvals
#   override   at "override": {stage, kind, reason}
#   deploy     {system, production, freeze: {reason, until}} (freeze only while one holds the system)
#   landscape  the gate's configuration: {ticket_pattern, critical_tables, critical_objects:
#              [{pattern, severity}], protected_packages: [{pattern, owners}], teams}
package triage.release

import data.triage.config
import data.triage.controls.clean_core
import data.triage.controls.conditional
import data.triage.controls.critical
import data.triage.controls.evidence
import data.triage.controls.freeze
import data.triage.controls.override
import data.triage.controls.signatures
import data.triage.controls.sod
import data.triage.controls.template
import data.triage.controls.ticket
import data.triage.controls.urgent

controls := {
	"template": template.findings,
	"critical": critical.findings,
	"urgent": urgent.findings,
	"conditional": conditional.findings,
	"signatures": signatures.findings,
	"evidence": evidence.findings,
	"sod": sod.findings,
	"freeze": freeze.findings,
	"ticket": ticket.findings,
	"override": override.findings,
	"clean_core": clean_core.findings,
}

mode(name) := object.get(config.controls, name, "deny")

# Every control's findings, each with its control and level (deny or warn).
findings contains object.union(f, {"control": name, "level": level(name, f)}) if {
	some name, found in controls
	mode(name) != "off"
	some f in found
}

level(name, f) := "warn" if {
	mode(name) == "warn"
} else := object.get(f, "level", "deny")

deny contains f if {
	some f in findings
	f.level == "deny"
}

warn contains f if {
	some f in findings
	f.level == "warn"
}

default allow := false

# A control whose package is missing leaves `controls` undefined, and then nothing is allowed.
allow if {
	is_object(controls)
	count(deny) == 0
}

decision := {"allow": allow, "deny": deny, "warn": warn}
