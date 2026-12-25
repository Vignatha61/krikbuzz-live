# Krikbuzz Live

Krikbuzz Live is a real-time cricket scoreboard and fan platform powered by an atomic ball-by-ball engine, WebSocket streaming with ordered replay, next-over predictions, and moderated chat.
It pairs a live simulated `IND vs AUS` match (`matchId=demo`) with cached external CricketData.org fixtures, keeping both data sources clearly labeled throughout the UI.
Server-side Gemini integration adds key-event commentary, grounded Ask the Match answers, chat moderation, and innings summaries with strict deterministic fallbacks.

---

## Feature Status & Known Limitations

| Area | Status | Notes |
| --- | --- | --- |
| Live simulated demo match (`matchId=demo`) | **Verified (local server/WS/REST)** | Runs continuously (~3s cadence via `AUTO_SIMULATE`). Clearly labeled **Simulated match data** in analytics, charts, and timeline panels. |
| External CricketData fixtures (`provider='cricapi'`) | **Cached / Quota-limited** | `49` cached fixtures in the preview DB. Daily quota is currently exhausted (`113/100`, `remainingToday: 0`), so external scores stay stale until UTC midnight reset and lack ball-by-ball chips on this API tier. |
| Auth, roles & sessions (M1) | **Verified (API + tests)** | `bcryptjs` hashing, `HS256` JWT held in JS memory, DB-backed `tokenVersion` revocation, public signup forced to `fan`, admin actions require `admin`. OTP email delivery requires `RESEND_API_KEY` or `BREVO_API_KEY` + `EMAIL_FROM`. |
| Sequenced engine & scorecard (M2) | **Verified (simulated)** | Atomic transactions (`SELECT ... FOR UPDATE`), monotonic `seq`, extras/overs/run-rate math verified across 42 consecutive live deliveries. |
| WebSocket fanout & replay (M3) | **Verified (local single-instance)** | 50 concurrent clients, `3,000/3,000` messages, `0` gaps/duplicates/out-of-order, avg `24.44 ms`, p99 `66.31 ms`. |
| Next-over predictions & leaderboard (M4) | **Verified (API guard + tests)** | Unique per user/match/cycle/innings/over, locked once over begins, `10` exact / `3` adjacent / `0` other points. |
| Match chat & moderation (M5) | **Verified (API guard + tests)** | Rate limited (`5 msgs / 10s`), 5-second duplicate filter, AI + deterministic spam/XSS/profanity moderation (`422`). |
| AI commentary, Ask Match & innings summary (M6 / G2) | **Verified (local/fallback)** | Model defaults to `gemini-3.5-flash-lite` with grounding validation, budget caps, and deterministic fallback. Live Gemini API billing/output not re-invoked during the final audit. |
| Phase 9 analytics, charts, timeline & theme | **Verified (tests)** | Current/required run rate, projected score, partnership, Manhattan/Worm/RR charts, player stats, event timeline, prediction history, persistent light/dark theme. |
| Redis Pub/Sub multi-instance scaling (G1) | **UNVERIFIED (live)** | In-memory emulator tests pass (`tests/ws.redis.test.ts`). Live Redis test (`tests/ws.redis.live.test.ts`) is skipped when unset; preview `REDIS_URL` currently fails auth with `WRONGPASS` and falls back to single-instance mode. |
| Wicket Web Push alerts (Bonus 1) | **PARTIAL / Browser UNVERIFIED** | `GET /api/push/config` reports `configured: true`, unauth guards return `401`, and unit/API tests pass (`7/7`). End-to-end browser permission prompt and push delivery remain unverified in a live browser session. |
| Offline PWA scorecard & install (Bonus 2) | **Build/unit PASS; Browser UNVERIFIED** | `dist/manifest.webmanifest` and `dist/sw.js` are built and unit tests pass (`6/6`). Real offline reload/install behavior requires interactive browser testing. |
| Voice Ask the Match (Bonus 3) | **Unit PASS; Live mic UNVERIFIED** | Editable transcript and permission-error handling pass tests (`4/4`). Real browser microphone capture has not been verified interactively. |
| Visual UI / mobile layout / browser reconnect | **UNVERIFIED** | Accessibility attributes (`aria-*`, `role`, `tabIndex`, `sr-only`, `focus-visible`) and keyboard tests pass, but visual rendering inside a live browser was not inspected in this environment. |

