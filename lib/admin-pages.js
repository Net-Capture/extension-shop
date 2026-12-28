'use strict';

// Server-rendered admin pages. No scripts are loaded on these pages, no form
// works without the session CSRF token, and every response is marked noindex.

const { escapeHtml, formatBytes, formatDate, formatNumber, layout, CHECK_ICON } = require('./html');
const { CATEGORIES, LICENSES } = require('./config');
const { publishFormFields, uploadFields, fieldError } = require('./pages');

function adminHeader({ admin, active, pendingCount, csrf }) {
  if (!admin) {
    return [
      '<header id="site-header">',
      '  <div class="header-container">',
      '    <a class="brand-link" href="/admin" aria-label="Napture Extension Shop admin">',
      '      <div class="brand">',
      '        <img src="/assets/logo.png" alt="Napture Logo" class="brand-logo" width="32" height="32">',
      '        <span class="brand-title">Napture</span>',
      '      </div>',
      '    </a>',
      '    <nav class="nav-links" aria-label="Main">',
      '      <a class="nav-link" href="/">View shop</a>',
      '    </nav>',
      '  </div>',
      '</header>'
    ].join('\n');
  }
  const link = (href, label, key) =>
    `<a class="nav-link${active === key ? ' is-active' : ''}" href="${href}">${label}</a>`;
  const count = pendingCount > 0 ? ` <span class="nav-count">${pendingCount}</span>` : '';
  return [
    '<header id="site-header">',
    '  <div class="header-container">',
    '    <a class="brand-link" href="/admin" aria-label="Napture Extension Shop admin">',
    '      <div class="brand">',
    '        <img src="/assets/logo.png" alt="Napture Logo" class="brand-logo" width="32" height="32">',
    '        <span class="brand-title">Napture</span>',
    '      </div>',
    '    </a>',
    '    <nav class="nav-links admin-nav" aria-label="Admin">',
    `      ${link('/admin', 'Dashboard', 'dashboard')}`,
    `      <a class="nav-link${active === 'submissions' ? ' is-active' : ''}" href="/admin/submissions">Submissions${count}</a>`,
    `      ${link('/admin/published', 'Published', 'published')}`,
    `      ${link('/admin/published/new', 'New extension', 'new')}`,
    `      ${link('/admin/developers', 'Developers', 'developers')}`,
    `      ${link('/admin/page-edits', 'Page edits', 'page-edits')}`,
    `      ${link('/admin/emails', 'Emails', 'emails')}`,
    '      <a class="nav-link" href="/" target="_blank" rel="noopener">View shop</a>',
    `      <form class="logout-form" method="post" action="/admin/logout"><input type="hidden" name="_csrf" value="${escapeHtml(csrf)}"><button type="submit" class="nb-btn nb-btn--secondary nb-btn--sm">Log out</button></form>`,
    '    </nav>',
    '  </div>',
    '</header>'
  ].join('\n');
}

function adminLayout({ title, admin, active, pendingCount, csrf, content, config }) {
  return layout({
    title: `${title} — Napture Extension Shop Admin`,
    description: 'Napture Extension Shop admin.',
    noindex: true,
    siteUrl: config.siteUrl,
    bodyClass: 'shop-page admin-page',
    mainClass: 'admin-main',
    header: adminHeader({ admin, active, pendingCount, csrf }),
    content
  });
}

function noticeHtml(notice, errorMessage) {
  return [
    errorMessage ? `<div class="form-status is-error" role="alert">${escapeHtml(errorMessage)}</div>` : '',
    notice ? `<div class="form-status is-success" role="status">${escapeHtml(notice)}</div>` : ''
  ].filter(Boolean).join('\n');
}

function adminMessagePage({ config, title, heading, message, linkHref = '/admin', linkLabel = 'Continue' }) {
  const content = [
    '<div class="install-wrap">',
    '  <div class="nb-card install-card">',
    `    <h1 class="page-title">${escapeHtml(heading)}</h1>`,
    `    <p class="shop-lede install-lede">${escapeHtml(message)}</p>`,
    `    <div class="install-actions"><a class="nb-btn nb-btn--primary nb-btn--lg" href="${escapeHtml(linkHref)}">${escapeHtml(linkLabel)}</a></div>`,
    '  </div>',
    '</div>'
  ].join('\n');
  return layout({
    title: `${title} — Napture Extension Shop Admin`,
    description: 'Napture Extension Shop admin.',
    noindex: true,
    siteUrl: config.siteUrl,
    bodyClass: 'shop-page admin-page',
    mainClass: 'admin-main',
    header: adminHeader({}),
    content
  });
}

function renderSetupStep1({ config, csrf, values = {}, errors = {}, errorMessage = '' }) {
  const content = [
    '<div class="admin-narrow">',
    '  <div class="page-head">',
    '    <h1 class="page-title">Set up the admin account</h1>',
    '    <p class="shop-lede">There is no admin account yet. Create one with the setup token from the server environment.</p>',
    '  </div>',
    noticeHtml('', errorMessage || (!config.setupToken ? 'SETUP_TOKEN is not set on the server. Add it to the environment and restart before setting up the admin account.' : '')),
    '<form class="nb-card shop-form" method="post" action="/admin/setup">',
    `  <input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">`,
    '  <input type="hidden" name="stage" value="account">',
    '  <div class="nb-field">',
    '    <label class="nb-label" for="setupToken">Setup token</label>',
    `    <input class="nb-input${errors.setupToken ? ' is-invalid' : ''}" id="setupToken" name="setupToken" type="password" required autocomplete="off" value="">`,
    '    <p class="nb-hint">The value of SETUP_TOKEN in the server environment.</p>',
    fieldError(errors, 'setupToken'),
    '  </div>',
    '  <div class="nb-field">',
    '    <label class="nb-label" for="email">Email</label>',
    `    <input class="nb-input${errors.email ? ' is-invalid' : ''}" id="email" name="email" type="email" maxlength="160" required value="${escapeHtml(values.email || '')}" autocomplete="username" autocapitalize="none" spellcheck="false">`,
    '    <p class="nb-hint">This email is your admin account name. You will use it to log in.</p>',
    fieldError(errors, 'email'),
    '  </div>',
    '  <div class="form-grid">',
    '    <div class="nb-field">',
    '      <label class="nb-label" for="password">Password</label>',
    `      <input class="nb-input${errors.password ? ' is-invalid' : ''}" id="password" name="password" type="password" minlength="12" required autocomplete="new-password">`,
    '      <p class="nb-hint">At least 12 characters.</p>',
    fieldError(errors, 'password'),
    '    </div>',
    '    <div class="nb-field">',
    '      <label class="nb-label" for="confirmPassword">Repeat password</label>',
    `      <input class="nb-input${errors.confirmPassword ? ' is-invalid' : ''}" id="confirmPassword" name="confirmPassword" type="password" minlength="12" required autocomplete="new-password">`,
    fieldError(errors, 'confirmPassword'),
    '    </div>',
    '  </div>',
    '  <div class="form-actions"><button type="submit" class="nb-btn nb-btn--primary nb-btn--lg">Create admin account</button></div>',
    '</form>',
    '</div>'
  ].filter(Boolean).join('\n');

  return layout({
    title: 'Admin setup — Napture Extension Shop Admin',
    description: 'Napture Extension Shop admin setup.',
    noindex: true,
    siteUrl: config.siteUrl,
    bodyClass: 'shop-page admin-page',
    mainClass: 'admin-main',
    header: adminHeader({}),
    content
  });
}

