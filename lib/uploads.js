'use strict';

// Checks for uploaded extension zips and screenshots. Nothing about the upload
// is trusted: the zip structure and manifest are read here, and images are
// recognized by their magic bytes, not by their file name.

const path = require('node:path');
const { parseZip, ZipError } = require('./zip');

const MAX_ZIP_BYTES = 25 * 1024 * 1024;
const MAX_ZIP_FILES = 2000;
const MAX_ZIP_UNPACKED_BYTES = 50 * 1024 * 1024;
const MAX_SCREENSHOT_BYTES = 2 * 1024 * 1024;

function detectImageType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
    buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) {
    return { ext: 'png', mime: 'image/png' };
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ext: 'jpg', mime: 'image/jpeg' };
  }
  if (
    buffer.subarray(0, 4).toString('latin1') === 'RIFF' &&
    buffer.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return { ext: 'webp', mime: 'image/webp' };
  }
  return null;
}

function validateScreenshot(buffer, options = {}) {
  const maxBytes = Number.isFinite(options.maxBytes) && options.maxBytes > 0
    ? options.maxBytes
    : MAX_SCREENSHOT_BYTES;
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { ok: false, code: 'SCREENSHOT_EMPTY', message: 'A screenshot is empty.' };
  }
  if (buffer.length > maxBytes) {
    const mb = Math.max(1, Math.round(maxBytes / (1024 * 1024)));
    return { ok: false, code: 'SCREENSHOT_TOO_LARGE', message: `Each screenshot must be ${mb} MB or less.` };
  }
  const type = detectImageType(buffer);
  if (!type) {
    return { ok: false, code: 'SCREENSHOT_TYPE', message: 'Screenshots must be PNG, JPG or WebP images.' };
  }
  return { ok: true, ext: type.ext, mime: type.mime };
}

function findManifestEntry(entries) {
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  if (byPath.has('manifest.json')) return byPath.get('manifest.json');
  const topFolders = new Set(entries.map((entry) => entry.path.split('/')[0]));
  if (topFolders.size === 1) {
    const top = Array.from(topFolders)[0];
    const nested = byPath.get(`${top}/manifest.json`);
    if (nested) return nested;
  }
  return null;
}

function validateExtensionZip(buffer, options = {}) {
  const maxBytes = Number.isFinite(options.maxBytes) && options.maxBytes > 0 ? options.maxBytes : MAX_ZIP_BYTES;
  const maxFiles = Number.isInteger(options.maxFiles) && options.maxFiles > 0 ? options.maxFiles : MAX_ZIP_FILES;
  const maxTotalBytes = Number.isFinite(options.maxTotalBytes) && options.maxTotalBytes > 0
    ? options.maxTotalBytes
    : MAX_ZIP_UNPACKED_BYTES;

  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { ok: false, code: 'ZIP_EMPTY', message: 'Choose an extension .zip file.' };
  }
  if (buffer.length > maxBytes) {
    const mb = Math.max(1, Math.round(maxBytes / (1024 * 1024)));
    return { ok: false, code: 'ZIP_TOO_LARGE', message: `The zip file must be ${mb} MB or less.` };
  }

  let parsed;
  try {
    parsed = parseZip(buffer, { maxFiles, maxTotalBytes });
  } catch (error) {
    if (error instanceof ZipError) {
      const messages = {
        ZIP_TOO_MANY_FILES: `The zip has too many files (limit ${maxFiles}).`,
        ZIP_TOO_LARGE: 'The unpacked extension is larger than the 50 MB limit.',
        ZIP_UNSAFE_PATH: 'The zip contains an unsafe path.',
        ZIP_SYMLINK: 'The zip contains a symlink, which is not allowed.',
        ZIP_ENCRYPTED: 'Encrypted zip files are not allowed.',
        ZIP_UNSUPPORTED: 'The zip uses an unsupported compression method.',
        ZIP_INVALID: 'The file is not a valid zip archive.'
      };
      return { ok: false, code: error.code, message: messages[error.code] || 'The zip file could not be checked.' };
    }
    throw error;
  }

  const manifestEntry = findManifestEntry(parsed.entries);
  if (!manifestEntry || !manifestEntry.data) {
    return {
      ok: false,
      code: 'ZIP_MANIFEST_MISSING',
      message: 'manifest.json was not found at the zip root or in one top-level folder.'
    };
  }

  let manifest;
  try {
    manifest = JSON.parse(manifestEntry.data.toString('utf8'));
  } catch (error) {
    return { ok: false, code: 'ZIP_MANIFEST_INVALID', message: 'manifest.json is not valid JSON.' };
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { ok: false, code: 'ZIP_MANIFEST_INVALID', message: 'manifest.json must be a JSON object.' };
  }
  if (manifest.manifest_version !== 3) {
    return { ok: false, code: 'ZIP_MANIFEST_VERSION', message: 'Only Manifest V3 extensions are accepted.' };
  }
  if (typeof manifest.name !== 'string' || !manifest.name.trim()) {
    return { ok: false, code: 'ZIP_MANIFEST_INVALID', message: 'manifest.json needs a name.' };
  }
  if (typeof manifest.version !== 'string' || !manifest.version.trim()) {
    return { ok: false, code: 'ZIP_MANIFEST_INVALID', message: 'manifest.json needs a version.' };
  }

  return { ok: true, manifest, fileCount: parsed.entries.length };
}

function slugify(name) {
  const base = String(name || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return base || 'extension';
}

function uniqueSlug(name, existingSlugs) {
  const taken = new Set(existingSlugs);
  const base = slugify(name);
  if (!taken.has(base)) return base;
  for (let i = 2; i < 10000; i++) {
    const candidate = `${base}-${i}`.slice(0, 80);
    if (!taken.has(candidate)) return candidate;
  }
  return `${base}-${Date.now()}`.slice(0, 80);
}

function safeDownloadName(slug, version, fallbackExt = 'zip') {
  const cleanSlug = slugify(slug);
  const cleanVersion = String(version || '1.0.0').replace(/[^0-9A-Za-z._-]/g, '').replace(/^\.+/, '') || '1.0.0';
  return `${cleanSlug}-${cleanVersion}.${fallbackExt}`;
}

function extForScreenshot(fileName) {
  const ext = path.extname(String(fileName || '')).toLowerCase();
  if (ext === '.png') return 'png';
  if (ext === '.jpg' || ext === '.jpeg') return 'jpg';
  if (ext === '.webp') return 'webp';
  return null;
}

module.exports = {
  detectImageType,
  validateScreenshot,
  validateExtensionZip,
  slugify,
  uniqueSlug,
  safeDownloadName,
  extForScreenshot,
  MAX_ZIP_BYTES,
  MAX_ZIP_FILES,
  MAX_ZIP_UNPACKED_BYTES,
  MAX_SCREENSHOT_BYTES
};
