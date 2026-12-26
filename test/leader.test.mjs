// Leader access: the n8n decision code and serve.py's host page (approve, decline, remove, hand over).
// Fake n8n, serve.py in a temporary folder, made-up names and addresses.
import assert from 'node:assert/strict';
import { test, before, after, beforeEach } from 'node:test';
import { spawn } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { mkdtempSync, cpSync, rmSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeN8n, loadDecide } from './fake-n8n.mjs';
import { fetchSignups } from '../js/access.js';

const KEY = 'test-owner-key';
const dir = mkdtempSync(join(tmpdir(), 'carol-lead-'));
const n8n = fakeN8n(KEY);
let base, proc, start;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  await n8n.start();
  cpSync(new URL('../serve.py', import.meta.url), join(dir, 'serve.py'));
  cpSync(new URL('../host', import.meta.url), join(dir, 'host'), { recursive: true });
  cpSync(new URL('../index.html', import.meta.url), join(dir, 'index.html'));
  mkdirSync(join(dir, 'data'));
  writeFileSync(join(dir, 'data', 'leader-key.txt'), KEY);
  const port = await new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  base = `http://127.0.0.1:${port}`;
  start = () => spawn('python3', ['serve.py', String(port)], { cwd: dir, stdio: 'ignore', env: { ...process.env, CAROL_LEADER_URL: n8n.url + '-owner' } });
  proc = start();
  for (let i = 0; i < 100; i++) { try { await fetch(base + '/approve'); break; } catch { await sleep(50); } }
});
after(async () => { proc.kill('SIGKILL'); await n8n.stop(); rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => { n8n.table.clear(); n8n.down = false; n8n.delay = 0; n8n.now = 0; n8n.signups = []; });

const post = (path, body, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, ...headers }, body: JSON.stringify(body) });
const listOf = (ns) => ({ version: 2, seenStarters: [], routes: [{ id: 'r', name: 'Test', channelId: 'chan', stops: ns.map((n) => ({ id: 's' + n, token: 't' + n, label: `${n} Fake St`, lat: 45, lng: -122 })) }] });
const hand = async (ns, headers) => { const r = await post('/api/leader', { do: 'handover', state: ns && listOf(ns) }, headers); return { status: r.status, ...(await r.json()) }; };
const save = (s, ns) => pub({ a: 'save', secret: s, state: listOf(ns), base: null, changedAgoMs: 0, edited: true });
const act = async (what, id) => (await post('/api/leader', { do: what, id })).status;
const view = async () => (await fetch(base + '/api/leader')).json();
const secret = () => randomBytes(32).toString('base64url');
const pub = async (body, headers = {}) => (await fetch(n8n.url, { method: 'POST', headers: { 'cf-connecting-ip': '192.0.2.1', ...headers }, body: JSON.stringify(body) })).json();
const ask = async (name, s = secret(), ip) => ({ s, ...(await pub({ a: 'ask', name, secret: s }, ip ? { 'cf-connecting-ip': ip } : {})) });
const get = (s, more = {}) => pub({ a: 'get', secret: s, ...more });

test('the hash in the workflow is real sha256', () => {
  const { sha256 } = loadDecide(KEY);
  for (const t of ['', 'abc', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'é'.repeat(70)]) assert.equal(sha256(t), createHash('sha256').update(t).digest('hex'));
});

test('ask, matching code, approve, then the full list and saving', async () => {
  const a = await ask('  Sam <b>\u202e ');
  assert.equal(a.state, 'waiting');
  const h = await hand([1, 2]);
  assert.equal(h.accepted, true);
  const early = await get(a.s);
  assert.deepEqual(Object.keys(early).sort(), ['code', 'ok', 'state'], 'nothing else before approval');
  assert.equal((await save(a.s, [9])).state, 'waiting');
  const v = await view();
  assert.deepEqual(v.list.houses.map((x) => x.label), ['1 Fake St', '2 Fake St'], 'his early save changed nothing');
  assert.deepEqual(v.requests.map((r) => [r.name, r.code]), [['Sam b', a.code]]);
  assert.ok(!JSON.stringify([...n8n.table.values()]).includes(a.s), 'the secret itself is not stored');
  assert.equal(await act('approve', v.requests[0].id), 200);
  assert.deepEqual((await get(a.s)).latest.state.routes[0].stops.map((s) => s.label), ['1 Fake St', '2 Fake St']);
  assert.equal((await save(a.s, [1, 2, 3])).accepted, true);
  assert.equal((await view()).list.houses.length, 3);
});

