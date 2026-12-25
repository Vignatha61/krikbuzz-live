import crypto from 'node:crypto';
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { getDb } from '../db/index.ts';
import { authOtps, passwordResetTokens } from '../db/schema.ts';
import type { EmailOtpPurpose } from './emailService.ts';

export const OTP_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const OTP_TTL_MINUTES = 5;
export const OTP_RESEND_COOLDOWN_MS = 60 * 1000; // 60 seconds
export const OTP_MAX_ATTEMPTS = 5;
export const RESET_TOKEN_TTL_MS = 10 * 60 * 1000; // 10 minutes

const MIN_OTP_SECRET_LENGTH = 16;
const EPHEMERAL_OTP_SECRET = crypto.randomBytes(32).toString('hex');

function getOtpSecret(): string {
  const configuredOtp = process.env.OTP_SECRET?.trim();
  if (configuredOtp && configuredOtp.length >= MIN_OTP_SECRET_LENGTH) {
    return configuredOtp;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      `Invalid production configuration: OTP_SECRET must be set and at least ${MIN_OTP_SECRET_LENGTH} characters long.`,
    );
  }
  const fallbackJwt = process.env.JWT_SECRET?.trim();
  if (fallbackJwt && fallbackJwt.length >= MIN_OTP_SECRET_LENGTH) {
    return fallbackJwt;
  }
  return EPHEMERAL_OTP_SECRET;
}

export function generateOtpCode(): string {
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
}

