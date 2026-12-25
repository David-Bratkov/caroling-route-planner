import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  newChannelId, newStopToken, buildStatus, publishStatus, subscribe,
  viewForHousehold, viewForPublic, topicFor,
} from '../js/live.js';

const stops = [
  { token: 'tokAAAAAAA', publicLabel: 'The Smiths', address: '1 Elm St', lat: 1, lng: 2 },
  { token: 'tokBBBBBBB', publicLabel: 'The Lees', address: '2 Elm St', lat: 3, lng: 4 },
  { token: 'tokCCCCCCC', publicLabel: 'Garcia family', address: '3 Elm St', lat: 5, lng: 6 },
  { token: 'tokDDDDDDD', publicLabel: 'Grandma Jo', address: '4 Elm St', lat: 7, lng: 8 },
];
const NOW = 1_800_000_000_000;
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ ids

test('ids are url-safe, right length, and unique', () => {
  const ids = new Set();
  for (let i = 0; i < 500; i++) {
    const c = newChannelId();
    const t = newStopToken();
    assert.match(c, /^[A-Za-z0-9_-]{20}$/);
    assert.match(t, /^[A-Za-z0-9_-]{10}$/);
    ids.add(c);
  }
  assert.equal(ids.size, 500);
  assert.equal(topicFor('abc'), 'carol-abc');
  assert.throws(() => topicFor('bad/id'));
});

// ---------------------------------------------------------- buildStatus

test('buildStatus has exactly the spec fields and leaks nothing', () => {
  const s = buildStatus({ routeName: 'Elm loop', stops, currentIndex: 1, state: 'at-stop', etaNextMs: 300000, now: NOW, secret: 'x' });
  assert.deepEqual(Object.keys(s).sort(), ['away', 'current', 'next', 'routeName', 'state', 'updatedAt', 'v']);
  assert.deepEqual(Object.keys(s.current).sort(), ['eta', 'label', 'token']);
  assert.deepEqual(Object.keys(s.next).sort(), ['eta', 'label', 'token']);
  const json = JSON.stringify(s);
  for (const bad of ['Elm St', 'lat', 'lng', 'address', 'secret']) assert.ok(!json.includes(bad), bad);
  assert.equal(s.v, 1);
  assert.equal(s.updatedAt, NOW);
  assert.deepEqual(s.current, { token: 'tokBBBBBBB', label: 'The Lees', eta: null });
  assert.deepEqual(s.next, { token: 'tokCCCCCCC', label: 'Garcia family', eta: NOW + 300000 });
});

test('away math for every state', () => {
  const ns = buildStatus({ routeName: 'r', stops, currentIndex: -1, state: 'not-started', now: NOW });
  assert.deepEqual(ns.away, { tokAAAAAAA: 1, tokBBBBBBB: 2, tokCCCCCCC: 3, tokDDDDDDD: 4 });
  assert.equal(ns.current, null);
  assert.equal(ns.next.token, 'tokAAAAAAA');
  assert.equal(ns.next.eta, null);

  const at = buildStatus({ routeName: 'r', stops, currentIndex: 1, state: 'at-stop', now: NOW });
  assert.deepEqual(at.away, { tokBBBBBBB: 0, tokCCCCCCC: 1, tokDDDDDDD: 2 });

  // traveling toward current vs at-stop at current: same away map, different state, ETA on current
  const tr = buildStatus({ routeName: 'r', stops, currentIndex: 1, state: 'traveling', etaNextMs: 60000, now: NOW });
  assert.deepEqual(tr.away, { tokBBBBBBB: 0, tokCCCCCCC: 1, tokDDDDDDD: 2 });
  assert.equal(tr.state, 'traveling');
  assert.deepEqual(tr.current, { token: 'tokBBBBBBB', label: 'The Lees', eta: NOW + 60000 });
  assert.deepEqual(tr.next, { token: 'tokCCCCCCC', label: 'Garcia family', eta: null });
  const at2 = buildStatus({ routeName: 'r', stops, currentIndex: 1, state: 'at-stop', etaNextMs: 60000, now: NOW });
  assert.equal(at2.current.eta, null);
  assert.equal(at2.next.eta, NOW + 60000);

  const tr0 = buildStatus({ routeName: 'r', stops, currentIndex: 0, state: 'traveling', now: NOW });
  assert.equal(tr0.current.token, 'tokAAAAAAA');
  assert.equal(tr0.away.tokAAAAAAA, 0);

  const last = buildStatus({ routeName: 'r', stops, currentIndex: 3, state: 'at-stop', now: NOW });
  assert.deepEqual(last.away, { tokDDDDDDD: 0 });
  assert.equal(last.next, null);

  const fin = buildStatus({ routeName: 'r', stops, currentIndex: 3, state: 'finished', now: NOW });
  assert.deepEqual(fin.away, {});
  assert.equal(fin.current, null);
  assert.equal(fin.next, null);

  assert.throws(() => buildStatus({ stops, state: 'bogus' }));
});

