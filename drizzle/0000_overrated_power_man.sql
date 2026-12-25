CREATE TYPE "public"."match_status" AS ENUM('live', 'innings_break', 'completed');--> statement-breakpoint
CREATE TYPE "public"."prediction_status" AS ENUM('pending', 'scored');--> statement-breakpoint
CREATE TYPE "public"."user_role" AS ENUM('fan', 'admin');--> statement-breakpoint
CREATE TABLE "balls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"match_id" text NOT NULL,
	"seq" integer NOT NULL,
	"cycle_number" integer DEFAULT 1 NOT NULL,
	"innings" integer NOT NULL,
	"over_number" integer NOT NULL,
	"ball_in_over" integer NOT NULL,
	"display_over" text NOT NULL,
	"legal_ball_number" integer NOT NULL,
	"batting_team" text NOT NULL,
	"bowling_team" text NOT NULL,
	"batter_id" text NOT NULL,
	"batter_name" text NOT NULL,
	"non_striker_name" text NOT NULL,
	"bowler_id" text NOT NULL,
	"bowler_name" text NOT NULL,
	"runs_bat" integer DEFAULT 0 NOT NULL,
	"runs_extra" integer DEFAULT 0 NOT NULL,
	"runs_total" integer DEFAULT 0 NOT NULL,
	"extra_type" text,
	"is_legal" boolean DEFAULT true NOT NULL,
	"is_wicket" boolean DEFAULT false NOT NULL,
	"wicket_type" text,
	"is_boundary" boolean DEFAULT false NOT NULL,
	"chip" text NOT NULL,
	"score_after" integer NOT NULL,
	"wickets_after" integer NOT NULL,
	"overs_after" text NOT NULL,
	"commentary" text NOT NULL,
	"ai_commentary" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"match_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"user_name" text NOT NULL,
	"user_role" "user_role" DEFAULT 'fan' NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "innings_summaries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"match_id" text NOT NULL,
	"cycle_number" integer DEFAULT 1 NOT NULL,
	"innings" integer NOT NULL,
	"batting_team" text NOT NULL,
	"runs" integer NOT NULL,
	"wickets" integer NOT NULL,
	"overs" text NOT NULL,
	"run_rate" text NOT NULL,
	"highlights" jsonb NOT NULL,
	"summary_text" text NOT NULL,
	"source" text DEFAULT 'stats' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "leaderboard_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"match_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"user_name" text NOT NULL,
	"total_points" integer DEFAULT 0 NOT NULL,
	"predictions_count" integer DEFAULT 0 NOT NULL,
	"exact_hits" integer DEFAULT 0 NOT NULL,
	"adjacent_hits" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "match_player_stats" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"match_id" text NOT NULL,
	"cycle_number" integer DEFAULT 1 NOT NULL,
	"innings" integer NOT NULL,
	"player_id" text NOT NULL,
	"player_name" text NOT NULL,
	"team" text NOT NULL,
	"batting_position" integer DEFAULT 0 NOT NULL,
	"runs" integer DEFAULT 0 NOT NULL,
	"balls_faced" integer DEFAULT 0 NOT NULL,
	"fours" integer DEFAULT 0 NOT NULL,
	"sixes" integer DEFAULT 0 NOT NULL,
	"is_out" boolean DEFAULT false NOT NULL,
	"dismissal_text" text,
	"has_batted" boolean DEFAULT false NOT NULL,
	"is_on_strike" boolean DEFAULT false NOT NULL,
	"is_at_crease" boolean DEFAULT false NOT NULL,
	"balls_bowled" integer DEFAULT 0 NOT NULL,
	"runs_conceded" integer DEFAULT 0 NOT NULL,
	"wickets_taken" integer DEFAULT 0 NOT NULL,
	"wides" integer DEFAULT 0 NOT NULL,
	"no_balls" integer DEFAULT 0 NOT NULL,
	"maidens" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "matches" (
	"id" text PRIMARY KEY NOT NULL,
	"series_name" text NOT NULL,
	"team_a" text NOT NULL,
	"team_b" text NOT NULL,
	"team_a_short" text NOT NULL,
	"team_b_short" text NOT NULL,
	"venue" text NOT NULL,
	"overs_per_innings" integer DEFAULT 20 NOT NULL,
	"status" "match_status" DEFAULT 'live' NOT NULL,
	"cycle_number" integer DEFAULT 1 NOT NULL,
	"current_innings" integer DEFAULT 1 NOT NULL,
	"batting_team" text NOT NULL,
	"bowling_team" text NOT NULL,
	"target" integer,
	"first_innings_runs" integer,
	"first_innings_wickets" integer,
	"first_innings_overs" text,
	"result_text" text,
	"current_seq" integer DEFAULT 0 NOT NULL,
	"total_runs" integer DEFAULT 0 NOT NULL,
	"wickets" integer DEFAULT 0 NOT NULL,
	"legal_balls" integer DEFAULT 0 NOT NULL,
	"striker_player_id" text,
	"non_striker_player_id" text,
	"current_bowler_id" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "players" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"team" text NOT NULL,
	"team_short" text NOT NULL,
	"role" text NOT NULL,
	"batting_order" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "predictions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"match_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"cycle_number" integer DEFAULT 1 NOT NULL,
	"innings" integer NOT NULL,
	"over_number" integer NOT NULL,
	"bucket" text NOT NULL,
	"status" "prediction_status" DEFAULT 'pending' NOT NULL,
	"actual_runs" integer,
	"points" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"password_hash" text NOT NULL,
	"role" "user_role" DEFAULT 'fan' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "balls" ADD CONSTRAINT "balls_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "innings_summaries" ADD CONSTRAINT "innings_summaries_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leaderboard_entries" ADD CONSTRAINT "leaderboard_entries_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leaderboard_entries" ADD CONSTRAINT "leaderboard_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "match_player_stats" ADD CONSTRAINT "match_player_stats_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "match_player_stats" ADD CONSTRAINT "match_player_stats_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "predictions" ADD CONSTRAINT "predictions_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "predictions" ADD CONSTRAINT "predictions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "balls_match_seq_unique_idx" ON "balls" USING btree ("match_id","seq");--> statement-breakpoint
CREATE INDEX "balls_match_innings_over_idx" ON "balls" USING btree ("match_id","cycle_number","innings","over_number");--> statement-breakpoint
CREATE INDEX "chat_messages_match_created_idx" ON "chat_messages" USING btree ("match_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "innings_summaries_unique_idx" ON "innings_summaries" USING btree ("match_id","cycle_number","innings");--> statement-breakpoint
CREATE UNIQUE INDEX "leaderboard_match_user_unique_idx" ON "leaderboard_entries" USING btree ("match_id","user_id");--> statement-breakpoint
CREATE INDEX "leaderboard_match_points_idx" ON "leaderboard_entries" USING btree ("match_id","total_points");--> statement-breakpoint
CREATE UNIQUE INDEX "match_player_stats_unique_idx" ON "match_player_stats" USING btree ("match_id","cycle_number","innings","player_id");--> statement-breakpoint
CREATE INDEX "match_player_stats_match_idx" ON "match_player_stats" USING btree ("match_id","cycle_number","innings");--> statement-breakpoint
CREATE UNIQUE INDEX "predictions_user_over_unique_idx" ON "predictions" USING btree ("match_id","user_id","cycle_number","innings","over_number");--> statement-breakpoint
CREATE INDEX "predictions_match_over_idx" ON "predictions" USING btree ("match_id","cycle_number","innings","over_number");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_unique_idx" ON "users" USING btree ("email");