// Carol Route organizer page (index.html): PLAN (#admin), RUN (#run, js/run.js) and #compare.
// Every route starts at route.start (the church by default, store.DEFAULT_START; changed only
// under More) and may end at any house. The clock starts when someone presses Start.
// All times are Pacific (js/tz.js), whatever zone the phone is in.
// Optional elements are null-checked so the older design variants (variants/*) do not throw.
import { solveRoute, evaluateOrder, suggestInsertion, compareMatrices, haversineMatrix } from './optimize.js';
import { pacificTimeToMs, pacificToday } from './tz.js';
import { extractAddresses } from './extract.js';
import { autocomplete, suggestHouses, findHouse, pickGooglePlace, loadGoogle, getMatrix } from './geo.js';
import { newChannelId, newStopToken } from './live.js';
import * as store from './store.js';
import './intake.js';
import { SAMPLE_ROUTE } from './sample.js';
import { mountRun, runActive, loadProgress, startStamp } from './run.js';
import { holdReload } from './reload.js';
import { createSync, packState, versionDate } from './sync.js';
import { createRunShared } from './runshared.js';
import { call, fetchSignups, joinLink, leaderTransport, packLink, readAccess, saveAccess } from './access.js';
import { callBox, createPhonebook, showCalls } from './phonebook.js';
import { mergeSignups, sameHome } from './signups.js';
import { createInbox, homeText, keepDecisions, waitingText } from './signup-inbox.js';
import { createRouteMap } from './map.js';
import { canCarryOn, keepLastStop, movableSlots, moveBy, moveFirst, moveTo, orderFromList, pinKeepLast } from './order.js';
import { PRIVATE, SITE } from './config.js';
import { qrCode } from './qr.js';
import { $, $$, el, fmtTime, fmtMin, toast, copyText, openDialog, carolLink, toCaroling } from './ui.js';

const fmtMiles = (m) => (m == null || !Number.isFinite(m) ? 'n/a' : `${(m / 1609.344).toFixed(1)} mi`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const setVal = (sel, v) => { const n = $(sel); if (n && document.activeElement !== n) n.value = v; };
const setText = (sel, v) => { const n = $(sel); if (n) n.textContent = v; };
const on = (sel, ev, fn, opts) => { const n = typeof sel === 'string' ? $(sel) : sel; if (n) n.addEventListener(ev, fn, opts); return n; };

const PROVIDER_NAMES = { osrm: 'OSRM', valhalla: 'Valhalla', google: 'Google', straight: 'Straight line' };
const SOURCE_NAMES = { osrm: 'Standard road times (free)', valhalla: 'Alternate road times (free)', google: 'Google traffic times (your key)', straight: 'Straight-line estimate' };
const BEST_MIN_SEC = 120; // only suggest the best order when it saves 2+ minutes

// ================================================================== state

let state = store.load();
let googleKey = store.getGoogleKey();
let googleReady = null;
let sync = null; // the leader's copy on the server (js/sync.js); null when this phone is not the leader's

const VIEW = window.CAROL_VIEW || null; // David's host page is only looking (js/view-boot.js)
let activity = null; // debugging log (js/activity.js), leader's phone only, switched by David
let phonebook = null; // the families' numbers (js/phonebook.js), leader's phone only
let inbox = null; // church sign-ups in the list view (js/signup-inbox.js), leader's phone only

const activeRoute = () => state.routes.find((r) => r.id === state.activeRouteId) || null;

let notKept = false; // the last save on this phone failed
function persist() {
  if (state.routes.length > 1) {
    const keep = store.singleRoute(state.routes, state.activeRouteId);
    state.routes = [keep];
    state.activeRouteId = keep.id;
  }
  notKept = !store.save(state);
  if (notKept) toast('Could not save on this device (storage full or private mode).');
  if (sync) sync.changed();
  if (activity) activity.look();
}

function ensureIds(route) {
  if (!route.channelId) route.channelId = newChannelId();
  for (const s of route.stops) if (!s.token) s.token = newStopToken();
  return route;
}

function theRoute() {
  let r = activeRoute();
  if (!r) {
    r = ensureIds(store.newRoute({ name: 'Caroling' }));
    state.routes = [r];
    state.activeRouteId = r.id;
    persist();
  }
  return r;
}

const availableProviders = () => (googleKey ? ['osrm', 'valhalla', 'google', 'straight'] : ['osrm', 'valhalla', 'straight']);

async function ensureGoogle() {
  if (!googleKey) throw new Error('No Google key set');
  if (!googleReady) googleReady = loadGoogle(googleKey).catch((e) => { googleReady = null; throw e; });
  return googleReady;
}

const stopName = (s) => s.publicName || s.label.split(',')[0];
const subOf = (s) => (s.publicName ? s.label : s.label.split(', ').slice(1).join(', '));
const validStops = (route) => route.stops.filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lng));
const minuteNow = () => Math.ceil(Date.now() / 60000) * 60000;

/** Epoch ms for a Pacific HH:MM at or after `base` (today, or tomorrow if well before base). */
function timeAfter(hhmm, base) {
  if (!hhmm || !/^\d\d:\d\d/.test(hhmm)) return null;
  let t = pacificTimeToMs(hhmm, pacificToday(base));
  if (!Number.isFinite(t)) return null;
  if (t < base - 6 * 3600e3) t = pacificTimeToMs(hhmm, pacificToday(t + 30 * 3600e3));
  return t;
}

const startOf = (route) => (route.start && Number.isFinite(route.start.lat) ? route.start : { ...store.DEFAULT_START });
const isDefaultStart = (p) => p && Math.abs(p.lat - store.DEFAULT_START.lat) < 1e-5 && Math.abs(p.lng - store.DEFAULT_START.lng) < 1e-5;
const startName = (route) => { const p = startOf(route); return isDefaultStart(p) ? 'the church' : (p.name || p.label.split(',')[0]); };
/** Matrix points: the start, then the houses in their current order. */
const routePoints = (route) => [{ id: 'start', ...startOf(route) }, ...validStops(route)];

const serviceOf = (route, s) => 60 * (Number(s.minutes) > 0 ? Number(s.minutes) : Number(route.minutesPerHouse) || 5);

/** Solver problem: point 0 is the start, then the houses in their current order; leaving now. */
function buildProblem(route, startTime = minuteNow()) {
  const stops = validStops(route);
  const serviceSec = [0, ...stops.map((s) => serviceOf(route, s))];
  const windows = [null, ...stops.map((s) => {
    const e = timeAfter(s.earliest, startTime), l = timeAfter(s.latest, startTime);
    return e == null && l == null ? null : { earliest: e, latest: l };
  })];
  const kept = stops.findIndex((s) => s.keepLast);
  const end = kept >= 0 ? kept + 1 : null; // the kept house is the fixed end (point 0 is the start)
  const key = JSON.stringify([stops.map((s) => s.id), serviceSec, windows, startTime, end]);
  return { stops, serviceSec, windows, startTime, key, input: (m) => ({ durations: m.durations, distances: m.distances, start: 0, end, ignoreEndLeg: end != null, startTime, serviceSec, windows }) };
}

// ================================================================== drive times

const ptKey = (s) => `${s.id}@${Number(s.lat).toFixed(6)},${Number(s.lng).toFixed(6)}`;

/** Index of each current house in the cached matrix, or null if the cache does not cover them. */
function matrixIndex(route) {
  const m = route && route.matrix;
  if (!m || !Array.isArray(m.keys) || m.requested !== route.provider) return null;
  const at = new Map(m.keys.map((k, i) => [k, i]));
  const out = [];
  for (const s of routePoints(route)) {
    const i = at.get(ptKey(s));
    if (i == null) return null;
    out.push(i);
  }
  return out;
}

let matrixJob = null;
let planMemo = null;
let bestMemo = null;

async function ensureMatrix(route) {
  const pts = routePoints(route);
  if (pts.length < 2 || matrixIndex(route)) return true;
  const want = route.provider + '|' + pts.map(ptKey).join(';');
  if (matrixJob && matrixJob.want === want) return matrixJob.p;
  const requested = route.provider;
  const p = (async () => {
    let used = requested;
    let matrix;
    try {
      if (used === 'google') await ensureGoogle();
      matrix = await getMatrix(pts, { provider: used, departureTime: Date.now() });
    } catch (e) {
      console.warn('Drive times failed, using straight-line estimates:', e.message);
      matrix = haversineMatrix(pts);
      used = 'straight';
    }
    route.matrix = { requested, used, keys: pts.map(ptKey), durations: matrix.durations, distances: matrix.distances || null, at: Date.now() };
    planMemo = null;
    persist();
    return true;
  })().finally(() => { if (matrixJob && matrixJob.want === want) matrixJob = null; });
  matrixJob = { want, p };
  return p;
}

/** Durations/distances for [start, ...houses in current order] from the cache, or null. */
function currentMatrix(route) {
  const map = matrixIndex(route);
  if (!map) return null;
  const m = route.matrix;
  const sub = (M) => (M ? map.map((a) => map.map((b) => (M[a] ? M[a][b] : null))) : null);
  return { durations: sub(m.durations), distances: sub(m.distances), used: m.used };
}

/** Plan for the current order if the group started now. Null until drive times are in. */
function planFor(route) {
  const matrix = currentMatrix(route);
  if (!matrix || !validStops(route).length) return null;
  const problem = buildProblem(route);
  const key = problem.key + '|' + route.matrix.at;
  if (planMemo && planMemo.key === key) return planMemo;
  const input = problem.input(matrix);
  const plan = evaluateOrder(input, problem.serviceSec.map((_, i) => i));
  planMemo = { key, problem, input, matrix, plan, used: matrix.used };
  return planMemo;
}

function bestFor(pl) {
  if (bestMemo && bestMemo.key === pl.key) return bestMemo;
  const best = solveRoute(pl.input);
  bestMemo = { key: pl.key, best, ids: best.order.slice(1).map((i) => pl.problem.stops[i - 1].id) };
  return bestMemo;
}

const lateCount = (r) => r.timeline.filter((t) => t.late).length;
/** Timeline entry for house i (index in validStops) of a plan in current order. */
const arrivalOf = (pl, i) => pl.plan.timeline[i + 1] || null;

// ================================================================== the run (js/run.js)

let run = null;

function buildTrip(route) {
  ensureIds(route);
  const stops = validStops(route);
  const t0 = Date.now();
  const m = currentMatrix(route);
  const D = m ? m.durations : haversineMatrix(routePoints(route)).durations;
  const start = startOf(route);
  return {
    name: route.name,
    channelId: route.channelId,
    roadTimes: !!(m && m.used !== 'straight'),
    start: { label: start.label, lat: start.lat, lng: start.lng },
    startLegs: stops.map((_, i) => D[0][i + 1]),
    stops: stops.map((s) => ({ token: s.token, publicName: stopName(s), family: s.publicName || '', label: s.label, lat: s.lat, lng: s.lng, serviceSec: serviceOf(route, s), latest: timeAfter(s.latest, t0) })),
    durations: stops.map((_, i) => stops.map((__, j) => D[i + 1][j + 1])),
  };
}

