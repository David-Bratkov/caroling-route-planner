// Route optimization for the caroling route planner.
// Plain ES module, no imports, works in the browser and in Node.
//
// Cost model (lower is better):
//   objective 'time':     (finishTime - startTime) in seconds, which includes travel,
//                         waiting for an earliest window, and singing time
//   objective 'distance': total meters driven (falls back to durations if no distances)
//   plus LATE_WEIGHT x seconds of lateness past each stop's `latest`
//   plus UNREACHABLE_PENALTY per unreachable leg (that leg counts as 0 seconds of travel).

const LATE_WEIGHT = 1000; // being late is far worse than driving farther (David, 2026-12-25)
const UNREACHABLE_PENALTY = 1e9;
const EXACT_MAX_STOPS = 11;
const EPS = 1e-9;

function finite(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function prepare(input) {
  const D = input.durations || [];
  const n = D.length;
  const start = input.start == null ? 0 : input.start;
  if (n > 0 && (!Number.isInteger(start) || start < 0 || start >= n)) {
    throw new Error('solveRoute: start index out of range');
  }
  const end = input.end == null ? null : input.end;
  if (end != null && (!Number.isInteger(end) || end < 0 || end >= n)) {
    throw new Error('solveRoute: end index out of range');
  }
  const objective = input.objective === 'distance' ? 'distance' : 'time';
  const dist = Array.isArray(input.distances) ? input.distances : null;
  const t0 = finite(input.startTime) ? input.startTime : 0;

  const svc = new Float64Array(n);
  const earliest = new Float64Array(n).fill(-Infinity);
  const latest = new Float64Array(n).fill(Infinity);
  const wins = Array.isArray(input.windows) ? input.windows : [];
  let hasWindows = false;
  for (let i = 0; i < n; i++) {
    const s = Array.isArray(input.serviceSec) ? input.serviceSec[i] : input.serviceSec;
    svc[i] = finite(s) && s > 0 ? s : 0;
    const w = wins[i];
    if (w) {
      if (finite(w.earliest)) { earliest[i] = w.earliest; hasWindows = true; }
      if (finite(w.latest)) { latest[i] = w.latest; hasWindows = true; }
    }
  }
  if (n > 0) {
    svc[start] = 0;
    earliest[start] = -Infinity;
    latest[start] = Infinity;
  }

  // Flattened travel (ms), distance (m) and objective-leg matrices; NaN marks unreachable.
  const travelMs = new Float64Array(n * n);
  const legDist = new Float64Array(n * n);
  const legObj = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const k = i * n + j;
      const d = i === j ? 0 : (D[i] ? D[i][j] : undefined);
      const ok = i === j || (finite(d) && d >= 0);
      travelMs[k] = ok ? d * 1000 : NaN;
      const m = dist && dist[i] ? dist[i][j] : undefined;
      legDist[k] = i === j ? 0 : (finite(m) ? m : NaN);
      if (objective === 'distance') {
        const o = dist ? legDist[k] : (ok ? d : NaN);
        legObj[k] = ok && !Number.isNaN(o) ? o : NaN;
      } else {
        legObj[k] = 0;
      }
    }
  }

  const middles = [];
  for (let i = 0; i < n; i++) if (i !== start && i !== end) middles.push(i);

  return {
    n, start, end, ignoreEnd: !!(input.ignoreEndLeg && end != null), objective, t0, svc, earliest, latest, hasWindows,
    travelMs, legDist, legObj, hasDist: !!dist, middles,
    timeObj: objective === 'time',
  };
}

// Cost of a full order (array of stop indices, starting at start). Fast path.
function costOfOrder(ctx, order) {
  const { n, travelMs, legObj, svc, earliest, latest, timeObj, t0, ignoreEnd, end } = ctx;
  let t = t0;
  let extra = 0;
  for (let p = 1; p < order.length; p++) {
    const i = order[p - 1], j = order[p];
    if (ignoreEnd && p === order.length - 1 && j === end) break; // the drive to the kept house does not count
    const k = i * n + j;
    let tr = travelMs[k];
    if (tr !== tr) { tr = 0; extra += UNREACHABLE_PENALTY; }
    else if (!timeObj) extra += legObj[k];
    let a = t + tr;
    if (a > latest[j]) extra += LATE_WEIGHT * (a - latest[j]) / 1000;
    if (a < earliest[j]) a = earliest[j];
    t = a + svc[j] * 1000;
  }
  return timeObj ? extra + (t - t0) / 1000 : extra;
}

