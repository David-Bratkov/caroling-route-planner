// The live status service (live/server.mjs) and how the pages use it, with a stand-in for n8n and the broker.
import test, { beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { networkInterfaces, tmpdir } from 'node:os';
import { fakeN8n, KEYS } from './fake-n8n.mjs';
import { passFor } from '../js/access.js';
import { liveService, pages } from '../live/server.mjs';
import { buildStatus, publishStatus, subscribe, channelFor, seal, unseal, closePublisher } from '../js/live.js';

beforeEach(() => closePublisher());
after(() => closePublisher());

const LEADER = 'L'.repeat(43), OTHER = 'O'.repeat(43);
const hash = (s) => createHash('sha256').update(s).digest('hex');
const until = async (f, ms = 4000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 10)); } };
const status = (label, now = Date.now()) => buildStatus({ routeName: 'T', state: 'at-stop', currentIndex: 0, stops: [{ token: 'zz', publicLabel: label, address: '1 Fake St' }], now });

/** One in-memory broker for all clients. */
function broker() {
  const b = { kept: new Map(), clients: new Set(), up: true, connects: 0 };
  b.push = (topic, m) => { b.kept.set(topic, m); for (const c of b.clients) if (c.topic === topic) c.h.message?.(topic, m); };
  b.connect = () => {
    b.connects++;
    const c = { h: {}, connected: true, on(e, f) { c.h[e] = f; }, end() { b.clients.delete(c); }, subscribe(t, o, cb) { c.topic = t; cb(null); if (b.kept.has(t)) c.h.message(t, b.kept.get(t)); }, publish(t, m, o, cb) { b.push(t, m); cb(null); } };
    b.clients.add(c);
    setTimeout(() => c.h.connect?.(), 1);
    return c;
  };
  return b;
}

