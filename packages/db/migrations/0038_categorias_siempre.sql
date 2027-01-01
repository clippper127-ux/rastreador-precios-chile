ALTER TABLE "profiles" ADD COLUMN "radar_cats_always" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
-- Pedido del 1 ene 2027: los perfumes se muestran aunque el mensaje traiga una palabra bloqueada.
UPDATE "profiles" SET "radar_cats_always" = '{perfumes}' WHERE "telegram_chat_id" IS NOT NULL AND cardinality("radar_block_words") > 0;