function buildResult(ctx, order, method) {
  const { n, travelMs, legDist, svc, earliest, latest, t0, hasDist } = ctx;
  const legs = [];
  const timeline = [];
  let t = t0;
  let totalTravelSec = 0, totalDistanceM = hasDist ? 0 : null, totalLateSec = 0;
  let unreachable = false;
  if (order.length) {
    timeline.push({ stop: order[0], arrive: t0, depart: t0, waitSec: 0, late: false, lateSec: 0 });
  }
  for (let p = 1; p < order.length; p++) {
    const i = order[p - 1], j = order[p];
    const k = i * n + j;
    const tr = travelMs[k];
    const bad = tr !== tr;
    if (bad) unreachable = true;
    const travelSec = bad ? null : tr / 1000;
    const dm = hasDist && !Number.isNaN(legDist[k]) ? legDist[k] : null;
    if (travelSec != null) totalTravelSec += travelSec;
    if (totalDistanceM != null) {
      if (dm == null) totalDistanceM = null; else totalDistanceM += dm;
    }
    legs.push({ from: i, to: j, travelSec, distanceM: dm });
    const arrive = t + (bad ? 0 : tr);
    const lateSec = arrive > latest[j] ? (arrive - latest[j]) / 1000 : 0;
    totalLateSec += lateSec;
    const begin = arrive < earliest[j] ? earliest[j] : arrive;
    const depart = begin + svc[j] * 1000;
    timeline.push({
      stop: j, arrive, depart, waitSec: (begin - arrive) / 1000,
      late: lateSec > 0, lateSec,
    });
    t = depart;
  }
  return {
    order: order.slice(), legs, timeline,
    totalTravelSec, totalDistanceM, totalLateSec,
    finishTime: t, method, unreachable,
    cost: costOfOrder(ctx, order),
  };
}

function withEnds(ctx, perm) {
  const o = [ctx.start];
  for (const x of perm) o.push(x);
  if (ctx.end != null) o.push(ctx.end);
  return o;
}

// ---------- Exact: DP over (visited set, last stop) with Pareto labels (time, extra) ----------
// extra = lateness/unreachable penalty (+ distance when objective is distance). Final cost is
// extra + (time objective ? elapsed seconds : 0). Both parts are nondecreasing in the current
// time, so a label with earlier time and lower extra dominates; that keeps the DP exact with windows.
function solveExact(ctx) {
  const { middles, n, travelMs, legObj, svc, earliest, latest, timeObj, t0, start, end } = ctx;
  const m = middles.length;
  if (m === 0) return withEnds(ctx, []);
  const full = (1 << m) - 1;
  const labels = new Array((1 << m) * m);

  const extend = (t, extra, i, j) => {
    const k = i * n + j;
    let tr = travelMs[k];
    if (tr !== tr) { tr = 0; extra += UNREACHABLE_PENALTY; }
    else if (!timeObj) extra += legObj[k];
    let a = t + tr;
    if (a > latest[j]) extra += LATE_WEIGHT * (a - latest[j]) / 1000;
    if (a < earliest[j]) a = earliest[j];
    return [a + svc[j] * 1000, extra];
  };

  const insert = (slot, lab) => {
    let list = labels[slot];
    if (!list) { labels[slot] = [lab]; return; }
    for (const o of list) {
      if (o.t <= lab.t + EPS && o.x <= lab.x + EPS) return;
    }
    list = list.filter((o) => !(lab.t <= o.t + EPS && lab.x <= o.x + EPS));
    list.push(lab);
    labels[slot] = list;
  };

  for (let a = 0; a < m; a++) {
    const [t, x] = extend(t0, 0, start, middles[a]);
    insert((1 << a) * m + a, { t, x, k: a, parent: null });
  }
  for (let mask = 1; mask <= full; mask++) {
    for (let a = 0; a < m; a++) {
      if (!(mask & (1 << a))) continue;
      const list = labels[mask * m + a];
      if (!list) continue;
      if (mask === full) continue;
      for (let b = 0; b < m; b++) {
        if (mask & (1 << b)) continue;
        const nm = mask | (1 << b);
        for (const lab of list) {
          const [t, x] = extend(lab.t, lab.x, middles[a], middles[b]);
          insert(nm * m + b, { t, x, k: b, parent: lab });
        }
      }
    }
    // free memory of finished, non-full masks is not needed at this size
  }
  let best = null, bestCost = Infinity;
  for (let a = 0; a < m; a++) {
    const list = labels[full * m + a];
    if (!list) continue;
    for (const lab of list) {
      let t = lab.t, x = lab.x;
      if (end != null && !ctx.ignoreEnd) [t, x] = extend(t, x, middles[a], end);
      const c = timeObj ? x + (t - t0) / 1000 : x;
      if (c < bestCost - EPS) { bestCost = c; best = lab; }
    }
  }
  const perm = [];
  for (let l = best; l; l = l.parent) perm.push(middles[l.k]);
  perm.reverse();
  return withEnds(ctx, perm);
}

