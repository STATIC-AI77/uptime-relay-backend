ALTER TABLE "pings" ADD COLUMN "part_condition" text DEFAULT 'NEW_WITH_PAPERS' NOT NULL;--> statement-breakpoint
ALTER TABLE "pings" ADD COLUMN "provenance_note" text;--> statement-breakpoint
ALTER TABLE "swaps" ADD COLUMN "part_condition" text DEFAULT 'NEW_WITH_PAPERS' NOT NULL;--> statement-breakpoint
ALTER TABLE "swaps" ADD COLUMN "provenance_note" text;--> statement-breakpoint
ALTER TABLE "swaps" ADD COLUMN "machine_risk_exposure_inr" integer DEFAULT 2500000 NOT NULL;--> statement-breakpoint
ALTER TABLE "swaps" ADD COLUMN "high_machine_risk_warning" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "swaps" ADD COLUMN "inspection_status" text DEFAULT 'NOT_REQUIRED' NOT NULL;--> statement-breakpoint
ALTER TABLE "swaps" ADD COLUMN "inspection_result" jsonb;--> statement-breakpoint
ALTER TABLE "swaps" ADD COLUMN "burn_in_status" text DEFAULT 'NONE' NOT NULL;--> statement-breakpoint
ALTER TABLE "swaps" ADD COLUMN "burn_in_ends_at" timestamp (6) with time zone;--> statement-breakpoint
ALTER TABLE "swaps" ADD COLUMN "payment_status" text DEFAULT 'SIMULATED' NOT NULL;--> statement-breakpoint
ALTER TABLE "swaps" ADD COLUMN "razorpay_payment_id" text;--> statement-breakpoint
ALTER TABLE "swaps" ADD COLUMN "delivery_otp" varchar(16);--> statement-breakpoint
ALTER TABLE "swaps" ADD COLUMN "delivered_at" timestamp (6) with time zone;