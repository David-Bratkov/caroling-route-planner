// Church sign-ups turned into homes: one entry per house, however often and however it was typed.
// Pure (no DOM, no network). When it is not sure that two sign-ups are the same home it keeps both
// and flags them `maybe`: a missed house is worse than a house listed twice.
import { readPhone, telOf } from './phone.js';
import { DIR_WORDS, SUFFIX_WORDS, haversineMeters, parseHouse, words } from './geo.js';

const NEAR_M = 60; // the same door, found by two different address searches
const FAR_M = 1000; // surely not the same door
const STATES = { or: 'or', oregon: 'or', wa: 'wa', washington: 'wa', ca: 'ca', california: 'ca', id: 'id', idaho: 'id' };
const UNIT_WORD = 'apt|apartment|unit|ste|suite|space|spc|lot|bldg|building|trailer|trlr|room|rm';
const UNIT = new RegExp(`(?:\\b(?:${UNIT_WORD})\\b\\.?\\s*#?\\s*|#\\s*)(\\d[\\w-]*|[a-z](?:-?\\d+)?)(?![\\w'’])`, 'gi');
const PART = new Set([...UNIT_WORD.split('|'), 'upper', 'lower', 'upstairs', 'downstairs', 'basement', 'rear', 'front', 'back', 'adu', 'floor']);
const SAME_WORD = { mt: 'mount', ft: 'fort', wy: 'way' };

const tokens = (t) => {
  const out = [];
  for (const w of words(t)) {
    const last = out[out.length - 1];
    if ((w === 'east' || w === 'west') && (last === 'north' || last === 'south')) out[out.length - 1] = last + w; // "S.E." and "S E"
    else out.push(SAME_WORD[w] || w.replace(/^(\d+)(?:st|nd|rd|th)$/, '$1'));
  }
  return out;
};

