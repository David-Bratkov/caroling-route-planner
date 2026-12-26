// Unit tests for js/geo.js with a mocked global fetch.  Run: node --test test/
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  autocomplete, findHouse, suggestHouses, matchStreet, parseHouse, geocode, getMatrix, getRouteLine, photonLabel, PROVIDERS,
  buildPhotonUrl, buildNominatimUrl, parseValhallaMatrix, haversineMeters, decodePolyline,
} from '../js/geo.js';

const realFetch = globalThis.fetch;
let calls;

function mockFetch(handler) {
  calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    if (opts.signal && opts.signal.aborted) {
      const e = new Error('aborted'); e.name = 'AbortError'; throw e;
    }
    const r = await handler(String(url), opts);
    const status = r.status ?? 200;
    const body = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
    return new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
  };
}

beforeEach(() => { calls = []; });
afterEach(() => { globalThis.fetch = realFetch; });

const A = { lat: 45.6265, lng: -122.6750 };
const B = { lat: 45.6252, lng: -122.6627 };
const C = { lat: 45.6631, lng: -122.5578 };

// ---------- labels and URLs ----------

test('photonLabel formats address with US state abbreviation', () => {
  assert.equal(
    photonLabel({ housenumber: '1300', street: 'Franklin Street', city: 'Vancouver', state: 'Washington', postcode: '98666', countrycode: 'US' }),
    '1300 Franklin Street, Vancouver, WA 98666',
  );
});

test('photonLabel includes POI name, skips duplicate street name', () => {
  assert.equal(
    photonLabel({ name: 'Esther Short Park', city: 'Vancouver', state: 'Washington', countrycode: 'US' }),
    'Esther Short Park, Vancouver, WA',
  );
  assert.equal(
    photonLabel({ type: 'street', name: 'Main Street', city: 'Vancouver', state: 'Washington', postcode: '98660', countrycode: 'US' }),
    'Main Street, Vancouver, WA 98660',
  );
});

test('photonLabel keeps foreign state and appends country', () => {
  assert.equal(
    photonLabel({ housenumber: '1', street: 'King St', city: 'Coquitlam', state: 'British Columbia', postcode: 'V3B', country: 'Canada', countrycode: 'CA' }),
    '1 King St, Coquitlam, British Columbia V3B, Canada',
  );
});

test('buildPhotonUrl includes q, bias and limit', () => {
  const u = new URL(buildPhotonUrl('main st', { bias: { lat: 45.6, lng: -122.6 }, limit: 6 }));
  assert.equal(u.origin + u.pathname, 'https://photon.komoot.io/api/');
  assert.equal(u.searchParams.get('q'), 'main st');
  assert.equal(u.searchParams.get('lat'), '45.6');
  assert.equal(u.searchParams.get('lon'), '-122.6');
  assert.ok(+u.searchParams.get('limit') >= 6);
  assert.equal(new URL(buildPhotonUrl('x')).searchParams.get('lat'), null);
});

test('buildNominatimUrl uses jsonv2 and limit=1', () => {
  const u = new URL(buildNominatimUrl('Vancouver WA'));
  assert.equal(u.searchParams.get('format'), 'jsonv2');
  assert.equal(u.searchParams.get('limit'), '1');
  assert.equal(u.searchParams.get('q'), 'Vancouver WA');
});

// ---------- autocomplete / geocode ----------

const photonFeature = (props, lng, lat) => ({ type: 'Feature', properties: props, geometry: { type: 'Point', coordinates: [lng, lat] } });

test('autocomplete(photon) maps, dedupes and limits results', async () => {
  const p = { housenumber: '1300', street: 'Franklin Street', city: 'Vancouver', state: 'Washington', postcode: '98666', countrycode: 'US', osm_type: 'W', osm_id: 1 };
  mockFetch(() => ({ body: { features: [
    photonFeature(p, -122.678, 45.631),
    photonFeature({ ...p, osm_id: 2 }, -122.678, 45.631), // duplicate label
    photonFeature({ name: 'Esther Short Park', city: 'Vancouver', state: 'Washington', countrycode: 'US' }, -122.675, 45.626),
    photonFeature({ name: 'Third', city: 'Vancouver', state: 'Washington', countrycode: 'US' }, -122.6, 45.6),
  ] } }));
  const r = await autocomplete('1300 franklin', { bias: A, limit: 2 });
  assert.equal(r.length, 2);
  assert.deepEqual(r[0], { label: '1300 Franklin Street, Vancouver, WA 98666', lat: 45.631, lng: -122.678, placeId: 'W1', source: 'photon' });
  assert.equal(r[1].label, 'Esther Short Park, Vancouver, WA');
  assert.match(calls[0].url, /lat=45\.6265/);
});

