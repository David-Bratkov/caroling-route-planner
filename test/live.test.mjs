import assert from 'node:assert/strict';
import { test, after, beforeEach } from 'node:test';
import {
  newChannelId, newStopToken, buildStatus, mapOf, routeOf, publishStatus, subscribe,
  viewForHousehold, viewForPublic, channelFor, seal, unseal, isStale, closePublisher,
} from '../js/live.js';

const stops = [
  { token: 'tokAAAAAAA', publicLabel: 'The Smiths', address: '1 Elm St', lat: 1, lng: 2 },
  { token: 'tokBBBBBBB', publicLabel: 'The Lees', address: '2 Elm St', lat: 3, lng: 4 },
  { token: 'tokCCCCCCC', publicLabel: 'Garcia family', address: '3 Elm St', lat: 5, lng: 6 },
  { token: 'tokDDDDDDD', publicLabel: 'Grandma Jo', address: '4 Elm St', lat: 7, lng: 8 },
];
const NOW = 1_800_000_000_000;
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const within = async (pred, ms = 2000) => {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error('timed out waiting for the expected state');
    await tick(2);
  }
};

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
  assert.throws(() => channelFor('bad/id'));
});

// ---------------------------------------------------------- buildStatus

test('buildStatus publishes only the current house name and address; next is token and ETA only', () => {
  const s = buildStatus({ routeName: 'Elm loop', stops, currentIndex: 1, state: 'at-stop', etaNextMs: 300000, sinceMs: NOW - 60000, now: NOW, secret: 'x' });
  assert.deepEqual(Object.keys(s).sort(), ['away', 'current', 'next', 'routeName', 'state', 'updatedAt', 'v']);
  assert.deepEqual(Object.keys(s.current).sort(), ['address', 'eta', 'label', 'lat', 'lng', 'since', 'token']);
  assert.deepEqual(Object.keys(s.next).sort(), ['eta', 'token']);
  assert.equal(s.v, 1);
  assert.equal(s.updatedAt, NOW);
  assert.deepEqual(s.current, { token: 'tokBBBBBBB', label: 'The Lees', address: '2 Elm St', lat: 3, lng: 4, eta: null, since: NOW - 60000 });
  assert.deepEqual(s.next, { token: 'tokCCCCCCC', eta: NOW + 300000 });
  // Only the current and next houses appear: no other address, name or coordinate.
  const json = JSON.stringify(s);
  assert.equal(json.match(/Elm St/g).length, 1);
  assert.ok(!json.includes('Garcia') && !json.includes('3 Elm St'), 'next house name/address not published');
  for (const bad of ['1 Elm St', '4 Elm St', 'The Smiths', 'Grandma', 'secret']) assert.ok(!json.includes(bad), bad);
  assert.ok(!/"(stops|list|route|addresses)"/.test(json), 'no stop list');
  const nums = [...json.matchAll(/"(lat|lng)":(-?[\d.]+)/g)].map((m) => Number(m[2]));
  assert.deepEqual(nums, [3, 4]);
  // away stays a plain token -> count map (no addresses or labels in it)
  assert.deepEqual(s.away, { tokBBBBBBB: 0, tokCCCCCCC: 1, tokDDDDDDD: 2 });
});

test('the route list: names in order, never an address or a time', () => {
  const route = [{ name: 'The Smiths', state: 'done' }, { name: '', state: 'skipped' }, { name: 'The Lees', state: 'now' }, { name: '4 Elm St', state: 'todo' }];
  const s = buildStatus({ routeName: 'r', stops, currentIndex: 1, state: 'at-stop', route, now: NOW });
  assert.deepEqual(s.route, [['The Smiths', 2], ['', 3], ['The Lees', 1], ['', 0]]);
  assert.deepEqual(routeOf(s).map((h) => [h.n, h.name, h.state]), [[1, 'The Smiths', 'done'], [2, 'House 2', 'skipped'], [3, 'The Lees', 'now'], [4, 'House 4', 'todo']]);
  assert.equal(JSON.stringify(s).match(/Elm St/g).length, 1); // only the current house
  assert.equal(buildStatus({ stops, state: 'finished', route, now: NOW }).route, undefined);
  assert.deepEqual(routeOf({}), []);
  const big = Array.from({ length: 80 }, () => ({ name: '\u0416'.repeat(60), state: 'todo' }));
  assert.ok(new TextEncoder().encode(JSON.stringify(buildStatus({ routeName: 'r', stops, currentIndex: 0, state: 'at-stop', route: big, now: NOW }))).length < 9000);
});

