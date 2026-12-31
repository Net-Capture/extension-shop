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
  loginDeveloper,
  withPublishCsrf
} = require('./helpers');
const { totpCode } = require('../lib/totp');

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse('2026-12-27T12:00:00.000Z');
const LIFECYCLE_ENV = {
  DEVELOPER_WARNING_DAYS: '10',
  DEVELOPER_DEACTIVATE_DAYS: '20',
  DEVELOPER_DELETE_DAYS: '30'
};

function makeLogger(logs) {
  return {
    log: (...parts) => logs.push(parts.join(' ')),
    error: (...parts) => logs.push(`ERROR ${parts.join(' ')}`)
  };
}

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

async function bootAdmin(ctx, getNow) {
  const client = createClient(ctx.port);
  const setup = await completeSetup(client, { now: getNow });
  const login = await loginAdmin(client, { code: totpCode(setup.secret, getNow()) });
  assert.equal(login.res.status, 303);
  return { client, setup, csrf: extractCsrf(login.dashboard.text) };
}

async function reloginAdmin(client, setup, nowMs) {
  const login = await loginAdmin(client, { code: totpCode(setup.secret, nowMs) });
  assert.equal(login.res.status, 303);
  return extractCsrf(login.dashboard.text);
}

async function publishAsDev(client, overrides = {}) {
  const payload = await withPublishCsrf(client, validPublish(overrides));
  return postMultipart(client, '/publish', payload);
}

async function approveSubmission(adminClient, adminCsrf, subId) {
  const res = await postForm(adminClient, `/admin/submissions/${subId}/approve`, { _csrf: adminCsrf });
  assert.equal(res.status, 303);
}

async function setupPublished(ctx, admin, adminCsrf, { username, email = 'dev@example.com' } = {}) {
  const devClient = createClient(ctx.port);
  const signup = await signupDeveloper(devClient, { developer: { username }, email });
  assert.equal(signup.res.status, 200);
  const submit = await publishAsDev(devClient);
  assert.equal(submit.status, 200);
  const sub = ctx.store.data.submissions[ctx.store.data.submissions.length - 1];
  await approveSubmission(admin, adminCsrf, sub.id);
  const ext = ctx.store.data.extensions[ctx.store.data.extensions.length - 1];
  const account = ctx.store.data.developers.find((dev) => dev.username === username);
  return { devClient, signup, ext, account };
}

