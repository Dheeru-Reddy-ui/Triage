# Conditional workflows: what a release changes decides who approves it. Each rule in
# config.conditional.rules names object types or packages, and the roles that approve a release that
# changes any of them. A route without an approval stage for such a role can't deploy.
package triage.controls.conditional

import data.triage.config
import data.triage.lib.objects

findings contains f if {
	input.point == "deploy"
	some rule in config.conditional.rules
	hits := {c.key | some c in objects.changed; applies(rule, c)}
	count(hits) > 0
	some role in rule.approvers
	not approved_by(role)
	f := {
		"rule": rule.name,
		"message": sprintf("the release changes %s (%s), which need an approval by %s%s", [rule.label, concat(", ", hits), role, no_stage(role)]),
		"subject": role,
	}
}

applies(rule, c) if c.type in object.get(rule, "types", [])

applies(rule, c) if {
	some pattern in object.get(rule, "packages", [])
	objects.matches(pattern, c.package)
}

approved_by(role) if {
	some a in input.approvals
	a.role == role
	a.decision == "approve"
}

no_stage(role) := "; the release's route has no approval stage for that role" if {
	not has_stage(role)
} else := ""

has_stage(role) if {
	some s in input.release.stages
	s.kind == "approval"
	s.role == role
}
