import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { eq, sql } from 'drizzle-orm';
import { getDb } from '../db/index.ts';
import { users } from '../db/schema.ts';
import type { PublicUser } from '../shared/types.ts';
import { hashPassword } from './auth.ts';

const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUERS: [string, ...string[]] = [
  'https://accounts.google.com',
  'accounts.google.com',
];

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const HANDOFF_TTL_MS = 2 * 60 * 1000; // 2 minutes (single-use)
const JWKS_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

export const OAUTH_STATE_COOKIE_NAME = 'oauth_state_nonce';
export const GOOGLE_HANDOFF_COOKIE_NAME = 'kb_google_handoff';

export interface GoogleIdentity {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string;
}

interface JwkKey {
  kid?: string;
  kty: string;
  alg?: string;
  n?: string;
  e?: string;
  use?: string;
}

interface JwksCacheEntry {
  keys: JwkKey[];
  expiresAt: number;
}

const globalStore = globalThis as typeof globalThis & {
  __kbGoogleJwksCache?: JwksCacheEntry;
};

interface TestHooks {
  exchangeCode?: (params: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }) => Promise<{ idToken: string }>;
  verifyIdToken?: (params: { idToken: string; expectedNonce: string }) => Promise<GoogleIdentity>;
}

let testHooks: TestHooks | null = null;

export function setGoogleOAuthHandlersForTests(hooks: TestHooks | null): void {
  testHooks = hooks;
}

export function resetGoogleOAuthStateForTests(): void {
  // OAuth attempts are stored in the database and expire automatically.
}

export function getAppUrl(): string {
  const raw = process.env['APP_URL']?.trim() || 'http://localhost:3000';
  return raw.replace(/\/+$/, '');
}

export function getExpectedOrigin(): string {
  return new URL(getAppUrl()).origin;
}

export function isAllowedRequestOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return false;
  try {
    return new URL(originHeader).origin === getExpectedOrigin();
  } catch {
    return false;
  }
}

export function getGoogleRedirectUri(): string {
  return `${getAppUrl()}/auth/callback`;
}

export function getGoogleOAuthConfig(): {
  configured: boolean;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
} {
  const clientId = process.env['GOOGLE_CLIENT_ID']?.trim() || '';
  const clientSecret = process.env['GOOGLE_CLIENT_SECRET']?.trim() || '';
  return {
    configured: Boolean(clientId && clientSecret),
    clientId,
    clientSecret,
    redirectUri: getGoogleRedirectUri(),
  };
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch {
      out[key] = rawVal;
    }
  }
  return out;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function constantTimeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

function createPkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge };
}

export async function createGoogleAuthorizationUrl(clientProofHash?: string): Promise<{
  url: string;
  stateNonceCookie: string;
}> {
  const config = getGoogleOAuthConfig();
  if (!config.configured) throw new Error('Google OAuth is not configured.');
  const now = Date.now();
  const state = crypto.randomBytes(32).toString('hex');
  const stateNonce = crypto.randomBytes(32).toString('hex');
  const oidcNonce = crypto.randomBytes(24).toString('base64url');
  const { codeVerifier, codeChallenge } = createPkcePair();

  const db = getDb();
  await db.execute(sql`DELETE FROM google_oauth_attempts WHERE expires_at <= now()`);
  await db.execute(sql`INSERT INTO google_oauth_attempts
    (id, kind, nonce_hash, oidc_nonce, code_verifier, payload, expires_at)
    VALUES (${state}, 'state', ${sha256Hex(stateNonce)}, ${oidcNonce}, ${codeVerifier}, ${clientProofHash || null},
      now() + interval '10 minutes')`);

  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    nonce: oidcNonce,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  });

  return {
    url: `${GOOGLE_AUTHORIZE_URL}?${params.toString()}`,
    stateNonceCookie: stateNonce,
  };
}

// Atomic, single-use database handoffs work across Cloud Run instances.
export async function consumeGoogleOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined,
): Promise<{ oidcNonce: string; codeVerifier: string; clientProofHash: string | null } | null> {
  if (!incomingState || !cookieNonce) return null;
  const result = await getDb().execute(sql`DELETE FROM google_oauth_attempts
    WHERE id = ${incomingState} AND kind = 'state'
      AND nonce_hash = ${sha256Hex(cookieNonce)} AND expires_at > now()
    RETURNING oidc_nonce, code_verifier, payload`);
  const row = result.rows[0] as { oidc_nonce: string; code_verifier: string; payload: string | null } | undefined;
  return row ? { oidcNonce: row.oidc_nonce, codeVerifier: row.code_verifier, clientProofHash: row.payload } : null;
}