function renderSetupStep2({ config, csrf, secret, otpauthUrl, qr, errorMessage = '' }) {
  const content = [
    '<div class="admin-narrow">',
    '  <div class="page-head">',
    '    <h1 class="page-title">Add the authenticator</h1>',
    '    <p class="shop-lede">Scan this QR code with your password manager or authenticator app, then enter one 6 digit code to confirm.</p>',
    '  </div>',
    noticeHtml('', errorMessage),
    '<div class="nb-card shop-form setup-totp">',
    '  <div class="qr-box">' + qr + '</div>',
    '  <div class="totp-secret">',
    '    <span class="nb-label">Manual setup key</span>',
    `    <code class="secret-code">${escapeHtml(secret)}</code>`,
    '    <p class="nb-hint">If the QR code does not scan, add this key in the app. Account: Napture Extension Shop.</p>',
    '  </div>',
    '<form method="post" action="/admin/setup" class="totp-form">',
    `  <input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">`,
    '  <input type="hidden" name="stage" value="confirm">',
    '  <div class="nb-field">',
    '    <label class="nb-label" for="totpCode">6 digit code</label>',
    '    <input class="nb-input code-input" id="totpCode" name="totpCode" type="text" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autocomplete="one-time-code">',
    '  </div>',
    '  <button type="submit" class="nb-btn nb-btn--primary nb-btn--lg">Confirm and finish setup</button>',
    '</form>',
    '</div>',
    '</div>'
  ].join('\n');

  return layout({
    title: 'Confirm authenticator — Napture Extension Shop Admin',
    description: 'Napture Extension Shop admin setup.',
    noindex: true,
    siteUrl: config.siteUrl,
    bodyClass: 'shop-page admin-page',
    mainClass: 'admin-main',
    header: adminHeader({}),
    content
  });
}

function renderBackupCodes({ config, codes, recoveryCode = '', recovery = false }) {
  const content = [
    '<div class="admin-narrow">',
    '  <div class="page-head">',
    `    <h1 class="page-title">${recovery ? 'Recovery complete: save your new backup codes' : 'Save your backup and recovery codes'}</h1>`,
    recovery
      ? '    <p class="shop-lede">Your password is reset and the new authenticator is ready. Save these new backup codes now. Each code works one time instead of the 6 digit code if you lose your authenticator. The old backup codes and the old authenticator no longer work.</p>'
      : '    <p class="shop-lede">These 8 backup codes are shown once. Each code can be used one time instead of the 6 digit code if you lose your authenticator. Keep them somewhere safe.</p>',
    '  </div>',
    '  <div class="nb-card shop-form">',
    '    <div class="backup-codes">',
    ...codes.map((code) => `      <code class="backup-code">${escapeHtml(code)}</code>`),
    '    </div>',
    recoveryCode
      ? [
        '    <div class="recovery-code-box">',
        '      <span class="nb-label">Recovery code</span>',
        `      <code class="secret-code recovery-code">${escapeHtml(recoveryCode)}</code>`,
        '      <p class="nb-hint">20 digits, shown once. If you lose your password and authenticator, open the “Lost access?” page at /admin/recover and enter this code. It lets you set a new password and a new authenticator. After that it stops working.</p>',
        '    </div>'
      ].join('\n')
      : '',
    '    <div class="form-status is-info" role="note">Save these codes now. They will not be shown again.</div>',
    recovery
      ? '    <p class="nb-hint">After you log in with your new password, you can make a new recovery code from the dashboard.</p>'
      : '',
    '    <div class="form-actions"><a class="nb-btn nb-btn--primary nb-btn--lg" href="/admin/login">Go to login</a></div>',
    '  </div>',
    '</div>'
  ].filter(Boolean).join('\n');

  return layout({
    title: recovery ? 'New backup codes — Napture Extension Shop Admin' : 'Backup codes — Napture Extension Shop Admin',
    description: 'Napture Extension Shop admin.',
    noindex: true,
    siteUrl: config.siteUrl,
    bodyClass: 'shop-page admin-page',
    mainClass: 'admin-main',
    header: adminHeader({}),
    content
  });
}

function renderLogin({ config, csrf, values = {}, errorMessage = '' }) {
  const content = [
    '<div class="admin-narrow">',
    '  <div class="page-head">',
    '    <h1 class="page-title">Log in</h1>',
    '    <p class="shop-lede">Enter your email, password and 6 digit code. A backup code works in place of the 6 digit code.</p>',
    '  </div>',
    noticeHtml('', errorMessage),
    '<form class="nb-card shop-form" method="post" action="/admin/login">',
    `  <input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">`,
    '  <div class="nb-field">',
    '    <label class="nb-label" for="email">Email</label>',
    `    <input class="nb-input" id="email" name="email" type="email" maxlength="160" required value="${escapeHtml(values.email || '')}" autocomplete="username" autocapitalize="none" spellcheck="false">`,
    '  </div>',
    '  <div class="nb-field">',
    '    <label class="nb-label" for="password">Password</label>',
    '    <input class="nb-input" id="password" name="password" type="password" required autocomplete="current-password">',
    '  </div>',
    '  <div class="nb-field">',
    '    <label class="nb-label" for="code">6 digit code or backup code</label>',
    '    <input class="nb-input" id="code" name="code" type="text" maxlength="16" required autocomplete="one-time-code" placeholder="123456 or ABCD-EFGH">',
    '  </div>',
    '  <div class="form-actions"><button type="submit" class="nb-btn nb-btn--primary nb-btn--lg">Log in</button></div>',
    '</form>',
    '  <p class="admin-help"><a href="/admin/recover">Lost access?</a></p>',
    '</div>'
  ].join('\n');

  return layout({
    title: 'Log in — Napture Extension Shop Admin',
    description: 'Napture Extension Shop admin login.',
    noindex: true,
    siteUrl: config.siteUrl,
    bodyClass: 'shop-page admin-page',
    mainClass: 'admin-main',
    header: adminHeader({}),
    content
  });
}

function renderRecoverStep1({ config, csrf, errorMessage = '' }) {
  const content = [
    '<div class="admin-narrow">',
    '  <div class="page-head">',
    '    <h1 class="page-title">Recover admin access</h1>',
    '    <p class="shop-lede">Enter the 20 digit recovery code you saved at setup or made in the admin panel. It is shown as 5 groups of 4 digits.</p>',
    '  </div>',
    noticeHtml('', errorMessage),
    '<form class="nb-card shop-form" method="post" action="/admin/recover">',
    `  <input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">`,
    '  <input type="hidden" name="stage" value="verify">',
    '  <div class="nb-field">',
    '    <label class="nb-label" for="recoveryCode">Recovery code</label>',
    '    <input class="nb-input code-input recovery-input" id="recoveryCode" name="recoveryCode" type="text" inputmode="numeric" maxlength="40" required autocomplete="off" placeholder="1234 5678 9012 3456 7890" spellcheck="false">',
    '    <p class="nb-hint">Spaces and dashes are ignored. After this code is used, it stops working.</p>',
    '  </div>',
    '  <div class="form-actions"><button type="submit" class="nb-btn nb-btn--primary nb-btn--lg">Continue</button></div>',
    '</form>',
    '  <p class="admin-help"><a href="/admin/login">← Back to login</a></p>',
    '</div>'
  ].join('\n');

  return layout({
    title: 'Recover admin access — Napture Extension Shop Admin',
    description: 'Napture Extension Shop admin recovery.',
    noindex: true,
    siteUrl: config.siteUrl,
    bodyClass: 'shop-page admin-page',
    mainClass: 'admin-main',
    header: adminHeader({}),
    content
  });
}