test('autocomplete ignores very short queries without fetching', async () => {
  mockFetch(() => { throw new Error('should not fetch'); });
  assert.deepEqual(await autocomplete(' a '), []);
  assert.equal(calls.length, 0);
});

test('autocomplete refuses nominatim and unknown providers', async () => {
  await assert.rejects(autocomplete('main st', { provider: 'nominatim' }), /policy/);
  await assert.rejects(autocomplete('main st', { provider: 'bogus' }), /Unknown/);
});

test('geocode(nominatim) parses result and builds label', async () => {
  mockFetch(() => ({ body: [{ lat: '45.63', lon: '-122.67', name: 'City Hall', display_name: 'long',
    address: { house_number: '415', road: 'West 6th Street', city: 'Vancouver', state: 'Washington', postcode: '98660', country_code: 'us' } }] }));
  const r = await geocode('Vancouver City Hall', { provider: 'nominatim' });
  assert.deepEqual(r, { label: 'City Hall, 415 West 6th Street, Vancouver, WA 98660', lat: 45.63, lng: -122.67, source: 'nominatim' });
  assert.match(calls[0].url, /^https:\/\/nominatim\.openstreetmap\.org\/search\?format=jsonv2&limit=1/);
});

test('geocode returns null when nothing found', async () => {
  mockFetch(() => ({ body: [] }));
  assert.equal(await geocode('zzzz', { provider: 'nominatim' }), null);
  mockFetch(() => ({ body: { features: [] } }));
  assert.equal(await geocode('zzzz'), null);
});

test('Google functions fail clearly when Google is not loaded', async () => {
  await assert.rejects(autocomplete('main st', { provider: 'google' }), /loadGoogle/);
  await assert.rejects(getMatrix([A, B], { provider: 'google' }), /loadGoogle/);
});

// ---------- error handling ----------

test('HTTP errors throw with provider name, status and message', async () => {
  mockFetch(() => ({ status: 429, body: { message: 'Too Many Requests' } }));
  await assert.rejects(autocomplete('main st'), /Photon: HTTP 429 Too Many Requests/);
  mockFetch(() => ({ status: 500, body: 'boom' }));
  await assert.rejects(getMatrix([A, B]), /OSRM: HTTP 500 boom/);
  mockFetch(() => ({ status: 400, body: { error: 'No suitable edges', error_code: 171 } }));
  await assert.rejects(getMatrix([A, B], { provider: 'valhalla' }), /Valhalla: HTTP 400 No suitable edges/);
});

test('OSRM non-Ok code throws', async () => {
  mockFetch(() => ({ body: { code: 'InvalidQuery', message: 'Query string malformed' } }));
  await assert.rejects(getMatrix([A, B]), /OSRM: InvalidQuery/);
});

test('network failure becomes a clear Error', async () => {
  globalThis.fetch = async () => { throw new TypeError('fetch failed'); };
  await assert.rejects(geocode('x', { provider: 'nominatim' }), /Nominatim: network error \(fetch failed\)/);
});

test('AbortSignal aborts requests', async () => {
  mockFetch(() => ({ body: { features: [] } }));
  const ac = new AbortController(); ac.abort();
  await assert.rejects(autocomplete('main st', { signal: ac.signal }), { name: 'AbortError' });
  await assert.rejects(getMatrix([A, B], { signal: ac.signal }), { name: 'AbortError' });
  await assert.rejects(getRouteLine([A, B], { signal: ac.signal }), { name: 'AbortError' });
});

// ---------- matrix ----------

test('getMatrix(osrm) builds lng,lat URL and returns matrices', async () => {
  mockFetch(() => ({ body: { code: 'Ok', durations: [[0, 100], [110, null]], distances: [[0, 900], [950, null]] } }));
  const m = await getMatrix([A, B]);
  assert.equal(calls[0].url,
    'https://router.project-osrm.org/table/v1/driving/-122.675000,45.626500;-122.662700,45.625200?annotations=duration,distance');
  assert.deepEqual(m.durations, [[0, 100], [110, null]]);
  assert.deepEqual(m.distances, [[0, 900], [950, null]]);
  assert.equal(m.provider, 'osrm');
  assert.equal(typeof m.ms, 'number');
});