/** The run started at `at`: the route's date and start time become that Pacific moment, and its times recompute. */
function stampRouteStart(route, at) {
  if (!route || !Number.isFinite(at)) return;
  const { date, time } = startStamp(at);
  if (route.date === date && route.time === time) return;
  route.date = date;
  route.time = time;
  planMemo = null;
  bestMemo = null;
  persist();
}

function ensureRun(route) {
  const root = $('#run');
  if (!root) return null;
  if (!run) {
    const a = readAccess();
    const secret = a && a.state === 'approved' ? a.secret : '';
    const shared = secret && !VIEW && route.channelId ? createRunShared({ secret, channelId: route.channelId, onEnded: () => accessEnded('removed', secret) }) : undefined;
    run = mountRun(root, {
      trip: buildTrip(route), viewOnly: !!VIEW, shared,
      phones: (tok) => { const r = activeRoute(); return phonesOf(r && r.stops.find((s) => s.token === tok)); },
      onPlan: () => { location.hash = '#admin'; },
      onStart: ({ at }) => stampRouteStart(activeRoute(), at),
      onChange: (prog) => {
        const r = activeRoute();
        const t = r && prog && prog.leader && prog.track;
        // A Start from the run helper's phone arrives as a fresh shared run: stamp this route too.
        if (t && t.phase === 'traveling' && !t.history.length && !Object.keys(t.status).length && !t.from && r.stops.length && t.cur === r.stops[0].token) stampRouteStart(r, t.since);
        renderAdmin();
        if (sync) sync.poke();
        if (activity) activity.look();
      },
    });
  }
  return run;
}

const isRunning = (route) => !!(route && route.channelId && runActive(route.channelId));

const phonesOf = (stop) => (phonebook && stop ? phonebook.of(stop, activeRoute().stops) : []);
/** The Call buttons in the houses' details, without touching what he is typing there. */
function paintCalls() {
  const route = activeRoute();
  if (route) $$('#stop-list li.stop').forEach((li) => showCalls($('.calls', li), phonesOf(route.stops.find((s) => s.id === li.dataset.id))));
}

/** After the houses or their order changed: keep a running trip in step. */
function syncRun(route) {
  if (run && route) run.update(buildTrip(route));
}

/** The Now tab: the run as it is, or Start. Better drive times are filled in when they arrive. */
function showNow(route) {
  if (run) syncRun(route); else ensureRun(route);
  if (VIEW || !validStops(route).length || matrixIndex(route) || bulkBusy) return;
  ensureMatrix(route).then(() => { if (route === activeRoute()) syncRun(route); }).catch(() => {});
}

// ================================================================== autocomplete

/**
 * Church directory lookup (self-hosted demo only: serve.py answers ../api/people). Results are
 * only shown in the list; nothing is stored except the house the user picks.
 */
async function searchPeople(q, signal) {
  if (!PRIVATE) return [];
  try {
    const r = await fetch(new URL('../api/people?q=' + encodeURIComponent(q), import.meta.url), { signal, cache: 'no-store' });
    if (!r.ok) return [];
    const data = await r.json();
    return (Array.isArray(data.results) ? data.results : []).filter((x) => x && x.address).slice(0, 5)
      .map((x) => ({ source: 'people', label: String(x.name || x.address), people: String(x.people || ''), address: String(x.address) }));
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    return [];
  }
}

/** opts.people: also show church directory matches first (the house address box). */
function attachAutocomplete(input, onPick, opts = {}) {
  const list = document.getElementById(input.getAttribute('aria-controls'));
  if (!list) return { pickFirst: async () => false, close() {}, cancel() {} };
  let timer = null, ctrl = null, items = [], active = -1, seq = 0;
  const close = () => {
    list.hidden = true;
    list.innerHTML = '';
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    items = [];
    active = -1;
  };
  const setActive = (i) => {
    active = i;
    $$('[role="option"]', list).forEach((li, j) => li.setAttribute('aria-selected', String(j === i)));
    if (i >= 0) { input.setAttribute('aria-activedescendant', list.children[i].id); list.children[i].scrollIntoView({ block: 'nearest' }); } else input.removeAttribute('aria-activedescendant');
  };
  const choose = async (it) => {
    if (!it) return false;
    close();
    clearTimeout(timer);
    input.value = it.label;
    try {
      if (it.source === 'people') {
        const place = await findHouse(it.address, { bias: biasPoint() });
        if (!place) throw new Error(`could not find ${it.address}`);
        await onPick({ label: place.label || it.address, lat: place.lat, lng: place.lng, publicName: it.label });
        return true;
      }
      let place = it;
      if (it.source === 'street') { // the map knows the street; look the house itself up
        if (!opts.people) { place = await findHouse(it.label, { bias: biasPoint() }); if (!place) throw new Error('not found'); } else { await addTyped(it.label); return true; }
      }
      if (it.source === 'google' && (it.lat == null || it.lng == null)) place = await pickGooglePlace(it);
      await onPick({ label: place.label || it.label, lat: place.lat, lng: place.lng });
    } catch (e) {
      toast('Could not look up that place: ' + e.message);
    }
    return true;
  };
  const render = () => {
    list.innerHTML = '';
    items.forEach((it, i) => {
      const li = it.source === 'people'
        ? el('li', { role: 'option', id: `${list.id}-${i}`, 'aria-selected': 'false', class: 'ac-person' },
          el('span', { class: 'ac-top' }, it.label, el('span', { class: 'ac-tag' }, 'Church list')),
          el('span', { class: 'ac-sub' }, [it.people, it.address].filter(Boolean).join(', ')))
        : el('li', { role: 'option', id: `${list.id}-${i}`, 'aria-selected': 'false' }, it.label);
      li.addEventListener('mousedown', (e) => { e.preventDefault(); choose(items[i]); });
      list.append(li);
    });
    if (googleKey && items.some((x) => x.source === 'google')) list.append(el('li', { class: 'ac-foot', 'aria-hidden': 'true' }, 'Powered by Google'));
    list.hidden = !items.length;
    input.setAttribute('aria-expanded', String(!!items.length));
    active = -1;
  };
  const search = async () => {
    const q = input.value.trim();
    if (/\n/.test(q)) { close(); return; }
    if (q.length < (opts.people ? 2 : 3)) { close(); return; }
    if (ctrl) ctrl.abort();
    ctrl = new AbortController();
    const mine = ++seq;
    const signal = ctrl.signal;
    let provider = 'photon';
    if (googleKey && q.length >= 3) { try { await ensureGoogle(); provider = 'google'; } catch { provider = 'photon'; } }
    try {
      const people = opts.people ? searchPeople(q, signal) : Promise.resolve([]);
      const addrs = q.length >= 3 ? (provider === 'google' ? autocomplete(q, { provider, bias: biasPoint(), signal }) : suggestHouses(q, { bias: biasPoint(), signal })).catch((e) => { if (e.name === 'AbortError') throw e; return []; }) : Promise.resolve([]);
      const [pp, aa] = await Promise.all([people, addrs]);
      if (mine !== seq || document.activeElement !== input) return;
      items = [...pp, ...aa];
      render();
    } catch (e) {
      if (e.name !== 'AbortError' && mine === seq) close();
    }
  };
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(search, 300); });
  input.addEventListener('keydown', (e) => {
    if (list.hidden || !items.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((active + 1) % items.length); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(active <= 0 ? items.length - 1 : active - 1); }
    else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); choose(items[active]); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); }
  });
  input.addEventListener('blur', () => setTimeout(close, 150));
  return { pickFirst: () => choose(items[0]), close, cancel: () => { clearTimeout(timer); seq++; close(); } };
}

/** Search near the starting point. */
function biasPoint() {
  const r = activeRoute();
  const s = r ? startOf(r) : store.DEFAULT_START;
  return { lat: s.lat, lng: s.lng };
}

// ================================================================== maps links

const MAPS_LINK = /^https?:\/\/(?:[a-z0-9-]+\.)*(?:google\.[a-z.]+|goo\.gl|maps\.app\.goo\.gl|apple\.com)\//i;
const SHORT_LINK = /^https?:\/\/(?:maps\.app\.goo\.gl|goo\.gl)\//i;

export function parseMapsUrl(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  const at = u.pathname.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
  for (const k of ['q', 'query', 'daddr', 'destination', 'address']) {
    const v = u.searchParams.get(k);
    if (!v) continue;
    const ll = v.match(/^\s*(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)\s*$/);
    if (ll) return { lat: +ll[1], lng: +ll[2] };
    return { text: v.replace(/\+/g, ' ') };
  }
  const ll = u.searchParams.get('ll');
  if (ll) { const m = ll.split(',').map(Number); if (m.length === 2 && m.every(Number.isFinite)) return { lat: m[0], lng: m[1] }; }
  const place = u.pathname.match(/\/place\/([^/]+)/);
  if (place) {
    const pin = u.pathname.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/); // the place itself, not where the map was scrolled to
    let text = place[1].replace(/\+/g, ' ');
    try { text = decodeURIComponent(text); } catch { /* as it is */ }
    return { text, ...(pin ? { pin: { lat: +pin[1], lng: +pin[2] } } : {}) };
  }
  if (at) return { lat: +at[1], lng: +at[2] };
  return null;
}

/** Where a short link points. The browser may not look by itself, so the server does it for the leader. */
async function openShortLink(url) {
  const a = readAccess();
  if (!sync || !a) {
    const r = await fetch(new URL('../api/resolve?u=' + encodeURIComponent(url), import.meta.url));
    return r.ok ? (await r.json()).url : null;
  }
  for (let hop = 0; hop < 3; hop++) {
    const d = await call({ a: 'link', secret: a.secret, url: url.replace(/^http:/i, 'https:') }, { signal: AbortSignal.timeout(15000) });
    if (!d.ok) return null;
    if (d.url) return d.url;
    url = d.next;
  }
  return null;
}

async function placeFromMapsLink(text, bias) {
  let url = text.trim();
  if (SHORT_LINK.test(url)) {
    url = await openShortLink(url).catch(() => null);
    if (!url) throw new Error('That short map link could not be opened. Open it yourself and paste the address here.');
  }
  const hit = parseMapsUrl(url);
  if (!hit) throw new Error('Could not read an address from that map link. Paste the address text instead.');
  if (hit.text) {
    let found = null;
    try { found = await findHouse(hit.text, { bias }); } catch (e) { if (!hit.pin) throw e; }
    if (found && (!found.approx || !hit.pin)) return found;
    if (!hit.pin) return null; // not on the map: without a point it would be on the list but never on the route
    if (/[a-z]{3}/i.test(hit.text)) return { label: hit.text, ...hit.pin, source: 'link' }; // a place Google knows by name
    Object.assign(hit, hit.pin);
  }
  return { label: `Pin at ${hit.lat.toFixed(5)}, ${hit.lng.toFixed(5)}`, lat: hit.lat, lng: hit.lng, source: 'link' };
}

