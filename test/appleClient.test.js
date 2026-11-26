'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const {
  MODELS,
  MODEL_PART_NUMBERS,
  MAX_PARTS_PER_PICKUP_REQUEST,
  KANTO_STORES,
} = require('../src/config');
const {
  availabilityFrom,
  fetchKantoPickup,
  fetchTokyoPickup,
  fetchDeliveryEta,
  normalizeHttps,
} = require('../src/appleClient');

function mockResponse({ status = 200, ok = status >= 200 && status < 300, body = '' } = {}) {
  const textBody = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    status,
    ok,
    async text() {
      return textBody;
    },
  };
}

function makeStore(storeNumber, storeName, state, pickupDisplayByPart = {}) {
  const partsAvailability = {};
  for (const [partNumber, spec] of Object.entries(pickupDisplayByPart)) {
    const isObj = spec && typeof spec === 'object';
    const pickupDisplay = isObj ? spec.pickupDisplay : spec;
    const storeSelectionEnabled = isObj ? spec.storeSelectionEnabled : pickupDisplay === 'available';
    const quote = isObj && spec.quote ? spec.quote : pickupDisplay === 'available' ? '本日受取り可能' : '現在ご利用いただけません';

    partsAvailability[partNumber] = {
      partNumber,
      pickupDisplay,
      storeSelectionEnabled,
      pickupSearchQuote: quote,
      messageTypes: {
        regular: {
          storeSelectionEnabled,
          storePickupQuote2_0: quote,
          storePickupProductTitle: `iPhone Duo 512GB (${partNumber})`,
        },
      },
    };
  }
  return {
    storeNumber,
    storeName,
    state,
    partsAvailability,
  };
}

describe('MODELS 40-SKU catalog', () => {
  it('defines exactly 40 unique SKUs (8 iphone-duo, 16 iphone-18-pro, 16 iphone-18-pro-max) with valid priceJpy and buyUrl', () => {
    assert.equal(MODELS.length, 40);
    assert.equal(MODEL_PART_NUMBERS.length, 40);

    const uniquePartNumbers = new Set(MODELS.map((m) => m.partNumber));
    assert.equal(uniquePartNumbers.size, 40, 'all 40 partNumbers must be unique');

    const bySeries = MODELS.reduce((acc, m) => {
      acc[m.series] = (acc[m.series] || 0) + 1;
      return acc;
    }, {});
    assert.deepEqual(bySeries, {
      'iphone-duo': 8,
      'iphone-18-pro': 16,
      'iphone-18-pro-max': 16,
    });

    for (const model of MODELS) {
      assert.equal(typeof model.priceJpy, 'number', `${model.partNumber} priceJpy must be a number`);
      assert.ok(
        Number.isInteger(model.priceJpy) && model.priceJpy > 0,
        `${model.partNumber} priceJpy must be a positive integer, got ${model.priceJpy}`,
      );
      assert.equal(typeof model.buyUrl, 'string', `${model.partNumber} buyUrl must be a string`);
      assert.ok(
        model.buyUrl.startsWith('https://www.apple.com/jp/shop/buy-iphone/'),
        `${model.partNumber} buyUrl must start with https://www.apple.com/jp/shop/buy-iphone/, got ${model.buyUrl}`,
      );
    }
  });
});

describe('availabilityFrom', () => {
  it('maps Apple pickupDisplay vocabulary and handles unknown schema drift & fallback', () => {
    assert.equal(availabilityFrom('available', false), 'in_stock');
    assert.equal(availabilityFrom('AVAILABLE', null), 'in_stock');
    assert.equal(availabilityFrom('unavailable', true), 'out_of_stock');
    assert.equal(availabilityFrom('ineligible', false), 'ineligible');
    assert.equal(availabilityFrom('default', false), 'not_open');

    // Unknown schema drift
    assert.equal(availabilityFrom('something_new', true), 'unknown');
    assert.equal(availabilityFrom('backorder', false), 'unknown');

    // Missing / empty pickupDisplay falls back to storeSelectionEnabled
    assert.equal(availabilityFrom(null, true), 'in_stock');
    assert.equal(availabilityFrom('', true), 'in_stock');
    assert.equal(availabilityFrom(undefined, false), 'unknown');
    assert.equal(availabilityFrom(null, null), 'unknown');
  });
});