function reactivateTokenFrom(html) {
  const match = /\/developer\/reactivate\?token=([^"&\s<]+)/.exec(html);
  assert.ok(match, 'email has a reactivate link');
  return { token: decodeURIComponent(match[1]), encoded: match[1] };
}

test('lastActiveAt updates on every developer login and dashboard load', async () => {
  let clock = T0;
  const ctx = await startServer({ now: () => clock });
  await ctx.server.lifecycleReady;
  try {
    const first = createClient(ctx.port);
    const signup = await signupDeveloper(first, { developer: { username: 'active_dev' } });
    const account = ctx.store.data.developers.find((dev) => dev.username === 'active_dev');
    assert.equal(account.lastActiveAt, new Date(T0).toISOString());

    // Login resets the timer.
    clock = T0 + 2 * 60 * 60 * 1000;
    const client = createClient(ctx.port);
    const login = await loginDeveloper(client, { username: 'active_dev', authId: signup.authId });
    assert.equal(login.res.status, 303);
    assert.equal(account.lastActiveAt, new Date(clock).toISOString());

    // A dashboard page load resets the timer.
    clock += 3 * 60 * 60 * 1000;
    const dash = await client.req({ path: '/developer' });
    assert.equal(dash.status, 200);
    assert.equal(account.lastActiveAt, new Date(clock).toISOString());

    // A dashboard action resets the timer too.
    clock += 2 * 60 * 60 * 1000;
    const settings = await client.req({ path: '/developer/settings' });
    assert.equal(settings.status, 200);
    assert.equal(account.lastActiveAt, new Date(clock).toISOString());
  } finally {
    await ctx.close();
  }
});

test('closing warning is sent once after the warning window and does not repeat', async () => {
  let clock = T0;
  const logs = [];
  const ctx = await startServer({ now: () => clock, env: LIFECYCLE_ENV, logger: makeLogger(logs) });
  await ctx.server.lifecycleReady;
  try {
    const devClient = createClient(ctx.port);
    await signupDeveloper(devClient, { developer: { username: 'idle_dev' }, email: 'idle@example.com' });
    const account = ctx.store.data.developers.find((dev) => dev.username === 'idle_dev');

    // Before 10 days idle: nothing.
    clock = T0 + 9 * DAY;
    await ctx.server.runDeveloperLifecycle();
    assert.equal(ctx.store.data.email.queue.length, 0);
    assert.equal(account.status, 'active');
    assert.equal(account.warningSentAt, '');

    // At 10 days idle: one closing warning with a reactivate link.
    clock = T0 + 10 * DAY;
    await ctx.server.runDeveloperLifecycle();
    assert.equal(account.status, 'active');
    assert.ok(account.warningSentAt);
    const queue = ctx.store.data.email.queue;
    assert.equal(queue.length, 1);
    assert.equal(queue[0].type, 'closing_warning');
    assert.equal(queue[0].to, 'idle@example.com');
    assert.ok(queue[0].subject.includes('will be deactivated'));
    assert.ok(queue[0].html.includes('/developer/reactivate?token='));
    assert.ok(queue[0].html.includes('Jan 16, 2027'));
    assert.ok(logs.some((line) => line.includes('Developer closing warning saved') && line.includes('idle_dev')));

    // The daily check after that does not send the warning again.
    clock = T0 + 11 * DAY;
    await ctx.server.runDeveloperLifecycle();
    assert.equal(ctx.store.data.email.queue.length, 1);
    assert.equal(account.status, 'active');
  } finally {
    await ctx.close();
  }
});

test('deactivation moves extensions to draft, hides them, and the reactivate link restores the account', async () => {
  let clock = T0;
  const ctx = await startServer({ now: () => clock, env: LIFECYCLE_ENV });
  await ctx.server.lifecycleReady;
  const { client: admin, setup } = await bootAdmin(ctx, () => clock);
  let adminCsrf = extractCsrf((await admin.req({ path: '/admin' })).text);
  try {
    const { devClient, ext, account } = await setupPublished(ctx, admin, adminCsrf, { username: 'deact_dev', email: 'deact@example.com' });
    const anon = createClient(ctx.port);
    assert.equal((await anon.req({ path: '/extensions/tab-notes' })).status, 200);
    assert.equal((await anon.req({ path: '/api/extensions/tab-notes/zip' })).status, 200);

    // At 20 days idle the account is deactivated and the extension goes to draft.
    clock = T0 + 20 * DAY;
    await ctx.server.runDeveloperLifecycle();
    assert.equal(account.status, 'deactivated');
    assert.ok(account.deactivatedAt);
    assert.equal(account.warningSentAt, '');
    assert.equal(ext.status, 'unpublished');
    assert.equal(ext.draftReason, 'deactivation');
    assert.equal(ext.ownerId, account.id);

    const queue = ctx.store.data.email.queue;
    assert.equal(queue.length, 3);
    assert.equal(queue[0].type, 'new_submission');
    assert.equal(queue[0].to, 'nebuff@proton.me');
    assert.equal(queue[1].type, 'submission_approved');
    const deactivatedEmail = queue.find((item) => item.type === 'deactivated');
    assert.ok(deactivatedEmail);
    assert.ok(deactivatedEmail.subject.includes('was deactivated'));
    assert.ok(deactivatedEmail.html.includes('moved to draft'));

    // Hidden from the public shop and the old session no longer works.
    assert.equal((await anon.req({ path: '/extensions/tab-notes' })).status, 404);
    assert.equal((await anon.req({ path: '/api/extensions/tab-notes/zip' })).status, 404);
    assert.ok(!(await anon.req({ path: '/extensions' })).text.includes('Tab Notes'));
    const oldSession = await devClient.req({ path: '/developer' });
    assert.equal(oldSession.status, 303);
    assert.ok(oldSession.headers.location.startsWith('/developer/login'));

    // Admin sees the status, the draft reason, and a Reactivate button.
    adminCsrf = await reloginAdmin(admin, setup, clock);
    const devPage = await admin.req({ path: '/admin/developers' });
    assert.equal(devPage.status, 200);
    assert.ok(devPage.text.includes('deactivated'));
    assert.ok(devPage.text.includes(`/admin/developers/${account.id}/reactivate`));
    assert.ok(devPage.text.includes('In draft from deactivation: Tab Notes'));
    assert.ok(devPage.text.includes('Dec 27, 2026'));
    const publishedPage = await admin.req({ path: '/admin/published' });
    assert.ok(publishedPage.text.includes('draft from deactivation'));

    // Bad and expired links give a clear error page.
    const bad = await anon.req({ path: '/developer/reactivate?token=not-a-token' });
    assert.equal(bad.status, 400);
    assert.ok(bad.text.includes('not valid or has expired'));
    const expiredToken = ctx.server.emailService.signToken(account.id, 'reactivate', { expiresAt: clock + 1000 });
    clock += 2000;
    const expired = await anon.req({ path: `/developer/reactivate?token=${encodeURIComponent(expiredToken)}` });
    assert.equal(expired.status, 400);
    assert.ok(expired.text.includes('not valid or has expired'));
    clock -= 2000;

    // Valid link: confirm page, then POST reactivates and logs the developer in.
    const { token, encoded } = reactivateTokenFrom(deactivatedEmail.html);
    const confirm = await anon.req({ path: `/developer/reactivate?token=${encoded}` });
    assert.equal(confirm.status, 200);
    assert.ok(confirm.text.includes('Reactivate your developer account'));
    assert.ok(confirm.text.includes('deact_dev'));
    assert.ok(confirm.text.includes('Reactivate account'));

    const badPost = await postForm(createClient(ctx.port), '/developer/reactivate', { token: `${token}x` });
    assert.equal(badPost.status, 400);
    assert.equal(account.status, 'deactivated');

    const done = await postForm(anon, '/developer/reactivate', { token });
    assert.equal(done.status, 200);
    assert.ok(done.text.includes('Your account is active again'));
    assert.ok(done.text.includes('still drafts'));
    assert.ok(done.text.includes('publish it again'));
    assert.equal(account.status, 'active');
    assert.equal(account.warningSentAt, '');
    assert.equal(account.lastActiveAt, new Date(clock).toISOString());
    assert.equal(ext.status, 'unpublished');
    assert.equal(ext.draftReason, 'deactivation');

    // The reactivate POST logged them in with a fresh session.
    const dash = await anon.req({ path: '/developer' });
    assert.equal(dash.status, 200);
    assert.ok(dash.text.includes('Draft after account deactivation'));
    assert.ok(dash.text.includes('Tab Notes'));
    const dashCsrf = extractCsrf(dash.text);

    // The extension is still draft until the developer publishes it again.
    assert.equal((await anon.req({ path: '/extensions/tab-notes' })).status, 404);
    const detail = await anon.req({ path: `/developer/extensions/${ext.id}` });
    assert.equal(detail.status, 200);
    assert.ok(detail.text.includes('Publish extension again'));
    const publish = await postForm(anon, `/developer/extensions/${ext.id}/publish`, { _csrf: dashCsrf });
    assert.equal(publish.status, 303);
    assert.equal(ext.status, 'published');
    assert.equal(ext.draftReason, '');
    assert.equal((await anon.req({ path: '/extensions/tab-notes' })).status, 200);
  } finally {
    await ctx.close();
  }
});

test('normal login reactivates a deactivated account after checking the credentials', async () => {
  let clock = T0;
  const ctx = await startServer({ now: () => clock, env: LIFECYCLE_ENV });
  await ctx.server.lifecycleReady;
  const { client: admin, csrf: adminCsrf } = await bootAdmin(ctx, () => clock);
  try {
    const { signup, ext, account } = await setupPublished(ctx, admin, adminCsrf, { username: 'login_dev', email: 'login@example.com' });
    clock = T0 + 20 * DAY;
    await ctx.server.runDeveloperLifecycle();
    assert.equal(account.status, 'deactivated');
    assert.equal(ext.status, 'unpublished');
    assert.equal(ext.draftReason, 'deactivation');

    // Wrong password does not reactivate the account.
    const wrong = await loginDeveloper(createClient(ctx.port), { username: 'login_dev', password: 'wrong-password', authId: signup.authId });
    assert.equal(wrong.res.status, 401);
    assert.equal(account.status, 'deactivated');

    // The auth ID is still checked.
    const noAuth = await loginDeveloper(createClient(ctx.port), { username: 'login_dev', authId: '' });
    assert.equal(noAuth.res.status, 401);
    assert.equal(account.status, 'deactivated');

    // Correct login reactivates the account. Extensions stay draft.
    const client = createClient(ctx.port);
    const login = await loginDeveloper(client, { username: 'login_dev', authId: signup.authId });
    assert.equal(login.res.status, 303);
    assert.equal(account.status, 'active');
    assert.equal(account.warningSentAt, '');
    assert.equal(account.deactivatedAt, '');
    assert.equal(account.lastActiveAt, new Date(clock).toISOString());
    assert.equal(ext.status, 'unpublished');
    assert.equal(ext.draftReason, 'deactivation');
    assert.equal(ctx.store.data.email.queue.filter((item) => item.type === 'deactivated').length, 1);

    assert.equal(login.dashboard.status, 200);
    assert.ok(login.dashboard.text.includes('Your account is active again'));
    assert.ok(login.dashboard.text.includes('Draft after account deactivation'));
    const dash = await client.req({ path: '/developer' });
    assert.equal(dash.status, 200);
  } finally {
    await ctx.close();
  }
});

test('admin can reactivate a deactivated developer and sees deactivation drafts', async () => {
  let clock = T0;
  const ctx = await startServer({ now: () => clock, env: LIFECYCLE_ENV });
  await ctx.server.lifecycleReady;
  const { client: admin, setup } = await bootAdmin(ctx, () => clock);
  let adminCsrf = extractCsrf((await admin.req({ path: '/admin' })).text);
  try {
    const { ext, account } = await setupPublished(ctx, admin, adminCsrf, { username: 'adminreact_dev' });
    clock = T0 + 20 * DAY;
    await ctx.server.runDeveloperLifecycle();
    assert.equal(account.status, 'deactivated');
    adminCsrf = await reloginAdmin(admin, setup, clock);

    const page = await admin.req({ path: '/admin/developers' });
    assert.ok(page.text.includes('deactivated'));
    assert.ok(page.text.includes('In draft from deactivation: Tab Notes'));
    assert.ok(page.text.includes('Reactivate'));

    // Reactivate needs the admin form token.
    const noCsrf = await postForm(admin, `/admin/developers/${account.id}/reactivate`, {});
    assert.equal(noCsrf.status, 403);
    assert.equal(account.status, 'deactivated');

    const reactivated = await postForm(admin, `/admin/developers/${account.id}/reactivate`, { _csrf: adminCsrf });
    assert.equal(reactivated.status, 303);
    assert.equal(account.status, 'active');
    assert.equal(account.warningSentAt, '');
    assert.equal(account.deactivatedAt, '');
    assert.equal(account.lastActiveAt, new Date(clock).toISOString());
    assert.equal(ext.status, 'unpublished');
    assert.equal(ext.draftReason, 'deactivation');

    const after = await admin.req({ path: '/admin/developers' });
    assert.ok(after.text.includes('is active again'));
    assert.ok(!after.text.includes(`/admin/developers/${account.id}/reactivate`));
    assert.ok(after.text.includes('In draft from deactivation: Tab Notes'));
  } finally {
    await ctx.close();
  }
});

test('deletion after the delete window removes the account, clears the owner, keeps drafts, and emails first', async () => {
  let clock = T0;
  const logs = [];
  const ctx = await startServer({ now: () => clock, env: LIFECYCLE_ENV, logger: makeLogger(logs) });
  await ctx.server.lifecycleReady;
  const { client: admin, setup } = await bootAdmin(ctx, () => clock);
  let adminCsrf = extractCsrf((await admin.req({ path: '/admin' })).text);
  try {
    // An active account that passes the 30 day delete window is deleted directly.
    const first = await setupPublished(ctx, admin, adminCsrf, { username: 'delete_dev', email: 'delete@example.com' });
    const firstId = first.account.id;
    clock = T0 + 30 * DAY;
    await ctx.server.runDeveloperLifecycle();
    adminCsrf = await reloginAdmin(admin, setup, clock);

    const queue = ctx.store.data.email.queue;
    assert.equal(queue.length, 3);
    assert.equal(queue[0].type, 'new_submission');
    assert.equal(queue[1].type, 'submission_approved');
    assert.equal(queue[2].type, 'deleted');
    assert.equal(queue[2].to, 'delete@example.com');
    assert.ok(queue[2].subject.includes('was deleted'));
    assert.ok(queue[2].html.includes('5 months'));
    assert.equal(ctx.store.data.developers.some((dev) => dev.id === firstId), false);
    assert.equal(ctx.store.data.extensions[0].ownerId, null);
    assert.equal(ctx.store.data.extensions[0].status, 'unpublished');
    assert.equal(ctx.store.data.extensions[0].draftReason, 'deactivation');
    const tombstone = ctx.store.data.deletedDevelopers.find((dev) => dev.id === firstId);
    assert.ok(tombstone);
    assert.equal(tombstone.username, 'delete_dev');
    assert.equal(tombstone.status, 'deleted');
    assert.equal(tombstone.deletedAt, new Date(T0 + 30 * DAY).toISOString());
    assert.ok(logs.some((line) => line.includes('Developer account deleted') && line.includes('delete_dev')));
    assert.equal((await createClient(ctx.port).req({ path: '/api/extensions/tab-notes/zip' })).status, 404);

    // Login no longer works for the deleted account.
    const login = await loginDeveloper(createClient(ctx.port), { username: 'delete_dev', authId: first.signup.authId });
    assert.equal(login.res.status, 401);

    // The admin pages show the deleted status and the draft kept with no owner.
    const devPage = await admin.req({ path: '/admin/developers' });
    assert.equal(devPage.status, 200);
    assert.ok(devPage.text.includes('delete_dev'));
    assert.ok(devPage.text.includes('deleted'));
    assert.ok(devPage.text.includes('Jan 26, 2027'));
    assert.ok(!devPage.text.includes(`/admin/developers/${firstId}/reactivate`));
    const publishedPage = await admin.req({ path: '/admin/published' });
    assert.ok(publishedPage.text.includes('Tab Notes'));
    assert.ok(publishedPage.text.includes('draft from deactivation'));

    // A deactivated account is deleted after the same delete window.
    const second = await setupPublished(ctx, admin, adminCsrf, { username: 'delete_two', email: 'delete2@example.com' });
    const secondId = second.account.id;
    clock = T0 + 50 * DAY; // 20 days idle -> deactivated
    await ctx.server.runDeveloperLifecycle();
    assert.equal(ctx.store.data.developers.find((dev) => dev.id === secondId).status, 'deactivated');
    assert.equal(second.ext.status, 'unpublished');
    assert.equal(second.ext.draftReason, 'deactivation');
    clock = T0 + 60 * DAY; // 30 days idle -> deleted
    await ctx.server.runDeveloperLifecycle();
    assert.equal(ctx.store.data.developers.some((dev) => dev.id === secondId), false);
    assert.equal(second.ext.ownerId, null);
    assert.equal(second.ext.status, 'unpublished');
    assert.equal(second.ext.draftReason, 'deactivation');
    assert.equal(ctx.store.data.deletedDevelopers.some((dev) => dev.id === secondId), true);
    assert.deepEqual(ctx.store.data.email.queue.map((item) => item.type), ['new_submission', 'submission_approved', 'deleted', 'new_submission', 'submission_approved', 'deactivated', 'deleted']);
    assert.equal(ctx.store.data.email.queue[5].to, 'delete2@example.com');
    assert.equal(ctx.store.data.email.queue[6].to, 'delete2@example.com');
    assert.ok(ctx.store.data.email.queue[6].html.includes('/developer/unsubscribe?token='));
  } finally {
    await ctx.close();
  }
});
