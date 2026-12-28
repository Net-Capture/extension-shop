'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const {
  makeExtensionZip,
  manifest,
  makeZip,
  pngBuffer,
  jpegBuffer,
  webpBuffer,
  gifBuffer,
  createClient,
  postForm,
  postMultipart,
  extractCsrf,
  extractSecret,
  extractBackupCodes,
  extractRecoveryCode,
  startServer,
  completeSetup,
  loginAdmin,
  signupDeveloper,
  withPublishCsrf,
  ADMIN
} = require('./helpers');
const { totpCode } = require('../lib/totp');

function validPublish(overrides = {}) {
  const zip = overrides.zip || makeExtensionZip();
  const fields = {
    name: 'Tab Notes',
    author: 'Asumi Chan',
    email: 'asumi@example.com',
    bio: 'Quick notes in every tab',
    description: 'A small extension that keeps notes in every browser tab you open.',
    category: 'Productivity',
    version: '1.2.0',
    rights: 'yes',
    website: '',
    ...(overrides.fields || {})
  };
  const files = overrides.files || [
    { field: 'zip', filename: 'tab-notes.zip', data: zip, contentType: 'application/zip' },
    { field: 'screenshots', filename: 'one.png', data: pngBuffer(), contentType: 'image/png' },
    { field: 'screenshots', filename: 'two.webp', data: webpBuffer(), contentType: 'image/webp' }
  ];
  return { fields, files, zip };
}

async function bootAdmin(ctx, options = {}) {
  const client = createClient(ctx.port);
  const setup = await completeSetup(client, { now: options.now });
  const login = await loginAdmin(client, {
    code: totpCode(setup.secret, options.now ? options.now() : Date.now())
  });
  assert.equal(login.res.status, 303);
  const csrf = extractCsrf(login.dashboard.text);
  return { client, setup, csrf };
}

function uploadsIn(dataDir) {
  return fs.readdirSync(path.join(dataDir, 'uploads')).sort();
}

// Parses every src/href value in the HTML with new URL, so tests can check
// exact hostnames instead of substring matches.
function attributeUrls(html, base = 'https://shop.napture.xyz') {
  const urls = [];
  const pattern = /\b(?:src|href)\s*=\s*"([^"]*)"/gi;
  let match;
  while ((match = pattern.exec(html)) !== null) {
    urls.push(new URL(match[1], base));
  }
  return urls;
}

function tagAttributeUrls(html, tag, attribute, base = 'https://shop.napture.xyz') {
  const urls = [];
  const pattern = new RegExp(`<${tag}\\b[^>]*\\b${attribute}\\s*=\\s*"([^"]*)"`, 'gi');
  let match;
  while ((match = pattern.exec(html)) !== null) {
    urls.push(new URL(match[1], base));
  }
  return urls;
}

test('public pages, static assets, robots.txt and admin noindex headers', async () => {
  const ctx = await startServer();
  const client = createClient(ctx.port);
  try {
    const home = await client.req({ path: '/' });
    assert.equal(home.status, 200);
    assert.ok(home.text.includes("Today's extensions"));
    assert.ok(home.text.includes('Publish your extension'));
    assert.ok(home.text.includes('Napture Extension Shop'));
    assert.ok(home.text.includes('Napture is built for you to be silly on the internet, Fast.'));
    assert.ok(home.text.includes('Cookie settings'));
    assert.ok(home.text.includes('/design-system.css'));
    assert.ok(home.text.includes('/footer.js'));
    // No external font, script, stylesheet or Turnstile requests on public
    // pages by default. Check exact hostnames from parsed URLs.
    const pageOrigin = 'https://shop.napture.xyz';
    const pageUrls = attributeUrls(home.text, pageOrigin);
    assert.equal(pageUrls.filter((url) => url.hostname === 'fonts.googleapis.com').length, 0);
    assert.equal(pageUrls.filter((url) => url.hostname === 'challenges.cloudflare.com').length, 0);
    for (const url of tagAttributeUrls(home.text, 'script', 'src', pageOrigin)) {
      assert.equal(url.origin, pageOrigin, `script must be local, got ${url.href}`);
    }
    for (const url of tagAttributeUrls(home.text, 'link', 'href', pageOrigin)) {
      assert.equal(url.origin, pageOrigin, `link must be local, got ${url.href}`);
    }
    assert.match(home.headers['content-security-policy'], /default-src 'self'/);
    assert.match(home.headers['content-security-policy'], /frame-ancestors 'none'/);

    const browse = await client.req({ path: '/extensions' });
    assert.equal(browse.status, 200);
    assert.ok(browse.text.includes('All extensions'));
    assert.ok(browse.text.includes('No extensions found'));

    const publish = await client.req({ path: '/publish' });
    assert.equal(publish.status, 200);
    assert.ok(publish.text.includes('Publish your extension'));
    assert.ok(publish.text.includes('developer account'));
    assert.ok(publish.text.includes('href="/developer/login"'));
    assert.ok(publish.text.includes('href="/developer/signup"'));

    const robots = await client.req({ path: '/robots.txt' });
    assert.equal(robots.status, 200);
    assert.ok(robots.text.includes('Disallow: /admin'));
    assert.ok(robots.text.includes('Disallow: /admin/'));
    assert.ok(robots.text.includes('Disallow: /developer'));
    assert.ok(robots.text.includes('Disallow: /developer/'));

    const admin = await client.req({ path: '/admin' });
    assert.equal(admin.status, 303);
    assert.equal(admin.headers.location, '/admin/setup');
    assert.match(admin.headers['x-robots-tag'], /noindex/);

    const setup = await client.req({ path: '/admin/setup' });
    assert.equal(setup.status, 200);
    assert.match(setup.headers['x-robots-tag'], /noindex/);
    assert.ok(setup.text.includes('name="robots" content="noindex, nofollow"'));

    const css = await client.req({ path: '/styles.css' });
    assert.equal(css.status, 200);
    assert.match(css.headers['content-type'], /text\/css/);
    const design = await client.req({ path: '/design-system.css' });
    assert.equal(design.status, 200);

    // Favicon: every page links the icon set from the shared layout, and the
    // files are served with the right image types.
    for (const page of [home, browse, publish, setup]) {
      assert.ok(page.text.includes('<link rel="icon" href="/favicon.ico" sizes="any">'));
      for (const size of [48, 96, 192, 512]) {
        assert.ok(page.text.includes(`<link rel="icon" type="image/png" sizes="${size}x${size}" href="/assets/favicon-${size}x${size}.png">`));
      }
      assert.ok(page.text.includes('<link rel="apple-touch-icon" href="/apple-touch-icon.png">'));
      assert.ok(page.text.includes('<link rel="manifest" href="/site.webmanifest">'));
    }
    const ico = await client.req({ path: '/favicon.ico' });
    assert.equal(ico.status, 200);
    assert.match(ico.headers['content-type'], /^image\/x-icon\b/);
    assert.ok(ico.buffer.length > 0);
    assert.deepEqual([...ico.buffer.subarray(0, 4)], [0, 0, 1, 0]);
    const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    for (const iconPath of [
      '/assets/favicon-48x48.png',
      '/assets/favicon-96x96.png',
      '/assets/favicon-192x192.png',
      '/assets/favicon-512x512.png',
      '/apple-touch-icon.png'
    ]) {
      const icon = await client.req({ path: iconPath });
      assert.equal(icon.status, 200, `${iconPath} must be served`);
      assert.match(icon.headers['content-type'], /^image\/png\b/);
      assert.ok(icon.buffer.subarray(0, 8).equals(pngSignature), `${iconPath} must be a PNG`);
    }
    const manifestRes = await client.req({ path: '/site.webmanifest' });
    assert.equal(manifestRes.status, 200);
    assert.match(manifestRes.headers['content-type'], /^application\/manifest\+json\b/);
    assert.ok(Array.isArray(manifestRes.json.icons) && manifestRes.json.icons.length >= 2);
    for (const icon of manifestRes.json.icons) {
      const iconPath = `/${String(icon.src).replace(/^\/+/, '')}`;
      const iconRes = await client.req({ path: iconPath });
      assert.equal(iconRes.status, 200, `${iconPath} from the manifest must be served`);
      assert.match(iconRes.headers['content-type'], /^image\/png\b/);
    }

    const health = await client.req({ path: '/healthz' });
    assert.deepEqual(health.json, { ok: true });

    // The data store and uploads are never reachable as static files.
    for (const hidden of ['/shop.json', '/uploads/x.zip', '/data/shop.json']) {
      const res = await client.req({ path: hidden });
      assert.equal(res.status, 404, `${hidden} must not be served`);
    }
    const missing = await client.req({ path: '/extensions/does-not-exist' });
    assert.equal(missing.status, 404);
  } finally {
    await ctx.close();
  }
});

