// Rule engine: keeps Chrome's DNR rules, cosmetic data and registered
// content scripts in sync with settings + user filters + subscriptions.

import { compileFilterList, emptyCosmetic } from '../shared/filter-compiler.js';
import { CosmeticEngine, hostKeys } from '../shared/cosmetic-engine.js';
import { applyCosmeticPatch, relatedHosts } from '../shared/list-delta.js';
import { runScriptlets } from '../shared/scriptlets.js';
import { getSettings, getListIndex, get, set } from './state.js';
import { track } from './perf.js';

const DNR = chrome.declarativeNetRequest;
const TOP_PRIORITY = 1_000_000;
const YT_MATCHES = ['*://*.youtube.com/*', '*://youtube.com/*', '*://*.youtube-nocookie.com/*'];

let engine = null;
let enginePromise = null;
let popupMatchers = null;

// ------------------------------------------------------------ compiled sources

export async function compileUserFilters() {
  const text = await get('userFilters', '');
  const c = compileFilterList(text, { maxRegex: 200, trusted: true });
  await set('compiled:user', { rules: c.rules, cosmetic: c.cosmetic, errors: c.errors.slice(0, 200) });
  return c;
}

export async function compileSubscription(sub) {
  const text = await get('sub:' + sub.id, '');
  const c = compileFilterList(text, { maxRegex: 200 });
  await set('compiled:sub:' + sub.id, { rules: c.rules, cosmetic: c.cosmetic });
  return c;
}

async function dynamicSources() {
  const subs = (await get('subscriptions', [])).filter((s) => s.enabled);
  const out = [{ id: 'user', data: await get('compiled:user', null) }];
  const shared = (await getSettings()).community.enabled ? await get('compiled:community', null) : null;
  if (!out[0].data) out[0].data = await compileUserFilters();
  for (const s of subs) {
    let data = await get('compiled:sub:' + s.id, null);
    if (!data) data = await compileSubscription(s);
    out.push({ id: 'sub:' + s.id, data });
  }
  if (shared) out.push({ id: 'community', data: shared });
  return out;
}

// ----------------------------------------------------------- list updates

/** Deltas for enabled lists, ignoring any made for an older build. listId -> delta */
async function activeUpdates(settings) {
  const out = new Map();
  if (!settings.enabled) return out;
  const index = await getListIndex();
  const ids = await enabledListIds(settings);
  const stored = await chrome.storage.local.get(ids.map((id) => 'listUpdate:' + id));
  for (const l of index) {
    const d = stored['listUpdate:' + l.id];
    if (d && d.base === l.builtAt) out.set(l.id, d);
  }
  return out;
}

/** Switch off bundled rules that an applied update replaced, and back on when it's gone. */
async function syncDisabledRules(settings, updates, applied) {
  for (const id of await enabledListIds(settings)) {
    try {
      const want = new Set(applied.has(id) ? updates.get(id).rules.disable : []);
      const have = new Set(await DNR.getDisabledRuleIds({ rulesetId: id }));
      const disableRuleIds = [...want].filter((x) => !have.has(x));
      const enableRuleIds = [...have].filter((x) => !want.has(x));
      if (disableRuleIds.length || enableRuleIds.length) await DNR.updateStaticRules({ rulesetId: id, disableRuleIds, enableRuleIds });
    } catch (e) { console.warn('[OpenShield] could not sync disabled rules for', id, e); }
  }
}

// ------------------------------------------------------------- static rulesets

export async function enabledListIds(settings) {
  const index = await getListIndex();
  return index.filter((l) => settings.lists[l.id] ?? l.defaultEnabled).map((l) => l.id);
}