async function lookupAny(text, bias) {
  if (MAPS_LINK.test(text.trim())) return placeFromMapsLink(text, bias);
  return findHouse(text, { bias });
}

// ================================================================== adding houses (auto-placed)

let stopAc = null;
let adding = false;
let bulkBusy = false;
let placing = 0; // single houses waiting for drive times

function pushStop(route, place, extra = {}) {
  const s = store.newStop({ label: place.label, lat: place.lat, lng: place.lng, token: newStopToken(), ...extra });
  if (s.keepLast) {
    for (const x of route.stops) delete x.keepLast; // only one house is kept last
    route.stops.push(s);
  } else {
    const kept = route.stops.findIndex((x) => x.keepLast);
    if (kept >= 0) route.stops.splice(kept, 0, s); // never after the house kept last
    else route.stops.push(s);
  }
  planMemo = null;
  return s;
}

/** The house on the list that is this same home, if any. Another apartment is another home.
 *  Same address may be on the list twice: one normal stop and one Keep last stop. Pass keepLast to look for that kind only. */
const onList = (route, place, keepLast = null) => route.stops.find((s) => sameHome(s, place) === 'same' && (keepLast == null || !!s.keepLast === !!keepLast)) || null;
/** A house on the list that may be this same home (an apartment left out, another ZIP): the leader decides. */
const maybeOn = (route, place) => route.stops.find((s) => sameHome(s, place) === 'maybe') || null;
const alreadyText = (s) => `${stopName(s)} is already on the list.`;

/** Church sign-ups the leader tapped Add on: [{ label, lat, lng, publicName, earliest, latest }]. Null while busy. */
async function addSignups(places) {
  const route = activeRoute();
  if (!route || bulkBusy) return null;
  bulkBusy = true;
  try {
    const added = [];
    for (const { publicName, earliest, latest, ...place } of places) if (!onList(route, place)) added.push(pushStop(route, place, { publicName, earliest, latest }));
    persist();
    renderStops();
    await placeMany(route, added);
    return { added };
  } finally { bulkBusy = false; }
}

/**
 * Move `stop` (already in route.stops) to its best spot. While a run is underway only spots
 * after the current house are used. Returns { prev, addedSec, atEnd } or null.
 */
function autoPlace(route, stop) {
  if (stop.keepLast) return null; // pushStop already put it at the very end
  const pl = planFor(route);
  if (!pl) return null;
  const stops = pl.problem.stops;
  const ni = stops.indexOf(stop) + 1; // matrix point index (0 is the start)
  if (ni < 1 || stops.length < 2) return null;
  const order = pl.problem.serviceSec.map((_, i) => i).filter((i) => i !== ni);
  let after;
  const t = runTrack(route);
  if (t) {
    const ci = order.findIndex((i) => i > 0 && stops[i - 1].token === t.cur);
    if (ci < 0) return null; // unknown current house: keep the new house at the end, never before the run
    after = ci;
  }
  const [best] = suggestInsertion(pl.input, order, ni, { after, limit: 1 });
  if (!best) return null;
  const others = route.stops.filter((s) => !stops.includes(s));
  route.stops = best.order.slice(1).map((i) => stops[i - 1]).concat(others);
  planMemo = null;
  const prevIdx = best.order[best.position - 1];
  return { prev: prevIdx ? stops[prevIdx - 1] : null, addedSec: best.addedSec, atEnd: best.position === best.order.length - 1 };
}

async function addStopFromPlace(place, anyway = false) {
  const route = activeRoute();
  if (!route || !place || !Number.isFinite(place.lat)) return;
  const twin = onList(route, place, !!place.keepLast);
  if (twin) { setText('#add-stop-error', alreadyText(twin)); return; }
  const near = !anyway && maybeOn(route, place), ask = $('#add-stop-error');
  if (near && ask) {
    ask.replaceChildren(`This may be ${stopName(near)}, ${near.label}, already on the list.`, el('button', { type: 'button', class: 'btn', onclick: () => { ask.textContent = ''; addStopFromPlace(place, true); } }, 'Add it anyway'));
    return;
  }
  const { publicName = '', earliest = '', latest = '' } = place;
  const s = pushStop(route, place, { publicName, earliest, latest });
  const input = $('#stop-address');
  setAddressBox('');
  setText('#add-stop-error', '');
  persist();
  renderAdmin();
  if (input) input.focus({ preventScroll: true });
  placing++;
  try { await ensureMatrix(route).catch(() => {}); } finally { placing--; }
  autoPlace(route, s);
  afterChange(route);
  toast(`Added ${stopName(s)}`, {
    action: 'Undo',
    ms: 5000,
    onAction: () => {
      const i = route.stops.indexOf(s);
      if (i < 0) return;
      route.stops.splice(i, 1);
      afterChange(route);
    },
  });
}

async function onAddSubmit(e) {
  e.preventDefault();
  if (adding) return;
  const err = $('#add-stop-error');
  const field = $('#stop-address');
  if (!field) return;
  if (err) err.textContent = '';
  const text = field.value.trim();
  if (!text) { if (err) err.textContent = 'Type an address first.'; field.focus(); return; }
  // A name picks the first church list match; a typed address is always looked up as typed.
  const list = $('#stop-address-list');
  if (!MAPS_LINK.test(text) && !/\d/.test(text) && list && !list.hidden && await stopAc.pickFirst()) return;
  const found = extractAddresses(text), one = found[0];
  if (found.length > 1 || (!one && /\n/.test(text))) { readBox(text); return; }
  // "Zimin- 12 Fake St": look up the address alone and keep the name.
  if (one && one.kind === 'address' && (one.name || !/^\d/.test(text) || /\n/.test(text) || one.time)) await addTyped(one.text, { publicName: one.name || '', ...one.time });
  else await addTyped(text);
}

/** Several addresses in the box: the check list of intake.js reads them. */
function readBox(text) {
  stopAc.cancel();
  document.dispatchEvent(new CustomEvent('carol:paste-text', { detail: text }));
}

let boxLength = 0;
/** The box grows with its text, so line breaks in a pasted message are kept and seen. */
function growBox() {
  const box = $('#stop-address');
  if (!box) return;
  boxLength = box.value.length;
  box.style.height = '';
  if (box.value && box.scrollHeight > box.clientHeight) box.style.height = `${box.scrollHeight + 2}px`;
}

export function setAddressBox(text) {
  const box = $('#stop-address');
  if (!box) return;
  box.value = text;
  growBox();
}

/**
 * Enter adds; a message put in at once (pasted, or inserted by the keyboard, which sends no paste
 * event) opens the check list when it has more than one address.
 */
function setupAddressBox(box) {
  let timer = null, bulk = false, bulkAt = 0;
  box.addEventListener('beforeinput', (e) => {
    if (e.inputType !== 'insertLineBreak' && e.inputType !== 'insertParagraph') return;
    if (Date.now() - bulkAt < 80) return; // a keyboard putting in a message line by line
    clearTimeout(timer);
    onAddSubmit(e);
  });
  box.addEventListener('input', () => {
    if (box.value.length - boxLength > 5) { bulk = true; bulkAt = Date.now(); }
    growBox();
    clearTimeout(timer);
    if (!bulk) return;
    timer = setTimeout(() => {
      bulk = false;
      if (!adding && extractAddresses(box.value).length > 1) readBox(box.value);
    }, 200);
  });
  box.form.addEventListener('submit', () => { clearTimeout(timer); bulk = false; });
}

/** Look up a typed address and add it. If only the street is known, offer to add it anyway. */
async function addTyped(text, extra = {}) {
  if (adding) return;
  const err = $('#add-stop-error');
  const btn = $('#add-stop-btn');
  adding = true;
  if (err) err.textContent = '';
  if (btn) { btn.setAttribute('aria-disabled', 'true'); btn.textContent = 'Adding'; }
  stopAc.cancel();
  let place = null;
  let why = '';
  try { place = await lookupAny(text, biasPoint()); } catch (ex) { why = ex.message; }
  adding = false;
  if (btn) { btn.removeAttribute('aria-disabled'); btn.textContent = 'Add'; }
  if (place) place = { ...place, ...extra };
  if (place && !place.approx) { await addStopFromPlace(place); return; }
  if (!err) return;
  if (!place) { err.textContent = why || 'Address not found. Check the number, street and city.'; return; }
  err.append('House number not found on this street. Is it right?', el('button', {
    type: 'button', class: 'btn', id: 'add-anyway', onclick: () => { err.textContent = ''; addStopFromPlace(place); },
  }, 'Add it anyway'));
}

/** Put several new houses at their best spots, one at a time (one drive-time fetch). */
async function placeMany(route, added) {
  await ensureMatrix(route).catch(() => {});
  for (const s of added) autoPlace(route, s);
  afterChange(route);
}

/**
 * Look up several houses from a pasted or uploaded list and set the route to the list's order (used by intake.js).
 * The order is not re-solved: the route keeps the list's order and the arrival times are computed for it.
 * houses: [{ address, name, latest, anyway }]. Returns { added, failed, already, ordered }, lists of those same
 * objects (already: on the list before, not added again). A house whose number is not on the map fails once, then goes in when sent again (anyway).
 * Once a run is underway the list's order only applies to the houses not yet visited.
 */
export async function addHouses(houses, onProgress = () => {}) {
  const route = activeRoute();
  const added = [], failed = [], already = [], stops = [], listed = [];
  if (!route || bulkBusy) return { added, failed: houses.slice(), already, ordered: false, busy: bulkBusy };
  bulkBusy = true;
  try {
    for (let i = 0; i < houses.length; i++) {
      const x = houses[i];
      onProgress(i, houses.length);
      const t0 = Date.now();
      let place = null;
      try { place = await lookupAny(x.address, biasPoint()); } catch { /* counted as not found */ }
      if (place && place.approx && !x.anyway) { x.anyway = x.address; place = null; }
      x.maybe = false;
      if (place && !x.anyway && !onList(route, place) && maybeOn(route, place)) { x.maybe = true; x.anyway = x.address; place = null; }
      const twin = place && onList(route, place, !!x.keepLast);
      if (twin) { already.push(x); if (!listed.includes(twin)) listed.push(twin); }
      else if (place) {
        const s = pushStop(route, place, { publicName: x.name || '', earliest: x.earliest || '', latest: x.latest || '', ...(x.keepLast ? { keepLast: true } : {}) });
        stops.push(s);
        listed.push(s);
        added.push(x);
        notKept = !store.save(state); // on this phone right away, in case it closes the page before the last one
        renderStops();
      } else failed.push(x);
      const wait = 1000 - (Date.now() - t0);
      if (i < houses.length - 1 && wait > 0) await sleep(wait); // one lookup per second
    }
    const before = route.stops.slice();
    route.stops = orderFromList(route.stops, listed, runTrack(route));
    const reordered = route.stops.some((s, i) => s !== before[i]);
    persist();
    if (stops.length) await ensureMatrix(route).catch(() => {});
    if (stops.length || reordered) afterChange(route);
    const ordered = listed.length > 0 && (stops.length > 0 || reordered);
    return { added, failed, already, ordered };
  } finally { bulkBusy = false; }
}

