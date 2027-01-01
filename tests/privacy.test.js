'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  makeExtensionZip,
  pngBuffer,
  webpBuffer,
  createClient,
  postForm,
  postMultipart,
  extractCsrf,
  startServer,
  completeSetup,
  loginAdmin,
  signupDeveloper,
  withPublishCsrf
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

async function bootAdmin(ctx) {
  const client = createClient(ctx.port);
  const setup = await completeSetup(client);
  const login = await loginAdmin(client, { code: totpCode(setup.secret, Date.now()) });
  assert.equal(login.res.status, 303);
  return { client, setup, csrf: extractCsrf(login.dashboard.text) };
}

async function publishAsDev(client, overrides = {}) {
  const payload = await withPublishCsrf(client, validPublish(overrides));
  return postMultipart(client, '/publish', payload);
}

async function approveSubmission(adminClient, adminCsrf, subId) {
  const res = await postForm(adminClient, `/admin/submissions/${subId}/approve`, { _csrf: adminCsrf });
  assert.equal(res.status, 303);
}

function setCookieLine(res) {
  const header = res.headers['set-cookie'];
  if (!header) return '';
  return Array.isArray(header) ? header.join('\n') : header;
}

test('privacy page, footer link, signup popup and no popup on admin pages', async () => {
  const ctx = await startServer();
  try {
    const anon = createClient(ctx.port);
    const page = await anon.req({ path: '/privacy' });
    assert.equal(page.status, 200);
    assert.ok(page.text.includes('Privacy Policy'));
    assert.ok(page.text.includes('Version 2, January 1, 2027'));
    assert.ok(page.text.includes('What this policy covers'));
    assert.ok(page.text.includes('Data we collect'));
    assert.ok(page.text.includes('<strong>Developer accounts.</strong>'));
    assert.ok(page.text.includes('<strong>Extension content.</strong>'));
    assert.ok(page.text.includes('<strong>Email.</strong>'));
    assert.ok(page.text.includes('If you enter an email at signup, you are subscribed to shop emails by default.'));
    assert.ok(page.text.includes('Publishing asks for a separate contact email.'));
    assert.ok(page.text.includes('How long we keep data'));
    assert.ok(page.text.includes('Who processes data'));
    assert.ok(page.text.includes('Your choices'));
    assert.ok(page.text.includes('href="https://napture.xyz/legal.html"'));
    assert.ok(page.text.includes('href="https://sync.napture.xyz/privacy"'));
    assert.ok(page.text.includes('href="/privacy"'));
    assert.ok(page.text.includes('Shop Privacy Policy'));

    const signup = await anon.req({ path: '/developer/signup' });
    assert.equal(signup.status, 200);
    assert.ok(signup.text.includes('href="/privacy"'));
    assert.ok(signup.text.includes('data-policy-dialog'));
    assert.ok(signup.text.includes('data-policy-mode="signup"'));
    assert.ok(signup.text.includes('data-policy-version="2"'));
    assert.ok(signup.text.includes('I agree'));
    assert.ok(signup.text.includes('Continue'));
    assert.ok(signup.text.includes('/policy.js'));
    assert.ok(signup.text.includes('data-policy-signup-form'));

    // Admin pages do not show the popup or load its script.
    const adminSetup = await anon.req({ path: '/admin/setup' });
    assert.equal(adminSetup.status, 200);
    assert.ok(!adminSetup.text.includes('data-policy-dialog'));
    assert.ok(!adminSetup.text.includes('/policy.js'));
    const adminLogin = await anon.req({ path: '/admin/login' });
    assert.ok(!adminLogin.text.includes('data-policy-dialog'));
    assert.ok(!adminLogin.text.includes('/policy.js'));
  } finally {
    await ctx.close();
  }
});

test('signup needs the current Privacy Policy consent and stores version and time', async () => {
  const ctx = await startServer();
  const client = createClient(ctx.port);
  try {
    const page = await client.req({ path: '/developer/signup' });
    const csrf = extractCsrf(page.text);
    const fields = (extra = {}) => ({
      _csrf: csrf,
      username: 'consent_dev',
      password: 'correct-horse-battery',
      confirmPassword: 'correct-horse-battery',
      ...extra
    });

    // No consent: refused, no account.
    const noConsent = await postForm(client, '/developer/signup', fields());
    assert.equal(noConsent.status, 400);
    assert.ok(noConsent.text.includes('Privacy Policy'));
    assert.ok(noConsent.text.includes('You must agree to the current Privacy Policy'));
    assert.equal(ctx.store.data.developers.length, 0);

    // Old or wrong policy version: refused, no account.
    const wrongVersion = await postForm(client, '/developer/signup', fields({ policyAgreed: 'yes', policyVersion: '0' }));
    assert.equal(wrongVersion.status, 400);
    assert.ok(wrongVersion.text.includes('Privacy Policy'));
    assert.equal(ctx.store.data.developers.length, 0);

    // Old version: refused, no account.
    const oldVersion = await postForm(client, '/developer/signup', fields({ policyAgreed: 'yes', policyVersion: '1' }));
    assert.equal(oldVersion.status, 400);
    assert.equal(ctx.store.data.developers.length, 0);

    // Current consent: account created with the accepted version and time.
    const ok = await postForm(client, '/developer/signup', fields({ policyAgreed: 'yes', policyVersion: '2' }));
    assert.equal(ok.status, 200);
    assert.equal(ctx.store.data.developers.length, 1);
    const account = ctx.store.data.developers[0];
    assert.equal(account.policyVersion, '2');
    assert.ok(Number.isFinite(Date.parse(account.policyAcceptedAt)));
    assert.ok(ok.text.includes('Save your auth ID'));
  } finally {
    await ctx.close();
  }
});

