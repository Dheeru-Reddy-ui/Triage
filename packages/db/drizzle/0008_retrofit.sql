CREATE TABLE "retrofit_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"change" text NOT NULL,
	"object" text NOT NULL,
	"target" text NOT NULL,
	"revision" text NOT NULL,
	"source" text NOT NULL,
	"maintenance" text NOT NULL,
	"method" text NOT NULL,
	"actor" text NOT NULL,
	"merged_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "retrofit_items" ADD CONSTRAINT "retrofit_items_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "retrofit_once" ON "retrofit_items" USING btree ("workspace_id","target","change","object");
--> statement-breakpoint
SELECT triage_tenant_rls('retrofit_items');
--> statement-breakpoint
REVOKE UPDATE, DELETE ON retrofit_items FROM triage_app;
