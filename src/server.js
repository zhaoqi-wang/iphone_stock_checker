'use strict';

const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');

const { sendMacNotification, sendWebhookNotification, validateWebhookUrl } = require('./notifier');

const MAX_BODY_BYTES = 64 * 1024;
const SSE_PING_INTERVAL_MS = 20_000;

/** Pretty static aliases served through `serveStatic`. */
const STATIC_PATH_ALIASES = new Map([
  ['/history', '/history.html'],
  ['/history/', '/history.html'],
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

function sendText(res, statusCode, text) {
  const body = String(text);
  res.writeHead(statusCode, {
    'content-type': 'text/plain; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

/**
 * Basic CSRF guard for state-changing API calls.
 *
 * Modern browsers send `sec-fetch-site`; anything other than same-origin/none
 * is cross-site. When an `Origin` header is present it must match the Host we
 * are serving.
 */
function checkCsrf(req) {
  const fetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    return httpError(403, 'Cross-site request blocked');
  }

  const origin = req.headers.origin;
  if (origin !== undefined && origin !== null && String(origin).trim() !== '') {
    let originUrl;
    try {
      originUrl = new URL(String(origin).trim());
    } catch (error) {
      return httpError(403, 'Origin mismatch');
    }

    const host = String(req.headers.host || '').trim().toLowerCase();
    if (!host || originUrl.host.toLowerCase() !== host) {
      return httpError(403, 'Origin mismatch');
    }
  }

  return null;
}

/** Read and JSON-parse a request body (max 64KB by default). Empty body -> {}. */
function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    const hasJsonContentType = contentType.startsWith('application/json');
    const declaredLength = Number(req.headers['content-length'] || 0);
    const hasDeclaredBody = Number.isFinite(declaredLength) && declaredLength > 0;

    if (hasDeclaredBody && !hasJsonContentType) {
      // Drain the unread body so the connection can be reused/closed cleanly.
      if (typeof req.resume === 'function') req.resume();
      reject(httpError(415, 'Content-Type must be application/json'));
      return;
    }

    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      if (typeof req.resume === 'function') req.resume();
      reject(httpError(413, '请求体过大'));
      return;
    }

    const chunks = [];
    let size = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > maxBytes) {
        settled = true;
        chunks.length = 0;
        if (typeof req.resume === 'function') req.resume();
        reject(httpError(413, '请求体过大'));
        return;
      }
      chunks.push(chunk);
    });

    req.on('error', (error) => {
      if (settled) return;
      settled = true;
      reject(httpError(400, (error && error.message) || '读取请求体失败'));
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (raw === '') {
        resolve({});
        return;
      }
      if (!hasJsonContentType) {
        reject(httpError(415, 'Content-Type must be application/json'));
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(httpError(400, '请求体必须是 JSON 对象'));
          return;
        }
        resolve(parsed);
      } catch (error) {
        reject(httpError(400, '请求体不是合法的 JSON'));
      }
    });
  });
}

function resolveStaticPath(publicDir, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch (error) {
    return null;
  }

  if (decoded.includes('\0')) return null;

  const relative = decoded === '/' ? '/index.html' : decoded;
  const root = path.resolve(publicDir);
  const target = path.resolve(root, `.${relative}`);

  if (target !== root && !target.startsWith(root + path.sep)) return null;
  return target;
}

