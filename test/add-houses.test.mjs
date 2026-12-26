// Adding houses in js/app.js: the real functions, cut out of the file (the page itself needs a browser). Made-up addresses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { orderFromList } from '../js/order.js';

const src = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const cut = (from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a); assert.ok(a >= 0 && b > a, from); return src.slice(a, b).replaceAll('export ', '').replaceAll('import.meta.url', "'http://x.invalid/js/'"); };

function app(findHouse, opts = {}) {
  const saves = [], route = { stops: opts.stops || [] }, toasts = [], changes = [];
  const code = cut('const MAPS_LINK', '// ================================================================== adding houses')
    + cut('export async function addHouses', '// ================================================================== plan screen');
  const onList = opts.onList || ((r, p, keepLast = null) => r.stops.find((s) => s.label === p.label && (keepLast == null || !!s.keepLast === !!keepLast)) || null);
  const pushStop = opts.pushStop || ((r, p, extra = {}) => {
    const s = { ...p, ...extra };
    if (s.keepLast) { for (const x of r.stops) delete x.keepLast; r.stops.push(s); }
    else { const k = r.stops.findIndex((x) => x.keepLast); if (k >= 0) r.stops.splice(k, 0, s); else r.stops.push(s); }
    return s;
  });
  const names = { findHouse, route, saves, toasts, changes,
    orderFromList, runTrack: () => opts.track || null,
    ensureMatrix: async () => true, afterChange: (r) => { changes.push(r.stops.map((s) => s.label)); },
    toast: (m) => { toasts.push(m); },
    store: { save: (s) => { saves.push(s.stops.length); return true; } }, activeRoute: () => route, biasPoint: () => null, onList, maybeOn: () => null,
    pushStop, renderStops() {}, persist() {}, placeMany: async () => {}, sleep: async () => {}, readAccess: () => null };
  const api = new Function(...Object.keys(names), `let bulkBusy = false, notKept = false, sync = null; const state = route;\n${code}\nreturn { addHouses, lookupAny };`)(...Object.values(names));
  return { ...api, route, saves, toasts, changes };
}
const house = (address) => ({ address });

test('a map link that is not on the map and has no point is "not found", never a house without a place', async () => {
  const a = app(async () => null);
  for (const link of ['https://www.google.com/maps/place/12+Fake+Street,+Testville', 'https://maps.google.com/?q=12+Fake+Street+Testville']) {
    assert.equal(await a.lookupAny(link), null);
    const r = await a.addHouses([house(link)]);
    assert.deepEqual([r.added.length, r.failed.length, a.route.stops.length], [0, 1, 0]);
  }
  const pinned = await a.lookupAny('https://www.google.com/maps/place/Fake+Hall/data=!3d45.5!4d-122.6');
  assert.deepEqual([pinned.label, pinned.lat, pinned.lng], ['Fake Hall', 45.5, -122.6]);
});

test('every house is kept on the phone as soon as it is found', async () => {
  const a = app(async (t) => ({ label: t, lat: 45, lng: -122 }));
  await a.addHouses([house('1 Fake St'), house('2 Fake St'), house('3 Fake St')]);
  assert.deepEqual(a.saves, [1, 2, 3]);
});

test('a duplicate address goes in when one of the two is Keep last', async () => {
  const find = async (t) => ({ label: t, lat: 45, lng: -122 });
  const kept = { label: '7211 SE Terrace Trails Dr', lat: 45, lng: -122, keepLast: true, publicName: 'Fellowship Mindra’s House' };
  const a = app(find, { stops: [kept] });
  const r = await a.addHouses([{ address: '7211 SE Terrace Trails Dr', name: 'Mindra' }]);
  assert.equal(r.added.length, 1);
  assert.equal(r.already.length, 0);
  assert.equal(a.route.stops.length, 2);
  // The same again, now neither is Keep last (the twin is no longer kept) is refused.
  a.route.stops[0].keepLast = false;
  const again = await a.addHouses([{ address: '7211 SE Terrace Trails Dr', name: 'Mindra' }]);
  assert.equal(again.added.length, 0);
  assert.equal(again.already.length, 1);
  // A new house that is itself Keep last goes in next to the plain one.
  const b = app(find, { stops: [{ label: '7211 SE Terrace Trails Dr', lat: 45, lng: -122, publicName: 'Mindra' }] });
  const second = await b.addHouses([{ address: '7211 SE Terrace Trails Dr', name: 'Fellowship Mindra’s House', keepLast: true }]);
  assert.equal(second.added.length, 1);
  assert.equal(b.route.stops.length, 2);
  assert.equal(b.route.stops[1].keepLast, true);
  assert.equal(b.route.stops[1].label, '7211 SE Terrace Trails Dr');
});

test('re-adding the same 8-house list twice adds nothing the second time', async () => {
  const find = async (t) => ({ label: t, lat: 45, lng: -122 });
  const list = [
    { address: '1 Fake St' }, { address: '2 Fake St' }, { address: '3 Fake St' }, { address: '4 Fake St' },
    { address: '5 Fake St' }, { address: '6 Fake St' }, { address: '7 Fake St' },
    { address: '7 Fake St', name: 'Fellowship', keepLast: true },
  ];
  const a = app(find);
  const first = await a.addHouses(list);
  assert.equal(first.added.length, 8);
  assert.equal(first.already.length, 0);
  assert.equal(a.route.stops.length, 8);
  const before = a.route.stops.map((s) => ({ stop: s, keepLast: !!s.keepLast }));
  const saves = a.saves.length;
  const second = await a.addHouses(list);
  assert.equal(second.added.length, 0);
  assert.equal(second.failed.length, 0);
  assert.equal(second.already.length, 8);
  assert.equal(a.route.stops.length, 8);
  assert.equal(a.saves.length, saves, 'nothing new is saved on the phone');
  assert.deepEqual(a.route.stops.map((s) => ({ stop: s, keepLast: !!s.keepLast })), before, 'no order or Keep last change');
});