---

## Architecture

```mermaid
flowchart LR
  subgraph Client["React 19 + Vite + Tailwind v4 PWA"]
    UI["Scoreboard, Charts, Timeline,\nPredictions, Chat, Ask Match"]
    SW["Service Worker (src/sw.ts)\n+ Offline Cache"]
    WSClient["WebSocket Client\n(backoff, replay, polling fallback)"]
  end

  subgraph Server["Node.js + Express + ws (server.ts)"]
    API["REST API (/api/*)\nZod + Auth + Rate Limits"]
    WS["MatchWebSocketHub (/ws)\nOrigin Check + Replay Buffer"]
    Engine["Cricket Engine\n(atomic seq + demo simulator)"]
    Sync["CricketData Sync\n(weighted daily quota manager)"]
    AI["AI Service (aiService.ts)\nBudget + Grounding + Fallback"]
    Push["Web Push Service (VAPID)"]
  end

  DB[("PostgreSQL (DATABASE_URL)\nor Embedded PGlite\n13 Drizzle tables")]
  Redis[("Redis Pub/Sub\n(optional, G1 UNVERIFIED)")]
  Gemini["Gemini API\n(gemini-3.5-flash-lite)"]
  CricAPI["CricketData.org API\n(100 hits/day free tier)"]
  Email["Resend / Brevo\n(OTP emails, optional)"]

  UI <--> API
  UI <--> WSClient
  SW -. offline fallback .-> UI
  WSClient <--> WS
  API --> Engine
  API --> AI
  API --> Sync
  API --> Email
  Engine --> DB
  Engine --> WS
  Engine --> Push
  Engine -. async events .-> AI
  Sync --> CricAPI
  Sync --> DB
  AI --> Gemini
  WS -. optional scaling .-> Redis
```

### Data Model (13 Tables in `src/db/schema.ts`)

Managed with Drizzle ORM and 6 SQL migrations in `drizzle/`:

1. `users` — accounts, `bcryptjs` password hashes, `role` (`fan`/`admin`), `email_verified`, `token_version`, optional `google_sub`, `auth_provider`.
2. `auth_otps` — hashed 6-digit signup/reset OTP codes, expiry, attempt limits, send cooldowns.
3. `password_reset_tokens` — single-use hashed tokens for password resets.
4. `players` — squad/player metadata for both seeded demo and external `cricapi` players.
5. `matches` — live/upcoming/completed match state, `current_seq`, score totals, `cycle_number`, `provider`, sync timestamps, `is_archived`.
6. `match_player_stats` — per-match/cycle/innings batting and bowling scorecard figures.
7. `balls` — immutable delivery ledger with unique `(match_id, seq)`, extras, wickets, chips, running totals, and commentary.
8. `innings_summaries` — persisted innings summary highlights and source (`stats` or AI).
9. `predictions` — next-over bucket predictions (`0-5`, `6-10`, `11+`), unique per `(match_id, user_id, cycle_number, innings, over_number)`, scoring status and points.
10. `leaderboard_entries` — aggregated points, prediction count, exact hits, and adjacent hits per match/user.
11. `chat_messages` — persisted moderated fan chat messages per match.
12. `cricket_api_quota` — PostgreSQL-persisted daily weighted API hit tracking and UTC-midnight cooldown state.
13. `push_subscriptions` — authenticated user Web Push endpoints, encryption keys (`p256dh`, `auth`), and user agent metadata.

---

## Quick Start

### Prerequisites
- Node.js 20+ (tested on Node 22)
- Optional: Docker Compose for local PostgreSQL, or a Neon PostgreSQL connection string (when `DATABASE_URL` is unset, embedded PGlite initializes automatically using the same Drizzle schema and migrations).

