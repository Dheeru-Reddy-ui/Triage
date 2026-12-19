package triage.controls.sod_test

import data.triage.controls.sod
import data.triage.fixtures

test_independent_people_pass if {
	count(sod.findings) == 0 with input as fixtures.approve
	count(sod.findings) == 0 with input as fixtures.deploy
	count(sod.findings) == 0 with input as fixtures.override
}

test_an_author_doesnt_approve_their_change if {
	found := sod.findings with input as object.union(fixtures.approve, {"actor": object.union(fixtures.arjun, {"sap": "PRIYA"})})
	some f in found
	f.rule == "author"
	f.message == "Arjun wrote K4DK900231, so can't approve this release"
}

test_an_author_may_reject_their_change if {
	rejection := object.union(fixtures.cab_approval, {"decision": "reject", "by": fixtures.priya})
	count(sod.findings) == 0 with input as object.union(fixtures.approve, {"actor": fixtures.priya, "approval": rejection})
}

test_an_author_doesnt_deploy_or_override if {
	fixtures.rules(sod.findings) == {"author"} with input as object.union(fixtures.deploy, {"actor": fixtures.priya})
	fixtures.rules(sod.findings) == {"author"} with input as object.union(fixtures.override, {"actor": fixtures.priya})
}

test_a_task_owner_is_an_author if {
	shared := object.union(fixtures.pricing_class, {"owners": ["LENA", "ARJUN"]})
	fixtures.rules(sod.findings) == {"author"} with input as object.union(fixtures.approve, {"items": [shared]})
}

test_one_approval_per_person if {
	twice := object.union(fixtures.qa_approval, {"by": fixtures.arjun})
	found := sod.findings with input as object.union(fixtures.approve, {"approvals": [twice]})
	some f in found
	f.rule == "one_approval"
	f.message == "Arjun approved approve-qa already; someone else approves approve-cab"
}

test_an_approver_doesnt_deploy if {
	found := sod.findings with input as object.union(fixtures.deploy, {"actor": fixtures.sara})
	fixtures.rules(found) == {"approver_deploys"}
}

test_an_sap_user_mapping_makes_two_accounts_one_person if {
	other_account := {"key": "user:42", "name": "Arjun (second account)", "role": "release_manager", "sap": "ARJUN"}
	fixtures.rules(sod.findings) == {"approver_deploys"} with input as object.union(fixtures.deploy, {"actor": other_account})
}
