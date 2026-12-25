import {
  pgTable,
  pgEnum,
  text,
  integer,
  boolean,
  timestamp,
  uuid,
  jsonb,
  uniqueIndex,
  index,
} from 'drizzle-orm/pg-core';

import { sql } from 'drizzle-orm';

export const userRoleEnum = pgEnum('user_role', ['fan', 'admin']);
export const matchStatusEnum = pgEnum('match_status', ['upcoming', 'live', 'innings_break', 'completed']);
export const predictionStatusEnum = pgEnum('prediction_status', ['pending', 'scored']);

export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    email: text('email').notNull(),
    name: text('name').notNull(),
    passwordHash: text('password_hash').notNull(),
    role: userRoleEnum('role').notNull().default('fan'),
    emailVerified: boolean('email_verified').notNull().default(true),
    tokenVersion: integer('token_version').notNull().default(0),
    googleSub: text('google_sub'),
    authProvider: text('auth_provider').notNull().default('local'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('users_email_unique_idx').on(table.email),
    uniqueIndex('users_google_sub_unique_idx')
      .on(table.googleSub)
      .where(sql`${table.googleSub} IS NOT NULL`),
  ],
);

export const authOtps = pgTable(
  'auth_otps',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    email: text('email').notNull(),
    purpose: text('purpose').notNull(),
    otpHash: text('otp_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    lastSentAt: timestamp('last_sent_at', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('auth_otps_email_purpose_created_idx').on(table.email, table.purpose, table.createdAt)],
);

export const passwordResetTokens = pgTable(
  'password_reset_tokens',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('password_reset_tokens_hash_unique_idx').on(table.tokenHash),
    index('password_reset_tokens_user_idx').on(table.userId),
  ],
);

export const players = pgTable(
  'players',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    team: text('team').notNull(),
    teamShort: text('team_short').notNull(),
    role: text('role').notNull(),
    battingOrder: integer('batting_order').notNull(),
    country: text('country'),
    playerImg: text('player_img'),
    provider: text('provider'),
    providerPlayerId: text('provider_player_id'),
    battingStyle: text('batting_style'),
    bowlingStyle: text('bowling_style'),
  },
  (table) => [
    uniqueIndex('players_provider_id_unique_idx')
      .on(table.provider, table.providerPlayerId)
      .where(sql`${table.providerPlayerId} IS NOT NULL`),
  ],
);

export const matches = pgTable(
  'matches',
  {
    id: text('id').primaryKey(),
    seriesName: text('series_name').notNull(),
    teamA: text('team_a').notNull(),
    teamB: text('team_b').notNull(),
    teamAShort: text('team_a_short').notNull(),
    teamBShort: text('team_b_short').notNull(),
    venue: text('venue').notNull(),
    oversPerInnings: integer('overs_per_innings').notNull().default(20),
    status: matchStatusEnum('status').notNull().default('live'),
    cycleNumber: integer('cycle_number').notNull().default(1),
    currentInnings: integer('current_innings').notNull().default(1),
    battingTeam: text('batting_team').notNull(),
    bowlingTeam: text('bowling_team').notNull(),
    target: integer('target'),
    firstInningsRuns: integer('first_innings_runs'),
    firstInningsWickets: integer('first_innings_wickets'),
    firstInningsOvers: text('first_innings_overs'),
    resultText: text('result_text'),
    currentSeq: integer('current_seq').notNull().default(0),
    totalRuns: integer('total_runs').notNull().default(0),
    wickets: integer('wickets').notNull().default(0),
    legalBalls: integer('legal_balls').notNull().default(0),
    strikerPlayerId: text('striker_player_id'),
    nonStrikerPlayerId: text('non_striker_player_id'),
    currentBowlerId: text('current_bowler_id'),
    matchType: text('match_type'),
    gender: text('gender'),
    category: text('category'),
    teamAImg: text('team_a_img'),
    teamBImg: text('team_b_img'),
    scheduledAt: timestamp('scheduled_at', { withTimezone: true }),
    matchStarted: boolean('match_started').notNull().default(false),
    matchEnded: boolean('match_ended').notNull().default(false),
    provider: text('provider'),
    providerMatchId: text('provider_match_id'),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    scorecardSyncedAt: timestamp('scorecard_synced_at', { withTimezone: true }),
    squadSyncedAt: timestamp('squad_synced_at', { withTimezone: true }),
    isArchived: boolean('is_archived').notNull().default(false),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('matches_provider_id_unique_idx')
      .on(table.provider, table.providerMatchId)
      .where(sql`${table.providerMatchId} IS NOT NULL`),
  ],
);

