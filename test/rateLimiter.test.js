'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const {
  TokenBucket,
  CooldownTracker,
  COOLDOWN_LADDER_MS,
  CONCURRENT_BLOCK_WINDOW_MS,
  RESET_AFTER_IDLE_MS,
  DEFAULT_CAPACITY,
  DEFAULT_REFILL_EVERY_MS,
} = require('../src/rateLimiter');

describe('TokenBucket', () => {
  it('starts full with default capacity 20 and validates constructor options', () => {
    const t0 = 1_700_000_000_000;
    const bucket = new TokenBucket({ now: t0 });

    assert.equal(bucket.capacity, 20);
    assert.equal(DEFAULT_CAPACITY, 20);
    assert.equal(DEFAULT_REFILL_EVERY_MS, 60_000);
    assert.equal(bucket.peek(t0), 20);
    assert.deepEqual(bucket.getState(t0), {
      tokens: 20,
      capacity: 20,
      refillEverySec: 60,
    });

    assert.throws(() => new TokenBucket({ capacity: 0 }), TypeError);
    assert.throws(() => new TokenBucket({ capacity: -5 }), TypeError);
    assert.throws(() => new TokenBucket({ refillEveryMs: 0 }), TypeError);
  });

  it('consumes tokens up to capacity and rejects once exhausted', () => {
    const t0 = 1_700_000_000_000;
    const bucket = new TokenBucket({ now: t0 });

    for (let i = 0; i < 20; i += 1) {
      assert.equal(bucket.tryConsume(t0), true, `consume #${i + 1} should succeed`);
    }

    assert.equal(bucket.tryConsume(t0), false, '21st consume should fail');
    assert.equal(bucket.getState(t0).tokens, 0);
    assert.equal(bucket.tryConsume(t0, 21), false, 'consuming more than capacity should fail');
  });

  it('refills continuously at 1 token per 60_000 ms by default and caps at capacity', () => {
    const t0 = 1_700_000_000_000;
    // Default bucket: capacity 20, refillEveryMs 60_000 => 1 token per 60_000 ms.
    const bucket = new TokenBucket({ now: t0 });

    for (let i = 0; i < 20; i += 1) {
      assert.equal(bucket.tryConsume(t0), true);
    }

    // Half a token after 30_000 ms -> cannot consume 1 full token; reserveDelayMs is 30_000 ms.
    assert.ok(Math.abs(bucket.peek(t0 + 30_000) - 0.5) < 1e-9);
    assert.equal(bucket.tryConsume(t0 + 30_000), false);
    assert.equal(bucket.reserveDelayMs(t0 + 30_000), 30_000);

    // 1 full token after 60_000 ms.
    assert.equal(bucket.reserveDelayMs(t0 + 60_000), 0);
    assert.equal(bucket.tryConsume(t0 + 60_000), true);
    assert.equal(bucket.tryConsume(t0 + 60_000), false);

    // After a long idle period (e.g. 30 minutes), tokens cap at capacity (20).
    assert.equal(bucket.peek(t0 + 30 * 60_000), 20);
    assert.equal(bucket.getState(t0 + 30 * 60_000).tokens, 20);
  });

  it('computes reserveDelayMs accurately for custom refill rate', () => {
    const t0 = 1_700_000_000_000;
    // Custom: 1 token per 10s, capacity 5
    const customBucket = new TokenBucket({
      capacity: 5,
      refillEveryMs: 10_000,
      now: t0,
    });

    assert.equal(customBucket.tryConsume(t0, 5), true);
    assert.equal(customBucket.reserveDelayMs(t0), 10_000);
    assert.equal(customBucket.reserveDelayMs(t0 + 4_000), 6_000);
    assert.equal(customBucket.tryConsume(t0 + 9_999), false);
    assert.equal(customBucket.tryConsume(t0 + 10_000), true);
  });
});

