// Per-tab request log (in memory) so the popup and agents can see what a
// page loads, what got blocked, and by which list.

const MAX_PER_TAB = 600;
const logs = new Map(); // tabId -> { entries: [], byReq: Map, blocked: number, pageUrl }
let totalBlockedSession = 0;
let enabled = true;

export function setLogging(on) { enabled = on; }

function tabLog(tabId) {
  let l = logs.get(tabId);
  if (!l) { l = { entries: [], byReq: new Map(), blocked: 0, pageUrl: '' }; logs.set(tabId, l); }
  return l;
}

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
  chrome.webRequest.onBeforeRequest.addListener((d) => {
    if (d.tabId >= 0 && d.type === 'main_frame') {
      popupLogs.delete(d.tabId);
      logs.set(d.tabId, { entries: [], byReq: new Map(), blocked: 0, pageUrl: d.url });
    }
    record(d, {});
  }, filter);
  chrome.webRequest.onBeforeRedirect.addListener((d) => {
    if (d.redirectUrl.startsWith('chrome-extension://')) record(d, { status: 'redirected', blocked: true });
  }, filter);
  chrome.webRequest.onCompleted.addListener((d) => {
    const e = record(d, {});
    if (e && e.status === 'pending') e.status = d.statusCode;
    if (e) e.fromCache = d.fromCache;
    const l = logs.get(d.tabId);
    if (l) l.byReq.delete(d.requestId);
  }, filter);
  chrome.webRequest.onErrorOccurred.addListener((d) => {
    const blocked = d.error === 'net::ERR_BLOCKED_BY_CLIENT';
    const e = record(d, { status: blocked ? 'blocked' : d.error, blocked });
    if (blocked && d.tabId >= 0) {
      tabLog(d.tabId).blocked++;
      totalBlockedSession++;
      onBlocked && onBlocked(d, e);
    }
    const l = logs.get(d.tabId);
    if (l) l.byReq.delete(d.requestId);
  }, filter);

  // Unpacked installs get per-rule debug info: annotate which list blocked it.
  if (chrome.declarativeNetRequest.onRuleMatchedDebug) {
    chrome.declarativeNetRequest.onRuleMatchedDebug.addListener((info) => {
      const r = info.request;
      if (r.tabId < 0) return;
      const l = logs.get(r.tabId);
      const e = l && l.byReq.get(r.requestId);
      const tag = { ruleset: info.rule.rulesetId, ruleId: info.rule.ruleId };
      if (e) Object.assign(e, { rule: tag });
      else if (l) {
        for (let i = l.entries.length - 1; i >= 0 && i > l.entries.length - 50; i--) {
          if (l.entries[i].url === r.url) { l.entries[i].rule = tag; break; }
        }
      }
    });
  }

  chrome.tabs.onRemoved.addListener((tabId) => { logs.delete(tabId); popupLogs.delete(tabId); });
}

export function getTabLog(tabId, { limit = 200, onlyBlocked = false, onlyThirdParty = false, search = '', types = null } = {}) {
  const l = logs.get(tabId);
  if (!l) return { pageUrl: '', blocked: 0, total: 0, entries: [] };
  let es = l.entries;
  if (onlyBlocked) es = es.filter((e) => e.blocked);
  if (onlyThirdParty) es = es.filter((e) => e.thirdParty);
  if (types && types.length) es = es.filter((e) => types.includes(e.type));
  if (search) {
    const s = search.toLowerCase();
    es = es.filter((e) => e.url.toLowerCase().includes(s));
  }
  return { pageUrl: l.pageUrl, blocked: l.blocked, total: l.entries.length, entries: es.slice(-limit) };
}

const popupLogs = new Map(); // tabId -> [{ time, kind, url, how, page }]
export function recordBlockedPopup(tabId, entry) {
  let a = popupLogs.get(tabId);
  if (!a) popupLogs.set(tabId, (a = []));
  a.push(entry);
  if (a.length > 100) a.shift();
}
export function getBlockedPopups(tabId) { return popupLogs.get(tabId) || []; }

export function getTabBlocked(tabId) {
  const l = logs.get(tabId);
  return l ? l.blocked : 0;
}

export function sessionBlocked() { return totalBlockedSession; }
