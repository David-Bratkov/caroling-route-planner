// The leader's page (lead.html). He types a name and asks to join; David approves on his own page
// (/approve in serve.py, tailnet only); then the route opens here and stays open on this phone.
// The phone's long random secret lives in localStorage and is only ever sent in a request body.
// The last list is kept here too, so a run goes on when the server is unreachable.
import { mountRun, loadProgress } from './run.js';
import { movableSlots, moveBy } from './order.js';
import { getMatrix } from './geo.js';
import { createRouteMap } from './map.js';
import { haversineMatrix, suggestInsertion } from './optimize.js';
import { pacificTimeToMs, pacificToday } from './tz.js';
import { $, el, fmtTime, toast } from './ui.js';

const API = 'https://n8n.bratkov.digital/webhook/carol-leader';
const KEY = 'carolroute.lead';

// ================================================================== list rules (tested in node)

/**
 * David's newer list meets the leader's. His order stays once he changed it or started; sung,
 * skipped and current houses stay even if David removed them. Returns { stops, added }, where the
 * added houses are not placed yet.
 */
export function mergeList(theirs, mine, track, ownOrder) {
  if (!mine.length || (!ownOrder && !track)) return { stops: theirs, added: [] };
  const fresh = new Map(theirs.map((s) => [s.token, s]));
  const locked = (s) => !!track && (track.cur === s.token || !!track.status[s.token]);
  const have = new Set(mine.map((s) => s.token));
  return { stops: mine.filter((s) => fresh.has(s.token) || locked(s)).map((s) => fresh.get(s.token) || s), added: theirs.filter((s) => !have.has(s.token)) };
}

/** Put a new house where it adds the least driving, never before or among houses already done. */
export function placeNew(stops, house, track, start, minutes = 5) {
  const slots = movableSlots(stops, track);
  const cur = track ? stops.find((s) => s.token === track.cur) : null;
  const ahead = slots.map((i) => stops[i]);
  const pts = [cur || start, ...ahead, house];
  const m = haversineMatrix(pts);
  const n = pts.length - 1;
  const [best] = suggestInsertion({ durations: m.durations, distances: m.distances, start: 0, end: null, startTime: 0, serviceSec: pts.map(() => minutes * 60), windows: pts.map(() => null) }, pts.map((_, i) => i).slice(0, n), n, { limit: 1 });
  const before = best ? ahead[best.position - 1] : null; // the house it goes in front of
  const at = before ? stops.indexOf(before) : stops.length;
  return [...stops.slice(0, at), house, ...stops.slice(at)];
}

// ================================================================== page

let me = null; // { secret, name, state, code, ver, list, stops, own, matrix, sent }
let run = null;
let picked = null;
let routeMap = null;
let timer = null;
let pushTimer = null;
let fails = 0;
let asking = false;

const keep = () => { try { localStorage.setItem(KEY, JSON.stringify(me)); } catch { toast('This phone cannot save the route. Keep this page open.'); } };
const newSecret = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function call(body) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15000);
  try {
    const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, secret: me.secret }), signal: ctrl.signal, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!r.ok) throw new Error('offline');
    return await r.json();
  } finally { clearTimeout(t); }
}

function show(id) { for (const x of ['ask', 'wait', 'route']) $('#' + x).hidden = x !== id; }
const track = () => { const t = me.list && loadProgress(me.list.channelId).track; return t && t.phase !== 'not-started' ? t : null; };
const active = () => { const t = track(); return !!t && (t.phase === 'traveling' || t.phase === 'at-stop'); };

// ------------------------------------------------------------------ asking

function showAsk(say) {
  closeRoute();
  $('#ask-say').textContent = say || 'Type your name and ask to join. David lets you in.';
  if (!$('#ask-name').value) $('#ask-name').value = me ? me.name : '';
  show('ask');
}

async function onAsk(e) {
  e.preventDefault();
  if (asking) return;
  const name = $('#ask-name').value.replace(/\s+/g, ' ').trim();
  const err = $('#ask-error');
  err.textContent = '';
  if (!name) { err.textContent = 'Type your name first.'; $('#ask-name').focus(); return; }
  asking = true;
  $('#ask-btn').textContent = 'Asking';
  me = { secret: (me && me.secret) || newSecret(), name, state: 'new' };
  keep();
  try {
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    const d = await call({ a: 'ask', name });
    if (d.ok) handle(d);
    else err.textContent = d.error === 'busy' ? 'Too many people are asking right now. Tell David, then try again.' : 'That did not work. Try again.';
  } catch { err.textContent = 'No connection. Try again.'; }
  asking = false;
  $('#ask-btn').textContent = 'Ask to join';
}

