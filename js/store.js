// localStorage persistence for Carol Route. Every access is wrapped in try/catch so
// private browsing or a full quota never breaks the app.

import { pacificToday } from './tz.js';

export const SCHEMA_VERSION = 2; // 2: a single route per device (one caroling session)

/** Every route starts here unless changed under More, Starting point. */
export const DEFAULT_START = Object.freeze({ name: 'Ebenezer Church', label: 'Ebenezer Church, 3511 SE Concord Rd, Portland, OR 97267', lat: 45.4088454, lng: -122.627944 });
const KEY = 'carolroute.state.v1';
const KEY_GOOGLE = 'carolroute.googleKey';

export function uid(prefix = 'id') {
  const a = new Uint8Array(6);
  (globalThis.crypto || {}).getRandomValues ? crypto.getRandomValues(a) : a.forEach((_, i) => { a[i] = Math.random() * 256; });
  return prefix + '_' + Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Today's date in Pacific time ("YYYY-MM-DD"). */
export const todayISO = () => pacificToday();

export function emptyState() {
  return { version: SCHEMA_VERSION, routes: [], activeRouteId: null, seenStarters: [] };
}

export function newRoute(fields = {}) {
  return {
    id: uid('r'),
    name: 'New route',
    start: { ...DEFAULT_START },
    endMode: 'none', // 'none' | 'round' | 'fixed'
    end: null,
    date: todayISO(),
    time: '18:00',
    minutesPerHouse: 5,
    provider: 'osrm',
    channelId: '',
    stops: [],
    result: null,
    matrix: null, // cached drive times for the current set of stops (see app.js ensureMatrix)
    track: null,
    ...fields,
  };
}

export function newStop(fields = {}) {
  return {
    id: uid('s'),
    label: '',
    lat: null,
    lng: null,
    publicName: '',
    earliest: '',
    latest: '',
    minutes: null,
    token: '',
    ...fields,
  };
}

/**
 * One caroling session = one route. Older saves held several routes: keep the active one
 * (or, if none is active, the one with the most stops) and drop the rest.
 */
export function singleRoute(routes, activeId) {
  if (!Array.isArray(routes) || !routes.length) return null;
  const active = routes.find((r) => r && r.id === activeId);
  if (active) return active;
  return routes.reduce((a, b) => ((b.stops || []).length > (a.stops || []).length ? b : a));
}

function migrate(data) {
  if (!data || typeof data !== 'object' || !Array.isArray(data.routes)) return emptyState();
  const ids = data.routes.map((r) => r && r.id).filter(Boolean);
  const keep = singleRoute(data.routes.filter((r) => r && typeof r === 'object'), data.activeRouteId);
  const routes = keep ? [{
    ...newRoute(),
    ...keep,
    start: keep.start && Number.isFinite(keep.start.lat) ? keep.start : { ...DEFAULT_START },
    result: null, // old multi-route cache; drive times now live in route.matrix
    stops: Array.isArray(keep.stops) ? keep.stops.map((s) => ({ ...newStop(), ...s })) : [],
  }] : [];
  // Starter routes already seen (merged or present in an old save) are never merged again.
  const seenStarters = Array.from(new Set([...(Array.isArray(data.seenStarters) ? data.seenStarters : []), ...ids.filter((id) => /^r-/.test(id) && !/^r_/.test(id))]));
  return { version: SCHEMA_VERSION, routes, activeRouteId: routes[0] ? routes[0].id : null, seenStarters };
}

export function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return emptyState();
    return migrate(JSON.parse(raw));
  } catch (e) {
    console.warn('Could not read saved routes', e);
    return emptyState();
  }
}

export function save(state) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...state, version: SCHEMA_VERSION }));
    return true;
  } catch (e) {
    console.warn('Could not save routes', e);
    return false;
  }
}

export function getGoogleKey() {
  try { return localStorage.getItem(KEY_GOOGLE) || ''; } catch { return ''; }
}

export function setGoogleKey(k) {
  try {
    if (k) localStorage.setItem(KEY_GOOGLE, k);
    else localStorage.removeItem(KEY_GOOGLE);
  } catch { /* ignore */ }
}

/** JSON text for backup. Never includes the Google key. */
export function exportJSON(state) {
  return JSON.stringify({ app: 'carol-route', version: SCHEMA_VERSION, exportedAt: new Date().toISOString(), routes: state.routes }, null, 2);
}

/** Parse exported JSON. Returns a new state, or throws with a friendly message. */
export function importJSON(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('That is not valid JSON.'); }
  if (!data || !Array.isArray(data.routes)) throw new Error('No routes found in that text.');
  return migrate({ routes: data.routes, activeRouteId: data.routes[0] && data.routes[0].id });
}

// Small per-device preferences (never exported): nav app, auto-arrive, leader flags.
const KEY_PREFS = 'carolroute.prefs';

export function getPrefs() {
  try { return JSON.parse(localStorage.getItem(KEY_PREFS)) || {}; } catch { return {}; }
}

export function setPref(name, value) {
  const p = getPrefs();
  p[name] = value;
  try { localStorage.setItem(KEY_PREFS, JSON.stringify(p)); } catch { /* ignore */ }
  return p;
}

/** Is this device the leader (the one that pressed Start) for this route? */
export function isLeader(routeId) {
  const l = getPrefs().leaderOf || {};
  return !!l[routeId];
}

export function setLeader(routeId, on) {
  const l = { ...(getPrefs().leaderOf || {}) };
  if (on) l[routeId] = true; else delete l[routeId];
  setPref('leaderOf', l);
}

/** One route as a shareable "group code" (JSON). Strips tracking state and the cached map line. */
export function groupCode(route) {
  const r = { ...route, track: null, matrix: null };
  if (r.result) r.result = { ...r.result, line: null };
  return JSON.stringify({ app: 'carol-route', version: SCHEMA_VERSION, group: true, routes: [r] });
}
