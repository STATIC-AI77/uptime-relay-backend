ALTER TABLE "swaps" ADD COLUMN "bridge_insurance_opt_in" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "swaps" ADD COLUMN "bridge_insurance_fee_inr" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "swaps" ADD COLUMN "bridge_cover_cap_inr" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "swaps" ADD COLUMN "escrow_breakdown" jsonb;--> statement-breakpoint
ALTER TABLE "swaps" ADD COLUMN "misrepresentation_penalty_inr" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "swaps" ADD COLUMN "damage_claim" jsonb;--> statement-breakpoint
ALTER TABLE "units" ADD COLUMN "used_listing_suspended" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "units" ADD COLUMN "bounty_wallet_balance_inr" integer DEFAULT 5000 NOT NULL;