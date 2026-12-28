'use strict';

// Server-rendered public pages. Everything is plain HTML; the only scripts are
// the local footer script and, when Turnstile is on, the Turnstile widget.

const {
  escapeHtml,
  formatNumber,
  formatBytes,
  formatDate,
  layout,
  CHECK_ICON
} = require('./html');
const { CATEGORIES, LICENSES } = require('./config');
const { splitAuthors } = require('./validation');
const {
  PRIVACY_POINTS,
  policyVersionLabel,
  policyDialogHtml
} = require('./policy');

const VERIFIED_ICON =
  '<svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true"><circle cx="10" cy="10" r="9" fill="currentColor"/><path d="M5.6 10.2l3 3 5.8-6" fill="none" stroke="#0b0c11" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function verifiedAuthorSet(store) {
  const verified = new Set();
  const developers = store && store.data && Array.isArray(store.data.developers) ? store.data.developers : [];
  for (const dev of developers) {
    if (dev && dev.verified && typeof dev.username === 'string' && dev.username.trim()) {
      verified.add(dev.username.trim().toLowerCase());
    }
  }
  return verified;
}

function authorListHtml(names, verifiedAuthors = new Set()) {
  return names.map((name) => {
    const check = verifiedAuthors.has(name.trim().toLowerCase())
      ? `<span class="author-verified" title="Verified developer" aria-label="Verified developer">${VERIFIED_ICON}</span>`
      : '';
    return `<span class="author-item"><strong>${escapeHtml(name)}</strong>${check}</span>`;
  }).join(', ');
}

function extCard(ext, verifiedAuthors = new Set()) {
  const authorNames = splitAuthors(ext.author || '');
  const cover = ext.screenshots && ext.screenshots.length
    ? `<img src="/media/${escapeHtml(ext.screenshots[0].file)}" alt="${escapeHtml(ext.name)} screenshot" loading="lazy">`
    : `<span class="ext-card-letter" aria-hidden="true">${escapeHtml(String(ext.name || '?').trim().charAt(0).toUpperCase())}</span>`;
  return [
    `<a class="ext-card nb-card nb-card--interactive" href="/extensions/${escapeHtml(ext.slug)}">`,
    `  <div class="ext-card-media">${cover}</div>`,
    '  <div class="ext-card-body">',
    '    <div class="ext-card-top">',
    `      <h3 class="ext-card-title">${escapeHtml(ext.name)}</h3>`,
    '    </div>',
    `    <p class="ext-card-bio">${escapeHtml(ext.bio)}</p>`,
    '    <div class="ext-card-meta">',
    `      <span class="ext-card-author">${authorListHtml(authorNames, verifiedAuthors) || 'Unknown author'}</span>`,
    `      <span>v${escapeHtml(ext.version)}</span>`,
    `      <span>${formatNumber(ext.downloads.total)} installs</span>`,
    '    </div>',
    '  </div>',
    '</a>'
  ].join('\n');
}

function extGrid(list, emptyHtml, verifiedAuthors = new Set()) {
  if (!list.length) return emptyHtml || '';
  return `<div class="ext-grid">\n${list.map((ext) => extCard(ext, verifiedAuthors)).join('\n')}\n</div>`;
}

function emptyState(title, text, actionHtml = '') {
  return [
    '<div class="nb-card empty-state">',
    `  <h3 class="empty-title">${escapeHtml(title)}</h3>`,
    `  <p class="empty-text">${escapeHtml(text)}</p>`,
    actionHtml ? `  <div class="empty-action">${actionHtml}</div>` : '',
    '</div>'
  ].filter(Boolean).join('\n');
}

function categoryChips(activeCategory, query) {
  const q = query ? `&q=${encodeURIComponent(query)}` : '';
  const chips = [`<a class="nb-chip${!activeCategory ? ' is-active' : ''}" href="/extensions${query ? `?q=${encodeURIComponent(query)}` : ''}">All</a>`];
  for (const category of CATEGORIES) {
    const active = activeCategory === category ? ' is-active' : '';
    chips.push(`<a class="nb-chip${active}" href="/extensions?category=${encodeURIComponent(category)}${q}">${escapeHtml(category)}</a>`);
  }
  return `<div class="chip-row" aria-label="Categories">\n${chips.join('\n')}\n</div>`;
}

