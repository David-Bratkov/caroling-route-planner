// Adding houses in js/app.js: the real functions, cut out of the file (the page itself needs a browser). Made-up addresses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const cut = (from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a); assert.ok(a >= 0 && b > a, from); return src.slice(a, b).replaceAll('export ', '').replaceAll('import.meta.url', "'http://x.invalid/js/'"); };

function app(findHouse) {
  const saves = [], route = { stops: [] };
  const code = cut('const MAPS_LINK', '// ================================================================== adding houses')
    + cut('export async function addHouses', '// ================================================================== plan screen');
  const names = { findHouse, route, saves,
    store: { save: (s) => { saves.push(s.stops.length); return true; } }, activeRoute: () => route, biasPoint: () => null, onList: () => null, maybeOn: () => null,
    pushStop: (r, p) => { r.stops.push(p); return p; }, renderStops() {}, persist() {}, placeMany: async () => {}, sleep: async () => {}, readAccess: () => null };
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