// ================================================================== plan screen

const GRIP = '<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><g fill="currentColor"><circle cx="7" cy="5" r="1.6"/><circle cx="13" cy="5" r="1.6"/><circle cx="7" cy="10" r="1.6"/><circle cx="13" cy="10" r="1.6"/><circle cx="7" cy="15" r="1.6"/><circle cx="13" cy="15" r="1.6"/></g></svg>';
let expandedId = null;

function renderAdmin() {
  const route = activeRoute();
  if (!route) return;
  setVal('#route-name', route.name);
  setVal('#route-mins', route.minutesPerHouse);
  setVal('#route-start', startOf(route).label);
  const resetStart = $('#reset-start');
  if (resetStart) resetStart.hidden = isDefaultStart(startOf(route));
  if (!availableProviders().includes(route.provider)) route.provider = 'osrm';
  const sel = $('#route-provider');
  if (sel) {
    sel.innerHTML = '';
    for (const p of availableProviders()) sel.append(el('option', { value: p, selected: p === route.provider }, SOURCE_NAMES[p]));
  }
  const endRun = $('#end-run');
  if (endRun) endRun.hidden = !runTrack(route);
  renderWho();
  renderStops();
  if (inbox) inbox.draw();
  refreshPlan();
  renderPicked();
  renderMap(route);
  if (validStops(route).length && !matrixIndex(route) && !bulkBusy) {
    ensureMatrix(route).then(() => { if (currentView() === 'admin') { refreshPlan(); renderPicked(); renderMap(activeRoute()); } }).catch(() => {});
  }
}

function renderStops() {
  const route = activeRoute();
  const list = $('#stop-list');
  if (!route || !list) return;
  list.innerHTML = '';
  const track = runTrack(route);
  const slots = movableSlots(route.stops, track), free = new Set(slots);
  const empty = $('#houses-empty');
  if (empty) empty.hidden = !!route.stops.length;
  route.stops.forEach((s, i) => {
    const open = expandedId === s.id;
    const nm = stopName(s);
    const handle = el('button', { type: 'button', class: 'handle', 'aria-label': `Reorder ${nm}. Drag, or use the up and down arrow keys.`, dataset: { act: 'handle' } });
    handle.innerHTML = GRIP;
    list.append(el('li', { class: `stop${open ? ' open' : ''}`, dataset: { id: s.id } },
      el('button', { type: 'button', class: 'swipe-del', tabindex: '-1', 'aria-hidden': 'true', 'aria-label': `Delete ${nm}`, dataset: { act: 'del' } }, 'Delete'),
      el('div', { class: 'swipe-wrap' },
      el('div', { class: 'stop-row' },
        el('button', { type: 'button', class: 'stop-main', 'aria-expanded': String(open), 'aria-controls': `sp-${s.id}`, dataset: { act: 'toggle' } },
          el('span', { class: 'stop-n' }, `${i + 1}`),
          el('span', { class: 'stop-text' },
            el('span', { class: 'stop-name' }, nm),
            el('span', { class: 'stop-sub' }, subOf(s)),
            el('span', { class: 'stop-sub stop-home' }, homeText(s.earliest, s.latest)),
          ),
          el('time', { class: 'stop-time' }),
        ),
        el('button', {
          type: 'button', class: `keep-last${s.keepLast ? ' on' : ''}`, 'aria-pressed': String(!!s.keepLast),
          'aria-label': `Keep ${nm} last`, dataset: { act: 'keepLast' },
        }, 'Keep last'),
        free.has(i) ? handle : null,
      ),
      el('div', { class: 'stop-panel', id: `sp-${s.id}`, hidden: !open },
        track && slots.indexOf(i) > 0 ? el('button', { type: 'button', class: 'btn go-next', dataset: { act: 'next' } }, 'Go here next') : null,
        el('div', { class: 'stop-fields' },
          fieldInline(`sn-${s.id}`, 'Family name', 'text', s.publicName, 'publicName', 'The Garcias'),
          fieldInline(`se-${s.id}`, 'Home from', 'time', s.earliest, 'earliest'),
          fieldInline(`sl-${s.id}`, 'Come before', 'time', s.latest, 'latest'),
        ),
        el('div', { class: 'stop-acts' },
          callBox(phonesOf(s)),
          el('button', { type: 'button', class: 'btn', dataset: { act: 'copy' } }, 'Copy address'),
          el('button', { type: 'button', class: 'btn btn-danger-ghost', 'aria-label': `Delete ${nm}`, dataset: { act: 'del' } }, 'Delete house'),
        ),
      ),
      ),
    ));
  });
}

function fieldInline(id, label, type, value, field, placeholder) {
  return el('div', { class: 'field field-small' },
    el('label', { for: id }, label),
    el('input', { id, type, value: value ?? '', placeholder, dataset: { field }, autocomplete: 'off' }),
  );
}

/** 5880 -> "1 hour 38 minutes" */
function longTime(sec) {
  const min = Math.max(1, Math.round(sec / 60));
  const h = Math.floor(min / 60), m = min % 60;
  return [h && `${h} hour${h === 1 ? '' : 's'}`, m && `${m} minute${m === 1 ? '' : 's'}`].filter(Boolean).join(' ');
}

/** Times, the summary line and the "best order" line, updated in place. */
function refreshPlan() {
  const route = activeRoute();
  if (!route) return;
  const pl = planFor(route);
  const prog = route.channelId ? loadProgress(route.channelId) : null;
  const track = prog && prog.leader && prog.track && prog.track.phase !== 'not-started' ? prog.track : null;
  // During a run the times come from the run itself: the houses left, from where the group is now.
  const ahead = track && isRunning(route) && run && run.schedule ? new Map(run.schedule().map((x) => [x.tok, x])) : null;
  $$('#stop-list li.stop').forEach((li) => {
    const i = pl ? pl.problem.stops.findIndex((s) => s.id === li.dataset.id) : -1;
    const s = route.stops.find((x) => x.id === li.dataset.id);
    const t = track && !ahead ? null : ahead ? (s && ahead.get(s.token)) || null : i >= 0 ? arrivalOf(pl, i) : null;
    const tm = $('.stop-time', li);
    const st = track && s ? (track.status[s.token] || (track.cur === s.token && track.phase !== 'finished' ? 'now' : '')) : '';
    li.classList.toggle('late', !!(t && t.late) && !st);
    li.classList.toggle('done', st === 'visited' || st === 'skipped');
    li.classList.toggle('sung', st === 'visited');
    li.classList.toggle('now', st === 'now');
    if (!tm) return;
    if (st) tm.textContent = { visited: 'Sung', skipped: 'Skipped', now: 'Now' }[st];
    else if (t) { tm.textContent = `${fmtTime(t.arrive)}${t.late ? ' late' : ''}`; tm.dateTime = new Date(t.arrive).toISOString(); }
    else tm.textContent = '';
  });
  const sum = $('#plan-sum');
  const bestBtn = $('#best-order');
  if (bestBtn) bestBtn.hidden = true;
  if (!sum) return;
  sum.hidden = !route.stops.length;
  if (!route.stops.length) return;
  if (track) {
    const sung = `${route.stops.filter((x) => track.status[x.token] === 'visited').length} of ${route.stops.length} sung`;
    const end = ahead && run.schedule().pop();
    sum.replaceChildren(el('span', {}, sung), end ? el('span', {}, `Done about ${fmtTime(end.depart).replace(' ', '\u00a0')}`) : '');
    return;
  }
  if (!pl) { sum.textContent = 'Getting drive times...'; return; }
  const p = pl.plan;
  const late = lateCount(p);
  const n = pl.problem.stops.length;
  const lines = [`${housesText(n)}, ${longTime((p.finishTime - pl.problem.startTime) / 1000)}`];
  if (late) lines.push(`${housesText(late)} will be late`);
  sum.replaceChildren(...lines.map((x) => el('span', x.endsWith('be late') ? { class: 'late' } : {}, x)));
  if (!bestBtn || pl.problem.stops.length < 2) return;
  const b = bestFor(pl);
  const saves = (p.finishTime - b.best.finishTime) / 1000;
  const fewerLate = late - lateCount(b.best);
  if (fewerLate > 0) bestBtn.textContent = `Best order gets ${fewerLate} more on time. Tap to use it`;
  else if (saves >= BEST_MIN_SEC && p.cost > b.best.cost) bestBtn.textContent = `Best order saves ${fmtMin(saves)}. Tap to use it`;
  else return;
  bestBtn.hidden = false;
}

function applyBest() {
  const route = activeRoute();
  const pl = route && planFor(route);
  if (!pl) return;
  const b = bestFor(pl);
  const before = route.stops.slice();
  const byId = new Map(route.stops.map((s) => [s.id, s]));
  route.stops = b.ids.map((id) => byId.get(id)).concat(route.stops.filter((s) => !b.ids.includes(s.id)));
  afterChange(route);
  toast('Using the best order', { action: 'Undo', onAction: () => { route.stops = before; afterChange(route); } });
}

/** Houses or their order changed: save, redraw, keep a running trip in step. */
function afterChange(route) {
  planMemo = null;
  persist();
  syncRun(route); // first: the list shows the run's times
  renderAdmin();
}

function announce(text) {
  const n = $('#sr-status');
  if (n) { n.textContent = ''; setTimeout(() => { n.textContent = text; }, 30); }
}

function afterReorder(route, movedId) {
  afterChange(route);
  const i = route.stops.findIndex((s) => s.id === movedId);
  if (i >= 0) announce(`Moved ${stopName(route.stops[i])} to number ${i + 1}.`);
}

/** Keep last on or off for one house. Only one house is kept last, and it moves to the end. */
function toggleKeepLast(route, stop) {
  const on = !stop.keepLast;
  for (const s of route.stops) delete s.keepLast;
  if (on) stop.keepLast = true;
  route.stops = pinKeepLast(route.stops);
  planMemo = null;
  bestMemo = null;
  afterChange(route);
  announce(on ? `Keeping ${stopName(stop)} last.` : `${stopName(stop)} can move again.`);
}

/** During a run: this house comes right after the current one. */
function goHereNext(route, stop) {
  const before = route.stops.slice();
  expandedId = null;
  if (!reorder(route, moveFirst(route.stops, runTrack(route), stop.id), stop.id)) { renderStops(); refreshPlan(); return; }
  if (run) run.rememberOrder(stop.token); // the run helper's phone sees the pick too
  toast(`Next: ${stopName(stop)}`, { action: 'Undo', onAction: () => {
    const r = activeRoute();
    r.stops = [...before.filter((s) => r.stops.includes(s)), ...r.stops.filter((s) => !before.includes(s))];
    afterChange(r);
  } });
}

function deleteStop(route, idx) {
  const [gone] = route.stops.splice(idx, 1);
  if (expandedId === gone.id) expandedId = null;
  afterChange(route);
  toast(`Removed ${stopName(gone)}`, { action: 'Undo', onAction: () => { route.stops.splice(idx, 0, gone); afterChange(route); } });
}

