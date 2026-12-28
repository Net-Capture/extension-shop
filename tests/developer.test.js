'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  makeExtensionZip,
  manifest,
  pngBuffer,
  webpBuffer,
  createClient,
  postForm,
  postMultipart,
  extractCsrf,
  extractSecret,
  startServer,
  completeSetup,
  loginAdmin,
  signupDeveloper,
  loginDeveloper,
  withPublishCsrf,
  makePasskeyFixture
} = require('./helpers');
const { totpCode } = require('../lib/totp');
const developersLib = require('../lib/developers');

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
  const setup = await completeSetup(client);
  const login = await loginAdmin(client, { code: totpCode(setup.secret, options.now ? options.now() : Date.now()) });
  assert.equal(login.res.status, 303);
  return { client, setup, csrf: extractCsrf(login.dashboard.text) };
}

async function publishAsDev(client, overrides = {}) {
  const payload = await withPublishCsrf(client, validPublish(overrides));
  return postMultipart(client, '/publish', payload);
}

async function approveSubmission(adminClient, adminCsrf, subId) {
  return postForm(adminClient, `/admin/submissions/${subId}/approve`, { _csrf: adminCsrf });
}

function jsonPost(client, requestPath, body) {
  return client.req({
    method: 'POST',
    path: requestPath,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
}

test('developer signup shows the auth ID once and login needs username, password and auth ID', async () => {
  const ctx = await startServer();
  const client = createClient(ctx.port);
  try {
    // Signup needs a CSRF token and validates input.
    const page = await client.req({ path: '/developer/signup' });
    assert.equal(page.status, 200);
    assert.ok(page.text.includes('Create a developer account'));
    assert.match(page.headers['x-robots-tag'], /noindex/);
    const noCsrf = await postForm(client, '/developer/signup', { username: 'someone', password: 'correct-horse-battery', confirmPassword: 'correct-horse-battery' });
    assert.equal(noCsrf.status, 403);
    const weak = await postForm(client, '/developer/signup', { _csrf: extractCsrf(page.text), username: 'x', password: 'short', confirmPassword: 'short' });
    assert.equal(weak.status, 400);

    const signup = await signupDeveloper(client, { email: 'dev@example.com' });
    assert.equal(signup.res.status, 200);
    assert.match(signup.authId, /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    assert.ok(signup.res.text.includes('Save this auth ID now. It will not be shown again.'));
    assert.ok(signup.res.text.includes('password manager or on your computer'));
    assert.equal(ctx.store.data.developers.length, 1);
    const dev = ctx.store.data.developers[0];
    assert.equal(dev.username, 'asuidev');
    assert.equal(dev.email, 'dev@example.com');
    assert.equal(dev.emailSubscribed, true);
    assert.equal(dev.status, 'active');
    assert.equal(dev.verified, false);
    assert.equal(dev.authIdEnabled, true);
    assert.ok(dev.authId && dev.authId.hash && dev.authId.salt);
    assert.ok(!JSON.stringify(dev).includes(signup.authId), 'auth ID must be stored hashed');
    assert.ok(dev.lastActiveAt);

    // Wrong username/password/auth ID combinations fail.
    const anon = createClient(ctx.port);
    const anonLoginPage = await anon.req({ path: '/developer/login' });
    const anonCsrf = extractCsrf(anonLoginPage.text);
    const missingAuth = await postForm(anon, '/developer/login', {
      _csrf: anonCsrf, username: 'asuidev', password: 'correct-horse-battery', authId: ''
    });
    assert.equal(missingAuth.status, 401);
    const wrongAuth = await postForm(anon, '/developer/login', {
      _csrf: anonCsrf, username: 'asuidev', password: 'correct-horse-battery', authId: 'AAAA-BBBB-CCCC-DDDD'
    });
    assert.equal(wrongAuth.status, 401);
    assert.ok(wrongAuth.text.includes('is not correct'));

    // Correct auth ID logs in and sets a separate developer cookie.
    const loggedIn = await postForm(anon, '/developer/login', {
      _csrf: anonCsrf, username: 'asuidev', password: 'correct-horse-battery', authId: signup.authId
    });
    assert.equal(loggedIn.status, 303);
    assert.equal(loggedIn.headers.location, '/developer');
    const setCookie = String(loggedIn.headers['set-cookie']);
    assert.match(setCookie, /^es_dev_session=/);
    assert.match(setCookie, /Path=\/developer/);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /Secure/);
    assert.match(setCookie, /SameSite=Strict/);
    const dashboard = await anon.req({ path: '/developer' });
    assert.equal(dashboard.status, 200);
    assert.ok(dashboard.text.includes('Hi, asuidev'));
    assert.ok(dashboard.text.includes('0 / 5'));

    // The developer session is not an admin session.
    const admin = await anon.req({ path: '/admin' });
    assert.equal(admin.status, 303);
    assert.equal(admin.headers.location, '/admin/setup');

    // Logout needs CSRF and ends the session.
    const devCsrf = extractCsrf(dashboard.text);
    const logoutNoCsrf = await postForm(anon, '/developer/logout', {});
    assert.equal(logoutNoCsrf.status, 403);
    const logout = await postForm(anon, '/developer/logout', { _csrf: devCsrf });
    assert.equal(logout.status, 303);
    assert.equal(logout.headers.location, '/developer/login');
    const afterLogout = await anon.req({ path: '/developer' });
    assert.equal(afterLogout.status, 303);
    assert.equal(afterLogout.headers.location, '/developer/login');
  } finally {
    await ctx.close();
  }
});

test('publishing needs a developer account and a valid auth ID can be turned off with a confirm popup', async () => {
  const ctx = await startServer();
  const client = createClient(ctx.port);
  try {
    // Logged out publish POST goes to the developer login.
    const anonPost = await postMultipart(client, '/publish', validPublish());
    assert.equal(anonPost.status, 303);
    assert.equal(anonPost.headers.location, '/developer/login');

    const signup = await signupDeveloper(client);
    // Logged in publish still needs the developer session CSRF token.
    const noCsrf = await postMultipart(client, '/publish', validPublish());
    assert.equal(noCsrf.status, 403);

    const settings = await client.req({ path: '/developer/settings' });
    assert.equal(settings.status, 200);
    assert.ok(settings.text.includes('/developer.js'));
    assert.ok(settings.text.includes('action="/developer/settings/auth-id/disable"'));
    assert.ok(settings.text.includes('data-confirm="Are you sure? You will log in with your username and password only, without the auth ID."'));
    const csrf = extractCsrf(settings.text);

    const badDisable = await postForm(client, '/developer/settings/auth-id/disable', {});
    assert.equal(badDisable.status, 403);
    const disabled = await postForm(client, '/developer/settings/auth-id/disable', { _csrf: csrf });
    assert.equal(disabled.status, 303);
    assert.equal(disabled.headers.location, '/developer/settings');
    const dev = ctx.store.data.developers[0];
    assert.equal(dev.authIdEnabled, false);
    assert.equal(dev.authId, null);
    const settingsAfter = await client.req({ path: '/developer/settings' });
    assert.ok(settingsAfter.text.includes('The auth ID is off.'));

    // Log out, then log in with username and password only.
    await postForm(client, '/developer/logout', { _csrf: csrf });
    const fresh = createClient(ctx.port);
    const login = await loginDeveloper(fresh, { authId: '' });
    assert.equal(login.res.status, 303);
    assert.equal(login.res.headers.location, '/developer');
    assert.equal((await fresh.req({ path: '/developer' })).status, 200);
    // The old auth ID is no longer stored or accepted as a factor.
    assert.equal(developersLib.verifyAuthId(ctx.store.data.developers[0], signup.authId), false);
  } finally {
    await ctx.close();
  }
});

test('each developer account can own up to 5 extensions', async () => {
  const ctx = await startServer();
  const client = createClient(ctx.port);
  try {
    await signupDeveloper(client);
    for (let i = 0; i < 5; i += 1) {
      const res = await publishAsDev(client, { fields: { name: `Limit Test ${i}`, version: '1.0.0' } });
      assert.equal(res.status, 200, `submission ${i + 1} should be accepted`);
    }
    assert.equal(ctx.store.data.submissions.length, 5);
    const sixth = await publishAsDev(client, { fields: { name: 'Limit Test 5', version: '1.0.0' } });
    assert.equal(sixth.status, 400);
    assert.ok(sixth.text.includes('up to 5 extensions'));
    assert.equal(ctx.store.data.submissions.length, 5);

    // The developer dashboard shows the limit and lists all five pending items.
    const dashboard = await client.req({ path: '/developer' });
    assert.ok(dashboard.text.includes('5 / 5'));
    assert.ok(dashboard.text.includes('Limit Test 4'));
    assert.ok(dashboard.text.includes('status-text--warning">Pending</span>'));
    assert.equal(dashboard.text.includes('nb-badge'), false);

    // Admin linking also respects the limit.
    const { client: admin, csrf: adminCsrf } = await bootAdmin(ctx);
    const manual = await postMultipart(admin, '/admin/published/new', {
      fields: {
        _csrf: adminCsrf, name: 'Admin Manual', author: 'Admin', bio: 'Manual extension bio',
        description: 'A manual extension created by the admin for the owner limit test.',
        category: 'Tools', version: '1.0.0', githubUrl: '', license: 'NONE', rights: 'yes'
      },
      files: [{ field: 'zip', filename: 'admin.zip', data: makeExtensionZip(), contentType: 'application/zip' }]
    });
    assert.equal(manual.status, 303);
    const ext = ctx.store.data.extensions[0];
    const devId = ctx.store.data.developers[0].id;
    const linkTooMany = await postMultipart(admin, `/admin/published/${ext.id}/edit`, {
      fields: {
        _csrf: adminCsrf, name: ext.name, author: ext.author, bio: ext.bio,
        description: ext.description, category: ext.category, version: ext.version,
        githubUrl: '', license: 'NONE', ownerId: devId
      }
    });
    assert.equal(linkTooMany.status, 400);
    assert.ok(linkTooMany.text.includes('already owns 5 extensions'));
    assert.equal(ctx.store.data.extensions[0].ownerId, null);
  } finally {
    await ctx.close();
  }
});

test('developers see and edit only their own extensions, and admin can link an owner', async () => {
  const ctx = await startServer();
  const { client: admin, csrf: adminCsrf } = await bootAdmin(ctx);
  const devA = createClient(ctx.port);
  const devB = createClient(ctx.port);
  try {
    const signupA = await signupDeveloper(devA, { developer: { username: 'dev_alpha' } });
    const signupB = await signupDeveloper(devB, { developer: { username: 'dev_beta' } });
    assert.equal(signupA.res.status, 200);
    assert.equal(signupB.res.status, 200);
    const accountA = ctx.store.data.developers.find((d) => d.username === 'dev_alpha');
    const accountB = ctx.store.data.developers.find((d) => d.username === 'dev_beta');

    // A publishes; admin approves. The extension is owned by A.
    const submit = await publishAsDev(devA);
    assert.equal(submit.status, 200);
    const sub = ctx.store.data.submissions[0];
    assert.equal(sub.developerId, accountA.id);
    const approve = await approveSubmission(admin, adminCsrf, sub.id);
    assert.equal(approve.status, 303);
    const ext = ctx.store.data.extensions[0];
    assert.equal(ext.ownerId, accountA.id);

    const detailA = await devA.req({ path: `/developer/extensions/${ext.id}` });
    assert.equal(detailA.status, 200);
    assert.ok(detailA.text.includes('Upload a new version'));

    // B cannot list, open or change A's extension.
    const dashB = await devB.req({ path: '/developer' });
    assert.equal(dashB.status, 200);
    assert.ok(!dashB.text.includes('Tab Notes'));
    const detailB = await devB.req({ path: `/developer/extensions/${ext.id}` });
    assert.equal(detailB.status, 404);
    const csrfB = extractCsrf(dashB.text);
    const editB = await postMultipart(devB, `/developer/extensions/${ext.id}/page`, {
      fields: {
        _csrf: csrfB, name: 'Hijacked', author: 'B', bio: 'Hijacked bio', description: 'Hijacked description long enough for validation.',
        category: 'Tools', githubUrl: '', license: 'NONE'
      }
    });
    assert.equal(editB.status, 404);
    assert.equal(ctx.store.data.extensions[0].name, 'Tab Notes');
    const versionB = await postMultipart(devB, `/developer/extensions/${ext.id}/version`, {
      fields: { _csrf: csrfB, version: '9.9.9', rights: 'yes' },
      files: [{ field: 'zip', filename: 'v.zip', data: makeExtensionZip(), contentType: 'application/zip' }]
    });
    assert.equal(versionB.status, 404);
    assert.equal(ctx.store.data.extensions[0].version, '1.2.0');
    assert.equal(ctx.store.data.submissions.length, 1);

    // B cannot open A's submission either.
    const subB = await devB.req({ path: `/developer/extensions/${sub.id}` });
    assert.equal(subB.status, 404);

    // Admin publishes an extension manually, then links it to B.
    const manual = await postMultipart(admin, '/admin/published/new', {
      fields: {
        _csrf: adminCsrf, name: 'Existing Tool', author: 'Admin', bio: 'An existing extension', description: 'An existing extension that was already in the shop before developers existed.',
        category: 'Tools', version: '1.0.0', githubUrl: '', license: 'MIT', rights: 'yes'
      },
      files: [{ field: 'zip', filename: 'existing.zip', data: makeExtensionZip(), contentType: 'application/zip' }]
    });
    assert.equal(manual.status, 303);
    const existing = ctx.store.data.extensions[1];
    assert.equal(existing.ownerId, null);

    // Not visible to B until linked.
    const beforeLink = await devB.req({ path: '/developer' });
    assert.ok(!beforeLink.text.includes('Existing Tool'));

    const link = await postMultipart(admin, `/admin/published/${existing.id}/edit`, {
      fields: {
        _csrf: adminCsrf, name: existing.name, author: existing.author, bio: existing.bio,
        description: existing.description, category: existing.category, version: existing.version,
        githubUrl: existing.githubUrl, license: existing.license, ownerId: accountB.id
      }
    });
    assert.equal(link.status, 303);
    assert.equal(ctx.store.data.extensions[1].ownerId, accountB.id);
    const dashBAfter = await devB.req({ path: '/developer' });
    assert.ok(dashBAfter.text.includes('Existing Tool'));
    const listPage = await admin.req({ path: '/admin/published' });
    assert.ok(listPage.text.includes('dev_beta'));
    assert.ok(listPage.text.includes('dev_alpha'));
    const editPage = await admin.req({ path: `/admin/published/${existing.id}/edit` });
    assert.ok(editPage.text.includes('Developer owner'));
    assert.ok(editPage.text.includes('value="' + accountB.id + '" selected'));

    // A can now open its own extension but not B's linked extension.
    assert.equal((await devA.req({ path: `/developer/extensions/${existing.id}` })).status, 404);
  } finally {
    await ctx.close();
  }
});

test('page edits go live right away, are logged for the admin, and can be reverted', async () => {
  const ctx = await startServer();
  const { client: admin, csrf: adminCsrf } = await bootAdmin(ctx);
  const dev = createClient(ctx.port);
  try {
    await signupDeveloper(dev, { developer: { username: 'editor_dev' } });
    const submit = await publishAsDev(dev);
    assert.equal(submit.status, 200);
    const sub = ctx.store.data.submissions[0];
    await approveSubmission(admin, adminCsrf, sub.id);
    const ext = ctx.store.data.extensions[0];
    const oldShot = ext.screenshots[0].file;
    const keptShot = ext.screenshots[1].file;

    const detail = await dev.req({ path: `/developer/extensions/${ext.id}` });
    assert.equal(detail.status, 200);
    const devCsrf = extractCsrf(detail.text);
    const edit = await postMultipart(dev, `/developer/extensions/${ext.id}/page`, {
      fields: {
        _csrf: devCsrf,
        name: 'Tab Notes New',
        author: 'Asumi Chan',
        bio: 'A brand new bio line',
        description: 'A brand new long description that is easily long enough for validation.',
        category: 'Tools',
        githubUrl: 'https://github.com/asumi/tab-notes',
        license: 'MIT',
        remove_screenshot: oldShot
      },
      files: [{ field: 'screenshots', filename: 'new.png', data: pngBuffer(), contentType: 'image/png' }]
    });
    assert.equal(edit.status, 303);
    assert.equal(edit.headers.location, `/developer/extensions/${ext.id}`);

    // Live at once on the extension record and the public page.
    assert.equal(ext.name, 'Tab Notes New');
    assert.equal(ext.bio, 'A brand new bio line');
    assert.equal(ext.category, 'Tools');
    assert.equal(ext.screenshots.length, 2);
    assert.equal(ctx.store.data.pageEdits.length, 1);
    const log = ctx.store.data.pageEdits[0];
    assert.equal(log.extensionId, ext.id);
    assert.equal(log.extensionName, 'Tab Notes New');
    assert.ok(log.developerId);
    assert.equal(log.developerUsername, 'editor_dev');
    assert.ok(log.changes.name && log.changes.name.from === 'Tab Notes' && log.changes.name.to === 'Tab Notes New');
    assert.ok(log.changes.bio && log.changes.description && log.changes.category && log.changes.license && log.changes.githubUrl);
    assert.ok(log.changes.screenshots);
    assert.equal(log.revertedAt, null);
    const publicPage = await admin.req({ path: '/extensions/tab-notes' });
    assert.ok(publicPage.text.includes('Tab Notes New'));
    assert.ok(publicPage.text.includes('A brand new bio line'));
    assert.equal(fs.existsSync(path.join(ctx.dataDir, 'uploads', oldShot)), false);
    const newShotFile = ext.screenshots.find((shot) => shot.file !== keptShot).file;
    assert.ok(fs.existsSync(path.join(ctx.dataDir, 'uploads', newShotFile)));

    // Admin sees the edit with the developer and what changed.
    const editsPage = await admin.req({ path: '/admin/page-edits' });
    assert.equal(editsPage.status, 200);
    assert.ok(editsPage.text.includes('Page edits'));
    assert.ok(editsPage.text.includes('editor_dev'));
    assert.ok(editsPage.text.includes('Tab Notes New'));
    assert.ok(editsPage.text.includes('Title:'));
    assert.ok(editsPage.text.includes('A brand new bio line'));
    assert.ok(editsPage.text.includes('Revert'));

    // Revert needs CSRF.
    const noCsrf = await postForm(admin, `/admin/page-edits/${log.id}/revert`, {});
    assert.equal(noCsrf.status, 403);
    assert.equal(ext.name, 'Tab Notes New');
    const revert = await postForm(admin, `/admin/page-edits/${log.id}/revert`, { _csrf: adminCsrf });
    assert.equal(revert.status, 303);
    assert.equal(revert.headers.location, '/admin/page-edits');
    assert.equal(ext.name, 'Tab Notes');
    assert.equal(ext.bio, 'Quick notes in every tab');
    assert.equal(ext.category, 'Productivity');
    assert.equal(ext.screenshots.length, 2);
    assert.ok(ext.screenshots.some((shot) => shot.file === oldShot));
    assert.ok(!ext.screenshots.some((shot) => shot.file === newShotFile));
    assert.equal(fs.existsSync(path.join(ctx.dataDir, 'uploads', newShotFile)), false);
    assert.ok(log.revertedAt);
    const publicAfter = await admin.req({ path: '/extensions/tab-notes' });
    assert.ok(publicAfter.text.includes('Tab Notes'));
    assert.ok(!publicAfter.text.includes('Tab Notes New'));
    const editsAfter = await admin.req({ path: '/admin/page-edits' });
    assert.ok(editsAfter.text.includes('reverted'));
    // A second revert is refused.
    const revertAgain = await postForm(admin, `/admin/page-edits/${log.id}/revert`, { _csrf: adminCsrf });
    assert.equal(revertAgain.status, 303);
    assert.ok((await admin.req({ path: '/admin/page-edits' })).text.includes('already reverted'));
  } finally {
    await ctx.close();
  }
});

test('new versions need approval, and a verified developer publishes versions without approval', async () => {
  const ctx = await startServer();
  const { client: admin, csrf: adminCsrf } = await bootAdmin(ctx);
  const dev = createClient(ctx.port);
  try {
    await signupDeveloper(dev, { developer: { username: 'version_dev' } });
    const firstZip = makeExtensionZip();
    const submit = await publishAsDev(dev, { zip: firstZip });
    assert.equal(submit.status, 200);
    const sub = ctx.store.data.submissions[0];
    await approveSubmission(admin, adminCsrf, sub.id);
    const ext = ctx.store.data.extensions[0];
    const devAccount = ctx.store.data.developers[0];
    assert.equal(ext.version, '1.2.0');
    const firstZipFile = ext.zipFile;

    const detail = await dev.req({ path: `/developer/extensions/${ext.id}` });
    assert.ok(detail.text.includes('goes to the admin review queue'));
    const devCsrf = extractCsrf(detail.text);
    const secondZip = makeExtensionZip({ manifest: manifest({ version: '1.3.0' }) });
    const versionPost = (zip, version) => postMultipart(dev, `/developer/extensions/${ext.id}/version`, {
      fields: { _csrf: devCsrf, version, rights: 'yes' },
      files: [{ field: 'zip', filename: 'update.zip', data: zip, contentType: 'application/zip' }]
    });

    const sent = await versionPost(secondZip, '1.3.0');
    assert.equal(sent.status, 303);
    assert.equal(ctx.store.data.submissions.length, 2);
    const versionSub = ctx.store.data.submissions[1];
    assert.equal(versionSub.kind, 'version');
    assert.equal(versionSub.status, 'pending');
    assert.equal(versionSub.extensionId, ext.id);
    assert.equal(versionSub.developerId, devAccount.id);
    assert.equal(versionSub.data.version, '1.3.0');
    // Not live yet; another version while one is waiting is refused.
    assert.equal(ext.version, '1.2.0');
    assert.equal(ext.zipFile, firstZipFile);
    const again = await versionPost(makeExtensionZip(), '1.3.1');
    assert.equal(again.status, 400);
    assert.ok(again.text.includes('already waiting'));
    assert.equal(ctx.store.data.submissions.length, 2);
    const dash = await dev.req({ path: '/developer' });
    assert.ok(dash.text.includes('New version waiting for review'));

    // Admin sees the request with the developer and can approve it.
    const list = await admin.req({ path: '/admin/submissions' });
    assert.ok(list.text.includes('version_dev'));
    assert.ok(list.text.includes('version'));
    const adminDetail = await admin.req({ path: `/admin/submissions/${versionSub.id}` });
    assert.ok(adminDetail.text.includes('Version update'));
    assert.ok(adminDetail.text.includes('version_dev'));
    const approve = await approveSubmission(admin, adminCsrf, versionSub.id);
    assert.equal(approve.status, 303);
    assert.equal(versionSub.status, 'approved');
    assert.equal(ext.version, '1.3.0');
    assert.equal(ext.zipFile, versionSub.data.zipFile);
    assert.equal(ext.manifestVersion, '1.3.0');
    assert.equal(fs.existsSync(path.join(ctx.dataDir, 'uploads', firstZipFile)), false);
    const download = await dev.req({ path: '/api/extensions/tab-notes/zip' });
    assert.deepEqual(download.buffer, secondZip);

    // Admin verifies the developer.
    const devPage = await admin.req({ path: '/admin/developers' });
    assert.equal(devPage.status, 200);
    assert.ok(devPage.text.includes('version_dev'));
    assert.ok(devPage.text.includes('Verify developer'));
    const noCsrf = await postForm(admin, `/admin/developers/${devAccount.id}/verify`, {});
    assert.equal(noCsrf.status, 403);
    const verify = await postForm(admin, `/admin/developers/${devAccount.id}/verify`, { _csrf: adminCsrf });
    assert.equal(verify.status, 303);
    assert.equal(devAccount.verified, true);
    const devPageAfter = await admin.req({ path: '/admin/developers' });
    assert.ok(devPageAfter.text.includes('verified'));
    assert.ok(devPageAfter.text.includes('Unverify'));
    const publishedList = await admin.req({ path: '/admin/published' });
    assert.ok(publishedList.text.includes('version_dev'));

    // Verified developer: a new version is live at once, with the same checks.
    const badZip = await versionPost(makeExtensionZip({ manifest: manifest({ manifest_version: 2 }) }), '1.4.0');
    assert.equal(badZip.status, 400);
    assert.ok(badZip.text.includes('Manifest V3'));
    const thirdZip = makeExtensionZip({ manifest: manifest({ version: '1.4.0' }) });
    const live = await versionPost(thirdZip, '1.4.0');
    assert.equal(live.status, 303);
    assert.equal(ctx.store.data.submissions.length, 2, 'verified versions do not enter the queue');
    const secondZipFile = versionSub.data.zipFile;
    assert.equal(ext.version, '1.4.0');
    assert.notEqual(ext.zipFile, secondZipFile);
    assert.equal(ext.manifestVersion, '1.4.0');
    assert.equal(fs.existsSync(path.join(ctx.dataDir, 'uploads', secondZipFile)), false);
    const downloadLive = await dev.req({ path: '/api/extensions/tab-notes/zip' });
    assert.deepEqual(downloadLive.buffer, thirdZip);
    const devDetailLive = await dev.req({ path: `/developer/extensions/${ext.id}` });
    assert.ok(devDetailLive.text.includes('live'));

    // Admin can unverify the developer again.
    const unverify = await postForm(admin, `/admin/developers/${devAccount.id}/verify`, { _csrf: adminCsrf });
    assert.equal(unverify.status, 303);
    assert.equal(devAccount.verified, false);
  } finally {
    await ctx.close();
  }
});

test('developers can add a passkey and log in with it', async () => {
  const ctx = await startServer();
  const dev = createClient(ctx.port);
  try {
    await signupDeveloper(dev, { developer: { username: 'passkey_dev' } });
    const settings = await dev.req({ path: '/developer/settings' });
    assert.equal(settings.status, 200);
    assert.ok(settings.text.includes('data-passkey-register'));
    const csrf = extractCsrf(settings.text);
    const registered = await jsonPost(dev, '/developer/passkeys/register/options', { _csrf: 'bad' });
    assert.equal(registered.status, 403);

    const optionsRes = await jsonPost(dev, '/developer/passkeys/register/options', { _csrf: csrf });
    assert.equal(optionsRes.status, 200);
    assert.equal(optionsRes.json.rp.id, 'shop.napture.xyz');
    assert.ok(optionsRes.json.challenge);
    const fixture = makePasskeyFixture();
    const reg = fixture.registration(optionsRes.json.challenge);
    const saved = await jsonPost(dev, '/developer/passkeys/register', {
      _csrf: csrf, name: 'Laptop', transports: ['internal'], response: reg
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.json.ok, true);
    const account = ctx.store.data.developers[0];
    assert.equal(account.passkeys.length, 1);
    assert.equal(account.passkeys[0].id, fixture.credentialId);
    assert.ok(account.passkeys[0].publicKeyJwk && account.passkeys[0].publicKeyJwk.kty === 'EC');
    // A second passkey with the same credential is refused.
    const dupOptions = await jsonPost(dev, '/developer/passkeys/register/options', { _csrf: csrf });
    const dup = await jsonPost(dev, '/developer/passkeys/register', {
      _csrf: csrf, name: 'Dup', response: fixture.registration(dupOptions.json.challenge)
    });
    assert.equal(dup.status, 409);

    // Logout and sign in with the passkey.
    await postForm(dev, '/developer/logout', { _csrf: csrf });
    const anon = createClient(ctx.port);
    const loginPage = await anon.req({ path: '/developer/login' });
    const loginCsrf = extractCsrf(loginPage.text);
    assert.ok(loginPage.text.includes('data-passkey-login'));
    const loginOptions = await jsonPost(anon, '/developer/passkeys/login/options', { _csrf: loginCsrf, username: 'passkey_dev' });
    assert.equal(loginOptions.status, 200);
    assert.equal(loginOptions.json.allowCredentials.length, 1);
    assert.equal(loginOptions.json.allowCredentials[0].id, fixture.credentialId);

    // Wrong origin fails.
    const badOrigin = fixture.assertion(loginOptions.json.challenge, { origin: 'https://evil.example' });
    const bad = await jsonPost(anon, '/developer/passkeys/login', { _csrf: loginCsrf, username: 'passkey_dev', response: badOrigin });
    assert.equal(bad.status, 401);
    assert.equal((await anon.req({ path: '/developer' })).status, 303);

    const options2 = await jsonPost(anon, '/developer/passkeys/login/options', { _csrf: loginCsrf, username: 'passkey_dev' });
    const assertion = fixture.assertion(options2.json.challenge, { signCount: 1 });
    const ok = await jsonPost(anon, '/developer/passkeys/login', { _csrf: loginCsrf, username: 'passkey_dev', response: assertion });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.ok, true);
    assert.equal(ok.json.redirect, '/developer');
    const dash = await anon.req({ path: '/developer' });
    assert.equal(dash.status, 200);
    assert.ok(dash.text.includes('Hi, passkey_dev'));
    assert.equal(account.passkeys[0].counter, 1);

    // The passkey can be removed from account settings.
    const dashCsrf = extractCsrf(dash.text);
    const settings2 = await anon.req({ path: '/developer/settings' });
    assert.ok(settings2.text.includes('Laptop'));
    const settingsCsrf = extractCsrf(settings2.text);
    assert.equal(dashCsrf.length > 0, true);
    const removed = await postForm(anon, '/developer/passkeys/delete', { _csrf: settingsCsrf, id: fixture.credentialId });
    assert.equal(removed.status, 303);
    assert.equal(ctx.store.data.developers[0].passkeys.length, 0);
  } finally {
    await ctx.close();
  }
});

test('developers can turn on TOTP 2FA and manage their optional email and subscription', async () => {
  const clock = { t: Date.parse('2026-12-27T12:00:00Z') };
  const ctx = await startServer({ now: () => clock.t });
  const dev = createClient(ctx.port);
  try {
    // Signup without an email keeps the subscription off.
    const signup = await signupDeveloper(dev);
    assert.equal(signup.res.status, 200);
    assert.equal(ctx.store.data.developers[0].email, '');
    assert.equal(ctx.store.data.developers[0].emailSubscribed, false);

    const settings = await dev.req({ path: '/developer/settings' });
    const csrf = extractCsrf(settings.text);
    const begin = await postForm(dev, '/developer/settings/totp/begin', { _csrf: csrf });
    assert.equal(begin.status, 303);
    const setupPage = await dev.req({ path: '/developer/settings' });
    const secret = extractSecret(setupPage.text);
    assert.ok(setupPage.text.includes('<svg'));
    const wrongCode = await postForm(dev, '/developer/settings/totp/confirm', { _csrf: csrf, totpCode: '000000' });
    assert.equal(wrongCode.status, 400);
    const code = totpCode(secret, clock.t);
    const confirmed = await postForm(dev, '/developer/settings/totp/confirm', { _csrf: csrf, totpCode: code });
    assert.equal(confirmed.status, 303);
    assert.equal(ctx.store.data.developers[0].totp.confirmed, true);
    assert.equal(ctx.store.data.developers[0].totp.secret, secret);

    // Email settings: invalid address is refused, a valid one subscribes.
    const badEmail = await postForm(dev, '/developer/settings/email', { _csrf: csrf, email: 'nope', emailSubscribed: 'yes' });
    assert.equal(badEmail.status, 400);
    const email = await postForm(dev, '/developer/settings/email', { _csrf: csrf, email: 'dev@example.com', emailSubscribed: 'yes' });
    assert.equal(email.status, 303);
    assert.equal(ctx.store.data.developers[0].email, 'dev@example.com');
    assert.equal(ctx.store.data.developers[0].emailSubscribed, true);
    const unsub = await postForm(dev, '/developer/settings/email', { _csrf: csrf, email: 'dev@example.com' });
    assert.equal(unsub.status, 303);
    assert.equal(ctx.store.data.developers[0].email, 'dev@example.com');
    assert.equal(ctx.store.data.developers[0].emailSubscribed, false);
    const settingsAfter = await dev.req({ path: '/developer/settings' });
    assert.equal(settingsAfter.text.includes('nb-badge'), false);
    assert.ok(settingsAfter.text.includes('class="status-text'));

    // With 2FA on, login needs the 6 digit code as well as the auth ID.
    await postForm(dev, '/developer/logout', { _csrf: csrf });
    const fresh = createClient(ctx.port);
    const loginPage = await fresh.req({ path: '/developer/login' });
    const loginCsrf = extractCsrf(loginPage.text);
    const noCode = await postForm(fresh, '/developer/login', {
      _csrf: loginCsrf, username: 'asuidev', password: 'correct-horse-battery', authId: signup.authId
    });
    assert.equal(noCode.status, 401);
    const withCode = await postForm(fresh, '/developer/login', {
      _csrf: loginCsrf, username: 'asuidev', password: 'correct-horse-battery', authId: signup.authId, code: totpCode(secret, clock.t)
    });
    assert.equal(withCode.status, 303);

    // Turning 2FA off lets login work without a code again.
    const dash = await fresh.req({ path: '/developer' });
    const freshCsrf = extractCsrf(dash.text);
    const disable = await postForm(fresh, '/developer/settings/totp/disable', { _csrf: freshCsrf });
    assert.equal(disable.status, 303);
    assert.equal(ctx.store.data.developers[0].totp.confirmed, false);
    await postForm(fresh, '/developer/logout', { _csrf: freshCsrf });
    const fresh2 = createClient(ctx.port);
    const login2 = await loginDeveloper(fresh2, { authId: signup.authId });
    assert.equal(login2.res.status, 303);
  } finally {
    await ctx.close();
  }
});

test('extensions use the username as first author, support co-authors and verified checkmarks, and can be saved as drafts', async () => {
  const ctx = await startServer();
  const dev = createClient(ctx.port);
  try {
    await signupDeveloper(dev, { email: 'dev@example.com' });
    const newPage = await dev.req({ path: '/developer/new' });
    assert.equal(newPage.status, 200);
    assert.ok(newPage.text.includes('Co-authors'));
    assert.ok(newPage.text.includes('Your username (asuidev) is the first author.'));
    assert.ok(newPage.text.includes('name="intent" value="draft"'));
    assert.ok(newPage.text.includes('name="emailPublic"'));
    assert.ok(newPage.text.includes('data-shot-input'));
    assert.ok(newPage.text.includes('data-shot-carousel'));
    assert.ok(newPage.text.includes('/screenshots.js'));
    const csrf = extractCsrf(newPage.text);
    const publishPage = await dev.req({ path: '/publish' });
    assert.ok(publishPage.text.includes('data-shot-carousel'));
    assert.ok(publishPage.text.includes('/screenshots.js'));
    assert.ok(publishPage.text.includes('name="emailPublic"'));

    // The author field is optional. Saving as a draft keeps it out of the admin queue.
    const draft = await postMultipart(dev, '/developer/new', {
      fields: {
        _csrf: csrf,
        intent: 'draft',
        name: 'Draft Tool',
        author: '',
        email: 'dev@example.com',
        bio: 'Draft bio line',
        description: 'A draft extension description that is long enough to pass validation checks.',
        category: 'Tools',
        version: '1.0.0',
        rights: 'yes',
        website: ''
      },
      files: [{ field: 'zip', filename: 'draft.zip', data: makeExtensionZip(), contentType: 'application/zip' }]
    });
    assert.equal(draft.status, 303);
    assert.match(draft.headers.location, /^\/developer\/extensions\/[a-f0-9]+$/);
    const draftId = draft.headers.location.split('/').pop();
    const draftSub = ctx.store.data.submissions[0];
    assert.equal(draftSub.status, 'draft');
    assert.equal(draftSub.data.author, 'asuidev');

    const { client: admin, csrf: adminCsrf } = await bootAdmin(ctx);
    const adminList = await admin.req({ path: '/admin/submissions' });
    assert.equal(adminList.text.includes('Draft Tool'), false);
    assert.equal((await admin.req({ path: `/admin/submissions/${draftId}` })).status, 404);

    const dash = await dev.req({ path: '/developer' });
    assert.ok(dash.text.includes('Draft Tool'));
    assert.ok(dash.text.includes('draft'));
    const draftDetail = await dev.req({ path: `/developer/extensions/${draftId}` });
    assert.equal(draftDetail.status, 200);
    assert.ok(draftDetail.text.includes('Submit for review'));

    // Edit the draft, add co-authors separated by commas and submit it for review.
    const devCsrf = extractCsrf(draftDetail.text);
    const submitted = await postMultipart(dev, `/developer/extensions/${draftId}/page`, {
      fields: {
        _csrf: devCsrf,
        intent: 'submit',
        name: 'Draft Tool',
        author: 'Asumi Chan, asuidev, Bob',
        emailPublic: 'yes',
        bio: 'Draft bio line',
        description: 'A draft extension description that is long enough to pass validation checks.',
        category: 'Tools',
        version: '1.0.0',
        githubUrl: '',
        license: 'MIT'
      },
      files: []
    });
    assert.equal(submitted.status, 303);
    assert.equal(draftSub.status, 'pending');
    assert.equal(draftSub.data.author, 'asuidev, Asumi Chan, Bob');
    assert.equal(draftSub.data.emailPublic, true);

    const approve = await approveSubmission(admin, adminCsrf, draftId);
    assert.equal(approve.status, 303);
    const ext = ctx.store.data.extensions[0];
    assert.equal(ext.author, 'asuidev, Asumi Chan, Bob');
    assert.equal(ext.emailPublic, true);

    // No checkmark before verification. The public contact email appears when opted in.
    const publicPage = await admin.req({ path: '/extensions/draft-tool' });
    assert.equal(publicPage.status, 200);
    assert.ok(publicPage.text.includes('asuidev'));
    assert.ok(publicPage.text.includes('Asumi Chan'));
    assert.ok(publicPage.text.includes('Bob'));
    assert.ok(publicPage.text.includes('mailto:dev@example.com'));
    assert.equal(publicPage.text.includes('author-verified'), false);

    // The developer can turn the public contact email back off.
    const extDetail = await dev.req({ path: `/developer/extensions/${ext.id}` });
    const extCsrf = extractCsrf(extDetail.text);
    assert.ok(extDetail.text.includes('Show contact email (dev@example.com) on the extension page'));
    assert.ok(extDetail.text.includes('data-shot-carousel'));
    const hideEmail = await postMultipart(dev, `/developer/extensions/${ext.id}/page`, {
      fields: {
        _csrf: extCsrf,
        name: ext.name,
        author: ext.author,
        bio: ext.bio,
        description: ext.description,
        category: ext.category,
        githubUrl: ext.githubUrl,
        license: ext.license
      },
      files: []
    });
    assert.equal(hideEmail.status, 303);
    assert.equal(ext.emailPublic, false);
    assert.equal((await admin.req({ path: '/extensions/draft-tool' })).text.includes('mailto:dev@example.com'), false);

    // A verified developer gets a checkmark beside their author name on the page and cards.
    const account = ctx.store.data.developers[0];
    const verify = await postForm(admin, `/admin/developers/${account.id}/verify`, { _csrf: adminCsrf });
    assert.equal(verify.status, 303);
    assert.equal(account.verified, true);
    const verifiedPage = await admin.req({ path: '/extensions/draft-tool' });
    assert.match(verifiedPage.text, /asuidev<\/strong><span class="author-verified"/);
    const browse = await admin.req({ path: '/extensions' });
    assert.match(browse.text, /asuidev<\/strong><span class="author-verified"/);
    assert.ok(verifiedPage.text.includes('/gallery.js'));

    // The dashboard shows an Unpublish control for live extensions.
    const dashLive = await dev.req({ path: '/developer' });
    assert.ok(dashLive.text.includes(`/developer/extensions/${ext.id}/unpublish`));
    assert.ok(dashLive.text.includes('>Unpublish</button>'));
    assert.equal(dashLive.text.includes('nb-badge'), false);
    const detailLive = await dev.req({ path: `/developer/extensions/${ext.id}` });
    assert.equal(detailLive.text.includes('nb-badge'), false);
    assert.ok(detailLive.text.includes('status-text--success">Live</span>'));

    // The developer can unpublish the extension and publish it again.
    const unpublish = await postForm(dev, `/developer/extensions/${ext.id}/unpublish`, { _csrf: extCsrf });
    assert.equal(unpublish.status, 303);
    assert.equal(ext.status, 'unpublished');
    assert.equal(ext.draftReason, 'developer');
    assert.equal((await admin.req({ path: '/extensions/draft-tool' })).status, 404);
    const dashUnpublished = await dev.req({ path: '/developer' });
    assert.ok(dashUnpublished.text.includes('Unpublished by you. Open it to publish again.'));
    assert.ok(dashUnpublished.text.includes(`/developer/extensions/${ext.id}/publish`));
    assert.ok(dashUnpublished.text.includes('>Publish again</button>'));
    const devUnpublishedPage = await dev.req({ path: `/developer/extensions/${ext.id}` });
    assert.ok(devUnpublishedPage.text.includes('Publish extension again'));
    const republish = await postForm(dev, `/developer/extensions/${ext.id}/publish`, { _csrf: extractCsrf(devUnpublishedPage.text) });
    assert.equal(republish.status, 303);
    assert.equal(ext.status, 'published');
    assert.equal(ext.draftReason, '');
    assert.equal((await admin.req({ path: '/extensions/draft-tool' })).status, 200);
  } finally {
    await ctx.close();
  }
});

test('auth ID helpers make, normalize and verify random auth IDs', () => {
  const id = developersLib.generateAuthId();
  assert.match(id, /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  assert.equal(developersLib.normalizeAuthId(id.toLowerCase().replace(/-/g, ' ')), developersLib.normalizeAuthId(id));
  assert.equal(developersLib.normalizeAuthId('too-short'), null);
  const { plain, stored } = developersLib.createAuthId();
  const developer = { authId: stored, authIdEnabled: true };
  assert.equal(developersLib.verifyAuthId(developer, plain), true);
  assert.equal(developersLib.verifyAuthId(developer, plain.toLowerCase().replace(/-/g, '')), true);
  assert.equal(developersLib.verifyAuthId(developer, 'AAAA-BBBB-CCCC-DDDD'), false);
  assert.equal(developersLib.verifyAuthId(developer, ''), false);
});
