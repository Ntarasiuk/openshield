import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { minimize, exceptionFor, brokenCompared, damageFromHiding } from '../extension/shared/fix-rules.js';
import { parseRequest, EXAMPLES } from '../extension/shared/intents.js';
import { explainFilter } from '../extension/shared/filter-compiler.js';
import { filterProblem, cleanFix, needsReview, verifyText } from '../extension/shared/share-policy.js';
import { createStore, networkOf } from '../server/fixes-server.mjs';

test('minimize finds one culprit, and pairs that are only bad together', async () => {
  const items = Array.from({ length: 40 }, (_, i) => i);
  let tests = 0;
  const need = (...n) => async (s) => { tests++; return n.every((x) => s.includes(x)); };
  assert.deepEqual(await minimize(items, need(27)), [27]);
  assert.ok(tests <= 12, `${tests} tests`);
  assert.deepEqual(await minimize(items, need(3, 31), { left: 100 }), [3, 31]);
  const partial = await minimize(items, need(3, 31), { left: 3 });
  assert.ok(partial.includes(3) && partial.includes(31), 'running out of budget still returns a working set');
});

test('exceptions are narrow and valid', () => {
  const f = exceptionFor({ url: 'https://cdn.player.com/v2/embed.js?id=99', type: 'script', initiator: 'https://www.news.com' }, 'news.com');
  assert.equal(f, '@@||cdn.player.com/v2/embed.js$script,domain=news.com');
  assert.equal(exceptionFor({ url: 'https://a.com/js/8f3a9c2b1d4e5f60/app.js', type: 'script', initiator: 'https://b.com' }, 'b.com'), '@@||a.com/js/$script,domain=b.com');
  assert.match(exceptionFor({ url: 'https://a.com/x.js', type: 'script', initiator: 'https://player.net' }, 'b.com'), /domain=player\.net$/);
  assert.equal(exceptionFor({ url: 'data:text/js,1', type: 'script' }, 'b.com'), null);
  assert.ok(explainFilter(f).ok);
});

test('page comparison ignores normal variation and catches real damage', () => {
  const ok = { text: 5000, mainText: 3000, images: 20, controls: 80, playable: 1, videos: 1, headings: 5, scrollLocked: false, wall: false, blank: false };
  assert.deepEqual(brokenCompared({ ...ok, text: 4200, images: 15, controls: 70 }, ok), []);
  assert.deepEqual(brokenCompared({ ...ok, mainText: 100 }, ok), ['text is missing']);
  assert.deepEqual(brokenCompared({ ...ok, scrollLocked: true, wall: true }, ok).length, 2);
  assert.deepEqual(damageFromHiding(ok, { ...ok, text: 4900 }, { text: 100 }), []);
  assert.ok(damageFromHiding(ok, { ...ok, text: 3000, mainText: 1200 }, { text: 100 }).length);
  assert.deepEqual(damageFromHiding(ok, { ...ok, videos: 0 }, {}), ['a video disappeared']);
});

test('plain-English requests', () => {
  const p = (t, host) => parseRequest(t, { host });
  assert.equal(p('hide Shorts').host, 'youtube.com');
  assert.deepEqual([p('no newsletter pop-ups anywhere').kind, p('no newsletter pop-ups anywhere').host], ['newsletter', null]);
  assert.deepEqual([p('no newsletter popups on this site', 'www.a.com').kind, p('no newsletter popups on this site', 'www.a.com').host], ['newsletter', 'a.com']);
  assert.equal(p('hide posts about crypto on reddit').host, 'reddit.com');
  assert.equal(p('block tracker.example.com').filters[0], '||tracker.example.com^');
  assert.equal(p('allow ads on nytimes.com').pause, true);
  assert.deepEqual(p('hide the sidebar on this site', 'a.com').words, ['sidebar']);
  assert.equal(p('hide things here').ok, false);
  assert.equal(p('').ok, false);
  for (const t of [...EXAMPLES, 'hide posts with "a.b(c" on x', 'hide videos about C++ on youtube', 'hide AI overviews', 'hide chat bubbles']) {
    const r = p(t, 'news.com');
    assert.ok(r.ok, t);
    for (const f of r.filters || []) assert.ok(explainFilter(f).ok, `${t}: ${f}`);
  }
});

