// Block counting from webRequest events, with a stand-in for Chrome's API.
import test from 'node:test';
import assert from 'node:assert/strict';

const session = {};
const ID = 'chrome-extension://self/';
let on;
const event = (name) => ({ addListener: (f) => { on[name] = f; } });
async function worker() {
  on = {};
  globalThis.chrome = {
    runtime: { getURL: (p) => ID + p },
    storage: { session: { get: async (k) => structuredClone(k in session ? { [k]: session[k] } : {}), set: async (o) => { Object.assign(session, structuredClone(o)); } } },
    webRequest: Object.fromEntries(['onBeforeRequest', 'onBeforeRedirect', 'onCompleted', 'onErrorOccurred'].map((n) => [n, event(n)])),
    tabs: { onRemoved: event('onRemoved') },
  };
  const m = await import(`../extension/bg/netlog.js?${Math.random()}`); // a fresh worker
  let total = 0;
  m.installNetLog(() => { total++; });
  await m.logReady;
  return { m, total: () => total };
}
const req = (requestId, url, type = 'script', tabId = 1) => ({ requestId, url, type, tabId, method: 'GET', frameId: 0, timeStamp: 1 });
const BLOCK = 'net::ERR_BLOCKED_BY_CLIENT';
const saved = () => new Promise((r) => setTimeout(r, 350));

test('counts each blocked request once, without the unpacked-only debug API', async () => {
  const { m, total } = await worker();
  on.onBeforeRequest(req('1', 'https://site.com/', 'main_frame'));
  on.onBeforeRequest(req('2', 'https://ads.net/a.js'));
  on.onErrorOccurred({ ...req('2', 'https://ads.net/a.js'), error: BLOCK });
  on.onErrorOccurred({ ...req('3', 'https://ads.net/b.js'), error: BLOCK }); // no onBeforeRequest seen
  on.onErrorOccurred({ ...req('4', 'https://down.net/'), error: 'net::ERR_FAILED' });
  on.onErrorOccurred({ ...req('5', 'https://ads.net/sw.js', 'script', -1), error: BLOCK });
  const l = m.getTabLog(1);
  assert.deepEqual([l.blocked, l.replaced, total()], [2, 0, 2]);
  assert.deepEqual(l.entries.map((e) => e.status), ['pending', 'blocked', 'blocked', 'net::ERR_FAILED']);
  // A stand-in is counted as replaced, never as blocked too
  const r = req('6', 'https://ads.net/gpt.js');
  on.onBeforeRequest(r);
  on.onBeforeRedirect({ ...r, redirectUrl: ID + 'resources/gpt.js' });
  on.onBeforeRedirect({ ...r, redirectUrl: ID + 'resources/gpt.js' });
  on.onErrorOccurred({ ...r, error: BLOCK });
  assert.deepEqual([m.getTabBlocked(1), m.getTabReplaced(1), total()], [2, 1, 2]);
  // A new page starts from zero
  on.onBeforeRequest(req('7', 'https://site.com/2', 'main_frame'));
  assert.deepEqual([m.getTabBlocked(1), m.getTabReplaced(1)], [0, 0]);
});

test('counts and stopped pop-ups survive the worker being put to sleep', async () => {
  let { m } = await worker();
  for (const tab of [1, 2, 3]) {
    on.onBeforeRequest(req('a' + tab, 'https://site.com/', 'main_frame', tab));
    on.onErrorOccurred({ ...req('b' + tab, 'https://ads.net/a.js', 'script', tab), error: BLOCK });
  }
  m.recordBlockedPopup(1, { url: 'https://pop.net/' });
  on.onRemoved(3);
  await saved();
  ({ m } = await worker());
  assert.deepEqual([m.getTabBlocked(1), m.getTabBlocked(2), m.getTabBlocked(3)], [1, 1, 0]);
  assert.equal(m.getBlockedPopups(1).length, 1);
  assert.equal(m.getTabLog(1).partial, true);
  on.onErrorOccurred({ ...req('c', 'https://ads.net/c.js'), error: BLOCK });
  assert.equal(m.getTabBlocked(1), 2);
  on.onBeforeRequest(req('d', 'https://other.com/', 'main_frame'));
  assert.deepEqual([m.getTabBlocked(1), m.getTabLog(1).partial, m.getBlockedPopups(1).length], [0, false, 0]);
});
