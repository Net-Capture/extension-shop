'use strict';

// Developer notification emails through Resend, the queue for when no API key
// is set, the email templates, and signed unsubscribe/reactivate links.
//
// Everything is configured through environment variables (lib/config.js):
// RESEND_API_KEY, EMAIL_FROM and SITE_URL. When RESEND_API_KEY is empty no
// email is sent: it is stored in data.email.queue in shop.json and logged.

const crypto = require('node:crypto');
const { escapeHtml, formatDate } = require('./html');

const RESEND_API_URL = 'https://api.resend.com/emails';
const MAX_SENT_LOG = 200;
const MAX_QUEUE = 1000;
// New submissions for review are sent to this address.
const REVIEW_NOTIFY_EMAIL = 'nebuff@proton.me';

const PURPOSE_UNSUBSCRIBE = 'unsubscribe';
const PURPOSE_REACTIVATE = 'reactivate';
const REACTIVATE_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000;

const COLORS = {
  page: '#0b0c11',
  card: '#171720',
  border: '#2a2b36',
  text: '#e6e9f5',
  muted: '#a9b1d6',
  accent: '#8b97ff',
  buttonText: '#0b0c11'
};

function isDownloadMilestone(total) {
  if (!Number.isFinite(total) || total < 10) return false;
  let value = total;
  while (value % 10 === 0) value /= 10;
  return value === 1;
}

function addMonths(value, months) {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return date;
}

function unsubscribeFooterHtml(unsubscribeUrl) {
  return `You get this email because your email is subscribed to Napture Extension Shop developer updates. <a href="${escapeHtml(unsubscribeUrl)}" style="color:${COLORS.accent}">Unsubscribe</a>.`;
}

// Each paragraph carries its own safe HTML and its own plain text. The HTML is
// escaped by the template that builds it; the text goes into the plain text
// email as-is, so no HTML needs to be stripped.
function paragraph(html, text) {
  return { html, text: text === undefined ? html : text };
}

function plainParagraph(text) {
  return { html: escapeHtml(text), text };
}

function emailHtml({ heading, paragraphs = [], actionUrl, actionLabel, footerHtml }) {
  const body = paragraphs.map((item) => (
    `          <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:${COLORS.text}">${item.html}</p>`
  )).join('\n');
  const action = actionUrl && actionLabel
    ? `          <p style="margin:22px 0 6px"><a href="${escapeHtml(actionUrl)}" style="display:inline-block;padding:11px 18px;border-radius:8px;background:${COLORS.accent};color:${COLORS.buttonText};font-size:14px;font-weight:700;text-decoration:none">${escapeHtml(actionLabel)}</a></p>`
    : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(heading)}</title>
</head>
<body style="margin:0;padding:0;background:${COLORS.page};color:${COLORS.text};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${COLORS.page}">
    <tr>
      <td align="center" style="padding:32px 16px">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:${COLORS.card};border:1px solid ${COLORS.border};border-radius:12px">
          <tr>
            <td style="padding:26px 28px 4px">
              <span style="font-size:13px;font-weight:700;letter-spacing:0.04em;color:${COLORS.accent}">Napture Extension Shop</span>
            </td>
          </tr>
          <tr>
            <td style="padding:8px 28px 26px">
              <h1 style="margin:0 0 16px;font-size:22px;line-height:1.3;color:${COLORS.text}">${escapeHtml(heading)}</h1>
${body}
${action}
            </td>
          </tr>
        </table>
        <p style="max-width:560px;margin:16px auto 0;font-size:12px;line-height:1.6;color:${COLORS.muted};text-align:center">${footerHtml}</p>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function emailText({ heading, paragraphs = [], actionUrl, actionLabel, footerText }) {
  const lines = [heading, ''];
  for (const item of paragraphs) {
    lines.push(item.text, '');
  }
  if (actionUrl && actionLabel) lines.push(`${actionLabel}: ${actionUrl}`, '');
  lines.push(footerText);
  return lines.join('\n');
}

function buildEmail({ heading, paragraphs = [], actionUrl, actionLabel, unsubscribeUrl }) {
  const footerHtml = unsubscribeFooterHtml(unsubscribeUrl);
  const footerText = `You get this email because your email is subscribed to Napture Extension Shop developer updates. Unsubscribe: ${unsubscribeUrl}`;
  return {
    subject: heading,
    html: emailHtml({ heading, paragraphs, actionUrl, actionLabel, footerHtml }),
    text: emailText({ heading, paragraphs, actionUrl, actionLabel, footerText })
  };
}

