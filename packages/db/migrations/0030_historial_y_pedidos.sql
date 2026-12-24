CREATE TABLE "deal_prices" (
	"key" bigint NOT NULL,
	"day" date NOT NULL,
	"price" integer NOT NULL,
	CONSTRAINT "deal_prices_key_day_pk" PRIMARY KEY("key","day")
);
--> statement-breakpoint
CREATE TABLE "deal_requests" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "deal_requests_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" uuid NOT NULL,
	"query" text NOT NULL,
	"max_price" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "deal_bins" ADD COLUMN "group_yes" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "deal_bins" ADD COLUMN "group_no" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "deal_posts" ADD COLUMN "store" text;--> statement-breakpoint
ALTER TABLE "deal_posts" ADD COLUMN "title" text;--> statement-breakpoint
ALTER TABLE "deal_posts" ADD COLUMN "price_now" integer;--> statement-breakpoint
ALTER TABLE "deal_posts" ADD COLUMN "price_before" integer;--> statement-breakpoint
ALTER TABLE "deal_posts" ADD COLUMN "price_keys" bigint[] DEFAULT '{}'::bigint[] NOT NULL;--> statement-breakpoint
ALTER TABLE "deal_posts" ADD COLUMN "views" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "deal_posts" ADD COLUMN "forwards" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "deal_posts" ADD COLUMN "bad_reactions" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "deal_posts" ADD COLUMN "pinned" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "deal_requests_user_query_uq" ON "deal_requests" USING btree ("user_id","query");--> statement-breakpoint
-- Solo el servidor las lee y escribe (nada por la API pública de Supabase).
ALTER TABLE "deal_prices" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON "deal_prices" FROM anon, authenticated;--> statement-breakpoint
ALTER TABLE "deal_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON "deal_requests" FROM anon, authenticated;
