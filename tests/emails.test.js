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
  startServer,
  completeSetup,
  loginAdmin,
  signupDeveloper,
  withPublishCsrf
} = require('./helpers');
const { totpCode } = require('../lib/totp');
const { isDownloadMilestone, addMonths } = require('../lib/emails');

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

async function setupPublished(ctx, admin, adminCsrf, { email = 'dev@example.com', username = 'mail_dev' } = {}) {
  const devClient = createClient(ctx.port);
  const signup = await signupDeveloper(devClient, { developer: { username }, email });
  assert.equal(signup.res.status, 200);
  const submit = await publishAsDev(devClient);
  assert.equal(submit.status, 200);
  const sub = ctx.store.data.submissions[ctx.store.data.submissions.length - 1];
  const approve = await approveSubmission(admin, adminCsrf, sub.id);
  assert.equal(approve.status, 303);
  const ext = ctx.store.data.extensions[ctx.store.data.extensions.length - 1];
  const devAccount = ctx.store.data.developers.find((dev) => dev.username === username);
  return { devClient, signup, ext, devAccount };
}

function unsubscribeLinkFrom(html) {
  const match = /https?:\/\/[^"\s]*\/developer\/unsubscribe\?token=([^"&\s<]+)/.exec(html);
  assert.ok(match, 'email has an unsubscribe link');
  return {
    url: match[0].replace(/&amp;/g, '&'),
    token: decodeURIComponent(match[1]),
    path: `/developer/unsubscribe?token=${match[1]}`
  };
}

// Parses every href value in the email HTML with new URL, so tests can check
// exact hosts and paths instead of substring matches.
function linkUrlsFrom(html, base = 'https://shop.napture.xyz') {
  const urls = [];
  const pattern = /\bhref\s*=\s*"([^"]*)"/gi;
  let match;
  while ((match = pattern.exec(html)) !== null) {
    urls.push(new URL(match[1].replace(/&amp;/g, '&'), base));
  }
  return urls;
}

function makeLogger(logs) {
  return {
    log: (...parts) => logs.push(parts.join(' ')),
    error: (...parts) => logs.push(`ERROR ${parts.join(' ')}`)
  };
}

test('download milestones email the owner once at 10 and 100, never twice, and respect unsubscribe', async () => {
  const logs = [];
  const ctx = await startServer({ logger: makeLogger(logs) });
  const { client: admin, csrf: adminCsrf } = await bootAdmin(ctx);
  try {
    const { ext, devAccount } = await setupPublished(ctx, admin, adminCsrf);
    const anon = createClient(ctx.port);
    const download = () => anon.req({ path: '/api/extensions/tab-notes/zip' });

    // Publishing and approval send two emails; remove them so this test covers milestones only.
    assert.deepEqual(ctx.store.data.email.queue.map((item) => item.type), ['new_submission', 'submission_approved']);
    assert.equal(ctx.store.data.email.queue[0].to, 'nebuff@proton.me');
    ctx.store.data.email.queue.length = 0;

    for (let i = 0; i < 9; i++) assert.equal((await download()).status, 200);
    assert.equal(ctx.store.data.email.queue.length, 0);

    assert.equal((await download()).status, 200);
    const queue = ctx.store.data.email.queue;
    assert.equal(queue.length, 1);
    assert.equal(queue[0].type, 'download_milestone');
    assert.equal(queue[0].to, 'dev@example.com');
    assert.equal(queue[0].subject, 'Your extension Tab Notes got 10 downloads!');
    assert.ok(queue[0].html.includes('got <strong>10</strong> downloads'));
    assert.ok(queue[0].html.includes('/developer/unsubscribe?token='));
    assert.deepEqual(ext.milestonesSent, [10]);
    assert.ok(logs.some((line) => line.includes('Email queued') && line.includes('download_milestone')));

    // The next download is not a milestone.
    assert.equal((await download()).status, 200);
    assert.equal(queue.length, 1);

    // Even if the count lands on 10 again, the milestone is not sent twice.
    ext.downloads.total = 9;
    assert.equal((await download()).status, 200);
    assert.equal(ext.downloads.total, 10);
    assert.equal(queue.length, 1);

    // 100 sends once, then 101 sends nothing.
    ext.downloads.total = 99;
    assert.equal((await download()).status, 200);
    assert.equal(queue.length, 2);
    assert.equal(queue[1].subject, 'Your extension Tab Notes got 100 downloads!');
    assert.equal((await download()).status, 200);
    assert.equal(queue.length, 2);
    assert.deepEqual(ext.milestonesSent, [10, 100]);

    // An unsubscribed owner gets no email, but the milestone is still recorded.
    devAccount.emailSubscribed = false;
    ext.downloads.total = 999;
    assert.equal((await download()).status, 200);
    assert.deepEqual(ext.milestonesSent, [10, 100, 1000]);
    assert.equal(queue.length, 2);

    // Milestone rule: 10, 100, 1000, ... powers of ten only.
    for (const value of [10, 100, 1000, 10000, 100000]) assert.equal(isDownloadMilestone(value), true, `${value}`);
    for (const value of [0, 9, 11, 99, 101, 150, 1001, -10]) assert.equal(isDownloadMilestone(value), false, `${value}`);
  } finally {
    await ctx.close();
  }
});

