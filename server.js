'use strict';

// Napture Extension Shop server (shop.napture.xyz).
// Plain Node.js, no npm dependencies. Serves the public shop pages, the
// extension zip download, the publish form and the admin panel at /admin.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { loadConfig, loadEnvFile, PUBLIC_DIR } = require('./lib/config');
const { Store } = require('./lib/store');
const {
  SessionStore,
  parseCookies,
  serializeSessionCookie,
  clearSessionCookie,
  safeEqual,
  COOKIE_NAME,
  DEV_COOKIE_NAME,
  DEV_COOKIE_PATH
} = require('./lib/sessions');
const {
  validateExtensionFields,
  validateAdminAccount,
  validateAdminPassword,
  validateDeveloperAccount,
  validateDeveloperEmail,
  isValidSlug,
  cleanText,
  composeAuthorList
} = require('./lib/validation');
const { validateScreenshot, validateExtensionZip, safeDownloadName, extForScreenshot } = require('./lib/uploads');
const { parseMultipart, getBoundary, MultipartError } = require('./lib/multipart');
const { createRateLimiter } = require('./lib/rate-limit');
const { verifyTurnstile } = require('./lib/turnstile');
const auth = require('./lib/auth');
const totp = require('./lib/totp');
const qr = require('./lib/qr');
const pages = require('./lib/pages');
const adminPages = require('./lib/admin-pages');
const developerPages = require('./lib/developer-pages');
const developersLib = require('./lib/developers');
const { createEmailService } = require('./lib/emails');
const { hasAcceptedPolicy, policyCookie } = require('./lib/policy');
const webauthn = require('./lib/webauthn');

const MAX_FORM_BYTES = 64 * 1024;
const LIFECYCLE_DAY_MS = 24 * 60 * 60 * 1000;
const DEVELOPER_LIFECYCLE_INTERVAL_MS = LIFECYCLE_DAY_MS;
const UPLOAD_NAME_PATTERN = /^[a-f0-9]{32}\.(zip|png|jpg|webp)$/;
const MEDIA_NAME_PATTERN = /^[a-f0-9]{32}\.(png|jpg|webp)$/;
const ROBOTS_TXT = 'User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /admin/\nDisallow: /developer\nDisallow: /developer/\nDisallow: /api/\n';
const DEV_COOKIE_OPTIONS = { name: DEV_COOKIE_NAME, path: DEV_COOKIE_PATH };

const CONTENT_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8'
};

const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

