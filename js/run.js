// Carol Route: the RUN screen, shared by the organizer page (index.html#run) and the caroler
// group link (go.html). One tap per house: "Next house" marks this one sung and goes straight to the
// next, "Finish" ends the last one. There is no question in between, so a second tap right after is
// ignored and "Undo" takes back the last tap: house, marks and what the carolers see. "Get directions"
// is the only thing that opens a maps app. After "Finish", houses added later get "Carry on".
//
// trip = { name, channelId, roadTimes, start {label,lat,lng} (the church by default),
//          startLegs [seconds from the start to each stop], stops: [{ token, publicName, label,
//          lat, lng, serviceSec, latest (epoch ms|null) }], durations (seconds, stop x stop) }
// The first leg is start to house 1; a GPS fix after Start refines it if they left elsewhere.
//
// Progress lives in localStorage per channel ('carolroute.go.<channelId>'), keyed by stop token,
// so a reload resumes and the organizer can reorder or add houses mid-run.
// Arrival happens by itself and only changes what the carolers see ("singing here"): by GPS (within
// 80 m) when location works, otherwise once the ETA has passed. It never marks a house sung. The live page (display.html) gets the current and next house via live.js.
import { readAccess, passFor } from './access.js';
import { buildStatus, isStale, publishStatus, subscribe } from './live.js';
import * as store from './store.js';
import { el, fmtTime, toast, copyText, metersBetween, carolLink } from './ui.js';
import { PRIVATE } from './config.js';
import { canCarryOn, isOldRun } from './order.js';
import { showCalls } from './phonebook.js';
import { pacificToday, msToPacificHHMM } from './tz.js';

const ARRIVE_M = 80;
const FIRST_LEG_SEC = 600; // drive to a first house when neither the start nor location is known
const GPS_WAIT_MS = 20000; // no answer from location this long: fall back to ETA-based arrival
const REPUBLISH_MS = 60000;
const MIN_DRIVE_MS = 60000; // no arrival by itself sooner: still parked at the last house, or the next one is close by
const TAP_AGAIN_MS = 1500; // a second tap on the big button (double tap, pocket) is ignored this long
const UNDO_AGAIN_MS = 600;
const NO_LOCATION_MS = 12 * 3600e3; // location was refused: do not ask again for this long

