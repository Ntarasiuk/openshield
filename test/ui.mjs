// Popup and settings page in real Chrome: every control has a name, every switch works
// from the keyboard and changes the real setting, text is readable in light and dark.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VIEWS = ['welcome', 'lists', 'fixes', 'filters', 'sites', 'popups', 'youtube', 'activity', 'agent', 'backup'];

/** Text under 4.5:1 (3:1 when large) against the solid colour behind it. */
const lowContrast = () => {
  const cx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const rgba = (c) => { cx.clearRect(0, 0, 1, 1); cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); return [...cx.getImageData(0, 0, 1, 1).data]; };
  const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const behind = (e) => { for (; e; e = e.parentElement) { const c = rgba(getComputedStyle(e).backgroundColor); if (c[3] > 250) return c; } return [255, 255, 255, 255]; };
  const bad = [];
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n; (n = walk.nextNode());) {
    const e = n.parentElement;
    if (!n.nodeValue.trim() || !e.checkVisibility() || e.closest('script,style,[data-disabled]')) continue;
    const s = getComputedStyle(e);
    const a = lum(rgba(s.color).slice(0, 3)); const b = lum(behind(e).slice(0, 3));
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    const px = parseFloat(s.fontSize);
    if (ratio < (px >= 24 || (px >= 18.6 && s.fontWeight >= 700) ? 3 : 4.5)) bad.push(`${n.nodeValue.trim().slice(0, 30)} ${ratio.toFixed(2)}`);
  }
  return bad;
};

