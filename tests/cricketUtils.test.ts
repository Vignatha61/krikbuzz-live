import { describe, expect, it } from 'vitest';
import {
  calculateEconomy,
  calculateRequiredRunRate,
  calculateRunRate,
  calculateStrikeRate,
  formatOvers,
  getOverPredictionState,
  runsToBucket,
  scorePrediction,
} from '../src/server/cricketUtils.ts';
import { SlidingWindowRateLimiter } from '../src/server/rateLimit.ts';

describe('cricketUtils', () => {
  it('formats overs accurately from legal ball count', () => {
    expect(formatOvers(0)).toBe('0.0');
    expect(formatOvers(1)).toBe('0.1');
    expect(formatOvers(5)).toBe('0.5');
    expect(formatOvers(6)).toBe('1.0');
    expect(formatOvers(119)).toBe('19.5');
    expect(formatOvers(120)).toBe('20.0');
  });

  it('calculates run rate, required run rate, strike rate, and economy', () => {
    expect(calculateRunRate(48, 36)).toBe('8.00');
    expect(calculateRunRate(0, 0)).toBe('0.00');
    expect(calculateRequiredRunRate(181, 90, 60, 20)).toBe('9.10');
    expect(calculateStrikeRate(30, 20)).toBe('150.0');
    expect(calculateEconomy(24, 18)).toBe('8.00');
  });

  it('maps runs to buckets and scores predictions (10 exact, 3 adjacent, 0 other)', () => {
    expect(runsToBucket(0)).toBe('0-5');
    expect(runsToBucket(5)).toBe('0-5');
    expect(runsToBucket(6)).toBe('6-10');
    expect(runsToBucket(10)).toBe('6-10');
    expect(runsToBucket(11)).toBe('11+');

    expect(scorePrediction('0-5', 3)).toBe(10);
    expect(scorePrediction('6-10', 8)).toBe(10);
    expect(scorePrediction('11+', 14)).toBe(10);

    expect(scorePrediction('0-5', 7)).toBe(3);
    expect(scorePrediction('6-10', 2)).toBe(3);
    expect(scorePrediction('6-10', 12)).toBe(3);
    expect(scorePrediction('11+', 9)).toBe(3);

    expect(scorePrediction('0-5', 15)).toBe(0);
    expect(scorePrediction('11+', 4)).toBe(0);
  });

  it('locks predictions once an over starts', () => {
    expect(getOverPredictionState(0, 20).nextPredictableOver).toBe(1);
    expect(getOverPredictionState(1, 20).nextPredictableOver).toBe(2);
    expect(getOverPredictionState(5, 20).nextPredictableOver).toBe(2);
    expect(getOverPredictionState(6, 20).nextPredictableOver).toBe(2);
    expect(getOverPredictionState(7, 20).nextPredictableOver).toBe(3);
    expect(getOverPredictionState(119, 20).canPredict).toBe(false);
  });
});

describe('SlidingWindowRateLimiter', () => {
  it('enforces 5 messages per 10 seconds per user', () => {
    const limiter = new SlidingWindowRateLimiter(5, 10_000);
    const t0 = 1_000_000;

    for (let i = 0; i < 5; i++) {
      expect(limiter.check('user-1', t0 + i * 200).allowed).toBe(true);
    }
    expect(limiter.check('user-1', t0 + 1500).allowed).toBe(false);
    // Different user is independent
    expect(limiter.check('user-2', t0 + 1500).allowed).toBe(true);
    // Window expires after 10s
    expect(limiter.check('user-1', t0 + 10_100).allowed).toBe(true);
  });
});