test('Keep last stays with the saved house', async () => {
  const a = await ask('Keeper');
  await act('approve', (await view()).requests[0].id);
  const state = listOf([1, 2]);
  state.routes[0].stops[1].keepLast = true;
  assert.equal((await pub({ a: 'save', secret: a.s, state, base: null, changedAgoMs: 0, edited: true })).accepted, true);
  const got = (await get(a.s)).latest.state.routes[0].stops;
  assert.deepEqual(got.map((s) => !!s.keepLast), [false, true]);
});

test('houses handed over never replace the leader\'s list, only join its history', async () => {
  assert.equal((await hand([1, 2])).accepted, true);
  assert.equal((await hand([1, 2])).accepted, true, 'tapping twice is fine');
  assert.equal((await hand([5])).accepted, false);
  const v = await view();
  assert.equal(v.list.houses.length, 2);
  assert.deepEqual(v.versions.map((x) => x.houses), [1, 2]);
  assert.equal((await hand([])).status, 400);
  assert.equal((await hand([7], { Origin: 'https://evil.example' })).status, 403);
});

test('data/ is not served, however the path is spelled, and the old save address is gone', async () => {
  const raw = (path, method = 'GET') => new Promise((ok) => request(base + '/', { path, method }, (r) => { r.resume(); ok(r.statusCode); }).end());
  for (const p of ['/data/leader-key.txt', '/%64ata/leader-key.txt', '/./data/leader-key.txt', '/x/../data/leader-key.txt', '/%64ata/', '/data/planner/']) for (const m of ['GET', 'HEAD']) assert.equal(await raw(p, m), 404, p);
  assert.equal((await post('/api/planner', {})).status, 404);
  for (const p of ['/data/starter.json', '/.git/config', '/%2egit/config', '/.gitignore']) assert.equal(await raw(p), 404, p);
  for (const p of ['/api/people?q=a', '/api/signups', '/api/leader', '/api/resolve?u=x']) {
    const code = (headers) => new Promise((ok) => request(base + p, { headers }, (r) => { r.resume(); ok(r.statusCode); }).end());
    assert.equal(await code({ Host: 'evil.example' }), 403, p);
    assert.equal(await code({ Origin: 'https://evil.example' }), 403, p);
  }
  assert.equal((await post('/api/parse', { text: 'x' }, { Origin: 'https://evil.example' })).status, 403);
  const rebind = await new Promise((ok) => request(base + '/api/leader', { headers: { Host: 'evil.example' } }, (r) => { r.resume(); ok(r.statusCode); }).end());
  assert.equal(rebind, 403);
  assert.equal((await post('/api/leader', { do: 'approve' }, { 'Content-Type': 'text/plain' })).status, 415);
});

test('after one approval everybody else is refused, and simultaneous approvals let in exactly one', async () => {
  const all = await Promise.all(['A', 'B', 'C', 'D'].map((n, i) => ask(n, undefined, '192.0.2.' + i)));
  n8n.delay = 20;
  const codes = await Promise.all((await view()).requests.map((r) => act('approve', r.id)));
  n8n.delay = 0;
  assert.deepEqual(codes.sort(), [200, 409, 409, 409]);
  const states = await Promise.all(all.map((x) => get(x.s)));
  assert.equal(states.filter((x) => x.state === 'approved').length, 1);
  assert.equal(states.filter((x) => x.state === 'closed' && !('latest' in x)).length, 3);
  assert.equal((await ask('Late')).state, 'closed');
  assert.equal(n8n.table.size, 5, 'a late request is not even stored');
});

test('decline, remove access, let in a different phone', async () => {
  const a = await ask('A');
  await act('decline', (await view()).requests[0].id);
  assert.equal((await get(a.s)).state, 'declined');
  await ask('A', a.s);
  await act('approve', (await view()).requests[0].id);
  assert.equal(await act('reopen'), 200);
  const b = await ask('A new phone');
  assert.equal((await get(a.s)).state, 'approved', 'the old phone works until the new one is approved');
  await act('approve', (await view()).requests[0].id);
  assert.equal((await get(a.s)).state, 'removed');
  assert.equal((await get(b.s)).state, 'approved');
  await act('remove');
  const gone = await get(b.s);
  assert.equal(gone.state, 'removed');
  assert.equal(gone.latest, undefined);
  for (const x of ['save', 'history', 'version', 'progress']) assert.deepEqual(await pub({ a: x, secret: b.s, state: listOf([6]) }), { ok: true, state: 'removed' });
});

