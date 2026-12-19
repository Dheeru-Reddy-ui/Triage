# People: a TRiage user or demo persona ({key, name, role, sap}) and the SAP users who made a change.
# data.triage.config.people maps a person's key to more SAP users they work as.
package triage.lib.people

import data.triage.config

# The SAP users a person works as, upper-cased.
sap_users(person) := {upper(u) |
	some u in array.concat(
		[s | s := object.get(person, "sap", ""); is_string(s); s != ""],
		object.get(config.people, object.get(person, "key", ""), []),
	)
}

# Two people are one when they share a key or an SAP user.
same(a, b) if {
	object.get(a, "key", "") != ""
	a.key == b.key
}

same(a, b) if {
	some u in sap_users(a)
	u in sap_users(b)
}

# The SAP users who changed an item: its author and its tasks' owners, upper-cased.
authors(item) := {upper(u) |
	some u in array.concat([object.get(item, "author", "")], object.get(item, "owners", []))
	u != ""
}

# Whether a person changed an item.
wrote(person, item) if {
	some u in sap_users(person)
	u in authors(item)
}