test('getMatrix(valhalla) POSTs sources/targets and converts km to meters', async () => {
  mockFetch((url, opts) => {
    const body = JSON.parse(opts.body);
    assert.equal(url, 'https://valhalla1.openstreetmap.de/sources_to_targets');
    assert.equal(opts.method, 'POST');
    assert.equal(body.costing, 'auto');
    assert.deepEqual(body.sources[0], { lat: A.lat, lon: A.lng });
    return { body: { units: 'kilometers', sources_to_targets: [
      [{ from_index: 0, to_index: 0, time: 0, distance: 0 }, { from_index: 0, to_index: 1, time: 311, distance: 2.488 }],
      [{ from_index: 1, to_index: 0, time: 508, distance: 5.082 }, { from_index: 1, to_index: 1, time: 0, distance: 0 }],
    ] } };
  });
  const m = await getMatrix([A, B], { provider: 'valhalla' });
  assert.deepEqual(m.durations, [[0, 311], [508, 0]]);
  assert.equal(m.distances[0][1], 2488);
  assert.equal(m.distances[1][0], 5082);
});

test('parseValhallaMatrix handles nulls, miles, flat and compact formats', () => {
  const m = parseValhallaMatrix({ units: 'miles', sources_to_targets: [
    { from_index: 0, to_index: 1, time: null, distance: null },
    { from_index: 1, to_index: 0, time: 60, distance: 1 },
  ] }, 2);
  assert.equal(m.durations[0][1], null);
  assert.equal(m.distances[0][1], null);
  assert.equal(m.distances[1][0], 1609.344);
  const c = parseValhallaMatrix({ sources_to_targets: { durations: [[0, 5], [6, 0]], distances: [[0, 0.5], [0.6, 0]] } }, 2);
  assert.deepEqual(c.durations, [[0, 5], [6, 0]]);
  assert.deepEqual(c.distances, [[0, 500], [600, 0]]);
  assert.throws(() => parseValhallaMatrix({}, 2), /unexpected/);
});

test('getMatrix(straight) uses haversine x1.3 at 30 km/h, no network', async () => {
  mockFetch(() => { throw new Error('should not fetch'); });
  const m = await getMatrix([A, B, C], { provider: 'straight' });
  assert.equal(calls.length, 0);
  const d = haversineMeters(A, C) * 1.3;
  assert.ok(Math.abs(m.distances[0][2] - d) < 1e-6);
  assert.ok(Math.abs(m.durations[0][2] - d / (30000 / 3600)) < 1e-6);
  assert.equal(m.distances[1][1], 0);
  assert.equal(m.distances[0][1], m.distances[1][0]);
});

test('haversine is sane (1 degree latitude ~111 km)', () => {
  const d = haversineMeters({ lat: 45, lng: -122 }, { lat: 46, lng: -122 });
  assert.ok(Math.abs(d - 111195) < 200, String(d));
});

test('getMatrix validates points and handles 0/1 points', async () => {
  await assert.rejects(getMatrix([{ lat: 'x' }]), /point 0/);
  assert.deepEqual((await getMatrix([])).durations, []);
  assert.deepEqual((await getMatrix([A])).durations, [[0]]);
  await assert.rejects(getMatrix([A, B], { provider: 'nope' }), /Unknown matrix provider/);
});

// ---------- route line ----------

test('getRouteLine(osrm) returns [lat,lng] geometry', async () => {
  mockFetch(() => ({ body: { code: 'Ok', routes: [{ geometry: { coordinates: [[-122.675, 45.6265], [-122.67, 45.626], [-122.6627, 45.6252]] } }] } }));
  const line = await getRouteLine([A, B]);
  assert.match(calls[0].url, /\/route\/v1\/driving\/.*overview=full&geometries=geojson/);
  assert.deepEqual(line, [[45.6265, -122.675], [45.626, -122.67], [45.6252, -122.6627]]);
});