test('verified email can be sent and unsubscribed from the email link without a login', async () => {
  const ctx = await startServer();
  const { client: admin, csrf: adminCsrf } = await bootAdmin(ctx);
  try {
    const devClient = createClient(ctx.port);
    await signupDeveloper(devClient, { developer: { username: 'unsub_dev' }, email: 'unsub@example.com' });
    const devAccount = ctx.store.data.developers.find((dev) => dev.username === 'unsub_dev');
    assert.equal(devAccount.emailSubscribed, true);

    const verify = await postForm(admin, `/admin/developers/${devAccount.id}/verify`, { _csrf: adminCsrf });
    assert.equal(verify.status, 303);
    assert.equal(devAccount.verified, true);
    assert.equal(ctx.store.data.email.queue.length, 1);
    const queued = ctx.store.data.email.queue[0];
    assert.equal(queued.type, 'verified');
    assert.equal(queued.subject, 'You have been selected to get verified');
    assert.ok(queued.html.includes('New versions you upload go live right away'));
    assert.ok(queued.text.includes('New versions you upload go live right away'));
    const link = unsubscribeLinkFrom(queued.html);

    // No login: a fresh client opens the link and gets a confirm page.
    const anon = createClient(ctx.port);
    const confirm = await anon.req({ path: link.path });
    assert.equal(confirm.status, 200);
    assert.ok(confirm.text.includes('Unsubscribe from shop emails'));
    assert.ok(confirm.text.includes('unsub@example.com'));

    // A tampered token is refused.
    const tampered = await anon.req({ path: `/developer/unsubscribe?token=${link.token}x` });
    assert.equal(tampered.status, 400);
    assert.ok(tampered.text.includes('This link is not valid'));
    const badPost = await postForm(anon, '/developer/unsubscribe', { token: `${link.token}x` });
    assert.equal(badPost.status, 400);
    assert.equal(devAccount.emailSubscribed, true);

    // Confirm the unsubscribe.
    const done = await postForm(anon, '/developer/unsubscribe', { token: link.token });
    assert.equal(done.status, 200);
    assert.ok(done.text.includes('You are unsubscribed'));
    assert.equal(devAccount.emailSubscribed, false);

    // Respect the unsubscribe on the next notification.
    await postForm(admin, `/admin/developers/${devAccount.id}/verify`, { _csrf: adminCsrf });
    await postForm(admin, `/admin/developers/${devAccount.id}/verify`, { _csrf: adminCsrf });
    assert.equal(ctx.store.data.email.queue.length, 1);

    // Account settings can unsubscribe and subscribe again.
    const settings = await devClient.req({ path: '/developer/settings' });
    const devCsrf = extractCsrf(settings.text);
    const unsubSettings = await postForm(devClient, '/developer/settings/email', { _csrf: devCsrf, email: 'unsub@example.com' });
    assert.equal(unsubSettings.status, 303);
    assert.equal(devAccount.emailSubscribed, false);
    const resubSettings = await postForm(devClient, '/developer/settings/email', { _csrf: devCsrf, email: 'unsub@example.com', emailSubscribed: 'yes' });
    assert.equal(resubSettings.status, 303);
    assert.equal(devAccount.emailSubscribed, true);

    await postForm(admin, `/admin/developers/${devAccount.id}/verify`, { _csrf: adminCsrf });
    await postForm(admin, `/admin/developers/${devAccount.id}/verify`, { _csrf: adminCsrf });
    assert.equal(ctx.store.data.email.queue.length, 2);
    assert.equal(ctx.store.data.email.queue[1].type, 'verified');
  } finally {
    await ctx.close();
  }
});

