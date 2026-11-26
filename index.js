'use strict';

const path = require('node:path');

const { StockMonitor } = require('./src/monitor');
const { createAppServer } = require('./src/server');
const { MODELS, KANTO_STORES } = require('./src/config');

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT) || 3000;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

if (!LOOPBACK_HOSTS.has(String(HOST).toLowerCase())) {
  console.warn(
    `[monitor] 警告：HOST=${HOST} 不是本地回环地址，监控面板将暴露在网络上，请确认这是有意为之。`,
  );
}

const monitorOptions = {
  // Settings saved from the dashboard survive restarts; env vars below only
  // override them when explicitly set.
  settingsFile: path.join(__dirname, '.settings.local.json'),
  // Restock session history survives restarts (append-only, git-ignored).
  historyFile: path.join(__dirname, '.restock-history.local.json'),
};

if (process.env.MAC_NOTIFY !== undefined) {
  monitorOptions.macNotify = ['1', 'true', 'yes'].includes(
    String(process.env.MAC_NOTIFY).toLowerCase(),
  );
}

if (process.env.WEBHOOK_URL !== undefined) {
  monitorOptions.webhookUrl = process.env.WEBHOOK_URL;
}

const monitor = new StockMonitor(monitorOptions);

/**
 * Mask a webhook URL so the startup banner can say "configured" without
 * printing a Bark device key / Discord token to terminal logs or screenshots.
 */
function maskWebhookUrl(rawUrl) {
  const raw = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!raw) return '';

  let parsed;
  try {
    parsed = new URL(raw);
  } catch (error) {
    return '（地址无法解析）';
  }

  // Keep scheme + host (useful for telling Bark from Discord) and replace every
  // path segment and query value, which is where the secret lives.
  const maskedPath = parsed.pathname
    .split('/')
    .map((segment) => (segment === '' ? '' : '****'))
    .join('/');

  for (const key of new Set(parsed.searchParams.keys())) {
    parsed.searchParams.set(key, '***');
  }
  parsed.username = '';
  parsed.password = '';

  return `${parsed.protocol}//${parsed.host}${maskedPath}${parsed.search}`;
}

const server = createAppServer({
  monitor,
  publicDir: path.join(__dirname, 'public'),
});

let shuttingDown = false;

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;

  console.log(`\n[monitor] 收到 ${signal}，正在优雅退出…`);
  monitor.stop();

  server.close(() => {
    console.log('[monitor] HTTP 服务已关闭，再见 👋');
    process.exit(0);
  });

  // Drop lingering keep-alive / SSE sockets so Ctrl+C exits immediately.
  if (typeof server.closeAllConnections === 'function') server.closeAllConnections();

  // Safety net if some socket keeps the server open.
  setTimeout(() => process.exit(0), 3000).unref();
}

server.on('error', (error) => {
  console.error(`[monitor] HTTP 服务启动失败：${error.message}`);
  monitor.stop();
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const url = `http://${HOST}:${PORT}`;
  console.log('');
  console.log('==========================================================');
  console.log('  🇯🇵  Kanto Apple Store · iPhone 18 Pro / Pro Max & iPhone Duo 库存监控');
  console.log('==========================================================');
  console.log(`  面板地址 : ${url}`);
  console.log(`  历史看板 : ${url}/history`);
  console.log(`  轮询间隔 : ${monitor.intervalSec} 秒`);
  console.log(
    `  Bark/Webhook : ${monitor.webhookUrl ? `已配置 (${maskWebhookUrl(monitor.webhookUrl)})` : '未配置'}`,
  );
  console.log(`  请求预算 : 20 容量 / 每 60s 恢复 1 次`);
  console.log(
    `  已选监控 : ${monitor.watchedParts.length} / ${MODELS.length} 款（每轮 ${monitor._requestCost()} 个请求）`,
  );
  console.log('');
  console.log('  监控型号（可在面板中随时调整）：');
  for (const model of monitor.models) {
    console.log(`    • ${model.partNumber}  ${model.name}  ${model.priceFormatted}`);
  }
  console.log('');
  console.log(`  支持机型（共 ${MODELS.length} 款）：iPhone Duo / iPhone 18 Pro / iPhone 18 Pro Max`);
  console.log('');
  console.log('  监控门店（关东圈 6 家）：');
  for (const store of KANTO_STORES) {
    console.log(
      `    • ${store.storeNumber}  ${store.displayName}  ${store.state}${store.city} ${store.address}`,
    );
  }
  console.log('');
  console.log('  按 Ctrl+C 退出');
  console.log('==========================================================');
  console.log('');
});

monitor.start();

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
