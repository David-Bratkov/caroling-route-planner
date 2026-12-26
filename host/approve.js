import { SITE, WORD } from '../js/config.js';
import { qrCode } from '../js/qr.js';
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };
const when = (ms) => new Date(ms).toLocaleTimeString('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' });
const day = (ms) => new Date(ms).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const count = (n) => n + (n === 1 ? ' house' : ' houses');
const copy = async (text, b, done) => { try { await navigator.clipboard.writeText(text); b.textContent = done; } catch { b.textContent = 'Could not copy'; } };
let busy = false, shown = '', mine = null, handed = '';
async function send(body) {
  if (busy) return null;
  busy = true; $('err').textContent = '';
  document.querySelectorAll('#asks button, #acts button, #hand button').forEach((b) => { b.disabled = true; });
  let out = null;
  try {
    const r = await fetch('api/leader', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await r.json();
    if (r.ok) out = d; else $('err').textContent = d.error;
  } catch { $('err').textContent = 'No connection. Try again.'; }
  busy = false; shown = ''; load();
  return out;
}
function button(cls, text, what, id, sure) {
  const b = el('button', 'btn ' + cls, text);
  let armed = !sure;
  b.onclick = () => { if (armed) return send({ do: what, id }); armed = true; b.textContent = sure; setTimeout(() => { armed = false; b.textContent = text; }, 5000); };
  return b;
}
function houseList(houses, title) {
  const d = el('details'), ol = el('ol', 'host-list');
  d.append(el('summary', '', title));
  houses.forEach((h) => ol.append(el('li', '', (h.name ? h.name + ', ' : '') + h.label)));
  d.append(ol);
  return d;
}
// Houses David already has: sent along in the link (#houses=...), on this phone, or saved on this server.
async function findMine() {
  try {
    const m = /^#houses=([zj])([A-Za-z0-9_-]+)$/.exec(location.hash);
    if (m) {
      let bytes = Uint8Array.from(atob(m[2].replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
      if (m[1] === 'z') bytes = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
      return JSON.parse(new TextDecoder().decode(bytes));
    }
  } catch { $('err').textContent = 'That link is damaged. Go back and tap the button again.'; }
  try {
    const st = JSON.parse(localStorage.getItem('carolroute.state.v1')), r = st.routes.find((x) => x.id === st.activeRouteId) || st.routes[0];
    const { matrix, result, track, provider, ...route } = r;
    return route.stops.length ? { version: 2, routes: [route], seenStarters: [] } : null;
  } catch { return null; }
}
function handCard(houses, where, body) {
  const c = el('div', 'card'), b = el('button', 'btn btn-primary btn-big', 'Hand them to the leader');
  c.append(el('p', 'ask-name', count(houses.length) + ' ' + where), houseList(houses, 'Show them'), b);
  b.onclick = async () => {
    const d = await send({ do: 'handover', ...body });
    if (!d) return;
    handed = d.accepted ? 'Done. The leader has these ' + count(houses.length) + '.' : 'The leader already has a list, so it was not replaced. Yours is in his planner under More, Earlier versions.';
    history.replaceState(null, '', location.pathname); shown = ''; load();
  };
  return c;
}
function draw(d) {
  const L = d.leader, H = d.helper;
  $('say').textContent = d.locked ? (L ? 'Leader: locked, only ' + L.name : 'Leader: locked, nobody has access') : 'Leader: open, someone can ask' + (L ? '. ' + L.name + ' stays in until you approve a new phone.' : '');
  $('helper-say').textContent = d.helperLocked
    ? (H ? 'Run helper: locked, only ' + H.name : 'Run helper: locked, nobody')
    : (H ? 'Run helper: open. ' + H.name + ' stays in until you approve a different phone.' : 'Run helper: open, Tim can ask at the link below.');
  const hcard = H ? el('div', 'card') : null;
  if (hcard) hcard.append(el('p', 'ask-name', H.name), el('p', 'hint', 'Run helper since ' + when(H.at) + ', code ' + H.code));
  const same = (a, b) => JSON.stringify(a.map((h) => h.label).sort()) === JSON.stringify(b.map((h) => h.label).sort());
  const cards = [], has = d.list ? d.list.houses : [];
  if (handed) cards.push(el('p', 'card', handed));
  else {
    const own = mine && mine.routes[0].stops.map((s) => ({ name: s.publicName || '', label: s.label }));
    if (own && !same(own, has)) cards.push(handCard(own, 'on this phone', { state: mine }));
    if (d.saved && !(own && same(own, d.saved.houses))) cards.push(handCard(d.saved.houses, 'saved here ' + day(d.saved.at), {}));
  }
  $('hand').replaceChildren(...cards);
  $('who').replaceChildren(...[L ? (() => {
    const c = el('div', 'card'), p = L.progress;
    c.append(el('p', 'ask-name', L.name), el('p', 'hint', 'Leader, has access since ' + when(L.at) + ', code ' + L.code));
    if (p && p.phase !== 'not-started') c.append(el('p', '', (p.phase === 'finished' ? 'Finished, ' : 'Caroling, ') + p.sung + ' sung (' + when(p.at) + ')'));
    return c;
  })() : null, hcard].filter(Boolean));
  $('asks').replaceChildren(...d.requests.map((r) => {
    const li = el('li', 'card'), row = el('div', 'ask-row');
    li.append(el('p', 'ask-name', r.name), el('p', '', (r.role === 'run' ? 'Run helper' : 'Leader') + ', asked at ' + when(r.at)));
    const code = el('p', 'ask-code', r.code); code.prepend(el('span', 'hint', 'Code on his phone')); li.append(code);
    row.append(button('btn-primary', 'Approve', 'approve', r.id), button('', 'Decline', 'decline', r.id)); li.append(row);
    return li;
  }));
  const acts = [];
  if (d.locked) acts.push(button('btn-big', L ? 'Let in a different phone' : 'Let someone ask again', 'reopen'));
  else if (L) acts.push(button('btn-big', 'Never mind, stay locked', 'lock'));
  if (L) acts.push(button('btn-big btn-danger-ghost', 'Remove access', 'remove', null, 'Tap again to remove ' + L.name));
  if (d.helperLocked) acts.push(button('btn-big', H ? 'Let in a different helper' : 'Let a run helper ask', 'helper-reopen'));
  else if (H) acts.push(button('btn-big', 'Never mind, stay locked for the helper', 'helper-lock'));
  if (H) acts.push(button('btn-big btn-danger-ghost', 'Remove run helper', 'helper-remove', null, 'Tap again to remove ' + H.name));
  $('acts').replaceChildren(...acts);
  $('list-line').textContent = d.list ? count(has.length) + ', saved ' + day(d.list.at) : 'No houses yet. They show here when the leader adds them.';
  if (!d.list) { $('old').replaceChildren(); return; }
  const old = el('details'), ul = el('ul', 'host-list');
  old.append(el('summary', '', 'Earlier versions'), ul);
  d.versions.forEach((v) => ul.append(el('li', '', day(v.at) + ', ' + count(v.houses))));
  $('old').replaceChildren(old);
}

// ---------------------------------------------------------------- the views (nothing here can change his list)
let tab = 'my', list = null, now = null, ready = false, sent = '', channel = '';
const SCREENS = { list: 'Houses tab', map: 'Map tab', run: 'Now tab', compare: 'drive time check', away: 'another app, or the phone is locked' };
const SHEETS = { more: 'More', 'share-dlg': 'Share', versions: 'Earlier versions', 'found-dlg': 'addresses from an image or message', settings: 'Settings' };
function ago(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  return s < 90 ? 'just now' : s < 3600 ? Math.round(s / 60) + ' min ago' : day(ms);
}
function take(d) {
  if (d.list && d.list.state) { list = { at: d.list.at, state: d.list.state }; delete d.list.state; }
  if (!d.list) list = null;
  now = d;
  view();
}
function view() {
  const frame = $('view'), box = $('p-view'), any = list && list.state.routes[0].stops.length;
  const mode = { my: 'schedule', map: 'map', his: replay.on ? 'replay' : 'his' }[tab];
  $('his-pick').hidden = tab !== 'his';
  $('player').hidden = $('rp-more').hidden = mode !== 'replay';
  if (mode !== 'replay') { replay.pause(); plainFrame(); }
  $('log-switch').hidden = !now;
  if (now) { $('log-switch').textContent = now.log ? 'Log is on. Tap to turn it off' : 'Log is off. Tap to turn it on'; $('log-switch').setAttribute('aria-checked', String(now.log)); }
  $('p-my').hidden = $('p-more').hidden = tab !== 'my';
  $('p-all').hidden = tab !== 'all';
  box.hidden = tab === 'all' || (tab === 'my' && !any);
  $('phone').hidden = mode === 'replay' ? !replay.data : !any;
  const line = $('view-line');
  line.hidden = tab === 'my' || mode === 'replay' || (tab === 'map' && !!any);
  const seen = now && now.seen;
  if (!any) line.textContent = 'The leader has no houses yet.';
  else if (!seen) line.textContent = now && now.leader ? now.leader.name + ' has not opened the planner yet.' : 'Nobody is leading yet.';
  else line.textContent = now.leader.name + (seen.screen === 'away' ? ' is in ' : ' is on the ') + SCREENS[seen.screen] + (SHEETS[seen.sheet] ? ', ' + SHEETS[seen.sheet] + ' is open' : '') + '. Last seen ' + ago(Math.max(seen.at, list.at)) + '.';
  if (any && list.state.routes[0].channelId !== channel) {
    channel = list.state.routes[0].channelId;
    const f = el('iframe'); f.title = 'The caroling page'; const link = f.src = SITE + WORD + '#' + channel;
    $('all-link').textContent = link;
    $('all-send').hidden = typeof navigator.share !== 'function';
    $('all-send').onclick = () => { navigator.share({ title: 'Caroling', url: link }).catch(() => {}); };
    qrCode(link, 'QR code for the caroling link').then((svg) => { if (channel && $('all-link').textContent === link) $('all-qr').replaceChildren(svg); }).catch(() => {});
    if ($('p-all').querySelector('iframe')) $('p-all').querySelector('iframe').remove();
    $('p-all').append(f);
  }
  $('all-none').hidden = !!any;
  $('all-share').hidden = !any;
  if (mode === 'replay') { box.dataset.mode = mode; sent = ''; return; }
  if (!ready || !any || !mode) return;
  box.dataset.mode = mode;
  const track = now.track && now.track.channelId === channel ? now.track.track : null;
  const screen = mode === 'his' ? (seen && seen.screen !== 'away' ? seen.screen : track && /traveling|at-stop/.test(track.phase) ? 'run' : 'list') : mode === 'map' ? 'map' : 'list';
  const v = { mode, list: list.state, track, screen, step: mode === 'his' && seen ? seen.step : null, sheet: mode === 'his' && seen ? seen.sheet : '' };
  const key = JSON.stringify([mode, list.at, track, v.screen, v.step, v.sheet]);
  if (key !== sent) { sent = key; frame.contentWindow.CAROL_VIEW.show(v); }
  size();
}
function size() {
  const frame = $('view');
  if (tab === 'his' && replay.on) return;
  if (tab !== 'my') { frame.style.height = ''; return; }
  const main = frame.contentDocument && frame.contentDocument.querySelector('main');
  if (main) frame.style.height = Math.ceil(main.getBoundingClientRect().height + 4) + 'px';
}
function viewReady() {
  if (ready || !$('view').contentWindow.CAROL_VIEW || !$('view').contentWindow.CAROL_VIEW.show) return;
  ready = true;
  if (window.ResizeObserver) new ResizeObserver(() => { if (tab === 'my') size(); }).observe($('view').contentDocument.querySelector('main'));
  if (now) view();
}
addEventListener('message', (e) => { if (e.origin === location.origin && e.source === $('view').contentWindow && e.data === 'carol:view-ready') viewReady(); });
$('view').addEventListener('load', viewReady);
for (const t of ['my', 'map', 'his', 'all']) {
  $('tab-' + t).onclick = () => {
    tab = t;
    for (const x of ['my', 'map', 'his', 'all']) $('tab-' + x).setAttribute('aria-selected', String(x === t));
    scrollTo(0, 0);
    view();
  };
}

// ---------------------------------------------------------------- replay of the activity log
function plainFrame() {
  const f = $('view');
  if (!f.style.transform) return;
  f.style.cssText = '';
  $('phone').style.cssText = '';
  $('taps').replaceChildren();
}
const replay = {
  on: false, data: null, i: 0, clock: 0, speed: 1, timer: null, shown: '', state: null,
  async open() {
    const none = $('rp-none');
    none.textContent = 'Loading...';
    try {
      const d = await (await fetch('api/leader/log', { cache: 'no-store' })).json();
      const pick = $('rp-pick'), was = pick.value;
      pick.replaceChildren(...d.sessions.map((s) => { const o = el('option', '', day(s.from) + ' to ' + when(s.to) + ', ' + s.events + ' steps' + (s.errors ? ', ' + s.errors + ' problems' : '')); o.value = s.sid; return o; }));
      if (d.sessions.some((s) => s.sid === was)) pick.value = was;
      none.textContent = d.sessions.length ? '' : now && now.log === false ? 'The log is off.' : 'Nothing recorded yet.';
      $('rp-on').hidden = !d.sessions.length;
      if (d.sessions.length) await this.load(pick.value); else { this.data = null; view(); }
    } catch { none.textContent = 'Could not load the log. Try again.'; }
  },
  async load(sid) {
    this.pause();
    const r = await fetch('api/leader/log?sid=' + encodeURIComponent(sid), { cache: 'no-store' });
    if (!r.ok) throw new Error('gone');
    this.data = await r.json();
    $('rp-text').href = 'api/leader/log?text=1&sid=' + encodeURIComponent(sid);
    $('rp-seek').max = this.data.events.length - 1;
    view();
    this.seek(0);
  },
  /** Everything known after event i. */
  fold(i) {
    const s = { w: this.data.w, h: this.data.h, ids: [], run: null, screen: { screen: 'list', sheet: '', step: null }, y: 0, online: true, away: false };
    for (const [, k, d] of this.data.events.slice(0, i + 1)) this.step(s, k, d);
    return s;
  },
  step(s, k, d) {
    if (k === 'size') { s.w = d.w; s.h = d.h; } else if (k === 'list') s.ids = d.ids;
    else if (k === 'run') s.run = d.phase === 'none' ? null : { status: {}, history: [], ...d };
    else if (k === 'screen') { if (d.screen !== s.screen.screen) s.y = 0; if (d.screen !== 'away') s.screen = d; } else if (k === 'scroll') s.y = d.y;
    else if (k === 'saved') s.v = d.v; else if (k === 'net') s.online = d.on; else if (k === 'visible') s.away = !d.on;
  },
  seek(i) {
    this.i = Math.max(0, Math.min(i, this.data.events.length - 1));
    this.state = this.fold(this.i);
    this.clock = this.data.events[this.i][0];
    this.draw();
  },
  draw() {
    const [t, k, d] = this.data.events[this.i], s = this.state, frame = $('view'), route = this.data.route;
    $('rp-seek').value = this.i;
    const name = (x) => { const h = this.data.houses[x] || Object.values(this.data.houses).find((v) => v.token === x); return h ? h.publicName || h.label.split(',')[0] : x; };
    const say = { tap: () => 'Tapped ' + String(d.c).replace(/@(.+)$/, (m, x) => ' on ' + name(x)), list: () => ({ open: 'Opened with ', add: 'Added a house, ', delete: 'Deleted a house, ', reorder: 'New order, ' }[d.op] || '') + count(d.ids.length), edit: () => 'Edited ' + name(d.id), saved: () => 'Saved', scroll: () => 'Scrolled', size: () => 'Screen ' + d.w + ' by ' + d.h, screen: () => d.screen === 'away' ? 'Left the page' : 'On the ' + (SCREENS[d.screen] || d.screen) + (d.sheet ? ', ' + (SHEETS[d.sheet] || d.sheet) + ' open' : ''), run: () => ({ traveling: 'Heading to ' + name(d.cur), 'at-stop': 'Singing at ' + name(d.cur), finished: 'Finished the route' }[d.phase] || 'No run'), error: () => 'Error: ' + d.m + (d.at ? ' (' + d.at + ')' : ''), request: () => 'Request to ' + d.host + ': ' + d.r + ' after ' + Math.round(d.ms / 100) / 10 + ' s', net: () => d.on ? 'Back online' : 'Went offline', visible: () => d.on ? 'Came back to the page' : 'Left the page', lost: () => 'Some steps were lost while offline' }[k];
    $('rp-line').textContent = new Date(t).toLocaleTimeString('en-US', { timeZone: 'America/Los_Angeles' }) + '. ' + (say ? say() : k) + (s.online ? '' : '. Offline') + (s.away && k !== 'visible' ? '. Not on the page' : '');
    const stops = s.ids.map((id) => (this.data.lists[s.v] || {})[id] || this.data.houses[id]).filter(Boolean);
    const scale = Math.min(1, ($('p-view').clientWidth - 4) / s.w);
    Object.assign($('phone').style, { width: s.w * scale + 'px', height: s.h * scale + 'px', maxWidth: 'none' });
    Object.assign(frame.style, { width: s.w + 'px', height: s.h + 'px', transform: 'scale(' + scale + ')' });
    if (ready && route) {
      const v = { mode: 'replay', list: { version: 2, routes: [{ ...route, stops }], seenStarters: [] }, track: s.run, ...s.screen, offset: t - Date.now() };
      const key = JSON.stringify([s.ids, s.run, s.screen, s.v]);
      if (key !== this.shown || k === 'run') { this.shown = key; frame.contentWindow.CAROL_VIEW.show(v); }
      frame.contentWindow.scrollTo(0, s.y);
    }
    if (k === 'tap') { const m = el('i'); m.style.left = d.x * scale + 'px'; m.style.top = d.y * scale + 'px'; $('taps').append(m); setTimeout(() => m.remove(), 1200); }
  },
  tick() {
    const e = this.data.events;
    let next = e[this.i + 1];
    if (!next) { this.pause(); return; }
    this.clock += 100 * this.speed;
    if (next[0] - this.clock > 3000) this.clock = next[0] - 1000; // skip the waiting
    let left = 20;
    while (next && next[0] <= this.clock && left--) { this.i++; this.step(this.state, next[1], next[2]); this.draw(); next = e[this.i + 1]; }
  },
  play() {
    if (!this.data) return;
    if (this.i >= this.data.events.length - 1) this.seek(0);
    clearInterval(this.timer);
    this.timer = setInterval(() => this.tick(), 100);
    $('rp-play').textContent = 'Pause';
    $('rp-line').scrollIntoView({ block: 'start', behavior: 'smooth' });
  },
  pause() { clearInterval(this.timer); this.timer = null; $('rp-play').textContent = 'Play'; },
};
$('his-now').onclick = $('his-replay').onclick = (e) => {
  replay.on = e.target.id === 'his-replay';
  $('his-now').setAttribute('aria-pressed', String(!replay.on));
  $('his-replay').setAttribute('aria-pressed', String(replay.on));
  replay.shown = '';
  view();
  if (replay.on) replay.open();
};
$('rp-pick').onchange = () => { replay.shown = ''; replay.load($('rp-pick').value).catch(() => { $('rp-none').textContent = 'Could not load it. Try again.'; }); };
$('rp-seek').oninput = () => { replay.pause(); replay.seek(Number($('rp-seek').value)); };
$('rp-play').onclick = () => (replay.timer ? replay.pause() : replay.play());
$('rp-speed').onclick = () => { replay.speed = { 1: 2, 2: 5, 5: 1 }[replay.speed]; $('rp-speed').textContent = replay.speed + 'x'; };
$('rp-err').onclick = () => {
  const bad = (x) => x[1] === 'error' || (x[1] === 'request' && x[2].r !== '200');
  const i = replay.data.events.findIndex((x, k) => k > replay.i && bad(x));
  replay.pause();
  if (i >= 0) replay.seek(i); else $('rp-line').textContent = 'No more problems after this.';
};
$('log-switch').onclick = () => { if (now) send({ do: now.log ? 'log-off' : 'log-on' }); };

async function load() {
  if (busy) return;
  try {
    const r = await fetch('api/leader?have=' + (list ? list.at : ''), { cache: 'no-store' }), d = await r.json();
    if (!r.ok) throw new Error(d.error);
    take(d);
    if (!busy && JSON.stringify(d) !== shown) { shown = JSON.stringify(d); draw(d); }
    if ($('err').dataset.net) { $('err').textContent = ''; delete $('err').dataset.net; }
  } catch (e) { $('err').textContent = 'Cannot check right now. Trying again.'; $('err').dataset.net = '1'; }
}
// Church sign-ups, only to look at: the leader's planner shows them by itself (js/signup-inbox.js).
async function signups() {
  try {
    const r = await fetch('api/signups', { cache: 'no-store' }), rows = r.ok ? (await r.json()).rows.filter((x) => x.address) : [];
    if (!rows.length) return;
    $('signups').append(el('h2', '', 'Church sign-ups'), el('p', 'hint', 'The leader sees these by himself, in his list. You do not have to send them.'), houseList(rows.map((x) => ({ name: x.household || '', label: x.address })), count(rows.length)));
  } catch { /* not available */ }
}
// Does the church run the newest version that passed the tests? (live/update.sh there takes it by itself.)
const REPO = 'https://api.github.com/repos/David-Bratkov/caroling-route-planner/commits/release';
async function siteVersion() {
  if (document.hidden) return;
  const line = $('site-line'), get = async (u) => { const r = await fetch(u, { cache: 'no-store', signal: AbortSignal.timeout(15000) }); if (!r.ok) throw new Error(r.status); return r.json(); };
  let here, want;
  try { here = (await get(SITE + 'live/health')).commit; } catch { line.textContent = 'The public site at church does not answer right now.'; return; }
  try { want = await get(REPO); } catch { line.textContent = 'Cannot check right now whether the public site has the newest version.'; return; }
  if (here === want.sha) { line.textContent = 'The public site has the newest version.'; return; }
  const t = now && now.track && now.track.track, late = Date.now() - Date.parse(want.commit.committer.date) > 20 * 60000;
  line.textContent = t && /traveling|at-stop/.test(t.phase) ? 'A new version of the public site waits until the caroling run ends.'
    : late ? 'The public site is behind: the newest version did not go in. It either failed there and the old one was kept, or a run was never finished. Nobody has to do anything for caroling to work.'
    : 'A new version of the public site is on its way. This takes a few minutes.';
}
setTimeout(siteVersion, 2000); setInterval(siteVersion, 4 * 60000);
$('link').textContent = SITE + 'lead';
$('helper-link').textContent = SITE + 'lead?run';
$('all-copy').onclick = () => copy($('all-link').textContent, $('all-copy'), 'Link copied');
$('copy').onclick = () => copy($('link').textContent, $('copy'), 'Link copied');
$('helper-copy').onclick = () => copy($('helper-link').textContent, $('helper-copy'), 'Link copied');
findMine().then((x) => { mine = x && x.routes && x.routes[0] && x.routes[0].stops.length ? x : null; load(); });
addEventListener('hashchange', () => { if (location.hash) location.reload(); });
signups(); setInterval(() => { if (!document.hidden) load(); }, 4000); document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
