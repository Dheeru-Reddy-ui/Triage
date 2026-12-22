CREATE TABLE "bridge_agents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"system" text NOT NULL,
	"package" text NOT NULL,
	"cases" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"last_seen" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "bridge_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"transport" text NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone NOT NULL,
	"qa" uuid NOT NULL,
	"prod" uuid NOT NULL,
	"checks" jsonb NOT NULL,
	"verdict" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "bridge_agents" ADD CONSTRAINT "bridge_agents_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bridge_runs" ADD CONSTRAINT "bridge_runs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bridge_runs" ADD CONSTRAINT "bridge_runs_agent_id_bridge_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."bridge_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bridge_runs" ADD CONSTRAINT "bridge_runs_qa_reviews_id_fk" FOREIGN KEY ("qa") REFERENCES "public"."reviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bridge_runs" ADD CONSTRAINT "bridge_runs_prod_reviews_id_fk" FOREIGN KEY ("prod") REFERENCES "public"."reviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bridge_agents_workspace" ON "bridge_agents" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bridge_once" ON "bridge_runs" USING btree ("agent_id","fingerprint");--> statement-breakpoint
CREATE INDEX "bridge_runs_time" ON "bridge_runs" USING btree ("workspace_id","completed_at");
--> statement-breakpoint
SELECT triage_tenant_rls('bridge_agents');
--> statement-breakpoint
SELECT triage_tenant_rls('bridge_runs');
