ALTER TABLE "deal_matches" ADD COLUMN "sent_at" timestamp with time zone;--> statement-breakpoint
-- Historial: hasta el 22/12/2026 todo lo procesado se mandaba (recién ahí empezó a saltarse repetidas y agotadas).
-- De ese día quedan 4 avisos que se dan por enviados.
UPDATE "deal_matches" m SET "sent_at" = m."notified_at"
FROM "deal_posts" p
WHERE p."id" = m."post_id" AND m."notified_at" IS NOT NULL AND NOT ('agotada' = ANY(p."flags"));
