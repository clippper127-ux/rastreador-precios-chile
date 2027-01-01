ALTER TABLE "deal_posts" ADD COLUMN "private_from" text;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "forward_alerts" boolean DEFAULT true NOT NULL;