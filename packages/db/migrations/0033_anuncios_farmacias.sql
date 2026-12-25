CREATE TABLE "pharmacy_banners" (
	"url" text PRIMARY KEY NOT NULL,
	"pharmacy" text NOT NULL,
	"deals" jsonb,
	"tries" integer DEFAULT 0 NOT NULL,
	"seen_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pharmacy_items" ADD COLUMN "programs" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
-- Solo el servidor la lee y escribe (nada por la API pública de Supabase).
ALTER TABLE "pharmacy_banners" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON "pharmacy_banners" FROM anon, authenticated;