function onStopListEvent(e) {
  const route = activeRoute();
  const li = e.target.closest('li.stop');
  if (!route || !li) return;
  const idx = route.stops.findIndex((s) => s.id === li.dataset.id);
  if (idx < 0) return;
  const btn = e.target.closest('button[data-act]');
  if (e.type === 'click' && btn) {
    const act = btn.dataset.act;
    if (act === 'toggle') {
      expandedId = expandedId === li.dataset.id ? null : li.dataset.id;
      $$('li.stop', li.parentNode).forEach((x) => {
        const o = x.dataset.id === expandedId;
        x.classList.toggle('open', o);
        const p = $('.stop-panel', x);
        if (p) p.hidden = !o;
        const m = $('.stop-main', x);
        if (m) m.setAttribute('aria-expanded', String(o));
      });
    } else if (act === 'copy') copyText(route.stops[idx].label).then((ok) => toast(ok ? 'Address copied' : 'Could not copy'));
    else if (act === 'next') goHereNext(route, route.stops[idx]);
    else if (act === 'keepLast') toggleKeepLast(route, route.stops[idx]);
    else if (act === 'del') deleteStop(route, idx);
    return;
  }
  if (e.type === 'change' && e.target.dataset.field) {
    const s = route.stops[idx];
    const f = e.target.dataset.field;
    s[f] = f === 'publicName' ? e.target.value.trim() : e.target.value;
    planMemo = null;
    persist();
    // Later, so the row does not move under a finger that is already on a button.
    if (f !== 'publicName') setTimeout(() => { const n = $('.stop-home', li); if (n) n.textContent = homeText(s.earliest, s.latest); }, 300);
    else setTimeout(() => { const n = $('.stop-name', li); if (n) n.textContent = stopName(s); const u = $('.stop-sub', li); if (u) u.textContent = subOf(s); }, 300);
    refreshPlan();
    syncRun(route);
  }
}

// ------------------------------------------------------------------ drag to reorder
// Pointer Events on a drag handle (touch-action: none on the handle only), so it works the
// same on iPhone Safari, Samsung Internet, Chrome Android and with a mouse.

