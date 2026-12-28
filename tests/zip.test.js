'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');

const {
  makeZip,
  manifest,
  makeExtensionZip,
  pngBuffer,
  jpegBuffer,
  webpBuffer,
  gifBuffer
} = require('./helpers');
const {
  validateExtensionZip,
  validateScreenshot,
  detectImageType,
  slugify,
  uniqueSlug,
  safeDownloadName
} = require('../lib/uploads');
const { parseZip } = require('../lib/zip');

test('accepts a Manifest V3 zip with manifest.json at the root (deflate and store)', () => {
  const deflated = makeExtensionZip();
  const stored = makeZip([
    { name: 'manifest.json', data: manifest({ name: 'Stored Ext' }), method: 'store' },
    { name: 'icon.png', data: pngBuffer(), method: 'store' }
  ]);

  const resultA = validateExtensionZip(deflated);
  assert.equal(resultA.ok, true);
  assert.equal(resultA.manifest.name, 'Tab Notes');
  assert.equal(resultA.manifest.manifest_version, 3);

  const resultB = validateExtensionZip(stored);
  assert.equal(resultB.ok, true);
  assert.equal(resultB.manifest.name, 'Stored Ext');
});

test('accepts manifest.json inside one top-level folder', () => {
  const zip = makeExtensionZip({ prefix: 'tab-notes-main' });
  const result = validateExtensionZip(zip);
  assert.equal(result.ok, true);
  assert.equal(result.manifest.name, 'Tab Notes');
});

test('ignores __MACOSX and .DS_Store when finding the top folder', () => {
  const zip = makeZip([
    { name: '__MACOSX/ext/._manifest.json', data: 'junk' },
    { name: 'ext/manifest.json', data: manifest() },
    { name: 'ext/.DS_Store', data: 'junk' },
    { name: 'ext/background.js', data: 'work' }
  ]);
  const result = validateExtensionZip(zip);
  assert.equal(result.ok, true);
});

test('rejects a missing manifest or a manifest nested too deep', () => {
  const missing = makeZip([{ name: 'background.js', data: 'work' }]);
  assert.equal(validateExtensionZip(missing).code, 'ZIP_MANIFEST_MISSING');

  const nested = makeZip([
    { name: 'a/b/manifest.json', data: manifest() },
    { name: 'a/b/background.js', data: 'work' }
  ]);
  assert.equal(validateExtensionZip(nested).code, 'ZIP_MANIFEST_MISSING');

  const twoFolders = makeZip([
    { name: 'ext/manifest.json', data: manifest() },
    { name: 'other/file.txt', data: 'x' }
  ]);
  assert.equal(validateExtensionZip(twoFolders).code, 'ZIP_MANIFEST_MISSING');
});

test('rejects invalid JSON, missing name/version and Manifest V2', () => {
  const badJson = makeExtensionZip({ manifest: '{ not json' });
  assert.equal(validateExtensionZip(badJson).code, 'ZIP_MANIFEST_INVALID');

  const noName = makeExtensionZip({ manifest: JSON.stringify({ manifest_version: 3, version: '1.0.0' }) });
  assert.equal(validateExtensionZip(noName).code, 'ZIP_MANIFEST_INVALID');

  const noVersion = makeExtensionZip({ manifest: JSON.stringify({ manifest_version: 3, name: 'No Version' }) });
  assert.equal(validateExtensionZip(noVersion).code, 'ZIP_MANIFEST_INVALID');

  const v2 = makeExtensionZip({ manifest: manifest({ manifest_version: 2 }) });
  const result = validateExtensionZip(v2);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'ZIP_MANIFEST_VERSION');
});

test('rejects absolute paths, parent traversal, backslash traversal and null bytes', () => {
  const cases = [
    '../evil.txt',
    '/etc/passwd',
    'C:\\evil.txt',
    'C:/evil.txt',
    'ext/../../evil.txt',
    'ext\\..\\..\\evil.txt',
    'ext/manifest.json\u0000.png'
  ];
  for (const name of cases) {
    const zip = makeZip([
      { name: 'manifest.json', data: manifest() },
      { name, data: 'evil' }
    ]);
    const result = validateExtensionZip(zip);
    assert.equal(result.ok, false, `expected ${JSON.stringify(name)} to be rejected`);
    assert.equal(result.code, 'ZIP_UNSAFE_PATH', `wrong code for ${JSON.stringify(name)}`);
  }
});

test('rejects symlink entries', () => {
  const zip = makeZip([
    { name: 'manifest.json', data: manifest() },
    { name: 'link', data: '/etc/passwd', mode: 0o120777 }
  ]);
  const result = validateExtensionZip(zip);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'ZIP_SYMLINK');
});

test('rejects encrypted entries and unsupported methods', () => {
  const encrypted = makeZip([
    { name: 'manifest.json', data: manifest(), flags: 0x1 }
  ]);
  assert.equal(validateExtensionZip(encrypted).code, 'ZIP_ENCRYPTED');

  const zip = makeZip([{ name: 'manifest.json', data: manifest() }]);
  // Flip the compression method to something unsupported (method field is at
  // offset 8 in the local header and 10 in the central header).
  const bad = Buffer.from(zip);
  bad.writeUInt16LE(99, 8);
  const centralPos = bad.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  bad.writeUInt16LE(99, centralPos + 10);
  assert.equal(validateExtensionZip(bad).code, 'ZIP_UNSUPPORTED');
});