function renderRecoverStep2({ config, csrf, errors = {}, errorMessage = '' }) {
  const content = [
    '<div class="admin-narrow">',
    '  <div class="page-head">',
    '    <h1 class="page-title">Set a new password</h1>',
    '    <p class="shop-lede">Your recovery code was accepted. Set a new password. The old authenticator and the old backup codes are removed, and you get a new QR code to scan on the next step.</p>',
    '  </div>',
    noticeHtml('', errorMessage),
    '<form class="nb-card shop-form" method="post" action="/admin/recover">',
    `  <input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">`,
    '  <input type="hidden" name="stage" value="password">',
    '  <div class="nb-field">',
    '    <label class="nb-label" for="password">New password</label>',
    `    <input class="nb-input${errors.password ? ' is-invalid' : ''}" id="password" name="password" type="password" minlength="12" required autocomplete="new-password">`,
    '    <p class="nb-hint">At least 12 characters.</p>',
    fieldError(errors, 'password'),
    '  </div>',
    '  <div class="nb-field">',
    '    <label class="nb-label" for="confirmPassword">Repeat new password</label>',
    `    <input class="nb-input${errors.confirmPassword ? ' is-invalid' : ''}" id="confirmPassword" name="confirmPassword" type="password" minlength="12" required autocomplete="new-password">`,
    fieldError(errors, 'confirmPassword'),
    '  </div>',
    '  <div class="form-actions"><button type="submit" class="nb-btn nb-btn--primary nb-btn--lg">Set new password</button></div>',
    '</form>',
    '</div>'
  ].filter(Boolean).join('\n');

  return layout({
    title: 'Set a new password — Napture Extension Shop Admin',
    description: 'Napture Extension Shop admin recovery.',
    noindex: true,
    siteUrl: config.siteUrl,
    bodyClass: 'shop-page admin-page',
    mainClass: 'admin-main',
    header: adminHeader({}),
    content
  });
}

function renderRecoverStep3({ config, csrf, secret, qr, errorMessage = '' }) {
  const content = [
    '<div class="admin-narrow">',
    '  <div class="page-head">',
    '    <h1 class="page-title">Add the new authenticator</h1>',
    '    <p class="shop-lede">Your password is set and the old authenticator is removed. Scan this new QR code with your password manager or authenticator app, then enter one 6 digit code to confirm.</p>',
    '  </div>',
    noticeHtml('', errorMessage),
    '<div class="nb-card shop-form setup-totp">',
    '  <div class="qr-box">' + qr + '</div>',
    '  <div class="totp-secret">',
    '    <span class="nb-label">Manual setup key</span>',
    `    <code class="secret-code">${escapeHtml(secret)}</code>`,
    '    <p class="nb-hint">If the QR code does not scan, add this key in the app. Account: Napture Extension Shop.</p>',
    '  </div>',
    '<form method="post" action="/admin/recover" class="totp-form">',
    `  <input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">`,
    '  <input type="hidden" name="stage" value="confirm">',
    '  <div class="nb-field">',
    '    <label class="nb-label" for="totpCode">6 digit code</label>',
    '    <input class="nb-input code-input" id="totpCode" name="totpCode" type="text" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autocomplete="one-time-code">',
    '  </div>',
    '  <button type="submit" class="nb-btn nb-btn--primary nb-btn--lg">Confirm and finish recovery</button>',
    '</form>',
    '</div>',
    '</div>'
  ].join('\n');

  return layout({
    title: 'Confirm new authenticator — Napture Extension Shop Admin',
    description: 'Napture Extension Shop admin recovery.',
    noindex: true,
    siteUrl: config.siteUrl,
    bodyClass: 'shop-page admin-page',
    mainClass: 'admin-main',
    header: adminHeader({}),
    content
  });
}

function statusBadge(status) {
  const map = {
    pending: 'nb-badge--warning',
    approved: 'nb-badge--success',
    rejected: 'nb-badge--danger',
    published: 'nb-badge--success',
    unpublished: 'nb-badge--warning',
    active: 'nb-badge--success',
    deactivated: 'nb-badge--warning',
    deleted: ''
  };
  return `<span class="nb-badge ${map[status] || ''}">${escapeHtml(status)}</span>`;
}

function renderDashboard({ config, csrf, admin, stats }) {
  const maxCount = Math.max(1, ...stats.daily.map((d) => d.count));
  const chartWidth = 620;
  const chartHeight = 200;
  const left = 24;
  const baseY = 150;
  const barStep = 42;
  const barWidth = 26;
  const bars = stats.daily.map((d, i) => {
    const barHeight = d.count > 0 ? Math.max(4, Math.round((d.count / maxCount) * 110)) : 0;
    const x = left + i * barStep;
    const y = baseY - barHeight;
    return [
      `<g class="chart-group">`,
      `<rect class="chart-bar" x="${x}" y="${y}" width="${barWidth}" height="${barHeight}" rx="3"><title>${escapeHtml(d.date)}: ${d.count} downloads</title></rect>`,
      d.count > 0 ? `<text class="chart-value" x="${x + barWidth / 2}" y="${y - 5}" text-anchor="middle">${d.count}</text>` : '',
      `<text class="chart-label" x="${x + barWidth / 2}" y="168" text-anchor="middle">${escapeHtml(d.date.slice(5))}</text>`,
      `</g>`
    ].filter(Boolean).join('');
  }).join('');

  const topRows = stats.top.length
    ? stats.top.map((ext, i) => [
      '<tr>',
      `<td class="cell-rank">${i + 1}</td>`,
      `<td><a href="/extensions/${escapeHtml(ext.slug)}" target="_blank" rel="noopener">${escapeHtml(ext.name)}</a></td>`,
      `<td class="cell-num">${formatNumber(ext.today)}</td>`,
      `<td class="cell-num">${formatNumber(ext.total)}</td>`,
      '</tr>'
    ].join('')).join('\n')
    : '<tr><td colspan="4" class="table-empty">No published extensions yet.</td></tr>';

  const content = [
    '<div class="admin-wrap">',
    '  <div class="page-head admin-head">',
    '    <h1 class="page-title">Shop dashboard</h1>',
    '    <p class="shop-lede">Stats for the Napture Extension Shop.</p>',
    '  </div>',
    '  <div class="stat-grid">',
    '    <div class="nb-card stat-card"><span class="stat-label">Published extensions</span><span class="stat-value">' + formatNumber(stats.publishedCount) + '</span></div>',
    '    <div class="nb-card stat-card"><span class="stat-label">Total downloads</span><span class="stat-value">' + formatNumber(stats.totalDownloads) + '</span></div>',
    '    <div class="nb-card stat-card"><span class="stat-label">Downloads today</span><span class="stat-value">' + formatNumber(stats.downloadsToday) + '</span></div>',
    '    <div class="nb-card stat-card"><span class="stat-label">Downloads, last 7 days</span><span class="stat-value">' + formatNumber(stats.downloadsLast7Days) + '</span></div>',
    '    <div class="nb-card stat-card stat-card--link"><a href="/admin/submissions"><span class="stat-label">Pending submissions</span><span class="stat-value">' + formatNumber(stats.pendingSubmissions) + '</span></a></div>',
    '  </div>',
    '  <section class="nb-card admin-card" aria-labelledby="chart-title">',
    '    <div class="admin-card-head"><h2 class="section-title" id="chart-title">Downloads per day</h2><span class="nb-hint">Last 14 days (UTC)</span></div>',
    `    <svg class="chart-svg" viewBox="0 0 ${chartWidth} ${chartHeight}" role="img" aria-label="Daily downloads for the last 14 days">`,
    `      <line class="chart-axis" x1="${left}" y1="${baseY}" x2="${left + 14 * barStep}" y2="${baseY}"/>`,
    `      ${bars}`,
    '    </svg>',
    '  </section>',
    '  <section class="nb-card admin-card" aria-labelledby="top-title">',
    '    <div class="admin-card-head"><h2 class="section-title" id="top-title">Top extensions</h2><a class="section-link" href="/admin/published">Manage extensions →</a></div>',
    '    <div class="table-wrap">',
    '      <table class="admin-table">',
    '        <thead><tr><th>#</th><th>Extension</th><th class="cell-num">Today</th><th class="cell-num">Total</th></tr></thead>',
    `        <tbody>${topRows}</tbody>`,
    '      </table>',
    '    </div>',
    '  </section>',
    '  <section class="nb-card admin-card" aria-labelledby="recovery-title">',
    '    <div class="admin-card-head"><h2 class="section-title" id="recovery-title">Recovery code</h2></div>',
    hasActiveRecoveryCode(admin)
      ? '    <p class="nb-hint">A recovery code is active for this account. Use it on the <a class="section-link" href="/admin/recover">Lost access?</a> page if you lose your password and authenticator.</p>'
      : [
        '    <p class="nb-hint">This account has no active recovery code. Make one now and save it somewhere safe. On the <a class="section-link" href="/admin/recover">Lost access?</a> page it lets you set a new password and a new authenticator. The code is shown once.</p>',
        '    <form method="post" action="/admin/recovery-code" class="review-form">',
        `      <input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">`,
        '      <button type="submit" class="nb-btn nb-btn--primary">Generate recovery code</button>',
        '    </form>'
      ].join('\n'),
    '  </section>',
    '</div>'
  ].join('\n');

  return adminLayout({
    title: 'Dashboard',
    admin,
    active: 'dashboard',
    pendingCount: stats.pendingSubmissions,
    csrf,
    config,
    content
  });
}

