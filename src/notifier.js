'use strict';

const childProcess = require('node:child_process');
const net = require('node:net');

const MAC_NOTIFY_TIMEOUT_MS = 10_000;

const BLOCKED_HOSTNAMES = new Set(['localhost', 'metadata.google.internal']);

/**
 * Send a native macOS notification through osascript.
 *
 * Arguments are passed via argv (never interpolated into a shell string), so
 * notification text cannot break out of the AppleScript.
 */
async function sendMacNotification({
  title = 'iPhone 库存提醒',
  subtitle = '',
  message = '',
  execFileImpl = childProcess.execFile,
} = {}) {
  if (process.platform !== 'darwin') {
    return { ok: false, skipped: true, message: '非 macOS 平台，已跳过系统通知' };
  }

  const script = [
    '-e',
    'on run argv',
    '-e',
    'display notification (item 2 of argv) with title (item 1 of argv) subtitle (item 3 of argv) sound name "Glass"',
    '-e',
    'end run',
  ];

  // `--` terminates option parsing so a hostile title can never be treated as
  // an osascript flag.
  const args = [
    ...script,
    '--',
    String(title || ''),
    String(message || ''),
    String(subtitle || ''),
  ];

  return new Promise((resolve) => {
    let settled = false;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      resolve(payload);
    };

    let child;
    try {
      child = execFileImpl(
        'osascript',
        args,
        { timeout: MAC_NOTIFY_TIMEOUT_MS },
        (error, stdout, stderr) => {
          if (error) {
            finish({
              ok: false,
              message: `系统通知发送失败：${error.message || stderr || '未知错误'}`,
            });
            return;
          }
          finish({ ok: true, message: '系统通知已发送' });
        },
      );
    } catch (error) {
      finish({ ok: false, message: `系统通知发送失败：${error.message || '未知错误'}` });
      return;
    }

    if (child && typeof child.on === 'function') {
      child.on('error', (error) => {
        finish({ ok: false, message: `系统通知发送失败：${error.message || '未知错误'}` });
      });
    }
  });
}

function parseUrlSafe(raw) {
  try {
    return new URL(String(raw));
  } catch (error) {
    return null;
  }
}

function hostMatches(hostname, ...names) {
  const host = String(hostname || '').toLowerCase();
  if (!host) return false;
  return names.some((name) => host === name || host.endsWith(`.${name}`));
}

function isDiscordUrl(url) {
  const parsed = parseUrlSafe(url);
  if (!parsed) return false;
  return (
    hostMatches(parsed.hostname, 'discord.com', 'discordapp.com') &&
    parsed.pathname.toLowerCase().startsWith('/api/webhooks/')
  );
}

function isFeishuUrl(url) {
  const parsed = parseUrlSafe(url);
  if (!parsed) return false;
  return (
    hostMatches(parsed.hostname, 'open.feishu.cn', 'open.larksuite.com') &&
    parsed.pathname.toLowerCase().startsWith('/open-apis/bot/')
  );
}

function isNtfyUrl(url) {
  const parsed = parseUrlSafe(url);
  if (!parsed) return false;
  return hostMatches(parsed.hostname, 'ntfy.sh');
}

const BARK_FALLBACK_OPEN_URL = 'https://www.apple.com/jp/shop/buy-iphone/iphone-duo';

/**
 * Detect a Bark (iOS) push target: the official `api.day.app` hosts (plus
 * self-hosted `*.day.app` domains), or any host exposing the `/push` endpoint
 * with a `device_key` query parameter.
 */
function isBarkUrl(rawUrl) {
  const parsed = parseUrlSafe(rawUrl);
  if (!parsed) return false;
  if (hostMatches(parsed.hostname, 'day.app')) return true;
  const pathname = String(parsed.pathname || '').toLowerCase();
  return pathname.endsWith('/push') && parsed.searchParams.has('device_key');
}

