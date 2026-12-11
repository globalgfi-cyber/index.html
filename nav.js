/* GFI site navigation: the Data dropdown (click/tap to open, hover on desktop, Esc or outside click to close) */
(function () {
  'use strict';
  document.querySelectorAll('.dd').forEach(function (dd) {
    var btn = dd.querySelector('.dd-btn');
    function set(open) { dd.classList.toggle('open', open); btn.setAttribute('aria-expanded', open); }
    btn.addEventListener('click', function (e) { e.stopPropagation(); set(!dd.classList.contains('open')); });
    document.addEventListener('click', function (e) { if (!dd.contains(e.target)) set(false); });
    dd.addEventListener('keydown', function (e) { if (e.key === 'Escape') { set(false); btn.focus(); } });
    dd.addEventListener('focusout', function (e) { if (!dd.contains(e.relatedTarget)) set(false); });
  });
})();

// Keep the page height steady for a moment while charts or tables redraw. iPhone Safari does not
// preserve the scroll position when content shrinks, so a redraw near the bottom could jump the page.
window.gfiHoldHeight = function () {
  var b = document.body;
  b.style.minHeight = b.scrollHeight + 'px';
  clearTimeout(b._gfiHold);
  b._gfiHold = setTimeout(function () { b.style.minHeight = ''; }, 400);
};
document.addEventListener('click', function (e) {
  if (e.target.closest && e.target.closest('.seg, .chart-controls, #more')) window.gfiHoldHeight();
}, true);