async function syncStaticRulesets(settings) {
  const index = await getListIndex();
  const want = new Set(await enabledListIds(settings));
  const have = new Set(await DNR.getEnabledRulesets());
  const enable = index.map((l) => l.id).filter((id) => want.has(id) && !have.has(id));
  const disable = [...have].filter((id) => !want.has(id));
  if (!enable.length && !disable.length) { await set('rulesetError', null); return; }
  try {
    await DNR.updateEnabledRulesets({ enableRulesetIds: enable, disableRulesetIds: disable });
    await set('rulesetError', null);
  } catch (e) {
    // Most likely Chrome's static rule limit. Enable what fits, one by one.
    await DNR.updateEnabledRulesets({ disableRulesetIds: disable }).catch(() => {});
    const failed = [];
    for (const id of enable) {
      try { await DNR.updateEnabledRulesets({ enableRulesetIds: [id] }); } catch { failed.push(id); }
    }
    await set('rulesetError', { message: String(e.message || e), failed });
  }
}

// --------------------------------------------------------------- dynamic rules

/** Adds rules, narrowing down and skipping the ones Chrome rejects. Returns the rejects. */
async function addRulesSafely(rules) {
  if (!rules.length) return [];
  try {
    await DNR.updateDynamicRules({ addRules: rules });
    return [];
  } catch (e) {
    if (rules.length === 1) return [{ rule: rules[0], message: String(e.message || e) }];
    const mid = rules.length >> 1;
    return [...await addRulesSafely(rules.slice(0, mid)), ...await addRulesSafely(rules.slice(mid))];
  }
}

const isUnsafeRule = (r) => r.action.type === 'redirect' || r.action.type === 'modifyHeaders';

/** Returns the ids of the list updates whose rules are now active. */
async function syncDynamicRules(settings, updates) {
  const allowlist = await get('allowlist', []);
  const system = [];
  if (!settings.enabled) {
    system.push({ priority: TOP_PRIORITY, action: { type: 'allowAllRequests' }, condition: { resourceTypes: ['main_frame', 'sub_frame'] } });
  }
  if (allowlist.length) {
    system.push({ priority: TOP_PRIORITY, action: { type: 'allowAllRequests' }, condition: { requestDomains: allowlist, resourceTypes: ['main_frame'] } });
  }

  // In order of importance: the user's own rules get room first.
  const groups = [{ id: 'system', rules: system }];
  for (const src of await dynamicSources()) groups.push({ id: src.id, rules: src.data.rules || [] });
  for (const [id, d] of updates) groups.push({ id: 'update:' + id, update: id, rules: d.rules.add });

  const left = {
    all: DNR.MAX_NUMBER_OF_DYNAMIC_RULES || 30000,
    unsafe: DNR.MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES || 5000,
    regex: DNR.MAX_NUMBER_OF_REGEX_RULES || 1000,
  };
  const errors = [];
  const applied = new Set();
  const toAdd = [];
  const sourceOf = []; // rule id - 1 -> group id
  for (const g of groups) {
    const room = { ...left };
    const fit = g.rules.filter((r) => {
      const unsafe = isUnsafeRule(r); const regex = !!r.condition.regexFilter;
      if (room.all < 1 || (unsafe && room.unsafe < 1) || (regex && room.regex < 1)) return false;
      room.all--; if (unsafe) room.unsafe--; if (regex) room.regex--;
      return true;
    });
    if (fit.length < g.rules.length) {
      errors.push({ source: g.id, message: `Chrome's dynamic rule limit: ${g.update ? 'update not applied, using the bundled version' : `${g.rules.length - fit.length} rules dropped`}.` });
      if (g.update) continue; // all or nothing, so the bundled rules stay on
    }
    Object.assign(left, room);
    if (g.update) applied.add(g.update);
    for (const r of fit) { toAdd.push({ ...r, id: toAdd.length + 1 }); sourceOf.push(g.id); }
  }

  // Most syncs (toggling a list, pausing a site) don't change these rules.
  const sig = quickHash(JSON.stringify(toAdd));
  const existing = (await DNR.getDynamicRules()).map((r) => r.id);
  const prev = await get('dynamicRulesState', null);
  if (prev && prev.sig === sig && prev.count === existing.length) return applied;

  try {
    await DNR.updateDynamicRules({ removeRuleIds: existing, addRules: toAdd });
  } catch {
    await DNR.updateDynamicRules({ removeRuleIds: existing }).catch(() => {});
    for (const bad of await addRulesSafely(toAdd)) errors.push({ source: sourceOf[bad.rule.id - 1], ...bad });
  }
  const count = (await DNR.getDynamicRules()).length;
  await set('dynamicRulesState', { sig, count });
  await set('dynamicRuleErrors', errors);
  return applied;
}

function quickHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return `${str.length}:${(h >>> 0).toString(36)}`;
}

// ------------------------------------------------- turning off bundled scriptlets

// Bundled scriptlets are registered with Chrome per site, all or nothing. To
// honour "site.com#@#+js(...)" the site is taken out of that registration and
// the worker injects its remaining scriptlets itself. "This site is broken"
// does the same for the one site it is testing.

/** { host, noPopupGuard } while a site is being tested, else null. Gone after a browser restart. */
const getSiteTest = async () => (await chrome.storage.session.get('siteTest')).siteTest || null;

async function selfInjectedHosts() {
  const hosts = new Set();
  for (const src of await dynamicSources()) {
    for (const h of Object.keys(src.data.cosmetic?.hostScriptletExceptions || {})) if (h !== '*' && !h.endsWith('.*')) hosts.add(h);
  }
  const t = await getSiteTest();
  if (t) hosts.add(t.host);
  return [...hosts];
}

/** Start, change or (with null) end testing on one site. */
export function setSiteTest(test) {
  syncChain = syncChain.then(async () => {
    if (test) await chrome.storage.session.set({ siteTest: test }); else await chrome.storage.session.remove('siteTest');
    const settings = await getSettings();
    await syncContentScripts(settings, await activeUpdates(settings));
    invalidateEngine();
    await getEngine();
  }).catch((e) => console.error('[OpenShield] site test failed', e));
  return syncChain;
}

// ------------------------------------------------------------ cosmetic engine

async function loadEngine() {
  const settings = await getSettings();
  const updates = await activeUpdates(settings);
  const e = new CosmeticEngine();
  const ids = await enabledListIds(settings);
  const selfInjected = await selfInjectedHosts();
  await Promise.all(ids.map(async (id) => {
    try {
      const c = await (await fetch(chrome.runtime.getURL(`rulesets/${id}.cosmetic.json`))).json();
      // Static-list scriptlets are injected by registered content scripts,
      // except "example.*" ones, which the worker injects on demand.
      const up = updates.get(id);
      if (up) applyCosmeticPatch(c, up.cosmetic);
      for (const h of selfInjected) {
        if (up && up.scriptlets.replaced.some((x) => relatedHosts(x, h))) continue; // handled below
        const map = Object.fromEntries(Object.entries(c.hostScriptlets || {}).filter(([k]) => !k.endsWith('.*') && relatedHosts(k, h)));
        if (Object.keys(map).length) e.replacedScriptlets.push({ hosts: new Set([h]), map });
      }
      c.hostScriptlets = Object.fromEntries(Object.entries(c.hostScriptlets || {}).filter(([h]) => h.endsWith('.*')));
      if (up) {
        Object.assign(c.hostScriptlets, up.scriptlets.add);
        if (up.scriptlets.replaced.length) e.replacedScriptlets.push({ hosts: new Set(up.scriptlets.replaced), map: up.scriptlets.full });
      }
      e.add(c);
    } catch { /* list without cosmetic data */ }
  }));
  for (const src of await dynamicSources()) e.add(src.data.cosmetic || emptyCosmetic());
  return e;
}

export function getEngine() {
  if (engine) return Promise.resolve(engine);
  if (!enginePromise) {
    const t0 = performance.now();
    enginePromise = loadEngine().then((e) => {
      track('engineLoad', performance.now() - t0); engine = e; popupMatchers = null; enginePromise = null; return e; });
  }
  return enginePromise;
}

export function invalidateEngine() {
  engine = null;
  enginePromise = null;
  popupMatchers = null;
}

// ------------------------------------------------------------- pop-up matching

async function getPopupMatchers() {
  if (popupMatchers) return popupMatchers;
  const e = await getEngine();
  const compile = (list) => list.map((p) => {
    try { return { ...p, rx: p.re ? new RegExp(p.re, 'i') : null }; } catch { return null; }
  }).filter(Boolean);
  popupMatchers = { hosts: e.popupHosts, block: compile(e.popupBlock), allow: compile(e.popupAllow) };
  return popupMatchers;
}

