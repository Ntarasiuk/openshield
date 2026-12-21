// OpenShield filter compiler.
//
// Converts Adblock Plus / uBlock Origin / AdGuard filter syntax into:
//   - Chrome declarativeNetRequest (DNR) rules           (network blocking)
//   - cosmetic data (element hiding, procedural, styles)  (page cleanup)
//   - scriptlet calls                                     (anti-adblock / ad-script defusing)
//
// Pure ES module with no browser or Node dependencies: it runs in the
// extension service worker (for user filters / custom subscriptions) and in
// Node (tools/build-lists.mjs, for the bundled lists).

export const PRIORITY = {
  block: 10,
  redirect: 15,
  modify: 15,
  allow: 20,
  allowAll: 20,
  important: 30,
};

// $redirect=<name> -> bundled neutered resource
export const REDIRECT_RESOURCES = {
  'noop.js': 'noop.js',
  'noopjs': 'noop.js',
  'abp-resource:blank-js': 'noop.js',
  'noop.txt': 'noop.txt',
  'nooptext': 'noop.txt',
  'noop.html': 'noop.html',
  'noopframe': 'noop.html',
  'noop.css': 'noop.css',
  'noopcss': 'noop.css',
  'noop.json': 'noop.json',
  '1x1.gif': '1x1.gif',
  '1x1-transparent.gif': '1x1.gif',
  '2x2.png': '2x2.png',
  '2x2-transparent.png': '2x2.png',
  '3x2.png': '2x2.png',
  '3x2-transparent.png': '2x2.png',
  '32x32.png': '2x2.png',
  '32x32-transparent.png': '2x2.png',
  'noopmp3-0.1s': 'noop.mp3',
  'noop-0.1s.mp3': 'noop.mp3',
  'noopmp4-1s': 'noop.mp4',
  'noop-1s.mp4': 'noop.mp4',
  'noopvast-2.0': 'noop-vast2.xml',
  'noop-vast2.xml': 'noop-vast2.xml',
  'noopvast-3.0': 'noop-vast3.xml',
  'noop-vast3.xml': 'noop-vast3.xml',
  'noopvast-4.0': 'noop-vast4.xml',
  'noop-vast4.xml': 'noop-vast4.xml',
  'noopvmap-1.0': 'noop-vmap1.xml',
  'noop-vmap1.xml': 'noop-vmap1.xml',
  'empty': 'noop.txt',
  'googlesyndication_adsbygoogle.js': 'googlesyndication_adsbygoogle.js',
  'googlesyndication.com/adsbygoogle.js': 'googlesyndication_adsbygoogle.js',
  'googletagservices_gpt.js': 'googletagservices_gpt.js',
  'googletagservices.com/gpt.js': 'googletagservices_gpt.js',
  'google-analytics_analytics.js': 'google-analytics_analytics.js',
  'google-analytics.com/analytics.js': 'google-analytics_analytics.js',
  'google-analytics_ga.js': 'google-analytics_analytics.js',
  'google-analytics.com/ga.js': 'google-analytics_analytics.js',
  'googletagmanager_gtm.js': 'google-analytics_analytics.js',
  'googletagmanager.com/gtm.js': 'google-analytics_analytics.js',
  'google-ima.js': 'google-ima.js',
  'google-ima3': 'google-ima.js',
  'doubleclick_instream_ad_status.js': 'noop.js',
  'amazon_ads.js': 'noop.js',
  'amazon_apstag.js': 'noop.js',
  'scorecardresearch_beacon.js': 'noop.js',
  'outbrain-widget.js': 'noop.js',
  'fuckadblock.js-3.2.0': 'noop.js',
  'nobab.js': 'noop.js',
  'nofab.js': 'noop.js',
  'popads.js': 'noop.js',
  'prebid-ads.js': 'noop.js',
  'ampproject_v0.js': 'noop.js',
  'click2load.html': 'noop.html',
};

