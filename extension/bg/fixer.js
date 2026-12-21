// "I see an ad" and "This site is broken": try a change, check the page, keep
// it only if it worked, and remember how to undo it.

import { get, set, getSettings, updateSettings, hostnameOf, normalizeHost } from './state.js';
import { syncAll, setSiteTest, getEngine } from './engine.js';
import { getTabLog } from './netlog.js';
import { parseFilter, networkToDNR, explainFilter } from '../shared/filter-compiler.js';
import { damageFromHiding, brokenCompared, minimize, exceptionFor } from '../shared/fix-rules.js';
import { parseRequest, KINDS } from '../shared/intents.js';
import { bridgeStatus } from './bridge.js';
import { ask, ensureDetector, showCard, reloadAndSettle, sleep, siteOf } from './page.js';

const DNR = chrome.declarativeNetRequest;
const newId = () => crypto.randomUUID().slice(0, 8);

// ------------------------------------------------------------- user filters

async function changeFilters({ add = [], remove = [], comment = '' }) {
  const text = await get('userFilters', '');
  const drop = new Set(remove);
  const lines = text.split(/\r?\n/).filter((l) => !drop.has(l.trim()));
  const have = new Set(lines.map((l) => l.trim()));
  const fresh = [...new Set(add)].filter((f) => !have.has(f));
  if (fresh.length) {
    while (lines.length && !lines.at(-1).trim()) lines.pop();
    if (comment) lines.push(`! ${comment.replace(/[\r\n]+/g, ' ')} (${new Date().toISOString().slice(0, 10)})`);
    lines.push(...fresh, '');
  }
  await set('userFilters', lines.join('\n'));
  await syncAll({ recompileUser: true });
  return fresh;
}

// ------------------------------------------------------------------ history

async function saveFix(fix) {
  const all = await get('fixes', []);
  const i = all.findIndex((f) => f.id === fix.id);
  if (i >= 0) all[i] = fix; else all.push(fix);
  await set('fixes', all.slice(-300));
  return fix;
}

export async function getFixes({ host } = {}) {
  const all = (await get('fixes', [])).slice().reverse();
  return host ? all.filter((f) => f.host === normalizeHost(host)) : all;
}

export async function undoFix({ id, tabId }) {
  const fix = (await get('fixes', [])).find((f) => f.id === id);
  if (!fix) throw new Error('That fix is no longer in the history.');
  if (fix.undone) return fix;
  const x = fix.extra || {};
  if (fix.filters?.length || fix.removed?.length) await changeFilters({ remove: fix.filters, add: fix.removed || [], comment: 'Restored by undo' });
  if (x.popups) await set('popupAllowSites', (await get('popupAllowSites', [])).filter((h) => h !== x.popups));
  if (x.detectOff) await set('detectOffSites', (await get('detectOffSites', [])).filter((h) => h !== x.detectOff));
  if (x.paused) await set('allowlist', (await get('allowlist', [])).filter((h) => h !== x.paused));
  if (x.kind) await updateSettings((s) => { s.hideKinds = s.hideKinds.filter((k) => !(k.kind === x.kind.kind && k.host === x.kind.host)); });
  if (x.kindRemoved) await updateSettings((s) => { s.hideKinds.push(...x.kindRemoved); });
  if (x.list) await updateSettings((s) => { s.lists[x.list.id] = x.list.was; });
  if (x.popups || x.paused || x.list) await syncAll();
  fix.undone = Date.now();
  await saveFix(fix);
  // On the page where it was just made, bring things straight back.
  if (typeof tabId === 'number') {
    const r = await ask(tabId, 'detect:revert', { id }).catch(() => null);
    if (!r?.restored) await chrome.tabs.reload(tabId).catch(() => {});
    else await showCard(tabId, { title: 'Undone', lines: ['Everything is back as it was.'], tone: 'good' });
  }
  return fix;
}

