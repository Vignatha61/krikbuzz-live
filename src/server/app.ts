import express, { type Express } from 'express';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../db/index.ts';
import { users } from '../db/schema.ts';
import type { ChatMessageDTO, PublicUser } from '../shared/types.ts';
import {
  authenticateRequestFromDb,
  changePasswordSchema,
  forgotPasswordSchema,
  hashPassword,
  loginSchema,
  requireAdmin,
  requireAuth,
  resendOtpSchema,
  resetPasswordSchema,
  signAuthToken,
  signupSchema,
  verifyOtpSchema,
  verifyPassword,
  type AuthenticatedRequest,
} from './auth.ts';
import {
  buildMatchFacts,
  DomainError,
  getBallsSince,
  getChatMessages,
  getLeaderboard,
  getMatchDetail,
  getMatchesList,
  getUserPredictions,
  isDemoSimulatorEnabled,
  placePrediction,
  saveChatMessage,
  simulateNextBall,
} from './cricketEngine.ts';
import {
  getCricketSyncStatus,
  syncMatchesFromProvider,
  syncMatchScorecardAndSquad,
} from './cricketDataSync.ts';
import { answerMatchQuestion, moderateChatMessage } from './aiService.ts';
import { getEmailProviderConfig, sendOtpEmail } from './emailService.ts';
import {
  consumePasswordResetToken,
  createPasswordResetToken,
  issueOtpRecord,
  OTP_TTL_MINUTES,
  OTP_TTL_MS,
  RESET_TOKEN_TTL_MS,
  verifyAndConsumeOtp,
} from './otpService.ts';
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
} from './rateLimit.ts';
import {
  consumeGoogleOAuthState,
  consumeHandoffSession,
  createGoogleAuthorizationUrl,
  createHandoffSession,
  exchangeGoogleAuthCode,
  findOrCreateGoogleUser,
  getExpectedOrigin,
  getGoogleOAuthConfig,
  getGoogleRedirectUri,
  GOOGLE_HANDOFF_COOKIE_NAME,
  isAllowedRequestOrigin,
  OAUTH_STATE_COOKIE_NAME,
  parseCookies,
  renderOAuthCallbackHtml,
  verifyGoogleIdToken,
} from './googleOAuth.ts';
import { findOrCreateFirebaseUser, verifyFirebaseIdToken } from './firebaseAdmin.ts';
import {
  getUserPushStatus,
  getVapidPublicConfig,
  pushSubscriptionSchema,
  removePushSubscription,
  savePushSubscription,
} from './pushService.ts';

const predictionSchema = z.object({
  innings: z.number().int().min(1).max(2),
  over: z.number().int().min(1).max(50),
  bucket: z.enum(['0-5', '6-10', '11+']),
});

const hasControlChars = (val: string) => /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(val);

const chatSchema = z.object({
  text: z
    .string()
    .trim()
    .min(1, 'Message cannot be empty.')
    .max(300, 'Message must be 300 characters or fewer.')
    .refine((v) => !hasControlChars(v), 'Message contains invalid control characters.'),
});

const askSchema = z.object({
  question: z
    .string()
    .trim()
    .min(2, 'Enter a question about the match.')
    .max(280, 'Question must be 280 characters or fewer.')
    .refine((v) => !hasControlChars(v), 'Question contains invalid control characters.'),
});

function toPublicUser(row: typeof users.$inferSelect): PublicUser {
  const provider =
    row.authProvider === 'google' || row.authProvider === 'both' ? row.authProvider : 'local';
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    emailVerified: row.emailVerified,
    authProvider: provider,
    createdAt: row.createdAt.toISOString(),
  };
}

function clientIp(req: express.Request): string {
  return req.ip || req.socket.remoteAddress || 'unknown';
}

