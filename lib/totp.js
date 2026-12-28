'use strict';

// RFC 6238 TOTP (HMAC-SHA1, 6 digits, 30 second steps).

const crypto = require('node:crypto');

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SECONDS = 30;
const DIGITS = 6;

function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

function base32Decode(text) {
  const clean = String(text || '').toUpperCase().replace(/=+$/, '').replace(/\s+/g, '');
  if (!clean || /[^A-Z2-7]/.test(clean)) return null;
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of clean) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index < 0) return null;
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function generateSecret() {
  return base32Encode(crypto.randomBytes(20));
}

function hotp(secretBuffer, counter, digits = DIGITS) {
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  counterBuffer.writeUInt32BE(counter >>> 0, 4);
  const digest = crypto.createHmac('sha1', secretBuffer).update(counterBuffer).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  const code = String(binary % 10 ** digits).padStart(digits, '0');
  return code;
}

function totpCode(secret, timeMs, options = {}) {
  const secretBuffer = Buffer.isBuffer(secret) ? secret : base32Decode(secret);
  if (!secretBuffer || !secretBuffer.length) return null;
  const step = options.step || STEP_SECONDS;
  const digits = options.digits || DIGITS;
  const counter = Math.floor(timeMs / 1000 / step);
  return hotp(secretBuffer, counter, digits);
}

function safeEqualStrings(a, b) {
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// Verifies a 6 digit code against the current step and +/- window steps.
function verifyTotp(secret, code, options = {}) {
  if (typeof code !== 'string') return false;
  const trimmed = code.trim();
  if (!/^\d{6}$/.test(trimmed)) return false;
  const nowMs = typeof options.now === 'number' ? options.now : Date.now();
  const window = Number.isInteger(options.window) && options.window >= 0 ? options.window : 1;
  const step = options.step || STEP_SECONDS;
  const secretBuffer = Buffer.isBuffer(secret) ? secret : base32Decode(secret);
  if (!secretBuffer || !secretBuffer.length) return false;
  const counter = Math.floor(nowMs / 1000 / step);
  for (let offset = -window; offset <= window; offset++) {
    if (counter + offset < 0) continue;
    const expected = hotp(secretBuffer, counter + offset, DIGITS);
    if (safeEqualStrings(trimmed, expected)) return true;
  }
  return false;
}

function otpauthUrl(secret, accountName, issuer = 'Napture Extension Shop') {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(accountName)}`;
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: 'SHA1',
    digits: String(DIGITS),
    period: String(STEP_SECONDS)
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

module.exports = {
  base32Encode,
  base32Decode,
  generateSecret,
  hotp,
  totpCode,
  verifyTotp,
  otpauthUrl,
  STEP_SECONDS,
  DIGITS
};
