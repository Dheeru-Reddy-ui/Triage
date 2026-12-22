# Test evidence: approvals by the roles in config.evidence.roles attach evidence, test runs or a
# link. When the release's changes list affected tests, the evidence shows each of them passed.
package triage.controls.evidence

import data.triage.config

# The tests the release's changes affect.
affected := {t.id | some item in input.items; some t in object.get(item, "tests", [])}

# The approvals to check: the one being given, or those recorded before a deploy.
checked contains a if {
	input.point == "approve"
	a := input.approval
	a.decision == "approve"
	a.role in config.evidence.roles
}

checked contains a if {
	input.point == "deploy"
	some a in input.approvals
	a.decision == "approve"
	a.role in config.evidence.roles
}

# A custom normal route must not bypass verification by omitting its QA stage.
findings contains f if {
	input.point == "deploy"
	input.deploy.production
	input.release.kind == "normal"
	config.evidence.affected_tests
	count(affected) > 0
	count(checked) == 0
	f := {
		"rule": "missing",
		"message": "production requires a test evidence approval for the affected tests",
		"subject": input.release.id,
	}
}

findings contains f if {
	some a in checked
	not has_evidence(a)
	f := {
		"rule": "missing",
		"message": sprintf("%s approvals attach test evidence, and %s's (%s) has none", [a.role, a.by.name, a.stage]),
		"subject": a.stage,
	}
}

findings contains f if {
	config.evidence.affected_tests
	some a in checked
	has_evidence(a)
	some test in affected
	not passed(a, test)
	f := {
		"rule": "affected_test",
		"message": sprintf("the evidence on %s shows no passing run of %s, which the release affects", [a.stage, test]),
		"subject": a.stage,
	}
}

has_evidence(a) if count(object.get(a, ["evidence", "runs"], [])) > 0

has_evidence(a) if {
	link := object.get(a, ["evidence", "link"], "")
	is_string(link)
	link != ""
}

passed(a, test) if {
	some run in a.evidence.runs
	run.test == test
	run.result == "passed"
}