export async function redoFix({ id }) {
  const fix = (await get('fixes', [])).find((f) => f.id === id);
  if (!fix || !fix.undone) throw new Error('Nothing to turn back on.');
  const x = fix.extra || {};
  if (fix.filters?.length || fix.removed?.length) await changeFilters({ add: fix.filters, remove: fix.removed || [], comment: fix.title });
  const addTo = async (key, h) => { const l = await get(key, []); if (!l.includes(h)) await set(key, [...l, h].sort()); };
  if (x.popups) await addTo('popupAllowSites', x.popups);
  if (x.detectOff) await addTo('detectOffSites', x.detectOff);
  if (x.paused) await addTo('allowlist', x.paused);
  if (x.kind) await updateSettings((s) => { s.hideKinds.push(x.kind); });
  if (x.kindRemoved) await updateSettings((s) => { s.hideKinds = s.hideKinds.filter((k) => !x.kindRemoved.some((r) => r.kind === k.kind && r.host === k.host)); });
  if (x.list) await updateSettings((s) => { s.lists[x.list.id] = x.list.on; });
  if (x.popups || x.paused || x.list) await syncAll();
  delete fix.undone;
  return saveFix(fix);
}

// ------------------------------------------------------------- I see an ad

const agentConnected = () => bridgeStatus().state === 'connected';

/** Tries rules for one element until one hides it without damage. */
async function removeOne(tabId, fixId, target, depth = 0) {
  const site = siteOf((await chrome.tabs.get(tabId)).url);
  const { rules, about } = await ask(tabId, 'detect:rules', target);
  const box = { ...about.position };
  const tried = [];
  for (const r of rules) {
    const filter = `${site}##${r.selector}`;
    if (!explainFilter(filter).ok) continue;
    const trial = `${fixId}:${depth}:${tried.length}`;
    const before = await ask(tabId, 'detect:health');
    const hidden = await ask(tabId, 'detect:apply', { id: trial, selectors: [r.selector] });
    await sleep(350);
    const after = await ask(tabId, 'detect:health');
    const damage = damageFromHiding(before, after, hidden);
    if (damage.length) {
      await ask(tabId, 'detect:revert', { id: trial });
      tried.push({ selector: r.selector, damage });
      continue;
    }
    // Hand the hidden elements over to the fix, so one undo restores all of them.
    await ask(tabId, 'detect:revert', { id: trial });
    await ask(tabId, 'detect:apply', { id: fixId, selectors: [r.selector] });
    // Some sites put an ad straight back under another name.
    await sleep(1500);
    const again = await ask(tabId, 'detect:stillThere', { ...target, box });
    const out = { ok: true, filters: [filter], durable: r.durable, matches: r.matches, about };
    if (again.again && depth < 2) {
      const { ads } = await ask(tabId, 'detect:scan', { min: 4 });
      const next = ads.find((a) => Math.abs(a.position.y - box.y) < 40 && Math.abs(a.position.x - box.x) < 40);
      const more = next && await removeOne(tabId, fixId, { ref: next.ref }, depth + 1);
      if (more?.ok) out.filters.push(...more.filters);
      else out.cameBack = true;
    }
    return out;
  }
  return { ok: false, tried, about };
}

function adCard(fix, n, extra = []) {
  return {
    title: n === 1 ? 'Ad removed' : `${n} ads removed`,
    lines: [`Checked: ${n === 1 ? 'it is' : 'they are'} gone and the page still works.`, ...extra],
    tone: 'good',
    buttons: [
      { label: 'Done', method: 'close' },
      { label: 'Undo', method: 'undoFix', params: { id: fix.id }, wait: 'Undoing…', keep: false },
      { label: 'I still see one', method: 'pick' },
    ],
  };
}

async function finishAdFix(tabId, id, done, card) {
  const site = siteOf((await chrome.tabs.get(tabId)).url);
  const filters = [...new Set(done.flatMap((d) => d.filters))];
  await changeFilters({ add: filters, comment: 'I see an ad' });
  const notes = [];
  if (done.some((d) => !d.durable)) notes.push('This site’s code has no stable names, so the ad may return after a redesign.');
  if (done.some((d) => d.cameBack)) notes.push('The site tried to put it back.');
  const fix = await saveFix({
    id, time: Date.now(), kind: 'ad', host: site, title: done.length === 1 ? 'Removed an ad' : `Removed ${done.length} ads`,
    filters, checks: ['ad gone', 'page text, buttons and video unaffected', 'scrolling works'], notes, state: 'saved',
  });
  if (card) await showCard(tabId, adCard(fix, done.length, notes));
  return fix;
}

