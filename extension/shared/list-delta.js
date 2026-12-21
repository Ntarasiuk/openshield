// Differences between a bundled list and a newer copy of the same list.
//
// Chrome doesn't let an extension rewrite its static rulesets at runtime, so an
// update is stored as a small delta against the bundled build:
//   rules      ids of static rules to switch off + rules to add dynamically
//   cosmetic   per-host / per-selector patch
// Scriptlets are never part of an update: they only ever come from the package.
// Pure module: used by the service worker, the build and the tests.

import { CosmeticEngine } from './cosmetic-engine.js';

const ARRAY_FIELDS = ['generic', 'genericExceptions', 'generichide', 'elemhide', 'specifichide', 'popupHosts', 'popupBlock', 'popupAllow'];
const MAP_FIELDS = ['hostHide', 'hostUnhide', 'hostProcedural', 'hostStyle'];

const ruleKey = ({ id, ...r }) => JSON.stringify(r);

export function diffRules(oldRules, newRules) {
  const old = new Map(oldRules.map((r) => [ruleKey(r), r.id]));
  const add = [];
  for (const r of newRules) { if (!old.delete(ruleKey(r))) add.push(r); }
  return { disable: [...old.values()], add };
}

export function diffCosmetic(a, b) {
  const patch = { arrays: {}, maps: {} };
  const key = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
  for (const f of ARRAY_FIELDS) {
    const have = new Set((a[f] || []).map(key));
    const want = new Set((b[f] || []).map(key));
    const add = (b[f] || []).filter((v) => !have.has(key(v)));
    const del = [...have].filter((k) => !want.has(k));
    if (add.length || del.length) patch.arrays[f] = { add, del };
  }
  for (const f of MAP_FIELDS) {
    const x = a[f] || {}; const y = b[f] || {};
    const m = {};
    for (const h of Object.keys(y)) if (!Object.hasOwn(x, h) || JSON.stringify(x[h]) !== JSON.stringify(y[h])) m[h] = y[h];
    for (const h of Object.keys(x)) if (!Object.hasOwn(y, h)) m[h] = null;
    if (Object.keys(m).length) patch.maps[f] = m;
  }
  return patch;
}

/** Applies a patch to a freshly loaded cosmetic blob (modified in place). */
export function applyCosmeticPatch(c, patch) {
  for (const [f, { add, del }] of Object.entries(patch.arrays)) {
    const gone = new Set(del);
    c[f] = (c[f] || []).filter((v) => !gone.has(typeof v === 'string' ? v : JSON.stringify(v))).concat(add);
  }
  for (const [f, m] of Object.entries(patch.maps)) {
    if (!MAP_FIELDS.includes(f)) continue; // e.g. scriptlets in an update stored by an older version
    c[f] = c[f] || {};
    for (const [h, v] of Object.entries(m)) { if (v === null) delete c[f][h]; else c[f][h] = v; }
  }
  return c;
}

/** host -> calls for the scriptlets that go into registered shard files ("example.*" is injected on demand). */
export function staticScriptletMap(cosmetic) {
  const eng = new CosmeticEngine();
  eng.add({ hostScriptlets: cosmetic.hostScriptlets, hostScriptletExceptions: cosmetic.hostScriptletExceptions });
  const out = {};
  for (const [h, calls] of Object.entries(eng.scriptletMap())) {
    if (!h.endsWith('.*') && /^[a-z0-9.-]+$/.test(h)) out[h] = calls;
  }
  return out;
}

/** Same host, or one is a subdomain of the other. */
export const relatedHosts = (a, b) => a === b || a.endsWith('.' + b) || b.endsWith('.' + a);

/** Cosmetic data without anything that runs or turns off scriptlets. */
export const withoutScriptlets = (c) => ({ ...c, hostScriptlets: {}, hostScriptletExceptions: {} });

export function diffList(oldRules, oldCosmetic, compiled) {
  return {
    rules: diffRules(oldRules, compiled.rules),
    cosmetic: diffCosmetic(oldCosmetic, compiled.cosmetic),
  };
}

/** Milliseconds between checks: the list's own "! Expires:", kept within 6–24 h. */
export function updateInterval(text) {
  const H = 3600_000;
  const m = /^!\s*Expires:\s*(\d+)\s*(hour|day|h|d)/im.exec(text.slice(0, 4000));
  const ms = m ? Number(m[1]) * (/^h/i.test(m[2]) ? H : 24 * H) : 24 * H;
  return Math.min(24 * H, Math.max(6 * H, ms));
}
