ALTER TABLE "retrofit_items" ALTER COLUMN "source" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "retrofit_items" ALTER COLUMN "maintenance" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "retrofit_items" ADD COLUMN "note" text;--> statement-breakpoint
CREATE INDEX "delivery_queued" ON "webhook_deliveries" USING btree ("workspace_id","created_at") WHERE "webhook_deliveries"."status" = 'queued';--> statement-breakpoint
-- A signal stays append-only once its hour has ended. A count recorded while the hour was still
-- running may only grow, and only the count, dump line and recording time can change.
GRANT UPDATE ("count", "line", "created_at") ON signals TO triage_app;
--> statement-breakpoint
CREATE FUNCTION triage_open_signal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.created_at >= OLD.hour + interval '1 hour' THEN
    RAISE EXCEPTION 'signal hour % is final', OLD.hour;
  END IF;
  IF NEW.count < OLD.count OR NEW.created_at < OLD.created_at THEN
    RAISE EXCEPTION 'a signal count can only grow';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER signals_final BEFORE UPDATE ON signals FOR EACH ROW EXECUTE FUNCTION triage_open_signal();
