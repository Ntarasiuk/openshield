// Performance benchmark: loads real, heavy sites with different OpenShield
// configurations and reports main-thread cost (script, style, layout) plus
// what the extension itself did (messages, CSS injections).
//
//   node test/bench.mjs [url ...]          (needs internet + Chrome for Testing)
//   ONLY=default,no-detect node test/bench.mjs [url ...]   run some scenarios only

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { Hub } from '../agent/hub.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT = path.join(ROOT, 'extension');
const HUB_PORT = 47998;
const ANNOYANCES = ['easylist-cookie', 'fanboy-annoyance', 'ubo-annoyances'];
const SITES = process.argv.slice(2).length ? process.argv.slice(2) : [
  'https://www.cnn.com/',
  'https://www.theguardian.com/international',
  'https://www.dailymail.co.uk/home/index.html',
  'https://www.bbc.com/news',
];
const ROUNDS = Number(process.env.ROUNDS || 1);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const base = path.join(os.homedir(), '.cache/puppeteer/chrome');
  for (const v of fs.existsSync(base) ? fs.readdirSync(base).sort().reverse() : []) {
    for (const p of ['chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'chrome-linux64/chrome']) {
      if (fs.existsSync(path.join(base, v, p))) return path.join(base, v, p);
    }
  }
  throw new Error('Chrome for Testing not found');
}

async function launch() {
  for (let i = 0; i < 4; i++) {
    try {
      const browser = await puppeteer.launch({
        executablePath: findChrome(), headless: 'new', pipe: true,
        ignoreDefaultArgs: ['--disable-extensions'],
        args: ['--no-first-run', '--enable-unsafe-extension-debugging', '--window-size=1366,900'],
        defaultViewport: { width: 1366, height: 900 },
      });
      const cdp = await browser.target().createCDPSession();
      await cdp.send('Extensions.loadUnpacked', { path: EXT });
      return browser;
    } catch (e) {
      if (i === 3) throw e;
      await sleep(1000);
    }
  }
}

async function measure(browser, hub, url) {
  const page = await browser.newPage();
  const client = await page.createCDPSession();
  await client.send('Performance.enable');
  if (hub) await hub.call('getPerfStats', { reset: true });
  const t0 = Date.now();
  try {
    await page.goto(url, { waitUntil: 'load', timeout: 45000 });
  } catch { /* slow sites: measure anyway */ }
  const loadMs = Date.now() - t0;
  await sleep(3000);
  // Scroll through the page like a reader would.
  for (let i = 0; i < 12; i++) { await page.mouse.wheel({ deltaY: 700 }); await sleep(250); }
  await sleep(2000);
  // Idle window: CPU the page burns while the user just watches/reads.
  const before = Object.fromEntries((await client.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]));
  await sleep(8000);
  const m = Object.fromEntries((await client.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]));
  const dom = await page.evaluate(() => ({ nodes: document.getElementsByTagName('*').length, frames: window.frames.length })).catch(() => ({}));
  const ext = hub ? (await hub.call('getPerfStats')).counters : {};
  await page.close();
  return {
    loadMs,
    task: Math.round(m.TaskDuration * 1000), script: Math.round(m.ScriptDuration * 1000),
    style: Math.round(m.RecalcStyleDuration * 1000), styleCount: m.RecalcStyleCount,
    layout: Math.round(m.LayoutDuration * 1000), nodes: dom.nodes, frames: dom.frames,
    idleTaskPerSec: Math.round(((m.TaskDuration - before.TaskDuration) * 1000) / 8),
    idleStylePerSec: Math.round(((m.RecalcStyleDuration - before.RecalcStyleDuration) * 1000) / 8),
    insertCSS: ext.insertCSS ? ext.insertCSS.count : 0,
    cssKB: ext.insertCSS ? Math.round(ext.insertCSS.bytes / 1024) : 0,
    genericMsgs: ext['msg:cs:generic'] ? ext['msg:cs:generic'].count : 0,
    swMs: Object.entries(ext).filter(([k]) => k.startsWith('msg:')).reduce((a, [, c]) => a + c.totalMs, 0),
  };
}

async function main() {
  const hub = new Hub({ port: HUB_PORT });
  await hub.start();
  const browser = await launch();
  await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('background.js'), { timeout: 20000 });
  const sw = await (await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('background.js'))).worker();
  await sleep(1500);
  await sw.evaluate(async (port) => {
    const { settings = {} } = await chrome.storage.local.get('settings');
    settings.bridge = { enabled: true, url: `ws://127.0.0.1:${port}/extension`, allowWrite: true };
    await chrome.storage.local.set({ settings });
  }, HUB_PORT);
  await hub.waitForExtension(15000);
  for (const p of (await browser.pages())) if (p.url().startsWith('chrome-extension://')) await p.close();

  const scenarios = [
    ['off', async () => { await hub.call('setEnabled', { enabled: false }); }],
    ['default', async () => { await hub.call('setEnabled', { enabled: true }); for (const id of ANNOYANCES) await hub.call('setListEnabled', { id, enabled: false }); }],
    ['no-detect', async () => { await hub.call('setEnabled', { enabled: true }); await hub.call('setSettings', { settings: { autoDetect: false } }); }],
    ['+annoyances', async () => { await hub.call('setSettings', { settings: { autoDetect: true } }); for (const id of ANNOYANCES) await hub.call('setListEnabled', { id, enabled: true }); }],
  ];
  const rows = [];
  const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
  for (const [name, setup] of scenarios.filter(([n]) => !only || only.includes(n))) {
    await setup();
    await sleep(1500);
    for (const url of SITES) {
      for (let r = 0; r < ROUNDS; r++) {
        const res = await measure(browser, hub, url);
        rows.push({ scenario: name, site: new URL(url).hostname.replace(/^www\./, ''), ...res });
        console.error(`${name.padEnd(12)} ${new URL(url).hostname.padEnd(22)} task ${res.task}ms script ${res.script}ms style ${res.style}ms (${res.styleCount}x) layout ${res.layout}ms IDLE ${res.idleTaskPerSec}ms/s (style ${res.idleStylePerSec}) insertCSS ${res.insertCSS} (${res.cssKB}KB) sw ${Math.round(res.swMs)}ms load ${res.loadMs}ms`);
      }
    }
  }
  await browser.close();
  hub.close();
  console.log(JSON.stringify(rows));
}

main().catch((e) => { console.error(e); process.exit(1); });
