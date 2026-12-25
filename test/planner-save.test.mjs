// The saved planner list: serve.py /api/planner and js/sync.js, run against a real serve.py copied
// to a temporary folder, so the real data/ is never touched. All addresses are made up.
import assert from 'node:assert/strict';
import { test, before, after, beforeEach } from 'node:test';
import { spawn } from 'node:child_process';
import { mkdtempSync, cpSync, rmSync, mkdirSync, writeFileSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSync, packState, versionDate } from '../js/sync.js';

const dir = mkdtempSync(join(tmpdir(), 'carol-save-'));
const saved = join(dir, 'data', 'planner');
let port, base, proc;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function up() {
  proc = spawn('python3', ['serve.py', String(port)], { cwd: dir, stdio: 'ignore' });
  for (let i = 0; i < 100; i++) { try { await fetch(base + 'api/planner'); return; } catch { await sleep(50); } }
  throw new Error('serve.py did not start');
}
async function down() { const p = proc; const gone = new Promise((r) => p.once('exit', r)); p.kill('SIGKILL'); await gone; }

before(async () => {
  cpSync(new URL('../serve.py', import.meta.url), join(dir, 'serve.py'));
  mkdirSync(join(dir, 'data'));
  writeFileSync(join(dir, 'data', 'directory.json'), '{"households":[]}');
  writeFileSync(join(dir, 'data', 'starter.json'), '{"routes":[]}');
  port = await new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  base = `http://127.0.0.1:${port}/`;
  await up();
});
after(async () => { await down(); rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => rmSync(saved, { recursive: true, force: true }));

const stop = (n) => ({ id: 's' + n, label: `${n} Fake St, Testville, OR`, lat: 45 + n / 1000, lng: -122, publicName: '', token: 'tok' + n });
const listOf = (ns, extra = {}) => ({ version: 2, activeRouteId: 'r1', seenStarters: [], routes: [{ id: 'r1', name: 'Test', channelId: 'chan1', minutesPerHouse: 5, stops: ns.map(stop), ...extra }] });
const EMPTY = () => listOf([]);

const hdrs = () => ({ 'Content-Type': 'application/json', Origin: base.slice(0, -1) });
const post = (path, body, headers = hdrs()) => fetch(base + path, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
const get = async (path) => (await fetch(base + path)).json();
const ids = (rec) => rec.state.routes[0].stops.map((s) => s.id).join();
const save = async (ns, more = {}) => (await post('api/planner', { state: packState(listOf(ns)), base: null, changedAgoMs: 0, edited: true, ...more })).json();

/** A pretend phone: its own storage, the real sync code, the real server. */
function phone(state = EMPTY(), storage = new Map()) {
  const p = {
    state, storage, net: 'ok', isRunning: false, isBusy: false, status: '', run: null, adopted: 0, calls: 0,
    ids: () => p.state.routes[0].stops.map((s) => s.id).join(),
    set(ns) { p.state = listOf(ns); p.sync.changed(); return p.sync.sync(); },
  };
  p.sync = createSync({
    url: base + 'api/',
    storage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) },
    fetch: async (u, i) => {
      p.calls++;
      if (p.net === 'down') throw new TypeError('no network');
      if (p.net === 'old') return new Response('<h1>404</h1>', { status: 404 });
      return fetch(u, { ...i, keepalive: false, headers: { ...i.headers, Origin: base.slice(0, -1) } });
    },
    getState: () => p.state, extras: () => ({}), running: () => p.isRunning, busy: () => p.isBusy,
    adopt: (s) => { p.adopted++; p.state = { ...EMPTY(), ...structuredClone(s) }; p.sync.changed(); },
    onStatus: (k) => { p.status = k; }, onAdopt: (x) => { p.info = x; }, onRun: (x) => { p.run = x; },
  });
  return p;
}

// ------------------------------------------------------------------ server

