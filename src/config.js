'use strict';

/**
 * Static configuration for the Kanto (関東圏) Apple Store iPhone stock checker.
 *
 * The 40 supported SKUs (iPhone Duo 256GB - 2TB, iPhone 18 Pro 256GB - 2TB and
 * iPhone 18 Pro Max 256GB - 2TB) were verified live against apple.com/jp buy
 * pages, so `partNumber`, `priceJpy` and `buyUrl` are copied verbatim from
 * Apple's own product data.
 */

/** Series (product line) catalog, in the canonical display order. */
const SERIES_CATALOG = [
  { key: 'iphone-duo', label: 'iPhone Duo', screenSize: '7.6″' },
  { key: 'iphone-18-pro', label: 'iPhone 18 Pro', screenSize: '6.3″' },
  { key: 'iphone-18-pro-max', label: 'iPhone 18 Pro Max', screenSize: '6.9″' },
];

const SERIES_BY_KEY = new Map(SERIES_CATALOG.map((series) => [series.key, series]));

/**
 * Canonical color metadata. `colorSource` in the raw SKU table below maps onto
 * one of these keys, so the Chinese/Japanese/English labels and the swatch hex
 * are defined exactly once.
 */
const COLOR_CATALOG = {
  starwhite: {
    colorKey: 'white',
    colorCn: '白色',
    colorJp: 'スターホワイト',
    colorEn: 'Star White',
    colorHex: '#F5F4F0',
  },
  nightsky: {
    colorKey: 'blue',
    colorCn: '蓝色',
    colorJp: 'ナイトスカイ',
    colorEn: 'Night Sky',
    colorHex: '#233044',
  },
  burgundy: {
    colorKey: 'burgundy',
    colorCn: '酒红色',
    colorJp: 'バーガンディ',
    colorEn: 'Burgundy',
    colorHex: '#5A1E28',
  },
  glacier: {
    colorKey: 'glacier',
    colorCn: '冰川蓝',
    colorJp: 'グレイシャー',
    colorEn: 'Glacier',
    colorHex: '#D6E7FA',
  },
  silver: {
    colorKey: 'silver',
    colorCn: '银色',
    colorJp: 'シルバー',
    colorEn: 'Silver',
    colorHex: '#E6E7E9',
  },
  black: {
    colorKey: 'black',
    colorCn: '黑色',
    colorJp: 'ブラック',
    colorEn: 'Black',
    colorHex: '#2E2F31',
  },
};

/**
 * Live-verified Apple Japan SKUs, grouped by series then ordered by capacity and
 * color. Apple part numbers are appended with the Japan region suffix `J/A`.
 */
