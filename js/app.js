// Carol Route: organizer (#admin, #compare) and caroler group (#go) app for index.html.
import { solveRoute, evaluateOrder, compareMatrices, haversineMatrix, suggestInsertion } from './optimize.js';
import { autocomplete, pickGooglePlace, geocode, loadGoogle, getMatrix, getRouteLine } from './geo.js';
import { newChannelId, newStopToken, buildStatus, publishStatus, subscribe } from './live.js';
import * as store from './store.js';
import './intake.js';
import { SAMPLE_ROUTE } from './sample.js';
import { groupLinkUrl } from './go-page.js';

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
  // One caroling session = one route (joining or importing replaces it).
  if (state.routes.length > 1) {
    const keep = store.singleRoute(state.routes, state.activeRouteId);
    state.routes = [keep];
    state.activeRouteId = keep.id;
  }
  if (!Array.isArray(state.seenStarters)) state.seenStarters = [];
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
// One caroling session = one route. The organizer screen is: start time + start address,
// an address box, the houses in visiting order with arrival times, and the finish time.
// Optional elements are null-checked so the design variants (older markup) keep working.

const setVal = (sel, v) => { const n = $(sel); if (n && document.activeElement !== n) n.value = v; };
const setText = (sel, v) => { const n = $(sel); if (n) n.textContent = v; };
const on = (sel, ev, fn, opts) => { const n = typeof sel === 'string' ? $(sel) : sel; if (n) n.addEventListener(ev, fn, opts); return n; };

// Friendly names for the drive-time source (the main screen never shows these).
const SOURCE_NAMES = { osrm: 'Standard road times (free)', valhalla: 'Alternate road times (free)', google: 'Google traffic times (your key)', straight: 'Straight-line estimate' };

function renderAdmin() {
  const route = activeRoute();
  const body = $('#admin-body');
  if (body) body.hidden = !route;
  setText('#no-routes', '');
  if (!route) return;
  setVal('#route-name', route.name);
  setVal('#route-start', route.start ? route.start.label : '');
  setText('#route-start-picked', route.start ? '' : 'Where the group meets. Pick a suggestion.');
  $$('input[name="endMode"]').forEach((r) => { r.checked = r.value === route.endMode; });
  const endField = $('#end-field');
  if (endField) endField.hidden = route.endMode !== 'fixed';
  setVal('#route-end', route.end ? route.end.label : '');
  setText('#route-end-picked', route.endMode === 'fixed' && !route.end ? 'Pick a suggestion to set the end.' : '');
  setVal('#route-date', route.date);
  setVal('#route-time', route.time);
  setVal('#route-mins', route.minutesPerHouse);
  if (!availableProviders().includes(route.provider)) route.provider = 'osrm';
  const sel = $('#route-provider');
  if (sel) {
    sel.innerHTML = '';
    for (const p of availableProviders()) sel.append(el('option', { value: p, selected: p === route.provider }, SOURCE_NAMES[p] || PROVIDER_NAMES[p]));
  }
  renderStops();
  refreshPlan();
  renderShare();
  renderMap(route);
  if (!matrixIndex(route)) scheduleTimes();
}

const GRIP = '<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><g fill="currentColor"><circle cx="7" cy="5" r="1.6"/><circle cx="13" cy="5" r="1.6"/><circle cx="7" cy="10" r="1.6"/><circle cx="13" cy="10" r="1.6"/><circle cx="7" cy="15" r="1.6"/><circle cx="13" cy="15" r="1.6"/></g></svg>';
let expandedId = null;

const stopName = (s) => s.publicName || s.label;

