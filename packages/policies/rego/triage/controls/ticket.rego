# Tickets: every change in a release names its ticket, in the landscape's ticket format (the gate's
# check 9 uses the same one), or config.ticket.pattern when the landscape names none.
package triage.controls.ticket

import data.triage.config

pattern := p if {
	p := input.landscape.ticket_pattern
	is_string(p)
	p != ""
} else := config.ticket.pattern

findings contains f if {
	input.point == "deploy"
	some item in input.items
	not has_ticket(item)
	f := {"rule": "missing", "message": sprintf("%s has no ticket", [item.ref]), "subject": item.ref}
}

findings contains f if {
	input.point == "deploy"
	some item in input.items
	has_ticket(item)
	not regex.match(pattern, item.ticket)
	f := {
		"rule": "format",
		"message": sprintf("%s names ticket %q, which doesn't match %s", [item.ref, item.ticket, pattern]),
		"subject": item.ref,
	}
}

has_ticket(item) if {
	is_string(item.ticket)
	trim_space(item.ticket) != ""
}
