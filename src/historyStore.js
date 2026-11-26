'use strict';

const fs = require('node:fs');
const path = require('node:path');

const { MODEL_BY_PART } = require('./config');

const HISTORY_FILE_MODE = 0o600;
const DEFAULT_MAX_RECORDS = 2000;
const DEFAULT_STALE_OPEN_WINDOW_MS = 10 * 60_000;

function cleanString(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/** @returns {string|null} an ISO timestamp string, or null when unparseable. */
function toIsoString(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

function toDurationMs(value) {
  if (value === null || value === undefined) return null;
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) return null;
  return Math.round(numeric);
}

/**
 * Sanitize one persisted record. Returns null for entries that cannot describe
 * a real observation (missing store / part / timestamp).
 */
function normalizeRecord(raw, index) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const storeNumber = cleanString(raw.storeNumber);
  const partNumber = cleanString(raw.partNumber);
  const detectedAt = toIsoString(raw.detectedAt);
  if (!storeNumber || !partNumber || !detectedAt) return null;

  const stillInStock = raw.stillInStock === true;
  const detectedMs = Date.parse(detectedAt);
  const lastSeenInStockAt = toIsoString(raw.lastSeenInStockAt) || detectedAt;
  // Older records predate `series`/`capacity`; enrich them from the catalog.
  const model = MODEL_BY_PART.get(partNumber) || null;

  return {
    id: cleanString(raw.id) || `rst_${detectedMs}_${index}`,
    storeNumber,
    storeName: cleanString(raw.storeName),
    displayName: cleanString(raw.displayName),
    state: cleanString(raw.state),
    city: cleanString(raw.city),
    partNumber,
    modelName: cleanString(raw.modelName),
    series: cleanString(raw.series) || (model ? model.series : null),
    capacity: cleanString(raw.capacity) || (model ? model.capacity : null),
    colorKey: cleanString(raw.colorKey),
    colorCn: cleanString(raw.colorCn),
    colorJp: cleanString(raw.colorJp),
    quote: cleanString(raw.quote),
    buyUrl: cleanString(raw.buyUrl),
    storeUrl: cleanString(raw.storeUrl),
    detectedAt,
    lastSeenInStockAt,
    soldOutAt: stillInStock ? null : toIsoString(raw.soldOutAt),
    durationMs: stillInStock ? null : toDurationMs(raw.durationMs),
    durationApproximate: stillInStock ? false : raw.durationApproximate === true,
    stillInStock,
    simulated: raw.simulated === true,
  };
}

function sortRecords(records) {
  records.sort((a, b) => Date.parse(b.detectedAt) - Date.parse(a.detectedAt));
  return records;
}

/**
 * Persists restock sessions (real + simulated) to an optional local JSON file
 * and computes in-stock durations from consecutive availability checks.
 *
 * Every disk failure degrades gracefully: the monitor keeps working with an
 * in-memory history when the file is missing, unreadable or corrupt.
 */
class HistoryStore {
  constructor({
    historyFile = null,
    maxRecords = DEFAULT_MAX_RECORDS,
    staleOpenWindowMs = DEFAULT_STALE_OPEN_WINDOW_MS,
  } = {}) {
    this.historyFile =
      typeof historyFile === 'string' && historyFile.trim() !== ''
        ? historyFile
        : null;
    this.maxRecords =
      Number.isFinite(Number(maxRecords)) && Number(maxRecords) > 0
        ? Math.floor(Number(maxRecords))
        : DEFAULT_MAX_RECORDS;
    this.staleOpenWindowMs =
      Number.isFinite(Number(staleOpenWindowMs)) && Number(staleOpenWindowMs) >= 0
        ? Number(staleOpenWindowMs)
        : DEFAULT_STALE_OPEN_WINDOW_MS;

    /** @type {Array<object>} newest `detectedAt` first */
    this.records = [];
    this.seq = 0;
    this.writeSeq = 0;

    this._load();
  }

  // ---------------------------------------------------------------------
  // Persistence
  // ---------------------------------------------------------------------

