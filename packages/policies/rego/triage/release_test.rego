package triage.release_test

import data.triage.fixtures
import data.triage.release

test_the_demo_release_is_allowed if {
	d := release.decision with input as fixtures.deploy
	d.allow
	count(d.deny) == 0
	count(d.warn) == 0
}

test_the_cab_approval_is_allowed if {
	release.allow with input as fixtures.approve
}

test_findings_carry_their_control_and_level if {
	d := release.decision with input as object.union(fixtures.deploy, {"actor": fixtures.priya})
	not d.allow
	some f in d.deny
	f.control == "sod"
	f.level == "deny"
	f.rule == "author"
}

test_a_warning_doesnt_block if {
	frozen := object.union(fixtures.deploy, {"release": fixtures.urgent_release, "deploy": {"system": "K4P", "production": true, "freeze": fixtures.year_end}})
	d := release.decision with input as frozen
	d.allow
	{[f.control, f.rule] | some f in d.warn} == {["freeze", "urgent"]}
}

test_a_control_set_to_warn_doesnt_block if {
	d := release.decision with input as object.union(fixtures.deploy, {"actor": fixtures.priya})
		with data.triage.config.controls.sod as "warn"
	d.allow
	some f in d.warn
	f.control == "sod"
}

test_a_control_set_to_off_finds_nothing if {
	d := release.decision with input as object.union(fixtures.deploy, {"actor": fixtures.priya})
		with data.triage.config.controls.sod as "off"
	d.allow
	count(d.warn) == 0
}

test_every_control_has_a_mode if {
	{name | some name, _ in release.controls} == {name | some name, _ in data.triage.config.controls}
}

test_several_controls_at_once if {
	bad := object.union(fixtures.deploy, {
		"actor": fixtures.priya,
		"items": [object.union(fixtures.pricing_report, {"ticket": ""})],
		"approvals": [object.remove(fixtures.cab_approval, ["signed"])],
	})
	d := release.decision with input as bad
	{f.control | some f in d.deny} == {"sod", "ticket", "signatures"}
}
