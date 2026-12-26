// The run helper's side of js/run.js: Go here next, Undo history, and keeping the run in step with
// the other phone through a shared run. Made-up houses; no network.
import test from 'node:test';
import assert from 'node:assert/strict';

class Node {
  constructor(text) { this.kids = []; this.dataset = {}; this.on = {}; this.attrs = {}; this.text = text || ''; this.hidden = false; }
  append(...k) { this.kids.push(...k.map((x) => (x instanceof Node ? x : new Node(String(x))))); }
  addEventListener(t, fn) { this.on[t] = fn; }
  setAttribute(k, v) { this.attrs[k] = v; if (k === 'id') this.id = v; }
  get lastChild() { return this.kids.at(-1); }
  get textContent() { return this.text + this.kids.map((k) => k.textContent).join(''); }
  set textContent(t) { this.kids = []; this.text = String(t); }
  set innerHTML(t) { this.textContent = t; }
  find(id) { if (this.id === id) return this; for (const k of this.kids) { const f = k.find(id); if (f) return f; } return null; }
  removeAttribute(k) { delete this.attrs[k]; }
  replaceChildren(...k) { this.kids = []; this.text = ''; this.append(...k); }
  click() { this.on.click({ target: this }); }
}
const kept = new Map();
Object.assign(globalThis, {
  Node,
  localStorage: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)) },
  document: { hidden: false, createElement: () => new Node(), createTextNode: (t) => new Node(t), addEventListener() {}, removeEventListener() {}, getElementById: () => null },
});
const { mountRun, upcomingFrom, visitOrder } = await import('../js/run.js');

const realNow = Date.now;
let ahead = 0;
Date.now = () => realNow() + ahead;
const wait = (ms) => { ahead += ms; };
const flush = () => new Promise((r) => setImmediate(r));
const house = (n) => ({ token: 't' + n, publicName: 'House ' + n, label: `${n} Fake St`, lat: 45 + n / 100, lng: -122, serviceSec: 300 });
const trip = (...ns) => ({ name: 'Test', channelId: 'c', start: { lat: 45, lng: -122 }, stops: ns.map(house) });

/** A stand-in for the shared run on the server: newest changedAt wins. */
function hub() {
  const h = { at: 0, track: null, pushes: 0, remote(track, at) { h.track = JSON.parse(JSON.stringify(track)); h.at = at; } };
  h.push = (track, changedAt) => {
    h.pushes++;
    if (h.at > changedAt) return Promise.resolve({ accepted: false, at: h.at });
    h.at = changedAt; h.track = JSON.parse(JSON.stringify(track));
    return Promise.resolve({ accepted: true, at: h.at });
  };
  h.pull = () => Promise.resolve(h.track ? { at: h.at, track: JSON.parse(JSON.stringify(h.track)) } : {});
  return h;
}

function open(t, shared, ...ns) {
  const root = new Node();
  const run = mountRun(root, { trip: trip(...ns), viewOnly: true, helper: true, shared });
  t.after(() => run.destroy());
  const main = () => root.find('run-main');
  const tap = (text) => { wait(5000); assert.equal(main().textContent, text); main().click(); };
  const track = () => run.progress().track;
  const at = () => { const x = track(); const st = Object.entries(x.status).map(([k, v]) => k + (v === 'visited' ? '+' : '-')).join(''); return [x.phase, x.cur, st, x.order && x.order.length ? '[' + x.order.join(',') + ']' : ''].filter(Boolean).join(' '); };
  return { root, run, main, tap, track, at };
}

test('visit order honors the chosen next house and keeps every other house in order', () => {
  const s = [1, 2, 3, 4, 5].map((n) => ({ token: 't' + n, publicName: 'House ' + n, label: n + ' Fake St' }));
  const t = { phase: 'traveling', cur: 't2', status: { t1: 'visited' }, order: ['t5', 't3', 't4'] };
  assert.deepEqual(upcomingFrom(s, t), ['t5', 't3', 't4']);
  assert.deepEqual(visitOrder(t, s), ['t1', 't2', 't5', 't3', 't4']);
  const done = { phase: 'traveling', cur: 't2', status: { t1: 'visited', t5: 'skipped' }, order: ['t5', 't3'] };
  assert.deepEqual(upcomingFrom(s, done), ['t3', 't4'], 'a skipped house drops out, a new house joins at the end');
  assert.deepEqual(visitOrder(null, s), ['t1', 't2', 't3', 't4', 't5']);
});

test('helper: Start, Next house, Go here next and Undo work and are shared with the other phone', async (t) => {
  kept.clear();
  const h = hub();
  const p = open(t, h, 1, 2, 3, 4);
  await flush();
  p.tap('Start');
  await flush();
  assert.equal(p.at(), 'traveling t1');
  assert.equal(h.track.cur, 't1', 'the other phone gets the run');
  assert.equal(p.run.pickNext('t1'), false, 'Go here next cannot pick the current house');
  p.tap('Next house');
  await flush();
  assert.equal(p.at(), 'traveling t2 t1+');
  wait(5000);
  assert.equal(p.run.pickNext('t4'), true, 'Go here next pulls house 4 to next');
  await flush();
  assert.equal(p.at(), 'traveling t2 t1+ [t4,t3]');
  assert.match(p.root.textContent, /Then: House 4/);
  assert.equal(h.track.order.join(','), 't4,t3', 'the shared run carries the order');
  wait(5000);
  p.root.find('run-undo').click(); // Undo the pick
  await flush();
  assert.equal(p.at(), 'traveling t2 t1+');
  assert.match(p.root.textContent, /Then: House 3/);
  wait(5000);
  p.root.find('run-undo').click(); // Undo Next house
  await flush();
  assert.equal(p.at(), 'traveling t1');
  assert.equal(p.run.pickNext('t2'), false, 'Go here next cannot pick the house that is already next');
});

test('helper follows the other phone when it is newer, and ignores an older run', async (t) => {
  kept.clear();
  const h = hub();
  const p = open(t, h, 1, 2, 3, 4);
  await flush();
  p.tap('Start');
  await flush();
  const snap = { phase: 'traveling', cur: 't1', from: null, since: 1, firstLegSec: null, firstFor: null, firstFixed: false, status: {}, history: [] };
  const remote = { phase: 'traveling', cur: 't3', from: 't2', since: 50, firstLegSec: null, firstFor: null, firstFixed: true, status: { t1: 'visited', t2: 'visited' }, order: ['t4'], history: [snap] };
  h.remote(remote, Date.now() + 100);
  await p.run.syncNow();
  assert.equal(p.at(), 'traveling t3 t1+t2+ [t4]', 'the other phone moved to house 3 with house 4 next');
  assert.match(p.root.textContent, /3 Fake St/);
  // A newer tap here wins over the older shared run.
  wait(5000);
  p.tap('Next house');
  await flush();
  assert.equal(p.at(), 'traveling t4 t1+t2+t3+');
  p.tap('Finish');
  await flush();
  assert.equal(p.at(), 'finished t4 t1+t2+t3+t4+');
  // Undo still works with the history the other phone sent.
  wait(5000);
  p.root.find('run-undo').click();
  await flush();
  assert.equal(p.at(), 'traveling t4 t1+t2+t3+');
  wait(5000);
  p.root.find('run-undo').click();
  await flush();
  assert.equal(p.at(), 'traveling t3 t1+t2+ [t4]');
});
