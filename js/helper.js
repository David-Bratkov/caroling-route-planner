// The run helper's page (helper.html): Tim's phone. He can start/finish the run, tap Next house,
// Undo and Go here next, and look at the houses and the map. He never changes the houses.
// Run state stays in step with the leader's phone through n8n's lead row (js/runshared.js) and the
// live status channel (js/live.js), both ways; the newest tap wins.
import { call, passFor, readRunAccess, saveRunAccess } from './access.js';
import { mountRun, visitOrder, upcomingFrom, tripDurations, estSec } from './run.js';
import { createRunShared } from './runshared.js';
import { createRouteMap } from './map.js';
import { DEFAULT_START } from './store.js';
import { $, el, toast } from './ui.js';

const access = readRunAccess();
let run = null, shared = null, routeState = null, listKey = '', channelId = '';
let pickedId = null, routeMap = null;
let pollTimer = null, lastHousesPrint = '', loading = false;

const stopName = (s) => (s && (s.publicName || (s.label || '').split(',')[0])) || 'House';
const validStops = (r) => (r && Array.isArray(r.stops) ? r.stops : []).filter((s) => s && s.token && Number.isFinite(s.lat) && Number.isFinite(s.lng));
const startOf = (r) => (r && r.start && Number.isFinite(r.start.lat) && Number.isFinite(r.start.lng) ? r.start : DEFAULT_START);
const serviceOf = (r, s) => 60 * (Number(s.minutes) > 0 ? Number(s.minutes) : Number(r.minutesPerHouse) || 5);
const setErr = (text) => { const n = $('#helper-err'); if (n) n.textContent = text || ''; };

function buildTrip(r) {
  const stops = validStops(r);
  const start = startOf(r);
  return {
    name: r.name || 'Caroling',
    channelId: r.channelId,
    roadTimes: false,
    start: { label: start.label, lat: start.lat, lng: start.lng },
    startLegs: stops.map((s) => estSec(start, s)),
    stops: stops.map((s) => ({ token: s.token, publicName: s.publicName || '', family: s.publicName || '', label: s.label || '', lat: s.lat, lng: s.lng, serviceSec: serviceOf(r, s), latest: null })),
    durations: tripDurations(stops),
  };
}

function ended() {
  clearTimeout(pollTimer);
  try { saveRunAccess({ ...access, state: 'removed', said: 'removed' }); } catch { /* private mode */ }
  location.replace('./lead?run');
}

async function api(body, opts = {}) {
  const d = await call({ ...body, secret: access.secret }, { signal: AbortSignal.timeout(10000), ...opts });
  if (d && d.ok === true && d.state === 'removed') { ended(); throw new Error('removed'); }
  if (!d || d.ok !== true || d.state !== 'approved') throw new Error((d && (d.error || d.state)) || 'Refused');
  return d;
}

/** A run underway on either phone (or just finished, so Undo still works). */
function liveTrack() {
  if (!run) return null;
  const p = run.progress();
  return p && p.leader && p.track && p.track.phase !== 'not-started' ? p.track : null;
}
const activeTrack = (t) => !!t && (t.phase === 'traveling' || t.phase === 'at-stop');

// ------------------------------------------------------------------ the houses list

