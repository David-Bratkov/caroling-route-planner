// The one live page for carolers and families: SITE/2026#<code> (js/config.js WORD; the church server gives
// this page for that word), or the older display.html?c=<code>[&h=<token>].
// Shows only what live.js publishes: the current house and the next house, each with its
// address. Never the full route. With an h param (old per-house links) a small line on top
// says where that household stands ("You are next!"); the rest of the page is the same.
import { isStale, mapOf, routeOf, subscribe, viewForHousehold } from './live.js';
import { NAV_APPS, navApp } from './run.js';
import { fmtTime } from './tz.js';
import { el, toast, copyText } from './ui.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const CODE = /^#(?:%23|#|\/)*([A-Za-z0-9_-]{20})(?![A-Za-z0-9_-])/; // apps may add a dot, a space or tracking after it: // what newChannelId() makes; a cut-off link does not fit
const LINK = 'carolroute.link'; // the link this phone opened last: { code, at }
let channel = params.get('c');
if (!channel) {
  const hit = CODE.exec(location.hash);
  let old = null;
  try { old = JSON.parse(localStorage.getItem(LINK)); } catch { /* none */ }
  if (hit) channel = hit[1];
  else if (!location.hash && old && Date.now() - old.at < 2 * 86400e3 && CODE.test('#' + old.code)) {
    channel = old.code;
    history.replaceState(null, '', '#' + channel); // so reload, bookmarks and sharing keep working
  }
}
if (CODE.test('#' + channel)) { try { localStorage.setItem(LINK, JSON.stringify({ code: channel, at: Date.now() })); } catch { /* not kept */ } }
addEventListener('hashchange', () => location.reload()); // another link opened in the same tab
const token = params.get('h');

const STANDBY = 'Gather at church'; // the very beginning, until the leader starts to the first house
const BY_ITSELF = 'This page updates by itself. Keep it open.';
let last = null;
let seen = false; // this page has shown a status
let reached = false; // the live status answered at least once

function ago(ms) {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  return fmtTime(ms);
}

const mins = (eta) => Math.max(1, Math.ceil((eta - Date.now()) / 60000));
const hasPlace = (p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lng);

let offline = false; // no way to the live status at all, until it is back
let offlineTimer = null;
const OFFLINE_WAIT = 5000; // a short reconnect must not show the WiFi message

function showEmpty(headline, detail) {
  $('d-empty').hidden = false;
  $('d-headline').textContent = headline;
  $('d-detail').textContent = detail || '';
}

function render() {
  if (last && isStale(last)) last = null; // nobody finished: do not leave an old address up
  const s = last;
  $('d-route').textContent = s && s.routeName ? s.routeName : 'Carolers live';
  $('d-updated').textContent = s ? `Updated ${ago(s.updatedAt)}` : '';

  if (token) {
    const v = viewForHousehold(s, token);
    const show = s && ['here', 'coming', 'next', 'soon'].includes(v.tone);
    $('d-you').hidden = !show;
    $('d-you').textContent = show ? v.headline : '';
    $('d-you').dataset.tone = v.tone;
  }

  const cur = s && s.state !== 'finished' ? s.current : null;
  const nxt = null; // owner: show only the current house, never the next one
  $('display').dataset.tone = !s ? 'waiting' : s.state === 'at-stop' ? 'here' : s.state === 'traveling' ? 'coming' : s.state === 'finished' ? 'done' : 'idle';

  // Now
  $('d-now').hidden = !cur;
  $('d-empty').hidden = true;
  if (!s && offline) showEmpty("Can't get live updates here", 'Turn off WiFi and try again.');
  else if (!s && reached && !seen) showEmpty(STANDBY, BY_ITSELF + ' If nothing changes, open the caroling link from your group again.');
  else if (!s && reached) showEmpty(STANDBY, BY_ITSELF); // only an old run is left
  else if (!s) showEmpty('Waiting for the carolers', BY_ITSELF);
  else if (s.state === 'finished') showEmpty('Caroling is done for tonight', 'Thank you, and merry Christmas!');
  else if (s.state === 'not-started') showEmpty(STANDBY, BY_ITSELF);
  if (cur) {
    $('d-now-label').textContent = 'Current house';
    $('d-now-name').textContent = cur.label || 'Next house';
    $('d-now-addr').textContent = cur.address || '';
    const dir = $('d-dir');
    dir.hidden = !hasPlace(cur);
    if (hasPlace(cur)) {
      const app = NAV_APPS[navApp()];
      dir.href = app.url(cur);
      dir.setAttribute('aria-label', `Directions to ${cur.label || 'this house'} in ${app.name}`);
    }
    $('d-copy').hidden = !cur.address;
  }

  drawRoute(s);
  drawMap(s);

  // Next (before the start this is the first house)
  $('d-next').hidden = !nxt;
  if (nxt) {
    $('d-next-label').textContent = s.state === 'not-started' ? 'First house' : 'Next';
    $('d-next-name').textContent = nxt.label || 'Next house';
    $('d-next-addr').textContent = nxt.address || '';
    $('d-next-eta').textContent = nxt.eta ? `About ${fmtTime(nxt.eta)} (${mins(nxt.eta)} min)` : (s.state === 'traveling' ? 'After this one' : '');
  }
}

