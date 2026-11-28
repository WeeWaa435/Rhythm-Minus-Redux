/**
 * Rhythm Minus — shared utilities (loaded synchronously in <head> of every page)
 *
 * Exposes a single global: window.RhythmShared
 *
 * Provides:
 *   - transitionTo(url)         — layered matte-wipe page transition (neon palette)
 *   - calculateChartDifficulty() — unified difficulty formula (1–15)
 *   - difficultyColor(diff)     — neon color for a difficulty tier
 *   - difficultyLabel(diff)     — "EASY" / "MEDIUM" / "HARD" / "EXPERT"
 *   - difficultyBadge(diff)    — inline HTML badge string
 *
 * The IIFE runs before <body> renders, so if we arrived via a transition the
 * overlay covers the incoming page immediately (no flash of unstyled content).
 */
window.RhythmShared = (function () {
  'use strict';

  // =========================================================================
  // ACCOUNT-SCOPED LOCAL STORAGE
  // =========================================================================
  // localStorage is shared by every account that uses the same browser. To
  // stop drafts, settings and verification handoffs leaking between accounts,
  // every app key lives under a bucket named after the logged-in Supabase user
  // UUID. Signed-out use gets its own "guest" bucket. Nothing here is written
  // to the database — it only changes which local drawer the app opens.
  var STORAGE_PREFIX = 'rhythmMinus:v2:';
  var GUEST_BUCKET = 'guest';
  var ACCOUNT_MIRROR_KEY = 'rhythmMinus_currentAccountId';
  var MIGRATION_DECISION_KEY = 'rhythmMinus_legacyLocalDataDecision';
  var LEGACY_SETTINGS_KEY = 'rhythm_minus_redux_settings';
  var LEGACY_DRAFTS_KEY = 'rhythmMinus_chartDrafts';
  var LEGACY_THEME_PLAYING_KEY = 'themeAudio_wasPlaying';
  var LEGACY_THEME_POSITION_KEY = 'themeAudio_position';
  var AUDIO_DB_NAME = 'PulseRhythmEngineDB';
  var AUDIO_STORE = 'assets';
  var _bucketCache = null;

  function safeLocalGet(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }

  function safeLocalSet(key, value) {
    try { localStorage.setItem(key, value); return true; } catch (e) { return false; }
  }

  function safeLocalRemove(key) {
    try { localStorage.removeItem(key); } catch (e) {}
  }

  function parseObject(raw) {
    try {
      var parsed = raw ? JSON.parse(raw) : null;
      return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function decodeJwtPayload(token) {
    try {
      var part = String(token || '').split('.')[1];
      if (!part) return null;
      part = part.replace(/-/g, '+').replace(/_/g, '/');
      while (part.length % 4) part += '=';
      return JSON.parse(atob(part));
    } catch (e) {
      return null;
    }
  }

  // Supabase keeps its persisted session in localStorage under a key like
  // "sb-<project-ref>-auth-token". Read the user UUID from the access token so
  // chart_editor.html (which has no Supabase client) still picks the right
  // bucket. If a token key exists but is expired, treat the page as signed out
  // instead of trusting an old mirror value.
  function readSupabaseAuthIdentity() {
    var foundTokenKey = false;
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var key = localStorage.key(i);
        if (!key || !/^sb-.*-auth-token$/.test(key)) continue;
        foundTokenKey = true;
        var stored = safeLocalGet(key);
        if (!stored) continue;
        var session = parseObject(stored);
        var token = session.access_token || (session.session && session.session.access_token);
        if (!token) continue;
        var payload = decodeJwtPayload(token);
        var uid = payload && (payload.sub || payload.user_id);
        var exp = Number(payload && payload.exp);
        if (!uid || (exp && Date.now() / 1000 >= exp - 30)) continue;
        return { userId: String(uid), hasTokenKey: true };
      }
    } catch (e) {}
    return { userId: null, hasTokenKey: foundTokenKey };
  }

  // The mirror is never trusted by itself: if there is no valid token, the
  // user is signed out, so a stale mirror must not reopen the prior account.
  function computeStorageBucket() {
    var auth = readSupabaseAuthIdentity();
    return auth.userId || GUEST_BUCKET;
  }

  function getStorageBucketId() {
    if (_bucketCache === null) _bucketCache = computeStorageBucket();
    return _bucketCache;
  }

  // index.html calls this once the auth server has confirmed the session.
  // Other pages read the mirror on load through getStorageBucketId().
  function setStorageAccount(userId) {
    var next = (userId && String(userId) !== GUEST_BUCKET) ? String(userId) : GUEST_BUCKET;
    var previous = _bucketCache;
    _bucketCache = next;
    safeLocalSet(ACCOUNT_MIRROR_KEY, next);
    if (previous !== next) {
      try {
        window.dispatchEvent(new CustomEvent('rhythmbucketchanged', {
          detail: { bucket: next, userId: next === GUEST_BUCKET ? null : next }
        }));
      } catch (e) {}
    }
    return next;
  }

  // Another tab signing in/out should change this tab's bucket too.
  window.addEventListener('storage', function (e) {
    if (!e) return;
    if (e.key === ACCOUNT_MIRROR_KEY || /^sb-.*-auth-token$/.test(e.key || '')) {
      _bucketCache = null;
    }
  });

  function getStorageKey(base) {
    return STORAGE_PREFIX + getStorageBucketId() + ':' + base;
  }

  function getSettingsStorageKey() {
    return getStorageKey(LEGACY_SETTINGS_KEY);
  }

  function getSavedSettings() {
    return parseObject(safeLocalGet(getSettingsStorageKey()));
  }

  function saveSettingsObject(settings) {
    return safeLocalSet(getSettingsStorageKey(), JSON.stringify(settings || {}));
  }

  function themePlayingStorageKey() {
    return getStorageKey(LEGACY_THEME_PLAYING_KEY);
  }

  function themePositionStorageKey() {
    return getStorageKey(LEGACY_THEME_POSITION_KEY);
  }

  // ---------------------------------------------------------------------------
  // Per-account IndexedDB audio slots
  // ---------------------------------------------------------------------------
  function audioStorageKey(draftId, bucketOverride) {
    var bucket = bucketOverride || getStorageBucketId();
    if (!draftId) return 'active_verification_song_' + bucket;
    return 'audio_' + bucket + '_' + draftId;
  }

  function openAudioDb() {
    return new Promise(function (resolve, reject) {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      var request = indexedDB.open(AUDIO_DB_NAME, 1);
      request.onupgradeneeded = function (e) {
        var db = e.target.result;
        if (!db.objectStoreNames.contains(AUDIO_STORE)) db.createObjectStore(AUDIO_STORE);
      };
      request.onerror = function () { reject(request.error || new Error('IndexedDB open failed')); };
      request.onsuccess = function () { resolve(request.result); };
    });
  }

  function readAudioKey(key) {
    return openAudioDb().then(function (db) {
      return new Promise(function (resolve) {
        var request = db.transaction(AUDIO_STORE, 'readonly').objectStore(AUDIO_STORE).get(key);
        request.onsuccess = function () { resolve(request.result || null); };
        request.onerror = function () { resolve(null); };
      });
    }).catch(function () { return null; });
  }

  function saveAudioBlob(blob, draftId) {
    if (!blob) return Promise.resolve(false);
    return openAudioDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var transaction = db.transaction(AUDIO_STORE, 'readwrite');
        var store = transaction.objectStore(AUDIO_STORE);
        store.put(blob, audioStorageKey(null));
        if (draftId) store.put(blob, audioStorageKey(draftId));
        transaction.oncomplete = function () { resolve(true); };
        transaction.onerror = function () { reject(transaction.error || new Error('Audio save failed')); };
      });
    });
  }

  // Per-draft slot first, then this account's shared verification slot. Never
  // fall back to the old unscoped slot — that was how songs crossed accounts.
  function loadAudioBlob(draftId) {
    return readAudioKey(audioStorageKey(draftId)).then(function (blob) {
      if (blob || !draftId) return blob;
      return readAudioKey(audioStorageKey(null));
    });
  }

  function copyLegacyAudioToBucket(bucket) {
    var targetBucket = bucket || GUEST_BUCKET;
    var legacyDraftIds = Object.keys(parseObject(safeLocalGet(LEGACY_DRAFTS_KEY)));
    var pairs = [[
      'active_verification_song',
      'active_verification_song_' + targetBucket
    ]];
    legacyDraftIds.forEach(function (id) {
      pairs.push(['audio_' + id, 'audio_' + targetBucket + '_' + id]);
    });
    return openAudioDb().then(function (db) {
      return new Promise(function (resolve) {
        var transaction = db.transaction(AUDIO_STORE, 'readwrite');
        var store = transaction.objectStore(AUDIO_STORE);
        pairs.forEach(function (pair) {
          var source = store.get(pair[0]);
          source.onsuccess = function () {
            if (!source.result) return;
            var existing = store.get(pair[1]);
            existing.onsuccess = function () {
              if (!existing.result) store.put(source.result, pair[1]);
            };
          };
        });
        transaction.oncomplete = function () { resolve(true); };
        transaction.onerror = function () { resolve(false); };
      });
    }).catch(function () { return false; });
  }

  // ---------------------------------------------------------------------------
  // One-time legacy local data import
  // ---------------------------------------------------------------------------
  function legacyLocalDataExists() {
    return !!(safeLocalGet(LEGACY_SETTINGS_KEY) || safeLocalGet(LEGACY_DRAFTS_KEY) ||
      safeLocalGet(LEGACY_THEME_PLAYING_KEY) || safeLocalGet(LEGACY_THEME_POSITION_KEY));
  }

  function copyIfMissing(targetKey, rawValue) {
    if (!rawValue || safeLocalGet(targetKey) !== null) return;
    safeLocalSet(targetKey, rawValue);
  }

  function importLegacyLocalData(userId) {
    var bucket = setStorageAccount(userId);
    var legacyDraftsRaw = safeLocalGet(LEGACY_DRAFTS_KEY);
    if (legacyDraftsRaw) {
      var draftsKey = getStorageKey(LEGACY_DRAFTS_KEY);
      var drafts = parseObject(safeLocalGet(draftsKey));
      var legacyDrafts = parseObject(legacyDraftsRaw);
      Object.keys(legacyDrafts).forEach(function (id) {
        if (!(id in drafts)) drafts[id] = legacyDrafts[id];
      });
      safeLocalSet(draftsKey, JSON.stringify(drafts));
    }
    copyIfMissing(getSettingsStorageKey(), safeLocalGet(LEGACY_SETTINGS_KEY));
    copyIfMissing(themePlayingStorageKey(), safeLocalGet(LEGACY_THEME_PLAYING_KEY));
    copyIfMissing(themePositionStorageKey(), safeLocalGet(LEGACY_THEME_POSITION_KEY));
    return copyLegacyAudioToBucket(bucket);
  }

  function showLegacyImportPrompt(userId) {
    return new Promise(function (resolve) {
      if (document.getElementById('rhythmLegacyImportOverlay')) {
        resolve(false);
        return;
      }
      var overlay = document.createElement('div');
      overlay.id = 'rhythmLegacyImportOverlay';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
      overlay.style.cssText =
        'position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;' +
        'background:rgba(2,0,8,.86);padding:24px;font-family:inherit;';
      overlay.innerHTML =
        '<div style="width:min(440px,100%);background:#10071f;border:1px solid rgba(0,243,255,.45);' +
        'border-radius:14px;padding:26px;box-shadow:0 0 60px rgba(161,0,255,.28);color:#fff;">' +
        '<div style="font-size:19px;font-weight:800;letter-spacing:.08em;color:#00f3ff;margin-bottom:12px;">OLD LOCAL DATA FOUND</div>' +
        '<p style="line-height:1.55;margin:0 0 20px;font-size:14px;opacity:.9;">' +
        'This browser has drafts or settings saved from before accounts were separated. ' +
        'Add them to this account? You can keep them separate if you prefer.' +
        '</p>' +
        '<div style="display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap;">' +
        '<button type="button" data-action="skip" style="padding:10px 16px;border-radius:8px;border:1px solid rgba(255,255,255,.3);' +
        'background:transparent;color:#fff;cursor:pointer;font-weight:700;">Start Fresh</button>' +
        '<button type="button" data-action="import" style="padding:10px 16px;border-radius:8px;border:1px solid #00f3ff;' +
        'background:rgba(0,243,255,.14);color:#fff;cursor:pointer;font-weight:800;">Add To This Account</button>' +
        '</div></div>';
      (document.body || document.documentElement).appendChild(overlay);

      function finish(importIt) {
        safeLocalSet(MIGRATION_DECISION_KEY, importIt ? 'imported' : 'declined');
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        if (!importIt) {
          resolve(false);
          return;
        }
        importLegacyLocalData(userId).then(function () { resolve(true); });
      }

      overlay.querySelector('[data-action="import"]').addEventListener('click', function () { finish(true); });
      overlay.querySelector('[data-action="skip"]').addEventListener('click', function () { finish(false); });
    });
  }

  // Called from index.html once the auth server confirms a real login.
  function maybeOfferLegacyImport(userId) {
    if (!userId || userId === GUEST_BUCKET) return Promise.resolve(false);
    if (safeLocalGet(MIGRATION_DECISION_KEY)) return Promise.resolve(false);
    if (!legacyLocalDataExists()) {
      safeLocalSet(MIGRATION_DECISION_KEY, 'none');
      return Promise.resolve(false);
    }
    return showLegacyImportPrompt(userId);
  }

  // =========================================================================
  // PAGE TRANSITIONS — sequential solid-color card wipe with the game's neon palette
  // =========================================================================
  // Three flat solid-color cards (magenta → cyan → purple) slide in one after
  // another (each fully completes before the next starts), covering the screen.
  // Then they slide away in reverse order, revealing the new page. No gradients.
  //
  // The CSS transition-duration MUST match TRANSITION_DURATION_PER_CARD, and
  // the stagger delays MUST equal it (so each card finishes before the next
  // begins). Total wipe = 3 × PER_CARD. Keep these in sync via the constants.
  //
  // Tuned for smoothness on lower-end hardware: 260ms/card (780ms each way),
  // easeOutQuart entry / easeInQuart exit (gentler deceleration + acceleration
  // than cubic), NO box-shadow (full-screen shadow repaints are expensive on
  // slow GPUs — the color contrast between stacked cards defines the boundary).
  var TRANSITION_KEY = 'rhythm_minus_transition_pending';
  var TRANSITION_DURATION_PER_CARD = 260;                          // ms — each card's slide
  var TRANSITION_DURATION_IN  = TRANSITION_DURATION_PER_CARD * 3;  // 780ms — full wipe-in
  var TRANSITION_DURATION_OUT = TRANSITION_DURATION_PER_CARD * 3; // 780ms — full wipe-out

  // Theme audio tracking now lives in the account-scoped storage section above.
  // Only index.html reads those keys; other pages have their own audio.

  // Inject the overlay CSS into <head> immediately so styles exist before any
  // overlay element is appended.
  var style = document.createElement('style');
  // Tuned for smoothness on lower-end hardware:
  //  - Solid colors only (no gradients — cheap to paint).
  //  - 260ms/card with stagger = duration (truly sequential, each fully
  //    completes before the next begins).
  //  - easeOutQuart entry (.25,1,.5,1) — gentler deceleration than cubic, the
  //    card glides in and softly settles. easeInQuart exit (.47,0,.745,.715)
  //    — smoother accelerate-off than cubic.
  //  - NO box-shadow. A full-screen element with a shadow repaints the shadow
  //    on every frame during the transform animation, which is expensive on
  //    slow GPUs and causes jank. The color contrast between stacked solid
  //    cards (cyan on magenta, purple on cyan) defines the boundary for free.
  //  - html { background: #050208 } paints the game's dark bg color BEFORE
  //    <body> renders, so there's no white flash in the gap between old page
  //    unload and the new page's overlay appearing.
  //  - .no-transition class: added on initial cover (page-load) so cards JUMP
  //    to translateX(0) instead of sliding in from -100% (which would cause a
  //    ~260ms white flash during page load). Removed before wipe-out so the
  //    exit can animate.
  style.textContent =
    'html { background: #050208; }' +
    '#pageTransitionOverlay { position: fixed; inset: 0; z-index: 99999; overflow: hidden; pointer-events: none; display: none; }' +
    '#pageTransitionOverlay.active { display: block; pointer-events: auto; }' +
    // Arrow cards: pentagon clip-path (narrow tip at 100%/50%, base at 78%),
    // wider (128.2% = 100/0.78) so the flat back covers the full screen at
    // translateX(0); the tip extends beyond + is clipped by overflow:hidden.
    '.rhythm-transition-card { position: absolute; inset: 0; transform: translateX(-100%); transition: transform ' + TRANSITION_DURATION_PER_CARD + 'ms cubic-bezier(.25,1,.5,1); will-change: transform; clip-path: polygon(0% 0%, 78% 0%, 100% 50%, 78% 100%, 0% 100%); width: 128.2%; right: auto; }' +
    '.rhythm-transition-card-magenta { background: #ff0055; z-index: 1; transition-delay: 0ms; }' +
    '.rhythm-transition-card-cyan    { background: #00e5ff; z-index: 2; transition-delay: ' + TRANSITION_DURATION_PER_CARD + 'ms; }' +
    '.rhythm-transition-card-purple  { background: #9d00ff; z-index: 3; transition-delay: ' + (TRANSITION_DURATION_PER_CARD * 2) + 'ms; }' +
    // Wiping IN: cards slide from -100% to 0, staggered (magenta first, then cyan, then purple).
    '#pageTransitionOverlay.wiping-in .rhythm-transition-card { transform: translateX(0); }' +
    // COVERED (page-load state): cards at 0. .no-transition prevents the slide.
    '#pageTransitionOverlay.covered .rhythm-transition-card { transform: translateX(0); }' +
    '#pageTransitionOverlay.no-transition .rhythm-transition-card { transition: none !important; }' +
    // Wiping OUT: cards slide from 0 to +100%, reversed stagger (purple first).
    '#pageTransitionOverlay.wiping-out .rhythm-transition-card { transform: translateX(100%); transition-timing-function: cubic-bezier(.47,0,.745,.715); }' +
    '#pageTransitionOverlay.wiping-out .rhythm-transition-card-magenta { transition-delay: ' + (TRANSITION_DURATION_PER_CARD * 2) + 'ms; }' +
    '#pageTransitionOverlay.wiping-out .rhythm-transition-card-cyan    { transition-delay: ' + TRANSITION_DURATION_PER_CARD + 'ms; }' +
    '#pageTransitionOverlay.wiping-out .rhythm-transition-card-purple  { transition-delay: 0ms; }';
  (document.head || document.documentElement).appendChild(style);

  function buildOverlay() {
    var overlay = document.getElementById('pageTransitionOverlay');
    if (overlay) return overlay;
    overlay = document.createElement('div');
    overlay.id = 'pageTransitionOverlay';
    overlay.innerHTML =
      '<div class="rhythm-transition-card rhythm-transition-card-magenta"></div>' +
      '<div class="rhythm-transition-card rhythm-transition-card-cyan"></div>' +
      '<div class="rhythm-transition-card rhythm-transition-card-purple"></div>';
    (document.body || document.documentElement).appendChild(overlay);
    return overlay;
  }

  // Call instead of window.location.href = url to wipe IN before navigating.
  // Sets a sessionStorage marker so the destination page knows to cover
  // itself immediately on load and play a wipe-OUT.
  function transitionTo(url) {
    // A.R.L Mode: skip the transition overlay entirely if the user
    // has 'Disable Page Transitions' on (saves the overlay render +
    // the 780ms wipe animation per navigation).
    try {
      var s = getSavedSettings();
      if (s.arlMode && s.arlDisablePageTransitions) {
        window.location.href = url;
        return;
      }
    } catch (e) {}
    var overlay = buildOverlay();
    sessionStorage.setItem(TRANSITION_KEY, '1');
    overlay.classList.add('active');
    // CRITICAL: force a reflow between making the overlay visible (display:
    // none -> block via .active) and triggering the transform transition
    // (via .wiping-in). Without this, the browser coalesces both changes into
    // a single frame and the cards SNAP to translateX(0) instantly instead
    // of sliding. offsetWidth reads a layout property, which forces the
    // browser to commit the current style + layout before the next change.
    void overlay.offsetWidth;
    overlay.classList.add('wiping-in');
    // Store theme audio position if it's playing (only set on index.html
    // where window.__themeAudio is exposed by initializeEmbeddedAudioPipeline).
    var themeAudio = window.__themeAudio;
    if (themeAudio && !themeAudio.paused) {
      safeLocalSet(themePositionStorageKey(), String(themeAudio.currentTime));
      safeLocalSet(themePlayingStorageKey(), '1');
    }
    setTimeout(function () { window.location.href = url; }, TRANSITION_DURATION_IN);
  }

  // If we arrived via a transition, cover the screen IMMEDIATELY (before <body>
  // renders) to prevent a flash of the new page. The marker is cleared so a
  // later back-button navigation doesn't trigger an unwanted wipe-out.
  if (sessionStorage.getItem(TRANSITION_KEY)) {
    sessionStorage.removeItem(TRANSITION_KEY);
    buildOverlay();
    var pre = document.getElementById('pageTransitionOverlay');
    // Add .no-transition alongside .covered so cards jump to translateX(0)
    // INSTANTLY (no ~260ms slide) — this is what prevents the white-screen
    // flash during page load. playWipeOut() removes .no-transition before
    // starting the wipe-out so the exit can animate.
    if (pre) pre.classList.add('active', 'covered', 'no-transition');
  }

  function playWipeOut() {
    var overlay = document.getElementById('pageTransitionOverlay');
    if (!overlay || !overlay.classList.contains('covered')) return;
    // Remove .no-transition FIRST so the transition property is re-enabled
    // (it was set to 'none' to prevent the initial-cover slide). Then force a
    // reflow to commit that transition:260ms change before we change the
    // transform target. Without this, the browser coalesces the transition-
    // property change + transform change into one frame and the cards snap.
    overlay.classList.remove('no-transition');
    void overlay.offsetWidth;
    // Now the committed state is: transition:260ms, transform:translateX(0)
    // (from .covered). Remove .covered + add .wiping-out to change the target
    // to translateX(100%) — browser animates from 0 to 100% over 260ms.
    overlay.classList.remove('covered');
    overlay.classList.add('wiping-out');
    setTimeout(function () {
      overlay.classList.remove('active', 'wiping-out');
    }, TRANSITION_DURATION_OUT);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', playWipeOut);
  } else {
    playWipeOut();
  }

  // Theme audio resume — ONLY on index.html. The DOMContentLoaded listener
  // runs on every page, so we MUST check for the audioUnlockScrim element
  // (which only exists on index.html) before touching the flag. Without this
  // guard, the flag gets cleared on the first page the user lands on (e.g.,
  // song_select) and is gone by the time they return to index.html.
  document.addEventListener('DOMContentLoaded', function() {
    if (!document.getElementById('audioUnlockScrim')) return;
    var playingKey = themePlayingStorageKey();
    if (safeLocalGet(playingKey) !== '1') return;
    safeLocalRemove(playingKey);
    var pos = parseFloat(safeLocalGet(themePositionStorageKey())) || 0;
    window.__themeResumePosition = pos;
  });

  // =========================================================================
  // DIFFICULTY — unified 1–15 formula (the chart_editor version, which has
  // length factor + stamina + hold fraction + 90th-percentile burst density).
  // Previously chart_editor / gameplay / index each had their own formula with
  // different weights, so the same chart showed different difficulty depending
  // on which page computed it. This is the single source of truth now.
  // =========================================================================
  function calculateChartDifficulty(chartArray) {
    var notes = (chartArray || []).map(function (n) {
      return { lane: n[0], time: n[1], hold: n[2] || 0 };
    });
    if (notes.length === 0) return 1;

    var times = notes.map(function (n) { return n.time; }).sort(function (a, b) { return a - b; });
    var durationSeconds = (times[times.length - 1] - times[0]) / 1000;
    if (durationSeconds <= 0) return 1;

    var avgNPS = notes.length / durationSeconds;

    // 90th-percentile burst density over rolling 1s windows
    var densities = [];
    for (var i = 0; i < times.length; i++) {
      var count = 0;
      for (var j = i; j < times.length; j++) {
        if (times[j] - times[i] <= 1000) count++;
        else break;
      }
      densities.push(count);
    }
    densities.sort(function (a, b) { return a - b; });
    var peakDensity = densities[Math.floor(densities.length * 0.9)] || 0;

    var holdFraction = notes.filter(function (n) { return n.hold > 0; }).length / notes.length;

    // Length factor: ramps up for real songs (30s–120s), maxes at ~3min
    var lengthFactor = Math.min(1, Math.log2(durationSeconds / 10 + 1) / Math.log2(19));

    // Stamina: sustained note density over full chart duration
    var staminaScore = notes.length / Math.sqrt(Math.max(durationSeconds, 1));

    var intensity = (avgNPS * 0.5) + (peakDensity * 0.5);
    var logScore = Math.log2(intensity + 1);

    var rawScore = ((logScore * 1.7) + (staminaScore * 0.01) + (holdFraction * 1.0))
      * (0.3 + 0.7 * lengthFactor)
      + (lengthFactor * 0.2);

    return Math.max(1, Math.min(15, Math.round(rawScore)));
  }

  // =========================================================================
  // DIFFICULTY DISPLAY — color + label tiers (matches song_select's original)
  // =========================================================================
  var DIFFICULTY_COLORS = {
    ranges: [
      { max: 3,         color: '#39ff14', label: 'EASY'   },
      { max: 6,         color: '#00f3ff', label: 'MEDIUM' },
      { max: 9,         color: '#ffaa00', label: 'HARD'   },
      { max: Infinity,  color: '#ff0077', label: 'EXPERT' }
    ]
  };

  function difficultyColor(diff) {
    for (var i = 0; i < DIFFICULTY_COLORS.ranges.length; i++) {
      if (diff <= DIFFICULTY_COLORS.ranges[i].max) return DIFFICULTY_COLORS.ranges[i].color;
    }
    return '#ff0077';
  }

  function difficultyLabel(diff) {
    for (var i = 0; i < DIFFICULTY_COLORS.ranges.length; i++) {
      if (diff <= DIFFICULTY_COLORS.ranges[i].max) return DIFFICULTY_COLORS.ranges[i].label;
    }
    return 'EXPERT';
  }

  // Inline HTML badge — "<LABEL> <num>" with colored text + semi-transparent
  // border. Returns a string; caller injects via innerHTML / template literal.
  function difficultyBadge(diff) {
    var c = difficultyColor(diff);
    var l = difficultyLabel(diff);
    return '<span style="font-size:9px; letter-spacing:1px; color:' + c +
      '; border:1px solid ' + c + '55; padding:1px 5px; border-radius:3px; vertical-align:middle;">' +
      l + ' ' + diff + '</span>';
  }

  // =========================================================================
  // COLOR THEMES — palette presets shared by every page (main menu, song
  // select, chart editor, gameplay pause menu). The chosen theme key lives in
  // the shared localStorage settings blob ('rhythm_minus_redux_settings' is
  // same-origin, so every menu reads the same value). Themes are device-local
  // by design — the worker's settings whitelist deliberately does not carry
  // 'theme' to the cloud.
  //
  //   getSavedTheme()               → current theme key ('neon' default)
  //   applyTheme(key, pageCSS, rootEl) → apply immediately
  //   applySavedTheme(pageCSS, rootEl) → apply on page load (call in <head>,
  //                                      before body renders — no flash)
  //
  // pageCSS: optional { themeKey: css } map of page-specific override rules.
  // rootEl:  optional element to scope CSS variables to (e.g. gameplay's
  //          pause overlay) — defaults to documentElement.
  // =========================================================================
  var RHYTHM_THEMES = {
    neon:     { name: 'Neon (Default)', '--neon-amber': '#ffaa00' },
    glass: {
      name: 'Glass',
      '--bg-dark': '#0a0a14',
      '--sidebar-bg': 'rgba(18, 20, 35, 0.55)',
      '--neon-magenta': '#8fa8d8',
      '--neon-purple': '#7a92c8',
      '--neon-cyan': '#b0d8f0',
      '--neon-green': '#8fd8b0',
      '--neon-amber': '#ffd27a',
      '--text-main': '#ffffff',
      '--text-muted': '#8090b0',
      '--hot-glow': '0 0 20px rgba(143, 168, 216, 0.25)',
      '--neon-magenta-rgb': '143, 168, 216',
      '--neon-purple-rgb': '122, 146, 200',
      '--neon-cyan-rgb': '176, 216, 240',
      '--panel-rgb-a': '16, 24, 40',
      '--panel-rgb-b': '10, 10, 20',
    },
    dark: {
      name: 'Dark Mode',
      '--bg-dark': '#0a0a0c',
      '--sidebar-bg': 'rgba(14, 14, 18, 0.92)',
      '--neon-magenta': '#707890',
      '--neon-purple': '#606880',
      '--neon-cyan': '#8088a0',
      '--neon-green': '#707890',
      '--neon-amber': '#b8a06a',
      '--text-main': '#d0d0d8',
      '--text-muted': '#606878',
      '--hot-glow': '0 0 18px rgba(112, 120, 144, 0.20)',
      '--neon-magenta-rgb': '112, 120, 144',
      '--neon-purple-rgb': '96, 104, 128',
      '--neon-cyan-rgb': '128, 136, 160',
      '--panel-rgb-a': '16, 16, 20',
      '--panel-rgb-b': '8, 8, 10',
    },
    sunset: {
      name: 'Sunset',
      '--bg-dark': '#1a0d08',
      '--sidebar-bg': 'rgba(28, 14, 8, 0.92)',
      '--neon-magenta': '#e87b4a',
      '--neon-purple': '#d4576b',
      '--neon-cyan': '#e8a040',
      '--neon-green': '#d4b048',
      '--neon-amber': '#ffb347',
      '--text-main': '#fff0e0',
      '--text-muted': '#a08070',
      '--hot-glow': '0 0 22px rgba(232, 123, 74, 0.40)',
      '--neon-magenta-rgb': '232, 123, 74',
      '--neon-purple-rgb': '212, 87, 107',
      '--neon-cyan-rgb': '232, 160, 64',
      '--panel-rgb-a': '42, 21, 10',
      '--panel-rgb-b': '26, 13, 8',
    },
    ocean: {
      name: 'Ocean',
      '--bg-dark': '#031420',
      '--sidebar-bg': 'rgba(4, 18, 32, 0.92)',
      '--neon-magenta': '#2a9fc0',
      '--neon-purple': '#3878c8',
      '--neon-cyan': '#3ac8d8',
      '--neon-green': '#2ad878',
      '--neon-amber': '#ffc857',
      '--text-main': '#d8eef8',
      '--text-muted': '#5088a8',
      '--hot-glow': '0 0 22px rgba(42, 159, 192, 0.40)',
      '--neon-magenta-rgb': '42, 159, 192',
      '--neon-purple-rgb': '56, 120, 200',
      '--neon-cyan-rgb': '58, 200, 216',
      '--panel-rgb-a': '5, 24, 40',
      '--panel-rgb-b': '3, 20, 32',
    },
    terminal: {
      name: 'Terminal',
      '--bg-dark': '#000600',
      '--sidebar-bg': 'rgba(0, 8, 0, 0.92)',
      '--neon-magenta': '#33cc33',
      '--neon-purple': '#22aa22',
      '--neon-cyan': '#44dd44',
      '--neon-green': '#33cc33',
      '--neon-amber': '#b8ff4a',
      '--text-main': '#44dd44',
      '--text-muted': '#226622',
      '--hot-glow': '0 0 18px rgba(51, 204, 51, 0.35)',
      '--neon-magenta-rgb': '51, 204, 51',
      '--neon-purple-rgb': '34, 170, 34',
      '--neon-cyan-rgb': '68, 221, 68',
      '--panel-rgb-a': '0, 18, 0',
      '--panel-rgb-b': '0, 6, 0',
    },
    kitkat: {
      // KitKat — red wrapper + white chocolate. Inside-joke theme.
      name: 'KitKat',
      '--bg-dark': '#170508',
      '--sidebar-bg': 'rgba(32, 8, 12, 0.92)',
      '--neon-magenta': '#e4002b',
      '--neon-purple': '#9e1b32',
      '--neon-cyan': '#f5ede3',
      '--neon-green': '#e05c4a',
      '--neon-amber': '#ffd24a',
      '--text-main': '#ffffff',
      '--text-muted': '#a38383',
      '--hot-glow': '0 0 22px rgba(228, 0, 43, 0.40)',
      '--neon-magenta-rgb': '228, 0, 43',
      '--neon-purple-rgb': '158, 27, 50',
      '--neon-cyan-rgb': '245, 237, 227',
      '--panel-rgb-a': '42, 10, 14',
      '--panel-rgb-b': '26, 6, 9',
    },
    sakura: {
      // Sakura — cherry blossom pinks with orchid and cream highlights.
      name: 'Sakura',
      '--bg-dark': '#160710',
      '--sidebar-bg': 'rgba(34, 12, 26, 0.90)',
      '--neon-magenta': '#ff77b7',
      '--neon-purple': '#d76bff',
      '--neon-cyan': '#ffd1e8',
      '--neon-green': '#ff9ec4',
      '--neon-amber': '#ffd18a',
      '--text-main': '#fff4fa',
      '--text-muted': '#c48aa8',
      '--hot-glow': '0 0 22px rgba(255, 119, 183, 0.35)',
      '--neon-magenta-rgb': '255, 119, 183',
      '--neon-purple-rgb': '215, 107, 255',
      '--neon-cyan-rgb': '255, 209, 232',
      '--panel-rgb-a': '44, 14, 32',
      '--panel-rgb-b': '26, 8, 20',
    },
    aurora: {
      name: 'Aurora',
      '--bg-dark': '#040713',
      '--sidebar-bg': 'rgba(8, 14, 34, 0.90)',
      '--neon-magenta': '#ff4fd8',
      '--neon-purple': '#8a5cff',
      '--neon-cyan': '#3ff0e0',
      '--neon-green': '#7dffc4',
      '--neon-amber': '#ffd166',
      '--text-main': '#eef8ff',
      '--text-muted': '#7f96b8',
      '--hot-glow': '0 0 22px rgba(63, 240, 224, 0.35)',
      '--neon-magenta-rgb': '255, 79, 216',
      '--neon-purple-rgb': '138, 92, 255',
      '--neon-cyan-rgb': '63, 240, 224',
      '--panel-rgb-a': '10, 16, 36',
      '--panel-rgb-b': '5, 8, 20',
    },
  };

  // NOTE: background glows, rings, particles and the dashboard's neon rings no
  // longer need per-theme CSS fragments — their base rules in each page are now
  // written with color-mix()/rgba(var(--neon-*-rgb)) so they follow the CSS
  // variables automatically. Page-specific overrides (dashboard card, sidebar
  // SVG, pause panel…) are still supplied by each page via the pageCSS map.
  var SHARED_THEME_CSS = {};

  // Union of every CSS variable any theme defines — used to clear leftovers
  // when switching themes (set this theme's values, remove the rest).
  var THEME_VAR_UNION = {};
  Object.keys(RHYTHM_THEMES).forEach(function (k) {
    var t = RHYTHM_THEMES[k];
    Object.keys(t).forEach(function (v) {
      if (v !== 'name' && v !== 'swatches') THEME_VAR_UNION[v] = true;
    });
  });

  function getSavedTheme() {
    try {
      var s = getSavedSettings();
      return (s.theme && RHYTHM_THEMES[s.theme]) ? s.theme : 'neon';
    } catch (e) { return 'neon'; }
  }

  function applyTheme(themeKey, pageCSS, rootEl) {
    var theme = RHYTHM_THEMES[themeKey];
    if (!theme) return false;
    var root = rootEl || document.documentElement;
    var doc = root.ownerDocument || document;
    // 1. CSS variable overrides — set this theme's values, clear any the
    //    previous theme set but this one doesn't (no residue on switch).
    Object.keys(THEME_VAR_UNION).forEach(function (v) {
      if (theme[v] !== undefined) root.style.setProperty(v, theme[v]);
      else root.style.removeProperty(v);
    });
    // 2. Inject override CSS (shared fragments + the page's own fragments).
    var styleTag = doc.getElementById('themeOverrides');
    if (!styleTag) {
      styleTag = doc.createElement('style');
      styleTag.id = 'themeOverrides';
      doc.head.appendChild(styleTag);
    }
    styleTag.textContent = (SHARED_THEME_CSS[themeKey] || '') + ((pageCSS && pageCSS[themeKey]) || '');
    // Notify listeners (e.g. the menu visualizer, which rebuilds its color
    // sweep from the new theme's RGB variables).
    try { doc.dispatchEvent(new CustomEvent('rhythmthemeapplied', { detail: { theme: themeKey } })); } catch (e) {}
    return true;
  }

  function applySavedTheme(pageCSS, rootEl) {
    return applyTheme(getSavedTheme(), pageCSS, rootEl);
  }

  // --------------------------------------------------------------------------
  // SINGLE ACTIVE SESSION (liveness based)
  // --------------------------------------------------------------------------
  // A genuinely new login (new Supabase session id) is registered once; the
  // worker only revokes the previous instance if it was still heartbeating.
  // Every running instance then heartbeats every 30s and on focus. A stale
  // owner is silently reclaimed; a live owner answers 'conflict' and this
  // instance signs out locally (scope: local, never other devices).
  var SESSION_WORKER_URL = 'https://rhythm-game-api.rhythmminus.workers.dev';
  var SESSION_MARKER_PREFIX = 'rhythmMinus_lastRegisteredSession:';
  var SESSION_HEARTBEAT_MS = 30 * 1000;

  var sessionHeartbeatClient = null;
  var sessionHeartbeatTimer = null;
  var sessionHeartbeatPromise = null;
  var sessionHeartbeatInFlight = null;
  var sessionConflictHandled = false;

  function sessionIdFromJwt(token) {
    try {
      var part = String(token || '').split('.')[1];
      if (!part) return null;
      part = part.replace(/-/g, '+').replace(/_/g, '/');
      while (part.length % 4) part += '=';
      var payload = JSON.parse(atob(part));
      return payload.session_id || payload.sid || null;
    } catch (e) { return null; }
  }

  function readSessionIdentity(supabaseClient) {
    if (!supabaseClient || !supabaseClient.auth || !supabaseClient.auth.getSession) {
      return Promise.resolve(null);
    }
    return supabaseClient.auth.getSession().then(function (result) {
      var session = result && result.data && result.data.session;
      if (!session || !session.access_token || !session.user) return null;
      var sid = sessionIdFromJwt(session.access_token);
      if (!sid) return null;
      return { sid: sid, userId: session.user.id, accessToken: session.access_token };
    }).catch(function () { return null; });
  }

  function postSessionEndpoint(path, accessToken) {
    return fetch(SESSION_WORKER_URL + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + accessToken
      },
      body: JSON.stringify({})
    });
  }

  function rememberSession(userId, sid) {
    try { localStorage.setItem(SESSION_MARKER_PREFIX + userId, sid); } catch (e) {}
  }

  // A genuinely new login is the only thing that may revoke other sessions.
  // Kept separate from the heartbeat so registration always finishes first.
  function registerActiveSession(supabaseClient) {
    return readSessionIdentity(supabaseClient).then(function (identity) {
      if (!identity) return false;
      var key = SESSION_MARKER_PREFIX + identity.userId;
      var last = null;
      try { last = localStorage.getItem(key); } catch (e) {}
      if (last === identity.sid) return false; // reload / refresh / another tab
      return postSessionEndpoint('/api/session/register', identity.accessToken)
        .then(function (res) {
          if (!res.ok) return false;
          rememberSession(identity.userId, identity.sid);
          return true;
        }).catch(function () { return false; });
    }).catch(function () { return false; });
  }

  function stopSessionHeartbeat() {
    if (sessionHeartbeatTimer) {
      clearInterval(sessionHeartbeatTimer);
      sessionHeartbeatTimer = null;
    }
    sessionHeartbeatClient = null;
    sessionHeartbeatPromise = null;
  }

  function handleSessionConflict(supabaseClient) {
    if (sessionConflictHandled) return;
    sessionConflictHandled = true;
    stopSessionHeartbeat();
    try {
      window.dispatchEvent(new CustomEvent('rhythmsessionconflict'));
    } catch (e) {}
    try {
      // Local only: a conflict here must never log out other devices.
      Promise.resolve(supabaseClient.auth.signOut({ scope: 'local' }))
        .catch(function () {});
    } catch (e) {}
  }

  function sendSessionHeartbeat(supabaseClient) {
    if (sessionHeartbeatInFlight) return sessionHeartbeatInFlight;
    sessionHeartbeatInFlight = readSessionIdentity(supabaseClient).then(function (identity) {
      if (!identity) { stopSessionHeartbeat(); return false; }
      return postSessionEndpoint('/api/session/heartbeat', identity.accessToken)
        .then(function (res) {
          if (res.status === 401) {
            handleSessionConflict(supabaseClient); // token was revoked elsewhere
            return false;
          }
          if (!res.ok) return false;
          return res.json().catch(function () { return {}; }).then(function (body) {
            if (body && body.conflict === true) {
              handleSessionConflict(supabaseClient);
              return false;
            }
            // Success also means we own (or just reclaimed) the session.
            rememberSession(identity.userId, identity.sid);
            return true;
          });
        });
    }).catch(function () {
      // Network hiccup: keep the session, retry on the next tick/focus.
      return false;
    }).then(function (result) {
      sessionHeartbeatInFlight = null;
      return result;
    });
    return sessionHeartbeatInFlight;
  }

  // Idempotent per Supabase client. Call with the client on every page that
  // can be logged in; registration + first heartbeat run before the interval.
  function startSessionHeartbeat(supabaseClient) {
    if (!supabaseClient || !supabaseClient.auth) return Promise.resolve(false);
    if (sessionHeartbeatClient === supabaseClient && sessionHeartbeatPromise) {
      return sessionHeartbeatPromise;
    }
    if (sessionHeartbeatClient && sessionHeartbeatClient !== supabaseClient) {
      stopSessionHeartbeat();
    }
    sessionConflictHandled = false;
    sessionHeartbeatClient = supabaseClient;
    var client = supabaseClient;
    sessionHeartbeatPromise = readSessionIdentity(client).then(function (identity) {
      if (!identity) { stopSessionHeartbeat(); return false; }
      return registerActiveSession(client).then(function () {
        return readSessionIdentity(client);
      }).then(function (current) {
        if (!current || sessionHeartbeatClient !== client) return false;
        if (!sessionHeartbeatTimer) {
          sessionHeartbeatTimer = setInterval(function () {
            if (sessionHeartbeatClient) sendSessionHeartbeat(sessionHeartbeatClient);
          }, SESSION_HEARTBEAT_MS);
        }
        return sendSessionHeartbeat(client);
      });
    }).catch(function () { return false; });
    return sessionHeartbeatPromise;
  }

  function onHeartbeatWake() {
    if (!sessionHeartbeatClient) return;
    if (document.visibilityState && document.visibilityState !== 'visible') return;
    sendSessionHeartbeat(sessionHeartbeatClient);
  }
  try {
    document.addEventListener('visibilitychange', onHeartbeatWake);
    window.addEventListener('focus', onHeartbeatWake);
  } catch (e) {}

  // =========================================================================
  // DRAFT VERIFICATION STATE — persisted alongside published state in the
  // editor's localStorage draft map. A draft is "verified" when the current
  // chart (and, when known, the song) still match the exact version that
  // passed gameplay verification. Unsaved edits that are undone automatically
  // become verified again because the signature is compared live, not stored
  // as a one-way flag. Saving a changed chart keeps the historical verified
  // signature, but the live comparison correctly reports it as unverified
  // until the chart is changed back or verified again.
  // =========================================================================
  var DRAFTS_STORAGE_KEY = 'rhythmMinus_chartDrafts';

  function draftStorageKey() {
    return getStorageKey(DRAFTS_STORAGE_KEY);
  }

  function chartContentSignature(chart) {
    try { return JSON.stringify(chart); } catch (e) { return ''; }
  }

  function loadChartDrafts() {
    try {
      var raw = safeLocalGet(draftStorageKey());
      var parsed = raw ? JSON.parse(raw) : null;
      return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function saveChartDrafts(drafts) {
    try {
      return safeLocalSet(draftStorageKey(), JSON.stringify(drafts));
    } catch (e) {
      return false;
    }
  }

  function audioMatchesVerified(draft, audioInfo, prefix) {
    if (!draft || !audioInfo) return true;
    var savedName = draft[(prefix || 'verified') + 'AudioName'];
    var savedSize = draft[(prefix || 'verified') + 'AudioSize'];
    if (audioInfo.name && savedName && String(audioInfo.name) !== String(savedName)) return false;
    if (Number.isFinite(audioInfo.size) && Number.isFinite(savedSize) && audioInfo.size !== savedSize) return false;
    return true;
  }

  function draftVerificationState(draft, chart, audioInfo) {
    var signature = chartContentSignature(chart);
    var hasVerifiedVersion = !!(draft && draft.verifiedAt && draft.verifiedChartSignature);
    var chartMatches = hasVerifiedVersion && draft.verifiedChartSignature === signature;
    var audioMatches = hasVerifiedVersion && audioMatchesVerified(draft, audioInfo);
    var verified = hasVerifiedVersion && chartMatches && audioMatches;
    var published = !!(draft && draft.publishedAt && draft.publishedChartSignature === signature);
    return {
      verified: verified,
      published: published,
      verifiedNotUploaded: verified && !published,
      changedSinceVerification: hasVerifiedVersion && (!chartMatches || !audioMatches),
      verifiedAt: hasVerifiedVersion ? draft.verifiedAt : null
    };
  }

  function markChartDraftVerified(draftId, chart, audioInfo) {
    if (!draftId) return false;
    var drafts = loadChartDrafts();
    var draft = drafts[draftId];
    if (!draft) return false;
    draft.verifiedAt = new Date().toISOString();
    draft.verifiedChartSignature = chartContentSignature(chart);
    if (Array.isArray(chart)) draft.chart = chart;
    if (audioInfo && audioInfo.name) draft.verifiedAudioName = String(audioInfo.name);
    if (audioInfo && audioInfo.type) draft.verifiedAudioType = String(audioInfo.type);
    if (audioInfo && Number.isFinite(audioInfo.size)) draft.verifiedAudioSize = audioInfo.size;
    return saveChartDrafts(drafts);
  }

  // =========================================================================
  // THUMBNAIL COMPRESSION — shrink uploaded cover art before it is sent to
  // Gemini for moderation and then uploaded to Storage. This keeps the scan
  // fast and avoids spending Storage on huge 4000px images. If the browser
  // cannot decode the image (HEIC, some AVIF builds), the original is returned
  // untouched so compression never blocks a chart upload.
  // =========================================================================
  var THUMBNAIL_MAX_DIMENSION = 960;
  var THUMBNAIL_TARGET_BYTES = 600 * 1024;
  var THUMBNAIL_SKIP_BYTES = 250 * 1024;

  function dataUrlByteLength(dataUrl) {
    var comma = String(dataUrl || '').indexOf(',');
    if (comma < 0) return 0;
    var base64 = String(dataUrl).slice(comma + 1);
    return Math.floor(base64.length * 3 / 4);
  }

  function dataUrlToFile(dataUrl, fallbackName) {
    var comma = dataUrl.indexOf(',');
    var header = dataUrl.slice(0, comma);
    var base64 = dataUrl.slice(comma + 1);
    var mime = /data:([^;]+);base64/.exec(header);
    mime = mime ? mime[1] : 'image/jpeg';
    var binary = atob(base64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    var ext = mime === 'image/webp' ? 'webp' : 'jpg';
    var baseName = String(fallbackName || 'thumbnail').replace(/\.[^.]+$/, '');
    return new File([bytes], baseName + '_small.' + ext, { type: mime });
  }

  function loadImageForCompression(file) {
    if (typeof createImageBitmap === 'function') {
      return createImageBitmap(file).then(function (bitmap) {
        return {
          source: bitmap,
          width: bitmap.width || bitmap.naturalWidth,
          height: bitmap.height || bitmap.naturalHeight,
          close: function () { if (bitmap && bitmap.close) bitmap.close(); }
        };
      });
    }
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(url);
        resolve({
          source: img,
          width: img.naturalWidth,
          height: img.naturalHeight,
          close: function () {}
        });
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('Could not decode image'));
      };
      img.src = url;
    });
  }

  async function compressImageFileForUpload(file) {
    if (!file || typeof file.type !== 'string' || file.type.indexOf('image/') !== 0) {
      return { file: file, dataUrl: null, compressed: false };
    }
    // Keep animated GIFs intact; canvas compression would flatten them.
    if (file.type === 'image/gif' || file.size <= THUMBNAIL_SKIP_BYTES) {
      return { file: file, dataUrl: null, compressed: false };
    }

    var image = null;
    try {
      image = await loadImageForCompression(file);
      var longestSide = Math.max(image.width || 0, image.height || 0);
      if (!longestSide) return { file: file, dataUrl: null, compressed: false };

      var scale = Math.min(1, THUMBNAIL_MAX_DIMENSION / longestSide);
      var canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round((image.width || 1) * scale));
      canvas.height = Math.max(1, Math.round((image.height || 1) * scale));
      var ctx = canvas.getContext('2d');
      if (!ctx) return { file: file, dataUrl: null, compressed: false };
      ctx.drawImage(image.source, 0, 0, canvas.width, canvas.height);
      image.close();
      image = null;

      var chosen = null;
      var qualities = [0.82, 0.68, 0.52];
      for (var i = 0; i < qualities.length; i++) {
        var webp = canvas.toDataURL('image/webp', qualities[i]);
        if (webp.indexOf('data:image/webp') !== 0) break;
        chosen = webp;
        if (dataUrlByteLength(webp) <= THUMBNAIL_TARGET_BYTES) break;
      }
      if (!chosen) chosen = canvas.toDataURL('image/jpeg', 0.8);

      var compressedFile = dataUrlToFile(chosen, file.name);
      if (compressedFile.size >= file.size && scale === 1) {
        return { file: file, dataUrl: null, compressed: false };
      }
      return { file: compressedFile, dataUrl: chosen, compressed: true };
    } catch (e) {
      return { file: file, dataUrl: null, compressed: false };
    } finally {
      if (image && image.close) image.close();
    }
  }

  // =========================================================================
  // MEDIA HOTKEY GUARD
  // =========================================================================
  // The app itself has no Z/X (or other single-letter) media shortcuts. Browser
  // extensions and some browser builds do: Z/X are commonly rewind/forward or
  // speed controls, which seek or restart whichever <audio> element is playing.
  // That breaks both gameplay music and the song-select preview.
  //
  // A single window-level capture listener is installed as early as possible
  // (shared.js loads in <head>) and blocks those keys before page/extension
  // listeners can act on them, but only while app-owned music is playing. Pages
  // opt in with registerMediaHotkeyGuard() and can allow keys they use
  // themselves (lane keys, undo, rebinding, etc.).
  var MEDIA_HOTKEY_KEYS = {
    z: 1, x: 1, j: 1, k: 1, l: 1, m: 1, c: 1, n: 1, p: 1, r: 1, v: 1, b: 1,
    ',': 1, '.': 1, '[': 1, ']': 1,
    '0': 1, '1': 1, '2': 1, '3': 1, '4': 1,
    '5': 1, '6': 1, '7': 1, '8': 1, '9': 1,
    Home: 1, End: 1,
    MediaTrackNext: 1, MediaTrackPrevious: 1, MediaPlayPause: 1, MediaStop: 1,
    MediaRewind: 1, MediaFastForward: 1,
    VolumeUp: 1, VolumeDown: 1, VolumeMute: 1
  };

  var mediaHotkeyGuards = [];

  function isEditableTarget(target) {
    if (!target || target.nodeType !== 1) return false;
    var tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' ||
      target.isContentEditable === true;
  }

  function onMediaHotkey(e) {
    var key = typeof e.key === 'string' ? e.key : '';
    var lower = key.toLowerCase();
    if (!MEDIA_HOTKEY_KEYS[key] && !MEDIA_HOTKEY_KEYS[lower]) return;
    // Never swallow browser/system chords (Ctrl+Z undo, Ctrl+R reload, ...).
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // Typing in a field must always keep its letters.
    if (isEditableTarget(e.target)) return;

    for (var i = 0; i < mediaHotkeyGuards.length; i++) {
      var guard = mediaHotkeyGuards[i];
      if (!guard.isActive()) continue;
      if (guard.isAllowed(e, lower)) continue;
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
  }

  ['keydown', 'keyup', 'keypress'].forEach(function (type) {
    window.addEventListener(type, onMediaHotkey, true);
  });

  function registerMediaHotkeyGuard(options) {
    var guard = {
      isActive: (options && options.isActive) || function () { return false; },
      isAllowed: (options && options.isAllowed) || function () { return false; }
    };
    mediaHotkeyGuards.push(guard);
    return {
      disable: function () {
        var idx = mediaHotkeyGuards.indexOf(guard);
        if (idx !== -1) mediaHotkeyGuards.splice(idx, 1);
      }
    };
  }

  // A media element with no controls should never take keyboard focus. Some
  // browsers still try to focus it when play() runs, which exposes native
  // media keys; keep it out of the tab order and blur it if it gets focus.
  function keepAudioFocusFree(audio) {
    if (!audio) return;
    try { audio.setAttribute('tabindex', '-1'); } catch (e) {}
    if (audio.__rhythmFocusGuard) return;
    audio.__rhythmFocusGuard = true;
    function blur() { try { audio.blur(); } catch (e) {} }
    audio.addEventListener('focus', blur);
    audio.addEventListener('play', blur);
  }

  // =========================================================================
  // APP AUDIO LIFECYCLE
  // =========================================================================
  // Mobile browsers expose active <audio> playback to the OS (Android media
  // notification, iOS Dynamic Island / Now Playing). We cannot disable that
  // entirely from a web page, but we can make sure app audio never continues
  // after the page is hidden, locked, frozen or closed. Pages can also register
  // a callback so gameplay uses its real pause function instead of only
  // stopping the media element.
  var registeredAppMediaElements = new Set();
  var autoTrackedMediaElements = new Set();
  var backgroundPauseHandlers = [];

  function registerAppMediaElement(audio) {
    if (!audio || typeof audio.pause !== 'function') return function () {};
    registeredAppMediaElements.add(audio);
    return function () { registeredAppMediaElements.delete(audio); };
  }

  // Non-bubbling `play` events are still visible during the capture phase, so
  // dynamically created report-audio elements are covered without extra wiring.
  document.addEventListener('play', function (e) {
    var t = e.target;
    if (t && typeof t.pause === 'function' && /^(AUDIO|VIDEO)$/.test(t.tagName || '')) {
      autoTrackedMediaElements.add(t);
    }
  }, true);

  function clearMediaSessionState() {
    try {
      if (typeof navigator === 'undefined' || !navigator.mediaSession) return;
      var actions = [
        'play', 'pause', 'previoustrack', 'nexttrack', 'stop',
        'seekbackward', 'seekforward', 'seekto', 'skipad'
      ];
      for (var i = 0; i < actions.length; i++) {
        try { navigator.mediaSession.setActionHandler(actions[i], null); } catch (e) {}
      }
      try { navigator.mediaSession.metadata = null; } catch (e) {}
      try { navigator.mediaSession.playbackState = 'none'; } catch (e) {}
    } catch (e) {}
  }

  function pauseAllAppMedia(reason) {
    [registeredAppMediaElements, autoTrackedMediaElements].forEach(function (set) {
      set.forEach(function (audio) {
        try { if (!audio.paused) audio.pause(); } catch (e) {}
        // Auto-tracked elements can come from re-rendered admin report rows.
        // Drop ones that are no longer in the document so the Set cannot grow
        // forever across report refreshes.
        if (set === autoTrackedMediaElements && audio.isConnected === false) {
          set.delete(audio);
        }
      });
    });
    clearMediaSessionState();
  }

  function registerBackgroundPauseHandler(fn) {
    if (typeof fn !== 'function') return function () {};
    backgroundPauseHandlers.push(fn);
    return function () {
      var i = backgroundPauseHandlers.indexOf(fn);
      if (i !== -1) backgroundPauseHandlers.splice(i, 1);
    };
  }

  function handleBackgroundPause(reason) {
    for (var i = 0; i < backgroundPauseHandlers.length; i++) {
      try { backgroundPauseHandlers[i](reason); } catch (e) {}
    }
    pauseAllAppMedia(reason);
  }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) handleBackgroundPause('hidden');
  });
  window.addEventListener('pagehide', function () { handleBackgroundPause('pagehide'); });
  window.addEventListener('freeze', function () { handleBackgroundPause('freeze'); });

  // Defense in depth: if a hotkey still reaches the media element, undo the
  // foreign seek (and any speed change) so the song never jumps or restarts.
  // Pages wrap their own currentTime writes with seekTo() so those are allowed.
  function guardAudioSeeks(audio, options) {
    if (!audio) {
      return {
        seekTo: function () {},
        setSource: function () {},
        clearSource: function () {}
      };
    }
    options = options || {};
    var ownSeekUntil = 0;
    var ownSourceUntil = 0;
    var lastWarnAt = -Infinity;
    var restoringSource = false;
    var wasPlaying = false;

    function normalizedSrc(value) {
      if (!value) return '';
      try { return new URL(value, window.location.href).href; } catch (e) { return String(value); }
    }

    function expectedSrc() {
      if (typeof options.getExpectedSrc !== 'function') {
        return normalizedSrc(audio.dataset && audio.dataset.rhythmExpectedSrc);
      }
      return normalizedSrc(options.getExpectedSrc());
    }

    function warn(message) {
      var now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      if (now - lastWarnAt > 1000) {
        console.warn(message);
        lastWarnAt = now;
      }
    }

    function seekTo(seconds) {
      ownSeekUntil = Date.now() + 250;
      try { audio.currentTime = seconds; } catch (e) {}
    }

    // Mark the write as ours so loadstart/seeking handlers do not fight it.
    function setSource(src) {
      ownSourceUntil = Date.now() + 500;
      ownSeekUntil = ownSourceUntil;
      try { if (audio.dataset) audio.dataset.rhythmExpectedSrc = src || ''; } catch (e) {}
      try { audio.src = src || ''; } catch (e) {}
    }

    function clearSource() {
      setSource('');
      try { audio.removeAttribute('src'); audio.load(); } catch (e) {}
    }

    // Last line of defence: if a browser/extension shortcut changed the track
    // before the key blocker saw it, put the original source back.
    function restoreSource() {
      if (restoringSource) return false;
      var want = expectedSrc();
      if (!want || want === normalizedSrc(audio.src)) return false;
      restoringSource = true;
      warn('[audio] external track change detected - restoring source');
      try {
        audio.pause();
        setSource(want);
        audio.load();
        if (wasPlaying) {
          var playPromise = audio.play();
          if (playPromise && playPromise.catch) playPromise.catch(function () {});
        }
      } catch (e) {}
      restoringSource = false;
      return true;
    }

    function pinRate() {
      try { audio.defaultPlaybackRate = 1; } catch (e) {}
      try { if (audio.playbackRate !== 1) audio.playbackRate = 1; } catch (e) {}
      for (var i = 0; i < RATE_PIN_PROPS.length; i++) {
        try { if (RATE_PIN_PROPS[i] in audio) audio[RATE_PIN_PROPS[i]] = true; } catch (e) {}
      }
    }
    var RATE_PIN_PROPS = ['preservesPitch', 'mozPreservesPitch', 'webkitPreservesPitch'];

    audio.addEventListener('play', function () {
      wasPlaying = true;
      if (restoreSource()) return;
      pinRate();
    }, true);

    audio.addEventListener('pause', function () {
      if (!restoringSource) wasPlaying = false;
    }, true);

    audio.addEventListener('loadstart', function () {
      if (Date.now() < ownSourceUntil) return;
      restoreSource();
    }, true);

    audio.addEventListener('seeking', function () {
      if (Date.now() < ownSeekUntil) return;
      if (restoreSource()) return;
      if (typeof options.getExpectedTime !== 'function') return;
      var expected = options.getExpectedTime();
      if (typeof expected !== 'number' || !isFinite(expected) || expected < 0) return;
      if (Math.abs(audio.currentTime - expected) <= 0.35) return;
      warn('[audio] external seek detected - restoring playback position');
      seekTo(expected);
    }, true);

    if (options.pinRate !== false) {
      audio.addEventListener('ratechange', pinRate, true);
      pinRate();
    }

    return {
      seekTo: seekTo,
      setSource: setSource,
      clearSource: clearSource
    };
  }

  // Hex SHA-256 for the chart-upload approval handshake. Returns null when the
  // browser cannot provide SubtleCrypto; the worker rejects the upload if the
  // hash is missing or invalid, so a null result makes publishing fail.
  async function sha256HexBlob(blob) {
    try {
      if (!blob || !window.crypto || !window.crypto.subtle) return null;
      var buffer = await blob.arrayBuffer();
      var digest = await window.crypto.subtle.digest('SHA-256', buffer);
      var bytes = new Uint8Array(digest);
      var hex = '';
      for (var i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, '0');
      return hex;
    } catch (e) {
      return null;
    }
  }

  return {
    transitionTo: transitionTo,
    sha256HexBlob: sha256HexBlob,
    getStorageBucketId: getStorageBucketId,
    setStorageAccount: setStorageAccount,
    getStorageKey: getStorageKey,
    getSavedSettings: getSavedSettings,
    saveSettingsObject: saveSettingsObject,
    maybeOfferLegacyImport: maybeOfferLegacyImport,
    importLegacyLocalData: importLegacyLocalData,
    audioStorageKey: audioStorageKey,
    saveAudioBlob: saveAudioBlob,
    loadAudioBlob: loadAudioBlob,
    copyLegacyAudioToBucket: copyLegacyAudioToBucket,
    registerMediaHotkeyGuard: registerMediaHotkeyGuard,
    keepAudioFocusFree: keepAudioFocusFree,
    registerAppMediaElement: registerAppMediaElement,
    pauseAllAppMedia: pauseAllAppMedia,
    clearMediaSessionState: clearMediaSessionState,
    registerBackgroundPauseHandler: registerBackgroundPauseHandler,
    guardAudioSeeks: guardAudioSeeks,
    calculateChartDifficulty: calculateChartDifficulty,
    difficultyColor: difficultyColor,
    difficultyLabel: difficultyLabel,
    difficultyBadge: difficultyBadge,
    chartContentSignature: chartContentSignature,
    loadChartDrafts: loadChartDrafts,
    saveChartDrafts: saveChartDrafts,
    draftVerificationState: draftVerificationState,
    markChartDraftVerified: markChartDraftVerified,
    compressImageFileForUpload: compressImageFileForUpload,
    RHYTHM_THEMES: RHYTHM_THEMES,
    getSavedTheme: getSavedTheme,
    applyTheme: applyTheme,
    applySavedTheme: applySavedTheme,
    registerActiveSession: registerActiveSession,
    startSessionHeartbeat: startSessionHeartbeat,
    stopSessionHeartbeat: stopSessionHeartbeat
  };
})();
