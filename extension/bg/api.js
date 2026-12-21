// The OpenShield API. The popup, the options page and external agents (via
// the bridge) all call exactly these methods, so anything a human can do in
// the UI, an agent can do too — and vice versa.

import { explainFilter, parseFilter, usesScriptlet } from '../shared/filter-compiler.js';
import { getSettings, updateSettings, get, set, getListIndex, normalizeHost, hostnameOf } from './state.js';
import { syncAll, getEngine, enabledListIds } from './engine.js';
import { getTabLog, getTabBlocked, getTabReplaced, sessionBlocked, getBlockedPopups, logReady } from './netlog.js';
import { bridgeStatus, isLocalHub } from './bridge.js';
import { updateLists } from './updater.js';
import { snapshot as perfSnapshot, resetPerf } from './perf.js';
import * as fixer from './fixer.js';
import * as community from './community.js';

const MUTATING = new Set([
  'setEnabled', 'setListEnabled', 'addSubscription', 'removeSubscription', 'updateSubscriptions',
  'setUserFilters', 'addFilters', 'removeFilters', 'allowSite', 'unallowSite', 'setSiteEnabled',
  'setYouTubeConfig', 'importSettings', 'reloadTab', 'openUrl', 'activateTab', 'startPicker',
  'setSettings', 'resetStats', 'setPopupProtection', 'allowPopupsOn', 'disallowPopupsOn', 'updateLists',
  'startAdFix', 'removeAd', 'startSiteFix', 'answerSiteFix', 'cancelSiteFix', 'pauseSiteFix', 'undoFix', 'redoFix',
  'applyRule', 'rejectDetected', 'setDetection', 'askAgent', 'finishRequest', 'syncCommunity',
]);

// Sending things to a server, or choosing which server to trust, is the user's call only.
const USER_ONLY = new Set(['setCommunity', 'shareFix']);

// ------------------------------------------------------------------ helpers

async function resolveTab(tabId) {
  if (typeof tabId === 'number') {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) throw new Error(`No tab with id ${tabId}`);
    return t;
  }
  const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (t && /^(https?|file):/.test(t.url || '')) return t;
  // Last focused window might be the popup/devtools — fall back to any active http tab.
  const tabs = await chrome.tabs.query({ active: true });
  const web = tabs.find((x) => /^https?:/.test(x.url || ''));
  if (web) return web;
  if (t) return t;
  throw new Error('No active tab');
}

/** The given tab, the current web page, or null when there isn't one. */
const tabOrNone = (tabId) => resolveTab(tabId).then((t) => t.id, () => null);

async function sendToTab(tabId, msg, frameId = 0) {
  try {
    return await chrome.tabs.sendMessage(tabId, msg, { frameId });
  } catch (e) {
    throw new Error(`Page did not respond (${e.message}). Is it a normal web page? Try reloading it.`);
  }
}

function splitLines(text) {
  return String(text || '').split(/\r?\n/);
}

function filterLines(text) {
  return splitLines(text).map((l) => l.trim()).filter((l) => l && !l.startsWith('!'));
}

async function setUserFiltersText(text) {
  await set('userFilters', text);
  await syncAll({ recompileUser: true });
}

async function logAgent(source, method, params, result) {
  if (source !== 'agent' || !MUTATING.has(method)) return;
  const logArr = await get('agentLog', []);
  logArr.push({
    time: Date.now(), method,
    params: JSON.stringify(params ?? {}).slice(0, 500),
    ok: !(result && result.error),
  });
  await set('agentLog', logArr.slice(-300));
}

// ---------------------------------------------------------------------- API