function extensionDisplayName(vars) {
  const extension = vars.extension && typeof vars.extension === 'object' ? vars.extension : {};
  const name = typeof extension.name === 'string' && extension.name.trim() ? extension.name.trim() : 'Your extension';
  return { name, slug: typeof extension.slug === 'string' ? extension.slug : '' };
}

function formatCount(value) {
  const number = Number(value) || 0;
  return String(Math.round(number)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

// Each template gets { vars, siteUrl, unsubscribeUrl, reactivateUrl } and returns
// { subject, html, text }. Every template includes the unsubscribe link.
const TEMPLATES = {
  download_milestone({ vars, siteUrl, unsubscribeUrl }) {
    const { name, slug } = extensionDisplayName(vars);
    const milestone = Number(vars.milestone) || 0;
    const heading = `Your extension ${name} got ${formatCount(milestone)} downloads!`;
    const extensionUrl = slug ? `${siteUrl}/extensions/${encodeURIComponent(slug)}` : `${siteUrl}/developer`;
    return buildEmail({
      heading,
      paragraphs: [
        paragraph(
          `Your extension <strong>${escapeHtml(name)}</strong> got <strong>${formatCount(milestone)}</strong> downloads on the Napture Extension Shop.`,
          `Your extension ${name} got ${formatCount(milestone)} downloads on the Napture Extension Shop.`
        ),
        plainParagraph('Thanks for sharing it with the Napture community.')
      ],
      actionUrl: extensionUrl,
      actionLabel: 'View your extension',
      unsubscribeUrl
    });
  },

  submission_approved({ vars, siteUrl, unsubscribeUrl }) {
    const { name, slug } = extensionDisplayName(vars);
    const isVersion = Boolean(vars.isVersion);
    const version = typeof vars.version === 'string' ? vars.version.trim() : '';
    const heading = isVersion
      ? (version ? `Version ${version} of ${name} is live` : `New version of ${name} is live`)
      : `Your extension ${name} is live`;
    const extensionUrl = slug ? `${siteUrl}/extensions/${encodeURIComponent(slug)}` : `${siteUrl}/developer`;
    return buildEmail({
      heading,
      paragraphs: [
        paragraph(
          isVersion
            ? `The new version <strong>${escapeHtml(version)}</strong> of your extension <strong>${escapeHtml(name)}</strong> was accepted and is now live on the Napture Extension Shop.`
            : `Your extension <strong>${escapeHtml(name)}</strong> was accepted and is now live on the Napture Extension Shop.`,
          isVersion
            ? `The new version ${version} of your extension ${name} was accepted and is now live on the Napture Extension Shop.`
            : `Your extension ${name} was accepted and is now live on the Napture Extension Shop.`
        ),
        plainParagraph('Thanks for sharing it with the Napture community.')
      ],
      actionUrl: extensionUrl,
      actionLabel: 'View your extension',
      unsubscribeUrl
    });
  },

  submission_rejected({ vars, siteUrl, unsubscribeUrl }) {
    const { name } = extensionDisplayName(vars);
    const isVersion = Boolean(vars.isVersion);
    const version = typeof vars.version === 'string' ? vars.version.trim() : '';
    const note = typeof vars.note === 'string' ? vars.note.trim() : '';
    const heading = isVersion
      ? (version ? `Version ${version} of ${name} was not accepted` : `New version of ${name} was not accepted`)
      : `Your extension ${name} was not accepted`;
    const paragraphs = [
      paragraph(
        isVersion
          ? `The new version of your extension <strong>${escapeHtml(name)}</strong> was reviewed and not accepted.`
          : `Your extension <strong>${escapeHtml(name)}</strong> was reviewed and not accepted for the shop.`,
        isVersion
          ? `The new version of your extension ${name} was reviewed and not accepted.`
          : `Your extension ${name} was reviewed and not accepted for the shop.`
      )
    ];
    if (note) paragraphs.push(paragraph(`<strong>Admin note:</strong> ${escapeHtml(note)}`, `Admin note: ${note}`));
    paragraphs.push(plainParagraph('Open your developer dashboard to edit it and submit it for review again.'));
    return buildEmail({
      heading,
      paragraphs,
      actionUrl: `${siteUrl}/developer`,
      actionLabel: 'Open your dashboard',
      unsubscribeUrl
    });
  },

  new_submission({ vars, siteUrl }) {
    const { name } = extensionDisplayName(vars);
    const isVersion = Boolean(vars.isVersion);
    const version = typeof vars.version === 'string' ? vars.version.trim() : '';
    const developer = typeof vars.developer === 'string' ? vars.developer.trim() : '';
    const heading = isVersion
      ? (version ? `New version ${version} of ${name} is waiting for review` : `New version of ${name} is waiting for review`)
      : `New extension ${name} is waiting for review`;
    const paragraphs = [
      paragraph(
        isVersion
          ? `A new version${version ? ` <strong>${escapeHtml(version)}</strong>` : ''} of <strong>${escapeHtml(name)}</strong> was submitted for review on the Napture Extension Shop.`
          : `<strong>${escapeHtml(name)}</strong> was submitted for review on the Napture Extension Shop.`,
        isVersion
          ? `A new version${version ? ` ${version}` : ''} of ${name} was submitted for review on the Napture Extension Shop.`
          : `${name} was submitted for review on the Napture Extension Shop.`
      )
    ];
    if (developer) {
      paragraphs.push(paragraph(`Developer: <strong>${escapeHtml(developer)}</strong>`, `Developer: ${developer}`));
    }
    const reviewUrl = vars.id
      ? `${siteUrl}/admin/submissions/${encodeURIComponent(vars.id)}`
      : `${siteUrl}/admin/submissions`;
    const footer = 'You get this email because you are the review contact for Napture Extension Shop.';
    return {
      subject: heading,
      html: emailHtml({
        heading,
        paragraphs,
        actionUrl: reviewUrl,
        actionLabel: 'Review this submission',
        footerHtml: footer
      }),
      text: emailText({
        heading,
        paragraphs,
        actionUrl: reviewUrl,
        actionLabel: 'Review this submission',
        footerText: footer
      })
    };
  },

  verified({ siteUrl, unsubscribeUrl }) {
    return buildEmail({
      heading: 'You have been selected to get verified',
      paragraphs: [
        plainParagraph('Your Napture Extension Shop developer account has been selected to get verified.'),
        plainParagraph('Here is what changes for you:'),
        paragraph(
          '&bull; New versions you upload go live right away, without waiting for admin approval.<br>&bull; New extensions still need admin approval before they appear in the shop.<br>&bull; Page edits still go live right away and are logged for the admin team.',
          '- New versions you upload go live right away, without waiting for admin approval.\n- New extensions still need admin approval before they appear in the shop.\n- Page edits still go live right away and are logged for the admin team.'
        ),
        plainParagraph('A verified badge also shows on your developer account in the admin list.')
      ],
      actionUrl: `${siteUrl}/developer`,
      actionLabel: 'Open your dashboard',
      unsubscribeUrl
    });
  },

  closing_warning({ vars, siteUrl, unsubscribeUrl, reactivateUrl }) {
    const lastActive = formatDate(vars.lastActiveAt) || 'your last dashboard visit';
    const computed = vars.deactivationAt || (vars.lastActiveAt ? addMonths(vars.lastActiveAt, 3) : null);
    const deactivation = formatDate(computed) || '3 months after your last dashboard activity';
    return buildEmail({
      heading: 'Your Napture developer account will be deactivated soon',
      paragraphs: [
        paragraph(
          `Your developer account has had no dashboard activity since ${escapeHtml(lastActive)}.`,
          `Your developer account has had no dashboard activity since ${lastActive}.`
        ),
        paragraph(
          `The account will be deactivated on <strong>${escapeHtml(deactivation)}</strong>, 3 months after the last activity. When the account is deactivated, your extensions move to draft and are hidden from the shop.`,
          `The account will be deactivated on ${deactivation}, 3 months after the last activity. When the account is deactivated, your extensions move to draft and are hidden from the shop.`
        ),
        plainParagraph('Want to keep your account? Use the reactivate link below before that date.')
      ],
      actionUrl: reactivateUrl || `${siteUrl}/developer`,
      actionLabel: 'Reactivate your account',
      unsubscribeUrl
    });
  },

  deactivated({ siteUrl, unsubscribeUrl, reactivateUrl }) {
    return buildEmail({
      heading: 'Your Napture developer account was deactivated',
      paragraphs: [
        plainParagraph('Your Napture Extension Shop developer account was deactivated because it was inactive for 3 months.'),
        plainParagraph('Your extensions moved to draft and are hidden from the shop.'),
        plainParagraph('You can bring your account back with the reactivate link below.')
      ],
      actionUrl: reactivateUrl || `${siteUrl}/developer`,
      actionLabel: 'Reactivate your account',
      unsubscribeUrl
    });
  },

  deleted({ siteUrl, unsubscribeUrl }) {
    return buildEmail({
      heading: 'Your Napture developer account was deleted',
      paragraphs: [
        plainParagraph('Your Napture Extension Shop developer account was deleted 5 months after your last dashboard activity.'),
        plainParagraph('You can create a new developer account at any time.')
      ],
      actionUrl: `${siteUrl}/developer/signup`,
      actionLabel: 'Create a new developer account',
      unsubscribeUrl
    });
  }
};

function createEmailService({ config, store, fetchImpl, logger = console, now = () => Date.now() }) {
  const fetchFn = fetchImpl || globalThis.fetch;

  function isoNow() {
    return new Date(now()).toISOString();
  }

  function ensureEmailData(data) {
    if (!data.email || typeof data.email !== 'object') data.email = { secret: '', queue: [], sent: [] };
    if (typeof data.email.secret !== 'string') data.email.secret = '';
    if (!Array.isArray(data.email.queue)) data.email.queue = [];
    if (!Array.isArray(data.email.sent)) data.email.sent = [];
    return data.email;
  }

  function secret() {
    if (store.data.email && store.data.email.secret) return store.data.email.secret;
    const generated = crypto.randomBytes(32).toString('hex');
    store.mutate((data) => {
      const email = ensureEmailData(data);
      if (!email.secret) email.secret = generated;
    });
    return store.data.email.secret;
  }

  function sign(developerId, purpose, expiresAt = '') {
    const payload = expiresAt ? `${purpose}:${developerId}:${expiresAt}` : `${purpose}:${developerId}`;
    return crypto.createHmac('sha256', secret()).update(payload).digest('base64url');
  }

  // Tokens are `<id>.<signature>` or, with an expiry, `<id>.<expiresAtMs>.<signature>`.
  function signToken(developerId, purpose = PURPOSE_UNSUBSCRIBE, options = {}) {
    if (!developerId) return '';
    const encodedId = Buffer.from(String(developerId), 'utf8').toString('base64url');
    const expiresAt = Number.isFinite(options.expiresAt) && options.expiresAt > 0 ? Math.floor(options.expiresAt) : 0;
    if (expiresAt) return `${encodedId}.${expiresAt}.${sign(developerId, purpose, expiresAt)}`;
    return `${encodedId}.${sign(developerId, purpose)}`;
  }

  function verifyToken(token, purpose = PURPOSE_UNSUBSCRIBE) {
    if (typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 2 && parts.length !== 3) return null;
    const encodedId = parts[0];
    const hasExpiry = parts.length === 3;
    const expiresAt = hasExpiry ? Number(parts[1]) : 0;
    const signature = hasExpiry ? parts[2] : parts[1];
    if (hasExpiry && (!Number.isFinite(expiresAt) || expiresAt <= 0)) return null;
    if (!encodedId || !signature) return null;
    let developerId;
    try {
      developerId = Buffer.from(encodedId, 'base64url').toString('utf8');
    } catch (error) {
      return null;
    }
    if (!developerId) return null;
    const expected = sign(developerId, purpose, hasExpiry ? expiresAt : '');
    const given = Buffer.from(signature);
    const wanted = Buffer.from(expected);
    if (given.length !== wanted.length || !crypto.timingSafeEqual(given, wanted)) return null;
    if (hasExpiry && now() > expiresAt) return null;
    return developerId;
  }

  function unsubscribeUrl(developerId) {
    return `${config.siteUrl}/developer/unsubscribe?token=${encodeURIComponent(signToken(developerId, PURPOSE_UNSUBSCRIBE))}`;
  }

  function reactivateUrl(developerId) {
    const token = signToken(developerId, PURPOSE_REACTIVATE, { expiresAt: now() + REACTIVATE_TOKEN_TTL_MS });
    return `${config.siteUrl}/developer/reactivate?token=${encodeURIComponent(token)}`;
  }

  function isSubscribed(developer) {
    return Boolean(developer && typeof developer.email === 'string' && developer.email.trim() && developer.emailSubscribed !== false);
  }

  function render(template, vars, developerId) {
    const builder = TEMPLATES[template];
    if (!builder) throw new Error(`Unknown email template: ${template}`);
    return builder({
      vars: vars && typeof vars === 'object' ? vars : {},
      siteUrl: config.siteUrl,
      unsubscribeUrl: developerId ? unsubscribeUrl(developerId) : `${config.siteUrl}/developer/settings`,
      reactivateUrl: developerId ? reactivateUrl(developerId) : `${config.siteUrl}/developer`
    });
  }

  function recordSent(entry) {
    store.mutate((data) => {
      const email = ensureEmailData(data);
      email.sent.push(entry);
      while (email.sent.length > MAX_SENT_LOG) email.sent.shift();
    });
  }

  async function deliver({ to, developerId, type, subject, html, text }) {
    const createdAt = isoNow();
    const id = crypto.randomBytes(8).toString('hex');

    if (!config.resendApiKey) {
      const queued = {
        id,
        to,
        developerId: developerId || null,
        type,
        subject,
        html,
        text,
        createdAt
      };
      store.mutate((data) => {
        const email = ensureEmailData(data);
        email.queue.push(queued);
        while (email.queue.length > MAX_QUEUE) email.queue.shift();
      });
      logger.log(`Email queued (RESEND_API_KEY is not set): ${type} -> ${to}`);
      return { status: 'queued', id };
    }

    let error = '';
    let providerId = '';
    try {
      if (!config.emailFrom) throw new Error('EMAIL_FROM is not set');
      if (typeof fetchFn !== 'function') throw new Error('fetch is not available');
      const response = await fetchFn(RESEND_API_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.resendApiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          from: config.emailFrom,
          to: [to],
          subject,
          html,
          text
        })
      });
      if (!response || !response.ok) {
        let detail = `Resend returned HTTP ${response ? response.status : 'error'}`;
        try {
          const body = await response.json();
          if (body && typeof body.message === 'string' && body.message) detail += `: ${body.message}`;
        } catch (parseError) {
          // Response body is not JSON; keep the status only.
        }
        throw new Error(detail);
      }
      let body = {};
      try {
        body = await response.json();
      } catch (parseError) {
        body = {};
      }
      providerId = body && typeof body.id === 'string' ? body.id : '';
    } catch (caught) {
      error = caught && caught.message ? caught.message : 'Unknown Resend error';
    }

    const status = error ? 'failed' : 'sent';
    recordSent({
      id,
      to,
      developerId: developerId || null,
      type,
      subject,
      status,
      error,
      providerId,
      createdAt,
      sentAt: isoNow()
    });
    if (error) {
      logger.error(`Email failed: ${type} -> ${to}: ${error}`);
      return { status: 'failed', id, error };
    }
    return { status: 'sent', id, providerId };
  }

  // Reusable helper for notifications and the account lifecycle: check the
  // developer's subscription, render the template and send or queue it.
  // Never throws; returns { status: 'sent'|'queued'|'skipped'|'failed', ... }.
  async function sendToDeveloper(developer, template, vars = {}) {
    try {
      if (!developer || !developer.id) return { status: 'skipped', reason: 'no_developer' };
      if (!isSubscribed(developer)) {
        if (!developer.email) return { status: 'skipped', reason: 'no_email' };
        return { status: 'skipped', reason: 'unsubscribed' };
      }
      const rendered = render(template, vars, developer.id);
      return await deliver({
        to: developer.email.trim(),
        developerId: developer.id,
        type: template,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text
      });
    } catch (caught) {
      const error = caught && caught.message ? caught.message : 'Unknown email error';
      logger.error(`Email failed: ${template}: ${error}`);
      return { status: 'failed', error };
    }
  }

  // Sends a notification to the fixed review address when a submission waits
  // for review. Never throws; returns { status: ... }.
  async function sendReviewNotification({ submission, developer } = {}) {
    try {
      if (!submission || !submission.id) return { status: 'skipped', reason: 'no_submission' };
      const record = submission.data || {};
      const rendered = render('new_submission', {
        extension: { name: record.name || '', slug: record.slug || '' },
        version: record.version || '',
        developer: developer && developer.username ? developer.username : '',
        isVersion: submission.kind === 'version',
        id: submission.id
      });
      return await deliver({
        to: REVIEW_NOTIFY_EMAIL,
        developerId: null,
        type: 'new_submission',
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text
      });
    } catch (caught) {
      const error = caught && caught.message ? caught.message : 'Unknown email error';
      logger.error(`Email failed: new_submission: ${error}`);
      return { status: 'failed', error };
    }
  }

  return {
    sendToDeveloper,
    sendReviewNotification,
    deliver,
    render,
    isSubscribed,
    isDownloadMilestone,
    signToken,
    verifyToken,
    unsubscribeUrl,
    reactivateUrl
  };
}

module.exports = {
  createEmailService,
  isDownloadMilestone,
  addMonths,
  emailTemplates: Object.keys(TEMPLATES),
  REVIEW_NOTIFY_EMAIL,
  PURPOSE_UNSUBSCRIBE,
  PURPOSE_REACTIVATE
};