test('labels are trimmed and capped', () => {
  const s = buildStatus({ routeName: 'r', stops: [{ token: 't1', publicLabel: '  A\n' + 'x'.repeat(100) }], currentIndex: 0, state: 'at-stop', now: NOW });
  assert.ok(s.current.label.length <= 40);
  assert.ok(!s.current.label.includes('\n'));
});

// ------------------------------------------------------------- publish

function fakeFetch({ failTimes = 0 } = {}) {
  const calls = [];
  let fails = failTimes;
  const fn = async (url, init) => {
    calls.push({ url, init });
    if (fails > 0) { fails--; return { ok: false, status: 503, json: async () => ({}) }; }
    return { ok: true, status: 200, json: async () => ({ id: 'm' + calls.length }) };
  };
  fn.calls = calls;
  return fn;
}

test('publish posts the JSON as message body to carol-<id>', async () => {
  const f = fakeFetch();
  const id = newChannelId();
  const s = buildStatus({ routeName: 'r', stops, currentIndex: 0, state: 'at-stop', now: NOW });
  const res = await publishStatus(id, s, { base: 'https://x.test/', fetchImpl: f, coalesceMs: 50 });
  assert.equal(res.ok, true);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, `https://x.test/carol-${id}`);
  assert.equal(f.calls[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(f.calls[0].init.body), s);
});

test('publish coalesces rapid calls and sends only the latest', async () => {
  const f = fakeFetch();
  const id = newChannelId();
  const mk = (i) => buildStatus({ routeName: 'r', stops, currentIndex: i, state: 'at-stop', now: NOW + i });
  const p0 = publishStatus(id, mk(0), { fetchImpl: f, coalesceMs: 80 });
  const p1 = publishStatus(id, mk(1), { fetchImpl: f, coalesceMs: 80 });
  const p2 = publishStatus(id, mk(2), { fetchImpl: f, coalesceMs: 80 });
  const p3 = publishStatus(id, mk(3), { fetchImpl: f, coalesceMs: 80 });
  const [r0, r1, r2, r3] = await Promise.all([p0, p1, p2, p3]);
  assert.equal(f.calls.length, 2, 'leading send + one trailing send');
  assert.equal(JSON.parse(f.calls[0].init.body).current.token, stops[0].token);
  assert.equal(JSON.parse(f.calls[1].init.body).current.token, stops[3].token);
  assert.ok(r0.ok && r3.ok);
  assert.equal(r1, r3);
  assert.equal(r2, r3);
});

test('publish retries with backoff on failure', async () => {
  const f = fakeFetch({ failTimes: 2 });
  const s = buildStatus({ routeName: 'r', stops, currentIndex: 0, state: 'at-stop', now: NOW });
  const res = await publishStatus(newChannelId(), s, { fetchImpl: f, retryBaseMs: 5, coalesceMs: 10 });
  assert.equal(res.ok, true);
  assert.equal(res.attempts, 3);
  assert.equal(f.calls.length, 3);
});