// ------------------------------------------------------------------ talking to the server

function next(ms) { clearTimeout(timer); timer = setTimeout(check, ms); }

async function check() {
  if (!me || me.state === 'new' || document.hidden) return;
  try {
    const d = await call({ a: 'get', have: me.ver || 0, first: !me.list });
    if (!d.ok) throw new Error(d.error);
    fails = 0;
    handle(d);
  } catch {
    fails++;
    if (me.state === 'waiting') $('#wait-hint').textContent = 'No connection. Still trying.';
    next(Math.min(60000, 5000 * fails));
  }
}

const ENDED = {
  closed: 'Someone is already leading. If that should be you, tell David, then ask again.',
  declined: 'David did not approve this request. You can ask again.',
  removed: 'Your access was removed. If that is a mistake, tell David, then ask again.',
  none: 'Type your name and ask to join. David lets you in.',
  over: 'Caroling is over. Thank you for leading!',
};

function handle(d) {
  if (d.state === 'approved') {
    const first = me.state !== 'approved';
    me.state = 'approved';
    if (d.list) takeList(d.list, d.ver, d.lead);
    keep();
    if (first || $('#route').hidden) openRoute();
    next(20000);
    return;
  }
  if (d.state === 'waiting') {
    me.state = 'waiting';
    me.code = d.code;
    keep();
    showWait();
    next(4000);
    return;
  }
  // The server itself said no, so the addresses leave this phone.
  if (!ENDED[d.state] || (d.state === 'none' && me.list)) { next(60000); return; } // it forgot us: carry on
  if (me.list) { try { localStorage.removeItem('carolroute.go.' + me.list.channelId); } catch { /* ignore */ } }
  me = { secret: me.secret, name: me.name, state: 'new' };
  showAsk(ENDED[d.state]);
  keep();
}

function showWait() {
  $('#wait-code').textContent = me.code || '';
  $('#wait-hint').textContent = 'David sees the same code. You can close this page and come back.';
  show('wait');
}

/** Send his order and progress, soon. Failing is fine: it is retried and nothing waits for it. */
function push(ms = 1500) {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(async () => {
    if (!me || me.state !== 'approved' || !me.list) return;
    const t = loadProgress(me.list.channelId).track;
    const data = { channelId: me.list.channelId, order: me.stops.map((s) => s.token), track: t ? { ...t, history: [] } : null };
    const now = JSON.stringify(data);
    if (now === me.sent) return;
    try {
      const d = await call({ a: 'put', data });
      if (d.ok) { me.sent = now; keep(); } else check();
    } catch { push(30000); }
  }, ms);
}

// ------------------------------------------------------------------ the list

function takeList(list, ver, lead) {
  const old = me.list;
  const usable = list.stops.filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lng));
  if (!old && lead && lead.channelId === list.channelId) { // another phone led before: go on from there
    const rank = new Map(lead.order.map((t, i) => [t, i]));
    me.stops = usable.filter((s) => rank.has(s.token)).sort((a, b) => rank.get(a.token) - rank.get(b.token));
    me.own = true;
    if (lead.track && usable.some((s) => s.token === lead.track.cur) && !loadProgress(list.channelId).track) {
      try { localStorage.setItem('carolroute.go.' + list.channelId, JSON.stringify({ leader: true, track: lead.track })); } catch { /* private mode */ }
    }
  }
  const going = old && active();
  // A run underway keeps its live channel, so families keep following the same page.
  me.list = { ...list, stops: undefined, channelId: going ? old.channelId : list.channelId };
  me.ver = ver;
  const t = track();
  const { stops, added } = mergeList(usable, me.stops || [], t, me.own);
  me.stops = added.reduce((all, s) => placeNew(all, s, t, startOf(), list.minutesPerHouse), stops);
  if (old && added.length) toast(`David added ${added.length} house${added.length === 1 ? '' : 's'}`);
  refresh(old && old.channelId !== me.list.channelId);
  push();
}

