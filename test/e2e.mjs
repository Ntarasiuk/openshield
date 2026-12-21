// End-to-end test: launches Chrome for Testing with the extension loaded,
// drives it through the agent hub exactly like an MCP agent would, and checks
// that network, cosmetic, procedural and scriptlet filtering all work.
//
//   npm run test:e2e        all parts; SKIP_NET=1 leaves out the ones that need internet
//                           (needs Chrome for Testing: npx @puppeteer/browsers install chrome@stable)

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { launch } from './chrome.mjs';
import { Hub } from '../agent/hub.mjs';
import { fixesPage } from './fixes-pages.mjs';
import { testUI } from './ui.mjs';
import { createStore, createServer } from '../server/fixes-server.mjs';
import { parseFilter, networkToDNR } from '../extension/shared/filter-compiler.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT = path.join(ROOT, 'extension');

// Independent parts, each with its own Chrome and hub. `node test/e2e.mjs` runs
// them side by side; `node test/e2e.mjs core` runs one.
const PARTS = ['core', 'ads', 'broken', 'broken2', 'plain', 'ui', 'updates', 'live', 'youtube']; // live + youtube need internet
const PART = process.argv[2];
const HUB_PORT = Number(process.env.HUB_PORT) || 47990 + PARTS.indexOf(PART);


const PAGE = `<!doctype html><html><head><title>test</title>
<script>window.adsEnabled = true; window.addEventListener('load', () => { document.body.dataset.ads = String(window.adsEnabled); });</script>
<script src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js"></script>
</head><body>
<h1>OpenShield test page</h1>
<p id="content">Real content stays visible.</p>
<div class="ad-accordion" id="generic">generic ad (EasyList ##.ad-accordion)</div>
<div class="site-ad" id="site">site-specific ad</div>
<div class="promo-card" id="proc1">Sponsored: buy stuff</div>
<div class="promo-card" id="proc2">Normal card</div>
<img id="img" src="/ads/banner.gif" width="300" height="250">
<div id="late"></div>
<script>setTimeout(() => { document.getElementById('late').innerHTML = '<div class="ad-accordion" id="late-ad">late ad</div>'; }, 300);</script>
</body></html>`;

// A page that behaves like a typical click-hijacking ad site.
const POPUP_PAGE = `<!doctype html><html><head><title>popups</title></head><body style="margin:0;font:16px sans-serif">
<button id="under" style="position:absolute;left:40px;top:40px;width:200px;height:60px" onclick="window.underClicks=(window.underClicks||0)+1">real button</button>
<p id="plain" style="position:absolute;left:40px;top:160px;width:400px;height:40px;margin:0">plain text — clicking here triggers the ad script</p>
<button id="signin" style="position:absolute;left:40px;top:240px;width:200px;height:40px">Sign in with X</button>
<a id="overlay" href="https://ads.overlay-network.example/land" target="_blank" style="position:fixed;inset:0;z-index:99999"></a>
<script>
  window.opens = [];
  document.addEventListener('click', (e) => {
    if (e.target.id === 'plain') { const w = window.open('https://ads.popnetwork.example/landing?id=1'); window.opens.push(['plain', Object.prototype.toString.call(w)]); }
  });
  document.getElementById('signin').addEventListener('click', () => { const w = window.open('https://accounts.example.org/login', 'signin', 'width=400,height=500'); window.opens.push(['signin', !!w]); });
  window.scriptedPop = () => { const a = document.createElement('a'); a.href = 'https://pop.scripted.example/'; a.target = '_blank'; a.click(); };
</script></body></html>`;

const results = [];
function check(name, ok, info = '') {
  results.push({ name, ok });
  console.log(`${ok ? '✓' : '✗'} ${name}${info ? '  — ' + info : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Call the API the way OpenShield's own pages do, as the user rather than an agent. */
async function asUser(browser, extId, method, params) {
  const p = await browser.newPage();
  try {
    await p.goto(`chrome-extension://${extId}/options/options.html#sites`);
    return await p.evaluate(async (m, x) => { const r = await chrome.runtime.sendMessage({ type: 'rpc', method: m, params: x }); if (r.error) throw new Error(r.error); return r.result; }, method, params);
  } finally { await p.close(); }
}