function hasActiveRecoveryCode(admin) {
  return Boolean(admin && admin.recoveryCode && admin.recoveryCode.hash && admin.recoveryCode.salt && !admin.recoveryCode.usedAt);
}

function renderGeneratedRecoveryCode({ config, csrf, admin, pendingCount, code }) {
  const content = [
    '<div class="admin-wrap">',
    '  <div class="page-head admin-head">',
    '    <h1 class="page-title">Save your recovery code</h1>',
    '    <p class="shop-lede">This 20 digit code is shown once. Use it on the “Lost access?” page at /admin/recover if you lose your password and authenticator. Any older recovery code no longer works.</p>',
    '  </div>',
    '  <div class="nb-card admin-card">',
    '    <div class="recovery-code-box">',
    `      <code class="secret-code recovery-code">${escapeHtml(code)}</code>`,
    '    </div>',
    '    <div class="form-status is-info" role="note">Save this code now. It will not be shown again.</div>',
    '    <div class="form-actions"><a class="nb-btn nb-btn--primary" href="/admin">Back to dashboard</a></div>',
    '  </div>',
    '</div>'
  ].join('\n');

  return adminLayout({
    title: 'Recovery code',
    admin,
    active: 'dashboard',
    pendingCount,
    csrf,
    config,
    content
  });
}

function developerName(developers, id) {
  if (!id) return '';
  const dev = (developers || []).find((item) => item.id === id);
  return dev ? dev.username : '';
}

function renderSubmissions({ config, csrf, submissions, developers = [] }) {
  const ordered = submissions.slice().sort((a, b) => {
    const rank = { pending: 0, rejected: 1, approved: 2 };
    return (rank[a.status] ?? 3) - (rank[b.status] ?? 3) || String(b.submittedAt).localeCompare(String(a.submittedAt));
  });
  const rows = ordered.length
    ? ordered.map((sub) => {
      const record = sub.data || {};
      const devName = developerName(developers, sub.developerId);
      const kindLabel = sub.kind === 'version' ? ' version' : '';
      return [
        '<tr>',
        `<td><a href="/admin/submissions/${escapeHtml(sub.id)}">${escapeHtml(record.name || '')}</a>${kindLabel ? '<span class="nb-badge">version</span>' : ''}</td>`,
        `<td>${escapeHtml(record.author || '')}</td>`,
        `<td>${escapeHtml(record.email || '')}</td>`,
        `<td>${escapeHtml(devName || '—')}</td>`,
        `<td>${formatDate(sub.submittedAt)}</td>`,
        `<td>${escapeHtml(record.version || '')}</td>`,
        `<td class="cell-num">${formatBytes(record.size || 0)}</td>`,
        `<td>${statusBadge(sub.status)}</td>`,
        `<td><a class="nb-btn nb-btn--secondary nb-btn--sm" href="/admin/submissions/${escapeHtml(sub.id)}">Open</a></td>`,
        '</tr>'
      ].join('');
    }).join('\n')
    : '<tr><td colspan="9" class="table-empty">No submissions yet.</td></tr>';

  const pendingCount = submissions.filter((sub) => sub.status === 'pending').length;
  const content = [
    '<div class="admin-wrap">',
    '  <div class="page-head admin-head">',
    '    <h1 class="page-title">Submissions</h1>',
    `    <p class="shop-lede">${pendingCount} pending, ${submissions.length} total. Rejected submissions stay listed.</p>`,
    '  </div>',
    '  <div class="nb-card admin-card">',
    '    <div class="table-wrap">',
    '      <table class="admin-table">',
    '        <thead><tr><th>Name</th><th>Author</th><th>Email</th><th>Developer</th><th>Date</th><th>Version</th><th class="cell-num">Size</th><th>Status</th><th></th></tr></thead>',
    `        <tbody>${rows}</tbody>`,
    '      </table>',
    '    </div>',
    '  </div>',
    '</div>'
  ].join('\n');

  return adminLayout({ title: 'Submissions', admin: true, active: 'submissions', pendingCount, csrf, config, content });
}

function categoryOptions(selected) {
  return CATEGORIES.map((item) => `<option value="${escapeHtml(item)}"${item === selected ? ' selected' : ''}>${escapeHtml(item)}</option>`).join('');
}

function licenseOptions(selected) {
  const current = selected || 'NONE';
  return LICENSES.map((item) => `<option value="${escapeHtml(item)}"${item === current ? ' selected' : ''}>${escapeHtml(item)}</option>`).join('');
}

