// The run screen (js/run.js) in a small stand-in for a page: one tap per house, Undo, Finish, Carry on. Made-up houses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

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
  Node, localStorage: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) },
  document: { hidden: false, createElement: () => new Node(), createTextNode: (t) => new Node(t), addEventListener() {}, removeEventListener() {}, getElementById: () => null },
});
const { mountRun, loadProgress, arrivedAt } = await import('../js/run.js');
const { canCarryOn, moveFirst } = await import('../js/order.js');

const realNow = Date.now;
let ahead = 0; // the clock of these tests
Date.now = () => realNow() + ahead;
const wait = (ms) => { ahead += ms; };
const house = (n) => ({ token: 't' + n, publicName: 'House ' + n, label: `${n} Fake St`, lat: 45 + n / 100, lng: -122, serviceSec: 300 });
const trip = (...ns) => ({ name: 'Test', channelId: 'c', start: { lat: 45, lng: -122 }, stops: ns.map(house) });
/** One phone. tap: the big button must say this; waits first, like a person between two houses. */
function open(t, ...ns) {
  const root = new Node();
  const run = mountRun(root, { trip: trip(...ns), viewOnly: true, onPlan() {} }); // viewOnly: nothing is sent
  t.after(() => run.destroy());
  const main = () => root.find('run-main');
  const press = (id) => root.find(id).click();
  const tap = (text) => { wait(5000); assert.equal(main().textContent, text); main().click(); };
  const undo = () => { wait(5000); press('run-undo'); };
  const track = () => JSON.parse(kept.get('carolroute.go.c')).track;
  const at = () => { const x = track(); return [x.phase, x.cur, Object.entries(x.status).map(([k, v]) => k + (v === 'visited' ? '+' : '-')).join('')].join(' '); };
  return { root, run, main, press, tap, undo, track, at };
}
function phone(t, ...ns) { kept.clear(); return open(t, ...ns); }
function singAll(p, ...ns) {
  p.tap('Start');
  ns.forEach((n, i) => p.tap(i < ns.length - 1 ? 'Next house' : 'Finish'));
}

test('one tap per house: Start goes to the first, Next house marks and moves on, Finish ends', (t) => {
  const p = phone(t, 1, 2, 3);
  p.tap('Start');
  assert.equal(p.at(), 'traveling t1 ');
  assert.match(p.root.textContent, /1 Fake St.*Then: House 2/);
  p.tap('Next house');
  assert.equal(p.at(), 'traveling t2 t1+');
  assert.equal(p.track().from, 't1');
  p.press('run-here');
  assert.equal(p.at(), 'at-stop t2 t1+', "We're here marks nothing sung");
  p.tap('Next house');
  assert.match(p.root.textContent, /Last house/);
  p.tap('Finish');
  assert.equal(p.at(), 'finished t3 t1+t2+t3+');
  assert.equal(p.root.find('run-undo').textContent, 'Undo, back to House 3');
  p.undo();
  assert.equal(p.at(), 'traveling t3 t1+t2+', 'Undo after Finish: the run is on again');
});

test('a second tap right after is ignored, also after a redraw; Undo works at once but not twice', (t) => {
  const p = phone(t, 1, 2, 3, 4);
  p.tap('Start');
  p.main().click();
  assert.equal(p.at(), 'traveling t1 ');
  p.tap('Next house');
  wait(1400); p.run.render(); p.run.update(trip(1, 2, 3, 4)); p.main().click(); p.press('run-skip');
  assert.equal(p.at(), 'traveling t2 t1+');
  wait(200); p.main().click();
  assert.equal(p.at(), 'traveling t3 t1+t2+');
  p.press('run-undo');
  assert.equal(p.at(), 'traveling t3 t1+t2+', 'the second half of a double tap');
  wait(700); p.press('run-undo');
  assert.equal(p.at(), 'traveling t2 t1+');
  wait(700); p.press('run-undo'); p.main().click();
  assert.equal(p.at(), 'traveling t2 t1+', 'a double tap on Undo is one Undo, and never Next house');
});

test('Skip is not sung; Undo brings back the exact marks, times and order', (t) => {
  const p = phone(t, 1, 2, 3);
  p.tap('Start'); p.tap('Next house');
  const was = p.track();
  wait(5000); p.press('run-skip');
  assert.equal(p.at(), 'traveling t3 t1+t2-');
  assert.equal(p.track().from, 't1', 'he never was at the skipped house');
  p.undo();
  assert.deepEqual(p.track(), was);
});

