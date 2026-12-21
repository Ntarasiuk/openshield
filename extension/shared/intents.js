// Plain-English rules: "hide Shorts", "no newsletter pop-ups anywhere",
// "hide posts about crypto on reddit". Runs locally; nothing is sent anywhere.
// parseRequest() only describes what would change. bg/fixer.js applies it.

const SITES = {
  youtube: 'youtube.com', reddit: 'reddit.com', twitter: 'x.com', x: 'x.com', facebook: 'facebook.com', instagram: 'instagram.com',
  linkedin: 'linkedin.com', tiktok: 'tiktok.com', twitch: 'twitch.tv', amazon: 'amazon.com', google: 'google.com', pinterest: 'pinterest.com',
  'hacker news': 'news.ycombinator.com', wikipedia: 'wikipedia.org', cnn: 'cnn.com', quora: 'quora.com', medium: 'medium.com', github: 'github.com',
};

// One post / video / result on each site, for "hide posts about ...".
const ITEMS = {
  'youtube.com': ['ytd-rich-item-renderer', 'ytd-video-renderer', 'ytd-compact-video-renderer', 'yt-lockup-view-model', 'ytd-grid-video-renderer'],
  'reddit.com': ['shreddit-post', 'article', '.thing.link'],
  'x.com': ['article[data-testid="tweet"]'],
  'facebook.com': ['div[role="article"]'],
  'linkedin.com': ['.feed-shared-update-v2'],
  'news.ycombinator.com': ['tr.athing'],
  'google.com': ['#rso .g', '#rso .MjjYud'],
};

const YT = (...sels) => ({ site: 'youtube.com', filters: sels.map((s) => `youtube.com##${s}`) });

