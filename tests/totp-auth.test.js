'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const totp = require('../lib/totp');
const auth = require('../lib/auth');
const qr = require('../lib/qr');

// RFC 6238 test secret: ASCII "12345678901234567890" in base32.
const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

test('TOTP matches the RFC 6238 test vectors (SHA-1)', () => {
  assert.equal(totp.base32Decode(RFC_SECRET).toString('ascii'), '12345678901234567890');
  assert.equal(totp.totpCode(RFC_SECRET, 59 * 1000, { digits: 8 }), '94287082');
  assert.equal(totp.totpCode(RFC_SECRET, 1111111109 * 1000, { digits: 8 }), '07081804');
  assert.equal(totp.totpCode(RFC_SECRET, 1234567890 * 1000, { digits: 8 }), '89005924');
  assert.equal(totp.totpCode(RFC_SECRET, 2000000000 * 1000, { digits: 8 }), '69279037');
});

test('verifyTotp accepts the current step and one step either side', () => {
  const nowMs = Date.parse('2026-12-27T12:00:10Z');
  const current = totp.totpCode(RFC_SECRET, nowMs);
  assert.match(current, /^\d{6}$/);
  assert.equal(totp.verifyTotp(RFC_SECRET, current, { now: nowMs }), true);
  assert.equal(totp.verifyTotp(RFC_SECRET, current, { now: nowMs + 1000 }), true);

  const previous = totp.totpCode(RFC_SECRET, nowMs - 30 * 1000);
  assert.equal(totp.verifyTotp(RFC_SECRET, previous, { now: nowMs }), true);

  const next = totp.totpCode(RFC_SECRET, nowMs + 30 * 1000);
  assert.equal(totp.verifyTotp(RFC_SECRET, next, { now: nowMs }), true);

  const twoBack = totp.totpCode(RFC_SECRET, nowMs - 60 * 1000);
  assert.equal(totp.verifyTotp(RFC_SECRET, twoBack, { now: nowMs }), false);

  const wrong = current === '000000' ? '111111' : '000000';
  assert.equal(totp.verifyTotp(RFC_SECRET, wrong, { now: nowMs }), false);
  assert.equal(totp.verifyTotp(RFC_SECRET, '12345', { now: nowMs }), false);
  assert.equal(totp.verifyTotp(RFC_SECRET, 'abcdef', { now: nowMs }), false);
  assert.equal(totp.verifyTotp(RFC_SECRET, 123456, { now: nowMs }), false);
  assert.equal(totp.verifyTotp('not base32!', current, { now: nowMs }), false);
});