function submissionDetailContent({ config, csrf, submission, developers = [] }) {
  const record = submission.data || {};
  const shots = Array.isArray(record.screenshots) ? record.screenshots : [];
  const editable = submission.status !== 'approved';
  const devName = developerName(developers, submission.developerId);
  const isVersion = submission.kind === 'version';
  const shotHtml = shots.length
    ? `<div class="shot-grid">${shots.map((shot) => `<a class="shot-item" href="/media/${escapeHtml(shot.file)}" target="_blank" rel="noopener"><img src="/media/${escapeHtml(shot.file)}" alt="Screenshot" loading="lazy"></a>`).join('')}</div>`
    : '<p class="nb-hint">No screenshots.</p>';

  const content = [
    '<div class="admin-wrap">',
    '  <a class="back-link" href="/admin/submissions">← All submissions</a>',
    '  <div class="page-head admin-head">',
    `    <div class="badge-row">${statusBadge(submission.status)}<span class="nb-badge">${escapeHtml(record.category || '')}</span></div>`,
    `    <h1 class="page-title">${escapeHtml(record.name || '')}</h1>`,
    `    <p class="shop-lede">${isVersion ? 'New version' : 'By'} ${escapeHtml(record.author || '')} · ${escapeHtml(record.email || 'no email')} · submitted ${formatDate(submission.submittedAt)}${devName ? ` · developer ${escapeHtml(devName)}` : ''}</p>`,
    '  </div>',
    noticeHtml('', ''),
    '  <div class="nb-card admin-card">',
    '    <div class="admin-card-head"><h2 class="section-title">Submitted details</h2><a class="nb-btn nb-btn--secondary nb-btn--sm" href="/admin/submissions/' + escapeHtml(submission.id) + '/zip">Download submitted .zip</a></div>',
    '    <dl class="detail-list">',
    `      <div><dt>Type</dt><dd>${isVersion ? 'Version update' : 'New extension'}</dd></div>`,
    `      <div><dt>Developer</dt><dd>${devName ? escapeHtml(devName) : 'None'}</dd></div>`,
    `      <div><dt>Version</dt><dd>${escapeHtml(record.version || '')}</dd></div>`,
    `      <div><dt>Size</dt><dd>${formatBytes(record.size || 0)}</dd></div>`,
    `      <div><dt>Slug used on publish</dt><dd>${escapeHtml(record.slug || '')}</dd></div>`,
    `      <div><dt>Category</dt><dd>${escapeHtml(record.category || '')}</dd></div>`,
    `      <div><dt>License</dt><dd>${escapeHtml(record.license || 'NONE')}</dd></div>`,
    `      <div><dt>GitHub repository</dt><dd>${record.githubUrl ? `<a href="${escapeHtml(record.githubUrl)}" target="_blank" rel="noopener">${escapeHtml(record.githubUrl)}</a>` : 'None'}</dd></div>`,
    '    </dl>',
    `    <p class="detail-bio">${escapeHtml(record.bio || '')}</p>`,
    `    <div class="ext-description">${escapeHtml(record.description || '')}</div>`,
    '  </div>',
    '  <div class="nb-card admin-card">',
    '    <div class="admin-card-head"><h2 class="section-title">Screenshots</h2></div>',
    `    ${shotHtml}`,
    '  </div>',
    submission.note ? `  <div class="nb-card admin-card"><div class="admin-card-head"><h2 class="section-title">Rejection note</h2></div><p>${escapeHtml(submission.note)}</p></div>` : '',
    editable
      ? [
        '  <div class="nb-card admin-card">',
        '    <div class="admin-card-head"><h2 class="section-title">Edit before review</h2></div>',
        `    <form class="shop-form admin-form" method="post" action="/admin/submissions/${escapeHtml(submission.id)}/edit" enctype="multipart/form-data">`,
        `      <input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">`,
        '      <div class="form-grid">',
        '        <div class="nb-field"><label class="nb-label" for="name">Title</label>',
        `          <input class="nb-input" id="name" name="name" type="text" maxlength="80" required value="${escapeHtml(record.name || '')}"></div>`,
        '        <div class="nb-field"><label class="nb-label" for="author">Authors <span class="field-optional">(optional)</span></label>',
        `          <input class="nb-input" id="author" name="author" type="text" maxlength="200" value="${escapeHtml(record.author || '')}"></div>`,
        '        <p class="nb-hint">Separate multiple authors with commas.</p>',
        '      </div>',
        '      <div class="form-grid">',
        '        <div class="nb-field"><label class="nb-label" for="category">Category</label>',
        `          <select class="nb-select" id="category" name="category" required>${categoryOptions(record.category)}</select></div>`,
        '        <div class="nb-field"><label class="nb-label" for="version">Version</label>',
        `          <input class="nb-input" id="version" name="version" type="text" maxlength="40" required value="${escapeHtml(record.version || '')}"></div>`,
        '      </div>',
        '      <div class="form-grid">',
        '        <div class="nb-field"><label class="nb-label" for="githubUrl">GitHub repository <span class="field-optional">(optional)</span></label>',
        `          <input class="nb-input" id="githubUrl" name="githubUrl" type="url" maxlength="300" value="${escapeHtml(record.githubUrl || '')}" placeholder="https://github.com/owner/repo"></div>`,
        '        <div class="nb-field"><label class="nb-label" for="license">License</label>',
        `          <select class="nb-select" id="license" name="license">${licenseOptions(record.license)}</select></div>`,
        '      </div>',
        '      <div class="nb-field"><label class="nb-label" for="bio">Short bio</label>',
        `        <input class="nb-input" id="bio" name="bio" type="text" maxlength="140" required value="${escapeHtml(record.bio || '')}"></div>`,
        '      <div class="nb-field"><label class="nb-label" for="description">Long description</label>',
        `        <textarea class="nb-textarea" id="description" name="description" rows="6" maxlength="5000" required>${escapeHtml(record.description || '')}</textarea></div>`,
        '      <label class="nb-checkbox check-row" for="emailPublic">',
        `        <input type="checkbox" id="emailPublic" name="emailPublic" value="yes"${record.emailPublic ? ' checked' : ''}>`,
        '        <span>Show contact email on the extension page</span>',
        '      </label>',
        shots.length
          ? [
            '      <fieldset class="photo-fieldset"><legend class="nb-label">Remove screenshots</legend>',
            `        <div class="photo-grid">${shots.map((shot) => `<label class="photo-item"><img src="/media/${escapeHtml(shot.file)}" alt="Screenshot"><span class="check-row"><input type="checkbox" name="remove_screenshot" value="${escapeHtml(shot.file)}"> Remove</span></label>`).join('')}</div>`,
            '      </fieldset>'
          ].join('\n')
          : '',
        '      <div class="nb-field"><label class="nb-label" for="newScreenshots">Add screenshots</label>',
        `        <input class="nb-input file-input" id="newScreenshots" name="screenshots" type="file" accept="image/png,image/jpeg,image/webp" multiple>`,
        `        <p class="nb-hint">Up to ${config.maxScreenshots} screenshots in total. PNG, JPG or WebP, ${Math.round(config.maxScreenshotBytes / (1024 * 1024))} MB each or less.</p></div>`,
        '      <div class="form-actions"><button type="submit" class="nb-btn nb-btn--primary">Save changes</button></div>',
        '    </form>',
        '  </div>',
        '  <div class="nb-card admin-card review-actions">',
        '    <div class="admin-card-head"><h2 class="section-title">Review decision</h2></div>',
        '    <div class="review-grid">',
        `      <form method="post" action="/admin/submissions/${escapeHtml(submission.id)}/approve" class="review-form">`,
        `        <input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">`,
        '        <p class="nb-hint">Publishing makes the extension visible in the shop with its current saved details.</p>',
        '        <button type="submit" class="nb-btn nb-btn--success nb-btn--lg">Approve and publish</button>',
        '      </form>',
        `      <form method="post" action="/admin/submissions/${escapeHtml(submission.id)}/reject" class="review-form">`,
        `        <input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">`,
        '        <div class="nb-field"><label class="nb-label" for="note">Rejection note (optional)</label>',
        `          <textarea class="nb-textarea" id="note" name="note" rows="2" maxlength="1000">${escapeHtml(submission.note || '')}</textarea></div>`,
        '        <button type="submit" class="nb-btn nb-btn--danger nb-btn--lg">Reject</button>',
        '      </form>',
        '    </div>',
        '  </div>'
      ].join('\n')
      : `  <div class="nb-card admin-card"><p class="nb-hint">This submission was approved and is published. <a class="section-link" href="/admin/published">Manage published extensions →</a></p></div>`,
    '</div>'
  ].filter(Boolean).join('\n');

  return { content, pendingCount: null };
}

function renderSubmissionDetail({ config, csrf, admin, submission, pendingCount, errorMessage, notice, developers = [] }) {
  const { content } = submissionDetailContent({ config, csrf, submission, developers });
  const finalContent = errorMessage || notice
    ? content.replace('<div class="badge-row">', `${noticeHtml(notice, errorMessage)}\n    <div class="badge-row">`)
    : content;
  return adminLayout({ title: `Submission: ${submission.data && submission.data.name}`, admin, active: 'submissions', pendingCount, csrf, config, content: finalContent });
}

