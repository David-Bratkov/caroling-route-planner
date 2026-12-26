// Order rules used by the list, the map tab and the run (js/order.js). No browser needed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keepLastStop, movableSlots, moveBy, moveFirst, moveTo, orderFromList, pinKeepLast } from '../js/order.js';
import { solveRoute, suggestInsertion } from '../js/optimize.js';
import { packState } from '../js/sync.js';

const list = (s) => [...s].map((c) => ({ id: c, token: 't' + c }));
const str = (stops) => stops && stops.map((s) => s.id).join('');
const run = (cur, done = '') => ({ cur: 't' + cur, status: Object.fromEntries([...done].map((c) => ['t' + c, 'visited'])) });

test('before a run any house moves one place, but not past the ends', () => {
  assert.equal(str(moveBy(list('abcd'), null, 'c', -1)), 'acbd');
  assert.equal(str(moveBy(list('abcd'), null, 'c', 1)), 'abdc');
  assert.equal(moveBy(list('abcd'), null, 'a', -1), null);
  assert.equal(moveBy(list('abcd'), null, 'd', 1), null);
  assert.equal(moveBy(list('abcd'), null, 'x', 1), null);
  assert.equal(str(moveTo(list('abcd'), null, ['d', 'a', 'b', 'c'], 'd')), 'dabc');
  assert.equal(moveTo(list('abcd'), null, ['a', 'b'], 'a'), null, 'rows and houses do not match');
});

test('during a run sung and current houses never move', () => {
  const t = run('b', 'a');
  for (const id of 'ab') for (const d of [-1, 1]) assert.equal(moveBy(list('abcde'), t, id, d), null);
  assert.equal(moveBy(list('abcde'), t, 'c', -1), null, 'already next');
  assert.equal(str(moveBy(list('abcde'), t, 'd', -1)), 'abdce');
  assert.equal(str(moveTo(list('abcde'), t, [...'abecd'], 'e')), 'abecd');
  assert.equal(str(moveTo(list('abcde'), t, [...'eabcd'], 'e')), 'abecd', 'dropped above the current house: next');
});

test('during a run a skipped house in the middle keeps its place', () => {
  const t = run('b', 'ad');
  assert.equal(str(moveBy(list('abcdef'), t, 'e', -1)), 'abedcf');
  assert.equal(str(moveTo(list('abcdef'), t, [...'abcdfe'], 'f')), 'abcdfe');
});

test('houses left before the current one are visited last, and the order follows that', () => {
  const t = run('c');
  assert.deepEqual(movableSlots(list('abcde'), t), [3, 4, 0, 1]);
  assert.equal(str(moveBy(list('abcde'), t, 'a', -1)), 'ebcda', 'a trades with e, the house before it');
  assert.equal(moveBy(list('abcde'), t, 'd', -1), null);
  assert.equal(str(moveTo(list('abcde'), t, [...'abced'], 'e')), 'abced');
});

test('the house kept last stays at the end and is never moved', () => {
  const a = list('abcd');
  a[3].keepLast = true;
  assert.deepEqual(movableSlots(a, null), [0, 1, 2]);
  assert.equal(moveBy(a, null, 'd', -1), null);
  assert.equal(moveBy(a, null, 'c', 1), null, 'cannot move past the kept house');
  assert.equal(moveFirst(a, null, 'd'), null);
  assert.equal(str(moveFirst(a, null, 'c')), 'cabd');
  assert.equal(str(moveTo(a, null, ['d', 'a', 'b', 'c'], 'd')), 'abcd', 'a drag cannot put anything after it');
  const t = run('a');
  assert.equal(moveBy(a, t, 'd', -1), null);
  assert.equal(str(moveTo(a, t, ['b', 'c', 'd', 'a'], 'b')), 'abcd');
});

test('only one house is kept last, and pinning moves it to the end', () => {
  const a = list('abcd');
  a[1].keepLast = true;
  assert.equal(keepLastStop(a), a[1]);
  const pinned = pinKeepLast(a);
  assert.equal(str(pinned), 'acdb');
  assert.deepEqual(pinned.filter((s) => s.keepLast).map((s) => s.id), ['b']);
  a[0].keepLast = true;
  const b = pinKeepLast(a);
  assert.equal(str(b), 'bcda');
  assert.deepEqual(b.filter((s) => s.keepLast).map((s) => s.id), ['a']);
  const plain = list('ab');
  assert.equal(pinKeepLast(plain), plain);
});

test('the solver and insert suggestions keep the kept house last', () => {
  const D = Array.from({ length: 5 }, (_, i) => Array.from({ length: 5 }, (_, j) => (i === j ? 0 : 10 + Math.abs(i - j))));
  const input = { durations: D, start: 0, end: 4, startTime: 0, serviceSec: [0, 5, 5, 5, 5], windows: [null, null, null, null, null] };
  assert.equal(solveRoute(input).order.at(-1), 4);
  const [best] = suggestInsertion(input, [0, 1, 2, 4], 3, { limit: 1 });
  assert.ok(best);
  assert.equal(best.order.at(-1), 4, 'never after the kept house');
  assert.ok(best.position <= 3);
});

test('Keep last is saved with the house for sync', () => {
  const s = { version: 2, routes: [{ id: 'r', name: 'x', stops: [{ id: 'a', token: 't', label: 'x', lat: 1, lng: 2, keepLast: true }, { id: 'b', token: 'u', label: 'y', lat: 1, lng: 2 }] }] };
  const stops = packState(s).routes[0].stops;
  assert.equal(stops[0].keepLast, true);
  assert.ok(!('keepLast' in stops[1]));
});

test('orderFromList puts listed houses in list order, unlisted after them, kept last, sung and current fixed', () => {
  const pick = (stops, ids) => ids.map((id) => stops.find((s) => s.id === id));
  const a = list('abcde');
  a[4].keepLast = true;
  assert.equal(str(orderFromList(a, pick(a, ['d', 'b', 'a', 'e']))), 'dbace', 'kept house stays last, listed order otherwise');
  const t = run('c', 'a');
  const b = list('abcde');
  const moved = orderFromList(b, pick(b, ['e', 'b', 'a', 'd']), t);
  assert.equal(str(moved), 'adceb', 'a sung and c current stay put; e, b, d take the next slots, then wrap before c');
  const again = orderFromList(b, pick(b, ['e', 'c', 'd', 'b']), t);
  assert.equal(str(again), 'abced', 'only unvisited houses follow the list, in list order');
});