// Scriptlets implemented in extension/shared/scriptlets.js, with aliases
// from uBO and AdGuard naming schemes mapped to a canonical name.
export const SCRIPTLET_ALIASES = {
  'set-constant': 'set-constant', 'set': 'set-constant', 'set-constant.js': 'set-constant',
  'abort-on-property-read': 'abort-on-property-read', 'aopr': 'abort-on-property-read',
  'abort-on-property-write': 'abort-on-property-write', 'aopw': 'abort-on-property-write',
  'abort-current-script': 'abort-current-script', 'acs': 'abort-current-script',
  'abort-current-inline-script': 'abort-current-script', 'acis': 'abort-current-script',
  'json-prune': 'json-prune',
  'no-setTimeout-if': 'no-setTimeout-if', 'nostif': 'no-setTimeout-if',
  'prevent-setTimeout': 'no-setTimeout-if', 'setTimeout-defuser': 'no-setTimeout-if',
  'no-setInterval-if': 'no-setInterval-if', 'nosiif': 'no-setInterval-if',
  'prevent-setInterval': 'no-setInterval-if', 'setInterval-defuser': 'no-setInterval-if',
  'addEventListener-defuser': 'addEventListener-defuser', 'aeld': 'addEventListener-defuser',
  'prevent-addEventListener': 'addEventListener-defuser',
  'remove-attr': 'remove-attr', 'ra': 'remove-attr',
  'remove-class': 'remove-class', 'rc': 'remove-class',
  'no-fetch-if': 'no-fetch-if', 'prevent-fetch': 'no-fetch-if',
  'no-xhr-if': 'no-xhr-if', 'prevent-xhr': 'no-xhr-if',
  'no-window-open-if': 'no-window-open-if', 'nowoif': 'no-window-open-if',
  'window.open-defuser': 'no-window-open-if', 'prevent-window-open': 'no-window-open-if',
  'noeval': 'noeval-if', 'noeval-if': 'noeval-if', 'prevent-eval-if': 'noeval-if',
  'nano-setInterval-booster': 'nano-setInterval-booster', 'nano-sib': 'nano-setInterval-booster',
  'adjust-setInterval': 'nano-setInterval-booster',
  'nano-setTimeout-booster': 'nano-setTimeout-booster', 'nano-stb': 'nano-setTimeout-booster',
  'adjust-setTimeout': 'nano-setTimeout-booster',
  'remove-node-text': 'remove-node-text', 'rmnt': 'remove-node-text',
  'set-local-storage-item': 'set-local-storage-item',
  'set-session-storage-item': 'set-session-storage-item',
  'set-cookie': 'set-cookie',
  'no-requestAnimationFrame-if': 'no-requestAnimationFrame-if', 'norafif': 'no-requestAnimationFrame-if',
  'nowebrtc': 'nowebrtc', 'prevent-webrtc': 'nowebrtc',
  'abort-on-stack-trace': 'abort-on-stack-trace', 'aost': 'abort-on-stack-trace',
  'remove-cookie': 'remove-cookie', 'cookie-remover': 'remove-cookie',
  'set-attr': 'set-attr',
  'href-sanitizer': 'href-sanitizer',
  'nobab': 'nobab', 'bab-defuser': 'nobab', 'prevent-bab': 'nobab',
  'nofab': 'nofab', 'fuckadblock.js-3.2.0': 'nofab', 'prevent-fab-3.2.0': 'nofab',
  // response / JSON editing
  'json-prune-fetch-response': 'json-prune-fetch-response',
  'json-prune-xhr-response': 'json-prune-xhr-response',
  'evaldata-prune': 'evaldata-prune',
  'json-edit': 'json-edit',
  'json-edit-fetch-response': 'json-edit-fetch-response',
  'json-edit-xhr-response': 'json-edit-xhr-response',
  'jsonl-edit-fetch-response': 'jsonl-edit-fetch-response',
  'jsonl-edit-xhr-response': 'jsonl-edit-xhr-response',
  'json-edit-fetch-request': 'json-edit-fetch-request',
  'm3u-prune': 'm3u-prune', 'xml-prune': 'xml-prune',
  // page behaviour
  'set-cookie-reload': 'set-cookie-reload',
  'refresh-defuser': 'refresh-defuser', 'prevent-refresh': 'refresh-defuser',
  'disable-newtab-links': 'disable-newtab-links',
  'spoof-css': 'spoof-css',
  'prevent-innerHTML': 'prevent-innerHTML',
  'prevent-dialog': 'prevent-dialog',
  'prevent-canvas': 'prevent-canvas',
  'alert-buster': 'alert-buster', 'close-window': 'close-window', 'window-close-if': 'close-window',
  // stand-ins for ad / detection libraries
  'popads-dummy': 'popads-dummy', 'popads.net': 'popads.net', 'popads': 'popads.net',
  'fingerprint2': 'fingerprint2', 'google-ima': 'google-ima',
  // Trusted: can rewrite scripts, responses and page HTML. See isTrustedScriptlet().
  'trusted-replace-node-text': 'trusted-replace-node-text', 'trusted-rpnt': 'trusted-replace-node-text',
  'replace-node-text': 'trusted-replace-node-text', 'rpnt': 'trusted-replace-node-text',
  'trusted-replace-fetch-response': 'trusted-replace-fetch-response', 'trusted-rpfr': 'trusted-replace-fetch-response',
  'trusted-replace-xhr-response': 'trusted-replace-xhr-response',
  'trusted-replace-argument': 'trusted-replace-argument',
  'trusted-replace-outbound-text': 'trusted-replace-outbound-text',
  'trusted-edit-inbound-object': 'trusted-edit-inbound-object',
  'trusted-suppress-native-method': 'trusted-suppress-native-method',
  'trusted-prevent-dom-bypass': 'trusted-prevent-dom-bypass',
  'trusted-override-element-method': 'trusted-override-element-method',
  'trusted-set': 'trusted-set-constant', 'trusted-set-constant': 'trusted-set-constant',
  'trusted-set-cookie': 'trusted-set-cookie',
  'trusted-set-local-storage-item': 'trusted-set-local-storage-item',
  'trusted-set-session-storage-item': 'trusted-set-session-storage-item',
  'trusted-set-attr': 'trusted-set-attr',
  'trusted-click-element': 'trusted-click-element',
  'trusted-create-html': 'trusted-create-html',
  'trusted-prevent-fetch': 'trusted-prevent-fetch',
  'trusted-prevent-xhr': 'trusted-prevent-xhr',
};

/**
 * Scriptlets that can put arbitrary code or content into a page. As in uBO,
 * they only run from lists marked trusted and from filters the user typed.
 */
export function isTrustedScriptlet(name) {
  return name.startsWith('trusted-');
}

/** True if a filter line would run a scriptlet. */
export function usesScriptlet(line) {
  const f = parseFilter(String(line));
  return f.kind === 'cosmetic' && f.type === 'scriptlet' && !f.exception;
}

// Values for "!#if" blocks in lists. We're closest to uBO Lite: Chrome, MV3,
// declarativeNetRequest, no HTML filtering.
const LIST_ENV = new Set(['ext_ubol', 'env_chromium', 'env_mv3', 'cap_user_stylesheet']);

function evalListCondition(expr) {
  const toks = expr.match(/&&|\|\||!|\(|\)|[\w.-]+/g) || [];
  let i = 0;
  const atom = () => {
    const t = toks[i++];
    if (t === '!') return !atom();
    if (t === '(') { const v = or(); i++; return v; }
    return t === 'true' || LIST_ENV.has(t);
  };
  const and = () => { let v = atom(); while (toks[i] === '&&') { i++; const r = atom(); v = v && r; } return v; };
  const or = () => { let v = and(); while (toks[i] === '||') { i++; const r = and(); v = v || r; } return v; };
  return or();
}

/** Drop the branches of !#if / !#else / !#endif that don't apply to us. */
export function preprocessList(text) {
  if (!text.includes('!#if')) return text;
  const out = [];
  const stack = []; // { parent, cond }
  let on = true;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('!#')) {
      const m = /^!#(if|else|endif)\b\s*(.*)$/.exec(line);
      if (m) {
        if (m[1] === 'if') { const cond = evalListCondition(m[2]); stack.push({ parent: on, cond }); on = on && cond; }
        else if (stack.length && m[1] === 'else') { const t = stack[stack.length - 1]; on = t.parent && !t.cond; }
        else if (stack.length) on = stack.pop().parent;
      }
      continue;
    }
    if (on) out.push(line);
  }
  return out.join('\n');
}

