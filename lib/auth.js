'use strict';

// Admin credentials: scrypt password hashes, TOTP secrets, single-use backup
// codes and one long single-use recovery code. The plain codes are shown once
// during setup (or when a recovery code is made) and only their scrypt hashes
// are kept.

const crypto = require('node:crypto');
const { generateSecret, verifyTotp } = require('./totp');

const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const SCRYPT_KEYLEN = 64;
const BACKUP_CODE_COUNT = 8;
const BACKUP_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const RECOVERY_CODE_DIGITS = 20;
const RECOVERY_CODE_GROUP = 4;

function scryptHash(secret, saltHex) {
  const salt = Buffer.from(saltHex, 'hex');
  return crypto.scryptSync(String(secret), salt, SCRYPT_KEYLEN, SCRYPT_OPTIONS).toString('hex');
}

function timingSafeHexEqual(aHex, bHex) {
  if (typeof aHex !== 'string' || typeof bHex !== 'string') return false;
  const a = Buffer.from(aHex, 'hex');
  const b = Buffer.from(bHex, 'hex');
  if (!a.length || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return { salt, hash: scryptHash(password, salt) };
}

function verifyPassword(password, admin) {
  if (!admin || typeof password !== 'string' || !admin.passwordSalt || !admin.passwordHash) return false;
  const actual = scryptHash(password, admin.passwordSalt);
  return timingSafeHexEqual(actual, admin.passwordHash);
}

function generateBackupCode() {
  let raw = '';
  for (let i = 0; i < 8; i++) {
    raw += BACKUP_ALPHABET[crypto.randomInt(BACKUP_ALPHABET.length)];
  }
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

function normalizeBackupCode(code) {
  const clean = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (clean.length !== 8) return null;
  for (const char of clean) {
    if (!BACKUP_ALPHABET.includes(char)) return null;
  }
  return clean;
}

function createBackupCodes(count = BACKUP_CODE_COUNT) {
  const plain = [];
  const stored = [];
  for (let i = 0; i < count; i++) {
    const code = generateBackupCode();
    const salt = crypto.randomBytes(16).toString('hex');
    plain.push(code);
    stored.push({
      salt,
      hash: scryptHash(normalizeBackupCode(code), salt),
      usedAt: null
    });
  }
  return { plain, stored };
}

// Checks a backup code and marks it used in the same call. Returns true once.
function consumeBackupCode(admin, code, nowMs = Date.now()) {
  const normalized = normalizeBackupCode(code);
  if (!admin || !Array.isArray(admin.backupCodes) || !normalized) return false;
  for (const entry of admin.backupCodes) {
    if (!entry || entry.usedAt) continue;
    const actual = scryptHash(normalized, entry.salt);
    if (timingSafeHexEqual(actual, entry.hash)) {
      entry.usedAt = nowMs;
      return true;
    }
  }
  return false;
}

// 20 random digits, shown as 5 groups of 4: "1234 5678 9012 3456 7890".
function generateRecoveryCode() {
  let digits = '';
  for (let i = 0; i < RECOVERY_CODE_DIGITS; i++) digits += String(crypto.randomInt(10));
  const groups = [];
  for (let i = 0; i < digits.length; i += RECOVERY_CODE_GROUP) {
    groups.push(digits.slice(i, i + RECOVERY_CODE_GROUP));
  }
  return groups.join(' ');
}

// Accepts spaces, dashes and other separators; returns 20 digits or null.
function normalizeRecoveryCode(code) {
  const clean = String(code || '').replace(/[\s-]/g, '');
  if (!/^\d{20}$/.test(clean)) return null;
  return clean;
}

function createRecoveryCode() {
  const plain = generateRecoveryCode();
  const salt = crypto.randomBytes(16).toString('hex');
  const stored = {
    salt,
    hash: scryptHash(normalizeRecoveryCode(plain), salt),
    usedAt: null
  };
  return { plain, stored };
}

function hasActiveRecoveryCode(admin) {
  return Boolean(admin && admin.recoveryCode && admin.recoveryCode.hash && admin.recoveryCode.salt && !admin.recoveryCode.usedAt);
}

// Checks a recovery code without using it up. Used by the first recovery step.
function verifyRecoveryCode(admin, code) {
  const normalized = normalizeRecoveryCode(code);
  if (!hasActiveRecoveryCode(admin) || !normalized) return false;
  const actual = scryptHash(normalized, admin.recoveryCode.salt);
  return timingSafeHexEqual(actual, admin.recoveryCode.hash);
}

// Checks a recovery code and marks it used in the same call. Returns true once.
function consumeRecoveryCode(admin, code, nowMs = Date.now()) {
  const normalized = normalizeRecoveryCode(code);
  if (!hasActiveRecoveryCode(admin) || !normalized) return false;
  const actual = scryptHash(normalized, admin.recoveryCode.salt);
  if (!timingSafeHexEqual(actual, admin.recoveryCode.hash)) return false;
  admin.recoveryCode.usedAt = nowMs;
  return true;
}

function createAdminAccount({ email, password }) {
  const { salt, hash } = hashPassword(password);
  const { plain, stored } = createBackupCodes();
  const recovery = createRecoveryCode();
  return {
    account: {
      id: crypto.randomBytes(8).toString('hex'),
      email,
      passwordSalt: salt,
      passwordHash: hash,
      totpSecret: generateSecret(),
      totpConfirmed: false,
      backupCodes: stored,
      backupCodesShown: false,
      recoveryCode: recovery.stored,
      recoveryCodeShown: false,
      createdAt: new Date().toISOString()
    },
    backupCodesPlain: plain,
    recoveryCodePlain: recovery.plain
  };
}

function verifyAdminTotp(admin, code, nowMs) {
  if (!admin || !admin.totpSecret) return false;
  return verifyTotp(admin.totpSecret, code, { now: nowMs });
}

// Constant-time compare for the setup token. Hash both sides first so lengths
// always match and nothing leaks through timing.
function setupTokenMatches(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string' || !provided || !expected) return false;
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

module.exports = {
  hashPassword,
  verifyPassword,
  generateBackupCode,
  normalizeBackupCode,
  createBackupCodes,
  consumeBackupCode,
  generateRecoveryCode,
  normalizeRecoveryCode,
  createRecoveryCode,
  hasActiveRecoveryCode,
  verifyRecoveryCode,
  consumeRecoveryCode,
  createAdminAccount,
  verifyAdminTotp,
  setupTokenMatches,
  scryptHash,
  timingSafeHexEqual,
  BACKUP_CODE_COUNT,
  RECOVERY_CODE_DIGITS
};
