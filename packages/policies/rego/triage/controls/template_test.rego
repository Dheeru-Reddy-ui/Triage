package triage.controls.template_test

import data.triage.controls.template
import data.triage.fixtures

template_change(author) := object.union(fixtures.deploy, {"items": [{
	"ref": "K4DK900310",
	"author": author,
	"owners": [author],
	"objects": [{"key": "CLAS:ZCL_TPL_PRICING", "type": "CLAS", "name": "ZCL_TPL_PRICING", "package": "ZKST_TEMPLATE_SD"}],
}]})

test_the_demo_release_passes if {
	count(template.findings) == 0 with input as fixtures.deploy
}

test_an_owner_may_change_a_template_object if {
	count(template.findings) == 0 with input as template_change("MARCO")
}

test_anyone_else_may_not if {
	found := template.findings with input as template_change("PRIYA")
	some f in found
	f.rule == "owner"
	f.subject == "K4DK900310"
	contains(f.message, "PRIYA isn't one of its owners (LENA, MARCO)")
}

test_a_task_owner_outside_the_team_counts_too if {
	input_with_owner := object.union(template_change("MARCO"), {"items": [object.union(template_change("MARCO").items[0], {"owners": ["MARCO", "OMAR"]})]})
	found := template.findings with input as input_with_owner
	some f in found
	contains(f.message, "OMAR isn't one of its owners")
}