/** The Map tab: the whole route, or the current house only when the leader's phone is on an older version (js/carol-map.js, loaded the first time someone opens it). Never throws. */
let mapKey = '';
let mapPage = null;
let places = { names: '', map: null }; // the last whole route: with two leaders, one phone may still send none
function drawMap(s) {
  let route = null;
  try {
    const list = routeOf(s), names = JSON.stringify(list.map((h) => h.name));
    route = mapOf(s);
    if (route) places = { names, map: route };
    else if (s && s.state !== 'finished' && places.map && places.names === names) route = { ...places.map, stops: places.map.stops.map((h) => ({ ...h, state: (list[h.n - 1] || h).state })) };
  } catch { /* the current house then */ }
  if (!document.body.classList.contains('show-map')) { mapKey = ''; return; } // drawn again when it is opened
  const c = s && s.state !== 'finished' && hasPlace(s.current) ? s.current : null;
  const view = { route, now: c && { name: c.label || 'Current house', lat: c.lat, lng: c.lng }, done: !!s && s.state === 'finished' };
  const key = JSON.stringify(view);
  if (key === mapKey) return;
  mapKey = key;
  mapPage ??= import('./carol-map.js').catch((e) => { mapPage = null; throw e; });
  mapPage.then((m) => { if (key === mapKey) m.showMap($('d-map'), view); }).catch((e) => {
    console.warn('Map:', e);
    if (key !== mapKey) return;
    mapKey = ''; // the next redraw tries again
    $('d-map').replaceChildren(el('p', { class: 'hint' }, 'The map could not load. Trying again.'));
  });
}
addEventListener('carol-tab', () => { if (document.body.classList.contains('standby')) drawMap(null); else render(); });

/** The whole route in order, names only. The address and directions are on the current house's card. */
let drawn = '';
function drawRoute(s) {
  const list = routeOf(s);
  $('d-route-box').hidden = !list.length;
  const key = JSON.stringify(list);
  if (key === drawn) return;
  drawn = key;
  $('d-route-list').replaceChildren(...list.map((h) => el('li', { class: `rt${h.state === 'todo' ? '' : ' rt-' + h.state}`, 'aria-current': h.state === 'now' ? 'step' : null },
    el('span', { class: 'rt-dot', 'aria-hidden': 'true' }, { done: '\u2713', skipped: '\u2013' }[h.state] || String(h.n)),
    el('span', { class: 'rt-name' }, h.name),
    h.state === 'done' || h.state === 'skipped' ? el('span', { class: 'rt-tag' }, h.state === 'done' ? 'Sung' : 'Skipped') : null)));
}

function setChan(state) {
  if ((offline || offlineTimer) && state === 'connecting') return;
  clearTimeout(offlineTimer);
  offlineTimer = null;
  if (state !== 'offline' && offline) { offline = false; render(); }
  if ((state === 'live' || state === 'polling') && !reached) setTimeout(() => { reached = true; render(); }, 1200); // the status itself comes a moment later
  if (state === 'offline' && !offline) offlineTimer = setTimeout(() => { offlineTimer = null; offline = true; render(); setChan('offline'); }, OFFLINE_WAIT);
  const text = { live: 'Live', polling: 'Live (slow mode)', connecting: 'Connecting...', offline: !offline || !last ? 'Offline, retrying' : "Can't get live updates here. Turn off WiFi and try again." }[state] || state;
  const el = $('d-chan');
  el.dataset.state = state === 'polling' ? 'live' : state;
  el.querySelector('.chan-text').textContent = text;
}

$('d-copy').addEventListener('click', async () => {
  const a = last && last.current && last.current.address;
  if (!a) return;
  toast((await copyText(a)) ? 'Address copied' : 'Could not copy');
});

$('d-copy-link').addEventListener('click', async () => {
  const u = new URL(location.href);
  for (const k of [...u.searchParams.keys()]) if (k !== 'c') u.searchParams.delete(k); // never pass on a family's own link
  toast((await copyText(u.href)) ? 'Link copied' : 'Could not copy');
});

// Keep the screen awake (phones on the dashboard or propped on a windowsill).
let lock = null;
async function wake() {
  if (!('wakeLock' in navigator) || document.hidden || lock) return;
  try {
    lock = await navigator.wakeLock.request('screen');
    lock.addEventListener('release', () => { lock = null; });
  } catch { lock = null; }
}

/** No link, or a cut-off one: only this message. */
function standby() {
  $('d-route').textContent = 'Carolers live';
  showEmpty(STANDBY, 'This link is missing its ending, so the route cannot show. Ask the leader to share the link again, and tap it instead of typing it.');
  $('d-chan').hidden = true;
  document.body.classList.add('standby'); // nothing to tap
}

if (!channel) standby();
else {
  try {
    subscribe(channel, (s) => { last = s; seen = true; render(); }, { onState: setChan });
    render();
    setInterval(() => { if (!document.hidden) render(); }, 15000); // keep ETA minutes and "updated" fresh
    wake();
    addEventListener('pointerdown', wake, { passive: true }); // iPhones allow it only after a tap
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { wake(); render(); } });
  } catch { standby(); }
}