function searchForm(query) {
  return [
    '<form class="search-form" action="/extensions" method="get" role="search">',
    `  <input class="nb-input search-input" type="search" name="q" value="${escapeHtml(query || '')}" placeholder="Search extensions" aria-label="Search extensions">`,
    '  <button type="submit" class="nb-btn nb-btn--primary">Search</button>',
    '</form>'
  ].join('\n');
}

function renderHome({ store, nowMs, config }) {
  const published = store.data.extensions.filter((ext) => ext.status === 'published');
  const verifiedAuthors = verifiedAuthorSet(store);
  const topToday = store.topToday(nowMs, 6);
  let todayTitle;
  let todayList;
  if (topToday.length > 0) {
    todayTitle = "Today's most downloaded";
    todayList = topToday;
  } else {
    todayTitle = "Today's extensions";
    todayList = published.slice();
    for (let i = todayList.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [todayList[i], todayList[j]] = [todayList[j], todayList[i]];
    }
    todayList = todayList.slice(0, 6);
  }
  const browseList = published
    .slice()
    .sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)))
    .slice(0, 12);

  const content = [
    '<div class="shop-wrap">',
    '  <section class="shop-hero">',
    '    <div class="shop-hero-copy">',
    '      <h1 class="shop-title">Extensions for Napture.</h1>',
    '      <p class="shop-lede">Add tools, themes and small helpers to your browser. Install straight from Napture, or share your own extension with everyone.</p>',
    '      <div class="shop-actions">',
    '        <a class="nb-btn nb-btn--primary nb-btn--lg" href="/extensions">Browse extensions</a>',
    '        <a class="nb-btn nb-btn--secondary nb-btn--lg" href="/publish">Publish your extension</a>',
    '      </div>',
    '    </div>',
    '  </section>',

    `<section class="shop-section" aria-labelledby="today-title">`,
    `  <div class="section-head"><h2 class="section-title" id="today-title">${escapeHtml(todayTitle)}</h2></div>`,
    todayList.length
      ? extGrid(todayList, '', verifiedAuthors)
      : emptyState('No extensions yet', 'The shop is new. Publish the first extension for Napture.', '<a class="nb-btn nb-btn--primary" href="/publish">Publish your extension</a>'),
    '</section>',

    '<section class="shop-section" aria-labelledby="browse-title">',
    '  <div class="section-head">',
    '    <h2 class="section-title" id="browse-title">Browse extensions</h2>',
    published.length ? `    <a class="section-link" href="/extensions">View all ${published.length} extension${published.length === 1 ? '' : 's'} →</a>` : '',
    '  </div>',
    searchForm(''),
    categoryChips('', ''),
    browseList.length
      ? extGrid(browseList, '', verifiedAuthors)
      : emptyState('Nothing to browse yet', 'Extensions will appear here as soon as they are published.'),
    '</section>',
    '</div>'
  ].filter(Boolean).join('\n');

  return layout({
    title: 'Napture Extension Shop — Extensions for Napture',
    description: 'Browse and install extensions for the Napture browser, or publish your own extension.',
    canonicalPath: '/',
    siteUrl: config.siteUrl,
    content
  });
}

