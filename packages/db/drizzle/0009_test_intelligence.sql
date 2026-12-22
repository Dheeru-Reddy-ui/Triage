CREATE TABLE "test_cases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"digest" text NOT NULL,
	"definition" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "test_impacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"release_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"path" jsonb NOT NULL,
	"item_ref" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "test_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"release_id" uuid NOT NULL,
	"manifest_hash" text NOT NULL,
	"revision" integer NOT NULL,
	"actor" text NOT NULL,
	"format" text NOT NULL,
	"digest" text NOT NULL,
	"runs" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "test_cases" ADD CONSTRAINT "test_cases_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_impacts" ADD CONSTRAINT "test_impacts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_impacts" ADD CONSTRAINT "test_impacts_release_id_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."releases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_impacts" ADD CONSTRAINT "test_impacts_case_id_test_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."test_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_runs" ADD CONSTRAINT "test_runs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_runs" ADD CONSTRAINT "test_runs_release_id_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."releases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "test_definition" ON "test_cases" USING btree ("workspace_id","digest");--> statement-breakpoint
CREATE UNIQUE INDEX "release_test" ON "test_impacts" USING btree ("workspace_id","release_id","case_id");--> statement-breakpoint
CREATE UNIQUE INDEX "report_revision" ON "test_runs" USING btree ("workspace_id","release_id","revision");
--> statement-breakpoint
SELECT triage_tenant_rls('test_cases');
--> statement-breakpoint
REVOKE UPDATE, DELETE ON test_cases FROM triage_app;
--> statement-breakpoint
SELECT triage_tenant_rls('test_impacts');
--> statement-breakpoint
REVOKE UPDATE, DELETE ON test_impacts FROM triage_app;
--> statement-breakpoint
SELECT triage_tenant_rls('test_runs');
--> statement-breakpoint
REVOKE UPDATE, DELETE ON test_runs FROM triage_app;
