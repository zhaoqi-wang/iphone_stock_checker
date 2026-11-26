'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { MODEL_PART_NUMBERS } = require('../src/config');
const { StockMonitor } = require('../src/monitor');
const { createAppServer, MAX_BODY_BYTES } = require('../src/server');

function makePickupResponse() {
  return {
    status: 200,
    ok: true,
    async text() {
      return JSON.stringify({
        head: { status: '200' },
        body: {
          stores: [
            {
              storeNumber: 'R718',
              storeName: '丸の内',
              state: '東京都',
              partsAvailability: {
                'MK264J/A': { partNumber: 'MK264J/A', pickupDisplay: 'unavailable', storeSelectionEnabled: false },
                'MK274J/A': { partNumber: 'MK274J/A', pickupDisplay: 'unavailable', storeSelectionEnabled: false },
              },
            },
            {
              storeNumber: 'R079',
              storeName: '銀座',
              state: '東京都',
              partsAvailability: {
                'MK264J/A': { partNumber: 'MK264J/A', pickupDisplay: 'unavailable', storeSelectionEnabled: false },
                'MK274J/A': { partNumber: 'MK274J/A', pickupDisplay: 'unavailable', storeSelectionEnabled: false },
              },
            },
          ],
        },
      });
    },
  };
}

function makeDefaultFetch() {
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
    return makePickupResponse();
  };
}