export async function createHandoffSession(token: string, user: PublicUser, clientProofHash?: string | null): Promise<string> {
  const handoffId = crypto.randomBytes(32).toString('base64url');
  await getDb().execute(sql`INSERT INTO google_oauth_attempts
    (id, kind, payload, expires_at)
    VALUES (${clientProofHash || sha256Hex(handoffId)}, 'handoff', ${JSON.stringify({ token, user })},
      now() + interval '2 minutes')`);
  return handoffId;
}

export async function consumeHandoffSession(
  handoffId: string | undefined,
): Promise<{ token: string; user: PublicUser } | null> {
  if (!handoffId) return null;
  const result = await getDb().execute(sql`DELETE FROM google_oauth_attempts
    WHERE id = ${sha256Hex(handoffId)} AND kind = 'handoff' AND expires_at > now()
    RETURNING payload`);
  const row = result.rows[0] as { payload: string } | undefined;
  return row ? JSON.parse(row.payload) as { token: string; user: PublicUser } : null;
}

export async function exchangeGoogleAuthCode(params: {
  code: string;
  codeVerifier: string;
  redirectUri: string;
}): Promise<{ idToken: string }> {
  if (testHooks?.exchangeCode) {
    return testHooks.exchangeCode(params);
  }

  const config = getGoogleOAuthConfig();
  if (!config.configured) {
    throw new Error('Google OAuth is not configured.');
  }

  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: config.clientId,
      client_secret: config.clientSecret,
      code: params.code,
      redirect_uri: params.redirectUri,
      code_verifier: params.codeVerifier,
    }),
  });

  let data: Record<string, unknown> | null = null;
  try {
    data = (await response.json()) as Record<string, unknown>;
  } catch {
    data = null;
  }

  const idToken = typeof data?.id_token === 'string' ? data.id_token : '';
  if (!response.ok || !idToken) {
    const errCode = typeof data?.error === 'string' ? data.error : `http_${response.status}`;
    console.error(`[oauth] Google token exchange failed (${errCode}).`);
    throw new Error('Google token exchange failed.');
  }

  return { idToken };
}

async function fetchGoogleJwks(forceRefresh = false): Promise<JwkKey[]> {
  const cached = globalStore.__kbGoogleJwksCache;
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
    return cached.keys;
  }
  const response = await fetch(GOOGLE_JWKS_URL);
  if (!response.ok) {
    throw new Error(`Unable to fetch Google signing keys (HTTP ${response.status}).`);
  }
  const data = (await response.json()) as { keys?: JwkKey[] };
  if (!Array.isArray(data.keys) || data.keys.length === 0) {
    throw new Error('Google signing keys response was empty.');
  }
  globalStore.__kbGoogleJwksCache = {
    keys: data.keys,
    expiresAt: Date.now() + JWKS_CACHE_TTL_MS,
  };
  return data.keys;
}

export async function verifyGoogleIdToken(params: {
  idToken: string;
  expectedNonce: string;
}): Promise<GoogleIdentity> {
  if (testHooks?.verifyIdToken) {
    return testHooks.verifyIdToken(params);
  }

  const config = getGoogleOAuthConfig();
  if (!config.configured) {
    throw new Error('Google OAuth is not configured.');
  }

  const decodedHeader = jwt.decode(params.idToken, { complete: true });
  if (!decodedHeader || typeof decodedHeader === 'string' || !decodedHeader.header?.kid) {
    throw new Error('Invalid Google ID token format.');
  }
  if (decodedHeader.header.alg !== 'RS256') {
    throw new Error('Unsupported Google ID token algorithm.');
  }

  const kid = decodedHeader.header.kid;
  let keys = await fetchGoogleJwks(false);
  let matchingJwk = keys.find((k) => k.kid === kid);
  if (!matchingJwk) {
    keys = await fetchGoogleJwks(true);
    matchingJwk = keys.find((k) => k.kid === kid);
  }
  if (!matchingJwk) {
    throw new Error('Google ID token signing key not found.');
  }

  const publicKey = crypto.createPublicKey({
    key: matchingJwk as crypto.JsonWebKey,
    format: 'jwk',
  });

  const payload = jwt.verify(params.idToken, publicKey, {
    algorithms: ['RS256'],
    audience: config.clientId,
    issuer: GOOGLE_ISSUERS,
  }) as Record<string, unknown>;

  const nonce = typeof payload.nonce === 'string' ? payload.nonce : '';
  if (!nonce || !constantTimeEqualStrings(nonce, params.expectedNonce)) {
    throw new Error('Google ID token nonce mismatch.');
  }

  const sub = typeof payload.sub === 'string' ? payload.sub.trim() : '';
  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  const emailVerified = payload.email_verified === true;
  const rawName = typeof payload.name === 'string' ? payload.name.trim() : '';
  const name = (rawName || email.split('@')[0] || 'Krikbuzz Fan').slice(0, 60);

  if (!sub || !email) {
    throw new Error('Google ID token missing required identity claims.');
  }
  if (!emailVerified) {
    throw new Error('Google email address must be verified.');
  }

  return { sub, email, emailVerified, name };
}

