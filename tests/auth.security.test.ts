import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { and, desc, eq } from 'drizzle-orm';
import { closeDatabase, getDb, initDatabase } from '../src/db/index.ts';
import { authOtps, users } from '../src/db/schema.ts';
import { hashPassword } from '../src/server/auth.ts';
import { createApiApp } from '../src/server/app.ts';
import {
  getEmailProviderConfig,
  isValidFromAddress,
  sanitizeProviderError,
  setEmailSenderForTests,
  type EmailSendRequest,
} from '../src/server/emailService.ts';
import {
  otpSendRateLimiter,
  otpVerifyRateLimiter,
  passwordResetRateLimiter,
} from '../src/server/rateLimit.ts';

const app = createApiApp();

describe('Auth OTP verification, password change, and forgot/reset password security', () => {
  const sentEmails: EmailSendRequest[] = [];

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.DATABASE_URL;
    delete process.env.RESEND_API_KEY;
    delete process.env.BREVO_API_KEY;
    await initDatabase({ pgliteDataDir: 'memory://', autoMigrate: true });

    // Seed pre-existing verified admin account (must remain usable)
    const db = getDb();
    await db.insert(users).values({
      email: 'existing-admin@krikbuzz.test',
      name: 'Existing Admin',
      passwordHash: await hashPassword('AdminStrong1!'),
      role: 'admin',
      emailVerified: true,
      tokenVersion: 0,
    });
  });

  beforeEach(() => {
    sentEmails.length = 0;
    otpSendRateLimiter.reset();
    otpVerifyRateLimiter.reset();
    passwordResetRateLimiter.reset();
    setEmailSenderForTests(async (req) => {
      sentEmails.push(req);
      return { delivered: true, configured: true, provider: 'test' };
    });
  });

  afterAll(async () => {
    setEmailSenderForTests(null);
    await closeDatabase();
  });

  it('reports email service unconfigured honestly without exposing OTP or requesting Brevo', async () => {
    setEmailSenderForTests(null);
    const res = await request(app).post('/api/auth/signup').send({
      email: 'noconfig@krikbuzz.test',
      password: 'StrongPassword1!',
      name: 'No Config User',
    });
    expect(res.status).toBe(201);
    expect(res.body.verificationRequired).toBe(true);
    expect(res.body.emailSent).toBe(false);
    expect(res.body.emailConfigured).toBe(false);
    expect(String(res.body.message)).not.toContain('BREVO');
    expect(res.body.otp).toBeUndefined();
    expect(res.body.token).toBeUndefined();
  });

  it('activates Resend with only RESEND_API_KEY and EMAIL_FROM (no Brevo or OTP_SECRET needed)', () => {
    setEmailSenderForTests(null);
    const prevKey = process.env.RESEND_API_KEY;
    const prevFrom = process.env.EMAIL_FROM;
    const prevBrevo = process.env.BREVO_API_KEY;
    const prevOtp = process.env.OTP_SECRET;

    try {
      delete process.env.BREVO_API_KEY;
      delete process.env.OTP_SECRET;

      process.env.RESEND_API_KEY = 'test-key-placeholder';
      delete process.env.EMAIL_FROM;
      expect(getEmailProviderConfig().configured).toBe(false);

      process.env.EMAIL_FROM = 'Krikbuzz Live <onboarding@resend.dev>';
      const cfg = getEmailProviderConfig();
      expect(cfg.configured).toBe(true);
      expect(cfg.provider).toBe('resend');
    } finally {
      if (prevKey === undefined) delete process.env.RESEND_API_KEY;
      else process.env.RESEND_API_KEY = prevKey;
      if (prevFrom === undefined) delete process.env.EMAIL_FROM;
      else process.env.EMAIL_FROM = prevFrom;
      if (prevBrevo === undefined) delete process.env.BREVO_API_KEY;
      else process.env.BREVO_API_KEY = prevBrevo;
      if (prevOtp === undefined) delete process.env.OTP_SECRET;
      else process.env.OTP_SECRET = prevOtp;
    }
  });

  it('sanitizes provider errors and surfaces delivery failures without falsely claiming sent', async () => {
    expect(isValidFromAddress('Krikbuzz Live <onboarding@resend.dev>')).toBe(true);
    expect(isValidFromAddress('onboarding@resend.dev')).toBe(true);
    expect(isValidFromAddress('not-an-email')).toBe(false);

    const leaked = sanitizeProviderError('Bad key re_1234567890abcdef OTP 654321 Bearer secretTok', [
      '654321',
    ]);
    expect(leaked).not.toContain('re_1234567890abcdef');
    expect(leaked).not.toContain('654321');
    expect(leaked).not.toContain('secretTok');

    // Simulate Resend recipient restriction failure on signup
    setEmailSenderForTests(async () => ({
      delivered: false,
      configured: true,
      provider: 'resend',
      code: 'recipient_restricted',
      httpStatus: 403,
      error:
        'Resend restricted this recipient because EMAIL_FROM is using a testing sender (onboarding@resend.dev).',
    }));

    const failSignup = await request(app).post('/api/auth/signup').send({
      email: 'deliverfail@krikbuzz.test',
      password: 'StrongPassword1!',
      name: 'Fail User',
    });
    expect(failSignup.status).toBe(201);
    expect(failSignup.body.emailSent).toBe(false);
    expect(failSignup.body.emailErrorCode).toBe('recipient_restricted');
    expect(failSignup.body.emailError).toContain('onboarding@resend.dev');
    expect(failSignup.body.otp).toBeUndefined();

    // Forgot-password must also surface failure instead of silently swallowing it
    const failReset = await request(app).post('/api/auth/forgot-password').send({
      email: 'existing-admin@krikbuzz.test',
    });
    expect(failReset.status).toBe(200);
    expect(failReset.body.emailSent).toBe(false);
    expect(failReset.body.emailErrorCode).toBe('recipient_restricted');
    expect(failReset.body.otp).toBeUndefined();
  });

  it('rejects weak passwords on signup', async () => {
    const res = await request(app).post('/api/auth/signup').send({
      email: 'weak@krikbuzz.test',
      password: 'password123',
      name: 'Weak Pass',
    });
    expect(res.status).toBe(400);
    expect(sentEmails.length).toBe(0);
  });

  it('requires OTP verification, hashes OTP in DB, enforces cooldown, and blocks unverified login', async () => {
    const signup = await request(app).post('/api/auth/signup').send({
      email: 'verifyme@krikbuzz.test',
      password: 'StrongPassword1!',
      name: 'Verify User',
    });
    expect(signup.status).toBe(201);
    expect(signup.body.token).toBeUndefined();
    expect(signup.body.otp).toBeUndefined();
    expect(sentEmails.length).toBe(1);
    const otp = sentEmails[0]!.otp;
    expect(otp).toMatch(/^\d{6}$/);

    // Stored OTP must be hashed, never plaintext
    const db = getDb();
    const [otpRow] = await db
      .select()
      .from(authOtps)
      .where(and(eq(authOtps.email, 'verifyme@krikbuzz.test'), eq(authOtps.purpose, 'signup_verify')))
      .orderBy(desc(authOtps.createdAt))
      .limit(1);
    expect(otpRow).toBeTruthy();
    expect(otpRow!.otpHash).not.toBe(otp);
    expect(otpRow!.otpHash.length).toBe(64);

    // Login before verification blocked with 403
    const earlyLogin = await request(app).post('/api/auth/login').send({
      email: 'verifyme@krikbuzz.test',
      password: 'StrongPassword1!',
    });
    expect(earlyLogin.status).toBe(403);
    expect(earlyLogin.body.verificationRequired).toBe(true);

    // Resend cooldown enforced within 60 seconds
    const tooSoon = await request(app).post('/api/auth/resend-signup-otp').send({
      email: 'verifyme@krikbuzz.test',
    });
    expect(tooSoon.status).toBe(429);

    // Advance lastSentAt back 65 seconds to confirm resend works after cooldown
    await db
      .update(authOtps)
      .set({ lastSentAt: new Date(Date.now() - 65_000) })
      .where(eq(authOtps.id, otpRow!.id));

    const resendOk = await request(app).post('/api/auth/resend-signup-otp').send({
      email: 'verifyme@krikbuzz.test',
    });
    expect(resendOk.status).toBe(200);
    expect(resendOk.body.emailSent).toBe(true);
    expect(sentEmails.length).toBe(2);
    const freshOtp = sentEmails[1]!.otp;

    // Old OTP must now be invalidated
    const oldTry = await request(app).post('/api/auth/verify-signup-otp').send({
      email: 'verifyme@krikbuzz.test',
      otp,
    });
    if (otp !== freshOtp) {
      expect(oldTry.status).toBe(400);
    }

    // Verify with fresh OTP activates account
    const verified = await request(app).post('/api/auth/verify-signup-otp').send({
      email: 'verifyme@krikbuzz.test',
      otp: freshOtp,
    });
    expect(verified.status).toBe(200);
    expect(verified.body.token).toBeTruthy();
    expect(verified.body.user.emailVerified).toBe(true);
    expect(verified.body.user.role).toBe('fan');

    // Reusing the same OTP must fail
    const reuse = await request(app).post('/api/auth/verify-signup-otp').send({
      email: 'verifyme@krikbuzz.test',
      otp: freshOtp,
    });
    expect(reuse.status).toBe(409);
  });

  it('rejects expired OTPs after 5 minutes', async () => {
    const signup = await request(app).post('/api/auth/signup').send({
      email: 'expired@krikbuzz.test',
      password: 'StrongPassword1!',
      name: 'Expired User',
    });
    expect(signup.status).toBe(201);
    const otp = sentEmails[0]!.otp;

    const db = getDb();
    await db
      .update(authOtps)
      .set({ expiresAt: new Date(Date.now() - 10_000) })
      .where(and(eq(authOtps.email, 'expired@krikbuzz.test'), eq(authOtps.purpose, 'signup_verify')));

    const verify = await request(app).post('/api/auth/verify-signup-otp').send({
      email: 'expired@krikbuzz.test',
      otp,
    });
    expect(verify.status).toBe(400);
    expect(verify.body.error.toLowerCase()).toContain('expired');
  });

  it('locks OTP after 5 incorrect attempts', async () => {
    const signup = await request(app).post('/api/auth/signup').send({
      email: 'lockout@krikbuzz.test',
      password: 'StrongPassword1!',
      name: 'Lockout User',
    });
    expect(signup.status).toBe(201);
    const realOtp = sentEmails[0]!.otp;
    const wrongOtp = realOtp === '000000' ? '111111' : '000000';

    for (let i = 0; i < 4; i++) {
      const attempt = await request(app).post('/api/auth/verify-signup-otp').send({
        email: 'lockout@krikbuzz.test',
        otp: wrongOtp,
      });
      expect(attempt.status).toBe(400);
    }

    // 5th wrong attempt locks the OTP
    const fifth = await request(app).post('/api/auth/verify-signup-otp').send({
      email: 'lockout@krikbuzz.test',
      otp: wrongOtp,
    });
    expect(fifth.status).toBe(429);

    // Even the real OTP must now fail
    const afterLock = await request(app).post('/api/auth/verify-signup-otp').send({
      email: 'lockout@krikbuzz.test',
      otp: realOtp,
    });
    expect(afterLock.status).toBe(400);
  });

  it('rate limits excessive OTP send requests with HTTP 429', async () => {
    for (let i = 0; i < 5; i++) {
      const res = await request(app).post('/api/auth/resend-signup-otp').send({
        email: 'flood@krikbuzz.test',
      });
      expect(res.status).toBe(200);
    }
    const blocked = await request(app).post('/api/auth/resend-signup-otp').send({
      email: 'flood@krikbuzz.test',
    });
    expect(blocked.status).toBe(429);
  });

  it('changes password, enforces strength, and invalidates previous session tokens', async () => {
    await request(app).post('/api/auth/signup').send({
      email: 'changer@krikbuzz.test',
      password: 'OldPassword1!',
      name: 'Change User',
    });
    const verified = await request(app).post('/api/auth/verify-signup-otp').send({
      email: 'changer@krikbuzz.test',
      otp: sentEmails[0]!.otp,
    });
    const oldToken = verified.body.token as string;

    // Wrong current password rejected
    const badCurr = await request(app)
      .post('/api/auth/change-password')
      .set('Authorization', `Bearer ${oldToken}`)
      .send({
        currentPassword: 'WrongPassword1!',
        newPassword: 'NewPassword2@',
        confirmPassword: 'NewPassword2@',
      });
    expect(badCurr.status).toBe(400);

    // Weak new password rejected
    const weakNew = await request(app)
      .post('/api/auth/change-password')
      .set('Authorization', `Bearer ${oldToken}`)
      .send({
        currentPassword: 'OldPassword1!',
        newPassword: 'short',
        confirmPassword: 'short',
      });
    expect(weakNew.status).toBe(400);

    // Valid password change rotates tokenVersion
    const changed = await request(app)
      .post('/api/auth/change-password')
      .set('Authorization', `Bearer ${oldToken}`)
      .send({
        currentPassword: 'OldPassword1!',
        newPassword: 'NewPassword2@',
        confirmPassword: 'NewPassword2@',
      });
    expect(changed.status).toBe(200);
    const newToken = changed.body.token as string;
    expect(newToken).toBeTruthy();

    // Old JWT is immediately invalidated
    const oldMe = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${oldToken}`);
    expect(oldMe.status).toBe(401);

    // New JWT continues working
    const newMe = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${newToken}`);
    expect(newMe.status).toBe(200);
  });

  it('prevents account enumeration on forgot-password and enforces single-use reset tokens', async () => {
    // Non-existent account returns identical 200 status and sends no email
    const unknown = await request(app).post('/api/auth/forgot-password').send({
      email: 'nobody@krikbuzz.test',
    });
    expect(unknown.status).toBe(200);
    expect(sentEmails.length).toBe(0);

    // Real account returns identical message shape and sends OTP
    const known = await request(app).post('/api/auth/forgot-password').send({
      email: 'changer@krikbuzz.test',
    });
    expect(known.status).toBe(200);
    expect(known.body.message).toBe(unknown.body.message);
    expect(known.body.otp).toBeUndefined();
    expect(sentEmails.length).toBe(1);
    const resetOtp = sentEmails[0]!.otp;

    // Sign in with current password to capture an active session token
    const loginBefore = await request(app).post('/api/auth/login').send({
      email: 'changer@krikbuzz.test',
      password: 'NewPassword2@',
    });
    const tokenBeforeReset = loginBefore.body.token as string;

    // Cannot reset password without valid token
    const fakeReset = await request(app).post('/api/auth/reset-password').send({
      resetToken: 'fake-token-value-1234567890-abcdef',
      newPassword: 'ResetPassword3#',
      confirmPassword: 'ResetPassword3#',
    });
    expect(fakeReset.status).toBe(400);

    // Verify reset OTP -> get single-use resetToken
    const verifiedOtp = await request(app).post('/api/auth/verify-reset-otp').send({
      email: 'changer@krikbuzz.test',
      otp: resetOtp,
    });
    expect(verifiedOtp.status).toBe(200);
    const resetToken = verifiedOtp.body.resetToken as string;
    expect(resetToken).toBeTruthy();

    // Perform reset
    const resetOk = await request(app).post('/api/auth/reset-password').send({
      resetToken,
      newPassword: 'ResetPassword3#',
      confirmPassword: 'ResetPassword3#',
    });
    expect(resetOk.status).toBe(200);

    // Reusing resetToken must fail
    const resetReuse = await request(app).post('/api/auth/reset-password').send({
      resetToken,
      newPassword: 'AnotherPassword4$',
      confirmPassword: 'AnotherPassword4$',
    });
    expect(resetReuse.status).toBe(400);

    // Session issued before reset is invalidated
    const oldSessionCheck = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${tokenBeforeReset}`);
    expect(oldSessionCheck.status).toBe(401);

    // Login with new password succeeds
    const loginAfter = await request(app).post('/api/auth/login').send({
      email: 'changer@krikbuzz.test',
      password: 'ResetPassword3#',
    });
    expect(loginAfter.status).toBe(200);
    expect(loginAfter.body.token).toBeTruthy();
  });

  it('preserves existing verified admin account login', async () => {
    const adminLogin = await request(app).post('/api/auth/login').send({
      email: 'existing-admin@krikbuzz.test',
      password: 'AdminStrong1!',
    });
    expect(adminLogin.status).toBe(200);
    expect(adminLogin.body.user.role).toBe('admin');
    expect(adminLogin.body.user.emailVerified).toBe(true);
  });
});
