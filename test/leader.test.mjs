// Leader access: the n8n decision code, serve.py's approve/decline/remove, and the list merge.
// Fake n8n, serve.py in a temporary folder, made-up names and addresses.
import assert from 'node:assert/strict';
import { test, before, after, beforeEach } from 'node:test';
import { spawn } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { mkdtempSync, cpSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeN8n, loadDecide } from './fake-n8n.mjs';
import { mergeList, placeNew } from '../js/lead.js';

const KEY = 'test-owner-key';
const dir = mkdtempSync(join(tmpdir(), 'carol-lead-'));
const n8n = fakeN8n(KEY);
let base, proc;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  await n8n.start();
  cpSync(new URL('../serve.py', import.meta.url), join(dir, 'serve.py'));
  mkdirSync(join(dir, 'data'));
  writeFileSync(join(dir, 'data', 'leader-key.txt'), KEY);
  const port = await new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  base = `http://127.0.0.1:${port}`;
  proc = spawn('python3', ['serve.py', String(port)], { cwd: dir, stdio: 'ignore', env: { ...process.env, CAROL_LEADER_URL: n8n.url + '-owner' } });
  for (let i = 0; i < 100; i++) { try { await fetch(base + '/approve'); break; } catch { await sleep(50); } }
  await saveList([1, 2]);
});
after(async () => { proc.kill('SIGKILL'); await n8n.stop(); rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => { n8n.table.clear(); n8n.down = false; n8n.delay = 0; n8n.now = 0; });

const post = (path, body, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, ...headers }, body: JSON.stringify(body) });
const saveList = (ns) => post('/api/planner', { base: null, edited: true, changedAgoMs: 0, state: { version: 2, routes: [{ id: 'r', name: 'Test', channelId: 'chan', stops: ns.map((n) => ({ id: 's' + n, token: 't' + n, label: `${n} Fake St`, lat: 45, lng: -122 })) }] } });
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

test('ask, matching code, approve, list, reopen, houses added later', async () => {
  const a = await ask('  Sam <b>\u202e ');
  assert.equal(a.state, 'waiting');
  const early = await get(a.s);
  assert.deepEqual(Object.keys(early).sort(), ['code', 'ok', 'state'], 'nothing else before approval');
  const v = await view();
  assert.deepEqual(v.requests.map((r) => [r.name, r.code]), [['Sam b', a.code]]);
  assert.ok(!JSON.stringify([...n8n.table.values()]).includes(a.s), 'the secret itself is not stored');
  assert.equal(await act('approve', v.requests[0].id), 200);
  const got = await get(a.s, { have: 0 });
  assert.deepEqual(got.list.stops.map((s) => s.label), ['1 Fake St', '2 Fake St']);
  assert.equal((await get(a.s, { have: got.ver })).list, undefined, 'only sent when new');
  await saveList([1, 2, 3]);
  for (let i = 0; i < 40 && (await get(a.s, { have: got.ver })).ver === got.ver; i++) await sleep(50);
  assert.equal((await get(a.s, { have: got.ver })).list.stops.length, 3);
});

test('after one approval everybody else is refused, and simultaneous approvals let in exactly one', async () => {
  const all = await Promise.all(['A', 'B', 'C', 'D'].map((n, i) => ask(n, undefined, '192.0.2.' + i)));
  n8n.delay = 20;
  const codes = await Promise.all((await view()).requests.map((r) => act('approve', r.id)));
  n8n.delay = 0;
  assert.deepEqual(codes.sort(), [200, 409, 409, 409]);
  const states = await Promise.all(all.map((x) => get(x.s)));
  assert.equal(states.filter((x) => x.state === 'approved').length, 1);
  assert.equal(states.filter((x) => x.state === 'closed' && !x.list).length, 3);
  assert.equal((await ask('Late')).state, 'closed');
  assert.equal(n8n.table.size, 6, 'a late request is not even stored');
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
  assert.equal(gone.list, undefined);
  assert.equal(n8n.table.has('list'), false, 'the addresses are gone from n8n');
  assert.equal((await pub({ a: 'put', secret: b.s, data: { channelId: 'chan', order: [], track: null } })).ok, false);
});

test('his order and progress: only from the approved phone, only known fields', async () => {
  const a = await ask('A');
  const data = { channelId: 'chan', order: ['t2', 't1'], evil: 1, track: { phase: 'at-stop', cur: 't2', status: { t1: 'visited' }, since: 5, history: [{ big: 1 }], x: 'y' } };
  assert.equal((await pub({ a: 'put', secret: a.s, data })).ok, false);
  await act('approve', (await view()).requests[0].id);
  assert.equal((await pub({ a: 'put', secret: a.s, data })).ok, true);
  assert.ok(!/evil|big|"x"/.test(n8n.table.get('lead').body));
  assert.deepEqual({ ...(await view()).leader.progress, at: 0 }, { at: 0, phase: 'at-stop', sung: 1, houses: 2 });
  assert.deepEqual((await get(a.s, { first: true })).lead.order, ['t2', 't1']);
  for (const bad of [{ ...data, order: ['<b>'] }, { ...data, track: { ...data.track, phase: 'x' } }, { ...data, track: { ...data.track, status: { t1: 'no' } } }, null, 'x', { ...data, order: Array(301).fill('t') }]) {
    assert.equal((await pub({ a: 'put', secret: a.s, data: bad })).ok, false);
  }
  assert.equal((await pub({ a: 'put', secret: a.s, data, pad: 'x'.repeat(61000) })).ok, false);
});

test('forged, missing or odd secrets and names get nothing', async () => {
  const a = await ask('A');
  await act('approve', (await view()).requests[0].id);
  const hash = createHash('sha256').update(a.s).digest('hex');
  for (const s of [undefined, null, '', 'x', hash, a.s + 'A', a.s.slice(1), { a: 1 }, [a.s], true]) {
    const r = await pub({ a: 'get', secret: s });
    assert.ok(!r.list && r.state !== 'approved', String(s));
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
  for (const b of ['set', 'del', 'all', 'approve', '__proto__']) assert.equal((await pub({ a: b, secret: a.s, row, do: 'approve', id: rid })).ok, false, b);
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

// ------------------------------------------------------------------ David's list meets the leader's

const L = (s) => [...s].map((c, i) => ({ token: c, label: c, lat: 45 + i / 100, lng: -122 }));
const str = (x) => x.map((s) => s.token).join('');

test('merge: David decides the order until the leader changes it or starts', () => {
  assert.equal(str(mergeList(L('cab'), L('abc'), null, false).stops), 'cab');
  const own = mergeList(L('abcd'), L('cba'), null, true);
  assert.equal(str(own.stops), 'cba');
  assert.equal(str(own.added), 'd');
});

test('merge: done and current houses survive, others David removed go, new ones land after the current', () => {
  const t = { cur: 'b', status: { a: 'visited' } };
  const m = mergeList(L('dx'), L('abcd'), t, false);
  assert.equal(str(m.stops), 'abd');
  const placed = placeNew(m.stops, m.added[0], t, { lat: 45, lng: -122 });
  assert.equal(str(placed).slice(0, 2), 'ab');
  assert.equal(str(placed).length, 4);
  const near = placeNew(L('abcd'), { token: 'n', lat: 45.021, lng: -122 }, t, { lat: 45, lng: -122 });
  assert.ok(['abcnd', 'abncd'].includes(str(near)));
});
