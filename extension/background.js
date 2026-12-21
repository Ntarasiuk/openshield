// OpenShield service worker.
import { getSettings, get, set, hostnameOf } from './bg/state.js';
import { syncAll, getEngine, injectDynamicScriptlets, matchPopup } from './bg/engine.js';
import { installNetLog, setLogging, recordBlockedPopup } from './bg/netlog.js';
import { callApi, api } from './bg/api.js';
import { configureBridge, bridgeKick } from './bg/bridge.js';
import { track } from './bg/perf.js';
import { autoUpdateLists } from './bg/updater.js';
import { overrideFor, detectionFor, startDetection, noteDetected, showJob, cleanUpTests } from './bg/fixer.js';
import { syncCommunity } from './bg/community.js';

// ------------------------------------------------------------------ lifecycle

chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason === 'install') {
    await set('userFilters', [
      '! My filters — one per line. Adblock Plus / uBlock Origin syntax.',
      '! Examples:',
      '!   ||ads.example.com^              block a domain',
      '!   example.com##.sponsored-box     hide an element on one site',
      '!   ##.ad-banner                    hide an element everywhere',
      '',
    ].join('\n'));
    await set('stats', { blocked: 0, ytSkipped: 0, popupsClosed: 0, since: Date.now() });
    chrome.tabs.create({ url: chrome.runtime.getURL('options/options.html#welcome') });
  }
  setupContextMenus();
  await syncAll({ recompileUser: true });
  await applyRuntimeSettings();
});

chrome.runtime.onStartup.addListener(async () => {
  await cleanUpTests();
  await syncAll();
  await applyRuntimeSettings();
});

async function applyRuntimeSettings() {
  const s = await getSettings();
  setLogging(s.logRequests);
  configureBridge(s.bridge, (method, params) => callApi(method, params, 'agent'));
  chrome.declarativeNetRequest.setExtensionActionOptions({ displayActionCountAsBadgeText: true }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ color: s.enabled ? '#1f6feb' : '#8b949e' }).catch(() => {});
  chrome.action.setIcon({ path: s.enabled
    ? { 16: '/icons/icon16.png', 32: '/icons/icon32.png' }
    : { 16: '/icons/icon16-off.png', 32: '/icons/icon32-off.png' } }).catch(() => {});
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) applyRuntimeSettings();
});

// Re-apply settings whenever the worker wakes up.
applyRuntimeSettings();
chrome.alarms.create('keepalive', { periodInMinutes: 0.5 });
chrome.alarms.get('update-subscriptions').then((a) => {
  if (!a) chrome.alarms.create('update-subscriptions', { periodInMinutes: 24 * 60, delayInMinutes: 60 });
});
chrome.alarms.get('update-lists').then((a) => {
  if (!a) chrome.alarms.create('update-lists', { periodInMinutes: 60, delayInMinutes: 2 });
});
chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name === 'update-lists') autoUpdateLists().catch((e) => console.warn('[OpenShield] list update failed', e));
  if (a.name === 'update-lists') syncCommunity().catch(() => {});
  if (a.name === 'keepalive') { bridgeKick(); cleanUpTests(); }
  if (a.name === 'update-subscriptions' && (await get('subscriptions', [])).length) api.updateSubscriptions().catch(() => {});
});

// ------------------------------------------------------------------ stats

let pendingStats = { blocked: 0, ytSkipped: 0, popupsClosed: 0, popupsBlocked: 0 };
let statsTimer = null;
function bumpStat(key, n = 1) {
  pendingStats[key] += n;
  if (statsTimer) return;
  statsTimer = setTimeout(async () => {
    statsTimer = null;
    const s = await get('stats', { blocked: 0, ytSkipped: 0, popupsClosed: 0, since: Date.now() });
    for (const k of Object.keys(pendingStats)) s[k] = (s[k] || 0) + pendingStats[k];
    pendingStats = { blocked: 0, ytSkipped: 0, popupsClosed: 0, popupsBlocked: 0 };
    await set('stats', s);
  }, 2000);
}

installNetLog(() => bumpStat('blocked'));

// --------------------------------------------------------- frame bootstrap

