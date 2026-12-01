ALTER TYPE "public"."alert_status" ADD VALUE 'paused';--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "pause_alerts" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "pause_radar" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "pause_ai" boolean DEFAULT false NOT NULL;