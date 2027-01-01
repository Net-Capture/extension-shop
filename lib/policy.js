'use strict';

// Privacy policy content, version helpers, the consent cookie and the shared
// consent popup markup used on signup and on the install flow.

const { escapeHtml } = require('./html');

const POLICY_COOKIE_NAME = 'shop_policy';
const POLICY_COOKIE_MAX_AGE = 365 * 24 * 60 * 60;
const POLICY_COOKIE_PATH = '/';

// Short version for the consent popup. The full policy is in
// PRIVACY_SECTIONS below; keep the two in step when shop data practices change.
const PRIVACY_POINTS = [
  'We store account details, extension content and contact emails to run the shop.',
  'We never store your password or auth ID in plain text. Email is never used to log in to a developer account.',
  'A signup email is subscribed to shop emails by default. You can unsubscribe at any time.',
  'We use IP addresses for rate limits and abuse prevention, and we keep aggregate download counts.',
  'Cloudflare protects the shop. Resend delivers email when enabled. Our servers are in Canada.'
];

// Full policy on /privacy. Section order matches the browser and Sync policies.
const PRIVACY_SECTIONS = [
  {
    heading: 'What this policy covers',
    html: [
      '<p>This policy covers the Napture Extension Shop at shop.napture.xyz. The <a href="https://napture.xyz/legal.html">Napture browser and napture.xyz Privacy Policy</a> and the <a href="https://sync.napture.xyz/privacy">Napture Sync Privacy Policy</a> cover those services.</p>',
      '<p>The shop lets people browse extensions and lets developers publish them. We run the shop on servers owned by Nebuff in Canada. Cloudflare and the other services listed below handle some data for us.</p>'
    ].join('\n')
  },
  {
    heading: 'Data we collect',
    html: [
      '<p><strong>Developer accounts.</strong> To create an account, we store your username, a password hash, a hash of your auth ID, and the version and time of the policy you accepted. You can add an email address, two-factor authentication and passkeys. We store the data needed for those features, including a two-factor secret and passkey public keys. We do not store your password or auth ID in plain text.</p>',
      '<p><strong>Extension content.</strong> When you publish, you give us the extension name, version, author names, short bio, long description, category, license, optional source link, a contact email, the extension .zip file and screenshots. We show the public fields on the extension page. We show the contact email only if you tick the box to make it public.</p>',
      '<p><strong>Email.</strong> Email is optional for a developer account and is never used to log in. If you enter an email at signup, you are subscribed to shop emails by default. You can unsubscribe in account settings or with the link in each email. Publishing asks for a separate contact email. Admins use that address for review questions.</p>',
      '<p><strong>Request data.</strong> Our server receives your IP address and standard request details when you use the shop. We use the IP address for rate limits and abuse prevention. Those counters stay in memory and reset after their time window. We do not write IP addresses into the shop data file or request log.</p>',
      '<p><strong>Download counts.</strong> We count downloads for each extension and in total. We keep daily counts for up to 400 days. Total counts stay. The counts are aggregate and are not linked to people.</p>',
      '<p><strong>Cookies.</strong> We use a session cookie to keep signed-in developers and admins signed in. By default, it lasts 12 hours. A policy cookie remembers which policy version you accepted for one year. The policy cookie is set by page script. Neither cookie is used for advertising.</p>'
    ].join('\n')
  },
  {
    heading: 'What we do not collect',
    html: [
      '<ul>',
      '  <li>No advertising trackers, third-party analytics or advertising cookies on shop pages.</li>',
      '  <li>No account, email address or password is needed to browse the shop.</li>',
      '  <li>No plaintext copy of your password or auth ID.</li>',
      '  <li>No sale of data and no data brokers.</li>',
      '</ul>'
    ].join('\n')
  },
  {
    heading: 'Who processes data',
    html: [
      '<p>Cloudflare protects Napture services from distributed denial-of-service (DDoS) attacks and routes their traffic. Cloudflare sees standard connection data such as your IP address, the requested URL, request and response headers, browser details and timestamps. It uses that data to route requests, block abusive traffic and protect the domain from DDoS attacks. Cloudflare handles that data under the <a href="https://www.cloudflare.com/privacypolicy/">Cloudflare Privacy Policy</a>. We do not use Cloudflare to track you or build a profile of your browsing.</p>',
      '<p>When Cloudflare Turnstile is on, the publish form loads a Cloudflare challenge. Cloudflare receives your IP address and the challenge response to check for spam.</p>',
      '<p>When email sending is on, Resend delivers shop emails. Resend receives the email address and message content. When email sending is off, messages stay in the shop data queue and the send is logged. They are not sent.</p>',
      '<p>The footer shows a Product Hunt badge image loaded from Product Hunt servers. Product Hunt sees standard request data for that image, such as your IP address and browser details.</p>',
      '<p>The shop server and its stored data run on servers owned by Nebuff in Canada. Cloudflare, Resend, Product Hunt and other providers handle data under their own policies.</p>'
    ].join('\n')
  },
  {
    heading: 'How long we keep data',
    html: [
      '<p>We keep account data while your account is active. With no dashboard activity, the default lifecycle is a warning after 76 days, deactivation after 90 days, and deletion after 150 days.</p>',
      '<p>When an account is deleted, we remove its profile data. Published extensions are unpublished and left without an owner. A small admin record with the username and dates stays in the deletion log. Submission records stay in the admin history.</p>',
      '<p>We keep published extension pages, files and their public details while the extension is listed. Uploaded files are removed when no current extension or open submission refers to them.</p>',
      '<p>We keep the last 200 sent or failed email records. When email sending is off, the queue keeps at most 1,000 messages. Daily download counts are deleted after 400 days. Total download counts stay.</p>'
    ].join('\n')
  },
  {
    heading: 'Your choices',
    html: [
      '<ul>',
      '  <li>You can browse the shop without an account.</li>',
      '  <li>You can change your account email or unsubscribe in account settings. Every shop email also has an unsubscribe link.</li>',
      '  <li>You choose whether your extension contact email is public.</li>',
      '  <li>To ask for a copy, correction or deletion of your account data, email us from the address on the account or include your username. We may ask you to sign in first.</li>',
      '  <li>You can clear shop cookies in your browser. If you clear the policy cookie, the consent popup shows again.</li>',
      '</ul>'
    ].join('\n')
  },
  {
    heading: 'Changes',
    html: '<p>When this policy changes, we update the version and date at the top. If a change affects how the shop handles personal data, we ask you to accept the new version before you create an account or install an extension. We will not quietly widen what we collect.</p>'
  },
  {
    heading: 'Contact',
    html: '<p>If you have questions, corrections or concerns, email <a href="mailto:nebuff@proton.me">nebuff@proton.me</a>.</p>'
  }
];

