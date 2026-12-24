CREATE TABLE "shopping_items" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "shopping_items_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"qty" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "usage_daily" (
	"day" date NOT NULL,
	"source" text NOT NULL,
	"bytes" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "usage_daily_day_source_pk" PRIMARY KEY("day","source")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "shopping_items_user_name_uq" ON "shopping_items" USING btree ("user_id","name");--> statement-breakpoint
-- Solo el servidor las lee y escribe (nada por la API pública de Supabase).
ALTER TABLE "shopping_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON "shopping_items" FROM anon, authenticated;--> statement-breakpoint
ALTER TABLE "usage_daily" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON "usage_daily" FROM anon, authenticated;
