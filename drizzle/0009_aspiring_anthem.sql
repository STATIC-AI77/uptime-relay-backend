CREATE TABLE "cluster_pools" (
	"id" text PRIMARY KEY NOT NULL,
	"zone" text NOT NULL,
	"sku" text NOT NULL,
	"part_name" text NOT NULL,
	"category" text NOT NULL,
	"affected_units_count" integer NOT NULL,
	"breakdowns_last_90_days" integer NOT NULL,
	"unit_cost_inr" integer NOT NULL,
	"per_unit_contribution_inr" integer NOT NULL,
	"anchor_dealer_unit_id" text NOT NULL,
	"anchor_dealer_name" text NOT NULL,
	"estimated_dispatch_minutes" integer DEFAULT 20 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "crisis_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"requesting_unit_id" text NOT NULL,
	"requested_sku" text NOT NULL,
	"part_description" text NOT NULL,
	"category" text NOT NULL,
	"hourly_downtime_cost_inr" integer NOT NULL,
	"oem_lead_time_hours" integer DEFAULT 72 NOT NULL,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"created_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp (6) with time zone
);
--> statement-breakpoint
CREATE TABLE "gate_passes" (
	"id" text PRIMARY KEY NOT NULL,
	"swap_id" text NOT NULL,
	"rgp_number" text NOT NULL,
	"from_unit_id" text NOT NULL,
	"from_unit_name" text NOT NULL,
	"from_gstin" varchar(15) NOT NULL,
	"to_unit_id" text NOT NULL,
	"to_unit_name" text NOT NULL,
	"to_gstin" varchar(15) NOT NULL,
	"sku" text NOT NULL,
	"part_name" text NOT NULL,
	"quantity" integer DEFAULT 1 NOT NULL,
	"qr_payload" text NOT NULL,
	"signature_token" text NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"issued_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	"verified_at" timestamp (6) with time zone,
	CONSTRAINT "gate_passes_rgp_number_unique" UNIQUE("rgp_number")
);
--> statement-breakpoint
CREATE TABLE "ghost_inventory" (
	"id" text PRIMARY KEY NOT NULL,
	"unit_id" text NOT NULL,
	"sku" text NOT NULL,
	"normalized_sku" text NOT NULL,
	"part_name" text NOT NULL,
	"brand" text NOT NULL,
	"category" text NOT NULL,
	"estimated_qty_min" integer DEFAULT 1 NOT NULL,
	"estimated_qty_max" integer DEFAULT 2 NOT NULL,
	"confidence_score" double precision DEFAULT 0.75 NOT NULL,
	"last_purchased_at" timestamp (6) with time zone,
	"source_type" text NOT NULL,
	"raw_snippet" text,
	"unit_price_inr" integer NOT NULL,
	"created_at" timestamp (6) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pings" (
	"id" text PRIMARY KEY NOT NULL,
	"crisis_id" text NOT NULL,
	"target_unit_id" text NOT NULL,
	"sku" text NOT NULL,
	"tier" integer NOT NULL,
	"bounty_inr" integer NOT NULL,
	"status" text DEFAULT 'SENT' NOT NULL,
	"verification_photo_url" text,
	"responded_at" timestamp (6) with time zone,
	"expires_at" timestamp (6) with time zone NOT NULL,
	"created_at" timestamp (6) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sku_equivalents" (
	"id" text PRIMARY KEY NOT NULL,
	"primary_sku" text NOT NULL,
	"equivalent_sku" text NOT NULL,
	"primary_brand" text NOT NULL,
	"equivalent_brand" text NOT NULL,
	"category" text NOT NULL,
	"specs" jsonb NOT NULL,
	"compatibility_score" double precision DEFAULT 0.95 NOT NULL,
	"notes" text
);
--> statement-breakpoint
CREATE TABLE "swaps" (
	"id" text PRIMARY KEY NOT NULL,
	"crisis_id" text NOT NULL,
	"ping_id" text NOT NULL,
	"borrower_unit_id" text NOT NULL,
	"lender_unit_id" text NOT NULL,
	"sku" text NOT NULL,
	"tier" integer NOT NULL,
	"part_mrp_inr" integer NOT NULL,
	"urgency_bounty_inr" integer NOT NULL,
	"total_escrow_inr" integer NOT NULL,
	"status" text DEFAULT 'CONFIRMED' NOT NULL,
	"restock_po_number" text,
	"restock_eta_hours" integer,
	"created_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (6) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "units" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"zone" text NOT NULL,
	"address" text NOT NULL,
	"lat" double precision NOT NULL,
	"lng" double precision NOT NULL,
	"gstin" varchar(15) NOT NULL,
	"contact_name" text NOT NULL,
	"contact_phone" varchar(32) NOT NULL,
	"trust_score" integer DEFAULT 80 NOT NULL,
	"swaps_completed" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp (6) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cluster_pools" ADD CONSTRAINT "cluster_pools_anchor_dealer_unit_id_units_id_fk" FOREIGN KEY ("anchor_dealer_unit_id") REFERENCES "public"."units"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crisis_requests" ADD CONSTRAINT "crisis_requests_requesting_unit_id_units_id_fk" FOREIGN KEY ("requesting_unit_id") REFERENCES "public"."units"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gate_passes" ADD CONSTRAINT "gate_passes_swap_id_swaps_id_fk" FOREIGN KEY ("swap_id") REFERENCES "public"."swaps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gate_passes" ADD CONSTRAINT "gate_passes_from_unit_id_units_id_fk" FOREIGN KEY ("from_unit_id") REFERENCES "public"."units"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gate_passes" ADD CONSTRAINT "gate_passes_to_unit_id_units_id_fk" FOREIGN KEY ("to_unit_id") REFERENCES "public"."units"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ghost_inventory" ADD CONSTRAINT "ghost_inventory_unit_id_units_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."units"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pings" ADD CONSTRAINT "pings_crisis_id_crisis_requests_id_fk" FOREIGN KEY ("crisis_id") REFERENCES "public"."crisis_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pings" ADD CONSTRAINT "pings_target_unit_id_units_id_fk" FOREIGN KEY ("target_unit_id") REFERENCES "public"."units"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "swaps" ADD CONSTRAINT "swaps_crisis_id_crisis_requests_id_fk" FOREIGN KEY ("crisis_id") REFERENCES "public"."crisis_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "swaps" ADD CONSTRAINT "swaps_ping_id_pings_id_fk" FOREIGN KEY ("ping_id") REFERENCES "public"."pings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "swaps" ADD CONSTRAINT "swaps_borrower_unit_id_units_id_fk" FOREIGN KEY ("borrower_unit_id") REFERENCES "public"."units"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "swaps" ADD CONSTRAINT "swaps_lender_unit_id_units_id_fk" FOREIGN KEY ("lender_unit_id") REFERENCES "public"."units"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cluster_pools_zone_idx" ON "cluster_pools" USING btree ("zone");--> statement-breakpoint
CREATE INDEX "crisis_requests_unit_idx" ON "crisis_requests" USING btree ("requesting_unit_id");--> statement-breakpoint
CREATE INDEX "gate_passes_swap_idx" ON "gate_passes" USING btree ("swap_id");--> statement-breakpoint
CREATE INDEX "ghost_inventory_unit_idx" ON "ghost_inventory" USING btree ("unit_id");--> statement-breakpoint
CREATE INDEX "ghost_inventory_norm_sku_idx" ON "ghost_inventory" USING btree ("normalized_sku");--> statement-breakpoint
CREATE INDEX "pings_crisis_idx" ON "pings" USING btree ("crisis_id");--> statement-breakpoint
CREATE INDEX "pings_target_unit_idx" ON "pings" USING btree ("target_unit_id");--> statement-breakpoint
CREATE INDEX "sku_equivalents_primary_idx" ON "sku_equivalents" USING btree ("primary_sku");--> statement-breakpoint
CREATE INDEX "sku_equivalents_equiv_idx" ON "sku_equivalents" USING btree ("equivalent_sku");--> statement-breakpoint
CREATE INDEX "swaps_crisis_idx" ON "swaps" USING btree ("crisis_id");--> statement-breakpoint
CREATE INDEX "units_zone_idx" ON "units" USING btree ("zone");--> statement-breakpoint
CREATE INDEX "units_type_idx" ON "units" USING btree ("type");