async function setup(t, opts = {}) {
  const n8n = await fakeN8n('k').start();
  n8n.table.set('access', { rid: 'access', hash: hash(LEADER), state: 'locked', name: 'Sam', at: 1 });
  const make = (more = {}) => liveService({ publicKey: KEYS.publicKey, homeUrl: n8n.url, askMs: 500, origins: new Set(['https://david-bratkov.github.io']), ...opts, ...more });
  const s = make();
  const port = await s.start(0);
  const url = `http://127.0.0.1:${port}/live`;
  t.after(async () => { await s.stop().catch(() => {}); await n8n.stop().catch(() => {}); });
  const write = (body, headers = {}) => fetch(url + '/write', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const send = async (b) => { const r = await fetch(n8n.url, { method: 'POST', body: JSON.stringify(b) }); if (!r.ok) throw new Error('offline'); return r.json(); };
  const pass = async (topic, secret = LEADER) => (await send({ a: 'pass', secret, topic })).pass || '';
  return { n8n, s, make, port, url, write, pass, getPass: passFor(LEADER, send) };
}
const sealed = async (code, st) => { const c = await channelFor(code); return { topic: c.topic.split('/').pop(), message: await seal(c, JSON.stringify(st)) }; };

test('only a pass signed for the approved phone works, and only for its own topic', async (t) => {
  const { url, write, pass } = await setup(t);
  const m = await sealed('codeA', status('One')), other = await sealed('codeZ', status('Other'));
  const now = async () => (await (await fetch(`${url}/now/${m.topic}`)).json()).message;
  assert.equal(await pass(m.topic, OTHER), '');
  const good = await pass(m.topic);
  const forged = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const at = Date.now();
  assert.equal((await write({ ...m, pass: `${at}.${sign('RSA-SHA256', Buffer.from(`carol-live.${at}.${m.topic}`), forged).toString('base64')}` })).status, 403);
  assert.equal((await write({ ...m, pass: `${Number(good.split('.')[0]) + 1}.${good.split('.')[1]}` })).status, 403);
  assert.equal((await write({ ...other, pass: good })).status, 403);
  assert.equal(await now(), null);
  assert.equal((await write({ ...m, pass: good })).status, 200);
  assert.equal(await now(), m.message);
});

test('a removed leader gets no new pass and the old one ends after 2 minutes, unless the home server is down', async (t) => {
  let clock = Date.now();
  const { n8n, write, pass } = await setup(t, { now: () => clock });
  const m = await sealed('codeA', status('One'));
  const old = await pass(m.topic);
  n8n.table.set('access', { rid: 'access', state: 'open' });
  assert.equal(await pass(m.topic), '');
  assert.equal((await write({ ...m, pass: old })).status, 200);
  clock += 2 * 60e3 + 2000;
  assert.equal((await write({ ...m, pass: old })).status, 403);
  n8n.down = true;
  clock += 6000;
  assert.equal((await write({ ...m, pass: old })).status, 200, 'home server down: the run goes on');
  n8n.down = false;
  clock += 6000;
  assert.equal((await write({ ...m, pass: old })).status, 403);
  n8n.down = true;
  clock += 3 * 3600e3;
  assert.equal((await write({ ...m, pass: old })).status, 403, 'never after 3 hours');
});

test('everything else is refused: bad input, other sites, other paths, too much', async (t) => {
  const { url, write, pass } = await setup(t, { maxStreams: 3 });
  const m = await sealed('codeB', status('One'));
  const good1 = await pass(m.topic);
  for (const bad of ['', '{', 'null', '[]', { ...m }, { ...m, pass: 'x' }, { ...m, pass: good1, topic: '../etc' }, { ...m, pass: good1, message: '<b>readable</b>'.repeat(9) }, { ...m, pass: [good1] }]) assert.equal((await write(bad)).status, 400, JSON.stringify(bad));
  assert.equal((await write('x'.repeat(30000)).catch(() => ({ status: 413 }))).status, 413);
  assert.equal((await write({ ...m, pass: good1 }, { Origin: 'https://evil.example' })).status, 403);
  const good = await write({ ...m, pass: good1 }, { Origin: 'https://david-bratkov.github.io' });
  assert.equal(good.headers.get('access-control-allow-origin'), 'https://david-bratkov.github.io');
  for (const p of ['', '/', '/x', '/stream/', `/stream/${m.topic}/..`, '/..%2fdata', `/now/${m.topic}?x=1`]) assert.equal((await fetch(url + p)).status, 404, p);
  for (const p of ['/', '/index.html', '/approve', '/data/planner.json', '/api/leader', '/server.mjs']) assert.equal((await fetch(url.replace('/live', '') + p)).status, 404, 'pages are off: ' + p);
  const open = [];
  for (let i = 0; i < 3; i++) open.push(await fetch(`${url}/stream/${m.topic}`));
  assert.equal((await fetch(`${url}/stream/${m.topic}`)).status, 429);
  await Promise.all(open.map((r) => r.body.cancel()));
  let busy = 0;
  for (let i = 0; i < 70; i++) if ((await write({ ...m, pass: good1.replace(/\..../, '.AAAA') }, { 'x-forwarded-for': '9.9.9.9' })).status === 429) busy++;
  assert.ok(busy >= 10);
  assert.equal((await write({ ...m, pass: good1 }, { 'x-forwarded-for': '8.8.8.8' })).status, 200);
});

test('the kept status is sealed, private on disk, and there after a restart', async (t) => {
  const file = mkdtempSync(tmpdir() + '/carol-') + '/last.json';
  const { s, write, pass, make } = await setup(t, { file });
  const m = await sealed('codeC', status('Smith'));
  await write({ ...m, pass: await pass(m.topic) });
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.ok(!/Smith|Fake|codeC|LLLL/.test(readFileSync(file, 'utf8')));
  await s.stop();
  const again = make();
  const port = await again.start(0);
  assert.equal((await (await fetch(`http://127.0.0.1:${port}/live/now/${m.topic}`)).json()).message, m.message);
  await again.stop();
});

test('a page follows our service and ignores the backup while ours is healthy', async (t) => {
  const { url, getPass } = await setup(t);
  const b = broker(), got = [], states = [];
  const o = { service: url, mqttImpl: b, brokers: ['wss://b'], coalesceMs: 0, pollMs: 40, graceMs: 200 };
  assert.equal((await publishStatus('codeD', status('Real one', Date.now() - 5000), { ...o, getPass })).ok, true);
  const stop = subscribe('codeD', (s) => got.push(s.current.label), { ...o, onState: (x) => states.push(x) });
  t.after(stop);
  await until(() => got.length);
  const c = await channelFor('codeD');
  const before = b.connects;
  b.push(c.topic, await seal(c, JSON.stringify(status('Fake house', Date.now() + 60000))));
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(got, ['Real one']);
  assert.equal(b.connects, before, 'does not even connect to the backup');
  await publishStatus('codeD', status('Second'), { ...o, getPass });
  await until(() => got.at(-1) === 'Second');
  assert.equal(states.at(-1), 'polling');
});

test('our service down in the middle: the backup takes over, then ours wins again', async (t) => {
  const { make, s, port, url, getPass } = await setup(t);
  const b = broker(), got = [];
  const o = { service: url, mqttImpl: b, brokers: ['wss://b'], coalesceMs: 0, pollMs: 40, graceMs: 1500 };
  await publishStatus('codeE', status('One'), { ...o, getPass });
  const stop = subscribe('codeE', (x) => got.push(x.current.label), o);
  t.after(stop);
  await until(() => got.at(-1) === 'One');
  await s.stop();
  const sending = publishStatus('codeE', status('Two'), { ...o, getPass });
  assert.equal((await sending).ok, true);
  await until(() => got.at(-1) === 'Two');
  const c = await channelFor('codeE');
  b.push(c.topic, await seal(c, JSON.stringify(status('Fake house', Date.now() + 60000)))); // the accepted risk on backup
  await until(() => got.at(-1) === 'Fake house');
  const back = make();
  await back.start(port);
  t.after(() => back.stop());
  await until(() => got.at(-1) === 'Two', 12000); // the leader's phone sends again by itself
  await until(() => b.clients.size <= 1); // only the leader's own sending connection is left
});

test('the home server down in the middle: our service still takes the leader\'s updates', async (t) => {
  const { n8n, url, getPass } = await setup(t, { freshMs: 1 });
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  t.after(() => { delete globalThis.localStorage; });
  const b = broker(), got = [], states = [];
  const o = { service: url, mqttImpl: b, brokers: ['wss://b'], coalesceMs: 0, pollMs: 40 };
  const topic = (await channelFor('codeF')).topic.split('/').pop();
  await getPass(topic); // the pass from before
  n8n.down = true;
  await publishStatus('codeF', status('One'), { ...o, getPass });
  t.after(subscribe('codeF', (x) => got.push(x.current.label), { ...o, onState: (x) => states.push(x) }));
  await until(() => got.at(-1) === 'One' && states.at(-1) === 'polling');
});

test('a name that does not resolve: the backup is there within seconds, and no "offline" on the page', async (t) => {
  const b = broker(), got = [], states = [];
  const o = { service: 'http://carol-live.invalid/live', mqttImpl: b, brokers: ['wss://b'], coalesceMs: 0 };
  const t0 = Date.now();
  assert.equal((await publishStatus('codeG', status('One'), { ...o, getPass: async () => 'x' })).ok, true);
  assert.ok(Date.now() - t0 < 3000);
  const t1 = Date.now();
  t.after(subscribe('codeG', (x) => got.push(x.current.label), { ...o, onState: (x) => states.push(x) }));
  await until(() => got.length && states.at(-1) === 'live');
  assert.ok(Date.now() - t1 < 3500);
  assert.ok(!states.includes('offline'));
});

test('with the pages on: only the site files, compressed, checked on every load', async (t) => {
  const dir = mkdtempSync(tmpdir() + '/carol-site-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync(process.execPath, [fileURLToPath(new URL('../live/build.mjs', import.meta.url)), fileURLToPath(new URL('..', import.meta.url)), dir]);
  const { url } = await setup(t, { site: pages(dir) });
  const base = url.replace('/live', '');
  const get = (p, h) => fetch(base + p, { headers: h });
  for (const p of ['/', '/lead', '/lead.html', '/helper', '/helper.html', '/display.html?c=abc', '/2026', '/signup', '/qr', '/signup.html', '/js/live.js', '/js/helper.js', '/js/runshared.js', '/css/helper.css', '/css/style.css', '/manifest.webmanifest', '/favicon.ico', '/icons/apple-touch-icon.png', '/icons/preview-signup.png', '/vendor/tesseract-5.1.1/eng.traineddata.gz']) assert.equal((await get(p)).status, 200, p);
  for (const p of ['/.git/config', '/CLAUDE.md', '/TODO.md', '/serve.py', '/test/live.test.mjs', '/host/approve.html', '/approve', '/n8n/carol-leader.js', '/live', '/server.mjs', '/site.json', '/js/live.js.gzip', '/js/view-boot.js', '/js/..%2fserver.mjs', '/%2e%2e/server.mjs', '/constructor', '/2027', '/404', '/404.html', '/2026/x']) assert.equal((await get(p)).status, 404, p);
  const js = await get('/js/live.js');
  assert.equal(await js.text(), readFileSync(new URL('../js/live.js', import.meta.url), 'utf8'));
  assert.equal(js.headers.get('content-encoding'), 'gzip');
  assert.equal(js.headers.get('cache-control'), 'no-cache');
  assert.equal((await get('/js/live.js', { 'If-None-Match': js.headers.get('etag') })).status, 304);
  assert.match((await get('/')).headers.get('content-security-policy'), /script-src 'self' 'wasm-unsafe-eval' 'sha256-/);
  assert.equal((await fetch(url + '/health')).status, 200);
});

test('a status file kept by the first version (ed00d27) is read after an update, and a broken one does no harm', async (t) => {
  const file = mkdtempSync(tmpdir() + '/carol-') + '/last.json';
  const m = await sealed('codeH', status('One'));
  writeFileSync(file, JSON.stringify([[m.topic, { message: m.message, at: Date.now() - 60000 }]]));
  const { url } = await setup(t, { file });
  assert.equal((await (await fetch(`${url}/now/${m.topic}`)).json()).message, m.message);
  writeFileSync(file, '{"half');
  const again = liveService({ publicKey: KEYS.publicKey, file });
  await again.start(0);
  assert.equal(again.kept.size, 0);
  await again.stop();
});

test('a second approved leader takes over; the first one can no longer write', async (t) => {
  let clock = Date.now();
  const { n8n, url, write, pass } = await setup(t, { now: () => clock });
  const m = await sealed('codeI', status('One'));
  const first = await pass(m.topic);
  assert.equal((await write({ ...m, pass: first })).status, 200);
  n8n.table.set('access', { rid: 'access', hash: hash(OTHER), state: 'locked', name: 'Two', at: 2 });
  assert.equal(await pass(m.topic), '');
  const m2 = await sealed('codeJ', status('Two'));
  assert.equal((await write({ ...m2, pass: await pass(m2.topic, OTHER) })).status, 200);
  clock += 2 * 60e3 + 2000;
  assert.equal((await write({ ...m, pass: first })).status, 403);
  assert.equal((await (await fetch(`${url}/now/${m2.topic}`)).json()).message, m2.message);
});

test('says whether a run is on, only from inside', async (t) => {
  let clock = Date.now();
  const { url, write, pass } = await setup(t, { now: () => clock });
  const run = async () => (await fetch(url + '/run')).text();
  const m = await sealed('codeK', status('One'));
  assert.equal(await run(), 'no');
  await write({ ...m, pass: await pass(m.topic) });
  assert.equal(await run(), 'yes');
  assert.equal((await fetch(url + '/run', { headers: { 'x-forwarded-for': '1.2.3.4' } })).status, 404);
  await write({ ...m, done: true, pass: await pass(m.topic) });
  assert.equal(await run(), 'no');
  await write({ ...m, pass: await pass(m.topic) });
  clock += 91 * 60e3;
  assert.equal(await run(), 'no');
});

test('health names the running commit for any page; the question about a run is only answered on this machine itself', async (t) => {
  const s = liveService({ publicKey: KEYS.publicKey, commit: 'c'.repeat(40) });
  const port = await s.start(0, '0.0.0.0');
  t.after(() => s.stop());
  const r = await fetch(`http://127.0.0.1:${port}/live/health`, { headers: { Origin: 'https://server.example' } });
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
  assert.equal(await r.text(), JSON.stringify({ ok: true, commit: 'c'.repeat(40) }));
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/live/run`)).text(), 'no');
  const lan = Object.values(networkInterfaces()).flat().find((x) => x.family === 'IPv4' && !x.internal);
  if (lan) assert.equal((await fetch(`http://${lan.address}:${port}/live/run`)).status, 404);
});

test('the build gives every page one version, and a new one when a file changes', (t) => {
  const root = fileURLToPath(new URL('..', import.meta.url)), src = mkdtempSync(join(tmpdir(), 'carol-src-'));
  t.after(() => rmSync(src, { recursive: true, force: true }));
  for (const f of ['index.html', 'helper.html', 'display.html', 'go.html', 'lead.html', 'signup.html', 'qr.html', '404.html', 'favicon.ico', 'manifest.webmanifest', 'css', 'js', 'live']) cpSync(join(root, f), join(src, f), { recursive: true });
  const build = () => {
    const out = mkdtempSync(join(src, 'out-'));
    execFileSync(process.execPath, [join(src, 'live/build.mjs'), src, out]);
    const { version } = JSON.parse(readFileSync(join(out, 'site/version.json'), 'utf8'));
    for (const p of ['index', 'display', 'signup']) assert.match(readFileSync(join(out, `site/${p}.html`), 'utf8'), new RegExp(`<meta name="carol-version" content="${version}"><script type="module" src="js/reload.js">`));
    return version;
  };
  const one = build();
  assert.match(one, /^[0-9a-f]{16}$/);
  writeFileSync(join(src, 'live/README.md'), 'x');
  assert.equal(build(), one, 'files phones never load do not count');
  writeFileSync(join(src, 'js/order.js'), '// changed');
  assert.notEqual(build(), one);
});

test('an older status that was held up never lands on top of a newer one', async (t) => {
  const { url, getPass } = await setup(t);
  const code = 'codeLate', now = Date.now(), b = broker();
  const { topic } = await sealed(code, status('x'));
  const kept = async () => (await (await fetch(`${url}/now/${topic.split('/').pop()}`)).json()).message;
  const opts = { service: url, mqttImpl: b };
  let free, asked = false;
  const slow = new Promise((r) => { free = r; }); // the older one waits for its pass
  const old = publishStatus(code, status('Old house', now - 1000), { ...opts, getPass: async (x) => { asked = true; await slow; return getPass(x); } });
  await until(() => asked);
  assert.equal((await publishStatus(code, status('New house', now), { ...opts, getPass })).ok, true);
  const newest = await kept();
  assert.ok(newest);
  free();
  await old;
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(await kept(), newest);
});

test('a write still on its way is dropped when a newer status is sent', async (t) => {
  const real = globalThis.fetch, dropped = [], sent = [];
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = (u, o) => (sent.push(1) === 1
    ? new Promise((_, no) => o.signal.addEventListener('abort', () => { dropped.push(1); no(new Error('aborted')); }))
    : Promise.resolve(new Response('{"ok":true}')));
  const opts = { service: 'http://x.invalid/live', mqttImpl: broker(), getPass: async () => 'p' };
  const old = publishStatus('codeWay', status('Old'), opts);
  await until(() => sent.length === 1);
  assert.equal((await publishStatus('codeWay', status('New'), opts)).ok, true);
  assert.equal(dropped.length, 1);
  await old;
  assert.equal(sent.length, 2, 'the older one does not try again');
});

test('an older status that arrives after a newer one is dropped', async (t) => {
  const { url, write, pass } = await setup(t);
  const one = await sealed('codeA', status('One')), two = await sealed('codeA', status('Two')), three = await sealed('codeA', status('Three'));
  const now = async () => (await (await fetch(`${url}/now/${one.topic}`)).json()).message;
  const early = await pass(one.topic);
  await new Promise((r) => setTimeout(r, 5));
  const late = await pass(one.topic);
  assert.equal((await write({ ...two, pass: late })).status, 200);
  assert.equal((await write({ ...one, pass: early })).status, 200, 'the phone need not try again');
  assert.equal(await now(), two.message);
  assert.equal((await write({ ...three, pass: late })).status, 200, 'the last pass again, while the home server is away');
  assert.equal(await now(), three.message);
});

test('every status asks for its own pass, also two taps at once; the same pass twice keeps the order they arrive in', async (t) => {
  const { n8n, url, write, pass } = await setup(t);
  let asked = 0;
  const getPass = passFor(LEADER, async (b) => { asked++; const r = await fetch(n8n.url, { method: 'POST', body: JSON.stringify(b) }); return r.json(); });
  const one = await sealed('codeA', status('One')), two = await sealed('codeA', status('Two'));
  const now = async () => (await (await fetch(`${url}/now/${one.topic}`)).json()).message;
  const both = await Promise.all([getPass(one.topic), getPass(one.topic)]);
  assert.equal(asked, 2);
  assert.ok(both.every((x) => /^\d{13}\./.test(x)));
  const same = await pass(one.topic);
  await write({ ...one, pass: same });
  assert.equal((await write({ ...two, pass: same })).status, 200);
  assert.equal(await now(), two.message);
});

test('the late-status rule never holds back a real one: after an update, a change of leader, or with the home server down', async (t) => {
  const file = mkdtempSync(tmpdir() + '/carol-') + '/last.json';
  let clock = Date.now();
  const m = await Promise.all(['Old', 'First', 'Second', 'New leader', 'Home down', 'Home down 2', 'Clock set back'].map((x) => sealed('codeA', status(x))));
  writeFileSync(file, JSON.stringify([[m[0].topic, { message: m[0].message, at: clock - 60000, done: false }]])); // as the version before this rule kept it
  const { n8n, url, write, pass } = await setup(t, { file, now: () => clock });
  const now = async () => (await (await fetch(`${url}/now/${m[0].topic}`)).json()).message;
  const lands = async (x, p, why) => { assert.equal((await write({ ...x, pass: p })).status, 200, why); assert.equal(await now(), x.message, why); };
  assert.equal(await now(), m[0].message);
  await lands(m[1], await pass(m[0].topic), 'first one after the update');

  n8n.table.set('access', { rid: 'access', hash: hash(OTHER), state: 'locked', name: 'Ann', at: 2 });
  const late = await pass(m[0].topic, LEADER);
  assert.equal(late, '', 'the first leader is out');
  const hers = await pass(m[0].topic, OTHER);
  await lands(m[3], hers, 'the new leader');

  n8n.down = true;
  clock += 40 * 60e3;
  await lands(m[4], hers, 'her last pass, 40 minutes old');
  await lands(m[5], hers, 'and once more');
  n8n.down = false;
  clock += 6000;

  n8n.now = Date.now() - 45000; // the home server's clock was corrected by 45 seconds
  clock = Date.now();
  await lands(m[6], await pass(m[0].topic, OTHER), 'a pass from a corrected clock');
});

test('Next house and Undo right after: the carolers end on the undone house, also when the first pass or send is slow', async (t) => {
  const { url, getPass, s } = await setup(t);
  const o = { service: url, mqttImpl: broker(), brokers: ['wss://b'], coalesceMs: 0 };
  const topic = (await channelFor('codeU')).topic.split('/').pop();
  const got = async () => { const m = await (await fetch(`${url}/now/${topic}`)).json(); return JSON.parse(await unseal(await channelFor('codeU'), m.message)).current.label; };
  await publishStatus('codeU', status('House 1', Date.now() - 3000), { ...o, getPass });
  for (const slow of [0, 300]) {
    const next = publishStatus('codeU', status('House 2', Date.now() - 1000), { ...o, getPass: async (x) => { await new Promise((r) => setTimeout(r, slow)); return getPass(x); } });
    const undo = publishStatus('codeU', status('House 1'), { ...o, getPass });
    await Promise.all([next, undo]);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(await got(), 'House 1');
  }
  // Down for a while: only the newest is sent once it is back.
  let up = false;
  const seen = [], flaky = async (x) => { if (!up) throw new Error('offline'); return getPass(x); };
  const kept = s.kept.set.bind(s.kept);
  s.kept.set = (k, v) => { seen.push(v.message); return kept(k, v); };
  for (const n of [5, 6, 7]) publishStatus('codeU', status('House ' + n, Date.now() + n), { ...o, getPass: flaky });
  await new Promise((r) => setTimeout(r, 300));
  up = true;
  await until(() => seen.length, 12000);
  await new Promise((r) => setTimeout(r, 2500));
  assert.equal(await got(), 'House 7');
  assert.equal(seen.length, 1, 'the older ones are never sent');
});

test('the carolers link still opens when an app bent it', async () => {
  const { mkdtempSync, writeFileSync, mkdirSync } = await import('node:fs');
  const { pages } = await import('../live/server.mjs');
  const dir = mkdtempSync((await import('node:os')).tmpdir() + '/carol-');
  mkdirSync(dir + '/site');
  writeFileSync(dir + '/site/404.html', 'no');
  writeFileSync(dir + '/site.json', JSON.stringify({ '/404.html': { policy: '' }, '/lead.html': {}, '/2026': { file: '/display.html' } }));
  const site = pages(dir), code = 'TestTestTestTestTes1';
  const go = (url) => { let r; site({ url, method: 'GET', headers: {} }, { writeHead(s, h) { r = [s, h.Location]; return this; }, end() {} }); return r; };
  for (const u of ['/2026%23' + code, '/2026/%23' + code, '/2026%2523' + code, '/2026%23' + code + '.']) assert.deepEqual(go(u), [302, '/2026#' + code], u);
  assert.deepEqual(go('/2026/'), [302, '/2026']);
  assert.equal(go('/lead/')[0], 404);
  assert.equal(go('/nothing%23' + code)[0], 404);
});
