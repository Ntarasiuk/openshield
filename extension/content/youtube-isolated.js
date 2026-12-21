// OpenShield YouTube companion — isolated world.
//  - relays Options → YouTube config to youtube-main.js (MAIN world)
//  - fallback for ads that still get through (e.g. server-side stitched):
//    mute + fast-forward + click "Skip"
//  - dismisses the anti-adblock enforcement dialog and resumes playback
(() => {
  'use strict';
  if (window.__openshieldYTIso) return;
  window.__openshieldYTIso = true;

  const DEFAULTS = {
    enabled: true, autoSkip: true, fastForward: true,
    dismissEnforcement: true, extraPruneKeys: [], extraAdRenderers: [],
  };
  let cfg = { ...DEFAULTS };
  let active = true;

  const push = () => {
    document.dispatchEvent(new CustomEvent('openshield:yt-config', {
      detail: JSON.stringify({ enabled: cfg.enabled && active, extraPruneKeys: cfg.extraPruneKeys, extraAdRenderers: cfg.extraAdRenderers }),
    }));
  };

  chrome.runtime.sendMessage({ type: 'yt:config', url: location.href }).then((r) => {
    if (!r) return;
    cfg = { ...DEFAULTS, ...(r.youtube || {}) };
    active = r.active !== false;
    push();
  }).catch(() => {});
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === 'local' && ch.settings && ch.settings.newValue) {
      cfg = { ...DEFAULTS, ...(ch.settings.newValue.youtube || {}) };
      push();
    }
  });

  const SKIP_SELECTORS = [
    '.ytp-skip-ad-button', '.ytp-ad-skip-button', '.ytp-ad-skip-button-modern',
    '.ytp-ad-skip-button-slot button', 'button.ytp-ad-skip-button-container',
    '.ytp-ad-overlay-close-button', '.ytp-skip-ad button', 'button[id^="skip-button"]',
  ].join(',');

  let adState = null; // { muted, rate } while an ad is playing
  let skipped = 0;

  const tick = () => {
    if (!active || !cfg.enabled) return;
    const player = document.querySelector('#movie_player, .html5-video-player');
    const video = player && player.querySelector('video');

    if (cfg.autoSkip && player && video) {
      const adShowing = player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting');
      if (adShowing) {
        if (!adState) adState = { muted: video.muted, rate: video.playbackRate };
        for (const b of document.querySelectorAll(SKIP_SELECTORS)) {
          try { b.click(); } catch { /* ignore */ }
        }
        if (cfg.fastForward) {
          video.muted = true;
          try { video.playbackRate = 16; } catch { /* ignore */ }
          // Only seek short, standalone ad videos — never a stitched full-length stream.
          if (Number.isFinite(video.duration) && video.duration > 0 && video.duration < 180 && video.currentTime < video.duration - 0.25) {
            try { video.currentTime = video.duration - 0.1; } catch { /* ignore */ }
          }
        }
      } else if (adState) {
        video.muted = adState.muted;
        try { video.playbackRate = adState.rate || 1; } catch { /* ignore */ }
        adState = null;
        skipped++;
        chrome.runtime.sendMessage({ type: 'yt:skipped' }).catch(() => {});
      }
    }

    if (cfg.dismissEnforcement) {
      const enforcement = document.querySelector('ytd-enforcement-message-view-model');
      if (enforcement) {
        const dialog = enforcement.closest('tp-yt-paper-dialog');
        if (dialog) dialog.remove();
        for (const bd of document.querySelectorAll('tp-yt-iron-overlay-backdrop')) bd.remove();
        document.body && document.body.style.removeProperty('overflow');
        if (video && video.paused) video.play().catch(() => {});
      }
    }
  };

  const start = () => {
    tick();
    let pending = false;
    new MutationObserver(() => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => { pending = false; tick(); });
    }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
    setInterval(tick, 500);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();

  chrome.runtime.onMessage.addListener((msg, _s, reply) => {
    if (msg && msg.type === 'yt:status') {
      document.dispatchEvent(new CustomEvent('openshield:yt-stats'));
      reply({ skipped, pruned: Number(document.documentElement.dataset.openshieldPruned || 0), adShowing: !!adState });
    }
  });
})();