test('setup wizard needs SETUP_TOKEN, shows a local QR, confirms TOTP and shows backup codes once', async () => {
  const clock = { t: Date.parse('2026-12-27T12:00:00Z') };
  const ctx = await startServer({ now: () => clock.t });
  const client = createClient(ctx.port);
  try {
    const page = await client.req({ path: '/admin/setup' });
    assert.equal(page.status, 200);
    const csrf = extractCsrf(page.text);
    // Setup asks for the token, email and password only. No username field.
    assert.ok(page.text.includes('name="email"'));
    assert.ok(!page.text.includes('name="username"'));
    assert.ok(!page.text.includes('Username'));
    assert.ok(page.text.includes('autocomplete="username"'));
    const base = {
      _csrf: csrf,
      stage: 'account',
      email: ADMIN.email,
      password: ADMIN.password,
      confirmPassword: ADMIN.password
    };

    // Wrong token.
    const wrong = await postForm(client, '/admin/setup', { ...base, setupToken: 'wrong-token' });
    assert.equal(wrong.status, 403);
    assert.ok(wrong.text.includes('The setup token is not correct'));
    assert.equal(ctx.store.data.admin, null);

    // Missing token.
    const missing = await postForm(client, '/admin/setup', { ...base, setupToken: '' });
    assert.equal(missing.status, 403);
    assert.equal(ctx.store.data.admin, null);

    // Short password is refused.
    const short = await postForm(client, '/admin/setup', {
      ...base,
      setupToken: 'test-setup-token',
      password: 'short',
      confirmPassword: 'short'
    });
    assert.equal(short.status, 400);
    assert.equal(ctx.store.data.admin, null);

    // Correct token creates the account (still unconfirmed).
    const created = await postForm(client, '/admin/setup', { ...base, setupToken: 'test-setup-token' });
    assert.equal(created.status, 303);
    assert.equal(created.headers.location, '/admin/setup');
    const admin = ctx.store.data.admin;
    assert.ok(admin);
    assert.equal(admin.email, ADMIN.email);
    assert.equal(admin.username, undefined);
    assert.equal(admin.totpConfirmed, false);
    assert.notEqual(admin.passwordHash, ADMIN.password);
    assert.ok(!admin.passwordHash.includes(ADMIN.password));
    assert.equal(admin.backupCodes.length, 8);
    assert.ok(admin.recoveryCode && admin.recoveryCode.hash);
    assert.equal(admin.recoveryCode.usedAt, null);

    // Step 2 shows the secret and an inline SVG QR code (no external request).
    const step2 = await client.req({ path: '/admin/setup' });
    assert.equal(step2.status, 200);
    assert.ok(step2.text.includes('Add the authenticator'));
    assert.ok(step2.text.includes('<svg xmlns="http://www.w3.org/2000/svg"'));
    assert.ok(step2.text.includes('class="qr-box"'));
    const secret = extractSecret(step2.text);
    assert.equal(secret, admin.totpSecret);

    // Wrong 6 digit code does not confirm the account.
    const goodCode = totpCode(secret, clock.t);
    const wrongCode = goodCode === '000000' ? '111111' : '000000';
    const bad = await postForm(client, '/admin/setup', { _csrf: csrf, stage: 'confirm', totpCode: wrongCode });
    assert.equal(bad.status, 400);
    assert.equal(ctx.store.data.admin.totpConfirmed, false);

    const confirmed = await postForm(client, '/admin/setup', { _csrf: csrf, stage: 'confirm', totpCode: goodCode });
    assert.equal(confirmed.status, 200);
    const codes = extractBackupCodes(confirmed.text);
    assert.equal(codes.length, 8);
    assert.equal(new Set(codes).size, 8);
    assert.ok(confirmed.text.includes('shown once'));
    // The 20 digit recovery code is shown once next to the backup codes.
    const recoveryCode = extractRecoveryCode(confirmed.text);
    assert.match(recoveryCode, /^\d{4} \d{4} \d{4} \d{4} \d{4}$/);
    assert.ok(confirmed.text.includes('Recovery code'));
    assert.ok(confirmed.text.includes('/admin/recover'));
    assert.equal(ctx.store.data.admin.totpConfirmed, true);
    assert.ok(ctx.store.data.admin.backupCodes.every((entry) => entry.usedAt === null));
    assert.ok(!JSON.stringify(ctx.store.data.admin).includes(codes[0]));
    assert.ok(!JSON.stringify(ctx.store.data.admin).includes(recoveryCode));
    assert.ok(!JSON.stringify(ctx.store.data.admin).includes(recoveryCode.replace(/ /g, '')));
    assert.equal(ctx.store.data.admin.recoveryCode.usedAt, null);

    // The secret and codes are gone from the setup page now.
    const after = await client.req({ path: '/admin/setup' });
    assert.equal(after.status, 303);
    assert.equal(after.headers.location, '/admin/login');
    const again = await postForm(client, '/admin/setup', { ...base, setupToken: 'test-setup-token' });
    assert.equal(again.status, 303);
    assert.equal(again.headers.location, '/admin/login');
    assert.ok(!again.text.includes(codes[0]));
    assert.ok(!again.text.includes(recoveryCode));
  } finally {
    await ctx.close();
  }
});

test('setup is disabled when SETUP_TOKEN is not set', async () => {
  const ctx = await startServer({ env: { SETUP_TOKEN: '' } });
  const client = createClient(ctx.port);
  try {
    const page = await client.req({ path: '/admin/setup' });
    assert.equal(page.status, 200);
    assert.ok(page.text.includes('SETUP_TOKEN is not set'));
    const csrf = extractCsrf(page.text);
    const res = await postForm(client, '/admin/setup', {
      _csrf: csrf,
      stage: 'account',
      setupToken: '',
      email: ADMIN.email,
      password: ADMIN.password,
      confirmPassword: ADMIN.password
    });
    assert.equal(res.status, 400);
    assert.equal(ctx.store.data.admin, null);
  } finally {
    await ctx.close();
  }
});

test('login needs every field, sets a strict session cookie, rotates it and logs out', async () => {
  const clock = { t: Date.parse('2026-12-27T12:00:00Z') };
  const ctx = await startServer({ now: () => clock.t });
  const client = createClient(ctx.port);
  try {
    const setup = await completeSetup(client, { now: () => clock.t });
    const oldCookie = client.cookie;
    assert.ok(oldCookie.startsWith('es_session='));

    const loginPage = await client.req({ path: '/admin/login' });
    assert.equal(loginPage.status, 200);
    // One form, no username, proper autocomplete attributes for password managers.
    assert.ok(!loginPage.text.includes('name="username"'));
    assert.ok(!loginPage.text.includes('Username'));
    assert.equal((loginPage.text.match(/<form /g) || []).length, 1);
    assert.match(loginPage.text, /<input[^>]*id="email"[^>]*name="email"[^>]*type="email"[^>]*autocomplete="username"/);
    assert.match(loginPage.text, /<input[^>]*id="password"[^>]*name="password"[^>]*type="password"[^>]*autocomplete="current-password"/);
    assert.match(loginPage.text, /<input[^>]*id="code"[^>]*name="code"[^>]*autocomplete="one-time-code"/);
    assert.ok(!/action="\/admin\/login"[^>]*autocomplete="off"/.test(loginPage.text));
    assert.ok(loginPage.text.includes('href="/admin/recover"'));
    assert.ok(loginPage.text.includes('Lost access?'));
    const csrf = extractCsrf(loginPage.text);
    const code = totpCode(setup.secret, clock.t);

    const missing = await postForm(client, '/admin/login', {
      _csrf: csrf,
      email: ADMIN.email,
      password: ADMIN.password,
      code: ''
    });
    assert.equal(missing.status, 400);

    const badPassword = await postForm(client, '/admin/login', {
      _csrf: csrf,
      email: ADMIN.email,
      password: 'not-the-password',
      code
    });
    assert.equal(badPassword.status, 401);
    assert.ok(badPassword.text.includes('is not correct'));

    const badEmail = await postForm(client, '/admin/login', {
      _csrf: csrf,
      email: 'someone@example.com',
      password: ADMIN.password,
      code
    });
    assert.equal(badEmail.status, 401);

    const ok = await postForm(client, '/admin/login', {
      _csrf: csrf,
      email: ADMIN.email,
      password: ADMIN.password,
      code
    });
    assert.equal(ok.status, 303);
    assert.equal(ok.headers.location, '/admin');
    const setCookie = String(ok.headers['set-cookie']);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /Secure/);
    assert.match(setCookie, /SameSite=Strict/);
    assert.match(setCookie, /Path=\/admin/);
    assert.notEqual(client.cookie, oldCookie, 'session id must be regenerated on login');

    // Old session id no longer works.
    const stale = createClient(ctx.port);
    stale.cookie = oldCookie;
    const staleRes = await stale.req({ path: '/admin' });
    assert.equal(staleRes.status, 303);
    assert.equal(staleRes.headers.location, '/admin/login');

    const dashboard = await client.req({ path: '/admin' });
    assert.equal(dashboard.status, 200);
    assert.ok(dashboard.text.includes('Shop dashboard'));
    assert.match(dashboard.headers['x-robots-tag'], /noindex/);
    const dashCsrf = extractCsrf(dashboard.text);

    // Logout without a CSRF token is refused.
    const noCsrf = await postForm(client, '/admin/logout', {});
    assert.equal(noCsrf.status, 403);
    const stillIn = await client.req({ path: '/admin' });
    assert.equal(stillIn.status, 200);

    const logout = await postForm(client, '/admin/logout', { _csrf: dashCsrf });
    assert.equal(logout.status, 303);
    assert.equal(logout.headers.location, '/admin/login');
    const after = await client.req({ path: '/admin' });
    assert.equal(after.status, 303);
    assert.equal(after.headers.location, '/admin/login');
  } finally {
    await ctx.close();
  }
});

