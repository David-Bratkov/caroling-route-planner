// Carol Route: standalone caroler group page (go.html).
//
// The route arrives in the link FRAGMENT (go.html#r=<payload>), so it never
// reaches any server. The payload holds only what the group needs to caravan:
// name, channel id, ordered stops (address, coordinates, public name, token,
// planned arrival, minutes per house) and the start time. It is versioned and
// compressed (deflate-raw + base64url), with a plain base64url JSON fallback.
//
// This module also exports the link codec for the organizer page (js/app.js).
// The page itself only boots when loaded by go.html (body[data-page="go"]); the run
// screen is js/run.js, the same one the organizer uses.
import { mountRun, runActive, tripDurations } from './run.js';
import { holdReload } from './reload.js';

// ================================================================== link codec

export const LINK_VERSION = 1;
const round5 = (n) => Math.round(Number(n) * 1e5) / 1e5;

function toB64url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(s) {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function pipeBytes(bytes, stream) {
  const buf = await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer();
  return new Uint8Array(buf);
}

const place = (p) => (p && Number.isFinite(p.lat) && Number.isFinite(p.lng) ? [String(p.label || ''), round5(p.lat), round5(p.lng)] : null);
const unplace = (a) => (Array.isArray(a) ? { label: String(a[0] || ''), lat: Number(a[1]), lng: Number(a[2]) } : null);

/**
 * route: { name, channelId, startTime (epoch ms), minutesPerHouse, roadTimes, endMode,
 *          start {label,lat,lng}, end {label,lat,lng}|null,
 *          stops: [{ label, lat, lng, publicName, token, arrive (epoch ms), minutes, legSec }] }
 * stops are in visiting order; legSec is the drive time from the previous point.
 * Returns the fragment value: "z<version>.<data>" (deflate-raw) or "j<version>.<data>" (plain).
 */
export async function encodeRouteLink(route) {
  const t = Math.round(Number(route.startTime) || Date.now());
  const compact = {
    v: LINK_VERSION,
    n: String(route.name || ''),
    c: String(route.channelId || ''),
    t,
    m: Number(route.minutesPerHouse) || 5,
    rt: route.roadTimes ? 1 : 0,
    em: route.endMode || 'none',
    a: place(route.start),
    e: place(route.end),
    s: (route.stops || []).map((s) => [
      String(s.label || ''), round5(s.lat), round5(s.lng), String(s.publicName || ''), String(s.token || ''),
      Number.isFinite(s.arrive) ? Math.round((s.arrive - t) / 60000) : null,
      Number(s.minutes) > 0 ? Number(s.minutes) : null,
      Number.isFinite(s.legSec) ? Math.round(s.legSec) : null,
    ]),
  };
  const bytes = new TextEncoder().encode(JSON.stringify(compact));
  if (typeof CompressionStream === 'function') {
    try { return `z${LINK_VERSION}.` + toB64url(await pipeBytes(bytes, new CompressionStream('deflate-raw'))); } catch { /* fall through */ }
  }
  return `j${LINK_VERSION}.` + toB64url(bytes);
}

/** Inverse of encodeRouteLink. Throws a friendly Error for a damaged or unsupported link. */
export async function decodeRouteLink(value) {
  const m = /^([zj])(\d+)\.([A-Za-z0-9_-]+)$/.exec(String(value || '').trim());
  if (!m) throw new Error('This link is incomplete. Ask the organizer to send the caroler group link again.');
  if (Number(m[2]) > LINK_VERSION) throw new Error('This link was made by a newer version of Carol Route. Reload the page, or ask the organizer for a new link.');
  let bytes;
  try { bytes = fromB64url(m[3]); } catch { throw new Error('This link is damaged. Copy the whole link again.'); }
  if (m[1] === 'z') {
    if (typeof DecompressionStream !== 'function') throw new Error('This browser is too old to open the link. Try Chrome or Safari.');
    try { bytes = await pipeBytes(bytes, new DecompressionStream('deflate-raw')); } catch { throw new Error('This link is damaged. Copy the whole link again.'); }
  }
  let c;
  try { c = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new Error('This link is damaged. Copy the whole link again.'); }
  if (!c || !Array.isArray(c.s) || !c.s.length || typeof c.c !== 'string') throw new Error('This link has no houses in it.');
  const t = Number(c.t) || Date.now();
  return {
    v: c.v,
    name: String(c.n || 'Caroling route'),
    channelId: c.c,
    startTime: t,
    minutesPerHouse: Number(c.m) || 5,
    roadTimes: !!c.rt,
    endMode: c.em || 'none',
    start: unplace(c.a),
    end: unplace(c.e),
    stops: c.s.map((a, i) => ({
      label: String(a[0] || ''), lat: Number(a[1]), lng: Number(a[2]),
      publicName: String(a[3] || '') || `House ${i + 1}`, token: String(a[4] || ''),
      arrive: Number.isFinite(a[5]) ? t + a[5] * 60000 : null,
      minutes: Number(a[6]) > 0 ? Number(a[6]) : null,
      legSec: Number.isFinite(a[7]) ? a[7] : null,
    })),
  };
}

/** Full group page URL for a route, relative to baseHref (the organizer page's location). */
export async function groupLinkUrl(route, baseHref) {
  const u = new URL('go.html', baseHref);
  u.search = '';
  u.hash = 'r=' + (await encodeRouteLink(route));
  return u.toString();
}

// ================================================================== page

const LAST_KEY = 'carolroute.go.last';

/** The run screen's trip for a decoded group link. */
export function tripFromLink(R) {
  return {
    name: R.name,
    channelId: R.channelId,
    roadTimes: R.roadTimes,
    start: R.start,
    startLegs: R.stops.map((s, i) => (i === 0 && Number.isFinite(s.legSec) ? s.legSec : null)),
    stops: R.stops.map((s) => ({
      token: s.token, publicName: s.publicName, label: s.label, lat: s.lat, lng: s.lng,
      serviceSec: 60 * (s.minutes || R.minutesPerHouse || 5), latest: null,
    })),
    durations: tripDurations(R.stops, R.stops.map((s, i) => (i ? s.legSec : null))),
  };
}

function showError(msg) {
  const root = document.getElementById('run');
  root.innerHTML = '';
  const h = document.createElement('h2');
  h.className = 'run-name';
  h.textContent = 'Could not open the route';
  const p = document.createElement('p');
  p.className = 'run-addr';
  p.textContent = msg;
  root.append(h, p);
}

async function boot() {
  window.addEventListener('hashchange', () => location.reload());
  let value = new URLSearchParams(location.hash.slice(1)).get('r');
  if (!value) {
    // Opened from the home screen without the fragment: reuse this phone's last group link.
    try { value = localStorage.getItem(LAST_KEY); } catch { value = null; }
    if (value) history.replaceState(null, '', '#r=' + value);
  }
  if (!value) { showError('This page needs the caroler group link from the organizer. Open the full link they sent.'); return; }
  let R;
  try { R = await decodeRouteLink(value); } catch (e) { showError(e.message); return; }
  try { localStorage.setItem(LAST_KEY, value); } catch { /* ignore */ }
  document.title = `${R.name}: Carol Route`;
  let asking = false; // the "Next house" question is open
  let run = null;
  holdReload(() => asking || runActive(R.channelId) || (run && run.unsent()));
  run = mountRun(document.getElementById('run'), { trip: tripFromLink(R), onStep: (s) => { asking = !!s; } });
}

if (typeof document !== 'undefined' && document.body && document.body.dataset.page === 'go') boot();
