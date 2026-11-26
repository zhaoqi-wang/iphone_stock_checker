'use strict';

const {
  ENDPOINTS,
  DEFAULT_WATCHED_PARTS,
  MAX_PARTS_PER_PICKUP_REQUEST,
  MAX_PARTS_PER_DELIVERY_REQUEST,
  KANTO_STORES,
  KANTO_STORE_BY_NUMBER,
  KANTO_PREFECTURE_SET,
} = require('./config');

const CHROME_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const BLOCK_STATUSES = new Set([541, 429, 403]);

/**
 * Split `items` into consecutive chunks of at most `size` entries.
 *
 * @template T
 * @param {T[]} items
 * @param {number} size
 * @returns {T[][]}
 */
function chunkArray(items, size) {
  const source = Array.isArray(items) ? items : [];
  const numericSize = Math.floor(Number(size));
  const chunkSize = Number.isFinite(numericSize) && numericSize > 0 ? numericSize : 1;

  const chunks = [];
  for (let index = 0; index < source.length; index += chunkSize) {
    chunks.push(source.slice(index, index + chunkSize));
  }
  return chunks;
}

/** Trimmed, de-duplicated, order-preserving part number list. */
function uniqueParts(parts) {
  const seen = new Set();
  const result = [];

  for (const raw of Array.isArray(parts) ? parts : []) {
    const partNumber = typeof raw === 'string' ? raw.trim() : '';
    if (!partNumber || seen.has(partNumber)) continue;
    seen.add(partNumber);
    result.push(partNumber);
  }

  return result;
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function appleError(code, status, message) {
  const error = new Error(message || code);
  error.code = code;
  if (status !== undefined) error.status = status;
  return error;
}

/**
 * Map Apple's `pickupDisplay` vocabulary to a normalized availability value.
 *
 * - 'available'                                  -> 'in_stock'
 * - storeSelectionEnabled === true w/o display    -> 'in_stock'
 * - 'unavailable'                                -> 'out_of_stock'
 * - 'ineligible'                                 -> 'ineligible'
 * - 'default'                                    -> 'not_open'
 * - anything else                                -> 'unknown'
 */
function availabilityFrom(pickupDisplay, storeSelectionEnabled) {
  const display =
    typeof pickupDisplay === 'string' ? pickupDisplay.trim().toLowerCase() : null;

  if (display === 'available') return 'in_stock';
  if (display === null || display === '') {
    return storeSelectionEnabled === true ? 'in_stock' : 'unknown';
  }
  if (display === 'unavailable') return 'out_of_stock';
  if (display === 'ineligible') return 'ineligible';
  if (display === 'default') return 'not_open';
  return 'unknown';
}

function buildPickupUrl(parts, location) {
  const search = new URLSearchParams();
  search.set('pl', 'true');
  search.set('mts.0', 'regular');
  search.set('mts.1', 'compact');
  search.set('little', 'true');
  search.set('location', location);
  parts.forEach((part, index) => search.set(`parts.${index}`, part));
  return `${ENDPOINTS.pickup}?${search.toString()}`;
}

function buildDeliveryUrl(parts, location) {
  const search = new URLSearchParams();
  search.set('fae', 'true');
  search.set('little', 'true');
  search.set('location', location);
  parts.forEach((part, index) => search.set(`parts.${index}`, part));
  return `${ENDPOINTS.delivery}?${search.toString()}`;
}

async function fetchWithTimeout(fetchImpl, url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  try {
    return await fetchImpl(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function toCollection(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (typeof value === 'object') return Object.values(value);
  return [];
}

function pickFirst(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') return value;
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return null;
}

function storeStateOf(store) {
  const nestedAddress =
    store && store.address && typeof store.address === 'object' ? store.address : {};
  return pickFirst(store.state, store.storeState, nestedAddress.state, nestedAddress.prefecture);
}

function isKantoStore(store) {
  // Canonical Kanto store numbers always win: they must never be dropped even
  // if Apple alters or omits the prefecture text in the payload.
  if (store.storeNumber && KANTO_STORE_BY_NUMBER.has(String(store.storeNumber).trim())) {
    return true;
  }
  const state = storeStateOf(store);
  if (state) return KANTO_PREFECTURE_SET.has(state.trim());
  // No state in payload: only trust canonical Kanto store numbers.
  return false;
}

function normalizeHttps(url) {
  if (typeof url !== 'string' || url.trim() === '') return null;
  const trimmed = url.trim();
  if (trimmed.startsWith('https://')) return trimmed;
  if (trimmed.startsWith('http://')) return `https://${trimmed.slice('http://'.length)}`;
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  // Relative paths (e.g. "/jp/shop/buy-iphone") resolve against the Apple host.
  try {
    return new URL(trimmed, 'https://www.apple.com').toString();
  } catch (error) {
    return `https://${trimmed.replace(/^\/+/, '')}`;
  }
}

function extractStoreRecord(store, canonical) {
  const storeNumber = pickFirst(store.storeNumber, canonical && canonical.storeNumber) || '';
  const storeName = pickFirst(store.storeName, canonical && canonical.storeName) || storeNumber;

  // Apple nests address details for non-canonical stores.
  const nestedAddress =
    store.address && typeof store.address === 'object' ? store.address : {};
  const composedAddress =
    [nestedAddress.address2, nestedAddress.address3]
      .filter((part) => typeof part === 'string' && part.trim() !== '')
      .join(' ')
      .trim() || null;
  const nestedHours =
    store.storeHours && typeof store.storeHours === 'object'
      ? toCollection(store.storeHours.hours)[0]
      : null;
  const hoursFromPayload = nestedHours && typeof nestedHours.storeTimings === 'string'
    ? nestedHours.storeTimings.replace(/[~〜]/g, ' - ')
    : null;

  // Canonical metadata wins for the six Kanto stores; payload is the fallback
  // for any extra Kanto store Apple decides to return.
  return {
    storeNumber,
    storeName,
    displayName: `Apple ${storeName}`,
    city: pickFirst(canonical && canonical.city, store.storeCity, store.city, nestedAddress.city),
    state: pickFirst(canonical && canonical.state, storeStateOf(store)) || '東京都',
    postalCode: pickFirst(
      canonical && canonical.postalCode,
      store.storeZip,
      store.postalCode,
      nestedAddress.postalCode,
    ),
    address: pickFirst(
      canonical && canonical.address,
      store.storeAddress,
      composedAddress,
      typeof store.address === 'string' ? store.address : null,
    ),
    phone: pickFirst(
      canonical && canonical.phone,
      store.storePhone,
      store.storePhoneNumber,
      store.phoneNumber,
    ),
    hours: pickFirst(canonical && canonical.hours, hoursFromPayload, store.storeHoursText),
    storeUrl: normalizeHttps(
      pickFirst(canonical && canonical.storeUrl, store.storeUrl, store.reservationUrl),
    ),
    isCanonical: Boolean(canonical),
  };
}

function extractParts(store) {
  const container = store.partsAvailability || store.parts || store.partAvailability;
  const entries = [];

  if (Array.isArray(container)) {
    for (const part of container) entries.push({ part, mapKey: null });
  } else if (container && typeof container === 'object') {
    // Object map keyed by part number: use the key as a partNumber fallback.
    for (const [mapKey, part] of Object.entries(container)) entries.push({ part, mapKey });
  }

  const byPart = {};

  for (const { part, mapKey } of entries) {
    if (!part || typeof part !== 'object') continue;
    const partNumber = pickFirst(part.partNumber, part.part, mapKey);
    if (!partNumber) continue;

    const messageTypes = part.messageTypes || {};
    const regular = messageTypes.regular || {};
    const compact = messageTypes.compact || {};

    const pickupDisplay = pickFirst(part.pickupDisplay);
    const rawSelectionEnabled = [
      part.storeSelectionEnabled,
      regular.storeSelectionEnabled,
      compact.storeSelectionEnabled,
    ].find((value) => typeof value === 'boolean');
    const storeSelectionEnabled =
      typeof rawSelectionEnabled === 'boolean' ? rawSelectionEnabled : null;

    byPart[partNumber] = {
      partNumber,
      availability: availabilityFrom(pickupDisplay, storeSelectionEnabled),
      pickupDisplay,
      storeSelectionEnabled,
      quote: pickFirst(
        regular.storePickupQuote2_0,
        compact.storePickupQuote,
        part.pickupSearchQuote,
      ),
      pickupSearchQuote: pickFirst(part.pickupSearchQuote),
      productTitle: pickFirst(regular.storePickupProductTitle, compact.storePickupProductTitle),
    };
  }

  return byPart;
}

/**
 * Apple answers with a `{ head, body }` envelope; older/other shapes put the
 * data at the root or under `content.pickupMessage`. Accept all of them.
 *
 * @returns {Array|null} the stores array, or null when the payload carries no
 *   stores container at all (distinct from a legitimate empty array).
 */
function extractStores(body) {
  const candidates = [
    body && body.stores,
    body && body.body && body.body.stores,
    body && body.content && body.content.pickupMessage && body.content.pickupMessage.stores,
    body &&
      body.body &&
      body.body.content &&
      body.body.content.pickupMessage &&
      body.body.content.pickupMessage.stores,
  ];

  let sawContainer = false;
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return candidate;
    if (candidate && typeof candidate === 'object') {
      sawContainer = true;
      // Non-array map shapes are tolerated when they actually hold entries.
      const stores = toCollection(candidate);
      if (stores.length > 0) return stores;
    }
  }
  return sawContainer ? [] : null;
}

/** Apple sometimes reports its own envelope status in `head.status`. */
function extractHeadStatus(body) {
  const heads = [body && body.head, body && body.body && body.body.head];

  for (const head of heads) {
    if (!head || typeof head !== 'object') continue;
    const raw = head.status;
    if (raw === undefined || raw === null || raw === '') continue;
    return String(raw).trim();
  }
  return null;
}

function extractDeliveryContent(body) {
  if (Array.isArray(body)) return body;
  const candidates = [
    body && body.content,
    body && body.body && body.body.content,
  ];

  for (const candidate of candidates) {
    const items = toCollection(candidate);
    if (items.length > 0) return items;
  }
  return [];
}

/**
 * Perform ONE pickup-message request for at most
 * `MAX_PARTS_PER_PICKUP_REQUEST` parts.
 *
 * Stateless request (no cookies) with coherent Chrome macOS headers.
 * Throws structured errors: { code: 'BLOCKED' | 'INVALID_PAYLOAD' | 'API_ERROR' | 'HTTP_ERROR' | 'NETWORK_ERROR', status? }
 *
 * @returns {Promise<{ rawStores: Array<object>, records: Array<object> }>}
 *   `records` holds the Kanto store records (unsorted) with `record.parts` maps.
 */
async function fetchPickupChunk({
  parts = [],
  location = ENDPOINTS.location,
  fetchImpl = global.fetch,
  timeoutMs = 12000,
}) {
  if (typeof fetchImpl !== 'function') {
    throw appleError('NETWORK_ERROR', undefined, 'fetch implementation unavailable');
  }

  const url = buildPickupUrl(parts, location);
  const headers = {
    'user-agent': CHROME_UA,
    accept: 'application/json, text/plain, */*',
    'accept-language': 'ja-JP,ja;q=0.9',
    referer: ENDPOINTS.productPage,
    'sec-fetch-site': 'same-origin',
    'sec-fetch-mode': 'cors',
    'sec-fetch-dest': 'empty',
  };

  let response;
  try {
    response = await fetchWithTimeout(fetchImpl, url, { method: 'GET', headers }, timeoutMs);
  } catch (error) {
    if (error && (error.name === 'AbortError' || error.code === 'ABORT_ERR')) {
      throw appleError('NETWORK_ERROR', undefined, `request timed out after ${timeoutMs}ms`);
    }
    throw appleError('NETWORK_ERROR', undefined, error && error.message ? error.message : 'network failure');
  }

  const status = Number(response && response.status) || 0;

  if (BLOCK_STATUSES.has(status)) {
    throw appleError('BLOCKED', status, `blocked by Apple endpoints (HTTP ${status})`);
  }
  if (status >= 400 || (response && response.ok === false)) {
    throw appleError('HTTP_ERROR', status || undefined, `unexpected HTTP status ${status}`);
  }

  let text;
  try {
    text = typeof response.text === 'function' ? await response.text() : '';
  } catch (error) {
    throw appleError('INVALID_PAYLOAD', status, 'unable to read response body');
  }

  const trimmed = typeof text === 'string' ? text.trim() : '';
  if (trimmed === '' || trimmed.startsWith('<')) {
    throw appleError('INVALID_PAYLOAD', status, 'non-JSON or HTML response body');
  }

  let body;
  try {
    body = JSON.parse(trimmed);
  } catch (error) {
    throw appleError('INVALID_PAYLOAD', status, 'invalid JSON response body');
  }

  const headStatus = extractHeadStatus(body);
  if (headStatus !== null) {
    const numericHeadStatus = Number(headStatus);
    if (BLOCK_STATUSES.has(numericHeadStatus)) {
      throw appleError(
        'BLOCKED',
        numericHeadStatus,
        `blocked by Apple endpoints (head status ${headStatus})`,
      );
    }
    if (headStatus !== '200') {
      throw appleError('INVALID_PAYLOAD', status, `unexpected head status ${headStatus}`);
    }
  }

  const rawStores = extractStores(body);
  const errorMessage = pickFirst(
    body && body.errorMessage,
    body && body.body && body.body.errorMessage,
    body && body.head && body.head.errorMessage,
  );

  if (rawStores === null) {
    if (errorMessage) {
      throw appleError('API_ERROR', status, String(errorMessage));
    }
    throw appleError('INVALID_PAYLOAD', status, 'response is missing a stores array');
  }

  if (rawStores.length === 0 && errorMessage) {
    throw appleError('API_ERROR', status, String(errorMessage));
  }

  const canonicalOrder = new Map(
    KANTO_STORES.map((store, index) => [store.storeNumber, index]),
  );

  const kantoStores = [];
  const extras = [];

  for (const store of rawStores) {
    if (!store || typeof store !== 'object') continue;
    if (!isKantoStore(store)) continue;

    const storeNumber = pickFirst(store.storeNumber) || '';
    const canonical = KANTO_STORE_BY_NUMBER.get(storeNumber) || null;
    const record = extractStoreRecord(store, canonical);
    record.parts = extractParts(store);

    if (canonicalOrder.has(record.storeNumber)) {
      kantoStores.push({ record, order: canonicalOrder.get(record.storeNumber) });
    } else {
      extras.push(record);
    }
  }

  kantoStores.sort((a, b) => a.order - b.order);

  return {
    rawStores,
    records: [...kantoStores.map((item) => item.record), ...extras],
  };
}

/**
 * Fetch Kanto pickup availability for the configured parts.
 *
 * `location=100-0005` (Marunouchi) already returns all six Kanto stores, but
 * Apple silently truncates `pickup-message` requests that carry more than 20
 * `parts.N` parameters. The watch list is therefore split into sequential
 * batches of at most `MAX_PARTS_PER_PICKUP_REQUEST` parts and merged by store,
 * so a single poll can still cover all 40 SKUs.
 *
 * @returns {Promise<{
 *   ok: true,
 *   location: string,
 *   fetchedAt: string,
 *   stores: Array<object>,
 *   parts: Record<string, object>,
 *   rawCount: number,
 *   requestCount: number,
 * }>}
 */
async function fetchKantoPickup({
  parts = DEFAULT_WATCHED_PARTS,
  location = ENDPOINTS.location,
  fetchImpl = global.fetch,
  timeoutMs = 12000,
  chunkDelayMs = fetchImpl === global.fetch ? 200 : 0,
} = {}) {
  if (typeof fetchImpl !== 'function') {
    throw appleError('NETWORK_ERROR', undefined, 'fetch implementation unavailable');
  }

  const requestedParts = uniqueParts(parts);
  const chunks = chunkArray(requestedParts, MAX_PARTS_PER_PICKUP_REQUEST);

  if (chunks.length === 0) {
    return {
      ok: true,
      location,
      fetchedAt: new Date().toISOString(),
      stores: [],
      parts: {},
      rawCount: 0,
      requestCount: 0,
    };
  }

  const mergedByNumber = new Map();
  let rawCount = 0;

  for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex += 1) {
    // A small gap between batches keeps the bursty multi-request pattern from
    // looking abusive to Apple's rate limiter. Unit tests inject a mock
    // `fetchImpl`, which defaults this to 0 so they stay instant.
    if (chunkIndex > 0 && chunkDelayMs > 0) await sleep(chunkDelayMs);

    const chunk = await fetchPickupChunk({
      parts: chunks[chunkIndex],
      location,
      fetchImpl,
      timeoutMs,
    });

    rawCount += chunk.rawStores.length;

    for (const record of chunk.records) {
      const existing = mergedByNumber.get(record.storeNumber);
      if (!existing) {
        mergedByNumber.set(record.storeNumber, record);
        continue;
      }
      // Later batches add their own parts to the same store; keep first-seen
      // metadata (canonical metadata is identical across batches anyway).
      existing.parts = { ...existing.parts, ...record.parts };
    }
  }

  // Canonical Kanto order first, then any extra Kanto stores in payload order.
  const merged = [...mergedByNumber.values()];
  const canonicalOrder = new Map(
    KANTO_STORES.map((store, index) => [store.storeNumber, index]),
  );
  const canonicalStores = merged
    .filter((store) => canonicalOrder.has(store.storeNumber))
    .sort((a, b) => canonicalOrder.get(a.storeNumber) - canonicalOrder.get(b.storeNumber));
  const extraStores = merged.filter((store) => !canonicalOrder.has(store.storeNumber));
  const stores = [...canonicalStores, ...extraStores];

  const partsSummary = {};
  for (const partNumber of requestedParts) {
    const inStockStoreNumbers = [];
    let anyKnown = false;
    for (const store of stores) {
      const part = store.parts[partNumber];
      if (!part) continue;
      if (part.availability !== 'unknown') anyKnown = true;
      if (part.availability === 'in_stock') inStockStoreNumbers.push(store.storeNumber);
    }
    partsSummary[partNumber] = {
      partNumber,
      inStockStoreNumbers,
      inStockStoreCount: inStockStoreNumbers.length,
      availability: inStockStoreNumbers.length > 0 ? 'in_stock' : anyKnown ? 'out_of_stock' : 'unknown',
    };
  }

  return {
    ok: true,
    location,
    fetchedAt: new Date().toISOString(),
    stores,
    parts: partsSummary,
    rawCount,
    requestCount: chunks.length,
  };
}

/**
 * Fetch delivery ETA for ONE batch of at most
 * `MAX_PARTS_PER_DELIVERY_REQUEST` parts.
 *
 * Returns a plain map: { [partNumber]: { deliveryEstimate, isBuyable } }.
 * Never throws: delivery ETA is a nice-to-have and must not break the pickup round.
 */
async function fetchDeliveryChunk({
  parts = [],
  location = ENDPOINTS.location,
  fetchImpl = global.fetch,
  timeoutMs = 10000,
}) {
  const result = {};

  if (typeof fetchImpl !== 'function') return result;

  let response;
  try {
    response = await fetchWithTimeout(
      fetchImpl,
      buildDeliveryUrl(parts, location),
      {
        method: 'GET',
        headers: {
          'user-agent': CHROME_UA,
          accept: 'application/json, text/plain, */*',
          'accept-language': 'ja-JP,ja;q=0.9',
          referer: ENDPOINTS.productPage,
          'sec-fetch-site': 'same-origin',
          'sec-fetch-mode': 'cors',
          'sec-fetch-dest': 'empty',
        },
      },
      timeoutMs,
    );
  } catch (error) {
    return result;
  }

  const status = Number(response && response.status) || 0;
  if (status >= 400 || (response && response.ok === false)) return result;

  let body;
  try {
    const text = typeof response.text === 'function' ? await response.text() : '';
    const trimmed = typeof text === 'string' ? text.trim() : '';
    if (trimmed === '' || trimmed.startsWith('<')) return result;
    body = JSON.parse(trimmed);
  } catch (error) {
    return result;
  }

  const items = extractDeliveryContent(body);

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const partNumber = pickFirst(item.partNumber, item.part);
    if (!partNumber) continue;

    const deliveryMessage = item.deliveryMessage || {};
    const deliveryOptions = toCollection(deliveryMessage.deliveryOptions);
    const deliveryOptionMessages = toCollection(deliveryMessage.deliveryOptionMessages);

    result[partNumber] = {
      deliveryEstimate:
        pickFirst(
          deliveryOptions[0] && deliveryOptions[0].date,
          deliveryOptionMessages[0] && deliveryOptionMessages[0].displayName,
        ) || null,
      isBuyable: Boolean(
        deliveryMessage.isBuyable === undefined || deliveryMessage.isBuyable === null
          ? true
          : deliveryMessage.isBuyable,
      ),
    };
  }

  return result;
}

/**
 * Fetch delivery ETA for the configured parts, chunked at
 * `MAX_PARTS_PER_DELIVERY_REQUEST` (Apple caps query-string length). Results
 * from every batch are merged into the same plain map, so callers cannot tell
 * whether one or several requests were needed.
 *
 * @returns {Promise<Record<string, { deliveryEstimate: string|null, isBuyable: boolean }>>}
 */
async function fetchDeliveryEta({
  parts = DEFAULT_WATCHED_PARTS,
  location = ENDPOINTS.location,
  fetchImpl = global.fetch,
  timeoutMs = 10000,
} = {}) {
  const result = {};

  if (typeof fetchImpl !== 'function') return result;

  const chunks = chunkArray(uniqueParts(parts), MAX_PARTS_PER_DELIVERY_REQUEST);

  for (const chunk of chunks) {
    const chunkResult = await fetchDeliveryChunk({
      parts: chunk,
      location,
      fetchImpl,
      timeoutMs,
    });
    Object.assign(result, chunkResult);
  }

  return result;
}

module.exports = {
  availabilityFrom,
  fetchKantoPickup,
  fetchTokyoPickup: fetchKantoPickup,
  fetchDeliveryEta,
  buildPickupUrl,
  buildDeliveryUrl,
  chunkArray,
  extractStores,
  extractParts,
  normalizeHttps,
  CHROME_UA,
  BLOCK_STATUSES,
};
