DROP INDEX "signal_bucket";--> statement-breakpoint
CREATE UNIQUE INDEX "signal_bucket" ON "signals" USING btree ("workspace_id","system","program","kind","code","hour");