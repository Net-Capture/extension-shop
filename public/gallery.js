// Extension page gallery: switch screenshots on the page without a reload.
// Links keep their real href so they still work without JavaScript.
(function () {
  'use strict';

  var gallery = document.querySelector('[data-gallery]');
  if (!gallery) return;
  var main = gallery.querySelector('[data-gallery-main]');
  var thumbs = Array.prototype.slice.call(gallery.querySelectorAll('[data-gallery-thumb]'));
  if (!main || thumbs.length < 2) return;

  var current = 0;
  for (var i = 0; i < thumbs.length; i += 1) {
    if (thumbs[i].classList.contains('is-active')) {
      current = i;
      break;
    }
  }

  function show(index, updateUrl) {
    var next = ((index % thumbs.length) + thumbs.length) % thumbs.length;
    var thumb = thumbs[next];
    var image = thumb.querySelector('img');
    if (!image) return;
    current = next;
    main.src = image.getAttribute('src') || '';
    var name = gallery.getAttribute('data-gallery-name') || 'Extension';
    main.alt = name + ' screenshot ' + (next + 1);
    thumbs.forEach(function (item, position) {
      var active = position === next;
      item.classList.toggle('is-active', active);
      if (active) item.setAttribute('aria-current', 'true');
      else item.removeAttribute('aria-current');
    });
    if (updateUrl && window.history && window.history.replaceState) {
      try {
        var url = new URL(window.location.href);
        url.searchParams.set('shot', String(next));
        url.hash = 'gallery';
        window.history.replaceState(null, '', url.pathname + url.search + url.hash);
      } catch (error) {
        // Keep the current URL if the browser blocks history updates.
      }
    }
  }

  thumbs.forEach(function (thumb, index) {
    thumb.addEventListener('click', function (event) {
      if (event.defaultPrevented) return;
      if (event.button && event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      show(index, true);
    });
  });

  var prev = gallery.querySelector('[data-gallery-prev]');
  var next = gallery.querySelector('[data-gallery-next]');
  if (prev) prev.addEventListener('click', function () { show(current - 1, true); });
  if (next) next.addEventListener('click', function () { show(current + 1, true); });

  gallery.addEventListener('keydown', function (event) {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      show(current - 1, true);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      show(current + 1, true);
    }
  });
})();