async function main() {
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/popup')) { res.writeHead(200, { 'content-type': 'text/html' }); res.end(POPUP_PAGE); return; }
    const fx = fixesPage(req.url, `http://cdn.localhost:${server.address().port}`);
    if (fx) { res.writeHead(200, { 'content-type': fx.type }); res.end(fx.body); return; }
    if (/^\/(ads\/|upd\/new)/.test(req.url)) { res.writeHead(200, { 'content-type': 'image/gif' }); res.end(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')); return; }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(PAGE);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  const hub = new Hub({ port: HUB_PORT });
  await hub.start();

  const { browser, extId } = await launch({ extension: EXT });
  console.log('loaded extension', extId);

  try {
    const swTarget = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('background.js'), { timeout: 20000 });
    const sw = await swTarget.worker();
    check('service worker started', !!sw);

    // Close the welcome tab, enable the agent bridge on our test hub port.
    await sleep(1500);
    await sw.evaluate(async (port) => {
      const { settings = {} } = await chrome.storage.local.get('settings');
      settings.bridge = { enabled: true, url: `ws://127.0.0.1:${port}/extension`, allowWrite: true };
      await chrome.storage.local.set({ settings });
    }, HUB_PORT);
    await hub.waitForExtension(15000);
    check('extension connected to agent hub', hub.extensionConnected());

    const status = await hub.call('getStatus');
    check('static rulesets enabled', status.lists.enabled >= 5 && !status.errors.rulesets, `${status.lists.enabled} lists, ${status.staticRules} static rules, ${status.availableStaticRules} still available`);
    check('cosmetic engine loaded', status.cosmetic.generic > 10000, JSON.stringify(status.cosmetic));
    if (status.errors.contentScripts.length) console.log('  content script errors:', status.errors.contentScripts);
    check('no content-script registration errors', status.errors.contentScripts.length === 0);

    const enabled = await sw.evaluate(() => chrome.declarativeNetRequest.getEnabledRulesets());
    check('DNR rulesets active in Chrome', enabled.length >= 5, enabled.join(','));

    if (['ads', 'broken', 'broken2', 'plain'].includes(PART)) await testFixes(browser, hub, sw, extId, base);
    if (PART === 'core') {
    const manifest = await sw.evaluate(() => chrome.runtime.getManifest());
    check('only the needed permissions', !manifest.permissions.some((p) => ['tabs', 'declarativeNetRequestFeedback'].includes(p)), manifest.permissions.join());
    // An agent adds blocking and hiding rules; scriptlets need the user.
    const refused = await hub.call('addFilters', { filters: ['127.0.0.1##+js(set-constant, adsEnabled, false)'] }).then(() => null, (e) => e.message);
    check('agents cannot add scriptlets', /Agents can't add scriptlets/.test(refused), refused);
    const viaBackup = await hub.call('importSettings', { data: { format: 'openshield-backup-1', fixes: [{ id: 'x', undone: 1, filters: ['127.0.0.1##+js(aopr, x)'] }] } }).then(() => null, (e) => e.message);
    check('nor slip one in through a backup', /Agents can't add scriptlets/.test(viaBackup), viaBackup);
    const far = await hub.call('setSettings', { settings: { bridge: { url: 'ws://hub.example.com/extension' } } }).then(() => null, (e) => e.message);
    check('the hub address must be on this computer', /on this computer/.test(far), far);
    const ok = await hub.call('addFilters', { filters: ['127.0.0.1##.agent-made'], comment: 'e2e agent' });
    check('agents can add hiding rules', ok.added === 1);

    const add = await asUser(browser, extId, 'addFilters', {
      filters: ['127.0.0.1##.site-ad', '127.0.0.1##div.promo-card:has-text(Sponsored)', '/ads/banner.gif', '127.0.0.1##+js(set-constant, adsEnabled, false)', 'garbage##+js(not-a-scriptlet)'],
      comment: 'e2e test',
    });
    check('addFilters accepted valid filters', add.added === 4, JSON.stringify(add.results.map((r) => r.added)));
    check('addFilters rejected invalid filter', add.results[4].added === false, add.results[4].reason);

    const page = await browser.newPage();
    await page.goto(base + '/', { waitUntil: 'load' });
    await sleep(1200);

    const vis = await page.evaluate(() => {
      const v = (id) => { const e = document.getElementById(id); return e ? getComputedStyle(e).display !== 'none' : null; };
      const img = document.getElementById('img');
      return {
        content: v('content'), generic: v('generic'), site: v('site'), proc1: v('proc1'), proc2: v('proc2'), late: v('late-ad'),
        imgLoaded: img.complete && img.naturalWidth > 0, ads: document.body.dataset.ads, adsbygoogle: window.adsbygoogle === undefined ? 'blocked' : window.adsbygoogle.loaded === true && document.querySelector('script[src*="adsbygoogle"]') ? 'neutered' : 'real',
      };
    });
    check('real content still visible', vis.content === true);
    check('generic cosmetic filter (EasyList) hides element', vis.generic === false);
    check('generic filter applies to late-inserted element', vis.late === false);
    check('site cosmetic filter hides element', vis.site === false);
    check('procedural :has-text hides matching element', vis.proc1 === false);
    check('procedural leaves non-matching element', vis.proc2 === true);
    check('network filter blocks image', vis.imgLoaded === false);
    check('scriptlet set-constant applied', vis.ads === 'false', `adsEnabled=${vis.ads}`);
    check('third-party ad script blocked or neutered (adsbygoogle)', vis.adsbygoogle !== 'real', vis.adsbygoogle);

    const tabs = await hub.call('listTabs');
    const tab = tabs.find((t) => t.url.startsWith(base));
    const log = await hub.call('getNetworkLog', { tabId: tab.id, onlyBlocked: true });
    check('network log records blocked requests', log.entries.length >= 2, log.entries.map((e) => e.url.slice(0, 60)).join(' | '));

    check('blocked and replaced are counted separately', log.blocked === 1 && log.replaced === 1 && log.entries.every((e) => ['blocked', 'redirected'].includes(e.status)), `${log.blocked} blocked, ${log.replaced} replaced`);

    const insp = await hub.call('inspectPage', { tabId: tab.id });
    check('inspectPage returns page info', insp.url.startsWith(base) && Array.isArray(insp.candidates), `${insp.candidates.length} candidates`);

    const q = await hub.call('querySelector', { tabId: tab.id, selector: '.promo-card' });
    check('querySelector works', q.count === 2);

    const report = await hub.call('getSiteReport', { tabId: tab.id });
    check('site report', report.userFiltersForSite.length >= 3, JSON.stringify(report));

    // Pause site -> nothing applied after reload
    await hub.call('setSiteEnabled', { host: '127.0.0.1', enabled: false });
    await page.reload({ waitUntil: 'load' });
    await sleep(800);
    const paused = await page.evaluate(() => ({ site: getComputedStyle(document.getElementById('site')).display !== 'none', img: document.getElementById('img').naturalWidth > 0 }));
    check('paused site: cosmetics off', paused.site === true);
    check('paused site: network blocking off', paused.img === true);
    await hub.call('setSiteEnabled', { host: '127.0.0.1', enabled: true });

    // Remove filters
    const rm = await hub.call('removeFilters', { filters: ['/ads/banner.gif'] });
    check('removeFilters', rm.removed === 1);

    // HTTP endpoint for non-MCP agents
    const r = await fetch(`http://127.0.0.1:${HUB_PORT}/rpc`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ method: 'testFilter', params: { filter: '||x.com^' } }) });
    const j = await r.json();
    check('HTTP /rpc endpoint', j.result && j.result.ok === true);
    const evil = await fetch(`http://127.0.0.1:${HUB_PORT}/rpc`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: '{}' });
    check('HTTP /rpc rejects web origins', evil.status === 403);

    // ---- pop-ups & click hijacking
    const pp = await browser.newPage();
    await pp.goto(base + '/popup', { waitUntil: 'load' });
    await sleep(600);
    const pages = async () => (await browser.pages()).length;
    const before = await pages();
    await pp.mouse.click(140, 70); // lands on the invisible overlay, above #under
    await sleep(500);
    const ov = await pp.evaluate(() => ({ hidden: getComputedStyle(document.getElementById('overlay')).display === 'none', under: window.underClicks || 0 }));
    check('invisible full-page overlay removed', ov.hidden);
    check('click forwarded to the real button underneath', ov.under === 1, `underClicks=${ov.under}`);
    check('overlay click opened no new tab', (await pages()) === before);

    await pp.mouse.click(200, 180); // plain text -> page script calls window.open(cross-site)
    await sleep(800);
    const o1 = await pp.evaluate(() => window.opens.slice());
    check('"click anywhere" pop-up blocked', (await pages()) === before && o1[0] && o1[0][1] === '[object Object]', JSON.stringify(o1));
    await pp.evaluate(() => window.scriptedPop());
    await sleep(500);
    check('scripted pop-under link blocked', (await pages()) === before);

    await pp.mouse.click(140, 260); // a real button opening a sign-in window must still work
    await sleep(1200);
    const opens = await pp.evaluate(() => window.opens);
    check('legit button pop-up (sign-in) still allowed', opens.some((o) => o[0] === 'signin' && o[1] === true), JSON.stringify(opens));
    for (const extra of (await browser.pages()).slice(before)) await extra.close().catch(() => {});

    const ppTab = (await hub.call('listTabs')).find((t) => t.url.startsWith(base + '/popup'));
    const bp = await hub.call('getBlockedPopups', { tabId: ppTab.id });
    check('blocked pop-ups reported to agents', bp.blocked.length >= 3, bp.blocked.map((b) => `${b.kind}: ${b.how}`).join(' | '));

    await hub.call('allowPopupsOn', { host: '127.0.0.1' });
    await pp.reload({ waitUntil: 'load' });
    await sleep(600);
    await pp.evaluate(() => document.getElementById('overlay').remove());
    const b2 = await pages();
    await pp.mouse.click(200, 180);
    await sleep(1000);
    const diag = await pp.evaluate(() => ({ guard: !!window.__openshieldPopupGuard, opens: window.opens }));
    check('"Allow on this site" lets pop-ups through', !diag.guard && diag.opens[0] && diag.opens[0][1] === '[object Window]', JSON.stringify(diag));
    for (const extra of (await browser.pages()).slice(b2)) await extra.close().catch(() => {});
    await hub.call('disallowPopupsOn', { host: '127.0.0.1' });
    await pp.close();

    // UI pages load without errors
    for (const p of ['popup/popup.html', 'options/options.html#lists', 'options/options.html#filters', 'options/options.html#agent', 'options/options.html#activity', 'options/options.html#popups']) {
      const ui = await browser.newPage();
      const errs = [];
      ui.on('pageerror', (e) => errs.push(e.message));
      ui.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
      await ui.goto(`chrome-extension://${extId}/${p}`, { waitUntil: 'load' });
      await sleep(700);
      check(`${p} renders without errors`, errs.length === 0, errs.join('; '));
      if (process.env.SHOTS) {
        if (!p.includes('popup')) await ui.setViewport({ width: 1280, height: 900 });
        await sleep(300);
        await ui.screenshot({ path: path.join(process.env.SHOTS, p.replace(/[/#.]/g, '_') + '.png') });
      }
      await ui.close();
    }

    }

    if (PART === 'ui') await testUI({ hub, browser, extId, check, base });
    if (PART === 'updates') await testUpdates({ hub, sw, browser, base });
    if (PART === 'live') await testLive(hub);

    // YouTube (needs internet)
    if (PART === 'youtube') {
      const yt = await browser.newPage();
      try {
        await yt.goto('https://www.youtube.com/watch?v=jNQXAC9IVRw', { waitUntil: 'domcontentloaded', timeout: 30000 });
        await sleep(4000);
        const y = await yt.evaluate(() => ({
          hooked: !!window.__openshieldYT,
          hasPR: !!window.ytInitialPlayerResponse,
          adPlacements: window.ytInitialPlayerResponse ? 'adPlacements' in window.ytInitialPlayerResponse : null,
          playerAds: window.ytInitialPlayerResponse ? 'playerAds' in window.ytInitialPlayerResponse : null,
        }));
        const play = await yt.evaluate(async () => {
          const v = document.querySelector('video');
          if (!v) return { video: false };
          v.muted = true;
          await v.play().catch(() => {});
          const a = v.currentTime;
          await new Promise((r) => setTimeout(r, 4000));
          return { video: true, advanced: v.currentTime - a, ad: !!document.querySelector('.ad-showing'), error: document.querySelector('.ytp-error-content-wrap-reason')?.textContent || null, title: document.title, walled: !!document.querySelector('ytd-enforcement-message-view-model') };
        });
        check('YouTube video plays, no ad, no ad-blocker wall', play.advanced > 1 && !play.ad && !play.walled, JSON.stringify(play));
        check('YouTube main-world engine injected', y.hooked);
        check('YouTube player response has no ad placements', y.hasPR && !y.adPlacements && !y.playerAds, JSON.stringify(y));
      } catch (e) {
        console.log('  (YouTube check skipped: ' + e.message + ')');
      }
      await yt.close();
    }
  } finally {
    await browser.close();
    hub.close();
    server.close();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
}

// ---- automatic list updates: swap in edited copies of real lists
async function testUpdates({ hub, sw, browser, base }) {
  const cached = (id) => fs.readFileSync(path.join(ROOT, 'lists-cache', `${id}.txt`), 'utf8');
  // Serve list downloads from here; everything else goes through.
  const serve = (map) => sw.evaluate((m) => {
    globalThis.__fetch ||= globalThis.fetch;
    globalThis.fetch = (u, o) => { const k = Object.keys(m).find((x) => String(u).startsWith('https:') && String(u).endsWith(x)); return k ? Promise.resolve(new Response(m[k])) : globalThis.__fetch(u, o); };
  }, map);
  const disabled = (id) => sw.evaluate((rulesetId) => chrome.declarativeNetRequest.getDisabledRuleIds({ rulesetId }).then((r) => r.length), id);
  const update = (...ids) => hub.call('updateLists', { ids }, 120000);

  const unsupported = await sw.evaluate(async () => {
    const bad = [];
    for (const l of await (await fetch(chrome.runtime.getURL('rulesets/index.json'))).json()) {
      for (const r of await (await fetch(chrome.runtime.getURL(`rulesets/${l.id}.json`))).json()) {
        const regex = r.condition.regexFilter;
        if (!regex) continue;
        const q = await chrome.declarativeNetRequest.isRegexSupported({ regex, isCaseSensitive: !!r.condition.isUrlFilterCaseSensitive });
        // Chrome just ignores a static rule that needs too much memory; anything
        // else would stop the whole extension from loading.
        if (!q.isSupported && q.reason !== 'memoryLimitExceeded') bad.push(`${l.id}: ${q.reason} ${regex}`);
      }
    }
    return bad;
  });
  check('every regex rule in every list is valid in Chrome', unsupported.length === 0, unsupported.slice(0, 5).join(' | '));

  const qf = cached('ubo-quick-fixes');
  const drop = qf.split('\n').filter((l) => { const f = parseFilter(l); return f.kind === 'network' && !f.popup && !f.opts.badfilter && !!networkToDNR(f).rule; }).slice(-3);
  const edited = qf.split('\n').filter((l) => !drop.includes(l)).join('\n') +
    '\n/upd/new-ad.gif$image\n127.0.0.1##.upd-ad\n127.0.0.1##+js(set-constant, updFlag, true)\n127.0.0.1##+js(rpnt, script, "wall":true, "wall":false)\n';
  const filters = cached('ubo-filters');
  const HOST = 'noticias.gospelmais.com.br';
  await serve({ '/quick-fixes.txt': edited, '/filters.txt': filters.split('\n').filter((l) => !l.includes(HOST)).join('\n') });

  const visit = async (url) => {
    const p = await browser.newPage();
    if (!url.startsWith(base)) {
      await p.setRequestInterception(true);
      p.on('request', (r) => (r.isNavigationRequest() ? r.respond({ status: 200, contentType: 'text/html', body: '<p>x' }) : r.continue()));
    }
    await p.goto(url, { waitUntil: 'load' });
    await p.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend', '<div class="upd-ad">ad</div>');
      return new Promise((r) => { const i = new Image(); i.onload = i.onerror = r; i.id = 'updimg'; i.src = '/upd/new-ad.gif'; document.body.append(i); });
    });
    await sleep(500);
    const r = await p.evaluate(() => ({ img: document.getElementById('updimg').naturalWidth > 0, ad: getComputedStyle(document.querySelector('.upd-ad')).display !== 'none', flag: window.updFlag, bab: window.blockAdBlock }));
    await p.close();
    return r;
  };

  const b0 = await visit(base + '/upd');
  const h0 = await visit(`https://${HOST}/`);
  check('before update: new filters not active, bundled scriptlet is', b0.img && b0.ad && b0.flag === undefined && h0.bab === true, JSON.stringify([b0, h0.bab]));

  const r1 = await update('ubo-quick-fixes', 'ubo-filters');
  check('updateLists applies changed lists', r1.updated.length === 2 && !r1.failed.length, JSON.stringify(r1));
  const b1 = await visit(base + '/upd');
  check('updated network rule blocks', b1.img === false);
  check('updated cosmetic rule hides', b1.ad === false);
  check('a scriptlet in a download does not run', b1.flag === undefined, String(b1.flag));
  check('packaged scriptlets keep working after an update', (await visit(`https://${HOST}/`)).bab === true);
  check('replaced bundled rules are switched off', drop.length > 0 && (await disabled('ubo-quick-fixes')) > 0, `${await disabled('ubo-quick-fixes')} off`);

  await serve({ '/quick-fixes.txt': '! Title: broken\n||only-one.example^\n' });
  const r2 = await update('ubo-quick-fixes');
  check('truncated download is refused and the last good copy kept', r2.failed.length === 1 && (await visit(base + '/upd')).ad === false, r2.failed[0]?.error);
  const l2 = (await hub.call('getLists')).lists.find((l) => l.id === 'ubo-quick-fixes');
  check('update failure is reported', !!l2.updateError);

  await serve({ '/quick-fixes.txt': qf, '/filters.txt': filters });
  await update('ubo-quick-fixes', 'ubo-filters');
  const b3 = await visit(base + '/upd');
  check('going back to the bundled text removes the delta', b3.img && b3.ad && b3.flag === undefined && (await visit(`https://${HOST}/`)).bab === true && (await disabled('ubo-quick-fixes')) === 0, JSON.stringify(b3));

  const sneaky = await hub.call('addFilters', { filters: ['! x\n127.0.0.1##+js(trusted-create-html, body, <b>)'] }).then(() => null, (e) => e.message);
  check('agents cannot hide a scriptlet inside another line', /Agents can't add scriptlets/.test(sneaky), sneaky);

  // A subscription: its blocking and hiding rules count, its scriptlets don't.
  await serve({ '/custom.txt': '! Title: Custom\n/upd/new-ad.gif$image\n127.0.0.1##.upd-ad\n127.0.0.1##+js(set-constant, updFlag, true)\n127.0.0.1##+js(rpnt, script, a, b)\n127.0.0.1#@#+js()\n' });
  const sub = await hub.call('addSubscription', { url: 'https://lists.example/custom.txt' });
  const b4 = await visit(base + '/upd');
  check('subscription: rules apply, scriptlets are ignored', !b4.img && !b4.ad && b4.flag === undefined, JSON.stringify(b4));
  await hub.call('removeSubscription', { id: sub.id });
}

async function testFixes(browser, hub, sw, extId, base) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 900 });
  base = base.replace('127.0.0.1', 'site.localhost'); // rules limited to a site need a name, not an address
  const open = async (p, wait = 1200) => { await page.goto(base + p, { waitUntil: 'load' }); await page.bringToFront(); await sleep(wait); return (await hub.call('getActiveTab')).id; };
  const shown = (sel) => page.evaluate((s) => { const e = document.querySelector(s); return !!e && e.checkVisibility() && e.getBoundingClientRect().height > 0; }, sel);
  const clean = () => sw.evaluate(async () => ({ session: (await chrome.declarativeNetRequest.getSessionRules()).length, test: Object.keys(await chrome.storage.session.get('siteTest')).length }));
  const finish = async (tabId, answer) => {
    for (let i = 0; i < 240; i++) {
      const s = await hub.call('getSiteFix', { tabId });
      if (s.state === 'done') return s;
      if (s.state === 'asking' && !answer) throw new Error('unexpected question: ' + JSON.stringify(s));
      if (s.state === 'asking') await hub.call('answerSiteFix', { tabId, works: await answer() });
      await sleep(250);
    }
    throw new Error('site fix never finished: ' + JSON.stringify(await hub.call('getSiteFix', { tabId })));
  };

  if (PART === 'ads') {
  // ---- hiding without a list
  await open('/town', 3500);
  const auto = {};
  for (const id of ['zq7-top', 'split', 'story', 'mention', 'cell', 'video', 'widget', 'login', 'sections', 'player']) auto[id] = await shown('#' + id);
  const cards = await page.evaluate(() => [...document.querySelector('#feed').children].map((c) => c.checkVisibility()));
  check('detects an auction ad slot with an unknown name', !auto['zq7-top']);
  check('detects a paid picture whose label is split into letters', !auto.split);
  check('detects the one sponsored card in a feed', cards.join() === 'true,true,false,true,true', cards.join());
  check('leaves look-alikes alone', auto.story && auto.mention && auto.cell && auto.video && auto.widget && auto.login && auto.player && await page.evaluate(() => [...document.querySelectorAll('#sections section')].every((e) => e.checkVisibility())), JSON.stringify(auto));
  const det = await hub.call('getDetected', {});
  check('reports what it hid and why', det.total === 3, JSON.stringify(det.items));
  await hub.call('rejectDetected', {});
  check('“not ads” brings them back', await shown('#split') && await shown('#zq7-top'));
  await open('/town', 2500);
  check('and stays off on that site', await shown('#split'));

  // ---- I see an ad (detection is now off for this host, so nothing is hidden beforehand)
  let tab = await open('/one-ad');
  const r1 = await hub.call('startAdFix', { tabId: tab }, 60000);
  check('“I see an ad” removes it', r1.removed === 1 && !(await shown('#ad1')) && await shown('main'), JSON.stringify(r1.fix?.filters));
  await open('/one-ad', 200);
  check('the rule holds after a reload', !(await shown('#ad1')) && await shown('main'));
  await hub.call('undoFix', { id: r1.fix.id });
  await open('/one-ad', 200);
  check('undo brings it back', await shown('#ad1') && !(await hub.call('getUserFilters')).text.includes('##' + r1.fix.filters[0].split('##')[1]));
  await hub.call('redoFix', { id: r1.fix.id });
  await open('/one-ad', 200);
  check('and it can be turned on again', !(await shown('#ad1')));
  const main = await hub.call('removeAd', { tabId: tab, selector: 'main' }, 60000);
  check('refuses to remove page content', main.removed === false && await shown('main'), main.reason);
  tab = await open('/sticky-ad');
  const r2 = await hub.call('startAdFix', { tabId: tab }, 60000);
  await sleep(1500);
  check('keeps going when the site puts the ad back', !(await page.evaluate(() => [...document.querySelectorAll('iframe')].some((f) => f.checkVisibility()))), JSON.stringify(r2.fix?.filters));

  // ---- clicking an ad inside a frame
  tab = await open('/one-ad?x', 300);
  await hub.call('undoFix', { id: r1.fix.id });
  await open('/one-ad', 300);
  await sw.evaluate((t) => chrome.tabs.sendMessage(t, { type: 'detect:pick' }, { frameId: 0 }).catch(() => null), tab);
  await hub.call('findAds', { tabId: tab });
  await sw.evaluate((t) => chrome.tabs.sendMessage(t, { type: 'detect:pick' }, { frameId: 0 }), tab);
  const at = await page.evaluate(() => { const r = document.querySelector('#ad1 iframe').getBoundingClientRect(); return [r.x + 100, r.y + 100]; });
  // The frame is another process: until the picker's layer has been drawn, Chrome still sends clicks to the frame.
  await sleep(300);
  await page.mouse.move(...at);
  await page.mouse.click(...at);
  for (let i = 0; i < 40 && await shown('#ad1'); i++) await sleep(250);
  check('clicking an ad inside a frame removes it', !(await shown('#ad1')) && await shown('main'));

  }

  // ---- this site is broken
  const cdn = `cdn.localhost:${new URL(base).port}`;
  const block = `||${cdn}/fx/$script,domain=site.localhost`;
  await asUser(browser, extId, 'setUserFilters', { text: [block, '##.trk-a', '##.trk-b', '##.story-body-q', 'site.localhost##+js(set-constant, siteReady, false)', 'site.localhost##+js(set-constant, unrelated, 1)'].join('\n') });
  let s;
  let tab;
  if (PART === 'broken') {
  tab = await open('/needs-script');
  const t0 = Date.now();
  await hub.call('startSiteFix', { tabId: tab });
  s = await finish(tab);
  check('broken by a blocked script: only that script is allowed', s.outcome === 'found' && s.fix.filters.join() === `@@||${cdn}/fx/app.js$script,domain=site.localhost`, `${s.checks} checks, ${Math.round((Date.now() - t0) / 1000)} s, ${JSON.stringify(s.fix?.filters || s)}`);
  check('the page works and trackers are still blocked', (await page.evaluate(() => document.querySelector('main').innerText.length)) > 500 && (await hub.call('getNetworkLog', { tabId: tab, onlyBlocked: true })).entries.length === 14);

  tab = await open('/needs-element');
  await hub.call('startSiteFix', { tabId: tab });
  s = await finish(tab);
  check('broken by a hidden element: only that element is shown', s.outcome === 'found' && s.fix.filters.join() === 'site.localhost#@#.story-body-q' && await shown('main') && !(await shown('.trk-a')), JSON.stringify(s.fix?.filters || s));

  }
  if (PART === 'broken2') {
  await open('/subtle');
  tab = await open('/needs-flag');
  await hub.call('startSiteFix', { tabId: tab });
  s = await finish(tab);
  check('broken by a scriptlet: only that one is switched off', s.outcome === 'found' && s.fix.filters.join() === 'site.localhost#@#+js(set-constant, siteReady, false)' && await page.evaluate(() => window.unrelated === 1), JSON.stringify(s.fix?.filters || s));

  tab = await open('/subtle');
  await hub.call('startSiteFix', { tabId: tab });
  s = await finish(tab, () => page.evaluate(() => document.documentElement.dataset.ok === '1'));
  check('damage only a person can see: found by asking', s.outcome === 'found' && s.fix.filters.join() === `@@||${cdn}/fx/color.js$script,domain=site.localhost`, `${s.checks} checks, ${JSON.stringify(s.fix?.filters || s)}`);

  const before = (await hub.call('getUserFilters')).text;
  await hub.call('startSiteFix', { tabId: tab });
  s = await finish(tab, () => false);
  check('says so when blocking isn’t the cause, and changes nothing', s.outcome === 'not-us' && (await hub.call('getUserFilters')).text === before);
  const left = await clean();
  check('no test rules are left behind', left.session === 0 && left.test === 0, JSON.stringify(left));

  }
  if (PART !== 'plain') return;

  // ---- plain English
  await hub.call('setUserFilters', { text: '' });
  tab = await open('/prompts');
  check('newsletter box shows without a rule', await shown('#nl'));
  const nl = await hub.call('applyRule', { text: 'no newsletter pop-ups anywhere', tabId: tab });
  await open('/prompts', 2500);
  check('“no newsletter pop-ups anywhere”', !(await shown('#nl')) && !(await shown('#dim')) && await shown('#signin') && await page.evaluate(() => getComputedStyle(document.body).overflowY !== 'hidden'));
  const sb = await hub.call('applyRule', { text: 'hide the sidebar on this site', tabId: tab });
  check('“hide the sidebar on this site”', !(await shown('aside')) && await shown('main'), JSON.stringify(sb.fix.filters));
  await hub.call('undoFix', { id: nl.fix.id });
  await hub.call('undoFix', { id: sb.fix.id });
  await open('/prompts', 2500);
  check('undoing both restores them', await shown('#nl') && await shown('aside'));

  // ---- agent hand-over
  await hub.call('askAgent', { text: 'Remove the odd box', tabId: tab });
  const [req] = await hub.call('getRequests');
  await hub.call('finishRequest', { id: req.id, note: 'done' });
  check('requests reach the agent and can be closed', req.text === 'Remove the odd box' && !(await hub.call('getRequests')).length);

  // ---- shared fixes, against a real server on this machine
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fixes-'));
  const store = await createStore(dir, { needed: 2 });
  const srv = createServer(store);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}`;
  const refused = await hub.call('setCommunity', { enabled: true, url, publicKey: store.publicKey }).then(() => null, (e) => e.message);
  check('an agent cannot turn on sharing', !!refused, refused);
  const ui = await browser.newPage();
  await ui.goto(`chrome-extension://${extId}/options/options.html#fixes`);
  const rpc = (method, params) => ui.evaluate(async (m, p) => { const r = await chrome.runtime.sendMessage({ type: 'rpc', method: m, params: p }); if (r.error) throw new Error(r.error); return r.result; }, method, params);
  const fix = { kind: 'ad', host: 'example.com', filters: ['example.com##h1'] };
  check('server refuses a fix that hides too much', (await fetch(url + '/v1/fixes', { method: 'POST', body: JSON.stringify(fix) })).status === 400);
  fix.filters = ['example.com##.shared-ad'];
  store.submit(fix, '10.0.1.1');
  let c = await rpc('setCommunity', { enabled: true, url, publicKey: store.publicKey });
  check('an unconfirmed fix isn’t delivered', c.enabled && c.count === 0 && !c.error, JSON.stringify(c));
  store.submit(fix, '10.0.2.1');
  c = await rpc('syncCommunity');
  check('a confirmed fix is delivered and in use', c.count === 1 && (await hub.call('getSiteReport', { host: 'example.com' })).cosmeticRules > 0);
  const css = await sw.evaluate(async () => (await chrome.storage.local.get('compiled:community'))['compiled:community'].cosmetic.hostHide);
  check('only on its own site', JSON.stringify(css) === '{"example.com":[".shared-ad"]}', JSON.stringify(css));
  c = await rpc('setCommunity', { enabled: true, url, publicKey: (await createStore(fs.mkdtempSync(path.join(dir, 'k-')))).publicKey });
  check('a feed with the wrong signature is ignored', c.count === 0 && /signed/.test(c.error), c.error);
  await rpc('setCommunity', { enabled: false });
  srv.close();
  fs.rmSync(dir, { recursive: true });
  await ui.reload();
  await sleep(500);
  const rows = await ui.evaluate(() => document.querySelectorAll('#fixList .fix').length);
  check('the Fixes page lists the history', rows >= 2, `${rows} rows`);
  if (process.env.SHOT) { await ui.setViewport({ width: 1200, height: 1100 }); await ui.screenshot({ path: process.env.SHOT }); }
}