async function isActiveFor(tabUrl) {
  const s = await getSettings();
  if (!s.enabled) return false;
  const host = hostnameOf(tabUrl);
  if (!host) return true;
  const allow = await get('allowlist', []);
  return !allow.some((h) => host === h || host.endsWith('.' + h));
}

function frameHost(sender, url) {
  let h = hostnameOf(url || sender.url || '');
  if (!h && sender.origin && sender.origin !== 'null') h = hostnameOf(sender.origin);
  if (!h && sender.tab) h = hostnameOf(sender.tab.url);
  return h;
}

function topUrl(sender) {
  return sender.frameId === 0 ? sender.url : (sender.tab && sender.tab.url) || sender.url;
}

async function insertCss(sender, css) {
  if (!css || !sender.tab) return;
  track('insertCSS', 0, css.length);
  await chrome.scripting.insertCSS({
    target: { tabId: sender.tab.id, frameIds: [sender.frameId] },
    css, origin: 'USER',
  }).catch(() => {});
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const t0 = performance.now();
  const type = (msg && msg.type) || '?';
  handleMessage(msg, sender).then((r) => { track('msg:' + type, performance.now() - t0); reply(r); },
    (e) => reply({ error: String((e && e.message) || e) }));
  return true;
});

async function handleMessage(msg, sender) {
  switch (msg && msg.type) {
    case 'cs:init': {
      if (!(await isActiveFor(topUrl(sender)))) return { active: false };
      const e = await getEngine();
      const host = frameHost(sender, msg.url);
      const ov = overrideFor(sender.tab?.id);
      if (ov?.cosmetic === true) return { active: true, procedural: [], genericHide: false, host, overlayGuard: false, detect: false, job: true };
      const info = e.forHost(host, ov?.cosmetic || []);
      insertCss(sender, info.css);
      const st = await getSettings();
      const popupOk = (await get('popupAllowSites', [])).some((h) => { const t = hostnameOf(topUrl(sender)); return t === h || t.endsWith('.' + h); });
      return { active: true, procedural: info.procedural, genericHide: info.genericHide && !info.elemHide, host, overlayGuard: st.overlayGuard && !popupOk && !ov?.popups,
        detect: sender.frameId === 0 && !ov?.detect && !!(await detectionFor(hostnameOf(sender.url), st)), job: !!ov };
    }
    case 'cs:generic': {
      const e = await getEngine();
      const ov = overrideFor(sender.tab?.id);
      if (ov?.cosmetic === true) return { ok: true, matched: 0 };
      const css = e.genericFor(msg.tokens || [], frameHost(sender, msg.url), ov?.cosmetic || []);
      if (css) await insertCss(sender, css);
      return { ok: true, matched: css ? css.split('\n').length : 0 };
    }
    case 'cs:detect':
      if (sender.tab && sender.frameId === 0) await startDetection(sender.tab.id, hostnameOf(sender.url));
      return { ok: true };
    case 'cs:job':
      if (sender.tab) await showJob(sender.tab.id);
      return { ok: true };
    case 'detect:hidden':
      if (sender.tab) noteDetected(sender.tab.id, msg);
      return { ok: true };
    case 'yt:config': {
      const s = await getSettings();
      return { youtube: s.youtube, active: await isActiveFor(topUrl(sender)) };
    }
    case 'yt:skipped':
      bumpStat('ytSkipped');
      return { ok: true };
    case 'popup:blocked': {
      if (!sender.tab) return { ok: false };
      bumpStat('popupsBlocked');
      recordBlockedPopup(sender.tab.id, { time: Date.now(), kind: msg.kind, url: String(msg.url || '').slice(0, 2000), how: String(msg.how || '').slice(0, 200), page: String(msg.page || '').slice(0, 500) });
      chrome.tabs.sendMessage(sender.tab.id, { type: 'popup:notice', kind: msg.kind, url: msg.url, how: msg.how }, { frameId: 0 }).catch(() => {});
      return { ok: true };
    }
    case 'popup:open':
      // "Open anyway" from the notice — only for web URLs, next to the current tab.
      if (!sender.tab || !/^https?:\/\//.test(msg.url || '')) return { ok: false };
      await chrome.tabs.create({ url: msg.url, openerTabId: sender.tab.id, index: sender.tab.index + 1 });
      return { ok: true };
    case 'rpc':
      // From our own UI pages and content scripts (picker).
      if (sender.id !== chrome.runtime.id) throw new Error('forbidden');
      // A call from inside a page is always about that page.
      if (sender.tab && !sender.url.startsWith(chrome.runtime.getURL(''))) msg.params = { ...msg.params, tabId: sender.tab.id };
      return { result: await callApi(msg.method, msg.params, 'ui') };
    default:
      return { error: 'unknown message' };
  }
}

// ------------------------------------------- dynamic scriptlets & pop-ups

chrome.webNavigation.onCommitted.addListener(async (d) => {
  if (!/^https?:/.test(d.url)) return;
  const tab = d.frameId === 0 ? { url: d.url } : await chrome.tabs.get(d.tabId).catch(() => null);
  if (!tab || !(await isActiveFor(tab.url))) return;
  const ov = overrideFor(d.tabId);
  if (ov?.scripts === true) return;
  injectDynamicScriptlets(d.tabId, d.frameId, d.url, ov?.scripts ? (c) => ov.scripts.includes(c) : null);
});

const pendingPopups = new Map(); // tabId -> { openerUrl, time }

chrome.webNavigation.onCreatedNavigationTarget.addListener(async (d) => {
  const opener = await chrome.tabs.get(d.sourceTabId).catch(() => null);
  if (!opener) return;
  pendingPopups.set(d.tabId, { openerUrl: opener.url, openerTabId: opener.id, time: Date.now() });
  setTimeout(() => pendingPopups.delete(d.tabId), 10000);
  checkPopup(d.tabId, d.url);
});

chrome.webNavigation.onBeforeNavigate.addListener((d) => {
  if (d.frameId === 0 && pendingPopups.has(d.tabId)) checkPopup(d.tabId, d.url);
});

async function checkPopup(tabId, url) {
  const p = pendingPopups.get(tabId);
  if (!p || !/^https?:/.test(url || '')) return;
  const s = await getSettings();
  if (!s.popupBlocking || !(await isActiveFor(p.openerUrl))) return;
  if (await matchPopup(url, hostnameOf(p.openerUrl), hostnameOf(url))) {
    pendingPopups.delete(tabId);
    chrome.tabs.remove(tabId).catch(() => {});
    bumpStat('popupsClosed');
    if (p.openerTabId !== undefined) recordBlockedPopup(p.openerTabId, { time: Date.now(), kind: 'tab', url: url.slice(0, 2000), how: 'closed pop-up tab (known ad network)', page: p.openerUrl });
  }
}

// ------------------------------------------------- context menu & shortcuts

function setupContextMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'os-pick', title: 'Block element…', contexts: ['all'] });
    chrome.contextMenus.create({ id: 'os-see-ad', title: 'I see an ad on this page', contexts: ['all'] });
    chrome.contextMenus.create({ id: 'os-broken', title: 'This site is broken', contexts: ['all'] });
    chrome.contextMenus.create({ id: 'os-toggle-site', title: 'Pause / resume OpenShield on this site', contexts: ['all'] });
  });
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab) return;
  if (info.menuItemId === 'os-pick') {
    chrome.tabs.sendMessage(tab.id, { type: 'picker:start', fromContextMenu: true }, { frameId: info.frameId || 0 }).catch(() => {});
  } else if (info.menuItemId === 'os-see-ad') {
    api.startAdFix({ tabId: tab.id }).catch(() => {});
  } else if (info.menuItemId === 'os-broken') {
    api.startSiteFix({ tabId: tab.id }).catch(() => {});
  } else if (info.menuItemId === 'os-toggle-site') {
    toggleSite(tab);
  }
});

async function toggleSite(tab) {
  const host = hostnameOf(tab.url);
  if (!host) return;
  const allowed = await api.isSiteAllowed({ host });
  await api.setSiteEnabled({ host, enabled: allowed });
  chrome.tabs.reload(tab.id);
}

chrome.commands.onCommand.addListener(async (cmd, tab) => {
  tab = tab || (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
  if (!tab) return;
  if (cmd === 'pick-element') chrome.tabs.sendMessage(tab.id, { type: 'picker:start' }).catch(() => {});
  if (cmd === 'toggle-site') toggleSite(tab);
  if (cmd === 'see-ad') api.startAdFix({ tabId: tab.id }).catch(() => {});
});