### 1. Install and Configure
```bash
npm install
cp .env.example .env
```
See `.env.example` for all supported variables and placeholders. Key variables:
- `DATABASE_URL` — PostgreSQL connection string (blank uses embedded PGlite at `.data/krikbuzz-pg`).
- `JWT_SECRET` — persistent signing secret (required in production; falls back to an in-memory random key locally).
- `GEMINI_API_KEY` — optional server-side key for Gemini; deterministic fallbacks run when unset or rate-limited.
- `GEMINI_MODEL` — defaults to `gemini-3.5-flash-lite`.
- `ENABLE_DEMO_SIMULATOR` — defaults to `true` outside `NODE_ENV=production` (set `true` explicitly in production only if you want the simulated demo match active).
- `AUTO_SIMULATE` / `SIMULATE_INTERVAL_MS` — controls automatic demo ticks (`true` / `2800` ms default).
- `CRICAPI_KEY` — optional free CricketData.org key (`100` hits/day default).
- `REDIS_URL` — optional Redis Pub/Sub URL for multi-instance WebSocket scaling.
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` — optional Web Push keys.
- `RESEND_API_KEY` (or `BREVO_API_KEY`) and `EMAIL_FROM` — optional OTP email delivery.
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `VITE_FIREBASE_*`, `FIREBASE_PROJECT_ID` — optional OAuth / Firebase sign-in.

### 2. Optional Local PostgreSQL & Migrations
```bash
docker compose up -d
npm run db:migrate
```
To use **Neon Free Tier PostgreSQL**, set `DATABASE_URL=postgresql://USER:PASSWORD@ep-example.region.aws.neon.tech/neondb?sslmode=require` and run `npm run db:migrate` (SSL is enabled automatically for remote hosts).

### 3. Run the Server
```bash
npm run dev
```
The Express API, WebSocket server (`/ws`), and frontend run together on `http://localhost:3000`.

### 4. Production Build & Start
```bash
npm run build
npm run db:migrate
NODE_ENV=production npm start
```

### 5. Provision an Admin Account (Optional)
Public signup always assigns the `fan` role. Promote or create an admin only via the CLI script or server env vars (`ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME`):
```bash
ADMIN_EMAIL=admin@example.com ADMIN_PASSWORD="StrongPassword123!" ADMIN_NAME="Match Admin" npm run admin:create
```

---

## Guest vs. Signed-In Demo Access

- **Guest (no sign-in required):** View the live `demo` match (`IND vs AUS`), cached external matches, scorecards, ball-by-ball timeline, Phase 9 analytics/charts, leaderboard, read match chat, and ask grounded questions via **Ask the Match**.
- **Signed-in Fan (`POST /api/auth/signup` + OTP verification, Google OAuth, or Firebase Auth):** All guest features plus placing next-over predictions, earning leaderboard points, posting moderated chat messages, viewing personal prediction history, and managing wicket Web Push subscriptions.
- **Admin (`role === 'admin'` via CLI or env seed):** All fan features plus manual `POST /api/matches/:id/simulate` (outside production or when `ENABLE_DEMO_SIMULATOR=true`) and `POST /api/cricket/sync` with `{ "force": true }`.

---

## Demo Walkthrough

