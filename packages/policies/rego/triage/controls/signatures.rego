# Digital signatures: approvals by the roles in config.signatures.roles carry the approver's passkey
# signature, a WebAuthn assertion over the release manifest's SHA-256 that TRiage verified. An
# approval signed for another manifest doesn't count.
package triage.controls.signatures

import data.triage.config

findings contains f if {
	input.point == "approve"
	input.approval.decision == "approve"
	input.approval.role in config.signatures.roles
	not signed(input.approval)
	f := {
		"rule": "unsigned",
		"message": sprintf("%s approvals are signed with a passkey: approve in TRiage and confirm with yours", [input.approval.role]),
		"subject": input.approval.stage,
	}
}

findings contains f if {
	input.point == "deploy"
	some a in input.approvals
	a.decision == "approve"
	a.role in config.signatures.roles
	not signed(a)
	f := {
		"rule": "unsigned",
		"message": sprintf("%s's %s approval (%s) has no valid passkey signature for this manifest", [a.by.name, a.role, a.stage]),
		"subject": a.stage,
	}
}

signed(a) if {
	a.signed.verified == true
	a.signed.manifest_hash == input.release.manifest_hash
}