/** Remove one ad: by `ref` from findAds, or by CSS `selector`. */
export async function removeAd({ tabId, ref, selector, card = false }) {
  await ensureDetector(tabId);
  const id = newId();
  const r = await removeOne(tabId, id, ref ? { ref } : { selector });
  if (!r.ok) {
    if (card) {
      await showCard(tabId, {
        title: 'Left it alone', tone: 'bad',
        lines: [r.tried.length ? `Every rule that hid it also broke the page: ${r.tried[0].damage[0]}.` : 'That is part of the page itself, or shares its code with things that aren’t ads.'],
        buttons: [{ label: 'Choose the exact part', method: 'picker' }, ...(agentConnected() ? [{ label: 'Ask my agent', method: 'askAgent', params: { text: `Remove this ad: ${r.about.selector}` }, done: 'Added to your agent’s list' }] : [])],
      });
    }
    return { removed: false, reason: r.tried.length ? 'every rule damaged the page' : 'no rule matches only this element', tried: r.tried, element: r.about };
  }
  const fix = await finishAdFix(tabId, id, [r], card);
  return { removed: true, fix };
}

/** The button: remove every clear ad on screen, or ask the user to point at one. */
export async function startAdFix({ tabId }) {
  await ensureDetector(tabId);
  const { ads } = await ask(tabId, 'detect:scan', { min: 4.5 });
  const now = ads.filter((a) => a.inView && a.visible).slice(0, 8);
  if (!now.length) {
    await ask(tabId, 'detect:pick');
    return { removed: 0, picking: true };
  }
  await showCard(tabId, { title: `Found ${now.length === 1 ? 'an ad' : now.length + ' ads'}`, lines: ['Removing and checking the page…'], busy: true });
  const id = newId();
  const done = [];
  for (const a of now) {
    try { const r = await removeOne(tabId, id, { ref: a.ref }); if (r.ok) done.push(r); } catch { /* it left the page meanwhile */ }
  }
  if (!done.length) { await ask(tabId, 'detect:pick'); return { removed: 0, picking: true }; }
  const fix = await finishAdFix(tabId, id, done, true);
  return { removed: done.length, fix };
}

export async function findAds({ tabId, min }) {
  await ensureDetector(tabId);
  return ask(tabId, 'detect:scan', { min: min || 2.5 });
}

// ------------------------------------------------- hiding without a list

const detected = new Map(); // tabId -> { total, items }
chrome.tabs.onRemoved.addListener((id) => { detected.delete(id); overrides.delete(id); });
chrome.webNavigation.onCommitted.addListener((d) => { if (d.frameId === 0) detected.delete(d.tabId); });

const covers = (h, host) => host === h || host.endsWith('.' + h);

/** What to look for on a site, or null for nothing. */
export async function detectionFor(host, settings) {
  if (!host) return null;
  const s = settings || await getSettings();
  const ads = s.autoDetect && !(await get('detectOffSites', [])).some((h) => covers(h, host));
  const kinds = [...new Set(s.hideKinds.filter((k) => !k.host || covers(k.host, host)).map((k) => k.kind))];
  return ads || kinds.length ? { ads, kinds } : null;
}

export async function startDetection(tabId, host) {
  const what = await detectionFor(host);
  if (!what) return;
  await ensureDetector(tabId);
  await ask(tabId, 'detect:auto', what);
  await confirmFixes(tabId, host);
}

export function noteDetected(tabId, { items, total }) { detected.set(tabId, { items, total }); }
export function getDetected({ tabId }) { return detected.get(tabId) || { items: [], total: 0 }; }

/** "Those weren't ads": show them again and stop guessing on this site. */
export async function rejectDetected({ tabId }) {
  const host = siteOf((await chrome.tabs.get(tabId)).url);
  const list = await get('detectOffSites', []);
  if (!list.includes(host)) await set('detectOffSites', [...list, host].sort());
  const r = await ask(tabId, 'detect:stopAuto').catch(() => ({ restored: 0 }));
  detected.delete(tabId);
  await saveFix({ id: newId(), time: Date.now(), kind: 'site', host, title: 'Turned off ad detection here', filters: [], extra: { detectOff: host }, checks: [], state: 'saved' });
  return { host, ...r };
}

