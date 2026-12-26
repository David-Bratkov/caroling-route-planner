// The route map (Leaflet, OpenStreetMap tiles).
// The map is only a picture of the list: when Leaflet, the tiles or road routing are missing, the
// list, the order buttons and the run keep working. Leaflet loads the first time a map is shown.
import { getRouteLine } from './geo.js';

// ================================================================== Leaflet, loaded when needed

const LEAFLET = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet';
let loading = null;

function loadLeaflet() {
  if (window.L) return Promise.resolve();
  if (!loading) {
    loading = new Promise((ok, fail) => {
      const css = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: LEAFLET + '.css', integrity: 'sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=', crossOrigin: '' });
      const js = Object.assign(document.createElement('script'), { src: LEAFLET + '.js', integrity: 'sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=', crossOrigin: '' });
      const timer = setTimeout(() => fail(new Error('slow')), 15000);
      let left = 2;
      const one = () => { if (!--left) { clearTimeout(timer); ok(); } };
      js.onload = one;
      css.onload = one;
      js.onerror = css.onerror = () => { clearTimeout(timer); fail(new Error('offline')); };
      document.head.append(css, js);
    }).catch((e) => { loading = null; throw e; });
  }
  return loading;
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const CHECK = '<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="m4 10.5 4 4 8-9" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const SAY = { done: 'sung', skipped: 'skipped', now: 'current house' };

/**
 * box: the element that becomes the map. onPick(id) when a pin is tapped (null: the map beside the pins), onNote(text) for problems.
 * render({ start, stops: [{ id, n, lat, lng, name, state: 'todo'|'now'|'done'|'skipped', late }],
 *          line: [{ lat, lng }] in driving order, provider, picked: id|null })
 */
export function createRouteMap(box, { onPick = () => {}, onNote = () => {} } = {}) {
  let map = null, pins = null, road = null, model = null;
  let fitted = '';
  let tilesBad = false;
  // Road lines by the points they join. An answer is kept under its own key, so one that arrives
  // late can never be drawn for a newer order.
  const lines = new Map();
  let want = '', ctrl = null, timer = null;

  function draw() {
    if (!map || !model) return;
    const { start, stops, picked } = model;
    pins.clearLayers();
    const pin = (cls, html, size, at, name, z) => window.L.marker([at.lat, at.lng], {
      icon: window.L.divIcon({ className: `pin ${cls}`, html: `<span>${html}</span>`, iconSize: [size, size], iconAnchor: [size / 2, size / 2] }),
      title: name, alt: name, keyboard: true, zIndexOffset: z,
    }).addTo(pins);
    if (start) pin('pin-start', 'S', 32, start, 'Start', -500);
    for (const s of stops) {
      const cls = [`pin-${s.state}`, s.late && s.state === 'todo' ? 'pin-late' : '', s.id === picked ? 'pin-picked' : ''].join(' ');
      const html = s.state === 'done' ? CHECK : s.state === 'skipped' ? '&ndash;' : esc(s.n);
      const name = `${s.n}. ${s.name}${SAY[s.state] ? `, ${SAY[s.state]}` : ''}`;
      pin(cls, html, 44, s, name, s.id === picked ? 2000 : s.state === 'now' ? 1000 : s.state === 'todo' ? 0 : -200).on('click', () => onPick(s.id));
    }
    drawLine();
    const key = [start, ...stops].filter(Boolean).map((p) => `${p.lat},${p.lng}`).sort().join(';');
    if (key !== fitted) { fitted = key; fit(); }
  }

  function drawLine() {
    road.clearLayers();
    const pts = model.line;
    if (pts.length < 2) { want = ''; return; }
    const key = model.provider + '|' + pts.map((p) => `${p.lat},${p.lng}`).join(';');
    const known = lines.get(key);
    window.L.polyline(known || pts.map((p) => [p.lat, p.lng]), { className: `route-line${known ? '' : ' route-guess'}`, weight: 5, opacity: 0.9, interactive: false }).addTo(road);
    if (known) { want = key; return; }
    if (want === key) return; // already asked for this one
    want = key;
    clearTimeout(timer);
    if (ctrl) ctrl.abort();
    ctrl = new AbortController();
    const signal = ctrl.signal;
    timer = setTimeout(async () => {
      const line = await getRouteLine(pts, { provider: model.provider === 'valhalla' ? 'valhalla' : 'osrm', signal }).catch(() => null);
      if (line && line.length > pts.length) {
        lines.set(key, line);
        if (lines.size > 30) lines.delete(lines.keys().next().value);
        if (want === key) drawLine();
      } else if (want === key) setTimeout(() => { if (want === key) { want = ''; if (model) drawLine(); } }, 30000); // straight for now
    }, 300);
  }

  function fit() {
    if (!map || !model) return;
    const b = [model.start, ...model.stops].filter(Boolean).map((p) => [p.lat, p.lng]);
    if (b.length === 1) map.setView(b[0], 15); else map.fitBounds(b, { paddingTopLeft: [30, 70], paddingBottomRight: [30, 30], maxZoom: 16 });
  }

  async function open() {
    if (map) { map.invalidateSize(); return; }
    try { await loadLeaflet(); } catch { onNote('The map could not load. The list still works.'); return; }
    if (map) return;
    map = window.L.map(box, { scrollWheelZoom: false, zoomSnap: 0.5 }).setView([45.42, -122.63], 12);
    window.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, referrerPolicy: 'strict-origin-when-cross-origin', attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>' })
      .on('tileerror', () => { if (!tilesBad) { tilesBad = true; onNote('Streets are not loading. The pins and the list still work.'); } })
      .on('tileload', () => { if (tilesBad) { tilesBad = false; onNote(''); } })
      .addTo(map);
    map.on('click', () => onPick(null));
    road = window.L.layerGroup().addTo(map);
    pins = window.L.layerGroup().addTo(map);
    onNote('');
    if (window.ResizeObserver) new ResizeObserver(() => map.invalidateSize()).observe(box);
  }

  return {
    /** Never throws and never waits: a broken map must not stop the planner. */
    render(next) {
      model = next;
      open().then(draw).catch((e) => { console.warn('Map:', e); onNote('The map could not load. The list still works.'); });
    },
    showAll: fit,
    /** Bring a house into view without zooming. */
    show(id) {
      const s = model && model.stops.find((x) => x.id === id);
      if (map && s) map.panInside([s.lat, s.lng], { paddingTopLeft: [40, 80], paddingBottomRight: [40, 190] });
    },
  };
}