test('publish gives up after retries', async () => {
  const f = fakeFetch({ failTimes: 99 });
  const s = buildStatus({ routeName: 'r', stops, currentIndex: 0, state: 'at-stop', now: NOW });
  const res = await publishStatus(newChannelId(), s, { fetchImpl: f, retries: 2, retryBaseMs: 2, coalesceMs: 10 });
  assert.equal(res.ok, false);
  assert.equal(f.calls.length, 3);
});

test('a newer status supersedes a failing one', async () => {
  const f = fakeFetch({ failTimes: 1 });
  const id = newChannelId();
  const a = buildStatus({ routeName: 'r', stops, currentIndex: 0, state: 'at-stop', now: NOW });
  const b = buildStatus({ routeName: 'r', stops, currentIndex: 1, state: 'at-stop', now: NOW + 1 });
  const pa = publishStatus(id, a, { fetchImpl: f, retryBaseMs: 30, coalesceMs: 10 });
  await tick(5);
  const pb = publishStatus(id, b, { fetchImpl: f, retryBaseMs: 30, coalesceMs: 10 });
  const [ra, rb] = await Promise.all([pa, pb]);
  assert.equal(ra, rb);
  assert.ok(rb.ok);
  assert.equal(JSON.parse(f.calls.at(-1).init.body).current.token, stops[1].token);
  assert.equal(f.calls.length, 2);
});

test('publish rejects oversize status', async () => {
  const big = buildStatus({ routeName: 'r', stops, currentIndex: 0, state: 'at-stop', now: NOW });
  for (let i = 0; i < 400; i++) big.away['x'.repeat(10) + i] = i;
  await assert.rejects(publishStatus(newChannelId(), big, { fetchImpl: fakeFetch() }));
});

// ----------------------------------------------------------- subscribe

const ntfyMsg = (status, id) => ({ id, time: 1, event: 'message', topic: 't', message: JSON.stringify(status) });

class FakeES {
  static instances = [];
  constructor(url) { this.url = url; this.closed = false; FakeES.instances.push(this); }
  close() { this.closed = true; }
  open() { this.onopen?.(); }
  send(obj) { this.onmessage?.({ data: JSON.stringify(obj) }); }
  fail() { this.onerror?.(new Error('x')); }
}

function pollFetch(lines) {
  const calls = [];
  const fn = async (url) => {
    calls.push(url);
    const batch = typeof lines === 'function' ? lines(calls.length) : lines;
    return { ok: true, status: 200, text: async () => batch.map((l) => JSON.stringify(l)).join('\n') + '\n' };
  };
  fn.calls = calls;
  return fn;
}

test('subscribe: latest cached first, then SSE; ignores foreign and older messages', async () => {
  FakeES.instances = [];
  const s1 = buildStatus({ routeName: 'r', stops, currentIndex: 0, state: 'at-stop', now: NOW });
  const s2 = buildStatus({ routeName: 'r', stops, currentIndex: 1, state: 'at-stop', now: NOW + 10 });
  const sOld = buildStatus({ routeName: 'r', stops, currentIndex: 3, state: 'at-stop', now: NOW - 10 });
  const f = pollFetch([ntfyMsg(s1, 'a1')]);
  const got = [];
  const states = [];
  const unsub = subscribe('chan123', (s) => got.push(s), { base: 'https://x.test', fetchImpl: f, EventSourceImpl: FakeES, onState: (s) => states.push(s) });
  await tick(10);
  assert.equal(f.calls[0], 'https://x.test/carol-chan123/json?poll=1&since=latest');
  assert.equal(FakeES.instances.length, 1);
  const es = FakeES.instances[0];
  assert.equal(es.url, 'https://x.test/carol-chan123/sse');
  es.open();
  es.send({ id: 'k', event: 'keepalive', time: 1, topic: 't' });
  es.send({ id: 'z', event: 'message', time: 1, topic: 't', message: 'hello, not ours' });
  es.send({ id: 'y', event: 'message', time: 1, topic: 't', message: JSON.stringify({ v: 2, updatedAt: NOW + 99 }) });
  es.send(ntfyMsg(s1, 'a1')); // duplicate of cached
  es.send(ntfyMsg(s2, 'a2'));
  es.send(ntfyMsg(sOld, 'a0')); // out of order: older updatedAt
  assert.deepEqual(got, [s1, s2]);
  assert.deepEqual(states, ['connecting', 'live']);
  unsub();
  assert.ok(es.closed);
  es.send(ntfyMsg({ ...s2, updatedAt: NOW + 1000 }, 'a3'));
  assert.equal(got.length, 2);
});