function drawHouses() {
  const list = $('#helper-list'), empty = $('#houses-empty');
  if (!list) return;
  const stops = routeState ? validStops(routeState) : [];
  const track = liveTrack();
  const active = activeTrack(track);
  const order = track ? visitOrder(track, stops) : stops.map((s) => s.token);
  const byTok = new Map(stops.map((s) => [s.token, s]));
  const nextTok = active ? upcomingFrom(stops, track)[0] : null;
  const items = order.map((tok, i) => {
    const s = byTok.get(tok);
    if (!s) return null;
    const st = track ? (track.status[s.token] || (track.cur === s.token && track.phase !== 'finished' ? 'now' : '')) : '';
    const label = { visited: 'Sung', skipped: 'Skipped', now: 'Now' }[st] || (active && s.token === nextTok ? 'Next' : '');
    const canPick = active && !st && s.token !== nextTok;
    return { s, i, st, label, canPick, nm: stopName(s) };
  }).filter(Boolean);
  const print = items.map((x) => `${x.s.token}:${x.nm}:${x.s.label}:${x.st}:${x.label}:${x.canPick ? 1 : 0}`).join('|') + '|' + (routeState ? 1 : 0);
  if (print === lastHousesPrint) return;
  lastHousesPrint = print;
  if (empty) empty.hidden = !!items.length;
  list.replaceChildren(...items.map(({ s, i, st, label, canPick, nm }) => el('li', {
    class: `stop helper-house${st === 'visited' || st === 'skipped' ? ' done' : ''}${st === 'now' ? ' now' : ''}${st === 'visited' ? ' sung' : ''}`,
    dataset: { id: s.id, token: s.token },
  },
  el('div', { class: 'stop-row' },
    el('span', { class: 'stop-n' }, String(i + 1)),
    el('span', { class: 'stop-text' }, el('span', { class: 'stop-name' }, nm), el('span', { class: 'stop-sub' }, s.label || '')),
    label ? el('span', { class: 'stop-status' }, label) : null,
  ),
  canPick ? el('button', { type: 'button', class: 'btn go-next', onclick: () => pickNext(s.token) }, 'Go here next') : null)));
}

// ------------------------------------------------------------------ the map

function drawMap() {
  if (location.hash !== '#map' || !routeState) return;
  const box = $('#map');
  if (!box) return;
  try {
    if (!routeMap) routeMap = createRouteMap(box, {
      onPick: (id) => { pickedId = id; drawMapCard(); drawMap(); if (id && routeMap) routeMap.show(id); },
      onNote: (t) => { const n = $('#map-note'); if (n) n.textContent = t || ''; },
    });
    const stops = validStops(routeState);
    const track = liveTrack();
    const active = activeTrack(track);
    const order = track ? visitOrder(track, stops) : stops.map((s) => s.token);
    const byTok = new Map(stops.map((s) => [s.token, s]));
    const ordered = order.map((k) => byTok.get(k)).filter(Boolean);
    const start = startOf(routeState);
    const pend = active ? upcomingFrom(stops, track).map((k) => byTok.get(k)).filter(Boolean) : [];
    const fromStop = track && track.from ? byTok.get(track.from) : null;
    const curStop = track && active && track.cur ? byTok.get(track.cur) : null;
    const line = track ? [fromStop || start, curStop, ...pend].filter(Boolean) : [start, ...ordered];
    routeMap.render({
      start,
      stops: ordered.map((s, i) => ({
        id: s.id, n: i + 1, lat: s.lat, lng: s.lng, name: stopName(s), late: false,
        state: !track ? 'todo' : track.cur === s.token && track.phase !== 'finished' ? 'now' : { visited: 'done', skipped: 'skipped' }[track.status[s.token]] || 'todo',
      })),
      line: line.map((p) => ({ lat: p.lat, lng: p.lng })),
      provider: 'osrm',
      picked: pickedId,
    });
  } catch (e) { console.warn('Map:', e); }
}

function drawMapCard() {
  const box = $('#map-pick');
  if (!box) return;
  const stops = routeState ? validStops(routeState) : [];
  const s = stops.find((x) => x.id === pickedId);
  if (!s) { pickedId = null; box.hidden = true; return; }
  box.hidden = false;
  const track = liveTrack();
  const active = activeTrack(track);
  const nextTok = active ? upcomingFrom(stops, track)[0] : null;
  const st = track ? (track.status[s.token] || (track.cur === s.token && track.phase !== 'finished' ? 'now' : '')) : '';
  const name = $('#map-pick-name'), where = $('#map-pick-time'), go = $('#map-go');
  if (name) name.textContent = stopName(s);
  if (where) where.textContent = s.label || '';
  if (go) {
    go.hidden = !(active && !st && s.token !== nextTok);
    go.onclick = () => pickNext(s.token);
  }
}