export async function matchPopup(url, openerHost, targetHost) {
  const m = await getPopupMatchers();
  const openerKeys = hostKeys(openerHost);
  const test = (p) => {
    if (p.rx && !p.rx.test(url)) return false;
    if (p.domains.length && !p.domains.some((d) => openerKeys.includes(d))) return false;
    if (p.notDomains.length && p.notDomains.some((d) => openerKeys.includes(d))) return false;
    if (p.tp !== null && p.tp !== undefined) {
      const third = !(targetHost === openerHost || targetHost.endsWith('.' + openerHost) || openerHost.endsWith('.' + targetHost));
      if (p.tp !== third) return false;
    }
    return true;
  };
  if (m.allow.some(test)) return false;
  if (hostKeys(targetHost).some((k) => m.hosts.has(k))) return true;
  return m.block.some(test);
}

// --------------------------------------------------------- content scripts

const OUR_SCRIPT_PREFIX = 'os-';
const shardCache = new Map();
async function getShards(listId) {
  if (!shardCache.has(listId)) {
    const r = await fetch(chrome.runtime.getURL(`rulesets/${listId}.scriptlet-shards.json`)).then((x) => x.json()).catch(() => []);
    shardCache.set(listId, r);
  }
  return shardCache.get(listId);
}

function hostToMatches(h) {
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) return [`*://${h}/*`];
  return [`*://*.${h}/*`]; // also matches the bare host itself
}

