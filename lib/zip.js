'use strict';

// Dependency-free ZIP reader used to check an uploaded extension before it is
// stored. It reads the central directory first, refuses unsafe entries and only
// inflates entries within the size caps, so a zip bomb cannot exhaust memory.

const zlib = require('node:zlib');

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_EOCD = 0x06064b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;

class ZipError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ZipError';
    this.code = code;
  }
}

function readUInt64(buffer, offset) {
  const low = buffer.readUInt32LE(offset);
  const high = buffer.readUInt32LE(offset + 4);
  if (high > 0x1fffff) throw new ZipError('ZIP_INVALID', 'Invalid ZIP64 size.');
  return high * 0x100000000 + low;
}

function findEndOfCentralDirectory(buffer) {
  const minPos = Math.max(0, buffer.length - 0xffff - 22);
  for (let pos = buffer.length - 22; pos >= minPos; pos--) {
    if (buffer.readUInt32LE(pos) === SIG_EOCD) {
      const commentLength = buffer.readUInt16LE(pos + 20);
      if (pos + 22 + commentLength === buffer.length) return pos;
    }
  }
  return -1;
}

// Normalizes an entry name and throws on anything that could escape a folder.
// Returns null for junk we skip (macOS resource forks, .DS_Store).
function normalizeEntryName(rawName) {
  if (typeof rawName !== 'string' || !rawName) return null;
  if (rawName.includes('\0')) throw new ZipError('ZIP_UNSAFE_PATH', 'Unsafe path in zip.');
  const slashName = rawName.replace(/\\/g, '/');
  if (slashName.startsWith('/') || /^[A-Za-z]:/.test(slashName)) {
    throw new ZipError('ZIP_UNSAFE_PATH', 'Absolute path in zip.');
  }
  const parts = slashName.split('/').filter((part) => part !== '' && part !== '.');
  if (parts.some((part) => part === '..')) {
    throw new ZipError('ZIP_UNSAFE_PATH', 'Path traversal in zip.');
  }
  if (parts.length === 0) return null;
  if (parts[0] === '__MACOSX' || parts[parts.length - 1] === '.DS_Store') return null;
  return parts.join('/');
}

function readZip64Extra(extra, needs) {
  let pos = 0;
  while (pos + 4 <= extra.length) {
    const id = extra.readUInt16LE(pos);
    const size = extra.readUInt16LE(pos + 2);
    const start = pos + 4;
    const end = start + size;
    if (end > extra.length) break;
    if (id === 0x0001) {
      let cursor = start;
      const result = {};
      for (const field of ['uncompressedSize', 'compressedSize', 'localOffset']) {
        if (needs[field]) {
          if (cursor + 8 > end) throw new ZipError('ZIP_INVALID', 'Invalid ZIP64 field.');
          result[field] = readUInt64(extra, cursor);
          cursor += 8;
        }
      }
      return result;
    }
    pos = end;
  }
  return {};
}

