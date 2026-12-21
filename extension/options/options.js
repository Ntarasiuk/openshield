import { confirm, toast } from '../vendor/ui-options.js';
import { explainFilter } from '../shared/filter-compiler.js';
import { EXAMPLES } from '../shared/intents.js';

const $ = (id) => document.getElementById(id);
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined) e.append(k.nodeType ? k : String(k));
  return e;
};
const fmt = (n) => Number(n || 0).toLocaleString();

async function rpc(method, params) {
  const r = await chrome.runtime.sendMessage({ type: 'rpc', method, params });
  if (!r) throw new Error('No response from OpenShield');
  if (r.error) throw new Error(r.error);
  return r.result;
}

const problem = (e) => toast.error(e.message || String(e));

/** A UI SDK button. An async `run` keeps it pending, so it can't be pressed twice. */
const btn = (label, run, attrs = {}) => {
  const w = el('ui-button', {}, el('button', attrs, label));
  w.addEventListener('action', (e) => {
    const done = run(e);
    if (done?.then) e.detail.waitUntil(done.catch(problem));
  });
  return w;
};
const quiet = (label, run, attrs) => btn(label, run, { 'data-variant': 'quiet', ...attrs });

/** One setting or list entry: what it is on the left, its switch on the right. */
const row = (title, notes, { checked, onchange, side = [], cls = '' }) => {
  const sw = el('ui-switch', {}, el('ui-switch-thumb'));
  sw.checked = checked;
  sw.addEventListener('checkedchange', (e) => onchange(e.detail.value, sw));
  return el('ui-field', { class: 'row ' + cls }, el('div', {}, el('ui-field-label', {}, title), notes), side, sw);
};

const onPress = (id, run) => $(id).closest('ui-button').addEventListener('action', (e) => {
  const done = run(e);
  if (done?.then) e.detail.waitUntil(done.catch(problem));
});
const onSwitch = (id, run) => $(id).addEventListener('checkedchange', (e) => { Promise.resolve(run(e.detail.value)).catch(problem); });

const emptyRow = (text) => el('li', { class: 'muted' }, text);

// ------------------------------------------------------------- routing

const views = {
  welcome: () => {}, lists: renderLists, fixes: renderFixes, filters: renderFilters, sites: renderSites, popups: renderPopups,
  youtube: renderYouTube, activity: renderActivity, agent: renderAgent, backup: renderBackup,
};

