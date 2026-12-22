ALTER TABLE "deal_bins" ALTER COLUMN "channel_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "deal_bins" ADD COLUMN "stores" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "deal_bins" ADD COLUMN "added_by" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "bin_banks" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "bin_alert_last_id" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
-- El BIN es del banco, no de la tienda: una sola fila por BIN (la más reciente), con las tiendas juntas.
UPDATE "deal_bins" b SET "stores" = s.stores,
  "bank" = coalesce(b."bank", s.bank), "benefit" = coalesce(b."benefit", s.benefit),
  "card_type" = coalesce(b."card_type", s.card_type), "card_tier" = coalesce(b."card_tier", s.card_tier),
  "first_seen_at" = s.first_seen
FROM (SELECT "bin", coalesce(array_agg(DISTINCT "store") FILTER (WHERE "store" IS NOT NULL), '{}') stores,
  max("bank") bank, max("benefit") benefit, max("card_type") card_type, max("card_tier") card_tier, min("first_seen_at") first_seen
  FROM "deal_bins" GROUP BY "bin") s WHERE s."bin" = b."bin";--> statement-breakpoint
INSERT INTO "deal_bin_votes" ("bin_id", "user_id", "works", "updated_at")
SELECT DISTINCT ON (k.id, v."user_id") k.id, v."user_id", v."works", v."updated_at"
FROM "deal_bin_votes" v JOIN "deal_bins" b ON b."id" = v."bin_id"
JOIN (SELECT DISTINCT ON ("bin") "bin", "id" FROM "deal_bins" ORDER BY "bin", "last_seen_at" DESC, "id" DESC) k ON k."bin" = b."bin"
ORDER BY k.id, v."user_id", v."updated_at" DESC
ON CONFLICT ("bin_id", "user_id") DO UPDATE SET "works" = excluded."works", "updated_at" = excluded."updated_at";--> statement-breakpoint
DELETE FROM "deal_bins" b USING (SELECT DISTINCT ON ("bin") "bin", "id" FROM "deal_bins" ORDER BY "bin", "last_seen_at" DESC, "id" DESC) k
WHERE k."bin" = b."bin" AND k."id" <> b."id";--> statement-breakpoint
UPDATE "deal_bins" SET "store_key" = '' WHERE "store_key" <> '';
