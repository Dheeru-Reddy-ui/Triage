package triage.controls.ticket_test

import data.triage.controls.ticket
import data.triage.fixtures

with_ticket(t) := object.union(fixtures.deploy, {"items": [object.union(fixtures.pricing_report, {"ticket": t})]})

test_the_demo_tickets_pass if {
	count(ticket.findings) == 0 with input as fixtures.deploy
}

test_a_change_needs_a_ticket if {
	no_ticket := object.union(fixtures.deploy, {"items": [object.remove(fixtures.pricing_report, ["ticket"])]})
	found := ticket.findings with input as no_ticket
	some f in found
	f.message == "K4DK900231 has no ticket"
	fixtures.rules(ticket.findings) == {"missing"} with input as with_ticket("  ")
	fixtures.rules(ticket.findings) == {"missing"} with input as with_ticket(null)
}

test_a_ticket_in_the_wrong_format if {
	found := ticket.findings with input as with_ticket("sd 1057")
	some f in found
	f.rule == "format"
	f.message == `K4DK900231 names ticket "sd 1057", which doesn't match ^[A-Z][A-Z0-9]+-\d+$`
}

test_the_landscapes_pattern_wins if {
	count(ticket.findings) == 0 with input as object.union(with_ticket("CHG0012345"), {"landscape": {"ticket_pattern": "^CHG[0-9]{7}$"}})
	fixtures.rules(ticket.findings) == {"format"} with input as object.union(fixtures.deploy, {"landscape": {"ticket_pattern": "^CHG[0-9]{7}$"}})
}

test_the_policys_pattern_without_one if {
	count(ticket.findings) == 0 with input as fixtures.replace(with_ticket("INC-9"), {"landscape": {}})
	fixtures.rules(ticket.findings) == {"format"} with input as fixtures.replace(with_ticket("INC-9"), {"landscape": {}})
		with data.triage.config.ticket.pattern as "^SD-[0-9]+$"
}