function renderBrowse({ store, config, query, category }) {
  const verifiedAuthors = verifiedAuthorSet(store);
  const q = typeof query === 'string' ? query.trim().slice(0, 80) : '';
  const cat = CATEGORIES.includes(category) ? category : '';
  const needle = q.toLowerCase();
  let list = store.data.extensions.filter((ext) => ext.status === 'published');
  if (cat) list = list.filter((ext) => ext.category === cat);
  if (needle) {
    list = list.filter((ext) => {
      const haystack = `${ext.name} ${ext.bio} ${ext.author} ${ext.description} ${ext.category}`.toLowerCase();
      return haystack.includes(needle);
    });
  }
  list = list
    .slice()
    .sort((a, b) => (b.downloads.total - a.downloads.total) || String(b.publishedAt).localeCompare(String(a.publishedAt)));

  const countText = list.length === 1 ? '1 extension' : `${list.length} extensions`;
  const filterNote = [
    cat ? `in ${escapeHtml(cat)}` : '',
    q ? `for “${escapeHtml(q)}”` : ''
  ].filter(Boolean).join(' ');

  const content = [
    '<div class="shop-wrap">',
    '  <div class="page-head">',
    '    <h1 class="page-title">All extensions</h1>',
    '    <p class="shop-lede">Search the shop or pick a category.</p>',
    '  </div>',
    searchForm(q),
    categoryChips(cat, q),
    `  <p class="result-count">${countText}${filterNote ? ` ${filterNote}` : ''}</p>`,
    extGrid(list, emptyState('No extensions found', 'Try another search or category.', '<a class="nb-btn nb-btn--secondary" href="/extensions">Clear filters</a>'), verifiedAuthors),
    '</div>'
  ].join('\n');

  return layout({
    title: 'Extensions — Napture Extension Shop',
    description: 'Search and browse all extensions for the Napture browser.',
    canonicalPath: '/extensions',
    siteUrl: config.siteUrl,
    content
  });
}

