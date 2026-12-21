// Finds ads by what they are, not by who serves them, and runs the in-page
// side of "I see an ad" / "This site is broken". Added to a page by the
// service worker only when needed; content.js provides the shared tools.
(() => {
  'use strict';
  const T = window.__openshieldTools;
  if (!T || window.__openshieldDetect) return;
  window.__openshieldDetect = true;

  // ================================================== what an ad looks like

  const LABEL = /^(advertisement|advertisements|advertising|sponsored|sponsored (content|post|ad|links?|results?|by .{2,30})|promoted|promoted (post|content|by .{2,30})|paid (content|post|partnership)|partner content|ad[·•:]?|ads|ad by .{2,30}|ads by .{2,30}|anzeige|gesponsert|werbung|publicité|sponsorisé|publicidad|patrocinado|promocionado|pubblicità|sponsorizzato|reklama|sponsorowane|advertentie|gesponsord|annons|広告|스폰서|реклама|广告)$/i;
  // Marks a space for an ad, not a card written to look like the rest of the page.
  const SLOT_LABEL = /^(advertisements?|advertising|anzeige|werbung|publicité|publicidad|pubblicità|reklama|advertentie|annons|реклама|ad[·•:]?|ads)$/i;
  const WEAK_LABEL = /^(ad[·•:]?|ads|promoted)$/i;
  const NAME = /(^|[\s_-])(ads?|advert\w*|sponsor(ed)?|dfp|gpt|adsense|ad-?slot|ad-?unit|ad-?container|ad-?wrapper|ad-?banner|taboola|outbrain|teads|mgid|revcontent|criteo|prebid|native-?ad)([\s_-]|$)|(^|[\s_])ad[A-Z][a-z]|[a-z]Ad(Slot|Unit|Container|Wrapper|Banner|Box)/;
  const SIZES = [[300, 250], [336, 280], [728, 90], [970, 250], [970, 90], [160, 600], [300, 600], [320, 50], [320, 100], [468, 60], [250, 250], [120, 600], [300, 50], [980, 120], [300, 1050], [180, 150]];
  // A click that is being counted and paid for.
  const PAID_LINK = /[?&](adurl|gclid|gbraid|wbraid|msclkid|ad_?id|adgroupid|creative_?id|utm_medium=(cpc|ppc|cpm|display|native|paid|banner))\b|\/(aclk|pagead|adclick|ad_?click|clk\/ads?|sspa\/click)\b/i;
  const AUCTION_FRAME = /^(google_ads_iframe|aswift_|ad_iframe|utif_)/;
  // Frames that are never ads, however they are sized.
  const SAFE_FRAME = /(^|\.)(youtube(-nocookie)?\.com|vimeo\.com|dailymotion\.com|twitch\.tv|wistia\.(com|net)|brightcove\.net|jwplatform\.com|spotify\.com|soundcloud\.com|apple\.com|recaptcha\.net|hcaptcha\.com|challenges\.cloudflare\.com|stripe\.com|stripe\.network|paypal\.com|braintreegateway\.com|adyen\.com|squareup\.com|klarna\.com|shopify\.com|shop\.app|plaid\.com|accounts\.google\.com|docs\.google\.com|drive\.google\.com|maps\.google\.com|disqus\.com|typeform\.com|calendly\.com|codepen\.io|codesandbox\.io|stackblitz\.com|figma\.com|loom\.com|datawrapper\.de|dwcdn\.net|flourish\.studio|tradingview\.com|twitter\.com|x\.com|instagram\.com|facebook\.com|tiktok\.com|reddit(media)?\.com|giphy\.com|arcgis\.com|openstreetmap\.org|intercomcdn\.com|zendesk\.com)$/;
  // Tools for people who buy or manage ads: "Sponsored" there is data.
  const AD_TOOLS = /^(ads|adsmanager|adwords|business|partner|advertising|admanager|analytics|campaign[\w-]*|marketing)\.|\.(ads|advertising)\./;

  const root = () => document.documentElement;
  const area = (r) => r.width * r.height;
  const isTop = (el) => !el || el === document.body || el === root();
  const siteOf = (h) => h.split('.').slice(-2).join('.');
  const textLen = (el) => (el.textContent || '').replace(/\s+/g, ' ').length;
  const adSized = (r) => SIZES.some(([w, h]) => Math.abs(r.width - w) <= 4 && Math.abs(r.height - h) <= 12);

  /** Parts of a page that must never be taken for an ad. */
  function isProtected(el, bodyText) {
    if (isTop(el) || el.matches('main,[role="main"],nav,header,footer,h1,form,[contenteditable="true"],openshield-ui')) return true;
    if (el.querySelector('main,[role="main"],h1,textarea,input[type="password"]')) return true;
    const r = el.getBoundingClientRect();
    if (area(r) > innerWidth * innerHeight * 0.9 && getComputedStyle(el).position !== 'fixed') return true;
    const t = textLen(el);
    return t > 900 && t > bodyText * 0.3;
  }

  /** Holds the site's own stories. An ad may sit in there, but the whole is not an ad. */
  function editorial(el) {
    const own = new Set();
    for (const a of el.querySelectorAll('a[href]')) {
      if ((a.textContent || '').trim().length < 15) continue;
      try { const u = new URL(a.href); if (siteOf(u.hostname) === siteOf(location.hostname) && u.pathname.length > 1 && !PAID_LINK.test(a.href)) own.add(u.pathname); } catch { /* odd link */ }
      if (own.size >= 3) return true;
    }
    return textLen(el) > 1500;
  }

  /** Grow from a sign of an ad to the box that holds only that ad. */
  function boxAround(el, bodyText) {
    let cur = el;
    for (let i = 0; i < 10; i++) {
      const p = cur.parentElement;
      if (isTop(p) || isProtected(p, bodyText) || editorial(p)) break;
      let extra = 0;
      let busy = false;
      for (const c of p.children) {
        if (c === cur || /^(script|style|link|noscript|template)$/.test(c.localName)) continue;
        const t = (c.textContent || '').trim();
        if (LABEL.test(t) || /^(close|x|×|report( this)? ad|why this ad\??|hide|learn more|continue reading( the main story)?|skip ad(vertisement)?)$/i.test(t)) continue;
        extra += t.length;
        if (c.matches('img,video,iframe,button,input,article,section') || c.querySelector('img,video,iframe,button,input')) busy = true;
      }
      for (const n of p.childNodes) if (n.nodeType === 3) extra += n.nodeValue.trim().length;
      if (busy || extra > 40) break;
      const pr = p.getBoundingClientRect();
      if (pr.height > cur.getBoundingClientRect().height + 200) break;
      cur = p;
    }
    return cur;
  }

  /** From a "Sponsored" label to the card, post or result it belongs to. */
  function cardAround(label, bodyText, slot) {
    let first = null;
    let cur = label;
    for (let i = 0; i < 14 && !isTop(cur); i++, cur = cur.parentElement) {
      if (cur.matches('main,[role="main"],nav,header,footer') || cur.querySelector('h1')) break;
      const r = cur.getBoundingClientRect();
      if (r.height > innerHeight * 1.6 || editorial(cur)) break;
      // "Advertisement" next to real text or a player labels something inside, not all of it.
      if (slot && (textLen(cur) > 160 || cur.querySelector('video'))) break;
      if (r.width < 90 || r.height < 45 || !cur.querySelector('a[href],iframe,img,video')) continue;
      if (!first) first = cur;
      // One of several look-alike neighbours: that is the unit to remove.
      const p = cur.parentElement;
      const alike = p ? [...p.children].filter((c) => c !== cur && c.localName === cur.localName && c.childElementCount) : [];
      if (alike.length >= 2) {
        const labelled = alike.filter((c) => hasLabel(c)).length;
        return { el: cur, among: labelled < alike.length ? alike.length : 0 };
      }
    }
    if (!first) return null;
    const el = boxAround(first, bodyText);
    return isProtected(el, bodyText) ? null : { el, among: 0 };
  }

  function hasLabel(el) {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let i = 0, n; i < 300 && (n = w.nextNode()); i++) if (n.nodeValue.length < 40 && LABEL.test(n.nodeValue.trim())) return true;
    return false;
  }

  /** Container ids that the page's own code hands to an ad auction. */
  let slotIds = null;
  function auctionSlots() {
    if (slotIds && document.readyState === 'complete' && slotIds.final) return slotIds;
    const ids = new Set();
    for (const s of document.scripts) {
      if (s.src || s.textContent.length > 400000) continue;
      const code = s.textContent;
      if (!/googletag|defineSlot|addAdUnits|pbjs|apstag/.test(code)) continue;
      for (const m of code.matchAll(/defineSlot\([^;]{0,400}?,\s*['"]([\w:.-]{3,90})['"]\s*\)/g)) ids.add(m[1]);
      for (const m of code.matchAll(/googletag\.display\(\s*['"]([\w:.-]{3,90})['"]/g)) ids.add(m[1]);
      if (/pbjs|addAdUnits/.test(code)) for (const m of code.matchAll(/\bcode\s*:\s*['"]([\w:.-]{3,90})['"][^}]{0,300}?mediaTypes/g)) ids.add(m[1]);
    }
    slotIds = Object.assign([...ids], { final: document.readyState === 'complete' });
    return slotIds;
  }

  // ================================================================ scan

  const refs = new Map(); // ref -> element, so the worker can talk about elements
  const refOf = new WeakMap();
  let nextRef = 1;
  const toRef = (el) => {
    let r = refOf.get(el);
    if (!r) { r = nextRef++; refOf.set(el, r); refs.set(r, el); }
    return r;
  };

  /**
   * Signs are grouped by the box they point at. Each kind of sign counts once.
   * `sure` needs two different kinds: one odd class name or one odd size on
   * its own is never enough to hide something automatically.
   */
  function scan() {
    if (!document.body) return [];
    const bodyText = textLen(document.body);
    const found = new Map(); // element -> { signs: Map(kind -> [points, why]) }
    const note = (el, kind, points, why) => {
      if (!el || isTop(el) || !el.isConnected || el.closest('openshield-ui')) return;
      let f = found.get(el);
      if (!f) found.set(el, (f = new Map()));
      if (!f.has(kind) || f.get(kind)[0] < points) f.set(kind, [points, why]);
    };
    const seed = (el, kind, points, why) => {
      if (isTop(el) || T.isHidden(el) || isProtected(el, bodyText)) return null;
      const b = boxAround(el, bodyText);
      note(b, kind, points, why);
      return b;
    };

    for (const id of auctionSlots()) { const el = document.getElementById(id); if (el) seed(el, 'auction', 5, 'the page sells this space in an ad auction'); }
    for (const el of document.querySelectorAll('[data-google-query-id],ins.adsbygoogle,[data-ad-client],[data-ad-slot],amp-ad')) seed(el, 'auction', 5, 'ad network slot');

    for (const f of document.querySelectorAll('iframe')) {
      const r = f.getBoundingClientRect();
      if (r.width < 30 || r.height < 30) continue;
      let host = '';
      try { host = f.src ? new URL(f.src, location.href).hostname : ''; } catch { /* odd src */ }
      if (host && SAFE_FRAME.test(host)) continue;
      if (AUCTION_FRAME.test(f.id) || AUCTION_FRAME.test(f.name)) seed(f, 'auction', 5, 'ad network frame');
      const outside = host ? siteOf(host) !== siteOf(location.hostname) : !f.src || /^(about|javascript):/.test(f.src);
      if (!outside) continue;
      if (adSized(r)) seed(f, 'frame', 3, `outside content in a standard ad size (${Math.round(r.width)}×${Math.round(r.height)})`);
      if (/^(ad|advertisement|3rd party ad content|sponsored)\b/i.test(f.title || f.getAttribute('aria-label') || '')) seed(f, 'label', 4, 'frame labelled as an ad');
    }

    // Text labels, including ones split into single letters to fool blockers.
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const split = new Set();
    for (let i = 0, n; i < 40000 && (n = walker.nextNode()); i++) {
      const v = n.nodeValue;
      if (v.length > 60) continue;
      const t = v.trim();
      if (!t) continue;
      if (t.length === 1 && n.parentElement?.parentElement && split.size < 200) split.add(n.parentElement.parentElement);
      if (t.length < 2 || !LABEL.test(t)) continue;
      labelled(n.parentElement, t);
    }
    for (const el of split) {
      if (el.childElementCount < 4 || el.childElementCount > 60) continue;
      const t = [...el.children].filter((c) => { const cs = getComputedStyle(c); return cs.display !== 'none' && cs.visibility !== 'hidden' && cs.position !== 'absolute' && c.getBoundingClientRect().width > 0; })
        .map((c) => c.textContent).join('').trim();
      if (LABEL.test(t)) labelled(el, t);
    }
    for (const el of document.querySelectorAll('[aria-label="Sponsored" i],[aria-label="Advertisement" i],[aria-label="Promoted" i]')) labelled(el, el.getAttribute('aria-label'));

    function labelled(el, t) {
      if (!el || el.closest('script,style,select,option,button,nav,header,footer,table,h1,h2,[role="tab"],[role="menuitem"],[role="grid"],[contenteditable="true"],textarea,label,code,pre')) return;
      if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return;
      const lr = el.getBoundingClientRect();
      if (lr.width < 4 || lr.height < 4) return; // text for screen readers only
      const card = cardAround(el, bodyText, SLOT_LABEL.test(t));
      if (!card || T.isHidden(card.el)) return;
      note(card.el, 'label', WEAK_LABEL.test(t) ? 2.5 : 4, `labelled “${t.slice(0, 30)}”`);
      if (card.among) note(card.el, 'odd-one-out', 2, `the labelled one among ${card.among + 1} similar items`);
    }

    // Paid clicks
    for (const a of document.querySelectorAll('a[rel~="sponsored"],a[href*="adurl="],a[href*="/aclk"],a[href*="clid="],a[href*="utm_medium="],a[href*="adclick"],a[href*="/sspa/"]')) {
      const paid = PAID_LINK.test(a.href);
      if (!paid && !a.relList.contains('sponsored')) continue;
      const r = a.getBoundingClientRect();
      if (r.width < 60 || r.height < 40) continue; // a link inside a sentence is not a banner
      seed(a, 'click', paid ? 2.5 : 2, 'the click is paid for');
    }
    // Lone linked pictures in ad sizes that lead off the site
    for (const img of document.querySelectorAll('a[href] img')) {
      const r = img.getBoundingClientRect();
      if (!adSized(r)) continue;
      const a = img.closest('a[href]');
      let h = '';
      try { h = new URL(a.href).hostname; } catch { continue; }
      if (h && siteOf(h) !== siteOf(location.hostname) && (a.innerText || '').trim().length < 5) seed(a, 'banner', 3, `picture in a standard ad size linking to ${h}`);
    }

    // Join boxes that sit inside each other; the outer one is the ad.
    const depth = (el) => { let d = 0; for (let p = el; p; p = p.parentElement) d++; return d; };
    const els = [...found.keys()].map((el) => [depth(el), el]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
    const outer = [];
    for (const el of els) {
      const o = outer.find((x) => x.contains(el));
      if (!o) { outer.push(el); continue; }
      for (const [k, v] of found.get(el)) note(o, k, v[0], v[1]);
    }

    const out = [];
    for (const el of outer) {
      const r = el.getBoundingClientRect();
      if (r.width < 20 || r.height < 10) continue;
      const signs = found.get(el);
      if (NAME.test(`${el.id} ${el.getAttribute('class') || ''}`) || [...el.querySelectorAll('[id],[class]')].slice(0, 40).some((c) => NAME.test(`${c.id} ${c.getAttribute('class') || ''}`))) signs.set('name', [2, 'named like an ad in the code']);
      if (signs.has('auction') && !(el.innerText || '').trim().replace(/advertisement/i, '') && !el.querySelector('img,video')) signs.set('empty', [2, 'an empty space where an ad was blocked']);
      if (isProtected(el, bodyText) || editorial(el)) continue;
      const score = [...signs.values()].reduce((a, v) => a + v[0], 0);
      out.push({ el, score, signs, sure: score >= 6 && signs.size >= 2 });
    }
    return out.sort((a, b) => b.score - a.score);
  }

  const inView = (r) => r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
  const publicView = (c) => {
    const r = c.el.getBoundingClientRect();
    return { ref: toRef(c.el), score: c.score, sure: c.sure, inView: inView(r), why: [...c.signs.values()].map((v) => v[1]), ...T.describe(c.el) };
  };

  // =========================================================== page health

  const WALL = /(disable|turn off|pause|deactivate|whitelist|allow ?list|switch off)\b.{0,40}\bad ?-?block|ad ?-?block(er|ing)?\b.{0,60}\b(detected|enabled|disable|turn(ed)? (it )?off)|allow ads (on|to)/i;
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1 && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  };

  function health() {
    const b = document.body;
    if (!b) return { blank: true, text: 0, mainText: 0, headings: 0, controls: 0, images: 0, videos: 0, playable: 0 };
    const main = document.querySelector('main,[role="main"],article,#content,#main');
    const text = (b.innerText || '').trim();
    const cs = getComputedStyle(b);
    const de = root();
    let cover = null;
    const pts = [[0.5, 0.5], [0.2, 0.3], [0.8, 0.3], [0.2, 0.75], [0.8, 0.75]].map(([x, y]) => T.under(innerWidth * x, innerHeight * y));
    for (let el = pts[0]; el && !isTop(el); el = el.parentElement) {
      if (getComputedStyle(el).position === 'fixed' && pts.every((p) => p && el.contains(p))) { cover = el; break; }
    }
    const vids = [...document.querySelectorAll('video')].filter(visible);
    const wallBox = cover || [...document.querySelectorAll('[role="dialog"],dialog[open]')].find(visible);
    return {
      url: location.href,
      text: text.length,
      mainText: main ? (main.innerText || '').trim().length : 0,
      headings: [...document.querySelectorAll('h1,h2')].filter(visible).length,
      controls: [...document.querySelectorAll('a[href],button,input,select,textarea')].filter(visible).length,
      images: [...document.images].filter((i) => i.naturalWidth > 40 && visible(i)).length,
      videos: vids.length,
      playable: vids.filter((v) => !v.error && (v.readyState >= 1 || v.duration > 0)).length + [...document.querySelectorAll('iframe')].filter((f) => SAFE_FRAME.test(hostOfFrame(f)) && visible(f)).length,
      blank: text.length < 20 && !vids.length && ![...document.images].some((i) => i.naturalWidth > 100 && visible(i)),
      scrollLocked: (/hidden|clip/.test(cs.overflowY) || /hidden|clip/.test(getComputedStyle(de).overflowY)) && Math.max(de.scrollHeight, b.scrollHeight) > innerHeight * 1.4,
      wall: WALL.test(wallBox ? wallBox.innerText.slice(0, 1500) : text.length < 1500 ? text : ''),
      spinner: !!document.querySelector('[aria-busy="true"] , [role="progressbar"]') && text.length < 600,
      errors: T.errors(),
    };
  }
  const hostOfFrame = (f) => { try { return new URL(f.src).hostname; } catch { return ''; } };

  // ===================================================== writing the rule

  const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

  /** Selectors for an element, most durable first, each checked against the page. */
  function rulesFor(el) {
    const cands = scan();
    const adLike = new Set(cands.filter((c) => c.score >= 2.5).map((c) => c.el));
    const okExtra = (x) => adLike.has(x) || T.isHidden(x) || !visible(x) || [...adLike].some((a) => a.contains(x) || x.contains(a) && area(x.getBoundingClientRect()) < 1.3 * area(a.getBoundingClientRect()));
    const bodyText = textLen(document.body);
    const tries = [];
    if (el.id && !T.looksRandom(el.id)) tries.push(['#' + CSS.escape(el.id), true]);
    for (const at of ['data-ad-slot', 'data-ad-unit', 'data-adunit', 'data-ad', 'data-testid', 'data-component', 'aria-label']) {
      const v = el.getAttribute(at);
      if (v !== null && v.length < 60 && !/["\\\n]/.test(v)) tries.push([v && !T.looksRandom(v) ? `${el.localName}[${at}="${v}"]` : `${el.localName}[${at}]`, true]);
    }
    const cls = T.classSelector(el);
    if (cls) tries.push([cls, true]);
    for (const c of el.classList) if (!T.looksRandom(c) && c.length < 40) tries.push([`${el.localName}.${CSS.escape(c)}`, true]);
    // Named by the frame or labelled part it holds
    const fr = el.localName === 'iframe' ? el : el.querySelector('iframe[src^="http"]');
    if (fr) {
      const h = hostOfFrame(fr);
      if (h && siteOf(h) !== siteOf(location.hostname)) tries.push([fr === el ? `iframe[src*="//${h}/"]` : `${T.partFor(el)}:has(iframe[src*="//${h}/"])`, true]);
    }
    for (const c of el.querySelectorAll('[id],[class],[data-ad-slot]')) {
      if (tries.length > 24) break;
      const p = c.id && !T.looksRandom(c.id) ? '#' + CSS.escape(c.id) : [...c.classList].filter((x) => !T.looksRandom(x) && NAME.test(x)).map((x) => '.' + CSS.escape(x))[0];
      if (p) tries.push([`${T.partFor(el)}:has(${p})`, true]);
    }
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let i = 0, n; i < 400 && (n = w.nextNode()); i++) {
      const t = n.nodeValue.trim();
      if (t.length < 40 && LABEL.test(t)) {
        const lab = n.parentElement;
        tries.push([`${T.partFor(el)}:has(${lab.localName}:has-text(/^\\s*${t.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}\\s*$/i))`, true]);
        break;
      }
    }
    tries.push([T.cssPath(el), false]);

    const out = [];
    const seen = new Set();
    for (const [selector, durable] of tries) {
      if (seen.has(selector)) continue;
      seen.add(selector);
      let hit;
      try { hit = T.elementsFor(selector); } catch { continue; }
      if (!hit.includes(el)) continue;
      const others = hit.filter((x) => x !== el);
      if (hit.some((x) => isProtected(x, bodyText)) || !others.every(okExtra)) continue;
      out.push({ selector, durable, matches: hit.length, hits: hit });
    }
    // Same effect: keep the first (most durable) of each
    return out.filter((r, i) => !out.slice(0, i).some((q) => sameSet(q.hits, r.hits))).map(({ hits, ...r }) => r).slice(0, 6);
  }

  const applied = new Map(); // fix id -> elements we hid for it
  function apply(id, selectors) {
    const els = new Set();
    for (const s of selectors) { try { for (const e of T.elementsFor(s)) els.add(e); } catch { /* invalid */ } }
    const list = [...els].filter((e) => !isTop(e));
    const outer = list.filter((e) => !list.some((o) => o !== e && o.contains(e)));
    const sum = { text: 0, headings: 0, controls: 0, videos: 0, count: outer.length, reclaimed: 0 };
    for (const e of outer) {
      sum.text += (e.innerText || '').trim().length;
      sum.headings += [...e.querySelectorAll('h1,h2')].filter(visible).length;
      sum.controls += [...e.querySelectorAll('a[href],button,input,select,textarea')].filter(visible).length + (e.matches('a[href],button') ? 1 : 0);
      sum.videos += [...e.querySelectorAll('video')].filter(visible).length;
      sum.reclaimed += Math.round(area(e.getBoundingClientRect()));
    }
    const now = list.filter((e) => !T.isHidden(e));
    now.forEach(T.hideEl);
    applied.set(id, [...(applied.get(id) || []), ...now]);
    return sum;
  }
  function revert(id) {
    const els = applied.get(id);
    applied.delete(id);
    (els || []).forEach(T.unhideEl);
    return { restored: els ? els.length : 0 };
  }

  /** Find a part of the page from words like "sidebar" or "related stories". */
  function findWords(words) {
    const bodyText = textLen(document.body);
    const syn = { sidebar: ['aside', 'side', 'rail'], related: ['recommend', 'more'], stories: ['story', 'articles'], header: ['masthead'], login: ['signin', 'sign-in'], ticker: ['breaking'], trending: ['popular'] };
    const stem = (w) => w.toLowerCase().replace(/(ies|s)$/, '');
    const wants = words.map((w) => [stem(w), ...(syn[w.toLowerCase()] || [])]);
    const score = (s) => { const l = s.toLowerCase(); return wants.filter((alts) => alts.some((a) => l.includes(a))).length / wants.length; };
    const best = [];
    for (const el of document.querySelectorAll('body *')) {
      if (/^(script|style|svg|path|link|meta|noscript)$/.test(el.localName)) continue;
      let s = score(`${el.id} ${el.getAttribute('class') || ''} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('role') || ''} ${el.localName} ${el.dataset?.testid || ''}`);
      let target = el;
      if (/^h[2-6]$/.test(el.localName) && el.textContent.length < 60 && score(el.textContent) === 1) {
        // A heading names the section around it.
        s = 1.2;
        target = el.closest('section,aside,[class*="module" i],[class*="widget" i]') || el.parentElement;
      }
      if (s < 1 || isTop(target)) continue;
      const r = target.getBoundingClientRect();
      if (r.width < 40 || r.height < 20 || !visible(target) || (isProtected(target, bodyText) && !target.matches('header,footer,nav,form'))) continue;
      best.push({ el: target, score: s + Math.min(area(r) / (innerWidth * innerHeight), 1) * 0.5 });
    }
    best.sort((a, b) => b.score - a.score);
    const top = best[0];
    return top ? { ref: toRef(top.el), ...T.describe(top.el) } : null;
  }

  // ================================================ hiding automatically

  const KIND = {
    newsletter: (el, t) => /newsletter|subscribe|sign ?-?up|join (our|the|us)|\d+ ?% off|discount|inbox|mailing list|first order|exclusive (offers|deals)/i.test(t) && !!el.querySelector('input[type="email"],input[name*="email" i],input[placeholder*="email" i],input[type="tel"],iframe') && !el.querySelector('input[type="password"]'),
    appbanner: (el, t) => /(open|use|get|download|continue|view|better|install)\b.{0,30}\b(in|on|the|our)\b.{0,20}\bapp\b/i.test(t) && t.length < 400,
    notifications: (el, t) => /(allow|enable|turn on|get|receive|send you|show).{0,30}notifications?|notifications?.{0,30}(allow|enable|turn on)/i.test(t) && t.length < 500,
    survey: (el, t) => /(take|short|quick|brief).{0,20}survey|how (likely|satisfied)|give (us )?(your )?feedback|rate your experience/i.test(t) && t.length < 900,
  };
  let lastUserAction = 0;
  for (const t of ['click', 'keydown']) window.addEventListener(t, (e) => { if (e.isTrusted) lastUserAction = Date.now(); }, { capture: true, passive: true });

  function floating() {
    // Elements that sit over the page are nearly always near the end of <body> or in a dialog.
    const out = [];
    const q = document.querySelectorAll('body > *, body > * > *, body > * > * > *, [role="dialog"], [role="alertdialog"], dialog[open], [aria-modal="true"], [class*="popup" i], [class*="modal" i], [class*="overlay" i], [class*="banner" i]');
    for (let i = 0; i < q.length && i < 4000; i++) {
      const cs = getComputedStyle(q[i]);
      if (cs.position !== 'fixed' && !(cs.position === 'absolute' && parseInt(cs.zIndex, 10) > 99) && cs.position !== 'sticky' && q[i].localName !== 'dialog') continue;
      if (cs.display === 'none' || !visible(q[i])) continue;
      out.push(q[i]);
    }
    return out.filter((e) => !out.some((o) => o !== e && o.contains(e)));
  }

  function hideKinds(kinds, hide) {
    let n = 0;
    if (Date.now() - lastUserAction < 1500) return 0; // the user probably opened it
    for (const el of floating()) {
      const t = (el.innerText || '').trim();
      const kind = kinds.find((k) => KIND[k] && KIND[k](el, t));
      if (!kind || el.matches('header,nav,main') || el.querySelector('main,h1 ~ article') || textLen(el) > 3000) continue;
      hide(el, `${kind} prompt`);
      n++;
      // The dimmed layer behind it, and the scroll lock it put on the page
      for (const o of floating()) {
        const r = o.getBoundingClientRect();
        if (area(r) > innerWidth * innerHeight * 0.8 && !(o.innerText || '').trim() && !o.querySelector('video,canvas,iframe')) hide(o, 'backdrop');
      }
      for (const e of [root(), document.body]) if (/hidden|clip/.test(getComputedStyle(e).overflowY)) e.style.setProperty('overflow', 'auto', 'important');
    }
    return n;
  }

  let auto = null;
  function startAuto({ ads, kinds }) {
    if (auto) { auto.kinds = kinds; auto.run(); return; }
    auto = { hidden: [], kinds, runs: 0, ms: 0, longest: 0 };
    const adsOn = ads && !AD_TOOLS.test(location.hostname) && !/\/(ads|adsmanager|campaigns)(\/|$)/i.test(location.pathname);
    let cost = 0;
    let runs = 0;
    let timer = 0;
    let dirty = false;
    const hide = (el, why) => {
      if (T.isHidden(el)) return;
      T.hideEl(el);
      auto.hidden.push({ el, why });
    };
    const run = () => {
      timer = 0;
      dirty = false;
      if (document.hidden) { dirty = true; return; }
      const t0 = performance.now();
      const before = auto.hidden.length;
      if (adsOn) for (const c of scan()) if (c.sure) hide(c.el, [...c.signs.values()].map((v) => v[1]).join('; '));
      if (auto.kinds.length) hideKinds(auto.kinds, hide);
      cost = performance.now() - t0;
      runs++;
      Object.assign(auto, { runs, ms: auto.ms + cost, longest: Math.max(auto.longest, cost) });
      if (auto.hidden.length > before) T.send({ type: 'detect:hidden', items: auto.hidden.slice(-30).map((h) => h.why), total: auto.hidden.length, ms: Math.round(cost) });
    };
    // Never spend more than about 2% of the time looking, and slow down on pages that keep changing.
    const plan = () => {
      if (timer) { dirty = true; return; }
      if (runs > 60) return;
      timer = setTimeout(() => requestIdleCallback(run, { timeout: 2000 }), Math.max(900 + runs * 60, cost * 50));
    };
    auto.run = run;
    auto.stop = () => { mo.disconnect(); clearTimeout(timer); };
    const mo = new MutationObserver((recs) => { if (recs.some((r) => r.addedNodes.length)) plan(); });
    mo.observe(document.body || root(), { childList: true, subtree: true });
    document.addEventListener('visibilitychange', () => { if (!document.hidden && dirty) plan(); });
    run();
  }
  function stopAuto() {
    if (!auto) return { restored: 0 };
    auto.stop();
    const n = auto.hidden.length;
    auto.hidden.forEach((h) => T.unhideEl(h.el));
    const { runs, ms, longest } = auto;
    auto = null;
    return { restored: n, runs, ms: Math.round(ms), longest: Math.round(longest) };
  }

  // ================================================================== UI

  let card = null;
  function showCard({ title, lines = [], buttons = [], tone = '', busy = false, timeout = 0 }) {
    const { root: r } = T.getUI();
    closeCard();
    const el = document.createElement('div');
    el.className = 'os-card ' + tone;
    el.setAttribute('role', 'status');
    const st = document.createElement('style');
    st.textContent = `.good b{color:#86dfa3}.bad b{color:#f4c45c}.bar{height:4px;border-radius:2px;background:#333c49;overflow:hidden;margin-top:13px}.bar i{display:block;height:100%;width:35%;background:#5b91ff;animation:os-m 1.2s ease-in-out infinite alternate}
      @keyframes os-m{to{transform:translateX(190%)}}@media(prefers-reduced-motion:reduce){.bar i{animation:none;width:100%}}`;
    el.appendChild(st);
    const b = document.createElement('b'); b.textContent = title; el.appendChild(b);
    for (const l of lines) { const p = document.createElement('p'); p.textContent = l; el.appendChild(p); }
    if (busy) { const d = document.createElement('div'); d.className = 'bar'; d.appendChild(document.createElement('i')); el.appendChild(d); }
    if (buttons.length) {
      const row = document.createElement('div'); row.className = 'bt';
      for (const { label, run } of buttons) {
        const k = document.createElement('button'); k.textContent = label;
        k.addEventListener('click', (e) => { if (e.isTrusted) run(); });
        row.appendChild(k);
      }
      el.appendChild(row);
    } else if (!busy) {
      timeout = timeout || 7000;
    }
    if (!busy) {
      const x = document.createElement('button'); x.className = 'x'; x.textContent = '✕'; x.setAttribute('aria-label', 'Close');
      x.addEventListener('click', closeCard); el.appendChild(x);
    }
    r.appendChild(el);
    card = { el, t: timeout ? setTimeout(closeCard, timeout) : 0 };
  }
  function closeCard() { if (card) { clearTimeout(card.t); card.el.remove(); card = null; } }

  /** Buttons arrive from the worker as { label, method, params }. */
  const fromWorker = (c) => showCard({
    ...c,
    buttons: (c.buttons || []).map((b) => ({
      label: b.label,
      run: async () => {
        if (b.method === 'close') return closeCard();
        if (b.method === 'pick') return pickAd();
        if (b.method === 'picker') { closeCard(); return T.startPicker(null); }
        if (!b.keep) showCard({ title: b.wait || 'Working…', busy: true });
        try {
          const r = await T.rpc(b.method, b.params);
          if (b.done) showCard({ title: b.done, tone: 'good' });
          return r;
        } catch (e) { showCard({ title: 'That didn’t work', lines: [String(e.message || e)], tone: 'bad' }); }
      },
    })),
  });

  let picking = null;
  /** "Click the ad": the highlight snaps to the whole ad, not the bit under the pointer. */
  function pickAd() {
    if (picking) return;
    const { root: r } = T.getUI();
    const known = scan();
    const shield = T.makeShield();
    const hl = T.box({ left: 0, top: 0, width: 0, height: 0 });
    hl.style.display = 'none';
    r.appendChild(hl);
    const bodyText = textLen(document.body);
    const snap = (el) => {
      if (!el) return null;
      const k = known.find((c) => c.el.contains(el));
      if (k) return k.el;
      const b = boxAround(el, bodyText);
      return isProtected(b, bodyText) ? null : b;
    };
    let cur = null;
    const move = (e) => {
      cur = snap(T.under(e.clientX, e.clientY));
      const q = cur ? cur.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
      Object.assign(hl.style, { display: cur ? '' : 'none', left: q.left + 'px', top: q.top + 'px', width: q.width + 'px', height: q.height + 'px' });
    };
    const stop = () => { shield.remove(); hl.remove(); document.removeEventListener('keydown', key, true); picking = null; };
    const key = (e) => { if (e.key === 'Escape') { stop(); closeCard(); } };
    shield.addEventListener('mousemove', move);
    shield.addEventListener('click', async (e) => {
      move(e);
      if (!cur) return;
      const ref = toRef(cur);
      stop();
      showCard({ title: 'Removing it and checking the page…', busy: true });
      try { await T.rpc('removeAd', { ref, card: true }); } catch (err) { showCard({ title: 'That didn’t work', lines: [String(err.message || err)], tone: 'bad' }); }
    });
    document.addEventListener('keydown', key, true);
    picking = { stop };
    showCard({ title: 'Click the ad', lines: ['Point at it and click. Press Esc to cancel.'], buttons: [{ label: 'Cancel', run: () => { stop(); closeCard(); } }] });
  }

  // ============================================================ messages

  chrome.runtime.onMessage.addListener((msg, _s, reply) => {
    if (!msg || typeof msg.type !== 'string' || !msg.type.startsWith('detect:')) return;
    try {
      switch (msg.type) {
        case 'detect:scan': reply({ url: location.href, ads: scan().filter((c) => c.score >= (msg.min || 2.5)).slice(0, 40).map(publicView) }); return;
        case 'detect:rules': {
          const el = msg.ref ? refs.get(msg.ref) : T.elementsFor(String(msg.selector || ''))[0];
          if (!el || !el.isConnected) { reply({ error: 'That element is no longer on the page.' }); return; }
          reply({ rules: isProtected(el, textLen(document.body)) && !msg.force ? [] : rulesFor(el), about: T.describe(el) });
          return;
        }
        case 'detect:apply': reply(apply(msg.id, msg.selectors)); return;
        case 'detect:revert': reply(revert(msg.id)); return;
        case 'detect:stillThere': {
          const el = refs.get(msg.ref);
          reply({ visible: !!el && el.isConnected && visible(el), again: scan().some((c) => c.score >= 4.5 && !T.isHidden(c.el) && msg.box && Math.abs(c.el.getBoundingClientRect().top + scrollY - msg.box.y) < 40 && Math.abs(c.el.getBoundingClientRect().left + scrollX - msg.box.x) < 40) });
          return;
        }
        case 'detect:count': reply({ counts: msg.selectors.map((s) => { try { return T.elementsFor(s).length; } catch { return -1; } }) }); return;
        case 'detect:hiding': // which of these selectors match something here?
          reply({ selectors: msg.selectors.filter((s) => { try { return T.elementsFor(s).length > 0; } catch { return false; } }) });
          return;
        case 'detect:tokens': {
          const t = new Set();
          for (const el of document.querySelectorAll('[id],[class]')) { if (el.id) t.add('#' + el.id); for (const c of el.classList) t.add('.' + c); }
          reply({ tokens: [...t].slice(0, 20000) });
          return;
        }
        case 'detect:words': reply({ found: findWords(msg.words) }); return;
        case 'detect:health': reply(health()); return;
        case 'detect:card': if (msg.card) fromWorker(msg.card); else closeCard(); reply({ ok: true }); return;
        case 'detect:pick': pickAd(); reply({ ok: true }); return;
        case 'detect:auto': startAuto(msg); reply({ ok: true }); return;
        case 'detect:stopAuto': reply(stopAuto()); return;
        default: return;
      }
    } catch (e) { reply({ error: String(e.message || e) }); }
  });
})();
