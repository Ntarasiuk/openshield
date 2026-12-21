// OpenShield YouTube engine — runs in the page's MAIN world at document_start.
//
// Strips ad payloads out of YouTube's data *before* the player sees them:
//   - ytInitialPlayerResponse / ytInitialData (inline <script> assignments)
//   - every JSON.parse / Response.json() result that looks like an InnerTube response
// Configurable at runtime: the isolated-world companion (youtube-isolated.js)
// sends extra keys/renderers from Options → YouTube via a DOM event.
(() => {
  'use strict';
  if (window.__openshieldYT) return;
  Object.defineProperty(window, '__openshieldYT', { value: true });

  const cfg = {
    enabled: true,
    // Keys deleted wherever they appear in an InnerTube response.
    pruneKeys: new Set([
      'adPlacements', 'adSlots', 'playerAds', 'adBreakHeartbeatParams',
      'adBreakParams', 'adInferredBlockingStatus',
    ]),
    // Items in any array whose (only/first) key is one of these are removed.
    adRenderers: new Set([
      'adSlotRenderer', 'promotedSparklesWebRenderer', 'promotedSparklesTextSearchRenderer',
      'displayAdRenderer', 'promotedVideoRenderer', 'compactPromotedVideoRenderer',
      'searchPyvRenderer', 'statementBannerRenderer', 'bannerPromoRenderer',
      'brandVideoShelfRenderer', 'brandVideoSingletonRenderer', 'inFeedAdLayoutRenderer',
      'adActionInterstitialRenderer', 'playerLegacyDesktopWatchAdsRenderer',
      'companionAdRenderer', 'actionCompanionAdRenderer', 'adBreakServiceRenderer',
      'linearAdSequenceRenderer', 'instreamVideoAdRenderer', 'adPlacementRenderer',
      'mealbarPromoRenderer', 'merchandiseShelfRenderer',
    ]),
  };
  let stats = 0;

  const isInnerTube = (o) =>
    o && typeof o === 'object' && !Array.isArray(o) &&
    ('responseContext' in o || 'playabilityStatus' in o || 'streamingData' in o || 'contents' in o && 'trackingParams' in o);

  const adItem = (item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
    for (const k of Object.keys(item)) {
      if (cfg.adRenderers.has(k)) return true;
      // richItemRenderer / richSectionRenderer wrappers around ads
      if (k === 'richItemRenderer' || k === 'richSectionRenderer') {
        const c = item[k] && item[k].content;
        if (c && typeof c === 'object' && Object.keys(c).some((x) => cfg.adRenderers.has(x))) return true;
      }
    }
    return false;
  };

  // Iterative walk with a node budget so a huge response can't stall the page.
  const prune = (root) => {
    if (!cfg.enabled || !root || typeof root !== 'object') return root;
    const stack = [root];
    let budget = 200000;
    while (stack.length && budget-- > 0) {
      const node = stack.pop();
      if (Array.isArray(node)) {
        for (let i = node.length - 1; i >= 0; i--) {
          if (adItem(node[i])) { node.splice(i, 1); stats++; }
          else if (node[i] && typeof node[i] === 'object') stack.push(node[i]);
        }
        continue;
      }
      for (const k of Object.keys(node)) {
        if (cfg.pruneKeys.has(k)) { delete node[k]; stats++; continue; }
        const v = node[k];
        if (v && typeof v === 'object') stack.push(v);
      }
    }
    return root;
  };

  const pruneIfInnerTube = (o) => {
    try {
      if (isInnerTube(o)) prune(o);
      else if (o && typeof o === 'object' && o.playerResponse) prune(o.playerResponse);
    } catch { /* never break the page */ }
    return o;
  };

  // 1) JSON.parse
  const nativeParse = JSON.parse;
  JSON.parse = new Proxy(nativeParse, {
    apply(target, thisArg, args) {
      return pruneIfInnerTube(Reflect.apply(target, thisArg, args));
    },
  });

  // 2) Response.prototype.json
  const nativeJson = Response.prototype.json;
  Response.prototype.json = new Proxy(nativeJson, {
    apply(target, thisArg, args) {
      return Reflect.apply(target, thisArg, args).then(pruneIfInnerTube);
    },
  });

  // 3) Inline assignments: `var ytInitialPlayerResponse = {...}`
  const trap = (name) => {
    let value = window[name];
    if (value) pruneIfInnerTube(value);
    try {
      Object.defineProperty(window, name, {
        configurable: true,
        enumerable: true,
        get() { return value; },
        set(v) { value = pruneIfInnerTube(v); },
      });
    } catch { /* already locked */ }
  };
  trap('ytInitialPlayerResponse');
  trap('ytInitialData');
  trap('ytInitialReelWatchSequenceResponse');

  // 4) ytplayer.config.args.raw_player_response (embeds / older paths)
  let ytplayer = window.ytplayer;
  try {
    Object.defineProperty(window, 'ytplayer', {
      configurable: true,
      get() { return ytplayer; },
      set(v) {
        ytplayer = v;
        try { if (v && v.config && v.config.args) pruneIfInnerTube(v.config.args.raw_player_response); } catch { /* ignore */ }
      },
    });
  } catch { /* ignore */ }

  // 5) Fetch responses read via .text() then parsed by YouTube's own code are
  //    covered by JSON.parse above. XHR responseText likewise.

  // Live config from the isolated world (Options → YouTube / agent).
  document.addEventListener('openshield:yt-config', (e) => {
    try {
      const c = typeof e.detail === 'string' ? nativeParse(e.detail) : e.detail;
      if (typeof c.enabled === 'boolean') cfg.enabled = c.enabled;
      for (const k of c.extraPruneKeys || []) cfg.pruneKeys.add(String(k));
      for (const k of c.extraAdRenderers || []) cfg.adRenderers.add(String(k));
    } catch { /* ignore */ }
  });
  document.addEventListener('openshield:yt-stats', () => {
    document.documentElement.dataset.openshieldPruned = String(stats);
  });
})();
