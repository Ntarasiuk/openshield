import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { compileFilterList, compileFilterListAsync, parseFilter, preprocessList, networkToDNR, usesScriptlet, SCRIPTLET_ALIASES } from '../extension/shared/filter-compiler.js';
import { diffList, applyCosmeticPatch, updateInterval, withoutScriptlets } from '../extension/shared/list-delta.js';
import { CosmeticEngine } from '../extension/shared/cosmetic-engine.js';

const build = (lines, o = { trusted: true }) => { const c = compileFilterList(lines.join('\n'), o); c.rules.forEach((r, i) => { r.id = i + 1; }); return c; };
const strip = (rules) => rules.map(({ id, ...r }) => JSON.stringify(r)).sort();
// Everything an update may change. Scriptlets always stay as packaged.
const withPackaged = (b, a) => ({ ...b, hostScriptlets: a.hostScriptlets, hostScriptletExceptions: a.hostScriptletExceptions });
const norm = (c) => JSON.parse(JSON.stringify(c, (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : Array.isArray(v) ? [...v].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)) : v)));

const OLD = ['||a.com^', '||b.com^', '/old/ad.js$script', '##.gone', '##.stay', 'x.com##.p', 'x.com##+js(aopr, foo)', 'y.com##+js(aopr, bar)', 'z.*##+js(aopr, ent)', '||pop.com^$popup'];
const NEW = ['||a.com^', '||c.com^', '/new/ad.js$script', '##.stay', '##.fresh', 'x.com##.q', 'x.com##+js(aopr, foo)', 'x.com##+js(aopr, foo2)', 'sub.y.com##+js(aopr, baz)', 'z.*##+js(aopr, ent2)', '||pop2.com^$popup'];

test('delta applied to the old build gives exactly the new build', () => {
  const a = build(OLD); const b = build(NEW);
  const d = diffList(a.rules, a.cosmetic, b);
  const off = new Set(d.rules.disable);
  assert.deepEqual(strip([...a.rules.filter((r) => !off.has(r.id)), ...d.rules.add]), strip(b.rules));
  assert.deepEqual(norm(applyCosmeticPatch(structuredClone(a.cosmetic), JSON.parse(JSON.stringify(d.cosmetic)))), norm(withPackaged(b.cosmetic, a.cosmetic)));
  const same = diffList(a.rules, a.cosmetic, build(OLD));
  assert.deepEqual(same.rules, { disable: [], add: [] });
  assert.deepEqual(same.cosmetic, { arrays: {}, maps: {} });
});

test('delta round-trips on real lists', { skip: !fs.existsSync('lists-cache/ubo-filters.txt') }, () => {
  const text = fs.readFileSync('lists-cache/ubo-filters.txt', 'utf8');
  const lines = text.split('\n');
  const a = build(lines.filter((_, i) => i % 41)); const b = build(lines.filter((_, i) => i % 37));
  const d = diffList(a.rules, a.cosmetic, b);
  const off = new Set(d.rules.disable);
  assert.ok(off.size && d.rules.add.length);
  assert.deepEqual(strip([...a.rules.filter((r) => !off.has(r.id)), ...d.rules.add]), strip(b.rules));
  assert.deepEqual(norm(applyCosmeticPatch(structuredClone(a.cosmetic), d.cosmetic)), norm(withPackaged(b.cosmetic, a.cosmetic)));
});

test('downloads cannot add, change or remove scriptlets', () => {
  const packaged = build([...OLD, 'x.com#@#+js(aopr, off)']);
  const text = [...NEW, 'evil.com##+js(rpnt, script, a, b)', "evil.com#%#//scriptlet('set-constant', 'a', 'true')", 'x.com#@#+js()', 'e.*##+js(aopr, x)', 'evil.com,~sub.evil.com##+js(aopr, x)', '||new.com^', 'evil.com##.ad'];
  for (const trusted of [false, true]) {
    const down = compileFilterList(text.join('\n'), { scriptlets: false, trusted });
    assert.deepEqual(down.cosmetic.hostScriptlets, {});
    assert.deepEqual(down.cosmetic.hostScriptletExceptions, {});
    assert.ok(down.cosmetic.hostHide['evil.com'] && JSON.stringify(down.rules).includes('new.com'), 'blocking and hiding still arrive');
    const d = diffList(packaged.rules, packaged.cosmetic, down);
    assert.ok(!('scriptlets' in d));
    assert.ok(!JSON.stringify(d).includes('criptlet'));
    const after = applyCosmeticPatch(structuredClone(packaged.cosmetic), d.cosmetic);
    assert.deepEqual(after.hostScriptlets, packaged.cosmetic.hostScriptlets);
    assert.deepEqual(after.hostScriptletExceptions, packaged.cosmetic.hostScriptletExceptions);
  }
});

