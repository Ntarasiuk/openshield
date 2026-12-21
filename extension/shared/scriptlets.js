// Scriptlet runtime. `runScriptlets` must stay fully self-contained (no
// references to anything outside its body): it is serialized and injected
// into the page's MAIN world via chrome.scripting / chrome.userScripts.
//
// Every canonical name in SCRIPTLET_ALIASES (filter-compiler.js) must have an
// entry in `impl` below; test/scriptlets.test.mjs checks that. Originally:
//   set-constant, abort-on-property-read, abort-on-property-write,
//   abort-current-script, json-prune, no-setTimeout-if, no-setInterval-if,
//   addEventListener-defuser, remove-attr, remove-class, no-fetch-if,
//   no-xhr-if, no-window-open-if, noeval-if, nano-setInterval-booster,
//   nano-setTimeout-booster, remove-node-text, set-local-storage-item,
//   set-session-storage-item, set-cookie, no-requestAnimationFrame-if, nowebrtc

export function runScriptlets(calls, ima) {
  if (!Array.isArray(calls) || !calls.length) return;
  const W = window;
  const key = '__os_scriptlets_' + 'done';
  const done = W[Symbol.for(key)] || (W[Symbol.for(key)] = new Set());

  // `global` keeps the "g" flag (for replacing); testing must drop it because
  // a global regex remembers its position between .test() calls.
  const toRegex = (s, global = false) => {
    if (s === undefined || s === null || s === '' || s === '*') return /^/;
    const m = /^\/(.+)\/([gimsu]*)$/.exec(s);
    if (m) { try { return new RegExp(m[1], global ? m[2] : m[2].replace('g', '')); } catch { return /^\b$/; } }
    return new RegExp(String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  };
  const negatable = (s) => {
    let not = false;
    if (typeof s === 'string' && s.startsWith('!')) { not = true; s = s.slice(1); }
    const re = toRegex(s);
    return (str) => re.test(String(str)) !== not;
  };
  const fnToString = (f) => { try { return Function.prototype.toString.call(f); } catch { return String(f); } };
  const constValue = (v) => {
    switch (v) {
      case 'undefined': return undefined;
      case 'false': return false;
      case 'true': return true;
      case 'null': return null;
      case '': case "''": case '""': case 'emptyStr': return '';
      case 'noopFunc': return function () {};
      case 'trueFunc': return function () { return true; };
      case 'falseFunc': return function () { return false; };
      case 'throwFunc': return function () { throw new Error(); };
      case 'emptyObj': case '{}': return {};
      case 'emptyArr': case '[]': return [];
      case 'noopCallbackFunc': return function () { return function () {}; };
      case 'yes': return 'yes';
      case 'no': return 'no';
      default:
        if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
        if (/^'.*'$/.test(v)) return v.slice(1, -1);
        return undefined;
    }
  };

  // Define a property along a dotted chain, waiting for intermediate objects.
  const trapChain = (root, chain, handlers) => {
    const parts = chain.split('.');
    const prop = parts.shift();
    if (!parts.length) {
      handlers(root, prop);
      return;
    }
    let cur;
    try { cur = root[prop]; } catch { return; }
    if (cur instanceof Object) { trapChain(cur, parts.join('.'), handlers); return; }
    const desc = Object.getOwnPropertyDescriptor(root, prop);
    if (desc && desc.configurable === false) return;
    let value = cur;
    try {
      Object.defineProperty(root, prop, {
        configurable: true,
        get() { return value; },
        set(v) {
          value = v;
          if (v instanceof Object) trapChain(v, parts.join('.'), handlers);
        },
      });
    } catch { /* ignore */ }
  };

  const abortError = () => new ReferenceError('OpenShield: aborted');

  const onReady = (fn) => {
    if (document.readyState !== 'loading') fn();
    else document.addEventListener('DOMContentLoaded', fn, { once: true });
  };
  const observe = (fn) => {
    onReady(() => {
      fn();
      let t = 0;
      new MutationObserver(() => {
        if (t) return;
        t = setTimeout(() => { t = 0; fn(); }, 50);
      }).observe(document.documentElement, { childList: true, subtree: true, attributes: true });
    });
  };

  // ---- helpers for the response / JSON / native-method scriptlets ----------

  /** "name, value, name, value" trailing arguments -> object */
  const extra = (args, from) => {
    const o = {};
    for (let i = from; i + 1 < args.length; i += 2) if (args[i]) o[args[i]] = args[i + 1];
    return o;
  };

  /** Matcher for "url:… method:…" (a bare word means url). Empty matches all. */
  const propsMatcher = (spec = '') => {
    const props = String(spec).split(/\s+/).filter(Boolean).map((p) => {
      const m = /^(url|method|mode|credentials|cache|redirect|referrer|referrerPolicy|body|destination|integrity|keepalive|signal|headers|duplex|priority):(?!\/\/)(.*)$/.exec(p);
      return m ? [m[1], negatable(m[2])] : ['url', negatable(p)];
    });
    const f = (d) => props.every(([k, m]) => d[k] !== undefined && m(d[k]));
    f.any = !props.some(([k]) => k === 'url');
    return f;
  };
  const fetchDetails = (a) => {
    const r = a[0] instanceof Request ? a[0] : null;
    const d = { url: r ? r.url : String(a[0]), method: r ? r.method : 'GET' };
    if (r) for (const k of ['mode', 'credentials', 'cache', 'redirect', 'referrer', 'destination']) d[k] = r[k];
    return Object.assign(d, a[1] instanceof Object ? a[1] : {});
  };

  const parseJSON = JSON.parse; // untouched copies: later hooks must not recurse
  const toJSON = JSON.stringify;

  // One fetch hook and one XHR hook shared by every scriptlet in this call.
  const fetchHooks = [];
  const xhrHooks = [];
  const copyResponse = (from, body) => {
    const r = new Response(body, { status: from.status, statusText: from.statusText, headers: from.headers });
    for (const k of ['url', 'type', 'redirected', 'ok']) {
      try { Object.defineProperty(r, k, { value: from[k] }); } catch { /* ignore */ }
    }
    return r;
  };
  const onFetchText = (match, fn) => {
    fetchHooks.push({ match, fn });
    if (fetchHooks.length > 1) return;
    W.fetch = new Proxy(W.fetch, {
      apply(t, th, a) {
        const p = Reflect.apply(t, th, a);
        let hooks;
        try { const d = fetchDetails(a); hooks = fetchHooks.filter((h) => h.match(d)); } catch { return p; }
        if (!hooks.length) return p;
        return p.then(async (res) => {
          try {
            const type = res.headers.get('content-type') || '';
            // Without a URL condition never buffer media or live streams.
            if (hooks.every((h) => h.match.any) && /^(video|audio|image|font)\/|octet-stream|event-stream/.test(type)) return res;
            const text = await res.clone().text();
            let out = text;
            for (const h of hooks) { const r = h.fn(out); if (typeof r === 'string') out = r; }
            return out === text ? res : copyResponse(res, out);
          } catch { return res; }
        });
      },
    });
  };
  const onXhrText = (match, fn) => {
    xhrHooks.push({ match, fn });
    if (xhrHooks.length > 1) return;
    const X = XMLHttpRequest.prototype;
    const recs = new WeakMap();
    X.open = new Proxy(X.open, {
      apply(t, th, a) {
        try {
          const d = { method: String(a[0]), url: String(a[1]) };
          const hooks = xhrHooks.filter((h) => h.match(d));
          if (hooks.length) recs.set(th, { hooks }); else recs.delete(th);
        } catch { /* ignore */ }
        return Reflect.apply(t, th, a);
      },
    });
    const run = (rec, text) => {
      if (rec.raw === text) return rec.out;
      let out = text;
      for (const h of rec.hooks) { try { const r = h.fn(out); if (typeof r === 'string') out = r; } catch { /* next */ } }
      rec.raw = text;
      rec.out = out;
      return out;
    };
    for (const prop of ['response', 'responseText']) {
      const d = Object.getOwnPropertyDescriptor(X, prop);
      if (!d || !d.get) continue;
      Object.defineProperty(X, prop, {
        ...d,
        get: new Proxy(d.get, {
          apply(t, th, a) {
            const v = Reflect.apply(t, th, a);
            const rec = recs.get(th);
            if (!rec || th.readyState !== 4) return v;
            if (typeof v === 'string') return run(rec, v);
            if (th.responseType === 'json' && v && typeof v === 'object') {
              if (rec.objIn !== v) {
                rec.objIn = v;
                rec.objOut = v;
                try { const s = toJSON(v); const o = run(rec, s); if (o !== s) rec.objOut = parseJSON(o); } catch { /* keep */ }
              }
              return rec.objOut;
            }
            return v;
          },
        }),
      });
    }
  };

  /** Wrap a function/constructor at a dotted path: cb(ctx) with ctx.{self,args,call()} */
  const wrapNative = (path, cb) => {
    const parts = String(path).split('.');
    const prop = parts.pop();
    let owner = W;
    for (const p of parts) { owner = owner && owner[p]; }
    if (!owner || typeof owner[prop] !== 'function') return;
    owner[prop] = new Proxy(owner[prop], {
      apply(t, self, args) {
        const c = { self, args, call: () => Reflect.apply(t, c.self, args) };
        return cb(c);
      },
      construct(t, args, nt) { return cb({ self: undefined, args, call: () => Reflect.construct(t, args, nt) }); },
    });
  };
  const stackMatches = (needle) => !needle || negatable(needle)(new Error().stack || '');

  /** Constants plus json:… and {"value": …} for trusted scriptlets. */
  const trustedValue = (raw) => {
    if (raw.startsWith('json:')) return parseJSON(raw.slice(5));
    if (raw.startsWith('{') && raw.endsWith('}') && raw !== '{}') return parseJSON(raw).value;
    return constValue(raw);
  };
  const expandNow = (v) => String(v)
    .replaceAll('$now$', String(Date.now()))
    .replaceAll('$currentDate$', Date())
    .replaceAll('$currentISODate$', new Date().toISOString());
  const replacer = (pattern, replacement) => {
    const re = toRegex(pattern, true);
    return (s) => (pattern === '' ? s : pattern === '*' ? replacement : s.replace(re, replacement));
  };

  // JSONPath, uBO dialect ("..node[?.type==\"ad\"]" filters the node itself;
  // "[?(@.x==1)]" filters children) with optional edit: "=json", "+={…}", "=repl({…})".
  const jsonPath = (src) => {
    let i = 0;
    const s = String(src).trim();
    const readQuoted = () => {
      const q = s[i];
      let j = i + 1;
      while (j < s.length && s[j] !== q) j += s[j] === '\\' ? 2 : 1;
      const inner = s.slice(i + 1, j);
      i = j + 1;
      if (q === '"') { try { return parseJSON(`"${inner}"`); } catch { /* raw */ } }
      return inner.replaceAll('\\' + q, q);
    };
    const readSteps = () => {
      const steps = [];
      if (s[i] === '$' || s[i] === '@') i++;
      for (;;) {
        let deep = false;
        if (s[i] === '.') {
          i++;
          if (s[i] === '.') { deep = true; i++; }
        } else if (s[i] !== '[') break;
        if (s[i] === '[') {
          i++;
          if (s[i] === '?') {
            i++;
            const not = s[i] === '!' && s[i + 1] !== '=';
            if (not) i++;
            const paren = s[i] === '(';
            if (paren) i++;
            const f = readOr();
            if (paren) { if (s[i] !== ')') throw new Error('jsonpath'); i++; }
            if (s[i] !== ']') throw new Error('jsonpath');
            i++;
            if (deep) steps.push({ t: 'key', keys: null, deep: true });
            else if (paren) steps.push({ t: 'key', keys: null });
            steps.push({ t: 'filter', f, not });
            continue;
          }
          const keys = [];
          while (s[i] !== ']') {
            if (i >= s.length) throw new Error('jsonpath');
            if (s[i] === ',' || s[i] === ' ') i++;
            else if (s[i] === '"' || s[i] === "'") keys.push(readQuoted());
            else { const m = /^[^\],\s]+/.exec(s.slice(i)); keys.push(m[0]); i += m[0].length; }
          }
          i++;
          steps.push({ t: 'key', keys: keys.includes('*') ? null : keys, deep });
          continue;
        }
        const m = /^(\*|[^\s.[\]=!<>^$*+~()&|]+)/.exec(s.slice(i));
        if (!m) throw new Error('jsonpath');
        i += m[0].length;
        steps.push({ t: 'key', keys: m[0] === '*' ? null : [m[0]], deep });
      }
      return steps;
    };
    // expr := and ("||" and)*   and := unary ("&&" unary)*   unary := "!"? path [op value] | "(" expr ")"
    const skipWs = () => { while (s[i] === ' ') i++; };
    const readOr = () => {
      const any = [readAnd()];
      for (skipWs(); s.startsWith('||', i); skipWs()) { i += 2; any.push(readAnd()); }
      return any.length > 1 ? { any } : any[0];
    };
    const readAnd = () => {
      const all = [readUnary()];
      for (skipWs(); s.startsWith('&&', i); skipWs()) { i += 2; all.push(readUnary()); }
      return all.length > 1 ? { all } : all[0];
    };
    const readUnary = () => {
      skipWs();
      if (s[i] === '!') { i++; return { none: readUnary() }; }
      if (s[i] !== '(') return readFilter();
      i++;
      const f = readOr();
      if (s[i] !== ')') throw new Error('jsonpath');
      i++;
      return f;
    };
    const readFilter = () => {
      const steps = readSteps();
      const m = /^\s*(==|!=|<=|>=|\^=|\$=|\*=|=|<|>)\s*/.exec(s.slice(i));
      if (!m) return { steps };
      i += m[0].length;
      let val;
      if (m[1] === '=' && s[i] === '/') {
        let j = i + 1;
        while (j < s.length && s[j] !== '/') j += s[j] === '\\' ? 2 : 1;
        const fl = /^[a-z]*/.exec(s.slice(j + 1))[0];
        val = new RegExp(s.slice(i + 1, j), fl.replace('g', ''));
        i = j + 1 + fl.length;
      } else if (s[i] === '"' || s[i] === "'") val = readQuoted();
      else { const lit = /^[^\])\s&|]+/.exec(s.slice(i)); i += lit[0].length; val = parseJSON(lit[0]); }
      return { steps, op: m[1], val };
    };
    const isObj = (v) => v !== null && typeof v === 'object';
    const select = (root, steps) => {
      let cur = [{ parent: null, key: null, value: root }];
      let budget = 300000;
      for (const st of steps) {
        const next = [];
        for (const n of cur) {
          if (st.t === 'filter') { if (test(n.value, st.f) !== st.not) next.push(n); continue; }
          const stack = [n.value];
          while (stack.length && budget > 0) {
            const o = stack.pop();
            if (!isObj(o)) continue;
            for (const k of st.keys && !st.deep ? st.keys : Object.keys(o)) {
              budget--;
              if (!st.keys || st.keys.includes(k)) { if (Object.hasOwn(o, k)) next.push({ parent: o, key: k, value: o[k] }); }
              if (st.deep && isObj(o[k])) stack.push(o[k]);
            }
          }
        }
        cur = next;
        if (!cur.length) break;
      }
      return cur;
    };
    const test = (value, f) => {
      if (f.any) return f.any.some((x) => test(value, x));
      if (f.all) return f.all.every((x) => test(value, x));
      if (f.none) return !test(value, f.none);
      const found = select(value, f.steps);
      if (!f.op) return found.length > 0;
      return found.some(({ value: v }) => {
        switch (f.op) {
          case '==': return v === f.val;
          case '!=': return v !== f.val;
          case '<': return v < f.val;
          case '>': return v > f.val;
          case '<=': return v <= f.val;
          case '>=': return v >= f.val;
          case '^=': return String(v).startsWith(f.val);
          case '$=': return String(v).endsWith(f.val);
          case '*=': return String(v).includes(f.val);
          default: return f.val instanceof RegExp ? f.val.test(String(v)) : v === f.val;
        }
      });
    };
    const steps = readSteps();
    const rest = s.slice(i).trim();
    let edit = null;
    if (rest.startsWith('+=')) { const add = parseJSON(rest.slice(2)); edit = (v) => (isObj(v) ? Object.assign(v, add) : v); }
    else if (rest.startsWith('=repl(') && rest.endsWith(')')) {
      const r = parseJSON(rest.slice(6, -1));
      const re = toRegex(/^\/.+\/[a-z]*$/.test(r.regex) ? r.regex : `/${r.regex}/`, true);
      edit = (v) => (typeof v === 'string' ? v.replace(re, r.replacement) : v);
    } else if (rest.startsWith('=')) { const v = parseJSON(rest.slice(1)); edit = () => v; } else if (rest || !steps.length) throw new Error('jsonpath');

    /** Applies the edit (or deletion) in place; returns true if anything matched. */
    return (root) => {
      const found = select(root, steps);
      const splices = new Map();
      let changed = false;
      for (const n of found) {
        if (edit) {
          if (n.parent) n.parent[n.key] = edit(n.value); else edit(n.value);
          changed = true;
        } else if (Array.isArray(n.parent)) {
          if (!splices.has(n.parent)) splices.set(n.parent, new Set());
          splices.get(n.parent).add(Number(n.key));
        } else if (n.parent) { delete n.parent[n.key]; changed = true; }
      }
      for (const [arr, idx] of splices) { for (const k of [...idx].sort((a, b) => b - a)) arr.splice(k, 1); changed = true; }
      return changed;
    };
  };

  // json-prune paths: "a.b.[].c", "*", "[-]" / "{-}" (drop the item that has
  // the rest of the path), "[=].value" (compare), or a "$…" JSONPath.
  const pathTokens = (p) => {
    const eq = p.indexOf('[=].');
    const head = (eq < 0 ? p : p.slice(0, eq)).split('.').filter(Boolean);
    return eq < 0 ? head : [...head, { eq: toRegex(p.slice(eq + 4)), lit: p.slice(eq + 4) }];
  };
  const valueIs = (v, t) => (/^\/.+\/[a-z]*$/.test(t.lit) ? t.eq.test(String(v)) : String(v) === t.lit);
  const pathExists = (o, toks, i = 0) => {
    if (i === toks.length) return true;
    const t = toks[i];
    if (typeof t === 'object') return valueIs(o, t);
    if (o === null || typeof o !== 'object') return false;
    if (t === '[]' || t === '*' || t === '{}' || t === '[-]' || t === '{-}') return Object.keys(o).some((k) => pathExists(o[k], toks, i + 1));
    return t in o && pathExists(o[t], toks, i + 1);
  };
  const pathDelete = (o, toks, i = 0) => {
    if (o === null || typeof o !== 'object') return false;
    const t = toks[i];
    const last = i === toks.length - 1;
    let hit = false;
    if (t === '[-]' || t === '{-}') {
      const isArr = Array.isArray(o);
      for (const k of Object.keys(o).reverse()) {
        if (!pathExists(o[k], toks, i + 1)) continue;
        if (isArr) o.splice(Number(k), 1); else delete o[k];
        hit = true;
      }
      return hit;
    }
    const nextEq = typeof toks[i + 1] === 'object' ? toks[i + 1] : null;
    const keys = t === '[]' || t === '*' || t === '{}' ? Object.keys(o) : t in o ? [t] : [];
    for (const k of keys) {
      if (last || nextEq) { if (!nextEq || valueIs(o[k], nextEq)) { delete o[k]; hit = true; } }
      else if (pathDelete(o[k], toks, i + 1)) hit = true;
    }
    return hit;
  };
  /** Returns prune(object) -> true if something was removed; null if no paths. */
  const jsonPruner = (paths = '', needles = '', stack = '') => {
    const trimmed = paths.trim();
    const dels = trimmed.startsWith('$') ? [jsonPath(trimmed)] : trimmed.split(/\s+/).filter(Boolean).map((p) => { const t = pathTokens(p); return (o) => pathDelete(o, t); });
    const need = needles.split(/\s+/).filter(Boolean).map(pathTokens);
    if (!dels.length) return null;
    return (o) => {
      if (!o || typeof o !== 'object' || !need.every((n) => pathExists(o, n)) || !stackMatches(stack)) return false;
      let hit = false;
      for (const d of dels) if (d(o)) hit = true;
      return hit;
    };
  };
  /** object edit -> text edit; undefined when nothing changed */
  const onJsonText = (edit) => (text) => {
    if (!/^\s*[[{]/.test(text)) return undefined;
    const o = parseJSON(text);
    return edit(o) ? toJSON(o) : undefined;
  };
  const onJsonLines = (edit) => (text) => {
    let hit = false;
    const out = text.split('\n').map((l) => {
      try { const r = onJsonText(edit)(l); if (r !== undefined) { hit = true; return r; } } catch { /* not JSON */ }
      return l;
    });
    return hit ? out.join('\n') : undefined;
  };

  const htmlPolicy = () => {
    try { return W.trustedTypes ? W.trustedTypes.createPolicy('os' + Math.random().toString(36).slice(2, 8), { createHTML: (x) => x, createScript: (x) => x }) : null; } catch { return null; }
  };
  const topSplit = (str, sep) => { // split on sep outside (), [], quotes and /…/ literals
    const out = [];
    let depth = 0; let q = ''; let cur = '';
    for (let i = 0; i < str.length; i++) {
      const c = str[i];
      if (c === '\\') { cur += c + (str[++i] ?? ''); continue; }
      if (q) { if (c === q) q = ''; } else if (c === '"' || c === "'") q = c;
      else if (c === '/' && sep === '|' && !cur.trim()) q = '/';
      else if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      else if (c === sep && depth <= 0) { out.push(cur.trim()); cur = ''; continue; }
      cur += c;
    }
    out.push(cur.trim());
    return out;
  };
  const writeCookie = (name, value, expires, path, domain) => {
    document.cookie = `${name}=${value}${expires ? '; expires=' + expires : ''}; path=${path || '/'}${domain ? '; domain=' + domain : ''}${location.protocol === 'https:' ? '; Secure' : ''}`;
  };
  const readCookie = (name) => {
    for (const c of document.cookie.split(/;\s*/)) { const i = c.indexOf('='); if (c.slice(0, i) === name) return c.slice(i + 1); }
    return undefined;
  };
  // Reload only if the cookie changed *and* stuck, so this can never loop.
  const reloadIfApplied = (name, value, before) => { if (before !== value && readCookie(name) === value) location.reload(); };

  const impl = {
    'set-constant'(chain, raw) {
      if (!chain) return;
      const val = constValue(raw);
      if (raw !== 'undefined' && val === undefined && raw !== undefined) return;
      trapChain(W, chain, (obj, prop) => {
        try {
          Object.defineProperty(obj, prop, { configurable: false, get: () => val, set: () => {} });
        } catch { /* ignore */ }
      });
    },
    'abort-on-property-read'(chain) {
      if (!chain) return;
      trapChain(W, chain, (obj, prop) => {
        try { Object.defineProperty(obj, prop, { configurable: true, get() { throw abortError(); }, set() {} }); } catch { /* ignore */ }
      });
    },
    'abort-on-property-write'(chain) {
      if (!chain) return;
      trapChain(W, chain, (obj, prop) => {
        try { Object.defineProperty(obj, prop, { configurable: true, set() { throw abortError(); } }); } catch { /* ignore */ }
      });
    },
    'abort-current-script'(chain, needle) {
      if (!chain) return;
      const match = needle ? negatable(needle) : () => true;
      const scriptText = (s) => (s.src ? s.src : s.textContent || '');
      trapChain(W, chain, (obj, prop) => {
        const d = Object.getOwnPropertyDescriptor(obj, prop);
        let value = obj[prop];
        const check = () => {
          const s = document.currentScript;
          if (s instanceof HTMLScriptElement && match(scriptText(s))) throw abortError();
        };
        try {
          Object.defineProperty(obj, prop, {
            configurable: true,
            get() { check(); return d && d.get ? d.get.call(this) : value; },
            set(v) { check(); if (d && d.set) d.set.call(this, v); else value = v; },
          });
        } catch { /* ignore */ }
      });
    },
    // ---- JSON and response editing
    'json-prune'(paths, needles, stack) {
      const prune = jsonPruner(paths, needles, stack);
      if (prune) impl._editParsed(prune);
    },
    'json-edit'(path, ...rest) {
      const edit = jsonPath(path);
      const o = extra(rest, 0);
      impl._editParsed(edit, o.matches ? negatable(o.matches) : null);
    },
    _editParsed(edit, match) {
      JSON.parse = new Proxy(JSON.parse, {
        apply(t, th, a) {
          const o = Reflect.apply(t, th, a);
          try { if (o && typeof o === 'object' && (!match || match(a[0]))) edit(o); } catch { /* leave as is */ }
          return o;
        },
      });
      Response.prototype.json = new Proxy(Response.prototype.json, {
        apply(t, th, a) {
          return Reflect.apply(t, th, a).then((o) => {
            try { if (o && typeof o === 'object' && (!match || match(toJSON(o)))) edit(o); } catch { /* leave as is */ }
            return o;
          });
        },
      });
    },
    'evaldata-prune'(paths, needles, stack) {
      const prune = jsonPruner(paths, needles, stack);
      if (!prune) return;
      W.eval = new Proxy(W.eval, { apply(t, th, a) { const o = Reflect.apply(t, th, a); try { prune(o); } catch { /* ignore */ } return o; } });
    },
    'json-prune-fetch-response'(paths, needles, ...rest) {
      const prune = jsonPruner(paths, needles);
      if (prune) onFetchText(propsMatcher(extra(rest, 0).propsToMatch), onJsonText(prune));
    },
    'json-prune-xhr-response'(paths, needles, ...rest) {
      const prune = jsonPruner(paths, needles);
      if (prune) onXhrText(propsMatcher(extra(rest, 0).propsToMatch), onJsonText(prune));
    },
    'json-edit-fetch-response'(path, ...rest) { onFetchText(propsMatcher(extra(rest, 0).propsToMatch), onJsonText(jsonPath(path))); },
    'json-edit-xhr-response'(path, ...rest) { onXhrText(propsMatcher(extra(rest, 0).propsToMatch), onJsonText(jsonPath(path))); },
    'jsonl-edit-fetch-response'(path, ...rest) { onFetchText(propsMatcher(extra(rest, 0).propsToMatch), onJsonLines(jsonPath(path))); },
    'jsonl-edit-xhr-response'(path, ...rest) { onXhrText(propsMatcher(extra(rest, 0).propsToMatch), onJsonLines(jsonPath(path))); },
    'json-edit-fetch-request'(path, ...rest) {
      const edit = onJsonText(jsonPath(path));
      const match = propsMatcher(extra(rest, 0).propsToMatch);
      W.fetch = new Proxy(W.fetch, {
        apply(t, th, a) {
          try {
            if (a[1] && typeof a[1].body === 'string' && match(fetchDetails(a))) {
              const body = edit(a[1].body);
              if (body !== undefined) a[1] = { ...a[1], body };
            }
          } catch { /* send unchanged */ }
          return Reflect.apply(t, th, a);
        },
      });
    },
    'trusted-replace-fetch-response'(pattern = '', replacement = '', props = '') {
      if (pattern) onFetchText(propsMatcher(props), replacer(pattern, replacement));
    },
    'trusted-replace-xhr-response'(pattern = '', replacement = '', props = '') {
      if (pattern) onXhrText(propsMatcher(props), replacer(pattern, replacement));
    },
    'm3u-prune'(pattern = '', url = '') {
      if (!pattern) return;
      const re = toRegex(pattern);
      const prune = (text) => {
        if (!/^\s*#EXTM3U/.test(text)) return undefined;
        const lines = text.split(/\r?\n/);
        const out = [];
        for (let i = 0; i < lines.length; i++) {
          const l = lines[i];
          if (l.startsWith('#EXTINF') && lines[i + 1] !== undefined) {
            let j = i + 1; // segment URL may follow other per-segment tags
            while (j < lines.length - 1 && lines[j].startsWith('#') && !lines[j].startsWith('#EXTINF')) j++;
            if (!lines[j].startsWith('#') && re.test(lines[j])) {
              i = j;
              if ((lines[i + 1] || '').startsWith('#EXT-X-DISCONTINUITY')) i++;
              continue;
            }
          } else if (l.startsWith('#UPLYNK-SEGMENT') && re.test(l)) {
            while (i + 1 < lines.length && !/^#(UPLYNK-SEGMENT|EXT-X-ENDLIST)/.test(lines[i + 1])) i++;
            continue;
          }
          out.push(l);
        }
        return out.length === lines.length ? undefined : out.join('\n');
      };
      onFetchText(propsMatcher(url), prune);
      onXhrText(propsMatcher(url), prune);
    },
    'xml-prune'(selector = '', check = '', url = '') {
      if (!selector) return;
      const query = (doc, sel) => {
        const x = /^xpath\((.+)\)$/s.exec(sel);
        if (!x) return [...doc.querySelectorAll(sel)];
        const r = doc.evaluate(x[1], doc, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
        return Array.from({ length: r.snapshotLength }, (_, i) => r.snapshotItem(i));
      };
      const prune = (text) => {
        if (!/^\s*</.test(text)) return undefined;
        const doc = new DOMParser().parseFromString(text, 'text/xml');
        if (doc.querySelector('parsererror')) return undefined;
        if (check && !query(doc, check).length) return undefined;
        const nodes = query(doc, selector);
        if (!nodes.length) return undefined;
        for (const n of nodes) { if (n.nodeType === 2) n.ownerElement.removeAttribute(n.nodeName); else n.remove(); }
        return new XMLSerializer().serializeToString(doc);
      };
      onFetchText(propsMatcher(url), prune);
      onXhrText(propsMatcher(url), prune);
    },

    // ---- rewriting what scripts see
    'trusted-replace-node-text'(nodeName = '', pattern = '', replacement = '', ...rest) {
      if (!nodeName || !pattern) return;
      const o = extra(rest, 0);
      const mn = negatable(nodeName);
      const re = toRegex(pattern, true);
      const probe = toRegex(pattern);
      const inc = o.includes || o.condition ? negatable(o.includes || o.condition) : null;
      const exc = o.excludes ? negatable(o.excludes) : null;
      let left = parseInt(o.sedCount, 10) || Infinity;
      let policy;
      const mo = new MutationObserver((recs) => { for (const r of recs) for (const n of r.addedNodes) visit(n); });
      const visit = (n) => {
        if (left <= 0 || !mn(n.nodeName.toLowerCase())) return;
        const before = n.textContent;
        if (!before || (inc && !inc(before)) || (exc && exc(before)) || !probe.test(before)) return;
        const after = pattern === '*' ? replacement : before.replace(re, replacement);
        if (after === before) return;
        if (n.nodeName === 'SCRIPT') {
          if (policy === undefined) policy = htmlPolicy();
          try { n.textContent = policy ? policy.createScript(after) : after; } catch { return; }
        } else n.textContent = after;
        if (--left <= 0) mo.disconnect();
      };
      mo.observe(document, { childList: true, subtree: true });
      const it = document.createNodeIterator(document, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
      for (let n = it.nextNode(); n; n = it.nextNode()) if (n !== document.currentScript) visit(n);
    },
    'trusted-replace-argument'(path = '', pos = '', raw = '', ...rest) {
      if (!path) return;
      const cond = extra(rest, 0).condition;
      const re = cond === undefined ? null : negatable(cond);
      const idx = parseInt(pos, 10) || 0;
      const rm = /^repl:\/(.+)\/(.*)\/([gimsu]*)$/s.exec(raw);
      const rep = rm ? [new RegExp(rm[1], rm[3]), rm[2]] : null;
      const value = rep || raw === '' ? undefined : trustedValue(raw);
      wrapNative(path, (c) => {
        const at = idx < 0 ? c.args.length + idx : idx;
        const cur = pos === 'this' ? c.self : c.args[at];
        if (re && !re(cur)) return c.call();
        const next = rep ? (typeof cur === 'string' ? cur.replace(rep[0], rep[1]) : cur) : value;
        if (pos === 'this') { c.self = next; return c.call(); }
        c.args[at] = next;
        return c.call();
      });
    },
    'trusted-replace-outbound-text'(path = '', pattern = '', replacement = '', ...rest) {
      if (!path) return;
      const o = extra(rest, 0);
      const cond = o.condition ? negatable(o.condition) : null;
      const swap = replacer(pattern, replacement);
      wrapNative(path, (c) => {
        const r = c.call();
        if (typeof r !== 'string') return r;
        try {
          const text = o.encoding === 'base64' ? atob(r) : r;
          if (cond && !cond(text)) return r;
          const out = swap(text);
          return out === text ? r : o.encoding === 'base64' ? btoa(out) : out;
        } catch { return r; }
      });
    },
    'trusted-edit-inbound-object'(path = '', pos = '', jsonpath = '') {
      if (!path || !jsonpath) return;
      const edit = jsonPath(jsonpath);
      const idx = parseInt(pos, 10) || 0;
      wrapNative(path, (c) => {
        const a = c.args[idx < 0 ? c.args.length + idx : idx];
        try { if (a && typeof a === 'object') edit(a); } catch { /* ignore */ }
        return c.call();
      });
    },
    'trusted-suppress-native-method'(path = '', signature = '', how = '', stack = '') {
      if (!path) return;
      const consts = { false: false, true: true, null: null, undefined };
      const sig = signature === '' ? [] : topSplit(signature, '|').map((v) => {
        if (v === '') return null;
        if (v in consts) return (a) => a === consts[v];
        if (/^\{.+\}$/s.test(v)) {
          let want;
          try { want = parseJSON(v); } catch { return () => false; }
          return (a) => a !== null && typeof a === 'object' && Object.keys(want).every((k) => String(a[k]) === String(want[k]));
        }
        const re = toRegex(/^".*"$/s.test(v) ? v.slice(1, -1) : v);
        return (a) => { try { return re.test(typeof a === 'function' ? fnToString(a) : String(a)); } catch { return false; } };
      });
      wrapNative(path, (c) => {
        if (!sig.length || !sig.every((m, i) => !m || m(c.args[i])) || !stackMatches(stack)) return c.call();
        if (how === 'abort') throw abortError();
        return undefined;
      });
    },
    'trusted-prevent-dom-bypass'(path = '', target = '') {
      if (!path) return;
      wrapNative(path, (c) => {
        const els = c.args.filter((e) => e instanceof HTMLElement);
        const r = c.call();
        for (const el of els) {
          for (const f of el.localName === 'iframe' ? [el] : el.querySelectorAll('iframe')) {
            try {
              const w = f.contentWindow;
              if (!w || (w.location.href !== 'about:blank' && w.location.href !== location.href)) continue;
              if (!target) { Object.defineProperty(f, 'contentWindow', { value: W }); continue; }
              const parts = target.split('.');
              const last = parts.pop();
              let mine = W; let theirs = w;
              for (const p of parts) { mine = mine[p]; theirs = theirs[p]; }
              theirs[last] = mine[last];
            } catch { /* cross-origin */ }
          }
        }
        return r;
      });
    },
    'trusted-override-element-method'(path = '', selector = '', disposition = '') {
      if (!path) return;
      wrapNative(path, (c) => {
        let hit = selector === '';
        try { hit = hit || (c.self instanceof Element && c.self.matches(selector)); } catch { /* bad selector */ }
        if (!hit) return c.call();
        if (disposition === 'throw') throw abortError();
        return disposition ? trustedValue(disposition) : undefined;
      });
    },
    'trusted-set-constant'(chain, raw = '', ...rest) {
      if (!chain) return;
      const v = trustedValue(raw);
      const as = extra(rest, 0).as;
      const val = as === 'function' ? () => v
        : as === 'callback' ? () => () => v
          : as === 'resolved' ? Promise.resolve(v)
            : as === 'rejected' ? Promise.reject(v) : v;
      trapChain(W, chain, (obj, prop) => {
        try { Object.defineProperty(obj, prop, { configurable: false, get: () => val, set: () => {} }); } catch { /* ignore */ }
      });
    },
    'trusted-prevent-fetch'(needle, body, opts) { impl._noFetch(needle, body, opts, true); },
    'trusted-prevent-xhr'(needle, body) { impl._noXhr(needle, body, true); },

    // ---- cookies, storage, page content
    'trusted-set-cookie'(name = '', value = '', offset = '', path = '', ...rest) {
      if (!name) return;
      const o = extra(rest, 0);
      const secs = { '1day': 86400, '1year': 31536000 }[offset] ?? parseInt(offset, 10);
      const v = expandNow(value);
      const before = readCookie(name);
      if (o.dontOverwrite && before !== undefined) return;
      writeCookie(name, v, Number.isNaN(secs) ? '' : secs === 0 ? new Date(0).toUTCString() : new Date(Date.now() + secs * 1000).toUTCString(), path, o.domain);
      if (o.reload && !/\$(now|current)/.test(value)) reloadIfApplied(name, v, before);
    },
    'set-cookie-reload'(name = '', value = '', path = '') {
      const before = readCookie(encodeURIComponent(name));
      impl['set-cookie'](name, value, path || '/');
      reloadIfApplied(encodeURIComponent(name), encodeURIComponent(value), before);
    },
    'trusted-set-local-storage-item'(k, v = '') { try { W.localStorage.setItem(k, expandNow(v)); } catch { /* ignore */ } },
    'trusted-set-session-storage-item'(k, v = '') { try { W.sessionStorage.setItem(k, expandNow(v)); } catch { /* ignore */ } },
    'trusted-set-attr'(selector = '', attr = '', value = '') {
      if (!selector || !attr) return;
      observe(() => {
        try {
          for (const el of document.querySelectorAll(selector)) {
            const v = /^\[[\w-]+\]$/.test(value) ? el.getAttribute(value.slice(1, -1)) || '' : value;
            if (el.getAttribute(attr) !== v) el.setAttribute(attr, v);
          }
        } catch { /* bad selector */ }
      });
    },
    'trusted-click-element'(selectors = '', conditions = '', delay = '') {
      const has = (c) => {
        const not = c.startsWith('!');
        const [, kind, needle] = /^!?(cookie|localStorage):(.+)$/s.exec(c) || [];
        if (!kind) return true;
        const m = toRegex(needle);
        const hay = kind === 'cookie' ? document.cookie.split(/;\s*/) : Object.entries(W.localStorage).map((e) => e.join('='));
        return hay.some((x) => m.test(x)) !== not;
      };
      try { if (!topSplit(conditions, ',').every(has)) return; } catch { return; }
      const steps = topSplit(selectors, ',').filter(Boolean);
      const find = (sel) => {
        let roots = [document];
        const parts = sel.split('>>>').map((x) => x.trim()); // shadow roots
        for (let i = 0; i < parts.length - 1; i++) roots = roots.flatMap((r) => [...r.querySelectorAll(parts[i])].map((e) => e.shadowRoot).filter(Boolean));
        for (const r of roots) { const e = r.querySelector(parts[parts.length - 1]); if (e) return e; }
        return null;
      };
      const until = Date.now() + 10000 + (parseInt(delay, 10) || 0);
      const next = () => {
        if (!steps.length || Date.now() > until) return;
        let el;
        try { el = find(steps[0]); } catch { return; }
        if (!el) { setTimeout(next, 150); return; }
        steps.shift();
        el.click();
        setTimeout(next, 100);
      };
      onReady(() => setTimeout(next, parseInt(delay, 10) || 1));
    },
    'trusted-create-html'(parent = '', html = '', duration = '') {
      if (!parent || !html) return;
      onReady(() => {
        try {
          const target = document.querySelector(parent);
          if (!target) return;
          const policy = htmlPolicy();
          const doc = new DOMParser().parseFromString(policy ? policy.createHTML(html) : html, 'text/html');
          const nodes = [...doc.body.childNodes].map((n) => document.importNode(n, true));
          target.append(...nodes);
          const ms = parseInt(duration, 10);
          if (ms) setTimeout(() => nodes.forEach((n) => n.remove()), ms);
        } catch { /* ignore */ }
      });
    },
    'refresh-defuser'(delay = '') {
      onReady(() => {
        const m = document.querySelector('meta[http-equiv="refresh" i][content]');
        if (!m) return;
        const s = parseFloat(delay || m.getAttribute('content')) || 0;
        setTimeout(() => W.stop(), Math.max(s * 1000 - 200, 1));
      });
    },
    'disable-newtab-links'() {
      document.addEventListener('click', (e) => {
        const a = e.target instanceof Element && e.target.closest('a[target="_blank"]');
        if (a) e.preventDefault();
      }, { capture: true });
    },
    'spoof-css'(selector = '', ...rest) {
      if (!selector || rest.length < 2) return;
      const camel = (p) => p.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      const props = new Map();
      for (let i = 0; i + 1 < rest.length; i += 2) props.set(camel(rest[i]), rest[i + 1]);
      W.getComputedStyle = new Proxy(W.getComputedStyle, {
        apply(t, th, a) {
          const style = Reflect.apply(t, th, a);
          try { if (!(a[0] instanceof Element) || !a[0].matches(selector)) return style; } catch { return style; }
          return new Proxy(style, {
            get(o, p) {
              if (p === 'getPropertyValue') return (n) => props.get(camel(String(n))) ?? o.getPropertyValue(n);
              if (typeof p === 'string' && props.has(camel(p))) return props.get(camel(p));
              const v = o[p];
              return typeof v === 'function' ? v.bind(o) : v;
            },
          });
        },
      });
    },
    'prevent-innerHTML'(selector = '', pattern = '') {
      const d = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
      const m = negatable(pattern);
      Object.defineProperty(Element.prototype, 'innerHTML', {
        ...d,
        set: new Proxy(d.set, {
          apply(t, th, a) {
            try { if ((!selector || th.matches(selector)) && m(a[0])) return undefined; } catch { /* bad selector */ }
            return Reflect.apply(t, th, a);
          },
        }),
      });
    },
    'prevent-dialog'(selector = '') {
      for (const f of ['show', 'showModal']) {
        HTMLDialogElement.prototype[f] = new Proxy(HTMLDialogElement.prototype[f], {
          apply(t, th, a) {
            try { if (!selector || th.matches(selector)) return undefined; } catch { /* bad selector */ }
            return Reflect.apply(t, th, a);
          },
        });
      }
    },
    'prevent-canvas'(type = '') {
      const m = negatable(type);
      wrapNative('HTMLCanvasElement.prototype.getContext', (c) => (m(c.args[0]) ? null : c.call()));
    },
    'alert-buster'() { W.alert = new Proxy(W.alert, { apply() {} }); },
    'close-window'(needle = '') { if (negatable(needle)(location.pathname + location.search)) W.close(); },

    // ---- stand-ins for ad / detection libraries
    'popads-dummy'() {
      for (const n of ['PopAds', 'popns']) try { Object.defineProperty(W, n, { value: {} }); } catch { /* ignore */ }
    },
    'popads.net'() {
      for (const n of ['PopAds', 'popns', '_pop']) try { Object.defineProperty(W, n, { get() { return undefined; }, set() { throw abortError(); } }); } catch { /* ignore */ }
    },
    'fingerprint2'() {
      const done2 = (o, cb) => { const f = typeof o === 'function' ? o : cb; if (typeof f === 'function') setTimeout(() => f('', []), 1); };
      const F = function () {};
      F.prototype.get = done2;
      Object.assign(F, { get: done2, getV18: done2, getPromise: () => Promise.resolve([]), x64hash128: () => '' });
      W.Fingerprint2 = F;
      W.Fingerprint = F;
    },
    'google-ima'() { if (typeof ima === 'function') ima(); },
    'no-setTimeout-if'(needle, delay) { impl._noTimer('setTimeout', needle, delay); },
    'no-setInterval-if'(needle, delay) { impl._noTimer('setInterval', needle, delay); },
    _noTimer(name, needle = '', delay = '') {
      const match = negatable(needle);
      let dNot = false;
      if (delay.startsWith('!')) { dNot = true; delay = delay.slice(1); }
      const d = delay ? parseInt(delay, 10) : NaN;
      W[name] = new Proxy(W[name], {
        apply(t, th, a) {
          const code = typeof a[0] === 'function' ? fnToString(a[0]) : String(a[0]);
          const delayOk = isNaN(d) ? true : ((a[1] === d) !== dNot);
          if (match(code) && delayOk) a[0] = function () {};
          return Reflect.apply(t, th, a);
        },
      });
    },
    'addEventListener-defuser'(type = '', needle = '') {
      const mt = negatable(type);
      const mn = negatable(needle);
      const proto = EventTarget.prototype;
      proto.addEventListener = new Proxy(proto.addEventListener, {
        apply(t, th, a) {
          const h = a[1];
          const s = typeof h === 'function' ? fnToString(h) : String(h);
          if (mt(a[0]) && mn(s)) return undefined;
          return Reflect.apply(t, th, a);
        },
      });
    },
    'remove-attr'(attrs = '', selector = '') {
      const list = attrs.split('|').map((x) => x.trim()).filter(Boolean);
      if (!list.length) return;
      const sel = selector || list.map((a) => `[${CSS.escape(a)}]`).join(',');
      observe(() => {
        try { for (const el of document.querySelectorAll(sel)) for (const a of list) el.removeAttribute(a); } catch { /* bad selector */ }
      });
    },
    'remove-class'(classes = '', selector = '') {
      const list = classes.split('|').map((x) => x.trim()).filter(Boolean);
      if (!list.length) return;
      const sel = selector || list.map((c) => '.' + CSS.escape(c)).join(',');
      observe(() => {
        try { for (const el of document.querySelectorAll(sel)) el.classList.remove(...list); } catch { /* bad selector */ }
      });
    },
    'no-fetch-if'(needle, body) { impl._noFetch(needle, body, '', false); },
    'no-xhr-if'(needle, body) { impl._noXhr(needle, body, false); },
    /** Replacement body. Free text only for the trusted variants. */
    _body(raw = '', trusted) {
      const len = /^length:(\d+)(?:-(\d+))?$/.exec(raw);
      if (len) return 'x '.repeat(Math.ceil(Math.min(Number(len[1]), 500000) / 2)).slice(0, Number(len[1]));
      const known = { emptyObj: '{}', emptyArr: '[]', emptyStr: '', true: 'true', false: 'false' };
      return raw in known ? known[raw] : trusted ? raw : '';
    },
    _noFetch(needle = '', body = '', opts = '', trusted = false) {
      const match = propsMatcher(needle);
      const text = impl._body(body, trusted);
      let init = {};
      try { if (trusted && opts) init = parseJSON(opts); } catch { /* defaults */ }
      W.fetch = new Proxy(W.fetch, {
        apply(t, th, a) {
          let d;
          try { d = fetchDetails(a); if (!match(d)) return Reflect.apply(t, th, a); } catch { return Reflect.apply(t, th, a); }
          const r = new Response(text, { status: 200, statusText: 'OK', headers: init.headers });
          try { Object.defineProperty(r, 'url', { value: new URL(d.url, location.href).href }); } catch { /* ignore */ }
          return Promise.resolve(r);
        },
      });
    },
    _noXhr(needle = '', body = '', trusted = false) {
      const match = propsMatcher(needle);
      const text = impl._body(body, trusted);
      const blocked = new WeakMap();
      const X = XMLHttpRequest.prototype;
      X.open = new Proxy(X.open, {
        apply(t, th, a) {
          if (match({ method: String(a[0]), url: String(a[1]) })) blocked.set(th, String(a[1])); else blocked.delete(th);
          return Reflect.apply(t, th, a);
        },
      });
      X.send = new Proxy(X.send, {
        apply(t, th, a) {
          if (!blocked.has(th)) return Reflect.apply(t, th, a);
          let response = text;
          if (th.responseType === 'json') { try { response = parseJSON(text); } catch { response = null; } }
          else if (th.responseType === 'arraybuffer') response = new TextEncoder().encode(text).buffer;
          else if (th.responseType === 'blob') response = new Blob([text]);
          const props = { readyState: 4, status: 200, statusText: 'OK', response, responseURL: new URL(blocked.get(th), location.href).href };
          if (th.responseType === '' || th.responseType === 'text') props.responseText = text;
          for (const [k, value] of Object.entries(props)) Object.defineProperty(th, k, { value, configurable: true });
          setTimeout(() => {
            for (const e of ['readystatechange', 'load', 'loadend']) th.dispatchEvent(new Event(e));
          }, 1);
          return undefined;
        },
      });
    },
    'no-window-open-if'(needle = '') {
      const m = negatable(needle);
      W.open = new Proxy(W.open, {
        apply(t, th, a) {
          if (m(String(a[0] || ''))) {
            return new Proxy({}, { get: (o, p) => (p === 'closed' ? false : typeof o[p] === 'function' ? () => {} : undefined) });
          }
          return Reflect.apply(t, th, a);
        },
      });
    },
    'noeval-if'(needle = '') {
      const m = negatable(needle);
      W.eval = new Proxy(W.eval, { apply(t, th, a) { if (m(String(a[0]))) return undefined; return Reflect.apply(t, th, a); } });
    },
    'nano-setInterval-booster'(needle = '', delay = '1000', boost = '0.05') { impl._boost('setInterval', needle, delay, boost); },
    'nano-setTimeout-booster'(needle = '', delay = '1000', boost = '0.05') { impl._boost('setTimeout', needle, delay, boost); },
    _boost(name, needle, delay, boost) {
      const m = negatable(needle);
      const d = delay === '*' ? null : parseInt(delay || '1000', 10);
      let b = parseFloat(boost || '0.05');
      if (isNaN(b) || b < 0.001 || b > 50) b = 0.05;
      W[name] = new Proxy(W[name], {
        apply(t, th, a) {
          const code = typeof a[0] === 'function' ? fnToString(a[0]) : String(a[0]);
          if (m(code) && (d === null || a[1] === d)) a[1] = (a[1] || 0) * b;
          return Reflect.apply(t, th, a);
        },
      });
    },
    'remove-node-text'(nodeName = '', needle = '') {
      const mn = negatable(nodeName);
      const mt = negatable(needle);
      const check = (n) => {
        if (mn(n.nodeName.toLowerCase()) && mt(n.textContent)) n.textContent = '';
      };
      new MutationObserver((recs) => {
        for (const r of recs) for (const n of r.addedNodes) {
          if (n.nodeType === 1 || n.nodeType === 3) check(n);
        }
      }).observe(document, { childList: true, subtree: true });
    },
    'set-local-storage-item'(k, v) { impl._storage(W.localStorage, k, v); },
    'set-session-storage-item'(k, v) { impl._storage(W.sessionStorage, k, v); },
    _storage(store, k, v) {
      if (!k) return;
      const allowed = { undefined: undefined, false: 'false', true: 'true', null: 'null', emptyObj: '{}', emptyArr: '[]', '': '', $remove$: null, yes: 'yes', no: 'no', on: 'on', off: 'off' };
      try {
        if (v === '$remove$') store.removeItem(k);
        else if (/^\d+$/.test(v) || v in allowed) store.setItem(k, /^\d+$/.test(v) ? v : allowed[v]);
      } catch { /* ignore */ }
    },
    'set-cookie'(name, value = '', path = '/') {
      if (!name) return;
      const ok = /^(true|false|yes|no|ok|on|off|accept|reject|allow|deny|[0-9]+|)$/i.test(value);
      if (!ok) return;
      document.cookie = `${encodeURIComponent(name)}=${encodeURIComponent(value)}; path=${path}; max-age=31536000`;
    },
    'no-requestAnimationFrame-if'(needle = '') {
      const m = negatable(needle);
      W.requestAnimationFrame = new Proxy(W.requestAnimationFrame, {
        apply(t, th, a) { if (m(fnToString(a[0]))) a[0] = function () {}; return Reflect.apply(t, th, a); },
      });
    },
    'abort-on-stack-trace'(chain, needle = '') {
      if (!chain) return;
      const m = negatable(needle);
      const check = () => { if (m(new Error().stack || '')) throw abortError(); };
      trapChain(W, chain, (obj, prop) => {
        let value = obj[prop];
        try {
          Object.defineProperty(obj, prop, {
            configurable: true,
            get() { check(); return value; },
            set(v) { check(); value = v; },
          });
        } catch { /* ignore */ }
      });
    },
    'remove-cookie'(needle = '') {
      const m = negatable(needle);
      const run = () => {
        for (const c of document.cookie.split(';')) {
          const name = c.split('=')[0].trim();
          if (!name || !m(name)) continue;
          const host = location.hostname;
          for (const d of ['', host, '.' + host, '.' + host.split('.').slice(-2).join('.')]) {
            document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/${d ? '; domain=' + d : ''}`;
          }
        }
      };
      run();
      W.addEventListener('beforeunload', run);
      onReady(run);
    },
    'set-attr'(selector = '', attr = '', value = '') {
      if (!selector || !attr || /^on/i.test(attr)) return;
      if (!/^(|true|false|\d+|\[[\w-]+\])$/.test(value)) return;
      observe(() => {
        try {
          for (const el of document.querySelectorAll(selector)) {
            const v = value.startsWith('[') ? el.getAttribute(value.slice(1, -1)) || '' : value;
            if (el.getAttribute(attr) !== v) el.setAttribute(attr, v);
          }
        } catch { /* bad selector */ }
      });
    },
    'href-sanitizer'(selector = '', source = 'text') {
      if (!selector) return;
      observe(() => {
        try {
          for (const el of document.querySelectorAll(selector)) {
            let url = '';
            if (source === 'text') url = (el.textContent || '').trim();
            else if (/^\[[\w-]+\]$/.test(source)) url = el.getAttribute(source.slice(1, -1)) || '';
            else if (source.startsWith('?')) {
              try { url = new URL(el.href).searchParams.get(source.slice(1)) || ''; } catch { /* ignore */ }
            }
            if (/^https?:\/\//.test(url) && el.href !== url) el.setAttribute('href', url);
          }
        } catch { /* bad selector */ }
      });
    },
    'nobab'() {
      const fake = function () {};
      fake.prototype = { onDetected() { return this; }, onNotDetected(f) { try { f(); } catch { /* ignore */ } return this; }, check() {}, emitEvent() {}, clearEvent() {}, setOption() {} };
      for (const n of ['BlockAdBlock', 'blockAdBlock', 'sniffAdBlock']) {
        try { Object.defineProperty(W, n, { value: n === 'BlockAdBlock' ? fake : new fake(), configurable: true }); } catch { /* ignore */ }
      }
    },
    'nofab'() {
      const Fab = function () {};
      Fab.prototype = { check() {}, clearEvent() {}, emitEvent() {}, on(d, f) { if (!d) try { f(); } catch { /* ignore */ } return this; }, onDetected() { return this; }, onNotDetected(f) { try { f(); } catch { /* ignore */ } return this; }, setOption() {} };
      for (const n of ['FuckAdBlock', 'BlockAdBlock']) try { Object.defineProperty(W, n, { value: Fab, configurable: true }); } catch { /* ignore */ }
      for (const n of ['fuckAdBlock', 'blockAdBlock']) try { Object.defineProperty(W, n, { value: new Fab(), configurable: true }); } catch { /* ignore */ }
    },
    'nowebrtc'() {
      const R = W.RTCPeerConnection;
      if (!R) return;
      W.RTCPeerConnection = function () { return { close() {}, createDataChannel() {}, createOffer() { return Promise.reject(new Error()); }, setRemoteDescription() {} }; };
      W.RTCPeerConnection.prototype = R.prototype;
    },
  };

  for (const call of calls) {
    const sig = JSON.stringify(call);
    if (done.has(sig)) continue;
    done.add(sig);
    const [name, ...args] = call;
    const fn = impl[name];
    if (typeof fn !== 'function' || name.startsWith('_')) continue;
    try { fn(...args.map((a) => (a === undefined ? '' : String(a)))); } catch { /* keep going */ }
  }
}

// ---- shared runner + data-only shards (used by the bundled lists) ----------
// The runner file and a data shard are registered together
// (js: [runner, shard]); Chrome runs them back to back in the page's MAIN
// world before any page script. The runner hands itself over through a
// property the shard immediately deletes, so the page never sees it.
export const RUNNER_KEY = '__openshield_sl_' + 'runner';

/** @param {string} imaSource  resources/google-ima.js, used by the google-ima scriptlet */
export function buildRunnerFile(imaSource = '') {
  return `Object.defineProperty(window, ${JSON.stringify(RUNNER_KEY)}, { value: { run: ${runScriptlets.toString()},\nima: function () {\n${imaSource}\n} }, configurable: true });\n`;
}

export function buildDataShard(hostMap) {
  return `(() => {
  const R = window[${JSON.stringify(RUNNER_KEY)}];
  try { delete window[${JSON.stringify(RUNNER_KEY)}]; } catch {}
  if (!R) return;
  const MAP = JSON.parse(${JSON.stringify(JSON.stringify(hostMap))});
  const labels = (location.hostname || '').split('.');
  const calls = [];
  for (let i = 0; i < labels.length - 1; i++) {
    const k = labels.slice(i).join('.');
    if (MAP[k]) calls.push(...MAP[k]);
  }
  if (calls.length) R.run(calls, R.ima);
})();
`;
}