const startOf = () => (me.list.start && Number.isFinite(me.list.start.lat) ? me.list.start : me.stops[0] || { lat: 45.4088454, lng: -122.627944, label: '' });
const nameOf = (s) => s.publicName || String(s.label).split(',')[0];
const ptKey = (p) => `${p.lat},${p.lng}`;

function latestMs(hhmm) {
  if (!/^\d\d:\d\d/.test(hhmm || '')) return null;
  const now = Date.now();
  const t = pacificTimeToMs(hhmm, pacificToday(now));
  return t < now - 6 * 3600e3 ? pacificTimeToMs(hhmm, pacificToday(t + 30 * 3600e3)) : t;
}

function trip() {
  const pts = [startOf(), ...me.stops];
  const m = me.matrix;
  const at = m ? pts.map((p) => m.keys.indexOf(ptKey(p))) : [-1];
  const road = at.every((i) => i >= 0);
  const D = road ? at.map((a) => at.map((b) => m.durations[a][b])) : haversineMatrix(pts).durations;
  const each = Number(me.list.minutesPerHouse) || 5;
  return {
    name: me.list.name || 'Caroling', channelId: me.list.channelId, roadTimes: road, start: startOf(), startLegs: me.stops.map((_, i) => D[0][i + 1]),
    stops: me.stops.map((s) => ({ token: s.token, publicName: nameOf(s), label: s.label, lat: s.lat, lng: s.lng, serviceSec: 60 * (Number(s.minutes) || each), latest: latestMs(s.latest) })),
    durations: me.stops.map((_, i) => me.stops.map((__, j) => D[i + 1][j + 1])),
  };
}

/** Road times, when they are missing for a house. Straight-line guesses are used until then. */
let roads = '';
async function getRoads() {
  const pts = [startOf(), ...me.stops];
  const keys = pts.map(ptKey);
  if (me.matrix && keys.every((k) => me.matrix.keys.includes(k))) return;
  const want = keys.slice().sort().join(';');
  if (roads === want) return;
  roads = want;
  try {
    const m = await getMatrix(pts, { provider: 'osrm' });
    if (roads !== want || !me.list) return;
    me.matrix = { keys, durations: m.durations };
    keep();
    refresh();
  } catch { setTimeout(() => { if (roads === want) roads = ''; }, 60000); }
}

function refresh(newChannel) {
  if ($('#route').hidden || !me.list) return;
  if (newChannel && run) { run.destroy(); run = null; }
  if (me.stops.length) {
    if (run) run.update(trip());
    else run = mountRun($('#run'), { trip: trip(), onChange: () => { drawList(); push(); }, onReorder });
    getRoads();
  } else $('#run').replaceChildren(el('p', { class: 'lead-say' }, 'No houses yet. They show up here when David adds them.'));
  drawList();
}

function onReorder(tokens) {
  const rank = new Map(tokens.map((t, i) => [t, i]));
  me.stops.sort((a, b) => rank.get(a.token) - rank.get(b.token));
  me.own = true;
  keep();
}

function openRoute() {
  show('route');
  if (!me.list) { $('#run').replaceChildren(el('p', { class: 'lead-say' }, 'You are in. No houses yet, they show up here when David adds them.')); return; }
  refresh();
}

function closeRoute() {
  clearTimeout(timer);
  clearTimeout(pushTimer);
  if (run) { run.destroy(); run = null; }
  $('#run').replaceChildren();
  $('#lead-list').replaceChildren();
  picked = null;
}

function drawList() {
  if (!me.list || $('#houses').hidden) return;
  const t = track();
  const ahead = new Map(run && t ? run.schedule().map((x) => [x.tok, x]) : []);
  const slots = movableSlots(me.stops, t);
  $('#lead-list').replaceChildren(...me.stops.map((s, i) => {
    const st = t ? { visited: 'Sung', skipped: 'Skipped' }[t.status[s.token]] || (t.cur === s.token && t.phase !== 'finished' ? 'Now' : '') : '';
    const time = ahead.get(s.token);
    const li = el('li', { class: `stop${st === 'Sung' || st === 'Skipped' ? ' done' : ''}` },
      el('button', { type: 'button', class: 'stop-main', 'aria-pressed': String(picked === s.token), onclick: () => { picked = picked === s.token ? null : s.token; drawList(); if (picked && routeMap) routeMap.show(picked); } },
        el('span', { class: 'stop-n' }, String(i + 1)),
        el('span', { class: 'stop-text' }, el('span', { class: 'stop-name' }, nameOf(s)), el('span', { class: 'stop-sub' }, s.publicName ? s.label : String(s.label).split(', ').slice(1).join(', '))),
        el('span', { class: 'stop-time' }, st || (time ? fmtTime(time.arrive) : ''))));
    if (picked === s.token) li.dataset.on = '1';
    return li;
  }));
  const i = me.stops.findIndex((s) => s.token === picked);
  const at = slots.indexOf(i);
  $('#move-name').textContent = i < 0 ? 'Tap a house to move it' : `${i + 1}. ${nameOf(me.stops[i])}${at < 0 ? ', stays where it is' : ''}`;
  for (const [id, off] of [['#move-up', at <= 0], ['#move-down', at < 0 || at === slots.length - 1]]) { $(id).hidden = i < 0; $(id).setAttribute('aria-disabled', String(off)); }
  drawMap();
}

