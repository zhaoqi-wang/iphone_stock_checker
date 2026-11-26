/* =========================================================================
 * Kanto Apple Store · iPhone 18 & Duo 补货历史分析
 * public/history.js — zero dependencies, all dynamic text is escaped.
 * ========================================================================= */

(function () {
  'use strict';

  /* =====================================================================
   * 1. Constants
   * ===================================================================== */

  const API = Object.freeze({
    history: '/api/history',
    stream: '/api/stream',
    simulate: '/api/simulate',
    clearSimulated: '/api/history/clear-simulated',
  });

  const JST_OFFSET_MS = 9 * 3600 * 1000; // Asia/Tokyo has no DST.
  const DAY_MS = 86400000;
  const TREND_DAYS = 14;
  const TOAST_LIFETIME = 9000;
  const RETRY_MAX = 8;

  /** Canonical Kanto store order — also the heatmap / ranking tie-break order. */
  const STORES = Object.freeze([
    { storeNumber: 'R718', storeName: '丸の内', displayName: 'Apple 丸の内', state: '東京都' },
    { storeNumber: 'R079', storeName: '銀座', displayName: 'Apple 銀座', state: '東京都' },
    { storeNumber: 'R224', storeName: '表参道', displayName: 'Apple 表参道', state: '東京都' },
    { storeNumber: 'R128', storeName: '新宿', displayName: 'Apple 新宿', state: '東京都' },
    { storeNumber: 'R119', storeName: '渋谷', displayName: 'Apple 渋谷', state: '東京都' },
    { storeNumber: 'R710', storeName: '川崎', displayName: 'Apple 川崎', state: '神奈川県' },
  ]);

  const STORE_BY_NUMBER = new Map(STORES.map((store) => [store.storeNumber, store]));
  const STORE_INDEX = new Map(STORES.map((store, index) => [store.storeNumber, index]));

  /** Chart palette for all six Apple finishes (spec colours). */
  const COLOR_PALETTE = Object.freeze([
    { key: 'white', cn: '白色', jp: 'スターホワイト', en: 'Star White', short: '白', hex: '#d8d6ce' },
    { key: 'blue', cn: '蓝色', jp: 'ナイトスカイ', en: 'Night Sky', short: '蓝', hex: '#2b4c7e' },
    { key: 'burgundy', cn: '酒红色', jp: 'バーガンディ', en: 'Burgundy', short: '酒红', hex: '#7a2433' },
    { key: 'glacier', cn: '冰川蓝', jp: 'グレイシャー', en: 'Glacier', short: '冰川', hex: '#6da9e4' },
    { key: 'silver', cn: '银色', jp: 'シルバー', en: 'Silver', short: '银', hex: '#9aa1ad' },
    { key: 'black', cn: '黑色', jp: 'ブラック', en: 'Black', short: '黑', hex: '#2f333a' },
  ]);

  const COLOR_BY_KEY = Object.freeze(
    COLOR_PALETTE.reduce((acc, color) => {
      acc[color.key] = color;
      return acc;
    }, {})
  );

  const COLOR_KEYS = Object.freeze(COLOR_PALETTE.map((color) => color.key));
  const HEX_RE = /^#[0-9a-fA-F]{3,8}$/;

  const SERIES_FALLBACK = Object.freeze([
    { key: 'iphone-duo', label: 'iPhone Duo', screenSize: '7.6″' },
    { key: 'iphone-18-pro', label: 'iPhone 18 Pro', screenSize: '6.3″' },
    { key: 'iphone-18-pro-max', label: 'iPhone 18 Pro Max', screenSize: '6.9″' },
  ]);

  /** Minimal fallback catalog used before `/api/history` responds. */
  const MODELS = Object.freeze([
    {
      partNumber: 'MK264J/A',
      series: 'iphone-duo',
      seriesLabel: 'iPhone Duo',
      capacity: '512GB',
      colorKey: 'white',
      colorCn: '白色',
      colorJp: 'スターホワイト',
      colorHex: '#F5F4F0',
    },
    {
      partNumber: 'MK274J/A',
      series: 'iphone-duo',
      seriesLabel: 'iPhone Duo',
      capacity: '512GB',
      colorKey: 'blue',
      colorCn: '蓝色',
      colorJp: 'ナイトスカイ',
      colorHex: '#233044',
    },
  ]);

  /** Runtime model registry — replaced by the 40-model payload. */
  let models = MODELS.slice();
  let modelByPart = new Map(models.map((model) => [partKey(model.partNumber), model]));
  let seriesCatalog = SERIES_FALLBACK.slice();
  let watchedParts = [];

  const RANGE_WINDOWS = Object.freeze({
    all: 0,
    '24h': DAY_MS,
    '7d': 7 * DAY_MS,
    '30d': 30 * DAY_MS,
  });

  /* =====================================================================
   * 2. Utilities — escaping, coercion, formatting
   * ===================================================================== */

  const ESCAPE_RE = /[&<>"'`]/g;
  const ESCAPE_MAP = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
    '`': '&#96;',
  };

  function esc(value) {
    if (value === null || value === undefined) return '';
    return String(value).replace(ESCAPE_RE, (ch) => ESCAPE_MAP[ch]);
  }

  function text(value, fallback = '') {
    if (value === null || value === undefined) return fallback;
    if (typeof value === 'string') return value.trim() || fallback;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    return fallback;
  }

  function pick(obj, keys, fallback = undefined) {
    if (!obj || typeof obj !== 'object') return fallback;
    for (const key of keys) {
      const value = obj[key];
      if (value !== undefined && value !== null && value !== '') return value;
    }
    return fallback;
  }

  function toNumber(value, fallback = 0) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string') {
      const cleaned = value.replace(/[^\d.-]/g, '');
      if (!cleaned) return fallback;
      const parsed = Number(cleaned);
      if (Number.isFinite(parsed)) return parsed;
    }
    return fallback;
  }

  function toBool(value, fallback = false) {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value !== 0;
    if (typeof value === 'string') {
      const v = value.trim().toLowerCase();
      if (['true', '1', 'on', 'yes', 'enabled'].includes(v)) return true;
      if (['false', '0', 'off', 'no', 'disabled', ''].includes(v)) return false;
    }
    return fallback;
  }

  /** Accepts ISO strings, epoch seconds or epoch milliseconds. */
  function toMs(value) {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value < 1e11 ? Math.round(value * 1000) : Math.round(value);
    }
    if (value instanceof Date) return value.getTime();
    if (typeof value === 'string') {
      const raw = value.trim();
      if (!raw) return null;
      if (/^\d+(\.\d+)?$/.test(raw)) return toMs(Number(raw));
      const parsed = Date.parse(raw);
      return Number.isNaN(parsed) ? null : parsed;
    }
    return null;
  }

  function safeUrl(value, fallback = '') {
    if (typeof value !== 'string') return fallback;
    const raw = value.trim();
    if (!raw) return fallback;
    if (!/^https?:\/\//i.test(raw)) return fallback;
    return raw;
  }

  /** Validates a CSS hex colour before it is placed in a style attribute. */
  function safeHex(value, fallback = '#9aa1ad') {
    if (typeof value !== 'string') return fallback;
    const raw = value.trim();
    return HEX_RE.test(raw) ? raw : fallback;
  }

  function partKey(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/\s+/g, '')
      .toUpperCase();
  }

  function parseJSON(raw) {
    if (typeof raw !== 'string' || !raw.trim()) return null;
    try {
      return JSON.parse(raw);
    } catch (err) {
      console.warn('[history] 无法解析事件数据', err);
      return null;
    }
  }

  function pad2(value) {
    return String(Math.abs(Math.trunc(toNumber(value, 0)))).padStart(2, '0');
  }

  /* ---- JST helpers (UTC+9 math, exact for Asia/Tokyo) ---- */

  function jstParts(ms) {
    const date = new Date(toNumber(ms, 0) + JST_OFFSET_MS);
    return {
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
      day: date.getUTCDate(),
      hour: date.getUTCHours(),
      minute: date.getUTCMinutes(),
      second: date.getUTCSeconds(),
      weekday: date.getUTCDay(),
    };
  }

  function jstDateKey(ms) {
    const p = jstParts(ms);
    return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
  }

  function fmtJstDateTime(ms) {
    if (!ms) return '--';
    const p = jstParts(ms);
    return `${p.year}/${pad2(p.month)}/${pad2(p.day)} ${pad2(p.hour)}:${pad2(p.minute)}:${pad2(
      p.second
    )}`;
  }

  function fmtJstShort(ms) {
    if (!ms) return '--';
    const p = jstParts(ms);
    return `${pad2(p.month)}/${pad2(p.day)} ${pad2(p.hour)}:${pad2(p.minute)} JST`;
  }

  /** `2分35秒` / `1小时04分` / `18秒` — compact Chinese duration. */
  function fmtDurationCn(ms) {
    const totalSeconds = Math.max(0, Math.round(toNumber(ms, 0) / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    if (hours > 0) return `${hours}小时${pad2(minutes)}分`;
    if (minutes > 0) return `${minutes}分${pad2(seconds)}秒`;
    return `${seconds}秒`;
  }

  function hourRangeLabel(hour) {
    return `${pad2(hour)}:00 - ${pad2((hour + 1) % 24)}:00 JST`;
  }

  /* =====================================================================
   * 3. DOM references
   * ===================================================================== */

  const $ = (selector, root = document) => root.querySelector(selector);

  const el = {
    sseBadge: $('#historySseBadge'),
    sseText: $('#historySseText'),
    countBadge: $('#historyCountBadge'),
    simBadge: $('#historySimBadge'),
    updatedAt: $('#historyUpdatedAt'),
    realCount: $('#historyRealCount'),
    simCount: $('#historySimCount'),
    activeCount: $('#historyActiveCount'),
    navCount: $('#historyNavCount'),

    simulateBtn: $('#simulateBtn'),
    clearSimBtn: $('#clearSimBtn'),

    bannerHost: $('#bannerHost'),
    rangeFilter: $('#rangeFilter'),
    seriesFilter: $('#seriesFilter'),
    colorFilter: $('#colorFilter'),
    chartLegend: $('#chartLegend'),
    storeFilter: $('#storeFilter'),
    simToggle: $('#simToggle'),
    filterSummary: $('#filterSummary'),

    kpiGrid: $('#kpiGrid'),
    hourChart: $('#hourChart'),
    hourChartFoot: $('#hourChartFoot'),
    peakHourBadge: $('#peakHourBadge'),
    storeChart: $('#storeChart'),
    storeChartFoot: $('#storeChartFoot'),
    donutChart: $('#donutChart'),
    heatmapChart: $('#heatmapChart'),

    recordsHost: $('#recordsHost'),
    recordCountChip: $('#recordCountChip'),
    footerUpdatedAt: $('#footerUpdatedAt'),
    toastHost: $('#toastHost'),
  };

  /* =====================================================================
   * 4. Runtime state
   * ===================================================================== */

  let snapshot = {
    updatedAt: null,
    counts: { totalReal: 0, totalSimulated: 0, activeInStock: 0 },
    records: [],
  };
  let filters = { range: 'all', series: 'all', color: 'all', store: 'all' };
  let includeSimulated = false;
  let simTouched = false; // user explicitly toggled the simulated-records switch
  let ssePhase = 'connecting'; // connecting | live | retry
  let es = null;
  let reconnectTimer = null;
  let retryCount = 0;
  let liveTimer = null;
  let pollTimer = null;
  let refreshTimer = null;
  let busy = { simulate: false, clear: false };
  let hasLoadedOnce = false;

  /* =====================================================================
   * 5. Normalization — API payload → internal records
   * ===================================================================== */

  function normalizeColorKey(raw, partNumber) {
    const haystack = [
      raw && raw.colorKey,
      raw && raw.color,
      raw && raw.colorCn,
      raw && raw.colorJp,
      raw && raw.colorEn,
      raw && raw.modelName,
      raw && raw.name,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();

    if (/glacier|冰川|グレイシャー/.test(haystack)) return 'glacier';
    if (/burgundy|酒红|バーガンディ/.test(haystack)) return 'burgundy';
    if (/silver|银色|銀色|シルバー/.test(haystack)) return 'silver';
    if (/black|ブラック|黑色/.test(haystack)) return 'black';
    if (/white|star|白|スター/.test(haystack)) return 'white';
    if (/blue|night|蓝|ナイト/.test(haystack)) return 'blue';

    const model = modelByPart.get(partKey(partNumber));
    if (model) return model.colorKey;
    return 'white';
  }

  function normalizeSeriesKey(raw, model) {
    const explicit = text(pick(raw, ['series'], ''));
    if (explicit) return explicit;
    if (model && model.series) return model.series;
    return 'iphone-duo';
  }

  function seriesMeta(key) {
    const hit = seriesCatalog.find((series) => series.key === key);
    if (hit) return hit;
    const base = SERIES_FALLBACK.find((series) => series.key === key);
    return base || SERIES_FALLBACK[0];
  }

  function normalizeModelEntry(raw, index) {
    if (!raw || typeof raw !== 'object') return null;
    const partNumber = partKey(pick(raw, ['partNumber', 'sku'], ''));
    if (!partNumber) return null;
    const colorKey = normalizeColorKey(raw, partNumber);
    const palette = COLOR_BY_KEY[colorKey] || COLOR_PALETTE[0];
    const series = normalizeSeriesKey(raw, null);
    const meta = seriesMeta(series);
    const capacity = text(pick(raw, ['capacity', 'storage'], ''), '512GB').toUpperCase();
    const colorCn = text(pick(raw, ['colorCn'], ''), palette.cn);
    const colorJp = text(pick(raw, ['colorJp'], ''), palette.jp);
    return {
      partNumber,
      series,
      seriesLabel: text(pick(raw, ['seriesLabel'], ''), meta.label),
      screenSize: text(pick(raw, ['screenSize'], ''), meta.screenSize || ''),
      capacity,
      colorKey,
      colorCn,
      colorJp,
      colorEn: text(pick(raw, ['colorEn'], ''), palette.en),
      colorHex: safeHex(pick(raw, ['colorHex'], ''), palette.hex),
      name: text(pick(raw, ['name'], ''), `${meta.label} ${capacity} ${colorCn}`),
      shortName: text(
        pick(raw, ['shortName'], ''),
        `${meta.label} ${capacity} ${colorCn}`
      ),
      buyUrl: safeUrl(pick(raw, ['buyUrl'], '')),
      order: index,
    };
  }

  /** Rebuild the 40-model registry / series list / watched list from payload. */
  function applyCatalog(payload) {
    const rawModels = Array.isArray(payload.models) ? payload.models : [];
    const normalized = rawModels
      .map((raw, index) => normalizeModelEntry(raw, index))
      .filter(Boolean);
    models = normalized.length ? normalized : MODELS.slice();
    modelByPart = new Map(models.map((model) => [partKey(model.partNumber), model]));

    const rawSeries = Array.isArray(payload.seriesCatalog) ? payload.seriesCatalog : [];
    const series = rawSeries
      .filter((entry) => entry && typeof entry === 'object')
      .map((entry) => {
        const key = text(pick(entry, ['key', 'series', 'id'], ''));
        if (!key) return null;
        const base = seriesMeta(key);
        return {
          key,
          label: text(pick(entry, ['label', 'name'], ''), base.label),
          screenSize: text(pick(entry, ['screenSize'], ''), base.screenSize || ''),
        };
      })
      .filter(Boolean);
    seriesCatalog = series.length ? series : SERIES_FALLBACK.slice();

    const watched = Array.isArray(payload.watchedParts)
      ? payload.watchedParts.map((value) => partKey(value)).filter(Boolean)
      : [];
    watchedParts = watched.length ? watched : models.map((model) => model.partNumber);
  }

  function randomSimPart() {
    const pool = watchedParts.length ? watchedParts : models.map((model) => model.partNumber);
    if (!pool.length) return '';
    return pool[Math.floor(Math.random() * pool.length)];
  }

  function normalizeRecord(raw, index) {
    if (!raw || typeof raw !== 'object') return null;

    const detectedAt = toMs(pick(raw, ['detectedAt', 'firstDetectedAt', 'createdAt'], null));
    if (!detectedAt) return null;

    const storeNumber = partKey(pick(raw, ['storeNumber', 'storeNo'], ''));
    const store = STORE_BY_NUMBER.get(storeNumber) || null;
    const partNumber = partKey(pick(raw, ['partNumber', 'sku'], '')) || '--';
    const model = modelByPart.get(partNumber) || null;
    const colorKey = normalizeColorKey(raw, partNumber);
    const palette = COLOR_BY_KEY[colorKey] || COLOR_PALETTE[0];
    const series = normalizeSeriesKey(raw, model);
    const seriesLabel = text(
      pick(raw, ['seriesLabel'], ''),
      model ? model.seriesLabel : seriesMeta(series).label
    );

    const soldOutAt = toMs(pick(raw, ['soldOutAt', 'outOfStockAt'], null));
    const lastSeenInStockAt = toMs(pick(raw, ['lastSeenInStockAt', 'lastSeenAt'], null));
    const rawStill = pick(raw, ['stillInStock', 'inStock', 'active'], undefined);
    const stillInStock = rawStill === undefined ? !soldOutAt : toBool(rawStill, !soldOutAt);

    let durationMs = Math.max(0, toNumber(pick(raw, ['durationMs', 'duration'], 0), 0));
    if (!durationMs) {
      const end = stillInStock ? Date.now() : soldOutAt || lastSeenInStockAt;
      if (end && end > detectedAt) durationMs = end - detectedAt;
    }

    return {
      id: text(pick(raw, ['id'], '')) || `rec_${index}_${detectedAt}`,
      storeNumber,
      storeName: text(pick(raw, ['storeName'], '')) || (store ? store.storeName : ''),
      displayName: text(pick(raw, ['displayName'], '')) || (store ? store.displayName : ''),
      state: text(pick(raw, ['state', 'prefecture'], '')) || (store ? store.state : ''),
      city: text(pick(raw, ['city'], '')),
      partNumber,
      modelName: text(pick(raw, ['modelName', 'name'], '')),
      series,
      seriesLabel,
      capacity: text(
        pick(raw, ['capacity', 'storage'], ''),
        model ? model.capacity : '512GB'
      ).toUpperCase(),
      colorKey,
      colorCn: text(pick(raw, ['colorCn'], ''), model ? model.colorCn : palette.cn),
      colorJp: text(pick(raw, ['colorJp'], ''), model ? model.colorJp : palette.jp),
      colorHex: safeHex(
        pick(raw, ['colorHex'], ''),
        model ? model.colorHex : palette.hex
      ),
      quote: text(pick(raw, ['quote', 'pickupQuote'], '')),
      buyUrl: safeUrl(pick(raw, ['buyUrl'], ''), model ? model.buyUrl : ''),
      storeUrl: safeUrl(pick(raw, ['storeUrl'], '')),
      detectedAt,
      lastSeenInStockAt,
      soldOutAt,
      durationMs,
      durationApproximate: toBool(pick(raw, ['durationApproximate'], false), false),
      stillInStock,
      simulated: toBool(pick(raw, ['simulated', 'isSimulated'], false), false),
    };
  }

  function normalizeCounts(raw, records) {
    const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const hasExplicit =
      source.totalReal !== undefined ||
      source.totalSimulated !== undefined ||
      source.activeInStock !== undefined;

    const fallbackReal = records.filter((r) => !r.simulated).length;
    const fallbackSim = records.filter((r) => r.simulated).length;
    const fallbackActive = records.filter((r) => r.stillInStock).length;

    return {
      totalReal: hasExplicit
        ? Math.max(0, toNumber(pick(source, ['totalReal', 'real'], fallbackReal), fallbackReal))
        : fallbackReal,
      totalSimulated: hasExplicit
        ? Math.max(
            0,
            toNumber(pick(source, ['totalSimulated', 'simulated'], fallbackSim), fallbackSim)
          )
        : fallbackSim,
      activeInStock: hasExplicit
        ? Math.max(
            0,
            toNumber(pick(source, ['activeInStock', 'active'], fallbackActive), fallbackActive)
          )
        : fallbackActive,
    };
  }

  /** API payloads may be returned bare or wrapped as `{ ok, history }`. */
  function unwrapHistory(data) {
    if (!data || typeof data !== 'object') return null;
    if (Array.isArray(data.records)) return data;
    if (data.history && Array.isArray(data.history.records)) return data.history;
    return null;
  }

  function normalizeHistory(raw) {
    const payload = unwrapHistory(raw) || {};
    applyCatalog(payload);
    const rawRecords = Array.isArray(payload.records) ? payload.records : [];
    const records = rawRecords
      .map((item, index) => normalizeRecord(item, index))
      .filter(Boolean)
      .sort((a, b) => b.detectedAt - a.detectedAt);

    return {
      updatedAt: toMs(pick(payload, ['updatedAt', 'updateTime'], null)),
      counts: normalizeCounts(payload.counts, records),
      records,
      models: models.slice(),
      seriesCatalog: seriesCatalog.slice(),
      watchedParts: watchedParts.slice(),
    };
  }

  /* =====================================================================
   * 6. Filtering & aggregates
   * ===================================================================== */

  function rowsInWindow() {
    const windowMs = RANGE_WINDOWS[filters.range] || 0;
    const now = Date.now();
    return snapshot.records.filter((r) => {
      if (!includeSimulated && r.simulated) return false;
      if (filters.series !== 'all' && r.series !== filters.series) return false;
      if (filters.color !== 'all' && r.colorKey !== filters.color) return false;
      if (filters.store !== 'all' && r.storeNumber !== filters.store) return false;
      if (windowMs && now - r.detectedAt > windowMs) return false;
      return true;
    });
  }

  function emptyColorCounts() {
    const counts = {};
    COLOR_KEYS.forEach((key) => {
      counts[key] = 0;
    });
    return counts;
  }

  function storeStats(rows) {
    return STORES.map((store, index) => {
      const list = rows.filter((r) => r.storeNumber === store.storeNumber);
      const byColor = emptyColorCounts();
      list.forEach((record) => {
        byColor[record.colorKey] = (byColor[record.colorKey] || 0) + 1;
      });
      return { store, index, total: list.length, byColor };
    });
  }

  function hourStats(rows) {
    const hours = Array.from({ length: 24 }, () => ({ byColor: emptyColorCounts(), total: 0 }));
    rows.forEach((record) => {
      const bucket = hours[jstParts(record.detectedAt).hour];
      bucket.total += 1;
      bucket.byColor[record.colorKey] = (bucket.byColor[record.colorKey] || 0) + 1;
    });
    return hours;
  }

  /** Colours that actually appear in the current row set, palette-ordered. */
  function activeColors(rows) {
    return COLOR_PALETTE.filter((color) => rows.some((record) => record.colorKey === color.key));
  }

  function colorCountsOf(rows) {
    const counts = emptyColorCounts();
    rows.forEach((record) => {
      counts[record.colorKey] = (counts[record.colorKey] || 0) + 1;
    });
    return counts;
  }

  function peakHourOf(hours) {
    let best = 0;
    for (let i = 1; i < hours.length; i += 1) {
      if (hours[i].total > hours[best].total) best = i;
    }
    return { hour: best, total: hours[best].total };
  }

  function durationStats(rows) {
    const closed = rows.filter((r) => !r.stillInStock && r.durationMs > 0);
    if (!closed.length) return null;
    const values = closed.map((r) => r.durationMs);
    const sum = values.reduce((acc, value) => acc + value, 0);
    return {
      count: values.length,
      avg: Math.round(sum / values.length),
      min: Math.min.apply(null, values),
      max: Math.max.apply(null, values),
    };
  }

  function trendBuckets(rows) {
    const now = Date.now();
    const days = [];
    const byKey = new Map();
    for (let offset = TREND_DAYS - 1; offset >= 0; offset -= 1) {
      const ms = now - offset * DAY_MS;
      const parts = jstParts(ms);
      const key = jstDateKey(ms);
      if (byKey.has(key)) continue;
      const day = { key, label: `${pad2(parts.month)}/${pad2(parts.day)}`, count: 0 };
      byKey.set(key, day);
      days.push(day);
    }
    rows.forEach((record) => {
      const day = byKey.get(jstDateKey(record.detectedAt));
      if (day) day.count += 1;
    });
    return days;
  }

  /* =====================================================================
   * 7. Rendering — meta, banner, KPI
   * ===================================================================== */

  function setSsePhase(phase) {
    ssePhase = phase;
    if (!el.sseBadge) return;
    const map = {
      live: { cls: 'badge badge--live', label: '实时同步中' },
      connecting: { cls: 'badge badge--pending', label: '连接中…' },
      retry: { cls: 'badge badge--retry', label: '重连中…' },
    };
    const meta = map[phase] || map.connecting;
    el.sseBadge.className = meta.cls;
    if (el.sseText) el.sseText.textContent = meta.label;
  }

  function renderNavCount(summary) {
    const node = el.navCount;
    if (!node) return;
    const counts = summary || snapshot.counts;
    let label = '';
    if (counts.totalReal > 0) label = String(counts.totalReal);
    else if (counts.totalSimulated > 0) label = `模拟 ${counts.totalSimulated}`;

    node.classList.toggle('nav-count--sim', counts.totalReal === 0);
    node.title =
      counts.totalReal > 0
        ? `已捕获 ${counts.totalReal} 条真实补货记录`
        : counts.totalSimulated > 0
          ? `暂无真实记录，仅 ${counts.totalSimulated} 条模拟测试记录`
          : '暂无补货记录';

    if (!label) {
      node.hidden = true;
      node.textContent = '0';
      return;
    }
    node.hidden = false;
    node.textContent = label;
  }

  function renderMeta() {
    const counts = snapshot.counts;
    if (el.updatedAt) {
      el.updatedAt.textContent = snapshot.updatedAt ? fmtJstShort(snapshot.updatedAt) : '--';
    }
    if (el.footerUpdatedAt) {
      el.footerUpdatedAt.textContent = snapshot.updatedAt ? fmtJstDateTime(snapshot.updatedAt) + ' JST' : '--';
    }
    if (el.countBadge) {
      el.countBadge.textContent = `${counts.totalReal + counts.totalSimulated} 条记录`;
    }
    if (el.realCount) el.realCount.textContent = String(counts.totalReal);
    if (el.simCount) el.simCount.textContent = String(counts.totalSimulated);
    if (el.activeCount) el.activeCount.textContent = String(counts.activeInStock);

    if (el.simBadge) {
      el.simBadge.hidden = !(
        includeSimulated &&
        counts.totalReal === 0 &&
        counts.totalSimulated > 0
      );
    }

    if (el.clearSimBtn) {
      const disabled = busy.clear || counts.totalSimulated === 0;
      el.clearSimBtn.disabled = disabled;
      el.clearSimBtn.title =
        counts.totalSimulated === 0 ? '当前没有模拟测试记录' : `清除 ${counts.totalSimulated} 条模拟测试记录`;
    }

    renderNavCount(counts);
  }

  function renderBanner() {
    if (!el.bannerHost) return;
    const counts = snapshot.counts;
    const previewing = includeSimulated && counts.totalReal === 0 && counts.totalSimulated > 0;

    if (!previewing) {
      el.bannerHost.innerHTML = '';
      return;
    }

    el.bannerHost.innerHTML = `
      <div class="banner banner--sim">
        <span class="banner-icon" aria-hidden="true">🧪</span>
        <div class="banner-body">
          <p class="banner-title">预览模拟测试数据</p>
          <p class="banner-text">当前暂无真实放货记录，正在预览模拟测试数据（点击「清空模拟记录」可随时清除，一旦捕获真实补货将自动切换为真实数据）。</p>
        </div>
      </div>`;
  }

  function kpiCard(label, value, valueNote, sub, modifier) {
    return `
      <article class="kpi-card${modifier ? ' ' + modifier : ''}">
        <p class="kpi-label">${esc(label)}</p>
        <p class="kpi-value">${esc(value)}${valueNote ? `<span class="kpi-value-unit">${esc(valueNote)}</span>` : ''}</p>
        <p class="kpi-sub">${esc(sub)}</p>
      </article>`;
  }

  function renderKpis(rows) {
    if (!el.kpiGrid) return;

    const now = Date.now();
    const total = rows.length;
    const active = rows.filter((r) => r.stillInStock).length;
    const last24 = rows.filter((r) => now - r.detectedAt <= DAY_MS).length;

    const ranked = storeStats(rows).sort((a, b) => b.total - a.total || a.index - b.index);
    const champion = ranked.length && ranked[0].total > 0 ? ranked[0] : null;

    const hours = hourStats(rows);
    const peak = peakHourOf(hours);
    const hasHourData = peak.total > 0;

    const durations = durationStats(rows);

    const cards = [];

    cards.push(
      kpiCard(
        '累计捕获补货',
        String(total),
        ' 次',
        `当前仍在库 ${active} 处 · 近24h ${last24} 次`,
        total > 0 ? 'kpi-card--hot' : 'kpi-card--empty'
      )
    );

    if (champion) {
      const share = Math.round((champion.total / total) * 100);
      cards.push(
        kpiCard(
          '最常放货门店',
          champion.store.storeName,
          '',
          `${champion.store.displayName} · ${champion.total} 次 · 占比 ${share}%`
        )
      );
    } else {
      cards.push(kpiCard('最常放货门店', '等待首次捕获', '', '监控中，暂无补货记录', 'kpi-card--empty'));
    }

    if (hasHourData) {
      cards.push(
        kpiCard(
          '高频放货时段 (JST)',
          hourRangeLabel(peak.hour),
          '',
          `该时段共 ${peak.total} 次补货 · 占全部 ${Math.round((peak.total / total) * 100)}%`
        )
      );
    } else {
      cards.push(kpiCard('高频放货时段 (JST)', '等待首次捕获', '', '暂无可用时段样本', 'kpi-card--empty'));
    }

    if (durations) {
      cards.push(
        kpiCard(
          '平均在库时长',
          fmtDurationCn(durations.avg),
          '',
          `最快售罄 ${fmtDurationCn(durations.min)} · 最长持续 ${fmtDurationCn(durations.max)}（${durations.count} 条已售罄）`
        )
      );
    } else if (active > 0) {
      cards.push(
        kpiCard(
          '平均在库时长',
          '仍在库',
          '',
          `当前 ${active} 处仍在库，暂无已售罄样本`
        )
      );
    } else {
      cards.push(kpiCard('平均在库时长', '等待首次捕获', '', '暂无已售罄记录', 'kpi-card--empty'));
    }

    el.kpiGrid.innerHTML = cards.join('');
    el.kpiGrid.setAttribute('aria-busy', 'false');
  }

  /* =====================================================================
   * 8. Rendering — charts
   * ===================================================================== */

  function legendHtml(rows) {
    const colors = activeColors(rows);
    if (!colors.length) return '';
    return colors
      .map(
        (color) =>
          `<span class="legend-item"><span class="legend-swatch" style="background:${safeHex(
            color.hex
          )}"></span>${esc(color.cn)}</span>`
      )
      .join('');
  }

  function renderLegend(rows) {
    if (!el.chartLegend) return;
    el.chartLegend.innerHTML = legendHtml(rows);
  }

  function renderHourChart(rows) {
    if (!el.hourChart) return;
    const hours = hourStats(rows);
    const max = Math.max(1, hours.reduce((acc, h) => Math.max(acc, h.total), 0));
    const peak = peakHourOf(hours);
    const hasData = peak.total > 0;
    const colors = activeColors(rows);

    el.hourChart.innerHTML = hours
      .map((bucket, hour) => {
        const isPeak = hasData && hour === peak.hour;
        const detail = colors
          .map((color) => `${color.cn} ${bucket.byColor[color.key] || 0}`)
          .join(' · ');
        const label = `${pad2(hour)}:00 JST：${bucket.total} 次补货（${detail}）`;
        // Only emit segments with count > 0 so zero-count borders never appear.
        const segments = colors
          .filter((color) => (bucket.byColor[color.key] || 0) > 0)
          .map((color) => {
            const height = ((bucket.byColor[color.key] || 0) / max) * 100;
            return `<span class="seg seg--color" style="height:${height.toFixed(
              1
            )}%;background:${safeHex(color.hex)}"></span>`;
          })
          .join('');

        return `
          <div class="hour-col${isPeak ? ' is-peak' : ''}" title="${esc(label)}">
            <span class="hour-count">${bucket.total > 0 ? bucket.total : ''}</span>
            <span class="hour-track">
              <span class="hour-stack">${segments}</span>
            </span>
            <span class="hour-label">${pad2(hour)}</span>
          </div>`;
      })
      .join('');
    el.hourChart.setAttribute('aria-busy', 'false');

    if (el.peakHourBadge) {
      el.peakHourBadge.hidden = !hasData;
      if (hasData) {
        el.peakHourBadge.textContent = `峰值 ${hourRangeLabel(peak.hour)}`;
        el.peakHourBadge.title = `该时段共 ${peak.total} 次补货`;
      }
    }

    if (el.hourChartFoot) {
      el.hourChartFoot.textContent = hasData
        ? `共 ${rows.length} 次补货 · 峰值时段 ${hourRangeLabel(peak.hour)}（${peak.total} 次）`
        : '暂无符合筛选条件的补货记录';
    }
  }

  function renderStoreChart(rows) {
    if (!el.storeChart) return;
    const ranked = storeStats(rows).sort((a, b) => b.total - a.total || a.index - b.index);
    const max = Math.max(1, ranked.reduce((acc, s) => Math.max(acc, s.total), 0));
    const colors = activeColors(rows);

    el.storeChart.innerHTML = ranked
      .map((stat) => {
        const detail = colors
          .filter((color) => (stat.byColor[color.key] || 0) > 0)
          .map((color) => `${color.short} ${stat.byColor[color.key]}`)
          .join(' · ');
        const label = `${stat.store.displayName}：共 ${stat.total} 次补货${
          detail ? `，${detail}` : ''
        }`;
        const bars = colors
          .filter((color) => (stat.byColor[color.key] || 0) > 0)
          .map((color) => {
            const width = ((stat.byColor[color.key] || 0) / max) * 100;
            return `<span class="rank-bar rank-bar--color" style="width:${width.toFixed(
              2
            )}%;background:${safeHex(color.hex)}"></span>`;
          })
          .join('');

        return `
          <div class="rank-row${stat.total > 0 ? '' : ' is-zero'}">
            <div class="rank-label">
              <span class="rank-name">${esc(stat.store.displayName)}</span>
              <span class="rank-counts">${esc(detail || '—')}</span>
            </div>
            <span class="rank-track" role="img" aria-label="${esc(label)}" title="${esc(label)}">${bars}</span>
            <span class="rank-total">${stat.total}<span class="rank-total-unit">次</span></span>
          </div>`;
      })
      .join('');
    el.storeChart.setAttribute('aria-busy', 'false');

    if (el.storeChartFoot) {
      const withData = ranked.filter((s) => s.total > 0);
      if (!withData.length) {
        el.storeChartFoot.textContent = '暂无符合筛选条件的补货记录';
      } else {
        const champion = withData[0];
        el.storeChartFoot.textContent = `冠军门店 ${champion.store.displayName} · ${champion.total} 次（占全部 ${Math.round(
          (champion.total / rows.length) * 100
        )}%）`;
      }
    }
  }

  function colorKpiHtml(color, list, sharePercent) {
    const stats = durationStats(list);
    return `
      <div class="color-kpi color-kpi--${esc(color.key)}">
        <div class="color-kpi-head">
          <span class="color-orb" style="--swatch-hex:${safeHex(color.hex)}" aria-hidden="true"></span>
          <span class="color-kpi-name">${esc(color.cn)}</span>
          <span class="color-kpi-share">${sharePercent}%</span>
        </div>
        <p class="color-kpi-jp">${esc(color.jp)}</p>
        <p class="color-kpi-main"><strong>${list.length}</strong> 次</p>
        <p class="color-kpi-sub">${
          stats ? `平均在库 ${esc(fmtDurationCn(stats.avg))}` : '暂无已售罄样本'
        }</p>
      </div>`;
  }

  function renderDonut(rows) {
    if (!el.donutChart) return;
    const counts = colorCountsOf(rows);
    const total = rows.length;

    if (!total) {
      el.donutChart.innerHTML = '<p class="chart-placeholder">暂无符合筛选条件的补货记录</p>';
      el.donutChart.setAttribute('aria-busy', 'false');
      return;
    }

    const active = COLOR_PALETTE.filter((color) => counts[color.key] > 0);
    const radius = 54;
    const circumference = 2 * Math.PI * radius;
    let offset = 0;
    const arcs = active
      .map((color) => {
        const share = counts[color.key] / total;
        const length = share * circumference;
        const arc = `<circle cx="70" cy="70" r="${radius}" fill="none" stroke="${safeHex(
          color.hex
        )}" stroke-width="18"
                  stroke-dasharray="${length.toFixed(2)} ${(circumference - length).toFixed(
          2
        )}"
                  stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 70 70)"></circle>`;
        offset += length;
        return arc;
      })
      .join('');

    const ariaLabel = active
      .map((color) => `${color.cn} ${counts[color.key]} 次占 ${Math.round((counts[color.key] / total) * 100)}%`)
      .join('，');

    const breakdown = active
      .map((color) => {
        const list = rows.filter((record) => record.colorKey === color.key);
        return colorKpiHtml(color, list, Math.round((counts[color.key] / total) * 100));
      })
      .join('');

    const durationLine = active
      .map((color) => {
        const stats = durationStats(rows.filter((record) => record.colorKey === color.key));
        return stats ? `${color.cn}平均在库 ${fmtDurationCn(stats.avg)}` : '';
      })
      .filter(Boolean)
      .join(' · ');

    el.donutChart.innerHTML = `
      <div class="donut-wrap">
        <svg class="donut" viewBox="0 0 140 140" role="img" aria-label="${esc(ariaLabel)}">
          <circle cx="70" cy="70" r="${radius}" fill="none" stroke="rgba(0,0,0,0.055)" stroke-width="18"></circle>
          ${arcs}
        </svg>
        <div class="donut-center">
          <span class="donut-center-value">${total}</span>
          <span class="donut-center-label">次补货</span>
        </div>
      </div>
      <div class="color-kpi-grid">${breakdown}</div>
      <p class="chart-foot">${
        durationLine ? esc(durationLine) : '已售罄样本不足，平均在库时长稍后展示'
      }</p>`;
    el.donutChart.setAttribute('aria-busy', 'false');
  }

  function renderHeatmap(rows) {
    if (!el.heatmapChart) return;

    const matrix = STORES.map(() => Array.from({ length: 24 }, () => 0));
    rows.forEach((record) => {
      const storeIndex = STORE_INDEX.get(record.storeNumber);
      if (storeIndex === undefined) return;
      matrix[storeIndex][jstParts(record.detectedAt).hour] += 1;
    });

    const axis = Array.from({ length: 24 }, (_, hour) => {
      const tick = hour % 3 === 0 ? pad2(hour) : '';
      return `<span class="heat-axis-tick">${tick}</span>`;
    }).join('');

    const rowsHtml = STORES.map((store, storeIndex) => {
      const cells = matrix[storeIndex]
        .map((count, hour) => {
          const level = count === 0 ? 0 : count === 1 ? 1 : count === 2 ? 2 : 3;
          const label = `${store.displayName} · ${pad2(hour)}:00 JST：${count} 次补货`;
          return `<span class="heat-cell heat-l${level}" title="${esc(label)}" aria-label="${esc(
            label
          )}"></span>`;
        })
        .join('');
      return `
        <div class="heat-row">
          <span class="heat-store">${esc(store.storeName)}</span>
          ${cells}
        </div>`;
    }).join('');

    const trend = trendBuckets(rows);
    const trendMax = Math.max(1, trend.reduce((acc, day) => Math.max(acc, day.count), 0));
    const trendTotal = trend.reduce((acc, day) => acc + day.count, 0);

    const trendHtml = trend
      .map((day) => {
        const heightPct = (day.count / trendMax) * 100;
        const label = `${day.label} JST：${day.count} 次补货`;
        return `
          <div class="trend-col" title="${esc(label)}">
            <span class="trend-bar${day.count > 0 ? '' : ' is-zero'}" style="height:${heightPct.toFixed(1)}%"></span>
            <span class="trend-label">${esc(day.label)}</span>
          </div>`;
      })
      .join('');

    el.heatmapChart.innerHTML = `
      <div class="heatmap">
        <div class="heat-axis">
          <span class="heat-axis-label">门店 \\ 时段</span>
          ${axis}
        </div>
        ${rowsHtml}
        <div class="heat-legend">
          <span class="heat-legend-label">强度</span>
          <span class="heat-cell heat-l0" aria-hidden="true"></span>
          <span class="heat-cell heat-l1" aria-hidden="true"></span>
          <span class="heat-cell heat-l2" aria-hidden="true"></span>
          <span class="heat-cell heat-l3" aria-hidden="true"></span>
          <span class="heat-legend-label">0 / 1 / 2 / 3+ 次</span>
        </div>
      </div>
      <div class="trend-block">
        <div class="trend-head">
          <span class="trend-title">近 14 天每日放货趋势 (JST)</span>
          <span class="trend-total">14 天共 ${trendTotal} 次</span>
        </div>
        <div class="trend-chart">${trendHtml}</div>
      </div>`;
    el.heatmapChart.setAttribute('aria-busy', 'false');
  }

  /* =====================================================================
   * 9. Rendering — records table
   * ===================================================================== */

  function durationCellHtml(record) {
    const simTag = record.simulated ? '<span class="sim-tag">模拟测试</span>' : '';

    if (record.simulated) {
      // Simulated alerts are closed instantly at creation time, so showing
      // "已售罄 · 持续 0秒" would be meaningless noise.
      return `<div class="duration-cell">
        <span class="sim-tag">模拟测试演示</span>
      </div>`;
    }

    if (record.stillInStock) {
      const live = fmtDurationCn(Math.max(0, Date.now() - record.detectedAt));
      return `<div class="duration-cell">
        <span class="live-pill" data-live-since="${record.detectedAt}">仍在库 · 已持续 <b>${esc(live)}</b></span>
        ${simTag}
      </div>`;
    }

    const durText = fmtDurationCn(record.durationMs);
    const soldWhen = record.soldOutAt ? `${fmtJstShort(record.soldOutAt)} 售罄` : '';
    const soldPill = record.durationApproximate
      ? `<span class="sold-pill" title="跨离线/冷却周期估算时长">已售罄 · 约 ${esc(durText)}</span>`
      : `<span class="sold-pill">已售罄 · 持续 ${esc(durText)}</span>`;
    return `<div class="duration-cell">
      ${soldPill}
      ${soldWhen ? `<span class="sold-when">${esc(soldWhen)}</span>` : ''}
      ${simTag}
    </div>`;
  }

  function recordRowHtml(record) {
    const store = STORE_BY_NUMBER.get(record.storeNumber);
    const storeName = record.displayName || (store ? store.displayName : '') || record.storeName || '未知门店';
    const storeMeta = [record.storeNumber, record.state || (store ? store.state : '')]
      .filter(Boolean)
      .join(' · ');
    const model = modelByPart.get(record.partNumber) || null;
    const palette = COLOR_BY_KEY[record.colorKey] || COLOR_PALETTE[0];
    const colorCn = record.colorCn || (model ? model.colorCn : palette.cn);
    const seriesLabel = record.seriesLabel || (model ? model.seriesLabel : seriesMeta(record.series).label);
    const colorHex = safeHex(record.colorHex, model ? model.colorHex : palette.hex);
    const buyUrl = safeUrl(record.buyUrl, model ? model.buyUrl : '');

    return `
      <tr>
        <td data-label="放货时间 (JST)">
          <span class="rec-time">${esc(fmtJstDateTime(record.detectedAt))}</span>
          <span class="rec-zone">JST</span>
        </td>
        <td data-label="门店">
          <span class="rec-store">${esc(storeName)}</span>
          <span class="rec-store-meta">${esc(storeMeta)}</span>
        </td>
        <td data-label="机型与配色">
          <span class="rec-model">
            <span class="orb orb--sm orb--hex" style="--swatch-hex:${colorHex}" aria-hidden="true"></span>
            <span class="rec-model-copy">
              <span class="rec-model-name">${esc(record.capacity)} ${esc(colorCn)}</span>
              <span class="rec-series">${esc(seriesLabel)}</span>
              <span class="rec-part mono">${esc(record.partNumber)}</span>
            </span>
          </span>
        </td>
        <td data-label="取货提示">
          <span class="rec-quote">${esc(record.quote || '—')}</span>
        </td>
        <td data-label="在库持续时长">${durationCellHtml(record)}</td>
        <td data-label="快捷操作">
          ${
            buyUrl
              ? `<a class="rec-buy" href="${esc(buyUrl)}" target="_blank" rel="noopener noreferrer">去官网 <span aria-hidden="true">↗</span></a>`
              : '<span class="rec-buy rec-buy--off">暂无链接</span>'
          }
        </td>
      </tr>`;
  }

  function emptyStateHtml() {
    return `
      <div class="history-empty">
        <div class="history-empty-art" aria-hidden="true">
          <svg viewBox="0 0 160 100" role="presentation">
            <line x1="14" y1="82" x2="146" y2="82" stroke="rgba(0,0,0,0.12)" stroke-width="1.5"></line>
            <rect x="24" y="60" width="14" height="22" rx="4" fill="#e8e6e0"></rect>
            <rect x="47" y="42" width="14" height="40" rx="4" fill="#d8d6ce"></rect>
            <rect x="70" y="26" width="14" height="56" rx="4" fill="#bcc4d4"></rect>
            <rect x="93" y="52" width="14" height="30" rx="4" fill="#2b4c7e" opacity="0.55"></rect>
            <rect x="116" y="66" width="14" height="16" rx="4" fill="#2b4c7e" opacity="0.28"></rect>
            <circle cx="103" cy="30" r="7" fill="none" stroke="#6e6e73" stroke-width="1.6" opacity="0.6"></circle>
            <line x1="108" y1="35" x2="114" y2="41" stroke="#6e6e73" stroke-width="1.6" opacity="0.6"></line>
          </svg>
        </div>
        <p class="history-empty-title">暂未捕获到在库补充记录</p>
        <p class="history-empty-text">暂未捕获到在库补充记录 — 监控后台正在每 60 秒持续巡检关东圈 6 家门店，一旦出现补货将自动记录并在此生成可视化图表。您也可以点击右上角「模拟一次补货」预览图表效果。</p>
      </div>`;
  }

  function renderRecords(rows) {
    if (!el.recordsHost) return;

    if (el.recordCountChip) {
      el.recordCountChip.textContent = `${rows.length} 条`;
    }

    if (!rows.length) {
      el.recordsHost.innerHTML = emptyStateHtml();
      el.recordsHost.setAttribute('aria-busy', 'false');
      return;
    }

    el.recordsHost.innerHTML = `
      <div class="table-wrap">
        <table class="rec-table">
          <caption class="sr-only">补货历史明细，按放货时间倒序</caption>
          <thead>
            <tr>
              <th scope="col">放货时间 (JST)</th>
              <th scope="col">门店</th>
              <th scope="col">机型与配色</th>
              <th scope="col">取货提示</th>
              <th scope="col">在库持续时长</th>
              <th scope="col">快捷操作</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map(recordRowHtml).join('')}
          </tbody>
        </table>
      </div>`;
    el.recordsHost.setAttribute('aria-busy', 'false');
  }

  function renderFilterSummary(rows) {
    if (!el.filterSummary) return;
    const total = snapshot.records.length;
    const bits = [];
    if (filters.series !== 'all') bits.push(seriesMeta(filters.series).label);
    if (filters.color !== 'all') {
      bits.push((COLOR_BY_KEY[filters.color] || {}).cn || filters.color);
    }
    bits.push(`${rows.length} / ${total} 条记录`);
    el.filterSummary.textContent = bits.join(' · ');
  }

  /* =====================================================================
   * 10. Master render
   * ===================================================================== */

  function renderSeriesFilter() {
    if (!el.seriesFilter) return;
    const options = [{ key: 'all', label: '全部系列' }].concat(
      seriesCatalog.map((series) => ({ key: series.key, label: series.label }))
    );
    if (!options.some((option) => option.key === filters.series)) filters.series = 'all';
    const signature = options.map((option) => `${option.key}=${option.label}`).join('|');
    if (el.seriesFilter.dataset.signature !== signature) {
      el.seriesFilter.dataset.signature = signature;
      el.seriesFilter.innerHTML = options
        .map((option) => {
          const active = option.key === filters.series;
          return `<button class="pill${active ? ' is-active' : ''}" type="button"
            data-series="${esc(option.key)}" aria-pressed="${active ? 'true' : 'false'}">${esc(
              option.label
            )}</button>`;
        })
        .join('');
      return;
    }
    syncPillGroup(el.seriesFilter, 'series', filters.series);
  }

  function renderColorFilter() {
    if (!el.colorFilter) return;
    const options = [{ key: 'all', label: '全部配色', hex: '' }].concat(
      COLOR_PALETTE.map((color) => ({ key: color.key, label: color.cn, hex: color.hex }))
    );
    if (!options.some((option) => option.key === filters.color)) filters.color = 'all';
    const signature = options.map((option) => `${option.key}=${option.label}`).join('|');
    if (el.colorFilter.dataset.signature !== signature) {
      el.colorFilter.dataset.signature = signature;
      el.colorFilter.innerHTML = options
        .map((option) => {
          const active = option.key === filters.color;
          const swatch = option.hex
            ? `<span class="pill-swatch" style="--swatch-hex:${safeHex(option.hex)}" aria-hidden="true"></span>`
            : '';
          return `<button class="pill${swatch ? ' pill--swatch' : ''}${
            active ? ' is-active' : ''
          }" type="button" data-color="${esc(option.key)}" aria-pressed="${
            active ? 'true' : 'false'
          }">${swatch}${esc(option.label)}</button>`;
        })
        .join('');
      return;
    }
    syncPillGroup(el.colorFilter, 'color', filters.color);
  }

  function renderAll() {
    const rows = rowsInWindow();
    renderMeta();
    renderBanner();
    renderSeriesFilter();
    renderColorFilter();
    renderKpis(rows);
    renderLegend(rows);
    renderHourChart(rows);
    renderStoreChart(rows);
    renderDonut(rows);
    renderHeatmap(rows);
    renderRecords(rows);
    renderFilterSummary(rows);
  }

  function applyHistory(raw) {
    const parsed = normalizeHistory(raw);
    const hadReal = snapshot ? snapshot.counts.totalReal > 0 : false;
    snapshot = parsed;
    hasLoadedOnce = true;

    // First real restock while previewing simulated data: honour the banner
    // promise and switch charts/KPIs to pure real history.
    if (!hadReal && parsed.counts.totalReal > 0) {
      includeSimulated = false;
      simTouched = false;
    }

    if (!simTouched) {
      includeSimulated =
        snapshot.counts.totalReal > 0 ? false : snapshot.counts.totalSimulated > 0;
    }
    if (el.simToggle) el.simToggle.checked = includeSimulated;

    renderAll();
  }

  /* =====================================================================
   * 11. Networking — REST + SSE
   * ===================================================================== */

  async function requestJSON(url, options) {
    const res = await fetch(url, options);
    const raw = await res.text();
    let data = null;
    if (raw) {
      try {
        data = JSON.parse(raw);
      } catch (err) {
        data = { raw };
      }
    }
    if (!res.ok) {
      const message =
        (data && (data.error || data.message || data.detail)) ||
        `HTTP ${res.status} ${res.statusText}`;
      const error = new Error(String(message));
      error.status = res.status;
      error.data = data;
      throw error;
    }
    return data;
  }

  function postJSON(url, body) {
    return requestJSON(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body || {}),
    });
  }

  async function loadHistory(options) {
    const silent = !!(options && options.silent);
    try {
      const data = await requestJSON(API.history, {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      });
      const parsed = unwrapHistory(data);
      if (parsed) applyHistory(parsed);
      return parsed;
    } catch (err) {
      if (!hasLoadedOnce && !silent) {
        renderLoadFailure(err);
      }
      return null;
    }
  }

  function renderLoadFailure(err) {
    const message = `无法读取补货历史：${err && err.message ? err.message : '未知错误'}`;
    if (el.recordsHost) {
      el.recordsHost.innerHTML = `<p class="empty-state">${esc(message)}</p>`;
      el.recordsHost.setAttribute('aria-busy', 'false');
    }
    if (el.kpiGrid) el.kpiGrid.setAttribute('aria-busy', 'false');
    if (el.hourChart) {
      el.hourChart.innerHTML = `<p class="chart-placeholder">${esc(message)}</p>`;
      el.hourChart.setAttribute('aria-busy', 'false');
    }
  }

  function scheduleRefresh() {
    if (refreshTimer) return;
    refreshTimer = window.setTimeout(() => {
      refreshTimer = null;
      loadHistory({ silent: true });
    }, 600);
  }

  function scheduleReconnect() {
    if (reconnectTimer) return;
    if (es) {
      try {
        es.close();
      } catch (err) {
        /* noop */
      }
      es = null;
    }
    retryCount = Math.min(retryCount + 1, RETRY_MAX);
    setSsePhase('retry');
    const delay = Math.min(15000, Math.round(1200 * Math.pow(1.6, retryCount - 1)));
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = null;
      loadHistory({ silent: true });
      connectStream();
    }, delay);
  }

  function connectStream() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (es) {
      try {
        es.close();
      } catch (err) {
        /* noop */
      }
      es = null;
    }
    if (typeof window.EventSource !== 'function') {
      setSsePhase('retry');
      return;
    }

    setSsePhase(retryCount === 0 ? 'connecting' : 'retry');

    let source;
    try {
      source = new EventSource(API.stream);
    } catch (err) {
      scheduleReconnect();
      return;
    }
    es = source;

    source.addEventListener('open', () => {
      if (es !== source) return;
      retryCount = 0;
      setSsePhase('live');
    });

    source.addEventListener('state', (event) => {
      if (es !== source) return;
      const payload = parseJSON(event.data);
      if (!payload || typeof payload !== 'object') return;
      setSsePhase('live');
      // `/history` only receives `state` pushes, so sync the watch list here:
      // otherwise 「模拟一次补货」 would keep using SKUs saved in another tab.
      const settings = pick(payload, ['settings', 'config', 'preferences'], null);
      if (settings && Array.isArray(settings.watchedParts)) {
        watchedParts = settings.watchedParts.map((value) => partKey(value)).filter(Boolean);
      }
      const summary = pick(payload, ['historySummary'], null);
      if (summary && typeof summary === 'object') {
        renderNavCount({
          totalReal: Math.max(0, toNumber(pick(summary, ['totalReal'], 0), 0)),
          totalSimulated: Math.max(0, toNumber(pick(summary, ['totalSimulated'], 0), 0)),
          activeInStock: Math.max(0, toNumber(pick(summary, ['activeInStock'], 0), 0)),
        });
      }
    });

    source.addEventListener('history', (event) => {
      if (es !== source) return;
      const payload = parseJSON(event.data);
      if (!payload) return;
      setSsePhase('live');
      const parsed = unwrapHistory(payload);
      if (parsed) applyHistory(parsed);
    });

    source.addEventListener('restock', (event) => {
      if (es !== source) return;
      setSsePhase('live');
      scheduleRefresh();
    });

    source.addEventListener('error', () => {
      if (es !== source) return;
      scheduleReconnect();
    });
  }

  /* =====================================================================
   * 12. Toasts & button busy states
   * ===================================================================== */

  function toast(message, variant) {
    if (!el.toastHost) return;
    const modifier =
      variant === 'sim'
        ? ' toast--sim'
        : variant === 'error'
          ? ' toast--error'
          : variant === 'warn'
            ? ' toast--warn'
            : ' toast--info';

    const node = document.createElement('div');
    node.className = `toast${modifier}`;
    node.setAttribute('role', 'status');
    node.innerHTML = `
      <div class="toast-head">
        <p class="toast-title">${esc(message)}</p>
        <button class="toast-close" type="button" data-toast-close aria-label="关闭提示">✕</button>
      </div>`;
    el.toastHost.appendChild(node);

    let removed = false;
    const remove = () => {
      if (removed) return;
      removed = true;
      node.classList.add('is-leaving');
      window.setTimeout(() => {
        if (node.parentNode) node.parentNode.removeChild(node);
      }, 240);
    };

    const closeBtn = node.querySelector('[data-toast-close]');
    if (closeBtn) closeBtn.addEventListener('click', remove);
    window.setTimeout(remove, TOAST_LIFETIME);
  }

  function setButtonBusy(button, isBusy, busyLabel) {
    if (!button) return;
    const labelNode = button.querySelector('.btn-label');
    const iconNode = button.querySelector('.btn-icon');
    if (isBusy) {
      if (labelNode && busyLabel) {
        button.dataset.idleLabel = labelNode.textContent;
        labelNode.textContent = busyLabel;
      }
      if (iconNode) {
        button.dataset.idleIcon = iconNode.textContent;
        iconNode.textContent = '⟳';
      }
      button.classList.add('is-loading');
      button.setAttribute('aria-busy', 'true');
      button.disabled = true;
      return;
    }

    button.classList.remove('is-loading');
    button.removeAttribute('aria-busy');
    button.disabled = false;
    if (labelNode && button.dataset.idleLabel) {
      labelNode.textContent = button.dataset.idleLabel;
      delete button.dataset.idleLabel;
    }
    if (iconNode && button.dataset.idleIcon) {
      iconNode.textContent = button.dataset.idleIcon;
      delete button.dataset.idleIcon;
    }
  }

  /* =====================================================================
   * 13. Actions
   * ===================================================================== */

  function randomItem(list) {
    return list[Math.floor(Math.random() * list.length)];
  }

  async function handleSimulate() {
    if (busy.simulate) return;
    busy.simulate = true;
    setButtonBusy(el.simulateBtn, true, '模拟中…');

    const store = randomItem(STORES);
    // Always simulate one of the user's currently watched models.
    const partNumber = randomSimPart();
    const model = modelByPart.get(partNumber) || (models.length ? models[0] : null);

    try {
      const payload = { storeNumber: store.storeNumber };
      if (partNumber) payload.partNumber = partNumber;
      const data = await postJSON(API.simulate, payload);

      if (data && data.ok === false) {
        toast(text(data.message, '模拟补货未能执行。'), 'warn');
      } else {
        // The user explicitly asked for demo data, so keep simulated visible.
        includeSimulated = true;
        // Only treat this as a manual override when real history already
        // exists; with zero real records a preview must still auto-switch to
        // real data as soon as the first real restock arrives.
        if (snapshot && snapshot.counts.totalReal > 0) simTouched = true;
        if (el.simToggle) el.simToggle.checked = true;
        const label = model
          ? `${model.capacity} ${model.colorCn}`
          : partNumber || '所选机型';
        toast(`已模拟 ${store.displayName} · ${label} 补货，图表与明细已更新。`, 'sim');
      }
    } catch (err) {
      toast(`模拟失败：${err.message}`, 'error');
    } finally {
      busy.simulate = false;
      setButtonBusy(el.simulateBtn, false);
      await loadHistory({ silent: true });
    }
  }

  async function handleClearSimulated() {
    if (busy.clear) return;
    busy.clear = true;
    renderMeta();
    setButtonBusy(el.clearSimBtn, true, '清除中…');

    try {
      const data = await postJSON(API.clearSimulated, {});
      const parsed = unwrapHistory(data);
      if (parsed) {
        applyHistory(parsed);
      } else {
        await loadHistory({ silent: true });
      }
      simTouched = false;
      if (
        !snapshot ||
        snapshot.counts.totalReal > 0 ||
        snapshot.counts.totalSimulated === 0
      ) {
        includeSimulated = false;
        if (el.simToggle) el.simToggle.checked = false;
      }
      renderAll();
      toast('已清空全部模拟测试记录。', 'info');
    } catch (err) {
      toast(`清空失败：${err.message}`, 'error');
    } finally {
      busy.clear = false;
      setButtonBusy(el.clearSimBtn, false);
      renderMeta();
    }
  }

  function syncPillGroup(container, dataKey, value) {
    if (!container) return;
    Array.from(container.querySelectorAll('.pill')).forEach((node) => {
      const matches = node.dataset[dataKey] === value;
      node.classList.toggle('is-active', matches);
      node.setAttribute('aria-pressed', String(matches));
    });
  }

  function handleRangePill(pill) {
    const next = pill.dataset.range || 'all';
    if (!Object.prototype.hasOwnProperty.call(RANGE_WINDOWS, next)) return;
    if (next === filters.range) return;
    filters.range = next;
    syncPillGroup(el.rangeFilter, 'range', next);
    renderAll();
  }

  function handleSeriesPill(pill) {
    const next = pill.dataset.series || 'all';
    if (next !== 'all' && !seriesCatalog.some((series) => series.key === next)) return;
    if (next === filters.series) return;
    filters.series = next;
    syncPillGroup(el.seriesFilter, 'series', next);
    renderAll();
  }

  function handleColorPill(pill) {
    const next = pill.dataset.color || 'all';
    if (next !== 'all' && !COLOR_KEYS.includes(next)) return;
    if (next === filters.color) return;
    filters.color = next;
    syncPillGroup(el.colorFilter, 'color', next);
    renderAll();
  }

  function handleSimToggle(checked) {
    simTouched = true;
    includeSimulated = !!checked;
    renderAll();
  }

  function bindEvents() {
    if (el.rangeFilter) {
      el.rangeFilter.addEventListener('click', (event) => {
        const pill = event.target.closest('.pill');
        if (!pill || !el.rangeFilter.contains(pill)) return;
        handleRangePill(pill);
      });
    }

    if (el.seriesFilter) {
      el.seriesFilter.addEventListener('click', (event) => {
        const pill = event.target.closest('.pill');
        if (!pill || !el.seriesFilter.contains(pill)) return;
        handleSeriesPill(pill);
      });
    }

    if (el.colorFilter) {
      el.colorFilter.addEventListener('click', (event) => {
        const pill = event.target.closest('.pill');
        if (!pill || !el.colorFilter.contains(pill)) return;
        handleColorPill(pill);
      });
    }

    if (el.storeFilter) {
      el.storeFilter.addEventListener('change', () => {
        const next = el.storeFilter.value || 'all';
        filters.store = next === 'all' || STORE_BY_NUMBER.has(next) ? next : 'all';
        renderAll();
      });
    }

    if (el.simToggle) {
      el.simToggle.addEventListener('change', () => handleSimToggle(el.simToggle.checked));
    }

    if (el.simulateBtn) el.simulateBtn.addEventListener('click', handleSimulate);
    if (el.clearSimBtn) el.clearSimBtn.addEventListener('click', handleClearSimulated);

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        tickLivePills();
        if (ssePhase !== 'live') loadHistory({ silent: true });
      }
    });

    window.addEventListener('online', () => {
      if (ssePhase !== 'live') connectStream();
    });
  }

  /* =====================================================================
   * 14. Live ticker — "仍在库" durations update every second
   * ===================================================================== */

  function tickLivePills() {
    const now = Date.now();
    const pills = document.querySelectorAll('.live-pill[data-live-since]');
    Array.prototype.forEach.call(pills, (node) => {
      const since = Number(node.getAttribute('data-live-since'));
      if (!Number.isFinite(since)) return;
      const label = fmtDurationCn(Math.max(0, now - since));
      const target = node.querySelector('b');
      if (target) target.textContent = label;
      else node.textContent = `仍在库 · 已持续 ${label}`;
    });
  }

  function startLiveTicker() {
    if (liveTimer) clearInterval(liveTimer);
    liveTimer = setInterval(tickLivePills, 1000);
  }

  function startFallbackPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(() => {
      if (ssePhase !== 'live') loadHistory({ silent: true });
    }, 60000);
  }

  /* =====================================================================
   * 15. Boot
   * ===================================================================== */

  function boot() {
    bindEvents();
    setSsePhase('connecting');
    renderNavCount(snapshot.counts);
    startLiveTicker();
    startFallbackPolling();

    loadHistory().then(() => {
      connectStream();
    });

    // Try again from a clean slate if the very first load failed.
    window.setTimeout(() => {
      if (!hasLoadedOnce) loadHistory({ silent: true });
    }, 4000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
