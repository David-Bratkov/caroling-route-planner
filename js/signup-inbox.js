// Church sign-ups in the leader's list view: "New sign-ups" with Add, "Times changed" with Update, and a
// quiet "Not now" list. What he added or hid is kept in route.signups ([{ k, s: 'added'|'hidden', at }]),
// so it is saved with his list (js/sync.js). Rows come from fetchSignups (js/access.js) and are joined
// per home by mergeSignups (js/signups.js). js/app.js passes in everything that touches the route.
import { sameHome } from './signups.js';
import { callBox } from './phonebook.js';
import { el, toast } from './ui.js';

const CHECK_MS = 25000;
const MAX_KEPT = 300;

export const clock = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};
/** "Home 6:00 PM to 9:00 PM", or '' when no time is known. */
export const homeText = (from, to) => (from && to ? `Home ${clock(from)} to ${clock(to)}` : from ? `Home from ${clock(from)}` : to ? `Come before ${clock(to)}` : '');

export const nameOf = (e) => (e.names || []).filter(Boolean).join(' / ').slice(0, 120);
const ms = (t) => (typeof t === 'number' ? t : Date.parse(t) || Number(t) || 0);
const newer = (a, b) => ms(a) > ms(b);

// A record names the home itself: "home:<lat>,<lng>|<address>". Never the sign-up's id: the table gives a
// deleted sign-up's id to the next family. Records without an address (saved before this) count for nothing.
const homeKey = (e) => `home:${Number.isFinite(e.lat) && Number.isFinite(e.lng) ? `${e.lat.toFixed(5)},${e.lng.toFixed(5)}` : ''}|${e.address}`.slice(0, 200);
function homeOf(k) {
  const m = /^home:(?:(-?[\d.]+),(-?[\d.]+))?\|(.*)$/s.exec(k);
  return m && m[3] ? { address: m[3], lat: m[1] ? Number(m[1]) : null, lng: m[2] ? Number(m[2]) : null } : null;
}
const isHome = (rec, place) => { const h = homeOf(rec.k); return !!h && sameHome(h, place) === 'same'; };
/** Did he decide about one of these very sign-ups? One that came later, with the old one gone, is a new family. */
const sawIt = (rec, e, rows) => ms(rec.at) > 0 && rows.some((r) => e.ids.includes(r.id) && ms(r.created) > 0 && !newer(r.created, rec.at) && isHome(rec, { address: r.address, lat: r.lat, lng: r.lng }));

const recOf = (route, e, rows) => (route.signups || []).filter((x) => isHome(x, e) || sawIt(x, e, rows)).sort((a, b) => ms(a.at) - ms(b.at)).pop() || null;

/** Remember what he decided about these homes. s null forgets it again. */
export function decide(route, entries, s) {
  const kept = (route.signups || []).filter((x) => homeOf(x.k) && !entries.some((e) => isHome(x, e)));
  if (s) kept.push(...entries.map((e) => ({ k: homeKey(e), s, at: String(e.createdLatest || '') })));
  route.signups = kept.slice(-MAX_KEPT);
}

/** Another copy of the list came in: what was decided on this phone still counts. */
export function keepDecisions(next, cur) {
  const mine = (cur && cur.signups) || [], have = next.signups || [];
  const all = [...mine.filter((x) => !have.some((y) => y.k === x.k)), ...have];
  if (all.length) next.signups = all.slice(-MAX_KEPT);
}

