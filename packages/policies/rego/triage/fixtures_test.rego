# Inputs the pack's tests start from: the demo's pricing release (Lena's class and Priya's report)
# on its way to K4P, QA-approved by Sara with evidence and CAB-approved by Arjun with his passkey.
package triage.fixtures

meera := {"key": "persona:meera", "name": "Meera", "role": "release_manager", "sap": "MEERA"}

sara := {"key": "persona:sara", "name": "Sara", "role": "qa", "sap": "SARA"}

arjun := {"key": "persona:arjun", "name": "Arjun", "role": "cab", "sap": "ARJUN"}

priya := {"key": "persona:priya", "name": "Priya", "role": "developer", "sap": "PRIYA"}

kiran := {"key": "persona:kiran", "name": "Kiran", "role": "admin", "sap": "KIRAN"}

manifest := "6c1f0e9a2d4b8c7e5f3a1b0d9e8c7f6a5b4c3d2e1f0a9b8c7d6e5f4a3b2c1d0e"

landscape := {
	"ticket_pattern": "^[A-Z][A-Z0-9]+-\\d+$",
	"critical_tables": ["T000", "T001", "TCURR"],
	"critical_objects": [{"pattern": "PROG:ZR_FI_*", "severity": "BLOCK"}],
	"protected_packages": [{"pattern": "ZKST_TEMPLATE*", "owners": ["TEMPLATE_TEAM"]}],
	"teams": {"TEMPLATE_TEAM": ["MARCO", "LENA"]},
}

pricing_class := {
	"ref": "K4DK900224",
	"kind": "transport",
	"ticket": "SD-1042",
	"description": "Pricing: campaign discount method",
	"author": "LENA",
	"owners": ["LENA"],
	"objects": [{"key": "CLAS:ZCL_SD_PRICING", "type": "CLAS", "name": "ZCL_SD_PRICING", "package": "ZKST_SD"}],
	"tests": [{"id": "ZCL_SD_PRICING_TEST", "kind": "abap_unit"}],
}

pricing_report := {
	"ref": "K4DK900231",
	"kind": "transport",
	"ticket": "SD-1057",
	"description": "Pricing report: apply campaign discounts",
	"author": "PRIYA",
	"owners": ["PRIYA"],
	"objects": [{"key": "PROG:ZR_SD_PRICING", "type": "PROG", "name": "ZR_SD_PRICING", "package": "ZKST_SD"}],
	"tests": [],
}

qa_approval := {
	"stage": "approve-qa",
	"role": "qa",
	"decision": "approve",
	"by": sara,
	"at": "2026-12-15T11:00:00Z",
	"evidence": {"runs": [{"test": "ZCL_SD_PRICING_TEST", "result": "passed"}]},
}

cab_approval := {
	"stage": "approve-cab",
	"role": "cab",
	"decision": "approve",
	"by": arjun,
	"at": "2026-12-15T12:00:00Z",
	"signed": {"verified": true, "manifest_hash": manifest, "credential": "credential-arjun"},
}

release := {
	"id": "rel-pricing",
	"name": "Pricing campaign",
	"kind": "normal",
	"manifest_hash": manifest,
	"created_by": meera,
	"stages": [
		{"id": "approve-qa", "kind": "approval", "role": "qa"},
		{"id": "approve-cab", "kind": "approval", "role": "cab"},
		{"id": "policy-K4P", "kind": "policy", "system": "K4P"},
		{"id": "window-K4P", "kind": "window", "system": "K4P"},
		{"id": "deploy-K4P", "kind": "deploy", "system": "K4P"},
	],
}

urgent_release := object.union(release, {
	"kind": "urgent",
	"stages": [
		{"id": "approve-cab", "kind": "approval", "role": "cab"},
		{"id": "policy-K4P", "kind": "policy", "system": "K4P"},
		{"id": "deploy-K4P", "kind": "deploy", "system": "K4P"},
	],
})

# Meera's release deploying to K4P.
deploy := {
	"point": "deploy",
	"now": "2026-12-16T02:00:00Z",
	"actor": meera,
	"release": release,
	"items": [pricing_class, pricing_report],
	"approvals": [qa_approval, cab_approval],
	"deploy": {"system": "K4P", "production": true},
	"landscape": landscape,
}

# Arjun approving the CAB stage with his passkey, after Sara's QA approval.
approve := {
	"point": "approve",
	"now": "2026-12-15T12:00:00Z",
	"actor": arjun,
	"release": release,
	"items": [pricing_class, pricing_report],
	"approvals": [qa_approval],
	"approval": cab_approval,
	"landscape": landscape,
}

# Kiran overriding the K4P window.
override := {
	"point": "override",
	"now": "2026-12-15T15:00:00Z",
	"actor": kiran,
	"release": release,
	"items": [pricing_class, pricing_report],
	"approvals": [qa_approval, cab_approval],
	"override": {"stage": "window-K4P", "kind": "window", "reason": "Pricing campaign starts at 16:00"},
	"deploy": {"system": "K4P", "production": true},
	"landscape": landscape,
}

year_end := {"reason": "Year-end close", "until": "2027-01-05T00:00:00Z"}

# obj with patch's fields in place of its own. object.union merges nested objects, so it can't
# take a field away.
replace(obj, patch) := object.union(object.remove(obj, object.keys(patch)), patch)

# The rules a control's findings name.
rules(found) := {f.rule | some f in found}