function route() {
  const [name, query] = (location.hash.slice(1) || 'lists').split('?');
  const v = views[name] ? name : 'lists';
  document.querySelectorAll('.view').forEach((s) => s.classList.toggle('active', s.id === v));
  document.querySelectorAll('nav a').forEach((a) => a.toggleAttribute('data-current', a.getAttribute('href') === '#' + v));
  document.querySelectorAll('nav a').forEach((a) => (a.hasAttribute('data-current') ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  document.title = `${document.querySelector(`#${v} h1`).textContent} · OpenShield`;
  views[v](new URLSearchParams(query || ''));
}
window.addEventListener('hashchange', route);

async function renderSide() {
  const s = await rpc('getStatus');
  const b = s.bridge;
  $('sideStatus').replaceChildren(
    el('span', {}, el('span', { class: 'dot ' + (s.enabled ? 'ok' : '') }), s.enabled ? 'Protection on' : 'Protection off'),
    el('span', {}, el('span', { class: 'dot ' + (b.state === 'connected' ? 'ok' : b.state === 'off' ? '' : 'warn') }), b.state === 'connected' ? 'Agent connected' : b.state === 'off' ? 'Agent off' : 'Agent not running'),
    el('span', { class: 'tally' }, `${fmt(s.stats.blocked)} blocked in total`),
  );
}

// ------------------------------------------------------------- lists

const CATEGORY = { builtin: 'Built-in', ads: 'Ads', privacy: 'Privacy', security: 'Security', annoyances: 'Annoyances' };

async function renderLists() {
  const { lists, subscriptions, error, autoUpdate } = await rpc('getLists');
  $('autoUpdate').checked = autoUpdate;
  const auto = lists.filter((l) => l.enabled && l.autoUpdates);
  if (auto.length) {
    const failed = auto.filter((l) => l.updateError).length;
    $('updateInfo').textContent = `Downloads fresh blocking and hiding rules in the background. Page scripts only change with an OpenShield update. All lists checked since ${new Date(Math.min(...auto.map((l) => l.checkedAt))).toLocaleString()}${failed ? `. ${failed} could not be updated (see below)` : ''}.`;
  }
  $('listError').hidden = !error;
  if (error) $('listError').textContent = `Chrome refused some lists (${error.failed.join(', ')}): ${error.message}. Turn off a large list to make room.`;
  const groups = {};
  for (const l of lists) (groups[l.category] = groups[l.category] || []).push(l);
  const out = [];
  for (const cat of Object.keys(CATEGORY)) {
    if (!groups[cat]) continue;
    out.push(el('h2', {}, CATEGORY[cat]), el('div', { class: 'rows' }, groups[cat].map((l) => {
      const detail = `${fmt(l.ruleCount)} network rules, ${fmt(l.cosmeticCount)} hiding rules, ${fmt(l.scriptletCount)} scripts` + (l.autoUpdates ? `\nUpdated ${new Date(l.updatedAt).toLocaleString()}` : '');
      return row(l.title, [
        el('ui-field-description', {}, l.description, l.homepage ? [' ', el('a', { href: l.homepage, target: '_blank', rel: 'noreferrer', 'aria-label': `About ${l.title}` }, 'About')] : null),
        l.failed ? el('p', { class: 'err' }, 'Chrome refused this list.') : null,
        l.updateError && l.enabled ? el('p', { class: 'err' }, `Update failed, so the previous version is still in use: ${l.updateError}`) : null,
      ], {
        checked: l.enabled, side: el('span', { class: 'count', title: detail }, `${fmt(l.filterCount)} filters`),
        onchange: async (on, sw) => {
          sw.readOnly = true;
          try { const x = await rpc('setListEnabled', { id: l.id, enabled: on }); if (x?.error) throw new Error(x.error); } catch (e) { problem(e); }
          await renderLists(); renderSide();
        },
      });
    })));
  }
  keepFocus($('listGroups'), () => $('listGroups').replaceChildren(...out));
  $('updateSubs').hidden = !subscriptions.length;
  $('subs').replaceChildren(...subscriptions.map((s) => row(s.title, [
    el('ui-field-description', {}, s.url),
    el('p', { class: s.error ? 'err' : 'muted' }, s.error ? `Download failed: ${s.error}` : `Updated ${s.updatedAt ? new Date(s.updatedAt).toLocaleString() : 'never'}`),
  ], {
    checked: s.enabled,
    side: [el('span', { class: 'count' }, `${fmt(s.lines)} filters`), quiet('Remove', async () => {
      if (!await confirm({ title: `Remove ${s.title}?`, description: 'Its filters stop working right away. You can subscribe again later.', confirmLabel: 'Remove list', cancelLabel: 'Keep it' })) return;
      await rpc('removeSubscription', { id: s.id });
      renderLists(); renderSide();
    }, { 'aria-label': `Remove ${s.title}` })],
    onchange: async (on) => { await rpc('setListEnabled', { id: s.id, enabled: on }).catch(problem); renderSide(); },
  })));
}

/** Rebuilding a list of switches would drop keyboard focus to the top of the page. */
function keepFocus(box, rebuild) {
  const at = [...box.querySelectorAll('ui-switch')].indexOf(document.activeElement);
  rebuild();
  // New elements become focusable a tick after they connect.
  if (at >= 0) setTimeout(() => box.querySelectorAll('ui-switch')[at]?.focus());
}

$('subForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const b = e.submitter.closest('ui-button');
  b.disabled = true;
  try {
    const s = await rpc('addSubscription', { url: $('subUrl').value.trim() });
    if (s.error) toast.error('Subscribed, but the download failed: ' + s.error);
    else toast.success(`Subscribed to ${s.title}`);
    $('subUrl').value = '';
  } catch (err) { problem(err); }
  b.disabled = false;
  renderLists(); renderSide();
});
onSwitch('autoUpdate', (on) => rpc('setSettings', { settings: { autoUpdate: on } }));
onPress('updateLists', async () => {
  const r = await rpc('updateLists');
  if (r.failed.length) toast.error(`${r.failed.length} list${r.failed.length === 1 ? '' : 's'} could not be updated. The previous version stays in use.`);
  else toast.success(r.updated.length ? `Updated ${r.updated.length} list${r.updated.length === 1 ? '' : 's'}` : 'All lists are already up to date');
  await renderLists();
});
onPress('updateSubs', async () => { await rpc('updateSubscriptions'); await renderLists(); toast.success('Subscriptions updated'); });

// ------------------------------------------------------------- my filters

let savedFilters = '';
async function renderFilters() {
  const r = await rpc('getUserFilters');
  savedFilters = r.text;
  $('userFilters').value = r.text;
  validate();
  showRuleErrors(r.ruleErrors);
  if (!$('cheatTable').childElementCount) {
    const h = await rpc('help');
    $('cheatTable').replaceChildren(...Object.entries(h.filterSyntax).map(([k, v]) => el('tr', {}, el('td', {}, k), el('td', {}, v))));
  }
}

function validate() {
  const lines = $('userFilters').value.split('\n');
  const problems = [];
  let count = 0;
  const gutter = lines.map((line, i) => {
    const t = line.trim();
    if (!t || t.startsWith('!')) return String(i + 1);
    count++;
    const ex = explainFilter(t);
    if (!ex.ok) { problems.push({ line: i + 1, text: t, msg: ex.message }); return `<span class="bad" title="${ex.message.replace(/"/g, '&quot;')}">✕ ${i + 1}</span>`; }
    return String(i + 1);
  });
  $('gutter').innerHTML = gutter.join('\n');
  $('filterSummary').textContent = `${count} filter${count === 1 ? '' : 's'}` + (problems.length ? ` · ${problems.length} can’t be used` : '') +
    ($('userFilters').value !== savedFilters ? ' · unsaved changes' : '');
  $('filterProblems').replaceChildren(...problems.slice(0, 50).map((p) =>
    el('div', { class: 'problem' }, `Line ${p.line}: ${p.msg} `, el('span', {}, p.text))));
}

function showRuleErrors(errs) {
  if (!errs || !errs.length) return;
  $('filterProblems').append(...errs.map((e) => el('div', { class: 'problem' }, 'Chrome rejected a rule: ' + e.message)));
}

$('userFilters').addEventListener('input', validate);
$('userFilters').addEventListener('scroll', () => { $('gutter').scrollTop = $('userFilters').scrollTop; });
$('userFilters').addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); $('saveFilters').click(); }
});
onPress('saveFilters', async () => {
  const r = await rpc('setUserFilters', { text: $('userFilters').value });
  savedFilters = r.text;
  validate();
  showRuleErrors(r.ruleErrors);
  toast.success('Filters saved');
  renderSide();
});
onPress('revertFilters', () => { $('userFilters').value = savedFilters; validate(); });
$('testForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const ex = explainFilter($('testInput').value.trim());
  $('testResult').textContent = (ex.ok ? '✓ ' : '✕ ') + ex.message;
  $('testResult').className = ex.ok ? '' : 'err';
});

