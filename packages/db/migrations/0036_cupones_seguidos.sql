ALTER TABLE "profiles" ADD COLUMN "coupon_alerts" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "coupon_alert_last_id" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Parte desde los cupones de ahora: no avisa los anteriores.
UPDATE "profiles" SET "coupon_alert_last_id" = (SELECT coalesce(max("id"), 0) FROM "deal_coupons");
