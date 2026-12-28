// Privacy Policy consent popup. Used on the developer signup page and on the
// extension page install link. Admin pages never load this script.
(function () {
  'use strict';

  var COOKIE_NAME = 'shop_policy';
  var MAX_AGE = 31536000;
  var pendingInstallLink = null;

  function readCookie(name) {
    var parts = (document.cookie || '').split(';');
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i].trim();
      if (part.indexOf(name + '=') === 0) {
        try {
          return decodeURIComponent(part.slice(name.length + 1));
        } catch (error) {
          return '';
        }
      }
    }
    return '';
  }

  function writeCookie(name, value) {
    document.cookie = name + '=' + encodeURIComponent(value) + '; Max-Age=' + MAX_AGE + '; Path=/; SameSite=Lax';
  }

  function openDialog(dialog) {
    if (typeof dialog.showModal === 'function') {
      if (dialog.hasAttribute('open')) {
        try {
          if (dialog.matches(':modal')) return;
        } catch (error) {
          // :modal is not supported; remove open and call showModal.
        }
        dialog.removeAttribute('open');
      }
      try {
        dialog.showModal();
      } catch (error) {
        dialog.setAttribute('open', '');
      }
    } else {
      dialog.setAttribute('open', '');
    }
  }

  document.querySelectorAll('[data-policy-dialog]').forEach(function (dialog) {
    var version = dialog.getAttribute('data-policy-version') || '';
    var mode = dialog.getAttribute('data-policy-mode') || '';
    var form = dialog.querySelector('[data-policy-form]');
    var isSubmitForm = Boolean(form && form.tagName === 'FORM');
    var checkbox = dialog.querySelector('[data-policy-agree]');
    var continueButton = dialog.querySelector('[data-policy-continue]');
    var errorBox = dialog.querySelector('[data-policy-error]');

    function syncButton() {
      if (continueButton && checkbox) continueButton.disabled = !checkbox.checked;
      if (errorBox && checkbox && checkbox.checked) errorBox.hidden = true;
    }

    if (checkbox) checkbox.addEventListener('change', syncButton);
    syncButton();

    // Keep the popup open until the person agrees and presses Continue.
    dialog.addEventListener('cancel', function (event) {
      event.preventDefault();
    });

    if (!isSubmitForm && continueButton) {
      continueButton.addEventListener('click', function () {
        if (!checkbox || !checkbox.checked) {
          if (errorBox) errorBox.hidden = false;
          return;
        }
        if (mode === 'signup') {
          var signupForm = document.querySelector('[data-policy-signup-form]');
          if (signupForm) {
            var versionInput = signupForm.querySelector('[data-policy-version-input]');
            var agreedInput = signupForm.querySelector('[data-policy-agreed-input]');
            if (versionInput) versionInput.value = version;
            if (agreedInput) agreedInput.value = 'yes';
          }
          dialog.close();
          var firstField = signupForm && signupForm.querySelector('input:not([type="hidden"])');
          if (firstField) firstField.focus();
        } else if (mode === 'install') {
          writeCookie(COOKIE_NAME, version);
          var link = pendingInstallLink;
          pendingInstallLink = null;
          // Close first: Napture handles the install without leaving the page,
          // so the dialog would stay open otherwise.
          if (typeof dialog.close === 'function') dialog.close();
          else dialog.removeAttribute('open');
          // Clicking the original link again lets the browser follow its href.
          if (link) link.click();
        }
      });
    }

    if (mode === 'signup') {
      openDialog(dialog);
      var signupForm = document.querySelector('[data-policy-signup-form]');
      if (signupForm) {
        signupForm.addEventListener('submit', function (event) {
          var versionInput = signupForm.querySelector('[data-policy-version-input]');
          var agreedInput = signupForm.querySelector('[data-policy-agreed-input]');
          if (!agreedInput || agreedInput.value !== 'yes' || !versionInput || versionInput.value !== version) {
            event.preventDefault();
            openDialog(dialog);
          }
        });
      }
    } else if (dialog.hasAttribute('open')) {
      // The install gate page renders the popup open; make it modal.
      openDialog(dialog);
    }
  });

  // Extension page: gate the Install link until the current policy is accepted.
  document.querySelectorAll('a[data-policy-install]').forEach(function (link) {
    link.addEventListener('click', function (event) {
      var dialog = document.querySelector('[data-policy-dialog][data-policy-mode="install"]');
      if (!dialog) return;
      var form = dialog.querySelector('[data-policy-form]');
      if (form && form.tagName === 'FORM') return;
      var version = dialog.getAttribute('data-policy-version') || '';
      if (readCookie(COOKIE_NAME) === version) return;
      event.preventDefault();
      pendingInstallLink = link;
      openDialog(dialog);
      var checkbox = dialog.querySelector('[data-policy-agree]');
      if (checkbox) checkbox.focus();
    });
  });

  // Expose a small hook for tests in a browser context if needed.
  window.__shopPolicy = { readCookie: readCookie, writeCookie: writeCookie, cookieName: COOKIE_NAME };
})();
