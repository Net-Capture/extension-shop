'use strict';

// Developer accounts. Separate from the admin account: a username, a scrypt
// password hash, a random one-time-shown auth ID (a second password), optional
// TOTP, optional passkeys, an optional subscribed email and account flags for
// the lifecycle work that comes later.

const crypto = require('node:crypto');
const { hashPassword, verifyPassword, scryptHash, timingSafeHexEqual } = require('./auth');
const { verifyTotp } = require('./totp');

const AUTH_ID_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const AUTH_ID_GROUPS = 4;
const AUTH_ID_GROUP_LEN = 4;
const AUTH_ID_LENGTH = AUTH_ID_GROUPS * AUTH_ID_GROUP_LEN;
const MAX_EXTENSIONS_PER_ACCOUNT = 5;

// Used to keep failed-login timing similar when the username does not exist.
const DUMMY_ACCOUNT = hashPassword('napture-developer-dummy-password');

function randomId() {
  return crypto.randomBytes(8).toString('hex');
}

function generateAuthId() {
  const groups = [];
  for (let g = 0; g < AUTH_ID_GROUPS; g++) {
    let group = '';
    for (let i = 0; i < AUTH_ID_GROUP_LEN; i++) {
      group += AUTH_ID_ALPHABET[crypto.randomInt(AUTH_ID_ALPHABET.length)];
    }
    groups.push(group);
  }
  return groups.join('-');
}

// Accepts spaces, dashes and lower case. Returns 16 clean characters or null.
function normalizeAuthId(value) {
  const clean = String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (clean.length !== AUTH_ID_LENGTH) return null;
  for (const char of clean) {
    if (!AUTH_ID_ALPHABET.includes(char)) return null;
  }
  return clean;
}

function createAuthId() {
  const plain = generateAuthId();
  const salt = crypto.randomBytes(16).toString('hex');
  const stored = {
    salt,
    hash: scryptHash(normalizeAuthId(plain), salt)
  };
  return { plain, stored };
}

function verifyAuthId(developer, value) {
  if (!developer || !developer.authId || !developer.authId.hash || !developer.authId.salt) return false;
  const normalized = normalizeAuthId(value);
  if (!normalized) return false;
  const actual = scryptHash(normalized, developer.authId.salt);
  return timingSafeHexEqual(actual, developer.authId.hash);
}

function totpEnabled(developer) {
  return Boolean(developer && developer.totp && developer.totp.confirmed && developer.totp.secret);
}

function createDeveloperAccount({ username, password, email = '', nowIso = '' }) {
  const { salt, hash } = hashPassword(password);
  const auth = createAuthId();
  const iso = nowIso || new Date().toISOString();
  return {
    account: {
      id: randomId(),
      username,
      usernameLower: String(username).toLowerCase(),
      passwordSalt: salt,
      passwordHash: hash,
      authIdEnabled: true,
      authId: auth.stored,
      totp: { secret: '', confirmed: false },
      passkeys: [],
      email: email || '',
      emailSubscribed: Boolean(email),
      status: 'active',
      verified: false,
      warningSentAt: '',
      deactivatedAt: '',
      policyVersion: '',
      policyAcceptedAt: '',
      lastActiveAt: iso,
      createdAt: iso,
      updatedAt: iso
    },
    authIdPlain: auth.plain
  };
}

// Checks the password and (when the auth ID is on) the auth ID and (when TOTP
// is on) the 6 digit code. Returns true only when every active factor is good.
function verifyDeveloperLogin(developer, { password, authId, code, nowMs }) {
  if (!developer) {
    // Spend the same kind of work as a real password check.
    verifyPassword(password, DUMMY_ACCOUNT);
    return false;
  }
  const passwordOk = verifyPassword(password, developer);
  const authOk = developer.authIdEnabled ? verifyAuthId(developer, authId) : true;
  const totpOk = totpEnabled(developer)
    ? verifyTotp(developer.totp.secret, typeof code === 'string' ? code.trim() : '', { now: nowMs })
    : true;
  return passwordOk && authOk && totpOk;
}

module.exports = {
  AUTH_ID_ALPHABET,
  AUTH_ID_GROUPS,
  AUTH_ID_LENGTH,
  MAX_EXTENSIONS_PER_ACCOUNT,
  DUMMY_ACCOUNT,
  randomId,
  generateAuthId,
  normalizeAuthId,
  createAuthId,
  verifyAuthId,
  totpEnabled,
  createDeveloperAccount,
  verifyDeveloperLogin
};
