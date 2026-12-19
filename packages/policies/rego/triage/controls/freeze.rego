# Change freezes: the change calendar holds production in a freeze. A normal release waits for it in
# its window stage. An urgent fix goes through as config.freeze.urgent says (allow, warn or deny),
# and only the roles in config.freeze.override_roles override a window during a freeze.
package triage.controls.freeze

import data.triage.config

freeze := input.deploy.freeze if is_object(input.deploy.freeze)

findings contains f if {
	input.point == "deploy"
	input.release.kind == "urgent"
	freeze
	config.freeze.urgent == "warn"
	f := {
		"rule": "urgent",
		"message": sprintf("%s is frozen until %s (%s); this urgent fix goes through the freeze", [input.deploy.system, freeze.until, freeze.reason]),
		"subject": input.deploy.system,
		"level": "warn",
	}
}

findings contains f if {
	input.point == "deploy"
	input.release.kind == "urgent"
	freeze
	config.freeze.urgent == "deny"
	f := {
		"rule": "urgent",
		"message": sprintf("%s is frozen until %s (%s), and urgent fixes wait for the freeze too", [input.deploy.system, freeze.until, freeze.reason]),
		"subject": input.deploy.system,
	}
}

findings contains f if {
	input.point == "deploy"
	input.release.kind != "urgent"
	freeze
	f := {
		"rule": "waits",
		"message": sprintf("%s is frozen until %s (%s); the release's window waits for the freeze to end", [input.deploy.system, freeze.until, freeze.reason]),
		"subject": input.deploy.system,
		"level": "warn",
	}
}

findings contains f if {
	input.point == "override"
	input.override.kind == "window"
	freeze
	not input.actor.role in config.freeze.override_roles
	f := {
		"rule": "override",
		"message": sprintf("%s is frozen until %s (%s); only %s override a window during a freeze", [input.deploy.system, freeze.until, freeze.reason, concat(" or ", config.freeze.override_roles)]),
		"subject": input.override.stage,
	}
}
