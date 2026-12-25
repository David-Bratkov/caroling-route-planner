// geo.js: map-provider module for the caroling route planner.
// Plain ES module, no dependencies. Runs in the browser; the non-Google
// parts also run in Node 22+ (global fetch) for tests.

export const PROVIDERS = [
  { id: 'photon', name: 'Photon (OSM)', kind: 'autocomplete', needsKey: false, traffic: false,
    note: 'Free OSM search-as-you-type by Komoot. Fair use, no key.' },
  { id: 'google', name: 'Google Places', kind: 'autocomplete', needsKey: true, traffic: false,
    note: 'Places API (New) autocomplete with session tokens. Needs a Maps JS API key with Places API (New) enabled.' },
  { id: 'nominatim', name: 'Nominatim (OSM)', kind: 'geocode', needsKey: false, traffic: false,
    note: 'Single on-demand geocodes only (max 1 req/sec). Never use per keystroke.' },
  { id: 'osrm', name: 'OSRM demo', kind: 'matrix', needsKey: false, traffic: false,
    note: 'Free public OSRM demo server. Up to ~100 points, no traffic.' },
  { id: 'valhalla', name: 'Valhalla (FOSSGIS)', kind: 'matrix', needsKey: false, traffic: false,
    note: 'Free public Valhalla server. No traffic.' },
  { id: 'google', name: 'Google Routes', kind: 'matrix', needsKey: true, traffic: true,
    note: 'Traffic-aware travel times for a departure time. Needs Routes API (or legacy Distance Matrix) enabled. Billed per element.' },
  { id: 'straight', name: 'Straight line', kind: 'matrix', needsKey: false, traffic: false,
    note: 'Offline estimate: straight-line distance x1.3 at 30 km/h.' },
];

const PHOTON_URL = 'https://photon.komoot.io/api/';
const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
const OSRM_URL = 'https://router.project-osrm.org';
const VALHALLA_URL = 'https://valhalla1.openstreetmap.de';

const IS_NODE = typeof window === 'undefined' && typeof process !== 'undefined';

const US_STATES = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO',
  connecticut: 'CT', delaware: 'DE', 'district of columbia': 'DC', florida: 'FL', georgia: 'GA',
  hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY',
  louisiana: 'LA', maine: 'ME', maryland: 'MD', massachusetts: 'MA', michigan: 'MI', minnesota: 'MN',
  mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH',
  'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND',
  ohio: 'OH', oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA', 'rhode island': 'RI',
  'south carolina': 'SC', 'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT',
  virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY',
  'puerto rico': 'PR',
};

// ---------- helpers ----------

function abortError() {
  try { return new DOMException('The operation was aborted.', 'AbortError'); }
  catch { const e = new Error('The operation was aborted.'); e.name = 'AbortError'; return e; }
}

function throwIfAborted(signal) {
  if (signal && signal.aborted) throw (signal.reason instanceof Error ? signal.reason : abortError());
}

async function fetchJson(url, { label, signal, method = 'GET', body, headers = {} } = {}) {
  throwIfAborted(signal);
  const h = { Accept: 'application/json', ...headers };
  if (IS_NODE && !h['User-Agent']) h['User-Agent'] = 'caroling-route-planner/1.0 (geo.js)';
  let res;
  try {
    res = await fetch(url, { method, body, headers: h, signal });
  } catch (err) {
    if (err && err.name === 'AbortError') throw err;
    throw new Error(`${label}: network error (${err && err.message ? err.message : err})`);
  }
  const text = await res.text();
  if (!res.ok) {
    let detail = text;
    try { const j = JSON.parse(text); detail = j.message || j.error || j.error_message || text; } catch { /* not json */ }
    detail = String(detail || res.statusText || '').slice(0, 200);
    throw new Error(`${label}: HTTP ${res.status}${detail ? ' ' + detail : ''}`);
  }
  try { return JSON.parse(text); }
  catch { throw new Error(`${label}: invalid JSON response`); }
}

function ptLng(p) { return p.lng ?? p.lon; }

function normalizePoints(points) {
  if (!Array.isArray(points)) throw new Error('points must be an array of {lat,lng}');
  return points.map((p, i) => {
    const lat = Number(p.lat), lng = Number(ptLng(p));
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new Error(`point ${i} has no valid lat/lng`);
    return { lat, lng };
  });
}