test('login POST and admin POSTs without a valid CSRF token get 403', async () => {
  const ctx = await startServer();
  const client = createClient(ctx.port);
  try {
    const setup = await completeSetup(client, {});
    const page = await client.req({ path: '/admin/login' });
    const csrf = extractCsrf(page.text);
    const code = totpCode(setup.secret, Date.now());

    const noToken = await postForm(client, '/admin/login', {
      email: ADMIN.email,
      password: ADMIN.password,
      code
    });
    assert.equal(noToken.status, 403);

    const wrongToken = await postForm(client, '/admin/login', {
      _csrf: 'f'.repeat(64),
      email: ADMIN.email,
      password: ADMIN.password,
      code
    });
    assert.equal(wrongToken.status, 403);

    const login = await postForm(client, '/admin/login', { _csrf: csrf, email: ADMIN.email, password: ADMIN.password, code });
    assert.equal(login.status, 303);
    const dashboard = await client.req({ path: '/admin' });
    assert.equal(dashboard.status, 200);

    // Manual publish without a token must not create anything.
    const payload = validPublish();
    const mp = await postMultipart(client, '/admin/published/new', {
      fields: { ...payload.fields, _csrf: '0'.repeat(64) },
      files: payload.files
    });
    assert.equal(mp.status, 403);
    assert.equal(ctx.store.data.extensions.length, 0);
    assert.equal(ctx.store.data.submissions.length, 0);
  } finally {
    await ctx.close();
  }
});

test('a backup code works in place of TOTP and is used up', async () => {
  const clock = { t: Date.parse('2026-12-27T12:00:00Z') };
  const ctx = await startServer({ now: () => clock.t });
  const client = createClient(ctx.port);
  try {
    const setup = await completeSetup(client, { now: () => clock.t });
    assert.equal(setup.codes.length, 8);
    const first = setup.codes[0];
    const second = setup.codes[1];

    const loginA = await loginAdmin(client, { code: first });
    assert.equal(loginA.res.status, 303);
    assert.ok(ctx.store.data.admin.backupCodes[0].usedAt);

    // Log out.
    let csrf = extractCsrf(loginA.dashboard.text);
    const logout = await postForm(client, '/admin/logout', { _csrf: csrf });
    assert.equal(logout.status, 303);

    // Reusing the same code fails.
    const reuse = await loginAdmin(client, { code: first });
    assert.equal(reuse.res.status, 401);

    // The second code still works.
    const loginB = await loginAdmin(client, { code: second });
    assert.equal(loginB.res.status, 303);
    assert.ok(ctx.store.data.admin.backupCodes[1].usedAt);

    // TOTP still works after backup codes.
    csrf = extractCsrf(loginB.dashboard.text);
    await postForm(client, '/admin/logout', { _csrf: csrf });
    const loginC = await loginAdmin(client, { code: totpCode(setup.secret, clock.t) });
    assert.equal(loginC.res.status, 303);
  } finally {
    await ctx.close();
  }
});

test('repeated login failures lock the account, and the lockout expires', async () => {
  const clock = { t: Date.parse('2026-12-27T12:00:00Z') };
  const ctx = await startServer({ now: () => clock.t, env: { ADMIN_MAX_FAILURES: '3', ADMIN_LOCKOUT_MS: '60000' } });
  const client = createClient(ctx.port);
  try {
    const setup = await completeSetup(client, { now: () => clock.t });
    const page = await client.req({ path: '/admin/login' });
    const csrf = extractCsrf(page.text);
    const code = totpCode(setup.secret, clock.t);
    const attempt = (password, codeValue) => postForm(client, '/admin/login', {
      _csrf: csrf,
      email: ADMIN.email,
      password,
      code: codeValue
    });

    for (let i = 0; i < 3; i++) {
      const res = await attempt('wrong-password-here', code);
      assert.equal(res.status, 401);
    }
    // Correct details while locked out are still refused.
    const locked = await attempt(ADMIN.password, code);
    assert.equal(locked.status, 429);
    assert.ok(locked.headers['retry-after']);
    assert.ok(locked.text.includes('Too many failed attempts'));

    // After the lockout time passes a correct login works.
    clock.t += 61 * 1000;
    const freshPage = await client.req({ path: '/admin/login' });
    const freshCsrf = extractCsrf(freshPage.text);
    const success = await postForm(client, '/admin/login', {
      _csrf: freshCsrf,
      email: ADMIN.email,
      password: ADMIN.password,
      code: totpCode(setup.secret, clock.t)
    });
    assert.equal(success.status, 303);
  } finally {
    await ctx.close();
  }
});

test('login is rate limited per IP', async () => {
  const clock = { t: Date.parse('2026-12-27T12:00:00Z') };
  const ctx = await startServer({
    now: () => clock.t,
    env: { LOGIN_RATE_MAX: '2', LOGIN_RATE_WINDOW_MS: '60000', ADMIN_MAX_FAILURES: '10' }
  });
  const client = createClient(ctx.port);
  try {
    const setup = await completeSetup(client, { now: () => clock.t });
    const page = await client.req({ path: '/admin/login' });
    const csrf = extractCsrf(page.text);
    const post = (password) => postForm(client, '/admin/login', {
      _csrf: csrf,
      email: ADMIN.email,
      password,
      code: totpCode(setup.secret, clock.t)
    });
    assert.equal((await post('wrong-password-here')).status, 401);
    assert.equal((await post('wrong-password-here')).status, 401);
    const limited = await post(ADMIN.password);
    assert.equal(limited.status, 429);
    assert.ok(limited.headers['retry-after']);
  } finally {
    await ctx.close();
  }
});