describe('CooldownTracker', () => {
  it('escalates along the 5m -> 10m -> 20m -> 30m ladder and caps at 30m', () => {
    assert.deepEqual(COOLDOWN_LADDER_MS, [
      5 * 60_000,
      10 * 60_000,
      20 * 60_000,
      30 * 60_000,
    ]);

    let now = 1_700_000_000_000;
    const tracker = new CooldownTracker({ now });

    assert.equal(tracker.isCoolingDown(now), false);
    assert.equal(tracker.remainingMs(now), 0);

    // Level 1: 5m
    const b1 = tracker.recordBlock(now);
    assert.equal(b1.level, 1);
    assert.equal(b1.durationMs, 5 * 60_000);
    assert.equal(b1.escalated, true);
    assert.equal(tracker.isCoolingDown(now + 1000), true);
    assert.equal(tracker.remainingMs(now + 1000), 5 * 60_000 - 1000);

    // Level 2: 10m (after 2s concurrent window)
    now += 5 * 60_000 + 1000;
    assert.equal(tracker.isCoolingDown(now), false);
    const b2 = tracker.recordBlock(now);
    assert.equal(b2.level, 2);
    assert.equal(b2.durationMs, 10 * 60_000);
    assert.equal(b2.escalated, true);

    // Level 3: 20m
    now += 10 * 60_000 + 1000;
    const b3 = tracker.recordBlock(now);
    assert.equal(b3.level, 3);
    assert.equal(b3.durationMs, 20 * 60_000);
    assert.equal(b3.escalated, true);

    // Level 4: 30m
    now += 20 * 60_000 + 1000;
    const b4 = tracker.recordBlock(now);
    assert.equal(b4.level, 4);
    assert.equal(b4.durationMs, 30 * 60_000);
    assert.equal(b4.escalated, true);

    // Further blocks stay capped at level 4 (30m)
    now += 30 * 60_000 + 1000;
    const b5 = tracker.recordBlock(now);
    assert.equal(b5.level, 4);
    assert.equal(b5.durationMs, 30 * 60_000);
    assert.equal(b5.escalated, true);
  });

  it('deduplicates concurrent block bursts within 2s without escalating twice', () => {
    const t0 = 1_700_000_000_000;
    const tracker = new CooldownTracker({ now: t0 });

    const first = tracker.recordBlock(t0);
    assert.equal(first.level, 1);
    assert.equal(first.escalated, true);

    // Second block 500ms later (inside 2000ms window) -> no escalation
    const second = tracker.recordBlock(t0 + 500);
    assert.equal(second.level, 1);
    assert.equal(second.escalated, false);
    assert.equal(second.cooldownUntil, first.cooldownUntil);
    assert.equal(tracker.getState(t0 + 500).blockCount, 2);

    // Third block at exactly 2000ms after second -> still deduplicated
    const third = tracker.recordBlock(t0 + 500 + CONCURRENT_BLOCK_WINDOW_MS);
    assert.equal(third.level, 1);
    assert.equal(third.escalated, false);

    // Block after >2000ms gap -> escalates to level 2
    const fourth = tracker.recordBlock(t0 + 500 + CONCURRENT_BLOCK_WINDOW_MS + 2001);
    assert.equal(fourth.level, 2);
    assert.equal(fourth.escalated, true);
  });

  it('resets back to Level 1 (5m) when blocked >= 10m after cooldown expiry, or after recordSuccess post-cooldown', () => {
    const t0 = 1_700_000_000_000;
    const tracker = new CooldownTracker({ now: t0 });

    // Escalate to Level 2 (10m)
    const b1 = tracker.recordBlock(t0); // Level 1: cooldownUntil = t0 + 5m
    assert.equal(b1.level, 1);
    const t2 = b1.cooldownUntil + 1_000;
    const b2 = tracker.recordBlock(t2); // Level 2: cooldownUntil = t2 + 10m
    assert.equal(b2.level, 2);
    assert.equal(b2.durationMs, 10 * 60_000);

    // Block again < 10m after cooldown expiry -> continues escalating to Level 3 (20m)
    const t3 = b2.cooldownUntil + RESET_AFTER_IDLE_MS - 1;
    const b3 = tracker.recordBlock(t3);
    assert.equal(b3.level, 3);
    assert.equal(b3.durationMs, 20 * 60_000);

    // Block again >= 10m after cooldown expiry (now - cooldownUntil >= 10m) -> resets to Level 1 (5m)
    const t4 = b3.cooldownUntil + RESET_AFTER_IDLE_MS;
    const b4 = tracker.recordBlock(t4);
    assert.equal(b4.level, 1);
    assert.equal(b4.durationMs, 5 * 60_000);
    assert.equal(b4.escalated, true);

    // Success while still cooling down should NOT reset level
    tracker.recordSuccess(t4 + 60_000);
    assert.equal(tracker.level, 1);
    assert.equal(tracker.isCoolingDown(t4 + 60_000), true);

    // Success after cooldown expires resets level to 0
    const afterExpiry = b4.cooldownUntil + 1;
    assert.equal(tracker.isCoolingDown(afterExpiry), false);
    tracker.recordSuccess(afterExpiry);
    assert.equal(tracker.level, 0);
    assert.equal(tracker.cooldownUntil, 0);
    assert.equal(tracker.lastBlockAt, null);

    // Next block starts back at Level 1 (5m)
    const again = tracker.recordBlock(afterExpiry + 10_000);
    assert.equal(again.level, 1);
    assert.equal(again.durationMs, 5 * 60_000);
  });
});