export const matchPlayerStats = pgTable(
  'match_player_stats',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    cycleNumber: integer('cycle_number').notNull().default(1),
    innings: integer('innings').notNull(),
    playerId: text('player_id')
      .notNull()
      .references(() => players.id, { onDelete: 'cascade' }),
    playerName: text('player_name').notNull(),
    team: text('team').notNull(),
    battingPosition: integer('batting_position').notNull().default(0),
    runs: integer('runs').notNull().default(0),
    ballsFaced: integer('balls_faced').notNull().default(0),
    fours: integer('fours').notNull().default(0),
    sixes: integer('sixes').notNull().default(0),
    isOut: boolean('is_out').notNull().default(false),
    dismissalText: text('dismissal_text'),
    hasBatted: boolean('has_batted').notNull().default(false),
    isOnStrike: boolean('is_on_strike').notNull().default(false),
    isAtCrease: boolean('is_at_crease').notNull().default(false),
    ballsBowled: integer('balls_bowled').notNull().default(0),
    runsConceded: integer('runs_conceded').notNull().default(0),
    wicketsTaken: integer('wickets_taken').notNull().default(0),
    wides: integer('wides').notNull().default(0),
    noBalls: integer('no_balls').notNull().default(0),
    maidens: integer('maidens').notNull().default(0),
  },
  (table) => [
    uniqueIndex('match_player_stats_unique_idx').on(
      table.matchId,
      table.cycleNumber,
      table.innings,
      table.playerId,
    ),
    index('match_player_stats_match_idx').on(table.matchId, table.cycleNumber, table.innings),
  ],
);

export const balls = pgTable(
  'balls',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    cycleNumber: integer('cycle_number').notNull().default(1),
    innings: integer('innings').notNull(),
    overNumber: integer('over_number').notNull(),
    ballInOver: integer('ball_in_over').notNull(),
    displayOver: text('display_over').notNull(),
    legalBallNumber: integer('legal_ball_number').notNull(),
    battingTeam: text('batting_team').notNull(),
    bowlingTeam: text('bowling_team').notNull(),
    batterId: text('batter_id').notNull(),
    batterName: text('batter_name').notNull(),
    nonStrikerName: text('non_striker_name').notNull(),
    bowlerId: text('bowler_id').notNull(),
    bowlerName: text('bowler_name').notNull(),
    runsBat: integer('runs_bat').notNull().default(0),
    runsExtra: integer('runs_extra').notNull().default(0),
    runsTotal: integer('runs_total').notNull().default(0),
    extraType: text('extra_type'),
    isLegal: boolean('is_legal').notNull().default(true),
    isWicket: boolean('is_wicket').notNull().default(false),
    wicketType: text('wicket_type'),
    isBoundary: boolean('is_boundary').notNull().default(false),
    chip: text('chip').notNull(),
    scoreAfter: integer('score_after').notNull(),
    wicketsAfter: integer('wickets_after').notNull(),
    oversAfter: text('overs_after').notNull(),
    commentary: text('commentary').notNull(),
    aiCommentary: text('ai_commentary'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('balls_match_seq_unique_idx').on(table.matchId, table.seq),
    index('balls_match_innings_over_idx').on(
      table.matchId,
      table.cycleNumber,
      table.innings,
      table.overNumber,
    ),
  ],
);

