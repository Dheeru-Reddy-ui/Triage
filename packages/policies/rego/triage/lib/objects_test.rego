package triage.lib.objects_test

import data.triage.fixtures
import data.triage.lib.objects

test_patterns_work_as_the_gates_do if {
	objects.matches("ZKST_TEMPLATE*", "zkst_template_sd")
	objects.matches("PROG:ZR_*", "PROG:ZR_SD.X")
	objects.matches("^PROG:ZR_(SD|FI)_", "prog:zr_fi_post")
	not objects.matches("ZKST_TEMPLATE*", "ZKST_SD")
	objects.matches("Z?[1]{2}", "z?[1]{2}")
	not objects.matches("Z?", "ZA")
}

test_critical_objects_tables_and_standard_objects if {
	found := objects.critical with input as object.union(fixtures.deploy, {"items": [
		{"ref": "K4DK900300", "objects": [{"key": "PROG:ZR_FI_POST", "type": "PROG", "name": "ZR_FI_POST", "package": "ZKST_FI"}]},
		{"ref": "K4DK900301", "objects": [{"key": "TABL:TCURR", "type": "TABL", "name": "TCURR", "package": "SFIB"}], "tables": ["t001"]},
		{"ref": "K4DK900302", "objects": [{"key": "PROG:RFBIBL00", "type": "PROG", "name": "RFBIBL00", "package": "FBAS", "standard": true}]},
	]})
	{c.key | some c in found} == {"PROG:ZR_FI_POST", "TABL:TCURR", "TABU:T001", "PROG:RFBIBL00"}
}

test_the_demo_release_changes_nothing_critical if {
	count(objects.critical) == 0 with input as fixtures.deploy
}

test_protected_packages_expand_teams if {
	found := objects.protected with input as object.union(fixtures.deploy, {"items": [{"ref": "K4DK900310", "objects": [{"key": "CLAS:ZCL_TPL", "type": "CLAS", "name": "ZCL_TPL", "package": "ZKST_TEMPLATE_SD"}]}]})
	some p in found
	p.owners == {"MARCO", "LENA"}
	p.package == "ZKST_TEMPLATE_SD"
}
