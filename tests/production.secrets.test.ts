import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { assertProductionAuthSecrets, signAuthToken, verifyAuthToken } from '../src/server/auth.ts';
import { hashOtpCode } from '../src/server/otpService.ts';

describe('production auth secret validation', () => {
  const originalEnv = {
    NODE_ENV: process.env.NODE_ENV,
    JWT_SECRET: process.env.JWT_SECRET,
    OTP_SECRET: process.env.OTP_SECRET,
  };

  afterEach(() => {
    if (originalEnv.NODE_ENV !== undefined) process.env.NODE_ENV = originalEnv.NODE_ENV;
    else delete process.env.NODE_ENV;
    if (originalEnv.JWT_SECRET !== undefined) process.env.JWT_SECRET = originalEnv.JWT_SECRET;
    else delete process.env.JWT_SECRET;
    if (originalEnv.OTP_SECRET !== undefined) process.env.OTP_SECRET = originalEnv.OTP_SECRET;
    else delete process.env.OTP_SECRET;
  });

  it('throws in production when JWT_SECRET or OTP_SECRET is missing', () => {
    expect(() => assertProductionAuthSecrets({ NODE_ENV: 'production' })).toThrow(/JWT_SECRET, OTP_SECRET/);
    expect(() =>
      assertProductionAuthSecrets({
        NODE_ENV: 'production',
        JWT_SECRET: 'valid-jwt-secret-1234',
      }),
    ).toThrow(/OTP_SECRET/);
    expect(() =>
      assertProductionAuthSecrets({
        NODE_ENV: 'production',
        OTP_SECRET: 'valid-otp-secret-1234',
      }),
    ).toThrow(/JWT_SECRET/);
  });

  it('throws in production when JWT_SECRET or OTP_SECRET is shorter than 16 characters without leaking values', () => {
    const shortJwt = 'short_jwt_val';
    const shortOtp = 'short_otp_val';

    let caughtMessage = '';
    try {
      assertProductionAuthSecrets({
        NODE_ENV: 'production',
        JWT_SECRET: shortJwt,
        OTP_SECRET: shortOtp,
      });
    } catch (err) {
      caughtMessage = err instanceof Error ? err.message : String(err);
    }

    expect(caughtMessage).toContain('JWT_SECRET');
    expect(caughtMessage).toContain('OTP_SECRET');
    expect(caughtMessage).not.toContain(shortJwt);
    expect(caughtMessage).not.toContain(shortOtp);
  });

  it('passes in production when both secrets are at least 16 characters and allows token/OTP operations', () => {
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = 'prod-jwt-secret-example-123456';
    process.env.OTP_SECRET = 'prod-otp-secret-example-654321';

    expect(() => assertProductionAuthSecrets()).not.toThrow();

    const token = signAuthToken({
      sub: 'user-1',
      email: 'fan@example.com',
      name: 'Fan User',
      role: 'fan',
      tv: 0,
    });
    expect(verifyAuthToken(token)?.sub).toBe('user-1');

    const hash = hashOtpCode('fan@example.com', 'signup_verify', '123456');
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('rejects runtime signing and OTP hashing in production if either secret is missing or short', () => {
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = 'too-short';
    process.env.OTP_SECRET = 'valid-otp-secret-123456';
    expect(() =>
      signAuthToken({ sub: 'u1', email: 'a@b.com', name: 'Test', role: 'fan', tv: 0 }),
    ).toThrow(/JWT_SECRET/);

    process.env.JWT_SECRET = 'valid-jwt-secret-123456';
    delete process.env.OTP_SECRET;
    expect(() => hashOtpCode('a@b.com', 'signup_verify', '123456')).toThrow(/OTP_SECRET/);
  });

  it('preserves ephemeral fallback behavior in development and test modes', () => {
    delete process.env.JWT_SECRET;
    delete process.env.OTP_SECRET;

    for (const mode of ['development', 'test']) {
      process.env.NODE_ENV = mode;
      expect(() => assertProductionAuthSecrets()).not.toThrow();
      const token = signAuthToken({
        sub: 'dev-user',
        email: 'dev@example.com',
        name: 'Dev User',
        role: 'fan',
        tv: 0,
      });
      expect(verifyAuthToken(token)?.sub).toBe('dev-user');
      expect(hashOtpCode('dev@example.com', 'signup_verify', '654321')).toMatch(/^[a-f0-9]{64}$/);
    }
  });

  it('fails server.ts startup before DB init or HTTP listen when production secrets are missing or short', () => {
    const shortSecret = 'not-long-enough';
    const result = spawnSync(
      process.execPath,
      ['node_modules/.bin/tsx', 'server.ts', '--port', '3999'],
      {
        env: {
          PATH: process.env.PATH ?? '',
          HOME: process.env.HOME ?? '',
          NODE_ENV: 'production',
          JWT_SECRET: shortSecret,
          OTP_SECRET: '',
          DATABASE_URL: '',
          PGLITE_DATA_DIR: 'memory://',
          ENABLE_DEMO_SIMULATOR: 'false',
        },
        encoding: 'utf8',
        timeout: 15_000,
      },
    );

    expect(result.status).not.toBe(0);
    const combined = `${result.stdout}\n${result.stderr}`;
    expect(combined).toContain('JWT_SECRET');
    expect(combined).toContain('OTP_SECRET');
    expect(combined).not.toContain(shortSecret);
    expect(combined).not.toContain('Server listening');
    expect(combined).not.toContain('Database ready');
  });
});
