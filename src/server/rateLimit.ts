export class SlidingWindowRateLimiter {
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly buckets = new Map<string, number[]>();

  constructor(maxRequests = 5, windowMs = 10_000) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
  }

  check(key: string, now = Date.now()): {
    allowed: boolean;
    remaining: number;
    retryAfterMs: number;
  } {
    const cutoff = now - this.windowMs;
    const timestamps = (this.buckets.get(key) ?? []).filter((ts) => ts > cutoff);

    if (timestamps.length >= this.maxRequests) {
      const oldest = timestamps[0] ?? now;
      const retryAfterMs = Math.max(100, this.windowMs - (now - oldest));
      this.buckets.set(key, timestamps);
      return {
        allowed: false,
        remaining: 0,
        retryAfterMs,
      };
    }

    timestamps.push(now);
    this.buckets.set(key, timestamps);

    // Opportunistic pruning when map grows large
    if (this.buckets.size > 500) {
      for (const [entryKey, list] of this.buckets.entries()) {
        const active = list.filter((ts) => ts > cutoff);
        if (active.length === 0) {
          this.buckets.delete(entryKey);
        } else {
          this.buckets.set(entryKey, active);
        }
      }
    }

    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - timestamps.length),
      retryAfterMs: 0,
    };
  }

  reset(): void {
    this.buckets.clear();
  }
}

export const chatRateLimiter = new SlidingWindowRateLimiter(5, 10_000);
export const otpSendRateLimiter = new SlidingWindowRateLimiter(5, 15 * 60_000);
export const otpVerifyRateLimiter = new SlidingWindowRateLimiter(10, 15 * 60_000);
export const passwordResetRateLimiter = new SlidingWindowRateLimiter(5, 15 * 60_000);
export const loginRateLimiter = new SlidingWindowRateLimiter(20, 15 * 60_000);
export const firebaseSessionRateLimiter = new SlidingWindowRateLimiter(30, 15 * 60_000);
export const oauthRateLimiter = new SlidingWindowRateLimiter(20, 15 * 60_000);
export const askRateLimiter = new SlidingWindowRateLimiter(15, 60_000);
export const syncRateLimiter = new SlidingWindowRateLimiter(6, 60_000);


// Polling is separate from sign-in starts; allow one attempt every five seconds.
export const oauthPollRateLimiter = new SlidingWindowRateLimiter(180, 15 * 60_000);