// ---------- Heuristic: randomized nearest neighbor + 2-opt + or-opt, with restarts ----------
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function nearestNeighbor(ctx, rand, randomness) {
  const { n, travelMs, legObj, svc, earliest, latest, timeObj, start } = ctx;
  const left = ctx.middles.slice();
  const perm = [];
  let cur = start, t = ctx.t0;
  while (left.length) {
    const cands = [];
    for (let q = 0; q < left.length; q++) {
      const j = left[q];
      const k = cur * n + j;
      let tr = travelMs[k], inc = 0;
      if (tr !== tr) { tr = 0; inc += UNREACHABLE_PENALTY; }
      else if (!timeObj) inc += legObj[k];
      let a = t + tr;
      if (a > latest[j]) inc += LATE_WEIGHT * (a - latest[j]) / 1000;
      if (a < earliest[j]) a = earliest[j];
      const dep = a + svc[j] * 1000;
      if (timeObj) inc += (dep - t) / 1000;
      // Gentle urgency nudge so stops with a tight `latest` are not left behind.
      if (latest[j] !== Infinity) inc += Math.max(0, 3600 - (latest[j] - dep) / 1000) * 0.01;
      cands.push([inc, q, dep]);
    }
    cands.sort((x, y) => x[0] - y[0]);
    let pick = 0;
    if (randomness > 0 && cands.length > 1) {
      const top = Math.min(cands.length, 3);
      if (rand() < randomness) pick = Math.floor(rand() * top);
    }
    const [, q, dep] = cands[pick];
    cur = left[q];
    t = dep;
    perm.push(cur);
    left.splice(q, 1);
  }
  return perm;
}

function localSearch(ctx, perm, deadline) {
  const s = ctx.start;
  const hasEnd = ctx.end != null;
  const L = perm.length;
  const order = new Array(L + 1 + (hasEnd ? 1 : 0));
  order[0] = s;
  for (let i = 0; i < L; i++) order[i + 1] = perm[i];
  if (hasEnd) order[L + 1] = ctx.end;
  let best = costOfOrder(ctx, order);
  const lo = 1, hi = L; // movable positions are [lo, hi]
  const tmp = new Array(order.length);
  let improved = true;
  while (improved) {
    improved = false;
    if (Date.now() > deadline) break;
    // 2-opt: reverse order[i..j]
    for (let i = lo; i < hi; i++) {
      for (let j = i + 1; j <= hi; j++) {
        reverse(order, i, j);
        const c = costOfOrder(ctx, order);
        if (c < best - 1e-7) { best = c; improved = true; }
        else reverse(order, i, j);
      }
    }
    // or-opt: move a segment of length 1..3 (optionally reversed) to another position
    for (let len = 1; len <= 3; len++) {
      for (let i = lo; i + len - 1 <= hi; i++) {
        for (let p = lo; p <= hi - len + 1; p++) {
          if (p === i) continue;
          for (let rev = 0; rev < (len > 1 ? 2 : 1); rev++) {
            moveSegment(order, tmp, i, len, p, rev === 1);
            const c = costOfOrder(ctx, tmp);
            if (c < best - 1e-7) {
              best = c;
              for (let q = 0; q < order.length; q++) order[q] = tmp[q];
              improved = true;
            }
          }
        }
      }
    }
  }
  return { perm: order.slice(1, L + 1), cost: best };
}

