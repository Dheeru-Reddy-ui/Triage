package triage.controls.urgent_test

import data.triage.controls.urgent
import data.triage.fixtures

urgent_deploy := object.union(fixtures.deploy, {"release": fixtures.urgent_release, "approvals": [fixtures.cab_approval]})

test_a_small_cab_approved_urgent_fix_passes if {
	count(urgent.findings) == 0 with input as urgent_deploy
}

test_a_normal_release_isnt_checked if {
	count(urgent.findings) == 0 with input as object.union(fixtures.deploy, {"items": [fixtures.pricing_class, fixtures.pricing_class, fixtures.pricing_class, fixtures.pricing_class]})
}

test_an_urgent_fix_holds_few_changes if {
	big := object.union(urgent_deploy, {"items": [fixtures.pricing_class, fixtures.pricing_report, fixtures.pricing_class, fixtures.pricing_report]})
	found := urgent.findings with input as big
	some f in found
	f.rule == "size"
	f.message == "an urgent fix holds at most 3 changes; this one holds 4"
}

test_an_urgent_fix_needs_the_cab if {
	found := urgent.findings with input as object.union(urgent_deploy, {"approvals": []})
	fixtures.rules(found) == {"approval"}
}

test_a_rejection_isnt_an_approval if {
	rejected := object.union(fixtures.cab_approval, {"decision": "reject"})
	found := urgent.findings with input as object.union(urgent_deploy, {"approvals": [rejected]})
	fixtures.rules(found) == {"approval"}
}
