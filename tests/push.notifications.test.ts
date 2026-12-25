import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { closeDatabase, getDb, initDatabase } from '../src/db/index.ts';
import { pushSubscriptions, users } from '../src/db/schema.ts';
import { createApiApp } from '../src/server/app.ts';
import { hashPassword, signAuthToken } from '../src/server/auth.ts';
import {
  pushSubscriptionSchema,
  resetWicketPushDedupeForTests,
  sendWicketNotifications,
  setWebPushSenderForTests,
} from '../src/server/pushService.ts';
import type { BallDTO, MatchSummaryDTO } from '../src/shared/types.ts';

const app = createApiApp();

const sampleMatch: MatchSummaryDTO = {
  id: 'match-push-1',
  seriesName: 'Test Series',
  teamA: 'India',
  teamB: 'Australia',
  teamAShort: 'IND',
  teamBShort: 'AUS',
  venue: 'Test Ground',
  oversPerInnings: 20,
  status: 'live',
  matchType: 't20',
  gender: 'men',
  teamAImg: null,
  teamBImg: null,
  scheduledAt: null,
  matchStarted: true,
  matchEnded: false,
  provider: null,
  lastSyncedAt: null,
  battingTeam: 'India',
  bowlingTeam: 'Australia',
  currentInnings: 1,
  totalRuns: 84,
  wickets: 2,
  legalBalls: 56,
  overs: '9.2',
  runRate: '9.00',
  target: null,
  requiredRunRate: null,
  firstInningsRuns: null,
  firstInningsWickets: null,
  firstInningsOvers: null,
  resultText: null,
  currentSeq: 56,
  cycleNumber: 1,
  currentOverNumber: 10,
  nextPredictableOver: 11,
  striker: null,
  nonStriker: null,
  currentBowler: null,
  recentChips: ['0', '1', '4', '0', '2', '0'],
  updatedAt: new Date().toISOString(),
};

