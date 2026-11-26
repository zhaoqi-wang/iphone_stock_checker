'use strict';

/**
 * Request budget + block cooldown helpers.
 *
 * The Apple endpoints respond with a non-standard HTTP 541 (plus occasional
 * 429/403) when they consider the client abusive. Polling must therefore be
 * both rate limited and able to enter an escalating cooldown.
 */

const DEFAULT_CAPACITY = 20;
const DEFAULT_REFILL_EVERY_MS = 60_000;

/**
 * Continuous-refill token bucket.
 *
 * Refills continuously at 1 token per `refillEveryMs`, capped at `capacity`.
 * Starting full keeps the first checks instant.
 */
class TokenBucket {
  constructor({
    capacity = DEFAULT_CAPACITY,
    refillEveryMs = DEFAULT_REFILL_EVERY_MS,
    now = Date.now(),
  } = {}) {
    if (!Number.isFinite(capacity) || capacity <= 0) {
      throw new TypeError('TokenBucket capacity must be a positive number');
    }
    if (!Number.isFinite(refillEveryMs) || refillEveryMs <= 0) {
      throw new TypeError('TokenBucket refillEveryMs must be a positive number');
    }

    this.capacity = capacity;
    this.refillEveryMs = refillEveryMs;
    this.refillPerMs = 1 / refillEveryMs;
    this.tokens = capacity;
    this.lastRefillAt = now;
  }

  /** Refill based on elapsed wall time, never exceeding capacity. */
  _refill(now) {
    if (!Number.isFinite(now)) return this.tokens;
    const elapsed = Math.max(0, now - this.lastRefillAt);
    if (elapsed > 0) {
      this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.refillPerMs);
      this.lastRefillAt = now;
    }
    return this.tokens;
  }

  /** Current (fractional) token count without consuming. */
  peek(now = Date.now()) {
    return this._refill(now);
  }

  /**
   * Consume `count` tokens if available.
   * @returns {boolean} true when tokens were consumed.
   */
  tryConsume(now = Date.now(), count = 1) {
    if (count > this.capacity) return false;
    this._refill(now);
    if (this.tokens + 1e-9 < count) return false;
    // Clamp so the +1e-9 tolerance can never leave a tiny negative balance that
    // getState()'s Math.floor would report as -1.
    this.tokens = Math.max(0, this.tokens - count);
    return true;
  }

  /** Milliseconds until `count` tokens are available (0 when available now). */
  reserveDelayMs(now = Date.now(), count = 1) {
    this._refill(now);
    if (this.tokens + 1e-9 >= count) return 0;
    const missing = count - this.tokens;
    return Math.ceil(missing / this.refillPerMs);
  }

  getState(now = Date.now()) {
    const tokens = this.peek(now);
    return {
      tokens: Math.floor(tokens),
      capacity: this.capacity,
      refillEverySec: Math.round(this.refillEveryMs / 1000),
    };
  }
}

const COOLDOWN_LADDER_MS = [5 * 60_000, 10 * 60_000, 20 * 60_000, 30 * 60_000];
const CONCURRENT_BLOCK_WINDOW_MS = 2_000;
const RESET_AFTER_IDLE_MS = 10 * 60_000;

/**
 * Escalating cooldown tracker.
 *
 * Ladder: 5m -> 10m -> 20m -> 30m. Concurrent block reports inside a 2s window
 * (e.g. a 541 followed by a 429 for the same logical request) do not escalate
 * the ladder twice. A clean success after the cooldown (or 10 minutes with no
 * blocks at all) resets the ladder to 0.
 */
class CooldownTracker {
  constructor({
    ladder = COOLDOWN_LADDER_MS,
    concurrentWindowMs = CONCURRENT_BLOCK_WINDOW_MS,
    resetAfterIdleMs = RESET_AFTER_IDLE_MS,
    now = Date.now(),
  } = {}) {
    this.ladder = ladder.slice();
    this.concurrentWindowMs = concurrentWindowMs;
    this.resetAfterIdleMs = resetAfterIdleMs;
    this.level = 0;
    this.cooldownUntil = 0;
    this.lastBlockAt = null;
    this.lastSuccessAt = 0;
    this.blockCount = 0;
    this.createdAt = now;
  }

  isCoolingDown(now = Date.now()) {
    return now < this.cooldownUntil;
  }

  remainingMs(now = Date.now()) {
    return Math.max(0, this.cooldownUntil - now);
  }

  /** Duration (ms) that applies to the current/next level. */
  durationForLevel(level) {
    const index = Math.min(Math.max(level, 1), this.ladder.length) - 1;
    return this.ladder[index];
  }

  /**
   * Record a blocked response (541/429/403).
   * @returns {{ level: number, cooldownUntil: number, durationMs: number, escalated: boolean }}
   */
  recordBlock(now = Date.now()) {
    this.blockCount += 1;
    const isConcurrent =
      this.lastBlockAt !== null && now - this.lastBlockAt <= this.concurrentWindowMs;

    if (isConcurrent && this.isCoolingDown(now)) {
      // Same logical burst: keep the existing level/expiry.
      this.lastBlockAt = now;
      return {
        level: this.level,
        cooldownUntil: this.cooldownUntil,
        durationMs: this.remainingMs(now),
        escalated: false,
      };
    }

    // A brand new block burst after a long idle gap restarts the ladder.
    if (
      !this.isCoolingDown(now) &&
      this.cooldownUntil > 0 &&
      now - this.cooldownUntil >= this.resetAfterIdleMs
    ) {
      this.level = 0;
    }

    this.level = Math.min(this.level + 1, this.ladder.length);
    const durationMs = this.durationForLevel(this.level);
    this.cooldownUntil = now + durationMs;
    this.lastBlockAt = now;

    return { level: this.level, cooldownUntil: this.cooldownUntil, durationMs, escalated: true };
  }

  /**
   * Record a clean success. Resets the ladder when the cooldown has expired or
   * when there has been no block for 10 minutes.
   */
  recordSuccess(now = Date.now()) {
    this.lastSuccessAt = now;
    const coolingDown = this.isCoolingDown(now);
    const idleLongEnough =
      this.lastBlockAt === null || now - this.lastBlockAt >= this.resetAfterIdleMs;

    if (!coolingDown && (this.level > 0 || idleLongEnough)) {
      this.level = 0;
      this.cooldownUntil = 0;
      this.lastBlockAt = null;
    }
    return { level: this.level, cooldownUntil: this.cooldownUntil };
  }

  getState(now = Date.now()) {
    return {
      level: this.level,
      cooldownUntil: this.cooldownUntil,
      isCoolingDown: this.isCoolingDown(now),
      remainingMs: this.remainingMs(now),
      blockCount: this.blockCount,
      lastBlockAt: this.lastBlockAt,
    };
  }
}

module.exports = {
  TokenBucket,
  CooldownTracker,
  COOLDOWN_LADDER_MS,
  CONCURRENT_BLOCK_WINDOW_MS,
  RESET_AFTER_IDLE_MS,
  DEFAULT_CAPACITY,
  DEFAULT_REFILL_EVERY_MS,
};