export function hashOtpCode(email: string, purpose: EmailOtpPurpose, otp: string): string {
  const normalizedEmail = email.trim().toLowerCase();
  return crypto
    .createHmac('sha256', getOtpSecret())
    .update(`${purpose}:${normalizedEmail}:${otp}`)
    .digest('hex');
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length % 2 !== 0) {
    return false;
  }
  try {
    const bufA = Buffer.from(a, 'hex');
    const bufB = Buffer.from(b, 'hex');
    if (bufA.length !== bufB.length) {
      return false;
    }
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

export function hashResetToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export async function getOtpCooldownRemainingMs(
  email: string,
  purpose: EmailOtpPurpose,
  now = new Date(),
): Promise<number> {
  const db = getDb();
  const normalizedEmail = email.trim().toLowerCase();
  const [latest] = await db
    .select({ lastSentAt: authOtps.lastSentAt })
    .from(authOtps)
    .where(and(eq(authOtps.email, normalizedEmail), eq(authOtps.purpose, purpose)))
    .orderBy(desc(authOtps.lastSentAt))
    .limit(1);

  if (!latest) {
    return 0;
  }
  const elapsed = now.getTime() - latest.lastSentAt.getTime();
  return Math.max(0, OTP_RESEND_COOLDOWN_MS - elapsed);
}

export async function issueOtpRecord(
  email: string,
  purpose: EmailOtpPurpose,
  now = new Date(),
): Promise<
  | { ok: true; otp: string; expiresAt: Date; cooldownSeconds: number }
  | { ok: false; retryAfterMs: number }
> {
  const db = getDb();
  const normalizedEmail = email.trim().toLowerCase();

  const retryAfterMs = await getOtpCooldownRemainingMs(normalizedEmail, purpose, now);
  if (retryAfterMs > 0) {
    return { ok: false, retryAfterMs };
  }

  const otp = generateOtpCode();
  const otpHash = hashOtpCode(normalizedEmail, purpose, otp);
  const expiresAt = new Date(now.getTime() + OTP_TTL_MS);

  await db.transaction(async (tx) => {
    // Invalidate any previously active OTPs for the same email & purpose
    await tx
      .update(authOtps)
      .set({ consumedAt: now })
      .where(
        and(
          eq(authOtps.email, normalizedEmail),
          eq(authOtps.purpose, purpose),
          isNull(authOtps.consumedAt),
        ),
      );

    await tx.insert(authOtps).values({
      email: normalizedEmail,
      purpose,
      otpHash,
      expiresAt,
      attempts: 0,
      maxAttempts: OTP_MAX_ATTEMPTS,
      lastSentAt: now,
    });
  });

  return {
    ok: true,
    otp,
    expiresAt,
    cooldownSeconds: Math.ceil(OTP_RESEND_COOLDOWN_MS / 1000),
  };
}

export type VerifyOtpResult =
  | { status: 'ok' }
  | { status: 'expired' }
  | { status: 'locked' }
  | { status: 'invalid'; remainingAttempts?: number };

export async function verifyAndConsumeOtp(
  email: string,
  purpose: EmailOtpPurpose,
  otp: string,
  now = new Date(),
): Promise<VerifyOtpResult> {
  const db = getDb();
  const normalizedEmail = email.trim().toLowerCase();

  const [record] = await db
    .select()
    .from(authOtps)
    .where(
      and(
        eq(authOtps.email, normalizedEmail),
        eq(authOtps.purpose, purpose),
        isNull(authOtps.consumedAt),
      ),
    )
    .orderBy(desc(authOtps.createdAt))
    .limit(1);

  if (!record) {
    return { status: 'invalid' };
  }

  if (record.expiresAt.getTime() <= now.getTime()) {
    await db
      .update(authOtps)
      .set({ consumedAt: now })
      .where(and(eq(authOtps.id, record.id), isNull(authOtps.consumedAt)));
    return { status: 'expired' };
  }

  if (record.attempts >= record.maxAttempts) {
    await db
      .update(authOtps)
      .set({ consumedAt: now })
      .where(and(eq(authOtps.id, record.id), isNull(authOtps.consumedAt)));
    return { status: 'locked' };
  }

  const candidateHash = hashOtpCode(normalizedEmail, purpose, otp.trim());
  const matches = timingSafeEqualHex(candidateHash, record.otpHash);

  if (!matches) {
    const [updated] = await db
      .update(authOtps)
      .set({
        attempts: sql`${authOtps.attempts} + 1`,
        consumedAt: sql`CASE WHEN ${authOtps.attempts} + 1 >= ${authOtps.maxAttempts} THEN ${now.toISOString()}::timestamptz ELSE ${authOtps.consumedAt} END`,
      })
      .where(and(eq(authOtps.id, record.id), isNull(authOtps.consumedAt)))
      .returning({
        attempts: authOtps.attempts,
        maxAttempts: authOtps.maxAttempts,
      });

    if (!updated) {
      return { status: 'invalid' };
    }
    if (updated.attempts >= updated.maxAttempts) {
      return { status: 'locked' };
    }
    return {
      status: 'invalid',
      remainingAttempts: Math.max(0, updated.maxAttempts - updated.attempts),
    };
  }

  // Single-use atomic consumption
  const [consumed] = await db
    .update(authOtps)
    .set({ consumedAt: now })
    .where(
      and(
        eq(authOtps.id, record.id),
        isNull(authOtps.consumedAt),
        gt(authOtps.expiresAt, now),
      ),
    )
    .returning({ id: authOtps.id });

  if (!consumed) {
    return { status: 'expired' };
  }

  return { status: 'ok' };
}

export async function createPasswordResetToken(
  userId: string,
  now = new Date(),
): Promise<{ resetToken: string; expiresAt: Date }> {
  const db = getDb();
  const resetToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashResetToken(resetToken);
  const expiresAt = new Date(now.getTime() + RESET_TOKEN_TTL_MS);

  await db.transaction(async (tx) => {
    await tx
      .update(passwordResetTokens)
      .set({ consumedAt: now })
      .where(and(eq(passwordResetTokens.userId, userId), isNull(passwordResetTokens.consumedAt)));

    await tx.insert(passwordResetTokens).values({
      userId,
      tokenHash,
      expiresAt,
    });
  });

  return { resetToken, expiresAt };
}

export async function consumePasswordResetToken(
  resetToken: string,
  now = new Date(),
): Promise<string | null> {
  const db = getDb();
  const tokenHash = hashResetToken(resetToken);

  const [consumed] = await db
    .update(passwordResetTokens)
    .set({ consumedAt: now })
    .where(
      and(
        eq(passwordResetTokens.tokenHash, tokenHash),
        isNull(passwordResetTokens.consumedAt),
        gt(passwordResetTokens.expiresAt, now),
      ),
    )
    .returning({ userId: passwordResetTokens.userId });

  return consumed ? consumed.userId : null;
}
