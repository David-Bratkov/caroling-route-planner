// The leader's saved list: js/sync.js through js/access.js against the real decision code of the n8n
// workflow (n8n/carol-leader.js) with a table in memory. All addresses are made up.
import assert from 'node:assert/strict';
import { test, before, after, beforeEach } from 'node:test';
import { randomBytes, createHash } from 'node:crypto';
import { fakeN8n } from './fake-n8n.mjs';
import { createSync, packState, versionDate } from '../js/sync.js';
import { leaderTransport } from '../js/access.js';

const n8n = fakeN8n('k');
const secret = randomBytes(32).toString('base64url');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
before(() => n8n.start());
after(() => n8n.stop());
beforeEach(() => {
  n8n.table.clear();
  n8n.now = 0;
  n8n.table.set('access', { rid: 'access', hash: createHash('sha256').update(secret).digest('hex'), state: 'locked', name: 'Sam', at: 1 });
});

const stop = (n) => ({ id: 's' + n, label: `${n} Fake St, Testville, OR`, lat: 45 + n / 1000, lng: -122, publicName: '', token: 'tok' + n });
const listOf = (ns, extra = {}) => ({ version: 2, activeRouteId: 'r1', seenStarters: [], routes: [{ id: 'r1', name: 'Test', channelId: 'chan1', minutesPerHouse: 5, stops: ns.map(stop), ...extra }] });
const EMPTY = () => listOf([]);
const send = async (body) => (await fetch(n8n.url, { method: 'POST', body: JSON.stringify(body) })).json();
const api = (a, more = {}) => send({ a, secret, ...more });
const ids = (rec) => rec.state.routes[0].stops.map((s) => s.id).join();
const save = (ns, more = {}) => api('save', { state: packState(listOf(ns)), base: null, changedAgoMs: 0, edited: true, ...more });

/** A pretend phone: its own storage, the real sync code, the real server rules. */
function phone(state = EMPTY(), storage = new Map()) {
  const p = {
    state, storage, net: 'ok', isRunning: false, isBusy: false, status: '', run: null, adopted: 0, ended: '',
    ids: () => p.state.routes[0].stops.map((s) => s.id).join(),
    set(ns) { p.state = listOf(ns); p.sync.changed(); return p.sync.sync(); },
  };
  p.sync = createSync({
    transport: leaderTransport(secret, (why) => { p.ended = why; }, async (body) => { if (p.net === 'down') throw new TypeError('no network'); return p.odd ? p.odd(body) : send(body); }),
    storage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) },
    getState: () => p.state, running: () => p.isRunning, busy: () => p.isBusy,
    adopt: (s) => { p.adopted++; p.state = { ...EMPTY(), ...structuredClone(s) }; p.sync.changed(); },
    onStatus: (k) => { p.status = k; }, onAdopt: ({ before, ...x }) => { p.info = x; p.before = before; }, onRun: (x) => { p.run = x; },
  });
  return p;
}

// ------------------------------------------------------------------ server rules

test('server: saves, keeps history, returns old versions, skips identical saves', async () => {
  const a = await save([1, 2]);
  assert.equal(a.accepted, true);
  assert.equal((await save([1, 2])).latest.id, a.latest.id, 'same list again is not a new version');
  await save([1, 2, 3], { base: a.latest.id });
  assert.deepEqual((await api('history')).versions.map((v) => [v.houses, v.latest]), [[3, true], [2, false]]);
  assert.equal(ids((await api('get')).latest), 's1,s2,s3');
  assert.equal(ids((await api('version', { id: a.latest.id })).version), 's1,s2');
  assert.equal((await api('version', { id: 5 })).ok, false);
});

test('server: a stale save with an older change goes to history, a newer change wins', async () => {
  n8n.now = 1.4e12;
  const a = await save([1, 2]);
  n8n.now += 60000;
  const old = await save([7], { changedAgoMs: 3600e3 });
  assert.equal(old.accepted, false);
  assert.equal(old.latest.id, a.latest.id);
  assert.equal((await save([8], { changedAgoMs: null })).accepted, false, 'unknown age never wins');
  assert.equal((await save([9])).accepted, true);
  assert.equal((await api('history')).versions.length, 4);
});

test('server: refuses bad, empty and huge lists, and drops unknown fields', async () => {
  const good = packState(listOf([1]));
  const ok = async (state) => (await api('save', { state, base: null, changedAgoMs: 0, edited: true })).ok;
  const withStop = (x) => ({ ...good, routes: [{ ...good.routes[0], stops: [{ ...stop(1), ...x }] }] });
  for (const bad of [null, [], {}, packState(EMPTY()), { ...good, routes: [good.routes[0], good.routes[0]] }, withStop({ label: 5 }), withStop({ label: 'x'.repeat(301) }), withStop({ lat: '45' }), withStop({ lat: 999 }), withStop({ token: '<b>' }), packState(listOf(Array.from({ length: 301 }, (_, i) => i)))]) assert.equal(await ok(bad), false);
  assert.equal((await api('save', { state: good, pad: 'x'.repeat(210000) })).ok, false);
  assert.equal((await api('get')).latest, null, 'nothing was stored');
  assert.equal(await ok({ ...withStop({ evil: 'EVIL', publicName: 9 }), googleKey: 'EVIL' }), true);
  assert.ok(!JSON.stringify([...n8n.table.values()]).includes('EVIL'));
});

