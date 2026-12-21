// Per-tab request log so the popup and agents can see what a page loads and
// what got blocked. Everything comes from webRequest, which reports a request
// stopped by a blocking rule as net::ERR_BLOCKED_BY_CLIENT, in store installs
// too. Not visible here: which rule or list did it (or whether another blocker
// did), requests outside any tab, and rules that only edit an address or header.
//
// The list of requests lives in the worker's memory. Counts and stopped pop-ups
// are also kept in storage.session (memory only, gone when Chrome closes), so
// they survive Chrome putting the worker to sleep.

const MAX_PER_TAB = 600;
const logs = new Map(); // tabId -> see newLog()
const BLOCKED = 'net::ERR_BLOCKED_BY_CLIENT';
let totalBlockedSession = 0;
let enabled = true;

export function setLogging(on) { enabled = on; }

/** blocked: stopped; replaced: answered with a harmless stand-in; partial: older entries were lost when the worker slept */
const newLog = (pageUrl = '') => ({ entries: [], byReq: new Map(), blocked: 0, replaced: 0, pageUrl, partial: false });

function tabLog(tabId) {
  let l = logs.get(tabId);
  if (!l) { l = newLog(); logs.set(tabId, l); }
  return l;
}

// ---- counts that outlive the worker
let saveTimer = null;
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    await logReady;
    const tabs = {};
    for (const [id, l] of logs) tabs[id] = { pageUrl: l.pageUrl, blocked: l.blocked, replaced: l.replaced };
    chrome.storage.session.set({ netlog: { tabs, popups: Object.fromEntries(popupLogs), total: totalBlockedSession } }).catch(() => {});
  }, 300);
}

async function restore() {
  const { netlog } = await chrome.storage.session.get('netlog').catch(() => ({}));
  if (!netlog) return;
  totalBlockedSession += netlog.total;
  for (const [key, was] of Object.entries(netlog.tabs)) {
    const id = Number(key);
    const l = tabLog(id);
    if (l.fresh) continue; // the tab has moved on to another page since
    l.blocked += was.blocked;
    l.replaced += was.replaced;
    l.pageUrl ||= was.pageUrl;
    l.partial = true;
    if (netlog.popups[key]) popupLogs.set(id, [...netlog.popups[key], ...(popupLogs.get(id) || [])]);
  }
}
/** Resolves once saved counts are back; wait for it before reading any. */
export let logReady = Promise.resolve();

function hostOf(u) { try { return new URL(u).hostname; } catch { return ''; } }

function thirdParty(reqHost, pageHost) {
  if (!reqHost || !pageHost) return false;
  const base = (h) => h.split('.').slice(-2).join('.');
  return base(reqHost) !== base(pageHost);
}

function record(d, patch) {
  if (d.tabId < 0) return null;
  const l = tabLog(d.tabId);
  let e = l.byReq.get(d.requestId);
  if (!e) {
    if (!enabled && !patch.blocked) return null;
    const host = hostOf(d.url);
    e = {
      time: Math.round(d.timeStamp), url: d.url.slice(0, 2048), host, type: d.type, method: d.method,
      frameId: d.frameId, initiator: d.initiator || '', status: 'pending',
      thirdParty: thirdParty(host, hostOf(l.pageUrl)),
    };
    l.entries.push(e);
    l.byReq.set(d.requestId, e);
    if (l.entries.length > MAX_PER_TAB) {
      const old = l.entries.shift();
      for (const [k, v] of l.byReq) if (v === old) { l.byReq.delete(k); break; }
    }
  }
  Object.assign(e, patch);
  return e;
}

export function installNetLog(onBlocked) {
  const filter = { urls: ['<all_urls>'] };
  const startPage = (d) => {
    popupLogs.delete(d.tabId);
    const l = newLog(d.url);
    l.fresh = true;
    logs.set(d.tabId, l);
    save();
  };
  chrome.webRequest.onBeforeRequest.addListener((d) => {
    if (d.tabId >= 0 && d.type === 'main_frame') startPage(d);
    record(d, {});
  }, filter);
  chrome.webRequest.onBeforeRedirect.addListener((d) => {
    // Stand-ins have a different, random address each time (use_dynamic_url), not our own id.
    if (d.tabId < 0 || !d.redirectUrl.startsWith('chrome-extension://')) return;
    if (logs.get(d.tabId)?.byReq.get(d.requestId)?.blocked) return; // already counted
    record(d, { status: 'redirected', blocked: true });
    tabLog(d.tabId).replaced++;
    save();
  }, filter);
  chrome.webRequest.onCompleted.addListener((d) => {
    const e = record(d, {});
    if (e && e.status === 'pending') e.status = d.statusCode;
    if (e) e.fromCache = d.fromCache;
    logs.get(d.tabId)?.byReq.delete(d.requestId);
  }, filter);
  chrome.webRequest.onErrorOccurred.addListener((d) => {
    if (d.tabId < 0) return;
    const counted = logs.get(d.tabId)?.byReq.get(d.requestId)?.blocked;
    if (!counted) {
      const blocked = d.error === BLOCKED;
      const e = record(d, { status: blocked ? 'blocked' : d.error, blocked });
      if (blocked) {
        tabLog(d.tabId).blocked++;
        totalBlockedSession++;
        save();
        onBlocked && onBlocked(d, e);
      }
    }
    logs.get(d.tabId)?.byReq.delete(d.requestId);
  }, filter);

  chrome.tabs.onRemoved.addListener((tabId) => { logs.delete(tabId); popupLogs.delete(tabId); save(); });
  logReady = restore();
}

export function getTabLog(tabId, { limit = 200, onlyBlocked = false, onlyThirdParty = false, search = '', types = null } = {}) {
  const l = logs.get(tabId);
  if (!l) return { pageUrl: '', blocked: 0, replaced: 0, total: 0, partial: false, entries: [] };
  let es = l.entries;
  if (onlyBlocked) es = es.filter((e) => e.blocked);
  if (onlyThirdParty) es = es.filter((e) => e.thirdParty);
  if (types && types.length) es = es.filter((e) => types.includes(e.type));
  if (search) {
    const s = search.toLowerCase();
    es = es.filter((e) => e.url.toLowerCase().includes(s));
  }
  return { pageUrl: l.pageUrl, blocked: l.blocked, replaced: l.replaced, total: l.entries.length, partial: l.partial, entries: es.slice(-limit) };
}

const popupLogs = new Map(); // tabId -> [{ time, kind, url, how, page }]
export function recordBlockedPopup(tabId, entry) {
  let a = popupLogs.get(tabId);
  if (!a) popupLogs.set(tabId, (a = []));
  a.push(entry);
  if (a.length > 100) a.shift();
  save();
}
export function getBlockedPopups(tabId) { return popupLogs.get(tabId) || []; }

export function getTabBlocked(tabId) {
  const l = logs.get(tabId);
  return l ? l.blocked : 0;
}

export function getTabReplaced(tabId) { return logs.get(tabId)?.replaced || 0; }

export function sessionBlocked() { return totalBlockedSession; }
