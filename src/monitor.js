'use strict';

const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');

const {
  MODELS,
  MODEL_BY_PART,
  SERIES_CATALOG,
  DEFAULT_WATCHED_PARTS,
  MAX_PARTS_PER_PICKUP_REQUEST,
  KANTO_STORES,
  KANTO_STORE_BY_NUMBER,
  ENDPOINTS,
  DEFAULTS,
} = require('./config');
const { fetchKantoPickup, fetchDeliveryEta } = require('./appleClient');
const { TokenBucket, CooldownTracker } = require('./rateLimiter');
const { sendMacNotification, sendWebhookNotification, validateWebhookUrl } = require('./notifier');
const { HistoryStore } = require('./historyStore');

const PENDING_QUOTE = '等待首次查询…';
const MAX_EVENTS = 60;
const MIN_INTERVAL_SEC = 1;
const MAX_INTERVAL_SEC = 86_400;
const SETTINGS_FILE_MODE = 0o600;

const AVAILABILITY_LABEL = {
  in_stock: '有货',
  out_of_stock: '无货',
  ineligible: '不可自提',
  not_open: '尚未开放',
  unknown: '未知',
  pending: '查询中',
};

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function validationError(message) {
  const error = new Error(message);
  error.statusCode = 400;
  error.code = 'VALIDATION_ERROR';
  return error;
}

/**
 * Pending (pre-first-check) monitor state for one watched model.
 */
function createModelState(model) {
  return {
    ...model,
    availability: 'pending',
    inStockStoreCount: 0,
    inStockStoreNumbers: [],
    quote: PENDING_QUOTE,
    lastChangedAt: null,
    deliveryEstimate: null,
    isBuyable: null,
  };
}

/**
 * Pending (pre-first-check) monitor state for one Kanto store, holding exactly
 * the watched parts in canonical order.
 */
function createStoreState(store, partNumbers, modelByPart = MODEL_BY_PART) {
  return {
    storeNumber: store.storeNumber,
    storeName: store.storeName,
    displayName: store.displayName,
    city: store.city,
    state: store.state,
    postalCode: store.postalCode,
    address: store.address,
    phone: store.phone,
    hours: store.hours,
    storeUrl: store.storeUrl,
    isCanonical: true,
    inStockCount: 0,
    hasStock: false,
    parts: partNumbers.map((partNumber) => {
      const model = modelByPart.get(partNumber) || null;
      return {
        partNumber,
        modelName: model ? model.name : partNumber,
        colorKey: model ? model.colorKey : null,
        availability: 'pending',
        pickupDisplay: null,
        storeSelectionEnabled: null,
        quote: PENDING_QUOTE,
        pickupSearchQuote: null,
        productTitle: null,
        simulated: false,
        lastChangedAt: null,
      };
    }),
  };
}

// -------------------------------------------------------------------------
// Local settings persistence helpers (`.settings.local.json`)
// -------------------------------------------------------------------------

/** Normalize the constructor's `settingsFile` option: empty -> "no persistence". */
function normalizeSettingsFile(settingsFile) {
  return typeof settingsFile === 'string' && settingsFile.trim() !== ''
    ? settingsFile
    : null;
}

/** Normalize the constructor's `historyFile` option: empty -> "no persistence". */
function normalizeHistoryFile(historyFile) {
  return typeof historyFile === 'string' && historyFile.trim() !== ''
    ? historyFile
    : null;
}

/** @returns {number|null} a rounded 1 - 86400 interval, or null when invalid. */
function toValidIntervalSec(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < MIN_INTERVAL_SEC || numeric > MAX_INTERVAL_SEC) {
    return null;
  }
  return Math.round(numeric);
}

/**
 * Read persisted settings from disk.
 *
 * Every failure mode (missing file, unreadable file, broken JSON, invalid
 * field) degrades gracefully to "no stored default" instead of throwing, so a
 * hand-edited or corrupt settings file can never stop the monitor from booting.
 *
 * @returns {Partial<{
 *   enabled: boolean,
 *   intervalSec: number,
 *   macNotify: boolean,
 *   webhookUrl: string,
 *   watchedParts: string[],
 * }>}
 */
