package triage.controls.override_test

import data.triage.controls.override
import data.triage.fixtures

policy_override(actor) := object.union(fixtures.override, {
	"actor": actor,
	"override": {"stage": "policy-K4P", "kind": "block", "reason": "Signed off on paper; the passkey was lost"},
})

test_a_window_or_a_gate_is_not_this_controls_business if {
	count(override.findings) == 0 with input as fixtures.override
	count(override.findings) == 0 with input as object.union(fixtures.override, {"actor": fixtures.meera})
}

test_only_an_admin_overrides_the_policy if {
	count(override.findings) == 0 with input as policy_override(fixtures.kiran)
	found := override.findings with input as policy_override(fixtures.meera)
	some f in found
	f.rule == "policy_stage"
	f.subject == "policy-K4P"
	f.message == "only admin override the release policy's denial"
}

test_the_roles_are_configurable if {
	found := override.findings with input as policy_override(fixtures.kiran)
		with data.triage.config.override.policy_roles as ["release_manager"]
	count(found) == 1
	count(override.findings) == 0 with input as policy_override(fixtures.meera)
		with data.triage.config.override.policy_roles as ["release_manager", "admin"]
}

test_other_points_are_not_overrides if {
	count(override.findings) == 0 with input as fixtures.deploy
	count(override.findings) == 0 with input as fixtures.approve
}