// ------------------------------------------------------------- sites

async function renderSites() {
  const list = await rpc('getAllowlist');
  $('siteList').replaceChildren(...(list.length ? list.map((h) => el('li', {}, h,
    quiet('Resume blocking', async () => { await rpc('unallowSite', { host: h }); renderSites(); }, { 'aria-label': `Resume blocking on ${h}` })))
    : [emptyRow('No paused sites. OpenShield works everywhere.')]));
}
$('siteForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await rpc('allowSite', { host: $('siteInput').value }); $('siteInput').value = ''; } catch (err) { problem(err); }
  renderSites();
});

// ------------------------------------------------------------- pop-ups

async function renderPopups() {
  const p = await rpc('getPopupProtection');
  document.querySelectorAll('[data-pp]').forEach((i) => {
    i.checked = !!p[i.dataset.pp];
  });
  $('popupSiteList').replaceChildren(...(p.allowedSites.length ? p.allowedSites.map((h) => el('li', {}, h,
    quiet('Block pop-ups again', async () => { await rpc('disallowPopupsOn', { host: h }); renderPopups(); }, { 'aria-label': `Block pop-ups again on ${h}` })))
    : [emptyRow('No sites. Pop-up protection applies everywhere.')]));
}
document.querySelectorAll('[data-pp]').forEach((i) => i.addEventListener('checkedchange', (e) => rpc('setPopupProtection', { [i.dataset.pp]: e.detail.value }).catch(problem)));
$('popupSiteForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await rpc('allowPopupsOn', { host: $('popupSiteInput').value }); $('popupSiteInput').value = ''; } catch (err) { problem(err); }
  renderPopups();
});