test('publish, approve, public pages, zip download counting and dashboard stats', async () => {
  const clock = { t: Date.parse('2026-12-27T12:00:00Z') };
  const ctx = await startServer({ now: () => clock.t });
  const { client, setup, csrf } = await bootAdmin(ctx, { now: () => clock.t });
  try {
    const signup = await signupDeveloper(client);
    const payload = await withPublishCsrf(client, validPublish({
      fields: { githubUrl: 'https://github.com/asumi/tab-notes/', license: 'MIT' }
    }));
    const submit = await postMultipart(client, '/publish', payload);
    assert.equal(submit.status, 200);
    assert.ok(submit.text.includes('Extension submitted'));
    assert.equal(ctx.store.data.submissions.length, 1);
    const sub = ctx.store.data.submissions[0];
    assert.equal(sub.status, 'pending');
    assert.equal(sub.data.name, 'Tab Notes');
    assert.equal(sub.data.email, 'asumi@example.com');
    assert.equal(sub.data.githubUrl, 'https://github.com/asumi/tab-notes');
    assert.equal(sub.data.license, 'MIT');
    assert.equal(sub.data.size, payload.zip.length);
    assert.equal(sub.data.screenshots.length, 2);
    assert.ok(fs.existsSync(path.join(ctx.dataDir, 'uploads', sub.data.zipFile)));
    assert.equal(ctx.store.data.extensions.length, 0);
    assert.equal(sub.developerId, ctx.store.data.developers[0].id);
    assert.equal(signup.res.status, 200);
    assert.ok(signup.authId);

    // Nothing published yet: the home page uses "Today's extensions".
    const homeBefore = await client.req({ path: '/' });
    assert.ok(homeBefore.text.includes("Today's extensions"));
    assert.ok(!homeBefore.text.includes("Today's most downloaded"));
    assert.ok(!homeBefore.text.includes('Tab Notes'));

    // Approve needs CSRF.
    const approvePath = `/admin/submissions/${sub.id}/approve`;
    const noCsrf = await postForm(client, approvePath, {});
    assert.equal(noCsrf.status, 403);
    assert.equal(ctx.store.data.submissions[0].status, 'pending');

    const approved = await postForm(client, approvePath, { _csrf: csrf });
    assert.equal(approved.status, 303);
    assert.equal(ctx.store.data.submissions[0].status, 'approved');
    assert.equal(ctx.store.data.extensions.length, 1);
    const ext = ctx.store.data.extensions[0];
    assert.equal(ext.slug, 'tab-notes');
    assert.equal(ext.status, 'published');
    assert.equal(ext.ownerId, ctx.store.data.developers[0].id);
    assert.equal(ext.category, 'Productivity');
    assert.equal(ext.version, '1.2.0');
    assert.equal(ext.githubUrl, 'https://github.com/asumi/tab-notes');
    assert.equal(ext.license, 'MIT');

    // Browse and search.
    const browse = await client.req({ path: '/extensions' });
    assert.equal(browse.status, 200);
    assert.ok(browse.text.includes('href="/extensions/tab-notes"'));
    assert.ok(browse.text.includes('Tab Notes'));
    assert.ok(browse.text.includes('Asumi Chan'));
    const searchHit = await client.req({ path: '/extensions?q=notes' });
    assert.ok(searchHit.text.includes('href="/extensions/tab-notes"'));
    const searchMiss = await client.req({ path: '/extensions?q=zzzzzz' });
    assert.ok(!searchMiss.text.includes('href="/extensions/tab-notes"'));
    assert.ok(searchMiss.text.includes('No extensions found'));
    const categoryMiss = await client.req({ path: '/extensions?category=Media' });
    assert.ok(!categoryMiss.text.includes('href="/extensions/tab-notes"'));
    const categoryHit = await client.req({ path: '/extensions?category=' + encodeURIComponent('Productivity') });
    assert.ok(categoryHit.text.includes('href="/extensions/tab-notes"'));

    // Extension page.
    const detail = await client.req({ path: '/extensions/tab-notes' });
    assert.equal(detail.status, 200);
    assert.ok(detail.text.includes('Tab Notes'));
    assert.ok(detail.text.includes('Asumi Chan'));
    assert.ok(detail.text.includes('1.2.0'));
    assert.ok(detail.text.includes('Quick notes in every tab'));
    assert.ok(detail.text.includes('A small extension that keeps notes in every browser tab you open.'));
    assert.ok(detail.text.includes('Productivity'));
    assert.ok(detail.text.includes('MIT'));
    assert.ok(detail.text.includes('href="https://github.com/asumi/tab-notes"'));
    assert.ok(detail.text.includes('The install button works in Napture.'));
    assert.ok(detail.text.includes(`href="https://shop.napture.xyz/extensions/tab-notes/install"`));
    assert.ok(detail.text.includes('href="/api/extensions/tab-notes/zip"'));
    assert.ok(detail.text.includes(`/media/${ext.screenshots[0].file}`));
    assert.ok(detail.text.includes(`/media/${ext.screenshots[1].file}`));
    assert.ok(!detail.text.includes('asumi@example.com'), 'contact email must stay private');
    const shotTwo = await client.req({ path: '/extensions/tab-notes?shot=1' });
    assert.ok(shotTwo.text.includes('screenshot 2'));
    // Gallery switches screenshots on the page without a full reload.
    assert.ok(detail.text.includes('/gallery.js'));
    assert.ok(detail.text.includes('/shop-install.js'));
    assert.ok(detail.text.includes('data-install-button'));
    assert.ok(detail.text.includes('data-install-slug="tab-notes"'));
    assert.ok(detail.text.includes('data-gallery-main'));
    assert.ok(detail.text.includes('data-gallery-prev'));
    assert.ok(detail.text.includes('data-gallery-next'));
    assert.ok(detail.text.includes('data-gallery-thumb="1"'));
    assert.ok(detail.text.includes(`href="/extensions/tab-notes?shot=1#gallery"`));
    const shotTwoMain = /<img src="([^"]+)"[^>]*data-gallery-main/.exec(shotTwo.text);
    assert.ok(shotTwoMain && shotTwoMain[1].includes(ext.screenshots[1].file));

    // Install page for non-Napture browsers (after accepting the privacy policy).
    const install = await client.req({ path: '/extensions/tab-notes/install', headers: { Cookie: 'shop_policy=1' } });
    assert.equal(install.status, 200);
    assert.ok(install.text.includes('This installs in Napture'));
    assert.ok(install.text.includes('href="https://napture.xyz"'));
    assert.ok(install.text.includes('Download .zip'));
    assert.ok(install.text.includes('href="/api/extensions/tab-notes/zip"'));

    // Unknown slugs give 404.
    assert.equal((await client.req({ path: '/extensions/nope' })).status, 404);
    assert.equal((await client.req({ path: '/extensions/nope/install' })).status, 404);
    assert.equal((await client.req({ path: '/api/extensions/nope/zip' })).status, 404);

    // Version API for Napture's update check: latest version, no download.
    const versionBefore = ctx.store.data.extensions[0].downloads.total;
    const versionRes = await client.req({ path: '/api/extensions/tab-notes/version' });
    assert.equal(versionRes.status, 200);
    assert.deepEqual(versionRes.json, { ok: true, slug: 'tab-notes', version: '1.2.0' });
    assert.equal(ctx.store.data.extensions[0].downloads.total, versionBefore);
    assert.equal((await client.req({ path: '/api/extensions/nope/version' })).status, 404);
    assert.equal((await client.req({ method: 'POST', path: '/api/extensions/tab-notes/version' })).status, 405);

    // Zip download: headers, bytes and counting.
    const download = await client.req({ path: '/api/extensions/tab-notes/zip' });
    assert.equal(download.status, 200);
    assert.equal(download.headers['content-type'], 'application/zip');
    assert.match(download.headers['content-disposition'], /^attachment; filename="tab-notes-1\.2\.0\.zip"$/);
    assert.deepEqual(download.buffer, payload.zip);
    assert.equal(ctx.store.data.extensions[0].downloads.total, 1);
    assert.equal(ctx.store.data.extensions[0].downloads.daily['2026-12-27'], 1);
    assert.equal(ctx.store.data.downloads.total, 1);
    assert.equal(ctx.store.data.downloads.daily['2026-12-27'], 1);

    // HEAD returns headers but does not count.
    const head = await client.req({ method: 'HEAD', path: '/api/extensions/tab-notes/zip' });
    assert.equal(head.status, 200);
    assert.equal(ctx.store.data.extensions[0].downloads.total, 1);

    const download2 = await client.req({ path: '/api/extensions/tab-notes/zip' });
    assert.equal(download2.status, 200);
    assert.equal(ctx.store.data.extensions[0].downloads.total, 2);
    assert.equal(ctx.store.data.downloads.total, 2);
    assert.equal(ctx.store.data.downloads.daily['2026-12-27'], 2);

    // Home now shows "Today's most downloaded".
    const homeAfter = await client.req({ path: '/' });
    assert.ok(homeAfter.text.includes("Today's most downloaded"));
    assert.ok(homeAfter.text.includes('Tab Notes'));

    // Dashboard stats and chart.
    const dashboard = await client.req({ path: '/admin' });
    assert.equal(dashboard.status, 200);
    assert.ok(dashboard.text.includes('Shop dashboard'));
    assert.ok(dashboard.text.includes('Downloads per day'));
    assert.ok(dashboard.text.includes('<svg'));
    assert.ok(dashboard.text.includes('Tab Notes'));
    assert.ok(dashboard.text.includes('class="chart-bar"'));
    const stats = ctx.store.stats(clock.t);
    assert.equal(stats.publishedCount, 1);
    assert.equal(stats.totalDownloads, 2);
    assert.equal(stats.downloadsToday, 2);
    assert.equal(stats.downloadsLast7Days, 2);
    assert.equal(stats.pendingSubmissions, 0);
    assert.equal(stats.top[0].slug, 'tab-notes');

    // Screenshot is served from the data directory through /media.
    const media = await client.req({ path: `/media/${ext.screenshots[0].file}` });
    assert.equal(media.status, 200);
    assert.equal(media.headers['content-type'], 'image/png');
    assert.deepEqual(media.buffer, pngBuffer());
    // Zip files cannot be requested through /media.
    assert.equal((await client.req({ path: `/media/${ext.zipFile}` })).status, 404);
    assert.equal((await client.req({ path: '/media/../shop.json' })).status, 404);

    // Reject a second submission with a note; it stays listed.
    const payload2 = await withPublishCsrf(client, validPublish({ fields: { name: 'Spammy Tool', version: '0.1.0' } }));
    const submit2 = await postMultipart(client, '/publish', payload2);
    assert.equal(submit2.status, 200);
    const sub2 = ctx.store.data.submissions[1];
    assert.equal(sub2.status, 'pending');
    const rejectNoCsrf = await postForm(client, `/admin/submissions/${sub2.id}/reject`, { note: 'no' });
    assert.equal(rejectNoCsrf.status, 403);
    const rejected = await postForm(client, `/admin/submissions/${sub2.id}/reject`, {
      _csrf: csrf,
      note: 'Does not meet the shop rules.'
    });
    assert.equal(rejected.status, 303);
    assert.equal(ctx.store.data.submissions[1].status, 'rejected');
    assert.equal(ctx.store.data.submissions[1].note, 'Does not meet the shop rules.');
    const inbox = await client.req({ path: '/admin/submissions' });
    assert.equal(inbox.status, 200);
    assert.ok(inbox.text.includes('Spammy Tool'));
    assert.ok(inbox.text.includes('rejected'));
    const rejectedDetail = await client.req({ path: `/admin/submissions/${sub2.id}` });
    assert.ok(rejectedDetail.text.includes('Does not meet the shop rules.'));
    // The rejected submission's zip can be downloaded by the admin.
    const adminZip = await client.req({ path: `/admin/submissions/${sub2.id}/zip` });
    assert.equal(adminZip.status, 200);
    assert.equal(adminZip.headers['content-type'], 'application/zip');
    assert.deepEqual(adminZip.buffer, payload2.zip);

    // Pending count on the dashboard reflects a new pending submission.
    const payload3 = await withPublishCsrf(client, validPublish({ fields: { name: 'Pending One', version: '0.2.0' } }));
    await postMultipart(client, '/publish', payload3);
    const dash2 = await client.req({ path: '/admin' });
    assert.ok(dash2.text.includes('Pending submissions'));
    assert.equal(ctx.store.stats(clock.t).pendingSubmissions, 1);
  } finally {
    await ctx.close();
  }
});