test('server: saves, keeps history, returns old versions, skips identical saves', async () => {
  const a = await save([1, 2]);
  assert.equal(a.accepted, true);
  assert.equal((await save([1, 2])).latest.id, a.latest.id, 'same list again is not a new version');
  const b = await save([1, 2, 3], { base: a.latest.id });
  const h = (await get('api/planner/history')).versions;
  assert.deepEqual(h.map((v) => [v.houses, v.latest]), [[3, true], [2, false]]);
  assert.equal(ids((await get('api/planner')).latest), 's1,s2,s3');
  assert.equal(ids((await get('api/planner/version?id=' + a.latest.id)).version), 's1,s2');
  assert.ok(b.latest.id > a.latest.id);
  assert.ok(readdirSync(saved).every((f) => /^v\d+\.json$/.test(f)), 'no temporary files left');
  assert.equal(statSync(join(saved, readdirSync(saved)[0])).mode & 0o077, 0, 'private files');
});

test('server: a stale phone with an older change goes to history, a newer change wins', async () => {
  const a = await save([1, 2]);
  const old = await save([7], { changedAgoMs: 3600e3 });
  assert.equal(old.accepted, false);
  assert.equal(old.latest.id, a.latest.id);
  assert.equal((await save([8], { changedAgoMs: null })).accepted, false, 'unknown age never wins');
  await sleep(20);
  assert.equal((await save([9])).accepted, true);
  assert.deepEqual((await get('api/planner/history')).versions.map((v) => v.houses).sort(), [1, 1, 1, 2]);
});

test('server: refuses bad, empty, huge and cross-site requests', async () => {
  const good = { state: packState(listOf([1])), base: null, changedAgoMs: 0, edited: true };
  const code = async (body, headers) => (await post('api/planner', body, headers)).status;
  assert.equal(await code({ ...good, state: packState(EMPTY()) }), 400);
  assert.equal(await code('{nope'), 400);
  assert.equal(await code('[]'), 400);
  assert.equal(await code('['.repeat(100000)), 400);
  assert.equal(await code(JSON.stringify(good).replace('"lat":45.001', '"lat":NaN')), 400);
  assert.equal(await code(JSON.stringify(good).replace('"lat":45.001', '"lat":1e999')), 400);
  assert.equal(await code({ ...good, state: { ...good.state, googleKey: 'x' } }), 400);
  assert.equal(await code('x'.repeat(600 * 1024)), 413);
  assert.equal(await code(good, { ...hdrs(), 'Content-Type': 'text/plain' }), 415);
  assert.equal(await code(good, { ...hdrs(), Origin: 'https://evil.example' }), 403);
  assert.equal(await code(good, { ...hdrs(), Origin: 'null' }), 403);
  assert.equal(await code(good, { 'Content-Type': 'application/json' }), 403, 'no Origin');
  assert.equal(await code(good, { ...hdrs(), 'Sec-Fetch-Site': 'cross-site' }), 403);
  const rebind = await new Promise((ok) => request({ host: '127.0.0.1', port, path: '/api/planner', headers: { Host: 'evil.example' } }, (r) => { r.resume(); ok(r.statusCode); }).end());
  assert.equal(rebind, 403, 'another host name pointed at this machine');
  assert.equal((await get('api/planner')).latest, null, 'nothing was stored');
  for (const q of ['../../directory', '1', '', '9999999999999', '%2e%2e']) assert.equal((await fetch(base + 'api/planner/version?id=' + q)).status, 404);
});

test('server: data/ is not served, however the path is spelled', async () => {
  await save([1]);
  const raw = (path, method = 'GET') => new Promise((ok) => request({ host: '127.0.0.1', port, path, method }, (r) => { r.resume(); ok(r.statusCode); }).end());
  const file = 'data/planner/' + readdirSync(saved)[0];
  for (const p of ['/' + file, '/' + file.replace('data', '%64ata'), '/./' + file, '/x/../' + file, '/data/directory.json', '/%64ata/directory.json', '/%64ata/', '/data/planner/']) {
    assert.equal(await raw(p), 404, p);
    assert.equal(await raw(p, 'HEAD'), 404, 'HEAD ' + p);
  }
  assert.equal(await raw('/data/starter.json'), 200);
});