function emptyMatrix(n) {
  return Array.from({ length: n }, () => Array(n).fill(null));
}

export function stateAbbr(state, countrycode) {
  if (!state) return '';
  if (countrycode && String(countrycode).toUpperCase() !== 'US') return state;
  return US_STATES[String(state).toLowerCase()] || state;
}

// Build a clean US-style label from Photon properties:
// "[Name, ]housenumber street, city, ST postcode"
export function photonLabel(p = {}) {
  const parts = [];
  const street = [p.housenumber, p.street].filter(Boolean).join(' ');
  const city = p.city || p.town || p.village || p.locality || p.district || p.county || '';
  const name = p.name && p.name !== p.street && p.name !== city && p.name !== street ? p.name : '';
  if (p.type === 'street' && !street && p.name) {
    parts.push(p.name);
  } else {
    if (name) parts.push(name);
    if (street) parts.push(street);
  }
  if (city) parts.push(city);
  const st = [stateAbbr(p.state, p.countrycode), p.postcode].filter(Boolean).join(' ');
  if (st) parts.push(st);
  if (p.countrycode && String(p.countrycode).toUpperCase() !== 'US' && p.country) parts.push(p.country);
  if (!parts.length && p.name) parts.push(p.name);
  return parts.join(', ');
}

export function dedupeResults(results) {
  const seen = new Set();
  const out = [];
  for (const r of results) {
    const key = r.label.toLowerCase().replace(/\s+/g, ' ').trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
}

export function buildPhotonUrl(query, { bias, limit = 6 } = {}) {
  const u = new URL(PHOTON_URL);
  u.searchParams.set('q', query);
  if (bias && Number.isFinite(+bias.lat) && Number.isFinite(+ptLng(bias))) {
    u.searchParams.set('lat', String(+bias.lat));
    u.searchParams.set('lon', String(+ptLng(bias)));
  }
  // ask for a few extra so dedupe still leaves `limit` results
  u.searchParams.set('limit', String(Math.min(limit + 4, 20)));
  u.searchParams.set('lang', 'en');
  return u.toString();
}

export function buildNominatimUrl(text) {
  const u = new URL(NOMINATIM_URL);
  u.searchParams.set('format', 'jsonv2');
  u.searchParams.set('limit', '1');
  u.searchParams.set('addressdetails', '1');
  u.searchParams.set('q', text);
  return u.toString();
}

export function coordString(points) {
  return points.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
}

export function haversineMeters(a, b) {
  const R = 6371008.8;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(ptLng(b) - ptLng(a));
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

// Decode a Valhalla polyline (precision 6) into [[lat,lng],...]
export function decodePolyline(str, precision = 6) {
  const factor = 10 ** precision;
  const out = [];
  let index = 0, lat = 0, lng = 0;
  while (index < str.length) {
    for (const which of [0, 1]) {
      let result = 0, shift = 0, b;
      do { b = str.charCodeAt(index++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === 0) lat += delta; else lng += delta;
    }
    out.push([lat / factor, lng / factor]);
  }
  return out;
}

// ---------- autocomplete / geocode ----------

async function photonSearch(query, { bias, signal, limit = 6 } = {}) {
  const data = await fetchJson(buildPhotonUrl(query, { bias, limit }), { label: 'Photon', signal });
  const results = (data.features || []).map((f) => ({
    label: photonLabel(f.properties),
    lat: f.geometry.coordinates[1],
    lng: f.geometry.coordinates[0],
    placeId: f.properties.osm_type && f.properties.osm_id ? `${f.properties.osm_type}${f.properties.osm_id}` : undefined,
    source: 'photon',
  }));
  return dedupeResults(results).slice(0, limit);
}

let googleSessionToken = null;

async function googleAutocomplete(query, { bias, signal, limit = 6 } = {}) {
  assertGoogle();
  const { AutocompleteSuggestion, AutocompleteSessionToken } = await google.maps.importLibrary('places');
  if (!googleSessionToken) googleSessionToken = new AutocompleteSessionToken();
  const req = { input: query, sessionToken: googleSessionToken, includedRegionCodes: ['us'] };
  if (bias) req.locationBias = { center: { lat: +bias.lat, lng: +ptLng(bias) }, radius: 30000 };
  const { suggestions } = await AutocompleteSuggestion.fetchAutocompleteSuggestions(req);
  throwIfAborted(signal);
  return (suggestions || [])
    .map((s) => s.placePrediction)
    .filter(Boolean)
    .slice(0, limit)
    .map((p) => ({
      label: p.text ? p.text.toString() : '',
      lat: null,
      lng: null,
      placeId: p.placeId,
      source: 'google',
      prediction: p,
    }));
}

// Resolve a Google prediction (or an autocomplete result carrying one) to lat/lng.
// Ends the current autocomplete session (next keystroke starts a new token).
export async function pickGooglePlace(prediction) {
  assertGoogle();
  const pred = prediction && prediction.prediction ? prediction.prediction : prediction;
  let place;
  if (pred && typeof pred.toPlace === 'function') {
    place = pred.toPlace();
  } else {
    const { Place } = await google.maps.importLibrary('places');
    place = new Place({ id: pred.placeId || pred.id });
  }
  await place.fetchFields({ fields: ['location', 'formattedAddress', 'displayName'] });
  googleSessionToken = null;
  const loc = place.location;
  const lat = typeof loc.lat === 'function' ? loc.lat() : loc.lat;
  const lng = typeof loc.lng === 'function' ? loc.lng() : loc.lng;
  const label = place.formattedAddress
    ? stripUSA(place.formattedAddress)
    : (pred.text ? pred.text.toString() : place.displayName || '');
  return { label, lat, lng, placeId: place.id, source: 'google' };
}

function stripUSA(s) { return String(s).replace(/,\s*(USA|United States)$/, ''); }

export async function autocomplete(query, { provider = 'photon', bias, signal, limit = 6 } = {}) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  if (provider === 'photon') return photonSearch(q, { bias, signal, limit });
  if (provider === 'google') return googleAutocomplete(q, { bias, signal, limit });
  if (provider === 'nominatim') throw new Error('Nominatim may not be used for autocomplete (usage policy); use geocode() instead');
  throw new Error(`Unknown autocomplete provider: ${provider}`);
}

function nominatimLabel(r) {
  const a = r.address || {};
  const street = [a.house_number, a.road].filter(Boolean).join(' ');
  const city = a.city || a.town || a.village || a.hamlet || a.suburb || a.county || '';
  const name = r.name && r.name !== a.road && r.name !== city ? r.name : '';
  const st = [stateAbbr(a.state, a.country_code), a.postcode].filter(Boolean).join(' ');
  const label = [name, street, city, st].filter(Boolean).join(', ');
  return label || r.display_name;
}

export async function geocode(text, { provider = 'photon', signal, bias } = {}) {
  const q = String(text || '').trim();
  if (!q) return null;
  if (provider === 'photon') {
    const [r] = await photonSearch(q, { bias, signal, limit: 1 });
    return r ? { label: r.label, lat: r.lat, lng: r.lng, source: 'photon' } : null;
  }
  if (provider === 'nominatim') {
    const data = await fetchJson(buildNominatimUrl(q), { label: 'Nominatim', signal });
    const r = Array.isArray(data) ? data[0] : null;
    return r ? { label: nominatimLabel(r), lat: +r.lat, lng: +r.lon, source: 'nominatim' } : null;
  }
  if (provider === 'google') {
    assertGoogle();
    const { Place } = await google.maps.importLibrary('places');
    const req = { textQuery: q, fields: ['location', 'formattedAddress', 'displayName'], maxResultCount: 1 };
    if (bias) req.locationBias = { lat: +bias.lat, lng: +ptLng(bias) };
    const { places } = await Place.searchByText(req);
    throwIfAborted(signal);
    const p = places && places[0];
    if (!p) return null;
    return { label: stripUSA(p.formattedAddress || p.displayName || q), lat: p.location.lat(), lng: p.location.lng(), source: 'google' };
  }
  throw new Error(`Unknown geocode provider: ${provider}`);
}

// ---------- Google loader ----------

let googlePromise = null;

function assertGoogle() {
  if (typeof google === 'undefined' || !google.maps || !google.maps.importLibrary) {
    throw new Error('Google Maps is not loaded; call loadGoogle(key) first');
  }
}

export function loadGoogle(key) {
  if (typeof window !== 'undefined' && window.google && window.google.maps && window.google.maps.importLibrary) {
    return Promise.resolve(window.google.maps);
  }
  if (googlePromise) return googlePromise;
  if (typeof document === 'undefined') return Promise.reject(new Error('loadGoogle needs a browser'));
  if (!key) return Promise.reject(new Error('Google Maps API key is required'));
  googlePromise = new Promise((resolve, reject) => {
    const cb = '__caroGeoGoogleReady';
    window[cb] = () => { delete window[cb]; resolve(window.google.maps); };
    const s = document.createElement('script');
    const params = new URLSearchParams({ key, loading: 'async', libraries: 'places,routes', v: 'weekly', callback: cb });
    s.src = `https://maps.googleapis.com/maps/api/js?${params}`;
    s.async = true;
    s.onerror = () => { googlePromise = null; s.remove(); reject(new Error('Failed to load Google Maps JS API (network or blocked)')); };
    // Google calls this on auth failure (bad key, API not enabled, referrer not allowed)
    window.gm_authFailure = () => reject(new Error('Google Maps auth failed: check the API key, enabled APIs and allowed referrers'));
    document.head.appendChild(s);
  });
  return googlePromise;
}

// ---------- matrix ----------

// Public servers allow ~1 request/sec; chunked matrices wait this long between requests.
export const CHUNK_SPACING_MS = 1100;
const OSRM_MAX_POINTS = 100; // demo server table limit (coordinates per request)
const VALHALLA_MAX_CELLS = 100; // public server: "Exceeded max locations: 100"

function sleep(ms, signal) {
  if (!ms) { throwIfAborted(signal); return Promise.resolve(); }
  return new Promise((resolve, reject) => {
    throwIfAborted(signal);
    const t = setTimeout(() => { signal && signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    function onAbort() { clearTimeout(t); reject(signal.reason instanceof Error ? signal.reason : abortError()); }
    signal && signal.addEventListener('abort', onAbort, { once: true });
  });
}

// Run fetchBlock(srcRange, dstRange) for every block and write results into
// full n x n matrices. Blocks run sequentially with `spacing` ms between them.
async function assembleBlocks(n, blockSize, spacing, signal, fetchBlock) {
  const durations = emptyMatrix(n), distances = emptyMatrix(n);
  let first = true;
  for (const [sa, sb] of chunks(n, blockSize)) for (const [ta, tb] of chunks(n, blockSize)) {
    if (!first) await sleep(spacing, signal);
    first = false;
    const m = await fetchBlock([sa, sb], [ta, tb]);
    for (let i = sa; i < sb; i++) for (let j = ta; j < tb; j++) {
      durations[i][j] = m.durations?.[i - sa]?.[j - ta] ?? null;
      distances[i][j] = m.distances?.[i - sa]?.[j - ta] ?? null;
    }
  }
  return { durations, distances };
}

async function osrmTable(coords, query, signal) {
  const url = `${OSRM_URL}/table/v1/driving/${coordString(coords)}?${query}annotations=duration,distance`;
  const data = await fetchJson(url, { label: 'OSRM', signal });
  if (data.code !== 'Ok') throw new Error(`OSRM: ${data.code} ${data.message || ''}`.trim());
  return { durations: data.durations, distances: data.distances };
}

async function osrmMatrix(pts, { signal, spacing = CHUNK_SPACING_MS }) {
  if (pts.length <= OSRM_MAX_POINTS) return osrmTable(pts, '', signal);
  // Blocks of 50 sources x 50 destinations: each request sends <= 100 coordinates.
  const half = OSRM_MAX_POINTS / 2;
  return assembleBlocks(pts.length, half, spacing, signal, ([sa, sb], [ta, tb]) => {
    const src = pts.slice(sa, sb), dst = pts.slice(ta, tb);
    const idx = (a, b) => Array.from({ length: b - a }, (_, k) => a + k).join(';');
    const q = `sources=${idx(0, src.length)}&destinations=${idx(src.length, src.length + dst.length)}&`;
    return osrmTable([...src, ...dst], q, signal);
  });
}

// Parse a Valhalla sources_to_targets response into rows x cols matrices
// (rows = sources, cols = targets; cols defaults to rows).
export function parseValhallaMatrix(data, rows, cols = rows) {
  const durations = Array.from({ length: rows }, () => Array(cols).fill(null));
  const distances = Array.from({ length: rows }, () => Array(cols).fill(null));
  const n = cols;
  const toMeters = data.units === 'miles' ? 1609.344 : 1000;
  const stt = data.sources_to_targets;
  if (stt && !Array.isArray(stt) && stt.durations) {
    // newer compact (verbose=false) format: {durations:[[s]], distances:[[km]]}
    for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
      const t = stt.durations?.[i]?.[j], d = stt.distances?.[i]?.[j];
      durations[i][j] = t == null ? null : t;
      distances[i][j] = d == null ? null : d * toMeters;
    }
    return { durations, distances };
  }
  if (!Array.isArray(stt)) throw new Error('Valhalla: unexpected response format');
  const cells = stt.flat();
  cells.forEach((c, k) => {
    const i = c.from_index ?? Math.floor(k / n);
    const j = c.to_index ?? k % n;
    durations[i][j] = c.time == null ? null : c.time;
    distances[i][j] = c.distance == null ? null : c.distance * toMeters;
  });
  return { durations, distances };
}

async function valhallaMatrix(pts, { signal, spacing = CHUNK_SPACING_MS }) {
  const locs = pts.map((p) => ({ lat: p.lat, lon: p.lng }));
  // sources x targets must stay <= 100 cells per request, so use 10x10 blocks.
  const block = Math.floor(Math.sqrt(VALHALLA_MAX_CELLS));
  return assembleBlocks(pts.length, block, spacing, signal, async ([sa, sb], [ta, tb]) => {
    const body = JSON.stringify({
      sources: locs.slice(sa, sb), targets: locs.slice(ta, tb), costing: 'auto', units: 'kilometers',
    });
    const data = await fetchJson(`${VALHALLA_URL}/sources_to_targets`, {
      label: 'Valhalla', signal, method: 'POST', body, headers: { 'Content-Type': 'application/json' },
    });
    return parseValhallaMatrix(data, sb - sa, tb - ta);
  });
}

export function straightMatrix(pts) {
  const n = pts.length;
  const durations = emptyMatrix(n), distances = emptyMatrix(n);
  const speed = 30000 / 3600; // 30 km/h in m/s
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const d = i === j ? 0 : haversineMeters(pts[i], pts[j]) * 1.3;
    distances[i][j] = d;
    durations[i][j] = d / speed;
  }
  return { durations, distances };
}

function chunks(n, size) {
  const out = [];
  for (let s = 0; s < n; s += size) out.push([s, Math.min(n, s + size)]);
  return out;
}

async function googleMatrix(pts, { departureTime, signal }) {
  assertGoogle();
  const n = pts.length;
  const durations = emptyMatrix(n), distances = emptyMatrix(n);
  const now = new Date();
  const dep = departureTime instanceof Date && departureTime > now ? departureTime : now;
  const routes = await google.maps.importLibrary('routes');
  const latLng = (p) => ({ lat: p.lat, lng: p.lng });

  if (routes.RouteMatrix && routes.RouteMatrix.computeRouteMatrix) {
    // Routes library: 25x25 = 625 elements max per request
    for (const [oa, ob] of chunks(n, 25)) for (const [da, db] of chunks(n, 25)) {
      throwIfAborted(signal);
      const { matrix } = await routes.RouteMatrix.computeRouteMatrix({
        origins: pts.slice(oa, ob).map(latLng),
        destinations: pts.slice(da, db).map(latLng),
        travelMode: 'DRIVING',
        routingPreference: 'TRAFFIC_AWARE',
        departureTime: dep,
        fields: ['durationMillis', 'distanceMeters', 'condition'],
      });
      (matrix.rows || []).forEach((row, ri) => (row.items || []).forEach((it, ci) => {
        const ok = !it.error && (it.condition == null || it.condition === 'ROUTE_EXISTS');
        const i = oa + ri, j = da + ci;
        if (i === j) { durations[i][j] = 0; distances[i][j] = 0; return; }
        if (!ok) return;
        durations[i][j] = it.durationMillis != null ? it.durationMillis / 1000 : null;
        distances[i][j] = it.distanceMeters ?? null;
      }));
    }
    return { durations, distances };
  }

  // Legacy DistanceMatrixService: 25 origins, 25 destinations, 100 elements per request
  const svc = new google.maps.DistanceMatrixService();
  for (const [oa, ob] of chunks(n, 10)) for (const [da, db] of chunks(n, 10)) {
    throwIfAborted(signal);
    const res = await svc.getDistanceMatrix({
      origins: pts.slice(oa, ob).map(latLng),
      destinations: pts.slice(da, db).map(latLng),
      travelMode: 'DRIVING',
      unitSystem: google.maps.UnitSystem ? google.maps.UnitSystem.METRIC : 0,
      drivingOptions: { departureTime: dep, trafficModel: 'bestguess' },
    });
    res.rows.forEach((row, ri) => row.elements.forEach((el, ci) => {
      const i = oa + ri, j = da + ci;
      if (i === j) { durations[i][j] = 0; distances[i][j] = 0; return; }
      if (el.status !== 'OK') return;
      durations[i][j] = (el.duration_in_traffic || el.duration).value;
      distances[i][j] = el.distance.value;
    }));
  }
  return { durations, distances };
}

// chunkSpacingMs: delay between chunked requests (default 1100; tests pass 0).
export async function getMatrix(points, { provider = 'osrm', departureTime, signal, chunkSpacingMs = CHUNK_SPACING_MS } = {}) {
  const pts = normalizePoints(points);
  const t0 = (typeof performance !== 'undefined' ? performance : Date).now();
  let m;
  if (pts.length === 0) m = { durations: [], distances: [] };
  else if (provider === 'straight') m = straightMatrix(pts);
  else if (pts.length === 1) m = { durations: [[0]], distances: [[0]] };
  else if (provider === 'osrm') m = await osrmMatrix(pts, { signal, spacing: chunkSpacingMs });
  else if (provider === 'valhalla') m = await valhallaMatrix(pts, { signal, spacing: chunkSpacingMs });
  else if (provider === 'google') m = await googleMatrix(pts, { departureTime, signal });
  else throw new Error(`Unknown matrix provider: ${provider}`);
  const ms = Math.round((typeof performance !== 'undefined' ? performance : Date).now() - t0);
  return { durations: m.durations, distances: m.distances, provider, ms };
}

// ---------- route line ----------

function straightLine(pts) { return pts.map((p) => [p.lat, p.lng]); }

export async function getRouteLine(orderedPoints, { provider = 'osrm', signal } = {}) {
  const pts = normalizePoints(orderedPoints);
  if (pts.length < 2 || provider === 'straight') return straightLine(pts);
  try {
    if (provider === 'valhalla') {
      const body = JSON.stringify({ locations: pts.map((p) => ({ lat: p.lat, lon: p.lng })), costing: 'auto' });
      const data = await fetchJson(`${VALHALLA_URL}/route`, {
        label: 'Valhalla route', signal, method: 'POST', body, headers: { 'Content-Type': 'application/json' },
      });
      const legs = data.trip && data.trip.legs;
      if (!legs || !legs.length) throw new Error('Valhalla route: no legs');
      return legs.flatMap((leg, i) => decodePolyline(leg.shape, 6).slice(i ? 1 : 0));
    }
    // osrm (also used for google/unknown, since only geometry is needed)
    const url = `${OSRM_URL}/route/v1/driving/${coordString(pts)}?overview=full&geometries=geojson`;
    const data = await fetchJson(url, { label: 'OSRM route', signal });
    if (data.code !== 'Ok' || !data.routes || !data.routes[0]) throw new Error(`OSRM route: ${data.code}`);
    return data.routes[0].geometry.coordinates.map(([lng, lat]) => [lat, lng]);
  } catch (err) {
    if (err && err.name === 'AbortError') throw err;
    if (typeof console !== 'undefined') console.warn(`getRouteLine fell back to straight segments: ${err.message}`);
    return straightLine(pts);
  }
}