const plain = (n) => ` ${String(n || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;

/**
 * What the family's sign-ups say that the leader has not seen on this house: { times, names }.
 * The address alone makes it the same home. What he typed himself is never questioned.
 */
function newsFor(e, rec, stop, rows) {
  const mine = rows.filter((r) => (e.ids || []).includes(r.id));
  const seen = rec ? mine.filter((r) => !newer(r.created, rec.at)) : [];
  const old = seen.filter((r) => r.ready_from && r.no_after).sort((a, b) => ms(b.created) - ms(a.created))[0];
  const times = !!e.changed && (rec ? newer(e.createdLatest, rec.at) && !(old && old.ready_from === e.from && old.no_after === e.to) : !stop.earliest && !stop.latest);
  const known = [stop.publicName, ...seen.map((r) => r.household)].map(plain);
  const names = (e.names || []).filter((n) => plain(n).trim() && !known.some((k) => k.includes(plain(n))));
  return { times, names };
}

/** "2 new sign-ups", or '' when none wait. */
export const waitingText = (n) => (n ? `${n} new sign-up${n === 1 ? '' : 's'}` : '');

/** Which homes to show where: { fresh, changed: [{ e, stop, known, times, names }], later }. rows: the sign-ups behind entries. */
export function sortEntries(entries, route, rows) {
  const out = { fresh: [], changed: [], later: [] };
  for (const e of entries) {
    const rec = recOf(route, e, rows);
    const stop = e.onRoute ? route.stops.find((s) => s.id === e.onRoute) : null;
    if (stop) {
      const added = rec && rec.s === 'added' ? rec : null;
      const news = newsFor(e, added, stop, rows);
      if (news.times || news.names.length) out.changed.push({ e, stop, known: !!added, ...news });
    } else (rec && sawIt(rec, e, rows) ? out.later : out.fresh).push(e);
  }
  return out;
}

/** Put only what is new on the house: the newest times, and new names after the ones already there. */
export function applyNews(route, stop, { e, times, names }) {
  if (times) { stop.earliest = e.from; stop.latest = e.to; }
  if (names.length) stop.publicName = [stop.publicName, ...names].filter(Boolean).join(' / ').slice(0, 120);
  decide(route, [e], 'added');
}
const newsText = ({ known, times, names }) => [names.length && `New name: ${names.join(' / ')}`, times && (known ? 'Times changed' : 'New times from the sign-up')].filter(Boolean).join('. ');

/**
 * o: { before: the element the section goes above, route(), fetchRows(), merge(rows, stops), find(address),
 *      add(places) -> { added: stops, already: n }, busy(), sorting(), changed(route), stopName(stop), gotRows(rows), waiting(n): how many new ones }
 */
export function createInbox(o) {
  const box = el('section', { class: 'signups', id: 'signup-box', 'aria-label': 'Church sign-ups', hidden: true });
  o.before.before(box);
  let rows = [];
  let asking = false, stopped = false, working = false;
  let shown = '';
  let laterOpen = false;
  const trouble = new Map(); // home -> { text, place }: could not be added yet

  const entries = () => o.merge(rows, o.route().stops);

  async function check() {
    if (asking || stopped || document.hidden) return;
    asking = true;
    try {
      const got = await o.fetchRows();
      if (!stopped && Array.isArray(got)) { rows = got; draw(); o.gotRows(got); }
    } catch { /* nothing changes on the screen; the next check tries again */ } finally { asking = false; }
  }

  async function add(list) {
    if (working || o.busy()) { toast('Still adding other houses. Try again in a moment.'); return; }
    working = true;
    draw();
    try {
      const ready = [];
      for (let i = 0; i < list.length; i++) {
        const e = list[i];
        const old = trouble.get(homeKey(e));
        let place = Number.isFinite(e.lat) && Number.isFinite(e.lng) ? { label: e.address, lat: e.lat, lng: e.lng } : (old && old.place) || null;
        if (!place) {
          if (i) await new Promise((r) => setTimeout(r, 1000)); // one lookup per second
          let text = '';
          try { place = await o.find(e.address); } catch (ex) { text = ex.message; }
          if (!place) { trouble.set(homeKey(e), { text: text || 'Address not found. Check the number, street and city.' }); continue; }
          if (place.approx) { trouble.set(homeKey(e), { text: 'House number not found on this street. Is it right?', place }); continue; }
        }
        trouble.delete(homeKey(e));
        if (sameHome(place, e) !== 'same') place = { ...place, label: e.address }; // so it is known as this home later
        ready.push({ e, place });
      }
      if (stopped || !ready.length) return;
      const route = o.route();
      const before = (route.signups || []).slice();
      decide(route, ready.map((x) => x.e), 'added');
      const res = await o.add(ready.map(({ e, place }) => ({ ...place, publicName: nameOf(e), earliest: e.from || '', latest: e.to || '' })));
      if (!res) { route.signups = before; toast('Still adding other houses. Try again in a moment.'); return; }
      const n = res.added.length;
      if (!n) { toast('Already on the list'); return; }
      toast(n === 1 ? `Added ${o.stopName(res.added[0])}` : `Added ${n} houses`, {
        action: 'Undo',
        onAction: () => {
          const r = o.route();
          r.stops = r.stops.filter((s) => !res.added.some((x) => x.id === s.id));
          decide(r, ready.map((x) => x.e), null);
          r.signups.push(...before.filter((x) => ready.some(({ e }) => isHome(x, e))));
          o.changed(r);
        },
      });
    } finally { working = false; draw(); }
  }

  function notNow(e) {
    const r = o.route();
    decide(r, [e], 'hidden');
    o.changed(r);
  }
  const act = (fn) => () => { if (!working) fn(); };
  const button = (text, label, fn, cls = 'btn') => el('button', { type: 'button', class: cls, 'aria-label': label, 'aria-disabled': working ? 'true' : null, onclick: act(fn) }, text);

  function card(e, title, buttons, note) {
    const bad = trouble.get(homeKey(e));
    return el('li', { class: 'signup', dataset: { key: e.key } },
      el('div', { class: 'signup-text' },
        el('strong', {}, title),
        title === e.address ? null : el('span', {}, e.address),
        el('span', {}, homeText(e.from, e.to)),
        e.phones.length ? callBox(e.phones) : null,
        note ? el('span', { class: 'signup-note' }, note) : null,
        bad ? el('span', { class: 'signup-bad', role: 'alert' }, bad.text) : null),
      el('div', { class: 'signup-acts' }, buttons));
  }
  const addBtn = (e) => {
    const bad = trouble.get(homeKey(e));
    return button(working ? 'Adding' : bad && bad.place ? 'Add it anyway' : 'Add', `Add ${nameOf(e) || e.address}`, () => add([e]), 'btn btn-primary');
  };

  function draw() {
    const route = o.route();
    if (stopped || !route || o.sorting()) return;
    const { fresh, changed, later } = sortEntries(entries(), route, rows);
    o.waiting(fresh.length);
    const now = JSON.stringify([fresh, later, changed.map((x) => [x.e, newsText(x), o.stopName(x.stop), x.stop.earliest, x.stop.latest]), [...trouble], working]);
    if (now === shown) return; // nothing moves under a finger for no reason
    shown = now;
    const sure = fresh.filter((e) => !e.maybe); // the others he decides one by one
    const title = (e) => nameOf(e) || e.address;
    const more = later.length ? el('details', { class: 'signup-later', open: laterOpen },
      el('summary', {}, `Not now (${later.length})`),
      el('ul', {}, later.map((e) => card(e, title(e), [addBtn(e)])))) : null;
    if (more) more.addEventListener('toggle', () => { laterOpen = more.open; });
    box.replaceChildren(...[
      changed.length ? el('ul', {}, changed.map(({ e, stop, ...news }) => card(news.times ? e : { ...e, from: stop.earliest, to: stop.latest }, o.stopName(stop), [
        button('Update', `Update ${o.stopName(stop)}. ${newsText(news)}`, () => { const r = o.route(); const s = r.stops.find((x) => x.id === stop.id); if (!s) return; applyNews(r, s, { e, ...news }); o.changed(r); toast(`Updated ${o.stopName(s)}`); }, 'btn btn-primary'),
      ], newsText(news)))) : null,
      fresh.length ? el('h2', {}, 'New sign-ups') : null,
      fresh.length ? el('ul', {}, fresh.map((e) => card(e, title(e), [
        addBtn(e), button('Not now', `Not now: ${title(e)}`, () => notNow(e), 'linklike'),
      ], e.maybe ? 'This may be the same home as another one. Please check.' : ''))) : null,
      sure.length > 1 ? button(working ? 'Adding' : 'Add all', `Add all ${sure.length} sign-ups`, () => add(sure), 'btn signup-all') : null,
      more,
    ].filter(Boolean));
    box.hidden = !box.childElementCount;
  }

  const timer = setInterval(check, CHECK_MS);
  const onVisible = () => { if (!document.hidden) check(); };
  document.addEventListener('visibilitychange', onVisible);
  addEventListener('online', onVisible);
  return {
    check, draw,
    working: () => working,
    stop() { stopped = true; clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); removeEventListener('online', onVisible); box.remove(); o.waiting(0); },
  };
}