test('publish rejects spam, bad uploads, missing rights and too many screenshots', async () => {
  const ctx = await startServer();
  const client = createClient(ctx.port);
  try {
    await signupDeveloper(client);
    const publishPost = (payload) => withPublishCsrf(client, payload).then((p) => postMultipart(client, '/publish', p));
    // Honeypot filled.
    const honey = await publishPost(validPublish({ fields: { website: 'http://spam.example' } }));
    assert.equal(honey.status, 400);
    assert.equal(ctx.store.data.submissions.length, 0);

    // Manifest V2 zip.
    const v2Payload = validPublish({ zip: makeExtensionZip({ manifest: manifest({ manifest_version: 2 }) }) });
    const v2 = await publishPost(v2Payload);
    assert.equal(v2.status, 400);
    assert.ok(v2.text.includes('Manifest V3'));
    assert.equal(ctx.store.data.submissions.length, 0);

    // Zip without a manifest at the root.
    const noManifest = validPublish({
      zip: makeZip([{ name: 'a/b/manifest.json', data: manifest() }])
    });
    const missing = await publishPost(noManifest);
    assert.equal(missing.status, 400);
    assert.ok(missing.text.includes('manifest.json was not found'));
    assert.equal(ctx.store.data.submissions.length, 0);

    // A GIF renamed to .png is still refused (magic bytes).
    const gifPayload = validPublish({
      files: [
        { field: 'zip', filename: 'ext.zip', data: makeExtensionZip(), contentType: 'application/zip' },
        { field: 'screenshots', filename: 'sneaky.png', data: gifBuffer(), contentType: 'image/png' }
      ]
    });
    const gif = await publishPost(gifPayload);
    assert.equal(gif.status, 400);
    assert.ok(gif.text.includes('PNG, JPG or WebP'));
    assert.equal(ctx.store.data.submissions.length, 0);

    // Too many screenshots.
    const manyShots = Array.from({ length: 6 }, (_, i) => ({
      field: 'screenshots',
      filename: `${i}.png`,
      data: pngBuffer(),
      contentType: 'image/png'
    }));
    const tooMany = await publishPost(validPublish({
      files: [{ field: 'zip', filename: 'ext.zip', data: makeExtensionZip(), contentType: 'application/zip' }, ...manyShots]
    }));
    assert.equal(tooMany.status, 400);
    assert.ok(tooMany.text.includes('up to 5 screenshots'));

    // Rights checkbox missing.
    const noRights = await publishPost(validPublish({ fields: { rights: '' } }));
    assert.equal(noRights.status, 400);
    assert.ok(noRights.text.includes('right to distribute'));

    // Unknown category and bad email.
    const badCategory = await publishPost(validPublish({ fields: { category: 'Not A Category' } }));
    assert.equal(badCategory.status, 400);
    assert.ok(badCategory.text.includes('Choose a category'));
    const badEmail = await publishPost(validPublish({ fields: { email: 'not-an-email' } }));
    assert.equal(badEmail.status, 400);
    assert.ok(badEmail.text.includes('valid email'));

    // Bad GitHub URL and unknown license.
    const badGithub = await publishPost(validPublish({ fields: { githubUrl: 'https://example.com/repo' } }));
    assert.equal(badGithub.status, 400);
    assert.ok(badGithub.text.includes('GitHub repository URL'));
    const badLicense = await publishPost(validPublish({ fields: { license: 'Not-A-License' } }));
    assert.equal(badLicense.status, 400);
    assert.ok(badLicense.text.includes('Choose a license'));

    // Zip over 25 MB.
    const hugeZip = Buffer.alloc(25 * 1024 * 1024 + 1, 0x50);
    const huge = await publishPost(validPublish({
      files: [
        { field: 'zip', filename: 'huge.zip', data: hugeZip, contentType: 'application/zip' },
        { field: 'screenshots', filename: 'one.png', data: pngBuffer(), contentType: 'image/png' }
      ]
    }));
    assert.equal(huge.status, 400);
    assert.ok(huge.text.includes('25 MB'));

    assert.equal(ctx.store.data.submissions.length, 0);

    // Nothing was left behind in uploads after the rejected attempts.
    const uploadsDir = path.join(ctx.dataDir, 'uploads');
    const leftovers = fs.existsSync(uploadsDir) ? fs.readdirSync(uploadsDir) : [];
    assert.equal(leftovers.length, 0);
  } finally {
    await ctx.close();
  }
});

test('publish is rate limited per IP', async () => {
  const ctx = await startServer({ env: { PUBLISH_RATE_MAX: '1', PUBLISH_RATE_WINDOW_MS: '60000' } });
  const client = createClient(ctx.port);
  try {
    await signupDeveloper(client);
    const first = await postMultipart(client, '/publish', await withPublishCsrf(client, validPublish({ zip: makeExtensionZip({ manifest: manifest({ manifest_version: 2 }) }) })));
    assert.equal(first.status, 400);
    const second = await postMultipart(client, '/publish', await withPublishCsrf(client, validPublish()));
    assert.equal(second.status, 429);
    assert.ok(second.headers['retry-after']);
    assert.equal(ctx.store.data.submissions.length, 0);
  } finally {
    await ctx.close();
  }
});

test('turnstile is optional and checked when both keys are set', async () => {
  const calls = [];
  const verify = async (options) => {
    calls.push(options);
    return { ok: options.token === 'good-token', skipped: false };
  };
  const ctx = await startServer({
    env: { TURNSTILE_SITE_KEY: 'site-key-123', TURNSTILE_SECRET_KEY: 'secret-key-456' },
    verifyTurnstile: verify
  });
  const client = createClient(ctx.port);
  try {
    const config = await client.req({ path: '/api/config' });
    assert.equal(config.json.turnstileEnabled, true);
    assert.equal(config.json.turnstileSiteKey, 'site-key-123');
    assert.ok(!JSON.stringify(config.json).includes('secret-key-456'));

    await signupDeveloper(client);
    const page = await client.req({ path: '/publish' });
    assert.ok(page.text.includes('https://challenges.cloudflare.com/turnstile/v0/api.js'));
    assert.ok(page.text.includes('data-sitekey="site-key-123"'));
    assert.match(page.headers['content-security-policy'], /https:\/\/challenges\.cloudflare\.com/);

    const failed = await postMultipart(client, '/publish', await withPublishCsrf(client, validPublish({ fields: { 'cf-turnstile-response': 'bad-token' } })));
    assert.equal(failed.status, 400);
    assert.ok(failed.text.includes('spam check did not pass'));
    assert.equal(ctx.store.data.submissions.length, 0);
    assert.equal(calls[0].secret, 'secret-key-456');
    assert.equal(calls[0].token, 'bad-token');

    const ok = await postMultipart(client, '/publish', await withPublishCsrf(client, validPublish({ fields: { 'cf-turnstile-response': 'good-token' } })));
    assert.equal(ok.status, 200);
    assert.equal(ctx.store.data.submissions.length, 1);
  } finally {
    await ctx.close();
  }
});