// ------------------------------------------------------------- youtube

async function renderYouTube() {
  const cfg = await rpc('getYouTubeConfig');
  document.querySelectorAll('[data-yt]').forEach((i) => {
    i.checked = !!cfg[i.dataset.yt];
  });
  $('ytKeys').value = cfg.extraPruneKeys.join('\n');
  $('ytRenderers').value = cfg.extraAdRenderers.join('\n');
}
document.querySelectorAll('[data-yt]').forEach((i) => i.addEventListener('checkedchange', (e) => rpc('setYouTubeConfig', { [i.dataset.yt]: e.detail.value }).catch(problem)));
onPress('saveYt', async () => {
  const split = (v) => v.split(/[\s,]+/).filter(Boolean);
  await rpc('setYouTubeConfig', { extraPruneKeys: split($('ytKeys').value), extraAdRenderers: split($('ytRenderers').value) });
  await renderYouTube();
  toast.success('Saved');
});

// ------------------------------------------------------------- activity

async function renderActivity(params) {
  const tabs = (await rpc('listTabs')).filter((t) => /^https?:/.test(t.url || ''));
  const want = Number(params && params.get('tab')) || Number($('actTab').value) || (tabs.find((t) => t.active) || tabs[0] || {}).id;
  const choices = tabs.map((t) => ({ value: String(t.id), label: `${t.title || t.url}`.slice(0, 70) }));
  if (JSON.stringify(choices) !== JSON.stringify($('actTab').items)) {
    $('actTab').items = choices;
    $('actTab').querySelector('ui-select-content').replaceChildren(...choices.map((c) => el('ui-select-item', { value: c.value }, c.label, el('ui-select-item-indicator'))));
  }
  $('actTab').value = want ? String(want) : null;
  if (!tabs.length) { $('actSummary').textContent = 'No web pages open.'; $('actBody').replaceChildren(); return; }
  const log = await rpc('getNetworkLog', {
    tabId: want, limit: 500, onlyBlocked: $('actBlocked').checked,
    onlyThirdParty: $('act3p').checked, search: $('actSearch').value,
  });
  $('actSummary').textContent = `${fmt(log.total)} requests recorded, ${fmt(log.blocked)} blocked, ${fmt(log.replaced)} replaced. Showing ${fmt(log.entries.length)}.`
    + (log.partial ? ' Older requests on this page are counted but no longer listed. Reload the page for the full list.' : '');
  $('actBody').replaceChildren(...log.entries.slice().reverse().map((e) => el('tr', { class: e.blocked ? 'blocked' : '' },
    el('td', { title: String(e.status) }, e.blocked ? (e.status === 'redirected' ? 'replaced' : 'blocked') : /^\d+$/.test(e.status) ? String(e.status) : /ERR/.test(e.status) ? 'failed' : String(e.status)),
    el('td', {}, e.type + (e.thirdParty ? ' · 3p' : '')),
    el('td', { class: 'url', title: e.url }, e.url),
    el('td', {}, e.blocked ? '' : quiet('Block', async () => {
      const f = `||${e.host}^`;
      const r = await rpc('addFilters', { filters: [f], comment: 'From page activity' });
      if (!r.added) { toast(r.results[0].reason); return; }
      toast.success(`Blocked ${e.host} on all sites`, { description: 'Saved to My filters. Reload the page to apply.', action: { label: 'Undo', onAction: () => rpc('removeFilters', { filters: [f] }).then(() => toast('Unblocked'), problem) } });
    }, { 'aria-label': `Block ${e.host}` })))));
}
$('actTab').addEventListener('valuechange', (e) => renderActivity(new URLSearchParams({ tab: e.detail.value })));
for (const id of ['actBlocked', 'act3p']) $(id).addEventListener('checkedchange', () => queueMicrotask(renderActivity));
$('actSearch').addEventListener('input', () => renderActivity());
onPress('actRefresh', () => renderActivity());