function loadSettingsFile(settingsFile, { allowPrivateWebhook = false } = {}) {
  let raw;
  try {
    raw = fs.readFileSync(settingsFile, 'utf8');
  } catch (error) {
    return {};
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return {};
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

  const settings = {};

  if (typeof parsed.enabled === 'boolean') settings.enabled = parsed.enabled;
  if (typeof parsed.macNotify === 'boolean') settings.macNotify = parsed.macNotify;

  const intervalSec = toValidIntervalSec(parsed.intervalSec);
  if (intervalSec !== null) settings.intervalSec = intervalSec;

  if (typeof parsed.webhookUrl === 'string') {
    const validated = validateWebhookUrl(parsed.webhookUrl, {
      allowEmpty: true,
      allowPrivate: allowPrivateWebhook,
    });
    if (validated.ok) settings.webhookUrl = validated.url;
  }

  // Older settings files predate `watchedParts`; only accept a non-empty list of
  // parts that still exist in the catalog, canonicalized to MODELS order.
  if (Array.isArray(parsed.watchedParts)) {
    const known = new Set(
      parsed.watchedParts
        .filter((part) => typeof part === 'string')
        .map((part) => part.trim())
        .filter((part) => part !== '' && MODEL_BY_PART.has(part)),
    );
    if (known.size > 0) {
      settings.watchedParts = MODELS.filter((model) => known.has(model.partNumber)).map(
        (model) => model.partNumber,
      );
    }
  }

  return settings;
}

/**
 * Persist settings next to the app: write to a sibling temp file first and
 * rename it into place, so a crash mid-write can never leave a truncated
 * settings file behind. The file is owner-read/write only (0600) because it may
 * contain a Bark device key.
 *
 * @returns {boolean} true when the file was written.
 */
function writeSettingsFile(settingsFile, { enabled, intervalSec, macNotify, webhookUrl, watchedParts }) {
  const payload = `${JSON.stringify(
    {
      enabled,
      intervalSec,
      macNotify,
      webhookUrl,
      watchedParts: Array.isArray(watchedParts) ? watchedParts : [],
    },
    null,
    2,
  )}\n`;
  const directory = path.dirname(settingsFile);
  const tempFile = path.join(
    directory,
    `.${path.basename(settingsFile)}.${process.pid}.${Date.now()}.tmp`,
  );

  try {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(tempFile, payload, { mode: SETTINGS_FILE_MODE });
    // `mode` above is masked by the process umask, so tighten it explicitly
    // before the rename (never expose a window with wider permissions).
    try {
      fs.chmodSync(tempFile, SETTINGS_FILE_MODE);
    } catch (error) {
      // Best effort only (e.g. exotic filesystems without chmod support).
    }
    fs.renameSync(tempFile, settingsFile);
    return true;
  } catch (error) {
    try {
      fs.unlinkSync(tempFile);
    } catch (cleanupError) {
      // Ignore: the temp file may never have been created.
    }
    return false;
  }
}

/** Explicit boolean > persisted boolean > hard-coded fallback. */
function pickBoolean(explicit, persisted, fallback) {
  if (typeof explicit === 'boolean') return explicit;
  if (typeof persisted === 'boolean') return persisted;
  return fallback;
}

/** Explicit non-empty webhook URL > persisted URL > empty string. */
function pickWebhookUrl(explicit, persisted) {
  if (typeof explicit === 'string' && explicit.trim() !== '') return explicit;
  if (typeof persisted === 'string') return persisted;
  return typeof explicit === 'string' ? explicit : '';
}

/**
 * Polls Apple Japan pickup availability for the selected iPhone SKUs (up to all
 * 40 models) across the six Kanto stores, detecting real restock transitions.
 *
 * The watch list is dynamic: it defaults to the two iPhone Duo 512GB colors,
 * can be changed from the dashboard (`watchedParts`), and is persisted in
 * `.settings.local.json` across restarts. Rounds that need more than one Apple
 * request consume matching token-bucket tokens so pacing stays honest.
 */
class StockMonitor extends EventEmitter {
  constructor({
    intervalSec,
    enabled,
    macNotify,
    webhookUrl,
    watchedParts,
    settingsFile = null,
    historyFile = null,
    historyStore = null,
    allowPrivateWebhook = false,
    fetchImpl = global.fetch,
    location = ENDPOINTS.location,
    minManualRefreshGapMs = DEFAULTS.minManualRefreshGapMs,
    requestTimeoutMs = DEFAULTS.requestTimeoutMs,
    deliveryTimeoutMs = DEFAULTS.deliveryTimeoutMs,
    deliveryRefreshEvery = DEFAULTS.deliveryRefreshEvery,
    tokenBucket = null,
    cooldown = null,
    macNotifySender = sendMacNotification,
    webhookSender = sendWebhookNotification,
    now = Date.now(),
  } = {}) {
    super();

    this.allowPrivateWebhook = Boolean(allowPrivateWebhook);
    this.settingsFile = normalizeSettingsFile(settingsFile);

    // Persisted settings act as the initial defaults; explicitly passed values
    // (e.g. env overrides) still win, and corrupt fields are ignored.
    const persisted = this.settingsFile
      ? loadSettingsFile(this.settingsFile, { allowPrivateWebhook: this.allowPrivateWebhook })
      : {};

    this.fetchImpl = fetchImpl;
    this.location = location;
    this.intervalSec =
      toValidIntervalSec(intervalSec) ?? persisted.intervalSec ?? DEFAULTS.intervalSec;
    this.enabled = pickBoolean(enabled, persisted.enabled, true);
    this.macNotify = pickBoolean(macNotify, persisted.macNotify, false);
    this.webhookUrl = pickWebhookUrl(webhookUrl, persisted.webhookUrl);
    this.minManualRefreshGapMs = minManualRefreshGapMs;
    this.requestTimeoutMs = requestTimeoutMs;
    this.deliveryTimeoutMs = deliveryTimeoutMs;
    this.deliveryRefreshEvery = deliveryRefreshEvery;

    this.tokenBucket = tokenBucket || new TokenBucket({ now });
    this.cooldown =
      cooldown ||
      new CooldownTracker({
        now,
      });

    this.macNotifySender = macNotifySender;
    this.webhookSender = webhookSender;

    // Dynamic watch list: explicit option > persisted setting > default pair.
    // Every entry is validated against the catalog and canonicalized.
    this.watchedParts = this._normalizeWatchedParts(
      watchedParts !== undefined ? watchedParts : persisted.watchedParts,
    );
    this.partNumbers = this.watchedParts.slice();
    // Full catalog lookup: kept on the instance so callers/tests can resolve any
    // of the 40 SKUs, not just the currently watched ones.
    this.modelByPart = MODEL_BY_PART;

    this.models = this.watchedParts.map((partNumber) =>
      createModelState(MODEL_BY_PART.get(partNumber)),
    );

    this.stores = KANTO_STORES.map((store) =>
      createStoreState(store, this.watchedParts),
    );

    this.delivery = {};

    // Restock session history (real + simulated), persisted when configured.
    this.historyStore =
      historyStore ||
      new HistoryStore({
        historyFile: normalizeHistoryFile(historyFile),
      });

    // Last availability actually reported by Apple (never simulated).
    // `${storeNumber}|${partNumber}` -> availability
    this.lastRealAvailability = new Map();
    // Seed from persisted history so a quick server restart neither re-alerts
    // nor splits an ongoing in-stock session.
    for (const key of this.historyStore.getActiveRealKeys(now)) {
      this.lastRealAvailability.set(key, 'in_stock');
    }
    this._historyStructureChangedDuringPickup = false;

    this.events = [];
    this.eventSeq = 0;

    this.checkCount = 0;
    this.lastCheckedAt = null;
    this.lastRealCheckAt = 0;
    this.lastLatencyMs = null;
    this.lastError = null;
    this.lastRestockAt = null;
    this.isChecking = false;
    // Armed when the watch list grows mid-flight so a follow-up round starts
    // right after the current one finishes (see `checkNow` finally block).
    this._pendingImmediateCheck = false;
    this.isSimulated = false;
    this.started = false;
    this.timer = null;
    this.nextCheckAt = null;
    this.updatedAt = new Date(now).toISOString();
  }

  // ---------------------------------------------------------------------
  // Watch list
  // ---------------------------------------------------------------------

  /**
   * Tolerant canonicalization used for constructor/persisted values: keeps only
   * catalog part numbers, de-duplicates, orders by MODELS, and falls back to
   * `DEFAULT_WATCHED_PARTS` when nothing valid is left.
   *
   * @param {unknown} input
   * @returns {string[]}
   */
  _normalizeWatchedParts(input) {
    const source = Array.isArray(input) ? input : null;
    if (!source) return DEFAULT_WATCHED_PARTS.slice();

    const wanted = new Set();
    for (const raw of source) {
      if (typeof raw !== 'string') continue;
      const partNumber = raw.trim();
      if (!partNumber || !MODEL_BY_PART.has(partNumber)) continue;
      wanted.add(partNumber);
    }

    if (wanted.size === 0) return DEFAULT_WATCHED_PARTS.slice();
    return MODELS.filter((model) => wanted.has(model.partNumber)).map(
      (model) => model.partNumber,
    );
  }

  /** Apple pickup requests required for one round (1 request per 20 parts). */
  _requestCost() {
    return Math.max(
      1,
      Math.ceil(this.watchedParts.length / MAX_PARTS_PER_PICKUP_REQUEST),
    );
  }

  /**
   * Rebuild `this.watchedParts` / `this.models` / `this.stores` around a new
   * watch list. Live part state and delivery ETAs are preserved for parts that
   * stay watched; newly added parts start out `pending`.
   */
  _rebuildForWatchedParts(nextWatchedParts) {
    const previousPartStates = new Map();
    for (const store of this.stores) {
      for (const part of store.parts) {
        previousPartStates.set(`${store.storeNumber}|${part.partNumber}`, part);
      }
    }
    const previousModels = new Map(
      this.models.map((model) => [model.partNumber, model]),
    );

    const previousWatchedSet = new Set(this.watchedParts || []);
    this.watchedParts = nextWatchedParts.slice();
    this.partNumbers = this.watchedParts.slice();

    this.stores = KANTO_STORES.map((store) => {
      const fresh = createStoreState(store, this.watchedParts);
      fresh.parts = fresh.parts.map((part) => {
        const previous = previousPartStates.get(
          `${store.storeNumber}|${part.partNumber}`,
        );
        return previous ? { ...previous } : part;
      });
      const inStockParts = fresh.parts.filter(
        (part) => part.availability === 'in_stock',
      );
      fresh.inStockCount = inStockParts.length;
      fresh.hasStock = inStockParts.length > 0;
      return fresh;
    });

    this.models = this.watchedParts.map((partNumber) => {
      const model = MODEL_BY_PART.get(partNumber);
      const previous = previousModels.get(partNumber);
      return previous ? { ...previous } : createModelState(model);
    });

    // Drop stale availability for SKUs that are no longer watched — or are
    // being (re-)added right now — and have no fresh open real in-stock
    // session. Otherwise re-watching such a SKU after `staleOpenWindowMs`
    // would compare against the old `in_stock` value and swallow the alert.
    this._pruneStaleRealAvailability({ previousWatchedSet });

    this._recomputeAggregates({ delivery: this.delivery });
  }

  /**
   * Remove `lastRealAvailability` entries whose SKU is not currently watched
   * (or, when `previousWatchedSet` is given, was not watched before this
   * rebuild) unless the key still has a fresh open real session in history.
   */
  _pruneStaleRealAvailability({ previousWatchedSet = null, nowMs = Date.now() } = {}) {
    const watchedSet = new Set(this.watchedParts);
    const activeRealSet = new Set(this.historyStore.getActiveRealKeys(nowMs));
    for (const key of Array.from(this.lastRealAvailability.keys())) {
      if (activeRealSet.has(key)) continue;
      const separator = key.indexOf('|');
      const partNumber = separator === -1 ? '' : key.slice(separator + 1);
      const notWatched = !watchedSet.has(partNumber);
      const newlyWatched =
        previousWatchedSet !== null && !previousWatchedSet.has(partNumber);
      if (notWatched || newlyWatched) {
        this.lastRealAvailability.delete(key);
      }
    }
  }

  // ---------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------

  start() {
    if (this.started) return this;
    this.started = true;
    this._scheduleNext(0);
    this._emitState();
    return this;
  }

  stop() {
    this.started = false;
    this._clearTimer();
    this._touch();
    this._emitState();
    return this;
  }

  _clearTimer() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.nextCheckAt = null;
  }

  _scheduleNext(customDelayMs) {
    this._clearTimer();
    if (!this.started || !this.enabled) return;

    const now = Date.now();
    const cost = this._requestCost();
    const effectiveDelayMs =
      typeof customDelayMs === 'number' && customDelayMs >= 0
        ? customDelayMs
        : Math.max(
            this.intervalSec * 1000,
            this.cooldown.remainingMs(now),
            this.tokenBucket.reserveDelayMs(now, cost),
          );

    this.nextCheckAt = Date.now() + effectiveDelayMs;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.nextCheckAt = null;
      this._runScheduledCheck();
    }, effectiveDelayMs);
    // Never keep the event loop alive just for the poll timer.
    if (this.timer && typeof this.timer.unref === 'function') this.timer.unref();
  }

  async _runScheduledCheck() {
    try {
      await this.checkNow();
    } catch (error) {
      // checkNow already normalizes errors; guard against accidental throws.
      this.lastError = (error && error.message) || String(error);
    }
    // `checkNow()` may already have armed a near-immediate follow-up round
    // (watch-list change mid-flight); don't clobber it with the full interval.
    if (!this.timer) this._scheduleNext();
    // Push the refreshed nextCheckAt so SSE clients never show a stale countdown.
    this._emitState();
  }

  // ---------------------------------------------------------------------
  // Checking
  // ---------------------------------------------------------------------

  /**
   * Perform a pickup availability check.
   * @returns {Promise<{ ok: boolean, message: string, state: object }>}
   */
  async checkNow({ manual = false } = {}) {
    const now = Date.now();
    // Freeze the watch list for this round. `updateSettings()` may add SKUs
    // while the HTTP requests are in flight; those must not be reported as
    // `unknown` from a payload that never asked for them.
    const requestedParts = this.watchedParts.slice();
    const requestedSet = new Set(requestedParts);
    const cost = Math.max(
      1,
      Math.ceil(requestedParts.length / MAX_PARTS_PER_PICKUP_REQUEST),
    );

    if (
      manual &&
      this.lastRealCheckAt > 0 &&
      now - this.lastRealCheckAt < this.minManualRefreshGapMs
    ) {
      return { ok: false, message: '请求过于频繁，请稍候再试', state: this.getState() };
    }

    if (this.isChecking) {
      return { ok: false, message: '正在检查中，请稍候', state: this.getState() };
    }

    if (this.cooldown.isCoolingDown(now)) {
      const seconds = Math.ceil(this.cooldown.remainingMs(now) / 1000);
      return {
        ok: false,
        message: `监控冷却中，请 ${seconds} 秒后再试`,
        state: this.getState(),
        cooldown: true,
      };
    }

    if (!this.tokenBucket.tryConsume(now, cost)) {
      const seconds = Math.ceil(this.tokenBucket.reserveDelayMs(now, cost) / 1000);
      return {
        ok: false,
        message: `请求预算不足，请 ${seconds} 秒后再试`,
        state: this.getState(),
        budgetExhausted: true,
      };
    }

    this.isChecking = true;
    // `requestedParts` was snapshotted above, so any earlier follow-up request
    // is satisfied by this round; only edits landing from now on re-arm it.
    this._pendingImmediateCheck = false;
    this.lastRealCheckAt = now;
    this.checkCount += 1;
    this._touch();
    this._emitState();

    const startedAt = Date.now();
    let result;

    try {
      const pickup = await fetchKantoPickup({
        parts: requestedParts,
        location: this.location,
        fetchImpl: this.fetchImpl,
        timeoutMs: this.requestTimeoutMs,
      });

      this.lastLatencyMs = Date.now() - startedAt;

      const shouldRefreshDelivery =
        Object.keys(this.delivery).length === 0 ||
        requestedParts.some(
          (partNumber) =>
            !Object.prototype.hasOwnProperty.call(this.delivery, partNumber),
        ) ||
        this.checkCount % this.deliveryRefreshEvery === 0;

      let delivery = this.delivery;
      if (shouldRefreshDelivery) {
        const fresh = await fetchDeliveryEta({
          parts: requestedParts,
          location: this.location,
          fetchImpl: this.fetchImpl,
          timeoutMs: this.deliveryTimeoutMs,
        });
        if (fresh && Object.keys(fresh).length > 0) delivery = fresh;
        this.delivery = delivery;
      }

      const alerts = this._applyPickup(pickup, delivery, { requestedSet });
      const historyStructureChanged = this._historyStructureChangedDuringPickup === true;
      this._historyStructureChangedDuringPickup = false;

      this.cooldown.recordSuccess(Date.now());
      this.lastCheckedAt = new Date().toISOString();
      this.lastError = null;
      this._touch();

      this.isChecking = false;

      if (alerts.length > 0) {
        this.lastRestockAt = new Date().toISOString();
        this._logRestockEvents(alerts, { simulated: false });
        const payload = {
          alerts,
          simulated: false,
          timestamp: new Date().toISOString(),
        };
        // State first so clients have the new store data before the toast.
        this._emitState();
        if (historyStructureChanged) this.emit('history', this.getHistoryPayload());
        this.emit('restock', payload);
        await this._notifyRestock(alerts, { simulated: false });
      } else {
        this._emitState();
        if (historyStructureChanged) this.emit('history', this.getHistoryPayload());
      }

      result = {
        ok: true,
        message: alerts.length > 0 ? `检测到 ${alerts.length} 条补货` : '查询完成，暂无关东圈门店现货',
        state: this.getState(),
      };
    } catch (error) {
      const status = error && error.status;
      const code = error && error.code;

      this.lastLatencyMs = Date.now() - startedAt;
      this.lastCheckedAt = new Date().toISOString();

      if (code === 'BLOCKED') {
        const block = this.cooldown.recordBlock(Date.now());
        this.lastError = `被 Apple 风控拦截（HTTP ${status}），冷却 ${Math.round(
          block.durationMs / 1000,
        )} 秒`;
        this._pushEvent({
          type: 'cooldown',
          title: '🚧 触发 Apple 风控冷却',
          message: this.lastError,
          level: block.level,
          cooldownUntil: new Date(block.cooldownUntil).toISOString(),
          status: status ?? null,
        });
      } else {
        this.lastError = (error && error.message) || '查询失败';
        this._pushEvent({
          type: 'error',
          title: '⚠️ 查询异常',
          message: this.lastError,
          code: code || 'UNKNOWN',
          status: status ?? null,
        });
      }

      this.isChecking = false;
      this._touch();
      this._emitState();

      result = {
        ok: false,
        message: this.lastError,
        state: this.getState(),
        code: code || 'UNKNOWN',
      };
    } finally {
      // A watch-list edit landed while this round was running: start the
      // follow-up round immediately so the newly added SKUs stop showing
      // `pending` (unless a block cooldown was just recorded).
      // Always consume the flag so a skipped follow-up (disabled / cooling
      // down / stopped) never triggers a redundant back-to-back round later.
      const pending = this._pendingImmediateCheck;
      this._pendingImmediateCheck = false;
      if (
        pending &&
        this.started &&
        this.enabled &&
        !this.cooldown.isCoolingDown()
      ) {
        this._scheduleNext(50);
        this._emitState();
      }
    }

    return result;
  }

  // ---------------------------------------------------------------------
  // State mutation
  // ---------------------------------------------------------------------

  _defaultQuoteFor(availability) {
    switch (availability) {
      case 'in_stock':
        return '有货，可到店自提';
      case 'out_of_stock':
        return '暂无现货';
      case 'ineligible':
        return '该商品不支持到店自提';
      case 'not_open':
        return '尚未开放预约';
      default:
        return '暂无自提信息';
    }
  }

  /**
   * Apply a pickup payload to internal state. Returns the list of real
   * restock alerts (store + part that transitioned into `in_stock`).
   */
  _applyPickup(pickup, delivery = {}, { requestedSet = null } = {}) {
    const previousAvailability = new Map();
    for (const store of this.stores) {
      for (const part of store.parts) {
        previousAvailability.set(`${store.storeNumber}|${part.partNumber}`, part);
      }
    }

    // Live data replaces any simulated state.
    this.isSimulated = false;

    const nowIso = new Date().toISOString();
    const alerts = [];

    const payloadStores = Array.isArray(pickup && pickup.stores) ? pickup.stores : [];
    const payloadByNumber = new Map(
      payloadStores.map((store) => [store.storeNumber, store]),
    );

    const orderedEntries = [
      ...KANTO_STORES.map((meta) => ({
        canonical: meta,
        payload: payloadByNumber.get(meta.storeNumber) || null,
      })),
      ...payloadStores
        .filter((store) => !KANTO_STORE_BY_NUMBER.has(store.storeNumber))
        .map((store) => ({ canonical: null, payload: store })),
    ];

    const nextStores = [];

    for (const { canonical, payload } of orderedEntries) {
      const storeNumber = canonical ? canonical.storeNumber : payload.storeNumber;
      const meta = {
        storeNumber,
        storeName: canonical ? canonical.storeName : payload.storeName,
        displayName: canonical ? canonical.displayName : payload.displayName,
        city: canonical ? canonical.city : payload.city,
        state: canonical ? canonical.state : payload.state || '東京都',
        postalCode: canonical ? canonical.postalCode : payload.postalCode,
        address: canonical ? canonical.address : payload.address,
        phone: canonical ? canonical.phone : payload.phone,
        hours: canonical ? canonical.hours : payload.hours,
        storeUrl: canonical ? canonical.storeUrl : payload.storeUrl,
        isCanonical: Boolean(canonical),
      };

      const parts = this.partNumbers.map((partNumber) => {
        const model = this.modelByPart.get(partNumber);
        const prev =
          previousAvailability.get(`${storeNumber}|${partNumber}`) || null;

        // SKU added while this round was already in flight: the payload never
        // requested it, so keep its `pending` placeholder instead of marking
        // it `unknown` (which would look like a hard failure to the client).
        if (requestedSet && !requestedSet.has(partNumber)) {
          return prev
            ? { ...prev }
            : {
                partNumber,
                modelName: model ? model.name : partNumber,
                colorKey: model ? model.colorKey : null,
                availability: 'pending',
                pickupDisplay: null,
                storeSelectionEnabled: null,
                quote: PENDING_QUOTE,
                pickupSearchQuote: null,
                productTitle: null,
                simulated: false,
                lastChangedAt: null,
              };
        }

        const remote = payload && payload.parts ? payload.parts[partNumber] : null;

        let availability;
        let pickupDisplay = null;
        let storeSelectionEnabled = null;
        let quote;
        let pickupSearchQuote = null;
        let productTitle = null;

        if (remote) {
          availability = remote.availability;
          pickupDisplay = remote.pickupDisplay ?? null;
          storeSelectionEnabled = remote.storeSelectionEnabled ?? null;
          quote = remote.quote || this._defaultQuoteFor(availability);
          pickupSearchQuote = remote.pickupSearchQuote ?? null;
          productTitle = remote.productTitle ?? null;
        } else {
          availability = 'unknown';
          quote =
            prev && prev.availability === 'pending' ? PENDING_QUOTE : '未返回该门店数据';
        }

        const changed = !prev || prev.availability !== availability;

        // Real restock detection is driven by the server-reported availability
        // only, so simulated restocks never mask (or duplicate) a real one.
        const availabilityKey = `${storeNumber}|${partNumber}`;
        const lastReal = this.lastRealAvailability.get(availabilityKey) ?? 'pending';
        if (lastReal !== 'in_stock' && availability === 'in_stock') {
          alerts.push({
            storeNumber,
            storeName: meta.storeName,
            displayName: meta.displayName,
            partNumber,
            modelName: model ? model.name : partNumber,
            colorCn: model ? model.colorCn : null,
            colorJp: model ? model.colorJp : null,
            quote,
            pickupDisplay,
            buyUrl: (model && model.buyUrl) || ENDPOINTS.productPage,
            simulated: false,
          });
        }
        this.lastRealAvailability.set(availabilityKey, availability);

        return {
          partNumber,
          modelName: model ? model.name : partNumber,
          colorKey: model ? model.colorKey : null,
          availability,
          pickupDisplay,
          storeSelectionEnabled,
          quote,
          pickupSearchQuote,
          productTitle,
          simulated: false,
          lastChangedAt: changed ? nowIso : prev ? prev.lastChangedAt : null,
        };
      });

      nextStores.push({
        ...meta,
        parts,
      });
    }

    this.stores = nextStores;
    this._recomputeAggregates({ delivery, nowIso, alerts });

    // Reconcile restock history against this real (non-simulated) check. The
    // 'history' event itself is emitted by `checkNow()` right after the state
    // event so SSE clients always receive coherent snapshots.
    const historyResult = this.historyStore.syncRealCheck({
      stores: this.stores,
      modelByPart: this.modelByPart,
      nowIso,
    });
    this._historyStructureChangedDuringPickup = historyResult.structureChanged === true;

    // History may just have closed an orphan unwatched session past
    // `staleOpenWindowMs`; drop its stale availability entry right away.
    const nowMs = Date.parse(nowIso);
    this._pruneStaleRealAvailability({
      nowMs: Number.isFinite(nowMs) ? nowMs : Date.now(),
    });

    return alerts;
  }

  _recomputeAggregates({ delivery = this.delivery, nowIso = new Date().toISOString(), alerts = [] } = {}) {
    const alertParts = new Set(alerts.map((alert) => alert.partNumber));

    for (const store of this.stores) {
      const inStockParts = store.parts.filter((part) => part.availability === 'in_stock');
      store.inStockCount = inStockParts.length;
      store.hasStock = inStockParts.length > 0;
    }

    const previousModels = new Map(this.models.map((model) => [model.partNumber, model]));

    this.models = this.models.map((model) => {
      const prev = previousModels.get(model.partNumber) || model;
      const inStockStoreNumbers = [];
      let firstQuote = null;
      let anyResolved = false;

      for (const store of this.stores) {
        const part = store.parts.find((item) => item.partNumber === model.partNumber);
        if (!part) continue;
        if (part.availability !== 'pending') anyResolved = true;
        if (part.availability === 'in_stock') {
          inStockStoreNumbers.push(store.storeNumber);
          if (!firstQuote) firstQuote = part.quote;
        } else if (!firstQuote && part.quote && part.quote !== PENDING_QUOTE) {
          firstQuote = part.quote;
        }
      }

      const eta = delivery && delivery[model.partNumber] ? delivery[model.partNumber] : null;

      // A just-added part has not been queried yet: stay `pending` instead of
      // reporting a bogus "out of stock" until the next round answers.
      if (!anyResolved) {
        return {
          ...model,
          availability: 'pending',
          inStockStoreCount: 0,
          inStockStoreNumbers: [],
          quote: prev.quote || PENDING_QUOTE,
          lastChangedAt: prev.lastChangedAt || null,
          deliveryEstimate: eta ? eta.deliveryEstimate ?? null : prev.deliveryEstimate ?? null,
          isBuyable: eta ? eta.isBuyable === true : prev.isBuyable ?? null,
        };
      }

      const availability = inStockStoreNumbers.length > 0 ? 'in_stock' : 'out_of_stock';
      const changed = prev.availability !== availability;

      return {
        ...model,
        availability,
        inStockStoreCount: inStockStoreNumbers.length,
        inStockStoreNumbers,
        quote: firstQuote || prev.quote || this._defaultQuoteFor(availability),
        lastChangedAt:
          changed || alertParts.has(model.partNumber) ? nowIso : prev.lastChangedAt || null,
        deliveryEstimate: eta ? eta.deliveryEstimate ?? null : prev.deliveryEstimate ?? null,
        isBuyable: eta ? eta.isBuyable === true : prev.isBuyable ?? null,
      };
    });
  }

  // ---------------------------------------------------------------------
  // Simulation
  // ---------------------------------------------------------------------

  async simulateRestock({ storeNumber = 'R079', partNumber } = {}) {
    const store = this.stores.find((item) => item.storeNumber === storeNumber);
    if (!store) {
      return { ok: false, message: `未知的门店编号：${storeNumber}`, state: this.getState() };
    }

    const requestedPart =
      typeof partNumber === 'string' && partNumber.trim() !== ''
        ? partNumber.trim()
        : this.watchedParts[0];

    if (!MODEL_BY_PART.has(requestedPart)) {
      return { ok: false, message: `未知的商品型号：${requestedPart}`, state: this.getState() };
    }
    if (!this.watchedParts.includes(requestedPart)) {
      return {
        ok: false,
        message: `该机型未在监控列表中：${requestedPart}`,
        state: this.getState(),
      };
    }

    const effectivePartNumber = requestedPart;
    const part = store.parts.find((item) => item.partNumber === effectivePartNumber);
    if (!part) {
      return {
        ok: false,
        message: `未知的商品型号：${effectivePartNumber}`,
        state: this.getState(),
      };
    }

    const model = MODEL_BY_PART.get(effectivePartNumber);
    const nowIso = new Date().toISOString();

    part.availability = 'in_stock';
    part.pickupDisplay = 'available';
    part.storeSelectionEnabled = true;
    part.quote = '明日 受取可能（模拟测试）';
    part.simulated = true;
    part.lastChangedAt = nowIso;

    this.isSimulated = true;
    this.lastRestockAt = nowIso;

    const alert = {
      storeNumber: store.storeNumber,
      storeName: store.storeName,
      displayName: store.displayName,
      partNumber: effectivePartNumber,
      modelName: model ? model.name : effectivePartNumber,
      colorCn: model ? model.colorCn : null,
      colorJp: model ? model.colorJp : null,
      quote: part.quote,
      pickupDisplay: 'available',
      buyUrl: (model && model.buyUrl) || ENDPOINTS.productPage,
      simulated: true,
    };

    this.historyStore.recordSimulated(alert, store, model, nowIso);

    this._recomputeAggregates({ nowIso, alerts: [alert] });
    this._logRestockEvents([alert], { simulated: true });
    this._touch();

    const payload = {
      alerts: [alert],
      simulated: true,
      timestamp: nowIso,
    };

    this._emitState();
    this.emit('history', this.getHistoryPayload());
    this.emit('restock', payload);

    await this._notifyRestock([alert], { simulated: true });

    return {
      ok: true,
      message: `已模拟 ${store.displayName} 的 ${part.modelName} 补货`,
      state: this.getState(),
    };
  }

  // ---------------------------------------------------------------------
  // History
  // ---------------------------------------------------------------------

  /** Snapshot for `GET /api/history` and the `history` SSE event. */
  getHistoryPayload() {
    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      counts: this.historyStore.getCounts(),
      models: MODELS,
      seriesCatalog: SERIES_CATALOG,
      watchedParts: [...this.watchedParts],
      stores: KANTO_STORES,
      records: this.historyStore.getRecords(),
    };
  }

  clearSimulatedHistory() {
    const { removed } = this.historyStore.clearSimulated();
    this._touch();
    this._emitState();
    this.emit('history', this.getHistoryPayload());
    return { ok: true, removed, ...this.getHistoryPayload() };
  }

  // ---------------------------------------------------------------------
  // Settings
  // ---------------------------------------------------------------------

  updateSettings({ enabled, intervalSec, macNotify, webhookUrl, watchedParts } = {}) {
    let changed = false;
    let addedParts = [];

    if (enabled !== undefined) {
      if (typeof enabled !== 'boolean') {
        throw validationError('enabled 必须是布尔值');
      }
      if (enabled !== this.enabled) changed = true;
      this.enabled = enabled;
    }

    if (intervalSec !== undefined) {
      const value = Number(intervalSec);
      if (!Number.isFinite(value) || value < 1 || value > 86_400) {
        throw validationError('intervalSec 必须是 1 - 86400 之间的数字');
      }
      const rounded = Math.round(value);
      if (rounded !== this.intervalSec) changed = true;
      this.intervalSec = rounded;
    }

    if (macNotify !== undefined) {
      if (typeof macNotify !== 'boolean') {
        throw validationError('macNotify 必须是布尔值');
      }
      this.macNotify = macNotify;
    }

    if (webhookUrl !== undefined) {
      if (webhookUrl !== null && typeof webhookUrl !== 'string') {
        throw validationError('webhookUrl 必须是字符串');
      }
      const validated = validateWebhookUrl(webhookUrl || '', {
        allowEmpty: true,
        allowPrivate: this.allowPrivateWebhook,
      });
      if (!validated.ok) {
        throw validationError(validated.message || 'webhookUrl 不是合法的 URL');
      }
      this.webhookUrl = validated.url;
    }

    if (watchedParts !== undefined) {
      if (!Array.isArray(watchedParts)) {
        throw validationError('watchedParts 必须是机型编号数组');
      }

      const requested = [];
      const unknown = [];
      for (const raw of watchedParts) {
        const partNumber = typeof raw === 'string' ? raw.trim() : '';
        if (!partNumber) continue;
        if (!MODEL_BY_PART.has(partNumber)) {
          if (!unknown.includes(partNumber)) unknown.push(partNumber);
          continue;
        }
        if (!requested.includes(partNumber)) requested.push(partNumber);
      }

      if (unknown.length > 0) {
        throw validationError(`包含未知的机型编号：${unknown.join(', ')}`);
      }
      if (requested.length === 0) {
        throw validationError('请至少选择 1 款有效的监控机型');
      }

      // Canonical MODELS order, regardless of the order the client sent.
      const nextWatchedParts = MODELS.filter((model) =>
        requested.includes(model.partNumber),
      ).map((model) => model.partNumber);

      const sameSelection =
        nextWatchedParts.length === this.watchedParts.length &&
        nextWatchedParts.every((partNumber, index) => this.watchedParts[index] === partNumber);

      if (!sameSelection) {
        addedParts = nextWatchedParts.filter(
          (partNumber) => !this.watchedParts.includes(partNumber),
        );
        this._rebuildForWatchedParts(nextWatchedParts);
        changed = true;
      }
    }

    // Persist whenever the update succeeds, so the dashboard is the source of
    // truth across restarts. Write failures must never break the API call.
    if (this.settingsFile) {
      writeSettingsFile(this.settingsFile, {
        enabled: this.enabled,
        intervalSec: this.intervalSec,
        macNotify: this.macNotify,
        webhookUrl: this.webhookUrl,
        watchedParts: this.watchedParts,
      });
    }

    this._touch();

    const canAutoRefresh =
      this.started &&
      this.enabled &&
      !this.isChecking &&
      !this.cooldown.isCoolingDown();

    // A round is already in flight and it fetched the *old* watch list, so the
    // newly added SKUs would stay `pending` until the next interval. Arm an
    // immediate follow-up round that `checkNow()` schedules on exit.
    if (addedParts.length > 0 && this.isChecking) {
      this._pendingImmediateCheck = true;
    }

    // Newly watched models have no data yet: refresh soon so the dashboard
    // fills in without waiting for a whole interval.
    if (addedParts.length > 0 && canAutoRefresh) {
      this._scheduleNext(50);
    } else if (changed) {
      if (this.started && this.enabled && !this.isChecking) {
        this._scheduleNext();
      } else if (this.started && !this.enabled) {
        this._clearTimer();
      } else if (!this.started) {
        this._clearTimer();
      }
    }

    this._emitState();
    return this.getState();
  }

  // ---------------------------------------------------------------------
  // Events / notifications
  // ---------------------------------------------------------------------

  _pushEvent(entry) {
    this.eventSeq += 1;
    const record = {
      id: this.eventSeq,
      timestamp: new Date().toISOString(),
      ...entry,
    };

    this.events.unshift(record);
    if (this.events.length > MAX_EVENTS) {
      this.events = this.events.slice(0, MAX_EVENTS);
    }
    return record;
  }

  _logRestockEvents(alerts, { simulated }) {
    const timestamp = new Date().toISOString();

    for (const alert of alerts) {
      this._pushEvent({
        type: simulated ? 'simulated_restock' : 'restock',
        title: simulated ? '🧪 模拟补货提醒' : '🎉 检测到补货',
        message: `${alert.displayName || alert.storeName} · ${alert.modelName} 可到店自提`,
        storeNumber: alert.storeNumber,
        storeName: alert.storeName,
        partNumber: alert.partNumber,
        modelName: alert.modelName,
        quote: alert.quote || null,
        simulated: Boolean(simulated),
        timestamp,
      });
    }
  }

  async _notifyRestock(alerts, { simulated }) {
    if (alerts.length === 0) return;

    const prefix = simulated ? '【模拟】' : '';
    const title = `${prefix}🎉 关东圈 Apple Store 补货提醒`;
    const lines = alerts.map(
      (alert) =>
        `${alert.displayName || alert.storeName}｜${alert.modelName}${
          alert.quote ? `｜${alert.quote}` : ''
        }`,
    );
    const message = lines.join('\n');

    const tasks = [];

    if (this.macNotify && process.platform === 'darwin') {
      tasks.push(
        Promise.resolve()
          .then(() =>
            this.macNotifySender({
              title,
              subtitle: simulated ? '模拟测试通知' : 'Kanto Apple Store',
              message,
            }),
          )
          .catch(() => ({ ok: false })),
      );
    }

    if (this.webhookUrl) {
      tasks.push(
        Promise.resolve()
          .then(() =>
            this.webhookSender({
              webhookUrl: this.webhookUrl,
              title,
              message,
              alerts,
              fetchImpl: this.fetchImpl,
              allowPrivate: this.allowPrivateWebhook,
            }),
          )
          .catch(() => ({ ok: false })),
      );
    }

    if (tasks.length > 0) {
      await Promise.all(tasks);
      this._touch();
    }
  }

  // ---------------------------------------------------------------------
  // Snapshot
  // ---------------------------------------------------------------------

  _touch() {
    this.updatedAt = new Date().toISOString();
  }

  _emitState() {
    this.emit('state', this.getState());
  }

  getState() {
    const now = Date.now();
    const budget = this.tokenBucket.getState(now);
    const cooldown = this.cooldown.getState(now);

    return {
      updatedAt: this.updatedAt,
      lastCheckedAt: this.lastCheckedAt,
      nextCheckAt: this.nextCheckAt ? new Date(this.nextCheckAt).toISOString() : null,
      isChecking: this.isChecking,
      isSimulated: this.isSimulated,
      monitor: {
        enabled: this.enabled,
        intervalSec: this.intervalSec,
        checkCount: this.checkCount,
        lastLatencyMs: this.lastLatencyMs,
        lastError: this.lastError,
        cooldownUntil: cooldown.isCoolingDown && cooldown.cooldownUntil
          ? new Date(cooldown.cooldownUntil).toISOString()
          : null,
        cooldownLevel: cooldown.level,
        watchedPartCount: this.watchedParts.length,
        requestsPerRound: this._requestCost(),
        budget: {
          tokens: budget.tokens,
          capacity: budget.capacity,
          refillEverySec: budget.refillEverySec,
        },
      },
      settings: {
        macNotify: this.macNotify,
        webhookUrl: this.webhookUrl,
        watchedParts: [...this.watchedParts],
      },
      catalog: clone(MODELS),
      seriesCatalog: clone(SERIES_CATALOG),
      historySummary: this.historyStore.getCounts(),
      models: clone(this.models),
      stores: clone(this.stores),
      events: clone(this.events),
    };
  }
}

module.exports = {
  StockMonitor,
  AVAILABILITY_LABEL,
  PENDING_QUOTE,
  MAX_EVENTS,
};
