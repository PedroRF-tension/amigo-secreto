ALTER TYPE "public"."message_kind" ADD VALUE 'starter';--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "starter_person_id" uuid;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "starter_announced_at" timestamp with time zone;