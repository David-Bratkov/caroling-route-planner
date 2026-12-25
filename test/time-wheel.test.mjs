// The 12-hour wheels on the sign-up form (js/time-wheel.js): what is shown and what is stored.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { text12, to12, to24 } from '../js/time-wheel.js';

test('noon, midnight and the defaults', () => {
  for (const [stored, shown] of [['00:00', '12:00 AM'], ['00:55', '12:55 AM'], ['01:00', '1:00 AM'], ['11:55', '11:55 AM'], ['12:00', '12:00 PM'], ['12:05', '12:05 PM'], ['13:00', '1:00 PM'], ['18:00', '6:00 PM'], ['21:00', '9:00 PM'], ['23:55', '11:55 PM']]) assert.equal(text12(stored), shown);
  assert.equal(to24({ h: 12, m: 0, pm: false }), '00:00');
  assert.equal(to24({ h: 12, m: 0, pm: true }), '12:00');
});

test('every minute of the day comes back the same', () => {
  const seen = new Set();
  for (let i = 0; i < 1440; i++) {
    const t = `${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`;
    assert.equal(to24(to12(t)), t);
    seen.add(text12(t));
  }
  assert.equal(seen.size, 1440);
});

test('anything else is no time', () => { for (const x of ['', '24:00', '6:00', '18:60', 'x', null, undefined]) { assert.equal(to12(x), null); assert.equal(text12(x), ''); } });