/** The first time a site is opened after an ad fix, see whether the rule still matches. */
async function confirmFixes(tabId, host) {
  const site = host.replace(/^www\./, '');
  const open = (await get('fixes', [])).filter((f) => f.kind === 'ad' && !f.undone && f.state === 'saved' && f.host === site && Date.now() - f.time > 3000);
  for (const f of open) {
    const { counts } = await ask(tabId, 'detect:count', { selectors: f.filters.map((x) => x.slice(x.indexOf('##') + 2)) });
    if (counts.some((c) => c > 0)) await saveFix({ ...f, state: 'confirmed', checks: [...f.checks, 'still works after a reload'] });
  }
}

// ----------------------------------------------------- this site is broken

const overrides = new Map(); // tabId -> { cosmetic, scripts, popups, detect } relaxed for that tab only
const jobs = new Map(); // tabId -> job
export const overrideFor = (tabId) => overrides.get(tabId) || null;

const TEST_RULES = 900000; // session rule ids from here up belong to a test

async function clearNetworkTest() {
  const ids = (await DNR.getSessionRules()).map((r) => r.id).filter((id) => id >= TEST_RULES);
  if (ids.length) await DNR.updateSessionRules({ removeRuleIds: ids });
}

/** If the worker was stopped in the middle of a test, put protection back. */
export async function cleanUpTests() {
  if (jobs.size) return;
  await clearNetworkTest();
  if ((await chrome.storage.session.get('siteTest')).siteTest) await setSiteTest(null);
}

/**
 * Relax part of the protection in one tab. Every value is true (all of it)
 * or a list: network = exception filters, cosmetic = selectors, scripts = calls.
 */
async function relax(job, r) {
  await clearNetworkTest();
  const rules = [];
  if (r.network === true) {
    rules.push({ priority: 1_000_001, action: { type: 'allowAllRequests' }, condition: { resourceTypes: ['main_frame', 'sub_frame'] } });
  } else {
    for (const f of r.network || []) { const { rule } = networkToDNR(parseFilter(f)); if (rule) rules.push(rule); }
  }
  if (rules.length) {
    await DNR.updateSessionRules({ addRules: rules.map((x, i) => ({ ...x, id: TEST_RULES + i, condition: { ...x.condition, tabIds: [job.tabId] } })) });
  }
  if (!!r.popups !== job.noPopupGuard) {
    job.noPopupGuard = !!r.popups;
    await setSiteTest({ host: job.site, noPopupGuard: job.noPopupGuard });
  }
  overrides.set(job.tabId, { cosmetic: r.cosmetic, scripts: r.scripts, popups: r.popups, detect: r.detect });
}

class Stopped extends Error {}

function status(job, text, more = {}) {
  job.status = text;
  job.card = { title: 'Finding what broke this site', lines: [text], busy: true, ...more };
}
export async function showJob(tabId) { const j = jobs.get(tabId); if (j?.card) await showCard(tabId, j.card); }

/** Put a yes/no question to whoever is watching: the user on the page, or an agent. */
async function question(job, text, lines = []) {
  const answer = new Promise((res) => { job.answer = res; });
  job.question = text;
  job.card = {
    title: text, lines, buttons: [
      { label: 'Yes', method: 'answerSiteFix', params: { works: true }, wait: 'Thanks. Next check…' },
      { label: 'No', method: 'answerSiteFix', params: { works: false }, wait: 'Thanks. Next check…' },
      { label: 'Stop', method: 'cancelSiteFix', wait: 'Putting protection back…' },
    ],
  };
  await showCard(job.tabId, job.card);
  let r;
  for (let i = 0; i < 30 && r === undefined; i++) {
    r = await Promise.race([answer, sleep(20000)]);
    await chrome.tabs.get(job.tabId); // keeps the worker awake, and throws when the tab is closed
  }
  job.question = null;
  job.answer = null;
  if (r === undefined || r === 'stop') throw new Stopped(r ? 'Stopped.' : 'No answer, so nothing was changed.');
  return r;
}

export async function answerSiteFix({ tabId, works }) {
  const j = jobs.get(tabId);
  if (!j?.answer) throw new Error('There is no open question.');
  j.answer(!!works);
  return { ok: true };
}
export async function cancelSiteFix({ tabId }) {
  const j = jobs.get(tabId);
  if (!j) return { ok: false };
  j.stopped = true;
  if (j.answer) j.answer('stop');
  return { ok: true };
}
const lastJobs = new Map();
export function getSiteFix({ tabId }) {
  const j = jobs.get(tabId);
  if (!j) return lastJobs.get(tabId) || { state: 'none' };
  return { state: j.question ? 'asking' : 'working', question: j.question, status: j.status, site: j.site, checks: j.tests };
}