async function serveStatic(req, res, publicDir, pathname) {
  const target = resolveStaticPath(publicDir, pathname);
  if (!target) {
    sendText(res, 403, 'Forbidden');
    return;
  }

  let filePath = target;
  try {
    const stats = await fs.stat(filePath);
    if (stats.isDirectory()) {
      filePath = path.join(filePath, 'index.html');
    }
  } catch (error) {
    sendText(res, 404, 'Not Found');
    return;
  }

  let data;
  try {
    data = await fs.readFile(filePath);
  } catch (error) {
    sendText(res, 404, 'Not Found');
    return;
  }

  const contentType = MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
  res.writeHead(200, {
    'content-type': contentType,
    'content-length': data.length,
    'cache-control': path.extname(filePath) === '.html' ? 'no-cache' : 'public, max-age=60',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  res.end(data);
}

function handleStream(req, res, monitor) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  let closed = false;
  let pingTimer = null;

  const write = (chunk) => {
    if (closed) return;
    try {
      res.write(chunk);
    } catch (error) {
      cleanup();
    }
  };

  const sendEvent = (event, data) => {
    write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  const onState = (state) => sendEvent('state', state);
  const onRestock = (payload) => sendEvent('restock', payload);
  const onHistory = (payload) => sendEvent('history', payload);

  sendEvent('state', monitor.getState());
  if (closed) return;

  monitor.on('state', onState);
  monitor.on('restock', onRestock);
  monitor.on('history', onHistory);

  pingTimer = setInterval(() => write(': ping\n\n'), SSE_PING_INTERVAL_MS);
  if (pingTimer && typeof pingTimer.unref === 'function') pingTimer.unref();

  function cleanup() {
    if (closed) return;
    closed = true;
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    monitor.off('state', onState);
    monitor.off('restock', onRestock);
    monitor.off('history', onHistory);
  }

  req.on('close', cleanup);
  req.on('error', cleanup);
  res.on('close', cleanup);
  res.on('error', cleanup);
}

async function handleApi(req, res, monitor, pathname, allowPrivateWebhook = false) {
  if (pathname === '/api/state') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { ok: false, message: '仅支持 GET' });
      return true;
    }
    sendJson(res, 200, monitor.getState());
    return true;
  }

  if (pathname === '/api/history') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { ok: false, message: '仅支持 GET' });
      return true;
    }
    sendJson(res, 200, monitor.getHistoryPayload());
    return true;
  }

  if (pathname === '/api/history/clear-simulated') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, message: '仅支持 POST' });
      return true;
    }

    const csrfError = checkCsrf(req);
    if (csrfError) {
      sendJson(res, 403, { ok: false, message: csrfError.message });
      return true;
    }

    // Body is optional (`{}` / empty / absent are all accepted); reading it
    // also drains the socket so the connection stays reusable.
    await readJsonBody(req);

    sendJson(res, 200, monitor.clearSimulatedHistory());
    return true;
  }

  if (pathname === '/api/stream') {
    if (req.method !== 'GET') {
      sendJson(res, 405, { ok: false, message: '仅支持 GET' });
      return true;
    }
    handleStream(req, res, monitor);
    return true;
  }

  if (pathname === '/api/refresh') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, message: '仅支持 POST' });
      return true;
    }
    const result = await monitor.checkNow({ manual: true });
    sendJson(res, 200, { ok: result.ok, message: result.message, state: result.state });
    return true;
  }

  if (pathname === '/api/settings') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, message: '仅支持 POST' });
      return true;
    }
    const body = await readJsonBody(req);
    try {
      const state = monitor.updateSettings(body);
      sendJson(res, 200, { ok: true, state });
    } catch (error) {
      sendJson(res, error.statusCode || 400, {
        ok: false,
        message: error.message || '设置更新失败',
      });
    }
    return true;
  }

  if (pathname === '/api/simulate') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, message: '仅支持 POST' });
      return true;
    }
    const body = await readJsonBody(req);
    const result = await monitor.simulateRestock(body);
    if (!result.ok) {
      sendJson(res, 400, { ok: false, message: result.message, state: result.state });
      return true;
    }
    sendJson(res, 200, { ok: true, state: result.state });
    return true;
  }

  if (pathname === '/api/test-webhook') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, message: '仅支持 POST' });
      return true;
    }
    const body = await readJsonBody(req);
    const rawChannel =
      typeof body.channel === 'string' ? body.channel.trim().toLowerCase() : '';
    const channel =
      rawChannel === 'mac' || rawChannel === 'macnotify' || rawChannel === 'mac_notify'
        ? 'mac'
        : 'webhook';

    if (channel === 'mac') {
      const result = await sendMacNotification({
        title: 'iPhone 库存监控测试通知',
        subtitle: 'Kanto Apple Store',
        message: '如果你看到这条通知，说明 macOS 系统通知已正常工作。',
      });
      sendJson(res, 200, { ok: result.ok, message: result.message });
      return true;
    }

    const webhookUrl =
      (typeof body.webhookUrl === 'string' && body.webhookUrl.trim()) ||
      monitor.webhookUrl ||
      '';

    if (!webhookUrl) {
      sendJson(res, 200, { ok: false, message: '未配置 Webhook 地址' });
      return true;
    }

    const validation = validateWebhookUrl(webhookUrl, {
      allowEmpty: false,
      allowPrivate: allowPrivateWebhook,
    });
    if (!validation.ok) {
      sendJson(res, 400, { ok: false, message: validation.message });
      return true;
    }

    const result = await sendWebhookNotification({
      webhookUrl: validation.url,
      title: 'iPhone 库存监控测试通知',
      message: '这是一条测试消息，用于验证 Webhook 配置是否正确。',
      alerts: [],
      allowPrivate: allowPrivateWebhook,
    });
    sendJson(res, 200, { ok: result.ok, message: result.message });
    return true;
  }

  return false;
}

/**
 * Create (but do not listen on) the dashboard HTTP server.
 */
function createAppServer({
  monitor,
  publicDir = path.join(__dirname, '..', 'public'),
  allowPrivateWebhook,
} = {}) {
  if (!monitor || typeof monitor.getState !== 'function') {
    throw new TypeError('createAppServer requires a monitor instance');
  }

  const allowPrivate =
    allowPrivateWebhook === undefined || allowPrivateWebhook === null
      ? Boolean(monitor.allowPrivateWebhook)
      : Boolean(allowPrivateWebhook);

  const server = http.createServer((req, res) => {
    let url;
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1');
    } catch (error) {
      sendJson(res, 400, { ok: false, message: 'Malformed request URL' });
      return;
    }
    const pathname = url.pathname;

    if (pathname.startsWith('/api/')) {
      if (req.method === 'POST') {
        const csrfError = checkCsrf(req);
        if (csrfError) {
          sendJson(res, 403, { ok: false, message: csrfError.message });
          return;
        }
      }

      handleApi(req, res, monitor, pathname, allowPrivate)
        .then((handled) => {
          if (!handled) sendJson(res, 404, { ok: false, message: '未知接口' });
        })
        .catch((error) => {
          if (res.headersSent) {
            try {
              res.end();
            } catch (ignored) {
              /* noop */
            }
            return;
          }
          sendJson(res, error.statusCode || 500, {
            ok: false,
            message: error.message || '服务器内部错误',
          });
        });
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendText(res, 405, 'Method Not Allowed');
      return;
    }

    serveStatic(req, res, publicDir, STATIC_PATH_ALIASES.get(pathname) || pathname).catch((error) => {
      if (!res.headersSent) sendText(res, 500, 'Internal Server Error');
    });
  });

  server.on('clientError', (error, socket) => {
    if (socket && !socket.destroyed) {
      socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    }
  });

  return server;
}

module.exports = {
  createAppServer,
  checkCsrf,
  readJsonBody,
  MAX_BODY_BYTES,
  MIME_TYPES,
  STATIC_PATH_ALIASES,
};