/**
 * Normalize a Bark target URL down to `https://host/<device_key>`.
 *
 * Bark Server (`Finb/bark-server`) lets path segments (`/:device_key/:body` or
 * `/:device_key/:title/:body`) override the JSON `title`/`body`, and the Bark
 * iOS app copy button hands users
 * `https://api.day.app/<device_key>/这里改成你自己的推送内容`. Keeping those
 * trailing segments would silently replace our alert title/body, so we strip
 * everything after the device key while preserving the query string (which
 * carries overrides such as `?level=critical&call=1&sound=alarm`).
 *
 * `bark.day.app` is Bark's static documentation host and answers POST with
 * HTTP 405, while `api.day.app` is the real push API. Users frequently copy
 * `https://bark.day.app/<device_key>` by mistake, so rewrite the host to keep
 * the target functional.
 */
function normalizeBarkTargetUrl(rawUrl) {
  const parsed = parseUrlSafe(rawUrl);
  if (!parsed) return rawUrl;
  if (String(parsed.hostname || '').toLowerCase() === 'bark.day.app') {
    parsed.hostname = 'api.day.app';
  }
  if (!hostMatches(parsed.hostname, 'day.app')) return parsed.toString();
  if (String(parsed.pathname || '').toLowerCase() === '/push') return parsed.toString();

  const segments = String(parsed.pathname || '')
    .split('/')
    .filter((segment) => segment !== '');
  if (segments.length === 0) return parsed.toString();

  parsed.pathname = `/${segments[0]}`;
  return parsed.toString();
}

/** Read a JSON body without ever throwing (Bark 反序列化失败/空响应时保持原样). */
async function readJsonSafely(response) {
  if (!response || typeof response.json !== 'function') return null;
  try {
    return await response.json();
  } catch (error) {
    return null;
  }
}

/** RFC 2047 encode a header value when it contains non-ASCII characters. */
function encodeHeaderValue(value) {
  const safeValue = String(value === null || value === undefined ? '' : value);
  // Printable ASCII only -> keep it readable.
  if (/^[\x20-\x7e]*$/.test(safeValue)) return safeValue;
  return `=?UTF-8?B?${Buffer.from(safeValue, 'utf8').toString('base64')}?=`;
}

// -------------------------------------------------------------------------
// Webhook URL validation (basic SSRF hardening)
// -------------------------------------------------------------------------

function isPrivateIPv4(ip) {
  if (!net.isIPv4(ip)) return false;
  const octets = ip.split('.').map((part) => Number(part));
  const [a, b] = octets;
  if (a === 127) return true; // loopback 127.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 169 && b === 254) return true; // link-local 169.254.0.0/16
  if (a === 0) return true; // unspecified 0.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  return false;
}

/** Expand an IPv6 address to 16 bytes, or null when unparsable. */
function ipv6ToBytes(rawIp) {
  let addr = String(rawIp || '').trim().toLowerCase();
  if (addr.startsWith('[') && addr.endsWith(']')) addr = addr.slice(1, -1);
  if (addr.includes('%')) addr = addr.slice(0, addr.indexOf('%'));
  if (!net.isIPv6(addr)) return null;

  // Peel off an embedded IPv4 tail (e.g. ::ffff:192.168.0.1).
  let ipv4Groups = [];
  const lastColon = addr.lastIndexOf(':');
  const maybeV4 = addr.slice(lastColon + 1);
  if (maybeV4.includes('.')) {
    if (!net.isIPv4(maybeV4)) return null;
    const o = maybeV4.split('.').map((part) => Number(part));
    ipv4Groups = [((o[0] << 8) | o[1]).toString(16), ((o[2] << 8) | o[3]).toString(16)];
    addr = addr.slice(0, lastColon + 1);
  }

  const doubleColon = addr.indexOf('::');
  const head = doubleColon === -1 ? addr : addr.slice(0, doubleColon);
  const tail = doubleColon === -1 ? '' : addr.slice(doubleColon + 2);
  const headGroups = head ? head.split(':').filter((group) => group !== '') : [];
  const tailGroups = tail ? tail.split(':').filter((group) => group !== '') : [];

  const missing = 8 - (headGroups.length + tailGroups.length + ipv4Groups.length);
  if (missing < 0) return null;

  const groups =
    doubleColon === -1
      ? [...headGroups, ...ipv4Groups]
      : [
          ...headGroups,
          ...new Array(missing).fill('0'),
          ...tailGroups,
          ...ipv4Groups,
        ];
  if (groups.length !== 8) return null;

  const bytes = new Uint8Array(16);
  for (let index = 0; index < 8; index += 1) {
    const value = parseInt(groups[index] || '0', 16);
    if (!Number.isInteger(value) || value < 0 || value > 0xffff) return null;
    bytes[index * 2] = value >> 8;
    bytes[index * 2 + 1] = value & 0xff;
  }
  return bytes;
}

