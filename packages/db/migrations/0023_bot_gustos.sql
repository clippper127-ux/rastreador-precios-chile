ALTER TABLE "coupon_hunts" ADD COLUMN "notify" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "coupon_hunts" ADD COLUMN "auto" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "coupon_hunts" ADD COLUMN "sent_codes" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "deal_matches" ADD COLUMN "vote" smallint;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "auto_coupons" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "bot_pending" text;