function reverse(a, i, j) {
  while (i < j) { const t = a[i]; a[i] = a[j]; a[j] = t; i++; j--; }
}

// Remove a[i..i+len-1] and reinsert it so that it starts at index p of the result.
function moveSegment(a, out, i, len, p, rev) {
  const N = a.length;
  let w = 0;
  const seg = [];
  for (let q = 0; q < len; q++) seg.push(a[i + q]);
  if (rev) seg.reverse();
  for (let r = 0; r < N; r++) {
    if (r >= i && r < i + len) continue;
    if (w === p) { for (const x of seg) out[w++] = x; }
    out[w++] = a[r];
  }
  if (w === p) for (const x of seg) out[w++] = x;
}

function solveHeuristic(ctx, opts = {}) {
  const m = ctx.middles.length;
  if (m === 0) return withEnds(ctx, []);
  const t1 = Date.now();
  const deadline = t1 + (opts.timeLimitMs || 700);
  const rand = mulberry32(opts.seed == null ? 12345 : opts.seed);
  const restarts = opts.restarts || (m <= 15 ? 12 : m <= 40 ? 8 : 5);
  const seeds = [nearestNeighbor(ctx, rand, 0)];
  if (ctx.hasWindows) {
    seeds.push(ctx.middles.slice().sort((a, b) => ctx.latest[a] - ctx.latest[b] || ctx.earliest[a] - ctx.earliest[b]));
  }
  let best = null;
  for (let r = 0; r < restarts || r < seeds.length; r++) {
    if (r > 0 && Date.now() > deadline) break;
    const init = r < seeds.length ? seeds[r] : nearestNeighbor(ctx, rand, 0.5);
    const res = localSearch(ctx, init, deadline);
    if (!best || res.cost < best.cost - 1e-7) best = res;
  }
  return withEnds(ctx, best.perm);
}

// ---------- Public API ----------

/**
 * Find the best visiting order. See file header for the cost model.
 * Extra optional input: method: 'auto'|'exact'|'heuristic' (default 'auto'), seed, timeLimitMs.
 * Result also carries `cost` (the internal objective value).
 */
export function solveRoute(input) {
  const ctx = prepare(input);
  if (ctx.n === 0) {
    return {
      order: [], legs: [], timeline: [], totalTravelSec: 0,
      totalDistanceM: ctx.hasDist ? 0 : null, totalLateSec: 0,
      finishTime: ctx.t0, method: 'exact', unreachable: false, cost: 0,
    };
  }
  const want = input.method || 'auto';
  const useExact = want === 'exact' || (want !== 'heuristic' && ctx.middles.length <= EXACT_MAX_STOPS);
  const order = useExact
    ? solveExact(ctx)
    : solveHeuristic(ctx, { seed: input.seed, timeLimitMs: input.timeLimitMs, restarts: input.restarts });
  return buildResult(ctx, order, useExact ? 'exact' : 'heuristic');
}

/** Evaluate a given order (e.g. "as entered"). Same shape as solveRoute, method 'given'. */
export function evaluateOrder(input, order) {
  const ctx = prepare(input);
  return buildResult(ctx, order, 'given');
}

