import crypto from 'node:crypto';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { eq, sql } from 'drizzle-orm';
import { getDb } from '../db/index.ts';
import { users } from '../db/schema.ts';
import { hashPassword } from './auth.ts';

let initialized = false;

export interface FirebaseDecodedIdentity {
  uid: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
}

interface FirebaseTestHooks {
  verifyIdToken?: (idToken: string) => Promise<FirebaseDecodedIdentity>;
}

let testHooks: FirebaseTestHooks | null = null;

export function setFirebaseAdminForTests(hooks: FirebaseTestHooks | null): void {
  testHooks = hooks;
}

export function getFirebaseAdminAuth() {
  if (!initialized) {
    try {
      if (getApps().length === 0) {
        initializeApp({
          projectId:
            process.env.VITE_FIREBASE_PROJECT_ID ||
            process.env.FIREBASE_PROJECT_ID ||
            'krikbuzz-live-34816',
        });
      }
      initialized = true;
    } catch (err) {
      console.warn('[firebase] Admin SDK initialization warning:', err);
    }
  }
  return getAuth();
}

export async function verifyFirebaseIdToken(idToken: string): Promise<FirebaseDecodedIdentity> {
  if (testHooks?.verifyIdToken) {
    return testHooks.verifyIdToken(idToken);
  }
  const auth = getFirebaseAdminAuth();
  const decoded = await auth.verifyIdToken(idToken);
  return {
    uid: decoded.uid,
    email: decoded.email,
    email_verified: decoded.email_verified,
    name: decoded.name,
  };
}

export async function findOrCreateFirebaseUser(
  identity: FirebaseDecodedIdentity,
): Promise<typeof users.$inferSelect> {
  if (!identity.email_verified) {
    throw new Error('Firebase email address must be verified.');
  }
  if (!identity.email) {
    throw new Error('Firebase identity is missing an email address.');
  }

  const db = getDb();
  const normalizedEmail = identity.email.trim().toLowerCase();

  const [byEmail] = await db
    .select()
    .from(users)
    .where(eq(users.email, normalizedEmail))
    .limit(1);

  if (byEmail) {
    if (!byEmail.emailVerified) {
      // Secure account claiming: randomize password and invalidate existing tokens
      const randomPasswordHash = await hashPassword(crypto.randomBytes(32).toString('base64url'));
      const [claimed] = await db
        .update(users)
        .set({
          emailVerified: true,
          passwordHash: randomPasswordHash,
          tokenVersion: sql`${users.tokenVersion} + 1`,
        })
        .where(eq(users.id, byEmail.id))
        .returning();
      return claimed!;
    }

    // Preserve existing role (e.g. admin remains admin, never demoted)
    const [updated] = await db
      .update(users)
      .set({
        emailVerified: true,
      })
      .where(eq(users.id, byEmail.id))
      .returning();
    return updated!;
  }

  // Brand-new Firebase user — strictly created as 'fan' (NEVER 'admin')
  const randomPasswordHash = await hashPassword(crypto.randomBytes(32).toString('base64url'));
  const rawName = identity.name?.trim();
  const name = (rawName || normalizedEmail.split('@')[0] || 'Krikbuzz Fan').slice(0, 60);

  const [created] = await db
    .insert(users)
    .values({
      email: normalizedEmail,
      name,
      passwordHash: randomPasswordHash,
      role: 'fan',
      emailVerified: true,
      authProvider: 'local',
      tokenVersion: 0,
    })
    .returning();

  return created!;
}