function isTrustedApiOrigin(req: express.Request): boolean {
  const originHeader = req.headers.origin;
  if (!originHeader) return true;
  try {
    const parsedOrigin = new URL(originHeader).origin;
    if (parsedOrigin === getExpectedOrigin()) return true;
    const forwardedHost =
      typeof req.headers['x-forwarded-host'] === 'string'
        ? req.headers['x-forwarded-host'].split(',')[0]!.trim()
        : '';
    const hostHeader = typeof req.headers.host === 'string' ? req.headers.host.trim() : '';
    const candidateHost = forwardedHost || hostHeader;
    if (candidateHost) {
      if (parsedOrigin === `https://${candidateHost}` || parsedOrigin === `http://${candidateHost}`) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

export interface ApiAppOptions {
  onChatMessage?: (matchId: string, message: ChatMessageDTO) => void;
}

export function createApiApp(options: ApiAppOptions = {}): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));

  const recentUserChat = new Map<string, { text: string; at: number }>();

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    if (req.path.startsWith('/api/auth/') || req.path.startsWith('/api/push/')) {
      res.setHeader('Cache-Control', 'no-store');
    }
    next();
  });

  app.use('/api', (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
      if (!isTrustedApiOrigin(req)) {
        res.status(403).json({ error: 'Forbidden cross-origin request.' });
        return;
      }
    }
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // --- AUTH ---
  app.post('/api/auth/signup', async (req, res) => {
    const parsed = signupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid signup payload.',
      });
      return;
    }

    const email = parsed.data.email.toLowerCase();
    const { password, name } = parsed.data;
    const rate = otpSendRateLimiter.check(`otp-send:${clientIp(req)}:${email}`);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(Math.ceil(rate.retryAfterMs / 1000)));
      res.status(429).json({
        error: 'Too many verification code requests. Please try again later.',
        retryAfterMs: rate.retryAfterMs,
      });
      return;
    }

    try {
      const db = getDb();
      const [existing] = await db
        .select({
          id: users.id,
          emailVerified: users.emailVerified,
        })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);

      if (existing?.emailVerified) {
        res.status(409).json({ error: 'An account with this email already exists.' });
        return;
      }

      const issued = await issueOtpRecord(email, 'signup_verify');
      if (!issued.ok) {
        const waitSeconds = Math.max(1, Math.ceil(issued.retryAfterMs / 1000));
        res.setHeader('Retry-After', String(waitSeconds));
        res.status(429).json({
          error: `Please wait ${waitSeconds}s before requesting a new verification code.`,
          retryAfterMs: issued.retryAfterMs,
          verificationRequired: Boolean(existing && !existing.emailVerified),
          email,
        });
        return;
      }

      const passwordHash = await hashPassword(password);
      // NEVER allow public signup as admin — role is strictly enforced server-side as 'fan'
      if (existing) {
        await db
          .update(users)
          .set({ name, passwordHash, role: 'fan', emailVerified: false })
          .where(eq(users.id, existing.id));
      } else {
        await db.insert(users).values({
          email,
          name,
          passwordHash,
          role: 'fan',
          emailVerified: false,
          tokenVersion: 0,
        });
      }

      const emailResult = await sendOtpEmail({
        to: email,
        purpose: 'signup_verify',
        otp: issued.otp,
        expiresMinutes: OTP_TTL_MINUTES,
      });

      const message = emailResult.delivered
        ? 'A 6-digit verification code has been sent to your email. Enter it within 5 minutes to activate your account.'
        : emailResult.configured
          ? emailResult.error ||
            'Your account is pending verification, but the verification email could not be delivered.'
          : 'Your account is pending email verification. Please configure RESEND_API_KEY and EMAIL_FROM on the server to enable email delivery.';

      res.status(existing ? 200 : 201).json({
        verificationRequired: true,
        email,
        emailSent: emailResult.delivered,
        emailConfigured: emailResult.configured,
        ...(emailResult.delivered
          ? {}
          : {
              emailError: emailResult.error ?? message,
              emailErrorCode: emailResult.code ?? 'provider_error',
            }),
        expiresInSeconds: Math.floor(OTP_TTL_MS / 1000),
        cooldownSeconds: issued.cooldownSeconds,
        message,
      });
    } catch (err) {
      const pgErr = err as { code?: string; cause?: { code?: string } };
      if ((pgErr.code || pgErr.cause?.code) === '23505') {
        res.status(409).json({ error: 'An account with this email already exists.' });
        return;
      }
      console.error('Signup failed:', err);
      res.status(500).json({ error: 'Failed to create account.' });
    }
  });

  app.post('/api/auth/verify-signup-otp', async (req, res) => {
    const parsed = verifyOtpSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid verification request.',
      });
      return;
    }

    const email = parsed.data.email.toLowerCase();
    const rate = otpVerifyRateLimiter.check(`otp-verify:${clientIp(req)}:${email}`);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(Math.ceil(rate.retryAfterMs / 1000)));
      res.status(429).json({
        error: 'Too many verification attempts. Please wait and try again.',
        retryAfterMs: rate.retryAfterMs,
      });
      return;
    }

    try {
      const db = getDb();
      const [found] = await db.select().from(users).where(eq(users.email, email)).limit(1);
      if (!found) {
        res.status(400).json({ error: 'Invalid or expired verification code.' });
        return;
      }
      if (found.emailVerified) {
        res.status(409).json({ error: 'This email is already verified. Please sign in.' });
        return;
      }

      const result = await verifyAndConsumeOtp(email, 'signup_verify', parsed.data.otp);
      if (result.status === 'expired') {
        res.status(400).json({ error: 'Verification code has expired. Request a new code.' });
        return;
      }
      if (result.status === 'locked') {
        res.status(429).json({
          error: 'Too many incorrect attempts. This code has been locked—request a new code.',
        });
        return;
      }
      if (result.status === 'invalid') {
        const suffix =
          typeof result.remainingAttempts === 'number'
            ? ` (${result.remainingAttempts} attempt${result.remainingAttempts === 1 ? '' : 's'} left).`
            : '.';
        res.status(400).json({ error: `Invalid verification code${suffix}` });
        return;
      }

      const [activated] = await db
        .update(users)
        .set({ emailVerified: true })
        .where(eq(users.id, found.id))
        .returning();

      const publicUser = toPublicUser(activated!);
      const token = signAuthToken({
        sub: publicUser.id,
        email: publicUser.email,
        name: publicUser.name,
        role: publicUser.role,
        tv: activated!.tokenVersion,
      });

      res.json({ token, user: publicUser });
    } catch (err) {
      console.error('OTP verification failed:', err);
      res.status(500).json({ error: 'Failed to verify email code.' });
    }
  });

  app.post('/api/auth/resend-signup-otp', async (req, res) => {
    const parsed = resendOtpSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Enter a valid email address.',
      });
      return;
    }

    const email = parsed.data.email.toLowerCase();
    const rate = otpSendRateLimiter.check(`otp-send:${clientIp(req)}:${email}`);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(Math.ceil(rate.retryAfterMs / 1000)));
      res.status(429).json({
        error: 'Too many verification code requests. Please try again later.',
        retryAfterMs: rate.retryAfterMs,
      });
      return;
    }

    try {
      const db = getDb();
      const [found] = await db
        .select({ id: users.id, emailVerified: users.emailVerified })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);

      if (!found || found.emailVerified) {
        const provider = getEmailProviderConfig();
        res.json({
          emailConfigured: provider.configured,
          cooldownSeconds: 60,
          message:
            'If this email has a pending signup, a new verification code has been requested.',
        });
        return;
      }

      const issued = await issueOtpRecord(email, 'signup_verify');
      if (!issued.ok) {
        const waitSeconds = Math.max(1, Math.ceil(issued.retryAfterMs / 1000));
        res.setHeader('Retry-After', String(waitSeconds));
        res.status(429).json({
          error: `Please wait ${waitSeconds}s before requesting another code.`,
          retryAfterMs: issued.retryAfterMs,
        });
        return;
      }

      const emailResult = await sendOtpEmail({
        to: email,
        purpose: 'signup_verify',
        otp: issued.otp,
        expiresMinutes: OTP_TTL_MINUTES,
      });

      const message = emailResult.delivered
        ? 'A new 6-digit verification code has been sent to your email.'
        : emailResult.configured
          ? emailResult.error || 'Could not deliver the verification email right now.'
          : 'Email delivery is not configured yet. Please configure RESEND_API_KEY and EMAIL_FROM on the server.';

      res.json({
        emailSent: emailResult.delivered,
        emailConfigured: emailResult.configured,
        ...(emailResult.delivered
          ? {}
          : {
              emailError: emailResult.error ?? message,
              emailErrorCode: emailResult.code ?? 'provider_error',
            }),
        expiresInSeconds: Math.floor(OTP_TTL_MS / 1000),
        cooldownSeconds: issued.cooldownSeconds,
        message,
      });
    } catch (err) {
      console.error('Resend OTP failed:', err);
      res.status(500).json({ error: 'Failed to resend verification code.' });
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid login credentials.',
      });
      return;
    }

    const email = parsed.data.email.toLowerCase();
    const { password } = parsed.data;
    const rate = loginRateLimiter.check(`login:${clientIp(req)}:${email}`);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(Math.ceil(rate.retryAfterMs / 1000)));
      res.status(429).json({
        error: 'Too many sign-in attempts. Please try again later.',
        retryAfterMs: rate.retryAfterMs,
      });
      return;
    }

    try {
      const db = getDb();
      const [found] = await db
        .select()
        .from(users)
        .where(eq(users.email, email))
        .limit(1);

      if (!found) {
        res.status(401).json({ error: 'Invalid email or password.' });
        return;
      }

      const valid = await verifyPassword(password, found.passwordHash);
      if (!valid) {
        res.status(401).json({ error: 'Invalid email or password.' });
        return;
      }

      if (!found.emailVerified) {
        res.status(403).json({
          error: 'Please verify your email address with the 6-digit code before signing in.',
          verificationRequired: true,
          email: found.email,
        });
        return;
      }

      const publicUser = toPublicUser(found);
      const token = signAuthToken({
        sub: publicUser.id,
        email: publicUser.email,
        name: publicUser.name,
        role: publicUser.role,
        tv: found.tokenVersion,
      });

      res.json({ token, user: publicUser });
    } catch (err) {
      console.error('Login failed:', err);
      res.status(500).json({ error: 'Failed to sign in.' });
    }
  });

  app.post('/api/auth/change-password', requireAuth, async (req: AuthenticatedRequest, res) => {
    const parsed = changePasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid password change request.',
      });
      return;
    }

    try {
      const db = getDb();
      const [found] = await db
        .select()
        .from(users)
        .where(eq(users.id, req.user!.sub))
        .limit(1);

      if (!found) {
        res.status(401).json({ error: 'User account not found.' });
        return;
      }

      const currentOk = await verifyPassword(parsed.data.currentPassword, found.passwordHash);
      if (!currentOk) {
        res.status(400).json({ error: 'Current password is incorrect.' });
        return;
      }

      const newHash = await hashPassword(parsed.data.newPassword);
      const [updated] = await db
        .update(users)
        .set({
          passwordHash: newHash,
          tokenVersion: sql`${users.tokenVersion} + 1`,
        })
        .where(eq(users.id, found.id))
        .returning();

      const publicUser = toPublicUser(updated!);
      const token = signAuthToken({
        sub: publicUser.id,
        email: publicUser.email,
        name: publicUser.name,
        role: publicUser.role,
        tv: updated!.tokenVersion,
      });

      res.json({
        message: 'Password updated successfully. All other active sessions have been signed out.',
        token,
        user: publicUser,
      });
    } catch (err) {
      console.error('Change password failed:', err);
      res.status(500).json({ error: 'Failed to update password.' });
    }
  });

  app.post('/api/auth/forgot-password', async (req, res) => {
    const parsed = forgotPasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Enter a valid email address.',
      });
      return;
    }

    const email = parsed.data.email.toLowerCase();
    const rate = passwordResetRateLimiter.check(`reset-req:${clientIp(req)}:${email}`);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(Math.ceil(rate.retryAfterMs / 1000)));
      res.status(429).json({
        error: 'Too many password reset requests. Please try again later.',
        retryAfterMs: rate.retryAfterMs,
      });
      return;
    }

    const provider = getEmailProviderConfig();
    const genericMessage = provider.configured
      ? 'If an account exists for that email, a 6-digit password reset code will arrive shortly.'
      : 'Password reset requires email delivery. Please configure RESEND_API_KEY and EMAIL_FROM on the server.';

    try {
      const db = getDb();
      const [found] = await db
        .select({ id: users.id, emailVerified: users.emailVerified })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);

      // Never swallow email delivery failures while keeping non-existent accounts generic
      let emailSent: boolean | undefined;
      let emailError: string | undefined;
      let emailErrorCode: string | undefined;

      if (found?.emailVerified) {
        const issued = await issueOtpRecord(email, 'password_reset');
        if (issued.ok) {
          const emailResult = await sendOtpEmail({
            to: email,
            purpose: 'password_reset',
            otp: issued.otp,
            expiresMinutes: OTP_TTL_MINUTES,
          });
          emailSent = emailResult.delivered;
          if (!emailResult.delivered) {
            emailError = emailResult.error ?? 'Failed to deliver the password reset email.';
            emailErrorCode = emailResult.code ?? 'provider_error';
          }
        }
      }

      res.json({
        message: emailError ?? genericMessage,
        emailConfigured: provider.configured,
        ...(typeof emailSent === 'boolean' ? { emailSent } : {}),
        ...(emailError ? { emailError, emailErrorCode } : {}),
        expiresInSeconds: Math.floor(OTP_TTL_MS / 1000),
        cooldownSeconds: 60,
      });
    } catch (err) {
      console.error('Forgot password request failed:', err);
      res.status(500).json({ error: 'Unable to process password reset request.' });
    }
  });

  app.post('/api/auth/verify-reset-otp', async (req, res) => {
    const parsed = verifyOtpSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid verification request.',
      });
      return;
    }

    const email = parsed.data.email.toLowerCase();
    const rate = otpVerifyRateLimiter.check(`reset-verify:${clientIp(req)}:${email}`);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(Math.ceil(rate.retryAfterMs / 1000)));
      res.status(429).json({
        error: 'Too many verification attempts. Please wait and try again.',
        retryAfterMs: rate.retryAfterMs,
      });
      return;
    }

    try {
      const db = getDb();
      const [found] = await db
        .select({ id: users.id, emailVerified: users.emailVerified })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);

      if (!found?.emailVerified) {
        res.status(400).json({ error: 'Invalid or expired verification code.' });
        return;
      }

      const result = await verifyAndConsumeOtp(email, 'password_reset', parsed.data.otp);
      if (result.status === 'expired') {
        res.status(400).json({ error: 'Verification code has expired. Request a new code.' });
        return;
      }
      if (result.status === 'locked') {
        res.status(429).json({
          error: 'Too many incorrect attempts. This code has been locked—request a new code.',
        });
        return;
      }
      if (result.status === 'invalid') {
        const suffix =
          typeof result.remainingAttempts === 'number'
            ? ` (${result.remainingAttempts} attempt${result.remainingAttempts === 1 ? '' : 's'} left).`
            : '.';
        res.status(400).json({ error: `Invalid verification code${suffix}` });
        return;
      }

      const { resetToken } = await createPasswordResetToken(found.id);
      res.json({
        resetToken,
        expiresInSeconds: Math.floor(RESET_TOKEN_TTL_MS / 1000),
      });
    } catch (err) {
      console.error('Reset OTP verification failed:', err);
      res.status(500).json({ error: 'Failed to verify reset code.' });
    }
  });

  app.post('/api/auth/reset-password', async (req, res) => {
    const parsed = resetPasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid password reset request.',
      });
      return;
    }

    const rate = passwordResetRateLimiter.check(`reset-apply:${clientIp(req)}`);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(Math.ceil(rate.retryAfterMs / 1000)));
      res.status(429).json({
        error: 'Too many password reset attempts. Please try again later.',
        retryAfterMs: rate.retryAfterMs,
      });
      return;
    }

    try {
      const userId = await consumePasswordResetToken(parsed.data.resetToken);
      if (!userId) {
        res.status(400).json({
          error: 'Reset authorization is invalid, expired, or already used. Please verify a new code.',
        });
        return;
      }

      const db = getDb();
      const newHash = await hashPassword(parsed.data.newPassword);
      const [updated] = await db
        .update(users)
        .set({
          passwordHash: newHash,
          tokenVersion: sql`${users.tokenVersion} + 1`,
        })
        .where(eq(users.id, userId))
        .returning({ id: users.id });

      if (!updated) {
        res.status(400).json({ error: 'Unable to reset password for this account.' });
        return;
      }

      res.json({
        message: 'Your password has been reset. Please sign in with your new password.',
      });
    } catch (err) {
      console.error('Reset password failed:', err);
      res.status(500).json({ error: 'Failed to reset password.' });
    }
  });

  // --- GOOGLE OAUTH / OPENID CONNECT ---
  const OAUTH_STATE_COOKIE_OPTIONS = {
    httpOnly: true,
    secure: true,
    sameSite: 'none' as const,
    path: '/auth/callback',
  };

  const GOOGLE_HANDOFF_COOKIE_OPTIONS = {
    httpOnly: true,
    secure: true,
    sameSite: 'none' as const,
    path: '/api/auth/google/session',
  };

  app.get('/api/auth/google/status', (_req, res) => {
    const config = getGoogleOAuthConfig();
    res.json({
      configured: config.configured,
      redirectUri: config.redirectUri,
    });
  });

  app.get('/api/auth/google/url', async (req, res) => {
    const rate = oauthRateLimiter.check(`oauth-url:${clientIp(req)}`);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(Math.ceil(rate.retryAfterMs / 1000)));
      res.status(429).json({
        error: 'Too many Google sign-in requests. Please wait a moment.',
        retryAfterMs: rate.retryAfterMs,
      });
      return;
    }

    const config = getGoogleOAuthConfig();
    if (!config.configured) {
      res.status(503).json({
        error:
          'Google sign-in is not configured yet. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in Settings > Secrets.',
      });
      return;
    }

    try {
      const { url, stateNonceCookie } = await createGoogleAuthorizationUrl();
      res.cookie(OAUTH_STATE_COOKIE_NAME, stateNonceCookie, {
        ...OAUTH_STATE_COOKIE_OPTIONS,
        maxAge: 10 * 60 * 1000,
      });
      res.json({ url });
    } catch (err) {
      console.error('[oauth] Failed to build Google authorization URL:', err);
      res.status(500).json({ error: 'Unable to start Google sign-in right now.' });
    }
  });

  app.get(['/auth/callback', '/auth/callback/'], async (req, res) => {
    const error = typeof req.query.error === 'string' ? req.query.error : undefined;
    const code = typeof req.query.code === 'string' ? req.query.code : undefined;
    const state = typeof req.query.state === 'string' ? req.query.state : undefined;
    const cookies = parseCookies(req.headers.cookie);
    const stateNonce = cookies[OAUTH_STATE_COOKIE_NAME];

    res.clearCookie(OAUTH_STATE_COOKIE_NAME, OAUTH_STATE_COOKIE_OPTIONS);

    if (error) {
      const safeError =
        error === 'access_denied'
          ? 'Google sign-in was cancelled.'
          : 'Google sign-in was declined or failed.';
      res.status(400).type('html').send(renderOAuthCallbackHtml(false, safeError));
      return;
    }

    const pending = await consumeGoogleOAuthState(state, stateNonce);
    if (!code || !pending) {
      res
        .status(400)
        .type('html')
        .send(renderOAuthCallbackHtml(false, 'Invalid or expired Google sign-in session.'));
      return;
    }

    try {
      const { idToken } = await exchangeGoogleAuthCode({
        code,
        codeVerifier: pending.codeVerifier,
        redirectUri: getGoogleRedirectUri(),
      });

      const identity = await verifyGoogleIdToken({
        idToken,
        expectedNonce: pending.oidcNonce,
      });

      const userRow = await findOrCreateGoogleUser(identity);
      const publicUser = toPublicUser(userRow);
      const token = signAuthToken({
        sub: publicUser.id,
        email: publicUser.email,
        name: publicUser.name,
        role: publicUser.role,
        tv: userRow.tokenVersion,
      });

      const handoffId = await createHandoffSession(token, publicUser);
      res.cookie(GOOGLE_HANDOFF_COOKIE_NAME, handoffId, {
        ...GOOGLE_HANDOFF_COOKIE_OPTIONS,
        maxAge: 2 * 60 * 1000,
      });
      res.status(200).type('html').send(renderOAuthCallbackHtml(true));
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Authentication failed.';
      console.error('[oauth] Google callback failed:', detail);
      // Never return 502/503/504 from /auth/callback (Nginx intercepts them with warmup.html)
      const userSafeMessage = detail.toLowerCase().includes('different google account')
        ? 'This email is already linked to a different Google account.'
        : detail.toLowerCase().includes('must be verified')
          ? 'Your Google email address must be verified before signing in.'
          : 'Unable to complete Google sign-in. Please try again.';
      res.status(400).type('html').send(renderOAuthCallbackHtml(false, userSafeMessage));
    }
  });

  app.post('/api/auth/google/session', async (req, res) => {
    const rate = oauthRateLimiter.check(`oauth-session:${clientIp(req)}`);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(Math.ceil(rate.retryAfterMs / 1000)));
      res.status(429).json({
        error: 'Too many session exchange attempts. Please wait a moment.',
        retryAfterMs: rate.retryAfterMs,
      });
      return;
    }

    // Defense against CSRF on SameSite=None cookie mutations
    if (!isAllowedRequestOrigin(req.headers.origin)) {
      res.status(403).json({ error: 'Forbidden origin.' });
      return;
    }

    const cookies = parseCookies(req.headers.cookie);
    const handoffId = cookies[GOOGLE_HANDOFF_COOKIE_NAME];
    res.clearCookie(GOOGLE_HANDOFF_COOKIE_NAME, GOOGLE_HANDOFF_COOKIE_OPTIONS);

    let session: Awaited<ReturnType<typeof consumeHandoffSession>>;
    try {
      session = await consumeHandoffSession(handoffId);
    } catch {
      console.error('[oauth] Session handoff database lookup failed.');
      res.status(500).json({ error: 'Unable to complete Google sign-in. Please try again.' });
      return;
    }
    if (!session) {
      res.status(401).json({ error: 'No pending Google sign-in session found.' });
      return;
    }

    res.json({ token: session.token, user: session.user });
  });

  app.post('/api/auth/firebase-session', async (req, res) => {
    const rate = firebaseSessionRateLimiter.check(`fb-session:${clientIp(req)}`);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(Math.ceil(rate.retryAfterMs / 1000)));
      res.status(429).json({
        error: 'Too many authentication attempts. Please try again later.',
        retryAfterMs: rate.retryAfterMs,
      });
      return;
    }

    const idToken = typeof req.body?.idToken === 'string' ? req.body.idToken.trim() : '';
    if (!idToken) {
      res.status(400).json({ error: 'Missing or invalid Firebase ID token.' });
      return;
    }

    try {
      const decoded = await verifyFirebaseIdToken(idToken);
      if (!decoded.email) {
        res.status(400).json({ error: 'Firebase identity is missing an email address.' });
        return;
      }

      if (!decoded.email_verified) {
        res.status(403).json({
          error:
            'Your email address is not verified yet. Please check your inbox for the verification link.',
          emailVerified: false,
          email: decoded.email,
        });
        return;
      }

      const userRow = await findOrCreateFirebaseUser(decoded);
      const publicUser = toPublicUser(userRow);
      const token = signAuthToken({
        sub: publicUser.id,
        email: publicUser.email,
        name: publicUser.name,
        role: publicUser.role,
        tv: userRow.tokenVersion,
      });

      res.json({ token, user: publicUser });
    } catch (err) {
      console.error('[firebase] Session exchange failed:', err instanceof Error ? err.message : err);
      res.status(401).json({ error: 'Firebase ID token is invalid or expired.' });
    }
  });

  app.get('/api/auth/me', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const db = getDb();
      const [found] = await db
        .select()
        .from(users)
        .where(eq(users.id, req.user!.sub))
        .limit(1);
      if (!found) {
        res.status(401).json({ error: 'User account not found.' });
        return;
      }
      res.json({ user: toPublicUser(found) });
    } catch (err) {
      console.error('Session lookup failed:', err);
      res.status(500).json({ error: 'Failed to load profile.' });
    }
  });

  // --- CRICKET DATA SYNC & STATUS ---
  app.get('/api/cricket/status', async (_req, res) => {
    try {
      const status = await getCricketSyncStatus();
      res.json(status);
    } catch (err) {
      console.error('Failed to read cricket sync status:', err);
      res.status(500).json({ error: 'Failed to load cricket data status.' });
    }
  });

  app.post('/api/cricket/sync', async (req, res) => {
    const rate = syncRateLimiter.check(`cricket-sync:${clientIp(req)}`);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(Math.ceil(rate.retryAfterMs / 1000)));
      res.status(429).json({
        error: 'Too many sync requests. Please wait before refreshing again.',
        retryAfterMs: rate.retryAfterMs,
      });
      return;
    }

    try {
      // Only DB-verified admins with non-revoked sessions can bypass TTL cache with force=true
      let allowForce = false;
      if (req.body?.force === true) {
        const authResult = await authenticateRequestFromDb(req);
        if (!authResult.ok) {
          res.status(authResult.status).json({ error: authResult.error });
          return;
        }
        if (authResult.user.role !== 'admin') {
          res.status(403).json({ error: 'Admin role required to force a cricket data sync.' });
          return;
        }
        allowForce = true;
      }
      const result = await syncMatchesFromProvider({ force: allowForce, includeSchedule: true });
      const status = await getCricketSyncStatus();
      res.json({ ...result, status });
    } catch (err) {
      console.error('Cricket data sync failed:', err);
      res.status(500).json({ error: 'Failed to sync cricket data.' });
    }
  });

  // --- MATCHES ---
  app.get('/api/matches', async (_req, res) => {
    try {
      const list = await getMatchesList();
      res.json({ matches: list });
    } catch (err) {
      console.error('Failed to list matches:', err);
      res.status(500).json({ error: 'Failed to load matches.' });
    }
  });

  app.get('/api/matches/:id', async (req, res) => {
    try {
      await syncMatchScorecardAndSquad(req.params.id);
      const detail = await getMatchDetail(req.params.id);
      if (!detail) {
        res.status(404).json({ error: 'Match not found.' });
        return;
      }
      res.json({ match: detail });
    } catch (err) {
      console.error('Failed to load match:', err);
      res.status(500).json({ error: 'Failed to load match details.' });
    }
  });

  app.get('/api/matches/:id/balls', async (req, res) => {
    const rawSince = typeof req.query.since === 'string' ? req.query.since : '0';
    const sinceSeq = Number.parseInt(rawSince, 10);
    const safeSince = Number.isFinite(sinceSeq) && sinceSeq >= 0 ? sinceSeq : 0;

    const rawLimit = typeof req.query.limit === 'string' ? req.query.limit : '100';
    const parsedLimit = Number.parseInt(rawLimit, 10);
    const safeLimit = Number.isFinite(parsedLimit)
      ? Math.min(300, Math.max(1, parsedLimit))
      : 100;

    const rawCycle = typeof req.query.cycle === 'string' ? req.query.cycle : '';
    const parsedCycle = rawCycle ? Number.parseInt(rawCycle, 10) : NaN;
    const safeCycle = Number.isInteger(parsedCycle) && parsedCycle > 0 ? parsedCycle : undefined;

    try {
      const fetched = await getBallsSince(req.params.id, safeSince, safeLimit + 1, safeCycle);
      const hasMore = fetched.length > safeLimit;
      const ballList = hasMore ? fetched.slice(0, safeLimit) : fetched;
      res.json({ balls: ballList, hasMore });
    } catch (err) {
      console.error('Failed to load balls:', err);
      res.status(500).json({ error: 'Failed to load ball feed.' });
    }
  });

  // --- PREDICTIONS & LEADERBOARD ---
  app.get('/api/matches/:id/predictions', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const list = await getUserPredictions(req.params.id, req.user!.sub);
      res.json({ predictions: list });
    } catch (err) {
      console.error('Failed to load user predictions:', err);
      res.status(500).json({ error: 'Failed to load predictions.' });
    }
  });

  app.post('/api/matches/:id/predictions', requireAuth, async (req: AuthenticatedRequest, res) => {
    const parsed = predictionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid prediction payload.',
      });
      return;
    }

    try {
      const prediction = await placePrediction(
        req.params.id,
        { id: req.user!.sub, name: req.user!.name },
        parsed.data,
      );
      res.status(201).json({ prediction });
    } catch (err) {
      if (err instanceof DomainError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      const pgErr = err as { code?: string; cause?: { code?: string } };
      if ((pgErr.code || pgErr.cause?.code) === '23505') {
        res.status(409).json({ error: 'You already placed a prediction for this over.' });
        return;
      }
      console.error('Prediction failed:', err);
      res.status(500).json({ error: 'Failed to save prediction.' });
    }
  });

  app.get('/api/matches/:id/leaderboard', async (req, res) => {
    try {
      const leaderboard = await getLeaderboard(req.params.id);
      res.json({ leaderboard });
    } catch (err) {
      console.error('Failed to load leaderboard:', err);
      res.status(500).json({ error: 'Failed to load leaderboard.' });
    }
  });

  // --- FAN CHAT ---
  app.get('/api/matches/:id/chat', async (req, res) => {
    try {
      const messages = await getChatMessages(req.params.id, 80);
      res.json({ messages });
    } catch (err) {
      console.error('Failed to load chat:', err);
      res.status(500).json({ error: 'Failed to load fan chat.' });
    }
  });

  app.post('/api/matches/:id/chat', requireAuth, async (req: AuthenticatedRequest, res) => {
    const parsed = chatSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid chat message.',
      });
      return;
    }

    const rate = chatRateLimiter.check(`chat:${req.user!.sub}`);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(Math.ceil(rate.retryAfterMs / 1000)));
      res.status(429).json({
        error: 'Rate limit reached: maximum 5 messages per 10 seconds.',
        retryAfterMs: rate.retryAfterMs,
      });
      return;
    }

    const normalizedText = parsed.data.text.toLowerCase().replace(/\s+/g, ' ');
    const recentEntry = recentUserChat.get(req.user!.sub);
    const now = Date.now();
    if (recentEntry && recentEntry.text === normalizedText && now - recentEntry.at < 5_000) {
      res.status(429).json({
        error: 'Duplicate message sent too quickly. Please wait a few seconds.',
        retryAfterMs: 5_000 - (now - recentEntry.at),
      });
      return;
    }
    if (recentUserChat.size > 1000) {
      recentUserChat.clear();
    }
    recentUserChat.set(req.user!.sub, { text: normalizedText, at: now });

    try {
      const moderation = await moderateChatMessage(parsed.data.text);
      if (!moderation.allowed) {
        res.status(422).json({
          error: moderation.reason ?? 'Message rejected by moderation policy.',
        });
        return;
      }

      const saved = await saveChatMessage(
        req.params.id,
        { id: req.user!.sub, name: req.user!.name, role: req.user!.role },
        parsed.data.text,
      );

      options.onChatMessage?.(req.params.id, saved);
      res.status(201).json({ message: saved });
    } catch (err) {
      if (err instanceof DomainError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Chat post failed:', err);
      res.status(500).json({ error: 'Failed to post chat message.' });
    }
  });

  // --- ASK THE MATCH ---
  app.post('/api/matches/:id/ask', async (req, res) => {
    const rate = askRateLimiter.check(`ask:${clientIp(req)}`);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(Math.ceil(rate.retryAfterMs / 1000)));
      res.status(429).json({
        error: 'Too many match questions. Please wait a moment before asking again.',
        retryAfterMs: rate.retryAfterMs,
      });
      return;
    }

    const parsed = askSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid question.',
      });
      return;
    }

    try {
      const facts = await buildMatchFacts(req.params.id);
      if (!facts) {
        res.status(404).json({ error: 'Match not found.' });
        return;
      }

      const result = await answerMatchQuestion(parsed.data.question, facts);
      res.json({ answer: result.answer, refused: result.refused });
    } catch (err) {
      console.error('Ask the Match failed:', err);
      res.status(500).json({ error: 'Unable to answer question right now.' });
    }
  });

  // --- WICKET WEB PUSH SUBSCRIPTIONS ---
  app.get('/api/push/config', (_req, res) => {
    res.json(getVapidPublicConfig());
  });

  app.get('/api/push/status', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const status = await getUserPushStatus(req.user!.sub);
      res.json(status);
    } catch (err) {
      console.error('Push status lookup failed:', err);
      res.status(500).json({ error: 'Failed to load notification status.' });
    }
  });

  app.post('/api/push/subscribe', requireAuth, async (req: AuthenticatedRequest, res) => {
    const parsed = pushSubscriptionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid push subscription payload.',
      });
      return;
    }

    try {
      const ua = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null;
      const saved = await savePushSubscription(req.user!.sub, parsed.data, ua);
      res.status(201).json({ subscribed: true, endpoint: saved.endpoint });
    } catch (err) {
      console.error('Push subscribe failed:', err);
      res.status(500).json({ error: 'Failed to save push subscription.' });
    }
  });

  app.post('/api/push/unsubscribe', requireAuth, async (req: AuthenticatedRequest, res) => {
    const endpoint =
      typeof req.body?.endpoint === 'string' && req.body.endpoint.trim().length > 0
        ? req.body.endpoint.trim()
        : undefined;
    try {
      const removedCount = await removePushSubscription(req.user!.sub, endpoint);
      res.json({ subscribed: false, removedCount });
    } catch (err) {
      console.error('Push unsubscribe failed:', err);
      res.status(500).json({ error: 'Failed to remove push subscription.' });
    }
  });

  // --- ADMIN SIMULATION (disabled in production unless ENABLE_DEMO_SIMULATOR=true) ---
  app.post('/api/matches/:id/simulate', requireAdmin, async (req, res) => {
    if (!isDemoSimulatorEnabled()) {
      res.status(403).json({
        error:
          'Match simulation is disabled in production. Only verified CricketData feed updates are displayed.',
      });
      return;
    }
    try {
      const simulated = await simulateNextBall(req.params.id);
      res.json(simulated);
    } catch (err) {
      if (err instanceof DomainError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Admin simulate failed:', err);
      const rawMessage = err instanceof Error ? err.message : '';
      if (rawMessage.toLowerCase().includes('not found')) {
        res.status(404).json({ error: 'Match not found.' });
        return;
      }
      res.status(500).json({ error: 'Failed to simulate delivery.' });
    }
  });

  return app;
}
