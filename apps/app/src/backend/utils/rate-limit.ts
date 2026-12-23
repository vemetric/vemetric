/**
 * Simple in-memory rate limiter for email sending.
 * Uses a Map to track timestamps of last sent emails per key.
 * Cleanup of expired entries happens lazily on record.
 */
export function createRateLimiter(cooldownMs: number) {
  const timestamps = new Map<string, number>();
  let lastCleanup = Date.now();

  const cleanup = () => {
    const now = Date.now();
    // Only cleanup once per cooldown period to avoid overhead
    if (now - lastCleanup < cooldownMs) return;

    lastCleanup = now;
    timestamps.forEach((timestamp, key) => {
      if (now - timestamp >= cooldownMs) {
        timestamps.delete(key);
      }
    });
  };

  return {
    /**
     * Check how many milliseconds remain in the cooldown for the given key.
     * @returns remaining milliseconds, or 0 if allowed
     */
    getRemainingMs(key: string): number {
      const lastSent = timestamps.get(key);
      if (!lastSent) {
        return 0;
      }
      const remaining = cooldownMs - (Date.now() - lastSent);
      return remaining > 0 ? remaining : 0;
    },

    /**
     * Check if the action is allowed for the given key.
     * @returns true if allowed, false if rate limited
     */
    isAllowed(key: string): boolean {
      return this.getRemainingMs(key) === 0;
    },

    /**
     * Record that an action was performed for the given key.
     */
    record(key: string): void {
      timestamps.set(key, Date.now());
      cleanup();
    },

    /**
     * Clear any recorded timestamp for the given key (e.g. if sending failed).
     */
    reset(key: string): void {
      timestamps.delete(key);
    },

    /**
     * Check if allowed and record if so. Returns true if allowed.
     */
    tryAcquire(key: string): boolean {
      if (!this.isAllowed(key)) {
        return false;
      }
      this.record(key);
      return true;
    },
  };
}

// 1 minute cooldown for email verification resends
export const emailVerificationRateLimiter = createRateLimiter(60 * 1000);

// 5 minute cooldown for project deletion emails
export const projectDeletionRateLimiter = createRateLimiter(5 * 60 * 1000);