/** An address in comparable pieces. num is '' when there is no house number. */
function readAddress(address) {
  let units = '';
  const clean = String(address || '').normalize('NFKC').replace(/[’`]/g, "'").replace(new RegExp(`\\b(${UNIT_WORD})(\\d)`, 'gi'), '$1 $2')
    .replace(UNIT, (_, u) => { units += u.toLowerCase().replace(/[^a-z0-9]/g, ''); return ' '; })
    .replace(/\s+/g, ' ').replace(/^[\s,]+/, '').replace(/\s*,[\s,]*/g, ', ').trim();
  const h = parseHouse(clean);
  if (!h) return { num: '', flat: tokens(clean).join(' '), unit: units };
  units += h.unit.toLowerCase();

  const body = h.text.replace(/^\s*\S+\s+/, '');
  const ws = tokens(body);
  const a = { num: h.num, dir: '', core: '', suffix: '', city: '', state: '', zip: '', unit: '' };
  // From the end: country, ZIP, state.
  if (ws.length > 2 && ws.slice(-2).join(' ') === 'united states') ws.splice(-2);
  else if (ws.length > 1 && /^usa?$/.test(ws[ws.length - 1])) ws.pop();
  if (ws.length > 2 && /^\d{4}$/.test(ws[ws.length - 1]) && /^\d{5}$/.test(ws[ws.length - 2])) ws.pop();
  if (ws.length > 1 && /^\d{5}$/.test(ws[ws.length - 1])) a.zip = ws.pop();
  if (ws.length > 1 && STATES[ws[ws.length - 1]] && !(ws.length === 2 && DIR_WORDS.has(ws[0]))) a.state = STATES[ws.pop()];

  // Up to the first comma is the street, and maybe the city when somebody left that comma out.
  const first = Math.min(ws.length, body.includes(',') ? tokens(body.split(',')[0]).length : ws.length);
  let i = 0;
  if (first > 1 && DIR_WORDS.has(ws[0])) { a.dir = ws[0]; i = 1; }
  let end = first; // where the street's name ends
  let after = first; // where the rest starts
  const road = ws.indexOf('highway', i);
  if (road >= 0 && road + 1 < first && /^\d/.test(ws[road + 1])) end = after = road + 2;
  else {
    for (let k = first - 1; k > i; k--) if (SUFFIX_WORDS.has(ws[k])) { a.suffix = ws[k]; end = k; after = k + 1; break; }
  }
  a.core = ws.slice(i, end).join(' ');
  // "Oak St SE": only when the street ends there, because "North Plains" is a city.
  if (!a.dir && after === first - 1 && DIR_WORDS.has(ws[after])) a.dir = ws[after++];
  let rest = ws.slice(after);
  while (rest.length && (/^\d/.test(rest[0]) || /^[a-z]$/.test(rest[0]))) units += rest.shift(); // "Oak St 4", "Apt 2 B"
  if (after < first && rest.some((w) => PART.has(w))) { units += rest.join(''); rest = []; }
  a.city = rest.join(' ');
  a.unit = units;
  a.flat = [a.dir, a.core, a.suffix, a.city].filter(Boolean).join(' ');
  return a;
}

const point = (x) => (x && x.lat !== null && x.lng !== null && x.lat !== '' && x.lng !== '' && Number.isFinite(Number(x.lat)) && Number.isFinite(Number(x.lng)) && (Number(x.lat) || Number(x.lng)) ? { lat: Number(x.lat), lng: Number(x.lng) } : null);
const SAME = { is: 'same' }, NO = { is: 'differ' }, UNSURE = { is: 'unsure', maybe: true }, APART = { is: 'differ', maybe: true };

/** Two places ({ a: readAddress(), p: point }): same, unsure (nothing against it, not enough for it) or differ. */
function compare(x, y) {
  const a = x.a, b = y.a;
  const m = x.p && y.p ? haversineMeters(x.p, y.p) : null;
  const near = m !== null && m <= NEAR_M;
  const far = m !== null && m > FAR_M;
  if (!a.num || !b.num) {
    if (!a.num && !b.num && a.flat && a.flat === b.flat && a.unit === b.unit) return far ? APART : SAME;
    return near ? APART : NO; // a dropped pin on the same spot
  }
  if (a.num !== b.num) return NO;
  const split = (k) => a[k] && b[k] && a[k] !== b[k];
  if (split('state')) return NO;
  let loose = false;
  if (a.flat !== b.flat) {
    if (a.core !== b.core) return near && (a.flat.startsWith(b.flat + ' ') || b.flat.startsWith(a.flat + ' ')) ? APART : NO;
    if (split('suffix') || split('dir')) return NO;
    if (split('city')) return near ? APART : NO;
    loose = a.suffix !== b.suffix || a.dir !== b.dir;
  }
  if (a.unit !== b.unit) return a.unit && b.unit ? NO : APART;
  if (split('zip') && !near) return APART;
  if (far && (loose || !a.city || !b.city)) return APART;
  return loose && !near ? UNSURE : SAME;
}

/** Are two houses the same home? Stops, sign-ups or typed text. 'same', 'maybe' (keep both, ask) or 'different'. */
export function sameHome(x, y) {
  const [a, b] = [x, y].map((v) => { const o = v && typeof v === 'object' ? v : { address: v }; return { a: readAddress(o.address || o.label), p: point(o) }; });
  const r = compare(a, b);
  return r.is === 'same' ? 'same' : r.maybe ? 'maybe' : 'different';
}

/** Indexes 0..n-1 put together where rel says "same", never two that differ. Returns lists of indexes. */
function group(n, rel, unclear) {
  const parts = (use) => {
    const seen = new Set(), out = [];
    for (const s of use) {
      if (seen.has(s)) continue;
      const part = [s];
      seen.add(s);
      for (let i = 0; i < part.length; i++) for (const t of use) if (!seen.has(t) && rel(part[i], t).is === 'same') { seen.add(t); part.push(t); }
      out.push(part);
    }
    return out;
  };
  const clash = (part) => part.some((s, i) => part.slice(i + 1).some((t) => rel(s, t).is === 'differ'));
  const out = [];
  for (const part of parts([...Array(n).keys()])) {
    if (!clash(part)) { out.push(part); continue; }
    // "12 Oak St" fits both the one in Portland and the one in Gresham: it stays on its own.
    part.forEach((s) => unclear.add(s));
    const torn = part.filter((s) => clash(part.filter((t) => t !== s && rel(s, t).is === 'same')));
    torn.forEach((s) => out.push([s]));
    for (const p of parts(part.filter((s) => !torn.includes(s)))) if (clash(p)) p.forEach((s) => out.push([s])); else out.push(p);
  }
  return out;
}

const time = (v) => (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : '');
const when = (r) => { const t = typeof r.created === 'number' ? r.created : Date.parse(r.created); return Number.isFinite(t) ? t : 0; };
const nameKey = (s) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * rows: sign-ups as fetchSignups() gives them. stops: the route's stops (js/store.js newStop).
 * One entry per home, oldest first: { key, ids, address, lat, lng, from, to, names, phones, createdLatest,
 *   onRoute: stop id or null, changed: on the route with other times than these, maybe: look at it }.
 * key stays the same when the home signs up again. Do not save it: ids are used again after a deletion. Show names with names.join(' / ').
 */
export function mergeSignups(rows, stops) {
  const byId = new Map();
  for (const r of Array.isArray(rows) ? rows : []) if (r && typeof r === 'object') byId.set(JSON.stringify([r.id, r.address, r.created]), r);
  const sorted = [...byId.values()].sort((x, y) => when(x) - when(y) || Number(x.id) - Number(y.id) || 0);

  // Word for word the same address first, so one of them knowing its place on the map helps the others.
  const nodes = [];
  for (const r of sorted) {
    const a = readAddress(r.address);
    const p = point(r);
    const id = JSON.stringify([a.num, a.flat, a.unit, a.zip, a.state]);
    const twin = a.flat && nodes.find((n) => n.id === id && compare(n, { a, p }).is === 'same');
    if (twin) { twin.rows.push(r); twin.p = twin.p || p; } else nodes.push({ id, a, p, rows: [r] });
  }
  const memo = new Map();
  const rel = (i, j) => {
    const k = i < j ? `${i},${j}` : `${j},${i}`;
    if (!memo.has(k)) memo.set(k, compare(nodes[i], nodes[j]));
    return memo.get(k);
  };
  const unclear = new Set();
  const homes = group(nodes.length, rel, unclear);

  const places = (Array.isArray(stops) ? stops : []).filter(Boolean).map((s) => ({ s, a: readAddress(s.label), p: point(s) }));
  const found = homes.map((home) => {
    const maybe = home.some((i) => unclear.has(i) || nodes.some((_, j) => !home.includes(j) && rel(i, j).maybe));
    const fits = [];
    let near = false;
    for (const pl of places) {
      const rs = home.map((i) => compare(nodes[i], pl));
      if (rs.some((r) => r.is === 'same') && !rs.some((r) => r.is === 'differ')) fits.push(pl);
      else if (rs.some((r) => r.maybe || r.is === 'same')) near = true;
    }
    // Two stops that are not the same house: which one is meant is not known.
    const clear = fits.every((x) => compare(fits[0], x).is === 'same');
    return { home, stop: fits.length && clear ? fits[0].s : null, maybe: maybe || near || !clear };
  });
  // One stop typed without its city can fit two homes: then neither is taken as already there.
  const uses = new Map();
  for (const f of found) if (f.stop) uses.set(f.stop, (uses.get(f.stop) || 0) + 1);

  return found.map(({ home, stop, maybe }) => {
    const shared = stop && uses.get(stop) > 1;
    const on = shared ? null : stop;
    const mine = home.flatMap((i) => nodes[i].rows.map((r) => ({ r, a: nodes[i].a }))).sort((x, y) => sorted.indexOf(x.r) - sorted.indexOf(y.r));
    const newest = [...mine].reverse();
    const full = (x) => (x.a.city ? 4 : 0) + (x.a.dir ? 2 : 0) + (x.a.suffix ? 2 : 0) + (x.a.zip ? 1 : 0);
    const best = newest.reduce((m, x) => (full(x) > full(m) ? x : m));
    const p = point(best.r) || newest.map((x) => point(x.r)).find(Boolean) || null;
    const timed = newest.find((x) => time(x.r.ready_from) && time(x.r.no_after));
    const from = timed ? timed.r.ready_from : '';
    const to = timed ? timed.r.no_after : '';
    const names = new Map();
    const phones = new Map(); // every different number, however it was typed; never used to tell homes apart
    for (const { r } of mine) {
      const tel = telOf(r.phone);
      if (tel && !phones.has(tel)) phones.set(tel, readPhone(r.phone).text);
      const n = String(r.household || '').replace(/\s+/g, ' ').trim();
      const k = nameKey(n) || n;
      if (n && !names.has(k)) names.set(k, n);
    }
    return {
      key: `signup-${mine[0].r.id}-${when(mine[0].r)}`, ids: mine.map((x) => x.r.id), address: String(best.r.address || '').replace(/\s+/g, ' ').trim(),
      lat: p ? p.lat : null, lng: p ? p.lng : null, from, to, names: [...names.values()], phones: [...phones.values()], createdLatest: newest[0].r.created,
      onRoute: on ? on.id : null, changed: !!on && !!timed && (from !== (on.earliest || '') || to !== (on.latest || '')), maybe: maybe || !!shared,
      order: sorted.indexOf(mine[0].r),
    };
  }).sort((x, y) => x.order - y.order).map(({ order, ...e }) => e);
}
