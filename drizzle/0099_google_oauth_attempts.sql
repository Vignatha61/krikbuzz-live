CREATE TABLE IF NOT EXISTS google_oauth_attempts (
  id text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('state', 'handoff')),
  nonce_hash text,
  oidc_nonce text,
  code_verifier text,
  payload text,
  expires_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS google_oauth_attempts_expiry_idx ON google_oauth_attempts (expires_at);
