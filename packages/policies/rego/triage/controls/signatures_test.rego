package triage.controls.signatures_test

import data.triage.controls.signatures
import data.triage.fixtures

unsigned_cab := object.remove(fixtures.cab_approval, ["signed"])

test_a_passkey_signed_cab_approval_passes if {
	count(signatures.findings) == 0 with input as fixtures.approve
	count(signatures.findings) == 0 with input as fixtures.deploy
}

test_an_unsigned_cab_approval_is_refused if {
	found := signatures.findings with input as fixtures.replace(fixtures.approve, {"approval": unsigned_cab})
	some f in found
	f.rule == "unsigned"
	f.subject == "approve-cab"
}

test_qa_doesnt_sign_by_default if {
	count(signatures.findings) == 0 with input as object.union(fixtures.approve, {"actor": fixtures.sara, "approvals": [], "approval": fixtures.qa_approval})
}

test_a_signature_over_another_manifest_doesnt_count if {
	stale := object.union(fixtures.cab_approval, {"signed": {"manifest_hash": "00"}})
	found := signatures.findings with input as object.union(fixtures.deploy, {"approvals": [fixtures.qa_approval, stale]})
	some f in found
	f.message == "Arjun's cab approval (approve-cab) has no valid passkey signature for this manifest"
}

test_an_unverified_signature_doesnt_count if {
	unverified := object.union(fixtures.cab_approval, {"signed": {"verified": false}})
	count(signatures.findings) == 1 with input as object.union(fixtures.deploy, {"approvals": [fixtures.qa_approval, unverified]})
}

test_rejections_need_no_signature if {
	rejection := object.union(unsigned_cab, {"decision": "reject"})
	count(signatures.findings) == 0 with input as fixtures.replace(fixtures.approve, {"approval": rejection})
}
