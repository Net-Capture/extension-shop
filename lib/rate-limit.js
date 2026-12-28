'use strict';

// In-memory, per-key rate limiter. Fixed window, nothing stored on disk.

const DEFAULT_MAX = 5;
const DEFAULT_WINDOW_MS = 10 * 60 * 1000;
const DEFAULT_MAX_ENTRIES = 5000;

function createRateLimiter(options = {}) {
  const max = Number.isInteger(options.max) && options.max > 0 ? options.max : DEFAULT_MAX;
  const windowMs = Number.isFinite(options.windowMs) && options.windowMs > 0 ? options.windowMs : DEFAULT_WINDOW_MS;
  const maxEntries = Number.isInteger(options.maxEntries) && options.maxEntries > 0 ? options.maxEntries : DEFAULT_MAX_ENTRIES;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const entries = new Map();

  function prune(currentTime) {
    for (const [key, entry] of entries) {
      if (entry.resetAt <= currentTime) entries.delete(key);
    }
  }

  function check(key) {
    const currentTime = now();
    const normalizedKey = typeof key === 'string' && key ? key : 'unknown';
    let entry = entries.get(normalizedKey);

    if (!entry || entry.resetAt <= currentTime) {
      if (entries.size >= maxEntries) prune(currentTime);
      if (entries.size >= maxEntries) {
        const oldestKey = entries.keys().next().value;
        if (oldestKey !== undefined) entries.delete(oldestKey);
      }
      entry = { count: 0, resetAt: currentTime + windowMs };
      entries.set(normalizedKey, entry);
    }

    if (entry.count >= max) {
      return {
        allowed: false,
        remaining: 0,
        limit: max,
        retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - currentTime) / 1000))
      };
    }

    entry.count += 1;
    return {
      allowed: true,
      remaining: Math.max(0, max - entry.count),
      limit: max,
      retryAfterSeconds: 0
    };
  }

  return {
    check,
    reset() {
      entries.clear();
    },
    size() {
      return entries.size;
    }
  };
}

module.exports = { createRateLimiter, DEFAULT_MAX, DEFAULT_WINDOW_MS, DEFAULT_MAX_ENTRIES };
