CREATE TABLE "inbound_messages" (
	"wamid" text PRIMARY KEY NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "join_code" text;--> statement-breakpoint
ALTER TABLE "outbox_messages" ADD COLUMN "window_opened_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "inbound_messages_received_idx" ON "inbound_messages" USING btree ("received_at");--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_join_code_unique" UNIQUE("join_code");