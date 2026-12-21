// What a shared fix may contain. The server and every client both enforce
// this, so a bad submission (or a compromised server) can't do more than hide
// an element or allow a request on the one site it names.
import { parseFilter, explainFilter } from './filter-compiler.js';

const HOST = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/;
// Two-part public suffixes: a "site" can't be a whole country's shops.
const SUFFIX = /^(com?|net|org|gov|edu|ac|ne|or|go)\.[a-z]{2}$|^(github|gitlab|pages|web|netlify|vercel|herokuapp|blogspot|wordpress|workers|firebaseapp)\.(io|dev|app|com)$/;
const BROAD = /(^|[\s>+~,(])(html|body|main|article|\*|:root|\[role=["']?main["']?\]|#(root|app|__next|content|main|page|wrapper))(?=$|[\s>+~,):])/i;

export function validHost(h) { return typeof h === 'string' && HOST.test(h) && !SUFFIX.test(h); }

const within = (d, host) => d === host || d.endsWith('.' + host);

/** Returns an error string, or null when the filter is allowed for this host. */
export function filterProblem(filter, host) {
  if (typeof filter !== 'string' || filter.length > 300 || /[\r\n]/.test(filter)) return 'invalid filter';
  if (filter !== filter.trim() || !filter) return 'invalid filter';
  const ex = explainFilter(filter);
  if (!ex.ok || ex.kind === 'comment') return 'unsupported filter';
  if (/\+js\(|:style\(|#\$|#%#|:remove-|:matches-css|\{/.test(filter)) return 'only hiding and allowing can be shared';
  const cos = /^([^#]*)#(@?)#(.+)$/.exec(filter);
  if (cos) {
    const domains = cos[1].split(',').filter(Boolean);
    if (!domains.length || !domains.every((d) => validHost(d) && within(d, host))) return 'must be limited to the site';
    if (!cos[2]) {
      // The last part of a selector is what gets hidden.
      const last = cos[3].replace(/:(has|has-text|not|is|where)\(.*$/, '').split(/[\s>+~]+/).filter(Boolean).pop() || '';
      if (cos[3].includes(',') && !/[("'[]/.test(cos[3])) return 'one element per filter';
      // A bare tag is fine only when :has() ties it to something specific.
      const tied = /:has\([^)]*[#.\["/]/.test(cos[3]);
      if (!last || BROAD.test(last) || (/^[a-z][a-z0-9]*$/i.test(last) && !tied)) return 'hides too much';
    }
    return null;
  }
  const p = parseFilter(filter);
  if (p.kind !== 'network') return 'unsupported filter';
  if (!p.exception) return 'only hiding and allowing can be shared';
  const m = /^@@\|\|([a-z0-9.-]+)\/[^$]*\$([a-z,]+),domain=([a-z0-9.-]+)$/.exec(filter);
  if (!m || !validHost(m[1])) return 'exception is too wide';
  if (!/^(script|image|stylesheet|xmlhttprequest|subdocument|media|font|websocket|other)(,(script|image|stylesheet|xmlhttprequest|subdocument|media|font|websocket|other))*$/.test(m[2])) return 'exception is too wide';
  if (!validHost(m[3]) || !within(m[3], host)) return 'must be limited to the site';
  return null;
}

/** Validates and reduces a fix to exactly the fields that may leave the browser. */
export function cleanFix(f) {
  if (!f || !validHost(f.host)) throw new Error('invalid site');
  if (!['ad', 'site'].includes(f.kind)) throw new Error('invalid kind');
  if (!Array.isArray(f.filters) || !f.filters.length || f.filters.length > 10) throw new Error('invalid filters');
  const filters = [...new Set(f.filters)].sort();
  for (const x of filters) {
    const problem = filterProblem(x, f.host);
    if (problem) throw new Error(problem);
  }
  return { kind: f.kind, host: f.host, filters };
}

/** Exceptions let requests through, so a person has to approve those. */
export const needsReview = (fix) => fix.kind === 'site' || fix.filters.some((f) => f.startsWith('@@') || f.includes('#@#'));

// ---- signatures (ECDSA P-256, works in every supported Chrome and in Node)
const ALG = { name: 'ECDSA', namedCurve: 'P-256' };
const SIGN = { name: 'ECDSA', hash: 'SHA-256' };
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function newKeys() {
  const k = await crypto.subtle.generateKey(ALG, true, ['sign', 'verify']);
  return { publicKey: b64(await crypto.subtle.exportKey('spki', k.publicKey)), privateKey: b64(await crypto.subtle.exportKey('pkcs8', k.privateKey)) };
}
export async function signText(text, privateKey) {
  const k = await crypto.subtle.importKey('pkcs8', unb64(privateKey), ALG, false, ['sign']);
  return b64(await crypto.subtle.sign(SIGN, k, new TextEncoder().encode(text)));
}
export async function verifyText(text, signature, publicKey) {
  try {
    const k = await crypto.subtle.importKey('spki', unb64(publicKey), ALG, false, ['verify']);
    return await crypto.subtle.verify(SIGN, k, unb64(signature), new TextEncoder().encode(text));
  } catch { return false; }
}
