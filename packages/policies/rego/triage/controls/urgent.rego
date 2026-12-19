# Urgent fixes: the short route (one approval, no window, a review after) is for small changes. An
# urgent fix holds at most config.urgent.max_items changes and needs an approval by each role in
# config.urgent.approvers before it deploys.
package triage.controls.urgent

import data.triage.config

urgent if input.release.kind == "urgent"

findings contains f if {
	urgent
	input.point == "deploy"
	count(input.items) > config.urgent.max_items
	f := {
		"rule": "size",
		"message": sprintf("an urgent fix holds at most %d changes; this one holds %d", [config.urgent.max_items, count(input.items)]),
		"subject": input.release.id,
	}
}

findings contains f if {
	urgent
	input.point == "deploy"
	some role in config.urgent.approvers
	not approved_by(role)
	f := {
		"rule": "approval",
		"message": sprintf("an urgent fix needs an approval by %s before it deploys", [role]),
		"subject": role,
	}
}

approved_by(role) if {
	some a in input.approvals
	a.role == role
	a.decision == "approve"
}
