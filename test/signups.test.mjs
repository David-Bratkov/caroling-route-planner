// Church sign-ups merged into homes. Made-up names and addresses only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeSignups, sameHome } from '../js/signups.js';

const P = { lat: 45.4, lng: -122.6 };
const off = (m) => ({ lat: P.lat + m / 111320, lng: P.lng });
const rowsOf = (list) => list.map((x, i) => ({ id: i + 1, household: `Fake ${i + 1}`, lat: null, lng: null, ready_from: '18:00', no_after: '21:00', created: new Date(Date.UTC(2026, 11, 25, 18, i)).toISOString(), ...(typeof x === 'string' ? { address: x } : x) }));
const merge = (list, stops = []) => mergeSignups(rowsOf(list), stops);
const permute = (l) => (l.length < 2 ? [l] : l.flatMap((x, i) => permute([...l.slice(0, i), ...l.slice(i + 1)]).map((r) => [x, ...r])));
const count = (n, ...list) => { for (const l of permute(list)) assert.equal(merge(l).length, n, JSON.stringify(l)); };
const apart = (maybe, ...list) => { count(list.length, ...list); assert.deepEqual(merge(list).map((e) => e.maybe), list.map(() => maybe), JSON.stringify(list)); };

test('one home, typed many ways', () => {
  const ways = ['12 SE Fake Oak St, Portland, OR 97267', '12 se fake oak street portland oregon', '12  S.E. Fake Oak St.', '12 Southeast FAKE OAK Street, Portland', '12 S E Fake Oak St, Portland OR 97267-1234, USA', '12 SE Fake Oak St,Portland,OR,97267, United States', '12 SE Fake Oak St 97267'];
  const [e, ...more] = merge(ways);
  assert.equal(more.length, 0);
  assert.equal(e.ids.length, ways.length);
  assert.equal(e.maybe, false);
  for (const a of ways) for (const b of ways) count(1, a, b);
  count(1, '12 SE 82nd Ave', '12 SE 82 Avenue, Portland');
  count(1, "12 O'Fake Ln", '12 O’Fake Lane', '12 OFake Ln, Portland');
  count(1, '12 SE Highway 212', '12 SE Hwy 212, Clackamas, OR', '12 SE Hwy 212 Clackamas');
  count(1, '12 Oak St SE, Salem', '12 Oak Street SE, Salem, OR');
  count(1, '12 Fakeway', '12 Fakeway, Portland');
  count(1, 'The Fakes, 12 SE Oak St', '12 SE Oak St');
});

test('units', () => {
  count(1, '12 SE Oak St Apt 2, Portland', '12 SE Oak St #2', '12 SE Oak Street, Unit 2, Portland, OR', '12 SE Oak St apt. #2', '#2, 12 SE Oak St', '12 SE Oak St apt2');
  count(1, '12 SE Oak St Apt 2B', '12 SE Oak St unit 2-b', '12 SE Oak St Apt 2 B');
  apart(false, '12 SE Oak St Apt 2, Portland', '12 SE Oak St Apt 3, Portland');
  apart(true, '12 SE Oak St Apt 2, Portland', '12 SE Oak St, Portland');
  apart(true, '12 SE Oak St 4', '12 SE Oak St');
  apart(true, '12 SE Oak St upstairs', '12 SE Oak St');
  apart(false, '12 SE Oak St Bldg A Apt 2', '12 SE Oak St Bldg B Apt 2');
  count(3, '12 SE Oak St Apt 2', '12 SE Oak St Apt 3', '12 SE Oak St');
  count(2, { address: '12 SE Oak St Apt 2', ...P }, { address: '12 SE Oak St Apt 3', ...P });
});

test('different homes stay apart', () => {
  apart(false, '12 SE Oak St, Portland', '14 SE Oak St, Portland');
  apart(false, '12 SE Oak St, Portland', '12A SE Oak St, Portland');
  apart(false, '12 SE Oak St, Portland', '12 SE Elm St, Portland');
  apart(false, '12 SE Oak St, Portland', '12 SE Oak Ct, Portland');
  apart(false, '12 SE Oak St, Portland', '12 NE Oak St, Portland');
  apart(false, '12 SE Oak St, Portland', '12 SE Oak St, Gresham');
  apart(false, '12 SE Oak St, Vancouver, WA', '12 SE Oak St, Vancouver, OR');
  apart(false, '12 SE Oak St', '12 SE Oak Grove Blvd');
  apart(true, '12 SE Oak St, Portland 97201', '12 SE Oak St, Portland 97202');
  count(2, { address: '12 SE Oak St, Portland', ...P }, { address: '14 SE Oak St, Portland', ...P });
  apart(true, { address: '12 SE Oak St, Portland', ...P }, { address: '12 SE Oak St, Milwaukie', ...P });
});

