# AI Usage Log — Krikbuzz Live

This document records both how AI is used **at runtime** inside Krikbuzz Live and the scope of **AI-assisted development**. No fabricated prompt histories, dates, or unverified test results are included.

---

## 1. Runtime AI Integration

All model calls execute strictly on the server via `@google/genai` inside `src/server/aiService.ts`. No API keys are sent to the browser.

- **Default model:** `gemini-3.5-flash-lite` (configurable via `GEMINI_MODEL`).
- **SDK:** `@google/genai` (server-side only).
- **Exported runtime functions (`src/server/aiService.ts`):**
  1. `generateBallAiCommentary(ball)` — asynchronous, non-blocking one-line commentary triggered on configured key events (`AI_COMMENTARY_EVENTS`, default `wicket,six`, toggleable via `AI_COMMENTARY_ENABLED`). Never blocks delivery persistence or WebSocket broadcast.
  2. `moderateChatMessage(text)` — checks fan chat messages before persistence and live broadcast; combines deterministic filters (profanity, `<script>`/event-handler markup, `javascript:` URLs, repeated-character floods, multi-URL spam) with optional AI moderation, returning HTTP `422` when rejected.
  3. `answerMatchQuestion(question, facts)` — powers **Ask the Match** (`POST /api/matches/:id/ask`). Prompts Gemini for structured JSON `{ answer, refused }` strictly from `buildMatchFacts()`, then verifies statistical grounding before returning.
  4. `generateInningsSummary(input)` — produces innings recap highlights when an innings concludes, backed by deterministic highlight generation and grounding checks.

### Grounding & Refusal Controls
- **Facts-only prompts:** `answerMatchQuestion` receives only the stored match statistics object (`GroundedMatchFacts`). Out-of-scope questions (other matches, future predictions, weather, trivia, personal advice) are instructed to return `refused: true`.
- **Post-generation verification:**
  - `isAnswerStatisticallyGrounded(answer, facts)` verifies non-refused Ask Match answers against stored numbers/entities. If an answer fails grounding, it is replaced by `buildDeterministicGroundedAnswer(question, facts)`.
  - `isInningsSummaryStatisticallyGrounded(...)` checks innings summaries before accepting generated text.
- **Caching:** Ask Match responses are cached in a bounded LRU cache (`askCache`: `120` entries, `60s` TTL) to avoid duplicate model calls.

### Fallback Behavior & Reliability
- When `GEMINI_API_KEY` is missing, rejected, rate-limited (`429`), timed out, or fails schema/grounding checks, every AI path degrades gracefully to deterministic server-side logic without crashing or interrupting live scoring.
- **Circuit breaker:** Invalid/unauthorized API keys pause Gemini calls until the key changes (tracked by SHA-256 fingerprint).
- **Cooldown:** `429` responses parse the retry hint when available (defaulting to a 1-hour cooldown, capped at 24 hours) and serve deterministic fallbacks during cooldown.

### Budget & Rate Controls
Verified defaults from `src/server/aiService.ts`:
- `GEMINI_DAILY_BUDGET=18` — maximum total daily Gemini calls per UTC day.
- `GEMINI_RESERVED_FOR_USER=10` — quota reserved for user-initiated requests (`Ask the Match` / chat moderation) so background commentary cannot exhaust the budget.
- `GEMINI_MIN_INTERVAL_MS=6000` — minimum interval between outbound model calls.
- **Endpoint rate limit:** `POST /api/matches/:id/ask` is also limited to `15` requests/minute per IP (`askRateLimiter`).

> **Note:** During Phase 12/13 final verification, live Gemini API calls were not invoked to avoid spending quota or billing; grounding, budget circuit-breaking, and fallback behavior were verified via automated tests (`tests/aiGrounding.test.ts`, `tests/aiBudget.test.ts`, `tests/inningsSummary.test.ts`).

---

## 2. AI-Assisted Development

Krikbuzz Live was built iteratively in Google AI Studio with AI coding assistance for:
- Scaffolding and refining the full-stack React 19 + Express + Drizzle + WebSocket architecture.
- Implementing the atomic cricket simulation engine, Phase 9 analytics/charts/timeline, WebSocket reconnect/replay resilience, security hardening, PWA offline scaffolding, Web Push (VAPID) integration, and Voice Ask the Match UI.
- Writing and running automated Vitest unit/integration tests, TypeScript checks, production builds, and runtime diagnostics (including locating and fixing the archived `demo` match bug and 3-second tick drift in Phase 11.1).
- Updating submission documentation (`README.md`, `AI_USAGE.md`, `.env.example`) against current source code.

All claims, metrics, and limitations in this repository reflect verified tool output from this workspace. External or unexecuted checks (live Redis authentication, live Gemini billing calls, GitHub history/visibility, and interactive browser verification for UI/push/PWA/microphone) are explicitly marked **UNVERIFIED**.