function isPrivateIPv6(ip) {
  const bytes = ipv6ToBytes(ip);
  if (!bytes) return false;

  const leadingZero = bytes.slice(0, 15).every((byte) => byte === 0);
  // :: and ::1
  if (leadingZero && (bytes[15] === 0 || bytes[15] === 1)) return true;
  // fc00::/7 unique local
  if ((bytes[0] & 0xfe) === 0xfc) return true;
  // fe80::/10 link local
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80) return true;
  // ::ffff:0:0/96 IPv4-mapped
  const mapped =
    bytes.slice(0, 10).every((byte) => byte === 0) && bytes[10] === 0xff && bytes[11] === 0xff;
  if (mapped) {
    return isPrivateIPv4(`${bytes[12]}.${bytes[13]}.${bytes[14]}.${bytes[15]}`);
  }
  return false;
}

/**
 * Validate a user supplied webhook URL and reject loopback/private targets
 * unless `allowPrivate` is explicitly enabled.
 *
 * @returns {{ ok: true, url: string } | { ok: false, message: string }}
 */
function validateWebhookUrl(rawUrl, { allowEmpty = false, allowPrivate = false } = {}) {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';

  if (trimmed === '') {
    if (allowEmpty) return { ok: true, url: '' };
    return { ok: false, message: 'Webhook URL 不能为空' };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (error) {
    return { ok: false, message: 'Webhook URL 不是合法的 URL' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, message: 'Webhook URL 仅支持 http/https' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, message: 'Webhook URL 不能包含用户名或密码' };
  }

  if (!allowPrivate) {
    let host = String(parsed.hostname || '').toLowerCase();
    if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
    if (host.endsWith('.')) host = host.slice(0, -1);

    if (host === '') {
      return { ok: false, message: 'Webhook URL 主机名无效' };
    }

    if (
      BLOCKED_HOSTNAMES.has(host) ||
      host.endsWith('.localhost') ||
      host.endsWith('.local')
    ) {
      return { ok: false, message: 'Webhook URL 不能指向本地或私有地址' };
    }

    if (net.isIPv4(host) && isPrivateIPv4(host)) {
      return { ok: false, message: 'Webhook URL 不能指向本地或私有地址' };
    }

    if (net.isIPv6(host) && isPrivateIPv6(host)) {
      return { ok: false, message: 'Webhook URL 不能指向本地或私有地址' };
    }
  }

  return { ok: true, url: parsed.toString() };
}

function buildWebhookPayload({ webhookUrl, title, message, alerts }) {
  if (isDiscordUrl(webhookUrl)) {
    return {
      payload: { content: `**${title}**\n${message}` },
      headers: { 'content-type': 'application/json' },
    };
  }

  if (isFeishuUrl(webhookUrl)) {
    return {
      payload: { msg_type: 'text', content: { text: `${title}\n${message}` } },
      headers: { 'content-type': 'application/json' },
    };
  }

  if (isNtfyUrl(webhookUrl)) {
    return {
      payload: message,
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        Title: encodeHeaderValue(title),
      },
    };
  }

  if (isBarkUrl(webhookUrl)) {
    const parsed = parseUrlSafe(webhookUrl);
    const params = parsed ? parsed.searchParams : new URLSearchParams();
    // Query parameters on the Bark URL always win over our defaults, so users
    // can tune level/sound/group/url (and shortcuts like `call`/`icon`)
    // without touching the JSON payload.
    const override = (key, fallback) => {
      const value = params.get(key);
      return value === null || value === '' ? fallback : value;
    };
    const firstAlert = alerts && alerts.length > 0 ? alerts[0] : null;

    return {
      targetUrl: normalizeBarkTargetUrl(webhookUrl),
      payload: {
        title: String(title || ''),
        body: String(message || ''),
        group: override('group', 'iphone-duo-stock'),
        // `timeSensitive` breaks through iOS Focus modes and notification
        // summaries, which a restock alert needs.
        level: override('level', 'timeSensitive'),
        sound: override('sound', 'bell'),
        isArchive: override('isArchive', '1'),
        // Tapping the push notification opens the Apple JP buy page directly.
        url: override('url', (firstAlert && firstAlert.buyUrl) || BARK_FALLBACK_OPEN_URL),
      },
      headers: { 'content-type': 'application/json' },
    };
  }

  // Slack / Bark / generic webhook.
  return {
    payload: {
      text: `${title}\n${message}`,
      title,
      body: message,
      alerts: alerts || [],
      timestamp: new Date().toISOString(),
    },
    headers: { 'content-type': 'application/json' },
  };
}

