CREATE TABLE "sku_equivalent_suggestions" (
	"id" text PRIMARY KEY NOT NULL,
	"swap_id" text NOT NULL,
	"primary_sku" text NOT NULL,
	"equivalent_sku" text NOT NULL,
	"primary_brand" text NOT NULL,
	"equivalent_brand" text NOT NULL,
	"category" text NOT NULL,
	"specs" jsonb NOT NULL,
	"compatibility_score" double precision DEFAULT 0.88 NOT NULL,
	"notes" text NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"created_at" timestamp (6) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sku_equivalent_suggestions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "sku_equivalent_suggestions" ADD CONSTRAINT "sku_equivalent_suggestions_swap_id_swaps_id_fk" FOREIGN KEY ("swap_id") REFERENCES "public"."swaps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sku_equiv_suggestions_swap_idx" ON "sku_equivalent_suggestions" USING btree ("swap_id");