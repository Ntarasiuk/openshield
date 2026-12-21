// OpenShield content script (isolated world, every frame, document_start).
//  1. asks the service worker for this frame's cosmetic filters (CSS is
//     injected by the worker with origin USER so pages can't override it)
//  2. streams id/class tokens seen in the DOM so generic filters apply lazily
//  3. runs procedural filters (:has-text, :upward, :remove, ...)
//  4. element picker ("Block element…")
//  5. page inspection endpoints used by agents (inspect / query / highlight)
(() => {
  'use strict';
  if (window.__openshieldCS) return;
  window.__openshieldCS = true;

  const send = (msg) => chrome.runtime.sendMessage(msg).catch(() => null);
  const rpc = async (method, params) => {
    const r = await send({ type: 'rpc', method, params });
    if (!r) throw new Error('No response');
    if (r.error) throw new Error(r.error);
    return r.result;
  };

  let active = false;
  let pageHost = location.hostname;

  // ============================================================ init

  send({ type: 'cs:init', url: location.href }).then((r) => {
    if (!r || !r.active) return;
    active = true;
    if (r.host) pageHost = r.host;
    if (r.genericHide) startTokenScanner();
    if (r.procedural && r.procedural.length) startProcedural(r.procedural);
    if (r.overlayGuard) startOverlayGuard();
    if (r.detect && window === top) whenIdle(() => send({ type: 'cs:detect' }));
    if (r.job && window === top) send({ type: 'cs:job' });
  });

  /** After load, when the browser has nothing better to do. */
  function whenIdle(fn) {
    let started = false;
    const go = () => { if (!started) { started = true; setTimeout(() => requestIdleCallback(fn, { timeout: 3000 }), 400); } };
    if (document.readyState === 'complete') { go(); return; }
    window.addEventListener('load', go, { once: true });
    // One slow ad can hold up "load" for a long time.
    const cap = () => setTimeout(go, 3000);
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', cap, { once: true }); else cap();
  }

  // Script errors since load: one of the signs that a page is broken.
  let pageErrors = 0;
  window.addEventListener('error', (e) => { if (e instanceof ErrorEvent) pageErrors++; }, true);

  // ================================= pop-ups & click-hijacking overlays

  // Reports from popup-guard-main.js (MAIN world) -> service worker -> top-frame notice.
  document.addEventListener('openshield:popup-blocked', (e) => {
    let d;
    try { d = JSON.parse(e.detail); } catch { return; }
    send({ type: 'popup:blocked', kind: 'popup', url: String(d.url || ''), how: String(d.how || ''), page: location.href });
  });

  function isTransparent(el, cs) {
    if (parseFloat(cs.opacity) < 0.15) return true;
    const bg = cs.backgroundColor;
    const clearBg = bg === 'transparent' || /rgba\(.*,\s*0(\.0+)?\)$/.test(bg);
    if (!clearBg || cs.backgroundImage !== 'none') return false;
    const hasContent = (el.innerText || '').trim().length > 0 ||
      el.querySelector('img,video,canvas,svg,iframe,picture,input,button,textarea,select');
    return !hasContent;
  }

  function crossSiteLink(el) {
    const a = el.closest('a[href]') || el.querySelector(':scope > a[href]');
    if (!a) return false;
    try {
      const h = new URL(a.href, location.href).hostname;
      const base = (x) => x.split('.').slice(-2).join('.');
      return /^https?:/.test(a.href) && base(h) !== base(location.hostname);
    } catch { return false; }
  }

  /** A page-covering element that exists only to catch clicks. */
  function findOverlay(target) {
    const vp = innerWidth * innerHeight;
    for (let el = target, i = 0; el && el.nodeType === 1 && el !== document.body && el !== document.documentElement && i < 6; el = el.parentElement, i++) {
      if (el === (ui && ui.host)) return null;
      const cs = getComputedStyle(el);
      const fixed = cs.position === 'fixed';
      const pageAbsolute = cs.position === 'absolute' && (!el.offsetParent || el.offsetParent === document.body || el.offsetParent === document.documentElement);
      if (!fixed && !pageAbsolute) continue;
      const r = el.getBoundingClientRect();
      if (r.width * r.height < vp * (fixed ? 0.4 : 0.6)) continue;
      if (el.querySelector('video') || (el.parentElement && el.parentElement.querySelector(':scope > video'))) continue;
      if (isTransparent(el, cs) || (fixed && crossSiteLink(el))) return el;
    }
    return null;
  }

  function startOverlayGuard() {
    let swallowing = false;
    let removed = [];
    const SEQ = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'auxclick', 'touchstart', 'touchend', 'contextmenu'];
    const stop = (e) => { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); };
    const onEvent = (e) => {
      if (!e.isTrusted) return;
      if (e.type === 'pointerdown' || e.type === 'touchstart' || (e.type === 'mousedown' && !swallowing)) {
        removed = [];
        let ov = findOverlay(e.target);
        if (!ov) { swallowing = false; return; }
        // Peel off every stacked overlay under the pointer.
        const pt = e.touches ? e.touches[0] : e;
        for (let n = 0; ov && n < 6; n++) {
          ov.style.setProperty('display', 'none', 'important');
          ov.style.setProperty('pointer-events', 'none', 'important');
          removed.push(ov);
          const under = document.elementFromPoint(pt.clientX, pt.clientY);
          ov = under ? findOverlay(under) : null;
        }
        swallowing = true;
        stop(e);
        send({ type: 'popup:blocked', kind: 'overlay', url: '', how: `removed ${removed.length} invisible click-catching overlay${removed.length > 1 ? 's' : ''}`, page: location.href });
        return;
      }
      if (!swallowing) return;
      stop(e);
      if (e.type === 'click' || e.type === 'touchend' || e.type === 'contextmenu' || e.type === 'auxclick') {
        swallowing = false;
        // Deliver the click to what the user actually aimed at.
        if (e.type === 'click') {
          const under = document.elementFromPoint(e.clientX, e.clientY);
          if (under && under !== document.documentElement) { try { under.click(); } catch { /* ignore */ } }
        }
      }
    };
    for (const t of SEQ) window.addEventListener(t, onEvent, { capture: true });
  }

  function popupNotice(d) {
    const { root } = getUI();
    root.querySelector('.pnotice')?.remove();
    const n = document.createElement('div');
    n.className = 'pnotice';
    const title = d.kind === 'overlay' ? 'Removed an invisible ad layer' : 'Blocked a pop-up';
    n.innerHTML = '<div class="pt"></div><div class="pu"></div><div class="pb"></div>';
    n.querySelector('.pt').textContent = title;
    n.querySelector('.pu').textContent = d.kind === 'overlay' ? 'Your click went to the page instead.' : (d.url && d.url !== 'about:blank' ? d.url : d.how);
    const btns = n.querySelector('.pb');
    const mk = (label, fn, primary) => {
      const b = document.createElement('button');
      b.textContent = label;
      if (primary) b.className = 'primary';
      b.addEventListener('click', fn);
      btns.appendChild(b);
    };
    if (d.kind === 'popup' && /^https?:/.test(d.url || '')) {
      mk('Open anyway', () => { send({ type: 'popup:open', url: d.url }); n.remove(); });
    }
    mk('Allow on this site', async () => {
      try { await rpc('allowPopupsOn', { host: location.hostname }); } catch { /* ignore */ }
      n.querySelector('.pu').textContent = 'Pop-ups allowed here. Reload to apply.';
      btns.remove();
      setTimeout(() => n.remove(), 2500);
    });
    const x = document.createElement('button');
    x.className = 'x'; x.textContent = '✕'; x.setAttribute('aria-label', 'Close');
    x.addEventListener('click', () => n.remove());
    n.appendChild(x);
    root.appendChild(n);
    clearTimeout(popupNotice.t);
    popupNotice.t = setTimeout(() => n.remove(), 7000);
  }

  // ============================================== generic token scanner

  function startTokenScanner() {
    const seen = new Set();
    let pending = new Set();
    let timer = 0;
    let first = true;

    const flush = () => {
      timer = 0;
      if (!pending.size) return;
      const tokens = [...pending].slice(0, 8000);
      pending = new Set([...pending].slice(8000));
      send({ type: 'cs:generic', tokens, url: location.href });
      if (pending.size) schedule();
    };
    const schedule = () => {
      if (timer) return;
      timer = setTimeout(flush, first ? 0 : 60);
      first = false;
    };
    const addEl = (el) => {
      if (el.id) {
        const t = '#' + el.id;
        if (!seen.has(t)) { seen.add(t); pending.add(t); }
      }
      const cl = el.classList;
      if (cl) {
        for (let i = 0; i < cl.length; i++) {
          const t = '.' + cl[i];
          if (!seen.has(t)) { seen.add(t); pending.add(t); }
        }
      }
    };
    const scan = (root) => {
      if (root.nodeType !== 1) return;
      addEl(root);
      const all = root.querySelectorAll('[id],[class]');
      for (let i = 0; i < all.length; i++) addEl(all[i]);
    };

    scan(document.documentElement);
    schedule();
    new MutationObserver((records) => {
      for (const r of records) {
        if (r.type === 'attributes') addEl(r.target);
        else for (const n of r.addedNodes) if (n.nodeType === 1) scan(n);
      }
      if (pending.size) schedule();
    }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['id', 'class'] });
  }

  // ================================================= procedural filters

  const OPS = new Set(['has-text', 'upward', 'remove', 'matches-path', 'min-text-length', 'matches-css',
    'matches-attr', 'remove-attr', 'remove-class', 'if', 'if-not', 'has', 'not']);
  const PROC_RE = /:(has-text|upward|remove|matches-path|min-text-length|matches-css|matches-attr|remove-attr|remove-class|if|if-not)\(/;

  function readArg(s, i) {
    // s[i] is just after '('; returns [arg, indexAfterClosingParen]
    let depth = 1;
    let quote = '';
    let j = i;
    for (; j < s.length; j++) {
      const c = s[j];
      if (quote) { if (c === '\\') j++; else if (c === quote) quote = ''; continue; }
      if (c === '"' || c === "'") { quote = c; continue; }
      if (c === '\\') { j++; continue; }
      if (c === '(') depth++;
      else if (c === ')') { depth--; if (depth === 0) break; }
    }
    return [s.slice(i, j), j + 1];
  }

  function compileProcedural(sel) {
    const steps = [];
    let css = '';
    let i = 0;
    let depth = 0;
    while (i < sel.length) {
      const c = sel[i];
      if (c === '(') depth++;
      if (c === ')') depth--;
      if (c === ':' && depth === 0) {
        const m = /^:([a-z-]+)\(/.exec(sel.slice(i));
        if (m && OPS.has(m[1])) {
          const [arg, next] = readArg(sel, i + m[0].length);
          const name = m[1];
          const nativeOk = (name === 'has' || name === 'not') && !PROC_RE.test(arg);
          if (nativeOk) { css += sel.slice(i, next); i = next; continue; }
          if (css.trim() || css.startsWith(' ')) steps.push({ op: 'css', arg: css });
          css = '';
          if (name === 'has' || name === 'if') steps.push({ op: 'has', arg: compileProcedural(arg.trim()) });
          else if (name === 'not' || name === 'if-not') steps.push({ op: 'not', arg: compileProcedural(arg.trim()) });
          else steps.push({ op: name, arg: arg.trim() });
          i = next;
          continue;
        }
      }
      css += c;
      i++;
    }
    if (css) steps.push({ op: 'css', arg: css });
    return steps;
  }

  function textMatcher(arg) {
    let a = arg.replace(/^(['"])(.*)\1$/, '$2');
    const m = /^\/(.+)\/([imsu]*)$/.exec(a);
    if (m) { try { const re = new RegExp(m[1], m[2]); return (s) => re.test(s); } catch { return () => false; } }
    return (s) => s.includes(a);
  }

  function runSteps(steps, roots, actions) {
    let set = roots;
    for (let k = 0; k < steps.length; k++) {
      const { op, arg } = steps[k];
      const next = [];
      switch (op) {
        case 'css': {
          const s = arg;
          for (const el of set) {
            try {
              if (el === document) { next.push(...document.querySelectorAll(s.trim())); continue; }
              if (/^\s|^[>+~]/.test(s)) next.push(...el.querySelectorAll(':scope' + (/^\s/.test(s) ? s : ' ' + s)));
              else if (el.matches(s) || el.matches('*' + s)) next.push(el);
            } catch { return []; }
          }
          break;
        }
        case 'has-text': { const m = textMatcher(arg); for (const el of set) if (el !== document && m(el.textContent || '')) next.push(el); break; }
        case 'min-text-length': { const n = parseInt(arg, 10) || 0; for (const el of set) if ((el.textContent || '').length >= n) next.push(el); break; }
        case 'upward': {
          const n = /^\d+$/.test(arg) ? parseInt(arg, 10) : 0;
          for (const el of set) {
            if (el === document) continue;
            let p = el;
            if (n) { for (let j = 0; j < n && p; j++) p = p.parentElement; }
            else { try { p = el.parentElement && el.parentElement.closest(arg); } catch { p = null; } }
            if (p && p !== document.documentElement && p !== document.body) next.push(p);
          }
          break;
        }
        case 'matches-path': {
          const m = textMatcher(arg);
          if (!m(location.pathname + location.search)) return [];
          next.push(...set);
          break;
        }
        case 'matches-css': {
          const mm = /^([\w-]+)\s*:\s*(.+)$/.exec(arg);
          if (!mm) return [];
          const m = textMatcher(mm[2].trim());
          for (const el of set) { if (el !== document && m(getComputedStyle(el).getPropertyValue(mm[1]))) next.push(el); }
          break;
        }
        case 'matches-attr': {
          const mm = /^(["']?)(.+?)\1(?:=(["']?)(.*)\3)?$/.exec(arg);
          if (!mm) return [];
          const nm = textMatcher(mm[2]);
          const vm = mm[4] !== undefined ? textMatcher(mm[4]) : null;
          for (const el of set) {
            if (el === document) continue;
            for (const at of el.attributes) if (nm(at.name) && (!vm || vm(at.value))) { next.push(el); break; }
          }
          break;
        }
        case 'has': for (const el of set) if (el !== document && runSteps(prefixScope(arg), [el], null).length) next.push(el); break;
        case 'not': for (const el of set) if (el !== document && !runSteps(prefixScope(arg), [el], null).length) next.push(el); break;
        case 'remove': if (actions) actions.type = 'remove'; next.push(...set); break;
        case 'remove-attr': if (actions) { actions.type = 'remove-attr'; actions.arg = arg; } next.push(...set); break;
        case 'remove-class': if (actions) { actions.type = 'remove-class'; actions.arg = arg; } next.push(...set); break;
        default: return [];
      }
      set = next;
      if (!set.length) return set;
    }
    return set;
  }

  function prefixScope(steps) {
    // inside :has(...) a leading CSS step is relative to the element
    if (steps.length && steps[0].op === 'css' && !/^\s|^[>+~]/.test(steps[0].arg)) {
      return [{ op: 'css', arg: ' ' + steps[0].arg }, ...steps.slice(1)];
    }
    return steps;
  }

  const hiddenByUs = new WeakMap(); // element -> [display, priority] it had
  function hideEl(el) {
    if (hiddenByUs.has(el)) return;
    hiddenByUs.set(el, [el.style.getPropertyValue('display'), el.style.getPropertyPriority('display')]);
    el.style.setProperty('display', 'none', 'important');
  }
  function unhideEl(el) {
    const prev = hiddenByUs.get(el);
    if (!prev) return;
    hiddenByUs.delete(el);
    if (prev[0]) el.style.setProperty('display', prev[0], prev[1]); else el.style.removeProperty('display');
  }

  function startProcedural(selectors) {
    const compiled = [];
    for (const s of selectors) {
      try { compiled.push(compileProcedural(s)); } catch { /* skip bad filter */ }
    }
    const apply = () => {
      for (const steps of compiled) {
        const action = { type: 'hide' };
        let roots = [document];
        let st = steps;
        if (st.length && st[0].op !== 'css') roots = [document.documentElement];
        let els;
        try { els = runSteps(st, roots, action); } catch { continue; }
        for (const el of els) {
          if (action.type === 'remove') el.remove();
          else if (action.type === 'remove-attr') for (const a of action.arg.split('|')) el.removeAttribute(a.trim());
          else if (action.type === 'remove-class') el.classList.remove(...action.arg.split('|').map((c) => c.trim()));
          else hideEl(el);
        }
      }
    };
    let t = 0;
    let last = 0;
    const schedule = () => {
      if (t) return;
      const wait = Math.max(0, 100 - (Date.now() - last));
      t = setTimeout(() => { t = 0; last = Date.now(); apply(); }, wait);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', apply, { once: true });
    else apply();
    new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  }

  // ====================================================== selector helpers

  const looksRandom = (t) =>
    /\d{4,}/.test(t) || /^(css|sc|jsx|styled|emotion|svelte|tw)-/i.test(t) ||
    (t.length >= 7 && /\d/.test(t) && /[a-z]/i.test(t) && !/[-_]/.test(t)) || /^[a-f0-9]{8,}$/i.test(t);

  function uniqueIn(sel, el) {
    try { const n = document.querySelectorAll(sel); return n.length === 1 && n[0] === el; } catch { return false; }
  }

  function partFor(el) {
    let p = el.localName;
    if (el.id && !looksRandom(el.id)) return p + '#' + CSS.escape(el.id);
    const classes = [...el.classList].filter((c) => !looksRandom(c) && c.length < 40).slice(0, 2);
    if (classes.length) p += classes.map((c) => '.' + CSS.escape(c)).join('');
    return p;
  }

  function cssPath(el) {
    if (el.id && !looksRandom(el.id)) {
      const s = '#' + CSS.escape(el.id);
      if (uniqueIn(s, el)) return s;
    }
    const parts = [];
    let cur = el;
    for (let depth = 0; cur && cur.nodeType === 1 && cur !== document.documentElement && depth < 6; depth++) {
      let part = partFor(cur);
      parts.unshift(part);
      const sel = parts.join(' > ');
      if (uniqueIn(sel, el)) return sel;
      if (part.includes('#')) break;
      const parent = cur.parentElement;
      if (parent) {
        const same = [...parent.children].filter((c) => c.localName === cur.localName);
        if (same.length > 1) {
          parts[0] = part + `:nth-of-type(${same.indexOf(cur) + 1})`;
          if (uniqueIn(parts.join(' > '), el)) return parts.join(' > ');
        }
      }
      cur = parent;
    }
    return parts.join(' > ');
  }

  /** A "generic" selector: classes only, matches siblings of the same kind. */
  function classSelector(el) {
    const p = partFor(el);
    return p !== el.localName ? p : null;
  }

  function describe(el) {
    const r = el.getBoundingClientRect();
    return {
      tag: el.localName,
      id: el.id || undefined,
      classes: el.classList.length ? [...el.classList].slice(0, 8) : undefined,
      selector: cssPath(el),
      genericSelector: classSelector(el) || undefined,
      size: { w: Math.round(r.width), h: Math.round(r.height) },
      position: { x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY) },
      visible: r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden',
      text: (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 120) || undefined,
      src: el.src || el.getAttribute('data-src') || undefined,
      href: el.href || undefined,
    };
  }

  // ================================================ agent: inspect page

  const AD_TOKEN = /(^|[\s_-])(ads?|advert\w*|sponsor\w*|promo(ted|tion)?|banner|dfp|gpt|adsense|adslot|adunit|ad-?container|taboola|outbrain|teads|mgid|revcontent|criteo|prebid|native-ad|commercial|affiliate)([\s_-]|$)|^ad[A-Z_-]|Ad(Slot|Unit|Container|Wrapper|Banner)/;
  const AD_LABEL = /^(advertisement|advertisements|sponsored|sponsored content|promoted|ad|ads|paid content|partner content|anzeige|publicité|publicidad|pubblicità|werbung|reklama)$/i;

  function inspect(max) {
    const cands = new Map();
    const add = (el, reason) => {
      if (!el || el === document.body || el === document.documentElement) return;
      const r = el.getBoundingClientRect();
      if (r.width < 20 || r.height < 15) return;
      const prev = cands.get(el);
      if (prev) { if (!prev.reasons.includes(reason)) prev.reasons.push(reason); return; }
      cands.set(el, { reasons: [reason] });
    };

    for (const f of document.querySelectorAll('iframe')) {
      let host = '';
      try { host = new URL(f.src, location.href).hostname; } catch { /* ignore */ }
      if (host && host !== location.hostname) add(f, `third-party iframe (${host})`);
      else if (!f.src || f.src === 'about:blank') add(f, 'script-filled iframe');
    }
    for (const el of document.querySelectorAll('[id],[class]')) {
      const tok = (el.id || '') + ' ' + (typeof el.className === 'string' ? el.className : '');
      if (AD_TOKEN.test(tok)) add(el, 'ad-like id/class');
    }
    for (const el of document.querySelectorAll('[data-ad],[data-ad-slot],[data-ad-client],[data-google-query-id],[data-adunit],[data-ad-unit],ins.adsbygoogle,[aria-label*="dvertis" i]')) {
      add(el, 'ad attributes');
    }
    // Small "Advertisement"/"Sponsored" labels -> the container around them
    const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
    let n;
    let count = 0;
    while ((n = walker.nextNode()) && count < 20000) {
      count++;
      const t = n.nodeValue.trim();
      if (t.length > 0 && t.length < 30 && AD_LABEL.test(t)) {
        let c = n.parentElement;
        for (let i = 0; i < 4 && c && c.parentElement; i++) {
          const r = c.getBoundingClientRect();
          if (r.height > 60 && r.width > 100) break;
          c = c.parentElement;
        }
        add(c, `labelled "${t}"`);
      }
    }
    // Big fixed overlays: cookie walls, anti-adblock walls, interstitials
    const vw = innerWidth * innerHeight;
    for (const el of document.querySelectorAll('body *')) {
      const cs = getComputedStyle(el);
      if ((cs.position === 'fixed' || cs.position === 'sticky') && cs.display !== 'none' && cs.visibility !== 'hidden') {
        const r = el.getBoundingClientRect();
        if (r.width * r.height > vw * 0.25 && parseInt(cs.zIndex || '0', 10) > 10) add(el, 'large fixed overlay');
        else if (r.height > 40 && r.height < 300 && r.width > innerWidth * 0.6 && (r.bottom >= innerHeight - 2 || r.top <= 2) && cs.position === 'fixed') add(el, 'sticky bar');
      }
    }

    // Drop candidates nested inside other candidates (keep outermost).
    const els = [...cands.keys()];
    const outer = els.filter((el) => !els.some((o) => o !== el && o.contains(el)));
    const list = outer.map((el) => ({ ...describe(el), reasons: cands.get(el).reasons }))
      .sort((a, b) => b.size.w * b.size.h - a.size.w * a.size.h)
      .slice(0, max);
    return {
      url: location.href,
      host: location.hostname,
      title: document.title,
      viewport: { w: innerWidth, h: innerHeight },
      scroll: { y: Math.round(scrollY), height: document.documentElement.scrollHeight },
      bodyOverflowHidden: !!document.body && getComputedStyle(document.body).overflow === 'hidden',
      candidates: list,
      hint: 'To hide one: addFilters([`' + location.hostname.replace(/^www\./, '') + '##<selector>`]). Prefer genericSelector when it is specific enough; verify with querySelector first.',
    };
  }

  /** Elements matching a CSS or procedural selector. Throws on invalid CSS. */
  function elementsFor(selector) {
    if (!PROC_RE.test(selector)) return [...document.querySelectorAll(selector)];
    const steps = compileProcedural(selector);
    return [...new Set(runSteps(steps, steps[0] && steps[0].op !== 'css' ? [document.documentElement] : [document], { type: 'hide' }))];
  }

  function query(selector, limit) {
    if (PROC_RE.test(selector)) {
      const els = elementsFor(selector);
      return { selector, procedural: true, count: els.length, matches: els.slice(0, limit).map(describe) };
    }
    let els;
    try { els = [...document.querySelectorAll(selector)]; } catch (e) { return { selector, error: 'Invalid selector: ' + e.message }; }
    return { selector, count: els.length, matches: els.slice(0, limit).map(describe) };
  }

  // ======================================================= overlay UI

  let ui = null;
  function getUI() {
    if (ui) return ui;
    const host = document.createElement('openshield-ui');
    host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `
      <style>
        :host { all: initial; }
        .box { position: fixed; border: 2px solid #2f6fed; background: rgba(47,111,237,.2); pointer-events: none; box-sizing: border-box; border-radius: 4px; transition: all .06s; }
        .shield { position: fixed; inset: 0; pointer-events: auto; cursor: crosshair; }
        .box.hl { border-color: #d29922; background: rgba(210,153,34,.2); }
        .panel, .pnotice, .os-card { position: fixed; right: 16px; width: 348px; max-width: calc(100vw - 32px); box-sizing: border-box; pointer-events: auto; padding: 16px;
          font: 13px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; background: #12161d; color: #eef1f5; border-radius: 12px; box-shadow: 0 0 0 1px rgba(255,255,255,.14), 0 10px 30px rgba(0,0,0,.35); }
        .panel { bottom: 16px; width: 380px; } .pnotice, .os-card { top: 16px; }
        .panel h3, .pt, .os-card b { display: block; margin: 0 0 3px; padding-right: 26px; font-size: 15px; font-weight: 650; line-height: 1.35; }
        .panel p, .pu, .os-card p { margin: 0; color: #b3bcc8; overflow-wrap: anywhere; }
        .pu { max-height: 3em; overflow: hidden; }
        textarea { width: 100%; box-sizing: border-box; height: 64px; margin-top: 12px; padding: 9px 10px; resize: vertical; background: #1d232c; color: #eef1f5; border: 1px solid #76808e; border-radius: 8px; font: 12px/1.5 ui-monospace, Menlo, monospace; }
        .row, .pb, .bt { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; align-items: center; }
        button { font: inherit; font-weight: 600; min-height: 34px; padding: 6px 12px; border-radius: 8px; border: 1px solid #76808e; background: transparent; color: #eef1f5; cursor: pointer; }
        button:hover { background: #262d38; }
        button.primary, .bt button:first-child { background: #2563eb; border-color: #2563eb; color: #fff; }
        button.primary:hover, .bt button:first-child:hover { background: #1d55d0; }
        button.x { position: absolute; right: 8px; top: 8px; min-height: 0; width: 30px; height: 30px; padding: 0; border: 0; color: #b3bcc8; }
        button:focus-visible, textarea:focus-visible { outline: 2px solid #8db4ff; outline-offset: 2px; }
        .count { font-size: 12px; color: #b3bcc8; }
        .count b { color: #eef1f5; }
        .toast { position: fixed; left: 50%; top: 20px; transform: translateX(-50%); background: #12161d; color: #eef1f5; padding: 11px 16px; border-radius: 10px; box-shadow: 0 0 0 1px rgba(255,255,255,.14), 0 10px 30px rgba(0,0,0,.35); font: 600 13px system-ui, sans-serif; pointer-events: none; }
      </style>`;
    (document.documentElement || document.body).appendChild(host);
    ui = { host, root };
    return ui;
  }

  function box(rect, cls = '') {
    const b = document.createElement('div');
    b.className = 'box ' + cls;
    Object.assign(b.style, { left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', height: rect.height + 'px' });
    return b;
  }

  function makeShield() {
    const s = document.createElement('div');
    s.className = 'shield';
    getUI().root.appendChild(s);
    return s;
  }

  /** The page's own element at a point, looking through our interface. */
  function under(x, y) {
    return document.elementsFromPoint(x, y).find((el) => el !== ui?.host && el !== document.documentElement && el !== document.body) || null;
  }

  function toast(text) {
    const { root } = getUI();
    const t = document.createElement('div');
    t.className = 'toast';
    t.textContent = text;
    root.appendChild(t);
    setTimeout(() => t.remove(), 2200);
  }

  function highlight(selector, seconds) {
    const r = query(selector, 200);
    if (r.error) return r;
    const { root } = getUI();
    const els = PROC_RE.test(selector) ? [] : [...document.querySelectorAll(selector)].slice(0, 200);
    const boxes = els.map((el) => box(el.getBoundingClientRect(), 'hl'));
    boxes.forEach((b) => root.appendChild(b));
    if (els[0]) els[0].scrollIntoView({ block: 'center', behavior: 'smooth' });
    setTimeout(() => boxes.forEach((b) => b.remove()), seconds * 1000);
    return { selector, count: r.count };
  }

  // ========================================================= picker

  let lastContextTarget = null;
  document.addEventListener('contextmenu', (e) => { lastContextTarget = e.target; }, true);

  let picker = null;
  function startPicker(initial) {
    if (picker) return;
    const { root } = getUI();
    // A layer over the page, so clicks inside ad iframes reach us and the page never sees them.
    const shield = makeShield();
    const hover = box({ left: 0, top: 0, width: 0, height: 0 });
    root.appendChild(hover);
    const panel = document.createElement('div');
    panel.className = 'panel';
    panel.innerHTML = `
      <h3>Block an element</h3>
      <p>Click an element on the page. Use ↑ / ↓ to widen or narrow. Esc to cancel.</p>
      <textarea spellcheck="false" placeholder="Hover and click an element…"></textarea>
      <div class="row">
        <button data-a="up" title="Select parent">↑ Wider</button>
        <button data-a="down" title="Select child">↓ Narrower</button>
        <span class="count"></span>
      </div>
      <div class="row">
        <button data-a="cancel">Cancel</button>
        <button data-a="preview">Preview</button>
        <button data-a="block" class="primary">Block</button>
      </div>`;
    root.appendChild(panel);
    const ta = panel.querySelector('textarea');
    const count = panel.querySelector('.count');
    let target = null;
    let locked = false;
    let previewing = [];

    const showFor = (el) => {
      if (!el) return;
      const r = el.getBoundingClientRect();
      Object.assign(hover.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
    };
    const select = (el) => {
      if (!el || el === document.documentElement || el === document.body) return;
      target = el;
      locked = true;
      showFor(el);
      const sel = classSelector(el) && document.querySelectorAll(classSelector(el)).length <= 3 ? classSelector(el) : cssPath(el);
      ta.value = sel;
      updateCount();
    };
    const updateCount = () => {
      try {
        const n = document.querySelectorAll(ta.value.trim()).length;
        count.innerHTML = `matches <b>${n}</b> element${n === 1 ? '' : 's'}`;
      } catch {
        count.textContent = PROC_RE.test(ta.value) ? 'procedural filter' : 'invalid selector';
      }
    };
    const onMove = (e) => {
      if (locked) return;
      const el = under(e.clientX, e.clientY);
      if (el) { target = el; showFor(el); }
    };
    const onClick = (e) => {
      locked = false;
      select(under(e.clientX, e.clientY));
    };
    const onKey = (e) => {
      if (e.key === 'Escape') stop();
    };
    const clearPreview = () => { previewing.forEach(([el, v]) => { el.style.display = v; }); previewing = []; };
    const stop = () => {
      clearPreview();
      shield.remove();
      document.removeEventListener('keydown', onKey, true);
      hover.remove();
      panel.remove();
      picker = null;
    };
    panel.addEventListener('click', async (e) => {
      const a = e.target.closest('button') && e.target.closest('button').dataset.a;
      if (!a) return;
      if (a === 'cancel') stop();
      if (a === 'up' && target && target.parentElement) select(target.parentElement);
      if (a === 'down' && target && target.firstElementChild) select(target.firstElementChild);
      if (a === 'preview') {
        if (previewing.length) { clearPreview(); return; }
        try { for (const el of document.querySelectorAll(ta.value.trim())) { previewing.push([el, el.style.display]); el.style.display = 'none'; } } catch { /* invalid */ }
      }
      if (a === 'block') {
        const sel = ta.value.trim();
        if (!sel) return;
        const filter = `${location.hostname.replace(/^www\./, '')}##${sel}`;
        try {
          const r = await rpc('addFilters', { filters: [filter], comment: 'Element picker' });
          const res = r.results[0];
          if (res && !res.added && res.reason !== 'already present') { count.textContent = res.reason; return; }
          clearPreview();
          try { for (const el of document.querySelectorAll(sel)) hideEl(el); } catch { /* procedural */ }
          stop();
          toast('Blocked. Saved to My filters.');
        } catch (err) {
          count.textContent = String(err.message || err);
        }
      }
    });
    ta.addEventListener('input', updateCount);
    shield.addEventListener('mousemove', onMove);
    shield.addEventListener('click', onClick);
    document.addEventListener('keydown', onKey, true);
    picker = { stop };
    if (initial) select(initial);
  }

  // Shared with detect.js, which the worker adds only when it's needed.
  // This is the extension's isolated world, so the page can't see it.
  window.__openshieldTools = {
    send, rpc, describe, cssPath, classSelector, partFor, looksRandom, hideEl, unhideEl, isHidden: (el) => hiddenByUs.has(el),
    elementsFor, getUI, box, makeShield, under, startPicker, host: () => pageHost, errors: () => pageErrors,
  };

  // ===================================================== messages

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    try {
      switch (msg && msg.type) {
        case 'picker:start':
          startPicker(msg.fromContextMenu ? lastContextTarget : null);
          reply({ ok: true });
          return;
        case 'agent:inspect':
          reply({ ...inspect(msg.maxCandidates || 40), openshieldActive: active });
          return;
        case 'agent:query':
          reply(query(String(msg.selector || ''), msg.limit || 10));
          return;
        case 'agent:highlight':
          reply(highlight(String(msg.selector || ''), msg.seconds || 4));
          return;
        case 'popup:notice':
          if (window === top) popupNotice(msg);
          reply({ ok: true });
          return;
        case 'agent:text':
          reply({ url: location.href, title: document.title, text: (document.body ? document.body.innerText : '').slice(0, msg.maxChars || 8000) });
          return;
        default:
          return;
      }
    } catch (e) {
      reply({ error: String(e.message || e) });
    }
  });
})();
