// Agent bridge: the extension dials OUT to a local hub
// (agent/hub.mjs, started by the MCP server or `npm run hub`).
// Protocol: JSON over WebSocket.
//   hub -> ext   { id, method, params }
//   ext -> hub   { id, result } | { id, error }
//   ext -> hub   { type: 'hello', ... } on connect, { type: 'ping' } every 20s

let ws = null;
let state = 'off'; // off | connecting | connected | error
let lastError = '';
let retryTimer = null;
let pingTimer = null;
let backoff = 1000;
let handler = null;
let currentUrl = '';
let lastConnected = 0;
let hubInfo = null;

/** The hub must be on this computer; no other address is ever contacted. */
export function isLocalHub(url) {
  try { const u = new URL(url); return u.protocol === 'ws:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname); } catch { return false; }
}

export function bridgeStatus() {
  return { state, url: currentUrl, lastError, lastConnected, hub: hubInfo };
}

export function configureBridge({ enabled, url }, onCall) {
  handler = onCall;
  if (!enabled) { disconnect(); currentUrl = ''; state = 'off'; return; }
  if (!isLocalHub(url)) { disconnect(); currentUrl = ''; state = 'error'; lastError = 'The hub address must be on this computer (ws://127.0.0.1).'; return; }
  if (ws && currentUrl === url && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  disconnect();
  currentUrl = url;
  connect();
}

function disconnect() {
  clearTimeout(retryTimer);
  clearInterval(pingTimer);
  retryTimer = null;
  if (ws) {
    ws.onclose = null;
    try { ws.close(); } catch { /* ignore */ }
    ws = null;
  }
}

function scheduleRetry() {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(connect, backoff);
  backoff = Math.min(backoff * 2, 5000);
}

function connect() {
  if (!currentUrl) return;
  state = 'connecting';
  let sock;
  try {
    sock = new WebSocket(currentUrl);
  } catch (e) {
    state = 'error';
    lastError = String(e.message || e);
    scheduleRetry();
    return;
  }
  ws = sock;
  sock.onopen = () => {
    state = 'connected';
    lastError = '';
    backoff = 1000;
    lastConnected = Date.now();
    const m = chrome.runtime.getManifest();
    sock.send(JSON.stringify({ type: 'hello', role: 'extension', name: m.name, version: m.version, extensionId: chrome.runtime.id }));
    clearInterval(pingTimer);
    // Regular traffic also keeps the MV3 service worker alive while connected.
    pingTimer = setInterval(() => {
      if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ type: 'ping', t: Date.now() }));
    }, 20000);
  };
  sock.onmessage = async (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg && msg.type === 'hub-info') { hubInfo = { root: msg.root, version: msg.version, controllers: msg.controllers }; return; }
    if (!msg || msg.id === undefined || !msg.method) return;
    try {
      const result = await handler(msg.method, msg.params || {});
      sock.send(JSON.stringify({ id: msg.id, result: result === undefined ? null : result }));
    } catch (e) {
      sock.send(JSON.stringify({ id: msg.id, error: String((e && e.message) || e) }));
    }
  };
  sock.onerror = () => {
    lastError = 'Cannot reach hub at ' + currentUrl + ' (is the OpenShield MCP server / hub running?)';
  };
  sock.onclose = () => {
    clearInterval(pingTimer);
    if (ws === sock) ws = null;
    state = 'error';
    scheduleRetry();
  };
}

/** Called from an alarm: make sure we are (re)connecting after SW restarts. */
export function bridgeKick() {
  if (currentUrl && !ws && !retryTimer) connect();
}