function contentSecurityPolicy(config) {
  const turnstileScript = config.turnstileEnabled ? ' https://challenges.cloudflare.com' : '';
  const turnstileFrame = config.turnstileEnabled ? 'https://challenges.cloudflare.com' : "'none'";
  return [
    "default-src 'self'",
    `script-src 'self'${turnstileScript}`,
    "style-src 'self'",
    "img-src 'self' data: https://api.producthunt.com",
    "font-src 'self'",
    "connect-src 'self'",
    `frame-src ${turnstileFrame}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'"
  ].join('; ');
}

function setSecurityHeaders(res, config, pathname) {
  res.setHeader('Content-Security-Policy', contentSecurityPolicy(config));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (pathname === '/admin' || pathname.startsWith('/admin/') || pathname === '/developer' || pathname.startsWith('/developer/')) {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  }
}

function sendJson(res, status, body, headers = {}) {
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', Buffer.byteLength(payload));
  for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
  res.end(payload);
}

function sendHtml(res, status, html, method = 'GET', headers = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', Buffer.byteLength(html));
  for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
  res.end(method === 'HEAD' ? undefined : html);
}

function sendText(res, status, text, contentType = 'text/plain; charset=utf-8', method = 'GET', headers = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', Buffer.byteLength(text));
  for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
  res.end(method === 'HEAD' ? undefined : text);
}

function redirect(res, location, headers = {}) {
  res.statusCode = 303;
  res.setHeader('Location', location);
  res.setHeader('Cache-Control', 'no-store');
  for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
  res.end();
}

function sendMethodNotAllowed(res, allow) {
  res.statusCode = 405;
  res.setHeader('Allow', allow);
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end('Method not allowed');
}

function formatWait(seconds) {
  if (seconds >= 90) return `${Math.ceil(seconds / 60)} minutes`;
  if (seconds >= 60) return 'about a minute';
  return `${seconds} seconds`;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        settled = true;
        const error = new Error('Payload too large');
        error.code = 'PAYLOAD_TOO_LARGE';
        reject(error);
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
}

function normalizeIp(value) {
  let ip = typeof value === 'string' ? value.trim() : '';
  if (!ip) return '';
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (ip.startsWith('[') && ip.includes(']')) ip = ip.slice(1, ip.indexOf(']'));
  ip = ip.split('%')[0];
  return ip.slice(0, 64);
}

function clientIp(req) {
  const cf = req.headers['cf-connecting-ip'];
  if (typeof cf === 'string' && cf.trim()) return normalizeIp(cf) || 'unknown';
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) return normalizeIp(forwarded.split(',')[0]) || 'unknown';
  return normalizeIp(req.socket && req.socket.remoteAddress) || 'unknown';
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
  const normalized = path.posix.normalize(relative);
  if (!normalized.startsWith('/') || normalized.includes('..')) return null;
  const root = path.resolve(publicDir);
  const target = path.resolve(root, `.${normalized}`);
  if (target !== root && !target.startsWith(root + path.sep)) return null;
  return target;
}

async function serveStaticFile(req, res, publicDir, pathname) {
  const target = resolveStaticPath(publicDir, pathname);
  if (!target) return false;
  let stat;
  try {
    stat = await fs.promises.stat(target);
  } catch (error) {
    return false;
  }
  if (!stat.isFile()) return false;
  const ext = path.extname(target).toLowerCase();
  const type = CONTENT_TYPES[ext];
  if (!type) return false;
  res.statusCode = 200;
  res.setHeader('Content-Type', type);
  res.setHeader('Content-Length', stat.size);
  const revalidate = ext === '.css' || ext === '.js' || ext === '.json';
  res.setHeader('Cache-Control', revalidate ? 'no-cache' : 'public, max-age=300');
  if (req.method === 'HEAD') {
    res.end();
    return true;
  }
  await new Promise((resolve) => {
    const stream = fs.createReadStream(target);
    stream.on('error', () => {
      if (!res.headersSent) res.statusCode = 500;
      res.end();
      resolve();
    });
    res.on('finish', resolve);
    stream.pipe(res);
  });
  return true;
}

function fieldValue(fields, name) {
  const value = fields ? fields[name] : undefined;
  if (Array.isArray(value)) return value.length ? value[0] : '';
  return typeof value === 'string' ? value : '';
}

function fieldList(fields, name) {
  const value = fields ? fields[name] : undefined;
  if (Array.isArray(value)) return value;
  return typeof value === 'string' && value ? [value] : [];
}

function nonEmptyFiles(files, field) {
  return files.filter((file) => file.field === field && !(file.filename === '' && file.data.length === 0));
}

function formValues(fields) {
  return {
    name: fieldValue(fields, 'name'),
    author: fieldValue(fields, 'author'),
    email: fieldValue(fields, 'email'),
    emailPublic: fieldValue(fields, 'emailPublic') === 'yes',
    bio: fieldValue(fields, 'bio'),
    description: fieldValue(fields, 'description'),
    category: fieldValue(fields, 'category'),
    version: fieldValue(fields, 'version'),
    githubUrl: fieldValue(fields, 'githubUrl'),
    license: fieldValue(fields, 'license')
  };
}

function extensionFieldValues(record) {
  return {
    name: record.name || '',
    author: record.author || '',
    email: record.email || '',
    emailPublic: Boolean(record.emailPublic),
    bio: record.bio || '',
    description: record.description || '',
    category: record.category || '',
    version: record.version || '',
    githubUrl: record.githubUrl || '',
    license: record.license || 'NONE'
  };
}

async function parseRequest(req, limit) {
  const contentType = String(req.headers['content-type'] || '');
  const declared = Number.parseInt(String(req.headers['content-length'] || ''), 10);
  if (Number.isFinite(declared) && declared > limit) {
    req.resume();
    const error = new Error('Payload too large');
    error.code = 'PAYLOAD_TOO_LARGE';
    throw error;
  }
  const raw = await readBody(req, limit);
  const boundary = getBoundary(contentType);
  if (boundary !== null) {
    return parseMultipart(raw, boundary);
  }
  if (/^application\/x-www-form-urlencoded\b/i.test(contentType)) {
    const params = new URLSearchParams(raw.toString('utf8'));
    const fields = {};
    for (const [key, value] of params) {
      if (Object.prototype.hasOwnProperty.call(fields, key)) {
        const existing = fields[key];
        fields[key] = Array.isArray(existing) ? existing.concat(value) : [existing, value];
      } else {
        fields[key] = value;
      }
    }
    return { fields, files: [] };
  }
  if (contentType.trim() === '') {
    return { fields: {}, files: [] };
  }
  const error = new Error('Unsupported media type');
  error.code = 'UNSUPPORTED_MEDIA_TYPE';
  throw error;
}

function uploadPath(dataDir, name) {
  return path.join(dataDir, 'uploads', name);
}

function writeUpload(dataDir, buffer, ext) {
  const dir = path.join(dataDir, 'uploads');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const name = `${crypto.randomBytes(16).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(dir, name), buffer, { mode: 0o600 });
  return name;
}

function uploadsDirFor(dataDir) {
  return path.join(dataDir, 'uploads');
}

function extensionRecord(record, slug, nowIso, ownerId = null) {
  return {
    slug,
    ownerId: ownerId || null,
    name: record.name,
    author: record.author,
    email: record.email || '',
    emailPublic: Boolean(record.emailPublic),
    bio: record.bio,
    description: record.description,
    category: record.category,
    version: record.version,
    githubUrl: record.githubUrl || '',
    license: record.license || 'NONE',
    size: record.size,
    zipFile: record.zipFile,
    zipSha256: record.zipSha256 || '',
    screenshots: record.screenshots || [],
    manifestName: record.manifestName || '',
    manifestVersion: record.manifestVersion || '',
    status: 'published',
    draftReason: '',
    downloads: { total: 0, daily: {} },
    milestonesSent: [],
    createdAt: nowIso,
    updatedAt: nowIso,
    publishedAt: nowIso
  };
}

function createExtensionShopServer(options = {}) {
  const config = options.config || loadConfig(options.env || process.env);
  const now = options.now || (() => Date.now());
  const logger = options.logger || console;
  const publicDir = options.publicDir || PUBLIC_DIR;
  const dataDir = options.dataDir || config.dataDir;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const verifyTurnstileFn = options.verifyTurnstile || verifyTurnstile;
  const store = options.store || new Store({ file: path.join(dataDir, 'shop.json') });
  const emailService = createEmailService({ config, store, fetchImpl, logger, now });
  const sessions = new SessionStore({ now, ttlMs: config.sessionTtlMs });
  const uploadsDir = uploadsDirFor(dataDir);
  const maxUploadBodyBytes = config.maxZipBytes + config.maxScreenshots * config.maxScreenshotBytes + 2 * 1024 * 1024;

  const publishLimiter = createRateLimiter({
    max: config.publishRateMax,
    windowMs: config.publishRateWindowMs,
    now
  });
  const loginLimiter = createRateLimiter({
    max: config.loginRateMax,
    windowMs: config.loginRateWindowMs,
    now
  });
  const setupLimiter = createRateLimiter({ max: 20, windowMs: 15 * 60 * 1000, now });
  const loginFailures = new Map();
  const pendingBackupCodes = new Map();
  const devSessions = new SessionStore({ now, ttlMs: config.sessionTtlMs });
  const signupLimiter = createRateLimiter({ max: 10, windowMs: 15 * 60 * 1000, now });

  function isoNow() {
    return new Date(now()).toISOString();
  }

  function pendingCount() {
    return store.data.submissions.filter((sub) => sub.status === 'pending').length;
  }

  async function notifyNewSubmission(submission, developer) {
    if (!submission) return;
    await emailService.sendReviewNotification({ submission, developer });
  }

  function sessionCookie(id) {
    return serializeSessionCookie(id, config.sessionTtlMs / 1000);
  }

  function readSession(req) {
    const cookies = parseCookies(req.headers.cookie);
    return { cookieId: cookies[COOKIE_NAME] || null, session: sessions.get(cookies[COOKIE_NAME]) };
  }

  function ensureSession(req, res) {
    const { session } = readSession(req);
    if (session) return session;
    const fresh = sessions.create();
    res.setHeader('Set-Cookie', sessionCookie(fresh.id));
    return fresh;
  }

  function getFlash(req) {
    const { session } = readSession(req);
    if (!session || !session.flash) return { notice: '', errorMessage: '' };
    const flash = session.flash;
    session.flash = null;
    return { notice: flash.type === 'success' ? flash.message : '', errorMessage: flash.type === 'error' ? flash.message : '' };
  }

  function setFlash(req, type, message) {
    const { session } = readSession(req);
    if (session) session.flash = { type, message };
  }

  function verifyCsrf(req, fields) {
    const { session } = readSession(req);
    if (!session) return null;
    const token = fieldValue(fields, '_csrf');
    if (!safeEqual(token, session.csrf)) return null;
    return session;
  }

  function requireAdmin(req, res) {
    const admin = store.data.admin;
    if (!admin) {
      redirect(res, '/admin/setup');
      return null;
    }
    if (!admin.totpConfirmed) {
      redirect(res, '/admin/setup');
      return null;
    }
    const { session } = readSession(req);
    if (!session || session.userId !== admin.id) {
      redirect(res, '/admin/login');
      return null;
    }
    return { admin, session };
  }

  function forbiddenPage(res, config) {
    const html = adminPages.adminMessagePage({
      config,
      title: 'Forbidden',
      heading: 'Invalid request',
      message: 'The form token was missing or expired. Go back, reload the page and try again.',
      linkHref: '/admin',
      linkLabel: 'Back to admin'
    });
    sendHtml(res, 403, html);
  }

  function removeUploadIfUnused(name) {
    if (typeof name !== 'string' || !UPLOAD_NAME_PATTERN.test(name)) return;
    const { zips, shots } = store.referencedFiles();
    if (zips.has(name) || shots.has(name)) return;
    try {
      fs.unlinkSync(path.join(uploadsDir, name));
    } catch (error) {
      // Already gone or never written.
    }
  }

  function cleanupOrphanUploads() {
    let names;
    try {
      names = fs.readdirSync(uploadsDir);
    } catch (error) {
      return;
    }
    for (const name of names) {
      if (MEDIA_NAME_PATTERN.test(name) || /^[a-f0-9]{32}\.zip$/.test(name)) removeUploadIfUnused(name);
    }
  }

  function checkUploads({ files, values, errors, config: cfg, requireZip, requireRights, fields }) {
    if (requireRights && fieldValue(fields, 'rights') !== 'yes') {
      errors.rights = 'Confirm that you have the right to distribute this extension and its screenshots.';
    }
    const zipFiles = nonEmptyFiles(files, 'zip');
    let zip = null;
    if (zipFiles.length > 1) {
      errors.zip = 'Attach one extension .zip file.';
    } else if (zipFiles.length === 1) {
      const result = validateExtensionZip(zipFiles[0].data, {
        maxBytes: cfg.maxZipBytes,
        maxFiles: cfg.maxZipFiles,
        maxTotalBytes: cfg.maxZipUnpackedBytes
      });
      if (!result.ok) errors.zip = result.message;
      else zip = { buffer: zipFiles[0].data, manifest: result.manifest };
    } else if (requireZip) {
      errors.zip = 'Choose an extension .zip file.';
    }

    const shotFiles = nonEmptyFiles(files, 'screenshots');
    const screenshots = [];
    if (shotFiles.length > cfg.maxScreenshots) {
      errors.screenshots = `Add up to ${cfg.maxScreenshots} screenshots.`;
    } else {
      for (const file of shotFiles) {
        const check = validateScreenshot(file.data, { maxBytes: cfg.maxScreenshotBytes });
        if (!check.ok) {
          errors.screenshots = check.message;
          break;
        }
        screenshots.push({ data: file.data, ext: check.ext });
      }
    }
    return { zip, screenshots, zipFiles, shotFiles };
  }

  function saveUploads(zip, screenshots) {
    const written = [];
    try {
      let zipFile = null;
      let zipSha256 = '';
      if (zip) {
        zipFile = writeUpload(dataDir, zip.buffer, 'zip');
        written.push(zipFile);
        zipSha256 = crypto.createHash('sha256').update(zip.buffer).digest('hex');
      }
      const shots = [];
      for (const shot of screenshots) {
        const file = writeUpload(dataDir, shot.data, shot.ext);
        written.push(file);
        shots.push({ file, type: shot.ext });
      }
      return { zipFile, zipSha256, screenshots: shots };
    } catch (error) {
      for (const name of written) {
        try { fs.unlinkSync(path.join(uploadsDir, name)); } catch (e) {}
      }
      throw error;
    }
  }

  function accountLockKey(email) {
    const account = crypto
      .createHash('sha256')
      .update(String(email || '').trim().toLowerCase())
      .digest('hex')
      .slice(0, 24);
    return `acct:${account}`;
  }

  function lockKeys(ip, email) {
    return [`ip:${ip}`, accountLockKey(email)];
  }

  function lockedSeconds(key) {
    const entry = loginFailures.get(key);
    if (!entry) return 0;
    const t = now();
    if (entry.lockedUntil && entry.lockedUntil > t) return Math.ceil((entry.lockedUntil - t) / 1000);
    if (entry.lockedUntil && entry.lockedUntil <= t) {
      loginFailures.delete(key);
      return 0;
    }
    if (t - entry.firstAt > config.adminLockoutMs) {
      loginFailures.delete(key);
      return 0;
    }
    return 0;
  }

  function recordLoginFailure(key) {
    const t = now();
    let entry = loginFailures.get(key);
    if (!entry || (t - entry.firstAt > config.adminLockoutMs && !(entry.lockedUntil > t))) {
      entry = { count: 0, firstAt: t, lockedUntil: 0 };
    }
    entry.count += 1;
    if (entry.count >= config.adminMaxFailures) entry.lockedUntil = t + config.adminLockoutMs;
    loginFailures.set(key, entry);
  }

  async function serveAttachment(res, filePath, downloadName, contentType, method, options = {}) {
    let stat;
    try {
      stat = await fs.promises.stat(filePath);
    } catch (error) {
      return false;
    }
    if (!stat.isFile()) return false;
    res.statusCode = 200;
    res.setHeader('Content-Type', contentType);
    if (options.inline) {
      res.setHeader('Content-Disposition', 'inline');
      res.setHeader('Cache-Control', 'public, max-age=86400');
    } else {
      res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
      res.setHeader('Cache-Control', 'no-store');
    }
    res.setHeader('Content-Length', stat.size);
    if (method === 'HEAD') {
      res.end();
      return true;
    }
    await new Promise((resolve) => {
      const stream = fs.createReadStream(filePath);
      stream.on('error', () => {
        if (!res.headersSent) res.statusCode = 500;
        res.end();
        resolve();
      });
      res.on('finish', resolve);
      stream.pipe(res);
    });
    return true;
  }

  // ---------------------------------------------------------------------
  // Developer accounts: separate session store, cookie and helpers
  // ---------------------------------------------------------------------
  function devSessionCookie(id) {
    return serializeSessionCookie(id, config.sessionTtlMs / 1000, DEV_COOKIE_OPTIONS);
  }

  function clearDevSessionCookie() {
    return clearSessionCookie(DEV_COOKIE_OPTIONS);
  }

  function readDevSession(req) {
    const cookies = parseCookies(req.headers.cookie);
    return { cookieId: cookies[DEV_COOKIE_NAME] || null, session: devSessions.get(cookies[DEV_COOKIE_NAME]) };
  }

  function ensureDevSession(req, res) {
    const { session } = readDevSession(req);
    if (session) return session;
    const fresh = devSessions.create();
    res.setHeader('Set-Cookie', devSessionCookie(fresh.id));
    return fresh;
  }

  function getDevFlash(req) {
    const { session } = readDevSession(req);
    if (!session || !session.flash) return { notice: '', errorMessage: '' };
    const flash = session.flash;
    session.flash = null;
    return { notice: flash.type === 'success' ? flash.message : '', errorMessage: flash.type === 'error' ? flash.message : '' };
  }

  function setDevFlash(req, type, message) {
    const { session } = readDevSession(req);
    if (session) session.flash = { type, message };
  }

  function verifyDevCsrf(req, fields) {
    const { session } = readDevSession(req);
    if (!session) return null;
    if (!safeEqual(fieldValue(fields, '_csrf'), session.csrf)) return null;
    return session;
  }

  function devLockKeys(ip, username) {
    const account = crypto
      .createHash('sha256')
      .update(String(username || '').trim().toLowerCase())
      .digest('hex')
      .slice(0, 24);
    return [`devip:${ip}`, `devacct:${account}`];
  }

  function touchDeveloper(developer) {
    const last = Date.parse(developer.lastActiveAt || '');
    const current = now();
    if (Number.isFinite(last) && current - last < 1000) return;
    store.mutate((data) => {
      const target = data.developers.find((item) => item.id === developer.id);
      if (!target) return;
      target.lastActiveAt = isoNow();
      target.updatedAt = isoNow();
    });
  }

  function ownedExtensionCount(developerId) {
    const owned = store.data.extensions.filter((ext) => ext.ownerId === developerId).length;
    const waiting = store.data.submissions.filter((sub) => sub.developerId === developerId && (sub.kind || 'new') === 'new' && (sub.status === 'pending' || sub.status === 'draft')).length;
    return owned + waiting;
  }

  function findOwnedExtension(developerId, id) {
    return store.data.extensions.find((ext) => ext.id === id && ext.ownerId === developerId) || null;
  }

  function findOwnedNewSubmission(developerId, id) {
    return store.data.submissions.find((sub) => sub.id === id && sub.developerId === developerId && (sub.kind || 'new') === 'new') || null;
  }

  function findPendingVersionSubmission(extensionId) {
    return store.data.submissions.find((sub) => sub.kind === 'version' && sub.extensionId === extensionId && sub.status === 'pending') || null;
  }

  function requireDeveloper(req, res) {
    const { session } = readDevSession(req);
    if (!session || !session.userId) {
      redirect(res, '/developer/login');
      return null;
    }
    const developer = store.findDeveloperById(session.userId);
    if (!developer || developer.status !== 'active') {
      devSessions.destroy(session.id);
      redirect(res, '/developer/login');
      return null;
    }
    touchDeveloper(developer);
    return { developer, session };
  }

  function developerForbiddenPage(res, config) {
    const html = developerPages.messagePage({
      config,
      title: 'Forbidden',
      heading: 'Invalid request',
      message: 'The form token was missing or expired. Go back, reload the page and try again.',
      linkHref: '/developer',
      linkLabel: 'Back to the developer dashboard'
    });
    sendHtml(res, 403, html);
  }

  function developerNotFoundPage(res, config, method) {
    const html = developerPages.messagePage({
      config,
      title: 'Not found',
      heading: 'Not found',
      message: 'That page or extension does not exist, or it belongs to another developer.',
      linkHref: '/developer',
      linkLabel: 'Back to the developer dashboard'
    });
    sendHtml(res, 404, html, method);
  }

  function webauthnSettings() {
    try {
      const url = new URL(config.siteUrl);
      return { origin: url.origin, rpId: url.hostname };
    } catch (error) {
      return { origin: 'https://shop.napture.xyz', rpId: 'shop.napture.xyz' };
    }
  }

  async function parseJsonBody(req) {
    let raw;
    try {
      raw = await readBody(req, MAX_FORM_BYTES);
    } catch (error) {
      return null;
    }
    try {
      const parsed = JSON.parse(raw.toString('utf8') || '{}');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      return parsed;
    } catch (error) {
      return null;
    }
  }

  // ---------------------------------------------------------------------
  // Public: publish (needs a developer account)
  // ---------------------------------------------------------------------
  async function handlePublish(req, res, method) {
    const { session } = readDevSession(req);
    const developer = session && session.userId ? store.findDeveloperById(session.userId) : null;
    if (!developer || developer.status !== 'active') {
      redirect(res, '/developer/login');
      return;
    }
    return handleNewExtensionSubmission(req, res, { developer, session }, method, 'publish');
  }

  // Shared by the public publish form and the developer dashboard form. The
  // same validation and zip checks as before; the submission is linked to the
  // logged-in developer account.
  async function handleNewExtensionSubmission(req, res, ctx, method, mode) {
    const { developer, session } = ctx;
    const ip = clientIp(req);
    const renderForm = (status, payload = {}, headers = {}) => {
      const base = {
        config,
        csrf: session.csrf,
        developerUsername: developer.username,
        values: payload.values || {},
        errors: payload.errors || {},
        errorMessage: payload.errorMessage || ''
      };
      const html = mode === 'publish'
        ? pages.renderPublish(base)
        : developerPages.renderNewExtension({ ...base, developer });
      sendHtml(res, status, html, method, headers);
    };

    const rate = publishLimiter.check(ip);
    if (!rate.allowed) {
      renderForm(429, {
        errorMessage: `Too many submissions from this connection. Please try again in ${formatWait(rate.retryAfterSeconds)}.`
      }, { 'Retry-After': String(rate.retryAfterSeconds) });
      return;
    }

    let parsed;
    try {
      parsed = await parseRequest(req, maxUploadBodyBytes);
    } catch (error) {
      if (error && error.code === 'PAYLOAD_TOO_LARGE') {
        renderForm(413, { errorMessage: 'The upload is too large. The zip limit is 25 MB and each screenshot is 2 MB.' }, { Connection: 'close' });
        return;
      }
      renderForm(400, { errorMessage: 'The form could not be read. Please try again.' });
      return;
    }

    const { fields, files } = parsed;
    if (!safeEqual(fieldValue(fields, '_csrf'), session.csrf)) {
      developerForbiddenPage(res, config);
      return;
    }
    const saveAsDraft = fieldValue(fields, 'intent') === 'draft';
    const values = formValues(fields);

    // Honeypot: real people never see or fill this field.
    if (fieldValue(fields, 'website').trim() !== '') {
      renderForm(400, { values, errorMessage: 'Your submission was not accepted.' });
      return;
    }

    if (config.turnstileEnabled) {
      let check;
      try {
        check = await verifyTurnstileFn({
          token: fieldValue(fields, 'cf-turnstile-response'),
          secret: config.turnstileSecretKey,
          remoteIp: ip === 'unknown' ? undefined : ip,
          fetchImpl,
          verifyUrl: config.turnstileVerifyUrl
        });
      } catch (error) {
        check = { ok: false };
      }
      if (!check.ok) {
        renderForm(400, { values, errorMessage: 'The spam check did not pass. Please try again.' });
        return;
      }
    }

    const validation = validateExtensionFields(values, { requireEmail: true });
    const errors = { ...validation.errors };
    const uploads = checkUploads({ files, values, errors, config, requireZip: true, requireRights: true, fields });
    const limit = developersLib.MAX_EXTENSIONS_PER_ACCOUNT;
    const atLimit = ownedExtensionCount(developer.id) >= limit;

    if (Object.keys(errors).length > 0 || atLimit) {
      renderForm(400, {
        values,
        errors,
        errorMessage: atLimit
          ? `Each developer account can own up to ${limit} extensions total.`
          : 'Please fix the highlighted fields.'
      });
      return;
    }

    const saved = saveUploads(uploads.zip, uploads.screenshots);
    const record = {
      ...validation.values,
      author: composeAuthorList(developer.username, validation.values.author),
      size: uploads.zip.buffer.length,
      zipFile: saved.zipFile,
      zipSha256: saved.zipSha256,
      screenshots: saved.screenshots,
      manifestName: uploads.zip.manifest.name,
      manifestVersion: uploads.zip.manifest.version,
      slug: store.nextSlug(validation.values.name)
    };
    let submission;
    try {
      submission = store.addSubmission({
        data: record,
        submittedAt: isoNow(),
        developerId: developer.id,
        kind: 'new',
        status: saveAsDraft ? 'draft' : 'pending'
      });
    } catch (error) {
      removeUploadIfUnused(saved.zipFile);
      for (const shot of saved.screenshots) removeUploadIfUnused(shot.file);
      throw error;
    }
    touchDeveloper(developer);

    if (saveAsDraft) {
      setDevFlash(req, 'success', 'Saved as a draft. Only you can see it until you submit it for review.');
      redirect(res, `/developer/extensions/${submission.id}`);
      return;
    }

    await notifyNewSubmission(submission, developer);

    if (mode === 'publish') {
      sendHtml(res, 200, pages.renderPublishSuccess({ email: validation.values.email, config, developer: true }), method);
    } else {
      setDevFlash(req, 'success', 'Extension submitted for review. You can edit the page fields while it waits.');
      redirect(res, '/developer');
    }
  }

  // ---------------------------------------------------------------------
  // Admin: setup
  // ---------------------------------------------------------------------
  async function handleAdminSetupGet(req, res, method) {
    const admin = store.data.admin;
    if (admin && admin.totpConfirmed) {
      redirect(res, '/admin/login');
      return;
    }
    const session = ensureSession(req, res);
    if (!admin) {
      sendHtml(res, 200, adminPages.renderSetupStep1({ config, csrf: session.csrf }), method);
      return;
    }
    if (session.setupAdminId !== admin.id) {
      const html = adminPages.renderSetupStep1({
        config,
        csrf: session.csrf,
        errorMessage: 'Enter the setup token again to continue setting up the authenticator.'
      });
      sendHtml(res, 200, html, method);
      return;
    }
    const otpauth = totp.otpauthUrl(admin.totpSecret, admin.email);
    sendHtml(
      res,
      200,
      adminPages.renderSetupStep2({
        config,
        csrf: session.csrf,
        secret: admin.totpSecret,
        otpauthUrl: otpauth,
        qr: qr.qrSvg(otpauth, { label: 'Authenticator QR code' })
      }),
      method
    );
  }

  async function handleAdminSetupPost(req, res, method) {
    const admin = store.data.admin;
    if (admin && admin.totpConfirmed) {
      redirect(res, '/admin/login');
      return;
    }
    let parsed;
    try {
      parsed = await parseRequest(req, MAX_FORM_BYTES);
    } catch (error) {
      sendHtml(res, 400, adminPages.adminMessagePage({ config, title: 'Bad request', heading: 'Invalid request', message: 'The form could not be read.' }), method);
      return;
    }
    const { fields } = parsed;
    const session = verifyCsrf(req, fields);
    if (!session) {
      forbiddenPage(res, config);
      return;
    }
    const ip = clientIp(req);
    if (!setupLimiter.check(ip).allowed) {
      const html = adminPages.adminMessagePage({
        config,
        title: 'Too many attempts',
        heading: 'Too many attempts',
        message: 'Wait a few minutes, then try again.'
      });
      sendHtml(res, 429, html, method, { 'Retry-After': '900' });
      return;
    }

    const stage = fieldValue(fields, 'stage') || 'account';

    if (stage === 'account') {
      const setupToken = fieldValue(fields, 'setupToken');
      const tokenOk = auth.setupTokenMatches(setupToken, config.setupToken);
      if (!config.setupToken) {
        const html = adminPages.renderSetupStep1({
          config,
          csrf: session.csrf,
          errorMessage: 'SETUP_TOKEN is not set on the server. Add it to the environment and restart.'
        });
        sendHtml(res, 400, html, method);
        return;
      }
      if (!tokenOk) {
        const html = adminPages.renderSetupStep1({
          config,
          csrf: session.csrf,
          values: { email: fieldValue(fields, 'email') },
          errors: { setupToken: 'The setup token is not correct.' }
        });
        sendHtml(res, 403, html, method);
        return;
      }

      if (admin && !admin.totpConfirmed) {
        session.setupAdminId = admin.id;
        redirect(res, '/admin/setup');
        return;
      }

      const validation = validateAdminAccount({
        email: fieldValue(fields, 'email'),
        password: fieldValue(fields, 'password'),
        confirmPassword: fieldValue(fields, 'confirmPassword')
      });
      if (!validation.ok) {
        const html = adminPages.renderSetupStep1({
          config,
          csrf: session.csrf,
          values: { email: fieldValue(fields, 'email') },
          errors: validation.errors
        });
        sendHtml(res, 400, html, method);
        return;
      }
      const { account, backupCodesPlain, recoveryCodePlain } = auth.createAdminAccount(validation.values);
      store.mutate((data) => { data.admin = account; });
      pendingBackupCodes.set(account.id, { codes: backupCodesPlain, recoveryCode: recoveryCodePlain });
      session.setupAdminId = account.id;
      redirect(res, '/admin/setup');
      return;
    }

    if (stage === 'confirm') {
      if (!admin || admin.totpConfirmed) {
        redirect(res, '/admin/setup');
        return;
      }
      if (session.setupAdminId !== admin.id) {
        redirect(res, '/admin/setup');
        return;
      }
      const code = fieldValue(fields, 'totpCode');
      const otpauth = totp.otpauthUrl(admin.totpSecret, admin.email);
      if (!auth.verifyAdminTotp(admin, code, now())) {
        const html = adminPages.renderSetupStep2({
          config,
          csrf: session.csrf,
          secret: admin.totpSecret,
          otpauthUrl: otpauth,
          qr: qr.qrSvg(otpauth, { label: 'Authenticator QR code' }),
          errorMessage: 'That code is not valid. Check the time on your device and try the current code.'
        });
        sendHtml(res, 400, html, method);
        return;
      }

      const pending = pendingBackupCodes.get(admin.id);
      let codes;
      let recoveryCode = '';
      if (!pending) {
        const fresh = auth.createBackupCodes();
        codes = fresh.plain;
        store.mutate((data) => {
          data.admin.backupCodes = fresh.stored;
          data.admin.totpConfirmed = true;
          data.admin.backupCodesShown = true;
        });
      } else {
        codes = pending.codes;
        recoveryCode = pending.recoveryCode || '';
        store.mutate((data) => {
          data.admin.totpConfirmed = true;
          data.admin.backupCodesShown = true;
        });
      }
      pendingBackupCodes.delete(admin.id);
      session.setupAdminId = null;
      sendHtml(res, 200, adminPages.renderBackupCodes({ config, codes, recoveryCode }), method);
      return;
    }

    redirect(res, '/admin/setup');
  }

  // ---------------------------------------------------------------------
  // Admin: login / logout
  // ---------------------------------------------------------------------
  async function handleAdminLoginGet(req, res, method) {
    const admin = store.data.admin;
    if (!admin || !admin.totpConfirmed) {
      redirect(res, '/admin/setup');
      return;
    }
    const { session } = readSession(req);
    if (session && session.userId === admin.id) {
      redirect(res, '/admin');
      return;
    }
    const fresh = ensureSession(req, res);
    sendHtml(res, 200, adminPages.renderLogin({ config, csrf: fresh.csrf }), method);
  }

  async function handleAdminLoginPost(req, res, method) {
    const admin = store.data.admin;
    if (!admin || !admin.totpConfirmed) {
      redirect(res, '/admin/setup');
      return;
    }
    let parsed;
    try {
      parsed = await parseRequest(req, MAX_FORM_BYTES);
    } catch (error) {
      sendHtml(res, 400, adminPages.renderLogin({ config, csrf: '', errorMessage: 'The form could not be read.' }), method);
      return;
    }
    const { fields } = parsed;
    const session = verifyCsrf(req, fields);
    if (!session) {
      forbiddenPage(res, config);
      return;
    }

    const ip = clientIp(req);
    const rate = loginLimiter.check(`login:ip:${ip}`);
    if (!rate.allowed) {
      const message = `Too many login attempts. Try again in ${formatWait(rate.retryAfterSeconds)}.`;
      sendHtml(res, 429, adminPages.renderLogin({ config, csrf: session.csrf, errorMessage: message }), method, {
        'Retry-After': String(rate.retryAfterSeconds)
      });
      return;
    }

    // Email is the account identifier. Old accounts may still carry a
    // username field, but it is not asked for and not checked.
    const email = fieldValue(fields, 'email');
    const password = fieldValue(fields, 'password');
    const code = fieldValue(fields, 'code').trim();
    const keys = lockKeys(ip, email);
    let locked = 0;
    for (const key of keys) locked = Math.max(locked, lockedSeconds(key));
    if (locked > 0) {
      const message = `Too many failed attempts. Try again in ${formatWait(locked)}.`;
      sendHtml(res, 429, adminPages.renderLogin({ config, csrf: session.csrf, errorMessage: message }), method, {
        'Retry-After': String(locked)
      });
      return;
    }

    const renderError = (status) => {
      const html = adminPages.renderLogin({
        config,
        csrf: session.csrf,
        values: { email },
        errorMessage: 'The email, password or code is not correct.'
      });
      sendHtml(res, status, html, method);
    };

    if (!email.trim() || !password || !code) {
      const html = adminPages.renderLogin({
        config,
        csrf: session.csrf,
        values: { email },
        errorMessage: 'Enter your email, password and 6 digit code (or backup code).'
      });
      sendHtml(res, 400, html, method);
      return;
    }

    const emailOk = safeEqual(email.trim().toLowerCase(), admin.email.toLowerCase());
    const passwordOk = auth.verifyPassword(password, admin);

    let codeOk = false;
    if (emailOk && passwordOk) {
      if (/^\d{6}$/.test(code)) {
        codeOk = auth.verifyAdminTotp(admin, code, now());
      } else {
        const used = auth.consumeBackupCode(admin, code, now());
        if (used) {
          store.save();
          codeOk = true;
        }
      }
    }

    if (!(emailOk && passwordOk && codeOk)) {
      for (const key of keys) recordLoginFailure(key);
      renderError(401);
      return;
    }

    for (const key of keys) loginFailures.delete(key);
    const fresh = sessions.rotate(session.id, { userId: admin.id });
    redirect(res, '/admin', { 'Set-Cookie': sessionCookie(fresh.id) });
  }

  // ---------------------------------------------------------------------
  // Admin: lost-access recovery (/admin/recover)
  // ---------------------------------------------------------------------
  const RECOVERY_WINDOW_MS = 10 * 60 * 1000;

  function activeRecovery(session, admin) {
    const rec = session && session.recovery;
    if (!rec || !admin || rec.adminId !== admin.id) return null;
    if (!(rec.expiresAt > now())) {
      session.recovery = null;
      return null;
    }
    return rec;
  }

  function sendRecoverStep3(res, session, admin, method, errorMessage = '') {
    const otpauth = totp.otpauthUrl(admin.totpSecret, admin.email);
    sendHtml(res, errorMessage ? 400 : 200, adminPages.renderRecoverStep3({
      config,
      csrf: session.csrf,
      secret: admin.totpSecret,
      qr: qr.qrSvg(otpauth, { label: 'Authenticator QR code' }),
      errorMessage
    }), method);
  }

  function handleAdminRecoverGet(req, res, method) {
    const admin = store.data.admin;
    if (!admin) {
      redirect(res, '/admin/setup');
      return;
    }
    const session = ensureSession(req, res);
    const rec = activeRecovery(session, admin);
    if (rec) {
      // After the password step the old TOTP secret is gone and a new one
      // waits for confirmation. Before that, show the password step.
      if (admin.totpConfirmed) {
        sendHtml(res, 200, adminPages.renderRecoverStep2({ config, csrf: session.csrf }), method);
      } else {
        sendRecoverStep3(res, session, admin, method);
      }
      return;
    }
    if (!admin.totpConfirmed) {
      redirect(res, '/admin/setup');
      return;
    }
    sendHtml(res, 200, adminPages.renderRecoverStep1({ config, csrf: session.csrf }), method);
  }

  async function handleAdminRecoverPost(req, res, method) {
    const admin = store.data.admin;
    if (!admin) {
      redirect(res, '/admin/setup');
      return;
    }
    let parsed;
    try {
      parsed = await parseRequest(req, MAX_FORM_BYTES);
    } catch (error) {
      sendHtml(res, 400, adminPages.renderRecoverStep1({ config, csrf: '', errorMessage: 'The form could not be read.' }), method);
      return;
    }
    const { fields } = parsed;
    const session = verifyCsrf(req, fields);
    if (!session) {
      forbiddenPage(res, config);
      return;
    }
    const stage = fieldValue(fields, 'stage') || 'verify';
    const ip = clientIp(req);

    if (stage === 'verify') {
      if (!admin.totpConfirmed) {
        redirect(res, '/admin/setup');
        return;
      }
      const rate = loginLimiter.check(`recover:ip:${ip}`);
      if (!rate.allowed) {
        const message = `Too many recovery attempts. Try again in ${formatWait(rate.retryAfterSeconds)}.`;
        sendHtml(res, 429, adminPages.renderRecoverStep1({ config, csrf: session.csrf, errorMessage: message }), method, {
          'Retry-After': String(rate.retryAfterSeconds)
        });
        return;
      }
      const keys = lockKeys(ip, admin.email);
      let locked = 0;
      for (const key of keys) locked = Math.max(locked, lockedSeconds(key));
      if (locked > 0) {
        const message = `Too many failed attempts. Try again in ${formatWait(locked)}.`;
        sendHtml(res, 429, adminPages.renderRecoverStep1({ config, csrf: session.csrf, errorMessage: message }), method, {
          'Retry-After': String(locked)
        });
        return;
      }
      const code = fieldValue(fields, 'recoveryCode');
      if (!code.trim()) {
        sendHtml(res, 400, adminPages.renderRecoverStep1({ config, csrf: session.csrf, errorMessage: 'Enter your 20 digit recovery code.' }), method);
        return;
      }
      if (!auth.hasActiveRecoveryCode(admin)) {
        const message = 'There is no active recovery code for this account. Log in and make one on the dashboard, or run the reset-admin command on the server.';
        sendHtml(res, 400, adminPages.renderRecoverStep1({ config, csrf: session.csrf, errorMessage: message }), method);
        return;
      }
      if (!auth.verifyRecoveryCode(admin, code)) {
        for (const key of keys) recordLoginFailure(key);
        sendHtml(res, 401, adminPages.renderRecoverStep1({ config, csrf: session.csrf, errorMessage: 'That recovery code is not correct.' }), method);
        return;
      }
      for (const key of keys) loginFailures.delete(key);
      session.recovery = { adminId: admin.id, verifiedAt: now(), expiresAt: now() + RECOVERY_WINDOW_MS };
      redirect(res, '/admin/recover');
      return;
    }

    const rec = activeRecovery(session, admin);
    if (!rec) {
      redirect(res, '/admin/recover');
      return;
    }

    if (stage === 'password') {
      if (!admin.totpConfirmed) {
        redirect(res, '/admin/recover');
        return;
      }
      const password = fieldValue(fields, 'password');
      const confirmPassword = fieldValue(fields, 'confirmPassword');
      const check = validateAdminPassword(password, confirmPassword);
      if (!check.ok) {
        sendHtml(res, 400, adminPages.renderRecoverStep2({
          config,
          csrf: session.csrf,
          errors: check.errors,
          errorMessage: 'Please fix the highlighted fields.'
        }), method);
        return;
      }
      if (!auth.hasActiveRecoveryCode(admin)) {
        session.recovery = null;
        sendHtml(res, 400, adminPages.renderRecoverStep1({ config, csrf: session.csrf, errorMessage: 'That recovery code was already used.' }), method);
        return;
      }
      const freshCodes = auth.createBackupCodes();
      const { salt, hash } = auth.hashPassword(password);
      store.mutate((data) => {
        const target = data.admin;
        if (!target || target.id !== admin.id) return;
        // The old recovery code is used up now. The old TOTP secret and old
        // backup codes are replaced; the new secret waits for step 3.
        if (target.recoveryCode && !target.recoveryCode.usedAt) target.recoveryCode.usedAt = now();
        target.passwordSalt = salt;
        target.passwordHash = hash;
        target.totpSecret = totp.generateSecret();
        target.totpConfirmed = false;
        target.backupCodes = freshCodes.stored;
        target.backupCodesShown = false;
      });
      pendingBackupCodes.set(admin.id, { codes: freshCodes.plain, recoveryCode: '' });
      // Other logged-in sessions stop working. Keep this one for step 3.
      sessions.destroyForUser(admin.id, session.id);
      for (const key of lockKeys(ip, admin.email)) loginFailures.delete(key);
      redirect(res, '/admin/recover');
      return;
    }

    if (stage === 'confirm') {
      if (admin.totpConfirmed) {
        redirect(res, '/admin/recover');
        return;
      }
      const code = fieldValue(fields, 'totpCode');
      if (!auth.verifyAdminTotp(admin, code, now())) {
        sendRecoverStep3(res, session, admin, method, 'That code is not valid. Check the time on your device and try the current code.');
        return;
      }
      const pending = pendingBackupCodes.get(admin.id);
      let codes;
      if (!pending) {
        const fresh = auth.createBackupCodes();
        codes = fresh.plain;
        store.mutate((data) => {
          if (!data.admin || data.admin.id !== admin.id) return;
          data.admin.backupCodes = fresh.stored;
          data.admin.totpConfirmed = true;
          data.admin.backupCodesShown = true;
        });
      } else {
        codes = pending.codes;
        store.mutate((data) => {
          if (!data.admin || data.admin.id !== admin.id) return;
          data.admin.totpConfirmed = true;
          data.admin.backupCodesShown = true;
        });
      }
      pendingBackupCodes.delete(admin.id);
      session.recovery = null;
      // Recovery ends logged out: log in again with the new password.
      sessions.destroy(session.id);
      sendHtml(res, 200, adminPages.renderBackupCodes({ config, codes, recoveryCode: '', recovery: true }), method, {
        'Set-Cookie': clearSessionCookie()
      });
      return;
    }

    redirect(res, '/admin/recover');
  }

  async function handleAdminRecoveryCodePost(req, res, ctx, method) {
    let parsed;
    try {
      parsed = await parseRequest(req, MAX_FORM_BYTES);
    } catch (error) {
      forbiddenPage(res, config);
      return;
    }
    if (!safeEqual(fieldValue(parsed.fields, '_csrf'), ctx.session.csrf)) {
      forbiddenPage(res, config);
      return;
    }
    const { plain, stored } = auth.createRecoveryCode();
    store.mutate((data) => {
      const target = data.admin;
      if (!target || target.id !== ctx.admin.id) return;
      target.recoveryCode = stored;
      target.recoveryCodeShown = true;
    });
    sendHtml(res, 200, adminPages.renderGeneratedRecoveryCode({
      config,
      csrf: ctx.session.csrf,
      admin: ctx.admin,
      pendingCount: pendingCount(),
      code: plain
    }), method);
  }

  async function handleAdminLogoutPost(req, res, method) {
    let parsed;
    try {
      parsed = await parseRequest(req, MAX_FORM_BYTES);
    } catch (error) {
      forbiddenPage(res, config);
      return;
    }
    const session = verifyCsrf(req, parsed.fields);
    if (!session) {
      forbiddenPage(res, config);
      return;
    }
    sessions.destroy(session.id);
    redirect(res, '/admin/login', { 'Set-Cookie': clearSessionCookie() });
  }

  // ---------------------------------------------------------------------
  // Admin: pages
  // ---------------------------------------------------------------------
  function renderAdminDashboard(req, res, ctx, method) {
    const stats = store.stats(now());
    const flash = getFlash(req);
    let content = adminPages.renderDashboard({
      config,
      csrf: ctx.session.csrf,
      admin: ctx.admin,
      stats
    });
    const flashHtml = [
      flash.errorMessage ? `<div class="form-status is-error" role="alert">${flash.errorMessage.replace(/[<>&]/g, '')}</div>` : '',
      flash.notice ? `<div class="form-status is-success" role="status">${flash.notice.replace(/[<>&]/g, '')}</div>` : ''
    ].filter(Boolean).join('\n');
    if (flashHtml) content = content.replace('<div class="admin-wrap">', `<div class="admin-wrap">\n${flashHtml}`);
    sendHtml(res, 200, content, method);
  }

  function handleSubmissionsList(req, res, ctx, method) {
    const flash = getFlash(req);
    sendHtml(
      res,
      200,
      adminPages.renderSubmissions({
        config,
        csrf: ctx.session.csrf,
        admin: ctx.admin,
        pendingCount: pendingCount(),
        submissions: store.data.submissions.filter((sub) => sub.status !== 'draft'),
        developers: store.data.developers,
        notice: flash.notice,
        errorMessage: flash.errorMessage
      }),
      method
    );
  }

  function handleSubmissionDetail(req, res, ctx, sub, method, extra = {}) {
    sendHtml(
      res,
      200,
      adminPages.renderSubmissionDetail({
        config,
        csrf: ctx.session.csrf,
        admin: ctx.admin,
        submission: sub,
        pendingCount: pendingCount(),
        developers: store.data.developers,
        errorMessage: extra.errorMessage || '',
        notice: extra.notice || ''
      }),
      method
    );
  }

  // ---------------------------------------------------------------------
  // Admin: submissions
  // ---------------------------------------------------------------------
  async function handleSubmissionEditPost(req, res, ctx, sub, method) {
    let parsed;
    try {
      parsed = await parseRequest(req, maxUploadBodyBytes);
    } catch (error) {
      const html = adminPages.renderSubmissionDetail({
        config, csrf: ctx.session.csrf, admin: ctx.admin, submission: sub, pendingCount: pendingCount(),
        developers: store.data.developers,
        errorMessage: error && error.code === 'PAYLOAD_TOO_LARGE' ? 'The upload is too large.' : 'The form could not be read.'
      });
      sendHtml(res, 400, html, method);
      return;
    }
    const { fields, files } = parsed;
    if (!safeEqual(fieldValue(fields, '_csrf'), ctx.session.csrf)) {
      forbiddenPage(res, config);
      return;
    }
    if (sub.status === 'approved') {
      redirect(res, `/admin/submissions/${sub.id}`);
      return;
    }
    const record = sub.data || {};
    const validation = validateExtensionFields({
      name: fieldValue(fields, 'name'),
      author: fieldValue(fields, 'author'),
      email: record.email || '',
      emailPublic: fieldValue(fields, 'emailPublic') === 'yes',
      bio: fieldValue(fields, 'bio'),
      description: fieldValue(fields, 'description'),
      category: fieldValue(fields, 'category'),
      version: fieldValue(fields, 'version'),
      githubUrl: fieldValue(fields, 'githubUrl'),
      license: fieldValue(fields, 'license')
    }, { requireEmail: false });
    const errors = { ...validation.errors };

    const removeList = fieldList(fields, 'remove_screenshot');
    const existing = Array.isArray(record.screenshots) ? record.screenshots : [];
    const kept = existing.filter((shot) => !removeList.includes(shot.file));
    const removed = existing.filter((shot) => removeList.includes(shot.file));
    const shotFiles = nonEmptyFiles(files, 'screenshots');
    const newShots = [];
    if (kept.length + shotFiles.length > config.maxScreenshots) {
      errors.screenshots = `Add up to ${config.maxScreenshots} screenshots in total.`;
    } else {
      for (const file of shotFiles) {
        const check = validateScreenshot(file.data, { maxBytes: config.maxScreenshotBytes });
        if (!check.ok) {
          errors.screenshots = check.message;
          break;
        }
        newShots.push({ data: file.data, ext: check.ext });
      }
    }

    if (Object.keys(errors).length > 0) {
      const html = adminPages.renderSubmissionDetail({
        config, csrf: ctx.session.csrf, admin: ctx.admin, submission: sub, pendingCount: pendingCount(),
        developers: store.data.developers,
        errorMessage: 'Please fix these fields: ' + Object.values(errors).join(' ')
      });
      sendHtml(res, 400, html, method);
      return;
    }

    let saved;
    try {
      saved = saveUploads(null, newShots);
    } catch (error) {
      throw error;
    }
    store.mutate((data) => {
      sub.data = {
        ...record,
        ...validation.values,
        email: record.email || '',
        screenshots: kept.concat(saved.screenshots)
      };
    });
    for (const shot of removed) removeUploadIfUnused(shot.file);
    setFlash(req, 'success', 'Submission updated.');
    redirect(res, `/admin/submissions/${sub.id}`);
  }

  async function handleSubmissionApprovePost(req, res, ctx, sub, fields) {
    if (!safeEqual(fieldValue(fields, '_csrf'), ctx.session.csrf)) {
      forbiddenPage(res, config);
      return;
    }
    if (sub.status === 'approved') {
      setFlash(req, 'error', 'This submission was already approved.');
      redirect(res, `/admin/submissions/${sub.id}`);
      return;
    }
    const record = sub.data || {};
    const iso = isoNow();

    // A version update goes live on the existing extension. The old zip is
    // removed when nothing else points to it.
    if (sub.kind === 'version') {
      const ext = sub.extensionId ? store.findExtensionById(sub.extensionId) : null;
      if (!ext) {
        setFlash(req, 'error', 'The extension for this version update no longer exists.');
        redirect(res, `/admin/submissions/${sub.id}`);
        return;
      }
      const oldZip = ext.zipFile;
      store.mutate(() => {
        ext.version = record.version || ext.version;
        ext.zipFile = record.zipFile;
        ext.size = record.size;
        ext.zipSha256 = record.zipSha256 || '';
        ext.manifestName = record.manifestName || '';
        ext.manifestVersion = record.manifestVersion || '';
        ext.updatedAt = iso;
        sub.status = 'approved';
        sub.reviewedAt = iso;
      });
      if (oldZip && oldZip !== record.zipFile) removeUploadIfUnused(oldZip);
      const developer = sub.developerId ? store.findDeveloperById(sub.developerId) : null;
      if (developer) {
        await emailService.sendToDeveloper(developer, 'submission_approved', {
          extension: { name: ext.name, slug: ext.slug },
          version: record.version || ext.version,
          isVersion: true
        });
      }
      setFlash(req, 'success', `Version ${record.version || ''} is live on /extensions/${ext.slug}.`);
      redirect(res, `/admin/submissions/${sub.id}`);
      return;
    }

    const slug = store.nextSlug(record.name || 'extension');
    const ownerId = sub.developerId || null;
    const extension = extensionRecord(record, slug, iso, ownerId);
    extension.id = crypto.randomBytes(8).toString('hex');
    store.mutate((data) => {
      data.extensions.push(extension);
      sub.status = 'approved';
      sub.reviewedAt = iso;
      if (sub.data) sub.data.slug = slug;
    });
    const developer = sub.developerId ? store.findDeveloperById(sub.developerId) : null;
    if (developer) {
      await emailService.sendToDeveloper(developer, 'submission_approved', {
        extension: { name: extension.name, slug: extension.slug },
        version: extension.version,
        isVersion: false
      });
    }
    setFlash(req, 'success', `Published as /extensions/${slug}.`);
    redirect(res, `/admin/submissions/${sub.id}`);
  }

  async function handleSubmissionRejectPost(req, res, ctx, sub, fields) {
    if (!safeEqual(fieldValue(fields, '_csrf'), ctx.session.csrf)) {
      forbiddenPage(res, config);
      return;
    }
    const note = cleanText(fieldValue(fields, 'note')).slice(0, 1000);
    const iso = isoNow();
    store.mutate(() => {
      sub.status = 'rejected';
      sub.note = note;
      sub.reviewedAt = iso;
    });
    const developer = sub.developerId ? store.findDeveloperById(sub.developerId) : null;
    if (developer) {
      const record = sub.data || {};
      let extensionName = record.name || 'Your extension';
      let extensionSlug = record.slug || '';
      if (sub.kind === 'version') {
        const ext = sub.extensionId ? store.findExtensionById(sub.extensionId) : null;
        if (ext) {
          extensionName = ext.name;
          extensionSlug = ext.slug;
        }
      }
      await emailService.sendToDeveloper(developer, 'submission_rejected', {
        extension: { name: extensionName, slug: extensionSlug },
        version: record.version || '',
        isVersion: sub.kind === 'version',
        note
      });
    }
    setFlash(req, 'success', 'Submission marked as rejected.');
    redirect(res, `/admin/submissions/${sub.id}`);
  }

  // ---------------------------------------------------------------------
  // Admin: published extensions
  // ---------------------------------------------------------------------
  function handlePublishedList(req, res, ctx, method) {
    const flash = getFlash(req);
    sendHtml(
      res,
      200,
      adminPages.renderPublishedList({
        config,
        csrf: ctx.session.csrf,
        admin: ctx.admin,
        pendingCount: pendingCount(),
        extensions: store.data.extensions,
        developers: store.data.developers,
        notice: flash.notice,
        errorMessage: flash.errorMessage
      }),
      method
    );
  }

  function handlePublishedNewGet(req, res, ctx, method) {
    sendHtml(
      res,
      200,
      adminPages.renderPublishedNew({
        config,
        csrf: ctx.session.csrf,
        admin: ctx.admin,
        pendingCount: pendingCount()
      }),
      method
    );
  }

  async function handlePublishedNewPost(req, res, ctx, method) {
    let parsed;
    try {
      parsed = await parseRequest(req, maxUploadBodyBytes);
    } catch (error) {
      const html = adminPages.renderPublishedNew({
        config, csrf: ctx.session.csrf, admin: ctx.admin, pendingCount: pendingCount(),
        errorMessage: error && error.code === 'PAYLOAD_TOO_LARGE' ? 'The upload is too large.' : 'The form could not be read.'
      });
      sendHtml(res, 400, html, method);
      return;
    }
    const { fields, files } = parsed;
    if (!safeEqual(fieldValue(fields, '_csrf'), ctx.session.csrf)) {
      forbiddenPage(res, config);
      return;
    }
    const values = formValues(fields);
    const validation = validateExtensionFields(values, { requireEmail: false });
    const errors = { ...validation.errors };
    const uploads = checkUploads({ files, values, errors, config, requireZip: true, requireRights: true, fields });
    if (Object.keys(errors).length > 0) {
      const html = adminPages.renderPublishedNew({
        config, csrf: ctx.session.csrf, admin: ctx.admin, pendingCount: pendingCount(),
        values, errors, errorMessage: 'Please fix the highlighted fields.'
      });
      sendHtml(res, 400, html, method);
      return;
    }
    const saved = saveUploads(uploads.zip, uploads.screenshots);
    const iso = isoNow();
    const slug = store.nextSlug(validation.values.name);
    const record = {
      ...validation.values,
      size: uploads.zip.buffer.length,
      zipFile: saved.zipFile,
      zipSha256: saved.zipSha256,
      screenshots: saved.screenshots,
      manifestName: uploads.zip.manifest.name,
      manifestVersion: uploads.zip.manifest.version
    };
    const extension = extensionRecord(record, slug, iso);
    extension.id = crypto.randomBytes(8).toString('hex');
    store.mutate((data) => { data.extensions.push(extension); });
    setFlash(req, 'success', `Published ${extension.name} at /extensions/${slug}.`);
    redirect(res, `/admin/published/${extension.id}/edit`);
  }

  function handlePublishedEditGet(req, res, ctx, ext, method, extra = {}) {
    sendHtml(
      res,
      extra.status || 200,
      adminPages.renderPublishedEdit({
        config,
        csrf: ctx.session.csrf,
        admin: ctx.admin,
        pendingCount: pendingCount(),
        ext,
        developers: store.data.developers,
        errors: extra.errors || {},
        errorMessage: extra.errorMessage || '',
        notice: extra.notice || ''
      }),
      method
    );
  }

  async function handlePublishedEditPost(req, res, ctx, ext, method) {
    let parsed;
    try {
      parsed = await parseRequest(req, maxUploadBodyBytes);
    } catch (error) {
      handlePublishedEditGet(req, res, ctx, ext, method, {
        status: 400,
        errorMessage: error && error.code === 'PAYLOAD_TOO_LARGE' ? 'The upload is too large.' : 'The form could not be read.'
      });
      return;
    }
    const { fields, files } = parsed;
    if (!safeEqual(fieldValue(fields, '_csrf'), ctx.session.csrf)) {
      forbiddenPage(res, config);
      return;
    }
    const validation = validateExtensionFields({
      name: fieldValue(fields, 'name'),
      author: fieldValue(fields, 'author'),
      email: ext.email || '',
      emailPublic: fieldValue(fields, 'emailPublic') === 'yes',
      bio: fieldValue(fields, 'bio'),
      description: fieldValue(fields, 'description'),
      category: fieldValue(fields, 'category'),
      version: fieldValue(fields, 'version'),
      githubUrl: fieldValue(fields, 'githubUrl'),
      license: fieldValue(fields, 'license')
    }, { requireEmail: false });
    const errors = { ...validation.errors };

    const removeList = fieldList(fields, 'remove_screenshot');
    const existing = Array.isArray(ext.screenshots) ? ext.screenshots : [];
    const kept = existing.filter((shot) => !removeList.includes(shot.file));
    const removed = existing.filter((shot) => removeList.includes(shot.file));
    const shotFiles = nonEmptyFiles(files, 'screenshots');
    const newShots = [];
    if (kept.length + shotFiles.length > config.maxScreenshots) {
      errors.screenshots = `Add up to ${config.maxScreenshots} screenshots in total.`;
    } else {
      for (const file of shotFiles) {
        const check = validateScreenshot(file.data, { maxBytes: config.maxScreenshotBytes });
        if (!check.ok) {
          errors.screenshots = check.message;
          break;
        }
        newShots.push({ data: file.data, ext: check.ext });
      }
    }

    const zipFiles = nonEmptyFiles(files, 'zip');
    let newZip = null;
    if (zipFiles.length > 1) {
      errors.zip = 'Attach one extension .zip file.';
    } else if (zipFiles.length === 1) {
      const check = validateExtensionZip(zipFiles[0].data, {
        maxBytes: config.maxZipBytes,
        maxFiles: config.maxZipFiles,
        maxTotalBytes: config.maxZipUnpackedBytes
      });
      if (!check.ok) errors.zip = check.message;
      else newZip = { buffer: zipFiles[0].data, manifest: check.manifest };
    }

    // Owner can be linked or changed by the admin. Keep the current owner when
    // the form does not send an ownerId field at all.
    let nextOwnerId = ext.ownerId || null;
    if (Object.prototype.hasOwnProperty.call(fields, 'ownerId')) {
      const rawOwner = fieldValue(fields, 'ownerId');
      if (!rawOwner) {
        nextOwnerId = null;
      } else {
        const dev = store.findDeveloperById(rawOwner);
        if (!dev) {
          errors.ownerId = 'Choose a developer from the list.';
        } else if (dev.id !== ext.ownerId && ownedExtensionCount(dev.id) >= developersLib.MAX_EXTENSIONS_PER_ACCOUNT) {
          errors.ownerId = `This developer already owns ${developersLib.MAX_EXTENSIONS_PER_ACCOUNT} extensions.`;
        } else {
          nextOwnerId = dev.id;
        }
      }
    }

    if (Object.keys(errors).length > 0) {
      handlePublishedEditGet(req, res, ctx, ext, method, {
        status: 400,
        errors,
        errorMessage: 'Please fix the highlighted fields.'
      });
      return;
    }

    const saved = saveUploads(newZip, newShots);
    const oldZip = ext.zipFile;
    store.mutate(() => {
      Object.assign(ext, validation.values, {
        screenshots: kept.concat(saved.screenshots),
        ownerId: nextOwnerId,
        updatedAt: isoNow()
      });
      if (newZip) {
        ext.zipFile = saved.zipFile;
        ext.size = newZip.buffer.length;
        ext.zipSha256 = saved.zipSha256;
        ext.manifestName = newZip.manifest.name;
        ext.manifestVersion = newZip.manifest.version;
      }
    });
    if (newZip && oldZip && oldZip !== saved.zipFile) removeUploadIfUnused(oldZip);
    for (const shot of removed) removeUploadIfUnused(shot.file);
    setFlash(req, 'success', 'Extension saved.');
    redirect(res, `/admin/published/${ext.id}/edit`);
  }

  function handlePublishedTogglePost(req, res, ctx, ext, fields) {
    if (!safeEqual(fieldValue(fields, '_csrf'), ctx.session.csrf)) {
      forbiddenPage(res, config);
      return;
    }
    store.mutate(() => {
      ext.status = ext.status === 'published' ? 'unpublished' : 'published';
      ext.draftReason = '';
      ext.updatedAt = isoNow();
    });
    setFlash(req, 'success', ext.status === 'published' ? 'Extension published.' : 'Extension unpublished.');
    redirect(res, '/admin/published');
  }

  function handlePublishedDeletePost(req, res, ctx, ext, fields) {
    if (!safeEqual(fieldValue(fields, '_csrf'), ctx.session.csrf)) {
      forbiddenPage(res, config);
      return;
    }
    const oldZip = ext.zipFile;
    const oldShots = (ext.screenshots || []).map((shot) => shot.file);
    store.mutate((data) => {
      data.extensions = data.extensions.filter((item) => item.id !== ext.id);
    });
    removeUploadIfUnused(oldZip);
    for (const file of oldShots) removeUploadIfUnused(file);
    setFlash(req, 'success', 'Extension deleted.');
    redirect(res, '/admin/published');
  }

  // ---------------------------------------------------------------------
  // Admin: developers and page edits
  // ---------------------------------------------------------------------
  function handleAdminDevelopersList(req, res, ctx, method) {
    const flash = getFlash(req);
    const counts = {};
    for (const dev of store.data.developers) counts[dev.id] = ownedExtensionCount(dev.id);
    sendHtml(res, 200, adminPages.renderDevelopers({
      config,
      csrf: ctx.session.csrf,
      admin: ctx.admin,
      pendingCount: pendingCount(),
      developers: store.data.developers,
      counts,
      extensions: store.data.extensions,
      deletedDevelopers: store.data.deletedDevelopers || [],
      notice: flash.notice,
      errorMessage: flash.errorMessage
    }), method);
  }

  async function handleAdminDeveloperReactivatePost(req, res, ctx, dev, method) {
    let parsed;
    try {
      parsed = await parseRequest(req, MAX_FORM_BYTES);
    } catch (error) {
      forbiddenPage(res, config);
      return;
    }
    if (!safeEqual(fieldValue(parsed.fields, '_csrf'), ctx.session.csrf)) {
      forbiddenPage(res, config);
      return;
    }
    if (dev.status === 'active') {
      setFlash(req, 'success', `${dev.username} is already active.`);
      redirect(res, '/admin/developers');
      return;
    }
    store.mutate((data) => {
      const target = data.developers.find((item) => item.id === dev.id);
      if (!target) return;
      target.status = 'active';
      target.lastActiveAt = isoNow();
      target.warningSentAt = '';
      target.deactivatedAt = '';
      target.updatedAt = isoNow();
    });
    logger.log(`Developer account reactivated by admin: ${dev.username}`);
    setFlash(req, 'success', `${dev.username} is active again. Their extensions are still drafts until the developer publishes them.`);
    redirect(res, '/admin/developers');
  }

  // ---------------------------------------------------------------------
  // Emails: download milestones, unsubscribe links and the admin emails page
  // ---------------------------------------------------------------------
  async function notifyDownloadMilestone(ext) {
    try {
      const total = ext && ext.downloads ? ext.downloads.total : 0;
      if (!emailService.isDownloadMilestone(total)) return;
      const alreadySent = Array.isArray(ext.milestonesSent) ? ext.milestonesSent : [];
      if (alreadySent.includes(total)) return;
      store.mutate((data) => {
        const target = data.extensions.find((item) => item.id === ext.id);
        if (!target) return;
        if (!Array.isArray(target.milestonesSent)) target.milestonesSent = [];
        if (!target.milestonesSent.includes(total)) target.milestonesSent.push(total);
      });
      if (!ext.ownerId) return;
      const owner = store.findDeveloperById(ext.ownerId);
      if (!owner) return;
      await emailService.sendToDeveloper(owner, 'download_milestone', {
        extension: { name: ext.name, slug: ext.slug },
        milestone: total
      });
    } catch (error) {
      logger.error(`Download milestone email failed: ${error && error.message ? error.message : 'unknown error'}`);
    }
  }

  function handleAdminEmailsGet(req, res, ctx, method) {
    const emailData = store.data.email || { queue: [], sent: [] };
    const sent = Array.isArray(emailData.sent) ? emailData.sent.slice(-30).reverse() : [];
    const queue = Array.isArray(emailData.queue) ? emailData.queue.slice(-30).reverse() : [];
    const subscriberCount = store.data.developers.filter((dev) => dev.email && dev.emailSubscribed !== false).length;
    sendHtml(res, 200, adminPages.renderEmails({
      config,
      csrf: ctx.session.csrf,
      admin: ctx.admin,
      pendingCount: pendingCount(),
      sent,
      queue,
      subscriberCount,
      sendingEnabled: Boolean(config.resendApiKey)
    }), method);
  }

  function findUnsubscribeDeveloper(token) {
    const developerId = emailService.verifyToken(token, 'unsubscribe');
    if (!developerId) return null;
    const developer = store.findDeveloperById(developerId);
    return developer ? { developerId, developer } : null;
  }

  function handleDeveloperUnsubscribeGet(req, res, method, token) {
    const found = findUnsubscribeDeveloper(token);
    if (!found) {
      sendHtml(res, 400, developerPages.renderUnsubscribe({ config, invalid: true }), method);
      return;
    }
    sendHtml(res, 200, developerPages.renderUnsubscribe({ config, token, developer: found.developer, done: false }), method);
  }

  async function handleDeveloperUnsubscribePost(req, res, method) {
    let parsed;
    try {
      parsed = await parseRequest(req, MAX_FORM_BYTES);
    } catch (error) {
      sendHtml(res, 400, developerPages.renderUnsubscribe({ config, invalid: true }), method);
      return;
    }
    const token = fieldValue(parsed.fields, 'token');
    const found = findUnsubscribeDeveloper(token);
    if (!found) {
      sendHtml(res, 400, developerPages.renderUnsubscribe({ config, invalid: true }), method);
      return;
    }
    store.mutate((data) => {
      const target = data.developers.find((item) => item.id === found.developer.id);
      if (!target) return;
      target.emailSubscribed = false;
      target.updatedAt = isoNow();
    });
    const developer = store.findDeveloperById(found.developer.id);
    sendHtml(res, 200, developerPages.renderUnsubscribe({ config, developer, done: true }), method);
  }

  // ---------------------------------------------------------------------
  // Developer account lifecycle: idle check and reactivate by email link
  // ---------------------------------------------------------------------
  function findReactivateDeveloper(token) {
    const developerId = emailService.verifyToken(token, 'reactivate');
    if (!developerId) return null;
    return store.findDeveloperById(developerId);
  }

  function reactivateErrorPage(res, config, method, status = 400) {
    const html = developerPages.messagePage({
      config,
      title: 'Reactivate account',
      heading: 'This reactivate link is not valid or has expired',
      message: 'Open the newest email about your account and use its reactivate link, or log in to reactivate your account.',
      linkHref: '/developer/login',
      linkLabel: 'Log in'
    });
    sendHtml(res, status, html, method);
  }

  function alreadyActivePage(res, config, method) {
    const html = developerPages.messagePage({
      config,
      title: 'Reactivate account',
      heading: 'Your account is already active',
      message: 'Log in to open your developer dashboard.',
      linkHref: '/developer/login',
      linkLabel: 'Log in'
    });
    sendHtml(res, 200, html, method);
  }

  function handleDeveloperReactivateGet(req, res, method, token) {
    const developer = findReactivateDeveloper(token);
    if (!developer) return reactivateErrorPage(res, config, method, 400);
    if (developer.status === 'active') return alreadyActivePage(res, config, method);
    sendHtml(res, 200, developerPages.renderReactivate({ config, developer, token }), method);
  }

  async function handleDeveloperReactivatePost(req, res, method) {
    let parsed;
    try {
      parsed = await parseRequest(req, MAX_FORM_BYTES);
    } catch (error) {
      return reactivateErrorPage(res, config, method, 400);
    }
    const token = fieldValue(parsed.fields, 'token');
    const developer = findReactivateDeveloper(token);
    if (!developer) return reactivateErrorPage(res, config, method, 400);
    if (developer.status === 'active') return alreadyActivePage(res, config, method);
    store.mutate((data) => {
      const target = data.developers.find((item) => item.id === developer.id);
      if (!target) return;
      target.status = 'active';
      target.lastActiveAt = isoNow();
      target.warningSentAt = '';
      target.deactivatedAt = '';
      target.updatedAt = isoNow();
    });
    logger.log(`Developer account reactivated by email link: ${developer.username}`);
    const updated = store.findDeveloperById(developer.id) || developer;
    const { session } = readDevSession(req);
    const fresh = session ? devSessions.rotate(session.id, { userId: developer.id }) : devSessions.create({ userId: developer.id });
    fresh.flash = { type: 'success', message: 'Your account is active again. Your extensions are still drafts; publish each one from its page when you are ready.' };
    sendHtml(res, 200, developerPages.renderReactivated({ config, developer: updated }), method, { 'Set-Cookie': devSessionCookie(fresh.id) });
  }

  function idleDeveloperMs(developer) {
    const last = Date.parse(developer.lastActiveAt || developer.createdAt || '');
    return Number.isFinite(last) ? now() - last : null;
  }

  async function warnIdleDeveloper(dev) {
    let marked = false;
    store.mutate((data) => {
      const target = data.developers.find((item) => item.id === dev.id);
      if (!target || target.status !== 'active' || target.warningSentAt) return;
      target.warningSentAt = isoNow();
      target.updatedAt = isoNow();
      marked = true;
    });
    if (!marked) return;
    logger.log(`Developer closing warning saved: ${dev.username}`);
    const updated = store.findDeveloperById(dev.id);
    if (!updated) return;
    const lastMs = Date.parse(updated.lastActiveAt || updated.createdAt || '');
    const deactivationAt = Number.isFinite(lastMs)
      ? new Date(lastMs + config.developerDeactivateDays * LIFECYCLE_DAY_MS).toISOString()
      : '';
    await emailService.sendToDeveloper(updated, 'closing_warning', {
      lastActiveAt: updated.lastActiveAt || updated.createdAt || '',
      deactivationAt
    });
  }

  async function deactivateIdleDeveloper(dev) {
    let changed = false;
    const moved = [];
    store.mutate((data) => {
      const target = data.developers.find((item) => item.id === dev.id);
      if (!target || target.status !== 'active') return;
      target.status = 'deactivated';
      target.deactivatedAt = isoNow();
      target.updatedAt = isoNow();
      changed = true;
      for (const ext of data.extensions) {
        if (ext.ownerId !== dev.id) continue;
        if (ext.status === 'published') {
          ext.status = 'unpublished';
          ext.draftReason = 'deactivation';
          ext.updatedAt = isoNow();
          moved.push(ext.name);
        }
      }
    });
    if (!changed) return;
    logger.log(`Developer account deactivated after ${config.developerDeactivateDays} days idle: ${dev.username}; ${moved.length} extension(s) moved to draft`);
    const updated = store.findDeveloperById(dev.id);
    if (updated) await emailService.sendToDeveloper(updated, 'deactivated', {});
  }

  async function deleteIdleDeveloper(dev) {
    const snapshot = { ...dev };
    // Send the deleted email first, while the account data is still here.
    await emailService.sendToDeveloper(snapshot, 'deleted', {});
    let removed = false;
    store.mutate((data) => {
      const index = data.developers.findIndex((item) => item.id === dev.id);
      if (index < 0) return;
      data.developers.splice(index, 1);
      removed = true;
      for (const ext of data.extensions) {
        if (ext.ownerId !== dev.id) continue;
        if (ext.status === 'published') {
          ext.status = 'unpublished';
          ext.draftReason = 'deactivation';
          ext.updatedAt = isoNow();
        }
        ext.ownerId = null;
      }
      if (!Array.isArray(data.deletedDevelopers)) data.deletedDevelopers = [];
      data.deletedDevelopers.push({
        id: dev.id,
        username: dev.username,
        status: 'deleted',
        lastActiveAt: dev.lastActiveAt || dev.createdAt || '',
        deletedAt: isoNow()
      });
      while (data.deletedDevelopers.length > 500) data.deletedDevelopers.shift();
    });
    if (!removed) return;
    for (const [sessionId, session] of devSessions.sessions) {
      if (session.userId === dev.id) devSessions.destroy(sessionId);
    }
    logger.log(`Developer account deleted after ${config.developerDeleteDays} days idle: ${dev.username}; extensions kept in draft with owner cleared`);
  }

  async function runDeveloperLifecycleOnce() {
    const warningMs = config.developerWarningDays * LIFECYCLE_DAY_MS;
    const deactivateMs = config.developerDeactivateDays * LIFECYCLE_DAY_MS;
    const deleteMs = config.developerDeleteDays * LIFECYCLE_DAY_MS;
    const developers = store.data.developers.slice();
    for (const dev of developers) {
      const idleMs = idleDeveloperMs(dev);
      if (idleMs === null || idleMs < warningMs) continue;
      // Deepest rule first: past the delete window the account is deleted,
      // past the deactivate window it is deactivated, otherwise it gets one warning.
      if (idleMs >= deleteMs) {
        await deleteIdleDeveloper(dev);
        continue;
      }
      if (dev.status === 'deactivated') continue;
      if (dev.status !== 'active') continue;
      if (idleMs >= deactivateMs) {
        await deactivateIdleDeveloper(dev);
        continue;
      }
      if (!dev.warningSentAt) await warnIdleDeveloper(dev);
    }
  }

  let lifecycleInFlight = null;
  function runDeveloperLifecycle() {
    if (lifecycleInFlight) return lifecycleInFlight;
    lifecycleInFlight = runDeveloperLifecycleOnce()
      .catch((error) => {
        logger.error(`Developer lifecycle check failed: ${error && error.message ? error.message : 'unknown error'}`);
      })
      .finally(() => { lifecycleInFlight = null; });
    return lifecycleInFlight;
  }

  async function handleAdminDeveloperVerifyPost(req, res, ctx, dev, method) {
    let parsed;
    try {
      parsed = await parseRequest(req, MAX_FORM_BYTES);
    } catch (error) {
      forbiddenPage(res, config);
      return;
    }
    if (!safeEqual(fieldValue(parsed.fields, '_csrf'), ctx.session.csrf)) {
      forbiddenPage(res, config);
      return;
    }
    store.mutate(() => {
      dev.verified = !dev.verified;
      dev.updatedAt = isoNow();
    });
    setFlash(req, 'success', dev.verified
      ? `${dev.username} is now a verified developer. New versions go live without approval.`
      : `${dev.username} is no longer verified. New versions need approval.`);
    if (dev.verified) await emailService.sendToDeveloper(dev, 'verified', {});
    redirect(res, '/admin/developers');
  }

  function handleAdminPageEditsList(req, res, ctx, method) {
    const flash = getFlash(req);
    sendHtml(res, 200, adminPages.renderPageEdits({
      config,
      csrf: ctx.session.csrf,
      admin: ctx.admin,
      pendingCount: pendingCount(),
      edits: store.data.pageEdits,
      extensions: store.data.extensions,
      developers: store.data.developers,
      notice: flash.notice,
      errorMessage: flash.errorMessage
    }), method);
  }

  async function handleAdminPageEditRevertPost(req, res, ctx, edit, method) {
    let parsed;
    try {
      parsed = await parseRequest(req, MAX_FORM_BYTES);
    } catch (error) {
      forbiddenPage(res, config);
      return;
    }
    if (!safeEqual(fieldValue(parsed.fields, '_csrf'), ctx.session.csrf)) {
      forbiddenPage(res, config);
      return;
    }
    if (edit.revertedAt) {
      setFlash(req, 'error', 'This page edit was already reverted.');
      redirect(res, '/admin/page-edits');
      return;
    }
    const ext = store.findExtensionById(edit.extensionId);
    if (!ext) {
      setFlash(req, 'error', 'The extension for this page edit no longer exists.');
      redirect(res, '/admin/page-edits');
      return;
    }
    const oldShots = Array.isArray(ext.screenshots) ? ext.screenshots.map((shot) => shot.file) : [];
    const changes = edit.changes || {};
    store.mutate(() => {
      for (const [field, change] of Object.entries(changes)) {
        if (field === 'screenshots') ext.screenshots = Array.isArray(change.from) ? change.from.slice() : [];
        else ext[field] = change.from;
      }
      ext.updatedAt = isoNow();
      edit.revertedAt = isoNow();
      edit.revertedBy = 'admin';
    });
    const keptShots = new Set((Array.isArray(ext.screenshots) ? ext.screenshots : []).map((shot) => shot.file));
    for (const file of oldShots) if (!keptShots.has(file)) removeUploadIfUnused(file);
    setFlash(req, 'success', 'Page edit reverted.');
    redirect(res, '/admin/page-edits');
  }

  // ---------------------------------------------------------------------
  // Developer: signup, login, logout and passkeys
  // ---------------------------------------------------------------------
  function handleDeveloperSignupGet(req, res, method) {
    const { session } = readDevSession(req);
    if (session && session.userId && store.findDeveloperById(session.userId)) {
      redirect(res, '/developer');
      return;
    }
    const fresh = ensureDevSession(req, res);
    sendHtml(res, 200, developerPages.renderSignup({ config, csrf: fresh.csrf }), method);
  }

  async function handleDeveloperSignupPost(req, res, method) {
    const { session } = readDevSession(req);
    if (session && session.userId && store.findDeveloperById(session.userId)) {
      redirect(res, '/developer');
      return;
    }
    let parsed;
    try {
      parsed = await parseRequest(req, MAX_FORM_BYTES);
    } catch (error) {
      sendHtml(res, 400, developerPages.renderSignup({ config, csrf: '', errorMessage: 'The form could not be read.' }), method);
      return;
    }
    const csrfSession = verifyDevCsrf(req, parsed.fields);
    if (!csrfSession) {
      developerForbiddenPage(res, config);
      return;
    }
    const ip = clientIp(req);
    if (!signupLimiter.check(`signup:ip:${ip}`).allowed) {
      sendHtml(res, 429, developerPages.renderSignup({
        config, csrf: csrfSession.csrf, errorMessage: 'Too many signup attempts. Wait a few minutes, then try again.'
      }), method, { 'Retry-After': '900' });
      return;
    }
    const fields = parsed.fields;
    const validation = validateDeveloperAccount({
      username: fieldValue(fields, 'username'),
      password: fieldValue(fields, 'password'),
      confirmPassword: fieldValue(fields, 'confirmPassword'),
      email: fieldValue(fields, 'email')
    });
    const errors = { ...validation.errors };
    if (!errors.username && store.findDeveloperByUsername(validation.values.username)) {
      errors.username = 'That username is already taken.';
    }
    const policyAgreed = fieldValue(fields, 'policyAgreed') === 'yes';
    const policyVersionGiven = fieldValue(fields, 'policyVersion');
    if (!policyAgreed || policyVersionGiven !== config.privacyVersion) {
      errors.policy = 'You must agree to the current Privacy Policy to create an account.';
    }
    if (Object.keys(errors).length > 0) {
      sendHtml(res, 400, developerPages.renderSignup({
        config,
        csrf: csrfSession.csrf,
        values: { username: fieldValue(fields, 'username'), email: fieldValue(fields, 'email') },
        errors
      }), method);
      return;
    }
    const { account, authIdPlain } = developersLib.createDeveloperAccount({
      username: validation.values.username,
      password: validation.values.password,
      email: validation.values.email,
      nowIso: isoNow()
    });
    account.emailSubscribed = validation.emailSubscribed;
    account.policyVersion = config.privacyVersion;
    account.policyAcceptedAt = isoNow();
    store.mutate((data) => { data.developers.push(account); });
    const fresh = devSessions.rotate(csrfSession.id, { userId: account.id });
    sendHtml(
      res,
      200,
      developerPages.renderAuthId({ config, csrf: fresh.csrf, developer: account, authId: authIdPlain }),
      method,
      { 'Set-Cookie': devSessionCookie(fresh.id) }
    );
  }

  function handleDeveloperLoginGet(req, res, method, username = '') {
    const { session } = readDevSession(req);
    if (session && session.userId && store.findDeveloperById(session.userId)) {
      redirect(res, '/developer');
      return;
    }
    const fresh = ensureDevSession(req, res);
    sendHtml(res, 200, developerPages.renderLogin({ config, csrf: fresh.csrf, values: { username } }), method);
  }

  async function handleDeveloperLoginPost(req, res, method) {
    let parsed;
    try {
      parsed = await parseRequest(req, MAX_FORM_BYTES);
    } catch (error) {
      sendHtml(res, 400, developerPages.renderLogin({ config, csrf: '', errorMessage: 'The form could not be read.' }), method);
      return;
    }
    const { fields } = parsed;
    const session = verifyDevCsrf(req, fields);
    if (!session) {
      developerForbiddenPage(res, config);
      return;
    }
    const ip = clientIp(req);
    const rate = loginLimiter.check(`devlogin:ip:${ip}`);
    if (!rate.allowed) {
      const message = `Too many login attempts. Try again in ${formatWait(rate.retryAfterSeconds)}.`;
      sendHtml(res, 429, developerPages.renderLogin({ config, csrf: session.csrf, errorMessage: message }), method, {
        'Retry-After': String(rate.retryAfterSeconds)
      });
      return;
    }
    const username = fieldValue(fields, 'username').trim();
    const password = fieldValue(fields, 'password');
    const authId = fieldValue(fields, 'authId');
    const code = fieldValue(fields, 'code').trim();
    const keys = devLockKeys(ip, username);
    let locked = 0;
    for (const key of keys) locked = Math.max(locked, lockedSeconds(key));
    if (locked > 0) {
      sendHtml(res, 429, developerPages.renderLogin({
        config, csrf: session.csrf, values: { username }, errorMessage: `Too many failed attempts. Try again in ${formatWait(locked)}.`
      }), method, { 'Retry-After': String(locked) });
      return;
    }
    if (!username || !password) {
      sendHtml(res, 400, developerPages.renderLogin({
        config, csrf: session.csrf, values: { username }, errorMessage: 'Enter your username and password.'
      }), method);
      return;
    }
    const developer = store.findDeveloperByUsername(username);
    const canLogIn = developer && (developer.status === 'active' || developer.status === 'deactivated');
    const ok = canLogIn && developersLib.verifyDeveloperLogin(developer, {
      password,
      authId,
      code,
      nowMs: now()
    });
    if (!ok) {
      for (const key of keys) recordLoginFailure(key);
      sendHtml(res, 401, developerPages.renderLogin({
        config,
        csrf: session.csrf,
        values: { username },
        errorMessage: 'The username, password, auth ID or code is not correct.'
      }), method);
      return;
    }
    for (const key of keys) loginFailures.delete(key);
    const wasDeactivated = developer.status === 'deactivated';
    store.mutate((data) => {
      const target = data.developers.find((item) => item.id === developer.id);
      if (!target) return;
      target.lastActiveAt = isoNow();
      if (target.status === 'deactivated') {
        target.status = 'active';
        target.warningSentAt = '';
        target.deactivatedAt = '';
      }
      target.updatedAt = isoNow();
    });
    if (wasDeactivated) logger.log(`Developer account reactivated by login: ${developer.username}`);
    const fresh = devSessions.rotate(session.id, { userId: developer.id });
    if (wasDeactivated) {
      fresh.flash = { type: 'success', message: 'Your account is active again. Your extensions are still drafts; publish each one from its page when you are ready.' };
    }
    redirect(res, '/developer', { 'Set-Cookie': devSessionCookie(fresh.id) });
  }

  async function handleDeveloperLogoutPost(req, res, method) {
    let parsed;
    try {
      parsed = await parseRequest(req, MAX_FORM_BYTES);
    } catch (error) {
      developerForbiddenPage(res, config);
      return;
    }
    const session = verifyDevCsrf(req, parsed.fields);
    if (!session) {
      developerForbiddenPage(res, config);
      return;
    }
    devSessions.destroy(session.id);
    redirect(res, '/developer/login', { 'Set-Cookie': clearDevSessionCookie() });
  }

  async function handlePasskeyRegisterOptionsPost(req, res, method) {
    const ctx = requireDeveloper(req, res);
    if (!ctx) return;
    const body = await parseJsonBody(req);
    if (!body) return sendJson(res, 400, { ok: false, message: 'The request could not be read.' });
    if (!safeEqual(String(body._csrf || ''), ctx.session.csrf)) {
      return sendJson(res, 403, { ok: false, message: 'The form token was missing or expired. Reload the page and try again.' });
    }
    const { rpId } = webauthnSettings();
    const challenge = webauthn.randomChallenge();
    ctx.session.webauthn = { type: 'register', challenge, developerId: ctx.developer.id, expiresAt: now() + 5 * 60 * 1000 };
    sendJson(res, 200, {
      challenge,
      rp: { name: 'Napture Extension Shop', id: rpId },
      user: { id: webauthn.base64url(Buffer.from(ctx.developer.id, 'utf8')), name: ctx.developer.username, displayName: ctx.developer.username },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -8 }],
      timeout: 60000,
      attestation: 'none',
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' },
      excludeCredentials: (ctx.developer.passkeys || []).map((passkey) => ({ type: 'public-key', id: passkey.id }))
    });
  }

  async function handlePasskeyRegisterPost(req, res, method) {
    const ctx = requireDeveloper(req, res);
    if (!ctx) return;
    const body = await parseJsonBody(req);
    if (!body) return sendJson(res, 400, { ok: false, message: 'The request could not be read.' });
    if (!safeEqual(String(body._csrf || ''), ctx.session.csrf)) {
      return sendJson(res, 403, { ok: false, message: 'The form token was missing or expired. Reload the page and try again.' });
    }
    const pending = ctx.session.webauthn;
    ctx.session.webauthn = null;
    if (!pending || pending.type !== 'register' || pending.developerId !== ctx.developer.id || !(pending.expiresAt > now())) {
      return sendJson(res, 400, { ok: false, message: 'The passkey request expired. Try again.' });
    }
    const { origin, rpId } = webauthnSettings();
    let verified;
    try {
      const credential = body.response;
      verified = webauthn.verifyRegistration({
        response: credential && credential.response,
        expectedChallenge: pending.challenge,
        expectedOrigin: origin,
        expectedRpId: rpId
      });
    } catch (error) {
      return sendJson(res, 400, { ok: false, message: 'The passkey could not be set up. Try again.' });
    }
    if (store.data.developers.some((dev) => (dev.passkeys || []).some((passkey) => passkey.id === verified.credentialId))) {
      return sendJson(res, 409, { ok: false, message: 'This passkey is already saved.' });
    }
    const transports = Array.isArray(body.transports)
      ? body.transports.filter((item) => typeof item === 'string').slice(0, 4)
      : [];
    const name = cleanText(body.name).slice(0, 60) || 'Passkey';
    store.mutate((data) => {
      const target = data.developers.find((item) => item.id === ctx.developer.id);
      if (!target) return;
      target.passkeys = target.passkeys || [];
      target.passkeys.push({
        id: verified.credentialId,
        publicKeyJwk: verified.publicKeyJwk,
        alg: verified.alg,
        algId: verified.algId,
        counter: verified.signCount || 0,
        transports,
        name,
        createdAt: isoNow()
      });
      target.updatedAt = isoNow();
    });
    sendJson(res, 200, { ok: true });
  }

  async function handlePasskeyLoginOptionsPost(req, res, method) {
    const { session } = readDevSession(req);
    if (!session) return sendJson(res, 403, { ok: false, message: 'The form token was missing or expired. Reload the page and try again.' });
    const body = await parseJsonBody(req);
    if (!body) return sendJson(res, 400, { ok: false, message: 'The request could not be read.' });
    if (!safeEqual(String(body._csrf || ''), session.csrf)) {
      return sendJson(res, 403, { ok: false, message: 'The form token was missing or expired. Reload the page and try again.' });
    }
    const ip = clientIp(req);
    const rate = loginLimiter.check(`devlogin:ip:${ip}`);
    if (!rate.allowed) return sendJson(res, 429, { ok: false, message: 'Too many login attempts. Try again later.' });
    const username = cleanText(body.username);
    if (!username) return sendJson(res, 400, { ok: false, message: 'Enter your username first.' });
    const developer = store.findDeveloperByUsername(username);
    const { rpId } = webauthnSettings();
    const challenge = webauthn.randomChallenge();
    session.webauthn = {
      type: 'login',
      challenge,
      developerId: developer && (developer.status === 'active' || developer.status === 'deactivated') ? developer.id : null,
      expiresAt: now() + 5 * 60 * 1000
    };
    const passkeys = developer ? (developer.passkeys || []) : [];
    sendJson(res, 200, {
      challenge,
      rpId,
      timeout: 60000,
      userVerification: 'preferred',
      allowCredentials: passkeys.map((passkey) => ({ type: 'public-key', id: passkey.id, transports: passkey.transports || [] }))
    });
  }

  async function handlePasskeyLoginPost(req, res, method) {
    const { session } = readDevSession(req);
    if (!session) return sendJson(res, 403, { ok: false, message: 'The form token was missing or expired. Reload the page and try again.' });
    const body = await parseJsonBody(req);
    if (!body) return sendJson(res, 400, { ok: false, message: 'The request could not be read.' });
    if (!safeEqual(String(body._csrf || ''), session.csrf)) {
      return sendJson(res, 403, { ok: false, message: 'The form token was missing or expired. Reload the page and try again.' });
    }
    const ip = clientIp(req);
    const rate = loginLimiter.check(`devlogin:ip:${ip}`);
    if (!rate.allowed) return sendJson(res, 429, { ok: false, message: 'Too many login attempts. Try again later.' });
    const pending = session.webauthn;
    session.webauthn = null;
    const username = cleanText(body.username);
    const keys = devLockKeys(ip, username);
    let locked = 0;
    for (const key of keys) locked = Math.max(locked, lockedSeconds(key));
    if (locked > 0) return sendJson(res, 429, { ok: false, message: 'Too many failed attempts. Try again later.' });
    if (!pending || pending.type !== 'login' || !pending.developerId || !(pending.expiresAt > now())) {
      return sendJson(res, 400, { ok: false, message: 'The passkey request expired. Try again.' });
    }
    const developer = store.findDeveloperById(pending.developerId);
    const credential = body.response || {};
    const rawId = typeof credential.id === 'string' ? credential.id : '';
    const passkey = developer && (developer.status === 'active' || developer.status === 'deactivated')
      ? (developer.passkeys || []).find((item) => item.id === rawId)
      : null;
    const { origin, rpId } = webauthnSettings();
    let verified = null;
    if (developer && passkey) {
      try {
        verified = webauthn.verifyAssertion({
          response: credential.response,
          credential: passkey,
          expectedChallenge: pending.challenge,
          expectedOrigin: origin,
          expectedRpId: rpId
        });
      } catch (error) {
        verified = null;
      }
    }
    if (!developer || !passkey || !verified) {
      for (const key of keys) recordLoginFailure(key);
      return sendJson(res, 401, { ok: false, message: 'That passkey could not log you in. Try again or use your password.' });
    }
    for (const key of keys) loginFailures.delete(key);
    const wasDeactivated = developer.status === 'deactivated';
    store.mutate((data) => {
      const target = data.developers.find((item) => item.id === developer.id);
      if (!target) return;
      const stored = (target.passkeys || []).find((item) => item.id === passkey.id);
      if (stored) stored.counter = verified.signCount;
      target.lastActiveAt = isoNow();
      if (target.status === 'deactivated') {
        target.status = 'active';
        target.warningSentAt = '';
        target.deactivatedAt = '';
      }
      target.updatedAt = isoNow();
    });
    if (wasDeactivated) logger.log(`Developer account reactivated by login: ${developer.username}`);
    const fresh = devSessions.rotate(session.id, { userId: developer.id });
    if (wasDeactivated) {
      fresh.flash = { type: 'success', message: 'Your account is active again. Your extensions are still drafts; publish each one from its page when you are ready.' };
    }
    sendJson(res, 200, { ok: true, redirect: '/developer' }, { 'Set-Cookie': devSessionCookie(fresh.id) });
  }

  // ---------------------------------------------------------------------
  // Developer: dashboard, extensions and updates
  // ---------------------------------------------------------------------
  function developerItems(developer) {
    const limit = developersLib.MAX_EXTENSIONS_PER_ACCOUNT;
    const items = [];
    for (const sub of store.data.submissions) {
      if (sub.developerId !== developer.id) continue;
      if ((sub.kind || 'new') !== 'new' || sub.status === 'approved') continue;
      const record = sub.data || {};
      items.push({
        kind: 'submission',
        id: sub.id,
        name: record.name || 'Untitled',
        statusLabel: sub.status === 'rejected' ? 'rejected' : sub.status === 'draft' ? 'draft' : 'pending',
        version: record.version || '',
        downloads: null,
        updatedAt: sub.reviewedAt || sub.submittedAt,
        note: sub.status === 'rejected' && sub.note
          ? `Admin note: ${sub.note}`
          : sub.status === 'draft' ? 'Draft. Open it to submit for review.' : ''
      });
    }
    for (const ext of store.data.extensions) {
      if (ext.ownerId !== developer.id) continue;
      const pendingVersion = findPendingVersionSubmission(ext.id);
      items.push({
        kind: 'extension',
        id: ext.id,
        slug: ext.slug,
        name: ext.name,
        statusLabel: ext.status === 'published' ? 'live' : 'draft',
        canUnpublish: ext.status === 'published',
        canPublish: ext.status !== 'published' && (ext.draftReason === 'deactivation' || ext.draftReason === 'developer'),
        version: ext.version,
        downloads: ext.downloads.total,
        updatedAt: ext.updatedAt,
        note: ext.status !== 'published' && ext.draftReason === 'deactivation'
          ? 'Draft after account deactivation. Open it to publish again.'
          : ext.status !== 'published' && ext.draftReason === 'developer'
            ? 'Unpublished by you. Open it to publish again.'
            : '',
        versionNote: pendingVersion ? 'New version waiting for review' : ''
      });
    }
    items.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    return { items, limit, used: ownedExtensionCount(developer.id) };
  }

  function handleDeveloperDashboardGet(req, res, method) {
    const ctx = requireDeveloper(req, res);
    if (!ctx) return;
    touchDeveloper(ctx.developer);
    const flash = getDevFlash(req);
    const { items, limit, used } = developerItems(ctx.developer);
    sendHtml(res, 200, developerPages.renderDashboard({
      config,
      csrf: ctx.session.csrf,
      developer: ctx.developer,
      items,
      used,
      limit,
      notice: flash.notice,
      errorMessage: flash.errorMessage
    }), method);
  }

  function handleDeveloperNewGet(req, res, method) {
    const ctx = requireDeveloper(req, res);
    if (!ctx) return;
    touchDeveloper(ctx.developer);
    sendHtml(res, 200, developerPages.renderNewExtension({
      config,
      csrf: ctx.session.csrf,
      developer: ctx.developer,
      values: { email: ctx.developer.email || '' }
    }), method);
  }

  function handleDeveloperExtensionGet(req, res, ctx, id, method, extra = {}) {
    const ext = findOwnedExtension(ctx.developer.id, id);
    if (ext) {
      const flash = getDevFlash(req);
      const versionRequests = store.data.submissions.filter((sub) => sub.kind === 'version' && sub.extensionId === ext.id && sub.developerId === ctx.developer.id);
      const pageEdits = store.data.pageEdits.filter((edit) => edit.extensionId === ext.id);
      sendHtml(res, extra.status || 200, developerPages.renderExtensionDetail({
        config,
        csrf: ctx.session.csrf,
        developer: ctx.developer,
        ext,
        errors: extra.errors || {},
        errorMessage: extra.errorMessage || flash.errorMessage,
        notice: extra.notice || flash.notice,
        versionErrors: extra.versionErrors || {},
        versionErrorMessage: extra.versionErrorMessage || '',
        versionNotice: extra.versionNotice || '',
        pageEdits,
        versionRequests
      }), method);
      return true;
    }
    const sub = findOwnedNewSubmission(ctx.developer.id, id);
    if (sub) {
      const flash = getDevFlash(req);
      sendHtml(res, extra.status || 200, developerPages.renderSubmissionDetail({
        config,
        csrf: ctx.session.csrf,
        developer: ctx.developer,
        submission: sub,
        errors: extra.errors || {},
        errorMessage: extra.errorMessage || flash.errorMessage,
        notice: extra.notice || flash.notice
      }), method);
      return true;
    }
    developerNotFoundPage(res, config, method);
    return false;
  }

  function parseScreenshotList({ fields, files, existing }) {
    const removeList = fieldList(fields, 'remove_screenshot');
    const list = Array.isArray(existing) ? existing : [];
    const kept = list.filter((shot) => !removeList.includes(shot.file));
    const removed = list.filter((shot) => removeList.includes(shot.file));
    const shotFiles = nonEmptyFiles(files, 'screenshots');
    const newShots = [];
    let error = '';
    if (kept.length + shotFiles.length > config.maxScreenshots) {
      error = `Add up to ${config.maxScreenshots} screenshots in total.`;
    } else {
      for (const file of shotFiles) {
        const check = validateScreenshot(file.data, { maxBytes: config.maxScreenshotBytes });
        if (!check.ok) {
          error = check.message;
          break;
        }
        newShots.push({ data: file.data, ext: check.ext });
      }
    }
    return { kept, removed, newShots, error };
  }

  function sameShots(a, b) {
    const listA = (Array.isArray(a) ? a : []).map((shot) => shot.file);
    const listB = (Array.isArray(b) ? b : []).map((shot) => shot.file);
    return JSON.stringify(listA) === JSON.stringify(listB);
  }

  async function handleDeveloperPageEditPost(req, res, ctx, id, method) {
    let parsed;
    try {
      parsed = await parseRequest(req, maxUploadBodyBytes);
    } catch (error) {
      handleDeveloperExtensionGet(req, res, ctx, id, method, {
        status: 400,
        errorMessage: error && error.code === 'PAYLOAD_TOO_LARGE' ? 'The upload is too large.' : 'The form could not be read.'
      });
      return;
    }
    const { fields, files } = parsed;
    if (!safeEqual(fieldValue(fields, '_csrf'), ctx.session.csrf)) {
      developerForbiddenPage(res, config);
      return;
    }
    const ext = findOwnedExtension(ctx.developer.id, id);
    if (ext) {
      const before = {
        name: ext.name || '',
        author: ext.author || '',
        emailPublic: Boolean(ext.emailPublic),
        bio: ext.bio || '',
        description: ext.description || '',
        category: ext.category || '',
        githubUrl: ext.githubUrl || '',
        license: ext.license || 'NONE',
        screenshots: Array.isArray(ext.screenshots) ? ext.screenshots.slice() : []
      };
      const validation = validateExtensionFields({
        name: fieldValue(fields, 'name'),
        author: fieldValue(fields, 'author'),
        email: ext.email || '',
        emailPublic: fieldValue(fields, 'emailPublic') === 'yes',
        bio: fieldValue(fields, 'bio'),
        description: fieldValue(fields, 'description'),
        category: fieldValue(fields, 'category'),
        version: ext.version || '1.0.0',
        githubUrl: fieldValue(fields, 'githubUrl'),
        license: fieldValue(fields, 'license')
      }, { requireEmail: false });
      const errors = { ...validation.errors };
      const shots = parseScreenshotList({ fields, files, existing: before.screenshots });
      if (shots.error) errors.screenshots = shots.error;
      if (Object.keys(errors).length > 0) {
        handleDeveloperExtensionGet(req, res, ctx, id, method, {
          status: 400, errors, errorMessage: 'Please fix the highlighted fields.'
        });
        return;
      }
      let saved;
      try {
        saved = saveUploads(null, shots.newShots);
      } catch (error) {
        throw error;
      }
      const after = {
        name: validation.values.name,
        author: composeAuthorList(ctx.developer.username, validation.values.author),
        emailPublic: validation.values.emailPublic,
        bio: validation.values.bio,
        description: validation.values.description,
        category: validation.values.category,
        githubUrl: validation.values.githubUrl,
        license: validation.values.license,
        screenshots: shots.kept.concat(saved.screenshots)
      };
      const changes = {};
      for (const field of ['name', 'author', 'emailPublic', 'bio', 'description', 'category', 'githubUrl', 'license']) {
        if (before[field] !== after[field]) changes[field] = { from: before[field], to: after[field] };
      }
      if (!sameShots(before.screenshots, after.screenshots)) {
        changes.screenshots = { from: before.screenshots, to: after.screenshots };
      }
      if (Object.keys(changes).length === 0) {
        for (const shot of saved.screenshots) removeUploadIfUnused(shot.file);
        setDevFlash(req, 'success', 'No page changes to save.');
        redirect(res, `/developer/extensions/${ext.id}`);
        return;
      }
      const iso = isoNow();
      store.mutate((data) => {
        ext.name = after.name;
        ext.author = after.author;
        ext.emailPublic = after.emailPublic;
        ext.bio = after.bio;
        ext.description = after.description;
        ext.category = after.category;
        ext.githubUrl = after.githubUrl;
        ext.license = after.license;
        ext.screenshots = after.screenshots;
        ext.updatedAt = iso;
        data.pageEdits.push({
          id: developersLib.randomId(),
          extensionId: ext.id,
          extensionName: ext.name,
          developerId: ctx.developer.id,
          developerUsername: ctx.developer.username,
          createdAt: iso,
          changes,
          revertedAt: null,
          revertedBy: null
        });
      });
      for (const shot of shots.removed) removeUploadIfUnused(shot.file);
      touchDeveloper(ctx.developer);
      setDevFlash(req, 'success', 'Page changes saved and live.');
      redirect(res, `/developer/extensions/${ext.id}`);
      return;
    }
    const sub = findOwnedNewSubmission(ctx.developer.id, id);
    if (!sub) {
      developerNotFoundPage(res, config, method);
      return;
    }
    const record = sub.data || {};
    const validation = validateExtensionFields({
      name: fieldValue(fields, 'name'),
      author: fieldValue(fields, 'author'),
      email: record.email || '',
      emailPublic: fieldValue(fields, 'emailPublic') === 'yes',
      bio: fieldValue(fields, 'bio'),
      description: fieldValue(fields, 'description'),
      category: fieldValue(fields, 'category'),
      version: fieldValue(fields, 'version'),
      githubUrl: fieldValue(fields, 'githubUrl'),
      license: fieldValue(fields, 'license')
    }, { requireEmail: false });
    const errors = { ...validation.errors };
    const shots = parseScreenshotList({ fields, files, existing: record.screenshots || [] });
    if (shots.error) errors.screenshots = shots.error;
    if (Object.keys(errors).length > 0) {
      handleDeveloperExtensionGet(req, res, ctx, id, method, {
        status: 400, errors, errorMessage: 'Please fix the highlighted fields.'
      });
      return;
    }
    const saved = saveUploads(null, shots.newShots);
    const oldStatus = sub.status;
    const wantsSubmit = oldStatus === 'draft' && fieldValue(fields, 'intent') === 'submit';
    let nextStatus = oldStatus;
    if (oldStatus === 'rejected' || wantsSubmit) nextStatus = 'pending';
    store.mutate(() => {
      sub.data = {
        ...record,
        ...validation.values,
        author: composeAuthorList(ctx.developer.username, validation.values.author),
        email: record.email || '',
        screenshots: shots.kept.concat(saved.screenshots)
      };
      if (nextStatus !== oldStatus) {
        sub.status = nextStatus;
        sub.reviewedAt = null;
        sub.note = '';
        if (oldStatus === 'draft') sub.submittedAt = isoNow();
      }
    });
    for (const shot of shots.removed) removeUploadIfUnused(shot.file);
    touchDeveloper(ctx.developer);
    if (nextStatus === 'pending' && nextStatus !== oldStatus) {
      await notifyNewSubmission(sub, ctx.developer);
    }
    let message = 'Saved.';
    if (nextStatus === 'pending') message = 'Saved. This extension is waiting for admin review.';
    else if (oldStatus === 'draft') message = 'Draft saved. Only you can see it until you submit it for review.';
    setDevFlash(req, 'success', message);
    redirect(res, `/developer/extensions/${sub.id}`);
  }

  async function handleDeveloperVersionPost(req, res, ctx, id, method) {
    let parsed;
    try {
      parsed = await parseRequest(req, maxUploadBodyBytes);
    } catch (error) {
      handleDeveloperExtensionGet(req, res, ctx, id, method, {
        status: 400,
        versionErrorMessage: error && error.code === 'PAYLOAD_TOO_LARGE' ? 'The upload is too large.' : 'The form could not be read.'
      });
      return;
    }
    const { fields, files } = parsed;
    if (!safeEqual(fieldValue(fields, '_csrf'), ctx.session.csrf)) {
      developerForbiddenPage(res, config);
      return;
    }
    const ext = findOwnedExtension(ctx.developer.id, id);
    if (!ext) {
      developerNotFoundPage(res, config, method);
      return;
    }
    const ip = clientIp(req);
    const rate = publishLimiter.check(`version:ip:${ip}`);
    if (!rate.allowed) {
      handleDeveloperExtensionGet(req, res, ctx, id, method, {
        status: 429,
        versionErrorMessage: `Too many uploads from this connection. Please try again in ${formatWait(rate.retryAfterSeconds)}.`
      });
      return;
    }
    const newVersion = cleanText(fieldValue(fields, 'version'));
    const validation = validateExtensionFields({
      ...extensionFieldValues(ext),
      version: newVersion
    }, { requireEmail: false });
    const versionErrors = {};
    if (validation.errors.version) versionErrors.version = validation.errors.version;
    if (fieldValue(fields, 'rights') !== 'yes') {
      versionErrors.rights = 'Confirm that you have the right to distribute this extension and its screenshots.';
    }
    const uploads = checkUploads({ files, values: {}, errors: versionErrors, config, requireZip: true, requireRights: false, fields });
    if (!versionErrors.zip && findPendingVersionSubmission(ext.id) && !ctx.developer.verified) {
      versionErrors.zip = 'A version update for this extension is already waiting for admin approval.';
    }
    if (Object.keys(versionErrors).length > 0) {
      handleDeveloperExtensionGet(req, res, ctx, id, method, {
        status: 400, versionErrors, versionErrorMessage: 'Please fix the highlighted fields.'
      });
      return;
    }
    const saved = saveUploads(uploads.zip, []);
    const iso = isoNow();
    const manifest = uploads.zip.manifest;
    const zipBuffer = uploads.zip.buffer;

    if (ctx.developer.verified) {
      const oldZip = ext.zipFile;
      store.mutate(() => {
        ext.version = newVersion;
        ext.zipFile = saved.zipFile;
        ext.size = zipBuffer.length;
        ext.zipSha256 = saved.zipSha256;
        ext.manifestName = manifest.name;
        ext.manifestVersion = manifest.version;
        ext.updatedAt = iso;
      });
      if (oldZip && oldZip !== saved.zipFile) removeUploadIfUnused(oldZip);
      touchDeveloper(ctx.developer);
      setDevFlash(req, 'success', `Version ${newVersion} is live.`);
      redirect(res, `/developer/extensions/${ext.id}`);
      return;
    }

    let versionSubmission;
    try {
      versionSubmission = store.addSubmission({
        kind: 'version',
        developerId: ctx.developer.id,
        extensionId: ext.id,
        submittedAt: iso,
        data: {
          extensionId: ext.id,
          ...extensionFieldValues(ext),
          version: newVersion,
          size: zipBuffer.length,
          zipFile: saved.zipFile,
          zipSha256: saved.zipSha256,
          screenshots: [],
          manifestName: manifest.name,
          manifestVersion: manifest.version,
          previousVersion: ext.version
        }
      });
    } catch (error) {
      removeUploadIfUnused(saved.zipFile);
      throw error;
    }
    touchDeveloper(ctx.developer);
    await notifyNewSubmission(versionSubmission, ctx.developer);
    setDevFlash(req, 'success', `Version ${newVersion} was sent to the admin review queue.`);
    redirect(res, `/developer/extensions/${ext.id}`);
  }

  async function handleDeveloperPublishPost(req, res, ctx, id, method) {
    let parsed;
    try {
      parsed = await parseRequest(req, MAX_FORM_BYTES);
    } catch (error) {
      developerForbiddenPage(res, config);
      return;
    }
    if (!safeEqual(fieldValue(parsed.fields, '_csrf'), ctx.session.csrf)) {
      developerForbiddenPage(res, config);
      return;
    }
    const ext = findOwnedExtension(ctx.developer.id, id);
    if (!ext) {
      developerNotFoundPage(res, config, method);
      return;
    }
    if (ext.status === 'published') {
      setDevFlash(req, 'success', 'This extension is already live.');
      redirect(res, `/developer/extensions/${ext.id}`);
      return;
    }
    if (ext.draftReason !== 'deactivation' && ext.draftReason !== 'developer') {
      setDevFlash(req, 'error', 'This extension is hidden by the admin and cannot be published from here.');
      redirect(res, `/developer/extensions/${ext.id}`);
      return;
    }
    store.mutate((data) => {
      const target = data.extensions.find((item) => item.id === ext.id && item.ownerId === ctx.developer.id);
      if (!target) return;
      target.status = 'published';
      target.draftReason = '';
      target.updatedAt = isoNow();
    });
    touchDeveloper(ctx.developer);
    setDevFlash(req, 'success', 'Extension published again.');
    redirect(res, `/developer/extensions/${ext.id}`);
  }

  async function handleDeveloperUnpublishPost(req, res, ctx, id, method) {
    let parsed;
    try {
      parsed = await parseRequest(req, MAX_FORM_BYTES);
    } catch (error) {
      developerForbiddenPage(res, config);
      return;
    }
    if (!safeEqual(fieldValue(parsed.fields, '_csrf'), ctx.session.csrf)) {
      developerForbiddenPage(res, config);
      return;
    }
    const ext = findOwnedExtension(ctx.developer.id, id);
    if (!ext) {
      developerNotFoundPage(res, config, method);
      return;
    }
    if (ext.status !== 'published') {
      setDevFlash(req, 'error', 'This extension is already unpublished.');
      redirect(res, `/developer/extensions/${ext.id}`);
      return;
    }
    store.mutate((data) => {
      const target = data.extensions.find((item) => item.id === ext.id && item.ownerId === ctx.developer.id);
      if (!target) return;
      target.status = 'unpublished';
      target.draftReason = 'developer';
      target.updatedAt = isoNow();
    });
    touchDeveloper(ctx.developer);
    setDevFlash(req, 'success', 'Extension unpublished. It is hidden from the shop until you publish it again.');
    redirect(res, `/developer/extensions/${ext.id}`);
  }

  // ---------------------------------------------------------------------
  // Developer: account settings
  // ---------------------------------------------------------------------
  function handleDeveloperSettingsGet(req, res, ctx, method, extra = {}) {
    const flash = getDevFlash(req);
    const secret = ctx.session.devTotpSecret || '';
    const totpSetup = secret
      ? {
        secret,
        qr: qr.qrSvg(totp.otpauthUrl(secret, ctx.developer.username), { label: 'Authenticator QR code' })
      }
      : null;
    sendHtml(res, extra.status || 200, developerPages.renderSettings({
      config,
      csrf: ctx.session.csrf,
      developer: ctx.developer,
      totpSetup,
      notice: extra.notice || flash.notice,
      errorMessage: extra.errorMessage || flash.errorMessage
    }), method);
  }

  async function handleDeveloperEmailPost(req, res, ctx, method) {
    let parsed;
    try {
      parsed = await parseRequest(req, MAX_FORM_BYTES);
    } catch (error) {
      developerForbiddenPage(res, config);
      return;
    }
    if (!safeEqual(fieldValue(parsed.fields, '_csrf'), ctx.session.csrf)) {
      developerForbiddenPage(res, config);
      return;
    }
    const check = validateDeveloperEmail(fieldValue(parsed.fields, 'email'));
    if (!check.ok) {
      handleDeveloperSettingsGet(req, res, ctx, method, { status: 400, errorMessage: check.error });
      return;
    }
    const subscribed = fieldValue(parsed.fields, 'emailSubscribed') === 'yes' && Boolean(check.value);
    store.mutate((data) => {
      const target = data.developers.find((item) => item.id === ctx.developer.id);
      if (!target) return;
      target.email = check.value;
      target.emailSubscribed = subscribed;
      target.updatedAt = isoNow();
    });
    setDevFlash(req, 'success', 'Email settings saved.');
    redirect(res, '/developer/settings');
  }

  async function handleDeveloperAuthIdDisablePost(req, res, ctx, method) {
    let parsed;
    try {
      parsed = await parseRequest(req, MAX_FORM_BYTES);
    } catch (error) {
      developerForbiddenPage(res, config);
      return;
    }
    if (!safeEqual(fieldValue(parsed.fields, '_csrf'), ctx.session.csrf)) {
      developerForbiddenPage(res, config);
      return;
    }
    store.mutate((data) => {
      const target = data.developers.find((item) => item.id === ctx.developer.id);
      if (!target) return;
      target.authIdEnabled = false;
      target.authId = null;
      target.updatedAt = isoNow();
    });
    setDevFlash(req, 'success', 'The auth ID is off. You now log in with your username and password only.');
    redirect(res, '/developer/settings');
  }

  async function handleDeveloperTotpBeginPost(req, res, ctx, method) {
    let parsed;
    try {
      parsed = await parseRequest(req, MAX_FORM_BYTES);
    } catch (error) {
      developerForbiddenPage(res, config);
      return;
    }
    if (!safeEqual(fieldValue(parsed.fields, '_csrf'), ctx.session.csrf)) {
      developerForbiddenPage(res, config);
      return;
    }
    ctx.session.devTotpSecret = totp.generateSecret();
    redirect(res, '/developer/settings');
  }

  async function handleDeveloperTotpConfirmPost(req, res, ctx, method) {
    let parsed;
    try {
      parsed = await parseRequest(req, MAX_FORM_BYTES);
    } catch (error) {
      developerForbiddenPage(res, config);
      return;
    }
    if (!safeEqual(fieldValue(parsed.fields, '_csrf'), ctx.session.csrf)) {
      developerForbiddenPage(res, config);
      return;
    }
    const secret = ctx.session.devTotpSecret || '';
    if (!secret) {
      setDevFlash(req, 'error', 'Start the 2FA setup again.');
      redirect(res, '/developer/settings');
      return;
    }
    const code = fieldValue(parsed.fields, 'totpCode');
    if (!totp.verifyTotp(secret, code, { now: now() })) {
      handleDeveloperSettingsGet(req, res, ctx, method, {
        status: 400,
        errorMessage: 'That code is not valid. Check the time on your device and try the current code.'
      });
      return;
    }
    store.mutate((data) => {
      const target = data.developers.find((item) => item.id === ctx.developer.id);
      if (!target) return;
      target.totp = { secret, confirmed: true };
      target.updatedAt = isoNow();
    });
    ctx.session.devTotpSecret = null;
    setDevFlash(req, 'success', '2FA is on. Login now needs a 6 digit code from your authenticator app.');
    redirect(res, '/developer/settings');
  }

  async function handleDeveloperTotpDisablePost(req, res, ctx, method) {
    let parsed;
    try {
      parsed = await parseRequest(req, MAX_FORM_BYTES);
    } catch (error) {
      developerForbiddenPage(res, config);
      return;
    }
    if (!safeEqual(fieldValue(parsed.fields, '_csrf'), ctx.session.csrf)) {
      developerForbiddenPage(res, config);
      return;
    }
    store.mutate((data) => {
      const target = data.developers.find((item) => item.id === ctx.developer.id);
      if (!target) return;
      target.totp = { secret: '', confirmed: false };
      target.updatedAt = isoNow();
    });
    setDevFlash(req, 'success', '2FA is off.');
    redirect(res, '/developer/settings');
  }

  async function handleDeveloperPasskeyDeletePost(req, res, ctx, method) {
    let parsed;
    try {
      parsed = await parseRequest(req, MAX_FORM_BYTES);
    } catch (error) {
      developerForbiddenPage(res, config);
      return;
    }
    if (!safeEqual(fieldValue(parsed.fields, '_csrf'), ctx.session.csrf)) {
      developerForbiddenPage(res, config);
      return;
    }
    const id = fieldValue(parsed.fields, 'id');
    let removed = false;
    store.mutate((data) => {
      const target = data.developers.find((item) => item.id === ctx.developer.id);
      if (!target) return;
      const before = (target.passkeys || []).length;
      target.passkeys = (target.passkeys || []).filter((passkey) => passkey.id !== id);
      removed = target.passkeys.length !== before;
      target.updatedAt = isoNow();
    });
    setDevFlash(req, removed ? 'success' : 'error', removed ? 'Passkey removed.' : 'That passkey was not found.');
    redirect(res, '/developer/settings');
  }

  // ---------------------------------------------------------------------
  // Request router
  // ---------------------------------------------------------------------
  async function handle(req, res) {
    const method = (req.method || 'GET').toUpperCase();
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch (error) {
      sendText(res, 400, 'Bad request', 'text/plain; charset=utf-8', method);
      return;
    }
    const pathname = url.pathname;
    // Pick up outside changes to shop.json, such as `node server.js reset-admin`.
    store.reloadIfChanged();

    if (pathname === '/healthz') {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/robots.txt') {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      return sendText(res, 200, ROBOTS_TXT, 'text/plain; charset=utf-8', method);
    }

    if (pathname === '/api/config') {
      if (method !== 'GET') return sendMethodNotAllowed(res, 'GET');
      return sendJson(res, 200, {
        turnstileEnabled: config.turnstileEnabled,
        turnstileSiteKey: config.turnstileSiteKey
      });
    }

    // Screenshots from the data directory, served only with a checked name.
    if (pathname.startsWith('/media/')) {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      const name = pathname.slice('/media/'.length);
      if (!MEDIA_NAME_PATTERN.test(name)) return sendText(res, 404, 'Not found', 'text/plain; charset=utf-8', method);
      const ext = extForScreenshot(name);
      const filePath = uploadPath(dataDir, name);
      const served = await serveAttachment(res, filePath, name, IMAGE_TYPES[ext] || 'application/octet-stream', method, { inline: true });
      if (!served) sendText(res, 404, 'Not found', 'text/plain; charset=utf-8', method);
      return;
    }

    const zipDownloadMatch = /^\/api\/extensions\/([^/]+)\/zip$/.exec(pathname);
    if (zipDownloadMatch) {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      let slug;
      try {
        slug = decodeURIComponent(zipDownloadMatch[1]);
      } catch (error) {
        slug = '';
      }
      const ext = isValidSlug(slug) ? store.findPublishedBySlug(slug) : null;
      if (!ext) return sendJson(res, 404, { ok: false, code: 'NOT_FOUND', message: 'Extension not found.' });
      const filePath = uploadPath(dataDir, ext.zipFile);
      if (!fs.existsSync(filePath)) {
        return sendJson(res, 404, { ok: false, code: 'NOT_FOUND', message: 'Extension file is missing.' });
      }
      const downloadName = safeDownloadName(ext.slug, ext.version, 'zip');
      if (method === 'GET') {
        const updated = store.recordDownload(ext.id, now());
        if (updated) await notifyDownloadMilestone(updated);
      }
      const served = await serveAttachment(res, filePath, downloadName, 'application/zip', method);
      if (!served) return sendJson(res, 404, { ok: false, code: 'NOT_FOUND', message: 'Extension file is missing.' });
      return;
    }

    // Latest published version of one extension, used by Napture to show an
    // update button for extensions installed from the shop.
    const versionMatch = /^\/api\/extensions\/([^/]+)\/version$/.exec(pathname);
    if (versionMatch) {
      if (method !== 'GET') return sendMethodNotAllowed(res, 'GET');
      let slug;
      try {
        slug = decodeURIComponent(versionMatch[1]);
      } catch (error) {
        slug = '';
      }
      const ext = isValidSlug(slug) ? store.findPublishedBySlug(slug) : null;
      if (!ext) return sendJson(res, 404, { ok: false, code: 'NOT_FOUND', message: 'Extension not found.' });
      return sendJson(res, 200, { ok: true, slug: ext.slug, version: ext.version });
    }

    if (pathname.startsWith('/api/')) {
      return sendJson(res, 404, { ok: false, code: 'NOT_FOUND', message: 'Not found.' });
    }

    // Public pages.
    if (pathname === '/') {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      return sendHtml(res, 200, pages.renderHome({ store, nowMs: now(), config }), method);
    }

    if (pathname === '/extensions') {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      return sendHtml(res, 200, pages.renderBrowse({
        store,
        config,
        query: url.searchParams.get('q') || '',
        category: url.searchParams.get('category') || ''
      }), method);
    }

    if (pathname === '/privacy') {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      return sendHtml(res, 200, pages.renderPrivacy({ config }), method);
    }

    if (pathname === '/publish') {
      if (method === 'GET' || method === 'HEAD') {
        const { session } = readDevSession(req);
        const developer = session && session.userId ? store.findDeveloperById(session.userId) : null;
        if (developer && developer.status === 'active') {
          return sendHtml(res, 200, pages.renderPublish({ config, csrf: session.csrf, developerUsername: developer.username, values: { email: developer.email || '' } }), method);
        }
        return sendHtml(res, 200, pages.renderPublishGate({ config }), method);
      }
      if (method === 'POST') return handlePublish(req, res, method);
      return sendMethodNotAllowed(res, 'GET, HEAD, POST');
    }

    const installMatch = /^\/extensions\/([^/]+)\/install$/.exec(pathname);
    if (installMatch) {
      if (method !== 'GET' && method !== 'HEAD' && method !== 'POST') return sendMethodNotAllowed(res, 'GET, HEAD, POST');
      let slug;
      try { slug = decodeURIComponent(installMatch[1]); } catch (error) { slug = ''; }
      const ext = isValidSlug(slug) ? store.findPublishedBySlug(slug) : null;
      if (!ext) return sendHtml(res, 404, pages.renderNotFound({ config, message: 'That extension is not in the shop.' }), method);
      if (method === 'POST') {
        let parsed;
        try {
          parsed = await parseRequest(req, MAX_FORM_BYTES);
        } catch (error) {
          return sendHtml(res, 400, pages.renderInstallConsent({ ext, config, errorMessage: 'The form could not be read.' }), method);
        }
        const agreed = fieldValue(parsed.fields, 'policyAgreed') === 'yes';
        const versionOk = fieldValue(parsed.fields, 'policyVersion') === config.privacyVersion;
        if (!agreed || !versionOk) {
          return sendHtml(res, 400, pages.renderInstallConsent({ ext, config, errorMessage: 'You must agree to the current Privacy Policy to install.' }), method);
        }
        redirect(res, `/extensions/${encodeURIComponent(ext.slug)}/install`, { 'Set-Cookie': policyCookie(config) });
        return;
      }
      if (!hasAcceptedPolicy(req.headers.cookie, config)) {
        return sendHtml(res, 200, pages.renderInstallConsent({ ext, config }), method);
      }
      return sendHtml(res, 200, pages.renderInstall({ ext, config }), method);
    }

    const extensionMatch = /^\/extensions\/([^/]+)$/.exec(pathname);
    if (extensionMatch) {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      let slug;
      try { slug = decodeURIComponent(extensionMatch[1]); } catch (error) { slug = ''; }
      const ext = isValidSlug(slug) ? store.findPublishedBySlug(slug) : null;
      if (!ext) return sendHtml(res, 404, pages.renderNotFound({ config, message: 'That extension is not in the shop.' }), method);
      const shotRaw = url.searchParams.get('shot');
      const shotIndex = shotRaw !== null ? Number.parseInt(shotRaw, 10) : 0;
      return sendHtml(res, 200, pages.renderExtension({
        ext,
        shotIndex,
        config,
        store,
        policyAccepted: hasAcceptedPolicy(req.headers.cookie, config)
      }), method);
    }

    // Admin.
    if (pathname === '/admin') {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      const admin = store.data.admin;
      if (!admin || !admin.totpConfirmed) return redirect(res, '/admin/setup');
      const { session } = readSession(req);
      if (!session || session.userId !== admin.id) return redirect(res, '/admin/login');
      return renderAdminDashboard(req, res, { admin, session }, method);
    }

    if (pathname === '/admin/setup') {
      if (method === 'GET' || method === 'HEAD') return handleAdminSetupGet(req, res, method);
      if (method === 'POST') return handleAdminSetupPost(req, res, method);
      return sendMethodNotAllowed(res, 'GET, HEAD, POST');
    }

    if (pathname === '/admin/login') {
      if (method === 'GET' || method === 'HEAD') return handleAdminLoginGet(req, res, method);
      if (method === 'POST') return handleAdminLoginPost(req, res, method);
      return sendMethodNotAllowed(res, 'GET, HEAD, POST');
    }

    if (pathname === '/admin/recover') {
      if (method === 'GET' || method === 'HEAD') return handleAdminRecoverGet(req, res, method);
      if (method === 'POST') return handleAdminRecoverPost(req, res, method);
      return sendMethodNotAllowed(res, 'GET, HEAD, POST');
    }

    if (pathname === '/admin/recovery-code') {
      if (method !== 'POST') return sendMethodNotAllowed(res, 'POST');
      const ctx = requireAdmin(req, res);
      if (!ctx) return;
      return handleAdminRecoveryCodePost(req, res, ctx, method);
    }

    if (pathname === '/admin/logout') {
      if (method !== 'POST') return sendMethodNotAllowed(res, 'POST');
      return handleAdminLogoutPost(req, res, method);
    }

    if (pathname === '/admin/submissions') {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      const ctx = requireAdmin(req, res);
      if (!ctx) return;
      return handleSubmissionsList(req, res, ctx, method);
    }

    const submissionZipMatch = /^\/admin\/submissions\/([a-f0-9]+)\/zip$/.exec(pathname);
    if (submissionZipMatch) {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      const ctx = requireAdmin(req, res);
      if (!ctx) return;
      const sub = store.findSubmissionById(submissionZipMatch[1]);
      if (!sub || sub.status === 'draft' || !sub.data || !sub.data.zipFile) return sendText(res, 404, 'Not found', 'text/plain; charset=utf-8', method);
      const served = await serveAttachment(
        res,
        uploadPath(dataDir, sub.data.zipFile),
        safeDownloadName(sub.data.slug || sub.data.name, sub.data.version, 'zip'),
        'application/zip',
        method
      );
      if (!served) sendText(res, 404, 'Not found', 'text/plain; charset=utf-8', method);
      return;
    }

    const submissionActionMatch = /^\/admin\/submissions\/([a-f0-9]+)\/(edit|approve|reject)$/.exec(pathname);
    if (submissionActionMatch) {
      if (method !== 'POST') return sendMethodNotAllowed(res, 'POST');
      const ctx = requireAdmin(req, res);
      if (!ctx) return;
      const sub = store.findSubmissionById(submissionActionMatch[1]);
      if (!sub || sub.status === 'draft') {
        sendHtml(res, 404, adminPages.adminMessagePage({ config, title: 'Not found', heading: 'Submission not found', message: 'That submission does not exist.', linkHref: '/admin/submissions', linkLabel: 'Back to submissions' }), method);
        return;
      }
      const action = submissionActionMatch[2];
      if (action === 'edit') return handleSubmissionEditPost(req, res, ctx, sub, method);
      let parsed;
      try {
        parsed = await parseRequest(req, MAX_FORM_BYTES);
      } catch (error) {
        forbiddenPage(res, config);
        return;
      }
      if (action === 'approve') return handleSubmissionApprovePost(req, res, ctx, sub, parsed.fields);
      return handleSubmissionRejectPost(req, res, ctx, sub, parsed.fields);
    }

    const submissionMatch = /^\/admin\/submissions\/([a-f0-9]+)$/.exec(pathname);
    if (submissionMatch) {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      const ctx = requireAdmin(req, res);
      if (!ctx) return;
      const sub = store.findSubmissionById(submissionMatch[1]);
      if (!sub || sub.status === 'draft') {
        sendHtml(res, 404, adminPages.adminMessagePage({ config, title: 'Not found', heading: 'Submission not found', message: 'That submission does not exist.', linkHref: '/admin/submissions', linkLabel: 'Back to submissions' }), method);
        return;
      }
      const flash = getFlash(req);
      return handleSubmissionDetail(req, res, ctx, sub, method, flash);
    }

    if (pathname === '/admin/published') {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      const ctx = requireAdmin(req, res);
      if (!ctx) return;
      return handlePublishedList(req, res, ctx, method);
    }

    if (pathname === '/admin/published/new') {
      if (method === 'GET' || method === 'HEAD') {
        const ctx = requireAdmin(req, res);
        if (!ctx) return;
        return handlePublishedNewGet(req, res, ctx, method);
      }
      if (method === 'POST') {
        const ctx = requireAdmin(req, res);
        if (!ctx) return;
        return handlePublishedNewPost(req, res, ctx, method);
      }
      return sendMethodNotAllowed(res, 'GET, HEAD, POST');
    }

    const publishedZipMatch = /^\/admin\/published\/([a-f0-9]+)\/zip$/.exec(pathname);
    if (publishedZipMatch) {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      const ctx = requireAdmin(req, res);
      if (!ctx) return;
      const ext = store.findExtensionById(publishedZipMatch[1]);
      if (!ext) return sendText(res, 404, 'Not found', 'text/plain; charset=utf-8', method);
      const served = await serveAttachment(
        res,
        uploadPath(dataDir, ext.zipFile),
        safeDownloadName(ext.slug, ext.version, 'zip'),
        'application/zip',
        method
      );
      if (!served) sendText(res, 404, 'Not found', 'text/plain; charset=utf-8', method);
      return;
    }

    const publishedActionMatch = /^\/admin\/published\/([a-f0-9]+)\/(edit|toggle|delete)$/.exec(pathname);
    if (publishedActionMatch) {
      const action = publishedActionMatch[2];
      if (action === 'edit') {
        if (method === 'GET' || method === 'HEAD') {
          const ctx = requireAdmin(req, res);
          if (!ctx) return;
          const ext = store.findExtensionById(publishedActionMatch[1]);
          if (!ext) {
            sendHtml(res, 404, adminPages.adminMessagePage({ config, title: 'Not found', heading: 'Extension not found', message: 'That extension does not exist.', linkHref: '/admin/published', linkLabel: 'Back to published' }), method);
            return;
          }
          const flash = getFlash(req);
          return handlePublishedEditGet(req, res, ctx, ext, method, flash);
        }
        if (method === 'POST') {
          const ctx = requireAdmin(req, res);
          if (!ctx) return;
          const ext = store.findExtensionById(publishedActionMatch[1]);
          if (!ext) {
            sendHtml(res, 404, adminPages.adminMessagePage({ config, title: 'Not found', heading: 'Extension not found', message: 'That extension does not exist.', linkHref: '/admin/published', linkLabel: 'Back to published' }), method);
            return;
          }
          return handlePublishedEditPost(req, res, ctx, ext, method);
        }
        return sendMethodNotAllowed(res, 'GET, HEAD, POST');
      }
      if (method !== 'POST') return sendMethodNotAllowed(res, 'POST');
      const ctx = requireAdmin(req, res);
      if (!ctx) return;
      const ext = store.findExtensionById(publishedActionMatch[1]);
      if (!ext) {
        sendHtml(res, 404, adminPages.adminMessagePage({ config, title: 'Not found', heading: 'Extension not found', message: 'That extension does not exist.', linkHref: '/admin/published', linkLabel: 'Back to published' }), method);
        return;
      }
      let parsed;
      try {
        parsed = await parseRequest(req, MAX_FORM_BYTES);
      } catch (error) {
        forbiddenPage(res, config);
        return;
      }
      if (action === 'toggle') return handlePublishedTogglePost(req, res, ctx, ext, parsed.fields);
      return handlePublishedDeletePost(req, res, ctx, ext, parsed.fields);
    }

    if (pathname === '/admin/developers') {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      const ctx = requireAdmin(req, res);
      if (!ctx) return;
      return handleAdminDevelopersList(req, res, ctx, method);
    }

    const adminDeveloperVerifyMatch = /^\/admin\/developers\/([a-f0-9]+)\/verify$/.exec(pathname);
    if (adminDeveloperVerifyMatch) {
      if (method !== 'POST') return sendMethodNotAllowed(res, 'POST');
      const ctx = requireAdmin(req, res);
      if (!ctx) return;
      const dev = store.findDeveloperById(adminDeveloperVerifyMatch[1]);
      if (!dev) {
        sendHtml(res, 404, adminPages.adminMessagePage({ config, title: 'Not found', heading: 'Developer not found', message: 'That developer account does not exist.', linkHref: '/admin/developers', linkLabel: 'Back to developers' }), method);
        return;
      }
      return handleAdminDeveloperVerifyPost(req, res, ctx, dev, method);
    }

    const adminDeveloperReactivateMatch = /^\/admin\/developers\/([a-f0-9]+)\/reactivate$/.exec(pathname);
    if (adminDeveloperReactivateMatch) {
      if (method !== 'POST') return sendMethodNotAllowed(res, 'POST');
      const ctx = requireAdmin(req, res);
      if (!ctx) return;
      const dev = store.findDeveloperById(adminDeveloperReactivateMatch[1]);
      if (!dev) {
        sendHtml(res, 404, adminPages.adminMessagePage({ config, title: 'Not found', heading: 'Developer not found', message: 'That developer account does not exist.', linkHref: '/admin/developers', linkLabel: 'Back to developers' }), method);
        return;
      }
      return handleAdminDeveloperReactivatePost(req, res, ctx, dev, method);
    }

    if (pathname === '/admin/page-edits') {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      const ctx = requireAdmin(req, res);
      if (!ctx) return;
      return handleAdminPageEditsList(req, res, ctx, method);
    }

    const pageEditRevertMatch = /^\/admin\/page-edits\/([a-f0-9]+)\/revert$/.exec(pathname);
    if (pageEditRevertMatch) {
      if (method !== 'POST') return sendMethodNotAllowed(res, 'POST');
      const ctx = requireAdmin(req, res);
      if (!ctx) return;
      const edit = store.data.pageEdits.find((item) => item.id === pageEditRevertMatch[1]);
      if (!edit) {
        sendHtml(res, 404, adminPages.adminMessagePage({ config, title: 'Not found', heading: 'Page edit not found', message: 'That page edit does not exist.', linkHref: '/admin/page-edits', linkLabel: 'Back to page edits' }), method);
        return;
      }
      return handleAdminPageEditRevertPost(req, res, ctx, edit, method);
    }

    if (pathname === '/admin/emails') {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      const ctx = requireAdmin(req, res);
      if (!ctx) return;
      return handleAdminEmailsGet(req, res, ctx, method);
    }

    if (pathname.startsWith('/admin/')) {
      const html = adminPages.adminMessagePage({
        config, title: 'Not found', heading: 'Not found', message: 'That admin page does not exist.', linkHref: '/admin', linkLabel: 'Back to admin'
      });
      return sendHtml(res, 404, html, method);
    }
    // Reactivate and unsubscribe links work without a login: the signed token is the proof.
    if (pathname === '/developer/reactivate') {
      if (method === 'GET' || method === 'HEAD') return handleDeveloperReactivateGet(req, res, method, url.searchParams.get('token') || '');
      if (method === 'POST') return handleDeveloperReactivatePost(req, res, method);
      return sendMethodNotAllowed(res, 'GET, HEAD, POST');
    }

    if (pathname === '/developer/unsubscribe') {
      if (method === 'GET' || method === 'HEAD') return handleDeveloperUnsubscribeGet(req, res, method, url.searchParams.get('token') || '');
      if (method === 'POST') return handleDeveloperUnsubscribePost(req, res, method);
      return sendMethodNotAllowed(res, 'GET, HEAD, POST');
    }

    // Developer pages. Separate cookie, session store and routes from admin.
    if (pathname === '/developer') {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      return handleDeveloperDashboardGet(req, res, method);
    }

    if (pathname === '/developer/signup') {
      if (method === 'GET' || method === 'HEAD') return handleDeveloperSignupGet(req, res, method);
      if (method === 'POST') return handleDeveloperSignupPost(req, res, method);
      return sendMethodNotAllowed(res, 'GET, HEAD, POST');
    }

    if (pathname === '/developer/login') {
      if (method === 'GET' || method === 'HEAD') return handleDeveloperLoginGet(req, res, method, url.searchParams.get('username') || '');
      if (method === 'POST') return handleDeveloperLoginPost(req, res, method);
      return sendMethodNotAllowed(res, 'GET, HEAD, POST');
    }

    if (pathname === '/developer/logout') {
      if (method !== 'POST') return sendMethodNotAllowed(res, 'POST');
      return handleDeveloperLogoutPost(req, res, method);
    }

    if (pathname === '/developer/new') {
      if (method === 'GET' || method === 'HEAD') return handleDeveloperNewGet(req, res, method);
      if (method === 'POST') {
        const ctx = requireDeveloper(req, res);
        if (!ctx) return;
        return handleNewExtensionSubmission(req, res, ctx, method, 'developer');
      }
      return sendMethodNotAllowed(res, 'GET, HEAD, POST');
    }

    if (pathname === '/developer/settings') {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
      const ctx = requireDeveloper(req, res);
      if (!ctx) return;
      touchDeveloper(ctx.developer);
      return handleDeveloperSettingsGet(req, res, ctx, method);
    }

    if (pathname === '/developer/settings/email') {
      if (method !== 'POST') return sendMethodNotAllowed(res, 'POST');
      const ctx = requireDeveloper(req, res);
      if (!ctx) return;
      return handleDeveloperEmailPost(req, res, ctx, method);
    }

    if (pathname === '/developer/settings/auth-id/disable') {
      if (method !== 'POST') return sendMethodNotAllowed(res, 'POST');
      const ctx = requireDeveloper(req, res);
      if (!ctx) return;
      return handleDeveloperAuthIdDisablePost(req, res, ctx, method);
    }

    if (pathname === '/developer/settings/totp/begin') {
      if (method !== 'POST') return sendMethodNotAllowed(res, 'POST');
      const ctx = requireDeveloper(req, res);
      if (!ctx) return;
      return handleDeveloperTotpBeginPost(req, res, ctx, method);
    }

    if (pathname === '/developer/settings/totp/confirm') {
      if (method !== 'POST') return sendMethodNotAllowed(res, 'POST');
      const ctx = requireDeveloper(req, res);
      if (!ctx) return;
      return handleDeveloperTotpConfirmPost(req, res, ctx, method);
    }

    if (pathname === '/developer/settings/totp/disable') {
      if (method !== 'POST') return sendMethodNotAllowed(res, 'POST');
      const ctx = requireDeveloper(req, res);
      if (!ctx) return;
      return handleDeveloperTotpDisablePost(req, res, ctx, method);
    }

    if (pathname === '/developer/passkeys/register/options') {
      if (method !== 'POST') return sendMethodNotAllowed(res, 'POST');
      return handlePasskeyRegisterOptionsPost(req, res, method);
    }

    if (pathname === '/developer/passkeys/register') {
      if (method !== 'POST') return sendMethodNotAllowed(res, 'POST');
      return handlePasskeyRegisterPost(req, res, method);
    }

    if (pathname === '/developer/passkeys/login/options') {
      if (method !== 'POST') return sendMethodNotAllowed(res, 'POST');
      return handlePasskeyLoginOptionsPost(req, res, method);
    }

    if (pathname === '/developer/passkeys/login') {
      if (method !== 'POST') return sendMethodNotAllowed(res, 'POST');
      return handlePasskeyLoginPost(req, res, method);
    }

    if (pathname === '/developer/passkeys/delete') {
      if (method !== 'POST') return sendMethodNotAllowed(res, 'POST');
      const ctx = requireDeveloper(req, res);
      if (!ctx) return;
      return handleDeveloperPasskeyDeletePost(req, res, ctx, method);
    }

    const devExtMatch = /^\/developer\/extensions\/([a-f0-9]+)(?:\/(page|version|publish|unpublish))?$/.exec(pathname);
    if (devExtMatch) {
      const id = devExtMatch[1];
      const action = devExtMatch[2] || '';
      if (!action) {
        if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(res, 'GET, HEAD');
        const ctx = requireDeveloper(req, res);
        if (!ctx) return;
        touchDeveloper(ctx.developer);
        handleDeveloperExtensionGet(req, res, ctx, id, method);
        return;
      }
      if (method !== 'POST') return sendMethodNotAllowed(res, 'POST');
      const ctx = requireDeveloper(req, res);
      if (!ctx) return;
      if (action === 'page') return handleDeveloperPageEditPost(req, res, ctx, id, method);
      if (action === 'publish') return handleDeveloperPublishPost(req, res, ctx, id, method);
      if (action === 'unpublish') return handleDeveloperUnpublishPost(req, res, ctx, id, method);
      return handleDeveloperVersionPost(req, res, ctx, id, method);
    }

    if (pathname.startsWith('/developer/')) {
      const html = developerPages.messagePage({
        config, title: 'Not found', heading: 'Not found', message: 'That developer page does not exist.', linkHref: '/developer', linkLabel: 'Back to the developer dashboard'
      });
      return sendHtml(res, 404, html, method);
    }

    if (method === 'GET' || method === 'HEAD') {
      if (pathname !== '/' && !pathname.startsWith('/admin') && !pathname.startsWith('/developer')) {
        const served = await serveStaticFile(req, res, publicDir, pathname);
        if (served) return;
        return sendHtml(res, 404, pages.renderNotFound({ config }), method);
      }
    }

    return sendMethodNotAllowed(res, 'GET, HEAD');
  }

  const server = http.createServer((req, res) => {
    const startedAt = Date.now();
    const method = (req.method || 'GET').toUpperCase();
    let pathname = '/';
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch (error) {
      pathname = '/';
    }
    setSecurityHeaders(res, config, pathname);
    res.on('finish', () => {
      // One line per request: method, path, status, time. No query string, no
      // headers, no body, no IP address, no admin username or token.
      logger.log(`${method} ${pathname} ${res.statusCode} ${Date.now() - startedAt}ms`);
    });
    handle(req, res).catch((error) => {
      logger.error('Request failed:', error && error.message ? error.message : 'unknown error');
      if (!res.headersSent) {
        if (pathname.startsWith('/api/')) {
          sendJson(res, 500, { ok: false, code: 'SERVER_ERROR', message: 'Something went wrong. Please try again later.' });
        } else {
          sendText(res, 500, 'Something went wrong. Please try again later.', 'text/plain; charset=utf-8', method);
        }
      } else {
        res.end();
      }
    });
  });

  // Start clean: drop upload files that no record points to (for example after
  // a crash between writing a file and saving the store).
  // Developer account lifecycle: one check when the server starts and then
  // about once a day. The timer is cleared when the server closes.
  const developerLifecycleTimer = setInterval(() => {
    runDeveloperLifecycle();
  }, DEVELOPER_LIFECYCLE_INTERVAL_MS);
  if (typeof developerLifecycleTimer.unref === 'function') developerLifecycleTimer.unref();
  server.on('close', () => clearInterval(developerLifecycleTimer));
  server.runDeveloperLifecycle = runDeveloperLifecycle;
  server.lifecycleReady = Promise.resolve();
  server.once('listening', () => {
    server.lifecycleReady = runDeveloperLifecycle();
  });

  cleanupOrphanUploads();

  server.store = store;
  server.emailService = emailService;
  server.sessions = sessions;
  server.dataDir = dataDir;
  server.uploadsDir = uploadsDir;
  return server;
}