test('a reload keeps the house and the Undo steps', (t) => {
  const p = phone(t, 1, 2, 3);
  p.tap('Start'); p.tap('Next house'); p.tap('Next house');
  p.run.destroy();
  const q = open(t, 1, 2, 3);
  assert.equal(q.at(), 'traveling t3 t1+t2+');
  q.undo(); q.undo();
  assert.equal(q.at(), 'traveling t1 ');
  assert.equal(q.root.find('run-undo').hidden, true);
});

test('Undo passes over a house that was deleted since', (t) => {
  const p = phone(t, 1, 2, 3);
  p.tap('Start'); p.tap('Next house'); p.tap('Next house');
  p.run.update(trip(1, 3));
  p.undo();
  assert.equal(p.track().cur, 't1');
});

test('a run started in the version before goes on at the same house', (t) => {
  // As c240e7b saved it: heading, singing (its "Next: ..." question was never saved), with its history.
  const snap = (phase, cur, from, status) => ({ phase, cur, from, since: Date.now() - 60000, firstLegSec: null, firstFor: null, firstFixed: true, status });
  const heading = { ...snap('traveling', 't2', 't1', { t1: 'visited' }), history: [snap('traveling', 't1', null, {}), snap('at-stop', 't1', null, {})] };
  const singing = { ...snap('at-stop', 't2', 't1', { t1: 'visited' }), history: [...heading.history, snap('traveling', 't2', 't1', { t1: 'visited' })] };
  for (const track of [heading, singing]) {
    kept.set('carolroute.go.c', JSON.stringify({ leader: true, track }));
    const p = open(t, 1, 2, 3);
    assert.match(p.root.textContent, /2 Fake St/);
    p.tap('Next house');
    assert.equal(p.at(), 'traveling t3 t1+t2+');
    p.undo();
    assert.deepEqual(p.track(), track);
  }
});

test('arrival by itself: never right after the tap, by place or by planned time, and it is not a step', () => {
  const t = { phase: 'traveling', since: 1e6 };
  const at = (sec, x) => arrivedAt(t, 1e6 + sec * 1000, { gps: false, silent: false, near: false, planned: 1e6 + 20000, ...x });
  assert.equal(at(5, { gps: true, near: true }), null, 'still parked, the next house is close');
  assert.equal(at(61, { gps: true, near: true }), 1e6 + 61000);
  assert.equal(at(600, { gps: true }), null, 'location works and says they are elsewhere');
  assert.equal(at(30, { silent: true }), null, 'planned 20 seconds');
  assert.equal(at(61, { silent: true }), 1e6 + 60000);
  assert.equal(at(600, { silent: true, planned: 1e6 + 9e5 }), null);
  assert.equal(at(600, {}), null, 'location may still answer');
  assert.equal(arrivedAt({ ...t, phase: 'at-stop' }, 1e9, { gps: true, near: true }), null);
});

test('Go here next: right after the current house; sung and current ones stay', () => {
  const s = [1, 2, 3, 4, 5].map((n) => ({ id: n, token: 't' + n }));
  const ids = (l) => l && l.map((x) => x.id).join('');
  const track = { cur: 't2', status: { t1: 'visited' } };
  assert.equal(ids(moveFirst(s, track, 5)), '12534');
  for (const id of [1, 2, 3, 9]) assert.equal(moveFirst(s, track, id), null);
  assert.equal(ids(moveFirst(s, { cur: 't4', status: { t1: 'visited', t2: 'visited' } }, 3)), '12543');
});

test('houses added after Finish: Carry on goes to the next one not sung and keeps every mark', (t) => {
  const p = phone(t, 1, 2);
  singAll(p, 1, 2);
  assert.equal(p.track().phase, 'finished');
  assert.equal(p.main().textContent, 'Add more houses');
  p.run.update(trip(1, 2, 3, 4));
  assert.match(p.root.textContent, /Next: House 3/);
  p.tap('Carry on');
  assert.deepEqual([p.track().phase, p.track().cur, p.track().from, p.track().status], ['traveling', 't3', 't2', { t1: 'visited', t2: 'visited' }]);
  p.tap('Next house'); p.tap('Finish');
  assert.deepEqual(p.track().status, { t1: 'visited', t2: 'visited', t3: 'visited', t4: 'visited' });
});

