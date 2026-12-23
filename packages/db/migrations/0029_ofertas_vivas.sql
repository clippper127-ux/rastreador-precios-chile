ALTER TABLE "deal_posts" ADD COLUMN "live_state" text;--> statement-breakpoint
ALTER TABLE "deal_posts" ADD COLUMN "live_price" integer;--> statement-breakpoint
ALTER TABLE "deal_posts" ADD COLUMN "live_via" text;--> statement-breakpoint
ALTER TABLE "deal_posts" ADD COLUMN "live_url" text;--> statement-breakpoint
ALTER TABLE "deal_posts" ADD COLUMN "live_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "deal_posts" ADD COLUMN "live_tried_at" timestamp with time zone;