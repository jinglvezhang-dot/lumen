(function () {
  'use strict';

  var IDLE_PALETTE = ['#6658ff', '#2b63d8', '#159d9f'];
  var FALLBACK_PALETTES = [
    ['#ff7657', '#c7478c', '#7658ff'],
    ['#4b8dff', '#29bfc4', '#6559ff'],
    ['#b170ff', '#dc4f9f', '#5367ff'],
    ['#98c74b', '#2bb57a', '#269b9c'],
    ['#ff7b9b', '#a968ff', '#ff9862'],
    ['#ffae49', '#ff6758', '#d44986'],
    ['#59d3e6', '#4788ef', '#9688ff'],
    ['#dc5959', '#a252e6', '#ff875a'],
    ['#c2a17b', '#a9764d', '#8d6a5a']
  ];
  var APP_COLORS = {
    Spotify: '#1ed760',
    'Apple Music': '#fa2d48',
    '网易云音乐': '#ff3a3a',
    'QQ音乐': '#31c27c',
    'Microsoft Edge': '#4aa8ff',
    'Google Chrome': '#4aa8ff',
    Firefox: '#ff7a1a',
    iTunes: '#fa5c8a',
    '媒体播放器': '#7c8cff'
  };
  var CJK_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/;
  var WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

  var el = {
    app: document.getElementById('app'),
    boot: document.getElementById('boot'),
    playView: document.getElementById('playView'),
    idleView: document.getElementById('idleView'),
    clockTime: document.getElementById('clockTime'),
    clockDate: document.getElementById('clockDate'),
    artFrame: document.getElementById('artFrame'),
    cover: document.getElementById('cover'),
    coverPlaceholder: document.getElementById('coverPlaceholder'),
    coverInitial: document.getElementById('coverInitial'),
    artA: document.getElementById('artA'),
    artB: document.getElementById('artB'),
    bgA: document.getElementById('bgA'),
    bgB: document.getElementById('bgB'),
    eyebrowText: document.getElementById('eyebrowText'),
    trackTitle: document.getElementById('trackTitle'),
    trackArtist: document.getElementById('trackArtist'),
    trackApp: document.getElementById('trackApp'),
    trackAlbum: document.getElementById('trackAlbum'),
    sourceDot: document.getElementById('sourceDot'),
    timelineBlock: document.getElementById('timelineBlock'),
    timeline: document.getElementById('timeline'),
    timelineFill: document.getElementById('timelineFill'),
    timelineThumb: document.getElementById('timelineThumb'),
    timeCurrent: document.getElementById('timeCurrent'),
    timeTotal: document.getElementById('timeTotal'),
    btnPrev: document.getElementById('btnPrev'),
    btnPlay: document.getElementById('btnPlay'),
    btnNext: document.getElementById('btnNext'),
    btnFullscreen: document.getElementById('btnFullscreen'),
    btnQuit: document.getElementById('btnQuit'),
    toast: document.getElementById('toast'),
    railRight: document.getElementById('railRight'),
    footNow: document.getElementById('footNow')
  };

  var artLayers = [el.artA, el.artB];
  var bgLayers = [el.bgA, el.bgB];
  var lumen = null;

  var serverState = null;
  var covers = new Map();
  var paletteCache = new Map();
  var paletteSeq = 0;
  var paletteKey = null;

  var booted = false;
  var bootTimer = null;
  var cursorTimer = null;
  var toastTimer = null;

  var coverFront = 1;
  var coverToken = 0;
  var currentArtUrl = null;
  var coverHideTimer = null;

  var bgFront = 1;
  var bgToken = 0;
  var currentBgUrl = null;

  var pendingPlay = null;
  var pendingPlayTimer = null;
  var pendingSeq = 0;

  var seekOverride = null;
  var seekTimer = null;
  var seekSeq = 0;

  var dragging = false;
  var dragPointerId = null;
  var dragRatio = 0;

  var lastPercent = null;
  var lastCurrentText = null;
  var lastTotalText = null;
  var lastAriaValue = null;

  var tiltRaf = 0;
  var pointerNX = 0;
  var pointerNY = 0;

  var sampleCanvas = null;
  var sampleContext = null;

  var reduceMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

  /* ------------------------------------------------------------------------ */
  /* Small helpers                                                            */
  /* ------------------------------------------------------------------------ */

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function canAnimate() {
    return !reduceMotionQuery.matches;
  }

  function isActive(state) {
    return Boolean(state && state.source !== 'none' && state.title);
  }

  function isCjkText(text) {
    return CJK_RE.test(String(text || ''));
  }

  function pickInitial(title) {
    var chars = Array.from(String(title || '').trim());
    for (var i = 0; i < chars.length; i += 1) {
      if (/[\p{L}\p{N}]/u.test(chars[i])) return chars[i].toUpperCase().charAt(0);
    }
    return chars.length ? chars[0] : '♪';
  }

  function contentUnits(text) {
    var units = 0;
    var chars = Array.from(String(text || ''));
    for (var i = 0; i < chars.length; i += 1) {
      var ch = chars[i];
      if (CJK_RE.test(ch)) units += 1;
      else if (ch === ' ') units += 0.28;
      else if (/[A-Z]/.test(ch)) units += 0.66;
      else if (/[a-z0-9]/.test(ch)) units += 0.5;
      else units += 0.34;
    }
    return units;
  }

  function formatTime(ms) {
    var total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    var hours = Math.floor(total / 3600);
    var minutes = Math.floor((total % 3600) / 60);
    var seconds = total % 60;
    if (hours > 0) return hours + ':' + String(minutes).padStart(2, '0') + ':' + String(seconds).padStart(2, '0');
    return minutes + ':' + String(seconds).padStart(2, '0');
  }

  function updateClock() {
    var now = new Date();
    el.clockTime.textContent = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
    el.clockDate.textContent = now.getMonth() + 1 + '月' + now.getDate() + '日 · ' + WEEKDAYS[now.getDay()];
  }

  function showToast(message, duration) {
    if (!message) return;
    el.toast.textContent = message;
    el.toast.classList.add('is-visible');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.toast.classList.remove('is-visible');
      toastTimer = null;
    }, duration || 2600);
  }

  function animateViewIn(view) {
    if (!view || !canAnimate()) return;
    try {
      view.animate(
        [
          { opacity: 0, transform: 'translate3d(0, 18px, 0)' },
          { opacity: 1, transform: 'translate3d(0, 0, 0)' }
        ],
        { duration: 720, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
      );
    } catch (error) {
      /* animation is a nicety */
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Palette                                                                  */
  /* ------------------------------------------------------------------------ */

  function hashString(text) {
    var hash = 2166136261;
    var value = String(text || '');
    for (var i = 0; i < value.length; i += 1) {
      hash ^= value.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return Math.abs(hash);
  }

  function getFallbackPalette(seed) {
    return FALLBACK_PALETTES[hashString(seed) % FALLBACK_PALETTES.length];
  }

  function applyPalette(colors, key) {
    if (!colors || colors.length < 3) return;
    if (key && key === paletteKey) return;
    if (key) paletteKey = key;
    var root = document.documentElement.style;
    root.setProperty('--c1', colors[0]);
    root.setProperty('--c2', colors[1]);
    root.setProperty('--c3', colors[2]);
  }

  function rgbToHsl(r, g, b) {
    r /= 255;
    g /= 255;
    b /= 255;
    var max = Math.max(r, g, b);
    var min = Math.min(r, g, b);
    var h = 0;
    var s = 0;
    var l = (max + min) / 2;
    if (max !== min) {
      var d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
    }
    return [h, s, l];
  }

  function hueDistance(a, b) {
    var d = Math.abs(a - b) % 360;
    return Math.min(d, 360 - d);
  }

  function hslColor(h, s, l) {
    return 'hsl(' + Math.round((h + 360) % 360) + ' ' + Math.round(s * 100) + '% ' + Math.round(l * 100) + '%)';
  }

  function extractPaletteFromImage(image) {
    if (!sampleCanvas) {
      sampleCanvas = document.createElement('canvas');
      sampleCanvas.width = 48;
      sampleCanvas.height = 48;
      sampleContext = sampleCanvas.getContext('2d', { willReadFrequently: true });
    }
    if (!sampleContext) return null;
    sampleContext.clearRect(0, 0, 48, 48);
    try {
      sampleContext.drawImage(image, 0, 0, 48, 48);
    } catch (error) {
      return null;
    }
    var data;
    try {
      data = sampleContext.getImageData(0, 0, 48, 48).data;
    } catch (error) {
      return null;
    }

    var buckets = new Map();
    for (var i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 200) continue;
      var r = data[i];
      var g = data[i + 1];
      var b = data[i + 2];
      var hsl = rgbToHsl(r, g, b);
      if (hsl[2] < 0.05 || hsl[2] > 0.94) continue;
      if (hsl[1] < 0.07) continue;
      var key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      var bucket = buckets.get(key);
      if (!bucket) {
        bucket = { weight: 0, r: 0, g: 0, b: 0 };
        buckets.set(key, bucket);
      }
      var weight = 0.35 + hsl[1] * 1.35;
      bucket.weight += weight;
      bucket.r += r * weight;
      bucket.g += g * weight;
      bucket.b += b * weight;
    }
    if (!buckets.size) return null;

    var list = [];
    buckets.forEach(function (bucket) {
      if (bucket.weight <= 0) return;
      var rr = bucket.r / bucket.weight;
      var gg = bucket.g / bucket.weight;
      var bb = bucket.b / bucket.weight;
      var colorHsl = rgbToHsl(rr, gg, bb);
      list.push({ h: colorHsl[0], s: colorHsl[1], l: colorHsl[2], weight: bucket.weight });
    });
    list.sort(function (a, b) {
      return b.weight - a.weight;
    });

    var chosen = [];
    for (var j = 0; j < list.length && chosen.length < 3; j += 1) {
      var color = list[j];
      if (color.s < 0.16 || color.l < 0.1 || color.l > 0.9) continue;
      var distinct = chosen.every(function (existing) {
        return hueDistance(existing.h, color.h) >= 34;
      });
      if (!distinct) continue;
      chosen.push(color);
    }
    if (!chosen.length) return null;

    var primary = chosen[0];
    if (chosen.length < 2) {
      chosen.push({ h: primary.h + 42, s: primary.s, l: primary.l });
    }
    if (chosen.length < 3) {
      chosen.push({ h: primary.h - 46, s: primary.s, l: Math.min(0.68, primary.l + 0.05) });
    }

    return chosen.slice(0, 3).map(function (item) {
      var saturation = clamp(item.s * 1.08 + 0.17, 0.43, 0.9);
      var lightness = clamp(item.l, 0.44, 0.61);
      return hslColor(item.h, saturation, lightness);
    });
  }

  function preloadImage(src) {
    return new Promise(function (resolve, reject) {
      var image = new Image();
      image.onload = function () {
        if (typeof image.decode === 'function') {
          image
            .decode()
            .then(function () {
              resolve(image);
            })
            .catch(function () {
              resolve(image);
            });
        } else {
          resolve(image);
        }
      };
      image.onerror = function () {
        reject(new Error('image load failed'));
      };
      image.src = src;
    });
  }

  function getCoverPalette(dataUrl, seed) {
    if (paletteCache.has(dataUrl)) return Promise.resolve(paletteCache.get(dataUrl));
    return preloadImage(dataUrl)
      .then(function (image) {
        var colors = extractPaletteFromImage(image) || getFallbackPalette(seed);
        paletteCache.set(dataUrl, colors);
        while (paletteCache.size > 24) {
          paletteCache.delete(paletteCache.keys().next().value);
        }
        return colors;
      })
      .catch(function () {
        return getFallbackPalette(seed);
      });
  }

  function requestCoverPalette(key, dataUrl) {
    var seq = ++paletteSeq;
    getCoverPalette(dataUrl, key).then(function (colors) {
      if (seq !== paletteSeq) return;
      if (!serverState || serverState.key !== key || !isActive(serverState)) return;
      applyPalette(colors, key + ':cover');
    });
  }

  /* ------------------------------------------------------------------------ */
  /* Artwork + background                                                     */
  /* ------------------------------------------------------------------------ */

  function hideCoverImages() {
    coverToken += 1;
    if (coverHideTimer) {
      clearTimeout(coverHideTimer);
      coverHideTimer = null;
    }
    currentArtUrl = null;
    for (var i = 0; i < artLayers.length; i += 1) {
      artLayers[i].classList.remove('is-visible');
    }
  }

  function hideBackground() {
    bgToken += 1;
    currentBgUrl = null;
    for (var i = 0; i < bgLayers.length; i += 1) {
      bgLayers[i].classList.remove('is-visible');
    }
  }

  function showCover(dataUrl) {
    if (!dataUrl) {
      hideCoverImages();
      return;
    }
    if (dataUrl === currentArtUrl) return;
    var token = ++coverToken;
    preloadImage(dataUrl)
      .then(function () {
        if (token !== coverToken) return;
        if (!serverState || !serverState.key) return;
        var incomingIndex = 1 - coverFront;
        var incoming = artLayers[incomingIndex];
        var outgoing = artLayers[coverFront];
        incoming.src = dataUrl;
        incoming.style.zIndex = '5';
        outgoing.style.zIndex = '4';
        incoming.classList.remove('is-visible');
        void incoming.offsetWidth;
        requestAnimationFrame(function () {
          if (token !== coverToken) return;
          incoming.classList.add('is-visible');
        });
        coverFront = incomingIndex;
        currentArtUrl = dataUrl;
        if (coverHideTimer) clearTimeout(coverHideTimer);
        coverHideTimer = setTimeout(function () {
          if (token !== coverToken) return;
          outgoing.classList.remove('is-visible');
          outgoing.style.zIndex = '1';
          coverHideTimer = null;
        }, 1000);
      })
      .catch(function () {
        /* keep the designed placeholder */
      });
  }

  function showBackground(dataUrl) {
    if (!dataUrl) {
      hideBackground();
      return;
    }
    if (dataUrl === currentBgUrl) return;
    var token = ++bgToken;
    var image = new Image();
    image.onload = function () {
      if (token !== bgToken) return;
      var incomingIndex = 1 - bgFront;
      var incoming = bgLayers[incomingIndex];
      var outgoing = bgLayers[bgFront];
      incoming.style.backgroundImage = 'url("' + dataUrl + '")';
      incoming.style.zIndex = '2';
      outgoing.style.zIndex = '1';
      incoming.classList.remove('is-visible');
      void incoming.offsetWidth;
      requestAnimationFrame(function () {
        if (token === bgToken) incoming.classList.add('is-visible');
      });
      bgFront = incomingIndex;
      currentBgUrl = dataUrl;
      setTimeout(function () {
        if (token !== bgToken) return;
        outgoing.classList.remove('is-visible');
        outgoing.style.zIndex = '0';
      }, 1300);
    };
    image.onerror = function () {
      /* backdrop simply stays on the base gradient */
    };
    image.src = dataUrl;
  }

  /* ------------------------------------------------------------------------ */
  /* State presentation                                                       */
  /* ------------------------------------------------------------------------ */

  function normalizeClientState(raw) {
    var source = raw && (raw.source === 'smtc' || raw.source === 'window') ? raw.source : 'none';
    var title = raw && typeof raw.title === 'string' ? raw.title.trim() : '';
    if (source === 'none' || !title) {
      return {
        source: 'none',
        appId: '',
        app: '',
        title: '',
        artist: '',
        album: '',
        playing: false,
        positionMs: 0,
        durationMs: 0,
        positionAt: Date.now(),
        canPlayPause: false,
        canNext: false,
        canPrev: false,
        canSeek: false,
        key: null
      };
    }

    var artist = typeof raw.artist === 'string' ? raw.artist.trim() : '';
    var album = typeof raw.album === 'string' ? raw.album.trim() : '';
    var app = typeof raw.app === 'string' && raw.app.trim() ? raw.app.trim() : '媒体会话';
    var durationMs = Number.isFinite(Number(raw.durationMs)) ? Math.max(0, Number(raw.durationMs)) : 0;
    var positionMs = Number.isFinite(Number(raw.positionMs)) ? Math.max(0, Number(raw.positionMs)) : 0;
    if (durationMs > 0) positionMs = Math.min(durationMs, positionMs);
    var positionAt = Number(raw.positionAt);
    if (!Number.isFinite(positionAt) || positionAt <= 0) positionAt = Date.now();
    var key =
      typeof raw.key === 'string' && raw.key
        ? raw.key
        : typeof raw.coverKey === 'string' && raw.coverKey
          ? raw.coverKey
          : [source, title, artist, album].join('\u001f');

    return {
      source: source,
      appId: typeof raw.appId === 'string' ? raw.appId : '',
      app: app,
      title: title,
      artist: artist,
      album: album,
      playing: Boolean(raw.playing),
      positionMs: positionMs,
      durationMs: durationMs,
      positionAt: positionAt,
      canPlayPause: raw.canPlayPause !== false,
      canNext: raw.canNext !== false,
      canPrev: raw.canPrev !== false,
      canSeek: Boolean(raw.canSeek),
      key: key
    };
  }

  function effectivePlaying() {
    if (pendingPlay) return pendingPlay.value;
    return Boolean(serverState && serverState.playing);
  }

  function getPosition(now) {
    if (!serverState || !isActive(serverState)) return 0;
    var playing = effectivePlaying();
    var duration = serverState.durationMs;
    var position;
    if (seekOverride) {
      position = seekOverride.pos + (playing ? Math.max(0, now - seekOverride.at) : 0);
    } else if (pendingPlay) {
      position = pendingPlay.pos + (pendingPlay.value ? Math.max(0, now - pendingPlay.at) : 0);
    } else {
      position = serverState.positionMs + (serverState.playing ? now - serverState.positionAt : 0);
    }
    if (duration > 0) position = Math.min(duration, Math.max(0, position));
    else position = Math.max(0, position);
    return position;
  }

  function resetTimelineCaches() {
    lastPercent = null;
    lastCurrentText = null;
    lastTotalText = null;
    lastAriaValue = null;
  }

  function updateTimelineTick(now) {
    if (!serverState || !isActive(serverState)) return;
    var duration = serverState.durationMs;
    if (!(duration > 0)) return;
    var position = getPosition(now);
    if (dragging) position = dragRatio * duration;
    position = clamp(position, 0, duration);
    var ratio = position / duration;
    var percent = (ratio * 100).toFixed(2) + '%';
    if (percent !== lastPercent) {
      lastPercent = percent;
      el.timelineFill.style.width = percent;
      el.timelineThumb.style.left = percent;
    }
    var currentText = formatTime(position);
    if (currentText !== lastCurrentText) {
      lastCurrentText = currentText;
      el.timeCurrent.textContent = currentText;
    }
    var totalText = formatTime(duration);
    if (totalText !== lastTotalText) {
      lastTotalText = totalText;
      el.timeTotal.textContent = totalText;
    }
    var ariaValue = Math.round(position);
    if (ariaValue !== lastAriaValue) {
      lastAriaValue = ariaValue;
      el.timeline.setAttribute('aria-valuenow', String(ariaValue));
      el.timeline.setAttribute('aria-valuetext', currentText + ' / ' + totalText);
    }
  }

  function updateChrome() {
    if (!el.footNow || !el.railRight) return;
    if (!serverState || !isActive(serverState)) {
      el.railRight.textContent = 'LUMEN · STANDBY';
      el.footNow.textContent = 'STANDBY · 等待音乐 App 开始播放';
      return;
    }
    var playing = effectivePlaying();
    el.railRight.textContent = (serverState.app || 'LUMEN') + ' · ' + (playing ? 'NOW PLAYING' : 'PAUSED');
    var parts = [];
    if (serverState.title) parts.push(serverState.title);
    if (serverState.artist) parts.push(serverState.artist);
    if (serverState.album) parts.push('专辑 · ' + serverState.album);
    el.footNow.textContent = '';
    var dot = document.createElement('i');
    el.footNow.appendChild(dot);
    el.footNow.appendChild(document.createTextNode((playing ? '正在播放' : '已暂停') + ' · ' + parts.join(' — ')));
  }

  function updatePlaybackPresentation() {
    var active = isActive(serverState);
    var playing = active ? effectivePlaying() : false;
    var mode = active ? (playing ? 'playing' : 'paused') : 'idle';
    el.app.dataset.playing = playing ? 'true' : 'false';
    if (el.app.dataset.mode !== mode) el.app.dataset.mode = mode;
    updateChrome();

    if (!active) {
      el.btnPlay.setAttribute('aria-label', '播放');
      return;
    }

    el.btnPlay.setAttribute('aria-label', playing ? '暂停' : '播放');
    el.eyebrowText.textContent = playing ? 'NOW PLAYING' : 'PAUSED';
    el.btnPrev.disabled = !serverState.canPrev;
    el.btnNext.disabled = !serverState.canNext;
    el.btnPlay.disabled = false;

    var showTimeline = serverState.durationMs > 0;
    el.timelineBlock.hidden = !showTimeline;
    var seekable = showTimeline && serverState.canSeek;
    el.timeline.classList.toggle('is-disabled', !seekable);
    el.timeline.tabIndex = seekable ? 0 : -1;
    el.timeline.setAttribute('aria-disabled', seekable ? 'false' : 'true');
    if (showTimeline) {
      el.timeline.setAttribute('aria-valuemax', String(Math.round(serverState.durationMs)));
      updateTimelineTick(Date.now());
    }
  }

  function updateMeta(state) {
    el.trackApp.textContent = state.app || '媒体会话';
    var color = APP_COLORS[state.app];
    if (color) el.sourceDot.style.setProperty('--source-color', color);
    else el.sourceDot.style.removeProperty('--source-color');
    if (state.album) {
      el.trackAlbum.hidden = false;
      el.trackAlbum.textContent = '专辑 · ' + state.album;
    } else {
      el.trackAlbum.hidden = true;
      el.trackAlbum.textContent = '';
    }
    updateChrome();
  }

  function applyTrackText(state) {
    el.trackTitle.textContent = state.title;
    el.trackTitle.classList.toggle('lang-zh', isCjkText(state.title));
    var units = contentUnits(state.title);
    el.trackTitle.classList.toggle('is-long', units > 9.2 && units <= 18.5);
    el.trackTitle.classList.toggle('is-xlong', units > 18.5);

    var artistText = state.artist || '未知艺术家';
    el.trackArtist.textContent = artistText;
    el.trackArtist.classList.toggle('lang-zh', isCjkText(artistText));
    el.coverInitial.textContent = pickInitial(state.title);
  }

  function showIdleView(animate) {
    hideCoverImages();
    hideBackground();
    el.playView.hidden = true;
    el.idleView.hidden = false;
    el.coverPlaceholder.classList.add('is-empty');
    el.coverInitial.textContent = '';
    paletteSeq += 1;
    applyPalette(IDLE_PALETTE, 'idle');
    resetTimelineCaches();
    if (animate) animateViewIn(el.idleView);
  }

  function renderTrack(state, options) {
    el.idleView.hidden = true;
    el.playView.hidden = false;
    el.coverPlaceholder.classList.remove('is-empty');
    applyTrackText(state);
    updateMeta(state);
    resetTimelineCaches();
    paletteSeq += 1;

    var cachedCover = covers.get(state.key);
    if (cachedCover) {
      showCover(cachedCover);
      showBackground(cachedCover);
      requestCoverPalette(state.key, cachedCover);
    } else {
      hideCoverImages();
      hideBackground();
      applyPalette(getFallbackPalette(state.key), state.key + ':fallback');
    }

    if (options && options.animate) animateViewIn(el.playView);
  }

  function clearPendingPlay() {
    if (pendingPlayTimer) {
      clearTimeout(pendingPlayTimer);
      pendingPlayTimer = null;
    }
    pendingPlay = null;
  }

  function clearSeekOverride() {
    if (seekTimer) {
      clearTimeout(seekTimer);
      seekTimer = null;
    }
    seekOverride = null;
  }

  function handleServerState(raw) {
    var incoming = normalizeClientState(raw);
    var previous = serverState;

    if (pendingPlay) {
      if (!isActive(incoming) || !previous || previous.key !== incoming.key) {
        clearPendingPlay();
      } else if (incoming.playing === pendingPlay.value) {
        clearPendingPlay();
      }
    }

    if (seekOverride) {
      if (!isActive(incoming) || !previous || previous.key !== incoming.key) {
        clearSeekOverride();
      } else if (incoming.positionAt >= seekOverride.at) {
        var elapsed = incoming.positionAt - seekOverride.at;
        var expected = seekOverride.pos + (incoming.playing && elapsed > 0 ? elapsed : 0);
        if (Math.abs(incoming.positionMs - expected) < 2500) clearSeekOverride();
      }
    }

    serverState = incoming;
    var active = isActive(incoming);
    var firstState = previous === null;
    var wasActive = previous ? isActive(previous) : false;
    var keyChanged = !previous || previous.key !== incoming.key;

    if (!active) {
      if (!previous || wasActive) showIdleView(!firstState);
      updatePlaybackPresentation();
      finishBoot();
      return;
    }

    if (keyChanged || !wasActive) {
      renderTrack(incoming, { animate: !firstState });
    } else {
      updateMeta(incoming);
    }
    updatePlaybackPresentation();
    finishBoot();
  }

  function handleCover(cover) {
    if (!cover || typeof cover.key !== 'string' || !cover.key) return;
    if (typeof cover.dataUrl !== 'string' || cover.dataUrl.indexOf('data:image/') !== 0) return;

    covers.set(cover.key, cover.dataUrl);
    while (covers.size > 30) {
      covers.delete(covers.keys().next().value);
    }
    if (!serverState || serverState.key !== cover.key || !isActive(serverState)) return;

    showCover(cover.dataUrl);
    showBackground(cover.dataUrl);
    requestCoverPalette(cover.key, cover.dataUrl);
  }

  function finishBoot() {
    if (booted) return;
    booted = true;
    if (bootTimer) {
      clearTimeout(bootTimer);
      bootTimer = null;
    }
    if (!el.boot) return;
    el.boot.classList.add('is-done');
    setTimeout(function () {
      if (el.boot) el.boot.hidden = true;
    }, 950);
  }

  /* ------------------------------------------------------------------------ */
  /* Playback controls                                                        */
  /* ------------------------------------------------------------------------ */

  function sendCommand(action, payload) {
    if (!lumen) return Promise.resolve({ ok: false, error: '控制服务不可用' });
    return lumen.command(action, payload).catch(function () {
      return { ok: false, error: '播放器没有响应' };
    });
  }

  function setPendingPlay(value, position, now) {
    if (pendingPlayTimer) clearTimeout(pendingPlayTimer);
    var id = ++pendingSeq;
    pendingPlay = { id: id, value: value, pos: position, at: now };
    pendingPlayTimer = setTimeout(function () {
      if (pendingPlay && pendingPlay.id === id) {
        pendingPlay = null;
        pendingPlayTimer = null;
        updatePlaybackPresentation();
      }
    }, 2900);
    return id;
  }

  function failPendingPlay(id, message) {
    if (!pendingPlay || pendingPlay.id !== id) return;
    clearPendingPlay();
    updatePlaybackPresentation();
    showToast(message || '无法控制当前播放器');
  }

  function togglePlay() {
    if (!lumen || !serverState || !isActive(serverState)) return;
    var now = Date.now();
    var value = !effectivePlaying();
    var position = getPosition(now);
    var id = setPendingPlay(value, position, now);
    updatePlaybackPresentation();
    sendCommand('playpause').then(function (result) {
      if (!result || !result.ok) failPendingPlay(id, result && result.error);
    });
  }

  function skip(direction) {
    if (!lumen || !serverState || !isActive(serverState)) return;
    var button = direction === 'next' ? el.btnNext : el.btnPrev;
    if (button && button.disabled) return;
    sendCommand(direction === 'next' ? 'next' : 'prev').then(function (result) {
      if (!result || !result.ok) showToast((result && result.error) || '无法切换歌曲');
    });
  }

  function seekTo(targetMs) {
    if (!lumen || !serverState || !isActive(serverState)) return;
    if (!serverState.canSeek || !(serverState.durationMs > 0)) return;
    var duration = serverState.durationMs;
    var target = clamp(Number(targetMs) || 0, 0, duration);
    var now = Date.now();
    var id = ++seekSeq;
    clearTimeout(seekTimer);
    seekOverride = { id: id, pos: target, at: now };
    if (pendingPlay) {
      pendingPlay.pos = target;
      pendingPlay.at = now;
    }
    seekTimer = setTimeout(function () {
      if (seekOverride && seekOverride.id === id) {
        seekOverride = null;
        seekTimer = null;
        updatePlaybackPresentation();
      }
    }, 3300);
    updatePlaybackPresentation();
    sendCommand('seek', { positionMs: Math.round(target) }).then(function (result) {
      if (!result || !result.ok) {
        if (seekOverride && seekOverride.id === id) {
          clearSeekOverride();
          updatePlaybackPresentation();
        }
        showToast((result && result.error) || '当前播放器不支持拖动进度');
      }
    });
  }

  function toggleFullscreen() {
    revealCursor();
    if (!lumen) return;
    lumen.toggleFullscreen().catch(function () {});
  }

  function exitFullscreen() {
    revealCursor();
    if (!lumen) return;
    lumen.exitFullscreen().catch(function () {});
  }

  function quitApp() {
    if (lumen) lumen.quit();
  }

  function setFullscreenState(isFullscreen) {
    el.app.classList.toggle('is-fullscreen', Boolean(isFullscreen));
    if (!isFullscreen) document.body.classList.remove('is-cursor-hidden');
  }

  /* ------------------------------------------------------------------------ */
  /* Timeline interaction                                                     */
  /* ------------------------------------------------------------------------ */

  function updateDragFromEvent(event) {
    var rect = el.timeline.getBoundingClientRect();
    if (!rect.width) return;
    dragRatio = clamp((event.clientX - rect.left) / rect.width, 0, 1);
  }

  function endDrag(apply) {
    if (!dragging) return;
    var ratio = dragRatio;
    var pointerId = dragPointerId;
    dragging = false;
    dragPointerId = null;
    el.timeline.classList.remove('is-dragging');
    if (pointerId !== null) {
      try {
        el.timeline.releasePointerCapture(pointerId);
      } catch (error) {
        /* not captured */
      }
    }
    el.timeline.blur();
    if (apply && serverState && serverState.canSeek && serverState.durationMs > 0) {
      seekTo(ratio * serverState.durationMs);
    } else {
      updateTimelineTick(Date.now());
    }
  }

  function bindTimelineEvents() {
    el.timeline.addEventListener('pointerdown', function (event) {
      if (!lumen || !serverState || !serverState.canSeek || !(serverState.durationMs > 0)) return;
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      dragging = true;
      dragPointerId = event.pointerId;
      updateDragFromEvent(event);
      el.timeline.classList.add('is-dragging');
      try {
        el.timeline.setPointerCapture(event.pointerId);
      } catch (error) {
        /* pointer capture is optional */
      }
      updateTimelineTick(Date.now());
      event.preventDefault();
    });

    el.timeline.addEventListener('pointermove', function (event) {
      if (!dragging || event.pointerId !== dragPointerId) return;
      updateDragFromEvent(event);
      updateTimelineTick(Date.now());
    });

    el.timeline.addEventListener('pointerup', function (event) {
      if (!dragging || event.pointerId !== dragPointerId) return;
      updateDragFromEvent(event);
      endDrag(true);
    });

    el.timeline.addEventListener('pointercancel', function (event) {
      if (!dragging || event.pointerId !== dragPointerId) return;
      endDrag(false);
    });

    el.timeline.addEventListener('keydown', function (event) {
      var key = event.key;
      if (['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'].indexOf(key) < 0) return;
      if (!serverState || !serverState.canSeek || !(serverState.durationMs > 0)) return;
      event.preventDefault();
      event.stopPropagation();
      var step = event.shiftKey ? 15000 : 5000;
      var position = getPosition(Date.now());
      if (key === 'ArrowLeft') position -= step;
      else if (key === 'ArrowRight') position += step;
      else if (key === 'PageUp') position += 15000;
      else if (key === 'PageDown') position -= 15000;
      else if (key === 'Home') position = 0;
      else if (key === 'End') position = serverState.durationMs;
      seekTo(position);
    });
  }

  /* ------------------------------------------------------------------------ */
  /* Global interaction                                                       */
  /* ------------------------------------------------------------------------ */

  function bindButton(button, handler) {
    if (!button) return;
    button.addEventListener('click', function (event) {
      handler(event);
      if (event.detail > 0) button.blur();
    });
  }

  function onKeyDown(event) {
    revealCursor();
    var key = event.key;
    var target = event.target;
    var onButton = target && target.closest ? target.closest('button') : null;

    if ((event.ctrlKey || event.metaKey) && key.toLowerCase() === 'w') {
      event.preventDefault();
      quitApp();
      return;
    }
    if (event.altKey) return;
    if ((event.ctrlKey || event.metaKey) && (key === '+' || key === '=' || key === '-' || key === '0')) {
      event.preventDefault();
      return;
    }
    if (event.ctrlKey || event.metaKey) return;

    if (key === ' ' || key === 'Spacebar' || key === 'Enter') {
      if (onButton) return;
      if (key === 'Enter') return;
      if (!isActive(serverState)) return;
      event.preventDefault();
      togglePlay();
      return;
    }

    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      if (!isActive(serverState)) return;
      event.preventDefault();
      skip(key === 'ArrowRight' ? 'next' : 'prev');
      return;
    }

    if (key === 'f' || key === 'F' || key === 'F11') {
      event.preventDefault();
      toggleFullscreen();
      return;
    }

    if (key === 'Escape') {
      if (el.app.classList.contains('is-fullscreen')) {
        event.preventDefault();
        exitFullscreen();
      }
    }
  }

  function onPointerMove(event) {
    revealCursor();
    if (event.pointerType && event.pointerType !== 'mouse') return;
    pointerNX = (event.clientX / window.innerWidth) * 2 - 1;
    pointerNY = (event.clientY / window.innerHeight) * 2 - 1;
    if (!canAnimate()) return;
    if (!tiltRaf) tiltRaf = requestAnimationFrame(applyTilt);
  }

  function applyTilt() {
    tiltRaf = 0;
    el.artFrame.style.setProperty('--rx', (-pointerNY * 1.8).toFixed(2) + 'deg');
    el.artFrame.style.setProperty('--ry', (pointerNX * 2.2).toFixed(2) + 'deg');
    el.artFrame.classList.add('is-tilting');
  }

  function resetTilt() {
    if (tiltRaf) {
      cancelAnimationFrame(tiltRaf);
      tiltRaf = 0;
    }
    el.artFrame.classList.remove('is-tilting');
    el.artFrame.style.setProperty('--rx', '0deg');
    el.artFrame.style.setProperty('--ry', '0deg');
  }

  function revealCursor() {
    document.body.classList.remove('is-cursor-hidden');
    if (cursorTimer) clearTimeout(cursorTimer);
    cursorTimer = setTimeout(function () {
      if (el.app.classList.contains('is-fullscreen')) {
        document.body.classList.add('is-cursor-hidden');
      }
      cursorTimer = null;
    }, 2600);
  }

  function startTicking() {
    var loop = function () {
      if (serverState && isActive(serverState) && !el.timelineBlock.hidden) {
        updateTimelineTick(Date.now());
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  function bindUi() {
    bindButton(el.btnPlay, togglePlay);
    bindButton(el.btnPrev, function () {
      skip('prev');
    });
    bindButton(el.btnNext, function () {
      skip('next');
    });
    bindButton(el.btnFullscreen, toggleFullscreen);
    bindButton(el.btnQuit, quitApp);
    bindTimelineEvents();

    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerdown', revealCursor, { passive: true });
    window.addEventListener('wheel', revealCursor, { passive: true });
    document.addEventListener('mouseleave', resetTilt);
    window.addEventListener('blur', resetTilt);
    document.addEventListener(
      'wheel',
      function (event) {
        if (event.ctrlKey) event.preventDefault();
      },
      { passive: false }
    );
  }

  function init() {
    lumen = window.lumen || null;
    el.playView.hidden = true;
    el.idleView.hidden = true;
    el.coverPlaceholder.classList.add('is-empty');
    applyPalette(IDLE_PALETTE, 'idle');
    updateClock();
    setInterval(updateClock, 1000);
    bindUi();
    startTicking();

    bootTimer = setTimeout(function () {
      if (booted) return;
      if (!serverState) {
        handleServerState({ source: 'none' });
        showToast('未检测到媒体会话，请确认音乐正在播放', 3600);
      }
      finishBoot();
    }, 8500);

    if (lumen) {
      lumen.onState(handleServerState);
      lumen.onCover(handleCover);
      lumen.onFullscreen(setFullscreenState);
    } else {
      setTimeout(function () {
        handleServerState({ source: 'none' });
        finishBoot();
      }, 250);
    }
    revealCursor();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
