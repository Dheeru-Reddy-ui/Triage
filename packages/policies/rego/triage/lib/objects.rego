# What a release changes, which of its objects are critical, and which sit in a protected template
# package. Patterns work as the gate's do: case-insensitive, `*` for any text and every other
# character itself, or a regular expression when they start with ^ or end with $.
package triage.lib.objects

import data.triage.config

matches(pattern, value) if {
	not is_regex(pattern)
	glob.match(glob_of(pattern), null, upper(value))
}

# A gate pattern as a glob: `*` stays, every other character is quoted.
glob_of(pattern) := concat("*", [glob.quote_meta(upper(part)) | some part in split(pattern, "*")])

matches(pattern, value) if {
	is_regex(pattern)
	regex.match(concat("", ["(?i)", pattern]), value)
}

is_regex(pattern) if startswith(pattern, "^")

is_regex(pattern) if endswith(pattern, "$")

landscape := object.get(input, "landscape", {})

# Every object the release changes, with the change (item) that carries it.
changed contains object.union(obj, {"item": item.ref}) if {
	some item in input.items
	some obj in item.objects
}

# Critical objects: {item, key, why}.
critical contains {"item": c.item, "key": c.key, "why": sprintf("matches %s", [pattern])} if {
	some c in changed
	some pattern in critical_patterns
	matches(pattern, c.key)
}

critical contains {"item": c.item, "key": c.key, "why": "a critical table"} if {
	some c in changed
	c.type == "TABL"
	upper(c.name) in critical_tables
}

critical contains {"item": item.ref, "key": sprintf("TABU:%s", [upper(table)]), "why": "customizing in a critical table"} if {
	some item in input.items
	some table in object.get(item, "tables", [])
	upper(table) in critical_tables
}

critical contains {"item": c.item, "key": c.key, "why": "an SAP standard object"} if {
	config.critical.standard_objects
	some c in changed
	object.get(c, "standard", false) == true
}

critical_patterns contains p if some p in config.critical.objects

critical_patterns contains rule.pattern if {
	some rule in object.get(landscape, "critical_objects", [])
	object.get(rule, "severity", "WARN") != "INFO"
}

critical_tables contains upper(t) if some t in config.critical.tables

critical_tables contains upper(t) if some t in object.get(landscape, "critical_tables", [])

# Objects in a protected (global template) package: {item, key, package, owners}.
protected contains {"item": c.item, "key": c.key, "package": c.package, "owners": owners(rule)} if {
	some c in changed
	some rule in object.get(landscape, "protected_packages", [])
	matches(rule.pattern, c.package)
}

# A protected package's owners: SAP users, with teams expanded to their members, upper-cased.
owners(rule) := {upper(m) | some o in rule.owners; some m in members(o)}

members(o) := team if {
	some name, team in object.get(landscape, "teams", {})
	upper(name) == upper(o)
} else := [o]