describe('fetchKantoPickup (and fetchTokyoPickup alias)', () => {
  it('exports fetchTokyoPickup as a backwards-compatible alias of fetchKantoPickup', () => {
    assert.strictEqual(fetchTokyoPickup, fetchKantoPickup);
  });

  it('parses { head, body: { stores } }, keeps canonical 6 Kanto stores in order + extra Kanto stores, and excludes non-Kanto stores', async () => {
    let capturedUrl = '';
    let capturedHeaders = null;

    const payload = {
      head: { status: '200' },
      body: {
        stores: [
          // Intentionally scrambled order + non-Kanto stores + extra Kanto stores
          makeStore('R119', '渋谷', '東京都', { 'MK264J/A': 'unavailable', 'MK274J/A': 'unavailable' }),
          makeStore('R710', '川崎', '神奈川県', { 'MK264J/A': 'available', 'MK274J/A': 'unavailable' }),
          makeStore('R091', '心斎橋', '大阪府', { 'MK264J/A': 'available', 'MK274J/A': 'available' }),
          makeStore('R708', '京都', '京都府', { 'MK264J/A': 'available', 'MK274J/A': 'available' }),
          makeStore('R005', '名古屋栄', '愛知県', { 'MK264J/A': 'available', 'MK274J/A': 'available' }),
          makeStore('R048', '福岡', '福岡県', { 'MK264J/A': 'available', 'MK274J/A': 'available' }),
          makeStore('R128', '新宿', '東京都', { 'MK264J/A': 'unavailable', 'MK274J/A': 'available' }),
          makeStore('R991', '千葉テスト', '千葉県', { 'MK264J/A': 'unavailable', 'MK274J/A': 'unavailable' }),
          makeStore('R992', '埼玉テスト', '埼玉県', { 'MK264J/A': 'unavailable', 'MK274J/A': 'unavailable' }),
          makeStore('R224', '表参道', '東京都', { 'MK264J/A': 'default', 'MK274J/A': 'ineligible' }),
          makeStore('R079', '銀座', '東京都', { 'MK264J/A': 'available', 'MK274J/A': 'unavailable' }),
          makeStore('R718', '丸の内', '東京都', { 'MK264J/A': 'unavailable', 'MK274J/A': 'unavailable' }),
        ],
      },
    };

    const res = await fetchKantoPickup({
      fetchImpl: async (url, opts) => {
        capturedUrl = url;
        capturedHeaders = opts.headers;
        return mockResponse({ status: 200, body: payload });
      },
    });

    assert.equal(res.ok, true);
    assert.match(capturedUrl, /pickup-message\?/);
    assert.match(capturedUrl, /location=100-0005/);
    assert.match(capturedUrl, /parts\.0=MK264J%2FA/);
    assert.match(capturedUrl, /parts\.1=MK274J%2FA/);
    assert.equal(capturedHeaders['accept-language'], 'ja-JP,ja;q=0.9');

    // Canonical 6 in exact order + extra Kanto prefecture stores at the end; non-Kanto filtered out
    assert.deepEqual(
      res.stores.map((s) => s.storeNumber),
      ['R718', 'R079', 'R224', 'R128', 'R119', 'R710', 'R991', 'R992'],
    );
    for (const excluded of ['R091', 'R708', 'R005', 'R048']) {
      assert.equal(res.stores.find((s) => s.storeNumber === excluded), undefined);
    }

    assert.equal(res.stores[0].isCanonical, true);
    const kawasaki = res.stores[5];
    assert.equal(kawasaki.storeNumber, 'R710');
    assert.equal(kawasaki.displayName, 'Apple 川崎');
    assert.equal(kawasaki.state, '神奈川県');
    assert.equal(kawasaki.isCanonical, true);

    assert.equal(res.stores[6].isCanonical, false);
    assert.equal(res.stores[6].state, '千葉県');
    assert.equal(res.stores[7].isCanonical, false);
    assert.equal(res.stores[7].state, '埼玉県');

    // Part availability & summary
    assert.equal(res.stores[1].parts['MK264J/A'].availability, 'in_stock');
    assert.equal(res.stores[2].parts['MK264J/A'].availability, 'not_open');
    assert.equal(res.stores[2].parts['MK274J/A'].availability, 'ineligible');
    assert.equal(res.stores[5].parts['MK264J/A'].availability, 'in_stock');
    assert.deepEqual(res.parts['MK264J/A'].inStockStoreNumbers, ['R079', 'R710']);
    assert.deepEqual(res.parts['MK274J/A'].inStockStoreNumbers, ['R128']);
  });

  it('supports fallback body.content.pickupMessage.stores shape via fetchTokyoPickup alias', async () => {
    const payload = {
      head: { status: '200' },
      body: {
        content: {
          pickupMessage: {
            stores: [
              makeStore('R079', '銀座', '東京都', { 'MK264J/A': 'available', 'MK274J/A': 'unavailable' }),
              makeStore('R710', '川崎', '神奈川県', { 'MK264J/A': 'available', 'MK274J/A': 'available' }),
              makeStore('R091', '心斎橋', '大阪府', { 'MK264J/A': 'available', 'MK274J/A': 'available' }),
            ],
          },
        },
      },
    };

    const res = await fetchTokyoPickup({
      fetchImpl: async () => mockResponse({ status: 200, body: payload }),
    });

    assert.deepEqual(res.stores.map((s) => s.storeNumber), ['R079', 'R710']);
    assert.equal(res.stores[0].parts['MK264J/A'].availability, 'in_stock');
    assert.equal(res.stores[1].parts['MK274J/A'].availability, 'in_stock');
  });

  it('throws BLOCKED on HTTP 541, 429, and 403', async () => {
    for (const status of [541, 429, 403]) {
      await assert.rejects(
        () =>
          fetchTokyoPickup({
            fetchImpl: async () => mockResponse({ status, body: 'Access Denied' }),
          }),
        (err) => {
          assert.equal(err.code, 'BLOCKED');
          assert.equal(err.status, status);
          return true;
        },
      );
    }
  });

  it('throws INVALID_PAYLOAD on HTML 200 response or malformed JSON', async () => {
    await assert.rejects(
      () =>
        fetchTokyoPickup({
          fetchImpl: async () =>
            mockResponse({ status: 200, body: '<!DOCTYPE html><html><body>Maintenance</body></html>' }),
        }),
      (err) => {
        assert.equal(err.code, 'INVALID_PAYLOAD');
        assert.equal(err.status, 200);
        return true;
      },
    );

    await assert.rejects(
      () =>
        fetchTokyoPickup({
          fetchImpl: async () => mockResponse({ status: 200, body: '{not valid json' }),
        }),
      (err) => {
        assert.equal(err.code, 'INVALID_PAYLOAD');
        return true;
      },
    );
  });

  it('throws BLOCKED on head.status 541, 429, and 403 inside HTTP 200 JSON', async () => {
    for (const headStatus of ['541', '429', '403', 541, 429, 403]) {
      await assert.rejects(
        () =>
          fetchTokyoPickup({
            fetchImpl: async () =>
              mockResponse({
                status: 200,
                body: { head: { status: headStatus }, body: {} },
              }),
          }),
        (err) => {
          assert.equal(err.code, 'BLOCKED');
          assert.equal(err.status, Number(headStatus));
          return true;
        },
      );
    }

    // Non-200 non-block head.status throws INVALID_PAYLOAD
    await assert.rejects(
      () =>
        fetchTokyoPickup({
          fetchImpl: async () =>
            mockResponse({
              status: 200,
              body: { head: { status: '500' }, body: { stores: [] } },
            }),
        }),
      (err) => {
        assert.equal(err.code, 'INVALID_PAYLOAD');
        return true;
      },
    );
  });

  it('throws INVALID_PAYLOAD on empty {} JSON without stores, but accepts empty stores array', async () => {
    await assert.rejects(
      () =>
        fetchTokyoPickup({
          fetchImpl: async () => mockResponse({ status: 200, body: {} }),
        }),
      (err) => {
        assert.equal(err.code, 'INVALID_PAYLOAD');
        assert.match(err.message, /missing a stores array/i);
        return true;
      },
    );

    const emptyOk = await fetchTokyoPickup({
      fetchImpl: async () =>
        mockResponse({
          status: 200,
          body: { head: { status: '200' }, body: { stores: [] } },
        }),
    });
    assert.equal(emptyOk.ok, true);
    assert.deepEqual(emptyOk.stores, []);
  });

  it('normalizes leading-/ relative URLs to https://www.apple.com/...', async () => {
    assert.equal(
      normalizeHttps('/jp/retail/ginza/'),
      'https://www.apple.com/jp/retail/ginza/',
    );
    assert.equal(
      normalizeHttps('/jp/shop/buy-iphone'),
      'https://www.apple.com/jp/shop/buy-iphone',
    );
    assert.equal(
      normalizeHttps('//www.apple.com/jp/retail/shibuya/'),
      'https://www.apple.com/jp/retail/shibuya/',
    );
    assert.equal(
      normalizeHttps('http://www.apple.com/jp/retail/shinjuku/'),
      'https://www.apple.com/jp/retail/shinjuku/',
    );
    assert.equal(normalizeHttps(''), null);
    assert.equal(normalizeHttps(null), null);

    // Also verify end-to-end via non-canonical Tokyo store in fetchTokyoPickup
    const store = makeStore('R998', '東京テスト', '東京都', { 'MK264J/A': 'unavailable' });
    store.storeUrl = '/jp/retail/tokyo-test/';

    const res = await fetchTokyoPickup({
      fetchImpl: async () =>
        mockResponse({
          status: 200,
          body: { head: { status: '200' }, body: { stores: [store] } },
        }),
    });
    assert.equal(res.stores.length, 1);
    assert.equal(res.stores[0].storeUrl, 'https://www.apple.com/jp/retail/tokyo-test/');
  });

  it('throws API_ERROR when body.errorMessage is present without stores', async () => {
    await assert.rejects(
      () =>
        fetchTokyoPickup({
          fetchImpl: async () =>
            mockResponse({
              status: 200,
              body: {
                head: { status: '200' },
                body: { errorMessage: 'We are unable to process your request.' },
              },
            }),
        }),
      (err) => {
        assert.equal(err.code, 'API_ERROR');
        assert.match(err.message, /unable to process/i);
        return true;
      },
    );
  });

  it('chunks parts.length > 20 into sequential 20-part requests and merges all 40 SKUs onto each Kanto store', async () => {
    assert.equal(MAX_PARTS_PER_PICKUP_REQUEST, 20);
    assert.equal(MODEL_PART_NUMBERS.length, 40);

    const requestedBatches = [];
    // Mark one SKU in batch 1 (index 0) and one SKU in batch 2 (index 39) as available
    const batch1InStockPart = MODEL_PART_NUMBERS[0];
    const batch2InStockPart = MODEL_PART_NUMBERS[39];

    const res = await fetchKantoPickup({
      parts: MODEL_PART_NUMBERS,
      fetchImpl: async (url) => {
        const parsed = new URL(url);
        const batchParts = [];
        for (let i = 0; i < 40; i += 1) {
          const value = parsed.searchParams.get(`parts.${i}`);
          if (value === null) break;
          batchParts.push(value);
        }
        requestedBatches.push(batchParts);

        const stores = KANTO_STORES.map((meta) => {
          const spec = {};
          for (const partNumber of batchParts) {
            const isAvailable =
              (meta.storeNumber === 'R079' && partNumber === batch1InStockPart) ||
              (meta.storeNumber === 'R710' && partNumber === batch2InStockPart);
            spec[partNumber] = isAvailable ? 'available' : 'unavailable';
          }
          return makeStore(meta.storeNumber, meta.storeName, meta.state, spec);
        });

        return mockResponse({
          status: 200,
          body: { head: { status: '200' }, body: { stores } },
        });
      },
    });

    assert.equal(res.ok, true);
    assert.equal(res.requestCount, 2);
    assert.equal(requestedBatches.length, 2);
    assert.equal(requestedBatches[0].length, 20);
    assert.equal(requestedBatches[1].length, 20);
    assert.deepEqual([...requestedBatches[0], ...requestedBatches[1]], MODEL_PART_NUMBERS);

    // All 6 canonical Kanto stores preserved in canonical order, each with all 40 merged parts
    assert.deepEqual(
      res.stores.map((s) => s.storeNumber),
      KANTO_STORES.map((s) => s.storeNumber),
    );
    for (const store of res.stores) {
      assert.equal(
        Object.keys(store.parts).length,
        40,
        `store ${store.storeNumber} should have all 40 merged parts`,
      );
      for (const partNumber of MODEL_PART_NUMBERS) {
        assert.ok(store.parts[partNumber], `store ${store.storeNumber} missing ${partNumber}`);
      }
    }

    // Verify merged in-stock results from both batch 1 and batch 2
    const ginza = res.stores.find((s) => s.storeNumber === 'R079');
    const kawasaki = res.stores.find((s) => s.storeNumber === 'R710');
    assert.equal(ginza.parts[batch1InStockPart].availability, 'in_stock');
    assert.equal(ginza.parts[batch2InStockPart].availability, 'out_of_stock');
    assert.equal(kawasaki.parts[batch1InStockPart].availability, 'out_of_stock');
    assert.equal(kawasaki.parts[batch2InStockPart].availability, 'in_stock');

    assert.equal(Object.keys(res.parts).length, 40);
    assert.deepEqual(res.parts[batch1InStockPart].inStockStoreNumbers, ['R079']);
    assert.deepEqual(res.parts[batch2InStockPart].inStockStoreNumbers, ['R710']);
  });
});

