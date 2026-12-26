// The Map tab on the carolers' page: the current house on a map. Loaded by js/display.js the first time
// someone opens the tab, so nothing here can touch the page for anyone else.
import { createRouteMap } from './map.js';
import { el } from './ui.js';

let map = null, title, note, frame;

/** box: the tab. now: { name, lat, lng } of the current house, or null. done: the route is finished. */
export function showMap(box, { now, done }) {
  if (!map || !box.contains(frame)) {
    title = el('h2', {});
    frame = el('div', { class: 'carol-map' });
    note = el('p', { class: 'hint', role: 'status' });
    box.replaceChildren(title, frame, note);
    map = createRouteMap(frame, { onNote: (t) => { note.textContent = t || ''; } });
  }
  title.textContent = now ? now.name : done ? 'Caroling is done for tonight' : 'Gather at church';
  frame.hidden = !now;
  note.textContent = now || done ? '' : 'The map shows here once we head to the first house.';
  if (now) map.render({ start: null, line: [], provider: 'osrm', picked: null, stops: [{ id: 'now', n: '\u266a', ...now, state: 'now', late: false }] });
}
