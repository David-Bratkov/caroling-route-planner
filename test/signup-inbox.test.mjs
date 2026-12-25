// What the leader's list view offers from the church sign-ups (js/signup-inbox.js). Made-up addresses.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { applyNews, decide, homeText, keepDecisions, sortEntries, waitingText } from '../js/signup-inbox.js';
import { mergeSignups } from '../js/signups.js';

const row = (id, x = {}) => ({ id, household: 'Oak', address: '101 SE Oak St, Portland, OR 97267', lat: 45.42, lng: -122.62, ready_from: '18:00', no_after: '21:00', created: `2025-12-2${id}T10:00:00Z`, ...x });
const stop = (x = {}) => ({ id: 's1', label: '101 SE Oak St, Portland, OR 97267', lat: 45.42, lng: -122.62, publicName: 'Oak', earliest: '18:00', latest: '21:00', ...x });
const sort = (rows, route) => sortEntries(mergeSignups(rows, route.stops), route, rows);
const look = (rows, route) => { const r = sort(rows, route); return [r.fresh.length, r.changed.length, r.later.length].join(); };

test('new, added, deleted, hidden', () => {
  const route = { stops: [] }, all = mergeSignups([row(1)], []);
  assert.equal(look([row(1)], route), '1,0,0');
  decide(route, all, 'added');
  route.stops = [stop()];
  assert.equal(look([row(1)], route), '0,0,0');
  route.stops = [];
  assert.equal(look([row(1)], route), '0,0,1', 'a deleted house is not new again');
  assert.equal(look([row(1), row(2)], route), '0,0,1', 'nor when the family sends again');
});

test('only a newer sign-up asks about the times, never the leader\'s own edits', () => {
  const route = { stops: [stop({ latest: '20:00' })] };
  decide(route, mergeSignups([row(1)], route.stops), 'added');
  assert.equal(look([row(1)], route), '0,0,0', 'his own edit');
  const rows = [row(1), row(2, { household: 'Elm', ready_from: '19:00', no_after: '20:30' })];
  assert.equal(look(rows, route), '0,1,0');
  applyNews(route, route.stops[0], sort(rows, route).changed[0]);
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

test('a new name at a home on the route reaches the leader; his own name and times stay', () => {
  const route = { stops: [stop({ publicName: 'Uncle Bob', latest: '20:00' })] };
  decide(route, mergeSignups([row(1)], route.stops), 'added');
  assert.equal(look([row(1), row(2)], route), '0,0,0', 'the same family again');
  const rows = [row(1), row(2, { household: 'Elm' })];
  const [x] = sort(rows, route).changed;
  assert.deepEqual([x.times, x.names], [false, ['Elm']]);
  applyNews(route, route.stops[0], x);
  assert.deepEqual([route.stops[0].publicName, route.stops[0].latest], ['Uncle Bob / Elm', '20:00']);
  assert.equal(look(rows, route), '0,0,0');
  route.stops[0].publicName = 'Bob';
  assert.equal(look(rows, route), '0,0,0', 'his own edit of the name');
});

test('the address decides: one name at two addresses is two homes', () => {
  const rows = [row(1), row(2, { address: '202 SE Elm St, Portland, OR 97267', lat: 45.43 })];
  const { fresh } = sort(rows, { stops: [] });
  assert.deepEqual(fresh.map((e) => [e.names.join(), e.maybe]), [['Oak', false], ['Oak', false]]);
  assert.equal(look(rows, { stops: [stop()] }), '1,0,0', 'one on the route, the other still offered');
});

const ELM = { address: '202 SE Elm St, Portland, OR 97267', lat: 45.43, household: 'Elm' };
test('an id used again never hides another family', () => {
  for (const s of ['hidden', 'added']) {
    const route = { stops: [] };
    decide(route, mergeSignups([row(1)], []), s);
    assert.equal(look([row(1)], route), '0,0,1');
    assert.equal(look([row(1, { ...ELM, created: '2025-12-25T10:00:00Z' })], route), '1,0,0', 'another address');
    assert.equal(look([row(1, ELM)], route), '1,0,0', 'another address, even at the same time');
    assert.equal(look([row(1, { household: 'Elm', created: '2025-12-25T10:00:00Z' })], route), '1,0,0', 'the same address, a new sign-up');
    assert.equal(look([row(1, { address: '101 SE Oak St Apt 4, Portland, OR 97267' })], route), '1,0,0', 'an apartment there');
  }
  const bare = { address: '101 SE Oak St' }, route = { stops: [] };
  decide(route, mergeSignups([row(1, bare)], []), 'hidden');
  assert.equal(look([row(1, bare)], route), '0,0,1');
  assert.equal(look([row(1, { ...bare, lat: 45.6 })], route), '1,0,0', 'the same street name in another town');
});

test('an id used again at an address on the route still brings its new name and times', () => {
  const route = { stops: [stop()] };
  decide(route, mergeSignups([row(1)], route.stops), 'added');
  const [x] = sort([row(1, { household: 'Elm', ready_from: '19:00', created: '2025-12-25T10:00:00Z' })], route).changed;
  assert.deepEqual([x.times, x.names], [true, ['Elm']]);
});

test('records saved the old way, by id, hide nobody', () => {
  const old = () => [{ k: 'signup-1', s: 'hidden', at: row(1).created }, { k: 'signup-2', s: 'added', at: row(2).created }];
  assert.equal(look([row(1), row(2, ELM)], { stops: [], signups: old() }), '2,0,0');
  assert.equal(look([row(1)], { stops: [stop()], signups: old() }), '0,0,0', 'on the route: not offered again');
  const route = { stops: [], signups: old() };
  decide(route, mergeSignups([row(1)], []), 'hidden');
  assert.equal(route.signups.length, 1);
  assert.equal(look([row(1), row(2, ELM)], route), '1,0,1');
});

test('two sign-ups with one id are both kept', () => {
  assert.equal(mergeSignups([row(1), row(1, ELM)], []).length, 2);
});

test('what he hid stays hidden when the family sends again with a fuller address', () => {
  const rows = [row(1, { address: '101 Oak St, Portland' }), row(2)], route = { stops: [] };
  decide(route, mergeSignups(rows.slice(0, 1), []), 'hidden');
  assert.equal(look(rows, route), '0,0,1');
});

test('the count of waiting sign-ups: only new homes, and nothing at all when there are none', () => {
  assert.deepEqual([0, 1, 2].map(waitingText), ['', '1 new sign-up', '2 new sign-ups']);
  // showWaiting of js/app.js, cut out of the file: the page itself needs a browser.
  const src = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  const a = src.indexOf('function showWaiting'), code = src.slice(a, src.indexOf('\n}\n', a) + 2);
  const node = () => ({ hidden: true, textContent: '', replaceChildren(...k) { this.kids = k; } });
  const badge = node(), line = node();
  const show = new Function('$', 'el', 'waitingText', `${code}\nreturn showWaiting;`)((s) => (s === '#signup-count' ? badge : line), (t, x, text) => text, waitingText);
  show(2);
  assert.deepEqual([badge.hidden, line.hidden, line.textContent, badge.kids.join('')], [false, false, '2 new sign-ups', '2, 2 new sign-ups']);
  show(0);
  assert.deepEqual([badge.hidden, line.hidden, line.textContent, badge.kids.length], [true, true, '', 0]);
});