/** One experiment: relax, reload, judge. */
async function works(job, r, label) {
  if (job.stopped) throw new Stopped('Stopped.');
  const t = await chrome.tabs.get(job.tabId);
  if (siteOf(t.url) !== job.site) throw new Stopped('You moved to another site.');
  job.tests++;
  status(job, `Check ${job.tests}: ${label}`);
  await relax(job, r);
  const h = await reloadAndSettle(job.tabId);
  job.last = h;
  if (job.stopped) throw new Stopped('Stopped.');
  if (job.off && !job.byHand) return brokenCompared(h, job.off).length === 0;
  return question(job, 'Does the page work now?', [`Check ${job.tests}: ${label}.`]);
}

const blockedItems = (job) => {
  const seen = new Map();
  for (const e of getTabLog(job.tabId, { onlyBlocked: true, limit: 600 }).entries) {
    const f = exceptionFor(e, job.site);
    if (f && !seen.has(f)) seen.set(f, e);
  }
  return [...seen.keys()];
};

async function cosmeticItems(job) {
  const e = await getEngine();
  const host = hostnameOf((await chrome.tabs.get(job.tabId)).url);
  const info = e.forHost(host);
  const { tokens } = await ask(job.tabId, 'detect:tokens');
  const css = `${info.css}\n${info.genericHide ? e.genericFor(tokens, host) : ''}`;
  const sels = css.split('\n').filter((l) => l.endsWith('{display:none!important}')).map((l) => l.slice(0, -'{display:none!important}'.length));
  const { selectors } = await ask(job.tabId, 'detect:hiding', { selectors: [...new Set([...sels, ...info.procedural])] });
  return selectors;
}

/** "site#@#+js(...)" for one scriptlet call, checked to mean exactly that call. */
export function scriptletException(site, callJson) {
  const call = JSON.parse(callJson);
  const plain = call.map((a, i) => (i ? String(a).replace(/,/g, '\\,') : a)).join(', ');
  const f = `${site}#@#+js(${plain})`;
  const p = parseFilter(f);
  return p.call && JSON.stringify(p.call) === callJson ? f : null;
}

const PART = { network: 'blocked requests', cosmetic: 'hidden elements', scripts: 'page scripts', guards: 'pop-up and overlay protection' };

async function runSiteFix(job) {
  const { tabId, site } = job;
  status(job, 'Loading the page with protection on');
  await showJob(tabId);
  const on = await reloadAndSettle(tabId);
  const items = { network: blockedItems(job), cosmetic: await cosmeticItems(job) };

  await setSiteTest({ host: site, noPopupGuard: false });
  const e = await getEngine();
  items.scripts = e.scriptletsFor(hostnameOf(on.url)).map((c) => JSON.stringify(c));
  items.guards = ['popups', 'detect'];

  // Compare with everything off.
  const ALL = { network: true, cosmetic: true, scripts: true, popups: true, detect: true };
  job.tests++;
  status(job, 'Loading it once with protection off, to compare');
  await relax(job, ALL);
  const off = await reloadAndSettle(tabId);
  if (job.stopped) throw new Stopped('Stopped.');
  const symptoms = brokenCompared(on, off);
  if (symptoms.length) {
    job.off = off;
  } else {
    // Nothing measurable. Only the person looking at it can tell.
    job.byHand = true;
    if (!(await question(job, 'Does the page work now?', ['OpenShield is fully off in this tab for the moment.']))) return { outcome: 'not-us' };
  }
  job.symptoms = symptoms;

  // Which kinds of protection matter?
  const as = (parts, only = {}) => {
    const r = {};
    for (const p of parts) {
      const v = only[p] ?? true;
      if (p === 'guards') { r.popups = v === true || v.includes('popups'); r.detect = v === true || v.includes('detect'); } else r[p] = v;
    }
    return r;
  };
  const suspects = symptoms.some((s) => /ad blocker/.test(s)) ? ['scripts', 'network', 'cosmetic', 'guards']
    : symptoms.some((s) => /scroll/.test(s)) ? ['cosmetic', 'scripts', 'guards', 'network'] : ['network', 'cosmetic', 'scripts', 'guards'];
  const parts = suspects.filter((p) => items[p].length);
  const budget = { left: job.byHand ? 9 : 24 };
  let guilty = parts;
  for (const p of parts) {
    budget.left--;
    if (await works(job, as([p]), `${PART[p]} off`)) { guilty = [p]; break; }
  }
  if (guilty.length > 1) guilty = await minimize(parts, (s) => works(job, as(s), `${s.map((p) => PART[p]).join(' and ')} off`), budget);

  // Then the exact items inside each of them.
  const chosen = {};
  for (const p of guilty) {
    let pool = items[p];
    const run = (sub) => works(job, as(guilty, { ...chosen, [p]: sub }), `allowing ${sub.length === 1 ? 'one' : sub.length} of ${pool.length} ${PART[p]}`);
    if (p !== 'network') { chosen[p] = await minimize(pool, run, budget); continue; }
    // Something let through can load further things that are blocked in turn.
    let ok = false;
    for (let i = 0; i < 4 && budget.left > 0; i++) {
      budget.left--;
      ok = await run(pool);
      if (ok) break;
      const more = blockedItems(job).filter((f) => !pool.includes(f));
      if (!more.length) break;
      pool = [...pool, ...more];
    }
    if (!ok) return { outcome: 'pause' };
    chosen[p] = await minimize(pool, run, budget);
  }
  return { outcome: 'found', chosen };
}

