#!/usr/bin/env node
// Builds the website from site/pages into dist/site (plain HTML, no framework).
//   npm run build:site            then open it with: node tools/build-site.mjs --serve
// SITE_URL sets the public address (default: GitHub Pages).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'site');
const OUT = path.join(ROOT, 'dist/site');
const SITE = (process.env.SITE_URL || 'https://ntarasiuk.github.io/openshield/').replace(/\/*$/, '/');
const BASE = new URL(SITE).pathname;
const REPO = 'https://github.com/Ntarasiuk/openshield';
const SPONSOR = 'https://github.com/sponsors/Ntarasiuk';
const ZIP = `${REPO}/releases/latest/download/openshield.zip`;
// Counts visits to this website (never the extension). Sends nothing until the host is verified in AgentLens.
const ANALYTICS = `https://app.asktraffic.ai/c/${new URL(SITE).hostname.replace(/^www\./, '')}/s.js`;
// Set this once the extension is live in the Chrome Web Store; every install button follows.
const STORE = '';
const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const plain = (h) => h.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
/** First and last commit that touched a page, so the dates visitors and search engines see are true. */
const dates = (f) => {
  let log = [];
  try { log = execFileSync('git', ['log', '--format=%cI', '--', f], { cwd: ROOT }).toString().trim().split('\n').filter(Boolean); } catch { /* not a git checkout */ }
  return { date: log[0] || now, published: log.at(-1) || now };
};
const now = new Date().toISOString().slice(0, 19) + 'Z';
const longDate = (d) => new Date(d.slice(0, 10)).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const byline = (p) => `<p class="by">By <a href="https://github.com/Ntarasiuk">Nathan Tarasiuk</a>, who makes OpenShield. Updated <time datetime="${p.date}">${longDate(p.date)}</time></p>`;

const vars = {
  base: BASE, site: SITE, repo: REPO, sponsor: SPONSOR, zip: ZIP, version,
  install: STORE || `${BASE}install/`, installLabel: STORE ? 'Add to Chrome' : 'Install OpenShield',
  // The home page's main buttons: the store once there is one, until then the zip with the steps next to it.
  getIt: STORE ? `<a class="btn" href="${STORE}">Add to Chrome</a> <a class="quiet" href="${REPO}">See the source code</a>`
    : `<a class="btn" href="${ZIP}">Download for Chrome</a> <a class="quiet" href="#install">How to install it</a>`,
  storeNote: STORE ? '' : `<p>OpenShield is waiting for review in the Chrome Web Store. Until it’s there, download the zip and add it to Chrome yourself. That takes about two minutes.</p>
<p class="act"><a class="btn" href="${ZIP}">Download OpenShield ${version}</a></p>`,
  moveNote: STORE ? '' : `<h2>When it reaches the Chrome Web Store</h2>
<p>Chrome treats the store version as a separate extension, so your filters won’t move by themselves. Save them under <b>Settings → Backup</b>, install from the store, restore the backup there, and remove this copy.</p>`,
};
const fill = (s) => s.replace(/\{\{(\w+)\}\}/g, (_, k) => { if (!(k in vars)) throw new Error(`Unknown {{${k}}}`); return vars[k]; });

const NAV = [['install/', 'Install'], ['filter-syntax/', 'Filter syntax'], ['ai-agents/', 'AI agents'], ['privacy/', 'Privacy']];

function jsonld(page) {
  const url = SITE + page.path;
  const person = { '@type': 'Person', '@id': `${SITE}#author`, name: 'Nathan Tarasiuk', url: 'https://github.com/Ntarasiuk' };
  const graph = [person, { '@type': 'WebSite', '@id': `${SITE}#website`, url: SITE, name: 'OpenShield', description: 'Open source ad blocker for Chrome', publisher: { '@id': person['@id'] }, inLanguage: 'en' }];
  const app = {
    '@type': 'SoftwareApplication', '@id': `${SITE}#app`, name: 'OpenShield', alternateName: 'OpenShield: Open Source Ad Blocker', url: SITE,
    applicationCategory: 'BrowserApplication', operatingSystem: 'Chrome 123 or newer on Windows, macOS, Linux and ChromeOS', softwareVersion: version,
    description: 'Open source Chrome extension that blocks ads, trackers, pop-ups and YouTube ads. Every filter is editable, and AI agents can control it over MCP.',
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' }, isAccessibleForFree: true, license: 'https://www.gnu.org/licenses/gpl-3.0.html',
    downloadUrl: STORE || ZIP, installUrl: STORE || `${SITE}install/`, screenshot: `${SITE}img/popup.webp`, image: `${SITE}img/icon.png`,
    author: { '@id': person['@id'] }, sameAs: [REPO], softwareHelp: `${SITE}install/`,
    featureList: ['Blocks ads, trackers and malware sites', 'Removes YouTube video, feed and banner ads', 'Stops pop-ups and click hijacking', 'Editable Adblock Plus and uBlock Origin filter syntax', 'Finds and undoes the rule that breaks a site', 'MCP server for AI agents'],
  };
  if (!page.path) graph.push(app, { '@type': 'SoftwareSourceCode', name: 'OpenShield', codeRepository: REPO, programmingLanguage: 'JavaScript', license: app.license, author: { '@id': person['@id'] }, targetProduct: { '@id': app['@id'] } });
  graph.push({
    '@type': page.type || 'WebPage', '@id': `${url}#page`, url, [page.type ? 'headline' : 'name']: page.h1 || page.title, description: page.description, inLanguage: 'en',
    isPartOf: { '@id': `${SITE}#website` }, about: { '@id': app['@id'] }, dateModified: page.date, image: `${SITE}img/og.png`,
    ...(page.type ? { datePublished: page.published, author: { '@id': person['@id'] }, publisher: { '@id': person['@id'] } } : {}),
  });
  if (page.path) graph.push({ '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'OpenShield', item: SITE }, { '@type': 'ListItem', position: 2, name: page.crumb, item: url }] });
  // Questions are read from the page itself, so the data can't say something visitors don't see.
  const qa = [...page.body.matchAll(/<details[^>]*>\s*<summary>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/g)];
  if (qa.length) graph.push({ '@type': 'FAQPage', '@id': `${url}#faq`, mainEntity: qa.map(([, q, a]) => ({ '@type': 'Question', name: plain(q), acceptedAnswer: { '@type': 'Answer', text: plain(a) } })) });
  return JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replace(/</g, '\\u003c');
}

function render(page) {
  const url = SITE + page.path;
  const nav = NAV.map(([p, t]) => `<a href="${BASE}${p}"${page.path === p ? ' aria-current="page"' : ''}>${t}</a>`).join('');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(page.title)}</title>
<meta name="description" content="${esc(page.description)}">
${page.noindex ? '<meta name="robots" content="noindex">' : `<link rel="canonical" href="${url}">
<meta name="robots" content="index, follow, max-snippet:-1, max-image-preview:large">`}
${page.path || page.noindex ? '' : '<meta name="msvalidate.01" content="0929D049D2B43D3F0EB2E4A997C4FA0B">\n'}<meta property="og:type" content="${page.type ? 'article' : 'website'}">
<meta property="og:site_name" content="OpenShield">
<meta property="og:title" content="${esc(page.title)}">
<meta property="og:description" content="${esc(page.description)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${SITE}img/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="OpenShield, an open source ad blocker for Chrome">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#1b4db3">
<link rel="icon" type="image/png" sizes="48x48" href="${BASE}img/icon48.png">
<link rel="apple-touch-icon" href="${BASE}img/icon.png">
<link rel="preload" href="${BASE}figtree.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${BASE}site.css">
<script type="application/ld+json">${jsonld(page)}</script>
</head>
<body class="${page.path ? 'doc' : 'home'}">
<a class="skip" href="#main">Skip to content</a>
<header class="top"><div class="wrap">
<a class="brand" href="${BASE}"><img src="${BASE}img/icon48.png" width="28" height="28" alt="">OpenShield</a>
<nav aria-label="Main">${nav}<a href="${REPO}">GitHub</a></nav>
</div></header>
<main id="main">
${page.type ? page.body.replace('</h1>', `</h1>\n${byline(page)}`) : page.body}
</main>
<footer><div class="wrap">
<div><p><b>OpenShield</b> is free software under the GPL, version 3 or later. Made by <a href="https://github.com/Ntarasiuk">Nathan Tarasiuk</a>.</p>
<p>Not affiliated with Google, YouTube, uBlock Origin, AdGuard, EasyList or Anthropic.</p></div>
<nav aria-label="More pages"><a href="${BASE}install/">Install</a><a href="${BASE}filter-syntax/">Filter syntax</a><a href="${BASE}ai-agents/">AI agents</a><a href="${BASE}block-youtube-ads/">YouTube ads</a><a href="${BASE}ublock-origin-alternative/">uBlock Origin alternatives</a><a href="${BASE}privacy/">Privacy policy</a><a href="${REPO}/issues">Report a problem</a><a href="${SPONSOR}">Sponsor OpenShield</a></nav>
</div></footer>
${page.path ? '' : `<script src="${BASE}demo.js" defer></script>\n`}<script src="${ANALYTICS}" defer></script>
</body>
</html>
`;
}

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, 'img'), { recursive: true });
fs.cpSync(path.join(SRC, 'assets'), OUT, { recursive: true });
const icon = (n) => path.join(ROOT, 'extension/icons', n);
fs.copyFileSync(icon('icon48.png'), path.join(OUT, 'img/icon48.png'));
fs.copyFileSync(icon('icon128.png'), path.join(OUT, 'img/icon.png'));
for (const f of ['figtree.woff2', 'OFL.txt']) fs.copyFileSync(path.join(ROOT, 'extension/shared/fonts', f), path.join(OUT, f));

const pages = fs.readdirSync(path.join(SRC, 'pages')).filter((f) => f.endsWith('.html')).map((f) => {
  const [, meta, body] = /^<!--(\{[\s\S]*?\})-->\n([\s\S]*)$/.exec(fs.readFileSync(path.join(SRC, 'pages', f), 'utf8'));
  const name = f.replace(/\.html$/, '');
  return { ...JSON.parse(meta), body: fill(body.trim()), path: name === 'index' ? '' : `${name}/`, name, ...dates(`site/pages/${f}`) };
});
for (const p of pages) {
  if (p.title.length > 65) console.warn(`! ${p.name}: title is ${p.title.length} characters`);
  if (p.description.length > 160) console.warn(`! ${p.name}: description is ${p.description.length} characters`);
  const file = p.name === '404' ? '404.html' : `${p.path}index.html`;
  fs.mkdirSync(path.dirname(path.join(OUT, file)), { recursive: true });
  fs.writeFileSync(path.join(OUT, file), render(p));
}
const live = pages.filter((p) => !p.noindex).sort((a, b) => (a.path > b.path ? 1 : -1));
fs.writeFileSync(path.join(OUT, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${live.map((p) => `<url><loc>${SITE}${p.path}</loc><lastmod>${p.date}</lastmod></url>`).join('\n')}\n</urlset>\n`);
fs.writeFileSync(path.join(OUT, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${SITE}sitemap.xml\n`);
fs.writeFileSync(path.join(OUT, 'llms.txt'), fill(fs.readFileSync(path.join(SRC, 'llms.txt'), 'utf8')));

// ---- every internal link and image must exist
let broken = 0;
for (const p of pages) {
  const html = render(p);
  for (const [, u] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
    if (!u.startsWith(BASE) && !u.startsWith('#')) continue;
    const [file, hash] = u.startsWith('#') ? [BASE + p.path, u.slice(1)] : u.split('#');
    const at = path.join(OUT, file.slice(BASE.length), file.endsWith('/') ? 'index.html' : '');
    if (u !== '#main' && !fs.existsSync(at) || (hash && hash !== 'main' && !fs.readFileSync(at, 'utf8').includes(`id="${hash}"`))) { console.error(`✗ ${p.name}: broken link ${u}`); broken++; }
  }
}
if (broken) process.exit(1);
console.log(`dist/site: ${pages.length} pages for ${SITE}`);

if (process.argv.includes('--serve')) {
  const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain', '.xml': 'application/xml' };
  const port = Number(process.env.PORT) || 4180;
  http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x').pathname;
    let f = path.normalize(path.join(OUT, u.startsWith(BASE) ? u.slice(BASE.length) : 'none'));
    if (f.startsWith(OUT) && fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
    const ok = f.startsWith(OUT) && fs.existsSync(f);
    res.writeHead(ok ? 200 : 404, { 'content-type': types[path.extname(ok ? f : '.html')] || 'application/octet-stream' });
    res.end(fs.readFileSync(ok ? f : path.join(OUT, '404.html')));
  }).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}${BASE}`));
}