1. **Live Scoring (`matchId=demo`):** Open the app; the top live card selects `IND vs AUS` (`demo`). Watch runs, wickets, overs, and run rate update automatically every ~3 seconds via WebSocket without refreshing. Confirm the **Simulated match data** label distinguishes it from cached `cricapi` fixtures.
2. **Ball-by-Ball Timeline & Charts:** Open the **Timeline** and **Analytics / Charts** panels to inspect chronological deliveries, extras (wides/no-balls keeping legal overs accurate), Manhattan/Worm/run-rate charts, and player strike rate / economy.
3. **Reconnect & Ordered Replay:** Temporarily disconnect the network or open DevTools Offline for ~10 seconds, observe connection status move from **Live** to **Reconnecting / Temporarily unavailable**, then reconnect. Verify WebSocket reconnects with `?since=<lastSeq>`, replays missed deliveries in ascending order with zero duplicates, and resumes live scoring; reload the page to confirm persisted score state matches.
4. **Predictions & Leaderboard:** Sign in as a fan, select the next unlocked over (`0-5`, `6-10`, or `11+`), submit a prediction, attempt a duplicate for the same over (`409` rejected), and watch points update once the over completes (`10` exact, `3` adjacent, `0` miss).
5. **Match Chat & Moderation:** Send a normal message in chat (broadcast live to connected fans). Rapid bursts beyond `5 msgs / 10s` return `429`; repeated identical text within 5s returns `429`; HTML/script markup, spam floods, or abusive text return `422`.
6. **Grounded Ask the Match:** Ask a match-fact question (e.g., *"What is the current score?"* or *"Who has scored the most runs?"*) to get a stat-grounded reply. Ask an unrelated question (e.g., *"Who will win the next World Cup?"*) to confirm `refused: true` when facts are outside the stored match state.

---

## API Contract (Verified Against `src/server/app.ts`)

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Public | Returns `{"status":"ok"}`. |
| `POST` | `/api/auth/signup` | Public | Creates unverified `fan` user and sends OTP (rate limited). |
| `POST` | `/api/auth/verify-signup-otp` | Public | Verifies 6-digit signup OTP and issues JWT. |
| `POST` | `/api/auth/resend-signup-otp` | Public | Re-issues signup OTP with cooldown. |
| `POST` | `/api/auth/login` | Public | Returns `{token,user}` (rate limited: 20 / 15m per IP+email). |
| `POST` | `/api/auth/change-password` | Bearer | Changes password and bumps `token_version`. |
| `POST` | `/api/auth/forgot-password` | Public | Sends password reset OTP when email provider is configured. |
| `POST` | `/api/auth/verify-reset-otp` | Public | Exchanges valid reset OTP for single-use reset token. |
| `POST` | `/api/auth/reset-password` | Public | Resets password and invalidates prior sessions. |
| `GET` | `/api/auth/google/status` | Public | Reports whether Google OAuth is configured. |
| `GET` | `/api/auth/google/start` | Public | Generates OAuth authorization URL with CSRF state cookie. |
| `GET` | `/auth/callback` | Public | Handles Google OAuth redirect callback. |
| `POST` | `/api/auth/google/session` | Public | Exchanges one-time handoff cookie for JWT. |
| `POST` | `/api/auth/firebase-session` | Public | Verifies Firebase ID token and issues app session JWT. |
| `GET` | `/api/auth/me` | Bearer | Returns the authenticated user profile. |
| `GET` | `/api/cricket/status` | Public | Provider config, daily quota remaining, and match counts. |
| `POST` | `/api/cricket/sync` | Public / Admin (`force: true`) | Syncs external feed (rate limited; `force: true` requires DB-verified `admin`). |
| `GET` | `/api/matches` | Public | Lists non-archived matches (`demo` first while live). |
| `GET` | `/api/matches/:id` | Public | Match scoreboard, scorecards, summaries, and recent balls. |
| `GET` | `/api/matches/:id/balls` | Public | Ordered delivery feed (`?since=<seq>&limit<=300&cycle=<n>`). |
| `GET` | `/api/matches/:id/predictions` | Bearer | Signed-in user's predictions for the match. |
| `POST` | `/api/matches/:id/predictions` | Bearer | `{innings,over,bucket}` (`0-5`, `6-10`, `11+`). Locked once over begins; `409` on duplicates. |
| `GET` | `/api/matches/:id/leaderboard` | Public | Ranked leaderboard (`10` exact, `3` adjacent, `0` other). |
| `GET` | `/api/matches/:id/chat` | Public | Latest 80 persisted chat messages. |
| `POST` | `/api/matches/:id/chat` | Bearer | `{text}` — `5 msgs / 10s` limit, 5s duplicate guard, moderated (`422`). |
| `POST` | `/api/matches/:id/ask` | Public | `{question}` -> `{answer,refused}` (rate limited: 15 / 1m per IP). |
| `GET` | `/api/push/config` | Public | Returns `{configured,publicKey}` (no private key). |
| `GET` | `/api/push/status` | Bearer | Returns user's push subscription status. |
| `POST` | `/api/push/subscribe` | Bearer | Validates and saves a Web Push subscription. |
| `POST` | `/api/push/unsubscribe` | Bearer | Removes user push subscription(s). |
| `POST` | `/api/matches/:id/simulate` | Admin | Advances one delivery (disabled in production unless `ENABLE_DEMO_SIMULATOR=true`). |

