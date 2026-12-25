import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { closeDatabase, getDb, initDatabase } from '../src/db/index.ts';
import { users } from '../src/db/schema.ts';
import { hashPassword } from '../src/server/auth.ts';
import { createApiApp } from '../src/server/app.ts';
import {
  setFirebaseAdminForTests,
  type FirebaseDecodedIdentity,
} from '../src/server/firebaseAdmin.ts';

const app = createApiApp();

describe('Firebase Authentication and session verification', () => {
  let mockIdentity: FirebaseDecodedIdentity = {
    uid: 'firebase-uid-fan-1',
    email: 'newfan.fb@krikbuzz.test',
    email_verified: true,
    name: 'Firebase Fan',
  };

  beforeAll(async () => {
    await initDatabase();
  });

  afterAll(async () => {
    setFirebaseAdminForTests(null);
    await closeDatabase();
  });

  beforeEach(() => {
    mockIdentity = {
      uid: 'firebase-uid-fan-1',
      email: 'newfan.fb@krikbuzz.test',
      email_verified: true,
      name: 'Firebase Fan',
    };
    setFirebaseAdminForTests({
      verifyIdToken: async (token: string) => {
        if (token === 'invalid-token') {
          throw new Error('Firebase ID token is invalid or expired.');
        }
        return mockIdentity;
      },
    });
  });

  it('rejects missing or empty idToken with HTTP 400', async () => {
    const res1 = await request(app).post('/api/auth/firebase-session').send({});
    expect(res1.status).toBe(400);
    expect(res1.body.error).toContain('Missing or invalid Firebase ID token');

    const res2 = await request(app).post('/api/auth/firebase-session').send({ idToken: '   ' });
    expect(res2.status).toBe(400);
  });

  it('rejects invalid or expired idToken with HTTP 401', async () => {
    const res = await request(app)
      .post('/api/auth/firebase-session')
      .send({ idToken: 'invalid-token' });
    expect(res.status).toBe(401);
    expect(res.body.error).toContain('invalid or expired');
  });

  it('rejects unverified email addresses with HTTP 403 and denies protected feature access', async () => {
    mockIdentity = {
      uid: 'firebase-uid-unverified',
      email: 'unverified.fan@krikbuzz.test',
      email_verified: false,
      name: 'Unverified Fan',
    };

    const res = await request(app)
      .post('/api/auth/firebase-session')
      .send({ idToken: 'valid-unverified-token' });

    expect(res.status).toBe(403);
    expect(res.body.emailVerified).toBe(false);
    expect(res.body.error).toContain('not verified yet');
    expect(res.body.token).toBeUndefined();

    // Verify protected endpoint cannot be accessed without token
    const meRes = await request(app).get('/api/auth/me');
    expect(meRes.status).toBe(401);
  });

  it('automatically registers new verified users with role fan and allows protected feature access', async () => {
    const uniqueEmail = `fan_${Date.now()}@krikbuzz.test`;
    mockIdentity = {
      uid: `uid_${Date.now()}`,
      email: uniqueEmail,
      email_verified: true,
      name: 'Test Cricket Fan',
    };

    const res = await request(app)
      .post('/api/auth/firebase-session')
      .send({ idToken: 'valid-fan-token' });

    expect(res.status).toBe(200);
    expect(res.body.token).toBeDefined();
    expect(res.body.user).toMatchObject({
      email: uniqueEmail,
      name: 'Test Cricket Fan',
      role: 'fan',
      emailVerified: true,
    });

    // Verify token grants access to protected /api/auth/me
    const meRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${res.body.token}`);

    expect(meRes.status).toBe(200);
    expect(meRes.body.user.email).toBe(uniqueEmail);
    expect(meRes.body.user.role).toBe('fan');
  });

  it('safely links existing admin accounts without creating duplicates or downgrading permissions', async () => {
    const adminEmail = `admin_fb_${Date.now()}@krikbuzz.test`;
    const db = getDb();
    const pwHash = await hashPassword('AdminStrongPass123!');

    await db.insert(users).values({
      email: adminEmail,
      name: 'Super Admin',
      passwordHash: pwHash,
      role: 'admin',
      emailVerified: true,
      authProvider: 'local',
      tokenVersion: 0,
    });

    mockIdentity = {
      uid: `admin_uid_${Date.now()}`,
      email: adminEmail,
      email_verified: true,
      name: 'Super Admin Via Firebase',
    };

    const res = await request(app)
      .post('/api/auth/firebase-session')
      .send({ idToken: 'valid-admin-token' });

    expect(res.status).toBe(200);
    expect(res.body.token).toBeDefined();
    // Admin role is strictly PRESERVED
    expect(res.body.user.role).toBe('admin');
    expect(res.body.user.email).toBe(adminEmail);

    // Ensure database contains only one single row for this email
    const rows = await db.select().from(users).where(eq(users.email, adminEmail));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.role).toBe('admin');
    expect(rows[0]!.emailVerified).toBe(true);

    // Verify admin access through the issued token
    const meRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${res.body.token}`);

    expect(meRes.status).toBe(200);
    expect(meRes.body.user.role).toBe('admin');
  });

  it('invalidates previous unverified local password when claiming account via verified Firebase login', async () => {
    const targetEmail = `claim_${Date.now()}@krikbuzz.test`;
    const db = getDb();
    const oldLocalHash = await hashPassword('OldLocalPassword123!');

    // 1. Create an unverified local account (simulating someone trying to pre-register with victim's email)
    await db.insert(users).values({
      email: targetEmail,
      name: 'Unverified Attacker/Pre-registrant',
      passwordHash: oldLocalHash,
      role: 'fan',
      emailVerified: false,
      tokenVersion: 0,
    });

    // 2. Real owner logs in via Firebase with verified email
    mockIdentity = {
      uid: `real_owner_${Date.now()}`,
      email: targetEmail,
      email_verified: true,
      name: 'Real Owner',
    };

    const fbRes = await request(app)
      .post('/api/auth/firebase-session')
      .send({ idToken: 'valid-owner-token' });

    expect(fbRes.status).toBe(200);
    expect(fbRes.body.token).toBeDefined();

    // 3. Try logging in with the old unverified local password — MUST fail with 401 or 403
    const oldLoginRes = await request(app).post('/api/auth/login').send({
      email: targetEmail,
      password: 'OldLocalPassword123!',
    });
    expect(oldLoginRes.status).toBe(401);

    // 4. Ensure database account is marked verified and tokenVersion was bumped
    const [row] = await db.select().from(users).where(eq(users.email, targetEmail));
    expect(row).toBeTruthy();
    expect(row!.emailVerified).toBe(true);
    expect(row!.tokenVersion).toBeGreaterThan(0);
  });
});
