CREATE TABLE "price_refs" (
	"product_id" uuid NOT NULL,
	"source" text NOT NULL,
	"store" text NOT NULL,
	"day" date NOT NULL,
	"price" integer NOT NULL,
	CONSTRAINT "price_refs_product_id_source_store_day_pk" PRIMARY KEY("product_id","source","store","day")
);
--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "history_tried_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "price_refs" ADD CONSTRAINT "price_refs_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Solo el servidor la lee y escribe (nada por la API pública de Supabase).
ALTER TABLE "price_refs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON "price_refs" FROM anon, authenticated;--> statement-breakpoint
-- Cupones que quedaron como "vistos hoy" por un mensaje fijado o editado: vale la fecha en que se publicó.
UPDATE "deal_coupons" c SET "last_seen_at" = p."posted_at", "first_seen_at" = least(c."first_seen_at", p."posted_at")
FROM "deal_posts" p WHERE p."id" = c."post_id" AND p."posted_at" < c."last_seen_at" - interval '1 day';
