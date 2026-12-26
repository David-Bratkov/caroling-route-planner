// Carol Route's own server: the live status under /live/, and with PAGES=on also the pages.
// The live part only holds the newest status of a run and passes it on.
// The status arrives sealed (js/live.js): this process cannot read it, holds no secret, and never
// logs addresses, codes, passes or IPs. One file, no packages. See README.md.
//   POST /live/write           { pass, topic, message, done }  only the approved leader, see below
//   GET  /live/stream/<topic>  Server-Sent Events, <topic> is a one-way hash of the code in the link
//   GET  /live/now/<topic>     the same once, for phones where the stream does not work
//   GET  /live/health          { ok, commit }  the commit that is running (the repo is public)
//   GET  /live/run              yes or no, only from inside the container (update.sh)
//
// Who may write: David's server signs a pass for the phone he approved, for one topic, and this
// service checks it with the public key. A pass counts for 2 minutes and the phone keeps getting a
// new one, so a removed leader is out within 2 minutes. Only while David's server does not answer
// this service itself does an older pass (up to 3 hours) still count, so a run can go on.
import { createServer } from 'node:http';
import { createPublicKey, verify } from 'node:crypto';
import { createReadStream, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TOPIC = /^[A-Za-z0-9_-]{43}$/;
const PASS = /^(\d{13})\.([A-Za-z0-9+/_=-]{300,400})$/; // time it was given, RSA-2048 signature
const MESSAGE = /^[A-Za-z0-9_-]{40,16384}$/;
const KEEP_MS = 12 * 3600e3; // pages refuse anything older than 90 minutes, except "finished"
const RUN_MS = 90 * 60e3; // a run nobody finished counts as over after this
const FRESH_MS = 2 * 60e3;
const LONGEST_MS = 3 * 3600e3;

/** The pages (made by build.mjs). Only files in its list exist, whatever the path says. */
export function pages(dir) {
  const list = new Map(Object.entries(JSON.parse(readFileSync(join(dir, 'site.json'), 'utf8'))));
  const notFound = readFileSync(join(dir, 'site/404.html')), notFoundPolicy = list.get('/404.html').policy;
  list.delete('/404.html'); // only ever sent with the status 404
  return (req, res) => {
    let path = req.url.split('?')[0];
    // The carolers' link as some apps change it: "/2026/", "/2026%23<code>", "/2026/#<code>". Back to "/2026#<code>".
    const bent = /^\/([a-z0-9-]{2,30})(?:\/+|\/*%(?:25)?23([A-Za-z0-9_-]{20})?.*)$/i.exec(path);
    if (bent && list.has('/' + bent[1].toLowerCase()) && list.get('/' + bent[1].toLowerCase()).file) {
      res.writeHead(302, { Location: '/' + bent[1].toLowerCase() + (bent[2] ? '#' + bent[2] : ''), 'Cache-Control': 'no-store' }).end();
      return;
    }
    if (path === '/') path = '/index.html';
    else if (!list.has(path) && list.has(path + '.html')) path += '.html';
    const f = list.get(path);
    const head = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin' };
    if (!f || (req.method !== 'GET' && req.method !== 'HEAD')) { res.writeHead(404, { ...head, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'Content-Security-Policy': notFoundPolicy }).end(req.method === 'HEAD' ? undefined : notFound); return; }
    const gzip = f.gzip && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    const etag = `"${f.etag}${gzip ? '-g' : ''}"`;
    // vendor/ has the version in its names. Everything else is checked on every load, so a fix shows at once.
    Object.assign(head, { ETag: etag, Vary: 'Accept-Encoding', 'Cache-Control': path.startsWith('/vendor/') ? 'public, max-age=31536000, immutable' : 'no-cache' });
    if (f.policy) Object.assign(head, { 'X-Robots-Tag': 'noindex', 'Content-Security-Policy': f.policy, 'Permissions-Policy': 'geolocation=(self), screen-wake-lock=(self), camera=(), microphone=(), payment=()' });
    if ((req.headers['if-none-match'] || '').split(/,\s*/).some((x) => x.replace(/^W\//, '') === etag)) { res.writeHead(304, head).end(); return; }
    res.writeHead(200, { ...head, 'Content-Type': f.type, 'Content-Length': gzip ? f.gzip : f.size, ...(gzip ? { 'Content-Encoding': 'gzip' } : {}) });
    if (req.method === 'HEAD') { res.end(); return; }
    createReadStream(join(dir, 'site', f.file || path) + (gzip ? '.gzip' : '')).on('error', () => res.destroy()).pipe(res);
  };
}

export function liveService({ publicKey, homeUrl = '', file = null, origins = new Set(), site = null, commit = '', pingMs = 15000, askMs = 5000, freshMs = FRESH_MS, maxStreams = 600, perIp = 200, now = Date.now } = {}) {
  const key = createPublicKey(publicKey);
  let kept = new Map(); // topic -> { message, at }
  if (file) try { kept = new Map(JSON.parse(readFileSync(file, 'utf8'))); } catch { /* first start */ }
  const streams = new Map(); // response -> { topic, ip }
  const hits = new Map(); // ip and kind -> [times]

  const save = () => { if (file) try { writeFileSync(file + '.new', JSON.stringify([...kept]), { mode: 0o600 }); renameSync(file + '.new', file); } catch { /* memory still has it */ } };
  const view = (topic) => { const k = kept.get(topic); return JSON.stringify({ message: k && now() - k.at < KEEP_MS ? k.message : null }); };
  const send = (res, topic) => { if (res.writableLength > 200000) res.destroy(); else res.write(`data: ${view(topic)}\n\n`); };
  const tell = (topic) => { for (const [res, s] of streams) if (s.topic === topic) send(res, topic); };

  function busy(ip, kind, max) {
    const key = kind + ip, t = now();
    const list = (hits.get(key) || []).filter((x) => t - x < 60000);
    if (list.length >= max || (!list.length && hits.size > 5000)) return true;
    list.push(t);
    hits.set(key, list);
    return false;
  }

  /** Does David's server answer us? Asked only for a genuine but older pass, at most every 5 seconds. */
  let home = { at: -Infinity, up: null };
  function homeUp() {
    if (!homeUrl) return Promise.resolve(true);
    if (now() - home.at > 5000) {
      home = { at: now(), up: fetch(homeUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ a: 'status', secret: '0'.repeat(43) }), redirect: 'error', signal: AbortSignal.timeout(askMs) })
        .then(async (r) => r.ok && (await r.json()).ok === true).catch(() => false) };
    }
    return home.up;
  }

  async function allowed(pass, topic) {
    const m = PASS.exec(pass);
    if (!m) return false;
    const given = Number(m[1]), old = now() - given;
    if (old > LONGEST_MS || old < -FRESH_MS) return false;
    if (!verify('RSA-SHA256', Buffer.from(`carol-live.${given}.${topic}`), key, Buffer.from(m[2], 'base64'))) return false;
    return old <= freshMs || !(await homeUp());
  }

  async function write(req, ip, reply) {
    if (busy(ip, 'w', 60)) return reply(429, 'busy');
    let text = '';
    req.setEncoding('utf8');
    for await (const part of req) { text += part; if (text.length > 20000) { reply(413, 'too large'); return req.destroy(); } }
    let b;
    try { b = JSON.parse(text); } catch { return reply(400, 'bad request'); }
    if (!b || typeof b.pass !== 'string' || !PASS.test(b.pass) || typeof b.topic !== 'string' || !TOPIC.test(b.topic) || typeof b.message !== 'string' || !MESSAGE.test(b.message)) return reply(400, 'bad request');
    if (!(await allowed(b.pass, b.topic))) return reply(403, 'not allowed');
    // Every status has its own pass, so the time in it gives the order. On a slow signal an older status can arrive after a newer one
    // (Chrome does not cancel a send that must outlive the page): it is dropped. Only within 30 seconds, so a corrected clock never shuts the leader out.
    const given = Number(b.pass.split('.')[0]), last = kept.get(b.topic);
    if (last && last.given > given && last.given - given < 30000) return reply(200, null);
    kept.delete(b.topic);
    kept.set(b.topic, { message: b.message, at: now(), done: b.done === true, given });
    while (kept.size > 5) kept.delete(kept.keys().next().value);
    save();
    tell(b.topic);
    return reply(200, null);
  }

  const server = createServer({ maxHeaderSize: 16384, requestTimeout: 15000, headersTimeout: 10000 }, (req, res) => {
    if (site && !req.url.startsWith('/live/')) return site(req, res);
    const origin = req.headers.origin;
    const head = { 'Cache-Control': 'no-store, no-transform', 'X-Content-Type-Options': 'nosniff', Vary: 'Origin', ...(origins.has(origin) ? { 'Access-Control-Allow-Origin': origin } : {}) };
    const reply = (code, error) => { if (!res.headersSent) res.writeHead(code, { ...head, 'Content-Type': 'application/json' }).end(JSON.stringify(error ? { ok: false, error } : { ok: true })); };
    const ip = String((req.headers['x-forwarded-for'] || '').split(',').pop().trim() || 'local').slice(0, 64);
    // Any page may ask this: David's host page compares the commit with the released one.
    if (req.url === '/live/health') return res.writeHead(200, { ...head, 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, ...(commit ? { commit } : {}) }));
    if (origin && !origins.has(origin)) return reply(403, 'not allowed');
    // For update.sh inside the container: is a run on? Not for anyone coming through Caddy or the network.
    if (req.url === '/live/run' && !req.headers['x-forwarded-for'] && /^(::ffff:)?127\.0\.0\.1$|^::1$/.test(req.socket.remoteAddress)) return res.writeHead(200, { ...head, 'Content-Type': 'text/plain' }).end([...kept.values()].some((k) => !k.done && now() - k.at < RUN_MS) ? 'yes' : 'no');
    if (req.url === '/live/write') {
      if (req.method === 'OPTIONS') return res.writeHead(204, { ...head, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Max-Age': '600' }).end();
      if (req.method !== 'POST') return reply(404, 'not found');
      return write(req, ip, reply).catch(() => reply(400, 'bad request'));
    }
    const m = /^\/live\/(stream|now)\/([A-Za-z0-9_-]{43})$/.exec(req.url);
    if (!m || req.method !== 'GET') return reply(404, 'not found');
    if (busy(ip, 'r', 3000)) return reply(429, 'busy');
    if (m[1] === 'now') return res.writeHead(200, { ...head, 'Content-Type': 'application/json' }).end(view(m[2]));
    let mine = 0;
    for (const s of streams.values()) if (s.ip === ip) mine++;
    if (streams.size >= maxStreams || mine >= perIp) return reply(429, 'busy');
    res.writeHead(200, { ...head, 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' });
    res.write('retry: 3000\n\n');
    streams.set(res, { topic: m[2], ip });
    res.on('close', () => streams.delete(res));
    res.on('error', () => streams.delete(res));
    return send(res, m[2]);
  });
  server.maxConnections = 1000;

  const timers = [
    setInterval(() => { for (const res of streams.keys()) if (res.writableLength > 200000) res.destroy(); else res.write('event: ping\ndata: 1\n\n'); }, pingMs),
    setInterval(() => { const t = now(); for (const [k, l] of hits) if (t - l[l.length - 1] > 60000) hits.delete(k); }, 60000),
  ];
  return {
    server, streams, kept,
    start: (port, host = '127.0.0.1') => new Promise((ok, bad) => { server.once('error', bad); server.listen(port, host, () => ok(server.address().port)); }),
    stop: () => new Promise((ok) => { timers.forEach(clearInterval); server.close(ok); server.closeAllConnections(); }),
  };
}

/** The commit this was built from (build.mjs), or ''. */
function builtFrom() { try { return readFileSync(new URL('./commit', import.meta.url), 'utf8').trim(); } catch { return ''; } }

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const env = process.env;
  const s = liveService({
    publicKey: readFileSync(new URL('./public-key.pem', import.meta.url), 'utf8'),
    homeUrl: env.HOME_URL || '',
    file: env.STATE_FILE || null,
    commit: builtFrom(),
    site: env.PAGES === 'on' ? pages(fileURLToPath(new URL('.', import.meta.url))) : null,
    origins: new Set((env.SITES || '').split(/[\s,]+/).filter(Boolean)),
  });
  await s.start(Number(env.PORT) || 8091, env.HOST || '127.0.0.1');
  console.log(`carol route started, pages ${env.PAGES === 'on' ? 'on' : 'off'}`);
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => s.stop().then(() => process.exit(0)));
}
