// Developer pages: "Are you sure?" confirm popups and passkey registration and
// login with WebAuthn. No other script is used on developer pages.
(function () {
  'use strict';

  function b64uToBytes(value) {
    var base64 = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
    while (base64.length % 4) base64 += '=';
    var raw = window.atob(base64);
    var bytes = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
  }

  function bytesToB64u(buffer) {
    var bytes = new Uint8Array(buffer);
    var binary = '';
    for (var i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return window.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function setStatus(box, message) {
    var node = box.querySelector('[data-passkey-status]');
    if (node) node.textContent = message || '';
  }

  function postJson(url, payload) {
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(payload)
    }).then(function (res) {
      return res.json().catch(function () {
        return { ok: false, message: 'The request failed.' };
      }).then(function (data) {
        return { ok: res.ok && data.ok !== false, data: data };
      });
    });
  }

  document.querySelectorAll('form[data-confirm]').forEach(function (form) {
    form.addEventListener('submit', function (event) {
      if (!window.confirm(form.getAttribute('data-confirm') || 'Are you sure?')) {
        event.preventDefault();
      }
    });
  });

  var registerBox = document.querySelector('[data-passkey-register]');
  if (registerBox && window.PublicKeyCredential && navigator.credentials) {
    var registerButton = registerBox.querySelector('[data-passkey-register-button]');
    var registerCsrf = registerBox.getAttribute('data-csrf') || '';
    if (registerButton) {
      registerButton.addEventListener('click', function () {
        setStatus(registerBox, '');
        postJson(registerBox.getAttribute('data-options-url'), { _csrf: registerCsrf }).then(function (result) {
          if (!result.ok) throw new Error(result.data.message || 'Passkey setup failed.');
          var options = result.data;
          options.challenge = b64uToBytes(options.challenge);
          options.user.id = b64uToBytes(options.user.id);
          (options.excludeCredentials || []).forEach(function (item) {
            item.id = b64uToBytes(item.id);
          });
          return navigator.credentials.create({ publicKey: options });
        }).then(function (credential) {
          if (!credential) throw new Error('No passkey was created.');
          var transports = [];
          if (credential.response && typeof credential.response.getTransports === 'function') {
            try {
              transports = credential.response.getTransports();
            } catch (error) {
              transports = [];
            }
          }
          return postJson(registerBox.getAttribute('data-verify-url'), {
            _csrf: registerCsrf,
            transports: transports,
            response: {
              id: credential.id,
              rawId: bytesToB64u(credential.rawId),
              type: credential.type,
              response: {
                clientDataJSON: bytesToB64u(credential.response.clientDataJSON),
                attestationObject: bytesToB64u(credential.response.attestationObject)
              }
            }
          });
        }).then(function (result) {
          if (!result.ok) throw new Error(result.data.message || 'Passkey setup failed.');
          window.location.reload();
        }).catch(function (error) {
          setStatus(registerBox, error && error.message ? error.message : 'Passkey setup failed.');
        });
      });
    }
  }

  var loginForm = document.querySelector('[data-passkey-login]');
  if (loginForm) {
    var loginButton = loginForm.querySelector('[data-passkey-login-button]');
    var csrfInput = loginForm.querySelector('input[name="_csrf"]');
    var loginCsrf = csrfInput ? csrfInput.value : '';
    if (loginButton) {
      loginButton.addEventListener('click', function () {
        setStatus(loginForm, '');
        var usernameInput = document.querySelector('#username');
        var username = usernameInput ? usernameInput.value.trim() : '';
        if (!username) {
          setStatus(loginForm, 'Enter your username first.');
          return;
        }
        postJson(loginForm.getAttribute('data-options-url'), { _csrf: loginCsrf, username: username }).then(function (result) {
          if (!result.ok) throw new Error(result.data.message || 'Passkey login failed.');
          var options = result.data;
          options.challenge = b64uToBytes(options.challenge);
          (options.allowCredentials || []).forEach(function (item) {
            item.id = b64uToBytes(item.id);
          });
          return navigator.credentials.get({ publicKey: options });
        }).then(function (credential) {
          if (!credential) throw new Error('No passkey was used.');
          return postJson(loginForm.getAttribute('data-verify-url'), {
            _csrf: loginCsrf,
            username: username,
            response: {
              id: credential.id,
              rawId: bytesToB64u(credential.rawId),
              type: credential.type,
              response: {
                clientDataJSON: bytesToB64u(credential.response.clientDataJSON),
                authenticatorData: bytesToB64u(credential.response.authenticatorData),
                signature: bytesToB64u(credential.response.signature),
                userHandle: credential.response.userHandle ? bytesToB64u(credential.response.userHandle) : null
              }
            }
          });
        }).then(function (result) {
          if (!result.ok) throw new Error(result.data.message || 'Passkey login failed.');
          window.location.href = result.data.redirect || '/developer';
        }).catch(function (error) {
          setStatus(loginForm, error && error.message ? error.message : 'Passkey login failed.');
        });
      });
    }
  }
})();