async function testLive(hub) {
  await hub.call('getPerfStats', { reset: true });
  const t0 = Date.now();
  const live = await hub.call('updateLists', {}, 300000);
  console.log(`  live update: ${Date.now() - t0} ms, ${JSON.stringify(live)}`);
  const c = (await hub.call('getPerfStats')).counters;
  console.log('  ' + Object.entries(c).filter(([k]) => /^(update|sync|engine)/.test(k)).map(([k, v]) => `${k} ${v.totalMs}ms`).join(' · '));
  check('live update from the real list servers', live.checked.length >= 9 && !live.failed.length);
  const st = await hub.call('getStatus');
  check('no rule errors after live update', !st.errors.dynamicRules.length && !st.errors.contentScripts.length && !st.errors.rulesets, `${st.dynamicRules} dynamic rules ${JSON.stringify(st.errors).slice(0, 300)}`);
}

function runAll() {
  const parts = PARTS.filter((p) => !process.env.SKIP_NET || !['live', 'youtube'].includes(p));
  Promise.all(parts.map((p) => new Promise((done) => {
    const c = spawn(process.execPath, [fileURLToPath(import.meta.url), p], { env: process.env });
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.stderr.on('data', (d) => { out += d; });
    c.on('close', (code) => { console.log(`\n=== ${p}${code ? ' FAILED' : ''}\n${out.trim()}`); done(code); });
  }))).then((codes) => process.exit(codes.some(Boolean) ? 1 : 0));
}

if (!PART) runAll();
else if (!PARTS.includes(PART)) { console.error(`Unknown part "${PART}". Use one of: ${PARTS.join(', ')}`); process.exit(1); }
else main().catch((e) => { console.error(e); process.exit(1); });