// ------------------------------------------------------------- agent

/** Paths of this copy, written by `npm run build`. Store installs don't have the file. */
const installInfo = () => new Promise((res) => {
  chrome.runtime.getPackageDirectoryEntry((dir) => dir.getFile('install-info.json', {}, () => fetch('../install-info.json').then((r) => r.json()).then(res, () => res(null)), () => res(null)));
});

async function renderAgent() {
  const waiting = await rpc('getRequests', {});
  $('requestList').replaceChildren(...(waiting.length ? waiting.map((r) => el('li', {}, el('span', {}, r.text, r.page ? el('small', { class: 'muted' }, ` ${r.page}`) : null),
    quiet('Dismiss', async () => { await rpc('finishRequest', { id: r.id, note: 'dismissed' }); renderAgent(); }, { 'aria-label': `Dismiss ${r.text}` }))) : [emptyRow('Nothing waiting.')]));
  const s = await rpc('getSettings');
  const st = await rpc('getStatus');
  $('bridgeEnabled').checked = s.bridge.enabled;
  $('bridgeWrite').checked = s.bridge.allowWrite;
  $('bridgeUrl').value = s.bridge.url;
  const b = st.bridge;
  const label = { off: 'Agent connections are off.', connecting: 'Connecting…', connected: 'Your agent is connected.', error: 'Your agent isn’t running. Start it, or run npm run hub.' }[b.state];
  $('bridgeStatus').replaceChildren(el('span', { class: 'dot ' + (b.state === 'connected' ? 'ok' : b.state === 'off' ? '' : 'warn') }), label);
  const info = await installInfo();
  const root = (info && info.root) || (b.hub && b.hub.root) || '';
  const node = (info && info.node) || 'node';
  const server = root ? `${root}/agent/mcp-server.mjs` : '/full/path/to/openshield/agent/mcp-server.mjs';
  $('installRoot').textContent = root ? `cd "${root}" && npm install` : 'cd /full/path/to/openshield && npm install';
  $('mcpCmd').textContent = `claude mcp add --scope user openshield -- "${node}" "${server}"`;
  $('mcpJson').textContent = JSON.stringify({ mcpServers: { openshield: { command: node, args: [server] } } }, null, 2);
  const log = await rpc('getAgentLog');
  $('agentLog').replaceChildren(...(log.length ? log.slice().reverse().map((e) => el('tr', {},
    el('td', {}, new Date(e.time).toLocaleTimeString()), el('td', {}, (e.ok ? '' : '✕ ') + e.method), el('td', {}, e.params)))
    : [el('tr', {}, el('td', { colspan: 3, class: 'muted' }, 'No agent changes yet.'))]));
}
onSwitch('bridgeEnabled', async (on) => {
  if (on && !await confirm({ title: 'Let agents on this computer see your browsing?', description: 'A connected agent can read the text, addresses, requests and screenshots of the pages you have open, including pages you are signed in to. If it uses an online AI service, it may send them there. You can turn this off at any time.', confirmLabel: 'Allow', cancelLabel: 'Don’t allow' })) { $('bridgeEnabled').checked = false; return; }
  await rpc('setSettings', { settings: { bridge: { enabled: on } } });
  setTimeout(renderAgent, 800); renderSide();
});
onSwitch('bridgeWrite', (on) => rpc('setSettings', { settings: { bridge: { allowWrite: on } } }));
$('bridgeForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const url = $('bridgeUrl').value.trim();
  if (!/^ws:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(url)) { toast.error('Use an address on this computer, starting with ws://127.0.0.1 or ws://localhost.'); return; }
  await rpc('setSettings', { settings: { bridge: { url } } });
  setTimeout(renderAgent, 800);
});

