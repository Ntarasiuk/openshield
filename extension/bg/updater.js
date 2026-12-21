// Automatic updates for the bundled lists. Each enabled list is re-downloaded
// from its own source, compiled here with the same compiler as the build, and
// stored as a delta (see shared/list-delta.js) that engine.js applies.
// Downloads supply blocking and hiding rules only. Scriptlets in them are
// ignored; the ones that run are those in the package.

import { compileFilterListAsync } from '../shared/filter-compiler.js';
import { diffList, updateInterval } from '../shared/list-delta.js';
import { getSettings, getListIndex, get, set } from './state.js';
import { enabledListIds, syncAll } from './engine.js';
import { track } from './perf.js';

const MAX_BYTES = 40_000_000;
const HOUR = 3600_000;

const local = (file) => fetch(chrome.runtime.getURL(`rulesets/${file}`)).then((r) => r.json());

async function sha256(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function download(url) {
  // Give up quickly on a server that doesn't answer, but let a slow download finish.
  const stop = new AbortController();
  let timer = setTimeout(() => stop.abort(new Error(`no answer from ${new URL(url).hostname}`)), 12_000);
  try {
    const res = await fetch(url, { cache: 'no-cache', credentials: 'omit', signal: stop.signal });
    clearTimeout(timer);
    timer = setTimeout(() => stop.abort(new Error(`download from ${new URL(url).hostname} stalled`)), 60_000);
    return await readList(url, res);
  } finally { clearTimeout(timer); }
}

async function readList(url, res) {
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}`);
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new Error('download is unexpectedly large');
  if (/^\s*<(!doctype|html)/i.test(text)) throw new Error('got a web page instead of a list');
  return text;
}

async function downloadAny(urls) {
  let first;
  for (const u of urls) { try { return await download(u); } catch (e) { first ||= e; } }
  throw first;
}

/** Drop regex rules Chrome can't run (mostly "uses too much memory"). */
async function supportedRules(rules) {
  const ok = await Promise.all(rules.map((r) => !r.condition.regexFilter || chrome.declarativeNetRequest.isRegexSupported({
    regex: r.condition.regexFilter, isCaseSensitive: !!r.condition.isUrlFilterCaseSensitive,
  }).then((x) => x.isSupported)));
  return rules.filter((_, i) => ok[i]);
}

async function updateOne(l, st, text) {

  const hash = await sha256(text);
  const next = { base: l.builtAt, hash, checkedAt: Date.now(), interval: updateInterval(text), error: null };
  if (hash === l.sourceHash) { // back to (or still) what we shipped
    const had = !!(await get('listUpdate:' + l.id, null));
    if (had) await chrome.storage.local.remove('listUpdate:' + l.id);
    return { status: { ...next, updatedAt: Date.parse(l.builtAt), added: 0, removed: 0 }, changed: had };
  }
  if (st && st.base === l.builtAt && st.hash === hash) return { status: { ...st, ...next }, changed: false };

  const t0 = performance.now();
  const compiled = await compileFilterListAsync(text, { scriptlets: false, blockDocuments: !!l.blockDocuments });
  // A truncated or emptied list must never replace a good one.
  if (compiled.stats.lines < l.filterCount * 0.5) {
    throw new Error(`only ${compiled.stats.lines} filters (expected about ${l.filterCount}); kept the previous version`);
  }
  const delta = diffList(await local(`${l.id}.json`), await local(`${l.id}.cosmetic.json`), compiled);
  delta.rules.add = await supportedRules(delta.rules.add);
  const maxOff = chrome.declarativeNetRequest.MAX_NUMBER_OF_DISABLED_STATIC_RULES || 5000;
  if (delta.rules.disable.length > maxOff || delta.rules.add.length > 10000) {
    throw new Error('too much has changed since this version of OpenShield; the next extension update will bring it up to date');
  }
  await set('listUpdate:' + l.id, { base: l.builtAt, ...delta });
  track('update:' + l.id, performance.now() - t0, text.length);
  return {
    status: {
      ...next, updatedAt: Date.now(),
      added: delta.rules.add.length, removed: delta.rules.disable.length,
      filterCount: compiled.stats.lines,
    },
    changed: true,
  };
}

let running = null;

/**
 * Check enabled bundled lists that are due (or all of them with force).
 * @returns {Promise<{checked: string[], updated: string[], failed: {id: string, error: string}[]}>}
 */
export async function updateLists({ force = false, ids = null } = {}) {
  while (running) await running.catch(() => {});
  running = run(force, ids);
  try { return await running; } finally { running = null; }
}

async function run(force, ids) {
  const settings = await getSettings();
  const enabled = new Set(await enabledListIds(settings));
  const status = await get('listUpdates', {});
  const out = { checked: [], updated: [], failed: [] };
  // Chrome stops an idle worker after 30 s; API calls keep it alive meanwhile.
  const alive = setInterval(() => chrome.runtime.getPlatformInfo(() => {}), 20_000);
  try {
    const due = [];
    for (const l of await getListIndex()) {
      if (!enabled.has(l.id) || !/^https:/.test(l.source) || (ids && !ids.includes(l.id))) continue;
      const st = status[l.id];
      const fresh = st && st.base === l.builtAt;
      const last = fresh ? st.checkedAt : Date.parse(l.builtAt);
      if (!force && Date.now() - last < ((fresh && st.interval) || 24 * HOUR)) continue;
      const text = downloadAny([l.source, ...(l.mirrors || [])]);
      text.catch(() => {}); // reported below
      due.push({ l, st, fresh, text });
    }
    // Downloads run side by side; compiling is one list at a time.
    for (const { l, st, fresh, text } of due) {
      out.checked.push(l.id);
      try {
        const r = await updateOne(l, st, await text);
        status[l.id] = r.status;
        if (r.changed) out.updated.push(l.id);
      } catch (e) {
        const error = String((e && e.message) || e);
        out.failed.push({ id: l.id, error });
        // Keep what we have; checkedAt stays old so the next hourly pass retries.
        status[l.id] = { ...(fresh ? st : { base: l.builtAt, checkedAt: Date.parse(l.builtAt) }), error, triedAt: Date.now() };
      }
      await set('listUpdates', status);
    }
    if (out.updated.length) await syncAll();
  } finally { clearInterval(alive); }
  return out;
}

/** Hourly alarm: only does work for lists whose check is due. */
export async function autoUpdateLists() {
  if ((await getSettings()).autoUpdate) await updateLists();
}
