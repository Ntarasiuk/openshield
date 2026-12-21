import '../vendor/ui-popup.js';

const $ = (id) => document.getElementById(id);

async function rpc(method, params) {
  const r = await chrome.runtime.sendMessage({ type: 'rpc', method, params });
  if (!r) throw new Error('No response from OpenShield');
  if (r.error) throw new Error(r.error);
  return r.result;
}

const fmt = (n) => Number(n || 0).toLocaleString();
let tab = null;
let host = '';

async function render() {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const status = await rpc('getStatus');
  const web = tab && /^https?:/.test(tab.url || '');
  host = web ? new URL(tab.url).hostname : '';

  const cls = document.body.classList;
  $('global').checked = status.enabled;
  $('globalState').textContent = status.enabled ? 'on' : 'off';
  $('totalCount').textContent = fmt(status.stats.blocked);
  cls.toggle('off', !status.enabled);
  cls.toggle('unsupported', !web);
  $('host').textContent = web ? host.replace(/^www\./, '') : 'Nothing to block here';

  if (web) {
    const allowed = await rpc('isSiteAllowed', { host });
    const working = status.enabled && !allowed;
    $('siteToggle').checked = working;
    $('siteToggle').disabled = !status.enabled;
    cls.toggle('paused', status.enabled && allowed);
    for (const id of ['seeAdBtn', 'brokenBtn']) $(id).disabled = !working;
    $('siteState').textContent = !status.enabled ? 'Off on all sites' : allowed ? 'Paused on this site' : 'Protected';
    const [active, pops, det] = await Promise.all([
      rpc('getActiveTab', { tabId: tab.id }).catch(() => null),
      rpc('getBlockedPopups', { tabId: tab.id }).catch(() => null),
      rpc('getDetected', { tabId: tab.id }).catch(() => null),
    ]);
    const n = active ? active.blocked : 0;
    const stood = active ? active.replaced : 0;
    const p = pops ? pops.blocked.length : 0;
    $('siteHint').textContent = !status.enabled ? 'Turn OpenShield on below to block ads again.'
      : allowed ? 'Ads are allowed here.'
      : (n ? `${fmt(n)} request${n === 1 ? '' : 's'} blocked on this page` : stood ? 'On this page' : 'Nothing blocked on this page yet')
        + (stood ? `${n ? ',' : ''} ${fmt(stood)} ad script${stood === 1 ? '' : 's'} replaced with a harmless stand-in` : '')
        + (p ? `, and ${fmt(p)} pop-up${p === 1 ? '' : 's'} stopped.` : '.');
    $('foundRow').hidden = !(working && det && det.total);
    if (det) { $('foundText').textContent = `${fmt(det.total)} more hidden by ad detection.`; $('foundText').title = det.items.join('\n'); }
  } else {
    $('siteHint').textContent = 'Chrome doesn’t let extensions change its own pages or the Web Store.';
  }

  if (/(^|\.)youtube\.com$/.test(host) && status.enabled) {
    rpc('getYouTubeStatus', { tabId: tab.id }).then((s) => {
      const parts = [];
      if (s.pruned) parts.push(`${fmt(s.pruned)} video ad${s.pruned === 1 ? '' : 's'} removed`);
      if (s.skipped) parts.push(`${fmt(s.skipped)} skipped`);
      $('ytStats').hidden = !parts.length;
      $('ytStats').textContent = `YouTube: ${parts.join(', ')}.`;
    }).catch(() => {});
  }

  const b = status.bridge;
  const agent = $('agent');
  const dot = agent.querySelector('.dot');
  dot.className = 'dot ' + (b.state === 'connected' ? 'ok' : b.state === 'off' ? '' : 'warn');
  agent.lastElementChild.textContent = b.state === 'connected' ? 'Agent connected' : b.state === 'off' ? 'Agent off' : 'Agent not running';
  agent.title = b.lastError || '';
}

$('global').addEventListener('checkedchange', async (e) => {
  await rpc('setEnabled', { enabled: e.detail.value });
  $('reloadRow').hidden = false;
  render();
});

