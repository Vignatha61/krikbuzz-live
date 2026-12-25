import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { closeDatabase, getDb, initDatabase } from '../src/db/index.ts';
import { users } from '../src/db/schema.ts';
import { hashPassword } from '../src/server/auth.ts';
import { createApiApp } from '../src/server/app.ts';
import { ensureDemoMatchSeeded, getMatchDetail } from '../src/server/cricketEngine.ts';
import { chatRateLimiter, otpSendRateLimiter, otpVerifyRateLimiter, passwordResetRateLimiter } from '../src/server/rateLimit.ts';
import { setEmailSenderForTests } from '../src/server/emailService.ts';

const app = createApiApp();

describe('Krikbuzz Live REST API contract', () => {
  let fanToken = '';
  let adminToken = '';

  let capturedOtp = '';

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.DATABASE_URL;
    // Clear GEMINI_API_KEY in test suite for deterministic offline moderation & Q&A verification
    delete process.env.GEMINI_API_KEY;
    setEmailSenderForTests(async (req) => {
      capturedOtp = req.otp;
      return { delivered: true, configured: true, provider: 'test' };
    });
    await initDatabase({ pgliteDataDir: 'memory://', autoMigrate: true });
    await ensureDemoMatchSeeded();

    // Seed one admin directly via DB (never through public signup)
    const db = getDb();
    await db.insert(users).values({
      email: 'admin@krikbuzz.test',
      name: 'Test Admin',
      passwordHash: await hashPassword('AdminPass123!'),
      role: 'admin',
      emailVerified: true,
      tokenVersion: 0,
    });
  });

  beforeEach(() => {
    chatRateLimiter.reset();
    otpSendRateLimiter.reset();
    otpVerifyRateLimiter.reset();
    passwordResetRateLimiter.reset();
  });

  afterAll(async () => {
    setEmailSenderForTests(null);
    await closeDatabase();
  });

  it('GET /api/health returns {"status":"ok"}', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('POST /api/auth/signup requires email OTP verification and enforces fan role', async () => {
    capturedOtp = '';
    const res = await request(app).post('/api/auth/signup').send({
      email: 'fan1@krikbuzz.test',
      password: 'Password123!',
      name: 'Fan One',
      role: 'admin',
    });
    expect(res.status).toBe(201);
    expect(res.body.verificationRequired).toBe(true);
    expect(res.body.token).toBeUndefined();
    expect(res.body.otp).toBeUndefined();
    expect(capturedOtp).toMatch(/^\d{6}$/);

    // Activate account with verified OTP
    const verifyRes = await request(app).post('/api/auth/verify-signup-otp').send({
      email: 'fan1@krikbuzz.test',
      otp: capturedOtp,
    });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.token).toBeTruthy();
    expect(verifyRes.body.user.role).toBe('fan');
    expect(verifyRes.body.user.emailVerified).toBe(true);
    fanToken = verifyRes.body.token;

    // Duplicate verified email rejected
    const dup = await request(app).post('/api/auth/signup').send({
      email: 'fan1@krikbuzz.test',
      password: 'Password123!',
      name: 'Fan Duplicate',
    });
    expect(dup.status).toBe(409);
  });

  it('POST /api/auth/login validates password and issues JWT for fan and admin', async () => {
    const bad = await request(app).post('/api/auth/login').send({
      email: 'fan1@krikbuzz.test',
      password: 'WrongPassword!',
    });
    expect(bad.status).toBe(401);

    const adminRes = await request(app).post('/api/auth/login').send({
      email: 'admin@krikbuzz.test',
      password: 'AdminPass123!',
    });
    expect(adminRes.status).toBe(200);
    expect(adminRes.body.user.role).toBe('admin');
    adminToken = adminRes.body.token;
  });

  it('GET /api/matches and GET /api/matches/demo/balls?since=0 return persisted match data', async () => {
    const matchesRes = await request(app).get('/api/matches');
    expect(matchesRes.status).toBe(200);
    expect(Array.isArray(matchesRes.body.matches)).toBe(true);
    expect(matchesRes.body.matches.some((m: { id: string }) => m.id === 'demo')).toBe(true);

    const ballsRes = await request(app).get('/api/matches/demo/balls?since=0');
    expect(ballsRes.status).toBe(200);
    expect(Array.isArray(ballsRes.body.balls)).toBe(true);
    expect(ballsRes.body.balls.length).toBeGreaterThanOrEqual(6);

    const seqs = ballsRes.body.balls.map((b: { seq: number }) => b.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  });

  it('POST /api/matches/demo/simulate enforces admin RBAC strictly', async () => {
    const unauth = await request(app).post('/api/matches/demo/simulate');
    expect(unauth.status).toBe(401);

    const fanRes = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${fanToken}`);
    expect(fanRes.status).toBe(403);

    const before = await getMatchDetail('demo');
    const adminRes = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminRes.status).toBe(200);
    expect(adminRes.body.ball.seq).toBe((before?.currentSeq ?? 0) + 1);
  });

  it('POST /api/matches/demo/predictions validates, prevents duplicates, and blocks locked overs', async () => {
    const detail = await getMatchDetail('demo');
    const targetOver = detail!.nextPredictableOver;

    // Invalid bucket rejected
    const badBucket = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ innings: detail!.currentInnings, over: targetOver, bucket: '15-20' });
    expect(badBucket.status).toBe(400);

    // Locked over rejected if an over has already started
    if (targetOver > 1) {
      const locked = await request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fanToken}`)
        .send({ innings: detail!.currentInnings, over: targetOver - 1, bucket: '6-10' });
      expect(locked.status).toBe(409);
    }

    // Valid next-over prediction accepted
    const ok = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ innings: detail!.currentInnings, over: targetOver, bucket: '6-10' });
    expect(ok.status).toBe(201);
    expect(ok.body.prediction.bucket).toBe('6-10');

    // Duplicate prediction for same over rejected
    const dup = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ innings: detail!.currentInnings, over: targetOver, bucket: '11+' });
    expect(dup.status).toBe(409);

    const lb = await request(app).get('/api/matches/demo/leaderboard');
    expect(lb.status).toBe(200);
    expect(Array.isArray(lb.body.leaderboard)).toBe(true);
    expect(lb.body.leaderboard.length).toBeGreaterThanOrEqual(1);
  });

  it('POST /api/matches/demo/chat moderates abusive messages (422) and enforces 5/10s rate limit (429)', async () => {
    const abusive = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'You are a fucking idiot' });
    expect(abusive.status).toBe(422);

    // First 4 allowed after the abusive attempt consumed slot 1
    for (let i = 0; i < 4; i++) {
      const ok = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fanToken}`)
        .send({ text: `Great shot number ${i + 1}!` });
      expect(ok.status).toBe(201);
    }

    // 6th message inside 10s must hit HTTP 429
    const limited = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'One too fast!' });
    expect(limited.status).toBe(429);
  });

  it('POST /api/matches/demo/ask answers from stored match data and refuses unsupported questions', async () => {
    const supported = await request(app)
      .post('/api/matches/demo/ask')
      .send({ question: 'What is the current score and run rate?' });
    expect(supported.status).toBe(200);
    expect(typeof supported.body.answer).toBe('string');
    expect(supported.body.refused).toBe(false);

    const unsupported = await request(app)
      .post('/api/matches/demo/ask')
      .send({ question: 'What is the weather in London and Bitcoin price today?' });
    expect(unsupported.status).toBe(200);
    expect(unsupported.body.refused).toBe(true);
  });
});
