-- P9 (ADR-005, ADR-024, ADR-025): the vault's tables are tenant tables like every other.
SELECT triage_tenant_rls('audit_anchors');
--> statement-breakpoint
SELECT triage_tenant_rls('policies');
--> statement-breakpoint
SELECT triage_tenant_rls('policy_decisions');
--> statement-breakpoint
SELECT triage_tenant_rls('backtests');
--> statement-breakpoint
SELECT triage_tenant_rls('evidence_packs');
--> statement-breakpoint

-- What proves something is never rewritten by the app: anchors (only their Rekor columns are filled
-- in once the log answers), decisions, backtests and evidence packs. A policy version keeps its
-- source; only its status moves (draft, active, retired).
REVOKE UPDATE, DELETE ON audit_anchors FROM triage_app;
--> statement-breakpoint
GRANT UPDATE (rekor_url, rekor_uuid, rekor_log_index, rekor_log_id, rekor_integrated_time, rekor_body,
  rekor_proof, rekor_set, rekor_error) ON audit_anchors TO triage_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE ON policy_decisions FROM triage_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE ON backtests FROM triage_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE ON evidence_packs FROM triage_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE ON policies FROM triage_app;
--> statement-breakpoint
GRANT UPDATE (status) ON policies TO triage_app;
--> statement-breakpoint

-- The audit copilot (ADR-026) asks its questions as triage_copilot, inside a read-only transaction:
-- it may read these views and the tables under them, nothing else. The views are security_invoker,
-- so the tables' RLS holds for the copilot too: it only ever sees the transaction's workspace.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'triage_copilot') THEN
    CREATE ROLE triage_copilot NOLOGIN NOBYPASSRLS;
  END IF;
END $$;
--> statement-breakpoint
GRANT triage_copilot TO triage_app;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO triage_copilot;
--> statement-breakpoint
CREATE VIEW copilot_audit_log WITH (security_invoker = true) AS
  SELECT seq, created_at AS at, actor_type, actor_name, action, subject_type, subject_id, data
  FROM audit_events;
--> statement-breakpoint
CREATE VIEW copilot_releases WITH (security_invoker = true) AS
  SELECT id, name, kind, status, created_by_name, via, planned_for, created_at, submitted_at, finished_at
  FROM releases;
--> statement-breakpoint
CREATE VIEW copilot_release_items WITH (security_invoker = true) AS
  SELECT id, release_id, position, kind, ref, version, title FROM release_items;
--> statement-breakpoint
CREATE VIEW copilot_approvals WITH (security_invoker = true) AS
  SELECT id, release_id, stage_id, decision, actor_name AS approver, role, via,
         assertion IS NOT NULL AS signed, evidence IS NOT NULL AS has_evidence, comment, created_at AS at
  FROM approvals;
--> statement-breakpoint
CREATE VIEW copilot_deployments WITH (security_invoker = true) AS
  SELECT id, release_id, item_id, system, kind, ref, version, status, rc, message, deployed_at,
         rolled_back_at, created_at
  FROM deployments;
--> statement-breakpoint
CREATE VIEW copilot_overrides WITH (security_invoker = true) AS
  SELECT id, release_id, stage_id, kind, actor_name, justification, created_at AS at FROM overrides;
--> statement-breakpoint
CREATE VIEW copilot_policy_decisions WITH (security_invoker = true) AS
  SELECT id, release_id, point, stage_id, actor_name, allow, deny, warn, pack_hash, created_at AS at
  FROM policy_decisions;
--> statement-breakpoint
CREATE VIEW copilot_reviews WITH (security_invoker = true) AS
  SELECT id, target->>'id' AS change, target->>'system' AS system, decision, risk, needs_human, via,
         created_at AS at
  FROM reviews;
--> statement-breakpoint
GRANT SELECT ON audit_events, releases, release_items, approvals, deployments, overrides,
  policy_decisions, reviews TO triage_copilot;
--> statement-breakpoint
GRANT SELECT ON copilot_audit_log, copilot_releases, copilot_release_items, copilot_approvals,
  copilot_deployments, copilot_overrides, copilot_policy_decisions, copilot_reviews TO triage_copilot;
--> statement-breakpoint

-- The two queries the daily anchoring run makes across workspaces. They return ids only; the run then
-- reads and writes each workspace inside its own transaction, under RLS.
CREATE OR REPLACE FUNCTION triage_unanchored_workspaces(today text, lim int DEFAULT 500)
  RETURNS TABLE (workspace_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT h.workspace_id FROM audit_heads h
    WHERE h.seq > coalesce((SELECT max(a.to_seq) FROM audit_anchors a WHERE a.workspace_id = h.workspace_id), 0)
      AND NOT EXISTS (SELECT 1 FROM audit_anchors a WHERE a.workspace_id = h.workspace_id AND a.day = today)
    ORDER BY h.workspace_id
    LIMIT least(greatest(lim, 1), 5000)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION triage_unanchored_workspaces(text, int) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION triage_unanchored_workspaces(text, int) TO triage_app;
--> statement-breakpoint
-- Anchors of real (not demo) workspaces that Rekor hasn't recorded yet.
CREATE OR REPLACE FUNCTION triage_rekor_pending(lim int DEFAULT 100)
  RETURNS TABLE (id uuid, workspace_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT a.id, a.workspace_id FROM audit_anchors a JOIN workspaces w ON w.id = a.workspace_id
    WHERE a.rekor_uuid IS NULL AND NOT w.demo
    ORDER BY a.created_at
    LIMIT least(greatest(lim, 1), 1000)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION triage_rekor_pending(int) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION triage_rekor_pending(int) TO triage_app;
