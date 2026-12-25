# Krikbuzz Live — Verification Walkthrough & Submission Readiness

## Security Summary

Krikbuzz Live enforces server-side authentication and role checks (`bcryptjs` hashing, `HS256` JWT stored in JS memory, DB-backed `tokenVersion` revocation, public signup forced to `fan`, admin actions requiring `admin`), parameterized Drizzle ORM queries, `zod` input validation, per-endpoint rate limits with `Retry-After`, security headers (`X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, `Cache-Control: no-store` on auth/push routes), cross-origin mutation blocking (`403`), WebSocket `Origin`/cap/frame-rate checks, persisted weighted CricketData API quota tracking (`cricket_api_quota`), and safe client error handling.

### Production Secret Validation (Resolved in Phase 16)
- **`JWT_SECRET` & `OTP_SECRET` fail-fast guard (`src/server/auth.ts`, `src/server/otpService.ts`, `server.ts`):** When `NODE_ENV=production`, startup aborts before database initialization or HTTP listening if either `JWT_SECRET` or `OTP_SECRET` is missing or shorter than 16 characters (reporting variable names only, never values). Development and test fallbacks remain preserved. Verified by `tests/production.secrets.test.ts` (`6/6` passed).

---

## Key Security & Reliability Fixes Implemented
1. **Production `JWT_SECRET` / `OTP_SECRET` enforcement (Phase 16):** `assertProductionAuthSecrets()` runs at the top of `bootstrap()` before DB init / HTTP listen; `getJwtSecret()` and `getOtpSecret()` also reject missing/short secrets in production.
2. **Stale-JWT check & rate limit on `POST /api/cricket/sync`:** `syncRateLimiter` (6/min/IP) plus DB-backed `authenticateRequestFromDb` and `role === 'admin'` whenever `force: true` is sent.
3. **Persisted CricketData API quota (`src/server/cricketDataSync.ts`):** `cricket_api_quota` table (`drizzle/0004_cricket_api_quota.sql`), row-locked reservations, weighted hit costs (`1` list vs `10` scorecard/squad), UTC-midnight cooldown tracking, and adaptive background polling.
4. **Auth, OAuth, and AI rate limiters (`src/server/app.ts`, `src/server/rateLimit.ts`):** Throttles login, Firebase session exchange, Google OAuth, OTP, chat (`5 msgs / 10s`), Ask Match (`15/min/IP`), and sync.
5. **HTTP headers & cross-origin mutation guard (`src/server/app.ts`):** Blocks mismatched `Origin` headers on non-GET `/api/*` requests while omitting `X-Frame-Options` for preview iframe embedding.
6. **WebSocket origin, cap & replay hardening (`src/server/wsHub.ts`):** Enforces upgrade `Origin` matching, caps clients (`2000` global / `120` per IP), limits incoming frames, buffers live events during replay, and immediately closes unknown/archived matches (`1008`).
7. **Live demo simulator restoration & cadence fix (Phase 11.1):** Restored archived `demo` match rows automatically when simulator is enabled, allowed simulation outside production unless `ENABLE_DEMO_SIMULATOR=false`, and subtracted tick execution time from the next timer delay to maintain a steady ~3s cadence.
8. **Prediction confirmation scoping fix (Phase 17.1):** Tagged prediction feedback in `src/components/PredictionPanel.tsx` with `${match.id}:${match.cycleNumber}:${match.currentInnings}:${targetOver}`, cleared it on target changes, and suppressed delayed or mismatched success/error messages while still saving valid responses via `onPredictionSaved`.

---

## Latest Verified Results (Phase 14–17.1)

### Automated Checks (Local)
- **TypeScript (`tsc --noEmit`):** PASS (`0` errors).
- **Production build (`vite build`):** PASS (`dist/` includes `index.html`, `manifest.webmanifest`, `sw.js`, icons, and hashed `assets/*`).
- **Full automated suite (`npm test`):** **33 passed | 1 skipped** files (`34` total), **162 passed | 3 skipped** tests (`165` total).
  - *Includes:* `tests/production.secrets.test.ts` (**6/6 passed**) and `tests/prediction.panel.test.tsx` (**5/5 passed**).
  - *Skipped:* `tests/ws.redis.live.test.ts` (`3` tests) — skipped because `REDIS_URL` is unset in `.env` during tests (preview `REDIS_URL` currently returns `WRONGPASS`).
- **Local 50-client WebSocket load test (`tests/ws.load50.test.ts`):** *(local single-instance measurement)*
  - Connected: `50` | Published: `60` | Received: **`3,000 / 3,000`**
  - Missing: `0` | Duplicate: `0` | Out-of-Order: `0` | `> 1,000 ms`: `0`
  - Latency: Min `13.54 ms`, Avg **`24.44 ms`**, p95 `40.05 ms`, p99 **`66.31 ms`**, Max `67.94 ms`
  - Active reconnect replay (10 clients): `747.69 ms`

### Runtime & Production Serving Verification (Local Preview Server `127.0.0.1:3000`)
- **`ENABLE_DEMO_SIMULATOR=true` under `NODE_ENV=production`:** Verified via `isDemoSimulatorEnabled()` → returns **`true`** with flag set and **`false`** when unset.
- **Production bundle serving checks:**
  - `GET /`: `200`, `id="root"` present, Krikbuzz `<title>` present, `Cache-Control: no-store`.
  - `GET /assets/index-P2Won8zz.js`: `200`, `application/javascript`, `immutable` (`max-age=31536000`).
  - `GET /assets/index-DG57QCaI.css`: `200`, `text/css`.
  - `GET /manifest.webmanifest`: `200`, `application/manifest+json`.
  - `GET /sw.js`: `200`, `application/javascript`.
  - `GET /api/health`: `200`, `{"status":"ok"}`.
  - `GET /api/does-not-exist`: `404`, `application/json`.
  - `GET /matches/demo` (SPA fallback): `200`, `text/html`.
- **Live demo simulator continuity:**
  - Phase 11.2: `42` consecutive live deliveries over `123.15s` (`avgDt=3.00s`, `0` gaps/dups/out-of-order, `rrMismatches: 0`, intentional `10.5s` WS disconnect replayed `3` balls in order).
  - Phase 14: `4` consecutive live deliveries (`seq 9777..9780`, `avgDt=3.01s`).
- **Live auth guards:** Unauthenticated `GET`/`POST /api/matches/demo/predictions`, `POST /api/matches/demo/chat`, and `POST /api/matches/demo/simulate` return `401`. `GET /api/matches/demo/chat`, `/leaderboard`, and `/api/push/config` (`configured: true`) return `200`.

---

## Verified vs. Unverified Features

| Status | Items |
| --- | --- |
| **Verified (local server/WS/REST + automated tests)** | M1 auth/roles/guards, Phase 16 production `JWT_SECRET`/`OTP_SECRET` fail-fast validation, M2 atomic demo sequencing & scorecard math, M3 single-instance 50-client WS fanout & ordered replay, M4 predictions/locking/duplicate rejection/leaderboard, Phase 17.1 target-scoped prediction confirmation feedback (`PredictionPanel` regression tests), M5 chat rate limits & moderation, M6/G2 grounding & deterministic fallbacks, Phase 9 analytics/charts/timeline/theme, production `dist/` asset & backend route serving, `ENABLE_DEMO_SIMULATOR=true` production guard. |
| **Unverified (not tested interactively or blocked externally)** | Desktop & mobile visual layout / contrast / overflow in a real browser; live browser reload, session persistence & offline-toggle reconnect UI; live browser prediction confirmation & duplicate-submission UX; live Redis Pub/Sub G1 (`WRONGPASS` on configured `REDIS_URL`, 3 skipped tests); live Gemini API generation (deterministic fallbacks tested); real browser Web Push permission/delivery (Bonus 1); real offline PWA reload/install (Bonus 2); live microphone input (Bonus 3); fresh CricketData updates (quota exhausted `113/100`); GitHub repo visibility, creation date, commit-history secret scan, and external public deployment URL. |

---

## Manual Browser Testing Checklist

Run these checks once on the preview/shared URL in a real browser (desktop + mobile width):

- [ ] **Desktop & mobile layouts:** Load at desktop (`>=1280px`) and mobile (`~375px`); confirm no clipped text, horizontal overflow, or blocked bottom navigation; toggle light/dark theme and verify contrast.
- [ ] **Live scoreboard updates:** Confirm `IND vs AUS` (`demo`) loads first, shows the **Simulated match data** label, and updates runs, wickets, overs, run rate, and recent ball chips every ~3 seconds without refresh.
- [ ] **WebSocket reconnect & replay:** Open DevTools → Network → **Offline** for ~10 seconds; verify status shifts from **Live** to **Reconnecting / Temporarily unavailable**. Go back **Online**; verify automatic recovery, missed deliveries replayed in order with zero duplicates, and live scoring resuming without reload.
- [ ] **Predictions & leaderboard:** Sign in as a fan, submit a prediction for the next unlocked over (`0-5`, `6-10`, or `11+`), try submitting a duplicate for the same over (verify `409`/rejected message), and confirm points populate once the over completes.
- [ ] **Match chat:** Post a normal message and verify it appears live. Confirm spam/HTML/abusive text is rejected (`422`) and rapid/duplicate posts are throttled (`429`).
- [ ] **Ask Match:** Ask a match-fact question (e.g., *"What is the current score?"*) and verify a stat-grounded answer. Ask an off-topic/future question (e.g., *"Who will win the next World Cup?"*) and verify a clear refusal.
- [ ] **Page reload:** Reload the browser mid-over; verify the score, over count, and ball-by-ball timeline match immediately and live updates resume cleanly.
- [ ] *(Optional Bonus checks)* Click **Enable wicket alerts** (verify permission prompt/status), check PWA install prompt & offline cached score, and test microphone button error/transcript behavior.

---

## Final Deployment & Submission Checklist

- [ ] On the production host, confirm persistent **`JWT_SECRET`** (16+ chars required; 32+ random chars recommended), **`OTP_SECRET`** (16+ chars required; 32+ random chars recommended), **`DATABASE_URL`**, **`APP_URL`**, and **`ENABLE_DEMO_SIMULATOR=true`** (plus **`AUTO_SIMULATE=true`**) are set. Keep **`CLEAN_LEGACY_DATA=false`** and **`FORCE_ADMIN_SYNC=false`**.
- [ ] Leave optional overrides unset unless needed (`BREVO_API_KEY`, `FIREBASE_PROJECT_ID`, `CRICAPI_POLL_INTERVAL_MS`, `HOST`).
- [ ] Confirm GitHub repository **visibility** and **creation date** satisfy competition rules.
- [ ] Scan **Git history** on GitHub to confirm `.env`, `.data/vapid-keys.local.json`, and `backups/` were never committed.
- [ ] Review `README.md`, `AI_USAGE.md`, and `.env.example` links and confirm the public submission URL loads cleanly for judges.
- [ ] Keep **G1 (live Redis)** marked unverified unless valid `REDIS_URL` credentials are provided and `tests/ws.redis.live.test.ts` passes.

### Duplicate Prediction Rejection — Manual Check
1. Sign in as a fan on the live `demo` match and open the **Predict the next over** card.
2. Note the current target (e.g., `Innings X · Over Y`), pick a bucket, and submit once — confirm the status banner shows `Locked in <bucket> runs for Innings X, Over Y.` and the form locks to `Prediction locked for Over Y`.
3. Before Over `Y` begins, verify duplicate rejection at the API level using the same `innings`, `over`, and Bearer token (e.g., via DevTools Console / `curl` against `POST /api/matches/demo/predictions` or a second open tab loaded before step 2). Confirm HTTP **`409`** with `"You already placed a prediction for innings X, over Y."` (or `"You already placed a prediction for this over."` on a concurrent DB race).
4. Wait until the target moves to the next over or next innings; confirm the previous confirmation banner disappears immediately and your earlier pick appears accurately in prediction history.
