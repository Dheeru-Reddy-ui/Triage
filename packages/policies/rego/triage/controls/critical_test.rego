package triage.controls.critical_test

import data.triage.controls.critical
import data.triage.fixtures

fi_change := {"ref": "K4DK900300", "ticket": "FI-77", "author": "OMAR", "objects": [{"key": "PROG:ZR_FI_POST", "type": "PROG", "name": "ZR_FI_POST", "package": "ZKST_FI"}]}

test_nothing_critical_nothing_found if {
	count(critical.findings) == 0 with input as fixtures.deploy
}

test_a_cab_approved_critical_change_passes if {
	count(critical.findings) == 0 with input as object.union(fixtures.deploy, {"items": [fi_change]})
}

test_a_critical_change_without_the_cab_is_denied if {
	found := critical.findings with input as object.union(fixtures.deploy, {"items": [fi_change], "approvals": [fixtures.qa_approval]})
	fixtures.rules(found) == {"approval"}
	some f in found
	f.subject == "cab"
	contains(f.message, "PROG:ZR_FI_POST")
}

test_an_urgent_fix_cant_change_a_critical_object if {
	found := critical.findings with input as object.union(fixtures.deploy, {"release": fixtures.urgent_release, "items": [fi_change], "approvals": [fixtures.cab_approval]})
	fixtures.rules(found) == {"urgent"}
}

test_the_policy_can_name_critical_objects_of_its_own if {
	found := critical.findings with input as object.union(fixtures.deploy, {"approvals": []})
		with data.triage.config.critical.objects as ["PROG:ZR_SD_*"]
	fixtures.rules(found) == {"approval"}
}

test_only_named_roles_approve_critical_changes if {
	found := critical.findings with input as object.union(fixtures.deploy, {"items": [fi_change]})
		with data.triage.config.critical.approvers as ["cab", "admin"]
	{f.subject | some f in found} == {"admin"}
}