// ------------------------------------------------------------- fixes

const KIND_LABEL = { ad: 'Ad', site: 'Broken site', rule: 'Your rule' };

async function renderFixes() {
  const [fixes, det, com] = await Promise.all([rpc('getFixes', {}), rpc('getDetection'), rpc('getCommunity')]);
  $('sayExamples').replaceChildren(...EXAMPLES.map((x) => quiet(x, () => { $('sayInput').value = x; $('sayInput').focus(); })));
  $('fixList').replaceChildren(...(fixes.length ? fixes.map((f) => fixRow(f, com)) : [el('p', { class: 'empty muted' }, 'Nothing yet. Use “I see an ad” or “This site is broken” from the shield, or say what to hide above.')]));
  $('autoDetect').checked = det.enabled;
  $('detectOff').replaceChildren(...det.offSites.map((h) => el('li', {}, `Off on ${h}`, quiet('Turn back on', async () => { await rpc('setDetection', { host: h, on: true }); renderFixes(); }, { 'aria-label': `Turn detection back on for ${h}` }))));
  if (document.activeElement !== $('shareUrl')) $('shareUrl').value = com.url;
  if (document.activeElement !== $('shareKey')) $('shareKey').value = com.publicKey;
  $('shareSave').textContent = com.enabled ? 'Turn off' : 'Turn on';
  $('shareCheck').closest('ui-button').hidden = !com.enabled;
  $('shareCheck').hidden = !com.enabled;
  $('shareMsg').textContent = !com.enabled ? 'Off.' : com.error ? com.error : `On. ${fmt(com.count)} shared fix${com.count === 1 ? '' : 'es'} in use.`;
}

function fixRow(f, com) {
  const detail = [...f.filters, ...(f.removed || []).map((x) => `removed: ${x}`)];
  const share = f.kind !== 'rule' && !f.undone && com.enabled && !f.shared && f.filters.length && !f.removed?.length && !Object.keys(f.extra || {}).length;
  return el('div', { class: 'row fix' + (f.undone ? ' undone' : '') },
    el('div', {},
      el('b', {}, f.title),
      el('p', { class: 'muted' }, [KIND_LABEL[f.kind], f.host || 'every site', new Date(f.time).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }), f.shared && 'shared', f.undone && 'undone'].filter(Boolean).join(', ')),
      f.symptoms?.length ? el('p', { class: 'muted' }, `Problem: ${f.symptoms.join(', ')}`) : null,
      f.checks?.length ? el('p', { class: 'muted' }, `Checked: ${f.checks.join(', ')}`) : null,
      (f.notes || []).map((n) => el('p', { class: 'muted' }, n)),
      detail.length ? rules(detail.length === 1 ? 'Show the rule' : `Show the ${detail.length} rules`, detail) : null),
    share ? quiet('Share…', () => shareOne(f), { 'aria-label': `Share ${f.title}` }) : null,
    btn(f.undone ? 'Turn on' : 'Undo', async () => { await rpc(f.undone ? 'redoFix' : 'undoFix', { id: f.id }); await renderFixes(); }, { 'aria-label': `${f.undone ? 'Turn on' : 'Undo'}: ${f.title}` }));
}