/**
 * POST a restock notification to a user supplied webhook.
 * Friendly payload shapes for Discord / Feishu-Lark / ntfy / Slack-Bark.
 */
async function sendWebhookNotification({
  webhookUrl,
  title = 'iPhone 库存提醒',
  message = '',
  alerts = [],
  fetchImpl = global.fetch,
  allowPrivate = false,
} = {}) {
  if (!webhookUrl || typeof webhookUrl !== 'string') {
    return { ok: false, skipped: true, message: '未配置 Webhook 地址' };
  }

  const validation = validateWebhookUrl(webhookUrl, { allowEmpty: false, allowPrivate });
  if (!validation.ok) {
    const error = new Error(validation.message);
    error.code = 'INVALID_WEBHOOK';
    error.statusCode = 400;
    throw error;
  }

  if (typeof fetchImpl !== 'function') {
    return { ok: false, message: '当前环境不支持 fetch，无法发送 Webhook' };
  }

  const safeUrl = validation.url;
  const { payload, headers, targetUrl } = buildWebhookPayload({
    webhookUrl: safeUrl,
    title,
    message,
    alerts,
  });
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  // Bark needs its device-key path normalized; everything else posts to safeUrl.
  const requestUrl = targetUrl || safeUrl;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);

  try {
    const response = await fetchImpl(requestUrl, {
      method: 'POST',
      headers,
      body,
      // Never follow redirects: a 302 could bounce the request to an internal host.
      redirect: 'error',
      signal: controller.signal,
    });

    const status = Number(response && response.status) || 0;
    if (response && response.ok === false) {
      return { ok: false, status, message: `Webhook 返回 HTTP ${status}` };
    }

    // Bark answers HTTP 200 even on failure (`{ code: 400, message: "failed to get device token" }`),
    // so the JSON body has to be inspected too.
    if (isBarkUrl(requestUrl)) {
      const data = await readJsonSafely(response);
      const rawCode = data && typeof data === 'object' ? data.code : null;
      const code = rawCode === null || rawCode === undefined ? null : Number(rawCode);
      if (code !== null && Number.isFinite(code) && code !== 200) {
        return {
          ok: false,
          status,
          message: `Bark 返回错误：${data.message || data.code}`,
        };
      }
    }

    return { ok: true, status, message: `Webhook 通知已发送（HTTP ${status || 200}）` };
  } catch (error) {
    const aborted = error && (error.name === 'AbortError' || error.code === 'ABORT_ERR');
    return {
      ok: false,
      message: aborted
        ? 'Webhook 请求超时'
        : `Webhook 发送失败：${(error && error.message) || '未知错误'}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  sendMacNotification,
  sendWebhookNotification,
  buildWebhookPayload,
  validateWebhookUrl,
  isDiscordUrl,
  isFeishuUrl,
  isNtfyUrl,
  isBarkUrl,
  normalizeBarkTargetUrl,
  encodeHeaderValue,
};
