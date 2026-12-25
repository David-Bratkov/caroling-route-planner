// Stands in for the n8n workflow carol_leader: same decision code, table in memory.
import { createServer } from 'node:http';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';

export function loadDecide(key) {
  const code = readFileSync(new URL('../n8n/carol-leader.js', import.meta.url), 'utf8').replace('__KEY_HASH__', createHash('sha256').update(key).digest('hex'));
  return new Function(code.split('// n8n part')[0] + '\nreturn { decide, sha256 };')();
}

/** A made-up key pair, only for tests. */
export const KEYS = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });

const linkCode = readFileSync(new URL('../n8n/carol-link.js', import.meta.url), 'utf8');
export const linkReply = new Function(linkCode.split('// n8n part')[0] + '\nreturn linkReply;')();

const signupsCode = readFileSync(new URL('../n8n/carol-signups.js', import.meta.url), 'utf8');
export const signupsReply = new Function(signupsCode.split('// n8n part')[0] + '\nreturn signupsReply;')();

export function fakeN8n(key) {
  const { decide } = loadDecide(key);
  const n = { table: new Map(), down: false, delay: 0, memory: {}, links: {}, followed: [], signups: [] }; // links: { short link: where it points }
  n.server = createServer(async (req, res) => {
    const cors = { 'Access-Control-Allow-Origin': req.headers.origin || '*', 'Access-Control-Allow-Headers': 'content-type' };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors).end(); return; }
    let text = '';
    for await (const c of req) text += c;
    if (n.down) { res.writeHead(502, cors).end(); return; }
    const owner = req.url === '/webhook/carol-leader-owner';
    const rows = [...n.table.values()].map((r) => ({ ...r }));
    if (n.delay) await new Promise((r) => setTimeout(r, n.delay));
    let body = {};
    try { body = JSON.parse(text); } catch { /* bad json */ }
    const d = decide({ owner, body, headers: req.headers, rows, now: n.now || Math.min(Date.now(), Date.parse('2026-12-27T00:00:00Z')), memory: n.memory });
    if (d.op === 'sign') d.reply.pass = `${d.reply.given}.${sign('RSA-SHA256', Buffer.from(d.sign), KEYS.privateKey).toString('base64')}`; // the "Sign pass" step
    if (d.op === 'follow') { n.followed.push(d.url); d.reply = linkReply({ headers: { location: n.links[d.url] } }); }
    if (d.op === 'signups') d.reply = signupsReply(n.signups);
    if (d.op === 'set') n.table.set(d.row.rid, d.row);
    if (d.op === 'del') n.table.delete(d.row.rid);
    res.writeHead(200, { ...cors, 'Content-Type': 'application/json' }).end(JSON.stringify(d.reply));
  });
  n.start = (port = 0) => new Promise((r) => n.server.listen(port, '127.0.0.1', () => { n.url = `http://127.0.0.1:${n.server.address().port}/webhook/carol-leader`; r(n); }));
  n.stop = () => new Promise((r) => { n.server.closeAllConnections(); n.server.close(r); });
  return n;
}