async function saveSiteFix(job, chosen) {
  const { site } = job;
  const mine = new Set((await get('userFilters', '')).split(/\r?\n/).map((l) => l.trim()));
  const add = [...(chosen.network || [])];
  const remove = [];
  for (const s of chosen.cosmetic || []) {
    // If the user's own rule did it, take that rule out rather than cancel it with another.
    const own = [...mine].filter((l) => l.endsWith('##' + s) && l.slice(0, -s.length - 2) === site);
    if (own.length) remove.push(...own); else add.push(`${site}#@#${s}`);
  }
  for (const c of chosen.scripts || []) add.push(scriptletException(site, c) || `${site}#@#+js()`);
  const extra = {};
  if (chosen.guards?.includes('popups')) {
    extra.popups = site;
    await set('popupAllowSites', [...new Set([...await get('popupAllowSites', []), site])].sort());
  }
  if (chosen.guards?.includes('detect')) {
    extra.detectOff = site;
    await set('detectOffSites', [...new Set([...await get('detectOffSites', []), site])].sort());
  }
  await changeFilters({ add, remove, comment: 'This site is broken' });
  const n = add.length + remove.length + Object.keys(extra).length;
  return { id: newId(), time: Date.now(), kind: 'site', host: site, title: `Relaxed ${n === 1 ? 'one rule' : n + ' rules'} that broke the site`, filters: add, removed: remove, extra, symptoms: job.symptoms, checks: [], state: 'saved' };
}