test('new policy version shows the popup again and needs the new version', async () => {
  const ctx = await startServer({ env: { PRIVACY_VERSION: '3', PRIVACY_VERSION_DATE: 'February 1, 2027' } });
  const client = createClient(ctx.port);
  try {
    const page = await client.req({ path: '/developer/signup' });
    assert.ok(page.text.includes('Version 3, February 1, 2027'));
    assert.ok(page.text.includes('data-policy-version="3"'));
    const csrf = extractCsrf(page.text);
    const fields = (extra = {}) => ({
      _csrf: csrf,
      username: 'v2_dev',
      password: 'correct-horse-battery',
      confirmPassword: 'correct-horse-battery',
      ...extra
    });
    const oldConsent = await postForm(client, '/developer/signup', fields({ policyAgreed: 'yes', policyVersion: '2' }));
    assert.equal(oldConsent.status, 400);
    assert.equal(ctx.store.data.developers.length, 0);
    const newConsent = await postForm(client, '/developer/signup', fields({ policyAgreed: 'yes', policyVersion: '3' }));
    assert.equal(newConsent.status, 200);
    assert.equal(ctx.store.data.developers[0].policyVersion, '3');

    const privacy = await client.req({ path: '/privacy' });
    assert.ok(privacy.text.includes('Version 3, February 1, 2027'));
  } finally {
    await ctx.close();
  }
});

test('install is gated by the consent popup and the shop_policy cookie', async () => {
  const ctx = await startServer();
  const { client: admin, csrf: adminCsrf } = await bootAdmin(ctx);
  try {
    const dev = createClient(ctx.port);
    await signupDeveloper(dev, { developer: { username: 'policy_dev' } });
    const submitted = await publishAsDev(dev);
    assert.equal(submitted.status, 200);
    await approveSubmission(admin, adminCsrf, ctx.store.data.submissions[0].id);
    const ext = ctx.store.data.extensions[0];
    assert.equal(ext.status, 'published');
    assert.equal(ext.slug, 'tab-notes');

    const anon = createClient(ctx.port);

    // Extension page: the Install link is gated and the popup is present.
    const extPage = await anon.req({ path: '/extensions/tab-notes' });
    assert.equal(extPage.status, 200);
    assert.ok(extPage.text.includes('data-policy-install'));
    assert.ok(extPage.text.includes('/extensions/tab-notes/install'));
    assert.ok(extPage.text.includes('data-policy-dialog'));
    assert.ok(extPage.text.includes('data-policy-mode="install"'));
    assert.ok(extPage.text.includes('data-policy-version="2"'));
    assert.ok(extPage.text.includes('href="/privacy"'));
    assert.ok(extPage.text.includes('I agree'));
    assert.ok(extPage.text.includes('Continue'));
    assert.ok(extPage.text.includes('/policy.js'));

    // The install page without a cookie shows the same popup, not the install content.
    const installGate = await anon.req({ path: '/extensions/tab-notes/install' });
    assert.equal(installGate.status, 200);
    assert.ok(installGate.text.includes('data-policy-dialog'));
    assert.ok(installGate.text.includes('data-policy-mode="install"'));
    assert.ok(installGate.text.includes('action="/extensions/tab-notes/install"'));
    assert.ok(installGate.text.includes('I agree'));
    assert.ok(installGate.text.includes('Continue'));
    assert.ok(installGate.text.includes('href="/privacy"'));
    assert.ok(!installGate.text.includes('This installs in Napture'));

    // Without agreement the POST is refused and sets no cookie.
    const noConsent = await postForm(anon, '/extensions/tab-notes/install', { policyVersion: '2' });
    assert.equal(noConsent.status, 400);
    assert.ok(noConsent.text.includes('must agree'));
    assert.equal(setCookieLine(noConsent), '');
    const wrongVersion = await postForm(anon, '/extensions/tab-notes/install', { policyVersion: '0', policyAgreed: 'yes' });
    assert.equal(wrongVersion.status, 400);
    assert.equal(setCookieLine(wrongVersion), '');

    // Accepting stores shop_policy with the version for about one year.
    const accepted = await postForm(anon, '/extensions/tab-notes/install', { policyVersion: '2', policyAgreed: 'yes' });
    assert.equal(accepted.status, 303);
    assert.equal(accepted.headers.location, '/extensions/tab-notes/install');
    const cookie = setCookieLine(accepted);
    assert.ok(cookie.includes('shop_policy=2'));
    assert.ok(cookie.includes('Path=/'));
    assert.ok(cookie.includes('Max-Age=31536000'));
    assert.ok(cookie.includes('SameSite=Lax'));

    // With the cookie, the install page is shown and the popup does not show again.
    const installPage = await anon.req({ path: '/extensions/tab-notes/install', headers: { Cookie: 'shop_policy=2' } });
    assert.equal(installPage.status, 200);
    assert.ok(installPage.text.includes('This installs in Napture'));
    assert.ok(!installPage.text.includes('data-policy-dialog'));
    const extAccepted = await anon.req({ path: '/extensions/tab-notes', headers: { Cookie: 'shop_policy=2' } });
    assert.equal(extAccepted.status, 200);
    assert.ok(extAccepted.text.includes('Install in Napture'));
    assert.ok(!extAccepted.text.includes('data-policy-dialog'));
    assert.ok(!extAccepted.text.includes('data-policy-install'));
    assert.ok(!extAccepted.text.includes('/policy.js'));

    // Admin pages stay clean.
    const adminPage = await admin.req({ path: '/admin/developers' });
    assert.equal(adminPage.status, 200);
    assert.ok(!adminPage.text.includes('data-policy-dialog'));
    assert.ok(!adminPage.text.includes('/policy.js'));
  } finally {
    await ctx.close();
  }
});