test('subscribe falls back to polling after repeated SSE errors', async () => {
  FakeES.instances = [];
  const s1 = buildStatus({ routeName: 'r', stops, currentIndex: 0, state: 'at-stop', now: NOW });
  const s2 = buildStatus({ routeName: 'r', stops, currentIndex: 1, state: 'traveling', now: NOW + 5 });
  const f = pollFetch((n) => (n === 1 ? [ntfyMsg(s1, 'a1')] : [ntfyMsg(s2, 'a2')]));
  const got = [];
  const states = [];
  const unsub = subscribe('chan123', (s) => got.push(s), { fetchImpl: f, EventSourceImpl: FakeES, onState: (s) => states.push(s), pollMs: 20, maxSseErrors: 3 });
  await tick(10);
  const es = FakeES.instances[0];
  es.fail(); es.fail(); es.fail();
  assert.ok(es.closed);
  await tick(60);
  assert.ok(f.calls.length >= 2);
  assert.match(f.calls[1], /since=a1$/, 'polls since the last seen message id');
  assert.deepEqual(got, [s1, s2]);
  assert.ok(states.includes('polling'));
  unsub();
  const n = f.calls.length;
  await tick(60);
  assert.equal(f.calls.length, n, 'no polling after unsubscribe');
});

test('subscribe reports offline when polling fails, and polls without EventSource', async () => {
  const states = [];
  const f = async () => { throw new Error('net down'); };
  const unsub = subscribe('chan123', () => {}, { fetchImpl: f, EventSourceImpl: null, onState: (s) => states.push(s), pollMs: 10 });
  await tick(40);
  unsub();
  assert.equal(states[0], 'connecting');
  assert.ok(states.includes('offline'));
  assert.ok(states.includes('polling'));
});

// ---------------------------------------------------------------- views

