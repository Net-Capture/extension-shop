// Screenshot form helpers: show selected image files as thumbnail previews and
// turn horizontal thumbnail strips into a simple carousel with arrow buttons.
(function () {
  'use strict';

  function setupCarousel(carousel) {
    var track = carousel.querySelector('[data-shot-track]');
    var prev = carousel.querySelector('[data-shot-prev]');
    var next = carousel.querySelector('[data-shot-next]');
    if (!track || !prev || !next) return;

    function update() {
      if (carousel.hidden) return;
      var maxScroll = track.scrollWidth - track.clientWidth;
      var canScroll = maxScroll > 2;
      prev.hidden = !canScroll;
      next.hidden = !canScroll;
      prev.disabled = !canScroll || track.scrollLeft <= 2;
      next.disabled = !canScroll || track.scrollLeft >= maxScroll - 2;
      carousel.classList.toggle('is-scrollable', canScroll);
    }

    function step(direction) {
      var amount = Math.max(160, Math.round(track.clientWidth * 0.8));
      track.scrollBy({ left: direction * amount, behavior: 'smooth' });
    }

    prev.addEventListener('click', function () { step(-1); });
    next.addEventListener('click', function () { step(1); });
    track.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    carousel._refresh = update;
    update();
  }

  function setupInput(input) {
    var field = input.closest('.nb-field');
    var carousel = field ? field.querySelector('[data-shot-carousel]') : null;
    if (!carousel) return;
    var track = carousel.querySelector('[data-shot-track]');
    if (!track) return;
    var renderToken = 0;

    function clearPreviews() {
      Array.prototype.slice.call(track.querySelectorAll('[data-shot-preview]')).forEach(function (node) {
        node.parentNode.removeChild(node);
      });
    }

    function refresh() {
      carousel.hidden = track.children.length === 0;
      if (!carousel.hidden && typeof carousel._refresh === 'function') carousel._refresh();
    }

    function appendPreview(file, dataUrl) {
      var figure = document.createElement('figure');
      figure.className = 'shot-thumb shot-thumb--preview';
      figure.setAttribute('data-shot-preview', '');
      var img = document.createElement('img');
      img.src = dataUrl;
      img.alt = file.name || 'Selected screenshot';
      var caption = document.createElement('figcaption');
      caption.textContent = file.name || 'Screenshot';
      figure.appendChild(img);
      figure.appendChild(caption);
      track.appendChild(figure);
      refresh();
    }

    function render() {
      renderToken += 1;
      var token = renderToken;
      clearPreviews();
      var files = Array.prototype.slice.call(input.files || []);
      files.forEach(function (file) {
        if (!file || !/^image\//.test(file.type || '')) return;
        var reader = new FileReader();
        reader.onload = function (event) {
          if (token !== renderToken) return;
          if (event && event.target && typeof event.target.result === 'string') {
            appendPreview(file, event.target.result);
          }
        };
        reader.readAsDataURL(file);
      });
      if (files.length === 0) refresh();
      track.scrollLeft = 0;
    }

    input.addEventListener('change', render);
    render();
  }

  Array.prototype.forEach.call(document.querySelectorAll('[data-shot-carousel]'), setupCarousel);
  Array.prototype.forEach.call(document.querySelectorAll('input[type="file"][data-shot-input]'), setupInput);
})();