test('a pasted list sets the route order and adds new houses in the list order', async () => {
  const find = async (t) => ({ label: t, lat: 45, lng: -122 });
  const a = app(find);
  const list = [{ address: '3 Fake St' }, { address: '1 Fake St' }, { address: '2 Fake St' }];
  const r = await a.addHouses(list);
  assert.deepEqual(r.added.map((x) => x.address), ['3 Fake St', '1 Fake St', '2 Fake St']);
  assert.equal(r.ordered, true);
  assert.deepEqual(a.route.stops.map((s) => s.label), ['3 Fake St', '1 Fake St', '2 Fake St']);
});

test('re-uploading the list in a different order reorders the route, no duplicates', async () => {
  const find = async (t) => ({ label: t, lat: 45, lng: -122 });
  const a = app(find);
  const first = [{ address: '1 Fake St' }, { address: '2 Fake St' }, { address: '3 Fake St' }, { address: '4 Fake St' }];
  await a.addHouses(first);
  const second = [{ address: '3 Fake St' }, { address: '1 Fake St' }, { address: '4 Fake St' }, { address: '2 Fake St' }];
  const r = await a.addHouses(second);
  assert.equal(r.added.length, 0);
  assert.equal(r.already.length, 4);
  assert.equal(r.ordered, true);
  assert.deepEqual(a.route.stops.map((s) => s.label), ['3 Fake St', '1 Fake St', '4 Fake St', '2 Fake St']);
});

test('houses on the route but not in the list stay after the listed ones, before Keep last', async () => {
  const find = async (t) => ({ label: t, lat: 45, lng: -122 });
  const kept = { label: 'Fellowship', lat: 45, lng: -122, keepLast: true };
  const stops = [{ label: 'Old A', lat: 45, lng: -122 }, { label: 'Old B', lat: 45, lng: -122 }, { label: 'Old C', lat: 45, lng: -122 }, kept];
  const a = app(find, { stops });
  await a.addHouses([{ address: 'New 1' }, { address: 'Old C' }, { address: 'New 2' }]);
  assert.deepEqual(a.route.stops.map((s) => s.label), ['New 1', 'Old C', 'New 2', 'Old A', 'Old B', 'Fellowship']);
  assert.equal(a.route.stops.at(-1).keepLast, true);
});

test('the normal Mindra stop takes the list order while the Fellowship Mindra house stays last', async () => {
  const find = async (t) => ({ label: t, lat: 45, lng: -122 });
  const a = app(find);
  await a.addHouses([
    { address: '1 Fake St' }, { address: '2 Fake St' }, { address: '7211 SE Terrace Trails Dr', name: 'Mindra' },
    { address: '3 Fake St' }, { address: '7211 SE Terrace Trails Dr', name: 'Fellowship Mindra’s House', keepLast: true },
  ]);
  assert.deepEqual(a.route.stops.map((s) => s.publicName || s.label), ['1 Fake St', '2 Fake St', 'Mindra', '3 Fake St', 'Fellowship Mindra’s House']);
  assert.equal(a.route.stops.at(-1).keepLast, true);
  // A later list puts Mindra first: the Fellowship house still stays last.
  await a.addHouses([
    { address: '7211 SE Terrace Trails Dr', name: 'Mindra' }, { address: '3 Fake St' }, { address: '1 Fake St' },
    { address: '7211 SE Terrace Trails Dr', name: 'Fellowship Mindra’s House', keepLast: true },
  ]);
  assert.deepEqual(a.route.stops.map((s) => s.publicName || s.label), ['Mindra', '3 Fake St', '1 Fake St', '2 Fake St', 'Fellowship Mindra’s House']);
});

test('during a run sung and current houses never move; the list order applies to the rest', async () => {
  const find = async (t) => ({ label: t, lat: 45, lng: -122 });
  const mk = (label, token) => ({ label, token, lat: 45, lng: -122 });
  const stops = [mk('A', 'tA'), mk('B', 'tB'), mk('C', 'tC'), mk('D', 'tD')];
  const track = { cur: 'tB', status: { tA: 'visited' } };
  const a = app(find, { stops, track });
  await a.addHouses([{ address: 'D' }, { address: 'C' }, { address: 'A' }, { address: 'B' }]);
  assert.deepEqual(a.route.stops.map((s) => s.label), ['A', 'B', 'D', 'C']);
});

test('addHouses never auto-runs the best order', async () => {
  const find = async (t) => ({ label: t, lat: 45, lng: -122 });
  const a = app(find);
  await a.addHouses([{ address: '5 Fake St' }, { address: '4 Fake St' }, { address: '3 Fake St' }, { address: '2 Fake St' }, { address: '1 Fake St' }]);
  assert.deepEqual(a.route.stops.map((s) => s.label), ['5 Fake St', '4 Fake St', '3 Fake St', '2 Fake St', '1 Fake St']);
  assert.equal(a.changes.length, 1, 'the plan is refreshed for the list order');
});
