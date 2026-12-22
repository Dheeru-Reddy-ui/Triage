package triage.controls.evidence_test

import data.triage.controls.evidence
import data.triage.fixtures

qa_approve := object.union(fixtures.approve, {"actor": fixtures.sara, "approvals": [], "approval": fixtures.qa_approval})

test_evidence_for_the_affected_tests_passes if {
	count(evidence.findings) == 0 with input as qa_approve
	count(evidence.findings) == 0 with input as fixtures.deploy
}

test_qa_attaches_evidence if {
	bare := object.remove(fixtures.qa_approval, ["evidence"])
	found := evidence.findings with input as fixtures.replace(qa_approve, {"approval": bare})
	some f in found
	f.rule == "missing"
	f.message == "qa approvals attach test evidence, and Sara's (approve-qa) has none"
}

test_the_evidence_covers_every_affected_test if {
	other := object.union(fixtures.qa_approval, {"evidence": {"runs": [{"test": "ZCL_OTHER_TEST", "result": "passed"}]}})
	found := evidence.findings with input as object.union(qa_approve, {"approval": other})
	some f in found
	f.rule == "affected_test"
	contains(f.message, "ZCL_SD_PRICING_TEST")
}

test_a_failed_run_isnt_a_pass if {
	failed := object.union(fixtures.qa_approval, {"evidence": {"runs": [{"test": "ZCL_SD_PRICING_TEST", "result": "failed"}]}})
	fixtures.rules(evidence.findings) == {"affected_test"} with input as object.union(fixtures.deploy, {"approvals": [failed, fixtures.cab_approval]})
}

test_a_link_is_evidence_when_no_tests_are_affected if {
	linked := object.union(object.remove(fixtures.qa_approval, ["evidence"]), {"evidence": {"link": "https://qa.example.test/runs/42"}})
	count(evidence.findings) == 0 with input as fixtures.replace(qa_approve, {"approval": linked, "items": [fixtures.pricing_report]})
}

test_the_cab_attaches_none if {
	count(evidence.findings) == 0 with input as fixtures.approve
}

test_no_evidence_approval_before_production if {
	fixtures.rules(evidence.findings) == {"missing"} with input as fixtures.replace(fixtures.deploy, {"approvals": [fixtures.cab_approval]})
}
