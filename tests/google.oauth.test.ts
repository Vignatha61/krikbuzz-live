import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { closeDatabase, getDb, initDatabase } from '../src/db/index.ts';
import { users } from '../src/db/schema.ts';
import { hashPassword } from '../src/server/auth.ts';
import { createApiApp } from '../src/server/app.ts';
import {
  GOOGLE_HANDOFF_COOKIE_NAME,
  GOOGLE_INITIATOR_COOKIE_NAME,
  OAUTH_STATE_COOKIE_NAME,
  resetGoogleOAuthStateForTests,
  setGoogleOAuthHandlersForTests,
  type GoogleIdentity,
} from '../src/server/googleOAuth.ts';

const TEST_ORIGIN = 'https://app.test.local';
const TEST_REDIRECT_URI = `${TEST_ORIGIN}/auth/callback`;

function extractCookieValue(setCookieHeader: string[] | string | undefined, name: string): string | null {
  const list = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  for (const header of list) {
    const first = header.split(';')[0] ?? '';
    const idx = first.indexOf('=');
    if (idx > 0 && first.slice(0, idx).trim() === name) {
      return decodeURIComponent(first.slice(idx + 1).trim());
    }
  }
  return null;
}

function getCookieHeaderLine(setCookieHeader: string[] | string | undefined, name: string): string {
  const list = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  return list.find((h) => h.trim().startsWith(`${name}=`)) ?? '';
}

const app = createApiApp();

