# Clean core (plan P10): no Level D in a release headed for production. At deploy, each code object
# of a change carries its clean-core levels from SAP's Cloudification Repository: `level`, the worst
# level its code has, and `introduced`, the worst level of the uses the change adds. Which one counts
# is config.clean_core.scope: "introduced" by default, so legacy code doesn't stop every fix to it,
# or "object". config.clean_core.level is the first level refused, and production_only limits the
# control to deploys to production.
package triage.controls.clean_core

import data.triage.config

findings contains f if {
	input.point == "deploy"
	applies
	some item in input.items
	some o in item.objects
	lv := counted(o)
	refused(lv)
	f := {
		"rule": "level",
		"message": sprintf("%s ships %s at clean-core Level %s (%s); this policy allows Level %s at most%s", [item.ref, o.key, lv, why(o), allowed, where]),
		"subject": o.key,
	}
}

applies if not config.clean_core.production_only

applies if {
	config.clean_core.production_only
	input.deploy.production
}

where := " in production" if {
	config.clean_core.production_only
} else := ""

allowed := object.get({"B": "A", "C": "B", "D": "C"}, config.clean_core.level, "none")

counted(o) := o.clean_core.introduced if {
	config.clean_core.scope == "introduced"
} else := o.clean_core.level

refused(lv) if {
	is_string(lv)
	lv >= config.clean_core.level
}

why(o) := concat(", ", o.clean_core.introduced_uses) if {
	config.clean_core.scope == "introduced"
	count(o.clean_core.introduced_uses) > 0
} else := concat(", ", o.clean_core.uses) if {
	count(o.clean_core.uses) > 0
} else := "its uses of SAP objects"
