/* ============================================================================
   Phone / landscape support bootstrap.

   This file is intentionally additive:
   - it only adds classes to <html> and two blocking overlays;
   - it does not touch audio, scoring, replay, or existing page logic.
   Add ?mobile=1 (and optionally &orientation=portrait|landscape) to force
   phone mode for local testing on a desktop browser.
   ========================================================================== */
(function () {
  'use strict';

  var params;
  try { params = new URLSearchParams(location.search); }
  catch (e) { params = { has: function () { return false; }, get: function () { return null; } }; }

  var forcePhone = params.has('mobile');
  var forcePortrait = params.get('orientation') === 'portrait';
  var forceLandscape = params.get('orientation') === 'landscape';

  function matches(query) {
    try { return !!(window.matchMedia && window.matchMedia(query).matches); }
    catch (e) { return false; }
  }

  function updateStandaloneMode() {
    // iOS Home Screen apps report a short dvh/innerHeight. lvh is the real
    // screen height there, so CSS can fill the bottom instead of leaving a band.
    var standalone = navigator.standalone === true ||
      !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
    document.documentElement.classList.toggle('is-standalone', standalone);
  }

  function detectDevice() {
    updateStandaloneMode();
    var coarse = matches('(pointer: coarse)') || matches('(any-pointer: coarse)');
    var noHover = matches('(hover: none)');
    var touchPoints = (navigator.maxTouchPoints || 0) > 0 || (navigator.msMaxTouchPoints || 0) > 0;
    var isTouch = coarse || noHover || touchPoints;

    // Physical screen size, NOT window size: a narrow desktop window must not
    // be mistaken for a phone.
    var screenMin = Math.min(screen.width || 9999, screen.height || 9999);
    var isPhone = forcePhone || (isTouch && screenMin <= 500);

    // Use the actual viewport shape as the source of truth. iOS Safari can
    // report a stale screen.orientation.type after rotation (until reload), so
    // it is only a fallback for the rare square-viewport case.
    var viewportW = window.innerWidth || document.documentElement.clientWidth || 0;
    var viewportH = window.innerHeight || document.documentElement.clientHeight || 0;
    var portrait;
    if (viewportW > 0 && viewportH > 0 && viewportW !== viewportH) {
      portrait = viewportH > viewportW;
    } else {
      var orientationType = (screen.orientation && screen.orientation.type) || '';
      portrait = matches('(orientation: portrait)') || /^portrait/.test(orientationType);
    }
    portrait = forcePortrait || (!forceLandscape && portrait);

    var root = document.documentElement;
    root.classList.toggle('is-touch', isTouch || forcePhone);
    root.classList.toggle('is-phone', isPhone);
    root.classList.toggle('is-portrait', isPhone && portrait);
    root.classList.toggle('is-phone-landscape', isPhone && !portrait);
  }

  // iOS Safari sometimes fires orientationchange before innerWidth/innerHeight
  // settle, and sometimes updates them a moment later without a resize event.
  // Re-checking on rAF plus a few short timers makes rotation reliable without
  // requiring a page refresh. The checks are idempotent.
  function scheduleDetect() {
    detectDevice();
    if (window.requestAnimationFrame) {
      window.requestAnimationFrame(function () { window.requestAnimationFrame(detectDevice); });
    }
    [80, 250, 600, 1000].forEach(function (delay) {
      window.setTimeout(detectDevice, delay);
    });
  }

  // Run immediately in <head> so classes exist before <body> paints.
  detectDevice();
  window.addEventListener('resize', scheduleDetect, { passive: true });
  window.addEventListener('orientationchange', scheduleDetect, { passive: true });
  window.addEventListener('pageshow', scheduleDetect, { passive: true });
  window.addEventListener('focus', scheduleDetect, { passive: true });
  if (window.visualViewport && window.visualViewport.addEventListener) {
    window.visualViewport.addEventListener('resize', scheduleDetect, { passive: true });
  }
  if (screen.orientation && screen.orientation.addEventListener) {
    screen.orientation.addEventListener('change', scheduleDetect);
  }
  var portraitQuery = window.matchMedia ? window.matchMedia('(orientation: portrait)') : null;
  if (portraitQuery) {
    if (portraitQuery.addEventListener) portraitQuery.addEventListener('change', scheduleDetect);
    else if (portraitQuery.addListener) portraitQuery.addListener(scheduleDetect);
  }

  function installOverlays() {
    if (!document.body || document.getElementById('rotateDeviceOverlay')) return;
    scheduleDetect();

    var rotate = document.createElement('div');
    rotate.id = 'rotateDeviceOverlay';
    rotate.innerHTML =
      '<div class="rotate-device-card">' +
        '<div class="rotate-device-icon" aria-hidden="true">&#8635;</div>' +
        '<div class="rotate-device-title">Rotate your device</div>' +
        '<div class="rotate-device-text">Rhythm Minus is designed for landscape on phones. Turn your phone sideways to continue.</div>' +
      '</div>';
    document.body.appendChild(rotate);

    // Direct URL access to the editor is blocked too, not just the menu button.
    if (/\/chart_editor\.html/.test(location.pathname)) {
      var block = document.createElement('div');
      block.id = 'phoneEditorBlockOverlay';
      block.innerHTML =
        '<div class="phone-editor-card">' +
          '<div class="phone-editor-title">Chart editor is desktop-only</div>' +
          '<p>Editing charts needs a mouse and a bigger screen. You can still browse and play charts on your phone.</p>' +
          '<button type="button" id="phoneEditorBackBtn">Back to menu</button>' +
        '</div>';
      document.body.appendChild(block);
      block.querySelector('#phoneEditorBackBtn').addEventListener('click', function () {
        location.href = 'index.html';
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', installOverlays);
  } else {
    installOverlays();
  }

  // Defense in depth: phones cannot enter the editor even if a future style
  // change makes the nav button visible again.
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || t.nodeType !== 1) return;
    if (!document.documentElement.classList.contains('is-phone')) return;
    var btn = t.closest ? t.closest('#btnGoToChartEditor') : null;
    if (btn) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }, true);
})();