test('server: a big list fits, old slots are reused, the current list is never dropped, and saves are limited', async () => {
  n8n.now = 1.5e12;
  assert.equal((await save(Array.from({ length: 300 }, (_, i) => i + 1))).ok, true);
  let busy = 0;
  for (let i = 0; i < 25; i++) if (!(await save([i + 1])).ok) busy++;
  assert.ok(busy > 0, 'more than 20 a minute has to wait');
  n8n.now += 60000;
  for (let i = 0; i < 80; i++) { n8n.now += 10000; assert.equal((await save([400 + i])).ok, true); }
  const h = (await api('history')).versions;
  assert.equal(h.length, 60);
  assert.equal(h[0].latest, true);
  assert.equal(ids((await api('get')).latest), 's479');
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
  assert.deepEqual(wiped.info, { houses: 2, replaced: false, first: true });
  assert.equal(wiped.status, 'saved');
  assert.equal((await api('history')).versions.length, 1);
});

test('phone: an empty or fresh phone never replaces the saved list', async () => {
  await phone().set([1, 2, 3]);
  const fresh = phone();
  fresh.net = 'down';
  await fresh.sync.sync();
  await fresh.set([9]); // one house typed before the server answered
  assert.equal(fresh.status, 'unsaved');
  fresh.net = 'ok';
  await fresh.sync.sync();
  assert.equal(fresh.ids(), 's1,s2,s3');
  assert.equal(ids((await api('get')).latest), 's1,s2,s3');
  assert.deepEqual((await api('history')).versions.map((v) => v.houses), [1, 3], 'the typed house is in history');
  assert.equal(fresh.info.first, true);
  assert.equal(ids({ state: fresh.before }), 's9', 'and can be offered back');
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
  assert.equal(ids((await api('get')).latest), 's1,s2');
  await a.set([5]);
  assert.equal(ids((await api('get')).latest), 's5');
});

test('phone: houses removed before they were saved still reach the history', async () => {
  const a = phone();
  await a.sync.sync();
  a.state = listOf([1, 2]);
  a.sync.changed();
  await a.set([]);
  assert.equal(ids((await api('get')).latest), 's1,s2');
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
  for (const v of (await api('history')).versions) seen.push(ids((await api('version', { id: v.id })).version));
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
  assert.equal(await a.sync.restore((await api('history')).versions[0].id), 'running');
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
  const first = (await api('get')).latest.id;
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
  assert.deepEqual((await api('history')).versions.map((v) => [v.houses, v.latest]), [[2, true], [1, false], [2, false]]);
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
  await api('progress', { channelId: 'chan1', track: track('tok3', { tok1: 'visited', tok2: 'visited' }), changedAgoMs: 0 });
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
  assert.equal((await api('progress', { channelId: 'chan1', track: { phase: 'x' }, changedAgoMs: 0 })).ok, false);
});

test('phone: an old finished run is never offered or brought back, and does not hide one that is on', async () => {
  const track = (phase, hours) => ({ phase, cur: 'tok1', from: null, since: Date.now() - hours * 3600e3, status: { tok1: 'visited' }, history: [] });
  const a = phone();
  await a.set([1, 2]);
  await api('progress', { channelId: 'chan1', track: track('finished', 16), changedAgoMs: 0 });
  const b = phone();
  await b.sync.sync();
  assert.equal(b.run, null);
  assert.equal(await b.sync.continueRun(), false);
  assert.equal(b.storage.get('carolroute.go.chan1'), undefined);
  // This phone ran the test at noon; another one is caroling now.
  b.storage.set('carolroute.go.chan1', JSON.stringify({ leader: false, track: track('finished', 5) }));
  await api('progress', { channelId: 'chan1', track: track('traveling', 0), changedAgoMs: 0 });
  await b.sync.sync();
  assert.deepEqual(b.run, { sung: 1, houses: 2 });
});

test('dates in the list are Pacific', () => {
  assert.equal(versionDate(Date.UTC(2026, 11, 26, 4, 5)), 'Fri, Dec 25, 8:05 PM');
});

test('phone: access removed stops the phone, and a server that only forgot does not', async () => {
  const a = phone();
  await a.set([1]);
  assert.equal(a.sync.clean(), true);
  const row = n8n.table.get('access');
  n8n.table.set('access', { ...row, state: 'open', hash: '' });
  await a.sync.sync();
  assert.equal(a.ended, '', 'no clear no: keep going');
  n8n.table.set('access', { ...row, hash: '' });
  await a.set([1, 2]);
  assert.equal(a.ended, '', '"someone else leads" is not "removed"');
  const mine = 'r:' + row.hash;
  n8n.table.set(mine, { ...row, rid: mine, state: 'removed' });
  await a.sync.sync();
  assert.equal(a.ended, 'removed');
  assert.equal(a.sync.clean(), false, 'house 2 is only here');
  assert.equal(a.ids(), 's1,s2');
});

test('phone: odd answers never end the access, lose the list or count as saved', async () => {
  const a = phone();
  await a.set([1]);
  for (const odd of [null, '', 'removed', [], {}, { state: 'removed' }, { ok: 'yes', state: 'removed' }, { ok: false, state: 'removed' }, { ok: true }, { ok: true, state: 'none' }, { ok: true, state: 'closed' },
    { ok: true, state: 'over' }, { ok: true, state: 'waiting' }, { ok: true, state: 'approved' }, { ok: true, state: 'approved', accepted: true, latest: {} }, { ok: true, state: 'approved', now: 1, latest: { id: 9, state: { routes: [] } } }]) {
    a.odd = () => odd;
    await a.set([1, 2]);
    await a.sync.sync();
    assert.equal(a.ended, '', JSON.stringify(odd));
    assert.equal(a.ids(), 's1,s2');
    assert.equal(a.sync.clean(), false, JSON.stringify(odd));
  }
  a.odd = null;
  await a.sync.sync();
  assert.equal(a.sync.clean(), true);
});
