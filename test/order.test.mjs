// Order rules used by the list, the map tab and the run (js/order.js). No browser needed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { movableSlots, moveBy, moveTo } from '../js/order.js';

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
