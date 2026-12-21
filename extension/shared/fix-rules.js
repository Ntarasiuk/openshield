// Pure logic behind "I see an ad" and "This site is broken": comparing page
// snapshots, narrowing down a culprit, and writing the smallest exception.

/**
 * Did hiding something damage the page? Snapshots come from detect.js health().
 * `hiddenText` / `hiddenControls` is what the hidden element itself held.
 */
export function damageFromHiding(before, after, hidden = {}) {
  const out = [];
  const text = before.text - (hidden.text || 0);
  if (text > 200 && after.text < text * 0.9) out.push('page text disappeared');
  if (before.mainText > 200 && after.mainText < (before.mainText - (hidden.text || 0)) * 0.9) out.push('main content disappeared');
  if (after.headings < before.headings - (hidden.headings || 0)) out.push('a heading disappeared');
  const controls = before.controls - (hidden.controls || 0);
  if (controls >= 5 && after.controls < controls * 0.85) out.push('buttons or links disappeared');
  if (after.videos < before.videos - (hidden.videos || 0)) out.push('a video disappeared');
  if (after.blank && !before.blank) out.push('the page went blank');
  if (after.scrollLocked && !before.scrollLocked) out.push('scrolling stopped working');
  return out;
}

/** What works with blocking off (`off`) but not with it on (`on`)? Ignores normal load-to-load variation. */
export function brokenCompared(on, off) {
  const out = [];
  if (!on || !off) return out;
  if (on.blank && !off.blank) out.push('page is blank');
  const lost = (a, b, min) => b - a >= min && a < b * 0.6;
  if (lost(on.mainText, off.mainText, 300) || lost(on.text, off.text, 500)) out.push('text is missing');
  if (lost(on.images, off.images, 4)) out.push('images are missing');
  if (lost(on.controls, off.controls, 8)) out.push('buttons or links are missing');
  if (on.playable < off.playable) out.push('a video does not load');
  if (on.scrollLocked && !off.scrollLocked) out.push('the page cannot scroll');
  if (on.wall && !off.wall) out.push('the site asks to turn off the ad blocker');
  if (on.spinner && !off.spinner) out.push('the page is stuck loading');
  return out;
}

/**
 * Smallest subset of `items` for which `works(subset)` is still true (ddmin).
 * `works(items)` must already be known true. Stops when budget.left hits 0 and
 * returns the smallest set proven so far.
 */
export async function minimize(items, works, budget = { left: 30 }) {
  let set = items;
  let n = 2;
  while (set.length > 1) {
    const size = Math.ceil(set.length / n);
    const chunks = [];
    for (let i = 0; i < set.length; i += size) chunks.push(set.slice(i, i + size));
    let next = null;
    for (const c of chunks) {
      if (budget.left <= 0) return set;
      budget.left--;
      if (await works(c)) { next = { set: c, n: 2 }; break; }
    }
    // With two chunks, each complement is the other chunk: already tried.
    if (!next && chunks.length > 2) {
      for (const c of chunks) {
        if (budget.left <= 0) return set;
        budget.left--;
        const rest = set.filter((x) => !c.includes(x));
        if (await works(rest)) { next = { set: rest, n: Math.max(n - 1, 2) }; break; }
      }
    }
    if (next) { set = next.set; n = next.n; } else if (size === 1) return set; else n = Math.min(n * 2, set.length);
  }
  return set;
}

const TYPE = {
  script: 'script', image: 'image', stylesheet: 'stylesheet', xmlhttprequest: 'xmlhttprequest', sub_frame: 'subdocument',
  media: 'media', font: 'font', ping: 'ping', websocket: 'websocket', object: 'object', other: 'other',
};

/** The narrowest reusable exception for one blocked request, limited to one site. */
export function exceptionFor({ url, type, initiator }, site) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (!/^(https?|wss?):$/.test(u.protocol) || !TYPE[type]) return null;
  // Stop at the first part that changes between releases or visits.
  const segs = u.pathname.split('/').slice(1);
  let path = '';
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (/[a-f0-9]{12,}|\d{6,}|[^\w.~%@+-]/i.test(s) || path.length + s.length > 100) { path += '/'; break; }
    path += '/' + s;
  }
  let from = site;
  try {
    const h = new URL(initiator).hostname.replace(/^www\./, '');
    if (h && h !== site && !h.endsWith('.' + site)) from = h; // a request made by an embedded frame
  } catch { /* no initiator */ }
  return `@@||${u.host}${path || '/'}$${TYPE[type]},domain=${from}`;
}