function renderExtension({ ext, shotIndex, config, policyAccepted = false, store = null }) {
  const verifiedAuthors = verifiedAuthorSet(store);
  const authorNames = splitAuthors(ext.author || '');
  const shots = Array.isArray(ext.screenshots) ? ext.screenshots : [];
  let index = Number.isInteger(shotIndex) && shotIndex >= 0 && shotIndex < shots.length ? shotIndex : 0;
  const mainShot = shots[index];
  const installUrl = `${config.siteUrl}/extensions/${ext.slug}/install`;
  const zipUrl = `/api/extensions/${ext.slug}/zip`;

  const gallery = mainShot
    ? [
      `<div class="gallery" id="gallery" data-gallery data-gallery-name="${escapeHtml(ext.name)}" tabindex="-1">`,
      `  <div class="gallery-main nb-card"><img src="/media/${escapeHtml(mainShot.file)}" alt="${escapeHtml(ext.name)} screenshot ${index + 1}" data-gallery-main>${shots.length > 1
        ? `<button type="button" class="gallery-nav gallery-nav--prev" data-gallery-prev aria-label="Previous screenshot">&#8249;</button><button type="button" class="gallery-nav gallery-nav--next" data-gallery-next aria-label="Next screenshot">&#8250;</button>`
        : ''}</div>`,
      shots.length > 1
        ? `  <div class="gallery-thumbs">${shots.map((shot, i) => `<a class="gallery-thumb${i === index ? ' is-active' : ''}" href="/extensions/${escapeHtml(ext.slug)}?shot=${i}#gallery" aria-label="Screenshot ${i + 1}"${i === index ? ' aria-current="true"' : ''} data-gallery-thumb="${i}"><img src="/media/${escapeHtml(shot.file)}" alt="" loading="lazy"></a>`).join('')}</div>`
        : '',
      '</div>'
    ].join('\n')
    : `<div class="gallery-main nb-card gallery-placeholder" id="gallery"><span class="ext-card-letter" aria-hidden="true">${escapeHtml(String(ext.name || '?').trim().charAt(0).toUpperCase())}</span></div>`;

  const content = [
    '<div class="shop-wrap shop-wrap--narrow">',
    '  <a class="back-link" href="/extensions">← All extensions</a>',
    `  <div class="ext-layout">`,
    `    <div class="ext-gallery-col">${gallery}</div>`,
    '    <aside class="ext-side">',
    '      <div class="ext-side-head">',
    `        <h1 class="page-title ext-title">${escapeHtml(ext.name)}</h1>`,
    `        <p class="ext-author">by ${authorListHtml(authorNames, verifiedAuthors) || 'Unknown author'}</p>`,
    '      </div>',
    `      <p class="ext-bio">${escapeHtml(ext.bio)}</p>`,
    '      <div class="ext-install-box">',
    policyAccepted
      ? `        <a class="nb-btn nb-btn--primary nb-btn--lg nb-btn--block" href="${escapeHtml(installUrl)}" data-install-button data-install-slug="${escapeHtml(ext.slug)}">Install in Napture</a>`
      : `        <a class="nb-btn nb-btn--primary nb-btn--lg nb-btn--block" href="${escapeHtml(installUrl)}" data-policy-install data-install-button data-install-slug="${escapeHtml(ext.slug)}">Install in Napture</a>`,
    `        <a class="nb-btn nb-btn--secondary nb-btn--block" href="${escapeHtml(zipUrl)}">Download .zip manually</a>`,
    '        <p class="ext-install-note">The install button works in Napture.</p>',
    '      </div>',
    '      <dl class="ext-meta">',
    `        <div><dt>Version</dt><dd>${escapeHtml(ext.version)}</dd></div>`,
    `        <div><dt>Category</dt><dd>${escapeHtml(ext.category)}</dd></div>`,
    `        <div><dt>License</dt><dd>${escapeHtml(ext.license || 'NONE')}</dd></div>`,
    ext.emailPublic && ext.email ? `        <div><dt>Email</dt><dd><a href="mailto:${escapeHtml(ext.email)}">${escapeHtml(ext.email)}</a></dd></div>` : '',
    ext.githubUrl ? `        <div><dt>Source</dt><dd><a href="${escapeHtml(ext.githubUrl)}" target="_blank" rel="noopener">GitHub repository</a></dd></div>` : '',
    `        <div><dt>Size</dt><dd>${formatBytes(ext.size)}</dd></div>`,
    `        <div><dt>Last updated</dt><dd>${formatDate(ext.updatedAt)}</dd></div>`,
    `        <div><dt>Installs</dt><dd>${formatNumber(ext.downloads.total)}</dd></div>`,
    '      </dl>',
    '    </aside>',
    '  </div>',
    '  <section class="ext-about nb-card" aria-labelledby="about-title">',
    '    <h2 class="section-title" id="about-title">About this extension</h2>',
    `    <div class="ext-description">${escapeHtml(ext.description)}</div>`,
    '  </section>',
    '</div>',
    policyAccepted ? '' : policyDialogHtml({ config, mode: 'install' })
  ].filter(Boolean).join('\n');

  return layout({
    title: `${ext.name} — Napture Extension Shop`,
    description: ext.bio,
    canonicalPath: `/extensions/${ext.slug}`,
    siteUrl: config.siteUrl,
    scripts: policyAccepted ? ['/gallery.js', '/shop-install.js'] : ['/policy.js', '/gallery.js', '/shop-install.js'],
    content
  });
}

function renderInstall({ ext, config }) {
  const zipUrl = `/api/extensions/${ext.slug}/zip`;
  const content = [
    '<div class="install-wrap">',
    '  <div class="nb-card install-card">',
    '    <h1 class="page-title">This installs in Napture</h1>',
    `    <p class="shop-lede install-lede"><strong>${escapeHtml(ext.name)}</strong> installs directly in Napture. Open this page in Napture and press Install.</p>`,
    '    <div class="install-actions">',
    '      <a class="nb-btn nb-btn--primary nb-btn--lg" href="https://napture.xyz" target="_blank" rel="noopener">Get Napture</a>',
    `      <a class="nb-btn nb-btn--secondary nb-btn--lg" href="${escapeHtml(zipUrl)}">Download .zip</a>`,
    '    </div>',
    '    <p class="nb-hint install-hint">Using another browser? Download the .zip file and install it manually in Napture.</p>',
    `    <a class="back-link" href="/extensions/${escapeHtml(ext.slug)}">← Back to the extension page</a>`,
    '  </div>',
    '</div>'
  ].join('\n');

  return layout({
    title: `Install ${ext.name} — Napture Extension Shop`,
    description: `Install ${ext.name} in Napture, or download the .zip manually.`,
    canonicalPath: `/extensions/${ext.slug}/install`,
    siteUrl: config.siteUrl,
    content
  });
}

function renderPrivacy({ config }) {
  const points = PRIVACY_POINTS.map((point) => `      <li>${escapeHtml(point)}</li>`).join('\n');
  const content = [
    '<div class="shop-wrap shop-wrap--narrow">',
    '  <div class="page-head">',
    '    <h1 class="page-title">Privacy Policy</h1>',
    `    <p class="nb-hint">${escapeHtml(policyVersionLabel(config))}</p>`,
    '  </div>',
    '  <div class="nb-card admin-card privacy-card">',
    '    <h2 class="section-title">How the Napture Extension Shop handles data</h2>',
    '    <ul class="privacy-list">',
    points,
    '    </ul>',
    '  </div>',
    '</div>'
  ].join('\n');
  return layout({
    title: 'Privacy Policy — Napture Extension Shop',
    description: 'Privacy Policy for the Napture Extension Shop.',
    canonicalPath: '/privacy',
    siteUrl: config.siteUrl,
    content
  });
}

function renderInstallConsent({ ext, config, errorMessage = '' }) {
  const content = [
    '<div class="install-wrap">',
    '  <div class="nb-card install-card">',
    '    <h1 class="page-title">Before you install</h1>',
    `    <p class="shop-lede install-lede">Accept the Privacy Policy to install <strong>${escapeHtml(ext.name)}</strong>.</p>`,
    policyDialogHtml({ config, mode: 'install', action: `/extensions/${ext.slug}/install`, open: true, errorMessage }),
    `    <a class="back-link" href="/extensions/${escapeHtml(ext.slug)}">← Back to the extension page</a>`,
    '  </div>',
    '</div>'
  ].join('\n');
  return layout({
    title: `Before you install ${ext.name} — Napture Extension Shop`,
    description: `Accept the Privacy Policy to install ${ext.name}.`,
    canonicalPath: `/extensions/${ext.slug}/install`,
    noindex: true,
    siteUrl: config.siteUrl,
    scripts: ['/policy.js'],
    content
  });
}

function fieldError(errors, name) {
  const message = errors && errors[name];
  return message ? `<p class="nb-error field-error" role="alert">${escapeHtml(message)}</p>` : '';
}

function shotCarousel(items = '', hidden = false) {
  return [
    `<div class="shot-carousel" data-shot-carousel${hidden ? ' hidden' : ''}>`,
    '  <button type="button" class="shot-carousel-btn" data-shot-prev aria-label="Previous screenshots">&#8249;</button>',
    '  <div class="shot-carousel-track" data-shot-track>',
    items,
    '  </div>',
    '  <button type="button" class="shot-carousel-btn" data-shot-next aria-label="Next screenshots">&#8250;</button>',
    '</div>'
  ].filter(Boolean).join('\n');
}

function publishFormFields({ values = {}, errors = {}, requireEmail = true, adminMode = false, developerUsername = '' }) {
  const category = values.category || '';
  const options = [
    `<option value="">Choose a category</option>`,
    ...CATEGORIES.map((item) => `<option value="${escapeHtml(item)}"${item === category ? ' selected' : ''}>${escapeHtml(item)}</option>`)
  ].join('\n');
  const license = values.license || 'NONE';
  const licenseOptions = LICENSES.map((item) => `<option value="${escapeHtml(item)}"${item === license ? ' selected' : ''}>${escapeHtml(item)}</option>`).join('\n');
  return [
    '<div class="form-grid">',
    '  <div class="nb-field">',
    '    <label class="nb-label" for="name">Extension name</label>',
    `    <input class="nb-input${errors.name ? ' is-invalid' : ''}" id="name" name="name" type="text" maxlength="80" required value="${escapeHtml(values.name || '')}" placeholder="For example: Tab Notes">`,
    fieldError(errors, 'name'),
    '  </div>',
    '  <div class="nb-field">',
    `    <label class="nb-label" for="author">${developerUsername ? 'Co-authors <span class="field-optional">(optional)</span>' : 'Authors <span class="field-optional">(optional)</span>'}</label>`,
    `    <input class="nb-input${errors.author ? ' is-invalid' : ''}" id="author" name="author" type="text" maxlength="200" value="${escapeHtml(values.author || '')}" placeholder="${developerUsername ? 'Co-author names, separated by commas' : 'Author names, separated by commas'}">`,
    developerUsername
      ? `    <p class="nb-hint">Your username (${escapeHtml(developerUsername)}) is the first author. Add co-authors separated by commas.</p>`
      : '    <p class="nb-hint">Separate multiple authors with commas.</p>',
    fieldError(errors, 'author'),
    '  </div>',
    '</div>',
    '<div class="form-grid">',
    '  <div class="nb-field">',
    `    <label class="nb-label" for="email">Contact email${adminMode ? ' <span class="field-optional">(optional)</span>' : ''}</label>`,
    `    <input class="nb-input${errors.email ? ' is-invalid' : ''}" id="email" name="email" type="email" maxlength="160"${requireEmail ? ' required' : ''} value="${escapeHtml(values.email || '')}" placeholder="you@example.com">`,
    '    <p class="nb-hint">Used by admins for questions about this extension. Check the box to show it on the extension page.</p>',
    fieldError(errors, 'email'),
    '    <label class="nb-checkbox check-row" for="emailPublic">',
    `      <input type="checkbox" id="emailPublic" name="emailPublic" value="yes"${values.emailPublic ? ' checked' : ''}>`,
    '      <span>Show this email on the extension page</span>',
    '    </label>',
    '  </div>',
    '  <div class="nb-field">',
    '    <label class="nb-label" for="version">Version</label>',
    `    <input class="nb-input${errors.version ? ' is-invalid' : ''}" id="version" name="version" type="text" maxlength="40" required value="${escapeHtml(values.version || '')}" placeholder="1.0.0">`,
    fieldError(errors, 'version'),
    '  </div>',
    '</div>',
    '<div class="form-grid">',
    '  <div class="nb-field">',
    '    <label class="nb-label" for="category">Category</label>',
    `    <select class="nb-select${errors.category ? ' is-invalid' : ''}" id="category" name="category" required>${options}</select>`,
    fieldError(errors, 'category'),
    '  </div>',
    '  <div class="nb-field">',
    '    <label class="nb-label" for="bio">Short bio</label>',
    `    <input class="nb-input${errors.bio ? ' is-invalid' : ''}" id="bio" name="bio" type="text" maxlength="140" required value="${escapeHtml(values.bio || '')}" placeholder="One line about what it does">`,
    '    <p class="nb-hint">One line, 140 characters or less.</p>',
    fieldError(errors, 'bio'),
    '  </div>',
    '</div>',
    '<div class="form-grid">',
    '  <div class="nb-field">',
    '    <label class="nb-label" for="githubUrl">GitHub repository <span class="field-optional">(optional)</span></label>',
    `    <input class="nb-input${errors.githubUrl ? ' is-invalid' : ''}" id="githubUrl" name="githubUrl" type="url" maxlength="300" value="${escapeHtml(values.githubUrl || '')}" placeholder="https://github.com/owner/repo">`,
    '    <p class="nb-hint">Link to the source code if the extension is open source. Leave empty if it is not.</p>',
    fieldError(errors, 'githubUrl'),
    '  </div>',
    '  <div class="nb-field">',
    '    <label class="nb-label" for="license">License</label>',
    `    <select class="nb-select${errors.license ? ' is-invalid' : ''}" id="license" name="license">${licenseOptions}</select>`,
    '    <p class="nb-hint">Choose NONE if the extension is not open source.</p>',
    fieldError(errors, 'license'),
    '  </div>',
    '</div>',
    '  <div class="nb-field">',
    '    <label class="nb-label" for="description">Long description</label>',
    `    <textarea class="nb-textarea${errors.description ? ' is-invalid' : ''}" id="description" name="description" rows="6" maxlength="5000" required placeholder="What does the extension do? How does it help?">${escapeHtml(values.description || '')}</textarea>`,
    fieldError(errors, 'description'),
    '  </div>'
  ].join('\n');
}

function uploadFields({ errors = {}, config, adminMode = false }) {
  return [
    '<div class="form-grid">',
    '  <div class="nb-field">',
    `    <label class="nb-label" for="screenshots">Screenshots${adminMode ? ' <span class="field-optional">(optional)</span>' : ''}</label>`,
    `    <input class="nb-input file-input${errors.screenshots ? ' is-invalid' : ''}" id="screenshots" name="screenshots" type="file" accept="image/png,image/jpeg,image/webp" multiple data-shot-input>`,
    `    <p class="nb-hint">Up to ${config.maxScreenshots} images. PNG, JPG or WebP, ${Math.round(config.maxScreenshotBytes / (1024 * 1024))} MB each or less.</p>`,
    shotCarousel('', true),
    fieldError(errors, 'screenshots'),
    '  </div>',
    '  <div class="nb-field">',
    '    <label class="nb-label" for="zip">Extension .zip</label>',
    `    <input class="nb-input file-input${errors.zip ? ' is-invalid' : ''}" id="zip" name="zip" type="file" accept=".zip,application/zip" required>`,
    `    <p class="nb-hint">Manifest V3 extension with manifest.json at the zip root or in one top folder. ${Math.round(config.maxZipBytes / (1024 * 1024))} MB max.</p>`,
    fieldError(errors, 'zip'),
    '  </div>',
    '</div>'
  ].join('\n');
}

function renderPublishGate({ config }) {
  const content = [
    '<div class="install-wrap">',
    '  <div class="nb-card install-card">',
    '    <h1 class="page-title">Publish your extension</h1>',
    '    <p class="shop-lede install-lede">Publishing needs a free developer account. Log in or create one to send your extension to the shop. Every new extension is checked by hand before it is published.</p>',
    '    <div class="install-actions">',
    '      <a class="nb-btn nb-btn--primary nb-btn--lg" href="/developer/login">Log in</a>',
    '      <a class="nb-btn nb-btn--secondary nb-btn--lg" href="/developer/signup">Create a developer account</a>',
    '    </div>',
    '    <a class="back-link" href="/extensions">← Browse extensions</a>',
    '  </div>',
    '</div>'
  ].join('\n');

  return layout({
    title: 'Publish your extension — Napture Extension Shop',
    description: 'Create a developer account to publish an extension to the Napture Extension Shop.',
    canonicalPath: '/publish',
    siteUrl: config.siteUrl,
    content
  });
}

function renderPublish({ config, values = {}, errors = {}, errorMessage = '', csrf = '', developerUsername = '' }) {
  const inDashboard = Boolean(csrf);
  const content = [
    '<div class="shop-wrap shop-wrap--narrow">',
    '  <div class="page-head">',
    '    <h1 class="page-title">Publish your extension</h1>',
    '    <p class="shop-lede">Send your extension to the shop. Every submission is checked by hand before it is published.</p>',
    '  </div>',
    errorMessage ? `  <div class="form-status is-error" role="alert">${escapeHtml(errorMessage)}</div>` : '',
    '  <form class="nb-card shop-form" action="/publish" method="post" enctype="multipart/form-data" novalidate>',
    csrf ? `    <input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">` : '',
    publishFormFields({ values, errors, developerUsername }),
    uploadFields({ errors, config }),
    '    <div class="hp-field" aria-hidden="true">',
    '      <label for="website">Website</label>',
    '      <input id="website" name="website" type="text" tabindex="-1" autocomplete="off">',
    '    </div>',
    '    <label class="nb-checkbox check-row" for="rights">',
    '      <input type="checkbox" id="rights" name="rights" value="yes" required>',
    '      <span>I have the right to distribute this extension and its screenshots.</span>',
    '    </label>',
    '    <p class="nb-hint">Read the <a href="/privacy">Privacy Policy</a> for how the shop handles data.</p>',
    fieldError(errors, 'rights'),
    config.turnstileEnabled
      ? `    <div class="turnstile-wrap"><div class="cf-turnstile" data-sitekey="${escapeHtml(config.turnstileSiteKey)}"></div><p class="nb-hint">Protected by Cloudflare Turnstile to keep spam out.</p></div>`
      : '',
    '    <div class="form-actions">',
    '      <button type="submit" class="nb-btn nb-btn--primary nb-btn--lg">Submit for review</button>',
    inDashboard ? '      <button type="submit" name="intent" value="draft" class="nb-btn nb-btn--secondary nb-btn--lg">Save as draft</button>' : '',
    `      <a class="nb-btn nb-btn--secondary nb-btn--lg" href="${inDashboard ? '/developer' : '/extensions'}">Cancel</a>`,
    '    </div>',
    '  </form>',
    '</div>'
  ].filter(Boolean).join('\n');

  return layout({
    title: 'Publish your extension — Napture Extension Shop',
    description: 'Submit a Manifest V3 extension to the Napture Extension Shop.',
    canonicalPath: '/publish',
    siteUrl: config.siteUrl,
    turnstile: config.turnstileEnabled,
    scripts: ['/screenshots.js'],
    content
  });
}