test('run progress: only from the approved phone, only known fields', async () => {
  const a = await ask('A');
  const p = { channelId: 'chan', changedAgoMs: 0, evil: 1, track: { phase: 'at-stop', cur: 't2', status: { t1: 'visited' }, since: 5, history: [{ big: 1 }], x: 'y' } };
  await pub({ a: 'progress', secret: a.s, ...p });
  assert.equal(n8n.table.has('lead'), false);
  await act('approve', (await view()).requests[0].id);
  assert.equal((await pub({ a: 'progress', secret: a.s, ...p })).accepted, true);
  assert.ok(!/evil|big|"x"/.test(n8n.table.get('lead').body));
  assert.deepEqual({ ...(await view()).leader.progress, at: 0 }, { at: 0, phase: 'at-stop', sung: 1 });
  for (const bad of [{ channelId: '<b>' }, { track: { ...p.track, phase: 'x' } }, { track: { ...p.track, status: { t1: 'no' } } }, { track: null }, { pad: 'x'.repeat(61000) }]) assert.equal((await pub({ a: 'progress', secret: a.s, ...p, ...bad })).ok, false);
});

test('forged, missing or odd secrets and names get nothing', async () => {
  const a = await ask('A');
  await act('approve', (await view()).requests[0].id);
  const hash = createHash('sha256').update(a.s).digest('hex');
  for (const s of [undefined, null, '', 'x', hash, a.s + 'A', a.s.slice(1), { a: 1 }, [a.s], true]) {
    const r = await pub({ a: 'get', secret: s });
    assert.ok(!('latest' in r) && r.state !== 'approved', String(s));
  }
  assert.equal((await get(secret())).state, 'closed');
  n8n.table.clear();
  assert.equal((await ask(' \u200b ')).error, 'name');
  assert.equal((await ask('n'.repeat(500))).state, 'waiting');
  assert.equal((await view()).requests[0].name.length, 40);
});

