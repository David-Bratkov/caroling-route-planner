// Rules for changing the order of houses, used by the planner and by the leader's page.
// track: the run underway ({ status, cur, ... }) or null. During a run, sung, skipped and current
// houses keep their places; only the houses still to go trade places with each other.

/** The house kept last, if any. Only one house can be kept last. */
export const keepLastStop = (stops) => stops.find((s) => s.keepLast) || null;

/** stops with the kept house at the very end and no other house marked. */
export function pinKeepLast(stops) {
  const kept = keepLastStop(stops);
  if (!kept) return stops;
  const out = stops.filter((s) => s !== kept);
  for (const s of out) delete s.keepLast;
  out.push(kept);
  kept.keepLast = true;
  return out;
}

/** Indexes in stops that may be reordered, in the order they will be visited. The kept house stays put. */
export function movableSlots(stops, track = null) {
  const all = stops.map((_, i) => i).filter((i) => !stops[i].keepLast);
  if (!track) return all;
  const ci = stops.findIndex((s) => s.token === track.cur);
  const open = all.filter((i) => i !== ci && !track.status[stops[i].token]);
  return [...open.filter((i) => i > ci), ...open.filter((i) => i < ci)];
}

function fill(stops, slots, houses) {
  const out = stops.slice();
  slots.forEach((slot, k) => { out[slot] = houses[k]; });
  return out;
}

/** The new list with house `id` one place earlier (-1) or later (1), or null if it cannot move. */
export function moveBy(stops, track, id, dir) {
  const slots = movableSlots(stops, track);
  const houses = slots.map((i) => stops[i]);
  const from = houses.findIndex((s) => s.id === id), to = from + dir;
  if (from < 0 || to < 0 || to >= houses.length) return null;
  [houses[from], houses[to]] = [houses[to], houses[from]];
  return fill(stops, slots, houses);
}

/** The new list with house `id` as the first one still to go, or null if it cannot move. */
export function moveFirst(stops, track, id) {
  const slots = movableSlots(stops, track);
  const houses = slots.map((i) => stops[i]);
  const from = houses.findIndex((s) => s.id === id);
  if (from < 1) return null;
  houses.unshift(...houses.splice(from, 1));
  return fill(stops, slots, houses);
}

/** The new list after a pasted or uploaded list: `listed` are stops (in the list's order).
 *  Houses still to visit take the list's order first; houses not on the list keep their relative
 *  order after them; sung and current houses never move and the kept house stays last. */
export function orderFromList(stops, listed, track = null) {
  const rank = new Map();
  for (const s of listed) if (!rank.has(s)) rank.set(s, rank.size);
  const slots = movableSlots(stops, track);
  const houses = slots.map((i) => stops[i]);
  const onList = houses.filter((s) => rank.has(s)).sort((a, b) => rank.get(a) - rank.get(b));
  const rest = houses.filter((s) => !rank.has(s));
  return fill(stops, slots, [...onList, ...rest]);
}

/** The new list after a drag that left the rows in the order `ids`. */
export function moveTo(stops, track, ids, draggedId) {
  const rank = new Map(ids.map((id, i) => [id, i]));
  if (stops.some((s) => !rank.has(s.id))) return null;
  if (!track) {
    const kept = keepLastStop(stops);
    const rest = stops.filter((s) => s !== kept).sort((a, b) => rank.get(a.id) - rank.get(b.id));
    return kept ? rest.concat(kept) : rest;
  }
  const slots = movableSlots(stops, track);
  const cur = stops.find((s) => s.token === track.cur);
  const line = cur ? rank.get(cur.id) : -1;
  const was = stops.indexOf(cur);
  // Dropped above the current house means "go there next".
  const first = (s) => s.id === draggedId && rank.get(s.id) < line && stops.indexOf(s) > was;
  const wraps = (s) => rank.get(s.id) < line;
  const houses = slots.map((i) => stops[i]).sort((a, b) => first(b) - first(a) || wraps(a) - wraps(b) || rank.get(a.id) - rank.get(b.id));
  return fill(stops, slots, houses);
}

// ---- a finished run and houses added after it
export const CARRY_ON_MS = 2 * 3600e3;
/** A run that finished longer ago than this (a test run at noon) counts as not started. An unfinished run never does. */
export const isOldRun = (track, now = Date.now()) => !!track && track.phase === 'finished' && !(now - track.since <= CARRY_ON_MS);
/** Finished just now, with houses that are neither sung nor skipped: the run can carry on. */
export const canCarryOn = (track, stops, now = Date.now()) => !!track && track.phase === 'finished' && !isOldRun(track, now) && stops.some((s) => !track.status[s.token]);
