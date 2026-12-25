import http from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import WebSocket from 'ws';
import { eq } from 'drizzle-orm';
import { closeDatabase, getDb, initDatabase } from '../src/db/index.ts';
import { users } from '../src/db/schema.ts';
import { createApiApp } from '../src/server/app.ts';
import { hashPassword } from '../src/server/auth.ts';
import {
  resetCricketSyncStateForTests,
  setCricketFetchForTests,
} from '../src/server/cricketDataSync.ts';
import { ensureDemoMatchSeeded, setEngineCallbacks } from '../src/server/cricketEngine.ts';
import { setEmailSenderForTests } from '../src/server/emailService.ts';
import {
  askRateLimiter,
  chatRateLimiter,
  firebaseSessionRateLimiter,
  loginRateLimiter,
  oauthRateLimiter,
  otpSendRateLimiter,
  otpVerifyRateLimiter,
  passwordResetRateLimiter,
  syncRateLimiter,
} from '../src/server/rateLimit.ts';
import { MatchWebSocketHub } from '../src/server/wsHub.ts';

describe('Pre-launch security audit, authorization, rate limits, XSS/SQLi, and concurrency', () => {
  let hub: MatchWebSocketHub;
  const app = createApiApp({
    onChatMessage: (matchId, msg) => hub?.broadcastChat(matchId, msg),
  });
  let server: http.Server;
  let baseUrl = '';
  let wsBaseUrl = '';

  let fanToken = '';
  let adminToken = '';
  let latestOtp = '';

  const prevEnv = { ...process.env };

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.APP_URL = 'http://localhost:3000';
    process.env.ENABLE_DEMO_SIMULATOR = 'true';
    delete process.env.DATABASE_URL;
    delete process.env.GEMINI_API_KEY;

    setEmailSenderForTests(async (req) => {
      latestOtp = req.otp;
      return { delivered: true, configured: true, provider: 'test' };
    });

    await initDatabase({ databaseUrl: '', pgliteDataDir: 'memory://', autoMigrate: true });
    await ensureDemoMatchSeeded();

    const db = getDb();
    await db.insert(users).values([
      {
        email: 'sec-admin@krikbuzz.test',
        name: 'Sec Admin',
        passwordHash: await hashPassword('AdminStrong1!'),
        role: 'admin',
        emailVerified: true,
        tokenVersion: 0,
      },
      {
        email: 'sec-fan@krikbuzz.test',
        name: 'Sec Fan',
        passwordHash: await hashPassword('FanStrong1!'),
        role: 'fan',
        emailVerified: true,
        tokenVersion: 0,
      },
    ]);

    server = http.createServer(app);
    hub = new MatchWebSocketHub(server, '/ws', { maxClients: 200, maxPerIp: 60, maxFramesPer10s: 8 });
    setEngineCallbacks({
      onBall: (ball, match) => hub.broadcastBall(ball, match),
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
    wsBaseUrl = `ws://127.0.0.1:${addr.port}/ws`;

    const fanLogin = await request(app).post('/api/auth/login').send({
      email: 'sec-fan@krikbuzz.test',
      password: 'FanStrong1!',
    });
    fanToken = fanLogin.body.token;

    const adminLogin = await request(app).post('/api/auth/login').send({
      email: 'sec-admin@krikbuzz.test',
      password: 'AdminStrong1!',
    });
    adminToken = adminLogin.body.token;
  });

  beforeEach(() => {
    resetCricketSyncStateForTests();
    setCricketFetchForTests(null);
    askRateLimiter.reset();
    chatRateLimiter.reset();
    firebaseSessionRateLimiter.reset();
    loginRateLimiter.reset();
    oauthRateLimiter.reset();
    otpSendRateLimiter.reset();
    otpVerifyRateLimiter.reset();
    passwordResetRateLimiter.reset();
    syncRateLimiter.reset();
  });

  afterAll(async () => {
    setEngineCallbacks({});
    setEmailSenderForTests(null);
    setCricketFetchForTests(null);
    if (hub) await hub.close();
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    process.env = prevEnv;
    await closeDatabase();
  });

  it('sets hardened HTTP security headers and preserves AI Studio iframe embedding (no X-Frame-Options)', async () => {
    const healthRes = await request(app).get('/api/health');
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers['x-powered-by']).toBeUndefined();
    expect(healthRes.headers['x-content-type-options']).toBe('nosniff');
    expect(healthRes.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(healthRes.headers['cross-origin-opener-policy']).toBe('same-origin-allow-popups');
    expect(healthRes.headers['x-frame-options']).toBeUndefined();

    const meRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${fanToken}`);
    expect(meRes.status).toBe(200);
    expect(meRes.headers['cache-control']).toBe('no-store');
  });

  it('blocks cross-origin API state mutations while permitting matching Host and same-origin requests', async () => {
    const crossOrigin = await request(app)
      .post('/api/matches/demo/ask')
      .set('Origin', 'https://attacker.example.com')
      .send({ question: 'What is the score?' });
    expect(crossOrigin.status).toBe(403);
    expect(crossOrigin.body.error).toContain('Forbidden');

    const sameOrigin = await request(app)
      .post('/api/matches/demo/ask')
      .set('Origin', 'http://localhost:3000')
      .send({ question: 'What is the score?' });
    expect(sameOrigin.status).toBe(200);
  });

  it('enforces DB-backed admin authorization and token revocation on /api/cricket/sync force=true', async () => {
    process.env.CRICAPI_KEY = 'sync-auth-test-key';

    // Unauthenticated force sync rejected
    const anonForce = await request(app).post('/api/cricket/sync').send({ force: true });
    expect(anonForce.status).toBe(401);

    // Fan role force sync rejected
    const fanForce = await request(app)
      .post('/api/cricket/sync')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ force: true });
    expect(fanForce.status).toBe(403);

    // Revoked admin token (simulate password change bumping tokenVersion) rejected with 401
    const db = getDb();
    await db
      .update(users)
      .set({ tokenVersion: 5 })
      .where(eq(users.email, 'sec-admin@krikbuzz.test'));

    const revokedAdmin = await request(app)
      .post('/api/cricket/sync')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ force: true });
    expect(revokedAdmin.status).toBe(401);

    // Restore valid admin token via fresh login
    const freshAdminLogin = await request(app).post('/api/auth/login').send({
      email: 'sec-admin@krikbuzz.test',
      password: 'AdminStrong1!',
    });
    expect(freshAdminLogin.status).toBe(200);
    adminToken = freshAdminLogin.body.token;

    setCricketFetchForTests(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ status: 'success', data: [] }),
    }));
    const validAdminForce = await request(app)
      .post('/api/cricket/sync')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ force: true });
    expect(validAdminForce.status).toBe(200);
    expect(validAdminForce.body.skipped).toBe(false);
  });

  it('enforces rate limiting (429 + Retry-After) across login, ask, and cricket/sync', async () => {
    for (let i = 0; i < 6; i++) {
      const r = await request(app).post('/api/cricket/sync').send({ force: false });
      expect(r.status).toBe(200);
    }
    const syncLimited = await request(app).post('/api/cricket/sync').send({ force: false });
    expect(syncLimited.status).toBe(429);
    expect(syncLimited.headers['retry-after']).toBeDefined();

    for (let i = 0; i < 15; i++) {
      const r = await request(app).post('/api/matches/demo/ask').send({ question: 'Current score?' });
      expect(r.status).toBe(200);
    }
    const askLimited = await request(app).post('/api/matches/demo/ask').send({ question: 'Current score?' });
    expect(askLimited.status).toBe(429);
    expect(askLimited.headers['retry-after']).toBeDefined();

    for (let i = 0; i < 20; i++) {
      const r = await request(app).post('/api/auth/login').send({
        email: 'bruteforce@krikbuzz.test',
        password: 'wrong',
      });
      expect(r.status).toBe(401);
    }
    const loginLimited = await request(app).post('/api/auth/login').send({
      email: 'bruteforce@krikbuzz.test',
      password: 'wrong',
    });
    expect(loginLimited.status).toBe(429);
    expect(loginLimited.headers['retry-after']).toBeDefined();
  });

  it('blocks XSS scripts, SQL injection corruption, spam flooding, and control chars in inputs', async () => {
    const ctrlName = await request(app).post('/api/auth/signup').send({
      email: 'ctrl@krikbuzz.test',
      password: 'StrongPassword1!',
      name: 'Bad\x00Name',
    });
    expect(ctrlName.status).toBe(400);

    const xssChat = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: '<script>alert("xss")</script>' });
    expect(xssChat.status).toBe(422);

    const spamChat = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'aaaaaaaaaaaaaaaaaaaaaaaaaa' });
    expect(spamChat.status).toBe(422);

    // SQL injection payload is safely parameterized without breaking DB queries
    const sqliChat = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: "What a shot'; DROP TABLE users; --" });
    expect(sqliChat.status).toBe(201);

    // Immediate identical duplicate rejected with 429
    const dupChat = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: "What a shot'; DROP TABLE users; --" });
    expect(dupChat.status).toBe(429);

    // Users table remains completely intact
    const meStillWorks = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${fanToken}`);
    expect(meStillWorks.status).toBe(200);
    expect(latestOtp).toBe(''); // Unused OTP check
  });

  it('rejects cross-origin WebSocket upgrades, handles invalid matchIds cleanly, and broadcasts reliably to 25 concurrent clients', async () => {
    // 1. Cross-origin WS upgrade blocked
    await new Promise<void>((resolve) => {
      const evilWs = new WebSocket(`${wsBaseUrl}?matchId=demo`, {
        headers: { Origin: 'https://evil-site.example' },
      });
      evilWs.on('unexpected-response', (_req, res) => {
        expect(res.statusCode).toBe(403);
        evilWs.close();
        resolve();
      });
      evilWs.on('error', () => resolve());
    });

    // 2. Non-existent match closes cleanly and leaves zero dangling room entries
    await new Promise<void>((resolve) => {
      const missingWs = new WebSocket(`${wsBaseUrl}?matchId=no-such-match-999`);
      missingWs.on('close', (code) => {
        expect(code).toBe(1008);
        resolve();
      });
      missingWs.on('error', () => resolve());
    });
    expect(hub.getClientCount()).toBe(0);

    // 3. Connect 25 concurrent clients, trigger 3 simulated ball deliveries + concurrent HTTP reads
    const clientRecords = Array.from({ length: 25 }, () => ({
      seen: new Set<number>(),
      duplicates: 0,
      outOfOrder: 0,
      maxSeq: 0,
    }));

    const sockets = await Promise.all(
      clientRecords.map(
        (rec) =>
          new Promise<WebSocket>((resolve, reject) => {
            const ws = new WebSocket(`${wsBaseUrl}?matchId=demo&since=0`);
            ws.on('message', (raw) => {
              const msg = JSON.parse(raw.toString()) as { type?: string; seq?: number };
              if (msg.type === 'ball' && typeof msg.seq === 'number') {
                if (rec.seen.has(msg.seq)) rec.duplicates += 1;
                else rec.seen.add(msg.seq);
                if (msg.seq < rec.maxSeq) rec.outOfOrder += 1;
                rec.maxSeq = Math.max(rec.maxSeq, msg.seq);
              }
            });
            ws.once('open', () => resolve(ws));
            ws.once('error', reject);
          }),
      ),
    );

    expect(hub.getClientCount('demo')).toBe(25);

    // Simulate 3 ball updates concurrently with HTTP reads
    for (let i = 0; i < 3; i++) {
      const simRes = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(simRes.status).toBe(200);
    }

    const httpBurst = await Promise.all([
      fetch(`${baseUrl}/api/matches`).then((r) => r.status),
      fetch(`${baseUrl}/api/matches/demo`).then((r) => r.status),
      fetch(`${baseUrl}/api/matches/demo/leaderboard`).then((r) => r.status),
      fetch(`${baseUrl}/api/cricket/status`).then((r) => r.status),
    ]);
    expect(httpBurst).toEqual([200, 200, 200, 200]);

    await new Promise((r) => setTimeout(r, 150));

    for (const ws of sockets) {
      ws.close();
    }
    await new Promise((r) => setTimeout(r, 50));

    expect(clientRecords.every((r) => r.duplicates === 0)).toBe(true);
    expect(clientRecords.every((r) => r.outOfOrder === 0)).toBe(true);
    expect(clientRecords.every((r) => r.maxSeq >= 3)).toBe(true);
    expect(hub.getClientCount('demo')).toBe(0);
  });
});
