-- P11 (ADR-005, ADR-029): the parameter manager's values and the artifact backups are tenant tables
-- like every other.
SELECT triage_tenant_rls('integration_parameters');
--> statement-breakpoint
SELECT triage_tenant_rls('artifact_backups');
--> statement-breakpoint

-- A backup is what a rollback restores and what its hash is checked against: the app writes it once
-- and never rewrites or removes it (a workspace's deletion still cascades).
REVOKE UPDATE, DELETE ON artifact_backups FROM triage_app;
