'use strict';

// Shared helpers for the ExtensionShop tests: a tiny zip builder, image
// fixtures, multipart form builder, HTTP client and admin setup/login helpers.

const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const { loadConfig } = require('../lib/config');
const { createExtensionShopServer } = require('../server');
const { totpCode } = require('../lib/totp');

// --- CRC32 (only for well-formed test zips) --------------------------------
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// Build a zip from entries: { name, data, method='deflate'|'store', mode, flags,
// declaredSize, declaredCompressedSize, rawCompressed, madeBy }
function makeZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const raw = entry.data === undefined ? Buffer.alloc(0) : Buffer.from(entry.data);
    const method = entry.method === 'store' ? 0 : 8;
    const compressed = entry.rawCompressed || (method === 0 ? raw : zlib.deflateRawSync(raw));
    const uncompressedSize = entry.declaredSize !== undefined ? entry.declaredSize : raw.length;
    const compressedSize = entry.declaredCompressedSize !== undefined ? entry.declaredCompressedSize : compressed.length;
    const flags = (entry.flags || 0) | 0x800;
    const mode = entry.mode !== undefined ? entry.mode : (entry.name.endsWith('/') ? 0o040755 : 0o100644);
    const madeBy = entry.madeBy !== undefined ? entry.madeBy : 3;
    const crc = entry.crc !== undefined ? entry.crc : crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressedSize, 18);
    local.writeUInt32LE(uncompressedSize, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((madeBy << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressedSize, 20);
    central.writeUInt32LE(uncompressedSize, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE((mode << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);

    offset += local.length + name.length + compressed.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function manifest(overrides = {}) {
  return JSON.stringify({ manifest_version: 3, name: 'Tab Notes', version: '1.0.0', ...overrides });
}

function makeExtensionZip(options = {}) {
  const prefix = options.prefix ? `${String(options.prefix).replace(/\/+$/, '')}/` : '';
  const entries = [
    { name: prefix, data: '' },
    { name: `${prefix}manifest.json`, data: options.manifest !== undefined ? options.manifest : manifest() },
    { name: `${prefix}background.js`, data: 'chrome.runtime.onInstalled.addListener(() => {});' }
  ].filter((entry) => entry.name);
  return makeZip(entries);
}

function pngBuffer(extra = 40) {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(extra, 0x41)
  ]);
}

function jpegBuffer(extra = 40) {
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(extra, 0x42)]);
}

function webpBuffer(extra = 40) {
  const size = Buffer.alloc(4);
  size.writeUInt32LE(extra + 8, 0);
  return Buffer.concat([Buffer.from('RIFF', 'latin1'), size, Buffer.from('WEBP', 'latin1'), Buffer.alloc(extra, 0x43)]);
}

function gifBuffer() {
  return Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.alloc(20, 0x44)]);
}

