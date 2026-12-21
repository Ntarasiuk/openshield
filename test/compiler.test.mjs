import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileFilterList, explainFilter, parseFilter, networkToDNR } from '../extension/shared/filter-compiler.js';

const dnr = (line) => networkToDNR(parseFilter(line));

test('basic domain block', () => {
  const r = dnr('||ads.example.com^');
  assert.equal(r.rule.action.type, 'block');
  assert.equal(r.rule.condition.urlFilter, '||ads.example.com^');
});

test('options map to DNR conditions', () => {
  const r = dnr('||cdn.x.com/ad.js$script,third-party,domain=a.com|~b.a.com');
  assert.deepEqual(r.rule.condition.resourceTypes, ['script']);
  assert.equal(r.rule.condition.domainType, 'thirdParty');
  assert.deepEqual(r.rule.condition.initiatorDomains, ['a.com']);
  assert.deepEqual(r.rule.condition.excludedInitiatorDomains, ['b.a.com']);
});

test('exceptions and important priorities', () => {
  assert.equal(dnr('@@||good.com^').rule.action.type, 'allow');
  assert.equal(dnr('@@||good.com^$document').rule.action.type, 'allowAllRequests');
  assert.ok(dnr('||bad.com^$important').rule.priority > dnr('@@||bad.com^').rule.priority);
});

test('redirect, removeparam, csp', () => {
  assert.equal(dnr('||x.com/gpt.js$script,redirect=googletagservices_gpt.js').rule.action.redirect.extensionPath, '/resources/googletagservices_gpt.js');
  assert.deepEqual(dnr('$removeparam=utm_source').rule.action.redirect.transform.queryTransform.removeParams, ['utm_source']);
  assert.equal(dnr('||x.com^$csp=script-src none').rule.action.type, 'modifyHeaders');
});

test('refuses overly broad filters', () => {
  assert.ok(dnr('*').error);
  assert.ok(dnr('$third-party').error);
  assert.ok(dnr('||x.com^$popup').error);
  assert.equal(parseFilter('||x.com^$popup').popup, true);
});

test('hosts file lines', () => {
  assert.equal(dnr('0.0.0.0 tracker.net').rule.condition.urlFilter, '||tracker.net^');
  assert.equal(parseFilter('0.0.0.0 localhost').kind, 'comment');
  assert.equal(parseFilter('# a comment').kind, 'comment');
});

test('cosmetic parsing', () => {
  const g = parseFilter('##.ad-banner');
  assert.equal(g.type, 'hide');
  assert.equal(g.domains.include.length, 0);
  const s = parseFilter('example.com,~sub.example.com##div[id^="ad"]');
  assert.deepEqual(s.domains.include, ['example.com']);
  assert.deepEqual(s.domains.exclude, ['sub.example.com']);
  assert.equal(parseFilter('example.com##div:has-text(Sponsored)').type, 'procedural');
  assert.equal(parseFilter('example.com##.x:style(opacity: 0 !important)').type, 'style');
  assert.equal(parseFilter('example.com#$#.x { display: none }').type, 'style');
  assert.equal(parseFilter('##div:has-text(ad)').kind, 'unsupported'); // generic procedural
});

test('scriptlets (uBO + AdGuard syntax)', () => {
  const u = parseFilter('example.com##+js(set-constant, ads.enabled, false)');
  assert.deepEqual(u.call, ['set-constant', 'ads.enabled', 'false']);
  const a = parseFilter("example.com#%#//scriptlet('ubo-aopr.js', 'adblock')");
  assert.deepEqual(a.call, ['abort-on-property-read', 'adblock']);
  assert.equal(parseFilter('example.com##+js(unknown-thing)').kind, 'unsupported');
  assert.equal(parseFilter('example.com##+js(nostif, a\\, b)').call[1], 'a, b');
});

test('list compile groups domains and honors badfilter', () => {
  const list = [
    '! comment',
    '||a.com^',
    '||b.com^',
    '||sub.b.com^',
    '||c.com^$third-party',
    '||d.com^',
    '||d.com^$badfilter',
    '##.ad',
    '#@#.ad',
    '##.banner-ad',
    'site.com##.promo',
    'site.com#@#.banner-ad',
    '@@||site.com^$generichide',
    'site.com##+js(aopr, adblock)',
  ].join('\n');
  const { rules, cosmetic } = compileFilterList(list);
  const grouped = rules.find((r) => r.condition.requestDomains && !r.condition.domainType);
  assert.deepEqual(grouped.condition.requestDomains, ['a.com', 'b.com']);
  assert.ok(rules.some((r) => r.condition.domainType === 'thirdParty'));
  assert.ok(!JSON.stringify(rules).includes('d.com'));
  assert.deepEqual(cosmetic.generic, ['.banner-ad']);
  assert.deepEqual(cosmetic.hostHide['site.com'], ['.promo']);
  assert.deepEqual(cosmetic.hostUnhide['site.com'], ['.banner-ad']);
  assert.deepEqual(cosmetic.generichide, ['site.com']);
  assert.deepEqual(cosmetic.hostScriptlets['site.com'], [['abort-on-property-read', 'adblock']]);
});

test('explainFilter is human readable', () => {
  assert.match(explainFilter('||ads.com^').message, /Blocks/);
  assert.match(explainFilter('x.com##.ad').message, /Hides.*x\.com/);
  assert.equal(explainFilter('##^script:has-text(x)').ok, false);
});