test('server: many saves at once all land in history, and it survives a restart and a broken file', async () => {
  await Promise.all(Array.from({ length: 20 }, (_, i) => save([i + 1])));
  assert.equal((await get('api/planner/history')).versions.length, 20);
  const top = (await get('api/planner')).latest;
  writeFileSync(join(saved, 'v9999999999999.json'), '{"half');
  await down();
  await up();
  assert.deepEqual((await get('api/planner')).latest, top);
});

// ------------------------------------------------------------------ phones

test('phone: the packed list has no caches or device choices', () => {
  const s = listOf([1], { provider: 'google', matrix: { at: 1 }, result: {}, track: {}, googleKey: 'SECRET' });
  s.googleKey = 'SECRET';
  const t = JSON.stringify(packState(s));
  for (const bad of ['SECRET', 'provider', 'matrix', 'track', 'result']) assert.ok(!t.includes(bad), bad);
});

test('phone: saves by itself, and an emptied phone gets the list back', async () => {
  const a = phone();
  await a.sync.sync();
  assert.equal(a.status, 'off');
  await a.set([1, 2]);
  assert.equal(a.status, 'saved');
  const wiped = phone();
  await wiped.sync.sync();
  assert.equal(wiped.ids(), 's1,s2');
  assert.deepEqual(wiped.info, { houses: 2, replaced: false });
  assert.equal(wiped.status, 'saved');
  assert.equal((await get('api/planner/history')).versions.length, 1);
});

test('phone: an empty or fresh phone never replaces the saved list', async () => {
  await phone().set([1, 2, 3]);
  const fresh = phone();
  fresh.net = 'down';
  await fresh.sync.sync();
  assert.equal(fresh.status, 'off');
  await fresh.set([9]); // one house typed before the server answered
  assert.equal(fresh.status, 'unsaved');
  fresh.net = 'ok';
  await fresh.sync.sync();
  assert.equal(fresh.ids(), 's1,s2,s3');
  assert.equal(ids((await get('api/planner')).latest), 's1,s2,s3');
  assert.deepEqual((await get('api/planner/history')).versions.map((v) => v.houses), [1, 3], 'the typed house is in history');
});

test('phone: removing every house is kept on this phone but the saved list stays', async () => {
  const a = phone();
  await a.set([1, 2]);
  await a.set([]);
  assert.equal(a.status, 'cleared');
  await a.sync.sync();
  assert.equal(a.ids(), '', 'does not come back by itself');
  const again = phone(EMPTY(), a.storage);
  await again.sync.sync();
  assert.equal(again.ids(), '', 'nor after a reload');
  assert.equal(ids((await get('api/planner')).latest), 's1,s2');
  await a.set([5]);
  assert.equal(ids((await get('api/planner')).latest), 's5');
});

test('phone: houses removed before they were saved still reach the history', async () => {
  const a = phone();
  await a.sync.sync();
  a.state = listOf([1, 2]);
  a.sync.changed();
  await a.set([]);
  assert.equal(ids((await get('api/planner')).latest), 's1,s2');
  assert.equal(a.status, 'cleared');
});

test('two phones: the newer change wins, the other is in history, and nobody loses anything', async () => {
  const a = phone();
  await a.set([1, 2]);
  const b = phone();
  await b.sync.sync();
  a.net = 'down';
  await a.set([1, 2, 3]); // older change, not sent
  await sleep(30);
  await b.set([1, 2, 4]); // newer change, sent
  a.net = 'ok';
  await a.sync.sync();
  assert.equal(a.ids(), 's1,s2,s4');
  assert.equal(a.info.replaced, true);
  b.net = 'down';
  await b.set([6]);
  await a.set([7]);
  await sleep(30);
  await b.set([6, 8]); // now the offline phone has the newer change
  b.net = 'ok';
  await b.sync.sync();
  assert.equal(b.ids(), 's6,s8');
  await a.sync.sync();
  assert.equal(a.ids(), 's6,s8');
  const seen = [];
  for (const v of (await get('api/planner/history')).versions) seen.push(ids((await get('api/planner/version?id=' + v.id)).version));
  for (const want of ['s1,s2', 's1,s2,s3', 's1,s2,s4', 's7', 's6,s8']) assert.ok(seen.includes(want), want);
});