function renderAll() { drawHouses(); drawMap(); drawMapCard(); }

function pickNext(token) {
  if (!run) return;
  const stops = routeState ? validStops(routeState) : [];
  const s = stops.find((x) => x.token === token);
  if (!run.pickNext(token)) return;
  toast(`Next: ${stopName(s)}`);
  renderAll();
}

// ------------------------------------------------------------------ the list and the run from the leader

function applyLatest(latest) {
  if (!latest || !latest.state || !Array.isArray(latest.state.routes) || !latest.state.routes[0]) return;
  const r = latest.state.routes[0];
  const key = [latest.id, latest.changedAt || 0, r.channelId, r.name, r.minutesPerHouse, ...(r.stops || []).map((s) => `${s.token}:${s.id}:${s.label}:${s.publicName || ''}`)].join('|');
  if (key === listKey) return;
  listKey = key;
  routeState = r;
  if (!r.channelId) { renderAll(); return; }
  if (channelId !== r.channelId) {
    if (run) { run.destroy(); run = null; }
    channelId = r.channelId;
    shared = createRunShared({ secret: access.secret, channelId, onEnded: ended });
    run = mountRun($('#run'), {
      trip: buildTrip(r), helper: true, shared, sharedPollMs: 3000,
      getPass: () => passFor(access.secret),
      onList: applyLatest,
      onDraw: () => renderAll(),
    });
  } else if (run) {
    run.update(buildTrip(r));
  }
  renderAll();
}

async function firstLoad() {
  clearTimeout(pollTimer);
  if (loading) return;
  loading = true;
  try {
    const d = await api({ a: 'get' });
    setErr('');
    loading = false;
    if (d.latest) { applyLatest(d.latest); return; }
    const root = $('#run');
    if (root && !run) root.replaceChildren(el('p', { class: 'hint' }, 'No houses yet. They show here when the leader adds them.'));
    renderAll();
  } catch (e) {
    loading = false;
    if (String(e && e.message) === 'removed') return;
    setErr('Cannot reach the server. Trying again.');
  }
  pollTimer = setTimeout(firstLoad, 4000);
}

// ------------------------------------------------------------------ tabs (Now, Houses, Map)

function setHdr() {
  const h = document.querySelector('.site-header');
  if (h) document.documentElement.style.setProperty('--hdr', `${h.offsetHeight}px`);
}

function showTab() {
  const raw = location.hash.replace('#', '');
  if (!raw) history.replaceState(null, '', '#run');
  const tab = raw === 'map' ? 'map' : raw === 'houses' ? 'houses' : 'run';
  const runView = $('#view-run'), adminView = $('#view-admin');
  if (runView) runView.hidden = tab !== 'run';
  if (adminView) adminView.hidden = tab === 'run';
  document.body.dataset.tab = tab === 'map' ? 'map' : tab === 'run' ? 'now' : 'list';
  for (const [name, id] of [['run', 'tab-now'], ['houses', 'tab-houses'], ['map', 'tab-map']]) {
    const a = document.getElementById(id);
    if (!a) continue;
    if (tab === name) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  setHdr();
  if (tab === 'houses') drawHouses();
  if (tab === 'map') { drawMap(); drawMapCard(); }
  scrollTo(0, 0);
}

const closeMapCard = () => { pickedId = null; drawMapCard(); drawMap(); };

function start() {
  const close = $('#map-close');
  if (close) close.addEventListener('click', closeMapCard);
  addEventListener('hashchange', showTab);
  addEventListener('resize', setHdr);
  document.documentElement.classList.remove('deciding');
  showTab();
  firstLoad();
}

if (!access || access.state !== 'approved') location.replace('./lead?run');
else start();