test('Carry on also finds a house that stands before the sung ones, and Undo goes back to finished', (t) => {
  const p = phone(t, 1, 2);
  singAll(p, 1, 2);
  p.run.update(trip(3, 1, 2));
  p.tap('Carry on');
  assert.equal(p.track().cur, 't3');
  p.undo();
  assert.deepEqual([p.track().phase, p.track().status], ['finished', { t1: 'visited', t2: 'visited' }]);
  assert.equal(p.main().textContent, 'Carry on');
});

test('Carry on, then skipping the only house left, stays finished with that mark', (t) => {
  const p = phone(t, 1);
  singAll(p, 1);
  p.run.update(trip(1, 2));
  p.tap('Carry on');
  wait(5000); p.press('run-skip');
  assert.deepEqual([p.track().phase, p.track().status], ['finished', { t1: 'visited', t2: 'skipped' }]);
});

for (const [what, ...houses] of [['every house done', 1, 2], ['houses still to go', 1, 2, 3]]) test(`Start over asks once, then clears the marks (${what})`, (t) => {
  const p = phone(t, 1, 2);
  singAll(p, 1, 2);
  p.run.update(trip(...houses));
  assert.equal(p.main().textContent, houses.length > 2 ? 'Carry on' : 'Add more houses');
  p.root.find('run-reset').click();
  assert.equal(p.track().phase, 'finished', 'only asked');
  p.root.find('run-cancel').click();
  assert.deepEqual(p.track().status, { t1: 'visited', t2: 'visited' }, 'Back changes nothing');
  p.root.find('run-reset').click();
  p.tap('Yes, start over');
  assert.deepEqual([p.track().phase, p.track().status], ['not-started', {}]);
  p.tap('Start');
  assert.equal(p.at(), 'traveling t1 ');
});

/** A phone that ran houses 1 and 2 (a test run) and opens the page `min` minutes after Finish with these houses. */
function later(t, min, ...ns) {
  const p = phone(t, 1, 2);
  singAll(p, 1, 2);
  p.run.destroy();
  const raw = JSON.parse(kept.get('carolroute.go.c'));
  raw.leader = true;
  raw.track.since -= min * 60000;
  kept.set('carolroute.go.c', JSON.stringify(raw));
  return open(t, ...ns);
}
for (const [what, ...houses] of [['only new houses', 3, 4], ['one old house still in the list', 3, 1, 4]]) test(`finished 16 hours ago, ${what}: not started, no marks, every house is visited`, (t) => {
  const p = later(t, 16 * 60, ...houses);
  assert.deepEqual([p.run.progress().track, loadProgress('c').track], [null, null]);
  assert.equal(p.root.find('run-reset').hidden, true);
  p.tap('Start');
  houses.forEach((n, i) => { assert.equal(p.track().cur, 't' + n); p.tap(i < houses.length - 1 ? 'Next house' : 'Finish'); });
  assert.deepEqual(p.track().status, Object.fromEntries(houses.map((n) => ['t' + n, 'visited'])));
});

test('finished 10 minutes ago: Carry on, also after a reload', (t) => {
  const p = later(t, 10, 1, 2, 3);
  p.tap('Carry on');
  assert.deepEqual([p.track().cur, p.track().status], ['t3', { t1: 'visited', t2: 'visited' }]);
});

test('the 2 hours can pass while the page is open; a run that is not finished is never too old', (t) => {
  const p = later(t, 119, 1, 2, 3);
  assert.equal(p.main().textContent, 'Carry on');
  wait(2 * 60000);
  p.main().click();
  assert.equal(p.main().textContent, 'Start');
  p.tap('Start');
  wait(20 * 3600e3);
  p.run.render();
  assert.deepEqual([p.run.progress().track.phase, loadProgress('c').track.cur], ['traveling', 't1']);
  assert.equal(canCarryOn({ phase: 'finished', since: 0, status: {} }, [house(1)]), false);
});

test('after a change the run is brought up to date before the list is drawn (new houses show their time)', () => {
  const src = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  const a = src.indexOf('function afterChange'), said = [];
  const say = (x) => () => { said.push(x); };
  new Function('persist', 'syncRun', 'renderAdmin', `let planMemo;\n${src.slice(a, src.indexOf('\n}\n', a) + 2)}\nafterChange({});`)(say('save'), say('run'), say('list'));
  assert.deepEqual(said, ['save', 'run', 'list']);
});