// Parses and validates the archive. Returns the entries (path, size, and the
// manifest bytes when the file is named manifest.json).
function parseZip(buffer, options = {}) {
  const maxFiles = Number.isInteger(options.maxFiles) && options.maxFiles > 0 ? options.maxFiles : 2000;
  const maxTotalBytes = Number.isFinite(options.maxTotalBytes) && options.maxTotalBytes > 0
    ? options.maxTotalBytes
    : 50 * 1024 * 1024;

  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw new ZipError('ZIP_INVALID', 'Not a valid zip file.');
  }
  const eocdPos = findEndOfCentralDirectory(buffer);
  if (eocdPos < 0) throw new ZipError('ZIP_INVALID', 'Not a valid zip file.');

  const diskNumber = buffer.readUInt16LE(eocdPos + 4);
  const centralDisk = buffer.readUInt16LE(eocdPos + 6);
  const entriesOnDisk = buffer.readUInt16LE(eocdPos + 8);
  let entryCount = buffer.readUInt16LE(eocdPos + 10);
  const centralSize = buffer.readUInt32LE(eocdPos + 12);
  let centralOffset = buffer.readUInt32LE(eocdPos + 16);
  if (diskNumber !== 0 || centralDisk !== 0 || entriesOnDisk !== entryCount) {
    throw new ZipError('ZIP_INVALID', 'Multi-disk zip files are not supported.');
  }

  // ZIP64 end of central directory.
  if (entryCount === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    const locatorPos = eocdPos - 20;
    if (locatorPos < 0 || buffer.readUInt32LE(locatorPos) !== SIG_ZIP64_LOCATOR) {
      throw new ZipError('ZIP_INVALID', 'Invalid ZIP64 archive.');
    }
    const zip64Offset = readUInt64(buffer, locatorPos + 8);
    if (zip64Offset + 56 > buffer.length || buffer.readUInt32LE(zip64Offset) !== SIG_ZIP64_EOCD) {
      throw new ZipError('ZIP_INVALID', 'Invalid ZIP64 archive.');
    }
    entryCount = readUInt64(buffer, zip64Offset + 32);
    centralSize = readUInt64(buffer, zip64Offset + 40);
    centralOffset = readUInt64(buffer, zip64Offset + 48);
  }

  if (centralOffset < 0 || centralSize < 0 || centralOffset + centralSize > buffer.length) {
    throw new ZipError('ZIP_INVALID', 'Zip directory is out of range.');
  }
  if (entryCount > 20000) {
    throw new ZipError('ZIP_TOO_MANY_FILES', `Too many files. The limit is ${maxFiles}.`);
  }

  const entries = [];
  let declaredTotal = 0;
  let actualTotal = 0;
  let pos = centralOffset;
  const centralEnd = centralOffset + centralSize;

  for (let index = 0; index < entryCount; index++) {
    if (pos + 46 > centralEnd || buffer.readUInt32LE(pos) !== SIG_CENTRAL) {
      throw new ZipError('ZIP_INVALID', 'Damaged zip directory.');
    }
    const versionMadeBy = buffer.readUInt16LE(pos + 4);
    const flags = buffer.readUInt16LE(pos + 8);
    const method = buffer.readUInt16LE(pos + 10);
    let compressedSize = buffer.readUInt32LE(pos + 20);
    let uncompressedSize = buffer.readUInt32LE(pos + 24);
    const nameLength = buffer.readUInt16LE(pos + 28);
    const extraLength = buffer.readUInt16LE(pos + 30);
    const commentLength = buffer.readUInt16LE(pos + 32);
    const externalAttrs = buffer.readUInt32LE(pos + 38);
    let localOffset = buffer.readUInt32LE(pos + 42);
    const nameStart = pos + 46;
    const extraStart = nameStart + nameLength;
    const nextPos = extraStart + extraLength + commentLength;
    if (nextPos > centralEnd) throw new ZipError('ZIP_INVALID', 'Damaged zip directory.');

    const rawName = buffer.subarray(nameStart, extraStart).toString('utf8');
    const needs = {
      uncompressedSize: uncompressedSize === 0xffffffff,
      compressedSize: compressedSize === 0xffffffff,
      localOffset: localOffset === 0xffffffff
    };
    if (needs.uncompressedSize || needs.compressedSize || needs.localOffset) {
      const zip64 = readZip64Extra(buffer.subarray(extraStart, extraStart + extraLength), needs);
      if (needs.uncompressedSize) uncompressedSize = zip64.uncompressedSize;
      if (needs.compressedSize) compressedSize = zip64.compressedSize;
      if (needs.localOffset) localOffset = zip64.localOffset;
    }
    pos = nextPos;

    const path = normalizeEntryName(rawName);
    if (path === null) continue;

    // Symlink entries carry the Unix symlink mode in the upper 16 bits.
    const madeByUnix = (versionMadeBy >>> 8) === 3;
    const unixMode = (externalAttrs >>> 16) & 0xffff;
    const fileType = unixMode & 0o170000;
    if (fileType === 0o120000) {
      throw new ZipError('ZIP_SYMLINK', 'Symlinks are not allowed in the extension zip.');
    }
    if (rawName.endsWith('/') || (madeByUnix && fileType === 0o040000)) {
      continue;
    }
    if ((flags & 0x1) !== 0 || (flags & 0x40) !== 0) {
      throw new ZipError('ZIP_ENCRYPTED', 'Encrypted zip files are not supported.');
    }
    if (method !== 0 && method !== 8) {
      throw new ZipError('ZIP_UNSUPPORTED', 'Unsupported compression method in zip.');
    }

    if (entries.length + 1 > maxFiles) {
      throw new ZipError('ZIP_TOO_MANY_FILES', `Too many files. The limit is ${maxFiles}.`);
    }
    declaredTotal += uncompressedSize;
    if (declaredTotal > maxTotalBytes) {
      throw new ZipError('ZIP_TOO_LARGE', 'The unpacked extension is too large.');
    }

    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== SIG_LOCAL) {
      throw new ZipError('ZIP_INVALID', 'Damaged zip entry.');
    }
    const localFlags = buffer.readUInt16LE(localOffset + 6);
    if ((localFlags & 0x1) !== 0) {
      throw new ZipError('ZIP_ENCRYPTED', 'Encrypted zip files are not supported.');
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataStart < 0 || dataEnd > buffer.length) {
      throw new ZipError('ZIP_INVALID', 'Damaged zip entry.');
    }
    const compressed = buffer.subarray(dataStart, dataEnd);

    let data;
    if (method === 0) {
      if (compressedSize !== uncompressedSize) {
        throw new ZipError('ZIP_INVALID', 'Damaged stored zip entry.');
      }
      data = compressed;
    } else {
      const remaining = maxTotalBytes - actualTotal;
      const limit = Math.min(uncompressedSize + 1, remaining + 1);
      try {
        data = zlib.inflateRawSync(compressed, { maxOutputLength: Math.max(1, limit) });
      } catch (error) {
        throw new ZipError('ZIP_INVALID', 'The zip file could not be unpacked.');
      }
      if (data.length !== uncompressedSize) {
        throw new ZipError('ZIP_INVALID', 'Damaged zip entry.');
      }
    }
    actualTotal += data.length;
    if (actualTotal > maxTotalBytes) {
      throw new ZipError('ZIP_TOO_LARGE', 'The unpacked extension is too large.');
    }

    const keepData = path === 'manifest.json' || path.endsWith('/manifest.json');
    entries.push({ path, size: data.length, data: keepData ? Buffer.from(data) : null });
  }

  return { entries };
}

module.exports = { parseZip, normalizeEntryName, ZipError };
