CREATE TABLE "audit_anchors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"day" text NOT NULL,
	"from_seq" bigint NOT NULL,
	"to_seq" bigint NOT NULL,
	"count" integer NOT NULL,
	"merkle_root" text NOT NULL,
	"chain_head" text NOT NULL,
	"previous_root" text,
	"statement" text NOT NULL,
	"signature" text NOT NULL,
	"key_id" text NOT NULL,
	"rekor_url" text,
	"rekor_uuid" text,
	"rekor_log_index" bigint,
	"rekor_log_id" text,
	"rekor_integrated_time" timestamp with time zone,
	"rekor_body" text,
	"rekor_proof" jsonb,
	"rekor_set" text,
	"rekor_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "backtests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"from_at" timestamp with time zone NOT NULL,
	"to_at" timestamp with time zone NOT NULL,
	"pack_hash" text NOT NULL,
	"changes" jsonb NOT NULL,
	"decisions" integer NOT NULL,
	"denied" integer NOT NULL,
	"newly_denied" integer NOT NULL,
	"newly_allowed" integer NOT NULL,
	"by_rule" jsonb NOT NULL,
	"samples" jsonb NOT NULL,
	"errors" integer DEFAULT 0 NOT NULL,
	"duration_ms" integer NOT NULL,
	"created_by" text NOT NULL,
	"created_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "evidence_packs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"release_id" uuid NOT NULL,
	"manifest_hash" text,
	"pack_hash" text NOT NULL,
	"signature" text NOT NULL,
	"key_id" text NOT NULL,
	"files" jsonb NOT NULL,
	"bundle" "bytea" NOT NULL,
	"bytes" integer NOT NULL,
	"created_by" text NOT NULL,
	"created_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"path" text NOT NULL,
	"version" integer NOT NULL,
	"source" text NOT NULL,
	"source_hash" text NOT NULL,
	"status" text NOT NULL,
	"tests" jsonb,
	"message" text,
	"created_by" text NOT NULL,
	"created_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "policies_status_ck" CHECK ("policies"."status" in ('draft', 'active', 'retired'))
);
--> statement-breakpoint
CREATE TABLE "policy_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"release_id" uuid,
	"point" text NOT NULL,
	"stage_id" text,
	"actor_id" text,
	"actor_name" text,
	"allow" boolean NOT NULL,
	"deny" jsonb NOT NULL,
	"warn" jsonb NOT NULL,
	"input" jsonb NOT NULL,
	"input_hash" text NOT NULL,
	"pack_hash" text NOT NULL,
	"versions" jsonb NOT NULL,
	"duration_ms" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "evidence" jsonb;--> statement-breakpoint
ALTER TABLE "audit_anchors" ADD CONSTRAINT "audit_anchors_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backtests" ADD CONSTRAINT "backtests_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence_packs" ADD CONSTRAINT "evidence_packs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence_packs" ADD CONSTRAINT "evidence_packs_release_id_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."releases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policies" ADD CONSTRAINT "policies_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policy_decisions" ADD CONSTRAINT "policy_decisions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policy_decisions" ADD CONSTRAINT "policy_decisions_release_id_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."releases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "audit_anchors_day_uq" ON "audit_anchors" USING btree ("workspace_id","day");--> statement-breakpoint
CREATE UNIQUE INDEX "audit_anchors_from_uq" ON "audit_anchors" USING btree ("workspace_id","from_seq");--> statement-breakpoint
CREATE INDEX "backtests_workspace_created_idx" ON "backtests" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "evidence_packs_release_idx" ON "evidence_packs" USING btree ("release_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "policies_path_version_uq" ON "policies" USING btree ("workspace_id","path","version");--> statement-breakpoint
CREATE INDEX "policy_decisions_workspace_created_idx" ON "policy_decisions" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "policy_decisions_release_idx" ON "policy_decisions" USING btree ("release_id");