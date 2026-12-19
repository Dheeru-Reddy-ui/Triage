package triage.controls.freeze_test

import data.triage.controls.freeze
import data.triage.fixtures

frozen(i) := object.union(i, {"deploy": {"system": "K4P", "production": true, "freeze": fixtures.year_end}})

urgent_deploy := object.union(fixtures.deploy, {"release": fixtures.urgent_release})

test_no_freeze_nothing_found if {
	count(freeze.findings) == 0 with input as fixtures.deploy
	count(freeze.findings) == 0 with input as fixtures.override
}

test_a_normal_release_waits_for_the_window if {
	found := freeze.findings with input as frozen(fixtures.deploy)
	some f in found
	f.rule == "waits"
	f.level == "warn"
}

test_an_urgent_fix_goes_through_with_a_warning if {
	found := freeze.findings with input as frozen(urgent_deploy)
	some f in found
	f.rule == "urgent"
	f.level == "warn"
	f.message == "K4P is frozen until 2027-01-05T00:00:00Z (Year-end close); this urgent fix goes through the freeze"
}

test_the_policy_can_hold_urgent_fixes_too if {
	found := freeze.findings with input as frozen(urgent_deploy) with data.triage.config.freeze.urgent as "deny"
	some f in found
	f.rule == "urgent"
	not f.level
}

test_the_policy_can_let_urgent_fixes_through_quietly if {
	count(freeze.findings) == 0 with input as frozen(urgent_deploy) with data.triage.config.freeze.urgent as "allow"
}

test_only_an_admin_overrides_a_frozen_window if {
	count(freeze.findings) == 0 with input as frozen(fixtures.override)
	found := freeze.findings with input as frozen(object.union(fixtures.override, {"actor": fixtures.meera}))
	some f in found
	f.rule == "override"
	endswith(f.message, "only admin override a window during a freeze")
}

test_other_overrides_arent_freeze_business if {
	gate := object.union(fixtures.override, {"actor": fixtures.meera, "override": {"stage": "simulate-K4P", "kind": "simulate", "reason": "known finding"}})
	count(freeze.findings) == 0 with input as frozen(gate)
}
