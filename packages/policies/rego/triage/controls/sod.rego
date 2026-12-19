# Separation of duties: whoever wrote a change in the release doesn't approve it, deploy it or
# override its gates. One person gives one approval per release, and an approver doesn't deploy.
package triage.controls.sod

import data.triage.lib.people

verbs := {"approve": "approve", "deploy": "deploy", "override": "override a gate of"}

# The actor does something SoD covers: rejecting your own change is fine.
acting if input.point in {"deploy", "override"}

acting if {
	input.point == "approve"
	input.approval.decision == "approve"
}

findings contains f if {
	acting
	some item in input.items
	people.wrote(input.actor, item)
	f := {
		"rule": "author",
		"message": sprintf("%s wrote %s, so can't %s this release", [input.actor.name, item.ref, verbs[input.point]]),
		"subject": item.ref,
	}
}

findings contains f if {
	input.point == "approve"
	input.approval.decision == "approve"
	some a in input.approvals
	a.decision == "approve"
	a.stage != input.approval.stage
	people.same(a.by, input.actor)
	f := {
		"rule": "one_approval",
		"message": sprintf("%s approved %s already; someone else approves %s", [input.actor.name, a.stage, input.approval.stage]),
		"subject": input.approval.stage,
	}
}

findings contains f if {
	input.point == "deploy"
	some a in input.approvals
	a.decision == "approve"
	people.same(a.by, input.actor)
	f := {
		"rule": "approver_deploys",
		"message": sprintf("%s approved %s, so can't deploy this release", [input.actor.name, a.stage]),
		"subject": a.stage,
	}
}
