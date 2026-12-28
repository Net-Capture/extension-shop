'use strict';

// In-memory admin sessions. A session carries the CSRF token for the forms on
// the page. The cookie only ever holds a random id, never a username or email.

const crypto = require('node:crypto');

const COOKIE_NAME = 'es_session';
const COOKIE_PATH = '/admin';
const DEV_COOKIE_NAME = 'es_dev_session';
const DEV_COOKIE_PATH = '/developer';

class SessionStore {
  constructor(options = {}) {
    this.now = typeof options.now === 'function' ? options.now : () => Date.now();
    this.ttlMs = Number.isFinite(options.ttlMs) && options.ttlMs > 0 ? options.ttlMs : 12 * 60 * 60 * 1000;
    this.sessions = new Map();
  }

  create(fields = {}) {
    const id = crypto.randomBytes(32).toString('hex');
    const session = {
      id,
      csrf: crypto.randomBytes(32).toString('hex'),
      userId: fields.userId || null,
      createdAt: this.now(),
      expiresAt: this.now() + this.ttlMs
    };
    this.sessions.set(id, session);
    return session;
  }

  get(id) {
    if (typeof id !== 'string' || !id) return null;
    const session = this.sessions.get(id);
    if (!session) return null;
    if (session.expiresAt <= this.now()) {
      this.sessions.delete(id);
      return null;
    }
    return session;
  }

  rotate(oldId, fields = {}) {
    if (oldId) this.sessions.delete(oldId);
    return this.create(fields);
  }

  destroy(id) {
    if (typeof id === 'string') this.sessions.delete(id);
  }

  // Ends every session for one admin (for example after a recovery reset),
  // optionally keeping the session that is doing the reset.
  destroyForUser(userId, exceptId = null) {
    if (!userId) return;
    for (const [id, session] of this.sessions) {
      if (session.userId === userId && id !== exceptId) this.sessions.delete(id);
    }
  }

  clear() {
    this.sessions.clear();
  }

  sweep() {
    const current = this.now();
    for (const [id, session] of this.sessions) {
      if (session.expiresAt <= current) this.sessions.delete(id);
    }
  }
}

function parseCookies(header) {
  const result = {};
  if (typeof header !== 'string' || !header) return result;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!name) continue;
    result[name] = value;
  }
  return result;
}

function serializeSessionCookie(id, maxAgeSeconds, options = {}) {
  const name = options.name || COOKIE_NAME;
  const cookiePath = options.path || COOKIE_PATH;
  const parts = [
    `${name}=${id}`,
    `Path=${cookiePath}`,
    'HttpOnly',
    'Secure',
    'SameSite=Strict',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`
  ];
  return parts.join('; ');
}

function clearSessionCookie(options = {}) {
  const name = options.name || COOKIE_NAME;
  const cookiePath = options.path || COOKIE_PATH;
  return `${name}=; Path=${cookiePath}; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

module.exports = {
  SessionStore,
  parseCookies,
  serializeSessionCookie,
  clearSessionCookie,
  safeEqual,
  COOKIE_NAME,
  COOKIE_PATH,
  DEV_COOKIE_NAME,
  DEV_COOKIE_PATH
};
