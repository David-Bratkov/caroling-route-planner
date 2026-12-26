// Order rules used by the list, the map tab and the run (js/order.js). No browser needed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { movableSlots, moveBy, moveFirst, moveTo, orderFromList } from '../js/order.js';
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

test('the solver and insert suggestions keep a fixed end last', () => {
  const D = Array.from({ length: 5 }, (_, i) => Array.from({ length: 5 }, (_, j) => (i === j ? 0 : 10 + Math.abs(i - j))));
  const input = { durations: D, start: 0, end: 4, startTime: 0, serviceSec: [0, 5, 5, 5, 5], windows: [null, null, null, null, null] };
  assert.equal(solveRoute(input).order.at(-1), 4);
  const [best] = suggestInsertion(input, [0, 1, 2, 4], 3, { limit: 1 });
  assert.ok(best);
  assert.equal(best.order.at(-1), 4, 'never after the fixed end');
  assert.ok(best.position <= 3);
});

test('a house marked Keep last by an older version is an ordinary house now', () => {
  const a = list('abcd');
  a[3].keepLast = true;
  assert.deepEqual(movableSlots(a, null), [0, 1, 2, 3]);
  assert.equal(str(moveFirst(a, null, 'd')), 'dabc');
  assert.equal(str(moveTo(a, null, ['d', 'a', 'b', 'c'], 'd')), 'dabc');
  const s = { version: 2, routes: [{ id: 'r', name: 'x', stops: [{ id: 'a', token: 't', label: 'x', lat: 1, lng: 2, keepLast: true }] }] };
  assert.ok(!('keepLast' in packState(s).routes[0].stops[0]));
});

test('orderFromList puts listed houses in list order, unlisted after them, sung and current fixed', () => {
  const pick = (stops, ids) => ids.map((id) => stops.find((s) => s.id === id));
  const a = list('abcde');
  assert.equal(str(orderFromList(a, pick(a, ['d', 'b', 'a', 'e']))), 'dbaec', 'listed order, then the rest');
  const t = run('c', 'a');
  const b = list('abcde');
  const moved = orderFromList(b, pick(b, ['e', 'b', 'a', 'd']), t);
  assert.equal(str(moved), 'adceb', 'a sung and c current stay put; e, b, d take the next slots, then wrap before c');
  const again = orderFromList(b, pick(b, ['e', 'c', 'd', 'b']), t);
  assert.equal(str(again), 'abced', 'only unvisited houses follow the list, in list order');
});
