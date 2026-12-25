// Carol Route: organizer (#admin, #compare) and caroler group (#go) app for index.html.
import { solveRoute, evaluateOrder, compareMatrices, haversineMatrix } from './optimize.js';
import { autocomplete, pickGooglePlace, geocode, loadGoogle, getMatrix, getRouteLine } from './geo.js';
import { newChannelId, newStopToken, buildStatus, publishStatus, subscribe } from './live.js';
import * as store from './store.js';
import { SAMPLE_ROUTE } from './sample.js';

// ================================================================== helpers

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k === 'value') node.value = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

const fmtTime = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const fmtMin = (sec) => {
  if (sec == null || !Number.isFinite(sec)) return 'n/a';
  const m = Math.round(sec / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
};
const fmtMiles = (m) => (m == null || !Number.isFinite(m) ? 'n/a' : `${(m / 1609.344).toFixed(1)} mi`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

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

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function metersBetween(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

const PROVIDER_NAMES = { osrm: 'OSRM', valhalla: 'Valhalla', google: 'Google', straight: 'Straight line' };

// ================================================================== state

let state = store.load();
let googleKey = store.getGoogleKey();
let googleReady = null;

const activeRoute = () => state.routes.find((r) => r.id === state.activeRouteId) || null;

function persist() {
  if (!store.save(state)) toast('Could not save on this device (storage full or private mode).');
}

function ensureIds(route) {
  if (!route.channelId) route.channelId = newChannelId();
  for (const s of route.stops) if (!s.token) s.token = newStopToken();
  return route;
}

function availableProviders() {
  return googleKey ? ['osrm', 'valhalla', 'google', 'straight'] : ['osrm', 'valhalla', 'straight'];
}

async function ensureGoogle() {
  if (!googleKey) throw new Error('No Google key set');
  if (!googleReady) googleReady = loadGoogle(googleKey).catch((e) => { googleReady = null; throw e; });
  return googleReady;
}

function routeStartMs(route) {
  const t = new Date(`${route.date || store.todayISO()}T${route.time || '18:00'}`).getTime();
  return Number.isFinite(t) ? t : Date.now();
}

/** Epoch ms for HH:MM on the route date, rolling past midnight if it is well before the start. */
function timeOnRouteDate(route, hhmm) {
  if (!hhmm) return null;
  let t = new Date(`${route.date}T${hhmm}`).getTime();
  if (!Number.isFinite(t)) return null;
  if (t < routeStartMs(route) - 6 * 3600e3) t += 24 * 3600e3;
  return t;
}

/** Matrix points are [start, ...stops in entered order, end if fixed]. */
function buildProblem(route) {
  const stops = route.stops.filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lng));
  const points = [route.start, ...stops];
  let end = null;
  if (route.endMode === 'round') end = 0;
  else if (route.endMode === 'fixed' && route.end) { points.push(route.end); end = points.length - 1; }
  const isStop = (i) => i > 0 && i <= stops.length;
  const serviceSec = points.map((_, i) => {
    if (!isStop(i)) return 0;
    const s = stops[i - 1];
    return 60 * (Number(s.minutes) > 0 ? Number(s.minutes) : Number(route.minutesPerHouse) || 5);
  });
  const windows = points.map((_, i) => {
    if (!isStop(i)) return null;
    const s = stops[i - 1];
    const e = timeOnRouteDate(route, s.earliest);
    const l = timeOnRouteDate(route, s.latest);
    return e == null && l == null ? null : { earliest: e, latest: l };
  });
  const entered = [0, ...stops.map((_, i) => i + 1)];
  if (end != null) entered.push(end);
  const startTime = routeStartMs(route);
  const key = JSON.stringify([points.map((p) => [p.lat, p.lng]), serviceSec, windows, end, startTime]);
  return { stops, points, end, serviceSec, windows, entered, key, startTime, isStop };
}

function pointName(problem, idx) {
  if (idx === 0) return 'Start';
  if (!problem.isStop(idx)) return 'End';
  return problem.stops[idx - 1].publicName || `House ${idx}`;
}

// ================================================================== autocomplete

/**
 * Wire a combobox input to its listbox. onPick({label,lat,lng}) fires on choice.
 * Returns { pickFirst() } so Enter with no highlighted row can take the top suggestion.
 */
function attachAutocomplete(input, onPick) {
  const list = document.getElementById(input.getAttribute('aria-controls'));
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
    if (i >= 0) {
      input.setAttribute('aria-activedescendant', list.children[i].id);
      list.children[i].scrollIntoView({ block: 'nearest' });
    } else input.removeAttribute('aria-activedescendant');
  };
  const choose = async (it) => {
    if (!it) return false;
    close();
    clearTimeout(timer);
    input.value = it.label;
    try {
      let place = it;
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
      const li = el('li', { role: 'option', id: `${list.id}-${i}`, 'aria-selected': 'false' }, it.label);
      li.addEventListener('mousedown', (e) => { e.preventDefault(); choose(items[i]); });
      list.append(li);
    });
    if (googleKey && items.length && items[0].source === 'google') list.append(el('li', { class: 'ac-foot', 'aria-hidden': 'true' }, 'Powered by Google'));
    list.hidden = !items.length;
    input.setAttribute('aria-expanded', String(!!items.length));
    active = -1;
  };
  const search = async () => {
    const q = input.value.trim();
    if (q.length < 3) { close(); return; }
    if (ctrl) ctrl.abort();
    ctrl = new AbortController();
    const mine = ++seq;
    const route = activeRoute();
    let provider = 'photon';
    if (googleKey) { try { await ensureGoogle(); provider = 'google'; } catch { provider = 'photon'; } }
    try {
      const res = await autocomplete(q, { provider, bias: route && route.start ? route.start : null, signal: ctrl.signal });
      if (mine !== seq || document.activeElement !== input) return;
      items = res;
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

// ================================================================== views

const VIEWS = ['admin', 'compare', 'go'];
const ALIASES = { plan: 'admin', track: 'go' };
function currentView() {
  const raw = location.hash.replace('#', '');
  const v = ALIASES[raw] || raw;
  return VIEWS.includes(v) ? v : 'admin';
}

function showView() {
  const v = currentView();
  for (const name of VIEWS) $(`#view-${name}`).hidden = name !== v;
  $$('.tabs a').forEach((a) => {
    if (a.dataset.view === v) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  document.body.dataset.view = v;
  if (v === 'admin') { renderAdmin(); setTimeout(() => map && map.invalidateSize(), 50); }
  if (v === 'compare') renderCompareHead();
  if (v === 'go') enterGo(); else leaveGo();
}

function renderRouteSelect(select) {
  select.innerHTML = '';
  if (!state.routes.length) select.append(el('option', { value: '' }, 'No routes yet'));
  for (const r of state.routes) {
    select.append(el('option', { value: r.id, selected: r.id === state.activeRouteId }, `${r.name} (${r.stops.length})`));
  }
  select.disabled = !state.routes.length;
}

// ================================================================== admin view

function renderAdmin() {
  const route = activeRoute();
  renderRouteSelect($('#route-select'));
  $('#no-routes').hidden = !!route;
  $('#admin-body').hidden = !route;
  if (!route) return;
  if (document.activeElement !== $('#route-name')) $('#route-name').value = route.name;
  $('#route-start').value = route.start ? route.start.label : '';
  $('#route-start-picked').textContent = route.start ? '' : 'Pick a suggestion to set the start.';
  $$('input[name="endMode"]').forEach((r) => { r.checked = r.value === route.endMode; });
  $('#end-field').hidden = route.endMode !== 'fixed';
  $('#route-end').value = route.end ? route.end.label : '';
  $('#route-end-picked').textContent = route.endMode === 'fixed' && !route.end ? 'Pick a suggestion to set the end.' : '';
  $('#route-date').value = route.date;
  $('#route-time').value = route.time;
  $('#route-mins').value = route.minutesPerHouse;
  if (!availableProviders().includes(route.provider)) route.provider = 'osrm';
  const sel = $('#route-provider');
  sel.innerHTML = '';
  for (const p of availableProviders()) sel.append(el('option', { value: p, selected: p === route.provider }, PROVIDER_NAMES[p]));
  renderStops();
  renderResults();
  renderShare();
  renderMap(route);
}

function stopBadge(route, s) {
  const fr = freshResult(route);
  if (!fr || !s.latest) return null;
  const pi = fr.problem.stops.indexOf(s) + 1;
  const t = fr.res.best.timeline.find((x) => x.stop === pi);
  if (!t) return null;
  return t.late
    ? el('span', { class: 'badge badge-late' }, `Late ${fmtMin(t.lateSec)}`)
    : el('span', { class: 'badge badge-ok' }, 'On time');
}

function renderStops() {
  const route = activeRoute();
  const list = $('#stop-list');
  list.innerHTML = '';
  $('#stop-count').textContent = route.stops.length ? `(${route.stops.length})` : '';
  if (!route.stops.length) {
    list.append(el('li', { class: 'empty-note' }, 'No houses yet. Type an address above and press Enter.'));
    return;
  }
  route.stops.forEach((s, i) => {
    const nm = s.publicName || `house ${i + 1}`;
    const li = el('li', { class: 'stop', draggable: 'true', dataset: { id: s.id } },
      el('div', { class: 'stop-top' },
        el('span', { class: 'drag', 'aria-hidden': 'true', title: 'Drag to reorder' }, '\u2630'),
        el('span', { class: 'num', 'aria-hidden': 'true' }, String(i + 1)),
        el('div', { class: 'stop-addr' }, s.label, stopBadge(route, s)),
        el('div', { class: 'stop-btns' },
          el('button', { type: 'button', class: 'btn icon-btn btn-ghost', 'aria-label': `Move ${nm} up`, disabled: i === 0, dataset: { act: 'up' } }, '\u2191'),
          el('button', { type: 'button', class: 'btn icon-btn btn-ghost', 'aria-label': `Move ${nm} down`, disabled: i === route.stops.length - 1, dataset: { act: 'down' } }, '\u2193'),
          el('button', { type: 'button', class: 'btn icon-btn btn-danger-ghost', 'aria-label': `Delete ${nm}`, dataset: { act: 'del' } }, '\u00d7'),
        ),
      ),
      el('div', { class: 'stop-fields' },
        fieldInline(`sn-${s.id}`, 'Public name', 'text', s.publicName, 'publicName', 'The Garcias'),
        fieldInline(`sl-${s.id}`, 'Latest arrival', 'time', s.latest, 'latest'),
      ),
      el('details', { class: 'stop-more', open: !!(s.earliest || s.minutes) },
        el('summary', {}, 'More'),
        el('div', { class: 'stop-fields' },
          fieldInline(`se-${s.id}`, 'Earliest arrival', 'time', s.earliest, 'earliest'),
          fieldInline(`sm-${s.id}`, 'Minutes here', 'number', s.minutes ?? '', 'minutes', String(route.minutesPerHouse)),
        ),
      ),
    );
    list.append(li);
  });
}

function fieldInline(id, label, type, value, field, placeholder) {
  return el('div', { class: 'field field-small' },
    el('label', { for: id }, label),
    el('input', { id, type, value: value ?? '', placeholder, dataset: { field }, min: type === 'number' ? '1' : null, inputmode: type === 'number' ? 'numeric' : null, autocomplete: 'off' }),
  );
}

const invalidate = (route) => { route.result = null; };

function onStopListEvent(e) {
  const route = activeRoute();
  const li = e.target.closest('li.stop');
  if (!route || !li) return;
  const idx = route.stops.findIndex((s) => s.id === li.dataset.id);
  if (idx < 0) return;
  const btn = e.target.closest('button[data-act]');
  if (e.type === 'click' && btn) {
    const act = btn.dataset.act;
    if (act === 'del') {
      const [gone] = route.stops.splice(idx, 1);
      toast(`Removed ${gone.publicName || gone.label}`);
    } else {
      const j = act === 'up' ? idx - 1 : idx + 1;
      if (j < 0 || j >= route.stops.length) return;
      [route.stops[idx], route.stops[j]] = [route.stops[j], route.stops[idx]];
    }
    invalidate(route);
    persist();
    renderAdmin();
    const f = act === 'del' ? $('#stop-address') : $(`li.stop[data-id="${li.dataset.id}"] button[data-act="${act}"]`);
    if (f && !f.disabled) f.focus();
    return;
  }
  if (e.type === 'change' && e.target.dataset.field) {
    const s = route.stops[idx];
    const f = e.target.dataset.field;
    if (f === 'minutes') s.minutes = e.target.value ? Math.max(1, Number(e.target.value)) : null;
    else s[f] = f === 'publicName' ? e.target.value.trim() : e.target.value;
    persist();
    if (f === 'publicName') { renderResultsList(); renderShare(); renderMap(route); }
    else { invalidate(route); renderResults(); renderMap(route); $$('.badge', li).forEach((b) => b.remove()); }
  }
}

function setupDrag() {
  const list = $('#stop-list');
  let dragId = null;
  list.addEventListener('dragstart', (e) => {
    const li = e.target.closest('li.stop');
    if (!li || e.target.closest('input,button,summary')) { e.preventDefault(); return; }
    dragId = li.dataset.id;
    li.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragId);
  });
  list.addEventListener('dragover', (e) => {
    if (!dragId) return;
    e.preventDefault();
    const over = e.target.closest('li.stop');
    $$('li.stop', list).forEach((x) => x.classList.toggle('drop-target', x === over && x.dataset.id !== dragId));
  });
  list.addEventListener('drop', (e) => {
    e.preventDefault();
    const over = e.target.closest('li.stop');
    const route = activeRoute();
    if (!dragId || !over || !route) return;
    const from = route.stops.findIndex((s) => s.id === dragId);
    const to = route.stops.findIndex((s) => s.id === over.dataset.id);
    if (from < 0 || to < 0 || from === to) return;
    const [m] = route.stops.splice(from, 1);
    route.stops.splice(to, 0, m);
    invalidate(route);
    persist();
    renderAdmin();
  });
  list.addEventListener('dragend', () => {
    dragId = null;
    $$('li.stop', list).forEach((x) => x.classList.remove('dragging', 'drop-target'));
  });
}

function pushStop(route, place, publicName = '') {
  const s = store.newStop({ label: place.label, lat: place.lat, lng: place.lng, publicName, token: newStopToken() });
  route.stops.push(s);
  invalidate(route);
  persist();
  return s;
}


// ------------------------------------------------------------------ maps links
// A pasted Google Maps / Apple Maps link becomes an address or coordinates.
// Short links (maps.app.goo.gl) need the small server helper at ../api/resolve,
// which exists on the self-hosted demo; on a static host we ask for the address.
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
  if (place) return { text: decodeURIComponent(place[1]).replace(/\+/g, ' ') };
  if (at) return { lat: +at[1], lng: +at[2] };
  return null;
}

async function placeFromMapsLink(text, bias) {
  let url = text.trim();
  if (SHORT_LINK.test(url)) {
    const r = await fetch(new URL('../api/resolve?u=' + encodeURIComponent(url), import.meta.url)).catch(() => null);
    if (!r || !r.ok) throw new Error('Short map links only work on the hosted demo. Open the link and paste the address text instead.');
    url = (await r.json()).url;
  }
  const hit = parseMapsUrl(url);
  if (!hit) throw new Error('Could not read an address from that map link. Paste the address text instead.');
  if (hit.text) return geocode(hit.text, { provider: 'photon', bias });
  return { label: `Pin at ${hit.lat.toFixed(5)}, ${hit.lng.toFixed(5)}`, lat: hit.lat, lng: hit.lng, source: 'link' };
}

/** Address text or a maps link -> place (or null). */
async function lookupAny(text, bias) {
  if (MAPS_LINK.test(text.trim())) return placeFromMapsLink(text, bias);
  return geocode(text, { provider: 'photon', bias });
}

let stopAc = null;
let adding = false;

async function addStopFromPlace(place) {
  const route = activeRoute();
  if (!route || !place || !Number.isFinite(place.lat)) return;
  pushStop(route, place);
  $('#stop-address').value = '';
  $('#add-stop-error').textContent = '';
  renderAdmin();
  toast(`Added ${place.label}`);
  $('#stop-address').focus();
}

async function onAddSubmit(e) {
  e.preventDefault();
  if (adding) return;
  const route = activeRoute();
  const err = $('#add-stop-error');
  err.textContent = '';
  const text = $('#stop-address').value.trim();
  if (!text) { err.textContent = 'Type an address first.'; $('#stop-address').focus(); return; }
  // Enter with suggestions showing: take the top one (not for pasted map links).
  const isLink = MAPS_LINK.test(text);
  if (!isLink && !$('#stop-address-list').hidden && await stopAc.pickFirst()) return;
  adding = true;
  $('#add-stop-btn').disabled = true;
  stopAc.cancel();
  let place = null;
  let why = '';
  try { place = await lookupAny(text, route.start); } catch (ex) { place = null; why = isLink ? ex.message : ''; }
  adding = false;
  $('#add-stop-btn').disabled = false;
  if (!place) { err.textContent = why || 'Could not find that address. Try adding the city, or pick a suggestion.'; return; }
  await addStopFromPlace(place);
}

async function bulkAdd() {
  const route = activeRoute();
  const lines = $('#bulk-text').value.split('\n').map((l) => l.trim()).filter(Boolean);
  const status = $('#bulk-status');
  if (!lines.length) { status.textContent = 'Paste at least one address.'; return; }
  const btn = $('#bulk-go');
  btn.disabled = true;
  const failed = [];
  let added = 0;
  for (let i = 0; i < lines.length; i++) {
    const [addr, name] = lines[i].split('|').map((x) => x.trim());
    status.textContent = `Looking up ${i + 1} of ${lines.length}: ${addr}`;
    const t0 = Date.now();
    try {
      const place = await lookupAny(addr, route.start);
      if (place) { pushStop(route, place, name || ''); added++; renderStops(); renderMap(route); } else failed.push(lines[i]);
    } catch { failed.push(lines[i]); }
    const wait = 1000 - (Date.now() - t0);
    if (i < lines.length - 1 && wait > 0) await sleep(wait); // one lookup per second
  }
  btn.disabled = false;
  $('#bulk-text').value = failed.join('\n');
  status.textContent = `Added ${added} of ${lines.length}.` + (failed.length ? ` ${failed.length} not found, left in the box to fix.` : '');
  renderAdmin();
}

// ------------------------------------------------------------------ optimize

let optimizing = false;

function solverInput(problem, matrix, windows = problem.windows) {
  return {
    durations: matrix.durations, distances: matrix.distances, start: 0, end: problem.end,
    startTime: problem.startTime, serviceSec: problem.serviceSec, windows,
  };
}
const lateCount = (r) => r.timeline.filter((t) => t.late).length;

async function optimize() {
  const route = activeRoute();
  const status = $('#optimize-status');
  if (!route || optimizing) return;
  if (!route.start) { status.textContent = 'Set a start address first (pick a suggestion).'; $('#route-start').focus(); return; }
  if (route.endMode === 'fixed' && !route.end) { status.textContent = 'Set the end address, or pick another end option.'; return; }
  if (!route.stops.length) { status.textContent = 'Add at least one house.'; return; }
  const problem = buildProblem(route);
  optimizing = true;
  const btn = $('#optimize');
  btn.disabled = true;
  btn.textContent = 'Optimizing...';
  status.textContent = `Getting driving times from ${PROVIDER_NAMES[route.provider]}...`;
  let note = '';
  try {
    let matrix;
    let used = route.provider;
    try {
      if (used === 'google') await ensureGoogle();
      matrix = await getMatrix(problem.points, { provider: used, departureTime: problem.startTime });
    } catch (e) {
      console.warn('Matrix failed, using straight line:', e.message);
      note = `${PROVIDER_NAMES[used]} did not answer (${e.message}), so times are straight-line estimates.`;
      matrix = haversineMatrix(problem.points);
      used = 'straight';
    }
    const input = solverInput(problem, matrix);
    const best = solveRoute(input);
    const asEntered = evaluateOrder(input, problem.entered);
    // Why the order may look longer: the shortest drive ignoring "latest arrival" times.
    let reason = null;
    if (problem.windows.some((w) => w && w.latest != null)) {
      const relaxed = problem.windows.map((w) => (w ? { earliest: w.earliest, latest: null } : null));
      const shortest = solveRoute(solverInput(problem, matrix, relaxed));
      const shortestWithTimes = evaluateOrder(input, shortest.order);
      reason = {
        extraDriveSec: best.totalTravelSec - shortest.totalTravelSec,
        keptOnTime: lateCount(shortestWithTimes) - lateCount(best),
      };
    }
    let line = null;
    try { line = await getRouteLine(best.order.map((i) => problem.points[i]), { provider: used === 'valhalla' ? 'valhalla' : 'osrm' }); } catch { line = null; }
    route.result = {
      key: problem.key, provider: used, computedAt: Date.now(),
      matrix: { durations: matrix.durations, distances: matrix.distances },
      best: slim(best), asEntered: slim(asEntered), reason, line,
    };
    persist();
    status.textContent = note || `Done with ${PROVIDER_NAMES[used]}.`;
    renderAdmin();
    $('#results').scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
  } catch (e) {
    console.error(e);
    status.textContent = 'Could not optimize: ' + e.message;
  } finally {
    optimizing = false;
    btn.disabled = false;
    btn.textContent = 'Optimize route';
  }
}

function slim(r) {
  return {
    order: r.order, legs: r.legs, timeline: r.timeline, totalTravelSec: r.totalTravelSec,
    totalDistanceM: r.totalDistanceM, totalLateSec: r.totalLateSec, finishTime: r.finishTime,
    method: r.method, unreachable: r.unreachable,
  };
}

function freshResult(route) {
  if (!route || !route.result || !route.start) return null;
  if (route.endMode === 'fixed' && !route.end) return null;
  const p = buildProblem(route);
  return route.result.key === p.key ? { res: route.result, problem: p } : null;
}

function renderResults() {
  const route = activeRoute();
  const box = $('#results');
  const fr = freshResult(route);
  if (!fr) { box.hidden = true; return; }
  box.hidden = false;
  const { res, problem } = fr;
  const b = res.best, a = res.asEntered;
  const startMs = problem.startTime;
  const withLatest = b.timeline.filter((t) => problem.isStop(t.stop) && problem.windows[t.stop] && problem.windows[t.stop].latest != null);
  const late = b.timeline.filter((t) => t.late);
  const stats = $('#result-stats');
  stats.innerHTML = '';
  const stat = (label, value, sub, cls = '') => el('div', { class: `stat ${cls}` }, el('div', { class: 'stat-label' }, label), el('div', { class: 'stat-value' }, value), sub ? el('div', { class: 'stat-sub' }, sub) : null);
  stats.append(
    stat('On time', withLatest.length ? `${withLatest.length - late.length} of ${withLatest.length}` : 'No limits', withLatest.length ? 'houses with a latest arrival' : 'no latest times set', late.length ? 'stat-bad' : 'stat-good'),
    stat('Finish', fmtTime(b.finishTime), `${fmtMin((b.finishTime - startMs) / 1000)} total`),
    stat('Driving', fmtMin(b.totalTravelSec), fmtMiles(b.totalDistanceM)),
  );
  const reason = $('#result-reason');
  reason.innerHTML = '';
  const saved = (a.finishTime - b.finishTime) / 1000;
  const lines = [];
  if (res.reason && res.reason.keptOnTime > 0 && res.reason.extraDriveSec > 30) {
    lines.push(el('p', { class: 'reason' }, `Driving ${fmtMin(res.reason.extraDriveSec)} extra keeps ${res.reason.keptOnTime} house${res.reason.keptOnTime > 1 ? 's' : ''} on time. That is why the order is not the shortest drive.`));
  } else if (res.reason && res.reason.keptOnTime > 0) {
    lines.push(el('p', { class: 'reason' }, `This order keeps ${res.reason.keptOnTime} more house${res.reason.keptOnTime > 1 ? 's' : ''} on time than the shortest drive would.`));
  }
  if (late.length) {
    lines.push(el('p', { class: 'warn', role: 'alert' }, `${late.length} house${late.length > 1 ? 's' : ''} cannot be reached by the latest arrival time: ${late.map((t) => pointName(problem, t.stop)).join(', ')}. Start earlier or move them to another route.`));
  }
  if (saved > 30 && (a.totalLateSec || 0) >= (b.totalLateSec || 0)) lines.push(el('p', { class: 'note' }, `About ${fmtMin(saved)} faster than the order you entered.`));
  if (b.unreachable) lines.push(el('p', { class: 'warn' }, 'Some legs had no driving route. Check those addresses.'));
  if (res.provider === 'straight') lines.push(el('p', { class: 'note' }, 'Times are straight-line estimates, not real driving times.'));
  reason.append(...lines);
  renderResultsList();
}

function renderResultsList() {
  const route = activeRoute();
  const fr = freshResult(route);
  const list = $('#result-list');
  list.innerHTML = '';
  if (!fr) return;
  const { res, problem } = fr;
  const b = res.best;
  let n = 0;
  b.timeline.forEach((t, i) => {
    const leg = i > 0 ? b.legs[i - 1] : null;
    const isStop = problem.isStop(t.stop);
    const s = isStop ? problem.stops[t.stop - 1] : null;
    if (isStop) n++;
    const name = t.stop === 0 ? (i === 0 ? 'Start' : 'Back to start') : isStop ? (s.publicName || 'House') : 'End';
    const addr = t.stop === 0 ? route.start.label : isStop ? s.label : route.end.label;
    const w = problem.windows[t.stop];
    let badge = null;
    if (isStop && w && w.latest != null) {
      badge = t.late
        ? el('span', { class: 'badge badge-late' }, `Late ${fmtMin(t.lateSec)} (wanted by ${fmtTime(w.latest)})`)
        : el('span', { class: 'badge badge-ok' }, `On time (by ${fmtTime(w.latest)})`);
    }
    list.append(el('li', { class: `tl${t.late ? ' late' : ''}${isStop ? '' : ' endpoint'}` },
      leg ? el('div', { class: 'tl-leg' }, `${fmtMin(leg.travelSec)} drive${leg.distanceM != null ? `, ${fmtMiles(leg.distanceM)}` : ''}`) : null,
      el('div', { class: 'tl-row' },
        el('span', { class: 'tl-num', 'aria-hidden': 'true' }, isStop ? String(n) : t.stop === 0 ? 'S' : 'E'),
        el('div', { class: 'tl-body' },
          el('div', { class: 'tl-name' }, name),
          el('div', { class: 'tl-addr' }, addr),
          badge,
          t.waitSec > 30 ? el('div', { class: 'tl-wait' }, `Wait ${fmtMin(t.waitSec)} for the earliest time`) : null,
        ),
        el('time', { class: 'tl-time', datetime: new Date(t.arrive).toISOString() }, fmtTime(t.arrive)),
      ),
    ));
  });
}

// ------------------------------------------------------------------ map

let map = null;
let mapLayer = null;

function ensureMap() {
  if (map || typeof window.L === 'undefined') return map;
  map = L.map('map', { scrollWheelZoom: false }).setView([45.6272, -122.6731], 13);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  mapLayer = L.layerGroup().addTo(map);
  return map;
}

function renderMap(route) {
  if (!ensureMap()) { $('#map').textContent = 'Map could not load (offline?).'; return; }
  mapLayer.clearLayers();
  if (!route) return;
  const bounds = [];
  const add = (p, text, kind, title) => {
    if (!p || !Number.isFinite(p.lat)) return;
    L.marker([p.lat, p.lng], {
      icon: L.divIcon({ className: `pin pin-${kind}`, html: `<span>${esc(text)}</span>`, iconSize: [30, 30], iconAnchor: [15, 15] }),
      title, alt: title, keyboard: true,
    }).bindPopup(`<strong>${esc(title)}</strong><br>${esc(p.label || '')}`).addTo(mapLayer);
    bounds.push([p.lat, p.lng]);
  };
  const fr = freshResult(route);
  if (route.start) add(route.start, 'S', 'start', 'Start');
  if (route.endMode === 'fixed' && route.end) add(route.end, 'E', 'end', 'End');
  if (fr) {
    const { res, problem } = fr;
    let n = 0;
    res.best.timeline.forEach((t) => {
      if (!problem.isStop(t.stop)) return;
      n++;
      const s = problem.stops[t.stop - 1];
      add(s, String(n), t.late ? 'late' : 'stop', `${n}. ${s.publicName || s.label}`);
    });
    const line = res.line && res.line.length ? res.line : res.best.order.map((i) => [problem.points[i].lat, problem.points[i].lng]);
    L.polyline(line, { className: 'route-line', weight: 5, opacity: 0.9 }).addTo(mapLayer);
  } else {
    route.stops.forEach((s, i) => add(s, String(i + 1), 'draft', `${i + 1}. ${s.publicName || s.label}`));
  }
  if (bounds.length === 1) map.setView(bounds[0], 15);
  else if (bounds.length > 1) map.fitBounds(bounds, { padding: [28, 28] });
}

// ------------------------------------------------------------------ share

function displayUrl(channelId, token) {
  const u = new URL('display.html', location.href);
  u.hash = '';
  u.search = '';
  u.searchParams.set('c', channelId);
  if (token) u.searchParams.set('h', token);
  return u.toString();
}

/** Stops in the order the group will visit them (optimized if fresh, else as entered). */
function orderedStops(route) {
  const fr = freshResult(route);
  if (!fr) return route.stops.slice();
  return fr.res.best.order.filter((i) => fr.problem.isStop(i)).map((i) => fr.problem.stops[i - 1]);
}

function renderShare() {
  const route = activeRoute();
  const box = $('#share');
  if (!route || !route.stops.length) { box.hidden = true; return; }
  ensureIds(route);
  box.hidden = false;
  $('#share-general').textContent = displayUrl(route.channelId);
  const list = $('#share-list');
  list.innerHTML = '';
  orderedStops(route).forEach((s) => {
    const id = `share-${s.id}`;
    list.append(el('li', { class: 'share-row' },
      el('div', { class: 'share-text' },
        el('div', { class: 'share-label' }, s.publicName || '(no public name)', ' ', el('span', { class: 'share-addr' }, s.label)),
        el('code', { class: 'share-url', id }, displayUrl(route.channelId, s.token)),
      ),
      el('button', { type: 'button', class: 'btn btn-small', dataset: { copyTarget: id }, 'aria-label': `Copy link for ${s.publicName || s.label}` }, 'Copy'),
    ));
  });
}

// ================================================================== compare view

function renderCompareHead() {
  const route = activeRoute();
  $('#compare-route-name').textContent = route ? route.name : 'none (create one in Plan)';
  const ready = route && route.start && route.stops.length >= 2;
  $('#run-compare').disabled = !ready;
  $('#compare-google-note').textContent = googleKey
    ? 'Google is included because a key is saved in Settings. Google requests are billed to that key.'
    : 'Google is not included: no API key is saved. Add one in Settings to compare traffic-aware Google times.';
  $('#compare-status').textContent = route && !ready ? 'Needs a start address and at least 2 houses.' : '';
}

async function runCompare() {
  const route = activeRoute();
  if (!route || !route.start) return;
  const problem = buildProblem(route);
  const status = $('#compare-status');
  const out = $('#compare-out');
  const btn = $('#run-compare');
  btn.disabled = true;
  out.innerHTML = '';
  status.textContent = 'Fetching driving times from every provider...';
  const results = await Promise.all(availableProviders().map(async (p) => {
    try {
      if (p === 'google') await ensureGoogle();
      const m = await getMatrix(problem.points, { provider: p, departureTime: problem.startTime });
      return { provider: p, ok: true, matrix: m, best: solveRoute(solverInput(problem, m)), ms: m.ms };
    } catch (e) {
      return { provider: p, ok: false, error: e.message };
    }
  }));
  btn.disabled = false;
  const ok = results.filter((r) => r.ok);
  status.textContent = `${ok.length} of ${results.length} providers answered.`;
  const name = (i) => pointName(problem, i);
  const th = (t, scope = 'col') => el('th', { scope }, t);

  out.append(el('div', { class: 'table-wrap' }, el('table', { class: 'data', id: 'compare-totals' },
    el('caption', {}, 'Optimized route per provider'),
    el('thead', {}, el('tr', {}, ['Provider', 'Total time', 'Driving', 'Distance', 'Late houses', 'Fetch'].map((h) => th(h)))),
    el('tbody', {}, results.map((r) => (r.ok
      ? el('tr', {}, th(PROVIDER_NAMES[r.provider], 'row'), el('td', {}, fmtMin((r.best.finishTime - problem.startTime) / 1000)), el('td', {}, fmtMin(r.best.totalTravelSec)), el('td', {}, fmtMiles(r.best.totalDistanceM)), el('td', {}, String(lateCount(r.best))), el('td', {}, `${r.ms} ms`))
      : el('tr', { class: 'err' }, th(PROVIDER_NAMES[r.provider], 'row'), el('td', { colspan: '5' }, `Failed: ${r.error}`))))),
  )));
  out.append(el('div', { class: 'orders' }, el('h3', { class: 'sub' }, 'Order each provider picks'),
    ok.map((r) => el('div', { class: 'order-row' },
      el('div', { class: 'order-prov' }, PROVIDER_NAMES[r.provider]),
      el('ol', { class: 'order-chips' }, r.best.order.filter((i) => problem.isStop(i)).map((i) => el('li', {}, name(i)))),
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
    const base = ok[0];
    out.append(el('div', { class: 'table-wrap' }, el('table', { class: 'data', id: 'compare-legs' },
      el('caption', {}, `Drive minutes per leg, following the ${PROVIDER_NAMES[base.provider]} order`),
      el('thead', {}, el('tr', {}, th('Leg'), ok.map((r) => th(PROVIDER_NAMES[r.provider])))),
      el('tbody', {}, base.best.legs.map((l) => el('tr', {},
        th(`${name(l.from)} to ${name(l.to)}`, 'row'),
        ok.map((r) => {
          const v = r.matrix.durations[l.from] && r.matrix.durations[l.from][l.to];
          return el('td', {}, Number.isFinite(v) ? (v / 60).toFixed(1) : 'n/a');
        }),
      ))),
    )));
  }
}

// ================================================================== go view (caroler group)

const IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const NAV_APPS = {
  google: { name: 'Google Maps', url: (p) => `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}&travelmode=driving` },
  apple: { name: 'Apple Maps', url: (p) => `https://maps.apple.com/?daddr=${p.lat},${p.lng}&dirflg=d` },
  waze: { name: 'Waze', url: (p) => `https://waze.com/ul?ll=${p.lat},${p.lng}&navigate=yes` },
};
const navApp = () => store.getPrefs().navApp || (IS_IOS ? 'apple' : 'google');

let goTick = null;
let goUnsub = null;
let goSubChannel = null;
let followStatus = null; // latest status seen on the channel (used by non-leader phones)
let wakeLock = null;
let geoTimer = null;
let promptDismissed = {}; // stop id -> time dismissed
let deferredInstall = null;

function makeTrackSnapshot(route) {
  const problem = buildProblem(route);
  const fr = freshResult(route);
  const durations = fr ? fr.res.matrix.durations : haversineMatrix(problem.points).durations;
  const seqIdx = fr ? fr.res.best.order.filter((i) => problem.isStop(i)) : problem.stops.map((_, i) => i + 1);
  return {
    phase: 'not-started', // 'not-started' | 'traveling' | 'at-stop' | 'finished'
    cur: 0,
    fromPoint: 0,
    since: Date.now(),
    roadTimes: !!fr,
    points: problem.points.map((p) => ({ lat: p.lat, lng: p.lng, label: p.label })),
    durations,
    serviceSec: problem.serviceSec,
    windows: problem.windows,
    seq: seqIdx.map((pi) => {
      const s = problem.stops[pi - 1];
      return { pi, id: s.id, token: s.token, publicName: s.publicName || `House ${pi}`, label: s.label, lat: s.lat, lng: s.lng, status: 'pending' };
    }),
    history: [],
  };
}

const travelSec = (t, a, b) => { const v = t.durations[a] && t.durations[a][b]; return Number.isFinite(v) ? v : 0; };
function nextPending(t, from) {
  for (let i = from; i < t.seq.length; i++) if (t.seq[i].status === 'pending') return i;
  return -1;
}

/** Remaining schedule from now: [{i, arrive, depart, late}], starting with the current stop. */
function remainingTimeline(t, now = Date.now()) {
  const out = [];
  if (t.phase === 'finished' || t.phase === 'not-started') return out;
  let clock, pos, i;
  const s0 = t.seq[t.cur];
  if (t.phase === 'at-stop') {
    const depart = Math.max(now, t.since + t.serviceSec[s0.pi] * 1000);
    out.push({ i: t.cur, arrive: t.since, depart, here: true });
    clock = depart;
  } else {
    const arrive = Math.max(now, t.since + travelSec(t, t.fromPoint, s0.pi) * 1000);
    const w = t.windows[s0.pi];
    const begin = w && w.earliest && arrive < w.earliest ? w.earliest : arrive;
    out.push({ i: t.cur, arrive, depart: begin + t.serviceSec[s0.pi] * 1000, late: !!(w && w.latest && arrive > w.latest) });
    clock = begin + t.serviceSec[s0.pi] * 1000;
  }
  pos = s0.pi;
  i = nextPending(t, t.cur + 1);
  while (i >= 0) {
    const s = t.seq[i];
    const arrive = clock + travelSec(t, pos, s.pi) * 1000;
    const w = t.windows[s.pi];
    const begin = w && w.earliest && arrive < w.earliest ? w.earliest : arrive;
    out.push({ i, arrive, depart: begin + t.serviceSec[s.pi] * 1000, late: !!(w && w.latest && arrive > w.latest) });
    clock = begin + t.serviceSec[s.pi] * 1000;
    pos = s.pi;
    i = nextPending(t, i + 1);
  }
  return out;
}

/** Public status: currentIndex = stop at or heading to, in the list of non-skipped stops. */
function publicStatus(route) {
  const t = route.track;
  const active = t.seq.filter((s) => s.status !== 'skipped');
  const now = Date.now();
  let ci = -1;
  let etaNextMs;
  if (t.phase === 'traveling' || t.phase === 'at-stop') {
    ci = active.findIndex((s) => s.id === t.seq[t.cur].id);
    const rem = remainingTimeline(t, now);
    const target = t.phase === 'traveling' ? rem[0] : rem[1];
    if (target) etaNextMs = Math.max(0, target.arrive - now);
  }
  return buildStatus({
    routeName: route.name,
    stops: active.map((s) => ({ token: s.token, publicLabel: s.publicName })),
    currentIndex: ci,
    state: t.phase,
    etaNextMs,
    now,
  });
}

let lastSentAt = null;

async function publishNow(route) {
  if (!store.isLeader(route.id) || !route.track) return;
  ensureIds(route);
  setChan('connecting', 'Sending update...');
  try {
    const res = await publishStatus(route.channelId, publicStatus(route));
    if (!res.ok) { setChan('offline', `Update not sent yet (${res.error || 'network'}). It will retry.`); return; }
    lastSentAt = Date.now();
    setChan('live', `Update sent ${fmtTime(lastSentAt)}`);
  } catch (e) {
    setChan('offline', 'Could not send: ' + e.message);
  }
}

function setChan(kind, text) {
  const box = $('#go-chan');
  box.dataset.state = kind;
  $('.chan-text', box).textContent = text;
}

function trackAction(kind) {
  const route = activeRoute();
  if (!route) return;
  let t = route.track;
  hidePrompt();
  if (kind === 'start') {
    if (!route.stops.length) { toast('Add houses in Plan first.'); return; }
    ensureIds(route);
    route.track = t = makeTrackSnapshot(route);
    t.phase = 'traveling';
    t.cur = nextPending(t, 0);
    t.fromPoint = 0;
    t.since = Date.now();
    store.setLeader(route.id, true);
  } else {
    if (!t) return;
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
        const s = t.seq[t.cur];
        s.status = kind === 'done' ? 'visited' : 'skipped';
        if (t.phase === 'at-stop') t.fromPoint = s.pi;
        const n = nextPending(t, t.cur + 1);
        if (n < 0) { t.phase = 'finished'; } else { t.phase = 'traveling'; t.cur = n; }
        t.since = now;
      } else return;
      if (t.history.length > 50) t.history.shift();
    }
  }
  persist();
  renderGo();
  publishNow(route);
}

function resetTrack() {
  const route = activeRoute();
  if (!route || !route.track) return;
  if (!confirm('Reset tracking for this route? Families will see "not started".')) return;
  route.track = makeTrackSnapshot(route);
  persist();
  renderGo();
  publishNow(route);
}

function setNav(target) {
  const main = $('#nav-main');
  const alt = $('#nav-alt');
  if (!target) { main.hidden = true; alt.hidden = true; return; }
  const pref = navApp();
  main.hidden = false;
  main.href = NAV_APPS[pref].url(target);
  main.textContent = 'Navigate';
  main.setAttribute('aria-label', `Navigate to ${target.publicName} with ${NAV_APPS[pref].name}`);
  main.dataset.app = pref;
  const others = Object.keys(NAV_APPS).filter((k) => k !== pref);
  others.forEach((k, j) => {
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

function enterGo() {
  renderGo();
  requestWakeLock();
  if (!goTick) goTick = setInterval(() => { if (!document.hidden) renderGo(); }, 20000);
  setupAutoArrive();
}

function leaveGo() {
  if (goTick) { clearInterval(goTick); goTick = null; }
  if (goUnsub) { goUnsub(); goUnsub = null; goSubChannel = null; }
  releaseWakeLock();
  if (geoTimer) { clearInterval(geoTimer); geoTimer = null; }
  hidePrompt();
}

function subscribeGo(route) {
  if (goSubChannel === route.channelId) return;
  if (goUnsub) goUnsub();
  goSubChannel = route.channelId;
  followStatus = null;
  goUnsub = subscribe(route.channelId, (s) => {
    followStatus = s;
    const r = activeRoute();
    if (r && store.isLeader(r.id)) {
      if (lastSentAt) setChan('live', `Live. Families see updates. Last sent ${fmtTime(lastSentAt)}`);
    } else renderGo();
  }, {
    onState: (s) => {
      const txt = { live: 'Channel live', connecting: 'Connecting...', polling: 'Channel live (slow mode)', offline: 'Offline, retrying' }[s] || s;
      setChan(s === 'polling' ? 'live' : s, txt);
    },
  });
}

function renderGo() {
  renderRouteSelect($('#go-route'));
  const route = activeRoute();
  const btn = { start: $('#g-start'), arrived: $('#g-arrived'), done: $('#g-done'), skip: $('#g-skip'), undo: $('#g-undo'), reset: $('#g-reset'), take: $('#g-takeover') };
  Object.values(btn).forEach((b) => { b.hidden = true; });
  $('#go-remaining').innerHTML = '';
  $('#go-after').textContent = '';
  if (!route) {
    setCard({ label: 'No route', name: 'Nothing to do yet', addr: 'Create a route in Plan, or paste a group code below.' });
    $('#go-role').textContent = '';
    return;
  }
  ensureIds(route);
  subscribeGo(route);
  const leader = store.isLeader(route.id);
  const t = route.track;
  const running = t && t.phase !== 'not-started';

  // Not the leader: follow the channel once anyone has started (or local tracking is running).
  if (!leader && (running || (followStatus && followStatus.state !== 'not-started'))) return renderFollower(route, btn);

  $('#go-role').textContent = leader ? 'This phone is the leader: it sends updates to families.' : 'Press Start on one phone only. That phone becomes the leader.';
  if (!t || t.phase === 'not-started') {
    btn.start.hidden = false;
    const first = orderedStops(route)[0];
    const fr = freshResult(route);
    setCard({
      label: 'First house',
      name: first ? (first.publicName || first.label) : 'No houses yet',
      addr: first ? first.label : 'Add houses in Plan first.',
      eta: route.stops.length ? `${route.stops.length} houses. ${fr ? 'Optimized order.' : 'Tip: optimize first for the best order.'}` : '',
      target: first ? { ...first, publicName: first.publicName || first.label } : null,
    });
    return;
  }
  const now = Date.now();
  const rem = remainingTimeline(t, now);
  const visited = t.seq.filter((s) => s.status === 'visited').length;
  const skipped = t.seq.filter((s) => s.status === 'skipped').length;
  btn.undo.hidden = !t.history.length;
  btn.reset.hidden = false;
  $('#go-after').textContent = `${visited} of ${t.seq.length} sung${skipped ? `, ${skipped} skipped` : ''}${t.roadTimes ? '' : '. Times are straight-line estimates'}.`;
  if (t.phase === 'finished') {
    let target = null;
    if (route.endMode !== 'none' && t.points.length) {
      const p = route.endMode === 'round' ? t.points[0] : t.points[t.points.length - 1];
      target = { ...p, publicName: route.endMode === 'round' ? 'the start' : 'the end point' };
    }
    setCard({ label: 'All done', name: 'Route complete', addr: target ? `Head to ${target.publicName}: ${target.label || ''}` : 'Thank you, carolers!', eta: `Finished ${fmtTime(t.since)}`, target });
    return;
  }
  const cur = t.seq[t.cur];
  const curRem = rem[0];
  const nx = rem[1] ? t.seq[rem[1].i] : null;
  if (t.phase === 'traveling') {
    btn.arrived.hidden = false;
    btn.skip.hidden = false;
    const mins = Math.max(1, Math.round((curRem.arrive - now) / 60000));
    setCard({ label: 'Next house', name: cur.publicName, addr: cur.label, eta: `Arrive about ${fmtTime(curRem.arrive)} (${mins} min)${curRem.late ? '. Running late' : ''}`, target: cur });
  } else {
    btn.done.hidden = false;
    btn.skip.hidden = false;
    setCard({
      label: 'Singing at',
      name: cur.publicName,
      addr: cur.label,
      eta: nx ? `Leave by ${fmtTime(curRem.depart)}. Then ${nx.publicName}, about ${fmtTime(rem[1].arrive)}.` : 'Last house.',
      target: null,
    });
  }
  rem.forEach((r) => {
    const s = t.seq[r.i];
    $('#go-remaining').append(el('li', { class: `tl${r.late ? ' late' : ''}` }, el('div', { class: 'tl-row' },
      el('div', { class: 'tl-body' }, el('div', { class: 'tl-name' }, s.publicName), el('div', { class: 'tl-addr' }, s.label)),
      el('time', { class: 'tl-time' }, fmtTime(r.arrive)),
    )));
  });
}

/** A non-leader phone: follow the leader's live status and look up addresses locally by token. */
function renderFollower(route, btn) {
  btn.take.hidden = false;
  $('#go-role').textContent = 'Following the leader\'s phone. Updates appear here automatically.';
  const s = followStatus;
  const byToken = (tok) => route.stops.find((x) => x.token === tok);
  if (!s || s.state === 'not-started') {
    setCard({ label: 'Waiting', name: 'The leader has not started yet', addr: '' });
    return;
  }
  if (s.state === 'finished') { setCard({ label: 'All done', name: 'Route complete', addr: 'Thank you, carolers!' }); return; }
  const cur = s.current && byToken(s.current.token);
  const nxt = s.next && byToken(s.next.token);
  const name = (x, lab) => (x && x.publicName) || lab || 'Next house';
  if (s.state === 'traveling') {
    const mins = s.current && s.current.eta ? Math.max(1, Math.round((s.current.eta - Date.now()) / 60000)) : null;
    setCard({ label: 'Next house', name: name(cur, s.current && s.current.label), addr: cur ? cur.label : '', eta: mins ? `Arrive in about ${mins} min` : '', target: cur ? { ...cur, publicName: name(cur) } : null });
  } else {
    setCard({ label: 'Singing at', name: name(cur, s.current && s.current.label), addr: cur ? cur.label : '', eta: s.next ? `Then ${name(nxt, s.next.label)}` : 'Last house.', target: null });
  }
}

// ---- arrival prompt, auto-detect, wake lock, install

function currentTarget() {
  const route = activeRoute();
  if (!route || !store.isLeader(route.id)) return null;
  const t = route.track;
  if (!t || t.phase !== 'traveling') return null;
  return t.seq[t.cur];
}

function showPrompt(stop) {
  if (!stop) return;
  const d = promptDismissed[stop.id];
  if (d && Date.now() - d < 90 * 1000) return;
  $('#arrive-q').textContent = `Arrived at ${stop.publicName}?`;
  $('#arrive-prompt').hidden = false;
  $('#arrive-prompt').dataset.stop = stop.id;
  $('#arrive-yes').focus();
}

function hidePrompt() { $('#arrive-prompt').hidden = true; }

async function checkLocation() {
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
  geoTimer = setInterval(() => { if (!document.hidden && currentView() === 'go') checkLocation(); }, 20000);
}

async function requestWakeLock() {
  if (!('wakeLock' in navigator) || document.hidden || wakeLock) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch { wakeLock = null; }
}
function releaseWakeLock() {
  if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
}

function onVisible() {
  if (document.hidden || currentView() !== 'go') return;
  renderGo();
  requestWakeLock();
  const stop = currentTarget();
  if (stop) showPrompt(stop); // back from the maps app: ask right away
  if (store.getPrefs().autoArrive) checkLocation();
}

// ================================================================== routes management

function createRoute(fields) {
  const r = ensureIds(store.newRoute(fields));
  state.routes.push(r);
  state.activeRouteId = r.id;
  persist();
  return r;
}

function loadSample() {
  const r = createRoute({
    name: SAMPLE_ROUTE.name,
    start: { ...SAMPLE_ROUTE.start },
    endMode: SAMPLE_ROUTE.endMode,
    end: SAMPLE_ROUTE.end,
    minutesPerHouse: SAMPLE_ROUTE.minutesPerHouse,
    provider: SAMPLE_ROUTE.provider,
    stops: SAMPLE_ROUTE.stops.map((s) => store.newStop({ ...s, token: newStopToken() })),
  });
  persist();
  if (currentView() === 'admin') renderAdmin(); else location.hash = '#admin';
  toast(`Loaded "${r.name}". Press Optimize route.`);
}

function joinGroup() {
  const status = $('#join-status');
  try {
    const parsed = store.importJSON($('#join-code').value.trim());
    const r = parsed.routes[0];
    if (!r) throw new Error('No route in that code.');
    r.track = null;
    const i = state.routes.findIndex((x) => x.id === r.id);
    if (i >= 0) state.routes[i] = r; else state.routes.push(r);
    state.activeRouteId = r.id;
    store.setLeader(r.id, false);
    persist();
    $('#join-code').value = '';
    status.textContent = `Joined "${r.name}". This phone follows the leader.`;
    goSubChannel = null;
    renderGo();
  } catch (e) {
    status.textContent = e.message;
  }
}

// ================================================================== wiring

function wire() {
  window.addEventListener('hashchange', showView);

  $('#route-select').addEventListener('change', (e) => { state.activeRouteId = e.target.value; persist(); renderAdmin(); });
  $('#go-route').addEventListener('change', (e) => { state.activeRouteId = e.target.value; persist(); renderGo(); setupAutoArrive(); });
  $('#new-route').addEventListener('click', () => {
    createRoute({ name: `Route ${state.routes.length + 1}` });
    renderAdmin();
    $('#route-name').focus();
    $('#route-name').select();
  });
  $('#load-sample').addEventListener('click', loadSample);
  $('#delete-route').addEventListener('click', () => {
    const r = activeRoute();
    if (!r || !confirm(`Delete "${r.name}" and its ${r.stops.length} houses?`)) return;
    state.routes = state.routes.filter((x) => x.id !== r.id);
    state.activeRouteId = state.routes[0] ? state.routes[0].id : null;
    persist();
    renderAdmin();
  });

  $('#route-name').addEventListener('input', (e) => {
    const r = activeRoute();
    r.name = e.target.value.trim() || 'Untitled route';
    persist();
    const opt = $(`#route-select option[value="${r.id}"]`);
    if (opt) opt.textContent = `${r.name} (${r.stops.length})`;
  });
  const routeField = (id, key, parse = (v) => v) => {
    $(id).addEventListener('change', (e) => {
      const r = activeRoute();
      r[key] = parse(e.target.value);
      invalidate(r);
      persist();
      renderAdmin();
    });
  };
  routeField('#route-date', 'date', (v) => v || store.todayISO());
  routeField('#route-time', 'time', (v) => v || '18:00');
  routeField('#route-mins', 'minutesPerHouse', (v) => Math.max(1, Number(v) || 5));
  routeField('#route-provider', 'provider');
  $$('input[name="endMode"]').forEach((radio) => radio.addEventListener('change', (e) => {
    const r = activeRoute();
    r.endMode = e.target.value;
    invalidate(r);
    persist();
    renderAdmin();
  }));

  const setPlace = (key) => (p) => { const r = activeRoute(); r[key] = p; invalidate(r); persist(); renderAdmin(); };
  attachAutocomplete($('#route-start'), setPlace('start'));
  attachAutocomplete($('#route-end'), setPlace('end'));
  stopAc = attachAutocomplete($('#stop-address'), addStopFromPlace);
  // Typed but not picked: geocode the start/end text on change.
  for (const [id, key] of [['#route-start', 'start'], ['#route-end', 'end']]) {
    $(id).addEventListener('change', async (e) => {
      const text = e.target.value.trim();
      await sleep(300); // let a suggestion click land first
      const r = activeRoute();
      if (!r || !text || (r[key] && r[key].label === e.target.value.trim())) return;
      try {
        const p = await geocode(text, { provider: 'photon', bias: r.start });
        if (p && e.target.value.trim() === text) setPlace(key)(p);
      } catch { /* keep previous */ }
    });
  }

  $('#add-stop').addEventListener('submit', onAddSubmit);
  $('#stop-list').addEventListener('click', onStopListEvent);
  $('#stop-list').addEventListener('change', onStopListEvent);
  setupDrag();
  $('#bulk-go').addEventListener('click', bulkAdd);
  $('#optimize').addEventListener('click', optimize);
  $('#run-compare').addEventListener('click', runCompare);
  $('#copy-group-code').addEventListener('click', async (e) => {
    const r = activeRoute();
    if (!r) return;
    const ok = await copyText(store.groupCode(ensureIds(r)));
    e.target.textContent = ok ? 'Copied' : 'Copy failed';
    setTimeout(() => { e.target.textContent = 'Copy group code'; }, 1600);
  });

  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-copy-target]');
    if (!b) return;
    const ok = await copyText(document.getElementById(b.dataset.copyTarget).textContent);
    b.textContent = ok ? 'Copied' : 'Copy failed';
    setTimeout(() => { b.textContent = 'Copy'; }, 1600);
  });

  // Go view
  $('#g-start').addEventListener('click', () => trackAction('start'));
  $('#g-arrived').addEventListener('click', () => trackAction('arrived'));
  $('#g-done').addEventListener('click', () => trackAction('done'));
  $('#g-skip').addEventListener('click', () => trackAction('skip'));
  $('#g-undo').addEventListener('click', () => trackAction('undo'));
  $('#g-reset').addEventListener('click', resetTrack);
  $('#g-takeover').addEventListener('click', () => {
    const r = activeRoute();
    if (!r || !confirm('Make this phone the leader? Only one phone should send updates.')) return;
    store.setLeader(r.id, true);
    if (!r.track) r.track = makeTrackSnapshot(r);
    persist();
    renderGo();
  });
  $('#arrive-yes').addEventListener('click', () => trackAction('arrived'));
  $('#arrive-no').addEventListener('click', () => {
    const id = $('#arrive-prompt').dataset.stop;
    if (id) promptDismissed[id] = Date.now();
    hidePrompt();
  });
  const navSel = $('#nav-app');
  navSel.value = navApp();
  navSel.addEventListener('change', () => { store.setPref('navApp', navSel.value); renderGo(); });
  $('#copy-address').addEventListener('click', async (e) => {
    const ok = await copyText(e.target.dataset.address || '');
    e.target.textContent = ok ? 'Copied' : 'Copy failed';
    setTimeout(() => { e.target.textContent = 'Copy address'; }, 1600);
  });
  $('#auto-arrive').addEventListener('change', (e) => { store.setPref('autoArrive', e.target.checked); setupAutoArrive(); });
  $('#join-go').addEventListener('click', joinGroup);
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstall = e;
    $('#a2hs-btn').hidden = false;
  });
  $('#a2hs-btn').addEventListener('click', async () => {
    if (!deferredInstall) return;
    deferredInstall.prompt();
    await deferredInstall.userChoice.catch(() => {});
    deferredInstall = null;
    $('#a2hs-btn').hidden = true;
  });
  document.addEventListener('visibilitychange', onVisible);

  // Settings
  const dlg = $('#settings');
  $('#open-settings').addEventListener('click', () => {
    $('#google-key').value = googleKey;
    $('#settings-status').textContent = '';
    dlg.showModal();
  });
  $('#save-key').addEventListener('click', () => {
    googleKey = $('#google-key').value.trim();
    store.setGoogleKey(googleKey);
    googleReady = null;
    $('#settings-status').textContent = googleKey ? 'Key saved in this browser. Google search and times are on.' : 'No key entered.';
    showView();
  });
  $('#clear-key').addEventListener('click', () => {
    googleKey = '';
    store.setGoogleKey('');
    $('#google-key').value = '';
    $('#settings-status').textContent = 'Key removed. Reload the page to fully unload Google.';
    showView();
  });
  $('#export-json').addEventListener('click', async () => {
    const ok = await copyText(store.exportJSON(state));
    $('#settings-status').textContent = ok ? `Copied ${state.routes.length} route(s) to the clipboard.` : 'Copy failed. The browser blocked the clipboard.';
  });
  $('#import-json').addEventListener('click', () => {
    try {
      const next = store.importJSON($('#import-text').value);
      if (state.routes.length && !confirm(`Replace your ${state.routes.length} route(s) with ${next.routes.length} imported route(s)?`)) return;
      state = next;
      state.routes.forEach(ensureIds);
      persist();
      $('#settings-status').textContent = `Imported ${state.routes.length} route(s).`;
      $('#import-text').value = '';
      showView();
    } catch (e) {
      $('#settings-status').textContent = e.message;
    }
  });
}

// Self-hosted demo only: data/starter.json (git-ignored, never on the public site)
// adds the organizer's own routes once, so they show up on every device.
async function loadStarter() {
  try {
    const r = await fetch(new URL('../data/starter.json', import.meta.url), { cache: 'no-store' });
    if (!r.ok) return;
    const data = await r.json();
    let added = 0;
    for (const raw of data.routes || []) {
      if (state.routes.some((x) => x.id === raw.id)) continue;
      const route = store.newRoute({ ...raw, stops: (raw.stops || []).map((st) => store.newStop(st)) });
      state.routes.push(ensureIds(route));
      added++;
    }
    if (!added) return;
    if (!state.activeRouteId) state.activeRouteId = state.routes[0].id;
    persist();
    showView();
  } catch { /* no starter file: normal on the public site */ }
}

function init() {
  state.routes.forEach(ensureIds);
  if (!state.activeRouteId && state.routes[0]) state.activeRouteId = state.routes[0].id;
  wire();
  if (!location.hash) history.replaceState(null, '', '#admin');
  showView();
  loadStarter();
}

init();
