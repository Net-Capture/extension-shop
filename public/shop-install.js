// Napture Extension Shop: mark the install button as Installed when the
// extension is already installed in Napture. Napture exposes window.naptureShop
// to shop pages; other browsers skip this script.
(function () {
  'use strict';

  var bridge = window.naptureShop;
  if (!bridge || typeof bridge.installedSlugs !== 'function') return;

  var buttons = Array.prototype.slice.call(document.querySelectorAll('[data-install-button]'));
  if (!buttons.length) return;

  var entries = buttons.map(function (button) {
    return {
      button: button,
      slug: button.getAttribute('data-install-slug') || '',
      hadPolicy: button.hasAttribute('data-policy-install'),
      installed: false
    };
  });

  // Capture clicks before the link or the policy gate can react, so an
  // Installed button does nothing (including keyboard activation).
  document.addEventListener('click', function (event) {
    var target = event.target;
    if (!target || typeof target.closest !== 'function') return;
    var button = target.closest('[data-install-button]');
    if (!button) return;
    for (var i = 0; i < entries.length; i++) {
      if (entries[i].button === button && entries[i].installed) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }
  }, true);

  function markInstalled(entry, installed) {
    if (!entry.slug || entry.installed === installed) return;
    entry.installed = installed;
    var button = entry.button;
    if (installed) {
      button.textContent = 'Installed';
      button.removeAttribute('data-policy-install');
      button.setAttribute('aria-disabled', 'true');
      button.setAttribute('tabindex', '-1');
      button.classList.add('is-disabled');
    } else {
      button.textContent = 'Install in Napture';
      if (entry.hadPolicy) button.setAttribute('data-policy-install', '');
      button.removeAttribute('aria-disabled');
      button.removeAttribute('tabindex');
      button.classList.remove('is-disabled');
    }
  }

  function apply(installedSlugs) {
    var installed = {};
    (installedSlugs || []).forEach(function (slug) {
      if (typeof slug === 'string' && slug) installed[slug] = true;
    });
    entries.forEach(function (entry) {
      markInstalled(entry, Boolean(installed[entry.slug]));
    });
  }

  function refresh() {
    Promise.resolve(bridge.installedSlugs()).then(apply, function () {});
  }

  refresh();
  if (typeof bridge.onChanged === 'function') {
    bridge.onChanged(refresh);
  }
})();
