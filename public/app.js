/* =========================================================================
 * Kanto Apple Store · iPhone 18 & Duo 在库即时监控
 * public/app.js — zero dependencies, all dynamic text is escaped.
 * ========================================================================= */

(function () {
  'use strict';

  /* =====================================================================
   * 1. Constants
   * ===================================================================== */

  const API = Object.freeze({
    state: '/api/state',
    stream: '/api/stream',
    refresh: '/api/refresh',
    settings: '/api/settings',
    simulate: '/api/simulate',
    testWebhook: '/api/test-webhook',
  });

  const JST_TZ = 'Asia/Tokyo';
  const MAX_EVENTS = 80;
  const TOAST_LIFETIME = 14000;

  const STORAGE = Object.freeze({
    sound: 'iphoneDuo.notify.sound',
    desktop: 'iphoneDuo.notify.desktop',
  });

  /** Canonical catalog fallback (only used before /api/state arrives). */
  const MODEL_CATALOG = Object.freeze([
    {
      partNumber: 'MK264J/A',
      series: 'iphone-duo',
      seriesLabel: 'iPhone Duo',
      screenSize: '7.6″',
      capacity: '512GB',
      colorKey: 'white',
      colorCn: '白色',
      colorJp: 'スターホワイト',
      colorEn: 'Star White',
      colorHex: '#F5F4F0',
      name: 'iPhone Duo 512GB 白色（スターホワイト）',
      shortName: 'iPhone Duo 512GB 白色',
      priceJpy: 399800,
      priceFormatted: '¥399,800',
      buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-duo',
    },
    {
      partNumber: 'MK274J/A',
      series: 'iphone-duo',
      seriesLabel: 'iPhone Duo',
      screenSize: '7.6″',
      capacity: '512GB',
      colorKey: 'blue',
      colorCn: '蓝色',
      colorJp: 'ナイトスカイ',
      colorEn: 'Night Sky',
      colorHex: '#233044',
      name: 'iPhone Duo 512GB 蓝色（ナイトスカイ）',
      shortName: 'iPhone Duo 512GB 蓝色',
      priceJpy: 399800,
      priceFormatted: '¥399,800',
      buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-duo',
    },
  ]);

  /** Known series (fallback until `seriesCatalog` arrives). */
  const SERIES_CATALOG = Object.freeze([
    { key: 'iphone-duo', label: 'iPhone Duo', screenSize: '7.6″' },
    { key: 'iphone-18-pro', label: 'iPhone 18 Pro', screenSize: '6.3″' },
    { key: 'iphone-18-pro-max', label: 'iPhone 18 Pro Max', screenSize: '6.9″' },
  ]);

  const CAPACITIES = Object.freeze(['256GB', '512GB', '1TB', '2TB']);

  /** Authentic Apple finishes — ordered for picker / filter rendering. */
  const COLOR_PALETTE = Object.freeze([
    { key: 'white', cn: '白色', jp: 'スターホワイト', en: 'Star White', hex: '#F5F4F0' },
    { key: 'blue', cn: '蓝色', jp: 'ナイトスカイ', en: 'Night Sky', hex: '#233044' },
    { key: 'burgundy', cn: '酒红色', jp: 'バーガンディ', en: 'Burgundy', hex: '#5A1E28' },
    { key: 'glacier', cn: '冰川蓝', jp: 'グレイシャー', en: 'Glacier', hex: '#D6E7FA' },
    { key: 'silver', cn: '银色', jp: 'シルバー', en: 'Silver', hex: '#E6E7E9' },
    { key: 'black', cn: '黑色', jp: 'ブラック', en: 'Black', hex: '#2E2F31' },
  ]);

  const COLOR_BY_KEY = Object.freeze(
    COLOR_PALETTE.reduce((acc, color) => {
      acc[color.key] = color;
      return acc;
    }, {})
  );

  const COLOR_KEYS = Object.freeze(COLOR_PALETTE.map((color) => color.key));

  /** Apple aggregate lookup cap per official request (see README). */
  const AGGREGATE_LIMIT = 20;

  const DEFAULT_WATCHED_PARTS = Object.freeze(['MK264J/A', 'MK274J/A']);

  const STORE_ORDER = ['丸の内', '銀座', '表参道', '新宿', '渋谷', '川崎'];

  const STATUS_META = Object.freeze({
    in_stock: { label: '有现货 · 可店内取货', cls: 'ok', buy: true },
    out_of_stock: { label: '暂无库存', cls: 'muted', buy: false },
    not_open: { label: '尚未开放取货', cls: 'warn', buy: false },
    ineligible: { label: '不支持取货', cls: 'gray', buy: false },
    pending: { label: '查询中…', cls: 'info', buy: false },
    unknown: { label: '状态未知', cls: 'info', buy: false },
  });

  const STATUS_QUOTE = Object.freeze({
    in_stock: '本日、Apple Store 店内で受け取れます。',
    out_of_stock: '現在ご利用いただけません',
    not_open: 'この店舗では、まだ受け取りを承っておりません。',
    ineligible: 'この製品は店舗での受け取り対象外です。',
    pending: '在庫状況を確認しています…',
    unknown: '在庫状況を取得できませんでした。',
  });

  const STATUS_ALIASES = Object.freeze({
    in_stock: 'in_stock',
    instock: 'in_stock',
    available: 'in_stock',
    available_now: 'in_stock',
    available_today: 'in_stock',
    '有货': 'in_stock',
    '在庫あり': 'in_stock',
    out_of_stock: 'out_of_stock',
    outofstock: 'out_of_stock',
    unavailable: 'out_of_stock',
    sold_out: 'out_of_stock',
    none: 'out_of_stock',
    '暂无库存': 'out_of_stock',
    '在庫なし': 'out_of_stock',
    '現在ご利用いただけません': 'out_of_stock',
    not_open: 'not_open',
    notopen: 'not_open',
    not_yet: 'not_open',
    coming_soon: 'not_open',
    '尚未开放': 'not_open',
    '未开放': 'not_open',
    ineligible: 'ineligible',
    not_eligible: 'ineligible',
    unsupported: 'ineligible',
    '不支持': 'ineligible',
    pending: 'pending',
    checking: 'pending',
    loading: 'pending',
    unknown: 'unknown',
    error: 'unknown',
  });

  const EVENT_META = Object.freeze({
    restock: { label: '补货提醒', modifier: 'restock' },
    simulate: { label: '模拟测试', modifier: 'simulate' },
    check: { label: '常规查询', modifier: 'check' },
    cooldown: { label: '限流冷却', modifier: 'cooldown' },
    error: { label: '异常', modifier: 'error' },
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

  const HEX_RE = /^#[0-9a-fA-F]{3,8}$/;

  /** Validates a CSS hex colour before it is ever placed in a style attribute. */
  function safeHex(value, fallback = '#d8d6ce') {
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
      console.warn('[stock] 无法解析事件数据', err);
      return null;
    }
  }

  /* ---- time formatters ---- */

  const fmtJstClock = new Intl.DateTimeFormat('ja-JP', {
    timeZone: JST_TZ,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const fmtJstDate = new Intl.DateTimeFormat('ja-JP', {
    timeZone: JST_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const fmtLocalClock = new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const fmtLocalDate = new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });

  function formatClock(formatter, ms) {
    if (!ms) return '--';
    try {
      return formatter.format(new Date(ms));
    } catch (err) {
      return '--';
    }
  }

  function formatDuration(ms) {
    const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
    if (totalSeconds < 60) return `${totalSeconds}s`;
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    if (minutes < 60) {
      return seconds === 0 ? `${minutes}m` : `${minutes}m ${String(seconds).padStart(2, '0')}s`;
    }
    const hours = Math.floor(minutes / 60);
    const restMinutes = minutes % 60;
    return restMinutes === 0 ? `${hours}h` : `${hours}h ${restMinutes}m`;
  }

  function formatAge(ms) {
    if (!ms) return '';
    const diff = Date.now() - ms;
    if (diff < 0) return '刚刚';
    if (diff < 5000) return '刚刚';
    if (diff < 60000) return `${Math.floor(diff / 1000)}s 前`;
    if (diff < 3600000) return `${Math.floor(diff / 60000)}m 前`;
    return `${Math.floor(diff / 3600000)}h 前`;
  }

  const WEEKDAYS_JP = ['日', '月', '火', '水', '木', '金', '土'];

  function weekdayJp(ms) {
    if (!ms) return '';
    try {
      const label = new Intl.DateTimeFormat('en-US', { timeZone: JST_TZ, weekday: 'short' }).format(
        new Date(ms)
      );
      const index = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(label);
      return index >= 0 ? WEEKDAYS_JP[index] : '';
    } catch (err) {
      return '';
    }
  }

  /* =====================================================================
   * 3. Preferences (localStorage, fail-safe)
   * ===================================================================== */

  const prefs = {
    sound: true,
    desktop: false,
  };

  function loadPrefs() {
    try {
      const sound = window.localStorage.getItem(STORAGE.sound);
      if (sound !== null) prefs.sound = sound !== 'false';
      const desktop = window.localStorage.getItem(STORAGE.desktop);
      if (desktop !== null) prefs.desktop = desktop === 'true';
    } catch (err) {
      /* storage blocked — keep defaults */
    }
  }

  function savePref(key, value) {
    try {
      window.localStorage.setItem(key, String(value));
    } catch (err) {
      /* storage blocked — ignore */
    }
  }

  /* =====================================================================
   * 4. DOM references
   * ===================================================================== */

  const $ = (selector, root = document) => root.querySelector(selector);

  const el = {
    sseBadge: $('#sseBadge'),
    sseText: $('#sseText'),
    monitorBadge: $('#monitorBadge'),
    monitorText: $('#monitorText'),
    simBadge: $('#simBadge'),
    countdown: $('#countdownText'),
    lastChecked: $('#lastChecked'),
    latency: $('#latencyText'),
    budget: $('#budgetText'),

    refreshBtn: $('#refreshBtn'),
    intervalSelect: $('#intervalSelect'),
    toggleMonitorBtn: $('#toggleMonitorBtn'),
    simulateBtn: $('#simulateBtn'),

    openPickerBtn: $('#openPickerBtn'),
    watchedCountBadge: $('#watchedCountBadge'),
    watchedChip: $('#watchedChip'),
    pickerModal: $('#modelPickerModal'),
    pickerCloseBtn: $('#pickerCloseBtn'),
    pickerCancelBtn: $('#pickerCancelBtn'),
    pickerSaveBtn: $('#pickerSaveBtn'),
    pickerSeriesTabs: $('#pickerSeriesTabs'),
    pickerCapacityFilters: $('#pickerCapacityFilters'),
    pickerBody: $('#pickerBody'),
    pickerSummary: $('#pickerSummary'),
    pickerBudget: $('#pickerBudget'),

    bannerHost: $('#bannerHost'),
    modelGrid: $('#modelGrid'),
    filterBar: $('#filterBar'),
    storeGrid: $('#storeGrid'),
    storeEmpty: $('#storeEmpty'),

    soundToggle: $('#soundToggle'),
    testSoundBtn: $('#testSoundBtn'),
    notifyToggle: $('#notifyToggle'),
    notifyPerm: $('#notifyPerm'),
    macToggle: $('#macToggle'),
    testMacBtn: $('#testMacBtn'),
    webhookUrl: $('#webhookUrl'),
    saveWebhookBtn: $('#saveWebhookBtn'),
    testWebhookBtn: $('#testWebhookBtn'),

    eventList: $('#eventList'),
    eventEmpty: $('#eventEmpty'),
    eventCount: $('#eventCount'),

    updatedAt: $('#updatedAt'),
    toastHost: $('#toastHost'),
    historyNavCount: $('#historyNavCount'),
  };

  /* =====================================================================
   * 5. Runtime state
   * ===================================================================== */

  let state = null; // normalized snapshot
  let activeFilter = 'all'; // all | in_stock | series:<key> | cap:<GB> | color:<key>
  let filterSignature = '';
  let ssePhase = 'connecting'; // connecting | live | retry
  let es = null;
  let reconnectTimer = null;
  let retryCount = 0;
  let tickTimer = null;
  let busy = { refresh: false, simulate: false, savePicker: false };
  let titleFlashTimer = null;
  let lastTitle = document.title;
  let restockToastCount = 0;

  /* ---- model picker (draft selection while the modal is open) ---- */
  let pickerOpen = false;
  let pickerDraft = new Set();
  let pickerSeries = 'all';
  let pickerCapacity = 'all';
  let pickerLastFocus = null;
  // SKU signature of the currently rendered `#pickerBody` (see `renderPicker`).
  let pickerBodySignature = null;

  /* =====================================================================
   * 6. Normalization — API snapshot → internal model
   * ===================================================================== */

  function normalizeStatus(value) {
    const raw = text(value).toLowerCase();
    if (!raw) return 'unknown';
    for (const [alias, status] of Object.entries(STATUS_ALIASES)) {
      if (raw === alias) return status;
    }
    if (/out.?of.?stock|sold.?out|unavailable|在庫なし|ご利用いただけません/.test(raw)) {
      return 'out_of_stock';
    }
    if (/in.?stock|available|在庫あり|受け取れます/.test(raw)) return 'in_stock';
    if (/not.?(open|yet)|coming.?soon|未开放|尚未开放/.test(raw)) return 'not_open';
    if (/ineligible|not.?(eligible|supported)|対象外|不支持/.test(raw)) return 'ineligible';
    if (/pending|checking|loading|查询中/.test(raw)) return 'pending';
    return 'unknown';
  }

  function colorKeyOf(source, index) {
    const haystack = [
      source && source.colorKey,
      source && source.color,
      source && source.colorCn,
      source && source.colorJp,
      source && source.colorEn,
      source && source.modelName,
      source && source.name,
      source && source.partNumber,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();

    // Order matters: "glacier blue" must not be classified as plain blue.
    if (/glacier|冰川|グレイシャー/.test(haystack)) return 'glacier';
    if (/burgundy|酒红|バーガンディ/.test(haystack)) return 'burgundy';
    if (/silver|银色|銀色|シルバー/.test(haystack)) return 'silver';
    if (/black|ブラック|黑色|黑色/.test(haystack)) return 'black';
    if (/white|star|白|スター/.test(haystack)) return 'white';
    if (/blue|night|蓝|ナイト/.test(haystack)) return 'blue';

    const entry = catalogEntry(source && source.partNumber);
    if (entry) return entry.colorKey;
    return COLOR_KEYS[index % COLOR_KEYS.length] || 'white';
  }

  /* ---- catalog registry (populated from `/api/state`) ---- */

  let catalogEntries = [];
  let catalogByPart = new Map();
  let seriesEntries = SERIES_CATALOG.slice();

  function setCatalog(entries) {
    catalogEntries = Array.isArray(entries) ? entries : [];
    catalogByPart = new Map(catalogEntries.map((entry) => [entry.partNumber, entry]));
  }

  function setSeriesCatalog(entries) {
    seriesEntries = Array.isArray(entries) && entries.length ? entries : SERIES_CATALOG.slice();
  }

  function catalogEntry(partNumber) {
    const key = partKey(partNumber);
    if (!key) return null;
    return catalogByPart.get(key) || null;
  }

  function seriesMetaOf(seriesKey, fallbackLabel) {
    const hit = seriesEntries.find((series) => series.key === seriesKey);
    if (hit) return hit;
    const base = SERIES_CATALOG.find((series) => series.key === seriesKey);
    if (base) return base;
    return { key: seriesKey || 'iphone-duo', label: fallbackLabel || 'iPhone Duo', screenSize: '' };
  }

  function seriesRank(seriesKey) {
    const index = seriesEntries.findIndex((series) => series.key === seriesKey);
    return index === -1 ? 99 : index;
  }

  function capacityRank(capacity) {
    const index = CAPACITIES.indexOf(String(capacity || '').toUpperCase());
    return index === -1 ? 99 : index;
  }

  function colorRank(colorKey) {
    const index = COLOR_KEYS.indexOf(colorKey);
    return index === -1 ? 99 : index;
  }

  function catalogRank(partNumber) {
    const entry = catalogEntry(partNumber);
    if (!entry) return 999;
    return entry.order;
  }

  /** Normalize one raw catalog entry (40-SKU payload from the backend). */
  function normalizeCatalogEntry(raw, index) {
    if (!raw || typeof raw !== 'object') return null;
    const partNumber = partKey(pick(raw, ['partNumber'], ''));
    if (!partNumber) return null;

    const colorKey = colorKeyOf(raw, index);
    const palette = COLOR_BY_KEY[colorKey] || COLOR_PALETTE[0];
    const seriesKey = text(pick(raw, ['series'], ''), 'iphone-duo');
    const series = seriesMetaOf(seriesKey);
    const capacity = text(pick(raw, ['capacity'], '512GB'), '512GB').toUpperCase();
    const colorCn = text(pick(raw, ['colorCn'], ''), palette.cn);
    const colorJp = text(pick(raw, ['colorJp'], ''), palette.jp);
    const colorEn = text(pick(raw, ['colorEn'], ''), palette.en);
    const fallbackName = `${series.label} ${capacity} ${colorCn}`;

    return {
      partNumber,
      series: seriesKey,
      seriesLabel: text(pick(raw, ['seriesLabel'], ''), series.label),
      screenSize: text(pick(raw, ['screenSize'], ''), series.screenSize || ''),
      capacity,
      colorKey,
      colorCn,
      colorJp,
      colorEn,
      colorHex: safeHex(pick(raw, ['colorHex'], ''), palette.hex),
      name: text(pick(raw, ['name'], ''), fallbackName),
      shortName: text(pick(raw, ['shortName'], ''), fallbackName),
      priceJpy: toNumber(pick(raw, ['priceJpy'], 0), 0),
      priceFormatted: text(pick(raw, ['priceFormatted', 'price'], ''), ''),
      buyUrl: safeUrl(pick(raw, ['buyUrl'], ''), ''),
      order: index,
    };
  }

  /** Deterministic Apple ordering: series → capacity → finish. */
  function sortCatalog(entries) {
    return entries
      .slice()
      .sort(
        (a, b) =>
          seriesRank(a.series) - seriesRank(b.series) ||
          capacityRank(a.capacity) - capacityRank(b.capacity) ||
          colorRank(a.colorKey) - colorRank(b.colorKey) ||
          a.partNumber.localeCompare(b.partNumber)
      )
      .map((entry, index) => Object.assign({}, entry, { order: index }));
  }

  /**
   * `/api/state` ships the full 40-SKU `catalog`; older payloads (or an empty
   * catalog) fall back to the models actually being watched.
   */
  function normalizeCatalog(rawCatalog, rawModels, watchedParts) {
    const list = Array.isArray(rawCatalog) ? rawCatalog : [];
    let entries = list
      .map((raw, index) => normalizeCatalogEntry(raw, index))
      .filter(Boolean);

    if (!entries.length) {
      const models = Array.isArray(rawModels) ? rawModels : [];
      entries = models
        .map((raw, index) => normalizeCatalogEntry(raw, index))
        .filter(Boolean);
    }
    if (!entries.length) {
      entries = MODEL_CATALOG.map((raw, index) => normalizeCatalogEntry(raw, index)).filter(Boolean);
    }

    // Keep watched SKUs first-class even if the catalog is stale.
    const keys = Array.isArray(watchedParts) ? watchedParts : [];
    for (const key of keys) {
      if (entries.some((entry) => entry.partNumber === key)) continue;
      const raw = (Array.isArray(rawModels) ? rawModels : []).find(
        (model) => partKey(pick(model, ['partNumber'], '')) === key
      );
      if (!raw) continue;
      const entry = normalizeCatalogEntry(Object.assign({ partNumber: key }, raw), entries.length);
      if (entry) entries.push(entry);
    }

    return sortCatalog(entries);
  }

  function normalizeSeriesCatalog(rawSeries) {
    const list = Array.isArray(rawSeries) ? rawSeries : [];
    const entries = list
      .filter((raw) => raw && typeof raw === 'object')
      .map((raw) => {
        const key = text(pick(raw, ['key', 'series', 'id'], ''));
        if (!key) return null;
        const base = SERIES_CATALOG.find((series) => series.key === key);
        return {
          key,
          label: text(pick(raw, ['label', 'name', 'seriesLabel'], ''), (base && base.label) || key),
          screenSize: text(pick(raw, ['screenSize'], ''), (base && base.screenSize) || ''),
        };
      })
      .filter(Boolean);
    return entries.length ? entries : SERIES_CATALOG.slice();
  }

  function normalizeWatchedParts(rawSettings, rawModels) {
    const rawList = rawSettings && Array.isArray(rawSettings.watchedParts) ? rawSettings.watchedParts : [];
    const fromSettings = rawList.map((value) => partKey(value)).filter(Boolean);
    if (fromSettings.length) return Array.from(new Set(fromSettings));

    const fromModels = (Array.isArray(rawModels) ? rawModels : [])
      .map((model) => partKey(pick(model, ['partNumber'], '')))
      .filter(Boolean);
    if (fromModels.length) return Array.from(new Set(fromModels));

    return DEFAULT_WATCHED_PARTS.slice();
  }

  /** Backend `name` embeds capacity/colour, e.g. "iPhone Duo 512GB 白色（…）". */
  function cleanModelName(raw, entry) {
    const explicit = text(pick(raw, ['modelName'], ''));
    if (explicit && !/\d+GB|[（(]/.test(explicit)) return explicit;
    const fallback = entry ? `${entry.seriesLabel} ${entry.capacity}` : 'iPhone Duo';
    const name = text(pick(raw, ['name', 'productName'], ''));
    if (!name) return fallback;
    const cleaned = name
      .replace(/\s*\d+\s?(GB|TB)\s*/i, ' ')
      .replace(/[（(][^）)]*[）)]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    return cleaned || fallback;
  }

  /** Normalize the watched model snapshots (`state.models`). */
  function normalizeModels(rawModels, stores, lastCheckedAt) {
    const rawList = Array.isArray(rawModels) ? rawModels.filter(Boolean) : [];

    // Never invent a delivery date: before the first check we show a waiting
    // placeholder, after a check without backend ETA we say it is unknown.
    const hasChecked = Boolean(
      (state && state.lastCheckedAt) ||
        (lastCheckedAt !== undefined && lastCheckedAt !== null && lastCheckedAt !== '')
    );
    const etaFallback = hasChecked ? '暂无官网预计' : '等待查询…';

    const seen = new Set();
    const models = [];

    rawList.forEach((raw, index) => {
      const rawPart = partKey(pick(raw, ['partNumber', 'part_number', 'sku', 'id'], ''));
      const entry = catalogEntry(rawPart) || normalizeCatalogEntry(raw, index);
      if (!entry && !rawPart) return;
      const partNumber = entry ? entry.partNumber : rawPart;
      if (seen.has(partNumber)) return;
      seen.add(partNumber);

      const colorKey = entry ? entry.colorKey : colorKeyOf(raw, index);
      const palette = COLOR_BY_KEY[colorKey] || COLOR_PALETTE[0];
      const capacity = text(
        pick(raw, ['capacity', 'storage'], ''),
        entry ? entry.capacity : '512GB'
      ).toUpperCase();
      const colorCn = text(pick(raw, ['colorCn', 'colorName'], ''), entry ? entry.colorCn : palette.cn);
      const colorJp = text(pick(raw, ['colorJp', 'colorJapanese'], ''), entry ? entry.colorJp : palette.jp);
      const colorEn = text(pick(raw, ['colorEn', 'colorEnglish'], ''), entry ? entry.colorEn : palette.en);
      const seriesKey = text(pick(raw, ['series'], ''), entry ? entry.series : 'iphone-duo');
      const series = seriesMetaOf(seriesKey);
      const seriesLabel = text(
        pick(raw, ['seriesLabel'], ''),
        entry ? entry.seriesLabel : series.label
      );

      let inStockCount = null;
      let storeCount = null;
      if (stores.length) {
        const counts = countAvailability(stores, partNumber);
        inStockCount = counts.inStock;
        storeCount = counts.total;
      }
      if (inStockCount === null) {
        inStockCount = toNumber(
          pick(
            raw,
            ['inStockStoreCount', 'inStockCount', 'inStock', 'availableStores', 'available', 'stockCount'],
            0
          ),
          0
        );
      }
      if (storeCount === null || storeCount === 0) {
        const fallbackTotal = toNumber(
          pick(raw, ['storeCount', 'totalStores', 'storesChecked', 'checkedStores'], 0),
          0
        );
        storeCount = fallbackTotal || stores.length || STORE_ORDER.length;
      }

      models.push({
        partNumber,
        series: seriesKey,
        seriesLabel,
        screenSize: text(pick(raw, ['screenSize'], ''), entry ? entry.screenSize : series.screenSize),
        capacity,
        colorKey,
        colorCn,
        colorJp,
        colorEn,
        colorHex: safeHex(pick(raw, ['colorHex'], ''), entry ? entry.colorHex : palette.hex),
        modelName: cleanModelName(raw, entry),
        storage: capacity,
        sku: partNumber,
        price: text(
          pick(raw, ['priceFormatted', 'price', 'priceLabel', 'priceText'], ''),
          entry ? entry.priceFormatted : ''
        ),
        priceNote: text(pick(raw, ['priceNote', 'priceCaption'], ''), '税込 · SIMフリー'),
        buyUrl: safeUrl(
          pick(raw, ['buyUrl', 'url', 'buyLink', 'purchaseUrl'], ''),
          entry ? entry.buyUrl : ''
        ),
        onlineEta: text(
          pick(raw, ['onlineEta', 'onlineEstimate', 'shippingEstimate', 'eta', 'deliveryEstimate'], ''),
          etaFallback
        ),
        inStockCount: Math.max(0, inStockCount),
        storeCount: Math.max(0, storeCount),
        order: catalogRank(partNumber) === 999 ? 500 + index : catalogRank(partNumber),
      });
    });

    return models.sort((a, b) => a.order - b.order || a.partNumber.localeCompare(b.partNumber));
  }

  function countAvailability(stores, partNumber) {
    let inStock = 0;
    let total = 0;
    const key = partKey(partNumber);
    for (const store of stores) {
      const part = store.parts.find((p) => partKey(p.partNumber) === key);
      if (!part) continue;
      total += 1;
      if (part.status === 'in_stock') inStock += 1;
    }
    return { inStock, total };
  }

  function normalizeParts(rawStore) {
    const source = pick(rawStore, ['parts', 'skus', 'products', 'availability', 'stock'], []);
    let list = [];

    if (Array.isArray(source)) {
      list = source;
    } else if (source && typeof source === 'object') {
      list = Object.keys(source).map((key) => {
        const value = source[key];
        if (value && typeof value === 'object') return Object.assign({ partNumber: key }, value);
        return { partNumber: key, status: value };
      });
    }

    const normalized = list
      .filter((item) => item && typeof item === 'object')
      .map((raw, index) => {
        const partNumber = partKey(pick(raw, ['partNumber', 'part_number', 'sku', 'part'], ''));
        const entry = catalogEntry(partNumber) || normalizeCatalogEntry(raw, index);
        const colorKey = entry ? entry.colorKey : colorKeyOf(raw, index);
        const palette = COLOR_BY_KEY[colorKey] || COLOR_PALETTE[0];
        const status = normalizeStatus(
          pick(raw, ['status', 'availabilityStatus', 'stockStatus', 'pickupStatus', 'state', 'availability'], '')
        );
        const pickupDisplay = text(
          pick(raw, ['pickupDisplay', 'display', 'pickupText', 'pickupMessage'], '')
        );
        const quote = text(
          pick(raw, ['quote', 'message', 'pickupQuote', 'text', 'label'], ''),
          STATUS_QUOTE[status] || ''
        );
        const seriesKey = text(pick(raw, ['series'], ''), entry ? entry.series : 'iphone-duo');
        const series = seriesMetaOf(seriesKey);

        return {
          partNumber: partNumber || (entry ? entry.partNumber : ''),
          modelName: text(pick(raw, ['modelName', 'name'], ''), entry ? entry.name : ''),
          series: seriesKey,
          seriesLabel: text(pick(raw, ['seriesLabel'], ''), entry ? entry.seriesLabel : series.label),
          capacity: text(
            pick(raw, ['capacity', 'storage'], ''),
            entry ? entry.capacity : '512GB'
          ).toUpperCase(),
          colorKey,
          colorCn: text(pick(raw, ['colorCn', 'color'], ''), entry ? entry.colorCn : palette.cn),
          colorJp: text(pick(raw, ['colorJp'], ''), entry ? entry.colorJp : palette.jp),
          colorHex: safeHex(pick(raw, ['colorHex'], ''), entry ? entry.colorHex : palette.hex),
          status,
          quote,
          pickupDisplay,
        };
      })
      .filter((part) => part.partNumber);

    // Only the currently watched models are returned by the backend, so keep
    // every row (no cap) and order it exactly like the catalog.
    normalized.sort((a, b) => {
      const rankA = catalogRank(a.partNumber);
      const rankB = catalogRank(b.partNumber);
      if (rankA !== rankB) return rankA - rankB;
      return partKey(a.partNumber).localeCompare(partKey(b.partNumber));
    });
    return normalized;
  }

  function normalizeStores(rawStores) {
    const list = Array.isArray(rawStores) ? rawStores : [];

    const stores = list
      .filter((raw) => raw && typeof raw === 'object')
      .map((raw, index) => {
        const displayName = text(
          pick(raw, ['displayName', 'name', 'storeName', 'title'], `Apple Store ${index + 1}`),
          `Apple Store ${index + 1}`
        );
        const storeNumber = text(
          pick(raw, ['storeNumber', 'storeNo', 'number', 'id'], ''),
          ''
        );
        const district = text(pick(raw, ['district', 'area', 'ward', 'city', 'region'], ''));
        const state = text(pick(raw, ['state', 'prefecture', 'storeState'], ''));
        const address = text(pick(raw, ['address', 'street', 'addressLine'], ''));
        const hours = text(pick(raw, ['hours', 'openingHours', 'openHours', 'businessHours'], ''));
        const storeUrl = safeUrl(pick(raw, ['storeUrl', 'url', 'link'], ''), '');
        const parts = normalizeParts(raw);

        return {
          storeNumber,
          displayName,
          district,
          state,
          address,
          hours,
          storeUrl,
          parts,
          hasStock: parts.some((p) => p.status === 'in_stock'),
          rank: storeRank(displayName, index),
        };
      });

    stores.sort((a, b) => a.rank - b.rank || a.displayName.localeCompare(b.displayName, 'ja'));
    return stores;
  }

  function storeRank(displayName, index) {
    const hit = STORE_ORDER.findIndex((fragment) => displayName.includes(fragment));
    return hit === -1 ? 50 + index : hit;
  }

  function normalizeEventType(raw) {
    const value = text(pick(raw, ['type', 'event', 'kind', 'category', 'level'], '')).toLowerCase();
    if (/simulat|模拟/.test(value)) return 'simulate';
    if (/cooldown|rate.?limit|cool|限流|冷却/.test(value)) return 'cooldown';
    if (/error|fail|exception|异常|错误/.test(value)) return 'error';
    if (/restock|stock|available|alert|补货|到货/.test(value)) return 'restock';
    return 'check';
  }

  function composeEventMessage(raw, type) {
    const explicit = text(pick(raw, ['message', 'text', 'msg', 'detail', 'description'], ''));
    if (explicit) return explicit;

    const store = text(pick(raw, ['displayName', 'storeName', 'storeNumber'], ''));
    const model = text(pick(raw, ['modelName', 'partNumber', 'colorCn'], ''));
    const quote = text(pick(raw, ['quote', 'pickupDisplay'], ''));
    const pieces = [];
    if (store) pieces.push(store);
    if (model) pieces.push(model);
    if (quote) pieces.push(quote);

    if (pieces.length) return pieces.join(' · ');
    return EVENT_META[type] ? `${EVENT_META[type].label}` : '监控事件';
  }

  function normalizeEvents(rawEvents) {
    const list = Array.isArray(rawEvents) ? rawEvents : [];

    const events = list
      .filter((raw) => raw && typeof raw === 'object')
      .map((raw, index) => {
        const type = normalizeEventType(raw);
        const at =
          toMs(pick(raw, ['timestamp', 'at', 'time', 'createdAt', 'date'], null)) ||
          toMs(raw.timestamp) ||
          null;
        return {
          id: `${type}-${at || 'na'}-${index}`,
          type,
          at,
          message: composeEventMessage(raw, type),
          simulated: toBool(pick(raw, ['simulated', 'isSimulated'], false)),
        };
      });

    events.sort((a, b) => (b.at || 0) - (a.at || 0));
    return events.slice(0, MAX_EVENTS);
  }

  function normalizeState(raw) {
    const storeSource = pick(raw, ['stores', 'storeList'], []);
    const modelSource = pick(raw, ['models', 'products'], []);
    const monitorRaw = pick(raw, ['monitor', 'monitoring'], {}) || {};
    const settingsRaw = pick(raw, ['settings', 'config', 'preferences'], {}) || {};
    const budgetRaw = pick(monitorRaw, ['budget', 'tokenBudget', 'tokens'], {}) || {};

    const watchedParts = normalizeWatchedParts(settingsRaw, modelSource);

    // Populate the series/catalog caches BEFORE deriving stores/models so that
    // `catalogEntry(partNumber)` already resolves all 40 SKUs on the very first
    // payload (stores/models fall back to guesswork otherwise).
    const seriesCatalog = normalizeSeriesCatalog(pick(raw, ['seriesCatalog', 'series'], []));
    setSeriesCatalog(seriesCatalog);
    const catalog = normalizeCatalog(pick(raw, ['catalog'], []), modelSource, watchedParts);
    setCatalog(catalog);

    const stores = normalizeStores(storeSource);
    const fallbackRequestsPerRound = Math.max(1, Math.ceil(watchedParts.length / AGGREGATE_LIMIT));

    return {
      updatedAt: toMs(pick(raw, ['updatedAt', 'updateTime', 'serverTime'], null)),
      lastCheckedAt: toMs(pick(raw, ['lastCheckedAt', 'lastCheck', 'checkedAt'], null)),
      nextCheckAt: toMs(pick(raw, ['nextCheckAt', 'nextCheck', 'nextPollAt'], null)),
      isChecking: toBool(pick(raw, ['isChecking', 'checking'], false)),
      isSimulated: toBool(pick(raw, ['isSimulated', 'simulated'], false)),

      monitor: {
        enabled: toBool(pick(monitorRaw, ['enabled', 'active'], true), true),
        intervalSec: Math.max(5, toNumber(pick(monitorRaw, ['intervalSec', 'interval', 'pollInterval'], 60), 60)),
        checkCount: toNumber(pick(monitorRaw, ['checkCount', 'checks', 'totalChecks'], 0), 0),
        lastLatencyMs: toNumber(pick(monitorRaw, ['lastLatencyMs', 'latencyMs', 'latency'], 0), 0),
        lastError: text(pick(monitorRaw, ['lastError', 'error', 'lastErrorMessage'], '')),
        cooldownUntil: toMs(pick(monitorRaw, ['cooldownUntil', 'cooldownAt', 'coolDownUntil'], null)),
        cooldownLevel: toNumber(pick(monitorRaw, ['cooldownLevel', 'level'], 0), 0),
        requestsPerRound: Math.max(
          1,
          toNumber(
            pick(monitorRaw, ['requestsPerRound', 'roundRequests'], fallbackRequestsPerRound),
            fallbackRequestsPerRound
          )
        ),
        budget: {
          tokens: toNumber(pick(budgetRaw, ['tokens', 'remaining', 'left'], 0), 0),
          capacity: toNumber(pick(budgetRaw, ['capacity', 'total', 'max'], 0), 0),
          refillEverySec: toNumber(pick(budgetRaw, ['refillEverySec', 'refillSec', 'refillEvery'], 0), 0),
        },
      },

      settings: {
        macNotify: toBool(pick(settingsRaw, ['macNotify', 'macNotification'], false), false),
        webhookUrl: text(pick(settingsRaw, ['webhookUrl', 'webhook'], '')),
        watchedParts,
      },

      seriesCatalog,
      catalog,

      historySummary: normalizeHistorySummary(pick(raw, ['historySummary', 'historyState'], {})),

      models: normalizeModels(
        modelSource,
        stores,
        pick(raw, ['lastCheckedAt', 'lastCheck', 'checkedAt'], null)
      ),
      stores,
      events: normalizeEvents(pick(raw, ['events', 'logs', 'history'], [])),
    };
  }

  /* =====================================================================
   * 7. Rendering
   * ===================================================================== */

  function normalizeHistorySummary(raw) {
    const source =
      raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    return {
      totalReal: Math.max(0, toNumber(pick(source, ['totalReal', 'real'], 0), 0)),
      totalSimulated: Math.max(0, toNumber(pick(source, ['totalSimulated', 'simulated'], 0), 0)),
      activeInStock: Math.max(0, toNumber(pick(source, ['activeInStock', 'active'], 0), 0)),
    };
  }

  function findModel(partNumber) {
    if (!state) return null;
    const key = partKey(partNumber);
    return state.models.find((m) => partKey(m.partNumber) === key) || null;
  }

  function cooldownRemaining() {
    if (!state || !state.monitor.cooldownUntil) return 0;
    return Math.max(0, state.monitor.cooldownUntil - Date.now());
  }

  /* ---- 7.1 status bar ---- */

  function setBadge(badgeEl, textEl, className, label) {
    if (!badgeEl || !textEl) return;
    if (textEl.textContent !== label) textEl.textContent = label;
    if (badgeEl.className !== className) badgeEl.className = className;
  }

  function renderSseBadge() {
    const map = {
      connecting: ['badge badge--pending', '连接中…'],
      live: ['badge badge--live', '实时连接中'],
      retry: ['badge badge--retry', '重连中…'],
    };
    const [cls, label] = map[ssePhase] || map.connecting;
    setBadge(el.sseBadge, el.sseText, cls, label);
  }

  function renderMonitorBadge() {
    if (!state) {
      setBadge(el.monitorBadge, el.monitorText, 'badge badge--muted', '等待数据…');
      if (el.simBadge) el.simBadge.hidden = true;
      return;
    }

    const cooldown = cooldownRemaining();
    let cls = 'badge badge--ok';
    let label = '自动监控中';

    if (cooldown > 0) {
      cls = 'badge badge--warn';
      label = `541 冷却保护中`;
    } else if (!state.monitor.enabled) {
      cls = 'badge badge--muted';
      label = '已暂停';
    } else if (state.isChecking) {
      cls = 'badge badge--ok';
      label = '自动监控中';
    }

    setBadge(el.monitorBadge, el.monitorText, cls, label);

    if (el.simBadge) el.simBadge.hidden = !state.isSimulated;
  }

  function updateCountdown() {
    if (!el.countdown) return;
    let label = '下次查询：--';
    let hot = false;

    if (state) {
      const cooldown = cooldownRemaining();
      const interval = state.monitor.intervalSec;

      if (cooldown > 0) {
        label = `冷却中：${formatDuration(cooldown)} 后自动重试`;
      } else if (state.isChecking) {
        label = '正在查询 Apple 官网…';
        hot = true;
      } else if (!state.monitor.enabled) {
        label = '监控已暂停';
      } else if (state.nextCheckAt) {
        const left = state.nextCheckAt - Date.now();
        label = left > 0 ? `下次查询：${formatDuration(left)} 后` : '下次查询：即将开始…';
        hot = left > 0 && left <= 10_000;
      } else {
        label = `下次查询：约 ${formatDuration(interval * 1000)} 后`;
      }
    }

    if (el.countdown.textContent !== label) el.countdown.textContent = label;
    el.countdown.classList.toggle('is-hot', hot);
  }

  function renderMeta() {
    if (!state) return;

    const lastMs = state.lastCheckedAt;
    let lastLabel = '--';
    if (lastMs) {
      const age = formatAge(lastMs);
      lastLabel = `${formatClock(fmtJstClock, lastMs)} JST · 本地 ${formatClock(
        fmtLocalClock,
        lastMs
      )}${age ? ` · ${age}` : ''}`;
    }
    if (el.lastChecked.textContent !== lastLabel) el.lastChecked.textContent = lastLabel;
    if (el.lastChecked && lastMs) {
      el.lastChecked.title = `${formatClock(fmtJstDate, lastMs)} (${weekdayJp(lastMs)}) JST ` +
        `${formatClock(fmtJstClock, lastMs)}`;
    }

    const latency = state.monitor.lastLatencyMs;
    const latencyLabel = latency > 0 ? `${Math.round(latency)} ms` : '--';
    if (el.latency.textContent !== latencyLabel) el.latency.textContent = latencyLabel;

    const budget = state.monitor.budget;
    const budgetLabel = budget.capacity > 0 ? `${budget.tokens}/${budget.capacity}` : '--';
    if (el.budget.textContent !== budgetLabel) el.budget.textContent = budgetLabel;
    if (el.budget) {
      el.budget.title = budget.refillEverySec > 0
        ? `每 ${budget.refillEverySec} 秒补充 1 个查询额度`
        : '接口查询额度';
    }
  }

  function renderFooter() {
    if (!el.updatedAt) return;
    const ms = (state && (state.updatedAt || state.lastCheckedAt)) || null;
    if (!ms) {
      el.updatedAt.textContent = '--';
      return;
    }
    el.updatedAt.textContent =
      `${formatClock(fmtJstDate, ms)} ${formatClock(fmtJstClock, ms)} JST · ` +
      `本地 ${formatClock(fmtLocalDate, ms)} ${formatClock(fmtLocalClock, ms)}`;
  }

  /* ---- 7.2 banners ---- */

  const SIM_BANNER_TEXT =
    '当前显示为【模拟补货测试】状态，点击「立即刷新」或等待下次轮询即可恢复真实库存数据。';

  function renderBanners() {
    if (!el.bannerHost) return;
    if (!state) {
      el.bannerHost.innerHTML = '';
      return;
    }

    const blocks = [];
    const cooldownMs = cooldownRemaining();

    if (state.isSimulated) {
      blocks.push(`
        <div class="banner banner--sim" role="status">
          <span class="banner-icon" aria-hidden="true">SIM</span>
          <div class="banner-body">
            <div class="banner-title">模拟补货测试进行中</div>
            <p class="banner-text">${esc(SIM_BANNER_TEXT)}</p>
          </div>
        </div>`);
    }

    if (cooldownMs > 0) {
      const level = state.monitor.cooldownLevel
        ? ` · 冷却等级 <span class="mono">Lv.${esc(state.monitor.cooldownLevel)}</span>`
        : '';
      blocks.push(`
        <div class="banner banner--warn" role="status">
          <span class="banner-icon" aria-hidden="true">!</span>
          <div class="banner-body">
            <div class="banner-title">Apple 接口限流冷却中</div>
            <p class="banner-text">
              为避免请求过于频繁，监控已进入保护性冷却，<span id="cooldownCountdown" class="mono">${esc(
                formatDuration(cooldownMs)
              )}</span> 后自动恢复查询${level}。
            </p>
          </div>
        </div>`);
    }

    if (state.monitor.lastError) {
      blocks.push(`
        <div class="banner banner--danger" role="alert">
          <span class="banner-icon" aria-hidden="true">✕</span>
          <div class="banner-body">
            <div class="banner-title">最近一次查询异常</div>
            <p class="banner-text">${esc(state.monitor.lastError)}<br>监控将按计划自动重试，也可点击「立即刷新」手动重试。</p>
          </div>
        </div>`);
    }

    const html = blocks.join('');
    if (el.bannerHost.innerHTML !== html) el.bannerHost.innerHTML = html;
  }

  function updateCooldownBanner() {
    const node = document.getElementById('cooldownCountdown');
    if (!node) return;
    const remaining = cooldownRemaining();
    if (remaining <= 0) {
      renderBanners();
      renderMonitorBadge();
      return;
    }
    const label = formatDuration(remaining);
    if (node.textContent !== label) node.textContent = label;
  }

  /* ---- 7.3 model hero cards ---- */

  function watchedModels() {
    return state ? state.models : [];
  }

  function currentWatchedParts() {
    if (!state) return [];
    const fromSettings = Array.isArray(state.settings.watchedParts)
      ? state.settings.watchedParts
      : [];
    if (fromSettings.length) return fromSettings;
    return state.models.map((model) => model.partNumber);
  }

  function renderModels() {
    if (!el.modelGrid) return;

    const models = watchedModels();
    const watchedCount = currentWatchedParts().length;

    if (el.watchedCountBadge) {
      const total = state && state.catalog.length ? state.catalog.length : 40;
      el.watchedCountBadge.textContent = `已选 ${watchedCount} / ${total}`;
    }
    if (el.watchedChip) {
      el.watchedChip.textContent = state
        ? `已选 ${watchedCount} 款 · 点击「🎛️ 选择监控机型」修改`
        : '等待数据…';
    }

    if (!state) {
      el.modelGrid.className = 'model-grid';
      el.modelGrid.innerHTML = '<div class="skeleton-card skeleton-card--hero"></div>'.repeat(2);
      return;
    }

    el.modelGrid.setAttribute('aria-busy', 'false');
    el.modelGrid.className = models.length > 4 ? 'model-grid model-grid--compact' : 'model-grid';

    if (!models.length) {
      el.modelGrid.innerHTML =
        '<p class="empty-state">尚未勾选任何机型，请点击「🎛️ 选择监控机型」至少选择 1 款。</p>';
      return;
    }

    el.modelGrid.innerHTML = models.map(modelCardHtml).join('');
  }

  function modelCardHtml(model) {
    const hot = model.inStockCount > 0;
    const count = Math.max(0, model.inStockCount);
    const total = Math.max(0, model.storeCount);
    const availabilityLabel = hot ? '关东门店有现货！' : '关东门店有货';
    const availabilityClass = hot ? 'availability availability--hot' : 'availability';
    const buyClass = hot ? 'btn-buy btn-buy--urgent' : 'btn-buy';
    const cardClass = ['model-card', `model-card--${model.colorKey}`, hot ? 'is-hot' : '']
      .filter(Boolean)
      .join(' ');
    const priceLabel = model.price || (model.priceJpy ? `¥${model.priceJpy.toLocaleString('en-US')}` : '');
    const buyHref = safeUrl(model.buyUrl, '');

    return `
      <article class="${cardClass}" data-part="${esc(model.partNumber)}"
               style="--card-accent: ${safeHex(model.colorHex)}">
        <div class="model-top">
          <span class="orb orb--hex" style="--swatch-hex: ${safeHex(model.colorHex)}" aria-hidden="true"></span>
          <div class="model-titles">
            <div class="model-eyebrow">${esc(model.seriesLabel)}${
              model.screenSize ? ` · ${esc(model.screenSize)}` : ''
            }<span class="eyebrow-sim"> · SIM フリー</span></div>
            <h3 class="model-name">${esc(model.seriesLabel)} ${esc(model.capacity)}
              <span class="model-color-cn">${esc(model.colorCn)}</span></h3>
            <div class="model-jp">${esc(model.colorJp)} · ${esc(model.colorEn)}</div>
            <div class="model-sku">${esc(model.sku)}</div>
          </div>
          <div class="model-price">${esc(priceLabel)}<span>${esc(model.priceNote)}</span></div>
        </div>

        <div class="${availabilityClass}" role="status">
          <span class="avail-count">${esc(count)}</span>
          <span class="avail-denom">/ ${esc(total)}</span>
          <span class="avail-label">${esc(availabilityLabel)}</span>
        </div>

        <div class="model-eta">
          <span class="eta-label">官网邮寄预计</span>
          <span class="eta-value">${esc(model.onlineEta)}</span>
        </div>

        <div class="model-actions">
          ${
            buyHref
              ? `<a class="${buyClass}" href="${esc(buyHref)}" target="_blank" rel="noopener noreferrer">
            前往 Apple 日本官网购买 <span aria-hidden="true">↗</span>
          </a>`
              : '<span class="btn-buy btn-buy--off" aria-disabled="true">暂无官方购买链接</span>'
          }
        </div>
      </article>`;
  }

  /* ---- 7.4 store grid + dynamic filter bar ---- */

  /**
   * Filter pills are derived from what is actually watched:
   *  - >1 series watched     → one pill per watched series
   *  - single series & <=6   → capacity pills, or colour pills when a single
   *                            capacity is watched (Duo 512GB 白/蓝 case)
   */
  function filterOptions() {
    const models = watchedModels();
    const watchedCount = currentWatchedParts().length;
    const options = [{ id: 'all', label: `全部已选 (${watchedCount})` }];
    if (!models.length) {
      options.push({ id: 'in_stock', label: '仅看有货门店' });
      return options;
    }

    const seriesSeen = [];
    const capacitySeen = [];
    const colorSeen = [];
    models.forEach((model) => {
      if (!seriesSeen.some((s) => s.key === model.series)) {
        seriesSeen.push({ key: model.series, label: model.seriesLabel });
      }
      if (!capacitySeen.includes(model.capacity)) capacitySeen.push(model.capacity);
      if (!colorSeen.some((c) => c.key === model.colorKey)) {
        colorSeen.push({ key: model.colorKey, label: model.colorCn });
      }
    });

    const compact = models.length <= 6;
    if (seriesSeen.length > 1) {
      seriesSeen.forEach((series) => {
        options.push({ id: `series:${series.key}`, label: series.label });
      });
    } else if (compact) {
      const sortedCapacities = capacitySeen
        .slice()
        .sort((a, b) => capacityRank(a) - capacityRank(b));
      if (sortedCapacities.length > 1) {
        sortedCapacities.forEach((capacity) => {
          options.push({ id: `cap:${capacity}`, label: `仅看 ${capacity}` });
        });
      } else if (colorSeen.length > 1 && colorSeen.length <= 6) {
        colorSeen
          .slice()
          .sort((a, b) => colorRank(a.key) - colorRank(b.key))
          .forEach((color) => {
            options.push({
              id: `color:${color.key}`,
              label: `仅看 ${color.label}`,
              colorHex: safeHex((COLOR_BY_KEY[color.key] || {}).hex),
              colorKey: color.key,
            });
          });
      }
    }

    options.push({ id: 'in_stock', label: '仅看有货门店' });
    return options;
  }

  function filterPillHtml(option) {
    const active = option.id === activeFilter;
    const swatch = option.colorHex
      ? `<span class="pill-swatch" style="--swatch-hex: ${safeHex(option.colorHex)}" aria-hidden="true"></span>`
      : '';
    return `<button class="pill${swatch ? ' pill--swatch' : ''}${active ? ' is-active' : ''}" type="button"
      data-filter="${esc(option.id)}" aria-pressed="${active ? 'true' : 'false'}">${swatch}${esc(
        option.label
      )}</button>`;
  }

  function renderFilterBar() {
    if (!el.filterBar) return;
    const options = filterOptions();
    if (!options.some((option) => option.id === activeFilter)) activeFilter = 'all';

    const signature = options.map((option) => `${option.id}=${option.label}`).join('|');
    if (signature !== filterSignature) {
      filterSignature = signature;
      el.filterBar.innerHTML = options.map(filterPillHtml).join('');
      return;
    }

    // Same option set: only refresh the active state to avoid re-flashing pills.
    Array.from(el.filterBar.querySelectorAll('.pill')).forEach((node) => {
      const isActive = node.dataset.filter === activeFilter;
      node.classList.toggle('is-active', isActive);
      node.setAttribute('aria-pressed', String(isActive));
    });
  }

  function partMatchesFilter(part) {
    if (activeFilter === 'all') return true;
    if (activeFilter === 'in_stock') return part.status === 'in_stock';
    const separator = activeFilter.indexOf(':');
    if (separator === -1) return true;
    const kind = activeFilter.slice(0, separator);
    const value = activeFilter.slice(separator + 1);
    if (kind === 'series') return part.series === value;
    if (kind === 'cap') return String(part.capacity).toUpperCase() === value.toUpperCase();
    if (kind === 'color') return part.colorKey === value;
    return true;
  }

  function visibleStores() {
    if (!state) return [];

    return state.stores
      .map((store) => {
        const parts = store.parts.filter(partMatchesFilter);
        return Object.assign({}, store, { visibleParts: parts });
      })
      .filter((store) => store.visibleParts.length > 0);
  }

  function renderStores() {
    if (!el.storeGrid) return;

    if (!state) {
      el.storeGrid.innerHTML = '<div class="skeleton-card"></div>'.repeat(6);
      return;
    }

    el.storeGrid.setAttribute('aria-busy', 'false');
    const stores = visibleStores();
    el.storeGrid.innerHTML = stores.map(storeCardHtml).join('');

    if (el.storeEmpty) {
      const isEmpty = stores.length === 0;
      el.storeEmpty.hidden = !isEmpty;
      if (isEmpty && state.stores.length > 0) {
        el.storeEmpty.textContent =
          activeFilter === 'in_stock'
            ? '当前没有门店显示有现货，可切换回「全部已选」查看完整状态。'
            : '当前筛选条件下没有符合条件的门店。';
      }
    }
  }

  function storeCardHtml(store) {
    // Non-Tokyo Kanto stores (e.g. Apple 川崎 in 神奈川県) are prefixed with
    // their prefecture so the region is unambiguous on the card.
    let district = store.district;
    if (store.state && store.state !== '東京都') {
      if (district && !district.startsWith(store.state)) {
        district = `${store.state}${district}`;
      } else if (!district && !String(store.address || '').startsWith(store.state)) {
        district = store.state;
      }
    }
    const location = [district, store.address].filter(Boolean).join(' · ');
    const partsHtml = store.visibleParts.map((part) => skuRowHtml(part, store)).join('');
    const liveBadge = store.hasStock
      ? '<span class="store-live"><span class="dot" aria-hidden="true"></span>有货</span>'
      : '';

    const storeLink = store.storeUrl
      ? `<a class="store-link" href="${esc(store.storeUrl)}" target="_blank" rel="noopener noreferrer">门店信息 ↗</a>`
      : '';

    return `
      <article class="store-card${store.hasStock ? ' has-stock' : ''}" data-store="${esc(store.storeNumber)}">
        <header class="store-head">
          <div class="store-head-top">
            <div class="store-name">
              <h3>${esc(store.displayName)}</h3>
              ${store.storeNumber ? `<span class="store-no">${esc(store.storeNumber)}</span>` : ''}
            </div>
            ${liveBadge}
          </div>
          ${location ? `<p class="store-sub">${esc(location)}</p>` : ''}
          <div class="store-meta">
            ${store.hours ? `<span class="hours"><span aria-hidden="true">🕙</span>${esc(store.hours)}</span>` : ''}
            ${storeLink}
          </div>
        </header>
        <div class="sku-rows">${partsHtml}</div>
      </article>`;
  }

  function skuRowHtml(part) {
    const meta = STATUS_META[part.status] || STATUS_META.unknown;
    const model = findModel(part.partNumber);
    const buyUrl = part.status === 'in_stock' ? safeUrl(model && model.buyUrl, '') : '';

    let detail = part.quote;
    if ((part.status === 'pending' || part.status === 'unknown') && !detail) {
      detail = part.pickupDisplay || STATUS_QUOTE[part.status] || '';
    }
    if (!detail) detail = STATUS_QUOTE[part.status] || '';

    const buyLink =
      meta.buy && buyUrl
        ? `<a class="sku-buy" href="${esc(buyUrl)}" target="_blank" rel="noopener noreferrer">立即抢购 <span aria-hidden="true">↗</span></a>`
        : '';

    return `
      <div class="sku-row sku-row--${esc(part.status)}">
        <span class="sku-swatch sku-swatch--hex" style="--swatch-hex: ${safeHex(
          part.colorHex
        )}" aria-hidden="true"></span>
        <div class="sku-info">
          <div class="sku-title">
            <span class="sku-name">${esc(part.capacity)} ${esc(part.colorCn)}</span>
            <span class="sku-series">${esc(part.seriesLabel)}</span>
            <span class="sku-part">(${esc(part.partNumber)})</span>
            <span class="status-pill status-pill--${esc(meta.cls)}">${esc(meta.label)}</span>
          </div>
          ${detail ? `<p class="sku-quote"><span class="quote-jp">${esc(detail)}</span></p>` : ''}
          ${buyLink}
        </div>
      </div>`;
  }

  /* ---- 7.5 event log ---- */

  function renderEvents() {
    if (!el.eventList) return;

    const events = state ? state.events : [];
    if (el.eventCount) el.eventCount.textContent = `${events.length} 条`;

    if (!events.length) {
      el.eventList.innerHTML = '';
      if (el.eventEmpty) {
        el.eventEmpty.hidden = false;
        el.eventEmpty.textContent = state ? '暂无记录，等待下一次查询…' : '暂无记录，正在等待首次查询…';
      }
      return;
    }

    if (el.eventEmpty) el.eventEmpty.hidden = true;

    const scrollTop = el.eventList.scrollTop;
    el.eventList.innerHTML = events.map(eventItemHtml).join('');
    el.eventList.scrollTop = scrollTop;
  }

  function eventItemHtml(event) {
    const meta = EVENT_META[event.type] || EVENT_META.check;
    const jstTime = formatClock(fmtJstClock, event.at);
    const jstDate = formatClock(fmtJstDate, event.at);
    const localTime = formatClock(fmtLocalClock, event.at);
    const weekday = weekdayJp(event.at);

    return `
      <li class="event-item event-item--${esc(meta.modifier)}">
        <div class="event-time">
          <span class="event-clock">${esc(jstTime)}</span>
          <span class="event-zone">JST${weekday ? ` · ${esc(weekday)}` : ''}</span>
          <span class="event-date">${esc(jstDate)}</span>
          <span class="event-local">本地 ${esc(localTime)}</span>
        </div>
        <div class="event-body">
          <span class="event-badge event-badge--${esc(meta.modifier)}">${esc(meta.label)}</span>
          <p class="event-msg">${esc(event.message)}</p>
        </div>
      </li>`;
  }

  /* ---- 7.6 settings / controls sync ---- */

  function syncControls() {
    if (!state) return;

    // interval selector
    if (el.intervalSelect && document.activeElement !== el.intervalSelect) {
      const wanted = String(state.monitor.intervalSec);
      const has = Array.from(el.intervalSelect.options).some((opt) => opt.value === wanted);
      if (has) {
        el.intervalSelect.value = wanted;
      } else if (el.intervalSelect.value !== wanted) {
        const option = document.createElement('option');
        option.value = wanted;
        option.textContent = `${wanted}秒 (自定义)`;
        el.intervalSelect.appendChild(option);
        el.intervalSelect.value = wanted;
      }
    }

    // pause / resume button (skip while a settings request is in flight)
    if (el.toggleMonitorBtn && el.toggleMonitorBtn.getAttribute('aria-busy') !== 'true') {
      const labelNode = el.toggleMonitorBtn.querySelector('.btn-label');
      const iconNode = el.toggleMonitorBtn.querySelector('.btn-icon');
      const wantLabel = state.monitor.enabled ? '暂停' : '继续';
      if (labelNode && labelNode.textContent !== wantLabel) labelNode.textContent = wantLabel;
      if (iconNode && iconNode.textContent !== (state.monitor.enabled ? '❙❙' : '▶')) {
        iconNode.textContent = state.monitor.enabled ? '❙❙' : '▶';
      }
      el.toggleMonitorBtn.setAttribute('aria-pressed', String(!state.monitor.enabled));
    }

    // mac notification toggle
    if (el.macToggle && document.activeElement !== el.macToggle) {
      el.macToggle.checked = !!state.settings.macNotify;
    }

    // webhook input
    if (el.webhookUrl && document.activeElement !== el.webhookUrl) {
      const wanted = state.settings.webhookUrl || '';
      if (el.webhookUrl.value !== wanted) el.webhookUrl.value = wanted;
    }

    // refresh button busy state
    if (el.refreshBtn && !busy.refresh) {
      el.refreshBtn.disabled = false;
      el.refreshBtn.removeAttribute('aria-busy');
      el.refreshBtn.classList.remove('is-loading');
      const labelNode = el.refreshBtn.querySelector('.btn-label');
      if (labelNode && labelNode.textContent !== '立即刷新') labelNode.textContent = '立即刷新';
      const iconNode = el.refreshBtn.querySelector('.btn-icon');
      if (iconNode && iconNode.textContent !== '⟳') iconNode.textContent = '⟳';
    }
  }

  function renderNotifyPermission() {
    if (!el.notifyPerm) return;
    el.notifyPerm.classList.remove('is-granted', 'is-denied');

    if (!('Notification' in window)) {
      el.notifyPerm.textContent = '浏览器不支持';
      el.notifyPerm.classList.add('is-denied');
      return;
    }

    const permission = window.Notification.permission;
    if (permission === 'granted') {
      el.notifyPerm.textContent = '已授权';
      el.notifyPerm.classList.add('is-granted');
    } else if (permission === 'denied') {
      el.notifyPerm.textContent = '已拒绝';
      el.notifyPerm.classList.add('is-denied');
    } else {
      el.notifyPerm.textContent = '未授权';
    }
  }

  /** Shared top-nav badge: real restock count, or a simulated preview hint. */
  function renderHistoryNav() {
    const node = el.historyNavCount;
    if (!node) return;
    const summary =
      (state && state.historySummary) || { totalReal: 0, totalSimulated: 0, activeInStock: 0 };
    let label = '';
    if (summary.totalReal > 0) label = String(summary.totalReal);
    else if (summary.totalSimulated > 0) label = `模拟 ${summary.totalSimulated}`;

    node.classList.toggle('nav-count--sim', summary.totalReal === 0);
    node.title =
      summary.totalReal > 0
        ? `已捕获 ${summary.totalReal} 条真实补货记录`
        : summary.totalSimulated > 0
          ? `暂无真实记录，仅 ${summary.totalSimulated} 条模拟测试记录`
          : '暂无补货记录';

    if (!label) {
      node.hidden = true;
      node.textContent = '0';
      return;
    }
    node.hidden = false;
    node.textContent = label;
  }

  /* ---- 7.7 model picker (选择监控机型) ---- */

  function pickerSeriesList() {
    return (state && state.seriesCatalog) || SERIES_CATALOG;
  }

  function pickerCatalog() {
    return (state && state.catalog) || [];
  }

  function pickerSeriesOptions() {
    const catalog = pickerCatalog();
    const seriesList = pickerSeriesList();
    const options = [{ key: 'all', label: '全部系列', total: catalog.length }];
    seriesList.forEach((series) => {
      const total = catalog.filter((entry) => entry.series === series.key).length;
      if (total === 0 && catalog.length) return;
      options.push({ key: series.key, label: series.label, total });
    });
    return options;
  }

  function pickerSelectedCountFor(option) {
    const catalog = pickerCatalog();
    if (option.key === 'all') return pickerDraft.size;
    let count = 0;
    catalog.forEach((entry) => {
      if (entry.series === option.key && pickerDraft.has(entry.partNumber)) count += 1;
    });
    return count;
  }

  function pickerVisibleEntries() {
    return pickerCatalog().filter((entry) => {
      if (pickerSeries !== 'all' && entry.series !== pickerSeries) return false;
      if (pickerCapacity !== 'all' && String(entry.capacity).toUpperCase() !== pickerCapacity) return false;
      return true;
    });
  }

  function pickerCapacities() {
    const catalog = pickerCatalog().filter(
      (entry) => pickerSeries === 'all' || entry.series === pickerSeries
    );
    return CAPACITIES.filter((capacity) =>
      catalog.some((entry) => String(entry.capacity).toUpperCase() === capacity)
    );
  }

  function renderPickerTabs() {
    if (!el.pickerSeriesTabs) return;
    el.pickerSeriesTabs.innerHTML = pickerSeriesOptions()
      .map((option) => {
        const active = option.key === pickerSeries;
        const selected = pickerSelectedCountFor(option);
        return `
          <button class="picker-tab${active ? ' is-active' : ''}" type="button"
                  aria-pressed="${active ? 'true' : 'false'}" data-series="${esc(option.key)}">
            <span class="picker-tab-label">${esc(option.label)}</span>
            <span class="picker-tab-total">(${option.total})</span>
            <span class="picker-tab-selected${selected ? ' is-on' : ''}">已选 ${selected}</span>
          </button>`;
      })
      .join('');
  }

  function renderPickerCapacityFilters() {
    if (!el.pickerCapacityFilters) return;
    const capacities = pickerCapacities();
    const options = [{ value: 'all', label: '全部容量' }].concat(
      capacities.map((capacity) => ({ value: capacity, label: capacity }))
    );
    el.pickerCapacityFilters.innerHTML = options
      .map((option) => {
        const active = option.value === pickerCapacity;
        return `<button class="pill${active ? ' is-active' : ''}" type="button"
          data-capacity="${esc(option.value)}" aria-pressed="${active ? 'true' : 'false'}">${esc(
            option.label
          )}</button>`;
      })
      .join('');
  }

  function pickerCardHtml(entry) {
    const checked = pickerDraft.has(entry.partNumber);
    const palette = COLOR_BY_KEY[entry.colorKey] || COLOR_PALETTE[0];
    return `
      <label class="picker-card${checked ? ' is-selected' : ''}">
        <input class="picker-check" type="checkbox" data-part="${esc(entry.partNumber)}"
               value="${esc(entry.partNumber)}"${checked ? ' checked' : ''} />
        <span class="orb orb--hex orb--picker" style="--swatch-hex: ${safeHex(
          entry.colorHex,
          palette.hex
        )}" aria-hidden="true"></span>
        <span class="picker-card-copy">
          <span class="picker-card-color">${esc(entry.colorCn)}<em>${esc(entry.colorJp)}</em></span>
          <span class="picker-card-meta">
            <span class="picker-card-price">${esc(entry.priceFormatted || '—')}</span>
            <span class="picker-card-part mono">${esc(entry.partNumber)}</span>
          </span>
        </span>
        <span class="picker-card-tick" aria-hidden="true">✓</span>
      </label>`;
  }

  function renderPickerBody() {
    if (!el.pickerBody) return;
    const catalog = pickerCatalog();
    if (!catalog.length) {
      el.pickerBody.innerHTML =
        '<p class="picker-placeholder">尚未获取机型目录，请等待监控服务返回 /api/state。</p>';
      return;
    }

    const entries = pickerVisibleEntries();
    if (!entries.length) {
      el.pickerBody.innerHTML = '<p class="picker-placeholder">当前筛选条件下没有机型。</p>';
      return;
    }

    const seriesList = pickerSeriesList().filter(
      (series) => pickerSeries === 'all' || series.key === pickerSeries
    );
    const blocks = [];

    seriesList.forEach((series) => {
      const seriesEntries = entries.filter((entry) => entry.series === series.key);
      if (!seriesEntries.length) return;
      const seriesSelected = seriesEntries.filter((entry) => pickerDraft.has(entry.partNumber)).length;

      const capacityRows = CAPACITIES.map((capacity) => {
        const rowEntries = seriesEntries.filter(
          (entry) => String(entry.capacity).toUpperCase() === capacity
        );
        if (!rowEntries.length) return '';
        const rowSelected = rowEntries.filter((entry) => pickerDraft.has(entry.partNumber)).length;
        return `
          <div class="picker-cap-row" data-capacity="${esc(capacity)}">
            <div class="picker-cap-head">
              <span class="picker-cap-label">${esc(capacity)}</span>
              <span class="picker-cap-count">${rowSelected}/${rowEntries.length}</span>
            </div>
            <div class="picker-cards">${rowEntries.map(pickerCardHtml).join('')}</div>
          </div>`;
      }).join('');

      blocks.push(`
        <section class="picker-series" data-series="${esc(series.key)}" aria-label="${esc(series.label)}">
          <header class="picker-series-head">
            <h3 class="picker-series-title">${esc(series.label)}${
              series.screenSize ? `<span class="picker-series-screen"> · ${esc(series.screenSize)}</span>` : ''
            }</h3>
            <span class="picker-series-count">已选 ${seriesSelected}/${seriesEntries.length}</span>
          </header>
          ${capacityRows}
        </section>`);
    });

    el.pickerBody.innerHTML = blocks.join('');
  }

  /**
   * Fingerprint of everything the picker body renders from: the SKU catalog
   * plus the active series/capacity filters. `renderPicker()` only rebuilds the
   * body when this changes so SSE pushes cannot steal focus or reset scroll.
   */
  function pickerBodyRenderKey() {
    const skus = pickerCatalog()
      .map((entry) => `${entry.partNumber}:${entry.capacity}:${entry.colorKey}`)
      .join('|');
    return `${pickerSeries}|${pickerCapacity}|${skus}`;
  }

  /**
   * Refresh only the `已选 n/m` badges inside the already-rendered picker body.
   * Used on checkbox toggles / SSE pushes so scroll position and focus survive.
   */
  function updatePickerCounts() {
    if (!el.pickerBody) return;
    const sections = el.pickerBody.querySelectorAll('.picker-series');
    if (!sections.length) return;

    const entries = pickerVisibleEntries();
    const selectedIn = (list) =>
      list.filter((entry) => pickerDraft.has(entry.partNumber)).length;

    Array.from(sections).forEach((section) => {
      const seriesKey = section.getAttribute('data-series');
      if (!seriesKey) return;
      const seriesEntries = entries.filter((entry) => entry.series === seriesKey);
      if (!seriesEntries.length) return;

      const seriesBadge = section.querySelector('.picker-series-count');
      if (seriesBadge) {
        seriesBadge.textContent = `已选 ${selectedIn(seriesEntries)}/${seriesEntries.length}`;
      }

      Array.from(section.querySelectorAll('.picker-cap-row')).forEach((row) => {
        const capacity = String(row.getAttribute('data-capacity') || '').toUpperCase();
        const rowEntries = seriesEntries.filter(
          (entry) => String(entry.capacity).toUpperCase() === capacity
        );
        if (!rowEntries.length) return;
        const rowBadge = row.querySelector('.picker-cap-count');
        if (rowBadge) {
          rowBadge.textContent = `${selectedIn(rowEntries)}/${rowEntries.length}`;
        }
      });
    });
  }

  function pickerBatches(count) {
    return Math.max(1, Math.ceil(count / AGGREGATE_LIMIT));
  }

  function renderPickerSummary() {
    if (!el.pickerSummary || !el.pickerBudget) return;
    const selected = pickerDraft.size;
    const total = pickerCatalog().length || 40;

    el.pickerSummary.textContent = `已选 ${selected} / ${total} 款`;
    el.pickerBudget.classList.remove('is-ok', 'is-warn', 'is-error');

    if (selected === 0) {
      el.pickerBudget.textContent = '请至少勾选 1 款要监控的机型';
      el.pickerBudget.classList.add('is-error');
    } else if (selected <= AGGREGATE_LIMIT) {
      el.pickerBudget.textContent = `已选 ${selected} 款 · 每轮仅消耗 1 次官方请求（单次聚合上限 ${AGGREGATE_LIMIT} 款）`;
      el.pickerBudget.classList.add('is-ok');
    } else {
      const batches = pickerBatches(selected);
      el.pickerBudget.textContent = `已选 ${selected} 款 · 每轮需分 ${batches} 批请求（建议轮询间隔设为 120 秒以防 541 限流）`;
      el.pickerBudget.classList.add('is-warn');
    }

    if (el.pickerSaveBtn) {
      const disabled = busy.savePicker || selected === 0;
      el.pickerSaveBtn.disabled = disabled;
      el.pickerSaveBtn.title = selected === 0 ? '请至少勾选 1 款机型' : `保存 ${selected} 款监控机型`;
    }
  }

  function renderPicker() {
    if (!pickerOpen) return;
    const catalog = pickerCatalog();
    // Drop draft keys that are no longer part of the catalog.
    if (catalog.length) {
      const valid = new Set(catalog.map((entry) => entry.partNumber));
      Array.from(pickerDraft).forEach((part) => {
        if (!valid.has(part)) pickerDraft.delete(part);
      });
    }
    const seriesKeys = pickerSeriesOptions().map((option) => option.key);
    if (!seriesKeys.includes(pickerSeries)) pickerSeries = 'all';
    const capacities = pickerCapacities();
    if (pickerCapacity !== 'all' && !capacities.includes(pickerCapacity)) pickerCapacity = 'all';

    renderPickerTabs();
    renderPickerCapacityFilters();
    // SSE pushes call `renderAll()` constantly; rebuilding the body would wipe
    // checkbox focus and scroll. Only rebuild when the SKU list itself changed.
    const renderKey = pickerBodyRenderKey();
    if (renderKey !== pickerBodySignature) {
      renderPickerBody();
      pickerBodySignature = renderKey;
    } else {
      updatePickerCounts();
    }
    renderPickerSummary();
  }

  function openPicker() {
    if (!state) {
      notify('尚未连接到监控服务，请稍后再试。', 'warn');
      return;
    }
    pickerDraft = new Set(currentWatchedParts());
    pickerSeries = 'all';
    pickerCapacity = 'all';
    pickerOpen = true;
    pickerLastFocus = document.activeElement;
    pickerBodySignature = null;
    if (el.pickerModal) el.pickerModal.hidden = false;
    document.body.classList.add('modal-open');
    renderPicker();
    if (el.pickerCloseBtn) el.pickerCloseBtn.focus();
  }

  function closePicker() {
    if (!pickerOpen) return;
    pickerOpen = false;
    if (el.pickerModal) el.pickerModal.hidden = true;
    document.body.classList.remove('modal-open');
    if (pickerLastFocus && typeof pickerLastFocus.focus === 'function') {
      try {
        pickerLastFocus.focus();
      } catch (err) {
        /* noop */
      }
    }
    pickerLastFocus = null;
  }

  function setDraftForVisible(add) {
    const entries = pickerVisibleEntries();
    entries.forEach((entry) => {
      if (add) pickerDraft.add(entry.partNumber);
      else pickerDraft.delete(entry.partNumber);
    });
    renderPickerTabs();
    renderPickerBody();
    pickerBodySignature = pickerBodyRenderKey();
    renderPickerSummary();
  }

  function applyDuo512Default() {
    const defaults = pickerCatalog().filter(
      (entry) => entry.series === 'iphone-duo' && String(entry.capacity).toUpperCase() === '512GB'
    );
    pickerDraft = new Set(defaults.map((entry) => entry.partNumber));
    renderPickerTabs();
    renderPickerBody();
    pickerBodySignature = pickerBodyRenderKey();
    renderPickerSummary();
  }

  function handlePickerChange(input) {
    if (!input) return;
    const part = partKey(input.value);
    if (!part) return;
    if (input.checked) pickerDraft.add(part);
    else pickerDraft.delete(part);
    const card = input.closest('.picker-card');
    if (card) card.classList.toggle('is-selected', input.checked);
    renderPickerTabs();
    // Update the series/capacity counters in place — a full body re-render here
    // would reset scroll position and blur the checkbox the user just clicked.
    updatePickerCounts();
    renderPickerSummary();
  }

  async function handleSavePicker() {
    if (busy.savePicker) return;
    const parts = Array.from(pickerDraft);
    if (!parts.length) {
      notify('请至少勾选 1 款要监控的机型。', 'warn', '未选择机型');
      return;
    }

    busy.savePicker = true;
    setButtonBusy(el.pickerSaveBtn, true, '保存中…');
    try {
      const data = await postJSON(API.settings, { watchedParts: parts });
      const snapshot = unwrapState(data);
      if (data && data.ok === false) {
        notify(text(data.message, '监控机型保存失败。'), 'warn', '保存失败');
        await fetchState();
        return;
      }
      if (snapshot) applyState(snapshot);
      else await fetchState();
      closePicker();
      notify(`监控机型已更新：当前监控 ${parts.length} 款。`, 'success', '保存成功');
    } catch (err) {
      notify(`保存监控机型失败：${err.message}`, 'error', '保存失败');
      await fetchState();
    } finally {
      busy.savePicker = false;
      setButtonBusy(el.pickerSaveBtn, false);
      renderPickerSummary();
    }
  }

  function trapPickerFocus(event) {
    if (!el.pickerModal) return;
    const focusables = el.pickerModal.querySelectorAll(
      'button:not([disabled]), input:not([disabled]), [href], select, textarea, [tabindex]:not([tabindex="-1"])'
    );
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function renderAll() {
    renderSseBadge();
    renderMonitorBadge();
    updateCountdown();
    renderMeta();
    renderBanners();
    renderModels();
    renderFilterBar();
    renderStores();
    renderEvents();
    syncControls();
    renderFooter();
    renderHistoryNav();
    renderPicker();
  }

  /* =====================================================================
   * 8. 1-second local UI ticker
   * ===================================================================== */

  function tick() {
    updateCountdown();
    renderMonitorBadge();
    updateCooldownBanner();
    renderMeta();
  }

  function startTicker() {
    if (tickTimer) clearInterval(tickTimer);
    tickTimer = setInterval(tick, 1000);
  }

  /* =====================================================================
   * 9. Networking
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
        (data && (data.error || data.message || data.detail)) || `HTTP ${res.status} ${res.statusText}`;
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

  function isStatePayload(data) {
    return !!data && typeof data === 'object' && (Array.isArray(data.stores) || Array.isArray(data.models));
  }

  /** API responses may wrap the snapshot as `{ ok, state }`. */
  function unwrapState(data) {
    if (!data || typeof data !== 'object') return null;
    if (isStatePayload(data)) return data;
    if (isStatePayload(data.state)) return data.state;
    return null;
  }

  async function fetchState() {
    try {
      const data = await requestJSON(API.state, {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      });
      const snapshot = unwrapState(data);
      if (snapshot) applyState(snapshot);
    } catch (err) {
      if (!state) renderLoadFailure(err);
    }
  }

  function renderLoadFailure(err) {
    const message = `无法连接监控服务：${err && err.message ? err.message : '未知错误'}`;
    if (el.modelGrid) {
      el.modelGrid.innerHTML = `<p class="empty-state">${esc(message)}</p>`;
      el.modelGrid.setAttribute('aria-busy', 'false');
    }
    if (el.storeGrid) {
      el.storeGrid.innerHTML = `<p class="empty-state">${esc(message)}</p>`;
      el.storeGrid.setAttribute('aria-busy', 'false');
    }
  }

  function applyState(raw) {
    if (!raw || typeof raw !== 'object') return;
    state = normalizeState(raw);
    renderAll();
  }

  /* =====================================================================
   * 10. SSE stream with manual backoff reconnect
   * ===================================================================== */

  function setSsePhase(phase) {
    ssePhase = phase;
    renderSseBadge();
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
    setSsePhase('retry');
    retryCount = Math.min(retryCount + 1, 8);
    const delay = Math.min(15000, Math.round(1200 * Math.pow(1.6, retryCount - 1)));
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = null;
      fetchState();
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
      scheduleReconnect();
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
      if (!payload) return;
      retryCount = 0;
      setSsePhase('live');
      applyState(payload);
    });

    source.addEventListener('restock', (event) => {
      if (es !== source) return;
      const payload = parseJSON(event.data);
      if (!payload) return;
      setSsePhase('live');
      handleRestock(payload);
    });

    source.addEventListener('error', () => {
      if (es !== source) return;
      scheduleReconnect();
    });
  }

  /* =====================================================================
   * 11. Alerts — Web Audio chime, desktop notification, toast
   * ===================================================================== */

  let audioCtx = null;

  function getAudioContext() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!audioCtx) {
      try {
        audioCtx = new Ctx();
      } catch (err) {
        return null;
      }
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function unlockAudio() {
    const ctx = getAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  }

  /**
   * Pleasant urgent 4-note chime (G5–D6–G6–D6) with a soft octave layer,
   * played twice. Entirely synthesized — no external audio files.
   */
  function playChime() {
    const ctx = getAudioContext();
    if (!ctx) return;

    const start = ctx.currentTime + 0.05;
    const master = ctx.createGain();
    master.gain.value = 0.85;
    master.connect(ctx.destination);

    const melody = [
      { freq: 783.99, at: 0.0, dur: 0.34 },
      { freq: 1174.66, at: 0.19, dur: 0.34 },
      { freq: 1567.98, at: 0.38, dur: 0.44 },
      { freq: 1174.66, at: 0.64, dur: 0.36 },
    ];

    const playPass = (offset) => {
      melody.forEach((note) => {
        const t0 = start + offset + note.at;
        const envelope = ctx.createGain();
        envelope.gain.setValueAtTime(0.0001, t0);
        envelope.gain.exponentialRampToValueAtTime(0.42, t0 + 0.025);
        envelope.gain.exponentialRampToValueAtTime(0.0001, t0 + note.dur);
        envelope.connect(master);

        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(note.freq, t0);
        osc.connect(envelope);
        osc.start(t0);
        osc.stop(t0 + note.dur + 0.05);

        // warm octave-down layer
        const warmGain = ctx.createGain();
        warmGain.gain.setValueAtTime(0.0001, t0);
        warmGain.gain.exponentialRampToValueAtTime(0.12, t0 + 0.03);
        warmGain.gain.exponentialRampToValueAtTime(0.0001, t0 + note.dur * 0.9);
        warmGain.connect(master);

        const warm = ctx.createOscillator();
        warm.type = 'triangle';
        warm.frequency.setValueAtTime(note.freq / 2, t0);
        warm.connect(warmGain);
        warm.start(t0);
        warm.stop(t0 + note.dur + 0.05);
      });
    };

    playPass(0);
    playPass(1.05);
  }

  function flashDocumentTitle() {
    if (titleFlashTimer) return;
    if (document.visibilityState === 'visible' && document.hasFocus()) return;
    lastTitle = document.title;
    let toggle = false;
    const flashTitle = '🔔 有现货！iPhone 18 / Duo';
    document.title = flashTitle;
    titleFlashTimer = window.setInterval(() => {
      toggle = !toggle;
      document.title = toggle ? lastTitle : flashTitle;
    }, 1600);

    const stop = () => {
      if (!titleFlashTimer) return;
      clearInterval(titleFlashTimer);
      titleFlashTimer = null;
      document.title = lastTitle || 'Kanto Apple Store · iPhone 18 & Duo 在库即时监控';
      window.removeEventListener('focus', stop);
      document.removeEventListener('visibilitychange', onVisible);
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') stop();
    };
    window.addEventListener('focus', stop);
    document.addEventListener('visibilitychange', onVisible);
    window.setTimeout(stop, 60_000);
  }

  function sendDesktopNotification(alerts, simulated) {
    if (!prefs.desktop) return;
    if (!('Notification' in window) || window.Notification.permission !== 'granted') return;

    const first = alerts[0] || {};
    const title = simulated ? '【模拟】iPhone 补货提醒' : 'iPhone 18 / Duo 有现货！';
    const lines = alerts.slice(0, 4).map((alert) => {
      const store = alert.displayName || alert.storeNumber || 'Apple Store';
      const label = alertShortLabel(alert);
      const part = alert.partNumber ? ` (${alert.partNumber})` : '';
      return `${store} · ${label}${part}`;
    });
    if (alerts.length > 4) lines.push(`等共 ${alerts.length} 家门店`);

    let notification;
    try {
      notification = new window.Notification(title, {
        body: lines.join('\n'),
        tag: 'iphone-duo-restock',
        renotify: true,
        silent: true,
        requireInteraction: true,
      });
    } catch (err) {
      console.warn('[stock] 桌面通知发送失败', err);
      return;
    }

    notification.onclick = () => {
      try {
        window.focus();
      } catch (err) {
        /* noop */
      }
      const url = safeUrl(first.buyUrl, '');
      if (url) window.open(url, '_blank', 'noopener,noreferrer');
      notification.close();
    };
    window.setTimeout(() => {
      try {
        notification.close();
      } catch (err) {
        /* noop */
      }
    }, 30_000);
  }

  function pushToast(html, options) {
    if (!el.toastHost) return null;
    const opts = options || {};
    const node = document.createElement('div');
    node.className = `toast toast--${opts.variant || 'info'}`;
    node.innerHTML = html;
    el.toastHost.appendChild(node);

    const timer = window.setTimeout(close, opts.timeout || 6000);
    function close() {
      if (!node.isConnected || node.classList.contains('is-leaving')) return;
      window.clearTimeout(timer);
      node.classList.add('is-leaving');
      window.setTimeout(() => node.remove(), 260);
    }

    const closeBtn = node.querySelector('[data-toast-close]');
    if (closeBtn) closeBtn.addEventListener('click', close);
    node.addEventListener('mouseenter', () => window.clearTimeout(timer));
    return node;
  }

  function notify(message, variant, title) {
    const titles = { info: '提示', error: '出错了', warn: '请注意', success: '完成' };
    const label = title || titles[variant] || '提示';
    const variantMap = { success: 'info' };
    pushToast(
      `<div class="toast-head">
         <span class="toast-title">${esc(label)}</span>
         <button class="toast-close" type="button" data-toast-close aria-label="关闭通知">×</button>
       </div>
       <div class="toast-body"><p class="toast-alert">${esc(message)}</p></div>`,
      { variant: variantMap[variant] || variant || 'info', timeout: variant === 'error' ? 11000 : 6000 }
    );
  }

  function showRestockToast(alerts, simulated) {
    restockToastCount += 1;
    const entries = alerts.slice(0, 4).map((alert) => {
      const store = alert.displayName || alert.storeNumber || 'Apple Store';
      const label = alertShortLabel(alert);
      const part = alert.partNumber ? ` (${alert.partNumber})` : '';
      const quote = alert.quote ? `<br><span class="quote-jp">${esc(alert.quote)}</span>` : '';
      return `<p class="toast-alert"><strong>${esc(store)}</strong> · ${esc(label)}${esc(
        part
      )}${quote}</p>`;
    });

    if (alerts.length > 4) {
      entries.push(`<p class="toast-alert">… 等共 ${esc(alerts.length)} 家门店有货</p>`);
    }

    const first = alerts[0] || {};
    const model = findModel(first.partNumber);
    const buyUrl = safeUrl(first.buyUrl, safeUrl(model && model.buyUrl, ''));
    const storeUrl = safeUrl(first.storeUrl, '');

    const actions = [];
    if (buyUrl) {
      actions.push(
        `<a class="toast-link" href="${esc(buyUrl)}" target="_blank" rel="noopener noreferrer">立即抢购 <span aria-hidden="true">↗</span></a>`
      );
    }
    if (storeUrl) {
      actions.push(
        `<a class="toast-link toast-link--quiet" href="${esc(
          storeUrl
        )}" target="_blank" rel="noopener noreferrer">门店信息 <span aria-hidden="true">↗</span></a>`
      );
    }

    pushToast(
      `<div class="toast-head">
         <span class="toast-kicker">${simulated ? '模拟' : '补货'}</span>
         <span class="toast-title">${simulated ? '模拟补货测试已触发' : '发现现货 · 立即下手'}</span>
         <button class="toast-close" type="button" data-toast-close aria-label="关闭通知">×</button>
       </div>
       <div class="toast-body">
         ${entries.join('')}
         ${actions.length ? `<div class="toast-actions">${actions.join('')}</div>` : ''}
       </div>`,
      { variant: simulated ? 'sim' : 'restock', timeout: TOAST_LIFETIME }
    );
  }

  /* =====================================================================
   * 12. Restock event handling
   * ===================================================================== */

  function findStore(storeNumber) {
    if (!state || !storeNumber) return null;
    const key = String(storeNumber).trim().toUpperCase();
    return (
      state.stores.find((store) => String(store.storeNumber).trim().toUpperCase() === key) || null
    );
  }

  function randomWatchedPart() {
    const watched = currentWatchedParts();
    if (watched.length) return watched[Math.floor(Math.random() * watched.length)];
    const models = watchedModels();
    if (models.length) {
      return models[Math.floor(Math.random() * models.length)].partNumber;
    }
    return null;
  }

  /** Compact "iPhone Duo 512GB 蓝色" label used in toasts / notifications. */
  function alertShortLabel(alert) {
    if (!alert) return '';
    const multiSeries = new Set(watchedModels().map((model) => model.series)).size > 1;
    return [
      multiSeries ? alert.seriesLabel : '',
      alert.capacity,
      alert.colorCn,
    ]
      .filter(Boolean)
      .join(' ');
  }

  function normalizeAlert(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const rawPart = partKey(pick(raw, ['partNumber', 'part_number', 'sku'], ''));
    const entry = catalogEntry(rawPart);
    const model = findModel(rawPart);
    const colorKey = entry ? entry.colorKey : colorKeyOf(raw, 0);
    const palette = COLOR_BY_KEY[colorKey] || COLOR_PALETTE[0];
    const seriesKey = text(
      pick(raw, ['series'], ''),
      entry ? entry.series : (model && model.series) || 'iphone-duo'
    );
    const series = seriesMetaOf(seriesKey);
    const storeNumber = text(pick(raw, ['storeNumber', 'storeNo', 'store'], ''));
    const store = findStore(storeNumber);

    return {
      storeNumber,
      displayName: text(
        pick(raw, ['displayName', 'storeName', 'name'], '') || (store && store.displayName),
        ''
      ),
      partNumber: rawPart || (model && model.partNumber) || '',
      modelName: text(
        pick(raw, ['modelName', 'model'], ''),
        (model && model.modelName) || (entry ? entry.name : 'iPhone')
      ),
      series: seriesKey,
      seriesLabel: text(
        pick(raw, ['seriesLabel'], ''),
        entry ? entry.seriesLabel : (model && model.seriesLabel) || series.label
      ),
      capacity: text(
        pick(raw, ['capacity', 'storage'], ''),
        entry ? entry.capacity : (model && model.capacity) || '512GB'
      ).toUpperCase(),
      colorCn: text(
        pick(raw, ['colorCn', 'color'], ''),
        entry ? entry.colorCn : (model && model.colorCn) || palette.cn
      ),
      colorJp: text(
        pick(raw, ['colorJp'], ''),
        entry ? entry.colorJp : (model && model.colorJp) || palette.jp
      ),
      colorHex: safeHex(
        pick(raw, ['colorHex'], ''),
        entry ? entry.colorHex : (model && model.colorHex) || palette.hex
      ),
      quote: text(pick(raw, ['quote', 'message'], STATUS_QUOTE.in_stock)),
      buyUrl: safeUrl(
        pick(raw, ['buyUrl', 'url'], ''),
        safeUrl(model && model.buyUrl, entry ? entry.buyUrl : '')
      ),
      storeUrl: safeUrl(
        pick(raw, ['storeUrl', 'link'], ''),
        safeUrl(store && store.storeUrl, '')
      ),
      simulated: toBool(pick(raw, ['simulated', 'isSimulated'], false)),
    };
  }

  function handleRestock(payload) {
    const rawAlerts = Array.isArray(payload.alerts) ? payload.alerts : [];
    const alerts = rawAlerts.map(normalizeAlert).filter(Boolean);
    if (!alerts.length) return;

    // An explicit `payload.simulated` always wins (notably `false`): stale
    // client-side state must never relabel a real restock as a simulation.
    const simulated =
      payload && typeof payload.simulated === 'boolean'
        ? payload.simulated
        : alerts.some((a) => a.simulated) || !!(state && state.isSimulated);

    if (prefs.sound) playChime();
    showRestockToast(alerts, simulated);
    sendDesktopNotification(alerts, simulated);
    flashDocumentTitle();

    // Pull a fresh snapshot shortly after so cards reflect the restock even if
    // the server coalesces state pushes.
    window.setTimeout(fetchState, 1200);
  }

  /* =====================================================================
   * 13. User actions
   * ===================================================================== */

  function setButtonBusy(button, isBusy, busyLabel) {
    if (!button) return;
    const labelNode = button.querySelector('.btn-label');
    const iconNode = button.querySelector('.btn-icon');

    if (isBusy) {
      if (labelNode) {
        button.dataset.idleLabel = labelNode.textContent || '';
        if (busyLabel) labelNode.textContent = busyLabel;
      }
      if (iconNode) {
        button.dataset.idleIcon = iconNode.textContent || '';
        iconNode.textContent = '⟳';
      }
      button.classList.add('is-loading');
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
    } else {
      if (labelNode && button.dataset.idleLabel) labelNode.textContent = button.dataset.idleLabel;
      if (iconNode && button.dataset.idleIcon) iconNode.textContent = button.dataset.idleIcon;
      button.classList.remove('is-loading');
      button.disabled = false;
      button.removeAttribute('aria-busy');
    }
  }

  async function handleRefresh() {
    if (busy.refresh) return;
    busy.refresh = true;
    setButtonBusy(el.refreshBtn, true, '刷新中…');
    try {
      const data = await postJSON(API.refresh, {});
      const snapshot = unwrapState(data);
      if (snapshot) applyState(snapshot);
      if (data && data.ok === false) {
        notify(text(data.message, '刷新未完成，请稍后重试。'), 'warn', '刷新未完成');
      } else {
        if (!snapshot) await fetchState();
        notify('已触发一次即时查询，最新库存已同步。', 'success', '刷新完成');
      }
    } catch (err) {
      notify(`刷新失败：${err.message}`, 'error', '刷新失败');
    } finally {
      busy.refresh = false;
      setButtonBusy(el.refreshBtn, false);
    }
  }

  function currentWebhookValue() {
    return el.webhookUrl ? el.webhookUrl.value.trim() : state ? state.settings.webhookUrl : '';
  }

  function optimisticSettings(overrides) {
    if (!state) return;

    const wasEnabled = state.monitor.enabled;
    let scheduleChanged = false;

    if (Object.prototype.hasOwnProperty.call(overrides, 'enabled')) {
      const enabled = !!overrides.enabled;
      if (enabled !== wasEnabled) scheduleChanged = true;
      state.monitor.enabled = enabled;
    }
    if (Object.prototype.hasOwnProperty.call(overrides, 'intervalSec')) {
      const interval = Math.max(5, toNumber(overrides.intervalSec, state.monitor.intervalSec));
      if (interval !== state.monitor.intervalSec) scheduleChanged = true;
      state.monitor.intervalSec = interval;
    }
    if (Object.prototype.hasOwnProperty.call(overrides, 'macNotify')) {
      state.settings.macNotify = !!overrides.macNotify;
    }
    if (Object.prototype.hasOwnProperty.call(overrides, 'webhookUrl')) {
      state.settings.webhookUrl = text(overrides.webhookUrl, '');
    }
    // Only interval/resume changes move the next scheduled check.
    if (scheduleChanged && state.monitor.enabled && !state.isChecking) {
      state.nextCheckAt = Date.now() + state.monitor.intervalSec * 1000;
    }
  }

  async function pushSettings(overrides, options) {
    const opts = options || {};
    optimisticSettings(overrides);
    renderMonitorBadge();
    updateCountdown();
    syncControls();

    try {
      // Send only the changed keys: unsaved text in #webhookUrl must never
      // be smuggled into interval / pause / macNotify updates.
      const data = await postJSON(API.settings, overrides || {});
      const snapshot = unwrapState(data);
      if (snapshot) applyState(snapshot);
      if (data && data.ok === false) {
        notify(text(data.message, '设置保存失败。'), 'warn', '保存失败');
        await fetchState();
        return false;
      }
      if (opts.successMessage) notify(opts.successMessage, 'success');
      return true;
    } catch (err) {
      notify(`设置保存失败：${err.message}`, 'error', '保存失败');
      await fetchState();
      return false;
    }
  }

  async function handleIntervalChange() {
    if (!el.intervalSelect) return;
    const interval = toNumber(el.intervalSelect.value, 60);
    if (!state) {
      notify('尚未连接到监控服务，请稍后再试。', 'warn');
      return;
    }
    const ok = await pushSettings({ intervalSec: interval }, {
      successMessage: `轮询间隔已设置为 ${interval} 秒。`,
    });
    if (!ok && el.intervalSelect) el.intervalSelect.value = String(state.monitor.intervalSec);
  }

  async function handleToggleMonitor() {
    if (!state) {
      notify('尚未连接到监控服务，请稍后再试。', 'warn');
      return;
    }
    const nextEnabled = !state.monitor.enabled;
    setButtonBusy(el.toggleMonitorBtn, true, nextEnabled ? '启动中…' : '暂停中…');
    try {
      await pushSettings(
        { enabled: nextEnabled },
        { successMessage: nextEnabled ? '自动监控已恢复。' : '自动监控已暂停。' }
      );
    } finally {
      setButtonBusy(el.toggleMonitorBtn, false);
      syncControls();
    }
  }

  async function handleSimulate() {
    if (busy.simulate) return;
    busy.simulate = true;
    const toastsBefore = restockToastCount;
    setButtonBusy(el.simulateBtn, true, '模拟中…');
    try {
      const target = randomWatchedPart();
      const data = await postJSON(API.simulate, target ? { partNumber: target } : {});
      if (data && data.ok === false) {
        const snapshot = unwrapState(data);
        if (snapshot) applyState(snapshot);
        notify(text(data.message, '模拟补货未能执行。'), 'warn', '模拟未执行');
        return;
      }
      if (data && Array.isArray(data.alerts) && data.alerts.length) {
        handleRestock(data);
      } else {
        const snapshot = unwrapState(data);
        if (snapshot) applyState(snapshot);
        // The server normally follows up with a `restock` SSE event; only show a
        // plain confirmation when no alert toast arrived.
        window.setTimeout(() => {
          if (restockToastCount === toastsBefore) {
            notify(
              '已触发模拟补货。若未听到提示音，请检查声音开关与浏览器音频权限。',
              'info',
              '模拟测试'
            );
          }
        }, 1400);
      }
    } catch (err) {
      notify(`模拟失败：${err.message}`, 'error', '模拟失败');
    } finally {
      busy.simulate = false;
      setButtonBusy(el.simulateBtn, false);
    }
  }

  async function handleSaveWebhook() {
    if (!el.webhookUrl) return;
    const url = el.webhookUrl.value.trim();
    if (url && !safeUrl(url)) {
      notify('Webhook 地址需以 http:// 或 https:// 开头。', 'warn', '地址无效');
      el.webhookUrl.focus();
      return;
    }
    if (!state) {
      notify('尚未连接到监控服务，请稍后再试。', 'warn');
      return;
    }

    setButtonBusy(el.saveWebhookBtn, true, '保存中…');
    try {
      const ok = await pushSettings({ webhookUrl: url }, {
        successMessage: url ? 'Webhook 地址已保存。' : 'Webhook 已清空。',
      });
      if (!ok && el.webhookUrl) el.webhookUrl.value = state.settings.webhookUrl || '';
    } finally {
      setButtonBusy(el.saveWebhookBtn, false);
    }
  }

  async function handleTestWebhook() {
    const url = currentWebhookValue();
    if (!url) {
      notify('请先填写 Webhook 地址再测试推送。', 'warn', '缺少地址');
      if (el.webhookUrl) el.webhookUrl.focus();
      return;
    }
    if (!safeUrl(url)) {
      notify('Webhook 地址需以 http:// 或 https:// 开头。', 'warn', '地址无效');
      return;
    }

    setButtonBusy(el.testWebhookBtn, true, '发送中…');
    try {
      const data = await postJSON(API.testWebhook, { webhookUrl: url, channel: 'webhook' });
      if (data && data.ok === false) {
        notify(text(data.message, 'Webhook 测试推送未能发送。'), 'warn', '推送失败');
      } else {
        notify(
          text(data && data.message, '测试推送已发送，请检查接收端是否收到消息。'),
          'success',
          '推送完成'
        );
      }
    } catch (err) {
      notify(`测试推送失败：${err.message}`, 'error', '推送失败');
    } finally {
      setButtonBusy(el.testWebhookBtn, false);
    }
  }

  async function handleTestMac() {
    setButtonBusy(el.testMacBtn, true, '发送中…');
    try {
      const data = await postJSON(API.testWebhook, { channel: 'mac' });
      if (data && data.ok === false) {
        notify(text(data.message, 'macOS 系统通知未能发送。'), 'warn', '测试失败');
      } else {
        notify(text(data && data.message, '已请求 macOS 系统通知，请查看通知中心。'), 'success', '测试通知');
      }
    } catch (err) {
      notify(`macOS 通知测试失败：${err.message}`, 'error', '测试失败');
    } finally {
      setButtonBusy(el.testMacBtn, false);
    }
  }

  /* ---- local-only toggles ---- */

  function handleSoundToggle(checked) {
    prefs.sound = !!checked;
    savePref(STORAGE.sound, prefs.sound);
    if (prefs.sound) {
      unlockAudio();
      playChime();
    }
  }

  function requestNotificationPermission(timeoutMs) {
    const limit = typeof timeoutMs === 'number' ? timeoutMs : 15000;
    return new Promise((resolve) => {
      let settled = false;
      let timer = null;
      const finish = (permission) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(permission);
      };
      timer = window.setTimeout(() => finish(window.Notification.permission || 'default'), limit);
      try {
        const maybe = window.Notification.requestPermission((permission) => finish(permission));
        if (maybe && typeof maybe.then === 'function') {
          maybe.then((permission) => finish(permission)).catch(() => finish('denied'));
        }
      } catch (err) {
        finish(window.Notification.permission || 'denied');
      }
    });
  }

  async function handleDesktopToggle(checked) {
    if (!checked) {
      prefs.desktop = false;
      savePref(STORAGE.desktop, false);
      notify('浏览器桌面通知已关闭。', 'info');
      return;
    }

    if (!('Notification' in window)) {
      if (el.notifyToggle) el.notifyToggle.checked = false;
      prefs.desktop = false;
      savePref(STORAGE.desktop, false);
      notify('当前浏览器不支持桌面通知。', 'warn', '无法开启');
      return;
    }

    let permission = window.Notification.permission;
    if (permission === 'default') {
      permission = await requestNotificationPermission();
    }
    if (window.Notification.permission === 'granted') permission = 'granted';
    renderNotifyPermission();

    if (permission === 'granted') {
      prefs.desktop = true;
      savePref(STORAGE.desktop, true);
      notify('桌面通知已开启，补货时会弹出系统通知。', 'success', '已开启');
    } else {
      prefs.desktop = false;
      savePref(STORAGE.desktop, false);
      if (el.notifyToggle) el.notifyToggle.checked = false;
      notify(
        permission === 'denied'
          ? '通知权限被浏览器拒绝，请在地址栏的网站设置中手动允许。'
          : '未获得通知权限，桌面通知未开启。',
        'warn',
        '未授权'
      );
    }
  }

  async function handleMacToggle(checked) {
    if (!state) {
      if (el.macToggle) el.macToggle.checked = false;
      notify('尚未连接到监控服务，请稍后再试。', 'warn');
      return;
    }
    const ok = await pushSettings(
      { macNotify: !!checked },
      { successMessage: checked ? 'macOS 系统通知已开启。' : 'macOS 系统通知已关闭。' }
    );
    if (!ok && el.macToggle) el.macToggle.checked = !checked;
  }

  /* =====================================================================
   * 14. Event wiring
   * ===================================================================== */

  function bindEvents() {
    if (el.refreshBtn) el.refreshBtn.addEventListener('click', handleRefresh);
    if (el.simulateBtn) el.simulateBtn.addEventListener('click', handleSimulate);
    if (el.toggleMonitorBtn) el.toggleMonitorBtn.addEventListener('click', handleToggleMonitor);

    if (el.intervalSelect) {
      el.intervalSelect.addEventListener('change', handleIntervalChange);
    }

    if (el.filterBar) {
      el.filterBar.addEventListener('click', (event) => {
        const pill = event.target.closest('.pill');
        if (!pill || !el.filterBar.contains(pill)) return;
        const filter = pill.dataset.filter || 'all';
        if (filter === activeFilter) return;
        activeFilter = filter;
        Array.from(el.filterBar.querySelectorAll('.pill')).forEach((node) => {
          const isActive = node === pill;
          node.classList.toggle('is-active', isActive);
          node.setAttribute('aria-pressed', String(isActive));
        });
        renderStores();
      });
    }

    if (el.openPickerBtn) el.openPickerBtn.addEventListener('click', openPicker);
    if (el.pickerSaveBtn) el.pickerSaveBtn.addEventListener('click', handleSavePicker);
    if (el.pickerCancelBtn) el.pickerCancelBtn.addEventListener('click', closePicker);
    if (el.pickerCloseBtn) el.pickerCloseBtn.addEventListener('click', closePicker);

    if (el.pickerModal) {
      // Backdrop click + × button share the `data-picker-close` hook.
      el.pickerModal.addEventListener('click', (event) => {
        const closer = event.target.closest('[data-picker-close]');
        if (closer && el.pickerModal.contains(closer)) {
          event.preventDefault();
          closePicker();
          return;
        }

        const tab = event.target.closest('.picker-tab');
        if (tab) {
          pickerSeries = tab.dataset.series || 'all';
          renderPicker();
          return;
        }

        const capacityPill = event.target.closest('[data-capacity]');
        if (capacityPill) {
          pickerCapacity = capacityPill.dataset.capacity || 'all';
          renderPicker();
          return;
        }

        const quick = event.target.closest('[data-quick]');
        if (quick) {
          const action = quick.dataset.quick;
          if (action === 'all') setDraftForVisible(true);
          else if (action === 'none') setDraftForVisible(false);
          else if (action === 'duo512') applyDuo512Default();
        }
      });

      el.pickerModal.addEventListener('change', (event) => {
        const input = event.target.closest('.picker-check');
        if (input) handlePickerChange(input);
      });

      el.pickerModal.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          closePicker();
          return;
        }
        if (event.key === 'Tab') trapPickerFocus(event);
      });
    }

    // Esc also works when focus escaped the dialog (e.g. after a re-render).
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && pickerOpen) {
        event.preventDefault();
        closePicker();
      }
    });

    if (el.testSoundBtn) {
      el.testSoundBtn.addEventListener('click', () => {
        unlockAudio();
        playChime();
        notify('已播放测试提示音。', 'info');
      });
    }

    if (el.soundToggle) {
      el.soundToggle.addEventListener('change', () => handleSoundToggle(el.soundToggle.checked));
    }

    if (el.notifyToggle) {
      el.notifyToggle.addEventListener('change', () => handleDesktopToggle(el.notifyToggle.checked));
    }

    if (el.macToggle) {
      el.macToggle.addEventListener('change', () => handleMacToggle(el.macToggle.checked));
    }

    if (el.testMacBtn) el.testMacBtn.addEventListener('click', handleTestMac);
    if (el.saveWebhookBtn) el.saveWebhookBtn.addEventListener('click', handleSaveWebhook);
    if (el.testWebhookBtn) el.testWebhookBtn.addEventListener('click', handleTestWebhook);

    if (el.webhookUrl) {
      el.webhookUrl.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          handleSaveWebhook();
        }
      });
    }

    // AudioContext must be unlocked by a user gesture on iOS / Safari.
    ['pointerdown', 'keydown', 'touchstart'].forEach((type) => {
      document.addEventListener(type, unlockAudio, { once: true, passive: true });
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') tick();
    });

    window.addEventListener('online', () => {
      if (ssePhase !== 'live') connectStream();
    });
  }

  function syncTogglesFromPrefs() {
    if (el.soundToggle) el.soundToggle.checked = !!prefs.sound;
    if (el.notifyToggle) {
      const granted =
        'Notification' in window && window.Notification.permission === 'granted';
      el.notifyToggle.checked = !!prefs.desktop && granted;
      if (prefs.desktop && !granted) {
        prefs.desktop = false;
        savePref(STORAGE.desktop, false);
      }
    }
    renderNotifyPermission();
  }

  /* =====================================================================
   * 15. Boot
   * ===================================================================== */

  function boot() {
    loadPrefs();
    syncTogglesFromPrefs();
    renderSseBadge();
    renderMonitorBadge();
    updateCountdown();
    bindEvents();
    startTicker();

    fetchState();
    connectStream();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
