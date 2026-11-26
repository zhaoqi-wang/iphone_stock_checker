'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { MODELS, MODEL_PART_NUMBERS, DEFAULT_WATCHED_PARTS } = require('../src/config');
const { StockMonitor } = require('../src/monitor');
const { HistoryStore } = require('../src/historyStore');
const { TokenBucket, CooldownTracker } = require('../src/rateLimiter');
const {
  sendMacNotification,
  sendWebhookNotification,
  buildWebhookPayload,
  validateWebhookUrl,
  isBarkUrl,
  normalizeBarkTargetUrl,
  encodeHeaderValue,
} = require('../src/notifier');

function makePickupPayload(overridesByStore = {}) {
  const canonical = [
    ['R718', '丸の内', '東京都'],
    ['R079', '銀座', '東京都'],
    ['R224', '表参道', '東京都'],
    ['R128', '新宿', '東京都'],
    ['R119', '渋谷', '東京都'],
    ['R710', '川崎', '神奈川県'],
  ];

  return {
    head: { status: '200' },
    body: {
      stores: canonical.map(([storeNumber, storeName, state]) => {
        const spec = overridesByStore[storeNumber] || {};
        const white = spec['MK264J/A'] || 'unavailable';
        const blue = spec['MK274J/A'] || 'unavailable';
        return {
          storeNumber,
          storeName,
          state,
          partsAvailability: {
            'MK264J/A': {
              partNumber: 'MK264J/A',
              pickupDisplay: white,
              storeSelectionEnabled: white === 'available',
              messageTypes: {
                regular: {
                  storePickupQuote2_0: white === 'available' ? '本日受取り可能' : '現在ご利用いただけません',
                },
              },
            },
            'MK274J/A': {
              partNumber: 'MK274J/A',
              pickupDisplay: blue,
              storeSelectionEnabled: blue === 'available',
              messageTypes: {
                regular: {
                  storePickupQuote2_0: blue === 'available' ? '本日受取り可能' : '現在ご利用いただけません',
                },
              },
            },
          },
        };
      }),
    },
  };
}

function makeMockFetch(sequence) {
  let idx = 0;
  return async (url) => {
    if (url.includes('availability-message')) {
      return {
        status: 200,
        ok: true,
        async text() {
          return JSON.stringify({
            body: {
              content: [
                {
                  partNumber: 'MK264J/A',
                  deliveryMessage: { isBuyable: true, deliveryOptions: [{ date: '2026/12/25' }] },
                },
              ],
            },
          });
        },
      };
    }

    const step = sequence[Math.min(idx, sequence.length - 1)];
    idx += 1;
    if (typeof step === 'function') return step(url);
    const status = step.status || 200;
    const body = step.body !== undefined ? step.body : step;
    return {
      status,
      ok: status >= 200 && status < 300,
      async text() {
        return typeof body === 'string' ? body : JSON.stringify(body);
      },
    };
  };
}