test('approved and rejected submissions email the subscribed developer', async () => {
  const ctx = await startServer();
  const { client: admin, csrf: adminCsrf } = await bootAdmin(ctx);
  try {
    const dev = createClient(ctx.port);
    await signupDeveloper(dev, { developer: { username: 'review_dev' }, email: 'review@example.com' });
    const devAccount = ctx.store.data.developers.find((item) => item.username === 'review_dev');

    // A rejected extension sends the admin note and a dashboard link.
    await postMultipart(dev, '/publish', await withPublishCsrf(dev, validPublish({ fields: { name: 'First Tool' } })));
    const firstSub = ctx.store.data.submissions[0];
    const reject = await postForm(admin, `/admin/submissions/${firstSub.id}/reject`, {
      _csrf: adminCsrf,
      note: 'Fix <b>the</b> manifest.'
    });
    assert.equal(reject.status, 303);
    const queue = ctx.store.data.email.queue;
    const developerQueue = () => queue.filter((item) => item.to === 'review@example.com');
    assert.equal(queue.length, 2);
    assert.equal(queue[0].type, 'new_submission');
    assert.equal(queue[0].to, 'nebuff@proton.me');
    assert.equal(queue[1].type, 'submission_rejected');
    assert.equal(queue[1].to, 'review@example.com');
    assert.ok(queue[1].subject.includes('First Tool'));
    assert.ok(queue[1].subject.includes('not accepted'));
    assert.ok(queue[1].html.includes('Fix &lt;b&gt;the&lt;/b&gt; manifest.'));
    assert.ok(queue[1].text.includes('Admin note: Fix <b>the</b> manifest.'));
    assert.ok(queue[1].html.includes('/developer/unsubscribe?token='));

    // An approved extension sends a live email with a link to its public page.
    await postMultipart(dev, '/publish', await withPublishCsrf(dev, validPublish({ fields: { name: 'Second Tool' } })));
    const secondSub = ctx.store.data.submissions[1];
    const approve = await approveSubmission(admin, adminCsrf, secondSub.id);
    assert.equal(approve.status, 303);
    assert.equal(queue.length, 4);
    assert.equal(queue[2].type, 'new_submission');
    assert.equal(queue[3].type, 'submission_approved');
    assert.equal(queue[3].to, 'review@example.com');
    assert.equal(queue[3].subject, 'Your extension Second Tool is live');
    const approvedLinks = linkUrlsFrom(queue[3].html);
    assert.ok(approvedLinks.some((url) => url.href === 'https://shop.napture.xyz/extensions/second-tool'));
    assert.ok(queue[3].html.includes('/developer/unsubscribe?token='));

    // An unsubscribed developer gets no review email.
    devAccount.emailSubscribed = false;
    await postMultipart(dev, '/publish', await withPublishCsrf(dev, validPublish({ fields: { name: 'Third Tool' } })));
    const thirdSub = ctx.store.data.submissions[2];
    await postForm(admin, `/admin/submissions/${thirdSub.id}/reject`, { _csrf: adminCsrf, note: 'No.' });
    assert.equal(developerQueue().length, 2);
    assert.equal(queue.filter((item) => item.type === 'new_submission').length, 3);
  } finally {
    await ctx.close();
  }
});

