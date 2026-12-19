CREATE TABLE "coupon_hunts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"store" text DEFAULT '' NOT NULL,
	"extra" text,
	"web_status" text DEFAULT 'pending' NOT NULL,
	"telegram_status" text DEFAULT 'pending' NOT NULL,
	"web_started_at" timestamp with time zone,
	"candidates" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"log" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "coupon_hunts_user_idx" ON "coupon_hunts" USING btree ("user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
-- Solo el servidor la lee y escribe (nada por la API pública de Supabase).
ALTER TABLE "coupon_hunts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON "coupon_hunts" FROM anon, authenticated;