test('manual publish, edit (fields, photos, zip), unpublish and delete in admin', async () => {
  const clock = { t: Date.parse('2026-12-27T12:00:00Z') };
  const ctx = await startServer({ now: () => clock.t });
  const { client, csrf } = await bootAdmin(ctx, { now: () => clock.t });
  try {
    const zipOne = makeExtensionZip();
    const firstShot = pngBuffer();
    const created = await postMultipart(client, '/admin/published/new', {
      fields: {
        _csrf: csrf,
        name: 'Napture Own',
        author: 'Napture Team',
        email: '',
        bio: 'Made by the Napture team',
        description: 'An official extension that ships with the Napture project itself.',
        category: 'Tools',
        version: '1.0.0',
        rights: 'yes'
      },
      files: [
        { field: 'zip', filename: 'own.zip', data: zipOne, contentType: 'application/zip' },
        { field: 'screenshots', filename: 'one.png', data: firstShot, contentType: 'image/png' }
      ]
    });
    assert.equal(created.status, 303);
    assert.match(created.headers.location, /^\/admin\/published\/[a-f0-9]+\/edit$/);
    assert.equal(ctx.store.data.extensions.length, 1);
    const ext = ctx.store.data.extensions[0];
    assert.equal(ext.status, 'published');
    assert.equal(ext.slug, 'napture-own');
    assert.equal(ext.githubUrl, '');
    assert.equal(ext.license, 'NONE');
    const oldZip = ext.zipFile;
    const oldShot = ext.screenshots[0].file;
    assert.ok(fs.existsSync(path.join(ctx.dataDir, 'uploads', oldZip)));

    const publicPage = await client.req({ path: '/extensions/napture-own' });
    assert.equal(publicPage.status, 200);
    assert.ok(publicPage.text.includes('Napture Own'));

    // Edit without CSRF is refused.
    const noCsrf = await postMultipart(client, `/admin/published/${ext.id}/edit`, {
      fields: { name: 'Hacked', author: 'x', bio: 'xxxxx', description: 'xxxxxxxxxxxxxxxxxxxxxx', category: 'Tools', version: '9.9.9' },
      files: []
    });
    assert.equal(noCsrf.status, 403);
    assert.equal(ctx.store.data.extensions[0].name, 'Napture Own');

    // Edit fields, replace the photo and replace the zip.
    const zipTwo = makeExtensionZip({ prefix: 'top' });
    const secondShot = jpegBuffer();
    const edited = await postMultipart(client, `/admin/published/${ext.id}/edit`, {
      fields: {
        _csrf: csrf,
        name: 'Napture Own Updated',
        author: 'Napture Team',
        bio: 'Updated bio line',
        description: 'An updated description that is long enough to pass the check.',
        category: 'Developer',
        version: '2.0.0',
        remove_screenshot: oldShot
      },
      files: [
        { field: 'screenshots', filename: 'two.jpg', data: secondShot, contentType: 'image/jpeg' },
        { field: 'zip', filename: 'own-v2.zip', data: zipTwo, contentType: 'application/zip' }
      ]
    });
    assert.equal(edited.status, 303);
    const after = ctx.store.data.extensions[0];
    assert.equal(after.name, 'Napture Own Updated');
    assert.equal(after.category, 'Developer');
    assert.equal(after.version, '2.0.0');
    assert.equal(after.slug, 'napture-own');
    assert.equal(after.size, zipTwo.length);
    assert.notEqual(after.zipFile, oldZip);
    assert.equal(after.screenshots.length, 1);
    assert.notEqual(after.screenshots[0].file, oldShot);
    assert.equal(fs.existsSync(path.join(ctx.dataDir, 'uploads', oldZip)), false);
    assert.equal(fs.existsSync(path.join(ctx.dataDir, 'uploads', oldShot)), false);
    assert.ok(fs.existsSync(path.join(ctx.dataDir, 'uploads', after.zipFile)));
    const download = await client.req({ path: '/api/extensions/napture-own/zip' });
    assert.equal(download.status, 200);
    assert.deepEqual(download.buffer, zipTwo);
    // The public install button link keeps the slug.
    const updatedPage = await client.req({ path: '/extensions/napture-own' });
    assert.ok(updatedPage.text.includes('Napture Own Updated'));
    assert.ok(updatedPage.text.includes('2.0.0'));

    // The admin can download the current zip without counting a public install.
    const before = ctx.store.data.downloads.total;
    const adminZip = await client.req({ path: `/admin/published/${ext.id}/zip` });
    assert.equal(adminZip.status, 200);
    assert.deepEqual(adminZip.buffer, zipTwo);
    assert.equal(ctx.store.data.downloads.total, before);

    // Unpublish hides it from the public shop; publish brings it back.
    const toggle1 = await postForm(client, `/admin/published/${ext.id}/toggle`, { _csrf: csrf });
    assert.equal(toggle1.status, 303);
    assert.equal(ctx.store.data.extensions[0].status, 'unpublished');
    assert.equal((await client.req({ path: '/extensions/napture-own' })).status, 404);
    assert.equal((await client.req({ path: '/api/extensions/napture-own/zip' })).status, 404);
    const listed = await client.req({ path: '/admin/published' });
    assert.ok(listed.text.includes('unpublished'));
    await postForm(client, `/admin/published/${ext.id}/toggle`, { _csrf: csrf });
    assert.equal(ctx.store.data.extensions[0].status, 'published');
    assert.equal((await client.req({ path: '/extensions/napture-own' })).status, 200);

    // Delete needs CSRF and removes the files.
    const deleteNoCsrf = await postForm(client, `/admin/published/${ext.id}/delete`, {});
    assert.equal(deleteNoCsrf.status, 403);
    assert.equal(ctx.store.data.extensions.length, 1);
    const deleted = await postForm(client, `/admin/published/${ext.id}/delete`, { _csrf: csrf });
    assert.equal(deleted.status, 303);
    assert.equal(ctx.store.data.extensions.length, 0);
    assert.equal((await client.req({ path: '/extensions/napture-own' })).status, 404);
    assert.equal(fs.existsSync(path.join(ctx.dataDir, 'uploads', after.zipFile)), false);
    assert.equal(fs.existsSync(path.join(ctx.dataDir, 'uploads', after.screenshots[0].file)), false);
  } finally {
    await ctx.close();
  }
});

test('admin can edit a pending submission before approving it', async () => {
  const ctx = await startServer();
  const { client, csrf } = await bootAdmin(ctx, {});
  try {
    await signupDeveloper(client);
    const submit = await postMultipart(client, '/publish', await withPublishCsrf(client, validPublish()));
    assert.equal(submit.status, 200);
    const sub = ctx.store.data.submissions[0];
    const oldShot = sub.data.screenshots[0].file;
    const oldShotTwo = sub.data.screenshots[1].file;
    const detail = await client.req({ path: `/admin/submissions/${sub.id}` });
    assert.equal(detail.status, 200);
    assert.ok(detail.text.includes('Download submitted .zip'));
    assert.ok(detail.text.includes('Approve and publish'));
    assert.ok(detail.text.includes('Reject'));

    const edited = await postMultipart(client, `/admin/submissions/${sub.id}/edit`, {
      fields: [
        ['_csrf', csrf],
        ['name', 'Tab Notes Pro'],
        ['author', 'Asumi Chan'],
        ['bio', 'Edited bio line'],
        ['description', 'Edited description that is long enough to pass validation checks.'],
        ['category', 'Tools'],
        ['version', '1.3.0'],
        ['remove_screenshot', oldShot],
        ['remove_screenshot', oldShotTwo]
      ],
      files: [{ field: 'screenshots', filename: 'new.png', data: pngBuffer(), contentType: 'image/png' }]
    });
    assert.equal(edited.status, 303);
    assert.equal(sub.status, 'pending');
    assert.equal(sub.data.name, 'Tab Notes Pro');
    assert.equal(sub.data.version, '1.3.0');
    assert.equal(sub.data.category, 'Tools');
    assert.equal(sub.data.screenshots.length, 1);
    assert.notEqual(sub.data.screenshots[0].file, oldShot);
    assert.equal(fs.existsSync(path.join(ctx.dataDir, 'uploads', oldShot)), false);
    assert.equal(fs.existsSync(path.join(ctx.dataDir, 'uploads', oldShotTwo)), false);

    const approve = await postForm(client, `/admin/submissions/${sub.id}/approve`, { _csrf: csrf });
    assert.equal(approve.status, 303);
    const ext = ctx.store.data.extensions[0];
    assert.equal(ext.name, 'Tab Notes Pro');
    assert.equal(ext.slug, 'tab-notes-pro');
    assert.equal(ext.version, '1.3.0');
    assert.equal(ext.category, 'Tools');
    assert.equal(ext.email, 'asumi@example.com');
  } finally {
    await ctx.close();
  }
});

