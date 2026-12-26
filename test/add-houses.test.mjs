// Adding houses in js/app.js: the real functions, cut out of the file (the page itself needs a browser). Made-up addresses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const cut = (from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a); assert.ok(a >= 0 && b > a, from); return src.slice(a, b).replaceAll('export ', '').replaceAll('import.meta.url', "'http://x.invalid/js/'"); };

function app(findHouse, opts = {}) {
  const saves = [], route = { stops: opts.stops || [] };
  const code = cut('const MAPS_LINK', '// ================================================================== adding houses')
    + cut('export async function addHouses', '// ================================================================== plan screen');
  const onList = opts.onList || ((r, p, keepLast = null) => r.stops.find((s) => s.label === p.label && (keepLast == null || !!s.keepLast === !!keepLast)) || null);
  const pushStop = opts.pushStop || ((r, p, extra = {}) => {
    const s = { ...p, ...extra };
    if (s.keepLast) r.stops.push(s); else r.stops.push(s);
    return s;
  });
  const names = { findHouse, route, saves,
    store: { save: (s) => { saves.push(s.stops.length); return true; } }, activeRoute: () => route, biasPoint: () => null, onList, maybeOn: () => null,
    pushStop, renderStops() {}, persist() {}, placeMany: async () => {}, sleep: async () => {}, readAccess: () => null };
  const api = new Function(...Object.keys(names), `let bulkBusy = false, notKept = false, sync = null; const state = route;\n${code}\nreturn { addHouses, lookupAny };`)(...Object.values(names));
  return { ...api, route, saves };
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