test('new submissions for review are emailed to nebuff@proton.me', async () => {
  const ctx = await startServer();
  const { client: admin, csrf: adminCsrf } = await bootAdmin(ctx);
  try {
    const dev = createClient(ctx.port);
    await signupDeveloper(dev, { developer: { username: 'notice_dev' }, email: 'notice@example.com' });

    // A draft does not notify.
    const draft = await postMultipart(dev, '/publish', await withPublishCsrf(dev, validPublish({ fields: { intent: 'draft' } })));
    assert.equal(draft.status, 303);
    assert.equal(ctx.store.data.email.queue.length, 0);

    // A new submission notifies the review address, not the developer.
    const submit = await publishAsDev(dev);
    assert.equal(submit.status, 200);
    const sub = ctx.store.data.submissions[ctx.store.data.submissions.length - 1];
    const queue = ctx.store.data.email.queue;
    assert.equal(queue.length, 1);
    assert.equal(queue[0].type, 'new_submission');
    assert.equal(queue[0].to, 'nebuff@proton.me');
    assert.equal(queue[0].subject, 'New extension Tab Notes is waiting for review');
    assert.ok(queue[0].html.includes('notice_dev'));
    assert.ok(queue[0].html.includes(`/admin/submissions/${sub.id}`));
    assert.ok(queue[0].text.includes(`/admin/submissions/${sub.id}`));
    assert.ok(!queue[0].html.includes('/developer/unsubscribe'));

    // A version update notifies the review address too.
    await approveSubmission(admin, adminCsrf, sub.id);
    const ext = ctx.store.data.extensions[ctx.store.data.extensions.length - 1];
    const detail = await dev.req({ path: `/developer/extensions/${ext.id}` });
    const devCsrf = extractCsrf(detail.text);
    const version = await postMultipart(dev, `/developer/extensions/${ext.id}/version`, {
      fields: { _csrf: devCsrf, version: '1.3.0', rights: 'yes' },
      files: [{ field: 'zip', filename: 'update.zip', data: makeExtensionZip({ manifest: manifest({ version: '1.3.0' }) }), contentType: 'application/zip' }]
    });
    assert.equal(version.status, 303);
    const notice = queue[queue.length - 1];
    assert.equal(notice.type, 'new_submission');
    assert.equal(notice.to, 'nebuff@proton.me');
    assert.equal(notice.subject, 'New version 1.3.0 of Tab Notes is waiting for review');
    assert.ok(notice.html.includes('notice_dev'));
  } finally {
    await ctx.close();
  }
});

test('without RESEND_API_KEY emails are queued in shop.json, logged, and shown on /admin/emails', async () => {
  const logs = [];
  const ctx = await startServer({ logger: makeLogger(logs) });
  const { client: admin, csrf: adminCsrf } = await bootAdmin(ctx);
  try {
    const devClient = createClient(ctx.port);
    await signupDeveloper(devClient, { developer: { username: 'queue_dev' }, email: 'queue@example.com' });
    const other = createClient(ctx.port);
    await signupDeveloper(other, { developer: { username: 'other_dev' }, email: 'other@example.com' });
    const devAccount = ctx.store.data.developers.find((dev) => dev.username === 'queue_dev');

    const verify = await postForm(admin, `/admin/developers/${devAccount.id}/verify`, { _csrf: adminCsrf });
    assert.equal(verify.status, 303);
    assert.equal(devAccount.verified, true);
    assert.equal(ctx.store.data.email.queue.length, 1);
    assert.equal(ctx.store.data.email.sent.length, 0);
    assert.ok(logs.some((line) => line.includes('Email queued (RESEND_API_KEY is not set)') && line.includes('verified') && line.includes('queue@example.com')));

    // The queue is saved in shop.json.
    const saved = JSON.parse(fs.readFileSync(path.join(ctx.dataDir, 'shop.json'), 'utf8'));
    assert.equal(saved.email.queue.length, 1);
    assert.equal(saved.email.queue[0].subject, 'You have been selected to get verified');
    assert.ok(saved.email.queue[0].html.includes('/developer/unsubscribe?token='));

    // Admin emails page: subscriber count, queued list and the sending-off hint.
    const page = await admin.req({ path: '/admin/emails' });
    assert.equal(page.status, 200);
    assert.ok(page.text.includes('2</strong> subscribed developers'));
    assert.ok(page.text.includes('RESEND_API_KEY is not set'));
    assert.ok(page.text.includes('queue@example.com'));
    assert.ok(page.text.includes('You have been selected to get verified'));
    assert.ok(page.text.includes('href="/admin/emails"'));

    // The emails page is admin-only.
    const anon = createClient(ctx.port);
    const anonPage = await anon.req({ path: '/admin/emails' });
    assert.notEqual(anonPage.status, 200);
  } finally {
    await ctx.close();
  }
});

