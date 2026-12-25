ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "google_sub" text;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "auth_provider" text DEFAULT 'local' NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "users_google_sub_unique_idx" ON "users" USING btree ("google_sub") WHERE "google_sub" IS NOT NULL;