function renderPublishedList({ config, csrf, admin, extensions, pendingCount, notice, errorMessage, developers = [] }) {
  const ordered = extensions.slice().sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const rows = ordered.length
    ? ordered.map((ext) => {
      const toggleLabel = ext.status === 'published' ? 'Unpublish' : 'Publish';
      const owner = developerName(developers, ext.ownerId);
      return [
        '<tr>',
        `<td><a href="/admin/published/${escapeHtml(ext.id)}/edit">${escapeHtml(ext.name)}</a></td>`,
        `<td>${escapeHtml(ext.author)}</td>`,
        `<td>${escapeHtml(ext.category)}</td>`,
        `<td>${owner ? escapeHtml(owner) : '—'}</td>`,
        `<td>${escapeHtml(ext.version)}</td>`,
        `<td>${statusBadge(ext.status)}${ext.status !== 'published' && ext.draftReason === 'deactivation' ? ' <span class="nb-badge nb-badge--warning">draft from deactivation</span>' : ''}</td>`,
        `<td class="cell-num">${formatNumber(ext.downloads.total)}</td>`,
        `<td>${formatDate(ext.updatedAt)}</td>`,
        `<td class="cell-actions">`,
        `<a class="nb-btn nb-btn--secondary nb-btn--sm" href="/admin/published/${escapeHtml(ext.id)}/edit">Edit</a>`,
        `<form method="post" action="/admin/published/${escapeHtml(ext.id)}/toggle"><input type="hidden" name="_csrf" value="${escapeHtml(csrf)}"><button type="submit" class="nb-btn nb-btn--secondary nb-btn--sm">${toggleLabel}</button></form>`,
        `<form method="post" action="/admin/published/${escapeHtml(ext.id)}/delete"><input type="hidden" name="_csrf" value="${escapeHtml(csrf)}"><button type="submit" class="nb-btn nb-btn--danger nb-btn--sm">Delete</button></form>`,
        `</td>`,
        '</tr>'
      ].join('');
    }).join('\n')
    : '<tr><td colspan="9" class="table-empty">No extensions yet.</td></tr>';

  const content = [
    '<div class="admin-wrap">',
    '  <div class="page-head admin-head">',
    '    <h1 class="page-title">Published extensions</h1>',
    '    <p class="shop-lede">Edit, unpublish or delete anything in the shop.</p>',
    '  </div>',
    noticeHtml(notice, errorMessage),
    '  <div class="admin-actions-bar"><a class="nb-btn nb-btn--primary" href="/admin/published/new">Publish an extension manually</a></div>',
    '  <div class="nb-card admin-card">',
    '    <div class="table-wrap">',
    '      <table class="admin-table">',
    '        <thead><tr><th>Name</th><th>Author</th><th>Category</th><th>Owner</th><th>Version</th><th>Status</th><th class="cell-num">Downloads</th><th>Updated</th><th></th></tr></thead>',
    `        <tbody>${rows}</tbody>`,
    '      </table>',
    '    </div>',
    '  </div>',
    '</div>'
  ].join('\n');

  return adminLayout({ title: 'Published extensions', admin, active: 'published', pendingCount, csrf, config, content });
}

function renderPublishedNew({ config, csrf, admin, pendingCount, values = {}, errors = {}, errorMessage = '' }) {
  const content = [
    '<div class="admin-wrap">',
    '  <a class="back-link" href="/admin/published">← Published extensions</a>',
    '  <div class="page-head admin-head">',
    '    <h1 class="page-title">Publish an extension</h1>',
    '    <p class="shop-lede">Publishes immediately. Use this for emailed extensions, open source ones with permission, or Napture\'s own.</p>',
    '  </div>',
    noticeHtml('', errorMessage),
    '  <form class="nb-card shop-form admin-form" action="/admin/published/new" method="post" enctype="multipart/form-data" novalidate>',
    `    <input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">`,
    publishFormFields({ values, errors, requireEmail: false, adminMode: true }),
    uploadFields({ errors, config, adminMode: true }),
    '    <label class="nb-checkbox check-row" for="rights">',
    '      <input type="checkbox" id="rights" name="rights" value="yes" required>',
    '      <span>I have the right to distribute this extension and its screenshots.</span>',
    '    </label>',
    fieldError(errors, 'rights'),
    '    <div class="form-actions"><button type="submit" class="nb-btn nb-btn--primary nb-btn--lg">Publish now</button><a class="nb-btn nb-btn--secondary nb-btn--lg" href="/admin/published">Cancel</a></div>',
    '  </form>',
    '</div>'
  ].filter(Boolean).join('\n');

  return adminLayout({ title: 'Publish an extension', admin, active: 'new', pendingCount, csrf, config, content });
}

function renderPublishedEdit({ config, csrf, admin, pendingCount, ext, errors = {}, errorMessage = '', notice = '', developers = [] }) {
  const shots = Array.isArray(ext.screenshots) ? ext.screenshots : [];
  const ownerOptions = [
    '<option value="">No developer</option>',
    ...developers.map((dev) => `<option value="${escapeHtml(dev.id)}"${dev.id === ext.ownerId ? ' selected' : ''}>${escapeHtml(dev.username)}${dev.verified ? ' (verified)' : ''}</option>`)
  ].join('');
  const content = [
    '<div class="admin-wrap">',
    '  <a class="back-link" href="/admin/published">← Published extensions</a>',
    '  <div class="page-head admin-head">',
    `    <div class="badge-row">${statusBadge(ext.status)}<span class="nb-badge">${escapeHtml(ext.category)}</span></div>`,
    `    <h1 class="page-title">${escapeHtml(ext.name)}</h1>`,
    `    <p class="shop-lede">Last updated ${formatDate(ext.updatedAt)} · ${formatNumber(ext.downloads.total)} installs</p>`,
    '  </div>',
    noticeHtml(notice, errorMessage),
    '  <form class="nb-card shop-form admin-form" action="/admin/published/' + escapeHtml(ext.id) + '/edit" method="post" enctype="multipart/form-data" novalidate>',
    `    <input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">`,
    '    <div class="form-grid">',
    '      <div class="nb-field"><label class="nb-label" for="name">Title</label>',
    `        <input class="nb-input${errors.name ? ' is-invalid' : ''}" id="name" name="name" type="text" maxlength="80" required value="${escapeHtml(ext.name || '')}">${fieldError(errors, 'name')}</div>`,
    '      <div class="nb-field"><label class="nb-label" for="author">Authors <span class="field-optional">(optional)</span></label>',
    `        <input class="nb-input${errors.author ? ' is-invalid' : ''}" id="author" name="author" type="text" maxlength="200" value="${escapeHtml(ext.author || '')}">`,
    '        <p class="nb-hint">Separate multiple authors with commas.</p>',
    fieldError(errors, 'author'),
    '      </div>',
    '    </div>',
    '    <div class="nb-field"><label class="nb-label" for="ownerId">Developer owner</label>',
    `      <select class="nb-select${errors.ownerId ? ' is-invalid' : ''}" id="ownerId" name="ownerId">${ownerOptions}</select>`,
    '      <p class="nb-hint">The owning developer can edit this page and upload new versions. Each developer can own up to 5 extensions.</p>',
    fieldError(errors, 'ownerId'),
    '    </div>',
    '    <div class="form-grid">',
    '      <div class="nb-field"><label class="nb-label" for="category">Category</label>',
    `        <select class="nb-select${errors.category ? ' is-invalid' : ''}" id="category" name="category" required>${categoryOptions(ext.category)}</select>${fieldError(errors, 'category')}</div>`,
    '      <div class="nb-field"><label class="nb-label" for="version">Version</label>',
    `        <input class="nb-input${errors.version ? ' is-invalid' : ''}" id="version" name="version" type="text" maxlength="40" required value="${escapeHtml(ext.version || '')}">${fieldError(errors, 'version')}</div>`,
    '    </div>',
    '    <div class="form-grid">',
    '      <div class="nb-field"><label class="nb-label" for="githubUrl">GitHub repository <span class="field-optional">(optional)</span></label>',
    `        <input class="nb-input${errors.githubUrl ? ' is-invalid' : ''}" id="githubUrl" name="githubUrl" type="url" maxlength="300" value="${escapeHtml(ext.githubUrl || '')}" placeholder="https://github.com/owner/repo">${fieldError(errors, 'githubUrl')}</div>`,
    '      <div class="nb-field"><label class="nb-label" for="license">License</label>',
    `        <select class="nb-select${errors.license ? ' is-invalid' : ''}" id="license" name="license">${licenseOptions(ext.license)}</select>${fieldError(errors, 'license')}</div>`,
    '    </div>',
    '    <div class="nb-field"><label class="nb-label" for="bio">Short bio</label>',
    `      <input class="nb-input${errors.bio ? ' is-invalid' : ''}" id="bio" name="bio" type="text" maxlength="140" required value="${escapeHtml(ext.bio || '')}">${fieldError(errors, 'bio')}</div>`,
    '    <div class="nb-field"><label class="nb-label" for="description">Long description</label>',
    `      <textarea class="nb-textarea${errors.description ? ' is-invalid' : ''}" id="description" name="description" rows="6" maxlength="5000" required>${escapeHtml(ext.description || '')}</textarea>${fieldError(errors, 'description')}</div>`,
    '    <label class="nb-checkbox check-row" for="emailPublic">',
    `      <input type="checkbox" id="emailPublic" name="emailPublic" value="yes"${ext.emailPublic ? ' checked' : ''}>`,
    '      <span>Show contact email on the extension page</span>',
    '    </label>',
    shots.length
      ? [
        '<fieldset class="photo-fieldset"><legend class="nb-label">Screenshots</legend>',
        `  <div class="photo-grid">${shots.map((shot) => `<label class="photo-item"><img src="/media/${escapeHtml(shot.file)}" alt="Screenshot"><span class="check-row"><input type="checkbox" name="remove_screenshot" value="${escapeHtml(shot.file)}"> Remove</span></label>`).join('')}</div>`,
        '</fieldset>'
      ].join('\n')
      : '',
    '    <div class="nb-field"><label class="nb-label" for="newScreenshots">Add screenshots</label>',
    `      <input class="nb-input${errors.screenshots ? ' is-invalid' : ''} file-input" id="newScreenshots" name="screenshots" type="file" accept="image/png,image/jpeg,image/webp" multiple>`,
    `      <p class="nb-hint">Up to ${config.maxScreenshots} screenshots in total. PNG, JPG or WebP, ${Math.round(config.maxScreenshotBytes / (1024 * 1024))} MB each or less.</p>${fieldError(errors, 'screenshots')}</div>`,
    '    <div class="nb-field"><label class="nb-label" for="zip">Replace .zip <span class="field-optional">(optional)</span></label>',
    `      <input class="nb-input${errors.zip ? ' is-invalid' : ''} file-input" id="zip" name="zip" type="file" accept=".zip,application/zip">`,
    `      <p class="nb-hint">Current file: ${escapeHtml(ext.zipFile)} (${formatBytes(ext.size)}). Leave empty to keep it. <a href="/admin/published/${escapeHtml(ext.id)}/zip">Download current .zip</a></p>${fieldError(errors, 'zip')}</div>`,
    '    <div class="form-actions"><button type="submit" class="nb-btn nb-btn--primary nb-btn--lg">Save changes</button></div>',
    '  </form>',
    '  <div class="nb-card admin-card danger-zone">',
    '    <div class="admin-card-head"><h2 class="section-title">Visibility and deletion</h2></div>',
    '    <div class="review-grid">',
    `      <form method="post" action="/admin/published/${escapeHtml(ext.id)}/toggle" class="review-form"><input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">`,
    `        <p class="nb-hint">${ext.status === 'published' ? 'Hide this extension from the public shop. You can publish it again later.' : 'Show this extension in the public shop again.'}</p>`,
    `        <button type="submit" class="nb-btn nb-btn--secondary nb-btn--lg">${ext.status === 'published' ? 'Unpublish' : 'Publish'}</button></form>`,
    `      <form method="post" action="/admin/published/${escapeHtml(ext.id)}/delete" class="review-form"><input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">`,
    '        <p class="nb-hint">Delete the extension and its zip and screenshots. This cannot be undone.</p>',
    '        <button type="submit" class="nb-btn nb-btn--danger nb-btn--lg">Delete extension</button></form>',
    '    </div>',
    '  </div>',
    '</div>'
  ].filter(Boolean).join('\n');

  return adminLayout({ title: `Edit: ${ext.name}`, admin, active: 'published', pendingCount, csrf, config, content });
}

