// Cosmetic engine: merges compiled cosmetic data from every enabled source
// and answers "what should be hidden / run on this hostname?".

const TOKEN_RE = /[#.]([\w-]+)/;

/** Key a generic selector by the first id/class token outside of :not(...) */
export function selectorToken(sel) {
  const stripped = sel.replace(/:not\([^)]*\)/g, '').replace(/\[[^\]]*\]/g, '');
  const m = TOKEN_RE.exec(stripped);
  return m ? m[0] : null;
}

/** All lookup keys for a hostname: suffixes and "entity" keys (example.*). */
export function hostKeys(hostname) {
  const keys = [];
  if (!hostname) return keys;
  const labels = hostname.split('.');
  for (let i = 0; i < labels.length; i++) {
    const suffix = labels.slice(i).join('.');
    keys.push(suffix);
    // entity: drop 1 or 2 trailing labels (example.com / example.co.uk)
    if (labels.length - i >= 2) keys.push(labels.slice(i, -1).join('.') + '.*');
    if (labels.length - i >= 3) keys.push(labels.slice(i, -2).join('.') + '.*');
  }
  return keys;
}

const HIDE = '{display:none!important}';

export class CosmeticEngine {
  constructor() { this.reset(); }

  reset() {
    this.genericIndex = new Map(); // token -> Set(selectors)
    this.genericAlways = new Set();
    this.genericExceptions = new Set();
    this.hostHide = new Map();
    this.hostUnhide = new Map();
    this.hostProcedural = new Map();
    this.hostStyle = new Map();
    this.hostScriptlets = new Map();
    this.hostScriptletExceptions = new Map();
    this.generichide = new Set();
    this.elemhide = new Set();
    this.specifichide = new Set();
    this.popupHosts = new Set();
    this.popupBlock = [];
    this.popupAllow = [];
    this.replacedScriptlets = []; // [{ hosts:Set, map }] bundled calls the worker injects itself
    this._alwaysCss = null;
  }

  /** Merge one compiled cosmetic blob (see filter-compiler emptyCosmetic()). */
  add(c) {
    if (!c) return;
    for (const sel of c.generic || []) {
      const tok = selectorToken(sel);
      if (tok) {
        let s = this.genericIndex.get(tok);
        if (!s) this.genericIndex.set(tok, (s = new Set()));
        s.add(sel);
      } else {
        this.genericAlways.add(sel);
      }
    }
    for (const sel of c.genericExceptions || []) this.genericExceptions.add(sel);
    const mapAdd = (target, src) => {
      for (const [h, arr] of Object.entries(src || {})) {
        let cur = target.get(h);
        if (!cur) target.set(h, (cur = []));
        for (const v of arr) cur.push(v);
      }
    };
    mapAdd(this.hostHide, c.hostHide);
    mapAdd(this.hostUnhide, c.hostUnhide);
    mapAdd(this.hostProcedural, c.hostProcedural);
    mapAdd(this.hostStyle, c.hostStyle);
    mapAdd(this.hostScriptlets, c.hostScriptlets);
    mapAdd(this.hostScriptletExceptions, c.hostScriptletExceptions);
    for (const h of c.generichide || []) this.generichide.add(h);
    for (const h of c.elemhide || []) this.elemhide.add(h);
    for (const h of c.specifichide || []) this.specifichide.add(h);
    for (const h of c.popupHosts || []) this.popupHosts.add(h);
    if (c.popupBlock) this.popupBlock.push(...c.popupBlock);
    if (c.popupAllow) this.popupAllow.push(...c.popupAllow);
    this._alwaysCss = null;
  }

  _collect(map, keys) {
    const out = [];
    for (const k of keys) {
      const v = map.get(k);
      if (v) out.push(...v);
    }
    return out;
  }

  _has(set, keys) {
    return keys.some((k) => set.has(k));
  }

  /**
   * Everything a frame needs on load.
   * @returns {{css: string, procedural: string[], genericHide: boolean, elemHide: boolean, scriptlets: any[][]}}
   */
  forHost(hostname, extraUnhide = []) {
    const keys = hostKeys(hostname);
    const elemHide = this._has(this.elemhide, keys);
    const genericOff = elemHide || this._has(this.generichide, keys);
    const specificOff = elemHide || this._has(this.specifichide, keys);
    const unhide = new Set([...this._collect(this.hostUnhide, keys), ...extraUnhide]);

    let css = '';
    if (!specificOff) {
      const specific = this._collect(this.hostHide, keys).filter((s) => !unhide.has(s));
      css += [...new Set(specific)].map((s) => s + HIDE).join('\n');
      css += '\n' + this._collect(this.hostStyle, keys).join('\n');
    }
    if (!genericOff) {
      if (unhide.size === 0) css += '\n' + this.alwaysCss();
      else css += '\n' + [...this.genericAlways].filter((s) => !unhide.has(s) && !this.genericExceptions.has(s)).map((s) => s + HIDE).join('\n');
    }

    const procedural = specificOff ? [] : [...new Set(this._collect(this.hostProcedural, keys))].filter((s) => !unhide.has(s));

    return {
      css: css.trim(),
      procedural,
      genericHide: !genericOff,
      elemHide,
      scriptlets: this.scriptletsFor(hostname, keys),
    };
  }

  alwaysCss() {
    if (this._alwaysCss === null) {
      this._alwaysCss = [...this.genericAlways]
        .filter((s) => !this.genericExceptions.has(s))
        .map((s) => s + HIDE)
        .join('\n');
    }
    return this._alwaysCss;
  }

  /** CSS for newly seen id/class tokens in a page (".foo", "#bar"). */
  genericFor(tokens, hostname, extraUnhide = []) {
    const keys = hostKeys(hostname);
    if (this._has(this.elemhide, keys) || this._has(this.generichide, keys)) return '';
    const unhide = new Set([...this._collect(this.hostUnhide, keys), ...extraUnhide]);
    const out = [];
    for (const t of tokens) {
      const s = this.genericIndex.get(t);
      if (!s) continue;
      for (const sel of s) {
        if (!unhide.has(sel) && !this.genericExceptions.has(sel)) out.push(sel + HIDE);
      }
    }
    return out.join('\n');
  }

  scriptletsFor(hostname, keys = hostKeys(hostname)) {
    const exc = new Set(this._collect(this.hostScriptletExceptions, keys));
    if (exc.has('*')) return [];
    const seen = new Set();
    const out = [];
    const calls = this._collect(this.hostScriptlets, keys);
    for (const r of this.replacedScriptlets) {
      if (keys.some((k) => r.hosts.has(k))) for (const k of keys) if (Object.hasOwn(r.map, k)) calls.push(...r.map[k]);
    }
    for (const call of calls) {
      const k = JSON.stringify(call);
      if (seen.has(k) || exc.has(k)) continue;
      seen.add(k);
      out.push(call);
    }
    return out;
  }

  /** Compact hostname -> scriptlet calls map (for userScripts registration). */
  scriptletMap() {
    const out = {};
    for (const h of this.hostScriptlets.keys()) {
      const calls = this.scriptletsFor(h, [h]);
      if (calls.length) out[h] = calls;
    }
    return out;
  }

  stats() {
    let generic = this.genericAlways.size;
    for (const s of this.genericIndex.values()) generic += s.size;
    let specific = 0;
    for (const v of this.hostHide.values()) specific += v.length;
    let scriptlets = 0;
    for (const v of this.hostScriptlets.values()) scriptlets += v.length;
    let procedural = 0;
    for (const v of this.hostProcedural.values()) procedural += v.length;
    return { generic, specific, procedural, scriptlets };
  }
}
