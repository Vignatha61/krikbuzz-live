CREATE TABLE IF NOT EXISTS "cricket_api_quota" (
	"provider" text PRIMARY KEY NOT NULL,
	"day_key" text NOT NULL,
	"hits_used" integer DEFAULT 0 NOT NULL,
	"daily_limit" integer DEFAULT 100 NOT NULL,
	"cooldown_until" timestamp with time zone,
	"last_synced_at" timestamp with time zone,
	"last_schedule_synced_at" timestamp with time zone,
	"last_success_at" timestamp with time zone,
	"last_error" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN IF NOT EXISTS "scorecard_synced_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN IF NOT EXISTS "squad_synced_at" timestamp with time zone;
