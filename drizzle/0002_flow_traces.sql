CREATE TYPE "public"."flow_trace_kind" AS ENUM('request', 'reply', 'client_error', 'meta_alert');--> statement-breakpoint
CREATE TABLE "flow_traces" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"person_id" uuid,
	"kind" "flow_trace_kind" NOT NULL,
	"action" text,
	"screen" text,
	"outcome" text,
	"total_ms" integer,
	"lock_ms" integer,
	"commit_ms" integer,
	"client_disconnected" boolean,
	"metrics" jsonb
);
--> statement-breakpoint
ALTER TABLE "flow_traces" ADD CONSTRAINT "flow_traces_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "flow_traces_person_idx" ON "flow_traces" USING btree ("person_id","occurred_at");--> statement-breakpoint
CREATE INDEX "flow_traces_occurred_idx" ON "flow_traces" USING btree ("occurred_at");