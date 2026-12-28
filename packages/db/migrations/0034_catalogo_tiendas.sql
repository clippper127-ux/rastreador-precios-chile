CREATE TABLE "store_items" (
	"url" text PRIMARY KEY NOT NULL,
	"store_id" text NOT NULL,
	"title" text NOT NULL,
	"sku" text,
	"image_url" text,
	"search" text NOT NULL,
	"price_normal" integer NOT NULL,
	"price_offer" integer,
	"in_stock" boolean DEFAULT true NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "store_items_store_idx" ON "store_items" USING btree ("store_id","checked_at");--> statement-breakpoint
-- Solo el servidor la lee y escribe (nada por la API pública de Supabase).
ALTER TABLE "store_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON "store_items" FROM anon, authenticated;