test('getRouteLine falls back to straight segments on error', async () => {
  const warn = console.warn; console.warn = () => {};
  try {
    mockFetch(() => ({ status: 503, body: 'down' }));
    assert.deepEqual(await getRouteLine([A, B, C]), [[A.lat, A.lng], [B.lat, B.lng], [C.lat, C.lng]]);
  } finally { console.warn = warn; }
});

test('decodePolyline decodes encoded polylines', () => {
  // Google's example polyline at precision 5: (38.5,-120.2),(40.7,-120.95),(43.252,-126.453)
  assert.deepEqual(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@', 5), [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]);
});

test('PROVIDERS metadata is well formed', () => {
  for (const p of PROVIDERS) {
    assert.ok(p.id && p.name && p.note);
    assert.equal(typeof p.needsKey, 'boolean');
    assert.equal(typeof p.traffic, 'boolean');
  }
  assert.ok(PROVIDERS.some((p) => p.kind === 'matrix' && p.id === 'osrm'));
  assert.ok(PROVIDERS.some((p) => p.kind === 'autocomplete' && p.id === 'photon'));
});

// ---------- chunked matrices ----------

// Point i sits at lat 45 + i/1000, so a mock can recover the global index.
const grid = (n) => Array.from({ length: n }, (_, i) => ({ lat: 45 + i / 1000, lng: -122.6 }));
const idxOfLat = (lat) => Math.round((lat - 45) * 1000);

test('getMatrix(valhalla) chunks into <=100-cell blocks and assembles the full matrix', async () => {
  const n = 23;
  mockFetch((url, opts) => {
    const { sources, targets } = JSON.parse(opts.body);
    assert.ok(sources.length * targets.length <= 100, `block too big: ${sources.length}x${targets.length}`);
    const stt = sources.map((s, si) => targets.map((t, ti) => {
      const i = idxOfLat(s.lat), j = idxOfLat(t.lat);
      return { from_index: si, to_index: ti, time: i === 5 && j === 7 ? null : i * 100 + j, distance: (i * 100 + j) / 1000 };
    }));
    return { body: { units: 'kilometers', sources_to_targets: stt } };
  });
  const m = await getMatrix(grid(n), { provider: 'valhalla', chunkSpacingMs: 0 });
  assert.equal(calls.length, 9); // ceil(23/10)^2
  assert.equal(m.durations.length, n);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    if (i === 5 && j === 7) { assert.equal(m.durations[i][j], null); continue; }
    assert.equal(m.durations[i][j], i * 100 + j, `duration ${i},${j}`);
    assert.ok(Math.abs(m.distances[i][j] - (i * 100 + j)) < 1e-9, `distance ${i},${j}`);
  }
});

test('getMatrix(valhalla) with <=10 points sends one request', async () => {
  mockFetch((url, opts) => {
    const { sources, targets } = JSON.parse(opts.body);
    return { body: { sources_to_targets: sources.map((s, i) => targets.map((t, j) => ({ from_index: i, to_index: j, time: 1, distance: 1 }))) } };
  });
  await getMatrix(grid(10), { provider: 'valhalla', chunkSpacingMs: 0 });
  assert.equal(calls.length, 1);
});

test('chunked requests are spaced out and abortable during the wait', async () => {
  mockFetch((url, opts) => {
    const { sources, targets } = JSON.parse(opts.body);
    return { body: { sources_to_targets: sources.map((s, i) => targets.map((t, j) => ({ from_index: i, to_index: j, time: 1, distance: 1 }))) } };
  });
  const t0 = Date.now();
  await getMatrix(grid(11), { provider: 'valhalla', chunkSpacingMs: 50 }); // 4 blocks, 3 waits
  assert.ok(Date.now() - t0 >= 140, `elapsed ${Date.now() - t0}`);
  const ac = new AbortController();
  const p = getMatrix(grid(11), { provider: 'valhalla', chunkSpacingMs: 10000, signal: ac.signal });
  setTimeout(() => ac.abort(), 20);
  await assert.rejects(p, { name: 'AbortError' });
});