function buildMultipart({ fields = {}, files = [], boundary = '----extshoptestboundary' } = {}) {
  const parts = [];
  const entries = Array.isArray(fields) ? fields : Object.entries(fields);
  for (const [name, value] of entries) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  }
  for (const file of files) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${file.field || 'file'}"; filename="${file.filename || 'file'}"\r\nContent-Type: ${file.contentType || 'application/octet-stream'}\r\n\r\n`));
    parts.push(Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data));
    parts.push(Buffer.from('\r\n'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

// --- HTTP helpers ----------------------------------------------------------

function request(port, options = {}) {
  const { method = 'GET', path: requestPath = '/', headers = {}, body = null } = options;
  return new Promise((resolve, reject) => {
    let payload = null;
    if (body !== null && body !== undefined) {
      if (Buffer.isBuffer(body)) payload = body;
      else if (typeof body === 'string') payload = Buffer.from(body);
      else payload = Buffer.from(JSON.stringify(body));
    }
    const requestHeaders = { ...headers };
    if (payload && requestHeaders['Content-Type'] === undefined && requestHeaders['content-type'] === undefined) {
      requestHeaders['Content-Type'] = 'application/json';
    }
    if (payload && requestHeaders['Content-Length'] === undefined && requestHeaders['content-length'] === undefined) {
      requestHeaders['Content-Length'] = payload.length;
    }
    const req = http.request(
      { host: '127.0.0.1', port, method, path: requestPath, headers: requestHeaders },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          const text = buffer.toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch (error) { json = null; }
          resolve({ status: res.statusCode, headers: res.headers, text, json, buffer });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

function createClient(port) {
  const jar = new Map();
  function cookieHeader() {
    return Array.from(jar.entries()).map(([name, value]) => `${name}=${value}`).join('; ');
  }
  return {
    get cookie() { return cookieHeader(); },
    set cookie(value) {
      jar.clear();
      if (value) {
        const pair = String(value);
        const index = pair.indexOf('=');
        if (index > 0) jar.set(pair.slice(0, index), pair.slice(index + 1));
      }
    },
    async req(options = {}) {
      const headers = { ...(options.headers || {}) };
      const cookie = cookieHeader();
      if (cookie && headers.Cookie === undefined && headers.cookie === undefined) headers.Cookie = cookie;
      const res = await request(port, { ...options, headers });
      const setCookie = res.headers['set-cookie'];
      if (setCookie) {
        const list = Array.isArray(setCookie) ? setCookie : [setCookie];
        for (const line of list) {
          const pair = line.split(';')[0];
          const index = pair.indexOf('=');
          if (index < 0) continue;
          const name = pair.slice(0, index);
          const value = pair.slice(index + 1);
          if (name === 'es_session' || name === 'es_dev_session') {
            if (!value || /Max-Age=0/i.test(line)) jar.delete(name);
            else jar.set(name, value);
          }
        }
      }
      return res;
    }
  };
}

async function postForm(client, requestPath, fields) {
  return client.req({
    method: 'POST',
    path: requestPath,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString()
  });
}

async function postMultipart(client, requestPath, { fields = {}, files = [] }) {
  const mp = buildMultipart({ fields, files });
  return client.req({
    method: 'POST',
    path: requestPath,
    headers: { 'Content-Type': mp.contentType },
    body: mp.body
  });
}

function extractCsrf(html) {
  const match = /name="_csrf" value="([a-f0-9]+)"/.exec(html);
  if (!match) throw new Error('CSRF token not found in page');
  return match[1];
}

function extractSecret(html) {
  const match = /class="secret-code">([A-Z2-7]+)</.exec(html);
  if (!match) throw new Error('TOTP secret not found in page');
  return match[1];
}

function extractBackupCodes(html) {
  const codes = [];
  const pattern = /class="backup-code">([^<]+)</g;
  let match;
  while ((match = pattern.exec(html)) !== null) codes.push(match[1]);
  return codes;
}

function extractRecoveryCode(html) {
  const match = /class="secret-code recovery-code">([^<]+)</.exec(html);
  return match ? match[1].trim() : '';
}

function extractAuthId(html) {
  const match = /class="secret-code recovery-code auth-id-code">([^<]+)</.exec(html);
  return match ? match[1].trim() : '';
}

function extractPasskeyChallenge(html) {
  const match = /data-passkey-register[^>]*data-csrf="([a-f0-9]+)"/.exec(html);
  return match ? match[1] : '';
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'napture-extshop-'));
}

async function startServer(options = {}) {
  const dataDir = options.dataDir || makeTempDir();
  const now = options.now || (() => Date.now());
  const env = {
    SETUP_TOKEN: 'test-setup-token',
    DATA_DIR: dataDir,
    PUBLISH_RATE_MAX: '50',
    ...(options.env || {})
  };
  const config = loadConfig(env);
  const logger = options.logger || { log() {}, error() {} };
  const server = createExtensionShopServer({
    config,
    dataDir,
    now,
    logger,
    fetchImpl: options.fetchImpl,
    verifyTurnstile: options.verifyTurnstile
  });
  const port = await listen(server);
  return {
    server,
    port,
    dataDir,
    config,
    store: server.store,
    close: () => close(server)
  };
}

const ADMIN = {
  email: 'asumi@example.com',
  password: 'correct-horse-battery'
};

const DEVELOPER = {
  username: 'asuidev',
  password: 'correct-horse-battery'
};

async function signupDeveloper(client, options = {}) {
  const dev = { ...DEVELOPER, ...(options.developer || {}) };
  const username = options.username !== undefined ? options.username : dev.username;
  const password = options.password !== undefined ? options.password : dev.password;
  const page = await client.req({ path: '/developer/signup' });
  const csrf = extractCsrf(page.text);
  const policyMatch = /data-policy-version="([^"]+)"/.exec(page.text);
  const fields = {
    _csrf: csrf,
    username,
    password,
    confirmPassword: options.confirmPassword !== undefined ? options.confirmPassword : password,
    policyVersion: options.policyVersion !== undefined ? options.policyVersion : (policyMatch ? policyMatch[1] : '1'),
    policyAgreed: options.policyAgreed !== undefined ? options.policyAgreed : 'yes'
  };
  if (options.email) fields.email = options.email;
  const res = await postForm(client, '/developer/signup', fields);
  const authId = extractAuthId(res.text);
  let newCsrf = '';
  if (res.status === 200) {
    try { newCsrf = extractCsrf(res.text); } catch (error) { newCsrf = ''; }
  }
  return {
    developer: { username, password, email: options.email || '' },
    csrf: newCsrf || csrf,
    res,
    authId
  };
}

async function loginDeveloper(client, options = {}) {
  const dev = { ...DEVELOPER, ...(options.developer || {}) };
  const page = await client.req({ path: '/developer/login' });
  const pageCsrf = extractCsrf(page.text);
  const fields = {
    _csrf: pageCsrf,
    username: options.username !== undefined ? options.username : dev.username,
    password: options.password !== undefined ? options.password : dev.password
  };
  if (options.authId !== undefined) fields.authId = options.authId;
  if (options.code !== undefined) fields.code = options.code;
  const res = await postForm(client, '/developer/login', fields);
  let csrf = pageCsrf;
  let dashboard = null;
  if (res.status === 303) {
    const page2 = await client.req({ path: '/developer' });
    dashboard = page2;
    csrf = extractCsrf(page2.text);
  } else {
    try { csrf = extractCsrf(res.text); } catch (error) { csrf = pageCsrf; }
  }
  return { res, csrf, dashboard };
}

// Adds the developer session CSRF token to a publish payload before posting.
async function withPublishCsrf(client, payload) {
  const page = await client.req({ path: '/publish' });
  if (page.status === 200 && page.text.includes('name="_csrf"')) {
    payload.fields._csrf = extractCsrf(page.text);
  }
  return payload;
}

// --- WebAuthn test fixtures ------------------------------------------------

function cborHead(major, length) {
  if (length < 24) return Buffer.from([(major << 5) | length]);
  if (length < 256) return Buffer.from([(major << 5) | 24, length]);
  if (length < 65536) {
    const buffer = Buffer.alloc(3);
    buffer[0] = (major << 5) | 25;
    buffer.writeUInt16BE(length, 1);
    return buffer;
  }
  const buffer = Buffer.alloc(5);
  buffer[0] = (major << 5) | 26;
  buffer.writeUInt32BE(length, 1);
  return buffer;
}

function cborEncode(value) {
  if (typeof value === 'number') {
    if (value >= 0) return cborHead(0, value);
    return cborHead(1, -1 - value);
  }
  if (typeof value === 'string') {
    const data = Buffer.from(value, 'utf8');
    return Buffer.concat([cborHead(3, data.length), data]);
  }
  if (Buffer.isBuffer(value)) return Buffer.concat([cborHead(2, value.length), value]);
  if (Array.isArray(value)) return Buffer.concat([cborHead(4, value.length), ...value.map(cborEncode)]);
  if (value instanceof Map) {
    const parts = [cborHead(5, value.size)];
    for (const [key, entry] of value) parts.push(cborEncode(key), cborEncode(entry));
    return Buffer.concat(parts);
  }
  throw new Error('cborEncode: unsupported value');
}

function makePasskeyFixture(options = {}) {
  const origin = options.origin || 'https://shop.napture.xyz';
  const rpId = options.rpId || 'shop.napture.xyz';
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const credentialId = crypto.randomBytes(16);
  const b64u = (buffer) => Buffer.from(buffer).toString('base64url');

  return {
    credentialId: b64u(credentialId),
    registration(challenge, opts = {}) {
      const useOrigin = opts.origin || origin;
      const useRpId = opts.rpId || rpId;
      const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge, origin: useOrigin }));
      const count = Buffer.alloc(4);
      count.writeUInt32BE(opts.signCount || 0);
      const aaguid = Buffer.alloc(16);
      const length = Buffer.alloc(2);
      length.writeUInt16BE(credentialId.length);
      const cose = cborEncode(new Map([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, Buffer.from(jwk.x, 'base64url')],
        [-3, Buffer.from(jwk.y, 'base64url')]
      ]));
      const rpBytes = crypto.createHash('sha256').update(useRpId).digest();
      const authData = Buffer.concat([rpBytes, Buffer.from([0x45]), count, aaguid, length, credentialId, cose]);
      const attestationObject = cborEncode(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]));
      return {
        id: b64u(credentialId),
        rawId: b64u(credentialId),
        type: 'public-key',
        response: {
          clientDataJSON: b64u(clientDataJSON),
          attestationObject: b64u(attestationObject)
        }
      };
    },
    assertion(challenge, opts = {}) {
      const useOrigin = opts.origin || origin;
      const useRpId = opts.rpId || rpId;
      const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin: useOrigin }));
      const count = Buffer.alloc(4);
      count.writeUInt32BE(opts.signCount === undefined ? 1 : opts.signCount);
      const rpBytes = crypto.createHash('sha256').update(useRpId).digest();
      const authData = Buffer.concat([rpBytes, Buffer.from([0x05]), count]);
      const clientHash = crypto.createHash('sha256').update(clientDataJSON).digest();
      const signature = crypto.sign('sha256', Buffer.concat([authData, clientHash]), { key: privateKey, dsaEncoding: 'der' });
      return {
        id: b64u(credentialId),
        rawId: b64u(credentialId),
        type: 'public-key',
        response: {
          clientDataJSON: b64u(clientDataJSON),
          authenticatorData: b64u(authData),
          signature: b64u(signature),
          userHandle: null
        }
      };
    }
  };
}

