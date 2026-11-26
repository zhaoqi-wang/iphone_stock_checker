'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { MODELS, KANTO_STORES } = require('../src/config');
const { HistoryStore, HISTORY_FILE_MODE } = require('../src/historyStore');
const { StockMonitor } = require('../src/monitor');

const MODEL_BY_PART = new Map(MODELS.map((m) => [m.partNumber, m]));

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iphone-history-test-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function withTempDirAsync(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iphone-history-test-'));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function makeMonitorStores(overridesByStore = {}) {
  return KANTO_STORES.map((meta) => {
    const spec = overridesByStore[meta.storeNumber] || {};
    return {
      ...meta,
      parts: MODELS.map((model) => {
        const entry = spec[model.partNumber];
        const availability = typeof entry === 'string' ? entry : entry?.availability || 'out_of_stock';
        const quote =
          typeof entry === 'object' && entry !== null && entry.quote
            ? entry.quote
            : availability === 'in_stock'
              ? '本日受取り可能'
              : '暂无现货';
        return {
          partNumber: model.partNumber,
          modelName: model.name,
          colorKey: model.colorKey,
          availability,
          quote,
        };
      }),
    };
  });
}

function makeApplePickupPayload(overridesByStore = {}) {
  return {
    head: { status: '200' },
    body: {
      stores: KANTO_STORES.map((meta) => {
        const spec = overridesByStore[meta.storeNumber] || {};
        const white = spec['MK264J/A'] || 'unavailable';
        const blue = spec['MK274J/A'] || 'unavailable';
        return {
          storeNumber: meta.storeNumber,
          storeName: meta.storeName,
          state: meta.state,
          partsAvailability: {
            'MK264J/A': {
              partNumber: 'MK264J/A',
              pickupDisplay: white,
              storeSelectionEnabled: white === 'available',
              messageTypes: {
                regular: {
                  storePickupQuote2_0:
                    white === 'available' ? '本日受取り可能' : '現在ご利用いただけません',
                },
              },
            },
            'MK274J/A': {
              partNumber: 'MK274J/A',
              pickupDisplay: blue,
              storeSelectionEnabled: blue === 'available',
              messageTypes: {
                regular: {
                  storePickupQuote2_0:
                    blue === 'available' ? '本日受取り可能' : '現在ご利用いただけません',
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
          return JSON.stringify({ body: { content: [] } });
        },
      };
    }

    const step = sequence[Math.min(idx, sequence.length - 1)];
    idx += 1;
    return {
      status: 200,
      ok: true,
      async text() {
        return JSON.stringify(step);
      },
    };
  };
}

describe('HistoryStore', () => {
  it('opens a real session, distinguishes unchanged vs changed-quote heartbeats, and closes with exact durationMs', () => {
    const store = new HistoryStore();

    const t0 = '2026-05-01T01:00:00.000Z';
    const t1 = '2026-05-01T01:02:00.000Z';
    const t2 = '2026-05-01T01:04:00.000Z';
    const t3 = '2026-05-01T01:05:30.000Z';

    // 1. Initial in_stock opens a real session
    const r0 = store.syncRealCheck({
      stores: makeMonitorStores({
        R079: { 'MK264J/A': { availability: 'in_stock', quote: '本日受取り可能' } },
      }),
      modelByPart: MODEL_BY_PART,
      nowIso: t0,
    });
    assert.deepEqual(r0, { changed: true, structureChanged: true });

    let records = store.getRecords();
    assert.equal(records.length, 1);
    assert.equal(records[0].storeNumber, 'R079');
    assert.equal(records[0].partNumber, 'MK264J/A');
    assert.equal(records[0].stillInStock, true);
    assert.equal(records[0].durationMs, null);
    assert.equal(records[0].soldOutAt, null);
    assert.equal(records[0].durationApproximate, false);
    assert.equal(records[0].detectedAt, t0);
    assert.equal(records[0].lastSeenInStockAt, t0);
    assert.equal(records[0].quote, '本日受取り可能');
    assert.equal(records[0].simulated, false);
    assert.deepEqual(store.getCounts(), { totalReal: 1, totalSimulated: 0, activeInStock: 1 });

    // 2a. Heartbeat with unchanged quote refreshes lastSeenInStockAt with structureChanged: false
    const r1 = store.syncRealCheck({
      stores: makeMonitorStores({
        R079: { 'MK264J/A': { availability: 'in_stock', quote: '本日受取り可能' } },
      }),
      modelByPart: MODEL_BY_PART,
      nowIso: t1,
    });
    assert.deepEqual(r1, { changed: true, structureChanged: false });

    records = store.getRecords();
    assert.equal(records.length, 1, 'should not open duplicate session on consecutive in_stock');
    assert.equal(records[0].detectedAt, t0);
    assert.equal(records[0].lastSeenInStockAt, t1);
    assert.equal(records[0].quote, '本日受取り可能');
    assert.equal(records[0].stillInStock, true);
    assert.equal(records[0].durationMs, null);

    // 2b. Heartbeat with changed quote refreshes lastSeenInStockAt & quote with structureChanged: true
    const r2 = store.syncRealCheck({
      stores: makeMonitorStores({
        R079: { 'MK264J/A': { availability: 'in_stock', quote: '明日受取り可能' } },
      }),
      modelByPart: MODEL_BY_PART,
      nowIso: t2,
    });
    assert.deepEqual(r2, { changed: true, structureChanged: true });

    records = store.getRecords();
    assert.equal(records.length, 1, 'quote change should update existing session in place');
    assert.equal(records[0].detectedAt, t0);
    assert.equal(records[0].lastSeenInStockAt, t2);
    assert.equal(records[0].quote, '明日受取り可能');
    assert.equal(records[0].stillInStock, true);
    assert.equal(records[0].durationMs, null);

    // 3. Transition to out_of_stock closes session with exact durationMs & soldOutAt
    const r3 = store.syncRealCheck({
      stores: makeMonitorStores({}),
      modelByPart: MODEL_BY_PART,
      nowIso: t3,
    });
    assert.deepEqual(r3, { changed: true, structureChanged: true });

    records = store.getRecords();
    assert.equal(records.length, 1);
    assert.equal(records[0].stillInStock, false);
    assert.equal(records[0].soldOutAt, t3);
    assert.equal(records[0].durationMs, Date.parse(t3) - Date.parse(t0)); // 5m30s = 330_000 ms
    assert.equal(records[0].durationApproximate, false);
    assert.deepEqual(store.getCounts(), { totalReal: 1, totalSimulated: 0, activeInStock: 0 });
  });

  it('enforces priority retention under maxRecords cap so simulated spam never evicts active or closed real sessions', () => {
    const store = new HistoryStore({ maxRecords: 5 });

    // Create 2 closed real sessions
    store.syncRealCheck({
      stores: makeMonitorStores({
        R224: { 'MK264J/A': 'in_stock' },
        R128: { 'MK274J/A': 'in_stock' },
      }),
      modelByPart: MODEL_BY_PART,
      nowIso: '2026-05-01T01:00:00.000Z',
    });
    store.syncRealCheck({
      stores: makeMonitorStores({}),
      modelByPart: MODEL_BY_PART,
      nowIso: '2026-05-01T01:02:00.000Z',
    });

    // Create 2 active real sessions (stillInStock: true)
    store.syncRealCheck({
      stores: makeMonitorStores({
        R079: { 'MK264J/A': 'in_stock' },
        R718: { 'MK274J/A': 'in_stock' },
      }),
      modelByPart: MODEL_BY_PART,
      nowIso: '2026-05-01T01:05:00.000Z',
    });

    assert.deepEqual(store.getCounts(), { totalReal: 4, totalSimulated: 0, activeInStock: 2 });

    // Spam 50 simulated records with newer timestamps than all real sessions
    const baseMs = Date.parse('2026-05-01T02:00:00.000Z');
    for (let i = 0; i < 50; i += 1) {
      store.recordSimulated(
        {
          storeNumber: 'R710',
          storeName: '川崎',
          displayName: 'Apple 川崎',
          partNumber: 'MK264J/A',
          modelName: MODELS[0].name,
          quote: `模拟测试 #${i}`,
        },
        KANTO_STORES[5],
        MODELS[0],
        new Date(baseMs + i * 1000).toISOString(),
      );
    }

    const records = store.getRecords();
    assert.equal(records.length, 5, 'total records should respect maxRecords = 5');
    assert.deepEqual(store.getCounts(), { totalReal: 4, totalSimulated: 1, activeInStock: 2 });

    // Both active real sessions must survive
    const activeKeys = records
      .filter((r) => !r.simulated && r.stillInStock)
      .map((r) => `${r.storeNumber}|${r.partNumber}`)
      .sort();
    assert.deepEqual(activeKeys, ['R079|MK264J/A', 'R718|MK274J/A']);

    // Both closed real sessions must survive
    const closedKeys = records
      .filter((r) => !r.simulated && !r.stillInStock)
      .map((r) => `${r.storeNumber}|${r.partNumber}`)
      .sort();
    assert.deepEqual(closedKeys, ['R128|MK274J/A', 'R224|MK264J/A']);

    // Only the newest simulated record remains in the 1 leftover slot
    const simRecords = records.filter((r) => r.simulated);
    assert.equal(simRecords.length, 1);
    assert.equal(simRecords[0].quote, '模拟测试 #49');

    // When real records fill maxRecords completely, simulated records get 0 slots
    store.syncRealCheck({
      stores: makeMonitorStores({
        R079: { 'MK264J/A': 'in_stock' },
        R718: { 'MK274J/A': 'in_stock' },
        R119: { 'MK264J/A': 'in_stock' },
      }),
      modelByPart: MODEL_BY_PART,
      nowIso: '2026-05-01T01:08:00.000Z',
    });
    store.recordSimulated(
      {
        storeNumber: 'R710',
        storeName: '川崎',
        displayName: 'Apple 川崎',
        partNumber: 'MK264J/A',
        modelName: MODELS[0].name,
        quote: '模拟测试 #overflow',
      },
      KANTO_STORES[5],
      MODELS[0],
      '2026-05-01T03:00:00.000Z',
    );
    assert.deepEqual(store.getCounts(), { totalReal: 5, totalSimulated: 0, activeInStock: 3 });

    // Active real sessions are always retained in full even if they exceed maxRecords
    const tinyStore = new HistoryStore({ maxRecords: 2 });
    tinyStore.syncRealCheck({
      stores: makeMonitorStores({
        R079: { 'MK264J/A': 'in_stock' },
        R718: { 'MK274J/A': 'in_stock' },
        R710: { 'MK264J/A': 'in_stock' },
      }),
      modelByPart: MODEL_BY_PART,
      nowIso: '2026-05-01T04:00:00.000Z',
    });
    tinyStore.recordSimulated(
      { storeNumber: 'R224', partNumber: 'MK264J/A', quote: '模拟测试' },
      KANTO_STORES[2],
      MODELS[0],
      '2026-05-01T04:01:00.000Z',
    );
    assert.deepEqual(tinyStore.getCounts(), { totalReal: 3, totalSimulated: 0, activeInStock: 3 });
  });

  it('keeps active real session open during transient availability: unknown within staleOpenWindowMs and closes with durationApproximate: true once past staleOpenWindowMs', () => {
    const staleOpenWindowMs = 10 * 60_000; // 10 minutes
    const store = new HistoryStore({ staleOpenWindowMs });

    const t0 = '2026-05-01T01:00:00.000Z';
    const t1 = '2026-05-01T01:03:00.000Z'; // +3m (within window)
    const t2 = '2026-05-01T01:05:00.000Z'; // +5m (recovers to in_stock)
    const t3 = '2026-05-01T01:12:00.000Z'; // +7m since t2 (within window)
    const t4 = '2026-05-01T01:16:00.000Z'; // +11m since t2 (past staleOpenWindowMs)

    // 1. Open real session at t0
    store.syncRealCheck({
      stores: makeMonitorStores({
        R079: { 'MK264J/A': { availability: 'in_stock', quote: '本日受取り可能' } },
      }),
      modelByPart: MODEL_BY_PART,
      nowIso: t0,
    });
    const sessionId = store.getRecords()[0].id;

    // 2. Transient 'unknown' within staleOpenWindowMs does NOT close the session
    const rUnknown1 = store.syncRealCheck({
      stores: makeMonitorStores({
        R079: { 'MK264J/A': { availability: 'unknown', quote: '未返回该门店数据' } },
      }),
      modelByPart: MODEL_BY_PART,
      nowIso: t1,
    });
    assert.deepEqual(rUnknown1, { changed: false, structureChanged: false });

    let records = store.getRecords();
    assert.equal(records.length, 1);
    assert.equal(records[0].id, sessionId);
    assert.equal(records[0].stillInStock, true);
    assert.equal(records[0].soldOutAt, null);
    assert.equal(records[0].durationMs, null);
    assert.equal(records[0].durationApproximate, false);
    assert.equal(records[0].lastSeenInStockAt, t0);

    // 3. Recovers to 'in_stock' within window -> continues the same session seamlessly
    const rRecover = store.syncRealCheck({
      stores: makeMonitorStores({
        R079: { 'MK264J/A': { availability: 'in_stock', quote: '本日受取り可能' } },
      }),
      modelByPart: MODEL_BY_PART,
      nowIso: t2,
    });
    assert.deepEqual(rRecover, { changed: true, structureChanged: false });

    records = store.getRecords();
    assert.equal(records.length, 1);
    assert.equal(records[0].id, sessionId);
    assert.equal(records[0].stillInStock, true);
    assert.equal(records[0].lastSeenInStockAt, t2);

    // 4. Goes 'unknown' again at t3 (7m after t2, still <= 10m) -> stays open
    const rUnknown2 = store.syncRealCheck({
      stores: makeMonitorStores({
        R079: { 'MK264J/A': { availability: 'unknown', quote: '未返回该门店数据' } },
      }),
      modelByPart: MODEL_BY_PART,
      nowIso: t3,
    });
    assert.deepEqual(rUnknown2, { changed: false, structureChanged: false });
    assert.equal(store.getRecords()[0].stillInStock, true);

    // 5. Still 'unknown' at t4 (11m after t2, > 10m) -> closes at lastSeenInStockAt (t2) with durationApproximate: true
    const rStale = store.syncRealCheck({
      stores: makeMonitorStores({
        R079: { 'MK264J/A': { availability: 'unknown', quote: '未返回该门店数据' } },
      }),
      modelByPart: MODEL_BY_PART,
      nowIso: t4,
    });
    assert.deepEqual(rStale, { changed: true, structureChanged: true });

    records = store.getRecords();
    assert.equal(records.length, 1);
    assert.equal(records[0].id, sessionId);
    assert.equal(records[0].stillInStock, false);
    assert.equal(records[0].soldOutAt, t2);
    assert.equal(records[0].durationMs, Date.parse(t2) - Date.parse(t0));
    assert.equal(records[0].durationApproximate, true);
  });

  it('closes stale open sessions at lastSeenInStockAt with durationApproximate: true after long offline gap', () => {
    const staleOpenWindowMs = 10 * 60_000; // 10 minutes
    const store = new HistoryStore({ staleOpenWindowMs });

    const t0 = '2026-05-01T01:00:00.000Z';
    const t1 = '2026-05-01T01:03:00.000Z';
    const tAfterGap = '2026-05-01T03:00:00.000Z'; // nearly 2 hours later (> staleOpenWindowMs)

    // Open two sessions: R079 white & R710 blue
    store.syncRealCheck({
      stores: makeMonitorStores({
        R079: { 'MK264J/A': 'in_stock' },
        R710: { 'MK274J/A': 'in_stock' },
      }),
      modelByPart: MODEL_BY_PART,
      nowIso: t0,
    });
    // Refresh both at t1
    store.syncRealCheck({
      stores: makeMonitorStores({
        R079: { 'MK264J/A': 'in_stock' },
        R710: { 'MK274J/A': 'in_stock' },
      }),
      modelByPart: MODEL_BY_PART,
      nowIso: t1,
    });

    // Stale keys should not be considered active once past staleOpenWindowMs
    assert.deepEqual(store.getActiveRealKeys(Date.parse(tAfterGap)), []);

    // Server comes back after long offline gap:
    // - R079 white is now out_of_stock -> closes at t1 with durationApproximate: true
    // - R710 blue is in_stock again -> closes old stale session at t1 (approximate) and opens a fresh session at tAfterGap
    const res = store.syncRealCheck({
      stores: makeMonitorStores({
        R710: { 'MK274J/A': 'in_stock' },
      }),
      modelByPart: MODEL_BY_PART,
      nowIso: tAfterGap,
    });
    assert.deepEqual(res, { changed: true, structureChanged: true });

    const records = store.getRecords();
    assert.equal(records.length, 3);

    const closedR079 = records.find((r) => r.storeNumber === 'R079' && r.partNumber === 'MK264J/A');
    assert.ok(closedR079);
    assert.equal(closedR079.stillInStock, false);
    assert.equal(closedR079.soldOutAt, t1);
    assert.equal(closedR079.durationMs, Date.parse(t1) - Date.parse(t0));
    assert.equal(closedR079.durationApproximate, true);

    const r710Records = records.filter((r) => r.storeNumber === 'R710' && r.partNumber === 'MK274J/A');
    assert.equal(r710Records.length, 2);

    const freshR710 = r710Records.find((r) => r.stillInStock);
    const staleR710 = r710Records.find((r) => !r.stillInStock);
    assert.ok(freshR710 && staleR710);

    assert.equal(staleR710.soldOutAt, t1);
    assert.equal(staleR710.durationMs, Date.parse(t1) - Date.parse(t0));
    assert.equal(staleR710.durationApproximate, true);

    assert.equal(freshR710.detectedAt, tAfterGap);
    assert.equal(freshR710.lastSeenInStockAt, tAfterGap);
    assert.equal(freshR710.durationMs, null);
    assert.equal(freshR710.durationApproximate, false);
  });

  it('maintains restart continuity via StockMonitor + historyFile without duplicate alerts or session splits', async () => {
    await withTempDirAsync(async (tmpDir) => {
      const historyFile = path.join(tmpDir, 'history.json');

      // Instance 1: R079 white goes in stock -> opens real session & emits 1 restock alert
      const alerts1 = [];
      const monitor1 = new StockMonitor({
        historyFile,
        fetchImpl: makeMockFetch([
          makeApplePickupPayload({ R079: { 'MK264J/A': 'available' } }),
        ]),
        minManualRefreshGapMs: 0,
      });
      monitor1.on('restock', (payload) => alerts1.push(payload));

      await monitor1.checkNow();
      assert.equal(alerts1.length, 1, 'initial restock should emit one alert');
      assert.equal(monitor1.historyStore.getRecords().length, 1);
      const originalSessionId = monitor1.historyStore.getRecords()[0].id;
      assert.equal(monitor1.historyStore.getRecords()[0].stillInStock, true);

      // Verify file was persisted to disk
      assert.ok(fs.existsSync(historyFile));

      // Instance 2 (quick restart): loads historyFile, seeds lastRealAvailability
      const alerts2 = [];
      const monitor2 = new StockMonitor({
        historyFile,
        fetchImpl: makeMockFetch([
          // First check after restart: still in stock -> NO duplicate alert, NO session split
          makeApplePickupPayload({ R079: { 'MK264J/A': 'available' } }),
          // Second check after restart: sold out -> closes original session cleanly
          makeApplePickupPayload({}),
        ]),
        minManualRefreshGapMs: 0,
      });
      monitor2.on('restock', (payload) => alerts2.push(payload));

      assert.equal(
        monitor2.lastRealAvailability.get('R079|MK264J/A'),
        'in_stock',
        'restart should seed lastRealAvailability from active persisted session',
      );

      await monitor2.checkNow();
      assert.equal(alerts2.length, 0, 'first check after quick restart must not re-alert');

      const recordsAfterCheck1 = monitor2.historyStore.getRecords();
      assert.equal(recordsAfterCheck1.length, 1, 'must not split the open session across restart');
      assert.equal(recordsAfterCheck1[0].id, originalSessionId);
      assert.equal(recordsAfterCheck1[0].stillInStock, true);

      // Second check: sold out -> closes the persisted session cleanly
      await monitor2.checkNow();
      const recordsAfterCheck2 = monitor2.historyStore.getRecords();
      assert.equal(recordsAfterCheck2.length, 1);
      assert.equal(recordsAfterCheck2[0].id, originalSessionId);
      assert.equal(recordsAfterCheck2[0].stillInStock, false);
      assert.equal(recordsAfterCheck2[0].durationApproximate, false);
      assert.equal(typeof recordsAfterCheck2[0].durationMs, 'number');
      assert.ok(recordsAfterCheck2[0].durationMs >= 0);
      assert.ok(recordsAfterCheck2[0].soldOutAt);
    });
  });

  it('keeps simulated records isolated from open real sessions, enforces 0600 permissions, and recovers from corrupt JSON', () => {
    withTempDir((tmpDir) => {
      const historyFile = path.join(tmpDir, 'restock-history.json');
      const store = new HistoryStore({ historyFile });

      const t0 = '2026-05-01T02:00:00.000Z';
      const t1 = '2026-05-01T02:01:00.000Z';
      const t2 = '2026-05-01T02:02:00.000Z';

      // Open a real in-stock session on R079 MK264J/A
      store.syncRealCheck({
        stores: makeMonitorStores({ R079: { 'MK264J/A': 'in_stock' } }),
        modelByPart: MODEL_BY_PART,
        nowIso: t0,
      });

      // Record simulated restocks for the SAME store+part and another store+part
      const sim1 = store.recordSimulated(
        {
          storeNumber: 'R079',
          storeName: '銀座',
          displayName: 'Apple 銀座',
          partNumber: 'MK264J/A',
          modelName: MODELS[0].name,
          quote: '模拟测试',
        },
        KANTO_STORES[1],
        MODELS[0],
        t1,
      );
      const sim2 = store.recordSimulated(
        {
          storeNumber: 'R710',
          storeName: '川崎',
          displayName: 'Apple 川崎',
          partNumber: 'MK274J/A',
          modelName: MODELS[1].name,
          quote: '模拟测试',
        },
        KANTO_STORES[5],
        MODELS[1],
        t1,
      );

      assert.equal(sim1.simulated, true);
      assert.equal(sim1.stillInStock, false);
      assert.equal(sim1.durationMs, 0);
      assert.equal(sim2.simulated, true);
      assert.deepEqual(store.getCounts(), { totalReal: 1, totalSimulated: 2, activeInStock: 1 });

      // Real open session must remain untouched and stillInStock
      const realBefore = store.getRecords().find((r) => !r.simulated);
      assert.ok(realBefore);
      assert.equal(realBefore.stillInStock, true);
      assert.equal(realBefore.detectedAt, t0);

      // Verify 0600 permissions on POSIX filesystems
      const stats = fs.statSync(historyFile);
      if (process.platform !== 'win32') {
        assert.equal(stats.mode & 0o777, HISTORY_FILE_MODE, 'history file should have 0600 permissions');
      }

      // Clear simulated records -> removes only simulated, keeps open real session intact
      const cleared = store.clearSimulated();
      assert.deepEqual(cleared, { removed: 2 });
      assert.deepEqual(store.getCounts(), { totalReal: 1, totalSimulated: 0, activeInStock: 1 });

      // Subsequent real check refreshes the still-open real session normally
      store.syncRealCheck({
        stores: makeMonitorStores({ R079: { 'MK264J/A': 'in_stock' } }),
        modelByPart: MODEL_BY_PART,
        nowIso: t2,
      });
      const records = store.getRecords();
      assert.equal(records.length, 1);
      assert.equal(records[0].detectedAt, t0);
      assert.equal(records[0].lastSeenInStockAt, t2);
      assert.equal(records[0].stillInStock, true);

      // Corrupt JSON file recovery: should not throw and should start empty
      const corruptFile = path.join(tmpDir, 'corrupt.json');
      fs.writeFileSync(corruptFile, '{ not valid json !!!', 'utf8');

      let recovered;
      assert.doesNotThrow(() => {
        recovered = new HistoryStore({ historyFile: corruptFile });
      });
      assert.deepEqual(recovered.getRecords(), []);
      assert.deepEqual(recovered.getCounts(), { totalReal: 0, totalSimulated: 0, activeInStock: 0 });
    });
  });

  it('populates series and capacity on real, simulated, and legacy persisted records across all 3 iPhone series', () => {
    withTempDir((tmpDir) => {
      const historyFile = path.join(tmpDir, 'series-history.json');
      const store = new HistoryStore({ historyFile });

      const duoPart = 'MK264J/A'; // iPhone Duo 512GB
      const proPart = 'MJR74J/A'; // iPhone 18 Pro 256GB Burgundy
      const proMaxPart = 'MJXG4J/A'; // iPhone 18 Pro Max 1TB Burgundy

      // Real check with SKUs from all three series
      store.syncRealCheck({
        stores: makeMonitorStores({
          R718: { [duoPart]: 'in_stock' },
          R079: { [proPart]: 'in_stock' },
          R710: { [proMaxPart]: 'in_stock' },
        }),
        modelByPart: MODEL_BY_PART,
        nowIso: '2026-05-01T05:00:00.000Z',
      });

      // Simulated record for iPhone 18 Pro Max 2TB
      const proMax2TbModel = MODEL_BY_PART.get('MJXL4J/A');
      const simProMax = store.recordSimulated(
        {
          storeNumber: 'R128',
          storeName: '新宿',
          displayName: 'Apple 新宿',
          partNumber: proMax2TbModel.partNumber,
          modelName: proMax2TbModel.name,
          quote: '模拟测试',
        },
        KANTO_STORES[3],
        proMax2TbModel,
        '2026-05-01T05:01:00.000Z',
      );
      assert.equal(simProMax.series, 'iphone-18-pro-max');
      assert.equal(simProMax.capacity, '2TB');

      const records = store.getRecords();
      const duoRec = records.find((r) => r.partNumber === duoPart);
      const proRec = records.find((r) => r.partNumber === proPart);
      const proMaxRec = records.find((r) => r.partNumber === proMaxPart);

      assert.equal(duoRec.series, 'iphone-duo');
      assert.equal(duoRec.capacity, '512GB');

      assert.equal(proRec.series, 'iphone-18-pro');
      assert.equal(proRec.capacity, '256GB');

      assert.equal(proMaxRec.series, 'iphone-18-pro-max');
      assert.equal(proMaxRec.capacity, '1TB');

      // Legacy persisted record without series/capacity should be enriched from catalog on load
      const legacyFile = path.join(tmpDir, 'legacy-history.json');
      fs.writeFileSync(
        legacyFile,
        JSON.stringify({
          records: [
            {
              id: 'legacy_1',
              storeNumber: 'R079',
              storeName: '銀座',
              partNumber: 'MJRH4J/A', // iPhone 18 Pro 1TB
              detectedAt: '2026-05-01T04:00:00.000Z',
              lastSeenInStockAt: '2026-05-01T04:05:00.000Z',
              soldOutAt: '2026-05-01T04:05:00.000Z',
              durationMs: 300_000,
              stillInStock: false,
              simulated: false,
            },
          ],
        }),
        'utf8',
      );

      const reloaded = new HistoryStore({ historyFile: legacyFile });
      const legacyRec = reloaded.getRecords()[0];
      assert.equal(legacyRec.partNumber, 'MJRH4J/A');
      assert.equal(legacyRec.series, 'iphone-18-pro');
      assert.equal(legacyRec.capacity, '1TB');
    });
  });
});
