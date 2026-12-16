-- ADR-005: tenant isolation with row-level security. Hand-written: Drizzle can't declare partitioned
-- tables or forced RLS.

-- The application's role: owns nothing, can't bypass RLS. Production creates it with LOGIN through
-- CloudNativePG's managed roles; here it only has to exist.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'triage_app') THEN
    CREATE ROLE triage_app NOLOGIN NOBYPASSRLS;
  END IF;
END $$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO triage_app;
--> statement-breakpoint

-- The workspace of the current transaction, set by withWorkspace(); NULL when unset, so a query
-- outside a workspace sees no tenant rows at all.
CREATE OR REPLACE FUNCTION triage_workspace() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.workspace_id', true), '')::uuid $$;
--> statement-breakpoint

-- Every tenant table gets the same treatment. Later phases call this for their own tables, and
-- test/rls.test.ts fails for any table with workspace_id that skipped it.
CREATE OR REPLACE FUNCTION triage_tenant_rls(tbl regclass) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tbl);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', tbl);
  EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %s', tbl);
  EXECUTE format(
    'CREATE POLICY tenant_isolation ON %s USING (workspace_id = triage_workspace()) WITH CHECK (workspace_id = triage_workspace())',
    tbl);
END $$;
--> statement-breakpoint

CREATE TABLE usage_events (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  kind text NOT NULL,
  units integer NOT NULL DEFAULT 1,
  key_source text CHECK (key_source IN ('shared', 'byok', 'none')),
  provider text,
  model text,
  actor_type text,
  actor_id text,
  meta jsonb,
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);
--> statement-breakpoint
CREATE INDEX usage_events_workspace_kind_idx ON usage_events (workspace_id, kind, created_at);
--> statement-breakpoint

CREATE TABLE audit_events (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  seq bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  actor_type text NOT NULL CHECK (actor_type IN ('user', 'token', 'system', 'demo')),
  actor_id text,
  actor_name text,
  action text NOT NULL,
  subject_type text,
  subject_id text,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  prev_hash text NOT NULL,
  hash text NOT NULL,
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);
--> statement-breakpoint
CREATE INDEX audit_events_workspace_seq_idx ON audit_events (workspace_id, seq);
--> statement-breakpoint

-- Monthly partitions from this month through `ahead` months ahead, each with the tenant policy.
-- SECURITY DEFINER so the app (and later the maintenance schedule) can call it without owning the
-- tables; it only ever touches the two partitioned tables.
CREATE OR REPLACE FUNCTION triage_ensure_partitions(parent regclass, ahead int DEFAULT 3) RETURNS int
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  m date := date_trunc('month', now())::date;
  made int := 0;
  part text;
BEGIN
  IF parent NOT IN ('usage_events'::regclass, 'audit_events'::regclass) THEN
    RAISE EXCEPTION 'not a partitioned TRiage table: %', parent;
  END IF;
  FOR i IN 0..ahead LOOP
    part := format('%s_y%sm%s', parent::text, to_char(m, 'YYYY'), to_char(m, 'MM'));
    IF to_regclass(part) IS NULL THEN
      EXECUTE format('CREATE TABLE %I PARTITION OF %s FOR VALUES FROM (%L) TO (%L)',
        part, parent, m, (m + interval '1 month')::date);
      PERFORM triage_tenant_rls(part::regclass);
      -- Explicit, whatever the default privileges say: audit partitions stay append-only.
      EXECUTE format('REVOKE ALL ON %I FROM triage_app', part);
      EXECUTE format('GRANT SELECT, INSERT ON %I TO triage_app', part);
      IF parent = 'usage_events'::regclass THEN
        EXECUTE format('GRANT UPDATE, DELETE ON %I TO triage_app', part);
      END IF;
      made := made + 1;
    END IF;
    m := (m + interval '1 month')::date;
  END LOOP;
  RETURN made;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION triage_ensure_partitions(regclass, int) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION triage_ensure_partitions(regclass, int) TO triage_app;
--> statement-breakpoint

SELECT triage_tenant_rls(t)
FROM unnest(ARRAY[
  'api_tokens', 'workspace_keys', 'provider_keys', 'quotas',
  'reviews', 'findings', 'agent_steps', 'citations', 'audit_heads',
  'usage_events', 'audit_events'
]::regclass[]) AS t;
--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO triage_app;
--> statement-breakpoint
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO triage_app;
--> statement-breakpoint
-- The audit log is append-only for the application (ADR-007): no UPDATE or DELETE. Rows go only when
-- their workspace is deleted, by the foreign key's cascade.
REVOKE UPDATE, DELETE ON audit_events FROM triage_app;
--> statement-breakpoint
-- Tables later migrations create get the same grants; each still has to call triage_tenant_rls().
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO triage_app;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO triage_app;
--> statement-breakpoint

SELECT triage_ensure_partitions('usage_events');
--> statement-breakpoint
SELECT triage_ensure_partitions('audit_events');