export async function testUI({ hub, browser, extId, check, base }) {
  const errs = [];
  const watch = (p) => { p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => { if (['error', 'warn'].includes(m.type())) errs.push(m.text()); }); return p; };
  const p = watch(await browser.newPage());
  await p.setViewport({ width: 1200, height: 900 });
  const go = async (v) => { await p.goto('about:blank'); await p.goto(`chrome-extension://${extId}/options/options.html#${v}`); await sleep(450); };

  const nameless = []; const contrast = []; const wide = []; const cut = [];
  for (const dark of [false, true]) {
    await p.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }]);
    for (const v of VIEWS) {
      await go(v);
      contrast.push(...(await p.evaluate(lowContrast)).map((x) => `${dark ? 'dark' : 'light'} ${v}: ${x}`));
      if (dark) continue;
      if (await p.evaluate(() => scrollY)) cut.push(v);
      const cdp = await p.createCDPSession();
      const { nodes } = await cdp.send('Accessibility.getFullAXTree');
      nameless.push(...nodes.filter((n) => !n.ignored && ['button', 'switch', 'textbox', 'searchbox', 'checkbox', 'combobox', 'link'].includes(n.role?.value) && !n.name?.value?.trim()).map((n) => `${v}: ${n.role.value}`));
      await cdp.detach();
      await p.setViewport({ width: 340, height: 700 });
      if (await p.evaluate(() => document.documentElement.scrollWidth > innerWidth)) wide.push(v);
      await p.setViewport({ width: 1200, height: 900 });
    }
  }
  check('every control has a name', !nameless.length, nameless.join('; '));
  check('text is readable in light and dark', !contrast.length, contrast.slice(0, 12).join('; '));
  check('pages fit a narrow window', !wide.length, wide.join());
  check('pages open at the top', !cut.length, cut.join());
  await p.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);

  // Each switch: Space turns it over, the setting is really stored, Space turns it back.
  const stored = {
    lists: ['#autoUpdate', async () => (await hub.call('getLists')).autoUpdate],
    fixes: ['#autoDetect', async () => (await hub.call('getDetection')).enabled],
    backup: ['#logRequests', async () => (await hub.call('getSettings')).logRequests],
    popups: ['[data-pp]', async (k) => (await hub.call('getPopupProtection'))[k.pp]],
    youtube: ['[data-yt]', async (k) => (await hub.call('getYouTubeConfig'))[k.yt]],
  };
  const wrong = [];
  for (const [v, [sel, read]] of Object.entries(stored)) {
    await go(v);
    for (const h of await p.$$(sel)) {
      const key = await h.evaluate((e) => ({ ...e.dataset }));
      const before = await read(key);
      if ((await h.evaluate((e) => e.checked)) !== before) wrong.push(`${v} ${JSON.stringify(key)} shows the wrong state`);
      await h.focus(); await p.keyboard.press('Space'); await sleep(150);
      if ((await read(key)) !== !before) wrong.push(`${v} ${JSON.stringify(key)} did not change`);
      await p.keyboard.press('Space'); await sleep(150);
      if ((await read(key)) !== before) wrong.push(`${v} ${JSON.stringify(key)} did not change back`);
    }
  }
  check('every switch works from the keyboard and is saved', !wrong.length, wrong.join('; '));

  await go('lists');
  const list = await p.evaluateHandle(() => [...document.querySelectorAll('#listGroups .row')].find((r) => /Peter Lowe/.test(r.textContent)).querySelector('ui-switch'));
  const lowe = async () => (await hub.call('getLists')).lists.find((l) => l.id === 'peter-lowe').enabled;
  await list.focus(); await p.keyboard.press('Space'); await sleep(1200);
  const off = await lowe();
  const kept = await p.evaluate(() => /Peter Lowe/.test(document.activeElement.closest('.row')?.textContent));
  await p.keyboard.press('Space'); await sleep(1200);
  check('a filter list can be turned off and on, keeping keyboard focus', off === false && kept && await lowe() === true, `off ${off}, focus kept ${kept}`);

  // Say it, apply it, undo it
  await go('fixes');
  await p.type('#sayInput', 'hide Shorts'); await p.keyboard.press('Enter'); await sleep(300);
  await p.evaluate(() => [...document.querySelectorAll('#sayResult button')].find((b) => b.textContent === 'Apply').click()); await sleep(600);
  const has = async () => /reel-shelf/.test((await hub.call('getUserFilters')).text);
  const applied = await has();
  await p.evaluate(() => [...document.querySelectorAll('#fixList button')].find((b) => b.textContent === 'Undo').click()); await sleep(600);
  check('a plain-English rule is applied and undone from the page', applied && !await has());

  await go('filters');
  const old = (await hub.call('getUserFilters')).text;
  await p.focus('#userFilters'); await p.evaluate(() => { const t = document.querySelector('#userFilters'); t.setSelectionRange(t.value.length, t.value.length); });
  await p.keyboard.type('\nui.example##.x\n||x.example^$nonsense'); await sleep(150);
  const flagged = await p.$eval('#filterProblems', (e) => e.textContent);
  await p.click('#saveFilters'); await sleep(500);
  const said = await p.evaluate(() => document.querySelector('[data-slot="toast-region"]')?.textContent || '');
  check('filters are checked while typing, saved, and confirmed', /Line \d+/.test(flagged) && (await hub.call('getUserFilters')).text.includes('ui.example##.x') && /Filters saved/.test(said), `${flagged} / ${said}`);
  await hub.call('setUserFilters', { text: old });

  await go('sites');
  await p.type('#siteInput', 'paused.example'); await p.keyboard.press('Enter'); await sleep(400);
  const paused = (await hub.call('getAllowlist')).includes('paused.example');
  await p.click('#siteList button'); await sleep(400);
  check('a site is paused and resumed', paused && !(await hub.call('getAllowlist')).includes('paused.example'));

  // A question: Escape keeps things as they are and returns focus, agreeing goes ahead
  await go('backup');
  const open = () => p.evaluate(() => !!document.querySelector('[data-slot="alert-dialog-content"]')?.checkVisibility());
  await p.focus('#resetStats'); await p.keyboard.press('Enter'); await sleep(300);
  const asked = await open();
  await p.keyboard.press('Escape'); await sleep(400);
  const back = !await open() && await p.evaluate(() => document.activeElement.id === 'resetStats');
  await p.keyboard.press('Enter'); await sleep(300);
  await p.evaluate(() => [...document.querySelectorAll('[data-slot="alert-dialog-content"] button')].find((b) => /Reset to zero/.test(b.textContent)).click()); await sleep(500);
  check('questions can be cancelled or agreed to', asked && back && (await hub.call('getStatus')).stats.blocked === 0, `asked ${asked}, focus back ${back}`);

  // Agents see nothing until the user has read what that means and agreed
  await go('agent');
  const on = () => p.$eval('#bridgeEnabled', (e) => e.checked);
  const saved = () => p.evaluate(async () => (await chrome.storage.local.get('settings')).settings.bridge);
  const was = await saved();
  // The page's own switch is used while the hub keeps its connection: start from "off" on screen.
  await p.$eval('#bridgeEnabled', (e) => { e.checked = false; });
  await p.focus('#bridgeEnabled'); await p.keyboard.press('Space'); await sleep(400);
  const warned = await p.evaluate(() => document.querySelector('[data-slot="alert-dialog-content"]')?.textContent || '');
  await p.keyboard.press('Escape'); await sleep(400);
  const refused = !await on() && JSON.stringify(await saved()) === JSON.stringify(was);
  await p.focus('#bridgeEnabled'); await p.keyboard.press('Space'); await sleep(400);
  await p.evaluate(() => [...document.querySelectorAll('[data-slot="alert-dialog-content"] button')].find((b) => b.textContent.trim() === 'Allow').click()); await sleep(500);
  check('connecting an agent asks first and says what it can see', /screenshots/.test(warned) && refused && await on() && (await saved()).enabled === true);

  // Page activity, on a real page
  const site = await browser.newPage(); await site.goto(base, { waitUntil: 'load' }); await sleep(300);
  await go('activity');
  const rowsN = await p.$$eval('#actBody tr', (r) => r.length);
  await p.focus('#actTab [data-slot="select-trigger"]'); await p.keyboard.press('Enter'); await sleep(300);
  const options = await p.$$eval('[data-slot="select-item"]', (r) => r.length);
  await p.keyboard.press('Escape');
  check('page activity lists requests and tabs', rowsN > 0 && options > 0, `${rowsN} rows, ${options} tabs`);

  // Popup, told that the test page is the current tab
  const pop = watch(await browser.newPage());
  await pop.setViewport({ width: 344, height: 480 });
  const host = new URL(base).hostname;
  await pop.evaluateOnNewDocument((h) => { const q = chrome.tabs?.query?.bind(chrome.tabs); if (q) chrome.tabs.query = async (o) => (o?.active ? (await q({})).filter((t) => t.url?.includes(h)) : q(o)); }, host);
  await pop.goto(`chrome-extension://${extId}/popup/popup.html`); await sleep(500);
  const state = () => pop.$eval('#siteState', (e) => e.textContent);
  const s1 = await state();
  await pop.focus('#siteToggle'); await pop.keyboard.press('Space'); await sleep(500);
  const s2 = await state(); const stop = await hub.call('isSiteAllowed', { host });
  const dim = await pop.$eval('#seeAd', (b) => b.hasAttribute('data-disabled') || b.disabled);
  const low = await pop.evaluate(lowContrast);
  await pop.keyboard.press('Space'); await sleep(500);
  check('popup pauses and resumes a site', s1 === 'Protected' && /Paused/.test(s2) && stop && dim && await state() === 'Protected', [s1, s2, stop, dim].join());
  await pop.focus('#global'); await pop.keyboard.press('Space'); await sleep(600);
  const allOff = !(await hub.call('getStatus')).enabled; const s3 = await state();
  low.push(...await pop.evaluate(lowContrast));
  await pop.keyboard.press('Space'); await sleep(600);
  check('popup turns everything off and on', allOff && /Off/.test(s3) && (await hub.call('getStatus')).enabled);
  await pop.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]); await sleep(300);
  low.push(...await pop.evaluate(lowContrast));
  check('popup text is readable in every state', !low.length, low.join('; '));
  check('no errors or warnings in the console', !errs.length, [...new Set(errs)].slice(0, 5).join('; '));
  await Promise.all([p.close(), pop.close(), site.close()]);
}
