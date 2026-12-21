// Runs the scriptlets in a real Chrome page (no extension needed) and checks
// what the page's own code sees.   npm run test:scriptlets
import http from 'node:http';
import { launch } from './chrome.mjs';
import { runScriptlets } from '../extension/shared/scriptlets.js';

const M3U = '#EXTM3U\n#EXTINF:5,\nhttps://cdn.x/content1.ts\n#EXTINF:5,\nhttps://ads.x/ad1.ts\n#EXT-X-DISCONTINUITY\n#EXTINF:5,\nhttps://cdn.x/content2.ts\n#EXT-X-ENDLIST';
const MPD = '<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" mediaPresentationDuration="PT9S"><Period id="ad1" start="PT0S"><BaseURL>https://x/ad/1</BaseURL></Period><Period id="main"><BaseURL>https://x/main</BaseURL></Period></MPD>';
const FEED = { data: { items: [{ id: 1 }, { id: 2, is_promoted: true }, { id: 3 }], ads: { a: 1 } }, adPlacements: [1] };
const files = {
  '/feed.json': ['application/json', JSON.stringify(FEED)],
  '/lines.json': ['application/json', '{"data":{"category":"SPONSORED","node":{"id":1}}}\n{"data":{"category":"ORGANIC","node":{"id":2}}}'],
  '/live.m3u8': ['application/vnd.apple.mpegurl', M3U],
  '/v.mpd': ['application/dash+xml', MPD],
};
const server = http.createServer((q, r) => {
  const u = new URL(q.url, 'http://x');
  if (u.pathname === '/echo') { let b = ''; q.on('data', (c) => { b += c; }); q.on('end', () => { r.setHeader('content-type', 'application/json'); r.end(b); }); return; }
  const f = files[u.pathname];
  r.setHeader('content-type', f ? f[0] : 'text/html');
  if (u.pathname === '/tt') r.setHeader('content-security-policy', "require-trusted-types-for 'script'");
  r.end(f ? f[1] : `<!doctype html><title>t</title><body>${u.searchParams.get('body') || ''}</body>`);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const { browser } = await launch();

let failed = 0; let n = 0;
/** calls run at document start; expr is evaluated in the page afterwards */
async function t(name, calls, body, fn, want, { path = '/', wait = 0 } = {}) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.evaluateOnNewDocument(runScriptlets, calls);
  let got;
  try {
    await page.goto(`${base}${path}?body=${encodeURIComponent(body)}`, { waitUntil: 'load' });
    if (wait) await new Promise((r) => setTimeout(r, wait));
    got = await page.evaluate(fn);
  } catch (e) { got = 'ERROR ' + e.message; }
  await ctx.close();
  const ok = JSON.stringify(got) === JSON.stringify(want);
  n++; if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : `\n    got  ${JSON.stringify(got)}\n    want ${JSON.stringify(want)}`}`);
}
const xhr = `(u, type = '') => new Promise((r) => { const x = new XMLHttpRequest(); x.open('GET', u); x.responseType = type; x.onload = () => r(x.response); x.send(); })`;

await t('json-prune: paths, needles', [['json-prune', 'ads.a items.[].x', 'items']], '', () => [JSON.parse('{"ads":{"a":1,"b":2},"items":[{"x":1,"y":2}]}'), JSON.parse('{"ads":{"a":1}}')], [{ ads: { b: 2 }, items: [{ y: 2 }] }, { ads: { a: 1 } }]);
await t('json-prune: [-] removes the item', [['json-prune', 'l.[-].v.ad']], '', () => JSON.parse('{"l":[{"v":{"ad":1}},{"v":{}},{"v":{"ad":2}}]}'), { l: [{ v: {} }] });
await t('json-prune: [=] compares values', [['json-prune', 'l.[-].src.[=]./amazon/ m.[-].k.[=].spsr']], '', () => JSON.parse('{"l":[{"src":"www.amazon.x"},{"src":"ok"}],"m":[{"k":"spsr"},{"k":"z"}]}'), { l: [{ src: 'ok' }], m: [{ k: 'z' }] });
await t('json-prune-fetch-response', [['json-prune-fetch-response', 'adPlacements data.ads', '', 'propsToMatch', '/feed.json']], '', async () => { const r = await fetch('/feed.json'); return [r.url.endsWith('/feed.json'), Object.keys(await r.json()), r.ok]; }, [true, ['data'], true]);
await t('json-prune-fetch-response: other URLs untouched', [['json-prune-fetch-response', 'adPlacements', '', 'propsToMatch', '/other']], '', async () => Object.keys(await (await fetch('/feed.json')).json()), ['data', 'adPlacements']);
await t('json-prune-xhr-response with $ JSONPath', [['json-prune-xhr-response', '$.data.items[?(@.is_promoted==true)]', '', 'propsToMatch', 'feed']], '', `(${xhr})('/feed.json').then((x) => JSON.parse(x).data.items.map((i) => i.id))`, [1, 3]);
await t('xhr responseType=json', [['json-prune-xhr-response', 'adPlacements', '', 'propsToMatch', 'feed']], '', `(${xhr})('/feed.json','json').then((x) => Object.keys(x))`, ['data']);
await t('json-edit: uBO path + filter', [['json-edit', '..items.*[?.is_promoted]']], '', () => fetch('/feed.json').then((r) => r.json()).then((o) => o.data.items.map((i) => i.id)), [1, 3]);
await t('json-prune: JSONPath && || !', [['json-prune', '$..l[?(@.a && !@.keep || @.b==2)]'], ['json-prune', '$.[?(@.u&&@.v)].u']], '', () => JSON.parse('{"l":[{"a":1},{"a":1,"keep":1},{"b":2},{"b":3}],"m":{"u":1,"v":1},"n":{"u":1}}'), { l: [{ a: 1, keep: 1 }, { b: 3 }], m: { v: 1 }, n: { u: 1 } });
await t('json-edit: matches condition', [['json-edit', '.a', 'matches', '/^.{20,}/']], '', () => [JSON.parse('{"a":1}'), JSON.parse('{"a":1,"b":"aaaaaaaaaaaaaaaaaaa"}')], [{ a: 1 }, { b: 'aaaaaaaaaaaaaaaaaaa' }]);
await t('jsonl-edit-xhr-response', [['jsonl-edit-xhr-response', '.data[?.category=="SPONSORED"].node', 'propsToMatch', '/lines']], '', `(${xhr})('/lines.json').then((x) => x.split('\\n').map((l) => 'node' in JSON.parse(l).data))`, [false, true]);
await t('json-edit-fetch-request', [['json-edit-fetch-request', '$[?.op=="track"].*', 'propsToMatch', '/echo']], '', async () => { const f = (b) => fetch('/echo', { method: 'POST', body: JSON.stringify(b) }).then((r) => r.json()); return [await f({ op: 'track', a: 1 }), await f({ op: 'buy' })]; }, [{}, { op: 'buy' }]);
await t('trusted-edit-inbound-object: +=, =repl', [
  ['trusted-edit-inbound-object', 'JSON.stringify', '0', '[?.at][?.c.ua*="chan"].c[?.name=="WEB"]+={"screen":"X"}'],
  ['trusted-edit-inbound-object', 'JSON.stringify', '0', '[?.at][?.c.ua=/chan|x]/].ref=repl({"regex":"(?:#r)?$","replacement":"#r"})'],
], '', () => [JSON.parse(JSON.stringify({ at: 1, ref: 'u', c: { ua: 'chan', name: 'WEB' } })), JSON.stringify({ c: { ua: 'chan', name: 'WEB' } })], [{ at: 1, ref: 'u#r', c: { ua: 'chan', name: 'WEB', screen: 'X' } }, '{"c":{"ua":"chan","name":"WEB"}}']);
await t('trusted-replace-fetch-response', [['trusted-replace-fetch-response', '"adPlacements"', '"no_ads"', 'feed']], '', async () => Object.keys(await (await fetch('/feed.json')).json()), ['data', 'no_ads']);
await t('trusted-replace-xhr-response regex /g', [['trusted-replace-xhr-response', '/"id":(\\d)/g', '"n":$1', 'feed']], '', `(${xhr})('/feed.json').then((x) => (x.match(/"n":/g)||[]).length + ':' + (x.match(/"id":/g)||[]).length)`, '3:0');
await t('m3u-prune (fetch)', [['m3u-prune', '/ads\\.x/', '.m3u8']], '', async () => (await (await fetch('/live.m3u8')).text()).split('\n').filter((l) => /^http|DISC/.test(l)), ['https://cdn.x/content1.ts', 'https://cdn.x/content2.ts']);
await t('xml-prune: css, xpath and attributes', [['xml-prune', 'xpath(//*[name()="MPD"]/@mediaPresentationDuration | //*[name()="Period"][.//*[name()="BaseURL" and contains(text(),"/ad/")]])', '', '.mpd']], '', async () => { const x = await (await fetch('/v.mpd')).text(); return [x.includes('ad1'), x.includes('main'), x.includes('mediaPres')]; }, [false, true, false]);

const S = (js) => `<script>${js}</script>`;
await t('trusted-replace-node-text edits a script before it runs', [['trusted-replace-node-text', 'script', '"wall":true', '"wall":false']], S('window.cfg = {"wall":true}'), () => window.cfg, { wall: false });
await t('  … under Trusted Types', [['trusted-replace-node-text', 'script', '"wall":true', '"wall":false']], S('window.cfg = {"wall":true}'), () => window.cfg, { wall: false }, { path: '/tt' });
await t('  … with a condition', [['trusted-replace-node-text', 'script', '/true/g', 'false', 'condition', 'pick']], S('window.a = true') + S('window.pick = true'), () => [window.a, window.pick], [true, false]);
await t('trusted-replace-argument', [['trusted-replace-argument', 'Number', '0', 'json:"7"', 'condition', '/^179/']], '', () => [Number('1790'), Number('5')], [7, 5]);
await t('trusted-replace-argument: empty = undefined', [['trusted-replace-argument', 'String.prototype.includes', '0', '', 'condition', 'ads']], '', () => ['my ads'.includes('ads'), 'my ads'.includes('my')], [false, true]);
await t('trusted-replace-outbound-text', [['trusted-replace-outbound-text', 'String.prototype.trim', 'iframe', 'nonframe']], '', () => [' iframe '.trim(), ' b '.trim()], ['nonframe', 'b']);
await t('trusted-suppress-native-method: abort + pattern', [['trusted-suppress-native-method', 'atob', '/^QUR/', 'abort']], '', () => { let e = 0; try { atob('QURT'); } catch { e = 1; } return [e, atob('aGk=')]; }, [1, 'hi']);
await t('trusted-suppress-native-method: object + element args', [['trusted-suppress-native-method', 'Node.prototype.contains', '{"className":"adsbygoogle"}', 'abort'], ['trusted-suppress-native-method', 'Element.prototype.append', '/HTMLIFrameElement/', 'prevent']], '', () => { const d = document.createElement('i'); d.className = 'adsbygoogle'; let e = 0; try { document.body.contains(d); } catch { e = 1; } document.body.append(document.createElement('iframe')); document.body.append(document.createElement('b')); return [e, document.body.contains(document.body), document.querySelectorAll('iframe').length, document.querySelectorAll('b').length]; }, [1, true, 0, 1]);
await t('trusted-prevent-dom-bypass', [['trusted-prevent-dom-bypass', 'Node.prototype.appendChild', 'JSON.parse']], '', () => { const f = document.createElement('iframe'); document.body.appendChild(f); return f.contentWindow.JSON.parse === JSON.parse; }, true);
await t('trusted-override-element-method', [['trusted-override-element-method', 'HTMLAnchorElement.prototype.click', 'a[target="_blank"]']], '<a id=a target=_blank href=#x></a><a id=b href=#y></a>', () => { document.getElementById('a').click(); const h = location.hash; document.getElementById('b').click(); return [h, location.hash]; }, ['', '#y']);
await t('trusted-set-constant: json, value, function', [['trusted-set-constant', 'a1', 'json:{"x":true}'], ['trusted-set-constant', 'a2', '{"value":[1,2]}'], ['trusted-set-constant', 'a3', 'json:5', 'as', 'function'], ['trusted-set-constant', 'document.visibilityState', 'json:"visible"']], '', () => [a1, a2, a3(), document.visibilityState], [{ x: true }, [1, 2], 5, 'visible']); // eslint-disable-line no-undef
await t('trusted-prevent-fetch: body + headers', [['trusted-prevent-fetch', 'ads.x', 'length:200', '{"headers":{"content-type":"text/javascript"}}']], '', async () => { const r = await fetch('https://ads.x/a.js'); return [r.headers.get('content-type'), (await r.text()).length, r.url]; }, ['text/javascript', 200, 'https://ads.x/a.js']);
await t('trusted-prevent-xhr: body', [['trusted-prevent-xhr', 'ads.x', '<VAST/>']], '', `(${xhr})('https://ads.x/vast')`, '<VAST/>');
await t('prevent-fetch: free text needs trusted', [['no-fetch-if', 'ads.x', 'evil()']], '', async () => (await fetch('https://ads.x/')).text(), '');
await t('prevent-fetch: method + url', [['no-fetch-if', 'url:/feed method:POST']], '', async () => (await (await fetch('/feed.json')).text()).length > 10, true);
await t('trusted-set-cookie', [['trusted-set-cookie', 'seen', 'a b|1', '1day'], ['trusted-set-cookie', 'gone', '', '0']], '', () => document.cookie, 'seen=a b|1');
await t('set-cookie-reload reloads exactly once', [['set-cookie-reload', 'ok', '1']], S('sessionStorage.n = (+sessionStorage.n || 0) + 1'), () => [document.cookie, sessionStorage.n], ['ok=1', '1'], { wait: 700 });
await t('trusted storage items', [['trusted-set-local-storage-item', 't', '$now$'], ['trusted-set-session-storage-item', 's', '{"a":1}']], '', () => [Math.abs(Date.now() - localStorage.t) < 1e4, sessionStorage.s], [true, '{"a":1}']);
await t('trusted-click-element: sequence, late element', [['trusted-click-element', '#a, #b:is(button, a)', '', '50']], S("window.c=[];document.addEventListener('click',e=>c.push(e.target.id));setTimeout(()=>{document.body.insertAdjacentHTML('beforeend','<button id=a></button><button id=b></button>')},300)"), () => window.c, ['a', 'b'], { wait: 1200 });
await t('trusted-click-element: unmet condition', [['trusted-click-element', '#a', 'cookie:nope']], '<button id=a onclick="window.hit=1"></button>', () => window.hit ?? 0, 0, { wait: 400 });
await t('trusted-set-attr', [['trusted-set-attr', 'ins', 'data-ad-status', 'filled']], '<ins></ins>', () => document.querySelector('ins').dataset.adStatus, 'filled');
await t('trusted-create-html', [['trusted-create-html', 'body', '<i id=made>x</i>']], '', () => document.getElementById('made')?.textContent, 'x');
await t('prevent-innerHTML', [['prevent-innerHTML', '#x', '/bad/']], '<div id=x></div><div id=y></div>', () => { x.innerHTML = 'bad'; const a = x.innerHTML; x.innerHTML = 'fine'; y.innerHTML = 'bad'; return [a, x.innerHTML, y.innerHTML]; }, ['', 'fine', 'bad']); // eslint-disable-line no-undef
await t('spoof-css', [['spoof-css', '.ad', 'display', 'block']], '<div class=ad style="display:none;color:red"></div><p style="display:none"></p>', () => { const s = getComputedStyle(document.querySelector('.ad')); return [s.display, s.getPropertyValue('display'), s.color, getComputedStyle(document.querySelector('p')).display]; }, ['block', 'block', 'rgb(255, 0, 0)', 'none']);
await t('prevent-dialog', [['prevent-dialog', ':has(.cookie)']], '<dialog id=a><b class=cookie></b></dialog><dialog id=b></dialog>', () => { a.showModal(); b.showModal(); return [a.open, b.open]; }, [false, true]); // eslint-disable-line no-undef
await t('prevent-canvas', [['prevent-canvas', '2d']], '', () => document.createElement('canvas').getContext('2d'), null);
await t('refresh-defuser', [['refresh-defuser']], S('sessionStorage.n = (+sessionStorage.n || 0) + 1') + '<meta http-equiv="refresh" content="1">', () => sessionStorage.n, '1', { wait: 1600 });
await t('disable-newtab-links', [['disable-newtab-links']], '<a id=a target=_blank href=/x>x</a>', () => { let p; addEventListener('click', (e) => { p = e.defaultPrevented; }); a.click(); return p; }, true); // eslint-disable-line no-undef
await t('evaldata-prune', [['evaldata-prune', 'ad']], '', () => window.eval('({ad:1,b:2})'), { b: 2 });
await t('popads, fingerprint2, alert stand-ins', [['popads-dummy'], ['fingerprint2'], ['alert-buster']], '', () => { alert(1); return [typeof PopAds, typeof Fingerprint2.get]; }, ['object', 'function']); // eslint-disable-line no-undef

await browser.close();
server.close();
console.log(`\n${n - failed}/${n} scriptlet checks passed`);
process.exit(failed ? 1 : 0);