function makeBall(overrides: Partial<BallDTO> = {}): BallDTO {
  return {
    id: 'ball-56',
    matchId: sampleMatch.id,
    seq: 56,
    cycleNumber: 1,
    innings: 1,
    over: 9,
    overNumber: 10,
    ballInOver: 2,
    displayOver: '9.2',
    legalBallNumber: 56,
    battingTeam: 'India',
    bowlingTeam: 'Australia',
    batterId: 'p1',
    batterName: 'R. Sharma',
    nonStrikerName: 'V. Kohli',
    bowlerId: 'p2',
    bowlerName: 'M. Starc',
    runsBat: 0,
    runsExtra: 0,
    runsTotal: 0,
    extraType: null,
    isLegal: true,
    isWicket: false,
    wicketType: null,
    isBoundary: false,
    chip: '0',
    scoreAfter: 84,
    wicketsAfter: 2,
    oversAfter: '9.2',
    commentary: 'Dot ball.',
    aiCommentary: null,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

describe('Bonus 1 — Wicket Push Notifications backend', () => {
  let userToken = '';
  let userId = '';

  const origPublic = process.env.VAPID_PUBLIC_KEY;
  const origPrivate = process.env.VAPID_PRIVATE_KEY;
  const origSubject = process.env.VAPID_SUBJECT;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.DATABASE_URL;
    await initDatabase({ pgliteDataDir: 'memory://', autoMigrate: true });

    const db = getDb();
    const passwordHash = await hashPassword('PushTestPass123!');
    const [created] = await db
      .insert(users)
      .values({
        email: 'pushuser@example.test',
        name: 'Push Tester',
        passwordHash,
        role: 'fan',
        emailVerified: true,
      })
      .returning({
        id: users.id,
        email: users.email,
        name: users.name,
        role: users.role,
        tokenVersion: users.tokenVersion,
      });

    userId = created!.id;
    userToken = signAuthToken({
      sub: created!.id,
      email: created!.email,
      name: created!.name,
      role: 'fan',
      tv: created!.tokenVersion,
    });
  });

  beforeEach(async () => {
    resetWicketPushDedupeForTests();
    setWebPushSenderForTests(null);
    process.env.VAPID_PUBLIC_KEY = 'BTestPublicKeyForVitestOnly_1234567890abcdef_1234567890abcdef';
    process.env.VAPID_PRIVATE_KEY = 'TestPrivateKeyForVitestOnly_1234567890abcdef';
    process.env.VAPID_SUBJECT = 'mailto:test@krikbuzz.live';
    const db = getDb();
    await db.delete(pushSubscriptions);
  });

  afterAll(async () => {
    setWebPushSenderForTests(null);
    if (origPublic === undefined) delete process.env.VAPID_PUBLIC_KEY;
    else process.env.VAPID_PUBLIC_KEY = origPublic;
    if (origPrivate === undefined) delete process.env.VAPID_PRIVATE_KEY;
    else process.env.VAPID_PRIVATE_KEY = origPrivate;
    if (origSubject === undefined) delete process.env.VAPID_SUBJECT;
    else process.env.VAPID_SUBJECT = origSubject;
    await closeDatabase();
  });

  it('validates push subscription payloads and blocks private/SSRF hosts', () => {
    expect(
      pushSubscriptionSchema.safeParse({
        endpoint: 'https://fcm.googleapis.com/fcm/send/abc123def456',
        keys: { p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa', auth: 'tBHItJI5svbpez7KI4CCXg==' },
      }).success,
    ).toBe(true);

    expect(
      pushSubscriptionSchema.safeParse({
        endpoint: 'https://169.254.169.254/latest/meta-data',
        keys: { p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa', auth: 'tBHItJI5svbpez7KI4CCXg==' },
      }).success,
    ).toBe(false);

    expect(
      pushSubscriptionSchema.safeParse({
        endpoint: 'https://192.168.1.10/push',
        keys: { p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa', auth: 'tBHItJI5svbpez7KI4CCXg==' },
      }).success,
    ).toBe(false);

    expect(
      pushSubscriptionSchema.safeParse({
        endpoint: 'http://example.com/insecure',
        keys: { p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa', auth: 'tBHItJI5svbpez7KI4CCXg==' },
      }).success,
    ).toBe(false);

    expect(
      pushSubscriptionSchema.safeParse({
        endpoint: 'https://fcm.googleapis.com/fcm/send/badkey',
        keys: { p256dh: 'short', auth: 'short' },
      }).success,
    ).toBe(false);
  });

  it('reports config status without exposing the VAPID private key', async () => {
    const res = await request(app).get('/api/push/config');
    expect(res.status).toBe(200);
    expect(res.body.configured).toBe(true);
    expect(res.body.publicKey).toBe(process.env.VAPID_PUBLIC_KEY);
    expect(JSON.stringify(res.body)).not.toContain(process.env.VAPID_PRIVATE_KEY!);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('enforces authentication on status, subscribe, and unsubscribe endpoints', async () => {
    expect((await request(app).get('/api/push/status')).status).toBe(401);
    expect(
      (
        await request(app).post('/api/push/subscribe').send({
          endpoint: 'https://fcm.googleapis.com/fcm/send/unauth',
          keys: { p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa', auth: 'tBHItJI5svbpez7KI4CCXg==' },
        })
      ).status,
    ).toBe(401);
    expect((await request(app).post('/api/push/unsubscribe').send({})).status).toBe(401);
  });

  it('supports authenticated subscribe, status check, and unsubscribe', async () => {
    const endpoint = 'https://fcm.googleapis.com/fcm/send/test-sub-12345';
    const subRes = await request(app)
      .post('/api/push/subscribe')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        endpoint,
        keys: { p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa', auth: 'tBHItJI5svbpez7KI4CCXg==' },
      });

    expect(subRes.status).toBe(201);
    expect(subRes.body.subscribed).toBe(true);

    const statusRes = await request(app)
      .get('/api/push/status')
      .set('Authorization', `Bearer ${userToken}`);
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.subscribed).toBe(true);
    expect(statusRes.body.subscriptionCount).toBe(1);

    const unsubRes = await request(app)
      .post('/api/push/unsubscribe')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ endpoint });
    expect(unsubRes.status).toBe(200);
    expect(unsubRes.body.subscribed).toBe(false);
    expect(unsubRes.body.removedCount).toBe(1);

    const afterStatus = await request(app)
      .get('/api/push/status')
      .set('Authorization', `Bearer ${userToken}`);
    expect(afterStatus.body.subscribed).toBe(false);
    expect(afterStatus.body.subscriptionCount).toBe(0);
  });

  it('sends push only on wicket deliveries and deduplicates by matchId + seq', async () => {
    const db = getDb();
    await db.insert(pushSubscriptions).values({
      userId,
      endpoint: 'https://fcm.googleapis.com/fcm/send/wicket-target-1',
      p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa',
      auth: 'tBHItJI5svbpez7KI4CCXg==',
    });

    const delivered: Array<{ endpoint: string; payload: string }> = [];
    setWebPushSenderForTests(async (sub, payload) => {
      delivered.push({ endpoint: sub.endpoint, payload });
    });

    const dotSummary = await sendWicketNotifications(makeBall({ isWicket: false }), sampleMatch);
    expect(dotSummary.triggered).toBe(false);
    expect(dotSummary.sent).toBe(0);
    expect(delivered).toHaveLength(0);

    const wicketBall = makeBall({
      seq: 57,
      isWicket: true,
      wicketType: 'bowled',
      wicketsAfter: 3,
      chip: 'W',
    });
    const first = await sendWicketNotifications(wicketBall, sampleMatch);
    expect(first.triggered).toBe(true);
    expect(first.deduplicated).toBe(false);
    expect(first.sent).toBe(1);
    expect(delivered).toHaveLength(1);

    const payloadJson = JSON.parse(delivered[0]!.payload) as {
      type: string;
      title: string;
      body: string;
      tag: string;
    };
    expect(payloadJson.type).toBe('wicket');
    expect(payloadJson.title).toContain('WICKET!');
    expect(payloadJson.body).toContain('R. Sharma');
    expect(payloadJson.body).toContain('bowled');
    expect(payloadJson.tag).toBe(`wicket-${sampleMatch.id}-57`);

    const duplicate = await sendWicketNotifications(wicketBall, sampleMatch);
    expect(duplicate.triggered).toBe(false);
    expect(duplicate.deduplicated).toBe(true);
    expect(delivered).toHaveLength(1);
  });

  it('removes expired (410/404) subscriptions and isolates push failures', async () => {
    const db = getDb();
    await db.insert(pushSubscriptions).values([
      {
        userId,
        endpoint: 'https://fcm.googleapis.com/fcm/send/expired-410',
        p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa',
        auth: 'tBHItJI5svbpez7KI4CCXg==',
      },
      {
        userId,
        endpoint: 'https://fcm.googleapis.com/fcm/send/transient-500',
        p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa',
        auth: 'tBHItJI5svbpez7KI4CCXg==',
      },
      {
        userId,
        endpoint: 'https://fcm.googleapis.com/fcm/send/healthy-ok',
        p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa',
        auth: 'tBHItJI5svbpez7KI4CCXg==',
      },
    ]);

    setWebPushSenderForTests(async (sub) => {
      if (sub.endpoint.includes('expired-410')) {
        const err = new Error('Gone') as Error & { statusCode?: number };
        err.statusCode = 410;
        throw err;
      }
      if (sub.endpoint.includes('transient-500')) {
        throw new Error('Upstream network failure');
      }
    });

    const summary = await sendWicketNotifications(
      makeBall({ seq: 58, isWicket: true, wicketType: 'caught' }),
      sampleMatch,
    );
    expect(summary.sent).toBe(1);
    expect(summary.expiredRemoved).toBe(1);
    expect(summary.failed).toBe(1);

    const remaining = await db
      .select({ endpoint: pushSubscriptions.endpoint })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.userId, userId));
    expect(remaining.map((r) => r.endpoint).sort()).toEqual([
      'https://fcm.googleapis.com/fcm/send/healthy-ok',
      'https://fcm.googleapis.com/fcm/send/transient-500',
    ]);
  });

  it('skips cleanly when VAPID credentials are missing', async () => {
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;

    const cfgRes = await request(app).get('/api/push/config');
    expect(cfgRes.body).toEqual({ configured: false, publicKey: null });

    const summary = await sendWicketNotifications(
      makeBall({ seq: 59, isWicket: true }),
      sampleMatch,
    );
    expect(summary.configured).toBe(false);
    expect(summary.sent).toBe(0);
  });
});