test('a policy version change shows the popup again for an old shop_policy cookie', async () => {
  const first = await startServer();
  const { client: admin, csrf: adminCsrf } = await bootAdmin(first);
  let second = null;
  try {
    const dev = createClient(first.port);
    await signupDeveloper(dev, { developer: { username: 'version_dev' } });
    const submitted = await publishAsDev(dev);
    assert.equal(submitted.status, 200);
    await approveSubmission(admin, adminCsrf, first.store.data.submissions[0].id);
    assert.equal(first.store.data.extensions[0].status, 'published');

    // The same shop data now runs with version 3 of the policy.
    await first.close();
    second = await startServer({
      dataDir: first.dataDir,
      env: { PRIVACY_VERSION: '3', PRIVACY_VERSION_DATE: 'February 1, 2027' }
    });
    const anon = createClient(second.port);
    const oldCookie = { Cookie: 'shop_policy=2' };

    // Version 2 cookie does not match version 3, so the popup shows again.
    const extPage = await anon.req({ path: '/extensions/tab-notes', headers: oldCookie });
    assert.equal(extPage.status, 200);
    assert.ok(extPage.text.includes('data-policy-install'));
    assert.ok(extPage.text.includes('data-policy-dialog'));
    assert.ok(extPage.text.includes('data-policy-version="3"'));
    assert.ok(extPage.text.includes('Version 3, February 1, 2027'));

    const installGate = await anon.req({ path: '/extensions/tab-notes/install', headers: oldCookie });
    assert.equal(installGate.status, 200);
    assert.ok(installGate.text.includes('data-policy-dialog'));
    assert.ok(installGate.text.includes('data-policy-version="3"'));
    assert.ok(!installGate.text.includes('This installs in Napture'));

    // The old version is refused; the new version sets the new cookie.
    const oldPost = await postForm(anon, '/extensions/tab-notes/install', { policyVersion: '2', policyAgreed: 'yes' });
    assert.equal(oldPost.status, 400);
    assert.equal(setCookieLine(oldPost), '');
    const newPost = await postForm(anon, '/extensions/tab-notes/install', { policyVersion: '3', policyAgreed: 'yes' });
    assert.equal(newPost.status, 303);
    assert.ok(setCookieLine(newPost).includes('shop_policy=3'));

    // With the current version cookie the popup does not show.
    const installPage = await anon.req({ path: '/extensions/tab-notes/install', headers: { Cookie: 'shop_policy=3' } });
    assert.equal(installPage.status, 200);
    assert.ok(installPage.text.includes('This installs in Napture'));
    assert.ok(!installPage.text.includes('data-policy-dialog'));
    const extPageNew = await anon.req({ path: '/extensions/tab-notes', headers: { Cookie: 'shop_policy=3' } });
    assert.equal(extPageNew.status, 200);
    assert.ok(!extPageNew.text.includes('data-policy-dialog'));
    assert.ok(!extPageNew.text.includes('data-policy-install'));
  } finally {
    if (second) await second.close();
    else await first.close();
  }
});