export const inningsSummaries = pgTable(
  'innings_summaries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    cycleNumber: integer('cycle_number').notNull().default(1),
    innings: integer('innings').notNull(),
    battingTeam: text('batting_team').notNull(),
    runs: integer('runs').notNull(),
    wickets: integer('wickets').notNull(),
    overs: text('overs').notNull(),
    runRate: text('run_rate').notNull(),
    highlights: jsonb('highlights').$type<string[]>().notNull(),
    summaryText: text('summary_text').notNull(),
    source: text('source').notNull().default('stats'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('innings_summaries_unique_idx').on(table.matchId, table.cycleNumber, table.innings),
  ],
);

export const predictions = pgTable(
  'predictions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    cycleNumber: integer('cycle_number').notNull().default(1),
    innings: integer('innings').notNull(),
    overNumber: integer('over_number').notNull(),
    bucket: text('bucket').notNull(),
    status: predictionStatusEnum('status').notNull().default('pending'),
    actualRuns: integer('actual_runs'),
    points: integer('points'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('predictions_user_over_unique_idx').on(
      table.matchId,
      table.userId,
      table.cycleNumber,
      table.innings,
      table.overNumber,
    ),
    index('predictions_match_over_idx').on(
      table.matchId,
      table.cycleNumber,
      table.innings,
      table.overNumber,
    ),
  ],
);

export const leaderboardEntries = pgTable(
  'leaderboard_entries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    userName: text('user_name').notNull(),
    totalPoints: integer('total_points').notNull().default(0),
    predictionsCount: integer('predictions_count').notNull().default(0),
    exactHits: integer('exact_hits').notNull().default(0),
    adjacentHits: integer('adjacent_hits').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('leaderboard_match_user_unique_idx').on(table.matchId, table.userId),
    index('leaderboard_match_points_idx').on(table.matchId, table.totalPoints),
  ],
);

export const chatMessages = pgTable(
  'chat_messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    userName: text('user_name').notNull(),
    userRole: userRoleEnum('user_role').notNull().default('fan'),
    text: text('text').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('chat_messages_match_created_idx').on(table.matchId, table.createdAt)],
);

export const cricketApiQuota = pgTable('cricket_api_quota', {
  provider: text('provider').primaryKey(),
  dayKey: text('day_key').notNull(),
  hitsUsed: integer('hits_used').notNull().default(0),
  dailyLimit: integer('daily_limit').notNull().default(100),
  cooldownUntil: timestamp('cooldown_until', { withTimezone: true }),
  lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
  lastScheduleSyncedAt: timestamp('last_schedule_synced_at', { withTimezone: true }),
  lastSuccessAt: timestamp('last_success_at', { withTimezone: true }),
  lastError: text('last_error'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const pushSubscriptions = pgTable(
  'push_subscriptions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    endpoint: text('endpoint').notNull(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('push_subscriptions_endpoint_unique_idx').on(table.endpoint),
    index('push_subscriptions_user_idx').on(table.userId),
  ],
);

export const oauthStates = pgTable(
  'oauth_states',
  {
    stateHash: text('state_hash').primaryKey(),
    nonceHash: text('nonce_hash'),
    oidcNonce: text('oidc_nonce').notNull(),
    codeVerifier: text('code_verifier').notNull(),
    redirectUri: text('redirect_uri').notNull(),
    initiatorOrigin: text('initiator_origin').notNull(),
    clientBindingHash: text('client_binding_hash'),
    initiatorCookieHash: text('initiator_cookie_hash'),
    startProofHash: text('start_proof_hash'),
    startConsumedAt: timestamp('start_consumed_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('oauth_states_expires_at_idx').on(table.expiresAt)],
);

export const oauthHandoffs = pgTable(
  'oauth_handoffs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    handoffHash: text('handoff_hash').notNull(),
    status: text('status').notNull().default('completed'),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    errorMessage: text('error_message'),
    initiatorOrigin: text('initiator_origin').notNull(),
    clientBindingHash: text('client_binding_hash'),
    initiatorCookieHash: text('initiator_cookie_hash'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('oauth_handoffs_hash_unique_idx').on(table.handoffHash),
    uniqueIndex('oauth_handoffs_client_binding_unique_idx')
      .on(table.clientBindingHash)
      .where(sql`${table.clientBindingHash} IS NOT NULL`),
    index('oauth_handoffs_expires_at_idx').on(table.expiresAt),
  ],
);