const EDIT_FIELD_LABELS = {
  name: 'Title',
  author: 'Author',
  bio: 'Short description',
  description: 'Long description',
  category: 'Category',
  githubUrl: 'GitHub repository',
  license: 'License',
  screenshots: 'Images'
};

function shortText(value) {
  const text = String(value === undefined || value === null ? '' : value).replace(/\s+/g, ' ').trim();
  return text.length > 50 ? `${text.slice(0, 47)}...` : text;
}

function editTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm} UTC`;
}

function describeChanges(changes) {
  return Object.entries(changes || {}).map(([field, change]) => {
    const label = EDIT_FIELD_LABELS[field] || field;
    const from = field === 'screenshots'
      ? String(Array.isArray(change.from) ? change.from.length : 0)
      : shortText(change.from);
    const to = field === 'screenshots'
      ? String(Array.isArray(change.to) ? change.to.length : 0)
      : shortText(change.to);
    return `<li><strong>${escapeHtml(label)}:</strong> ${escapeHtml(from)} → ${escapeHtml(to)}</li>`;
  }).join('');
}

function renderPageEdits({ config, csrf, admin, pendingCount, edits, extensions = [], developers = [], notice, errorMessage }) {
  const ordered = edits.slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const rows = ordered.length
    ? ordered.map((edit) => {
      const ext = extensions.find((item) => item.id === edit.extensionId);
      const devName = edit.developerUsername || developerName(developers, edit.developerId);
      const name = ext ? `<a href="/admin/published/${escapeHtml(ext.id)}/edit">${escapeHtml(ext.name)}</a>` : escapeHtml(edit.extensionName || 'Deleted extension');
      const revert = edit.revertedAt
        ? `<span class="nb-badge">reverted ${escapeHtml(formatDate(edit.revertedAt))}</span>`
        : ext
          ? `<form method="post" action="/admin/page-edits/${escapeHtml(edit.id)}/revert"><input type="hidden" name="_csrf" value="${escapeHtml(csrf)}"><button type="submit" class="nb-btn nb-btn--secondary nb-btn--sm">Revert</button></form>`
          : '<span class="nb-badge">no extension</span>';
      return [
        '<tr>',
        `<td>${formatDate(edit.createdAt)} ${escapeHtml(editTime(edit.createdAt))}</td>`,
        `<td>${name}</td>`,
        `<td>${escapeHtml(devName || 'Unknown developer')}</td>`,
        `<td><ul class="edit-changes">${describeChanges(edit.changes)}</ul></td>`,
        `<td>${revert}</td>`,
        '</tr>'
      ].join('');
    }).join('\n')
    : '<tr><td colspan="5" class="table-empty">No page edits yet.</td></tr>';

  const content = [
    '<div class="admin-wrap">',
    '  <div class="page-head admin-head">',
    '    <h1 class="page-title">Page edits</h1>',
    '    <p class="shop-lede">Page edits from developers go live right away. Each edit is recorded here and can be reverted.</p>',
    '  </div>',
    noticeHtml(notice, errorMessage),
    '  <div class="nb-card admin-card">',
    '    <div class="table-wrap">',
    '      <table class="admin-table">',
    '        <thead><tr><th>When</th><th>Extension</th><th>Developer</th><th>What changed</th><th></th></tr></thead>',
    `        <tbody>${rows}</tbody>`,
    '      </table>',
    '    </div>',
    '  </div>',
    '</div>'
  ].join('\n');

  return adminLayout({ title: 'Page edits', admin, active: 'page-edits', pendingCount, csrf, config, content });
}

function renderDevelopers({ config, csrf, admin, pendingCount, developers = [], counts = {}, extensions = [], deletedDevelopers = [], notice, errorMessage }) {
  const ordered = developers.slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const activeRows = ordered.map((dev) => {
    const count = counts[dev.id] || 0;
    const security = [
      `auth ID ${dev.authIdEnabled ? 'on' : 'off'}`,
      `2FA ${dev.totp && dev.totp.confirmed ? 'on' : 'off'}`,
      `${Array.isArray(dev.passkeys) ? dev.passkeys.length : 0} passkey${(dev.passkeys || []).length === 1 ? '' : 's'}`
    ].join(' · ');
    const deactivationDrafts = extensions
      .filter((ext) => ext.ownerId === dev.id && ext.status !== 'published' && ext.draftReason === 'deactivation')
      .map((ext) => ext.name);
    const draftHint = deactivationDrafts.length
      ? `<p class="nb-hint">In draft from deactivation: ${escapeHtml(deactivationDrafts.join(', '))}</p>`
      : '';
    const reactivate = dev.status === 'deactivated'
      ? `<form method="post" action="/admin/developers/${escapeHtml(dev.id)}/reactivate"><input type="hidden" name="_csrf" value="${escapeHtml(csrf)}"><button type="submit" class="nb-btn nb-btn--primary nb-btn--sm">Reactivate</button></form>`
      : '';
    return [
      '<tr>',
      `<td><strong>${escapeHtml(dev.username)}</strong><p class="nb-hint">${escapeHtml(security)}</p></td>`,
      `<td>${dev.email ? `${escapeHtml(dev.email)}<p class="nb-hint">${dev.emailSubscribed ? 'subscribed' : 'not subscribed'}</p>` : '—'}</td>`,
      `<td>${statusBadge(dev.status || 'active')}</td>`,
      `<td>${dev.verified ? '<span class="nb-badge nb-badge--success">verified</span>' : '<span class="nb-badge">standard</span>'}</td>`,
      `<td class="cell-num">${count} / 5${draftHint}</td>`,
      `<td>${formatDate(dev.lastActiveAt || dev.createdAt)}</td>`,
      `<td class="cell-actions"><form method="post" action="/admin/developers/${escapeHtml(dev.id)}/verify"><input type="hidden" name="_csrf" value="${escapeHtml(csrf)}"><button type="submit" class="nb-btn ${dev.verified ? 'nb-btn--secondary' : 'nb-btn--success'} nb-btn--sm">${dev.verified ? 'Unverify' : 'Verify developer'}</button></form>${reactivate}</td>`,
      '</tr>'
    ].join('');
  });

  const deletedRows = deletedDevelopers.slice()
    .sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)))
    .map((dev) => [
      '<tr>',
      `<td><strong>${escapeHtml(dev.username || 'Deleted developer')}</strong><p class="nb-hint">deleted ${escapeHtml(formatDate(dev.deletedAt))}</p></td>`,
      '<td>—</td>',
      `<td>${statusBadge('deleted')}</td>`,
      '<td>—</td>',
      '<td class="cell-num">—</td>',
      `<td>${escapeHtml(formatDate(dev.lastActiveAt))}</td>`,
      '<td></td>',
      '</tr>'
    ].join(''));

  const allRows = activeRows.concat(deletedRows).join('\n');
  const rows = allRows || '<tr><td colspan="7" class="table-empty">No developer accounts yet.</td></tr>';

  const content = [
    '<div class="admin-wrap">',
    '  <div class="page-head admin-head">',
    '    <h1 class="page-title">Developer accounts</h1>',
    '    <p class="shop-lede">Verified developers can publish new versions without approval. New extensions always need approval. Deactivated accounts keep their extensions in draft.</p>',
    '  </div>',
    noticeHtml(notice, errorMessage),
    '  <div class="nb-card admin-card">',
    '    <div class="table-wrap">',
    '      <table class="admin-table">',
    '        <thead><tr><th>Username</th><th>Email</th><th>Status</th><th>Verified</th><th class="cell-num">Extensions</th><th>Last active</th><th></th></tr></thead>',
    `        <tbody>${rows}</tbody>`,
    '      </table>',
    '    </div>',
    '  </div>',
    '</div>'
  ].join('\n');

  return adminLayout({ title: 'Developers', admin, active: 'developers', pendingCount, csrf, config, content });
}

const EMAIL_TYPE_LABELS = {
  download_milestone: 'Download milestone',
  verified: 'Verified',
  closing_warning: 'Closing warning',
  deactivated: 'Deactivated',
  deleted: 'Deleted'
};

function emailTypeLabel(type) {
  return EMAIL_TYPE_LABELS[type] || type || 'Email';
}

function emailTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return `${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')} UTC`;
}