test('enforces the file count and unpacked size caps', () => {
  const files = [
    { name: 'manifest.json', data: manifest() },
    { name: 'a.js', data: 'a' },
    { name: 'b.js', data: 'b' }
  ];
  const tooMany = validateExtensionZip(makeZip(files), { maxFiles: 2 });
  assert.equal(tooMany.ok, false);
  assert.equal(tooMany.code, 'ZIP_TOO_MANY_FILES');

  const big = validateExtensionZip(makeZip(files), { maxTotalBytes: 50 });
  assert.equal(big.ok, false);
  assert.equal(big.code, 'ZIP_TOO_LARGE');

  // Default cap: a declared 51 MB file is refused before anything is inflated.
  const declaredHuge = makeZip([
    { name: 'manifest.json', data: manifest() },
    { name: 'huge.bin', data: 'x', declaredSize: 51 * 1024 * 1024, declaredCompressedSize: 1 }
  ]);
  assert.equal(validateExtensionZip(declaredHuge).code, 'ZIP_TOO_LARGE');
});

test('stops a deflate bomb that lies about its uncompressed size', () => {
  const zeros = Buffer.alloc(2 * 1024 * 1024, 0);
  const compressed = zlib.deflateRawSync(zeros);
  const zip = makeZip([
    { name: 'manifest.json', data: manifest() },
    { name: 'bomb.bin', data: zeros, rawCompressed: compressed, declaredSize: 100, declaredCompressedSize: compressed.length }
  ]);
  const result = validateExtensionZip(zip);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'ZIP_INVALID');
});

test('rejects the wrong file type, truncated zips and oversized uploads', () => {
  assert.equal(validateExtensionZip(Buffer.from('not a zip at all, just text padding here')).code, 'ZIP_INVALID');
  const zip = makeExtensionZip();
  assert.equal(validateExtensionZip(zip.subarray(0, zip.length - 30)).code, 'ZIP_INVALID');
  assert.equal(validateExtensionZip(Buffer.alloc(0)).code, 'ZIP_EMPTY');
  assert.equal(validateExtensionZip(zip, { maxBytes: 100 }).code, 'ZIP_TOO_LARGE');
});

test('parseZip returns entries with paths and sizes', () => {
  const zip = makeExtensionZip({ prefix: 'folder' });
  const parsed = parseZip(zip);
  const paths = parsed.entries.map((entry) => entry.path).sort();
  assert.deepEqual(paths, ['folder/background.js', 'folder/manifest.json']);
  const manifestEntry = parsed.entries.find((entry) => entry.path === 'folder/manifest.json');
  assert.equal(JSON.parse(manifestEntry.data.toString('utf8')).name, 'Tab Notes');
});

test('screenshots are recognized by magic bytes, not by file name', () => {
  const png = validateScreenshot(pngBuffer());
  assert.equal(png.ok, true);
  assert.equal(png.ext, 'png');
  assert.equal(png.mime, 'image/png');

  const jpg = validateScreenshot(jpegBuffer());
  assert.equal(jpg.ok, true);
  assert.equal(jpg.ext, 'jpg');

  const webp = validateScreenshot(webpBuffer());
  assert.equal(webp.ok, true);
  assert.equal(webp.ext, 'webp');

  assert.equal(validateScreenshot(gifBuffer()).ok, false);
  assert.equal(validateScreenshot(gifBuffer()).code, 'SCREENSHOT_TYPE');
  assert.equal(validateScreenshot(Buffer.from('plain text pretending to be a png')).code, 'SCREENSHOT_TYPE');
  assert.equal(validateScreenshot(Buffer.alloc(0)).code, 'SCREENSHOT_EMPTY');
  assert.equal(validateScreenshot(pngBuffer(200), { maxBytes: 100 }).code, 'SCREENSHOT_TOO_LARGE');

  assert.equal(detectImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null);
  // A PNG signature alone is not enough; the next bytes must be real image bytes.
  assert.equal(detectImageType(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(20)])), null);
});

test('slug helpers make safe file and URL names', () => {
  assert.equal(slugify('Tab Notes & More!'), 'tab-notes-more');
  assert.equal(slugify('Ünïcode  Ext'), 'unicode-ext');
  assert.equal(slugify('!!!'), 'extension');
  assert.equal(uniqueSlug('Tab Notes', []), 'tab-notes');
  assert.equal(uniqueSlug('Tab Notes', ['tab-notes']), 'tab-notes-2');
  assert.equal(uniqueSlug('Tab Notes', ['tab-notes', 'tab-notes-2']), 'tab-notes-3');
  assert.equal(safeDownloadName('tab-notes', '1.2.0'), 'tab-notes-1.2.0.zip');
  assert.equal(safeDownloadName('bad/../slug', '../1.0'), 'bad-slug-1.0.zip');
});
