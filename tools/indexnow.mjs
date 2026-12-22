#!/usr/bin/env node
// Tells the engines that share IndexNow (indexnow.org/searchengines.json) which pages changed
// in the last two days; --all sends every page. Runs after each website deploy. The key is
// public by design: it only proves that whoever sends the list can also put a file on the site.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const SITE = (process.env.SITE_URL || 'https://ntarasiuk.github.io/openshield/').replace(/\/*$/, '/');
const key = fs.readdirSync(fileURLToPath(new URL('../site/assets', import.meta.url))).find((f) => /^[0-9a-f]{32}\.txt$/.test(f)).slice(0, -4);
// A new deploy can take a moment to show up, and engines reject a key they can't read.
for (let i = 0; ; i++) {
  const r = await fetch(`${SITE}${key}.txt`, { cache: 'no-store' });
  if (r.ok && (await r.text()).trim() === key) break;
  if (i === 12) throw new Error(`The key file isn't live: ${r.status}`);
  await new Promise((done) => setTimeout(done, 10000));
}
const xml = await (await fetch(`${SITE}sitemap.xml`)).text();
const all = [...xml.matchAll(/<loc>([^<]+)<\/loc><lastmod>([^<]+)</g)];
if (!all.length) throw new Error('The sitemap is empty');
const urlList = all.filter((m) => process.argv.includes('--all') || Date.now() - Date.parse(m[2]) < 2 * 864e5).map((m) => m[1]);
if (!urlList.length) { console.log('No pages changed'); process.exit(0); }
const body = JSON.stringify({ host: new URL(SITE).host, key, keyLocation: `${SITE}${key}.txt`, urlList });

let ok = 0;
// Engines pass submissions on to each other; asking each one covers a slow or failing relay.
for (const host of ['api.indexnow.org', 'www.bing.com', 'yandex.com', 'searchadvisor.naver.com', 'search.seznam.cz', 'indexnow.yep.com', 'indexnow.amazonbot.amazon']) {
  try {
    const r = await fetch(`https://${host}/indexnow`, { method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8' }, body, signal: AbortSignal.timeout(20000) });
    if (r.ok) ok++;
    console.log(`${r.ok ? '✓' : '✗'} ${host}: HTTP ${r.status}${r.ok ? '' : ` ${(await r.text()).slice(0, 200)}`}`);
  } catch (e) { console.log(`✗ ${host}: ${e.message}`); }
}
console.log(`${urlList.length} pages sent, ${ok} engines accepted`);
if (!ok) process.exit(1);