test('with RESEND_API_KEY emails go through Resend and failures are recorded', async () => {
  const calls = [];
  let mode = 'ok';
  const fetchImpl = async (url, options) => {
    calls.push({ url, options, body: JSON.parse(options.body) });
    if (mode === 'fail') {
      return new Response(JSON.stringify({ message: 'Domain not verified' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    return new Response(JSON.stringify({ id: 're_mock_123' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  };
  const logs = [];
  const ctx = await startServer({
    env: {
      RESEND_API_KEY: 're_test_key',
      EMAIL_FROM: 'Napture Extension Shop <shop@napture.xyz>',
      SITE_URL: 'https://shop.example.test'
    },
    fetchImpl,
    logger: makeLogger(logs)
  });
  const { client: admin, csrf: adminCsrf } = await bootAdmin(ctx);
  try {
    const { devAccount } = await setupPublished(ctx, admin, adminCsrf, { username: 'resend_dev', email: 'resend@example.com' });
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0].body.to, ['nebuff@proton.me']);
    assert.equal(calls[0].body.subject, 'New extension Tab Notes is waiting for review');
    assert.equal(calls[1].body.subject, 'Your extension Tab Notes is live');
    assert.equal(ctx.store.data.email.sent.length, 2);

    const verify = await postForm(admin, `/admin/developers/${devAccount.id}/verify`, { _csrf: adminCsrf });
    assert.equal(verify.status, 303);
    assert.equal(calls.length, 3);
    const call = calls[2];
    assert.equal(call.url, 'https://api.resend.com/emails');
    assert.equal(call.options.method, 'POST');
    assert.equal(call.options.headers.Authorization, 'Bearer re_test_key');
    assert.equal(call.options.headers['Content-Type'], 'application/json');
    assert.equal(call.body.from, 'Napture Extension Shop <shop@napture.xyz>');
    assert.deepEqual(call.body.to, ['resend@example.com']);
    assert.equal(call.body.subject, 'You have been selected to get verified');
    assert.ok(call.body.html.includes('https://shop.example.test/developer/unsubscribe?token='));
    assert.ok(call.body.text.includes('New versions you upload go live right away'));
    assert.equal(ctx.store.data.email.queue.length, 0);
    assert.equal(ctx.store.data.email.sent.length, 3);
    const sentRecord = ctx.store.data.email.sent[2];
    assert.equal(sentRecord.status, 'sent');
    assert.equal(sentRecord.providerId, 're_mock_123');

    const page = await admin.req({ path: '/admin/emails' });
    assert.ok(page.text.includes('Sending is on through Resend'));
    assert.ok(page.text.includes('You have been selected to get verified'));
    assert.ok(page.text.includes('sent'));

    // A Resend error is recorded and does not break the admin action.
    mode = 'fail';
    await postForm(admin, `/admin/developers/${devAccount.id}/verify`, { _csrf: adminCsrf });
    const verifyAgain = await postForm(admin, `/admin/developers/${devAccount.id}/verify`, { _csrf: adminCsrf });
    assert.equal(verifyAgain.status, 303);
    assert.equal(calls.length, 4);
    assert.equal(ctx.store.data.email.sent.length, 4);
    const failed = ctx.store.data.email.sent[3];
    assert.equal(failed.status, 'failed');
    assert.ok(failed.error.includes('Domain not verified'));
    assert.equal(ctx.store.data.email.queue.length, 0);
    assert.ok(logs.some((line) => line.startsWith('ERROR Email failed') && line.includes('Domain not verified')));
    const pageAfter = await admin.req({ path: '/admin/emails' });
    assert.ok(pageAfter.text.includes('failed'));
    assert.ok(pageAfter.text.includes('Domain not verified'));
  } finally {
    await ctx.close();
  }
});

test('account lifecycle templates include the reactivate link and every email has an unsubscribe link', async () => {
  const ctx = await startServer();
  try {
    const devClient = createClient(ctx.port);
    await signupDeveloper(devClient, { developer: { username: 'life_dev' }, email: 'life@example.com' });
    const dev = ctx.store.data.developers.find((item) => item.username === 'life_dev');
    const emailService = ctx.server.emailService;

    const closing = await emailService.sendToDeveloper(dev, 'closing_warning', { lastActiveAt: '2026-10-12T00:00:00.000Z' });
    assert.equal(closing.status, 'queued');
    const deactivated = await emailService.sendToDeveloper(dev, 'deactivated', {});
    assert.equal(deactivated.status, 'queued');
    const deleted = await emailService.sendToDeveloper(dev, 'deleted', {});
    assert.equal(deleted.status, 'queued');

    const queue = ctx.store.data.email.queue;
    assert.equal(queue.length, 3);

    assert.equal(queue[0].subject, 'Your Napture developer account will be deactivated soon');
    assert.ok(queue[0].html.includes('/developer/reactivate?token='));
    assert.ok(queue[0].html.includes('Jan 12, 2027'));
    assert.ok(queue[0].text.includes('Jan 12, 2027'));

    assert.equal(queue[1].subject, 'Your Napture developer account was deactivated');
    assert.ok(queue[1].html.includes('/developer/reactivate?token='));
    assert.ok(queue[1].html.includes('moved to draft'));

    assert.equal(queue[2].subject, 'Your Napture developer account was deleted');
    assert.ok(queue[2].html.includes('5 months'));

    for (const item of queue) {
      assert.ok(item.html.includes('/developer/unsubscribe?token='), `${item.type} html has an unsubscribe link`);
      assert.ok(item.text.includes('/developer/unsubscribe?token='), `${item.type} text has an unsubscribe link`);
      assert.ok(item.html.includes('<!DOCTYPE html>'));
    }

    // The reactivate token only verifies for the reactivate purpose.
    const reactivateToken = decodeURIComponent(/\/developer\/reactivate\?token=([^"&\s<]+)/.exec(queue[0].html)[1]);
    assert.equal(emailService.verifyToken(reactivateToken, 'reactivate'), dev.id);
    assert.equal(emailService.verifyToken(reactivateToken, 'unsubscribe'), null);

    // Unsubscribed developers are skipped for every template.
    dev.emailSubscribed = false;
    const skipped = await emailService.sendToDeveloper(dev, 'closing_warning', { lastActiveAt: '2026-10-12T00:00:00.000Z' });
    assert.deepEqual(skipped, { status: 'skipped', reason: 'unsubscribed' });
    assert.equal(queue.length, 3);

    // The deleted template also works with a snapshot after the account is gone.
    const snapshot = { id: dev.id, username: dev.username, email: dev.email, emailSubscribed: true };
    const toDeleted = await emailService.sendToDeveloper(snapshot, 'deleted', {});
    assert.equal(toDeleted.status, 'queued');
    assert.equal(queue.length, 4);

    // Month-end dates clamp when adding months.
    assert.equal(addMonths('2026-11-30T00:00:00.000Z', 3).toISOString(), '2027-02-28T00:00:00.000Z');
  } finally {
    await ctx.close();
  }
});

test('templates pass plain text separately, so HTML in a paragraph stays safe in the plain text email', async () => {
  const ctx = await startServer();
  try {
    const devClient = createClient(ctx.port);
    await signupDeveloper(devClient, { developer: { username: 'text_dev' }, email: 'text@example.com' });
    const dev = ctx.store.data.developers.find((item) => item.username === 'text_dev');
    const emailService = ctx.server.emailService;

    // A user-controlled value that looks like HTML is escaped in the HTML part
    // and stays literal, harmless text in the plain text part.
    const name = '<script>alert(1)</script>';
    const milestone = emailService.render('download_milestone', { extension: { name, slug: 'tab-notes' }, milestone: 10 }, dev.id);
    assert.ok(milestone.html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(!milestone.html.includes('<script>alert(1)</script>'));
    assert.ok(milestone.html.includes('<strong>10</strong>'));
    assert.ok(milestone.text.includes(`Your extension ${name} got 10 downloads on the Napture Extension Shop.`));
    assert.ok(!milestone.text.includes('<strong>'));
    assert.ok(!milestone.text.includes('</strong>'));
    assert.ok(!milestone.text.includes('&lt;'));

    // Template-only HTML (bullets and line breaks) never leaks into the text part.
    const verified = emailService.render('verified', {}, dev.id);
    assert.ok(verified.text.includes('- New versions you upload go live right away, without waiting for admin approval.'));
    assert.ok(verified.text.includes('- New extensions still need admin approval before they appear in the shop.'));
    assert.ok(!verified.text.includes('<br>'));
    assert.ok(!verified.text.includes('&bull;'));
    assert.ok(!verified.text.includes('<strong>'));
    assert.ok(verified.html.includes('&bull;'));
    assert.ok(verified.html.includes('<br>'));

    // Dynamic dates are bold in the HTML part and plain in the text part.
    const closing = emailService.render('closing_warning', {
      lastActiveAt: '2026-10-12T00:00:00.000Z',
      deactivationAt: '2027-01-12T00:00:00.000Z'
    }, dev.id);
    assert.ok(closing.html.includes('<strong>Jan 12, 2027</strong>'));
    assert.ok(closing.text.includes('The account will be deactivated on Jan 12, 2027, 3 months after the last activity.'));
    assert.ok(!closing.text.includes('<strong>'));
    assert.ok(!closing.text.includes('&lt;'));
  } finally {
    await ctx.close();
  }
});