test('nobody can approve from the public side', async () => {
  const a = await ask('A');
  const rid = (await view()).requests[0].id;
  const row = { rid: 'access', hash: rid.slice(2), state: 'locked' };
  for (const b of ['set', 'del', 'all', 'read', 'approve', '__proto__']) assert.equal((await pub({ a: b, secret: a.s, row, do: 'approve', id: rid })).state, 'waiting', b);
  const owner = (headers) => fetch(n8n.url + '-owner', { method: 'POST', headers, body: JSON.stringify({ a: 'set', row }) }).then((r) => r.json());
  assert.equal((await owner({})).ok, false, 'no key');
  assert.equal((await owner({ 'x-carol-key': 'guess' })).ok, false, 'wrong key');
  assert.equal((await owner({ 'x-carol-key': KEY, 'cf-ray': '1' })).ok, false, 'even the right key, through the tunnel');
  assert.equal((await post('/api/leader', { do: 'approve', id: rid }, { Origin: 'https://david-bratkov.github.io' })).status, 403);
  assert.equal((await fetch(base + '/api/leader', { headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await fetch(base + '/approve')).headers.get('x-frame-options'), 'DENY');
  assert.equal((await get(a.s)).state, 'waiting');
});

test('too many requests are capped, and one address cannot fill the list', async () => {
  const same = [];
  for (let i = 0; i < 4; i++) same.push((await ask('S' + i)).state || 'busy');
  assert.deepEqual(same, ['waiting', 'waiting', 'waiting', 'busy']);
  const many = [];
  for (let i = 0; i < 9; i++) many.push((await ask('M' + i, undefined, '198.51.100.' + i)).state || 'busy');
  assert.equal(many.filter((x) => x === 'waiting').length, 7);
});

test('n8n down: approving fails cleanly, and after the event nothing is served', async () => {
  const a = await ask('A');
  const rid = (await view()).requests[0].id;
  n8n.down = true;
  assert.equal(await act('approve', rid), 502);
  assert.equal((await fetch(base + '/api/leader')).status, 502);
  n8n.down = false;
  assert.equal((await get(a.s)).state, 'waiting');
  assert.equal(await act('approve', rid), 200);
  n8n.now = Date.parse('2026-12-30T00:00:00Z');
  assert.deepEqual(await get(a.s), { ok: true, state: 'over' });
});

test('every version the leader saves is copied to this server', async () => {
  const a = await ask('A');
  await act('approve', (await view()).requests[0].id);
  const one = await save(a.s, [1]);
  const two = await save(a.s, [1, 2]);
  assert.equal(one.accepted, true);
  assert.equal(two.accepted, true);
  const want = [one.latest.id, two.latest.id].map((i) => `v${String(i).padStart(13, '0')}.json`);
  assert.equal(new Set(want).size, 2);
  const exited = new Promise((r) => { if (proc.exitCode !== null || proc.signalCode !== null) r(); else proc.once('exit', r); });
  proc.kill('SIGKILL');
  await exited;
  const plannerDir = join(dir, 'data', 'planner');
  const listFiles = () => { try { return readdirSync(plannerDir).filter((f) => /^v\d+\.json$/.test(f)); } catch { return []; } };
  const baseline = new Set(listFiles());
  proc = start();
  for (let i = 0; i < 400; i++) { try { await fetch(base + '/approve'); break; } catch { await sleep(25); } }
  let files = [];
  for (let i = 0; i < 400 && !want.every((f) => files.includes(f)); i++) { await sleep(50); files = listFiles(); }
  for (const f of want) assert.ok(files.includes(f), f + ' is copied');
  assert.deepEqual(files.filter((f) => !baseline.has(f)).sort(), want.sort(), 'and nothing else');
  n8n.table.clear();
  assert.equal((await view()).saved.houses.length, 2, 'and can be handed over again');
  assert.equal((await hand(null)).accepted, true);
});

test('the host sees which screen the leader is on, only from the approved phone', async () => {
  const a = await ask('A');
  const seen = { screen: 'run', sheet: 'more', step: { tok: 't1', picking: true, x: 'EVIL' }, x: 'EVIL' };
  await pub({ a: 'seen', secret: a.s, seen });
  assert.equal(n8n.table.has('seen'), false);
  await hand([1, 2]);
  await act('approve', (await view()).requests[0].id);
  assert.equal((await view()).seen, null);
  await pub({ a: 'get', secret: a.s, seen });
  const v = await view();
  assert.deepEqual({ ...v.seen, at: 0 }, { at: 0, screen: 'run', sheet: 'more', step: { tok: 't1', picking: true } });
  assert.equal(v.list.state.routes[0].stops.length, 2);
  assert.equal((await (await fetch(base + '/api/leader?have=' + v.list.at)).json()).list.state, undefined, 'the list is sent once');
  await pub({ a: 'seen', secret: a.s, seen: { screen: '<b>' } });
  assert.equal((await view()).seen.screen, 'run');
});

test('the viewer page cannot reach the live channel, n8n or this server', async () => {
  const r = await fetch(base + '/viewer');
  const html = await r.text();
  assert.ok(html.indexOf('js/view-boot.js') > 0 && html.indexOf('js/view-boot.js') < html.indexOf('js/home.js'));
  const connect = /connect-src ([^;]*)/.exec(r.headers.get('content-security-policy'))[1];
  assert.ok(!/self|\*|mqtt|hivemq|n8n|wss/.test(connect), connect);
});

test('short map links: approved phone only, only Google\'s two hosts, one hop at a time, limited', async () => {
  const a = await ask('A');
  const link = (url) => pub({ a: 'link', secret: a.s, url });
  n8n.links = { 'https://maps.app.goo.gl/AbC123xyz': 'https://www.google.com/maps/place/1+Fake+St/@45.1,-122.1,17z', 'https://goo.gl/maps/xyz987': 'https://maps.app.goo.gl/AbC123xyz?g_st=ic', 'https://maps.app.goo.gl/evil': 'http://127.0.0.1:5678/', 'https://maps.app.goo.gl/evil2': 'https://www.google.com.evil.example/maps/' };
  assert.equal((await link('https://maps.app.goo.gl/AbC123xyz')).state, 'waiting');
  assert.deepEqual(n8n.followed, []);
  await act('approve', (await view()).requests[0].id);
  assert.match((await link('https://maps.app.goo.gl/AbC123xyz?g_st=ic')).url, /place\/1\+Fake/);
  assert.equal((await link('https://goo.gl/maps/xyz987')).next, 'https://maps.app.goo.gl/AbC123xyz');
  assert.equal((await link('https://maps.app.goo.gl/evil')).ok, false);
  assert.equal((await link('https://maps.app.goo.gl/evil2')).ok, false);
  const n = n8n.followed.length;
  for (const bad of ['http://maps.app.goo.gl/AbC123xyz', 'https://maps.app.goo.gl@127.0.0.1/AbC123', 'https://maps.app.goo.gl.evil.example/AbC123', 'https://127.0.0.1/maps/abcd', 'https://goo.gl/abcdef', 'https://maps.app.goo.gl:8080/abcdef', 'https://maps.app.goo.gl/../abcd', 'https://maps.app.goo.gl/abcd#@x', 7, null]) assert.equal((await link(bad)).ok, false, String(bad));
  assert.equal(n8n.followed.length, n);
  let busy = 0;
  for (let i = 0; i < 25; i++) if ((await link('https://maps.app.goo.gl/AbC123xyz')).error === 'busy') busy++;
  assert.ok(busy >= 5);
});

test('debugging log: approved phone only, known fields only, moved to this server, off means off', async () => {
  const a = await ask('A');
  const t = Date.now();
  const log = (n, ev) => ({ sid: '0123456789', n, t0: t - 1000, now: t, app: 1, w: 390, h: 664, ev });
  const send = (n, ev) => pub({ a: 'log', secret: a.s, log: log(n, ev) });
  const ev = [[0, 'tap', { x: 10, y: 20, c: 'start-btn', typed: 'EVIL' }], [5, 'list', { op: 'open', ids: ['s1', '<b>'] }], [9, 'evil', { x: 1 }], [10, 'error', { m: 'Boom', at: 'app.js:1:2' }]];
  assert.equal((await send(0, ev)).log, undefined);
  assert.equal([...n8n.table.keys()].some((k) => k.startsWith('log')), false, 'not before approval');
  await hand([1, 2]);
  await act('approve', (await view()).requests[0].id);
  assert.equal((await get(a.s)).log, true);
  assert.equal((await send(0, ev)).log, true);
  assert.equal((await send(0, ev)).log, true, 'the same batch again');
  for (const bad of [log(-1, ev), log(1, []), { ...log(1, ev), sid: '../x' }, log(1, Array(401).fill(ev[0])), null]) assert.equal((await pub({ a: 'log', secret: a.s, log: bad })).ok, false);
  const read = async (q = '') => (await fetch(base + '/api/leader/log' + q));
  await new Promise((r) => setTimeout(r, 0));
  const s = (await (await read()).json()).sessions;
  assert.deepEqual(s.map((x) => [x.events, x.errors]), [[3, 1]]);
  assert.equal([...n8n.table.keys()].some((k) => k.startsWith('log:')), false, 'moved out of n8n');
  const one = await (await read('?sid=0123456789')).json();
  assert.equal(one.events.length, 3);
  assert.ok(!/EVIL|<b>/.test(JSON.stringify(one)));
  const text = await (await read('?text=1')).text();
  assert.match(text, /tap x=10 y=20 c=start-btn/);
  assert.ok(!text.includes('Fake St'));
  assert.equal((await fetch(base + '/api/leader/log', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal(await act('log-off'), 200);
  assert.equal((await get(a.s)).log, false);
  assert.equal((await send(1, ev)).log, false);
  assert.equal([...n8n.table.keys()].some((k) => k.startsWith('log:')), false);
  assert.equal((await view()).log, false);
});

test('church sign-ups: only the approved leader gets them, clean and oldest first', async () => {
  const good = { household: 'Fake <b>\u202e', address: ' 1  Fake St ', lat: 45, lng: null, ready_from: '18:00', no_after: 'x', phone: '(360) 555-0123<', created: '2026-12-25T18:00:00Z', note: 'private', createdAt: 'x' };
  n8n.signups = [{ ...good, id: 2, address: 'x'.repeat(5000) }, { ...good, id: 1 }, {}];
  const send = (b) => pub(b);
  const a = await ask('Sam'), other = await ask('Kim');
  const refused = async (s) => { const d = await pub({ a: 'signups', secret: s }); assert.ok(!('signups' in d) && !JSON.stringify(d).includes('Fake'), JSON.stringify(d)); await assert.rejects(fetchSignups(s, send)); };
  for (const s of [undefined, '', 'x', secret(), a.s]) await refused(s);
  const id = (await view()).requests.find((r) => r.code === a.code).id;
  await act('approve', id);
  const list = await fetchSignups(a.s, send);
  assert.deepEqual(list[0], { id: 1, household: 'Fake b', address: '1 Fake St', lat: 45, lng: null, ready_from: '18:00', no_after: '', phone: '(360) 555-0123', created: '2026-12-25T18:00:00Z' });
  assert.deepEqual([list.length, list[1].address.length], [2, 200]);
  n8n.signups = Array.from({ length: 600 }, (_, i) => ({ ...good, id: i + 1 }));
  const many = await fetchSignups(a.s, send);
  assert.deepEqual([many.length, many[0].id, many[499].id], [500, 101, 600]);
  n8n.signups = [];
  assert.deepEqual(await fetchSignups(a.s, send), []);
  await refused(other.s);
  await act('remove', id);
  await refused(a.s);
});

test('sign-ups he added or hid are saved with the list; a list without them stays as it was', async () => {
  const a = await ask('Sam');
  await hand([1, 2]);
  await act('approve', (await view()).requests[0].id);
  const old = (await get(a.s)).latest;
  assert.ok(!('signups' in old.state.routes[0]));
  const put = (signups, base) => { const state = structuredClone(old.state); state.routes[0].signups = signups; return pub({ a: 'save', secret: a.s, state, base, changedAgoMs: 0, edited: true }); };
  assert.equal((await put([], old.id)).latest.id, old.id, 'an empty field is the same list, not a new version');
  const ok = { k: 'signup-1', s: 'added', at: '2026-12-25T18:00:00Z' };
  const r = await put([ok, { ...ok, s: 'x' }, { ...ok, k: 'x'.repeat(201) }, { ...ok, at: 5 }, null, { ...ok, k: 'signup-2', s: 'hidden', more: 1 }], old.id);
  assert.equal(r.accepted, true);
  assert.deepEqual((await get(a.s)).latest.state.routes[0].signups, [ok, { ...ok, k: 'signup-2', s: 'hidden' }]);
  assert.equal((await view()).list.houses.length, 2, 'the host page still reads it');
  assert.equal((await put(Array(400).fill(ok), r.latest.id)).latest.state.routes[0].signups.length, 300);
});

test('run helper: asks with run, David approves it separately, and it only controls the run', async () => {
  const askRun = async (name, s = secret()) => ({ s, ...(await pub({ a: 'ask', name, secret: s, role: 'run' })) });
  const lead = await ask('Lead');
  const tim = await askRun('Tim');
  assert.equal(tim.state, 'waiting');
  const v0 = await view();
  assert.deepEqual(v0.requests.map((r) => [r.name, r.role]), [['Lead', ''], ['Tim', 'run']]);
  await act('approve', v0.requests.find((r) => r.name === 'Lead').id);
  assert.equal((await get(lead.s)).latest, null);
  assert.equal(await save(lead.s, [1, 2]).then((r) => r.accepted), true);
  // Helper slot is still open, so Tim can be approved while the leader keeps the list.
  assert.equal(await act('approve', v0.requests.find((r) => r.name === 'Tim').id), 200);
  const v = await view();
  assert.equal(v.leader.name, 'Lead');
  assert.equal(v.helper.name, 'Tim');
  assert.equal((await get(lead.s)).latest.state.routes[0].stops.length, 2, 'the leader is not replaced');
  // Tim sees the list and progress, publishes live status, writes run progress, and can do nothing else.
  const tg = await pub({ a: 'get', secret: tim.s });
  assert.equal(tg.state, 'approved');
  assert.deepEqual(tg.latest.state.routes[0].stops.map((s) => s.label), ['1 Fake St', '2 Fake St']);
  assert.ok(!('log' in tg) && !('signups' in tg));
  for (const b of [{ a: 'save', state: listOf([9]), base: tg.latest.id, changedAgoMs: 0 }, { a: 'history' }, { a: 'version', id: tg.latest.id }, { a: 'signups' }, { a: 'log', log: {} }, { a: 'seen', seen: { screen: 'run' } }, { a: 'link', url: 'https://maps.app.goo.gl/AbC123xyz' }, { a: 'all' }, { a: 'set', row: { rid: 'access' } }]) assert.equal((await pub({ ...b, secret: tim.s })).ok, false, b.a);
  assert.equal((await save(lead.s, [1, 2])).latest.state.routes[0].stops.length, 2, 'the list is unchanged');
  const pass = await pub({ a: 'pass', secret: tim.s, topic: 'A'.repeat(43) });
  assert.ok(pass.ok && /^\d+\./.test(pass.pass || ''), 'live status pass');
  // Shared run: marks, order and Undo history go both ways; the newest change wins.
  const snap = { phase: 'traveling', cur: 't1', from: null, since: 1, firstLegSec: null, firstFor: null, firstFixed: true, status: {}, order: ['t2', 't3'], evil: 1 };
  const ptrack = { phase: 'traveling', cur: 't2', from: 't1', since: 2, firstLegSec: null, firstFor: null, firstFixed: true, status: { t1: 'visited' }, order: ['t3'], history: [snap], x: 'y' };
  n8n.now = 900000;
  const p1 = await pub({ a: 'progress', secret: tim.s, channelId: 'chan', track: ptrack, changedAgoMs: 0 });
  assert.equal(p1.accepted, true);
  assert.ok(Number.isFinite(p1.at));
  const got = (await get(lead.s)).progress.chan;
  assert.equal(got.track.cur, 't2');
  assert.deepEqual(got.track.order, ['t3']);
  assert.deepEqual(got.track.history, [{ phase: 'traveling', cur: 't1', from: null, since: 1, firstLegSec: null, firstFor: null, firstFixed: true, status: {}, order: ['t2', 't3'] }]);
  assert.ok(!/"evil"|"x"|"y"/.test(n8n.table.get('lead').body));
  assert.deepEqual({ ...(await view()).leader.progress, at: 900000 }, { at: 900000, phase: 'traveling', sung: 1 });
  // An older tap from the leader does not overwrite the helper's newer one.
  const old = await pub({ a: 'progress', secret: lead.s, channelId: 'chan', track: { ...ptrack, cur: 't3' }, changedAgoMs: 5000 });
  assert.equal(old.accepted, false);
  assert.equal((await get(tim.s)).progress.chan.track.cur, 't2');
  // The helper is removed on its own; the leader keeps working.
  assert.equal(await act('helper-remove'), 200);
  assert.equal((await pub({ a: 'get', secret: tim.s })).state, 'removed');
  assert.equal((await get(lead.s)).latest.state.routes[0].stops.length, 2);
  assert.equal(await save(lead.s, [1, 2]).then((r) => r.accepted), true);
  // Let a different helper ask; approving them replaces only the helper.
  assert.equal(await act('helper-reopen'), 200);
  const tim2 = await askRun('Tim two');
  const req2 = (await view()).requests.find((r) => r.name === 'Tim two');
  assert.equal(await act('approve', req2.id), 200);
  assert.equal((await pub({ a: 'get', secret: tim2.s })).state, 'approved');
  assert.equal((await get(lead.s)).state, 'approved');
  assert.equal(await act('helper-lock'), 200);
  assert.equal((await askRun('Tim three')).state, 'closed');
});

test('run helper: a leader reopen leaves waiting helper requests alone', async () => {
  const lead = await ask('Lead');
  await act('approve', (await view()).requests.find((r) => r.name === 'Lead').id);
  const tim = await pub({ a: 'ask', name: 'Tim', secret: secret(), role: 'run' });
  assert.equal(tim.state, 'waiting');
  assert.equal(await act('reopen'), 200);
  assert.equal((await view()).requests.filter((r) => r.role === 'run').length, 1, 'the helper request stays');
  assert.equal(await act('decline', (await view()).requests.find((r) => r.role === 'run').id), 200);
  assert.equal(await act('helper-reopen'), 200);
  assert.equal((await view()).requests.length, 0);
  void lead;
});

test('the link for another leader carries the key after the #, and nothing else counts as one', async () => {
  const { joinLink, joinSecret } = await import('../js/access.js');
  const key = 'k'.repeat(43), link = joinLink('https://example.test/', key);
  assert.equal(new URL(link).pathname, '/lead');
  assert.ok(!new URL(link).search && new URL(link).hash === '#join=' + key);
  assert.equal(joinSecret(new URL(link).hash), key);
  for (const bad of ['', '#', '#join=', '#join=' + 'k'.repeat(42), '#join=' + 'k'.repeat(44), '#x=' + key]) assert.equal(joinSecret(bad), '', bad);
});