describe('StockMonitor', () => {
  it('initializes with pending state and detects restock transitions without duplicate alerts', async () => {
    const fetchImpl = makeMockFetch([
      // 1. All out of stock
      makePickupPayload({}),
      // 2. Ginza white comes in stock -> should alert
      makePickupPayload({ R079: { 'MK264J/A': 'available' } }),
      // 3. Still in stock on next poll -> should NOT re-alert
      makePickupPayload({ R079: { 'MK264J/A': 'available' } }),
      // 4. Goes back out of stock
      makePickupPayload({}),
      // 5. Restocks on R710 (Apple 川崎) -> should re-alert
      makePickupPayload({ R710: { 'MK264J/A': 'available' } }),
    ]);

    const sentWebhooks = [];
    const monitor = new StockMonitor({
      fetchImpl,
      minManualRefreshGapMs: 0,
      webhookUrl: 'https://hooks.example.com/kanto-restock',
      webhookSender: async (payload) => {
        sentWebhooks.push(payload);
        return { ok: true };
      },
    });

    // Initial state (6 canonical Kanto stores including R710 Apple 川崎)
    const initial = monitor.getState();
    assert.equal(initial.stores.length, 6);
    const kawasaki = initial.stores.find((s) => s.storeNumber === 'R710');
    assert.ok(kawasaki, 'initial stores should include R710');
    assert.equal(kawasaki.displayName, 'Apple 川崎');
    assert.equal(kawasaki.state, '神奈川県');
    assert.equal(initial.models.length, 2);
    assert.equal(initial.models[0].availability, 'pending');
    assert.equal(initial.isSimulated, false);

    const restockEvents = [];
    monitor.on('restock', (payload) => restockEvents.push(payload));

    // Poll 1: all out of stock
    const r1 = await monitor.checkNow();
    assert.equal(r1.ok, true);
    assert.equal(restockEvents.length, 0);
    assert.equal(monitor.getState().models[0].availability, 'out_of_stock');
    assert.equal(monitor.getState().models[0].deliveryEstimate, '2026/12/25');

    // Poll 2: out_of_stock -> in_stock triggers restock
    const r2 = await monitor.checkNow();
    assert.equal(r2.ok, true);
    assert.equal(restockEvents.length, 1);
    assert.equal(restockEvents[0].simulated, false);
    assert.equal(restockEvents[0].alerts.length, 1);
    assert.equal(restockEvents[0].alerts[0].storeNumber, 'R079');
    assert.equal(restockEvents[0].alerts[0].partNumber, 'MK264J/A');
    assert.equal(sentWebhooks.length, 1);
    assert.equal(sentWebhooks[0].title, '🎉 关东圈 Apple Store 补货提醒');

    // Poll 3: still in_stock -> no duplicate alert
    const r3 = await monitor.checkNow();
    assert.equal(r3.ok, true);
    assert.equal(restockEvents.length, 1);

    // Poll 4: in_stock -> out_of_stock
    const r4 = await monitor.checkNow();
    assert.equal(r4.ok, true);
    assert.equal(restockEvents.length, 1);
    assert.equal(monitor.getState().models[0].inStockStoreCount, 0);

    // Poll 5: out_of_stock -> in_stock on R710 (Apple 川崎) alerts with Kanto title
    const r5 = await monitor.checkNow();
    assert.equal(r5.ok, true);
    assert.equal(restockEvents.length, 2);
    assert.equal(restockEvents[1].alerts[0].storeNumber, 'R710');
    assert.equal(restockEvents[1].alerts[0].displayName, 'Apple 川崎');
    assert.equal(sentWebhooks.length, 2);
    assert.equal(sentWebhooks[1].title, '🎉 关东圈 Apple Store 补货提醒');
    assert.match(sentWebhooks[1].message, /Apple 川崎/);
  });

  it('handles all simulation <-> real transitions accurately and emits state before restock', async () => {
    // Case A: out_of_stock -> simulateRestock -> real in_stock
    // MUST emit 'state' (isSimulated: false) BEFORE real 'restock' (simulated: false)
    {
      const fetchImpl = makeMockFetch([
        makePickupPayload({}),
        makePickupPayload({ R079: { 'MK264J/A': 'available' } }),
      ]);
      const monitor = new StockMonitor({ fetchImpl, minManualRefreshGapMs: 0 });

      const eventSequence = [];
      monitor.on('state', (s) =>
        eventSequence.push({ event: 'state', isSimulated: s.isSimulated, isChecking: s.isChecking }),
      );
      monitor.on('restock', (p) =>
        eventSequence.push({ event: 'restock', simulated: p.simulated, alerts: p.alerts }),
      );

      await monitor.checkNow();
      eventSequence.length = 0;

      const sim = await monitor.simulateRestock({ storeNumber: 'R079', partNumber: 'MK264J/A' });
      assert.equal(sim.ok, true);
      assert.equal(monitor.getState().isSimulated, true);
      const simRestockIdx = eventSequence.findIndex((e) => e.event === 'restock' && e.simulated === true);
      assert.ok(simRestockIdx > 0, 'simulated state should be emitted before simulated restock');
      assert.equal(eventSequence[simRestockIdx - 1].event, 'state');
      assert.equal(eventSequence[simRestockIdx - 1].isSimulated, true);

      eventSequence.length = 0;

      // Real in_stock poll
      const r2 = await monitor.checkNow();
      assert.equal(r2.ok, true);
      assert.equal(monitor.getState().isSimulated, false);

      const realRestockIdx = eventSequence.findIndex(
        (e) => e.event === 'restock' && e.simulated === false,
      );
      assert.ok(
        realRestockIdx > 0,
        'Real restock after simulateRestock on the same store/part must NOT be suppressed',
      );
      const precedingState = eventSequence[realRestockIdx - 1];
      assert.equal(precedingState.event, 'state');
      assert.equal(precedingState.isSimulated, false);
      assert.equal(precedingState.isChecking, false);
      assert.equal(eventSequence[realRestockIdx].alerts[0].storeNumber, 'R079');
      assert.equal(eventSequence[realRestockIdx].alerts[0].partNumber, 'MK264J/A');
    }

    // Case B: real in_stock -> simulateRestock -> real in_stock
    // MUST NOT emit duplicate real 'restock'
    {
      const fetchImpl = makeMockFetch([
        makePickupPayload({ R079: { 'MK264J/A': 'available' } }),
        makePickupPayload({ R079: { 'MK264J/A': 'available' } }),
      ]);
      const monitor = new StockMonitor({ fetchImpl, minManualRefreshGapMs: 0 });
      const restockEvents = [];
      monitor.on('restock', (p) => restockEvents.push(p));

      // Poll 1: initial real in_stock -> 1 real restock
      await monitor.checkNow();
      assert.equal(restockEvents.length, 1);
      assert.equal(restockEvents[0].simulated, false);

      // Simulate restock on same store/part -> 1 simulated restock
      await monitor.simulateRestock({ storeNumber: 'R079', partNumber: 'MK264J/A' });
      assert.equal(restockEvents.length, 2);
      assert.equal(restockEvents[1].simulated, true);

      // Poll 2: still real in_stock -> MUST NOT emit duplicate real restock
      await monitor.checkNow();
      assert.equal(monitor.getState().isSimulated, false);
      assert.equal(
        restockEvents.filter((e) => e.simulated === false).length,
        1,
        'real in_stock -> simulateRestock -> real in_stock must NOT emit duplicate real restock',
      );
    }

    // Case C: out_of_stock -> simulateRestock -> real out_of_stock
    // Resets cleanly with no real 'restock'
    {
      const fetchImpl = makeMockFetch([
        makePickupPayload({}),
        makePickupPayload({}),
      ]);
      const monitor = new StockMonitor({ fetchImpl, minManualRefreshGapMs: 0 });
      const restockEvents = [];
      monitor.on('restock', (p) => restockEvents.push(p));

      await monitor.checkNow();
      assert.equal(restockEvents.length, 0);

      await monitor.simulateRestock({ storeNumber: 'R079', partNumber: 'MK264J/A' });
      assert.equal(monitor.getState().isSimulated, true);
      assert.equal(restockEvents.length, 1);
      assert.equal(restockEvents[0].simulated, true);

      await monitor.checkNow();
      const state = monitor.getState();
      assert.equal(state.isSimulated, false);
      const ginza = state.stores.find((s) => s.storeNumber === 'R079');
      const white = ginza.parts.find((p) => p.partNumber === 'MK264J/A');
      assert.equal(white.availability, 'out_of_stock');
      assert.equal(white.simulated, false);
      assert.equal(restockEvents.filter((e) => e.simulated === false).length, 0);
    }
  });

  it('scheduled check updates nextCheckAt, broadcasts state with non-null nextCheckAt, and waits out cooldown/budget delays', async () => {
    const fetchImpl = makeMockFetch([makePickupPayload({})]);
    const monitor = new StockMonitor({
      fetchImpl,
      intervalSec: 30,
      minManualRefreshGapMs: 0,
    });

    try {
      const states = [];
      monitor.on('state', (s) => states.push(s));

      // Start sets started=true and schedules immediate poll; run _runScheduledCheck directly for determinism
      monitor.started = true;
      await monitor._runScheduledCheck();

      const lastState = states[states.length - 1];
      assert.ok(lastState.nextCheckAt, 'last broadcast state after _runScheduledCheck must have non-null nextCheckAt');
      assert.ok(Date.parse(lastState.nextCheckAt) > Date.now() + 20_000);
      assert.equal(lastState.monitor.checkCount, 1);

      // Cooldown delay > intervalSec: _scheduleNext should wait out cooldown
      monitor.cooldown.recordBlock(Date.now()); // 5m cooldown
      monitor._scheduleNext();
      const cooldownDelay = monitor.nextCheckAt - Date.now();
      assert.ok(
        cooldownDelay >= 4 * 60_000,
        `expected nextCheckAt to wait out ~5m cooldown, got ${cooldownDelay}ms`,
      );
      monitor.stop();

      // Token bucket exhausted > intervalSec: _scheduleNext should wait out budget refill
      const now = Date.now();
      const bucket = new TokenBucket({ capacity: 1, refillEveryMs: 120_000, now });
      assert.equal(bucket.tryConsume(now), true);
      const budgetMonitor = new StockMonitor({
        fetchImpl,
        intervalSec: 15,
        tokenBucket: bucket,
        now,
      });
      try {
        budgetMonitor.started = true;
        budgetMonitor._scheduleNext();
        const budgetDelay = budgetMonitor.nextCheckAt - Date.now();
        assert.ok(
          budgetDelay >= 100_000,
          `expected nextCheckAt to wait out ~120s budget refill, got ${budgetDelay}ms`,
        );
      } finally {
        budgetMonitor.stop();
      }
    } finally {
      monitor.stop();
    }
  });

  it('enforces 5s manual refresh debounce and cooldown on BLOCKED (HTTP 541)', async () => {
    const fetchImpl = makeMockFetch([
      { status: 541, body: 'Blocked' },
    ]);

    const monitor = new StockMonitor({
      fetchImpl,
      minManualRefreshGapMs: 5000,
    });

    // First manual check hits HTTP 541 -> triggers cooldown
    const first = await monitor.checkNow({ manual: true });
    assert.equal(first.ok, false);
    assert.equal(first.code, 'BLOCKED');
    assert.ok(monitor.getState().monitor.cooldownUntil);
    assert.equal(monitor.getState().monitor.cooldownLevel, 1);

    // Immediate manual retry is rejected by 5s debounce
    const debounced = await monitor.checkNow({ manual: true });
    assert.equal(debounced.ok, false);
    assert.match(debounced.message, /频繁/);

    // Scheduled (non-manual) check during cooldown is blocked by cooldown tracker
    const cooled = await monitor.checkNow({ manual: false });
    assert.equal(cooled.ok, false);
    assert.equal(cooled.cooldown, true);
    assert.match(cooled.message, /冷却/);
  });

  it('validates updateSettings inputs, preserves timer on macNotify-only change, and enforces SSRF policy', () => {
    const monitor = new StockMonitor({
      fetchImpl: makeMockFetch([makePickupPayload({})]),
      intervalSec: 60,
    });

    try {
      // Simulate a running monitor with an active scheduled timer
      monitor.started = true;
      monitor._scheduleNext(60_000);
      const timerBefore = monitor.timer;
      const nextCheckBefore = monitor.nextCheckAt;
      assert.ok(timerBefore);

      // Partial update changing only macNotify must NOT reset the poll timer
      const macUpdated = monitor.updateSettings({ macNotify: true });
      assert.equal(macUpdated.settings.macNotify, true);
      assert.equal(monitor.timer, timerBefore);
      assert.equal(monitor.nextCheckAt, nextCheckBefore);

      // Partial update disabling monitor clears timer
      const paused = monitor.updateSettings({ enabled: false });
      assert.equal(paused.monitor.enabled, false);
      assert.equal(monitor.timer, null);
      assert.equal(monitor.nextCheckAt, null);

      const updated = monitor.updateSettings({
        enabled: false,
        intervalSec: 30,
        macNotify: true,
        webhookUrl: 'https://ntfy.sh/test-topic',
      });
      assert.equal(updated.monitor.enabled, false);
      assert.equal(updated.monitor.intervalSec, 30);
      assert.equal(updated.settings.macNotify, true);
      assert.equal(updated.settings.webhookUrl, 'https://ntfy.sh/test-topic');

      // Clear webhookUrl
      const cleared = monitor.updateSettings({ webhookUrl: '' });
      assert.equal(cleared.settings.webhookUrl, '');

      // Validation failures
      assert.throws(() => monitor.updateSettings({ enabled: 'yes' }), { code: 'VALIDATION_ERROR' });
      assert.throws(() => monitor.updateSettings({ intervalSec: 0 }), { code: 'VALIDATION_ERROR' });
      assert.throws(() => monitor.updateSettings({ intervalSec: 999_999 }), { code: 'VALIDATION_ERROR' });
      assert.throws(() => monitor.updateSettings({ macNotify: 1 }), { code: 'VALIDATION_ERROR' });
      assert.throws(() => monitor.updateSettings({ webhookUrl: 'not-a-url' }), { code: 'VALIDATION_ERROR' });
      assert.throws(() => monitor.updateSettings({ webhookUrl: 'file:///etc/passwd' }), { code: 'VALIDATION_ERROR' });

      // Default monitor rejects private/loopback SSRF webhook URLs
      for (const ssrfUrl of [
        'http://127.0.0.1:8080/hook',
        'http://localhost/hook',
        'http://169.254.169.254/latest/meta-data/',
        'http://192.168.1.1/hook',
        'http://[::1]/hook',
      ]) {
        assert.throws(
          () => monitor.updateSettings({ webhookUrl: ssrfUrl }),
          { code: 'VALIDATION_ERROR' },
          `should reject private webhook URL ${ssrfUrl}`,
        );
      }

      // Monitor with allowPrivateWebhook: true permits loopback webhook URL
      const privateMonitor = new StockMonitor({
        fetchImpl: makeMockFetch([makePickupPayload({})]),
        allowPrivateWebhook: true,
      });
      const privUpdated = privateMonitor.updateSettings({
        webhookUrl: 'http://127.0.0.1:9999/hook',
      });
      assert.equal(privUpdated.settings.webhookUrl, 'http://127.0.0.1:9999/hook');
    } finally {
      monitor.stop();
    }
  });

  it('persists settings to settingsFile with 0600 permissions and restores them (including custom watchedParts) in a new StockMonitor', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iphone-stock-settings-'));
    const settingsFile = path.join(tmpDir, '.settings.local.json');

    try {
      const fetchImpl = makeMockFetch([makePickupPayload({})]);
      const monitor = new StockMonitor({ fetchImpl, settingsFile });

      const expected = {
        enabled: false,
        intervalSec: 45,
        macNotify: true,
        webhookUrl: 'https://api.day.app/TestDeviceKey123',
        watchedParts: DEFAULT_WATCHED_PARTS.slice(),
      };

      monitor.updateSettings({
        enabled: expected.enabled,
        intervalSec: expected.intervalSec,
        macNotify: expected.macNotify,
        webhookUrl: expected.webhookUrl,
      });

      assert.equal(fs.existsSync(settingsFile), true, 'settingsFile should be created');
      if (process.platform !== 'win32') {
        const mode = fs.statSync(settingsFile).mode & 0o777;
        assert.equal(mode, 0o600, `expected settingsFile mode 0600, got 0${mode.toString(8)}`);
      }

      const written = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      assert.deepEqual(written, expected);

      const restored = new StockMonitor({ fetchImpl, settingsFile });
      const state = restored.getState();
      assert.equal(state.settings.webhookUrl, expected.webhookUrl);
      assert.equal(state.monitor.intervalSec, expected.intervalSec);
      assert.equal(state.settings.macNotify, expected.macNotify);
      assert.equal(state.monitor.enabled, expected.enabled);
      assert.deepEqual(state.settings.watchedParts, DEFAULT_WATCHED_PARTS);

      // Update watchedParts with a custom cross-series selection (in non-canonical order)
      // and verify canonical persistence + restoration across restart
      const customInput = ['MJR74J/A', 'MJXG4J/A', 'MK2A4J/A'];
      const canonicalCustom = ['MK2A4J/A', 'MJR74J/A', 'MJXG4J/A'];
      restored.updateSettings({ watchedParts: customInput });

      const writtenCustom = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      assert.deepEqual(writtenCustom.watchedParts, canonicalCustom);

      const restoredCustom = new StockMonitor({ fetchImpl, settingsFile });
      const customState = restoredCustom.getState();
      assert.deepEqual(customState.settings.watchedParts, canonicalCustom);
      assert.deepEqual(
        customState.models.map((m) => m.partNumber),
        canonicalCustom,
      );
      assert.equal(customState.monitor.watchedPartCount, 3);
      assert.equal(customState.monitor.requestsPerRound, 1);
      for (const store of customState.stores) {
        assert.deepEqual(
          store.parts.map((p) => p.partNumber),
          canonicalCustom,
        );
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('validates updateSettings({ watchedParts }), preserves kept SKU live status, sets new SKUs to pending, and consumes 2 tokens for 25 SKUs', async () => {
    const fetchCalls = [];
    const dynamicFetch = async (url) => {
      if (url.includes('availability-message')) {
        return {
          status: 200,
          ok: true,
          async text() {
            return JSON.stringify({ body: { content: [] } });
          },
        };
      }
      const parsed = new URL(url);
      const batchParts = [];
      for (let i = 0; i < 40; i += 1) {
        const val = parsed.searchParams.get(`parts.${i}`);
        if (val === null) break;
        batchParts.push(val);
      }
      fetchCalls.push(batchParts);

      const canonical = [
        ['R718', '丸の内', '東京都'],
        ['R079', '銀座', '東京都'],
        ['R224', '表参道', '東京都'],
        ['R128', '新宿', '東京都'],
        ['R119', '渋谷', '東京都'],
        ['R710', '川崎', '神奈川県'],
      ];
      return {
        status: 200,
        ok: true,
        async text() {
          return JSON.stringify({
            head: { status: '200' },
            body: {
              stores: canonical.map(([storeNumber, storeName, state]) => {
                const partsAvailability = {};
                for (const partNumber of batchParts) {
                  const isInStock = storeNumber === 'R079' && partNumber === 'MK264J/A';
                  partsAvailability[partNumber] = {
                    partNumber,
                    pickupDisplay: isInStock ? 'available' : 'unavailable',
                    storeSelectionEnabled: isInStock,
                    messageTypes: {
                      regular: {
                        storePickupQuote2_0: isInStock ? '本日受取り可能' : '現在ご利用いただけません',
                      },
                    },
                  };
                }
                return { storeNumber, storeName, state, partsAvailability };
              }),
            },
          });
        },
      };
    };

    const now = Date.now();
    const tokenBucket = new TokenBucket({ capacity: 20, refillEveryMs: 60_000, now });
    const monitor = new StockMonitor({
      fetchImpl: dynamicFetch,
      minManualRefreshGapMs: 0,
      tokenBucket,
      now,
    });

    try {
      // 1. Validation: rejects empty array [] and unknown SKU 'FAKE99J/A'
      assert.throws(
        () => monitor.updateSettings({ watchedParts: [] }),
        { code: 'VALIDATION_ERROR' },
      );
      assert.throws(
        () => monitor.updateSettings({ watchedParts: ['FAKE99J/A'] }),
        { code: 'VALIDATION_ERROR' },
      );
      assert.throws(
        () => monitor.updateSettings({ watchedParts: ['MK264J/A', 'FAKE99J/A'] }),
        { code: 'VALIDATION_ERROR' },
      );

      // 2. Run initial poll so default watched SKUs ('MK264J/A', 'MK274J/A') have live status
      const r1 = await monitor.checkNow();
      assert.equal(r1.ok, true);
      assert.equal(monitor.getState().models.find((m) => m.partNumber === 'MK264J/A').availability, 'in_stock');
      assert.equal(monitor.getState().models.find((m) => m.partNumber === 'MK274J/A').availability, 'out_of_stock');

      // 3. Keep 'MK264J/A', drop 'MK274J/A', add 'MJR74J/A' (iPhone 18 Pro) and 'MJXG4J/A' (iPhone 18 Pro Max)
      const updated = monitor.updateSettings({
        watchedParts: ['MK264J/A', 'MJR74J/A', 'MJXG4J/A'],
      });
      assert.deepEqual(
        updated.models.map((m) => m.partNumber),
        ['MK264J/A', 'MJR74J/A', 'MJXG4J/A'],
      );
      assert.equal(
        updated.models.find((m) => m.partNumber === 'MK264J/A').availability,
        'in_stock',
        'kept SKU should preserve live availability',
      );
      assert.equal(
        updated.models.find((m) => m.partNumber === 'MJR74J/A').availability,
        'pending',
        'newly added SKU should start as pending',
      );
      assert.equal(
        updated.models.find((m) => m.partNumber === 'MJXG4J/A').availability,
        'pending',
        'newly added SKU should start as pending',
      );

      const ginza = updated.stores.find((s) => s.storeNumber === 'R079');
      assert.deepEqual(
        ginza.parts.map((p) => p.partNumber),
        ['MK264J/A', 'MJR74J/A', 'MJXG4J/A'],
      );
      assert.equal(ginza.parts.find((p) => p.partNumber === 'MK264J/A').availability, 'in_stock');
      assert.equal(ginza.parts.find((p) => p.partNumber === 'MJR74J/A').availability, 'pending');
      assert.equal(ginza.parts.find((p) => p.partNumber === 'MJXG4J/A').availability, 'pending');

      // 4. Watching 25 SKUs -> requestsPerRound === 2 and consumes 2 tokens per checkNow()
      const twentyFiveParts = MODEL_PART_NUMBERS.slice(0, 25);
      const state25 = monitor.updateSettings({ watchedParts: twentyFiveParts });
      assert.equal(state25.monitor.watchedPartCount, 25);
      assert.equal(state25.monitor.requestsPerRound, 2);

      const tokensBefore = monitor.tokenBucket.getState(Date.now()).tokens;
      fetchCalls.length = 0;

      const r2 = await monitor.checkNow();
      assert.equal(r2.ok, true);
      const tokensAfter = monitor.tokenBucket.getState(Date.now()).tokens;
      assert.equal(
        tokensBefore - tokensAfter,
        2,
        `expected 2 tokens consumed for 25 SKUs, consumed ${tokensBefore - tokensAfter}`,
      );
      assert.equal(fetchCalls.length, 2, '25 SKUs should trigger 2 chunked pickup requests');
      assert.equal(fetchCalls[0].length, 20);
      assert.equal(fetchCalls[1].length, 5);
    } finally {
      monitor.stop();
    }
  });

  it('keeps mid-flight added SKU as pending (not unknown) and fetches its delivery ETA on the next check', async () => {
    const canonical = [
      ['R718', '丸の内', '東京都'],
      ['R079', '銀座', '東京都'],
      ['R224', '表参道', '東京都'],
      ['R128', '新宿', '東京都'],
      ['R119', '渋谷', '東京都'],
      ['R710', '川崎', '神奈川県'],
    ];

    let pickupCallCount = 0;
    const deliveryRequests = [];
    let notifyFirstPickupStarted;
    const firstPickupStarted = new Promise((resolve) => {
      notifyFirstPickupStarted = resolve;
    });
    let releaseFirstPickup;
    const firstPickupGate = new Promise((resolve) => {
      releaseFirstPickup = resolve;
    });

    const fetchImpl = async (url) => {
      const parsed = new URL(url);
      const requestedParts = [];
      for (let i = 0; i < 40; i += 1) {
        const val = parsed.searchParams.get(`parts.${i}`);
        if (val === null) break;
        requestedParts.push(val);
      }

      if (url.includes('availability-message')) {
        deliveryRequests.push(requestedParts);
        return {
          status: 200,
          ok: true,
          async text() {
            return JSON.stringify({
              body: {
                content: requestedParts.map((partNumber) => ({
                  partNumber,
                  deliveryMessage: {
                    isBuyable: true,
                    deliveryOptions: [
                      {
                        date: partNumber === 'MJR74J/A' ? '2026/12/28' : '2026/12/25',
                      },
                    ],
                  },
                })),
              },
            });
          },
        };
      }

      pickupCallCount += 1;
      if (pickupCallCount === 1) {
        notifyFirstPickupStarted();
        await firstPickupGate;
      }

      return {
        status: 200,
        ok: true,
        async text() {
          return JSON.stringify({
            head: { status: '200' },
            body: {
              stores: canonical.map(([storeNumber, storeName, state]) => {
                const partsAvailability = {};
                for (const partNumber of requestedParts) {
                  partsAvailability[partNumber] = {
                    partNumber,
                    pickupDisplay: 'unavailable',
                    storeSelectionEnabled: false,
                    messageTypes: {
                      regular: { storePickupQuote2_0: '現在ご利用いただけません' },
                    },
                  };
                }
                return { storeNumber, storeName, state, partsAvailability };
              }),
            },
          });
        },
      };
    };

    const monitor = new StockMonitor({
      fetchImpl,
      minManualRefreshGapMs: 0,
      deliveryRefreshEvery: 100, // Ensure check #2 only refreshes delivery because of the new SKU
    });

    try {
      // Start check #1 for default ['MK264J/A', 'MK274J/A'] and wait until it is in flight
      const firstCheckPromise = monitor.checkNow();
      await firstPickupStarted;
      assert.equal(monitor.isChecking, true);

      // Add 'MJR74J/A' (iPhone 18 Pro) while check #1 is still in flight
      monitor.updateSettings({ watchedParts: ['MK264J/A', 'MK274J/A', 'MJR74J/A'] });
      assert.equal(monitor._pendingImmediateCheck, true);

      // Allow check #1 (which only fetched MK264J/A & MK274J/A) to resolve
      releaseFirstPickup();
      const r1 = await firstCheckPromise;
      assert.equal(r1.ok, true);

      const stateAfterFirst = monitor.getState();
      assert.equal(
        stateAfterFirst.models.find((m) => m.partNumber === 'MK264J/A').availability,
        'out_of_stock',
      );
      assert.equal(
        stateAfterFirst.models.find((m) => m.partNumber === 'MK274J/A').availability,
        'out_of_stock',
      );
      assert.equal(
        stateAfterFirst.models.find((m) => m.partNumber === 'MJR74J/A').availability,
        'pending',
        'mid-flight added SKU must stay pending and NOT be overwritten to unknown',
      );
      for (const store of stateAfterFirst.stores) {
        const addedPart = store.parts.find((p) => p.partNumber === 'MJR74J/A');
        assert.equal(
          addedPart.availability,
          'pending',
          `store ${store.storeNumber} should keep mid-flight added SKU as pending`,
        );
      }
      assert.equal(deliveryRequests.length, 1);
      assert.deepEqual(deliveryRequests[0], ['MK264J/A', 'MK274J/A']);

      // Next check should fetch pickup AND trigger delivery ETA fetch for the newly added SKU
      const r2 = await monitor.checkNow();
      assert.equal(r2.ok, true);
      assert.equal(
        deliveryRequests.length,
        2,
        'next check must trigger delivery ETA fetch when a newly watched SKU lacks ETA',
      );
      assert.ok(deliveryRequests[1].includes('MJR74J/A'));

      const stateAfterSecond = monitor.getState();
      const addedModel = stateAfterSecond.models.find((m) => m.partNumber === 'MJR74J/A');
      assert.equal(addedModel.availability, 'out_of_stock');
      assert.equal(addedModel.deliveryEstimate, '2026/12/28');
      assert.equal(addedModel.isBuyable, true);
    } finally {
      monitor.stop();
    }
  });

  it('prunes lastRealAvailability when unwatching an in_stock SKU without an active session (or after stale expiry) so re-watching emits a fresh restock alert', async () => {
    // Case A: Stale expiry -> unwatching prunes lastRealAvailability -> re-watching emits fresh alert
    {
      const fetchImpl = makeMockFetch([
        makePickupPayload({ R079: { 'MK264J/A': 'available' } }),
        makePickupPayload({ R079: { 'MK264J/A': 'available' } }),
      ]);
      const historyStore = new HistoryStore({ staleOpenWindowMs: 20 });
      const monitor = new StockMonitor({
        fetchImpl,
        historyStore,
        minManualRefreshGapMs: 0,
      });

      try {
        const restockEvents = [];
        monitor.on('restock', (payload) => restockEvents.push(payload));

        // Poll 1: MK264J/A in stock at R079 -> emits alert #1
        const r1 = await monitor.checkNow();
        assert.equal(r1.ok, true);
        assert.equal(restockEvents.length, 1);
        assert.equal(monitor.lastRealAvailability.get('R079|MK264J/A'), 'in_stock');

        // Wait past staleOpenWindowMs so the open history session is stale
        await new Promise((resolve) => setTimeout(resolve, 35));

        // Unwatch MK264J/A -> lastRealAvailability entry must be pruned
        monitor.updateSettings({ watchedParts: ['MK274J/A'] });
        assert.equal(
          monitor.lastRealAvailability.has('R079|MK264J/A'),
          false,
          'stale unwatched SKU should be pruned from lastRealAvailability',
        );

        // Re-watch MK264J/A and poll while still available -> emits fresh alert #2
        monitor.updateSettings({ watchedParts: ['MK264J/A', 'MK274J/A'] });
        const r2 = await monitor.checkNow();
        assert.equal(r2.ok, true);
        assert.equal(
          restockEvents.length,
          2,
          're-watching after stale-expired unwatch should emit a fresh restock alert',
        );
        assert.equal(restockEvents[1].alerts[0].storeNumber, 'R079');
        assert.equal(restockEvents[1].alerts[0].partNumber, 'MK264J/A');
      } finally {
        monitor.stop();
      }
    }

    // Case B: No active history session -> unwatching prunes lastRealAvailability -> re-watching emits fresh alert
    {
      const fetchImpl = makeMockFetch([
        makePickupPayload({ R079: { 'MK264J/A': 'available' } }),
        makePickupPayload({ R079: { 'MK264J/A': 'available' } }),
      ]);
      const historyStore = new HistoryStore();
      const monitor = new StockMonitor({
        fetchImpl,
        historyStore,
        minManualRefreshGapMs: 0,
      });

      try {
        const restockEvents = [];
        monitor.on('restock', (payload) => restockEvents.push(payload));

        await monitor.checkNow();
        assert.equal(restockEvents.length, 1);

        // Simulate no active history session for this SKU
        historyStore.records = [];

        monitor.updateSettings({ watchedParts: ['MK274J/A'] });
        assert.equal(
          monitor.lastRealAvailability.has('R079|MK264J/A'),
          false,
          'unwatched SKU with no active history session should be pruned from lastRealAvailability',
        );

        monitor.updateSettings({ watchedParts: ['MK264J/A', 'MK274J/A'] });
        await monitor.checkNow();
        assert.equal(restockEvents.length, 2);
        assert.equal(restockEvents[1].alerts[0].storeNumber, 'R079');
        assert.equal(restockEvents[1].alerts[0].partNumber, 'MK264J/A');
      } finally {
        monitor.stop();
      }
    }

    // Case C: Active (fresh) history session -> quick unwatch + re-watch preserves lastRealAvailability and avoids duplicate alert
    {
      const fetchImpl = makeMockFetch([
        makePickupPayload({ R079: { 'MK264J/A': 'available' } }),
        makePickupPayload({ R079: { 'MK264J/A': 'available' } }),
      ]);
      const monitor = new StockMonitor({
        fetchImpl,
        minManualRefreshGapMs: 0,
      });

      try {
        const restockEvents = [];
        monitor.on('restock', (payload) => restockEvents.push(payload));

        await monitor.checkNow();
        assert.equal(restockEvents.length, 1);

        monitor.updateSettings({ watchedParts: ['MK274J/A'] });
        assert.equal(
          monitor.lastRealAvailability.get('R079|MK264J/A'),
          'in_stock',
          'unwatched SKU with an active fresh history session should retain lastRealAvailability',
        );

        monitor.updateSettings({ watchedParts: ['MK264J/A', 'MK274J/A'] });
        await monitor.checkNow();
        assert.equal(
          restockEvents.length,
          1,
          'quick unwatch/re-watch during a fresh active session should not emit a duplicate alert',
        );
      } finally {
        monitor.stop();
      }
    }
  });

  it('emits a fresh real restock alert when an in_stock SKU is unwatched while fresh, expires past staleOpenWindowMs, and is re-watched', async () => {
    const fetchImpl = makeMockFetch([
      makePickupPayload({ R079: { 'MK264J/A': 'available' } }),
      makePickupPayload({ R079: { 'MK264J/A': 'available' } }),
    ]);
    const historyStore = new HistoryStore({ staleOpenWindowMs: 50 });
    const monitor = new StockMonitor({
      fetchImpl,
      historyStore,
      minManualRefreshGapMs: 0,
    });

    try {
      const restockEvents = [];
      monitor.on('restock', (payload) => restockEvents.push(payload));

      // T=0: MK264J/A is in stock at R079 -> emits initial real restock alert
      const r1 = await monitor.checkNow();
      assert.equal(r1.ok, true);
      assert.equal(restockEvents.length, 1);
      assert.equal(restockEvents[0].simulated, false);
      assert.equal(monitor.lastRealAvailability.get('R079|MK264J/A'), 'in_stock');

      // Immediate unwatch while open history session is still fresh (within staleOpenWindowMs)
      monitor.updateSettings({ watchedParts: ['MK274J/A'] });
      assert.equal(
        monitor.lastRealAvailability.get('R079|MK264J/A'),
        'in_stock',
        'unwatching while session is still fresh retains lastRealAvailability at unwatch time',
      );

      // Wait past staleOpenWindowMs so the open session expires while unwatched
      await new Promise((resolve) => setTimeout(resolve, 80));

      // Re-watch MK264J/A -> stale lastRealAvailability entry must be pruned on re-watch
      monitor.updateSettings({ watchedParts: ['MK264J/A', 'MK274J/A'] });
      assert.equal(
        monitor.lastRealAvailability.has('R079|MK264J/A'),
        false,
        're-watching after staleOpenWindowMs expiry must prune stale lastRealAvailability',
      );

      // Next poll sees in_stock -> MUST emit a fresh real restock alert
      const r2 = await monitor.checkNow();
      assert.equal(r2.ok, true);
      assert.equal(
        restockEvents.length,
        2,
        're-watching after fresh unwatch + stale expiry must emit a fresh real restock alert',
      );
      assert.equal(restockEvents[1].simulated, false);
      assert.equal(restockEvents[1].alerts.length, 1);
      assert.equal(restockEvents[1].alerts[0].storeNumber, 'R079');
      assert.equal(restockEvents[1].alerts[0].partNumber, 'MK264J/A');
    } finally {
      monitor.stop();
    }
  });

  it('clears _pendingImmediateCheck on mid-flight watchedParts addition when check hits HTTP 541 BLOCKED so cooldown expiry does not trigger a redundant back-to-back check', async () => {
    const canonical = [
      ['R718', '丸の内', '東京都'],
      ['R079', '銀座', '東京都'],
      ['R224', '表参道', '東京都'],
      ['R128', '新宿', '東京都'],
      ['R119', '渋谷', '東京都'],
      ['R710', '川崎', '神奈川県'],
    ];

    let pickupCallCount = 0;
    let notifyFirstPickupStarted;
    const firstPickupStarted = new Promise((resolve) => {
      notifyFirstPickupStarted = resolve;
    });
    let releaseFirstPickup;
    const firstPickupGate = new Promise((resolve) => {
      releaseFirstPickup = resolve;
    });

    const fetchImpl = async (url) => {
      if (url.includes('availability-message')) {
        return {
          status: 200,
          ok: true,
          async text() {
            return JSON.stringify({ body: { content: [] } });
          },
        };
      }

      pickupCallCount += 1;
      if (pickupCallCount === 1) {
        notifyFirstPickupStarted();
        await firstPickupGate;
        return {
          status: 541,
          ok: false,
          async text() {
            return 'Blocked';
          },
        };
      }

      const parsed = new URL(url);
      const requestedParts = [];
      for (let i = 0; i < 40; i += 1) {
        const val = parsed.searchParams.get(`parts.${i}`);
        if (val === null) break;
        requestedParts.push(val);
      }

      return {
        status: 200,
        ok: true,
        async text() {
          return JSON.stringify({
            head: { status: '200' },
            body: {
              stores: canonical.map(([storeNumber, storeName, state]) => {
                const partsAvailability = {};
                for (const partNumber of requestedParts) {
                  partsAvailability[partNumber] = {
                    partNumber,
                    pickupDisplay: 'unavailable',
                    storeSelectionEnabled: false,
                    messageTypes: {
                      regular: { storePickupQuote2_0: '現在ご利用いただけません' },
                    },
                  };
                }
                return { storeNumber, storeName, state, partsAvailability };
              }),
            },
          });
        },
      };
    };

    const cooldown = new CooldownTracker({ ladder: [60] });
    const monitor = new StockMonitor({
      fetchImpl,
      cooldown,
      intervalSec: 60,
      minManualRefreshGapMs: 0,
    });

    try {
      monitor.started = true;

      // Start check #1 and pause while in flight
      const firstCheckPromise = monitor.checkNow();
      await firstPickupStarted;
      assert.equal(monitor.isChecking, true);

      // Add a new SKU mid-flight -> arms _pendingImmediateCheck
      monitor.updateSettings({ watchedParts: ['MK264J/A', 'MK274J/A', 'MJR74J/A'] });
      assert.equal(monitor._pendingImmediateCheck, true);

      // In-flight check resolves with HTTP 541 (BLOCKED)
      releaseFirstPickup();
      const r1 = await firstCheckPromise;
      assert.equal(r1.ok, false);
      assert.equal(r1.code, 'BLOCKED');
      assert.equal(monitor.cooldown.isCoolingDown(), true);
      assert.equal(
        monitor._pendingImmediateCheck,
        false,
        '_pendingImmediateCheck must be consumed/cleared even when check hits HTTP 541 cooldown',
      );
      assert.equal(
        monitor.timer,
        null,
        'no immediate follow-up timer should be armed while in BLOCKED cooldown',
      );

      // Wait for cooldown to expire and verify no stray check ran
      await new Promise((resolve) => setTimeout(resolve, 80));
      assert.equal(monitor.cooldown.isCoolingDown(), false);
      assert.equal(pickupCallCount, 1);

      // Run the next scheduled check after cooldown expiry
      await monitor._runScheduledCheck();
      assert.equal(pickupCallCount, 2);
      assert.equal(monitor._pendingImmediateCheck, false);
      assert.ok(
        monitor.nextCheckAt && monitor.nextCheckAt > Date.now() + 30_000,
        'post-cooldown check should schedule normal intervalSec, not an immediate 50ms retry',
      );

      // Wait past the 50ms immediate-check window to confirm no redundant back-to-back check fires
      await new Promise((resolve) => setTimeout(resolve, 90));
      assert.equal(
        pickupCallCount,
        2,
        'must not trigger a redundant back-to-back check after cooldown expires',
      );
    } finally {
      monitor.stop();
    }
  });
});

describe('notifier', () => {
  it('sendMacNotification passes "--" option terminator before untrusted argv strings', async () => {
    if (process.platform !== 'darwin') {
      const res = await sendMacNotification({ title: 'test', message: 'msg' });
      assert.equal(res.skipped, true);
      return;
    }

    let capturedFile = null;
    let capturedArgs = null;

    const evilTitle = '-e injected';
    const evilSub = '`whoami`';
    const evilMsg = 'line1\n"$(rm -rf /)"\\';

    const res = await sendMacNotification({
      title: evilTitle,
      subtitle: evilSub,
      message: evilMsg,
      execFileImpl: (file, args, opts, cb) => {
        capturedFile = file;
        capturedArgs = args;
        cb(null, '', '');
        return { on() {} };
      },
    });

    assert.equal(res.ok, true);
    assert.equal(capturedFile, 'osascript');
    assert.ok(Array.isArray(capturedArgs));

    // Verify `--` option terminator immediately precedes [title, message, subtitle]
    const sepIndex = capturedArgs.indexOf('--');
    assert.ok(sepIndex > 0, 'osascript args must include "--" option terminator');
    assert.equal(sepIndex, capturedArgs.length - 4);
    assert.deepEqual(capturedArgs.slice(sepIndex + 1), [evilTitle, evilMsg, evilSub]);

    // Verify AppleScript code before `--` never interpolates user input
    const scriptClauses = capturedArgs.slice(0, sepIndex).join(' ');
    assert.ok(!scriptClauses.includes(evilTitle));
    assert.ok(!scriptClauses.includes(evilMsg));
    assert.ok(!scriptClauses.includes(evilSub));
  });

  it('validateWebhookUrl and sendWebhookNotification block private/SSRF targets by default', async () => {
    const blockedUrls = [
      'http://127.0.0.1:8080/hook',
      'http://localhost/hook',
      'http://169.254.169.254/latest/meta-data/',
      'http://192.168.1.1/hook',
      'http://[::1]/hook',
    ];

    for (const url of blockedUrls) {
      const check = validateWebhookUrl(url);
      assert.equal(check.ok, false, `validateWebhookUrl should block ${url}`);

      let fetchCalled = false;
      await assert.rejects(
        () =>
          sendWebhookNotification({
            webhookUrl: url,
            title: 'Test',
            message: 'Body',
            fetchImpl: async () => {
              fetchCalled = true;
              return { status: 200, ok: true };
            },
          }),
        (err) => {
          assert.equal(err.code, 'INVALID_WEBHOOK');
          assert.equal(err.statusCode, 400);
          return true;
        },
      );
      assert.equal(fetchCalled, false, `fetchImpl must not be called for blocked URL ${url}`);
    }

    // Public HTTPS URL passes validation and sends with redirect: 'error'
    const pubCheck = validateWebhookUrl('https://hooks.example.com/notify');
    assert.equal(pubCheck.ok, true);

    let capturedOpts = null;
    const okRes = await sendWebhookNotification({
      webhookUrl: 'https://hooks.example.com/notify',
      title: 'Restock',
      message: 'In stock',
      fetchImpl: async (url, opts) => {
        capturedOpts = opts;
        return { status: 200, ok: true };
      },
    });
    assert.equal(okRes.ok, true);
    assert.equal(capturedOpts.redirect, 'error');
  });

  it('buildWebhookPayload & sendWebhookNotification format Discord, Feishu, ntfy (RFC 2047 Title), and generic payloads', async () => {
    const expectedNtfyTitle = `=?UTF-8?B?${Buffer.from('补货提醒', 'utf8').toString('base64')}?=`;
    assert.equal(encodeHeaderValue('补货提醒'), expectedNtfyTitle);
    assert.equal(encodeHeaderValue('ASCII Title 123'), 'ASCII Title 123');

    const cases = [
      {
        name: 'Discord',
        url: 'https://discord.com/api/webhooks/12345/abcdef',
        verify(headers, body) {
          assert.equal(headers['content-type'], 'application/json');
          const parsed = JSON.parse(body);
          assert.equal(parsed.content, '**补货提醒**\nApple 銀座 有货');
        },
      },
      {
        name: 'Feishu',
        url: 'https://open.feishu.cn/open-apis/bot/v2/hook/xyz',
        verify(headers, body) {
          assert.equal(headers['content-type'], 'application/json');
          const parsed = JSON.parse(body);
          assert.equal(parsed.msg_type, 'text');
          assert.equal(parsed.content.text, '补货提醒\nApple 銀座 有货');
        },
      },
      {
        name: 'ntfy',
        url: 'https://ntfy.sh/iphone-duo-tokyo',
        verify(headers, body) {
          assert.equal(headers['content-type'], 'text/plain; charset=utf-8');
          assert.equal(headers.Title, expectedNtfyTitle);
          assert.equal(body, 'Apple 銀座 有货');
        },
      },
      {
        name: 'generic',
        url: 'https://example.com/webhook',
        verify(headers, body) {
          assert.equal(headers['content-type'], 'application/json');
          const parsed = JSON.parse(body);
          assert.equal(parsed.title, '补货提醒');
          assert.equal(parsed.body, 'Apple 銀座 有货');
          assert.equal(parsed.text, '补货提醒\nApple 銀座 有货');
          assert.ok(Array.isArray(parsed.alerts));
        },
      },
    ];

    for (const tc of cases) {
      let seenHeaders = null;
      let seenBody = null;
      let seenRedirect = null;
      const result = await sendWebhookNotification({
        webhookUrl: tc.url,
        title: '补货提醒',
        message: 'Apple 銀座 有货',
        alerts: [{ storeNumber: 'R079' }],
        fetchImpl: async (url, opts) => {
          assert.equal(url, tc.url);
          assert.equal(opts.method, 'POST');
          seenRedirect = opts.redirect;
          seenHeaders = opts.headers;
          seenBody = opts.body;
          return { status: 200, ok: true };
        },
      });
      assert.equal(result.ok, true, `${tc.name} webhook should succeed`);
      assert.equal(seenRedirect, 'error');
      tc.verify(seenHeaders, seenBody);
    }

    // Verify buildWebhookPayload directly as well
    const lark = buildWebhookPayload({
      webhookUrl: 'https://open.larksuite.com/open-apis/bot/v2/hook/123',
      title: 'T',
      message: 'M',
    });
    assert.equal(lark.payload.msg_type, 'text');
  });

  it('normalizes pasted Bark V2 URLs, sends Bark V2 JSON with model buyUrl, and wires buyUrl from StockMonitor restock alerts', async () => {
    const pastedBarkUrl =
      'https://api.day.app/MyDeviceKey123/这里改成你自己的推送内容?level=critical&call=1';
    const expectedBarkUrl = 'https://api.day.app/MyDeviceKey123?level=critical&call=1';
    const whiteModel = MODELS.find((m) => m.partNumber === 'MK264J/A');
    const blueModel = MODELS.find((m) => m.partNumber === 'MK274J/A');
    assert.ok(whiteModel && whiteModel.buyUrl);
    assert.ok(blueModel && blueModel.buyUrl);

    assert.equal(isBarkUrl(pastedBarkUrl), true);
    assert.equal(normalizeBarkTargetUrl(pastedBarkUrl), expectedBarkUrl);
    assert.equal(
      normalizeBarkTargetUrl('https://bark.day.app/MyKey123/test'),
      'https://api.day.app/MyKey123',
    );

    // 1. Direct sendWebhookNotification test
    let capturedUrl = null;
    let capturedOpts = null;
    const directRes = await sendWebhookNotification({
      webhookUrl: pastedBarkUrl,
      title: '🎉 关东圈 Apple Store 补货提醒',
      message: 'Apple 銀座｜iPhone Duo 512GB 白色（スターホワイト）｜本日受取り可能',
      alerts: [{ storeNumber: 'R079', partNumber: 'MK264J/A', buyUrl: whiteModel.buyUrl }],
      fetchImpl: async (url, opts) => {
        capturedUrl = url;
        capturedOpts = opts;
        return {
          status: 200,
          ok: true,
          async json() {
            return { code: 200, message: 'success' };
          },
        };
      },
    });

    assert.equal(directRes.ok, true);
    assert.equal(directRes.status, 200);
    assert.equal(capturedUrl, expectedBarkUrl);
    assert.equal(capturedOpts.method, 'POST');
    assert.equal(capturedOpts.redirect, 'error');
    assert.equal(capturedOpts.headers['content-type'], 'application/json');

    const directBody = JSON.parse(capturedOpts.body);
    assert.deepEqual(directBody, {
      title: '🎉 关东圈 Apple Store 补货提醒',
      body: 'Apple 銀座｜iPhone Duo 512GB 白色（スターホワイト）｜本日受取り可能',
      group: 'iphone-duo-stock',
      level: 'critical',
      sound: 'bell',
      isArchive: '1',
      url: whiteModel.buyUrl,
    });

    // 2. End-to-end StockMonitor -> sendWebhookNotification verifying buyUrl propagation
    const barkRequests = [];
    const baseFetch = makeMockFetch([
      makePickupPayload({}),
      makePickupPayload({ R079: { 'MK274J/A': 'available' } }),
    ]);
    const fetchImpl = async (url, opts) => {
      if (url.startsWith('https://api.day.app/')) {
        barkRequests.push({ url, opts });
        return {
          status: 200,
          ok: true,
          async json() {
            return { code: 200, message: 'success' };
          },
        };
      }
      return baseFetch(url, opts);
    };

    const monitor = new StockMonitor({
      fetchImpl,
      minManualRefreshGapMs: 0,
      webhookUrl: pastedBarkUrl,
    });

    const restockEvents = [];
    monitor.on('restock', (payload) => restockEvents.push(payload));

    await monitor.checkNow();
    assert.equal(barkRequests.length, 0);

    await monitor.checkNow();
    assert.equal(restockEvents.length, 1);
    assert.equal(restockEvents[0].alerts[0].partNumber, 'MK274J/A');
    assert.equal(restockEvents[0].alerts[0].buyUrl, blueModel.buyUrl);

    assert.equal(barkRequests.length, 1);
    assert.equal(barkRequests[0].url, expectedBarkUrl);
    const monitorBarkBody = JSON.parse(barkRequests[0].opts.body);
    assert.equal(monitorBarkBody.title, '🎉 关东圈 Apple Store 补货提醒');
    assert.match(monitorBarkBody.body, /Apple 銀座/);
    assert.equal(monitorBarkBody.group, 'iphone-duo-stock');
    assert.equal(monitorBarkBody.level, 'critical');
    assert.equal(monitorBarkBody.sound, 'bell');
    assert.equal(monitorBarkBody.isArchive, '1');
    assert.equal(monitorBarkBody.url, blueModel.buyUrl);
  });

  it('handles Bark JSON error responses on both HTTP 200 and HTTP 400 as { ok: false }', async () => {
    const barkUrl = 'https://api.day.app/MyDeviceKey123';

    // Case 1: Bark returns HTTP 200 with JSON error body { code: 400, message: "device key is empty" }
    const resHttp200Err = await sendWebhookNotification({
      webhookUrl: barkUrl,
      title: 'Test',
      message: 'Body',
      fetchImpl: async () => ({
        status: 200,
        ok: true,
        async json() {
          return { code: 400, message: 'device key is empty' };
        },
      }),
    });
    assert.equal(resHttp200Err.ok, false);
    assert.equal(resHttp200Err.status, 200);
    assert.match(resHttp200Err.message, /device key is empty/);

    // Case 2: Bark returns HTTP 400 with JSON error body { code: 400, message: "device key is empty" }
    const resHttp400Err = await sendWebhookNotification({
      webhookUrl: barkUrl,
      title: 'Test',
      message: 'Body',
      fetchImpl: async () => ({
        status: 400,
        ok: false,
        async json() {
          return { code: 400, message: 'device key is empty' };
        },
      }),
    });
    assert.equal(resHttp400Err.ok, false);
    assert.equal(resHttp400Err.status, 400);
  });
});