function renderStops() {
  const route = activeRoute();
  const list = $('#stop-list');
  if (!route || !list) return;
  list.innerHTML = '';
  setText('#stop-count', route.stops.length ? String(route.stops.length) : '');
  const empty = $('#houses-empty');
  if (empty) empty.hidden = !!route.stops.length;
  if (!route.stops.length && !empty) list.append(el('li', { class: 'empty-note' }, 'No houses yet. Type an address above and press Enter.'));
  route.stops.forEach((s, i) => {
    const open = expandedId === s.id;
    const nm = stopName(s);
    const handle = el('button', { type: 'button', class: 'handle', 'aria-label': `Reorder ${nm}. Drag, or use the up and down arrow keys.`, dataset: { act: 'handle' } });
    handle.innerHTML = GRIP;
    const li = el('li', { class: `stop${open ? ' open' : ''}`, dataset: { id: s.id } },
      el('div', { class: 'stop-row' },
        handle,
        el('button', { type: 'button', class: 'stop-main', 'aria-expanded': String(open), 'aria-controls': `sp-${s.id}`, dataset: { act: 'toggle' } },
          el('span', { class: 'stop-text' },
            el('span', { class: 'stop-name' }, el('span', { class: 'stop-n' }, `${i + 1}`), nm),
            s.publicName ? el('span', { class: 'stop-sub' }, s.label) : null,
          ),
          el('span', { class: 'stop-when' },
            el('time', { class: 'stop-time' }),
            el('span', { class: 'badge badge-late stop-late', hidden: true }),
          ),
        ),
      ),
      el('div', { class: 'stop-panel', id: `sp-${s.id}`, hidden: !open },
        el('p', { class: 'stop-full' }, s.label),
        el('div', { class: 'stop-fields' },
          fieldInline(`sn-${s.id}`, 'Name families see', 'text', s.publicName, 'publicName', 'The Garcias'),
          fieldInline(`sl-${s.id}`, 'Arrive by', 'time', s.latest, 'latest'),
          fieldInline(`se-${s.id}`, 'Not before', 'time', s.earliest, 'earliest'),
          fieldInline(`sm-${s.id}`, 'Minutes here', 'number', s.minutes ?? '', 'minutes', String(route.minutesPerHouse)),
        ),
        el('p', { class: 'hint stop-window' }),
        el('div', { class: 'stop-actions' },
          el('button', { type: 'button', class: 'btn btn-small', 'aria-label': `Move ${nm} up`, disabled: i === 0, dataset: { act: 'up' } }, 'Move up'),
          el('button', { type: 'button', class: 'btn btn-small', 'aria-label': `Move ${nm} down`, disabled: i === route.stops.length - 1, dataset: { act: 'down' } }, 'Move down'),
          el('button', { type: 'button', class: 'btn btn-small btn-danger-ghost', 'aria-label': `Delete ${nm}`, dataset: { act: 'del' } }, 'Delete'),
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

/** Drive times stay valid; only the plan memo has to be rebuilt. */
const invalidate = () => { planMemo = null; };

function moveStop(route, from, to) {
  if (from === to || from < 0 || to < 0 || to >= route.stops.length) return false;
  const [m] = route.stops.splice(from, 1);
  route.stops.splice(to, 0, m);
  return true;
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
    if (act === 'handle') return;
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
      return;
    }
    if (act === 'del') {
      const [gone] = route.stops.splice(idx, 1);
      if (expandedId === gone.id) expandedId = null;
      toast(`Removed ${stopName(gone)}`);
      afterStopsChanged(route);
      const f = $('#stop-address');
      if (f) f.focus({ preventScroll: true });
      return;
    }
    if (moveStop(route, idx, act === 'up' ? idx - 1 : idx + 1)) {
      afterReorder(route, li.dataset.id);
      const f = $(`li.stop[data-id="${li.dataset.id}"] button[data-act="${act}"]`);
      if (f && !f.disabled) f.focus();
    }
    return;
  }
  if (e.type === 'change' && e.target.dataset.field) {
    const s = route.stops[idx];
    const f = e.target.dataset.field;
    if (f === 'minutes') s.minutes = e.target.value ? Math.max(1, Number(e.target.value)) : null;
    else s[f] = f === 'publicName' ? e.target.value.trim() : e.target.value;
    invalidate(route);
    persist();
    if (f === 'publicName') {
      const nameEl = $('.stop-name', li);
      if (nameEl) { nameEl.lastChild.textContent = stopName(s); }
    }
    refreshPlan();
    renderShare();
    renderMap(route);
  }
}

/** After a manual reorder: re-plan this order with the cached drive times, right away. */
function afterReorder(route, movedId) {
  invalidate(route);
  persist();
  renderStops();
  refreshPlan();
  renderShare();
  renderMap(route);
  const i = route.stops.findIndex((s) => s.id === movedId);
  const pl = planFor(route);
  const s = route.stops[i];
  if (s) announce(`Moved ${stopName(s)} to number ${i + 1}.${pl ? ` Finish ${fmtTime(pl.plan.finishTime)}.` : ''}`);
}

/** After stops were added or removed: plan what we can now, fetch drive times if needed. */
function afterStopsChanged(route) {
  invalidate(route);
  persist();
  renderAdmin();
}

function announce(text) {
  const n = $('#sr-status');
  if (n) { n.textContent = ''; setTimeout(() => { n.textContent = text; }, 30); }
}

// ------------------------------------------------------------------ drag to reorder
// Pointer Events on a drag handle (touch-action: none on the handle only), so it works the
// same on iPhone Safari, Samsung Internet, Chrome Android and with a mouse. The row follows the
// finger, neighbours swap as its middle crosses theirs, and the page scrolls near the edges.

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
        // Move the neighbour, never the dragged row: moving it would drop pointer capture.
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
    const topEdge = Math.max(0, bar && getComputedStyle(bar).position === 'sticky' ? bar.getBoundingClientRect().bottom : 0, hdr ? hdr.getBoundingClientRect().bottom : 0);
    const zone = 56;
    let v = 0;
    if (!d.moved) { /* no autoscroll until the finger actually moves */ }
    else if (d.y < topEdge + zone) v = -Math.min(18, Math.ceil((topEdge + zone - d.y) / 3));
    else if (d.y > innerHeight - zone) v = Math.min(18, Math.ceil((d.y - (innerHeight - zone)) / 3));
    if (v) {
      const before = scrollY;
      scrollBy(0, v);
      if (scrollY !== before) place();
    }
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
    const byId = new Map(route.stops.map((s) => [s.id, s]));
    route.stops = after.map((id) => byId.get(id)).filter(Boolean).concat(route.stops.filter((s) => !after.includes(s.id)));
    afterReorder(route, li.dataset.id);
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
  // Belt and braces for older iOS: never let a touch on the handle start a page scroll.
  list.addEventListener('touchstart', (e) => { if (e.target.closest('.handle')) e.preventDefault(); }, { passive: false });
  list.addEventListener('contextmenu', (e) => { if (e.target.closest('.handle')) e.preventDefault(); });
  // Keyboard: arrow keys on the handle move the house one place.
  list.addEventListener('keydown', (e) => {
    const h = e.target.closest('.handle');
    if (!h || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    const route = activeRoute();
    const id = h.closest('li.stop').dataset.id;
    const i = route.stops.findIndex((s) => s.id === id);
    if (moveStop(route, i, e.key === 'ArrowUp' ? i - 1 : i + 1)) {
      afterReorder(route, id);
      const nh = $(`li.stop[data-id="${id}"] .handle`);
      if (nh) nh.focus();
    }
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
  const hadOrder = route.stops.length >= 1;
  const s = pushStop(route, place);
  const input = $('#stop-address');
  if (input) input.value = '';
  setText('#add-stop-error', '');
  renderAdmin();
  if (hadOrder && route.start) suggestSpot(route, s);
  else toast(`Added ${place.label}`);
  if (input) input.focus({ preventScroll: true });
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

let bulkBusy = false;

async function bulkAdd() {
  const route = activeRoute();
  const lines = $('#bulk-text').value.split('\n').map((l) => l.trim()).filter(Boolean);
  const status = $('#bulk-status');
  if (!lines.length) { status.textContent = 'Paste at least one address.'; return; }
  const btn = $('#bulk-go');
  btn.disabled = true;
  bulkBusy = true;
  const failed = [];
  let added = 0;
  for (let i = 0; i < lines.length; i++) {
    const [addr, name] = lines[i].split('|').map((x) => x.trim());
    status.textContent = `Looking up ${i + 1} of ${lines.length}: ${addr}`;
    const t0 = Date.now();
    try {
      const place = await lookupAny(addr, route.start);
      if (place) { pushStop(route, place, name || ''); added++; renderStops(); refreshPlan(); } else failed.push(lines[i]);
    } catch { failed.push(lines[i]); }
    const wait = 1000 - (Date.now() - t0);
    if (i < lines.length - 1 && wait > 0) await sleep(wait); // one lookup per second
  }
  btn.disabled = false;
  bulkBusy = false;
  $('#bulk-text').value = failed.join('\n');
  status.textContent = `Added ${added} of ${lines.length}.` + (failed.length ? ` ${failed.length} not found, left in the box to fix.` : '');
  renderAdmin();
}

// ------------------------------------------------------------------ drive times, plan, best order
// Drive times are fetched once per set of stops (route.matrix, keyed by stop id + coordinates)
// and reused for any order: a manual reorder only re-runs evaluateOrder. Removing a house
// reuses the cached times too; adding one, or changing the start/end/source, refetches.

const OBJECTIVE_TEXT = 'Shortest drive that keeps everyone on time';
let optimizing = false;
let planMemo = null;
let bestMemo = null;
let matrixJob = null;
let timesTimer = null;

function solverInput(problem, matrix, windows = problem.windows) {
  return {
    durations: matrix.durations, distances: matrix.distances, start: 0, end: problem.end,
    startTime: problem.startTime, serviceSec: problem.serviceSec, windows,
  };
}
const lateCount = (r) => r.timeline.filter((t) => t.late).length;

/** Points in matrix order for the current route: start, valid stops, fixed end. */
function routePoints(route) {
  const pts = [{ id: 'start', lat: route.start.lat, lng: route.start.lng }];
  for (const s of route.stops) if (Number.isFinite(s.lat) && Number.isFinite(s.lng)) pts.push({ id: s.id, lat: s.lat, lng: s.lng });
  if (route.endMode === 'fixed' && route.end) pts.push({ id: 'end', lat: route.end.lat, lng: route.end.lng });
  return pts;
}
const ptKey = (p) => `${p.id}@${Number(p.lat).toFixed(6)},${Number(p.lng).toFixed(6)}`;

/** Index of each current point in the cached matrix, or null if the cache does not cover them. */
function matrixIndex(route) {
  const m = route && route.matrix;
  if (!m || !route.start || !Array.isArray(m.keys) || m.requested !== route.provider) return null;
  if (route.endMode === 'fixed' && !route.end) return null;
  const at = new Map(m.keys.map((k, i) => [k, i]));
  const out = [];
  for (const p of routePoints(route)) {
    const i = at.get(ptKey(p));
    if (i == null) return null;
    out.push(i);
  }
  return out;
}

function needsTimes(route) {
  return !!(route && route.start && route.stops.length && !(route.endMode === 'fixed' && !route.end));
}

/** Fetch drive times for the current set of stops if the cache does not cover them. */
async function ensureMatrix(route) {
  if (!needsTimes(route)) return false;
  if (matrixIndex(route)) return true;
  const pts = routePoints(route);
  const want = route.provider + '|' + pts.map(ptKey).join(';');
  if (matrixJob && matrixJob.want === want) return matrixJob.p;
  const requested = route.provider;
  const p = (async () => {
    let used = requested;
    let matrix;
    try {
      if (used === 'google') await ensureGoogle();
      matrix = await getMatrix(pts, { provider: used, departureTime: routeStartMs(route) });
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
  refreshPlan();
  return p;
}

/** Debounced background fetch so times appear without pressing anything. */
function scheduleTimes() {
  clearTimeout(timesTimer);
  const route = activeRoute();
  if (!needsTimes(route) || bulkBusy) return;
  timesTimer = setTimeout(async () => {
    const r = activeRoute();
    if (!r || bulkBusy) return;
    await ensureMatrix(r);
    if (currentView() === 'admin') { refreshPlan(); renderShare(); renderMap(r); }
  }, 400);
}

/** The plan for the current order (route.stops), using cached drive times. Null if none yet. */
function planFor(route) {
  const map = matrixIndex(route);
  if (!map) return null;
  const problem = buildProblem(route);
  const key = problem.key + '|' + route.matrix.at;
  if (planMemo && planMemo.key === key) return planMemo;
  const m = route.matrix;
  const sub = (M) => (M ? map.map((a) => map.map((b) => (M[a] ? M[a][b] : null))) : null);
  const matrix = { durations: sub(m.durations), distances: sub(m.distances) };
  const input = solverInput(problem, matrix);
  const plan = evaluateOrder(input, problem.entered);
  planMemo = { key, problem, input, matrix, plan, used: m.used };
  return planMemo;
}

/** Best order for the current set of stops (does not depend on the current order). */
function bestFor(route, pl) {
  const p = pl.problem;
  const parts = p.stops.map((s, i) => [s.id, p.serviceSec[i + 1], p.windows[i + 1]]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const key = JSON.stringify([route.matrix.at, parts, p.startTime, route.endMode, p.points.length]);
  if (bestMemo && bestMemo.key === key) return bestMemo;
  const best = solveRoute(pl.input);
  bestMemo = { key, best, ids: best.order.filter((i) => p.isStop(i)).map((i) => p.stops[i - 1].id) };
  return bestMemo;
}

/** How the current order compares with the best one. */
function compareWithBest(route, pl) {
  const b = bestFor(route, pl);
  const cur = pl.problem.stops.map((s) => s.id);
  const deltaSec = (pl.plan.finishTime - b.best.finishTime) / 1000;
  const lateDiff = lateCount(pl.plan) - lateCount(b.best);
  const same = cur.join() === b.ids.join();
  const isBest = same || (lateDiff <= 0 && deltaSec <= 30) || pl.plan.cost <= b.best.cost + 1e-6;
  return { b, deltaSec, lateDiff, isBest };
}

/** Backwards-compatible view of the plan for the share/group/go code: the current order. */
function freshResult(route) {
  const pl = route && planFor(route);
  if (!pl) return null;
  return {
    res: { key: pl.key, provider: pl.used, matrix: pl.matrix, best: pl.plan, asEntered: pl.plan, reason: null, line: null },
    problem: pl.problem,
  };
}

const addedText = (sec) => (Math.abs(sec) < 30 ? 'adds under 1 min' : sec > 0 ? `adds ${fmtMin(sec)}` : `saves ${fmtMin(-sec)}`);
const lateText = (n) => (n > 0 ? `, ${n} more late` : n < 0 ? `, ${-n} fewer late` : '');

/** Update times, late badges, finish and the "vs best" line in place (no list rebuild). */
function refreshPlan() {
  const route = activeRoute();
  if (!route) return;
  const pl = planFor(route);
  const byPoint = new Map();
  if (pl) pl.plan.timeline.forEach((t) => byPoint.set(t.stop, t));
  $$('#stop-list li.stop').forEach((li) => {
    const i = pl ? pl.problem.stops.findIndex((s) => s.id === li.dataset.id) : -1;
    const t = i >= 0 ? byPoint.get(i + 1) : null;
    const tm = $('.stop-time', li);
    const late = $('.stop-late', li);
    const win = $('.stop-window', li);
    const w = pl && i >= 0 ? pl.problem.windows[i + 1] : null;
    if (tm) { tm.textContent = t ? fmtTime(t.arrive) : ''; if (t) tm.dateTime = new Date(t.arrive).toISOString(); }
    if (late) { late.hidden = !(t && t.late); late.textContent = t && t.late ? `Late ${fmtMin(t.lateSec)}` : ''; }
    li.classList.toggle('late', !!(t && t.late));
    if (win) {
      const bits = [];
      if (t) bits.push(`Arrive ${fmtTime(t.arrive)}`);
      if (t && w && w.latest != null) bits.push(t.late ? `${fmtMin(t.lateSec)} after ${fmtTime(w.latest)}` : `on time for ${fmtTime(w.latest)}`);
      if (t && t.waitSec > 30) bits.push(`wait ${fmtMin(t.waitSec)}`);
      win.textContent = bits.join(', ');
    }
  });
  // Start and end rows
  setText('#start-time-label', fmtTime(routeStartMs(route)));
  const endRow = $('#end-row');
  if (endRow) {
    endRow.hidden = route.endMode === 'none' || !route.stops.length;
    setText('#end-name', route.endMode === 'round' ? 'Back to start' : route.end ? route.end.label : 'End');
    const last = pl && route.endMode !== 'none' ? pl.plan.timeline[pl.plan.timeline.length - 1] : null;
    setText('#end-time', last ? fmtTime(last.arrive) : '');
  }
  renderSummary(route, pl);
  renderResults(route, pl);
}

function renderSummary(route, pl) {
  const box = $('#plan-sum');
  const status = $('#optimize-status');
  const btn = $('#optimize');
  if (btn) btn.hidden = !pl || route.stops.length < 2;
  if (!box) { if (status && pl) status.textContent = ''; return; }
  const finish = $('#sum-finish'), sub = $('#sum-sub'), delta = $('#sum-delta');
  box.hidden = !route.stops.length;
  box.classList.toggle('has-late', !!(pl && lateCount(pl.plan)));
  if (!pl) {
    if (finish) finish.textContent = '--';
    if (sub) sub.textContent = !route.start ? 'Add the starting point to see times.' : route.endMode === 'fixed' && !route.end ? 'Set where the route ends (More).' : 'Getting drive times...';
    if (delta) { delta.textContent = ''; delta.className = 'sum-delta'; }
    return;
  }
  const p = pl.plan;
  const late = lateCount(p);
  if (finish) finish.textContent = fmtTime(p.finishTime);
  if (sub) {
    const bits = [`${fmtMin((p.finishTime - pl.problem.startTime) / 1000)} total`, `${fmtMin(p.totalTravelSec)} driving`];
    if (late) bits.push(`${late} late`);
    sub.textContent = bits.join(', ');
  }
  if (status) status.textContent = pl.used === 'straight' ? 'Times are rough estimates (no road data right now).' : '';
  if (!delta) return;
  if (route.stops.length < 2) { delta.textContent = ''; delta.className = 'sum-delta'; return; }
  // The best order can take a moment for many houses: fill it in after this frame.
  const key = pl.key;
  setTimeout(() => {
    const now = planFor(activeRoute());
    if (!now || now.key !== key) return;
    const c = compareWithBest(activeRoute(), now);
    if (c.isBest) {
      delta.textContent = `Best order: ${OBJECTIVE_TEXT.toLowerCase()}`;
      delta.className = 'sum-delta good';
    } else {
      const parts = [];
      if (c.deltaSec >= 30) parts.push(`+${fmtMin(c.deltaSec)} vs best`);
      if (c.lateDiff > 0) parts.push(`${c.lateDiff} more late than best`);
      if (!parts.length) parts.push('Not the best order');
      delta.textContent = parts.join(', ');
      delta.className = 'sum-delta off';
    }
    if (btn) btn.classList.toggle('btn-primary', !c.isBest);
  }, 0);
}

// ---- choice sheet (insert suggestions, suggested order)

function sheetEl() {
  let d = $('#choice');
  if (d) return d;
  d = el('dialog', { id: 'choice', class: 'sheet', 'aria-labelledby': 'choice-title' },
    el('div', { class: 'sheet-inner' },
      el('h2', { id: 'choice-title', class: 'sheet-title' }),
      el('div', { id: 'choice-body', class: 'sheet-body' }),
      el('div', { id: 'choice-actions', class: 'sheet-actions' }),
    ),
  );
  document.body.append(d);
  d.addEventListener('click', (e) => { if (e.target === d) d.close('dismiss'); });
  return d;
}

function openSheet({ title, body, actions, onDismiss }) {
  const d = sheetEl();
  $('#choice-title').textContent = title;
  const b = $('#choice-body');
  b.innerHTML = '';
  b.append(...[].concat(body).filter(Boolean));
  const a = $('#choice-actions');
  a.innerHTML = '';
  let chosen = false;
  for (const act of actions) {
    a.append(el('button', { type: 'button', class: `btn ${act.cls || ''}`, onclick: () => { chosen = true; d.close('choice'); act.run(); } }, act.label));
  }
  d.onclose = () => { if (!chosen && onDismiss) onDismiss(); };
  if (typeof d.showModal === 'function') { if (!d.open) d.showModal(); } else d.setAttribute('open', '');
  const first = $('button', a);
  if (first) first.focus({ preventScroll: true });
}

/** A house was added to the end: offer the best places to put it instead. */
async function suggestSpot(route, stop) {
  const label = stop.publicName || stop.label.split(',')[0];
  try { await ensureMatrix(route); } catch { /* falls through to plain add */ }
  const pl = planFor(route);
  const p = pl && pl.problem;
  const newIdx = p ? p.stops.indexOf(stop) + 1 : 0;
  if (!pl || newIdx < 1) { toast(`Added ${label}`); refreshPlan(); return; }
  let after = 0;
  const base = p.entered.filter((x) => x !== newIdx);
  const t = route.track;
  if (t && (t.phase === 'traveling' || t.phase === 'at-stop') && t.seq && t.seq[t.cur]) {
    const ci = p.stops.findIndex((s) => s.id === t.seq[t.cur].id);
    if (ci >= 0) after = Math.max(0, base.indexOf(ci + 1));
  }
  const opts = suggestInsertion(pl.input, p.entered, newIdx, { after, limit: 3 });
  refreshPlan();
  if (!opts.length) { toast(`Added ${label}`); return; }
  const lastGap = p.end != null ? base.length - 1 : base.length; // never after the end point
  const isEnd = (o) => o.position === lastGap;
  const prevName = (o) => { const pi = o.order[o.position - 1]; return pi === 0 ? null : stopName(p.stops[pi - 1]); };
  const where = (o) => (isEnd(o) ? 'at the end' : prevName(o) ? `after ${prevName(o)}` : 'first');
  const put = (o) => () => {
    const prevPi = o.order[o.position - 1];
    const prevId = prevPi === 0 ? null : p.stops[prevPi - 1].id;
    const i = route.stops.indexOf(stop);
    if (i < 0) return;
    route.stops.splice(i, 1);
    const at = prevId ? route.stops.findIndex((s) => s.id === prevId) + 1 : 0;
    route.stops.splice(at, 0, stop);
    afterReorder(route, stop.id);
    toast(`Put ${label} ${where(o)}`);
  };
  const best = opts[0];
  if (isEnd(best)) { toast(`Added ${label}. The end is the best spot (${addedText(best.addedSec)}).`); refreshPlan(); return; }
  const others = opts.slice(1).filter((o) => !isEnd(o));
  const endOpt = suggestInsertion(pl.input, p.entered, newIdx, { after, limit: 99 }).find(isEnd);
  openSheet({
    title: `Where should ${label} go?`,
    body: [
      el('p', { class: 'sheet-best' }, el('strong', {}, `Best spot: ${where(best)}`), `, ${addedText(best.addedSec)}${lateText(best.lateChange)}.`),
      after ? el('p', { class: 'hint' }, 'The route is underway, so only spots after the current house are shown.') : null,
    ],
    actions: [
      { label: 'Put it there', cls: 'btn-primary btn-wide', run: put(best) },
      ...others.map((o) => ({ label: `${where(o)[0].toUpperCase()}${where(o).slice(1)}, ${addedText(o.addedSec)}${lateText(o.lateChange)}`, cls: 'btn-ghost btn-wide btn-left', run: put(o) })),
      { label: endOpt ? `Add to end, ${addedText(endOpt.addedSec)}${lateText(endOpt.lateChange)}` : 'Add to end', cls: 'btn-ghost btn-wide btn-left', run: () => { toast(`Added ${label} at the end`); refreshPlan(); } },
    ],
    onDismiss: () => refreshPlan(),
  });
}

/** "Suggest best order": show what changes before applying it. */
async function optimize() {
  const route = activeRoute();
  const status = $('#optimize-status');
  if (!route || optimizing) return;
  const say = (t) => { if (status) status.textContent = t; else toast(t); };
  if (!route.start) { say('Set the starting point first (pick a suggestion).'); const s = $('#route-start'); if (s) s.focus(); return; }
  if (route.endMode === 'fixed' && !route.end) { say('Set where the route ends, or pick another end option in More.'); return; }
  if (route.stops.length < 2) { say('Add at least two houses.'); return; }
  optimizing = true;
  const btn = $('#optimize');
  const label = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Working...'; }
  try {
    await ensureMatrix(route);
    const pl = planFor(route);
    if (!pl) throw new Error('no drive times');
    const c = compareWithBest(route, pl);
    if (c.isBest) { toast('Your order is already the best one.'); refreshPlan(); return; }
    const p = pl.problem;
    const curPos = new Map(p.stops.map((s, i) => [s.id, i]));
    const tl = new Map(c.b.best.timeline.map((t) => [t.stop, t]));
    const items = c.b.best.order.filter((i) => p.isStop(i)).map((pi, k) => {
      const s = p.stops[pi - 1];
      const moved = curPos.get(s.id) !== k;
      const t = tl.get(pi);
      return el('li', { class: `sug${moved ? ' moved' : ''}${t && t.late ? ' late' : ''}` },
        el('span', { class: 'stop-n' }, String(k + 1)),
        el('span', { class: 'sug-name' }, stopName(s)),
        moved ? el('span', { class: 'badge badge-ok' }, 'moved') : null,
        el('time', { class: 'sug-time' }, t ? fmtTime(t.arrive) : ''),
      );
    });
    const movedCount = items.filter((x) => x.classList.contains('moved')).length;
    const sooner = c.deltaSec;
    const head = [];
    head.push(`Finishes ${fmtTime(c.b.best.finishTime)}`);
    if (sooner >= 30) head.push(`${fmtMin(sooner)} sooner`);
    if (c.lateDiff > 0) head.push(`${c.lateDiff} fewer late`);
    openSheet({
      title: 'Suggested order',
      body: [
        el('p', { class: 'sheet-best' }, el('strong', {}, head.join(', ')), `. Moves ${movedCount} house${movedCount === 1 ? '' : 's'}.`),
        el('p', { class: 'hint' }, `${OBJECTIVE_TEXT}.`),
        el('ol', { class: 'sug-list' }, items),
      ],
      actions: [
        { label: 'Apply', cls: 'btn-primary btn-wide', run: () => {
          const byId = new Map(route.stops.map((s) => [s.id, s]));
          route.stops = c.b.ids.map((id) => byId.get(id)).concat(route.stops.filter((s) => !c.b.ids.includes(s.id)));
          afterReorder(route, c.b.ids[0]);
          toast('Applied the suggested order.');
        } },
        { label: 'Keep mine', cls: 'btn-ghost btn-wide', run: () => {} },
      ],
    });
  } catch (e) {
    console.error(e);
    say('Could not get drive times: ' + e.message);
  } finally {
    optimizing = false;
    if (btn) { btn.disabled = false; btn.textContent = label || 'Suggest best order'; }
  }
}

/** Older markup (design variants) has a results card: show the current plan there. */
function renderResults(route, pl) {
  const box = $('#results');
  if (!box) return;
  if (!pl) { box.hidden = true; return; }
  box.hidden = false;
  const p = pl.plan;
  const stats = $('#result-stats');
  if (stats) {
    stats.innerHTML = '';
    const stat = (label, value, sub) => el('div', { class: 'stat' }, el('div', { class: 'stat-label' }, label), el('div', { class: 'stat-value' }, value), sub ? el('div', { class: 'stat-sub' }, sub) : null);
    stats.append(
      stat('Late', String(lateCount(p)), 'houses'),
      stat('Finish', fmtTime(p.finishTime), `${fmtMin((p.finishTime - pl.problem.startTime) / 1000)} total`),
      stat('Driving', fmtMin(p.totalTravelSec), fmtMiles(p.totalDistanceM)),
    );
  }
  const list = $('#result-list');
  if (!list) return;
  list.innerHTML = '';
  let n = 0;
  p.timeline.forEach((t) => {
    const isStop = pl.problem.isStop(t.stop);
    if (isStop) n++;
    const s = isStop ? pl.problem.stops[t.stop - 1] : null;
    list.append(el('li', { class: `tl${t.late ? ' late' : ''}${isStop ? '' : ' endpoint'}` },
      el('div', { class: 'tl-row' },
        el('span', { class: 'tl-num', 'aria-hidden': 'true' }, isStop ? String(n) : t.stop === 0 ? 'S' : 'E'),
        el('div', { class: 'tl-body' }, el('div', { class: 'tl-name' }, s ? stopName(s) : t.stop === 0 ? 'Start' : 'End')),
        el('time', { class: 'tl-time' }, fmtTime(t.arrive)),
      )));
  });
}

// ------------------------------------------------------------------ map (collapsed by default)

let map = null;
let mapLayer = null;
let lineCache = { key: '', line: null, busy: '' };

function ensureMap() {
  if (map || typeof window.L === 'undefined' || !$('#map')) return map;
  map = L.map('map', { scrollWheelZoom: false, tap: false }).setView([45.6272, -122.6731], 13);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  mapLayer = L.layerGroup().addTo(map);
  return map;
}

function renderMap(route) {
  const box = $('#map-box');
  if (!$('#map') || (box && !box.open)) return; // drawn when opened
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
  const pl = planFor(route);
  if (route.start) add(route.start, 'S', 'start', 'Start');
  if (route.endMode === 'fixed' && route.end) add(route.end, 'E', 'end', 'End');
  const late = new Set(pl ? pl.plan.timeline.filter((t) => t.late).map((t) => t.stop) : []);
  route.stops.forEach((s, i) => add(s, String(i + 1), late.has(i + 1) ? 'late' : pl ? 'stop' : 'draft', `${i + 1}. ${stopName(s)}`));
  if (pl) {
    const pts = pl.plan.order.map((i) => pl.problem.points[i]);
    const key = pts.map((q) => `${q.lat},${q.lng}`).join(';');
    const line = lineCache.key === key && lineCache.line ? lineCache.line : pts.map((q) => [q.lat, q.lng]);
    L.polyline(line, { className: 'route-line', weight: 5, opacity: 0.9 }).addTo(mapLayer);
    if (lineCache.key !== key && lineCache.busy !== key) {
      lineCache.busy = key;
      getRouteLine(pts, { provider: route.provider === 'valhalla' ? 'valhalla' : 'osrm' })
        .then((ln) => { lineCache = { key, line: ln, busy: '' }; renderMap(activeRoute()); })
        .catch(() => { lineCache = { key, line: null, busy: '' }; });
    }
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

/** What the caroler page needs, in the optimized order. Null until the route is optimized. */
function groupRoute(route) {
  const fr = freshResult(route);
  if (!fr) return null;
  ensureIds(route);
  const { res, problem } = fr;
  const order = res.best.order;
  const d = res.matrix.durations;
  const stops = [];
  order.forEach((pi, k) => {
    if (!problem.isStop(pi)) return;
    const s = problem.stops[pi - 1];
    const tl = res.best.timeline[k];
    const leg = k > 0 && d[order[k - 1]] ? d[order[k - 1]][pi] : null;
    stops.push({
      label: s.label, lat: s.lat, lng: s.lng, publicName: s.publicName, token: s.token,
      arrive: tl && tl.stop === pi ? tl.arrive : null,
      minutes: Number(s.minutes) > 0 ? Number(s.minutes) : null,
      legSec: Number.isFinite(leg) ? leg : null,
    });
  });
  return {
    name: route.name, channelId: route.channelId, startTime: problem.startTime,
    minutesPerHouse: route.minutesPerHouse, roadTimes: res.provider !== 'straight',
    endMode: route.endMode, start: route.start, end: route.endMode === 'fixed' ? route.end : null, stops,
  };
}

/** go.html#r=... for this route, or null if it is not optimized yet. */
async function groupLink(route) {
  const g = route && groupRoute(route);
  return g ? groupLinkUrl(g, location.href) : null;
}

let groupLinkSeq = 0;
function renderGroupLink(route) {
  const box = $('#share');
  let sec = $('#group-link-sec');
  if (!sec) {
    sec = el('div', { id: 'group-link-sec', class: 'group-link' },
      el('h3', { class: 'sub' }, 'Caroler group link'),
      el('p', { class: 'hint' }, 'This link holds every address on the route, so share it only with your caroling group. Each phone opens it; the first to press Start leads.'),
      el('div', { class: 'share-row' },
        el('code', { class: 'share-url', id: 'share-group', style: 'display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden' }),
        el('button', { type: 'button', class: 'btn btn-small btn-primary', id: 'copy-group-link', dataset: { copyTarget: 'share-group' } }, 'Copy'),
      ),
    );
    $('.note', box).after(sec);
    // The paste-a-group-code flow is replaced by the link above.
    const old = $('#copy-group-code');
    if (old) {
      const row = old.closest('.row-actions');
      const hint = row && row.previousElementSibling;
      const head = hint && hint.previousElementSibling;
      [row, hint, head].forEach((n) => { if (n) n.hidden = true; });
    }
  }
  const code = $('#share-group');
  const copy = $('#copy-group-link');
  const seq = ++groupLinkSeq;
  if (!freshResult(route)) {
    code.textContent = 'Press Optimize route first. The link uses the optimized order.';
    copy.disabled = true;
    return;
  }
  copy.disabled = true;
  code.textContent = 'Building link...';
  groupLink(route).then((url) => {
    if (seq !== groupLinkSeq) return;
    code.textContent = url;
    copy.disabled = false;
  }).catch((e) => {
    if (seq === groupLinkSeq) code.textContent = 'Could not build the link: ' + e.message;
  });
}

function renderShare() {
  const route = activeRoute();
  const box = $('#share');
  if (!route || !route.stops.length) { box.hidden = true; return; }
  ensureIds(route);
  box.hidden = false;
  renderGroupLink(route);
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

/** The caroler page moved to go.html; keep this view working but point people there. */
function renderGoMoved() {
  let note = $('#go-moved');
  if (!note) {
    note = el('div', { id: 'go-moved', class: 'note go-moved' },
      el('p', {}, el('strong', {}, 'The caroler page is now its own link. '), 'Copy the caroler group link in Plan, Share and send it to your group. This tab will go away.'),
      el('div', { class: 'row-actions' }, el('button', { type: 'button', class: 'btn btn-small btn-primary', id: 'open-group-link' }, 'Open group link')),
      el('p', { class: 'hint', id: 'go-moved-hint' }),
    );
    $('#view-go').prepend(note);
    $('#open-group-link').addEventListener('click', async () => {
      const r = activeRoute();
      const url = await groupLink(r).catch(() => null);
      if (url) location.href = url;
      else $('#go-moved-hint').textContent = 'Optimize this route in Plan first. The group link uses the optimized order.';
    });
  }
  const r = activeRoute();
  $('#go-moved-hint').textContent = r && !freshResult(r) ? 'Optimize this route in Plan first. The group link uses the optimized order.' : '';
}

function renderGo() {
  renderGoMoved();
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

// ================================================================== the one route

/** The single route for this caroling session (created on first use). */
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

function createRoute(fields) {
  const r = ensureIds(store.newRoute(fields));
  state.routes = [r];
  state.activeRouteId = r.id;
  persist();
  return r;
}

function loadSample() {
  const cur = activeRoute();
  if (cur && cur.stops.length && !confirm(`Replace your ${cur.stops.length} houses with the sample route?`)) return;
  const r = createRoute({
    name: SAMPLE_ROUTE.name,
    start: { ...SAMPLE_ROUTE.start },
    endMode: SAMPLE_ROUTE.endMode,
    end: SAMPLE_ROUTE.end,
    minutesPerHouse: SAMPLE_ROUTE.minutesPerHouse,
    provider: SAMPLE_ROUTE.provider,
    time: cur ? cur.time : '18:00',
    stops: SAMPLE_ROUTE.stops.map((s) => store.newStop({ ...s, token: newStopToken() })),
  });
  expandedId = null;
  persist();
  if (currentView() === 'admin') renderAdmin(); else location.hash = '#admin';
  toast(`Loaded "${r.name}".`);
}

function clearHouses() {
  const r = activeRoute();
  if (!r || !r.stops.length || !confirm(`Remove all ${r.stops.length} houses? The start stays.`)) return;
  r.stops = [];
  r.track = null;
  expandedId = null;
  afterStopsChanged(r);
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

  on('#go-route', 'change', (e) => { state.activeRouteId = e.target.value; persist(); renderGo(); setupAutoArrive(); });
  on('#load-sample', 'click', loadSample);
  on('#load-sample-empty', 'click', loadSample);
  on('#clear-houses', 'click', clearHouses);

  on('#route-name', 'input', (e) => {
    const r = activeRoute();
    r.name = e.target.value.trim() || 'Caroling';
    persist();
  });
  on('#route-name', 'change', () => renderShare());
  const routeField = (id, key, parse = (v) => v) => {
    on(id, 'change', (e) => {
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
  if ($('#route-start')) attachAutocomplete($('#route-start'), setPlace('start'));
  if ($('#route-end')) attachAutocomplete($('#route-end'), setPlace('end'));
  if ($('#stop-address')) stopAc = attachAutocomplete($('#stop-address'), addStopFromPlace);
  // Typed but not picked: geocode the start/end text on change.
  for (const [id, key] of [['#route-start', 'start'], ['#route-end', 'end']]) {
    on(id, 'change', async (e) => {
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

  on('#add-stop', 'submit', onAddSubmit);
  on('#stop-list', 'click', onStopListEvent);
  on('#stop-list', 'change', onStopListEvent);
  setupDrag();
  on('#bulk-go', 'click', bulkAdd);
  on('#optimize', 'click', optimize);
  on('#run-compare', 'click', runCompare);
  // Small sheets: More, Paste messages
  const openDlg = (sel) => { const d = $(sel); if (!d) return; if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', ''); };
  on('#open-more', 'click', () => openDlg('#more'));
  on('#open-paste', 'click', () => openDlg('#paste-dlg'));
  $$('dialog.sheet').forEach((d) => d.addEventListener('click', (e) => { if (e.target === d) d.close(); }));
  $$('[data-close]').forEach((b) => b.addEventListener('click', () => { const d = b.closest('dialog'); if (d) d.close(); }));
  on('#more', 'click', (e) => { if (e.target.closest('a[href^="#"], [data-then-close]')) $('#more').close(); });
  on('#jump-share', 'click', (e) => {
    e.preventDefault();
    const s = $('#share');
    if (s && !s.hidden) s.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
    else toast('Add houses first. Then the share links show up here.');
  });
  on('#map-box', 'toggle', () => {
    if (!$('#map-box').open) return;
    renderMap(activeRoute());
    setTimeout(() => { if (map) { map.invalidateSize(); renderMap(activeRoute()); } }, 60);
  });
  // Keep the sticky address bar just under the header.
  const hdr = $('.site-header');
  const setHdr = () => { if (hdr) document.documentElement.style.setProperty('--hdr', `${hdr.offsetHeight}px`); };
  setHdr();
  addEventListener('resize', setHdr);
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

// Self-hosted demo only: data/starter.json (git-ignored, never on the public site).
// One route per session: its stops are merged into the route only while that route is
// empty, and each starter route id is merged at most once per device.
async function loadStarter() {
  try {
    const r = await fetch(new URL('../data/starter.json', import.meta.url), { cache: 'no-store' });
    if (!r.ok) return;
    const data = await r.json();
    const seen = new Set(state.seenStarters || []);
    let changed = false;
    for (const raw of data.routes || []) {
      if (!raw || !raw.id || seen.has(raw.id)) continue;
      seen.add(raw.id);
      changed = true;
      const route = theRoute();
      if (route.stops.length) continue; // route already has houses: ignore the starter
      const stops = (raw.stops || []).map((st) => store.newStop({ ...st, token: newStopToken() }));
      if (!stops.length) continue;
      route.stops = stops;
      if (!route.start && raw.start) route.start = raw.start;
      for (const k of ['endMode', 'end', 'time', 'minutesPerHouse', 'provider']) if (raw[k] != null && (k !== 'end' || !route.end)) route[k] = raw[k];
      if (raw.name && (!route.name || route.name === 'Caroling' || route.name === 'New route')) route.name = raw.name;
      invalidate(route);
    }
    if (!changed) return;
    state.seenStarters = Array.from(seen);
    persist();
    showView();
  } catch { /* no starter file: normal on the public site */ }
}

function init() {
  const goTab = $('.tabs a[data-view="go"]');
  if (goTab) { goTab.textContent = 'Go (moved)'; goTab.style.whiteSpace = 'nowrap'; goTab.style.padding = '0 8px'; goTab.title = 'The caroler page is now its own link'; }
  state.routes.forEach(ensureIds);
  theRoute();
  wire();
  if (!location.hash) history.replaceState(null, '', '#admin');
  showView();
  loadStarter();
}

init();