export async function startSiteFix({ tabId }) {
  const tab = await chrome.tabs.get(tabId);
  if (!/^https?:/.test(tab.url || '')) throw new Error('Open the broken site first.');
  if (jobs.size) throw new Error('Already checking a site. Let that finish first.');
  const site = siteOf(tab.url);
  if ((await get('allowlist', [])).some((h) => covers(h, site)) || !(await getSettings()).enabled) {
    throw new Error('OpenShield is already off here, so it isn’t the cause.');
  }
  const job = { tabId, site, tests: 0, noPopupGuard: false, status: 'Starting' };
  jobs.set(tabId, job);
  lastJobs.delete(tabId);
  job.promise = (async () => {
    let result;
    try { result = await runSiteFix(job); } catch (e) { result = { outcome: 'error', message: String(e.message || e), stopped: e instanceof Stopped }; }
    // Always end the test first, whatever happened.
    overrides.delete(tabId);
    await clearNetworkTest();
    let card;
    let fix = null;
    if (result.outcome === 'found') {
      fix = await saveSiteFix(job, result.chosen);
      await setSiteTest(null);
      job.card = null;
      const h = await reloadAndSettle(tabId);
      const left = job.off ? brokenCompared(h, job.off) : [];
      if (left.length) {
        await saveFix(fix);
        await undoFix({ id: fix.id });
        fix = null;
        result = { outcome: 'pause' };
      } else {
        fix.checks = [job.off ? 'page matches the version with protection off' : 'you confirmed the page works', 'all other blocking still on'];
        await saveFix(fix);
        card = { title: 'Fixed', tone: 'good', lines: [job.symptoms.length ? `Problem: ${job.symptoms.join(', ')}.` : '', `${fix.title.replace('that broke the site', 'on this site')}. Everything else is still blocked.`].filter(Boolean),
          buttons: [{ label: 'Done', method: 'close' }, { label: 'Undo', method: 'undoFix', params: { id: fix.id }, wait: 'Undoing…' }] };
      }
    } else {
      await setSiteTest(null);
    }
    if (result.outcome !== 'found') {
      job.card = null;
      await reloadAndSettle(tabId).catch(() => {});
      if (result.outcome === 'not-us') card = { title: 'It isn’t OpenShield', lines: ['The page has the same problem with all blocking off. Protection is back on.'], tone: 'bad' };
      else if (result.outcome === 'pause') card = { title: 'Couldn’t narrow it down', lines: ['The site only works with blocking off. You can pause OpenShield here.'], tone: 'bad', buttons: [{ label: 'Pause on this site', method: 'pauseSiteFix', wait: 'Pausing…' }, { label: 'Leave it on', method: 'close' }, ...(agentConnected() ? [{ label: 'Ask my agent', method: 'askAgent', params: { text: `Fix ${site}: it breaks with OpenShield on (${job.symptoms?.join(', ') || 'see page'})` }, done: 'Added to your agent’s list' }] : [])] };
      else card = { title: result.stopped ? 'Stopped' : 'Couldn’t finish', lines: [result.message, 'Protection is back on and nothing was changed.'], tone: 'bad' };
    }
    jobs.delete(tabId);
    const out = { state: 'done', outcome: result.outcome, site, checks: job.tests, symptoms: job.symptoms || [], fix, message: result.message };
    lastJobs.set(tabId, out);
    await showCard(tabId, card);
    return out;
  })();
  job.promise.catch(() => { jobs.delete(tabId); overrides.delete(tabId); cleanUpTests(); });
  return { started: true, site };
}

export async function pauseSiteFix({ tabId, host }) {
  const h = host ? normalizeHost(host) : siteOf((await chrome.tabs.get(tabId)).url);
  if (!h) throw new Error('Invalid site');
  await set('allowlist', [...new Set([...await get('allowlist', []), h])].sort());
  await syncAll();
  const fix = await saveFix({ id: newId(), time: Date.now(), kind: 'site', host: h, title: 'Paused OpenShield here', filters: [], extra: { paused: h }, checks: [], state: 'saved' });
  if (tabId !== undefined) await chrome.tabs.reload(tabId).catch(() => {});
  return fix;
}

// ------------------------------------------------------ plain-English rules

async function understand(text, tabId) {
  const tab = typeof tabId === 'number' ? await chrome.tabs.get(tabId).catch(() => null) : null;
  const web = tab && /^https?:/.test(tab.url || '');
  const r = parseRequest(text, { host: web ? siteOf(tab.url) : '' });
  if (!r.ok || !r.needsPage) return { r, tab };
  if (!web || !covers(r.host, siteOf(tab.url))) return { r: { ok: false, reason: `Open ${r.host} first, so I can find that on the page.` }, tab };
  await ensureDetector(tabId);
  const { found } = await ask(tabId, 'detect:words', { words: r.words });
  if (!found) return { r: { ok: false, reason: `I couldn’t find “${r.words.join(' ')}” on this page.` }, tab };
  const { rules } = await ask(tabId, 'detect:rules', { ref: found.ref, force: true });
  if (!rules.length) return { r: { ok: false, reason: 'I found it, but no rule would hide only that part.' }, tab };
  return { r: { ...r, filters: [`${r.host}##${rules[0].selector}`], found, sample: found.text }, tab };
}

/** What would this sentence do? Changes nothing. */
export async function describeRule({ text, tabId }) {
  const { r } = await understand(text, tabId);
  if (r.found) await ask(tabId, 'agent:highlight', { selector: r.filters[0].slice(r.filters[0].indexOf('##') + 2), seconds: 4 }).catch(() => {});
  return { ...r, canAskAgent: !r.ok && !r.already && agentConnected() };
}