/** Site features people ask for by name. */
const FEATURES = [
  { re: /\bshorts\b/, site: 'youtube.com', title: 'YouTube Shorts', ...YT('ytd-reel-shelf-renderer', 'ytd-rich-shelf-renderer[is-shorts]', 'grid-shelf-view-model:has(a[href^="/shorts/"])', 'ytd-guide-entry-renderer:has(a[title="Shorts"])', 'ytd-mini-guide-entry-renderer[aria-label="Shorts"]', 'ytd-rich-item-renderer:has(a[href^="/shorts/"])', 'ytd-video-renderer:has(a[href^="/shorts/"])') },
  { re: /\bcomments?\b/, site: 'youtube.com', title: 'YouTube comments', ...YT('ytd-comments') },
  { re: /\b(live )?chat\b/, site: 'youtube.com', title: 'YouTube live chat', ...YT('ytd-live-chat-frame', '#chat-container') },
  { re: /\b(end ?screens?|end ?cards?|video suggestions at the end)\b/, site: 'youtube.com', title: 'YouTube end screens', ...YT('.ytp-ce-element', '.ytp-endscreen-content') },
  { re: /\b(home ?(page|feed)|homepage)\b/, site: 'youtube.com', title: 'the YouTube home feed', ...YT('ytd-browse[page-subtype="home"] ytd-rich-grid-renderer') },
  { re: /\b(recommend\w*|suggest\w*|related|up next|sidebar)\b/, site: 'youtube.com', title: 'YouTube recommendations', ...YT('#related', 'ytd-watch-next-secondary-results-renderer') },
  { re: /\b(who to follow|follow suggestions)\b/, site: 'x.com', title: '“Who to follow”', filters: ['x.com##[aria-label="Who to follow"]'] },
  { re: /\b(trends|trending|what'?s happening)\b/, site: 'x.com', title: 'trends on X', filters: ['x.com##[aria-label="Timeline: Trending now"]'] },
  { re: /\breels\b/, site: 'instagram.com', title: 'Instagram Reels', filters: ['instagram.com##a[href="/reels/"]', 'instagram.com##article:has(a[href*="/reel/"])'] },
  { re: /\breels\b/, site: 'facebook.com', title: 'Facebook Reels', filters: ['facebook.com##[aria-label="Reels"]', 'facebook.com##a[href*="/reel/"]'] },
  { re: /\b(ai overviews?|ai answers?|ai results?)\b/, site: 'google.com', title: 'Google AI Overviews', filters: ['google.com##div[jscontroller]:has(> div h1:has-text(/^AI Overview/))', 'google.com##[data-subtree="aimc"]'] },
];

/** Things found on any site by how they look and behave (detect.js). */
export const KINDS = {
  newsletter: { title: 'newsletter and discount sign-up pop-ups', re: /\b(news ?letters?|e-?mail (sign|pop|capture)\w*|mailing lists?|sign ?-?up (pop|box|form|modal)\w*|subscribe (pop|box|form|modal)\w*|discount pop\w*|(\d+)?%? ?off pop\w*|email pop\w*)/ },
  appbanner: { title: '“open in the app” banners', re: /\b(app (banners?|prompts?|pop\w*|install\w*)|(open|use|get|download|install)( it)? (in )?(the |our )?app\b)/ },
  notifications: { title: '“turn on notifications” prompts', re: /\bnotifications?\b/ },
  survey: { title: 'survey and feedback pop-ups', re: /\b(surveys?|feedback (pop|form|box|request)\w*|rate us)\b/ },
};

const GENERIC = [
  { re: /\b(chat ?(widgets?|bubbles?|bots?|boxe?s?|buttons?|pop\w*|heads?)|live chat|support chat|intercom|drift)\b/, title: 'chat bubbles',
    selectors: ['#intercom-container', '.intercom-lightweight-app', '#hubspot-messages-iframe-container', '#drift-widget-container', '#drift-frame-controller', '#launcher[title*="messag" i]', 'iframe[title="Messaging window"]', '#tidio-chat', '#crisp-chatbox', '.crisp-client', 'iframe[title="chat widget"]', '#gorgias-chat-container', '#fc_frame', '#chat-widget-container', '#olark-wrapper', '.zsiq_floatmain', '#tawkchat-container'] },
  { re: /\b(share|social|sharing) ?(media )?(buttons?|bars?|icons?|links?)\b/, title: 'social share buttons',
    selectors: ['.addtoany_share_save_container', '.a2a_kit', '.sharethis-inline-share-buttons', '.sharethis-sticky-share-buttons', '.addthis_toolbox', '.addthis-smartlayers', '.share-buttons', '.social-share', '.social-sharing', '.shareaholic-share-buttons', '.ssba', '.heateor_sss_sharing_container', '.jp-sharing-input-touch', '.sharedaddy'] },
  { re: /\bcomments?( sections?)?\b/, title: 'comment sections', selectors: ['#disqus_thread', '#comments', '.comments-area', '.fb-comments', '#comment-section'] },
];

const LISTS = [
  { re: /\b(cookie|consent|gdpr|privacy) ?(banners?|pop\w*|notices?|walls?|prompts?|messages?|dialogs?|warnings?|bars?)?\b/, list: 'easylist-cookie', title: 'cookie banners' },
  { re: /\b(annoyances|all pop ?-?ups? and banners|everything annoying)\b/, list: 'ubo-annoyances', title: 'annoyances' },
];

const EVERYWHERE = /\b(everywhere|anywhere|on (all|any|every) (web)?(sites?|pages?)|on the (web|internet)|globally)\b/g;
const HERE = /\b(on|from|in|at) (this|the current) (web)?(site|page)\b|\b(on )?here\b/g;
const HIDE = /^(please )?(can you |could you |i want (you )?to |i don'?t want( to see)?|i'?m (sick|tired) of|i never want to see|hide|block|remove|kill|stop( showing( me)?)?|no( more)?|get rid of|turn off|disable|don'?t show( me)?|never show( me)?|delete|mute|filter out)\b/;
const SHOW = /^(please )?(show|unhide|allow|unblock|bring back|stop (hiding|blocking)|don'?t (hide|block)|let me see|enable|turn on)\b/;

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const siteName = (h) => h || 'every site';

/**
 * @param {string} text what the user typed
 * @param {{host?: string}} ctx site of the current tab
 * @returns {{ok:boolean, title?:string, host?:string|null, filters?:string[], kind?:string, list?:string, pause?:boolean,
 *            show?:boolean, words?:string[], needsPage?:boolean, reason?:string}}
 */
export function parseRequest(text, { host = '' } = {}) {
  const raw = String(text || '').trim().replace(/\s+/g, ' ');
  if (!raw) return { ok: false, reason: 'Type what you want to hide.' };
  if (raw.length > 200) return { ok: false, reason: 'Keep it to one short sentence.' };
  host = String(host || '').replace(/^www\./, '');
  let s = raw.toLowerCase().replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/[.!]+$/, '');

  const show = SHOW.test(s);
  // ---- where
  let scope; // undefined: not said, null: everywhere, string: a site
  const quoted = /"([^"]+)"/.exec(s);
  if (EVERYWHERE.test(s)) scope = null;
  s = s.replace(EVERYWHERE, ' ');
  if (HERE.test(s)) {
    if (!host) return { ok: false, reason: 'Open the site you mean first, then try again.' };
    scope = host;
  }
  s = s.replace(HERE, ' ');
  const names = Object.keys(SITES).sort((a, b) => b.length - a.length).map(esc).join('|');
  const on = new RegExp(`\\b(?:on|from|in|at) (?:the )?((?:[a-z0-9-]+\\.)+[a-z]{2,}|${names})(?: (?:site|website|app|homepage))?$`).exec(s.trim());
  if (on) { scope = SITES[on[1]] || on[1].replace(/^www\./, ''); s = s.trim().slice(0, on.index); }

  // ---- what
  let what = s.trim();
  for (let prev = ''; prev !== what;) { prev = what; what = what.replace(show ? SHOW : HIDE, '').trim(); }
  what = what.replace(/^(all|any|the|those|these|every|annoying|stupid|seeing|to|me|my) /g, '').replace(/^(all|any|the|those|these|annoying|stupid|of) /g, '').trim();
  if (!what && !scope) return { ok: false, reason: 'Say what to hide, for example “hide Shorts”.' };

  const done = (o) => ({ ok: true, show, host: scope === undefined ? o.host ?? null : scope, ...o, raw });
  const verb = show ? 'Show' : 'Hide';
  const at = (h) => (h ? ` on ${h}` : ' on every site');

  // "allow ads on example.com"
  if (/^(ads?|advert\w*|everything)$/.test(what) || (!what && scope)) {
    if (show || !what) {
      if (!scope) return { ok: false, reason: 'Say which site, for example “allow ads on example.com”.' };
      if (!show) return { ok: false, reason: `Say what to hide on ${scope}.` };
      return done({ title: `Pause OpenShield on ${scope}`, pause: true, host: scope });
    }
    return { ok: false, already: true, reason: 'Ads are already blocked. If one got through, use “I see an ad”.' };
  }

  // "block example.com"
  const dom = /^((?:[a-z0-9-]+\.)+[a-z]{2,})$/.exec(what);
  if (dom && !/\.(js|css|png|gif|jpe?g)$/.test(what)) {
    const d = dom[1].replace(/^www\./, '');
    const lim = scope ? `$domain=${scope}` : '';
    return done({ title: `${show ? 'Allow' : 'Block'} requests to ${d}${scope ? at(scope) : ''}`, filters: [`${show ? '@@' : ''}||${d}^${lim}`], direct: true });
  }

  // "hide posts about crypto on reddit"
  const topic = /^(?:(posts?|videos?|articles?|stories|story|results?|tweets?|items?|anything|things?|content|everything)) (?:about|with|mentioning|that (?:mentions?|says?|contains?)|containing|saying|tagged|from|by) (?:the word )?(.+)$/.exec(what);
  if (topic) {
    const word = (quoted ? quoted[1] : topic[2]).replace(/^"|"$/g, '').trim();
    const h = scope === undefined ? host || null : scope;
    if (word.length < 2) return { ok: false, reason: 'That word is too short.' };
    if (!h) return { ok: false, reason: 'Say which site, for example “hide posts about crypto on reddit”.' };
    const items = ITEMS[h] || ['article', '[role="article"]'];
    const filters = items.map((c) => `${h}##${c}:has-text(/(^|[^\\p{L}\\p{N}])${esc(word)}($|[^\\p{L}\\p{N}])/iu)`);
    return done({ title: `${verb} ${topic[1]} mentioning “${word}”${at(h)}`, filters, host: h });
  }

  // Named features of a site
  const target = scope === undefined ? null : scope;
  const feats = FEATURES.filter((f) => f.re.test(what));
  const named = Object.entries(SITES).find(([n]) => n.length > 1 && new RegExp(`\\b${n}\\b`).test(what));
  const feat = feats.find((f) => f.site === target || (target && target.endsWith('.' + f.site))) ||
    (target === null ? feats.find((f) => (named && named[1] === f.site) || f.site === host) : null) ||
    (scope === undefined || scope === null ? feats.find((f) => /shorts|reels|overviews/.test(String(f.re)) && (!named || named[1] === f.site)) : null);
  if (feat) return done({ title: `${verb} ${feat.title}`, filters: feat.filters, host: feat.site });

  for (const [kind, k] of Object.entries(KINDS)) if (k.re.test(what)) return done({ title: `${verb} ${k.title}${at(target)}`, kind });
  for (const l of LISTS) if (l.re.test(what) && !target) return done({ title: `${verb} ${l.title} on every site (${show ? 'turns off' : 'turns on'} a filter list)`, list: l.list, host: null });
  for (const g of GENERIC) {
    if (g.re.test(what) && !target) return done({ title: `${verb} ${g.title} on every site`, filters: g.selectors.map((x) => `##${x}`), host: null });
  }
  if (/^(pop ?-?ups?|pop ?-?unders?|new tabs?)$/.test(what)) {
    if (!show) return { ok: false, already: true, reason: 'Pop-ups are already blocked. For boxes inside a page, say which kind, for example “no newsletter pop-ups”.' };
    if (!target) return { ok: false, reason: 'Say which site should be allowed to open pop-ups.' };
    return done({ title: `Allow pop-ups on ${target}`, popups: true, host: target });
  }

  // Anything else on a specific site: look for it on the page.
  const h = scope === undefined ? host : scope;
  const words = what.replace(/["']/g, '').split(' ').filter((w) => w.length > 2 && !/^(the|and|that|this|section|box|part|area|thing|with|for|from)$/.test(w)).slice(0, 5);
  if (h && words.length && !show) return done({ title: `Hide “${what}”${at(h)}`, host: h, words, needsPage: true });
  if (show) return { ok: false, reason: 'To bring something back, undo it on the Fixes page.' };
  return { ok: false, reason: `I don’t know how to do that on ${siteName(h)} yet. Open a site that shows it and try again.` };
}

export const EXAMPLES = ['hide Shorts', 'no newsletter pop-ups anywhere', 'hide posts about crypto on reddit', 'hide the sidebar on this site', 'no cookie banners', 'hide chat bubbles everywhere', 'block example.com'];
