#!/usr/bin/env node
// Downloads every list in tools/lists.config.mjs, compiles it with the same
// compiler the extension uses at runtime, and writes:
//   extension/rulesets/<id>.json           DNR static ruleset
//   extension/rulesets/<id>.cosmetic.json  cosmetic + scriptlet data
//   extension/rulesets/index.json          list metadata for the UI
// and updates manifest.json's declarative_net_request.rule_resources.
//
//   npm run build             download (falls back to cache on failure)
//   npm run build:offline     use cached copies only

import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import LISTS from './lists.config.mjs';
import { compileFilterList } from '../extension/shared/filter-compiler.js';
import { staticScriptletMap } from '../extension/shared/list-delta.js';
import { buildRunnerFile, buildDataShard } from '../extension/shared/scriptlets.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT = path.join(ROOT, 'extension');
const OUT = path.join(EXT, 'rulesets');
const CACHE = path.join(ROOT, 'lists-cache');
const offline = process.argv.includes('--offline');
const SHARD_BYTES = 64 * 1024; // scriptlet data per shard (the runner is a separate shared file)

const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7).split(',');

async function fetchList(l) {
  if (l.file) return fs.readFile(path.join(ROOT, l.file), 'utf8');
  const cacheFile = path.join(CACHE, `${l.id}.txt`);
  if (!offline) {
    for (const url of [l.url, ...(l.mirrors || [])]) try {
      const res = await fetch(url, { headers: { 'user-agent': 'OpenShield-list-builder' }, signal: AbortSignal.timeout(60000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      await fs.writeFile(cacheFile, text);
      return text;
    } catch (e) {
      console.warn(`  ! download failed (${url}: ${e.message}); trying the next copy`);
    }
  }
  try {
    return await fs.readFile(cacheFile, 'utf8');
  } catch {
    return null;
  }
}

async function main() {
  await fs.mkdir(OUT, { recursive: true });
  await fs.mkdir(CACHE, { recursive: true });
  await fs.writeFile(path.join(OUT, 'scriptlet-runner.js'), buildRunnerFile(await fs.readFile(path.join(EXT, 'resources', 'google-ima.js'), 'utf8')));

  let previous = [];
  try { previous = JSON.parse(await fs.readFile(path.join(OUT, 'index.json'), 'utf8')); } catch { /* first build */ }

  const index = [];
  let totalEnabled = 0;
  for (const l of LISTS) {
    if (only && !only.includes(l.id)) {
      const prev = previous.find((p) => p.id === l.id);
      if (prev) index.push(prev);
      continue;
    }
    process.stdout.write(`• ${l.title}\n`);
    const text = await fetchList(l);
    if (text === null) {
      console.warn('  ! skipped (no copy available)');
      continue;
    }
    const t0 = Date.now();
    const { rules, cosmetic, stats, errors } = compileFilterList(text, { trusted: !!l.trusted, blockDocuments: !!l.blockDocuments });
    rules.forEach((r, i) => { r.id = i + 1; });
    await fs.writeFile(path.join(OUT, `${l.id}.json`), JSON.stringify(rules));
    await fs.writeFile(path.join(OUT, `${l.id}.cosmetic.json`), JSON.stringify(cosmetic));
    // Scriptlets -> small MAIN-world content scripts ("shards"), each
    // registered only for the hosts it contains. A page parses just the shard
    // that concerns it (tens of KB) instead of the whole list's map (up to MBs).
    // "example.*" scriptlets are injected on demand by the service worker
    // (registering them for every TLD would mean ~10x more patterns).
    const smap = staticScriptletMap(cosmetic);
    for (const f of await fs.readdir(OUT)) {
      if (f.startsWith(`${l.id}.scriptlets`) || f.startsWith(`${l.id}.sl-`)) await fs.rm(path.join(OUT, f), { force: true });
    }
    const shards = [];
    let cur = null;
    // Sort by reversed labels so a domain and its subdomains share a shard.
    const rev = (h) => h.split('.').reverse().join('.');
    for (const host of Object.keys(smap).sort((x, y) => (rev(x) < rev(y) ? -1 : 1))) {
      const size = host.length + JSON.stringify(smap[host]).length;
      if (!cur || cur.size + size > SHARD_BYTES) { cur = { map: {}, size: 0 }; shards.push(cur); }
      cur.map[host] = smap[host];
      cur.size += size;
    }
    const shardIndex = [];
    for (let i = 0; i < shards.length; i++) {
      const file = `${l.id}.sl-${i}.js`;
      await fs.writeFile(path.join(OUT, file), buildDataShard(shards[i].map));
      shardIndex.push({ file, hosts: Object.keys(shards[i].map) });
    }
    await fs.writeFile(path.join(OUT, `${l.id}.scriptlet-shards.json`), JSON.stringify(shardIndex));
    await fs.writeFile(path.join(CACHE, `${l.id}.unsupported.txt`),
      errors.map((e) => `${e.reason}\t${e.line}`).join('\n'));
    const genericCount = cosmetic.generic.length;
    const specificCount = Object.values(cosmetic.hostHide).reduce((a, v) => a + v.length, 0);
    const scriptletCount = Object.values(cosmetic.hostScriptlets).reduce((a, v) => a + v.length, 0);
    console.log(`  ${stats.lines} filters → ${rules.length} DNR rules (${stats.regex} regex), ` +
      `${genericCount} generic + ${specificCount} site cosmetic, ${scriptletCount} scriptlets, ` +
      `${stats.unsupported} unsupported  [${Date.now() - t0}ms]`);
    if (l.enabled) totalEnabled += rules.length;
    index.push({
      id: l.id, title: l.title, description: l.description, category: l.category,
      homepage: l.homepage || '', source: l.url || l.file, mirrors: l.mirrors || [], defaultEnabled: l.enabled,
      trusted: !!l.trusted, blockDocuments: !!l.blockDocuments, // the updater compiles with the same options
      sourceHash: crypto.createHash('sha256').update(text).digest('hex'),
      ruleCount: rules.length, filterCount: stats.lines, cosmeticCount: genericCount + specificCount,
      scriptletCount, scriptletShards: shardIndex.length,
      unsupportedCount: stats.unsupported, builtAt: new Date().toISOString(),
    });
  }

  await fs.writeFile(path.join(OUT, 'index.json'), JSON.stringify(index, null, 2));

  const manifestPath = path.join(EXT, 'manifest.json');
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  manifest.declarative_net_request = {
    rule_resources: index.map((l) => ({ id: l.id, enabled: l.defaultEnabled, path: `rulesets/${l.id}.json` })),
  };
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

  // Record where this copy lives so the Options page can show setup commands
  // with real paths (it can't read the filesystem itself).
  const realExec = fsSync.realpathSync(process.execPath);
  const nodePath = ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node']
    .find((p) => { try { return fsSync.realpathSync(p) === realExec; } catch { return false; } }) || process.execPath;
  await fs.writeFile(path.join(EXT, 'install-info.json'), JSON.stringify({
    root: ROOT, node: nodePath, mcpServer: path.join(ROOT, 'agent', 'mcp-server.mjs'), builtAt: new Date().toISOString(),
  }, null, 2) + '\n');

  console.log(`\nDone. ${index.length} lists, ${totalEnabled} DNR rules enabled by default.`);
  if (totalEnabled > 30000) {
    console.log('Note: above Chrome\'s 30k guaranteed static-rule minimum; Chrome grants more from a shared\n' +
      'pool (up to 330k) when available. If Chrome refuses, the Options page will show which lists failed.');
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