const IS_IOS = typeof navigator !== 'undefined' && (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
/** Maps apps find the door best from the full address; pins and partial addresses use the point. */
const dest = (p) => {
  const a = p.address || p.label || '';
  return /^\d+\S*\s.*\b\d{5}$/.test(a) ? encodeURIComponent(a) : `${p.lat},${p.lng}`;
};
export const NAV_APPS = {
  apple: { name: 'Apple Maps', url: (p) => `https://maps.apple.com/?daddr=${dest(p)}&dirflg=d` },
  google: { name: 'Google Maps', url: (p) => `https://www.google.com/maps/dir/?api=1&destination=${dest(p)}&travelmode=driving` },
  waze: { name: 'Waze', url: (p) => `https://waze.com/ul?ll=${p.lat},${p.lng}&navigate=yes` },
};
export const navApp = () => { const p = store.getPrefs().navApp; return NAV_APPS[p] ? p : (IS_IOS ? 'apple' : 'google'); };

// ------------------------------------------------------------------ progress storage

const progressKey = (c) => 'carolroute.go.' + c;

export function loadProgress(channelId) {
  try {
    const p = JSON.parse(localStorage.getItem(progressKey(channelId)));
    if (p && p.track && p.track.status && !Array.isArray(p.track.status) && typeof p.track.phase === 'string' && !isOldRun(p.track)) return { leader: !!p.leader, track: p.track, ...(Number.isFinite(p.sharedAt) ? { sharedAt: p.sharedAt } : {}) };
  } catch { /* ignore */ }
  return { leader: false, track: null };
}

function saveProgress(channelId, p) {
  try { localStorage.setItem(progressKey(channelId), JSON.stringify(p)); } catch { /* private mode */ }
}

export function runActive(channelId) {
  const p = loadProgress(channelId);
  return !!(p.leader && p.track && (p.track.phase === 'traveling' || p.track.phase === 'at-stop'));
}

/** Rough drive seconds from straight-line distance (1.3 road factor, 30 km/h). */
export const estSec = (a, b) => Math.round((metersBetween(a, b) * 1.3) / (30000 / 3600));

/** The route's saved date and start time for a Start tap at ms: Pacific "YYYY-MM-DD" and "HH:MM". */
export const startStamp = (ms = Date.now()) => ({ date: pacificToday(ms), time: msToPacificHHMM(ms) });

/** Travel matrix for a trip when only consecutive legs are known (the group link). */
export function tripDurations(stops, legSecs = []) {
  return stops.map((a, i) => stops.map((b, j) => {
    if (i === j) return 0;
    if (j === i + 1 && Number.isFinite(legSecs[j])) return legSecs[j];
    return estSec(a, b);
  }));
}

/** Pending tokens after the current house, in visiting order ("Go here next" first). */
export function upcomingFrom(stops, t) {
  const pend = (s) => !t.status[s.token] && s.token !== t.cur;
  const byTok = new Map(stops.map((s) => [s.token, s]));
  if (Array.isArray(t.order) && t.order.length) {
    const out = [];
    for (const k of t.order) { const s = byTok.get(k); if (s && pend(s) && !out.includes(k)) out.push(k); }
    for (const s of stops) if (pend(s) && !out.includes(s.token)) out.push(s.token);
    return out;
  }
  const ci = stops.findIndex((s) => s.token === t.cur);
  return [...stops.slice(ci + 1), ...stops.slice(0, Math.max(0, ci))].filter(pend).map((s) => s.token);
}

/** Houses in the order they are visited: sung/skipped, current, then the ones still to go. */
export function visitOrder(track, stops) {
  if (!track || !track.status || track.phase === 'not-started') return stops.map((s) => s.token);
  const done = stops.filter((s) => track.status[s.token]).map((s) => s.token);
  const cur = track.phase === 'finished' ? null : stops.find((s) => s.token === track.cur && !track.status[s.token]);
  const rest = track.phase === 'finished' ? [] : upcomingFrom(stops, track);
  return [...done, ...(cur ? [cur.token] : []), ...rest];
}

/**
 * Did they get to the house without a tap? The time they did, or null. gps: location works; silent: it does not answer. */
export function arrivedAt(t, now, { gps, silent, near, planned }) {
  if (t.phase !== 'traveling' || now - t.since < MIN_DRIVE_MS) return null;
  if (gps) return near ? now : null;
  const at = Math.max(planned, t.since + MIN_DRIVE_MS);
  return silent && now >= at ? at : null;
}

// ------------------------------------------------------------------ the screen

export function mountRun(root, opts = {}) {
  let trip = opts.trip;
  let prog = loadProgress(trip.channelId);
  const helper = !!opts.helper; // Tim's run-only page: just Next house, Undo and the houses/map
  const co = !!opts.shared || helper; // two phones may tap: the newest tap wins
  if (helper) prog = { ...prog, leader: true };
  let follow = null; // latest status from the channel
  const sentAt = new Set();
  let lastSentAt = 0;
  let lastPub = 0;
  let newestPub = 0;
  let unsent = false; // the newest status has not reached the carolers yet
  let foreign = false;
  let watchId = null;
  let gps = typeof navigator !== 'undefined' && 'geolocation' in navigator && !(Date.now() - store.getPrefs().noLocation < NO_LOCATION_MS) ? 'unknown' : 'off'; // unknown | ok | off
  let gpsAskedAt = 0;
  let noAutoFor = null; // token: an arrival there was undone, so do not re-detect it
  let wakeLock = null;
  const viewOnly = !!opts.viewOnly; // David's host page: shows a run, never sends or decides anything
  let clearing = false; // "Start over" asks once before the marks go
  let mainFrom = 0, undoFrom = 0, waking = null; // the big button and Undo count again from these times
  let lastHere = null;

  // ---- DOM (built once)
  const dirMain = el('a', { class: 'btn run-dir', target: '_blank', rel: 'noopener', id: 'run-dir' }, 'Get directions');
  const dirAlt = el('p', { class: 'run-alt' });
  const copyRow = el('div', { class: 'copy-row' },
    el('button', { type: 'button', class: 'btn', id: 'run-copy-addr', onclick: () => copy(ui.addr.textContent, 'Address copied') }, 'Copy address'),
    opts.onPlan || helper ? null : el('button', { type: 'button', class: 'btn', id: 'run-copy-live', onclick: () => copy(carolLink(trip.channelId), 'Link copied') }, 'Copy live link'));
  const moreRow = el('details', { class: 'run-more' }, el('summary', {}, 'Copy address, other map apps'), dirAlt, copyRow);
  const copy = async (text, done) => toast((await copyText(text)) ? done : 'Could not copy');
  const undoBtn = el('button', { type: 'button', class: 'btn run-undo', id: 'run-undo', hidden: true }, 'Undo');
  const resetBtn = el('button', { type: 'button', class: 'btn run-reset', id: 'run-reset', hidden: true }, 'Start over');
  const ui = {
    top: el('p', { class: 'run-top' }),
    label: el('p', { class: 'run-label' }),
    name: el('h2', { class: 'run-name', id: 'run-name' }),
    addr: el('p', { class: 'run-addr' }),
    eta: el('p', { class: 'run-eta', id: 'run-eta' }),
    call: el('div', { class: 'run-call' }), // empty: takes no room
    then: el('p', { class: 'run-then' }),
    main: el('button', { type: 'button', class: 'btn btn-primary btn-huge run-main', id: 'run-main' }),
    undo: undoBtn,
    reset: resetBtn,
    undoBar: el('div', { class: 'run-undo-bar' }, undoBtn, resetBtn),
    links: el('p', { class: 'run-links' }),
    chan: el('p', { class: 'chan run-chan', id: 'run-chan' }, el('span', { class: 'dot', 'aria-hidden': 'true' }), el('span', { class: 'chan-text' }, '')),
  };
  root.innerHTML = '';
  root.append(
    ui.top,
    el('article', { class: 'run-card', 'aria-live': 'polite' }, ui.label, ui.name, ui.addr, ui.eta, dirMain, ui.call, moreRow),
    el('div', { class: 'run-do' }, ui.then, ui.main),
    ui.links,
    ui.chan,
    ui.undoBar,
  );
  /** opts.phones: only the leader's planner has it. */
  const showPhones = (s) => showCalls(ui.call, (s && opts.phones && opts.phones(s.token)) || []);
  ui.main.addEventListener('click', () => {
    ui.call.callsAt = Date.now(); // a double tap on the big button must never call: the screen moves under the finger
    if (expire()) { render(); return; }
    if (Date.now() < mainFrom) return;
    const k = ui.main.dataset.act;
    if (k === 'plan') { if (opts.onPlan) opts.onPlan(); return; }
    if (k === 'clear') { clearRun(); hold(); return; }
    act(k);
  });
  ui.undo.addEventListener('click', () => { if (Date.now() >= undoFrom) act('undo'); });
  ui.reset.addEventListener('click', () => { clearing = true; render(); });
  dirAlt.addEventListener('click', (e) => { const a = e.target.closest('a[data-app]'); if (a) { store.setPref('navApp', a.dataset.app); setTimeout(render, 0); } });

  // ---- model helpers
  const idx = () => new Map(trip.stops.map((s, i) => [s.token, i]));
  const byTok = (tok) => trip.stops.find((s) => s.token === tok) || null;
  const nameOf = (s) => (s && (s.publicName || s.label)) || 'Next house';
  const leg = (t, from, to) => {
    const m = idx();
    if (!from) {
      if (t.firstFixed && t.firstFor === to && Number.isFinite(t.firstLegSec)) return t.firstLegSec;
      const b = m.get(to);
      const v = b == null || !trip.startLegs ? null : trip.startLegs[b];
      if (Number.isFinite(v)) return v;
      return trip.start && b != null ? estSec(trip.start, trip.stops[b]) : FIRST_LEG_SEC;
    }
    const a = m.get(from), b = m.get(to);
    if (a == null || b == null) return 0;
    const v = trip.durations && trip.durations[a] ? trip.durations[a][b] : null;
    return Number.isFinite(v) ? v : estSec(trip.stops[a], trip.stops[b]);
  };
  const svc = (s) => (s && Number.isFinite(s.serviceSec) ? s.serviceSec : 300);
  /** Pending houses after the current one, in visiting order. */
  const upcoming = (t) => upcomingFrom(trip.stops, t);
  /** Schedule from now: [{tok, arrive, depart, late}], starting with the current house. */
  function remaining(t, now = Date.now()) {
    if (!t || (t.phase !== 'traveling' && t.phase !== 'at-stop')) return [];
    const out = [];
    const c = byTok(t.cur);
    let clock;
    if (t.phase === 'at-stop') {
      clock = Math.max(now, t.since + svc(c) * 1000);
      out.push({ tok: t.cur, arrive: t.since, depart: clock, here: true });
    } else {
      const arrive = Math.max(now, plannedArrive(t));
      clock = arrive + svc(c) * 1000;
      out.push({ tok: t.cur, arrive, depart: clock, late: !!(c && c.latest && arrive > c.latest) });
    }
    let prev = t.cur;
    for (const tok of upcoming(t)) {
      const s = byTok(tok);
      const arrive = clock + leg(t, prev, tok) * 1000;
      clock = arrive + svc(s) * 1000;
      out.push({ tok, arrive, depart: clock, late: !!(s.latest && arrive > s.latest) });
      prev = tok;
    }
    return out;
  }
  const plannedArrive = (t) => t.since + leg(t, t.from, t.cur) * 1000;
  const running = () => !!(prog.track && (prog.track.phase === 'traveling' || prog.track.phase === 'at-stop'));
  const isLeading = () => prog.leader && running();

  function previewDone(now = Date.now()) {
    let clock = now, prev = null;
    const t = {};
    trip.stops.forEach((s) => { clock += leg(t, prev, s.token) * 1000 + svc(s) * 1000; prev = s.token; });
    return clock;
  }

  // ---- publishing
  /** Every house in the leader's own order: the name, and which one is the current house. Nothing else. */
  function routeList(t) {
    const on = t.phase === 'traveling' || t.phase === 'at-stop';
    return visitOrder(t, trip.stops).map(byTok).filter(Boolean).map((s) => ({ name: s.family || '', state: on && s.token === t.cur ? 'now' : 'todo' }));
  }

  /** Once finished: the houses they sang at, in the order they were marked, for the carolers' map. */
  function pathTaken(t) {
    if (t.phase !== 'finished') return undefined;
    const sung = Object.keys(t.status).filter((k) => t.status[k] === 'visited').map(byTok).filter(Boolean);
    return { start: trip.start, stops: sung.map((s) => ({ name: s.family || '', lat: s.lat, lng: s.lng })) };
  }

  function publicStatus(t = prog.track) {
    const now = Date.now();
    const visited = trip.stops.filter((s) => t.status[s.token] === 'visited');
    let list = visited, ci = -1, etaNextMs;
    if (t.phase === 'traveling' || t.phase === 'at-stop') {
      list = [...visited, byTok(t.cur), ...upcoming(t).map(byTok)].filter(Boolean);
      ci = visited.length;
      const rem = remaining(t, now);
      const target = t.phase === 'traveling' ? rem[0] : rem[1];
      if (target) etaNextMs = Math.max(0, target.arrive - now);
    } else if (t.phase === 'not-started') list = trip.stops;
    return buildStatus({
      routeName: trip.name,
      stops: list.map((s) => ({ token: s.token, publicLabel: s.publicName, address: s.label, lat: s.lat, lng: s.lng })),
      currentIndex: ci, state: t.phase, etaNextMs, route: routeList(t), path: pathTaken(t), sinceMs: t.phase === 'at-stop' ? t.since : undefined, now,
    });
  }

  const leaderPass = opts.getPass || (() => { const a = readAccess(); return a && a.state === 'approved' ? passFor(a.secret) : null; });

  const mayLead = () => PRIVATE || !!leaderPass(); // on the public address only an approved phone

  async function publish() {
    if (viewOnly || !prog.leader || !prog.track) return;
    lastPub = Date.now();
    unsent = true;
    setChan('connecting', 'Sending update...');
    try {
      const st = publicStatus();
      sentAt.add(st.updatedAt);
      newestPub = st.updatedAt;
      const res = await publishStatus(trip.channelId, st, { getPass: leaderPass() });
      if (!res.ok) { setChan('offline', 'Update not sent yet. Retrying.'); return; }
      lastSentAt = Date.now();
      if (st.updatedAt === newestPub) unsent = false;
      setChan('live', `Families updated ${fmtTime(lastSentAt)}`);
    } catch (e) {
      setChan('offline', 'Could not send: ' + e.message);
    }
  }

  // Before the start the carolers see the planned order. Only the approved leader's phone sends it, only after
  // the live status was heard, and never over a run (or the end of one) that is still showing.
  let heardAt = 0, planSent = '', planAt = 0;
  async function publishPlan() {
    const t = prog.track, pass = leaderPass();
    if (viewOnly || opts.helper || !pass || !trip.stops.length || (t && t.phase !== 'not-started')) return;
    if (!heardAt || Date.now() - heardAt < 6000) return;
    if (follow && follow.state !== 'not-started' && !isStale(follow)) return;
    const st = publicStatus({ phase: 'not-started', status: {} });
    const key = JSON.stringify(st.route);
    if (key === planSent && Date.now() - planAt < 10 * 60000) return;
    planSent = key; planAt = Date.now();
    sentAt.add(st.updatedAt);
    try { if (!(await publishStatus(trip.channelId, st, { getPass: pass })).ok) planSent = ''; } catch { planSent = ''; }
  }

  function setChan(kind, text) {
    ui.chan.dataset.state = kind;
    ui.chan.lastChild.textContent = text;
  }

  // ---- directions
  function setTarget(s) {
    const ok = s && Number.isFinite(s.lat);
    dirMain.hidden = !ok;
    dirAlt.hidden = !ok;
    if (!ok) return;
    const pref = navApp();
    dirMain.href = NAV_APPS[pref].url(s);
    dirMain.textContent = 'Get directions';
    dirMain.setAttribute('aria-label', `Directions to ${nameOf(s)} in ${NAV_APPS[pref].name}`);
    dirAlt.innerHTML = '';
    Object.keys(NAV_APPS).filter((k) => k !== pref).forEach((k, i) => {
      dirAlt.append(el('a', { href: NAV_APPS[k].url(s), target: '_blank', rel: 'noopener', dataset: { app: k } }, NAV_APPS[k].name));
    });
  }

  // ---- actions
  /** The screen just moved on: the big button waits a moment. Kept here, so a redraw does not end it. */
  function hold(undoWait = UNDO_AGAIN_MS) {
    mainFrom = Date.now() + TAP_AGAIN_MS;
    undoFrom = Date.now() + undoWait;
    ui.main.setAttribute('aria-disabled', 'true');
    clearTimeout(waking);
    waking = setTimeout(() => ui.main.setAttribute('aria-disabled', 'false'), TAP_AGAIN_MS);
  }
  /** The last step that can be taken back: its house must still be on the list. */
  const lastStep = (t) => t.history.filter((h) => byTok(h.cur)).pop();

  /** at: only for an arrival that was noticed, not tapped; that is not a step to undo. */
  function act(kind, at) {
    clearing = false;
    const now = Date.now();
    let t = prog.track;
    if (kind === 'start') {
      if (!trip.stops.length) return;
      t = { phase: 'traveling', cur: trip.stops[0].token, from: null, since: now, firstLegSec: null, firstFor: null, firstFixed: false, status: {}, history: [] };
      prog = { ...prog, leader: true, track: t };
      foreign = false;
      noAutoFor = null;
      if (opts.onStart) opts.onStart({ ...startStamp(now), at: now }); // the route's plan follows this moment, whatever date/time it held
      hold();
    } else {
      if (!t || !prog.leader) return;
      if (kind === 'undo') {
        const prev = lastStep(t);
        if (!prev) return;
        noAutoFor = t.phase === 'at-stop' && prev.phase === 'traveling' && prev.cur === t.cur ? t.cur : null;
        Object.assign(t, prev, { history: t.history.slice(0, t.history.lastIndexOf(prev)) });
        if (!('order' in prev)) delete t.order;
        hold(TAP_AGAIN_MS);
      } else {
        const snap = JSON.parse(JSON.stringify({ ...t, history: undefined }));
        if (kind === 'arrive') {
          if (t.phase !== 'traveling') return;
          if (at == null) t.history.push(snap);
          t.phase = 'at-stop';
          t.since = Math.min(now, at ?? now);
        } else if (kind === 'carry' ? carry() : (kind === 'next' || kind === 'skip') && isLeading()) {
          t.history.push(snap);
          const nx = upcoming(t)[0], prevCur = t.cur;
          if (kind !== 'carry') {
            t.status[t.cur] = kind === 'next' ? 'visited' : 'skipped';
            if (kind === 'next' || t.phase === 'at-stop') t.from = t.cur;
          }
          noAutoFor = null;
          if (!nx) { t.phase = 'finished'; delete t.order; }
          else {
            t.phase = 'traveling'; t.cur = nx;
            if (Array.isArray(t.order)) {
              t.order = t.order.filter((k) => k !== nx && k !== prevCur && !t.status[k]);
              if (!t.order.length) delete t.order;
            }
          }
          t.since = now;
          hold();
        } else return;
        if (t.history.length > 50) t.history.shift();
      }
    }
    commit();
  }

  function commit() {
    saveProgress(trip.channelId, prog);
    render();
    publish();
    syncSensors();
    shareChanged();
    if (opts.onChange) opts.onChange(prog);
  }

  /** Forget a run that finished long ago, also when the page stayed open since. True when it just did. */
  function expire() {
    if (!isOldRun(prog.track)) return false;
    prog = { leader: false, track: null };
    clearing = false;
    return true;
  }
  /** Back to not started: no marks. Returns the old progress for Undo. */
  function clearRun() {
    const old = JSON.parse(JSON.stringify(prog));
    clearing = false;
    if (prog.track) { const t = { ...prog.track, phase: 'not-started', status: {}, history: [] }; delete t.order; prog.track = t; saveProgress(trip.channelId, prog); publish(); shareChanged(); }
    syncSensors();
    render();
    if (opts.onChange) opts.onChange(prog);
    return old;
  }
  const carry = () => prog.leader && canCarryOn(prog.track, trip.stops);

  /** Become the leader, picking up where the live status says the group is. */
  function takeOver() {
    const s = follow;
    const now = Date.now();
    const t = { phase: 'not-started', cur: trip.stops[0].token, from: null, since: now, firstLegSec: null, firstFor: null, firstFixed: false, status: {}, history: [] };
    if (s && s.state !== 'not-started') {
      const away = s.away || {};
      if (s.state === 'finished') { t.phase = 'finished'; trip.stops.forEach((x) => { t.status[x.token] = 'visited'; }); }
      else {
        t.phase = s.state;
        if (s.current && byTok(s.current.token)) t.cur = s.current.token;
        trip.stops.forEach((x) => { if (!(x.token in away) && x.token !== t.cur) t.status[x.token] = 'visited'; });
        const ci = trip.stops.findIndex((x) => x.token === t.cur);
        for (let i = ci - 1; i >= 0; i--) if (t.status[trip.stops[i].token] === 'visited') { t.from = trip.stops[i].token; break; }
        const eta = s.current && s.current.eta;
        if (t.phase === 'traveling' && eta) {
          if (t.from) t.since = eta - leg(t, t.from, t.cur) * 1000;
          else { t.firstLegSec = Math.max(0, (eta - now) / 1000); t.firstFor = t.cur; t.firstFixed = true; }
        }
      }
    }
    prog = { ...prog, leader: true, track: t };
    foreign = false;
    saveProgress(trip.channelId, prog);
    render();
    if (t.phase !== 'not-started') publish();
    syncSensors();
    toast('This phone leads now.');
  }

  function stepDown() {
    prog.leader = false;
    foreign = false;
    saveProgress(trip.channelId, prog);
    syncSensors();
    render();
  }

  // ---- arrival: GPS, or the ETA passing
  function onPos(pos) {
    gps = 'ok';
    const t = prog.track;
    if (!isLeading() || t.phase !== 'traveling') return;
    const s = byTok(t.cur);
    if (!s || !Number.isFinite(s.lat)) return;
    const here = { lat: pos.coords.latitude, lng: pos.coords.longitude };
    if (!t.from && !t.firstFixed) {
      // Left from somewhere other than the start (1 km+ away): estimate the first leg from here.
      if (!trip.start || metersBetween(here, trip.start) > 1000) {
        t.firstLegSec = (Date.now() - t.since) / 1000 + estSec(here, s);
        t.firstFor = t.cur;
      }
      t.firstFixed = true;
      saveProgress(trip.channelId, prog);
      render();
    }
    lastHere = here;
    checkArrival();
  }
  function onPosErr(err) {
    if (err && (err.code === 1 || err.code === 2)) gps = 'off';
    if (err && err.code === 1) store.setPref('noLocation', Date.now());
    checkArrival();
  }
  function checkArrival() {
    const t = prog.track, now = Date.now();
    if (viewOnly || !isLeading() || noAutoFor === t.cur) return;
    const s = byTok(t.cur);
    const near = !!(s && Number.isFinite(s.lat) && lastHere && metersBetween(lastHere, s) <= ARRIVE_M);
    const at = arrivedAt(t, now, { gps: gps === 'ok', silent: gps === 'off' || !!(gpsAskedAt && now - gpsAskedAt > GPS_WAIT_MS), near, planned: plannedArrive(t) });
    if (at != null) act('arrive', at);
  }
  function syncSensors() {
    if (viewOnly) return;
    const want = isLeading() && !document.hidden;
    const geo = typeof navigator !== 'undefined' && navigator.geolocation;
    if (want && geo && watchId == null && gps !== 'off') {
      if (!gpsAskedAt) gpsAskedAt = Date.now();
      try { watchId = geo.watchPosition(onPos, onPosErr, { enableHighAccuracy: true, maximumAge: 10000, timeout: 30000 }); } catch { gps = 'off'; }
    } else if (!want && watchId != null) { geo.clearWatch(watchId); watchId = null; }
    if (want) requestWakeLock(); else releaseWakeLock();
  }
  async function requestWakeLock() {
    if (!('wakeLock' in navigator) || document.hidden || wakeLock) return;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } catch { wakeLock = null; }
  }
  function releaseWakeLock() { if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; } }

  // ---- shared run between the leader's phone and the run helper (n8n lead row, newest tap wins)
  let sharedAt = Number(prog.sharedAt) || 0;
  let sharedDirty = false, sharedChangedAt = 0, pushingShared = false, pullingShared = false, sharedTimer = null, sharedHintTimer = null;
  const sharedPollMs = () => opts.sharedPollMs || (running() ? 2500 : 8000);
  function shareChanged() {
    if (!opts.shared) return;
    sharedDirty = true;
    sharedChangedAt = Date.now();
    flushShared();
  }
  function shareHint() {
    if (!opts.shared) return;
    clearTimeout(sharedHintTimer);
    sharedHintTimer = setTimeout(() => { sharedHintTimer = null; tickShared(); }, 180);
    if (sharedHintTimer.unref) sharedHintTimer.unref();
  }
  async function flushShared() {
    if (!opts.shared || pushingShared || pullingShared || !sharedDirty || !prog.track) return;
    pushingShared = true;
    const t = prog.track, at = sharedChangedAt;
    let res = null;
    try { res = await opts.shared.push(t, at); } catch { res = null; }
    pushingShared = false;
    if (!res) return; // offline: the next action or poll sends it again
    if (res.accepted) {
      if (res.at) { sharedAt = res.at; prog.sharedAt = sharedAt; saveProgress(trip.channelId, prog); }
      if (sharedChangedAt === at) sharedDirty = false;
    } else if (sharedChangedAt === at) {
      sharedDirty = false;
      if (res.at) sharedAt = Math.max(sharedAt, res.at);
      await pullShared();
    }
    if (sharedDirty) flushShared();
  }
  async function pullShared() {
    if (!opts.shared || pushingShared || pullingShared || sharedDirty) return;
    pullingShared = true;
    let r = null;
    try { r = await opts.shared.pull(); } catch { r = null; }
    pullingShared = false;
    if (!r) return;
    if (r.latest && opts.onList) opts.onList(r.latest);
    if (r.track && r.at > sharedAt && !sharedDirty) {
      sharedAt = r.at;
      adoptShared(r.track);
    }
    if (sharedDirty) flushShared();
  }
  /** Show the run the other phone put on the server (its marks, times, next house and Undo steps). */
  function adoptShared(track) {
    if (!track || typeof track !== 'object' || !track.status || typeof track.phase !== 'string' || isOldRun(track)) return;
    const was = JSON.stringify(prog.track ? { ...prog.track, history: undefined } : null);
    const t = { ...track, history: Array.isArray(track.history) ? track.history : [] };
    prog = { ...prog, leader: true, track: t, sharedAt };
    saveProgress(trip.channelId, prog);
    if (JSON.stringify({ ...t, history: undefined }) === was) { render(); return; }
    noAutoFor = null;
    hold(); // the screen moved under a finger: a double tap in the next 1.5 s is ignored
    render();
    publish();
    syncSensors();
    if (opts.onChange) opts.onChange(prog);
  }
  async function tickShared() {
    if (!opts.shared || document.hidden) return;
    if (sharedDirty) await flushShared(); else await pullShared();
  }
  function scheduleShared() {
    if (!opts.shared) return;
    clearTimeout(sharedTimer);
    sharedTimer = setTimeout(async () => { await tickShared(); scheduleShared(); }, sharedPollMs());
    if (sharedTimer.unref) sharedTimer.unref();
  }

  // ---- render
  function link(text, fn, id) { return el('button', { type: 'button', class: 'linklike', id, onclick: fn }, text); }

  function render() {
    expire();
    const links = draw() || [];
    const print = links.map((l) => l.textContent).join('|');
    if (ui.links.print !== print) { ui.links.print = print; ui.links.replaceChildren(...links); } // else they stay, maybe under a finger
    if (root.classList) root.classList.toggle('has-undo', !ui.undo.hidden || !ui.reset.hidden);
    const t = prog.track;
    showPhones(byTok(t && (t.phase === 'traveling' || t.phase === 'at-stop') ? t.cur : null));
    copyRow.hidden = !/\d/.test(ui.addr.textContent);
    moreRow.hidden = dirAlt.hidden && copyRow.hidden;
    if (opts.onDraw) opts.onDraw(prog);
  }

  function draw() {
    const t = prog.track;
    const now = Date.now();
    ui.undo.hidden = true;
    ui.reset.hidden = true;
    ui.then.textContent = '';
    ui.main.hidden = false;
    const n = trip.stops.length;
    const started = !!(t && t.phase !== 'not-started');

    // In the planner a finished status from elsewhere is nothing to follow: it may be from hours ago.
    if (!prog.leader && follow && follow.state !== 'not-started' && !(opts.onPlan && follow.state === 'finished')) return renderFollower();

    const done = t ? trip.stops.filter((s) => t.status[s.token] === 'visited').length : 0;
    const count = t && t.phase !== 'not-started' && (t.phase !== 'finished' || carry()) ? `${done} of ${n} sung` : '';
    ui.top.textContent = `${(opts.onPlan ? [count] : [trip.name, count]).filter(Boolean).join(', ')}${!co && foreign ? '. Another phone is also leading.' : ''}`;
    ui.chan.hidden = !!opts.onPlan && (!t || t.phase === 'not-started'); // nothing to send yet

    if (!t || t.phase === 'not-started' || (t.phase === 'finished' && !prog.leader)) {
      ui.label.textContent = 'Ready';
      ui.name.textContent = n || !opts.onPlan ? `${n} house${n === 1 ? '' : 's'}` : 'No houses yet';
      ui.addr.textContent = '';
      ui.eta.textContent = n ? `If you leave now, you'll finish around ${fmtTime(previewDone(now))}.` : '';
      setTarget(null);
      ui.main.textContent = 'Start';
      ui.main.dataset.act = 'start';
      ui.main.hidden = !n;
      if (n) ui.then.textContent = `First: ${nameOf(trip.stops[0])}`;
      if (!n && opts.onPlan) { ui.main.textContent = 'Add houses'; ui.main.dataset.act = 'plan'; ui.main.hidden = false; }
      return;
    }
    if (t.phase !== 'finished') clearing = false;
    if (clearing) {
      ui.label.textContent = 'Start over';
      ui.name.textContent = 'Clear the marks?';
      ui.addr.textContent = '';
      ui.eta.textContent = 'Every house goes back to not sung.';
      setTarget(null);
      ui.main.textContent = 'Yes, start over';
      ui.main.dataset.act = 'clear';
      return [link('Back', () => { clearing = false; render(); }, 'run-cancel')];
    }
    const prev = prog.leader && lastStep(t);
    if (prev) {
      ui.undo.hidden = false;
      ui.undo.textContent = prev.cur === t.cur && (t.phase === 'at-stop' || prev.phase === t.phase) ? 'Undo' : `Undo, back to ${nameOf(byTok(prev.cur))}`;
    }
    // Reset lives in the bottom bar, always during a run; a red one to read as serious.
    ui.reset.hidden = !(prog.leader && opts.onPlan && n && started);
    if (carry()) {
      const left = upcoming(t).length;
      ui.then.textContent = `Next: ${nameOf(byTok(upcoming(t)[0]))}`;
      ui.label.textContent = 'Not done yet';
      ui.name.textContent = `${left} more house${left === 1 ? '' : 's'}`;
      ui.addr.textContent = '';
      ui.eta.textContent = '';
      setTarget(null);
      ui.main.textContent = 'Carry on';
      ui.main.dataset.act = 'carry';
      return [];
    }
    if (t.phase === 'finished') {
      ui.label.textContent = 'All done';
      ui.name.textContent = 'Route complete';
      ui.addr.textContent = 'Thank you, carolers!';
      ui.eta.textContent = `Finished ${fmtTime(t.since)}`;
      setTarget(null);
      ui.main.textContent = 'Add more houses';
      ui.main.dataset.act = 'plan';
      ui.main.hidden = !opts.onPlan || !prog.leader;
      return [];
    }
    const cur = byTok(t.cur);
    const rem = remaining(t, now);
    const r0 = rem[0];
    ui.label.textContent = t.phase === 'traveling' ? 'Heading to' : 'Singing at';
    ui.name.textContent = nameOf(cur);
    ui.addr.textContent = cur ? cur.label : '';
    const nx = rem[1] && byTok(rem[1].tok);
    const leading = prog.leader;
    setTarget(cur); // also after an arrival by planned time: he may still be driving
    if (t.phase === 'traveling') {
      const mins = Math.max(1, Math.round((r0.arrive - now) / 60000));
      ui.eta.textContent = `Arrive about ${fmtTime(r0.arrive)} (${mins} min)${r0.late ? ', running late' : ''}`;
    } else ui.eta.textContent = `Here since ${fmtTime(t.since)}`;
    ui.then.textContent = nx ? `Then: ${nameOf(nx)}` : 'Last house';
    ui.main.textContent = nx ? 'Next house' : 'Finish';
    ui.main.dataset.act = 'next';
    ui.main.hidden = !leading;
    if (!leading) return !co && mayLead() ? [link('Lead from this phone', takeOver, 'run-lead')] : [];
    if (helper) return []; // Tim's page: just the big button, Undo, and Go here next in Houses and Map
    return [
      t.phase === 'traveling' ? link("We're here", () => act('arrive'), 'run-here') : null,
      link('Skip this house', () => { if (Date.now() >= mainFrom) act('skip'); }, 'run-skip'),
      !co && foreign ? link('Let the other phone lead', stepDown) : null,
    ].filter(Boolean);
  }

  function renderFollower() {
    const s = follow;
    const cur = s.current && byTok(s.current.token);
    const nxt = s.next && byTok(s.next.token);
    const left = Object.keys(s.away || {}).length;
    ui.top.textContent = `${trip.name}, ${left} to go`;
    ui.main.hidden = true;
    const links = !co && mayLead() ? [link('Lead from this phone', takeOver, 'run-lead')] : [];
    if (s.state === 'finished') {
      ui.label.textContent = 'All done';
      ui.name.textContent = 'Route complete';
      ui.addr.textContent = 'Thank you, carolers!';
      ui.eta.textContent = '';
      setTarget(null);
      return links;
    }
    ui.label.textContent = s.state === 'traveling' ? 'Heading to' : 'Singing at';
    ui.name.textContent = cur ? nameOf(cur) : (s.current && s.current.label) || 'Next house';
    ui.addr.textContent = cur ? cur.label : '';
    const eta = s.current && s.current.eta;
    ui.eta.textContent = s.state === 'traveling' && eta ? `Arrive about ${fmtTime(eta)} (${Math.max(1, Math.round((eta - Date.now()) / 60000))} min)` : s.state === 'at-stop' ? 'Singing now' : '';
    setTarget(s.state === 'traveling' ? cur : null);
    ui.then.textContent = s.next ? `Then ${nxt ? nameOf(nxt) : s.next.label}${s.next.eta ? `, about ${fmtTime(s.next.eta)}` : ''}` : 'Last house';
    return links;
  }

  // ---- channel
  let unsub = null;
  try {
    if (!viewOnly) unsub = subscribe(trip.channelId, (s) => {
      follow = s;
      if (prog.leader) {
        if (!sentAt.has(s.updatedAt) && s.state !== 'not-started') {
          if (co) shareHint(); // the other phone moved: fetch the shared run and Undo steps
          else if (lastSentAt && s.updatedAt > lastSentAt && running()) { foreign = true; render(); }
        }
      } else render();
    }, {
      onState: (st) => {
        if (st === 'live' || st === 'polling') heardAt = heardAt || Date.now(); else heardAt = 0;
        if (prog.leader && st === 'live' && lastSentAt) return;
        setChan(st === 'polling' ? 'live' : st, { live: prog.leader ? 'Live' : 'Following live', polling: 'Live (slow mode)', connecting: 'Connecting...', offline: 'Offline, retrying' }[st] || st);
      },
    });
  } catch { setChan('offline', 'Not connected'); }

  const onVisible = () => {
    if (document.hidden) { syncSensors(); return; }
    syncSensors();
    // Back from the maps app: check location once, and the ETA.
    if (!viewOnly && isLeading() && navigator.geolocation && gps !== 'off') navigator.geolocation.getCurrentPosition(onPos, onPosErr, { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 });
    checkArrival();
    render();
    if (opts.shared) { if (sharedDirty) flushShared(); else pullShared(); }
  };
  document.addEventListener('visibilitychange', onVisible);
  const tick = setInterval(() => {
    if (document.hidden) return;
    checkArrival();
    render();
    if (isLeading() && Date.now() - lastPub > REPUBLISH_MS) publish();
    publishPlan();
  }, 15000);

  render();
  syncSensors();
  // A leader that reloads re-sends its status so families stay current.
  if (prog.leader && prog.track && prog.track.phase !== 'not-started') publish();
  if (opts.shared) {
    pullShared();
    scheduleShared();
  }

  return {
    /** New stop order or houses from the organizer: keep progress by token. */
    update(next) {
      expire();
      trip = next;
      const t = prog.track;
      if (t) {
        const have = new Set(trip.stops.map((s) => s.token));
        for (const k of Object.keys(t.status)) if (!have.has(k)) delete t.status[k];
        if (t.from && !have.has(t.from)) t.from = null;
        if ((t.phase === 'traveling' || t.phase === 'at-stop') && !have.has(t.cur)) {
          const nx = trip.stops.find((s) => !t.status[s.token]);
          if (nx) { t.cur = nx.token; t.phase = 'traveling'; t.since = Date.now(); } else { t.phase = 'finished'; delete t.order; }
        }
        if (Array.isArray(t.order)) {
          const pend = (s) => have.has(s.token) && !t.status[s.token] && s.token !== t.cur;
          const kept = t.order.filter((k, i) => have.has(k) && !t.status[k] && k !== t.cur && t.order.indexOf(k) === i);
          const rest = trip.stops.filter((s) => pend(s) && !kept.includes(s.token)).map((s) => s.token);
          const ord = [...kept, ...rest];
          if (ord.length && t.phase !== 'finished') t.order = ord; else delete t.order;
        }
        saveProgress(trip.channelId, prog);
        if (prog.leader && t.phase !== 'not-started') publish();
      }
      render();
    },
    /** End the run on this phone (families see "not started"). Returns the old progress for Undo. */
    end: clearRun,
    restore(old) { prog = { ...old, sharedAt }; saveProgress(trip.channelId, prog); publish(); syncSensors(); shareChanged(); render(); },
    progress: () => { expire(); return prog; },
    unsent: () => unsent,
    /** View only: show this progress. */
    peek(track) {
      prog = { leader: !!track, track };
      render();
    },
    /** Helper: pick a house to go next (recorded in the run so Undo can take it back too). */
    pickNext(token) {
      const t = prog.track;
      if ((viewOnly && !helper) || !t || !running() || !byTok(token)) return false;
      if (t.status[token] || token === t.cur) return false;
      const list = upcoming(t);
      if (list[0] === token || !list.includes(token)) return false;
      const snap = JSON.parse(JSON.stringify({ ...t, history: undefined }));
      t.history.push(snap);
      if (t.history.length > 50) t.history.shift();
      t.order = [token, ...list.filter((k) => k !== token)];
      hold();
      commit();
      return true;
    },
    /** Leader: the list was just reordered for Go here next; say so in the shared run too. */
    rememberOrder(token) {
      const t = prog.track;
      if (!t || !running() || !byTok(token) || t.status[token] || token === t.cur) return false;
      const list = upcoming(t);
      if (!list.includes(token)) return false;
      t.order = [token, ...list.filter((k) => k !== token)];
      commit();
      return true;
    },
    /** Houses left with their times from now: [{ tok, arrive, late }], the current one first. */
    schedule: () => remaining(prog.track),
    currentIndex: () => (running() ? trip.stops.findIndex((s) => s.token === prog.track.cur) : -1),
    /** Test/watch hook: push or fetch the shared run right now. */
    syncNow: tickShared,
    render,
    destroy() {
      clearInterval(tick); clearTimeout(waking); clearTimeout(sharedTimer); clearTimeout(sharedHintTimer);
      document.removeEventListener('visibilitychange', onVisible); if (unsub) unsub(); prog.leader = false; syncSensors();
    },
  };
}