function renderPublishSuccess({ email, config, developer = false }) {
  const content = [
    '<div class="install-wrap">',
    '  <div class="nb-card install-card">',
    '    <div class="done-icon" aria-hidden="true">' + CHECK_ICON + '</div>',
    '    <h1 class="page-title">Extension submitted</h1>',
    '    <p class="shop-lede install-lede">Thank you. Your extension is pending review. We will only contact you if we need more information' + (email ? ` at ${escapeHtml(email)}` : '') + '.',
    '    <div class="install-actions">',
    developer
      ? '      <a class="nb-btn nb-btn--primary nb-btn--lg" href="/developer">Go to your dashboard</a>'
      : '      <a class="nb-btn nb-btn--primary nb-btn--lg" href="/extensions">Browse extensions</a>',
    '      <a class="nb-btn nb-btn--secondary nb-btn--lg" href="/">Back to home</a>',
    '    </div>',
    '  </div>',
    '</div>'
  ].join('\n');
  return layout({
    title: 'Submitted — Napture Extension Shop',
    description: 'Your extension was submitted for review.',
    siteUrl: config.siteUrl,
    content
  });
}

function renderNotFound({ config, message = 'This page does not exist.' }) {
  const content = [
    '<div class="install-wrap">',
    '  <div class="nb-card install-card">',
    '    <h1 class="page-title">Not found</h1>',
    `    <p class="shop-lede install-lede">${escapeHtml(message)}</p>`,
    '    <div class="install-actions">',
    '      <a class="nb-btn nb-btn--primary nb-btn--lg" href="/extensions">Browse extensions</a>',
    '      <a class="nb-btn nb-btn--secondary nb-btn--lg" href="/">Home</a>',
    '    </div>',
    '  </div>',
    '</div>'
  ].join('\n');
  return layout({
    title: 'Not found — Napture Extension Shop',
    description: 'Page not found.',
    noindex: true,
    siteUrl: config.siteUrl,
    content
  });
}

module.exports = {
  extCard,
  extGrid,
  emptyState,
  renderHome,
  renderBrowse,
  renderExtension,
  renderPrivacy,
  renderInstallConsent,
  renderInstall,
  renderPublish,
  renderPublishGate,
  renderPublishSuccess,
  renderNotFound,
  publishFormFields,
  uploadFields,
  fieldError,
  shotCarousel
};