describe('Google OAuth / OpenID Connect authentication security', () => {
  let prevAppUrl: string | undefined;
  let prevClientId: string | undefined;
  let prevClientSecret: string | undefined;

  let mockedIdentity: GoogleIdentity = {
    sub: 'google-sub-new-fan-1',
    email: 'newgooglefan@krikbuzz.test',
    emailVerified: true,
    name: 'New Google Fan',
  };
  let seenExchangeParams: { code: string; codeVerifier: string; redirectUri: string } | null = null;
  let seenVerifyNonce: string | null = null;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.DATABASE_URL;
    prevAppUrl = process.env.APP_URL;
    prevClientId = process.env.GOOGLE_CLIENT_ID;
    prevClientSecret = process.env.GOOGLE_CLIENT_SECRET;

    await initDatabase({ pgliteDataDir: 'memory://', autoMigrate: true });

    const db = getDb();
    await db.insert(users).values([
      {
        email: 'verified-fan@krikbuzz.test',
        name: 'Verified Local Fan',
        passwordHash: await hashPassword('LocalFanPass1!'),
        role: 'fan',
        emailVerified: true,
        authProvider: 'local',
        tokenVersion: 0,
      },
      {
        email: 'verified-admin@krikbuzz.test',
        name: 'Verified Admin',
        passwordHash: await hashPassword('AdminStrongPass1!'),
        role: 'admin',
        emailVerified: true,
        authProvider: 'local',
        tokenVersion: 0,
      },
      {
        email: 'unverified-local@krikbuzz.test',
        name: 'Unverified Squat',
        passwordHash: await hashPassword('AttackerPass1!'),
        role: 'admin',
        emailVerified: false,
        authProvider: 'local',
        tokenVersion: 0,
      },
    ]);
  });

  beforeEach(async () => {
    process.env.APP_URL = TEST_ORIGIN;
    process.env.GOOGLE_CLIENT_ID = 'test-client-id.apps.googleusercontent.com';
    process.env.GOOGLE_CLIENT_SECRET = 'test-client-secret-placeholder';
    delete process.env.APP_PUBLIC_URL;
    delete process.env.ALLOWED_OAUTH_ORIGINS;
    await resetGoogleOAuthStateForTests();
    seenExchangeParams = null;
    seenVerifyNonce = null;

    setGoogleOAuthHandlersForTests({
      exchangeCode: async (params) => {
        seenExchangeParams = params;
        return { idToken: 'mocked.id.token' };
      },
      verifyIdToken: async ({ expectedNonce }) => {
        seenVerifyNonce = expectedNonce;
        return mockedIdentity;
      },
    });
  });

  afterAll(async () => {
    setGoogleOAuthHandlersForTests(null);
    await resetGoogleOAuthStateForTests();
    if (prevAppUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = prevAppUrl;
    if (prevClientId === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = prevClientId;
    if (prevClientSecret === undefined) delete process.env.GOOGLE_CLIENT_SECRET;
    else process.env.GOOGLE_CLIENT_SECRET = prevClientSecret;
    delete process.env.APP_PUBLIC_URL;
    delete process.env.ALLOWED_OAUTH_ORIGINS;
    await closeDatabase();
  });

  async function startOAuthFlow(): Promise<{
    state: string;
    nonce: string;
    stateCookie: string;
    url: URL;
  }> {
    const res = await request(app).get('/api/auth/google/url');
    expect(res.status).toBe(200);
    const url = new URL(res.body.url as string);
    const state = url.searchParams.get('state') ?? '';
    const nonce = url.searchParams.get('nonce') ?? '';
    const cookieLine = getCookieHeaderLine(res.headers['set-cookie'], OAUTH_STATE_COOKIE_NAME);
    expect(cookieLine).toContain('HttpOnly');
    expect(cookieLine).toContain('Secure');
    expect(cookieLine).toContain('SameSite=None');
    const stateCookie = extractCookieValue(res.headers['set-cookie'], OAUTH_STATE_COOKIE_NAME) ?? '';
    expect(state).toBeTruthy();
    expect(nonce).toBeTruthy();
    expect(stateCookie).toBeTruthy();
    return { state, nonce, stateCookie, url };
  }

  it('reports unconfigured state cleanly and returns 503 when secrets are missing', async () => {
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;

    const status = await request(app).get('/api/auth/google/status');
    expect(status.status).toBe(200);
    expect(status.body.configured).toBe(false);
    expect(status.body.redirectUri).toBe(TEST_REDIRECT_URI);

    const start = await request(app).get('/api/auth/google/url');
    expect(start.status).toBe(503);
    expect(start.body.error).toContain('GOOGLE_CLIENT_ID');
    expect(start.body.error).toContain('GOOGLE_CLIENT_SECRET');
  });

  it('generates Google authorization URL using APP_URL redirect_uri, PKCE S256, OIDC nonce, and secure cookie', async () => {
    const status = await request(app).get('/api/auth/google/status');
    expect(status.status).toBe(200);
    expect(status.body.configured).toBe(true);
    expect(status.body.redirectUri).toBe(TEST_REDIRECT_URI);

    const { url } = await startOAuthFlow();
    expect(url.origin).toBe('https://accounts.google.com');
    expect(url.searchParams.get('redirect_uri')).toBe(TEST_REDIRECT_URI);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toBeTruthy();
    expect(url.searchParams.get('scope')).toContain('openid');
    expect(url.searchParams.get('scope')).toContain('email');
  });

  it('rejects missing or mismatched CSRF state cookie on callback', async () => {
    const { state } = await startOAuthFlow();

    const missingCookie = await request(app)
      .get('/auth/callback')
      .query({ code: 'auth-code-1', state });
    expect(missingCookie.status).toBe(400);
    expect(missingCookie.text).toContain('OAUTH_AUTH_ERROR');
    expect(missingCookie.text).not.toContain('OAUTH_AUTH_SUCCESS');

    const flow2 = await startOAuthFlow();
    const wrongCookie = await request(app)
      .get('/auth/callback')
      .set('Cookie', `${OAUTH_STATE_COOKIE_NAME}=forged-cookie-value`)
      .query({ code: 'auth-code-2', state: flow2.state });
    expect(wrongCookie.status).toBe(400);
    expect(wrongCookie.text).toContain('OAUTH_AUTH_ERROR');
  });

  it('handles user cancellation on callback safely', async () => {
    const { state, stateCookie } = await startOAuthFlow();
    const cancelled = await request(app)
      .get('/auth/callback')
      .set('Cookie', `${OAUTH_STATE_COOKIE_NAME}=${stateCookie}`)
      .query({ error: 'access_denied', state });
    expect(cancelled.status).toBe(400);
    expect(cancelled.text).toContain('OAUTH_AUTH_ERROR');
    expect(cancelled.text).toContain('cancelled');
  });

  it('rejects unverified Google email addresses', async () => {
    mockedIdentity = {
      sub: 'google-sub-unverified',
      email: 'unverified-google@krikbuzz.test',
      emailVerified: false,
      name: 'Unverified Google',
    };
    const { state, stateCookie } = await startOAuthFlow();
    const cb = await request(app)
      .get('/auth/callback')
      .set('Cookie', `${OAUTH_STATE_COOKIE_NAME}=${stateCookie}`)
      .query({ code: 'code-unverified', state });
    expect(cb.status).toBe(400);
    expect(cb.text).toContain('OAUTH_AUTH_ERROR');
    expect(cb.text).toContain('verified');
  });

  it('creates a fan account, avoids leaking JWT in callback HTML, enforces Origin CSRF check, and uses single-use handoff cookie', async () => {
    mockedIdentity = {
      sub: 'google-sub-new-fan-1',
      email: 'newgooglefan@krikbuzz.test',
      emailVerified: true,
      name: 'New Google Fan',
    };

    const { state, nonce, stateCookie } = await startOAuthFlow();
    const cb = await request(app)
      .get('/auth/callback')
      .set('Cookie', `${OAUTH_STATE_COOKIE_NAME}=${stateCookie}`)
      .query({ code: 'valid-code-1', state });

    expect(cb.status).toBe(200);
    expect(cb.text).toContain('OAUTH_AUTH_SUCCESS');
    expect(cb.text).not.toContain('eyJ'); // Never embed JWT in popup HTML/postMessage
    expect(seenExchangeParams?.redirectUri).toBe(TEST_REDIRECT_URI);
    expect(seenExchangeParams?.code).toBe('valid-code-1');
    expect(seenExchangeParams?.codeVerifier).toBeTruthy();
    expect(seenVerifyNonce).toBe(nonce);

    const handoffLine = getCookieHeaderLine(cb.headers['set-cookie'], GOOGLE_HANDOFF_COOKIE_NAME);
    expect(handoffLine).toContain('HttpOnly');
    expect(handoffLine).toContain('Secure');
    expect(handoffLine).toContain('SameSite=None');
    const handoffId = extractCookieValue(cb.headers['set-cookie'], GOOGLE_HANDOFF_COOKIE_NAME);
    expect(handoffId).toBeTruthy();

    // Missing Origin -> 403
    const noOrigin = await request(app)
      .post('/api/auth/google/session')
      .set('Cookie', `${GOOGLE_HANDOFF_COOKIE_NAME}=${handoffId}`);
    expect(noOrigin.status).toBe(403);

    // Wrong Origin -> 403
    const evilOrigin = await request(app)
      .post('/api/auth/google/session')
      .set('Origin', 'https://evil.example.com')
      .set('Cookie', `${GOOGLE_HANDOFF_COOKIE_NAME}=${handoffId}`);
    expect(evilOrigin.status).toBe(403);

    // Exact matching Origin -> 200 with JWT and fan user
    const claimed = await request(app)
      .post('/api/auth/google/session')
      .set('Origin', TEST_ORIGIN)
      .set('Cookie', `${GOOGLE_HANDOFF_COOKIE_NAME}=${handoffId}`);
    expect(claimed.status).toBe(200);
    expect(claimed.body.token).toBeTruthy();
    expect(claimed.body.user.email).toBe('newgooglefan@krikbuzz.test');
    expect(claimed.body.user.role).toBe('fan'); // Never auto-granted admin
    expect(claimed.body.user.emailVerified).toBe(true);
    expect(claimed.body.user.authProvider).toBe('google');

    // Token works on /api/auth/me
    const me = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${claimed.body.token}`);
    expect(me.status).toBe(200);
    expect(me.body.user.role).toBe('fan');

    // Reusing single-use handoff cookie fails with 401
    const replay = await request(app)
      .post('/api/auth/google/session')
      .set('Origin', TEST_ORIGIN)
      .set('Cookie', `${GOOGLE_HANDOFF_COOKIE_NAME}=${handoffId}`);
    expect(replay.status).toBe(401);
  });

  it('supports trailing-slash /auth/callback/ route identically', async () => {
    mockedIdentity = {
      sub: 'google-sub-new-fan-1',
      email: 'newgooglefan@krikbuzz.test',
      emailVerified: true,
      name: 'New Google Fan',
    };

    const { state, stateCookie } = await startOAuthFlow();
    const cb = await request(app)
      .get('/auth/callback/')
      .set('Cookie', `${OAUTH_STATE_COOKIE_NAME}=${stateCookie}`)
      .query({ code: 'valid-code-slash', state });
    expect(cb.status).toBe(200);
    expect(cb.text).toContain('OAUTH_AUTH_SUCCESS');
  });

  it('links matching verified local fan account without duplicating rows and preserves fan role', async () => {
    mockedIdentity = {
      sub: 'google-sub-linked-fan',
      email: 'verified-fan@krikbuzz.test',
      emailVerified: true,
      name: 'Verified Local Fan',
    };

    const { state, stateCookie } = await startOAuthFlow();
    const cb = await request(app)
      .get('/auth/callback')
      .set('Cookie', `${OAUTH_STATE_COOKIE_NAME}=${stateCookie}`)
      .query({ code: 'link-fan-code', state });
    expect(cb.status).toBe(200);

    const handoffId = extractCookieValue(cb.headers['set-cookie'], GOOGLE_HANDOFF_COOKIE_NAME);
    const session = await request(app)
      .post('/api/auth/google/session')
      .set('Origin', TEST_ORIGIN)
      .set('Cookie', `${GOOGLE_HANDOFF_COOKIE_NAME}=${handoffId}`);
    expect(session.status).toBe(200);
    expect(session.body.user.role).toBe('fan');
    expect(session.body.user.authProvider).toBe('both');

    const db = getDb();
    const rows = await db
      .select()
      .from(users)
      .where(eq(users.email, 'verified-fan@krikbuzz.test'));
    expect(rows.length).toBe(1);
    expect(rows[0]!.googleSub).toBe('google-sub-linked-fan');

    // Original local password login still works
    const localLogin = await request(app).post('/api/auth/login').send({
      email: 'verified-fan@krikbuzz.test',
      password: 'LocalFanPass1!',
    });
    expect(localLogin.status).toBe(200);
  });

  it('preserves existing verified admin role when linked without creating a duplicate', async () => {
    mockedIdentity = {
      sub: 'google-sub-admin-1',
      email: 'verified-admin@krikbuzz.test',
      emailVerified: true,
      name: 'Verified Admin',
    };

    const { state, stateCookie } = await startOAuthFlow();
    const cb = await request(app)
      .get('/auth/callback')
      .set('Cookie', `${OAUTH_STATE_COOKIE_NAME}=${stateCookie}`)
      .query({ code: 'link-admin-code', state });
    expect(cb.status).toBe(200);

    const handoffId = extractCookieValue(cb.headers['set-cookie'], GOOGLE_HANDOFF_COOKIE_NAME);
    const session = await request(app)
      .post('/api/auth/google/session')
      .set('Origin', TEST_ORIGIN)
      .set('Cookie', `${GOOGLE_HANDOFF_COOKIE_NAME}=${handoffId}`);
    expect(session.status).toBe(200);
    expect(session.body.user.role).toBe('admin');
    expect(session.body.user.authProvider).toBe('both');

    const db = getDb();
    const rows = await db
      .select()
      .from(users)
      .where(eq(users.email, 'verified-admin@krikbuzz.test'));
    expect(rows.length).toBe(1);
  });

  it('defends against pre-hijacking of unverified local accounts and resets role to fan', async () => {
    mockedIdentity = {
      sub: 'google-sub-real-owner',
      email: 'unverified-local@krikbuzz.test',
      emailVerified: true,
      name: 'Real Owner',
    };

    const { state, stateCookie } = await startOAuthFlow();
    const cb = await request(app)
      .get('/auth/callback')
      .set('Cookie', `${OAUTH_STATE_COOKIE_NAME}=${stateCookie}`)
      .query({ code: 'claim-unverified-code', state });
    expect(cb.status).toBe(200);

    const handoffId = extractCookieValue(cb.headers['set-cookie'], GOOGLE_HANDOFF_COOKIE_NAME);
    const session = await request(app)
      .post('/api/auth/google/session')
      .set('Origin', TEST_ORIGIN)
      .set('Cookie', `${GOOGLE_HANDOFF_COOKIE_NAME}=${handoffId}`);
    expect(session.status).toBe(200);
    expect(session.body.user.role).toBe('fan'); // Stripped unverified pre-seeded admin role
    expect(session.body.user.emailVerified).toBe(true);
    expect(session.body.user.authProvider).toBe('google');

    // Attacker's pre-seeded unverified password no longer works
    const attackerLogin = await request(app).post('/api/auth/login').send({
      email: 'unverified-local@krikbuzz.test',
      password: 'AttackerPass1!',
    });
    expect(attackerLogin.status).toBe(401);
  });

  it('rejects linking a different Google subject to an already-linked email', async () => {
    mockedIdentity = {
      sub: 'google-sub-impostor',
      email: 'verified-fan@krikbuzz.test',
      emailVerified: true,
      name: 'Impostor',
    };

    const { state, stateCookie } = await startOAuthFlow();
    const cb = await request(app)
      .get('/auth/callback')
      .set('Cookie', `${OAUTH_STATE_COOKIE_NAME}=${stateCookie}`)
      .query({ code: 'impostor-code', state });
    expect(cb.status).toBe(400);
    expect(cb.text).toContain('OAUTH_AUTH_ERROR');
    expect(cb.text).toContain('different Google account');
  });

  it('completes OAuth across separate server instances using shared DB state and single-use handoff', async () => {
    mockedIdentity = {
      sub: 'google-sub-multi-instance',
      email: 'multi-instance@krikbuzz.test',
      emailVerified: true,
      name: 'Multi Instance Fan',
    };

    const instanceA = createApiApp();
    const instanceB = createApiApp();
    const instanceC = createApiApp();

    // Instance A initiates OAuth
    const startRes = await request(instanceA).get('/api/auth/google/url');
    expect(startRes.status).toBe(200);
    const authUrl = new URL(startRes.body.url as string);
    const state = authUrl.searchParams.get('state') ?? '';
    const stateCookie = extractCookieValue(startRes.headers['set-cookie'], OAUTH_STATE_COOKIE_NAME) ?? '';

    // Instance B handles Google callback
    const cbRes = await request(instanceB)
      .get('/auth/callback')
      .set('Cookie', `${OAUTH_STATE_COOKIE_NAME}=${stateCookie}`)
      .query({ code: 'multi-instance-code', state });
    expect(cbRes.status).toBe(200);
    expect(cbRes.text).toContain('OAUTH_AUTH_SUCCESS');
    expect(cbRes.text).not.toContain('window.location.href');
    expect(cbRes.text).toContain(JSON.stringify(TEST_ORIGIN));
    const handoffId = extractCookieValue(cbRes.headers['set-cookie'], GOOGLE_HANDOFF_COOKIE_NAME) ?? '';
    expect(handoffId).toBeTruthy();

    // Replaying the same state against Instance C fails (single-use in shared DB)
    const replayCb = await request(instanceC)
      .get('/auth/callback')
      .set('Cookie', `${OAUTH_STATE_COOKIE_NAME}=${stateCookie}`)
      .query({ code: 'multi-instance-code-replay', state });
    expect(replayCb.status).toBe(400);
    expect(replayCb.text).toContain('OAUTH_AUTH_ERROR');
    expect(replayCb.text).not.toContain('window.location.href');

    // Instance C claims the single-use handoff session
    const claimRes = await request(instanceC)
      .post('/api/auth/google/session')
      .set('Origin', TEST_ORIGIN)
      .set('Cookie', `${GOOGLE_HANDOFF_COOKIE_NAME}=${handoffId}`);
    expect(claimRes.status).toBe(200);
    expect(claimRes.body.token).toBeTruthy();
    expect(claimRes.body.user.email).toBe('multi-instance@krikbuzz.test');
    expect(claimRes.body.user.role).toBe('fan');

    // Replaying the handoff cookie on Instance A fails with 401
    const replayClaim = await request(instanceA)
      .post('/api/auth/google/session')
      .set('Origin', TEST_ORIGIN)
      .set('Cookie', `${GOOGLE_HANDOFF_COOKIE_NAME}=${handoffId}`);
    expect(replayClaim.status).toBe(401);
  });

  it('supports cross-origin ai.studio -> run.app OAuth via /auth/google/start with bound proof and initiator cookie', async () => {
    const publicOrigin = 'https://krikbuzz-live.ai.studio';
    process.env.ALLOWED_OAUTH_ORIGINS = publicOrigin;
    mockedIdentity = {
      sub: 'google-sub-cross-origin',
      email: 'cross-origin@krikbuzz.test',
      emailVerified: true,
      name: 'Cross Origin Fan',
    };

    const instancePublic = createApiApp();
    const instanceCallback = createApiApp();

    // Reject unallowlisted Origin on /api/auth/google/url
    const badStart = await request(instancePublic)
      .get('/api/auth/google/url')
      .set('Origin', 'https://evil-applet.ai.studio');
    expect(badStart.status).toBe(403);

    // 1. Main window on ai.studio requests auth URL
    const urlRes = await request(instancePublic)
      .get('/api/auth/google/url')
      .set('Origin', publicOrigin);
    expect(urlRes.status).toBe(200);
    expect(urlRes.body.crossOrigin).toBe(true);
    expect(urlRes.body.callbackOrigin).toBe(TEST_ORIGIN);
    const clientProof = urlRes.body.clientProof as string;
    expect(clientProof).toBeTruthy();
    const initiatorCookie = extractCookieValue(urlRes.headers['set-cookie'], GOOGLE_INITIATOR_COOKIE_NAME) ?? '';
    expect(initiatorCookie).toBeTruthy();
    const startUrl = new URL(urlRes.body.url as string);
    expect(startUrl.origin).toBe(TEST_ORIGIN);
    expect(startUrl.pathname).toBe('/auth/google/start');

    // 2. Popup opens /auth/google/start on APP_URL (run.app) -> sets oauth_state_nonce on APP_URL and 302s to Google
    const startHop = await request(instanceCallback).get(
      `${startUrl.pathname}${startUrl.search}`,
    );
    expect(startHop.status).toBe(302);
    const googleUrl = new URL(startHop.headers.location as string);
    expect(googleUrl.origin).toBe('https://accounts.google.com');
    expect(googleUrl.searchParams.get('redirect_uri')).toBe(TEST_REDIRECT_URI);
    const state = googleUrl.searchParams.get('state') ?? '';
    const stateCookie = extractCookieValue(startHop.headers['set-cookie'], OAUTH_STATE_COOKIE_NAME) ?? '';
    expect(stateCookie).toBeTruthy();

    // Start URL is strictly single-use
    const replayStart = await request(instanceCallback).get(
      `${startUrl.pathname}${startUrl.search}`,
    );
    expect(replayStart.status).toBe(400);
    expect(replayStart.text).toContain('OAUTH_AUTH_ERROR');

    // 3. Google redirects back to /auth/callback on APP_URL (run.app)
    const cbRes = await request(instanceCallback)
      .get('/auth/callback')
      .set('Cookie', `${OAUTH_STATE_COOKIE_NAME}=${stateCookie}`)
      .query({ code: 'cross-origin-code', state });
    expect(cbRes.status).toBe(200);
    expect(cbRes.text).toContain('OAUTH_AUTH_SUCCESS');
    expect(cbRes.text).toContain(JSON.stringify(publicOrigin));
    expect(cbRes.text).not.toContain('window.location.href');

    // 4. Cross-origin claim without proof -> 401
    const noProof = await request(instancePublic)
      .post('/api/auth/google/session')
      .set('Origin', publicOrigin)
      .set('Cookie', `${GOOGLE_INITIATOR_COOKIE_NAME}=${initiatorCookie}`);
    expect(noProof.status).toBe(401);

    // 5. Cross-origin claim with wrong Origin -> 403
    const wrongOrigin = await request(instancePublic)
      .post('/api/auth/google/session')
      .set('Origin', 'https://evil-applet.ai.studio')
      .set('Cookie', `${GOOGLE_INITIATOR_COOKIE_NAME}=${initiatorCookie}`)
      .send({ proof: clientProof });
    expect(wrongOrigin.status).toBe(403);

    // 6. Cross-origin claim with proof + matching Origin + initiator cookie -> 200
    const claimed = await request(instancePublic)
      .post('/api/auth/google/session')
      .set('Origin', publicOrigin)
      .set('Cookie', `${GOOGLE_INITIATOR_COOKIE_NAME}=${initiatorCookie}`)
      .send({ proof: clientProof });
    expect(claimed.status).toBe(200);
    expect(claimed.body.token).toBeTruthy();
    expect(claimed.body.user.email).toBe('cross-origin@krikbuzz.test');
    expect(claimed.body.user.role).toBe('fan');

    // 7. Single-use proof replay fails with 401
    const replayClaim = await request(instancePublic)
      .post('/api/auth/google/session')
      .set('Origin', publicOrigin)
      .set('Cookie', `${GOOGLE_INITIATOR_COOKIE_NAME}=${initiatorCookie}`)
      .send({ proof: clientProof });
    expect(replayClaim.status).toBe(401);
  });

  it('persists cross-origin callback error so the main window receives the failure reason', async () => {
    const publicOrigin = 'https://krikbuzz-live.ai.studio';
    process.env.ALLOWED_OAUTH_ORIGINS = publicOrigin;

    const instancePublic = createApiApp();
    const instanceCallback = createApiApp();

    const urlRes = await request(instancePublic)
      .get('/api/auth/google/url')
      .set('Origin', publicOrigin);
    const clientProof = urlRes.body.clientProof as string;
    const initiatorCookie = extractCookieValue(urlRes.headers['set-cookie'], GOOGLE_INITIATOR_COOKIE_NAME) ?? '';
    const startUrl = new URL(urlRes.body.url as string);

    const startHop = await request(instanceCallback).get(`${startUrl.pathname}${startUrl.search}`);
    const googleUrl = new URL(startHop.headers.location as string);
    const state = googleUrl.searchParams.get('state') ?? '';
    const stateCookie = extractCookieValue(startHop.headers['set-cookie'], OAUTH_STATE_COOKIE_NAME) ?? '';

    const cancelled = await request(instanceCallback)
      .get('/auth/callback')
      .set('Cookie', `${OAUTH_STATE_COOKIE_NAME}=${stateCookie}`)
      .query({ error: 'access_denied', state });
    expect(cancelled.status).toBe(400);
    expect(cancelled.text).toContain(JSON.stringify(publicOrigin));
    expect(cancelled.text).not.toContain('window.location.href');

    const claimError = await request(instancePublic)
      .post('/api/auth/google/session')
      .set('Origin', publicOrigin)
      .set('Cookie', `${GOOGLE_INITIATOR_COOKIE_NAME}=${initiatorCookie}`)
      .send({ proof: clientProof });
    expect(claimError.status).toBe(400);
    expect(claimError.body.error).toContain('cancelled');
  });
});
