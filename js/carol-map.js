// The Map tab on the carolers' page: the whole route, with the current house in yellow
// and a check on the houses already sung at, like the leader's map. Loaded by
// js/display.js the first time someone opens the tab, so nothing here can touch the page for anyone else.
import { createRouteMap } from './map.js';
import { el } from './ui.js';

let map = null, title, note, tip, frame, view, picked = null, at = '';

/** box: the tab. route: mapOf(status) from js/live.js, or null. now: { name, lat, lng } of the current house, or null.
    done: the run is finished. */
export function showMap(box, next) {
  view = next;
  if (!map || !box.contains(frame)) {
    title = el('h2', {});
    tip = el('p', { class: 'hint' });
    frame = el('div', { class: 'carol-map' });
    note = el('p', { class: 'hint', role: 'status' });
    box.replaceChildren(title, tip, frame, note);
    map = createRouteMap(frame, { onPick: (id) => { picked = id; draw(); }, onNote: (t) => { note.textContent = t || ''; } });
  }
  const cur = view.now ? `${view.now.lat},${view.now.lng}` : '';
  if (cur !== at) { at = cur; picked = null; } // they moved on: the title is the current house again
  draw();
}

const point = ({ lat, lng }) => ({ lat, lng });
function draw() {
  const { route, now, done } = view;
  const stops = route ? route.stops.map((s) => ({ id: String(s.n), n: s.n, lat: s.lat, lng: s.lng, name: s.name, state: s.state, late: false }))
    : now ? [{ id: 'now', n: '\u266a', ...now, state: 'now', late: false }] : [];
  const hit = stops.find((s) => s.id === picked) || stops.find((s) => s.state === 'now');
  title.textContent = hit ? (route ? `${hit.n}. ${hit.name}` : hit.name) : done ? 'Caroling is done for tonight' : route ? 'Our route' : 'Gather at church';
  tip.textContent = route ? ({ now: 'Current house. ', done: 'We sang here. ', skipped: 'Skipped. ' }[hit && hit.state] || '') + 'Tap a circle to see whose house it is.' : '';
  frame.hidden = !stops.length;
  if (!stops.length) { note.textContent = done ? '' : 'The map shows here once the route is ready.'; return; }
  const start = route ? route.start : null;
  map.render({ start, stops, line: route ? [start, ...route.stops].filter(Boolean).map(point) : [], provider: 'osrm', picked });
}
