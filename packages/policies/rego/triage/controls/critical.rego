# Critical objects: a release that changes one (a pattern the landscape or this policy names, a
# critical table, an SAP standard object) needs an approval by each role in
# config.critical.approvers before production, and never goes out as an urgent fix.
package triage.controls.critical

import data.triage.config
import data.triage.lib.objects

findings contains f if {
	input.point == "deploy"
	input.release.kind == "urgent"
	some c in objects.critical
	f := {
		"rule": "urgent",
		"message": sprintf("%s changes critical object %s (%s), which an urgent fix can't; ship it in a normal release", [c.item, c.key, c.why]),
		"subject": c.item,
	}
}

findings contains f if {
	input.point == "deploy"
	count(objects.critical) > 0
	some role in config.critical.approvers
	not approved_by(role)
	f := {
		"rule": "approval",
		"message": sprintf("the release changes critical objects (%s), which need an approval by %s", [concat(", ", {c.key | some c in objects.critical}), role]),
		"subject": role,
	}
}

approved_by(role) if {
	some a in input.approvals
	a.role == role
	a.decision == "approve"
}