test('the place on the map settles what the words leave open', () => {
  apart(true, '12 SE Oak St, Portland', '12 Oak St, Portland');
  count(1, { address: '12 SE Oak St, Portland', ...P }, { address: '12 Oak St, Portland', ...off(20) });
  count(1, { address: '12 SE Oak St, Portland', ...P }, { address: '12 SE Oak', ...off(20) });
  count(1, '12 SE Oak St, Portland', { address: '12 SE Oak St, Portland', ...P }, { address: '12 SE Oak St, Portland 97267', ...P }, { address: '12 Oak St, Portland', ...off(20) });
  apart(true, { address: '12 SE Oak St', ...P }, { address: '12 SE Oak St, Gresham', ...off(15000) });
  count(1, { address: '12 SE Oak St, Portland', ...P }, { address: '12 SE Oak St, Portland', ...off(3000) });
});

test('an address that fits two homes joins neither', () => {
  apart(true, '12 SE Oak St, Portland', '12 SE Oak St, Gresham', '12 SE Oak St');
  count(3, '12 SE Oak St, Portland', '12 SE Oak St, Gresham', '12 SE Oak St', '12 SE Oak St, Portland, OR');
});

test('newest times win, all names stay, the fullest address and the key hold', () => {
  const rows = rowsOf([
    { address: '12 SE Oak St, Portland, OR 97267', household: 'Bratfake', ...P },
    { address: '12 se oak st', household: ' bratfake ', ready_from: '17:00', no_after: '19:00' },
    { address: '12 SE Oak Street', household: 'Petfake', ready_from: '19:00', no_after: '20:30' },
    { address: '12 SE Oak Street', household: '', ready_from: 'soon', no_after: '20:30' },
  ]);
  const [e] = mergeSignups([rows[2], rows[0], rows[3], rows[1], rows[1]], []);
  assert.deepEqual(e, { key: `signup-1-${Date.parse(rows[0].created)}`, ids: [1, 2, 3, 4], address: '12 SE Oak St, Portland, OR 97267', ...P, from: '19:00', to: '20:30', names: ['Bratfake', 'Petfake'], phones: [], createdLatest: rows[3].created, onRoute: null, changed: false, maybe: false });
  assert.equal(mergeSignups(rows.slice(0, 1), [])[0].key, e.key);
});

test('stops already on the route', () => {
  const stop = (id, label, x = {}) => ({ id, label, lat: null, lng: null, earliest: '18:00', latest: '21:00', ...x });
  const one = (row, ...stops) => { const [e] = merge([row], stops); return [e.onRoute, e.changed, e.maybe]; };
  assert.deepEqual(one('12 se oak st', stop('a', '14 SE Oak St, Portland'), stop('b', '12 SE Oak St, Portland, OR 97267')), ['b', false, false]);
  assert.deepEqual(one({ address: '12 se oak st', no_after: '20:00' }, stop('b', '12 SE Oak St, Portland')), ['b', true, false]);
  assert.deepEqual(one('12 se oak st', stop('b', '12 SE Oak St, Portland', { earliest: '', latest: '' })), ['b', true, false]);
  assert.deepEqual(one('12 SE Oak St Apt 2', stop('b', '12 SE Oak St, Portland')), [null, false, true]);
  assert.deepEqual(one('12 SE Oak St Apt 2', stop('b', '12 SE Oak St, Apt 2, Portland, OR')), ['b', false, false]);
  assert.deepEqual(one('12 SE Oak St', stop('a', '12 SE Oak St, Portland'), stop('b', '12 SE Oak St, Gresham')), [null, false, true]);
  assert.deepEqual(one({ address: '12 SE Oak St', ...P }, stop('b', 'Dropped pin', P)), [null, false, true]);
  assert.deepEqual(merge(['12 SE Oak St, Portland', '12 SE Oak St, Gresham'], [stop('a', '12 SE Oak St')]).map((e) => [e.onRoute, e.maybe]), [[null, true], [null, true]]);
});

test('nothing is lost and nothing breaks on odd rows', () => {
  assert.deepEqual(mergeSignups(null, null), []);
  assert.equal(merge(['', '', 'Church hall', 'church hall!', 'PO Box 12', '12', '😀']).length, 6);
  const many = rowsOf(Array.from({ length: 500 }, (_, i) => `${i + 1} SE Oak St, Portland`));
  const t = Date.now();
  assert.equal(mergeSignups(many, many.map((r) => ({ id: 's' + r.id, label: r.address, lat: null, lng: null }))).filter((e) => e.onRoute).length, 500);
  assert.ok(Date.now() - t < 5000);
});

test('the key holds when a family sends again, with another name, times or spelling', () => {
  const list = ['12 SE Oak St', { address: '12 s.e. oak street, Portland OR', household: 'Other', ready_from: '19:00' }, { address: '12 Southeast Oak St, Portland, OR 97267, USA', household: '', ...P }];
  for (let n = 1; n <= 3; n++) assert.deepEqual(merge(list.slice(0, n)).map((e) => e.key), [merge(list.slice(0, 1))[0].key]);
});

test('sameHome for typed and pasted houses', () => {
  assert.equal(sameHome('12 SE Oak St', { label: '12 Southeast Oak Street, Portland, OR', lat: null, lng: null }), 'same');
  assert.equal(sameHome({ address: '12 SE Oak St Apt 2' }, '12 SE Oak St'), 'maybe');
  assert.equal(sameHome('12 SE Oak St', '14 SE Oak St'), 'different');
  assert.equal(sameHome(null, ''), 'different');
});
