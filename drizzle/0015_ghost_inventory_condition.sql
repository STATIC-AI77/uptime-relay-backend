ALTER TABLE "ghost_inventory" ADD COLUMN "part_condition" text DEFAULT 'NEW_WITH_PAPERS' NOT NULL;--> statement-breakpoint
ALTER TABLE "ghost_inventory" ADD COLUMN "provenance_note" text;