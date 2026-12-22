CREATE TABLE "deal_bin_votes" (
	"bin_id" bigint NOT NULL,
	"user_id" uuid NOT NULL,
	"works" boolean NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "deal_bins" ADD COLUMN "card_type" text;--> statement-breakpoint
ALTER TABLE "deal_bins" ADD COLUMN "card_tier" text;--> statement-breakpoint
ALTER TABLE "deal_bin_votes" ADD CONSTRAINT "deal_bin_votes_bin_id_deal_bins_id_fk" FOREIGN KEY ("bin_id") REFERENCES "public"."deal_bins"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "deal_bin_votes_uq" ON "deal_bin_votes" USING btree ("bin_id","user_id");--> statement-breakpoint
-- Solo el servidor la lee y escribe (nada por la API pública de Supabase).
ALTER TABLE "deal_bin_votes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON "deal_bin_votes" FROM anon, authenticated;
