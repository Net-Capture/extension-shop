'use strict';

// Server-side check for Cloudflare Turnstile. Skipped when no secret is set.

const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TURNSTILE_TIMEOUT_MS = 10000;

async function verifyTurnstile(options = {}) {
  const { token, secret, remoteIp, fetchImpl, verifyUrl = TURNSTILE_VERIFY_URL } = options;
  if (!secret) return { ok: true, skipped: true, errorCodes: [] };
  if (typeof token !== 'string' || !token.trim() || token.length > 2048) {
    return { ok: false, skipped: false, errorCodes: ['missing-input-response'] };
  }

  const doFetch = fetchImpl || globalThis.fetch;
  const form = new URLSearchParams({ secret, response: token.trim() });
  if (remoteIp) form.set('remoteip', remoteIp);

  try {
    const response = await doFetch(verifyUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        'User-Agent': 'napture-extension-shop/1.0 (+https://shop.napture.xyz)'
      },
      body: form.toString(),
      signal: AbortSignal.timeout(TURNSTILE_TIMEOUT_MS)
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || data.success !== true) {
      const errorCodes = data && Array.isArray(data['error-codes']) ? data['error-codes'] : [];
      return { ok: false, skipped: false, errorCodes };
    }
  } catch (error) {
    return { ok: false, skipped: false, errorCodes: ['verification-failed'] };
  }
  return { ok: true, skipped: false, errorCodes: [] };
}

module.exports = { verifyTurnstile, TURNSTILE_VERIFY_URL };
