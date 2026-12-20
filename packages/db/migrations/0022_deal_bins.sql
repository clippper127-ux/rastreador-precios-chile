CREATE TABLE "deal_bins" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "deal_bins_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"bin" text NOT NULL,
	"bank" text,
	"store" text,
	"store_key" text DEFAULT '' NOT NULL,
	"benefit" text,
	"post_id" bigint,
	"channel_id" text NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "deal_bins" ADD CONSTRAINT "deal_bins_post_id_deal_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."deal_posts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_bins" ADD CONSTRAINT "deal_bins_channel_id_deal_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."deal_channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "deal_bins_bin_store_uq" ON "deal_bins" USING btree ("bin","store_key");--> statement-breakpoint
CREATE INDEX "deal_bins_seen_idx" ON "deal_bins" USING btree ("last_seen_at" DESC NULLS LAST);--> statement-breakpoint
-- Solo el servidor la lee y escribe (nada por la API pública de Supabase).
ALTER TABLE "deal_bins" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON "deal_bins" FROM anon, authenticated;