test('scriptlets saved by an older version are not used', () => {
  const c = build(OLD).cosmetic;
  const old = { arrays: {}, maps: { hostScriptlets: { 'evil.com': [['trusted-create-html', 'body', 'x']], 'z.*': null }, hostHide: { 'n.com': ['.n'] } } };
  const after = applyCosmeticPatch(structuredClone(c), old);
  assert.deepEqual(after.hostScriptlets, c.hostScriptlets);
  assert.deepEqual(after.hostHide['n.com'], ['.n']);
  const e = new CosmeticEngine();
  e.add(withoutScriptlets(c));
  assert.deepEqual(e.scriptletsFor('x.com'), []);
  assert.ok(e.forHost('x.com').css.includes('.p') || e.forHost('x.com').css.includes('.stay'));
});

test('every download is compiled with scriptlets off', () => {
  // The only compile calls allowed to keep scriptlets: the build and the user's own filters.
  const src = (f) => fs.readFileSync(new URL('../extension/bg/' + f, import.meta.url), 'utf8');
  for (const f of ['updater.js', 'community.js', 'engine.js']) {
    for (const [call] of src(f).matchAll(/compileFilterList(Async)?\([^;]*;/g)) assert.ok(/scriptlets: false/.test(call) || /trusted: true/.test(call) && f === 'engine.js', `${f}: ${call}`);
  }
  assert.equal(src('engine.js').match(/trusted: true/g).length, 1);
});

test('async compile matches sync', async () => {
  assert.deepEqual(await compileFilterListAsync(OLD.join('\n'), { trusted: true }), compileFilterList(OLD.join('\n'), { trusted: true }));
});

test('update interval honours Expires within 6-24 h', () => {
  const H = 3600_000;
  assert.equal(updateInterval('! Expires: 8 hours'), 8 * H);
  assert.equal(updateInterval('! Expires: 1 hour'), 6 * H);
  assert.equal(updateInterval('! Expires: 5 days (update frequency)'), 24 * H);
  assert.equal(updateInterval('||x.com^'), 24 * H);
});

test('options after a plain path are parsed as options', () => {
  const r = networkToDNR(parseFilter('/js/ads.js$script,domain=a.com|b.com')).rule;
  assert.equal(r.condition.urlFilter, '/js/ads.js');
  assert.deepEqual(r.condition.resourceTypes, ['script']);
  assert.deepEqual(r.condition.initiatorDomains, ['a.com', 'b.com']);
  assert.equal(networkToDNR(parseFilter('/ad[0-9]+\\?ref=/$script')).rule.condition.regexFilter, 'ad[0-9]+\\?ref=');
  assert.equal(networkToDNR(parseFilter('/ads\\.js$/')).rule.condition.regexFilter, 'ads\\.js$');
  for (const re of ['/a(?=b)/', '/a(?!b)/', '/(?<=a)b/', '/(?<!a)b/']) assert.ok(networkToDNR(parseFilter(re)).error, re);
});

test('!#if blocks keep only the branch for Chrome MV3', () => {
  const t = ['a', '!#if env_firefox', 'ff', '!#else', 'notff', '!#endif', '!#if env_chromium && !cap_html_filtering', 'cr', '!#if env_mobile', 'mob', '!#endif', '!#endif', 'z'].join('\n');
  assert.deepEqual(preprocessList(t).split('\n'), ['a', 'notff', 'cr', 'z']);
});

test('scriptlet arguments: quotes and escaped commas', () => {
  const call = (s) => parseFilter(`a.com##+js(${s})`).call.slice(1);
  assert.deepEqual(call(`trusted-rpfr, '"adSlots"', '"no_ads"', player?`), ['"adSlots"', '"no_ads"', 'player?']);
  assert.deepEqual(call(`rpnt, script, "wall":true, "wall":false`), ['script', '"wall":true', '"wall":false']);
  assert.deepEqual(call(`trusted-replace-xhr-response, '/,"a":1/g', ',"b"', /x`), ['/,"a":1/g', ',"b"', '/x']);
  assert.deepEqual(call('nostif, /a{2\\,4}/, , x'), ['/a{2,4}/', '', 'x']);
});

test('trusted scriptlets need a trusted list', () => {
  const l = 'a.com##+js(rpnt, script, a, b)';
  assert.equal(Object.keys(compileFilterList(l).cosmetic.hostScriptlets).length, 0);
  assert.equal(Object.keys(compileFilterList(l, { trusted: true }).cosmetic.hostScriptlets).length, 1);
  assert.ok(usesScriptlet(l));
  assert.ok(usesScriptlet('a.com##+js(aopr, x)'));
  assert.ok(!usesScriptlet('a.com#@#+js(aopr, x)') && !usesScriptlet('a.com##.x'));
});

test('every scriptlet name maps to an implementation', () => {
  const src = fs.readFileSync(new URL('../extension/shared/scriptlets.js', import.meta.url), 'utf8');
  for (const n of new Set(Object.values(SCRIPTLET_ALIASES))) assert.ok(src.includes(`    '${n}'(`), n);
});
