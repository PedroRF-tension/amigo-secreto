CREATE TYPE "public"."answer_status" AS ENUM('none', 'participating', 'declined');--> statement-breakpoint
CREATE TYPE "public"."close_reason" AS ENUM('deadline', 'manual');--> statement-breakpoint
CREATE TYPE "public"."event_stage" AS ENUM('draft', 'collecting', 'closed', 'drawn');--> statement-breakpoint
CREATE TYPE "public"."message_kind" AS ENUM('invite', 'result', 'update', 'left_out');--> statement-breakpoint
CREATE TYPE "public"."outbox_state" AS ENUM('queued', 'sent', 'failed');--> statement-breakpoint
CREATE TYPE "public"."person_override" AS ENUM('include', 'exclude');--> statement-breakpoint
CREATE TABLE "admin_sessions" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "draw_assignments" (
	"event_id" uuid NOT NULL,
	"giver_id" uuid NOT NULL,
	"receiver_id" uuid NOT NULL,
	CONSTRAINT "draw_assignments_event_id_giver_id_pk" PRIMARY KEY("event_id","giver_id")
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"organizer_name" text NOT NULL,
	"stage" "event_stage" DEFAULT 'draft' NOT NULL,
	"deadline_at" timestamp with time zone,
	"auto_draw" boolean DEFAULT false NOT NULL,
	"invites_sent_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"close_reason" "close_reason",
	"drawn_at" timestamp with time zone,
	"variation_override_id" uuid,
	"price_range_override_id" uuid,
	"chosen_variation_id" uuid,
	"chosen_price_range_id" uuid,
	"auto_draw_blocked_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "message_statuses" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"wamid" text NOT NULL,
	"outbox_id" uuid,
	"status" text NOT NULL,
	"error_code" integer,
	"error_title" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "outbox_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"kind" "message_kind" NOT NULL,
	"state" "outbox_state" DEFAULT 'queued' NOT NULL,
	"wamid" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error_code" integer,
	"error_detail" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	CONSTRAINT "outbox_messages_wamid_unique" UNIQUE("wamid")
);
--> statement-breakpoint
CREATE TABLE "people" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"phone" text NOT NULL,
	"phone_key" text NOT NULL,
	"flow_token" text NOT NULL,
	"panel_name" text,
	"name_override" text,
	"full_name" text,
	"observation" text,
	"answer_status" "answer_status" DEFAULT 'none' NOT NULL,
	"answered_at" timestamp with time zone,
	"opened_at" timestamp with time zone,
	"price_vote_id" uuid,
	"override" "person_override",
	"consent_at" timestamp with time zone NOT NULL,
	"wa_id" text,
	"business_scoped_id" text,
	"profile_name" text,
	"removed_from_draw_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "people_flow_token_unique" UNIQUE("flow_token")
);
--> statement-breakpoint
CREATE TABLE "price_ranges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"label" varchar(30) NOT NULL,
	"position" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rate_limits" (
	"key" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "rate_limits_key_window_start_pk" PRIMARY KEY("key","window_start")
);
--> statement-breakpoint
CREATE TABLE "system_flags" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "variation_votes" (
	"person_id" uuid NOT NULL,
	"variation_id" uuid NOT NULL,
	CONSTRAINT "variation_votes_person_id_variation_id_pk" PRIMARY KEY("person_id","variation_id")
);
--> statement-breakpoint
CREATE TABLE "variations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"label" varchar(30) NOT NULL,
	"position" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "draw_assignments" ADD CONSTRAINT "draw_assignments_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draw_assignments" ADD CONSTRAINT "draw_assignments_giver_id_people_id_fk" FOREIGN KEY ("giver_id") REFERENCES "public"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draw_assignments" ADD CONSTRAINT "draw_assignments_receiver_id_people_id_fk" FOREIGN KEY ("receiver_id") REFERENCES "public"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbox_messages" ADD CONSTRAINT "outbox_messages_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbox_messages" ADD CONSTRAINT "outbox_messages_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "people" ADD CONSTRAINT "people_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "people" ADD CONSTRAINT "people_price_vote_id_price_ranges_id_fk" FOREIGN KEY ("price_vote_id") REFERENCES "public"."price_ranges"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_ranges" ADD CONSTRAINT "price_ranges_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variation_votes" ADD CONSTRAINT "variation_votes_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variation_votes" ADD CONSTRAINT "variation_votes_variation_id_variations_id_fk" FOREIGN KEY ("variation_id") REFERENCES "public"."variations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variations" ADD CONSTRAINT "variations_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "message_statuses_dedupe_idx" ON "message_statuses" USING btree ("wamid","status");--> statement-breakpoint
CREATE INDEX "message_statuses_outbox_idx" ON "message_statuses" USING btree ("outbox_id");--> statement-breakpoint
CREATE INDEX "outbox_person_idx" ON "outbox_messages" USING btree ("person_id");--> statement-breakpoint
CREATE INDEX "outbox_queued_idx" ON "outbox_messages" USING btree ("state","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "people_event_phone_key_idx" ON "people" USING btree ("event_id","phone_key");--> statement-breakpoint
CREATE INDEX "people_event_idx" ON "people" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "price_ranges_event_idx" ON "price_ranges" USING btree ("event_id","position");--> statement-breakpoint
CREATE INDEX "variations_event_idx" ON "variations" USING btree ("event_id","position");