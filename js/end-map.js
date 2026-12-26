// The map of the route the carolers took. Loaded by js/display.js only after the route is finished,
// so nothing here can touch the page during a run.
import { createRouteMap } from './map.js';
import { el } from './ui.js';

/** box: an empty section. path: pathOf(status) from js/live.js. */
export function showEndMap(box, { start, stops }) {
  const frame = el('div', { class: 'end-map', id: 'end-map' });
  const note = el('p', { class: 'hint', role: 'status' });
  box.replaceChildren(el('h2', {}, 'The route we took'), frame, note,
    el('ol', { class: 'route-list' }, stops.map((s) => el('li', { class: 'rt' }, el('span', { class: 'rt-dot', 'aria-hidden': 'true' }, String(s.n)), el('span', { class: 'rt-name' }, s.name)))));
  box.hidden = false;
  const first = start || stops[0];
  createRouteMap(frame, { onNote: (t) => { note.textContent = t || ''; } }).render({
    start: first, line: (start ? [start] : []).concat(stops).map(({ lat, lng }) => ({ lat, lng })), provider: 'osrm', picked: null,
    stops: stops.map((s) => ({ id: String(s.n), n: s.n, lat: s.lat, lng: s.lng, name: s.name, state: 'todo', late: false })),
  });
}