async function withAppServer({ allowPrivateWebhook = false, fetchImpl = makeDefaultFetch() } = {}, fn) {
  const monitor = new StockMonitor({
    fetchImpl,
    minManualRefreshGapMs: 0,
    allowPrivateWebhook,
  });

  const server = createAppServer({
    monitor,
    publicDir: path.join(__dirname, '..', 'public'),
    allowPrivateWebhook,
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    return await fn({ monitor, server, port, baseUrl });
  } finally {
    monitor.stop();
    await new Promise((resolve) => server.close(resolve));
  }
}

function rawHttpRequest({ port, method = 'GET', path: rawPath, headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: rawPath, method, headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

async function waitForCondition(predicate, timeoutMs = 500, stepMs = 10) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  return predicate();
}

describe('createAppServer integration', () => {
  it('serves /, /styles.css, and /app.js with 200 and UTF-8 content types', async () => {
    await withAppServer({}, async ({ baseUrl }) => {
      const indexRes = await fetch(`${baseUrl}/`);
      assert.equal(indexRes.status, 200);
      assert.match(indexRes.headers.get('content-type'), /text\/html;\s*charset=utf-8/i);
      const html = await indexRes.text();
      assert.match(html, /iPhone Duo/);

      const cssRes = await fetch(`${baseUrl}/styles.css`);
      assert.equal(cssRes.status, 200);
      assert.match(cssRes.headers.get('content-type'), /text\/css;\s*charset=utf-8/i);

      const jsRes = await fetch(`${baseUrl}/app.js`);
      assert.equal(jsRes.status, 200);
      assert.match(jsRes.headers.get('content-type'), /javascript;\s*charset=utf-8/i);
    });
  });

  it('blocks path traversal attempts and never leaks files outside public/', async () => {
    await withAppServer({}, async ({ port }) => {
      for (const attackPath of ['/../package.json', '/%2e%2e/package.json', '/%2e%2e/%2e%2e/etc/passwd']) {
        const res = await rawHttpRequest({ port, method: 'GET', path: attackPath });
        assert.ok(
          res.status === 403 || res.status === 404,
          `expected 403/404 for ${attackPath}, got ${res.status}`,
        );
        assert.ok(!res.body.includes('"iphone_stock_checker"'), `leaked package.json for ${attackPath}`);
      }
    });
  });

  it('handles /api/state, /api/refresh, /api/settings, /api/simulate and blocks SSRF by default', async () => {
    await withAppServer({}, async ({ baseUrl }) => {
      // GET /api/state
      const stateRes = await fetch(`${baseUrl}/api/state`);
      assert.equal(stateRes.status, 200);
      const state = await stateRes.json();
      assert.equal(state.stores.length, 6);
      const kawasaki = state.stores.find((s) => s.storeNumber === 'R710');
      assert.ok(kawasaki, '/api/state should include R710 (Apple 川崎)');
      assert.equal(kawasaki.displayName, 'Apple 川崎');
      assert.equal(kawasaki.state, '神奈川県');
      assert.equal(state.models.length, 2);

      // POST /api/refresh
      const refreshRes = await fetch(`${baseUrl}/api/refresh`, { method: 'POST' });
      assert.equal(refreshRes.status, 200);
      const refreshJson = await refreshRes.json();
      assert.equal(refreshJson.ok, true);
      assert.equal(refreshJson.state.monitor.checkCount, 1);

      // POST /api/settings (valid public HTTPS webhook)
      const setOk = await fetch(`${baseUrl}/api/settings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          enabled: true,
          intervalSec: 30,
          webhookUrl: 'https://ntfy.sh/iphone-duo-test',
        }),
      });
      assert.equal(setOk.status, 200);
      const setOkJson = await setOk.json();
      assert.equal(setOkJson.ok, true);
      assert.equal(setOkJson.state.monitor.intervalSec, 30);
      assert.equal(setOkJson.state.settings.webhookUrl, 'https://ntfy.sh/iphone-duo-test');

      // POST /api/settings (invalid interval)
      const setBad = await fetch(`${baseUrl}/api/settings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ intervalSec: -10 }),
      });
      assert.equal(setBad.status, 400);
      assert.equal((await setBad.json()).ok, false);

      // POST /api/settings (updating watchedParts over HTTP)
      const setWatchedOk = await fetch(`${baseUrl}/api/settings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          watchedParts: ['MJXG4J/A', 'MJR74J/A', 'MK264J/A'],
        }),
      });
      assert.equal(setWatchedOk.status, 200);
      const setWatchedJson = await setWatchedOk.json();
      assert.equal(setWatchedJson.ok, true);
      assert.deepEqual(setWatchedJson.state.settings.watchedParts, [
        'MK264J/A',
        'MJR74J/A',
        'MJXG4J/A',
      ]);
      assert.deepEqual(
        setWatchedJson.state.models.map((m) => m.partNumber),
        ['MK264J/A', 'MJR74J/A', 'MJXG4J/A'],
      );
      assert.equal(setWatchedJson.state.monitor.watchedPartCount, 3);
      assert.equal(setWatchedJson.state.monitor.requestsPerRound, 1);
      assert.equal(setWatchedJson.state.catalog.length, 40);

      // POST /api/settings (25 watchedParts -> requestsPerRound === 2)
      const setWatched25 = await fetch(`${baseUrl}/api/settings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ watchedParts: MODEL_PART_NUMBERS.slice(0, 25) }),
      });
      assert.equal(setWatched25.status, 200);
      const setWatched25Json = await setWatched25.json();
      assert.equal(setWatched25Json.state.monitor.watchedPartCount, 25);
      assert.equal(setWatched25Json.state.monitor.requestsPerRound, 2);

      // POST /api/settings (invalid watchedParts: empty array & unknown SKU)
      const setWatchedEmpty = await fetch(`${baseUrl}/api/settings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ watchedParts: [] }),
      });
      assert.equal(setWatchedEmpty.status, 400);
      assert.equal((await setWatchedEmpty.json()).ok, false);

      const setWatchedUnknown = await fetch(`${baseUrl}/api/settings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ watchedParts: ['FAKE99J/A'] }),
      });
      assert.equal(setWatchedUnknown.status, 400);
      assert.equal((await setWatchedUnknown.json()).ok, false);

      // Restore default 2 SKUs before simulate checks below
      await fetch(`${baseUrl}/api/settings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ watchedParts: ['MK264J/A', 'MK274J/A'] }),
      });

      // Default allowPrivateWebhook: false blocks SSRF on /api/settings & /api/test-webhook
      for (const ssrfUrl of [
        'http://127.0.0.1:8080/hook',
        'http://localhost/hook',
        'http://169.254.169.254/latest/meta-data/',
        'http://192.168.1.1/hook',
        'http://[::1]/hook',
      ]) {
        const ssrfSettings = await fetch(`${baseUrl}/api/settings`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ webhookUrl: ssrfUrl }),
        });
        assert.equal(ssrfSettings.status, 400, `/api/settings should block ${ssrfUrl}`);

        const ssrfTest = await fetch(`${baseUrl}/api/test-webhook`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ channel: 'webhook', webhookUrl: ssrfUrl }),
        });
        assert.equal(ssrfTest.status, 400, `/api/test-webhook should block ${ssrfUrl}`);
      }

      // POST /api/simulate (valid)
      const simOk = await fetch(`${baseUrl}/api/simulate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ storeNumber: 'R079', partNumber: 'MK264J/A' }),
      });
      assert.equal(simOk.status, 200);
      const simJson = await simOk.json();
      assert.equal(simJson.ok, true);
      assert.equal(simJson.state.isSimulated, true);

      // POST /api/simulate (invalid store)
      const simBad = await fetch(`${baseUrl}/api/simulate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ storeNumber: 'R000' }),
      });
      assert.equal(simBad.status, 400);
    });
  });

  it('delivers local loopback webhook when allowPrivateWebhook: true is explicitly enabled', async () => {
    const receivedWebhooks = [];
    const webhookSink = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        receivedWebhooks.push({
          method: req.method,
          headers: req.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"ok":true}');
      });
    });

    await new Promise((resolve) => webhookSink.listen(0, '127.0.0.1', resolve));
    const webhookSinkUrl = `http://127.0.0.1:${webhookSink.address().port}/hook`;

    try {
      await withAppServer({ allowPrivateWebhook: true }, async ({ baseUrl }) => {
        const setRes = await fetch(`${baseUrl}/api/settings`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ webhookUrl: webhookSinkUrl }),
        });
        assert.equal(setRes.status, 200);

        const whRes = await fetch(`${baseUrl}/api/test-webhook`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ channel: 'webhook', webhookUrl: webhookSinkUrl }),
        });
        assert.equal(whRes.status, 200);
        const whJson = await whRes.json();
        assert.equal(whJson.ok, true);
        assert.equal(receivedWebhooks.length, 1);
      });
    } finally {
      await new Promise((resolve) => webhookSink.close(resolve));
    }
  });

  it('enforces CSRF, Content-Type, body size limit, and malformed URL handling without crashing', async () => {
    await withAppServer({}, async ({ port, baseUrl }) => {
      // 1. Sec-Fetch-Site: cross-site -> 403
      const crossSite = await fetch(`${baseUrl}/api/refresh`, {
        method: 'POST',
        headers: { 'sec-fetch-site': 'cross-site' },
      });
      assert.equal(crossSite.status, 403);

      // 2. Mismatched Origin -> 403
      const badOrigin = await fetch(`${baseUrl}/api/settings`, {
        method: 'POST',
        headers: {
          origin: 'http://evil.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ enabled: false }),
      });
      assert.equal(badOrigin.status, 403);

      // 3. Non-JSON Content-Type: text/plain with body -> 415
      const badContentType = await fetch(`${baseUrl}/api/settings`, {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: '{"enabled":false}',
      });
      assert.equal(badContentType.status, 415);

      // 4. Oversized body (> MAX_BODY_BYTES) -> 413
      const hugePayload = JSON.stringify({ webhookUrl: 'x'.repeat(MAX_BODY_BYTES + 1024) });
      const tooLarge = await fetch(`${baseUrl}/api/settings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: hugePayload,
      });
      assert.equal(tooLarge.status, 413);

      // 5. Malformed URL GET //:: -> 400 (and server remains alive!)
      const malformed = await rawHttpRequest({ port, method: 'GET', path: '//::' });
      assert.equal(malformed.status, 400);

      // Server is still healthy after malformed URL
      const healthRes = await fetch(`${baseUrl}/api/state`);
      assert.equal(healthRes.status, 200);
    });
  });

  it('streams initial state and live restock events over /api/stream SSE and cleans up deterministically', async () => {
    await withAppServer({}, async ({ monitor, baseUrl }) => {
      const listenersBefore = monitor.listenerCount('state');
      const receivedEvents = [];
      let buffer = '';

      await new Promise((resolve, reject) => {
        const req = http.get(`${baseUrl}/api/stream`, (res) => {
          assert.equal(res.statusCode, 200);
          assert.match(res.headers['content-type'], /text\/event-stream/i);

          let triggeredSim = false;

          res.on('data', (chunk) => {
            buffer += chunk.toString('utf8');
            let sep;
            while ((sep = buffer.indexOf('\n\n')) !== -1) {
              const frame = buffer.slice(0, sep);
              buffer = buffer.slice(sep + 2);
              if (!frame.trim() || frame.startsWith(':')) continue;

              let eventName = 'message';
              let dataLine = '';
              for (const line of frame.split('\n')) {
                if (line.startsWith('event:')) eventName = line.slice(6).trim();
                if (line.startsWith('data:')) dataLine += line.slice(5).trim();
              }
              receivedEvents.push({ event: eventName, data: JSON.parse(dataLine) });

              if (!triggeredSim && eventName === 'state') {
                triggeredSim = true;
                fetch(`${baseUrl}/api/simulate`, {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ storeNumber: 'R079', partNumber: 'MK264J/A' }),
                }).catch(reject);
              }

              if (eventName === 'restock') {
                req.destroy();
                resolve();
                return;
              }
            }
          });

          res.on('error', () => {
            /* expected on req.destroy() */
          });
        });
        req.on('error', (err) => {
          if (err.code !== 'ECONNRESET') reject(err);
        });
      });

      assert.ok(receivedEvents.some((e) => e.event === 'state'), 'should receive initial state event');
      const restockEvt = receivedEvents.find((e) => e.event === 'restock');
      assert.ok(restockEvt, 'should receive live restock event');
      assert.equal(restockEvt.data.simulated, true);
      assert.equal(restockEvt.data.alerts[0].storeNumber, 'R079');

      // Deterministically poll listenerCount('state') up to 500ms for cleanup
      const cleanedUp = await waitForCondition(
        () =>
          monitor.listenerCount('state') === listenersBefore &&
          monitor.listenerCount('restock') === 0,
        500,
      );
      assert.equal(cleanedUp, true, 'SSE listeners should be cleaned up promptly after disconnect');
    });
  });

  it('verifies public/app.js syntax, removes hardcoded 2026/12/24 date, and aligns with backend schema', () => {
    const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

    // Must not contain hardcoded '2026/12/24' date
    assert.equal(appJs.includes('2026/12/24'), false, 'public/app.js must not contain hardcoded 2026/12/24');

    // Must parse cleanly as valid JavaScript
    assert.doesNotThrow(() => new vm.Script(appJs, { filename: 'public/app.js' }));

    // Verify STORE_ORDER in public/app.js includes '川崎'
    assert.match(
      appJs,
      /STORE_ORDER\s*=\s*\[[^\]]*['"]川崎['"][^\]]*\]/,
      "public/app.js STORE_ORDER should include '川崎'",
    );

    const monitor = new StockMonitor({ fetchImpl: makeDefaultFetch() });
    const snapshot = monitor.getState();

    // Verify all API routes used by app.js exist in server contract
    for (const route of ['/api/state', '/api/stream', '/api/refresh', '/api/settings', '/api/simulate', '/api/test-webhook']) {
      assert.ok(appJs.includes(route), `public/app.js should reference ${route}`);
    }

    // Verify top-level snapshot keys consumed by normalizeState (including 40-SKU catalog & seriesCatalog)
    for (const key of ['updatedAt', 'lastCheckedAt', 'nextCheckAt', 'isChecking', 'isSimulated', 'monitor', 'settings', 'catalog', 'seriesCatalog', 'historySummary', 'models', 'stores', 'events']) {
      assert.ok(Object.prototype.hasOwnProperty.call(snapshot, key), `state missing ${key}`);
      assert.ok(appJs.includes(key), `public/app.js should handle state.${key}`);
    }

    // Verify 40-SKU catalog, picker modal, watchedParts, requestsPerRound, and 6-color palette support
    assert.equal(snapshot.catalog.length, 40);
    assert.equal(snapshot.seriesCatalog.length, 3);
    for (const token of ['watchedParts', 'requestsPerRound', 'modelPickerModal', 'openPickerBtn']) {
      assert.ok(appJs.includes(token), `public/app.js should support ${token}`);
    }
    for (const colorKey of ['white', 'blue', 'burgundy', 'glacier', 'silver', 'black']) {
      assert.ok(appJs.includes(`'${colorKey}'`), `public/app.js should support 6-color key '${colorKey}'`);
    }

    // Verify model & store part fields
    assert.ok(snapshot.models.every((m) => m.partNumber && m.colorKey && m.priceFormatted && m.buyUrl));
    assert.ok(snapshot.stores.every((s) => s.storeNumber && s.displayName && Array.isArray(s.parts)));
  });

  it('serves /history, /history/, and /history.js with 200 and proper UTF-8 content types', async () => {
    await withAppServer({}, async ({ baseUrl }) => {
      for (const route of ['/history', '/history/']) {
        const res = await fetch(`${baseUrl}${route}`);
        assert.equal(res.status, 200, `${route} should return 200`);
        assert.match(res.headers.get('content-type'), /text\/html;\s*charset=utf-8/i);
        const html = await res.text();
        assert.match(html, /补货历史分析/);
        assert.match(html, /\/history\.js/);
      }

      const jsRes = await fetch(`${baseUrl}/history.js`);
      assert.equal(jsRes.status, 200);
      assert.match(jsRes.headers.get('content-type'), /javascript;\s*charset=utf-8/i);
    });
  });

  it('serves /api/history and enforces CSRF on /api/history/clear-simulated while keeping real records intact', async () => {
    let realInStock = true;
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
      return {
        status: 200,
        ok: true,
        async text() {
          return JSON.stringify({
            head: { status: '200' },
            body: {
              stores: [
                {
                  storeNumber: 'R710',
                  storeName: '川崎',
                  state: '神奈川県',
                  partsAvailability: {
                    'MK264J/A': {
                      partNumber: 'MK264J/A',
                      pickupDisplay: realInStock ? 'available' : 'unavailable',
                      storeSelectionEnabled: realInStock,
                    },
                    'MK274J/A': {
                      partNumber: 'MK274J/A',
                      pickupDisplay: 'unavailable',
                      storeSelectionEnabled: false,
                    },
                  },
                },
              ],
            },
          });
        },
      };
    };

    await withAppServer({ fetchImpl }, async ({ baseUrl }) => {
      // 1. Watch MK264J/A (iPhone Duo), MJR74J/A (iPhone 18 Pro), and MJXG4J/A (iPhone 18 Pro Max)
      const watchRes = await fetch(`${baseUrl}/api/settings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ watchedParts: ['MK264J/A', 'MJR74J/A', 'MJXG4J/A'] }),
      });
      assert.equal(watchRes.status, 200);

      // 2. Trigger a real restock via /api/refresh
      const refreshRes = await fetch(`${baseUrl}/api/refresh`, { method: 'POST' });
      assert.equal(refreshRes.status, 200);

      // 3. Trigger a simulated restock for iPhone 18 Pro Max (MJXG4J/A) via /api/simulate
      const simRes = await fetch(`${baseUrl}/api/simulate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ storeNumber: 'R079', partNumber: 'MJXG4J/A' }),
      });
      assert.equal(simRes.status, 200);

      // 4. GET /api/history returns { ok: true, counts, records, stores, models (40), seriesCatalog, watchedParts }
      const histRes = await fetch(`${baseUrl}/api/history`);
      assert.equal(histRes.status, 200);
      const hist = await histRes.json();
      assert.equal(hist.ok, true);
      assert.deepEqual(hist.counts, { totalReal: 1, totalSimulated: 1, activeInStock: 1 });
      assert.equal(hist.records.length, 2);
      assert.equal(hist.stores.length, 6);
      assert.equal(hist.models.length, 40);
      assert.equal(hist.seriesCatalog.length, 3);
      assert.deepEqual(hist.watchedParts, ['MK264J/A', 'MJR74J/A', 'MJXG4J/A']);
      assert.ok(hist.updatedAt);

      // Verify series & capacity fields on both real (iPhone Duo) and simulated (iPhone 18 Pro Max) records
      const realRec = hist.records.find((r) => !r.simulated);
      const simRec = hist.records.find((r) => r.simulated);
      assert.equal(realRec.partNumber, 'MK264J/A');
      assert.equal(realRec.series, 'iphone-duo');
      assert.equal(realRec.capacity, '512GB');
      assert.equal(simRec.partNumber, 'MJXG4J/A');
      assert.equal(simRec.series, 'iphone-18-pro-max');
      assert.equal(simRec.capacity, '1TB');

      // 4. POST /api/history/clear-simulated enforces CSRF
      const crossSiteRes = await fetch(`${baseUrl}/api/history/clear-simulated`, {
        method: 'POST',
        headers: { 'sec-fetch-site': 'cross-site' },
      });
      assert.equal(crossSiteRes.status, 403);

      const badOriginRes = await fetch(`${baseUrl}/api/history/clear-simulated`, {
        method: 'POST',
        headers: { origin: 'http://evil.example' },
      });
      assert.equal(badOriginRes.status, 403);

      // 5. Same-origin POST /api/history/clear-simulated clears only simulated records
      const clearRes = await fetch(`${baseUrl}/api/history/clear-simulated`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(clearRes.status, 200);
      const cleared = await clearRes.json();
      assert.equal(cleared.ok, true);
      assert.equal(cleared.removed, 1);
      assert.deepEqual(cleared.counts, { totalReal: 1, totalSimulated: 0, activeInStock: 1 });
      assert.equal(cleared.records.length, 1);
      assert.equal(cleared.records[0].simulated, false);
      assert.equal(cleared.records[0].storeNumber, 'R710');
      assert.equal(cleared.records[0].stillInStock, true);

      // Confirm persisted state via GET /api/history
      const afterRes = await fetch(`${baseUrl}/api/history`);
      const after = await afterRes.json();
      assert.equal(after.records.length, 1);
      assert.equal(after.records[0].simulated, false);
    });
  });

  it('emits event: history over /api/stream for real restock, simulated restock, and clear-simulated, and cleans up listener on disconnect', async () => {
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
      return {
        status: 200,
        ok: true,
        async text() {
          return JSON.stringify({
            head: { status: '200' },
            body: {
              stores: [
                {
                  storeNumber: 'R718',
                  storeName: '丸の内',
                  state: '東京都',
                  partsAvailability: {
                    'MK264J/A': {
                      partNumber: 'MK264J/A',
                      pickupDisplay: 'available',
                      storeSelectionEnabled: true,
                    },
                    'MK274J/A': {
                      partNumber: 'MK274J/A',
                      pickupDisplay: 'unavailable',
                      storeSelectionEnabled: false,
                    },
                  },
                },
              ],
            },
          });
        },
      };
    };

    await withAppServer({ fetchImpl }, async ({ monitor, baseUrl }) => {
      const stateListenersBefore = monitor.listenerCount('state');
      const restockListenersBefore = monitor.listenerCount('restock');
      const historyListenersBefore = monitor.listenerCount('history');

      const historyEvents = [];
      let buffer = '';

      await new Promise((resolve, reject) => {
        const req = http.get(`${baseUrl}/api/stream`, (res) => {
          assert.equal(res.statusCode, 200);
          let step = 0;

          res.on('data', (chunk) => {
            buffer += chunk.toString('utf8');
            let sep;
            while ((sep = buffer.indexOf('\n\n')) !== -1) {
              const frame = buffer.slice(0, sep);
              buffer = buffer.slice(sep + 2);
              if (!frame.trim() || frame.startsWith(':')) continue;

              let eventName = 'message';
              let dataLine = '';
              for (const line of frame.split('\n')) {
                if (line.startsWith('event:')) eventName = line.slice(6).trim();
                if (line.startsWith('data:')) dataLine += line.slice(5).trim();
              }
              const parsed = JSON.parse(dataLine);

              if (step === 0 && eventName === 'state') {
                step = 1;
                // Step 1: trigger real restock
                fetch(`${baseUrl}/api/refresh`, { method: 'POST' }).catch(reject);
              } else if (eventName === 'history') {
                historyEvents.push(parsed);
                if (step === 1) {
                  step = 2;
                  // Step 2: trigger simulated restock
                  fetch(`${baseUrl}/api/simulate`, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ storeNumber: 'R079', partNumber: 'MK274J/A' }),
                  }).catch(reject);
                } else if (step === 2) {
                  step = 3;
                  // Step 3: clear simulated history
                  fetch(`${baseUrl}/api/history/clear-simulated`, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: '{}',
                  }).catch(reject);
                } else if (step === 3) {
                  req.destroy();
                  resolve();
                  return;
                }
              }
            }
          });

          res.on('error', () => {
            /* expected on req.destroy() */
          });
        });
        req.on('error', (err) => {
          if (err.code !== 'ECONNRESET') reject(err);
        });
      });

      assert.equal(historyEvents.length, 3, 'should receive history SSE event for real restock, simulate, and clear-simulated');
      assert.deepEqual(historyEvents[0].counts, { totalReal: 1, totalSimulated: 0, activeInStock: 1 });
      assert.deepEqual(historyEvents[1].counts, { totalReal: 1, totalSimulated: 1, activeInStock: 1 });
      assert.deepEqual(historyEvents[2].counts, { totalReal: 1, totalSimulated: 0, activeInStock: 1 });

      const cleanedUp = await waitForCondition(
        () =>
          monitor.listenerCount('state') === stateListenersBefore &&
          monitor.listenerCount('restock') === restockListenersBefore &&
          monitor.listenerCount('history') === historyListenersBefore,
        500,
      );
      assert.equal(cleanedUp, true, 'SSE state, restock, and history listeners should all be cleaned up on disconnect');
    });
  });

  it('suppresses history SSE on unchanged-quote heartbeat, emits history SSE when quote changes or session closes, and keeps historySummary in sync', async () => {
    const steps = [
      { available: true, quote: '本日受取り可能' },
      { available: true, quote: '本日受取り可能' }, // unchanged heartbeat -> no history SSE
      { available: true, quote: '明日受取り可能' }, // quote changed -> emits history SSE
      { available: false, quote: '現在ご利用いただけません' }, // closed -> emits history SSE
    ];
    let stepIdx = 0;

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
      const current = steps[Math.min(stepIdx, steps.length - 1)];
      stepIdx += 1;
      return {
        status: 200,
        ok: true,
        async text() {
          return JSON.stringify({
            head: { status: '200' },
            body: {
              stores: [
                {
                  storeNumber: 'R079',
                  storeName: '銀座',
                  state: '東京都',
                  partsAvailability: {
                    'MK264J/A': {
                      partNumber: 'MK264J/A',
                      pickupDisplay: current.available ? 'available' : 'unavailable',
                      storeSelectionEnabled: current.available,
                      messageTypes: {
                        regular: { storePickupQuote2_0: current.quote },
                      },
                    },
                    'MK274J/A': {
                      partNumber: 'MK274J/A',
                      pickupDisplay: 'unavailable',
                      storeSelectionEnabled: false,
                    },
                  },
                },
              ],
            },
          });
        },
      };
    };

    await withAppServer({ fetchImpl }, async ({ monitor, baseUrl }) => {
      const historyListenersBefore = monitor.listenerCount('history');
      const historyEvents = [];
      let buffer = '';

      // Open SSE stream and drive all 4 refreshes sequentially once initial state arrives
      let sseReq;
      const connected = new Promise((resolve, reject) => {
        sseReq = http.get(`${baseUrl}/api/stream`, (res) => {
          assert.equal(res.statusCode, 200);
          let sawInitialState = false;

          res.on('data', (chunk) => {
            buffer += chunk.toString('utf8');
            let sep;
            while ((sep = buffer.indexOf('\n\n')) !== -1) {
              const frame = buffer.slice(0, sep);
              buffer = buffer.slice(sep + 2);
              if (!frame.trim() || frame.startsWith(':')) continue;

              let eventName = 'message';
              let dataLine = '';
              for (const line of frame.split('\n')) {
                if (line.startsWith('event:')) eventName = line.slice(6).trim();
                if (line.startsWith('data:')) dataLine += line.slice(5).trim();
              }
              const parsed = JSON.parse(dataLine);

              if (!sawInitialState && eventName === 'state') {
                sawInitialState = true;
                resolve();
              } else if (eventName === 'history') {
                historyEvents.push(parsed);
              }
            }
          });
          res.on('error', () => {
            /* expected on destroy */
          });
        });
        sseReq.on('error', (err) => {
          if (err.code !== 'ECONNRESET') reject(err);
        });
      });

      await connected;

      // 1. Initial restock -> emits history event #1
      const r1 = await fetch(`${baseUrl}/api/refresh`, { method: 'POST' });
      assert.equal(r1.status, 200);
      assert.equal(await waitForCondition(() => historyEvents.length === 1, 500), true);
      assert.equal(historyEvents[0].records[0].quote, '本日受取り可能');
      assert.equal(historyEvents[0].records[0].stillInStock, true);

      // 2. Unchanged heartbeat -> NO new history event
      const r2 = await fetch(`${baseUrl}/api/refresh`, { method: 'POST' });
      assert.equal(r2.status, 200);
      const r2Json = await r2.json();
      assert.deepEqual(r2Json.state.historySummary, {
        totalReal: 1,
        totalSimulated: 0,
        activeInStock: 1,
      });

      // 3. Changed quote heartbeat -> emits history event #2
      const r3 = await fetch(`${baseUrl}/api/refresh`, { method: 'POST' });
      assert.equal(r3.status, 200);
      assert.equal(await waitForCondition(() => historyEvents.length === 2, 500), true);
      assert.equal(historyEvents[1].records.length, 1);
      assert.equal(historyEvents[1].records[0].quote, '明日受取り可能');
      assert.equal(historyEvents[1].records[0].stillInStock, true);

      // 4. Sold out -> emits history event #3
      const r4 = await fetch(`${baseUrl}/api/refresh`, { method: 'POST' });
      assert.equal(r4.status, 200);
      const r4Json = await r4.json();
      assert.deepEqual(r4Json.state.historySummary, {
        totalReal: 1,
        totalSimulated: 0,
        activeInStock: 0,
      });
      assert.equal(await waitForCondition(() => historyEvents.length === 3, 500), true);
      assert.equal(historyEvents[2].records.length, 1);
      assert.equal(historyEvents[2].records[0].stillInStock, false);
      assert.equal(typeof historyEvents[2].records[0].durationMs, 'number');

      sseReq.destroy();
      const cleanedUp = await waitForCondition(
        () => monitor.listenerCount('history') === historyListenersBefore,
        500,
      );
      assert.equal(cleanedUp, true);
    });
  });

  it('verifies public/history.js syntax and schema alignment with /api/history', () => {
    const historyJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'history.js'), 'utf8');

    // Must parse cleanly as valid JavaScript
    assert.doesNotThrow(() => new vm.Script(historyJs, { filename: 'public/history.js' }));

    // Verify all API routes used by history.js exist in server contract
    for (const route of ['/api/history', '/api/stream', '/api/simulate', '/api/history/clear-simulated']) {
      assert.ok(historyJs.includes(route), `public/history.js should reference ${route}`);
    }

    // Verify schema alignment with monitor.getHistoryPayload()
    const monitor = new StockMonitor({ fetchImpl: makeDefaultFetch() });
    monitor.historyStore.recordSimulated(
      {
        storeNumber: 'R079',
        storeName: '銀座',
        displayName: 'Apple 銀座',
        partNumber: 'MK264J/A',
        modelName: 'iPhone Duo 512GB 白色（スターホワイト）',
        quote: '模拟测试',
      },
      monitor.stores[1],
      monitor.models[0],
      '2026-05-01T00:00:00.000Z',
    );
    const payload = monitor.getHistoryPayload();

    for (const key of ['updatedAt', 'counts', 'records', 'stores', 'models', 'seriesCatalog', 'watchedParts']) {
      assert.ok(Object.prototype.hasOwnProperty.call(payload, key), `/api/history payload missing ${key}`);
    }
    assert.equal(payload.models.length, 40);
    assert.equal(payload.seriesCatalog.length, 3);
    for (const token of ['seriesCatalog', 'watchedParts']) {
      assert.ok(historyJs.includes(token), `public/history.js should support ${token}`);
    }
    for (const colorKey of ['white', 'blue', 'burgundy', 'glacier', 'silver', 'black']) {
      assert.ok(historyJs.includes(`'${colorKey}'`), `public/history.js should support 6-color key '${colorKey}'`);
    }
    for (const countKey of ['totalReal', 'totalSimulated', 'activeInStock']) {
      assert.ok(Object.prototype.hasOwnProperty.call(payload.counts, countKey), `counts missing ${countKey}`);
      assert.ok(historyJs.includes(countKey), `public/history.js should handle counts.${countKey}`);
    }
    const sample = payload.records[0];
    for (const field of [
      'id',
      'storeNumber',
      'storeName',
      'displayName',
      'state',
      'partNumber',
      'series',
      'capacity',
      'colorKey',
      'colorCn',
      'quote',
      'buyUrl',
      'detectedAt',
      'lastSeenInStockAt',
      'soldOutAt',
      'durationMs',
      'durationApproximate',
      'stillInStock',
      'simulated',
    ]) {
      assert.ok(Object.prototype.hasOwnProperty.call(sample, field), `record missing ${field}`);
      assert.ok(historyJs.includes(field), `public/history.js should handle record.${field}`);
    }
  });
});
