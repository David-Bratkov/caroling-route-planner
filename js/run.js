// Carol Route: the RUN screen, shared by the organizer page (index.html#run) and the caroler
// group link (go.html). One big button per step, and nothing changes the house without a
// confirm: Start (or "Done here, next house") shows "Next: <name>" with the drive time, and only
// "Go to <name>" moves on and reveals the address. "Get directions" is the only thing that opens
// a maps app. After "Finish", houses added later get "Carry on": the same run, every mark kept.
// Then "We're here" (GPS can mark it too), and "Finish" after the last house.
//
// trip = { name, channelId, roadTimes, start {label,lat,lng} (the church by default),
//          startLegs [seconds from the start to each stop], stops: [{ token, publicName, label,
//          lat, lng, serviceSec, latest (epoch ms|null) }], durations (seconds, stop x stop) }
// The first leg is start to house 1; a GPS fix after Start refines it if they left elsewhere.
//
// Progress lives in localStorage per channel ('carolroute.go.<channelId>'), keyed by stop token,
// so a reload resumes and the organizer can reorder or add houses mid-run.
// Arrival is detected by GPS (within 80 m) when location works; otherwise the house counts
// as reached once its ETA has passed. The live page (display.html) gets the current and next house via live.js.
import { readAccess, passFor } from './access.js';
import { buildStatus, publishStatus, subscribe } from './live.js';
import * as store from './store.js';
import { el, fmtTime, fmtMin, toast, copyText, metersBetween, carolLink } from './ui.js';
import { PRIVATE } from './config.js';
import { canCarryOn, isOldRun } from './order.js';
import { showCalls } from './phonebook.js';

const ARRIVE_M = 80;
const FIRST_LEG_SEC = 600; // drive to a first house when neither the start nor location is known
const GPS_WAIT_MS = 20000; // no answer from location this long: fall back to ETA-based arrival
const REPUBLISH_MS = 60000;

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
    if (p && p.track && p.track.status && !Array.isArray(p.track.status) && typeof p.track.phase === 'string' && !isOldRun(p.track)) return { leader: !!p.leader, track: p.track };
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

/** Travel matrix for a trip when only consecutive legs are known (the group link). */
export function tripDurations(stops, legSecs = []) {
  return stops.map((a, i) => stops.map((b, j) => {
    if (i === j) return 0;
    if (j === i + 1 && Number.isFinite(legSecs[j])) return legSecs[j];
    return estSec(a, b);
  }));
}

// ------------------------------------------------------------------ the screen

