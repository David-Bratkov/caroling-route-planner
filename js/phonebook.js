// The families' phone numbers, for the approved leader's phone only. They come with the church sign-ups and are
// looked up by address: never part of the saved list, the run or anything sent. A copy stays on this phone for
// when there is no signal, until the leader's access ends (js/access.js) or the event is over.
import { el } from './ui.js';
import { readPhone, telOf } from './phone.js';
import { PHONES_KEY } from './access.js';
import { mergeSignups } from './signups.js';

const OVER = Date.parse('2026-12-28T08:00:00Z');

export function createPhonebook() {
  let rows = [];
  let memo = { print: '', map: new Map() };
  try {
    if (Date.now() > OVER) localStorage.removeItem(PHONES_KEY);
    else rows = JSON.parse(localStorage.getItem(PHONES_KEY)) || [];
  } catch { /* none kept */ }
  if (!Array.isArray(rows)) rows = [];
  return {
    /** The newest sign-ups. True when something changed. */
    keep(list) {
      const next = Date.now() > OVER ? [] : list.map(({ id, address, lat, lng, created, phone }) => ({ id, address, lat, lng, created, phone: phone || '' }));
      if (JSON.stringify(next) === JSON.stringify(rows)) return false;
      rows = next;
      memo.print = '';
      try { localStorage.setItem(PHONES_KEY, JSON.stringify(rows)); } catch { /* this time only */ }
      return true;
    },
    /** Every number the family at this house gave. stops: the whole route, so two like addresses are not mixed up. */
    of(stop, stops) {
      if (!stop || !rows.some((r) => r.phone)) return [];
      const print = JSON.stringify(stops.map((s) => [s.id, s.label, s.lat, s.lng]));
      if (memo.print !== print) memo = { print, map: new Map(mergeSignups(rows, stops).filter((e) => e.onRoute).map((e) => [e.onRoute, e.phones])) };
      return memo.map.get(stop.id) || phonesIn(rows.filter((r) => r.address === stop.label));
    },
  };
}

/** Different numbers in these sign-ups, oldest first, formatted. */
function phonesIn(rows) {
  return [...new Map(rows.map((r) => [telOf(r.phone), readPhone(r.phone).text])).entries()].filter(([tel]) => tel).map(([, text]) => text);
}

/** Puts a Call button for each number in box; no number, nothing. Unchanged numbers are left alone under the finger. */
export function showCalls(box, phones) {
  const print = phones.join('|');
  if ((box.callsShown || '') === print) return;
  box.callsShown = print;
  box.callsAt = Date.now();
  box.replaceChildren(...phones.map((p) => el('a', {
    class: 'btn call-btn', href: `tel:${telOf(p)}`,
    onclick: (e) => { if (Date.now() - box.callsAt < 600) e.preventDefault(); }, // a second tap meant for the button that was here before
  }, `Call ${p}`)));
}
export const callBox = (phones = []) => { const box = el('div', { class: 'calls' }); showCalls(box, phones); return box; };
