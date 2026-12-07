CREATE TABLE "ai_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"model" text,
	"base_url" text,
	"label" text,
	"secret_id" uuid NOT NULL,
	"hint" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"last_ok_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "ai_keys_user_provider_uq" ON "ai_keys" USING btree ("user_id","provider");--> statement-breakpoint
-- Solo el servidor la lee (nada por la API pública de Supabase). Las claves en sí van cifradas en vault.secrets.
ALTER TABLE "ai_keys" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON "ai_keys" FROM anon, authenticated;