export const api = {
  async help() {
    return {
      description: 'OpenShield ad blocker API. Filters use Adblock Plus / uBlock Origin syntax.',
      methods: Object.keys(api).filter((k) => k !== 'help'),
      filterSyntax: {
        'block a domain': '||ads.example.com^',
        'block a path on any site': '/banner/ads/*',
        'block third-party scripts from a host': '||tracker.com^$script,third-party',
        'block only on one site': '||cdn.com/ad.js$domain=news.com',
        'allow (exception)': '@@||cdn.com/needed.js',
        'hide elements everywhere': '##.ad-banner',
        'hide elements on one site': 'news.com##div.sponsored',
        'hide by text (procedural)': 'news.com##article:has-text(Sponsored)',
        'remove element + parent': 'news.com##.ad-label:upward(2)',
        'restyle': 'news.com##body:style(overflow: auto !important)',
        'defuse anti-adblock (scriptlet)': 'news.com##+js(set-constant, adblockDetected, false)',
        'close pop-ups from an ad network': '||popads.net^$popup',
        'defuse a site\'s pop-up script': 'site.com##+js(no-window-open-if, adnetwork)',
      },
    };
  },

  // ---- status
  async getStatus() {
    const settings = await getSettings();
    const index = await getListIndex();
    const enabledIds = await enabledListIds(settings);
    const stats = await get('stats', { blocked: 0, ytSkipped: 0, popupsClosed: 0, since: Date.now() });
    const dyn = await chrome.declarativeNetRequest.getDynamicRules();
    const e = await getEngine();
    return {
      version: chrome.runtime.getManifest().version,
      enabled: settings.enabled,
      lists: { total: index.length, enabled: enabledIds.length, enabledIds },
      staticRules: index.filter((l) => enabledIds.includes(l.id)).reduce((a, l) => a + l.ruleCount, 0),
      availableStaticRules: await chrome.declarativeNetRequest.getAvailableStaticRuleCount().catch(() => null),
      dynamicRules: dyn.length,
      userFilterCount: filterLines(await get('userFilters', '')).length,
      allowlist: await get('allowlist', []),
      cosmetic: e.stats(),
      stats: { ...stats, blockedThisSession: sessionBlocked() },
      bridge: bridgeStatus(),
      errors: {
        rulesets: await get('rulesetError', null),
        dynamicRules: await get('dynamicRuleErrors', []),
        contentScripts: await get('contentScriptErrors', []),
      },
    };
  },

  async getSettings() { return getSettings(); },

  async setSettings({ settings }) {
    if (settings.bridge?.url !== undefined && !isLocalHub(settings.bridge.url)) throw new Error('The hub address must be on this computer (ws://127.0.0.1 or ws://localhost).');
    const s = await updateSettings((cur) => {
      for (const k of ['popupBlocking', 'popupGuard', 'overlayGuard', 'logRequests', 'autoUpdate', 'autoDetect']) if (k in settings) cur[k] = !!settings[k];
      if (settings.bridge) Object.assign(cur.bridge, settings.bridge);
      return cur;
    });
    return s;
  },

  async setEnabled({ enabled }) {
    await updateSettings((s) => { s.enabled = !!enabled; });
    await syncAll();
    return { enabled: !!enabled };
  },

  // ---- filter lists
  async getLists() {
    const settings = await getSettings();
    const index = await getListIndex();
    const err = await get('rulesetError', null);
    const updates = await get('listUpdates', {});
    const updateInfo = (l) => {
      const u = updates[l.id] && updates[l.id].base === l.builtAt ? updates[l.id] : {};
      const auto = /^https:/.test(l.source);
      return {
        autoUpdates: auto, updatedAt: u.updatedAt || Date.parse(l.builtAt), checkedAt: u.checkedAt || Date.parse(l.builtAt),
        rulesAdded: u.added || 0, rulesRemoved: u.removed || 0, updateError: u.error || null,
      };
    };
    return {
      autoUpdate: settings.autoUpdate,
      lists: index.map((l) => ({
        ...updateInfo(l),
        id: l.id, title: l.title, description: l.description, category: l.category,
        homepage: l.homepage, enabled: settings.lists[l.id] ?? l.defaultEnabled,
        ruleCount: l.ruleCount, filterCount: l.filterCount, cosmeticCount: l.cosmeticCount,
        scriptletCount: l.scriptletCount, builtAt: l.builtAt,
        failed: !!(err && err.failed && err.failed.includes(l.id)),
      })),
      subscriptions: await get('subscriptions', []),
      error: err,
    };
  },

  async setListEnabled({ id, enabled }) {
    const index = await getListIndex();
    if (!index.find((l) => l.id === id)) {
      const subs = await get('subscriptions', []);
      const sub = subs.find((s) => s.id === id);
      if (!sub) throw new Error(`Unknown list "${id}"`);
      sub.enabled = !!enabled;
      await set('subscriptions', subs);
      await syncAll();
      return { id, enabled: !!enabled };
    }
    await updateSettings((s) => { s.lists[id] = !!enabled; });
    await syncAll();
    // A list that was off hasn't been updating; catch up in the background.
    if (enabled && (await getSettings()).autoUpdate) updateLists({ ids: [id] }).catch(() => {});
    const err = await get('rulesetError', null);
    if (err && err.failed && err.failed.includes(id)) {
      return { id, enabled: false, error: 'Chrome refused to enable this list (static rule limit). Disable another large list first.' };
    }
    return { id, enabled: !!enabled };
  },

  /** Check the bundled lists for updates now. ids limits it to some lists. */
  async updateLists({ ids } = {}) { return updateLists({ force: true, ids: Array.isArray(ids) ? ids : null }); },

  async addSubscription({ url, title }) {
    if (!/^https:\/\//.test(url || '')) throw new Error('Subscription URL must be https://');
    const subs = await get('subscriptions', []);
    if (subs.find((s) => s.url === url)) throw new Error('Already subscribed');
    const id = 'custom-' + Math.random().toString(36).slice(2, 8);
    const sub = { id, url, title: title || new URL(url).hostname, enabled: true, updatedAt: 0, error: null };
    await api._fetchSub(sub);
    subs.push(sub);
    await set('subscriptions', subs);
    await syncAll({ subs: [sub] });
    return sub;
  },

  async _fetchSub(sub) {
    try {
      const res = await fetch(sub.url, { cache: 'no-store', credentials: 'omit' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const text = await res.text();
      if (text.length > 20_000_000) throw new Error('List too large');
      await set('sub:' + sub.id, text);
      sub.updatedAt = Date.now();
      sub.error = null;
      sub.lines = filterLines(text).length;
      const m = /^!\s*Title:\s*(.+)$/m.exec(text);
      if (m && (!sub.title || sub.title === new URL(sub.url).hostname)) sub.title = m[1].trim();
    } catch (e) {
      sub.error = String(e.message || e);
    }
    return sub;
  },

  async removeSubscription({ id }) {
    const subs = (await get('subscriptions', [])).filter((s) => s.id !== id);
    await set('subscriptions', subs);
    await chrome.storage.local.remove(['sub:' + id, 'compiled:sub:' + id]);
    await syncAll();
    return { removed: id };
  },

  async updateSubscriptions() {
    const subs = await get('subscriptions', []);
    for (const s of subs) await api._fetchSub(s);
    await set('subscriptions', subs);
    await syncAll({ subs: subs.filter((s) => !s.error) });
    return subs;
  },

  // ---- user filters
  async getUserFilters() {
    const text = await get('userFilters', '');
    const compiled = await get('compiled:user', null);
    return { text, count: filterLines(text).length, errors: (compiled && compiled.errors) || [], ruleErrors: (await get('dynamicRuleErrors', [])).filter((e) => e.source === 'user') };
  },

  async setUserFilters({ text }) {
    await setUserFiltersText(String(text ?? ''));
    return api.getUserFilters();
  },

  async addFilters({ filters, comment }) {
    if (typeof filters === 'string') filters = splitLines(filters);
    const results = [];
    const accepted = [];
    const text = await get('userFilters', '');
    const existing = new Set(splitLines(text).map((l) => l.trim()));
    for (let f of filters || []) {
      f = String(f).trim();
      if (!f) continue;
      const ex = explainFilter(f);
      if (!ex.ok || ex.kind === 'comment') { results.push({ filter: f, added: false, reason: ex.message }); continue; }
      if (existing.has(f)) { results.push({ filter: f, added: false, reason: 'already present' }); continue; }
      existing.add(f);
      accepted.push(f);
      results.push({ filter: f, added: true, effect: ex.message });
    }
    if (accepted.length) {
      const header = comment ? `! ${String(comment).replace(/\n/g, ' ')} (${new Date().toISOString().slice(0, 16).replace('T', ' ')})` : null;
      const block = [header, ...accepted].filter(Boolean).join('\n');
      await setUserFiltersText(text.trim() ? `${text.replace(/\s+$/, '')}\n${block}\n` : `${block}\n`);
    }
    const ruleErrors = (await get('dynamicRuleErrors', [])).filter((e) => e.source === 'user');
    return { results, added: accepted.length, ruleErrors };
  },

  async removeFilters({ filters }) {
    if (typeof filters === 'string') filters = splitLines(filters);
    const drop = new Set((filters || []).map((f) => String(f).trim()));
    const text = await get('userFilters', '');
    const lines = splitLines(text);
    const kept = lines.filter((l) => !drop.has(l.trim()));
    await setUserFiltersText(kept.join('\n'));
    return { removed: lines.length - kept.length };
  },

  async testFilter({ filter }) {
    const ex = explainFilter(String(filter || ''));
    return { filter, ...ex, parsed: summarizeParse(parseFilter(String(filter || ''))) };
  },

  async explainFilters({ filters }) {
    if (typeof filters === 'string') filters = splitLines(filters);
    return (filters || []).filter((f) => String(f).trim()).map((f) => ({ filter: f, ...explainFilter(String(f)) }));
  },

  // ---- per-site control
  async getAllowlist() { return get('allowlist', []); },

  async allowSite({ host }) {
    const h = normalizeHost(host);
    if (!h) throw new Error('Invalid host');
    const list = await get('allowlist', []);
    if (!list.includes(h)) list.push(h);
    await set('allowlist', list.sort());
    await syncAll();
    return { host: h, protected: false };
  },

  async unallowSite({ host }) {
    const h = normalizeHost(host);
    const list = (await get('allowlist', [])).filter((x) => x !== h && 'www.' + x !== h);
    await set('allowlist', list);
    await syncAll();
    return { host: h, protected: true };
  },

  async setSiteEnabled({ host, enabled }) {
    return enabled ? api.unallowSite({ host }) : api.allowSite({ host });
  },

  async isSiteAllowed({ host }) {
    const h = normalizeHost(host);
    const list = await get('allowlist', []);
    return list.some((x) => h === x || h.endsWith('.' + x));
  },

  // ---- tabs & pages (agent eyes)
  async listTabs() {
    // Chrome only gives addresses and titles of pages OpenShield can work on.
    const tabs = await chrome.tabs.query({});
    return tabs.map((t) => ({ id: t.id, windowId: t.windowId, active: t.active, url: t.url || '', title: t.title || '', blocked: getTabBlocked(t.id) }));
  },

  async getActiveTab({ tabId } = {}) {
    const t = await resolveTab(tabId);
    return { id: t.id, url: t.url || '', title: t.title || '', blocked: getTabBlocked(t.id), replaced: getTabReplaced(t.id) };
  },

  async getNetworkLog({ tabId, limit, onlyBlocked, onlyThirdParty, search, types } = {}) {
    const t = await resolveTab(tabId);
    return { tabId: t.id, url: t.url, ...getTabLog(t.id, { limit, onlyBlocked, onlyThirdParty, search, types }) };
  },

  async inspectPage({ tabId, maxCandidates } = {}) {
    const t = await resolveTab(tabId);
    const r = await sendToTab(t.id, { type: 'agent:inspect', maxCandidates: maxCandidates || 40 });
    const net = getTabLog(t.id, { limit: 400 });
    // Summarize third-party hosts the page talks to (handy for writing network filters).
    const hosts = {};
    for (const e of net.entries) {
      if (!e.thirdParty) continue;
      const h = hosts[e.host] || (hosts[e.host] = { host: e.host, requests: 0, blocked: 0, types: new Set() });
      h.requests++;
      if (e.blocked) h.blocked++;
      h.types.add(e.type);
    }
    const thirdPartyHosts = Object.values(hosts).map((h) => ({ ...h, types: [...h.types] }))
      .sort((a, b) => b.requests - a.requests).slice(0, 60);
    return { tabId: t.id, ...r, network: { total: net.total, blocked: net.blocked, thirdPartyHosts } };
  },

  async querySelector({ tabId, selector, limit } = {}) {
    const t = await resolveTab(tabId);
    return sendToTab(t.id, { type: 'agent:query', selector, limit: limit || 10 });
  },

  async highlight({ tabId, selector, seconds } = {}) {
    const t = await resolveTab(tabId);
    return sendToTab(t.id, { type: 'agent:highlight', selector, seconds: seconds || 4 });
  },

  async getPageText({ tabId, maxChars } = {}) {
    const t = await resolveTab(tabId);
    return sendToTab(t.id, { type: 'agent:text', maxChars: maxChars || 8000 });
  },

  async screenshot({ tabId, format } = {}) {
    const t = await resolveTab(tabId);
    if (!t.active) throw new Error('Tab is not visible; call activateTab first');
    const dataUrl = await chrome.tabs.captureVisibleTab(t.windowId, { format: format === 'png' ? 'png' : 'jpeg', quality: 70 });
    return { tabId: t.id, url: t.url, dataUrl };
  },

  async activateTab({ tabId }) {
    const t = await chrome.tabs.update(tabId, { active: true });
    await chrome.windows.update(t.windowId, { focused: true }).catch(() => {});
    return { tabId };
  },

  async reloadTab({ tabId, bypassCache } = {}) {
    const t = await resolveTab(tabId);
    await chrome.tabs.reload(t.id, { bypassCache: !!bypassCache });
    return { tabId: t.id };
  },

  async openUrl({ url, active = true }) {
    if (!/^https?:\/\//.test(url || '')) throw new Error('Only http(s) URLs');
    const t = await chrome.tabs.create({ url, active });
    return { tabId: t.id };
  },

  async startPicker({ tabId } = {}) {
    const t = await resolveTab(tabId);
    await sendToTab(t.id, { type: 'picker:start' });
    return { tabId: t.id };
  },

  async getSiteReport({ tabId, host } = {}) {
    let h = host ? normalizeHost(host) : '';
    let t = null;
    if (!h) { t = await resolveTab(tabId); h = hostnameOf(t.url); }
    const e = await getEngine();
    const info = e.forHost(h);
    const userText = await get('userFilters', '');
    const userForHost = filterLines(userText).filter((l) => l.includes(h.replace(/^www\./, '')));
    return {
      host: h,
      allowed: await api.isSiteAllowed({ host: h }),
      blockedOnPage: t ? getTabBlocked(t.id) : undefined,
      popupsBlockedOnPage: t ? getBlockedPopups(t.id).length : undefined,
      cosmeticRules: info.css ? info.css.split('\n').length : 0,
      proceduralRules: info.procedural.length,
      dynamicScriptlets: info.scriptlets.length,
      genericHiding: info.genericHide,
      userFiltersForSite: userForHost,
    };
  },

  // ---- pop-ups & click-hijacking overlays
  async getPopupProtection() {
    const s = await getSettings();
    return {
      closeKnownAdPopups: s.popupBlocking, blockClickHijackPopups: s.popupGuard, removeInvisibleOverlays: s.overlayGuard,
      allowedSites: await get('popupAllowSites', []),
    };
  },

  async setPopupProtection({ closeKnownAdPopups, blockClickHijackPopups, removeInvisibleOverlays } = {}) {
    await updateSettings((s) => {
      if (typeof closeKnownAdPopups === 'boolean') s.popupBlocking = closeKnownAdPopups;
      if (typeof blockClickHijackPopups === 'boolean') s.popupGuard = blockClickHijackPopups;
      if (typeof removeInvisibleOverlays === 'boolean') s.overlayGuard = removeInvisibleOverlays;
    });
    await syncAll();
    return api.getPopupProtection();
  },

  async allowPopupsOn({ host }) {
    const h = normalizeHost(host);
    if (!h) throw new Error('Invalid host');
    const list = await get('popupAllowSites', []);
    if (!list.includes(h)) list.push(h);
    await set('popupAllowSites', list.sort());
    await syncAll();
    return { host: h, popupsAllowed: true };
  },

  async disallowPopupsOn({ host }) {
    const h = normalizeHost(host);
    await set('popupAllowSites', (await get('popupAllowSites', [])).filter((x) => x !== h));
    await syncAll();
    return { host: h, popupsAllowed: false };
  },

  async getBlockedPopups({ tabId } = {}) {
    const t = await resolveTab(tabId);
    return { tabId: t.id, url: t.url, blocked: getBlockedPopups(t.id) };
  },

  // ---- fixes: "I see an ad", "This site is broken", plain-English rules
  /** Ad-like things on the page with a score and the reasons, found without any list. */
  async findAds(p = {}) { return fixer.findAds({ ...p, tabId: (await resolveTab(p.tabId)).id }); },
  async startAdFix(p = {}) { return fixer.startAdFix({ tabId: (await resolveTab(p.tabId)).id }); },
  async removeAd(p = {}) { return fixer.removeAd({ ...p, tabId: (await resolveTab(p.tabId)).id }); },
  async startSiteFix(p = {}) { return fixer.startSiteFix({ tabId: (await resolveTab(p.tabId)).id }); },
  async getSiteFix(p = {}) { return fixer.getSiteFix({ tabId: (await resolveTab(p.tabId)).id }); },
  async answerSiteFix(p = {}) { return fixer.answerSiteFix({ ...p, tabId: (await resolveTab(p.tabId)).id }); },
  async cancelSiteFix(p = {}) { return fixer.cancelSiteFix({ tabId: (await resolveTab(p.tabId)).id }); },
  async pauseSiteFix(p = {}) { return fixer.pauseSiteFix(p.host ? p : { tabId: (await resolveTab(p.tabId)).id }); },
  async getFixes(p) { return fixer.getFixes(p); },
  async undoFix(p) { return fixer.undoFix(p); },
  async redoFix(p) { return fixer.redoFix(p); },
  async describeRule(p) { return fixer.describeRule({ ...p, tabId: await tabOrNone(p.tabId) }); },
  async applyRule(p) { return fixer.applyRule({ ...p, tabId: await tabOrNone(p.tabId) }); },
  async getDetected(p = {}) { return fixer.getDetected({ tabId: (await resolveTab(p.tabId)).id }); },
  async rejectDetected(p = {}) { return fixer.rejectDetected({ tabId: (await resolveTab(p.tabId)).id }); },

  async getDetection() {
    const s = await getSettings();
    return { enabled: s.autoDetect, offSites: await get('detectOffSites', []), hideKinds: s.hideKinds };
  },
  async setDetection({ enabled, host, on } = {}) {
    if (typeof enabled === 'boolean') await updateSettings((s) => { s.autoDetect = enabled; });
    if (host) {
      const h = normalizeHost(host);
      if (!h) throw new Error('Invalid host');
      const list = (await get('detectOffSites', [])).filter((x) => x !== h);
      if (!on) list.push(h);
      await set('detectOffSites', list.sort());
    }
    return api.getDetection();
  },

  // ---- jobs for a connected agent
  async askAgent(p) { return fixer.askAgent({ ...p, tabId: await tabOrNone(p.tabId) }); },
  async getRequests(p) { return fixer.getRequests(p); },
  async finishRequest(p) { return fixer.finishRequest(p); },

  // ---- shared fixes
  async getCommunity() { return community.getCommunity(); },
  async setCommunity(p) { return community.setCommunity(p); },
  async syncCommunity() { return community.syncCommunity({ force: true }); },
  async previewShare(p) { return community.previewShare(p); },
  async shareFix(p) { return community.shareFix(p); },

  // ---- YouTube
  async getYouTubeConfig() { return (await getSettings()).youtube; },

  async setYouTubeConfig(cfg = {}) {
    const s = await updateSettings((cur) => {
      for (const k of ['enabled', 'autoSkip', 'fastForward', 'dismissEnforcement']) if (k in cfg) cur.youtube[k] = !!cfg[k];
      for (const k of ['extraPruneKeys', 'extraAdRenderers']) {
        if (Array.isArray(cfg[k])) cur.youtube[k] = [...new Set(cfg[k].map(String).filter((x) => /^[\w$]+$/.test(x)))];
      }
    });
    await syncAll();
    return s.youtube;
  },

  async getYouTubeStatus({ tabId } = {}) {
    const t = await resolveTab(tabId);
    if (!/youtube\.com/.test(t.url || '')) throw new Error('Active tab is not YouTube');
    return sendToTab(t.id, { type: 'yt:status' });
  },

  // ---- backup
  async exportSettings() {
    return {
      format: 'openshield-backup-1',
      exportedAt: new Date().toISOString(),
      settings: await getSettings(),
      userFilters: await get('userFilters', ''),
      allowlist: await get('allowlist', []),
      popupAllowSites: await get('popupAllowSites', []),
      detectOffSites: await get('detectOffSites', []),
      fixes: await get('fixes', []),
      subscriptions: (await get('subscriptions', [])).map(({ id, url, title, enabled }) => ({ id, url, title, enabled })),
    };
  },

  async importSettings({ data }) {
    const d = typeof data === 'string' ? JSON.parse(data) : data;
    if (!d || d.format !== 'openshield-backup-1') throw new Error('Not an OpenShield backup');
    if (d.settings) await set('settings', d.settings);
    if (typeof d.userFilters === 'string') await set('userFilters', d.userFilters);
    if (Array.isArray(d.allowlist)) await set('allowlist', d.allowlist.map(normalizeHost).filter(Boolean));
    if (Array.isArray(d.popupAllowSites)) await set('popupAllowSites', d.popupAllowSites.map(normalizeHost).filter(Boolean));
    if (Array.isArray(d.detectOffSites)) await set('detectOffSites', d.detectOffSites.map(normalizeHost).filter(Boolean));
    if (Array.isArray(d.fixes)) await set('fixes', d.fixes.filter((f) => f && typeof f.id === 'string' && Array.isArray(f.filters)).slice(-300));
    if (Array.isArray(d.subscriptions)) {
      const subs = d.subscriptions.filter((s) => /^https:\/\//.test(s.url)).map((s) => ({ ...s, updatedAt: 0, error: null }));
      for (const s of subs) await api._fetchSub(s);
      await set('subscriptions', subs);
      await syncAll({ recompileUser: true, subs });
    } else {
      await syncAll({ recompileUser: true });
    }
    return { imported: true };
  },

  /** Timing counters for diagnosing slowness (message handling, CSS injection, engine load). */
  async getPerfStats({ reset } = {}) {
    const s = perfSnapshot();
    if (reset) resetPerf();
    return s;
  },

  async getAgentLog() { return get('agentLog', []); },

  async resetStats() {
    await set('stats', { blocked: 0, ytSkipped: 0, popupsClosed: 0, since: Date.now() });
    return { ok: true };
  },
};

function summarizeParse(p) {
  if (p.kind !== 'network') return p.kind === 'cosmetic' ? { kind: p.kind, type: p.type, domains: p.domains } : { kind: p.kind };
  return { kind: 'network', exception: p.exception, popup: !!p.popup, pattern: p.pattern };
}

/**
 * Scriptlets change how a page's own code runs, so only the package and the
 * user decide which ones do. An agent's request comes from outside (and an agent
 * reads web pages, which could try to talk it into one): it can add blocking and
 * hiding rules, and has to ask the user to paste a scriptlet into "My filters".
 * Lines already there are left alone.
 */
async function refuseScriptlets(method, p) {
  let lines = [];
  if (method === 'addFilters') lines = Array.isArray(p.filters) ? p.filters : splitLines(p.filters);
  else if (method === 'setUserFilters') lines = splitLines(p.text);
  else if (method === 'importSettings') {
    const d = (typeof p.data === 'string' ? JSON.parse(p.data) : p.data) || {};
    // The history matters too: undoing or redoing a fix writes its rules back.
    const old = (Array.isArray(d.fixes) ? d.fixes : []).flatMap((f) => [f?.filters, f?.removed].flat()).filter((x) => typeof x === 'string');
    lines = [...splitLines(d.userFilters), ...old];
  }
  // One "filter" may contain line breaks, which become separate filters once saved.
  const found = lines.flatMap(splitLines).map((l) => l.trim()).filter((l) => l && usesScriptlet(l));
  if (!found.length) return;
  const have = new Set(splitLines(await get('userFilters', '')).map((l) => l.trim()));
  const fresh = found.find((l) => !have.has(l));
  if (fresh) throw new Error(`Agents can't add scriptlets (they change how a page's own code runs). Ask the user to paste this into My filters: ${fresh}`);
}

/**
 * Call an API method. `source` is 'ui' or 'agent'. Agent calls to mutating
 * methods are refused when the user disabled write access, and are logged.
 */
export async function callApi(method, params, source = 'ui') {
  const fn = api[method];
  if (!fn || method.startsWith('_')) throw new Error(`Unknown method "${method}". Call "help" for the list.`);
  if (source === 'agent' && MUTATING.has(method)) {
    const s = await getSettings();
    if (!s.bridge.allowWrite) throw new Error('Agents can only look right now. The user can turn on “Allow agents to make changes” in OpenShield → Settings → Agent control.');
  }
  if (source === 'agent' && USER_ONLY.has(method)) throw new Error('Only the user can change or use sharing, on the Fixes page in OpenShield settings.');
  if (source === 'agent') await refuseScriptlets(method, params || {});
  if (source === 'agent' && method === 'importSettings') {
    const d = typeof params.data === 'string' ? JSON.parse(params.data) : params.data;
    if (d && d.settings) d.settings.community = (await getSettings()).community;
    params = { ...params, data: d };
  }
  await logReady;
  let result;
  try {
    result = await fn.call(api, params || {});
  } catch (e) {
    await logAgent(source, method, params, { error: true });
    throw e;
  }
  await logAgent(source, method, params, result);
  return result;
}
