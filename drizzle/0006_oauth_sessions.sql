CREATE TABLE IF NOT EXISTS "oauth_states" (
	"state_hash" text PRIMARY KEY NOT NULL,
	"nonce_hash" text,
	"oidc_nonce" text NOT NULL,
	"code_verifier" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"initiator_origin" text NOT NULL,
	"client_binding_hash" text,
	"initiator_cookie_hash" text,
	"start_proof_hash" text,
	"start_consumed_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "oauth_states_expires_at_idx" ON "oauth_states" USING btree ("expires_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "oauth_handoffs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"handoff_hash" text NOT NULL,
	"status" text DEFAULT 'completed' NOT NULL,
	"user_id" uuid,
	"error_message" text,
	"initiator_origin" text NOT NULL,
	"client_binding_hash" text,
	"initiator_cookie_hash" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "oauth_handoffs" ADD CONSTRAINT "oauth_handoffs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "oauth_handoffs_hash_unique_idx" ON "oauth_handoffs" USING btree ("handoff_hash");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "oauth_handoffs_client_binding_unique_idx" ON "oauth_handoffs" USING btree ("client_binding_hash") WHERE ("client_binding_hash" IS NOT NULL);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "oauth_handoffs_expires_at_idx" ON "oauth_handoffs" USING btree ("expires_at");
