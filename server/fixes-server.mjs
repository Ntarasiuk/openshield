#!/usr/bin/env node
// Server for shared OpenShield fixes. No dependencies.
//
//   node server/fixes-server.mjs                 start (prints the public key)
//   node server/fixes-server.mjs review          list fixes waiting for a person
//   node server/fixes-server.mjs approve <id>    publish one
//   node server/fixes-server.mjs reject <id>     drop one, and keep it out
//
// Abuse protection
//  - share-policy.js limits a fix to hiding an element or allowing a request on
//    one named site. No scripts, no blocking, nothing that applies everywhere.
//  - A hiding fix is published once people on NEEDED different networks have
//    sent the same one.
//  - Anything that lets requests through always waits for a person, however
//    many people send it: an ad network would love to vote itself in.
//  - Clients only accept a feed signed with this server's private key.
//  - No IP address is stored, only a keyed hash that changes every month.
import http from 'node:http';
import { createHmac, randomBytes, createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync, renameSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanFix, needsReview, newKeys, signText } from '../extension/shared/share-policy.js';

const MAX_PENDING = 20000;

/** /24 for IPv4 and /48 for IPv6: one household or office counts once. */
export function networkOf(ip) {
  const v4 = /(\d+\.\d+\.\d+)\.\d+$/.exec(ip || '');
  if (v4) return v4[1];
  const [head, tail] = String(ip || '').split('::');
  const a = head ? head.split(':') : [];
  if (tail !== undefined) { const b = tail ? tail.split(':') : []; while (a.length + b.length < 8) a.push('0'); a.push(...b); }
  return a.slice(0, 3).map((x) => x.replace(/^0+(?=.)/, '')).join(':');
}

export async function createStore(dir, { needed = 3 } = {}) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, 'fixes.json');
  const keyFile = join(dir, 'keys.json');
  if (!existsSync(keyFile)) writeFileSync(keyFile, JSON.stringify({ ...await newKeys(), salt: randomBytes(32).toString('hex') }), { mode: 0o600 });
  const keys = JSON.parse(readFileSync(keyFile, 'utf8'));
  let db = { fixes: {} };
  let signed = null;
  let stamp = 0;
  const stampOf = () => (existsSync(file) ? statSync(file).mtimeMs : 0);
  // "approve" and "reject" run as separate commands, so pick up their changes.
  const load = () => { const s = stampOf(); if (s !== stamp) { db = JSON.parse(readFileSync(file, 'utf8')); stamp = s; signed = null; } };
  const save = () => { signed = null; writeFileSync(file + '.tmp', JSON.stringify(db), { mode: 0o600 }); renameSync(file + '.tmp', file); stamp = stampOf(); };
  const who = (ip) => createHmac('sha256', keys.salt).update(new Date().toISOString().slice(0, 7) + networkOf(ip)).digest('hex').slice(0, 20);
  const idOf = (f) => createHash('sha256').update(JSON.stringify([f.kind, f.host, f.filters])).digest('hex').slice(0, 12);

  return {
    publicKey: keys.publicKey,
    submit(input, ip) {
      const f = cleanFix(input);
      load();
      const id = idOf(f);
      let e = db.fixes[id];
      if (!e) {
        if (Object.values(db.fixes).filter((x) => x.state === 'waiting').length >= MAX_PENDING) throw new Error('Too many fixes are waiting. Try again later.');
        e = db.fixes[id] = { ...f, id, state: 'waiting', from: [], time: Date.now() };
      }
      const w = who(ip);
      if (!e.from.includes(w) && e.from.length < 50) e.from.push(w);
      if (e.state === 'waiting' && !needsReview(e) && e.from.length >= needed) { e.state = 'published'; e.published = Date.now(); }
      save();
      return { id, state: e.state === 'rejected' ? 'waiting' : e.state, confirmations: e.from.length, needed, review: needsReview(e) };
    },
    decide(id, state) {
      load();
      if (!Object.hasOwn(db.fixes, id)) throw new Error('No fix with that id');
      db.fixes[id].state = state;
      if (state === 'published') db.fixes[id].published = Date.now();
      save();
      return db.fixes[id];
    },
    waiting: () => { load(); return Object.values(db.fixes).filter((f) => f.state === 'waiting'); },
    async feed() {
      load();
      if (!signed) {
        const fixes = Object.values(db.fixes).filter((f) => f.state === 'published').sort((a, b) => b.published - a.published).slice(0, 5000)
          .map(({ id, kind, host, filters }) => ({ id, kind, host, filters }));
        const payload = JSON.stringify({ version: 1, time: Date.now(), fixes });
        signed = JSON.stringify({ payload, signature: await signText(payload, keys.privateKey) });
      }
      return signed;
    },
  };
}

export function createServer(store, { trustProxy = false, perHour = 30 } = {}) {
  const hits = new Map();
  setInterval(() => hits.clear(), 3600e3).unref();
  return http.createServer(async (req, res) => {
    const send = (code, body, extra = {}) => {
      res.writeHead(code, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'x-content-type-options': 'nosniff', ...extra });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    try {
      const path = req.url.split('?')[0].replace(/\/+$/, '');
      if (req.method === 'OPTIONS') return send(204, '', { 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'GET, POST' });
      if (req.method === 'GET' && path.endsWith('/v1/feed')) return send(200, await store.feed(), { 'cache-control': 'public, max-age=300' });
      if (req.method === 'POST' && path.endsWith('/v1/fixes')) {
        // The last hop is the one our own proxy added; earlier ones can be made up by the sender.
        const ip = trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress : req.socket.remoteAddress;
        const net = networkOf(ip);
        const n = (hits.get(net) || 0) + 1;
        hits.set(net, n);
        if (n > perHour) return send(429, { error: 'Too many fixes from your network. Try again in an hour.' });
        let body = '';
        for await (const c of req) { body += c; if (body.length > 8000) return send(413, { error: 'Too large' }, { connection: 'close' }); }
        let input;
        try { input = JSON.parse(body); } catch { return send(400, { error: 'Not valid JSON' }); }
        try { return send(200, store.submit(input, ip)); } catch (e) { return send(400, { error: String(e.message || e) }); }
      }
      return send(404, { error: 'Not found' });
    } catch (e) {
      console.error(e);
      if (!res.headersSent) send(500, { error: 'Server error' });
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = process.env.FIXES_DATA || join(dirname(fileURLToPath(import.meta.url)), 'data');
  const store = await createStore(dir, { needed: Number(process.env.FIXES_NEEDED) || 3 });
  const [cmd, id] = process.argv.slice(2);
  if (cmd === 'review') {
    for (const f of store.waiting()) console.log(`${f.id}  ${f.kind.padEnd(4)}  ${f.from.length} network(s)  ${f.host}\n    ${f.filters.join('\n    ')}`);
  } else if (cmd === 'approve' || cmd === 'reject') {
    const f = store.decide(id, cmd === 'approve' ? 'published' : 'rejected');
    console.log(`${cmd === 'approve' ? 'Published' : 'Rejected'} ${f.id} (${f.host}).`);
  } else {
    const port = Number(process.env.PORT) || 47830;
    const host = process.env.HOST || '127.0.0.1';
    createServer(store, { trustProxy: process.env.TRUST_PROXY === '1' }).listen(port, host, () => {
      console.log(`Shared fixes server on http://${host}:${port}\nPublic key (users paste this into OpenShield):\n${store.publicKey}`);
    });
  }
}
