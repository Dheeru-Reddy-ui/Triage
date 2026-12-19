package triage.controls.clean_core_test

import data.triage.controls.clean_core
import data.triage.fixtures

# The pricing report as it would ship with a write to an SAP table: Level D, which this change adds.
writes_bseg := {"level": "D", "introduced": "D", "uses": ["writes to BSEG"], "introduced_uses": ["writes to BSEG"]}

# A report that already wrote to BSEG, changed elsewhere: the change adds only a read of an internal table.
legacy_d := {"level": "D", "introduced": "C", "uses": ["writes to BSEG"], "introduced_uses": ["uses MARA"]}

reads_bseg := {"level": "C", "introduced": "C", "uses": ["uses BSEG"], "introduced_uses": ["uses BSEG"]}

with_levels(levels) := object.union(fixtures.deploy, {"items": [object.union(fixtures.pricing_report, {"objects": [object.union(fixtures.pricing_report.objects[0], {"clean_core": levels})]})]})

test_the_demo_release_passes if {
	count(clean_core.findings) == 0 with input as fixtures.deploy
}

test_a_level_d_change_does_not_reach_production if {
	found := clean_core.findings with input as with_levels(writes_bseg)
	count(found) == 1
	some f in found
	f.rule == "level"
	f.subject == "PROG:ZR_SD_PRICING"
	f.message == "K4DK900231 ships PROG:ZR_SD_PRICING at clean-core Level D (writes to BSEG); this policy allows Level C at most in production"
}

test_level_c_passes if {
	count(clean_core.findings) == 0 with input as with_levels(reads_bseg)
}

test_legacy_level_d_counts_only_when_the_policy_says_so if {
	count(clean_core.findings) == 0 with input as with_levels(legacy_d)
	found := clean_core.findings with input as with_levels(legacy_d)
		with data.triage.config.clean_core.scope as "object"
	some f in found
	f.message == "K4DK900231 ships PROG:ZR_SD_PRICING at clean-core Level D (writes to BSEG); this policy allows Level C at most in production"
}

test_only_production_by_default if {
	quality := object.union(with_levels(writes_bseg), {"deploy": {"system": "K4Q", "production": false}})
	count(clean_core.findings) == 0 with input as quality
	found := clean_core.findings with input as quality
		with data.triage.config.clean_core.production_only as false
	some f in found
	f.message == "K4DK900231 ships PROG:ZR_SD_PRICING at clean-core Level D (writes to BSEG); this policy allows Level C at most"
}

test_the_first_level_refused_is_configurable if {
	found := clean_core.findings with input as with_levels(reads_bseg)
		with data.triage.config.clean_core.level as "C"
	some f in found
	f.message == "K4DK900231 ships PROG:ZR_SD_PRICING at clean-core Level C (uses BSEG); this policy allows Level B at most in production"
}

test_objects_without_levels_pass if {
	count(clean_core.findings) == 0 with input as with_levels({"level": null, "introduced": null, "uses": [], "introduced_uses": []})
}

test_only_deploys_are_decided if {
	count(clean_core.findings) == 0 with input as object.union(with_levels(writes_bseg), {"point": "approve"})
}