test('admin edit form for a submission cannot change the zip (only published edits can)', async () => {
  // The submission edit form has no zip field; any zip part is ignored, and the
  // original zip stays.
  const ctx = await startServer();
  const { client, csrf } = await bootAdmin(ctx, {});
  try {
    await signupDeveloper(client);
    const payload = await withPublishCsrf(client, validPublish());
    await postMultipart(client, '/publish', payload);
    const sub = ctx.store.data.submissions[0];
    const originalZipFile = sub.data.zipFile;
    const originalZip = payload.zip;
    const res = await postMultipart(client, `/admin/submissions/${sub.id}/edit`, {
      fields: {
        _csrf: csrf,
        name: sub.data.name,
        author: sub.data.author,
        bio: sub.data.bio,
        description: sub.data.description,
        category: sub.data.category,
        version: sub.data.version
      },
      files: [{ field: 'zip', filename: 'other.zip', data: makeExtensionZip({ prefix: 'x' }), contentType: 'application/zip' }]
    });
    assert.equal(res.status, 303);
    assert.equal(ctx.store.data.submissions[0].data.zipFile, originalZipFile);
    assert.equal(ctx.store.data.submissions[0].data.size, originalZip.length);
    // No stray upload from the ignored part.
    assert.deepEqual(uploadsIn(ctx.dataDir), [originalZipFile, ...sub.data.screenshots.map((shot) => shot.file)].sort());
  } finally {
    await ctx.close();
  }
});

test('login needs only email, password and code, and old accounts with a username still work', async () => {
  const clock = { t: Date.parse('2026-12-27T12:00:00Z') };
  const ctx = await startServer({ now: () => clock.t });
  const client = createClient(ctx.port);
  try {
    const setup = await completeSetup(client, { now: () => clock.t });
    // Simulate an account made before usernames were removed.
    ctx.store.data.admin.username = 'asumi';
    ctx.store.save();

    const page = await client.req({ path: '/admin/login' });
    const csrf = extractCsrf(page.text);
    const res = await postForm(client, '/admin/login', {
      _csrf: csrf,
      email: ADMIN.email,
      password: ADMIN.password,
      code: totpCode(setup.secret, clock.t),
      // Even if a username field is sent, it is not checked.
      username: 'not-the-right-name'
    });
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, '/admin');
    const dashboard = await client.req({ path: '/admin' });
    assert.equal(dashboard.status, 200);
    assert.ok(dashboard.text.includes('Shop dashboard'));
  } finally {
    await ctx.close();
  }
});

test('recovery code resets password, authenticator and backup codes, and is used up', async () => {
  const clock = { t: Date.parse('2026-12-27T12:00:00Z') };
  const ctx = await startServer({ now: () => clock.t, env: { ADMIN_MAX_FAILURES: '10' } });
  const client = createClient(ctx.port);
  const rc = createClient(ctx.port);
  try {
    const setup = await completeSetup(client, { now: () => clock.t });
    const recoveryCode = setup.recoveryCode;
    assert.match(recoveryCode, /^\d{4} \d{4} \d{4} \d{4} \d{4}$/);
    const oldSecret = setup.secret;
    const oldBackup = setup.codes[0];
    const oldAdmin = { ...ctx.store.data.admin };

    // Keep a logged-in admin session around to prove recovery ends it.
    const adminClient = createClient(ctx.port);
    const oldLogin = await loginAdmin(adminClient, { code: totpCode(oldSecret, clock.t) });
    assert.equal(oldLogin.res.status, 303);

    // Step 1: the page and a wrong recovery code.
    const page = await rc.req({ path: '/admin/recover' });
    assert.equal(page.status, 200);
    assert.ok(page.text.includes('Recover admin access'));
    assert.ok(page.text.includes('name="recoveryCode"'));
    const csrf = extractCsrf(page.text);
    const wrongCode = '0000 0000 0000 0000 0000';
    assert.notEqual(recoveryCode, wrongCode);
    const bad = await postForm(rc, '/admin/recover', { _csrf: csrf, stage: 'verify', recoveryCode: wrongCode });
    assert.equal(bad.status, 401);
    assert.ok(bad.text.includes('not correct'));
    assert.equal(ctx.store.data.admin.recoveryCode.usedAt, null);

    // Correct code, entered without spaces, opens the new password step.
    const ok = await postForm(rc, '/admin/recover', {
      _csrf: csrf,
      stage: 'verify',
      recoveryCode: recoveryCode.replace(/ /g, '')
    });
    assert.equal(ok.status, 303);
    assert.equal(ok.headers.location, '/admin/recover');
    const step2 = await rc.req({ path: '/admin/recover' });
    assert.equal(step2.status, 200);
    assert.ok(step2.text.includes('Set a new password'));
    assert.match(step2.text, /autocomplete="new-password"/);

    // A short password is refused and changes nothing.
    const short = await postForm(rc, '/admin/recover', {
      _csrf: csrf,
      stage: 'password',
      password: 'short',
      confirmPassword: 'short'
    });
    assert.equal(short.status, 400);
    assert.equal(ctx.store.data.admin.passwordHash, oldAdmin.passwordHash);

    // Step 2: set a new password. Old authenticator and codes are replaced.
    const newPassword = 'new-correct-horse-battery';
    const setPass = await postForm(rc, '/admin/recover', {
      _csrf: csrf,
      stage: 'password',
      password: newPassword,
      confirmPassword: newPassword
    });
    assert.equal(setPass.status, 303);
    assert.equal(setPass.headers.location, '/admin/recover');
    let admin = ctx.store.data.admin;
    assert.equal(admin.recoveryCode.usedAt, clock.t);
    assert.notEqual(admin.totpSecret, oldSecret);
    assert.equal(admin.totpConfirmed, false);
    assert.notEqual(admin.passwordHash, oldAdmin.passwordHash);
    assert.notEqual(admin.backupCodes[0].hash, oldAdmin.backupCodes[0].hash);
    assert.ok(admin.backupCodes.every((entry) => entry.usedAt === null));

    // The old logged-in session no longer works.
    const stale = await adminClient.req({ path: '/admin' });
    assert.equal(stale.status, 303);
    assert.notEqual(stale.headers.location, '/admin');

    // Step 3: a fresh QR code and secret are shown. Old TOTP does not confirm.
    const step3 = await rc.req({ path: '/admin/recover' });
    assert.equal(step3.status, 200);
    assert.ok(step3.text.includes('Add the new authenticator'));
    assert.ok(step3.text.includes('class="qr-box"'));
    assert.ok(step3.text.includes('<svg xmlns="http://www.w3.org/2000/svg"'));
    const newSecret = extractSecret(step3.text);
    assert.notEqual(newSecret, oldSecret);
    assert.equal(newSecret, admin.totpSecret);
    const oldTotp = totpCode(oldSecret, clock.t);
    const newTotp = totpCode(newSecret, clock.t);
    if (oldTotp !== newTotp) {
      const oldTry = await postForm(rc, '/admin/recover', { _csrf: csrf, stage: 'confirm', totpCode: oldTotp });
      assert.equal(oldTry.status, 400);
      assert.equal(ctx.store.data.admin.totpConfirmed, false);
    }

    const done = await postForm(rc, '/admin/recover', { _csrf: csrf, stage: 'confirm', totpCode: newTotp });
    assert.equal(done.status, 200);
    assert.ok(done.text.includes('Recovery complete'));
    assert.ok(done.text.includes('Save these new backup codes now'));
    assert.ok(done.text.includes('They will not be shown again'));
    assert.ok(done.text.includes('Save these codes now'));
    const newCodes = extractBackupCodes(done.text);
    assert.equal(newCodes.length, 8);
    assert.equal(new Set(newCodes).size, 8);
    assert.equal(extractRecoveryCode(done.text), '');
    assert.ok(!done.text.includes(recoveryCode));
    admin = ctx.store.data.admin;
    assert.equal(admin.totpConfirmed, true);
    assert.equal(admin.backupCodesShown, true);
    assert.ok(!JSON.stringify(admin).includes(newCodes[0]));
    assert.match(String(done.headers['set-cookie']), /es_session=;.*Max-Age=0/);

    // Recovery ends logged out.
    const after = await rc.req({ path: '/admin' });
    assert.equal(after.status, 303);
    assert.equal(after.headers.location, '/admin/login');

    // Old password, old authenticator and old backup code all fail.
    const oldPasswordTry = await loginAdmin(rc, { code: newTotp });
    assert.equal(oldPasswordTry.res.status, 401);
    const oldBackupTry = await loginAdmin(rc, { password: newPassword, code: oldBackup });
    assert.equal(oldBackupTry.res.status, 401);
    if (oldTotp !== newTotp) {
      const oldTotpLogin = await loginAdmin(rc, { password: newPassword, code: oldTotp });
      assert.equal(oldTotpLogin.res.status, 401);
    }

    // The old recovery code is used up.
    const rc2 = createClient(ctx.port);
    const page2 = await rc2.req({ path: '/admin/recover' });
    const csrf2 = extractCsrf(page2.text);
    const reuse = await postForm(rc2, '/admin/recover', { _csrf: csrf2, stage: 'verify', recoveryCode });
    assert.equal(reuse.status, 400);
    assert.ok(reuse.text.includes('no active recovery code'));

    // New password and new authenticator work, and so does a new backup code.
    const loginNew = await loginAdmin(rc, { password: newPassword, code: newTotp });
    assert.equal(loginNew.res.status, 303);
    const dash = await rc.req({ path: '/admin' });
    assert.equal(dash.status, 200);
    assert.ok(dash.text.includes('Generate recovery code'));
    const dashCsrf = extractCsrf(dash.text);
    const logout = await postForm(rc, '/admin/logout', { _csrf: dashCsrf });
    assert.equal(logout.status, 303);
    const loginBackup = await loginAdmin(rc, { password: newPassword, code: newCodes[0] });
    assert.equal(loginBackup.res.status, 303);
    assert.ok(ctx.store.data.admin.backupCodes[0].usedAt);
  } finally {
    await ctx.close();
  }
});