test('household views for every case', () => {
  const T = (i) => stops[i].token;
  const H = (st, i, extra = {}) => viewForHousehold(buildStatus({ routeName: 'r', stops, now: NOW, ...st }), typeof i === 'number' ? T(i) : i, { now: NOW, ...extra });

  // (6) not started yet
  let v = H({ state: 'not-started' }, 2);
  assert.equal(v.headline, 'Carolers have not started yet');
  assert.equal(v.tone, 'idle');
  assert.equal(H({ state: 'not-started' }, 0).headline, 'Carolers have not started yet');

  // (1) at your door
  v = H({ state: 'at-stop', currentIndex: 1, etaNextMs: 4 * 60000 + 1000 }, 1);
  assert.equal(v.headline, 'The carolers are at your door!');
  assert.equal(v.tone, 'here');

  // (2) on the way to you now, with and without ETA
  v = H({ state: 'traveling', currentIndex: 1, etaNextMs: 6.5 * 60000 }, 1);
  assert.equal(v.headline, 'The carolers are on their way to you now');
  assert.equal(v.tone, 'coming');
  assert.match(v.detail, /about 7 minutes/);
  v = H({ state: 'traveling', currentIndex: 1 }, 1);
  assert.equal(v.headline, 'The carolers are on their way to you now');
  assert.doesNotMatch(v.detail, /minute/);
  assert.match(H({ state: 'traveling', currentIndex: 0, etaNextMs: 20000 }, 0).detail, /about 1 minute\./);

  // (3) you're next: after an at-stop current (ETA known) and after a traveling current
  v = H({ state: 'at-stop', currentIndex: 1, etaNextMs: 4 * 60000 + 1000 }, 2);
  assert.equal(v.headline, 'You are next!');
  assert.equal(v.tone, 'next');
  assert.match(v.detail, /with The Lees now/);
  assert.match(v.detail, /about 5 minutes/);
  v = H({ state: 'traveling', currentIndex: 1, etaNextMs: 60000 }, 2);
  assert.equal(v.headline, 'You are next!');
  assert.match(v.detail, /on the way to The Lees first/);
  assert.doesNotMatch(v.detail, /minute/, 'ETA during travel belongs to the current stop');

  // (4) N stops away
  v = H({ state: 'at-stop', currentIndex: 1 }, 3);
  assert.equal(v.headline, '2 stops away');
  assert.equal(v.tone, 'soon');
  v = H({ state: 'traveling', currentIndex: 0 }, 3);
  assert.equal(v.headline, '3 stops away');
  assert.match(v.detail, /on the way to The Smiths/);

  // (5) already visited (both while at a later stop and while traveling to it), and unknown tokens
  for (const st of [{ state: 'at-stop', currentIndex: 2 }, { state: 'traveling', currentIndex: 2 }]) {
    for (const i of [0, 1]) {
      v = H(st, i);
      assert.equal(v.headline, 'Already visited, thank you');
      assert.equal(v.tone, 'visited');
    }
  }
  assert.equal(H({ state: 'at-stop', currentIndex: 1 }, 'not-a-token').tone, 'visited');

  // (7) finished
  for (const t of [0, 3, 'unknown']) {
    v = H({ state: 'finished', currentIndex: 3 }, t);
    assert.equal(v.headline, 'Caroling is done for tonight');
    assert.equal(v.tone, 'done');
  }

  // no status yet
  assert.equal(viewForHousehold(null, T(0)).tone, 'waiting');

  // every view is plain strings and never contains an address
  for (const st of ['not-started', 'at-stop', 'traveling', 'finished']) {
    for (let i = 0; i < stops.length; i++) {
      const hv = H({ state: st, currentIndex: 1, etaNextMs: 120000 }, i);
      for (const k of ['headline', 'detail', 'tone']) assert.equal(typeof hv[k], 'string');
      assert.ok(!JSON.stringify(hv).includes('Elm St'));
    }
  }
});

test('public view shows only current and next labels', () => {
  const at = buildStatus({ routeName: 'r', stops, currentIndex: 1, state: 'at-stop', etaNextMs: 120000, now: NOW });
  const v = viewForPublic(at, { now: NOW });
  assert.equal(v.current, 'The Lees');
  assert.equal(v.next, 'Garcia family');
  assert.equal(v.nextEtaMinutes, 2);
  assert.equal(v.headline, 'Singing for The Lees');
  assert.ok(!JSON.stringify(v).includes('tok'), 'no tokens on the public screen');
  assert.ok(!JSON.stringify(v).includes('Grandma'), 'later stops not shown');

  const tr = viewForPublic(buildStatus({ routeName: 'r', stops, currentIndex: 1, state: 'traveling', etaNextMs: 180000, now: NOW }), { now: NOW });
  assert.equal(tr.headline, 'On the way to The Lees');
  assert.equal(tr.current, 'The Lees');
  assert.equal(tr.currentEtaMinutes, 3);
  assert.equal(tr.next, 'Garcia family');
  assert.equal(viewForPublic(null).current, null);
  assert.equal(viewForPublic(buildStatus({ routeName: 'r', stops, state: 'finished', now: NOW })).headline, 'Caroling is done for tonight');
});