$('siteToggle').addEventListener('checkedchange', async (e) => {
  await rpc('setSiteEnabled', { host, enabled: e.detail.value });
  $('reloadRow').hidden = false;
  render();
});

$('reload').addEventListener('click', () => { chrome.tabs.reload(tab.id); window.close(); });

$('pick').addEventListener('click', async () => {
  try {
    await rpc('startPicker', { tabId: tab.id });
    window.close();
  } catch (e) {
    $('siteHint').textContent = e.message;
  }
});

// ---- fixes
const fail = (e) => { $('sayResult').hidden = false; $('sayResult').replaceChildren(line(e.message || String(e))); };
const line = (t) => { const s = document.createElement('p'); s.textContent = t; return s; };
const button = (label, run, variant) => {
  const w = document.createElement('ui-button');
  const b = document.createElement('button');
  if (variant) b.dataset.variant = variant;
  b.textContent = label;
  b.addEventListener('click', run);
  w.append(b);
  return w;
};

$('seeAd').addEventListener('click', () => {
  // The work and its result show up on the page itself, so get out of the way.
  rpc('startAdFix', { tabId: tab.id }).catch(fail);
  setTimeout(() => { if ($('sayResult').hidden) window.close(); }, 600);
});
const askBroken = (open) => { $('brokenConfirm').hidden = !open; $('broken').setAttribute('aria-expanded', open); $(open ? 'brokenGo' : 'broken').focus(); };
$('broken').addEventListener('click', () => askBroken($('brokenConfirm').hidden));
$('brokenNo').addEventListener('click', () => askBroken(false));
$('brokenGo').addEventListener('click', async () => {
  try { await rpc('startSiteFix', { tabId: tab.id }); window.close(); } catch (e) { askBroken(false); fail(e); }
});
$('foundUndo').addEventListener('click', async () => {
  try { await rpc('rejectDetected', { tabId: tab.id }); $('foundText').textContent = 'Shown again. Detection is off on this site.'; $('foundUndo').hidden = true; } catch (e) { fail(e); }
});
$('sayForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('say').value.trim();
  const box = $('sayResult');
  try {
    const r = await rpc('describeRule', { text, tabId: tab.id });
    box.hidden = false;
    if (!r.ok) {
      box.replaceChildren(line(r.reason));
      if (r.canAskAgent) box.append(button('Ask my agent', async () => { await rpc('askAgent', { text, tabId: tab.id }); box.replaceChildren(line('Added to your agent’s list. Tell it to check OpenShield requests.')); }));
      return;
    }
    box.replaceChildren(line(r.title + (r.sample ? ` (starts “${r.sample.slice(0, 50)}”)` : '')), button('Apply', async () => {
      try {
        const done = await rpc('applyRule', { text, tabId: tab.id });
        box.replaceChildren(line(done.hiddenNow ? `Done. ${done.hiddenNow} hidden on this page.` : done.reloadNeeded ? 'Done. Reload the page to see it.' : 'Done.'),
          button('Undo', async () => { await rpc('undoFix', { id: done.fix.id, tabId: tab.id }); box.replaceChildren(line('Undone.')); }));
        $('say').value = '';
      } catch (err) { fail(err); }
    }, 'solid'), button('Cancel', () => { box.hidden = true; }));
  } catch (err) { fail(err); }
});

const openOptions = (hash) => {
  chrome.tabs.create({ url: chrome.runtime.getURL('options/options.html') + hash });
  window.close();
};
$('activity').addEventListener('click', () => openOptions(`#activity?tab=${tab.id}`));
$('fixes').addEventListener('click', (e) => { e.preventDefault(); openOptions('#fixes'); });
$('filters').addEventListener('click', (e) => { e.preventDefault(); openOptions('#filters'); });
$('settings').addEventListener('click', (e) => { e.preventDefault(); openOptions('#lists'); });
$('agent').addEventListener('click', (e) => { e.preventDefault(); openOptions('#agent'); });

render().catch((e) => { $('siteHint').textContent = e.message; });
