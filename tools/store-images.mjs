#!/usr/bin/env node
// Photographs the real extension (dist/extension) and lays the pictures out for the
// Chrome Web Store (store/) and the website (site/assets/img/).
//   npm run package && npm run store:images
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from '../test/chrome.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT = path.join(ROOT, 'dist/extension');
const STORE = path.join(ROOT, 'store');
const IMG = path.join(ROOT, 'site/assets/img');
const HOST = 'harbourpost.example';
for (const d of [STORE, IMG]) fs.mkdirSync(d, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b64 = (f) => fs.readFileSync(f).toString('base64');

// A made-up news page that asks for real ad scripts, so the count in the popup is a real one.
const PAGE = `<!doctype html><title>The Harbour Post</title><meta charset="utf-8">
${['pagead2.googlesyndication.com/pagead/js/adsbygoogle.js', 'securepubads.g.doubleclick.net/tag/js/other.js', 'static.criteo.net/js/ld/ld.js', 'cdn.taboola.com/libtrc/x/loader.js', 'widgets.outbrain.com/outbrain.js', 'sb.scorecardresearch.com/beacon.js', 'c.amazon-adsystem.com/aax2/apstag.js', 'connect.facebook.net/en_US/fbevents.js'].map((u) => `<script async src="https://${u}"></script>`).join('')}
<style>body{margin:0;font:19px/1.6 Georgia,serif;color:#1c2230}main{width:760px;padding:44px 64px}h1{font-size:50px;line-height:1.08;margin:14px 0 18px}.m{font-size:24px;font-weight:700;border-bottom:1px solid #ccd2dc;padding:20px 64px}.s{color:#59627a}</style>
<div class="m">The Harbour Post</div><main><div class="s">Local news</div><h1>Ferry returns after winter repairs</h1><p>The first boat of the season left at seven this morning with 41 passengers and one bicycle.</p><p>Crossings run every forty minutes until the end of March. Tickets cost the same as last year, and the café on the upper deck is open again.</p><p>“We painted everything that stood still,” said the harbour master. A second boat is due back from the yard in April.</p><p>The winter timetable stays in place on Sundays.</p></main>`;

const server = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(PAGE); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const { browser, extId } = await launch({ extension: EXT, args: [`--host-resolver-rules=MAP ${HOST}:80 127.0.0.1:${server.address().port}`] });
const shot = {};
try {
  await sleep(4000);
  const site = await browser.newPage();
  await site.setViewport({ width: 1280, height: 720, deviceScaleFactor: 2 });
  await site.goto(`http://${HOST}/`, { waitUntil: 'load' }); await sleep(4000); // totals are saved every 2 s
  shot.page = await site.screenshot({ encoding: 'base64' });

  const p = await browser.newPage();
  await p.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  await p.evaluateOnNewDocument((h) => { const q = chrome.tabs?.query?.bind(chrome.tabs); if (q) chrome.tabs.query = async (o) => (o?.active ? (await q({})).filter((t) => t.url?.includes(h)) : q(o)); }, HOST);
  await p.setViewport({ width: 344, height: 420, deviceScaleFactor: 2 });
  await p.goto(`chrome-extension://${extId}/popup/popup.html`); await sleep(900);
  const h = await p.evaluate(() => Math.ceil(document.querySelector('footer').getBoundingClientRect().bottom));
  shot.popup = await p.screenshot({ encoding: 'base64', clip: { x: 0, y: 0, width: 344, height: h } });
  await p.screenshot({ path: path.join(IMG, 'popup.webp'), type: 'webp', quality: 86, clip: { x: 0, y: 0, width: 344, height: h } });
  console.log(`popup is 344 × ${h}`);

  const rpc = (method, params) => p.evaluate(async (m, x) => { const r = await chrome.runtime.sendMessage({ type: 'rpc', method: m, params: x }); if (r.error) throw new Error(r.error); return r.result; }, method, params);
  for (const text of ['hide Shorts', 'no newsletter pop-ups anywhere']) await rpc('applyRule', { text });
  await rpc('setUserFilters', { text: ['! My filters. One per line.', '', '! The local paper', `${HOST}##.newsletter-box`, `${HOST}##article:has-text(Sponsored)`, '', '! Trackers', '||tracker.example^$third-party', '||cdn.example/ads/*$script', '', '! Keep the shop working', '@@||shop.example/checkout.js', ''].join('\n') });
  const view = async (v, w = 1180, hh = 680) => {
    await p.setViewport({ width: w, height: hh, deviceScaleFactor: 2 });
    await p.goto('about:blank'); await p.goto(`chrome-extension://${extId}/options/options.html#${v}`); await sleep(900);
    shot[v] = await p.screenshot({ encoding: 'base64' });
  };
  for (const v of ['lists', 'filters', 'fixes', 'agent']) await view(v);
  await view('fixes', 900, 620);
  await p.screenshot({ path: path.join(IMG, 'fixes.webp'), type: 'webp', quality: 86 });
  await view('fixes');

  const font = b64(path.join(EXT, 'shared/fonts/figtree.woff2'));
  const icon = b64(path.join(EXT, 'icons/icon128.png'));
  const css = `@font-face{font-family:F;font-weight:300 900;src:url(data:font/woff2;base64,${font})}*{box-sizing:border-box}body{margin:0;font-family:F;color:#fff;background:oklch(.46 .18 260);overflow:hidden}
  h1{margin:0;font-weight:640;letter-spacing:-.025em;line-height:1.02;text-wrap:balance}.frame{position:absolute;border-radius:14px 14px 0 0;overflow:hidden;box-shadow:0 20px 70px oklch(.2 .1 260/.55)}.frame img{display:block;width:100%}.pop{position:absolute;border-radius:12px;box-shadow:0 0 0 1px oklch(.2 .05 260/.15),0 24px 60px oklch(.2 .1 260/.45)}.logo{background:#fff;border-radius:22%}`;
  const pic = (k) => `data:image/png;base64,${shot[k]}`;
  const c = await browser.newPage();
  const draw = async (file, w, h2, body) => {
    await c.setViewport({ width: w, height: h2, deviceScaleFactor: 1 });
    await c.setContent(`<style>${css}</style>${body}`); await c.evaluate(() => document.fonts.ready); await sleep(200);
    await c.screenshot({ path: file });
    console.log(path.relative(ROOT, file), `${w} × ${h2}`);
  };
  const slide = (n, title, body) => draw(path.join(STORE, `screenshot-${n}.png`), 1280, 800, `<h1 style="font-size:56px;padding:44px 60px 0">${title}</h1>${body}`);
  const ui = (k) => `<div class="frame" style="left:60px;top:150px;width:1160px"><img src="${pic(k)}"></div>`;
  await slide(1, 'Just the page you came for', `<div class="frame" style="left:60px;top:150px;width:1160px"><img src="${pic('page')}"></div><img class="pop" style="right:92px;top:186px;width:380px" src="${pic('popup')}">`);
  await slide(2, 'Say what you want gone', ui('fixes'));
  await slide(3, 'Every filter is yours to edit', ui('filters'));
  await slide(4, 'Trusted lists, on from the start', ui('lists'));
  await slide(5, 'Your AI agent can manage it for you', ui('agent'));
  const logo = (s) => `<img class="logo" src="data:image/png;base64,${icon}" style="width:${s}px;height:${s}px;padding:${Math.round(s * 0.1)}px">`;
  await draw(path.join(STORE, 'promo-small.png'), 440, 280, `<div style="padding:36px">${logo(64)}<h1 style="font-size:46px;margin-top:24px">The ad blocker you can edit</h1></div>`);
  await draw(path.join(STORE, 'promo-marquee.png'), 1400, 560, `<div style="padding:90px 80px;width:900px">${logo(84)}<h1 style="font-size:92px;margin-top:34px">The ad blocker you can edit</h1></div><img class="pop" style="right:90px;top:70px;width:380px" src="${pic('popup')}">`);
  await draw(path.join(IMG, 'og.png'), 1200, 630, `<div style="padding:70px 64px;width:760px"><div style="display:flex;align-items:center;gap:18px;font-size:34px;font-weight:640">${logo(60)}OpenShield</div><h1 style="font-size:82px;margin-top:52px">Open source ad blocker for Chrome</h1></div><img class="pop" style="right:60px;top:90px;width:350px" src="${pic('popup')}">`);
} finally { await browser.close(); server.close(); }