export async function findOrCreateGoogleUser(
  identity: GoogleIdentity,
): Promise<typeof users.$inferSelect> {
  if (!identity.emailVerified) {
    throw new Error('Google email address must be verified.');
  }

  const db = getDb();
  const normalizedEmail = identity.email.trim().toLowerCase();

  // 1. Existing user already linked to this Google subject
  const [bySub] = await db
    .select()
    .from(users)
    .where(eq(users.googleSub, identity.sub))
    .limit(1);

  if (bySub) {
    if (!bySub.emailVerified) {
      const [updated] = await db
        .update(users)
        .set({ emailVerified: true })
        .where(eq(users.id, bySub.id))
        .returning();
      return updated!;
    }
    return bySub;
  }

  // 2. Existing user with matching email (avoid duplicates & prevent unverified pre-hijack)
  const [byEmail] = await db
    .select()
    .from(users)
    .where(eq(users.email, normalizedEmail))
    .limit(1);

  if (byEmail) {
    if (byEmail.googleSub && byEmail.googleSub !== identity.sub) {
      throw new Error('This email is already linked to a different Google account.');
    }

    if (byEmail.emailVerified) {
      // Safely link Google sign-in while preserving existing role (never escalating fan -> admin)
      const nextProvider = byEmail.authProvider === 'local' ? 'both' : byEmail.authProvider;
      const [linked] = await db
        .update(users)
        .set({
          googleSub: identity.sub,
          authProvider: nextProvider,
        })
        .where(eq(users.id, byEmail.id))
        .returning();
      return linked!;
    }

    // Unverified local account matched a verified Google email:
    // replace unverified password with random unguessable secret and reset role to 'fan'
    // to prevent account pre-hijacking.
    const randomPasswordHash = await hashPassword(crypto.randomBytes(32).toString('base64url'));
    const [claimed] = await db
      .update(users)
      .set({
        name: identity.name,
        passwordHash: randomPasswordHash,
        role: 'fan',
        emailVerified: true,
        googleSub: identity.sub,
        authProvider: 'google',
        tokenVersion: sql`${users.tokenVersion} + 1`,
      })
      .where(eq(users.id, byEmail.id))
      .returning();
    return claimed!;
  }

  // 3. Brand-new Google user — strictly created as 'fan' (NEVER 'admin')
  const randomPasswordHash = await hashPassword(crypto.randomBytes(32).toString('base64url'));
  const [created] = await db
    .insert(users)
    .values({
      email: normalizedEmail,
      name: identity.name,
      passwordHash: randomPasswordHash,
      role: 'fan',
      emailVerified: true,
      googleSub: identity.sub,
      authProvider: 'google',
      tokenVersion: 0,
    })
    .returning();

  return created!;
}

export function renderOAuthCallbackHtml(success: boolean, errorMessage?: string, handoff?: string): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS', handoff }
    : { type: 'OAUTH_AUTH_ERROR', error: errorMessage || 'Google authentication failed.' };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'Google sign-in complete. This window will close automatically.'
    : 'Google sign-in could not be completed. You can close this window and try again.';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Krikbuzz Live Sign-in</title>
  </head>
  <body style="font-family:system-ui,-apple-system,sans-serif;padding:24px;text-align:center;">
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.opener.postMessage(msg, 'https://krikbuzz-live-1317.ai.studio');
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}
