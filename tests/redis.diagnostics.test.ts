import { describe, expect, it } from 'vitest';
import { diagnoseRedisEnvironment } from '../src/server/redisAdapter.ts';

describe('G1 — Safe Redis environment diagnostics', () => {
  it('reports MISSING when REDIS_URL is empty', async () => {
    const report = await diagnoseRedisEnvironment('');
    expect(report.urlPresent).toBe(false);
    expect(report.parsed).toBe(false);
    expect(report.authSucceeded).toBe(false);
    expect(report.pingSucceeded).toBe(false);
    expect(report.errorType).toBe('MISSING');
  });

  it('reports PARSE_ERROR for malformed URL without leaking raw input', async () => {
    const secret = 'super-secret-value-xyz';
    const report = await diagnoseRedisEnvironment(`not-a-valid-url-${secret}`);
    expect(report.urlPresent).toBe(true);
    expect(report.parsed).toBe(false);
    expect(report.errorType).toBe('PARSE_ERROR');
    expect(JSON.stringify(report)).not.toContain(secret);
  });

  it('reports UNSUPPORTED_PROTOCOL for non-redis schemes without leaking credentials or hosts', async () => {
    const secretToken = 'upstash-rest-secret-token-999';
    const host = 'secret-cluster.upstash.io';
    const report = await diagnoseRedisEnvironment(`https://default:${secretToken}@${host}/`);
    expect(report.urlPresent).toBe(true);
    expect(report.parsed).toBe(true);
    expect(report.protocol).toBe('https:');
    expect(report.protocolSupported).toBe(false);
    expect(report.errorType).toBe('UNSUPPORTED_PROTOCOL');
    expect(JSON.stringify(report)).not.toContain(secretToken);
    expect(JSON.stringify(report)).not.toContain(host);
  });

  it('returns sanitized error report when connecting to an unreachable local port', async () => {
    const secretPass = 'never-leak-password-42';
    const report = await diagnoseRedisEnvironment(
      `redis://default:${secretPass}@127.0.0.1:6399`,
      { timeoutMs: 800 },
    );
    expect(report.urlPresent).toBe(true);
    expect(report.parsed).toBe(true);
    expect(report.protocol).toBe('redis:');
    expect(report.protocolSupported).toBe(true);
    expect(report.authSucceeded).toBe(false);
    expect(report.pingSucceeded).toBe(false);
    expect(['CONNECTION_ERROR', 'TIMEOUT']).toContain(report.errorType);
    expect(JSON.stringify(report)).not.toContain(secretPass);
  });
});
