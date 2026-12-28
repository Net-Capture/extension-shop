'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULTS = {
  host: '0.0.0.0',
  port: 8791,
  siteUrl: 'https://shop.napture.xyz',
  privacyVersion: '1',
  privacyVersionDate: '27 December 2026',
  turnstileVerifyUrl: 'https://challenges.cloudflare.com/turnstile/v0/siteverify',
  sessionTtlMs: 12 * 60 * 60 * 1000,
  adminMaxFailures: 5,
  adminLockoutMs: 15 * 60 * 1000,
  loginRateMax: 20,
  loginRateWindowMs: 15 * 60 * 1000,
  publishRateMax: 5,
  publishRateWindowMs: 60 * 60 * 1000,
  developerWarningDays: 76,
  developerDeactivateDays: 90,
  developerDeleteDays: 150,
  maxZipBytes: 25 * 1024 * 1024,
  maxZipFiles: 2000,
  maxZipUnpackedBytes: 50 * 1024 * 1024,
  maxScreenshotBytes: 2 * 1024 * 1024,
  maxScreenshots: 5
};

function parsePositiveInt(value, fallback, max = Number.MAX_SAFE_INTEGER) {
  const number = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(number) || number <= 0 || number > max) return fallback;
  return number;
}

function trimTrailingSlash(value, fallback) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return fallback;
  return text.replace(/\/+$/, '');
}

function loadConfig(env = process.env) {
  const turnstileSiteKey = typeof env.TURNSTILE_SITE_KEY === 'string' ? env.TURNSTILE_SITE_KEY.trim() : '';
  const turnstileSecretKey = typeof env.TURNSTILE_SECRET_KEY === 'string' ? env.TURNSTILE_SECRET_KEY.trim() : '';
  const turnstileEnabled = Boolean(turnstileSiteKey && turnstileSecretKey);
  const setupToken = typeof env.SETUP_TOKEN === 'string' ? env.SETUP_TOKEN.trim() : '';
  const resendApiKey = typeof env.RESEND_API_KEY === 'string' ? env.RESEND_API_KEY.trim() : '';
  const emailFrom = typeof env.EMAIL_FROM === 'string' ? env.EMAIL_FROM.trim() : '';

  return {
    host: typeof env.HOST === 'string' && env.HOST.trim() ? env.HOST.trim() : DEFAULTS.host,
    port: parsePositiveInt(env.PORT, DEFAULTS.port, 65535),
    dataDir: typeof env.DATA_DIR === 'string' && env.DATA_DIR.trim()
      ? path.resolve(env.DATA_DIR.trim())
      : path.join(__dirname, '..', 'data'),
    siteUrl: trimTrailingSlash(env.SITE_URL, DEFAULTS.siteUrl),
    privacyVersion: typeof env.PRIVACY_VERSION === 'string' && env.PRIVACY_VERSION.trim()
      ? env.PRIVACY_VERSION.trim().slice(0, 20)
      : DEFAULTS.privacyVersion,
    privacyVersionDate: typeof env.PRIVACY_VERSION_DATE === 'string' && env.PRIVACY_VERSION_DATE.trim()
      ? env.PRIVACY_VERSION_DATE.trim().slice(0, 60)
      : DEFAULTS.privacyVersionDate,
    setupToken: setupToken || null,
    resendApiKey,
    emailFrom,
    turnstileSiteKey: turnstileEnabled ? turnstileSiteKey : null,
    turnstileSecretKey: turnstileEnabled ? turnstileSecretKey : null,
    turnstileEnabled,
    turnstileVerifyUrl: trimTrailingSlash(env.TURNSTILE_VERIFY_URL, DEFAULTS.turnstileVerifyUrl),
    sessionTtlMs: parsePositiveInt(env.SESSION_TTL_MS, DEFAULTS.sessionTtlMs, 30 * 24 * 60 * 60 * 1000),
    adminMaxFailures: parsePositiveInt(env.ADMIN_MAX_FAILURES, DEFAULTS.adminMaxFailures, 100),
    adminLockoutMs: parsePositiveInt(env.ADMIN_LOCKOUT_MS, DEFAULTS.adminLockoutMs, 24 * 60 * 60 * 1000),
    loginRateMax: parsePositiveInt(env.LOGIN_RATE_MAX, DEFAULTS.loginRateMax, 10000),
    loginRateWindowMs: parsePositiveInt(env.LOGIN_RATE_WINDOW_MS, DEFAULTS.loginRateWindowMs, 24 * 60 * 60 * 1000),
    publishRateMax: parsePositiveInt(env.PUBLISH_RATE_MAX, DEFAULTS.publishRateMax, 10000),
    publishRateWindowMs: parsePositiveInt(env.PUBLISH_RATE_WINDOW_MS, DEFAULTS.publishRateWindowMs, 24 * 60 * 60 * 1000),
    developerWarningDays: parsePositiveInt(env.DEVELOPER_WARNING_DAYS, DEFAULTS.developerWarningDays, 3650),
    developerDeactivateDays: parsePositiveInt(env.DEVELOPER_DEACTIVATE_DAYS, DEFAULTS.developerDeactivateDays, 3650),
    developerDeleteDays: parsePositiveInt(env.DEVELOPER_DELETE_DAYS, DEFAULTS.developerDeleteDays, 3650),
    maxZipBytes: parsePositiveInt(env.MAX_ZIP_BYTES, DEFAULTS.maxZipBytes, 1024 * 1024 * 1024),
    maxZipFiles: parsePositiveInt(env.MAX_ZIP_FILES, DEFAULTS.maxZipFiles, 20000),
    maxZipUnpackedBytes: parsePositiveInt(env.MAX_ZIP_UNPACKED_BYTES, DEFAULTS.maxZipUnpackedBytes, 1024 * 1024 * 1024),
    maxScreenshotBytes: parsePositiveInt(env.MAX_SCREENSHOT_BYTES, DEFAULTS.maxScreenshotBytes, 64 * 1024 * 1024),
    maxScreenshots: parsePositiveInt(env.MAX_SCREENSHOTS, DEFAULTS.maxScreenshots, 20)
  };
}

function parseEnvFile(contents) {
  const result = {};
  for (const rawLine of String(contents || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1];
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, '').trim();
    }
    result[key] = value;
  }
  return result;
}

function loadEnvFile(filePath, target = process.env) {
  try {
    const contents = fs.readFileSync(filePath, 'utf8');
    const parsed = parseEnvFile(contents);
    for (const [key, value] of Object.entries(parsed)) {
      if (target[key] === undefined || target[key] === '') target[key] = value;
    }
    return true;
  } catch (error) {
    return false;
  }
}

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const CATEGORIES = [
  'Productivity',
  'Privacy & Security',
  'Tools',
  'Appearance',
  'Developer',
  'Media',
  'Shopping',
  'Other'
];
const LICENSES = [
  'NONE',
  'MIT',
  'Apache-2.0',
  'GPL-2.0',
  'GPL-3.0',
  'LGPL-2.1',
  'LGPL-3.0',
  'AGPL-3.0',
  'MPL-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  'Unlicense',
  'Other'
];

module.exports = {
  DEFAULTS,
  PUBLIC_DIR,
  CATEGORIES,
  LICENSES,
  loadConfig,
  parseEnvFile,
  loadEnvFile,
  parsePositiveInt,
  trimTrailingSlash
};
