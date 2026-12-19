package triage.lib.people_test

import data.triage.fixtures
import data.triage.lib.people

test_a_person_is_their_sap_user if {
	people.sap_users(fixtures.priya) == {"PRIYA"}
	people.wrote(fixtures.priya, fixtures.pricing_report)
	not people.wrote(fixtures.priya, fixtures.pricing_class)
}

test_sap_users_ignore_case if {
	people.wrote({"key": "user:1", "sap": "priya"}, fixtures.pricing_report)
}

test_the_config_maps_more_sap_users if {
	people.wrote(fixtures.arjun, fixtures.pricing_report) with data.triage.config.people as {"persona:arjun": ["priya"]}
	not people.wrote(fixtures.arjun, fixtures.pricing_report)
}

test_task_owners_count_as_authors if {
	people.authors(object.union(fixtures.pricing_class, {"owners": ["LENA", "marco"]})) == {"LENA", "MARCO"}
}

test_same_person_by_key_or_sap_user if {
	people.same(fixtures.arjun, {"key": "persona:arjun"})
	people.same(fixtures.arjun, {"key": "user:9", "sap": "ARJUN"})
	not people.same(fixtures.arjun, fixtures.sara)
	not people.same({"name": "nobody"}, {"name": "nobody"})
}
