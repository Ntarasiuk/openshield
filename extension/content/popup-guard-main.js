// OpenShield pop-up guard — runs in the page's MAIN world at document_start.
//
// Stops "click anywhere -> new tab/pop-under" ads. A page script may only
// open a new window to another site when the user actually clicked a real
// control (a link pointing there, or a button). Everything else — clicks on
// plain page areas, timers, programmatic link clicks — is refused and
// reported to the isolated world (which shows an "Open anyway" toast).
(() => {
  'use strict';
  if (window.__openshieldPopupGuard) return;
  try { Object.defineProperty(window, '__openshieldPopupGuard', { value: true }); } catch { return; }

  const CONTROL = 'a[href],area[href],button,input,select,textarea,label,summary,[role="button"],[role="link"],[role="menuitem"],[role="tab"],[contenteditable=""],[contenteditable="true"]';
  const GESTURE_MS = 1500;
  let gesture = null; // { time, target }

  const record = (e) => { if (e.isTrusted) gesture = { time: Date.now(), target: e.composedPath()[0] || e.target }; };
  for (const t of ['pointerdown', 'mousedown', 'click', 'auxclick', 'touchstart', 'keydown']) {
    window.addEventListener(t, record, { capture: true, passive: true });
  }

  const baseDomain = (h) => {
    const p = h.replace(/\.$/, '').split('.');
    if (p.length > 2 && p[p.length - 1].length === 2 && p[p.length - 2].length <= 3) return p.slice(-3).join('.');
    return p.slice(-2).join('.');
  };
  const sameSite = (a, b) => a === b || baseDomain(a) === baseDomain(b);

  const report = (url, how) => {
    try {
      document.dispatchEvent(new CustomEvent('openshield:popup-blocked', { detail: JSON.stringify({ url: String(url || '').slice(0, 2000), how }) }));
    } catch { /* ignore */ }
  };

  /** @returns {string|null} reason to block, or null to allow */
  const verdict = (rawUrl) => {
    let u;
    try { u = new URL(rawUrl === undefined || rawUrl === null || rawUrl === '' ? 'about:blank' : String(rawUrl), location.href); } catch { return null; }
    const recent = gesture && Date.now() - gesture.time < GESTURE_MS;
    const el = recent && gesture.target && gesture.target.closest ? gesture.target.closest(CONTROL) : null;
    if (u.protocol === 'about:' || u.protocol === 'javascript:') {
      // Pop-unders often open a blank window first and fill it in later.
      return el ? null : 'blank window opened without clicking a control';
    }
    if (!/^https?:$/.test(u.protocol)) return null; // blob:, data:, mailto: … (downloads, apps)
    if (sameSite(u.hostname, location.hostname)) return null;
    if (!recent) return 'opened without a click';
    if (!el) return 'click on a non-interactive part of the page';
    if (el.localName === 'a' || el.localName === 'area') {
      let linkHost = '';
      try { linkHost = new URL(el.href, location.href).hostname; } catch { /* ignore */ }
      // A link click that opens somewhere *else* = link hijack.
      return linkHost && !sameSite(linkHost, u.hostname) ? 'link click hijacked to another site' : null;
    }
    return null; // buttons, menus, form controls: legit (sign-in, share, payment…)
  };

  const fakeWindow = () => {
    const noop = function () {};
    return new Proxy({}, {
      get(_t, p) {
        if (p === 'closed') return false;
        if (p === 'location') return { href: 'about:blank', assign: noop, replace: noop, reload: noop };
        if (p === 'document') return { write: noop, writeln: noop, open: noop, close: noop };
        return noop;
      },
      set() { return true; },
    });
  };

  // 1) window.open
  const nativeOpen = window.open;
  window.open = new Proxy(nativeOpen, {
    apply(target, thisArg, args) {
      const why = verdict(args[0]);
      if (why) { report(args[0], why); return fakeWindow(); }
      return Reflect.apply(target, thisArg, args);
    },
  });

  // 2) Programmatic clicks on detached / hidden <a target=_blank> (classic pop-under trick)
  const opensNewContext = (a) => {
    const t = (a.getAttribute('target') || '').toLowerCase();
    return t && t !== '_self' && t !== '_top' && t !== '_parent';
  };
  const checkAnchor = (a) => {
    if (!(a instanceof HTMLAnchorElement) || !opensNewContext(a)) return null;
    const why = verdict(a.href);
    // Only a programmatic click on a link the user didn't touch is suspicious.
    if (!why) return null;
    if (gesture && Date.now() - gesture.time < GESTURE_MS && gesture.target && a.contains(gesture.target)) return null;
    return why;
  };
  const nativeClick = HTMLElement.prototype.click;
  HTMLElement.prototype.click = new Proxy(nativeClick, {
    apply(target, thisArg, args) {
      const why = checkAnchor(thisArg);
      if (why) { report(thisArg.href, 'scripted link click: ' + why); return undefined; }
      return Reflect.apply(target, thisArg, args);
    },
  });
  const nativeDispatch = EventTarget.prototype.dispatchEvent;
  EventTarget.prototype.dispatchEvent = new Proxy(nativeDispatch, {
    apply(target, thisArg, args) {
      const ev = args[0];
      if (ev && !ev.isTrusted && (ev.type === 'click' || ev.type === 'auxclick') && thisArg instanceof HTMLAnchorElement) {
        const why = checkAnchor(thisArg);
        if (why) { report(thisArg.href, 'scripted link click: ' + why); return false; }
      }
      return Reflect.apply(target, thisArg, args);
    },
  });
})();
