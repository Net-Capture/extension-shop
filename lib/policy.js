'use strict';

// Privacy policy content, version helpers, the consent cookie and the shared
// consent popup markup used on signup and on the install flow.

const { escapeHtml } = require('./html');

const POLICY_COOKIE_NAME = 'shop_policy';
const POLICY_COOKIE_MAX_AGE = 365 * 24 * 60 * 60;
const POLICY_COOKIE_PATH = '/';

const PRIVACY_POINTS = [
  'IP addresses may be collected for DDoS prevention, rate limiting and other trust and safety work.',
  'Email addresses are only collected when someone chooses to subscribe to emails. They are never used for authentication or account creation.',
  'Download counts are collected for analytics and server performance.',
  'The shop is protected by Cloudflare.',
  'All services connected to the Napture Extension Shop are hosted on servers owned by nebuff, in Canada.'
];

function policyVersion(config) {
  const value = config && config.privacyVersion !== undefined ? String(config.privacyVersion).trim() : '';
  return value || '1';
}

function policyVersionDate(config) {
  const value = config && config.privacyVersionDate !== undefined ? String(config.privacyVersionDate).trim() : '';
  return value || '27 December 2026';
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
  policyVersion,
  policyVersionDate,
  policyVersionLabel,
  policyCookie,
  policyCookieValue,
  hasAcceptedPolicy,
  policyDialogHtml
};
