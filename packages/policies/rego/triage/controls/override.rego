# Overrides: a release manager goes past a gate's block or a change window with a reason, but the
# release policy's own denial is overridden only by the roles in config.override.policy_roles.
# Otherwise one override would undo every control in this pack.
package triage.controls.override

import data.triage.config

findings contains f if {
	input.point == "override"
	some s in input.release.stages
	s.id == input.override.stage
	s.kind == "policy"
	not input.actor.role in config.override.policy_roles
	f := {
		"rule": "policy_stage",
		"message": sprintf("only %s override the release policy's denial", [concat(" or ", config.override.policy_roles)]),
		"subject": input.override.stage,
	}
}
