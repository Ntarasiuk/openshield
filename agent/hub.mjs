#!/usr/bin/env node
// OpenShield hub: a tiny local relay between agents and the browser extension.
//
//   extension  --ws-->  ws://127.0.0.1:47823/extension   (the extension dials out)
//   agents     --ws-->  ws://127.0.0.1:47823/controller  (MCP server, CLI, scripts)
//   anything   --http-> POST http://127.0.0.1:47823/rpc   {"method": "...", "params": {...}}
//
// The first process to start owns the port; later ones (another MCP client,
// the CLI) automatically connect to it as controllers. Run standalone with
// `npm run hub`, or let agent/mcp-server.mjs start it for you.
//
// Security: binds to 127.0.0.1 only; rejects any request carrying a web
// page Origin (so websites in your browser cannot drive it) and checks the
// Host header (DNS-rebinding protection).

import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';

export const DEFAULT_PORT = Number(process.env.OPENSHIELD_PORT) || 47823;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = '1.0.0';
const NOT_CONNECTED =
  'The OpenShield extension is not connected. In Chrome: click the OpenShield icon → Settings → ' +
  'Agent control → turn on "Allow agent connections". (Is Chrome running with OpenShield installed?)';

const log = (...a) => { if (process.env.OPENSHIELD_DEBUG) console.error('[hub]', ...a); };

function originAllowed(origin, { extension }) {
  if (!origin) return !extension; // Node clients send no Origin; the extension always does
  if (!origin.startsWith('chrome-extension://')) return false;
  const pinned = process.env.OPENSHIELD_EXTENSION_ID;
  return !pinned || origin === `chrome-extension://${pinned}`;
}

function hostAllowed(host) {
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host || '');
}

export class Hub {
  constructor({ port = DEFAULT_PORT } = {}) {
    this.port = port;
    this.mode = null; // 'server' | 'client'
    this.ext = null;
    this.extInfo = null;
    this.controllers = new Set();
    this.pending = new Map();
    this.seq = 0;
    this.client = null;
    this.starting = null;
  }

  /** Become the hub, or connect to an existing one. */
  start() {
    if (!this.starting) {
      this.starting = this._listen().catch(async (e) => {
        if (e.code !== 'EADDRINUSE') throw e;
        await this._connectClient();
      }).finally(() => { this.starting = null; });
    }
    return this.starting;
  }

  // ------------------------------------------------------------ server mode

