// What the leader's list view offers from the church sign-ups (js/signup-inbox.js). Made-up addresses.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyTimes, decide, homeText, keepDecisions, sortEntries } from '../js/signup-inbox.js';
import { mergeSignups } from '../js/signups.js';

const row = (id, x = {}) => ({ id, household: 'Oak', address: '101 SE Oak St, Portland, OR 97267', lat: 45.42, lng: -122.62, ready_from: '18:00', no_after: '21:00', created: `2025-12-2${id}T10:00:00Z`, ...x });
const stop = (x = {}) => ({ id: 's1', label: '101 SE Oak St, Portland, OR 97267', lat: 45.42, lng: -122.62, publicName: 'Oak', earliest: '18:00', latest: '21:00', ...x });
const look = (rows, route) => { const r = sortEntries(mergeSignups(rows, route.stops), route); return [r.fresh.length, r.changed.length, r.later.length].join(); };

test('new, added, deleted, hidden', () => {
  const route = { stops: [] }, all = mergeSignups([row(1)], []);
  assert.equal(look([row(1)], route), '1,0,0');
  decide(route, all, 'added');
  route.stops = [stop()];
  assert.equal(look([row(1)], route), '0,0,0');
  route.stops = [];
  assert.equal(look([row(1)], route), '0,0,1', 'a deleted house is not new again');
  assert.equal(look([row(1), row(2)], route), '0,0,1', 'nor when the family sends again');
  assert.equal(look([row(2)], { stops: [], signups: [{ k: 'signup-2', s: 'hidden', at: '' }] }), '0,0,1');
});

test('only a newer sign-up asks about the times, never the leader\'s own edits', () => {
  const route = { stops: [stop({ latest: '20:00' })] };
  decide(route, mergeSignups([row(1)], route.stops), 'added');
  assert.equal(look([row(1)], route), '0,0,0', 'his own edit');
  const rows = [row(1), row(2, { household: 'Elm', ready_from: '19:00', no_after: '20:30' })];
  assert.equal(look(rows, route), '0,1,0');
  applyTimes(route, route.stops[0], mergeSignups(rows, route.stops)[0]);
  assert.deepEqual([route.stops[0].earliest, route.stops[0].latest, route.stops[0].publicName], ['19:00', '20:30', 'Oak / Elm']);
  assert.equal(look(rows, route), '0,0,0');
  assert.equal(look([row(1)], { stops: [stop({ latest: '19:00' })] }), '0,0,0', 'typed by hand with a time');
  assert.equal(look([row(1)], { stops: [stop({ earliest: '', latest: '' })] }), '0,1,0', 'typed by hand without times');
});

test('decisions on this phone survive a list from the server, and times read well', () => {
  const next = { signups: [{ k: 'a', s: 'added', at: '2' }] };
  keepDecisions(next, { signups: [{ k: 'a', s: 'hidden', at: '1' }, { k: 'b', s: 'hidden', at: '1' }] });
  assert.deepEqual(next.signups.map((x) => x.k + x.s).sort(), ['aadded', 'bhidden']);
  assert.equal(homeText('18:00', '21:00'), 'Home 6:00 PM to 9:00 PM');
  assert.equal(homeText('', '21:00'), 'Come before 9:00 PM');
  assert.equal(homeText('', ''), '');
});
