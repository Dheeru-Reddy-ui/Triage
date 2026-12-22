# Synthetic inputs inspired by the Oxford SAP launch disruption in Revlon's 2018 filing.
# The filing contains no test logs. These cases do not assert which checks Revlon performed.
package triage.public_cases_test

import data.triage.fixtures
import data.triage.release

fulfillment := object.union(fixtures.pricing_class, {
	"objects": [{"key": "CLAS:ZCL_SD_FULFILLMENT", "type": "CLAS", "name": "ZCL_SD_FULFILLMENT", "package": "ZKST_SD"}],
	"tests": [{"id": "ORDER_TO_SHIPMENT", "kind": "abap_unit"}, {"id": "INVENTORY_RECONCILIATION", "kind": "abap_unit"}],
})

inventory := {"test": "INVENTORY_RECONCILIATION", "result": "passed"}

rollout(runs) := object.union(fixtures.deploy, {
	"items": [fulfillment],
	"approvals": [object.union(fixtures.qa_approval, {"evidence": {"runs": runs}}), fixtures.cab_approval],
})

test_warehouse_missing_shipment_result if {
	d := release.decision with input as rollout([inventory])
	not d.allow
	some f in d.deny
	f.rule == "affected_test"
	contains(f.message, "ORDER_TO_SHIPMENT")
}

test_warehouse_failed_shipment_result if {
	d := release.decision with input as rollout([inventory, {"test": "ORDER_TO_SHIPMENT", "result": "failed"}])
	not d.allow
	some f in d.deny
	f.rule == "affected_test"
}

test_warehouse_complete_evidence if {
	d := release.decision with input as rollout([inventory, {"test": "ORDER_TO_SHIPMENT", "result": "passed"}])
	d.allow
}