export async function applyRule({ text, tabId }) {
  const { r, tab } = await understand(text, tabId);
  if (!r.ok) throw new Error(r.reason);
  const fix = { id: newId(), time: Date.now(), kind: 'rule', host: r.host, title: r.title, request: r.raw, filters: [], removed: [], extra: {}, checks: [], state: 'saved' };
  if (r.pause) {
    fix.extra.paused = r.host;
    await set('allowlist', [...new Set([...await get('allowlist', []), r.host])].sort());
    await syncAll();
  } else if (r.popups) {
    fix.extra.popups = r.host;
    await set('popupAllowSites', [...new Set([...await get('popupAllowSites', []), r.host])].sort());
    await syncAll();
  } else if (r.list) {
    const s = await getSettings();
    fix.extra.list = { id: r.list, was: s.lists[r.list] ?? false, on: !r.show };
    await updateSettings((x) => { x.lists[r.list] = !r.show; });
    await syncAll();
  } else if (r.kind) {
    if (!KINDS[r.kind]) throw new Error('Unknown kind');
    const s = await getSettings();
    if (r.show) {
      fix.extra.kindRemoved = s.hideKinds.filter((k) => k.kind === r.kind);
      if (!fix.extra.kindRemoved.length) throw new Error('Those aren’t being hidden.');
      await updateSettings((x) => { x.hideKinds = x.hideKinds.filter((k) => k.kind !== r.kind); });
    } else {
      if (s.hideKinds.some((k) => k.kind === r.kind && (k.host === null || k.host === r.host))) throw new Error('That’s already on.');
      fix.extra.kind = { kind: r.kind, host: r.host };
      await updateSettings((x) => { x.hideKinds.push(fix.extra.kind); });
    }
  } else if (r.show && !r.direct) {
    const mine = new Set((await get('userFilters', '')).split(/\r?\n/).map((l) => l.trim()));
    fix.removed = r.filters.filter((f) => mine.has(f));
    if (!fix.removed.length) throw new Error('That isn’t being hidden by one of your rules.');
    await changeFilters({ remove: fix.removed });
  } else {
    const have = new Set((await get('userFilters', '')).split(/\r?\n/).map((l) => l.trim()));
    if (r.filters.every((f) => have.has(f))) throw new Error('That’s already on.');
    fix.filters = await changeFilters({ add: r.filters, comment: r.raw });
  }
  await saveFix(fix);

  // Show the effect right away when the page it's about is open.
  let hidden = 0;
  const here = tab && /^https?:/.test(tab.url || '') && (!r.host || covers(r.host, siteOf(tab.url)));
  if (here && !r.show) {
    try {
      await ensureDetector(tabId);
      const selectors = fix.filters.filter((f) => f.includes('##')).map((f) => f.slice(f.indexOf('##') + 2));
      if (selectors.length) hidden = (await ask(tabId, 'detect:apply', { id: fix.id, selectors })).count;
      if (r.kind) await startDetection(tabId, hostnameOf(tab.url));
    } catch { /* it applies on the next load */ }
  }
  return { fix, hiddenNow: hidden, reloadNeeded: !!here && !hidden && !r.kind };
}

// -------------------------------------------------------- asking the agent

/** Leave a job for the connected agent (it reads these with get_requests). */
export async function askAgent({ tabId, text }) {
  const t = String(text || '').trim().slice(0, 500);
  if (!t) throw new Error('Nothing to ask.');
  const tab = typeof tabId === 'number' ? await chrome.tabs.get(tabId).catch(() => null) : null;
  const list = await get('requests', []);
  const r = { id: newId(), time: Date.now(), text: t, tabId: tab?.id, page: tab && /^https?:/.test(tab.url) ? tab.url.split(/[?#]/)[0] : undefined, state: 'open' };
  await set('requests', [...list, r].slice(-50));
  return r;
}
export async function getRequests({ all } = {}) { return (await get('requests', [])).filter((r) => all || r.state === 'open'); }
export async function finishRequest({ id, note }) {
  const list = await get('requests', []);
  const r = list.find((x) => x.id === id);
  if (!r) throw new Error('No such request');
  r.state = 'done';
  r.note = String(note || '').slice(0, 300);
  await set('requests', list);
  return r;
}