  _listen() {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => this._http(req, res));
      const wss = new WebSocketServer({ noServer: true, maxPayload: 50 * 1024 * 1024 });
      server.on('upgrade', (req, socket, head) => {
        const url = new URL(req.url, 'http://x');
        const isExt = url.pathname === '/extension';
        const isCtl = url.pathname === '/controller';
        if (!hostAllowed(req.headers.host) || (!isExt && !isCtl) || !originAllowed(req.headers.origin, { extension: isExt })) {
          socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
          socket.destroy();
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => (isExt ? this._onExtension(ws) : this._onController(ws)));
      });
      server.once('error', reject);
      server.listen(this.port, '127.0.0.1', () => {
        server.removeListener('error', reject);
        this.mode = 'server';
        this.server = server;
        log('listening on', this.port);
        resolve();
      });
    });
  }

  _onExtension(ws) {
    if (this.ext && this.ext !== ws) { try { this.ext.close(); } catch { /* ignore */ } }
    this.ext = ws;
    log('extension connected');
    ws.send(JSON.stringify({ type: 'hub-info', root: ROOT, version: VERSION, controllers: this.controllers.size }));
    ws.on('message', (data) => {
      let msg;
      try { msg = JSON.parse(data); } catch { return; }
      if (msg.type === 'hello') { this.extInfo = msg; return; }
      if (msg.type === 'ping') return;
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error !== undefined) p.reject(new Error(msg.error));
      else p.resolve(msg.result);
    });
    ws.on('close', () => {
      if (this.ext === ws) { this.ext = null; this.extInfo = null; }
      for (const [id, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error('Extension disconnected')); this.pending.delete(id); }
    });
  }

  _onController(ws) {
    this.controllers.add(ws);
    ws.on('message', async (data) => {
      let msg;
      try { msg = JSON.parse(data); } catch { return; }
      if (msg.id === undefined) return;
      try {
        const result = await this._callExtension(msg.method, msg.params, msg.timeoutMs);
        ws.send(JSON.stringify({ id: msg.id, result }));
      } catch (e) {
        ws.send(JSON.stringify({ id: msg.id, error: e.message }));
      }
    });
    ws.on('close', () => this.controllers.delete(ws));
  }

  async _http(req, res) {
    const send = (code, obj) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (!hostAllowed(req.headers.host) || req.headers.origin) return send(403, { error: 'forbidden' });
    const url = new URL(req.url, 'http://x');
    if (req.method === 'GET' && url.pathname === '/status') {
      return send(200, { hub: VERSION, root: ROOT, extensionConnected: !!this.ext, extension: this.extInfo, controllers: this.controllers.size });
    }
    if (req.method === 'POST' && url.pathname === '/rpc') {
      if (!/^application\/json/.test(req.headers['content-type'] || '')) return send(415, { error: 'Content-Type must be application/json' });
      let body = '';
      for await (const chunk of req) { body += chunk; if (body.length > 5e6) return send(413, { error: 'too large' }); }
      let msg;
      try { msg = JSON.parse(body); } catch { return send(400, { error: 'invalid JSON' }); }
      try {
        return send(200, { result: await this._callExtension(msg.method, msg.params, msg.timeoutMs) });
      } catch (e) {
        return send(502, { error: e.message });
      }
    }
    send(404, { error: 'not found. Use POST /rpc or GET /status' });
  }

  _callExtension(method, params = {}, timeoutMs = 30000) {
    if (!method || typeof method !== 'string') return Promise.reject(new Error('method required'));
    if (!this.ext || this.ext.readyState !== WebSocket.OPEN) return Promise.reject(new Error(NOT_CONNECTED));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`Timed out waiting for the extension (${method})`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ext.send(JSON.stringify({ id, method, params }));
    });
  }

  // ------------------------------------------------------------ client mode

  _connectClient() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${this.port}/controller`);
      ws.once('open', () => {
        this.mode = 'client';
        this.client = ws;
        log('connected to existing hub as controller');
        resolve();
      });
      ws.once('error', reject);
      ws.on('message', (data) => {
        let msg;
        try { msg = JSON.parse(data); } catch { return; }
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error !== undefined) p.reject(new Error(msg.error)); else p.resolve(msg.result);
      });
      ws.on('close', () => {
        if (this.client === ws) { this.client = null; this.mode = null; }
        for (const [id, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error('Hub connection closed')); this.pending.delete(id); }
      });
    });
  }

  /** Call an OpenShield API method in the browser. */
  async call(method, params = {}, timeoutMs = 30000) {
    if (!this.mode) await this.start();
    if (this.mode === 'server') return this._callExtension(method, params, timeoutMs);
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`Timed out (${method})`)); }, timeoutMs + 2000);
      this.pending.set(id, { resolve, reject, timer });
      this.client.send(JSON.stringify({ id, method, params, timeoutMs }));
    });
  }

  extensionConnected() {
    return this.mode === 'server' ? !!this.ext : null;
  }

  /** Wait (up to ms) for the extension to connect — it retries every few seconds. */
  async waitForExtension(ms = 8000) {
    if (this.mode !== 'server') return;
    const end = Date.now() + ms;
    while (!this.ext && Date.now() < end) await new Promise((r) => setTimeout(r, 200));
  }

  close() {
    try { this.client && this.client.close(); } catch { /* ignore */ }
    try { this.server && this.server.close(); } catch { /* ignore */ }
  }
}

// Standalone: `node agent/hub.mjs`
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const hub = new Hub();
  await hub.start();
  if (hub.mode !== 'server') {
    console.error(`Another OpenShield hub is already running on port ${hub.port}.`);
    process.exit(0);
  }
  console.error(`OpenShield hub listening on http://127.0.0.1:${hub.port}  (Ctrl+C to stop)`);
  console.error('Waiting for the extension… (Settings → Agent control → Allow agent connections)');
  const iv = setInterval(() => {
    if (hub.ext && !hub._announced) { hub._announced = true; console.error('✓ Extension connected'); }
    if (!hub.ext && hub._announced) { hub._announced = false; console.error('✗ Extension disconnected'); }
  }, 500);
  process.on('SIGINT', () => { clearInterval(iv); hub.close(); process.exit(0); });
}
