'use strict';

// Shared HTML pieces: escaping, the Napture header and footer, and the page
// layout. The header, footer markup and design tokens match napture.xyz,
// report.napture.xyz and sync.napture.xyz.

const DEFAULT_SITE_URL = 'https://shop.napture.xyz';

function escapeHtml(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatNumber(value) {
  const number = Number(value) || 0;
  return String(Math.round(number)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDate(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[date.getUTCMonth()]} ${date.getUTCDate()}, ${date.getUTCFullYear()}`;
}

const GITHUB_ICON =
  '<svg viewBox="0 0 16 16" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.42 7.42 0 0 1 2-.27c.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z"/></svg>';

const CHECK_ICON =
  '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 13 4 4L19 7"/></svg>';

function headerHtml() {
  return [
    '<header id="site-header">',
    '  <div class="header-container">',
    '    <a class="brand-link" href="/" aria-label="Napture Extension Shop home">',
    '      <div class="brand">',
    '        <img src="/assets/logo.png" alt="Napture Logo" class="brand-logo" width="32" height="32">',
    '        <span class="brand-title">Napture</span>',
    '      </div>',
    '    </a>',
    '    <nav class="nav-links" aria-label="Main">',
    '      <a class="nav-link" href="/">Home</a>',
    '      <a class="nav-link" href="/extensions">Extensions</a>',
    '      <a class="nav-link nav-cta" href="/publish">Publish your extension</a>',
    `      <a class="nav-link github-link nb-icon-btn" href="https://github.com/Net-Capture/browser" target="_blank" rel="noopener" aria-label="Napture on GitHub" title="GitHub">${GITHUB_ICON}</a>`,
    '    </nav>',
    '  </div>',
    '</header>'
  ].join('\n');
}

function footerHtml() {
  return [
    '<footer id="site-footer">',
    '  <div class="footer-inner">',
    '    <div class="footer-content">',
    '      <div class="footer-col footer-col-brand">',
    '        <a class="footer-brand" href="https://napture.xyz/" aria-label="Napture home">',
    '          <img src="/assets/logo.png" alt="Napture Logo" class="footer-logo" width="26" height="26">',
    '          <span class="brand-title">Napture</span>',
    '        </a>',
    '        <p class="footer-desc">Napture is built for you to be silly on the internet, Fast.</p>',
    '        <p class="copyright">&copy; 2026 Nebuff, Asumi Hoshino. All Rights Reserved.</p>',
    '        <div class="footer-product-hunt">',
    '          <a href="https://www.producthunt.com/products/napture?embed=true&amp;utm_source=badge-featured&amp;utm_medium=badge&amp;utm_campaign=badge-napture" target="_blank" rel="noopener noreferrer"><img alt="Napture - Lightweight Browser for Linux, Windows &amp; macOS | Product Hunt" width="250" height="54" src="https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1358347&amp;theme=dark&amp;t=1797121867903"></a>',
    '        </div>',
    '      </div>',
    '      <nav class="footer-col footer-col-links" aria-label="Nebuff">',
    '        <a href="https://nebuff.xyz/">Nebuff\'s Site</a>',
    '        <a href="https://bsky.app/profile/nebuff.bsky.social" target="_blank" rel="noopener">@nebuff.bsky.social</a>',
    '        <a href="https://en.pronouns.page/@nebuff" target="_blank" rel="noopener">Pronouns page</a>',
    '        <a href="https://github.com/nebuff" target="_blank" rel="noopener">Nebuff\'s GitHub</a>',
    '      </nav>',
    '      <nav class="footer-col footer-col-links" aria-label="Napture">',
    '        <a href="https://napture.xyz/versions.html">Download Napture</a>',
    '        <a href="https://napture.xyz/releases.html">Release notes</a>',
    '        <a href="https://report.napture.xyz/">Report an issue</a>',
    '        <a href="https://github.com/Net-Capture/browser" target="_blank" rel="noopener">Napture Source Code</a>',
    '        <a href="https://github.com/Net-Capture/browser/blob/main/LICENSE" target="_blank" rel="noopener">License</a>',
    '        <a href="https://sync.napture.xyz/">Napture Sync</a>',
    '        <a href="https://sync.napture.xyz/privacy">Sync Privacy Policy</a>',
    '        <a href="/privacy">Shop Privacy Policy</a>',
    '        <a href="https://napture.xyz/legal.html">Napture Privacy Policy</a>',
    '        <button type="button" class="footer-consent-link" data-consent-settings>Cookie settings</button>',
    '      </nav>',
    '    </div>',
    '    <div class="footer-wordmark" aria-hidden="true">Napture</div>',
    '  </div>',
    '</footer>'
  ].join('\n');
}

function layout(options = {}) {
  const title = options.title || 'Napture Extension Shop';
  const description = options.description || 'Extensions for the Napture browser.';
  const siteUrl = options.siteUrl || DEFAULT_SITE_URL;
  const canonical = options.canonicalPath ? `${siteUrl}${options.canonicalPath}` : null;
  const noindex = Boolean(options.noindex);
  const turnstile = Boolean(options.turnstile);
  const scripts = Array.isArray(options.scripts) ? options.scripts : [];
  const bodyClass = options.bodyClass || 'shop-page';

  const head = [
    '<!DOCTYPE html>',
    '<html lang="en" data-nb-surface="page">',
    '<head>',
    '  <meta charset="UTF-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1.0">',
    `  <title>${escapeHtml(title)}</title>`,
    `  <meta name="description" content="${escapeHtml(description)}">`,
    '  <meta name="theme-color" content="#12131a">',
    `  <meta name="robots" content="${noindex ? 'noindex, nofollow' : 'index, follow'}">`,
    canonical ? `  <link rel="canonical" href="${escapeHtml(canonical)}" />` : '',
    '  <meta property="og:type" content="website" />',
    canonical ? `  <meta property="og:url" content="${escapeHtml(canonical)}" />` : '',
    '  <meta property="og:site_name" content="Napture" />',
    `  <meta property="og:title" content="${escapeHtml(title)}" />`,
    `  <meta property="og:description" content="${escapeHtml(description)}" />`,
    '  <!-- Fonts: same stack as Napture. No web font request is made. -->',
    '  <link rel="icon" href="/favicon.ico" sizes="any">',
    '  <link rel="icon" type="image/png" sizes="48x48" href="/assets/favicon-48x48.png">',
    '  <link rel="icon" type="image/png" sizes="96x96" href="/assets/favicon-96x96.png">',
    '  <link rel="icon" type="image/png" sizes="192x192" href="/assets/favicon-192x192.png">',
    '  <link rel="icon" type="image/png" sizes="512x512" href="/assets/favicon-512x512.png">',
    '  <link rel="apple-touch-icon" href="/apple-touch-icon.png">',
    '  <link rel="manifest" href="/site.webmanifest">',
    '  <link rel="stylesheet" href="/design-system.css">',
    '  <link rel="stylesheet" href="/styles.css?v=6">',
    '</head>',
    `<body class="${escapeHtml(bodyClass)}">`
  ].filter(Boolean).join('\n');

  const tail = [
    '  <script src="/footer.js"></script>',
    turnstile ? '  <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>' : '',
    ...scripts.map((src) => `  <script src="${escapeHtml(src)}"></script>`),
    '</body>',
    '</html>'
  ].filter(Boolean).join('\n');

  const header = typeof options.header === 'string' ? options.header : headerHtml();
  return `${head}\n${options.beforeHeader || ''}${header}\n<main class="${escapeHtml(options.mainClass || 'shop-main')}">\n${options.content || ''}\n</main>\n${footerHtml()}\n${tail}\n`;
}

module.exports = {
  escapeHtml,
  formatNumber,
  formatBytes,
  formatDate,
  headerHtml,
  footerHtml,
  layout,
  CHECK_ICON,
  GITHUB_ICON,
  DEFAULT_SITE_URL
};