// Local-only command: `node server.js reset-admin`. There is no web route for
// this. It removes the admin account (password, TOTP secret, backup codes and
// recovery code). Sessions stop working at once because the account is gone,
// and a running server picks up the change from shop.json on its next request.
function resetAdminData(dataDir) {
  const store = new Store({ file: path.join(dataDir, 'shop.json') });
  store.mutate((data) => { data.admin = null; });
  return store.file;
}

if (require.main === module) {
  loadEnvFile(path.join(__dirname, '.env'));
  const config = loadConfig(process.env);
  if (process.argv[2] === 'reset-admin') {
    if (process.argv.length > 3) {
      console.error('Usage: node server.js reset-admin');
      process.exit(2);
    }
    try {
      resetAdminData(config.dataDir);
    } catch (error) {
      console.error(`Could not reset the admin account: ${error && error.message ? error.message : 'unknown error'}`);
      process.exit(1);
    }
    console.log('Admin account, its codes and sessions are cleared. Open /admin/setup and use SETUP_TOKEN to create a new admin account.');
    process.exit(0);
  }
  const server = createExtensionShopServer({ config });
  server.listen(config.port, config.host, () => {
    console.log(`Napture Extension Shop listening on http://${config.host}:${config.port}`);
    console.log(`Setup token: ${config.setupToken ? 'set' : 'not set'} | Turnstile: ${config.turnstileEnabled ? 'on' : 'off'}`);
  });
  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

module.exports = {
  createExtensionShopServer,
  resetAdminData,
  contentSecurityPolicy,
  resolveStaticPath,
  clientIp,
  normalizeIp,
  ROBOTS_TXT
};
