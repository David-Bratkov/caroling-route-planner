// Live check against the free public providers. Polite: one request per
// provider, 1+ second apart.  Run: node test/geo-live.mjs
import { autocomplete, geocode, getMatrix, getRouteLine } from '../js/geo.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LANDMARKS = [
  { name: 'Esther Short Park', lat: 45.6265, lng: -122.6750 },
  { name: 'Fort Vancouver', lat: 45.6252, lng: -122.6627 },
  { name: 'Vancouver Mall', lat: 45.6551, lng: -122.5839 },
  { name: 'Burnt Bridge Creek / Leverich Park', lat: 45.6528, lng: -122.6573 },
];

let failed = false;
async function step(label, fn) {
  try { await fn(); } catch (e) { failed = true; console.log(`  FAIL ${label}: ${e.message}`); }
  await sleep(1100);
}

const fmt = (m) => m.map((row) => row.map((v) => (v == null ? '   --' : String(Math.round(v)).padStart(5))).join(' ')).join('\n    ');

console.log('Photon autocomplete "esther short park":');
await step('photon', async () => {
  const r = await autocomplete('esther short park', { bias: LANDMARKS[0], limit: 3 });
  if (!r.length) throw new Error('no results');
  r.forEach((x) => console.log(`  ${x.label}  (${x.lat.toFixed(5)}, ${x.lng.toFixed(5)})`));
});

console.log('Nominatim geocode "Vancouver City Hall, Vancouver WA":');
await step('nominatim', async () => {
  const r = await geocode('Vancouver City Hall, Vancouver WA', { provider: 'nominatim' });
  if (!r) throw new Error('no result');
  console.log(`  ${r.label}  (${r.lat.toFixed(5)}, ${r.lng.toFixed(5)})`);
});

const mats = {};
for (const provider of ['osrm', 'valhalla']) {
  await step(provider, async () => {
    const m = await getMatrix(LANDMARKS, { provider });
    mats[provider] = m;
    console.log(`${provider} matrix (${m.ms} ms), minutes:\n    ${fmt(m.durations.map((r) => r.map((s) => (s == null ? null : s / 60))))}`);
  });
}
mats.straight = await getMatrix(LANDMARKS, { provider: 'straight' });

// 12 points = 144 cells, over the public Valhalla 100-cell limit: must chunk (4 requests).
const TWELVE = Array.from({ length: 12 }, (_, i) => ({
  lat: 45.62 + 0.004 * (i % 4) + 0.006 * Math.floor(i / 4),
  lng: -122.68 + 0.012 * (i % 4),
}));
await step('valhalla 12-point chunked', async () => {
  const v = await getMatrix(TWELVE, { provider: 'valhalla' });
  const o = await getMatrix(TWELVE, { provider: 'osrm' });
  let nulls = 0, maxDiff = 0;
  for (let i = 0; i < 12; i++) for (let j = 0; j < 12; j++) {
    if (v.durations[i][j] == null) { nulls++; continue; }
    maxDiff = Math.max(maxDiff, Math.abs(v.durations[i][j] - o.durations[i][j]));
  }
  if (v.durations.length !== 12 || v.durations.some((r) => r.length !== 12)) throw new Error('bad shape');
  if (nulls) throw new Error(`${nulls} null cells`);
  console.log(`Valhalla 12x12 chunked OK (${v.ms} ms, 4 requests), max diff vs OSRM ${(maxDiff / 60).toFixed(1)} min`);
});

await step('osrm route', async () => {
  const line = await getRouteLine(LANDMARKS, { provider: 'osrm' });
  if (line.length <= LANDMARKS.length) throw new Error('got straight fallback, not road geometry');
  console.log(`OSRM route line: ${line.length} points`);
});

console.log('\nComparison per pair (minutes / km):');
console.log('  pair'.padEnd(30), 'osrm'.padStart(14), 'valhalla'.padStart(14), 'straight'.padStart(14));
const cell = (m, i, j) => (m ? `${(m.durations[i][j] / 60).toFixed(1)} / ${(m.distances[i][j] / 1000).toFixed(1)}` : 'n/a');
for (let i = 0; i < LANDMARKS.length; i++) for (let j = 0; j < LANDMARKS.length; j++) {
  if (i === j) continue;
  const pair = `  ${i}->${j}`;
  console.log(pair.padEnd(30), cell(mats.osrm, i, j).padStart(14), cell(mats.valhalla, i, j).padStart(14), cell(mats.straight, i, j).padStart(14));
}
LANDMARKS.forEach((l, i) => console.log(`  ${i}: ${l.name}`));

if (failed) { console.log('\nLIVE CHECK FAILED'); process.exit(1); }
console.log('\nLIVE CHECK OK');