test('phone: a run underway is never swapped for another list, nor is someone mid-edit', async () => {
  const a = phone();
  await a.set([1, 2]);
  const b = phone();
  await b.sync.sync();
  await sleep(10);
  await b.set([1]);
  a.isRunning = true;
  await a.sync.sync();
  assert.equal(a.ids(), 's1,s2');
  assert.equal(await a.sync.restore((await get('api/planner/history')).versions[0].id), 'running');
  a.isRunning = false;
  a.isBusy = true;
  await a.sync.sync();
  assert.equal(a.ids(), 's1,s2');
  a.isBusy = false;
  await a.sync.sync();
  assert.equal(a.ids(), 's1');
});

test('phone: restoring puts the current list in history first, and does nothing when it cannot', async () => {
  const a = phone();
  await a.set([1, 2]);
  const first = (await get('api/planner')).latest.id;
  a.state = listOf([3]); // changed and not saved yet
  a.sync.changed();
  a.net = 'down';
  assert.equal(await a.sync.restore(first), 'offline');
  assert.equal(a.ids(), 's3');
  a.net = 'ok';
  assert.equal(await a.sync.restore(first), 'ok');
  await a.sync.sync();
  assert.equal(a.ids(), 's1,s2');
  assert.equal(a.status, 'saved');
  assert.deepEqual((await get('api/planner/history')).versions.map((v) => [v.houses, v.latest]), [[2, true], [1, false], [2, false]]);
});

test('phone: older serve.py without the endpoints: no status, no errors, picked up later', async () => {
  const a = phone(listOf([1]));
  a.net = 'old';
  await a.sync.sync();
  assert.equal(a.status, 'off');
  assert.equal(a.sync.supported(), false);
  await a.set([1, 2]);
  assert.equal(a.status, 'off');
  a.net = 'ok';
  await a.sync.sync();
  assert.equal(a.status, 'saved');
});

test('phone: a list from before this feature beats nothing but its real age counts', async () => {
  const a = phone(listOf([1, 2], { matrix: { at: Date.now() - 1000 } }));
  await a.sync.sync();
  const older = phone(listOf([9], { matrix: { at: Date.now() - 86400e3 } }));
  await older.sync.sync();
  assert.equal(older.ids(), 's1,s2');
  const newer = phone(listOf([1, 2, 3], { matrix: { at: Date.now() } }));
  await newer.sync.sync();
  assert.equal(newer.ids(), 's1,s2,s3');
  assert.equal((await get('api/planner/history')).versions.length, 3);
});

test('phone: run progress is saved, offered on an empty phone, and older progress never wins', async () => {
  const track = (cur, status) => ({ phase: 'at-stop', cur, from: null, since: Date.now(), status, history: [] });
  const a = phone();
  await a.set([1, 2, 3]);
  const lead = (t) => { a.storage.set('carolroute.go.chan1', JSON.stringify({ leader: true, track: t })); a.sync.poke(); };
  lead(track('tok1', {}));
  await a.sync.sync();
  a.net = 'down';
  lead(track('tok2', { tok1: 'visited' }));
  await a.sync.sync();
  assert.equal(a.status, 'unsaved');
  await sleep(20);
  await post('api/planner/progress', { channelId: 'chan1', track: track('tok3', { tok1: 'visited', tok2: 'visited' }), changedAgoMs: 0 });
  a.net = 'ok';
  await a.sync.sync();
  assert.equal(a.run, null, 'no offer to the phone that leads');
  const b = phone();
  await b.sync.sync();
  assert.deepEqual(b.run, { sung: 2, houses: 3 });
  assert.equal(b.storage.get('carolroute.go.chan1'), undefined, 'nothing happens until the tap');
  assert.equal(await b.sync.continueRun(), true);
  const p = JSON.parse(b.storage.get('carolroute.go.chan1'));
  assert.equal(p.leader, true);
  assert.equal(p.track.cur, 'tok3');
  assert.equal((await post('api/planner/progress', { channelId: 'chan1', track: { phase: 'x' }, changedAgoMs: 0 })).status, 400);
});

test('dates in the list are Pacific', () => {
  assert.equal(versionDate(Date.UTC(2026, 11, 26, 4, 5)), 'Fri, Dec 25, 8:05 PM');
});