function setupDrag() {
  const list = $('#stop-list');
  if (!list) return;
  let d = null;
  const rowIds = () => $$('li.stop', list).map((x) => x.dataset.id);

  const place = () => {
    const { li } = d;
    li.style.transform = '';
    const h = li.getBoundingClientRect().height;
    const mid = d.y - d.grab + h / 2;
    for (let guard = 0; guard < 200; guard++) {
      const prev = li.previousElementSibling;
      const next = li.nextElementSibling;
      if (prev && prev.matches('li.stop')) {
        const r = prev.getBoundingClientRect();
        if (mid < r.top + r.height / 2) { list.insertBefore(prev, li.nextSibling); continue; }
      }
      if (next && next.matches('li.stop')) {
        const r = next.getBoundingClientRect();
        if (mid > r.top + r.height / 2) { list.insertBefore(next, li); continue; }
      }
      break;
    }
    const top = li.getBoundingClientRect().top;
    li.style.transform = `translateY(${Math.round(d.y - d.grab - top)}px)`;
  };

  const tick = () => {
    if (!d) return;
    const bar = $('#add-stop');
    const hdr = $('.site-header');
    const foot = $('#tabbar');
    const topEdge = Math.max(0, bar && getComputedStyle(bar).position === 'sticky' ? bar.getBoundingClientRect().bottom : 0, hdr ? hdr.getBoundingClientRect().bottom : 0);
    const bottomEdge = foot ? foot.getBoundingClientRect().top : innerHeight;
    const zone = 56;
    let v = 0;
    if (d.moved) {
      if (d.y < topEdge + zone && d.y < d.y0) v = -Math.min(18, Math.ceil((topEdge + zone - d.y) / 3));
      else if (d.y > bottomEdge - zone && d.y > d.y0) v = Math.min(18, Math.ceil((d.y - (bottomEdge - zone)) / 3));
    }
    if (v) { const before = scrollY; scrollBy(0, v); if (scrollY !== before) place(); }
    d.raf = requestAnimationFrame(tick);
  };

  const finish = (commit) => {
    if (!d) return;
    const { li, before, raf } = d;
    cancelAnimationFrame(raf);
    d = null;
    li.style.transform = '';
    li.classList.remove('lifted');
    list.classList.remove('sorting');
    document.documentElement.classList.remove('is-sorting');
    const after = rowIds();
    const route = activeRoute();
    if (!route) return;
    if (!commit || after.join() === before.join()) { renderStops(); refreshPlan(); return; }
    // Redraw either way: during a run a row can only land among the houses still to go.
    if (!reorder(route, moveTo(route.stops, runTrack(route), after, li.dataset.id), li.dataset.id)) renderAdmin();
  };

  list.addEventListener('pointerdown', (e) => {
    const h = e.target.closest('.handle');
    if (!h || d) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const li = h.closest('li.stop');
    if (!li) return;
    e.preventDefault();
    try { h.setPointerCapture(e.pointerId); } catch { /* old browsers */ }
    const r = li.getBoundingClientRect();
    d = { li, pid: e.pointerId, grab: e.clientY - r.top, y: e.clientY, y0: e.clientY, moved: false, before: rowIds(), raf: 0 };
    li.classList.add('lifted');
    list.classList.add('sorting');
    document.documentElement.classList.add('is-sorting');
    d.raf = requestAnimationFrame(tick);
  });
  list.addEventListener('pointermove', (e) => {
    if (!d || e.pointerId !== d.pid) return;
    e.preventDefault();
    d.y = e.clientY;
    if (Math.abs(d.y - d.y0) > 6) d.moved = true;
    place();
  });
  list.addEventListener('pointerup', (e) => { if (d && e.pointerId === d.pid) finish(true); });
  list.addEventListener('pointercancel', (e) => { if (d && e.pointerId === d.pid) finish(false); });
  list.addEventListener('lostpointercapture', (e) => { if (d && e.pointerId === d.pid) finish(true); });
  list.addEventListener('touchstart', (e) => { if (e.target.closest('.handle')) e.preventDefault(); }, { passive: false });
  list.addEventListener('contextmenu', (e) => { if (e.target.closest('.handle')) e.preventDefault(); });
  list.addEventListener('keydown', (e) => {
    const h = e.target.closest('.handle');
    if (!h || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    const route = activeRoute();
    const id = h.closest('li.stop').dataset.id;
    if (reorder(route, moveBy(route.stops, runTrack(route), id, e.key === 'ArrowUp' ? -1 : 1), id)) {
      const nh = $(`li.stop[data-id="${id}"] .handle`);
      if (nh) nh.focus();
    }
  });
}

// ------------------------------------------------------------------ swipe a house to delete it
// Swipe right on a house row: the row slides, a red Delete shows behind it. Past 40% of the row
// it is deleted (Undo in the toast); a shorter swipe settles open so Delete can be tapped.
// Sung and current houses snap back. touch-action: pan-y leaves vertical scrolling and the drag
// handle (.handle, touch-action: none) alone; the direction lock starts only on a clear sideways move.

function setupSwipe() {
  const list = $('#stop-list');
  if (!list) return;
  const REST = 92;
  const OPEN_THRESHOLD = 36;
  let d = null, openLi = null, suppress = false;

  const closeOpen = (animate = true) => {
    if (!openLi) return;
    const w = $('.swipe-wrap', openLi);
    if (w) {
      w.style.transition = animate ? '' : 'none';
      w.style.transform = '';
    }
    openLi.classList.remove('swipe-open');
    openLi = null;
  };
  const snapBack = (li, wrap, to = '') => {
    wrap.style.transition = '';
    wrap.style.transform = to;
    li.classList.remove('swiping');
    if (!to) { li.classList.remove('swipe-open'); if (openLi === li) openLi = null; }
  };

  document.addEventListener('pointerdown', (e) => {
    if (openLi && !openLi.isConnected) openLi = null;
    if (!openLi || !e.target.closest) return;
    if (!openLi.contains(e.target)) closeOpen();
  }, true);

  list.addEventListener('pointerdown', (e) => {
    if (d) return;
    const li = e.target.closest('li.stop');
    if (!li || !list.contains(li)) return;
    if (e.target.closest('.handle') || e.target.closest('.stop-panel')) return;
    if (e.target.closest('.swipe-del')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const wrap = $('.swipe-wrap', li);
    if (!wrap) return;
    const route = activeRoute();
    const idx = route ? route.stops.findIndex((s) => s.id === li.dataset.id) : -1;
    if (idx < 0) return;
    const wasOpen = openLi === li;
    d = {
      li, wrap, pid: e.pointerId, x0: e.clientX, y0: e.clientY, dx: 0, locked: false,
      restricted: li.classList.contains('sung') || li.classList.contains('now'),
      w: li.clientWidth, startOpen: wasOpen ? REST : 0, wasOpen,
    };
  });

  list.addEventListener('pointermove', (e) => {
    if (!d || e.pointerId !== d.pid) return;
    const rawX = e.clientX - d.x0, rawY = e.clientY - d.y0;
    if (!d.locked) {
      if (Math.abs(rawX) < 8 && Math.abs(rawY) < 8) return;
      if (Math.abs(rawX) > 8 && Math.abs(rawX) > Math.abs(rawY) * 1.5) {
        d.locked = true;
        if (openLi && openLi !== d.li) closeOpen();
        try { d.li.setPointerCapture(d.pid); } catch { /* old browsers */ }
        d.wrap.style.transition = 'none';
        d.li.classList.add('swiping');
      } else if (Math.abs(rawY) > 8 && Math.abs(rawY) > Math.abs(rawX)) {
        d = null; // vertical: let the page scroll
        return;
      } else return;
    }
    e.preventDefault();
    const x = Math.max(0, Math.min(d.w * 0.9, rawX + d.startOpen));
    d.dx = x;
    d.wrap.style.transform = `translateX(${x}px)`;
  }, { passive: false });

  const end = (e, cancelled) => {
    if (!d || e.pointerId !== d.pid) return;
    const { li, wrap, restricted, w, locked, dx, wasOpen } = d;
    d = null;
    try { li.releasePointerCapture(e.pointerId); } catch { /* old browsers */ }
    li.classList.remove('swiping');
    if (!locked) {
      if (wasOpen && e.type === 'pointerup') {
        suppress = true;
        setTimeout(() => { suppress = false; }, 80);
        closeOpen();
      }
      return;
    }
    suppress = true;
    setTimeout(() => { suppress = false; }, 80);
    if (cancelled || restricted) { snapBack(li, wrap, wasOpen ? `translateX(${REST}px)` : ''); return; }
    const route = activeRoute();
    const idx = route ? route.stops.findIndex((s) => s.id === li.dataset.id) : -1;
    if (dx > w * 0.4 && idx >= 0) {
      if (openLi === li) openLi = null;
      deleteStop(route, idx);
      return;
    }
    if (dx > OPEN_THRESHOLD) {
      wrap.style.transition = '';
      wrap.style.transform = `translateX(${REST}px)`;
      li.classList.add('swipe-open');
      openLi = li;
    } else {
      snapBack(li, wrap, '');
    }
  };
  list.addEventListener('pointerup', (e) => end(e, false));
  list.addEventListener('pointercancel', (e) => end(e, true));

  list.addEventListener('click', (e) => {
    if (!suppress) return;
    suppress = false;
    e.preventDefault();
    e.stopPropagation();
  }, true);
}

// ------------------------------------------------------------------ map tab (js/map.js draws it)
// #map is the plan screen with only the map. Tapping a pin shows that house in a card over the map,
// where Visit earlier and Visit later move it.

let routeMap = null;
let pickedId = null;
const mapTab = () => location.hash === '#map' && !!$('#map-wrap');

/** The run underway on this phone, or finished with houses added since (it can carry on), or null. */
function runTrack(route) {
  const p = run ? run.progress() : route && route.channelId ? loadProgress(route.channelId) : null;
  return p && p.leader && p.track && (isRunning(route) || canCarryOn(p.track, validStops(route))) ? p.track : null;
}

function renderMap(route) {
  const box = $('#map');
  if (!box || !route) return;
  const fold = box.closest('details'); // the older variants keep the map in a fold
  if ($('#map-wrap') ? !mapTab() : fold && !fold.open) return;
  try {
    if (!routeMap) routeMap = createRouteMap(box, { onPick: pickHouse, onNote: (t) => setText('#map-note', t) });
    const track = runTrack(route);
    const pl = track ? null : planFor(route);
    const stops = validStops(route);
    const byTok = new Map(stops.map((s) => [s.token, s]));
    // Driving order: everything from the start, or from the last house on during a run.
    const around = track ? [byTok.get(track.from) || startOf(route), track.phase === 'finished' ? null : byTok.get(track.cur), ...movableSlots(stops, track).map((i) => stops[i])].filter(Boolean) : [startOf(route), ...stops];
    const kept = keepLastStop(stops);
    const line = kept && !around.includes(kept) ? [...around, kept] : around;
    routeMap.render({
      start: startOf(route),
      stops: stops.map((s, i) => ({
        id: s.id, n: route.stops.indexOf(s) + 1, lat: s.lat, lng: s.lng, name: stopName(s), late: !!(pl && arrivalOf(pl, i) && arrivalOf(pl, i).late),
        state: !track ? 'todo' : track.cur === s.token && track.phase !== 'finished' ? 'now' : { visited: 'done', skipped: 'skipped' }[track.status[s.token]] || 'todo',
      })),
      line: line.map((p) => ({ lat: p.lat, lng: p.lng })),
      provider: route.provider,
      picked: pickedId,
    });
  } catch (e) { console.warn('Map:', e); }
}

/** The card over the map: the picked house and the buttons that move it. */
function renderPicked() {
  const route = activeRoute();
  if (!route || !$('#map-pick')) return;
  const i = route.stops.findIndex((s) => s.id === pickedId);
  const s = route.stops[i];
  if (!s) pickedId = null;
  $('#map-pick').hidden = !s;
  const track = runTrack(route);
  const slots = movableSlots(route.stops, track);
  const at = slots.indexOf(i);
  const pinned = !!(s && s.keepLast);
  const time = s && $(`#stop-list li[data-id="${CSS.escape(s.id)}"] .stop-time`);
  setText('#map-pick-name', s ? `${i + 1}. ${stopName(s)}` : '');
  setText('#map-pick-time', s ? (pinned ? (time ? time.textContent : 'Last stop') : at < 0 ? { visited: 'Already sung', skipped: 'Skipped' }[track.status[s.token]] || 'Current house' : time ? time.textContent : '') : '');
  for (const [sel, off] of [['#map-earlier', pinned || at <= 0], ['#map-later', pinned || at < 0 || at === slots.length - 1]]) {
    const b = $(sel);
    b.hidden = !s || (at < 0 && !pinned);
    b.setAttribute('aria-disabled', String(off)); // stays focusable, so repeated taps never land elsewhere
  }
}

function pickHouse(id) {
  if (id === pickedId) return;
  pickedId = id;
  renderPicked();
  renderMap(activeRoute());
  if (id && routeMap) routeMap.show(id);
}

function movePicked(dir) {
  const route = activeRoute();
  if (!route || !pickedId) return;
  reorder(route, moveBy(route.stops, runTrack(route), pickedId, dir), pickedId);
}

/** Use a new order from js/map.js (null: not allowed). */
function reorder(route, stops, movedId) {
  if (!stops || stops.every((s, i) => s === route.stops[i])) return false;
  route.stops = stops;
  afterReorder(route, movedId);
  return true;
}

// ------------------------------------------------------------------ share sheet

function showShareLink(link) {
  setText('#share-general', link);
  const send = $('#share-send');
  send.hidden = typeof navigator.share !== 'function';
  send.onclick = () => { navigator.share({ title: 'Caroling', url: link }).catch(() => { /* closed again */ }); };
  const box = $('#share-qr');
  box.replaceChildren();
  qrCode(link, 'QR code for the caroling link').then((svg) => { if ($('#share-general').textContent === link) box.replaceChildren(svg); }).catch(() => { /* the link itself is there */ });
}

function openShare() {
  const route = activeRoute();
  const dlg = $('#share-dlg');
  if (!route || !dlg) return;
  if (!validStops(route).length) { toast('Add houses first.'); return; }
  ensureIds(route);
  persist();
  showShareLink(carolLink(route.channelId));
  openDialog(dlg);
}

/** One more phone that leads, with this leader's own key (js/access.js joinLink). */
function openAddLeader() {
  const a = readAccess(), dlg = $('#leader-dlg');
  if (!dlg || !a || a.state !== 'approved') { toast('Only an approved leader can add one.'); return; }
  const link = joinLink(SITE, a.secret);
  const send = $('#leader-send'), box = $('#leader-qr');
  send.hidden = typeof navigator.share !== 'function';
  send.onclick = () => { navigator.share({ title: 'Lead the caroling', url: link }).catch(() => { /* closed again */ }); };
  $('#leader-copy').onclick = async () => { toast((await copyText(link)) ? 'Leader link copied' : 'Could not copy'); };
  box.replaceChildren();
  qrCode(link, 'QR code to join as a leader').then((svg) => box.replaceChildren(svg)).catch(() => { /* the buttons still work */ });
  openDialog(dlg);
}

// ================================================================== compare view

function renderCompareHead() {
  const route = activeRoute();
  setText('#compare-route-name', route ? route.name : 'none');
  const ready = route && validStops(route).length >= 2;
  const btn = $('#run-compare');
  if (btn) btn.disabled = !ready;
  setText('#compare-google-note', googleKey
    ? 'Google is included because a key is saved in Settings. Google requests are billed to that key.'
    : 'Google is not included: no API key is saved. Add one in Settings to compare traffic-aware Google times.');
  setText('#compare-status', route && !ready ? 'Needs at least 2 houses.' : '');
}

async function runCompare() {
  const route = activeRoute();
  const out = $('#compare-out');
  if (!route || !out) return;
  const problem = buildProblem(route);
  const pts = routePoints(route);
  const btn = $('#run-compare');
  if (btn) btn.disabled = true;
  out.innerHTML = '';
  setText('#compare-status', 'Fetching driving times from every provider...');
  const results = await Promise.all(availableProviders().map(async (p) => {
    try {
      if (p === 'google') await ensureGoogle();
      const m = await getMatrix(pts, { provider: p, departureTime: problem.startTime });
      const best = solveRoute(problem.input(m));
      return { provider: p, ok: true, matrix: m, best, ms: m.ms };
    } catch (e) {
      return { provider: p, ok: false, error: e.message };
    }
  }));
  if (btn) btn.disabled = false;
  const ok = results.filter((r) => r.ok);
  setText('#compare-status', `${ok.length} of ${results.length} providers answered.`);
  const name = (i) => (i === 0 ? 'Start' : stopName(pts[i]));
  const th = (t, scope = 'col') => el('th', { scope }, t);
  out.append(el('div', { class: 'table-wrap' }, el('table', { class: 'data', id: 'compare-totals' },
    el('caption', {}, 'Best route per provider'),
    el('thead', {}, el('tr', {}, ['Provider', 'Total time', 'Driving', 'Distance', 'Late houses', 'Fetch'].map((h) => th(h)))),
    el('tbody', {}, results.map((r) => (r.ok
      ? el('tr', {}, th(PROVIDER_NAMES[r.provider], 'row'), el('td', {}, fmtMin((r.best.finishTime - problem.startTime) / 1000)), el('td', {}, fmtMin(r.best.totalTravelSec)), el('td', {}, fmtMiles(r.best.totalDistanceM)), el('td', {}, String(lateCount(r.best))), el('td', {}, `${r.ms} ms`))
      : el('tr', { class: 'err' }, th(PROVIDER_NAMES[r.provider], 'row'), el('td', { colspan: '5' }, `Failed: ${r.error}`))))),
  )));
  out.append(el('div', { class: 'orders' }, el('h3', { class: 'sub' }, 'Order each provider picks'),
    ok.map((r) => el('div', { class: 'order-row' },
      el('div', { class: 'order-prov' }, PROVIDER_NAMES[r.provider]),
      el('ol', { class: 'order-chips' }, r.best.order.slice(1).map((i) => el('li', {}, name(i)))),
    ))));
  if (ok.length > 1) {
    out.append(el('div', { class: 'table-wrap' }, el('table', { class: 'data', id: 'compare-diff' },
      el('caption', {}, 'Average (and worst) difference in drive times, row compared with column'),
      el('thead', {}, el('tr', {}, th(''), ok.map((r) => th(PROVIDER_NAMES[r.provider])))),
      el('tbody', {}, ok.map((a) => el('tr', {}, th(PROVIDER_NAMES[a.provider], 'row'), ok.map((b) => {
        if (a === b) return el('td', { class: 'muted' }, '');
        const c = compareMatrices(a.matrix.durations, b.matrix.durations);
        return el('td', {}, `${c.meanAbsPctDiff.toFixed(0)}% (${c.maxAbsPctDiff.toFixed(0)}%)`);
      })))),
    )));
  }
}

// ================================================================== views

const VIEWS = ['admin', 'run', 'compare'];
const ALIASES = { plan: 'admin', map: 'admin', go: 'run', track: 'run' };
function currentView() {
  const raw = location.hash.replace('#', '');
  const v = ALIASES[raw] || raw;
  return VIEWS.includes(v) ? v : 'admin';
}

const setHdr = () => document.documentElement.style.setProperty('--hdr', `${$('.site-header').offsetHeight}px`);

function showView() {
  let v = currentView();
  const route = activeRoute();
  renderWho();
  // A phone with nothing on it that is not the leader's only gets the way in.
  if (v === 'run' && (!route || document.body.dataset.who === 'nobody')) { v = 'admin'; history.replaceState(null, '', '#admin'); }
  for (const name of VIEWS) { const n = $(`#view-${name}`); if (n) n.hidden = name !== v; }
  if (document.body.dataset.view && document.body.dataset.view !== v) { const t = $('#toast'); if (t) t.classList.remove('show'); }
  document.body.dataset.view = v;
  document.body.dataset.tab = mapTab() ? 'map' : v === 'run' ? 'now' : 'list';
  const tab = v === 'compare' ? '' : mapTab() ? '#map' : `#${v}`;
  $$('#tabbar a').forEach((a) => { if (a.hash === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  setHdr();
  if (v === 'admin') renderAdmin();
  if (v === 'run') showNow(route);
  else if (route && sync && validStops(route).length && !run) ensureRun(route); // keep the run in step with the helper's phone
  if (v === 'compare') renderCompareHead();
  window.scrollTo(0, 0);
  const now = v === 'admin' && !mapTab() && !VIEW && $('#stop-list li.now');
  if (now && now.getBoundingClientRect().bottom > innerHeight * 0.7) now.scrollIntoView({ block: 'center' }); // past the sung houses
}

// ================================================================== sample, clear, end run (Undo instead of confirm)

function snapshot() { return JSON.stringify(state); }
function restore(snap) {
  state = JSON.parse(snap);
  persist();
  if (run) { run.destroy(); run = null; const root = $('#run'); if (root) root.innerHTML = ''; }
  expandedId = null;
  showView();
}

function loadSample() {
  const snap = snapshot();
  const cur = activeRoute();
  const r = ensureIds(store.newRoute({
    name: SAMPLE_ROUTE.name,
    start: { ...(cur && cur.start ? cur.start : store.DEFAULT_START) },
    minutesPerHouse: SAMPLE_ROUTE.minutesPerHouse,
    provider: SAMPLE_ROUTE.provider,
    stops: SAMPLE_ROUTE.stops.map((s) => store.newStop({ ...s, token: newStopToken() })),
  }));
  state.routes = [r];
  state.activeRouteId = r.id;
  persist();
  if (run) { run.destroy(); run = null; }
  expandedId = null;
  if (currentView() === 'admin') renderAdmin(); else location.hash = '#admin';
  toast(`Loaded the sample route (${r.stops.length} houses)`, { action: 'Undo', onAction: () => restore(snap) });
}

function clearHouses() {
  const r = activeRoute();
  if (!r || !r.stops.length) return;
  const snap = snapshot();
  const n = r.stops.length;
  r.stops = [];
  expandedId = null;
  afterChange(r);
  toast(`Removed ${n} houses`, { action: 'Undo', onAction: () => restore(snap) });
}

function endRun() {
  const r = activeRoute();
  if (!r) return;
  const rr = ensureRun(r);
  if (!rr) return;
  const old = rr.end();
  if (sync) sync.poke();
  renderAdmin();
  toast('Run ended. Families see "not started".', { action: 'Undo', onAction: () => { rr.restore(old); renderAdmin(); } });
}

// ================================================================== who is this, and saving on the server
// The leader's approved phone plans here and saves to the server. On any other phone this page only
// points the way in, except that houses already on a phone are always shown and never thrown away.


function renderWho() {
  const route = activeRoute();
  const n = route ? route.stops.length : 0;
  const leads = sync || VIEW;
  document.body.dataset.who = leads ? 'leader' : n ? 'here' : 'nobody';
  setText('#page-role', leads ? 'Leader' : 'Host');
  const gate = $('#gate'), only = $('#only-here');
  if (!gate || !only) return;
  gate.hidden = !!leads || n > 0;
  only.hidden = !!leads || !n;
  if (only.hidden) return;
  setText('#only-text', `${n === 1 ? 'This house is' : `These ${n} houses are`} only on this phone. The leader does not see ${n === 1 ? 'it' : 'them'} yet.`);
  const link = $('#only-host'), base = new URL('./', location.href).href;
  packLink(packState(state)).then((x) => { link.href = `${base}approve#houses=${x}`; }).catch(() => { link.href = `${base}approve`; });
}

/** The server said this phone is no longer the leader's. Houses it does not have yet stay here. */
/** David removed the phone with this secret. */
function accessEnded(why, secret) {
  if (!sync) return;
  const now = readAccess();
  if (now && now.secret !== secret) { location.reload(); return; } // let in again meanwhile, in another tab
  const saved = sync.clean();
  sync.stop();
  sync = null;
  if (inbox) { inbox.stop(); inbox = null; }
  phonebook = null;
  if (activity) { activity.stop(); activity = null; }
  if (now) saveAccess({ ...now, state: 'new', said: why });
  if (run) { run.destroy(); run = null; const root = $('#run'); if (root) root.innerHTML = ''; }
  const route = activeRoute();
  if (route) { try { localStorage.removeItem('carolroute.go.' + route.channelId); } catch { /* ignore */ } }
  if (saved) { state = store.emptyState(); theRoute(); try { localStorage.removeItem('carolroute.sync'); } catch { /* ignore */ } }
  persist();
  toCaroling(route && route.channelId); // the carolers' live page for this route; asking again is at /lead
}

/** Houses that were on this phone before it became the leader's: offer them, never drop them silently. */
function offerBring(before) {
  const route = activeRoute();
  const same = (a, b) => a.label === b.label || (Math.abs(a.lat - b.lat) < 1e-5 && Math.abs(a.lng - b.lng) < 1e-5);
  const extra = before.routes[0].stops.filter((s) => !route.stops.some((x) => same(x, s)));
  const box = $('#bring');
  if (!box || !extra.length) return;
  setText('#bring-text', `This phone had ${housesText(extra.length)} that ${extra.length === 1 ? 'is' : 'are'} not on the saved list. Add ${extra.length === 1 ? 'it' : 'them'}?`);
  box.hidden = false;
  $('#bring-no').onclick = () => { box.hidden = true; toast('Left out. They are in More, Earlier versions.', { ms: 6000 }); };
  $('#bring-yes').onclick = async () => {
    if (bulkBusy) return;
    box.hidden = true;
    bulkBusy = true;
    try {
      const r = activeRoute();
      const added = extra.map((s) => store.newStop({ ...s, id: store.uid('s'), token: newStopToken() }));
      r.stops.push(...added);
      persist();
      await placeMany(r, added);
      toast(`Added ${housesText(added.length)}`);
    } finally { bulkBusy = false; }
  };
}

/** Someone is in the middle of something: do not swap the list under them. */
const midEdit = () => !!(adding || bulkBusy || placing || (currentView() === 'run' && isRunning(activeRoute())) || document.querySelector('dialog[open]')
  || document.documentElement.classList.contains('is-sorting') || (document.activeElement && document.activeElement.matches('#stop-list input')));

/** Show a list that came from the server. Drive time source stays this phone's own choice. */
function adoptSaved(saved) {
  const next = store.importJSON(JSON.stringify(saved));
  const cur = activeRoute();
  if (cur) { next.routes[0].provider = cur.provider; keepDecisions(next.routes[0], cur); }
  next.routes.forEach(ensureIds);
  if (run) { run.destroy(); run = null; const root = $('#run'); if (root) root.innerHTML = ''; }
  state = next;
  planMemo = null;
  expandedId = null;
  persist();
  showView();
}

const housesText = (n) => `${n} house${n === 1 ? '' : 's'}`;

function showSaveStatus(kind) {
  const line = $('#save-status');
  if (line) {
    line.hidden = kind === 'off';
    line.dataset.state = kind;
    line.textContent = { saved: 'Saved', unsaved: 'Not saved yet', cleared: 'Your last list is in More, Earlier versions' }[kind] || '';
  }
  const btn = $('#open-versions');
  if (btn) btn.hidden = !sync || !sync.supported();
  if (sync && sync.supported()) setText('#where-saved', 'Your route is saved on this phone and on the server.');
}

function showRunOffer(info) {
  const box = $('#run-offer');
  if (!box) return;
  box.hidden = !info;
  if (info) setText('#run-offer-text', `Caroling is underway, ${info.sung} of ${info.houses} sung.`);
}

async function continueRun() {
  if (!await sync.continueRun()) { toast('Could not pick up the run. Try again.'); return; }
  if (run) { run.destroy(); run = null; }
  if (currentView() === 'run') showView(); else location.hash = '#run';
}

async function openVersions() {
  const list = $('#versions-list');
  if (!list || !sync) return;
  list.innerHTML = '';
  setText('#versions-note', 'Loading...');
  openDialog($('#versions'));
  let all;
  try { all = await sync.history(); } catch { setText('#versions-note', 'Could not load them. Check your connection and try again.'); return; }
  setText('#versions-note', all.length ? 'Your current list is kept here too, so you can always go back.' : 'Nothing saved yet.');
  let shown = 0;
  const more = $('#versions-more');
  const page = () => {
    for (const v of all.slice(shown, shown + 15)) {
      const when = versionDate(v.savedAt);
      list.append(el('li', {},
        el('span', { class: 'version-text' }, el('strong', {}, when), el('span', {}, housesText(v.houses))),
        sync.isCurrent(v.id) ? el('span', { class: 'version-now' }, 'In use now')
          : el('button', { type: 'button', class: 'btn', 'aria-label': `Use the list from ${when}, ${housesText(v.houses)}`, onclick: (e) => useVersion(v, e.currentTarget) }, 'Use this')));
    }
    shown += 15;
    more.hidden = shown >= all.length;
  };
  more.onclick = page;
  page();
}

async function useVersion(v, btn) {
  if (adding || bulkBusy || placing) { setText('#versions-note', 'Still adding houses. Try again in a moment.'); return; }
  const snap = snapshot();
  const buttons = $$('#versions-list button');
  buttons.forEach((b) => { b.disabled = true; });
  btn.textContent = 'Loading';
  const res = await sync.restore(v.id);
  if (res === 'ok') {
    $('#versions').close();
    toast(`Using the list from ${versionDate(v.savedAt)}`, { action: 'Undo', onAction: () => restore(snap) });
    return;
  }
  buttons.forEach((b) => { b.disabled = false; });
  btn.textContent = 'Use this';
  setText('#versions-note', { running: 'Caroling is underway. End the run first, then pick an earlier list.', busy: 'Your list just changed. Try again.' }[res] || 'Could not reach the server, so nothing was changed. Try again.');
}

// David's host page shows the screen the leader is on.
const whereNow = () => ({ screen: document.hidden ? 'away' : mapTab() ? 'map' : { admin: 'list' }[currentView()] || currentView(), sheet: (document.querySelector('dialog[open]') || {}).id || '', step: null });
let seenTimer = null;
let lastSeen = '';
function tellSeen(ms = 1200) {
  if (!sync) return;
  clearTimeout(seenTimer);
  seenTimer = setTimeout(() => {
    const seen = whereNow();
    if (!sync || JSON.stringify(seen) === lastSeen) return;
    lastSeen = JSON.stringify(seen);
    call({ a: 'seen', secret: (readAccess() || {}).secret, seen }, { keepalive: true }).catch(() => { lastSeen = ''; });
  }, ms);
}
/** David switches the debugging log on his host page. If it cannot load or run, nothing else notices. */
async function logSwitch(on, secret) {
  try {
    if (activity && !activity.stopped()) { activity.allow(on); return; }
    if (!on || (activity && activity.loading)) return;
    activity = { look() {}, stop() {}, stopped: () => true, loading: true };
    const m = await import('./activity.js');
    if (!sync) return;
    activity = m.startActivity({
      send: (log, opts) => call({ a: 'log', secret, log }, { signal: AbortSignal.timeout(15000), ...opts }),
      now: whereNow,
      list: () => (activeRoute() || { stops: [] }).stops,
      track: () => { const r = activeRoute(); const p = r && loadProgress(r.channelId); return p && p.leader ? p.track : null; },
      version: () => (sync ? sync.version() : null),
    });
    activity.allow(true);
  } catch { activity = null; }
}
/** Host page: show this list, run and screen. v: { list, track, screen, step, sheet, mode, offset } */
function showFrom(v) {
  VIEW.offset = v.offset || 0;
  const cur = activeRoute();
  const next = store.importJSON(JSON.stringify(v.list));
  next.routes.forEach(ensureIds);
  const r = next.routes[0];
  if (cur) { r.matrix = cur.matrix; r.provider = cur.provider; } // the same drive times until a house changes
  const track = v.track ? { history: [], ...v.track } : null;
  state = next;
  planMemo = null;
  expandedId = null;
  persist();
  try { localStorage.setItem('carolroute.go.' + r.channelId, JSON.stringify({ leader: !!track, track })); } catch { /* memory only */ }
  document.documentElement.dataset.mode = v.mode;
  const ran = ensureRun(r);
  ran.update(buildTrip(r));
  ran.peek(track);
  const y = scrollY;
  const same = location.hash === { map: '#map', run: '#run' }[v.screen] || (v.screen === 'list' && location.hash === '#admin');
  history.replaceState(null, '', { map: '#map', run: '#run' }[v.screen] || '#admin');
  showView();
  if (v.screen === 'run') ran.peek(track);
  if (same) scrollTo(0, y);
  $$('dialog[open]').forEach((d) => { if (d.id !== v.sheet) d.close(); });
  const sheet = v.sheet && document.getElementById(v.sheet);
  if (sheet && sheet.matches('dialog') && !sheet.open) openDialog(sheet);
}

/** New sign-ups: a count on the Houses tab, and a line at the top of Houses that goes to them. */
function showWaiting(n) {
  const text = waitingText(n), badge = $('#signup-count'), line = $('#signup-jump');
  badge.hidden = line.hidden = !n;
  if (line.textContent === text) return;
  badge.replaceChildren(...(n ? [el('span', { 'aria-hidden': 'true' }, String(n)), el('span', { class: 'sr-only' }, `, ${text}`)] : []));
  line.textContent = text;
}
function goToSignups() {
  const h = $('#signup-box h2');
  if (h) scrollBy(0, h.getBoundingClientRect().top - $('#add-stop').getBoundingClientRect().bottom - 8);
}

function startSync() {
  const a = readAccess();
  if (VIEW || PRIVATE || !a || a.state !== 'approved') return;
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  sync = createSync({
    transport: leaderTransport(a.secret, (why) => accessEnded(why, a.secret), call, whereNow, (d) => { if (typeof d.log === 'boolean') logSwitch(d.log, a.secret); }),
    getState: () => state,
    running: () => isRunning(activeRoute()),
    busy: midEdit,
    adopt: adoptSaved,
    onStatus: showSaveStatus,
    onRun: showRunOffer,
    onAdopt: ({ houses, replaced, first, before }) => {
      toast(replaced ? 'Loaded the saved list. The one from this phone is in Earlier versions.' : `Loaded the saved list, ${housesText(houses)}`, { ms: 7000 });
      if (replaced && first) offerBring(before);
    },
  });
  phonebook = createPhonebook();
  paintCalls();
  if ($('.houses')) {
    inbox = createInbox({
      before: $('.houses'), route: activeRoute, fetchRows: () => fetchSignups(a.secret), merge: mergeSignups, find: (a) => lookupAny(a, biasPoint()),
      add: addSignups, busy: () => adding || bulkBusy, sorting: () => document.documentElement.classList.contains('is-sorting'), changed: afterChange, stopName,
      waiting: showWaiting,
      gotRows: (rows) => { if (phonebook && phonebook.keep(rows)) { paintCalls(); syncRun(activeRoute()); } },
    });
  }
  on('#open-versions', 'click', openVersions);
  on('#run-offer-btn', 'click', continueRun);
  const go = () => { if (sync) sync.sync(); };
  addEventListener('online', go);
  addEventListener('pagehide', () => { if (sync) sync.flush(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) { if (sync) sync.flush(); tellSeen(0); } else go(); });
  addEventListener('hashchange', () => tellSeen());
  $$('dialog').forEach((d) => { d.addEventListener('close', () => tellSeen()); });
  addEventListener('click', () => { if (document.querySelector('dialog[open]')) tellSeen(); });
  setInterval(() => { if (sync) sync.poke(); }, 15000);
  setInterval(() => { if (!document.hidden) go(); }, 60000); // notices David's changes: houses handed over, access removed
}

// ================================================================== wiring

function wire() {
  window.addEventListener('hashchange', showView);
  on('#load-sample', 'click', loadSample);
  on('#clear-houses', 'click', clearHouses);
  on('#end-run', 'click', endRun);
  on('#share-btn', 'click', openShare);
  on('#add-leader', 'click', openAddLeader);
  on('#signup-jump', 'click', goToSignups);
  on('#best-order', 'click', applyBest);

  on('#route-name', 'input', (e) => { const r = activeRoute(); r.name = e.target.value.trim() || 'Caroling'; persist(); });
  on('#route-name', 'change', () => syncRun(activeRoute()));
  on('#route-mins', 'change', (e) => { const r = activeRoute(); r.minutesPerHouse = Math.max(1, Number(e.target.value) || 5); afterChange(r); });
  on('#route-provider', 'change', (e) => { const r = activeRoute(); r.provider = e.target.value; afterChange(r); });

  const setStart = (p) => {
    const r = activeRoute();
    if (!r || !p || !Number.isFinite(p.lat)) return;
    r.start = { label: p.label, lat: p.lat, lng: p.lng, ...(p.name ? { name: p.name } : {}) };
    afterChange(r);
    toast(`Routes now start at ${startName(r)}`);
  };
  const startInput = $('#route-start');
  if (startInput) attachAutocomplete(startInput, setStart);
  on('#reset-start', 'click', () => setStart({ ...store.DEFAULT_START }));
  const addr = $('#stop-address');
  if (addr) { stopAc = attachAutocomplete(addr, addStopFromPlace, { people: true }); setupAddressBox(addr); }
  on('#add-stop', 'submit', onAddSubmit);
  on('#stop-list', 'click', onStopListEvent);
  on('#stop-list', 'change', onStopListEvent);
  setupDrag();
  setupSwipe();
  on('#run-compare', 'click', runCompare);

  on('#map-earlier', 'click', () => movePicked(-1));
  on('#map-later', 'click', () => movePicked(1));
  on('#map-close', 'click', () => pickHouse(null));
  on('#map-all', 'click', () => { if (routeMap) routeMap.showAll(); });
  on('#open-more', 'click', () => { renderAdmin(); openDialog($('#more')); }); // its fields are filled on every tab
  $$('dialog.sheet').forEach((d) => d.addEventListener('click', (e) => { if (e.target === d) d.close(); }));
  $$('[data-close]').forEach((b) => b.addEventListener('click', () => { const d = b.closest('dialog'); if (d) d.close(); }));
  on('#more', 'click', (e) => { if (e.target.closest('a[href^="#"], [data-then-close]')) $('#more').close(); });
  on('#map-box', 'toggle', () => {
    if (!$('#map-box').open) return;
    renderMap(activeRoute());
  });
  addEventListener('resize', setHdr);

  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-copy-target]');
    if (!b) return;
    const src = document.getElementById(b.dataset.copyTarget);
    const ok = src ? await copyText(src.textContent) : false;
    const label = b.dataset.label || (b.dataset.label = b.textContent);
    b.textContent = ok ? 'Link copied' : 'Could not copy';
    setTimeout(() => { b.textContent = label; }, 1800);
  });

  // Plan times follow the clock ("if you start now").
  setInterval(() => { if (!document.hidden && currentView() === 'admin' && !document.documentElement.classList.contains('is-sorting')) { planMemo = null; refreshPlan(); renderPicked(); } }, 30000);

  // Settings (Google key, backup)
  const dlg = $('#settings');
  on('#open-settings', 'click', () => { setVal('#google-key', googleKey); setText('#settings-status', ''); openDialog(dlg); });
  on('#save-key', 'click', () => {
    googleKey = ($('#google-key').value || '').trim();
    store.setGoogleKey(googleKey);
    googleReady = null;
    setText('#settings-status', googleKey ? 'Key saved in this browser. Google search and times are on.' : 'No key entered.');
    showView();
  });
  on('#clear-key', 'click', () => {
    googleKey = '';
    store.setGoogleKey('');
    setVal('#google-key', '');
    setText('#settings-status', 'Key removed. Reload the page to fully unload Google.');
    showView();
  });
  on('#export-json', 'click', async () => {
    const ok = await copyText(store.exportJSON(state));
    setText('#settings-status', ok ? 'Copied your route to the clipboard.' : 'Copy failed. The browser blocked the clipboard.');
  });
  on('#import-json', 'click', () => {
    try {
      const snap = snapshot();
      const next = store.importJSON($('#import-text').value);
      state = next;
      state.routes.forEach(ensureIds);
      persist();
      setText('#settings-status', 'Imported.');
      setVal('#import-text', '');
      showView();
      toast('Imported a route', { action: 'Undo', onAction: () => restore(snap) });
    } catch (e) {
      setText('#settings-status', e.message);
    }
  });
}

// A new version of the site reloads this page by itself (js/reload.js), but not in the middle of these.
holdReload(() => notKept || expandedId || $('#stop-address').value.trim() || (sync && sync.unsent()) || (run && run.unsent()) || (inbox && inbox.working()) || adding || bulkBusy || placing || isRunning(activeRoute()) || currentView() === 'compare' || !$('#bring').hidden);

function init() {
  state.routes.forEach(ensureIds);
  const route = theRoute();
  persist();
  wire();
  startSync();
  if (VIEW) { VIEW.show = showFrom; dispatchEvent(new Event('carol:view-ready')); if (parent !== window) parent.postMessage('carol:view-ready', location.origin); return; }
  if (!location.hash) history.replaceState(null, '', isRunning(route) || validStops(route).length ? '#run' : '#admin');
  if (isRunning(route)) ensureRun(route);
  showView();
  if (sync) sync.sync().then(() => { if (inbox) inbox.check(); });
}

init();
