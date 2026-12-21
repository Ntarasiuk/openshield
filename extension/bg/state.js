// Persistent state (chrome.storage.local) with defaults.

export const DEFAULT_SETTINGS = {
  enabled: true,
  lists: {}, // listId -> boolean (overrides index.json defaultEnabled)
  youtube: {
    enabled: true,            // prune ad payloads (youtube-main.js)
    autoSkip: true,           // click skip / fast-forward leftover ads
    fastForward: true,
    dismissEnforcement: true, // remove the "ad blockers violate ToS" dialog
    extraPruneKeys: [],
    extraAdRenderers: [],
  },
  bridge: {
    enabled: false,
    url: 'ws://127.0.0.1:47823/extension',
    allowWrite: false, // agents may change filters/settings (always logged); the user turns this on
  },
  popupBlocking: true,      // close pop-up tabs matching $popup filters (known ad networks)
  popupGuard: true,         // block "click anywhere -> new tab" pop-ups/pop-unders from any site
  overlayGuard: true,       // remove invisible full-page click-catching ad layers
  logRequests: true,
  autoUpdate: true,         // refresh the bundled lists from their sources
  autoDetect: true,         // hide ads recognised by how they look and behave, without a list
  hideKinds: [],            // [{ kind, host }] prompts to hide by behaviour; host null = everywhere
  community: {              // shared fixes; off until the user picks a server
    enabled: false,
    url: '',
    publicKey: '',
  },
};

export async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return mergeDeep(structuredClone(DEFAULT_SETTINGS), settings || {});
}

export async function saveSettings(s) {
  await chrome.storage.local.set({ settings: s });
  return s;
}

export async function updateSettings(fn) {
  const s = await getSettings();
  const r = (await fn(s)) || s;
  await saveSettings(r);
  return r;
}

export async function get(key, fallback) {
  const o = await chrome.storage.local.get(key);
  return o[key] === undefined ? fallback : o[key];
}

export async function set(key, value) {
  await chrome.storage.local.set({ [key]: value });
}

function mergeDeep(base, over) {
  for (const [k, v] of Object.entries(over)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      base[k] = mergeDeep(base[k], v);
    } else {
      base[k] = v;
    }
  }
  return base;
}

let indexCache = null;
export async function getListIndex() {
  if (!indexCache) {
    try {
      indexCache = await (await fetch(chrome.runtime.getURL('rulesets/index.json'))).json();
    } catch {
      indexCache = [];
    }
  }
  return indexCache;
}

export function hostnameOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/** Normalize user input like "https://www.example.com/x" -> "example.com" */
export function normalizeHost(input) {
  let h = String(input || '').trim().toLowerCase();
  if (!h) return '';
  if (!/^[a-z]+:\/\//.test(h)) h = 'http://' + h;
  try {
    h = new URL(h).hostname;
  } catch {
    return '';
  }
  return h.replace(/^www\./, '');
}
