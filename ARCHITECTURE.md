# Krikbuzz Live — Architecture

## System overview

```mermaid
flowchart LR
  UI[React / Vite PWA] <--> API[Express REST API]
  UI <--> WS[WebSocket hub]
  API --> Engine[Atomic cricket engine]
  Engine --> DB[(PostgreSQL / PGlite)]
  Engine --> WS
  API --> AI[AI service]
  AI --> Gemini[Gemini API]
  API --> Sync[Cricket feed sync]
  Sync --> Cricket[CricketData API]
  Sync --> DB
  WS -. optional .-> Redis[(Redis Pub/Sub)]
  API --> DB
  Engine --> Push[Web Push]
  API --> Email[OTP email provider]
```

## Data model

Drizzle manages the schema and SQL migrations. PostgreSQL is the production option; embedded PGlite supports local development.

- users, auth_otps, password_reset_tokens: accounts, roles, verification and session revocation.
- players, matches, match_player_stats, balls: match state, scorecards and ordered delivery ledger.
- innings_summaries: persisted summaries.
- predictions, leaderboard_entries: next-over picks and aggregated points.
- chat_messages: moderated match chat.
- cricket_api_quota: daily provider usage.
- push_subscriptions: user push endpoints.

See src/db/schema.ts and drizzle/ for exact columns and constraints.

## Delivery flow

The engine updates match state and records each delivery atomically with a monotonic sequence. The WebSocket hub broadcasts deliveries and supports ordered replay after reconnect using the last sequence. The client deduplicates events and can fall back to polling. Predictions lock when the over begins and are scored after completion.

## Security and reliability

Authentication uses hashed passwords, signed sessions and database-backed token revocation. Public registration creates fan accounts; privileged actions require an admin. Google OAuth uses state and a one-time session handoff. Secrets are server-side environment variables. Chat has rate limits and moderation. AI answers are grounded in match data with deterministic fallbacks and budget limits.

## Trade-offs

- A simulated demo keeps the scoreboard active independently of the external cricket feed. The UI labels simulated data; external fixtures can be stale due to provider quotas.
- Single-instance WebSocket fanout is simpler to operate. Redis Pub/Sub is optional; live distributed operation remains unverified.
- PGlite simplifies local setup; use PostgreSQL for durable shared production data.
- AI fallbacks preserve availability when the model is unavailable, but may be less flexible.
- Push, offline PWA and microphone features require browser-level verification; see README for current status.
- The local 50-client benchmark is not evidence of 100,000-client production capacity. Scaling would require multiple gateways, shared pub/sub and replay caching.

## Operations

Use the setup and environment instructions in README.md. Configure persistent database storage, a stable JWT secret and provider credentials in deployment secrets, not in Git. Verify health, live scoring, sign-in and reconnect after each deployment.