function policyVersion(config) {
  const value = config && config.privacyVersion !== undefined ? String(config.privacyVersion).trim() : '';
  return value || '2';
}

function policyVersionDate(config) {
  const value = config && config.privacyVersionDate !== undefined ? String(config.privacyVersionDate).trim() : '';
  return value || 'January 1, 2027';
}

function policyVersionLabel(config) {
  return `Version ${policyVersion(config)}, ${policyVersionDate(config)}`;
}

function policyCookie(config) {
  return `${POLICY_COOKIE_NAME}=${encodeURIComponent(policyVersion(config))}; Path=${POLICY_COOKIE_PATH}; Max-Age=${POLICY_COOKIE_MAX_AGE}; SameSite=Lax`;
}

function policyCookieValue(cookieHeader) {
  const match = new RegExp(`(?:^|;\\s*)${POLICY_COOKIE_NAME}=([^;]*)`).exec(String(cookieHeader || ''));
  if (!match) return '';
  try {
    return decodeURIComponent(match[1]);
  } catch (error) {
    return '';
  }
}

function hasAcceptedPolicy(cookieHeader, config) {
  return policyCookieValue(cookieHeader) === policyVersion(config);
}

function policyPointsHtml() {
  return PRIVACY_POINTS.map((point) => `      <li>${escapeHtml(point)}</li>`).join('\n');
}

function privacySectionsHtml() {
  return PRIVACY_SECTIONS.map((section) => [
    '      <section class="privacy-section">',
    `        <h2 class="section-title">${escapeHtml(section.heading)}</h2>`,
    section.html,
    '      </section>'
  ].join('\n')).join('\n');
}

// One popup for every flow. With `action`, the checkbox and Continue button
// are a normal POST form (the install gate works without JavaScript). Without
// `action`, /policy.js opens the dialog and handles the action.
function policyDialogHtml({ config, mode = 'signup', action = '', open = false, errorMessage = '' }) {
  const version = escapeHtml(policyVersion(config));
  const label = escapeHtml(policyVersionLabel(config));
  const useForm = Boolean(action);
  const errorLine = errorMessage
    ? `        <p class="nb-error field-error" role="alert">${escapeHtml(errorMessage)}</p>`
    : '        <p class="nb-error field-error" data-policy-error role="alert" hidden>Please tick the box to continue.</p>';
  const controls = [
    useForm ? `        <input type="hidden" name="policyVersion" value="${version}">` : '',
    '        <label class="nb-checkbox check-row" for="policy-agree">',
    `          <input type="checkbox" id="policy-agree" name="policyAgreed" value="yes" data-policy-agree${useForm ? ' required' : ''}>`,
    '          <span>I agree to the Privacy Policy.</span>',
    '        </label>',
    errorLine,
    '        <div class="form-actions">',
    `          <button type="${useForm ? 'submit' : 'button'}" class="nb-btn nb-btn--primary nb-btn--lg" data-policy-continue${useForm ? '' : ' disabled'}>Continue</button>`,
    '        </div>'
  ].filter(Boolean).join('\n');
  const body = useForm
    ? `      <form method="post" action="${escapeHtml(action)}" class="policy-form" data-policy-form>\n${controls}\n      </form>`
    : `      <div class="policy-form" data-policy-form>\n${controls}\n      </div>`;

  return [
    `<dialog class="policy-dialog" id="policy-dialog" data-policy-dialog data-policy-mode="${escapeHtml(mode)}" data-policy-version="${version}" data-policy-cookie="${POLICY_COOKIE_NAME}" aria-labelledby="policy-dialog-title" aria-describedby="policy-dialog-desc"${open ? ' open' : ''}>`,
    '  <div class="policy-dialog-body">',
    '    <h2 class="section-title" id="policy-dialog-title">Before you continue</h2>',
    '    <p class="nb-hint" id="policy-dialog-desc">Here is a short summary of how the Napture Extension Shop handles data.</p>',
    '    <ul class="policy-points">',
    policyPointsHtml(),
    '    </ul>',
    `    <p class="nb-hint">Read the <a href="/privacy" target="_blank" rel="noopener">Privacy Policy</a> (${label}).</p>`,
    body,
    '  </div>',
    '</dialog>'
  ].join('\n');
}

module.exports = {
  POLICY_COOKIE_NAME,
  POLICY_COOKIE_MAX_AGE,
  POLICY_COOKIE_PATH,
  PRIVACY_POINTS,
  PRIVACY_SECTIONS,
  policyVersion,
  policyVersionDate,
  policyVersionLabel,
  policyCookie,
  policyCookieValue,
  hasAcceptedPolicy,
  policyPointsHtml,
  privacySectionsHtml,
  policyDialogHtml
};