test('buildStatus: traveling has no since, last stop has no next, finished and not-started have no address', () => {
  const tr = buildStatus({ routeName: 'r', stops, currentIndex: 0, state: 'traveling', etaNextMs: 60000, sinceMs: NOW, now: NOW });
  assert.equal(tr.current.since, null);
  assert.equal(tr.current.address, '1 Elm St');
  assert.equal(tr.next.address, undefined);
  assert.ok(!JSON.stringify(tr).includes('2 Elm St'));
  assert.ok(!JSON.stringify(tr).includes('3 Elm St') && !JSON.stringify(tr).includes('4 Elm St'));
  const last = buildStatus({ routeName: 'r', stops, currentIndex: 3, state: 'at-stop', now: NOW });
  assert.equal(last.next, null);
  assert.equal(JSON.stringify(last).match(/Elm St/g).length, 1);
  const fin = JSON.stringify(buildStatus({ routeName: 'r', stops, currentIndex: 2, state: 'finished', now: NOW }));
  assert.ok(!fin.includes('Elm St') && !fin.includes('"lat"'));
  // before the start no address is shown at all
  const ns = JSON.stringify(buildStatus({ routeName: 'r', stops, currentIndex: 2, state: 'not-started', now: NOW }));
  assert.ok(!ns.includes('Elm St'));
  const noAddr = buildStatus({ routeName: 'r', stops: [{ token: 't1', publicLabel: 'A' }], currentIndex: 0, state: 'at-stop', now: NOW });
  assert.equal(noAddr.current.address, '');
  assert.equal(noAddr.current.lat, null);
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
  assert.deepEqual(tr.current, { token: 'tokBBBBBBB', label: 'The Lees', address: '2 Elm St', lat: 3, lng: 4, eta: NOW + 60000, since: null });
  assert.deepEqual(tr.next, { token: 'tokCCCCCCC', eta: null });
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

// ------------------------------------------------------- fake MQTT lib

// In-memory broker per URL with retained messages; mqtt.js-like client API.
function fakeMqtt({ dead = [], failPublishes = 0, connectDelay = 1 } = {}) {
  const brokers = new Map(); // url -> { retained: Map, clients: Set }
  const lib = { connects: [], published: [], failPublishes };
  const brokerFor = (url) => {
    if (!brokers.has(url)) brokers.set(url, { retained: new Map(), clients: new Set() });
    return brokers.get(url);
  };
  lib.connect = (url, opts) => {
    lib.connects.push({ url, opts });
    const handlers = {};
    const emit = (ev, ...a) => (handlers[ev] || []).forEach((f) => f(...a));
    const b = brokerFor(url);
    const c = {
      url, connected: false, subs: new Set(), ended: false,
      on(ev, f) { (handlers[ev] ||= []).push(f); return c; },
      emit,
      publish(topic, payload, o, cb) {
        lib.published.push({ url, topic, payload, opts: o });
        if (lib.failPublishes > 0) { lib.failPublishes--; setTimeout(() => cb(new Error('boom')), 1); return; }
        if (o.retain) { if (payload === '') b.retained.delete(topic); else b.retained.set(topic, payload); }
        for (const other of b.clients) if (other.subs.has(topic)) setTimeout(() => other.emit('message', topic, new TextEncoder().encode(payload)), 0);
        setTimeout(() => cb(null), 1);
      },
      subscribe(topic, o, cb) {
        c.subs.add(topic);
        setTimeout(() => {
          cb(null);
          if (b.retained.has(topic)) c.emit('message', topic, new TextEncoder().encode(b.retained.get(topic)));
        }, 0);
      },
      end() { c.ended = true; c.connected = false; b.clients.delete(c); },
      drop() { c.connected = false; b.clients.delete(c); emit('close'); },
    };
    const attempt = () => setTimeout(() => {
      if (c.ended) return;
      if (dead.includes(url)) { emit('error', new Error('refused')); emit('close'); attempt(); return; }
      c.connected = true; b.clients.add(c); emit('connect');
    }, connectDelay);
    attempt();
    return c;
  };
  lib.broker = brokerFor;
  return lib;
}

const B1 = 'wss://one.test/mqtt';
const B2 = 'wss://two.test/mqtt';
beforeEach(() => closePublisher());
after(() => closePublisher());

// ------------------------------------------------------------- publish

test('publish sends a sealed, retained QoS 1 message', async () => {
  const lib = fakeMqtt();
  const id = newChannelId();
  const s = buildStatus({ routeName: 'r', stops, currentIndex: 0, state: 'at-stop', now: NOW });
  const res = await publishStatus(id, s, { mqttImpl: lib, brokers: [B1], coalesceMs: 50 });
  assert.equal(res.ok, true);
  assert.equal(lib.published.length, 1);
  const m = lib.published[0];
  assert.equal(m.url, B1);
  const ch = await channelFor(id);
  assert.equal(m.topic, ch.topic);
  assert.ok(!m.topic.includes(id) && !m.payload.includes(id));
  assert.deepEqual(m.opts, { qos: 1, retain: true });
  assert.deepEqual(JSON.parse(await unseal(ch, m.payload)), s);
  assert.equal(lib.broker(B1).retained.get(m.topic), m.payload);
  assert.equal(lib.connects.length, 1);
  await publishStatus(id, s, { mqttImpl: lib, brokers: [B1], coalesceMs: 0 });
  assert.equal(lib.connects.length, 1, 'publisher connection is reused');
});

test('publish coalesces rapid calls and sends only the latest', async () => {
  const lib = fakeMqtt();
  const id = newChannelId();
  const o = { mqttImpl: lib, brokers: [B1], coalesceMs: 80 };
  const mk = (i) => buildStatus({ routeName: 'r', stops, currentIndex: i, state: 'at-stop', now: NOW + i });
  const ps = [0, 1, 2, 3].map((i) => publishStatus(id, mk(i), o));
  const [r0, r1, r2, r3] = await Promise.all(ps);
  assert.equal(lib.published.length, 2, 'leading send + one trailing send');
  assert.equal(JSON.parse(await unseal(await channelFor(id), lib.published[0].payload)).current.token, stops[0].token);
  assert.equal(JSON.parse(await unseal(await channelFor(id), lib.published[1].payload)).current.token, stops[3].token);
  assert.ok(r0.ok && r3.ok);
  assert.equal(r1, r3);
  assert.equal(r2, r3);
});

test('publish retries with backoff on failure', async () => {
  const lib = fakeMqtt({ failPublishes: 2 });
  const s = buildStatus({ routeName: 'r', stops, currentIndex: 0, state: 'at-stop', now: NOW });
  const res = await publishStatus(newChannelId(), s, { mqttImpl: lib, brokers: [B1], retryBaseMs: 5, coalesceMs: 10 });
  assert.equal(res.ok, true);
  assert.equal(res.attempts, 3);
  assert.equal(lib.published.length, 3);
});

test('publish gives up after retries', async () => {
  const lib = fakeMqtt({ failPublishes: 99 });
  const s = buildStatus({ routeName: 'r', stops, currentIndex: 0, state: 'at-stop', now: NOW });
  const res = await publishStatus(newChannelId(), s, { mqttImpl: lib, brokers: [B1], retries: 2, retryBaseMs: 2, coalesceMs: 10 });
  assert.equal(res.ok, false);
  assert.equal(lib.published.length, 3);
});

test('publish times out (and reports) when no broker is reachable', async () => {
  const lib = fakeMqtt({ dead: [B1] });
  const s = buildStatus({ routeName: 'r', stops, currentIndex: 0, state: 'at-stop', now: NOW });
  const res = await publishStatus(newChannelId(), s, { mqttImpl: lib, brokers: [B1], retries: 0, sendTimeoutMs: 30, reconnectMs: 5 });
  assert.equal(res.ok, false);
  assert.match(res.error, /not connected/);
});

test('a newer status supersedes a failing one', async () => {
  const lib = fakeMqtt({ failPublishes: 1 });
  const id = newChannelId();
  const o = { mqttImpl: lib, brokers: [B1], retryBaseMs: 40, coalesceMs: 10 };
  const a = buildStatus({ routeName: 'r', stops, currentIndex: 0, state: 'at-stop', now: NOW });
  const b = buildStatus({ routeName: 'r', stops, currentIndex: 1, state: 'at-stop', now: NOW + 1 });
  const pa = publishStatus(id, a, o);
  await tick(15);
  const pb = publishStatus(id, b, o);
  const [ra, rb] = await Promise.all([pa, pb]);
  assert.equal(ra, rb);
  assert.ok(rb.ok);
  assert.equal(JSON.parse(await unseal(await channelFor(id), lib.published.at(-1).payload)).current.token, stops[1].token);
  assert.equal(lib.published.length, 2);
});

test('publish rejects oversize status and bad channel ids', async () => {
  const big = buildStatus({ routeName: 'r', stops, currentIndex: 0, state: 'at-stop', now: NOW });
  for (let i = 0; i < 2000; i++) big.away['x'.repeat(10) + i] = i;
  await assert.rejects(publishStatus(newChannelId(), big, { mqttImpl: fakeMqtt() }));
  await assert.rejects(publishStatus('bad/id', buildStatus({ stops, state: 'finished' }), { mqttImpl: fakeMqtt() }));
});

// ----------------------------------------------------------- subscribe

const now = () => NOW;
const st = (i, at, state = 'at-stop') => buildStatus({ routeName: 'r', stops, currentIndex: i, state, now: at });

test('subscribe gets the retained status first, then live; ignores everything it should not trust', async () => {
  const lib = fakeMqtt();
  const id = 'chan123';
  const ch = await channelFor(id);
  const { topic } = ch;
  const sealed = (x) => seal(ch, typeof x === 'string' ? x : JSON.stringify(x));
  const s1 = st(0, NOW), s2 = st(1, NOW + 10, 'traveling');
  lib.broker(B1).retained.set(topic, await sealed(s1)); // leader published before we opened
  const got = [], states = [];
  const unsub = subscribe(id, (s) => got.push(s), { mqttImpl: lib, brokers: [B1], now, onState: (s) => states.push(s) });
  await tick(30);
  assert.deepEqual(got, [s1]);
  assert.deepEqual(states, ['connecting', 'live']);
  const c = lib.connects[0];
  const pub = async (payload, t = topic) => {
    for (const cl of lib.broker(B1).clients) if (cl.subs.has(t)) cl.emit('message', t, new TextEncoder().encode(payload));
    await tick(5);
  };
  await pub('hello, not ours');
  await pub('');
  await pub(JSON.stringify(st(3, NOW + 50))); // readable, the old way
  await pub(await seal(await channelFor('chan124'), JSON.stringify(st(3, NOW + 50)))); // another link's key
  await pub(await seal({ ...await channelFor('chan124'), topic }, JSON.stringify(st(3, NOW + 50))));
  await pub('A'.repeat(20000));
  await pub(await sealed({ v: 2, updatedAt: NOW + 99, state: 'at-stop', away: {} }));
  await pub(await sealed(st(3, NOW + 10 * 60000))); // from the future
  await pub(await sealed(st(3, NOW - 100 * 60000)));
  await pub(await sealed(s2), 'carolroute/v2/other');
  await pub(await sealed(s1)); // duplicate (e.g. retained re-sent on reconnect)
  assert.deepEqual(got, [s1]);
  await pub(await sealed(s2));
  await pub(await sealed(st(3, NOW - 10))); // out of order, or an old one sent again
  assert.deepEqual(got, [s1, s2]);
  assert.equal(c.opts.reconnectPeriod > 0, true, 'auto-reconnect enabled');
  unsub();
  await pub(await sealed({ ...s2, updatedAt: NOW + 1000 }));
  assert.equal(got.length, 2);
});

test('after a reload an older status sent again is refused, the newest still shows', async () => {
  const mem = new Map();
  globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  try {
    const ch = await channelFor('chanReload');
    const open = async (status) => {
      const lib = fakeMqtt();
      lib.broker(B1).retained.set(ch.topic, await seal(ch, JSON.stringify(status)));
      const got = [];
      const unsub = subscribe('chanReload', (s) => got.push(s.updatedAt - NOW), { mqttImpl: lib, brokers: [B1], now });
      await tick(30);
      unsub();
      return got;
    };
    assert.deepEqual(await open(st(1, NOW)), [0]);
    assert.deepEqual(await open(st(0, NOW - 60000)), []);
    assert.deepEqual(await open(st(1, NOW)), [0]);
    assert.ok(![...mem.keys()].join().includes('chanReload'));
  } finally { delete globalThis.localStorage; }
});

test('what the broker sees says nothing: no code, no name, same size, never the same twice', async () => {
  const ch = await channelFor('SecretLinkCode123456');
  const msgs = [];
  for (const s of [st(0, NOW), st(1, NOW, 'traveling'), st(1, NOW, 'finished'), st(0, NOW)]) msgs.push(await seal(ch, JSON.stringify(s)));
  assert.equal(new Set(msgs).size, 4);
  assert.equal(new Set(msgs.map((m) => m.length)).size, 1);
  for (const m of msgs) assert.ok(!/Smith|Elm St|SecretLink/.test(ch.topic + m + Buffer.from(m, 'base64url').toString('latin1')));
  assert.equal(await unseal(await channelFor('other'), msgs[0]), null);
  assert.equal(isStale(st(0, NOW), NOW + 91 * 60000), true);
  assert.equal(isStale(st(0, NOW), NOW + 80 * 60000), false);
});

test('publisher and late subscriber meet through the retained message', async () => {
  const lib = fakeMqtt();
  const id = newChannelId();
  const s = buildStatus({ routeName: 'r', stops, currentIndex: 2, state: 'at-stop', now: NOW });
  assert.ok((await publishStatus(id, s, { mqttImpl: lib, brokers: [B1] })).ok);
  const got = [];
  const unsub = subscribe(id, (x) => got.push(x), { mqttImpl: lib, brokers: [B1], now });
  await tick(30);
  assert.deepEqual(got, [s]);
  const s2 = { ...s, updatedAt: NOW + 5, state: 'finished', current: null, next: null, away: {} };
  assert.ok((await publishStatus(id, s2, { mqttImpl: lib, brokers: [B1], coalesceMs: 0 })).ok);
  await tick(20);
  assert.deepEqual(got, [s, s2]);
  unsub();
});

test('subscribe reconnects after a drop and goes offline after repeated failures', async () => {
  const lib = fakeMqtt();
  const states = [];
  const unsub = subscribe('chan123', () => {}, { mqttImpl: lib, brokers: [B1], onState: (s) => states.push(s) });
  await within(() => states.at(-1) === 'live' && lib.broker(B1).clients.size > 0);
  const c = [...lib.broker(B1).clients][0];
  c.drop();
  assert.equal(states.at(-1), 'connecting');
  c.emit('close');
  assert.equal(states.at(-1), 'offline');
  c.connected = true; lib.broker(B1).clients.add(c); c.emit('connect'); // mqtt.js auto-reconnect succeeded
  await within(() => states.at(-1) === 'live');
  assert.equal(states.at(-1), 'live');
  assert.deepEqual(states, ['connecting', 'live', 'connecting', 'offline', 'live']);
  unsub();
});

test('subscribe fails over to the next broker when the first is dead', async () => {
  const lib = fakeMqtt({ dead: [B1] });
  const s = buildStatus({ routeName: 'r', stops, currentIndex: 0, state: 'at-stop', now: NOW });
  lib.broker(B2).retained.set((await channelFor('chan123')).topic, await seal(await channelFor('chan123'), JSON.stringify(s)));
  const got = [];
  const states = [];
  const unsub = subscribe('chan123', (x) => got.push(x), { mqttImpl: lib, brokers: [B1, B2], now, onState: (x) => states.push(x), reconnectMs: 1 });
  await tick(60);
  assert.ok(lib.connects.some((c) => c.url === B2));
  assert.deepEqual(got, [s]);
  assert.equal(states.at(-1), 'live');
  unsub();
});

test('subscribe throws for a bad channel id and reports offline if the library cannot load', async () => {
  assert.throws(() => subscribe('bad id!', () => {}, { mqttImpl: fakeMqtt() }));
  const states = [];
  const unsub = subscribe('chan123', () => {}, { service: '', mqttUrl: 'data:text/javascript,export default {}', onState: (s) => states.push(s), loadRetryMs: 100000 });
  await tick(30);
  unsub();
  assert.deepEqual(states, ['connecting', 'offline']);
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

  // household headline lines are plain strings and never contain an address
  for (const st of ['not-started', 'at-stop', 'traveling', 'finished']) {
    for (let i = 0; i < stops.length; i++) {
      const hv = H({ state: st, currentIndex: 1, etaNextMs: 120000 }, i);
      for (const k of ['headline', 'detail', 'tone']) assert.equal(typeof hv[k], 'string');
      assert.ok(!JSON.stringify(hv).includes('Elm St'));
    }
  }
});

test('public view shows only the current house, with its address', () => {
  const at = buildStatus({ routeName: 'r', stops, currentIndex: 1, state: 'at-stop', etaNextMs: 120000, now: NOW });
  const v = viewForPublic(at, { now: NOW });
  assert.equal(v.current, 'The Lees');
  assert.equal(v.next, null);
  assert.equal(v.nextEtaMinutes, null);
  assert.equal(v.headline, 'Singing for The Lees');
  assert.equal(v.currentAddress, '2 Elm St');
  assert.equal(v.nextAddress, '');
  assert.ok(!JSON.stringify(v).includes('Garcia'), 'next house not shown');
  assert.ok(!JSON.stringify(v).includes('1 Elm St') && !JSON.stringify(v).includes('4 Elm St'), 'other addresses not shown');
  assert.ok(!JSON.stringify(v).includes('tok'), 'no tokens on the public screen');
  assert.ok(!JSON.stringify(v).includes('Grandma'), 'later stops not shown');

  const tr = viewForPublic(buildStatus({ routeName: 'r', stops, currentIndex: 1, state: 'traveling', etaNextMs: 180000, now: NOW }), { now: NOW });
  assert.equal(tr.headline, 'On the way to The Lees');
  assert.equal(tr.current, 'The Lees');
  assert.equal(tr.currentEtaMinutes, 3);
  assert.equal(tr.next, null);
  assert.equal(viewForPublic(null).current, null);
  assert.equal(viewForPublic(buildStatus({ routeName: 'r', stops, state: 'finished', now: NOW })).headline, 'Caroling is done for tonight');
});

test('the carolers\' map: every house in order with its place, never an address, nothing once finished', () => {
  const route = [{ name: 'The Smiths', state: 'todo', lat: 45.1, lng: -122.1 }, { name: '4 Elm St', state: 'now', lat: 45.2, lng: -122.2 }, { name: 'No place', state: 'todo', lat: null, lng: null }];
  const start = { label: '1 Church Rd', lat: 45, lng: -122 };
  for (const state of ['not-started', 'traveling', 'at-stop']) {
    const s = buildStatus({ stops, currentIndex: 0, state, route, start, now: NOW });
    assert.deepEqual(mapOf(s), { start: { lat: 45, lng: -122 }, stops: [{ n: 1, name: 'The Smiths', state: 'done', lat: 45.1, lng: -122.1 }, { n: 2, name: 'House 2', state: 'now', lat: 45.2, lng: -122.2 }] });
    assert.ok(!/Elm St|Church Rd/.test(JSON.stringify([s.route, s.points])));
  }
  const end = buildStatus({ stops, state: 'finished', route, start, now: NOW });
  assert.equal(end.points, undefined);
  for (const bad of [null, {}, end, { state: 'traveling', route: [['A', 0]] }, { state: 'traveling', route: [['A', 0]], points: 5 }, { state: 'traveling', route: [['A', 0]], points: [null, ['x', 1]] }]) assert.equal(mapOf(bad), null);
  const big = buildStatus({ stops, currentIndex: 0, state: 'traveling', now: NOW, start, route: Array.from({ length: 60 }, () => ({ name: 'Ж'.repeat(30), state: 'todo', lat: 45.12345, lng: -122.12345 })) });
  assert.ok(Buffer.byteLength(JSON.stringify(big)) * 1.4 < 15000, 'fits in one message');
});

test('the carolers see which houses are sung: marked by the leader, or simply the ones before the current house', () => {
  const states = (route, more = {}) => routeOf({ state: 'traveling', route, ...more }).map((h) => h.state);
  assert.deepEqual(states([['A', 2], ['B', 3], ['C', 1], ['D', 0]]), ['done', 'skipped', 'now', 'todo']);
  assert.deepEqual(states([['A', 0], ['B', 0], ['C', 1], ['D', 0]]), ['done', 'done', 'now', 'todo']); // an older leader page
  assert.deepEqual(states([['A', 0], ['B', 0]]), ['todo', 'todo']); // not started
});
