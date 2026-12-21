// Shared fixes: optional, off until the user enters a server and its key.
// Receiving: a signed feed, re-checked against share-policy.js on this side.
// Sending: only when the user presses Share, and only { kind, host, filters }.
import { get, set, getSettings, updateSettings } from './state.js';
import { syncAll } from './engine.js';
import { compileFilterList } from '../shared/filter-compiler.js';
import { cleanFix, verifyText } from '../shared/share-policy.js';

const EVERY = 6 * 3600e3;
const MAX_FIXES = 5000;

function checkUrl(url) {
  let u;
  try { u = new URL(url); } catch { throw new Error('Enter the server’s address.'); }
  const local = ['localhost', '127.0.0.1'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('The server address must start with https://');
  return u.origin + u.pathname.replace(/\/+$/, '');
}

export async function getCommunity() {
  const c = (await getSettings()).community;
  const st = await get('communityState', {});
  return { ...c, count: (st.fixes || []).length, updatedAt: st.time || null, checkedAt: st.checkedAt || null, error: st.error || null };
}

export async function setCommunity({ enabled, url, publicKey } = {}) {
  const cur = (await getSettings()).community;
  const next = { ...cur };
  if (url !== undefined) next.url = url ? checkUrl(url) : '';
  if (publicKey !== undefined) next.publicKey = String(publicKey).replace(/\s+/g, '');
  if (enabled !== undefined) next.enabled = !!enabled;
  if (next.enabled && (!next.url || !next.publicKey)) throw new Error('Enter the server’s address and public key first.');
  const moved = next.url !== cur.url || next.publicKey !== cur.publicKey;
  await updateSettings((s) => { s.community = next; });
  if (moved) { await set('communityState', {}); await set('compiled:community', null); }
  if (next.enabled) await syncCommunity({ force: true }); else await syncAll();
  return getCommunity();
}

export async function syncCommunity({ force = false } = {}) {
  const c = (await getSettings()).community;
  if (!c.enabled) return getCommunity();
  const st = await get('communityState', {});
  if (!force && Date.now() - (st.checkedAt || 0) < EVERY) return getCommunity();
  st.checkedAt = Date.now();
  try {
    const res = await fetch(`${c.url}/v1/feed`, { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`The server answered HTTP ${res.status}`);
    const { payload, signature } = await res.json();
    if (typeof payload !== 'string' || payload.length > 5_000_000) throw new Error('The server sent something unreadable');
    if (!(await verifyText(payload, signature, c.publicKey))) throw new Error('The feed isn’t signed with the key you entered, so it was ignored');
    const feed = JSON.parse(payload);
    // An old signed feed could bring back a fix that was withdrawn since.
    if (st.time && feed.time < st.time) throw new Error('The server sent an older feed than last time, so it was ignored');
    const fixes = [];
    for (const f of (feed.fixes || []).slice(0, MAX_FIXES)) { try { fixes.push(cleanFix(f)); } catch { /* not allowed here */ } }
    const compiled = compileFilterList(fixes.flatMap((f) => f.filters).join('\n'), { maxRegex: 0, scriptlets: false });
    await set('compiled:community', { rules: compiled.rules, cosmetic: compiled.cosmetic });
    Object.assign(st, { time: feed.time, fixes, error: null });
    await set('communityState', st);
    await syncAll();
  } catch (e) {
    st.error = e.name === 'TimeoutError' ? 'The server took too long to answer' : e instanceof TypeError ? 'Couldn’t reach the server' : String(e.message || e);
    await set('communityState', st);
  }
  return getCommunity();
}

/** Exactly what Share would send. */
export async function previewShare({ id }) {
  const f = (await get('fixes', [])).find((x) => x.id === id);
  if (!f) throw new Error('No such fix');
  if (f.undone) throw new Error('That fix is turned off.');
  if (f.removed?.length || Object.keys(f.extra || {}).length) throw new Error('This fix changes your own settings, so there is nothing to share.');
  return cleanFix(f);
}

export async function shareFix({ id }) {
  const c = (await getSettings()).community;
  if (!c.enabled) throw new Error('Turn on shared fixes first.');
  const body = await previewShare({ id });
  let res;
  try {
    res = await fetch(`${c.url}/v1/fixes`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(20000),
    });
  } catch { throw new Error('Couldn’t reach the server'); }
  const r = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(r.error || `The server answered HTTP ${res.status}`);
  const all = await get('fixes', []);
  const f = all.find((x) => x.id === id);
  if (f) { f.shared = Date.now(); await set('fixes', all); }
  return { ...r, sent: body };
}