/** Straight-line fallback matrix: great-circle distance x 1.3 road factor at speedKmh. */
export function haversineMatrix(points, speedKmh = 30) {
  const n = points.length;
  const R = 6371000;
  const rad = Math.PI / 180;
  const mps = (speedKmh * 1000) / 3600;
  const durations = [], distances = [];
  for (let i = 0; i < n; i++) {
    const drow = [], mrow = [];
    for (let j = 0; j < n; j++) {
      if (i === j) { drow.push(0); mrow.push(0); continue; }
      const a = points[i], b = points[j];
      const dLat = (b.lat - a.lat) * rad;
      const dLng = (b.lng - a.lng) * rad;
      const h = Math.sin(dLat / 2) ** 2 +
        Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
      const meters = 2 * R * Math.asin(Math.min(1, Math.sqrt(h))) * 1.3;
      mrow.push(Math.round(meters));
      drow.push(Math.round(meters / mps));
    }
    durations.push(drow);
    distances.push(mrow);
  }
  return { durations, distances };
}

/**
 * Compare two duration matrices off-diagonal. Percent difference is |a - b| / b x 100,
 * so b is the reference. Pairs where either value is missing/non-finite or b is 0 are skipped.
 */
export function compareMatrices(a, b) {
  let sum = 0, max = 0, pairs = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const x = a[i] && a[i][j], y = b[i] && b[i][j];
      if (!finite(x) || !finite(y) || y === 0) continue;
      const pct = (Math.abs(x - y) / Math.abs(y)) * 100;
      sum += pct;
      if (pct > max) max = pct;
      pairs++;
    }
  }
  return { meanAbsPctDiff: pairs ? sum / pairs : 0, maxAbsPctDiff: max, pairs };
}

/**
 * Best places to insert one new stop into an existing order.
 * `order` is the current full order (point indices, starting at the start, ending at the end
 * if there is one) and does not contain `newStop`. Every gap is tried and scored with the same
 * timeline cost as evaluateOrder (travel + waiting + service + LATE_WEIGHT x lateness).
 * opts.after: order index of the current stop while a route is underway; only positions after
 * it are considered. Returns up to opts.limit (default 3) options, best first:
 *   { position, addedSec, lateChange, lateSecChange, cost, order }
 * position is the index of newStop in the returned order, so it goes right after order[position - 1].
 */
export function suggestInsertion(input, order, newStop, opts = {}) {
  const ctx = prepare(input);
  if (!Array.isArray(order) || !order.length) return [];
  if (!Number.isInteger(newStop) || newStop < 0 || newStop >= ctx.n) throw new Error('suggestInsertion: newStop index out of range');
  const base = order.filter((x) => x !== newStop);
  const hasEnd = ctx.end != null && base.length > 1 && base[base.length - 1] === ctx.end;
  const lastGap = hasEnd ? base.length - 1 : base.length; // never after the fixed end
  const after = Number.isInteger(opts.after) ? Math.max(0, opts.after) : 0;
  const tl = (r) => (ctx.ignoreEnd && r.timeline.length > 1 ? r.timeline.slice(0, -1) : r.timeline);
  const lateCountOf = (r) => tl(r).filter((t) => t.late).length;
  const lateSecOf = (r) => tl(r).reduce((n, t) => n + t.lateSec, 0);
  const finishOf = (r) => (ctx.ignoreEnd && r.timeline.length > 1 ? r.timeline[r.timeline.length - 2].depart : r.finishTime);
  const b = buildResult(ctx, base, 'given');
  const baseLate = lateCountOf(b);
  const out = [];
  for (let p = Math.max(1, after + 1); p <= lastGap; p++) {
    const o = base.slice(0, p).concat([newStop], base.slice(p));
    const r = buildResult(ctx, o, 'given');
    out.push({
      position: p,
      addedSec: (finishOf(r) - finishOf(b)) / 1000,
      lateChange: lateCountOf(r) - baseLate,
      lateSecChange: lateSecOf(r) - lateSecOf(b),
      cost: r.cost,
      order: o,
    });
  }
  out.sort((x, y) => x.cost - y.cost || x.position - y.position);
  return out.slice(0, opts.limit || 3);
}