async function completeSetup(client, options = {}) {
  const admin = { ...ADMIN, ...(options.admin || {}) };
  const setupToken = options.setupToken !== undefined ? options.setupToken : 'test-setup-token';
  const page = await client.req({ path: '/admin/setup' });
  const csrf = extractCsrf(page.text);
  const created = await postForm(client, '/admin/setup', {
    _csrf: csrf,
    stage: 'account',
    setupToken,
    email: admin.email,
    password: admin.password,
    confirmPassword: admin.password
  });
  const step2 = await client.req({ path: '/admin/setup' });
  const secret = extractSecret(step2.text);
  const code = totpCode(secret, options.now ? options.now() : Date.now());
  const confirmed = await postForm(client, '/admin/setup', {
    _csrf: csrf,
    stage: 'confirm',
    totpCode: code
  });
  return {
    admin,
    csrf,
    secret,
    created,
    step2,
    confirmed,
    codes: extractBackupCodes(confirmed.text),
    recoveryCode: extractRecoveryCode(confirmed.text)
  };
}

async function loginAdmin(client, options = {}) {
  const admin = { ...ADMIN, ...(options.admin || {}) };
  const page = await client.req({ path: '/admin/login' });
  const csrf = extractCsrf(page.text);
  const res = await postForm(client, '/admin/login', {
    _csrf: csrf,
    email: options.email !== undefined ? options.email : admin.email,
    password: options.password !== undefined ? options.password : admin.password,
    code: options.code
  });
  let dashboard = null;
  if (res.status === 303) {
    const page2 = await client.req({ path: '/admin' });
    dashboard = page2;
  }
  return { res, csrf, dashboard };
}

module.exports = {
  makeZip,
  manifest,
  makeExtensionZip,
  cborEncode,
  makePasskeyFixture,
  pngBuffer,
  jpegBuffer,
  webpBuffer,
  gifBuffer,
  buildMultipart,
  request,
  createClient,
  postForm,
  postMultipart,
  extractCsrf,
  extractSecret,
  extractBackupCodes,
  extractRecoveryCode,
  extractAuthId,
  extractPasskeyChallenge,
  startServer,
  completeSetup,
  loginAdmin,
  signupDeveloper,
  loginDeveloper,
  withPublishCsrf,
  makeTempDir,
  ADMIN,
  DEVELOPER
};