const rules = (label, lines) => el('ui-collapsible', {}, el('ui-collapsible-trigger', {}, el('button', {}, label)), el('ui-collapsible-panel', { hidden: true }, el('pre', {}, lines.join('\n'))));

async function shareOne(f) {
  try {
    const what = await rpc('previewShare', { id: f.id });
    if (!await confirm({ title: `Share this with ${new URL($('shareUrl').value).host}?`, description: `It sends the site name ${what.host} and ${what.filters.length === 1 ? 'this rule' : 'these rules'}: ${what.filters.join('  ')}. Nothing else is sent.`, confirmLabel: 'Send', cancelLabel: 'Don’t send' })) return;
    const r = await rpc('shareFix', { id: f.id });
    await renderFixes();
    $('shareMsg').textContent = r.state === 'published' ? 'Shared. It’s live for everyone.' : r.review ? 'Sent. A person checks fixes that let requests through.' : `Sent. It goes live once ${r.needed} people confirm it (${r.confirmations} so far).`;
  } catch (e) { problem(e); }
}

$('sayForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('sayInput').value;
  const out = $('sayResult');
  out.hidden = false;
  try {
    const r = await rpc('describeRule', { text });
    if (!r.ok) {
      out.replaceChildren(el('p', {}, r.reason), r.canAskAgent ? el('div', { class: 'answers' }, btn('Ask my agent', async () => { await rpc('askAgent', { text }); out.textContent = 'Added to your agent’s list.'; })) : '');
      return;
    }
    out.replaceChildren(el('b', {}, r.title), r.filters ? rules('Show the rules it adds', r.filters) : '',
      el('div', { class: 'answers' },
        btn('Apply', async () => { await rpc('applyRule', { text }); out.textContent = 'Done. It’s in the history below.'; $('sayInput').value = ''; renderFixes(); }, { 'data-variant': 'solid' }),
        btn('Cancel', () => { out.hidden = true; $('sayInput').focus(); })));
  } catch (x) { out.textContent = x.message; }
});
onSwitch('autoDetect', (on) => rpc('setDetection', { enabled: on }));
$('shareForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const on = $('shareSave').textContent === 'Turn on';
  try { await rpc('setCommunity', { enabled: on, url: $('shareUrl').value.trim(), publicKey: $('shareKey').value }); await renderFixes(); } catch (x) { $('shareMsg').textContent = x.message; }
});
onPress('shareCheck', async () => { await rpc('syncCommunity'); await renderFixes(); });

// ------------------------------------------------------------- backup

async function renderBackup() {
  const s = await rpc('getSettings');
  $('logRequests').checked = s.logRequests;
}
onSwitch('logRequests', (on) => rpc('setSettings', { settings: { logRequests: on } }));
onPress('resetStats', async () => {
  if (!await confirm({ title: 'Set all counters back to zero?', description: 'Your filters and settings stay as they are.', confirmLabel: 'Reset to zero', cancelLabel: 'Keep them' })) return;
  await rpc('resetStats');
  renderSide();
});
onPress('exportBtn', async () => {
  const data = await rpc('exportSettings');
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  el('a', { href: url, download: `openshield-backup-${new Date().toISOString().slice(0, 10)}.json` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
});
$('importFile').addEventListener('valuechange', async (e) => {
  const f = e.detail.value[0];
  if (!f) return;
  try {
    await rpc('importSettings', { data: await f.text() });
    toast.success('Backup restored');
  } catch (err) {
    problem(err);
  }
  $('importFile').value = [];
  renderSide();
});

// ------------------------------------------------------------- boot

if (!location.hash) location.hash = '#lists';
route();
renderSide();
setInterval(renderSide, 5000);
