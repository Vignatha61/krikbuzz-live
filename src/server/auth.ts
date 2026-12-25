import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Request, Response, NextFunction } from 'express';
import { getDb } from '../db/index.ts';
import { users } from '../db/schema.ts';
import { validatePasswordStrength } from '../shared/password.ts';
import type { UserRole } from '../shared/types.ts';

const MIN_AUTH_SECRET_LENGTH = 16;
const EPHEMERAL_JWT_SECRET = crypto.randomBytes(32).toString('hex');

export function assertProductionAuthSecrets(env: NodeJS.ProcessEnv = process.env): void {
  if (env.NODE_ENV !== 'production') {
    return;
  }

  const invalid: string[] = [];
  const jwtSecret = env.JWT_SECRET?.trim() ?? '';
  const otpSecret = env.OTP_SECRET?.trim() ?? '';

  if (jwtSecret.length < MIN_AUTH_SECRET_LENGTH) {
    invalid.push('JWT_SECRET');
  }
  if (otpSecret.length < MIN_AUTH_SECRET_LENGTH) {
    invalid.push('OTP_SECRET');
  }

  if (invalid.length > 0) {
    throw new Error(
      `Invalid production configuration: ${invalid.join(', ')} must be set and at least ${MIN_AUTH_SECRET_LENGTH} characters long.`,
    );
  }
}

function getJwtSecret(): string {
  const configured = process.env.JWT_SECRET?.trim();
  if (configured && configured.length >= MIN_AUTH_SECRET_LENGTH) {
    return configured;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      `Invalid production configuration: JWT_SECRET must be set and at least ${MIN_AUTH_SECRET_LENGTH} characters long.`,
    );
  }
  return EPHEMERAL_JWT_SECRET;
}

export interface JwtPayload {
  sub: string;
  email: string;
  name: string;
  role: UserRole;
  tv: number;
}

export interface AuthenticatedRequest extends Request {
  user?: JwtPayload;
}

const strongPasswordSchema = z.string().superRefine((value, ctx) => {
  const check = validatePasswordStrength(value);
  if (!check.valid) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: check.error ?? 'Password does not meet security requirements.',
    });
  }
});

export const signupSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.').max(160),
  password: strongPasswordSchema,
  name: z
    .string()
    .trim()
    .min(2, 'Name must be at least 2 characters.')
    .max(60, 'Name must be 60 characters or fewer.')
    .refine(
      (v) => !/[\u0000-\u001F\u007F]/.test(v),
      'Name contains invalid control characters.',
    ),
});

export const loginSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.').max(160),
  password: z.string().min(1, 'Password is required.').max(128),
});

export const verifyOtpSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.').max(160),
  otp: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Enter the 6-digit verification code.'),
});

export const resendOtpSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.').max(160),
});

export const forgotPasswordSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.').max(160),
});

export const resetPasswordSchema = z
  .object({
    resetToken: z.string().trim().min(20, 'Invalid or missing reset authorization.').max(256),
    newPassword: strongPasswordSchema,
    confirmPassword: z.string().min(1, 'Please confirm your new password.').max(128),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: 'New password and confirmation do not match.',
    path: ['confirmPassword'],
  });

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Current password is required.').max(128),
    newPassword: strongPasswordSchema,
    confirmPassword: z.string().min(1, 'Please confirm your new password.').max(128),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: 'New password and confirmation do not match.',
    path: ['confirmPassword'],
  })
  .refine((data) => data.newPassword !== data.currentPassword, {
    message: 'New password must be different from your current password.',
    path: ['newPassword'],
  });

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 10);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export function signAuthToken(payload: JwtPayload): string {
  return jwt.sign(payload, getJwtSecret(), {
    expiresIn: '7d',
    algorithm: 'HS256',
  });
}

export function verifyAuthToken(token: string): JwtPayload | null {
  try {
    const decoded = jwt.verify(token, getJwtSecret(), {
      algorithms: ['HS256'],
    }) as Partial<JwtPayload>;
    if (
      typeof decoded.sub !== 'string' ||
      typeof decoded.email !== 'string' ||
      typeof decoded.name !== 'string' ||
      (decoded.role !== 'fan' && decoded.role !== 'admin') ||
      typeof decoded.tv !== 'number' ||
      !Number.isInteger(decoded.tv) ||
      decoded.tv < 0
    ) {
      return null;
    }
    return {
      sub: decoded.sub,
      email: decoded.email,
      name: decoded.name,
      role: decoded.role,
      tv: decoded.tv,
    };
  } catch {
    return null;
  }
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return null;
  }
  const token = header.slice('Bearer '.length).trim();
  return token.length > 0 ? token : null;
}

export type AuthCheckResult =
  | { ok: true; user: JwtPayload }
  | { ok: false; status: number; error: string };

export async function authenticateRequestFromDb(req: Request): Promise<AuthCheckResult> {
  const token = extractBearerToken(req);
  if (!token) {
    return { ok: false, status: 401, error: 'Authentication required. Sign in to continue.' };
  }
  const payload = verifyAuthToken(token);
  if (!payload) {
    return { ok: false, status: 401, error: 'Invalid or expired session token.' };
  }

  try {
    const db = getDb();
    const [account] = await db
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        role: users.role,
        emailVerified: users.emailVerified,
        tokenVersion: users.tokenVersion,
      })
      .from(users)
      .where(eq(users.id, payload.sub))
      .limit(1);

    if (!account) {
      return { ok: false, status: 401, error: 'User account not found.' };
    }
    if (!account.emailVerified) {
      return { ok: false, status: 403, error: 'Please verify your email address before signing in.' };
    }
    if (account.tokenVersion !== payload.tv) {
      return { ok: false, status: 401, error: 'Session invalidated. Please sign in again.' };
    }

    return {
      ok: true,
      user: {
        sub: account.id,
        email: account.email,
        name: account.name,
        role: account.role,
        tv: account.tokenVersion,
      },
    };
  } catch (err) {
    console.error('Auth verification error:', err);
    return { ok: false, status: 500, error: 'Authentication check failed.' };
  }
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const result = await authenticateRequestFromDb(req);
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  req.user = result.user;
  next();
}

export function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  void requireAuth(req, res, () => {
    if (req.user?.role !== 'admin') {
      res.status(403).json({ error: 'Admin role required for this action.' });
      return;
    }
    next();
  });
}