test('shared fixes can only hide or allow things on their own site', () => {
  const bad = (f, h = 'news.com') => assert.ok(filterProblem(f, h), `should refuse ${f}`);
  const good = (f, h = 'news.com') => assert.equal(filterProblem(f, h), null, f);
  good('news.com##.sponsored-card'); good('www.news.com##div:has(> iframe[src*="//ads.net/"])'); good('news.com#@#.promo');
  good('@@||cdn.player.com/v2/embed.js$script,domain=news.com');
  bad('##.sponsored-card'); bad('bank.com##.login'); bad('news.com,bank.com##.x'); bad('com##.x', 'com'); bad('co.uk##.x', 'co.uk');
  bad('news.com##body'); bad('news.com##main'); bad('news.com##div'); bad('news.com##div:has(p)'); bad('news.com##div:not(.x)'); bad('news.com##*'); bad('news.com##.a, main'); bad('news.com###root');
  bad('news.com##+js(set-constant, a, 1)'); bad('news.com#@#+js()'); bad('news.com##body:style(display:none)');
  bad('||bank.com^'); bad('||bank.com^$domain=news.com'); bad('@@||ads.net^'); bad('@@||ads.net/x.js$script'); bad('@@*$domain=news.com'); bad('@@||ads.net/x.js$script,domain=bank.com');
  bad('@@||news.com/$document,domain=news.com'); bad('@@||a.com/x.js$redirect=noop.js,domain=news.com');
  bad('news.com##.x\n||evil.com^');
  assert.deepEqual(cleanFix({ kind: 'ad', host: 'news.com', filters: ['news.com##.b', 'news.com##.a'], url: 'https://news.com/private', title: 'x' }),
    { kind: 'ad', host: 'news.com', filters: ['news.com##.a', 'news.com##.b'] });
  assert.equal(needsReview({ kind: 'ad', filters: ['news.com##.a'] }), false);
  assert.equal(needsReview({ kind: 'ad', filters: ['@@||a.com/x$script,domain=news.com'] }), true);
});

test('server publishes after independent confirmations, never auto-publishes exceptions, signs its feed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fixes-'));
  try {
    const s = await createStore(dir, { needed: 3 });
    const fix = { kind: 'ad', host: 'news.com', filters: ['news.com##.sponsored-card'] };
    const feed = async () => JSON.parse(JSON.parse(await s.feed()).payload).fixes;
    s.submit(fix, '10.1.1.5'); s.submit(fix, '10.1.1.6'); s.submit(fix, '10.1.1.7');
    assert.equal((await feed()).length, 0, 'one network counts once');
    s.submit(fix, '10.1.2.5');
    assert.equal(s.submit(fix, '::ffff:10.1.3.5').state, 'published');
    assert.deepEqual((await feed()).map((f) => f.host), ['news.com']);
    const exc = { kind: 'site', host: 'news.com', filters: ['@@||ads.net/x.js$script,domain=news.com'] };
    let r;
    for (let i = 0; i < 10; i++) r = s.submit(exc, `10.${i}.0.1`);
    assert.equal(r.state, 'waiting');
    // Approved from another process while this one runs
    const other = await createStore(dir);
    assert.equal(other.publicKey, s.publicKey);
    other.decide(r.id, 'published');
    assert.equal((await feed()).length, 2);
    s.decide(r.id, 'rejected');
    s.submit(exc, '10.99.0.1');
    assert.equal((await feed()).length, 1, 'a rejected fix stays out');
    assert.throws(() => s.submit({ ...fix, filters: ['##.x'] }, '10.1.1.1'));
    const { payload, signature } = JSON.parse(await s.feed());
    assert.ok(await verifyText(payload, signature, s.publicKey));
    assert.ok(!(await verifyText(payload.replace('news', 'bank'), signature, s.publicKey)));
    assert.ok(!fs.readFileSync(path.join(dir, 'fixes.json'), 'utf8').includes('10.1.'), 'no addresses on disk');
    assert.equal(fs.statSync(path.join(dir, 'keys.json')).mode & 0o077, 0, 'key file is private');
  } finally { fs.rmSync(dir, { recursive: true }); }
  assert.equal(networkOf('2001:db8:1:2::5'), networkOf('2001:db8:1:ffff::1'));
  assert.notEqual(networkOf('2001:db8:1::5'), networkOf('2001:db8:2::5'));
});