test('wrong recovery codes lock the account like login and the lockout expires', async () => {
  const clock = { t: Date.parse('2026-12-27T12:00:00Z') };
  const ctx = await startServer({ now: () => clock.t, env: { ADMIN_MAX_FAILURES: '3', ADMIN_LOCKOUT_MS: '60000' } });
  const client = createClient(ctx.port);
  try {
    const setup = await completeSetup(client, { now: () => clock.t });
    const page = await client.req({ path: '/admin/recover' });
    const csrf = extractCsrf(page.text);
    const wrongCode = '0000 0000 0000 0000 0000';
    const attempt = (code) => postForm(client, '/admin/recover', { _csrf: csrf, stage: 'verify', recoveryCode: code });

    for (let i = 0; i < 3; i++) {
      const res = await attempt(wrongCode);
      assert.equal(res.status, 401);
    }
    // The correct code is refused while locked out.
    const locked = await attempt(setup.recoveryCode);
    assert.equal(locked.status, 429);
    assert.ok(locked.headers['retry-after']);
    assert.ok(locked.text.includes('Too many failed attempts'));
    assert.equal(ctx.store.data.admin.recoveryCode.usedAt, null);

    // After the lockout time passes the correct code works.
    clock.t += 61 * 1000;
    const freshPage = await client.req({ path: '/admin/recover' });
    const freshCsrf = extractCsrf(freshPage.text);
    const ok = await postForm(client, '/admin/recover', { _csrf: freshCsrf, stage: 'verify', recoveryCode: setup.recoveryCode });
    assert.equal(ok.status, 303);
    assert.equal(ok.headers.location, '/admin/recover');
  } finally {
    await ctx.close();
  }
});

test('recovery is rate limited per IP', async () => {
  const clock = { t: Date.parse('2026-12-27T12:00:00Z') };
  const ctx = await startServer({
    now: () => clock.t,
    env: { LOGIN_RATE_MAX: '2', LOGIN_RATE_WINDOW_MS: '60000', ADMIN_MAX_FAILURES: '10' }
  });
  const client = createClient(ctx.port);
  try {
    const setup = await completeSetup(client, { now: () => clock.t });
    const page = await client.req({ path: '/admin/recover' });
    const csrf = extractCsrf(page.text);
    const post = (code) => postForm(client, '/admin/recover', { _csrf: csrf, stage: 'verify', recoveryCode: code });
    assert.equal((await post('0000 0000 0000 0000 0000')).status, 401);
    assert.equal((await post('0000 0000 0000 0000 0000')).status, 401);
    const limited = await post(setup.recoveryCode);
    assert.equal(limited.status, 429);
    assert.ok(limited.headers['retry-after']);
    assert.ok(limited.text.includes('Too many recovery attempts'));
  } finally {
    await ctx.close();
  }
});

test('dashboard makes a recovery code once for an account without one', async () => {
  const ctx = await startServer();
  const { client, csrf } = await bootAdmin(ctx, {});
  try {
    // Simulate an account made before recovery codes existed.
    ctx.store.data.admin.recoveryCode = undefined;
    ctx.store.save();

    const dash = await client.req({ path: '/admin' });
    assert.equal(dash.status, 200);
    assert.ok(dash.text.includes('Generate recovery code'));
    assert.ok(dash.text.includes('action="/admin/recovery-code"'));
    assert.ok(!dash.text.includes('A recovery code is active'));

    // Needs the CSRF token and an admin session.
    const noCsrf = await postForm(client, '/admin/recovery-code', {});
    assert.equal(noCsrf.status, 403);
    assert.ok(!ctx.store.data.admin.recoveryCode);
    const anon = createClient(ctx.port);
    const anonPage = await anon.req({ path: '/admin/login' });
    const anonCsrf = extractCsrf(anonPage.text);
    const anonTry = await postForm(anon, '/admin/recovery-code', { _csrf: anonCsrf });
    assert.equal(anonTry.status, 303);
    assert.ok(!ctx.store.data.admin.recoveryCode);

    const gen = await postForm(client, '/admin/recovery-code', { _csrf: csrf });
    assert.equal(gen.status, 200);
    assert.ok(gen.text.includes('Save your recovery code'));
    assert.ok(gen.text.includes('shown once'));
    const code = extractRecoveryCode(gen.text);
    assert.match(code, /^\d{4} \d{4} \d{4} \d{4} \d{4}$/);
    const stored = ctx.store.data.admin.recoveryCode;
    assert.ok(stored && stored.hash && stored.salt);
    assert.equal(stored.usedAt, null);
    assert.ok(!JSON.stringify(ctx.store.data.admin).includes(code));
    assert.ok(!JSON.stringify(ctx.store.data.admin).includes(code.replace(/ /g, '')));

    // The button is gone while the code is active.
    const dash2 = await client.req({ path: '/admin' });
    assert.ok(dash2.text.includes('A recovery code is active'));
    assert.ok(!dash2.text.includes('Generate recovery code'));

    // The generated code works on the recovery page.
    const rc = createClient(ctx.port);
    const rcPage = await rc.req({ path: '/admin/recover' });
    const rcCsrf = extractCsrf(rcPage.text);
    const ok = await postForm(rc, '/admin/recover', { _csrf: rcCsrf, stage: 'verify', recoveryCode: code });
    assert.equal(ok.status, 303);
    assert.equal(ok.headers.location, '/admin/recover');
  } finally {
    await ctx.close();
  }
});

test('reset-admin clears the account from the server CLI and has no web route', async () => {
  const ctx = await startServer();
  const client = createClient(ctx.port);
  try {
    await completeSetup(client, {});
    const oldCookie = client.cookie;
    assert.ok(oldCookie.startsWith('es_session='));

    // There is no web route for the reset.
    const webAdmin = await client.req({ path: '/admin/reset-admin' });
    assert.equal(webAdmin.status, 404);
    const webAdminPost = await postForm(client, '/admin/reset-admin', {});
    assert.equal(webAdminPost.status, 404);
    const webRoot = await client.req({ path: '/reset-admin' });
    assert.equal(webRoot.status, 404);
    assert.ok(ctx.store.data.admin, 'the account must still exist after web attempts');

    // `node server.js reset-admin` with the same data folder.
    const serverFile = path.join(__dirname, '..', 'server.js');
    const output = execFileSync(process.execPath, [serverFile, 'reset-admin'], {
      env: { ...process.env, DATA_DIR: ctx.dataDir, SETUP_TOKEN: 'test-setup-token' },
      encoding: 'utf8'
    });
    assert.match(output, /cleared/i);
    assert.ok(!output.includes('test-setup-token'));

    // The running server picks up the change, and the old session and login stop working.
    const admin = await client.req({ path: '/admin' });
    assert.equal(admin.status, 303);
    assert.equal(admin.headers.location, '/admin/setup');
    const login = await client.req({ path: '/admin/login' });
    assert.equal(login.status, 303);
    assert.equal(login.headers.location, '/admin/setup');
    assert.equal(ctx.store.data.admin, null);

    // Setup works again with SETUP_TOKEN.
    const setupPage = await client.req({ path: '/admin/setup' });
    assert.equal(setupPage.status, 200);
    assert.ok(setupPage.text.includes('Set up the admin account'));
    const again = await completeSetup(client, {});
    assert.equal(again.confirmed.status, 200);
    assert.equal(ctx.store.data.admin.email, ADMIN.email);
    assert.equal(ctx.store.data.admin.totpConfirmed, true);

    // The reset only runs as a CLI command.
    const extraArg = (() => {
      try {
        execFileSync(process.execPath, [serverFile, 'reset-admin', 'extra'], {
          env: { ...process.env, DATA_DIR: ctx.dataDir },
          encoding: 'utf8',
          stdio: 'pipe'
        });
        return 0;
      } catch (error) {
        return error.status;
      }
    })();
    assert.equal(extraArg, 2);
    assert.ok(ctx.store.data.admin, 'bad usage must not reset the account');
  } finally {
    await ctx.close();
  }
});