function renderEmails({ config, csrf, admin, pendingCount, sent = [], queue = [], subscriberCount = 0, sendingEnabled = false }) {
  const sentRows = sent.length
    ? sent.map((item) => {
      const badge = item.status === 'sent'
        ? '<span class="nb-badge nb-badge--success">sent</span>'
        : item.status === 'failed'
          ? '<span class="nb-badge nb-badge--danger">failed</span>'
          : `<span class="nb-badge">${escapeHtml(item.status || 'unknown')}</span>`;
      const error = item.error ? `<div class="nb-hint">${escapeHtml(item.error)}</div>` : '';
      return [
        '<tr>',
        `<td>${escapeHtml(formatDate(item.createdAt || item.sentAt))} ${escapeHtml(emailTime(item.createdAt || item.sentAt))}</td>`,
        `<td>${escapeHtml(item.to || '')}</td>`,
        `<td>${escapeHtml(emailTypeLabel(item.type))}</td>`,
        `<td>${escapeHtml(item.subject || '')}</td>`,
        `<td>${badge}${error}</td>`,
        '</tr>'
      ].join('');
    }).join('\n')
    : '<tr><td colspan="5" class="table-empty">No emails sent yet.</td></tr>';

  const queueRows = queue.length
    ? queue.map((item) => [
      '<tr>',
      `<td>${escapeHtml(formatDate(item.createdAt))} ${escapeHtml(emailTime(item.createdAt))}</td>`,
      `<td>${escapeHtml(item.to || '')}</td>`,
      `<td>${escapeHtml(emailTypeLabel(item.type))}</td>`,
      `<td>${escapeHtml(item.subject || '')}</td>`,
      '</tr>'
    ].join('')).join('\n')
    : '<tr><td colspan="4" class="table-empty">No queued emails.</td></tr>';

  const content = [
    '<div class="admin-wrap">',
    '  <div class="page-head admin-head">',
    '    <h1 class="page-title">Emails</h1>',
    '    <p class="shop-lede">Notification emails for developer accounts. Only subscribed developers get these emails.</p>',
    '  </div>',
    '  <div class="nb-card admin-card">',
    '    <div class="admin-card-head"><h2 class="section-title">Overview</h2></div>',
    `    <p><strong>${escapeHtml(String(subscriberCount))}</strong> subscribed ${subscriberCount === 1 ? 'developer' : 'developers'}. ${sendingEnabled ? 'Sending is on through Resend.' : 'Sending is off: RESEND_API_KEY is not set, so new emails are queued in shop.json and logged.'}</p>`,
    '  </div>',
    '  <div class="nb-card admin-card">',
    '    <div class="admin-card-head"><h2 class="section-title">Queued</h2><span class="nb-hint">Waiting for RESEND_API_KEY</span></div>',
    '    <div class="table-wrap">',
    '      <table class="admin-table">',
    '        <thead><tr><th>When</th><th>To</th><th>Type</th><th>Subject</th></tr></thead>',
    `        <tbody>${queueRows}</tbody>`,
    '      </table>',
    '    </div>',
    '  </div>',
    '  <div class="nb-card admin-card">',
    '    <div class="admin-card-head"><h2 class="section-title">Recent sent emails</h2><span class="nb-hint">Newest first</span></div>',
    '    <div class="table-wrap">',
    '      <table class="admin-table">',
    '        <thead><tr><th>When</th><th>To</th><th>Type</th><th>Subject</th><th>Status</th></tr></thead>',
    `        <tbody>${sentRows}</tbody>`,
    '      </table>',
    '    </div>',
    '  </div>',
    '</div>'
  ].join('\n');

  return adminLayout({ title: 'Emails', admin, active: 'emails', pendingCount, csrf, config, content });
}

module.exports = {
  adminHeader,
  adminLayout,
  adminMessagePage,
  renderSetupStep1,
  renderSetupStep2,
  renderBackupCodes,
  renderLogin,
  renderRecoverStep1,
  renderRecoverStep2,
  renderRecoverStep3,
  renderDashboard,
  renderGeneratedRecoveryCode,
  renderSubmissions,
  renderSubmissionDetail,
  renderPublishedList,
  renderPublishedNew,
  renderPublishedEdit,
  renderDevelopers,
  renderEmails,
  renderPageEdits,
  describeChanges,
  statusBadge
};
