// Talking to a page's detect.js: adding it, asking it things, waiting for a page to settle.
import { hostnameOf } from './state.js';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const siteOf = (url) => hostnameOf(url).replace(/^www\./, '');

export async function ask(tabId, type, data = {}) {
  let r;
  try {
    r = await chrome.tabs.sendMessage(tabId, { ...data, type }, { frameId: 0 });
  } catch (e) {
    throw new Error(`The page did not respond (${e.message}). Try reloading it.`);
  }
  if (r && r.error) throw new Error(r.error);
  return r;
}

export async function ensureDetector(tabId) {
  try {
    await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['content/detect.js'], injectImmediately: true });
  } catch (e) {
    throw new Error(`Can’t work on this page (${e.message}).`);
  }
}

export const showCard = (tabId, card) => ensureDetector(tabId).then(() => ask(tabId, 'detect:card', { card })).catch(() => {});

/** Reload a tab and wait until its content stops changing. Returns its health. */
export async function reloadAndSettle(tabId, { reload = true } = {}) {
  if (reload) {
    let listener;
    const loaded = new Promise((res) => {
      listener = (d) => { if (d.tabId === tabId && d.frameId === 0) res(); };
      chrome.webNavigation.onCompleted.addListener(listener);
    });
    await chrome.tabs.reload(tabId);
    await Promise.race([loaded, sleep(15000)]);
    chrome.webNavigation.onCompleted.removeListener(listener);
  }
  await ensureDetector(tabId);
  let prev = null;
  let steady = 0;
  for (let i = 0; i < 12; i++) {
    await sleep(i ? 500 : 900);
    const h = await ask(tabId, 'detect:health');
    const same = prev && Math.abs(h.text - prev.text) <= prev.text * 0.03 && h.images === prev.images && h.controls === prev.controls && h.playable === prev.playable;
    steady = same ? steady + 1 : 0;
    prev = h;
    if (steady >= 2 && !h.spinner) break;
  }
  return prev;
}