const RAW_SKUS = [
  // iphone-duo
  { partNumber: 'MK244J/A', series: 'iphone-duo', capacity: '256GB', colorSource: 'starwhite', priceJpy: 364800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-duo/7.6%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-256gb-%E3%82%B9%E3%82%BF%E3%83%BC%E3%83%9B%E3%83%AF%E3%82%A4%E3%83%88-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MK254J/A', series: 'iphone-duo', capacity: '256GB', colorSource: 'nightsky', priceJpy: 364800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-duo/7.6%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-256gb-%E3%83%8A%E3%82%A4%E3%83%88%E3%82%B9%E3%82%AB%E3%82%A4-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MK264J/A', series: 'iphone-duo', capacity: '512GB', colorSource: 'starwhite', priceJpy: 399800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-duo/7.6%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-512gb-%E3%82%B9%E3%82%BF%E3%83%BC%E3%83%9B%E3%83%AF%E3%82%A4%E3%83%88-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MK274J/A', series: 'iphone-duo', capacity: '512GB', colorSource: 'nightsky', priceJpy: 399800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-duo/7.6%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-512gb-%E3%83%8A%E3%82%A4%E3%83%88%E3%82%B9%E3%82%AB%E3%82%A4-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MK284J/A', series: 'iphone-duo', capacity: '1TB', colorSource: 'starwhite', priceJpy: 469800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-duo/7.6%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-1tb-%E3%82%B9%E3%82%BF%E3%83%BC%E3%83%9B%E3%83%AF%E3%82%A4%E3%83%88-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MK294J/A', series: 'iphone-duo', capacity: '1TB', colorSource: 'nightsky', priceJpy: 469800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-duo/7.6%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-1tb-%E3%83%8A%E3%82%A4%E3%83%88%E3%82%B9%E3%82%AB%E3%82%A4-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MK2A4J/A', series: 'iphone-duo', capacity: '2TB', colorSource: 'starwhite', priceJpy: 574800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-duo/7.6%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-2tb-%E3%82%B9%E3%82%BF%E3%83%BC%E3%83%9B%E3%83%AF%E3%82%A4%E3%83%88-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MK2C4J/A', series: 'iphone-duo', capacity: '2TB', colorSource: 'nightsky', priceJpy: 574800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-duo/7.6%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-2tb-%E3%83%8A%E3%82%A4%E3%83%88%E3%82%B9%E3%82%AB%E3%82%A4-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  // iphone-18-pro
  { partNumber: 'MJR74J/A', series: 'iphone-18-pro', capacity: '256GB', colorSource: 'burgundy', priceJpy: 219800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.3%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-256gb-%E3%83%90%E3%83%BC%E3%82%AC%E3%83%B3%E3%83%87%E3%82%A3-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MJR84J/A', series: 'iphone-18-pro', capacity: '256GB', colorSource: 'glacier', priceJpy: 219800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.3%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-256gb-%E3%82%B0%E3%83%AC%E3%82%A4%E3%82%B7%E3%83%A3%E3%83%BC-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MJR64J/A', series: 'iphone-18-pro', capacity: '256GB', colorSource: 'silver', priceJpy: 219800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.3%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-256gb-%E3%82%B7%E3%83%AB%E3%83%90%E3%83%BC-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MJR54J/A', series: 'iphone-18-pro', capacity: '256GB', colorSource: 'black', priceJpy: 219800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.3%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-256gb-%E3%83%96%E3%83%A9%E3%83%83%E3%82%AF-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MJRD4J/A', series: 'iphone-18-pro', capacity: '512GB', colorSource: 'burgundy', priceJpy: 254800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.3%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-512gb-%E3%83%90%E3%83%BC%E3%82%AC%E3%83%B3%E3%83%87%E3%82%A3-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MJRE4J/A', series: 'iphone-18-pro', capacity: '512GB', colorSource: 'glacier', priceJpy: 254800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.3%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-512gb-%E3%82%B0%E3%83%AC%E3%82%A4%E3%82%B7%E3%83%A3%E3%83%BC-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MJRC4J/A', series: 'iphone-18-pro', capacity: '512GB', colorSource: 'silver', priceJpy: 254800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.3%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-512gb-%E3%82%B7%E3%83%AB%E3%83%90%E3%83%BC-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MJR94J/A', series: 'iphone-18-pro', capacity: '512GB', colorSource: 'black', priceJpy: 254800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.3%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-512gb-%E3%83%96%E3%83%A9%E3%83%83%E3%82%AF-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MJRH4J/A', series: 'iphone-18-pro', capacity: '1TB', colorSource: 'burgundy', priceJpy: 324800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.3%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-1tb-%E3%83%90%E3%83%BC%E3%82%AC%E3%83%B3%E3%83%87%E3%82%A3-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MJRJ4J/A', series: 'iphone-18-pro', capacity: '1TB', colorSource: 'glacier', priceJpy: 324800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.3%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-1tb-%E3%82%B0%E3%83%AC%E3%82%A4%E3%82%B7%E3%83%A3%E3%83%BC-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MJRG4J/A', series: 'iphone-18-pro', capacity: '1TB', colorSource: 'silver', priceJpy: 324800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.3%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-1tb-%E3%82%B7%E3%83%AB%E3%83%90%E3%83%BC-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MJRF4J/A', series: 'iphone-18-pro', capacity: '1TB', colorSource: 'black', priceJpy: 324800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.3%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-1tb-%E3%83%96%E3%83%A9%E3%83%83%E3%82%AF-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MJRM4J/A', series: 'iphone-18-pro', capacity: '2TB', colorSource: 'burgundy', priceJpy: 429800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.3%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-2tb-%E3%83%90%E3%83%BC%E3%82%AC%E3%83%B3%E3%83%87%E3%82%A3-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MJRN4J/A', series: 'iphone-18-pro', capacity: '2TB', colorSource: 'glacier', priceJpy: 429800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.3%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-2tb-%E3%82%B0%E3%83%AC%E3%82%A4%E3%82%B7%E3%83%A3%E3%83%BC-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MJRL4J/A', series: 'iphone-18-pro', capacity: '2TB', colorSource: 'silver', priceJpy: 429800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.3%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-2tb-%E3%82%B7%E3%83%AB%E3%83%90%E3%83%BC-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MJRK4J/A', series: 'iphone-18-pro', capacity: '2TB', colorSource: 'black', priceJpy: 429800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.3%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-2tb-%E3%83%96%E3%83%A9%E3%83%83%E3%82%AF-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  // iphone-18-pro-max
  { partNumber: 'MJX74J/A', series: 'iphone-18-pro-max', capacity: '256GB', colorSource: 'burgundy', priceJpy: 239800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.9%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-256gb-%E3%83%90%E3%83%BC%E3%82%AC%E3%83%B3%E3%83%87%E3%82%A3-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MJX84J/A', series: 'iphone-18-pro-max', capacity: '256GB', colorSource: 'glacier', priceJpy: 239800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.9%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-256gb-%E3%82%B0%E3%83%AC%E3%82%A4%E3%82%B7%E3%83%A3%E3%83%BC-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MJX64J/A', series: 'iphone-18-pro-max', capacity: '256GB', colorSource: 'silver', priceJpy: 239800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.9%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-256gb-%E3%82%B7%E3%83%AB%E3%83%90%E3%83%BC-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MJX54J/A', series: 'iphone-18-pro-max', capacity: '256GB', colorSource: 'black', priceJpy: 239800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.9%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-256gb-%E3%83%96%E3%83%A9%E3%83%83%E3%82%AF-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MJXC4J/A', series: 'iphone-18-pro-max', capacity: '512GB', colorSource: 'burgundy', priceJpy: 274800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.9%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-512gb-%E3%83%90%E3%83%BC%E3%82%AC%E3%83%B3%E3%83%87%E3%82%A3-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MJXD4J/A', series: 'iphone-18-pro-max', capacity: '512GB', colorSource: 'glacier', priceJpy: 274800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.9%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-512gb-%E3%82%B0%E3%83%AC%E3%82%A4%E3%82%B7%E3%83%A3%E3%83%BC-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MJXA4J/A', series: 'iphone-18-pro-max', capacity: '512GB', colorSource: 'silver', priceJpy: 274800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.9%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-512gb-%E3%82%B7%E3%83%AB%E3%83%90%E3%83%BC-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MJX94J/A', series: 'iphone-18-pro-max', capacity: '512GB', colorSource: 'black', priceJpy: 274800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.9%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-512gb-%E3%83%96%E3%83%A9%E3%83%83%E3%82%AF-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MJXG4J/A', series: 'iphone-18-pro-max', capacity: '1TB', colorSource: 'burgundy', priceJpy: 344800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.9%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-1tb-%E3%83%90%E3%83%BC%E3%82%AC%E3%83%B3%E3%83%87%E3%82%A3-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MJXH4J/A', series: 'iphone-18-pro-max', capacity: '1TB', colorSource: 'glacier', priceJpy: 344800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.9%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-1tb-%E3%82%B0%E3%83%AC%E3%82%A4%E3%82%B7%E3%83%A3%E3%83%BC-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MJXF4J/A', series: 'iphone-18-pro-max', capacity: '1TB', colorSource: 'silver', priceJpy: 344800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.9%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-1tb-%E3%82%B7%E3%83%AB%E3%83%90%E3%83%BC-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MJXE4J/A', series: 'iphone-18-pro-max', capacity: '1TB', colorSource: 'black', priceJpy: 344800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.9%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-1tb-%E3%83%96%E3%83%A9%E3%83%83%E3%82%AF-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MJXL4J/A', series: 'iphone-18-pro-max', capacity: '2TB', colorSource: 'burgundy', priceJpy: 449800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.9%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-2tb-%E3%83%90%E3%83%BC%E3%82%AC%E3%83%B3%E3%83%87%E3%82%A3-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MJXM4J/A', series: 'iphone-18-pro-max', capacity: '2TB', colorSource: 'glacier', priceJpy: 449800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.9%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-2tb-%E3%82%B0%E3%83%AC%E3%82%A4%E3%82%B7%E3%83%A3%E3%83%BC-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MJXK4J/A', series: 'iphone-18-pro-max', capacity: '2TB', colorSource: 'silver', priceJpy: 449800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.9%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-2tb-%E3%82%B7%E3%83%AB%E3%83%90%E3%83%BC-sim%E3%83%95%E3%83%AA%E3%83%BC' },
  { partNumber: 'MJXJ4J/A', series: 'iphone-18-pro-max', capacity: '2TB', colorSource: 'black', priceJpy: 449800,
    buyUrl: 'https://www.apple.com/jp/shop/buy-iphone/iphone-18-pro/6.9%E3%82%A4%E3%83%B3%E3%83%81%E3%83%87%E3%82%A3%E3%82%B9%E3%83%97%E3%83%AC%E3%82%A4-2tb-%E3%83%96%E3%83%A9%E3%83%83%E3%82%AF-sim%E3%83%95%E3%83%AA%E3%83%BC' },
];

function formatJpy(value) {
  return `¥${Number(value).toLocaleString('en-US')}`;
}

/** Expand one raw SKU row into the full model record used by the app. */
function buildModel({ partNumber, series, capacity, colorSource, priceJpy, buyUrl }) {
  const seriesMeta = SERIES_BY_KEY.get(series);
  if (!seriesMeta) throw new Error(`unknown series: ${series}`);
  const color = COLOR_CATALOG[colorSource];
  if (!color) throw new Error(`unknown color: ${colorSource}`);

  return {
    partNumber,
    series: seriesMeta.key,
    seriesLabel: seriesMeta.label,
    screenSize: seriesMeta.screenSize,
    capacity,
    colorKey: color.colorKey,
    colorCn: color.colorCn,
    colorJp: color.colorJp,
    colorEn: color.colorEn,
    colorHex: color.colorHex,
    name: `${seriesMeta.label} ${capacity} ${color.colorCn}（${color.colorJp}）`,
    shortName: `${seriesMeta.label} ${capacity} ${color.colorCn}`,
    priceJpy,
    priceFormatted: formatJpy(priceJpy),
    buyUrl,
  };
}

/** All 40 supported models, in canonical (series -> capacity -> color) order. */
const MODELS = RAW_SKUS.map(buildModel);

/** The two iPhone Duo 512GB colors watched when no selection was made yet. */
const DEFAULT_WATCHED_PARTS = ['MK264J/A', 'MK274J/A'];

/**
 * Apple's `/jp/shop/retail/pickup-message` endpoint silently truncates requests
 * with more than 20 `parts.N` parameters, so callers must chunk.
 */
const MAX_PARTS_PER_PICKUP_REQUEST = 20;

/** The delivery availability endpoint accepts the full 40-SKU watch list. */
const MAX_PARTS_PER_DELIVERY_REQUEST = 40;

const MODEL_BY_PART = new Map(MODELS.map((model) => [model.partNumber, model]));

/** Prefectures covered by the Kanto store scope (関東圏). */
const KANTO_PREFECTURES = Object.freeze([
  '東京都',
  '神奈川県',
  '千葉県',
  '埼玉県',
  '茨城県',
  '栃木県',
  '群馬県',
]);

const KANTO_PREFECTURE_SET = new Set(KANTO_PREFECTURES);

/**
 * Canonical Kanto (6) Apple Stores: the five Tokyo stores plus Apple 川崎
 * (Kanagawa). Order is meaningful: it is the ordering used when rendering
 * pickup results.
 */
const KANTO_STORES = [
  {
    storeNumber: 'R718',
    storeName: '丸の内',
    displayName: 'Apple 丸の内',
    city: '千代田区',
    state: '東京都',
    postalCode: '100-0005',
    address: '丸の内2-5-2 三菱ビル',
    phone: '03-4213-0500',
    hours: '10:00 - 21:00',
    storeUrl: 'https://www.apple.com/jp/retail/marunouchi/',
  },
  {
    storeNumber: 'R079',
    storeName: '銀座',
    displayName: 'Apple 銀座',
    city: '中央区',
    state: '東京都',
    postalCode: '104-0061',
    address: '銀座3-5-12 サヱグサビル',
    phone: '03-4345-3600',
    hours: '10:00 - 21:00',
    storeUrl: 'https://www.apple.com/jp/retail/ginza/',
  },
  {
    storeNumber: 'R224',
    storeName: '表参道',
    displayName: 'Apple 表参道',
    city: '渋谷区',
    state: '東京都',
    postalCode: '150-0001',
    address: '神宮前4-2-13',
    phone: '03-6757-4400',
    hours: '10:00 - 21:00',
    storeUrl: 'https://www.apple.com/jp/retail/omotesando/',
  },
  {
    storeNumber: 'R128',
    storeName: '新宿',
    displayName: 'Apple 新宿',
    city: '新宿区',
    state: '東京都',
    postalCode: '160-0022',
    address: '新宿3-30-13 新宿マルイ本館',
    phone: '03-5656-1800',
    hours: '10:00 - 21:00',
    storeUrl: 'https://www.apple.com/jp/retail/shinjuku/',
  },
  {
    storeNumber: 'R119',
    storeName: '渋谷',
    displayName: 'Apple 渋谷',
    city: '渋谷区',
    state: '東京都',
    postalCode: '150-0041',
    address: '神南1-20-9 公園通りビル',
    phone: '03-6670-1800',
    hours: '10:00 - 21:00',
    storeUrl: 'https://www.apple.com/jp/retail/shibuya/',
  },
  {
    storeNumber: 'R710',
    storeName: '川崎',
    displayName: 'Apple 川崎',
    city: '川崎市',
    state: '神奈川県',
    postalCode: '212-8576',
    address: '幸区堀川町72-1 ラゾーナ川崎プラザ',
    phone: '044-577-5100',
    hours: '10:00 - 21:00',
    storeUrl: 'https://www.apple.com/jp/retail/kawasaki/',
  },
];

const ENDPOINTS = {
  pickup: 'https://www.apple.com/jp/shop/retail/pickup-message',
  delivery: 'https://www.apple.com/jp/shop/sba/availability-message',
  productPage: 'https://www.apple.com/jp/shop/buy-iphone',
  location: '100-0005',
};

const DEFAULTS = {
  intervalSec: 60,
  minManualRefreshGapMs: 5000,
  requestTimeoutMs: 12000,
  deliveryTimeoutMs: 10000,
  deliveryRefreshEvery: 5,
  maxEvents: 60,
};

const KANTO_STORE_NUMBERS = KANTO_STORES.map((store) => store.storeNumber);
const KANTO_STORE_BY_NUMBER = new Map(
  KANTO_STORES.map((store) => [store.storeNumber, store]),
);
const MODEL_PART_NUMBERS = MODELS.map((model) => model.partNumber);

module.exports = {
  MODELS,
  MODEL_BY_PART,
  MODEL_PART_NUMBERS,
  SERIES_CATALOG,
  SERIES_BY_KEY,
  DEFAULT_WATCHED_PARTS,
  MAX_PARTS_PER_PICKUP_REQUEST,
  MAX_PARTS_PER_DELIVERY_REQUEST,
  COLOR_CATALOG,
  RAW_SKUS,
  KANTO_STORES,
  KANTO_STORE_NUMBERS,
  KANTO_STORE_BY_NUMBER,
  KANTO_PREFECTURES,
  KANTO_PREFECTURE_SET,
  ENDPOINTS,
  DEFAULTS,
  // Backwards-compatible aliases for the previous Tokyo-only scope.
  TOKYO_STORES: KANTO_STORES,
  TOKYO_STORE_NUMBERS: KANTO_STORE_NUMBERS,
  TOKYO_STORE_BY_NUMBER: KANTO_STORE_BY_NUMBER,
  // Lowercase aliases for convenience in tests/scripts.
  models: MODELS,
  modelByPart: MODEL_BY_PART,
  seriesCatalog: SERIES_CATALOG,
  defaultWatchedParts: DEFAULT_WATCHED_PARTS,
  kantoStores: KANTO_STORES,
  kantoStoreNumbers: KANTO_STORE_NUMBERS,
  kantoPrefectures: KANTO_PREFECTURES,
  tokyoStores: KANTO_STORES,
  tokyoStoreNumbers: KANTO_STORE_NUMBERS,
  modelPartNumbers: MODEL_PART_NUMBERS,
  endpoints: ENDPOINTS,
  defaults: DEFAULTS,
};
