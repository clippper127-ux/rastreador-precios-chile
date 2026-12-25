CREATE TABLE "pharmacy_items" (
	"url" text PRIMARY KEY NOT NULL,
	"pharmacy" text NOT NULL,
	"title" text NOT NULL,
	"brand" text,
	"active" text,
	"search" text NOT NULL,
	"common" boolean DEFAULT false NOT NULL,
	"price_normal" integer,
	"price_offer" integer,
	"price_card" integer,
	"in_stock" boolean,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"checked_at" timestamp with time zone,
	"tried_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "pharmacy_items_turn_idx" ON "pharmacy_items" USING btree ("pharmacy","tried_at");--> statement-breakpoint
-- Solo el servidor la lee y escribe (nada por la API pública de Supabase).
ALTER TABLE "pharmacy_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON "pharmacy_items" FROM anon, authenticated;