/** The picture of the list. It may fail to load; nothing else depends on it. */
function drawMap() {
  try {
    if (!routeMap) routeMap = createRouteMap($('#map'), { onPick: (token) => { picked = token; drawList(); showPicked(); }, onNote: (t) => { $('#map-note').textContent = t; } });
    const t = track();
    const by = new Map(me.stops.map((s) => [s.token, s]));
    const line = t ? [by.get(t.from) || startOf(), by.get(t.cur), ...movableSlots(me.stops, t).map((i) => me.stops[i])].filter(Boolean) : [startOf(), ...me.stops];
    routeMap.render({
      start: startOf(), picked, provider: 'osrm', line: line.map((p) => ({ lat: p.lat, lng: p.lng })),
      stops: me.stops.map((s, i) => ({
        id: s.token, n: i + 1, lat: s.lat, lng: s.lng, name: nameOf(s), late: false,
        state: !t ? 'todo' : { visited: 'done', skipped: 'skipped' }[t.status[s.token]] || (t.cur === s.token ? 'now' : 'todo'),
      })),
    });
  } catch (e) { console.warn('Map:', e); }
}

/** Scroll the picked row into the gap between the map and the bottom bar. */
function showPicked() {
  const li = $('#lead-list [data-on]');
  if (!li) return;
  const map = $('.lead-map');
  const top = getComputedStyle(map).position === 'sticky' ? map.getBoundingClientRect().bottom : 0;
  const r = li.getBoundingClientRect(), bottom = $('.move-bar').getBoundingClientRect().top;
  if (r.top < top + 6) scrollBy(0, r.top - top - 6); else if (r.bottom > bottom - 6) scrollBy(0, r.bottom - bottom + 6);
}

function move(dir) {
  const s = me.stops.find((x) => x.token === picked);
  // order.js finds houses by id; here a house is known by its token.
  const got = s && moveBy(me.stops.map((x) => ({ id: x.token, token: x.token })), track(), picked, dir);
  if (!got) return;
  const by = new Map(me.stops.map((x) => [x.token, x]));
  me.stops = got.map((x) => by.get(x.token));
  me.own = true;
  keep();
  refresh();
  push();
  showPicked();
}

function tab(name) {
  $('#run').hidden = name !== 'run';
  $('#houses').hidden = name !== 'houses';
  $('#tab-run').setAttribute('aria-pressed', String(name === 'run'));
  $('#tab-houses').setAttribute('aria-pressed', String(name === 'houses'));
  drawList();
  scrollTo(0, 0);
}

function boot() {
  try { me = JSON.parse(localStorage.getItem(KEY)); } catch { me = null; }
  if (!me || typeof me.secret !== 'string') me = null;
  $('#ask').addEventListener('submit', onAsk);
  $('#tab-run').addEventListener('click', () => tab('run'));
  $('#tab-houses').addEventListener('click', () => tab('houses'));
  $('#move-up').addEventListener('click', () => move(-1));
  $('#move-down').addEventListener('click', () => move(1));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  $('#map-all').addEventListener('click', () => { if (routeMap) routeMap.showAll(); });
  addEventListener('online', check);
  setInterval(() => { if (!document.hidden) drawList(); }, 30000);
  if (!me || me.state === 'new') { showAsk(); return; }
  if (me.state === 'approved') openRoute(); else showWait();
  check();
  if (me.state === 'approved') push(3000);
}

if (typeof document !== 'undefined' && document.body && document.body.dataset.page === 'lead') boot();