**WebSocket:** `ws://<host>/ws?matchId=demo&since=<lastSeq>` — validates `Origin`, buffers live events during replay, emits missed deliveries strictly in ascending `seq` order, and deduplicates overlapping frames.

---

## Testing & Verification

```bash
npm run lint          # tsc --noEmit (0 errors)
npm run build         # vite build (produces dist/ including manifest & service worker)
npm test              # vitest run (32 test files: 31 passed, 1 skipped)
npm run test:load     # standalone load test script against a running server
```

Latest verified test suite status:
- **31 passed | 1 skipped** test files (`32` total)
- **151 passed | 3 skipped** tests (`154` total)
- Skipped: `tests/ws.redis.live.test.ts` (`3` tests) — skipped because `REDIS_URL` is unset in test `.env` (live Redis authentication currently fails with `WRONGPASS` in the preview runtime).

### Latest Local 50-Client WebSocket Benchmark (`tests/ws.load50.test.ts`)

> **Local single-instance measurement** (run on localhost against embedded PGlite / single Node.js process, **not** a distributed multi-region production benchmark):

- **Connected Clients:** 50 concurrent WebSockets
- **Published Deliveries:** 60 sequential live deliveries
- **Expected / Received Messages:** **3,000 / 3,000**
- **Missing / Duplicate / Out-of-Order:** **0 / 0 / 0**
- **Deliveries Exceeding 1,000 ms:** **0**
- **Latency Distribution:** Min `13.54 ms`, Avg **`24.44 ms`**, p95 `40.05 ms`, p99 **`66.31 ms`**, Max `67.94 ms`
- **Active Reconnect Replay (10 clients):** `747.69 ms`

---

## Scaling Tradeoffs for 100,000 Concurrent Fans

*100,000-fan scale has **not** been tested.* Moving from the verified single-instance 50-client benchmark to 100,000 concurrent fans introduces clear bottlenecks:

1. **OS Sockets & Memory Pressure:** A single Node.js process hits file descriptor limits (`ulimit -n`) and memory overhead well before 100k open TCP connections.
2. **Single-Thread Broadcast Fanout:** Serializing and writing 100k WebSocket frames on one event loop risks pushing p99 latency above the 1-second target during wicket spikes.
3. **Reconnect Replay Thundering Herd:** Simultaneous reconnects after an outage can saturate PostgreSQL if every client hits `balls` history directly.

**Recommended 100k Architecture (untested design):**
- Horizontally scaled WebSocket edge gateways behind a load balancer.
- Redis Pub/Sub or Kafka fanout so the authoritative engine publishes each ball once (this repo includes an optional Redis Pub/Sub adapter in `src/server/redisAdapter.ts`, currently unverified live due to `WRONGPASS`).
- In-memory replay cache (e.g., Redis sorted sets) for recent sequences, plus pgBouncer and PostgreSQL read replicas for scorecard/history queries.


---

## AI usage log

- AI assistance was used for debugging Google OAuth, reviewing session handoff, and preparing submission documentation.
- Gemini is also an application feature for grounded match answers, commentary and moderation, with deterministic fallbacks.
- Review the implementation and verify the final deployed behavior before the walkthrough.

## Test access

Guest access requires no credentials. For authenticated features, use Google sign-in or register with email and complete OTP verification (requires configured email delivery). No shared test password is published. Admin access is provisioned through server-side configuration, not public signup.

## Submission verification

Check the live app in a fresh incognito window, including sign-in, predictions and chat. The feature status table above distinguishes verified, partial and unverified features. Do not treat local tests as proof of live deployment behavior.