test('generated secrets are base32 and otpauth URL carries issuer and secret', () => {
  const secret = totp.generateSecret();
  assert.match(secret, /^[A-Z2-7]{32}$/);
  assert.ok(totp.base32Decode(secret).length === 20);
  const url = totp.otpauthUrl(secret, 'asumi');
  assert.match(url, /^otpauth:\/\/totp\//);
  assert.ok(url.includes(`secret=${secret}`));
  assert.ok(url.includes('issuer=Napture+Extension+Shop'));
});

test('password hashing uses a salted scrypt hash and verifies', () => {
  const { salt, hash } = auth.hashPassword('correct-horse-battery');
  assert.equal(salt.length, 32);
  assert.equal(hash.length, 128);
  assert.notEqual(hash, 'correct-horse-battery');
  const account = { passwordSalt: salt, passwordHash: hash };
  assert.equal(auth.verifyPassword('correct-horse-battery', account), true);
  assert.equal(auth.verifyPassword('wrong-password-123', account), false);
  assert.equal(auth.verifyPassword('correct-horse-battery', {}), false);

  const again = auth.hashPassword('correct-horse-battery');
  assert.notEqual(again.hash, hash);
});

test('backup codes are stored as hashes and work exactly once', () => {
  const { account, backupCodesPlain } = auth.createAdminAccount({
    email: 'asumi@example.com',
    password: 'correct-horse-battery'
  });
  assert.equal(account.username, undefined);
  assert.equal(account.email, 'asumi@example.com');
  assert.equal(backupCodesPlain.length, 8);
  assert.equal(account.backupCodes.length, 8);
  assert.match(backupCodesPlain[0], /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  for (const entry of account.backupCodes) {
    assert.equal(typeof entry.hash, 'string');
    assert.ok(entry.hash.length === 128);
    assert.ok(!entry.hash.includes(backupCodesPlain[0].slice(0, 4)));
    assert.equal(entry.usedAt, null);
  }
  assert.ok(!JSON.stringify(account).includes(backupCodesPlain[0]));
  assert.equal(account.totpConfirmed, false);
  assert.match(account.totpSecret, /^[A-Z2-7]+$/);

  const code = backupCodesPlain[3];
  assert.equal(auth.consumeBackupCode(account, code, 1000), true);
  assert.equal(account.backupCodes[3].usedAt, 1000);

  // Same code a second time: refused.
  assert.equal(auth.consumeBackupCode(account, code, 2000), false);
  assert.equal(account.backupCodes[3].usedAt, 1000);

  // Case, spaces and missing dash are tolerated for a different unused code.
  const other = backupCodesPlain[5];
  assert.equal(auth.consumeBackupCode(account, ` ${other.replace('-', '').toLowerCase()} `, 3000), true);

  assert.equal(auth.consumeBackupCode(account, 'AAAA-AAAA', 4000), false);
  assert.equal(auth.consumeBackupCode(account, 'short', 4000), false);
});

test('recovery code is 20 digits in 5 groups of 4, stored hashed and works once', () => {
  const { account, recoveryCodePlain } = auth.createAdminAccount({
    email: 'asumi@example.com',
    password: 'correct-horse-battery'
  });
  assert.match(recoveryCodePlain, /^\d{4} \d{4} \d{4} \d{4} \d{4}$/);
  assert.equal(recoveryCodePlain.replace(/ /g, '').length, 20);
  assert.equal(account.recoveryCode.usedAt, null);
  assert.equal(account.recoveryCode.hash.length, 128);
  assert.ok(!JSON.stringify(account).includes(recoveryCodePlain));
  assert.ok(!JSON.stringify(account).includes(recoveryCodePlain.replace(/ /g, '')));

  // Spaces and dashes are ignored; a wrong length or digits fail.
  assert.equal(auth.normalizeRecoveryCode(recoveryCodePlain), recoveryCodePlain.replace(/ /g, ''));
  assert.equal(auth.normalizeRecoveryCode(recoveryCodePlain.replace(/ /g, '-')), recoveryCodePlain.replace(/ /g, ''));
  assert.equal(auth.normalizeRecoveryCode('1234'), null);
  assert.equal(auth.normalizeRecoveryCode('1234 5678 9012 3456 789a'), null);

  // verifyRecoveryCode checks without using the code up.
  assert.equal(auth.verifyRecoveryCode(account, recoveryCodePlain), true);
  assert.equal(auth.verifyRecoveryCode(account, '0000 0000 0000 0000 0000'), false);
  assert.equal(account.recoveryCode.usedAt, null);

  // consumeRecoveryCode marks it used; a second use fails.
  assert.equal(auth.consumeRecoveryCode(account, recoveryCodePlain, 1000), true);
  assert.equal(account.recoveryCode.usedAt, 1000);
  assert.equal(auth.hasActiveRecoveryCode(account), false);
  assert.equal(auth.consumeRecoveryCode(account, recoveryCodePlain, 2000), false);
  assert.equal(auth.verifyRecoveryCode(account, recoveryCodePlain), false);

  // Two generated codes are different and not sequential.
  const a = auth.generateRecoveryCode();
  const b = auth.generateRecoveryCode();
  assert.match(a, /^\d{4} \d{4} \d{4} \d{4} \d{4}$/);
  assert.notEqual(a, b);
});

test('setup token compare rejects empty and wrong tokens', () => {
  assert.equal(auth.setupTokenMatches('secret-token', 'secret-token'), true);
  assert.equal(auth.setupTokenMatches('secret-token', 'secret-tokem'), false);
  assert.equal(auth.setupTokenMatches('', ''), false);
  assert.equal(auth.setupTokenMatches('secret-token', ''), false);
  assert.equal(auth.setupTokenMatches('', 'secret-token'), false);
});

test('QR generator makes a square SVG code that grows with the text', () => {
  const small = qr.encodeQr('hello');
  assert.equal(small.version, 1);
  assert.equal(small.size, 21);
  assert.equal(small.modules.length, 21);
  assert.equal(small.modules[0].length, 21);

  // Finder pattern corners: top-left 7x7 dark border.
  assert.equal(small.modules[0][0], true);
  assert.equal(small.modules[0][6], true);
  assert.equal(small.modules[1][1], false);
  assert.equal(small.modules[3][3], true);

  const url = totp.otpauthUrl(totp.generateSecret(), 'asumi');
  const big = qr.encodeQr(url);
  assert.ok(big.version >= 5 && big.version <= qr.MAX_VERSION);
  assert.equal(big.size, big.version * 4 + 17);

  const svg = qr.qrSvg(url, { label: 'Authenticator QR code' });
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.ok(svg.includes('viewBox="0 0 '));
  assert.ok(svg.includes('role="img"'));
  assert.ok(svg.includes('<path d="M'));

  assert.throws(() => qr.encodeQr('x'.repeat(500)), /too long/);
});