export function mountRun(root, opts = {}) {
  let trip = opts.trip;
  let prog = loadProgress(trip.channelId);
  let follow = null; // latest status from the channel
  const sentAt = new Set();
  let lastSentAt = 0;
  let lastPub = 0;
  let newestPub = 0;
  let unsent = false; // the newest status has not reached the carolers yet
  let foreign = false;
  let watchId = null;
  let gps = typeof navigator !== 'undefined' && 'geolocation' in navigator ? 'unknown' : 'off'; // unknown | ok | off
  let gpsAskedAt = 0;
  let noAutoFor = null; // token: an arrival there was undone, so do not re-detect it
  let wakeLock = null;
  const viewOnly = !!opts.viewOnly; // David's host page: shows a run, never sends or decides anything
  let clearing = false; // "Start over" asks once before the marks go
  let confirm = null; // { tok, mark: 'visited'|'skipped'|null, skipped: [tokens], picking } while choosing the next house

  // ---- DOM (built once)
  const dirMain = el('a', { class: 'btn run-dir', target: '_blank', rel: 'noopener', id: 'run-dir' }, 'Get directions');
  const dirAlt = el('p', { class: 'run-alt' });
  const copyRow = el('div', { class: 'copy-row' },
    el('button', { type: 'button', class: 'btn', id: 'run-copy-addr', onclick: () => copy(ui.addr.textContent, 'Address copied') }, 'Copy address'),
    opts.onPlan ? null : el('button', { type: 'button', class: 'btn', id: 'run-copy-live', onclick: () => copy(carolLink(trip.channelId), 'Link copied') }, 'Copy live link'));
  const moreRow = el('details', { class: 'run-more' }, el('summary', {}, 'Copy address, other map apps'), dirAlt, copyRow);
  const copy = async (text, done) => toast((await copyText(text)) ? done : 'Could not copy');
  const ui = {
    top: el('p', { class: 'run-top' }),
    label: el('p', { class: 'run-label' }),
    name: el('h2', { class: 'run-name', id: 'run-name' }),
    addr: el('p', { class: 'run-addr' }),
    eta: el('p', { class: 'run-eta', id: 'run-eta' }),
    call: el('div', { class: 'run-call' }), // empty: takes no room
    then: el('p', { class: 'run-then' }),
    pick: el('div', { class: 'run-pick', id: 'run-pick', role: 'group', 'aria-label': 'Pick the next house' }),
    main: el('button', { type: 'button', class: 'btn btn-primary btn-huge run-main', id: 'run-main' }),
    links: el('p', { class: 'run-links' }),
    chan: el('p', { class: 'chan run-chan', id: 'run-chan' }, el('span', { class: 'dot', 'aria-hidden': 'true' }), el('span', { class: 'chan-text' }, '')),
  };
  root.innerHTML = '';
  root.append(
    ui.top,
    el('article', { class: 'run-card', 'aria-live': 'polite' }, ui.label, ui.name, ui.addr, ui.eta, dirMain, ui.call, moreRow),
    ui.pick,
    ui.then,
    ui.main,
    ui.links,
    ui.chan,
  );
  /** opts.phones: only the leader's planner has it. */
  const showPhones = (s) => showCalls(ui.call, (s && opts.phones && opts.phones(s.token)) || []);
  ui.main.addEventListener('click', () => {
    ui.call.callsAt = Date.now(); // a double tap on the big button must never call: the screen moves under the finger
    if (expire()) { render(); return; }
    const k = ui.main.dataset.act;
    if (k === 'clear') { clearRun(); return; }
    if (k === 'plan') { if (opts.onPlan) opts.onPlan(); return; }
    if (k === 'start') { openConfirm(null); return; }
    if (k === 'done') { openConfirm('visited'); return; }
    if (k === 'go') { goTo(); return; }
    if (k === 'finish') { confirm = { tok: null, mark: 'visited', skipped: [], picking: false }; goTo(); return; }
    act(k);
  });
  ui.pick.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tok]');
    if (!b || !confirm) return;
    confirm.tok = b.dataset.tok;
    confirm.chosen = true;
    confirm.picking = false;
    render();
  });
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
  /** Pending houses after the current one: later in the list first, then any left earlier. */
  function upcoming(t) {
    const ci = trip.stops.findIndex((s) => s.token === t.cur);
    const pend = (s) => !t.status[s.token] && s.token !== t.cur;
    return [...trip.stops.slice(ci + 1), ...trip.stops.slice(0, Math.max(0, ci))].filter(pend).map((s) => s.token);
  }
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
  function publicStatus() {
    const t = prog.track;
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
      currentIndex: ci, state: t.phase, etaNextMs, sinceMs: t.phase === 'at-stop' ? t.since : undefined, now,
    });
  }

  const leaderPass = () => { const a = readAccess(); return a && a.state === 'approved' ? passFor(a.secret) : null; };

  const mayLead = () => PRIVATE || !!leaderPass(); // on the public address only the approved leader's phone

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
  function act(kind, at) {
    confirm = null;
    clearing = false;
    const now = Date.now();
    let t = prog.track;
    if (kind === 'start') {
      if (!trip.stops.length) return;
      t = { phase: 'traveling', cur: trip.stops[0].token, from: null, since: now, firstLegSec: null, firstFor: null, firstFixed: false, status: {}, history: [] };
      prog = { leader: true, track: t };
      foreign = false;
      noAutoFor = null;
    } else {
      if (!t || !prog.leader) return;
      if (kind === 'undo') {
        const prev = t.history.pop();
        if (!prev) return;
        if (t.phase === 'at-stop' && prev.phase === 'traveling' && prev.cur === t.cur) noAutoFor = t.cur;
        Object.assign(t, prev, { history: t.history });
      } else {
        const snap = JSON.parse(JSON.stringify({ ...t, history: undefined }));
        if (kind === 'arrive') {
          if (t.phase !== 'traveling') return;
          t.history.push(snap);
          t.phase = 'at-stop';
          t.since = Math.min(now, at || now);
        } else if ((kind === 'next' || kind === 'skip') && (t.phase === 'traveling' || t.phase === 'at-stop')) {
          t.history.push(snap);
          const nx = upcoming(t)[0];
          t.status[t.cur] = kind === 'next' ? 'visited' : 'skipped';
          if (kind === 'next' || t.phase === 'at-stop') t.from = t.cur;
          noAutoFor = null;
          if (!nx) t.phase = 'finished';
          else { t.phase = 'traveling'; t.cur = nx; }
          t.since = now;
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
    if (opts.onChange) opts.onChange(prog);
  }

  // ---- choosing the next house (nothing is published until "Go to")
  const live = () => !!(prog.leader && running());
  /** Forget a run that finished long ago, also when the page stayed open since. True when it just did. */
  function expire() {
    if (!isOldRun(prog.track)) return false;
    prog = { leader: false, track: null };
    confirm = null;
    clearing = false;
    return true;
  }
  /** Back to not started: no marks. Returns the old progress for Undo. */
  function clearRun() {
    const old = JSON.parse(JSON.stringify(prog));
    clearing = false;
    if (prog.track) { prog.track = { ...prog.track, phase: 'not-started', status: {}, history: [] }; saveProgress(trip.channelId, prog); publish(); }
    syncSensors();
    render();
    if (opts.onChange) opts.onChange(prog);
    return old;
  }
  const carry = () => prog.leader && canCarryOn(prog.track, trip.stops);
  function candidates() {
    const base = live() || carry() ? upcoming(prog.track) : trip.stops.map((s) => s.token);
    return base.filter((tok) => !confirm.skipped.includes(tok));
  }
  function openConfirm(mark) {
    clearing = false;
    confirm = { tok: null, mark, skipped: [], picking: false };
    confirm.tok = candidates()[0] || null;
    render();
  }

  /** Move stop tok right after stop afterTok (or to the front), keeping the travel matrix in step. */
  function moveAfter(tok, afterTok) {
    const order = trip.stops.map((s, i) => i);
    const from = trip.stops.findIndex((s) => s.token === tok);
    if (from < 0) return;
    order.splice(from, 1);
    const a = afterTok ? order.findIndex((i) => trip.stops[i].token === afterTok) : -1;
    order.splice(a + 1, 0, from);
    if (order.every((v, i) => v === i)) return;
    const D = trip.durations;
    trip = {
      ...trip,
      stops: order.map((i) => trip.stops[i]),
      startLegs: trip.startLegs ? order.map((i) => trip.startLegs[i]) : trip.startLegs,
      durations: D ? order.map((i) => order.map((j) => (D[i] ? D[i][j] : null))) : D,
    };
    if (opts.onReorder) opts.onReorder(trip.stops.map((s) => s.token));
  }

  function goTo() {
    const c = confirm;
    if (!c) return;
    confirm = null;
    const now = Date.now();
    let t = prog.track;
    if (carry()) {
      t.history.push(JSON.parse(JSON.stringify({ ...t, history: undefined })));
      if (t.history.length > 50) t.history.shift();
      c.skipped.forEach((k) => { t.status[k] = 'skipped'; });
      noAutoFor = null;
      if (c.tok) { moveAfter(c.tok, t.cur); t.phase = 'traveling'; t.cur = c.tok; }
      t.since = now;
    } else if (!live()) {
      if (!c.tok) { render(); return; }
      moveAfter(c.tok, null);
      t = { phase: 'traveling', cur: c.tok, from: null, since: now, firstLegSec: null, firstFor: null, firstFixed: false, status: {}, history: [] };
      c.skipped.forEach((k) => { t.status[k] = 'skipped'; });
      prog = { leader: true, track: t };
      foreign = false;
      noAutoFor = null;
    } else {
      t.history.push(JSON.parse(JSON.stringify({ ...t, history: undefined })));
      if (t.history.length > 50) t.history.shift();
      t.status[t.cur] = c.mark || 'visited';
      if (c.mark !== 'skipped' || t.phase === 'at-stop') t.from = t.cur;
      c.skipped.forEach((k) => { t.status[k] = 'skipped'; });
      noAutoFor = null;
      if (!c.tok) t.phase = 'finished';
      else { moveAfter(c.tok, t.cur); t.phase = 'traveling'; t.cur = c.tok; }
      t.since = now;
    }
    commit();
  }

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
    prog = { leader: true, track: t };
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
    if (metersBetween(here, s) <= ARRIVE_M && noAutoFor !== t.cur) act('arrive');
  }
  function onPosErr(err) {
    if (err && (err.code === 1 || err.code === 2)) gps = 'off';
    checkTimeArrival();
  }
  function checkTimeArrival() {
    const t = prog.track;
    if (viewOnly || !isLeading() || t.phase !== 'traveling' || noAutoFor === t.cur) return;
    const gpsSilent = gps === 'off' || (gps === 'unknown' && gpsAskedAt && Date.now() - gpsAskedAt > GPS_WAIT_MS);
    if (!gpsSilent) return;
    const planned = plannedArrive(t);
    if (Date.now() >= planned) act('arrive', planned);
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

  // ---- render
  function link(text, fn, id) { return el('button', { type: 'button', class: 'linklike', id, onclick: fn }, text); }

  function render() {
    expire();
    draw();
    const t = prog.track;
    showPhones(byTok(confirm ? confirm.tok : t && (t.phase === 'traveling' || t.phase === 'at-stop') ? t.cur : null));
    if (opts.onStep) opts.onStep(confirm ? { tok: confirm.tok, picking: confirm.picking } : null);
    copyRow.hidden = !/\d/.test(ui.addr.textContent);
    moreRow.hidden = dirAlt.hidden && copyRow.hidden;
  }

  function draw() {
    const t = prog.track;
    const now = Date.now();
    ui.links.innerHTML = '';
    ui.then.textContent = '';
    ui.main.hidden = false;
    const n = trip.stops.length;
    const addLinks = (...ls) => ls.filter(Boolean).forEach((l) => { ui.links.append(l); });

    // In the planner a finished status from elsewhere is nothing to follow: it may be from hours ago.
    if (!prog.leader && follow && follow.state !== 'not-started' && !(opts.onPlan && follow.state === 'finished')) return renderFollower();

    const done = t ? trip.stops.filter((s) => t.status[s.token] === 'visited').length : 0;
    const count = t && t.phase !== 'not-started' && (t.phase !== 'finished' || carry()) ? `${done} of ${n} sung` : '';
    ui.top.textContent = `${(opts.onPlan ? [count] : [trip.name, count]).filter(Boolean).join(', ')}${foreign ? '. Another phone is also leading.' : ''}`;
    ui.chan.hidden = !!opts.onPlan && (!t || t.phase === 'not-started'); // nothing to send yet
    ui.pick.innerHTML = '';
    ui.pick.hidden = true;
    if (confirm && (prog.leader || !running())) return renderConfirm(addLinks);
    confirm = null;

    if (!t || t.phase === 'not-started' || (t.phase === 'finished' && !prog.leader)) {
      ui.label.textContent = 'Ready';
      ui.name.textContent = n || !opts.onPlan ? `${n} house${n === 1 ? '' : 's'}` : 'No houses yet';
      ui.addr.textContent = '';
      ui.eta.textContent = n ? `If you leave now, you'll finish around ${fmtTime(previewDone(now))}.` : '';
      setTarget(null);
      ui.main.textContent = 'Start';
      ui.main.dataset.act = 'start';
      ui.main.hidden = !n;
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
      addLinks(link('Back', () => { clearing = false; render(); }, 'run-cancel'));
      return;
    }
    const again = opts.onPlan && n ? link('Start over', () => { clearing = true; render(); }, 'run-again') : null;
    if (carry()) {
      const left = upcoming(t).length;
      ui.label.textContent = 'Not done yet';
      ui.name.textContent = `${left} more house${left === 1 ? '' : 's'}`;
      ui.addr.textContent = '';
      ui.eta.textContent = '';
      setTarget(null);
      ui.main.textContent = 'Carry on';
      ui.main.dataset.act = 'start';
      addLinks(again);
      return;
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
      if (prog.leader) addLinks(t.history.length ? link('Undo', () => act('undo'), 'run-undo') : null, again);
      return;
    }
    const cur = byTok(t.cur);
    const rem = remaining(t, now);
    const r0 = rem[0];
    ui.label.textContent = t.phase === 'traveling' ? 'Heading to' : 'Singing at';
    ui.name.textContent = nameOf(cur);
    ui.addr.textContent = cur ? cur.label : '';
    const nx = rem[1] && byTok(rem[1].tok);
    const leading = prog.leader;
    if (t.phase === 'traveling') {
      const mins = Math.max(1, Math.round((r0.arrive - now) / 60000));
      ui.eta.textContent = `Arrive about ${fmtTime(r0.arrive)} (${mins} min)${r0.late ? ', running late' : ''}`;
      setTarget(cur);
      ui.main.textContent = "We're here";
      ui.main.dataset.act = 'arrive';
    } else {
      ui.label.textContent = 'Singing at';
      ui.eta.textContent = `Here since ${fmtTime(t.since)}`;
      setTarget(null);
      ui.then.textContent = nx ? '' : 'Last house';
      ui.main.textContent = nx ? 'Done here, next house' : 'Finish';
      ui.main.dataset.act = nx ? 'done' : 'finish';
    }
    ui.main.hidden = !leading;
    if (leading) {
      addLinks(t.history.length ? link('Undo', () => act('undo'), 'run-undo') : null, t.phase === 'traveling' ? link('Skip this house', () => openConfirm('skipped'), 'run-skip') : null, foreign ? link('Let the other phone lead', stepDown) : null);
    } else addLinks(mayLead() ? link('Lead from this phone', takeOver, 'run-lead') : null);
  }

  /** "Next: <name>" with the drive time. Name only: the address shows after "Go to". */
  function renderConfirm(addLinks) {
    const t = prog.track;
    const isLive = live() || carry(); // under way: the drive starts at the last house
    const c = confirm;
    const list = candidates();
    if (c.tok && !list.includes(c.tok)) c.tok = list[0] || null; // houses changed under us
    const s = c.tok && byTok(c.tok);
    setTarget(null);
    ui.addr.textContent = '';
    ui.then.textContent = '';
    ui.main.hidden = false;
    if (!s) {
      ui.label.textContent = 'No houses left';
      ui.name.textContent = isLive ? 'That was the last one' : 'Every house is skipped';
      ui.eta.textContent = '';
      ui.main.textContent = 'Finish';
      ui.main.dataset.act = 'go';
      ui.main.hidden = !isLive;
    } else {
      ui.label.textContent = isLive ? 'Next' : 'First house';
      ui.name.textContent = nameOf(s);
      const sec = isLive ? leg(t, carry() ? t.from : t.cur, c.tok) : leg({}, null, c.tok);
      ui.eta.textContent = sec < 60 ? 'Under 1 min drive' : `About ${fmtMin(sec)} drive`;
      ui.main.textContent = `Go to ${nameOf(s)}`;
      ui.main.dataset.act = 'go';
    }
    if (c.picking) {
      ui.pick.hidden = false;
      for (const tok of list) {
        const x = byTok(tok);
        ui.pick.append(el('button', { type: 'button', class: 'btn run-pick-item' + (tok === c.tok ? ' is-current' : ''), dataset: { tok }, 'aria-pressed': tok === c.tok ? 'true' : 'false' }, nameOf(x)));
      }
    }
    addLinks(
      list.length > 1 ? link(c.picking ? 'Close list' : 'Pick a different house', () => { c.picking = !c.picking; render(); }, 'run-pickother') : null,
      s ? link('Skip it', () => { c.skipped.push(c.tok); c.tok = candidates()[0] || null; c.picking = false; render(); }, 'run-skipit') : null,
      link('Back', () => { confirm = null; render(); }, 'run-cancel'),
    );
  }

  function renderFollower() {
    const s = follow;
    const cur = s.current && byTok(s.current.token);
    const nxt = s.next && byTok(s.next.token);
    const left = Object.keys(s.away || {}).length;
    ui.top.textContent = `${trip.name}, ${left} to go`;
    ui.main.hidden = true;
    if (mayLead()) ui.links.append(link('Lead from this phone', takeOver, 'run-lead'));
    if (s.state === 'finished') {
      ui.label.textContent = 'All done';
      ui.name.textContent = 'Route complete';
      ui.addr.textContent = 'Thank you, carolers!';
      ui.eta.textContent = '';
      setTarget(null);
      return;
    }
    ui.label.textContent = s.state === 'traveling' ? 'Heading to' : 'Singing at';
    ui.name.textContent = cur ? nameOf(cur) : (s.current && s.current.label) || 'Next house';
    ui.addr.textContent = cur ? cur.label : '';
    const eta = s.current && s.current.eta;
    ui.eta.textContent = s.state === 'traveling' && eta ? `Arrive about ${fmtTime(eta)} (${Math.max(1, Math.round((eta - Date.now()) / 60000))} min)` : s.state === 'at-stop' ? 'Singing now' : '';
    setTarget(s.state === 'traveling' ? cur : null);
    ui.then.textContent = s.next ? `Then ${nxt ? nameOf(nxt) : s.next.label}${s.next.eta ? `, about ${fmtTime(s.next.eta)}` : ''}` : 'Last house';
  }

  // ---- channel
  let unsub = null;
  try {
    if (!viewOnly) unsub = subscribe(trip.channelId, (s) => {
      follow = s;
      if (prog.leader) {
        if (!sentAt.has(s.updatedAt) && lastSentAt && s.updatedAt > lastSentAt && s.state !== 'not-started' && running()) { foreign = true; render(); }
      } else render();
    }, {
      onState: (st) => {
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
    checkTimeArrival();
    render();
  };
  document.addEventListener('visibilitychange', onVisible);
  const tick = setInterval(() => {
    if (document.hidden) return;
    checkTimeArrival();
    render();
    if (isLeading() && Date.now() - lastPub > REPUBLISH_MS) publish();
  }, 15000);

  render();
  syncSensors();
  // A leader that reloads re-sends its status so families stay current.
  if (prog.leader && prog.track && prog.track.phase !== 'not-started') publish();

  return {
    /** Start or Carry on shows the confirm step; nothing moves until "Go to". */
    start: () => openConfirm(null),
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
          if (nx) { t.cur = nx.token; t.phase = 'traveling'; t.since = Date.now(); } else t.phase = 'finished';
        }
        saveProgress(trip.channelId, prog);
        if (prog.leader && t.phase !== 'not-started') publish();
      }
      // Asking about the next house: follow the new order unless the leader picked one by hand.
      if (confirm && !confirm.chosen) confirm.tok = candidates()[0] || null;
      render();
    },
    /** End the run on this phone (families see "not started"). Returns the old progress for Undo. */
    end: clearRun,
    restore(old) { prog = old; saveProgress(trip.channelId, prog); publish(); syncSensors(); render(); },
    progress: () => { expire(); return prog; },
    unsent: () => unsent,
    /** View only: show this progress, and the "Next" question if the leader is looking at it. */
    peek(track, step) {
      prog = { leader: !!track, track };
      confirm = step ? { tok: step.tok, mark: 'visited', skipped: [], picking: !!step.picking, chosen: true } : null;
      render();
    },
    /** Houses left with their times from now: [{ tok, arrive, late }], the current one first. */
    schedule: () => remaining(prog.track),
    currentIndex: () => (running() ? trip.stops.findIndex((s) => s.token === prog.track.cur) : -1),
    render,
    destroy() { clearInterval(tick); document.removeEventListener('visibilitychange', onVisible); if (unsub) unsub(); prog.leader = false; syncSensors(); },
  };
}
