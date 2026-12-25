// The run screen (js/run.js) in a small stand-in for a page: Finish, houses added later, Carry on. Made-up houses.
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
  click() { this.on.click({ target: this }); }
}
const kept = new Map();
Object.assign(globalThis, {
  Node, localStorage: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) },
  document: { hidden: false, createElement: () => new Node(), createTextNode: (t) => new Node(t), addEventListener() {}, removeEventListener() {}, getElementById: () => null },
});
const { mountRun, loadProgress } = await import('../js/run.js');
const { canCarryOn } = await import('../js/order.js');

const house = (n) => ({ token: 't' + n, publicName: 'House ' + n, label: `${n} Fake St`, lat: 45 + n / 100, lng: -122, serviceSec: 300 });
const trip = (...ns) => ({ name: 'Test', channelId: 'c', start: { lat: 45, lng: -122 }, stops: ns.map(house) });
function phone(t, ...ns) {
  kept.clear();
  const root = new Node(), orders = [];
  const run = mountRun(root, { trip: trip(...ns), viewOnly: true, onPlan() {}, onReorder: (o) => orders.push(o.join()) }); // viewOnly: nothing is sent
  t.after(() => run.destroy());
  const main = () => root.find('run-main');
  const tap = (text) => { assert.equal(main().textContent, text); main().click(); };
  const track = () => JSON.parse(kept.get('carolroute.go.c')).track;
  return { root, run, main, tap, track, orders };
}
function singAll(p, ...ns) {
  p.tap('Start');
  ns.forEach((n, i) => { p.tap(`Go to House ${n}`); p.tap("We're here"); p.tap(i < ns.length - 1 ? 'Done here, next house' : 'Finish'); });
}

test('houses added after Finish: Carry on goes to the next one not sung and keeps every mark', (t) => {
  const p = phone(t, 1, 2);
  singAll(p, 1, 2);
  assert.equal(p.track().phase, 'finished');
  assert.equal(p.main().textContent, 'Add more houses');
  p.run.update(trip(1, 2, 3, 4));
  p.tap('Carry on');
  assert.equal(p.track().phase, 'finished', 'nothing moves before Go to');
  p.tap('Go to House 3');
  assert.deepEqual([p.track().phase, p.track().cur, p.track().from, p.track().status], ['traveling', 't3', 't2', { t1: 'visited', t2: 'visited' }]);
  p.tap("We're here"); p.tap('Done here, next house'); p.tap('Go to House 4'); p.tap("We're here"); p.tap('Finish');
  assert.deepEqual(p.track().status, { t1: 'visited', t2: 'visited', t3: 'visited', t4: 'visited' });
});

test('Carry on also finds a house that stands before the sung ones, and Undo goes back to finished', (t) => {
  const p = phone(t, 1, 2);
  singAll(p, 1, 2);
  p.run.update(trip(3, 1, 2));
  p.tap('Carry on'); p.tap('Go to House 3');
  assert.equal(p.track().cur, 't3');
  assert.deepEqual(p.orders, ['t1,t2,t3']);
  p.root.find('run-undo').click();
  assert.deepEqual([p.track().phase, p.track().status], ['finished', { t1: 'visited', t2: 'visited' }]);
  assert.equal(p.main().textContent, 'Carry on');
});

test('Carry on, then skipping the only house left, stays finished with that mark', (t) => {
  const p = phone(t, 1);
  singAll(p, 1);
  p.run.update(trip(1, 2));
  p.tap('Carry on');
  p.root.find('run-skipit').click();
  p.tap('Finish');
  assert.deepEqual([p.track().phase, p.track().status], ['finished', { t1: 'visited', t2: 'skipped' }]);
});

for (const [what, ...houses] of [['every house done', 1, 2], ['houses still to go', 1, 2, 3]]) test(`Start over asks once, then clears the marks (${what})`, (t) => {
  const p = phone(t, 1, 2);
  singAll(p, 1, 2);
  p.run.update(trip(...houses));
  assert.equal(p.main().textContent, houses.length > 2 ? 'Carry on' : 'Add more houses');
  p.root.find('run-again').click();
  assert.equal(p.track().phase, 'finished', 'only asked');
  p.root.find('run-cancel').click();
  assert.deepEqual(p.track().status, { t1: 'visited', t2: 'visited' }, 'Back changes nothing');
  p.root.find('run-again').click();
  p.tap('Yes, start over');
  assert.deepEqual([p.track().phase, p.track().status], ['not-started', {}]);
  p.tap('Start'); p.tap('Go to House 1');
  assert.deepEqual([p.track().phase, p.track().cur, p.track().status], ['traveling', 't1', {}]);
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
  const root = new Node();
  const run = mountRun(root, { trip: trip(...ns), viewOnly: true, onPlan() {} });
  t.after(() => run.destroy());
  const main = () => root.find('run-main');
  return { root, run, main, tap: (text) => { assert.equal(main().textContent, text); main().click(); }, track: () => JSON.parse(kept.get('carolroute.go.c')).track };
}
for (const [what, ...houses] of [['only new houses', 3, 4], ['one old house still in the list', 3, 1, 4]]) test(`finished 16 hours ago, ${what}: not started, no marks, every house is visited`, (t) => {
  const p = later(t, 16 * 60, ...houses);
  assert.deepEqual([p.run.progress().track, loadProgress('c').track], [null, null]);
  assert.equal(p.root.find('run-again'), null);
  p.tap('Start');
  houses.forEach((n, i) => { p.tap(`Go to House ${n}`); p.tap("We're here"); p.tap(i < houses.length - 1 ? 'Done here, next house' : 'Finish'); });
  assert.deepEqual(p.track().status, Object.fromEntries(houses.map((n) => ['t' + n, 'visited'])));
});

test('finished 10 minutes ago: Carry on, also after a reload', (t) => {
  const p = later(t, 10, 1, 2, 3);
  p.tap('Carry on'); p.tap('Go to House 3');
  assert.deepEqual([p.track().cur, p.track().status], ['t3', { t1: 'visited', t2: 'visited' }]);
});

test('the 2 hours can pass while the page is open; a run that is not finished is never too old', (t) => {
  const p = later(t, 119, 1, 2, 3);
  const real = Date.now;
  t.after(() => { Date.now = real; });
  Date.now = () => real() + 2 * 60000;
  p.tap('Carry on');
  p.tap('Start'); p.tap('Go to House 1');
  Date.now = () => real() + 20 * 3600e3;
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
