package triage.controls.conditional_test

import data.triage.controls.conditional
import data.triage.fixtures

ddic_change := {"ref": "K4DK900320", "ticket": "SD-1070", "author": "OMAR", "objects": [{"key": "TABL:ZSD_PRICE_COND", "type": "TABL", "name": "ZSD_PRICE_COND", "package": "ZKST_SD"}]}

role_change := {"ref": "K4DK900321", "ticket": "SEC-12", "author": "OMAR", "objects": [{"key": "ACGR:Z_SD_PRICING", "type": "ACGR", "name": "Z_SD_PRICING", "package": "ZKST_SEC"}]}

test_the_demo_release_passes if {
	count(conditional.findings) == 0 with input as fixtures.deploy
}

test_a_ddic_change_with_qa_passes if {
	count(conditional.findings) == 0 with input as object.union(fixtures.deploy, {"items": [ddic_change]})
}

test_a_ddic_change_needs_qa if {
	found := conditional.findings with input as object.union(fixtures.deploy, {"items": [ddic_change], "approvals": [fixtures.cab_approval]})
	some f in found
	f.rule == "ddic"
	f.message == "the release changes DDIC objects (TABL:ZSD_PRICE_COND), which need an approval by qa"
}

test_an_urgent_ddic_change_has_no_qa_stage if {
	found := conditional.findings with input as object.union(fixtures.deploy, {"release": fixtures.urgent_release, "items": [ddic_change], "approvals": [fixtures.cab_approval]})
	some f in found
	endswith(f.message, "; the release's route has no approval stage for that role")
}

test_a_role_change_needs_an_admin if {
	found := conditional.findings with input as object.union(fixtures.deploy, {"items": [role_change]})
	{[f.rule, f.subject] | some f in found} == {["authorizations", "admin"]}
}

test_rules_can_name_packages if {
	found := conditional.findings with input as fixtures.deploy
		with data.triage.config.conditional.rules as [{"name": "pricing", "label": "pricing objects", "packages": ["ZKST_SD"], "approvers": ["release_manager"]}]
	fixtures.rules(found) == {"pricing"}
}