async function syncContentScripts(settings, updates) {
  const t0 = performance.now();
  const allowlist = await get('allowlist', []);
  const exclude = allowlist.flatMap(hostToMatches);
  const desired = [];
  const selfInjected = await selfInjectedHosts();
  const siteTest = await getSiteTest();

  if (settings.enabled) {
    const ytAllowed = allowlist.some((h) => h === 'youtube.com' || h.endsWith('.youtube.com'));
    if (settings.youtube.enabled && !ytAllowed) {
      desired.push({
        id: 'os-yt-main', js: ['content/youtube-main.js'], matches: YT_MATCHES,
        runAt: 'document_start', allFrames: true, world: 'MAIN',
      });
    }
    const index = await getListIndex();
    const enabled = new Set(await enabledListIds(settings));
    for (const l of index) {
      if (!enabled.has(l.id)) continue;
      if (l.scriptletShards) {
        const obsolete = [...new Set([...(updates.get(l.id)?.scriptlets.replaced || []), ...selfInjected])];
        for (const sh of await getShards(l.id)) {
          const off = obsolete.filter((h) => sh.hosts.some((x) => relatedHosts(x, h)));
          desired.push({
            ...(off.length ? { excludeMatches: off.flatMap(hostToMatches) } : {}),
            id: `os-sl-${sh.file.replace(/\.js$/, '')}`, js: ['rulesets/scriptlet-runner.js', `rulesets/${sh.file}`],
            matches: sh.hosts.flatMap(hostToMatches),
            runAt: 'document_start', allFrames: true, world: 'MAIN', matchOriginAsFallback: true,
          });
        }
      }
    }
  }
  if (settings.enabled && settings.popupGuard) {
    const popupOk = [...await get('popupAllowSites', []), ...(siteTest?.noPopupGuard ? [siteTest.host] : [])].flatMap(hostToMatches);
    desired.push({
      id: 'os-popup-guard', js: ['content/popup-guard-main.js'], matches: ['<all_urls>'],
      runAt: 'document_start', allFrames: true, world: 'MAIN', matchOriginAsFallback: true,
      excludeMatches: popupOk,
    });
  }
  track('cs:buildDesired', performance.now() - t0);
  for (const d of desired) {
    const ex = [...(d.excludeMatches || []), ...exclude];
    if (ex.length) d.excludeMatches = ex; else delete d.excludeMatches;
  }

  // Incremental: only touch scripts whose definition changed. A list toggle
  // used to re-register everything (seconds of work, pages waiting on it).
  const sigOf = (d) => quickHash(JSON.stringify(d));
  let t = performance.now();
  const sigs = await get('contentScriptSigs', {});
  track('cs:getSigs', performance.now() - t); t = performance.now();
  const registered = new Set((await chrome.scripting.getRegisteredContentScripts()).map((r) => r.id).filter((id) => id.startsWith(OUR_SCRIPT_PREFIX)));
  track('cs:getRegistered', performance.now() - t); t = performance.now();
  const want = new Map(desired.map((d) => [d.id, d]));
  const remove = [...registered].filter((id) => !want.has(id) || sigs[id] !== sigOf(want.get(id)));
  const add = desired.filter((d) => !registered.has(d.id) || remove.includes(d.id));
  track('cs:diff', performance.now() - t); t = performance.now();
  if (remove.length) await chrome.scripting.unregisterContentScripts({ ids: remove });
  track('cs:unregister', performance.now() - t, remove.length); t = performance.now();
  const failures = [];
  const newSigs = {};
  for (const d of desired) if (!add.includes(d)) newSigs[d.id] = sigs[d.id];
  const registerOne = async (d) => {
    try {
      await chrome.scripting.registerContentScripts([d]);
      return true;
    } catch {
      // Retry without patterns Chrome rejects (odd hosts).
      try {
        d.matches = d.matches.filter((m) => /^\*:\/\/(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+\/\*$/.test(m) || m === '<all_urls>');
        await chrome.scripting.registerContentScripts([d]);
        return true;
      } catch (e2) {
        failures.push({ id: d.id, message: String(e2.message || e2) });
        return false;
      }
    }
  };
  for (let i = 0; i < add.length; i += 50) {
    const batch = add.slice(i, i + 50);
    const sigBatch = batch.map(sigOf); // before any pattern filtering
    let ok = true;
    try { await chrome.scripting.registerContentScripts(batch); } catch { ok = false; }
    for (let j = 0; j < batch.length; j++) {
      if (ok || (await registerOne(batch[j]))) newSigs[batch[j].id] = sigBatch[j];
    }
  }
  track('cs:register', performance.now() - t, add.length); t = performance.now();
  await set('contentScriptSigs', newSigs);
  track('cs:saveSigs', performance.now() - t);
  await set('contentScriptErrors', failures);
}

/** Inject dynamic (user/subscription) scriptlets into a frame as early as possible. */
export async function injectDynamicScriptlets(tabId, frameId, url, skip = null) {
  const e = await getEngine();
  let host;
  try { host = new URL(url).hostname; } catch { return; }
  let calls = e.scriptletsFor(host);
  if (skip) calls = calls.filter((c) => !skip(JSON.stringify(c)));
  if (!calls.length) return;
  await chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameId] },
    world: 'MAIN',
    injectImmediately: true,
    func: runScriptlets,
    args: [calls],
  }).catch(() => {});
  if (calls.some((c) => c[0] === 'google-ima')) {
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [frameId] }, world: 'MAIN', injectImmediately: true, files: ['resources/google-ima.js'],
    }).catch(() => {});
  }
}

// ------------------------------------------------------------------- sync all

let syncChain = Promise.resolve();

/** Re-apply everything. Serialized so concurrent changes can't interleave. */
export function syncAll({ recompileUser = false, subs = [] } = {}) {
  syncChain = syncChain.then(async () => {
    if (recompileUser) await compileUserFilters();
    for (const s of subs) await compileSubscription(s);
    const settings = await getSettings();
    const step = async (name, fn) => { const t = performance.now(); await fn(); track('sync:' + name, performance.now() - t); };
    await step('staticRulesets', () => syncStaticRulesets(settings));
    const updates = await activeUpdates(settings);
    let applied;
    await step('dynamicRules', async () => { applied = await syncDynamicRules(settings, updates); });
    await step('disabledRules', () => syncDisabledRules(settings, updates, applied));
    await step('contentScripts', () => syncContentScripts(settings, updates));
    invalidateEngine();
    await step('engine', () => getEngine());
  }).catch((e) => console.error('[OpenShield] sync failed', e));
  return syncChain;
}