describe('fetchDeliveryEta', () => {
  it('extracts deliveryEstimate and isBuyable from Apple availability-message payload', async () => {
    const payload = {
      body: {
        content: [
          {
            partNumber: 'MK264J/A',
            deliveryMessage: {
              isBuyable: true,
              deliveryOptions: [{ date: '2026/12/24 – 2026/12/31' }],
            },
          },
          {
            partNumber: 'MK274J/A',
            deliveryMessage: {
              isBuyable: false,
              deliveryOptionMessages: [{ displayName: '2〜3週' }],
            },
          },
        ],
      },
    };

    const eta = await fetchDeliveryEta({
      fetchImpl: async () => mockResponse({ status: 200, body: payload }),
    });

    assert.deepEqual(eta, {
      'MK264J/A': {
        deliveryEstimate: '2026/12/24 – 2026/12/31',
        isBuyable: true,
      },
      'MK274J/A': {
        deliveryEstimate: '2〜3週',
        isBuyable: false,
      },
    });
  });

  it('never throws on network failure, HTTP 500, or HTML response', async () => {
    const netFail = await fetchDeliveryEta({
      fetchImpl: async () => {
        throw new Error('ECONNRESET');
      },
    });
    assert.deepEqual(netFail, {});

    const serverErr = await fetchDeliveryEta({
      fetchImpl: async () => mockResponse({ status: 500, body: 'Internal Server Error' }),
    });
    assert.deepEqual(serverErr, {});

    const htmlErr = await fetchDeliveryEta({
      fetchImpl: async () => mockResponse({ status: 200, body: '<html>oops</html>' }),
    });
    assert.deepEqual(htmlErr, {});
  });
});