  _load() {
    if (!this.historyFile) return;

    let raw;
    try {
      raw = fs.readFileSync(this.historyFile, 'utf8');
    } catch (error) {
      return; // missing / unreadable file: start empty
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      return; // corrupt JSON: start empty rather than crash the monitor
    }

    const list =
      parsed && typeof parsed === 'object' && Array.isArray(parsed.records)
        ? parsed.records
        : [];

    const normalized = [];
    for (let index = 0; index < list.length; index += 1) {
      const record = normalizeRecord(list[index], index);
      if (record) normalized.push(record);
    }

    this.records = normalized;
    this._sortAndCap();
  }

  /** Atomically (temp file + rename) persist the history file, 0600. */
  _persist() {
    if (!this.historyFile) return false;

    const directory = path.dirname(this.historyFile);
    this.writeSeq += 1;
    const tempFile = path.join(
      directory,
      `.${path.basename(this.historyFile)}.${process.pid}.${Date.now()}.${this.writeSeq}.${Math.random()
        .toString(36)
        .slice(2)}.tmp`,
    );
    const payload = `${JSON.stringify({ records: this.records }, null, 2)}\n`;

    try {
      fs.mkdirSync(directory, { recursive: true });
      // `wx` guarantees we never reuse (or truncate) an existing temp file.
      fs.writeFileSync(tempFile, payload, { mode: HISTORY_FILE_MODE, flag: 'wx' });
      // `mode` is masked by the process umask, so tighten it explicitly before
      // the rename (never expose a window with wider permissions).
      try {
        fs.chmodSync(tempFile, HISTORY_FILE_MODE);
      } catch (error) {
        // Best effort only (e.g. filesystems without chmod support).
      }
      fs.renameSync(tempFile, this.historyFile);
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

  /**
   * Recombine + cap by priority so simulated records can never evict real
   * history, and open real sessions are always retained in full:
   *   1) active real sessions (`stillInStock`)   — always kept
   *   2) closed real sessions                    — newest first, fills the budget
   *   3) simulated records                       — newest first, capped to the rest
   */
  _sortAndCap() {
    const activeReal = [];
    const closedReal = [];
    const simulated = [];

    for (const record of this.records) {
      if (record.simulated === true) simulated.push(record);
      else if (record.stillInStock) activeReal.push(record);
      else closedReal.push(record);
    }

    sortRecords(closedReal);
    const closedBudget = Math.max(0, this.maxRecords - activeReal.length);
    if (closedReal.length > closedBudget) closedReal.length = closedBudget;

    sortRecords(simulated);
    const simulatedCap = Math.min(
      200,
      Math.max(0, this.maxRecords - activeReal.length - closedReal.length),
    );
    if (simulated.length > simulatedCap) simulated.length = simulatedCap;

    this.records = sortRecords([...activeReal, ...closedReal, ...simulated]);
  }

  _nextId(nowMs) {
    let id;
    do {
      this.seq += 1;
      id = `rst_${nowMs}_${this.seq}`;
    } while (this.records.some((record) => record.id === id));
    return id;
  }

  // ---------------------------------------------------------------------
  // Queries
  // ---------------------------------------------------------------------

  /**
   * Keys (`"${storeNumber}|${partNumber}"`) of open real sessions whose last
   * in-stock observation is still fresh. Used to seed `lastRealAvailability`
   * on boot so a quick restart neither re-alerts nor splits a session.
   *
   * @returns {string[]}
   */
  getActiveRealKeys(nowMs = Date.now()) {
    const keys = [];
    for (const record of this.records) {
      if (record.simulated || !record.stillInStock) continue;
      const lastSeenMs = Date.parse(record.lastSeenInStockAt || record.detectedAt);
      if (!Number.isFinite(lastSeenMs)) continue;
      if (nowMs - lastSeenMs > this.staleOpenWindowMs) continue;
      keys.push(`${record.storeNumber}|${record.partNumber}`);
    }
    return keys;
  }

  getCounts() {
    let totalReal = 0;
    let totalSimulated = 0;
    let activeInStock = 0;

    for (const record of this.records) {
      if (record.simulated) {
        totalSimulated += 1;
        continue;
      }
      totalReal += 1;
      if (record.stillInStock) activeInStock += 1;
    }

    return { totalReal, totalSimulated, activeInStock };
  }

  /** @returns {Array<object>} shallow clones, newest `detectedAt` first. */
  getRecords() {
    return this.records.map((record) => ({ ...record }));
  }

  _findOpenReal(storeNumber, partNumber) {
    return (
      this.records.find(
        (record) =>
          !record.simulated &&
          record.stillInStock &&
          record.storeNumber === storeNumber &&
          record.partNumber === partNumber,
      ) || null
    );
  }

  // ---------------------------------------------------------------------
  // Mutations
  // ---------------------------------------------------------------------

  _lookupModel(modelByPart, partNumber) {
    if (!modelByPart) return null;
    if (typeof modelByPart.get === 'function') return modelByPart.get(partNumber) || null;
    if (typeof modelByPart === 'object' && modelByPart !== null) {
      return modelByPart[partNumber] || null;
    }
    return null;
  }

  /** Build the canonical record shape from live monitor state. */
  _buildRecord({ store = {}, part = {}, alert = null, model = null, nowIso, simulated = false }) {
    const source = alert || {};
    const nowMs = Date.parse(nowIso);
    const detectedAt = Number.isFinite(nowMs) ? new Date(nowMs).toISOString() : nowIso;
    const partNumber = source.partNumber || part.partNumber || null;
    // Fall back to the static catalog when the caller did not pass a model.
    const catalogModel = partNumber ? MODEL_BY_PART.get(partNumber) || null : null;

    return {
      id: this._nextId(Number.isFinite(nowMs) ? nowMs : Date.now()),
      storeNumber: source.storeNumber || store.storeNumber || null,
      storeName: source.storeName || store.storeName || null,
      displayName: source.displayName || store.displayName || null,
      state: store.state || null,
      city: store.city || null,
      partNumber,
      modelName: source.modelName || (model && model.name) || part.modelName || null,
      series: (model && model.series) || (catalogModel && catalogModel.series) || null,
      capacity: (model && model.capacity) || (catalogModel && catalogModel.capacity) || null,
      colorKey: (model && model.colorKey) || part.colorKey || null,
      colorCn: source.colorCn || (model && model.colorCn) || null,
      colorJp: source.colorJp || (model && model.colorJp) || null,
      quote: source.quote || part.quote || null,
      buyUrl: source.buyUrl || (model && model.buyUrl) || null,
      storeUrl: store.storeUrl || null,
      detectedAt,
      lastSeenInStockAt: detectedAt,
      soldOutAt: simulated ? detectedAt : null,
      durationMs: simulated ? 0 : null,
      durationApproximate: false,
      stillInStock: simulated ? false : true,
      simulated: Boolean(simulated),
    };
  }

  _closeRecord(record, { soldOutAt, durationMs, durationApproximate }) {
    record.stillInStock = false;
    record.soldOutAt = soldOutAt;
    record.durationMs = durationMs;
    record.durationApproximate = durationApproximate;
    return record;
  }

  /**
   * Reconcile persisted real sessions against the latest real pickup check.
   *
   * @param {{ stores?: Array<object>, modelByPart?: Map<string, object>|object, nowIso?: string }} params
   * @returns {{ changed: boolean, structureChanged: boolean }}
   */
  syncRealCheck({ stores = [], modelByPart = null, nowIso = new Date().toISOString() } = {}) {
    const parsedNow = Date.parse(nowIso);
    const nowMs = Number.isFinite(parsedNow) ? parsedNow : Date.now();
    const nowIsoNormalized = new Date(nowMs).toISOString();

    let changed = false;
    let structureChanged = false;
    const seenKeys = new Set();

    for (const store of Array.isArray(stores) ? stores : []) {
      if (!store || !store.storeNumber || !Array.isArray(store.parts)) continue;

      for (const part of store.parts) {
        if (!part || !part.partNumber) continue;

        // 'pending' / 'unknown' carry no information yet: don't mark the pair
        // as seen, so an open real session is only closed by the stale-window
        // orphan loop below once it has genuinely been unseen for too long.
        if (part.availability === 'pending' || part.availability === 'unknown') continue;

        seenKeys.add(`${store.storeNumber}|${part.partNumber}`);
        const open = this._findOpenReal(store.storeNumber, part.partNumber);

        if (part.availability === 'in_stock') {
          if (open) {
            const lastSeenMs = Date.parse(open.lastSeenInStockAt || open.detectedAt);
            if (nowMs - lastSeenMs <= this.staleOpenWindowMs) {
              open.lastSeenInStockAt = nowIsoNormalized;
              if (part.quote && part.quote !== open.quote) {
                open.quote = part.quote;
                structureChanged = true;
              }
              open.stillInStock = true;
              changed = true;
              continue;
            }

            // The open session went dark for too long: close it at its last
            // confirmed observation (duration is therefore approximate) and
            // start a fresh session.
            const detectedMs = Date.parse(open.detectedAt);
            this._closeRecord(open, {
              soldOutAt: open.lastSeenInStockAt,
              durationMs: Math.max(
                0,
                lastSeenMs - (Number.isFinite(detectedMs) ? detectedMs : lastSeenMs),
              ),
              durationApproximate: true,
            });
            changed = true;
            structureChanged = true;
          }

          const model = this._lookupModel(modelByPart, part.partNumber);
          this.records.unshift(
            this._buildRecord({
              store,
              part,
              model,
              nowIso: nowIsoNormalized,
              simulated: false,
            }),
          );
          changed = true;
          structureChanged = true;
          continue;
        }

        if (!open) continue;

        const detectedMs = Date.parse(open.detectedAt) || 0;
        const lastSeenMs = Date.parse(open.lastSeenInStockAt || open.detectedAt) || detectedMs;

        if (nowMs - lastSeenMs > this.staleOpenWindowMs) {
          this._closeRecord(open, {
            soldOutAt: open.lastSeenInStockAt,
            durationMs: Math.max(0, lastSeenMs - detectedMs),
            durationApproximate: true,
          });
        } else {
          this._closeRecord(open, {
            soldOutAt: nowIsoNormalized,
            durationMs: Math.max(0, nowMs - detectedMs),
            durationApproximate: false,
          });
        }
        changed = true;
        structureChanged = true;
      }
    }

    // Open sessions for store/part pairs Apple no longer reports at all: only
    // close them once they look stale, otherwise keep the session alive.
    for (const record of this.records) {
      if (record.simulated || !record.stillInStock) continue;
      if (seenKeys.has(`${record.storeNumber}|${record.partNumber}`)) continue;

      const detectedMs = Date.parse(record.detectedAt) || 0;
      const lastSeenMs = Date.parse(record.lastSeenInStockAt || record.detectedAt) || detectedMs;
      if (nowMs - lastSeenMs <= this.staleOpenWindowMs) continue;

      this._closeRecord(record, {
        soldOutAt: record.lastSeenInStockAt,
        durationMs: Math.max(0, lastSeenMs - detectedMs),
        durationApproximate: true,
      });
      changed = true;
      structureChanged = true;
    }

    if (changed) {
      this._sortAndCap();
      this._persist();
    }

    return { changed, structureChanged };
  }

  /**
   * Record a simulated restock alert. Never touches real open sessions.
   *
   * @returns {object} the created record
   */
  recordSimulated(alert = {}, store = {}, model = null, nowIso = new Date().toISOString()) {
    const record = this._buildRecord({
      store: store || {},
      part: {},
      alert: alert || {},
      model,
      nowIso,
      simulated: true,
    });

    this.records.unshift(record);
    this._sortAndCap();
    this._persist();
    return { ...record };
  }

  /** Remove every simulated record. @returns {{ removed: number }} */
  clearSimulated() {
    const before = this.records.length;
    this.records = this.records.filter((record) => record.simulated !== true);
    const removed = before - this.records.length;
    if (removed > 0) this._persist();
    return { removed };
  }
}

module.exports = {
  HistoryStore,
  HISTORY_FILE_MODE,
  DEFAULT_MAX_RECORDS,
  DEFAULT_STALE_OPEN_WINDOW_MS,
};
