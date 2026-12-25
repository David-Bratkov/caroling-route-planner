// Carol Route: standalone caroler group page (go.html).
//
// The route arrives in the link FRAGMENT (go.html#r=<payload>), so it never
// reaches any server. The payload holds only what the group needs to caravan:
// name, channel id, ordered stops (address, coordinates, public name, token,
// planned arrival, minutes per house) and the start time. It is versioned and
// compressed (deflate-raw + base64url), with a plain base64url JSON fallback.
//
// This module also exports the link codec for the organizer page (js/app.js).
// The page itself only boots when loaded by go.html (body[data-page="go"]).
import { haversineMatrix } from './optimize.js';
import { buildStatus, publishStatus, subscribe } from './live.js';
import * as store from './store.js';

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

const $ = (sel, root = document) => root.querySelector(sel);

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return node;
}

const fmtTime = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), 3200);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = el('textarea', { style: 'position:fixed;opacity:0;top:0;left:0' });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}

function metersBetween(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

const IS_IOS = typeof navigator !== 'undefined' && (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
const NAV_APPS = {
  google: { name: 'Google Maps', url: (p) => `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}&travelmode=driving` },
  apple: { name: 'Apple Maps', url: (p) => `https://maps.apple.com/?daddr=${p.lat},${p.lng}&dirflg=d` },
  waze: { name: 'Waze', url: (p) => `https://waze.com/ul?ll=${p.lat},${p.lng}&navigate=yes` },
};
const navApp = () => store.getPrefs().navApp || (IS_IOS ? 'apple' : 'google');

const LAST_KEY = 'carolroute.go.last';
const progressKey = (c) => 'carolroute.go.' + c;

let R = null; // decoded route
let model = null; // { points, durations, serviceSec, sig }
let saved = { leader: false, track: null, sig: '' };
let followStatus = null;
let sentAt = new Set(); // updatedAt of statuses this phone sent
let lastSentAt = null;
let foreignLeader = false;
let wakeLock = null;
let geoTimer = null;
let promptDismissed = {};

// ---- persistence

function loadProgress() {
  try {
    const p = JSON.parse(localStorage.getItem(progressKey(R.channelId)));
    if (p && p.sig === model.sig && (!p.track || (Array.isArray(p.track.status) && p.track.status.length === R.stops.length))) return { leader: !!p.leader, track: p.track || null, sig: p.sig };
  } catch { /* ignore */ }
  return { leader: false, track: null, sig: model.sig };
}

function persist() {
  try { localStorage.setItem(progressKey(R.channelId), JSON.stringify(saved)); } catch { toast('Could not save progress on this phone.'); }
}

// ---- tracking model (same rules as the organizer page's Go view)

function buildModel(route) {
  const start = route.start || route.stops[0];
  const points = [start, ...route.stops];
  const durations = haversineMatrix(points).durations;
  route.stops.forEach((s, i) => { if (Number.isFinite(s.legSec)) durations[i][i + 1] = s.legSec; });
  const serviceSec = points.map((_, i) => (i === 0 ? 0 : 60 * (route.stops[i - 1].minutes || route.minutesPerHouse || 5)));
  return { points, durations, serviceSec, sig: route.stops.map((s) => s.token).join(',') };
}

const stopAt = (i) => ({ ...R.stops[i], pi: i + 1, status: saved.track ? saved.track.status[i] : 'pending' });
const travelSec = (a, b) => { const v = model.durations[a] && model.durations[a][b]; return Number.isFinite(v) ? v : 0; };

function nextPending(t, from) {
  for (let i = from; i < t.status.length; i++) if (t.status[i] === 'pending') return i;
  return -1;
}

function newTrack() {
  return { phase: 'not-started', cur: 0, fromPoint: 0, since: Date.now(), status: R.stops.map(() => 'pending'), history: [] };
}

/** Remaining schedule from now: [{i, arrive, depart}], starting with the current stop. */
function remainingTimeline(t, now = Date.now()) {
  const out = [];
  if (!t || t.phase === 'finished' || t.phase === 'not-started') return out;
  const pi0 = t.cur + 1;
  let clock;
  if (t.phase === 'at-stop') {
    const depart = Math.max(now, t.since + model.serviceSec[pi0] * 1000);
    out.push({ i: t.cur, arrive: t.since, depart, here: true });
    clock = depart;
  } else {
    const arrive = Math.max(now, t.since + travelSec(t.fromPoint, pi0) * 1000);
    out.push({ i: t.cur, arrive, depart: arrive + model.serviceSec[pi0] * 1000 });
    clock = arrive + model.serviceSec[pi0] * 1000;
  }
  let pos = pi0;
  for (let i = nextPending(t, t.cur + 1); i >= 0; i = nextPending(t, i + 1)) {
    const arrive = clock + travelSec(pos, i + 1) * 1000;
    out.push({ i, arrive, depart: arrive + model.serviceSec[i + 1] * 1000 });
    clock = arrive + model.serviceSec[i + 1] * 1000;
    pos = i + 1;
  }
  return out;
}

function publicStatus() {
  const t = saved.track;
  const activeIdx = R.stops.map((_, i) => i).filter((i) => t.status[i] !== 'skipped');
  const now = Date.now();
  let ci = -1;
  let etaNextMs;
  if (t.phase === 'traveling' || t.phase === 'at-stop') {
    ci = activeIdx.indexOf(t.cur);
    const rem = remainingTimeline(t, now);
    const target = t.phase === 'traveling' ? rem[0] : rem[1];
    if (target) etaNextMs = Math.max(0, target.arrive - now);
  }
  return buildStatus({
    routeName: R.name,
    stops: activeIdx.map((i) => ({ token: R.stops[i].token, publicLabel: R.stops[i].publicName })),
    currentIndex: ci,
    state: t.phase,
    etaNextMs,
    now,
  });
}

function setChan(kind, text) {
  const box = $('#go-chan');
  box.dataset.state = kind;
  $('.chan-text', box).textContent = text;
}

async function publishNow() {
  if (!saved.leader || !saved.track) return;
  setChan('connecting', 'Sending update...');
  try {
    const status = publicStatus();
    sentAt.add(status.updatedAt);
    const res = await publishStatus(R.channelId, status);
    if (!res.ok) { setChan('offline', 'Update not sent yet. It will retry.'); return; }
    lastSentAt = Date.now();
    setChan('live', `Update sent ${fmtTime(lastSentAt)}`);
  } catch (e) {
    setChan('offline', 'Could not send: ' + e.message);
  }
}

function trackAction(kind) {
  hidePrompt();
  let t = saved.track;
  if (kind === 'start') {
    saved.track = t = newTrack();
    t.phase = 'traveling';
    t.cur = nextPending(t, 0);
    t.since = Date.now();
    saved.leader = true;
    foreignLeader = false;
  } else {
    if (!t || !saved.leader) return;
    if (kind === 'undo') {
      const prev = t.history.pop();
      if (!prev) return;
      Object.assign(t, prev, { history: t.history });
    } else {
      const snap = JSON.parse(JSON.stringify(t));
      delete snap.history;
      const now = Date.now();
      if (kind === 'arrived' && t.phase === 'traveling') {
        t.history.push(snap);
        t.phase = 'at-stop';
        t.since = now;
      } else if ((kind === 'done' && t.phase === 'at-stop') || (kind === 'skip' && (t.phase === 'traveling' || t.phase === 'at-stop'))) {
        t.history.push(snap);
        t.status[t.cur] = kind === 'done' ? 'visited' : 'skipped';
        if (t.phase === 'at-stop') t.fromPoint = t.cur + 1;
        const n = nextPending(t, t.cur + 1);
        if (n < 0) t.phase = 'finished'; else { t.phase = 'traveling'; t.cur = n; }
        t.since = now;
      } else return;
      if (t.history.length > 50) t.history.shift();
    }
  }
  persist();
  render();
  publishNow();
}

/** Become the leader, picking up where the live status says the group is. */
function takeOver() {
  if (!confirm('Make this phone the leader? Only one phone should send updates.')) return;
  const t = newTrack();
  const s = followStatus;
  if (s && s.state !== 'not-started') {
    const idx = (tok) => R.stops.findIndex((x) => x.token === tok);
    if (s.state === 'finished') {
      t.phase = 'finished';
      t.status = t.status.map(() => 'visited');
    } else {
      const ci = s.current ? idx(s.current.token) : -1;
      R.stops.forEach((x, i) => {
        if (!Object.prototype.hasOwnProperty.call(s.away || {}, x.token)) t.status[i] = i < ci ? 'visited' : 'skipped';
      });
      if (ci >= 0) {
        t.cur = ci;
        t.phase = s.state;
        let prev = -1;
        for (let i = ci - 1; i >= 0; i--) if (t.status[i] === 'visited') { prev = i; break; }
        t.fromPoint = prev + 1;
      }
    }
    t.since = Date.now();
  }
  saved = { ...saved, leader: true, track: t };
  foreignLeader = false;
  persist();
  render();
  if (t.phase !== 'not-started') publishNow();
}

function stepDown() {
  saved.leader = false;
  foreignLeader = false;
  persist();
  render();
}

function resetTrack() {
  if (!saved.track || !confirm('Reset tracking for this route? Families will see "not started".')) return;
  saved.track = newTrack();
  persist();
  render();
  publishNow();
}

// ---- rendering

function setNav(target) {
  const main = $('#nav-main');
  const alt = $('#nav-alt');
  if (!target || !Number.isFinite(target.lat)) { main.hidden = true; alt.hidden = true; return; }
  const pref = navApp();
  main.hidden = false;
  main.href = NAV_APPS[pref].url(target);
  main.textContent = 'Navigate';
  main.setAttribute('aria-label', `Navigate to ${target.publicName || target.label} with ${NAV_APPS[pref].name}`);
  main.dataset.app = pref;
  Object.keys(NAV_APPS).filter((k) => k !== pref).forEach((k, j) => {
    const a = $(`#nav-alt-${j + 1}`);
    a.href = NAV_APPS[k].url(target);
    a.textContent = NAV_APPS[k].name;
    a.dataset.app = k;
  });
  alt.hidden = false;
  $('#copy-address').dataset.address = target.label || '';
}

function setCard({ label, name, addr, eta, target }) {
  $('#next-label').textContent = label;
  $('#next-name').textContent = name;
  $('#next-addr').textContent = addr || '';
  $('#next-eta').textContent = eta || '';
  setNav(target);
}

function renderSchedule(rows) {
  const list = $('#go-remaining');
  list.innerHTML = '';
  for (const r of rows) {
    const s = R.stops[r.i];
    list.append(el('li', { class: 'tl' }, el('div', { class: 'tl-row' },
      el('div', { class: 'tl-body' }, el('div', { class: 'tl-name' }, s.publicName), el('div', { class: 'tl-addr' }, s.label)),
      r.time ? el('time', { class: 'tl-time' }, fmtTime(r.time)) : null,
    )));
  }
}

const btns = () => ({ start: $('#g-start'), arrived: $('#g-arrived'), done: $('#g-done'), skip: $('#g-skip'), undo: $('#g-undo'), reset: $('#g-reset'), take: $('#g-takeover'), step: $('#g-stepdown') });

function render() {
  if (!R) return;
  const btn = btns();
  Object.values(btn).forEach((b) => { b.hidden = true; });
  $('#go-after').textContent = '';
  const t = saved.track;
  const running = t && t.phase !== 'not-started';
  const othersStarted = followStatus && followStatus.state !== 'not-started';

  if (!saved.leader && othersStarted) return renderFollower(btn);

  if (saved.leader && foreignLeader) {
    $('#go-role').textContent = 'Another phone is also sending updates. Only one phone should lead.';
    btn.step.hidden = false;
  } else {
    $('#go-role').textContent = saved.leader ? 'This phone is the leader: it sends updates to families.' : 'Press Start on one phone only. That phone becomes the leader; the others follow along.';
  }

  if (!running) {
    btn.start.hidden = false;
    const first = R.stops[0];
    const meet = R.start && R.start.label ? `Meet at ${R.start.label}. ` : '';
    setCard({
      label: 'First house',
      name: first.publicName,
      addr: first.label,
      eta: `${meet}Start ${fmtTime(R.startTime)}, ${R.stops.length} houses.${first.arrive ? ` First arrival about ${fmtTime(first.arrive)}.` : ''}`,
      target: first,
    });
    renderSchedule(R.stops.map((s, i) => ({ i, time: s.arrive })));
    return;
  }

  const now = Date.now();
  const rem = remainingTimeline(t, now);
  const visited = t.status.filter((s) => s === 'visited').length;
  const skipped = t.status.filter((s) => s === 'skipped').length;
  btn.undo.hidden = !t.history.length;
  btn.reset.hidden = false;
  $('#go-after').textContent = `${visited} of ${R.stops.length} sung${skipped ? `, ${skipped} skipped` : ''}${R.roadTimes ? '' : '. Times are straight-line estimates'}.`;
  renderSchedule(rem.map((r) => ({ i: r.i, time: r.arrive })));

  if (t.phase === 'finished') {
    let target = null;
    if (R.endMode === 'round' && R.start) target = { ...R.start, publicName: 'the start' };
    else if (R.endMode === 'fixed' && R.end) target = { ...R.end, publicName: 'the end point' };
    setCard({ label: 'All done', name: 'Route complete', addr: target ? `Head to ${target.publicName}: ${target.label}` : 'Thank you, carolers!', eta: `Finished ${fmtTime(t.since)}`, target });
    return;
  }
  const cur = stopAt(t.cur);
  const curRem = rem[0];
  const nx = rem[1] ? R.stops[rem[1].i] : null;
  btn.skip.hidden = false;
  if (t.phase === 'traveling') {
    btn.arrived.hidden = false;
    const mins = Math.max(1, Math.round((curRem.arrive - now) / 60000));
    setCard({ label: 'Next house', name: cur.publicName, addr: cur.label, eta: `Arrive about ${fmtTime(curRem.arrive)} (${mins} min)`, target: cur });
  } else {
    btn.done.hidden = false;
    setCard({
      label: 'Singing at',
      name: cur.publicName,
      addr: cur.label,
      eta: nx ? `Leave by ${fmtTime(curRem.depart)}. Then ${nx.publicName}, about ${fmtTime(rem[1].arrive)}.` : 'Last house.',
      target: null,
    });
  }
}

/** Not the leader: show what the leader's phone says, with addresses looked up by token. */
function renderFollower(btn) {
  btn.take.hidden = false;
  $('#go-role').textContent = 'Following the leader\'s phone. Updates appear here automatically.';
  const s = followStatus;
  const byToken = (tok) => R.stops.find((x) => x.token === tok);
  const upcoming = R.stops.map((x, i) => ({ i, a: s.away ? s.away[x.token] : undefined })).filter((r) => typeof r.a === 'number').sort((a, b) => a.a - b.a);
  renderSchedule(upcoming.map((r) => ({ i: r.i, time: R.stops[r.i].arrive })));
  if (s.state === 'finished') { setCard({ label: 'All done', name: 'Route complete', addr: 'Thank you, carolers!' }); return; }
  const cur = s.current && byToken(s.current.token);
  const nxt = s.next && byToken(s.next.token);
  const name = (x, lab) => (x && x.publicName) || lab || 'Next house';
  $('#go-after').textContent = `${upcoming.length} of ${R.stops.length} houses to go.`;
  if (s.state === 'traveling') {
    const mins = s.current && s.current.eta ? Math.max(1, Math.round((s.current.eta - Date.now()) / 60000)) : null;
    setCard({ label: 'Next house', name: name(cur, s.current && s.current.label), addr: cur ? cur.label : '', eta: mins ? `Arrive in about ${mins} min` : '', target: cur || null });
  } else {
    setCard({ label: 'Singing at', name: name(cur, s.current && s.current.label), addr: cur ? cur.label : '', eta: s.next ? `Then ${name(nxt, s.next.label)}` : 'Last house.', target: null });
  }
}

// ---- arrival prompt, auto-detect, wake lock

function currentTarget() {
  const t = saved.track;
  if (!saved.leader || !t || t.phase !== 'traveling') return null;
  return stopAt(t.cur);
}

function showPrompt(stop) {
  if (!stop) return;
  const d = promptDismissed[stop.token];
  if (d && Date.now() - d < 90 * 1000) return;
  $('#arrive-q').textContent = `Arrived at ${stop.publicName}?`;
  $('#arrive-prompt').hidden = false;
  $('#arrive-prompt').dataset.stop = stop.token;
  $('#arrive-yes').focus();
}

function hidePrompt() { $('#arrive-prompt').hidden = true; }

function checkLocation() {
  const stop = currentTarget();
  if (!stop || !store.getPrefs().autoArrive || !('geolocation' in navigator)) return;
  navigator.geolocation.getCurrentPosition((pos) => {
    const d = metersBetween({ lat: pos.coords.latitude, lng: pos.coords.longitude }, stop);
    $('#auto-arrive-status').textContent = `About ${Math.round(d)} m from ${stop.publicName}.`;
    if (d <= 80) showPrompt(stop);
  }, (err) => {
    $('#auto-arrive-status').textContent = `Location unavailable: ${err.message}`;
  }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 15000 });
}

function setupAutoArrive() {
  if (geoTimer) { clearInterval(geoTimer); geoTimer = null; }
  const on = !!store.getPrefs().autoArrive;
  $('#auto-arrive').checked = on;
  if (!on) { $('#auto-arrive-status').textContent = ''; return; }
  checkLocation();
  geoTimer = setInterval(() => { if (!document.hidden) checkLocation(); }, 20000);
}

async function requestWakeLock() {
  if (!('wakeLock' in navigator) || document.hidden || wakeLock) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch { wakeLock = null; }
}

function onVisible() {
  if (document.hidden || !R) return;
  render();
  requestWakeLock();
  const stop = currentTarget();
  if (stop) showPrompt(stop); // back from the maps app: ask right away
  if (store.getPrefs().autoArrive) checkLocation();
}

// ---- boot

function showError(msg) {
  $('#go-route-name').textContent = 'Caroler group';
  setCard({ label: 'Link problem', name: 'Could not open the route', addr: msg });
  setChan('offline', 'Not connected');
}

function wire() {
  $('#g-start').addEventListener('click', () => trackAction('start'));
  $('#g-arrived').addEventListener('click', () => trackAction('arrived'));
  $('#g-done').addEventListener('click', () => trackAction('done'));
  $('#g-skip').addEventListener('click', () => trackAction('skip'));
  $('#g-undo').addEventListener('click', () => trackAction('undo'));
  $('#g-reset').addEventListener('click', resetTrack);
  $('#g-takeover').addEventListener('click', takeOver);
  $('#g-stepdown').addEventListener('click', stepDown);
  $('#arrive-yes').addEventListener('click', () => trackAction('arrived'));
  $('#arrive-no').addEventListener('click', () => {
    const id = $('#arrive-prompt').dataset.stop;
    if (id) promptDismissed[id] = Date.now();
    hidePrompt();
  });
  const navSel = $('#nav-app');
  navSel.value = navApp();
  navSel.addEventListener('change', () => { store.setPref('navApp', navSel.value); render(); });
  $('#copy-address').addEventListener('click', async (e) => {
    const ok = await copyText(e.target.dataset.address || '');
    e.target.textContent = ok ? 'Copied' : 'Copy failed';
    setTimeout(() => { e.target.textContent = 'Copy address'; }, 1600);
  });
  $('#auto-arrive').addEventListener('change', (e) => { store.setPref('autoArrive', e.target.checked); setupAutoArrive(); });
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('hashchange', () => location.reload());
}

async function boot() {
  wire();
  let value = new URLSearchParams(location.hash.slice(1)).get('r');
  if (!value) {
    // Opened from the home screen without the fragment: reuse this phone's last group link.
    try { value = localStorage.getItem(LAST_KEY); } catch { value = null; }
    if (value) history.replaceState(null, '', '#r=' + value);
  }
  if (!value) { showError('This page needs the caroler group link from the organizer. Open the full link they sent.'); return; }
  try {
    R = await decodeRouteLink(value);
  } catch (e) {
    showError(e.message);
    return;
  }
  try { localStorage.setItem(LAST_KEY, value); } catch { /* ignore */ }
  model = buildModel(R);
  saved = loadProgress();
  document.title = `${R.name}: Carol Route`;
  $('#go-route-name').textContent = R.name;
  $('#go-settings').hidden = false;
  render();
  setupAutoArrive();
  requestWakeLock();
  setInterval(() => { if (!document.hidden) render(); }, 20000);

  try {
    subscribe(R.channelId, (s) => {
      followStatus = s;
      if (saved.leader) {
        if (!sentAt.has(s.updatedAt) && lastSentAt && s.updatedAt > lastSentAt && s.state !== 'not-started') { foreignLeader = true; render(); }
        else if (lastSentAt) setChan('live', `Live. Families see updates. Last sent ${fmtTime(lastSentAt)}`);
      } else render();
    }, {
      onState: (s) => {
        if (saved.leader && s === 'live' && lastSentAt) return;
        setChan(s, { live: 'Group live', connecting: 'Connecting...', offline: 'Offline, retrying' }[s] || s);
      },
    });
  } catch (e) {
    setChan('offline', 'Bad group code in the link');
  }
  // A leader that reloads re-sends its status so families stay current.
  if (saved.leader && saved.track && saved.track.phase !== 'not-started') publishNow();
}

if (typeof document !== 'undefined' && document.body && document.body.dataset.page === 'go') boot();
