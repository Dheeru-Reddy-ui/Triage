# Template protection: objects in a protected (global template) package change only by the
# package's owners, as the gate's check 14 has it. Checked before production.
package triage.controls.template

import data.triage.lib.objects
import data.triage.lib.people

findings contains f if {
	input.point == "deploy"
	some p in objects.protected
	some item in input.items
	item.ref == p.item
	some author in people.authors(item)
	not author in p.owners
	f := {
		"rule": "owner",
		"message": sprintf("%s changes %s in protected template package %s, and %s isn't one of its owners (%s)", [item.ref, p.key, p.package, author, concat(", ", p.owners)]),
		"subject": item.ref,
	}
}
