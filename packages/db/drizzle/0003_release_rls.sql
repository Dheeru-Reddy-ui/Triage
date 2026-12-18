-- P8 (ADR-005, ADR-023): the release tables are tenant tables like every other.
SELECT triage_tenant_rls('releases');
--> statement-breakpoint
SELECT triage_tenant_rls('release_items');
--> statement-breakpoint
SELECT triage_tenant_rls('release_stages');
--> statement-breakpoint
SELECT triage_tenant_rls('approval_requests');
--> statement-breakpoint
SELECT triage_tenant_rls('approvals');
--> statement-breakpoint
SELECT triage_tenant_rls('deployments');
--> statement-breakpoint
SELECT triage_tenant_rls('rollbacks');
--> statement-breakpoint
SELECT triage_tenant_rls('overrides');
--> statement-breakpoint
SELECT triage_tenant_rls('change_windows');
--> statement-breakpoint
SELECT triage_tenant_rls('freezes');
--> statement-breakpoint
SELECT triage_tenant_rls('integrations');
--> statement-breakpoint
SELECT triage_tenant_rls('chat_identities');
--> statement-breakpoint
SELECT triage_tenant_rls('notifications');
--> statement-breakpoint
SELECT triage_tenant_rls('workflow_runs');
--> statement-breakpoint
SELECT triage_tenant_rls('workflow_events');
--> statement-breakpoint

-- History is append-only: the app may add events, never change or remove them (a workspace's
-- deletion still cascades, as the owner).
REVOKE UPDATE, DELETE ON workflow_events FROM triage_app;
--> statement-breakpoint

-- The one query that has to see every workspace: which runs a worker should pick up next. It
-- returns ids only; the worker then reads and writes each run inside its own workspace, under RLS.
CREATE OR REPLACE FUNCTION triage_due_workflows(due_at timestamptz, lim int DEFAULT 50)
  RETURNS TABLE (id text, workspace_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT r.id, r.workspace_id FROM workflow_runs r
    WHERE r.status = 'running' AND r.wake_at <= due_at
      AND (r.lease_until IS NULL OR r.lease_until < clock_timestamp())
    ORDER BY r.wake_at
    LIMIT least(greatest(lim, 1), 500)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION triage_due_workflows(timestamptz, int) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION triage_due_workflows(timestamptz, int) TO triage_app;
