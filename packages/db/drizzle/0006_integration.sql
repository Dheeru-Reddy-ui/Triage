CREATE TABLE "artifact_backups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"ref" text NOT NULL,
	"version" text NOT NULL,
	"system" text NOT NULL,
	"hash" text NOT NULL,
	"content" jsonb NOT NULL,
	"deployment_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "artifact_backups_kind_ck" CHECK ("artifact_backups"."kind" in ('cpi_package', 'mta_archive'))
);
--> statement-breakpoint
CREATE TABLE "integration_parameters" (
	"workspace_id" uuid NOT NULL,
	"iflow" text NOT NULL,
	"system" text NOT NULL,
	"key" text NOT NULL,
	"value" text NOT NULL,
	"updated_by" text NOT NULL,
	"updated_by_name" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "integration_parameters_workspace_id_iflow_system_key_pk" PRIMARY KEY("workspace_id","iflow","system","key")
);
--> statement-breakpoint
ALTER TABLE "artifact_backups" ADD CONSTRAINT "artifact_backups_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifact_backups" ADD CONSTRAINT "artifact_backups_deployment_id_deployments_id_fk" FOREIGN KEY ("deployment_id") REFERENCES "public"."deployments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integration_parameters" ADD CONSTRAINT "integration_parameters_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "artifact_backups_key_uq" ON "artifact_backups" USING btree ("workspace_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "artifact_backups_ref_idx" ON "artifact_backups" USING btree ("workspace_id","kind","ref","created_at");