const RESOURCE_TYPES = {
  script: ['script'],
  image: ['image'],
  stylesheet: ['stylesheet'],
  css: ['stylesheet'],
  object: ['object'],
  'object-subrequest': ['object'],
  xmlhttprequest: ['xmlhttprequest'],
  xhr: ['xmlhttprequest'],
  subdocument: ['sub_frame'],
  frame: ['sub_frame'],
  ping: ['ping'],
  beacon: ['ping'],
  websocket: ['websocket'],
  media: ['media'],
  font: ['font'],
  other: ['other', 'csp_report', 'webbundle', 'webtransport'],
  document: ['main_frame', 'sub_frame'],
  doc: ['main_frame', 'sub_frame'],
};

const ALL_TYPES = [
  'main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object',
  'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket', 'webtransport',
  'webbundle', 'other',
];

// Options that are ignored for network purposes but don't invalidate a filter.
const IGNORED_OPTIONS = new Set([
  'stealth', 'cname', 'genericblock', 'content', 'extension', 'jsinject',
  'urlblock', 'network', 'strict1p', 'strict3p', 'reason',
]);

const COSMETIC_RE =
  /^([^\s#$/]*?)(#@?#\+js|#@?\?#|#@?\$\?#|#@?\$#|#@?%#|#@?#\^|#@?#)(.*)$/;

const PROCEDURAL_MARKERS = [
  ':has-text(', ':-abp-contains(', ':contains(', ':upward(', ':nth-ancestor(',
  ':remove(', ':matches-css(', ':matches-css-before(', ':matches-css-after(',
  ':matches-path(', ':min-text-length(', ':xpath(', ':matches-attr(',
  ':watch-attr(', ':others(', ':remove-attr(', ':remove-class(', ':matches-prop(',
  ':-abp-properties(', ':matches-media(', ':shadow-dom-text(', ':if(', ':if-not(',
];
const PROCEDURAL_SUPPORTED = [
  ':has-text(', ':upward(', ':remove(', ':matches-path(', ':min-text-length(',
  ':matches-css(', ':remove-attr(', ':remove-class(', ':matches-attr(', ':if(', ':if-not(',
];

// ---------------------------------------------------------------- helpers

const FILE_EXTENSIONS = new Set(['js', 'php', 'html', 'htm', 'gif', 'png', 'jpg', 'jpeg', 'css', 'swf',
  'cgi', 'asp', 'aspx', 'json', 'xml', 'txt', 'mp4', 'mp3', 'svg', 'webp', 'jsp', 'ico', 'woff', 'woff2', 'pl', 'min']);

function isAscii(s) {
  // eslint-disable-next-line no-control-regex
  return /^[\x00-\x7F]*$/.test(s);
}

export function toASCIIHost(host) {
  host = host.toLowerCase();
  if (isAscii(host)) return host;
  try {
    return new URL('http://' + host).hostname;
  } catch {
    return null;
  }
}

function splitEscaped(s, sep) {
  const out = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && s[i + 1] === sep) { cur += sep; i++; continue; }
    if (c === sep) { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  out.push(cur);
  return out;
}

// Parse "a.com|~b.com" (network) or "a.com,~b.com" (cosmetic) domain lists.
function parseDomains(s, sep) {
  const include = [];
  const exclude = [];
  let entityOnly = false;
  for (let d of s.split(sep)) {
    d = d.trim();
    if (!d) continue;
    let neg = false;
    if (d.startsWith('~')) { neg = true; d = d.slice(1); }
    if (d.startsWith('/')) continue; // regex domains unsupported
    const ascii = toASCIIHost(d);
    if (!ascii) continue;
    (neg ? exclude : include).push(ascii);
  }
  if (include.length && include.every((d) => d.endsWith('.*'))) entityOnly = true;
  return { include, exclude, entityOnly };
}

// uBO scriptlet arguments: comma separated, "\\," is a literal comma, and an
// argument fully wrapped in '…', "…" or `…` may contain bare commas.
function parseScriptletArgs(s) {
  const out = [];
  let i = 0;
  for (;;) {
    while (s[i] === ' ' || s[i] === '\t') i++;
    const q = s[i];
    if (q === "'" || q === '"' || q === '`') {
      let j = i + 1;
      while (j < s.length && s[j] !== q) j += s[j] === '\\' ? 2 : 1;
      const tail = j < s.length ? /^\s*(,|$)/.exec(s.slice(j + 1)) : null;
      if (tail) {
        out.push(s.slice(i + 1, j).replaceAll('\\' + q, q));
        if (!tail[1]) return out;
        i = j + 1 + tail[0].length;
        continue;
      }
    }
    let cur = '';
    while (i < s.length && s[i] !== ',') {
      if (s[i] === '\\' && s[i + 1] === ',') { cur += ','; i += 2; continue; }
      if (s[i] === '\\' && i + 1 < s.length) { cur += s[i] + s[i + 1]; i += 2; continue; }
      cur += s[i++];
    }
    out.push(cur.trim());
    if (i >= s.length) return out;
    i++;
  }
}

function uniq(a) {
  return [...new Set(a)];
}

function findOptionsIndex(s) {
  const optionLike = (rest) => /^~?[a-z0-9_-]+(=|,|$)/i.test(rest);
  if (s.startsWith('/')) {
    // Regex filter ("/re/$opts"): options start right after a closing "/".
    for (let i = 2; i < s.length; i++) {
      if (s[i] === '$' && s[i - 1] === '/' && optionLike(s.slice(i + 1))) return i;
    }
    if (s.length > 2 && s.endsWith('/')) return -1; // whole line is a regex
    // Otherwise it's a plain path ("/ads/x.js$script"): fall through.
  }
  // Scan from the end for a '$' followed by something that looks like options.
  for (let i = s.length - 1; i >= 0; i--) {
    if (s[i] !== '$') continue;
    if (s[i - 1] === '$') return -1; // "$$" = AdGuard HTML filtering
    if (optionLike(s.slice(i + 1))) return i;
  }
  return -1;
}

/** Reject regexes that Chrome's RE2 engine can't compile (a single bad one fails the whole ruleset). */
export function re2Incompatible(re) {
  if (/\(\?(?:[=!>]|<[=!a-zA-Z])|\\[1-9]|\\k<|[*+?}]\+|\\[ZAGhHRXK]/.test(re)) return 'uses lookaround, backreferences or other features RE2 lacks';
  for (const m of re.matchAll(/\{(\d+)(?:,(\d*))?\}/g)) {
    if (Number(m[1]) > 1000 || (m[2] && Number(m[2]) > 1000)) return 'repetition count above 1000';
  }
  try { new RegExp(re); } catch { return 'invalid regular expression'; }
  if (re.length > 1000) return 'regex too long';
  return null;
}

// ------------------------------------------------------------ classification

/**
 * Parse one filter line into a structured description (no DNR yet).
 * Returns { kind, ... } where kind is one of:
 *   'empty' | 'comment' | 'network' | 'cosmetic' | 'unsupported'
 */
export function parseFilter(raw) {
  const line = raw.trim();
  if (!line) return { kind: 'empty' };
  if (line.startsWith('!') || line.startsWith('[') || line.startsWith('# ') || line === '#') {
    return { kind: 'comment' };
  }

  // hosts-file style: "0.0.0.0 domain" / "127.0.0.1 domain"
  const hosts = /^(?:0\.0\.0\.0|127\.0\.0\.1|::1?)\s+([^\s#]+)/.exec(line);
  if (hosts) {
    const h = hosts[1].toLowerCase();
    if (h === 'localhost' || h === '0.0.0.0' || h.endsWith('.localdomain')) return { kind: 'comment' };
    return parseNetwork(`||${h}^`, line);
  }

  if (/^[^\s#$/]*\$@?\$/.test(line)) {
    return { kind: 'unsupported', reason: 'HTML filtering ($$) is not possible in Chrome MV3' };
  }

  const m = COSMETIC_RE.exec(line);
  if (m && !/^[|@/]/.test(line)) return parseCosmetic(m[1], m[2], m[3], line);
  if (line.startsWith('#')) return { kind: 'comment' }; // hosts-file comment
  return parseNetwork(line, line);
}

function parseCosmetic(domainPart, sep, body, raw) {
  const exception = sep.includes('@');
  const domains = domainPart && domainPart !== '*' ? parseDomains(domainPart, ',') : { include: [], exclude: [] };
  if (domainPart && domainPart !== '*' && !domains.include.length && !domains.exclude.length) {
    return { kind: 'unsupported', reason: 'no usable domains' };
  }
  body = body.trim();

  if (sep.endsWith('^')) {
    return { kind: 'unsupported', reason: 'HTML filtering (##^) is not possible in Chrome MV3' };
  }

  // Scriptlets: uBO ##+js(name, args) / AdGuard #%#//scriptlet('name', 'args')
  if (sep.endsWith('+js') || sep.includes('%')) {
    let call;
    if (sep.endsWith('+js')) {
      const sm = /^\((.*)\)$/.exec(body);
      if (!sm) return { kind: 'unsupported', reason: 'malformed +js()' };
      const inner = sm[1].trim();
      if (!inner) {
        if (!exception) return { kind: 'unsupported', reason: 'empty +js()' };
        call = ['*'];
      } else {
        call = parseScriptletArgs(inner);
      }
    } else {
      const sm = /^\/\/scriptlet\((.*)\)$/.exec(body);
      if (!sm) return { kind: 'unsupported', reason: 'raw JavaScript injection (#%#) is not supported' };
      call = parseQuotedArgs(sm[1]);
      if (!call) return { kind: 'unsupported', reason: 'malformed scriptlet()' };
    }
    let name = call[0].replace(/^ubo-/, '').replace(/\.js$/, '');
    if (name !== '*') {
      const canon = SCRIPTLET_ALIASES[name] || SCRIPTLET_ALIASES[name + '.js'];
      if (!canon) return { kind: 'unsupported', reason: `scriptlet "${name}" is not implemented` };
      name = canon;
    }
    if (!exception && !domains.include.length) {
      return { kind: 'unsupported', reason: 'generic scriptlets are not allowed (add a domain)' };
    }
    return { kind: 'cosmetic', type: 'scriptlet', exception, domains, call: [name, ...call.slice(1)], raw };
  }

  // AdGuard CSS injection: "sel { decl }"
  if (sep.includes('$')) {
    const cm = /^(.+?)\s*\{([^{}]*)\}\s*$/.exec(body);
    if (!cm) return { kind: 'unsupported', reason: 'malformed CSS injection' };
    if (!domains.include.length) return { kind: 'unsupported', reason: 'generic CSS injection not allowed' };
    if (/:has-text|:contains|:-abp-|:upward/.test(cm[1])) return { kind: 'unsupported', reason: 'procedural CSS injection' };
    if (/url\(|expression\(|javascript:/i.test(cm[2])) return { kind: 'unsupported', reason: 'unsafe CSS' };
    return { kind: 'cosmetic', type: 'style', exception, domains, css: `${cm[1].trim()} { ${cm[2].trim()} }`, raw };
  }

  let sel = body
    .replace(/:-abp-has\(/g, ':has(')
    .replace(/:-abp-contains\(/g, ':has-text(')
    .replace(/:contains\(/g, ':has-text(')
    .replace(/:nth-ancestor\(/g, ':upward(');
  if (!sel) return { kind: 'unsupported', reason: 'empty selector' };
  if (/\[-ext-/.test(sel)) return { kind: 'unsupported', reason: 'AdGuard [-ext-] syntax' };

  // uBO ":style(...)" with a plain CSS prefix -> style injection
  const st = /^(.*?):style\((.*)\)$/.exec(sel);
  if (st && !hasProcedural(st[1])) {
    if (!domains.include.length) return { kind: 'unsupported', reason: 'generic :style() not allowed' };
    if (/url\(|expression\(|javascript:/i.test(st[2])) return { kind: 'unsupported', reason: 'unsafe CSS' };
    return { kind: 'cosmetic', type: 'style', exception, domains, css: `${st[1]} { ${st[2]} }`, raw };
  }

  if (hasProcedural(sel) || /:remove\(\)$/.test(sel)) {
    const unsupported = PROCEDURAL_MARKERS.find((mk) => sel.includes(mk) && !PROCEDURAL_SUPPORTED.includes(mk));
    if (unsupported) return { kind: 'unsupported', reason: `procedural operator ${unsupported.slice(0, -1)} is not implemented` };
    if (sel.includes(':style(')) return { kind: 'unsupported', reason: ':style() after a procedural operator' };
    if (!exception && !domains.include.length) {
      return { kind: 'unsupported', reason: 'generic procedural filters are not allowed (add a domain)' };
    }
    return { kind: 'cosmetic', type: 'procedural', exception, domains, selector: sel, raw };
  }
  if (sel.includes(':style(')) return { kind: 'unsupported', reason: 'unsupported :style() form' };
  if (/[{}]/.test(sel) || sel.includes('</')) return { kind: 'unsupported', reason: 'invalid selector' };
  return { kind: 'cosmetic', type: 'hide', exception, domains, selector: sel, raw };
}

function hasProcedural(sel) {
  return PROCEDURAL_MARKERS.some((m) => sel.includes(m)) || sel.includes(':remove(');
}

function parseQuotedArgs(s) {
  const out = [];
  const re = /\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")\s*(,|$)/gy;
  let m;
  let last = 0;
  while ((m = re.exec(s)) !== null) {
    out.push((m[1] ?? m[2]).replace(/\\(.)/g, '$1'));
    last = re.lastIndex;
    if (!m[3]) break;
    if (re.lastIndex >= s.length) break;
  }
  if (!out.length || last < s.trim().length) return out.length ? out : null;
  return out;
}

// ---------------------------------------------------------------- network

function parseNetwork(line, raw) {
  let s = line;
  let exception = false;
  if (s.startsWith('@@')) { exception = true; s = s.slice(2); }

  let pattern = s;
  let optText = '';
  const oi = findOptionsIndex(s);
  if (oi !== -1) { pattern = s.slice(0, oi); optText = s.slice(oi + 1); }

  const opts = {
    types: new Set(), notTypes: new Set(), domainsInclude: [], domainsExclude: [],
    to: [], notTo: [], thirdParty: null, matchCase: false, important: false,
    badfilter: false, redirect: null, removeparam: null, csp: null,
    methods: [], notMethods: [], cosmetic: new Set(), popupOnly: false,
  };

  let sawPopup = false;
  for (let o of splitEscaped(optText, ',')) {
    o = o.trim();
    if (!o) continue;
    const eq = o.indexOf('=');
    let name = (eq === -1 ? o : o.slice(0, eq)).toLowerCase();
    const value = eq === -1 ? '' : o.slice(eq + 1);
    let neg = false;
    if (name.startsWith('~')) { neg = true; name = name.slice(1); }
    if (name.startsWith('_')) continue; // uBO noop option

    if (RESOURCE_TYPES[name]) {
      for (const t of RESOURCE_TYPES[name]) (neg ? opts.notTypes : opts.types).add(t);
      continue;
    }
    switch (name) {
      case 'all':
        for (const t of ALL_TYPES) opts.types.add(t);
        break;
      case 'popup': case 'popunder':
        sawPopup = true; break;
      case 'webrtc':
        sawPopup = true; break; // treated as "unsupported type"
      case 'third-party': case '3p':
        opts.thirdParty = !neg; break;
      case 'first-party': case '1p':
        opts.thirdParty = neg; break;
      case 'strict1p': opts.thirdParty = false; break;
      case 'strict3p': opts.thirdParty = true; break;
      case 'domain': case 'from': {
        const d = parseDomains(value, '|');
        if (d.entityOnly) return { kind: 'unsupported', reason: 'entity domains (example.*) are not supported in network filters' };
        opts.domainsInclude.push(...d.include.filter((x) => !x.endsWith('.*')));
        opts.domainsExclude.push(...d.exclude.filter((x) => !x.endsWith('.*')));
        break;
      }
      case 'to': {
        const d = parseDomains(value, '|');
        opts.to.push(...d.include.filter((x) => !x.endsWith('.*')));
        opts.notTo.push(...d.exclude.filter((x) => !x.endsWith('.*')));
        break;
      }
      case 'denyallow': {
        const d = parseDomains(value, '|');
        opts.notTo.push(...d.include);
        break;
      }
      case 'method':
        for (let m of value.toLowerCase().split('|')) {
          if (m.startsWith('~')) opts.notMethods.push(m.slice(1)); else if (m) opts.methods.push(m);
        }
        break;
      case 'match-case': opts.matchCase = !neg; break;
      case 'important': opts.important = true; break;
      case 'badfilter': opts.badfilter = true; break;
      case 'redirect': case 'redirect-rule': case 'rewrite':
        opts.redirect = value.replace(/^abp-resource:/, '').replace(/:\d+$/, '');
        break;
      case 'empty': opts.redirect = 'noop.txt'; break;
      case 'mp4': opts.redirect = 'noop-1s.mp4'; break;
      case 'removeparam': case 'queryprune':
        opts.removeparam = value || '*'; break;
      case 'csp':
        opts.csp = value; break;
      case 'inline-script':
        opts.csp = "script-src 'unsafe-eval' * blob: data:"; break;
      case 'inline-font':
        opts.csp = 'font-src *'; break;
      case 'elemhide': case 'ehide':
        opts.cosmetic.add('elemhide'); break;
      case 'generichide': case 'ghide':
        opts.cosmetic.add('generichide'); break;
      case 'specifichide': case 'shide':
        opts.cosmetic.add('specifichide'); break;
      default:
        if (IGNORED_OPTIONS.has(name)) break;
        return { kind: 'unsupported', reason: `option $${name} is not supported` };
    }
  }

  if (sawPopup && opts.types.size === 0) {
    // Enforced by the service worker (closes matching pop-up tabs) — not DNR.
    if (opts.redirect || opts.removeparam || opts.csp) return { kind: 'unsupported', reason: 'unsupported $popup combination' };
    return { kind: 'network', popup: true, exception, pattern, opts, raw };
  }

  return { kind: 'network', exception, pattern, opts, raw };
}

/** Convert a parsed network filter into a DNR rule (without id), or an error. */
export function networkToDNR(f) {
  if (f.kind !== 'network') return { error: f.reason || `not a network filter (${f.kind})` };
  if (f.popup) return { error: '$popup filters are enforced by closing pop-up tabs, not by DNR' };
  const { opts } = f;
  let pattern = f.pattern;

  // Cosmetic-only exception options ($elemhide, $generichide) produce no DNR rule.
  if (opts.cosmetic.size) {
    if (!f.exception) return { error: '$elemhide/$generichide only valid in exceptions' };
    return { cosmeticException: true };
  }

  const condition = {};
  let action;
  let priority;

  // --- pattern
  if (pattern.length > 2 && pattern.startsWith('/') && pattern.endsWith('/')) {
    const re = pattern.slice(1, -1);
    const bad = re2Incompatible(re);
    if (bad) return { error: `regex ${bad}` };
    if (!isAscii(re)) return { error: 'non-ASCII regex' };
    condition.regexFilter = re;
  } else {
    while (pattern.startsWith('*') && pattern.length > 1) pattern = pattern.slice(1);
    while (pattern.endsWith('*') && pattern.length > 1 && !pattern.endsWith('\\*')) pattern = pattern.slice(0, -1);
    if (pattern === '*' || pattern === '|' || pattern === '||') pattern = '';
    if (pattern.startsWith('||*')) pattern = pattern.slice(3);
    if (pattern.startsWith('||.')) pattern = pattern.slice(2);
    // Bare hostnames ("email.tracker.example.com") are effectively host
    // filters; anchoring them lets the compiler group them (huge rule savings).
    const bare = /^[a-z0-9-]+(\.[a-z0-9-]+){2,}$/i.exec(pattern);
    if (bare && !FILE_EXTENSIONS.has(pattern.slice(pattern.lastIndexOf('.') + 1).toLowerCase())) {
      pattern = `||${pattern}^`;
    }
    if (pattern) {
      // Host part to lowercase/punycode for "||host..." patterns
      if (pattern.startsWith('||')) {
        const hm = /^\|\|([^/^:*?|]+)(.*)$/.exec(pattern);
        if (hm) {
          const host = toASCIIHost(hm[1]);
          if (!host) return { error: 'invalid host' };
          pattern = `||${host}${hm[2]}`;
        }
      }
      if (!isAscii(pattern)) return { error: 'non-ASCII pattern' };
      const inner = pattern.replace(/^\|\|?/, '').replace(/\|$/, '');
      if (inner.includes('|')) return { error: 'misplaced | anchor' };
      condition.urlFilter = pattern;
    }
  }

  // --- options -> condition
  if (opts.matchCase) condition.isUrlFilterCaseSensitive = true;
  if (opts.thirdParty === true) condition.domainType = 'thirdParty';
  if (opts.thirdParty === false) condition.domainType = 'firstParty';

  let types = [...opts.types];
  const notTypes = [...opts.notTypes];
  const docOnly = types.length && types.every((t) => t === 'main_frame' || t === 'sub_frame');

  if (opts.domainsInclude.length) {
    // For document-level filters, "domain=" refers to the document itself.
    if (docOnly && types.includes('main_frame') && !f.exception) condition.requestDomains = uniq(opts.domainsInclude);
    else condition.initiatorDomains = uniq(opts.domainsInclude);
  }
  if (opts.domainsExclude.length) condition.excludedInitiatorDomains = uniq(opts.domainsExclude);
  if (opts.to.length) condition.requestDomains = uniq([...(condition.requestDomains || []), ...opts.to]);
  if (opts.notTo.length) condition.excludedRequestDomains = uniq(opts.notTo);
  if (opts.methods.length) condition.requestMethods = uniq(opts.methods);
  if (opts.notMethods.length) condition.excludedRequestMethods = uniq(opts.notMethods);

  // --- action
  if (f.exception) {
    if (opts.removeparam || opts.csp || opts.redirect) {
      return { error: 'exceptions for $removeparam/$csp/$redirect are not supported' };
    }
    if (docOnly && types.includes('main_frame')) {
      action = { type: 'allowAllRequests' };
      priority = PRIORITY.allowAll;
      types = types.filter((t) => t === 'main_frame' || t === 'sub_frame');
    } else {
      action = { type: 'allow' };
      priority = PRIORITY.allow;
    }
  } else if (opts.redirect) {
    const file = REDIRECT_RESOURCES[opts.redirect];
    if (!file) {
      // Unknown resource: fall back to a plain block (safer than nothing).
      action = { type: 'block' };
      priority = PRIORITY.block;
    } else {
      action = { type: 'redirect', redirect: { extensionPath: `/resources/${file}` } };
      priority = PRIORITY.redirect;
    }
  } else if (opts.removeparam) {
    const p = opts.removeparam;
    if (p === '*') {
      action = { type: 'redirect', redirect: { transform: { query: '' } } };
    } else if (/^[\w.\-[\]]+$/.test(p)) {
      action = { type: 'redirect', redirect: { transform: { queryTransform: { removeParams: [p] } } } };
    } else {
      return { error: 'regex/negated $removeparam is not supported' };
    }
    priority = PRIORITY.modify;
    if (!types.length) types = ['main_frame', 'sub_frame', 'xmlhttprequest', 'script', 'image', 'other'];
  } else if (opts.csp) {
    if (/report-(uri|to)/i.test(opts.csp)) return { error: 'csp report directives not allowed' };
    action = {
      type: 'modifyHeaders',
      responseHeaders: [{ header: 'content-security-policy', operation: 'append', value: opts.csp }],
    };
    priority = PRIORITY.modify;
    if (!types.length) types = ['main_frame', 'sub_frame'];
  } else {
    action = { type: 'block' };
    priority = opts.important ? PRIORITY.important : PRIORITY.block;
  }
  if (opts.important && f.exception) priority = PRIORITY.important + 1;

  if (types.length) condition.resourceTypes = uniq(types);
  if (notTypes.length) condition.excludedResourceTypes = uniq(notTypes);
  if (condition.resourceTypes && condition.excludedResourceTypes) {
    condition.resourceTypes = condition.resourceTypes.filter((t) => !notTypes.includes(t));
    delete condition.excludedResourceTypes;
    if (!condition.resourceTypes.length) return { error: 'no resource types left' };
  }

  // Safety: refuse rules with no constraints at all (would block the web).
  const constrained =
    condition.urlFilter || condition.regexFilter || condition.initiatorDomains ||
    condition.requestDomains || (condition.resourceTypes && action.type !== 'block');
  if (!constrained) return { error: 'filter would match every request' };
  if (condition.urlFilter && condition.urlFilter.replace(/[|^*]/g, '').length < 3 &&
      !condition.initiatorDomains && !condition.requestDomains) {
    return { error: 'pattern too short / too broad' };
  }

  return { rule: { priority, action, condition } };
}

/** Normalize a filter line for $badfilter comparison. */
function badfilterKey(raw) {
  return raw.trim()
    .replace(/([$,])badfilter(?=,|$)/, '$1')
    .replace(/,,/g, ',')
    .replace(/[$,]$/, '');
}

// Merge "||host^" block rules that share identical options into one rule
// with a requestDomains list. Massive reduction in rule count.
function groupRules(rules) {
  const groups = new Map();
  const out = [];
  for (const r of rules) {
    const c = r.condition;
    const m = c.urlFilter && /^\|\|([a-z0-9.-]+)\^$/.exec(c.urlFilter);
    if (!m || c.requestDomains || c.regexFilter || c.isUrlFilterCaseSensitive) { out.push(r); continue; }
    const rest = { ...c };
    delete rest.urlFilter;
    const key = JSON.stringify([r.priority, r.action, rest]);
    let g = groups.get(key);
    if (!g) { g = { base: { priority: r.priority, action: r.action, condition: rest }, domains: new Set() }; groups.set(key, g); }
    g.domains.add(m[1]);
  }
  for (const g of groups.values()) {
    const domains = [...g.domains];
    // Drop subdomains already covered by a parent in the same group.
    const set = new Set(domains);
    const reduced = domains.filter((d) => {
      let i = d.indexOf('.');
      while (i !== -1) {
        if (set.has(d.slice(i + 1))) return false;
        i = d.indexOf('.', i + 1);
      }
      return true;
    }).sort();
    for (let i = 0; i < reduced.length; i += 5000) {
      out.push({
        priority: g.base.priority,
        action: g.base.action,
        condition: { ...g.base.condition, requestDomains: reduced.slice(i, i + 5000) },
      });
    }
  }
  return out;
}

export function emptyCosmetic() {
  return {
    generic: [], genericExceptions: [],
    hostHide: {}, hostUnhide: {}, hostProcedural: {}, hostStyle: {},
    hostScriptlets: {}, hostScriptletExceptions: {},
    generichide: [], elemhide: [], specifichide: [],
    popupBlock: [], popupAllow: [], popupHosts: [],
  };
}

/** ABP pattern -> RegExp source (for pop-up matching in the service worker). */
export function patternToRegex(pattern) {
  if (pattern.length > 2 && pattern.startsWith('/') && pattern.endsWith('/')) return pattern.slice(1, -1);
  let re = '';
  let p = pattern;
  if (p.startsWith('||')) { re = '^[a-z-]+:\\/\\/(?:[^/?#]*\\.)?'; p = p.slice(2); }
  else if (p.startsWith('|')) { re = '^'; p = p.slice(1); }
  let end = '';
  if (p.endsWith('|')) { end = '$'; p = p.slice(0, -1); }
  re += p.replace(/[.+?${}()[\]\\/]/g, '\\$&').replace(/\*/g, '.*').replace(/\^/g, '(?:[^\\w.%-]|$)');
  return re + end;
}

function popupPattern(f) {
  if (f.opts.domainsInclude.length > 50) return null;
  const hm = /^\|\|([a-z0-9.-]+)\^$/.exec(f.pattern);
  if (hm && !f.exception && !f.opts.domainsInclude.length && !f.opts.domainsExclude.length && f.opts.thirdParty === null) {
    return { host: hm[1] };
  }
  return {
    re: f.pattern ? patternToRegex(f.pattern) : '',
    domains: f.opts.domainsInclude,
    notDomains: f.opts.domainsExclude,
    tp: f.opts.thirdParty,
  };
}

function push(map, key, val) {
  (map[key] || (map[key] = [])).push(val);
}

function hostFromPattern(pattern) {
  const m = /^\|\|([a-z0-9.-]+)\^?\|?$/i.exec(pattern) || /^\|?https?:\/\/([a-z0-9.-]+)\/?\^?\|?$/i.exec(pattern);
  return m ? m[1].toLowerCase() : null;
}

/**
 * Compile an entire filter list.
 * @param {string} text  raw list text
 * @param {object} [o]   { maxRegex = 900, trusted = false, blockDocuments = false, scriptlets = true }
 *   scriptlets: false drops every +js() line, exceptions too. Use it for anything
 *   that came over the network: what runs in pages is decided by the package.
 * @returns {{ rules: object[], cosmetic: object, stats: object, errors: {line:string, reason:string}[] }}
 */
export function compileFilterList(text, o = {}) {
  const it = compileSteps(text, o);
  for (;;) { const r = it.next(); if (r.done) return r.value; }
}

/** Same result, but gives the event loop a turn every ~12 ms (service worker). */
export async function compileFilterListAsync(text, o = {}) {
  const it = compileSteps(text, o);
  let t = performance.now();
  for (;;) {
    const r = it.next();
    if (r.done) return r.value;
    if (performance.now() - t > 12) { await new Promise((res) => setTimeout(res, 0)); t = performance.now(); }
  }
}

function* compileSteps(text, o) {
  const maxRegex = o.maxRegex ?? 900;
  text = preprocessList(text);
  // Malware/phishing lists: also block top-level navigation to listed hosts.
  if (o.blockDocuments) text = text.replace(/^(\|\|[^$\s]+\^)\s*$/gm, '$1$all');
  const lines = text.split(/\r?\n/);
  const stats = { lines: 0, network: 0, cosmetic: 0, scriptlets: 0, unsupported: 0, rules: 0, regex: 0 };
  const errors = [];

  // Pass 1: collect $badfilter
  const bad = new Set();
  for (const l of lines) {
    if (l.includes('badfilter')) {
      const p = parseFilter(l);
      if (p.kind === 'network' && p.opts.badfilter) bad.add(badfilterKey(l));
    }
  }

  const rules = [];
  const seen = new Set();
  const cos = emptyCosmetic();
  const sets = {
    generic: new Set(), genericExceptions: new Set(),
  };

  let n = 0;
  for (const raw of lines) {
    if (++n % 250 === 0) yield;
    const line = raw.trim();
    if (!line) continue;
    const f = parseFilter(line);
    if (f.kind === 'empty' || f.kind === 'comment') continue;
    stats.lines++;
    if (f.kind === 'unsupported') {
      stats.unsupported++;
      if (errors.length < 5000) errors.push({ line, reason: f.reason });
      continue;
    }
    if (f.kind === 'network') {
      if (f.opts.badfilter || bad.has(line)) continue;
      if (f.popup) {
        const p = popupPattern(f);
        if (!p) { stats.unsupported++; continue; }
        (f.exception ? cos.popupAllow : cos.popupBlock).push(p);
        stats.network++;
        continue;
      }
      const r = networkToDNR(f);
      if (r.error) {
        stats.unsupported++;
        if (errors.length < 5000) errors.push({ line, reason: r.error });
        continue;
      }
      if (r.cosmeticException) {
        const host = hostFromPattern(f.pattern);
        const hosts = host ? [host] : f.opts.domainsInclude;
        if (!hosts.length) { stats.unsupported++; continue; }
        for (const flag of f.opts.cosmetic) cos[flag].push(...hosts);
        stats.cosmetic++;
        continue;
      }
      if (r.rule.condition.regexFilter) {
        if (stats.regex >= maxRegex) { stats.unsupported++; continue; }
        stats.regex++;
      }
      const key = JSON.stringify(r.rule);
      if (seen.has(key)) continue;
      seen.add(key);
      rules.push(r.rule);
      stats.network++;
      continue;
    }

    // cosmetic
    const { include, exclude } = f.domains;
    if (f.type === 'scriptlet') {
      if (o.scriptlets === false) {
        stats.unsupported++;
        if (errors.length < 5000) errors.push({ line, reason: 'scriptlets in downloaded lists are ignored' });
        continue;
      }
      if (!o.trusted && !f.exception && isTrustedScriptlet(f.call[0])) {
        stats.unsupported++;
        if (errors.length < 5000) errors.push({ line, reason: `scriptlet "${f.call[0]}" is only allowed from trusted lists` });
        continue;
      }
      stats.scriptlets++;
      if (f.exception) {
        for (const h of include.length ? include : ['*']) push(cos.hostScriptletExceptions, h, f.call[0] === '*' ? '*' : JSON.stringify(f.call));
      } else {
        for (const h of include) push(cos.hostScriptlets, h, f.call);
        for (const h of exclude) push(cos.hostScriptletExceptions, h, JSON.stringify(f.call));
      }
      continue;
    }
    stats.cosmetic++;
    if (f.type === 'style') {
      if (f.exception) continue;
      for (const h of include) push(cos.hostStyle, h, f.css);
      continue;
    }
    const target = f.type === 'procedural' ? cos.hostProcedural : cos.hostHide;
    if (f.exception) {
      if (!include.length) sets.genericExceptions.add(f.selector);
      for (const h of include) push(cos.hostUnhide, h, f.selector);
      continue;
    }
    if (!include.length) {
      sets.generic.add(f.selector);
      for (const h of exclude) push(cos.hostUnhide, h, f.selector);
    } else {
      for (const h of include) push(target, h, f.selector);
      for (const h of exclude) push(cos.hostUnhide, h, f.selector);
    }
  }

  cos.generic = [...sets.generic].filter((s) => !sets.genericExceptions.has(s));
  cos.genericExceptions = [...sets.genericExceptions];
  for (const k of ['hostHide', 'hostUnhide', 'hostProcedural', 'hostStyle']) {
    for (const h of Object.keys(cos[k])) cos[k][h] = uniq(cos[k][h]);
  }
  for (const k of ['generichide', 'elemhide', 'specifichide']) cos[k] = uniq(cos[k]);
  // Plain "||host^$popup" filters are stored as a compact host list.
  const popHosts = cos.popupBlock.filter((p) => p.host).map((p) => p.host);
  cos.popupBlock = cos.popupBlock.filter((p) => !p.host);
  cos.popupHosts = uniq(popHosts);

  yield;
  const grouped = groupRules(rules);
  stats.rules = grouped.length;
  return { rules: grouped, cosmetic: cos, stats, errors };
}

/**
 * Explain what a single filter line does — used by the UI and the agent API
 * to validate filters before saving them.
 */
export function explainFilter(line) {
  const f = parseFilter(line);
  switch (f.kind) {
    case 'empty': return { ok: false, kind: 'empty', message: 'Empty line' };
    case 'comment': return { ok: true, kind: 'comment', message: 'Comment (ignored)' };
    case 'unsupported': return { ok: false, kind: 'unsupported', message: f.reason };
    case 'network': {
      if (f.opts.badfilter) return { ok: true, kind: 'network', message: 'Disables the matching filter ($badfilter)' };
      if (f.popup) return { ok: true, kind: 'popup', message: f.exception ? 'Allows matching pop-ups' : 'Closes pop-up tabs/windows matching this pattern' };
      const r = networkToDNR(f);
      if (r.error) return { ok: false, kind: 'network', message: r.error };
      if (r.cosmeticException) return { ok: true, kind: 'cosmetic-exception', message: `Disables ${[...f.opts.cosmetic].join(', ')} on matching sites` };
      const a = r.rule.action.type;
      const verb = { block: 'Blocks', allow: 'Allows', allowAllRequests: 'Allows everything on', redirect: 'Redirects/rewrites', modifyHeaders: 'Adds a CSP header to' }[a] || a;
      return { ok: true, kind: 'network', message: `${verb} matching requests`, rule: r.rule };
    }
    case 'cosmetic': {
      const where = f.domains.include.length ? `on ${f.domains.include.join(', ')}` : 'on all sites';
      const not = f.domains.exclude.length ? ` (except ${f.domains.exclude.join(', ')})` : '';
      let what;
      if (f.type === 'hide') what = f.exception ? `Un-hides "${f.selector}"` : `Hides elements matching "${f.selector}"`;
      else if (f.type === 'procedural') what = f.exception ? `Disables procedural filter "${f.selector}"` : `Procedurally hides/removes "${f.selector}"`;
      else if (f.type === 'style') what = `Injects CSS "${f.css}"`;
      else what = f.exception ? `Disables scriptlet ${f.call[0]}` : `Runs scriptlet ${f.call[0]}(${f.call.slice(1).join(', ')})`;
      return { ok: true, kind: f.type, message: `${what} ${where}${not}` };
    }
  }
  return { ok: false, kind: 'unknown', message: 'Unknown filter' };
}
