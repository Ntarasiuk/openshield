#!/usr/bin/env node
// Builds the ZIP to upload to the Chrome Web Store: dist/openshield.zip
//
//   npm run build && npm run package
//
// Files are copied to dist/extension first, so nothing specific to this computer
// (install-info.json, Chrome's _metadata) can slip in, and the copy is checked.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scanFile } from './scan-private.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT = path.join(ROOT, 'extension');
const DIST = path.join(ROOT, 'dist');
const OUT = path.join(DIST, 'extension');
const SKIP = (rel) => rel === 'install-info.json' || rel.split(path.sep).some((p) => p.startsWith('_') || p.startsWith('.'));

const fail = (m) => { console.error(`✗ ${m}`); process.exitCode = 1; };
const walk = (dir, base = dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  return e.isDirectory() ? walk(p, base) : [path.relative(base, p)];
}).sort();

fs.rmSync(OUT, { recursive: true, force: true });
for (const rel of walk(EXT).filter((r) => !SKIP(r))) {
  fs.mkdirSync(path.dirname(path.join(OUT, rel)), { recursive: true });
  fs.copyFileSync(path.join(EXT, rel), path.join(OUT, rel));
}
fs.copyFileSync(path.join(ROOT, 'LICENSE'), path.join(OUT, 'LICENSE.txt'));

// ---- checks
const m = JSON.parse(fs.readFileSync(path.join(OUT, 'manifest.json'), 'utf8'));
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
if (m.version !== pkg.version) fail(`manifest version ${m.version} is not package.json version ${pkg.version}`);
if (m.name.length > 75) fail('name is longer than 75 characters');
if (m.description.length > 132) fail('description is longer than 132 characters');
if (m.key || m.update_url) fail('manifest must not contain "key" or "update_url"');

const named = [m.background.service_worker, m.options_page, m.action.default_popup, ...Object.values(m.icons),
  ...m.content_scripts.flatMap((c) => c.js), ...m.declarative_net_request.rule_resources.map((r) => r.path), 'rulesets/scriptlet-runner.js'];
for (const f of named) if (!fs.existsSync(path.join(OUT, f))) fail(`missing ${f}${f.startsWith('rulesets/') ? ' (run npm run build first)' : ''}`);

const files = walk(OUT);
for (const f of files) {
  const buf = fs.readFileSync(path.join(OUT, f));
  if (buf.includes(ROOT) || buf.includes(os.homedir() + path.sep)) fail(`${f} contains a path on this computer`);
  // Filter lists name thousands of other sites' paths and selectors, which look like ours but aren't.
  if (!f.startsWith('rulesets/')) for (const hit of scanFile(f, buf)) fail(hit);
  if (/\.html$/.test(f) && /<script[^>]+src=["']?(?:https?:)?\/\//i.test(fs.readFileSync(path.join(OUT, f), 'utf8'))) fail(`${f} loads a script from the web`);
}
const rules = m.declarative_net_request.rule_resources.filter((r) => r.enabled)
  .reduce((n, r) => { try { return n + JSON.parse(fs.readFileSync(path.join(OUT, r.path), 'utf8')).length; } catch { return n; } }, 0);
if (rules > 30000) fail(`${rules} rules on by default; Chrome guarantees only 30,000`);

if (!process.exitCode) {
  const zip = path.join(DIST, 'openshield.zip');
  fs.rmSync(zip, { force: true });
  execFileSync('zip', ['-X', '-q', '-9', zip, ...files], { cwd: OUT });
  console.log(`${path.relative(ROOT, zip)}: version ${m.version}, ${files.length} files, ${(fs.statSync(zip).size / 1e6).toFixed(1)} MB, ${rules} rules on by default`);
}