test('getMatrix(osrm) chunks over 100 points using sources/destinations', async () => {
  const n = 130;
  const pts = grid(n);
  mockFetch((url) => {
    const u = new URL(url);
    const coords = u.pathname.split('/').pop().split(';').map((c) => +c.split(',')[1]);
    assert.ok(coords.length <= 100, `too many coords: ${coords.length}`);
    const src = u.searchParams.get('sources').split(';').map(Number);
    const dst = u.searchParams.get('destinations').split(';').map(Number);
    const cell = (si, di) => idxOfLat(coords[si]) * 1000 + idxOfLat(coords[di]);
    return { body: { code: 'Ok',
      durations: src.map((s) => dst.map((d) => cell(s, d))),
      distances: src.map((s) => dst.map((d) => cell(s, d) * 2)) } };
  });
  const m = await getMatrix(pts, { provider: 'osrm', chunkSpacingMs: 0 });
  assert.equal(calls.length, 9); // ceil(130/50)^2
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    assert.equal(m.durations[i][j], i * 1000 + j);
    assert.equal(m.distances[i][j], (i * 1000 + j) * 2);
  }
});

test('getMatrix(osrm) with 100 points sends one plain request', async () => {
  mockFetch(() => ({ body: { code: 'Ok', durations: [], distances: [] } }));
  await getMatrix(grid(100), { provider: 'osrm' });
  assert.equal(calls.length, 1);
  assert.ok(!calls[0].url.includes('sources='));
});

// ---------- exact house lookup ----------

const house = (num, street, city, zip, lat = 45.4) => photonFeature({ housenumber: num, street, city, state: 'Oregon', countrycode: 'US', postcode: zip }, -122.6, lat);

test('matchStreet compares direction, name and suffix', () => {
  assert.deepEqual(matchStreet(parseHouse('3611 SE Concord Rd, Portland').rest, 'Southeast Concord Road'), ['portland']);
  assert.equal(matchStreet(parseHouse('3611 NE Concord Rd').rest, 'Southeast Concord Road'), null);
  assert.equal(matchStreet(parseHouse('3611 SE Concord Ct').rest, 'Southeast Concord Road'), null);
  assert.equal(matchStreet(parseHouse('3611 SE Concord Rd').rest, 'Southeast Hager Lane'), null);
  assert.deepEqual(matchStreet(parseHouse('3611 se conc').rest, 'Southeast Concord Road', true), []);
});

test('"Mt" in a street name is read as "Mount"', () => {
  const h = parseHouse('12345 SE Mt Tabor Blvd, Testville, OR 97000');
  assert.equal(h.text, '12345 SE Mount Tabor Blvd, Testville, OR 97000');
  assert.deepEqual(matchStreet(h.rest, 'Southeast Mount Tabor Boulevard'), ['testville', 'or', '97000']);
});

test('findHouse never swaps in a neighbor: falls through to the Census', async () => {
  mockFetch((url) => (/photon/.test(url)
    ? { body: { features: [house('3811', 'Southeast Concord Road', 'Portland', '97267')] } }
    : { body: { result: { addressMatches: [{ matchedAddress: '3611 SE CONCORD RD, PORTLAND, OR, 97267', coordinates: { x: -122.62, y: 45.41 } }] } } }));
  assert.deepEqual(await findHouse('3611 SE Concord Rd Apt 4, Portland, OR 97267'), { label: '3611 SE Concord Rd, Apt 4, Portland, OR 97267', lat: 45.41, lng: -122.62, source: 'census' });
});

test('findHouse marks a street-only answer as approximate', async () => {
  mockFetch((url) => (/photon/.test(url) ? { body: { features: [house('', 'Southeast Concord Road', 'Portland', '97267')] } }
    : /census/.test(url) ? { body: { result: { addressMatches: [] } } } : { body: [] }));
  const r = await findHouse('99999 SE Concord Rd');
  assert.equal(r.approx, true);
  assert.equal(r.label, '99999 SE Concord Rd, Portland, OR 97267');
});

test('findHouse respects the typed city', async () => {
  mockFetch((url) => (/photon/.test(url) ? { body: { features: [house('415', 'West 6th Street', 'Medford', '97501'), house('415', 'West 6th Street', 'Portland', '97209', 45.6)] } } : { body: [] }));
  assert.equal((await findHouse('415 W 6th St, Portland OR')).lat, 45.6);
});

test('suggestHouses keeps the typed number and drops other houses', async () => {
  mockFetch(() => ({ body: { features: [house('3611', 'Southeast Hager Lane', 'Portland', '97267'), house('3811', 'Southeast Concord Road', 'Portland', '97267')] } }));
  assert.deepEqual((await suggestHouses('3611 se concord')).map((x) => x.label), ['3611 SE Concord Rd, Portland, OR']);
});
